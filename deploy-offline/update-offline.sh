#!/bin/sh
set -eu

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
target_dir=${1:-/vol1/1000/Docker/nightwave-music/nightwave-fnos}
case "$target_dir" in
    /vol1/1000/Docker/nightwave-music|/vol1/1000/Docker/nightwave-music/nightwave-fnos) ;;
    *) printf '目标目录不在已确认的音乐站位置：%s\n' "$target_dir" >&2; exit 1 ;;
esac
if [ "$source_dir" = "$target_dir" ]; then
    printf '%s\n' '请把离线包解压到单独的文件夹，不要先覆盖原部署目录。' >&2; exit 1
fi
if [ ! -d "$target_dir" ] || [ -L "$target_dir" ]; then
    printf '%s\n' '目标目录不存在或是符号链接，未进行升级。' >&2; exit 1
fi
resolved_target=$(CDPATH= cd -- "$target_dir" && pwd -P)
if [ "$resolved_target" != "$target_dir" ]; then
    printf '%s\n' '目标目录的上级路径含有符号链接，未进行升级。' >&2; exit 1
fi
for required in compose.yaml .env update-offline.sh README.md nightwave-images.tar SHA256SUMS.txt; do
    if [ ! -f "$source_dir/$required" ] || [ -L "$source_dir/$required" ]; then
        printf '离线包缺少普通文件，或文件是符号链接：%s\n' "$required" >&2; exit 1
    fi
done
for item in compose.yaml .env; do
    if [ ! -f "$target_dir/$item" ] || [ -L "$target_dir/$item" ]; then
        printf '目标中的 %s 不存在或是符号链接，未进行升级。\n' "$item" >&2; exit 1
    fi
done
if ! command -v sha256sum >/dev/null 2>&1; then
    printf '%s\n' '缺少 sha256sum，不能验证离线包，未进行升级。' >&2; exit 1
fi

# Validate the manifest grammar and its scope before asking sha256sum to read it.
if ! awk '
    NF != 2 { exit 1 }
    length($1) != 64 || $1 ~ /[^0-9a-fA-F]/ { exit 1 }
    $2 != "compose.yaml" && $2 != ".env" && $2 != "update-offline.sh" &&
        $2 != "README.md" && $2 != "nightwave-images.tar" { exit 1 }
    { seen[$2]++; if (seen[$2] != 1) exit 1 }
    END { if (seen["compose.yaml"] != 1 || seen[".env"] != 1 ||
        seen["update-offline.sh"] != 1 || seen["README.md"] != 1 ||
        seen["nightwave-images.tar"] != 1) exit 1 }
' "$source_dir/SHA256SUMS.txt"; then
    printf '%s\n' '哈希清单不完整或引用了包外文件，未进行升级。' >&2; exit 1
fi
(cd -- "$source_dir" && sha256sum -c SHA256SUMS.txt)
printf '%s\n' '离线包哈希检查通过。'

music_path='/vol1/1000/数据/音乐'
if [ ! -d "$music_path" ] || [ -L "$music_path" ] || [ ! -r "$music_path" ] || [ ! -x "$music_path" ]; then
    printf '%s\n' '当前账号不能读取曲库目录，或曲库目录是符号链接，未进行升级。' >&2; exit 1
fi
bind_ip=$(sed -n 's/^NIGHTWAVE_BIND_IP=//p' "$target_dir/.env")
port=$(sed -n 's/^NIGHTWAVE_PORT=//p' "$target_dir/.env")
case "$bind_ip" in ''|*[!0-9.]*) printf '%s\n' '原 .env 绑定地址无效，未进行升级。' >&2; exit 1 ;; esac
if ! printf '%s\n' "$bind_ip" | awk -F. 'NF != 4 { exit 1 } { for (i=1;i<=4;i++) if ($i == "" || $i < 0 || $i > 255) exit 1 }'; then
    printf '%s\n' '原 .env 绑定地址不是有效 IPv4 地址，未进行升级。' >&2; exit 1
fi
case "$port" in ''|*[!0-9]*) printf '%s\n' '原 .env 端口无效，未进行升级。' >&2; exit 1 ;; esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    printf '%s\n' '原 .env 端口超出范围，未进行升级。' >&2; exit 1
fi
if ! command -v docker >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    printf '%s\n' '需要 Docker 和 curl，未进行升级。' >&2; exit 1
fi
if ! docker info >/dev/null 2>&1; then
    printf '%s\n' '请在当前终端输入 NAS 的 sudo 密码，不要发到聊天。'
    sudo -v
    docker() { command sudo docker "$@"; }
    docker info >/dev/null
fi

# --all deliberately includes stopped containers, preserving project identity.
existing_web=$(docker ps --all --filter label=com.docker.compose.project=nightwave-music \
    --filter label=com.docker.compose.service=web --format '{{.ID}}')
if [ -z "$existing_web" ]; then
    printf '%s\n' '没有找到现有音乐站 web 容器。该脚本只升级已确认的项目，未进行部署。' >&2; exit 1
fi
project_ids=$(docker ps --all --filter label=com.docker.compose.project=nightwave-music --format '{{.ID}}')
for container_id in $project_ids; do
    current_dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container_id")
    if [ "$current_dir" != "$target_dir" ]; then
        printf '现有项目目录是 %s，与本次目标 %s 不同，未进行升级。\n' "$current_dir" "$target_dir" >&2; exit 1
    fi
done

if docker volume inspect nightwave-music_metadata-cache >/dev/null 2>&1; then
    cache_project=$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' nightwave-music_metadata-cache)
    cache_role=$(docker volume inspect --format '{{index .Labels "io.nightwave.role"}}' nightwave-music_metadata-cache)
    if [ "$cache_project" != nightwave-music ] || [ "$cache_role" != metadata-cache ]; then
        printf '%s\n' '同名缓存卷不属于夜航音乐，未修改它，也未进行升级。' >&2; exit 1
    fi
fi

docker load --input "$source_dir/nightwave-images.tar"
for image in nightwave-music:offline-20261003-v2 nightwave-library:offline-20261003-v2; do
    platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
    if [ "$platform" != 'linux/amd64' ]; then
        printf '镜像 %s 不存在或平台不匹配，未替换现有配置。\n' "$image" >&2; exit 1
    fi
done
printf '%s\n' '两份应用镜像已经离线导入；接下来只使用本地镜像。'

backup_dir=$(mktemp -d "$target_dir/.offline-backup.XXXXXX")
cp "$target_dir/compose.yaml" "$backup_dir/compose.yaml"
cp "$target_dir/.env" "$backup_dir/.env"
printf '原配置已备份到：%s\n' "$backup_dir"

# Do not source .env as shell code. Preserve the existing bind address/port.
unset NIGHTWAVE_BIND_IP NIGHTWAVE_PORT MUSIC_LIBRARY_PATH MUSIC_UID MUSIC_GID
sed '/^MUSIC_LIBRARY_PATH=/d; /^MUSIC_UID=/d; /^MUSIC_GID=/d' "$target_dir/.env" > "$backup_dir/new.env"
printf '\nMUSIC_LIBRARY_PATH=%s\nMUSIC_UID=1000\nMUSIC_GID=1001\n' "$music_path" >> "$backup_dir/new.env"
docker compose --project-directory "$target_dir" --env-file "$backup_dir/new.env" \
    -p nightwave-music -f "$source_dir/compose.yaml" config --quiet

config_replaced=no
finish() {
    result=$?
    if [ "$result" -ne 0 ] && [ "$config_replaced" = yes ]; then
        printf '\n升级或验证没有完成，备份保留在：%s\n' "$backup_dir" >&2
        printf '%s\n' '需要恢复原配置时，在当前终端执行下面三条命令：' >&2
        printf "cp '%s/compose.yaml' '%s/compose.yaml'\n" "$backup_dir" "$target_dir" >&2
        printf "cp '%s/.env' '%s/.env'\n" "$backup_dir" "$target_dir" >&2
        printf "sudo docker compose --project-directory '%s' --env-file '%s/.env' -p nightwave-music -f '%s/compose.yaml' up -d --no-build --pull never\n" "$target_dir" "$target_dir" "$target_dir" >&2
    fi
}
trap finish EXIT
config_replaced=yes
cp "$source_dir/compose.yaml" "$target_dir/compose.yaml"
cp "$backup_dir/new.env" "$target_dir/.env"

compose() {
    docker compose --project-directory "$target_dir" --env-file "$target_dir/.env" \
        -p nightwave-music -f "$target_dir/compose.yaml" "$@"
}
compose config --quiet
compose up -d --no-build --pull never --force-recreate cache-init library web
compose exec -T web nginx -t

home_status=$(curl --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 \
    --max-time 15 --output /dev/null --write-out '%{http_code}' "http://$bind_ip:$port/")
if [ "$home_status" != 200 ]; then
    printf '首页检查失败：HTTP %s\n' "$home_status" >&2; exit 1
fi
if ! library_result=$(curl --fail --silent --show-error --max-time 180 "http://$bind_ip:$port/api/library" | \
    compose exec -T library python -c 'import json,sys; data=json.load(sys.stdin); assert data.get("mode")=="library"; tracks=data.get("tracks",[]); assert isinstance(tracks,list); print("曲库扫描数量：",len(tracks)); print("提示：", "部分文件或目录无法读取，请检查只读挂载和读取权限。" if data.get("warning") else "无"); print("首曲ID="+(tracks[0]["id"] if tracks else "")); raise SystemExit(1 if not tracks else 0)'); then
    printf '%s\n' "$library_result" | sed '/^首曲ID=/d'
    printf '%s\n' '曲库接口验证失败，或扫描结果为空。没有完成音频读取验证。' >&2; exit 1
fi
printf '%s\n' "$library_result" | sed '/^首曲ID=/d'
first_track=$(printf '%s\n' "$library_result" | sed -n 's/^首曲ID=//p')
case "$first_track" in ''|*[!0-9a-f]*) printf '%s\n' '音频 ID 检查失败。' >&2; exit 1 ;; esac
if [ "${#first_track}" -ne 32 ]; then
    printf '%s\n' '音频 ID 长度检查失败。' >&2; exit 1
fi
range_status=$(curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' \
    -H 'Range: bytes=0-99' "http://$bind_ip:$port/api/audio/$first_track")
if [ "$range_status" != 206 ]; then
    printf '真实音频 Range 检查失败：HTTP %s\n' "$range_status" >&2; exit 1
fi
printf '%s\n' '首页 HTTP 200；曲库接口 HTTP 200；真实音频 Range HTTP 206。'
compose ps
printf '曲库离线版已启动，请刷新：http://%s:%s/\n' "$bind_ip" "$port"
printf '%s\n' '曲库保持只读挂载。添加音乐后，在页面点击刷新曲库。'

#!/bin/sh
set -eu

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
target_dir=${1:-/vol1/1000/Docker/nightwave-music/nightwave-fnos}
case "$target_dir" in
    /vol1/1000/Docker/nightwave-music|/vol1/1000/Docker/nightwave-music/nightwave-fnos) ;;
    *) printf '目标目录不在已确认的音乐站位置：%s\n' "$target_dir" >&2; exit 1 ;;
esac
if [ "$source_dir" = "$target_dir" ]; then
    printf '%s\n' '请把新版包解压到单独的临时文件夹，再运行升级；不要先覆盖原目录。' >&2
    exit 1
fi
if [ -L "$target_dir" ]; then
    printf '%s\n' '目标目录是符号链接，未进行升级。' >&2
    exit 1
fi
for required in compose.yaml .env Dockerfile Dockerfile.api nginx.conf .dockerignore deploy.sh README.md server/library_server.py server/requirements.txt site/index.html site/style.css site/app.js; do
    if [ ! -f "$source_dir/$required" ]; then
        printf '新版包缺少文件：%s\n' "$required" >&2; exit 1
    fi
done
if [ ! -f "$target_dir/compose.yaml" ] || [ ! -f "$target_dir/.env" ]; then
    printf '%s\n' '目标目录中没有现有 Compose 配置或 .env，未进行升级。' >&2
    exit 1
fi
for item in compose.yaml .env Dockerfile Dockerfile.api nginx.conf .dockerignore site server; do
    if [ -L "$target_dir/$item" ]; then
        printf '目标项 %s 是符号链接，未进行升级，请先检查。\n' "$item" >&2; exit 1
    fi
done
if [ -n "$(find "$source_dir/site" "$source_dir/server" -type l -print)" ]; then
    printf '%s\n' '新版包内有符号链接，未进行升级。' >&2; exit 1
fi
if [ -d "$target_dir/site" ] && [ -n "$(find "$target_dir/site" -type l -print)" ]; then
    printf '%s\n' '现有网站文件中有符号链接，未进行升级。' >&2; exit 1
fi
if [ -d "$target_dir/server" ] && [ -n "$(find "$target_dir/server" -type l -print)" ]; then
    printf '%s\n' '现有曲库服务文件中有符号链接，未进行升级。' >&2; exit 1
fi

music_path='/vol1/1000/数据/音乐'
if [ ! -d "$music_path" ] || [ ! -r "$music_path" ] || [ ! -x "$music_path" ]; then
    printf '当前账号不能访问曲库目录：%s，未进行升级。\n' "$music_path" >&2; exit 1
fi

bind_ip=$(sed -n 's/^NIGHTWAVE_BIND_IP=//p' "$target_dir/.env")
port=$(sed -n 's/^NIGHTWAVE_PORT=//p' "$target_dir/.env")
case "$bind_ip" in ''|*[!0-9.]*) printf '%s\n' '现有 .env 绑定地址无效。' >&2; exit 1 ;; esac
case "$port" in ''|*[!0-9]*) printf '%s\n' '现有 .env 端口无效。' >&2; exit 1 ;; esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    printf '%s\n' '现有 .env 端口超出范围。' >&2; exit 1
fi
export NIGHTWAVE_BIND_IP="$bind_ip" NIGHTWAVE_PORT="$port"
export MUSIC_LIBRARY_PATH="$music_path" MUSIC_UID=1000 MUSIC_GID=1001

if ! command -v docker >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    printf '%s\n' '需要 Docker 和 curl，未进行升级。' >&2; exit 1
fi
if ! docker info >/dev/null 2>&1; then
    printf '%s\n' '请在当前终端输入 NAS 的 sudo 密码。'
    sudo -v
    docker() { command sudo docker "$@"; }
    docker info >/dev/null
fi

existing_ids=$(docker ps --all --filter label=com.docker.compose.project=nightwave-music \
    --filter label=com.docker.compose.service=web --format '{{.ID}}')
if [ -z "$existing_ids" ]; then
    printf '%s\n' '没有找到现有音乐站容器，首次部署请使用 deploy.sh。' >&2; exit 1
fi
for container_id in $existing_ids; do
    current_dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container_id")
    if [ "$current_dir" != "$target_dir" ]; then
        printf '现有项目目录是 %s，与目标 %s 不同，未进行升级。\n' "$current_dir" "$target_dir" >&2; exit 1
    fi
done

docker compose --project-directory "$source_dir" --env-file "$source_dir/.env" \
    -p nightwave-music -f "$source_dir/compose.yaml" config --quiet
docker compose --project-directory "$source_dir" --env-file "$source_dir/.env" \
    -p nightwave-music -f "$source_dir/compose.yaml" build library web

backup_dir=$(mktemp -d "$target_dir/.library-backup.XXXXXX")
for item in compose.yaml .env Dockerfile Dockerfile.api nginx.conf .dockerignore deploy.sh README.md site server; do
    if [ -e "$target_dir/$item" ]; then cp -R "$target_dir/$item" "$backup_dir/$item"; fi
done
printf '原网站和配置已备份到：%s\n' "$backup_dir"

for item in compose.yaml Dockerfile Dockerfile.api nginx.conf .dockerignore deploy.sh README.md; do
    cp "$source_dir/$item" "$target_dir/$item"
done
mkdir -p "$target_dir/site" "$target_dir/server"
cp -R "$source_dir/site/." "$target_dir/site/"
cp "$source_dir/server/library_server.py" "$target_dir/server/library_server.py"
cp "$source_dir/server/requirements.txt" "$target_dir/server/requirements.txt"

env_tmp=$(mktemp "$target_dir/.env-library.XXXXXX")
sed '/^MUSIC_LIBRARY_PATH=/d; /^MUSIC_UID=/d; /^MUSIC_GID=/d' "$target_dir/.env" > "$env_tmp"
printf '\nMUSIC_LIBRARY_PATH=%s\nMUSIC_UID=1000\nMUSIC_GID=1001\n' "$music_path" >> "$env_tmp"
cat "$env_tmp" > "$target_dir/.env"

compose() {
    docker compose --project-directory "$target_dir" --env-file "$target_dir/.env" \
        -p nightwave-music -f "$target_dir/compose.yaml" "$@"
}
compose config --quiet
compose up -d --no-build --force-recreate web library
compose exec -T web nginx -t

if ! home_status=$(curl --silent --show-error --max-time 10 --output /dev/null --write-out '%{http_code}' "http://$bind_ip:$port/"); then
    compose logs --tail=30 web library; exit 1
fi
if [ "$home_status" != 200 ]; then
    compose logs --tail=30 web library
    printf '首页检查失败：HTTP %s\n' "$home_status" >&2; exit 1
fi
library_result=$(curl --fail --silent --show-error --max-time 180 "http://$bind_ip:$port/api/library" | compose exec -T library python -c 'import json,sys; data=json.load(sys.stdin); assert data.get("mode")=="library"; tracks=data.get("tracks",[]); print("曲库扫描数量：",len(tracks)); print("提示：",data.get("warning") or "无"); print("首曲ID="+(tracks[0]["id"] if tracks else "")); raise SystemExit(1 if data.get("warning") and not tracks else 0)')
printf '%s\n' "$library_result" | sed '/^首曲ID=/d'
first_track=$(printf '%s\n' "$library_result" | sed -n 's/^首曲ID=//p')
case "$first_track" in *[!0-9a-f]*) printf '%s\n' '音频 ID 检查失败。' >&2; exit 1 ;; esac
if [ -n "$first_track" ]; then
    range_status=$(curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' -H 'Range: bytes=0-99' "http://$bind_ip:$port/api/audio/$first_track")
    if [ "$range_status" != 206 ]; then
        compose logs --tail=30 web library
        printf '真实音频 Range 检查失败：HTTP %s\n' "$range_status" >&2; exit 1
    fi
    printf '%s\n' '首页 HTTP 200；曲库接口 HTTP 200；真实音频 Range HTTP 206。'
fi
compose ps
printf '曲库版已启动，请刷新：http://%s:%s/\n' "$bind_ip" "$port"
printf '%s\n' '曲库只读挂载。添加音乐后，在页面点击刷新曲库。'

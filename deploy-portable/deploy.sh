#!/bin/sh
set -eu
umask 077

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
music_path=''
port=18990
bind_ip=127.0.0.1
music_uid=$(id -u)
music_gid=$(id -g)
project=nightwave-portable
usage() {
    printf '%s\n' '用法：sh deploy.sh --music-path /绝对/音乐目录 [--port 18990] [--bind-ip 127.0.0.1] [--uid 1000] [--gid 1000] [--project nightwave-portable]'
}
while [ "$#" -gt 0 ]; do
    case "$1" in
        --help|-h) usage; exit 0 ;;
        --music-path|--port|--bind-ip|--uid|--gid|--project)
            option=$1
            if [ "$#" -lt 2 ]; then printf '参数缺少值：%s\n' "$option" >&2; exit 1; fi
            case "$option" in
                --music-path) music_path=$2 ;;
                --port) port=$2 ;;
                --bind-ip) bind_ip=$2 ;;
                --uid) music_uid=$2 ;;
                --gid) music_gid=$2 ;;
                --project) project=$2 ;;
            esac
            shift 2 ;;
        *) printf '未知参数：%s\n' "$1" >&2; usage >&2; exit 1 ;;
    esac
done
for command_name in docker curl awk sed tr sha256sum mktemp; do
    if ! command -v "$command_name" >/dev/null 2>&1; then
        printf '缺少命令：%s。尚未更改部署。\n' "$command_name" >&2; exit 1
    fi
done
for file in compose.yaml .env.example deploy.sh deploy.ps1 README.md package.env nightwave-images.tar SHA256SUMS.txt; do
    if [ ! -f "$source_dir/$file" ] || [ -L "$source_dir/$file" ]; then
        printf '完整离线包缺少普通文件：%s\n' "$file" >&2; exit 1
    fi
done
if ! awk '
    NF != 2 { exit 1 }
    length($1) != 64 || $1 ~ /[^0-9a-fA-F]/ { exit 1 }
    $2 != "compose.yaml" && $2 != ".env.example" && $2 != "deploy.sh" &&
        $2 != "deploy.ps1" && $2 != "README.md" && $2 != "package.env" &&
        $2 != "nightwave-images.tar" { exit 1 }
    { if (++seen[$2] != 1) exit 1 }
    END { if (seen["compose.yaml"] != 1 || seen[".env.example"] != 1 ||
        seen["deploy.sh"] != 1 || seen["deploy.ps1"] != 1 || seen["README.md"] != 1 ||
        seen["package.env"] != 1 || seen["nightwave-images.tar"] != 1) exit 1 }
' "$source_dir/SHA256SUMS.txt"; then
    printf '%s\n' '哈希清单格式或包内文件范围错误。尚未更改部署。' >&2; exit 1
fi
(cd -- "$source_dir" && sha256sum -c SHA256SUMS.txt)
manifest_hash=$(sha256sum "$source_dir/SHA256SUMS.txt" | awk '{print $1}')
if ! awk -F= '
    NF != 2 { exit 1 }
    $1 != "IMAGE_VERSION" && $1 != "IMAGE_OS" && $1 != "IMAGE_ARCH" { exit 1 }
    { if (++seen[$1] != 1) exit 1 }
    $1 == "IMAGE_VERSION" && ($2 !~ /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/ || length($2) > 128) { exit 1 }
    $1 == "IMAGE_OS" && $2 != "linux" { exit 1 }
    $1 == "IMAGE_ARCH" && $2 != "amd64" && $2 != "arm64" { exit 1 }
    END { if (seen["IMAGE_VERSION"] != 1 || seen["IMAGE_OS"] != 1 || seen["IMAGE_ARCH"] != 1) exit 1 }
' "$source_dir/package.env"; then
    printf '%s\n' '包内镜像信息无效。尚未更改部署。' >&2; exit 1
fi
image_version=$(sed -n 's/^IMAGE_VERSION=//p' "$source_dir/package.env")
image_arch=$(sed -n 's/^IMAGE_ARCH=//p' "$source_dir/package.env")
case "$music_path" in /*) ;; *) printf '%s\n' '请用 --music-path 指定音乐的绝对路径。' >&2; exit 1 ;; esac
if [ ! -d "$music_path" ] || [ ! -r "$music_path" ] || [ ! -x "$music_path" ]; then
    printf '%s\n' '当前账号无法读取音乐目录。尚未更改部署。' >&2; exit 1
fi
music_path=$(CDPATH= cd -- "$music_path" && pwd -P)
case "$project" in ''|[!a-z0-9]*|*[!a-z0-9_-]*) printf '%s\n' '项目名仅允许小写字母、数字、下划线、短横线，且以字母或数字开头。' >&2; exit 1 ;; esac
for numeric in "$port" "$music_uid" "$music_gid"; do
    case "$numeric" in ''|*[!0-9]*) printf '%s\n' '端口和 UID/GID 必须是正整数。' >&2; exit 1 ;; esac
    if [ "${#numeric}" -gt 10 ]; then printf '%s\n' '数字参数超出范围。' >&2; exit 1; fi
done
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ] || [ "$music_uid" -lt 1 ] || [ "$music_uid" -gt 2147483647 ] || [ "$music_gid" -lt 1 ] || [ "$music_gid" -gt 2147483647 ]; then
    printf '%s\n' '端口须为 1–65535，UID/GID 须为 1–2147483647；后端禁止使用 root。' >&2; exit 1
fi
case "$bind_ip" in ''|*[!0-9.]*) printf '%s\n' '绑定地址必须是 IPv4 地址。' >&2; exit 1 ;; esac
if ! printf '%s\n' "$bind_ip" | awk -F. 'NF != 4 { exit 1 } { for(i=1;i<=4;i++) if($i == "" || $i < 0 || $i > 255) exit 1 }'; then
    printf '%s\n' '绑定地址必须是有效 IPv4 地址。' >&2; exit 1
fi
# Single-quoted dotenv values preserve spaces, Chinese names, # and $ literally.
for value in "$music_path"; do
    case "$value" in *"'"*) printf '%s\n' '路径和 URL 不支持单引号；URL 可将它编码为 %27。' >&2; exit 1 ;; esac
    if [ "$(printf '%s' "$value" | tr -d '\r\n')" != "$value" ]; then printf '%s\n' '路径和 URL 不支持换行。' >&2; exit 1; fi
done
if ! docker info >/dev/null 2>&1; then
    if ! command -v sudo >/dev/null 2>&1; then printf '%s\n' 'Docker 未启动或当前账号没有访问权限。' >&2; exit 1; fi
    printf '%s\n' 'Docker 可能需要管理员权限，请只在本终端输入 sudo 密码。'
    sudo -v
    docker() { command sudo docker "$@"; }
    docker info >/dev/null
fi
docker_platform=$(docker info --format '{{.OSType}}/{{.Architecture}}')
case "$docker_platform" in
    linux/amd64|linux/x86_64) docker_arch=amd64 ;;
    linux/arm64|linux/aarch64) docker_arch=arm64 ;;
    *) printf '不支持当前 Docker 平台：%s。需要 Linux 容器。\n' "$docker_platform" >&2; exit 1 ;;
esac
if [ "$docker_arch" != "$image_arch" ]; then
    printf '离线包是 %s，当前 Docker 是 %s。请换成对应架构包，尚未导入镜像。\n' "$image_arch" "$docker_arch" >&2; exit 1
fi
docker compose version >/dev/null
project_ids=$(docker ps --all --filter "label=com.docker.compose.project=$project" --format '{{.ID}}')
for container_id in $project_ids; do
    current_dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container_id")
    if [ "$current_dir" != "$source_dir" ]; then
        printf '项目 %s 已属于 %s。请选择其他 --project，未修改它。\n' "$project" "$current_dir" >&2; exit 1
    fi
done
if docker volume inspect "${project}_cache" >/dev/null 2>&1; then
    volume_project=$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "${project}_cache")
    volume_role=$(docker volume inspect --format '{{index .Labels "io.nightwave.role"}}' "${project}_cache")
    if [ "$volume_project" != "$project" ] || [ "$volume_role" != metadata-cache ]; then
        printf '%s\n' '同名缓存卷不属于本音乐站，未修改它。请换项目名。' >&2; exit 1
    fi
fi
runtime_env="$source_dir/.env.runtime"
runtime_hash=''
if [ -e "$runtime_env" ] || [ -L "$runtime_env" ]; then
    if [ ! -f "$runtime_env" ] || [ -L "$runtime_env" ]; then printf '%s\n' '.env.runtime 不是普通文件，未替换。' >&2; exit 1; fi
    previous_project=$(sed -n 's/^NIGHTWAVE_PROJECT=//p' "$runtime_env")
    previous_uid=$(sed -n 's/^MUSIC_UID=//p' "$runtime_env")
    previous_gid=$(sed -n 's/^MUSIC_GID=//p' "$runtime_env")
    if [ "$previous_project" != "$project" ]; then
        printf '%s\n' '当前目录已有另一项目的启动配置。请使用单独的解压目录，原配置未修改。' >&2; exit 1
    fi
    if [ "$previous_uid" != "$music_uid" ] || [ "$previous_gid" != "$music_gid" ]; then
        printf '%s\n' '已有缓存请保持原 UID/GID；要使用其他账号，请用新的目录和项目名。原缓存未修改。' >&2; exit 1
    fi
    runtime_hash=$(sha256sum "$runtime_env" | awk '{print $1}')
fi
docker load --input "$source_dir/nightwave-images.tar"
for image in "nightwave-music:$image_version" "nightwave-library:$image_version"; do
    actual_platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
    if [ "$actual_platform" != "linux/$image_arch" ]; then printf '镜像平台错误：%s\n' "$image" >&2; exit 1; fi
done
for file in compose.yaml .env.example deploy.sh deploy.ps1 README.md package.env nightwave-images.tar SHA256SUMS.txt; do
    if [ ! -f "$source_dir/$file" ] || [ -L "$source_dir/$file" ]; then printf '包内文件发生变化：%s\n' "$file" >&2; exit 1; fi
done
if [ "$(sha256sum "$source_dir/SHA256SUMS.txt" | awk '{print $1}')" != "$manifest_hash" ]; then
    printf '%s\n' '哈希清单在检查期间发生变化，未替换启动配置。' >&2; exit 1
fi
(cd -- "$source_dir" && sha256sum -c SHA256SUMS.txt)
if [ -n "$runtime_hash" ]; then
    if [ ! -f "$runtime_env" ] || [ -L "$runtime_env" ] || [ "$(sha256sum "$runtime_env" | awk '{print $1}')" != "$runtime_hash" ]; then
        printf '%s\n' '原启动配置在检查期间发生变化，未替换它。' >&2; exit 1
    fi
elif [ -e "$runtime_env" ] || [ -L "$runtime_env" ]; then
    printf '%s\n' '检查期间出现了新的启动配置，未替换它。' >&2; exit 1
fi
temporary_env=$(mktemp "$source_dir/.runtime-env.XXXXXX")
trap 'rm -f -- "$temporary_env"' EXIT HUP INT TERM
{
    printf 'NIGHTWAVE_PROJECT=%s\nIMAGE_VERSION=%s\n' "$project" "$image_version"
    printf "MUSIC_LIBRARY_PATH='%s'\n" "$music_path"
    printf 'NIGHTWAVE_BIND_IP=%s\nNIGHTWAVE_PORT=%s\nMUSIC_UID=%s\nMUSIC_GID=%s\n' "$bind_ip" "$port" "$music_uid" "$music_gid"
} > "$temporary_env"
unset NIGHTWAVE_PROJECT IMAGE_VERSION MUSIC_LIBRARY_PATH NIGHTWAVE_BIND_IP NIGHTWAVE_PORT MUSIC_UID MUSIC_GID
docker compose --project-directory "$source_dir" --env-file "$temporary_env" -p "$project" -f "$source_dir/compose.yaml" config --quiet
if [ -f "$runtime_env" ]; then
    backup_env=$(mktemp "$source_dir/.env.runtime.backup.XXXXXX")
    cp "$runtime_env" "$backup_env"
    printf '原启动配置已保留：%s\n' "$backup_env"
fi
mv -- "$temporary_env" "$runtime_env"
compose() { docker compose --project-directory "$source_dir" --env-file "$runtime_env" -p "$project" -f "$source_dir/compose.yaml" "$@"; }
compose up -d --no-build --pull never --force-recreate cache-init library web
compose exec -T web nginx -t
check_ip=$bind_ip
if [ "$check_ip" = 0.0.0.0 ]; then check_ip=127.0.0.1; fi
base_url="http://$check_ip:$port"
home_status=$(curl --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 --max-time 15 --output /dev/null --write-out '%{http_code}' "$base_url/")
if [ "$home_status" != 200 ]; then printf '首页检查失败：HTTP %s\n' "$home_status" >&2; exit 1; fi
result=$(curl --fail --silent --show-error --max-time 180 "$base_url/api/library" | compose exec -T library python -c 'import json,sys; d=json.load(sys.stdin); assert d.get("mode")=="library"; t=d.get("tracks",[]); assert isinstance(t,list); print("songs="+str(len(t))); print("warning="+str(d.get("warning") or "")); print("id="+(t[0]["id"] if t else ""))')
printf '%s\n' "$result" | sed '/^id=/d'
first_id=$(printf '%s\n' "$result" | sed -n 's/^id=//p')
if [ -n "$first_id" ]; then
    case "$first_id" in *[!0-9a-f]*) printf '%s\n' '曲库音频 ID 无效。' >&2; exit 1 ;; esac
    if [ "${#first_id}" -ne 32 ]; then printf '%s\n' '曲库音频 ID 长度无效。' >&2; exit 1; fi
    status=$(curl --silent --show-error --max-time 20 --output /dev/null --write-out '%{http_code}' -H 'Range: bytes=0-99' "$base_url/api/audio/$first_id")
    if [ "$status" != 206 ]; then printf '音频 Range 检查失败：HTTP %s\n' "$status" >&2; exit 1; fi
    printf '%s\n' '首页和曲库接口 HTTP 200，真实音频 Range HTTP 206。'
else
    printf '%s\n' '首页和曲库接口 HTTP 200。曲库为空，尚未验证音频读取；添加可读取的音乐后刷新曲库。'
fi
compose ps
printf '本机地址：http://%s:%s/\n' "$check_ip" "$port"
if [ "$bind_ip" = 0.0.0.0 ]; then printf '局域网设备请访问：http://这台设备的局域网IP:%s/\n' "$port"; fi
printf '%s\n' '缓存卷和音乐均保留。再次运行时请使用相同目录、项目名、UID/GID和需要的参数。'

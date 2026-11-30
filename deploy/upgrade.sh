#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$project_dir"

for required in .env SHA256SUMS.txt compose.yaml Dockerfile Dockerfile.api .dockerignore nginx.conf \
    server/library_server.py server/metadata_cache.py server/playlist_store.py server/requirements.txt \
    site/index.html site/app.js site/style.css site/assets/night.wav; do
    if [ ! -f "$required" ]; then
        printf '升级包缺少文件：%s。请检查解压结果。\n' "$required" >&2
        exit 1
    fi
done

if ! command -v sha256sum >/dev/null 2>&1; then
    printf '%s\n' '当前系统没有 sha256sum，无法验证升级包。' >&2
    exit 1
fi
if ! (CDPATH= cd -- "$project_dir/.." && sha256sum --status -c "$project_dir/SHA256SUMS.txt"); then
    printf '%s\n' '升级包校验失败，未修改正在运行的服务。' >&2
    exit 1
fi

project=$(sed -n 's/^NIGHTWAVE_PROJECT=//p' .env)
project=${project:-nightwave-docker}
if [ "$project" != nightwave-docker ]; then
    printf '当前 .env 的项目名是 %s；本升级包只匹配 nightwave-docker，未做任何修改。\n' "$project" >&2
    exit 1
fi

music_path=$(sed -n 's/^MUSIC_LIBRARY_PATH=//p' .env)
if [ -z "$music_path" ] || [ ! -d "$music_path" ]; then
    printf '曲库目录不存在：%s。请检查现有 .env。\n' "${music_path:-未设置}" >&2
    exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
    printf '%s\n' '没有找到 Docker，请先确认 Debian 的 Docker 服务已安装并启动。' >&2
    exit 1
fi
if ! docker info >/dev/null 2>&1; then
    if ! command -v sudo >/dev/null 2>&1; then
        printf '%s\n' '当前账号没有 Docker 权限，且没有 sudo。' >&2
        exit 1
    fi
    printf '%s\n' '操作 Docker 需要管理员权限。请在当前终端输入 Debian 的 sudo 密码，不要发送到聊天。'
    sudo -v
    docker() { command sudo docker "$@"; }
    docker info >/dev/null
fi

compose() {
    docker compose --project-directory "$project_dir" --env-file "$project_dir/.env" \
        -p "$project" -f "$project_dir/compose.yaml" "$@"
}

compose config --quiet
services=$(docker ps --all --filter "label=com.docker.compose.project=$project" \
    --format '{{.Label "com.docker.compose.service"}}')
if ! printf '%s\n' "$services" | grep -qx web || ! printf '%s\n' "$services" | grep -qx library; then
    printf '%s\n' '没有找到 nightwave-docker 项目现有的 web 和 library 容器，未执行升级。' >&2
    printf '%s\n' '请确认 .env 与当前部署目录对应；不要用此脚本创建新项目。' >&2
    exit 1
fi

if ! docker volume inspect "${project}_metadata-cache" >/dev/null 2>&1; then
    printf '未找到现有缓存卷 %s_metadata-cache，未执行升级。\n' "$project" >&2
    exit 1
fi

printf '%s\n' '现有 .env、只读曲库挂载和缓存卷将继续使用；现在重建夜航镜像。'
compose build library web
compose up -d --no-build
compose exec -T web nginx -t

if ! compose exec -T --user nginx web sh -c 'test -x /usr/share/nginx/html && test -r /usr/share/nginx/html/index.html'; then
    printf '%s\n' '网页容器已更新，但 Nginx 工作用户无法读取首页。' >&2
    compose logs --tail=30 web
    exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
    printf '%s\n' '容器已更新；系统没有 curl，跳过 HTTP 首页检查，请用浏览器确认。' >&2
else
    bind_ip=$(sed -n 's/^NIGHTWAVE_BIND_IP=//p' .env)
    bind_ip=${bind_ip:-0.0.0.0}
    check_ip=$bind_ip
    if [ "$check_ip" = 0.0.0.0 ]; then check_ip=127.0.0.1; fi
    port=$(sed -n 's/^NIGHTWAVE_PORT=//p' .env)
    port=${port:-19090}
    if ! curl --fail --silent --show-error --max-time 10 --output /dev/null "http://$check_ip:$port/"; then
        printf '%s\n' '容器已更新，但首页访问检查失败，请检查下面日志。' >&2
        compose logs --tail=30 web
        exit 1
    fi
fi

compose exec -T library python -c 'import json,urllib.request; data=json.load(urllib.request.urlopen("http://127.0.0.1:8080/api/library",timeout=180)); print("曲库扫描数量：",len(data.get("tracks",[]))); print("提示：",data.get("warning") or "无"); raise SystemExit(1 if data.get("warning") and not data.get("tracks") else 0)'
compose ps
printf '\n夜航已升级。现有缓存卷和音乐目录保持原样，网页短暂重启后可继续访问。\n'

#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$project_dir"

for required in .env compose.yaml Dockerfile Dockerfile.api .dockerignore nginx.conf server/library_server.py server/metadata_cache.py server/playlist_store.py server/requirements.txt site/index.html site/style.css site/app.js; do
    if [ ! -f "$required" ]; then
        printf '部署包缺少文件：%s。请先检查解压目录。\n' "$required" >&2
        exit 1
    fi
done

bind_ip=$(sed -n 's/^NIGHTWAVE_BIND_IP=//p' .env)
port=$(sed -n 's/^NIGHTWAVE_PORT=//p' .env)
project=$(sed -n 's/^NIGHTWAVE_PROJECT=//p' .env)
project=${project:-nightwave-docker}
case "$bind_ip" in
    ''|*[!0-9.]*) printf '%s\n' '.env 中的绑定地址应填写 NAS 的局域网 IPv4 地址。' >&2; exit 1 ;;
esac
case "$project" in
    ''|[!a-z0-9]*|*[!a-z0-9_-]*) printf '%s\n' '.env 中的项目名只能以小写字母或数字开头，且只包含小写字母、数字、短横线和下划线。' >&2; exit 1 ;;
esac
case "$port" in
    ''|*[!0-9]*) printf '%s\n' '.env 中的端口必须是数字。' >&2; exit 1 ;;
esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    printf '%s\n' '.env 中的端口必须在 1 至 65535 之间。' >&2
    exit 1
fi
export NIGHTWAVE_BIND_IP="$bind_ip" NIGHTWAVE_PORT="$port"

if ! command -v docker >/dev/null 2>&1; then
    printf '%s\n' '没有找到 Docker，请先在飞牛中安装并启用 Docker。' >&2
    exit 1
fi

if ! docker info >/dev/null 2>&1; then
    if ! command -v sudo >/dev/null 2>&1; then
        printf '%s\n' '当前账号没有 Docker 权限，且没有 sudo。请使用飞牛 Docker 界面导入项目。' >&2
        exit 1
    fi
    printf '%s\n' '操作 Docker 需要管理员权限。请在当前终端输入 NAS 的 sudo 密码，不要发送到聊天。'
    sudo -v
    docker() { command sudo docker "$@"; }
    docker info >/dev/null
fi

compose() {
    docker compose --project-directory "$project_dir" --env-file "$project_dir/.env" \
        -p "$project" -f "$project_dir/compose.yaml" "$@"
}

compose config --quiet

existing_ids=$(docker ps --all --filter "label=com.docker.compose.project=$project" --format '{{.ID}}')
if [ -n "$existing_ids" ]; then
    printf '已存在 %s 项目的容器，本脚本不会覆盖或重建它。\n' "$project" >&2
    printf '请先检查：sudo docker compose -p "%s" -f "%s/compose.yaml" ps --all\n' "$project" "$project_dir" >&2
    exit 1
fi

if command -v ss >/dev/null 2>&1 && [ -n "$(ss -H -ltn "sport = :$port")" ]; then
    printf '端口 %s 已经被使用，未启动音乐站。\n' "$port" >&2
    exit 1
fi

music_path=$(sed -n 's/^MUSIC_LIBRARY_PATH=//p' .env)
if [ ! -d "$music_path" ]; then
    printf '曲库目录不存在：%s。请检查 .env 中的 MUSIC_LIBRARY_PATH。\n' "$music_path" >&2
    exit 1
fi

compose build library web
compose up -d --no-build
compose exec -T web nginx -t
compose ps

if ! compose exec -T --user nginx web sh -c 'test -x /usr/share/nginx/html && test -r /usr/share/nginx/html/index.html'; then
    printf '%s\n' '容器已创建，但 Nginx 工作用户不能读取网站目录或首页。' >&2
    printf '%s\n' '请先查看构建结果和下面日志，检查镜像内文件及是否仍有旧版目录挂载。' >&2
    compose logs --tail=30 web
    exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
    printf '%s\n' '容器已创建，但当前系统没有 curl，未完成首页访问检查。请先在浏览器验证。' >&2
    exit 1
fi
check_ip=$bind_ip
if [ "$check_ip" = 0.0.0.0 ]; then
    check_ip=127.0.0.1
fi
if ! curl --fail --silent --show-error --max-time 10 --output /dev/null "http://$check_ip:$port/"; then
    printf '%s\n' '容器已创建，但首页访问检查失败，请根据下面日志排查。' >&2
    compose logs --tail=30 web
    exit 1
fi

compose exec -T library python -c 'import json,urllib.request; data=json.load(urllib.request.urlopen("http://127.0.0.1:8080/api/library",timeout=180)); print("曲库扫描数量：",len(data.get("tracks",[]))); print("提示：",data.get("warning") or "无"); raise SystemExit(1 if data.get("warning") and not data.get("tracks") else 0)'

if [ "$bind_ip" = 0.0.0.0 ]; then
    printf '\n音乐站已启动并监听所有 IPv4 网卡的端口 %s。请用部署设备的局域网 IP 访问。\n' "$port"
else
    printf '\n音乐站已启动。请在同一局域网打开：http://%s:%s/\n' "$bind_ip" "$port"
fi
printf '%s\n' '首次打开后，点击歌曲开始播放。新加入音乐后可点击页面上的刷新曲库。'

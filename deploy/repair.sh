#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case "$project_dir" in
    /vol1/1000/Docker/nightwave-music|/vol1/1000/Docker/nightwave-music/nightwave-fnos) ;;
    *) printf '修复脚本不在已确认的音乐站目录内：%s\n' "$project_dir" >&2; exit 1 ;;
esac
cd "$project_dir"

for required in .env compose.yaml nginx.conf site/index.html site/style.css site/app.js site/assets/night.wav; do
    if [ ! -f "$required" ]; then
        printf '缺少文件：%s。请把 repair.sh 放在现有 compose.yaml 旁边。\n' "$required" >&2
        exit 1
    fi
done

bind_ip=$(sed -n 's/^NIGHTWAVE_BIND_IP=//p' .env)
port=$(sed -n 's/^NIGHTWAVE_PORT=//p' .env)
case "$bind_ip" in ''|*[!0-9.]*) printf '%s\n' '.env 绑定地址无效。' >&2; exit 1 ;; esac
case "$port" in ''|*[!0-9]*) printf '%s\n' '.env 端口无效。' >&2; exit 1 ;; esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    printf '%s\n' '.env 端口超出范围。' >&2
    exit 1
fi
export NIGHTWAVE_BIND_IP="$bind_ip" NIGHTWAVE_PORT="$port"

if ! command -v docker >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    printf '%s\n' '需要 Docker 和 curl，未进行修复。' >&2
    exit 1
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
    printf '%s\n' '没有找到现有音乐站容器；首次部署请使用 deploy.sh。' >&2
    exit 1
fi
for container_id in $existing_ids; do
    current_dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container_id")
    if [ "$current_dir" != "$project_dir" ]; then
        printf '现有项目目录为 %s，与脚本目录 %s 不同，未进行修复。\n' "$current_dir" "$project_dir" >&2
        exit 1
    fi
done

for item in compose.yaml Dockerfile .dockerignore; do
    if [ -L "$item" ]; then
        printf '配置文件 %s 是符号链接，未进行修复，请先检查它的实际位置。\n' "$item" >&2
        exit 1
    fi
done

backup_dir=$(mktemp -d "$project_dir/.repair-backup.XXXXXX")
for item in compose.yaml Dockerfile .dockerignore; do
    if [ -f "$item" ]; then cp -p "$item" "$backup_dir/$item"; fi
done
printf '原配置已备份到：%s\n' "$backup_dir"

cat > Dockerfile <<'NIGHTWAVE_DOCKERFILE'
FROM nginx:1.30.5-alpine3.24

COPY site/ /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
RUN find /usr/share/nginx/html -type d -exec chmod 755 {} \; \
    && find /usr/share/nginx/html -type f -exec chmod 644 {} \; \
    && chmod 644 /etc/nginx/conf.d/default.conf

USER nginx
RUN test -x /usr/share/nginx/html \
    && test -r /usr/share/nginx/html/index.html \
    && test -r /usr/share/nginx/html/assets/night.wav
USER root
NIGHTWAVE_DOCKERFILE

cat > .dockerignore <<'NIGHTWAVE_DOCKERIGNORE'
**
!Dockerfile
!nginx.conf
!site/
!site/**
NIGHTWAVE_DOCKERIGNORE

cat > compose.yaml <<'NIGHTWAVE_COMPOSE'
name: nightwave-music

services:
  web:
    image: nightwave-music:local
    build:
      context: .
      dockerfile: Dockerfile
    entrypoint: ["nginx"]
    command: ["-g", "daemon off;"]
    restart: unless-stopped
    ports:
      - "${NIGHTWAVE_BIND_IP:-127.0.0.1}:${NIGHTWAVE_PORT:-18990}:80"
    read_only: true
    tmpfs:
      - /var/cache/nginx
      - /var/run
NIGHTWAVE_COMPOSE

compose() {
    docker compose --project-directory "$project_dir" --env-file "$project_dir/.env" \
        -p nightwave-music -f "$project_dir/compose.yaml" "$@"
}

compose config --quiet
compose build web
compose up -d --no-deps --no-build web
new_id=$(compose ps -q web)
if [ -z "$new_id" ]; then
    printf '%s\n' '没有找到重建后的 web 容器，请检查 Compose 输出。' >&2
    exit 1
fi
bind_mounts=$(docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{println .Destination}}{{end}}{{end}}' "$new_id")
if [ -n "$bind_mounts" ]; then
    printf '容器仍有宿主机目录挂载，尚未切换到镜像内网页：\n%s\n' "$bind_mounts" >&2
    exit 1
fi
compose exec -T web nginx -t
compose exec -T --user nginx web sh -c 'test -x /usr/share/nginx/html && test -r /usr/share/nginx/html/index.html && test -r /usr/share/nginx/html/assets/night.wav'

if ! home_status=$(curl --silent --show-error --max-time 10 --output /dev/null --write-out '%{http_code}' "http://$bind_ip:$port/"); then
    compose logs --tail=30 web
    printf '%s\n' '首页连接失败，请保留 curl 错误和日志继续排查。' >&2
    exit 1
fi
if ! audio_status=$(curl --silent --show-error --max-time 10 --output /dev/null --write-out '%{http_code}' \
    --header 'Range: bytes=0-99' "http://$bind_ip:$port/assets/night.wav"); then
    compose logs --tail=30 web
    printf '%s\n' '音频连接失败，请保留 curl 错误和日志继续排查。' >&2
    exit 1
fi
printf '首页 HTTP %s；音频 Range HTTP %s\n' "$home_status" "$audio_status"
if [ "$home_status" != 200 ] || [ "$audio_status" != 206 ]; then
    compose logs --tail=30 web
    printf '%s\n' '访问检查未通过，请保留上面的输出继续排查。' >&2
    exit 1
fi
compose ps
printf '修复检查通过，请打开：http://%s:%s/\n' "$bind_ip" "$port"

#!/bin/sh
set -eu
umask 077

source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
if [ "$(id -u)" -ne 0 ]; then
    printf '%s\n' '请在自己的 NAS 终端使用 sudo sh install-https.sh。' >&2; exit 1
fi
if [ "$source_dir" != /srv/nightwave-https ]; then
    printf '%s\n' '此配置只用于已核对的 nightwave-https 新目录，未启动。' >&2; exit 1
fi
for file in compose.yaml nginx.template.conf entrypoint.sh install-https.sh README.md SHA256SUMS.txt; do
    if [ ! -f "$source_dir/$file" ] || [ -L "$source_dir/$file" ]; then
        printf '缺少普通文件：%s\n' "$file" >&2; exit 1
    fi
done
if ! awk 'NF != 2 || length($1) != 64 || $1 ~ /[^0-9a-fA-F]/ { exit 1 }
    $2 != "compose.yaml" && $2 != "nginx.template.conf" && $2 != "entrypoint.sh" &&
    $2 != "install-https.sh" && $2 != "README.md" { exit 1 }
    { seen[$2]++; if (seen[$2] != 1) exit 1 }
    END { if (seen["compose.yaml"] != 1 || seen["nginx.template.conf"] != 1 ||
        seen["entrypoint.sh"] != 1 || seen["install-https.sh"] != 1 || seen["README.md"] != 1) exit 1 }
' "$source_dir/SHA256SUMS.txt"; then
    printf '%s\n' 'HTTPS 文件清单不完整，未启动。' >&2; exit 1
fi
(cd "$source_dir" && sha256sum -c SHA256SUMS.txt)

command -v docker >/dev/null
command -v openssl >/dev/null
command -v curl >/dev/null
docker network inspect nightwave-music_default >/dev/null
working_dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' nightwave-music-web-1)
if [ "$working_dir" != /srv/nightwave-music/nightwave-fnos ]; then
    printf '%s\n' '现有夜航项目目录不符，未启动 HTTPS。' >&2; exit 1
fi
image=$(sed -n 's/^    image: //p' "$source_dir/compose.yaml")
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
if [ "$platform" != linux/amd64 ]; then printf '%s\n' '现有 Nginx 镜像平台不符。' >&2; exit 1; fi
for container in $(docker ps --all --filter label=com.docker.compose.project=nightwave-https --format '{{.ID}}'); do
    owner_dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
    if [ "$owner_dir" != "$source_dir" ]; then printf '%s\n' '同名 HTTPS 项目不属于本目录。' >&2; exit 1; fi
done

private="$source_dir/private"
if [ -L "$private" ]; then printf '%s\n' '登录资料目录是符号链接，未启动。' >&2; exit 1; fi
mkdir -p "$private"
chmod 700 "$private"
for file in htpasswd login.txt curl.conf; do
    if [ -L "$private/$file" ]; then printf '%s\n' '登录资料不可为符号链接。' >&2; exit 1; fi
done
if [ ! -e "$private/htpasswd" ] && [ ! -e "$private/login.txt" ] && [ ! -e "$private/curl.conf" ]; then
    password=$(openssl rand -base64 24)
    hashed=$(printf '%s\n' "$password" | openssl passwd -apr1 -stdin)
    printf 'nightwave:%s\n' "$hashed" > "$private/htpasswd"
    printf '用户名：nightwave\n密码：%s\n地址：https://music.example.com:18990/\n' "$password" > "$private/login.txt"
    printf 'user = "nightwave:%s"\n' "$password" > "$private/curl.conf"
    unset password hashed
elif [ ! -f "$private/htpasswd" ] || [ ! -f "$private/login.txt" ] || [ ! -f "$private/curl.conf" ]; then
    printf '%s\n' '登录资料不完整；没有重设或覆盖原登录资料。' >&2; exit 1
fi
chown root:101 "$private/htpasswd"
chmod 640 "$private/htpasswd"
chmod 600 "$private/login.txt" "$private/curl.conf"

compose() { docker compose --project-directory "$source_dir" -p nightwave-https -f "$source_dir/compose.yaml" "$@"; }
compose config --quiet
compose up -d --no-build --pull never

url=https://music.example.com:18990
resolve='music.example.com:18990:[2001:db8::10]'
unauthorized=$(curl --ipv6 --silent --show-error --retry 10 --retry-connrefused --retry-delay 1 --max-time 10 \
    --resolve "$resolve" --output /dev/null --write-out '%{http_code}' "$url/")
if [ "$unauthorized" != 401 ]; then printf 'HTTPS 登录保护检查失败：%s\n' "$unauthorized" >&2; exit 1; fi
home=$(curl --ipv6 --silent --show-error --max-time 15 --resolve "$resolve" --config "$private/curl.conf" \
    --output /dev/null --write-out '%{http_code}' "$url/")
if [ "$home" != 200 ]; then printf 'HTTPS 首页检查失败：%s\n' "$home" >&2; exit 1; fi
first=$(curl --ipv6 --fail --silent --show-error --max-time 180 --resolve "$resolve" --config "$private/curl.conf" "$url/api/library" | \
    python3 -c 'import json,sys; data=json.load(sys.stdin); assert data.get("mode")=="library"; tracks=data.get("tracks",[]); assert tracks; print(tracks[0]["id"])')
case "$first" in ''|*[!0-9a-f]*) printf '%s\n' '曲库音频 ID 无效。' >&2; exit 1 ;; esac
if [ "${#first}" -ne 32 ]; then printf '%s\n' '曲库音频 ID 长度无效。' >&2; exit 1; fi
audio=$(curl --ipv6 --silent --show-error --max-time 20 --resolve "$resolve" --config "$private/curl.conf" \
    --header 'Range: bytes=0-99' --output /dev/null --write-out '%{http_code}' "$url/api/audio/$first")
if [ "$audio" != 206 ]; then printf 'HTTPS 音频 Range 检查失败：%s\n' "$audio" >&2; exit 1; fi
printf '%s\n' 'HTTPS 已启动：证书校验通过，未登录 401，首页 200，真实音频 Range 206。'
printf '%s\n' '账号密码只保存在 NAS；在自己的 SSH 终端查看：'
printf '%s\n' 'sudo cat /srv/nightwave-https/private/login.txt'

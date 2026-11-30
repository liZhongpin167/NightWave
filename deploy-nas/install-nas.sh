#!/bin/sh
set -eu

package_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
music_path=${1:-/vol1/1000/数据/音乐}
if [ "$#" -gt 1 ]; then printf '%s\n' '用法：sh install-nas.sh [音乐目录绝对路径]' >&2; exit 1; fi
if ! command -v docker >/dev/null 2>&1; then printf '%s\n' '请先启用飞牛 Docker。' >&2; exit 1; fi
if ! command docker info >/dev/null 2>&1; then
    printf '%s\n' '请在当前 NAS 终端输入 sudo 密码。'
    sudo -v
    docker() { command sudo docker "$@"; }
    docker info >/dev/null
fi

music_uid=$(id -u)
music_gid=$(id -g)
contact=''
scrape_proxy=''
old_container=nightwave-music-library-1
if docker inspect "$old_container" >/dev/null 2>&1; then
    old_project=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$old_container")
    old_service=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$old_container")
    if [ "$old_project" = nightwave-music ] && [ "$old_service" = library ]; then
        old_user=$(docker inspect --format '{{.Config.User}}' "$old_container")
        case "$old_user" in
            *:*) music_uid=${old_user%%:*}; music_gid=${old_user#*:} ;;
            *) printf '%s\n' '旧曲库未使用数字 UID:GID，不能自动沿用。请用 deploy.sh 明确指定 --uid 和 --gid。' >&2; exit 1 ;;
        esac
    fi
fi
occupied=$(docker ps --filter publish=19090 --format '{{.Names}} {{.Label "com.docker.compose.project"}}')
if [ -n "$occupied" ] && printf '%s\n' "$occupied" | awk '$2 != "nightwave-nas-v41" { found=1 } END { exit !found }'; then
    printf '19090 已被其他 Docker 项目使用，未启动新版：\n%s\n' "$occupied" >&2; exit 1
fi
if [ -z "$occupied" ] && command -v ss >/dev/null 2>&1; then
    if [ -n "$(ss -H -ltn 'sport = :19090')" ]; then
        printf '%s\n' '19090 已被其他程序监听，未启动新版。' >&2; exit 1
    fi
fi

printf '新版项目：nightwave-nas-v41\n音乐目录：%s\n运行账号：%s:%s\n监听地址：0.0.0.0:19090\n' "$music_path" "$music_uid" "$music_gid"
sh "$package_dir/deploy.sh" \
    --music-path "$music_path" --port 19090 --bind-ip 0.0.0.0 \
    --project nightwave-nas-v41 --uid "$music_uid" --gid "$music_gid"

curl --fail --silent --show-error --max-time 15 http://127.0.0.1:19090/api/health -o /dev/null
curl --fail --silent --show-error --max-time 15 http://127.0.0.1:19090/api/playlists -o /dev/null
printf '%s\n' '曲库健康接口与歌单接口检查通过。旧实例尚未停止；确认新版能播放后，再执行 README 中的停止命令。'

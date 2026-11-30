#!/bin/sh
# Build both replacement images first; preserve the selected Compose project's
# environment, bind addresses, ports, music mounts and metadata cache volume.
set -eu
die() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -eq 1 ] || die 'Usage: sh update-full.sh <existing-compose-web-container>'
container=$1
package=$(
    CDPATH= cd -- "$(dirname -- "$0")" && pwd
)
for tool in docker sha256sum awk grep date; do command -v "$tool" >/dev/null 2>&1 || die "Missing command: $tool"; done
[ -f "$package/SHA256SUMS.txt" ] || die 'Package checksum manifest is missing.'
# The manifest is generated from our fixed list of shipped files. Reject path
# traversal and absolute paths before invoking sha256sum.
awk 'NF!=2 || length($1)!=64 || $1~/[^0-9a-f]/ || $2~/^\// || $2~/(^|\/)\.\.(\/|$)/ {bad=1} END {exit(bad || NR<10)}' "$package/SHA256SUMS.txt" || die 'Invalid package checksum manifest.'
(CDPATH= cd -- "$package" && sha256sum -c SHA256SUMS.txt) || die 'Package checksum verification failed.'
docker info >/dev/null 2>&1 || die 'Docker is not running or this account cannot access it.'
inspect() { docker inspect --format "$1" "$container"; }
[ "$(inspect '{{index .Config.Labels "com.docker.compose.service"}}')" = web ] || die 'Select the existing Compose web container.'
project=$(inspect '{{index .Config.Labels "com.docker.compose.project"}}')
directory=$(inspect '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
config=$(inspect '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
case "$project" in nightwave-*) ;; *) die 'The selected container is not a NightWave project.';; esac
case "$config" in /*) ;; *) die 'The Compose configuration path is invalid.';; esac
case "$config" in *,*) die 'Multiple Compose files are not supported by this updater.';; esac
[ -d "$directory" ] && [ -f "$config" ] || die 'Original Compose project/configuration is unavailable.'
if [ -f "$directory/.env.runtime" ] && [ -f "$directory/.env" ]; then die 'Both .env and .env.runtime exist; cannot choose automatically.'
elif [ -f "$directory/.env.runtime" ]; then env_file="$directory/.env.runtime"
elif [ -f "$directory/.env" ]; then env_file="$directory/.env"
else die 'Original Compose environment file is missing.'; fi
compose() { docker compose --project-directory "$directory" --env-file "$env_file" -p "$project" -f "$config" "$@"; }
compose config --quiet
web_id=$(compose ps -a -q web)
library_id=$(compose ps -a -q library)
[ -n "$web_id" ] && [ -n "$library_id" ] || die 'Existing web and library containers are both required.'
[ "$web_id" = "$(inspect '{{.Id}}')" ] || die 'The selected container is not the current Compose web service.'
original_web=$(docker inspect --format '{{.Config.Image}}' "$web_id")
original_library=$(docker inspect --format '{{.Config.Image}}' "$library_id")
previous_web=$(docker inspect --format '{{.Image}}' "$web_id")
previous_library=$(docker inspect --format '{{.Image}}' "$library_id")
case "$original_web" in nightwave-music:*) ;; *) die 'Unsupported web image name.';; esac
case "$original_library" in nightwave-library:*) ;; *) die 'Unsupported library image name.';; esac
case "$original_web$original_library" in *@*) die 'Digest-pinned Compose image references are not supported.';; esac
configured_images=$(compose config --images)
printf '%s\n' "$configured_images" | grep -Fxq "$original_web" || die 'Compose web image differs from container image.'
printf '%s\n' "$configured_images" | grep -Fxq "$original_library" || die 'Compose library image differs from container image.'
for image in "$previous_web" "$previous_library"; do
    [ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" = linux/amd64 ] || die 'This update supports Linux amd64 only.'
done
# Retagging an image that another project also uses would change that project's
# next restart. Refuse that case; same-project cache/upload init containers are OK.
for other in $(docker ps -aq); do
    other_image=$(docker inspect --format '{{.Config.Image}}' "$other")
    if [ "$other_image" = "$original_web" ] || [ "$other_image" = "$original_library" ]; then
        [ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$other")" = "$project" ] || die 'Another project shares an image tag; assign this project a dedicated tag before upgrading.'
    fi
done
# Remote sources keep their own local mirror in the existing writable cache.
compose exec -T library python -c 'import os; from pathlib import Path; p=Path(os.environ.get("NIGHTWAVE_CACHE_ROOT", "")); assert os.environ.get("NIGHTWAVE_CACHE_ROOT") and p.is_dir() and os.access(p, os.W_OK), "A writable NIGHTWAVE_CACHE_ROOT is required"' || die 'A running library container with a writable metadata cache is required.'
compose exec -T library python -c 'import sys,glob; assert sys.version_info[:2] == (3,13) and glob.glob("/lib/ld-musl-*.so.1"), "This package requires the original Alpine CPython 3.13 API image"' || die 'The current API base does not match the bundled Linux musl Python 3.13 wheels.'
old_ports=$(
    docker port "$web_id" 80/tcp 2>/dev/null || true
)
stamp=$(date +%Y%m%d-%H%M%S)-$$
backup_web="nightwave-music:rollback-full-$stamp"
backup_library="nightwave-library:rollback-full-$stamp"
incoming_web="nightwave-music:full-v6.0.0-$stamp"
incoming_library="nightwave-library:full-v6.0.0-$stamp"
docker image tag "$previous_web" "$backup_web"
docker image tag "$previous_library" "$backup_library"
printf '\nBuilding NightWave v6.0.0 from existing images and bundled offline SFTP/SMB dependencies.\n'
docker build --pull=false --network=none --build-arg "BASE_LIBRARY=$backup_library" -t "$incoming_library" -f "$package/Dockerfile.library" "$package"
docker build --pull=false --network=none --build-arg "BASE_WEB=$backup_web" -t "$incoming_web" -f "$package/Dockerfile.web" "$package"
# Prove the new backend's imports before touching either live image tag.
docker run --rm --network none --read-only --entrypoint python "$incoming_library" -c 'import library_server, remote_sources, remote_streaming, remote_protocols, profile_store, paramiko, smbclient' || die 'New backend dependency/import check failed.'
modified=0
recover() {
    status=$?
    trap - 0 HUP INT TERM
    if [ "$status" -ne 0 ] && [ "$modified" = 1 ]; then
        printf '\nUpdate failed; restoring both previous images.\n' >&2
        compose logs --tail 20 web library >&2 || true
        if docker image tag "$backup_web" "$original_web" && docker image tag "$backup_library" "$original_library" && compose up -d --no-deps --no-build --pull never --force-recreate library web; then
            printf 'Previous images restored. Recovery tags: %s %s\n' "$backup_web" "$backup_library" >&2
        else printf 'Automatic restoration failed. Recovery tags: %s %s\n' "$backup_web" "$backup_library" >&2; fi
    fi
    exit "$status"
}
trap recover 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
modified=1
docker image tag "$incoming_web" "$original_web"
docker image tag "$incoming_library" "$original_library"
compose up -d --no-deps --no-build --pull never --force-recreate library web
ready=0
for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28 29 30; do
    if compose exec -T web wget -q -O /dev/null http://127.0.0.1/api/health && compose exec -T web wget -q -O - http://127.0.0.1/nightwave-build.json | grep -Fq '"version":"6.0.0-render"'; then ready=1; break; fi
    sleep 2
done
[ "$ready" = 1 ] || die 'New web/API did not become ready.'
compose exec -T web nginx -t
compose exec -T library python -c 'import json,urllib.request; d=json.load(urllib.request.urlopen("http://127.0.0.1:8080/api/version",timeout=10)); assert d.get("apiVersion")=="6.0.0" and d.get("protocolVersion")==2, "API version mismatch"'
compose exec -T library python -c 'import json,urllib.request; d=json.load(urllib.request.urlopen("http://127.0.0.1:8080/api/sources",timeout=10)); assert isinstance(d.get("sources"),list) and d.get("enabled") is True, "Remote sources endpoint or writable cache is unavailable"'
new_web_id=$(compose ps -q web)
new_ports=$(
    docker port "$new_web_id" 80/tcp 2>/dev/null || true
)
if [ -n "$old_ports" ]; then [ "$old_ports" = "$new_ports" ] || die 'Web bind address/port changed unexpectedly.'; fi
modified=0
trap - 0 HUP INT TERM
compose ps web library
printf '\nNightWave v6.0.0 web + API updated. Hard-refresh the existing URL, then open 曲库来源.\nRollback tags: %s %s\n' "$backup_web" "$backup_library"

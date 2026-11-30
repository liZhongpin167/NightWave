#!/bin/sh
# Replace only the NightWave web image. The existing bind address, port and volumes stay unchanged.
set -eu
die() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -eq 1 ] || die 'Usage: sh update-web.sh <compose-web-container-name>'
container=$1
package=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
incoming=nightwave-music:offline-render-v5.0

for tool in docker sha256sum awk grep date; do command -v "$tool" >/dev/null 2>&1 || die "Missing command: $tool"; done
awk 'NF!=2 || length($1)!=64 || $1~/[^0-9a-f]/ {bad=1}
     $2!="nightwave-web-image.tar" && $2!="update-web.sh" && $2!="README.md" && $2!="update-local-preview.ps1" {bad=1}
     {seen[$2]++; count++}
     END {exit(bad || count!=4 || seen["nightwave-web-image.tar"]!=1 || seen["update-web.sh"]!=1 || seen["README.md"]!=1 || seen["update-local-preview.ps1"]!=1)}' "$package/SHA256SUMS.txt" || die 'Invalid package checksum manifest.'
(CDPATH= cd -- "$package" && sha256sum -c SHA256SUMS.txt) || die 'Package checksum verification failed.'
docker info >/dev/null 2>&1 || die 'Docker is not running or this account cannot access it.'

inspect() { docker inspect --format "$1" "$container"; }
[ "$(inspect '{{.State.Running}}')" = true ] || die 'The selected web container is not running.'
[ "$(inspect '{{index .Config.Labels "com.docker.compose.service"}}')" = web ] || die 'The selected container is not a Compose web service.'
project=$(inspect '{{index .Config.Labels "com.docker.compose.project"}}')
directory=$(inspect '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
config=$(inspect '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
original=$(inspect '{{.Config.Image}}')
previous=$(inspect '{{.Image}}')
case "$project" in nightwave-*) ;; *) die 'The selected container is not in a NightWave Compose project.';; esac
case "$original" in nightwave-music:*) ;; *) die 'The configured web image is not a NightWave image.';; esac
case "$original" in *@*) die 'Digest-pinned image configuration is not supported.';; esac
case "$config" in /*) ;; *) die 'The Compose file path is invalid.';; esac
case "$config" in *,*) die 'Multiple Compose config files were detected; refusing to guess.';; esac
[ -d "$directory" ] && [ -f "$config" ] || die 'The original Compose project or configuration is missing.'

if [ -f "$directory/.env.runtime" ] && [ -f "$directory/.env" ]; then die 'Both .env and .env.runtime exist; refusing to guess.'
elif [ -f "$directory/.env.runtime" ]; then env_file="$directory/.env.runtime"
elif [ -f "$directory/.env" ]; then env_file="$directory/.env"
else die 'Could not find the original .env or .env.runtime.'; fi
compose() { docker compose --project-directory "$directory" --env-file "$env_file" -p "$project" -f "$config" "$@"; }
compose config --quiet
compose config --images | grep -Fxq "$original" || die 'The running image does not match the Compose configuration.'
web_id=$(compose ps -q web)
[ "$web_id" = "$(inspect '{{.Id}}')" ] || die 'The selected container is not the current Compose web container.'
[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$previous")" = linux/amd64 ] || die 'This package supports Linux amd64 only.'

for other in $(docker ps -aq); do
    [ "$other" = "$web_id" ] && continue
    other_image=$(docker inspect --format '{{.Config.Image}}' "$other")
    if [ "$other_image" = "$original" ] && [ "$(docker inspect --format '{{.Id}}' "$other")" != "$web_id" ]; then
        die 'Another container uses the same web image tag; refusing to retag a shared image.'
    fi
done

compose exec -T web nginx -t
compose exec -T web wget -q -O /dev/null http://127.0.0.1/api/health || die 'The existing library API health check failed.'
old_ports=$(docker port "$web_id" 80/tcp 2>/dev/null || true)
stamp=$(date +%Y%m%d-%H%M%S)-$$
backup="nightwave-music:rollback-web-$stamp"
docker image tag "$previous" "$backup"
modified=0
recover() {
    status=$?
    trap - 0 HUP INT TERM
    if [ "$status" -ne 0 ] && [ "$modified" = 1 ]; then
        printf '\nUpdate failed; restoring the previous web image %s\n' "$backup" >&2
        if docker image tag "$backup" "$original" && compose up -d --no-deps --no-build --pull never web; then
            printf 'Previous web image restored.\n' >&2
        else printf 'Automatic restore failed; keep the backup image %s for recovery.\n' "$backup" >&2; fi
    fi
    exit "$status"
}
trap recover 0
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

printf 'Updating Compose project %s; existing bind address, port and music mounts will be preserved.\n' "$project"
docker load --input "$package/nightwave-web-image.tar"
[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$incoming")" = linux/amd64 ] || die 'The imported image has the wrong platform.'
docker image tag "$incoming" "$original"
modified=1
compose up -d --no-deps --no-build --pull never web
compose exec -T web nginx -t

ready=0
for attempt in 1 2 3 4 5; do
    if compose exec -T web wget -q -O - http://127.0.0.1/nightwave-build.json | grep -Fq '"version":"5.0-render"'; then ready=1; break; fi
    sleep 2
done
[ "$ready" = 1 ] || die 'The new web build did not become ready.'
compose exec -T web wget -q -O /dev/null http://127.0.0.1/api/health || die 'The library API health check failed after update.'
new_web_id=$(compose ps -q web)
new_ports=$(docker port "$new_web_id" 80/tcp 2>/dev/null || true)
[ "$old_ports" = "$new_ports" ] || die 'The host bind or port changed unexpectedly.'
modified=0
trap - 0 HUP INT TERM
compose ps web
printf '\nNightWave web update complete. Open the existing address and port and hard-refresh the browser.\nRollback image: %s\n' "$backup"

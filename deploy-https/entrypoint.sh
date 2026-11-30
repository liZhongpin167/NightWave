#!/bin/sh
set -eu

config=/tmp/nightwave-https.conf
candidate=/tmp/nightwave-https-candidate.conf
fingerprint=

# Certificates and keys stay in the NAS-managed, read-only directory.
# Check a newly imported pair before replacing the running configuration.
find_certificate() {
    for stamp in $(ls -1 /certs | sort -nr); do
        case "$stamp" in ''|*[!0-9]*) continue ;; esac
        directory="/certs/$stamp"
        if [ ! -d "$directory" ] || [ -L "$directory" ]; then continue; fi
        certificate="$directory/music.example.com.crt"
        key="$directory/music.example.com.key"
        if [ ! -f "$certificate" ] || [ -L "$certificate" ] || [ ! -f "$key" ] || [ -L "$key" ]; then continue; fi
        sed "s|__CERT_DIRECTORY__|$directory|g" /etc/nightwave/nginx.template.conf > "$candidate"
        if nginx -t -c "$candidate" > /tmp/nightwave-certificate-check.log 2>&1; then
            next_fingerprint=$(sha256sum "$certificate" "$key" | sha256sum | cut -d ' ' -f 1)
            return 0
        fi
    done
    return 1
}

if ! find_certificate; then
    printf '%s\n' '没有可供夜航加载的证书与密钥，HTTPS 入口未启动。' >&2
    exit 1
fi
mv "$candidate" "$config"
fingerprint=$next_fingerprint
nginx -c "$config" -g 'daemon off;' &
nginx_pid=$!

monitor_certificate() {
    while sleep 60; do
        if find_certificate && [ "$next_fingerprint" != "$fingerprint" ]; then
            cp "$config" /tmp/nightwave-https-previous.conf
            mv "$candidate" "$config"
            if nginx -s reload -c "$config"; then
                fingerprint=$next_fingerprint
                printf '%s\n' '夜航 HTTPS 已加载 NAS 新证书。'
            else
                mv /tmp/nightwave-https-previous.conf "$config"
                printf '%s\n' '新证书重载未完成，原配置仍保留。' >&2
            fi
        fi
    done
}
monitor_certificate &
monitor_pid=$!

finish() {
    kill -TERM "$monitor_pid" "$nginx_pid" 2>/dev/null || true
    wait "$nginx_pid" 2>/dev/null || true
}
trap finish TERM INT
set +e
wait "$nginx_pid"
status=$?
kill -TERM "$monitor_pid" 2>/dev/null || true
exit "$status"

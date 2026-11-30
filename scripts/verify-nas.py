"""Read-only checks of the deployed NAS site; print counts, never song names."""
from collections import Counter
import json
import re
import urllib.error
import urllib.request
from urllib.parse import urlsplit

BASE = "http://127.0.0.1:18990"
DIRECT = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def fetch(path, *, method="GET", headers=None):
    request = urllib.request.Request(BASE + path, method=method, headers=headers or {})
    with DIRECT.open(request, timeout=180) as response:
        body = response.read(32 * 1024 * 1024 + 1)
        if len(body) > 32 * 1024 * 1024:
            raise ValueError("Response exceeds verification limit")
        return response.status, response.headers, body


def main():
    status, _, html = fetch("/")
    assert status == 200 and b'id="refresh-library"' in html
    health = json.loads(fetch("/api/health")[2])
    assert health.get("status") == "ok"
    payload = json.loads(fetch("/api/library")[2])
    assert payload.get("mode") == "library"
    tracks = payload["tracks"]
    identifiers = [track["id"] for track in tracks]
    assert len(set(identifiers)) == len(identifiers)
    assert all(re.fullmatch(r"[0-9a-f]{32}", identifier) for identifier in identifiers)
    assert all(track["audioUrl"] == "/api/audio/" + track["id"] for track in tracks)
    assert all(urlsplit(track["coverUrl"]).path == "/api/cover/" + track["id"] for track in tracks)
    formats = Counter(track["format"] for track in tracks)
    sample_checks = []
    for format_name in sorted(formats):
        track = next(track for track in tracks if track["format"] == format_name)
        stream_status, headers, data = fetch(track["audioUrl"], headers={"Range": "bytes=0-99"})
        assert stream_status == 206 and len(data) == 100
        assert re.fullmatch(r"bytes 0-99/[0-9]+", headers.get("Content-Range", ""))
        assert headers.get("Content-Length") == "100"
        try:
            cover_status, cover_headers, cover_body = fetch(track["coverUrl"], method="HEAD")
            assert cover_status == 200 and cover_headers.get_content_type().startswith("image/")
            assert not cover_body
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
            cover_status = 404
        sample_checks.append({"format": format_name, "audioRange": stream_status, "cover": cover_status})
    print(json.dumps({"homepage": 200, "health": health["status"], "library": 200,
                      "tracks": len(tracks), "formats": dict(formats),
                      "timedLyrics": sum(bool(track.get("lyrics")) for track in tracks),
                      "warning": payload.get("warning"), "samples": sample_checks}, ensure_ascii=False))


if __name__ == "__main__":
    main()

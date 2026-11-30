"""Read-only music index and streaming API for Nightwave.

Callers receive opaque IDs rather than filesystem paths. Music metadata is
read from files and existing local caches; no online enrichment is performed.
"""

from __future__ import annotations

import base64
from collections import OrderedDict
import copy
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import stat
import threading
from urllib.parse import urlsplit, parse_qs

from metadata_cache import EnrichmentStore, known
from playlist_store import PlaylistStore, PlaylistError, PlaylistConflict
from profile_store import ProfileStore
from remote_sources import SourceManager, SourceError

import mutagen
from mutagen.flac import Picture


AUDIO_TYPES = {
    ".mp3": "audio/mpeg", ".flac": "audio/flac", ".wav": "audio/wav",
    ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg",
    ".opus": "audio/ogg", ".aiff": "audio/aiff",
}
ID_RE = re.compile(r"^[0-9a-f]{32}$")
LRC_TIME_RE = re.compile(r"\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]")
LRC_OFFSET_RE = re.compile(r"\[offset\s*:\s*([+-]?\d+)\]", re.IGNORECASE)
MAX_LRC_BYTES = 1024 * 1024
MAX_COVER_BYTES = 12 * 1024 * 1024
MAX_COVER_CACHE_BYTES = 64 * 1024 * 1024
MAX_UPLOAD_BYTES = 512 * 1024 * 1024


def parse_lrc(data: bytes) -> list[dict]:
    """Parse LRC; a positive millisecond offset advances the lyric display."""
    try:
        source = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        source = data.decode("gb18030", errors="replace")
    offsets = LRC_OFFSET_RE.findall(source)
    offset = int(offsets[-1]) / 1000 if offsets else 0
    cues = []
    for line in source.splitlines():
        matches = list(LRC_TIME_RE.finditer(line))
        if not matches:
            continue
        text = LRC_TIME_RE.sub("", line)
        text = LRC_OFFSET_RE.sub("", text).strip()
        if not text:
            continue
        for match in matches:
            minute, second, fraction = match.groups()
            if int(second) >= 60:
                continue
            timestamp = int(minute) * 60 + int(second)
            if fraction:
                timestamp += int(fraction) / (10 ** len(fraction))
            word_matches = list(re.finditer(r"<(\d+):(\d{1,2})(?:[.:](\d{1,3}))?>", text))
            words = []
            for index, word_match in enumerate(word_matches):
                minute_w, second_w, fraction_w = word_match.groups()
                if int(second_w) >= 60:
                    continue
                word_time = int(minute_w) * 60 + int(second_w) + (int(fraction_w) / 10**len(fraction_w) if fraction_w else 0)
                word_text = text[word_match.end():word_matches[index+1].start() if index+1 < len(word_matches) else len(text)]
                if word_text:
                    words.append({"time": round(max(0.0, word_time-offset), 3), "text": word_text[:2000]})
            clean = re.sub(r"<\d+:\d{1,2}(?:[.:]\d{1,3})?>", "", text)[:2000]
            cue = {"time": round(max(0.0, timestamp - offset), 3), "text": clean}
            if words and "".join(word["text"] for word in words) == clean and all(a["time"] <= b["time"] for a,b in zip(words,words[1:])):
                cue["words"] = words
            cues.append(cue)
    return sorted(cues, key=lambda cue: cue["time"])


class SafeMusicRoot:
    """Open files underneath one root, rejecting symlinks at every component."""

    def __init__(self, root: str | Path):
        self.path = Path(root).absolute()

    def relative(self, candidate: Path) -> Path:
        if self.path.is_symlink():
            raise PermissionError("Music root must not be a symlink")
        root = self.path.resolve(strict=True)
        resolved = candidate.resolve(strict=True)
        relative = resolved.relative_to(root)
        lexical = candidate.absolute().relative_to(self.path)
        current = self.path
        for component in lexical.parts:
            if component in ("", ".", ".."):
                raise PermissionError("Unsafe path")
            current = current / component
            if current.is_symlink():
                raise PermissionError("Symlinks are not indexed")
        if relative != lexical:
            raise PermissionError("Unsafe path")
        return relative

    def open(self, candidate: Path):
        relative = self.relative(candidate)
        if not relative.parts:
            raise PermissionError("A regular file is required")
        if os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW"):
            directory = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                for part in relative.parts[:-1]:
                    next_directory = os.open(
                        part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory
                    )
                    os.close(directory)
                    directory = next_directory
                descriptor = os.open(relative.parts[-1], os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
            finally:
                os.close(directory)
            if not stat.S_ISREG(os.fstat(descriptor).st_mode):
                os.close(descriptor)
                raise PermissionError("A regular file is required")
            return os.fdopen(descriptor, "rb")
        # Windows test/dev fallback; production Linux uses the descriptor walk.
        handle = candidate.open("rb")
        try:
            self.relative(candidate)
            if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                raise PermissionError("A regular file is required")
            return handle
        except Exception:
            handle.close()
            raise


def _safe_tag_get(tags, key: str, default=None):
    try:
        return tags.get(key, default)
    except (KeyError, ValueError, TypeError):
        # Vorbis comments reject MP4 copyright-prefixed aliases as invalid keys.
        return default


def _tag(tags, name: str, fallback: str) -> str:
    if tags:
        alternatives = {
            "title": ("title", "TIT2", "\xa9nam"),
            "artist": ("artist", "TPE1", "\xa9ART"),
            "album": ("album", "TALB", "\xa9alb"),
            "albumArtist": ("albumartist", "TPE2", "aART"),
            "trackNumber": ("tracknumber", "TRCK", "trkn"),
            "discNumber": ("discnumber", "TPOS", "disk"),
            "year": ("date", "TDRC", "TYER", "\xa9day"),
        }
        value = None
        for key in alternatives.get(name, (name,)):
            value = _safe_tag_get(tags, key)
            if value is not None:
                break
        if hasattr(value, "text"):
            value = value.text
        if isinstance(value, (list, tuple)):
            value = " / ".join(str(item).strip() for item in value if str(item).strip())
        if value is not None and str(value).strip():
            return str(value).strip()[:1000]
    return fallback


def _tag_lyrics(tags) -> list[dict]:
    if not tags:
        return []
    values = []
    for key in ("lyrics", "unsyncedlyrics", "\xa9lyr"):
        content = _safe_tag_get(tags, key, [])
        values.extend(content if isinstance(content, (list, tuple)) else [content])
    if hasattr(tags, "getall"):
        values.extend(getattr(frame, "text", "") for frame in tags.getall("USLT"))
    for value in values:
        text = str(value)
        if len(text.encode("utf-8")) > MAX_LRC_BYTES:
            continue
        cues = parse_lrc(text.encode("utf-8"))
        if cues:
            return cues
    return []


def _tag_plain_lyrics(tags) -> str:
    if not tags:
        return ""
    values = []
    for key in ("lyrics", "unsyncedlyrics", "\xa9lyr"):
        content = _safe_tag_get(tags, key, [])
        values.extend(content if isinstance(content, (list, tuple)) else [content])
    if hasattr(tags, "getall"):
        values.extend(getattr(frame, "text", "") for frame in tags.getall("USLT"))
    for value in values:
        content = str(value).strip()
        if not content or len(content.encode("utf-8")) > MAX_LRC_BYTES:
            continue
        cues = parse_lrc(content.encode("utf-8"))
        return "\n".join(cue["text"] for cue in cues) if cues else content
    return ""


def _image_type(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return None


@dataclass(frozen=True)
class IndexedTrack:
    path: Path
    public: dict
    fingerprint: str = ""
    stat_signature: tuple | None = None


class MusicLibrary:
    def __init__(self, root: str | Path, cache_root=None):
        self.root = SafeMusicRoot(root)
        self._lock = threading.RLock()
        self._scan_lock = threading.Lock()
        self._payload: dict | None = None
        self._tracks: dict[str, IndexedTrack] = {}
        self._covers: OrderedDict[str, tuple[bytes, str] | None] = OrderedDict()
        self._cover_cache_bytes = 0
        self.id_namespace = ""
        self.cache = None
        self.cache_warning = None
        if cache_root:
            try:
                self.cache = EnrichmentStore(cache_root, self.root.path)
            except Exception:
                # Local playback remains available even when the cache volume
                # is absent or not writable. Never expose the filesystem error.
                self.cache_warning = "独立缓存不可用，请检查缓存挂载和读取写入权限。"

    def get(self) -> dict:
        with self._lock:
            if self._payload is not None:
                payload = copy.deepcopy(self._payload)
            else:
                payload = None
        if payload is None:
            self.scan(only_if_empty=True)
            with self._lock:
                payload = copy.deepcopy(self._payload)
        if self.cache:
            for track in payload["tracks"]:
                indexed = self.track(track["id"])
                if indexed is None or not self.is_current(indexed):
                    continue
                entry = self.cache.get(indexed.public["id"], indexed.fingerprint)
                if not entry:
                    continue
                sources = track.setdefault("metadataSources", {})
                for field, value in entry.get("changes", {}).items():
                    if field in ("title", "artist", "album") and sources.get(field) == "tag" and known(track.get(field, "")):
                        continue
                    if field in ("lyrics", "plainLyrics") and track.get(field):
                        continue
                    if field in ("title", "artist", "album", "lyrics", "plainLyrics", "instrumental"):
                        track[field] = value
                        sources[field] = entry.get("sources", {}).get(field, "cache")
                track["scrapeState"] = entry.get("state", "unmatched")
                track["scrapeMessage"] = entry.get("message", "")
                track["scrapeMissing"] = entry.get("missing", [])
                if entry.get("coverFile"):
                    track["coverUrl"] += "?v=" + entry["coverFile"].removesuffix(".cover")[-16:]
                    sources["cover"] = "CoverArtArchive"
        if self.cache_warning:
            payload["enrichmentWarning"] = self.cache_warning
        return payload

    def base_tracks(self):
        self.get()
        with self._lock:
            return list(self._tracks.values())

    def is_current(self, indexed):
        with self._lock:
            if self._tracks.get(indexed.public["id"]) is not indexed:
                return False
        if indexed.stat_signature is not None:
            try:
                with self.root.open(indexed.path) as source:
                    details = os.fstat(source.fileno())
                return indexed.stat_signature == (details.st_size, details.st_mtime_ns)
            except (OSError, ValueError):
                return False
        return True

    def invalidate_cached_cover(self, identifier):
        with self._lock:
            removed = self._covers.pop(identifier, None)
            if removed:
                self._cover_cache_bytes -= len(removed[0])

    def track(self, identifier: str) -> IndexedTrack | None:
        if not ID_RE.fullmatch(identifier):
            return None
        with self._lock:
            return self._tracks.get(identifier)

    def _metadata(self, path: Path) -> dict:
        with self.root.open(path) as source:
            details = os.fstat(source.fileno())
            info = mutagen.File(source, easy=False)
        tags = info.tags if info else None
        length = float(getattr(getattr(info, "info", None), "length", 0) or 0)
        if not math.isfinite(length) or length < 0:
            length = 0
        tagged = {field: _tag(tags, field, "") for field in ("title", "artist", "album")}
        result = {
            "title": tagged["title"] or path.stem,
            "artist": tagged["artist"] or "未知歌手",
            "album": tagged["album"] or (path.parent.name if path.parent != self.root.path else "未分类"),
            "albumArtist": _tag(tags, "albumArtist", ""),
            "trackNumber": _tag(tags, "trackNumber", ""),
            "discNumber": _tag(tags, "discNumber", ""),
            "year": _tag(tags, "year", ""),
            "fileName": path.name,
            "duration": round(length, 3),
            "lyrics": _tag_lyrics(tags),
            "plainLyrics": _tag_plain_lyrics(tags),
            "instrumental": False,
            "metadataSources": {field: "tag" if known(tagged[field]) else ("filename" if field == "title" else "folder" if field == "album" else "unknown") for field in tagged},
            "_fileStat": (details.st_size, details.st_mtime_ns),
        }
        if result["lyrics"]:
            result["metadataSources"]["lyrics"] = "tag"
        if result["plainLyrics"]:
            result["metadataSources"]["plainLyrics"] = "tag"
        return result

    def _lyrics(self, path: Path) -> list[dict] | None:
        lrc = path.with_suffix(".lrc")
        if not lrc.exists():
            # Handle uppercase extensions without traversing another directory.
            candidates = sorted(path.parent.iterdir(), key=lambda item: item.name.casefold())
            lrc = next((item for item in candidates if item.stem == path.stem and item.suffix.lower() == ".lrc"), lrc)
        try:
            with self.root.open(lrc) as source:
                if os.fstat(source.fileno()).st_size > MAX_LRC_BYTES:
                    return None
                return parse_lrc(source.read(MAX_LRC_BYTES + 1))
        except (OSError, ValueError):
            return None

    def scan(self, only_if_empty: bool = False) -> dict:
        with self._scan_lock:
            with self._lock:
                if only_if_empty and self._payload is not None:
                    return copy.deepcopy(self._payload)
            entries: dict[str, IndexedTrack] = {}
            skipped = 0
            warning = None

            def directory_error(_error):
                nonlocal skipped
                skipped += 1

            try:
                if self.root.path.is_symlink() or not self.root.path.is_dir():
                    raise PermissionError("Unavailable root")
                # Force a read now: os.walk otherwise silently skips an unreadable root.
                with os.scandir(self.root.path):
                    pass
                for directory, subdirectories, files in os.walk(self.root.path, followlinks=False, onerror=directory_error):
                    base = Path(directory)
                    subdirectories[:] = sorted(
                        [name for name in subdirectories if not (base / name).is_symlink()],
                        key=str.casefold,
                    )
                    for filename in sorted(files, key=str.casefold):
                        path = base / filename
                        extension = path.suffix.lower()
                        if extension not in AUDIO_TYPES or path.is_symlink():
                            continue
                        try:
                            relative = self.root.relative(path)
                            metadata = self._metadata(path)
                            stat_signature = metadata.pop("_fileStat")
                            identity = (self.id_namespace + "\x00" if self.id_namespace else "") + relative.as_posix()
                            identifier = hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32]
                            sidecar_lyrics = self._lyrics(path)
                            public = {
                                "id": identifier, **metadata,
                                "coverUrl": f"/api/cover/{identifier}",
                                "audioUrl": f"/api/audio/{identifier}",
                                "lyrics": sidecar_lyrics if sidecar_lyrics is not None else metadata["lyrics"],
                                "format": extension[1:].upper(),
                            }
                            if sidecar_lyrics:
                                public["metadataSources"]["lyrics"] = "sidecar"
                            fingerprint = hashlib.sha256(json.dumps({"stat": stat_signature, "title": public["title"], "artist": public["artist"], "album": public["album"], "duration": public["duration"], "sources": public["metadataSources"]}, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                            entries[identifier] = IndexedTrack(path, public, fingerprint, stat_signature)
                        except (OSError, ValueError, mutagen.MutagenError):
                            skipped += 1
                if skipped:
                    warning = f"有 {skipped} 个文件或目录无法读取，已跳过。请检查曲库挂载和读取权限。"
            except (OSError, ValueError):
                warning = "无法读取曲库目录。请检查只读挂载路径，以及服务用户对目录和文件的读取权限。"
            payload = {
                "mode": "library", "tracks": [track.public for track in entries.values()],
                "scannedAt": datetime.now(timezone.utc).isoformat(),
            }
            if warning:
                payload["warning"] = warning
            with self._lock:
                self._tracks = entries
                self._covers = OrderedDict()
                self._cover_cache_bytes = 0
                self._payload = payload
                return copy.deepcopy(payload)

    def _embedded_cover(self, path: Path) -> tuple[bytes, str] | None:
        with self.root.open(path) as source:
            audio = mutagen.File(source, easy=False)
        if audio is None:
            return None
        pictures = list(getattr(audio, "pictures", []))
        tags = audio.tags
        if tags:
            if hasattr(tags, "getall"):
                pictures.extend(tags.getall("APIC"))
            for value in _safe_tag_get(tags, "covr", []):
                pictures.append(value)
            for value in _safe_tag_get(tags, "metadata_block_picture", []):
                try:
                    pictures.append(Picture(base64.b64decode(value, validate=True)))
                except (ValueError, TypeError, mutagen.MutagenError):
                    continue
        # Prefer a front-cover picture where the tag format identifies it.
        pictures.sort(key=lambda picture: getattr(picture, "type", 3) != 3)
        for picture in pictures:
            data = picture if isinstance(picture, bytes) else getattr(picture, "data", b"")
            media_type = _image_type(data)
            if media_type and len(data) <= MAX_COVER_BYTES:
                return bytes(data), media_type
        return None

    def _sidecar_cover(self, path: Path) -> tuple[bytes, str] | None:
        files = {item.name.casefold(): item for item in path.parent.iterdir() if not item.is_symlink()}
        for stem in (path.stem, "cover", "folder"):
            for suffix in (".jpg", ".jpeg", ".png", ".webp"):
                candidate = files.get((stem + suffix).casefold())
                if candidate is None:
                    continue
                try:
                    with self.root.open(candidate) as source:
                        if os.fstat(source.fileno()).st_size > MAX_COVER_BYTES:
                            continue
                        data = source.read(MAX_COVER_BYTES + 1)
                    media_type = _image_type(data)
                    if media_type:
                        return data, media_type
                except (OSError, ValueError):
                    continue
        return None

    def local_cover(self, identifier: str) -> tuple[bytes, str] | None:
        track = self.track(identifier)
        if track is None:
            return None
        with self._lock:
            if identifier in self._covers:
                self._covers.move_to_end(identifier)
                return self._covers[identifier]
        try:
            result = self._embedded_cover(track.path) or self._sidecar_cover(track.path)
        except (OSError, ValueError, mutagen.MutagenError):
            result = None
        with self._lock:
            if self._tracks.get(identifier) is track:
                old = self._covers.pop(identifier, None)
                if old:
                    self._cover_cache_bytes -= len(old[0])
                self._covers[identifier] = result
                if result:
                    self._cover_cache_bytes += len(result[0])
                while self._cover_cache_bytes > MAX_COVER_CACHE_BYTES or len(self._covers) > 128:
                    _, evicted = self._covers.popitem(last=False)
                    if evicted:
                        self._cover_cache_bytes -= len(evicted[0])
        return result

    def cover(self, identifier: str) -> tuple[bytes, str] | None:
        local = self.local_cover(identifier)
        if local:
            return local
        indexed = self.track(identifier)
        if self.cache and indexed and self.is_current(indexed):
            return self.cache.cover(identifier, indexed.fingerprint, _image_type)
        return None


def parse_range(value: str | None, size: int) -> tuple[int, int, bool]:
    if value is None:
        return 0, max(-1, size - 1), False
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", value.strip())
    if match is None or size <= 0:
        raise ValueError("Invalid range")
    first, last = match.groups()
    if not first:
        suffix = int(last or "0")
        if suffix <= 0:
            raise ValueError("Invalid suffix")
        return max(0, size - suffix), size - 1, True
    start = int(first)
    end = int(last) if last else size - 1
    if start >= size or end < start:
        raise ValueError("Unsatisfiable range")
    return start, min(end, size - 1), True


def _origin_tuple(value: str, require_scheme: bool) -> tuple[str, int, str] | None:
    try:
        parsed = urlsplit(value if require_scheme else "//" + value)
        if parsed.username or parsed.password or not parsed.hostname:
            return None
        if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
            return None
        if require_scheme and parsed.scheme not in ("http", "https"):
            return None
        scheme = parsed.scheme if require_scheme else ""
        port = parsed.port or (443 if scheme == "https" else 80)
        return parsed.hostname.casefold(), port, scheme
    except ValueError:
        return None


class MusicHandler(BaseHTTPRequestHandler):
    server_version = "NightwaveAPI/1"
    protocol_version = "HTTP/1.1"

    @property
    def library(self) -> MusicLibrary:
        return getattr(self, "_request_library", None) or self.server.sources.current_library()

    def log_message(self, format, *args):
        # Log HTTP status only; avoid song names/host paths in container logs.
        if len(args) >= 2:
            print(f"http {self.command} status={args[1]}", flush=True)

    def _json(self, status: int, payload: dict, *, headers: dict | None = None):
        encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(encoded)

    def _error(self, status: int, message: str, headers: dict | None = None):
        if getattr(self, "_response_started", False):
            self.close_connection = True
            return
        self._json(status, {"error": message}, headers=headers)

    def end_headers(self):
        self._response_started = True
        super().end_headers()

    def _selected_library(self):
        identifier = parse_qs(urlsplit(self.path).query).get("source", ["local"])[0]
        return self.server.sources.library_for(identifier)

    def _source_snapshot(self):
        payload = self.server.sources.snapshot()
        identifier = parse_qs(urlsplit(self.path).query).get("source", ["local"])[0]
        payload["active"] = identifier
        for item in payload["sources"]:
            item["active"] = item["id"] == identifier
        return payload

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        self._response_started = False
        try:
            self._request_library = self._selected_library()
            route = urlsplit(self.path).path
            if route == "/api/health":
                self._json(200, {"status": "ok"})
            elif route == "/api/version":
                self._json(200, {"apiVersion": "6.0.0", "protocolVersion": 2})
            elif route == "/api/sources":
                self._json(200, self._source_snapshot())
            elif route == "/api/upload-status":
                self._json(200, {"enabled": bool(getattr(self.server, "upload_token", "")), "maxBytes": MAX_UPLOAD_BYTES})
            elif route == "/api/library":
                payload = copy.deepcopy(self.library.get())
                source = parse_qs(urlsplit(self.path).query).get("source", ["local"])[0]
                for track in payload["tracks"]:
                    for field in ("audioUrl", "coverUrl"):
                        track[field] += ("&" if "?" in track[field] else "?") + "source=" + source
                    track["sourceId"] = source
                if source != "local":
                    entry=self.server.sources.entries.get(source,{})
                    payload["readingMode"]=entry.get("readingMode","cached")
                    payload["sourceStatus"]=entry.get("status","")
                    if entry.get("readingMode")=="on-demand" and entry.get("status")=="syncing" and payload["tracks"]:
                        payload["warning"]="正在读取远程歌曲标签，已处理 " + str(entry.get("metadataProcessed",0)) + " 首；歌手、专辑、封面和时长会逐步更新。"
                    if not payload["tracks"]:
                        payload["warning"]=("正在读取远程目录，歌曲会逐步出现。" if entry.get("status")=="syncing" else "远程索引或缓存为空，请打开曲库来源，选择直接读取并更新索引，或完成缓存同步。")
                self._json(200, payload)
            elif route == "/api/profile":
                if self.server.profile is None:
                    self._error(503, "共享资料需要可写缓存目录。")
                else:
                    self._json(200, self.server.profile.snapshot())
            elif route == "/api/playlists":
                if self.server.playlists is None:
                    self._error(503 if self.server.playlists_error else 501, self.server.playlists_error or "歌单共享需要独立缓存目录，当前使用浏览器保存。")
                else:
                    self._json(200, self.server.playlists.snapshot())
            elif route.startswith("/api/audio/"):
                self._audio(route.removeprefix("/api/audio/"))
            elif route.startswith("/api/cover/"):
                self._cover(route.removeprefix("/api/cover/"))
            elif route == "/api/rescan":
                self._error(405, "刷新曲库需要 POST 请求。", {"Allow": "POST"})
            else:
                self._error(404, "接口不存在。")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self._error(500, "曲库服务暂时无法完成请求，请检查容器日志与挂载。")

    def _same_origin(self, action="rescan") -> bool:
        if self.headers.get("X-Nightwave-Action", "") != action:
            return False
        if len(self.headers.get_all("Origin", [])) != 1:
            return False
        origin = _origin_tuple(self.headers.get("Origin", ""), True)
        scheme = self.headers.get("X-Forwarded-Proto", "http")
        if scheme not in ("http", "https"):
            return False
        host = _origin_tuple(scheme + "://" + self.headers.get("Host", ""), True)
        return origin is not None and origin == host

    def do_POST(self):
        self._response_started = False
        self._request_library = self._selected_library()
        route = urlsplit(self.path).path
        # Do not keep an unread request body on a reusable connection.
        self.close_connection = True
        if route == "/api/profile":
            self._profile_mutation()
            return
        if route == "/api/sources" or route.startswith("/api/sources/"):
            self._sources_mutation(route)
            return
        actions = {"/api/rescan": "rescan", "/api/playlists": "playlists", "/api/upload": "upload"}
        if route not in actions:
            self._error(404, "接口不存在。")
            return
        if not self._same_origin(actions[route]):
            self._error(403, "只允许从音乐站当前页面发起操作。")
            return
        try:
            if route == "/api/upload":
                self._upload()
                return
            if route == "/api/playlists":
                if self.server.playlists is None:
                    self._error(503 if self.server.playlists_error else 501, self.server.playlists_error or "歌单共享需要独立缓存目录。")
                    return
                if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                    self._error(400, "歌单请求长度无效。")
                    return
                length = self.headers.get("Content-Length", "")
                if not length.isdigit() or not 0 < int(length) <= 256 * 1024:
                    self._error(413, "歌单请求过大。")
                    return
                if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
                    self._error(415, "歌单请求需要 JSON 格式。")
                    return
                self.connection.settimeout(15)
                raw = self.rfile.read(int(length))
                if len(raw) != int(length):
                    self._error(400, "歌单请求不完整。")
                    return
                try:
                    payload = json.loads(raw.decode("utf-8"))
                    result = self.server.playlists.mutate(payload, lambda identifier: self.library.track(identifier) is not None)
                    self._json(200, result)
                except PlaylistConflict as error:
                    self._json(409, {**self.server.playlists.snapshot(), "error": str(error)})
                except (PlaylistError, UnicodeDecodeError, json.JSONDecodeError) as error:
                    self._error(400, str(error) if isinstance(error, PlaylistError) else "歌单请求内容无效。")
            else:
                self.library.scan()
                payload = copy.deepcopy(self.library.get())
                source = parse_qs(urlsplit(self.path).query).get("source", ["local"])[0]
                for track in payload["tracks"]:
                    for field in ("audioUrl", "coverUrl"):
                        track[field] += ("&" if "?" in track[field] else "?") + "source=" + source
                    track["sourceId"] = source
                self._json(200, payload)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self._error(500, "扫描未完成，请检查曲库挂载与读取权限。")

    def do_DELETE(self):
        self._response_started = False
        self.close_connection = True
        route = urlsplit(self.path).path
        if re.fullmatch(r"/api/sources/[0-9a-f]{32}", route):
            self._sources_mutation(route)
        else:
            self._unsupported_method()

    def _profile_mutation(self):
        if not self._same_origin("profile"):
            self._error(403, "只允许从本站同步资料。")
            return
        if self.server.profile is None:
            self._error(503, "共享资料需要可写缓存目录。")
            return
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if self.headers.get("Transfer-Encoding") or len(lengths)!=1 or not lengths[0].isdigit() or not 0<int(lengths[0])<=256*1024:
                raise PlaylistError("共享资料请求长度无效。")
            if self.headers.get("Content-Type", "").split(";")[0].strip().lower()!="application/json":
                raise PlaylistError("共享资料需要 JSON 格式。")
            self.connection.settimeout(15)
            raw=self.rfile.read(int(lengths[0]))
            if len(raw)!=int(lengths[0]): raise PlaylistError("共享资料请求不完整。")
            self._json(200,self.server.profile.mutate(json.loads(raw.decode("utf-8"))))
        except (ValueError, UnicodeDecodeError) as error:
            self._error(400,str(error) if isinstance(error,PlaylistError) else "共享资料格式无效。")
        except OSError:
            self._error(503,"共享资料保存失败，请检查缓存卷。")

    def _sources_mutation(self, route):
        if not self._same_origin("sources"):
            self._error(403, "只允许从本站页面管理曲库。")
            return
        try:
            data = {}
            if self.command == "POST":
                if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
                    raise SourceError("无效的请求长度。")
                length = self.headers.get("Content-Length", "")
                if not length.isdigit() or not 0 < int(length) <= 16384:
                    raise SourceError("连接参数过大或为空。")
                if self.headers.get("Content-Type", "").split(";")[0].strip().lower() != "application/json":
                    raise SourceError("连接参数需要 JSON 格式。")
                self.connection.settimeout(20)
                raw = self.rfile.read(int(length))
                if len(raw) != int(length):
                    raise SourceError("请求不完整。")
                data = json.loads(raw.decode("utf-8"))
                if not isinstance(data, dict):
                    raise SourceError("连接参数必须为对象。")
            if route == "/api/sources/browse":
                self._json(200,self.server.sources.browse(data))
                return
            parts = route.strip("/").split("/")
            if self.command == "DELETE":
                identifier, action = parts[2], "remove"
            elif route == "/api/sources":
                identifier, action = None, "create"
            elif len(parts) == 4 and (parts[2] == "local" or ID_RE.fullmatch(parts[2])) and parts[3] in ("activate", "sync", "reindex", "test", "connect", "edit", "pause", "resume", "cancel", "clear-cache"):
                identifier, action = parts[2], parts[3]
            else:
                self._error(404, "接口不存在。")
                return
            self._json(200, self.server.sources.mutate(identifier, action, data))
        except (SourceError, UnicodeDecodeError, json.JSONDecodeError) as error:
            self._error(400, str(error) if isinstance(error, SourceError) else "连接参数 JSON 无效。")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:
            self._error(500, "曲库操作失败，请检查缓存卷权限。")

    def _upload(self):
        if self.library is not self.server.library:
            self._error(409, "请切换到本机曲库后上传歌曲。")
            return
        token = getattr(self.server, "upload_token", "")
        if not token:
            self._error(503, "Upload authorization is not configured.")
            return
        supplied = self.headers.get("X-Nightwave-Upload-Key", "")
        if not supplied or not hmac.compare_digest(supplied, token):
            self._error(401, "Upload authorization failed.")
            return
        if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
            self._error(400, "Invalid file length.")
            return
        raw_length = self.headers.get("Content-Length", "")
        if not raw_length.isdigit() or not 0 < int(raw_length) <= MAX_UPLOAD_BYTES:
            self._error(413, "File is too large (512 MiB maximum).")
            return
        content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/octet-stream" and not content_type.startswith("audio/"):
            self._error(415, "Unsupported audio file type.")
            return
        from urllib.parse import parse_qs
        names = parse_qs(urlsplit(self.path).query, keep_blank_values=True).get("name", [])
        if len(names) != 1:
            self._error(400, "A file name is required.")
            return
        name = names[0].replace("\\", "/").split("/")[-1].strip()
        if not name or name in {".", ".."} or name.startswith(".") or len(name.encode("utf-8")) > 240:
            self._error(400, "Invalid file name.")
            return
        extension = Path(name).suffix.lower()
        if extension not in AUDIO_TYPES:
            self._error(415, "Supported formats: MP3, FLAC, WAV, M4A, AAC, OGG, OPUS, AIFF.")
            return
        upload_root = getattr(self.server, "upload_root", None)
        if upload_root is None:
            self._error(503, "Upload directory is not configured.")
            return
        upload_root = Path(upload_root)
        temporary = None
        try:
            if upload_root.is_symlink() or not upload_root.is_dir():
                raise OSError("upload directory unavailable")
            self.connection.settimeout(60)
            stem, suffix = Path(name).stem, Path(name).suffix
            target = upload_root / name
            temporary = upload_root / (".upload-" + os.urandom(12).hex() + extension)
            remaining = int(raw_length)
            with temporary.open("xb") as output:
                while remaining:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise OSError("incomplete upload")
                    output.write(chunk)
                    remaining -= len(chunk)
                output.flush()
                os.fsync(output.fileno())
            try:
                parsed = mutagen.File(str(temporary), easy=False)
            except mutagen.MutagenError:
                parsed = None
            if parsed is None:
                temporary.unlink(missing_ok=True)
                self._error(415, "The file is not recognized as valid audio.")
                return
            index = 2
            while True:
                try:
                    os.link(temporary, target)
                    break
                except FileExistsError:
                    target = upload_root / f"{stem} ({index}){suffix}"
                    index += 1
            temporary.unlink()
            payload = self.server.library.scan()
            relative = target.relative_to(self.server.library.root.path).as_posix()
            identifier = hashlib.sha256(relative.encode("utf-8")).hexdigest()[:32]
            indexed = self.library.track(identifier)
            if indexed is None:
                self._error(422, "The file was stored but could not be indexed.")
                return
            self._json(201, {"track": indexed.public, "count": len(payload.get("tracks", []))})
        except (OSError, ValueError, mutagen.MutagenError):
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    pass
            self._error(500, "Upload failed. Check the upload directory permissions and storage.")

    def _unsupported_method(self):
        self._response_started = False
        self.close_connection = True
        self._error(405, "该接口不支持此请求方法。")

    do_OPTIONS = _unsupported_method
    do_PUT = _unsupported_method
    do_PATCH = _unsupported_method

    def _audio(self, identifier: str):
        track = self.library.track(identifier)
        if track is None:
            self._error(404, "歌曲不存在，请刷新曲库。")
            return
        try:
            source = self.library.root.open(track.path)
        except (OSError, ValueError):
            self._error(404, "歌曲已移动或无法读取，请刷新曲库。")
            return
        with source:
            size = source.remote_size if hasattr(source,"remote_size") else os.fstat(source.fileno()).st_size
            values = self.headers.get_all("Range", [])
            try:
                if len(values) > 1:
                    raise ValueError("Multiple ranges")
                start, end, partial = parse_range(values[0] if values else None, size)
            except ValueError:
                self._error(416, "音频范围无效。", {"Content-Range": f"bytes */{size}", "Accept-Ranges": "bytes"})
                return
            length = max(0, end - start + 1)
            self.send_response(206 if partial else 200)
            self.send_header("Content-Type", AUDIO_TYPES[track.path.suffix.lower()])
            self.send_header("Content-Length", str(length))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            if partial:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if self.command == "HEAD":
                return
            source.seek(start)
            remaining = length
            while remaining:
                block = source.read(min(64 * 1024, remaining))
                if not block:
                    self.close_connection = True
                    break
                self.wfile.write(block)
                remaining -= len(block)

    def _cover(self, identifier: str):
        cover = self.library.cover(identifier)
        if cover is None:
            self._error(404, "没有可用封面。")
            return
        data, media_type = cover
        self.send_response(200)
        self.send_header("Content-Type", media_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)


def create_server(root: str | Path, host: str = "0.0.0.0", port: int = 8080, *, cache_root=None, upload_root=None, upload_token=None):
    server = ThreadingHTTPServer((host, port), MusicHandler)
    server.daemon_threads = True
    server.library = MusicLibrary(root, cache_root=cache_root)
    server.sources = SourceManager(server.library, cache_root, MusicLibrary)
    configured_upload_root = upload_root if upload_root is not None else os.environ.get("NIGHTWAVE_UPLOAD_ROOT", "")
    server.upload_root = Path(configured_upload_root).absolute() if configured_upload_root else None
    server.upload_token = upload_token if upload_token is not None else os.environ.get("NIGHTWAVE_UPLOAD_TOKEN", "")
    server.profile = ProfileStore(server.library.cache.root) if server.library.cache else None
    server.playlists = None
    server.playlists_error = ""
    if server.library.cache:
        try:
            server.playlists = PlaylistStore(server.library.cache.root)
        except (OSError, ValueError):
            # Keep music playable if an unrelated playlist cache needs repair.
            server.playlists_error = "歌单缓存暂时无法读取，原文件保留；音乐可以照常播放。"
    return server


if __name__ == "__main__":
    server = create_server(os.environ.get("MUSIC_ROOT", "/music"), port=int(os.environ.get("NIGHTWAVE_API_PORT", "8080")), cache_root=os.environ.get("NIGHTWAVE_CACHE_ROOT"))
    print("Nightwave read-only music API listening", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

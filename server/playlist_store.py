"""Playlists live in Nightwave's cache, never beside the music files."""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import uuid

IDENTIFIER = re.compile(r"^[0-9a-f]{32}$")
MAX_PLAYLISTS = 80
MAX_TRACKS = 5000
MAX_TOTAL_TRACKS = 20000


class PlaylistError(ValueError):
    pass


class PlaylistConflict(PlaylistError):
    pass


class PlaylistStore:
    def __init__(self, cache_root):
        self.root = Path(cache_root).absolute()
        if self.root.is_symlink() or not self.root.is_dir():
            raise PlaylistError("歌单缓存目录不可用。")
        self.path = self.root / "playlists.json"
        self.lock = threading.RLock()
        self.data = {"revision": 0, "playlists": []}
        if self.path.exists() or self.path.is_symlink():
            if self.path.is_symlink() or not self.path.is_file() or self.path.stat().st_size > 2 * 1024 * 1024:
                raise PlaylistError("歌单缓存不可读取。")
            with self.path.open("r", encoding="utf-8") as stream:
                self.data = self.validate(json.load(stream))

    @staticmethod
    def name(value):
        if not isinstance(value, str) or not value.strip() or len(value.strip()) > 80 or any(ord(char) < 32 for char in value):
            raise PlaylistError("歌单名称需要 1 到 80 个字符。")
        return value.strip()

    @classmethod
    def validate(cls, value):
        if not isinstance(value, dict) or type(value.get("revision")) is not int or not 0 <= value["revision"] < 2**53:
            raise PlaylistError("歌单版本无效。")
        lists = value.get("playlists")
        if not isinstance(lists, list) or len(lists) > MAX_PLAYLISTS:
            raise PlaylistError("歌单数量超过限制。")
        seen, total, result = set(), 0, []
        for item in lists:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not IDENTIFIER.fullmatch(item["id"]) or item["id"] in seen:
                raise PlaylistError("歌单标识无效。")
            seen.add(item["id"])
            tracks = item.get("trackIds")
            if not isinstance(tracks, list) or len(tracks) > MAX_TRACKS or any(not isinstance(track, str) or not IDENTIFIER.fullmatch(track) for track in tracks) or len(set(tracks)) != len(tracks):
                raise PlaylistError("歌单歌曲列表无效。")
            total += len(tracks)
            result.append({"id": item["id"], "name": cls.name(item.get("name")), "trackIds": list(tracks)})
        if total > MAX_TOTAL_TRACKS:
            raise PlaylistError("歌单总歌曲数超过限制。")
        return {"revision": value["revision"], "playlists": result}

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.data)

    def mutate(self, payload, track_exists):
        if not isinstance(payload, dict) or type(payload.get("revision")) is not int:
            raise PlaylistError("歌单请求无效。")
        with self.lock:
            if payload["revision"] != self.data["revision"]:
                raise PlaylistConflict("另一台设备更新了歌单，已读取最新内容，请重新操作。")
            draft = copy.deepcopy(self.data)
            action = payload.get("action")
            created = None
            if action == "create":
                created = uuid.uuid4().hex
                draft["playlists"].append({"id": created, "name": self.name(payload.get("name")), "trackIds": []})
            else:
                item = next((item for item in draft["playlists"] if item["id"] == payload.get("id")), None)
                if item is None:
                    raise PlaylistError("歌单不存在，请刷新歌单。")
                if action == "rename":
                    item["name"] = self.name(payload.get("name"))
                elif action == "delete":
                    draft["playlists"].remove(item)
                elif action in ("add", "remove"):
                    identifier = payload.get("trackId")
                    if not isinstance(identifier, str) or not IDENTIFIER.fullmatch(identifier):
                        raise PlaylistError("歌曲标识无效。")
                    if action == "add":
                        if not track_exists(identifier):
                            raise PlaylistError("歌曲已移动，请先刷新曲库。")
                        if identifier not in item["trackIds"]:
                            item["trackIds"].append(identifier)
                    elif identifier in item["trackIds"]:
                        item["trackIds"].remove(identifier)
                else:
                    raise PlaylistError("不支持这个歌单操作。")
            draft["revision"] += 1
            draft = self.validate(draft)
            self._save(draft)
            self.data = draft
            result = copy.deepcopy(draft)
            if created:
                result["createdId"] = created
            return result

    def _save(self, value):
        if self.root.is_symlink() or self.path.is_symlink():
            raise PlaylistError("歌单缓存路径不可写入。")
        descriptor, temporary = tempfile.mkstemp(prefix=".playlists-", suffix=".tmp", dir=self.root)
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
                json.dump(value, stream, ensure_ascii=False, separators=(",", ":"))
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, self.path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

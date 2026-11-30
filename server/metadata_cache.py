"""Local metadata cache compatibility; no online providers or background queries."""
from __future__ import annotations
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import threading
import unicodedata
ID_RE = re.compile(r"^[0-9a-f]{32}$")
COVER_NAME_RE = re.compile(r"^[0-9a-f]{32}-[0-9a-f]{16}\.cover$")
UNKNOWN = {"", "unknown", "unknownartist", "unknownalbum", "untitled", "未知", "未知歌手", "未知专辑", "未分类"}
POLICY = "nightwave-scrape-v1"
def known(value):
    value = unicodedata.normalize("NFKC", value if isinstance(value, str) else "").casefold()
    return "".join(char for char in value if char.isalnum()) not in UNKNOWN
class Cancelled(Exception):
    pass
def check_cancel(cancel):
    if cancel.is_set():
        raise Cancelled()

class EnrichmentStore:
    def __init__(self, root, music_root):
        self.root = Path(root).absolute()
        music_root = Path(music_root).resolve()
        resolved = self.root.resolve()
        if resolved == music_root or music_root in resolved.parents or resolved in music_root.parents:
            raise ValueError("Cache must be separate from music")
        if self.root.is_symlink():
            raise ValueError("Cache must not be a symlink")
        self.root.mkdir(parents=True, exist_ok=True)
        self.covers = self.root / "covers"
        self.covers.mkdir(exist_ok=True)
        if self.covers.is_symlink():
            raise ValueError("Unsafe cache covers")
        for item in self.root.iterdir():
            if item.is_symlink():
                raise ValueError("Unsafe cache item")
        self._lock = threading.RLock()
        self.db = sqlite3.connect(self.root / "metadata.sqlite3", check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS metadata (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, payload TEXT NOT NULL)")
        self.db.commit()

    def get(self, identifier, fingerprint):
        try:
            with self._lock:
                row = self.db.execute("SELECT payload FROM metadata WHERE id=? AND fingerprint=?", (identifier, fingerprint)).fetchone()
        except sqlite3.Error:
            return None
        if row is None:
            return None
        try:
            payload = json.loads(row[0])
            return payload if payload.get("policy") == POLICY else None
        except (ValueError, AttributeError):
            return None

    def put(self, identifier, fingerprint, payload, cancel, image=None):
        check_cancel(cancel)
        if not ID_RE.fullmatch(identifier):
            raise ValueError("Invalid cache ID")
        payload = copy.deepcopy(payload)
        payload["policy"] = POLICY
        if image:
            name = f"{identifier}-{hashlib.sha256(image).hexdigest()[:16]}.cover"
            target = self.covers / name
            if target.is_symlink():
                raise ValueError("Unsafe cache cover")
            descriptor, temporary = tempfile.mkstemp(prefix=".pending-", dir=self.covers)
            try:
                with os.fdopen(descriptor, "wb") as output:
                    output.write(image)
                    output.flush()
                    os.fsync(output.fileno())
                check_cancel(cancel)
                os.replace(temporary, target)
                payload["coverFile"] = name
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
        with self._lock:
            check_cancel(cancel)
            self.db.execute("INSERT OR REPLACE INTO metadata (id,fingerprint,payload) VALUES (?,?,?)", (identifier, fingerprint, json.dumps(payload, ensure_ascii=False)))
            self.db.commit()

    def cover(self, identifier, fingerprint, image_type):
        entry = self.get(identifier, fingerprint)
        name = entry.get("coverFile", "") if entry else ""
        if not COVER_NAME_RE.fullmatch(name) or not name.startswith(identifier + "-"):
            return None
        path = self.covers / name
        try:
            if path.is_symlink() or path.resolve().parent != self.covers.resolve():
                return None
            with path.open("rb") as source:
                data = source.read(2 * 1024 * 1024 + 1)
            kind = image_type(data)
            return (data, kind) if kind and len(data) <= 2 * 1024 * 1024 else None
        except OSError:
            return None



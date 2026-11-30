"""Single personal profile, independent of the selected library and device queue."""
from __future__ import annotations
import copy
import json
import math
from pathlib import Path
import threading
from playlist_store import PlaylistStore, PlaylistError, IDENTIFIER

class ProfileStore:
    _save = PlaylistStore._save

    def __init__(self, root):
        self.root = Path(root)
        self.path = self.root / "profile.json"
        self.lock = threading.RLock()
        self.data = {"revision":0,"favorites":{},"recent":{},"positions":{},"listening":{},"listeningEvents":{}}
        if self.path.exists():
            if self.path.is_symlink() or self.path.stat().st_size > 8*1024*1024:
                raise PlaylistError("共享资料文件不可读取。")
            data=json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(data,dict) or not all(isinstance(data.get(key),dict) for key in ("favorites","recent","positions")):
                raise PlaylistError("共享资料格式无效。")
            self.data=data
            self.data.setdefault("listening",{})
            self.data.setdefault("listeningEvents",{})

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(self.data)

    def mutate(self, payload):
        if not isinstance(payload,dict) or not isinstance(payload.get("operations"),list) or len(payload["operations"])>1000:
            raise PlaylistError("共享资料请求无效。")
        with self.lock:
            draft=copy.deepcopy(self.data)
            import time
            now=time.time()
            for index, operation in enumerate(payload["operations"]):
                stamp=now+index/1000000
                if not isinstance(operation,dict): raise PlaylistError("共享资料操作无效。")
                identifier=operation.get("id")
                kind=operation.get("kind")
                if not isinstance(identifier,str) or not IDENTIFIER.fullmatch(identifier): raise PlaylistError("歌曲标识无效。")
                if kind=="favorite":
                    if type(operation.get("value")) is not bool: raise PlaylistError("收藏状态无效。")
                    # Initial browser migration only fills absent keys, preserving removals.
                    if not payload.get("migration") or identifier not in draft["favorites"]:
                        draft["favorites"][identifier]={"value":operation["value"],"updatedAt":now}
                elif kind=="recent":
                    if not payload.get("migration") or identifier not in draft["recent"]:
                        draft["recent"][identifier]=stamp
                elif kind=="listen":
                    event=operation.get("eventId")
                    if not isinstance(event,str) or not IDENTIFIER.fullmatch(event): raise PlaylistError("收听记录标识无效。")
                    if event not in draft["listeningEvents"]:
                        entry=draft["listening"].get(identifier,{"count":0})
                        draft["listening"][identifier]={"count":entry["count"]+1,"lastPlayed":stamp}
                        draft["listeningEvents"][event]=stamp
                elif kind=="position":
                    value=operation.get("value")
                    if type(value) not in (int,float) or not math.isfinite(value) or not 0<=value<=604800: raise PlaylistError("播放位置无效。")
                    if not payload.get("migration") or identifier not in draft["positions"]:
                        draft["positions"][identifier]={"time":value,"updatedAt":now}
                else: raise PlaylistError("共享资料操作不支持。")
            for key,limit in (("favorites",20000),("recent",200),("positions",10000),("listening",20000),("listeningEvents",20000)):
                if len(draft[key])>limit:
                    if key=="favorites": raise PlaylistError("收藏数量超过限制。")
                    draft[key]=dict(sorted(draft[key].items(),key=lambda pair:pair[1].get("updatedAt",pair[1].get("lastPlayed",0)) if isinstance(pair[1],dict) else pair[1],reverse=True)[:limit])
            draft["revision"]+=1
            self._save(draft)
            self.data=draft
            return self.snapshot()

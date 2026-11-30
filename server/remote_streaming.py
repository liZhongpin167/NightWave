"""Remote index and bounded seekable reads; audio is never downloaded to disk."""
from __future__ import annotations
import base64
import hashlib
import io
import json
import math
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from datetime import datetime, timezone
import mutagen
from remote_protocols import open_remote, RemoteError

class RangeReader(io.BufferedIOBase):
    def __init__(self, remote, name, size, budget=None, owner=None, streaming=False):
        self.remote,self.name,self.remote_size=remote,name,size
        self.position=0
        self.budget=budget
        self.owner=owner
        self.streaming=streaming
        self.stream_owner=None
        self.stream=None
        self.blocks={}
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.position
    def seek(self,offset,whence=0):
        position=offset if whence==0 else self.position+offset if whence==1 else self.remote_size+offset
        if position<0: raise ValueError("Invalid remote seek")
        if self.stream_owner is not None:
            self.stream_owner.__exit__(None,None,None)
            self.stream_owner=self.stream=None
        self.position=position
        return position
    def read(self,size=-1):
        remaining=max(0,self.remote_size-self.position)
        length=remaining if size is None or size<0 else min(size,remaining)
        if self.budget is not None:
            if length>self.budget: raise RemoteError("远端标签超过读取限额，使用文件名信息。")
            self.budget-=length
        if not length:return b""
        if self.streaming and hasattr(self.remote,"open_stream"):
            if self.stream is None:
                self.stream_owner=self.remote.open_stream(self.name,self.position)
                self.stream=self.stream_owner.__enter__()
            data=self.stream.read(length)
        else:
            chunks=[]
            cursor=self.position
            left=length
            while left:
                base=(cursor//65536)*65536
                if base not in self.blocks:
                    block_length=min(65536,self.remote_size-base)
                    if hasattr(self.remote,"open_stream"):
                        if self.stream is None or getattr(self,"stream_offset",None)!=base:
                            if self.stream_owner:self.stream_owner.__exit__(None,None,None)
                            self.stream_owner=self.remote.open_stream(self.name,base)
                            self.stream=self.stream_owner.__enter__()
                        block=self.stream.read(block_length)
                        self.stream_offset=base+len(block)
                    else:
                        block=self.remote.read_range(self.name,base,block_length)
                    self.blocks[base]=block
                    if len(self.blocks)>128:self.blocks.pop(next(iter(self.blocks)))
                block=self.blocks.get(base,b"")
                part=block[cursor-base:cursor-base+left]
                if not part:break
                chunks.append(part);cursor+=len(part);left-=len(part)
            data=b"".join(chunks)
        self.position+=len(data)
        return data
    def close(self):
        if self.stream_owner:
            self.stream_owner.__exit__(None,None,None)
            self.stream_owner=self.stream=None
        if self.owner:
            self.owner.__exit__(None,None,None)
            self.owner=None
        super().close()

class RemoteRoot:
    def __init__(self,library):
        self.library=library
        self.path=library.manager.root/library.identifier/"music"
    def open(self,path):
        name=path.relative_to(self.path).as_posix()
        item=next((item for item in self.library.index.values() if item["name"]==name),None)
        if item is None: raise RemoteError("远端曲目不存在，请更新索引。")
        config=self.library.manager.connection_config(self.library.identifier)
        owner=open_remote(config,self.library.manager.root/"known_hosts")
        remote=owner.__enter__()
        return RangeReader(remote,name,item["size"],owner=owner,streaming=True)

class RemoteLibrary:
    cache=None
    cache_warning=None
    def __init__(self,manager,identifier):
        self.manager,self.identifier=manager,identifier
        self.root=RemoteRoot(self)
        self.index={}
        self.scanned_at=""
        self.revision=0
        self.index_path=manager.root/identifier/"on-demand.json"
        if self.index_path.exists():
            payload=json.loads(self.index_path.read_text(encoding="utf-8"))
            self.index=payload.get("entries",{})
            self.scanned_at=payload.get("scannedAt","")
    def get(self):
        import copy
        return {"mode":"library","tracks":[copy.deepcopy(item["public"]) for item in self.index.values()],"scannedAt":self.scanned_at,"readingMode":"on-demand","metadataRevision":self.revision}
    def track(self,identifier):
        item=self.index.get(identifier)
        return SimpleNamespace(path=self.root.path/item["name"],public=item["public"],fingerprint=str(item["modified"]),stat_signature=None) if item else None
    def is_current(self,track): return track.public["id"] in self.index
    def cover(self,identifier):
        from library_server import _image_type
        item=self.index.get(identifier)
        data=base64.b64decode(item.get("cover", "")) if item else b""
        kind=_image_type(data)
        return (data,kind) if kind else None
    def local_cover(self,identifier): return self.cover(identifier)
    def scan(self,**kwargs):
        with self.manager.lock:
            if self.identifier not in self.manager.jobs:self.manager._start(self.identifier)
        return self.get()
    def save_index(self):
        self.index_path.parent.mkdir(parents=True,exist_ok=True)
        temporary=self.index_path.with_suffix('.tmp')
        temporary.write_text(json.dumps({"entries":self.index,"scannedAt":self.scanned_at},ensure_ascii=False),encoding='utf-8')
        temporary.replace(self.index_path)

    def build(self,config):
        from library_server import AUDIO_TYPES,_tag,_tag_lyrics,_tag_plain_lyrics,_image_type,parse_lrc
        old_index=dict(self.index)
        entries={}
        with open_remote(config,self.manager.root/"known_hosts") as remote:
            remote.test()
            files={}
            for name,size,modified in remote.walk():
                self.manager._checkpoint(self.identifier)
                path=PurePosixPath(name)
                if path.is_absolute() or ".." in path.parts or "\\" in name or ":" in name or any(part.startswith(".") for part in path.parts):continue
                if type(size) is not int or size<0 or not math.isfinite(modified):raise RemoteError("远端文件信息无效。")
                files[name]=(size,modified)
                if len(files)>100000:raise RemoteError("远端索引超过 10 万文件限制。")
                if path.suffix.lower() in AUDIO_TYPES:
                    identifier=hashlib.sha256((self.identifier+"\x00"+name).encode()).hexdigest()[:32]
                    placeholder={"id":identifier,"sourceId":self.identifier,"title":path.stem,"artist":"未知歌手","album":path.parent.name or "未分类","fileName":path.name,"format":path.suffix[1:].upper(),"duration":0,"lyrics":[],"audioUrl":"/api/audio/"+identifier,"coverUrl":"/api/cover/"+identifier}
                    prior=self.index.get(identifier)
                    entries[identifier]=prior if prior and prior["size"]==size and prior["modified"]==modified else {"name":name,"size":size,"modified":modified,"public":placeholder,"cover":""}
                    self.index={**old_index,**entries}
                    with self.manager.lock:self.manager.entries[self.identifier].update(count=len(entries),downloaded=len(entries))

                self.manager._checkpoint(self.identifier)
                path=PurePosixPath(name)
                if path.suffix.lower() not in AUDIO_TYPES:continue
                identifier=hashlib.sha256((self.identifier+"\x00"+name).encode()).hexdigest()[:32]
                previous=old_index.get(identifier)
                if not config.get("forceMetadata") and previous and previous["size"]==size and previous["modified"]==modified and previous.get("metadataVersion")==2:
                    entries[identifier]=previous
                    continue
                public={"id":identifier,"sourceId":self.identifier,"title":path.stem,"artist":"未知歌手","album":path.parent.name or "未分类","albumArtist":"","trackNumber":"","discNumber":"","year":"","fileName":path.name,"format":path.suffix[1:].upper(),"duration":0,"lyrics":[],"plainLyrics":"","audioUrl":"/api/audio/"+identifier,"coverUrl":"/api/cover/"+identifier,"metadataSources":{}}
                cover=b""
                parsed=False
                try:
                    with RangeReader(remote,name,size,budget=8*1024*1024) as reader:
                        audio=mutagen.File(reader,easy=False)
                    if audio is not None:
                        parsed=True
                        for field in ("title","artist","album","albumArtist","trackNumber","discNumber","year"):
                            tagged=_tag(audio.tags,field,"")
                            if tagged:public[field]=tagged;public["metadataSources"][field]="tag"
                        length=float(getattr(audio.info,"length",0) or 0)
                        public["duration"]=length if math.isfinite(length) and length>=0 else 0
                        public["lyrics"]=_tag_lyrics(audio.tags)
                        public["plainLyrics"]=_tag_plain_lyrics(audio.tags)
                        pictures=list(getattr(audio,"pictures",[]))
                        if audio.tags and hasattr(audio.tags,"getall"):pictures.extend(audio.tags.getall("APIC"))
                        if audio.tags:
                            try:pictures.extend(audio.tags.get("covr",[]))
                            except (ValueError,KeyError):pass
                        for picture in pictures:
                            data=picture if isinstance(picture,bytes) else getattr(picture,"data",b"")
                            if _image_type(data) and len(data)<=12*1024*1024:cover=bytes(data);break
                except (ValueError,OSError,mutagen.MutagenError):
                    public["metadataWarning"]="部分远端标签无法读取，使用文件名信息。"
                sidecar=str(path.with_suffix('.lrc'))
                if sidecar in files and files[sidecar][0]<=1024*1024:
                    public["lyrics"]=parse_lrc(remote.read_range(sidecar,0,files[sidecar][0]))
                if not cover:
                    for stem in (str(path.with_suffix('')),str(path.parent/'cover'),str(path.parent/'folder')):
                        for suffix in ('.jpg','.jpeg','.png','.webp'):
                            candidate=stem+suffix
                            if candidate in files and files[candidate][0]<=12*1024*1024:
                                data=remote.read_range(candidate,0,files[candidate][0])
                                if _image_type(data):cover=data;break
                        if cover:break
                if cover:public["coverUrl"] += "?v=" + hashlib.sha256(cover).hexdigest()[:16]
                entries[identifier]={"name":name,"size":size,"modified":modified,"public":public,"cover":base64.b64encode(cover).decode(),"metadataVersion":2 if parsed else 0}
                self.index={**old_index,**entries}
                self.revision+=1
                with self.manager.lock:
                    self.manager.entries[self.identifier]["downloaded"]=len(entries)
                    self.manager.entries[self.identifier]["metadataProcessed"]=self.revision
                if self.revision==1 or self.revision%10==0:self.save_index()

            for identifier,item in entries.items():
                self.manager._checkpoint(self.identifier)
                path=PurePosixPath(item["name"])
                sidecar=str(path.with_suffix('.lrc'))
                if (config.get("forceMetadata") or not item["public"].get("lyrics")) and sidecar in files and files[sidecar][0]<=1024*1024:
                    item["public"]["lyrics"]=parse_lrc(remote.read_range(sidecar,0,files[sidecar][0]))
                if not item.get("cover"):
                    for stem in (str(path.with_suffix('')),str(path.parent/'cover'),str(path.parent/'folder')):
                        found=False
                        for suffix in ('.jpg','.jpeg','.png','.webp'):
                            candidate=stem+suffix
                            if candidate in files and files[candidate][0]<=12*1024*1024:
                                data=remote.read_range(candidate,0,files[candidate][0])
                                if _image_type(data):item["cover"]=base64.b64encode(data).decode();found=True;break
                        if found:break
        scanned=datetime.now(timezone.utc).isoformat()
        self.index_path.parent.mkdir(parents=True,exist_ok=True)
        temporary=self.index_path.with_suffix('.tmp')
        temporary.write_text(json.dumps({"entries":entries,"scannedAt":scanned},ensure_ascii=False),encoding='utf-8')
        temporary.replace(self.index_path)
        self.index,self.scanned_at=entries,scanned

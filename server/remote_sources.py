"""Remote libraries imported read-only into the separate cache volume.

Connection passwords default to process memory; explicit opt-in saves encrypted credentials.
Remote files are never written.
Each source has its own index; playback uses complete cached files and HTTP ranges.
"""
from __future__ import annotations

import json
import math
import os
from pathlib import Path, PurePosixPath
import threading
import uuid
import shutil
import time

from remote_protocols import open_remote, RemoteError


class SourceError(ValueError):
    pass


class SyncCancelled(RemoteError):
    pass


class LimitedWriter:
    def __init__(self, stream, limit, checkpoint=None):
        self.stream, self.remaining = stream, limit
        self.checkpoint = checkpoint

    def write(self, data):
        if self.checkpoint:
            self.checkpoint()
        if len(data) > self.remaining:
            raise SourceError("远程文件大小发生变化，请重新同步。")
        self.remaining -= len(data)
        return self.stream.write(data)


class SourceManager:
    def __init__(self, local, cache_root, library_factory):
        self.local = local
        self.factory = library_factory
        self.lock = threading.RLock()
        self.entries = {}
        self.libraries = {"local": local}
        self.credentials = {}
        self.jobs = {}
        self.active = "local"
        self.root = Path(cache_root).absolute() / "remote-libraries" if cache_root else None
        self.available = False
        if self.root:
            try:
                self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
                if self.root.is_symlink():
                    raise OSError("Unsafe cache")
                os.chmod(self.root, 0o700)
                state = self.root / "sources.json"
                if state.exists():
                    payload = json.loads(state.read_text(encoding="utf-8"))
                    for item in payload.get("sources", []):
                        if not isinstance(item, dict) or not self._id(item.get("id", "")):
                            continue
                        entry = self.validate(item)
                        entry.update(id=item["id"], status="needs_credentials", error="", downloaded=0)
                        self.entries[item["id"]] = entry
                    self.active = payload.get("active", "local")
                    if self.active not in self.entries:
                        self.active = "local"
                self.available = True
                for identifier, item in self.entries.items():
                    if item.get("rememberCredentials"):
                        try:
                            encrypted = (self.root / (identifier + ".credentials")).read_bytes()
                            self.credentials[identifier] = self._credentials(json.loads(self._cipher().decrypt(encrypted)))
                            item["status"] = "ready"
                        except Exception:
                            item["error"] = "保存的凭据不可读取，请重新连接。"
                self.scheduler_stop = threading.Event()
                threading.Thread(target=self._schedule, daemon=True).start()
            except (OSError, ValueError, TypeError):
                self.entries = {}
                self.active = "local"

    @staticmethod
    def _id(identifier):
        return isinstance(identifier, str) and len(identifier) == 32 and all(c in "0123456789abcdef" for c in identifier)

    @staticmethod
    def validate(data):
        if not isinstance(data, dict):
            raise SourceError("连接参数必须为 JSON 对象。")
        protocol = data.get("protocol")
        if protocol not in ("ftp", "sftp", "smb"):
            raise SourceError("请选择 SFTP、FTP 或 SMB。")
        result = {"protocol": protocol}
        for key, default, limit in (("name", "远程曲库", 100), ("host", "", 253), ("path", "/", 2048), ("share", "", 255), ("hostKey", "", 128)):
            value = data.get(key, default)
            if not isinstance(value, str) or len(value) > limit or any(ord(c) < 32 for c in value):
                raise SourceError("连接参数含有无效字符或过长。")
            result[key] = value.strip()
        if not result["host"] or any(c in result["host"] for c in "/\\@ "):
            raise SourceError("主机请填写 IP 或主机名，不要填写协议前缀。")
        if not result["name"]:
            raise SourceError("请填写曲库名称。")
        try:
            result["port"] = int(data.get("port") or {"ftp": 21, "sftp": 22, "smb": 445}[protocol])
        except (TypeError, ValueError):
            raise SourceError("端口必须是数字。") from None
        if not 1 <= result["port"] <= 65535:
            raise SourceError("端口超出范围。")
        if protocol == "smb" and not result["share"]:
            raise SourceError("请填写 SMB 共享名称。")
        try:
            interval = int(data.get("syncInterval", 0))
        except (ValueError, TypeError):
            raise SourceError("自动同步间隔必须为分钟数。") from None
        if interval != 0 and not 5 <= interval <= 10080:
            raise SourceError("自动同步间隔应为 5–10080 分钟，0 为关闭。")
        mode=data.get("readingMode", "cached")
        if mode not in ("cached","on-demand"):raise SourceError("请选择按需读取或本地缓存。")
        result["readingMode"]=mode
        result["syncInterval"] = interval
        result["rememberCredentials"] = data.get("rememberCredentials") is True
        return result

    def _save(self):
        # Persist connection locations, never username/password or protocol errors.
        keys = ("id", "name", "protocol", "host", "port", "path", "share", "hostKey", "syncInterval", "rememberCredentials", "readingMode")
        payload = {"active": self.active, "sources": [{k: item[k] for k in keys} for item in self.entries.values()]}
        temporary = self.root / "sources.json.tmp"
        with temporary.open("w", encoding="utf-8") as stream:
            os.chmod(temporary, 0o600)
            json.dump(payload, stream, ensure_ascii=False)
        temporary.replace(self.root / "sources.json")

    def snapshot(self):
        with self.lock:
            sources = [{"id": "local", "name": "本机曲库", "protocol": "local", "status": "ready", "active": self.active == "local"}]
            for item in self.entries.values():
                sources.append({**item, "active": item["id"] == self.active, "cacheBytes": self._cache_bytes(item["id"])})
            return {"sources": sources, "active": self.active, "enabled": self.available,
                    "mode": "cached", "passwordsStored": any(item.get("rememberCredentials") for item in self.entries.values())}

    def _library(self, identifier):
        if identifier not in self.libraries:
            if self.entries[identifier].get("readingMode")=="on-demand":
                from remote_streaming import RemoteLibrary
                self.libraries[identifier]=RemoteLibrary(self,identifier)
                return self.libraries[identifier]
            music = self.root / identifier / "music"
            music.mkdir(parents=True, exist_ok=True)
            self.libraries[identifier] = self.factory(music, cache_root=self.root / identifier / "metadata")
            self.libraries[identifier].id_namespace = identifier
        return self.libraries[identifier]

    def current_library(self):
        with self.lock:
            return self._library(self.active)

    def library_for(self, identifier):
        with self.lock:
            if identifier != "local":
                self._require(identifier)
            return self._library(identifier)

    def _require(self, identifier):
        if not self.available:
            raise SourceError("远程曲库需要可写的元数据缓存卷 /cache。")
        if identifier not in self.entries:
            raise SourceError("曲库不存在。")
        return self.entries[identifier]

    @staticmethod
    def _credentials(data):
        result = {}
        for key in ("username", "password"):
            value = data.get(key, "")
            if not isinstance(value, str) or len(value) > 4096 or "\x00" in value:
                raise SourceError("连接凭据无效。")
            result[key] = value
        return result

    def browse(self, data):
        if not self.available:raise SourceError("目录浏览需要可写缓存卷以校验主机密钥。")
        if not isinstance(data,dict):raise SourceError("目录浏览参数无效。")
        identifier=data.get("sourceId")
        with self.lock:
            previous=dict(self._require(identifier)) if identifier else {}
            config=self.validate({**previous,**data})
            credentials=dict(self.credentials.get(identifier,{})) if identifier else {}
            if "password" in data or "username" in data:
                credentials=self._credentials(data)
            if not credentials:raise SourceError("请先输入远程账号和密码。")
            config.update(credentials)
        try:
            with open_remote(config,self.root/"known_hosts") as remote:
                directories=remote.list_directories()
                path=config["path"] if config["protocol"]=="smb" else remote.root
                return {"path":path,"directories":directories,"truncated":len(directories)>=2000}
        except RemoteError as error:
            raise SourceError(str(error)) from None

    def mutate(self, identifier, action, data):
        with self.lock:
            if action == "create":
                if not self.available:
                    raise SourceError("远程曲库需要可写的元数据缓存卷 /cache。")
                if len(self.entries) >= 32:
                    raise SourceError("最多添加 32 个远程曲库。")
                item = self.validate(data)
                credentials = self._credentials(data)
                identifier = uuid.uuid4().hex
                item.update(id=identifier, status="ready", error="", downloaded=0)
                self.entries[identifier] = item
                self.credentials[identifier] = credentials
                self._store_credentials(identifier)
                self._save()
                self._start(identifier)
            elif action == "activate":
                if identifier != "local":
                    self._require(identifier)
                    self._library(identifier)
                self.active = identifier
                if self.available:
                    self._save()
            elif action == "remove":
                item = self._require(identifier)
                if identifier in self.jobs:
                    raise SourceError("请先取消同步，等待任务结束后移除。")
                del self.entries[identifier]
                self.credentials.pop(identifier, None)
                (self.root / (identifier + ".credentials")).unlink(missing_ok=True)
                self.libraries.pop(identifier, None)
                if self.active == identifier:
                    self.active = "local"
                self._save()
            elif action in ("pause", "resume", "cancel"):
                item = self._require(identifier)
                job = self.jobs.get(identifier)
                if not job:
                    raise SourceError("当前没有同步任务。")
                if action == "pause":
                    job["paused"] = True
                    item["status"] = "paused"
                else:
                    job["paused"] = False
                    if action == "cancel":
                        job["cancelled"] = True
                        item["status"] = "cancelling"
                    else:
                        item["status"] = "syncing"
                    job["wake"].set()
            elif action == "edit":
                item = self._require(identifier)
                if identifier in self.jobs:
                    raise SourceError("请先结束同步再编辑连接。")
                replacement = self.validate({**item, **data})
                identity_fields = ("protocol", "host", "port", "path", "share", "readingMode")
                if any(replacement[key] != item[key] for key in identity_fields) and self._cache_bytes(identifier):
                    raise SourceError("更换远端目录前请清理缓存，避免旧音乐混入新连接。")
                changed=any(replacement[key]!=item[key] for key in identity_fields)
                item.update(replacement)
                if changed:
                    self.libraries.pop(identifier,None)
                    (self.root/identifier/"on-demand.json").unlink(missing_ok=True)
                if "password" in data:
                    self.credentials[identifier] = self._credentials(data)
                self._store_credentials(identifier)
                self._save()
                if item.get("readingMode")=="on-demand" and identifier in self.credentials:
                    self._start(identifier)
            elif action == "clear-cache":
                self._require(identifier)
                if identifier in self.jobs:
                    raise SourceError("请先结束同步再清理缓存。")
                if data.get("confirm") is not True:
                    raise SourceError("清理缓存需要明确确认。")
                library = self._library(identifier)
                music = library.root.path
                if music.is_symlink() or music.resolve().parent != (self.root / identifier).resolve():
                    raise SourceError("缓存路径无效。")
                for child in (list(music.iterdir()) if music.exists() else []):
                    if child.is_symlink() or child.is_file():
                        child.unlink()
                    elif child.is_dir():
                        shutil.rmtree(child)
                (self.root / identifier / "files.json").unlink(missing_ok=True)
                if hasattr(library,"index"):
                    library.index={}
                    library.index_path.unlink(missing_ok=True)
                else:
                    library.scan()
                self.entries[identifier].update(count=0, downloaded=0, status="idle")
            elif action in ("sync", "reindex", "test", "connect"):
                self._require(identifier)
                if action == "reindex" and self.entries[identifier].get("readingMode") != "on-demand":
                    raise SourceError("重新更新远程索引仅适用于直接读取模式。")
                if action == "connect":
                    if self.entries[identifier]["status"] == "syncing":
                        raise SourceError("此曲库正在同步。")
                    self.credentials[identifier] = self._credentials(data)
                    self.entries[identifier]["rememberCredentials"] = data.get("rememberCredentials", self.entries[identifier].get("rememberCredentials", False)) is True
                    self._store_credentials(identifier)
                    self._save()
                if identifier not in self.credentials:
                    raise SourceError("服务已重启，请重新输入此曲库的连接凭据。")
                if action == "test":
                    config = {**self.entries[identifier], **self.credentials[identifier]}
                    try:
                        with open_remote(config, self.root / "known_hosts") as remote:
                            remote.test()
                    except RemoteError as error:
                        raise SourceError(str(error)) from None
                    except Exception:
                        raise SourceError("连接测试失败，请检查远程服务是否可用。") from None
                else:
                    self._start(identifier, force_metadata=action == "reindex")
            else:
                raise SourceError("不支持的曲库操作。")
            return self.snapshot()

    def connection_config(self, identifier):
        with self.lock:
            item=self._require(identifier)
            if identifier not in self.credentials:raise SourceError("服务已重启，请重新输入此曲库的凭据。")
            return {**item, **self.credentials[identifier]}

    def _schedule(self):
        while not self.scheduler_stop.wait(30):
            with self.lock:
                for identifier, item in self.entries.items():
                    interval = item.get("syncInterval", 0)
                    if interval and identifier in self.credentials and identifier not in self.jobs and time.time() - item.get("lastSyncAttempt", 0) >= interval * 60:
                        self._start(identifier)

    def _cache_bytes(self, identifier):
        music = self.root / identifier / "music"
        return sum(p.stat().st_size for p in music.rglob("*") if p.is_file() and not p.is_symlink()) if music.exists() else 0

    def _checkpoint(self, identifier):
        while True:
            with self.lock:
                job = self.jobs[identifier]
                if job["cancelled"]:
                    raise SyncCancelled()
                if not job["paused"]:
                    return
                wake = job["wake"]
                wake.clear()
            wake.wait(1)

    def _cipher(self):
        from cryptography.fernet import Fernet
        key_path = self.root / "credentials.key"
        if not key_path.exists():
            descriptor = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(Fernet.generate_key())
        return Fernet(key_path.read_bytes())

    def _store_credentials(self, identifier):
        path = self.root / (identifier + ".credentials")
        if not self.entries[identifier].get("rememberCredentials"):
            path.unlink(missing_ok=True)
            return
        if identifier not in self.credentials:
            raise SourceError("请重新输入凭据后记住连接。")
        encrypted = self._cipher().encrypt(json.dumps(self.credentials[identifier]).encode())
        temporary = path.with_suffix(".tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(encrypted)
        temporary.replace(path)

    def _start(self, identifier, force_metadata=False):
        item = self.entries[identifier]
        if identifier in self.jobs:
            raise SourceError("此曲库已有同步任务。")
        self.jobs[identifier] = {"paused": False, "cancelled": False, "wake": threading.Event()}
        item.update(status="syncing", error="", downloaded=0)
        config = {**item, **self.credentials[identifier], "forceMetadata": force_metadata}
        threading.Thread(target=self._sync, args=(identifier, config), daemon=True).start()

    def _sync(self, identifier, config):
        partial = None
        count = 0
        try:
            with self.lock:
                library = self._library(identifier)
            if config.get("readingMode")=="on-demand":
                library.build(config)
                with self.lock:self.entries[identifier].update(status="ready",error="",count=len(library.index))
                return
            music = library.root.path
            state_path = self.root / identifier / "files.json"
            previous = json.loads(state_path.read_text()) if state_path.exists() else {}
            updated = {}
            budget = int(os.environ.get("NIGHTWAVE_REMOTE_CACHE_BYTES", str(20 * 1024**3)))
            total = 0
            count = 0
            with open_remote(config, self.root / "known_hosts") as remote:
                remote.test()
                for name, size, modified in remote.walk():
                    self._checkpoint(identifier)
                    relative = PurePosixPath(name)
                    if relative.is_absolute() or ".." in relative.parts or "\\" in name or ":" in name or any(p.startswith(".") for p in relative.parts):
                        continue
                    if relative.suffix.lower() not in (".mp3", ".flac", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".aiff", ".lrc", ".jpg", ".jpeg", ".png", ".webp"):
                        continue
                    if not isinstance(size, int) or size < 0 or not math.isfinite(modified):
                        raise SourceError("远程目录返回了无效文件大小或时间。")
                    total += size
                    count += 1
                    if total > budget or count > 100000:
                        raise SourceError("曲库超过缓存限额（默认每库 20 GiB、10 万文件）。")
                    destination = music.joinpath(*relative.parts)
                    # No cache symlinks may redirect downloads outside the volume.
                    current = music
                    for part in relative.parts:
                        current = current / part
                        if current.is_symlink():
                            raise SourceError("缓存目录含有符号链接。")
                    signature = [size, modified]
                    if previous.get(name) != signature or not destination.is_file() or destination.stat().st_size != size:
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        partial = destination.with_name(destination.name + ".nightwave-part")
                        with partial.open("wb") as output:
                            writer = LimitedWriter(output, size, lambda: self._checkpoint(identifier))
                            remote.download(name, writer)
                            if writer.remaining:
                                raise SourceError("远程文件传输不完整，请重新同步。")
                        partial.replace(destination)
                        partial = None
                    updated[name] = signature
                    with self.lock:
                        self.entries[identifier]["downloaded"] = count
            # Remove only files recorded by an earlier import and removed remotely.
            for name in previous.keys() - updated.keys():
                relative = PurePosixPath(name)
                if not relative.is_absolute() and ".." not in relative.parts and "\\" not in name:
                    candidate = music.joinpath(*relative.parts)
                    if candidate.resolve().is_relative_to(music.resolve()) and candidate.is_file():
                        candidate.unlink()
            state_path.write_text(json.dumps(updated), encoding="utf-8")
            library.scan()
            with self.lock:
                self.entries[identifier].update(status="ready", error="", downloaded=count, count=len(library.get()["tracks"]))
        except SyncCancelled:
            with self.lock:
                self.entries[identifier].update(status="cancelled", error="", downloaded=count)
        except Exception as error:
            with self.lock:
                self.entries[identifier].update(status="error", error=str(error) if isinstance(error, (SourceError, RemoteError)) else "同步失败，请检查连接凭据、主机密钥、远程目录、磁盘空间及权限。")
        finally:
            with self.lock:
                self.jobs.pop(identifier, None)
                self.entries[identifier]["lastSyncAttempt"] = time.time()
            if partial is not None:
                partial.unlink(missing_ok=True)

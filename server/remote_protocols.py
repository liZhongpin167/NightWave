"""Read-only FTP, SFTP and SMB adapters used by remote music sources.

The module has no network effects on import. Optional protocol dependencies are
loaded only when that protocol is requested. Errors never include credentials.
"""
from __future__ import annotations

import base64
from contextlib import contextmanager
from datetime import datetime, timezone
import ftplib
import hashlib
import hmac
import os
from pathlib import Path
import posixpath
import re
import shutil
import stat
import threading

TIMEOUT = 20
MAX_DIRECTORIES = 10000
MAX_DIRECTORY_DEPTH = 64
_HOST_KEYS_LOCK = threading.Lock()


class RemoteError(ValueError):
    """Public, credential-free connection or path error."""


def _name(value):
    if not isinstance(value, str) or not value or value in (".", ".."):
        raise RemoteError("Remote server returned an invalid file name.")
    if any(char in value for char in ("/", "\\", "\x00", "\r", "\n")):
        raise RemoteError("Remote server returned an unsafe file name.")
    return value


def _relative(value):
    if not isinstance(value, str) or not value or value.startswith("/"):
        raise RemoteError("A relative remote file path is required.")
    parts = value.split("/")
    return "/".join(_name(part) for part in parts)


def _root(value):
    value = str(value or "/")
    if any(char in value for char in ("\\", "\x00", "\r", "\n")):
        raise RemoteError("The remote music directory is invalid.")
    if ".." in value.split("/"):
        raise RemoteError("Parent directory components are not allowed.")
    return posixpath.normpath(value)


def _timestamp(value):
    try:
        return datetime.strptime(value.split(".", 1)[0], "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc).timestamp()
    except (ValueError, AttributeError):
        return 0.0


def _check_directory(relative, count):
    if count > MAX_DIRECTORIES or (relative and len(relative.split("/")) > MAX_DIRECTORY_DEPTH):
        raise RemoteError("The remote directory tree exceeds the supported depth or directory count.")


class FTPRemote:
    def __init__(self, config, known_hosts_path=None):
        self.config = dict(config)
        self.client = ftplib.FTP(timeout=TIMEOUT, encoding="utf-8")
        try:
            self.client.connect(config["host"], int(config.get("port") or 21))
            self.client.login(config.get("username") or "anonymous", config.get("password") or "")
            self.client.cwd(_root(config.get("path")))
            self.root = self.client.pwd()
            self.client.voidcmd("TYPE I")
        except Exception:
            self.close()
            raise

    def _entries(self, directory):
        try:
            listing = list(self.client.mlsd(directory, facts=["type", "size", "modify"]))
        except ftplib.error_perm as error:
            if not str(error).startswith(("500", "501", "502", "504")):
                raise
            # Older FTP servers may only offer Unix LIST. Symlinks are skipped;
            # unknown formats are rejected rather than guessing unsafe paths.
            lines = []
            self.client.retrlines("LIST " + directory, lines.append)
            listing = []
            for line in lines:
                if line.startswith("total "):
                    continue
                match = re.match(r"^([dl-])[rwxStTs-]{9}\s+\S+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$", line)
                if not match:
                    raise RemoteError("This FTP server requires MLSD or a Unix LIST directory format.")
                kind, size, name = match.groups()
                if kind == "l":
                    continue
                listing.append((name, {"type": "dir" if kind == "d" else "file", "size": size}))
        return listing

    def list_directories(self):
        result=[]
        for name,facts in self._entries(self.root):
            if facts.get("type", "").lower()=="dir" and name not in (".",".."):
                result.append(_name(name))
                if len(result)>=2000:break
        return sorted(result,key=str.casefold)

    def test(self):
        self._entries(self.root)
        return True

    def walk(self):
        pending = [""]
        visited = 0
        while pending:
            relative = pending.pop()
            visited += 1
            _check_directory(relative, visited)
            directory = posixpath.join(self.root, relative)
            for name, facts in self._entries(directory):
                kind = facts.get("type", "").lower()
                if kind not in ("dir", "file") or name in (".", ".."):
                    continue
                name = _name(name)
                child = posixpath.join(relative, name)
                if kind == "dir":
                    pending.append(child)
                else:
                    yield child, int(facts.get("size", 0)), _timestamp(facts.get("modify", ""))

    @contextmanager
    def open_stream(self, relative_path, start=0):
        client=FTPRemote(self.config)
        try:
            path=posixpath.join(client.root,_relative(relative_path))
            with client.client.transfercmd("RETR "+path,rest=start or None) as connection:
                with connection.makefile("rb") as stream:
                    yield stream
        finally:
            client.close()

    def read_range(self, relative_path, start, length):
        # Use a dedicated transfer connection so a partial RETR cannot leave
        # unread completion replies on the directory-listing connection.
        client = FTPRemote(self.config)
        try:
            path = posixpath.join(client.root, _relative(relative_path))
            with client.client.transfercmd("RETR " + path, rest=start or None) as connection:
                remaining = length
                blocks = []
                while remaining:
                    block = connection.recv(min(128 * 1024, remaining))
                    if not block: break
                    blocks.append(block)
                    remaining -= len(block)
                return b"".join(blocks)
        finally:
            client.close()

    def download(self, relative_path, target_binary_file):
        path = posixpath.join(self.root, _relative(relative_path))
        self.client.retrbinary("RETR " + path, target_binary_file.write, blocksize=128 * 1024)

    def close(self):
        self.client.close()


class SFTPRemote:
    def __init__(self, config, known_hosts_path=None):
        try:
            import paramiko
        except ImportError:
            raise RemoteError("SFTP support is not installed in the library image.") from None
        self.client = paramiko.SSHClient()
        self.sftp = None
        pin = str(config.get("hostKey") or "").strip().rstrip("=")
        if pin and not re.fullmatch(r"SHA256:[A-Za-z0-9+/]{43}", pin):
            raise RemoteError("SFTP hostKey must use the OpenSSH SHA256 fingerprint format.")
        known_path = Path(known_hosts_path) if known_hosts_path else None
        if not known_path and not pin:
            raise RemoteError("SFTP requires a persistent host-key file or a pinned hostKey fingerprint.")

        class TrustFirstHostKey(paramiko.MissingHostKeyPolicy):
            def missing_host_key(self, client, hostname, key):
                fingerprint = "SHA256:" + base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode().rstrip("=")
                if pin and not hmac.compare_digest(pin, fingerprint):
                    raise RemoteError("The SFTP server host key does not match the configured fingerprint.")
                if known_path:
                    with _HOST_KEYS_LOCK:
                        known_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                        hosts = paramiko.HostKeys()
                        if known_path.exists():
                            hosts.load(str(known_path))
                        existing = hosts.lookup(hostname)
                        if existing is not None:
                            if not hosts.check(hostname, key):
                                raise RemoteError("The SFTP server host key has changed.")
                            return
                        hosts.add(hostname, key.get_name(), key)
                        temporary = known_path.with_name(known_path.name + "." + os.urandom(6).hex() + ".tmp")
                        try:
                            descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                            os.close(descriptor)
                            hosts.save(str(temporary))
                            os.replace(temporary, known_path)
                        finally:
                            temporary.unlink(missing_ok=True)
                client.get_host_keys().add(hostname, key.get_name(), key)

        try:
            if known_path and known_path.exists():
                self.client.load_host_keys(str(known_path))
            self.client.set_missing_host_key_policy(TrustFirstHostKey())
            self.client.connect(
                config["host"], port=int(config.get("port") or 22),
                username=config.get("username") or None, password=config.get("password") or None,
                timeout=TIMEOUT, banner_timeout=TIMEOUT, auth_timeout=TIMEOUT,
                allow_agent=False, look_for_keys=False,
            )
            key = self.client.get_transport().get_remote_server_key()
            fingerprint = "SHA256:" + base64.b64encode(hashlib.sha256(key.asbytes()).digest()).decode().rstrip("=")
            if pin and not hmac.compare_digest(pin, fingerprint):
                raise RemoteError("The SFTP server host key does not match the configured fingerprint.")
            self.sftp = self.client.open_sftp()
            self.sftp.get_channel().settimeout(TIMEOUT)
            self.root = self.sftp.normalize(_root(config.get("path")))
            if not stat.S_ISDIR(self.sftp.lstat(self.root).st_mode):
                raise RemoteError("The SFTP music path is not a directory.")
        except Exception:
            self.close()
            raise

    def list_directories(self):
        result=[]
        for item in self.sftp.listdir_attr(self.root):
            if stat.S_ISDIR(item.st_mode):
                result.append(_name(item.filename))
                if len(result)>=2000:break
        return sorted(result,key=str.casefold)

    def test(self):
        self.sftp.listdir_attr(self.root)
        return True

    def walk(self):
        pending = [""]
        visited = 0
        while pending:
            relative = pending.pop()
            visited += 1
            _check_directory(relative, visited)
            for item in self.sftp.listdir_attr(posixpath.join(self.root, relative)):
                name = _name(item.filename)
                child = posixpath.join(relative, name)
                if stat.S_ISDIR(item.st_mode):
                    pending.append(child)
                elif stat.S_ISREG(item.st_mode):
                    yield child, int(item.st_size or 0), float(item.st_mtime or 0)

    def download(self, relative_path, target_binary_file):
        relative = _relative(relative_path)
        current = self.root
        for index, part in enumerate(relative.split("/")):
            current = posixpath.join(current, part)
            mode = self.sftp.lstat(current).st_mode
            if stat.S_ISLNK(mode) or (index < len(relative.split("/")) - 1 and not stat.S_ISDIR(mode)):
                raise RemoteError("Remote symlinks are not supported.")
        if not stat.S_ISREG(mode):
            raise RemoteError("The remote audio path is not a regular file.")
        with self.sftp.open(current, "rb") as source:
            shutil.copyfileobj(source, target_binary_file, 128 * 1024)

    def read_range(self, relative_path, start, length):
        relative = _relative(relative_path)
        current = self.root
        for index, part in enumerate(relative.split("/")):
            current = posixpath.join(current, part)
            mode = self.sftp.lstat(current).st_mode
            if stat.S_ISLNK(mode) or (index < len(relative.split("/")) - 1 and not stat.S_ISDIR(mode)):
                raise RemoteError("Remote symlinks are not supported.")
        if not stat.S_ISREG(mode):
            raise RemoteError("The remote audio path is not a regular file.")
        with self.sftp.open(current, "rb") as source:
            source.seek(start)
            return source.read(length)

    @contextmanager
    def open_stream(self, relative_path, start=0):
        relative = _relative(relative_path)
        current = self.root
        for index, part in enumerate(relative.split("/")):
            current = posixpath.join(current, part)
            mode = self.sftp.lstat(current).st_mode
            if stat.S_ISLNK(mode) or (index < len(relative.split("/")) - 1 and not stat.S_ISDIR(mode)):
                raise RemoteError("Remote symlinks are not supported.")
        if not stat.S_ISREG(mode):
            raise RemoteError("The remote audio path is not a regular file.")
        with self.sftp.open(current, "rb") as source:
            source.seek(start)
            yield source

    def close(self):
        if self.sftp is not None:
            self.sftp.close()
        self.client.close()


class SMBRemote:
    def __init__(self, config, known_hosts_path=None):
        try:
            import smbclient
        except ImportError:
            raise RemoteError("SMB support is not installed in the library image.") from None
        self.module = smbclient
        host = config["host"]
        if any(char in host for char in ("/", "\\", "\x00")):
            raise RemoteError("The SMB host is invalid.")
        path = _root(config.get("path")).strip("/")
        share = str(config.get("share") or "").strip("/\\")
        if not share:
            share, separator, path = path.partition("/")
        share = _name(share)
        self.root = "\\\\" + host + "\\" + share
        if path and path != ".":
            self.root += "\\" + _relative(path).replace("/", "\\")
        self.host = host
        self.port = int(config.get("port") or 445)
        # An isolated cache prevents different music sources on the same host
        # from accidentally reusing each other's credentials or sessions.
        self.connection_cache = {}
        self.kwargs = {"port": self.port, "connection_cache": self.connection_cache, "connection_timeout": TIMEOUT}
        try:
            smbclient.register_session(host, username=config.get("username") or None,
                password=config.get("password") or None, **self.kwargs)
        except Exception:
            self.close()
            raise

    def list_directories(self):
        result=[]
        with self.module.scandir(self.root, **self.kwargs) as entries:
            for item in entries:
                name=_name(item.name)
                info=self.module.stat(self.root+"\\"+name,follow_symlinks=False,**self.kwargs)
                if stat.S_ISDIR(info.st_mode) and not getattr(info,"st_file_attributes",0)&0x400:
                    result.append(name)
                    if len(result)>=2000:break
        return sorted(result,key=str.casefold)

    def test(self):
        self.module.listdir(self.root, **self.kwargs)
        return True

    def walk(self):
        pending = [""]
        visited = 0
        while pending:
            relative = pending.pop()
            visited += 1
            _check_directory(relative, visited)
            directory = self.root + ("\\" + relative.replace("/", "\\") if relative else "")
            with self.module.scandir(directory, **self.kwargs) as entries:
                for item in entries:
                    name = _name(item.name)
                    child = posixpath.join(relative, name)
                    # Pass the source's custom port and isolated cache explicitly;
                    # DirEntry.stat implementations may otherwise default to 445.
                    info = self.module.stat(directory + "\\" + name, follow_symlinks=False, **self.kwargs)
                    # Reject Windows junctions/reparse points as well as symlinks.
                    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
                        continue
                    if stat.S_ISDIR(info.st_mode):
                        pending.append(child)
                    elif stat.S_ISREG(info.st_mode):
                        yield child, int(info.st_size), float(info.st_mtime)

    def download(self, relative_path, target_binary_file):
        relative = _relative(relative_path)
        current = self.root
        for part in relative.split("/"):
            current += "\\" + part
            info = self.module.stat(current, follow_symlinks=False, **self.kwargs)
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
                raise RemoteError("Remote symlinks and junctions are not supported.")
        if not stat.S_ISREG(info.st_mode):
            raise RemoteError("The remote audio path is not a regular file.")
        with self.module.open_file(current, mode="rb", **self.kwargs) as source:
            shutil.copyfileobj(source, target_binary_file, 128 * 1024)

    def read_range(self, relative_path, start, length):
        relative = _relative(relative_path)
        current = self.root
        for part in relative.split("/"):
            current += "\\" + part
            info = self.module.stat(current, follow_symlinks=False, **self.kwargs)
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
                raise RemoteError("Remote symlinks and junctions are not supported.")
        if not stat.S_ISREG(info.st_mode):
            raise RemoteError("The remote audio path is not a regular file.")
        with self.module.open_file(current, mode="rb", **self.kwargs) as source:
            source.seek(start)
            return source.read(length)

    @contextmanager
    def open_stream(self, relative_path, start=0):
        relative = _relative(relative_path)
        current = self.root
        for part in relative.split("/"):
            current += "\\" + part
            info = self.module.stat(current, follow_symlinks=False, **self.kwargs)
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
                raise RemoteError("Remote symlinks and junctions are not supported.")
        if not stat.S_ISREG(info.st_mode):
            raise RemoteError("The remote audio path is not a regular file.")
        with self.module.open_file(current, mode="rb", **self.kwargs) as source:
            source.seek(start)
            yield source

    def close(self):
        self.module.reset_connection_cache(fail_on_error=False, connection_cache=self.connection_cache)


@contextmanager
def open_remote(config, known_hosts_path=None):
    """Open one source; caller owns filtering, limits and persistent state."""
    classes = {"ftp": FTPRemote, "sftp": SFTPRemote, "smb": SMBRemote}
    protocol = str(config.get("protocol", "")).lower()
    if protocol not in classes:
        raise RemoteError("Supported remote protocols are SFTP, FTP and SMB.")
    adapter = None
    try:
        adapter = classes[protocol](config, known_hosts_path=known_hosts_path)
        yield adapter
    except RemoteError:
        raise
    except ImportError:
        raise RemoteError("The requested remote protocol dependency is not installed.") from None
    except Exception as error:
        name = type(error).__name__
        if "HostKey" in name:
            message = "The SFTP server host key has changed; verify the device identity."
        elif isinstance(error, ftplib.error_perm) and str(error).startswith("530"):
            message = "FTP 登录被拒绝（530）：服务器未接受此账号和密码。请重新输入 FTP 凭据，并确认该账号允许 FTP 登录。"
        elif isinstance(error, ftplib.error_perm) and str(error).startswith("550"):
            message = "FTP 目录或文件不可访问（550）：请检查账号可见的目录路径和读取权限。"
        elif isinstance(error, ftplib.error_perm):
            message = "FTP 操作被服务器拒绝（" + (str(error)[:3] if str(error)[:3].isdigit() else "未知状态") + "），请检查服务端协议设置和账号权限。"
        elif "Authentication" in name or "Logon" in name:
            message = "远程登录被拒绝，请检查账号和密码。"
        elif isinstance(error, (TimeoutError, ConnectionError, OSError)):
            message = "Could not read the remote device; check its address, permissions and connection."
        else:
            message = "The remote device could not complete the request; check protocol, directory and account permissions."
        raise RemoteError(message) from None
    finally:
        if adapter is not None:
            try:
                adapter.close()
            except Exception:
                pass

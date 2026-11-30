"""Protocol boundary checks; FTP test uses an actual loopback server."""
import base64
from contextlib import contextmanager
import hashlib
import importlib.util
import io
from pathlib import Path
import stat
import sys
import tempfile
import threading
import types
import unittest
from unittest.mock import patch

import remote_protocols as remote


class RemoteProtocolTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec("pyftpdlib") and importlib.util.find_spec("asynchat"),
                         "Optional FTP integration test requires pyftpdlib and its async dependencies")
    def test_actual_ftp_unicode_nested_transfer_and_connection_cleanup(self):
        from pyftpdlib.authorizers import DummyAuthorizer
        from pyftpdlib.handlers import FTPHandler
        from pyftpdlib.servers import FTPServer

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            folder = root / "中文 专辑"
            folder.mkdir()
            audio = b"ID3" + bytes(range(256)) * 1100
            (folder / "歌曲.mp3").write_bytes(audio)
            authorizer = DummyAuthorizer()
            authorizer.add_user("nightwave-test", "fixture-only", str(root), perm="elr")

            class Handler(FTPHandler):
                pass

            Handler.authorizer = authorizer
            server = FTPServer(("127.0.0.1", 0), Handler)
            port = server.socket.getsockname()[1]
            thread = threading.Thread(target=server.serve_forever, kwargs={"timeout": 0.05}, daemon=True)
            thread.start()
            try:
                config = {"protocol": "ftp", "host": "127.0.0.1", "port": port,
                          "username": "nightwave-test", "password": "fixture-only", "path": "/"}
                with remote.open_remote(config) as adapter:
                    self.assertTrue(adapter.test())
                    entries = list(adapter.walk())
                    self.assertEqual(entries[0][:2], ("中文 专辑/歌曲.mp3", len(audio)))
                    result = io.BytesIO()
                    adapter.download(entries[0][0], result)
                    self.assertEqual(result.getvalue(), audio)
                    self.assertEqual(adapter.client.sock.gettimeout(), remote.TIMEOUT)
                self.assertIsNone(adapter.client.sock)
                with self.assertRaises(remote.RemoteError) as failure:
                    with remote.open_remote({**config, "password": "wrong-fixture"}):
                        pass
                self.assertNotIn("wrong-fixture", str(failure.exception))
            finally:
                server.close_all()
                thread.join(timeout=3)

    def test_ftp_authentication_and_directory_errors_are_distinct(self):
        import ftplib
        for code,label in (("530 Login incorrect.","登录被拒绝"),("550 Permission denied.","目录或文件不可访问")):
            with patch.object(remote.FTPRemote,"__init__",side_effect=ftplib.error_perm(code)):
                with self.assertRaises(remote.RemoteError) as failure:
                    with remote.open_remote({"protocol":"ftp","password":"do-not-leak"}):pass
                self.assertIn(label,str(failure.exception))
                self.assertNotIn("do-not-leak",str(failure.exception))
                self.assertNotIn("SFTP",str(failure.exception))

    def test_ftp_rejects_symlink_entries_and_unbounded_directory_tree(self):
        class FTP:
            def __init__(self, **kwargs):
                self.closed = False

            def connect(self, *args): pass
            def login(self, *args): pass
            def cwd(self, *args): pass
            def pwd(self): return "/music"
            def voidcmd(self, *args): pass
            def close(self): self.closed = True

            def mlsd(self, path, **kwargs):
                return [("cycle", {"type": "dir"}), ("link", {"type": "OS.unix=slink"})]

        with patch.object(remote.ftplib, "FTP", FTP):
            with remote.open_remote({"protocol": "ftp", "host": "unit.invalid"}) as adapter:
                with self.assertRaises(remote.RemoteError):
                    list(adapter.walk())
                for bad in ("/outside", "../outside", "a/../outside", "a\\outside", "a\nINJECT"):
                    with self.assertRaises(remote.RemoteError):
                        adapter.download(bad, io.BytesIO())
            self.assertTrue(adapter.client.closed)

    def test_sftp_first_use_persistence_pin_and_changed_key(self):
        import paramiko
        first = paramiko.RSAKey.generate(1024)
        changed = paramiko.RSAKey.generate(1024)
        selected = [first]

        class SFTP:
            def close(self): pass
            def get_channel(self): return types.SimpleNamespace(settimeout=lambda seconds: None)
            def normalize(self, path): return "/music"
            def lstat(self, path): return types.SimpleNamespace(st_mode=stat.S_IFDIR)
            def listdir_attr(self, path): return []

        class Client:
            def __init__(self):
                self.hosts = paramiko.HostKeys()

            def load_host_keys(self, path): self.hosts.load(path)
            def set_missing_host_key_policy(self, policy): self.policy = policy
            def get_host_keys(self): return self.hosts
            def get_transport(self): return types.SimpleNamespace(get_remote_server_key=lambda: selected[0])
            def open_sftp(self): return SFTP()
            def close(self): pass

            def connect(self, host, **kwargs):
                if self.hosts.lookup(host) and not self.hosts.check(host, selected[0]):
                    raise paramiko.BadHostKeyException(host, selected[0], first)
                if not self.hosts.lookup(host):
                    self.policy.missing_host_key(self, host, selected[0])

        with tempfile.TemporaryDirectory() as temporary, patch.object(paramiko, "SSHClient", Client):
            known = Path(temporary) / "known_hosts"
            config = {"protocol": "sftp", "host": "unit.invalid", "path": "/music"}
            with remote.open_remote(config, known_hosts_path=known) as adapter:
                self.assertTrue(adapter.test())
            self.assertTrue(known.exists())
            with remote.open_remote(config, known_hosts_path=known):
                pass
            selected[0] = changed
            with self.assertRaises(remote.RemoteError) as failure:
                with remote.open_remote(config, known_hosts_path=known):
                    pass
            self.assertIn("host key has changed", str(failure.exception))
            pin = "SHA256:" + base64.b64encode(hashlib.sha256(first.asbytes()).digest()).decode().rstrip("=")
            with self.assertRaises(remote.RemoteError):
                with remote.open_remote({**config, "hostKey": pin}):
                    pass

    def test_smb_port_session_isolation_transfer_and_junction_rejection(self):
        calls = []

        class SMB:
            def register_session(self, host, **kwargs): calls.append(kwargs)
            def reset_connection_cache(self, **kwargs): calls.append({"closed": True})
            def listdir(self, path, **kwargs): return ["歌曲.mp3"]

            @contextmanager
            def scandir(self, path, **kwargs):
                try:
                    yield [types.SimpleNamespace(name="歌曲.mp3"), types.SimpleNamespace(name="junction")]
                finally:
                    calls.append({"directory_closed": True})

            def stat(self, path, **kwargs):
                if kwargs["port"] != 1445:
                    raise AssertionError("Custom source port was lost")
                return types.SimpleNamespace(st_mode=stat.S_IFREG, st_size=5, st_mtime=1,
                    st_file_attributes=0x400 if path.endswith("junction") else 0)

            def open_file(self, path, **kwargs):
                if path != "\\\\unit.invalid\\Music\\专辑\\歌曲.mp3":
                    raise AssertionError("Unexpected UNC path")
                return io.BytesIO(b"audio")

        with patch.dict(sys.modules, {"smbclient": SMB()}):
            with remote.open_remote({"protocol": "smb", "host": "unit.invalid", "port": 1445,
                                     "path": "/Music/专辑"}) as adapter:
                self.assertTrue(adapter.test())
                self.assertEqual(list(adapter.walk()), [("歌曲.mp3", 5, 1.0)])
                result = io.BytesIO()
                adapter.download("歌曲.mp3", result)
                self.assertEqual(result.getvalue(), b"audio")
            self.assertIn({"directory_closed": True}, calls)
            self.assertIn({"closed": True}, calls)
            self.assertEqual(calls[0]["connection_timeout"], 20)
            self.assertIs(calls[0]["connection_cache"], adapter.connection_cache)


if __name__ == "__main__":
    unittest.main()

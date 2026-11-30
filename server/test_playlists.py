"""Exercise persistent playlists and their HTTP write boundary on synthetic music."""
import hashlib
import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest import mock

from library_server import create_server
from playlist_store import PlaylistStore, PlaylistConflict, PlaylistError
from test_library_server import make_wav


class PlaylistHTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.music = self.root / "music"
        self.music.mkdir()
        make_wav(self.music / "song.wav")
        self.original = hashlib.sha256((self.music / "song.wav").read_bytes()).hexdigest()
        self.server = create_server(self.music, "127.0.0.1", 0, cache_root=self.root / "cache")
        self.server.library.scan()
        self.identifier = self.server.library.get()["tracks"][0]["id"]
        self.port = self.server.server_port
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(3)
        self.server.library.cache.db.close()
        self.temp.cleanup()

    def request(self, method="GET", payload=None, headers=None, raw=None):
        body = json.dumps(payload).encode() if payload is not None else raw
        request_headers = {"Origin": f"http://127.0.0.1:{self.port}", "X-Nightwave-Action": "playlists", "Content-Type": "application/json"}
        request_headers.update(headers or {})
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        connection.request(method, "/api/playlists", body, request_headers)
        response = connection.getresponse()
        data = json.loads(response.read())
        status = response.status
        connection.close()
        return status, data

    def create(self, name="睡前"):
        status, data = self.request("POST", {"revision": 0, "action": "create", "name": name})
        self.assertEqual(status, 200)
        return data["createdId"], data["revision"]

    def test_create_add_reload_rename_remove_delete_without_touching_music(self):
        identifier, revision = self.create("睡前 <img src=x>")
        status, data = self.request("POST", {"revision": revision, "action": "add", "id": identifier, "trackId": self.identifier})
        self.assertEqual(status, 200)
        self.assertEqual(data["playlists"][0]["trackIds"], [self.identifier])
        reloaded = PlaylistStore(self.root / "cache")
        self.assertEqual(reloaded.snapshot(), self.server.playlists.snapshot())
        revision = data["revision"]
        for action, extra in [("rename", {"name": "通勤"}), ("remove", {"trackId": self.identifier}), ("delete", {})]:
            status, data = self.request("POST", {"revision": revision, "action": action, "id": identifier, **extra})
            self.assertEqual(status, 200)
            revision = data["revision"]
        self.assertEqual(data["playlists"], [])
        self.assertEqual(self.original, hashlib.sha256((self.music / "song.wav").read_bytes()).hexdigest())

    def test_stale_device_does_not_overwrite_newer_playlist(self):
        identifier, revision = self.create()
        status, latest = self.request("POST", {"revision": revision, "action": "rename", "id": identifier, "name": "最新名称"})
        self.assertEqual(status, 200)
        status, conflict = self.request("POST", {"revision": revision, "action": "delete", "id": identifier})
        self.assertEqual(status, 409)
        self.assertEqual(conflict["playlists"], latest["playlists"])
        self.assertEqual(self.server.playlists.snapshot()["playlists"][0]["name"], "最新名称")

    def test_requires_matching_origin_and_action(self):
        for headers in [{"Origin": "https://other.example"}, {"Origin": ""}, {"X-Nightwave-Action": "rescan"}]:
            with self.subTest(headers=headers):
                status, _ = self.request("POST", {"revision": 0, "action": "create", "name": "拒绝"}, headers)
                self.assertEqual(status, 403)
        self.assertEqual(self.server.playlists.snapshot()["revision"], 0)

    def test_rejects_oversize_malformed_and_invalid_inputs(self):
        for raw, headers, expected in [(b"", {"Content-Length": str(256 * 1024 + 1)}, 413), (b"{bad}", {}, 400), (b"{}", {"Content-Type": "text/plain"}, 415)]:
            status, _ = self.request("POST", headers=headers, raw=raw)
            self.assertEqual(status, expected)
        for name in ["", "a" * 81, "bad\nname"]:
            status, _ = self.request("POST", {"revision": 0, "action": "create", "name": name})
            self.assertEqual(status, 400)
        identifier, revision = self.create()
        for track in ["../../music/song.wav", "0" * 32]:
            status, _ = self.request("POST", {"revision": revision, "action": "add", "id": identifier, "trackId": track})
            self.assertEqual(status, 400)

    def test_failed_atomic_write_keeps_previous_snapshot_and_file(self):
        identifier, revision = self.create()
        before = self.server.playlists.snapshot()
        previous_file = (self.root / "cache/playlists.json").read_bytes()
        with mock.patch("playlist_store.os.replace", side_effect=OSError("fixture disk error")):
            with self.assertRaises(OSError):
                self.server.playlists.mutate({"revision": revision, "action": "rename", "id": identifier, "name": "失败"}, lambda _id: True)
        self.assertEqual(self.server.playlists.snapshot(), before)
        self.assertEqual((self.root / "cache/playlists.json").read_bytes(), previous_file)
        self.assertEqual(list((self.root / "cache").glob(".playlists-*.tmp")), [])

    def test_duplicate_add_and_missing_track_removal_are_safe(self):
        identifier, revision = self.create()
        for _ in range(2):
            status, data = self.request("POST", {"revision": revision, "action": "add", "id": identifier, "trackId": self.identifier})
            self.assertEqual(status, 200)
            revision = data["revision"]
        self.assertEqual(data["playlists"][0]["trackIds"], [self.identifier])
        status, data = self.request("POST", {"revision": revision, "action": "remove", "id": identifier, "trackId": "1" * 32})
        self.assertEqual(status, 200)
        self.assertEqual(data["playlists"][0]["trackIds"], [self.identifier])

    def test_bad_playlist_cache_keeps_music_available_without_overwriting_file(self):
        path = self.root / "cache/playlists.json"
        path.write_text("{unfinished", encoding="utf-8")
        another = create_server(self.music, "127.0.0.1", 0, cache_root=self.root / "cache")
        try:
            self.assertIsNone(another.playlists)
            self.assertTrue(another.playlists_error)
            self.assertEqual(len(another.library.get()["tracks"]), 1)
            self.assertEqual(path.read_text(encoding="utf-8"), "{unfinished")
        finally:
            another.server_close()
            another.library.cache.db.close()
if __name__ == "__main__":
    unittest.main()

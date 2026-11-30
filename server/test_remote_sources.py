"""Source API integration: background import, selection, ranges and secret handling."""
import contextlib
import http.client
import io
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import wave

from library_server import create_server, parse_lrc
from remote_sources import SourceManager, SourceError


def wav_bytes():
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        output.writeframes(b"\x00\x00" * 800)
    return buffer.getvalue()


class RemoteSourcesTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        local = self.root / "local"
        local.mkdir()
        self.audio = wav_bytes()
        self.extra_libraries = []
        (local / "song.wav").write_bytes(self.audio)
        self.server = create_server(local, host="127.0.0.1", port=0, cache_root=self.root / "cache")
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.origin = "http://127.0.0.1:" + str(self.server.server_port)

    def tearDown(self):
        self.server.sources.scheduler_stop.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        for library in [*self.server.sources.libraries.values(), *self.extra_libraries]:
            if library.cache:
                library.cache.db.close()
        self.temporary.cleanup()

    def request(self, path, method="GET", data=None, origin=True):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        headers = {"Content-Type": "application/json", "X-Nightwave-Action": "sources"}
        if origin:
            headers["Origin"] = self.origin
        connection.request(method, path, body=json.dumps(data) if data is not None else None, headers=headers)
        response = connection.getresponse()
        content = response.read()
        status = response.status
        connection.close()
        return status, json.loads(content)

    def create(self):
        return self.request("/api/sources", "POST", {"name": "Test NAS", "protocol": "ftp", "host": "192.0.2.1", "path": "/music", "username": "test-user", "password": "test-password"})

    def wait_sync(self, identifier):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            entry = self.server.sources.entries[identifier]
            if entry["status"] != "syncing":
                return entry
            time.sleep(.01)
        self.fail("sync did not finish")

    def test_full_import_switch_ranges_restart_and_removal(self):
        data = self.audio

        class Remote:
            def test(self): return True
            def walk(self): return iter([("song.wav", len(data), 1700000000.0), ("../outside.wav", len(data), 0)])
            def download(self, name, target): target.write(data)

        @contextlib.contextmanager
        def remote(*args, **kwargs):
            yield Remote()

        local_id = self.request("/api/library")[1]["tracks"][0]["id"]
        with patch("remote_sources.open_remote", remote):
            code, payload = self.create()
            self.assertEqual(code, 200)
            identifier = next(s["id"] for s in payload["sources"] if s["id"] != "local")
            self.assertEqual(self.wait_sync(identifier)["status"], "ready")
            self.assertEqual(self.request(f"/api/sources/{identifier}/activate", "POST", {})[0], 200)
            library = self.request(f"/api/library?source={identifier}")[1]
            self.assertEqual(len(library["tracks"]), 1)
            track = library["tracks"][0]
            self.assertNotEqual(track["id"], local_id, "sources must not collide on identical relative paths")
            self.assertEqual(self.request("/api/library?source=local")[1]["tracks"][0]["id"], local_id)
            self.assertEqual(self.request("/api/library")[1]["tracks"][0]["id"], local_id)
            self.assertEqual(self.request(f"/api/sources?source={identifier}")[1]["active"], identifier)
            self.assertEqual(self.request("/api/sources?source=local")[1]["active"], "local")
            self.assertIn("source=" + identifier, track["audioUrl"])

            connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
            connection.request("GET", track["audioUrl"], headers={"Range": "bytes=5-12"})
            response = connection.getresponse()
            self.assertEqual(response.status, 206)
            self.assertEqual(response.read(), data[5:13])
            connection.close()
            self.assertFalse((self.root / "cache" / "outside.wav").exists())
            state = self.server.sources.root / "sources.json"
            self.assertNotIn("test-password", state.read_text())
            self.assertNotIn("test-user", state.read_text())
            self.assertNotIn("test-password", json.dumps(self.request("/api/sources")[1]))
            restarted = SourceManager(self.server.library, self.root / "cache", type(self.server.library))
            self.extra_libraries.extend([self.server.sources.current_library(), restarted.current_library()])
            self.assertEqual(restarted.entries[identifier]["status"], "needs_credentials")
            self.assertEqual(len(restarted.current_library().get()["tracks"]), 1)
            self.assertEqual(restarted.credentials, {})
            self.assertEqual(self.request(f"/api/sources/{identifier}", "DELETE")[0], 200)
            self.assertEqual(self.server.sources.active, "local")
            self.assertEqual(self.request("/api/library")[1]["tracks"][0]["id"], local_id)

    def test_metadata_reader_reuses_a_contiguous_remote_stream(self):
        from remote_streaming import RangeReader
        data=bytes(range(256))*1024
        class Remote:
            opens=0
            @contextlib.contextmanager
            def open_stream(self,name,start=0):
                self.opens+=1
                stream=io.BytesIO(data);stream.seek(start)
                try:yield stream
                finally:stream.close()
        remote=Remote()
        with RangeReader(remote,"fixture.flac",len(data),budget=1024*1024) as reader:
            self.assertEqual(reader.read(4096),data[:4096])
            self.assertEqual(reader.read(128*1024),data[4096:4096+128*1024])
            self.assertEqual(remote.opens,1)

    def test_on_demand_index_and_range_without_audio_cache(self):
        data=self.audio
        class Remote:
            def test(self):return True
            def walk(self):return iter([("中文/song.wav",len(data),1)])
            def read_range(self,name,start,length):return data[start:start+length]
        @contextlib.contextmanager
        def remote(*args,**kwargs):yield Remote()
        with patch("remote_sources.open_remote",remote),patch("remote_streaming.open_remote",remote):
            code,payload=self.request("/api/sources","POST",{"name":"Direct","protocol":"ftp","host":"192.0.2.1","path":"/","username":"test","password":"test","readingMode":"on-demand"})
            self.assertEqual(code,200)
            identifier=payload["sources"][1]["id"]
            self.assertEqual(self.wait_sync(identifier)["status"],"ready")
            library=self.request(f"/api/library?source={identifier}")[1]
            self.assertEqual(library["readingMode"],"on-demand")
            self.assertEqual(len(library["tracks"]),1)
            self.assertGreater(library["tracks"][0]["duration"],0)
            # An unchanged file whose old record is only a filename placeholder
            # must be retried rather than accepted as fully parsed metadata.
            indexed=self.server.sources.libraries[identifier]
            track_id=library["tracks"][0]["id"]
            indexed.index[track_id].pop("metadataVersion",None)
            indexed.index[track_id]["public"]["duration"]=0
            self.assertEqual(self.request(f"/api/sources/{identifier}/sync","POST",{})[0],200)
            self.assertEqual(self.wait_sync(identifier)["status"],"ready")
            repaired=self.request(f"/api/library?source={identifier}")[1]
            self.assertGreater(repaired["tracks"][0]["duration"],0)
            self.assertEqual(indexed.index[track_id]["metadataVersion"],2)
            # Normal indexing reuses unchanged, fully parsed files; a full
            # reindex must reread them without changing track identities.
            indexed.index[track_id]["public"].update(title="Stale title", artist="Stale artist", album="Stale album", duration=0, lyrics=[{"time":0,"text":"Stale lyrics"}], plainLyrics="Stale plain lyrics")
            self.assertEqual(self.request(f"/api/sources/{identifier}/sync","POST",{})[0],200)
            self.assertEqual(self.wait_sync(identifier)["status"],"ready")
            self.assertEqual(indexed.index[track_id]["public"]["title"],"Stale title")
            self.assertEqual(self.request(f"/api/sources/{identifier}/reindex","POST",{})[0],200)
            self.assertEqual(self.wait_sync(identifier)["status"],"ready")
            refreshed=self.request(f"/api/library?source={identifier}")[1]["tracks"][0]
            self.assertEqual(refreshed["id"],track_id)
            self.assertEqual(refreshed["title"],"song")
            self.assertNotEqual(refreshed["artist"],"Stale artist")
            self.assertNotEqual(refreshed["album"],"Stale album")
            self.assertGreater(refreshed["duration"],0)
            self.assertEqual(refreshed["lyrics"],[])
            self.assertEqual(refreshed["plainLyrics"],"")
            self.assertGreater(self.server.sources.entries[identifier]["metadataProcessed"],0)
            self.assertFalse(list((self.server.sources.root/identifier).rglob("*.wav")))
            connection=http.client.HTTPConnection("127.0.0.1",self.server.server_port)
            connection.request("GET",library["tracks"][0]["audioUrl"],headers={"Range":"bytes=17-42"})
            response=connection.getresponse()
            self.assertEqual(response.status,206)
            self.assertEqual(response.read(),data[17:43])
            connection.close()
            self.assertEqual(self.server.sources.snapshot()["sources"][1]["cacheBytes"],0)

    def test_directory_browse_is_read_only_and_does_not_save_credentials(self):
        class Remote:
            root="/music"
            def list_directories(self):return ["中文目录","Albums"]
        @contextlib.contextmanager
        def remote(*args,**kwargs):yield Remote()
        with patch("remote_sources.open_remote",remote):
            code,payload=self.request("/api/sources/browse","POST",{"protocol":"ftp","host":"192.0.2.1","path":"/music","username":"browse-user","password":"browse-secret"})
            self.assertEqual(code,200)
            self.assertEqual(payload["directories"],["中文目录","Albums"])
            self.assertEqual(payload["path"],"/music")
            self.assertEqual(self.server.sources.entries,{})
            self.assertEqual(self.server.sources.credentials,{})
            self.assertNotIn("browse-secret",json.dumps(payload))
        self.assertEqual(self.request("/api/sources/browse","POST",{},origin=False)[0],403)

    def test_profile_http_shared_state_and_origin(self):
        identifier="a"*32
        def post(data,origin=True):
            connection=http.client.HTTPConnection("127.0.0.1",self.server.server_port,timeout=5)
            headers={"Content-Type":"application/json","X-Nightwave-Action":"profile"}
            if origin: headers["Origin"]=self.origin
            connection.request("POST","/api/profile",json.dumps(data),headers)
            response=connection.getresponse();payload=json.loads(response.read());code=response.status;connection.close();return code,payload
        mutation={"operations":[{"kind":"favorite","id":identifier,"value":True}]}
        self.assertEqual(post(mutation,False)[0],403)
        self.assertEqual(post(mutation)[0],200)
        self.assertTrue(self.request("/api/profile")[1]["favorites"][identifier]["value"])
        mutation["operations"][0]["value"]=False
        self.assertEqual(post(mutation)[0],200)
        self.assertFalse(self.request("/api/profile?source=local")[1]["favorites"][identifier]["value"])

    def test_enhanced_lrc_uses_real_word_timestamps(self):
        cues=parse_lrc("[00:01.00]<00:01.00>你<00:01.50>好".encode())
        self.assertEqual(cues[0]["text"],"你好")
        self.assertEqual(cues[0]["words"],[{"time":1.0,"text":"你"},{"time":1.5,"text":"好"}])
        self.assertNotIn("words",parse_lrc("[00:01]普通歌词".encode())[0])

    def test_remember_edit_clear_and_restart(self):
        data = self.audio
        class Remote:
            def test(self): return True
            def walk(self): return iter([("song.wav", len(data), 1)])
            def download(self, name, target): target.write(data)
        @contextlib.contextmanager
        def remote(*args, **kwargs): yield Remote()
        with patch("remote_sources.open_remote", remote):
            code, payload = self.request("/api/sources", "POST", {"name":"Remembered", "protocol":"ftp", "host":"192.0.2.1", "password":"private-secret", "username":"private-user", "rememberCredentials":True})
            self.assertEqual(code, 200)
            identifier = payload["sources"][1]["id"]
            self.assertEqual(self.wait_sync(identifier)["status"], "ready")
            self.assertGreater(self.server.sources.snapshot()["sources"][1]["cacheBytes"], 0)
            saved = (self.server.sources.root / (identifier + ".credentials")).read_bytes()
            self.assertNotIn(b"private-secret", saved)
            restored = SourceManager(self.server.library, self.root / "cache", type(self.server.library))
            self.assertEqual(restored.credentials[identifier]["password"], "private-secret")
            restored.scheduler_stop.set()
            self.assertEqual(self.request(f"/api/sources/{identifier}/edit", "POST", {"name":"Renamed", "syncInterval":15})[0], 200)
            self.assertEqual(self.request(f"/api/sources/{identifier}/clear-cache", "POST", {})[0], 400)
            self.assertEqual(self.request(f"/api/sources/{identifier}/clear-cache", "POST", {"confirm":True})[0], 200)
            self.assertEqual(self.server.sources.snapshot()["sources"][1]["cacheBytes"], 0)
            self.assertTrue((self.root / "local" / "song.wav").exists())

    def test_pause_resume_cancel_job(self):
        entered = threading.Event()
        release = threading.Event()
        data = self.audio
        class Remote:
            def test(self): return True
            def walk(self): return iter([("song.wav",len(data),1)])
            def download(self,name,target):
                entered.set()
                release.wait(5)
                target.write(data)
        @contextlib.contextmanager
        def remote(*args,**kwargs): yield Remote()
        with patch("remote_sources.open_remote",remote):
            code,payload=self.create()
            identifier=payload["sources"][1]["id"]
            self.assertTrue(entered.wait(2))
            self.assertEqual(self.request(f"/api/sources/{identifier}/pause","POST",{})[0],200)
            self.assertEqual(self.server.sources.entries[identifier]["status"],"paused")
            self.assertEqual(self.request(f"/api/sources/{identifier}/resume","POST",{})[0],200)
            self.assertEqual(self.request(f"/api/sources/{identifier}/cancel","POST",{})[0],200)
            release.set()
            deadline=time.monotonic()+3
            while identifier in self.server.sources.jobs and time.monotonic()<deadline: time.sleep(.01)
            self.assertEqual(self.server.sources.entries[identifier]["status"],"cancelled")
            self.assertFalse(list(self.server.sources.root.rglob("*.nightwave-part")))

    def test_cross_origin_and_invalid_inputs_rejected(self):
        self.assertEqual(self.request("/api/sources", "POST", {}, origin=False)[0], 403)
        self.assertEqual(self.request("/api/sources", "POST", {"protocol": "http"})[0], 400)
        self.assertEqual(self.request("/api/sources", "POST", ["bad"])[0], 400)

    def test_failures_do_not_leak_credentials(self):
        with patch("remote_sources.open_remote", side_effect=RuntimeError("test-password")):
            code, payload = self.create()
            self.assertEqual(code, 200)
            identifier = next(s["id"] for s in payload["sources"] if s["id"] != "local")
            self.assertEqual(self.wait_sync(identifier)["status"], "error")
            self.assertNotIn("test-password", json.dumps(self.server.sources.snapshot()))


if __name__ == "__main__":
    unittest.main()

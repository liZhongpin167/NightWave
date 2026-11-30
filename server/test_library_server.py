"""Run with: python -m unittest discover -s server -v."""

from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest import mock
import wave

from mutagen.flac import Picture
from mutagen._vorbis import VCommentDict
from mutagen.id3 import APIC, ID3, TALB, TIT2, TPE1, USLT
from mutagen.wave import WAVE

from library_server import (
    MAX_COVER_CACHE_BYTES, MusicLibrary, SafeMusicRoot, _tag, _tag_lyrics,
    create_server, parse_lrc, parse_range,
)


PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMZsAAAAASUVORK5CYII="
)


def make_wav(path: Path):
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(8000)
        output.writeframes(b"\0\0" * 8000)
    tagged = WAVE(path)
    tagged.add_tags()
    tagged.tags.add(TIT2(encoding=3, text="测试标题"))
    tagged.tags.add(TPE1(encoding=3, text="演示歌手"))
    tagged.tags.add(TALB(encoding=3, text="测试专辑"))
    tagged.tags.add(USLT(encoding=3, lang="eng", desc="", text="[00:00.20]标签歌词"))
    tagged.tags.add(APIC(encoding=3, mime="image/png", type=3, desc="", data=PNG))
    tagged.save()


class ParsingTests(unittest.TestCase):
    def test_ranges(self):
        self.assertEqual(parse_range(None, 10), (0, 9, False))
        self.assertEqual(parse_range("bytes=0-3", 10), (0, 3, True))
        self.assertEqual(parse_range("bytes=3-", 10), (3, 9, True))
        self.assertEqual(parse_range("bytes=-4", 10), (6, 9, True))
        self.assertEqual(parse_range("bytes=-100", 10), (0, 9, True))
        self.assertEqual(parse_range("bytes=3-100", 10), (3, 9, True))
        self.assertEqual(parse_range(None, 0), (0, -1, False))
        for invalid in ("bytes=10-", "bytes=4-3", "bytes=-0", "bytes=-", "bytes=0-1,4-5", "items=0-2"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                parse_range(invalid, 10)
        with self.assertRaises(ValueError):
            parse_range("bytes=0-", 0)

    def test_lrc_encodings_offsets_and_duplicate_cues(self):
        lrc = "\ufeff[offset:500]\n[00:01.20][00:03.200]重庆的夜\n[00:61.00]忽略无效秒数\n[ar:元数据]\n[00:00.10]起点"
        cues = parse_lrc(lrc.encode("utf-8"))
        self.assertEqual(cues, [
            {"time": 0.0, "text": "起点"},
            {"time": 0.7, "text": "重庆的夜"},
            {"time": 2.7, "text": "重庆的夜"},
        ])
        self.assertEqual(parse_lrc("[offset:-500]\n[00:00.20]中文".encode("gb18030")), [{"time": 0.7, "text": "中文"}])
        self.assertEqual(parse_lrc("只有普通歌词，不伪造时间".encode()), [])

    def test_embedded_timed_lyrics_formats(self):
        self.assertEqual(_tag_lyrics({"lyrics": ["[00:01]FLAC歌词"]})[0]["text"], "FLAC歌词")
        self.assertEqual(_tag_lyrics({"\xa9lyr": ["[00:02]MP4歌词"]})[0]["time"], 2)
        self.assertEqual(_tag_lyrics({"lyrics": ["普通歌词"]}), [])

    def test_vorbis_tags_ignore_foreign_mp4_keys(self):
        tags = VCommentDict()
        self.assertEqual(_tag(tags, "title", "文件名"), "文件名")
        self.assertEqual(_tag_lyrics(tags), [])
        tags["title"] = ["FLAC 标题"]
        tags["lyrics"] = ["[00:01.5]内嵌歌词"]
        self.assertEqual(_tag(tags, "title", "文件名"), "FLAC 标题")
        self.assertEqual(_tag_lyrics(tags), [{"time": 1.5, "text": "内嵌歌词"}])


class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.song = self.root / "子目录" / "song.wav"
        self.song.parent.mkdir()
        make_wav(self.song)
        self.library = MusicLibrary(self.root)

    def tearDown(self):
        self.temporary.cleanup()

    def test_metadata_cover_and_stable_id(self):
        initial = self.library.get()
        self.assertEqual(initial["mode"], "library")
        self.assertNotIn("warning", initial)
        self.assertEqual(len(initial["tracks"]), 1)
        track = initial["tracks"][0]
        self.assertEqual((track["title"], track["artist"], track["album"]), ("测试标题", "演示歌手", "测试专辑"))
        self.assertAlmostEqual(track["duration"], 1, places=2)
        self.assertEqual(track["lyrics"], [{"time": 0.2, "text": "标签歌词"}])
        self.assertEqual(self.library.cover(track["id"]), (PNG, "image/png"))
        os.utime(self.song, None)
        self.assertEqual(self.library.scan()["tracks"][0]["id"], track["id"])
        self.assertIsNone(self.library.track("../song.wav"))
        self.assertIsNone(self.library.cover("f" * 32))

    def test_sidecar_lyrics_overrides_tags(self):
        self.song.with_suffix(".lrc").write_bytes("[00:00.50]旁挂歌词".encode("gb18030"))
        self.assertEqual(self.library.get()["tracks"][0]["lyrics"], [{"time": 0.5, "text": "旁挂歌词"}])

    def test_unavailable_root_is_explicit_and_empty(self):
        payload = MusicLibrary(self.root / "absent").get()
        self.assertEqual(payload["tracks"], [])
        self.assertIn("warning", payload)
        self.assertNotIn(str(self.root), payload["warning"])

    def test_paths_outside_root_are_rejected(self):
        with tempfile.TemporaryDirectory() as outside:
            outside_song = Path(outside) / "outside.wav"
            make_wav(outside_song)
            with self.assertRaises(ValueError):
                self.library.root.open(outside_song)
            with self.assertRaises(ValueError):
                self.library.root.open(self.root / ".." / Path(outside).name / "outside.wav")

    def test_symlinks_are_rejected(self):
        with tempfile.TemporaryDirectory() as outside:
            outside_song = Path(outside) / "outside.wav"
            make_wav(outside_song)
            try:
                (self.root / "escape.wav").symlink_to(outside_song)
                (self.root / "escape-dir").symlink_to(outside, target_is_directory=True)
            except OSError:
                self.skipTest("Windows account does not allow creating symlinks; production Linux runs this assertion")
            payload = self.library.scan()
            self.assertEqual(len(payload["tracks"]), 1)
            with self.assertRaises((ValueError, PermissionError)):
                self.library.root.open(self.root / "escape.wav")
            with self.assertRaises((ValueError, PermissionError)):
                self.library.root.open(self.root / "escape-dir" / "outside.wav")
            # An already-indexed path becoming a symlink must also be rejected.
            self.song.unlink()
            self.song.symlink_to(outside_song)
            with self.assertRaises((ValueError, PermissionError)):
                self.library.root.open(self.song)

    def test_sidecar_cover_and_ogg_picture(self):
        tagged = WAVE(self.song)
        tagged.tags.delall("APIC")
        tagged.save()
        (self.song.parent / "Folder.JPG").write_bytes(b"\xff\xd8\xff" + b"jpeg fixture")
        identifier = self.library.get()["tracks"][0]["id"]
        self.assertEqual(self.library.cover(identifier)[1], "image/jpeg")
        picture = Picture()
        picture.data, picture.mime, picture.type = PNG, "image/png", 3
        mock_audio = mock.Mock(pictures=[], tags={"metadata_block_picture": [base64.b64encode(picture.write()).decode()]})
        with mock.patch("library_server.mutagen.File", return_value=mock_audio):
            self.assertEqual(self.library._embedded_cover(self.song), (PNG, "image/png"))

    def test_cover_lru_is_bounded(self):
        self.library.get()
        initial = next(iter(self.library._tracks.values()))
        for number in range(12):
            identifier = f"{number:032x}"
            self.library._tracks[identifier] = initial
        large_cover = (PNG + b"\0" * (6 * 1024 * 1024), "image/png")
        with mock.patch.object(self.library, "_embedded_cover", return_value=large_cover):
            for number in range(12):
                self.library.cover(f"{number:032x}")
        self.assertLessEqual(self.library._cover_cache_bytes, MAX_COVER_CACHE_BYTES)
        self.assertLess(len(self.library._covers), 12)


class HttpTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.song = self.root / "test.wav"
        make_wav(self.song)
        self.server = create_server(self.root, "127.0.0.1", 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_port
        self.track = self.server.library.get()["tracks"][0]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.temporary.cleanup()

    def request(self, method, path, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        connection.request(method, path, headers=headers or {})
        response = connection.getresponse()
        status, received_headers, data = response.status, dict(response.getheaders()), response.read()
        connection.close()
        return status, received_headers, data

    def test_get_head_and_range_contract(self):
        url = self.track["audioUrl"]
        raw = self.song.read_bytes()
        status, headers, data = self.request("GET", url)
        self.assertEqual((status, data), (200, raw))
        self.assertEqual(headers["Accept-Ranges"], "bytes")
        status, headers, data = self.request("HEAD", url)
        self.assertEqual((status, data, int(headers["Content-Length"])), (200, b"", len(raw)))
        status, headers, data = self.request("GET", url, {"Range": "bytes=37-92"})
        self.assertEqual((status, data), (206, raw[37:93]))
        self.assertEqual(headers["Content-Range"], f"bytes 37-92/{len(raw)}")
        self.assertEqual(self.request("GET", url, {"Range": "bytes=-11"})[2], raw[-11:])
        status, headers, data = self.request("HEAD", url, {"Range": "bytes=0-9"})
        self.assertEqual((status, data, headers["Content-Length"]), (206, b"", "10"))
        status, headers, _ = self.request("GET", url, {"Range": f"bytes={len(raw)}-"})
        self.assertEqual(status, 416)
        self.assertEqual(headers["Content-Range"], f"bytes */{len(raw)}")
        self.assertEqual(self.request("GET", url, {"Range": "bytes=0-1,3-5"})[0], 416)

    def test_unknown_id_and_path_are_json_404(self):
        for path in ("/api/audio/" + "f" * 32, "/api/audio/../test.wav", "/api/audio/%2e%2e%2ftest.wav", "/api/cover/invalid", "/missing"):
            with self.subTest(path=path):
                status, headers, data = self.request("GET", path)
                self.assertEqual(status, 404)
                self.assertTrue(headers["Content-Type"].startswith("application/json"))
                self.assertNotIn("Access-Control-Allow-Origin", headers)
                self.assertIn("error", json.loads(data))

    def test_removed_online_enrichment_endpoints(self):
        self.assertEqual(self.request("GET", "/api/scrape-status")[0], 404)
        for path, action in (("/api/scrape", "scrape"), ("/api/scrape-cancel", "scrape-cancel")):
            headers = {"Origin": f"http://127.0.0.1:{self.port}", "X-Nightwave-Action": action}
            self.assertEqual(self.request("POST", path, headers)[0], 404)
        self.assertFalse(hasattr(self.server, "scraper"))

    def test_rescan_origin_and_explicit_action(self):
        correct = {"Origin": f"http://127.0.0.1:{self.port}", "X-Nightwave-Action": "rescan"}
        for invalid in ({}, {"Origin": correct["Origin"]}, {**correct, "Origin": "http://evil.example"}, {**correct, "Origin": "null"}):
            self.assertEqual(self.request("POST", "/api/rescan", invalid)[0], 403)
        self.assertEqual(self.request("GET", "/api/rescan")[0], 405)
        status, _, data = self.request("POST", "/api/rescan", correct)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["mode"], "library")
        forwarded = {"Host": "music.example:8443", "Origin": "https://music.example:8443", "X-Forwarded-Proto": "https", "X-Nightwave-Action": "rescan"}
        self.assertEqual(self.request("POST", "/api/rescan", forwarded)[0], 200)

    def test_health_does_not_wait_for_scan(self):
        entered = threading.Event()
        release = threading.Event()
        original = self.server.library._metadata

        def slow_metadata(path):
            entered.set()
            release.wait(2)
            return original(path)

        headers = {"Origin": f"http://127.0.0.1:{self.port}", "X-Nightwave-Action": "rescan"}
        with mock.patch.object(self.server.library, "_metadata", side_effect=slow_metadata):
            with ThreadPoolExecutor(max_workers=1) as executor:
                scan = executor.submit(self.request, "POST", "/api/rescan", headers)
                self.assertTrue(entered.wait(1))
                try:
                    before = time.monotonic()
                    status, _, data = self.request("GET", "/api/health")
                    self.assertLess(time.monotonic() - before, 0.5)
                    self.assertEqual((status, json.loads(data)), (200, {"status": "ok"}))
                finally:
                    release.set()
                self.assertEqual(scan.result()[0], 200)


if __name__ == "__main__":
    unittest.main()

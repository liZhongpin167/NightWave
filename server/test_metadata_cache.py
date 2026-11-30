"""Existing local enrichment remains readable after removing online providers."""
import tempfile
import threading
import unittest
from pathlib import Path
from metadata_cache import EnrichmentStore

class CacheCompatibilityTest(unittest.TestCase):
    def test_existing_metadata_survives_reopen_and_changed_file_is_ignored(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            music = base / "music"
            music.mkdir()
            cache = EnrichmentStore(base / "cache", music)
            identifier = "a" * 32
            cache.put(identifier, "original", {"changes": {"title": "Saved title"}}, threading.Event())
            cache.db.close()
            reopened = EnrichmentStore(base / "cache", music)
            self.assertEqual(reopened.get(identifier, "original")["changes"]["title"], "Saved title")
            self.assertIsNone(reopened.get(identifier, "changed"))
            reopened.db.close()

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from profile_store import ProfileStore
from playlist_store import PlaylistError

class ProfileTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.store=ProfileStore(self.temp.name)
    def tearDown(self): self.temp.cleanup()
    def post(self,*operations,**options): return self.store.mutate({"operations":list(operations),**options})
    def test_devices_merge_independent_fields_and_restart(self):
        a,b="a"*32,"b"*32
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures=[pool.submit(self.post,{"kind":"favorite","id":a,"value":True}),pool.submit(self.post,{"kind":"favorite","id":b,"value":True})]
            for future in futures: future.result()
        self.assertTrue(self.store.snapshot()["favorites"][a]["value"])
        self.assertTrue(self.store.snapshot()["favorites"][b]["value"])
        self.post({"kind":"position","id":a,"value":93.5},{"kind":"recent","id":a},{"kind":"recent","id":b})
        restored=ProfileStore(self.temp.name).snapshot()
        self.assertEqual(restored["positions"][a]["time"],93.5)
        self.assertGreater(restored["recent"][b],restored["recent"][a])
    def test_old_browser_migration_cannot_revive_removed_favorite(self):
        identifier="a"*32
        self.post({"kind":"favorite","id":identifier,"value":False})
        self.post({"kind":"favorite","id":identifier,"value":True},migration=True)
        self.assertFalse(self.store.snapshot()["favorites"][identifier]["value"])
    def test_invalid_batch_is_atomic(self):
        before=self.store.snapshot()
        with self.assertRaises(PlaylistError):
            self.post({"kind":"favorite","id":"a"*32,"value":True},{"kind":"position","id":"b"*32,"value":float('nan')})
        self.assertEqual(before,self.store.snapshot())

    def test_listening_retry_and_restart(self):
        identifier="a"*32
        event={"kind":"listen","id":identifier,"eventId":"b"*32}
        self.post(event)
        self.post(event)
        self.assertEqual(self.store.snapshot()["listening"][identifier]["count"],1)
        self.post({**event,"eventId":"c"*32})
        self.assertEqual(ProfileStore(self.temp.name).snapshot()["listening"][identifier]["count"],2)

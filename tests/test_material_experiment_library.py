# kaminos-test: python
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from server import material_experiment_library as library

SHA = "e" * 40
ORIGIN = "http://127.0.0.1:8634"
ASSET = "/api/read?root=scenes&path=material-specimens%2Fgrist.model"
ENTRY = {"id": "grist", "title": "Grist", "snapshots": [
    {"revision": SHA, "experiment": "neumip", "inputs": {"view": {"fov": 35}}, "assets": [ASSET]},
    {"revision": SHA, "experiment": "neumip", "inputs": {"view": {"fov": 42}}, "assets": [ASSET]},
]}


class MaterialLibraryTest(unittest.TestCase):
    def setUp(self):
        self.entry, = library.catalogue({"entries": [ENTRY]})
        self.seen = []

    def open(self, key=None, *, served=SHA, dirty=False, experiment="neumip", available=True):
        def request(url, *, asset=False):
            self.seen.append(url)
            if url.startswith(library.HUB):
                return {"sha": SHA, "running": True, "url": ORIGIN + "/"}
            if asset:
                if not available:
                    raise OSError("HTTP 404")
                return
            return {"source": {"commit": served, "dirty": dirty}, "experiments": [{"id": experiment}]}
        return library.open_snapshot([self.entry], "grist", key, request=request)

    def test_each_setup_has_its_own_author_hint_and_response_without_rekeying(self):
        first, last = ENTRY["snapshots"]
        described = dict(last, label="Deeper peel · 0.95", response="Learned", tip="Orbit the dark ridge.")
        item, = library.catalogue({"entries": [dict(ENTRY, snapshots=[first, described])]})
        older, current = library.public_catalogue([item])[0]["snapshots"]
        self.assertIsNone(older.get("response"))
        self.assertEqual(current.get("response"), "Learned")
        self.assertEqual(current.get("label"), "Deeper peel · 0.95")
        self.assertEqual(current.get("tip"), described["tip"])
        self.assertEqual(current["key"], self.entry["snapshots"][-1]["key"])
        self.assertNotIn("inputs", current)
        self.assertNotIn("assets", current)
        with self.assertRaisesRegex(library.LibraryError, "response"):
            library.catalogue({"entries": [dict(ENTRY, snapshots=[dict(last, response=7)])]})

    def test_duplicate_snapshots_cannot_pick_the_wrong_description(self):
        first = ENTRY["snapshots"][0]
        with self.assertRaisesRegex(library.LibraryError, "uplicate"):
            library.catalogue({"entries": [dict(ENTRY, snapshots=[first, dict(first, tip="Another ridge")])]})

    def test_malformed_runtime_never_reaches_the_workbench(self):
        for url in [7, None, {}, []]:
            with self.subTest(url=url), self.assertRaises(library.LibraryError):
                self.open_with_runtime(url)

    def open_with_runtime(self, url):
        def request(target):
            self.assertTrue(target.startswith(library.HUB))
            return {"url": url, "running": True, "sha": SHA}
        return library.open_snapshot([self.entry], "grist", request=request)

    def test_current_and_saved_view_have_distinct_keys_on_same_revision(self):
        original, current = self.entry["snapshots"]
        self.assertNotEqual(original["key"], current["key"])
        self.assertIn("%3A42", self.open()["url"])
        reopened = self.open(original["key"])
        self.assertIn("%3A35", reopened["url"])
        self.assertIn("experiment=neumip", reopened["url"])
        self.assertEqual(reopened["revision"], SHA)
        self.assertIn(ORIGIN + ASSET, self.seen)

    def test_wrong_or_dirty_revision_cannot_open(self):
        for settings in ({"served": "f" * 40}, {"dirty": True}):
            with self.assertRaisesRegex(library.LibraryError, "revision"):
                self.open(**settings)
        self.assertNotIn(ORIGIN + ASSET, self.seen)

    def test_missing_experiment_or_asset_is_visible(self):
        with self.assertRaisesRegex(library.LibraryError, "neumip"):
            self.open(experiment="other")
        with self.assertRaisesRegex(library.LibraryError, "grist.model"):
            self.open(available=False)

    def test_unknown_saved_key_cannot_turn_into_current(self):
        with self.assertRaisesRegex(library.LibraryError, "snapshot"):
            self.open("unknown")
        self.assertEqual(self.seen, [])

    def test_missing_operator_catalogue_can_be_empty(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(library.read_catalogue(Path(directory) / "missing.json"), [])


if __name__ == "__main__":
    unittest.main()

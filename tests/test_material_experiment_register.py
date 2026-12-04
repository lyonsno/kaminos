import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from material_experiment_library import read_catalogue
from register_material_experiment import register


class RegisterMaterialTest(unittest.TestCase):
    def test_one_registration_installs_raw_assets_and_catalogue_without_duplicating_history(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            model = root / "fit.model"
            model.write_bytes(b"real fit bytes")
            library = root / "library.json"
            definition = {"id": "grist", "title": "Grist", "snapshot": {
                "revision": "a" * 40, "experiment": "neumip", "inputs": {
                    "gain": 1, "catalogURL": {"$asset": "catalog"},
                },
            }, "files": {"fit": model.name}, "documents": {"catalog": {
                "url": {"$asset": "fit"}, "sha256": {"$sha256": "fit"},
            }}}
            first = register(definition, root, library, root / "scenes")
            self.assertEqual(register(definition, root, library, root / "scenes"), first)
            entry, = read_catalogue(library)
            snapshot, = entry["snapshots"]
            self.assertEqual(snapshot["key"], first)
            url = snapshot["inputs"]["catalogURL"]
            logical = parse_qs(urlsplit(url).query).get("path")[0]
            data = json.loads((root / "scenes" / logical).read_text())
            self.assertEqual(data["sha256"], hashlib.sha256(model.read_bytes()).hexdigest())
            self.assertIn(data["url"], snapshot["assets"])
            definition["snapshot"]["revision"] = "b" * 40
            next_key = register(definition, root, library, root / "scenes")
            self.assertNotEqual(first, next_key)
            self.assertEqual([s["key"] for s in read_catalogue(library)[0]["snapshots"]], [first, next_key])

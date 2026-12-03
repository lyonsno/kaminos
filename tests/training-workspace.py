# kaminos-test: python
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import training_workspace as workspace


class WorkspaceTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.run = self.ref("manifest", {"updates": 12, "fixtures": [{}, {}], "optimizer": {"name": "adamw"}})
        self.run["runIdentity"] = "c" * 64
        self.source = {"commit": "a" * 40}
        self.state = {"schema": "kaminos.q4-training-state.v1", "runIdentity": self.run["runIdentity"],
                      "cursor": 0, "epoch": 1, "update": 2, "lastLoss": .006}
        self.checkpoint = self.ref("checkpoint", {"schema": "kaminos.training-checkpoint.v1",
            "source": self.source, "state": self.state, "route": {"backend": "webgpu", "vendor": "apple"}})
        self.report = {"schema": "kaminos.training-report.v1", "status": "checkpointed",
            "checkpoint": dict(self.checkpoint, update=2), "manifest": self.run, "source": self.source,
            "backend": {"effective": "webgpu", "vendor": "apple", "projection": "reference"},
            "progress": dict(self.state, total=12)}

    def ref(self, name, value):
        path = self.root / name
        raw = json.dumps(value).encode()
        path.write_bytes(raw)
        return {"path": str(path), "sha256": hashlib.sha256(raw).hexdigest()}

    def test_report_and_bytes_must_agree(self):
        self.assertEqual(workspace.inspect_report(self.report)["update"], 2)
        Path(self.checkpoint["path"]).write_text("{}")
        with self.assertRaisesRegex(ValueError, "checkpoint.*digest"):
            workspace.inspect_report(self.report)

    def test_rejects_mismatched_cursor(self):
        self.report["progress"]["cursor"] = 1
        with self.assertRaisesRegex(ValueError, "cursor"):
            workspace.inspect_report(self.report)

    def test_rejects_false_completion(self):
        self.report["status"] = "completed"
        with self.assertRaisesRegex(ValueError, "completion"):
            workspace.inspect_report(self.report)


if __name__ == "__main__":
    unittest.main()

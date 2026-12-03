# kaminos-test: python
import hashlib
import json
from pathlib import Path
import sys
from unittest.mock import patch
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

    def test_submission_is_cooperative_and_idempotent(self):
        browser = self.root / "browser-report"
        workspace.write(browser, self.report)
        profile = self.root / "profile"
        workspace.write(profile, {"report": str(browser), "outputRoot": str(self.root / "runs"),
            "trainerRoot": str(self.root), "greenroomPython": sys.executable, "chrome": "/testing/chrome"})
        queue = self.root / "queue"
        config = lambda: {"greenroomBin": "gpu-greenroom", "queueDir": str(queue)}

        def submit(argv, **kwargs):
            self.assertIn("--cooperative-checkpoint", argv)
            self.assertEqual(argv[argv.index("--resume") + 1], self.checkpoint["path"])
            self.assertEqual(argv[argv.index("--manifest") + 1], self.run["path"])
            (queue / "pending" / "abc").mkdir(parents=True)
            return workspace.subprocess.CompletedProcess(argv, 0, '{"job_id":"abc"}', "")

        with patch.dict(workspace.os.environ, {"KAMINOS_TRAIN_PROFILE": str(profile)}), \
             patch.object(workspace, "validate_runtime"), patch.object(workspace.subprocess, "run", side_effect=submit) as runner:
            with self.assertRaisesRegex(ValueError, "changed"):
                workspace.checkpoint_workspace(config, "d" * 64)
            runner.assert_not_called()
            first = workspace.checkpoint_workspace(config, self.checkpoint["sha256"])
            second = workspace.checkpoint_workspace(config, self.checkpoint["sha256"])
            self.assertEqual(first["run"]["jobId"], second["run"]["jobId"])
            self.assertEqual(second["run"]["status"], "pending")
            runner.assert_called_once()

    def queue_fixture(self):
        queue = self.root / "queue"
        directory = self.root / self.checkpoint["sha256"]
        directory.mkdir()
        job = "a123"
        terminal = queue / "done" / job
        terminal.mkdir(parents=True)
        workspace.write(directory / "submission.json", {"jobId": job, "status": "queued", "queueDir": str(queue)})
        workspace.write(terminal / "receipt.json", {
            "job_id": job, "status": "done", "exit_code": 0, "output_dir": str(directory)})
        return directory

    def test_missing_training_result_never_completes(self):
        directory = self.queue_fixture()
        self.assertEqual(workspace.run_status(directory)["status"], "failed")

    def test_completed_from_another_checkpoint_never_completes(self):
        directory = self.queue_fixture()
        state = dict(self.state, update=12)
        new = self.ref("last", {"schema": "kaminos.training-checkpoint.v1", "source": self.source,
            "state": state, "route": {"backend": "webgpu", "vendor": "apple"}})
        ck = dict(new, update=12)
        browser = dict(self.report, status="completed", checkpoint=ck, progress=dict(state, total=12),
                       resumedFrom=dict(self.checkpoint, sha256="0" * 64))
        browser_file = directory / "training-report-browser.json"
        workspace.write(browser_file, browser)
        workspace.write(directory / "training-report.json", {"phase": "finished", "status": "completed",
            "checkpoint": ck, "memory_released": True, "browser_report": str(browser_file)})
        with self.assertRaisesRegex(ValueError, "resume source"):
            workspace.run_status(directory)
        browser["resumedFrom"] = self.checkpoint
        workspace.write(browser_file, browser)
        self.assertEqual(workspace.run_status(directory)["checkpoint"]["update"], 12)


if __name__ == "__main__":
    unittest.main()

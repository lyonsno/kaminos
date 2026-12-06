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
        a, b = [0] * 64, [0]
        example = {"base": {"packed": [0] * 8, "scales": [1], "biases": [0]},
                   "dims": {"columns": 64, "groupSize": 64, "alpha": 1, "rows": 1, "rank": 1, "tokens": 1},
                   "params": {"input": a, "a": a, "b": b}, "target": [1]}
        manifest = {"updates": 12, "seed": 17, "schema": "kaminos.q4-training.v1", "backend": "webgpu",
                    "fixtures": [example, example], "optimizer": {"name": "adamw", "learningRate": 0.01,
                    "weightDecay": 0, "beta1": 0.9, "beta2": 0.99, "epsilon": 0.001}}
        self.run = self.ref("manifest", manifest)
        canonical = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()
        self.run["runIdentity"] = hashlib.sha256(canonical).hexdigest()
        self.source = {"commit": "a" * 40}
        self.state = {"schema": "kaminos.q4-training-state.v1", "runIdentity": self.run["runIdentity"],
                      "cursor": 0, "epoch": 1, "update": 2, "lastLoss": .006, "order": [0, 1], "rng": 17,
                      **{key: {"a": a, "b": b} for key in ("params", "m", "v")}}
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

        self.submission_fails = False

        def submit(argv, **kwargs):
            self.assertIn("--cooperative-checkpoint", argv)
            self.assertEqual(argv[argv.index("--resume") + 1], self.checkpoint["path"])
            self.assertEqual(argv[argv.index("--manifest") + 1], self.run["path"])
            if self.submission_fails:
                raise PermissionError("Greenroom executable rejected")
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

            self.submission_fails = True
            workspace.write(profile, dict(workspace.read(profile), outputRoot=str(self.root / "retry")))
            failed = workspace.checkpoint_workspace(config, self.checkpoint["sha256"])
            self.assertEqual(failed["run"]["status"], "failed")
            self.assertIn("executable rejected", failed["run"]["error"])

    def test_library_discovery_and_new_training_without_a_registered_report(self):
        digest = self.checkpoint["sha256"]
        lib = self.root / "library"
        folder = lib / "checkpoints" / digest
        folder.mkdir(parents=True)
        for key in ("manifest", "checkpoint"):
            item = self.report[key]
            destination = folder / (key + ".json")
            destination.write_bytes(Path(item["path"]).read_bytes())
            item["path"] = str(destination)
        workspace.write(folder / "report.json", self.report)
        profile = {"trainerRoot": str(self.root), "greenroomPython": sys.executable, "chrome": "/testing/chrome"}
        config = {"greenroomBin": "greenroom", "queueDir": str(self.root / "queue")}
        with patch.dict(workspace.os.environ, {"KAMINOS_TRAIN_LIBRARY": str(lib)}, clear=False), \
             patch.object(workspace, "library_runtime", return_value=(config,profile)), \
             patch.object(workspace.subprocess, "run", return_value=workspace.subprocess.CompletedProcess([],0,'{"job_id":"abc"}','')) as submit:
            self.assertEqual(workspace.library_index()["entries"][0]["digest"],digest)
            self.assertEqual(workspace.library_selection(digest,lambda:config)["checkpoint"]["update"],2)
            result = workspace.start_library_run(digest, "train", "a"*32, lambda:config)
            self.assertEqual(result["run"]["jobId"], "abc")
            argv=submit.call_args.args[0]
            self.assertNotIn("--resume",argv)
            self.assertIn("KAMINOS_TRAIN_LIBRARY="+str(lib.resolve()),argv)
            self.assertEqual(argv[argv.index("--manifest")+1],str(folder/"manifest.json"))
            with self.assertRaisesRegex(ValueError,"Invalid training attempt"):
                workspace.start_library_run(digest,"train","../elsewhere",lambda:config)

    def test_saved_chat_adapter_list_uses_manifest_digest(self):
        lib=self.root / "library"
        raw=json.dumps({"schema":"kaminos.qwen35-lora.v1", "name":"Pilot", "baseManifestSha256":"b"*64,
                        "projections":{"layer":{}}, "maxRank":3}).encode()
        digest=hashlib.sha256(raw).hexdigest()
        folder=lib/"adapters"/digest
        folder.mkdir(parents=True)
        (folder/"adapter.json").write_bytes(raw)
        with patch.dict(workspace.os.environ, {"KAMINOS_TRAIN_LIBRARY":str(lib)}):
            self.assertEqual(workspace.library_index()["adapters"], [])
            (folder/"factors.bin").write_bytes(b"saved")
            self.assertEqual(workspace.library_index()["adapters"][0]["digest"], digest)
            (folder/"adapter.json").write_bytes(raw+b" ")
            self.assertEqual(workspace.library_index()["adapters"], [])

    def test_first_run_uses_bundled_recipe_in_empty_library(self):
        lib = self.root / "empty"
        with patch.dict(workspace.os.environ, {"KAMINOS_TRAIN_LIBRARY": str(lib)}), \
             patch.object(workspace, "library_runtime", return_value=({}, {})), \
             patch.object(workspace, "submit_training", return_value={"selected": "example", "jobId": "abc"}) as submit:
            result = workspace.start_library_run("example", "train", "b"*32, lambda: {})
            self.assertEqual(result["run"]["jobId"], "abc")
            recipe = workspace.read(submit.call_args.args[2]["manifest"]["path"])
            self.assertTrue(recipe["fixtures"])
            self.assertEqual(recipe["backend"], "webgpu")
            self.assertIsNone(submit.call_args.args[4])
            with self.assertRaises(ValueError):
                workspace.start_library_run("example", "resume", "b"*32, lambda: {})

    def test_malformed_persisted_record_returns_json(self):
        from email.message import Message
        import serve
        from unittest.mock import Mock
        handler = Mock()
        handler.headers = Message()
        handler.headers["Host"] = "localhost:8090"
        handler.client_address = ("127.0.0.1", 1337)
        invalid = self.root / "profile"
        invalid.write_text("[]")
        with patch.dict(workspace.os.environ, {"KAMINOS_TRAIN_PROFILE": str(invalid)}):
            serve.KaminosHandler.handle_training_workspace(handler)
        payload, status = handler.send_json.call_args.args
        self.assertEqual(status, 409)
        self.assertIn("object", payload["error"])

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

    def test_registered_handoff_must_resume_selected_input(self):
        directory = self.queue_fixture()
        browser = directory / "training-report-browser.json"
        workspace.write(browser, dict(self.report, resumedFrom={"sha256": "f" * 64}))
        workspace.write(directory / "training-report.json", {"phase": "continuation-registered",
            "status": "checkpointed", "memory_released": True, "browser_report": str(browser), "next_job_id": "a234"})
        with self.assertRaisesRegex(ValueError, "Continuation resume source"):
            workspace.run_status(directory)

    def test_reconcile_interrupted_submission_with_queue_request(self):
        directory = self.queue_fixture()
        queue = self.root / "queue"
        state = {"status": "submitting", "queueDir": str(queue), "argv": ["trainer", "--resume", "saved"]}
        workspace.write(directory / "submission.json", state)
        self.assertEqual(workspace.run_status(directory)["status"], "unverified")
        job = "a123"
        workspace.write(queue / "done" / job / "request.json", {"job_id": job, "output_dir": str(directory),
            "command_argv": state["argv"], "agent_id": "kaminos-train-tab", "route_identity": "kaminos/q4-training-resume"})
        self.assertEqual(workspace.run_status(directory)["jobId"], job)
        self.assertEqual(workspace.read(directory / "submission.json")["jobId"], job)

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

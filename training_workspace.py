"""Local checkpoint inspection and Greenroom handoff for the Train tab."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid

TRAINER = Path("webgpu-inference-kit/experiments/jax-gated-delta")


def read(path):
    value = json.loads(Path(path).read_bytes())
    if not isinstance(value, dict):
        raise ValueError(f"Expected a JSON object in {Path(path).name}")
    return value


def write(path, value):
    tmp = path.with_suffix("." + uuid.uuid4().hex)
    tmp.write_text(json.dumps(value))
    tmp.replace(path)


def checked_json(ref, label):
    raw = Path(ref["path"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != ref["sha256"]:
        raise ValueError(f"{label} digest changed")
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError(f"Expected {label} JSON object")
    return value


def inspect_report(report):
    if report["schema"] != "kaminos.training-report.v1" or report["status"] not in {"completed", "checkpointed"}:
        raise ValueError("Select a completed or checkpointed browser training report")
    ck = report["checkpoint"]
    envelope = checked_json(ck, "checkpoint")
    run = checked_json(report["manifest"], "manifest")
    state, progress, backend = envelope["state"], report["progress"], report["backend"]
    if (envelope["schema"] != "kaminos.training-checkpoint.v1" or state["schema"] != "kaminos.q4-training-state.v1"
            or envelope["source"] != report["source"] or state["runIdentity"] != report["manifest"]["runIdentity"]
            or backend["effective"] != "webgpu"
            or envelope["route"] != {"backend": "webgpu", "vendor": backend["vendor"]}
            or backend["projection"] != run.get("projection", "reference")):
        raise ValueError("Checkpoint training identity differs from the report or manifest")
    for key in ("update", "cursor", "epoch", "lastLoss"):
        if state[key] != progress[key]:
            raise ValueError(f"Checkpoint {key} differs from the report")
    update, total = state["update"], run["updates"]
    if (type(update) is not int or type(total) is not int or not 0 <= update <= total or total <= 0
            or update != ck["update"] or total != progress["total"]
            or (update == total) != (report["status"] == "completed")):
        raise ValueError("Checkpoint completion or update count differs from the manifest")
    return {"status": report["status"], "digest": ck["sha256"], "update": update, "total": total,
            "epoch": state["epoch"], "cursor": state["cursor"], "loss": state["lastLoss"],
            "examples": len(run["fixtures"]), "optimizer": run["optimizer"]["name"], "backend": backend["effective"],
            "vendor": backend["vendor"], "projection": backend["projection"], "commit": report["source"]["commit"],
            "file": str(Path(ck["path"]).resolve())}


def validate_runtime(profile, report):
    root = Path(profile["trainerRoot"]).resolve(strict=True)
    base = root / TRAINER
    chrome = Path(profile["chrome"]).resolve(strict=True)
    if "/Google Chrome.app/" in str(chrome) or not os.access(chrome, os.X_OK):
        raise ValueError("Configure a separate Chrome for Testing executable")
    for exe in (profile["greenroomPython"], profile.get("node", "node")):
        if not shutil.which(exe):
            raise ValueError("Missing executable: " + exe)
    if not (base / "node_modules/puppeteer-core/package.json").is_file():
        raise ValueError("Install the trainer dependencies with npm ci in " + str(base))

    # Pinned historical runners predate --validate-resume. Their browser-launch
    # boundary is reached only after validating the complete resume envelope.
    with tempfile.TemporaryDirectory(prefix="kaminos-resume-check-") as scratch:
        out = Path(scratch) / "report.json"
        absent = Path(scratch) / "no-browser"
        argv = [profile.get("node", "node"), str(base / "training-runner.mjs"), "--manifest", report["manifest"]["path"],
                "--resume", report["checkpoint"]["path"], "--expected-vendor", report["backend"]["vendor"],
                "--out", str(out), "--chrome", str(absent)]
        if profile.get("jaxModule"):
            argv.extend(["--jax-module", profile["jaxModule"]])

        def probe(extra):
            result = subprocess.run(argv + extra, capture_output=True, text=True)
            if not out.exists():
                raise ValueError("Trainer preflight failed: " + result.stderr.strip())
            return read(out), result.returncode

        proof, code = probe(["--validate-resume"])
        message = proof.get("error", {}).get("message", "")
        valid = code == 0 and proof.get("phase") == "resume-validated" and proof.get("status") == "validated"
        if code == 1 and proof.get("phase") == "arguments" and "Unknown option '--validate-resume'" in message:
            out.unlink()
            proof, code = probe([])
            message = proof.get("error", {}).get("message", "")
            valid = (code == 1 and proof.get("phase") == "browser-launch" and "ENOENT" in message
                     and str(absent) in message and "browserPid" not in proof)
        selected = report["checkpoint"]
        if (not valid or proof.get("resumedFrom", {}).get("sha256") != selected["sha256"]
                or proof.get("resumedFrom", {}).get("update") != selected["update"]
                or proof.get("manifest") != report["manifest"] or proof.get("source") != report["source"]):
            raise ValueError("Trainer rejected checkpoint: " + (message or "preflight identity mismatch"))


def reconcile_submission(directory, state):
    queue = Path(state["queueDir"])
    for bucket in ("pending", "deferred", "running", "done", "failed", "cancelled"):
        for request_path in (queue / bucket).glob("*/request.json"):
            try:
                request = read(request_path)
            except FileNotFoundError:
                continue  # Greenroom moved the job between buckets during inspection.
            if (request.get("output_dir") == str(directory) and request.get("agent_id") == "kaminos-train-tab"
                    and request.get("route_identity") == "kaminos/q4-training-resume"
                    and request.get("command_argv") == state.get("argv")
                    and request.get("job_id") == request_path.parent.name):
                return dict(state, status="queued", jobId=request["job_id"])
    return dict(state, status="unverified", error="Queue admission is unconfirmed. Check the Greenroom queue before retrying.")


def run_status(directory, *, locked=False):
    record = directory / "submission.json"
    if not record.exists():
        return None
    result = read(record)
    if not result.get("jobId"):
        if result["status"] not in {"submitting", "unverified"}:
            return result
        if locked:
            result = reconcile_submission(directory, result)
            write(record, result)
        else:
            with (directory / "submit.lock").open("a+") as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    return {"status": "submitting"}
                result = read(record)
                if not result.get("jobId") and result["status"] in {"submitting", "unverified"}:
                    result = reconcile_submission(directory, result)
                    write(record, result)
        if not result.get("jobId"):
            return result
    job = result["jobId"]
    report = directory / "training-report.json"
    queue = Path(result["queueDir"])
    expected_digest = directory.name
    seen = set()
    while job not in seen:
        seen.add(job)
        result["jobId"] = job
        current = read(report) if report.is_file() else {}
        result.update(phase=current.get("phase"), progress=current.get("progress"))
        if current.get("next_job_id"):
            next_job = current["next_job_id"]
            prior = read(current["browser_report"])
            if prior.get("resumedFrom", {}).get("sha256") != expected_digest:
                raise ValueError("Continuation resume source differs from the selected checkpoint")
            boundary = inspect_report(prior)
            if boundary["status"] != "checkpointed" or not current.get("memory_released"):
                raise ValueError("Continuation has no released checkpoint")
            expected_digest = boundary["digest"]
            registered = read(directory / (next_job + ".json"))
            if registered["job_id"] != next_job or Path(registered["queue_dir"]).resolve() != queue.resolve():
                raise ValueError("Continuation identity differs from its registration")
            job, report = next_job, Path(registered["report"])
            continue
        for bucket in ("running", "pending", "deferred", "failed", "cancelled", "done"):
            if (queue / bucket / job).is_dir():
                break
        else:
            result.update(status="unverified", error="Greenroom has no record for this job")
            return result
        result["status"] = bucket
        if bucket in {"failed", "cancelled", "done"}:
            terminal = queue / bucket / job / "receipt.json"
            if not terminal.is_file():
                result["status"] = "awaiting receipt"
                return result
            receipt = read(terminal)
            if (bucket != "done" or receipt.get("exit_code") != 0 or receipt.get("job_id") != job
                    or current.get("status") != "completed" or not current.get("memory_released")):
                result.update(status="failed", error=current.get("error") or receipt.get("error_message")
                              or "Missing successful training report or queue receipt")
            else:
                browser = read(current["browser_report"])
                if browser.get("resumedFrom", {}).get("sha256") != expected_digest:
                    raise ValueError("Completed resume source differs from the selected checkpoint")
                checkpoint = inspect_report(browser)
                if checkpoint["status"] != "completed" or current["checkpoint"]["sha256"] != checkpoint["digest"]:
                    raise ValueError("Supervisor and browser disagree on the completed checkpoint")
                result.update(status="completed", checkpoint=checkpoint)
        return result
    raise ValueError("Circular training continuation")



def checkpoint_workspace(configure_queue, requested=None):
    setting = os.environ.get("KAMINOS_TRAIN_PROFILE")
    if not setting:
        if requested is not None:
            raise ValueError("Configure KAMINOS_TRAIN_PROFILE to resume training")
        return {"checkpoint": None}
    profile = read(setting)
    report = read(profile["report"])
    checkpoint = inspect_report(report)
    directory = Path(profile["outputRoot"]).resolve() / checkpoint["digest"]
    result = {"checkpoint": checkpoint, "run": run_status(directory), "resumeIssue": None}
    if requested is None and result["run"]:
        return result
    try:
        if requested is not None and (requested != checkpoint["digest"] or checkpoint["status"] != "checkpointed"):
            raise ValueError("Selected checkpoint has changed or finished training")
        validate_runtime(profile, report)
        if requested is None and checkpoint["status"] == "completed":
            return result
        config = configure_queue()
        if not config:
            raise ValueError("Configure a Greenroom queue to resume training")
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        if requested is not None:
            raise
        result["resumeIssue"] = str(error)
        return result
    if requested is None:
        return result
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "submit.lock").open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        existing = run_status(directory, locked=True)
        if existing:
            return dict(result, run=existing)
        root = Path(profile["trainerRoot"]).resolve()
        py = profile["greenroomPython"]
        out = directory / "training-report.json"
        callback = [py, str(Path(__file__).resolve()), str(directory)]
        argv = [py, str(root / TRAINER / "training-greenroom.py"), "--manifest", report["manifest"]["path"],
                "--resume", report["checkpoint"]["path"], "--out", str(out), "--chrome", profile["chrome"],
                "--node", shutil.which(profile.get("node", "node")), "--expected-vendor", checkpoint["vendor"],
                "--on-submitted", json.dumps(callback)]
        if profile.get("jaxModule"):
            argv.extend(["--jax-module", profile["jaxModule"]])
        cmd = [config["greenroomBin"], "--queue-dir", config["queueDir"], "submit-command", "--agent-id",
               "kaminos-train-tab", "--repo-root", str(root), "--cwd", str(root), "--output-dir", str(directory),
               "--output-class", "final", "--cooperative-checkpoint", "--route-identity", "kaminos/q4-training-resume", "--", *argv]
        receipt = {"status": "submitting", "queueDir": config["queueDir"], "argv": argv}
        write(directory / "submission.json", receipt)
        try:
            submitted = subprocess.run(cmd, capture_output=True, text=True)
        except OSError as error:
            receipt.update(status="failed", error=str(error))
        else:
            try:
                job = json.loads(submitted.stdout)["job_id"]
                if submitted.returncode or not isinstance(job, str) or not job.isalnum():
                    raise ValueError("Missing successful queue receipt")
                receipt.update(status="queued", jobId=job)
            except (TypeError, ValueError, KeyError):
                receipt = reconcile_submission(directory, receipt)
                if submitted.stderr.strip():
                    receipt["error"] = submitted.stderr.strip()
        write(directory / "submission.json", receipt)
        return dict(result, run=receipt)


if __name__ == "__main__":
    # The cooperative supervisor calls this before handing off a queued run.
    descriptor = json.load(sys.stdin)
    job = descriptor["job_id"]
    if not job.isalnum():
        raise ValueError("Invalid continuation job ID")
    write(Path(sys.argv[1]) / (job + ".json"), descriptor)
    print(json.dumps({"job_id": job, "registered": True}))

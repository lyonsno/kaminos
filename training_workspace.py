"""Local checkpoint inspection and Greenroom handoff for the Train tab."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid

TRAINER = Path("webgpu-inference-kit/experiments/jax-gated-delta")


def read(path):
    return json.loads(Path(path).read_bytes())


def write(path, value):
    tmp = path.with_suffix("." + uuid.uuid4().hex)
    tmp.write_text(json.dumps(value))
    tmp.replace(path)


def checked_json(ref, label):
    raw = Path(ref["path"]).read_bytes()
    if hashlib.sha256(raw).hexdigest() != ref["sha256"]:
        raise ValueError(f"{label} digest changed")
    return json.loads(raw)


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
    source = report["source"]
    head = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
    if source["commit"] != head:
        raise ValueError("The checkpoint requires trainer revision " + source["commit"])
    for name, digest in source["files"].items():
        if Path(name).name != name or hashlib.sha256((base / name).read_bytes()).hexdigest() != digest:
            raise ValueError("Trainer source differs for " + name)
    if profile.get("jaxModule"):
        expected = {"kind": "bundle", "sha256": hashlib.sha256(Path(profile["jaxModule"]).read_bytes()).hexdigest()}
    else:
        expected = read(base / "node_modules/@jax-js/jax/package.json")["version"]
    if expected != source["jax"]:
        raise ValueError("The checkpoint requires its original JAX runtime")
    chrome = Path(profile["chrome"]).resolve(strict=True)
    if "/Google Chrome.app/" in str(chrome) or not os.access(chrome, os.X_OK):
        raise ValueError("Configure a separate Chrome for Testing executable")
    for exe in (profile["greenroomPython"], profile.get("node", "node")):
        if not shutil.which(exe):
            raise ValueError("Missing executable: " + exe)
    if not (base / "node_modules/puppeteer-core/package.json").is_file():
        raise ValueError("Install the trainer dependencies with npm ci in " + str(base))


def run_status(directory):
    record = directory / "submission.json"
    if not record.exists():
        return None
    result = read(record)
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
    if requested is None and (result["run"] or checkpoint["status"] == "completed"):
        return result
    try:
        if requested is not None and (requested != checkpoint["digest"] or checkpoint["status"] != "checkpointed"):
            raise ValueError("Selected checkpoint has changed or finished training")
        validate_runtime(profile, report)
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
        existing = run_status(directory)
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
        receipt = {"status": "submitting", "queueDir": config["queueDir"]}
        write(directory / "submission.json", receipt)
        submitted = subprocess.run(cmd, capture_output=True, text=True)
        if submitted.returncode:
            receipt.update(status="failed", error=submitted.stderr.strip() or submitted.stdout.strip())
        else:
            job = json.loads(submitted.stdout)["job_id"]
            receipt.update(status="queued", jobId=job)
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

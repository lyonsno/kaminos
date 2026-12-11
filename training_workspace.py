"""Local checkpoint inspection and Greenroom handoff for the Train tab."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import urlsplit
import shutil
import re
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
                    and request.get("route_identity") == state.get("routeIdentity", "kaminos/q4-training-resume")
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
    expected_digest = result.get("resumeDigest", directory.name)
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
    return dict(result, run=submit_training(config, profile, report, directory, checkpoint["digest"]))


def submit_training(config, profile, report, directory, resume_digest, *, library=None, selected=None):
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "submit.lock").open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        existing = run_status(directory, locked=True)
        if existing:
            return existing
        root = Path(profile["trainerRoot"]).resolve()
        py = profile["greenroomPython"]
        out = directory / "training-report.json"
        callback = [py, str(Path(__file__).resolve()), str(directory)]
        argv = [py, str(Path(__file__).resolve().parent / TRAINER / "training-greenroom.py") if library else str(root / TRAINER / "training-greenroom.py"), "--manifest", report["manifest"]["path"],
                "--out", str(out), "--chrome", profile["chrome"],
                "--node", shutil.which(profile.get("node", "node")), "--expected-vendor", report["backend"]["vendor"],
                "--on-submitted", json.dumps(callback)]
        if resume_digest:
            argv.extend(["--resume", report["checkpoint"]["path"]])
        if library:
            argv.extend(["--runner", str(root / TRAINER / "training-runner.mjs")])
        if profile.get("jaxModule"):
            argv.extend(["--jax-module", profile["jaxModule"]])
        route = "kaminos/q4-training-resume" if resume_digest else "kaminos/q4-training"
        cmd = [config["greenroomBin"], "--queue-dir", config["queueDir"], "submit-command", "--agent-id",
               "kaminos-train-tab", "--repo-root", str(root), "--cwd", str(root), "--output-dir", str(directory),
               "--output-class", "final", *(["--env", "KAMINOS_TRAIN_LIBRARY=" + str(library)] if library else []), "--cooperative-checkpoint", "--route-identity", route, "--", *argv]
        receipt = {"status": "submitting", "queueDir": config["queueDir"], "argv": argv,
                   "resumeDigest": resume_digest, "selected": selected, "routeIdentity": route}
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
        return receipt


def library_root():
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return Path(os.environ.get("KAMINOS_TRAIN_LIBRARY") or data / "kaminos/training").resolve()


def library_report(digest):
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("Choose a saved checkpoint")
    folder = library_root() / "checkpoints" / digest
    report = read(folder / "report.json")
    if (report["checkpoint"]["sha256"] != digest or Path(report["checkpoint"]["path"]).resolve() != folder / "checkpoint.json"
            or Path(report["manifest"]["path"]).resolve() != folder / "manifest.json"):
        raise ValueError("Stored report does not match the selected library entry")
    return report


def library_index():
    root = library_root()
    entries, issues = [], []
    for path in (root / "checkpoints").glob("*/report.json"):
        if not re.fullmatch("[a-f0-9]{64}", path.parent.name):
            continue
        try:
            r = library_report(path.parent.name)
            entries.append({"digest": path.parent.name, "update": r["progress"]["update"], "total": r["progress"]["total"],
                            "projection": r["backend"]["projection"], "status": r["status"], "saved": path.stat().st_mtime})
        except (ValueError, KeyError, OSError, TypeError) as error:
            issues.append(f"{path.parent.name}: {error}")
    entries.sort(key=lambda item: (item["saved"], item["digest"]), reverse=True)
    chat = os.environ.get("KAMINOS_CHAT_URL") or runtime_settings().get("chatUrl")
    if chat:
        parsed = urlsplit(chat)
        if parsed.scheme != "http" or parsed.hostname not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError("KAMINOS_CHAT_URL must be a local chat page")
    adapters = []
    for path in sorted((root / "adapters").glob("*/adapter.json")):
        try:
            raw = path.read_bytes()
            digest = hashlib.sha256(raw).hexdigest()
            if path.parent.name != digest or not (path.parent / "factors.bin").is_file():
                raise ValueError("Incomplete adapter or changed manifest")
            saved = json.loads(raw)
            if saved["schema"] != "kaminos.qwen35-lora.v1" or not re.fullmatch("[a-f0-9]{64}", saved["baseManifestSha256"]):
                raise ValueError("Invalid trained adapter identity")
            adapters.append({"digest": digest, "name": saved["name"], "rank": saved["maxRank"],
                             "targets": len(saved["projections"]), "base": saved["baseManifestSha256"]})
        except (OSError, TypeError, ValueError, KeyError) as error:
            issues.append(f"{path.parent.name}: {error}")
    return {"entries": entries, "issues": issues, "chatUrl": chat, "adapters": adapters}


def runtime_settings():
    if os.environ.get("KAMINOS_TRAIN_PROFILE"):
        return read(os.environ["KAMINOS_TRAIN_PROFILE"])
    config = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "kaminos/training.json"
    return read(config) if config.exists() else {}


def library_runtime(report, configure_queue, resume):
    # Execution paths come from this checkout or the operator's own configuration.
    # A saved report supplies data and identity, never an executable.
    trusted = runtime_settings()
    root = Path(__file__).resolve().parent
    if resume and trusted.get("trainerRoot"):
        pinned = Path(trusted["trainerRoot"]).resolve()
        if subprocess.check_output(["git", "-C", str(pinned), "rev-parse", "HEAD"], text=True).strip() == report["source"]["commit"]:
            root = pinned
    config = configure_queue()
    if not config:
        raise ValueError("Install Greenroom to run training")
    python = trusted.get("greenroomPython") or os.environ.get("KAMINOS_GREENROOM_PYTHON")
    if not python:
        python = str(Path(config["greenroomBin"]).resolve().with_name("python"))
    chrome = trusted.get("chrome") or os.environ.get("KAMINOS_BROWSER") or shutil.which("chrome-headless-shell")
    if not chrome or not os.access(chrome, os.X_OK) or "/Google Chrome.app/" in str(Path(chrome).resolve()):
        raise ValueError("Set KAMINOS_BROWSER to a Chrome for Testing executable")
    if not shutil.which(python) or not shutil.which(trusted.get("node", "node")):
        raise ValueError("Configure the Greenroom Python and Node executables")
    profile = dict(trusted, trainerRoot=str(root), chrome=chrome, greenroomPython=python)
    if not (root / TRAINER / "node_modules/puppeteer-core/package.json").is_file():
        raise ValueError("Install the trainer dependencies in " + str(root / TRAINER))
    if isinstance(report["source"]["jax"], dict):
        bundle = trusted.get("jaxModule") or os.environ.get("KAMINOS_TRAIN_JAX_MODULE")
        if not bundle or hashlib.sha256(Path(bundle).read_bytes()).hexdigest() != report["source"]["jax"]["sha256"]:
            raise ValueError("Configure the matching JAX runtime bundle for this recipe")
        profile["jaxModule"] = bundle
    else:
        profile.pop("jaxModule", None)
    if resume:
        validate_runtime(profile, report)
    return config, profile


def library_selection(digest, configure_queue):
    report = library_report(digest)
    ck = inspect_report(report)
    issues = {}
    for action in ("train", "resume"):
        if action == "resume" and ck["status"] == "completed":
            issues[action] = "All updates are complete."
            continue
        try:
            library_runtime(report, configure_queue, action == "resume")
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            issues[action] = str(error)
    return {"checkpoint": ck, "unavailable": issues}


def library_job(attempt):
    if not isinstance(attempt, str) or not re.fullmatch("[a-f0-9]{32}", attempt):
        raise ValueError("Invalid training attempt")
    return library_root() / "runs" / attempt


def start_library_run(digest, action, attempt, configure_queue):
    if action not in {"train", "resume"}:
        raise ValueError("Unknown training action")
    directory = library_job(attempt)
    resume = action == "resume"
    if digest == "example" and not resume:
        manifest = Path(__file__).resolve().parent / TRAINER / "first-projection.json"
        report = {"manifest": {"path": str(manifest)}, "source": {"jax": "installed"},
                  "backend": {"vendor": runtime_settings().get("expectedVendor", "apple")}}
    else:
        report = library_report(digest)
        ck = inspect_report(report)
        if resume and ck["status"] != "checkpointed":
            raise ValueError("All updates are complete")
    config, profile = library_runtime(report, configure_queue, resume)
    result = submit_training(config, profile, report, directory, digest if resume else None,
                             library=library_root(), selected=digest)
    if result.get("selected") != digest or result.get("resumeDigest") != (digest if resume else None):
        raise ValueError("Attempt belongs to another training request")
    return {"run": public_run(result)}


def public_run(run):
    return {k: run[k] for k in ("jobId", "selected", "status", "progress", "error", "checkpoint") if k in run} if run else None


if __name__ == "__main__":
    # The cooperative supervisor calls this before handing off a queued run.
    descriptor = json.load(sys.stdin)
    job = descriptor["job_id"]
    if not job.isalnum():
        raise ValueError("Invalid continuation job ID")
    write(Path(sys.argv[1]) / (job + ".json"), descriptor)
    print(json.dumps({"job_id": job, "registered": True}))


def ablation_store():
    from ablation_collections import AblationStore
    return AblationStore(library_root())

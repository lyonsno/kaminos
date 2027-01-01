"""Resolve an operator-curated Workbench catalogue through the Revision Hub."""

import hashlib
import json
import os
import re
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

HUB = "http://127.0.0.1:8480"
REVISION = re.compile(r"[a-f0-9]{40}")


class LibraryError(ValueError):
    pass


def _json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _snapshot(value):
    if not isinstance(value, dict):
        raise LibraryError("A material snapshot must be an object")
    revision = value.get("revision")
    experiment = value.get("experiment")
    inputs = value.get("inputs", {})
    assets = value.get("assets", [])
    if not isinstance(revision, str) or not REVISION.fullmatch(revision):
        raise LibraryError("A material snapshot requires a full Git revision")
    if not isinstance(experiment, str) or not experiment.strip() or not isinstance(inputs, dict):
        raise LibraryError("A material snapshot requires an experiment and an inputs object")
    if not isinstance(assets, list) or any(not isinstance(asset, str) or not asset.startswith("/api/read?")
                                            or "#" in asset for asset in assets):
        raise LibraryError("Material assets must use the Workbench file read route")
    record = dict(revision=revision, experiment=experiment, inputs=inputs, assets=assets)
    # Author notes describe this setup. Editing one should not duplicate its history.
    notes = {}
    for name in ("label", "response", "tip"):
        if name in value:
            if not isinstance(value[name], str) or not value[name].strip():
                raise LibraryError(f"Material {name} must be nonempty text")
            notes[name] = value[name].strip()
    return {**record, **notes, "key": hashlib.sha256(_json(record).encode()).hexdigest()}


def catalogue(document):
    if not isinstance(document, dict) or not isinstance(document.get("entries"), list):
        raise LibraryError("Material library requires an entries array")
    entries = []
    ids = set()
    for raw in document["entries"]:
        if not isinstance(raw, dict):
            raise LibraryError("A material entry must be an object")
        name, title, snapshots = raw.get("id"), raw.get("title"), raw.get("snapshots")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]*", name) or name in ids:
            raise LibraryError(f"Invalid or duplicate material entry {name!r}")
        if not isinstance(title, str) or not title.strip() or not isinstance(snapshots, list) or not snapshots:
            raise LibraryError(f"{name} needs a title and at least one snapshot")
        ids.add(name)
        setups = [_snapshot(item) for item in snapshots]
        if len({s["key"] for s in setups}) != len(setups):
            raise LibraryError(f"Duplicate setup in {name}. Edit its label or instructions in place.")
        entries.append({"id": name, "title": title, "snapshots": setups})
    return entries


def read_catalogue(path=None):
    configured = os.environ.get("KAMINOS_MATERIAL_EXPERIMENTS")
    target = Path(path or configured or "~/.config/kaminos/material-experiments.json").expanduser()
    try:
        return catalogue(json.loads(target.read_text()))
    except FileNotFoundError:
        if configured and path is None:
            raise LibraryError(f"Material library file is missing: {target}") from None
        return []


def public_catalogue(entries):
    return [{**entry, "snapshots": [
        {field: item[field] for field in ("key", "revision", "experiment", "label", "response", "tip") if field in item}
        for item in entry["snapshots"]
    ]} for entry in entries]


def _request(url, *, asset=False):
    headers = {"Range": "bytes=0-0"} if asset else {}
    with urlopen(Request(url, headers=headers), timeout=120) as response:
        if asset:
            if not response.read(1):
                raise LibraryError("Asset is empty")
            return
        return json.load(response)


def _snapshot_for(entries, entry_id, key):
    entry = next((item for item in entries if item["id"] == entry_id), None)
    if entry is None:
        raise LibraryError(f"Unknown material experiment {entry_id!r}")
    if key is None:
        return entry["snapshots"][-1]
    for snapshot in entry["snapshots"]:
        if snapshot["key"] == key:
            return snapshot
    raise LibraryError(f"Saved snapshot for {entry_id} is unavailable")


def launch_page(entries, entry_id, key):
    """Show the exact choice in the visiting tab while its revision starts."""
    from html import escape
    snapshot = _snapshot_for(entries, entry_id, key)
    title = next(item["title"] for item in entries if item["id"] == entry_id)
    name = snapshot.get("label", snapshot["experiment"])
    action = "?" + urlencode({"id": entry_id, "key": key, "visit": "1"})
    return f"""<!doctype html>
<meta charset="utf-8"><title>Opening {escape(title)} · Kaminos</title>
<style>
body {{margin:12vh auto;padding:2rem;max-width:34rem;color:#ebeef1;background:#181b20;font:16px/1.5 system-ui}}
small {{color:#98dbcb;letter-spacing:.12em}} h1 {{margin:.5rem 0}} progress {{accent-color:#98dbcb;width:100%}}
</style>
<small>KAMINOS / MATERIAL STUDIES</small>
<h1>{escape(title)}</h1>
<p>{escape(name)} · {snapshot['revision'][:9]}</p>
<progress aria-label="Opening study"></progress>
<p role="status">Starting the saved revision and checking its files. Your bench is still open in the original tab.</p>
<form method="post" action="{escape(action)}"><noscript><button>Continue</button></noscript></form>
<script>document.forms[0].submit()</script>""".encode("utf-8")


def open_snapshot(entries, entry_id, key=None, *, request=_request):
    snapshot = _snapshot_for(entries, entry_id, key)
    revision, experiment = snapshot["revision"], snapshot["experiment"]
    try:
        unit = request(f"{HUB}/api/ensure?ref={revision}")
        if not isinstance(unit, dict) or not isinstance(unit.get("url"), str):
            raise LibraryError("Revision Hub returned an invalid runtime")
        origin = urlsplit(unit.get("url", ""))
        if (unit.get("sha") != revision or unit.get("running") is not True
                or origin.scheme != "http" or origin.hostname != "127.0.0.1" or not origin.port
                or origin.username or origin.password or origin.path != "/" or origin.query or origin.fragment):
            raise LibraryError(f"Revision Hub did not start revision {revision[:12]}")
        runtime = origin.geturl().rstrip("/")
        data = request(f"{runtime}/api/workbench-experiments")
    except (OSError, ValueError) as error:
        raise LibraryError(f"Could not open revision {revision[:12]}: {error}") from error
    if not isinstance(data, dict) or not isinstance(data.get("experiments"), list):
        raise LibraryError(f"Workbench catalogue is invalid at {revision[:12]}")
    source = data.get("source") or {}
    if not isinstance(source, dict) or source.get("commit") != revision or source.get("dirty") is not False:
        raise LibraryError(f"Workbench is not serving clean revision {revision[:12]}")
    matches = [item for item in data["experiments"] if isinstance(item, dict) and item.get("id") == experiment]
    if len(matches) != 1 or matches[0].get("error"):
        raise LibraryError(f"Experiment {experiment} is unavailable at {revision[:12]}")
    for asset in snapshot["assets"]:
        try:
            request(runtime + asset, asset=True)
        except (OSError, ValueError) as error:
            raise LibraryError(f"Material asset unavailable at {revision[:12]}: {asset} ({error})") from error
    query = urlencode({"workspace": "workbench", "experiment": experiment,
                       "experiment_inputs": _json(snapshot["inputs"])})
    return {"id": entry_id, "key": snapshot["key"], "revision": revision,
            "experiment": experiment, "url": f"{runtime}/?{query}"}

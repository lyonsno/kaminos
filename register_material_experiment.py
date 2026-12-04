"""Register one published Workbench setup and its files in the local library."""

import argparse
import fcntl
import hashlib
import io
import json
import os
import shutil
import tempfile
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlencode

from material_experiment_library import LibraryError, catalogue


def _install(source, suffix, scenes):
    folder = scenes / "material-specimens"
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder) as scratch:
        shutil.copyfileobj(source, scratch)
        scratch.flush()
        scratch.seek(0)
        sha = hashlib.file_digest(scratch, "sha256").hexdigest()
        target = folder / (sha + suffix)
        try:
            os.link(scratch.name, target)
        except FileExistsError:
            with target.open("rb") as content:
                if hashlib.file_digest(content, "sha256").hexdigest() != sha:
                    raise LibraryError(f"Shared material file changed: {target}") from None
    query = {"root": "scenes", "path": target.relative_to(scenes).as_posix()}
    if suffix == ".json":
        query["raw"] = 1
    return {"$asset": "/api/read?" + urlencode(query), "$sha256": sha}


def _references(value, files):
    if isinstance(value, list):
        return [_references(item, files) for item in value]
    if isinstance(value, dict):
        for key in ("$asset", "$sha256"):
            if set(value) == {key}:
                name = value[key]
                if not isinstance(name, str) or name not in files:
                    raise LibraryError(f"Unknown material file {name!r}")
                return files[name][key]
        return {key: _references(item, files) for key, item in value.items()}
    return value


def _snapshot(definition, source_dir, scenes):
    snapshot = dict(definition["snapshot"])
    files = {}
    for name, relative in definition.get("files", {}).items():
        path = source_dir / relative
        with path.open("rb") as stream:
            files[name] = _install(stream, path.suffix.lower(), scenes)
    for name, template in definition.get("documents", {}).items():
        if name in files:
            raise LibraryError(f"Duplicate material file {name!r}")
        data = json.dumps(_references(template, files), sort_keys=True, allow_nan=False)
        files[name] = _install(io.BytesIO(data.encode()), ".json", scenes)
    snapshot["inputs"] = _references(snapshot.get("inputs", {}), files)
    snapshot["assets"] = list(dict.fromkeys([*snapshot.get("assets", []), *(item["$asset"] for item in files.values())]))
    return snapshot


def register(definition, source_dir, library, scenes):
    name, title = definition["id"], definition["title"]
    snapshot = _snapshot(definition, source_dir, scenes)
    entry, = catalogue({"entries": [{"id": name, "title": title, "snapshots": [snapshot]}]})
    key = entry["snapshots"][0]["key"]
    library.parent.mkdir(parents=True, exist_ok=True)
    with library.with_suffix(library.suffix + ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        document = json.loads(library.read_text()) if library.exists() else {"entries": []}
        previous = next((item for item in catalogue(document) if item["id"] == name), None)
        existing = next((item for item in document["entries"] if item["id"] == name), None)
        if previous:
            history = [raw for raw, row in zip(existing["snapshots"], previous["snapshots"]) if row["key"] != key]
            existing.update(title=title, snapshots=[*history, snapshot])
        else:
            document["entries"].append({"id": name, "title": title, "snapshots": [snapshot]})
        with ExitStack() as stack:
            scratch = tempfile.NamedTemporaryFile(mode="w", dir=library.parent, delete=False)
            scratch_path = Path(scratch.name)
            stack.callback(scratch_path.unlink, missing_ok=True)
            with scratch:
                json.dump(document, scratch, indent=2, allow_nan=False)
                scratch.write("\n")
            os.replace(scratch_path, library)
    return key


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("definition", type=Path)
    parser.add_argument("--catalogue", type=Path, default=os.environ.get(
        "KAMINOS_MATERIAL_EXPERIMENTS", "~/.config/kaminos/material-experiments.json"))
    parser.add_argument("--scenes-dir", type=Path, default=os.environ.get(
        "KAMINOS_SCENES_DIR", "~/.local/state/kaminos/operator/scenes"))
    args = parser.parse_args()
    try:
        source = args.definition.resolve()
        definition = json.loads(source.read_text())
        key = register(definition, source.parent, args.catalogue.expanduser(), args.scenes_dir.expanduser())
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps({"id": definition["id"], "key": key, "catalogue": str(args.catalogue.expanduser())}))


if __name__ == "__main__":
    main()

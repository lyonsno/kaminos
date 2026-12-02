"""Publish the fixed-view, 33-direction oxide experiment as a matched Workbench dataset."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile

import numpy as np


def check_fit(basis, labels, coefficients):
    expected = np.linalg.lstsq(basis, labels.reshape(len(basis), -1), rcond=None)[0]
    if coefficients.shape != expected.shape or not np.allclose(
        coefficients, expected, rtol=2e-5, atol=1e-7
    ):
        raise ValueError("Fitted coefficients do not correspond to this capture")


def publish_file(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        try:
            f.write(data)
            f.close()
            os.replace(f.name, path)
        finally:
            Path(f.name).unlink(missing_ok=True)


def pack(root, output):
    capture = root / "transport"
    meta = json.loads((capture / "capture.json").read_text())
    if meta.get("phase") != "complete" or meta.get("route", {}).get("route") != "hardware":
        raise ValueError("A complete hardware capture is required")
    angles = list(np.linspace(-60.0, 60.0, 33))
    if (meta.get("width"), meta.get("height"), meta.get("pathSamples"), meta.get("lods"),
            meta.get("angularDegrees")) != (48, 52, 64, [0, 3], angles):
        raise ValueError("Expected the 48 by 52, 33-angle full capture at both footprints")
    if meta["view"] != [0, 0] or meta["environment"] != 0:
        raise ValueError("Expected the overhead view and zero environment")
    train = list(range(0, 33, 2))
    holdout = list(range(1, 33, 2))
    scores = json.loads((root / "held-out.json").read_text())
    if (scores["angles"], scores["train"], scores["heldOut"]) != (angles, train, holdout):
        raise ValueError("Incompatible evaluation split")
    records = {(r["lod"], r["name"], r["index"]): r for r in meta["records"]}
    if len(records) != len(meta["records"]):
        raise ValueError("Duplicate teacher capture records")

    def samples(lod, name, index):
        r = records[lod, name, index]
        if (r["angle"], r["bounces"]) != (angles[index], 1 if name == "direct" else 4):
            raise ValueError("Mismatched light angle or bounce count")
        path = capture / r["file"]
        if path.resolve().parent != capture.resolve():
            raise ValueError("Capture record is outside its dataset")
        image = np.fromfile(path, "<f4").reshape(meta["height"], meta["width"], 3)
        if not np.isfinite(image).all():
            raise ValueError(f"Invalid radiance in {path}")
        return image

    manifest = {
        "schema": "paint-lip-light-comparison/v1", "captureRevision": meta["rev"],
        "captureSHA256": hashlib.sha256((capture / "capture.json").read_bytes()).hexdigest(),
        "witnessSHA256": meta["witnessSHA256"], "route": "hardware", "angles": angles,
        "keyIntensity": 1, "train": train, "heldOut": holdout, "footprints": [], "sha256": {},
        "teacherSource": "independent four-bounce replicate at held-out angles; captured four-bounce radiance at training angles",
        "directSource": "measured one-bounce teacher at each sampled light",
        **{k: meta[k] for k in ("pose", "view", "extent", "width", "height", "pathSamples", "environment", "footprintResolution")},
    }
    output.mkdir(parents=True, exist_ok=True)
    with np.load(root / "light-sweep-fit.npz", allow_pickle=False) as fit:
        knots = fit["knots"]
        if not np.array_equal(knots, np.linspace(-60, 60, 5)) or knots.tolist() != scores["knots"]:
            raise ValueError("Unexpected angular basis")
        manifest["knots"] = knots.tolist()
        basis = np.maximum(0, 1 - abs(np.asarray(angles)[:, None] - knots) / 30)
        for lod in meta["lods"]:
            full = np.stack([samples(lod, "full", i) for i in range(33)])
            direct = np.stack([samples(lod, "direct", i) for i in range(33)])
            teacher = full.copy()
            teacher[holdout] = np.stack([samples(lod, "replicate", i) for i in holdout])
            whole, residual = fit[f"rgb_{lod}"], fit[f"residual_{lod}"]
            check_fit(basis[train], full[train], whole)
            check_fit(basis[train], (full - direct)[train], residual)
            row = {"lod": lod}
            for key, values in (("teacher", teacher), ("direct", direct), ("whole", whole), ("residual", residual)):
                data = np.ascontiguousarray(values, dtype="<f4").tobytes()
                sha = hashlib.sha256(data).hexdigest()
                name = f"{key}-{lod}-{sha[:16]}.f32"
                publish_file(output / name, data)
                row[key] = name
                manifest["sha256"][name] = sha
            manifest["footprints"].append(row)
    publish_file(output / "manifest.json", json.dumps(manifest, indent=2).encode())
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fit_directory", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    pack(args.fit_directory, args.output)

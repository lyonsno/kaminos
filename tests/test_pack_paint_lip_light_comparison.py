# kaminos-test: python
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np


class PaintComparisonArchive(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.output = self.root / "viewer"
        self.capture = self.root / "transport"
        self.capture.mkdir()

    def exporter(self):
        path = Path(__file__).resolve().parents[1] / "tools" / "pack_paint_lip_light_comparison.py"
        self.assertTrue(path.is_file(), "the capture and fitted coefficients need a matched viewer export")
        spec = importlib.util.spec_from_file_location("pack_lip", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_partial_or_small_rehearsal_never_becomes_the_full_fit(self):
        (self.capture / "capture.json").write_text(json.dumps({"phase": "transport"}))
        with self.assertRaisesRegex(ValueError, "complete hardware"):
            self.exporter().pack(self.root, self.output)
        self.assertFalse((self.output / "manifest.json").exists())
        (self.capture / "capture.json").write_text(json.dumps({
            "phase": "complete", "route": {"route": "hardware"}, "width": 4, "height": 4,
        }))
        with self.assertRaisesRegex(ValueError, "33-angle"):
            self.exporter().pack(self.root, self.output)

    def test_held_out_teacher_uses_independent_capture_and_rgb_layout(self):
        angles = list(np.linspace(-60, 60, 33))
        knots = [-60, -30, 0, 30, 60]
        train, held_out = list(range(0, 33, 2)), list(range(1, 33, 2))
        image = np.broadcast_to(np.array([.25, .5, .75], dtype="<f4"), (52, 48, 3)).copy()
        image[11, 4] = [.8, .04, .16]
        records = []
        weights = {}
        for lod in [0, 3]:
            weights[f"rgb_{lod}"] = np.repeat(image.reshape(1, -1), 5, axis=0)
            weights[f"residual_{lod}"] = weights[f"rgb_{lod}"] / 2
            for i, angle in enumerate(angles):
                for role, value in [("full", image), ("direct", image / 2), ("replicate", image + .125)]:
                    if role == "replicate" and i not in held_out:
                        continue
                    name = f"{role}-{lod}-{i}.f32"
                    value.tofile(self.capture / name)
                    records.append(dict(lod=lod, name=role, index=i, angle=angle,
                                        bounces=1 if role == "direct" else 4, file=name))
        (self.capture / "capture.json").write_text(json.dumps(dict(
            phase="complete", route={"route": "hardware"}, rev="fixture", witnessSHA256="test",
            width=48, height=52, pathSamples=64, lods=[0, 3], angularDegrees=angles,
            pose={}, view=[0, 0], environment=0, extent=[.775, .925, -.07, .17],
            footprintResolution=512, records=records)))
        (self.root / "held-out.json").write_text(json.dumps(dict(
            angles=angles, train=train, heldOut=held_out, knots=knots)))
        np.savez(self.root / "light-sweep-fit.npz", knots=knots, **weights)
        manifest = self.exporter().pack(self.root, self.output)
        row = manifest["footprints"][0]
        raw = np.fromfile(self.output / row["teacher"], "<f4").reshape(33, 52, 48, 3)
        np.testing.assert_array_equal(raw[0, 11, 4], image[11, 4])
        np.testing.assert_array_equal(raw[1, 11, 4], image[11, 4] + .125)
        import hashlib
        self.assertEqual(manifest["sha256"][row["teacher"]],
                         hashlib.sha256((self.output / row["teacher"]).read_bytes()).hexdigest())

    def test_coefficients_must_reproduce_the_training_projection(self):
        module = self.exporter()
        # Least-squares fit to three training labels in a two-member basis.
        basis = np.array([[1, 0], [.5, .5], [0, 1]], dtype=float)
        labels = np.array([[1, 2, 3], [2, 4, 6], [3, 6, 9]], dtype=np.float32)
        weights = labels[[0, 2]]
        module.check_fit(basis, labels, weights)
        with self.assertRaisesRegex(ValueError, "correspond"):
            module.check_fit(basis, labels, weights + 0.1)

if __name__ == "__main__":
    unittest.main()

# kaminos-test: python
"""Mechanics, counterfactuals and optimality checks for static holds."""
from importlib.util import find_spec
from pathlib import Path
import json
import subprocess
from tempfile import TemporaryDirectory
from unittest.mock import patch
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import hector_hold as hold


class Mechanics(unittest.TestCase):
    def test_routes_and_virtual_work(self):
        poses = np.radians([[20, 25], [45, 60], [80, 85]])
        paths = hold.routes(4)
        self.assertEqual({p.span for p in paths}, {"first", "second", "guided", "direct"})
        self.assertEqual({(p.s, p.t) for p in paths if p.span == "guided"},
                         {(1, 1), (1, -1), (-1, 1), (-1, -1)})
        length, moment = hold.mechanics(paths, poses)
        self.assertTrue((length > 0).all())
        for j, delta in enumerate(np.eye(2) * 1e-6):
            before, _ = hold.mechanics(paths, poses - delta)
            after, _ = hold.mechanics(paths, poses + delta)
            np.testing.assert_allclose(moment[:, j], (before - after) / 2e-6, atol=1e-8)
        reflected = [p._replace(s=-p.s, t=-p.t) for p in paths]
        other_l, other_m = hold.mechanics(reflected, -poses)
        np.testing.assert_allclose(other_l, length)
        np.testing.assert_allclose(other_m, -moment)

    def test_distinct_attachments_can_be_mechanically_indistinguishable(self):
        # Exchanging unequal distances on identical rails changes the path.
        # Any split of total area between the two has the same torque and cost.
        first = hold.Route("second", .15, .25, t=1)
        other = first._replace(x=first.y, y=first.x)
        self.assertNotEqual(first, other)
        poses = np.radians(hold.TRAIN + hold.INTERIOR)
        length, moment = hold.mechanics([first, other], poses)
        np.testing.assert_allclose(length[:, 0], length[:, 1], atol=1e-14, rtol=0)
        np.testing.assert_allclose(moment[:, :, 0], moment @ [.5, .5], atol=1e-14, rtol=0)

    def test_external_loads_and_pairing(self):
        poses = np.radians([[0, 90], [40, 50]])
        tasks = hold.demands(poses)
        np.testing.assert_allclose(tasks["hand"][0, 0], [1, 1], atol=1e-12)
        np.testing.assert_allclose(tasks["hand"][0, 2], [-1, 0], atol=1e-12)
        for name in ("shuffle", "reverse"):
            np.testing.assert_array_equal(np.sort(tasks[name], axis=1),
                                          np.sort(tasks["hand"], axis=1))
            self.assertFalse(np.allclose(tasks[name], tasks["hand"]))
        np.testing.assert_allclose(tasks["reverse"][:, :, 1], -tasks["hand"][:, :, 1], atol=1e-12)

    def test_continuous_radius_of_a_rectangle(self):
        m = np.array([[[1, -1, 0, 0], [0, 0, 1, -1]]], float)
        area = np.array([3, 3, 2, 1.5])
        self.assertAlmostEqual(hold.capacity(m, area, np.eye(2)[None])[0], 1.5)
        self.assertEqual(hold.capacity(m, area * [1, 1, 0, 0], np.eye(2)[None])[0], 0)


@unittest.skipUnless(find_spec("scipy"), "Install optional scipy to exercise design optimization")
class Optimization(unittest.TestCase):
    def test_cli_keeps_successes_when_one_restriction_is_infeasible(self):
        with TemporaryDirectory() as directory:
            out = Path(directory) / "study.json"
            command = [sys.executable, hold.__file__, "--stroke", ".19", "--out", str(out)]
            run = subprocess.run(command, capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, run.stderr)
            study = json.loads(out.read_text())
            self.assertEqual(study["status"], "complete")
            self.assertIn("infeasible", run.stdout)
            for name in ("hand", "reverse_disk"):
                world = study["worlds"][name]
                for mode in ("free", "without_local"):
                    self.assertEqual(world[mode]["status"], "optimal")
                    self.assertLess(world[mode]["peak_residual"], 1e-7)
                self.assertAlmostEqual(world["free"]["cost"], world["without_local"]["cost"])
                self.assertEqual(world["single_only"]["status"], "infeasible")
                self.assertNotIn("cost", world["single_only"])
            self.assertAlmostEqual(study["worlds"]["hand"]["free"]["cost"], 53.9301905963)

    def test_solver_failure_preserves_previous_checked_fit(self):
        from scipy.optimize import OptimizeResult
        original = hold.fit

        def fail_second(*args):
            if fail_second.called:
                failure = OptimizeResult(success=False, status=4, message="numerical difficulty")
                with patch("scipy.optimize.linprog", return_value=failure):
                    return original(*args)
            fail_second.called = True
            return original(*args)

        fail_second.called = False
        with TemporaryDirectory() as directory, patch.object(hold, "fit", fail_second):
            out = Path(directory) / "partial.json"
            with self.assertRaisesRegex(RuntimeError, "numerical difficulty"):
                hold.main(["--out", str(out)])
            report = json.loads(out.read_text())
            self.assertEqual(report["status"], "failed")
            self.assertEqual(report["phase"], "hand/without_local")
            self.assertEqual(report["worlds"]["hand"]["free"]["status"], "optimal")
            self.assertNotIn("without_local", report["worlds"]["hand"])

    def test_reject_nonfinite_witness_before_adding_it_to_report(self):
        from scipy.optimize import linprog
        count = 0

        def inject(*args, **kwargs):
            nonlocal count
            result = linprog(*args, **kwargs)
            if "A_eq" in kwargs:
                count += 1
                if count == 2:
                    result.x[0] = np.nan
            return result

        with TemporaryDirectory() as directory, patch("scipy.optimize.linprog", inject):
            out = Path(directory) / "nonfinite.json"
            with self.assertRaises(ArithmeticError):
                hold.main(["--stroke", ".19", "--out", str(out)])
            report = json.loads(out.read_text())
            self.assertEqual(count, 2)
            self.assertEqual(report["status"], "failed")
            self.assertEqual(report["phase"], "hand/without_local")
            self.assertAlmostEqual(report["worlds"]["hand"]["free"]["cost"], 53.9301905963)
            self.assertNotIn("without_local", report["worlds"]["hand"])

    def test_report_malformed_numeric_configuration(self):
        with TemporaryDirectory() as directory:
            out = Path(directory) / "malformed.json"
            with self.assertRaises(ValueError):
                hold.main(["--sites", "3.5", "--out", str(out)])
            report = json.loads(out.read_text())
            self.assertEqual(report["status"], "failed")
            self.assertEqual(report["phase"], "configuration")

    def test_empty_catalog_and_invalid_configuration_are_different(self):
        with TemporaryDirectory() as directory:
            out = Path(directory) / "invalid.json"
            with self.assertRaisesRegex(ValueError, "shortening"):
                hold.main(["--out", str(out), "--stroke", "0"])
            self.assertEqual(json.loads(out.read_text())["status"], "failed")
            empty = hold.compare(3, stroke=.0001)
            self.assertEqual(empty["worlds"]["hand"]["free"]["status"], "infeasible")
            self.assertEqual(empty["worlds"]["reverse_disk"]["single_only"]["status"], "infeasible")

    def test_cost_split_invariance_and_infeasible_demand(self):
        m = np.array([[[1, -1, 0, 0], [0, 0, 1, -1]]], float)
        loads = np.array([[[3, -2], [-1, 4]]], float)
        for n in (1, 20):
            result = hold.fit(np.repeat([1., 2., 3., 4.], n), np.repeat(m, n, axis=2), loads)
            self.assertAlmostEqual(result["cost"], 25)
            self.assertAlmostEqual(result["lower_bound"], 25)
        with self.assertRaisesRegex(ValueError, "infeasible"):
            hold.fit(np.ones(3), m[:, :, :3], loads)

    def test_oblique_facet_limits_the_disk_even_when_axes_pass(self):
        # Four diagonal pulls. Unit x and y loads cost 2 in total area.
        # Covering the full disk requires sqrt(2) times as much material.
        m = np.array([[[1, -1, 1, -1], [1, 1, -1, -1]]], float)
        loads = np.array([[[1, 0], [-1, 0], [0, 1], [0, -1]]], float)
        sampled = hold.fit(np.ones(4), m, loads)
        disk = hold.fit(np.ones(4), m, loads, np.eye(2)[None])
        self.assertAlmostEqual(sampled["cost"], 2.)
        self.assertAlmostEqual(disk["cost"], 2 * np.sqrt(2))

    def test_unseen_force_directions(self):
        study = hold.compare(3)
        # The eight training directions leave gaps between adjacent loads.
        sampled = study["worlds"]["hand"]["free"]
        self.assertLess(min(sampled["train_disk"]), .99)
        for key in ("hand_disk", "reverse_disk"):
            for mode in ("free", "without_local", "single_only"):
                design = study["worlds"][key][mode]
                self.assertGreaterEqual(min(design["train_disk"]), 1 - 1e-7)
                self.assertAlmostEqual(design["cost"], design["lower_bound"], places=6)

    def test_allocation_balance_and_counterfactuals(self):
        runs = hold.compare(3)
        self.assertEqual(set(runs["worlds"]), {"hand", "shuffle", "reverse", "hand_disk", "reverse_disk"})
        for loads in runs["worlds"].values():
            free = loads["free"]
            for key in ("free", "without_local", "single_only"):
                trial = loads[key]
                self.assertGreaterEqual(trial["cost"] + 1e-7, free["cost"])
                self.assertAlmostEqual(trial["cost"], trial["lower_bound"], places=6)
                ids = trial["active"]
                self.assertEqual(ids, np.flatnonzero(np.array(trial["area"]) > 0).tolist())
                tension = np.array(trial["tension"])
                self.assertTrue((tension >= -1e-8).all())
                self.assertTrue((tension <= np.array(trial["area"])[ids] + 1e-8).all())
                actual = np.einsum("pjr,pfr->pfj", np.array(runs["moment"])[:, :, ids], tension)
                np.testing.assert_allclose(actual, loads["torque"], atol=1e-7)
            for i, route in enumerate(runs["paths"]):
                if route["span"] == "second" and route["t"] == 1:
                    self.assertEqual(loads["without_local"]["area"][i], 0)
                if route["span"] in ("direct", "guided"):
                    self.assertEqual(loads["single_only"]["area"][i], 0)


if __name__ == "__main__":
    unittest.main()

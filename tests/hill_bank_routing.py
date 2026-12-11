# kaminos-test: manual -- offline storm reference requires SciPy; uv run --with numpy --with scipy python tests/hill_bank_routing.py
"""Small numerical witnesses for the optional offline storm solver."""
import importlib.util
from pathlib import Path
import unittest
import numpy as np

source = Path(__file__).resolve().parents[1] / 'tools/hill-bank-routing.py'
spec = importlib.util.spec_from_file_location('hill_bank_routing', source)
solver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(solver)


def soil_above_passage():
    nodes = [dict(area=1, height=1, roof=None, sky=True, loose=0.05, column=0),
             dict(area=1, height=0, roof=1.5, sky=False, loose=0, column=1)]
    edges = [dict(a=0, b=1, sill=1, roof=1.5, width=0.4, length=1),
             dict(a=1, b=-1, sill=0, roof=1.5, width=1, length=1)]
    return solver.Sheet(dict(nodes=nodes, edges=edges))


class MatchedStorm(unittest.TestCase):
    def test_shared_clock_and_conservative_transport_below_a_roof(self):
        banks = [soil_above_passage(), soil_above_passage()]
        forcing = dict(rainSeconds=60, recessionSeconds=120, rainMm=10)
        steps = solver.route_pair(banks, forcing, 7)
        self.assertEqual(sum(steps), 180)
        self.assertIn(60., np.cumsum(steps))
        budget, fields, faces = banks[0].result()
        np.testing.assert_array_equal(faces, banks[1].face)
        self.assertAlmostEqual(budget['rain'], .010)
        self.assertGreater(faces[0], 0)
        self.assertGreater(budget['eroded'], 0)
        self.assertGreater(budget['sedimentOutlet'] + fields['stored'][1], 0)
        self.assertAlmostEqual(budget['rain'], budget['remaining'] + budget['outlet'] + budget['infiltration'])
        self.assertAlmostEqual(budget['eroded'], budget['deposit'] + budget['suspended'] + budget['sedimentOutlet'])

    def test_zero_rain(self):
        bank = soil_above_passage()
        solver.route_pair([bank], dict(rainSeconds=20,recessionSeconds=2,rainMm=0), 5)
        self.assertTrue(all(v==0 for v in bank.result()[0].values()))


if __name__ == '__main__':
    unittest.main()

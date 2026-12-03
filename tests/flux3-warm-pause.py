# kaminos-test: python
from pathlib import Path
import sys
from threading import Event
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'models' / 'flux3-klein'))
from greenroom_warm import WarmLease, require_resident


class ResidentContract(unittest.TestCase):
    def test_only_the_same_live_browser_pipeline_can_resume(self):
        original = {'pid': 120, 'residentId': 'resident1'}
        require_resident(original, {**original, 'phase': 'parked'}, 'parked')
        require_resident(original, {**original, 'phase': 'running'}, 'running')
        for observed in ({'pid': 121, 'residentId': 'resident1', 'phase': 'running'},
                         {'pid': 120, 'residentId': 'reloaded', 'phase': 'running'},
                         {**original, 'phase': 'parked'}):
            with self.subTest(observed=observed), self.assertRaisesRegex(ValueError, 'resident'):
                require_resident(original, observed, 'running')

    def test_lost_parked_model_stops_before_submitting_a_new_admission(self):
        def unexpected(*args, **kwargs):
            self.fail('A lost resident model must not queue another lease')

        def lost():
            raise RuntimeError('The resident FLUX.3 device is unavailable')

        lease = WarmLease(None, SimpleNamespace(queued_claim=unexpected), 'fixture',
                         SimpleNamespace(poll=lambda: None), Event())
        with self.assertRaisesRegex(RuntimeError, 'device is unavailable'):
            lease.acquire({'admissions': []}, lambda: None, check_resident=lost)


if __name__ == '__main__':
    unittest.main()

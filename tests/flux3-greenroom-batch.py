# kaminos-test: python
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'models' / 'flux3-klein'))
from greenroom_batch import ROUTE, expand_units, main, resume_prefix, verify_member


class BatchContract(unittest.TestCase):
    def setUp(self):
        ref = {'name': 'Fork', 'source': '/api/read?root=image-inbox&path=fork.png'}
        self.plan = {
            'experiment': {'id': 'test'},
            'referenceInputs': [{**ref, 'sha256': hashlib.sha256(b'fork').hexdigest()}],
            'specs': [
                {'cell': 'a', 'title': 'Fork', 'size': 256, 'seeds': [3, 5], 'ref': ref, 'finalPrompt': 'A kiln'},
                {'cell': 'b', 'title': 'Rim', 'size': 256, 'seeds': [5], 'ref': ref, 'finalPrompt': 'A rim'},
            ],
        }

    def test_freezes_each_seed_as_a_unit(self):
        units = expand_units(self.plan)
        self.assertEqual([(u['id'], u['seed']) for u in units], [('a-s1', 3), ('a-s2', 5), ('b-s1', 5)])
        self.assertEqual(units[2]['reference']['sha256'], self.plan['referenceInputs'][0]['sha256'])
        self.plan['referenceInputs'] = []
        with self.assertRaisesRegex(ValueError, 'unverified reference'):
            expand_units(self.plan)

    def test_resume_accepts_only_the_verified_prefix_and_next_recipe(self):
        units = expand_units(self.plan)
        old = [{'id': u['id'], 'source': f'/api/read?path={u["id"]}', 'sha256': 'a' * 64} for u in units[:2]]
        checkpoint = {'planSha256': 'plan', 'nextUnit': units[2], 'results': old}
        self.assertEqual(resume_prefix(checkpoint, units, 'plan'), old)
        for patch in ({'planSha256': 'new'}, {'results': old[::-1]}, {'nextUnit': units[0]}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                resume_prefix({**checkpoint, **patch}, units, 'plan')
        repeated = deepcopy(old)
        repeated[1]['source'] = repeated[0]['source']
        with self.assertRaisesRegex(ValueError, 'reused'):
            resume_prefix({**checkpoint, 'results': repeated}, units, 'plan')

    def test_native_member_must_be_available_under_the_saved_source(self):
        saved = {'source': '/api/read?path=a', 'sha256': 'a' * 64}
        member = {**saved, 'availability': 'available', 'role': 'result'}
        self.assertEqual(verify_member({'members': [member]}, saved), member)
        for patch in ({'availability': 'missing'}, {'role': 'reference'}, {'source': '/api/read?path=b'}):
            with self.subTest(patch=patch), self.assertRaisesRegex(ValueError, 'native member'):
                verify_member({'members': [{**member, **patch}]}, saved)

    def invoke(self, directory, checkpoint):
        queue = directory / 'queue'
        job_dir = queue / 'running' / '123456789abc'
        job_dir.mkdir(parents=True)
        context = directory / 'context.json'
        context.write_text(json.dumps({'queue_dir': str(queue), 'job_id': job_dir.name}))
        (job_dir / 'request.json').write_text('{}')
        plan = directory / 'plan.json'
        plan.write_text(json.dumps({**self.plan, 'outputDir': str(directory / 'out')}))
        modules = {
            'gpu_queue.cancellation': SimpleNamespace(cancellation=None),
            'gpu_queue.cooperative': SimpleNamespace(load_checkpoint=checkpoint, yield_if_requested=None),
            'gpu_queue.models': SimpleNamespace(JobRequest=SimpleNamespace(from_json=lambda _: SimpleNamespace(route_identity=ROUTE))),
        }
        with (patch.dict(sys.modules, modules), patch.dict(os.environ, {'GPU_GREENROOM_CONTEXT': str(context)}),
              patch.object(sys, 'argv', ['greenroom_batch.py', str(plan), '--origin', 'http://127.0.0.1:1',
                                         '--chrome', 'unused', '--steps', '4'])):
            main()

    def test_invalid_plan_receipts_the_attempt_before_starting_a_browser(self):
        self.plan['referenceInputs'] = []
        with TemporaryDirectory() as temporary:
            directory = Path(temporary)
            with self.assertRaisesRegex(ValueError, 'unverified reference'):
                self.invoke(directory, lambda: None)
            report = json.loads((directory / 'out/greenroom-batch.json').read_text())
            self.assertEqual(report['phase'], 'failed')
            self.assertEqual(report['jobId'], '123456789abc')
            self.assertIn('unverified reference', report['error'])
            self.assertEqual(report['results'], [])

    def test_rejected_continuation_preserves_the_earlier_batch_account(self):
        def invalid_checkpoint():
            raise ValueError('checkpoint bytes changed')

        with TemporaryDirectory() as temporary:
            directory = Path(temporary)
            output = directory / 'out'
            output.mkdir()
            previous = output / 'greenroom-batch.json'
            prior_bytes = b'{"phase":"yielding","jobId":"previous","results":[]}\n'
            previous.write_bytes(prior_bytes)
            with self.assertRaisesRegex(ValueError, 'checkpoint bytes changed'):
                self.invoke(directory, invalid_checkpoint)
            self.assertEqual(previous.read_bytes(), prior_bytes)
            report = json.loads((output / 'greenroom-batch.123456789abc.failure.json').read_text())
            self.assertEqual(report['phase'], 'failed')
            self.assertEqual(report['lastTrustworthy']['jobId'], 'previous')
            self.assertIn('checkpoint bytes changed', report['error'])

    def test_missing_experiment_receipts_failure_without_replacing_an_earlier_account(self):
        del self.plan['experiment']
        with TemporaryDirectory() as temporary:
            directory = Path(temporary)
            output = directory / 'out'
            output.mkdir()
            previous = output / 'greenroom-batch.json'
            prior_bytes = b'{"phase":"yielding","jobId":"previous","results":[]}\n'
            previous.write_bytes(prior_bytes)
            with self.assertRaisesRegex(ValueError, 'experiment'):
                self.invoke(directory, lambda: None)
            self.assertEqual(previous.read_bytes(), prior_bytes)
            report = json.loads((output / 'greenroom-batch.123456789abc.failure.json').read_text())
            self.assertEqual(report['phase'], 'failed')
            self.assertEqual(report['jobId'], '123456789abc')
            self.assertEqual(report['failurePhase'], 'admission')
            self.assertIn('experiment', report['error'])


if __name__ == '__main__':
    unittest.main()

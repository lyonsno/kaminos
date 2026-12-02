# kaminos-test: python
from copy import deepcopy
import hashlib
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'models' / 'flux3-klein'))
from greenroom_batch import expand_units, resume_prefix, verify_member


class BatchContract(unittest.TestCase):
    def setUp(self):
        ref = {'name': 'Fork', 'source': '/api/read?root=image-inbox&path=fork.png'}
        self.plan = {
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


if __name__ == '__main__':
    unittest.main()

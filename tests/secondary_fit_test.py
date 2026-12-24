"""Run with the same interpreter as the secondary-address fit."""
from pathlib import Path
import sys, unittest, json
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))

class Lookup(unittest.TestCase):
    def setUp(self):
        self.assertTrue((Path(sys.path[0]) / 'secondary_fit.py').is_file(),
                        'missing directional lookup fit')
        import secondary_fit
        self.fit = secondary_fit

    def test_raw_data_identity(self):
        x = np.ones((4,12), '<f4')
        self.assertRaisesRegex(ValueError, 'digest', self.fit.checked, x, 'bogus')
        self.assertRaisesRegex(ValueError, 'hardware', self.fit.validate,
                               dict(phase='complete',adapter=dict(authority='fallback')))
        self.assertRaisesRegex(ValueError, 'complete', self.fit.validate, dict(phase='inputs'))

    def test_leaf_selects_observed_address_and_never_averages_two_islands(self):
        x = np.zeros((10, 5))
        target = np.zeros((10, 4))
        target[:,0] = 1
        target[5:,1] = 1
        labels = np.array([[3,.2,.1]]*5 + [[7,.8,.1]]*5)
        model = self.fit.learn(x, target, labels)
        self.assertIn(tuple(self.fit.lookup(model, x[:1])[0]), [tuple(labels[0]),tuple(labels[-1])])
        target[:6] = 0
        labels[:6] = [-1,0,0]
        self.assertEqual(self.fit.lookup(self.fit.learn(x,target,labels), x[:1])[0,0], -1)

    def test_chart_transform_reversible_at_shared_uv(self):
        uv = np.array([[.5,.5],[.5,.5],[.2,.9]])
        ids = np.array([2,5,2])
        moved = self.fit.pack(uv, ids)
        self.assertFalse(np.allclose(moved[0],moved[1]))
        np.testing.assert_allclose(uv,self.fit.pack(moved,ids,inverse=True))

    def test_ordered_receivers_and_lighting_must_match(self):
        import hashlib, tempfile
        a = b'[null, {"triangleIndex":0}]'
        check = dict(relativeL1=0., mismatches=0)
        manifest = dict(phase='complete', kind='capture', adapter=dict(authority='hardware-execution'), scenes={})
        for name in ['chair','kiln','start','after','release']:
            angles = [27,39,48] if name in ('chair','kiln') else [27,33,39,42,48]
            manifest['scenes'][name] = dict(angles=angles, azimuth=18,
                checks={str(k):check for k in angles}, receiverDigest=hashlib.sha256(a).hexdigest())
        self.fit.validate(manifest)
        for change in [dict(angles=[],checks={}),dict(angles=[27,39]),dict(checks={'27':check})]:
            copy = json.loads(json.dumps(manifest))
            copy['scenes']['chair'].update(change)
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'sweep'):
                self.fit.validate(copy)
        self.assertRaisesRegex(ValueError, 'capture', self.fit.validate, dict(manifest,kind='fit'))

    def test_same_count_permutation(self):
        import hashlib, tempfile
        a = b'[null, {"triangleIndex":0}]'
        meta=dict(receiverDigest=hashlib.sha256(a).hexdigest())
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)/'receivers.json'
            p.write_bytes(a)
            reader = getattr(self.fit,'receivers',None)
            self.assertTrue(reader,'missing ordered receiver check')
            self.assertEqual(reader(p,meta)[0],None)
            p.write_bytes(b'[{"triangleIndex":0}, null]')
            self.assertRaisesRegex(ValueError, 'receiver',reader,p,meta)

    def test_unavailable_scientific_packages_record_failure(self):
        import subprocess, tempfile
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)/'result'
            result = subprocess.run([sys.executable,'-S',self.fit.__file__,tmp,out],capture_output=True)
            self.assertNotEqual(result.returncode,0)
            self.assertTrue((out/'report.json').exists(),'lost dependency failure')
            r = json.loads((out/'report.json').read_text())
            self.assertEqual((r['phase'],r['failedAt']),('failed','dependencies'))

if __name__ == '__main__':
    unittest.main()

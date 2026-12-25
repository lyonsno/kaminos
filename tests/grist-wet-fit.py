# kaminos-test: python
from pathlib import Path
import sys,unittest,importlib.util
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
@unittest.skipUnless(importlib.util.find_spec('mlx'),'requires MLX')
class Wet(unittest.TestCase):
    def test_rejects_stale_and_wrong_capture(self):
        from wet_grist_fit import check
        for bad in [{},dict(job='old'),dict(job='this',phase='complete',status='completed',trainingRows=2048000,sourceChanged=False)]:
            with self.assertRaises(ValueError):check(bad,'this')
    def test_reflected_pair_and_boundary(self):
        import numpy as np
        from wet_grist_fit import convert
        q,t,l=convert(np.array([[.2,1.,.6,0,-.6,0,3.,0.]],'f'),np.ones((1,3),'f'))
        np.testing.assert_allclose(q[0],[(112+1.5)/128,.5/128,-.6,0,.8,.6,0,.8],atol=1e-6)
        np.testing.assert_allclose(t,.8,atol=1e-6)
    def test_guide_recovers_tilt_on_new_directions(self):
        import mlx.core as mx
        mx.set_default_device(mx.cpu)
        import numpy as np
        from fitted_reflectance import directions,response
        from wet_grist_fit import fit_guide,params
        v,l=directions(192,383)
        orig=mx.array([[[.12,-.05,.35,.02]]])
        y=response(params(orig),v,l)[...,0]
        fit=fit_guide(y,v,l,steps=120)
        v,l=directions(128,22)
        x=np.asarray(response(params(orig),v,l))
        pred=np.asarray(response(params(fit),v,l))
        self.assertLess(np.abs(x-pred).mean(),np.abs(x).mean()*.25)
        self.assertGreater(float(fit[0,0,0]),.08)
        self.assertLess(float(fit[0,0,1]),-.02)
    def test_fixed_views_require_matched_lights(self):
        from wet_grist_fit import check_views
        import numpy as np
        a=np.zeros((192,4),'f')
        b=a.copy();b[:,0]=.3420201433
        check_views(a,b)
        with self.assertRaises(ValueError):check_views(a,a)
        b[-1,3]=.1
        with self.assertRaises(ValueError):check_views(a,b)
if __name__=='__main__':unittest.main()

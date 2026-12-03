# kaminos-test: python
import json
import sys
import tempfile
import unittest
from pathlib import Path
from subprocess import check_output

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from conditioning_flights import make_plan


class Admission(unittest.TestCase):
    def test_rejects_non_reopenable_pose(self):
        grammar = json.loads(check_output(['node','--input-type=module','-e',
            "import {doorExample} from './experiments/mothergrammar/grammar.mjs'; console.log(JSON.stringify(doorExample()));"],cwd=ROOT))
        pose = dict(position=[0,0,0],rotation=[0,0,0],scale=[1,1,1])
        view = dict(position=[2,3,4],target=[0,0,0],up=[0,1,0],near=.1,far=10,zoom=1,fov=40,projection={'orthographic':False,'auto':False})
        recipe = dict(grammar=grammar,view=view,placement=pose,feature='piece-1/profile-3')
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp); png=folder/'capture.png'; png.write_bytes(b'\x89PNG\r\n\x1a\nfixture')
            payload = dict(id='fixture',prompt='Kiln',seed=11201,size=512,poses=[
                dict(source='/api/read?root=image-inbox&path=capture.png',recipe=recipe)])
            def check(): return make_plan(payload,folder,dict(repoRoot=str(ROOT),commit='fixture'),lambda _:png)
            plan,_=check()
            self.assertEqual(plan['specs'][0]['seeds'],[11201])
            for change in [dict(grammar={}),dict(placement={}),dict(view={}),dict(view={**view,'zoom':0}),dict(feature='missing')]:
                with self.subTest(change=change), self.assertRaisesRegex(ValueError,'Pose 1'):
                    payload['poses'][0]['recipe']={**recipe,**change}
                    check()


if __name__=='__main__': unittest.main()

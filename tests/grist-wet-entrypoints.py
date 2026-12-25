# kaminos-test: python
import os,sys,unittest,subprocess,json,tempfile,importlib.util
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
class EntryPoints(unittest.TestCase):
    def test_mixed_fit_bindings(self):
        # The guide finishes before the mixed path even constructs its optimizer.
        import builtins,dis,wet_grist_fit
        loads={op.argval for op in dis.get_instructions(wet_grist_fit.fit) if op.opname=='LOAD_GLOBAL'}
        self.assertEqual(loads-vars(wet_grist_fit).keys()-vars(builtins).keys(),set())
    def test_preserve_and_report(self):
        for exe in (['node',str(ROOT/'tools/wet-grist.mjs')],[sys.executable,str(ROOT/'tools/wet_grist_fit.py')]):
            js=exe[0]=='node'
            with tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                src=root/'src';src.mkdir()
                def run(*args,missing=False):
                    env=dict(os.environ,GREENROOM_JOB_ID='',SHADER_HERDER_ROOT=str(root/'missing') if js and missing else '')
                    if missing:env['GREENROOM_JOB_ID']='preflight'
                    cmd=exe if js or not missing else [exe[0],'-S',exe[1]]
                    result=subprocess.run(cmd+[str(src)]+([] if js else ['abc'])+list(map(str,args)),cwd=root,env=env,capture_output=True)
                    self.assertNotEqual(result.returncode,0)
                    return result.stderr.decode()
                for arg in (src,root/'prior'):
                    with self.subTest(js=js,dest=arg.name):
                        arg.mkdir(exist_ok=True)
                        path=arg/'report.json';path.write_text('preserve')
                        run(arg)
                        self.assertEqual(path.read_text(),'preserve')
                for args in [('--fixed-view',root/'bad'),('--fixed-views',),('one','two')]:
                    with self.subTest(js=js,args=args):
                        run(*args)
                        self.assertFalse(any((root/v).exists() for v in args))
                with self.subTest(js=js,missing=True):
                    out=root/'missing-out'
                    run('--fixed-views',out,missing=True)
                    report=json.loads((out/'report.json').read_bytes())
                    self.assertEqual((report['phase'],report['status']),('dependencies','failed'))
                    self.assertIn('missing/src/index.mjs' if js else 'numpy',report['error'])
    @unittest.skipUnless(importlib.util.find_spec('numpy'),'needs numpy')
    def test_admission(self):
        from wet_grist_fit import check,SOURCE_SHA
        for fixed in (False,True):
            adapter=dict(vendor='apple',isFallbackAdapter=False)
            data=dict(files={'source.json':SOURCE_SHA},job='abc',status='completed',phase='complete',
               mipWidths=[64,32,16,8,4,2],trainingRows=2048000,trainingSamples=8,heldoutSamples=32,
               sourceChanged=True,bounces=3,cap=dict(tileSize=1,referenceHeight=.32033283551458913,resolution=64),
               guide=dict(train=128,test=64,samples=16,bounces=1),
               evidence=dict(route='hardware',authority='hardware-execution',adapterInfo=adapter))
            if fixed:data.update(viewModes=['front','side'],trainingRows=0)
            def accept(payload):
                return check(payload,'abc',fixed=True) if fixed else check(payload,'abc')
            accept(data)
            for change in [dict(evidence=dict(route='hardware',adapterInfo=adapter)),
                *[dict(evidence={**data['evidence'],'authority':a}) for a in [False,None,'compile-and-pipeline-validation-only']],
                dict(cap={}),dict(cap={**data['cap'],'tileSize':True}),dict(cap={**data['cap'],'resolution':128}),
                dict(guide=None),dict(evidence={'route':'hardware'}),dict(evidence=None),
                *[dict(evidence={**data['evidence'],'adapterInfo':dict(adapter,isFallbackAdapter=v)}) for v in [0,None,'',True]],
                *([] if fixed else [dict(trainingSamples=None),dict(heldoutSamples=0),dict(sourceChanged=1)])]:
                with self.subTest(fixed=fixed,change=change):
                    with self.assertRaisesRegex(ValueError,'capture|transport'):accept({**data,**change})
if __name__=='__main__':unittest.main()

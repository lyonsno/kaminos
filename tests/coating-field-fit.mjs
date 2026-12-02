// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {trainAngles, fitAngular, compareCrop, checkedStudy} from '../experiments/coating-field/fit.mjs';

const angles=[-45,-15,15,45], cycles=[0,.5,1], n=4;
function model(angle, cycle, site) {
  const theta=angle*Math.PI/180;
  return (site+1)*.03 + cycle*.1 + .24*Math.sin(theta) + .18*Math.cos(theta);
}
function values(length,fn){return Float32Array.from({length},(_,i)=>fn(i));}
function training(c){return trainAngles.map(a=>values(n*n*3,j=>model(a,c,Math.floor(j/3))));}
const reference=(c,a)=>values(4*n*n*3,i=>{
  const j=Math.floor(i/3), x=j%(2*n), z=Math.floor(j/(2*n));
  return model(a,c,100+z*2*n+x);
});

test('fits three whole-radiance coefficients from five training lights and evaluates held-out light and cycle',()=>{
  const m={resolution:n,heldAngles:angles,cycles};
  const fits=[fitAngular(training(0)),fitAngular(training(1))];
  const data={manifest:m,fits,teacher:cycles.map(c=>angles.map(a=>reference(c,a)))};
  const r=compareCrop(data,{cycle:.5,angle:-15,shiftX:0,shiftZ:0});
  assert.equal(r.size,6);
  // Display starts at world (-1.5,-1.5), physical teacher pixel (1,1);
  // the periodic model samples the center tile's local pixel (3,3).
  assert.ok(Math.abs(r.fit[0]-model(-15,.5,15))<1e-6);
  assert.ok(Math.abs(r.teacher[0]-model(-15,.5,109))<1e-6);
  assert.deepEqual(r.bracket,[-15,-15]);
  const shifted=compareCrop(data,{cycle:1,angle:0,shiftX:.5,shiftZ:-.5});
  assert.deepEqual(shifted.bracket,[-15,15]);assert.equal(shifted.size,6);
  assert.ok(Math.abs(shifted.fit[0]-model(0,1,8))<1e-6);
  assert.ok(Math.abs(shifted.teacher[0]-(model(-15,1,102)+model(15,1,102))/2)<1e-6);
  assert.throws(()=>compareCrop(data,{cycle:2,angle:0,shiftX:0,shiftZ:0}));
  assert.throws(()=>fitAngular(training(0).slice(1)));
});

test('rejects a manifest claiming a different capture route, spatial extent or split',()=>{
  const m={schema:'kaminos.coating-field-fit.v1',resolution:96,period:2,world:[-2,2,-2,2],sourceRevision:'a'.repeat(40),
    route:'hardware',repeat:true,cycles,trainCycles:[0,1],heldAngles:angles,trainAngles,
    samples:16,bounces:4,environment:.18,keyColor:[2,1.96,1.88],keyZ:.34,view:[0,-1,0]};
  checkedStudy(m);
  for(const wrong of [{route:'null'},{period:4},{world:[-1,1,-1,1]},{environment:0},{heldAngles:trainAngles},{trainCycles:[0,.5,1]}]){
    assert.throws(()=>checkedStudy({...m,...wrong}));
  }
});

test('capture setup errors produce an external receipt without modifying prior evidence', async t=>{
  const {mkdtemp,mkdir,writeFile,readFile,readdir,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const path=await import('node:path');
  const {spawnSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const root=await mkdtemp(path.join(tmpdir(),'coating-field-setup-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('../tools/capture-coating-field-fit.mjs',import.meta.url));
  const previous=path.join(root,'previous');await mkdir(previous);
  await writeFile(path.join(previous,'capture.json'),'earlier successful record');
  const report=path.join(root,'failures','setup.json');
  function execute(args){
    const child=spawnSync(process.execPath,[script,...args],{encoding:'utf8'});
    assert.equal(child.status,1,child.stderr);
  }
  execute(['a'.repeat(40),previous,path.join(root,'assets'),'--report',report]);
  const failed=JSON.parse(await readFile(report,'utf8'));
  assert.equal(failed.outcome,'failed');assert.equal(failed.phase,'claim-evidence');
  assert.equal(failed.evidence,previous);assert.match(failed.error,/EEXIST/);
  assert.equal(await readFile(path.join(previous,'capture.json'),'utf8'),'earlier successful record');
  assert.deepEqual(await readdir(previous),['capture.json']);
  const incomplete=path.join(root,'failures','arguments.json');
  execute(['--report',incomplete,'a'.repeat(40)]);
  const invalid=JSON.parse(await readFile(incomplete,'utf8'));
  assert.equal(invalid.phase,'arguments');assert.equal(invalid.outcome,'failed');
});

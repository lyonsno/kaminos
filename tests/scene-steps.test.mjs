// kaminos-test: node
// The start of the scene is added to from step files (src/scene-steps/*.step.mjs). These tests drive the
// composer with plain objects.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkSceneSteps,composeSceneSteps,discoverSceneSteps,loadSceneSteps,SCENE_HOOKS} from '../src/scene-steps/compose.mjs';
import {bindingsFrom} from '../src/workbench-host/compose.mjs';

const file=(name,hooks,install,{needs=[],writes}={})=>({source:`/src/scene-steps/${name}.step.mjs`,module:{needs,...(writes?{writes}:{}),hooks,install}});
function compose(contributions,page={}){
  const failures=[];
  return {failures,steps:composeSceneSteps({contributions,bind:bindingsFrom(page),failed:error=>failures.push(error.message)})};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));

test('with no step files the scene host gets the page’s own options',()=>{
  const {steps,failures}=compose([]),options={redraw(){}};
  assert.equal(steps.sceneHost(options),options);assert.equal(steps.built(),undefined);assert.deepEqual(failures,[]);
});

test('a file adds an option to the scene host, and leaves the page’s own object as it was',()=>{
  const canvas={},options={redraw(){}};
  const {steps,failures}=compose([file('pick',['sceneHost'],page=>({sceneHost:()=>({canvas:page.renderer.domElement})}),{needs:['renderer']})],{renderer:{domElement:canvas}});
  const given=steps.sceneHost(options);
  assert.equal(given.canvas,canvas);assert.equal(given.redraw,options.redraw);assert.deepEqual(Object.keys(options),['redraw']);assert.deepEqual(failures,[]);
});

test('a file puts its own in place of an option and may call the one it replaces; files run in the order of their names',async()=>{
  const ran=[],wrap=name=>file(name,['sceneHost'],()=>({sceneHost:options=>({removeObject:async handle=>{ran.push(name);return options.removeObject(handle);}})}));
  const {steps}=compose([wrap('b'),wrap('a')]);
  const given=steps.sceneHost({removeObject(handle){ran.push('page');return 'removed '+handle;}});
  assert.equal(await given.removeObject('x'),'removed x');assert.deepEqual(ran,['b','a','page'],'b sees what a returned');
});

test('a file cannot change the options it is shown',()=>{
  const {steps,failures}=compose([file('rude',['sceneHost'],()=>({sceneHost(options){options.redraw=null;}}))]),options={redraw(){}};
  assert.equal(steps.sceneHost(options).redraw,options.redraw);assert.equal(failures.length,1);assert.match(failures[0],/^Scene step: \/src\/scene-steps\/rude\.step\.mjs failed: /);
});

test('files are installed once, when the scene host is about to be built, with the page as it is then',()=>{
  const page={viewProjection:null},installed=[];
  const {steps}=compose([file('projection',['sceneHost','built'],live=>{installed.push(live.viewProjection);return {sceneHost:()=>({viewProjection:live.viewProjection}),built(){installed.push('built');}};},{needs:['viewProjection']})],page);
  assert.deepEqual(installed,[],'loading the files installs nothing');
  page.viewProjection='perspective';assert.equal(steps.sceneHost({}).viewProjection,'perspective');steps.built();
  assert.deepEqual(installed,['perspective','built']);
});

// Everyone starts a scene, so one feature's fault must not take it away from them, and must not go unseen.
for(const [what,bad,expected] of [
  ['throws while it is installed',file('bad',['built'],()=>{throw Error('no panel');}),/^Scene step: \/src\/scene-steps\/bad\.step\.mjs failed: no panel$/],
  ['names a page binding the page does not have',file('bad',['built'],()=>({built(){}}),{needs:['gone']}),/^Scene step: \/src\/scene-steps\/bad\.step\.mjs needs the page binding gone: /],
  ['names a hook there is not',file('bad',['mounted'],()=>({mounted(){}})),/^Scene step: \/src\/scene-steps\/bad\.step\.mjs names the hook mounted, which the scene start does not have; the hooks are sceneHost, built$/],
  ['declares a hook it does not provide',file('bad',['built'],()=>({})),/declares the hook built but install\(\) does not provide it$/],
  ['throws when the editor is built',file('bad',['built'],()=>({built(){throw Error('no tab');}})),/^Scene step: \/src\/scene-steps\/bad\.step\.mjs failed: no tab$/],
  ['throws instead of answering for the scene host',file('bad',['sceneHost'],()=>({sceneHost(){throw Error('no canvas');}})),/failed: no canvas$/],
  ['answers for the scene host with something that is not options',file('bad',['sceneHost'],()=>({sceneHost:()=>'canvas'})),/failed: sceneHost must return the options it adds$/],
  ['is not a step file',{source:'/src/scene-steps/bad.step.mjs',module:{}},/^Scene step: \/src\/scene-steps\/bad\.step\.mjs must export install\(page\)$/],
])test('the scene still starts, and the others still run, when a file '+what,()=>{
  const ran=[],good=name=>file(name,['sceneHost','built'],()=>({sceneHost:()=>({[name]:true}),built(){ran.push(name);}}));
  const {steps,failures}=compose([good('zoom'),bad,good('axis')]);
  assert.deepEqual(steps.sceneHost({page:true}),{page:true,axis:true,zoom:true});steps.built();
  assert.deepEqual(ran,['axis','zoom']);assert.equal(failures.length,1,failures.join('\n'));assert.match(failures[0],expected);
});

test('a promise from built is not waited for, and its failure is still reported',async()=>{
  let finish;const {steps,failures}=compose([file('slow',['built'],()=>({built:()=>new Promise((_resolve,reject)=>{finish=reject;})}))]);
  assert.equal(steps.built(),undefined);finish(Error('no model'));await settle();
  assert.deepEqual(failures,['Scene step: /src/scene-steps/slow.step.mjs failed: no model']);
});

test('step files are checked without being installed',()=>{
  const never=()=>{throw Error('installed');};
  assert.deepEqual(checkSceneSteps([file('b',['built'],never),file('a',['sceneHost','built'],never)]),
    {files:['/src/scene-steps/a.step.mjs','/src/scene-steps/b.step.mjs'],hooks:{sceneHost:['/src/scene-steps/a.step.mjs'],built:['/src/scene-steps/a.step.mjs','/src/scene-steps/b.step.mjs']}});
  assert.throws(()=>checkSceneSteps([file('bad',['opened'],never)]),/names the hook opened/);
  assert.deepEqual([...SCENE_HOOKS],['sceneHost','built']);
});

test('the listed files are loaded, and one that does not load is named while the rest take part',async()=>{
  const failures=[],modules={'/src/scene-steps/a.step.mjs':file('a',['sceneHost'],()=>({sceneHost:()=>({a:1})})).module};
  const steps=await loadSceneSteps({bind:bindingsFrom({}),failed:error=>failures.push(error.message),discover:async()=>['/src/scene-steps/a.step.mjs','/src/scene-steps/b.step.mjs'],
    load:async url=>{if(!modules[url])throw Error('Unexpected token');return modules[url];}});
  assert.deepEqual(steps.sceneHost({}),{a:1});assert.deepEqual(failures,['Scene step: /src/scene-steps/b.step.mjs did not load: Unexpected token']);
});

test('a listing that cannot be read is reported and the scene starts without steps',async()=>{
  for(const [discover,expected] of [[async()=>{throw Error('discovery HTTP 500');},/^Scene step: the step files could not be listed: discovery HTTP 500$/],[async()=>({}),/discovery did not list step files$/]]){
    const failures=[],options={};const steps=await loadSceneSteps({bind:bindingsFrom({}),failed:error=>failures.push(error.message),discover});
    assert.equal(steps.sceneHost(options),options);assert.equal(failures.length,1);assert.match(failures[0],expected);
  }
});

test('the listing is asked of the server and never cached',async()=>{
  const asked=[];const fetch=async(url,options)=>{asked.push([url,options]);return {ok:true,json:async()=>({modules:['/x.step.mjs']})};};
  assert.deepEqual(await discoverSceneSteps({fetch}),['/x.step.mjs']);assert.deepEqual(asked,[['/api/scene-steps',{cache:'no-store'}]]);
  await assert.rejects(discoverSceneSteps({fetch:async()=>({ok:false,status:500})}),/discovery HTTP 500/);
});

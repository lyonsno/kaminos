// kaminos-test: node
// What happens around the Workbench experiment entry is composed from wiring files
// (src/workbench-wiring/*.wiring.mjs). These tests drive the composer with plain objects.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {composeWorkbenchWiring,checkWorkbenchWiring,loadWorkbench,WIRING_HOOKS} from '../src/workbench-wiring/compose.mjs';
import {bindingsFrom} from '../src/workbench-host/compose.mjs';
import {snapshot} from '../src/workbench-host/contract.mjs';
import {readOwnerExperimentAddress} from '../src/owner-experiment-entry.mjs';

const WORKBENCH='http://localhost/index.html?workspace=workbench';
const addressed=(id,inputs={})=>WORKBENCH+'&experiment='+encodeURIComponent(id)+'&experiment_inputs='+encodeURIComponent(JSON.stringify(inputs));
// A location and a history that move together the way the browser's do on replaceState.
function browser(href){
  const location={};
  const go=value=>{const url=new URL(String(value),location.href);Object.assign(location,{href:url.href,search:url.search,hash:url.hash,origin:url.origin});};
  go(href);
  const history={state:null,replaced:[],replaceState(state,_title,value){this.state=state;this.replaced.push(String(value));go(value);}};
  return {location,history};
}
// The experiment entry's API, as far as the wiring uses it.
function experimentsApi({fail=null}={}){
  let open=null;const log=[];
  return {log,state:()=>({id:open}),async open(id,inputs,...rest){log.push(['open',id,inputs,...rest]);if(fail)throw Error(fail);open=id;}};
}
const file=(name,hooks,install,{needs=[],writes}={})=>({source:`/src/workbench-wiring/${name}.wiring.mjs`,module:{needs,...(writes?{writes}:{}),hooks,install}});
function compose(contributions,{href=WORKBENCH,page={},api=experimentsApi(),installed=true}={}){
  const {location,history}=browser(href);let experiments=installed?api:null;
  const entry={document:{},root:{},host:{},location,history,experiments:()=>experiments};
  const wiring=composeWorkbenchWiring({contributions,bind:bindingsFrom(page),entry});
  return {wiring,location,history,api,entry,install(){experiments=api;}};
}

test('with no wiring files a change rewrites the address and the first open is the addressed experiment',async()=>{
  const {wiring,location,history,api}=compose([],{href:addressed('fixture/owner',{size:2})});
  assert.equal(await wiring.firstOpen(),'fixture/owner');assert.deepEqual(api.log,[['open','fixture/owner',{size:2}]]);
  wiring.listeners.onChange({id:'other',inputs:{a:1},moduleUrl:'/x.mjs'});
  assert.deepEqual(readOwnerExperimentAddress(location),{id:'other',inputsText:'{"a":1}'});assert.equal(history.state,null);
  wiring.listeners.onChange({id:null,inputs:null});assert.equal(readOwnerExperimentAddress(location).id,null);assert.equal(location.href,WORKBENCH);
  const preset=compose([],{href:'http://localhost/index.html?settings_preset=vsp-1#scene=a.kaminos.json'});
  preset.wiring.listeners.onChange({id:'x',inputs:{}});
  assert.equal(new URL(preset.location.href).searchParams.has('experiment'),false,'a recipe page keeps the owner out of its query');
  assert.equal(new URLSearchParams(preset.location.hash.slice(1)).get('experiment'),'x');
  const none=compose([]);assert.equal(await none.wiring.firstOpen(),null);assert.deepEqual(none.api.log,[]);
  assert.equal(wiring.selected(()=>'placement'),'placement');assert.equal(wiring.selected(()=>undefined),undefined);
  wiring.listeners.onMounted({id:'other'},'context');await wiring.listeners.beforeClose({id:'other'});await wiring.installed();
});

test('every file’s change listener hears each change after the address is rewritten, in file order',()=>{
  const heard=[];
  const listener=name=>file(name,['changed'],(_page,entry)=>({changed(change,{rewritten}){heard.push([name,change.id,readOwnerExperimentAddress(entry.location).id,rewritten]);}}));
  const {wiring}=compose([listener('paint'),listener('library')]);
  wiring.listeners.onChange({id:'study',inputs:{}});wiring.listeners.onChange({id:null,inputs:null});
  assert.deepEqual(heard,[['library','study','study',true],['paint','study','study',true],['library',null,null,true],['paint',null,null,true]]);
});

test('any file may refuse the address rewrite; the other files are still asked and listeners still hear the change',()=>{
  const ran=[];let admitted=false;
  const {wiring,location,history}=compose([
    file('admission',['address'],()=>({address(){ran.push('admission');return admitted;}})),
    file('paint',['address','changed'],()=>({address(_change,{url}){ran.push('paint');url.searchParams.delete('paint');},changed(_change,{rewritten}){ran.push(['changed',rewritten]);}})),
  ],{href:WORKBENCH+'&paint=neural'});
  wiring.listeners.onChange({id:'study',inputs:{}});
  assert.deepEqual(history.replaced,[]);assert.equal(location.href,WORKBENCH+'&paint=neural');assert.deepEqual(ran,['admission','paint',['changed',false]]);
  admitted=true;ran.length=0;wiring.listeners.onChange({id:'study',inputs:{}});
  assert.deepEqual(ran,['admission','paint',['changed',true]]);assert.equal(readOwnerExperimentAddress(location).id,'study');assert.equal(new URL(location.href).searchParams.has('paint'),false);
});

test('a file may amend the rewritten address and add its own history state',()=>{
  const paint=file('paint',['address'],()=>({address(_change,{url,state}){url.searchParams.delete('paint');state.paintPanel='swatches';}}));
  const grist=file('grist',['address'],()=>({address({id,inputs},{url}){if(id==='grist-light'&&inputs?.camera)url.searchParams.delete('library_view');}}));
  const {wiring,location,history}=compose([paint,grist],{href:WORKBENCH+'&paint=neural&library_view=front'});
  history.state={kept:1};
  wiring.listeners.onChange({id:'grist-light',inputs:{camera:[0,1,2]}});
  const url=new URL(location.href);
  assert.deepEqual([url.searchParams.has('paint'),url.searchParams.has('library_view'),url.searchParams.get('experiment')],[false,false,'grist-light']);
  assert.deepEqual(history.state,{kept:1,paintPanel:'swatches'});
  const untouched=compose([grist]);const before={kept:2};untouched.history.state=before;untouched.wiring.listeners.onChange({id:'x',inputs:{}});
  assert.equal(untouched.history.state,before,'a file that adds no state leaves the history state as it was');
  const twice=compose([paint,file('studies',['address'],()=>({address(_change,{state}){state.paintPanel='studies';}}))]);
  assert.throws(()=>twice.wiring.listeners.onChange({id:'x',inputs:{}}),/Workbench wiring: \/src\/workbench-wiring\/paint\.wiring\.mjs and \/src\/workbench-wiring\/studies\.wiring\.mjs both set the history state key paintPanel/);
  assert.deepEqual(twice.history.replaced,[],'nothing is rewritten when two files disagree about one key');
});

test('one file may decide what the first open is',async()=>{
  const asked=[];
  const claim=file('paint',['firstOpen'],()=>({async firstOpen({id,inputsText,open}){asked.push([id,inputsText]);if(id==='paint')await open();}}));
  const study=compose([claim],{href:addressed('study',{n:1})});
  assert.equal(await study.wiring.firstOpen(),null,'the file chose to open nothing');assert.deepEqual(study.api.log,[]);
  const paint=compose([claim],{href:addressed('paint',{brush:3})});
  assert.equal(await paint.wiring.firstOpen(),'paint');assert.deepEqual(paint.api.log,[['open','paint',{brush:3}]],'open() is the addressed open');
  const bare=compose([claim]);await bare.wiring.firstOpen();
  assert.deepEqual(asked,[['study','{"n":1}'],['paint','{"brush":3}'],[null,'{}']],'the file is asked even when nothing is addressed');
});

test('two files claiming the first open is refused before either is installed, naming both',()=>{
  let installs=0;const claim=name=>file(name,['firstOpen'],()=>{installs++;return {firstOpen(){}};});
  assert.throws(()=>compose([claim('paint'),claim('library')]),
    /Workbench wiring: the first open is claimed by both \/src\/workbench-wiring\/library\.wiring\.mjs and \/src\/workbench-wiring\/paint\.wiring\.mjs; only one file may decide what it is/);
  assert.equal(installs,0);
  assert.throws(()=>checkWorkbenchWiring([claim('paint'),claim('library'),claim('studies')]),/claimed by both .*library\.wiring\.mjs and .*paint\.wiring\.mjs/);
});

test('any file may refuse the first open; then nothing opens and nothing is told that it opened',async()=>{
  let admitted=false;const told=[];
  const files=[
    file('admission',['allowFirstOpen'],()=>({allowFirstOpen:()=>admitted})),
    file('library',['firstOpened'],()=>({firstOpened({id}){told.push(['opened',id]);}})),
    file('paint',['firstOpen'],()=>({async firstOpen({open}){told.push('claim');await open();}})),
  ];
  const refused=compose(files,{href:addressed('study')});
  assert.equal(await refused.wiring.firstOpen(),undefined);assert.deepEqual(refused.api.log,[]);assert.deepEqual(told,[]);
  admitted=true;const allowed=compose(files,{href:addressed('study')});
  assert.equal(await allowed.wiring.firstOpen(),'study');assert.deepEqual(told,['claim',['opened','study']]);
});

test('firstOpened hears what is open after the first open, and not a first open that failed',async()=>{
  const told=[];const library=file('library',['firstOpened'],()=>({async firstOpened({id}){await null;told.push(id);}}));
  await compose([library],{href:addressed('study')}).wiring.firstOpen();await compose([library]).wiring.firstOpen();
  assert.deepEqual(told,['study',null]);
  const failing=compose([library],{href:addressed('study'),api:experimentsApi({fail:'Close authored water'})});
  await assert.rejects(failing.wiring.firstOpen(),/Close authored water/);assert.deepEqual(told,['study',null]);
});

test('firstOpenSettled hears every first open once it is over: made, refused or failed',async()=>{
  const told=[];
  const watch=file('watch',['firstOpened','firstOpenSettled'],()=>({firstOpened({id}){told.push(['opened',id]);},firstOpenSettled(outcome){told.push(['settled',outcome]);}}));
  await compose([watch],{href:addressed('study')}).wiring.firstOpen();
  assert.deepEqual(told.splice(0),[['opened','study'],['settled',{id:'study',refused:false}]]);
  await compose([watch]).wiring.firstOpen();
  assert.deepEqual(told.splice(0),[['opened',null],['settled',{id:null,refused:false}]]);
  const gate=file('gate',['allowFirstOpen'],()=>({allowFirstOpen:()=>false}));
  assert.equal(await compose([watch,gate],{href:addressed('study')}).wiring.firstOpen(),undefined);
  assert.deepEqual(told.splice(0),[['settled',{id:null,refused:true}]]);
  const failing=compose([watch],{href:addressed('study'),api:experimentsApi({fail:'Close authored water'})});
  await assert.rejects(failing.wiring.firstOpen(),/Close authored water/);
  assert.equal(told.length,1);assert.equal(told[0][0],'settled');assert.equal(told[0][1].refused,false);assert.equal(told[0][1].id,null);
  assert.match(told[0][1].error.message,/Close authored water/,'the failure is handed to the listener and still rejects');
});

test('installed runs once per file with the experiments, in file order, each awaited',async()=>{
  const order=[];
  const {wiring,api}=compose([
    file('paint',['installed'],()=>({installed(experiments){order.push(['paint',experiments===api]);}})),
    file('library',['installed'],()=>({async installed(experiments){order.push('library:start');await new Promise(resolve=>setImmediate(resolve));order.push(['library',experiments===api]);}})),
  ]);
  await wiring.installed();
  assert.deepEqual(order,['library:start',['library',true],['paint',true]]);
});

test('mount and close listeners from every file hear the experiment',async()=>{
  const heard=[];const study={id:'study'};
  const listener=(name,refuse=false)=>file(name,['mounted','beforeClose'],()=>({
    mounted(experiment,context){heard.push([name,'mounted',experiment===study,context]);},
    async beforeClose(experiment){await null;heard.push([name,'beforeClose',experiment===study]);if(refuse)throw Error('Finish the stroke first');},
  }));
  const {wiring}=compose([listener('studies'),listener('paint')]);
  wiring.listeners.onMounted(study,{panel:'swatches'});await wiring.listeners.beforeClose(study);
  assert.deepEqual(heard,[['paint','mounted',true,{panel:'swatches'}],['studies','mounted',true,{panel:'swatches'}],['paint','beforeClose',true],['studies','beforeClose',true]]);
  heard.length=0;const refusing=compose([listener('studies'),listener('paint',true)]);
  await assert.rejects(refusing.wiring.listeners.beforeClose(study),/Finish the stroke first/);
  assert.deepEqual(heard,[['paint','beforeClose',true]],'a file that refuses the close ends the asking');
});

test('the selected context is the first that is set: files before the placement selection, the placement, then files after',()=>{
  const answers={components:null,inspection:null,active:null};
  const {wiring}=compose([
    file('inspection',['selectedAfter'],()=>({selectedAfter:()=>answers.inspection})),
    file('components',['selectedBefore','selectedAfter'],()=>({selectedBefore:()=>answers.components,selectedAfter:()=>answers.active})),
  ]);
  assert.equal(wiring.selected(()=>undefined),null,'with nothing selected it is the last answer, as before ?? placement ?? after would give');
  answers.inspection=undefined;assert.equal(wiring.selected(()=>null),undefined);answers.inspection=null;
  const alone=compose([]).wiring;assert.equal(alone.selected(()=>null),null);assert.equal(alone.selected(()=>undefined),undefined,'with no files it is the placement’s own answer');
  const before=compose([file('components',['selectedBefore'],()=>({selectedBefore:()=>'unused'===answers.components?1:undefined}))]).wiring;
  assert.equal(before.selected(()=>null),null,'a file before the placement does not replace the placement’s answer when neither is set');
  answers.active='active';assert.equal(wiring.selected(()=>null),'active');
  answers.inspection='inspection';assert.equal(wiring.selected(()=>null),'active','after the placement, files answer in file order');
  assert.equal(wiring.selected(()=>'placement'),'placement');
  answers.components='components';assert.equal(wiring.selected(()=>'placement'),'components');
  answers.components=0;assert.equal(wiring.selected(()=>'placement'),0,'only null and undefined mean nothing selected');
});

test('needs and writes are the whole account of what a wiring file takes from the page',async()=>{
  const page={controls:{name:'controls'},draft:1};
  const reads=file('library',['changed'],p=>({changed(){return p.controls;}}));
  assert.throws(()=>compose([reads],{page}).wiring.listeners.onChange({id:'x',inputs:{}}),/Workbench wiring: \/src\/workbench-wiring\/library\.wiring\.mjs reads the page binding controls without naming it in needs/);
  const named=file('library',['installed'],p=>({installed(){p.draft=p.controls.name;}}),{needs:['controls'],writes:['draft']});
  await compose([named],{page}).wiring.installed();assert.equal(page.draft,'controls');
  const assigns=file('library',['installed'],p=>({installed(){p.draft=2;}}),{needs:['draft']});
  await assert.rejects(compose([assigns],{page}).wiring.installed(),/library\.wiring\.mjs assigns the page binding draft without naming it in writes/);
  assert.throws(()=>compose([file('library',[],()=>{},{needs:['missingThing']})],{page}),/Workbench wiring: \/src\/workbench-wiring\/library\.wiring\.mjs needs the page binding missingThing/);
});

// The page reaches a binding by evaluating its name, so an entry that is not one plain name cannot be reached.
for(const [what,entry,shown] of [['a path','a.b','"a.b"'],['a name with a dash','bad-name','"bad-name"'],['an empty string','','""'],['a reserved word','class','"class"'],['a number',123,'123'],['null',null,'null']])
  for(const list of ['needs','writes'])test(`${what} in ${list} is refused before any file is installed`,()=>{
    const installed=[];
    const sound=file('a-sound',[],()=>{installed.push('a-sound');},{needs:['controls']});
    const faulty=file('b-faulty',[],()=>{installed.push('b-faulty');},{needs:['controls'],writes:['draft'],[list]:['controls',entry]});
    const refusal=error=>error.message===`Workbench wiring: /src/workbench-wiring/b-faulty.wiring.mjs names ${shown}, which is not a binding name`;
    assert.throws(()=>checkWorkbenchWiring([sound,faulty]),refusal,'the check of a set of files says so');
    assert.throws(()=>compose([sound,faulty],{page:{controls:{},draft:1}}),refusal,'and so does the page');
    assert.deepEqual(installed,[]);
  });

test('a page binding that is not there is refused before any file is installed',()=>{
  const installed=[];
  assert.throws(()=>compose([file('a-sound',[],()=>{installed.push('a-sound');}),file('b-faulty',[],()=>{},{needs:['missingThing']})]),/b-faulty\.wiring\.mjs needs the page binding missingThing/);
  assert.deepEqual(installed,[]);
});

test('what a file declares and what it installs must be the same hooks',()=>{
  const at=/Workbench wiring: \/src\/workbench-wiring\/paint\.wiring\.mjs /;
  const refuses=(contribution,reason)=>{assert.throws(()=>compose([contribution]),error=>at.test(error.message)&&reason.test(error.message),String(reason));};
  refuses(file('paint',['changed'],()=>({})),/declares the hook changed but install\(\) does not provide it/);
  refuses(file('paint',['changed'],()=>({changed(){},mounted(){}})),/provides the hook mounted without declaring it in hooks/);
  refuses(file('paint',['changed'],()=>({changed:true})),/declares the hook changed but install\(\) does not provide it/);
  refuses(file('paint',['onChange'],()=>({onChange(){}})),/names the hook onChange, which the entry does not have/);
  refuses(file('paint',['changed','changed'],()=>({changed(){}})),/names the hook changed twice/);
  refuses({source:'/src/workbench-wiring/paint.wiring.mjs',module:{needs:[],hooks:[]}},/must export install\(page, entry\)/);
  refuses({source:'/src/workbench-wiring/paint.wiring.mjs',module:{hooks:[],install(){}}},/must export needs/);
  refuses({source:'/src/workbench-wiring/paint.wiring.mjs',module:{needs:[],install(){}}},/must export hooks/);
  refuses({source:'/src/workbench-wiring/paint.wiring.mjs',module:{needs:[],writes:'draft',hooks:[],install(){}}},/exports writes, which must be a list of page bindings/);
  assert.deepEqual([...WIRING_HOOKS].sort(),['address','allowFirstOpen','beforeClose','changed','firstOpen','firstOpenSettled','firstOpened','installed','mounted','selectedAfter','selectedBefore']);
});

test('a file with no hooks is a step that runs once when the entry is wired, with the host and a way to open',async()=>{
  let seen=null,calls=0;const api=experimentsApi();
  const made=compose([file('mechanisms',[],(page,entry)=>{calls++;seen=entry;})],{api,installed:false});
  assert.equal(calls,1);assert.deepEqual(Object.keys(seen).sort(),['document','experiments','history','host','location','open','root']);
  assert.equal(seen.host,made.entry.host);assert.equal(seen.experiments(),null,'the experiments are not installed yet');
  made.install();assert.equal(seen.experiments(),api);
  await seen.open('study',{n:1},'context');assert.deepEqual(api.log,[['open','study',{n:1},'context']]);
});

test('the check of a set of files says which hooks each takes and who claims the first open',()=>{
  const summary=checkWorkbenchWiring([
    file('paint',['address','firstOpen','changed'],()=>({})),
    file('library',['changed'],()=>({})),
  ]);
  assert.deepEqual(summary.files,['/src/workbench-wiring/library.wiring.mjs','/src/workbench-wiring/paint.wiring.mjs']);
  assert.deepEqual(summary.hooks.changed,['/src/workbench-wiring/library.wiring.mjs','/src/workbench-wiring/paint.wiring.mjs']);
  assert.deepEqual(summary.hooks.address,['/src/workbench-wiring/paint.wiring.mjs']);
  assert.equal(summary.firstOpen,'/src/workbench-wiring/paint.wiring.mjs');assert.equal(checkWorkbenchWiring([]).firstOpen,null);
});

test('loading discovers the host and the wiring together and installs wiring files with the composed host',async()=>{
  const capability={group:'scene',needs:['workingScene'],members:{objects:snapshot('the objects')},install:page=>({objects:()=>page.workingScene.objects})};
  let installedWith=null;
  const modules={'/src/workbench-host/scene.host.mjs':capability,'/src/workbench-wiring/library.wiring.mjs':{needs:[],hooks:[],install(_page,entry){installedWith=entry;}}};
  const bind=bindingsFrom({workingScene:{objects:['a']}}),{location,history}=browser(WORKBENCH);
  const api=experimentsApi(),entry={document:{},root:{},location,history,experiments:()=>api};
  const load=async url=>{if(!(url in modules))throw Error('no such module');return modules[url];};
  const loaded=await loadWorkbench({bind,entry,discoverHost:async()=>['/src/workbench-host/scene.host.mjs'],discoverWiring:async()=>['/src/workbench-wiring/library.wiring.mjs'],load});
  assert.deepEqual(loaded.host.scene.objects(),['a']);assert.equal(installedWith.host,loaded.host);assert.equal(typeof loaded.wiring.firstOpen,'function');
  const bare=await loadWorkbench({bind,entry,discoverHost:async()=>['/src/workbench-host/scene.host.mjs'],discoverWiring:async()=>[],load});
  assert.equal(await bare.wiring.firstOpen(),null,'no wiring files is an ordinary checkout');
  await assert.rejects(loadWorkbench({bind,entry,discoverHost:async()=>['/src/workbench-host/scene.host.mjs'],discoverWiring:async()=>['/src/workbench-wiring/gone.wiring.mjs'],load}),
    /Workbench wiring: \/src\/workbench-wiring\/gone\.wiring\.mjs did not load: no such module/);
  await assert.rejects(loadWorkbench({bind,entry,discoverHost:async()=>['/src/workbench-host/scene.host.mjs'],discoverWiring:async()=>({modules:[]}),load}),/Workbench wiring: discovery did not list wiring files/);
});

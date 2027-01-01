// kaminos-test: node
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {installOwnerExperimentEntry} from '../src/owner-experiment-entry.mjs';
// Observed contribution format; controlled host refuses an authored-water conflict.
function fixture(){
 const nodes=new Map();const node=key=>{if(!nodes.has(key))nodes.set(key,{value:'',textContent:'',listeners:{},addEventListener(k,f){this.listeners[k]=f;},replaceChildren(){}});return nodes.get(key);};
 const section={querySelector:node};return {nodes,document:{createElement:()=>section},root:{append(){}}};
}
for(const where of ['onOpen','factory'])test('failed '+where+' leaves chooser, address and actual entry empty',async()=>{
 const f=fixture(),changes=[],oldOption=globalThis.Option;globalThis.Option=class{constructor(text,value){this.text=text;this.value=value;}};
 try{
  const definition='data:text/javascript,'+encodeURIComponent(`export default {id:'refused',title:'Refused',create(){${where==='factory'?"throw Error('Close authored water');":"return {read(){return{};}};"}}}`);
  const entry=await installOwnerExperimentEntry({...f,host:{},discover:async()=>[{id:'refused',title:'Refused',moduleUrl:definition}],onOpen(){if(where==='onOpen')throw Error('Close authored water');},onChange:value=>changes.push(value)});
  const select=f.nodes.get('select');select.value='refused';await assert.rejects(entry.open('refused'),/Close authored water/);
  assert.equal(entry.state().id,null);assert.equal(select.value,'','A refused requested entry must not remain checkmarked');assert.equal(changes.at(-1)?.id,null,'Address must agree with absence of an effective entry');
 }finally{globalThis.Option=oldOption;}
});

test('refresh preserves running source, selected import failure is visible, and queue recovers',async()=>{
 const f=fixture(),oldOption=globalThis.Option,events=[];globalThis.Option=class{constructor(text,value){this.text=text;this.value=value;}};
 globalThis.__activationEvents=events;
 const moduleUrl='data:text/javascript,'+encodeURIComponent("export default {id:'good',title:'Good',create(){globalThis.__activationEvents.push('create');return {read:()=>({ok:true}),operations:{},dispose(){globalThis.__activationEvents.push('dispose');}}}};");
 const good={id:'good',title:'Good',moduleUrl},bad={id:'bad',title:'Bad',moduleUrl:'data:text/javascript,throw%20Error(%22broken%20neighbor%22)'};
 let catalogue=[good,bad],entry;
 try{
  entry=await installOwnerExperimentEntry({...f,host:{},discover:async()=>catalogue});
  assert.deepEqual(events,[]);await entry.open('good');
  catalogue=[bad,{moduleUrl:'/unregistered.mjs',error:'metadata missing'}];await entry.refresh();
  assert.equal(entry.state().moduleUrl,moduleUrl);assert.deepEqual(await entry.read(),{ok:true});assert.match(f.nodes.get('.owner-experiment-diagnostics').textContent,/metadata missing/);
  await assert.rejects(entry.open('bad'),/broken neighbor/);assert.equal(entry.state().id,null);assert.match(f.nodes.get('[role=status]').textContent,/broken neighbor/);assert.deepEqual(events,['create','dispose']);
  catalogue=[good];await entry.refresh();await entry.open('good');await entry.close();assert.deepEqual(events,['create','dispose','create','dispose']);
 }finally{await entry?.close();globalThis.Option=oldOption;delete globalThis.__activationEvents;}
});

test('close queued during lazy activation disposes the mounted instance before next open',async()=>{
 const f=fixture(),oldOption=globalThis.Option,events=[];globalThis.Option=class{};
 let release,started;globalThis.__activationWait=new Promise(resolve=>{release=resolve;});globalThis.__activationStarted=()=>started();globalThis.__activationEvents=events;
 const loading=new Promise(resolve=>{started=resolve;});
 const moduleUrl='data:text/javascript,'+encodeURIComponent("globalThis.__activationStarted();await globalThis.__activationWait;export default {id:'slow',title:'Slow',create(){globalThis.__activationEvents.push('create');return {read:()=>({ok:true}),operations:{},mount(){globalThis.__activationEvents.push('mount');},dispose(){globalThis.__activationEvents.push('dispose');}}}};");
 let entry;try{
  entry=await installOwnerExperimentEntry({...f,host:{},discover:async()=>[{id:'slow',title:'Slow',moduleUrl}]});const opening=entry.open('slow');await loading;
  const closing=entry.close();assert.deepEqual(events,[]);release();await opening;await closing;
  assert.deepEqual(events,['create','mount','dispose']);assert.equal(entry.state().id,null);
  await entry.open('slow');assert.deepEqual(events,['create','mount','dispose','create','mount']);
 }finally{release();await entry?.close();globalThis.Option=oldOption;delete globalThis.__activationWait;delete globalThis.__activationStarted;delete globalThis.__activationEvents;}
});

test('a change of study checkpoints the last live view before disposal and can refuse to discard a held lip',async()=>{
 const f=fixture(),oldOption=globalThis.Option,events=[];globalThis.Option=class{};
 const host={held:true,view:1};
 const moduleUrl='data:text/javascript,'+encodeURIComponent("export default {id:'peel',title:'Peel',create({host}){return {read:()=>({}),snapshotInputs(){if(host.held)throw Error('Release the edge');return {view:host.view};},operations:{},dispose(){host.view=0;}}}}");
 const entry=await installOwnerExperimentEntry({...f,host,discover:async()=>[{id:'peel',title:'Peel',moduleUrl}],
   beforeClose:current=>events.push(current.snapshotInputs())});
 try{
  await entry.open('peel');await assert.rejects(entry.open('peel'),/Release the edge/);
  assert.equal(entry.state().id,'peel');assert.equal(host.view,1);
  host.held=false;host.view=7;await entry.close();
  assert.deepEqual(events,[{view:7}]);assert.equal(host.view,0);
 }finally{globalThis.Option=oldOption;}
});

// Once it is let go the experiment is not open, however its disposal ends. Everything that names it has to agree:
// its panel, the chooser, and whoever keeps the address.
for(const [what,{act,message,status,onChange=()=>{}}] of Object.entries({
 'closed':{act:entry=>entry.close(),message:'cannot let go',status:''},
 'replaced by another':{act:entry=>entry.open('other'),message:'cannot let go',status:'cannot let go'},
 'closed, and announcing it throws too':{act:entry=>entry.close(),message:'cannot let go',status:'',onChange:change=>{if(!change.id)throw Error('two files set one key');}},
}))test('an experiment that throws while it is disposed is gone from the page when it is '+what,async()=>{
 const f=fixture(),oldOption=globalThis.Option,oldError=console.error,changes=[],reported=[];globalThis.Option=class{};console.error=(...args)=>reported.push(args);
 const shown=[],content=f.document.createElement().querySelector('.owner-experiment-content');content.replaceChildren=(...nodes)=>{shown.length=0;shown.push(...nodes);};
 const module=(id,dispose)=>({id,title:id,moduleUrl:'data:text/javascript,'+encodeURIComponent(`export default {id:'${id}',title:'${id}',create(){return {read:()=>({}),operations:{},mount({root}){root.replaceChildren('panel');},dispose(){${dispose}}};}}`)});
 try{
  const entry=await installOwnerExperimentEntry({...f,host:{},discover:async()=>[module('stuck',"throw Error('cannot let go');"),module('other','')],onChange(change){changes.push({id:change.id,panel:[...shown]});onChange(change);}});
  const select=f.nodes.get('select');await entry.open('stuck');assert.deepEqual(shown,['panel']);assert.equal(select.value,'stuck');
  await assert.rejects(act(entry),error=>error.message===message,'the reason still reaches whoever asked');
  assert.equal(entry.state().id,null);assert.deepEqual(shown,[],'its panel is gone');
  assert.equal(select.value,'','the chooser does not name it');
  assert.equal(f.nodes.get('[role=status]').textContent,status,'the status line does not say it is open');
  assert.deepEqual(changes,[{id:'stuck',panel:['panel']},{id:null,panel:[]}],'the address is told once, after the panel is gone');
  assert.equal(reported.length,what.includes('throws too')?1:0,'what the announcement threw is reported and not lost');
  await entry.open('other');assert.equal(entry.state().id,'other','another can be opened afterwards');
 }finally{globalThis.Option=oldOption;console.error=oldError;}
});

// kaminos-test: node
// The experiment entry tells its installer when an experiment is mounted and asks before one is closed.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as entryModule from '../src/owner-experiment-entry.mjs';
const {installOwnerExperimentEntry}=entryModule;

function fixture(){
 const nodes=new Map();const node=key=>{if(!nodes.has(key))nodes.set(key,{value:'',textContent:'',listeners:{},addEventListener(k,f){this.listeners[k]=f;},replaceChildren(){}});return nodes.get(key);};
 const section={querySelector:node};return {nodes,document:{createElement:()=>section},root:{append(){}}};
}
// Experiments that record their own lifecycle in globalThis.__entryEvents, as data: modules like the ones the entry imports.
const experiment=(id,{mount='',create=''}={})=>({id,title:id,moduleUrl:'data:text/javascript,'+encodeURIComponent(
 `export default {id:'${id}',title:'${id}',create(){${create}return {read:()=>({id:'${id}'}),operations:{},mount(){globalThis.__entryEvents.push('mount ${id}');${mount}},dispose(){globalThis.__entryEvents.push('dispose ${id}');}};}};`)});
async function withEntry(options,run,definitions=[experiment('good'),experiment('other')]){
 const f=fixture(),events=[],oldOption=globalThis.Option;globalThis.Option=class{constructor(text,value){this.text=text;this.value=value;}};globalThis.__entryEvents=events;
 let entry;
 try{entry=await installOwnerExperimentEntry({...f,host:{},discover:async()=>definitions,...options(events,f)});await run({entry,events,select:f.nodes.get('select'),status:f.nodes.get('[role=status]')});}
 finally{try{await entry?.close();}catch{}globalThis.Option=oldOption;delete globalThis.__entryEvents;}
}

test('onMounted hears each experiment once it is mounted and shown, with what open() was given, before the change is announced',()=>withEntry(
 (events,f)=>({onMounted(study,context){events.push(['mounted',study.id,context,f.nodes.get('select').value]);},onChange(change){events.push(['change',change.id]);}}),
 async({entry,events})=>{
  await entry.open('good',{size:1},{panel:'swatches'});
  assert.deepEqual(events,['mount good',['mounted','good',{panel:'swatches'},'good'],['change','good']]);
  events.length=0;await entry.open('other');
  assert.deepEqual(events,['dispose good','mount other',['mounted','other',undefined,'other'],['change','other']]);
 }));

test('inputs an experiment announces while it opens are the ones the open is announced with',()=>withEntry(
 events=>({onChange(change){events.push(['change',change.id,change.inputs]);}}),
 async({entry,events})=>{
  await entry.open('settles',{size:1});
  assert.deepEqual(events.filter(event=>event[0]==='change'),[['change','settles',{size:2}],['change','settles',{size:2}]],'the address must not go back to what was asked for');
  events.length=0;await entry.open('good',{size:3});
  assert.deepEqual(events.filter(event=>event[0]==='change'),[['change','good',{size:3}]],'an experiment that announces nothing keeps what it was given');
 },[experiment('good'),experiment('settles',{create:'const {updateInputs}=arguments[0];',mount:'updateInputs({size:2});'})]));

test('beforeClose is asked, and awaited, before an open experiment is disposed by close or by opening another',()=>withEntry(
 events=>({async beforeClose(study){events.push('asking '+study.id);await new Promise(resolve=>setImmediate(resolve));events.push('asked '+study.id);}}),
 async({entry,events})=>{
  await entry.open('good');events.length=0;await entry.open('other');
  assert.deepEqual(events,['asking good','asked good','dispose good','mount other']);
  events.length=0;await entry.close();assert.deepEqual(events,['asking other','asked other','dispose other']);
  events.length=0;await entry.close();assert.deepEqual(events,[],'with nothing open there is nothing to ask');
 }));

test('a beforeClose that throws refuses the close: the experiment stays open and the chooser and address still say so',()=>{
 let refuse=true;
 return withEntry(
  events=>({beforeClose(){if(refuse)throw Error('Finish the stroke first');},onChange(change){events.push(['change',change.id]);}}),
  async({entry,events,select,status})=>{
   await entry.open('good');events.length=0;
   select.value='';await assert.rejects(entry.close(),/Finish the stroke first/);
   assert.equal(entry.state().id,'good');assert.equal(select.value,'good','the chooser goes back to the experiment that is still open');
   assert.equal(status.textContent,'good','whoever asked for the close is told by the rejection; the status line is the chooser’s to write');assert.deepEqual(events,[],'nothing was disposed and no change was announced');
   select.value='other';await assert.rejects(entry.open('other'),/Finish the stroke first/);
   assert.equal(entry.state().id,'good');assert.equal(select.value,'good');assert.deepEqual(events,[]);
   assert.match(status.textContent,/Finish the stroke first/,'an open that could not close what was open says why, as every failed open does');
   select.value='';select.listeners.change();await new Promise(resolve=>setImmediate(resolve));
   assert.match(status.textContent,/Finish the stroke first/,'a close refused from the chooser is shown beside it');assert.equal(select.value,'good');
   assert.deepEqual(await entry.read(),{id:'good'});
   refuse=false;await entry.open('other');assert.deepEqual(events,['dispose good','mount other',['change','other']]);
  });
});

test('beforeClose is not asked about an experiment whose open failed',()=>withEntry(
 events=>({beforeClose(study){events.push('asking '+study.id);}}),
 async({entry,events})=>{
  await assert.rejects(entry.open('broken'),/mount refused/);
  assert.deepEqual(events,['mount broken','dispose broken']);assert.equal(entry.state().id,null);
 },[experiment('broken',{mount:"throw Error('mount refused');"})]));

// onChange rewrites the address through whatever wiring files are there, and any of them may throw. A failed
// open still has to leave nothing open, say why in the status line, and reject with what went wrong first.
for(const [what,{definition,onChange=()=>{},message,heard}] of Object.entries({
 'onChange throws when the experiment is announced, and again while the failed open is undone':{
  definition:experiment('loud'),onChange:change=>{throw Error(change.id?'two files set one key':'the clean-up threw too');},message:'two files set one key',heard:['mount loud','dispose loud']},
 'the mount throws first and onChange throws while the failed open is undone':{
  definition:experiment('loud',{mount:"throw Error('mount refused');"}),onChange:()=>{throw Error('two files set one key');},message:'mount refused',heard:['mount loud','dispose loud']},
 'the mount throws first and the experiment’s own disposal throws after it':{
  definition:{id:'loud',title:'loud',moduleUrl:'data:text/javascript,'+encodeURIComponent("export default {id:'loud',title:'loud',create(){return {read(){},operations:{},mount(){throw Error('mount refused');},dispose(){globalThis.__entryEvents.push('dispose loud');throw Error('disposal threw');}};}};")},message:'mount refused',heard:['dispose loud']},
}))test('a failed open keeps its first error when '+what,()=>{
 const told=[],oldError=console.error;console.error=(...args)=>told.push(args);
 return withEntry(
  ()=>({onChange(change){told.push(change.id);onChange(change);}}),
  async({entry,events,select,status})=>{
   select.value='loud';await assert.rejects(entry.open('loud'),error=>error.message===message);
   assert.equal(entry.state().id,null);assert.equal(select.value,'','the chooser does not name an experiment that is not open');
   assert.equal(status.textContent,message,'the status line says what went wrong, not what was being opened');
   assert.deepEqual(events,heard);assert.ok(told.includes(null),'the address is still told that nothing is open');
   assert.ok(told.some(args=>Array.isArray(args)&&args.some(arg=>/threw|two files/.test(arg?.message??''))),'what the clean-up threw is reported and not lost');
  },[definition]).finally(()=>{console.error=oldError;});
});

test('discovery defaults to the Workbench catalogue',async()=>{
 const asked=[];
 const fetch=async(url,options)=>{asked.push([url,options]);return {ok:true,json:async()=>({experiments:[experiment('good')]})};};
 assert.deepEqual((await entryModule.discoverOwnerExperiments({fetch})).map(item=>item.id),['good']);
 assert.deepEqual(asked,[['/api/workbench-experiments',{cache:'no-store'}]]);
 await assert.rejects(entryModule.discoverOwnerExperiments({fetch:async()=>({ok:false,status:500})}),/Experiment discovery HTTP 500/);
 const f=fixture(),oldOption=globalThis.Option,oldFetch=globalThis.fetch;globalThis.Option=class{constructor(text,value){this.text=text;this.value=value;}};globalThis.fetch=fetch;
 try{const entry=await installOwnerExperimentEntry({...f,host:{}});assert.deepEqual(entry.list().map(item=>item.id),['good']);}
 finally{globalThis.Option=oldOption;globalThis.fetch=oldFetch;}
});

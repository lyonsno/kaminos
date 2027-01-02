// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createSceneWorkerWorkbenchHost,workerWorkbenchHostAvailability} from '../src/scene-worker-workbench-host.mjs';

test('actual worker entry mounts the shared drawer before its header can use the legacy tab fallback',async()=>{
 const source=await readFile(new URL('../src/scene-worker-page-entry.mjs',import.meta.url),'utf8');
 const entry=source.replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
 let opened=null,installedHost=null;const assets={open(mode){opened=mode;},close(){},panel:()=>({open:false,mode:'browse'})};let generationReads=0;let mounted=0,started=0,addMenu=0;const tab={dataset:{tab:'generate'},classList:{toggle(){}},addEventListener(_type,fn){this.click=fn;}};
 const phases=[];let onProgress;
 const owner={read:()=>({ui:null}),image:{refresh:async()=>{generationReads++;}},editor:{edits:{},select(){}},start:async()=>{started++;assert.equal(phases.at(-1),'Starting scene worker');onProgress({value:{phase:'Preparing lighting meshes'}});onProgress({value:{ui:{loading:{}}}});assert.equal(phases.at(-1),'Preparing lighting meshes');},frameSelected(){}};
 const doc={createElement:()=>({before(){}}),querySelector:()=>({before(){}}),body:{classList:{add(){}}},getElementById:()=>({addEventListener(){},before(){}}),querySelectorAll:selector=>selector==='.tab'?[tab]:[]};
 const win={kaminosStartup:{phase:label=>phases.push(label)},location:{hash:'',search:''},addEventListener(){}};
 const dependencies={mountWorkerGridEditor:()=>({dispose(){}}),createSceneWorkerWorkbenchHost,installOwnerExperimentEntry:async({host})=>{installedHost=host;return {};},readOwnerExperimentAddress:()=>({}),installWorkerPlacement(){},mountSceneWorkerPage:options=>{onProgress=options.onProgress;return owner;},createUserPreferences:()=>({load:async()=>null}),
  initializeVolumeCockpitLayout:async()=>{assert.equal(phases.at(-1),'Building editor layout');return {};},installAuthoringWorkspace:()=>({setWorkbenchInspector(){}}),
  installWorkerAddMenu:({owner:actual,assets:drawer})=>{
   assert.equal(actual,owner);assert.equal(drawer,assets);assert.equal(started,0);addMenu++;return {dispose(){}};
  },
  installSceneWorkerAssetsDrawer:({owner:actual})=>{assert.equal(actual,owner);mounted++;return assets;},
  settleStartupVeil:(_doc,promise)=>promise,THREE:{},OrbitControls:function(){},installSceneNavigation(){},frameBox(){}};
 const start=new Function(...Object.keys(dependencies),entry+';return startSceneWorkerPage;')(...Object.values(dependencies));
 await start({document:doc,window:win});
 assert.equal(addMenu,1);
 assert.equal(generationReads,0,"scene startup must leave generation idle");
 assert.equal(mounted,1,'the actual worker page must install its shared Assets/Generate drawer');
 assert.equal(win.kaminosAssets,assets);assert.equal(started,1);
 assert.equal(workerWorkbenchHostAvailability(installedHost)['fire.read']?.available,true);
 tab.click();assert.equal(opened,'generate','legacy Workbench Generate must reach the shared bottom drawer too');
});

function mountImageConsumer({requestFailure=false}={}){return readFile(new URL('../src/scene-worker-assets-page.mjs',import.meta.url),'utf8').then(source=>{
 const notices=[],entry={kind:'image',name:'new-basin.png',source:'/api/read?root=image-inbox&path=new-basin.png'};
 const state={roots:[],root:'image-inbox',path:'',entries:[],results:[],selected:null,loading:false,adding:false,error:null};
 const owner={editor:{edits:{}},read:()=>({ui:{objects:[]}}),image:{run:async()=>entry,retryOutput:async()=>entry,retryPersistence:async()=>entry,read:()=>({outputs:[]}),subscribe(){},busy:()=>false},
 page:{request:(operation,input)=>({completion:requestFailure?Promise.reject(Error('selection transport unavailable')):Promise.resolve({output:{revision:1,state:{...state,selected:input.entry}}})})}};
 const dependencies={installAuthoringAssets:()=>({render(){},state:()=>({open:false}),open(){},close(){}}),installBrowseLayout:()=>({render(){}})};
 const mount=new Function(...Object.keys(dependencies),source.replace(/^import .*;\n/gm,'').replace(/^export /gm,'')+';return installSceneWorkerAssetsDrawer;')(...Object.values(dependencies));
 const assets=mount({document:{},owner,report:message=>notices.push(message)});return {assets,imageControls:assets.images,entry,notices};
});}
test('saved image completion and save retries select the actual saved entry for the shared preview',async()=>{
 for(const operation of ['run','retryOutput','retryPersistence']){const f=await mountImageConsumer();assert.deepEqual(await f.imageControls[operation]({}),f.entry);assert.deepEqual(f.assets.read({selectionOnly:true}).selected,f.entry);}
});
test('selection failure after saving preserves the saved outcome and reports the presentation problem',async()=>{
 const f=await mountImageConsumer({requestFailure:true});assert.deepEqual(await f.imageControls.run({}),f.entry);assert.match(f.notices.join(' '),/saved.*selection/i);
});

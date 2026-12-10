import {installAuthoringAssets,assetSource,assetWithheld} from './authoring-assets.mjs';
import {installBrowseLayout} from './authoring-browse-layout.mjs';

export function createSceneWorkerAssetsController({page,importAsset,mesh,changed=()=>{},report=()=>{}}){
 let state={roots:[],root:'generated-meshes',path:'',entries:[],selected:null,preparation:null,loading:false,adding:false,error:null,results:[]},revision=-1,pending=0,adding=false,insertion=null;
 const retained=new Map();
 const keep=entry=>{if(entry?.source)retained.set(entry.source,{...entry,kind:entry.kind??'mesh',label:entry.label??entry.name});return entry;};
 const read=options=>{for(const entry of mesh?.read().results??[])keep(entry);return options?.selectionOnly?{selected:state.selected}:{...state,results:[...new Map([...state.results,...retained.values()].map(entry=>[entry.source,entry])).values()],loading:state.loading||pending>0,adding,insertion};};
 const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
 const optionalString=value=>value==null||typeof value==='string';
 function validSelected(value){return value===null||(record(value)&&(value.generation==null||(record(value.generation)&&optionalString(value.generation.runId)&&optionalString(value.generation.route))));}
 function validPreparation(value){return value==null||(record(value)&&(value.status!=='complete'||(record(value.value)&&record(value.value.prepared)&&typeof value.value.prepared.source==='string')));}
 function validState(value){
  return record(value)&&Array.isArray(value.roots)&&value.roots.every(root=>record(root)&&typeof root.id==='string')
   &&Array.isArray(value.entries)&&value.entries.every(entry=>record(entry)&&(value.root!=='agent-work'||(record(entry.agent)&&typeof entry.agent.id==='string')))
   &&Array.isArray(value.results)&&value.results.every(record)&&validSelected(value.selected)&&validPreparation(value.preparation)
   &&typeof value.root==='string'&&typeof value.path==='string'&&typeof value.loading==='boolean'&&typeof value.adding==='boolean'
   &&(value.error===null||typeof value.error==='string');
 }
 function notify(){try{changed(read());}catch(error){state={...state,error:'Asset drawer presentation failed: '+String(error?.message??error)};try{report(state.error);}catch{/* reporting cannot prevent recovery either */}}}

 async function call(operation,input,options,output=false){
  pending++;
  try{notify();const reply=await page.request(operation,input,options).completion;const value=reply.output?.value??reply.output;
   if(!Number.isInteger(value?.revision)||!validState(value.state))throw Error('Worker asset response did not contain its catalog state');
   if(value.revision>=revision){revision=value.revision;state=value.state;}
   return output?value:!state.error;
  }catch(error){state={...state,error:error.message};throw error;}
  finally{pending--;notify();}
 }
 async function add(entry=state.selected){
  if(adding)throw Error('An asset is already being added');
  if(!['mesh','surface'].includes(entry?.kind))throw Error('Choose a 3D asset to add');
  if(assetWithheld(entry))throw Error(entry.visibility.reason||'Asset awaiting further review.');
  if(typeof importAsset!=='function')throw Error('Scene asset insertion is not yet connected');
  const selected=structuredClone(entry),source=selected.source??assetSource(selected.root??selected.root_id,selected.path);
  const assetOrigin={...(selected.assetOrigin??{}),...(selected.root_id?{root_id:selected.root_id}:{}),...(selected.sha256?{sha256:selected.sha256}:{}),...(selected.provenance?{provenance:selected.provenance}:{})};
  adding=true;insertion={status:'pending',source};state={...state,error:null};notify();
  try{const result=await importAsset({source,fileName:selected.name,label:selected.label??selected.name,generation:selected.generation,assetOrigin});
   if(result?.mutationApplied!==true||typeof result.objectId!=='string'||!result.objectId)throw Object.assign(Error('Could not confirm scene insertion; inspect the scene before retrying Add'),{mutationApplied:null});
   insertion={status:'applied',source,objectId:result.objectId};return result;
  }catch(error){insertion={status:error.mutationApplied===true?'applied':error.mutationApplied===null?'unknown':'failed',source,error:error.message};state={...state,error:error.message};throw error;}
  finally{adding=false;notify();}
 }
 return {read,ensure:()=>call('assets.ensure'),refresh:()=>call('assets.refresh'),browse:(root,path='')=>call('assets.browse',{root,path}),select:entry=>call('assets.select',{entry}),
  add,async upload(file){const bytes=await file.arrayBuffer(),value=await call('assets.upload',{file:{name:file.name,type:file.type,bytes}},{transfer:[bytes]},true);
   if(value.entry?.kind==='mesh'&&state.selected?.source===value.entry.source)await add(value.entry);return value.entry;},
  async generate(){
   const selected=structuredClone(state.selected);if(selected?.kind!=='image')throw Error('Choose a source image first');if(assetWithheld(selected))throw Error(selected.visibility.reason||'Asset awaiting further review.');
   if(!mesh)throw Error('Mesh generation is not connected');
   state={...state,error:null};notify();
   try{return keep(await mesh.run({...selected,source:selected.source||assetSource(selected.root??selected.root_id,selected.path)}));}
   catch(error){state={...state,error:error.message};throw error;}finally{notify();}
  },
  async recover(){if(!mesh)throw Error('Mesh generation is not connected');state={...state,error:null};notify();try{return keep(await mesh.retryPersistence());}catch(error){state={...state,error:error.message};throw error;}finally{notify();}},
  generation:()=>mesh?.read()??({status:'unavailable',error:'Mesh generation is not yet connected to this worker preview.'}),
  preparesInput:()=>mesh?.preparesInput===true,stop:()=>mesh?.stop()??false};
}

export function installSceneWorkerAssetsDrawer({document,owner,report=()=>{},whenActive=()=>Promise.resolve()}){
 let ui,imageUi,layout,browse,generation;
 const render=()=>{ui?.render(controller.read());imageUi?.render();layout?.render();browse?.render(controller.read());};
 const canAdd=typeof owner.editor.importAsset==='function';
 const controller=createSceneWorkerAssetsController({page:owner.page,mesh:owner.mesh,importAsset:canAdd?input=>owner.editor.importAsset(input):undefined,changed:render,report});
 const reason=owner.mesh?null:'Mesh generation is not yet connected to this worker preview.';
 ui=installAuthoringAssets({document,controller,edits:owner.editor.edits,
  onGenerate:()=>{void ensureGeneration().catch(error=>report('Generate unavailable: '+error.message));},
  capabilities:{add:canAdd,upload:true,meshHistory:false,meshPreviews:false,meshUnavailableReason:reason}});
 const selectSaved=async entry=>{
  if(entry)try{await controller.select({...entry,kind:'image'});}catch(error){report('Image saved; selection unavailable: '+error.message);}
  return entry;
 };
 const images={...owner.image,run:async input=>selectSaved(await owner.image.run(input)),retryOutput:async id=>selectSaved(await owner.image.retryOutput(id)),retryPersistence:async()=>selectSaved(await owner.image.retryPersistence())};
 function ensureGeneration(){
  generation??=(async()=>{
   const pane=document.getElementById('asset-generate');
   pane.setAttribute('aria-busy','true');
   pane.dataset.loadMessage='Opening Generate…';
   const [{installKleinImageGeneration},{installGenerateLayout}]=await Promise.all([
    import('./authoring-image-generation-ui.mjs'),import('./authoring-generate-layout.mjs'),whenActive()
   ]);
   imageUi??=installKleinImageGeneration({document,controller:images,assets:controller,meshBusy:()=>owner.mesh?.busy()??false});
   layout??=installGenerateLayout({document,selected:()=>controller.read({selectionOnly:true}).selected,imageState:()=>owner.image.read(),meshModel:owner.mesh?()=>'trellis-page':undefined,meshUnavailableReason:reason});
   delete pane.dataset.loadMessage;
   pane.removeAttribute('aria-busy');
   const statuses=await Promise.allSettled([owner.image.refresh(),owner.mesh?.refresh()]);
   const errors=statuses.flatMap((result,index)=>result.status==='rejected'
    ?[(index===0?'Image':'Mesh')+' status unavailable: '+result.reason.message]:[]);
   if(errors.length){generation=null;report(errors.join('. '));}
   render();
  })().catch(error=>{
   generation=null;
   const pane=document.getElementById('asset-generate');
   pane.removeAttribute('aria-busy');
   pane.dataset.loadMessage='Could not open Generate. Select Generate to retry. '+error.message;
   throw error;
  });
  return generation;
 }
 browse=installBrowseLayout({document,controller,inScene:()=>new Set((owner.read().ui?.objects??[]).map(row=>row.source)),open:mode=>ui.open(mode),canAdd});
 owner.image.subscribe(render);owner.mesh?.subscribe(render);render();
 const open=mode=>{
  const catalog=ui.open(mode);
  // setMode also fires for the drawer tabs. Public callers awaiting open()
  // can use the installed controls immediately, including with a selected image.
  const result=mode==='generate'?Promise.all([catalog,ensureGeneration()]).then(([value])=>value):catalog;
  Promise.resolve(result).catch(()=>{}); // The mode callback reports loading errors for UI callers.
  return result;
 };
 return Object.freeze({...controller,open,close:()=>ui.close(),panel:()=>ui.state(),images});
}

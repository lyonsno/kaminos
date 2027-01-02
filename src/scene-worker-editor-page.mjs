import {isSceneShortcutTarget} from './scene-shortcuts.mjs';
import {createSelectionChoices} from './scene-selection.mjs';
import {bindOutlineChoice} from './scene-hierarchy-interaction.mjs';
import {buildSceneOutline,visibleOutlineRows} from './scene-outline-tree.mjs';
import {promptForFileName,sanitizeFileStem} from './scene-file-names.mjs';
import {savedSceneLocation} from './scene-authoring.mjs';
import {createSceneWorkerMaterialInspector} from './scene-worker-material-page.mjs';
import {createSceneWorkerFireInspector} from './scene-worker-fire-page.mjs';

// The existing editor DOM renders a worker projection. No Three roots, GPU
// resources, file parsing or canonical document construction live on the page.
export function mountSceneWorkerEditor({document,window,page,readCamera,readUi,readPlacement=()=>null,report=()=>{},requestFileName=promptForFileName}){
 const list=document.getElementById('scene-object-list'),empty=document.getElementById('scene-object-empty');
 const inspector=document.getElementById('transform-inspector'),fields=document.getElementById('transform-inspector-fields'),none=document.getElementById('transform-inspector-empty');
 const inputs=[...document.querySelectorAll('[data-transform-field]')],collapsed=new Set(),stops=[];
 const displayedFields=new WeakMap();
 const particleQualityHost=document.getElementById('selected-flame-fields')?document.createElement('div'):null;
 let closed=false,pending=0,gesturePending=0,materialInspector=null,fireInspector=null;const historyListeners=new Set();
 let pendingPose=null,barrier=null,pendingView=null,sceneGeneration=0;
 // A scene update supplies bounds. Only a choice can say whether the
 // user obtained the target they asked for.
 let projection=null;
 const choices=createSelectionChoices(),targetAvailable=choices.available;
 function trackProjection(done){
  projection=done;
  const clear=()=>{if(projection===done)projection=null;};
  done.then(clear,clear);
  return done;
 }
 function call(name,input,options){
  // Exact choices (including the emitter inspector) can wait behind
  // history or placement. Bind to the document at activation.
  if(name==='scene.select')return choose(name,{...input,sceneGeneration:readUi()?.sceneGeneration??null});
  const done=send(name,input,options);
  return options?.readOnly?done:trackProjection(done);
 }
 const send=async(name,input,{gesture=false,readOnly=false,after=barrier}={})=>{
  const generation=sceneGeneration;
  // The original caller handles a rejected choice. Later commands only
  // depend on it having finished.
  if(after)await after.done.catch(()=>{});
  if(closed||generation!==sceneGeneration)throw Error('Scene editor is closed');
  if(!readOnly){if(gesture)gesturePending++;else pending++;render(readUi());}
  let request;
  try{
   const settlement=readPlacement()?.settled();
   if(settlement){
    await settlement;
    if(closed||generation!==sceneGeneration)throw Error('Scene editor is closed');
   }
   if(typeof input==='function'){
    input=input();
    if(!input)return;
   }
   request=page.request(name,input);
   const reply=await request.completion;
   return reply.output?.value??reply.output;
  }
  catch(error){
   if(typeof request?.requestId==='string')error.requestId=request.requestId;
   if(error.workerResult?.output?.mutationApplied===true)error.mutationApplied=true;
   if(error.mutationApplied===true)try{await page.request('scene.editorState').completion;}catch(cause){error.reconciliationError=cause;}
   throw error;
  }finally{if(!readOnly){if(gesture)gesturePending--;else pending--;render(readUi());}}
 };
 // Register an edit in the input handler, before a following frame or pick.
 async function run(action,prefix=''){
  try{return await action();}
  catch(error){report(prefix+(error.mutationApplied===true?'Change applied; ':'')+error.message);render(readUi());}
 }
 function listen(target,type,fn,options){target?.addEventListener(type,fn,options);stops.push(()=>target?.removeEventListener(type,fn,options));}
 // A shortcut belongs to the most recent choice, frame or history step.
 // Confirmation pins it there even if the user makes another choice.
 function expectPose(request){
  const generation=sceneGeneration,choice=choices.current;
  pendingPose?.placement?.cancel();
  const pose={};
  pendingPose=pose;
  pose.done=trackProjection((async()=>{
   try{
    const result=await request;
    if(choice)await choice.settled;
    if(result&&targetAvailable(choice)&&!closed&&generation===sceneGeneration){
     // The selection already succeeded. A later placement can fail on
     // its own, for example Duplicate on a multi-selection.
     try{pose.placement?.accept();}catch(error){report(error.message);}
    }
    return result;
   }finally{
    pose.placement?.cancel();
    if(pose===pendingPose)pendingPose=null;
    if(pose===barrier)barrier=null;
   }
  })());
  return pose;
 }
 function choose(name,input,extend=false){
  const previous=choices.current,choice=choices.begin();
  choice.generation=readUi()?.sceneGeneration;
  const request=send(name,input);
  choice.settled=request.catch(()=>null).then(async result=>{
   const miss=extend&&result?.pickedId===null;
   if(miss&&previous)await previous.settled;
   choices.finish(choice,!!result&&!choice.stale&&(!miss||targetAvailable(previous)));
   if(!closed)render(readUi());
  });
  const {done}=expectPose(request);
  if(name==='scene.select')return done;
  return run(()=>done,name==='scene.pick'?'Selection: ':'');
 }
 // History both consumes and supplies a pose. A later G must start from
 // the replayed state, including when Undo changes the selected object.
 function replay(name){
  const choice=choices.current;
  const generation=readUi()?.sceneGeneration;
  const request=send(name,undefined,{after:pendingPose??barrier}).then(result=>{
   if(choice&&result?.changed&&generation===result.ui?.sceneGeneration){
    choices.replay(choice,result.previousSelection,result.ui?.selection);
    if(!closed)render(readUi());
   }
   return result;
  });
  barrier=expectPose(request);
  return barrier.done;
 }
 // Only a frame waiting for authored bounds delays navigation. A physical
 // click captures the drawn camera separately at pointer release.
 function withView(action){
  if(pendingView)pendingView.push(action);
  else action();
 }
 function withSceneBounds(frame){
  const edit=projection,choice=choices.current,generation=sceneGeneration;
  if(!edit&&!readPlacement()?.settled())return frame();
  const actions=[];
  pendingView=actions;
  async function apply(){
   // A frame ends the interval in which a shortcut can attach to the
   // previous choice. Only a placement confirmed before F can start here.
   if(choice)await choice.settled;
   let accepted=true;
   try{if(edit)await edit;}
   catch{accepted=false;} // The original command reports the error.
   if(closed||generation!==sceneGeneration)return false;
   const settlement=readPlacement()?.settled();
   if(settlement)await settlement;
   if(closed||generation!==sceneGeneration)return false;
   if(pendingView===actions)pendingView=null;
   if(accepted&&targetAvailable(choice))frame();
   for(const action of actions)action();
   return accepted;
  }
  const pose=expectPose(apply());
  barrier=pose;
  void run(()=>pose.done);
  return true;
 }
 // A held or retired page may return with a different worker. Discard
 // its pending input and invalidate commands still waiting to be sent.
 function clearInteraction(){
  sceneGeneration++;projection=pendingView=null;
  if(choices.current)choices.current.stale=true;
  pendingPose?.placement?.cancel();barrier?.placement?.cancel();
  pendingPose=barrier=null;
 }
 // A status or history update retains the last object projection. Keep
 // its rows (and keyboard focus) until the outliner actually changes.
 let outline=null,objectRows,byId=new Map();
 function render(ui){
  if(closed)return;
  const objects=ui?.objects??[],selection=ui?.selection??{ids:[],activeId:null};
  if(choices.current&&ui&&ui.sceneGeneration!==choices.current.generation)choices.current.stale=true;
  if(empty)empty.style.display=objects.length?'none':'';
  if(objectRows!==objects){
   objectRows=objects;byId=new Map(objects.map(row=>[row.id,row]));
  }
  if(list&&(!outline||outline.objects!==objects||outline.groups!==ui?.groups||outline.fields!==ui?.fields||outline.selection!==selection)){
   outline={objects,groups:ui?.groups,fields:ui?.fields,selection};
   const byKind={object:byId,group:new Map(ui?.groups?.map(row=>[row.id,row])),field:new Map(ui?.fields?.map(row=>[row.id,row]))};
   const selectedIds=new Set(selection.ids);
   list.replaceChildren();
   for(const row of visibleOutlineRows(buildSceneOutline({objects,groups:ui?.groups??[],fields:ui?.fields??[],emitterFields:{'flame-emitter':'flame-field','local-liquid-emitter':'water-field'}}),collapsed)){
    const id=row.kind==='group'?'@group:'+row.id:row.id;
    const record=byKind[row.kind].get(row.id);
    const item=document.createElement('div');item.className='scene-object-row'+(selection.activeId===id?' active':selectedIds.has(id)?' selected':'');item.dataset.sceneWorkerItemId=id;if(row.kind==='object')item.dataset.sceneObjectId=id;else if(row.kind==='group')item.dataset.sceneGroupId=row.id;item.tabIndex=0;item.setAttribute('role','button');item.setAttribute('aria-pressed',String(selectedIds.has(id)));item.style.paddingLeft=(8+row.depth*16)+'px';
    const leading=document.createElement('span');item.appendChild(leading);
    if(row.childCount){const toggle=document.createElement('button');toggle.type='button';toggle.className='scene-outline-toggle';toggle.textContent=row.collapsed?'▸':'▾';toggle.setAttribute('aria-label',(row.collapsed?'Expand ':'Collapse ')+(record?.label??id));toggle.setAttribute('aria-expanded',String(!row.collapsed));toggle.onclick=event=>{event.stopPropagation();collapsed.has(row.key)?collapsed.delete(row.key):collapsed.add(row.key);outline=null;render(readUi());};leading.appendChild(toggle);}
    else {const spacer=document.createElement('span');spacer.className='scene-outline-toggle-space';spacer.setAttribute('aria-hidden','true');leading.appendChild(spacer);}
    const name=document.createElement('span');name.textContent=record?.label??record?.fileName??id;leading.appendChild(name);
    // The worker may already have handled another choice that this page
    // hasn't rendered. Send the gesture and let it resolve Shift in order.
    bindOutlineChoice(item,id,({extend})=>choose('scene.selectItem',()=>{
     // Canceling Duplicate may have removed the clicked copy.
     if(row.kind==='object'&&!readUi()?.objects?.some(object=>object.id===id))return;
     return {id,extend,sceneGeneration:ui.sceneGeneration};
    }));
    list.appendChild(item);
   }
  }
  const selected=selection.ids.length===1?byId.get(selection.activeId):null;
  const selectedGroup=selection.ids.length===1&&selection.activeId?.startsWith('@group:')?ui?.groups?.find(row=>row.id===selection.activeId.slice(7))??null:null;
  if(inspector){inspector.hidden=false;inspector.dataset.selectedObjectId=selected?.id??'';inspector.dataset.selectedGroupId=selectedGroup?.id??'';inspector.dataset.selectionCount=String(selection.ids.length);}
  const selectedFlameField=selection.ids.length===1&&selection.activeId==='flame-field'&&ui?.fields?.some(row=>row.id==='flame-field');
  if(fields)fields.hidden=!selected;if(none){none.hidden=!!selected||!!selectedFlameField;none.textContent=selectedGroup?`Group selected: ${selectedGroup.label??selectedGroup.id}`:selection.ids.length?'Choose one source or mesh to edit its transform':'No object selected';}
  if(selected){document.getElementById('transform-inspector-name').textContent=selected.label??selected.id;document.getElementById('transform-inspector-id').textContent=selected.id;}
  const editingBusy=pending+gesturePending>0||!!ui?.history?.active||ui?.history?.replaying;
  const editable=['glb','procedural-mesh','camera','light'].includes(selected?.type);
  for(const [id,title]of [['authoring-duplicate','Duplicate selected object (Shift D)'],['authoring-delete','Delete selected object']]){
   const source=['flame-emitter','local-liquid-emitter'].includes(selected?.type);
   const extra=source&&objects.filter(row=>row.type===selected.type).length>1;
   const allowed=editable||source;
   const button=document.getElementById(id);
   if(button){button.disabled=editingBusy||!allowed||!targetAvailable(choices.current);button.title=source&&!extra&&id==='authoring-delete'?'Delete the last source and its simulation':title;}
  }
  const groupButton=document.getElementById('authoring-group-selection');
  if(groupButton){
   groupButton.disabled=editingBusy||!targetAvailable(choices.current)||!selection.ids.length||!selection.ids.every(id=>byId.has(id)&&!byId.get(id).groupId);
   groupButton.title='Group selected objects';
   groupButton.onclick=()=>{groupButton.blur();void run(group);};
  }
  const trigger=document.getElementById('scene-add-menu-trigger');
  if(trigger)trigger.disabled=!ui?.history||editingBusy;
  for(const listener of historyListeners)listener();
  for(const input of inputs){
   input.disabled=!selected||editingBusy||!targetAvailable(choices.current);
   // A focused input still shows the value the user started editing.
   if(document.activeElement===input)continue;
   const [group,axis]=input.dataset.transformField.split('.');
   const value=selected?.transform?.[group]?.[{x:0,y:1,z:2}[axis]];
   input.value=value===undefined?'':String(group==='rotation'?value*180/Math.PI:value);
   displayedFields.set(input,{id:selected?.id,sceneGeneration:ui?.sceneGeneration??null});
  }
  const materialRoot=document.getElementById('authoring-material-properties');
  if(materialRoot&&!materialInspector)materialInspector=createSceneWorkerMaterialInspector({document,root:materialRoot,readUi,call,busy:()=>pending>0,report});
  materialInspector?.render();
  const fireRoot=document.getElementById('selected-flame-fields'),fireSection=document.getElementById('selected-flame-properties');
  if(fireRoot&&fireSection&&!fireInspector)fireInspector=createSceneWorkerFireInspector({document,root:fireRoot,section:fireSection,particleQualityHost,readUi,call,available:()=>page.read?.().initialized??true,busy:()=>pending+gesturePending>0||!!readUi()?.history?.active||!!readUi()?.history?.replaying,report});
  fireInspector?.render();
 }
 for(const input of inputs){
  listen(input,'blur',()=>render(readUi()));
  listen(input,'change',()=>{
   const target=displayedFields.get(input),field=input.dataset.transformField,value=input.value.trim()?Number(input.value):NaN;
   if(!target?.id||!targetAvailable(choices.current)){report('Select an object before editing');return;}
   if(!Number.isFinite(value)){report('Enter a finite transform value');return;}
   void run(()=>call('scene.transformComponent',{...target,field,value:field.startsWith('rotation.')?value*Math.PI/180:value}));
  });
 }
 async function save({result=false,saveAs=false,promptName=false,name=null}={}){
  try{
   const intent=await call('scene.beginSave');
   if(!intent?.saveIntent)throw Error('Scene worker did not return Save document identity');
   let stem=name===null?null:sanitizeFileStem(name,'.kaminos.json'),overwrite=false;
   if(promptName){stem=await requestFileName({title:'Save scene as',defaultStem:(intent.filename??'scene').replace(/\.kaminos\.json$/,''),extension:'.kaminos.json'});if(!stem)return result?{ok:false,canceled:true}:false;}
   for(;;){const saved=await call('scene.save',{camera:readCamera(),saveAs,name:stem,overwrite,saveIntent:intent.saveIntent});
    if(saved.exists&&promptName){const next=await requestFileName({title:'Save scene as',defaultStem:stem,extension:'.kaminos.json',message:saved.exists+' already exists. Save again to replace it, or choose another name.',confirmLabel:'Replace'});if(!next)return result?{ok:false,canceled:true}:false;overwrite=next===stem;stem=next;continue;}
    if(saved.ok){window.history.replaceState(window.history.state,'',saved.url);report('Saved: '+saved.filename);}else report('Save failed: '+saved.error);
    return result?saved:saved.ok;
   }
  }catch(error){report('Save failed: '+error.message);return result?{ok:false,error:error.message}:false;}
 }
 async function load(file,{sceneFile=null}={}){
  if(!(file instanceof window.Blob))throw Error('Choose a scene file');
  const result=await call('scene.loadFile',{file,sceneFile});
  if(sceneFile)window.history.replaceState(window.history.state,'',savedSceneLocation(window.location.href,sceneFile));
  report('Loaded: '+(sceneFile??file.name??'scene'));return {ok:true,...result};
 }
 const addObject=(kind,options={})=>call('scene.addObject',{...options,kind,camera:readCamera()});
 // A selection-dependent command must follow its choice and precede
 // subsequent choices. The worker checks the original document even
 // when the selection has the same ID in the replacement.
 function selectedCommand(name,input){
  const choice=choices.current,origin=readUi()?.sceneGeneration??null;
  const request=send(name,()=>{
   if(!targetAvailable(choice))throw Error('Select an object before editing');
   return {...input,sceneGeneration:origin};
  },{after:pendingPose??barrier});
  barrier=expectPose(request);
  return barrier.done;
 }
 const group=()=>selectedCommand('scene.group');
 const remove=input=>selectedCommand('scene.remove',input);
 const previous={saveScene:window.saveScene,saveSceneAs:window.saveSceneAs,selection:window.kaminosSelection};
 const saveScene=options=>save(options),saveSceneAs=options=>save({...options,saveAs:true});window.saveScene=saveScene;window.saveSceneAs=saveSceneAs;
 async function duplicate(input){
  if(input?.interactive!==true)return selectedCommand('scene.duplicate',input);
  if(pendingPose||barrier||!targetAvailable(choices.current))throw Error('Select an object before starting placement');
  return readPlacement().duplicate(input);
 }
 const selection=Object.freeze({duplicate:input=>run(()=>duplicate(input)),remove:()=>run(remove)});window.kaminosSelection=selection;
 listen(window,'keydown',event=>{
  if(readPlacement()?.active()||!isSceneShortcutTarget(event.target))return;
  if((pendingPose||barrier||!targetAvailable(choices.current))&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
   const key=event.key.toLowerCase();
   const scope=readPlacement()?.ownsShortcut?.(event)??(event.target===document.body||event.target?.closest?.('[data-scene-worker-item-id]'));
   if((scope&&['g','r','s'].includes(key))||(event.shiftKey&&key==='d')){
    event.preventDefault();event.stopImmediatePropagation();
    // A second shortcut alone cannot displace a confirmed gesture.
    const pose=pendingPose;
    if(!pose){
     if(!barrier&&!targetAvailable(choices.current))report('Select an object before starting placement');
     return;
    }
    pose.placement=readPlacement()?.startAfterChoice(key,()=>{
     barrier=pose;
     pendingPose=null;
    });
    return;
   }
  }
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='z'){event.preventDefault();event.stopImmediatePropagation();void run(()=>replay(event.shiftKey?'scene.redo':'scene.undo'));}
  else if(!event.metaKey&&!event.ctrlKey&&['Delete','Backspace'].includes(event.key)){event.preventDefault();event.stopImmediatePropagation();void selection.remove();}
  else if(!event.metaKey&&!event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='d'){event.preventDefault();event.stopImmediatePropagation();void selection.duplicate({interactive:true});}
 },true);
 render(null);
 return Object.freeze({render,clearInteraction,withSceneBounds,withView,save,load,addObject,group,pick:input=>choose('scene.pick',()=>input,input?.extend),particleQualityHost,importAsset:input=>call('scene.importAsset',input),remove,duplicate,
  materials:Object.freeze({read:()=>readUi()?.materials??null,
   create:input=>call('scene.materialCreate',input),edit:(recipeId,patch)=>call('scene.materialEdit',{recipeId,patch}),assign:input=>call('scene.materialAssign',input),makeUnique:input=>call('scene.materialUnique',input),
   begin:input=>call('scene.materialBegin',input,{gesture:true}),preview:input=>call('scene.materialPreview',input,{gesture:true}),commit:input=>call('scene.materialCommit',input,{gesture:true}),cancel:input=>call('scene.materialCancel',input,{gesture:true})}),
  async openSaved(choice){const result=await call('scene.openSaved',choice);window.history.replaceState(window.history.state,'',result.url);report('Loaded: '+result.filename);return {ok:true,...result};},select:ids=>call('scene.select',{ids:[...ids],activeId:ids.at(-1)??null}),
  edits:Object.freeze({state:()=>({...readUi()?.history??{active:null,replaying:false,undoCount:0,redoCount:0},pending:pending+gesturePending}),subscribe:listener=>{historyListeners.add(listener);return()=>historyListeners.delete(listener);},undo:()=>run(()=>replay('scene.undo')),redo:()=>run(()=>replay('scene.redo'))}),
  dispose(){materialInspector?.dispose();fireInspector?.dispose();closed=true;clearInteraction();for(const stop of stops)stop();if(window.saveScene===saveScene)window.saveScene=previous.saveScene;if(window.saveSceneAs===saveSceneAs)window.saveSceneAs=previous.saveSceneAs;if(window.kaminosSelection===selection)window.kaminosSelection=previous.selection;}});
}

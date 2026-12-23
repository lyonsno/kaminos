import {Group, Mesh, LatheGeometry, Vector2, DirectionalLight} from '../lib/three.core.js';
import {sceneMaterialPrograms} from '../scene-material-programs.mjs';
import {checkedGlazeFinish} from '../scene-material-operations.mjs';

const glaze=sceneMaterialPrograms.find(d=>d.id==='kiln-glaze');
const checked=sample=>checkedGlazeFinish(sample,glaze);
const clipboardKey='kaminos.paint.enamel.transfer.v1';
const doorName='Enamel door';
const demo='Artful-Paint-Kilns.kaminos.json';
function sample(name,clay,glaze,coverage,roughness){
 return {name,implementation:'kiln-glaze',version:1,mapping:'object-local',
  parameters:{clay,glaze,coverage,roughness,scale:34,relief:.09}};
}
// A turned shoulder, throat, open lip and foot keep the highlights legible
// across convex, concave and nearly flat areas in a single orbit.
function testPiece(){
 const profile=[[0,-.217],[.105,-.217],[.115,-.213],[.115,-.202],[.104,-.198],
  [.105,-.193],[.135,-.18],[.164,-.15],[.185,-.115],[.197,-.075],[.202,-.03],
  [.201,.008],[.193,.05],[.174,.085],[.15,.108],[.125,.126],[.11,.143],
  [.105,.164],[.106,.182],[.112,.194],[.119,.198],[.12,.204],[.116,.21],
  [.106,.212],[.099,.208],[.096,.201],[.095,.177],[.095,.159],[.1,.139],
  [.114,.119],[.139,.098],[.16,.075],[.179,.043],[.188,.008],[.188,-.028],
  [.182,-.074],[.169,-.109],[.15,-.14],[.124,-.165],[.095,-.178],[0,-.182]];
 return new LatheGeometry(profile.map(([x,y])=>new Vector2(x,y)),128);
}
function initial(edition){
 const a=sample('A · Lagoon','#073f4b','#13cabb',.66,.13);
 const b=sample('B · Ember','#4a1922','#f29740',.58,.29);
 const c=sample('C · Cobalt','#201e50','#466cfa',.73,.09);
 return {samples:[edition==='new'?c:a,b],pick:0,solo:false,angle:-40,
  view:{position:[.12,1.78,5.65],target:[0,.87,0],fov:32}};
}
function checkedBench(raw){
 if(!Array.isArray(raw?.samples)||raw.samples.length!==2||![0,1].includes(raw.pick)||
    typeof raw.solo!=='boolean'||!Number.isFinite(raw.angle)||Math.abs(raw.angle)>180||!raw.view?.position||!raw.view?.target)
  throw Error('Invalid Paint comparison');
 return {samples:raw.samples.map(checked),angle:raw.angle,solo:raw.solo,pick:raw.pick,view:structuredClone(raw.view),room:structuredClone(raw.room)};
}
function address(document,inputs,scene){
 const url=new URL('/',document.location.href);
 url.searchParams.set('workspace','workbench');
 url.searchParams.set('experiment','paint-enamel');
 url.searchParams.set('experiment_inputs',JSON.stringify(inputs));
 if(scene)url.hash=new URLSearchParams({scene}).toString();
 return url.href;
}
function controls(root,document,invoke){
 const add=(tag,text,parent=root)=>{
  const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;
 };
 const info=add('div','');info.setAttribute('role','status');
 const run=(name,value)=>{info.textContent='';return invoke(name,value).catch(error=>{info.textContent=error.message;});};
 const button=(text,action,parent=root)=>{
  const b=add('button',text,parent);b.type='button';b.onclick=action;return b;
 };
 const link=(text,inputs,scene)=>{
  const a=add('a',text);a.href=address(document,inputs,scene);a.target='_blank';a.rel='noopener';return a;
 };
 root.classList.add('paint-enamel');
 return {add,button,link,run,info,finish(){root.append(info);}};
}

// The destination never sees bench geometry, view or comparison state. Receiving
// a swatch only stages it. Selection and an explicit edit belong to this scene.
function destination({host,inputs,record,storage,session}){
 const scene=host.scene;
 let finish=checked(inputs.finish),sync=()=>{},stop=()=>{};
 const slots=id=>scene.materials.slots(id).filter(s=>s.sourceName===doorName);
 const read=()=>({finish:structuredClone(finish),selection:scene.selection().memberIds,
  library:scene.materials.read()});
 return {read,operations:{
  selectDoors(){
   const ids=scene.objects().filter(e=>scene.isVisible(e.id)&&slots(e.id).length===1).map(e=>e.id);
   if(!ids.length)throw Error('Open the two-slot kilns to select their doors');
   scene.setSelection(ids);sync();
   record({kind:'paint-enamel.selectDoors',phase:'applied',target:'selection',effective:scene.selection().memberIds});
   return ids;
  },
  receive(){
   const latest=storage.getItem(clipboardKey);
   if(!latest)throw Error('Send a sample from Paint in this browser first');
   finish=checked(JSON.parse(latest));sync();
   record({kind:'paint-enamel.receive',phase:'applied',target:'pending-finish',effective:finish});
   return structuredClone(finish);
  },
  apply(){
   const targets=scene.selection().memberIds.map(objectId=>{
    const doors=slots(objectId);
    if(doors.length!==1)throw Error('Every selected object needs exactly one Enamel door');
    return {objectId,slot:doors[0].key};
   });
   const id=scene.materials.applyFinish({finish,targets});
   record({kind:'paint-enamel.apply',phase:'applied',target:'scene-materials',effective:{targets,id,finish}});sync();
   return id;
  },
 },mount({root,document,invoke}){
  const {add,button,link,run,finish:done}=controls(root,document,invoke);
  const name=add('strong',''),details=add('div',''),count=add('div','');
  button('Select both kilns',()=>run('selectDoors'));
  const apply=button('Apply to selected doors',()=>run('apply'));apply.className='paint-primary';
  const used=add('div','');
  button('Receive last sent sample',()=>run('receive'));
  link('Resume Paint',{});link('Try C beside B',{edition:'new'});
  add('small','Apply edits the scene. Use Save As to keep a copy, or Undo to restore the previous finish.');done();
  sync=()=>{
   const {selection,library}=read(),p=finish.parameters;
   name.textContent=finish.name;name.style.borderLeft='14px solid '+p.glaze;
   details.textContent=p.glaze+' · '+Math.round(100*p.coverage)+'% coverage · '+p.roughness+' roughness';
   const valid=selection.length>0&&selection.every(id=>slots(id).length===1);
   count.textContent=valid?selection.length+' doors selected':'Select kilns with enamel doors';
   apply.disabled=!valid;
   used.textContent=scene.objects().flatMap(e=>slots(e.id).map(s=>e.label+' · '+(library.recipes.find(r=>r.id===s.recipeId)?.name??'Original'))).join('\n');
  };
  const unsubscribe=scene.materials.subscribe(sync);
  stop=()=>{unsubscribe();root.classList.remove('paint-enamel');};sync();
 },async dispose(){stop();await session.dispose();}};
}

export default {
 id:'paint-enamel',title:'Paint · Kiln enamel',
 async create({host,inputs,record,storage=globalThis.localStorage}){
  const edition=inputs.edition??'original';
  if(!['original','new'].includes(edition))throw Error('Unknown Paint edition');
  if(inputs.finish){
   checked(inputs.finish);
   return destination({host,inputs,record,storage,session:await host.scene.open()});
  }
  const key='kaminos.paint.enamel.v1.'+edition;
  const saved=inputs.snapshot?null:storage.getItem(key);
  let state=checkedBench(inputs.snapshot??(saved?JSON.parse(saved):initial(edition)));
  const session=await host.scene.open(),root=new Group(),light=new DirectionalLight(0xfff3df,2.7);
  const geometry=testPiece();
  const samples=state.samples.map(f=>{
   const program=glaze.create({base:{side:0},parameters:f.parameters});
   const mesh=new Mesh(geometry,program.material);mesh.scale.setScalar(3.25);
   root.add(mesh);return {mesh,program};
  });
  root.add(light,light.target);light.target.position.set(0,.87,0);
  let sync=()=>{},cleanup=()=>{};
  // A bench may borrow the empty Workbench's lighting. Never replace the
  // environment or the saved comparison when inspecting a populated scene.
  const environment=host.scene.environment;
  const empty=()=>!host.scene.objects?.().length;
  const borrowed=empty(),previousView=borrowed?session.readView():null;
  const releaseRoom=borrowed?environment?.retain(empty):null;
  const onBench=()=>borrowed&&empty()&&(releaseRoom?.active?.()??true);
  async function release(){
   try{if(onBench())session.setView(previousView);}
   finally{
    try{await releaseRoom?.(empty);}
    finally{await session.dispose();}
   }
  }
  const read=()=>structuredClone({...state,view:session.readView(),room:environment?.read()});
  let last=saved,warn=()=>{};
  function save(){
   if(inputs.snapshot)return;
   if(!onBench()){warn('Scene lighting is active. Copy a comparison link to keep edits.');return;}
   try{
    const next=JSON.stringify(read());
    if(last===next)return;
    if(storage.getItem(key)!==last){
     warn('Another tab changed this draft. Copy a comparison link to keep your edits.');return;
    }
    storage.setItem(key,next);last=next;
   }catch(e){warn('Draft could not be saved. '+e.message);}
  }
  function render(){
   const az=state.angle*Math.PI/180;
   light.position.set(4*Math.sin(az),3,4*Math.cos(az));
   samples.forEach(({mesh,program},i)=>{
    mesh.visible=!state.solo||state.pick===i;
    mesh.position.set(state.solo ? 0 : i ? .76 : -.76,.87,0);
    program.update(state.samples[i].parameters);
   });
   session.redraw();sync();
  }
  try{
   await session.attach(root,{owned:true,presentation:true,metadata:{source:'paint-enamel'}});
   if(onBench()){
    session.setView(state.view);
    if(environment&&state.room)await environment.apply(state.room,onBench);
   }
   render();
  }catch(error){await release();throw error;}
  function change(action,next){
   state=checkedBench(next);render();save();
   const effective=read();
   record({kind:'paint-enamel.'+action,phase:'applied',target:'comparison',effective});
   return effective;
  }
  return {read,operations:{
   pick:pick=>change('pick',{...state,pick}),
   light:angle=>change('light',{...state,angle}),
   solo:solo=>change('solo',{...state,solo}),
   edit(patch){
    const next=structuredClone(state);
    Object.assign(next.samples[next.pick].parameters,patch);return change('edit',next);
   },
   take(){
    const finish=structuredClone(state.samples[state.pick]);save();
    storage.setItem(clipboardKey,JSON.stringify(finish));
    record({kind:'paint-enamel.take',phase:'applied',target:'sample',effective:finish});return finish;
   },
  },mount({root:panel,document,invoke}){
   const win=document.defaultView;
   const {add,button,link,run,info,finish}=controls(panel,document,invoke);
   add('strong',inputs.snapshot?'Saved comparison':edition==='new'?'New firing':'Glaze samples');
   const row=add('div','');row.className='paint-pair';
   const picks=state.samples.map((s,i)=>button(s.name,()=>run('pick',i),row));
   const fields=new Map(),drags=[];
   for(const {key,label,type,min,max,step} of [...glaze.fields,{key:'angle',label:'Key light (°)',type:'number',min:-180,max:180,step:1}]){
    const line=add('label',''),grip=add('span',label,line),input=add('input','',line);
    input.type=type;input.setAttribute('aria-label',label);
    if(type==='number'){
     Object.assign(input,{min,max,step,className:'transform-input'});
     drags.push(host.controls.installNumberDrag({input,grip,step}));
    }
    input.oninput=()=>{
     if(!input.value||!input.validity.valid)return;
     const value=type==='number'?Number(input.value):input.value;
     if(key==='angle')run('light',value);else run('edit',{[key]:value});
    };
    input.onblur=()=>sync(true);fields.set(key,input);
   }
   const solo=button('',()=>run('solo',!state.solo));
   const send=button('Send to open kilns',async()=>{const f=await run('take');if(f)info.textContent='Sent '+f.name+'. In Kilns choose Receive last sent sample.';});
   const kiln=link('Open kilns with sample',{finish:state.samples[state.pick]},demo);kiln.className='paint-primary';
   link(edition==='new'?'Resume Paint':'Try new sample C',edition==='new'?{}:{edition:'new'});
   button('Copy comparison link',async()=>{
    try{await win.navigator.clipboard.writeText(address(document,{snapshot:read()}));info.textContent='Copied both samples, camera and key light.';}
    catch(e){info.textContent=e.message;}
   });
   const note=add('small',!onBench()?'Scene lighting is active. Copy a comparison link to keep edits.':inputs.snapshot?'This copy leaves your drafts alone. Copy a link to keep edits.':'This browser saves the draft until a scene takes over. Drag labels to adjust values.');finish();
   warn=message=>{note.textContent=message;};
   sync=(force=false)=>{
    picks.forEach((b,i)=>{b.style.borderBottom='3px solid '+state.samples[i].parameters.glaze;b.setAttribute('aria-pressed',String(i===state.pick));});
    for(const [key,input] of fields)if(force||document.activeElement!==input||input.readOnly)
     input.value=key==='angle'?state.angle:state.samples[state.pick].parameters[key];
    solo.textContent=state.solo?'Compare both':'Isolate sample';
    const selected=state.samples[state.pick];
    send.title='Stage '+selected.name+' in this browser';
    kiln.href=address(document,{finish:selected},demo);
   };
   const persist=save;
   const hide=()=>{if(document.hidden)persist();};
   win.addEventListener('pagehide',persist);document.addEventListener('visibilitychange',hide);
   cleanup=()=>{for(const d of drags)d.dispose();win.removeEventListener('pagehide',persist);document.removeEventListener('visibilitychange',hide);panel.classList.remove('paint-enamel');};
   sync();persist();
  },async dispose(){try{save();}finally{cleanup();await release();}}};
 },
};

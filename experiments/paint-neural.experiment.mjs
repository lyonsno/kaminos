import {Raycaster,Vector2,Vector3} from '../lib/three.webgpu.js';
import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {invalidateNavigationGeometry} from '../scene-navigation.mjs';
import {form} from './coating-peel/form-spray.mjs';
import {recipe,width,length,sample} from './coating-peel/spray-cure.mjs';
import {stripLights} from './coating-peel/spray-display.mjs';
import {registered,digest,originalView,detailView} from './coating-peel/strip-return.mjs';
import {bluePanel,responses,stations,spacing} from './coating-peel/blue-panel.mjs';
import {blueLive} from './coating-peel/blue-live.mjs';

const id='paint-neural',title='Paint · blue enamel, five materials';
const views={
  overview:{...originalView,target:[0,.06,0],fov:46},
  original:originalView,detail:detailView(),
  work:{position:[-.54,1.86,1.38],target:[0,0,0],fov:52}
};
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
// Pin the exact trained response to this probe encoding and the open-scuff run.
// The previous straight-cut fit has the same input width, seed and geometry.
const directionalSHA='e28c9fc4a381fdffcf7ab83f659bb55038509a54d269ff4a631f67057ce34ee1';
async function json(name){
  const r=await fetch(new URL('./coating-peel/'+name,import.meta.url));
  if(!r.ok)throw Error('Missing Paint data · '+name+' ('+r.status+')');
  if(name==='directional-network.json'){
    const bytes=await r.arrayBuffer();
    if(await digest(bytes)!==directionalSHA)throw Error('Directional fit and blue panel differ');
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  return r.json();
}

export async function loadBlueEnamel(){
  const [fit,{blue},pair,next,pass]=await Promise.all([json('held-spray-fit.json'),json('spray-study-fits.json'),
    json('paint-networks.json'),json('directional-network.json'),form(34,'cure')]);
  if(!await registered(fit)||blue.colors.join()!=='bcc5c9,d7ad71,173a81'||pair.seed!==34||
     !['saved-spray-at-0.78','crossed-peels'].includes(pair.trainingScope)||pair.schema!=='kaminos.blue-networks.v3'||pair.loop!==fit.loopSHA)throw Error('Blue specimen and fitted materials differ');
  if(next.trainingScope!=='directional-peels'||next.schema!==pair.schema||next.seed!==pair.seed||next.loop!==pair.loop||
     next.stations!==stations||next.spacing!==spacing||!next.directional||!next.dataset||next.dataset===pair.dataset||
     !(next.trainCount>0))throw Error('Directional fit and blue panel differ');
  const source={
    teacher:{training:null,weights:null,rows:0},
    hybrid:{training:'spray-residual',weights:blue.weightsSHA,rows:blue.rows},
    local:{training:pair.trainingScope,weights:pair.dataset,rows:pair.trainCount},
    deformation:{training:pair.trainingScope,weights:pair.dataset,rows:pair.trainCount},
    directional:{training:next.trainingScope,weights:next.dataset,rows:next.trainCount,fitSHA:directionalSHA,
      lipRows:next.training.reduce((n,c)=>n+c.transitionRows,0)}
  };
  return {fit,blue,pass,pair:{...pair,directional:next.directional},source};
}

export default {id,title,async create({host,inputs={},record,updateInputs}){
  const {fit,blue,pass,pair,source}=await loadBlueEnamel();
  const panel=bluePanel(pass.specimens[1],{strokes:fit.strokes,...inputs});
  const display=blueLive(panel,pair,blue);
  // A submitted sample belongs to the exposure and shape that produced it.
  // Avoid rebuilding the tracing scene on every pointer event between frames.
  let traced=null;
  const exposure=view=>JSON.stringify([panel.revision,panel.state.azimuth,panel.state.elevation,view]);
  const study=surfaceTeacherExperiment({id,title,label:'Blue enamel on primer and steel',sourceURL:'experiment:'+id,
    createSource:()=>display.source,sourceControls:[],initialView:originalView,liveAppearance:display,
    onTeacherFrame:frame=>{traced=frame&&scene?exposure(scene.read().view):null;},
    sweepLight:a=>stripLights(a,panel.state.elevation),boundary:'One sprayed sheet. Only the teacher traces rays.'});
  let scene;
  try{
    scene=await study.create({host,record,inputs:{view:inputs.view??views.overview,scale:.65,bounces:4,
      environment:.15,reconstruction:false,keyAngle:panel.state.azimuth,tracing:panel.state.mode==='teacher'}});
  }catch(e){display.dispose();throw e;}
  // Let the inspector see the scored area without a transform gizmo.
  // Selecting the entry in the outliner still exposes normal scene tools.
  host.scene.select(null);
  const {camera,renderer}=host.scene.rendering(),canvas=renderer.domElement;
  const abort=new AbortController(),ray=new Raycaster();
  let ui,gesture,claimedPointer=null,contact=null,lastSaved=panel.revision,disposed=false,queue=Promise.resolve();
  const snapshotInputs=()=>({...panel.snapshot(),view:scene.read().view});
  function read(){
    const {view,configuration,effective,objectId,failure}=scene.read();
    const {mode,whole}=panel.state;
    const tracing=configuration.tracing;
    const current=tracing&&mode==='teacher'&&configuration.keyAngle===panel.state.azimuth&&traced===exposure(view);
    const shown=failure?'failed':tracing!==(mode==='teacher')?'switching':
      tracing?(current&&effective?.samples?'teacher':'accumulating'):mode;
    return {schema:'kaminos.paint-neural.v1',objectId,view,...panel.state,shown,configuration,
      output:['local','deformation','directional'].includes(mode)?(whole?'whole':'corrected'):mode,
      ...source[mode],geometryRevision:panel.revision,grip:panel.grip,
      contact,strokes:panel.strokeCount,effective:current?effective:null,failure};
  }
  function persist(){
    if(disposed)return;
    if(lastSaved!==panel.revision){
      lastSaved=panel.revision;
      void invalidateNavigationGeometry(display.root);
      host.scene.refreshPresentation({id:scene.read().objectId,root:display.root});
    }
    const inputs=snapshotInputs();
    updateInputs(inputs);
    record({kind:'paint.blue',inputs});
  }
  function paint(){
    display.refresh();scene.operations.redraw();ui?.sync();
  }
  function configure(patch,{save=true}={}){
    if(Object.keys(patch).some(k=>!Object.hasOwn(panel.state,k)))throw Error('Unknown blue Paint control');
    if(patch.load!==undefined&&patch.peak===undefined)patch={...patch,peak:Math.max(patch.load,panel.state.peak)};
    if(patch.mode!==undefined&&patch.mode!==panel.state.mode)traced=null;
    panel.configure(patch);
    paint();
    // Only a crossing into or out of the tracer needs to wait for submitted
    // work. A uniform switch never drops pointer capture or replaces a mesh.
    const route=async()=>{
      if(disposed)return;
      const s=panel.state;
      const tracing=s.mode==='teacher',old=scene.read().configuration;
      if(tracing!==old.tracing||old.keyAngle!==s.azimuth)
        await scene.operations.configure({keyAngle:s.azimuth,tracing});
      if(save)persist();
      ui?.sync();return read();
    };
    const result=queue.then(route);
    queue=result.catch(e=>ui?.warn(e));
    return result;
  }
  function frame({name}){
    if(!Object.hasOwn(views,name))throw Error('Unknown view');
    scene.operations.setView({...views[name],zoom:1});persist();return read();
  }
  function score(stroke){panel.score(stroke);paint();persist();return read();}
  function cuts({action}){
    if(gesture)throw Error('Finish the current stroke first');
    const previous=panel.snapshot().strokes;
    if(action==='undo')previous.pop();
    else if(action!=='loop'&&action!=='clear')throw Error('Unknown scoring tool');
    panel.cuts(action==='undo'?previous:action==='loop'?fit.strokes:[]);
    contact=null;paint();persist();return read();
  }
  function grab({p}){panel.grab(p);ui?.sync();return read();}
  function pull({load}){panel.pull(load);paint();return read();}
  function release(){panel.release();persist();ui?.sync();return read();}
  function locate({p}){
    const layer=sample(panel.sheet,p);
    const pos=display.top.geometry.attributes.position;
    const [x,z]=p.map(t=>t/recipe.pitch);
    const i=Math.min(recipe.nx-2,Math.floor(x)),j=Math.min(recipe.nz-2,Math.floor(z));
    const u=x-i,v=z-j,k=j*recipe.nx+i;
    const point=new Vector3();
    for(const [di,dj,w] of [[0,0,Math.max(0,1-u-v)],[1,0,Math.min(u,1-v)],[0,1,Math.min(v,1-u)],[1,1,Math.max(0,u+v-1)]])
      point.addScaledVector(new Vector3().fromBufferAttribute(pos,k+di+dj*recipe.nx),w);
    display.root.localToWorld(point).project(camera);
    return {p,ndc:[point.x,point.y],...layer};
  }
  function pick(e){
    const box=canvas.getBoundingClientRect(),x=(e.clientX-box.left)/box.width,y=(e.clientY-box.top)/box.height;
    const root=display.root;
    if(!root.visible||!root.parent||x<0||x>1||y<0||y>1)return null;
    root.updateWorldMatrix(true,false);camera.updateMatrixWorld(true);
    ray.setFromCamera(new Vector2(2*x-1,1-2*y),camera);
    // Raycast the freshly deformed mesh, even before an orbit index rebuild.
    const top=display.top;
    top.matrixWorld.copy(root.matrixWorld);
    const hit=ray.intersectObject(top,false)[0];
    if(!hit)return null;
    const occluders=display.occluders;
    for(const mesh of occluders)mesh.matrixWorld.copy(root.matrixWorld);
    const front=ray.intersectObjects(occluders,false)[0];
    if(front&&front.distance<hit.distance-1e-5)return null;
    return [clamp(hit.uv.x,0,1)*width,clamp(hit.uv.y,0,1)*length];
  }
  function addPoint(p){
    if(gesture.last?.every((x,i)=>x===p[i]))return;
    if(gesture.last)panel.extend(p);else panel.score({points:[p],depth:gesture.depth});
    gesture.last=p;
    contact={p,...sample(panel.sheet,p)};paint();
  }
  const consume=e=>{e.preventDefault();e.stopImmediatePropagation();};
  function down(e){
    if(!gesture)claimedPointer=null;
    if(e.target!==canvas||e.button!==0||gesture||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    const {tool,load,depth,elevation,azimuth}=panel.state;
    if(tool==='orbit')return;
    const p=tool==='light'?null:pick(e);
    if(!p&&tool!=='light')return;
    consume(e);claimedPointer=e.pointerId;canvas.setPointerCapture(e.pointerId);
    gesture={pointer:e.pointerId,tool,x:e.clientX,y:e.clientY,load,depth,azimuth,elevation};
    if(tool==='peel')grab({p});
    if(tool==='score')addPoint(p);
  }
  function move(e){
    const g=gesture;
    if(!g||g.pointer!==e.pointerId)return;
    consume(e);
    const dx=e.clientX-g.x,dy=g.y-e.clientY;
    if(g.tool==='peel')pull({load:clamp(g.load+dy/320,0,1)});
    if(g.tool==='light')configure({azimuth:clamp(g.azimuth+dx*.32,-180,180),elevation:clamp(g.elevation+dy*.22,0,90)},{save:false});
    if(g.tool==='score'){
      const p=pick(e);
      if(p)addPoint(p);
      else finish();
    }
  }
  function finish(){
    if(!gesture)return;
    const g=gesture;gesture=null;
    if(canvas.hasPointerCapture(g.pointer))canvas.releasePointerCapture(g.pointer);
    if(g.tool==='peel')release();else persist();
  }
  function up(e){
    if(gesture?.pointer!==e.pointerId)return;
    consume(e);if(e.type==='pointerup')move(e);finish();
  }
  function click(e){
    // A browser click can follow an already consumed pointerup. Only claim
    // clicks belonging to a Paint drag. Normal Orbit selection still works.
    if(e.target===canvas&&claimedPointer!==null&&(e.pointerId==null||e.pointerId===claimedPointer))consume(e);
    claimedPointer=null;
  }
  function key(e){
    if(e.ctrlKey||e.altKey||e.metaKey||e.shiftKey||(!gesture&&e.target?.closest?.('input,select,textarea,[contenteditable=true]')&&!e.target?.matches?.('.blue-panel input[type=range]')))return;
    const mode=Object.keys(responses)[Number(e.key)-1];
    if(!mode)return;
    consume(e);if(!e.repeat)configure({mode});
  }
  return {read,snapshotInputs,operations:{configure,score,cuts,grab,pull,release,frame,locate},
    mount({root,document}){
      ui=controls(root,document,read,{configure,frame,cuts});ui.sync();
      for(const [event,fn] of Object.entries({pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,lostpointercapture:up,click,keydown:key}))
        document.addEventListener(event,fn,{capture:true,signal:abort.signal});
      document.defaultView.addEventListener('blur',finish,{signal:abort.signal});
    },
    async dispose(){
      disposed=true;abort.abort();finish();await queue;
      try{await scene.dispose();}finally{display.dispose();}
    }
  };
}};

function controls(root,document,read,{configure,frame,cuts}){
  // Paint replaces the panel root on every visit. Keep the scoped styles
  // so the active material stays visible while reopening a worked sheet.
  const href=new URL('./coating-peel/enamel-return.css',import.meta.url).href;
  if(!document.head.querySelector(`link[rel="stylesheet"][href="${href}"]`)){
    const css=document.createElement('link');
    css.rel='stylesheet';css.href=href;
    css.onerror=()=>css.remove();
    document.head.append(css);
  }
  const element=(tag,parent,text='',cls='')=>{
    const e=document.createElement(tag);
    e.textContent=text;e.className=cls;parent.append(e);
    return e;
  };
  const el=element('section',root,'','enamel-return blue-panel');
  const rows=[],sliders=[];
  let warning;
  function warn(e){warning=e.message??String(e);status.textContent=warning;}
  function buttons(choices,onClick,current,grid=false){
    const row=element('div',el,'',grid?'er-row er-modes':'er-row');
    for(const [id,label] of Object.entries(choices)){
      const button=element('button',row,label);
      button.type='button';
      button.onclick=async()=>{
        warning=null;
        try{await onClick(id);}catch(e){warn(e);}
      };
      if(current)rows.push({button,current,id});
    }
    return row;
  }
  function slider(key,label,min,max,step,format){
    const field=element('label',el,label);
    const out=element('output',field);
    const input=element('input',field);
    Object.assign(input,{type:'range',min,max,step});
    input.setAttribute('aria-label',label);
    input.oninput=async()=>{
      warning=null;
      try{await configure({[key]:input.valueAsNumber});}catch(e){warn(e);}
    };
    sliders.push({key,input,out,format});
  }
  element('strong',el,'Blue enamel');
  const scope=element('small',el,'','blue-scope');
  buttons(Object.fromEntries(Object.entries(responses).map(([k,t],i)=>[k,(i+1)+'  '+t])),
    mode=>configure({mode}),s=>s.mode,true);
  const heads=buttons({corrected:'Direct + correction',whole:'Whole RGB'},
    v=>configure({whole:v==='whole'}),s=>s.output);
  element('small',el,'Switch with 1–5 even while dragging.');
  buttons({orbit:'Orbit',score:'Score',peel:'Peel',light:'Light'},tool=>configure({tool}),s=>s.tool);
  const status=element('p',el);
  buttons({overview:'Blue',work:'Panel',original:'Original',detail:'Lip'},name=>frame({name}));
  slider('azimuth','Strip azimuth',-180,180,.1,x=>x.toFixed(1)+'°');
  slider('elevation','Strip elevation',0,90,.1,x=>x.toFixed(1)+'°');
  slider('load','Peel load',0,1,.001,(x,s)=>x.toFixed(2)+'   peak '+s.peak.toFixed(2));
  buttons({flat:'Flat',first:'Peel A',second:'Peel B'},key=>configure(
    key==='flat'?{load:0,peak:0}:{load:.78,peak:key==='first'?.89:.95}),
    s=>s.load===0&&s.peak===0?'flat':s.load===.78?(s.peak===.89?'first':s.peak===.95?'second':null):null);
  slider('depth','Score depth',1,recipe.stock,1,x=>x+' µm');
  buttons({undo:'Undo cut',loop:'Restore loop',clear:'Clear cuts'},action=>cuts({action}));
  const tally=element('small',el);
  function sync(){
    const s=read();
    for(const {button,current,id} of rows)button.setAttribute('aria-pressed',String(current(s)===id));
    for(const {input,out,key,format} of sliders){
      input.value=String(s[key]);out.value=format(s[key],s);
    }
    scope.textContent=s.mode==='teacher'?'Path traced · four bounces':
      s.mode==='hybrid'?'Direct light + linear correction':
      s.training==='saved-spray-at-0.78'?
      'Trained at 0.78 peak and load · '+(s.load===.78&&s.peak===.78?'training pose':'unseen pose'):
      s.training==='directional-peels'?'9 poses · 8 patches · loop held out · '+Math.round(100*s.lipRows/s.rows)+'% sampled in lip view':
      'Six poses · loop held out';
    const neural=['local','deformation','directional'].includes(s.mode);
    for(const b of heads.children)b.disabled=!neural;
    heads.style.opacity=neural?'1':'.45';
    const tips={
      orbit:'Panel looks down on the sheet. Original and Lip recall the reflection views.',
      score:'Draw on the blue surface. Depth follows the local enamel and primer thickness.',
      peel:'Drag up to lift the free edge, down to relax. The sheet remembers the highest load.',
      light:'Drag across the view to swing the strip. Drag up or down to change elevation.'
    };
    status.textContent=warning||s.failure||tips[s.tool];
    tally.textContent=s.strokes+' strokes'+(s.contact?' · '+s.contact.material+' · '+s.contact.remainingEnamel.toFixed(1)+' µm enamel, '+s.contact.remainingPrimer.toFixed(1)+' µm primer left':'');
  }
  return {sync,warn};
}

import {Vector3} from '../lib/three.webgpu.js';
import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {createCoatingField} from './coating-field/source.mjs';
import {createLiveAppearance} from './coating-field/live-material.mjs';
import {mountComparisonMeshes} from './coating-field/live-comparison.mjs';
import {loadCurved,loadPilot} from './coating-field/tracked-view.mjs';
import {pilot} from './coating-field/tracked-fit.mjs';

const id='coating-field-live', title='Peeling enamel · live trained material';
const initialView={position:[-1.65,1.94,1.30],target:[.08,.07,.06],fov:38};
const traces=mode=>mode==='teacher'||mode==='compare';
const defaults={mode:'learned',load:1,key:40,u:0,v:0};
function checked(settings){
  if(!['learned','curved','teacher','compare'].includes(settings.mode))throw Error('Choose a trained or path-traced view');
  if(![settings.load,settings.key,settings.u,settings.v].every(Number.isFinite)
    ||settings.load<0||settings.load>1||Math.abs(settings.key)>60)throw Error('Use a load from 0 to 1 and a key angle from −60° to +60°');
  return settings;
}
export default {id,title,async create({host,inputs={},record,updateInputs}){
  let settings=checked(Object.fromEntries(Object.keys(defaults).map(k=>[k,inputs[k]??defaults[k]])));
  const study=await loadPilot('/assets/tracked-coating-pilot/manifest.json');
  if(study.manifest.fieldRevision!==pilot.fieldRevision)throw Error('The learned viewport requires the corrected coating geometry');
  const original=createLiveAppearance(await Promise.all([0,1].map(load=>study.model('tracked',load))));
  let curvedStudy,curved,active=settings.mode;
  async function ensure(mode){
    if((mode==='curved'||mode==='compare')&&!curved){
      curvedStudy=await loadCurved('/assets/tracked-coating-pilot/curved/manifest.json',study.manifest);
      curved=createLiveAppearance(curvedStudy.models);
    }
  }
  const appearance={original,get curved(){return curved;},get comparing(){return active==='compare';},
    get material(){return active==='curved'?curved.material:original.material;},
    attachAttributes:original.attachAttributes,
    mountComparisonDisplay(context){return mountComparisonMeshes(context,this);},
    update(state){
      active=state.mode;
      const effective=active==='compare'?{...state,u:0,v:0}:state;
      original.update(effective);curved?.update(effective);
    },
    dispose(){original.dispose();curved?.dispose();}
  };
  try{await ensure(active);appearance.update(settings);}catch(error){appearance.dispose();throw error;}
  const experiment=surfaceTeacherExperiment({id,title,label:'Tracked enamel on oxide',
    sourceURL:'trained:coating-field-material-address',createSource:createCoatingField,initialView,
    sourceControls:[],liveAppearance:appearance,boundary:'Shared posed geometry and native perspective camera.',
    sweepLight(degrees,mesh){
      const a=degrees*Math.PI/180;
      const direction=new Vector3(Math.sin(a),Math.cos(a),pilot.keyZ).transformDirection(mesh.matrixWorld);
      return [{type:'directional',position:direction.toArray(),color:pilot.keyColor}];
    }
  });
  let scene;
  try{
    scene=await experiment.create({host,record,inputs:{source:{cycle:settings.load,repeat:true},view:inputs.view??initialView,viewPair:inputs.viewPair,resumeInspection:inputs.resumeInspection,keyAngle:settings.key,
      bounces:pilot.bounces,environment:pilot.environment,scale:.65,tracing:traces(settings.mode)}});
  }catch(error){appearance.dispose();throw error;}
  const controls=[],drags=[];let status,columnLabels,labelLayout;
  const read=()=>{
    const s=scene.read();
    return {schema:'kaminos.live-trained-coating.v1',...settings,view:s.view,viewPair:s.viewPair,objectId:s.objectId,visibility:'current deformed triangles',capture:study.manifest.captureRevision,
      modelBlocks:settings.mode==='curved'?curvedStudy.manifest.model.map(r=>r.sha256):settings.mode==='teacher'?[]:[0,1].map(l=>study.manifest.model['tracked-'+l].sha256),
      ...(settings.mode==='compare'?{effectiveOxideShift:[0,0],curvedBlocks:curvedStudy.manifest.model.map(r=>r.sha256)}:{}),
      route:{learned:'live GPU material-address regression',teacher:'four-bounce path tracer',curved:'two-angle quadratic GPU regression',compare:'original | four-bounce teacher | two-angle quadratic'}[settings.mode],
      teacherSamples:s.configuration.tracing?(s.effective?.samples??0):null,failure:s.failure};
  };
  function sync(){
    for(const [k,input] of controls){
      if(document.activeElement!==input || input.tagName==='SELECT')input.value=traces(settings.mode)&&(k==='u'||k==='v')?0:settings[k];
      if(k==='u'||k==='v')input.disabled=traces(settings.mode);
    }
    if(columnLabels)columnLabels.hidden=settings.mode!=='compare';
    if(status)status.textContent={teacher:'Four-bounce teacher · original oxide coordinates',learned:'One-angle linear fit',curved:'Two-angle quadratic fit',compare:'Left: original · Center: teacher · Right: two-angle. Orbit or drag the key to move all three.'}[settings.mode];
  }
  async function configure(patch){
    if(!patch||Object.keys(patch).some(k=>!(k in defaults)))throw Error('Unknown live coating setting');
    const next=checked({...settings,...patch});
    await ensure(next.mode);
    if(next.load!==settings.load)await scene.operations.source({cycle:next.load});
    appearance.update(next);
    try{if(next.mode!==settings.mode||next.key!==settings.key)await scene.operations.configure({tracing:traces(next.mode),keyAngle:next.key});}
    catch(error){appearance.update(settings);throw error;}
    settings=next;scene.operations.redraw();
    sync();const result=read();updateInputs({...settings,view:result.view,viewPair:result.viewPair});record({kind:'coating.live',effective:{...settings}});return result;
  }
  // Scrubbing can enqueue input faster than the teacher finishes its current GPU submission.
  let chain=Promise.resolve();
  function apply(patch){const applied=chain.then(()=>configure(patch));chain=applied.catch(()=>{});return applied;}
  function compare(name,args){
    const op=chain.then(()=>{const r=scene.operations[name](args);const s=read();updateInputs({...settings,view:s.view,viewPair:s.viewPair});return r;});
    chain=op.catch(()=>{});return op;
  }
  const snapshotInputs=()=>{const {view,viewPair}=scene.read();return {...settings,view,viewPair,...(viewPair?{resumeInspection:true}:{})};};
  return {read,snapshotInputs,operations:{firstHits:scene.operations.firstHits,query:scene.operations.query,pickViewPair:args=>{
    if(settings.mode==='compare' && args?.ndc?.length===2 && Math.abs(args.ndc[0])<=1){const [x,y]=args.ndc;args={...args,ndc:[x+(x<-1/3?2/3:x>=1/3?-2/3:0),y]};}
    return compare('pickViewPair',args);},showViewPair:args=>compare('showViewPair',args),configure:apply,frame:()=>scene.operations.frame()},mount({root,document,invoke}){
    const panel=document.createElement('section');panel.className='coating-fit-controls';
    const style=document.createElement('link');style.rel='stylesheet';style.href=new URL('./coating-field/fit.css',import.meta.url).href;root.append(style,panel);
    const mode=document.createElement('select');mode.setAttribute('aria-label','Surface response');
    const label=document.createElement('label');label.textContent='Surface response ';
    for(const [value,text] of [['learned','Original · one-angle line'],['curved','Two-angle peak fit'],['teacher','Four-bounce teacher'],['compare','Compare all three']]){
      const opt=document.createElement('option');opt.value=value;opt.textContent=text;mode.append(opt);
    }
    const change=patch=>invoke('configure',patch).catch(e=>{sync();status.textContent=e.message;});
    mode.onchange=()=>change({mode:mode.value});label.append(mode);panel.append(label);controls.push(['mode',mode]);
    for(const [name,text,step,min,max] of [['key','Key angle (°)',1,-60,60],['load','Peel load',.01,0,1],['u','Oxide U shift (tiles)',.01],['v','Oxide V shift (tiles)',.01]]){
      const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');
      grip.textContent=text+' ';input.type='number';input.className='transform-input';input.step='any';input.setAttribute('aria-label',text);
      if(min!==undefined)input.min=min;if(max!==undefined)input.max=max;
      input.oninput=()=>{if(input.value.trim()&&input.validity.valid)change({[name]:input.valueAsNumber});};input.onblur=sync;
      row.append(grip,input);panel.append(row);controls.push([name,input]);drags.push(host.controls.installNumberDrag({input,grip,step}));
    }
    columnLabels=document.createElement('div');columnLabels.className='coating-compare-legend';
    columnLabels.setAttribute('aria-hidden','true');
    for(const name of ['Original','Teacher','Two-angle']){const entry=document.createElement('span');entry.textContent=name;columnLabels.append(entry);}
    const canvas=host.scene.rendering().renderer.domElement;
    const viewport=canvas.parentElement;
    viewport.append(columnLabels);
    const toolbar=viewport.querySelector('#authoring-viewport-tools');
    if(toolbar){
      const placeLabels=()=>{columnLabels.style.top=Math.max(8,toolbar.getBoundingClientRect().bottom-viewport.getBoundingClientRect().top+8)+'px';};
      labelLayout=new ResizeObserver(placeLabels);labelLayout.observe(toolbar);labelLayout.observe(viewport);placeLabels();
    }
    status=document.createElement('p');status.setAttribute('role','status');panel.append(status);
    const details=document.createElement('details');const sum=document.createElement('summary');sum.textContent='What the fit follows';
    const note=document.createElement('p');note.textContent='Orbit and zoom freely. The original uses one camera component. The quadratic uses both horizontal components of the local view ray. Its 13 training directions reach 68° from the specimen normal. Both fits share three light angles and two peel loads. Compare all three shows the center crop at identical magnification and original oxide coordinates. U and V slide the oxide appearance in tile units. Each paint flake keeps its own address.';details.append(sum,note);panel.append(details);scene.mountComparison({root:panel,document,invoke},()=>({...settings}));sync();
  },async dispose(){await chain;labelLayout?.disconnect();columnLabels?.remove();for(const drag of drags)drag?.dispose?.();try{await scene.dispose();}finally{appearance.dispose();}}};
}};

import {Vector3} from '../lib/three.webgpu.js';
import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {createCoatingField} from './coating-field/source.mjs';
import {createLiveAppearance} from './coating-field/live-material.mjs';
import {loadPilot} from './coating-field/tracked-view.mjs';
import {pilot} from './coating-field/tracked-fit.mjs';

const id='coating-field-live', title='Peeling enamel · live trained material';
const initialView={position:[-1.65,1.94,1.30],target:[.08,.07,.06],fov:38};
const defaults={mode:'learned',load:1,key:40,u:0,v:0};
function checked(settings){
  if(!['learned','teacher'].includes(settings.mode))throw Error('Choose a trained or path-traced view');
  if(![settings.load,settings.key,settings.u,settings.v].every(Number.isFinite)
    ||settings.load<0||settings.load>1||Math.abs(settings.key)>60)throw Error('Use a load from 0 to 1 and a key angle from −60° to +60°');
  return settings;
}
export default {id,title,async create({host,inputs={},record,updateInputs}){
  let settings=checked(Object.fromEntries(Object.keys(defaults).map(k=>[k,inputs[k]??defaults[k]])));
  const study=await loadPilot('/assets/tracked-coating-pilot/manifest.json');
  if(study.manifest.fieldRevision!==pilot.fieldRevision)throw Error('The learned viewport requires the corrected coating geometry');
  const appearance=createLiveAppearance(await Promise.all([0,1].map(load=>study.model('tracked',load))));
  appearance.update(settings);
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
    scene=await experiment.create({host,record,inputs:{source:{cycle:settings.load,repeat:true},view:inputs.view??initialView,viewPair:inputs.viewPair,keyAngle:settings.key,
      bounces:pilot.bounces,environment:pilot.environment,scale:.65,tracing:settings.mode==='teacher'}});
  }catch(error){appearance.dispose();throw error;}
  const controls=[],drags=[];let status;
  const read=()=>{
    const s=scene.read();
    return {schema:'kaminos.live-trained-coating.v1',...settings,view:s.view,viewPair:s.viewPair,objectId:s.objectId,visibility:'current deformed triangles',capture:study.manifest.captureRevision,
      modelBlocks:[0,1].map(l=>study.manifest.model['tracked-'+l].sha256),route:s.configuration.tracing?'four-bounce path tracer':'live GPU material-address regression',
      teacherSamples:s.configuration.tracing?(s.effective?.samples??0):null,failure:s.failure};
  };
  function sync(){
    for(const [k,input] of controls){
      if(document.activeElement!==input || input.tagName==='SELECT')input.value=settings[k];
      if(k==='u'||k==='v')input.disabled=settings.mode==='teacher';
    }
    if(status)status.textContent=settings.mode==='teacher'?'Four-bounce teacher · original oxide coordinates':'Trained RGB · live surface coordinates';
  }
  async function configure(patch){
    if(!patch||Object.keys(patch).some(k=>!(k in defaults)))throw Error('Unknown live coating setting');
    const next=checked({...settings,...patch});
    if(next.load!==settings.load)await scene.operations.source({cycle:next.load});
    if(next.mode!==settings.mode||next.key!==settings.key)await scene.operations.configure({tracing:next.mode==='teacher',keyAngle:next.key});
    appearance.update(next);settings=next;scene.operations.redraw();
    sync();const result=read();updateInputs({...settings,view:result.view,viewPair:result.viewPair});record({kind:'coating.live',effective:{...settings}});return result;
  }
  // Scrubbing can enqueue input faster than the teacher finishes its current GPU submission.
  let chain=Promise.resolve();
  function apply(patch){const applied=chain.then(()=>configure(patch));chain=applied.catch(()=>{});return applied;}
  function compare(name,args){
    const op=chain.then(()=>{const r=scene.operations[name](args);const s=read();updateInputs({...settings,view:s.view,viewPair:s.viewPair});return r;});
    chain=op.catch(()=>{});return op;
  }
  return {read,operations:{firstHits:scene.operations.firstHits,query:scene.operations.query,pickViewPair:args=>compare('pickViewPair',args),showViewPair:args=>compare('showViewPair',args),configure:apply,frame:()=>scene.operations.frame()},mount({root,document,invoke}){
    const panel=document.createElement('section');panel.className='coating-fit-controls';
    const style=document.createElement('link');style.rel='stylesheet';style.href=new URL('./coating-field/fit.css',import.meta.url).href;root.append(style,panel);
    const mode=document.createElement('select');mode.setAttribute('aria-label','Surface response');
    const label=document.createElement('label');label.textContent='Surface response ';
    for(const [value,text] of [['learned','Trained coating'],['teacher','Four-bounce teacher']]){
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
    status=document.createElement('p');status.setAttribute('role','status');panel.append(status);
    const details=document.createElement('details');const sum=document.createElement('summary');sum.textContent='What the fit follows';
    const note=document.createElement('p');note.textContent='Orbit and zoom freely. The fit learned camera tilt along one axis, three light angles and two peel loads. Sideways orbit changes visibility on the posed mesh. U and V slide the oxide appearance in tile units. Each paint flake keeps its own address.';details.append(sum,note);panel.append(details);scene.mountComparison({root:panel,document,invoke},()=>({...settings}));sync();
  },async dispose(){await chain;for(const drag of drags)drag?.dispose?.();try{await scene.dispose();}finally{appearance.dispose();}}};
}};

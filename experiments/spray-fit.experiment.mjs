import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {form} from './coating-peel/form-spray.mjs';
import {scoreSegment} from './coating-peel/spray-cure.mjs';
import {stripLights} from './coating-peel/spray-display.mjs';
import {referenceSource} from './coating-peel/spray-reference.mjs';
import {createSprayFit} from './coating-peel/spray-fit-material.mjs';

const id='spray-fit',title='Looping score · trained spray and teacher';
const views={learned:'Trained spray fit',teacher:'Four-bounce teacher'};
const initialView={position:[-.41,1.64,1.24],target:[-.025,.07,0],fov:36};

function checked({mode,azimuth,elevation}){
  if(!Object.hasOwn(views,mode)||!Number.isFinite(azimuth)||Math.abs(azimuth)>180||
     !Number.isFinite(elevation)||elevation<0||elevation>90)throw Error('Choose a listed response and a strip direction above the surface');
  return {mode,azimuth,elevation};
}

export default {id,title,async create({host,inputs={},record,updateInputs}){
  let state=checked({mode:inputs.mode??'learned',azimuth:inputs.azimuth??-57,elevation:inputs.elevation??51});
  const response=await fetch(new URL('./coating-peel/held-spray-fit.json',import.meta.url));
  if(!response.ok)throw Error('Could not load trained spray coefficients and held-out loop');
  const fit=await response.json();
  const field=await form(fit.seed,'cure'),surface=field.specimens[1];
  for(const stroke of fit.strokes)stroke.points.forEach((p,i)=>scoreSegment(surface,stroke.points[Math.max(0,i-1)],p,stroke.depth));
  const source=referenceSource(surface,{long:true});
  const appearance=createSprayFit(fit.weights,[state.azimuth,state.elevation]);
  let stripElevation=state.elevation;
  const experiment=surfaceTeacherExperiment({id,title,initialView,label:'Long-cured enamel · looping cut',
    sourceURL:'trained:spray-fit',createSource:()=>source,liveAppearance:appearance,sourceControls:[],
    sweepLight:angle=>stripLights(angle,stripElevation),boundary:'The two responses share the scored geometry, camera and strip.'});
  let scene;
  try{
    scene=await experiment.create({host,record,inputs:{view:inputs.view??initialView,tracing:state.mode==='teacher',
      scale:.65,bounces:4,environment:.15,reconstruction:false,keyAngle:state.azimuth}});
  }catch(e){appearance.dispose();throw e;}
  let panel,status,display,sliders=[],pending=Promise.resolve();
  function read(){
    const s=scene.read();
    const mode=s.configuration.tracing?'teacher':'learned';
    return {...state,mode,azimuth:s.configuration.keyAngle,route:views[mode],weightsSHA:fit.weightsSHA,loopSHA:fit.loopSHA,seed:fit.seed,
      strokeCount:fit.strokes.length,view:s.view,configuration:s.configuration,effective:s.effective,failure:s.failure};
  }
  function sync(){
    if(!panel)return;
    status.textContent=state.mode==='teacher'?'Path-traced reference · accumulating samples':'Saved fit · rendering on the scored geometry';
    display.value=state.mode;
    for(const [key,input,output] of sliders){input.value=state[key];output.value=state[key]+'°';}
  }
  async function apply(patch){
    const next=checked({...state,...patch});
    stripElevation=next.elevation;
    try{
      await scene.operations.configure({tracing:next.mode==='teacher',keyAngle:next.azimuth});
    }catch(e){stripElevation=state.elevation;sync();throw e;}
    state=next;appearance.move([state.azimuth,state.elevation]);
    scene.operations.redraw();sync();updateInputs({...state,view:scene.read().view});return read();
  }
  function configure(patch){
    const result=pending.then(()=>apply(patch));pending=result.catch(()=>{});return result;
  }
  return {read,operations:{configure,frame:scene.operations.frame},mount({root,document,invoke}){
    panel=document.createElement('section');panel.className='coating-fit-controls';
    const style=document.createElement('link');style.rel='stylesheet';style.href=new URL('./coating-field/fit.css',import.meta.url).href;
    root.append(style,panel);
    const change=patch=>invoke('configure',patch).catch(e=>{sync();status.textContent=e.message;});
    const label=document.createElement('label');label.textContent='Surface response ';
    display=document.createElement('select');
    for(const [mode,text] of Object.entries(views)){
      const option=document.createElement('option');option.value=mode;option.textContent=text;display.append(option);
    }
    label.append(display);panel.append(label);display.onchange=()=>change({mode:display.value});
    for(const [key,name,low,high] of [['azimuth','Strip azimuth',-180,180],['elevation','Strip elevation',0,90]]){
      const row=document.createElement('label'),input=document.createElement('input'),output=document.createElement('output');
      row.textContent=name+' ';input.type='range';input.setAttribute('aria-label',name);input.min=low;input.max=high;input.step=1;
      row.append(input,output);panel.append(row);sliders.push([key,input,output]);input.oninput=()=>change({[key]:input.valueAsNumber});
    }
    status=document.createElement('p');status.setAttribute('role','status');panel.append(status);sync();
  },async dispose(){await pending;try{await scene.dispose();}finally{appearance.dispose();}}};
}};

import * as secondLightStudy from './coating-peel/strip-return.mjs';
import {mountStripReturn} from './coating-peel/strip-return-display.mjs';
import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {form} from './coating-peel/form-spray.mjs';
import {scoreSegment} from './coating-peel/spray-cure.mjs';
import {Color} from '../lib/three.core.js';
import {materials,stripLights} from './coating-peel/spray-display.mjs';
import {referenceSource} from './coating-peel/spray-reference.mjs';
import {createSprayFit} from './coating-peel/spray-fit-material.mjs';

const id='spray-fit',title='Sprayed enamel · live fits and teacher';
const originalViews={learned:'Trained spray fit',teacher:'Four-bounce teacher'};
const initialView={position:[-.41,1.64,1.24],target:[-.025,.07,0],fov:36};

function checked({mode,azimuth,elevation},views){
  if(!Object.hasOwn(views,mode)||!Number.isFinite(azimuth)||Math.abs(azimuth)>180||
     !Number.isFinite(elevation)||elevation<0||elevation>90)throw Error('Choose a listed response and a strip direction above the surface');
  return {mode,azimuth,elevation};
}

export default {id,title,async create({host,inputs={},record,updateInputs}){
  const specimen=inputs.specimen??'loop';
  if(!['loop','intact-flow'].includes(specimen))throw Error('Unknown spray specimen');
  const intact=specimen==='intact-flow';
  function validateFlow(value){
    if(!intact||typeof value!=='boolean')throw Error('Choose a flow model on the intact specimen');
  }
  if('thicknessFlow' in inputs)validateFlow(inputs.thicknessFlow);
  const finish=inputs.finish??(intact?'blue':'original');
  if(!['original','teal','blue'].includes(finish))throw Error('Unknown coating finish');
  let supported=finish==='blue'&&!intact;
  function checkProbe({follow,region}){
    if((follow!==undefined||region!==undefined)&&(!supported||(follow!==undefined&&typeof follow!=='boolean')))
      throw Error('The third line needs the registered blue loop');
    if(region!==undefined)secondLightStudy.checkedRegion(region);
  }
  checkProbe(inputs);
  let follow=inputs.follow??false,region=inputs.region??secondLightStudy.entire,probe;
  const views=finish==='original'?originalViews:{learned:'Whole RGB fit',hybrid:'Direct reflection + trained remainder',teacher:'Four-bounce teacher'};
  let state=checked({mode:inputs.mode??(follow?'teacher':finish==='original'?'learned':'hybrid'),azimuth:inputs.azimuth??(follow?18:-57),elevation:inputs.elevation??(follow?39:51)},views);
  const response=await fetch(new URL('./coating-peel/held-spray-fit.json',import.meta.url));
  if(!response.ok)throw Error('Could not load trained spray coefficients and held-out loop');
  const fit=await response.json();
  supported&&=await secondLightStudy.registered(fit);
  checkProbe(inputs);
  const field=await form(fit.seed,intact?'mobility':'cure');
  if(!intact)for(const stroke of fit.strokes)stroke.points.forEach((p,i)=>scoreSegment(field.specimens[1],stroke.points[Math.max(0,i-1)],p,stroke.depth));
  let study=null;
  if(finish!=='original'){
    const response=await fetch(new URL('./coating-peel/spray-study-fits.json',import.meta.url));
    if(!response.ok)throw Error('Could not load the optical study coefficients');
    study=(await response.json())[finish];
    if(!study)throw Error('No optical study coefficients for '+finish);
  }
  const finishes=study?materials.map((m,i)=>({...m,color:new Color('#'+study.colors[i]).toArray()})):materials;
  const sources=new Map();
  function sourceFor({thicknessFlow=true}={}){
    const variant=intact&&thicknessFlow?1:0;
    if(!sources.has(variant)){
      const config=intact?{long:true,specimen,thicknessFlow:Boolean(variant)}:{long:true};
      sources.set(variant,referenceSource(field.specimens[intact?variant:1],config,finishes));
    }
    return sources.get(variant);
  }
  const appearance=createSprayFit(study?.whole??fit.weights,[state.azimuth,state.elevation],
    study?{materials:finishes,residual:study.residual}:undefined);
  appearance.useHybrid(state.mode==='hybrid');
  let stripElevation=state.elevation;
  const experiment=surfaceTeacherExperiment({id,title,initialView,label:intact?'Intact '+finish+' enamel':finish==='original'?'Long-cured enamel · looping cut':finish+' enamel · held-out looping cut',
    sourceURL:intact?'experiment:spray-fit/intact-flow/'+finish:study?'trained:spray-fit/'+finish:'trained:spray-fit',createSource:sourceFor,liveAppearance:appearance,sourceControls:[],
    onTeacherFrame:supported?frame=>probe?.frame(frame):undefined,
    sweepLight:angle=>stripLights(angle,stripElevation),boundary:intact?'Same uncut spray pass, cure time and strip. Flow changes with local wet thickness.':'The two responses share the scored geometry, camera and strip.'});
  let scene;
  try{
    scene=await experiment.create({host,record,inputs:{view:inputs.view??(follow?secondLightStudy.originalView:initialView),tracing:state.mode==='teacher',
      source:{thicknessFlow:inputs.thicknessFlow??true},scale:intact?1:.65,bounces:4,environment:.15,reconstruction:false,keyAngle:state.azimuth}});
  }catch(e){appearance.dispose();throw e;}
  let panel,status,display,flow,sliders=[],pending=Promise.resolve();
  function read(){
    const s=scene.read();
    const mode=s.configuration.tracing?'teacher':appearance.response;
    return {...state,mode,finish,specimen,...(supported?{follow,region,reflection:probe?.read()??null}:{}),...(intact?{thicknessFlow:s.source.thicknessFlow}:{}),azimuth:s.configuration.keyAngle,route:views[mode],weightsSHA:study?.weightsSHA??fit.weightsSHA,loopSHA:intact?null:fit.loopSHA,seed:fit.seed,
      strokeCount:intact?0:fit.strokes.length,view:s.view,configuration:s.configuration,effective:s.effective,teacherLights:s.teacherScene?.lights??null,failure:s.failure};
  }
  function sync(){
    if(!panel)return;
    status.textContent=state.mode==='teacher'?'Path-traced reference · accumulating samples':state.mode==='hybrid'?'Analytic direct strip reflection + fitted RGB remainder':(intact?'Saved fit · intact enamel':'Saved fit · rendering on the scored geometry');
    display.value=state.mode;
    probe?.sync({...state,follow,region});
    if(flow)flow.checked=scene.read().source.thicknessFlow;
    for(const [key,input,output] of sliders){input.value=state[key];output.value=state[key]+'°';}
  }
  async function apply(patch){
    if('thicknessFlow' in patch)validateFlow(patch.thicknessFlow);
    checkProbe(patch);
    const next=checked({...state,...patch},views);
    stripElevation=next.elevation;
    try{
      if(intact&&patch.thicknessFlow!==undefined&&patch.thicknessFlow!==scene.read().source.thicknessFlow){
        await scene.operations.source({thicknessFlow:patch.thicknessFlow});
      }
      await scene.operations.configure({tracing:next.mode==='teacher',keyAngle:next.azimuth});
    }catch(e){stripElevation=state.elevation;sync();throw e;}
    follow=patch.follow??follow;
    if(patch.region)region=secondLightStudy.checkedRegion(patch.region);
    state=next;appearance.useHybrid(state.mode==='hybrid');appearance.move([state.azimuth,state.elevation]);
    scene.operations.redraw();sync();if(supported)record({kind:'spray.strip',effective:{...state,follow,region}});
    updateInputs({...state,finish,...(supported?{follow,region}:{}),...(intact?{specimen,thicknessFlow:scene.read().source.thicknessFlow}:{}),view:scene.read().view});return read();
  }
  function configure(patch){
    const result=pending.then(()=>apply(patch));pending=result.catch(()=>{});return result;
  }
  return {read,operations:{configure,frame:scene.operations.frame},mount({root,document,invoke}){
    panel=document.createElement('section');panel.className='coating-fit-controls';
    const style=document.createElement('link');style.rel='stylesheet';style.href=new URL('./coating-field/fit.css',import.meta.url).href;
    root.append(style,panel);
    const change=patch=>invoke('configure',patch).catch(e=>{sync();status.textContent=e.message;});
    if(intact){
      const heading=document.createElement('strong');heading.textContent='Intact '+finish+' enamel';panel.append(heading);
      const row=document.createElement('label');row.textContent='Thickness-dependent flow ';
      flow=document.createElement('input');flow.type='checkbox';row.append(flow);panel.append(row);
      flow.onchange=()=>change({thicknessFlow:flow.checked});
    }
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
    status=document.createElement('p');status.setAttribute('role','status');panel.append(status);
    if(supported)probe=mountStripReturn({document,panel,change});
    sync();
  },async dispose(){await pending;probe?.dispose();try{await scene.dispose();}finally{appearance.dispose();}}};
}};

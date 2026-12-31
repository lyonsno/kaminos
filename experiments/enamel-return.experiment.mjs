import {Color,Matrix4} from '../lib/three.core.js';
import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {form} from './coating-peel/form-spray.mjs';
import {scoreSegment} from './coating-peel/spray-cure.mjs';
import {materials,stripLights} from './coating-peel/spray-display.mjs';
import {referenceSource} from './coating-peel/spray-reference.mjs';
import {createSprayFit} from './coating-peel/spray-fit-material.mjs';
import {peelHistory} from './coating-peel/source.mjs';
import {registered,originalView,detailView,checkSheet,checkContacts,returnPose,profile,radius,heldCount} from './coating-peel/strip-return.mjs';
import {returnRenderer} from './coating-peel/return-renderer.mjs';

const id='enamel-return',title='Blue enamel · the third reflection';
const modes={teacher:'Teacher',fit:'Current fit',combined:'New bounce',bend:'Geometry alone'};
const labels={
  teacher:'Four bounces. The thin band uses the same 32 directions as the two proposals.',
  fit:'Whole panel · direct strip reflection plus the existing trained remainder.',
  combined:'Learned addresses corrected on the fold. The bend guides unpaired contacts.',
  bend:'Nine bend sections search only the far half of the sheet. No learned lookup.'
};
const identity=new Matrix4();
const frames={original:{...originalView,zoom:1},detail:{...detailView(),zoom:1}};
function checked({mode,peak,azimuth,elevation}){
  returnPose(peak);
  if(!Object.hasOwn(modes,mode)||!Number.isFinite(azimuth)||Math.abs(azimuth)>180||
     !Number.isFinite(elevation)||elevation<0||elevation>90)throw Error('Choose a supported response and a strip above the sheet');
  return {mode,peak,azimuth,elevation};
}
async function asset(file,binary=false){
  const response=await fetch(new URL('./coating-peel/'+file,import.meta.url));
  if(!response.ok)throw Error('Could not load '+file+' ('+response.status+')');
  return binary?response.arrayBuffer():response.json();
}
const keyOf=s=>[s.peak,s.azimuth,s.elevation].join('/');
function tipLight(data,i){
  let value=0;
  for(let x=107;x<161;x++){
    const k=((radius+1)*profile.length+x)*16+i*4;
    value+=.2126*data[k]+.7152*data[k+1]+.0722*data[k+2];
  }
  return value*1000/54;
}
export default {id,title,async create({host,inputs={},record,updateInputs=()=>{}}){
  let state=checked({mode:'teacher',peak:.89,azimuth:18,elevation:42,...inputs});
  const [fit,{blue},manifest]=await Promise.all(['held-spray-fit.json','spray-study-fits.json','return-addresses.json'].map(file=>asset(file)));
  if(!await registered(fit)||blue.colors.join()!=='bcc5c9,d7ad71,173a81')throw Error('The scored blue specimen changed');
  const contacts=new Map(),sources=new Map();
  const [field]=await Promise.all([form(fit.seed,'cure'),...[.89,.95].map(async peak=>{
    const entry=manifest[peak];
    if(entry.loop!==fit.loopSHA)throw Error('Wrong loop for the saved contacts');
    contacts.set(peak,await checkContacts(entry,peak,await asset(entry.file,true)));
  })]);
  const sheet=field.specimens[1];
  for(const s of fit.strokes)s.points.forEach((p,i)=>scoreSegment(sheet,s.points[Math.max(0,i-1)],p,s.depth));
  const finishes=materials.map((m,i)=>({...m,color:new Color('#'+blue.colors[i]).toArray()}));
  function createSource({peak}){
    if(!sources.has(peak))sources.set(peak,referenceSource(sheet,{long:true,peak},finishes,peelHistory(...returnPose(peak))));
    return sources.get(peak);
  }
  const appearance=createSprayFit(blue.whole,[state.azimuth,state.elevation],{materials:finishes,residual:blue.residual});
  appearance.useHybrid(true);

  let scene,ui,disposed=false,renderer,registeredSheet,activeLight,tip,issue;
  let status='pending',elevation=state.elevation,pending=Promise.resolve();
  function announce(value){
    if(status!==value){status=value;ui?.sync();}
  }
  function observe(frame,{preview=false}={}){
    if(!frame){announce(preview?'fit':'hidden');return;}
    const {engine,camera,root,presentation}=frame;
    if(!root.matrixWorld.equals(identity)||
       originalView.position.some((x,i)=>Math.abs(x-camera.position.getComponent(i))>1e-6)){
      announce('outside');return;
    }
    if(registeredSheet?.triangles!==engine.sourceTriangles){
      const registration={triangles:engine.sourceTriangles,peak:state.peak};
      registeredSheet=registration;activeLight=null;tip=null;issue=null;
      announce('checking');
      checkSheet(manifest[state.peak],engine).then(()=>{
        registration.valid=true;
      }).catch(e=>{
        if(!disposed&&registeredSheet===registration){issue=e.message;announce('failed');}
      });
    }
    if(issue){announce('failed');return;}
    if(!registeredSheet.valid||registeredSheet.peak!==state.peak)return;
    renderer??=returnRenderer(engine);
    const key=keyOf(state);
    if(key!==activeLight){
      renderer.light(contacts.get(state.peak));
      activeLight=key;tip=null;ui?.sync();
      // Read only when the light or sheet changes. The main view never
      // waits for this linear-light inspection strip.
      const sheetKey=registeredSheet;
      renderer.read().then(data=>{
        if(disposed||activeLight!==key||sheetKey!==registeredSheet)return;
        tip={teacher:tipLight(data,1),combined:tipLight(data,2),bend:tipLight(data,3)};
        ui?.draw(data);
      }).catch(e=>{
        if(!disposed&&activeLight===key&&sheetKey===registeredSheet){issue=e.message;announce('failed');}
      });
    }
    announce(renderer.present(presentation,state.mode,camera)?'registered':'clipped');
  }
  const experiment=surfaceTeacherExperiment({id,title,initialView:frames.original,label:'Blue enamel · held loop',
    sourceURL:'experiment:enamel-return',createSource,liveAppearance:appearance,sourceControls:[],
    onTeacherFrame:observe,sweepLight:angle=>stripLights(angle,elevation),
    boundary:'Only direct light at the second contact changes inside the registered band.'});
  try{
    scene=await experiment.create({host,record,inputs:{view:inputs.view??frames.original,source:{peak:state.peak},
      scale:.65,bounces:4,environment:.15,reconstruction:false,keyAngle:state.azimuth,tracing:state.mode!=='fit'}});
  }catch(e){appearance.dispose();throw e;}
  function read(){
    const {view,configuration,effective,failure,source}=scene.read();
    const valid=status==='registered'&&activeLight===keyOf(state)&&!issue&&!failure;
    const shown=failure||issue?'failed':(status==='outside'||status==='clipped')?'teacher':valid?state.mode:status;
    return {schema:'kaminos.enamel-return.v1',...state,finish:'blue',seed:fit.seed,loopSHA:fit.loopSHA,weightsSHA:blue.weightsSHA,
      pose:returnPose(source.peak),currentLoad:.78,view,configuration,effective:configuration.tracing?effective:null,
      shown,status,contacts:valid?{digest:manifest[state.peak].digest,draws:heldCount,tip}:null,failure:failure||issue||null};
  }
  function publish(){
    const result=read();
    ui?.sync();scene.operations.redraw();updateInputs({...state,view:result.view});
    record({kind:'enamel.return',...state,view:result.view});return result;
  }
  async function apply(patch){
    const next=checked({...state,...patch});
    elevation=next.elevation;
    try{
      if(next.peak!==state.peak)await scene.operations.source({peak:next.peak});
      await scene.operations.configure({keyAngle:next.azimuth,tracing:next.mode!=='fit'});
    }catch(e){elevation=state.elevation;throw e;}
    state=next;
    appearance.move([state.azimuth,state.elevation]);
    status='pending';
    return publish();
  }
  function serial(task){const job=pending.then(task);pending=job.catch(()=>{});return job;}
  return {read,operations:{
    configure:patch=>serial(()=>apply(patch)),
    frame:({name='original'}={})=>serial(()=>{
      if(!Object.hasOwn(frames,name))throw Error('Choose the original frame or detail');
      scene.operations.setView(frames[name]);
      if(state.mode!=='fit')status='pending';
      return publish();
    })
  },mount(context){ui=controls(context,read);ui.sync();},
  async dispose(){disposed=true;await pending;try{await scene.dispose();}finally{appearance.dispose();}}};
}};

function controls({document,invoke,root},read){
  const sheet=document.createElement('link');
  sheet.rel='stylesheet';sheet.href=new URL('./coating-peel/enamel-return.css',import.meta.url).href;
  root.append(sheet);
  function el(parent,tag,content='',className=''){
    const item=document.createElement(tag);item.textContent=content;item.className=className;parent.append(item);return item;
  }
  const body=el(root,'section','','enamel-return');
  const buttons=[],sliders=[],strips=[];
  const send=(data,name='configure')=>invoke(name,data).catch(e=>{status.textContent=e.message;});
  function buttonsFor(key,names,cls=''){
    const row=el(body,'div','','er-row '+cls);
    for(const [value,label] of Object.entries(names)){
      const button=el(row,'button',label);
      if(key==='frame')button.onclick=()=>send({name:value},'frame');
      else{
        const v=key==='mode'?value:Number(value);
        button.onclick=()=>send({[key]:v});buttons.push([button,key,v]);
      }
    }
  }
  el(body,'strong','Blue enamel  /  Second light');
  buttonsFor('mode',modes,'er-modes');
  const status=el(body,'p');status.setAttribute('role','status');
  el(body,'small','Both back at 0.78  ·  Previous pull');
  buttonsFor('peak',{'.89':'0.89  ·  First peel','.95':'0.95  ·  Deeper'});
  buttonsFor('frame',{original:'Original view',detail:'Close-up'});
  for(const [key,title,min,max] of [['elevation','Strip elevation',0,90],['azimuth','Strip azimuth',-180,180]]){
    const label=el(body,'label',title);
    const out=el(label,'output'),input=el(label,'input');
    input.type='range';input.min=min;input.max=max;input.step=.1;input.setAttribute('aria-label',title);
    input.oninput=()=>{out.value=input.value+'°';send({[key]:input.valueAsNumber});};
    sliders.push([input,out,key]);
    if(key==='elevation')buttonsFor(key,{27:'27°',33:'33°',39:'39°',42:'42°',48:'48°'});
  }
  const panel=el(body,'div','','er-terms');
  el(panel,'small','Second light only  ·  unrolled  ·  4×');
  for(const name of ['teacher','combined','bend']){
    const row=el(panel,'div',modes[name]);
    const canvas=el(row,'canvas');
    canvas.width=profile.length;canvas.height=2*radius+1;
    strips.push([name,row,canvas]);
  }
  el(body,'small','Only the band below the bright pair changes in New bounce and Geometry alone. The rest uses the teacher.');
  let drawn=false;
  function sync(){
    const s=read();
    const fallback={outside:'Teacher only · return to Original view or Close-up to restore the saved rays.',
      clipped:'Teacher only · clip planes cut into the sheet bounds. Restore Original view or Close-up.',
      pending:'Updating the sheet…',checking:'Checking the scored fold…',hidden:'Return to the shaded surface.'};
    status.textContent=s.failure||fallback[s.status]||labels[s.mode];
    for(const [b,k,v] of buttons)b.setAttribute('aria-pressed',s[k]===v);
    for(const [input,out,k] of sliders){if(!input.matches(':active'))input.value=s[k];out.value=input.value+'°';}
    panel.hidden=s.mode==='fit'||s.status==='outside'||s.status==='clipped'||s.status==='hidden'||!!s.failure;
    panel.style.visibility=drawn?'visible':'hidden';
    panel.style.opacity=s.contacts?.tip?'1':'.28';
    panel.setAttribute('aria-busy',String(!s.contacts?.tip));
    for(const [name,row] of strips)row.classList.toggle('chosen',s.mode===name);
  }
  function draw(data){
    strips.forEach(([,row,canvas],j)=>{
      const ctx=canvas.getContext('2d'),image=ctx.createImageData(canvas.width,canvas.height);
      for(let i=0;i<image.data.length;i+=4){
        for(let c=0;c<3;c++){
          const x=data[i*4+(j+1)*4+c]*4;
          image.data[i+c]=255*(x<.0031308?12.92*x:1.055*x**(1/2.4)-.055);
        }
        image.data[i+3]=255;
      }
      ctx.putImageData(image,0,0);
    });
    drawn=true;sync();
  }
  return {sync,draw};
}

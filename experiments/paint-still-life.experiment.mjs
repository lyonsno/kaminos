import * as T from '../lib/three.webgpu.js';
import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {loadBlueEnamel} from './paint-neural.experiment.mjs';
import {bluePanel} from './coating-peel/blue-panel.mjs';
import {blueLive} from './coating-peel/blue-live.mjs';
import {stripLights,makeLamp} from './coating-peel/spray-display.mjs';
import {press,bottle,casket,rolledEdge,floor,floorFinish,finishes,meshFaces,coatedFaces,placement} from './coating-peel/still-life.mjs';

const id='paint-still-life',title='Paint · blue enamel in company';
const views={
  portrait:{position:[.26,1.41,3.04],target:[-.046,.342,.04],fov:39},
  rim:{position:[.24,.602,2.03],target:[-.24,.228,.112],fov:31},
  lid:{position:[1.31,1.00,.87],target:[.31,.4,-.30],fov:44}
};
const labels={teacher:'1 · Teacher',matched:'5 · Directional',live:'Live'};
function options({mode='matched',azimuth=-104,elevation=27}={}){
  if(!Object.hasOwn(labels,mode)||!Number.isFinite(azimuth)||Math.abs(azimuth)>180||
    !Number.isFinite(elevation)||elevation<0||elevation>90)throw Error('Invalid Paint view or light angle');
  return {mode,azimuth,elevation};
}

export default {id,title,async create({host,inputs={},record,updateInputs}){
  let state=options(inputs),ui,scene,screen,disposed=false,chain=Promise.resolve();
  const {pair,pass,blue,source}=await loadBlueEnamel();
  const panel=bluePanel(pass.specimens[1],{...state,mode:'directional',peak:0,load:0});
  const lamp=makeLamp();
  lamp.move(state.azimuth,state.elevation);
  const preview=finishes.map(f=>{
    const m=new T.MeshStandardNodeMaterial({...f,color:new T.Color(...f.color),side:T.DoubleSide});
    m.lightsNode=lamp.lights;
    return m;
  });
  const projection=new T.MeshBasicNodeMaterial({side:T.DoubleSide});
  projection.lights=false;
  const pieces={},painted=[],assets={};
  for(const shape of ['dish','lid']){
    const carrier=press(shape),film=blueLive(panel,pair,blue,carrier);
    const mesh=new T.Mesh(film.geometry,film.material);
    mesh.name=shape==='dish'?'Scalloped enamel dish':'Fluted enamel lid';
    const root=rolledEdge(carrier);
    root.name=mesh.name;root.add(mesh);
    if(shape==='lid'){root.name='Blue enamel · lidded box';root.add(casket());}
    pieces[shape]=root;
    painted.push({shape,film,mesh});
  }
  pieces.bottle=bottle();
  pieces.dish.position.set(-.095,0,.465);
  pieces.lid.position.set(.455,0,-.57);
  pieces.bottle.position.set(-.49,0,-.48);
  const geometry=floor();
  const materials=[...painted[0].film.source.materials,...finishes];
  let unwatch,submitted,placing=false;
  function restore(key,object){
    const matrix=inputs.poses?.[key];
    if(matrix===undefined)return;
    if(!Array.isArray(matrix)||matrix.length!==16||!matrix.every(Number.isFinite))throw Error('Invalid Paint object transform');
    const m=new T.Matrix4().fromArray(matrix);
    if(!m.determinant())throw Error('Singular Paint object transform');
    m.decompose(object.position,object.quaternion,object.scale);
    object.updateMatrixWorld(true);
  }
  for(const [key,root] of Object.entries(pieces))restore(key,root);
  const poses=()=>Object.fromEntries(Object.entries(pieces).map(([key,o])=>{
    o.updateMatrix();return [key,o.matrix.toArray()];
  }));
  const visible=key=>!!pieces[key].parent&&pieces[key].visible&&host.scene.isVisible(assets[key].id);
  const signature=()=>JSON.stringify(Object.entries(pieces).map(([key,o])=>{
    o.updateWorldMatrix(true,true);return [o.matrixWorld.elements,visible(key)];
  }));
  // The native depth buffer decides which pixels belong to enamel. In the
  // matched view all remaining objects use the teacher's exact screen sample.
  function sync(){
    const projected=state.mode!=='live'&&!placing&&submitted&&projection.colorNode;
    for(const {mesh,film} of painted)mesh.material=projected&&state.mode==='teacher'?projection:film.material;
    for(const o of Object.values(pieces))o.traverse(mesh=>{
      const i=mesh.userData.finish;
      if(i!==undefined)mesh.material=projected?projection:preview[i-3];
    });
  }
  sync();
  const still={
    schema:'kaminos.blue-still-life.v1',config:{seed:34,pass:'long',support:'pressed'},materials,
    get triangles(){
      const inv=pieces.table.matrixWorld.clone().invert(),faces=[];
      for(const key of Object.keys(pieces))if(visible(key))faces.push(...meshFaces(pieces[key],inv));
      for(const item of painted){
        if(!visible(item.shape))continue;
        item.faces??=item.film.source.triangles;
        const facesOnSupport=coatedFaces(item.faces,item.mesh,inv);
        for(const face of facesOnSupport)faces.push(face);
      }
      return faces;
    }
  };
  const appearance={
    geometry,material:preview[floorFinish-3],
    get revision(){return signature();},
    async mountComparisonDisplay(frame){
      screen=frame.screen;
      // Both views use the same raster coverage, background and depth. Only
      // the projected material on the two pressed sheets changes.
      screen.layers.disableAll();
      for(const [key,root] of Object.entries(pieces)){
        assets[key]=await frame.session.attach(root,{owned:true,metadata:{label:root.name,source:'experiment:'+id+'/'+key,type:'experiment'}});
      }
      assets.table=frame.asset;pieces.table=frame.root;pieces.table.userData.finish=floorFinish;
      restore('table',pieces.table);
      const motion=placement(signature());
      unwatch=frame.session.onFrame(()=>{
        if(!scene||disposed)return;
        const moving=motion.defer(signature());
        if(moving){
          if(!placing){placing=true;submitted=null;sync();ui?.sync();}
          frame.session.redraw();
        }else if(placing){
          placing=false;save('placement');frame.session.redraw();
        }
      });
      return {sync,deferTrace:()=>placing||!visible('table'),dispose(){unwatch?.();}};
    }
  };
  const study=surfaceTeacherExperiment({id,title,label:'Still life · tabletop',sourceURL:'experiment:'+id,
    initialView:views.portrait,createSource:()=>still,liveAppearance:appearance,sourceControls:[],
    sweepLight:a=>stripLights(a,state.elevation),
    onTeacherFrame:frame=>{
      if(!scene||disposed)return;
      if(!frame){
        if(submitted){submitted=null;sync();}
      }else{
        const update=projection.colorNode!==screen.material.colorNode;
        if(update){
          projection.colorNode=screen.material.colorNode;projection.needsUpdate=true;
        }
        const first=!submitted;
        submitted=JSON.stringify([signature(),state.azimuth,state.elevation,scene.read().cameraFrame]);
        if(first||update)sync();
      }
      ui?.sync();
    },
    boundary:'Only the four still-life objects participate in the trace.'});
  function release(){
    for(const {film} of painted)film.dispose();
    for(const m of preview)m.dispose();
    projection.dispose();geometry.dispose();
  }
  try{
    scene=await study.create({host,record,inputs:{view:inputs.view??views.portrait,keyAngle:state.azimuth,
      scale:1,bounces:4,environment:.15,reconstruction:true,tracing:state.mode!=='live'}});
    host.scene.select(null);
  }catch(e){release();throw e;}
  const snapshotInputs=()=>({...state,view:scene.read().view,poses:poses()});
  function save(change){
    if(disposed)return;
    const values=snapshotInputs();
    updateInputs?.(values);record({kind:'paint.still-life',change,inputs:values});ui?.sync();
  }
  const identity=new T.Matrix4();
  function read(){
    const s=scene.read();
    const aligned=painted.every(({mesh})=>mesh.matrixWorld.elements.every((v,i)=>
      (i>=12&&i<=14)||Math.abs(v-identity.elements[i])<=1e-12));
    const current=s.displaySourceVisible&&!s.failure&&screen.visible===s.configuration.tracing&&(state.mode==='live'?!s.configuration.tracing:
      s.configuration.tracing&&submitted===JSON.stringify([signature(),state.azimuth,state.elevation,s.cameraFrame]));
    const response=current?(state.mode==='teacher'?'teacher':'directional'):null;
    return {...s,...state,poses:poses(),placing,aligned,specimen:still.config,
      effective:current&&s.configuration.tracing?s.effective:null,
      teacherScene:current&&s.configuration.tracing?s.teacherScene:null,
      availableFit:source.directional,fit:response==='directional'?source.directional:null,
      response,
      surroundings:current?(state.mode==='live'?'direct':'teacher'):null,
      objects:Object.fromEntries(Object.entries(assets).map(([k,a])=>[k,{id:a.id,visible:visible(k)}]))};
  }
  function configure(values){
    const run=chain.then(async()=>{
      if(disposed)return;
      if(!values||Object.keys(values).some(k=>!Object.hasOwn(state,k)))throw Error('Unknown still life setting');
      const next=options({...state,...values});
      const changed=next.azimuth!==state.azimuth||next.elevation!==state.elevation;
      const toggle=(state.mode==='live')!==(next.mode==='live');
      if(changed||toggle)submitted=null;
      state=next;
      panel.configure({azimuth:next.azimuth,elevation:next.elevation});
      lamp.move(next.azimuth,next.elevation);
      for(const item of painted)item.film.refresh();
      if(toggle||changed)await scene.operations.configure({keyAngle:state.azimuth,tracing:state.mode!=='live'});
      if(disposed)return;
      sync();scene.operations.redraw();save('response');return read();
    });
    chain=run.catch(()=>{});return run;
  }
  function frame({name}){
    if(!Object.hasOwn(views,name))throw Error('Unknown still life view');
    scene.operations.setView({...views[name],zoom:1});save('camera');return read();
  }
  function select({name}){
    if(name!==null&&!Object.hasOwn(assets,name))throw Error('Unknown still life object');
    host.scene.select(name===null?null:assets[name].id);
    return read();
  }
  return {read,snapshotInputs,operations:{configure,frame,select},
    mount({root,document}){
      ui=controls(root,document,read,{configure,frame,select});ui.sync();
    },
    async dispose(){
      disposed=true;ui?.dispose();await chain;
      try{await scene.dispose();}finally{release();}
    }
  };
}};

function controls(root,document,read,{configure,frame,select}){
  const href=new URL('./coating-peel/enamel-return.css',import.meta.url).href;
  if(!document.head.querySelector('link[href="'+href+'"]')){
    const link=document.createElement('link');link.rel='stylesheet';link.href=href;document.head.append(link);
  }
  function add(tag,parent,text='',style=''){
    const e=document.createElement(tag);e.textContent=text;e.className=style;parent.append(e);return e;
  }
  const box=add('section',root,'','enamel-return still-life');
  const buttons=[],sliders=[];
  let error;
  function action(fn){
    error=undefined;
    Promise.resolve().then(fn).catch(e=>{error=e.message;sync();});
  }
  function row(choices,fn){
    const group=add('div',box,'','er-row');
    for(const [key,label] of Object.entries(choices)){
      const button=add('button',group,label);
      button.type='button';button.onclick=()=>action(()=>fn(key));
      if(choices===labels)buttons.push({key,button});
    }
  }
  row(labels,mode=>configure({mode}));
  const status=add('small',box);
  const guide=add('small',box);guide.hidden=true;
  row({portrait:'Still life',rim:'At the rim',lid:'Lid'},name=>frame({name}));
  row({front:'Front light',back:'Backlight'},key=>configure(key==='front'?
    {azimuth:92,elevation:5}:{azimuth:-104,elevation:27}));
  for(const [key,label,min,max] of [['azimuth','Strip light',-180,180],['elevation','Elevation',0,90]]){
    const field=add('label',box,label),output=add('output',field),input=add('input',field);
    input.type='range';input.min=min;input.max=max;input.step=1;input.setAttribute('aria-label',label);
    input.oninput=()=>{const value=input.valueAsNumber;action(()=>configure({[key]:value}));};
    sliders.push({key,input,output});
  }
  row({bottle:'Select bottle',clear:'Deselect'},key=>select({name:key==='clear'?null:key}));
  add('small',box,'Select the bottle, then G and X to move. Click to place. Compare 1 and 5 with the set traced. Press 0 for the fast preview.');
  function key(e){
    if(e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
    if(e.target.closest?.('input,select,textarea,[contenteditable=true]')&&!sliders.some(s=>s.input===e.target))return;
    const mode={'1':'teacher','5':'matched','0':'live'}[e.key];
    if(!mode||e.defaultPrevented)return;
    e.preventDefault();e.stopImmediatePropagation();
    if(!e.repeat)action(()=>configure({mode}));
  }
  document.defaultView.addEventListener('keydown',key,true);
  function sync(){
    const s=read();
    for(const {key,button} of buttons)button.setAttribute('aria-pressed',String(s.mode===key));
    for(const {key,input,output} of sliders){input.value=String(s[key]);output.textContent=s[key]+'°';}
    const note=s.aligned?'':'Rotation or scale changed the enamel probe frame. Translate the blue pieces for an aligned comparison.';
    if(guide.textContent!==note){guide.textContent=note;guide.hidden=!note;}
    const text=error??s.failure??(!s.displaySourceVisible?'Show the table to resume':s.placing?'Moving · live preview':!s.response?'Updating…':s.mode==='live'?'Directional enamel · direct surroundings':
      (s.mode==='matched'?'Directional enamel · traced set':'Traced enamel and set')+' · '+s.effective.samples+' samples');
    if(status.textContent!==text)status.textContent=text;
  }
  return {sync,dispose(){document.defaultView.removeEventListener('keydown',key,true);}};
}

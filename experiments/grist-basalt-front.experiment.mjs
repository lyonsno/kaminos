import * as THREE from '../lib/three.webgpu.js';
import {basaltSeed,basaltAreaTargets} from '../earth-gpu/basalt-seed.mjs';
import {bakeJunctionFront} from '../earth-gpu/junction-front.mjs';
import {weatherCoast} from '../earth-gpu/coastal-wear.mjs';
import {frontSurface,frontExchanges} from '../earth-gpu/junction-section.mjs';

const steps=280,modes=['Basalt','Column identity','First exchange'];
const defaults={section:64,load:.55,sidePreference:.45,terraced:true,tiled:false,mode:'Basalt',storm:0,bearing:30};
function validate(settings){
 for(const k of ['load','sidePreference'])if(!Number.isFinite(settings[k])||settings[k]<0||settings[k]>1)throw Error('Expected '+k+' between zero and one');
 if(!Number.isInteger(settings.section)||settings.section<0||settings.section>steps)throw Error('Section outside development history');
 if(!Number.isFinite(settings.storm)||settings.storm<0||!Number.isFinite(settings.bearing))throw Error('Expected a nonnegative shore exposure and a finite swell bearing');
 if(!modes.includes(settings.mode)||['terraced','tiled'].some(k=>typeof settings[k]!=='boolean'))throw Error('Invalid section display');
}
export default {id:'grist-basalt-front',title:'Grist — basalt junction front',
 async create({host,inputs={},updateInputs,record}){
  let current={...defaults,...inputs};validate(current);
  const session=await host.scene.open(),device=host.scene.renderer().backend.device;
  const root=new THREE.Group();root.name='Grist · basalt joint development';
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.9,metalness:.01});
  let geometry=new THREE.BufferGeometry();
  const tiles=[];
  for(const [x,z] of [[0,0],[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]){
   const tile=new THREE.Mesh(geometry,material);tile.position.set(x*basaltSeed.period,0,z*basaltSeed.period);
   root.add(tile);tiles.push(tile);
  }
  let sections,events,asset,disposed=false,pending=Promise.resolve(),status,controls={},exchangeButtons=[],exposure,coast,coastStatus,pristine;
  const drags=[],editing=new Set();
  let queuedScrub=null;
  const bake=s=>bakeJunctionFront(device,basaltSeed,{steps,sidePreference:s.sidePreference,targetAreas:basaltAreaTargets(basaltSeed,s.load)});
  const read=()=>({...current,route:'grist/shared-junction-front',backend:'webgpu',seed:73,columns:basaltSeed.cells.length,
   steps,events:events??[],exposure,coast,objectId:asset?.id??null});
  function sourceFor(settings,history,exchanges){
   return frontSurface(basaltSeed,history,{...settings,identities:settings.mode==='Column identity',
    highlight:settings.mode==='First exchange'?exchanges[0]:null,events:exchanges});
  }
  const weather=(surface,settings)=>weatherCoast(device,surface,{...settings,spacing:basaltSeed.period/Math.sqrt(basaltSeed.cells.length)});
  function paint(surface){
   if(surface){
    exposure=surface.exposure;coast=surface.coast;
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(surface.positions,3));
    g.setAttribute('color',new THREE.BufferAttribute(surface.colors,3));g.computeVertexNormals();g.computeBoundingSphere();
    geometry.dispose();geometry=g;
    for(const tile of tiles)tile.geometry=g;
   }
   tiles.forEach((tile,i)=>{tile.visible=i===0||current.tiled;});session.redraw();
   for(const button of exchangeButtons)button.disabled=!events.length;
   if(coastStatus)coastStatus.textContent=current.storm?coast.chippedColumns.length+' of '+basaltSeed.cells.length+' columns have shed a lip chip.':'Pristine ledges.';
   if(status){status.textContent=events.length?events.length+' neighbor exchanges through the full depth. First at section '+events[0].step+
    ' ('+events[0].closed.join('–')+' closes, '+events[0].opened.join('–')+' opens).':'The same pairs stay in contact through the full depth.';
    for(const [key,el] of Object.entries(controls)){if(editing.has(key))continue;if(el.type==='checkbox')el.checked=current[key];else el.value=current[key];}}
  }
  function change(delta,scrubbing=false){
   // Retain at most one unstarted preview behind the running GPU edit.
   // A committed edit seals the previous preview, preserving call order.
   if(scrubbing && queuedScrub){Object.assign(queuedScrub.delta,delta);return queuedScrub.job;}
   const edit={delta:{...delta}};
   queuedScrub=scrubbing?edit:null;
   const job=pending.then(async()=>{
    if(queuedScrub===edit)queuedScrub=null;
    if(disposed)return;
    const next={...current,...edit.delta};validate(next);
    if(Object.keys(edit.delta).every(k=>next[k]===current[k]))return read();
    let history=sections,exchanges=events;
    if(next.load!==current.load||next.sidePreference!==current.sidePreference){
     history=await bake(next);if(disposed)return;exchanges=frontExchanges(history);
    }
    const reshape=history!==sections||['section','mode','terraced'].some(key=>next[key]!==current[key]);
    const source=reshape?sourceFor(next,history,exchanges):pristine;
    const surface=reshape||next.storm!==current.storm||(next.storm>0&&next.bearing!==current.bearing)?await weather(source,next):null;
    if(disposed)return;
    sections=history;events=exchanges;pristine=source;current=next;paint(surface);updateInputs(current);record({kind:'grist.basalt-section',phase:'applied',effective:read()});return read();
   });edit.job=job;pending=job.catch(()=>{});return job;
  }
  function frame(){return session.setView({position:[4.7,6.6,6.2],target:[0,.55,0],fov:37});}
  function joint(side='above'){
   if(!events.length)throw Error('This load has no exchange');
   if(!['above','below'].includes(side))throw Error('Unknown side of the exchange');
   const e=events[0],s=sections[e.step],p=s.vertices[s.edges[e.wall][0]];
   const section=side==='above'?Math.max(0,e.step-35):Math.min(steps,e.step+35);
   const y=.10+(steps-section)*.006;
   return change({section,tiled:true,terraced:false,mode:'First exchange'}).then(()=>session.setView({
    target:[p[0],y,p[1]],position:[p[0]+.6,y+3.7,p[1]+1.5],fov:37}));
  }
  try{
   sections=await bake(current);events=frontExchanges(sections);pristine=sourceFor(current,sections,events);paint(await weather(pristine,current));
   asset=await session.attach(root,{owned:true,metadata:{type:'experiment',source:'grist-basalt-front',label:root.name}});frame();
  }catch(error){geometry.dispose();material.dispose();await session.dispose();throw error;}
  return {read,operations:{configure:change,scrub:delta=>change(delta,true),frame,inspectExchange:joint},
   mount({root:panel,document,invoke}){
    function control(key,label,type,help){
     const row=document.createElement('label'),el=document.createElement(type==='select'?'select':'input');
     row.style.display='block';row.title=help;row.append(label+' ',el);el.setAttribute('aria-label',label);
     if(type==='select')for(const name of modes){const o=document.createElement('option');o.value=o.textContent=name;el.append(o);}
     else el.type=type;
     if(type==='number'){
      el.className='transform-input';el.min=0;
      if(key!=='storm')el.max=key==='section'?steps:key==='bearing'?360:1;
      el.step=key==='section'||key==='bearing'?1:key==='storm'?.02:.05;
      el.setAttribute('aria-description',help);
      let startValue;
      const submit=(op,value)=>invoke(op,{[key]:value}).catch(e=>{status.textContent=e.message;});
      el.oninput=()=>{if(editing.has(key)&&el.classList.contains('scrubbing'))submit('scrub',el.valueAsNumber);};
      el.addEventListener('pointercancel',()=>{
       if(!disposed && editing.delete(key)){el.value=startValue;submit('configure',Number(startValue));}
      });
      drags.push(host.controls.installNumberDrag({input:el,grip:row,step:Number(el.step),
       onStart:()=>{startValue=el.value;editing.add(key);},onEnd:()=>editing.delete(key)}));
     }
     el.onchange=()=>invoke('configure',{[key]:type==='checkbox'?el.checked:type==='number'?el.valueAsNumber:el.value}).catch(e=>{status.textContent=e.message;});
     controls[key]=el;panel.append(row);
    }
    function button(name,fn){const b=document.createElement('button');b.textContent=name;b.onclick=()=>fn().catch(e=>{status.textContent=e.message;});panel.append(b);return b;}
    control('storm','Shore exposure','number','Accumulated wave loading in model units. Wear grows gradually. A lip chips when its local dose reaches one.');
    control('bearing','Swell from (°)','number','0° arrives from +X and 90° from +Z. Compare bearings at the same exposure.');
    button('Weather the shore',()=>invoke('configure',{storm:2}));
    button('Reverse swell',()=>invoke('configure',{bearing:(current.bearing+180)%360}));
    button('Pristine',()=>invoke('configure',{storm:0}));
    coastStatus=document.createElement('p');panel.append(coastStatus);
    control('mode','Surface','select','Inspect the rock, individual columns, or the two sides of the first exchange.');
    control('section','Exposed section','number','Zero shows the original seed. Larger values expose later sections of the advancing front.');
    control('terraced','Stepped exposure','checkbox','Expose neighboring columns at different depths. Clear to see one level slice.');
    control('tiled','Repeat tile','checkbox','Show the same periodic specimen across both horizontal directions.');
    control('load','Area load with depth','number','Vary local target areas as the front advances. Zero leaves size targets fixed.');
    control('sidePreference','Basalt side preference','number','Gently favor a wall length fitted to the areas of its two stones. Zero uses area and line tension alone.');
    button('Seed section',()=>invoke('configure',{section:0,terraced:false}));
    button('Mature section',()=>invoke('configure',{section:64,terraced:false}));
    exchangeButtons.push(button('Above first exchange',()=>invoke('inspectExchange','above')));
    exchangeButtons.push(button('Below first exchange',()=>invoke('inspectExchange','below')));
    button('Frame tile',()=>invoke('frame'));
    status=document.createElement('p');panel.append(status);paint(false);
   },async dispose(){disposed=true;for(const drag of drags)drag.dispose();await pending;await session.dispose();geometry.dispose();material.dispose();}};
 }};

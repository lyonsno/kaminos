import * as THREE from '../lib/three.webgpu.js';
import {basaltSeed,basaltAreaTargets} from '../earth-gpu/basalt-seed.mjs';
import {bakeJunctionFront} from '../earth-gpu/junction-front.mjs';
import {weatherCoast} from '../earth-gpu/coastal-wear.mjs';
import {frontSurface,frontExchanges} from '../earth-gpu/junction-section.mjs';

import {mountSwellHandle,swellEdits} from './coastal-swell.mjs';
export {swellProjection,swellEdits} from './coastal-swell.mjs';

const sourceRevision='314934c5746046c46562faba197d9b25655880ee';
const undercutRevision='8bc987dba2faeb115b0151d10fb9411749ba0cfb';
const steps=280,modes=['Basalt','Column identity','First exchange'];
const finiteVector=(value,length)=>Array.isArray(value)&&value.length===length&&value.every(Number.isFinite);
const defaults={section:64,load:.55,sidePreference:.45,terraced:true,undercut:false,tiled:false,mode:'Basalt',storm:0,bearing:30};
function validate(settings){
 for(const k of ['load','sidePreference'])if(!Number.isFinite(settings[k])||settings[k]<0||settings[k]>1)throw Error('Expected '+k+' between zero and one');
 if(!Number.isInteger(settings.section)||settings.section<0||settings.section>steps)throw Error('Section outside development history');
 if(!Number.isFinite(settings.storm)||settings.storm<0||!Number.isFinite(settings.bearing))throw Error('Expected a nonnegative shore exposure and a finite swell bearing');
 if(!modes.includes(settings.mode)||['terraced','tiled','undercut'].some(k=>typeof settings[k]!=='boolean'))throw Error('Invalid section display');
}
export default {id:'grist-basalt-front',title:'Grist — basalt junction front',
 async create({host,inputs={},updateInputs,record}){
  const {view,transform,...settings}=inputs;
  let current={...defaults,...settings};validate(current);
  const root=new THREE.Group();root.name='Grist · coastal basalt';
  if(transform!==undefined){
   if(!finiteVector(transform?.position,3)||!finiteVector(transform?.quaternion,4)||!finiteVector(transform?.scale,3)
    ||transform.scale.some(value=>value===0)||Math.abs(Math.hypot(...transform.quaternion)-1)>1e-5){
    throw Error('Invalid coastal basalt transform');
   }
   root.position.fromArray(transform.position);
   root.quaternion.fromArray(transform.quaternion);
   root.scale.fromArray(transform.scale);
  }
  const session=await host.scene.open(),device=host.scene.renderer().backend.device;
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.9,metalness:.01});
  let geometry=new THREE.BufferGeometry();
  const tiles=[];
  for(const [x,z] of [[0,0],[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]){
   const tile=new THREE.Mesh(geometry,material);tile.position.set(x*basaltSeed.period,0,z*basaltSeed.period);
   root.add(tile);tiles.push(tile);
  }
  let sections,events,asset,disposed=false,pending=Promise.resolve(),seating,exposure,coast,pristine,syncControls=()=>{};
  let swell,handle;
  const drags=[];
  function disposeStone(){
   for(const child of tiles[0].children)child.geometry.dispose();
   geometry.dispose();material.dispose();
  }
  async function configure(delta){
   if(swell&&Object.keys(delta).length===1&&Object.hasOwn(delta,'bearing')){
    await swell.apply(delta.bearing);
    return read();
   }
   return change(delta);
  }
  const bake=s=>bakeJunctionFront(device,basaltSeed,{steps,sidePreference:s.sidePreference,targetAreas:basaltAreaTargets(basaltSeed,s.load)});
  const readTransform=()=>({position:root.position.toArray(),quaternion:root.quaternion.toArray(),scale:root.scale.toArray()});
  const read=()=>({...current,route:'grist/shared-junction-front',backend:'webgpu',seed:73,columns:basaltSeed.cells.length,
   steps,events:events??[],exposure,coast,sourceRevision:current.undercut?undercutRevision:sourceRevision,transform:readTransform(),view:session.readView(),objectId:asset?.id??null});
  const snapshotInputs=()=>({...current,transform:readTransform(),view:session.readView()});
  function saveView(){
   const snapshot=snapshotInputs();
   updateInputs(snapshot);
   return snapshot;
  }
  function sourceFor(settings,history,exchanges){
   return frontSurface(basaltSeed,history,{...settings,identities:settings.mode==='Column identity',
    highlight:settings.mode==='First exchange'?exchanges[0]:null,events:exchanges});
  }
  const weather=(surface,settings)=>weatherCoast(device,surface,{...settings,spacing:basaltSeed.period/Math.sqrt(basaltSeed.cells.length)});
  function paint(surface){
   if(surface){
    exposure=surface.exposure;coast=surface.coast;
    const {positions,colors}=surface;
    // Retain the exact released shape, local inertia and pose on a
    // separate object. Tile copies share its geometry just like the coast.
    for(const child of tiles[0].children)child.geometry.dispose();
    for(const tile of tiles)tile.clear();
    for(const {positions:xyz,colors:rgb,...body} of surface.fragments??[]){
     const fragment=new THREE.BufferGeometry();
     fragment.setAttribute('position',new THREE.BufferAttribute(xyz,3));
     fragment.setAttribute('color',new THREE.BufferAttribute(rgb,3));
     fragment.translate(-body.center[0],-body.center[1],-body.center[2]);
     fragment.computeVertexNormals();
     for(const tile of tiles){
      const loose=new THREE.Mesh(fragment,material);
      loose.name='Basalt '+body.id+' · flake '+body.piece;
      loose.userData.body=body;
      loose.position.fromArray(body.center).add(new THREE.Vector3().fromArray(body.offset));
      loose.quaternion.fromArray(body.orientation);
      loose.visible=body.inFlight;
      tile.add(loose);
     }
    }
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.BufferAttribute(positions,3));
    g.setAttribute('color',new THREE.BufferAttribute(colors,3));g.computeVertexNormals();g.computeBoundingSphere();
    geometry.dispose();geometry=g;
    for(const tile of tiles)tile.geometry=g;
   }
   tiles.forEach((tile,i)=>{tile.visible=i===0||current.tiled;});session.redraw();
   syncControls();
  }
  function change(delta){
   const job=pending.then(async()=>{
    if(disposed)return;
    const next={...current,...delta};validate(next);
    let history=sections,exchanges=events;
    if(next.load!==current.load||next.sidePreference!==current.sidePreference){
     history=await bake(next);if(disposed)return;exchanges=frontExchanges(history);
    }
    const reshape=history!==sections||['section','mode','terraced','undercut'].some(key=>next[key]!==current[key]);
    const source=reshape?sourceFor(next,history,exchanges):pristine;
    const surface=reshape||next.storm!==current.storm||(next.storm>0&&next.bearing!==current.bearing)?await weather(source,next):null;
    if(disposed)return;
    sections=history;events=exchanges;pristine=source;current=next;paint(surface);saveView();record({kind:'grist.basalt-section',phase:'applied',effective:read()});return read();
   });pending=job.catch(()=>{});return job;
  }
  function setView(target,offset){
   root.updateWorldMatrix(true,false);
   const position=root.localToWorld(new THREE.Vector3(...target).add(new THREE.Vector3(...offset)));
   const up=new THREE.Vector3(0,1,0).applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
   return session.setView({target:root.localToWorld(new THREE.Vector3(...target)).toArray(),
    position:position.toArray(),up:up.toArray(),fov:37});
  }
  function frame(){
   const view=setView([0,.55,0],[4.7,6.05,6.2]);
   saveView();
   return view;
  }
  async function joint(side='above'){
   if(!events.length)throw Error('This load has no exchange');
   if(!['above','below'].includes(side))throw Error('Unknown side of the exchange');
   const e=events[0];
   const section=side==='above'?Math.max(0,e.step-35):Math.min(steps,e.step+35);
   if(!await change({section,tiled:true,terraced:false,mode:'First exchange'}))return;
   const event=events[0],source=sections[event.step],p=source.vertices[source.edges[event.wall][0]];
   const y=.10+(steps-section)*.006;
   setView([p[0],y,p[1]],[.6,3.7,1.5]);
   saveView();
  }
  try{
   sections=await bake(current);events=frontExchanges(sections);pristine=sourceFor(current,sections,events);paint(await weather(pristine,current));
   asset=await session.attach(root,{owned:true,metadata:{type:'experiment',source:'grist-basalt-front',label:root.name}});
   if(view)session.setView(view);else setView([0,.55,0],[4.7,6.05,6.2]);
   host.scene.select(asset.id);
  }catch(error){disposeStone();await session.dispose();throw error;}
  return {read,snapshotInputs,operations:{configure,frame,inspectExchange:joint,saveView},
   mount({document,invoke}){
    const properties=document.createElement('section');
    properties.setAttribute('aria-label','Coastal basalt');
    const title=document.createElement('h3');
    title.textContent='Coastal basalt';
    const notice=document.createElement('p');
    notice.className='small';
    notice.setAttribute('role','status');
    const error=document.createElement('p');
    error.setAttribute('role','alert');
    error.hidden=true;
    const saved=document.createElement('p');
    saved.className='small';
    saved.setAttribute('role','status');
    saved.hidden=true;
    const controls={};
    const {camera,renderer}=host.scene.rendering();
    swell=swellEdits({id:asset.id,edits:host.controls.edits,read:()=>current.bearing,write:bearing=>change({bearing})});
    handle=mountSwellHandle({document,root,camera,canvas:renderer.domElement,session,halfWidth:basaltSeed.period/2,
     edit:swell,read:()=>current.bearing,visible:()=>host.scene.isVisible(asset.id),
     report:failure=>{error.textContent=failure.message;error.hidden=false;syncControls();}});

    async function run(operation,value){
     error.hidden=true;
     saved.hidden=true;
     try{
      await invoke(operation,value);
      if(operation==='saveView'){
       saved.textContent='View saved in the address bar.';
       saved.hidden=false;
      }
     }
     catch(failure){error.textContent=failure.message;error.hidden=false;syncControls();}
    }
    const configure=delta=>run('configure',delta);
    function control(key,labelText,type,{step,min,max,help,options}={}){
     const row=document.createElement('label'),label=document.createElement('span');
     const input=document.createElement(options?'select':'input');
     row.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0';
     label.textContent=labelText;
     row.append(label,input);
     if(help){row.title=help;input.setAttribute('aria-description',help);}
     if(options){
      for(const name of options){const option=document.createElement('option');option.value=option.textContent=name;input.append(option);}
     }else input.type=type;
     if(type!=='checkbox')input.className='transform-input';
     if(type==='number'){
      input.step=step;
      if(key==='bearing')input.dataset.displayDecimals='1';
      if(key==='storm')input.dataset.displayDecimals='2';
      if(min!==undefined)input.min=min;
      if(max!==undefined)input.max=max;
      drags.push(host.controls.installNumberDrag({input,grip:label,step}));
     }
     input.onchange=()=>configure({[key]:type==='checkbox'?input.checked:type==='number'?input.valueAsNumber:input.value});
     controls[key]=input;
     return row;
    }
    function buttons(...children){
     const row=document.createElement('div');
     row.style.cssText='display:flex;gap:6px;flex-wrap:wrap';
     row.append(...children);
     return row;
    }
    function button(label,action){
     const element=document.createElement('button');
     element.type='button';element.className='btn';element.textContent=label;element.onclick=action;
     return element;
    }
    const sectionInfo=document.createElement('p');
    sectionInfo.className='small';
    const development=document.createElement('details'),summary=document.createElement('summary');
    summary.textContent='Column development';
    const above=button('Above first exchange',()=>run('inspectExchange','above'));
    const below=button('Below first exchange',()=>run('inspectExchange','below'));
    development.append(summary,
     control('section','Exposed section','number',{step:1,min:0,max:steps,help:'Depth in the advancing column front. Zero exposes the seed.'}),
     control('terraced','Stepped exposure','checkbox'),
     control('load','Area load','number',{step:.05,min:0,max:1,help:'How strongly target areas change as the front advances.'}),
     control('sidePreference','Side-length preference','number',{step:.05,min:0,max:1,help:'How strongly neighboring stones favor a wall length fitted to their areas.'}),
     buttons(button('Seed section',()=>configure({section:0,terraced:false})),button('Mature section',()=>configure({section:64,terraced:false}))),
     buttons(above,below),sectionInfo);
    properties.append(title,
     control('storm','Shore exposure','number',{step:.02,min:0,help:'Replays from fresh stone at the selected bearing. With undercuts, each whole number marks a crest. Scrub the next half step to follow loose rock.'}),
     control('undercut','Undercut ledges','checkbox',{help:'Waves hollow out the rim. A weakened stretch can break free and expose part of the joint behind it. Turn off for planar wear.'}),
     control('bearing','Swell from (°)','number',{step:1,help:'Drag the blue tail offshore. Waves arrive from +X at 0° and +Z at 90°. Shift for fine control.'}),
     buttons(button('Weather the shore',()=>configure({storm:current.undercut?Math.floor(current.storm)+1:2})),button('Reverse swell',()=>configure({bearing:((current.bearing+180)%360+360)%360})),
      button('Reset wear',()=>configure({storm:0}))),
     notice,
     control('mode','Surface view','select',{options:modes}),
     control('tiled','Repeat tile','checkbox'),
     buttons(button('Frame tile',()=>run('frame')),button('Save view to URL',()=>run('saveView'))),saved,development,error);
    syncControls=()=>{
     for(const [key,input] of Object.entries(controls)){
      if(input.type==='checkbox')input.checked=current[key];
      else input.value=current[key];
     }
     handle.sync();
     notice.textContent=current.storm
      ?coast.chippedColumns.length+' of '+basaltSeed.cells.length+' columns have shed a lip chip.'
      :'Pristine ledges.';
     if(current.undercut){
      const flying=coast.fragments.filter(f=>f.inFlight).length;
      notice.textContent+=' Crest '+Math.floor(current.storm)+'. '+flying+' in flight. Weather the shore advances one crest.';
     }
     above.disabled=below.disabled=!events.length;
     sectionInfo.textContent=events.length
      ?events.length+' neighbor exchanges. First at section '+events[0].step+'.'
      :'The same pairs stay in contact through the full depth.';
    };
    syncControls();
    seating=host.controls.mountObject({asset,properties,onSelected:()=>{handle.select(true);syncControls();},onDeselected:()=>handle.select(false)});
   },
   async dispose(){
    disposed=true;
    handle?.dispose();
    seating?.dispose();
    for(const drag of drags)drag.dispose();
    try{await swell?.dispose();}
    finally{
     await pending;
     try{await session.dispose();}
     finally{disposeStone();}
    }
   }};
 }};

import * as THREE from '../lib/three.core.js';
import volume from './hill-volume.experiment.mjs';
import {geometry,prepare} from './hill-watershed.experiment.mjs';
import {terrainHeight} from './hill-terrain/watershed-ground.mjs';
import {bedColumn} from './hill-terrain/watershed-dip.mjs';

const id='hill-watershed-dip',title='Hill · reverse the bed dip';
const basinView={position:[18,21,29],target:[0,2,-1.3],fov:48};
const focusView=section=>{
 const [x,y,z]=section.account.focus;
 return {position:[x+3.1,y+2.6,z+3.4],target:[x,y,z],fov:42};
};

function column({account,ground:g},x,z){
 if(!Number.isFinite(x)||!Number.isFinite(z)||x<g.x0||z<g.z0||x>g.x0+(g.n-1)*g.dx||z>g.z0+(g.n-1)*g.dz)throw Error('Choose a point on the watershed');
 const sample=heights=>terrainHeight({...g,heights},x,z);
 const {top,bottom}=bedColumn(account.geology,x);
 const rock=sample(g.bedrock),cover=sample(g.cover),coarse=sample(g.coarseDepth);
 return {x,z,top,bottom,rock,cover,coarse,surface:rock+cover+coarse,
  fineSources:Object.fromEntries(Object.entries(g.finesBySource).map(([unit,d])=>[unit,sample(d)])),
  bed:rock<bottom?'removed':rock>top?'buried':'intersected'};
}

function mount({panel,document,invoke,section,map,root,redraw}){
 const select=document.createElement('select'),label=document.createElement('label');
 label.textContent='Bed dip ';select.setAttribute('aria-label','Bed dip');
 for(const [value,name] of [[12,'12° east'],[-12,'12° west']]){
  const option=document.createElement('option');option.value=value;option.textContent=name;select.append(option);
 }
 label.append(select);panel.append(label);
 const stage=document.createElement('select'),stageLabel=document.createElement('label');
 stageLabel.textContent='Rock stage ';stage.setAttribute('aria-label','Rock stage');
 for(const [value,name] of [['rockfall','Live rockfall'],['deposit','Formed deposit']]){
  const option=document.createElement('option');option.value=value;option.textContent=name;stage.append(option);
 }
 stageLabel.append(stage);panel.append(stageLabel);
 const summary=document.createElement('p'),status=document.createElement('p');
 summary.setAttribute('role','status');panel.append(summary);
 const mapLabel=document.createElement('label'),mapInput=document.createElement('input'),legend=document.createElement('small');
 mapInput.type='checkbox';mapLabel.append(mapInput,document.createTextNode(' Map formed surface'));panel.append(mapLabel,legend);
 legend.textContent='Amber · exposed bed　 Blue · deposited fines　 Rust · rock debris　 Green · soil';
 mapInput.addEventListener('change',()=>invoke('setFormationMap',mapInput.checked).catch(e=>{summary.textContent=e.message;}));
 const frame=document.createElement('button'),basin=document.createElement('button'),playButton=document.createElement('button');
 frame.textContent='Frame loose blocks';basin.textContent='Frame watershed';
 for(const [button,op] of [[frame,'frameDeposit'],[basin,'frameWatershed'],[playButton,'setPlaying']]){
  button.type='button';panel.append(button);button.addEventListener('click',async()=>{
   try{if(op==='setPlaying')await invoke(op,playButton.textContent==='Play');else await invoke(op);}
   catch(e){summary.textContent=e.message;}
  });
 }
 const graph=document.createElement('canvas');graph.width=540;graph.height=150;graph.style.cssText='width:100%;height:auto;display:block';
 graph.setAttribute('aria-label','West–east section through the formed watershed');
 const sectionLabel=document.createElement('label'),range=document.createElement('input');
 range.type='range';range.setAttribute('aria-label','Section position');range.value=0;
 sectionLabel.textContent='West–east section ';sectionLabel.append(range);panel.append(sectionLabel,graph);
 const restart=document.createElement('button');restart.type='button';restart.textContent='Restart rockfall';
 restart.addEventListener('click',()=>invoke('reset').catch(e=>{summary.textContent=e.message;}));panel.append(restart);
 const key=document.createElement('small');key.textContent='Ochre · resistant bed     Green · cover     Brown · weaker rock';panel.append(key);
 const line=new THREE.Line(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0xdec5a0,transparent:true,opacity:.65}));
 line.name='Geological section trace';line.raycast=()=>{};root.add(line);
 function draw(){
  const s=section(),g=s.ground,z=g.z0+Number(range.value)*g.dz;
  const ctx=graph.getContext('2d'),positions=[];
  ctx.fillStyle='#262928';ctx.fillRect(0,0,graph.width,graph.height);
  const y=h=>graph.height-(h+1)*graph.height/10;
  const row=Number(range.value)*g.n;
  for(let x=0;x<g.n;x++){
   const i=row+x,wx=g.x0+x*g.dx,{top,bottom}=bedColumn(s.account.geology,wx),rock=g.bedrock[i],surface=rock+g.cover[i]+g.coarseDepth[i];
   const px=x*graph.width/g.n,w=Math.ceil(graph.width/g.n);
   const paint=(lo,hi,color)=>{if(lo>=hi)return;ctx.fillStyle=color;ctx.fillRect(px,y(hi),w,y(lo)-y(hi));};
   paint(-1,rock,'#796954');paint(bottom,Math.min(top,rock),'#d6ab76');
   paint(rock,surface,'#83916a');positions.push(new THREE.Vector3(wx,surface+.035,z));
  }
  line.geometry.dispose();line.geometry=new THREE.BufferGeometry().setFromPoints(positions);redraw();
 }
 const traceLabel=document.createElement('label'),traceInput=document.createElement('input');
 traceInput.type='checkbox';const traceCaption=document.createTextNode(' Trace featured loose block');traceLabel.append(traceInput,traceCaption);panel.append(traceLabel);
 const trace=new THREE.Line(new THREE.BufferGeometry(),new THREE.LineBasicMaterial({color:0xf3a947}));
 trace.name='Featured rock source';trace.raycast=()=>{};root.add(trace);
 function drawTrace(){
  const {ground:g,account:a}=section(),lot=a.liveLots.find(l=>l.id===a.focusId);
  const points=lot.path.map((i,k)=>new THREE.Vector3(g.x0+i%g.n*g.dx,
   (k===0?lot.releaseCenterY:g.bedrock[i]+g.cover[i]+g.coarseDepth[i])+.12,g.z0+Math.floor(i/g.n)*g.dz));
  const end=points.at(-1);points.push(new THREE.Vector3(end.x,end.y+.55,end.z));
  trace.geometry.dispose();trace.geometry=new THREE.BufferGeometry().setFromPoints(points);trace.visible=traceInput.checked;redraw();
 }
 traceInput.addEventListener('change',drawTrace);
 const sync=()=>{
  const s=section(),a=s.account,g=s.ground;
  const releasing=a.stage==='rockfall';stage.value=a.stage;restart.hidden=!releasing;
  traceCaption.textContent=releasing?' Mark featured release site':' Trace featured loose block';
  select.value=String(a.dipDegrees);mapInput.checked=map();legend.hidden=!map();
  if(!range.hasAttribute('max')){range.min=0;range.max=g.n-1;range.step=1;range.value=Math.round(.57*(g.n-1));}
  if(releasing)summary.textContent=a.bodyIds.length+' loose rocks across the watershed · fines awaiting transport';
  else summary.textContent=a.releaseCount+' released blocks · '+a.bodyIds.length+' live at this deposit · '+(a.valleyFineMass/1000).toFixed(1)+' t of fines on the valley apron';
  draw();drawTrace();
 };
 stage.addEventListener('change',async()=>{
  const next=stage.value;stage.disabled=true;select.disabled=true;
  try{
   await invoke('setFormation',{stage:next});
   if(next==='rockfall')await invoke('frameDeposit');
  }catch(e){summary.textContent=e.message;stage.value=section().account.stage;}
  finally{stage.disabled=false;select.disabled=false;}
 });
 select.addEventListener('change',async()=>{
  const dipDegrees=Number(select.value);select.disabled=true;stage.disabled=true;summary.textContent='Forming watershed…';
  try{await invoke('setFormation',{dipDegrees});}catch(e){summary.textContent=e.message;select.value=String(section().account.dipDegrees);}finally{select.disabled=false;stage.disabled=false;}
 });
 range.addEventListener('input',draw);
 panel.append(status);
 return {sync,status,playButton,dispose:()=>{root.remove(line,trace);for(const obj of [trace,line]){obj.geometry.dispose();obj.material.dispose();}}};
}

function drawSurface(g,isMap){
 if(!isMap)return geometry(g);
 const heights=Float32Array.from(g.bedrock,(h,i)=>h+g.cover[i]+g.coarseDepth[i]);
 const geo=geometry({...g,heights}),colors=geo.getAttribute('color'),color=new THREE.Color();
 const weak=new THREE.Color(0x766d63),cap=new THREE.Color(0xf5a33c),soil=new THREE.Color(0x728461);
 const fine=new THREE.Color(0x4288aa),coarse=new THREE.Color(0xae533b),coarseDepth=g.coarseDepth.slice();
 // Restore the material of local explicit rocks into this formation-time map.
 for(const l of g.lots)if(l.live)coarseDepth[l.rest]+=l.mass/(2400*g.dx*g.dz);
 for(let i=0;i<heights.length;i++){
  color.copy(g.exposed[i]?cap:weak).lerp(soil,1-Math.exp(-Math.max(0,g.cover[i]-g.fineDeposit[i])/.07))
   .lerp(fine,1-Math.exp(-g.fineDeposit[i]/.07)).lerp(coarse,1-Math.exp(-Math.max(0,coarseDepth[i]-g.buriedCoarseDepth[i])/.04));
  colors.setXYZ(i,color.r,color.g,color.b);
 }
 return geo;
}

export default {id,title,create:options=>volume.create({...options,watershed:{
 id,title,geometry:drawSurface,map:true,
 prepare:config=>prepare({stage:config.dipDegrees!==undefined||options.inputs?.formationMap?'deposit':'rockfall',dipDegrees:12,...config}),
 recipe:s=>({dipDegrees:s.account.dipDegrees,stage:s.account.stage}),
 initialView:s=>s.account.stage==='rockfall'&&!options.inputs?.formationMap?focusView(s):basinView,
 settings:['dipDegrees','stage'],basinView,focusView,column,mount
}})};

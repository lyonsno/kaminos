import * as THREE from '../lib/three.core.js';
import {geometry} from './hill-watershed.experiment.mjs';

const id='hill-region',title='Hill · rain across a watershed';
const geologyNames={ledge:'Jointed sandstone',friable:'Weathered shale'},weatherNames={burst:'One-hour downpour',steady:'Twelve-hour rain'};
const labels=['Inherited ground','First rain','36 hours dry','Rockfall','Second rain','36 hours dry again'];
const color=hex=>new THREE.Color(hex);
const stone=color(0x9b8772),earth=color(0xaa925e),moist=color(0x455b43),dry=color(0xbd9d70),saturated=color(0x284d65);
function millimetres(v){return (v*1000).toFixed(1);}
export default {id,title,async create({host,inputs={}}){
 const session=await host.scene.open(),root=new THREE.Group(),rocks=new THREE.Group(),marker=new THREE.Group();
 const mat=new THREE.MeshStandardMaterial({vertexColors:true,roughness:1,side:THREE.DoubleSide});
 const floor=new THREE.Mesh(new THREE.BufferGeometry(),mat),section=new THREE.Mesh(new THREE.BufferGeometry(),mat);
 const waterMat=new THREE.MeshStandardMaterial({color:0x448aab,roughness:.32,transparent:true,opacity:.83,side:THREE.DoubleSide});
 const pool=new THREE.Mesh(new THREE.BufferGeometry(),waterMat),rockMat=new THREE.MeshStandardMaterial({color:0x927758,roughness:.92});
 const dot=new THREE.Mesh(new THREE.SphereGeometry(.16,12,8),new THREE.MeshBasicMaterial({color:0xffc967}));
 marker.add(dot);root.add(floor,rocks,pool,section,marker);
 let recipe={geology:inputs.geology??'ledge',climate:inputs.climate??'burst',seed:inputs.seed??47,pile:inputs.pile??'retained'};
 let index=inputs.stage??0,mode=inputs.mode??'ground',slice=Boolean(inputs.slice),row=inputs.row??32,column=inputs.column??32;
 if(!Number.isInteger(index)||index<0||index>=labels.length||!['ground','water'].includes(mode)||
    ![row,column].every(v=>Number.isInteger(v)&&v>=0&&v<65))throw Error('Invalid watershed view');
 let playing=inputs.play??inputs.stage===undefined,elapsed=0,h=null,worker,issue='',progress='',sync=()=>{},rockSample=-1;
 function addGeometry(pos,colors,indices){
  const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  if(colors)geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));geo.setIndex(indices);geo.computeVertexNormals();return geo;
 }
 function replace(mesh,geo){mesh.geometry.dispose();mesh.geometry=geo;}
 function place(poses){const cut=h.grid.z0+row*h.grid.dz;rocks.children.forEach((mesh,i)=>{
  const p=poses[i];mesh.visible=Boolean(p)&&(!slice||p[2]<=cut);
  if(p){mesh.position.fromArray(p);mesh.quaternion.fromArray(p,3);}
 });}
 function draw(){
  if(!h)return;
  const f=h.frames[index],g=h.grid,n=g.n,end=slice?row:n-1;
  const geo=floor.geometry,p=geo.attributes.position,c=geo.attributes.color,col=new THREE.Color();
  const waterPos=[],waterIndex=[],wall=[],wallColors=[],wallIndex=[];
  const waterIds=new Int32Array(n*n).fill(-1);
  function liquid(i){
   if(waterIds[i]<0){waterIds[i]=waterPos.length/3;waterPos.push(g.x0+i%n*g.dx,f.heights[i]+f.barrier[i]+f.pond[i]+.003,g.z0+Math.floor(i/n)*g.dz);}
   return waterIds[i];
  }
  for(let z=0;z<n;z++)for(let x=0;x<n;x++){
   const i=z*n+x,moisture=f.capacity[i]>0?f.soil[i]/f.capacity[i]:0;
   p.setY(i,f.heights[i]);
   if(mode==='water')col.copy(dry).lerp(saturated,Math.sqrt(moisture));
   else col.copy(stone).lerp(earth,1-Math.exp(-f.cover[i]*4)).lerp(moist,Math.sqrt(moisture)*.71);
   col.toArray(c.array,i*3);
   if(x+1<n&&z<end){
    for(const tri of [[i,i+n,i+1],[i+1,i+n,i+n+1]])if(tri.every(j=>f.pond[j]>.0005))waterIndex.push(...tri.map(liquid));
   }
  }
  geo.setDrawRange(0,end*(n-1)*6);p.needsUpdate=c.needsUpdate=true;geo.computeVertexNormals();geo.computeBoundingSphere();
  replace(pool,addGeometry(waterPos,null,waterIndex));section.visible=marker.visible=slice;
  if(slice){
   // Cross-section from the same bed contact, mantle, water and surface used by the history.
   for(let x=0;x<n;x++){
    const i=row*n+x,wx=g.x0+x*g.dx,wz=g.z0+row*g.dz;
    const surface=f.heights[i],bed=surface-f.cover[i],base=Math.min(bed,g.basal[i]);
    const top=Math.min(bed,g.basal[i]+g.bedThickness);
    const horizons=[[base-1.5,0x706956],[base,0x706956],[base,0x927960],[top,0x927960],[top,0x706956],[bed,0x706956],[bed,0x806343],[surface,0xa38d61]];
    for(const [y,tint] of horizons){wall.push(wx,y,wz);color(tint).toArray(wallColors,wallColors.length);}
    if(x+1<n)for(const band of [0,2,4,6]){const k=x*8+band;wallIndex.push(k,k+8,k+1,k+1,k+8,k+9);}
   }
   replace(section,addGeometry(wall,wallColors,wallIndex));
   const i=row*n+column;dot.position.set(g.x0+column*g.dx,f.heights[i]+.12,g.z0+row*g.dz);
  }
  const track=index===3&&recipe.pile==='retained'&&(rockSample>=0||playing&&elapsed===0);
  place(track?h.fall.history[Math.max(0,rockSample)]:f.poses);session.redraw();sync();
 }
 function seek(i){
  if(!Number.isInteger(i)||i<0||i>=labels.length)throw Error('Unknown storm stage');
  index=i;elapsed=0;rockSample=-1;draw();
 }
 function tick({deltaSeconds}){
  if(!playing||!h)return;elapsed+=deltaSeconds;
  if(index===3&&recipe.pile==='retained'&&elapsed<h.fall.seconds){
   const s=Math.min(h.fall.history.length-1,Math.floor(elapsed*10));
   if(s!==rockSample){place(h.fall.history[s]);rockSample=s;session.redraw();}
   return;
  }
  if(index===3&&rockSample>=0){place(h.frames[index].poses);rockSample=-1;}
  if(elapsed<1.35)return;
  if(index<labels.length-1)seek(index+1);else {playing=false;sync();}
 }
 const removeFrame=session.onFrame(tick);
 function start(){
  worker?.terminate();issue='';progress='Forming watershed';h=null;
  for(const child of rocks.children)child.geometry.dispose();rocks.clear();root.visible=false;sync();
  const w=new Worker(new URL('./hill-terrain/region-worker.mjs',import.meta.url),{type:'module'});worker=w;
  function finish(err){issue=err;w.terminate();worker=null;sync();}
  w.onerror=e=>{if(worker===w)finish(e.message);};
  w.onmessage=({data})=>{
   if(worker!==w)return;
   if(data.error){finish(data.error);return;}
   if(!data.history){progress='Settling rocks · '+data.seconds+' s';sync();return;}
   h=data.history;
   replace(floor,geometry({...h.grid,heights:h.frames[0].heights,cover:h.frames[0].cover}));
   for(const b of h.blocks){
    const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(b.vertices,3));geo.computeVertexNormals();rocks.add(new THREE.Mesh(geo,rockMat));
   }
   root.visible=true;seek(index);finish('');
  };w.postMessage(recipe);
 }
 const read=()=>{const f=h?.frames[index],i=h?row*h.grid.n+column:0;
  return {id,...recipe,stage:index,phase:labels[index],hours:f?.hours,playing,busy:!!worker,issue,mode,slice,row,column,
   budget:f?.budget,section:f?{soilM:f.cover[i],waterMm:f.soil[i]*1000,pondMm:f.pond[i]*1000}:null,
   released:h?.released.filter(Boolean).length,blocks:h?.blocks.length,fallSeconds:h?.fall.seconds,route:h?.fall.backend,view:session.readView()};
 };
 const ops={read,recipe:()=>({...recipe,stage:index,mode,slice,row,column,view:session.readView(),play:playing}),
  configure(changes){
   const next={...recipe,...changes};if(!Object.hasOwn(geologyNames,next.geology)||!Object.hasOwn(weatherNames,next.climate)||
    !['retained','removed'].includes(next.pile)||!Number.isSafeInteger(next.seed)||next.seed<0||next.seed>0xffffffff)throw Error('Invalid watershed inputs');
   recipe=next;start();return read();
  },seek(v){playing=false;seek(v);return read();},play(){if(!h)throw Error('History is loading');if(index===5)seek(0);playing=true;session.redraw();sync();return read();},
  pause(){playing=false;sync();return read();},setMode(v){if(!['ground','water'].includes(v))throw Error('Invalid view');mode=v;draw();return read();},
  sectionAt({row:r,column:c,enabled=true}){if(![r,c].every(v=>Number.isInteger(v)&&v>=0&&v<65))throw Error('Invalid section');slice=enabled;row=r;column=c;draw();return read();}};
 await session.attach(root,{owned:true,metadata:{label:title,type:'experiment',source:id}});
 session.setView(inputs.view??{position:[25,26,36],target:[0,4.8,0],fov:48});start();
 return {read,operations:ops,dispose(){worker?.terminate();worker=null;removeFrame();root.traverse(o=>o.geometry?.dispose());mat.dispose();waterMat.dispose();rockMat.dispose();dot.material.dispose();return session.dispose();},
  mount({document:d,root:panel,invoke}){
   function label(name,tag){const l=d.createElement('label'),el=d.createElement(tag);l.textContent=name+' ';el.setAttribute('aria-label',name);l.append(el);panel.append(l);return el;}
   function select(name,items,change){const el=label(name,'select');for(const [v,t] of Object.entries(items)){const o=d.createElement('option');o.value=v;o.textContent=t;el.append(o);}el.onchange=()=>change(el.value);return el;}
   function range(name,max,change){const el=label(name,'input');el.type='range';el.min=0;el.max=max;el.step=1;el.oninput=()=>change(Number(el.value));return el;}
   const rock=select('Source geology',geologyNames,v=>invoke('configure',{geology:v})),weather=select('Storm',weatherNames,v=>invoke('configure',{climate:v}));
   const seed=label('Region seed','input');seed.type='number';seed.min=0;seed.max=4294967295;seed.onchange=()=>invoke('configure',{seed:Number(seed.value)});
   const pile=select('After the fall',{retained:'Keep the settled rocks',removed:'Remove the fallen rocks'},v=>invoke('configure',{pile:v}));
   const view=select('Surface',{ground:'Rock and soil',water:'Soil saturation · ochre to blue'},v=>invoke('setMode',v));
   const slider=range('Storm history',5,v=>invoke('seek',v)),btn=d.createElement('button'),status=d.createElement('p'),detail=d.createElement('p');panel.append(btn,status,detail);
   btn.onclick=()=>invoke(playing?'pause':'play');
   const cut=label('Open section','input');cut.type='checkbox';cut.onchange=()=>invoke('sectionAt',{row,column,enabled:cut.checked});
   const rr=range('Section north–south',64,v=>invoke('sectionAt',{row:v,column})),cc=range('Sample west–east',64,v=>invoke('sectionAt',{row,column:v}));
   const stats=d.createElement('p');panel.append(stats);
   sync=()=>{
    rock.value=recipe.geology;weather.value=recipe.climate;seed.value=recipe.seed;pile.value=recipe.pile;view.value=mode;cut.checked=slice;slider.value=index;
    rr.value=row;cc.value=column;rr.parentElement.style.display=cc.parentElement.style.display=slice?'':'none';
    btn.textContent=playing?'Pause history':'Play history';slider.disabled=btn.disabled=!h;
    const f=h?.frames[index];status.textContent=issue||(f?labels[index]+' · '+f.hours+' h':progress);
    detail.textContent=f?'Soil water '+f.budget.soilM3.toFixed(1)+' m³ · ponded '+f.budget.pondM3.toFixed(1)+' m³ · outflow '+f.budget.exported.toFixed(1)+' m³'+(index>=3?' · '+h.released.filter(Boolean).length+' rocks released':''):'';
    stats.textContent=f&&slice?'At sample · '+f.cover[row*h.grid.n+column].toFixed(2)+' m soil · '+millimetres(f.soil[row*h.grid.n+column])+' mm soil water · '+millimetres(f.pond[row*h.grid.n+column])+' mm surface water':'';
   };sync();
  }};
}};

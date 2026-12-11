import * as THREE from '../lib/three.webgpu.js';
import {formation,terraceConfig,terraceMaterials,terraceMesh} from '../causeway-terrace.mjs';

const identityPalette=['#889795','#988975','#869491','#657e99','#998571','#889677','#639793','#abb683',
 '#889189','#8697a0','#a0806a','#ac8b76','#929b97','#7d858e','#a58e78','#929685'];
const modes=['Basalt','Column identity','Joint exchange'];
function makeGeometry(){
 const mesh=terraceMesh(),position=new Float32Array(mesh.count*9);
 const basalt=new Float32Array(position.length),columns=new Float32Array(position.length);
 const trace=new Float32Array(position.length);
 const upperColor=new THREE.Color('#c45b22'),lowerColor=new THREE.Color('#258e84');
 const colors=identityPalette.map(hex=>new THREE.Color(hex));
 for(let face=0;face<mesh.count;face++){
  const id=mesh.column[face],rock=terraceMaterials[mesh.shade[face]].color;
  for(let v=0;v<3;v++){
   const k=3*mesh.indices[3*face+v],dst=face*9+3*v;
   position.set(mesh.positions.subarray(k,k+3),dst);
   basalt.set(rock,dst);
   const adj=mesh.neighbor[face];
   if(formation.exchange.upper.includes(id)&&formation.exchange.upper.includes(adj))upperColor.toArray(trace,dst);
   else if(formation.exchange.lower.includes(id)&&formation.exchange.lower.includes(adj))lowerColor.toArray(trace,dst);
   else trace.set(rock,dst);
   if(id>=0)colors[id].toArray(columns,dst);else columns.set(rock,dst);
  }
 }
 const geometry=new THREE.BufferGeometry();
 geometry.setAttribute('position',new THREE.BufferAttribute(position,3));geometry.computeVertexNormals();
 const attributes=[basalt,columns,trace].map(a=>new THREE.BufferAttribute(a,3));
 geometry.setAttribute('color',attributes[0]);
 return {geometry,attributes};
}
// This revision owns the baked joint network and the matching training source.
const sourceRevision='27f34aba6133824b184fffef82814fcd66668ca0';

export default {
 id:'causeway-terrace',
 title:'Giant’s Causeway — eroded step',
 async create({host,inputs={},record,updateInputs=()=>{}}){
  let source=terraceConfig(inputs.source),mode=inputs.mode??modes[0],tiled=inputs.tiled??true;
  let focus=inputs.focus==='joint'?'joint':'tile';
  if(!modes.includes(mode)||typeof tiled!=='boolean')throw Error('Invalid terrace display');

  const session=await host.scene.open(),{geometry,attributes}=makeGeometry();
  const material=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.87,metalness:0});
  const object=new THREE.InstancedMesh(geometry,material,9);
  object.name='Causeway — eroded basalt terrace';
  // Instance zero is the same material tile in both presentations.
  const matrix=new THREE.Matrix4();let idx=0;
  for(const [x,z] of [[0,0],[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]]){
   object.setMatrixAt(idx++,matrix.makeTranslation(x,0,z));
  }
  const root=new THREE.Group();root.add(object);root.name=object.name;
  let asset,seating,reliefDrag,syncControls=()=>{};

  const apply=()=>{
   object.scale.set(source.width,source.relief,source.depth);
   object.position.y=formation.baseDepth*source.relief;
   object.count=tiled?9:1;
   object.computeBoundingSphere();
   geometry.setAttribute('color',attributes[modes.indexOf(mode)]);
   session.redraw();
  };

  function pose(close){
   root.updateWorldMatrix(true,false);
   const rotation=root.getWorldQuaternion(new THREE.Quaternion());
   const scale=root.getWorldScale(new THREE.Vector3());
   const target=root.localToWorld(new THREE.Vector3(0,source.relief*(formation.baseDepth-(close ? .50 : .48)),0));
   // Optical zoom keeps the centimetre-scale tile within the native orbit limits.
   return {
    target:target.toArray(),
    position:new THREE.Vector3(.16,.37,.5).applyQuaternion(rotation).add(target).toArray(),
    up:new THREE.Vector3(0,1,0).applyQuaternion(rotation).toArray(),
    fov:42,
    zoom:(close ? .33 : .095)/Math.max(.012,source.width*scale.x/4,source.depth*scale.z/4),
   };
  }

  const snapshotInputs=()=>({...inputs,source:{...source},mode,tiled,focus,view:session.readView()});
  const read=()=>({source:{...source},sourceRevision,mode,tiled,focus,objectId:asset.id,
   trianglesPerTile:terraceMesh().count,exchange:formation.exchange,view:session.readView()});

  function applied(kind){
   syncControls();
   updateInputs(snapshotInputs());
   const effective=read();
   record({kind,phase:'applied',effective});
   return effective;
  }

  function frame(next){
   focus=next;
   session.setView(pose(next==='joint'));
   return applied('terrace.view');
  }

  const operations={
   setRelief(mm){
    source=terraceConfig({...source,relief:mm/1000});
    apply();
    return applied('terrace.relief');
   },
   setMode(value){
    if(!modes.includes(value))throw Error('Unknown terrace view');
    mode=value;
    apply();
    return applied('terrace.mode');
   },
   setTiled(value){
    if(typeof value!=='boolean')throw Error('Expected repeat toggle');
    tiled=value;
    apply();
    return applied('terrace.tiling');
   },
   frameJoint(){return frame('joint');},
   frameTile(){return frame('tile');},
   sourceRecipe(){
    return {sourceKind:'causeway',source:{...source},sourceRevision,
     trainingRecipe:'author-web-spatial-v1',receiver:'grazing-angle-gooch-goblin',
     fit:{resolution:512,steps:30000,batch:2048,samples:8,bounces:2}};
   },
  };

  try{
   apply();
   asset=await session.attach(root,{owned:true,metadata:{type:'experiment',label:root.name,source:'causeway-terrace'}});
   session.setView(inputs.view??pose(focus==='joint'));
   host.scene.select(asset.id);
  }catch(error){
   if(!asset){geometry.dispose();material.dispose();}
   object.dispose();
   await session.dispose();
   throw error;
  }

  return {operations,read,snapshotInputs,mount({document,invoke}){
   const properties=document.createElement('section');
   properties.setAttribute('aria-label','Basalt terrace');
   const heading=document.createElement('h3');heading.textContent='Basalt terrace';
   const status=document.createElement('p');status.setAttribute('role','status');status.hidden=true;
   const showError=error=>{status.hidden=false;status.textContent=error.message;};
   const act=(name,value)=>invoke(name,value).then(result=>{
    status.hidden=true;return result;
   }).catch(showError);

   function row(labelText,field){
    const label=document.createElement('label'),text=document.createElement('span');
    label.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0';
    text.textContent=labelText;
    text.style.whiteSpace='nowrap';
    field.setAttribute('aria-label',labelText);
    label.append(text,field);return {label,text};
   }

   const surface=document.createElement('select');
   surface.className='transform-input';
   surface.style.width='60%';
   for(const name of modes){const option=document.createElement('option');option.value=option.textContent=name;surface.append(option);}
   const surfaceRow=row('Surface view',surface);
   surface.onchange=()=>act('setMode',surface.value);

   const relief=document.createElement('input');
   relief.type='number';relief.className='transform-input';relief.min='.1';relief.step='any';
   const reliefRow=row('Relief (mm)',relief);
   relief.oninput=()=>{
    if(relief.valueAsNumber>0&&relief.validity.valid)act('setRelief',relief.valueAsNumber);
   };
   relief.onblur=()=>{relief.value=String(source.relief*1000);};
   reliefDrag=host.controls.installNumberDrag({input:relief,grip:reliefRow.text,step:.1});

   const repeat=document.createElement('input');
   repeat.type='checkbox';repeat.onchange=()=>act('setTiled',repeat.checked);
   const repeatRow=row('Show neighboring tiles',repeat);
   const legend=document.createElement('p');
   legend.className='small';
   legend.textContent='Orange marks the upper seam. Teal marks the new contact below.';

   const frames=document.createElement('div');
   frames.style.cssText='display:flex;flex-wrap:wrap;gap:6px';
   function button(text,action){
    const element=document.createElement('button');
    element.type='button';element.className='btn';element.textContent=text;element.onclick=action;
    return element;
   }
   frames.append(button('Frame joint',()=>act('frameJoint')),button('Frame tile',()=>act('frameTile')));

   const training=document.createElement('details'),summary=document.createElement('summary');
   summary.textContent='Training';
   training.append(summary,button('Download source recipe',async()=>{
    const recipe=await act('sourceRecipe');
    if(!recipe)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(recipe,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='causeway-joint-terrace.json';
    link.click();setTimeout(()=>URL.revokeObjectURL(url),0);
   }));

   syncControls=()=>{
    surface.value=mode;
    repeat.checked=tiled;
    if(document.activeElement!==relief||relief.readOnly)relief.value=String(source.relief*1000);
    legend.hidden=mode!=='Joint exchange';
   };
   syncControls();
   properties.append(heading,surfaceRow.label,reliefRow.label,repeatRow.label,legend,frames,training,status);
   seating=host.controls.mountObject({asset,properties,onSelected:syncControls});
  },async dispose(){
   seating?.dispose();
   reliefDrag?.dispose();
   await session.dispose();
   object.dispose();
  }};
 },
};

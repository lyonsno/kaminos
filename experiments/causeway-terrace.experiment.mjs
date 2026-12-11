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
export default {id:'causeway-terrace',title:'Giant’s Causeway — eroded step',
 async create({host,inputs={},record,updateInputs=()=>{}}){
  let source=terraceConfig(inputs.source),mode=inputs.mode??modes[0],tiled=inputs.tiled??true;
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
  const sync=()=>{
   object.scale.set(source.width,source.relief,source.depth);
   object.position.y=formation.baseDepth*source.relief;
   object.count=tiled?9:1;object.computeBoundingSphere();
   geometry.setAttribute('color',attributes[modes.indexOf(mode)]);
   session.redraw();
  };
  const pose=close=>{
   const y=source.relief*(formation.baseDepth-(close ? .50 : .48));
   // OrbitControls limits dolly distance on this centimetre-scale material.
   // Use optical zoom at a legal orbit radius for both framing actions.
   return {target:[0,y,0],position:[.16,y+.37,.5],fov:42,
    zoom:(close ? .33 : .095)/Math.max(.012,source.width/4)};
  };
  let asset,modeInput,repeatInput,reliefInput,reliefDrag;
  try{sync();asset=await session.attach(root,{owned:true,metadata:{type:'experiment',label:root.name,source:'causeway-terrace'}});
   session.setView(inputs.view??pose(inputs.focus==='joint'));
  }catch(e){object.dispose();geometry.dispose();material.dispose();await session.dispose();throw e;}
  const read=()=>({source:{...source},mode,tiled,objectId:asset.id,trianglesPerTile:terraceMesh().count,
   exchange:formation.exchange,view:session.readView()});
  const edit=kind=>{sync();if(modeInput)modeInput.value=mode;if(repeatInput)repeatInput.checked=tiled;if(reliefInput)reliefInput.value=String(source.relief*1000);updateInputs({...inputs,source:{...source},mode,tiled});record({kind,phase:'applied',effective:read()});return read();};
  const operations={
   setRelief(mm){source=terraceConfig({...source,relief:mm/1000});return edit('terrace.relief');},
   setMode(value){if(!modes.includes(value))throw Error('Unknown terrace view');mode=value;return edit('terrace.mode');},
   setTiled(value){if(typeof value!=='boolean')throw Error('Expected repeat toggle');tiled=value;return edit('terrace.tiling');},
   frameJoint(){return session.setView(pose(true));},frameTile(){return session.setView(pose(false));},
   async registerTraining({path}){
    const response=await fetch('/api/neural-material-sources',{method:'POST',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({path,recipe:{sourceKind:'causeway',source:{...source},trainingRecipe:'author-web-spatial-v1',receiver:'grazing-angle-gooch-goblin',fit:{resolution:512,steps:30000,batch:2048,samples:8,bounces:2}}})});
    const result=await response.json();if(!response.ok)throw Error(result.error??'Could not register source');return result;
   }
  };
  return {operations,read,mount({root:panel,document,invoke}){
   function control(text,tag){const l=document.createElement('label'),el=document.createElement(tag);l.append(text+' ',el);panel.append(l);return el;}
   function button(name,operation){const b=document.createElement('button');b.textContent=name;b.onclick=()=>invoke(operation);panel.append(b);}
   const m=modeInput=control('Surface','select');for(const name of modes){const o=document.createElement('option');o.value=o.textContent=name;m.append(o);}
   m.value=mode;m.onchange=()=>invoke('setMode',m.value);
   const depth=reliefInput=control('Relief (mm)','input');depth.type='number';depth.step='.1';depth.min='.1';depth.value=String(source.relief*1000);
   depth.className='transform-input';depth.setAttribute('aria-label','Relief (mm)');
   const grip=document.createElement('span');grip.textContent='Relief (mm) ';depth.parentNode.firstChild.replaceWith(grip);
   depth.oninput=()=>{if(depth.valueAsNumber>0)invoke('setRelief',depth.valueAsNumber);};
   depth.onchange=()=>{depth.value=String(source.relief*1000);};
   reliefDrag=host.controls.installNumberDrag({input:depth,grip,step:.1});
   const repeat=repeatInput=control('Show neighboring tiles','input');repeat.type='checkbox';repeat.checked=tiled;repeat.onchange=()=>invoke('setTiled',repeat.checked);
   button('Frame joint exchange','frameJoint');button('Frame tile','frameTile');
   const key=document.createElement('p');key.textContent='In Joint exchange, orange follows the upper seam. Teal follows the new contact below.';panel.append(key);
   const p=control('Training source file','input');p.value='causeway/joint-terrace.json';
   const reg=document.createElement('button'),status=document.createElement('p');reg.textContent='Register for training';
   reg.onclick=()=>invoke('registerTraining',{path:p.value}).then(v=>status.textContent='Saved '+v.path,e=>status.textContent=e.message);
   panel.append(reg,status);
  },async dispose(){reliefDrag?.dispose();await session.dispose();object.dispose();}};
 }};

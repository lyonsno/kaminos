import * as THREE from '../lib/three.core.js';
import {hillside,middleBed} from './hill-terrain/strata-source.mjs';
import {defaults} from './hill-terrain/strata.mjs';

const id='hill-strata',title='Hill · cut a jointed hillside';
const shades={cap:0xc0a17c,middle:0x906d53,bench:0xad9480,soil:0x777853};
function geometry(part) {
  const pos=[];
  for(const face of part.faces)for(let k=2;k<face.length;k++)
    for(const i of [face[0],face[k-1],face[k]])pos.push(...part.vertices[i].map((v,j)=>v-part.center[j]));
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.computeVertexNormals();return g;
}
export default {id,title,async create({host,inputs={}}){
  const session=await host.scene.open(), root=new THREE.Group(), geos=[], mats=[];
  let recipe={...defaults,...inputs.recipe},mode=inputs.mode??'local',source,slabs=[],middle=[],fronts=[];
  let worker=null,history=null,frame=0,playing=inputs.play??true,elapsed=0,error='',sync=()=>{};
  let queuedFrame=inputs.frame??0;
  function clear(){
    root.clear();geos.forEach(g=>g.dispose());mats.forEach(m=>m.dispose());geos.length=mats.length=0;
  }
  function mesh(part){
    const g=geometry(part);
    // Small mineral differences make individual joints legible on the shared face.
    const tint=new THREE.Color(shades[part.kind]);
    if(part.kind==='cap')tint.multiplyScalar(.92+.12*(.5+.5*Math.sin(7.13*part.id)));
    const m=new THREE.MeshStandardMaterial({color:tint,roughness:.94});
    const obj=new THREE.Mesh(g,m);obj.position.fromArray(part.center);
    root.add(obj);geos.push(g);mats.push(m);return obj;
  }
  function draw(){
    const f=history?.frames[frame];if(!f)return;
    for(let row=0;row<middle.length;row++)if(fronts[row]!==f.faces[row]){
      const part=middleBed(row,1.8-f.faces[row],recipe.seed),obj=middle[row];
      const index=geos.indexOf(obj.geometry);
      obj.geometry.dispose();obj.geometry=geometry(part);geos[index]=obj.geometry;
      obj.position.fromArray(part.center);fronts[row]=f.faces[row];
    }
    const missing=new Set(f.missing);
    slabs.forEach((obj,i)=>{obj.quaternion.identity();obj.position.fromArray(source.slabs[i].center);obj.visible=!missing.has(i);});
    f.groups.forEach((group,j)=>{
      const pose=f.poses[j];if(!pose)return;
      const rot=new THREE.Quaternion().fromArray(pose,3);
      for(const i of group){
        const obj=slabs[i];obj.visible=true;obj.quaternion.copy(rot);
        obj.position.fromArray(source.slabs[i].center).sub(new THREE.Vector3().fromArray(f.origins[j]))
          .applyQuaternion(rot).add(new THREE.Vector3().fromArray(pose));
      }
    });
    session.redraw();sync();
  }
  function launch(){
    worker?.terminate();history=null;error='';frame=0;elapsed=0;
    clear();source=hillside(recipe);
    for(const p of [...source.bench,...source.soil])mesh(p);
    slabs=source.slabs.map(mesh);fronts=source.strips.map(()=>1.8);
    middle=source.strips.map((_,row)=>mesh(middleBed(row,0,recipe.seed)));
    const w=new Worker(new URL('./hill-terrain/strata-worker.mjs',import.meta.url),{type:'module'});worker=w;
    const finish=()=>{w.terminate();worker=null;sync();session.redraw();};
    w.onerror=e=>{if(worker!==w)return;error=e.message;finish();};
    w.onmessage=({data})=>{
      if(worker!==w)return;
      if(data.error)error=data.error;
      else{history=data.history;frame=Math.min(history.frames.length-1,queuedFrame);draw();}
      finish();
    };
    w.postMessage({recipe,mode});session.redraw();sync();
  }
  const read=()=>({id,recipe:{...recipe},mode,playing,frame,last:(history?.frames.length??1)-1,
    phase:history?.frames[frame]?.kind,cut:history?.frames[frame]?.depth,released:history?.frames[frame]?.released,
    total:history?.initialCount,checked:history?.events.find(e=>e.depth===history?.frames[frame]?.depth)?.checked??0,
    broken:history?.events.filter(e=>e.depth<=history?.frames[frame]?.depth).flatMap(e=>e.failures).length??0,
    busy:!!worker,error});
  const ops={read,recipe:()=>({recipe:{...recipe},mode,frame,play:playing,view:session.readView()}),
    configure(v){if(v.mode && !['local','whole'].includes(v.mode))throw Error('Unknown support calculation');
      for(const k of Object.keys(defaults))if(k in v)recipe[k]=v[k];
      mode=v.mode??mode;queuedFrame=0;playing=true;launch();return read();},
    seek(v){if(!history)return read();frame=Math.max(0,Math.min(history.frames.length-1,Math.round(v)));playing=false;draw();return read();},
    play(){if(history&&frame===history.frames.length-1)frame=0;playing=true;elapsed=0;draw();return read();},
    pause(){playing=false;sync();return read();}};
  const off=session.onFrame(({deltaSeconds})=>{
    if(!playing||!history)return;
    elapsed+=deltaSeconds;
    const delay=history.frames[frame].kind==='Rockfall'?1/15:.23;
    if(elapsed<delay)return;elapsed=0;
    if(frame<history.frames.length-1)frame++;else playing=false;
    draw();
  });
  await session.attach(root,{owned:true,metadata:{label:title,type:'experiment',source:id}});
  session.setView(inputs.view??{position:[14,9,16],target:[-.7,2,0],fov:42});launch();
  return {read,operations:ops,dispose(){off();worker?.terminate();clear();return session.dispose();},
    mount({root:panel,document:d,invoke}){
      function field(name,tag){
        const l=d.createElement('label'),el=d.createElement(tag);l.textContent=name+' ';el.setAttribute('aria-label',name);
        l.append(el);panel.append(l);return el;
      }
      const calc=field('Attached rock calculation','select');
      for(const [v,t] of [['local','Follow support from the cut'],['whole','Check the entire ledge']]){
        const o=d.createElement('option');o.value=v;o.textContent=t;calc.append(o);
      }
      calc.onchange=()=>invoke('configure',{mode:calc.value});
      function number(name,key,min,max,step){
        const el=field(name,'input');el.type='number';Object.assign(el,{min,max,step,value:recipe[key]});
        el.onchange=()=>{if(el.checkValidity()&&el.value!=='')invoke('configure',{[key]:Number(el.value)});};
      }
      number('Excavation depth (m)','depth',0,6.5,.25);
      number('Width along the face (m)','reach',0,15,1.5);
      number('Cut centre along the face (m)','location',-7.5,7.5,.75);
      number('Lip joint offset (m)','jointOffset',-.85,.85,.05);
      const bar=field('Excavation and fall','input');bar.type='range';bar.min=0;bar.step=1;bar.oninput=()=>invoke('seek',Number(bar.value));
      const btn=d.createElement('button'),msg=d.createElement('p');panel.append(btn,msg);
      btn.onclick=()=>invoke(playing?'pause':'play');
      sync=()=>{const s=read();calc.value=mode;bar.max=s.last;bar.value=frame;bar.disabled=btn.disabled=!history;
        btn.textContent=playing?'Pause':'Play';
        msg.textContent=error||(!history?'Calculating joint loads and rockfall…':
          s.phase+' · '+s.cut.toFixed(2)+' m cut · '+s.broken+' broken joints · '+s.released+' released · '+s.checked+'/'+s.total+' slabs checked in this cut');};sync();
    }};
}};

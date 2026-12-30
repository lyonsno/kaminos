import {createSheet} from './hand-sheet.mjs';
import {step} from './hand-release.mjs';

const pack=flags=>btoa(String.fromCharCode(...flags.reduce((bytes,flag,i)=>{
  if(flag)bytes[i>>3]|=1<<(i%8);return bytes;
},new Uint8Array(Math.ceil(flags.length/8)))));
function unpack(value,count){
  const bytes=atob(value);
  if(bytes.length!==Math.ceil(count/8))throw Error('This peel state has a different sheet topology');
  return Array.from({length:count},(_,i)=>!!(bytes.charCodeAt(i>>3)&(1<<(i%8))));
}

// Sparse, exact doubles in corner order. Omit untouched triangles. A corner
// on each side of a tear can occupy a different place at the same rest UV.
function encode(cells,field,reference){
  // Share an exact repeated position only. Split lips can share the
  // original vertex index while carrying two different current positions.
  const written=[],shared=[],values=[],previous=[];
  const same=(p,q)=>p.x===q.x&&p.y===q.y&&p.z===q.z;
  for(const c of cells)for(let i=0;i<3;i++){
    const p=c[field][i],id=c.ids[i];
    const changed=!c.removed&&!same(p,c[reference][i]);
    const repeat=changed&&previous[id]&&same(p,previous[id]);
    written.push(changed);shared.push(repeat);
    if(changed&&!repeat){values.push(p.x,p.y,p.z);previous[id]=p;}
  }
  const buffer=new DataView(new ArrayBuffer(values.length*8));
  values.forEach((v,i)=>buffer.setFloat64(i*8,v));
  let bytes='';
  for(let i=0;i<buffer.byteLength;i++)bytes+=String.fromCharCode(buffer.getUint8(i));
  return {written:pack(written),shared:pack(shared),xyz:btoa(bytes)};
}
function decode(cells,field,reference,pose){
  if(typeof pose?.xyz!=='string'||typeof pose.written!=='string'||typeof pose.shared!=='string')throw Error('Missing enamel pose');
  const written=unpack(pose.written,cells.length*3),shared=unpack(pose.shared,cells.length*3);
  const data=atob(pose.xyz),previous=[];
  if(data.length!==written.filter((v,i)=>v&&!shared[i]).length*24)throw Error('Incomplete enamel pose');
  const buffer=new DataView(Uint8Array.from(data,ch=>ch.charCodeAt(0)).buffer);
  let offset=0;
  function read(){
    const v=buffer.getFloat64(offset);offset+=8;
    if(!Number.isFinite(v))throw Error('Invalid enamel pose');
    return v;
  }
  for(const c of cells)for(let i=0;i<3;i++){
    const j=c.id*3+i,id=c.ids[i];
    if(shared[j]&&(!written[j]||!previous[id]))throw Error('Invalid shared enamel pose');
    if(written[j]&&!shared[j])previous[id]={x:read(),y:read(),z:read()};
    Object.assign(c[field][i],written[j]?previous[id]:c[reference][i]);
  }
}

export function damage(sheet){
  const {cells,seams,fall}=sheet;
  return {version:2,bonds:pack(cells.map(c=>c.bonded)),removed:pack(cells.map(c=>c.removed)),
    tears:pack(seams.map(e=>e.broken)),pose:encode(cells,'p','rest'),
    fall:fall&&{awake:pack(cells.map(c=>fall.awake.has(c))),previous:encode(cells,'prev','p'),
      remainder:fall.remainder,quiet:fall.quiet}};
}

export function restore(state){
  const s=createSheet();
  if(!state)return s;
  if(state.version!==1&&state.version!==2)throw Error('Unknown enamel peel state');
  const bonds=unpack(state.bonds,s.cells.length),removed=unpack(state.removed,s.cells.length),tears=unpack(state.tears,s.seams.length);
  for(const c of s.cells){c.bonded=bonds[c.id];c.removed=removed[c.id];}
  s.seams.forEach((e,i)=>{e.broken=tears[i];});
  if(state.version===1){s.reseat();return s;}
  decode(s.cells,'p','rest',state.pose);
  if(state.fall===null){
    for(const c of s.cells)for(let i=0;i<3;i++)Object.assign(c.prev[i],c.p[i]);
  }else{
    const {remainder,quiet,previous,awake}=state.fall??{};
    if(!Number.isFinite(remainder)||remainder<0||remainder>=step||!Number.isInteger(quiet)||quiet<0||quiet>=10)
      throw Error('Invalid enamel fall clock');
    const mask=unpack(awake,s.cells.length);
    const moving=s.cells.filter(c=>mask[c.id]);
    if(moving.some(c=>c.bonded||c.removed))throw Error('Invalid moving enamel');
    decode(s.cells,'prev','p',previous);
    s.resume(new Set(moving),{remainder,quiet});
    if(!s.settling)throw Error('Missing moving enamel');
  }
  return s;
}

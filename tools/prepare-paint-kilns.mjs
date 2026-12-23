// Run "node tools/prepare-paint-kilns.mjs /path/to/generated-meshes" from
// this checkout. The stock mesh stays untouched. Only this particular scan
// has its open door at these coordinates.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {buildSceneDocument} from '../scene-persistence-core.js';

const folder=process.argv[2];
if(!folder)throw Error('Supply the generated-meshes directory');
const source='trellis-kiln-mlx1024-corrected-conditioning-texture-500k-20261030.glb';
const sha=buffer=>createHash('sha256').update(buffer).digest('hex');
const data=readFileSync(join(folder,source));
if(sha(data)!=='76de2faa3c414cc071d7d358846ecc4802e951f546bcd9e052c9a32fb6116ea4')
 throw Error('Wrong kiln revision. Door coordinates are specific to the original asset.');
const end=20+data.readUInt32LE(12);
const doc=JSON.parse(data.toString('utf8',20,end)),bin=data.subarray(end+8);
const primitives=doc.meshes[0].primitives;
const indices=doc.accessors[0],position=doc.accessors[1];
const offset=a=>(doc.bufferViews[a.bufferView].byteOffset??0)+(a.byteOffset??0);
const input=new Uint32Array(bin.buffer,bin.byteOffset+offset(indices),indices.count);
const xyz=new Float32Array(bin.buffer,bin.byteOffset+offset(position),position.count*3);
const body=[],door=[];
for(let i=0;i<input.length;i+=3){
 const a=input[i],b=input[i+1],c=input[i+2];
 const center=k=>(xyz[3*a+k]+xyz[3*b+k]+xyz[3*c+k])/3;
 const z=center(2);
 (z>.25||(z>.23&&center(0)<-.32)?door:body).push(a,b,c);
}
if(!body.length||!door.length||body.length+door.length!==input.length)throw Error('Invalid door partition');
function part(ids,byteOffset){
 let min=Infinity,max=-Infinity;
 for(const i of ids){min=Math.min(i,min);max=Math.max(i,max);}
 return {...indices,count:ids.length,min:[min],max:[max],byteOffset};
}
input.set(body);input.set(door,body.length);
doc.accessors[0]=part(body,0);
primitives.push({...primitives[0],indices:doc.accessors.length,material:doc.materials.length});
doc.accessors.push(part(door,body.length*4));
doc.materials[0].name='Kiln body';
doc.materials.push({...doc.materials[0],name:'Enamel door'});
const json=Buffer.from(JSON.stringify(doc));
const pad=Buffer.alloc((4-json.length%4)%4,32);
const glb=Buffer.concat([data.subarray(0,20),json,pad,data.subarray(end)]);
glb.writeUInt32LE(glb.length,8);glb.writeUInt32LE(json.length+pad.length,12);
const mesh='artful-two-slot-kiln-'+sha(glb).slice(0,18)+'.glb',output=join(folder,mesh);
if(!existsSync(output))writeFileSync(output,glb,{flag:'wx'});
if(sha(readFileSync(output))!==sha(glb))throw Error('Existing two-slot asset differs');
const objects=['west','east'].map((side,i)=>({
 id:'kiln-'+side,type:'glb',source:'/api/read?root=generated-meshes&path='+mesh,
 fileName:mesh,label:i?'East kiln':'West kiln',
 transform:{position:[i?1.33:-1.33,0,i?0:-.25],rotation:[0,i?-.98:-.88,0],scale:[2.6,2.6,2.6]}
}));
const scene=buildSceneDocument({objects,selectionIds:[],
 camera:{position:[1.85,1.75,9.85],target:[-.1,-.06,0],fov:34},
 environment:{name:'sunset',exposure:1.1,intensity:1.1,rotation:5.7,showBackground:false,ground:{visible:true,height:-.998}},backdrop:false});
const name=process.argv[3]??'Artful-Paint-Kilns.kaminos.json';
writeFileSync(join('scenes',name),JSON.stringify(scene,null,2),{flag:'wx'});
console.log(JSON.stringify({source,mesh,sha256:sha(glb),scene:name,body:body.length/3,door:door.length/3}));

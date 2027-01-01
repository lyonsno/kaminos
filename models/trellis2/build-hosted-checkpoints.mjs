// Pack a prepared checkpoint package for static hosting: files of about 64 MB in the order generation
// reads them, and one index. Values are copied byte for byte from the package.
// Usage: node models/trellis2/build-hosted-checkpoints.mjs --package <checkpoints-dir> --out <dir>
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {generationRoles,validateGenerationCheckpoints} from './generation-inputs.js';
import {generationTensorStorage} from './generation-storage.js';
import {HOSTED_SCHEMA,hostedManifest} from './hosted-checkpoints.js';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const FILE_BYTES=64*1024*1024;
// The public files each part came from, pinned to a commit.
const TRELLIS={repo:'microsoft/TRELLIS.2-4B',revision:'af44b45f2e35a493886929c6d786e563ec68364d',license:'MIT'};
const origin=(role,identity)=>role==='dino'?{repo:'facebook/dinov3-vitl16-pretrain-lvd1689m',revision:identity.revision,license:'DINOv3 License'}:
  role==='occupancyDecoder'?{repo:'microsoft/TRELLIS-image-large',revision:'25e0d31ffbebe4b5a97464dd851910efc3002d96',license:'MIT'}:TRELLIS;

// Groups in reading order. Each starts a new file, so packages that share a part share its files.
export function hostedGroups(manifest){
  const groups=[['dino',[...Object.values(manifest.dino.prefix),...manifest.dino.layers.flatMap(layer=>Object.values(layer))]]];
  const block=key=>Number(/^blocks?\.?(\d+)/.exec(key)?.[1]??-1);
  for(const role of generationRoles(manifest)){
    const entries=Object.entries(manifest.models[role].tensors).map(([key,name],i)=>({key,name,i}));
    entries.sort((a,b)=>block(a.key)-block(b.key)||a.i-b.i);
    groups.push([role,entries.map(e=>e.name)]);
  }
  const shared=Object.keys(manifest.tensors).filter(name=>name.startsWith('shared.')||name==='sparse.phases'),seen=new Set(shared);
  const out=[['shared',shared]];
  for(const [role,names] of groups)out.push([role,names.filter(name=>!seen.has(name)&&seen.add(name))]);
  const image=new Set([manifest.image?.pixelTensor,manifest.image?.highResolution?.pixelTensor]);
  for(const name of Object.keys(manifest.tensors))if(!seen.has(name)&&!image.has(name))throw Error(`tensor belongs to no model part: ${name}`);
  return out;
}

export function buildHostedCheckpoints(root,out,{fileBytes=FILE_BYTES,check=validateGenerationCheckpoints,expand=hostedManifest}={}){
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json')));
  check(manifest);fs.mkdirSync(out,{recursive:true});
  const files=[],tensors={};
  for(const [role,names] of hostedGroups(manifest)){
    let parts=[],size=0,part=0;
    const flush=()=>{
      if(!size)return;
      const bytes=Buffer.concat(parts),file=`${role}-${String(part++).padStart(2,'0')}.bin`;
      fs.writeFileSync(path.join(out,file),bytes);files.push({file,byteLength:size,sha256:sha(bytes)});parts=[];size=0;
    };
    for(const name of names){
      const row=manifest.tensors[name],storage=generationTensorStorage(row),raw=fs.readFileSync(path.join(root,storage.file));
      if(raw.length!==storage.byteLength||sha(raw)!==storage.sha256)throw Error(`package tensor changed: ${name}`);
      if(size&&size+raw.length>fileBytes)flush();
      tensors[name]=[files.length,size,raw.length,row.shape,row.sha256,...(storage.encoding==='f32-le'?[]:[storage.encoding,storage.sha256])];
      parts.push(raw);size+=raw.length;
    }
    flush();
  }
  // Local paths stay out of the public index; the model checks only the file name.
  const identity=(role,{path:p,resolvedPath,files:f,...rest})=>({...rest,...origin(role,rest),path:path.basename(p),
    ...(f?{files:Object.fromEntries(Object.entries(f).map(([k,{path:_,...v}])=>[k,v]))}:{})});
  const index={schema:HOSTED_SCHEMA,pipelineType:manifest.pipelineType,meshResolution:manifest.meshResolution,seed:manifest.seed,
    ...(manifest.samplingSteps===undefined?{}:{samplingSteps:manifest.samplingSteps}),
    dino:{...manifest.dino,identity:identity('dino',manifest.dino.identity)},
    models:Object.fromEntries(Object.entries(manifest.models).map(([role,m])=>[role,{...m,identity:identity(role,m.identity)}])),files,tensors};
  expand(index);
  const {tensors:rows,...head}=index,lines=Object.entries(rows).map(([k,v])=>`${JSON.stringify(k)}:${JSON.stringify(v)}`);
  const text=`${JSON.stringify(head).slice(0,-1)},\n"tensors":{\n${lines.join(',\n')}\n}}\n`,file=`trellis2-${manifest.pipelineType}.json`;
  fs.writeFileSync(path.join(out,file),text);
  return {index:file,indexSha256:sha(text),indexBytes:text.length,files:files.length,tensors:lines.length,weightBytes:files.reduce((n,f)=>n+f.byteLength,0)};
}

if(process.argv[1]&&path.resolve(process.argv[1])===import.meta.filename){
  const {values}=parseArgs({options:{package:{type:'string'},out:{type:'string'}}});
  if(!values.package||!values.out)throw Error('--package <checkpoints-dir> and --out <dir> are required');
  console.log(JSON.stringify(buildHostedCheckpoints(path.resolve(values.package),path.resolve(values.out)),null,1));
}

import {MIXING_RECIPE,WORKED_EARTH_RECIPE,LARGE_WORKED_EARTH_RECIPE,DEEP_WORKED_EARTH_RECIPE,placeMixingIngredients} from './mixing-recipe.mjs';
import {makeEarthState,packMaterial,materialMasses,tetVolume,metric,retainMaterial} from './material.mjs';
import {CLAY_LINK_KIND,CLAY_LINKS_PER_OWNER} from './clay-state.mjs';

// Two fixed local material lattices. The particles and lattice share one matrix
// mass budget; particles carry half, and continuum support nodes carry half.
export function makeRegionState({samplesPerRegion=1536,gritCount,seed=71,slabSize=null,notch=true,compaction=false,mixing=false,worked=false,largeWorked=false,deepWorked=false,clodPair=false,clay=false}={}){
 if(deepWorked&&(!worked||largeWorked))throw Error('Deep worked earth uses the original tray footprint');
 if(clodPair&&(!clay||deepWorked||largeWorked))throw Error('The two-clod fixture requires the clay tray');
 const pairRecipe={...DEEP_WORKED_EARTH_RECIPE,clodsAcross:1,layers:2,gravel:4,sand:8,crumb:12,seamGap:.00035};
 const workedRecipe=clodPair?pairRecipe:worked?(deepWorked?DEEP_WORKED_EARTH_RECIPE:largeWorked?LARGE_WORKED_EARTH_RECIPE:WORKED_EARTH_RECIPE):null;
 const recipe=workedRecipe??MIXING_RECIPE;
 gritCount??=mixing?recipe.gravel+recipe.sand:24;
 if(!Number.isSafeInteger(samplesPerRegion)||samplesPerRegion<1||!Number.isSafeInteger(gritCount)||gritCount<1)throw Error('Positive material populations required');
 if(slabSize!==null&&(!Number.isSafeInteger(slabSize)||slabSize<2))throw Error('A slab requires at least two patches per side');
 if(worked&&!mixing)throw Error('Worked earth requires the graded mixing tray');
 if(clay&&!worked)throw Error('Clay requires the worked earth tray');
 const patchCount=workedRecipe?.clodsAcross??slabSize;
 if(mixing&&(!compaction||gritCount!==recipe.gravel+recipe.sand))throw Error('Mixing requires the graded recipe and a continuous bed');
 if(compaction&&slabSize!==null)throw Error('Compaction requires a continuous bed');
 const layers=workedRecipe?.layers??1,layerSize=patchCount**2;
 const regionCount=patchCount!==null?layers*layerSize:compaction?1:2;
 const pitchX=worked?.008:.0075,pitchZ=worked?.0046:.0086,halfX=worked?.00390:.00365,halfZ=worked?.00220:.0042;
 const center=g=>patchCount===null?[(g?1:-1)*.00385,0]:[
  (g%patchCount-(patchCount-1)/2)*pitchX,(Math.floor((g%layerSize)/patchCount)-(patchCount-1)/2)*pitchZ];
 const base=makeEarthState({count:gritCount,width:largeWorked?.048:compaction?.032:slabSize===null?.026:slabSize*pitchX+.012,
  depth:largeWorked?.0312:compaction?.022:slabSize===null?.016:slabSize*pitchZ+.012,radius:.00042,clods:0,materialLevels:0,seed});
 const nodes=[],tets=[],nx=compaction&&!worked?12:3,ny=compaction&&!mixing?3:2,nz=compaction&&!worked?7:2;
 const nodeId=(g,x,y,z)=>((g*(nz+1)+z)*(ny+1)+y)*(nx+1)+x;
 const shape=(g,u,v,w)=>{
  if(worked){
   const [cx,cz]=center(g),x=cx+u*halfX,z=cz+w*halfZ;
   // Neighboring clods share the same warp, keeping an irregular edge without
   // creating initial overlap. Each clod has its own shallow relief.
   const column=g%layerSize,layer=Math.floor(g/layerSize);
   const h=WORKED_EARTH_RECIPE.depth*(.86+.19*Math.sin(column*2.4)+.08*Math.cos(350*x+430*z));
   const baseY=layer?(layer-1)*workedRecipe.layerPitch+h+workedRecipe.seamGap:0;
   const height=layer?workedRecipe.layerThickness:h;
   return [x+.00065*Math.sin(z*930+x*170),.00018+baseY+v*height,z+.00043*Math.sin(x*760)];
  }
  if(compaction)return [u*.012,.00012+v*((mixing?MIXING_RECIPE.depth:.0043)+.00014*Math.sin(470*u*.012+560*w*.007)),w*.007];
  if(slabSize!==null){
   const [x,z]=center(g);
   return [x+u*halfX,.00015+v*(.0062+.00025*Math.sin(130*(x+u*halfX)+80*(z+w*halfZ))),z+w*halfZ];
  }
  return [(g?1:-1)*.00385+u*.00365*(1-.10*w*w-.08*(2*v-1)**2),.00015+v*.0062*(1-.10*u*u-.08*w*w),w*.0042*(1-.08*u*u)];
 };
 for(let g=0;g<regionCount;g++){
  for(let z=0;z<=nz;z++)for(let y=0;y<=ny;y++)for(let x=0;x<=nx;x++){const p=shape(g,x/nx*2-1,y/ny,z/nz*2-1);nodes.push({p,v:[0,0,0],reference:[...p],region:g});}
  for(let z=0;z<nz;z++)for(let y=0;y<ny;y++)for(let x=0;x<nx;x++){
   const corners=[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]].map(([a,b,c])=>nodeId(g,x+a,y+b,z+c));
   for(const local of [[0,5,1,6],[0,1,2,6],[0,2,3,6],[0,3,7,6],[0,7,4,6],[0,4,5,6]]){const ids=local.map(i=>corners[i]);if(tetVolume(...ids.map(i=>nodes[i].p))<0)[ids[1],ids[2]]=[ids[2],ids[1]];const p=ids.map(i=>nodes[i].p);tets.push({ids,rest:tetVolume(...p),plastic:metric(p),damage:0,group:g,level:0,...(compaction?{packing:1}:{})});}
  }
 }
 const material={nodes,tets,density:1600,supportMassFraction:.5,ties:[],generation:0},mass=materialMasses(material),referenceMatrixMass=mass.reduce((a,b)=>a+b,0);
 const crumbCount=mixing?recipe.crumb:0,mobileCount=gritCount+crumbCount;
 const sampleCount=samplesPerRegion*regionCount,grainCount=mobileCount+sampleCount,temporary=new Float32Array(grainCount*24);temporary.set(base.floats);
 const packed=packMaterial({...base,floats:temporary,grainCount,material}),floats=packed.floats,attachments=[],connections=[];
 // Move hard inclusions into the matrix. Their physical contact remains the
 // existing two-sphere path, with off-center impulses and reciprocal reactions.
 for(let i=0;i<gritCount;i++){const o=i*24,[x,z]=center(i%regionCount);
  if(compaction){
   floats[o]=-.009+.018*(i+.5)/gritCount;
   floats[o+1]=.00395;
   floats[o+2]=Math.sin(i*2.4)*.0045;
   continue;
  }
  floats[o]=x+Math.sin(i*2.4)*.0018;floats[o+1]=.0012+((slabSize===null?i:Math.floor(i/regionCount))%4)*.0011;floats[o+2]=z+Math.cos(i*1.9)*.0025;}
 let rng=seed>>>0;const rand=()=>((rng=(Math.imul(rng,1664525)+1013904223)>>>0)/4294967296);
 const ingredients=mixing?placeMixingIngredients({floats,grainCount,massScale:base.massScale,matrixMass:referenceMatrixMass,random:rand,workedRecipe}):null;
 const packetTets=compaction?new Uint32Array(sampleCount+crumbCount).fill(0xffffffff):null;
 const tetsPerRegion=nx*ny*nz*6;
 for(let g=0;g<regionCount;g++){
  const localTets=tets.slice(g*tetsPerRegion,(g+1)*tetsPerRegion),totalVolume=localTets.reduce((v,t)=>v+t.rest,0),m=totalVolume*material.density*(1-material.supportMassFraction)/samplesPerRegion,r=Math.cbrt(3*m/(4*Math.PI*material.density));
  const cumulative=[];let v=0;for(const t of localTets){v+=t.rest;cumulative.push(v);}
  for(let j=0;j<samplesPerRegion;j++){
   const quantile=(j+.5)/samplesPerRegion*totalVolume,index=cumulative.findIndex(v=>v>=quantile),t=localTets[index],cuts=[rand(),rand(),rand()].sort((a,b)=>a-b),weights=[cuts[0],cuts[1]-cuts[0],cuts[2]-cuts[1],1-cuts[2]],p=[0,1,2].map(k=>t.ids.reduce((a,id,i)=>a+nodes[id].p[k]*weights[i],0)),body=mobileCount+g*samplesPerRegion+j,o=body*24;
   const inv=base.massScale/m;
   floats.set([...p,inv,0,0,0,1,0,0,0,r,0,0,0,r,0,0,2,.15+.7*rand(),inv/(.4*r*r),inv/(.4*r*r),inv/(.4*r*r),m],o);
   if(packetTets)packetTets[crumbCount+g*samplesPerRegion+j]=g*tetsPerRegion+index;
   attachments.push({body,nodeIds:t.ids.map(i=>i+grainCount),weights,region:g});
  }
 }
 const bands=[],faceBands=new Int32Array(packed.faceCount).fill(-1),grips=[];
 const bandBySide=new Map();
 function connect(a,b,axis){
  const first=connections.length,span=axis==='x'||axis==='y'?nz:nx,index=bands.length;
  const address=(g,s,t,forward)=>grainCount+(axis==='x'
   ?nodeId(g,forward?nx:0,s,t):axis==='y'
   ?nodeId(g,s,forward?ny:0,t):nodeId(g,t,s,forward?nz:0));
  const pattern=patchCount===null?[[0,0],[1,0],[0,1]]:[[0,0]];
  const across=axis==='y'?nx:ny;
  for(let t=0;t<=span;t++)for(let s=0;s<=across;s++)for(const [ds,dt] of pattern){
   if(s+ds>across||t+dt>span)continue;
   if(worked&&((axis!=='y'&&s===ny)||(t+s+a)%2!==0))continue;
   const i=address(a,s,t,true),j=address(b,s+ds,t+dt,false);
   const rest=Math.hypot(...[0,1,2].map(k=>floats[i*24+k]-floats[j*24+k]));
   connections.push({a:i,b:j,rest});
  }
  bands.push({a,b,first,count:connections.length-first});
  bandBySide.set(a+axis+'+',index);
  bandBySide.set(b+axis+'-',index);
 }
 if(!compaction&&slabSize===null){
  connect(0,1,'x');
  for(let z=0;z<=nz;z++){
   grips.push({node:nodeId(0,0,0,z)+grainCount,region:0});
   grips.push({node:nodeId(1,nx,1,z)+grainCount,region:1});
  }
 }else if(patchCount!==null){
  for(let layer=0;layer<layers;layer++)for(let z=0;z<patchCount;z++)for(let x=0;x<patchCount;x++){
   const g=layer*layerSize+z*patchCount+x;
   if(x+1<patchCount&&!(notch&&z===0&&x===patchCount-2))connect(g,g+1,'x');
   if(z+1<patchCount)connect(g,g+patchCount,'z');
   if(clodPair&&layer===1)for(let k=0;k<=nz;k++)grips.push({node:nodeId(g,nx,ny,k)+grainCount,region:1});
   if(!clodPair&&layer+1<layers)connect(g,g+layerSize,'y');
   if(!worked&&x===0)for(let k=0;k<=nz;k++)grips.push({node:nodeId(g,0,0,k)+grainCount,region:0});
   if(!worked&&x===patchCount-1&&z===0)for(let k=0;k<=nz;k++)grips.push({node:nodeId(g,nx,1,k)+grainCount,region:1});
  }
  for(let f=0;f<packed.faceCount;f++){
   const local=Array.from(packed.triangles.subarray(f*4,f*4+3),i=>i-grainCount);
   const row=nx+1,slice=row*(ny+1),nodesPerClod=slice*(nz+1);
   const region=nodes[local[0]].region,coords=local.map(i=>i%nodesPerClod);
   const side=[['x-',i=>i%row===0],['x+',i=>i%row===nx],['z-',i=>i<slice],['z+',i=>i>=nz*slice],
    ['y-',i=>Math.floor(i/row)%(ny+1)===0],['y+',i=>Math.floor(i/row)%(ny+1)===ny]]
    .find(([,onSide])=>coords.every(onSide));
   if(side)faceBands[f]=bandBySide.get(region+side[0])??-1;
  }
 }
 const bindingStart=attachments.length+connections.length+grips.length;
 const bindings=worked?Array.from({length:gritCount},(_,i)=>bindingStart+i):[];
 const clayStart=bindingStart+bindings.length;
 const clayCrumbCount=clay?Math.floor(crumbCount/2):0;
 const clayOwners=clay?clayCrumbCount+sampleCount:0;
 const linkWords=new Float32Array((clayStart+clayOwners*CLAY_LINKS_PER_OWNER)*16),u=new Uint32Array(linkWords.buffer);
 attachments.forEach((a,i)=>{u.set([a.body,...a.nodeIds.slice(0,3)],i*16);u.set([a.nodeIds[3],0,a.region,0],i*16+4);linkWords.set(a.weights,i*16+8);linkWords.set([.42,0,0,0],i*16+12);});
 connections.forEach((c,j)=>{const i=attachments.length+j;u.set([c.a,c.b,0,0,0,1,2,0],i*16);linkWords.set([worked?.25:.75,c.rest,0,0],i*16+12);});
 grips.forEach((a,j)=>{const i=attachments.length+connections.length+j;u.set([a.node,0,0,0,0,2,a.region,0],i*16);linkWords.set(Array.from(floats.subarray(a.node*24,a.node*24+3)),i*16+8);linkWords.set([.8,0,0,0],i*16+12);});
 bindings.forEach((link,grain)=>{
  u[link*16]=grain;
  u[link*16+5]=3;
 });
 for(let i=0;i<clayOwners;i++){
  const body=i<clayCrumbCount?gritCount+i:mobileCount+i-clayCrumbCount;
  for(let slot=0;slot<CLAY_LINKS_PER_OWNER;slot++){
   const base=(clayStart+i*CLAY_LINKS_PER_OWNER+slot)*16;
   u[base]=body;u[base+5]=CLAY_LINK_KIND;
  }
 }
 return {...packed,preparationHeight:deepWorked?workedRecipe.trayWallHeight+.006:.008,floats,grips,mineralCount:gritCount,sampleCount,samplesPerRegion,regionCount,referenceMatrixMass,compaction,mixing,worked,largeWorked,clodPair,bindings,bindingStart,ingredients,crumbCount,mobileCount,attachments,connections,linkWords,slabSize,notch,bands,faceBands,packetTets,patchPitch:[pitchX,pitchZ],
  ...(deepWorked?{deepWorked,layers,trayWallHeight:workedRecipe.trayWallHeight}:{}),
  ...(clodPair?{trayWallHeight:.001}:{}),
  ...(clay?{clay,clayStart,clayCrumbCount,clayOwners}:{})};
}
export function regionSummary(state){
 const f=state.floats;let matrixMass=0;for(let i=state.mobileCount??state.mineralCount;i<state.grainCount;i++)matrixMass+=f[i*24+23];
 const masses=materialMasses(state.material);matrixMass+=masses.reduce((a,b)=>a+b,0)*(state.material.supportMassFraction??.5);
 return {matrixMass,regions:state.regionCount,samples:state.sampleCount,connections:state.connections.length};
}

export function retainRegionState(state,floats,plastic,links){
 const retained=retainMaterial(state,floats,plastic);
 retained.material.supportMassFraction??=.5;
 return {...retained,tets:plastic.slice(),linkWords:links.slice()};
}

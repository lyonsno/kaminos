// The hairline was marked on the 710 x 360 operator capture, independently
// of the tracer. Recreate its rays in the registered 1181 x 1280 view even
// when the operator orbits, zooms or resizes the Workbench.
// loopSHA names the upstream capture. Also verify the parsed score used
// by the live builder, whose JSON serialization differs from the capture.
export async function registered(fit){
  if(fit.seed!==34||fit.loopSHA!=='c7fed8d8415dae603706f7f72076129d93a4c91e2acc6f387379a049b8f26969'||
     !Array.isArray(fit.strokes)||!globalThis.crypto?.subtle)return false;
  const score=fit.strokes.map(({depth,points})=>({depth,points}));
  const bytes=new TextEncoder().encode(JSON.stringify(score));
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')==='3c7d00538e728582b0079a8e439d540691e9c2b75ec733e915c82b804f162a11';
}
export const originalView={"position":[-2.1791687759173444,1.0775922545554915,-1.4572095973318597],"target":[-0.3329290053698105,-0.2757241139523955,-0.02359195984751703],"up":[0.3957448486343076,0.8654210646317815,0.3072985448566309],"near":0.01,"far":100,"fov":36};
export const profile=[
  216,214,215,215,215,215,215,213,213,213,213,212,212,212,212,212,210,210,210,210,210,210,209,209,
  207,207,207,207,207,207,206,206,206,204,204,204,204,204,204,202,202,202,202,202,201,201,201,201,
  199,199,199,199,199,198,198,198,198,198,198,196,196,198,196,196,195,195,195,195,195,195,194,193,
  193,193,193,192,193,193,192,192,192,192,192,192,192,190,190,190,190,190,189,189,189,189,189,189,
  187,187,189,189,189,187,186,186,188,187,187,186,184,184,183,185,185,184,183,183,182,182,183,183,
  183,182,182,182,181,181,181,181,181,181,179,179,179,179,177,177,178,178,178,175,175,174,177,177,
  177,175,175,175,172,172,173,172,172,173,171,171,171,171,171,170,170
];
export const radius=12;
const norm=a=>a.map(x=>x/Math.hypot(...a));
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

export function rays(){
  const {position:origin,target,up,fov}=originalView;
  const f=norm(target.map((x,i)=>x-origin[i])),r=norm(cross(f,up)),u=cross(r,f);
  const tan=Math.tan(fov*Math.PI/360),aspect=.9229122055674518;
  const result=[];
  for(let offset=-radius;offset<=radius;offset++){
    profile.forEach((y0,i)=>{
      const col=357+i,row=y0+offset;
      const x=(2*(107+(col+.5)*486/710)/1181-1)*aspect*tan;
      const y=(1-2*(377+(row+.5)*246/360)/1280)*tan;
      const direction=norm(f.map((z,j)=>z+x*r[j]+y*u[j]));
      result.push({origin,direction,pixel:col-280+(row-123)*261});
    });
  }
  return result;
}

// Material positions are millimetres on the undeformed coupon. Keep the
// distribution of contributions. Its centroid can fall on an unlit surface.
export function sources({data,ids,indices,triangles}){
  const count=data.length/4;
  const x=new Float32Array(count),z=new Float32Array(count),layer=new Int8Array(count),energy=new Float32Array(count);
  for(let i=0,j=0;i<count;i++,j+=4){
    const id=ids[j+3],v=data[j+2];
    if(!Number.isFinite(v)||v<0)throw Error('Invalid return energy');
    if(id===0xffffffff){
      if(v!==0)throw Error('Light recorded for a miss');
      layer[i]=-1;
      continue;
    }
    const t=triangles[indices[id]];
    if(!t?.rest)throw Error('Unregistered second triangle');
    const [a,b,c]=t.rest,s=data[j],q=data[j+1];
    x[i]=a[0]+s*(b[0]-a[0])+q*(c[0]-a[0]);
    z[i]=a[2]+s*(b[2]-a[2])+q*(c[2]-a[2]);
    layer[i]=t.materialIndex;
    energy[i]=v;
  }
  return {x,z,layer,energy};
}

export const entire={start:0,end:profile.length,offset:0};
export function checkedRegion({start,end,offset}){
  if(![start,end,offset].every(Number.isInteger)||start<0||start>=end||end>profile.length||Math.abs(offset)>radius-4)
    throw Error('Choose a region inside the measured band');
  return {start,end,offset};
}

// The two patches straddle the middle of this 6.4 mm coupon. The split is
// fixed in material space, independent of the light, layer and viewpoint.
// The two flanks are the original screenshot control, four rows either side.
export function measureBand(packet){
  const n=profile.length,count=n*(2*radius+1);
  const {data,ids}=packet,samples=data.length/(count*4);
  if(!Number.isInteger(samples)||!samples||data.length!==ids.length)throw Error('incomplete light query');
  const {x,z,energy,layer}=sources(packet);
  const signal=[new Float64Array(count),new Float64Array(count)];
  for(let i=0;i<energy.length;i++){
    if(energy[i])signal[x[i]<3.2?0:1][i%count]+=energy[i]/samples;
  }
  return {packet,x,z,energy,layer,signal,samples};
}

export function selectBand({packet,x,z,energy,layer,signal,samples},region=entire){
  const {start,end,offset}=checkedRegion(region);
  const {data,ids,indices,triangles}=packet;
  const n=profile.length,count=n*(2*radius+1);
  const points=new Map(),layers=[0,0,0],byLayer=[[0,0,0],[0,0,0]],light=[0,0],contrast=[0,0];
  const center=n*(radius+offset),weight=1/(samples*(end-start));
  for(let sample=0;sample<samples;sample++)for(let ray=center+start;ray<center+end;ray++){
    const i=sample*count+ray,v=energy[i];
    if(v===0)continue;
    const k=x[i]<3.2?0:1;
    byLayer[k][layer[i]]+=v*weight;
    layers[layer[i]]+=v*weight;
    // Bin only the display dots (12.5 µm squares), within a face. The
    // numerical totals above and below use every sample at its actual weight.
    const id=ids[i*4+3],t=triangles[indices[id]];
    const key=id*1024*1024+Math.floor(x[i]*80)*1024+Math.floor(z[i]*80);
    let point=points.get(key);
    if(!point){
      point={group:k,position:[0,0,0],value:0};
      points.set(key,point);
    }
    point.value+=v*weight;
    const u=data[i*4],b=data[i*4+1];
    for(let j=0;j<3;j++)
      point.position[j]+=v*weight*((1-u-b)*t.a[j]+u*t.b[j]+b*t.c[j]);
  }
  for(const p of points.values())for(let j=0;j<3;j++)p.position[j]/=p.value;
  for(let k=0;k<2;k++){
    const y=signal[k];
    for(let i=start+center;i<end+center;i++){
      light[k]+=y[i]/(end-start);
      contrast[k]+=(y[i]-.5*(y[i+n*4]+y[i-n*4]))/(end-start);
    }
  }
  return {samples,light,contrast,layers,byLayer,signal,points:[...points.values()]};
}

import {probe} from './secondary-address.mjs';
import {stripLights} from '../experiments/coating-peel/spray-display.mjs';

// NVlabs/neuralappearance@305b4b9c12, data_generator.slang sample_directions
// and falcor_data_generator.slang. Use Y up in the panel frame, wi toward
// the camera. Both polar angles are uniform in angle, not solid angle.
function uniform(random){
  const x=random();
  if(!Number.isFinite(x)||x<0||x>=1)throw Error('Expected a uniform variate in [0,1)');
  return x;
}
function broadPair(random){
  for(let i=0;i<100;i++){
    const h=uniform(random)*Math.PI/2,d=uniform(random)*Math.PI/2;
    const phi=uniform(random)*2*Math.PI,psi=uniform(random)*2*Math.PI;
    const x=Math.cos(psi)*Math.sin(d),y=Math.sin(psi)*Math.sin(d),z=Math.cos(d);
    // Rotate the difference vector and its reflection about the half vector.
    function direction(sign){
      const r=Math.cos(h)*sign*x+Math.sin(h)*z;
      return [Math.cos(phi)*r-Math.sin(phi)*sign*y,Math.cos(h)*z-Math.sin(h)*sign*x,
        -Math.sin(phi)*r-Math.cos(phi)*sign*y];
    }
    const view=direction(1),broad=direction(-1);
    if(view[1]>=.001&&broad[1]>=0)return {view,broad};
  }
  throw Error('No valid uniform half/difference pair in 100 draws');
}
function angles([x,y,z]){
  return [Math.atan2(z,x),Math.atan2(y,Math.hypot(x,z))].map(a=>a*180/Math.PI);
}
async function choose({view,broad},random,reflect){
  if(uniform(random)<.95)return {view,broad,light:broad,angles:angles(broad),source:'half-difference'};
  for(let i=0;i<100;i++){
    const light=await reflect(view,i);
    if(light===null)continue;
    if(light.length!==3||!light.every(Number.isFinite)||Math.abs(Math.hypot(...light)-1)>1e-5||light[1]<0)
      throw Error('Expected a unit reflection above the panel');
    return {view,broad,light,angles:angles(light),source:'material',attempts:i+1};
  }
  throw Error('No valid material reflection in 100 draws');
}
export async function trainingPair(random,reflect){
  return choose(broadPair(random),random,reflect);
}

// A ray that escapes the scene is still a valid BSDF draw. The strip can
// illuminate from anywhere above the panel, including over an occluder.
export function reflectionAt(paths,i){
  const offset=i*12,id=paths[offset+3];
  if(!Number.isInteger(id)||id< -3||offset+12>paths.length)throw Error('Invalid probe record');
  if(id===-3)throw Error('Lost primary hit during reflection sampling');
  if(id===-2||paths[offset+1]<0)return null;
  return Array.from(paths.subarray(offset,offset+3));
}

// Reuse the first intersection, including occlusion at oblique angles.
// Keep the proposal stream separate from the teacher's radiance samples.
export async function sprayTrainingQuery(teacher,point,random){
  const pair=broadPair(random);
  const ray={origin:point.map((x,i)=>x+2*pair.view[i]),direction:pair.view.map(x=>-x)};
  const [hit]=await teacher.firstHits([ray]);
  if(!hit)return null;
  let paths;
  const shot=await choose(pair,random,async(_,i)=>{
    if(!paths){
      ray.pixel=Math.floor(uniform(random)*2**32);
      paths=await probe(teacher,[ray],100);
    }
    return reflectionAt(paths,i);
  });
  const control=stripLights(...angles(shot.broad));
  return {shot,hit,ray,control,lights:shot.light===shot.broad?control:stripLights(...shot.angles)};
}

// SurfaceTeacher seeds each path with both query index and frame number.
// Keep both fixed across the pair. The teacher still integrates transport
// with its own PDFs. Each training row has unit weight under its proposal.
export async function labelStrips(teacher,{ray,control,lights},samples,frame){
  if(!Number.isSafeInteger(samples)||samples<1||!Number.isInteger(frame)||frame<0||frame>=2**32)
    throw Error('Expected positive samples and an unsigned frame seed');
  const rays=Array(samples).fill(ray);
  async function label(strip){
    teacher.setLights(strip);
    const paths=await teacher.evaluate(rays,{sample:frame});
    // SURFACE_TEACHER_QUERY_WGSL writes alpha one even for black.
    // Direct indexing also rejects holes in a correctly sized array.
    if(paths.length!==samples)throw Error('Incomplete strip label');
    for(let i=0;i<samples;i++){
      const v=paths[i];
      if(v?.[3]!==1||![v[0],v[1],v[2]].every(Number.isFinite))
        throw Error('Missing or invalid strip label at lane '+i);
    }
    return [0,1,2].map(i=>paths.reduce((s,v)=>s+v[i],0)/samples);
  }
  const baseline=await label(control);
  return {baseline,mixed:lights===control?baseline:await label(lights)};
}

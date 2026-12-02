import {DataTexture,RGBAFormat,FloatType,NearestFilter,NoColorSpace,TSL} from './lib/three.webgpu.js';
import {createLocalResponseMaterial} from './fitted-reflectance-material.mjs';
import {parseRgl,packRgl} from './rgl-measured.mjs';
import {rglWgsl} from './rgl-measured-wgsl.mjs';
const {texture,wgsl,wgslFn,uniform,vec3,cos,sin}=TSL;
export function rotateWeave(direction,angle){
 const c=cos(angle),s=sin(angle);
 return vec3(c.mul(direction.x).add(s.mul(direction.y)),c.mul(direction.y).sub(s.mul(direction.x)),direction.z);
}
export async function loadRglMaterial(url,sha256){
 if(!/^[a-f0-9]{64}$/.test(sha256??''))throw Error('Measured source requires its SHA-256');
 const response=await fetch(url);if(!response.ok)throw Error('Measured source HTTP '+response.status);
 const bytes=await response.arrayBuffer(),actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
 if(actual!==sha256)throw Error('Measured source SHA-256 mismatch');
 const source=parseRgl(bytes),packed=packRgl(source),shader=rglWgsl(packed);
 const atlas=new DataTexture(packed.data,packed.width,packed.height,RGBAFormat,FloatType);
 atlas.colorSpace=NoColorSpace;atlas.minFilter=atlas.magFilter=NearestFilter;atlas.generateMipmaps=false;atlas.needsUpdate=true;
 const evaluate=wgslFn(shader.response,[wgsl(shader.helpers)]),angle=uniform(0);
 // Mitsuba convention: wi is the fixed VIEW direction; wo is the LIGHT direction.
 // eval(view,light) already includes the light cosine; do not multiply it again.
 const angularResponse=(view,light)=>evaluate(texture(atlas),rotateWeave(view,angle),rotateWeave(light,angle));
 const result=createLocalResponseMaterial('Measured two-color sari silk',(_uv,_dx,_dy,v,l)=>angularResponse(v,l));
 result.angularResponse=angularResponse;
 result.angle=angle;result.sourceSha256=sha256;result.description=source.description;
 result.material.addEventListener('dispose',()=>atlas.dispose());
 return result;
}

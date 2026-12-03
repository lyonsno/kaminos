import * as THREE from '../../lib/three.webgpu.js';
import {TSL} from '../../lib/three.webgpu.js';
import {chartAddress} from './tracked-fit.mjs';
import {packChart,readTexelWGSL,chartShaders} from './live-chart.mjs';

export function createLiveAppearance(models) {
  const packed=models.map(packChart);
  const textures=packed.map(({width,height,data})=>{
    const texture=new THREE.DataTexture(data,width,height,THREE.RGBAFormat,THREE.FloatType);
    texture.minFilter=texture.magFilter=THREE.NearestFilter;
    texture.generateMipmaps=false;texture.needsUpdate=true;return texture;
  });
  const shaders=chartShaders(models[0].terms);
  const read=TSL.wgslFn(readTexelWGSL),response=TSL.wgslFn(shaders.response,[read]);
  const query=TSL.wgslFn(shaders.query,[read,response]),blend=TSL.wgslFn(shaders.blend,[query]);
  const key=TSL.uniform(30),load=TSL.uniform(1),shift=TSL.uniform(new THREE.Vector2());
  const address=TSL.attribute('restChart','vec3');
  const localEye=TSL.modelWorldMatrixInverse.mul(TSL.vec4(TSL.cameraPosition,1)).xyz;
  // Training rays travel along (+sin(view),-cos(view),0) in specimen space.
  const ray=TSL.positionLocal.sub(localEye).normalize();
  const d=models[0].terms===6?ray.xz:ray.x;
  const material=new THREE.MeshBasicNodeMaterial({side:THREE.DoubleSide});
  material.name='Learned enamel · tracked four-bounce RGB';material.lights=false;
  material.colorNode=blend(...textures.map(t=>TSL.texture(t)),address,TSL.ivec2(...packed.map(p=>p.lastOwner)),d,key,load,shift);
  return {material,packedBytes:packed.reduce((s,p)=>s+p.data.byteLength,0),update(state){key.value=state.key;load.value=state.load;shift.value.set(state.u,state.v);},
    attachAttributes(geometry,source){
      const array=new Float32Array(source.triangles.length*9);
      source.triangles.forEach((tri,i)=>{
        const [owner,x,,z]=chartAddress({identity:tri.identity,surface:tri.surface,rest:tri.rest[0]});
        const dx=x-tri.rest[0][0],dz=z-tri.rest[0][2];
        for(let j=0;j<3;j++)array.set([tri.rest[j][0]+dx,tri.rest[j][2]+dz,owner],9*i+3*j);
      });
      geometry.setAttribute('restChart',new THREE.BufferAttribute(array,3));
    },
    dispose(){material.dispose();for(const t of textures)t.dispose();}
  };
}

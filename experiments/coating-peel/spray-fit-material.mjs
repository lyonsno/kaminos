import {BufferAttribute,MeshBasicNodeMaterial,DoubleSide,TSL,Vector2} from '../../lib/three.webgpu.js';

// Same seven terms as the offline fit, averaged across the far-field studio strip.
export function sprayFitShader(weights){
  if(weights.length!==28 || !weights.every(row=>row.length===3 && row.every(Number.isFinite)))throw Error('Invalid spray-fit coefficients');
  const rows=weights.map(rgb=>'vec3<f32>('+rgb.join(',')+')').join(',\n');
  return `fn sprayFit(normal:vec3<f32>,eye:vec3<f32>,angles:vec2<f32>,layer:f32,opticalDepth:f32)->vec3<f32>{
    let w=array<vec3<f32>,28>(${rows});
    let n=normalize(normal); let v=normalize(eye); let a=radians(angles.x); let b=radians(angles.y);
    let center=vec3<f32>(cos(a)*cos(b),sin(b),sin(a)*cos(b)); let across=vec3<f32>(-sin(a),0,cos(a));
    var f=array<f32,7>(1.,saturate(dot(n,v)),0.,0.,0.,0.,0.);
    for(var i=0;i<7;i++){
      let l=normalize(center+across*(f32(i)-3.)*.10);
      let diffuse=saturate(dot(n,l))/7.;
      let sum=v+l;
      let peak=saturate(dot(n,sum/max(length(sum),1e-8)));
      f[2]+=diffuse; f[3]+=diffuse*pow(peak,8.); f[4]+=diffuse*pow(peak,32.);
      f[5]+=diffuse*pow(peak,128.); f[6]+=diffuse*pow(peak,512.);
    }
    let material=i32(round(layer)); let transmission=select(0.,exp(-max(0.,opticalDepth)),material==2 && opticalDepth>=0.);
    var rgb=vec3<f32>(0.);
    for(var j=0;j<7;j++){rgb+=f[j]*(w[material*7+j]+transmission*w[21+j]);}
    return max(rgb,vec3<f32>(0.));
  }`;
}

export function createSprayFit(weights,angles){
  const {attribute,cameraPosition,modelNormalMatrix,positionWorld,uniform,varying,wgslFn}=TSL;
  const light=uniform(new Vector2(...angles));
  const normal=varying(modelNormalMatrix.mul(attribute('finishNormal','vec3')).normalize());
  const material=new MeshBasicNodeMaterial({side:DoubleSide});
  material.name='Held-out loop · trained linear RGB';material.lights=false;
  material.colorNode=wgslFn(sprayFitShader(weights))(normal,cameraPosition.sub(positionWorld),light,
    attribute('exposedLayer','float'),attribute('filmOpticalDepth','float'));
  return {material,move(angles){light.value.set(...angles);},
    attachAttributes(g,source){
      const count=source.triangles.length*3;
      const normals=new Float32Array(count*3),layers=new Float32Array(count),depths=new Float32Array(count);
      source.triangles.forEach((tri,i)=>tri.finish.forEach((corner,j)=>{
        const k=3*i+j;
        normals.set(corner.normal,k*3);layers[k]=tri.materialIndex;
        depths[k]=tri.coating?.opticalDepth[j]??-1; // opaque rims have no transmitting film
      }));
      g.setAttribute('finishNormal',new BufferAttribute(normals,3));
      g.setAttribute('exposedLayer',new BufferAttribute(layers,1));
      g.setAttribute('filmOpticalDepth',new BufferAttribute(depths,1));
    },
    dispose(){material.dispose();}
  };
}

import {BufferAttribute,MeshBasicNodeMaterial,DoubleSide,TSL,Vector2} from '../../lib/three.webgpu.js';

// Same seven terms as the offline fit, averaged across the far-field studio strip.
export function directTerms(materials){
  if(materials.length!==3 || materials.some(m=>m.color?.length!==3 || ![...m.color,m.metalness,m.roughness].every(Number.isFinite)))throw Error('Expected steel, primer, enamel finishes');
  return {
    setup:`let colors=array<vec3<f32>,3>(${materials.map(m=>'vec3<f32>('+m.color.join(',')+')').join(',')});
    let rough=array<f32,3>(${materials.map(m=>m.roughness).join(',')})[material];
    let metal=array<f32,3>(${materials.map(m=>m.metalness).join(',')})[material];
    let albedo=mix(colors[material],colors[1],transmission);
    let a2=pow(max(.02,rough*rough),2.);
    var g=normalize(facet);if(dot(g,v)<0.){g=-g;}
    var shade=n;if(dot(shade,g)<0.){shade=-shade;}if(dot(shade,v)<=0.){shade=g;}
    let nv=max(0.,dot(shade,v));let f0=mix(vec3<f32>(.04),albedo,metal);
    var direct=vec3<f32>(0.);`,
    light:`let nl=dot(shade,l);
      if(nl>0. && nv>0. && dot(g,l)>0.){
        let h=sum/max(length(sum),1e-8);let nh=max(0.,dot(shade,h));
        let fresnel=f0+(vec3<f32>(1.)-f0)*pow(1.-max(0.,dot(v,h)),5.);
        let den=nh*nh*(a2-1.)+1.;let D=a2/(3.14159265*den*den);
        let gv=2.*nv/max(1e-8,nv+sqrt(a2+(1.-a2)*nv*nv));let gl=2.*nl/max(1e-8,nl+sqrt(a2+(1.-a2)*nl*nl));
        let bsdf=albedo*(1.-metal)*(vec3<f32>(1.)-fresnel)/3.14159265+fresnel*D*gv*gl/max(4.*nl*nv,1e-8);
        direct+=nl*bsdf*vec3<f32>(1.4,1.37,1.32)/7.;
      }`
  };
}

export function sprayFitShader(weights,materials){
  if(weights.length!==28 || !weights.every(row=>row.length===3 && row.every(Number.isFinite)))throw Error('Invalid spray-fit coefficients');
  const rows=weights.map(rgb=>'vec3<f32>('+rgb.join(',')+')').join(',\n');
  const physical=materials?directTerms(materials):null;
  return `fn sprayFit(normal:vec3<f32>,eye:vec3<f32>,angles:vec2<f32>,layer:f32,opticalDepth:f32${physical?',facet:vec3<f32>':''})->vec3<f32>{
    let w=array<vec3<f32>,28>(${rows});
    let n=normalize(normal); let v=normalize(eye); let a=radians(angles.x); let b=radians(angles.y);
    let center=vec3<f32>(cos(a)*cos(b),sin(b),sin(a)*cos(b)); let across=vec3<f32>(-sin(a),0,cos(a));
    let material=i32(round(layer)); let transmission=select(0.,exp(-max(0.,opticalDepth)),material==2 && opticalDepth>=0.);
    ${physical?.setup??''}
    var f=array<f32,7>(1.,saturate(dot(n,v)),0.,0.,0.,0.,0.);
    for(var i=0;i<7;i++){
      let l=normalize(center+across*(f32(i)-3.)*.10);
      let diffuse=saturate(dot(n,l))/7.;
      let sum=v+l;
      let peak=saturate(dot(n,sum/max(length(sum),1e-8)));
      ${physical?.light??''}
      f[2]+=diffuse; f[3]+=diffuse*pow(peak,8.); f[4]+=diffuse*pow(peak,32.);
      f[5]+=diffuse*pow(peak,128.); f[6]+=diffuse*pow(peak,512.);
    }
    var rgb=vec3<f32>(0.);
    for(var j=0;j<7;j++){rgb+=f[j]*(w[material*7+j]+transmission*w[21+j]);}
    return max(rgb${physical?'+direct':''},vec3<f32>(0.));
  }`;
}

export function createSprayFit(weights,angles,hybrid){
  const {attribute,cameraPosition,modelNormalMatrix,positionWorld,uniform,varying,wgslFn}=TSL;
  const light=uniform(new Vector2(...angles));
  const normal=varying(modelNormalMatrix.mul(attribute('finishNormal','vec3')).normalize());
  const material=new MeshBasicNodeMaterial({side:DoubleSide});
  material.name='Held-out loop · trained linear RGB';material.lights=false;
  const args=[normal,cameraPosition.sub(positionWorld),light,attribute('exposedLayer','float'),attribute('filmOpticalDepth','float')];
  const wholeNode=wgslFn(sprayFitShader(weights))(...args);
  const hybridNode=hybrid && wgslFn(sprayFitShader(hybrid.residual,hybrid.materials))(...args,
    varying(modelNormalMatrix.mul(attribute('normal','vec3')).normalize()));
  material.colorNode=wholeNode;
  return {material,
    get response(){return hybridNode && material.colorNode===hybridNode?'hybrid':'learned';},
    useHybrid(enabled){
      if(enabled && !hybridNode)throw Error('This finish has no fitted remainder');
      const node=enabled?hybridNode:wholeNode;
      if(node!==material.colorNode){material.colorNode=node;material.needsUpdate=true;}
    },move(angles){light.value.set(...angles);},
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

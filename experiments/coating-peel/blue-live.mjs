import * as T from '../../lib/three.webgpu.js';
import {makeCoupon,materials} from './spray-display.mjs';
import {recipe} from './spray-cure.mjs';
import {referenceSource} from './spray-reference.mjs';
import {sheetField,sheetChannels,patchField} from './blue-panel.mjs';
import {blueShader} from './blue-networks.mjs';

function disposeCoupon(coupon){
  const mats=new Set();
  coupon.root.traverse(o=>{o.geometry?.dispose();if(o.material)mats.add(o.material);});
  for(const m of mats)m.dispose();
}

export function blueLive(panel,pair,blue,carrier){
  const fits=[pair.local,pair.deformation,pair.directional];
  if(fits.some(f=>!Array.isArray(f?.grids)||f.grids.length!==2))throw Error('Mismatched blue Paint grids');
  for(const [i,[width,height]] of [[16,13],[48,39]].entries()){
    for(const fit of fits){
      const g=fit.grids[i];
      if(g?.width!==width||g.height!==height||!Array.isArray(g.data)||g.data.length!==width*height*4||!g.data.every(Number.isFinite))
        throw Error('Mismatched blue Paint grids');
    }
  }
  const finishes=materials.map((m,i)=>({...m,color:new T.Color('#'+blue.colors[i]).toArray()}));
  const {TSL}=T;
  const settings=TSL.uniform(new T.Vector4());
  const material=new T.MeshBasicNodeMaterial({side:T.DoubleSide});
  material.lights=false;material.name='Paint · blue enamel';
  const world=TSL.positionWorld;
  const facet=TSL.cross(TSL.dFdx(world),TSL.dFdy(world));
  const normal=TSL.varying(TSL.modelNormalMatrix.mul(TSL.normalGeometry).normalize());
  // The three fits learn independent coarse and fine RGBA grids. Stack their
  // rows so switching material selects a different atlas without recompilation.
  const textures=[];
  function atlas(w,h,planes){
    const tex=new T.DataTexture(new Uint16Array(w*h*planes*4),w,h*planes,T.RGBAFormat,T.HalfFloatType);
    tex.generateMipmaps=false;tex.minFilter=tex.magFilter=T.LinearFilter;
    textures.push(tex);
    return {texture:TSL.texture(tex),update(data){
      const target=tex.image.data;
      if(data.length!==target.length)throw Error('Invalid blue Paint atlas');
      for(let i=0;i<target.length;i++)target[i]=T.DataUtils.toHalfFloat(data[i]);
      tex.needsUpdate=true;
    },sample(index){
      const point=TSL.uv().clamp(0,1).mul(TSL.vec2(w-1,h-1)).add(TSL.vec2(.5,TSL.float(index).mul(h).add(.5)));
      return TSL.texture(tex,point.div(TSL.vec2(w,h*planes))).level(0);
    }};
  }
  const features=pair.local.grids.map(({width,height},i)=>{
    const grids=fits.map(f=>f.grids[i]);
    const t=atlas(width,height,grids.length);
    t.update(grids.flatMap(g=>g.data));
    return t.sample(settings.z.sub(1).clamp(0,2));
  });
  const patches=atlas(recipe.nx,recipe.nz,2);
  const field=atlas(recipe.nx,recipe.nz,sheetChannels/4);
  material.colorNode=TSL.wgslFn(blueShader(pair,blue.residual,finishes))(
    normal,TSL.cameraPosition.sub(world),facet,settings,TSL.attribute('film','vec3'),TSL.uv(),
    ...features,...Array.from({length:sheetChannels/4},(_,i)=>field.sample(i)),patches.texture,TSL.sampler(patches.texture));
  const geometry=new T.BufferGeometry();
  let coupon,pose,history,revision=-1,root;
  // Keep picking and rasterization on a single indexed coupon. The material
  // switches at interpolated primer and steel boundaries in the fragment.
  function refresh(){
    const {mode,load,peak,azimuth,elevation,whole}=panel.state;
    settings.value.set(azimuth,elevation,{hybrid:0,local:1,deformation:2,directional:3,teacher:0}[mode],Number(whole));
    if(panel.revision===revision)return;
    const shape=load+'/'+peak,changed=shape!==pose;
    if(changed){
      history=panel.history();
      const next=makeCoupon(panel.sheet,{lights:null},history,carrier);
      if(coupon)disposeCoupon(coupon);
      coupon=next;pose=shape;
    }else coupon.refresh();
    const means=sheetField(coupon.top.geometry);
    field.update(means);
    patches.update(patchField(coupon.top.geometry,means));
    const parts=[coupon.top,...coupon.sides,coupon.bottom].map(o=>o.geometry);
    if(!geometry.index){
      const count=parts.reduce((n,g)=>n+g.attributes.position.count,0);
      for(const [name,size] of Object.entries({position:3,normal:3,uv:2,film:3}))
        geometry.setAttribute(name,new T.BufferAttribute(new Float32Array(size*count),size).setUsage(T.DynamicDrawUsage));
      const index=[];let offset=0;
      for(const g of parts){
        for(const id of g.index.array)index.push(id+offset);
        offset+=g.attributes.position.count;
      }
      geometry.setIndex(index);
      geometry.addGroup(0,index.length,0);
    }
    const attrs=geometry.attributes;
    let offset=0;
    parts.forEach((g,k)=>{
      const {uv,coatBalance,steelBalance}=g.attributes;
      for(const name of ['position','normal','uv']){
        const attr=attrs[name];attr.array.set(g.attributes[name].array,offset*attr.itemSize);
      }
      for(let i=0;i<uv.count;i++){
        const j=i+offset;
        if(k===0)attrs.film.setXYZ(j,coatBalance.getX(i)/recipe.pigmentLength,steelBalance.getX(i),-1);
        else attrs.film.setXYZ(j,0,0,k===4?0:k-1);
      }
      offset+=uv.count;
    });
    for(const attr of Object.values(attrs))attr.needsUpdate=true;
    geometry.computeBoundingBox();geometry.computeBoundingSphere();
    revision=panel.revision;
  }
  refresh();
  return {
    geometry,material,refresh,get root(){return root;},get revision(){return revision;},
    mountComparisonDisplay(frame){root=frame.root;},
    get top(){return coupon.top;},
    get occluders(){return [...coupon.sides,coupon.bottom];},
    source:{schema:'kaminos.spray-reference.v1',materials:finishes,config:{long:true},
      get triangles(){return referenceSource(panel.sheet,{long:true},finishes,history,carrier).triangles;}},
    dispose(){disposeCoupon(coupon);geometry.dispose();material.dispose();for(const texture of textures)texture.dispose();}
  };
}

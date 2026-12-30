import {MeshStandardNodeMaterial,DataTexture,RGBAFormat,FloatType,NearestFilter,NoColorSpace,DoubleSide,Color,Vector2,TSL} from './lib/three.webgpu.js';
import {buildNeuralAppearanceWGSL} from './neural-appearance.mjs';
const {Fn,wgsl,wgslFn,texture,uv,uniform,positionViewDirection,TBNViewMatrix,dFdx,dFdy,vec2,vec3,bool,If}=TSL;

const atlases=new WeakMap();
function acquireAtlas(bundle){
 const resident=atlases.get(bundle);
 if(resident){resident.users++;return resident;}
 const entry={...packNeuralAppearanceAtlas(bundle),users:1};
 atlases.set(bundle,entry);return entry;
}
export function packNeuralAppearanceAtlas(bundle){
 const model=bundle.decoder,blocks=Math.ceil(model.numLatents/4),width=Math.max(...bundle.levels.map(l=>l.width));
 let height=0;const levels=bundle.levels.map(l=>{const result={...l,y:height};height+=l.height*blocks;return result;});
 const guide=bundle.specularGuide;
 if(guide)for(const level of levels){level.guideY=height;height+=level.height;}
 if(guide?.mode==='height'){levels[0].depthY=height;height+=levels[0].height;}
 const packed=new Float32Array(width*height*4);
 if(guide?.mode==='height'){
  const {depthY,width:w,height:h}=levels[0];
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)packed[4*((depthY+y)*width+x)]=guide.depth.data[y*w+x];
 }
 if(guide)levels.forEach(({guideY,width:w,height:h},i)=>{
  const data=guide.levels[i].data;
  for(let y=0;y<h;y++)packed.set(data.subarray(y*w*4,(y+1)*w*4),(guideY+y)*width*4);
 });
 for(const level of levels)for(let y=0;y<level.height;y++)for(let x=0;x<level.width;x++)for(let c=0;c<model.numLatents;c++)packed[((level.y+Math.floor(c/4)*level.height+y)*width+x)*4+c%4]=level.data[(y*level.width+x)*model.numLatents+c];
 const atlas=new DataTexture(packed,width,height,RGBAFormat,FloatType);atlas.colorSpace=NoColorSpace;atlas.minFilter=atlas.magFilter=NearestFilter;atlas.generateMipmaps=false;atlas.needsUpdate=true;
 return {atlas,levels};
}

// Follow the ray from the reference plane to the visible grain. Both
// estimates start from the same UV. Leaving the finite specimen restores
// the frontal guide, and the original footprint still selects the mip.
function heightSteps(depthY){
 return `  if(eye.z>0.00001){
   let ray=-eye.xy/eye.z;
   for(var i=0;i<2;i++){
    let cell=min(vec2<i32>(at*vec2<f32>(size)),size-1);
    let depth=textureLoad(atlas,cell+vec2<i32>(0,${depthY}),0).r;
    let hit=origin+ray*depth;
    if(any(hit<vec2<f32>(0.))||any(hit>=vec2<f32>(1.))){at=origin;break;}
    at=hit;
   }
  }`;
}

export function buildAppearanceGuideWGSL(levels,guide){
 const shift=guide.mode==='height',n=levels.length,base=levels[0];
 return `fn appearanceGuide(atlas:texture_2d<f32>,coords:vec2<f32>,level:f32${shift?',eye:vec3<f32>':''})->vec4<f32>{
  let mip=u32(clamp(floor(level+.5),0.,${n-1}.));
  ${guide.mode==='flat'?`
  let flat=array<vec4<f32>,${n}>(${guide.flat.map(a=>'vec4<f32>('+a.join(',')+')').join(',')});
  return flat[mip];`:`
  let offsets=array<i32,${n}>(${levels.map(l=>l.guideY).join(',')});
  let sizes=array<vec2<i32>,${n}>(${levels.map(l=>'vec2<i32>('+l.width+','+l.height+')').join(',')});
  let extent=sizes[mip];
  let origin=fract(coords);
  var at=origin;
  ${shift?`
  let size=sizes[0];
${heightSteps(base.depthY)}`:''}
  let p=min(vec2<i32>(at*vec2<f32>(extent)),extent-1);
  return textureLoad(atlas,p+vec2<i32>(0,offsets[mip]),0);`}
 }`;
}

export function createNeuralAppearanceMaterial(bundle,{uvScale=1,gain=1,reflectionColor="#777777",reflectionRoughness=.24}={},{directDepth=null,directRelief=null,studyLight=null}={}){
 if(directDepth&&directRelief)throw Error('Choose one direct height mapping');
 const model=bundle.decoder,resident=acquireAtlas(bundle),{atlas,levels}=resident;
 const decoderCode=wgsl(buildNeuralAppearanceWGSL(model));
 const prepare=wgslFn(`fn appearancePrepareEntry(atlas:texture_2d<f32>,coords:vec2<f32>,level:f32,required:bool)->NeuralAppearancePrepared {
  if(!required){var unused:NeuralAppearancePrepared;return unused;}
  let widths=array<i32,${levels.length}>(${levels.map(l=>l.width).join(',')});
  let heights=array<i32,${levels.length}>(${levels.map(l=>l.height).join(',')});
  let offsets=array<i32,${levels.length}>(${levels.map(l=>l.y).join(',')});
  let mip=u32(clamp(floor(level+.5),0.,${levels.length-1}.));
  let extent=vec2<i32>(widths[mip],heights[mip]);
  let p=clamp(vec2<i32>(floor(fract(coords)*vec2<f32>(extent))),vec2<i32>(0),extent-1);
  var z:array<f32,${model.numLatents}>;
  for(var c=0u;c<${model.numLatents}u;c++){let sample=textureLoad(atlas,p+vec2<i32>(0,offsets[mip]+i32(c/4u)*heights[mip]),0);z[c]=sample[c%4u];}
  return neuralAppearancePrepare(z);
 }`,[decoderCode]);
 // Custom struct arguments use their own WGSL type; FunctionCallNode builds
 // their input without a scalar/vector conversion.
 const evaluate=wgslFn('fn appearanceEvaluateEntry(prepared:NeuralAppearancePrepared,wi:vec3<f32>,wo:vec3<f32>)->vec3<f32>{return neuralAppearanceEvaluatePrepared(prepared,wi,wo);}',[decoderCode]);
 // Both the neural decoder and the fitted slopes are expressed in the
 // original surface frame. Never feed the perturbed normal back to the MLP.
 const guide=bundle.specularGuide;
 const frame=guide?TSL.subBuild(TBNViewMatrix,'NORMAL','mat3'):TBNViewMatrix;
 const scale=uniform(uvScale),brightness=uniform(gain),view=positionViewDirection.mul(frame).normalize();
 const pivot=studyLight||directRelief?uniform(new Vector2()):null,relief=directRelief?uniform(1):null;
 const coords=pivot?uv().mul(scale).add(pivot.mul(scale.oneMinus())):uv().mul(scale);
 // Only checkpoints trained at the visible grain receive this optional
 // reference-plane depth texture. Footprints still use the original UVs.
 let address=directDepth?wgslFn(`fn appearanceDirectAddress(atlas:texture_2d<f32>,coords:vec2<f32>,eye:vec3<f32>)->vec2<f32>{
  let size=vec2<i32>(textureDimensions(atlas));
  let origin=fract(coords);
  var at=origin;
  ${heightSteps(0)}
  return at;
 }`)(texture(directDepth),coords,view):coords;
 if(directRelief){
  // Workbench preview only. Signed, filtered height repeats across tiles.
  // Use sin(theta) instead of tan(theta) to limit travel near silhouettes.
  const ray=view.xy.negate().mul(relief);
  const step=at=>coords.add(ray.mul(texture(directRelief,at).level(0).r));
  address=step(step(coords));
 }
 const gradX=dFdx(coords).toVar('appearanceFullRateDx'),gradY=dFdy(coords).toVar('appearanceFullRateDy');
 const glossColor=uniform(new Color(reflectionColor)),glossRoughness=uniform(reflectionRoughness);
 const lod=Fn(([],builder)=>{
  const rate=builder.context.neuralFootprintScale??vec2(1),extent=vec2(levels[0].width,levels[0].height);
  const dx=gradX.mul(extent).mul(rate.x),dy=gradY.mul(extent).mul(rate.y);
  return dx.dot(dx).add(dy.dot(dy)).sqrt().max(1).log2();
 })();
 class NeuralAppearanceMaterial extends MeshStandardNodeMaterial{
  customProgramCacheKey(){return `${super.customProgramCacheKey()}:nvidia-appearance:${this.uuid}`;}
  setupEnvironment(builder){
   if(studyLight||['capture','diagnostic-source'].includes(builder.context.neuralShadingMode))return null;
   return super.setupEnvironment(builder);
  }
  setupLightingModel(builder){
   const lighting=super.setupLightingModel(builder);
   const cache=builder.context.sceneNeuralShading, mode=builder.context.neuralShadingMode;
   const start=lighting.start.bind(lighting);
   let reused=null,prepared=null;
   lighting.start=b=>{
    gradX.append();gradY.append();
    reused=cache?.resolveLighting(b,this)??null;
    b.context.reflectedLight.directDiffuse.assign(reused?reused.valid.select(reused.radiance,vec3(0)):vec3(0));
    if(mode!=='diagnostic-source'){
     prepared=prepare(texture(atlas),address,lod,reused?reused.valid.not():bool(true)).toVar('neuralAppearancePrepared');prepared.append();
    }
    start(b);
   };
   lighting.direct=({lightDirection,lightColor,reflectedLight})=>{
    if(mode==='diagnostic-source')return;
    const run=()=>{
     const incoming=lightDirection.mul(frame).normalize();
     If(incoming.z.greaterThan(0).and(view.z.greaterThan(0)),()=>{
      // The trained response already includes the macro light cosine.
      reflectedLight.directDiffuse.addAssign(evaluate(prepared,view,incoming).mul(lightColor).mul(brightness));
     });
    };
    if(reused)If(reused.valid.not(),run);else run();
   };
   // The proxy is entirely specular; it must not add diffuse light on top of
   // the checkpoint's direct response or feed the scene's diffuse GI receiver.
   lighting.indirect=b=>{
    if(studyLight||mode==='capture'||mode==='diagnostic-source')return;
    lighting.indirectSpecular(b);
   };
   lighting.directRectArea=()=>{throw Error('NVIDIA appearance area-light integration is not implemented');};
   return lighting;
  }
 }
 const material=new NeuralAppearanceMaterial();material.side=DoubleSide;material.name='NVIDIA compact neural appearance';material.isMeshStandardNodeMaterial=false;material.isNeuralAppearanceMaterial=true;
 if(studyLight)material.lightsNode=TSL.lights([studyLight]);
 material.colorNode=glossColor;material.roughnessNode=glossRoughness;material.metalness=1;
 if(guide){
  const read=wgslFn(buildAppearanceGuideWGSL(levels,guide));
  const g=read(texture(atlas),coords,lod,...(guide.mode==='height'?[view]:[])).toVar();
  material.normalNode=frame.mul(vec3(g.xy,1)).normalize();
  material.colorNode=glossColor.mul(g.w);
  material.roughnessNode=g.z.add(glossRoughness.sub(.5)).clamp(0,1);
 }
 const directMapping=directRelief?'surface':directDepth?'capture':'fixed';
 material.userData.neuralAppearance={source:bundle.source,provenance:bundle.provenance,lighting:'native direct point/spot/directional',specularGuide:guide?.mode,directMapping,directHeightReads:directMapping==='fixed'?0:2,indirect:studyLight?'disabled for direct study':guide?'Fitted GGX '+guide.mode+' with editable tint and roughness bias': 'editable GGX specular proxy, mesh normal; no learned indirect response',response:bundle.response,filtering:bundle.filtering,latentLevels:levels.map(({width,height})=>({width,height}))};
 let disposed=false;material.addEventListener('dispose',()=>{
  if(disposed)return;disposed=true;
  if(--resident.users===0){atlases.delete(bundle);atlas.dispose();}
 });
 return {material,settings:{scale,gain:brightness,glossColor,glossRoughness,pivot,relief},dispose:()=>material.dispose()};
}

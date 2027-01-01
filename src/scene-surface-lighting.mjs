import {TSL,NearestFilter} from '../lib/three.webgpu.js';
const {Fn,mrt,vec4,vec3,uniform,screenUV,positionView,normalView,positionViewDirection,getViewPosition,If,abs,max,dot}=TSL;

// The opaque GI source already evaluates these materials. Export their raw
// flame irradiance once, then reuse it only in that camera's receiving pass.
// Other cameras and surfaces retain the producer's original material lighting.
export default class SceneSurfaceLighting {
  constructor(source,camera,{enabled=true}={}){
    this.source=source;this.camera=camera;this.enabled=uniform(enabled,'bool');
    this.bindings=new WeakMap();this.materials=new Set();this.capture=null;this.ordinaryMRT=null;
    this.proxyRoots=new Set();this.proxyMaterialAdapter=null;
  }
  registerProxyRoot(root){
    if(this.proxyRoots.has(root))throw Error('Lighting proxy is already registered');
    this.proxyRoots.add(root);
    try{this.proxyMaterialAdapter?.install(root);}catch(error){this.proxyMaterialAdapter?.release(root);this.proxyRoots.delete(root);throw error;}
    return()=>{if(!this.proxyRoots.delete(root))return;this.proxyMaterialAdapter?.release(root);};
  }
  setProxyMaterialAdapter(adapter){
    if(this.proxyMaterialAdapter)throw Error('A proxy material lighting adapter is already mounted');
    this.proxyMaterialAdapter=adapter;
    try{for(const root of this.proxyRoots)adapter.install(root);}catch(error){for(const root of this.proxyRoots)adapter.release(root);this.proxyMaterialAdapter=null;throw error;}
    return()=>{if(this.proxyMaterialAdapter!==adapter)return;for(const root of this.proxyRoots)adapter.release(root);this.proxyMaterialAdapter=null;};
  }
  // Make the extra attachment with PassNode itself, but on private lists.
  // During preparation the compiler borrows these lists only within each
  // synchronous build slice. A frame always sees the old MRT and materials.
  prepareBindings(renderer){
    const source=this.source,target=source.renderTarget,added=new Set();
    const current=()=>({textures:target.textures,names:source._textures,nodes:source._textureNodes,
      outputs:source.getMRT(),capture:this.capture});
    const apply=state=>{
      target.textures=state.textures;source._textures=state.names;source._textureNodes=state.nodes;
      source.setMRT(state.outputs);this.capture=state.capture;
    };
    let pending=null;
    const enter=()=>{
      if(!pending)return;
      const prior=current();apply(pending);
      return ()=>apply(prior);
    };
    return {
      bind:(material,raw,prepare)=>{
        if(!this.capture&&!pending){
          const prior=current();
          try{
            target.textures=target.textures.slice();
            source._textures={...source._textures};source._textureNodes={...source._textureNodes};
            this.attachCapture();
            pending=current();
          }finally{apply(prior);}
        }
        this.bindings.set(material,{value:raw.toVar('flameSurfaceIrradiance'),prepare});
        added.add(material);
      },
      unbind:material=>{if(added.delete(material))this.bindings.delete(material);},
      enter,
      commit:()=>{
        if(pending){
          target.dispose();
          // Preserve any other outputs requested during preparation.
          const texture=pending.capture.value;
          target.textures.push(texture);source._textures.surfaceIrradiance=texture;
          this.capture=source._textureNodes.surfaceIrradiance=pending.capture;
          this.ordinaryMRT=source.getMRT();
          source.setMRT(pending.outputs);source.needsUpdate=true;
          // Only the output attachment changed. Keep the exact context the
          // prepared render objects used across this version bump.
          if(source._contextNodeCache)source._contextNodeCache.version=source.version;
        }
        for(const material of added)this.materials.add(material);
      },
      discard:()=>{
        for(const material of added)this.bindings.delete(material);
        if(pending){
          renderer?.releaseLightingMRT?.(pending.outputs);
          pending.capture.value.dispose();
        }
      },
    };
  }
  attachCapture(){
      const exported=Fn(([],builder)=>{
        const entry=this.bindings.get(builder.material);
        return entry?vec4(entry.value,1):vec4(0);
      })();
      this.source.setMRT(mrt({...this.source.getMRT().outputNodes,surfaceIrradiance:exported}));
      this.capture=this.source.getTextureNode('surfaceIrradiance');
      this.capture.value.name='surfaceIrradiance';
      // This cache is read at the same full-resolution pixel that produced it.
      // Point reads retain that value and leave filtering slots to materials.
      this.capture.value.minFilter=this.capture.value.magFilter=NearestFilter;
  }
  bind(material,raw,prepare=()=>{}){
    const value=raw.toVar('flameSurfaceIrradiance');
    this.bindings.set(material,{value,prepare});this.materials.add(material);
    if(!this.capture){
      this.ordinaryMRT=this.source.getMRT();
      this.attachCapture();
      // Mounting a flame can happen after the ordinary scene has drawn. Its
      // existing target must rebuild its attachment set before the next draw.
      this.source.renderTarget.dispose();this.source.needsUpdate=true;
    }
    return value;
  }
  unbind(material){this.bindings.delete(material);this.materials.delete(material);}
  // A failed first use may have rejected the extra MRT attachment itself.
  // Drop it only after all receivers have retired and the renderer is held.
  discardUnusedCapture(renderer){
    if(!this.capture||this.materials.size)return;
    const source=this.source,target=source.renderTarget,texture=this.capture.value;
    const outputs={...source.getMRT().outputNodes};
    delete outputs.surfaceIrradiance;
    renderer?.releaseLightingMRT?.(source.getMRT());
    target.dispose();
    const index=target.textures.indexOf(texture);
    if(index!==-1)target.textures.splice(index,1);
    // PassNode caches both the attachment and its sampling node by name.
    delete source._textures.surfaceIrradiance;
    delete source._textureNodes.surfaceIrradiance;
    // Returning to the same pass should use the same context across cycles.
    const ordinary=this.ordinaryMRT;
    const reuse=ordinary&&Object.keys(ordinary.outputNodes).length===Object.keys(outputs).length&&
      Object.entries(outputs).every(([key,value])=>ordinary.outputNodes[key]===value);
    if(ordinary&&!reuse)renderer?.releaseLightingMRT?.(ordinary);
    source.setMRT(reuse?ordinary:mrt(outputs));source.needsUpdate=true;
    this.ordinaryMRT=null;
    this.capture=null;
  }
  forMaterial(builder,material,raw){
    const entry=this.bindings.get(material),node=entry?.value??raw;
    if(builder.context.sceneSurfaceLighting!==this||builder.camera!==this.camera||
      builder.renderer.getRenderTarget()===this.source.renderTarget||builder.renderer.logarithmicDepthBuffer===true||
      material.transparent||material.transmission>0)return node;
    const source=this.source,depth=source.getTextureNode('depth'),normal=source.getTextureNode('normal');
    return Fn(()=>{
      // Screen-aligned shadow derivatives must precede the divergent fallback.
      entry?.prepare();
      const result=vec3(0).toVar();
      const cached=this.capture.sample(screenUV).toVar();
      const d=depth.sample(screenUV).r;
      const p=getViewPosition(screenUV,d,uniform(this.camera.projectionMatrixInverse));
      const n=normalView.dot(positionViewDirection).lessThan(0).select(normalView.negate(),normalView);
      const match=this.enabled.and(cached.a.greaterThan(.5)).and(d.lessThan(1))
        .and(abs(p.z.sub(positionView.z)).lessThanEqual(max(.0001,abs(positionView.z).mul(.00001))))
        .and(dot(normal.sample(screenUV).rgb.normalize(),n.normalize()).greaterThan(.999));
      If(match,()=>result.assign(cached.rgb)).Else(()=>result.assign(node));
      return result;
    })();
  }
  setEnabled(value){this.enabled.value=!!value;}
  state(){return{enabled:this.enabled.value,mounted:!!this.capture,materials:this.materials.size,source:'opaque-GI-source',fallback:'direct-material-evaluation',captureBytesPerPixel:this.capture?8:0};}
}

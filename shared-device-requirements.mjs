const KLEIN_LIMITS=['maxBufferSize','maxStorageBufferBindingSize','maxStorageBuffersPerShaderStage','maxComputeWorkgroupStorageSize'];

// Klein's kernels need f16 and the adapter's own buffer and workgroup limits (as its demo
// requests them). The host device is created once, so these compose into that acquisition.
export function kleinDeviceRequirements(adapter){
  if(!adapter?.features?.has?.('shader-f16'))return null;
  return {requiredFeatures:['shader-f16'],requiredLimits:Object.fromEntries(KLEIN_LIMITS.map(name=>[name,Number(adapter.limits[name])]))};
}

export function composeDeviceRequirements(...requirements){
  const present=requirements.filter(Boolean);
  if(!present.length)return null;
  const features=new Set(),limits={};
  for(const {requiredFeatures=[],requiredLimits={}} of present){
    for(const feature of requiredFeatures)features.add(feature);
    for(const [name,value] of Object.entries(requiredLimits)){
      limits[name]=!Object.hasOwn(limits,name)?value:name.startsWith('min')?Math.min(limits[name],value):Math.max(limits[name],value);
    }
  }
  return {requiredFeatures:[...features].sort(),requiredLimits:limits};
}

// The shared device's optional host requirements (SAM when mounted, klein when the
// adapter has f16). Always an object: requestKaminosSharedWebGpuDevice refuses a
// callback that yields null, which would cost ordinary authoring its shared device.
export function sharedDeviceHostRequirements({sam=null}={}){
  return async adapter=>{
    // GI transport, retained surface lighting and optional probe attachments
    // share this device. Request its actual capacity; this allocates no targets.
    const colorBytes=Number(adapter?.limits?.maxColorAttachmentBytesPerSample);
    const rendering=Number.isSafeInteger(colorBytes)&&colorBytes>0?{requiredLimits:{maxColorAttachmentBytesPerSample:colorBytes}}:null;
    return composeDeviceRequirements(sam?await sam(adapter):null,kleinDeviceRequirements(adapter),rendering)??{};
  };
}

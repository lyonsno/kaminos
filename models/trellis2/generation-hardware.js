import {validateNativePrefixBackend} from './sparse-prefix-witness-checks.js';

export function generationHardwarePolicy(value='apple-reference'){
 if(!['apple-reference','experimental-native-webgpu'].includes(value))throw TypeError('known explicit generation hardware policy required');
 return value;
}
export function observeGenerationHardware(adapter,policy){
 policy=generationHardwarePolicy(policy);
 const info=adapter.info;
 const backend={vendor:info.vendor,architecture:info.architecture,description:info.description,
  device:info.device,isFallbackAdapter:info.isFallbackAdapter??adapter.isFallbackAdapter};
 // WebIDL limits are prototype getters, not own enumerable JSON properties.
 const limits=adapter.limits,keys=new Set(Object.keys(limits));
 for(let p=Object.getPrototypeOf(limits);p&&p!==Object.prototype;p=Object.getPrototypeOf(p))
  for(const key of Object.getOwnPropertyNames(p))if(key!=='constructor')keys.add(key);
 const adapterLimits=Object.fromEntries([...keys].filter(k=>typeof limits[k]==='number').sort().map(k=>[k,limits[k]]));
 return {backend,hardware:{policy,supportStatus:policy==='apple-reference'?'apple-reference-hardware':'experimental',
  adapterLimits,adapterFeatures:[...adapter.features].sort()}};
}
export function admitGenerationHardware(backend,policy){
 policy=generationHardwarePolicy(policy);
 if(policy==='apple-reference')validateNativePrefixBackend(backend);
 if(backend.isFallbackAdapter!==false||/swiftshader|software|llvmpipe|lavapipe|\bwarp\b/i.test(backend.description??''))
  throw Error('explicit nonfallback native WebGPU adapter required');
}

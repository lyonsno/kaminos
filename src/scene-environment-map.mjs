import {TSL} from '../lib/three.webgpu.js';
const {pmremTexture}=TSL;
const nodes=new WeakMap();
// Keep the scene lighting graph across preview/full atlas replacements. PMREM
// updates texture and size uniforms, without a new EnvironmentNode cache key.
export function applySceneEnvironmentMap(scene,map){
 let node=nodes.get(scene);
 if(!node){node=pmremTexture(map);nodes.set(scene,node);}
 else node.value=map;
 scene.environment=map;scene.environmentNode=node;
 return node;
}

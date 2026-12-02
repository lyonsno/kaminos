// Shared accepted state for experiment controls and agent operations.
export const silkDefaults={mode:'split',carrier:'fold',lighting:'single',spherePole:'upright',angle:0,lightAzimuth:40,lightPolar:45,playing:false,
 pbr:{color:'#b56a14',roughness:.42,metalness:0,specularColor:'#f1d4d8',specularIntensity:1,anisotropy:.85,sheen:1,sheenColor:'#c9154e',sheenRoughness:.45,clearcoat:0,clearcoatRoughness:.2}};
export function silkSettings(input={}){
 const v={...silkDefaults,...input,pbr:{...silkDefaults.pbr,...input.pbr}};
 if(!['split','source','pbr','learned'].includes(v.mode)||!['fold','sphere'].includes(v.carrier))throw Error('Invalid silk comparison/carrier');
 if(!['single','room'].includes(v.lighting))throw Error('Invalid silk lighting');
 if(!['upright','gallery'].includes(v.spherePole))throw Error('Invalid sphere pole');
 for(const key of ['angle','lightAzimuth','lightPolar'])if(!Number.isFinite(v[key]))throw Error('Invalid '+key);
 if(v.lightPolar<0||v.lightPolar>=90)throw Error('Light polar angle must be in [0,90)');
 if(typeof v.playing!=='boolean')throw Error('Invalid sweep state');
 for(const key of Object.keys(v.pbr))if(!Object.hasOwn(silkDefaults.pbr,key))throw Error('Unsupported PBR property '+key);
 for(const key of Object.keys(silkDefaults.pbr)){
  const x=v.pbr[key];if(typeof silkDefaults.pbr[key]==='string') {if(!/^#[a-f0-9]{6}$/i.test(x))throw Error('Invalid '+key);}
  else if(!Number.isFinite(x)||x<0||x>1)throw Error('Invalid '+key);
 }
 if(v.lighting==='room')v.playing=false;
 return v;
}

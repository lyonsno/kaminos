// Each view draws the existing deposit mesh, including its coverage mask.
// Only changing views selects another shader. Newly created tile materials
// inherit the selection while the solver continues to run.
import {TSL} from '../lib/three.webgpu.js';

export const surfaceViews = Object.freeze({
  material:'Material',
  rake:'Raking light',
  packing:'Packing',
  sliding:'Exposed sliding',
});

export function createSurfaceInspection(workedFloor=false) {
  const live=new Map();
  let mode='material';

  function paint(material,{packed,moment}) {
    const {attribute,float,mix,normalWorldGeometry,vec3,vec4}=TSL;
    let color;
    if (mode==='rake') {
      const light=vec3(-.82,.27,.50).normalize();
      const diffuse=normalWorldGeometry.dot(light).max(0);
      color=vec3(.79,.72,.63).mul(diffuse.mul(.88).add(.09));
    } else if (mode==='packing' || mode==='sliding') {
      const strength=mode==='packing'
        ? (packed ? attribute('ashPacking','float') : float(0))
        : (moment ? moment.length() : float(0));
      color=mix(vec3(.018,.073,.16),vec3(1,.63,.065),strength.clamp(0,1));
    }
    material.outputNode=color ? vec4(color,1) : null;
    material.needsUpdate=true;
  }
  function release({target}) {
    live.delete(target);
    target.removeEventListener('dispose',release);
  }
  return {
    facetWork:workedFloor,
    get mode() {return mode;},
    track(material,packed=false,moment=null) {
      const signals={packed,moment};
      live.set(material,signals);
      material.addEventListener('dispose',release);
      if (mode!=='material') paint(material,signals);
      return material;
    },
    set(modeName) {
      if (!Object.hasOwn(surfaceViews,modeName)) throw Error('Unknown ash surface view');
      if (modeName===mode) return;
      mode=modeName;
      for (const [material,signals] of live) paint(material,signals);
    },
  };
}

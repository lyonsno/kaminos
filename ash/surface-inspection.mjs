// Each view draws the existing deposit mesh, including its coverage mask.
// Only changing views selects another shader. Newly created tile materials
// inherit the selection while the solver continues to run.
import {TSL} from '../lib/three.webgpu.js';

export const surfaceViews = Object.freeze({
  material:'Analytic ash · scene lights',
  rake:'Shape · fixed low light',
  packing:'Data · packing',
  sliding:'Data · exposed sliding',
  finish:'Data · rubbed finish',
});

export function ashResponse(view,workedFloor) {
  const analytic=view==='material';
  const detail=analytic ? (workedFloor ? 'Packing and scrape history shape the floor normals and roughness.' : 'Scene lights shade the deposit.')
    : {packing:'Blue is loose. Gold is fully packed through the deposit.',
       sliding:'Gold shows aligned surface motion. Blue includes untouched ash and crossing strokes that cancel.',
       finish:'Gold shows repeatedly rubbed ash in the exposed layer. Fresh dust hides it.',
       rake:'A fixed light isolates the shape. Scene lights and fine facet shading are bypassed.'}[view];
  return {kind:analytic?'analytic':'diagnostic',neural:false,label:surfaceViews[view],detail};
}

export function createSurfaceInspection(workedFloor=false) {
  const live=new Map();
  let mode='material';
  const finishScale=TSL.uniform(1);

  function paint(material,{packed,moment,finish}) {
    const {attribute,float,mix,normalWorldGeometry,vec3,vec4}=TSL;
    let color;
    if (mode==='rake') {
      const light=vec3(-.82,.27,.50).normalize();
      const diffuse=normalWorldGeometry.dot(light).max(0);
      color=vec3(.79,.72,.63).mul(diffuse.mul(.88).add(.09));
    } else if (mode==='packing' || mode==='sliding' || mode==='finish') {
      const strength=mode==='packing'
        ? (packed ? attribute('ashPacking','float') : float(0))
        : mode==='finish' ? finish??float(0) : (moment ? moment.length() : float(0));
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
    facetWork:workedFloor,finishScale,
    setFinish(enabled){
      if(!workedFloor || typeof enabled!=='boolean')throw Error('Expected a worked floor and finish switch');
      finishScale.value=Number(enabled);
    },
    get mode() {return mode;},
    track(material,packed=false,moment=null,work=null,finish=null) {
      const signals={packed,moment,finish};
      live.set(material,signals);
      material.addEventListener('dispose',release);
      if (mode!=='material') paint(material,signals);
      return material;
    },
    set(modeName) {
      if (!Object.hasOwn(surfaceViews,modeName) || (modeName==='finish' && !workedFloor)) throw Error('Unknown ash surface view');
      if (modeName===mode) return;
      mode=modeName;
      for (const [material,signals] of live) paint(material,signals);
    },
  };
}

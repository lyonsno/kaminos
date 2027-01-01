import {Raycaster, Vector2, Vector3} from '../lib/three.core.js';

const localX = new Vector3(1, 0, 0);
const vector = a => new Vector3().fromArray(a);
const finiteVector = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);

export function createSurfaceViewPair({mesh, camera, readView, setView, isVisible = () => mesh.visible}) {
  const cast = new Raycaster();
  cast.firstHitOnly = true;
  let pair = null;
  let surface;
  let observation;
  function validSurface() {
    if (!pair) return false;
    const g=mesh.geometry;
    // Workbench can attach an identity index asynchronously to a non-indexed mesh.
    if (g===surface.geometry && !surface.index && g.index &&
        g.index.count===surface.position.count && g.index.array.every((value,i)=>value===i)) {
      surface.index=g.index;
      surface.indexVersion=g.index.version;
    }
    if (g!==surface.geometry || g.attributes.position!==surface.position ||
        g.index!==surface.index || g.attributes.position.version!==surface.positionVersion ||
        g.index?.version!==surface.indexVersion) pair=null;
    return Boolean(pair);
  }
  function observationState() {
    if (!validSurface() || !observation) return 'empty';
    if (!isVisible()) return 'hidden';
    mesh.updateWorldMatrix(true,false);
    if (!mesh.matrixWorld.equals(observation.mesh)) return 'moved';
    camera.updateWorldMatrix(true,false);
    if (!camera.matrixWorld.equals(observation.camera) ||
        !camera.projectionMatrix.equals(observation.projection)) return 'free';
    return observation.specimenVisible ? 'fixed' : 'moved';
  }
  let side = 'A';

  function read() {
    validSurface();
    return pair && structuredClone({...pair, side});
  }
  function hit() {
    return isVisible() && cast.intersectObject(mesh, false)[0];
  }
  function restore(recipe,{resumeView}={}) {
    if (!finiteVector(recipe?.point) || !finiteVector(recipe?.eye) || !Number.isFinite(recipe.degrees)
        || !['A','B'].includes(recipe.side) || !recipe.view || !finiteVector(recipe.view.up)) {
      throw Error('Invalid surface view pair');
    }
    const offset = vector(recipe.eye).sub(vector(recipe.point));
    if (!offset.lengthSq() || Math.hypot(offset.y,offset.z) < offset.length()*1e-7
        || Math.abs(Math.sin(recipe.degrees*Math.PI/360)) < 1e-7) throw Error('Choose two distinct directions around local X');
    // Preserve the source camera projection. Both poses look directly at the same point.
    const previous={pair,surface,observation,side,view:readView()};
    try {
      pair = structuredClone(recipe);
      const {geometry} = mesh;
      const position=geometry.attributes.position,index=geometry.index;
      surface={geometry,position,index,positionVersion:position.version,indexVersion:index?.version};
      const a=show('A');
      if(!a.visible)throw Error('The saved point is no longer visible on this specimen from A');
      const result=recipe.side==='B' ? show('B') : a;
      // A working copy can retain A/B while looking somewhere else.
      // Explicit observation links still open on their requested side.
      if(resumeView)setView(resumeView);
      return result;
    } catch(error) {
      ({pair,surface,observation,side}=previous);
      setView(previous.view);
      throw error;
    }
  }
  function pick({ndc, degrees = 30}) {
    if (!Array.isArray(ndc) || ndc.length !== 2 || !ndc.every(v=>Number.isFinite(v) && Math.abs(v)<=1)) throw Error('Pick inside the viewport');
    if (!camera.isPerspectiveCamera) throw Error('Pick with a perspective camera');
    camera.updateWorldMatrix(true,false);
    mesh.updateWorldMatrix(true,false);
    cast.setFromCamera(new Vector2(...ndc),camera);
    const cos=cast.ray.direction.dot(camera.getWorldDirection(new Vector3()));
    cast.near=camera.near/cos;cast.far=camera.far/cos;
    const first = hit();
    if (!first) throw Error('No specimen surface at this point');
    return restore({point:mesh.worldToLocal(first.point.clone()).toArray(),
      eye:mesh.worldToLocal(camera.getWorldPosition(new Vector3())).toArray(), view:readView(), degrees, side:'A'});
  }
  function show(next, degrees) {
    if (!read()) throw Error('Pick a surface point first');
    if (!['A','B'].includes(next)) throw Error('Choose view A or B');
    const turn = degrees ?? pair.degrees;
    if (!Number.isFinite(turn) || Math.abs(Math.sin(turn*Math.PI/360)) < 1e-7) throw Error('Choose a nonzero turn for view B');
    mesh.updateWorldMatrix(true,false);
    const point = vector(pair.point);
    const offset = vector(pair.eye).sub(point);
    if (next === 'B') offset.applyAxisAngle(localX,turn*Math.PI/180);
    const eye = mesh.localToWorld(point.clone().add(offset));
    const target = mesh.localToWorld(point.clone());
    const before=readView();
    const view = setView({...pair.view,position:eye.toArray(),target:target.toArray()});
    // Orbit controls can constrain a requested pose. Verify the effective ray at the anchor.
    const actualEye = vector(view.position);
    const localRay = point.clone().sub(mesh.worldToLocal(actualEye.clone())).normalize();
    const expected = offset.clone().normalize().negate();
    if (localRay.distanceTo(expected)>1e-6 || vector(view.target).distanceTo(target)>1e-6) {
      setView(before);
      throw Error('The active camera constrained this comparison pose');
    }
    cast.near=view.near;cast.far=view.far;
    cast.set(actualEye,target.clone().sub(actualEye).normalize());
    const first=hit();
    const tolerance=Math.max(1e-8,offset.length()*1e-7);
    const visible=Boolean(first && mesh.worldToLocal(first.point.clone()).distanceTo(point)<=tolerance
      && actualEye.distanceTo(target)>=view.near && actualEye.distanceTo(target)<=view.far);
    camera.updateWorldMatrix(true,false);
    observation={mesh:mesh.matrixWorld.clone(),camera:camera.matrixWorld.clone(),
      projection:camera.projectionMatrix.clone(),specimenVisible:isVisible()};
    side=next;pair.degrees=turn;
    return {side,visible,view,rayX:localRay.x,point:point.toArray(),degrees:turn};
  }
  return {pick,show,restore,read,observationState,clear(){pair=null;}};
}

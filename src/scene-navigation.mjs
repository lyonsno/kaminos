import {BufferAttribute, Vector2, Vector3, Quaternion, Raycaster, Matrix4, DoubleSide, BackSide} from '../lib/three.core.js';
import {clipCameraRay} from './scene-visible-picking.mjs';
import {MeshBVH, acceleratedRaycast} from '../node_modules/three-mesh-bvh/build/index.module.js';

const Y = new Vector3(0, 1, 0);
const finite = v => v.toArray().every(Number.isFinite);
const depthIndexes = new WeakMap();
const originalRaycasts = new WeakMap();
const jobs = new Map();
let worker = null, nextJobId = 0;

function indexWorker() {
  if (!globalThis.Worker) return null;
  if (worker) return worker;
  worker = new Worker(new URL('./navigation-bvh.worker.bundle.mjs', import.meta.url), {type: 'module'});
  worker.onmessage = ({data}) => {
    const job = jobs.get(data.id);
    if (!job) return;
    jobs.delete(data.id);
    data.error ? job.reject(new Error(data.error)) : job.resolve(data);
  };
  worker.onerror = error => {
    for (const job of jobs.values()) job.reject(new Error(error.message || 'navigation index worker failed'));
    jobs.clear();
    worker.terminate();
    worker = null;
  };
  return worker;
}

function buildNavigationIndex(geometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  let builder;
  try { builder = indexWorker(); }
  catch (error) { return Promise.reject(error); }
  if (!builder) return globalThis.document
    ? Promise.reject(new Error('navigation index worker unavailable'))
    : Promise.resolve(new MeshBVH(geometry, {indirect: true}));
  const id = ++nextJobId;
  return new Promise((resolve, reject) => {
    jobs.set(id, {resolve, reject});
    const positionCopy = position.array.slice(), indexCopy = index?.array.slice() || null;
    try {
      builder.postMessage({id, position: positionCopy, normalized: position.normalized, index: indexCopy,
        groups: geometry.groups.map(({start, count, materialIndex}) => ({start, count, materialIndex}))},
      [positionCopy.buffer, indexCopy?.buffer].filter(Boolean));
    } catch (error) {
      jobs.delete(id);
      reject(error);
    }
  });
}

// Indirect BVH roots need not follow BufferGeometry material groups. Query
// candidates without a group side, then apply the authored triangle group's
// side/material identity. The query borrows geometry without changing the mesh,
// its material array, or the render index.
const candidateMaterial=DoubleSide;
function indexedNavigationRaycast(raycaster,intersects){
  if(!Array.isArray(this.material)||!this.geometry.boundsTree)return acceleratedRaycast.call(this,raycaster,intersects);
  const queryMesh=Object.create(this);queryMesh.material=candidateMaterial;
  const queryRay=Object.create(raycaster);queryRay.firstHitOnly=false;
  const candidates=[];acceleratedRaycast.call(queryMesh,queryRay,candidates);
  const direction=raycaster.ray.direction.clone().transformDirection(new Matrix4().copy(this.matrixWorld).invert());
  const range=this.geometry.drawRange,selected=[];
  for(const hit of candidates){
    const offset=hit.faceIndex*3;if(offset<range.start||offset>=range.start+range.count)continue;
    for(const group of this.geometry.groups){
      if(offset<group.start||offset>=group.start+group.count)continue;
      const material=this.material[group.materialIndex];if(!material)continue;
      const facing=hit.face.normal.dot(direction);
      if(material.side!==DoubleSide&&(material.side===BackSide?facing<=0:facing>=0))continue;
      selected.push({...hit,object:this,face:{...hit.face,materialIndex:group.materialIndex}});
    }
  }
  if(raycaster.firstHitOnly===true){selected.sort((a,b)=>a.distance-b.distance);if(selected.length)intersects.push(selected[0]);}
  else for(const hit of selected)intersects.push(hit);
}

function useIndexedRaycast(mesh) {
  if (!originalRaycasts.has(mesh)) originalRaycasts.set(mesh, {
    own: Object.hasOwn(mesh, 'raycast'), method: mesh.raycast,
  });
  mesh.raycast = indexedNavigationRaycast;
}

function restoreRaycast(mesh) {
  const original = originalRaycasts.get(mesh);
  if (!original) return;
  if (original.own) mesh.raycast = original.method;
  else delete mesh.raycast;
  originalRaycasts.delete(mesh);
}

function navigationIndexMatches(geometry, entry) {
  const position=geometry.getAttribute('position'),index=geometry.index;
  return entry.position===position && entry.index===index &&
    entry.positionVersion===position?.version && entry.indexVersion===index?.version;
}

function discardNavigationIndex(geometry, entry) {
  depthIndexes.delete(geometry);
  entry.status='invalidated';
  geometry.boundsTree=null;
  for(const mesh of entry.meshes)restoreRaycast(mesh);
}

export function prepareNavigationGeometry(root) {
  const pending = [];
  root.traverse(object => {
    // An instanced mesh's triangles sit at its instance transforms, which a geometry index cannot see.
    if (!object.isMesh || object.isInstancedMesh || object.isSkinnedMesh || object.morphTargetInfluences?.length) return;
    const geometry = object.geometry;
    if (!geometry?.getAttribute('position') || geometry.getAttribute('position').isInterleavedBufferAttribute) return;
    let entry = depthIndexes.get(geometry);
    if (entry && (entry.status === 'failed' || !navigationIndexMatches(geometry, entry))) {
      discardNavigationIndex(geometry, entry);
      entry = null;
    }
    if (!entry) {
      const position = geometry.getAttribute('position');
      const index = geometry.index;
      const positionVersion = position.version, indexVersion = index?.version;
      entry = {status: 'building', meshes: new Set(), promise: null, error: null, position, index, positionVersion, indexVersion};
      depthIndexes.set(geometry, entry);
      entry.promise = buildNavigationIndex(geometry).then(result => {
        if (depthIndexes.get(geometry) !== entry) return false;
        if (geometry.getAttribute('position') !== position || geometry.index !== index
          || position.version !== positionVersion || index?.version !== indexVersion) {
          throw new Error('navigation geometry changed during indexing');
        }
        let tree = result;
        if (result?.roots) {
          if (!geometry.index) geometry.setIndex(new BufferAttribute(result.index, 1));
          tree = MeshBVH.deserialize(result, geometry, {setIndex: false});
        }
        geometry.boundsTree = tree;
        entry.index = geometry.index;
        entry.indexVersion = geometry.index?.version;
        entry.status = 'indexed';
        for (const mesh of entry.meshes) useIndexedRaycast(mesh);
        return true;
      }).catch(error => {
        entry.status = 'failed';
        entry.error = error.message;
        console.error('Navigation depth indexing failed:', error);
        return false;
      });
    }
    entry.meshes.add(object);
    if (entry.status === 'indexed') useIndexedRaycast(object);
    pending.push(entry.promise);
  });
  return Promise.all(pending);
}

export function invalidateNavigationGeometry(root) {
  root.traverse(object => {
    if (!object.isMesh || !object.geometry) return;
    const geometry = object.geometry;
    const entry = depthIndexes.get(geometry);
    if (!entry) return;
    discardNavigationIndex(geometry, entry);
  });
  return prepareNavigationGeometry(root);
}

// Visible triangles only: a splat's bounds or the flame's simulation box are
// not surfaces. The caller supplies authored geometry and burner meshes.
export function navigationPivot(camera, target, ndc, roots, {retainedPivot = target, occluders = []} = {}) {
  camera.updateMatrixWorld(true);
  const cast = new Raycaster();
  cast.setFromCamera(ndc, camera);
  clipCameraRay(cast, camera);
  const meshes = new Set(), wholes = new Set();
  let indexing = false, failed = false;
  for (const root of roots.filter(Boolean)) {
    root.updateWorldMatrix(true, true);
    // A supplied child can have an invisible parent outside the supplied roots.
    let visible = true;
    for (let p = root; p; p = p.parent) if (!p.visible) visible = false;
    if (visible) root.traverseVisible(o => {
      // An object that raycasts as a whole (a TRELLIS surfel field) answers for itself; its parts never do.
      if (o.userData?.raycastsAsWhole && o.layers.test(camera.layers)) {
        // It answers only while something it draws is actually visible.
        let drawn = false;
        o.traverseVisible(part => {
          if (drawn || !part.isMesh) return;
          const materials = Array.isArray(part.material) ? part.material : [part.material];
          drawn = materials.some(material => material?.visible && (!material.transparent || material.opacity > 0));
        });
        if (drawn) wholes.add(o);
        return;
      }
      if (o.isMesh && o.layers.test(camera.layers)) {
        const materials = Array.isArray(o.material) ? o.material : [o.material];
        if (!materials.some(material => material?.visible && (!material.transparent || material.opacity > 0))) return;
        let index = depthIndexes.get(o.geometry);
        if(index?.status==='indexed' && !navigationIndexMatches(o.geometry,index)){
          discardNavigationIndex(o.geometry,index);
          void prepareNavigationGeometry(o);
          index=depthIndexes.get(o.geometry);
        }
        const state = index?.status;
        if (state === 'building') indexing = true;
        else if (state === 'failed') failed = true;
        else {
          if (state === 'indexed') {
            index.meshes.add(o);
            useIndexedRaycast(o);
          }
          meshes.add(o);
        }
      }
    });
  }
  const candidates = [...meshes].filter(mesh => {
    for (let p = mesh.parent; p; p = p.parent) if (wholes.has(p)) return false;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    return materials.some(material => material?.visible && (!material.transparent || material.opacity > 0));
  });
  candidates.push(...wholes);
  const visibleOccluders = occluders.filter(mesh => mesh?.visible && mesh.layers.test(camera.layers));
  for (const mesh of visibleOccluders) mesh.updateWorldMatrix(true, true);
  cast.firstHitOnly = candidates.every(mesh => {
    if (wholes.has(mesh)) return true;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    return materials.every(material => material?.visible && (!material.transparent || material.opacity > 0));
  });
  const first = cast.intersectObjects(candidates, false).find(hit => {
    if (wholes.has(hit.object)) return true;
    const material = Array.isArray(hit.object.material)
      ? hit.object.material[hit.face.materialIndex] : hit.object.material;
    return material?.visible && (!material.transparent || material.opacity > 0);
  });
  let hit = first;
  if (hit && visibleOccluders.length) {
    const blockerCast = new Raycaster();
    blockerCast.ray.copy(cast.ray);
    blockerCast.near = cast.near;
    blockerCast.far = hit.distance;
    blockerCast.firstHitOnly = true;
    if (blockerCast.intersectObjects(visibleOccluders, false).some(blocker => blocker.distance <= hit.distance)) hit = null;
  }
  const point = hit?.point || retainedPivot.clone();
  return {point, source: hit ? 'mesh-surface' : indexing ? 'indexing-depth' : failed ? 'index-failed-depth' : 'retained-depth', object: hit?.object.name || null};
}

export function adoptNavigationDepth(camera, target, point) {
  const forward = camera.getWorldDirection(new Vector3());
  const depth = point.clone().sub(camera.position).dot(forward);
  if (!finite(point) || !Number.isFinite(depth) || depth <= camera.near) return false;
  // Change working depth, never the camera pose or the direction of zoom.
  target.copy(camera.position).addScaledVector(forward, depth);
  return true;
}

export function orbitCamera(camera, target, pivot, yaw, pitch) {
  // Pitch around the screen's horizontal axis, without a spherical pole stop.
  // Carry screen-up through the turn so the shared controls' lookAt preserves
  // the view after passing over the top or underneath the object.
  const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
  const rotation = new Quaternion().setFromAxisAngle(Y, yaw)
    .multiply(new Quaternion().setFromAxisAngle(right, pitch));
  camera.position.sub(pivot).applyQuaternion(rotation).add(pivot);
  target.sub(pivot).applyQuaternion(rotation).add(pivot);
  camera.quaternion.premultiply(rotation).normalize();
  camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
  camera.updateMatrixWorld(true);
}

export function panCamera(camera, target, dx, dy, height) {
  const perPixel = 2 * camera.position.distanceTo(target) / Math.abs(camera.projectionMatrix.elements[5]) / height;
  const shift = new Vector3(-dx * perPixel, dy * perPixel, 0).applyQuaternion(camera.quaternion);
  camera.position.add(shift);
  target.add(shift);
  camera.updateMatrixWorld(true);
}

// A saved shot and a live dolly must allow the same approach to the pivot.
export function minimumOrbitDistance(camera) {
  return camera.near * 2;
}

export function zoomCamera(camera, target, factor) {
  if (!Number.isFinite(factor) || factor <= 0) return;
  const offset = camera.position.clone().sub(target);
  const distance = offset.length();
  // Camera clipping, not an arbitrary scene-size wall, bounds approach.
  const next = Math.max(minimumOrbitDistance(camera), distance * factor);
  if (!Number.isFinite(next) || distance === 0) return;
  // Retain the current scene's clipping headroom as the eye moves farther
  // from its working pivot. This keeps a saved dolly view from discarding
  // geometry that was visible before the gesture.
  if (next > distance) {
    const farMargin = Math.max(camera.near, camera.far - distance);
    camera.far = Math.max(camera.far, next + farMargin);
    camera.updateProjectionMatrix();
  }
  camera.position.copy(target).addScaledVector(offset, next / distance);
  camera.updateMatrixWorld(true);
}

export function viewCamera(camera, target, direction) {
  const distance = camera.position.distanceTo(target);
  camera.position.copy(target).addScaledVector(direction.clone().normalize(), distance);
  camera.up.set(0, 1, 0);
  if (Math.abs(direction.y) === direction.length()) camera.up.set(0, 0, -Math.sign(direction.y));
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
}

const textInput = target => !!target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
const modeFor = e => e.shiftKey ? 'pan' : e.ctrlKey || e.metaKey ? 'dolly' : 'orbit';
const take = e => { e.preventDefault(); e.stopImmediatePropagation(); };

export function installSceneNavigation({canvas, viewport, camera, controls, roots, frameAll, frameSelected = () => {}, gizmo = null,
  occluders = () => [],
  navigationHook = {}, withView = action => action(),
  inputMode = () => 'mouse', blocked = () => false, status = () => {}, document = globalThis.document, window = globalThis.window}) {
  let gesture = null, hover = false, lastDepth = null, workingPivot = null, workingTarget = controls.target.clone();
  const listen = (node, type, fn, options) => {
    node.addEventListener(type, fn, options);
    disposers.push(() => node.removeEventListener(type, fn, options));
  };
  const disposers = [];
  const permitted = () => controls.enabled && !blocked();
  const changed = () => { controls.minDistance = minimumOrbitDistance(camera); controls.update(); camera.updateMatrixWorld(true); workingTarget.copy(controls.target); };
  const coordinates = e => {
    const rect = canvas.getBoundingClientRect();
    return new Vector2(2 * (e.clientX - rect.left) / rect.width - 1, 1 - 2 * (e.clientY - rect.top) / rect.height);
  };
  const sample = ndc => {
    if (!controls.target.equals(workingTarget)) workingPivot = null;
    const pivot = navigationPivot(camera, controls.target, ndc, roots(), {retainedPivot:workingPivot || controls.target, occluders:occluders()});
    if (pivot.source === 'mesh-surface' && adoptNavigationDepth(camera, controls.target, pivot.point)) {
      workingPivot = pivot.point.clone();
      workingTarget.copy(controls.target);
    }
    lastDepth = {point:pivot.point.toArray(), source:pivot.source, object:pivot.object};
    return pivot.point;
  };
  const pose = () => ({position:camera.position.clone(), target:controls.target.clone(), up:camera.up.clone()});
  const finish = cancel => {
    if (!gesture) return;
    const old = gesture;
    gesture = null;
    if(cancel&&old.frameOverride)navigationHook.restoreFrameLayout?.(old.frameLayout);
    if (cancel && !old.frameOverride) withView(() => {
      camera.position.copy(old.before.position); controls.target.copy(old.before.target); camera.up.copy(old.before.up);
      workingPivot = old.beforePivot; changed();
    });
    if (canvas.hasPointerCapture(old.pointerId)) canvas.releasePointerCapture(old.pointerId);
    if (old.gizmo) {gizmo.enabled = old.gizmo.enabled; gizmo.getHelper().visible = old.gizmo.visible;}
    navigationHook.end?.(cancel);
    controls.dispatchEvent({type:'end'});
    status('');
  };
  listen(canvas, 'pointerenter', () => hover = true);
  listen(canvas, 'pointerleave', () => hover = false);
  listen(canvas, 'pointerdown', e => {
    if (![1, 2].includes(e.button) || e.pointerType === 'touch') return;
    // The viewport's capture handler owns modal transform cancellation before
    // this canvas handler. Otherwise RMB and MMB share the same navigation.
    take(e);
    if (gesture || !permitted()) return;
    const mode=modeFor(e),frameOverride=navigationHook.begin?.(mode)===true;
    // Pointer ownership and deltas are immediate. Only the camera work
    // needs the view established by a preceding frame.
    const drag = {pointerId:e.pointerId, x:e.clientX, y:e.clientY, mode, frameOverride, frameLayout:navigationHook.frameLayout?.()};
    gesture = drag;
    if (!frameOverride) {
      const ndc = coordinates(e);
      withView(() => {
        drag.before = pose(); drag.beforePivot = workingPivot?.clone() || null;
        drag.pivot = sample(ndc);
      });
    }
    if (gizmo) {
      gesture.gizmo = {enabled:gizmo.enabled, visible:gizmo.getHelper().visible};
      gizmo.enabled = false; gizmo.axis = null; gizmo.getHelper().visible = false;
    }
    canvas.setPointerCapture(e.pointerId);
    controls.dispatchEvent({type:'start'});
    status(`${gesture.mode === 'orbit' ? 'Orbit' : gesture.mode === 'pan' ? 'Pan' : 'Dolly'} · Auto depth · Esc cancel`);
  }, true);
  listen(canvas, 'pointermove', e => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    take(e);
    if (!permitted()) {finish(true); return;}
    const mode = modeFor(e);
    if(gesture.frameOverride){const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;if(mode==='pan')navigationHook.pan?.(dx,dy);else if(mode==='dolly')navigationHook.zoom?.(Math.exp(dy*.01));gesture.x=e.clientX;gesture.y=e.clientY;return;}
    const drag = gesture, ndc = mode !== drag.mode ? coordinates(e) : null;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y, height = canvas.clientHeight;
    drag.mode = mode; drag.x = e.clientX; drag.y = e.clientY;
    withView(() => {
      if (ndc) drag.pivot = sample(ndc);
      if (mode === 'orbit') orbitCamera(camera, controls.target, drag.pivot, -dx * .005, -dy * .005);
      else if (mode === 'pan') {const eye=camera.position.clone();panCamera(camera, controls.target, dx, dy, height);workingPivot?.add(camera.position.clone().sub(eye));}
      else zoomCamera(camera, controls.target, Math.exp(dy * .01));
      changed();navigationHook.changed?.();
    });
  }, true);
  listen(canvas, 'pointerup', e => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    take(e); finish(false);
  }, true);
  for (const type of ['pointercancel', 'lostpointercapture']) listen(canvas, type, e => {
    if (gesture?.pointerId === e.pointerId) finish(true);
  });
  listen(window, 'blur', () => finish(true));
  listen(canvas, 'auxclick', e => {if ([1, 2].includes(e.button)) take(e);});
  listen(canvas, 'contextmenu', take);
  listen(canvas, 'wheel', e => {
    take(e);
    if (gesture || !permitted()) return;
    // Browsers deliver a trackpad glide as wheel input, not a middle-button drag.
    // Units and integer/fractional deltas cannot reliably identify the device.
    const mode = inputMode() === 'trackpad' ? modeFor(e) : 'dolly';
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
    const dx = (e.deltaX || 0) * unit, dy = e.deltaY * unit;
    if(navigationHook.begin?.(mode)===true){if(mode==='pan')navigationHook.pan?.(-dx,-dy);else navigationHook.zoom?.(Math.exp(dy*.0015));return;}
    const ndc = coordinates(e), height = canvas.clientHeight;
    withView(() => {
      const pivot = sample(ndc);
      // Scroll deltas describe content displacement opposite to pointer motion.
      if (mode === 'orbit') orbitCamera(camera, controls.target, pivot, dx * .005, dy * .005);
      else if (mode === 'pan') {const eye=camera.position.clone();panCamera(camera, controls.target, -dx, -dy, height);workingPivot?.add(camera.position.clone().sub(eye));}
      else zoomCamera(camera, controls.target, Math.exp(dy * .0015));
      changed();navigationHook.changed?.();navigationHook.wheelEnd?.();
    });
  }, {capture:true, passive:false});
  listen(document, 'keydown', e => {
    if (gesture) {take(e); if (e.key === 'Escape') finish(true); return;}
    if (e.defaultPrevented || textInput(e.target) || textInput(document.activeElement)
      || !(hover || viewport.contains(document.activeElement)) || !permitted() || e.metaKey || e.altKey) return;
    const code = e.code;
    const sign = e.ctrlKey ? -1 : 1;
    let action,mode='orbit',leaveView=false,panDelta=null,zoomFactor=null,home=false,framing=false;
    // Y-up authored scenes retain their existing axis convention.
    if (code === 'Numpad1'){leaveView=true;action=()=>viewCamera(camera,controls.target,new Vector3(0,0,sign));}
    else if(code==='Numpad3'){leaveView=true;action=()=>viewCamera(camera,controls.target,new Vector3(sign,0,0));}
    else if(code==='Numpad7'){leaveView=true;action=()=>viewCamera(camera,controls.target,new Vector3(0,sign,0));}
    else if(e.ctrlKey&&['Numpad4','Numpad6','Numpad8','Numpad2'].includes(code)){
      mode='pan';const height=canvas.clientHeight,pixels=height*.1;panDelta=[code==='Numpad4'?pixels:code==='Numpad6'?-pixels:0,code==='Numpad8'?pixels:code==='Numpad2'?-pixels:0];
      action=()=>{const eye=camera.position.clone();panCamera(camera,controls.target,...panDelta,height);workingPivot?.add(camera.position.clone().sub(eye));};
    }else if(e.shiftKey&&!e.ctrlKey&&['Numpad4','Numpad6'].includes(code)){
      action=()=>{const rotation=new Quaternion().setFromAxisAngle(camera.getWorldDirection(new Vector3()),code==='Numpad4'?-Math.PI/12:Math.PI/12);camera.quaternion.premultiply(rotation);camera.up.set(0,1,0).applyQuaternion(camera.quaternion);};
    }else if(!e.ctrlKey&&!e.shiftKey&&['Numpad4','Numpad6','Numpad8','Numpad2','Numpad9'].includes(code)){
      action=()=>{const step=Math.PI/12;orbitCamera(camera,controls.target,controls.target.clone(),code==='Numpad4'?-step:code==='Numpad6'?step:code==='Numpad9'?Math.PI:0,code==='Numpad8'?-step:code==='Numpad2'?step:0);};
    }else if(!e.ctrlKey&&['NumpadAdd','NumpadSubtract'].includes(code)){mode='dolly';zoomFactor=code==='NumpadAdd'?1/1.2:1.2;action=()=>zoomCamera(camera,controls.target,zoomFactor);}
    else if(!e.ctrlKey&&code==='Home'){home=framing=leaveView=true;action=()=>{if(frameAll())workingPivot=null;};}
    else if(!e.ctrlKey&&!e.shiftKey&&(e.key.toLowerCase()==='f'||code==='NumpadDecimal')){framing=leaveView=true;action=()=>{if(frameSelected())workingPivot=null;};}
    if(action){
      take(e);
      if(home&&navigationHook.frameBounds?.()){changed();return;}
      if(leaveView)navigationHook.viewChange?.();
      else if(navigationHook.begin?.(mode)===true){if(mode==='pan')navigationHook.pan?.(...panDelta);else navigationHook.zoom?.(zoomFactor);return;}
      // Register a bounds request immediately, even if a previous one
      // is pending. Other camera actions run on the resulting view.
      if (framing) {
        action(); withView(changed);
      } else withView(() => {
        action();changed();if(!leaveView){navigationHook.changed?.();navigationHook.end?.(false);}
      });
    }
  }, true);
  return {
    prepare: prepareNavigationGeometry,
    invalidate: invalidateNavigationGeometry,
    indexState: () => {
      const geometries = new Set();
      for (const root of roots().filter(Boolean)) root.traverse(object => {
        if (object.isMesh && object.geometry) geometries.add(object.geometry);
      });
      const result = {indexed: 0, building: 0, failed: 0, unprepared: 0};
      for (const geometry of geometries) result[depthIndexes.get(geometry)?.status || 'unprepared']++;
      return result;
    },
    state: () => ({gesture:gesture?.mode || null, inputMode:inputMode(), depth:lastDepth, position:camera.position.toArray(), target:controls.target.toArray(), up:camera.up.toArray(), near:camera.near, far:camera.far, fov:camera.fov, projection:'perspective', autoDepth:true, zoomToMouse:false}),
    cancel: () => finish(true),
    axis(name){const direction={front:[0,0,1],back:[0,0,-1],left:[-1,0,0],right:[1,0,0],top:[0,1,0],bottom:[0,-1,0]}[name];if(!direction)throw Error('Unknown view axis');withView(()=>{viewCamera(camera,controls.target,new Vector3(...direction));workingPivot=null;changed();});},
    resetView() { finish(false); workingPivot=null;lastDepth=null;changed(); },
    dispose: () => {finish(true); for (const dispose of disposers) dispose();},
  };
}

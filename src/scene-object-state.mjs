// Shared authored-object pose and legacy material overrides, used by page and worker.
import {Euler,FrontSide,Matrix4,NormalBlending,Quaternion} from '../lib/three.core.js';

// Near a quarter turn Three's XYZ display drops Z. Recover the stable
// combination X + sign(Y) * Z directly from the quaternion instead of
// extracting X and Z independently from two nearly zero matrix columns.
export function scenePoseEuler(rotation) {
  const m = new Matrix4().makeRotationFromQuaternion(rotation).elements;
  const cosY = Math.hypot(m[0], m[4]);
  const y = Math.atan2(m[8], cosY);
  const z = cosY <= Number.EPSILON * 4 ? 0 : Math.atan2(-m[4], m[0]);
  const sign = y < 0 ? -1 : 1;
  const combined = 2 * Math.atan2(rotation.x + sign * rotation.z, rotation.w + sign * rotation.y);
  const x = combined - sign * z;
  return new Euler(Math.atan2(Math.sin(x), Math.cos(x)), y, z);
}

function capturedRotation(object) {
  const {rotation, quaternion} = object ?? {};
  if (!rotation) return [0, 0, 0];
  // Keep typed angles (including whole turns) unless Three's live XYZ
  // display has lost a component of the actual orientation.
  if (rotation.order === 'XYZ' && quaternion?.isQuaternion) {
    const displayed = new Quaternion().setFromEuler(rotation);
    const sign = displayed.dot(quaternion) < 0 ? -1 : 1;
    if (['x', 'y', 'z', 'w'].some(k => Math.abs(displayed[k] - sign * quaternion[k]) > 1e-12)) {
      const {x, y, z} = scenePoseEuler(quaternion);
      return [x, y, z];
    }
  }
  return [rotation.x, rotation.y, rotation.z];
}

export function sceneObjectTransformState(object) {
  return {
    position: object?.position?.toArray?.() || [0, 0, 0],
    rotation: capturedRotation(object),
    scale: object?.scale?.toArray?.() || [1, 1, 1],
  };
}

export function applySceneObjectTransformState(object, transform = {}) {
  if (!object) return;
  object.position.fromArray(Array.isArray(transform.position) ? transform.position : [0, 0, 0]);
  object.rotation.set(...(Array.isArray(transform.rotation) ? transform.rotation : [0, 0, 0]));
  object.scale.fromArray(Array.isArray(transform.scale) ? transform.scale : [1, 1, 1]);
}

export function getMaterialStateForObject(object) {
  if (!object) return null;
  const state = { side: FrontSide, transparent: true, opacity: 1 };
  object.traverse(child => {
    if (child.isMesh && child.material) {
      const mat = Array.isArray(child.material) ? child.material[0] : child.material;
      state.side = mat.side;
      state.transparent = mat.transparent;
      state.opacity = mat.opacity;
    }
  });
  return state;
}

export function applyMaterialStateToObject(object, state) {
  if (!object || !state) return;
  object.traverse(child => {
    if (!child.isMesh) return;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    for (const mat of mats) {
      if (state.side !== undefined) mat.side = state.side;
      if (state.transparent !== undefined) mat.transparent = state.transparent;
      if (state.opacity !== undefined) mat.opacity = state.opacity;
      if (!state.transparent) {
        mat.depthWrite = true;
        mat.blending = NormalBlending;
      }
      mat.needsUpdate = true;
    }
  });
}

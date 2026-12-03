import {Quaternion, Vector3} from '../lib/three.core.js';

export const gritWindows = {
  worked: {label: 'Press footprint', x: -0.006, z: 0, width: 0.0042, depth: 0.0064},
  neighbor: {label: 'Untouched neighbor', x: 0.006, z: 0, width: 0.0042, depth: 0.0064},
  bed: {label: 'Whole bed', x: 0, z: 0, width: 0.024, depth: 0.022},
};

export function validateGritCaptures(data) {
  if (data?.schema !== 'kaminos.grit-surface-captures.v1' || data.units !== 'metres' ||
      data.route !== 'webgpu/grist-compaction/local-face-contact' ||
      data.source?.dirty !== false || !/^[a-f0-9]{40}$/.test(data.source?.commit)) {
    throw Error('A source-identified physical Grist capture is required');
  }
  const count = data.matrixCount + data.mineralCount;
  if (!Number.isSafeInteger(count) || count < 1 || data.shapes?.length !== count) {
    throw Error('Incomplete captured grain population');
  }
  for (const shape of data.shapes) {
    if (shape.length !== 6 || !shape.every(Number.isFinite) ||
        shape[3] <= 0 || shape[4] <= 0 || shape[5] <= 0) {
      throw Error('Invalid physical grain shape');
    }
  }
  for (const name of ['control', 'unloaded', 'dragged']) {
    const state = data.states?.[name];
    if (!Number.isSafeInteger(state?.physicalSteps) || state.physicalSteps < 0 ||
        !/^[a-f0-9]{64}$/.test(state.sha256) || state.poses?.length !== count) {
      throw Error('Incomplete physical state ' + name);
    }
    for (const pose of state.poses) {
      if (pose.length !== 8 || !pose.every(Number.isFinite) || pose[3] <= 0 ||
          Math.hypot(...pose.slice(4)) < 0.99) throw Error('Invalid captured grain pose');
    }
  }
  if (data.states.control.physicalSteps !== data.states.unloaded.physicalSteps) {
    throw Error('The press and gravity control must have equal elapsed steps');
  }
  return data;
}

// Body index is the retained material identity. Both mineral lobes use the
// captured orientation, offsets and radii. Matrix grains have one round lobe.
export function captureSpheres(data, name, includeMinerals = true) {
  const state = data.states[name];
  if (!state) throw Error('Unknown captured state ' + name);
  const result = [], rotation = new Quaternion(), point = new Vector3();
  for (let id = 0; id < data.shapes.length; id++) {
    const [kind, offset0, offset1, radius0, radius1] = data.shapes[id];
    if (!includeMinerals && id < data.mineralCount) continue;
    const pose = state.poses[id];
    rotation.fromArray(pose, 4);
    const lobes = kind > 1.5 ? [[offset0, radius0]] : [[offset0, radius0], [offset1, radius1]];
    for (const [offset, radius] of lobes) {
      point.set(offset, 0, 0).applyQuaternion(rotation);
      result.push({id, mineral: id < data.mineralCount,
        x: pose[0] + point.x, y: pose[1] + point.y, z: pose[2] + point.z, radius});
    }
  }
  return result;
}

// This upper-surface average only aligns the inspection camera. Geometry is
// translated as a whole, with every grain-to-grain distance preserved.
export function windowSurfaceHeight(spheres, window) {
  let sum = 0;
  for (let iz = 0; iz < 32; iz++) {
    const z = window.z + ((iz + 0.5) / 32 - 0.5) * window.depth;
    for (let ix = 0; ix < 24; ix++) {
      const x = window.x + ((ix + 0.5) / 24 - 0.5) * window.width;
      let height = 0;
      for (const sphere of spheres) {
        const radial = sphere.radius ** 2 - (x - sphere.x) ** 2 - (z - sphere.z) ** 2;
        if (radial >= 0) height = Math.max(height, sphere.y + Math.sqrt(radial));
      }
      sum += height;
    }
  }
  return sum / (24 * 32);
}

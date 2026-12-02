import {Vector2, Vector3} from './lib/three.core.js';
import {HAND_VIEW} from './hand-input-geometry.mjs';

// MobRecon's native UV output uses MPII digit order. The mesh indices are
// the corresponding MANO tip vertices in MobRecon's kinematics table.
const AIM_TIPS = [4, 8, 12, 16, 20];
const FINGER_TIPS = [333, 444, 555, 672];
const INDEX_KNUCKLE = 62, LITTLE_KNUCKLE = 595;

export function mobReconGrip(hand, palm, [width, height]) {
  const uv = hand.cropUV, box = hand.cropBox, vertices = hand.verticesMeters;
  if (uv?.length !== 42 || box?.length !== 4 || !box.every(Number.isFinite) ||
      vertices?.length !== 2334 || !(palm.width > 0 && width > 0 && height > 0)) return null;
  const [x, y, right, bottom] = box;
  if (!(right > x && bottom > y)) return null;
  const landmark = index => new Vector2(uv[2 * index], uv[2 * index + 1]);
  const ndc = point => new Vector2(1 - 2 * (x + point.x * (right - x)) / width,
    1 - 2 * (y + point.y * (bottom - y)) / height);
  const tip = AIM_TIPS.reduce((sum, i) => sum.add(landmark(i)), new Vector2()).divideScalar(AIM_TIPS.length);
  const midKnuckles = landmark(5).add(landmark(17)).multiplyScalar(.5);
  const palmUV = landmark(0).lerp(midKnuckles, .55);
  const vertex = i => new Vector3(...HAND_VIEW.map((sign, axis) => sign * vertices[3 * i + axis]));
  const knuckles = vertex(INDEX_KNUCKLE).add(vertex(LITTLE_KNUCKLE)).multiplyScalar(.5);
  const along = new Vector3(0, 1, 0).applyQuaternion(palm.quaternion);
  // A fist draws the fingers back relative to the knuckles. Rigid motion in
  // camera depth cancels, and wrist orientation travels with the palm axis.
  const reach = FINGER_TIPS.reduce((sum, i) => sum + vertex(i).sub(knuckles).dot(along), 0)
    / (FINGER_TIPS.length * palm.width);
  if (![tip.x, tip.y, palmUV.x, palmUV.y, reach].every(Number.isFinite)) return null;
  return {aim: ndc(tip), palm: ndc(palmUV), reach};
}

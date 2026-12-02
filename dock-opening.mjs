import {checkedPlace, planPlace} from './stockroom-place-state.mjs';

const EPSILON = 1e-8;
const boxKey = item => [...item.position, ...item.size].map(v => v.toFixed(8)).join('/');
const rowKey = item => [item.position[1], item.position[2], item.size[1], item.size[2]].join('/');
const interval = item => [item.position[0] - item.size[0] / 2, item.position[0] + item.size[0] / 2];
const isBeam = item => item.id.startsWith('beam:');

export function openingRect(a, b) {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

function withoutSpans(from, to) {
  const rows = new Map();
  for (const item of to) {
    const key = rowKey(item);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(interval(item));
  }
  return from.flatMap(item => {
    let spans = [interval(item)];
    for (const [min, max] of rows.get(rowKey(item)) ?? []) {
      spans = spans.flatMap(([a, b]) => {
        if (max <= a || min >= b) return [[a, b]];
        return [[a, min], [max, b]].filter(([x, y]) => y - x > EPSILON);
      });
    }
    return spans.map(([a, b]) => ({
      ...item, position: [(a + b) / 2, ...item.position.slice(1)], size: [b - a, ...item.size.slice(1)],
    }));
  });
}

function supportDelta(original, proposed) {
  const known = new Set(proposed.map(boxKey));
  return original.filter(box => !known.has(boxKey(box)));
}

export function createDockOpening(input) {
  const place = checkedPlace(input);
  if (place.realization !== 'deck') throw new Error('Opening preview requires a resolved deck');
  const base = planPlace(place);
  const baseBeams = base.frame.filter(isBeam);
  const baseSupports = base.frame.filter(item => !isBeam(item));
  const ids = new Set(place.regions.map(region => region.id));
  let index = 0;
  while (ids.has(`opening:${index}`)) index++;
  return {
    base,
    preview(rect, depth) {
      if (!['boards', 'frame'].includes(depth)) throw new Error('Choose an opening depth');
      if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) {
        throw new Error('Opening preview requires four finite bounds');
      }
      const [x0, z0, x1, z1] = rect;
      const half = [(x1 - x0) / 2, (z1 - z0) / 2];
      // This is the existing Stockroom region admission, in metres.
      if (half.some(value => value <= .04)) return null;
      const space = {id: `opening:${index}`, role: 'space', shape: 'box',
        center: [(x0 + x1) / 2, (z0 + z1) / 2], half};
      const full = planPlace({...place, regions: [...place.regions, space]});
      const through = depth === 'frame';
      const plan = through ? full : {...full, frame: base.frame, insert: base.insert};
      const supports = through ? full.frame.filter(item => !isBeam(item)) : baseSupports;
      return {
        space, plan,
        removed: {
          boards: withoutSpans(base.boards, full.boards),
          beams: through ? withoutSpans(baseBeams, full.frame.filter(isBeam)) : [],
          supports: through ? supportDelta(baseSupports, supports) : [],
        },
        added: {supports: through ? supportDelta(supports, baseSupports) : []},
      };
    },
  };
}

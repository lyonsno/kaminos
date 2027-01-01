export const stones = [{
  original: '3b8a5f07921371a8bfa8a2e80fbec4481b3b76c2e4986f9cbb83490403cb6e8b',
  path: 'outputs/handy-bedded-stone-lods-20261006/500-remesh/normal-baked.glb',
  sha256: '33eb6f774a3b2bd52751c052029b529359957a71ec3eeee2e93c51bee46d8011',
}, {
  original: 'c15adb9798884bbe8e2103a149480ad50099dd79b8f8efaa0881be855dca032f',
  path: 'outputs/stockroom-masonry-0101-01-chisel-worn/normal-baked.glb',
  sha256: 'f591e375a81d4a4c0c0109408f6e33afe26919762646dd56f588209bd82afd3a',
}, {
  original: 'df2c96c9bb1e9530ec26e6d70d40455e1acaf2a0d405ed2a0ba9fb23d5500607',
  path: 'outputs/stockroom-masonry-0101-04-aged-masonry/normal-baked.glb',
  sha256: '9a7eb235fad14a9376e9d6915df915bf5775ca208c21c79ee0bff67ee2512886',
}];

export const pitch = .48, rise = .22, depth = .36;
export const defaults = {width: 4.32, opening: 1.6, courses: 10, returnLength: 1.92};

export function dimensions(options) {
  const result = {...defaults, ...options};
  for (const [key, value] of Object.entries(result)) {
    if (!Object.hasOwn(defaults, key) || !Number.isFinite(value)) throw Error('Invalid masonry dimension: ' + key);
  }
  const {width, opening, courses, returnLength} = result;
  if (opening < 0 || (opening > 0 && opening < pitch / 4)) throw Error('Opening must be zero or at least 0.12 m');
  if (width < opening + 2 * depth - 1e-8) throw Error('Wall width needs 0.36 m on either side of the opening');
  if (!Number.isSafeInteger(courses) || courses < 1) throw Error('Clear courses must be a positive integer');
  if (returnLength !== 0 && returnLength < pitch / 4) throw Error('returnLength must be zero or at least 0.12 m');
  // A Three group must be able to index its children in a JS array.
  if (Math.ceil((width + returnLength) / pitch) * (courses + 3) > 0xffffffff) {
    throw Error('Masonry stone count exceeds the scene array capacity');
  }
  return result;
}

export const masonryType = 'stockroom-masonry';
export const masonrySource = 'stockroom:masonry-v1';

function check(record) {
  if (record.source !== masonrySource || !Array.isArray(record.stock) || record.stock.length !== stones.length ||
      !stones.every((stone, i) => record.stock[i] === stone.sha256)) throw Error('Unknown masonry stock or version');
  if (!record.masonry || !Object.keys(defaults).every(k => Object.hasOwn(record.masonry, k))) {
    throw Error('Incomplete masonry dimensions');
  }
  return {...record, masonry: dimensions(record.masonry)};
}

export const masonryRecordDomain = {
  type: masonryType, check,
  fields: ({masonry, stock}) => ({masonry, stock}),
  reloadable: record => Boolean(check(record)),
  async load(record, loaders, options) {
    const {loadMasonry} = await import('./stockroom-masonry.mjs');
    const root = await loadMasonry(check(record).masonry);
    try {
      if (options.isCurrent && !options.isCurrent()) throw Error('Masonry load superseded');
      return await loaders.constructed(root, record, options);
    } catch (error) {
      root.removeFromParent();
      const {disposeOwnedSceneTree} = await import('./workbench-scene-host.mjs');
      disposeOwnedSceneTree(root, []);
      throw error;
    }
  },
};

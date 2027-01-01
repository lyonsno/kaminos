import {BufferGeometry, BufferAttribute, Group, Mesh, MeshStandardMaterial, Vector3} from '../lib/three.core.js';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import {bisectFaces, extractFaces, capPlanarOpenings} from './poly-mesh-edit.mjs';

import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {disposeOwnedSceneTree} from './workbench-scene-host.mjs';
import {dimensions, stones, pitch, rise, depth} from './stockroom-masonry-record.mjs';

const joint = .008, bearing = .18;
// At the distant foundry camera a shallow backing wins depth tests against
// the dressed faces. Keep the mortar core 80 mm behind both elevations.
const core = depth - .16;
const sourcesByRoot = new WeakMap();

async function loadStone(stone) {
  const url = '/api/read?' + new URLSearchParams({root: 'greenroom', path: stone.path});
  const response = await fetch(url);
  if (!response.ok) throw Error('Bedded stone HTTP ' + response.status + ': ' + stone.path);
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') !== stone.sha256) {
    throw Error('Bedded stone differs from the accepted bake: ' + stone.path);
  }
  return (await new GLTFLoader().parseAsync(bytes, '')).scene.children[0];
}

export async function loadMasonry(recipe) {
  const sources = [];
  try {
    for (const stone of stones) sources.push(await loadStone(stone));
    const root = buildMasonry(sources, recipe);
    sourcesByRoot.set(root, sources);
    return root;
  } catch (error) {
    for (const source of sources) disposeOwnedSceneTree(source, []);
    throw error;
  }
}

// Keep the registered object (pose, selection and history), replace only its bond.
export function rebond(root, patch, {hasBindings = false} = {}) {
  const recipe = dimensions({...root.userData.masonry, ...patch});
  if (Object.keys(recipe).every(k => recipe[k] === root.userData.masonry[k])) return false;
  // Workbench addresses individual finishes by child index, not by course.
  if (hasBindings) throw Error('Unassign masonry materials before resizing');
  const sources = sourcesByRoot.get(root);
  if (!sources) throw Error('Missing masonry source meshes');
  const next = buildMasonry(sources, recipe);
  disposeOwnedSceneTree(root, sources);
  root.clear();
  for (const child of [...next.children]) root.add(child);
  root.name = next.name;
  root.userData.masonry = recipe;
  return true;
}

// Lay from the reveal out. Share a short remainder with its neighbour instead
// of leaving a chip at the end. The stock pitch never depends on the run.
function bond(length, stagger) {
  const spans = [];
  if (stagger && length >= pitch * .75) {
    spans.push(pitch / 2);
    length -= pitch / 2;
  }
  while (length > pitch + 1e-8) {
    spans.push(pitch);
    length -= pitch;
  }
  if (length < pitch / 4 && spans.length) {
    length = (length + spans.pop()) / 2;
    spans.push(length);
  }
  spans.push(length);
  return spans;
}

// Calibrate each donor once, then saw in its metre frame.
// Interpolate the donor UVs; the new end is a separate single-material draw.
function stockGeometry(source, paving = false) {
  const full = source.clone();
  full.clearGroups();
  full.computeBoundingBox();
  const size = full.boundingBox.getSize(new Vector3());
  full.center().scale((pitch - joint) / size.x, (rise - joint) / size.y, (depth - joint) / size.z);
  // Dress both bedding faces for reversible pavers, keeping the broken edges.
  if (paving) {
    const position = full.attributes.position;
    const half = (rise - joint) / 2;
    for (let i = 0; i < position.count; i++) {
      const t = position.getY(i) / half;
      position.setY(i, half * Math.sign(t) * (1 - (1 - Math.abs(t)) ** 2));
    }
    full.computeBoundingBox();
    full.computeVertexNormals();
  }
  const arrays = {
    positions: full.attributes.position.array, normals: full.attributes.normal.array,
    uvs: full.attributes.uv.array, indices: full.index.array,
  };
  const mask = new Uint8Array(arrays.indices.length / 3).fill(1);
  const cuts = new Map();
  return span => {
    if (Math.abs(span - pitch) < 1e-6) return {face: full};
    const key = span.toFixed(8);
    if (!cuts.has(key)) {
      const plane = {point: [span - (pitch + joint) / 2, 0, 0], normal: [1, 0, 0]};
      const split = bisectFaces(arrays, mask, plane);
      const {part} = extractFaces(split.arrays, split.side.map(s => s <= 0 ? 1 : 0));
      const {arrays: cut, capFaces} = capPlanarOpenings(part, plane, {side: -1});
      if (!capFaces) throw Error('Stone cut did not close');
      const end = extractFaces(cut, cut.faceMaterial).part;
      const toGeometry = ({positions, normals, uvs, indices}) => new BufferGeometry()
        .setAttribute('position', new BufferAttribute(positions, 3))
        .setAttribute('normal', new BufferAttribute(normals, 3))
        .setAttribute('uv', new BufferAttribute(uvs, 2))
        .setIndex(new BufferAttribute(indices, 1))
        .translate((pitch - span) / 2, 0, 0);
      cuts.set(key, {face: toGeometry(part), cap: toGeometry(end)});
    }
    return cuts.get(key);
  };
}

// Origin: centre of the inside threshold, on the hearth. +Z faces out.
export function buildMasonry(sources, options) {
  if (sources.length !== stones.length) throw Error('Incomplete masonry stock');
  const recipe = dimensions(options);
  const {width, opening, courses, returnLength} = recipe;
  const root = new Group();
  root.name = opening ? 'Foundry doorway' : 'Bonded wall';
  root.userData.masonry = recipe;
  root.userData.stock = stones.map(s => s.sha256);
  root.userData.stockSources = stones.map(s => s.original);
  const bed = new MeshStandardMaterial({color: 0x292421, roughness: .97});
  const iron = new MeshStandardMaterial({color: 0x282523, metalness: .53, roughness: .47});
  const saw = new MeshStandardMaterial({color: 0x574538, roughness: .89});
  const stock = sources.map(source => ({
    cut: stockGeometry(source.geometry),
    pave: opening ? stockGeometry(source.geometry, true) : null,
    palette: [0xbf9474, 0xa48977, 0xb98f72, 0xac8970, 0x687077, 0x737980, 0x52483d].map((color, i) => {
      const material = source.material.clone();
      material.color.setHex(color);
      material.roughness = i === 6 ? .78 : i >= 4 ? .67 : .75;
      return material;
    }),
  }));
  const add = (name, geometry, material, x, y, z) => {
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    root.add(mesh);
    return mesh;
  };
  const block = (name, material, x, y, z, w, h, d, bevel = .009) =>
    add(name, new RoundedBoxGeometry(w, h, d, 1, bevel), material, x, y, z);
  const clear = courses * rise, height = clear + 3 * rise;
  const pier = (width - opening) / 2;
  const foot = .16;
  const pierCentre = opening / 2 + pier / 2;
  const returnX = opening ? -opening / 2 - depth / 2 : -width / 2 + depth / 2;
  function run(id, row, start, length, reverse = false, sill = null) {
    const returning = id === 'return';
    let offset = 0, previous;
    const spans = bond(length, (row + Number(returning)) % 2);
    spans.forEach((span, i) => {
      const centre = start + (reverse ? -1 : 1) * (offset + span / 2);
      const seed = (row * 73 + i * 151 + id.charCodeAt(0) * 37) ** 2 % 1013;
      let index = Math.floor(seed / 7) % stock.length;
      if (index === previous) index = (index + 1 + seed % (stock.length - 1)) % stock.length;
      previous = index;
      const face = stock[index].palette[sill ? 6 : returning ? 4 + seed % 2 : seed % 4];
      const {face: geometry, cap} = sill ? stock[index].pave(span) : stock[index].cut(span);
      const piece = add(id + '-' + row + '-' + i, geometry, face,
        returning ? returnX : centre, (row + .5) * rise, returning ? -centre : depth / 2);
      piece.userData = {run: id, course: row, span, stock: index};
      if (cap) {
        const end = new Mesh(cap, saw);
        end.name = piece.name + '-cut';
        end.castShadow = end.receiveShadow = true;
        piece.add(end);
      }
      // Keep broken faces at the exposed ends and saw faces in the joint.
      const turn = cap ? (i > 0 && i === spans.length - 1) !== reverse : seed % 3 === 0;
      piece.rotateY((returning ? Math.PI / 2 : 0) + (turn ? Math.PI : 0));
      // The chisel-worn stone's twin scars on +Z read as a repeated stamp.
      const flip = !sill && index === 1 ? !turn : Math.floor(seed / 27) % 2;
      if (flip) piece.rotateX(Math.PI);
      if (sill) {
        sill.add(piece);
        piece.scale.y = foot / (rise - joint);
        piece.position.set(centre, 0, ((sillRows - 1) / 2 - row) * depth);
      }
      offset += span;
    });
  }

  const sillRows = Math.max(4, Math.ceil((returnLength + .58) / depth));
  // Recessed mortar follows the actual piers, never a plate across the void.
  if (opening) {
    for (const side of [-1, 1]) {
      block(side < 0 ? 'Left bed' : 'Right bed', bed, side * pierCentre, (clear - foot) / 2, depth / 2,
        pier - .05, clear + foot, core);
      block(side < 0 ? 'Left footing' : 'Right footing', saw, side * pierCentre, -foot / 2, depth / 2,
        pier - .008, foot, depth - .008);
      block(side < 0 ? 'Left shoulder' : 'Right shoulder', bed, side * (pierCentre + bearing / 2),
        clear + rise / 2, depth / 2, pier - bearing - .05, rise, core);
    }
    const sill = block('Sill', bed, 0, -foot / 2, .58 - sillRows * depth / 2,
      opening - .04, foot - .06, sillRows * depth - .05);
    for (let row = 0; row < sillRows; row++) run('sill', row, -opening / 2, opening, false, sill);
    block('Lintel', iron, 0, clear + rise / 2, depth / 2, opening + 2 * bearing, rise, depth + .046, .012);
    block('Crown bed', bed, 0, height - rise - .014, depth / 2, width - .05, 2 * rise - .028, core);
  } else {
    block('Wall bed', bed, 0, height / 2, depth / 2, width - .05, height - .04, core);
    block('Footing', saw, 0, -foot / 2, depth / 2, width - .008, foot, depth - .008);
  }
  if (returnLength) {
    block('Return bed', bed, returnX, (height - foot - .02) / 2, -returnLength / 2,
      core, height + foot - .02, returnLength - .04);
  }
  for (let row = 0; row < courses + 3; row++) {
    if (opening && row <= courses) {
      const seat = row === courses ? bearing : 0;
      run('left', row, -opening / 2 - seat, pier - seat, true);
      run('right', row, opening / 2 + seat, pier - seat);
    } else run('wall', row, -width / 2, width);
    if (returnLength) run('return', row, 0, returnLength);
  }
  return root;
}

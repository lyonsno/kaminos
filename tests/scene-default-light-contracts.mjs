import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as THREE from '../lib/three.webgpu.js';
import { readPageSource } from './helpers/page-source.mjs';

const source = readPageSource();
const end = source.indexOf('  // Transform gizmo');
const start = source.lastIndexOf('  if (fireLightFieldRouteParams()', end);
assert.ok(start > 0 && end > start, 'scene startup lighting section exists');
const scene = new THREE.Scene();
let restored = false;
const context = vm.createContext({
  THREE, scene, rimLight: null,
  fireLightFieldRouteParams: () => new URLSearchParams(),
  setRimLight() { restored = true; context.rimLight.visible = false; },
});
vm.runInContext(source.slice(start, end), context);
const lights = [];
scene.traverse(object => { if (object.isLight) lights.push(object); });
assert.equal(restored, false, 'startup must not restore an implicit singleton light');
assert.equal(lights.length, 0, 'startup installs no light outside authored scene objects');
console.log('scene default light contracts passed');

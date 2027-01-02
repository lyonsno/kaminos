// kaminos-test: node
// tests/helpers/page-modules.mjs: a copy of the page's modules and of the stage for each case. The cases run on a small
// checkout of their own, so that what they mean does not depend on which real module reads the stage today.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import * as sharedStage from '../src/workbench-state/stage.mjs';
import { pageModules } from './helpers/page-modules.mjs';

// What an import can add to a module's path and so name a second instance of it.
const SECOND_INSTANCE = ['?v=1', '#v1', '?x=.mjs', '#x.mjs'];
const root = mkdtempSync(path.join(os.tmpdir(), 'kaminos-page-modules-'));   // on macOS this path goes through a symbolic link
after(() => rmSync(root, { recursive: true, force: true }));
for (const [file, text] of Object.entries({
  'src/workbench-state/stage.mjs': `export let scene;
export let volume = null;
export function setVolume(value) { volume = value; }
export function publishStage(objects) { for (const [name, value] of Object.entries(objects)) { if (name !== 'scene') throw Error('The stage holds no ' + name + '.'); scene = value; } }
`,
  'src/page/shared.mjs': `import { scene } from '../workbench-state/stage.mjs';
import { Thing } from '../thing.mjs';
export let calls = 0;
export function readScene() { calls += 1; return scene; }
export const makeThing = () => new Thing();
`,
  'src/page/flame.mjs': `import { volume } from '../workbench-state/stage.mjs';
import { calls, readScene } from './shared.mjs';
export const readAll = () => ({ scene: readScene(), volume, calls });
`,
  'src/workbench-wiring/flame.wiring.mjs': "export { readScene } from '../page/shared.mjs';\n",
  'src/workbench-host/flame.host.mjs': "import { scene } from '../workbench-state/stage.mjs';\nexport const readScene = () => scene;\n",
  ...Object.fromEntries(SECOND_INSTANCE.map((suffix, i) => [`src/page/second-instance-${i}.mjs`, `import { scene } from '../workbench-state/stage.mjs${suffix}';\nexport const readScene = () => scene;\n`])),
  'src/thing.mjs': 'export class Thing {}\n',
})) { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); }
const copy = state => pageModules(state, { root });

test('each copy reads the very objects it was given', () => {
  class Scene { #children = ['kiln']; get children() { return this.#children; } }
  const first = new Scene(), second = new Scene();
  const one = copy({ scene: first }).load('src/page/shared.mjs'), two = copy({ scene: second }).load('src/page/shared.mjs');
  assert.equal(one.readScene(), first);
  assert.equal(two.readScene(), second);
  assert.equal(one.readScene(), first);
  assert.deepEqual(one.readScene().children, ['kiln']);
});

test('what a module keeps for itself starts afresh in each copy, and its exports stay live', () => {
  const one = copy({ scene: {} }).load('src/page/shared.mjs');
  one.readScene(); one.readScene();
  assert.equal(one.calls, 2);
  assert.equal(copy({ scene: {} }).load('src/page/shared.mjs').calls, 0);
});

test('the modules of one copy share its stage and each other', () => {
  const scene = {}, page = copy({ scene });
  const shared = page.load('src/page/shared.mjs'), flame = page.load('src/page/flame.mjs');
  shared.readScene();
  assert.deepEqual(flame.readAll(), { scene, volume: null, calls: 2 });
  assert.equal(page.load('src/page/shared.mjs'), shared);
});

test('a capability file, which may import the stage too, reads the copy\'s', () => {
  const scene = {};
  assert.equal(copy({ scene }).load('src/workbench-host/flame.host.mjs').readScene(), scene);
  assert.equal(copy({ scene }).load('src/workbench-wiring/flame.wiring.mjs').readScene(), scene);
});

test('state the page replaces can be given at the start and changed later', () => {
  const volume = { frame: 1 }, page = copy({ volume }), { readAll } = page.load('src/page/flame.mjs');
  assert.equal(readAll().volume, volume);
  page.stage.setVolume(null);
  assert.equal(readAll().volume, null);
  const scene = {};
  page.stage.publishStage({ scene });
  assert.equal(readAll().scene, scene);
});

test('a checkout named through a symbolic link gives its modules the copy\'s stage all the same', () => {
  const link = path.join(root, 'link-to-this-checkout');
  symlinkSync(root, link, 'dir');
  const scene = {}, volume = {}, page = pageModules({ scene, volume }, { root: link });
  assert.deepEqual(page.load('src/page/flame.mjs').readAll(), { scene, volume, calls: 1 });
  assert.equal(page.load('src/page/flame.mjs').readAll().scene, scene);
  assert.equal(page.load('src/workbench-host/flame.host.mjs').readScene(), scene);
  assert.equal(page.load('src/page/shared.mjs').calls, 2);
});

test('a module is known by where it is, however its path is written', () => {
  const page = copy({ scene: {} });
  assert.equal(page.load('src/page/../page/shared.mjs'), page.load('src/page/shared.mjs'));
  assert.equal(page.load('./src/page/shared.mjs'), page.load('src/page/shared.mjs'));
  for (const file of ['src/page/../thing.mjs', 'src/workbench-state/../../src/thing.mjs', '../src/page/shared.mjs']) assert.throws(() => page.load(file), { message: /would not be a copy/ }, file);
});

test('an import with a query or a hash, which would be a second instance that holds nothing, is refused', () => {
  SECOND_INSTANCE.forEach((suffix, i) => assert.throws(() => copy({ scene: {} }).load(`src/page/second-instance-${i}.mjs`),
    ({ message }) => message.includes(`second-instance-${i}.mjs imports ../workbench-state/stage.mjs${suffix}:`), suffix));
});

test('every other module stays single, so its classes are the same everywhere', async () => {
  const one = copy().load('src/page/shared.mjs').makeThing(), two = copy().load('src/page/shared.mjs').makeThing();
  const { Thing } = await import(path.join(root, 'src/thing.mjs'));
  assert.ok(one instanceof Thing && two instanceof Thing);
});

test('a name the stage does not hold, and a file that would not be copied, are refused', () => {
  assert.throws(() => copy({ renderer: {} }), { message: 'The stage holds no renderer.' });
  assert.throws(() => copy({ '': {} }), { message: 'The stage holds no .' });
  assert.throws(() => copy().load('src/thing.mjs'), { message: /^src\/thing\.mjs would not be a copy/ });
  assert.throws(() => copy().load('src/page/none.mjs'), { code: 'ENOENT' });
});

test('by default the copy is of this repository, and the shared stage is left alone', () => {
  const given = Object.fromEntries(sharedStage.stageNames.map(name => [name, { name }]));
  const page = pageModules({ ...given, volumePrototype: given });
  for (const name of sharedStage.stageNames) assert.equal(page.stage[name], given[name], name);
  assert.equal(page.stage.volumePrototype, given);
  assert.equal(typeof page.load('src/page/shared.mjs'), 'object');
  for (const name of sharedStage.stageNames) assert.equal(sharedStage[name], undefined, name);
  assert.equal(sharedStage.volumePrototype, null);
});

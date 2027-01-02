// kaminos-test: node
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {packU2NetModule} from '../scripts/pack-u2net-module.mjs';
import { installWithKit, checkRunnerBinding } from './helpers/installed-model-kit.mjs';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'u2net-package-'));
try {
  const release = await packU2NetModule({out: scratch});
  assert.equal(release.version, '0.2.0', 'external Kit imports require an opt-in upgrade from 0.1.x');
  const packed = await packU2NetModule({out: scratch, version: '0.2.3'});
  const manifest = JSON.parse(execFileSync('tar', ['-xOzf', packed.tarball, 'package/package.json'], {encoding: 'utf8'}));
  assert.equal(manifest.private, false, 'the U2Net release archive must be publishable');
  assert.deepEqual(manifest.publishConfig, {access: 'public'});
  assert.equal(manifest.version, '0.2.3');
  const app = path.join(scratch, 'app');
  await fs.mkdir(app);
  await fs.writeFile(path.join(app, 'package.json'), JSON.stringify({private: true, type: 'module'}));
  installWithKit(app, packed.tarball);
  const require = createRequire(path.join(app, 'package.json'));
  const entry = require.resolve('@kaminos/u2net');
  await checkRunnerBinding(entry, 'createU2NetApp');
  const api = await import(pathToFileURL(entry).href);
  const direct = path.join(scratch, 'direct');
  execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../scripts/build-u2net-module.mjs'), '--out', direct]);
  const standalone = await import(pathToFileURL(path.join(direct, 'u2net-inference.js')).href);
  assert.deepEqual(Object.keys(standalone), Object.keys(api));
  for (const name of ['createU2NetApp', 'loadU2NetPackage', 'createU2NetRunner', 'removeForegroundU2Net']) {
    assert.equal(typeof api[name], 'function', `installed package exposes ${name}`);
  }
  for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
    assert.deepEqual(await fs.readFile(path.join(path.dirname(entry), file)),
      await fs.readFile(new URL(`../webgpu-inference-kit/${file}`, import.meta.url)));
  }
  console.log('U2Net publishable archive and outside-install exports: PASS');
} finally {
  await fs.rm(scratch, {recursive: true, force: true});
}

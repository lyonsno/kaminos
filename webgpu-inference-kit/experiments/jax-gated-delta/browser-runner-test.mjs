// kaminos-test: node
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {q4Fixture} from './q4-reference.mjs';
import {makeTrainingRun} from './training.mjs';

async function scratch(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'training-browser-test-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  return dir;
}

function run(runner, args, preload) {
  const options = preload ? ['--import', pathToFileURL(preload).href] : [];
  return spawnSync(process.execPath, [...options, runner, ...args], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  });
}

test('packed browser witness preserves runtime and checks if the report aliases them', async t => {
  const dir = await scratch(t);
  for (const [flag, alias] of [['--jax-module', 'direct'], ['--checks-module', 'symlink'], ['--jax-module', 'hardlink']]) {
    const bundle = path.join(dir, alias + '.mjs');
    const output = alias === 'direct' ? bundle : path.join(dir, alias + '-report.json');
    const bytes = 'export const intact = true;\n';
    await fs.writeFile(bundle, bytes);
    if (alias === 'symlink') await fs.symlink(bundle, output);
    if (alias === 'hardlink') await fs.link(bundle, output);
    const child = run('browser-runner.mjs', [
      '--experiment', 'packed-affine4', '--out', output, '--chrome', '/missing/browser', flag, bundle,
    ]);
    assert.equal(child.status, 1);
    assert.equal(await fs.readFile(bundle, 'utf8'), bytes, alias);
    assert.match(child.stderr, /output aliases/);
  }
});

test('both browser witnesses retain startup identity and cause when loopback bind fails', async t => {
  const dir = await scratch(t);
  const preload = path.join(dir, 'deny-loopback.mjs');
  const manifest = path.join(dir, 'manifest.json');
  const bundle = path.join(dir, 'jax.mjs');
  const bundleBytes = 'export const runtime = "disposable";\n';
  await fs.writeFile(bundle, bundleBytes);
  await fs.writeFile(preload, `
    import {Server} from 'node:net';
    Server.prototype.listen = function () {
      const error = Object.assign(new Error('controlled loopback bind failure'), {code: 'EPERM'});
      process.nextTick(() => this.emit('error', error));
      return this;
    };
  `);
  await fs.writeFile(manifest, JSON.stringify(await makeTrainingRun({fixtures: [q4Fixture()], updates: 1})));
  for (const [label, runner, args] of [
    ['gdn-checkpoint', 'browser-runner.mjs', ['--experiment', 'gdn-checkpoint']],
    ['qwen-attention-layer', 'browser-runner.mjs', ['--experiment', 'qwen-attention-layer', '--jax-module', bundle]],
    ['trainer', 'training-runner.mjs', ['--manifest', manifest]],
  ]) {
    const output = path.join(dir, label + '.json');
    const child = run(runner, ['--out', output, '--chrome', process.execPath, ...args], preload);
    assert.equal(child.status, 1, child.stderr);
    const report = JSON.parse(await fs.readFile(output, 'utf8'));
    assert.equal(report.status, 'failed');
    assert.equal(report.phase, 'server-start', label);
    assert.match(report.error.message, /controlled loopback bind failure/);
    assert.equal(report.cleanup.serverClosed, true);
    assert.equal(report.browserPid, undefined);
    if (runner === 'browser-runner.mjs') {
      assert.equal(report.requested.experiment, label);
      assert.match(report.sourceCommit, /^[a-f0-9]{40}$/);
      assert.ok(Object.keys(report.sourceSha256).length);
      if (label === 'qwen-attention-layer') {
        assert.equal(report.sourceSha256['/_packed/jax.mjs'], createHash('sha256').update(bundleBytes).digest('hex'));
      }
    } else {
      assert.match(report.source.commit, /^[a-f0-9]{40}$/);
      assert.match(report.manifest.sha256, /^[a-f0-9]{64}$/);
    }
  }
});

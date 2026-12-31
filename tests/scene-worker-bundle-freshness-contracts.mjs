// kaminos-test: node
// The worker bundle, src/scene-worker.entry.bundle.mjs, is generated and
// checked in. Git can merge it cleanly and leave its bytes stale, and
// tests/scene-worker-entry-build.mjs builds a scratch copy without comparing
// it with the tracked file. tools/scene-worker-bundle-freshness.mjs builds the
// tree's bundle to a scratch file and compares the two.
//
// This is a warning flow: a tracked bundle that differs from the fresh build
// prints
//   kaminos-test-warning: worker bundle stale: <both hashes>; <remedy>
// and a comparison that could not be made (the build failed, wrote nothing,
// or ran too long) prints
//   kaminos-test-warning: worker bundle not compared: <why>; <remedy>
// and the test passes either way. A tracked bundle that matches prints no
// warning. Nothing here reads "fresh" unless both files were read and their
// bytes are equal.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TRACKED_BUNDLE, sceneWorkerBundleFreshness, freshnessEvidence } from '../tools/scene-worker-bundle-freshness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tool = path.join(root, 'tools', 'scene-worker-bundle-freshness.mjs');
const realBuildTool = path.join(root, 'tools', 'build-scene-worker.mjs');
const WARNING = 'kaminos-test-warning: ';
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// A stand-in for tools/build-scene-worker.mjs that takes the same arguments
// and does what plan.json beside it says: the bytes it writes, the report it
// writes (fields over a truthful one, or none), its exit code, stderr and delay.
const FAKE_BUILD = `import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
const plan = JSON.parse(fs.readFileSync(new URL('./plan.json', import.meta.url), 'utf8'));
const value = flag => process.argv[process.argv.indexOf(flag) + 1];
const out = path.resolve(value('--out')), reportPath = path.resolve(value('--report')), repoRoot = path.resolve(value('--repo-root'));
if (plan.sleepMs) await new Promise(done => setTimeout(done, plan.sleepMs));
if (plan.stderr) process.stderr.write(plan.stderr);
if (plan.bytes !== null) fs.writeFileSync(out, plan.bytes);
if (plan.report !== null) fs.writeFileSync(reportPath, JSON.stringify({ status: 'built', repoRoot, out, failurePhase: null,
  outputSha256: plan.bytes === null ? null : crypto.createHash('sha256').update(plan.bytes).digest('hex'), ...plan.report }));
process.exitCode = plan.exit;
`;

// A scratch checkout: a tracked bundle (or none) and a fake build tool.
function checkout(t, { tracked = 'bundle A\n', bytes = 'bundle A\n', report = {}, exit = 0, stderr = '', sleepMs = 0 } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kaminos-bundle-freshness-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src'));
  if (tracked !== null) fs.writeFileSync(path.join(dir, TRACKED_BUNDLE), tracked);
  fs.mkdirSync(path.join(dir, 'fake'));
  fs.writeFileSync(path.join(dir, 'fake', 'build.mjs'), FAKE_BUILD);
  fs.writeFileSync(path.join(dir, 'fake', 'plan.json'), JSON.stringify({ bytes, report, exit, stderr, sleepMs }));
  return { repoRoot: dir, buildTool: path.join(dir, 'fake', 'build.mjs') };
}

const notCompared = (result, why) => {
  assert.equal(result.status, 'not-compared', JSON.stringify(result));
  assert.match(result.message, /^worker bundle not compared: /);
  assert.match(result.message, why);
  assert.match(result.message, /; whether tracked src\/scene-worker\.entry\.bundle\.mjs is stale is unknown; node tools\/scene-worker-bundle-freshness\.mjs --repo-root \. reruns the comparison$/);
  assert.ok(!/[\r\n]/.test(result.message), JSON.stringify(result.message));
};

test('a tracked bundle with the bytes of a fresh build is fresh and has nothing to warn about', t => {
  const result = sceneWorkerBundleFreshness(checkout(t));
  assert.equal(result.status, 'fresh');
  assert.equal(result.message, null);
  assert.deepEqual(result.tracked, { path: TRACKED_BUNDLE, sha256: sha256('bundle A\n'), bytes: 9 });
  assert.deepEqual(result.built, { sha256: sha256('bundle A\n'), bytes: 9 });
  assert.equal(result.build.exit, 0);
});

test('a tracked bundle that differs from the fresh build is stale: both hashes, both sizes and the rebuild command', t => {
  const fixture = checkout(t, { tracked: 'bundle merged by git\n', bytes: 'bundle A\n' });
  const result = sceneWorkerBundleFreshness(fixture);
  assert.equal(result.status, 'stale');
  assert.equal(result.message, `worker bundle stale: tracked src/scene-worker.entry.bundle.mjs (sha256 ${sha256('bundle merged by git\n').slice(0, 12)}, 21 bytes) differs from a fresh build of this tree (sha256 ${sha256('bundle A\n').slice(0, 12)}, 9 bytes); from the checkout root, node tools/build-scene-worker.mjs --repo-root . rebuilds it; commit the result`);
  assert.equal(result.tracked.sha256, sha256('bundle merged by git\n'));
  assert.equal(result.built.sha256, sha256('bundle A\n'));
  // The check reads the tracked file and never writes it, and leaves no scratch build behind.
  assert.equal(fs.readFileSync(path.join(fixture.repoRoot, TRACKED_BUNDLE), 'utf8'), 'bundle merged by git\n');
  assert.equal(fs.existsSync(result.build.out), false, result.build.out);
  assert.notEqual(path.dirname(result.build.out), path.join(fixture.repoRoot, 'src'));
});

test('the real build tool failing on a tree without its sources is not compared, with the phase and the error', t => {
  const fixture = checkout(t);
  const result = sceneWorkerBundleFreshness({ repoRoot: fixture.repoRoot, buildTool: realBuildTool });
  notCompared(result, /: the build failed in phase inputs: ENOENT[^;]*scene-worker\.entry\.mjs/);
  assert.equal(result.built, null);
  assert.equal(result.build.phase, 'inputs');
});

test('a build that reports failure, exits without a report, cannot start or runs too long is not compared', t => {
  notCompared(sceneWorkerBundleFreshness(checkout(t, { bytes: null, exit: 1, report: { status: 'failed', failurePhase: 'bundle', error: 'Could not resolve "./missing.mjs"\nsecond line' } })),
    /: the build failed in phase bundle: Could not resolve "\.\/missing\.mjs";/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { bytes: null, exit: 1, report: null, stderr: 'warning: something else\nError [ERR_MODULE_NOT_FOUND]: Cannot find package \'esbuild\'\n    at x\n' })),
    /: the build exited 1 without a report: Error \[ERR_MODULE_NOT_FOUND\]: Cannot find package 'esbuild';/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { bytes: null, exit: 3, report: null })), /: the build exited 3 without a report;/);
  const missing = checkout(t);
  notCompared(sceneWorkerBundleFreshness({ repoRoot: missing.repoRoot, buildTool: path.join(missing.repoRoot, 'fake', 'no-such-build.mjs') }),
    /: the build tool .*no-such-build\.mjs is missing;/);
  const slow = sceneWorkerBundleFreshness({ ...checkout(t, { sleepMs: 60000 }), timeoutMs: 300 });
  notCompared(slow, /: the build was stopped after 300 ms without finishing;/);
});

// Exit 0 is not evidence. The bytes compared must be the ones this build wrote
// for this tree, or a matching tracked file proves nothing.
test('a build that exits 0 is believed only when its report says it built this tree to this file and the output is there', t => {
  notCompared(sceneWorkerBundleFreshness(checkout(t, { report: { status: 'failed', failurePhase: 'output', error: 'Worker bundle omitted actual owner src/volume-core.js' } })),
    /: the build failed in phase output: Worker bundle omitted actual owner src\/volume-core\.js;/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { report: null })), /: the build exited 0 without a report;/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { report: { status: 'building' } })), /: the build exited 0 but its report says building, not built;/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { report: { repoRoot: '/another/checkout' } })), /: the build's report is for \/another\/checkout, not this tree;/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { report: { out: '/another/bundle.mjs' } })), /: the build's report is for the output \/another\/bundle\.mjs, not the scratch file it was given;/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { bytes: null })), /: the build reported success but its output could not be read: ENOENT;/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { tracked: '', bytes: '' })), /: the build reported success but its output is empty;/);
  notCompared(sceneWorkerBundleFreshness(checkout(t, { report: { outputSha256: sha256('other bytes') } })), /: the build's output \(sha256 [0-9a-f]{12}\) is not the one its report names \(sha256 [0-9a-f]{12}\);/);
});

test('a tracked bundle that cannot be read is not compared', t => {
  const result = sceneWorkerBundleFreshness(checkout(t, { tracked: null }));
  notCompared(result, /: tracked src\/scene-worker\.entry\.bundle\.mjs could not be read: ENOENT;/);
  assert.equal(result.tracked, null);
});

test('the command line needs the checkout named, prints the finding and exits 0 fresh, 1 stale, 2 not compared', t => {
  const run = (fixture, ...flags) => spawnSync(process.execPath, [tool, '--repo-root', fixture.repoRoot, '--build-tool', fixture.buildTool, ...flags], { encoding: 'utf8' });
  const fresh = run(checkout(t));
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /^worker bundle check: fresh; tracked sha256 [0-9a-f]{64} \(9 bytes\); fresh build sha256 [0-9a-f]{64} \(9 bytes\)\n$/);
  const stale = run(checkout(t, { tracked: 'old\n' }));
  assert.equal(stale.status, 1, stale.stderr);
  assert.match(stale.stdout, /^worker bundle check: stale; tracked sha256 [0-9a-f]{64} \(4 bytes\); fresh build sha256 [0-9a-f]{64} \(9 bytes\)\nworker bundle stale: /);
  const failed = run(checkout(t, { bytes: null, exit: 1, report: null }), '--json');
  assert.equal(failed.status, 2, failed.stderr);
  const document = JSON.parse(failed.stdout);
  assert.equal(document.status, 'not-compared');
  assert.match(document.message, /^worker bundle not compared: the build exited 1 without a report;/);
  const unnamed = spawnSync(process.execPath, [tool], { encoding: 'utf8' });
  assert.equal(unnamed.status, 2);
  assert.match(unnamed.stderr, /--repo-root <checkout>/);
});

// This checkout's own bundle, as a warning. It has no assertion on the
// finding: a stale bundle, a build that fails and a check that breaks are all
// reported and none of them fails the test. The first line it prints is the
// evidence, with both full hashes, so a run's log shows what was compared.
test('this checkout: a stale or uncomparable worker bundle is reported as a warning', () => {
  let warning;
  try {
    const result = sceneWorkerBundleFreshness({ repoRoot: root });
    console.log(freshnessEvidence(result));
    warning = result.message;
  } catch (error) {
    warning = `worker bundle not compared: the check itself failed: ${String(error?.message ?? error).split(/\r?\n|\r/)[0]}; whether tracked ${TRACKED_BUNDLE} is stale is unknown; node tools/scene-worker-bundle-freshness.mjs --repo-root . reruns the comparison`;
  }
  if (warning) console.log(WARNING + warning);
});

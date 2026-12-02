// kaminos-test: node
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchChrome } from '../models/flux2-klein/cdp-harness.mjs';

test('a failed CDP startup settles the browser child and removes its private profile', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'klein-failed-start-'));
  const fake = path.join(root, 'fixture-browser');
  const report = {};
  try {
    await writeFile(fake, `#!${process.execPath}
console.error('DevTools listening on ws://127.0.0.1:1/devtools/browser/test');
setInterval(() => {}, 1000);
`, { mode: 0o755 });
    await assert.rejects(launchChrome(fake, [], report), /fetch failed/);
    assert.ok(report.ownedBrowserPid);
    assert.throws(() => process.kill(report.ownedBrowserPid, 0), { code: 'ESRCH' });
    await assert.rejects(stat(report.profile.dir), { code: 'ENOENT' });
  } finally {
    if (report.ownedBrowserPid) {
      try { process.kill(report.ownedBrowserPid, 'SIGTERM'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    if (report.profile?.temporary) await rm(report.profile.dir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});

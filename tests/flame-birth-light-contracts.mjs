// kaminos-test: node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyEmitterBirthLight } from './helpers/particle-emitter-fixture.mjs';

function samples() {
  return [
    [[0, 0], [0, 0], [0, 0], [0, 0]],
    [[1, 7], [1, 7], [0, 0], [0, 0]],
    [[2, 7], [2, 7], [1, 11], [1, 11]],
  ].map((rows, step) => ({
    step, recordLength: 96,
    slots: rows.map(([age, red], slot) => ({ slot, age, red })),
  }));
}

test('the Flame birth-light oracle refuses missing, partial and non-finite GPU readbacks', () => {
  verifyEmitterBirthLight(samples());
  assert.throws(() => verifyEmitterBirthLight([]), /three GPU readbacks/);
  const partial = samples();
  partial[1].recordLength -= 24;
  partial[1].slots.pop();
  assert.throws(() => verifyEmitterBirthLight(partial), /step 1: expected four complete carrier records/);
  for (const red of [NaN, Infinity, null, 0]) {
    const dark = samples();
    dark[1].slots[0].red = red;
    assert.throws(() => verifyEmitterBirthLight(dark), /step 1, cohort age 1, slot 0: expected red light 7/);
  }
});

test('the Flame birth-light oracle detects a refreshed cache and a displaced older cohort', () => {
  const overwritten = samples();
  overwritten[2].slots[0].red = 11;
  assert.throws(() => verifyEmitterBirthLight(overwritten), /step 2, cohort age 2, slot 0: expected red light 7, got 11/);
  const displaced = samples();
  displaced[2].slots = [
    { slot: 0, age: 1, red: 11 }, { slot: 1, age: 2, red: 7 },
    { slot: 2, age: 2, red: 7 }, { slot: 3, age: 1, red: 11 },
  ];
  assert.throws(() => verifyEmitterBirthLight(displaced), /step 2, slot 0: older cohort did not retain its slot/);
});

const invalidInvocations = [
  ['unknown option', output => ['--report', output, '--unknown-option'], /Unknown option/],
  ['missing value before an inline destination', output => ['--report', `--report=${output}`], /argument is ambiguous/],
  ['missing value before a separate destination', output => ['--report', '--report', output], /argument is ambiguous/],
];
for (const [fault, argumentsFor, diagnostic] of invalidInvocations) {
  for (const priorPass of [false, true]) {
    test(`${fault} writes a failure report ${priorPass ? 'over an old pass' : 'at a fresh path'}`, async () => {
      const scratch = await mkdtemp(join(tmpdir(), 'flame-birth-argument-test-'));
      try {
        const output = join(scratch, 'report.json');
        if (priorPass) await writeFile(output, '{"ok":true,"phase":"verdict","routes":{"chromium":{"ok":true}}}');
        const cli = fileURLToPath(new URL('../tools/test-flame-birth-light.mjs', import.meta.url));
        const result = spawnSync(process.execPath, [cli, ...argumentsFor(output)], { encoding: 'utf8', env: { ...process.env, TMPDIR: scratch } });
        assert.equal(result.status, 1, result.stderr);
        const report = JSON.parse(await readFile(output, 'utf8'));
        assert.equal(report.ok, false);
        assert.equal(report.phase, 'arguments');
        assert.match(report.error, diagnostic);
        assert.deepEqual(report.routes, {});
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    });
  }
}

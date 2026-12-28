// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

test('loading the worker editor on the page leaves GPU flame implementation in the worker', async () => {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
    entryPoints: ['src/scene-worker-page-entry.mjs'],
    bundle: true,
    write: false,
    metafile: true,
    packages: 'external',
    logLevel: 'silent',
    format: 'esm',
    plugins: [{
      name: 'initial-static-module-graph',
      setup(builder) {
        builder.onResolve({filter: /.*/}, args =>
          args.kind === 'dynamic-import' ? {path: args.path, external: true} : undefined);
      },
    }],
  });
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(inputs.includes('src/scene-worker-page-entry.mjs'), 'exercise the worker editor entry');
  assert.deepEqual(inputs.filter(path => ['src/volume-core.js','src/volume-world-smoke.mjs'].includes(path)), []);
});

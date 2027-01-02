import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

const kitRoot = new URL('../../webgpu-inference-kit/', import.meta.url);
const kit = JSON.parse(readFileSync(new URL('package.json', kitRoot), 'utf8'));

export function installWithKit(app, tarball) {
  const [archive] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json',
    '--pack-destination', path.dirname(app)], { cwd: kitRoot }));
  execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
    '--package-lock=false', path.join(path.dirname(app), archive.filename), tarball], { cwd: app, stdio: 'pipe' });
}

// Leave the model archive alone. Interpose only at the application's installed
// Kit entry and verify that construction actually traverses the changed runner.
export async function checkRunnerBinding(entry, factory) {
  const url = pathToFileURL(entry);
  const core = pathToFileURL(createRequire(url).resolve(kit.name + '/core')).href;
  const source = `
    import { createWebGpuApplicationRunner as create } from '${core}';
    export * from '${core}';
    export let calls = 0;
    export function createWebGpuApplicationRunner(options) { calls++; return create(options); }
  `;
  const probe = 'data:text/javascript,' + encodeURIComponent(source);
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === kit.name + '/core' && context.parentURL === url.href) {
      assert.equal(next(specifier, context).url, core);
      return { url: probe, shortCircuit: true };
    }
    return next(specifier, context);
  } });
  try {
    const module = await import(url);
    const device = { features: new Set(), limits: {}, lost: new Promise(() => {}),
      queue: { submit() {}, async onSubmittedWorkDone() {} } };
    const app = await module[factory]({ device, load: false });
    await app.destroy();
    assert.equal((await import(probe)).calls, 1, factory + ' must use the installed Kit runner');
    const manifest = JSON.parse(readFileSync(new URL('package.json', url), 'utf8'));
    assert.equal(manifest.dependencies?.[kit.name], '^' + kit.version);
  } finally { hooks.deregister(); }
}

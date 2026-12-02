import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const options = { report: { type: 'string' } };
const args = process.argv.slice(2);
// Recover the last usable destination before strict validation. Scan raw
// arguments so a bare --report never consumes a following report option.
let reportPath;
for (let i = 0; i < args.length && args[i] !== '--'; i++) {
  const arg = args[i];
  if (arg.startsWith('--report=') && arg.length > '--report='.length) {
    reportPath = arg.slice('--report='.length);
  } else if (arg === '--report' && args[i + 1] && !/^-.+/.test(args[i + 1])) {
    reportPath = args[++i];
  }
}
const root = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const output = reportPath
  ? resolve(reportPath) : join(await mkdtemp(join(tmpdir(), 'kaminos-flame-birth-light-')), 'report.json');
await mkdir(dirname(output), { recursive: true });
const report = { ok: false, phase: 'arguments', root, requested: ['native-dawn', 'chromium'], routes: {} };
const save = () => writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
await save();
console.log(`Flame birth light report: ${output}`);

async function serveFixture() {
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, 'http://127.0.0.1');
      if (pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end('<!doctype html><title>Flame birth light test</title>');
        return;
      }
      // Serve only ES modules inside this checkout, including symlink resolution.
      if (!/^\/[a-zA-Z0-9_./-]+\.m?js$/.test(pathname)) throw new Error('not a source module');
      const file = await realpath(join(root, pathname));
      if (!file.startsWith(root + sep)) throw new Error('outside checkout');
      const source = await readFile(file);
      response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
      response.end(source);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((ready, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', ready);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise((done, fail) => server.close(error => error ? fail(error) : done())),
  };
}

async function native(route) {
  const { withKaminosGpu } = await import('./shader-herder.mjs');
  const { runEmitterBirthLight } = await import('../tests/helpers/particle-emitter-fixture.mjs');
  await withKaminosGpu(async ({ device, adapterInfo }) => {
    route.adapter = adapterInfo;
    await save();
    route.samples = await runEmitterBirthLight(device);
  }, { dawnFlags: ['backend=metal'], onEvidence: evidence => { route.evidence = evidence; } });
  if (route.evidence?.authority !== 'hardware-execution') throw new Error('native Dawn did not execute on hardware');
}

async function closeBrowser(browser) {
  const { child, cdp } = browser;
  const running = () => child.exitCode === null && child.signalCode === null;
  if (!running()) return browser.close();
  const exited = once(child, 'exit');
  // Let Chromium shut down its renderer processes before the launcher's
  // signal-based cleanup removes the private profile.
  cdp.call('Browser.close').catch(() => {});
  await Promise.race([exited, delay(5000, null, { ref: false })]);
  await browser.close();
  if (running()) await Promise.race([exited, delay(5000, null, { ref: false })]);
  if (running()) throw new Error(`Chrome process ${child.pid} did not exit`);
}

async function chromium(route) {
  const [{ resolveHeadlessBrowser }, { launchChrome, openPage }] = await Promise.all([
    import('../volume-arm-capture-checks.mjs'), import('../models/supermat/chrome-cdp.mjs'),
  ]);
  const { resolvedExecutable, source } = resolveHeadlessBrowser({
    env: { KAMINOS_HEADLESS_BROWSER: process.env.KAMINOS_BROWSER },
  });
  route.executable = resolvedExecutable;
  route.executableSource = source;
  await save();
  const server = await serveFixture();
  let browser;
  try {
    route.url = server.origin;
    browser = await launchChrome({ chrome: resolvedExecutable, onExit: exit => { route.browserExit = exit; } });
    route.version = browser.version.product;
    route.processId = browser.child.pid;
    await save();
    const sessionId = await openPage(browser.cdp, server.origin);
    const result = await browser.cdp.call('Runtime.evaluate', {
      awaitPromise: true, returnByValue: true,
      expression: `(async () => {
        const adapter = await navigator.gpu?.requestAdapter();
        if (!adapter) throw new Error('Chromium did not return a WebGPU adapter');
        const {vendor, architecture, device: name, isFallbackAdapter} = adapter.info;
        const info = {vendor, architecture, name, isFallbackAdapter};
        if (vendor !== 'apple' || isFallbackAdapter !== false) {
          return {adapter: info, error: 'Chromium requires a nonfallback Apple adapter for this comparison'};
        }
        const device = await adapter.requestDevice();
        try {
          const {runEmitterBirthLight} = await import('/tests/helpers/particle-emitter-fixture.mjs');
          return {adapter: info, samples: await runEmitterBirthLight(device)};
        } catch (error) {
          return {adapter: info, error: String(error)};
        } finally {
          device.destroy();
        }
      })()`,
    }, sessionId);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    if (!result.result.value) throw new Error('Chromium returned no GPU result');
    Object.assign(route, result.result.value);
    if (route.error) throw new Error(route.error);
  } finally {
    try { if (browser) await closeBrowser(browser); } finally { await server.close(); }
  }
}

try {
  parseArgs({ args, options });
  report.phase = 'source';
  const { sourceIdentity } = await import('../models/flux2-klein/cdp-harness.mjs');
  const { verifyEmitterBirthLight } = await import('../tests/helpers/particle-emitter-fixture.mjs');
  report.source = sourceIdentity(root);
  if (!report.source.rev) throw new Error(`source identity unavailable: ${report.source.error}`);
  for (const [name, run] of [['native-dawn', native], ['chromium', chromium]]) {
    report.phase = name;
    const route = report.routes[name] = { ok: false };
    await save();
    try {
      await run(route);
      verifyEmitterBirthLight(route.samples);
      route.ok = true;
      console.log(`${name}: step 1 lit two newborns at 7; step 2 lit two newborns at 11 and retained two older carriers at 7`);
    } catch (error) {
      route.error = error.message;
      console.error(`${name}: ${route.error}`);
    }
    await save();
  }
  report.ok = report.requested.every(name => report.routes[name]?.ok);
  report.phase = 'verdict';
} catch (error) {
  report.error = error.message;
  console.error(`${report.phase}: ${report.error}`);
} finally {
  await save();
  if (!report.ok) process.exitCode = 1;
}

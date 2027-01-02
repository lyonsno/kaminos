import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  WITNESS_SERVED_FILES,
  finalizeWitnessCleanup,
  persistReportSnapshot,
  qualifyPageAdapterProbe,
  requireParsedCoverageStatusLine,
  requireWorkerCoverageBaseline,
  sha256Hex,
  shapeRuntimeIdentityInputs,
  verifyCoverageProgress,
  verifyEffectiveRuntimeIdentity,
  verifyPostReplacementResidentReadback,
} from './worker-workbench-host-witness-contract.mjs';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const DEFAULT_GREENROOM_ROOT = process.env.GPU_GREENROOM_DIR
  || '/Users/noahlyons/.local/state/epistaxis/worktrees/gpu-greenroom-mini-space-watch-0101';
const DEFAULT_CHROME_BIN = process.env.KAMINOS_BROWSER
  || '/Users/noahlyons/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';

function parseCliArgs(argv) {
  const opts = {
    repoRoot: DEFAULT_REPO_ROOT,
    greenroomRoot: DEFAULT_GREENROOM_ROOT,
    chromeBin: DEFAULT_CHROME_BIN,
    outDir: path.join(os.tmpdir(), 'kaminos-worker-workbench-host-witness-out'),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--repo-root' && argv[i + 1]) opts.repoRoot = path.resolve(argv[++i]);
    else if (arg === '--out-dir' && argv[i + 1]) opts.outDir = path.resolve(argv[++i]);
    else if (arg === '--greenroom-root' && argv[i + 1]) opts.greenroomRoot = path.resolve(argv[++i]);
    else if (arg === '--chrome' && argv[i + 1]) opts.chromeBin = path.resolve(argv[++i]);
  }
  return opts;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function stopChild(child) {
  if (!child) return true;
  if (child.exitCode !== null || child.signalCode !== null) return true;
  const exited = new Promise(resolve => child.once('exit', resolve));
  try { child.kill('SIGTERM'); } catch {}
  if (await Promise.race([exited.then(() => true), delay(3000).then(() => false)])) return true;
  try { child.kill('SIGKILL'); } catch {}
  await Promise.race([exited, delay(2000)]);
  return child.exitCode !== null || child.signalCode !== null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(label, fn, timeoutMs = 45000, intervalMs = 200, checkFatal = null) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (checkFatal) checkFatal();
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await delay(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

function readProcessCwd(pid) {
  const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' });
  const line = out.split('\n').find(l => l.startsWith('n'));
  return line ? line.slice(1).trim() : null;
}

export async function runWorkerWorkbenchWitness(options = {}) {
  const {
    repoRoot = DEFAULT_REPO_ROOT,
    greenroomRoot = DEFAULT_GREENROOM_ROOT,
    chromeBin = DEFAULT_CHROME_BIN,
    outDir = path.join(os.tmpdir(), 'kaminos-worker-workbench-host-witness-out'),
  } = options;
  const reportPath = path.join(outDir, 'report.json');

  const greenroom = args => execFileSync('python3', ['-m', 'gpu_queue.cli', ...args], {
    env: { ...process.env, PYTHONPATH: greenroomRoot },
    encoding: 'utf8',
  });

  const report = {
    timestamp: new Date().toISOString(),
    ok: false,
    assertionsPassed: false,
    failurePhase: 'setup',
    error: null,
    scriptPath: SCRIPT_PATH,
    branch: null,
    headCommit: null,
    dirty: null,
    dirtyEntries: [],
    observedServerCwd: null,
    runtimeIdentityVerification: null,
    runtimeConfig: null,
    servedBundleSha256: null,
    servedModuleDigests: null,
    pageContextGpuAdapterProbe: null,
    workerGpuEvidence: null,
    greenroomLeaseId: null,
    browserVersion: null,
    seededPreset: null,
    stageTimeline: [],
    standardViewport: null,
    workerViewport: null,
    consoleErrors: [],
    pageExceptions: [],
    cleanup: {
      wsClosed: false,
      browserStopped: false,
      serverStopped: false,
      leaseReleased: false,
      leaseRetained: false,
      retainedHolder: null,
      runDirRemoved: false,
      errors: [],
    },
  };

  const checkpoint = stage => {
    report.stageTimeline.push({ stage, at: new Date().toISOString() });
    persistReportSnapshot(reportPath, report);
  };

  let leaseClaimed = false;
  let leaseId = null;
  let server = null;
  let browser = null;
  let runDir = null;
  let ws = null;
  let childSpawnError = null;

  try {
    mkdirSync(outDir, { recursive: true });
    persistReportSnapshot(reportPath, report);

    const myPgid = execFileSync('python3', ['-c', 'import os; print(os.getpgid(os.getppid()))'], { encoding: 'utf8' }).trim();
    const headCommit = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const currentBranch = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim();
    const porcelain = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain'], { encoding: 'utf8' })
      .split('\n')
      .map(line => line.trim())
      .filter(line => line && line !== '?? node_modules');

    report.branch = currentBranch;
    report.headCommit = headCommit;
    report.dirty = porcelain.length > 0;
    report.dirtyEntries = porcelain;

    if (report.dirty) {
      throw new Error(`Refusing to record WebGPU witness against dirty worktree: ${JSON.stringify(porcelain)}`);
    }

    const checkoutDigests = {};
    for (const relPath of WITNESS_SERVED_FILES) {
      const committedBytes = execFileSync('git', ['-C', repoRoot, 'cat-file', '-p', `${headCommit}:${relPath}`], {
        maxBuffer: 64 * 1024 * 1024,
      });
      const workingBytes = readFileSync(path.join(repoRoot, relPath));
      const committedSha = sha256Hex(committedBytes);
      const workingSha = sha256Hex(workingBytes);
      if (committedSha !== workingSha) {
        throw new Error(`Working file ${relPath} (${workingSha}) differs from HEAD ${headCommit} (${committedSha})`);
      }
      checkoutDigests[relPath] = committedSha;
    }

    const claimJson = greenroom([
      'lease', 'claim',
      '--owner', 'speedy-fireman',
      '--agent-id', 'speedy-fireman',
      '--repo-root', repoRoot,
      '--pid', String(process.pid),
      '--process-group', myPgid,
      '--effective-route', `${currentBranch} @ ${headCommit.slice(0, 12)} headless CfT WebGPU standard + ?scene_worker=1 Workbench host r5 witness`,
      '--backend', 'webgpu',
      '--device', 'apple-gpu:metal',
      '--profile', 'worker-workbench-host-r5-witness-1280x800',
      '--interruptible',
      '--ttl-seconds', '300',
    ]);
    const claim = JSON.parse(claimJson);
    leaseClaimed = true;
    leaseId = claim.lease_id;
    report.greenroomLeaseId = leaseId;
    console.log('Claimed Greenroom lease:', leaseId, 'pgid:', myPgid);
    checkpoint('lease-claimed');

    runDir = mkdtempSync(path.join(os.tmpdir(), 'kaminos-worker-workbench-r5-witness-'));
    const dirs = {
      home: path.join(runDir, 'home'),
      volumeSettingsStore: path.join(runDir, 'stores', 'volume-settings'),
      volumeBasinSessionStore: path.join(runDir, 'stores', 'volume-basin-sessions'),
      volumeCockpitLayoutStore: path.join(runDir, 'stores', 'volume-cockpit-layouts'),
      scenes: path.join(runDir, 'scenes'),
      lermsPreview: path.join(runDir, 'lerms-preview'),
      generatedMeshes: path.join(runDir, 'generated-meshes'),
      browserProfile: path.join(runDir, 'browser-profile'),
    };
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });

    const seededPreset = JSON.parse(execFileSync('python3', ['-c', `
import json, pathlib, sys, urllib.parse
sys.path.insert(0, ${JSON.stringify(repoRoot)})
import serve
store = pathlib.Path(${JSON.stringify(dirs.volumeSettingsStore)})
schema = json.loads(serve.VOLUME_SETTINGS_PRESET_SCHEMA_PATH.read_text())
source = json.loads((serve.ROOT / "artifacts/default-basin/reactant-preview-source.json").read_text())
payload, _ = serve.normalize_volume_settings_preset_payload(source["preset"], schema, tolerate_foreign_controls=True)
payload["domControls"]["volume-world-smoke"]["value"] = "on"
parsed = urllib.parse.urlparse(payload["route"])
pairs = [(k, "on" if k == "volume_world_smoke" else v) for k, v in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)]
if not any(k == "volume_world_smoke" for k, _ in pairs):
    pairs.append(("volume_world_smoke", "on"))
payload["route"] = urllib.parse.urlunparse(parsed._replace(query=urllib.parse.urlencode(pairs)))
eff = serve.write_volume_settings_preset(store, "Full Reactant Source", payload, {}, schema)["effective"]
print(json.dumps(eff))
`], { encoding: 'utf8' }));
    report.seededPreset = seededPreset;

    const port = await freePort();
    const strippedKeys = Object.keys(process.env).filter(k => /^KAMINOS_/.test(k) || k === 'GPU_GREENROOM_DIR');
    const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !strippedKeys.includes(k)));
    server = spawn('python3', [
      '-u', 'serve.py', String(port),
      '--volume-settings-store', dirs.volumeSettingsStore,
      '--no-shared-basin-store',
      '--volume-basin-session-store', dirs.volumeBasinSessionStore,
      '--volume-cockpit-layout-store', dirs.volumeCockpitLayoutStore,
    ], {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...baseEnv,
        HOME: dirs.home,
        KAMINOS_BIND_HOST: '127.0.0.1',
        KAMINOS_SCENES_DIR: dirs.scenes,
        KAMINOS_LERMS_PREVIEW_ROOT: dirs.lermsPreview,
        KAMINOS_GENERATED_MESH_DIR: dirs.generatedMeshes,
      },
    });
    server.on('error', err => { childSpawnError = new Error(`serve.py spawn error: ${err.message}`); });

    const checkFatal = () => { if (childSpawnError) throw childSpawnError; };
    const baseUrl = `http://127.0.0.1:${port}`;
    const runtimeConfig = await waitFor('serve.py /api/runtime-config', async () => {
      const res = await fetch(`${baseUrl}/api/runtime-config`);
      return res.ok ? res.json() : null;
    }, 45000, 200, checkFatal);
    report.runtimeConfig = runtimeConfig;

    // WWH-11 & WWH-15: Assert explicit runtime cleanliness boolean + independent lsof cwd + served SHA-256 digests BEFORE opening Chrome!
    const observedServerCwd = readProcessCwd(server.pid);
    report.observedServerCwd = observedServerCwd;
    const servedDigests = {};
    for (const relPath of WITNESS_SERVED_FILES) {
      const res = await fetch(`${baseUrl}/${relPath}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Failed to fetch served ${relPath}: HTTP ${res.status}`);
      servedDigests[relPath] = sha256Hex(Buffer.from(await res.arrayBuffer()));
    }
    report.servedModuleDigests = servedDigests;
    report.servedBundleSha256 = servedDigests['src/scene-worker.entry.bundle.mjs'];
    report.runtimeIdentityVerification = verifyEffectiveRuntimeIdentity(shapeRuntimeIdentityInputs({
      expectedCommit: headCommit,
      expectedRepoRoot: repoRoot,
      reportDirty: report.dirty,
      dirtyEntries: report.dirtyEntries,
      runtimeConfig,
      observedServerCwd,
      servedDigests,
      checkoutDigests,
    }));
    checkpoint('runtime-identity-verified');

    browser = spawn(chromeBin, [
      '--headless=new',
      '--use-mock-keychain',
      '--password-store=basic',
      '--remote-debugging-port=0',
      `--user-data-dir=${dirs.browserProfile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--enable-unsafe-webgpu',
      '--window-size=1280,800',
      'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...baseEnv, HOME: dirs.home } });
    browser.on('error', err => { childSpawnError = new Error(`Chrome spawn error: ${err.message}`); });

    const devtoolsPort = await waitFor('DevToolsActivePort', () => {
      const p = path.join(dirs.browserProfile, 'DevToolsActivePort');
      return existsSync(p) && Number(readFileSync(p, 'utf8').split('\n')[0]);
    }, 45000, 200, checkFatal);
    const devtools = async route => (await fetch(`http://127.0.0.1:${devtoolsPort}${route}`)).json();
    const browserVersion = await waitFor('/json/version', () => devtools('/json/version'), 30000, 200, checkFatal);
    report.browserVersion = browserVersion.Browser;
    const target = await waitFor('page target', async () => (await devtools('/json/list')).find(t => t.type === 'page'), 30000, 200, checkFatal);

    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const pending = new Map();
    let msgId = 0;
    ws.onmessage = ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        report.pageExceptions.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        report.consoleErrors.push((msg.params.args || []).map(a => a.value ?? a.description ?? '').join(' '));
      }
    };
    const send = (method, params = {}, timeoutMs = 60000) => {
      checkFatal();
      const id = ++msgId;
      ws.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timeout`)); }, timeoutMs);
        pending.set(id, { resolve: v => { clearTimeout(t); resolve(v); }, reject: e => { clearTimeout(t); reject(e); } });
      });
    };
    const evaluate = async (expression, timeoutMs = 60000) => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
      return res.result.value;
    };
    const capturePng = async filename => {
      await evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      const fullPath = path.join(outDir, filename);
      writeFileSync(fullPath, Buffer.from(data, 'base64'));
      return { filename, fullPath };
    };

    await Promise.all([send('Runtime.enable'), send('Page.enable'), send('Log.enable')]);

    // PART A: Standard viewport (/index.html?workspace=workbench)
    report.failurePhase = 'standard-viewport';
    await send('Page.navigate', { url: `${baseUrl}/index.html?workspace=workbench` });
    await waitFor('Standard page kaminosWorkbenchExperiments mounted', () => evaluate(`
      Boolean(window.kaminosWorkbenchExperiments && window.kaminosSceneAuthoring && !document.getElementById('kaminos-startup-veil')?.offsetParent)
    `), 60000, 300, checkFatal);

    const rawPageAdapter = await evaluate(`(async () => {
      const adapter = await navigator.gpu?.requestAdapter?.();
      const info = adapter?.info ?? null;
      return info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description } : { available: Boolean(adapter) };
    })()`);
    report.pageContextGpuAdapterProbe = qualifyPageAdapterProbe(rawPageAdapter);

    await evaluate(`(() => {
      document.getElementById('scene-add-menu-trigger')?.click();
      document.querySelector('#scene-add-menu-popup [data-scene-add="flame-emitter"]')?.click();
    })()`);
    await waitFor('Standard Add Flame dialog opened', () => evaluate(`
      Boolean(document.getElementById('scene-first-flame-dialog'))
    `), 30000, 200, checkFatal);

    await evaluate(`(async () => {
      const dlg = document.getElementById('scene-first-flame-dialog');
      const sel = dlg.querySelector('select');
      const choice = [...sel.options].find(o => o.value && !o.disabled);
      if (!choice) throw new Error('No selectable basin in standard Add Flame dialog');
      sel.value = choice.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      if (typeof sel.onchange === 'function') sel.onchange();
      dlg.querySelector('[type="button"]').click();
      const deadline = performance.now() + 45000;
      while (document.getElementById('scene-first-flame-dialog')) {
        const errText = dlg.querySelector('[role="status"]')?.textContent?.trim();
        if (errText && !/starting/i.test(errText)) throw new Error('Standard Add Flame dialog error: ' + errText);
        if (performance.now() > deadline) throw new Error('Standard Add Flame dialog did not close (status=' + (errText || 'empty') + ')');
        await new Promise(r => setTimeout(r, 150));
      }
    })()`);
    await delay(1200);

    const standardFlameInitial = await evaluate(`(async () => {
      const sel = document.querySelector('select[aria-label="Workbench experiment"]');
      sel.value = 'flame';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const deadline = performance.now() + 20000;
      while (window.kaminosWorkbenchExperiments.state().id !== 'flame') {
        if (performance.now() > deadline) throw new Error('Standard flame experiment did not open');
        await new Promise(r => setTimeout(r, 100));
      }
      return {
        state: window.kaminosWorkbenchExperiments.state(),
        read: await window.kaminosWorkbenchExperiments.read(),
        experimentCount: window.kaminosWorkbenchExperiments.list().length,
      };
    })()`);
    const shot01 = await capturePng('01-standard-workbench-flame-live.png');

    const standardPaused = await evaluate(`(async () => {
      await window.kaminosWorkbenchExperiments.invoke('setPaused', true);
      return await window.kaminosWorkbenchExperiments.read();
    })()`);
    const shot02 = await capturePng('02-standard-workbench-flame-paused.png');
    await evaluate(`window.kaminosWorkbenchExperiments.invoke('setPaused', false)`);

    // WWH-11 & WWH-15: Require an explicit numeric baseline status line (no zero fallback!) and verify numeric progress across two consecutive stage observations!
    const standardMaterialStage0 = await evaluate(`(async () => {
      const sel = document.querySelector('select[aria-label="Workbench experiment"]');
      sel.value = 'material-hierarchy';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const deadline = performance.now() + 20000;
      while (window.kaminosWorkbenchExperiments.state().id !== 'material-hierarchy') {
        if (performance.now() > deadline) throw new Error('Standard material-hierarchy experiment did not open');
        await new Promise(r => setTimeout(r, 100));
      }
      const root = document.querySelector('.owner-experiment-content');
      return {
        statuses: [...root.querySelectorAll('[role="status"]')].map(el => el.textContent),
      };
    })()`);
    const baselineStdParsed = requireParsedCoverageStatusLine(standardMaterialStage0.statuses, 'standard material-hierarchy stage 0');

    const standardMaterialStage1 = await evaluate(`(async () => {
      const root = document.querySelector('.owner-experiment-content');
      const enableCb = root.querySelector('input[data-toggle="setEnabled"]');
      const overlayCb = root.querySelector('input[data-toggle="setOverlay"]');
      enableCb.checked = true;
      enableCb.dispatchEvent(new Event('change', { bubbles: true }));
      const budgetIn = root.querySelector('input[data-setting="budget"]');
      budgetIn.value = '2.2';
      budgetIn.dispatchEvent(new Event('input', { bubbles: true }));
      const modeSel = root.querySelector('select[data-coverage="mode"]');
      modeSel.value = 'sources';
      modeSel.dispatchEvent(new Event('change', { bubbles: true }));
      await window.kaminosWorkbenchExperiments.invoke('setCoverage', { mode: 'sources', margin: 0.25, interval: 0.05 });
      const marginIn = root.querySelector('input[data-coverage="margin"]');
      const waitObs = performance.now() + 15000;
      while (true) {
        const r = await window.kaminosWorkbenchExperiments.read();
        const st = [...root.querySelectorAll('[role="status"]')].map(el => el.textContent);
        const match = st.map(t => t.match(/(\\d+)\\s+moves?\\s*\\/\\s*(\\d+)\\s+checks?/i)).find(Boolean);
        const checks = match ? Number(match[2]) : null;
        if (
          r.enabled === true &&
          Number.isFinite(r.requested?.budget) &&
          Math.abs(r.requested.budget - 2.2) <= 1e-6 &&
          Number.isFinite(r.effective?.allocatedBricks) &&
          r.effective.allocatedBricks > 0 &&
          Number.isFinite(r.effective?.leafBricks) &&
          r.effective.leafBricks > 0 &&
          modeSel.value === 'sources' &&
          Math.abs(Number(marginIn.value) - 0.25) <= 1e-6 &&
          Number.isInteger(checks) &&
          checks > ${baselineStdParsed.checks}
        ) {
          break;
        }
        if (performance.now() > waitObs) {
          throw new Error('Standard material-hierarchy stage 1 did not settle: read=' + JSON.stringify(r) + ' statuses=' + JSON.stringify(st));
        }
        await new Promise(res => setTimeout(res, 100));
      }
      const statuses = [...root.querySelectorAll('[role="status"]')].map(el => el.textContent);
      const read = await window.kaminosWorkbenchExperiments.read();
      return {
        overlayDisabled: overlayCb.disabled,
        effectiveMode: modeSel.value,
        effectiveMargin: Number(marginIn.value),
        read: {
          enabled: read.enabled,
          requested: read.requested,
          status: read.status,
          allocatedBricks: read.effective.allocatedBricks,
          leafBricks: read.effective.leafBricks,
        },
        statuses,
      };
    })()`);
    const stage1StdParsed = requireParsedCoverageStatusLine(standardMaterialStage1.statuses, 'standard material-hierarchy stage 1');
    const stdProgress1 = verifyCoverageProgress({
      baselineChecks: baselineStdParsed.checks,
      baselineMoves: baselineStdParsed.moves,
      currentChecks: stage1StdParsed.checks,
      currentMoves: stage1StdParsed.moves,
      effectiveMode: standardMaterialStage1.effectiveMode,
      expectedMode: 'sources',
      effectiveMargin: standardMaterialStage1.effectiveMargin,
      expectedMargin: 0.25,
      mentionsFireDemand: stage1StdParsed.mentionsFireDemand,
    });

    const standardMaterialStage2 = await evaluate(`(async () => {
      const root = document.querySelector('.owner-experiment-content');
      const modeSel = root.querySelector('select[data-coverage="mode"]');
      const marginIn = root.querySelector('input[data-coverage="margin"]');
      const waitNext = performance.now() + 10000;
      while (true) {
        const st = [...root.querySelectorAll('[role="status"]')].map(el => el.textContent);
        const match = st.map(t => t.match(/(\\d+)\\s+moves?\\s*\\/\\s*(\\d+)\\s+checks?/i)).find(Boolean);
        if (match && Number(match[2]) > ${stage1StdParsed.checks}) {
          return {
            effectiveMode: modeSel.value,
            effectiveMargin: Number(marginIn.value),
            statuses: st,
          };
        }
        if (performance.now() > waitNext) {
          throw new Error('Standard material-hierarchy stage 2 check counter did not advance beyond ' + ${stage1StdParsed.checks} + ': ' + JSON.stringify(st));
        }
        await new Promise(res => setTimeout(res, 80));
      }
    })()`);
    const stage2StdParsed = requireParsedCoverageStatusLine(standardMaterialStage2.statuses, 'standard material-hierarchy stage 2');
    const stdProgress2 = verifyCoverageProgress({
      baselineChecks: stage1StdParsed.checks,
      baselineMoves: stage1StdParsed.moves,
      currentChecks: stage2StdParsed.checks,
      currentMoves: stage2StdParsed.moves,
      effectiveMode: standardMaterialStage2.effectiveMode,
      expectedMode: 'sources',
      effectiveMargin: standardMaterialStage2.effectiveMargin,
      expectedMargin: 0.25,
      mentionsFireDemand: stage2StdParsed.mentionsFireDemand,
    });

    const shot08 = await capturePng('08-standard-material-hierarchy.png');
    report.standardViewport = {
      flameInitial: standardFlameInitial,
      flamePaused: standardPaused,
      materialHierarchy: {
        ...standardMaterialStage1,
        baselineStage0: baselineStdParsed,
        stage1Parsed: stage1StdParsed,
        stage2Parsed: stage2StdParsed,
        progressReceipts: [stdProgress1, stdProgress2],
      },
      screenshots: [shot01.fullPath, shot02.fullPath, shot08.fullPath],
    };
    checkpoint('standard-viewport-complete');

    // PART B: Worker viewport (/index.html?scene_worker=1#workspace=workbench)
    report.failurePhase = 'worker-viewport';
    await send('Page.navigate', { url: `${baseUrl}/index.html?scene_worker=1#workspace=workbench` });
    await waitFor('Worker page kaminosSceneWorker + kaminosWorkbenchExperiments settled', () => evaluate(`
      Boolean(
        document.body.classList.contains('scene-worker-page') &&
        window.kaminosSceneWorker &&
        window.kaminosWorkbenchExperiments &&
        window.kaminosWorkbenchExperiments.list().length > 0 &&
        !document.getElementById('kaminos-startup-veil')?.offsetParent
      )
    `), 60000, 300, checkFatal);

    const workerCatalogue = await evaluate(`(() => {
      const list = window.kaminosWorkbenchExperiments.list();
      const sel = document.querySelector('select[aria-label="Workbench experiment"]');
      const options = [...sel.options].map(o => ({ value: o.value, text: o.textContent, disabled: o.disabled }));
      return {
        workerAvailableIds: list.filter(d => !d.unavailable && !d.error).map(d => d.id),
        pageOnlyCount: list.filter(d => Boolean(d.unavailable)).length,
        totalCount: list.length,
        noRawHostGlobal: typeof window.kaminosWorkbenchHost === 'undefined',
        materialHierarchySelectable: options.some(o => o.value === 'material-hierarchy' && !o.disabled),
      };
    })()`);
    if (!workerCatalogue.workerAvailableIds.includes('material-hierarchy')) {
      throw new Error(`Expected material-hierarchy in workerAvailableIds: ${JSON.stringify(workerCatalogue)}`);
    }

    await evaluate(`(() => {
      document.getElementById('scene-add-menu-trigger')?.click();
      document.querySelector('#scene-add-menu-popup [data-scene-add="flame-emitter"]')?.click();
    })()`);
    await waitFor('Worker Add Flame dialog opened', () => evaluate(`
      Boolean(document.getElementById('scene-first-flame-dialog'))
    `), 30000, 200, checkFatal);

    await evaluate(`(async () => {
      const dlg = document.getElementById('scene-first-flame-dialog');
      const sel = dlg.querySelector('select');
      const choice = [...sel.options].find(o => o.value && !o.disabled);
      if (!choice) throw new Error('No selectable basin in worker Add Flame dialog');
      sel.value = choice.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      if (typeof sel.onchange === 'function') sel.onchange();
      dlg.querySelector('[type="button"]').click();
      const deadline = performance.now() + 45000;
      while (document.getElementById('scene-first-flame-dialog')) {
        const errText = dlg.querySelector('[role="status"]')?.textContent?.trim();
        if (errText && !/starting/i.test(errText)) throw new Error('Worker Add Flame dialog error: ' + errText);
        if (performance.now() > deadline) throw new Error('Worker Add Flame dialog did not close (status=' + (errText || 'empty') + ')');
        await new Promise(r => setTimeout(r, 150));
      }
    })()`);

    await waitFor('Worker fire simulation active', () => evaluate(`
      window.kaminosSceneWorker.read()?.ui?.firePlayback?.active === true
    `), 30000, 200, checkFatal);
    await delay(1400);

    const workerFlameOpen = await evaluate(`(async () => {
      const sel = document.querySelector('select[aria-label="Workbench experiment"]');
      sel.value = 'flame';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const deadline = performance.now() + 20000;
      while (window.kaminosWorkbenchExperiments.state().id !== 'flame') {
        if (performance.now() > deadline) throw new Error('Worker flame experiment did not open');
        await new Promise(r => setTimeout(r, 100));
      }
      const root = document.querySelector('.owner-experiment-content');
      return {
        href: location.href,
        state: window.kaminosWorkbenchExperiments.state(),
        read: await window.kaminosWorkbenchExperiments.read(),
        statusText: root.querySelector('[role="status"]')?.textContent ?? null,
        buttons: [...root.querySelectorAll('button')].map(b => b.textContent),
        checkboxes: [...root.querySelectorAll('input[type="checkbox"]')].map(c => ({
          label: c.getAttribute('aria-label'),
          checked: c.checked,
          disabled: c.disabled,
        })),
      };
    })()`);
    const shot03 = await capturePng('03-worker-workbench-flame-live.png');

    const workerSelections = await evaluate(`(async () => {
      const root = document.querySelector('.owner-experiment-content');
      const btns = [...root.querySelectorAll('button')];
      btns.find(b => b.textContent === 'Simulation box').click();
      const d1 = performance.now() + 8000;
      while (!window.kaminosSceneWorker.read()?.ui?.selection?.ids?.includes('flame-field')) {
        if (performance.now() > d1) throw new Error('Simulation box selection did not reach flame-field');
        await new Promise(r => setTimeout(r, 80));
      }
      const afterDomain = structuredClone(window.kaminosSceneWorker.read().ui.selection);

      btns.find(b => b.textContent === 'Emitter').click();
      const d2 = performance.now() + 8000;
      while (!window.kaminosSceneWorker.read()?.ui?.selection?.ids?.includes('flame-emitter')) {
        if (performance.now() > d2) throw new Error('Emitter selection did not reach flame-emitter');
        await new Promise(r => setTimeout(r, 80));
      }
      const afterEmitter = structuredClone(window.kaminosSceneWorker.read().ui.selection);
      return { afterDomain, afterEmitter };
    })()`);

    const workerVisibilityHidden = await evaluate(`(async () => {
      const cb = document.querySelector('.owner-experiment-content input[aria-label="Flame layer visible"]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 100));
      return {
        volumeCanvasOpacity: document.getElementById('kaminos-volume-canvas')?.style?.opacity ?? null,
        read: await window.kaminosWorkbenchExperiments.read(),
      };
    })()`);
    if (workerVisibilityHidden.volumeCanvasOpacity !== '0') {
      throw new Error('Expected hidden fire layer opacity 0');
    }
    const shot04 = await capturePng('04-worker-workbench-fire-hidden.png');

    const workerCloseReopenVisibility = await evaluate(`(async () => {
      await window.kaminosWorkbenchExperiments.close();
      const opacityAfterClose = document.getElementById('kaminos-volume-canvas')?.style?.opacity ?? null;
      await window.kaminosWorkbenchExperiments.open('flame');
      const opacityAfterReopen = document.getElementById('kaminos-volume-canvas')?.style?.opacity ?? null;
      const reopenedRead = await window.kaminosWorkbenchExperiments.read();
      const cbChecked = document.querySelector('.owner-experiment-content input[aria-label="Flame layer visible"]')?.checked ?? null;
      if (opacityAfterClose !== '1' || opacityAfterReopen !== '1' || reopenedRead.visible !== true || cbChecked !== true) {
        throw new Error('WWH-06 close/reopen visibility mismatch: ' + JSON.stringify({ opacityAfterClose, opacityAfterReopen, visible: reopenedRead.visible, cbChecked }));
      }
      return { opacityAfterClose, opacityAfterReopen, visible: reopenedRead.visible, cbChecked };
    })()`);
    const shot05 = await capturePng('05-worker-workbench-fire-restored.png');

    const workerSourceUndoRoundtrip = await evaluate(`(async () => {
      const cb = document.querySelector('.owner-experiment-content input[aria-label="Flame source enabled"]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      const d1 = performance.now() + 10000;
      while (window.kaminosSceneWorker.read()?.ui?.fireEmitter?.emissionEnabled !== false) {
        if (performance.now() > d1) throw new Error('Worker emissionEnabled did not turn false');
        await new Promise(r => setTimeout(r, 80));
      }
      const disabledChecked = cb.checked;
      await window.kaminosSceneWorker.editor.edits.undo();
      const d2 = performance.now() + 10000;
      while (window.kaminosSceneWorker.read()?.ui?.fireEmitter?.emissionEnabled !== true || cb.checked !== true) {
        if (performance.now() > d2) {
          throw new Error('WWH-06 source checkbox did not update after Undo: ui=' + JSON.stringify(window.kaminosSceneWorker.read()?.ui?.fireEmitter?.emissionEnabled) + ' cb=' + cb.checked);
        }
        await new Promise(r => setTimeout(r, 80));
      }
      return { disabledChecked, afterUndoChecked: cb.checked, afterUndoEmission: window.kaminosSceneWorker.read().ui.fireEmitter.emissionEnabled };
    })()`);

    const workerPauseToggle = await evaluate(`(async () => {
      const cb = document.querySelector('.owner-experiment-content input[aria-label="Pause flame"]');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      const d1 = performance.now() + 10000;
      while (window.kaminosSceneWorker.read()?.ui?.firePlayback?.paused !== true) {
        if (performance.now() > d1) throw new Error('Worker flame did not pause');
        await new Promise(r => setTimeout(r, 80));
      }
      return await window.kaminosWorkbenchExperiments.read();
    })()`);
    const shot06 = await capturePng('06-worker-workbench-flame-paused.png');

    await evaluate(`(async () => {
      const cb = document.querySelector('.owner-experiment-content input[aria-label="Pause flame"]');
      cb.checked = false;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      const d1 = performance.now() + 10000;
      while (window.kaminosSceneWorker.read()?.ui?.firePlayback?.paused !== false) {
        if (performance.now() > d1) throw new Error('Worker flame did not unpause');
        await new Promise(r => setTimeout(r, 80));
      }
    })()`);
    checkpoint('worker-flame-controls-verified');

    // WWH-15: Require non-null pre-open integer checks/moves baseline BEFORE opening material-hierarchy!
    const rawPreOpenCoverage = await evaluate(`window.kaminosSceneWorker.read()?.ui?.fireCoverage ?? null`);
    const preOpenBaseline = requireWorkerCoverageBaseline(rawPreOpenCoverage, 'worker pre-open');

    const workerMaterialHierarchy = await evaluate(`(async () => {
      const preOpenChecks = ${preOpenBaseline.checks};
      const preOpenMoves = ${preOpenBaseline.moves};
      const sel = document.querySelector('select[aria-label="Workbench experiment"]');
      sel.value = 'material-hierarchy';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const deadline = performance.now() + 20000;
      while (window.kaminosWorkbenchExperiments.state().id !== 'material-hierarchy') {
        if (performance.now() > deadline) throw new Error('Worker material-hierarchy experiment did not open');
        await new Promise(r => setTimeout(r, 100));
      }
      const root = document.querySelector('.owner-experiment-content');
      const enableCb = root.querySelector('input[data-toggle="setEnabled"]');
      const overlayCb = root.querySelector('input[data-toggle="setOverlay"]');
      if (!overlayCb.disabled) throw new Error('Expected Show refinement overlay checkbox to be disabled in worker mode');
      enableCb.checked = true;
      enableCb.dispatchEvent(new Event('change', { bubbles: true }));
      const budgetIn = root.querySelector('input[data-setting="budget"]');
      budgetIn.value = '2.2';
      budgetIn.dispatchEvent(new Event('input', { bubbles: true }));
      await window.kaminosWorkbenchExperiments.invoke('setCoverage', { mode: 'sources', margin: 0.25, interval: 0.05 });

      const dObs = performance.now() + 15000;
      while (true) {
        const r = await window.kaminosWorkbenchExperiments.read();
        const ui = window.kaminosSceneWorker.read()?.ui;
        const cov = ui?.fireCoverage;
        if (
          r.enabled === true &&
          Number.isFinite(r.requested?.budget) &&
          Math.abs(r.requested.budget - 2.2) <= 1e-6 &&
          r.effective?.allocationBackend === 'gpu-resident' &&
          Number.isFinite(r.effective?.allocatedBricks) &&
          r.effective.allocatedBricks > 0 &&
          Number.isFinite(r.effective?.leafBricks) &&
          r.effective.leafBricks > 0 &&
          r.effective?.observation?.header === true &&
          cov?.options?.mode === 'sources' &&
          Math.abs(cov?.options?.margin - 0.25) <= 1e-6 &&
          cov?.demandStatus === 'source-only' &&
          Number.isInteger(cov?.checks) &&
          cov.checks > preOpenChecks
        ) {
          break;
        }
        if (performance.now() > dObs) {
          throw new Error('WWH-08/WWH-11 worker observed brick counts did not settle: read=' + JSON.stringify(r) + ' cov=' + JSON.stringify(cov));
        }
        await new Promise(res => setTimeout(res, 100));
      }

      await window.kaminosSceneWorker.editor.select(['flame-emitter']);
      const baselineCov = structuredClone(window.kaminosSceneWorker.read().ui.fireCoverage);
      const posXInput = document.querySelector('[data-transform-field="position.x"]');
      posXInput.value = '-1.6';
      posXInput.dispatchEvent(new Event('change', { bubbles: true }));

      const dMove = performance.now() + 12000;
      while (true) {
        const ui = window.kaminosSceneWorker.read()?.ui;
        const cov = ui?.fireCoverage;
        const fieldPos = ui?.fields?.find(f => f.id === 'flame-field')?.transform?.position;
        const domTrans = ui?.fireEmitter?.domainTranslation;
        if (
          cov &&
          cov.checks > baselineCov.checks &&
          cov.moves > baselineCov.moves &&
          cov.demandStatus === 'source-only' &&
          Array.isArray(domTrans) &&
          domTrans[0] < -0.5 &&
          Array.isArray(fieldPos) &&
          Math.abs(fieldPos[0] - domTrans[0]) <= 1e-6
        ) {
          break;
        }
        if (performance.now() > dMove) {
          throw new Error('WWH-11/WWH-02 fresh displacement move did not settle: baseline=' + JSON.stringify(baselineCov) + ' cov=' + JSON.stringify(cov));
        }
        await new Promise(res => setTimeout(res, 100));
      }

      const postDisplacementCoverage = structuredClone(window.kaminosSceneWorker.read().ui.fireCoverage);
      const postDisplacementDomainTranslation = structuredClone(window.kaminosSceneWorker.read().ui.fireEmitter.domainTranslation);
      const postDisplacementFieldTransform = structuredClone(window.kaminosSceneWorker.read().ui.fields.find(f => f.id === 'flame-field')?.transform ?? null);
      const preReplaceRead = await window.kaminosWorkbenchExperiments.read();
      const preReplaceGeneration = window.kaminosSceneWorker.read().ui.sceneGeneration;

      const capReply = await window.kaminosSceneWorker.page.request('scene.captureDocument', {
        camera: window.kaminosSceneWorker.read().ui.camera ?? { position: [0, 1, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
      }).completion;
      const capturedDoc = capReply.output.document;
      await window.kaminosSceneWorker.editor.load(
        new Blob([JSON.stringify(capturedDoc)], { type: 'application/json' }),
        { sceneFile: 'adaptive-replacement-witness.kaminos.json' },
      );

      // WWH-08 & WWH-15: Require gpu-resident allocationBackend AND effective sources/0.25/source-only coverage route across replacement!
      const dReplace = performance.now() + 20000;
      let postReplaceStep1 = null;
      while (true) {
        const ui = window.kaminosSceneWorker.read()?.ui;
        const cov = ui?.fireCoverage;
        const r = await window.kaminosWorkbenchExperiments.read();
        if (
          ui?.sceneGeneration > preReplaceGeneration &&
          r.enabled === true &&
          r.effective?.allocationBackend === 'gpu-resident' &&
          Number.isFinite(r.effective?.allocatedBricks) &&
          r.effective.allocatedBricks > 0 &&
          Number.isFinite(r.effective?.leafBricks) &&
          r.effective.leafBricks > 0 &&
          r.effective?.observation?.header === true &&
          Number.isInteger(r.effective?.observation?.steps) &&
          r.effective.observation.steps >= 1 &&
          cov?.options?.mode === 'sources' &&
          Number.isFinite(cov?.options?.margin) &&
          Math.abs(cov.options.margin - 0.25) <= 1e-6 &&
          cov?.demandStatus === 'source-only'
        ) {
          if (postReplaceStep1 === null) {
            postReplaceStep1 = r.effective.observation.steps;
          } else if (r.effective.observation.steps > postReplaceStep1) {
            break;
          }
        }
        if (performance.now() > dReplace) {
          throw new Error('WWH-08/WWH-15 replacement resident owner observation continuity did not settle: gen=' + ui?.sceneGeneration + ' read=' + JSON.stringify(r) + ' cov=' + JSON.stringify(cov));
        }
        await new Promise(res => setTimeout(res, 100));
      }

      const statuses = [...root.querySelectorAll('[role="status"]')].map(el => el.textContent);
      const read = await window.kaminosWorkbenchExperiments.read();
      const ui = window.kaminosSceneWorker.read().ui;
      return {
        href: location.href,
        overlayDisabled: overlayCb.disabled,
        preOpenCoverage: { checks: preOpenChecks, moves: preOpenMoves },
        baselineCoverage: { checks: baselineCov.checks, moves: baselineCov.moves },
        postDisplacementCoverage,
        postDisplacementDomainTranslation,
        postDisplacementFieldTransform,
        preReplaceGeneration,
        postReplaceGeneration: ui.sceneGeneration,
        preReplaceObservationSteps: preReplaceRead.effective?.observation?.steps ?? null,
        read: {
          enabled: read.enabled,
          requested: read.requested,
          status: read.status,
          allocationBackend: read.effective.allocationBackend,
          allocatedBricks: read.effective.allocatedBricks,
          leafBricks: read.effective.leafBricks,
          observation: read.effective.observation,
        },
        postReplaceFireCoverage: structuredClone(ui.fireCoverage),
        domainTranslation: structuredClone(ui.fireEmitter.domainTranslation),
        mirroredFieldTransform: structuredClone(ui.fields.find(f => f.id === 'flame-field')?.transform ?? null),
        statuses,
      };
    })()`, 90000);

    verifyCoverageProgress({
      baselineChecks: workerMaterialHierarchy.preOpenCoverage.checks,
      baselineMoves: workerMaterialHierarchy.preOpenCoverage.moves,
      currentChecks: workerMaterialHierarchy.baselineCoverage.checks,
      currentMoves: workerMaterialHierarchy.baselineCoverage.moves,
      effectiveMode: workerMaterialHierarchy.postDisplacementCoverage.options.mode,
      expectedMode: 'sources',
      effectiveMargin: workerMaterialHierarchy.postDisplacementCoverage.options.margin,
      expectedMargin: 0.25,
      demandStatus: workerMaterialHierarchy.postDisplacementCoverage.demandStatus,
    });

    verifyCoverageProgress({
      baselineChecks: workerMaterialHierarchy.baselineCoverage.checks,
      baselineMoves: workerMaterialHierarchy.baselineCoverage.moves,
      currentChecks: workerMaterialHierarchy.postDisplacementCoverage.checks,
      currentMoves: workerMaterialHierarchy.postDisplacementCoverage.moves,
      requireMove: true,
      effectiveMode: workerMaterialHierarchy.postDisplacementCoverage.options.mode,
      expectedMode: 'sources',
      effectiveMargin: workerMaterialHierarchy.postDisplacementCoverage.options.margin,
      expectedMargin: 0.25,
      demandStatus: workerMaterialHierarchy.postDisplacementCoverage.demandStatus,
    });

    report.workerGpuEvidence = verifyPostReplacementResidentReadback({
      preReplaceGeneration: workerMaterialHierarchy.preReplaceGeneration,
      postReplaceGeneration: workerMaterialHierarchy.postReplaceGeneration,
      read: workerMaterialHierarchy.read,
      fireCoverage: workerMaterialHierarchy.postReplaceFireCoverage,
      expectedMode: 'sources',
      expectedMargin: 0.25,
    });
    const shot09 = await capturePng('09-worker-material-hierarchy.png');
    checkpoint('worker-material-hierarchy-and-replacement-verified');

    const workerParticlesOpen = await evaluate(`(async () => {
      const read = await window.kaminosWorkbenchExperiments.open('optical-particles');
      const dRelease = performance.now() + 15000;
      let releaseAnchor = null;
      while (true) {
        const ui = window.kaminosSceneWorker.read()?.ui;
        const eff = ui?.fireEmitter?.adaptiveMaterialState?.effective;
        const obs = eff?.observation;
        const fireObs = ui?.fireAdaptiveMaterialObservation;
        if (fireObs?.header === false && obs?.header === false && Number.isInteger(eff?.steps) && Number.isInteger(obs?.steps)) {
          if (!releaseAnchor) {
            releaseAnchor = { simSteps: eff.steps, observedSteps: obs.steps };
          } else if (eff.steps >= releaseAnchor.simSteps + 4) {
            if (obs.steps !== releaseAnchor.observedSteps) {
              throw new Error('Expected observedSteps to stay frozen after readback release, observed ' + releaseAnchor.observedSteps + ' -> ' + obs.steps);
            }
            return {
              state: window.kaminosWorkbenchExperiments.state(),
              href: location.href,
              hasRead: Boolean(read),
              readbackRelease: {
                fireAdaptiveMaterialObservation: fireObs,
                residentObservationHeader: obs.header,
                frozenObservedSteps: obs.steps,
                simStepsAtRelease: releaseAnchor.simSteps,
                simStepsAfterAdvance: eff.steps,
                ageSteps: obs.ageSteps,
              },
            };
          }
        }
        if (performance.now() > dRelease) {
          throw new Error('WWH-11 worker GPU readback release did not settle: uiObs=' + JSON.stringify(ui?.fireAdaptiveMaterialObservation) + ' effObs=' + JSON.stringify(ui?.fireEmitter?.adaptiveMaterialState?.effective?.observation));
        }
        await new Promise(r => setTimeout(r, 100));
      }
    })()`);
    const shot07 = await capturePng('07-worker-workbench-optical-particles.png');

    const afterClose = await evaluate(`(async () => {
      await window.kaminosWorkbenchExperiments.close();
      return {
        state: window.kaminosWorkbenchExperiments.state(),
        href: location.href,
        contentChildCount: document.querySelector('.owner-experiment-content')?.childElementCount ?? -1,
        observationHeader: window.kaminosSceneWorker.read()?.ui?.fireAdaptiveMaterialObservation?.header ?? null,
      };
    })()`);

    report.workerViewport = {
      catalogue: workerCatalogue,
      flameOpen: workerFlameOpen,
      selections: workerSelections,
      visibilityHidden: workerVisibilityHidden,
      closeReopenVisibility: workerCloseReopenVisibility,
      sourceUndoRoundtrip: workerSourceUndoRoundtrip,
      pauseToggle: workerPauseToggle,
      materialHierarchy: workerMaterialHierarchy,
      particlesOpen: workerParticlesOpen,
      afterClose,
      screenshots: [shot03.fullPath, shot04.fullPath, shot05.fullPath, shot06.fullPath, shot09.fullPath, shot07.fullPath],
    };
    checkpoint('worker-viewport-complete');

    if (report.consoleErrors.length > 0 || report.pageExceptions.length > 0) {
      throw new Error(`Browser errors detected: consoleErrors=${JSON.stringify(report.consoleErrors)} pageExceptions=${JSON.stringify(report.pageExceptions)}`);
    }

    report.assertionsPassed = true;
    report.failurePhase = null;
  } catch (err) {
    report.assertionsPassed = false;
    report.error = String(err?.stack || err);
    process.exitCode = 1;
  } finally {
    const { cleanupHealthy } = await finalizeWitnessCleanup({
      report,
      ws,
      browser,
      server,
      stopChildFn: stopChild,
      leaseClaimed,
      leaseId,
      releaseLeaseFn: async (id, reason) => {
        greenroom([
          'lease', 'release',
          '--released-by', 'speedy-fireman',
          '--reason', reason,
          id,
        ]);
        console.log('Released Greenroom lease:', id);
      },
      releaseReason: 'Slice 2 r5 worker Workbench host headless Chrome WebGPU witness completed and browser/server processes settled',
      runDir,
      rmRunDirFn: async dir => rmSync(dir, { recursive: true, force: true }),
    });
    if (!cleanupHealthy) {
      process.exitCode = 1;
    }
    persistReportSnapshot(reportPath, report);
    console.log('Wrote Slice 2 r5 WebGPU witness report:', reportPath, 'ok:', report.ok);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runWorkerWorkbenchWitness(parseCliArgs(process.argv.slice(2)));
}

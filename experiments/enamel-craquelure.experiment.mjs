// Thermal Enamel Craquelure · GPU 2D thin-film fracture into the 4-bounce surface teacher
// and live neural enamel shaders inside the Kaminos Material Viewer / Paint bench.
import { Raycaster, Vector2 } from '../lib/three.webgpu.js';
import { surfaceTeacherExperiment } from './surface-teacher-experiment.mjs';
import { invalidateNavigationGeometry } from '../scene-navigation.mjs';
import { form } from './coating-peel/form-spray.mjs';
import { recipe, width, length, scoreSegment } from './coating-peel/spray-cure.mjs';
import { stripLights } from './coating-peel/spray-display.mjs';
import { registered, originalView, detailView } from './coating-peel/strip-return.mjs';
import { createThermalCrazeSolver, CRAZE_PROTOCOLS } from './coating-peel/thermal-craze-solver.mjs';
import { crackReliefProfile } from './coating-peel/cracked-coupon.mjs';
import { craquelurePanel, CRAQUELURE_RESPONSES, CRAQUELURE_TOOLS } from './coating-peel/craquelure-panel.mjs';
import { craquelureLive } from './coating-peel/craquelure-live.mjs';

const id = 'enamel-craquelure';
const title = 'Paint · thermal enamel craquelure';

const VIEWS = {
  overview: { position: [-0.88, 1.48, 1.24], target: [-0.14, 0.02, 0.0], up: [0, 1, 0], fov: 38 },
  closeup: { position: [-0.52, 0.64, 0.56], target: [-0.28, 0.02, 0.02], up: [0, 1, 0], fov: 34 },
  lip: detailView(),
  top: { position: [-0.12, 1.98, 0.08], target: [-0.12, 0.0, 0.0], up: [0, 1, 0], fov: 40 },
  original: originalView,
};

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

async function loadJson(name) {
  const response = await fetch(new URL('./coating-peel/' + name, import.meta.url));
  if (!response.ok) throw Error('Missing Paint data · ' + name + ' (' + response.status + ')');
  return response.json();
}

function buildSurface(specimens, cureHistory, strokes) {
  const src = cureHistory === 'short' ? specimens[0] : specimens[1];
  const surface = {
    film: new Float64Array(src.film),
    cut: new Float64Array(src.film.length),
    ...(src.primer ? { primer: new Float64Array(src.primer) } : {}),
  };
  for (const stroke of strokes) {
    stroke.points.forEach((p, i) => scoreSegment(surface, stroke.points[Math.max(0, i - 1)], p, stroke.depth));
  }
  return surface;
}

export default {
  id,
  title,
  async create({ host, inputs = {}, record, updateInputs = () => {} }) {
    const [fit, { blue }, pair, pass] = await Promise.all([
      loadJson('held-spray-fit.json'),
      loadJson('spray-study-fits.json'),
      loadJson('paint-networks.json'),
      form(34, 'cure'),
    ]);
    if (!await registered(fit) || blue.colors.join() !== 'bcc5c9,d7ad71,173a81' || pair.seed !== 34) {
      throw Error('Blue enamel specimen and neural fits are out of sync');
    }

    const panel = craquelurePanel(inputs);
    const display = craquelureLive(panel, pair, blue);

    let tracedKey = null;
    let scene = null;
    const exposureKey = view => JSON.stringify([display.revision, panel.state.azimuth, panel.state.elevation, view]);

    const study = surfaceTeacherExperiment({
      id,
      title,
      label: 'Thermally crazed blue enamel on primer & steel',
      sourceURL: 'experiment:' + id,
      createSource: () => display.source,
      sourceControls: [],
      initialView: VIEWS.overview,
      liveAppearance: display,
      onTeacherFrame: frame => {
        tracedKey = frame && scene ? exposureKey(scene.read().view) : null;
        if (frame && ui) ui.sync();
      },
      sweepLight: a => stripLights(a, panel.state.elevation),
      boundary: '2D GPU substrate-bonded thermal fracture feeding a 4-bounce explicit crack-channel path tracer and live neural enamel shader.',
    });

    const wantTracing = () => panel.state.mode === 'teacher' || panel.state.compare;

    try {
      scene = await study.create({
        host,
        record,
        inputs: {
          view: inputs.view ?? VIEWS.overview,
          scale: 0.65,
          bounces: 4,
          environment: 0.15,
          reconstruction: false,
          keyAngle: panel.state.azimuth,
          tracing: wantTracing(),
        },
      });
    } catch (error) {
      display.dispose();
      throw error;
    }

    host.scene.select(null);
    const { camera, renderer } = host.scene.rendering();
    const device = renderer.backend.device;
    const canvas = renderer.domElement;

    let surface = buildSurface(pass.specimens, panel.state.cureHistory, panel.state.strokes);
    let solver = null;
    let latestSnap = null;
    let latestProfile = null;
    let running = false;
    let disposed = false;
    let ui = null;
    let gesture = null;
    let claimedPointer = null;
    let queue = Promise.resolve();
    let debounceTimer = null;
    let rafHandle = null;
    const abort = new AbortController();
    const ray = new Raycaster();

    function solverOptions() {
      const s = panel.state;
      return {
        protocol: s.protocol,
        contraction: s.contraction,
        toughness: s.toughness,
        adhesion: s.adhesion,
        variation: s.variation,
        quenchSpots: s.quenchSpots,
      };
    }

    async function rebuildSolverAndRun(targetSteps = panel.state.steps) {
      surface = buildSurface(pass.specimens, panel.state.cureHistory, panel.state.strokes);
      if (!solver) {
        solver = await createThermalCrazeSolver({ device, surface, options: solverOptions() });
      } else {
        await solver.reset(solverOptions(), surface);
      }
      if (targetSteps > 0) {
        await solver.advance(targetSteps);
      }
      await pullSnapshot();
    }

    async function pullSnapshot() {
      if (disposed || !solver) return;
      latestSnap = await solver.snapshot();
      const s = panel.state;
      latestProfile = crackReliefProfile(surface, latestSnap, {
        crackDepthGain: s.crackDepthGain,
        lipCurl: s.lipCurl,
      });
      display.refresh(latestProfile);
      tracedKey = null;
      const objId = scene.read().objectId;
      if (display.root) {
        void invalidateNavigationGeometry(display.root);
        host.scene.refreshPresentation({ id: objId, root: display.root });
      }
      scene.operations.redraw();
      ui?.sync();
    }

    await rebuildSolverAndRun(panel.state.steps);
    if (wantTracing()) {
      await scene.operations.configure({ keyAngle: panel.state.azimuth, tracing: true });
    }

    const snapshotInputs = () => ({ ...panel.snapshot(), steps: latestSnap?.steps ?? panel.state.steps, view: scene.read().view });

    function persist() {
      if (disposed) return;
      const next = snapshotInputs();
      updateInputs(next);
      record({ kind: 'paint.craquelure', inputs: next });
    }

    function read() {
      const { view, configuration, effective, objectId, failure } = scene.read();
      const s = panel.state;
      const tracing = configuration.tracing;
      const current = tracing && configuration.keyAngle === s.azimuth && tracedKey === exposureKey(view);
      const shown = failure ? 'failed'
        : s.compare ? `compare:${s.mode}|teacher`
        : tracing !== wantTracing() ? 'switching'
        : tracing ? (current && effective?.samples ? 'teacher' : 'accumulating')
        : s.mode;
      return {
        schema: 'kaminos.enamel-craquelure.v1',
        objectId,
        view,
        ...s,
        steps: latestSnap?.steps ?? s.steps,
        running,
        shown,
        route: latestSnap?.route ?? 'enamel-thermal-craze.webgpu.cohesive-lattice.v1',
        thermal: latestSnap ? {
          steps: latestSnap.steps,
          brokenBonds: latestSnap.brokenBonds,
          thermalBreaks: latestSnap.thermalBreaks,
          scoreBreaks: latestSnap.scoreBreaks,
          meanTemperature: latestSnap.meanTemperature,
          meanOpeningUm: latestSnap.meanOpeningUm,
          maxOpeningUm: latestSnap.maxOpeningUm,
          crackedFraction: latestSnap.crackedFraction,
        } : null,
        exposure: latestProfile?.exposure ?? null,
        geometryRevision: display.revision,
        configuration,
        effective: current ? effective : null,
        failure,
      };
    }

    function enqueue(task) {
      const next = queue.then(() => {
        if (disposed) return read();
        return task();
      });
      queue = next.catch(error => {
        ui?.warn(error);
      });
      return next;
    }

    async function syncTeacherRoute() {
      if (disposed) return;
      const s = panel.state;
      const tracing = wantTracing();
      const old = scene.read().configuration;
      display.syncComparison();
      if (tracing !== old.tracing || old.keyAngle !== s.azimuth) {
        await scene.operations.configure({ keyAngle: s.azimuth, tracing });
      }
      scene.operations.redraw();
    }

    function configure(patch, { save = true, debounceThermal = false } = {}) {
      const prev = panel.state;
      const next = panel.configure(patch);
      const solverChanged = ['protocol', 'cureHistory', 'steps', 'contraction', 'toughness', 'adhesion', 'variation']
        .some(k => next[k] !== prev[k])
        || (patch.quenchSpots !== undefined && JSON.stringify(next.quenchSpots) !== JSON.stringify(prev.quenchSpots))
        || (patch.strokes !== undefined && JSON.stringify(next.strokes) !== JSON.stringify(prev.strokes));
      const profileChanged = ['crackDepthGain', 'lipCurl', 'load', 'peak']
        .some(k => next[k] !== prev[k]);

      if (patch.mode !== undefined || patch.compare !== undefined) tracedKey = null;
      display.updateUniforms();
      ui?.sync();

      if (solverChanged) {
        running = false;
        const runRebuild = () => enqueue(async () => {
          await rebuildSolverAndRun(panel.state.steps);
          await syncTeacherRoute();
          if (save) persist();
          ui?.sync();
          return read();
        });
        if (debounceThermal) {
          clearTimeout(debounceTimer);
          debounceTimer = setTimeout(() => void runRebuild(), 90);
          return Promise.resolve(read());
        }
        clearTimeout(debounceTimer);
        return runRebuild();
      }

      if (profileChanged && latestSnap) {
        return enqueue(async () => {
          latestProfile = crackReliefProfile(surface, latestSnap, {
            crackDepthGain: panel.state.crackDepthGain,
            lipCurl: panel.state.lipCurl,
          });
          display.refresh(latestProfile);
          tracedKey = null;
          await syncTeacherRoute();
          if (save) persist();
          ui?.sync();
          return read();
        });
      }

      return enqueue(async () => {
        await syncTeacherRoute();
        if (save) persist();
        ui?.sync();
        return read();
      });
    }

    function step({ count = 1 } = {}) {
      return enqueue(async () => {
        await solver.advance(count);
        panel.configure({ steps: solver.read().steps });
        await pullSnapshot();
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function refire({ keepSpots = false } = {}) {
      running = false;
      return enqueue(async () => {
        panel.configure({ steps: 0, ...(keepSpots ? {} : { quenchSpots: [] }) });
        await rebuildSolverAndRun(0);
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function setRunning({ active }) {
      running = Boolean(active);
      ui?.sync();
      if (running) scheduleTick();
      return Promise.resolve(read());
    }

    function scheduleTick() {
      if (rafHandle !== null || disposed || !running) return;
      rafHandle = requestAnimationFrame(() => {
        rafHandle = null;
        if (!running || disposed) return;
        void enqueue(async () => {
          if (!running || disposed) return;
          await solver.advance(1);
          panel.configure({ steps: solver.read().steps });
          await pullSnapshot();
          if (latestSnap.meanTemperature < 0.015 && panel.state.protocol !== 'quench-spots') {
            running = false;
            persist();
            ui?.sync();
            return;
          }
          if (running) scheduleTick();
        });
      });
    }

    function quench({ x, z, radius = 0.72, strength = 1.15, advanceSteps = 3 }) {
      return enqueue(async () => {
        const spot = panel.addQuenchSpot({ x, z, radius, strength });
        await solver.addQuenchSpot(spot);
        if (advanceSteps > 0) {
          await solver.advance(advanceSteps);
          panel.configure({ steps: solver.read().steps });
        }
        await pullSnapshot();
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function score({ points, depth = panel.state.depth }) {
      return enqueue(async () => {
        panel.addStroke({ points, depth });
        points.forEach((p, i) => scoreSegment(surface, points[Math.max(0, i - 1)], p, depth));
        await solver.syncScoreCuts(surface);
        await pullSnapshot();
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function clearCuts() {
      return enqueue(async () => {
        panel.configure({ strokes: [], quenchSpots: [] });
        await rebuildSolverAndRun(panel.state.steps);
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function frame({ name }) {
      if (!Object.hasOwn(VIEWS, name)) throw Error('Unknown view preset: ' + name);
      scene.operations.setView({ ...VIEWS[name], zoom: 1 });
      persist();
      return read();
    }

    function pickCoupon(e) {
      const box = canvas.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      const y = (e.clientY - box.top) / box.height;
      const root = display.root;
      if (!root || !root.visible || !root.parent || x < 0 || x > 1 || y < 0 || y > 1) return null;
      // In 2-pane compare mode, map either left or right pane horizontally to centered NDC.
      const paneX = panel.state.compare ? ((x < 0.5 ? x : x - 0.5) * 2) : x;
      root.updateWorldMatrix(true, false);
      camera.updateMatrixWorld(true);
      ray.setFromCamera(new Vector2(2 * paneX - 1, 1 - 2 * y), camera);
      const top = display.top;
      if (!top) return null;
      top.matrixWorld.copy(root.matrixWorld);
      const hit = ray.intersectObject(top, false)[0];
      if (!hit) return null;
      return [clamp(hit.uv.x, 0, 1) * width, clamp(hit.uv.y, 0, 1) * length];
    }

    const consume = e => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };

    function onPointerDown(e) {
      if (!gesture) claimedPointer = null;
      if (e.target !== canvas || e.button !== 0 || gesture || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const { tool, load, depth, azimuth, elevation } = panel.state;
      if (tool === 'orbit') return;
      const p = tool === 'light' ? null : pickCoupon(e);
      if (!p && tool !== 'light') return;
      consume(e);
      claimedPointer = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      gesture = { pointer: e.pointerId, tool, x: e.clientX, y: e.clientY, load, depth, azimuth, elevation, last: p };
      if (tool === 'quench') {
        void quench({ x: p[0], z: p[1], radius: 0.72, strength: 1.2, advanceSteps: 3 });
      } else if (tool === 'score') {
        void score({ points: [p], depth });
      }
    }

    function onPointerMove(e) {
      const g = gesture;
      if (!g || g.pointer !== e.pointerId) return;
      consume(e);
      const dx = e.clientX - g.x;
      const dy = g.y - e.clientY;
      if (g.tool === 'peel') {
        void configure({ load: clamp(g.load + dy / 320, 0, 1) }, { save: false });
      } else if (g.tool === 'light') {
        void configure({
          azimuth: clamp(g.azimuth + dx * 0.35, -180, 180),
          elevation: clamp(g.elevation + dy * 0.22, 0, 90),
        }, { save: false });
      } else if (g.tool === 'quench') {
        const p = pickCoupon(e);
        if (p && (!g.last || Math.hypot(p[0] - g.last[0], p[1] - g.last[1]) > 0.32)) {
          g.last = p;
          void quench({ x: p[0], z: p[1], radius: 0.62, strength: 1.05, advanceSteps: 2 });
        }
      } else if (g.tool === 'score') {
        const p = pickCoupon(e);
        if (p && (!g.last || Math.hypot(p[0] - g.last[0], p[1] - g.last[1]) > 0.08)) {
          const prevP = g.last;
          g.last = p;
          void enqueue(async () => {
            panel.extendStroke(p);
            scoreSegment(surface, prevP, p, g.depth);
            await solver.syncScoreCuts(surface);
            await pullSnapshot();
          });
        }
      }
    }

    function finishGesture() {
      if (!gesture) return;
      const g = gesture;
      gesture = null;
      if (canvas.hasPointerCapture(g.pointer)) canvas.releasePointerCapture(g.pointer);
      if (g.tool === 'peel' || g.tool === 'light' || g.tool === 'score') {
        void enqueue(async () => {
          await syncTeacherRoute();
          persist();
        });
      }
    }

    function onPointerUp(e) {
      if (gesture?.pointer !== e.pointerId) return;
      consume(e);
      if (e.type === 'pointerup') onPointerMove(e);
      finishGesture();
    }

    function onClick(e) {
      if (e.target === canvas && claimedPointer !== null && (e.pointerId == null || e.pointerId === claimedPointer)) {
        consume(e);
      }
      claimedPointer = null;
    }

    function onKeyDown(e) {
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (!gesture && e.target?.closest?.('input,select,textarea,[contenteditable=true]')) return;
      const modeKeys = Object.keys(CRAQUELURE_RESPONSES);
      const digit = Number(e.key);
      if (digit >= 1 && digit <= modeKeys.length) {
        consume(e);
        if (!e.repeat) void configure({ mode: modeKeys[digit - 1] });
        return;
      }
      if (e.key === 'c' || e.key === 'C') {
        consume(e);
        if (!e.repeat) void configure({ compare: !panel.state.compare });
      } else if (e.key === ' ') {
        consume(e);
        if (!e.repeat) void setRunning({ active: !running });
      }
    }

    return {
      read,
      snapshotInputs,
      operations: { configure, step, refire, setRunning, quench, score, clearCuts, frame },
      mount({ root, document }) {
        ui = mountControls({
          root,
          document,
          host,
          read,
          actions: { configure, step, refire, setRunning, clearCuts, frame },
        });
        ui.sync();
        for (const [ev, fn] of Object.entries({
          pointerdown: onPointerDown,
          pointermove: onPointerMove,
          pointerup: onPointerUp,
          pointercancel: onPointerUp,
          lostpointercapture: onPointerUp,
          click: onClick,
          keydown: onKeyDown,
        })) {
          document.addEventListener(ev, fn, { capture: true, signal: abort.signal });
        }
        document.defaultView.addEventListener('blur', finishGesture, { signal: abort.signal });
      },
      async dispose() {
        disposed = true;
        running = false;
        clearTimeout(debounceTimer);
        if (rafHandle !== null) cancelAnimationFrame(rafHandle);
        abort.abort();
        finishGesture();
        ui?.dispose();
        await queue;
        solver?.dispose();
        try {
          await scene.dispose();
        } finally {
          display.dispose();
        }
      },
    };
  },
};

function mountControls({ root, document, host, read, actions }) {
  const href = new URL('./coating-peel/craquelure.css', import.meta.url).href;
  if (!document.head.querySelector(`link[rel="stylesheet"][href="${href}"]`)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onerror = () => link.remove();
    document.head.append(link);
  }

  const el = (tag, parent, text = '', cls = '') => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
  };

  const panel = el('section', root, '', 'craquelure-panel');
  const header = el('div', panel, '', 'craquelure-header');
  el('strong', header, 'Thermal Craquelure');
  el('span', header, '2D GPU · 4-Bounce', 'craquelure-badge');

  // Compact live exposure & fracture readout right at top so it stays above the fold.
  const readout = el('div', panel, '', 'craquelure-exposure');
  const bar = el('div', readout, '', 'craquelure-bar');
  const barEnamel = el('div', bar, '', 'craquelure-bar-enamel');
  const barPrimer = el('div', bar, '', 'craquelure-bar-primer');
  const barSteel = el('div', bar, '', 'craquelure-bar-steel');
  const metrics = el('div', readout, '', 'craquelure-metrics');
  const line1 = el('div', metrics);
  const line2 = el('div', metrics);

  const splitBadge = el('div', document.body, '', 'craquelure-split-labels');
  splitBadge.hidden = true;

  const buttons = [];
  const numberInputs = [];
  const drags = [];
  let warning = null;

  function warn(err) {
    warning = err?.message ?? String(err);
    tip.textContent = warning;
  }

  function addButtons(parent, entries, onPick, isCurrent, cls = 'craquelure-row') {
    const row = el('div', parent, '', cls);
    for (const [key, label] of Object.entries(entries)) {
      const btn = el('button', row, label);
      btn.type = 'button';
      if (key === 'thermal') btn.dataset.accent = 'thermal';
      btn.onclick = async () => {
        warning = null;
        try { await onPick(key); } catch (e) { warn(e); }
      };
      if (isCurrent) buttons.push({ btn, key, isCurrent });
    }
    return row;
  }

  function addNumberField(parent, { key, label, step, min, max, decimals = 2, debounceThermal = false }) {
    const field = el('label', parent, '', 'craquelure-field');
    const grip = el('span', field, label);
    const input = el('input', field);
    input.type = 'number';
    input.step = 'any';
    input.min = String(min);
    input.max = String(max);
    input.className = 'transform-input';
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => {
      if (!input.value.trim()) return;
      const val = Number(input.value);
      if (!Number.isFinite(val)) return;
      const clamped = clamp(val, min, max);
      warning = null;
      void actions.configure({ [key]: clamped }, { debounceThermal }).catch(warn);
    });
    if (host.controls?.installNumberDrag) {
      drags.push(host.controls.installNumberDrag({ input, grip, step, min, max }));
    }
    numberInputs.push({ key, input, decimals });
  }

  // Section 1: Integral response, split comparison & viewport tools
  const viewGroup = el('div', panel, '', 'craquelure-group');
  el('div', viewGroup, 'Integral & View', 'craquelure-group-title');
  const numberedModes = Object.fromEntries(
    Object.entries(CRAQUELURE_RESPONSES).map(([k, label], idx) => [k, `${idx + 1} · ${label}`]),
  );
  addButtons(viewGroup, numberedModes, mode => actions.configure({ mode }), s => s.mode, 'craquelure-modes');

  addButtons(
    viewGroup,
    { split: 'Compare · Live | Teacher', whole: 'Whole RGB', corrected: 'Direct + residual' },
    action => {
      if (action === 'split') return actions.configure({ compare: !read().compare });
      return actions.configure({ whole: action === 'whole' });
    },
    s => (s.compare ? 'split' : (s.whole ? 'whole' : 'corrected')),
  );

  addButtons(
    viewGroup,
    CRAQUELURE_TOOLS,
    tool => actions.configure({ tool }),
    s => s.tool,
  );

  const tip = el('p', viewGroup, '', 'craquelure-tip');
  addButtons(
    viewGroup,
    { overview: 'Overview', closeup: 'Cracks', lip: 'Lip', top: 'Top' },
    name => actions.frame({ name }),
    null,
  );

  // Section 2: Thermal fracture solver controls
  const thermalGroup = el('div', panel, '', 'craquelure-group');
  el('div', thermalGroup, 'Thermal Fracture (GPU)', 'craquelure-group-title');
  addButtons(
    thermalGroup,
    CRAZE_PROTOCOLS,
    protocol => actions.configure({ protocol }),
    s => s.protocol,
  );
  const playBtn = el('button', el('div', thermalGroup, '', 'craquelure-row'), 'Run');
  playBtn.type = 'button';
  const transportRow = playBtn.parentElement;
  playBtn.onclick = () => void actions.setRunning({ active: !read().running }).catch(warn);
  const stepBtn = el('button', transportRow, '+1 Step');
  stepBtn.type = 'button';
  stepBtn.onclick = () => void actions.step({ count: 1 }).catch(warn);
  const refireBtn = el('button', transportRow, 'Re-fire hot');
  refireBtn.type = 'button';
  refireBtn.onclick = () => void actions.refire().catch(warn);
  const clearBtn = el('button', transportRow, 'Clear cuts');
  clearBtn.type = 'button';
  clearBtn.onclick = () => void actions.clearCuts().catch(warn);

  const thermalFields = el('div', thermalGroup, '', 'craquelure-grid');
  addNumberField(thermalFields, { key: 'contraction', label: 'Contraction', step: 0.002, min: 0, max: 0.25, decimals: 3, debounceThermal: true });
  addNumberField(thermalFields, { key: 'toughness', label: 'Toughness', step: 0.0001, min: 0.0004, max: 0.01, decimals: 4, debounceThermal: true });
  addNumberField(thermalFields, { key: 'adhesion', label: 'Adhesion', step: 0.003, min: 0.008, max: 0.35, decimals: 3, debounceThermal: true });
  addNumberField(thermalFields, { key: 'variation', label: 'Flaw grain', step: 0.02, min: 0, max: 0.75, decimals: 2, debounceThermal: true });
  addNumberField(thermalFields, { key: 'crackDepthGain', label: 'Crack depth', step: 0.05, min: 0.25, max: 2.5, decimals: 2 });
  addNumberField(thermalFields, { key: 'lipCurl', label: 'Lip curl', step: 0.05, min: 0, max: 1.2, decimals: 2 });

  addButtons(
    thermalGroup,
    { long: 'Smooth long cure', short: 'Textured short cure' },
    cureHistory => actions.configure({ cureHistory }),
    s => s.cureHistory,
  );

  // Section 3: Light & Peel
  const lightGroup = el('div', panel, '', 'craquelure-group');
  el('div', lightGroup, 'Light, Peel & Score', 'craquelure-group-title');
  const lightFields = el('div', lightGroup, '', 'craquelure-grid');
  addNumberField(lightFields, { key: 'azimuth', label: 'Azimuth (°)', step: 1, min: -180, max: 180, decimals: 1 });
  addNumberField(lightFields, { key: 'elevation', label: 'Elevation (°)', step: 1, min: 0, max: 90, decimals: 1 });
  addNumberField(lightFields, { key: 'load', label: 'Peel load', step: 0.02, min: 0, max: 1, decimals: 2 });
  addNumberField(lightFields, { key: 'depth', label: 'Score (µm)', step: 2, min: 2, max: recipe.stock, decimals: 0 });

  const TOOL_TIPS = {
    orbit: 'Drag to orbit. Keys 1-5 switch integral/thermal modes, C toggles Live | Teacher split, Space runs cooling.',
    quench: 'Click or drag on the hot enamel to drop a cold quench shock and watch GPU cracks radiate.',
    score: 'Drag across the enamel to carve a scratch; subsequent thermal cracks nucleate off the cut.',
    peel: 'Drag up or down to lift or relax the enamel lip while cracks ride the curvature.',
    light: 'Drag horizontally for strip azimuth and vertically for elevation to sweep crack highlights.',
  };

  function sync() {
    const s = read();
    for (const { btn, key, isCurrent } of buttons) {
      if (key === 'split') {
        btn.setAttribute('aria-pressed', String(s.compare));
      } else if (key === 'whole' || key === 'corrected') {
        const neuralActive = ['local', 'deformation'].includes(s.mode);
        btn.disabled = !neuralActive;
        btn.setAttribute('aria-pressed', String(neuralActive && ((key === 'whole') === s.whole)));
      } else {
        btn.setAttribute('aria-pressed', String(isCurrent(s) === key));
      }
    }
    playBtn.textContent = s.running ? 'Pause' : 'Run';
    playBtn.setAttribute('aria-pressed', String(s.running));

    for (const { key, input, decimals } of numberInputs) {
      if (document.activeElement === input) continue;
      input.value = Number(s[key]).toFixed(decimals);
    }

    splitBadge.hidden = !s.compare;
    if (s.compare) {
      const leftLabel = CRAQUELURE_RESPONSES[s.mode === 'teacher' ? 'deformation' : s.mode];
      const samples = s.effective?.samples ? ` · ${s.effective.samples} spp` : '';
      splitBadge.textContent = `Left: ${leftLabel}    |    Right: 4-Bounce Teacher${samples}`;
    }

    tip.textContent = warning || s.failure || TOOL_TIPS[s.tool];

    const exp = s.exposure;
    if (exp) {
      barEnamel.style.width = `${(exp.enamelFraction * 100).toFixed(1)}%`;
      barPrimer.style.width = `${(exp.primerFraction * 100).toFixed(1)}%`;
      barSteel.style.width = `${(exp.steelFraction * 100).toFixed(1)}%`;
    }
    const th = s.thermal;
    if (th) {
      line1.textContent = `Step ${th.steps} · ${th.brokenBonds} cracks · mean ${th.meanOpeningUm.toFixed(1)} µm (max ${th.maxOpeningUm.toFixed(1)} µm) · T ${(th.meanTemperature * 100).toFixed(0)}%`;
    }
    if (exp) {
      const routeNote = s.effective?.samples ? `Teacher ${s.effective.samples} spp` : s.shown;
      line2.textContent = `Enamel ${(exp.enamelFraction * 100).toFixed(1)}% · Primer ${(exp.primerFraction * 100).toFixed(1)}% · Steel ${(exp.steelFraction * 100).toFixed(1)}% · ${routeNote}`;
    }
  }

  return {
    sync,
    warn,
    dispose() {
      for (const drag of drags) drag?.dispose?.();
      splitBadge.remove();
    },
  };
}

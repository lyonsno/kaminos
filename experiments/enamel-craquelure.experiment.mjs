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
import {
  craquelurePanel,
  CRAQUELURE_RESPONSES,
  CRAQUELURE_TOOLS,
  MAX_THERMAL_STEPS,
  validateSpot,
  validateStroke,
} from './coating-peel/craquelure-panel.mjs';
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
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// Normalize state when re-firing hot: retain manual score strokes at step 0 so
// scratches stay carved on the hot enamel and subsequent cooling nucleates cracks off them.
export function normalizeRefirePatch(state, keepSpots = false) {
  return {
    steps: 0,
    quenchSpots: keepSpots ? state.quenchSpots.map(s => ({ ...s, atStep: 0 })) : [],
    strokes: state.strokes.map(st => ({ ...st, atStep: 0 })),
  };
}

function clampFutureEventsPatch(patch, state) {
  if (patch.steps === undefined) return patch;
  const nextPatch = { ...patch };
  if (patch.strokes === undefined && state.strokes.some(st => (st.atStep ?? 0) > patch.steps)) {
    nextPatch.strokes = state.strokes.map(st => ((st.atStep ?? 0) > patch.steps ? { ...st, atStep: 0 } : st));
  }
  if (patch.quenchSpots === undefined && state.quenchSpots.some(sp => (sp.atStep ?? 0) > patch.steps)) {
    nextPatch.quenchSpots = state.quenchSpots.map(sp => ((sp.atStep ?? 0) > patch.steps ? { ...sp, atStep: 0 } : sp));
  }
  return nextPatch;
}

// Convert an event's client coordinates (already translated into the native center-cropped
// camera space by viewport-comparison.mjs when Compare mode is active) directly to NDC.
export function pointerToNdc(clientX, clientY, box) {
  if (!box || box.width <= 0 || box.height <= 0) return null;
  const x = (clientX - box.left) / box.width;
  const y = (clientY - box.top) / box.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return [2 * x - 1, 1 - 2 * y];
}

async function loadJson(name) {
  const response = await fetch(new URL('./coating-peel/' + name, import.meta.url));
  if (!response.ok) throw Error('Missing Paint data · ' + name + ' (' + response.status + ')');
  return response.json();
}

function buildBaseSurface(specimens, cureHistory) {
  const src = cureHistory === 'short' ? specimens[0] : specimens[1];
  return {
    film: new Float64Array(src.film),
    cut: new Float64Array(src.film.length),
    ...(src.primer ? { primer: new Float64Array(src.primer) } : {}),
  };
}

function applyStroke(surface, stroke) {
  stroke.points.forEach((p, i) => scoreSegment(surface, stroke.points[Math.max(0, i - 1)], p, stroke.depth));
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
    if (
      !await registered(fit) ||
      blue.colors.join() !== 'bcc5c9,d7ad71,173a81' ||
      pair.seed !== 34 ||
      !['saved-spray-at-0.78', 'crossed-peels'].includes(pair.trainingScope) ||
      pair.schema !== 'kaminos.blue-networks.v3' ||
      pair.loop !== fit.loopSHA
    ) {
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
      boundary: '2D GPU substrate-bonded thermal fracture feeding crack-conforming enamel shards into a 4-bounce path tracer and live neural enamel shader.',
    });

    const wantTracing = () => panel.state.mode === 'teacher' || panel.state.compare;

    // Defer tracing until initial GPU fracture geometry has been built; prevents tracing an empty mesh
    // and guarantees clean teardown if initialization throws afterwards.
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
          tracing: false,
        },
      });
    } catch (error) {
      display.dispose();
      throw error;
    }

    let solver = null;
    let surface = null;
    let latestSnap = null;
    let latestProfile = null;
    let running = false;
    let disposed = false;
    let ui = null;
    let gesture = null;
    let claimedPointer = null;
    let queue = Promise.resolve();
    let debounceTimer = null;
    let pendingThermalRebuild = false;
    let rafHandle = null;
    const abort = new AbortController();
    const ray = new Raycaster();

    const { camera, renderer } = host.scene.rendering();
    const device = renderer.backend.device;
    const canvas = renderer.domElement;

    function clearDebounce() {
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
    }

    async function flushPendingThermalRebuild() {
      clearDebounce();
      if (pendingThermalRebuild) {
        await rebuildSolverAndRun(panel.state.steps);
      }
    }

    function runBackground(promise) {
      void promise.catch(() => {});
    }

    function refreshNavigationAndPresentation() {
      const objId = scene.read().objectId;
      if (display.root) {
        void invalidateNavigationGeometry(display.root);
        host.scene.refreshPresentation({ id: objId, root: display.root });
      }
      scene.operations.redraw();
    }

    function solverOptions(initialSpots = []) {
      const s = panel.state;
      return {
        protocol: s.protocol,
        contraction: s.contraction,
        toughness: s.toughness,
        adhesion: s.adhesion,
        variation: s.variation,
        quenchSpots: initialSpots.map(({ x, z, radius, strength }) => ({ x, z, radius, strength })),
      };
    }

    async function pullSnapshot() {
      if (disposed || !solver) return;
      latestSnap = await solver.snapshot();
      latestProfile = crackReliefProfile(surface, latestSnap);
      display.refresh(latestProfile);
      tracedKey = null;
      refreshNavigationAndPresentation();
      ui?.sync();
    }

    // Replays path-dependent quench drops and manual score strokes at their exact recorded atStep.
    async function rebuildSolverAndRun(targetSteps = panel.state.steps) {
      pendingThermalRebuild = false;
      surface = buildBaseSurface(pass.specimens, panel.state.cureHistory);
      const initialStrokes = panel.state.strokes.filter(st => (st.atStep ?? 0) === 0);
      for (const st of initialStrokes) applyStroke(surface, st);
      const initialSpots = panel.state.quenchSpots.filter(sp => (sp.atStep ?? 0) === 0);

      if (!solver) {
        solver = await createThermalCrazeSolver({ device, surface, options: solverOptions(initialSpots) });
      } else {
        await solver.reset(solverOptions(initialSpots), surface);
      }

      const eventSteps = new Set();
      for (const sp of panel.state.quenchSpots) {
        const at = sp.atStep ?? 0;
        if (at > 0 && at <= targetSteps) eventSteps.add(at);
      }
      for (const st of panel.state.strokes) {
        const at = st.atStep ?? 0;
        if (at > 0 && at <= targetSteps) eventSteps.add(at);
      }

      const sortedSteps = [...eventSteps].sort((a, b) => a - b);
      let cursor = 0;
      for (const nextEvent of sortedSteps) {
        if (nextEvent > cursor) {
          await solver.advance(nextEvent - cursor);
          cursor = nextEvent;
        }
        for (const sp of panel.state.quenchSpots) {
          if ((sp.atStep ?? 0) === nextEvent) {
            await solver.addQuenchSpot({ x: sp.x, z: sp.z, radius: sp.radius, strength: sp.strength });
          }
        }
        let scoredHere = false;
        for (const st of panel.state.strokes) {
          if ((st.atStep ?? 0) === nextEvent) {
            applyStroke(surface, st);
            scoredHere = true;
          }
        }
        if (scoredHere) await solver.syncScoreCuts(surface);
      }
      if (targetSteps > cursor) {
        await solver.advance(targetSteps - cursor);
      }
      await pullSnapshot();
    }

    try {
      host.scene.select(null);
      await rebuildSolverAndRun(panel.state.steps);
      if (wantTracing()) {
        await scene.operations.configure({ keyAngle: panel.state.azimuth, tracing: true });
      }
    } catch (error) {
      solver?.dispose();
      solver = null;
      try {
        await scene.dispose();
      } finally {
        display.dispose();
      }
      throw error;
    }

    const snapshotInputs = () => ({ ...panel.snapshot(), steps: latestSnap?.steps ?? panel.state.steps, view: scene.read().view });

    function persist() {
      if (disposed) return;
      const next = snapshotInputs();
      updateInputs(next);
      record({ kind: 'paint.craquelure', inputs: next });
    }

    function effectiveLiveMode(s = panel.state) {
      return s.compare && s.mode === 'teacher' ? 'deformation' : s.mode;
    }

    function read() {
      const { view, configuration, effective, objectId, failure } = scene.read();
      const s = panel.state;
      const liveMode = effectiveLiveMode(s);
      const tracing = configuration.tracing;
      const current = tracing && configuration.keyAngle === s.azimuth && tracedKey === exposureKey(view);
      const shown = failure ? 'failed'
        : s.compare ? `compare:${liveMode}|teacher`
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
        effectiveLiveMode: liveMode,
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
      // Uniform async validation contract: validate before mutating running, timers, or state.
      try {
        panel.validatePatch(patch);
      } catch (err) {
        return Promise.reject(err);
      }
      const solverKeys = ['protocol', 'cureHistory', 'steps', 'contraction', 'toughness', 'adhesion', 'variation', 'quenchSpots', 'strokes'];
      const mayAffectSolver = solverKeys.some(k => patch[k] !== undefined);
      if (mayAffectSolver && !debounceThermal) {
        clearDebounce();
        running = false;
        // Serialize solver-affecting configuration inside the FIFO queue so an in-flight
        // quench/step cannot overwrite panel.state after this patch is submitted.
        return enqueue(async () => {
          const prev = panel.state;
          const next = panel.configure(clampFutureEventsPatch(patch, prev));
          const solverChanged = ['protocol', 'cureHistory', 'steps', 'contraction', 'toughness', 'adhesion', 'variation']
            .some(k => next[k] !== prev[k])
            || (patch.quenchSpots !== undefined && JSON.stringify(next.quenchSpots) !== JSON.stringify(prev.quenchSpots))
            || (patch.strokes !== undefined && JSON.stringify(next.strokes) !== JSON.stringify(prev.strokes));
          const poseChanged = next.load !== prev.load || next.peak !== prev.peak;
          if (patch.mode !== undefined || patch.compare !== undefined) tracedKey = null;
          display.updateUniforms();
          if (solverChanged || pendingThermalRebuild) {
            await rebuildSolverAndRun(panel.state.steps);
          } else if (poseChanged && latestProfile) {
            display.refresh(latestProfile);
            tracedKey = null;
            refreshNavigationAndPresentation();
          }
          await syncTeacherRoute();
          if (save) persist();
          ui?.sync();
          return read();
        });
      }

      const prev = panel.state;
      const next = panel.configure(clampFutureEventsPatch(patch, prev));
      const solverChanged = ['protocol', 'cureHistory', 'steps', 'contraction', 'toughness', 'adhesion', 'variation']
        .some(k => next[k] !== prev[k])
        || (patch.quenchSpots !== undefined && JSON.stringify(next.quenchSpots) !== JSON.stringify(prev.quenchSpots))
        || (patch.strokes !== undefined && JSON.stringify(next.strokes) !== JSON.stringify(prev.strokes));
      const poseChanged = next.load !== prev.load || next.peak !== prev.peak;

      if (patch.mode !== undefined || patch.compare !== undefined) tracedKey = null;
      display.updateUniforms();
      ui?.sync();

      if (solverChanged) {
        running = false;
        const runRebuild = () => enqueue(async () => {
          if (!pendingThermalRebuild) return read();
          await rebuildSolverAndRun(panel.state.steps);
          await syncTeacherRoute();
          if (save) persist();
          ui?.sync();
          return read();
        });
        if (debounceThermal) {
          pendingThermalRebuild = true;
          clearDebounce();
          debounceTimer = setTimeout(() => {
            debounceTimer = null;
            runBackground(runRebuild());
          }, 90);
          return Promise.resolve(read());
        }
        pendingThermalRebuild = true;
        clearDebounce();
        return runRebuild();
      }

      if (poseChanged && latestProfile) {
        return enqueue(async () => {
          // Reuse pose-independent shard geometry; only re-project onto the new peel curve.
          display.refresh(latestProfile);
          tracedKey = null;
          refreshNavigationAndPresentation();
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

    function step(args = {}) {
      if (!isPlainObject(args)) return Promise.reject(Error('step arguments must be an object'));
      const count = args.count ?? 1;
      if (!Number.isSafeInteger(count) || count < 1) {
        return Promise.reject(Error('Positive integer step count required'));
      }
      clearDebounce();
      return enqueue(async () => {
        await flushPendingThermalRebuild();
        const currentSteps = solver.read().steps;
        if (currentSteps + count > MAX_THERMAL_STEPS) {
          throw Error(`Step count exceeds maximum (${MAX_THERMAL_STEPS})`);
        }
        await solver.advance(count);
        panel.configure({ steps: solver.read().steps });
        await pullSnapshot();
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function refire(args = {}) {
      if (!isPlainObject(args)) return Promise.reject(Error('refire arguments must be an object'));
      const keepSpots = args.keepSpots ?? false;
      if (typeof keepSpots !== 'boolean') return Promise.reject(Error('keepSpots must be boolean'));
      clearDebounce();
      running = false;
      return enqueue(async () => {
        panel.configure(normalizeRefirePatch(panel.state, keepSpots));
        await rebuildSolverAndRun(0);
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function setRunning(args) {
      if (!isPlainObject(args) || typeof args.active !== 'boolean') {
        return Promise.reject(Error('setRunning requires { active: boolean }'));
      }
      running = args.active;
      if (running) clearDebounce();
      ui?.sync();
      if (running) scheduleTick();
      return Promise.resolve(read());
    }

    function scheduleTick() {
      if (rafHandle !== null || disposed || !running) return;
      rafHandle = requestAnimationFrame(() => {
        rafHandle = null;
        if (!running || disposed) return;
        runBackground(enqueue(async () => {
          if (!running || disposed) return;
          await flushPendingThermalRebuild();
          if (solver.read().steps + 1 > MAX_THERMAL_STEPS) {
            running = false;
            persist();
            ui?.sync();
            return;
          }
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
        }));
      });
    }

    function quench(args) {
      if (!isPlainObject(args)) return Promise.reject(Error('quench requires an object with { x, z }'));
      const advanceSteps = args.advanceSteps ?? 3;
      if (!Number.isSafeInteger(advanceSteps) || advanceSteps < 0) {
        return Promise.reject(Error('advanceSteps must be a non-negative integer'));
      }
      // Pre-validate spot geometry before touching queue or GPU buffers.
      let validSpot;
      try {
        validSpot = validateSpot({
          x: args.x,
          z: args.z,
          radius: args.radius ?? 0.72,
          strength: args.strength ?? 1.15,
          atStep: 0,
        });
      } catch (err) {
        return Promise.reject(err);
      }
      clearDebounce();
      return enqueue(async () => {
        await flushPendingThermalRebuild();
        const currentSteps = solver.read().steps;
        if (currentSteps + advanceSteps > MAX_THERMAL_STEPS) {
          throw Error(`Step count exceeds maximum (${MAX_THERMAL_STEPS})`);
        }
        const recorded = { ...validSpot, atStep: currentSteps };
        await solver.addQuenchSpot({ x: recorded.x, z: recorded.z, radius: recorded.radius, strength: recorded.strength });
        if (advanceSteps > 0) {
          await solver.advance(advanceSteps);
        }
        panel.addQuenchSpot(recorded);
        if (advanceSteps > 0) {
          panel.configure({ steps: solver.read().steps });
        }
        await pullSnapshot();
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function score(args) {
      if (!isPlainObject(args)) return Promise.reject(Error('score requires an object with { points }'));
      const depth = args.depth ?? panel.state.depth;
      let validStroke;
      try {
        validStroke = validateStroke({ points: args.points, depth, atStep: 0 });
      } catch (err) {
        return Promise.reject(err);
      }
      clearDebounce();
      return enqueue(async () => {
        await flushPendingThermalRebuild();
        const recorded = { ...validStroke, atStep: solver.read().steps };
        applyStroke(surface, recorded);
        await solver.syncScoreCuts(surface);
        panel.addStroke(recorded);
        await pullSnapshot();
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function clearCuts() {
      clearDebounce();
      return enqueue(async () => {
        panel.configure({ strokes: [], quenchSpots: [] });
        await rebuildSolverAndRun(panel.state.steps);
        await syncTeacherRoute();
        persist();
        return read();
      });
    }

    function frame(args) {
      if (!isPlainObject(args) || !Object.hasOwn(VIEWS, args.name)) {
        throw Error('Unknown view preset: ' + args?.name);
      }
      scene.operations.setView({ ...VIEWS[args.name], zoom: 1 });
      persist();
      return read();
    }

    function pickCoupon(e) {
      const root = display.root;
      if (!root || !root.visible || !root.parent) return null;
      const ndc = pointerToNdc(e.clientX, e.clientY, canvas.getBoundingClientRect());
      if (!ndc) return null;
      root.updateWorldMatrix(true, false);
      camera.updateMatrixWorld(true);
      ray.setFromCamera(new Vector2(ndc[0], ndc[1]), camera);
      const targets = display.pickTargets;
      if (!targets.length) return null;
      for (const mesh of targets) mesh.matrixWorld.copy(root.matrixWorld);
      const hit = ray.intersectObjects(targets, false)[0];
      if (!hit || !hit.uv) return null;
      const occluders = display.occluders;
      for (const mesh of occluders) mesh.matrixWorld.copy(root.matrixWorld);
      const front = ray.intersectObjects(occluders, false)[0];
      if (front && front.distance < hit.distance - 1e-5) return null;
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
        runBackground(quench({ x: p[0], z: p[1], radius: 0.72, strength: 1.2, advanceSteps: 3 }));
      } else if (tool === 'score') {
        runBackground(score({ points: [p], depth }));
      }
    }

    function onPointerMove(e) {
      const g = gesture;
      if (!g || g.pointer !== e.pointerId) return;
      consume(e);
      const dx = e.clientX - g.x;
      const dy = g.y - e.clientY;
      if (g.tool === 'peel') {
        runBackground(configure({ load: clamp(g.load + dy / 320, 0, 1) }, { save: false }));
      } else if (g.tool === 'light') {
        runBackground(configure({
          azimuth: clamp(g.azimuth + dx * 0.35, -180, 180),
          elevation: clamp(g.elevation + dy * 0.22, 0, 90),
        }, { save: false }));
      } else if (g.tool === 'quench') {
        const p = pickCoupon(e);
        if (p && (!g.last || Math.hypot(p[0] - g.last[0], p[1] - g.last[1]) > 0.32)) {
          g.last = p;
          runBackground(quench({ x: p[0], z: p[1], radius: 0.62, strength: 1.05, advanceSteps: 2 }));
        }
      } else if (g.tool === 'score') {
        const p = pickCoupon(e);
        if (p && (!g.last || Math.hypot(p[0] - g.last[0], p[1] - g.last[1]) > 0.08)) {
          const prevP = g.last;
          g.last = p;
          runBackground(enqueue(async () => {
            panel.extendStroke(p);
            scoreSegment(surface, prevP, p, g.depth);
            await solver.syncScoreCuts(surface);
            await pullSnapshot();
          }));
        }
      }
    }

    function finishGesture() {
      if (!gesture) return;
      const g = gesture;
      gesture = null;
      if (canvas.hasPointerCapture(g.pointer)) canvas.releasePointerCapture(g.pointer);
      if (g.tool === 'peel' || g.tool === 'light' || g.tool === 'score') {
        runBackground(enqueue(async () => {
          await syncTeacherRoute();
          persist();
        }));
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
        if (!e.repeat) runBackground(configure({ mode: modeKeys[digit - 1] }));
        return;
      }
      if (e.key === 'c' || e.key === 'C') {
        consume(e);
        if (!e.repeat) runBackground(configure({ compare: !panel.state.compare }));
      } else if (e.key === ' ') {
        consume(e);
        if (!e.repeat) runBackground(setRunning({ active: !running }));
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
        clearDebounce();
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

  // Compact live exposure & fracture readout pinned at top so it stays above the fold.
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

  // Section 2: Physical thermal fracture solver controls (no procedural geometry hacks)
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
    const liveMode = s.effectiveLiveMode ?? (s.compare && s.mode === 'teacher' ? 'deformation' : s.mode);
    for (const { btn, key, isCurrent } of buttons) {
      if (key === 'split') {
        btn.setAttribute('aria-pressed', String(s.compare));
      } else if (key === 'whole' || key === 'corrected') {
        const neuralActive = ['local', 'deformation'].includes(liveMode);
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
      const leftLabel = CRAQUELURE_RESPONSES[liveMode];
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
      const scoreSuffix = th.scoreBreaks ? ` (+${th.scoreBreaks} score)` : '';
      line1.textContent = `Step ${th.steps} · ${th.thermalBreaks} thermal cracks${scoreSuffix} · mean ${th.meanOpeningUm.toFixed(1)} µm (max ${th.maxOpeningUm.toFixed(1)} µm) · T ${(th.meanTemperature * 100).toFixed(0)}%`;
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

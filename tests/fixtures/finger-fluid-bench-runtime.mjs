// Runs the finger-fluid bench in node. The window, the document and the solver are stand-ins; how the route is read,
// what the solver is given, the frame loop and the reported state are the bench module's own.
import { loadFingerFluidBenchFeature } from '../../src/finger-fluid-feature.mjs';

let started = 0;

/** Starts the bench on the route that `query` describes and draws `frames` frames.
 * The stand-in solver keeps its options, steps and renders, and reports its options back as its effective state,
 * with `solverState` on top; `solver` adds or replaces methods on it. `draw()` runs the next requested frame.
 * Every call starts from a fresh bench module. `restore()` puts back the globals the stand-ins replaced; call it when
 * the file goes on to check something else. */
export async function startBench(query = '', { solverState = {}, solver: solverMethods = {}, frames = 1 } = {}) {
  const elements = new Map();
  const element = id => {
    const listeners = {};
    return {
      id, textContent: '', innerHTML: '', value: '', hidden: false, disabled: false, dataset: {}, style: {},
      clientWidth: 640, clientHeight: 360, children: [], listeners,
      getBoundingClientRect: () => ({ width: 640, height: 360 }),
      addEventListener(type, listener) { (listeners[type] ||= []).push(listener); },
      dispatch(type, event = {}) { for (const listener of listeners[type] || []) listener(event); },
      appendChild(child) { this.children.push(child); },
      prepend(child) { this.children.unshift(child); },
      setAttribute() {}, setPointerCapture() {},
    };
  };
  const requested = [];
  const replaced = ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame']
    .map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const restore = () => {
    for (const [name, before] of replaced) {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete globalThis[name];
    }
  };
  const page = globalThis.window = {
    location: new URL(`http://kaminos.test/?kaminos_finger_fluid_bench=1&${query}`),
    devicePixelRatio: 1,
    history: { replaceState(state, title, url) { page.location = new URL(url, page.location); } },
  };
  const pageDocument = globalThis.document = {
    getElementById(id) { if (!elements.has(id)) elements.set(id, element(id)); return elements.get(id); },
    createElement: element,
  };
  globalThis.requestAnimationFrame = callback => requested.push(callback);
  globalThis.cancelAnimationFrame = () => { requested.length = 0; };

  const solver = {
    available: true, options: null, steps: [], renders: [],
    step(seconds) { this.steps.push(seconds); },
    render(view) { this.renders.push(view); },
    getDebugState() {
      const { canvas, ...effective } = this.options;
      return { solver_backend: 'webgpu_compute', render_backend: 'webgpu_direct_render', ...effective, stepCount: this.steps.length, ...solverState };
    },
    ...solverMethods,
  };
  const bench = await import(`../../src/page/finger-fluid-bench.mjs?started=${started += 1}`);
  const feature = await loadFingerFluidBenchFeature(new URLSearchParams('kaminos_finger_fluid_bench=1'));
  bench.receiveFingerFluidBenchFeature({
    ...feature,
    createWebGPUFingerFluidSolver: async options => { solver.options = options; return solver; },
  });
  await bench.startFingerFluidBench();
  const draw = () => requested.shift()?.(performance.now());
  for (let frame = 0; frame < frames; frame += 1) draw();
  return { bench, solver, draw, element: id => pageDocument.getElementById(id), restore };
}

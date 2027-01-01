// The page's shared state: page state that modules outside index.html read, made importable for them. A name has
// one home. It lives here or in index.html, never as a copy in both, with one exception: state that is created once.
//
// A name is here only when a module outside the page reads it, and the change that brings its first reader adds it.
// State that only index.html uses stays there, and state that one feature's modules alone use belongs in that
// feature's own module.
//
// Who may import this module: index.html, modules under src/page/, capability files under src/workbench-host/ and
// wiring files under src/workbench-wiring/. Nothing else but tests. An experiment reaches the scene only through `host`.
//
// This module imports nothing and builds none of the state, so importing it drags nothing into a node test.
// It holds what the page gives it.
//
// Every name is an exported live binding: an importer reads the value this module holds at the moment of use,
// not the value at import. Read a name where it is used, and do not copy it into a variable that outlives the
// call. Until the page has supplied a value a name holds its starting value (undefined, or what the page
// started it at), so code that runs while a module is being imported must not use one.
//
// There are two kinds of name.
//
// Created once: a page constant, or a variable the page assigns exactly once during startup. index.html keeps
// the declaration and the assignment, and one line right after the object exists hands it over with
// publishStage({name}). Handing a name over a second time with a different value throws, because every module
// already using the first object would keep it. Each hand-over line in the page first tests that publishStage
// is a function: many tests run a slice of the page in a context of their own, where it is not defined, and
// the slice has to keep running there.
//
// Replaced while the page runs: the binding lives here and nowhere else. The page imports the name and
// assigns it only by calling its setter. The setter of `name` is `set` followed by the name with its first
// letter capitalised (volumePrototype, setVolumePrototype), and every exported function whose name starts
// with `set` is such a setter, so a tool can report who writes a name by looking for calls to it.
//
// tests/page-state-writes-contracts.mjs warns when a change breaks one of these rules (docs/testing.md, "Page state").
//
// The worker route (?scene_worker=1) never starts the page module, so nothing on that route loads this file.

// Page constants, handed over while the page module loads.
export let flameFeature, workingScene, waterFeature, sceneEnvironment, activeSceneStandIns;

// Assigned once during startup. The page declares these with no value.
export let scene, camera, controls;

// Replaced while the page runs. One home, here; the page writes through the setter.

// The page's WebGPU renderer. The page sets it when it is constructed, and again when a lost GPU device is recovered.
export let renderer;
export function setRenderer(value) { renderer = value; }

// The flame and smoke volume. The page builds it when a volume route starts, and clears and rebuilds it when a
// lost GPU device is recovered.
export let volumePrototype = null;
export function setVolumePrototype(value) { volumePrototype = value; }

// True while an agent's sub view takes its picture with the viewport camera; nothing else may move the camera then.
export let vantageCaptureHeld = false;
export function setVantageCaptureHeld(value) { vantageCaptureHeld = value; }

// How the viewport shows the scene: shading, quality, guides, overlays and the ids the viewer has hidden. A plain
// object that is never changed in place: each change is a new one from checkedViewportDisplay. The page sets the
// first one while its module loads.
export let viewportDisplay = null;
export function setViewportDisplay(value) { viewportDisplay = value; }

// The open scene's flame composition as its document records it: the preset, the flame route and the burner. Null when
// the scene has no composed flame field.
export let activeSceneComposition = null;
export function setActiveSceneComposition(value) { activeSceneComposition = value; }

// The groups of the coarse previews that stand in for a scene's objects while it loads. The previews themselves are in
// activeSceneStandIns.
export let coarseSceneGroups = [];
export function setCoarseSceneGroups(value) { coarseSceneGroups = value; }

// Created once: what publishStage accepts, and how it writes each binding.
const assign = {
  flameFeature(value) { flameFeature = value; },
  workingScene(value) { workingScene = value; },
  waterFeature(value) { waterFeature = value; },
  sceneEnvironment(value) { sceneEnvironment = value; },
  scene(value) { scene = value; },
  camera(value) { camera = value; },
  controls(value) { controls = value; },
  activeSceneStandIns(value) { activeSceneStandIns = value; },
};
const handedOver = new Map();

/** The created-once names, in the order of the hand-over lines in index.html's text. At run time the lines at the top
 * level of the page's module run first, then those inside functions. */
export const stageNames = Object.freeze(Object.keys(assign));

/** Hands the stage one or more of its objects, as publishStage({name}). Nothing is handed over if any name
 * in the call is refused: a name the stage does not hold, or one already handed over as a different value. */
export function publishStage(objects) {
  const entries = Object.entries(objects);
  for (const [name, value] of entries) {
    if (!Object.hasOwn(assign, name)) throw Error(`The stage holds no ${name}.`);
    if (handedOver.has(name) && !Object.is(handedOver.get(name), value)) {
      throw Error(`${name} was already handed to the stage as a different value. A name on the stage is created once; state that is replaced needs a setter in src/workbench-state/stage.mjs.`);
    }
  }
  for (const [name, value] of entries) { handedOver.set(name, value); assign[name](value); }
}

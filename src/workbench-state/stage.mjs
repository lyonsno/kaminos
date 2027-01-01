// The stage: the objects the page builds once at startup and that most of
// the page reads. The page module keeps its own variables of these names.
// initScene hands the same objects here once the last of them exists, and
// code outside the page imports them from this file under those names.
//
// An import reads the current value. A module that imports `scene` sees
// undefined until the page has published, and the scene from then on. The
// scene worker route never starts the page module, so nothing there loads
// this file, and the worker's own scene is not published here.
//
// renderer is not the same object forever. GPU device recovery builds a new
// one and assigns the page's variable from two callbacks inside initScene.
// Neither publishes here, so after a recovery this file still holds the
// renderer it was handed at startup. Nothing outside the page imports
// renderer from here yet; whatever first does has to publish it from both.
export let scene, camera, renderer, controls, transformControls, groundPlane;

const assign = {
  scene(value) { scene = value; },
  camera(value) { camera = value; },
  renderer(value) { renderer = value; },
  controls(value) { controls = value; },
  transformControls(value) { transformControls = value; },
  groundPlane(value) { groundPlane = value; },
};

/**
 * Hands the stage its objects, all of them or any of them. A name the stage
 * does not hold, or one handed over before the page assigned it, is an error
 * and publishes nothing.
 */
export function publishStage(objects) {
  const entries = Object.entries(objects);
  for (const [name, value] of entries) {
    if (!Object.hasOwn(assign, name)) throw Error(`The stage holds no ${name}.`);
    if (value === undefined) throw Error(`The stage was handed no ${name}.`);
  }
  for (const [name, value] of entries) assign[name](value);
}

import {
  BoxGeometry, Group, InstancedMesh, Matrix4, MeshBasicMaterial, Plane, Ray,
  Raycaster, Vector2, Vector3,
} from '../lib/three.core.js';
import {visibleSceneIntersections} from '../scene-visible-picking.mjs';
import {createDockOpening, openingRect} from '../dock-opening.mjs';
import {checkedPlace, initialPlace} from '../stockroom-place-state.mjs';
import {createPlaceView} from '../stockroom-place-view.mjs';

const COLORS = {outline: 0x58ffae, boards: 0xeec567, frame: 0xff5d42, supports: 0x44e9ff};
const FIRST_OUTLINE = [-.65, .11, .55, .59];

function makeGuides() {
  const root = new Group();
  root.name = 'Dock opening guides';
  root.userData.kaminosEditorHelper = true;
  root.matrixAutoUpdate = false;
  root.visible = false;
  const geometry = new BoxGeometry();
  const matrix = new Matrix4();
  const layers = Object.fromEntries(Object.keys(COLORS).map((name, i) => [name, {
    material: new MeshBasicMaterial({
      color: COLORS[name], opacity: name === 'outline' ? 1 : .7,
      transparent: true, depthTest: name === 'outline', depthWrite: false,
      toneMapped: false, wireframe: name === 'supports',
    }),
    order: name === 'outline' ? 30 : i + 20,
    mesh: null,
  }]));
  function set(name, boxes) {
    const layer = layers[name];
    if (!layer.mesh || layer.mesh.instanceMatrix.count < boxes.length) {
      if (layer.mesh) {
        layer.mesh.removeFromParent();
        layer.mesh.dispose();
      }
      const count = 2 ** Math.ceil(Math.log2(Math.max(1, boxes.length)));
      layer.mesh = new InstancedMesh(geometry, layer.material, count);
      layer.mesh.renderOrder = layer.order;
      layer.mesh.userData.kaminosEditorHelper = true;
      layer.mesh.frustumCulled = false;
      layer.mesh.raycast = () => {};
      root.add(layer.mesh);
    }
    layer.mesh.count = boxes.length;
    layer.mesh.visible = boxes.length > 0;
    boxes.forEach(({position, size}, i) => {
      matrix.makeScale(...size);
      matrix.setPosition(...position);
      layer.mesh.setMatrixAt(i, matrix);
    });
    layer.mesh.instanceMatrix.needsUpdate = true;
  }
  function update(rect, height, effect) {
    const [a, b, c, d] = rect;
    const bar = .025;
    const y = height + .021;
    set('outline', [
      {position: [(a + c) / 2, y, b], size: [c - a, bar, bar]},
      {position: [(a + c) / 2, y, d], size: [c - a, bar, bar]},
      {position: [a, y, (b + d) / 2], size: [bar, bar, d - b]},
      {position: [c, y, (b + d) / 2], size: [bar, bar, d - b]},
    ]);
    set('boards', effect?.removed.boards ?? []);
    set('frame', effect ? [...effect.removed.beams, ...effect.removed.supports] : []);
    set('supports', effect?.added.supports ?? []);
  }
  for (const name of Object.keys(layers)) set(name, []);
  return {root, update};
}

const inside = ([a, b, c, d], [x, z]) => x >= a && x <= c && z >= b && z <= d;
const postCount = items => items.filter(item => item.id.startsWith('post:')).length;
const touched = items => new Set(items.map(item => item.id)).size;
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function installOpening({host, session, asset, place, guides, view, record, seed}) {
  const document = host.controls.document;
  const window = document.defaultView;
  const canvas = host.scene.renderer().domElement;
  const viewport = canvas.parentElement;
  const listeners = new AbortController();
  const options = {capture: true, signal: listeners.signal};
  const raycaster = new Raycaster();
  const localRay = new Ray();
  const plane = new Plane(new Vector3(0, 1, 0), -place.height);
  const planner = createDockOpening(place);
  const navigation = host.scene.navigation();
  const cursor = canvas.style.cursor;
  let rect = seed ? [...seed] : null;
  let depth = 'frame';
  let current = null;
  let active = false;
  let toolbar;
  let toolLayout;
  let pointer = null;
  let pendingPick = null;
  let consumeClick = false;
  let syncPanel = () => {};

  const mounted = () => asset.root.parent && host.scene.objects().some(
    entry => entry.id === asset.id && entry.object === asset.root);
  const shown = () => {
    for (let node = asset.root; node; node = node.parent) if (!node.visible) return false;
    return true;
  };
  function read() {
    const available = mounted();
    return {
      target: available ? asset.id : null, active, depth,
      rect: available && rect ? [...rect] : null,
      result: available && current ? structuredClone(current) : null,
    };
  }
  const emit = action => {
    const effective = read();
    record({kind: 'dock-opening.' + action, phase: 'applied', target: effective.target, effective});
    return effective;
  };
  function syncPose() {
    guides.root.visible = Boolean(rect && mounted() && shown());
    if (!guides.root.visible) return;
    asset.root.updateWorldMatrix(true, false);
    guides.root.matrix.copy(asset.root.matrixWorld);
    guides.root.matrixWorldNeedsUpdate = true;
  }
  function refresh() {
    current = rect && mounted() ? planner.preview(rect, depth) : null;
    if (rect) guides.update(rect, place.height, current);
    syncPose();
    syncPanel();
    session.redraw();
  }
  function release() {
    const id = pointer.id;
    pointer = null;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  }
  function validateTarget() {
    if (!mounted() && rect) {
      if (pointer) release();
      rect = null;
      refresh();
    } else syncPose();
  }
  const unsubscribe = session.onFrame(validateTarget);

  function pointerPlane(event) {
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    asset.root.updateWorldMatrix(true, true);
    const camera = host.scene.camera();
    camera.updateMatrixWorld();
    raycaster.setFromCamera(new Vector2(2 * x - 1, 1 - 2 * y), camera);
    const inverse = asset.root.matrixWorld.clone().invert();
    const hit = localRay.copy(raycaster.ray).applyMatrix4(inverse).intersectPlane(plane, new Vector3());
    return hit && [hit.x, hit.z];
  }
  function canTakePoint(point, moving) {
    const roots = host.scene.objects().map(entry => entry.object).filter(Boolean);
    for (const root of roots) root.updateWorldMatrix(true, true);
    const hits = visibleSceneIntersections({
      roots, raycaster, camera: host.scene.camera(), viewport: canvas.getBoundingClientRect(),
    });
    const deckPoint = asset.root.localToWorld(new Vector3(point[0], place.height, point[1]));
    const distance = raycaster.ray.origin.distanceTo(deckPoint);
    function accepts([first]) {
      if (first && first.distance < distance - .001) return false;
      if (moving) return true; // The outline can span gaps between boards.
      return first?.object.userData.members?.[first.instanceId]?.startsWith('board:') &&
        view.hostTargets().includes(first.object) &&
        Math.abs(asset.root.worldToLocal(first.point.clone()).y - place.height) < .001;
    }
    return Array.isArray(hits) ? accepts(hits) : hits.then(accepts);
  }

  function consume(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function cancel() {
    rect = pointer.before;
    release();
    refresh();
  }
  function canBegin() {
    return active && !pointer && mounted() && shown() &&
      !window.kaminosSceneEdits?.state().active && !navigation.state().gesture;
  }
  function takePress(press) {
    canvas.setPointerCapture(press.id);
    pointer = press;
    consumeClick = true;
  }
  // Let native selection receive the press while an asynchronous hit is undecided.
  // Acquisition is valid only for the same still-held press and the same draft.
  window.addEventListener('pointermove', event => {
    if (pendingPick?.id !== event.pointerId) return;
    if (event.buttons !== 1) pendingPick = null;
    else pendingPick.latest = event;
  }, options);
  function forgetPress(event) {
    if (pendingPick?.id === event.pointerId) pendingPick = null;
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    window.addEventListener(type, forgetPress, options);
  }
  window.addEventListener('blur', () => { pendingPick = null; }, options);
  canvas.addEventListener('pointerdown', event => {
    pendingPick = null;
    if (event.button === 0 && !pointer) consumeClick = false;
    if (!canBegin() || event.target !== canvas || event.button !== 0 ||
        event.altKey || event.shiftKey || event.ctrlKey || event.metaKey) return;
    const point = pointerPlane(event);
    if (!point) return;
    const moving = rect && inside(rect, point);
    const press = {id: event.pointerId, start: point, before: rect, moving};
    const decision = canTakePoint(point, moving);
    if (decision?.then) {
      pendingPick = press;
      decision.then(accepted => {
        if (pendingPick !== press) return;
        pendingPick = null;
        if (!accepted || !canBegin() || rect !== press.before) return;
        takePress(press);
        if (press.latest) track(press.latest);
      }).catch(error => {
        if (pendingPick === press) pendingPick = null;
        console.warn('Dock opening pick failed', error);
      });
    } else if (decision) {
      takePress(press);
      consume(event);
    }
  }, {signal: listeners.signal});
  function track(event) {
    if (!mounted() || !shown()) {
      cancel();
      return;
    }
    const point = pointerPlane(event);
    if (!point) return;
    if (pointer.moving) {
      const dx = point[0] - pointer.start[0];
      const dz = point[1] - pointer.start[1];
      rect = pointer.before.map((value, i) => value + (i % 2 ? dz : dx));
    } else {
      rect = openingRect(pointer.start, point);
    }
    refresh();
  }
  viewport.addEventListener('pointermove', event => {
    if (pointer?.id !== event.pointerId) return;
    consume(event);
    track(event);
  }, options);
  viewport.addEventListener('pointerup', event => {
    if (pointer?.id !== event.pointerId) return;
    consume(event);
    track(event);
    if (!pointer) return;
    if (!pointer.moving && !current) {
      cancel();
      return;
    }
    release();
    emit('outline');
  }, options);
  for (const type of ['pointercancel', 'lostpointercapture']) {
    viewport.addEventListener(type, event => {
      if (pointer?.id === event.pointerId) cancel();
    }, options);
  }
  viewport.addEventListener('click', event => {
    if (event.target !== canvas || !consumeClick) return;
    consumeClick = false;
    consume(event);
  }, options);
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' && event.key.toLowerCase() !== 'o') return;
    if (event.defaultPrevented || event.isComposing || event.repeat ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        event.target?.closest?.('input, textarea, select, [contenteditable], [role="dialog"], dialog') ||
        [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].some(node => node.getClientRects().length) ||
        window.kaminosSceneEdits?.state().active || navigation.state().gesture) return;
    const overTool = canvas.matches(':hover') || toolbar?.matches(':hover, :focus-within') || document.activeElement === canvas;
    if (event.key.toLowerCase() === 'o' && overTool && !pointer && mounted() && shown()) {
      consume(event);
      operations.setActive(!active);
    } else if (event.key === 'Escape' && active && (pointer || overTool)) {
      consume(event);
      if (pointer) cancel();
      else operations.setActive(false);
    }
  }, options);

  const operations = {
    setDepth(value) {
      if (!['boards', 'frame'].includes(value)) throw new Error('Choose an opening depth');
      depth = value;
      refresh();
      return emit('depth');
    },
    setOutline(value) {
      if (!mounted()) throw new Error('The dock is unavailable');
      planner.preview(value, depth);
      rect = [...value];
      refresh();
      return emit('outline');
    },
    setActive(value) {
      pendingPick = null;
      if (pointer) cancel();
      active = Boolean(value);
      canvas.style.cursor = active ? 'crosshair' : cursor;
      syncPanel();
      return emit('tool');
    },
    clear() {
      pendingPick = null;
      if (pointer) cancel();
      rect = null;
      refresh();
      return emit('clear');
    },
  };
  refresh();
  return {
    read, operations,
    mount({root, invoke}) {
      toolbar = document.createElement('div');
      toolbar.dataset.sceneOwnerOverlay = '';
      toolbar.setAttribute('role', 'toolbar');
      toolbar.setAttribute('aria-label', 'Dock opening tools');
      toolbar.style.cssText = 'position:absolute;left:8px;right:auto;max-width:calc(100% - 16px);z-index:6;padding:5px 7px;background:#202629f5;border:1px solid #56605e;border-radius:6px;color:#edf1ee;font:12px system-ui;';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:4px;align-items:center;flex-wrap:wrap';
      const notes = document.createElement('div');
      notes.style.cssText = 'margin:4px 3px 1px;color:#c4d0cb';
      toolbar.append(row, notes);
      viewport.append(toolbar);
      const header = document.getElementById('authoring-viewport-tools');
      const layout = () => {
        const top = viewport.getBoundingClientRect().top;
        toolbar.style.top = Math.max(8, (header?.getBoundingClientRect().bottom ?? top) - top + 7) + 'px';
      };
      toolLayout = new ResizeObserver(layout);
      if (header) toolLayout.observe(header);
      toolLayout.observe(viewport);
      layout();
      const status = document.createElement('p');
      status.setAttribute('role', 'status');
      function button(label, action, value) {
        const node = document.createElement('button');
        node.type = 'button';
        node.className = 'btn';
        node.textContent = label;
        node.onclick = () => invoke(action, value()).catch(error => {status.textContent = error.message;});
        row.append(node);
        return node;
      }
      const select = button('Select', 'setActive', () => false);
      const tool = button('Draw opening', 'setActive', () => true);
      tool.title = 'Draw or move an opening (O)';
      tool.setAttribute('aria-keyshortcuts', 'O');
      const shortcut = document.createElement('kbd');
      shortcut.textContent = 'O';
      shortcut.setAttribute('aria-hidden', 'true');
      shortcut.style.cssText = 'margin-left:5px;opacity:.68';
      tool.append(shortcut);
      const boards = button('Deck boards', 'setDepth', () => 'boards');
      const frame = button('Through frame', 'setDepth', () => 'frame');
      const clear = button('Clear outline', 'clear', () => undefined);
      root.append(status);
      syncPanel = () => {
        for (const [node, on] of [[select, !active], [tool, active], [boards, depth === 'boards'], [frame, depth === 'frame']]) {
          node.classList.toggle('active', on);
          node.setAttribute('aria-pressed', String(on));
        }
        for (const node of [boards, frame, clear]) node.hidden = !active;
        clear.disabled = !rect;
        notes.hidden = !active;
        notes.textContent = active
          ? 'Drag on deck to draw · Drag inside to move · Esc to Select'
          : 'Use the ordinary viewport tools to inspect or place the dock.';
        if (!mounted()) {
          status.textContent = 'Dock removed.';
        } else if (!current) {
          status.textContent = rect ? 'Make the outline wider than 8 cm on both axes.' : 'Draw an outline to see what would change.';
        } else {
          const {removed, added} = current;
          status.textContent = [
            `${count(touched(removed.boards), 'plank')} in gold`,
            `red framing shows ${count(touched(removed.beams), 'beam')} cut and ${count(postCount(removed.supports), 'post')} replaced`,
            `${count(postCount(added.supports), 'proposed post')} in cyan`,
          ].join(' · ');
        }
      };
      syncPanel();
      const chooser = root.closest('.owner-experiment-entry')?.querySelector('select');
      if (chooser && document.activeElement === chooser) select.focus({preventScroll: true});
    },
    dispose() {
      pendingPick = null;
      if (pointer) release();
      toolLayout?.disconnect();
      toolbar?.remove();
      listeners.abort();
      unsubscribe();
      guides.root.visible = false;
      canvas.style.cursor = cursor;
    },
  };
}

export default {
  id: 'dock-opening',
  title: 'Dock opening',
  async create({host, inputs = {}, record}) {
    const place = checkedPlace({...initialPlace(), ...inputs.place, realization: 'deck'});
    const seed = inputs.outline ?? (inputs.place ? null : FIRST_OUTLINE);
    if (seed) createDockOpening(place).preview(seed, 'frame');
    const session = await host.scene.open();
    const view = createPlaceView({showRegionGuides: false, showInsert: place.insert.fitted});
    let controls;
    const priorGI = host.rendering.readGI().resolutionScale;
    async function dispose() {
      controls?.dispose();
      view.dispose();
      if (host.rendering.readGI().resolutionScale === .2) host.rendering.gi({resolutionScale: priorGI});
      await session.dispose();
    }
    try {
      view.root.name = 'Stockroom dock';
      view.update(place);
      const asset = await session.attach(view.root, {
        owned: true, metadata: {label: view.root.name, source: 'study:dock-opening'},
      });
      const guides = makeGuides();
      await session.attach(guides.root, {owned: true, presentation: true});
      controls = installOpening({host, session, asset, place, guides, view, record, seed});
      host.rendering.gi({resolutionScale:.2});
      host.controls.document.defaultView.kaminosSelection.clear();
      session.setView({position: [4.8, 4.4, 5.3], target: [-.2, .72, 0], fov: 43});
      return {...controls, dispose};
    } catch (error) {
      await dispose();
      throw error;
    }
  },
};

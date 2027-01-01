import {installRelativeNumberDrag, installSceneControlHistory} from './scene-control-history.mjs';

// The experiment and the authored object share the same units and gestures.
// Only the latter owns scene history. Keep one pending sample per drag.
export function mountMasonryFields(panel, {read, write, history, locked}) {
  const document = panel.ownerDocument, win = document.defaultView;
  const fields = new Map(), bindings = [];
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  function sync() {
    const root = read();
    panel.hidden = !root;
    if (!root) return;
    const recipe = root.userData.masonry;
    const blocked = Boolean(locked?.());
    fields.get('width').min = String(recipe.opening + .72);
    fields.get('opening').max = String(recipe.width - .72);
    for (const [key, input] of fields) {
      input.disabled = blocked;
      if (!input.hasAttribute('data-number-drag-active') && (document.activeElement !== input || input.readOnly)) {
        input.value = String(recipe[key]);
      }
    }
    status.textContent = blocked ? 'Masonry size locked by assigned materials' : stoneCount(root) + ' stones';
  }
  function fail(error) {
    sync();
    status.textContent = error.message;
  }
  for (const [key, title, step] of [
    ['opening', 'Opening (m)', .01], ['width', 'Wall width (m)', .01],
    ['courses', 'Clear courses', .1], ['returnLength', 'Left return (m)', .01],
  ]) {
    const row = document.createElement('label'), grip = document.createElement('span');
    row.style.cssText = 'display:grid;grid-template-columns:1fr 42%;align-items:center;gap:6px;margin-bottom:6px';
    grip.textContent = title;
    const input = document.createElement('input');
    input.type = 'number'; input.step = key === 'courses' ? '1' : 'any';
    input.className = 'transform-input'; input.min = key === 'courses' ? '1' : '0';
    input.setAttribute('aria-label', title);
    fields.set(key, input);
    row.append(grip, input); panel.append(row);
    let frame, before, typing, pending, running = false;
    function cancelFrame() {
      if (frame) win.cancelAnimationFrame(frame);
      frame = undefined;
    }
    function apply(value) {
      const root = read();
      if (!root || !Number.isFinite(value)) return;
      if (running) {pending = value; return;}
      if (root.userData.masonry[key] === value) return;
      try {
        const result = write({[key]: value});
        if (result?.then) {
          running = true;
          result.catch(fail).finally(() => {
            running = false;
            const last = pending; pending = undefined;
            if (last !== undefined) apply(last);
          });
        }
      } catch (error) {fail(error);}
    }
    input.addEventListener('input', () => {
      if (!input.readOnly) {
        if (history) apply(input.valueAsNumber);
      } else if (!frame) {
        frame = win.requestAnimationFrame(() => {frame = undefined; apply(input.valueAsNumber);});
      }
    });
    input.addEventListener('change', () => {cancelFrame(); apply(input.valueAsNumber);});
    input.addEventListener('focus', () => {typing = read()?.userData.masonry[key];});
    input.addEventListener('pointercancel', () => {
      cancelFrame();
      if (!history) apply(before ?? typing);
      input.value = String(before ?? typing ?? '');
    });
    if (history) {
      const session = installSceneControlHistory({controls: [input], ...history, label: 'Edit masonry', onError: fail});
      history.own(session);
    } else {
      input.addEventListener('keydown', event => {if (event.key === 'Enter') input.blur();});
    }
    input.addEventListener('blur', sync);
    const scrub = installRelativeNumberDrag({input, grip, step,
      snap: key === 'courses' ? Math.round : n => n < .12 ? 0 : +n.toFixed(3),
      onStart() {before = read()?.userData.masonry[key];},
      onEnd() {before = undefined;},
    });
    if (history) history.edits.subscribe(state => {
      if (!state.active) {cancelFrame(); scrub.stop();}
    });
    bindings.push(() => {cancelFrame(); pending = undefined; scrub.dispose();});
  }
  panel.append(status);
  sync();
  return {sync, fail, dispose: () => bindings.forEach(stop => stop())};
}

export function stoneCount(root) {
  return root.children.filter(piece => piece.userData.run).length + (root.getObjectByName('Sill')?.children.length ?? 0);
}

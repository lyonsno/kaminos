import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {buildMasonry, dimensions, stones} from '../src/stockroom-masonry.mjs';
import {disposeOwnedSceneTree} from '../src/workbench-scene-host.mjs';

async function loadStone(stone) {
  const url = '/api/read?' + new URLSearchParams({root: 'greenroom', path: stone.path});
  const response = await fetch(url);
  if (!response.ok) throw Error('Bedded stone HTTP ' + response.status + ': ' + stone.path);
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash, n => n.toString(16).padStart(2, '0')).join('') !== stone.sha256) {
    throw Error('Bedded stone differs from the accepted bake: ' + stone.path);
  }
  return (await new GLTFLoader().parseAsync(bytes, '')).scene.children[0];
}

export default {
  id: 'stockroom-masonry',
  title: 'Stockroom masonry',
  async create({host, inputs, record, updateInputs}) {
    const initial = dimensions(inputs);
    const session = await host.scene.open();
    const grips = [], sources = [];
    let root, asset, sync = () => {};
    try {
      for (const stone of stones) sources.push(await loadStone(stone));
      root = buildMasonry(sources, initial);
      const fresh = host.scene.objects().every(row => ['flame-emitter', 'simulation-domain'].includes(row.type));
      root.position.y = host.scene.ground().height + .16;
      asset = await session.attach(root, {owned: true, metadata: {
        label: 'Stockroom masonry', source: 'stockroom-masonry:' + stones.map(s => s.sha256).join(','), type: 'experiment',
      }});
      if (fresh) {
        session.setView({position: [2.6, 1.85, 5.1], target: [0, 1.28, 0]});
        host.scene.frame([root]);
      }
    } catch (error) {
      if (root && !asset) disposeOwnedSceneTree(root, sources);
      for (const source of sources) disposeOwnedSceneTree(source, []);
      await session.dispose();
      throw error;
    }
    const read = () => ({
      objectId: asset.id, dimensions: {...root.userData.masonry}, stock: [...root.userData.stock],
      stones: root.children.filter(piece => piece.userData.run).length + (root.getObjectByName('Sill')?.children.length ?? 0),
    });
    const operations = {
      resize(requested) {
        if (!host.scene.objects().some(row => row.object === root)) throw Error('Masonry is no longer in the scene');
        const next = buildMasonry(sources, {...root.userData.masonry, ...requested});
        // Retain the scene object, including its editable pose, across a rebond.
        disposeOwnedSceneTree(root, sources);
        root.clear();
        for (const child of [...next.children]) root.add(child);
        root.name = next.name;
        root.userData.masonry = next.userData.masonry;
        host.scene.refreshPresentation(asset);
        const effective = read();
        sync();
        updateInputs({...effective.dimensions});
        record({kind: 'stockroom-masonry.resize', phase: 'applied', target: asset.id, requested, effective});
        return effective;
      },
      frame() {
        host.scene.select(asset.id);
        host.scene.frame([root]);
        return session.readView();
      },
    };
    return {
      read, operations,
      mount({root: panel, document, invoke}) {
        const fields = new Map();
        const status = document.createElement('div');
        status.setAttribute('role', 'status');
        sync = () => {
          const {dimensions: recipe, stones} = read();
          for (const [key, input] of fields) {
            if (document.activeElement !== input || input.readOnly) input.value = String(recipe[key]);
          }
          fields.get('width').min = String(recipe.opening + .72);
          fields.get('opening').max = String(recipe.width - .72);
          status.textContent = stones + ' stones';
        };
        const fail = error => {sync(); status.textContent = error.message;};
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
          let before;
          const change = value => invoke('resize', {[key]: value}).catch(fail);
          input.addEventListener('input', () => {
            if (input.readOnly) change(input.valueAsNumber);
          });
          input.addEventListener('change', () => {
            if (!input.readOnly && input.value) change(input.valueAsNumber);
          });
          input.addEventListener('keydown', event => {if (event.key === 'Enter') input.blur();});
          input.addEventListener('blur', sync);
          input.addEventListener('pointercancel', () => {
            if (input.classList.contains('scrubbing')) return;
            if (before !== undefined) change(before);
            input.value = String(root.userData.masonry[key]);
          });
          grips.push(host.controls.installNumberDrag({input, grip, step,
            snap: key === 'courses' ? Math.round : n => n < .12 ? 0 : +n.toFixed(3),
            onStart() {before = root.userData.masonry[key];},
            onEnd() {before = undefined;},
          }));
          row.append(grip, input); panel.append(row);
        }
        const frame = document.createElement('button');
        frame.type = 'button'; frame.textContent = 'Frame masonry';
        frame.onclick = () => invoke('frame').catch(fail);
        panel.append(frame, status);
        sync();
      },
      async dispose() {
        for (const grip of grips) grip.dispose();
        for (const source of sources) disposeOwnedSceneTree(source, [root]);
        await session.dispose();
      },
    };
  },
};

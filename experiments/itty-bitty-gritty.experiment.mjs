import {DirectionalLight, Group, InstancedMesh, Matrix4, MeshStandardMaterial, SphereGeometry} from '../lib/three.core.js';
import {captureSpheres, gritWindows, validateGritCaptures, windowSurfaceHeight} from './grit-surface-captures.mjs';

const stateLabels = {control: 'Loose · gravity only', unloaded: 'Pressed · tool lifted', dragged: 'Later press and drag'};
const displayScale = 1000;

export default {
  id: 'itty-bitty-gritty',
  title: 'Itty Bitty Gritty Committee · physical surfaces',
  async create({host, inputs = {}, record, updateInputs}) {
    const response = await fetch(new URL('./fixtures/grit-surface-captures.json', import.meta.url));
    if (!response.ok) throw Error('Physical surface captures could not be loaded');
    const data = validateGritCaptures(await response.json());
    let settings = {state: 'unloaded', window: 'worked', alignHeight: true, minerals: true,
      azimuth: 40, elevation: 30, ...inputs};
    function validate(next) {
      if (!Object.hasOwn(stateLabels, next.state) || !Object.hasOwn(gritWindows, next.window)) {
        throw Error('Choose a captured state and inspection window');
      }
      if (typeof next.alignHeight !== 'boolean' || typeof next.minerals !== 'boolean' ||
          !Number.isFinite(next.azimuth) || !Number.isFinite(next.elevation) ||
          next.elevation <= 0 || next.elevation >= 90) throw Error('Invalid surface inspection settings');
      return next;
    }
    settings = validate(settings);
    const session = await host.scene.open();
    const root = new Group();
    root.name = 'Captured Grist bed · 1 unit = 1 mm';
    const geometry = new SphereGeometry(1, 32, 20);
    const matrixMaterial = new MeshStandardMaterial({color: 0xbcb5a5, roughness: 1, metalness: 0});
    const mineralMaterial = new MeshStandardMaterial({color: 0x77736b, roughness: 1, metalness: 0});
    const surfaces = new Map(), means = new Map();
    const transform = new Matrix4();
    for (const name of Object.keys(stateLabels)) {
      const group = new Group(), spheres = captureSpheres(data, name);
      group.name = stateLabels[name];
      for (const mineral of [false, true]) {
        const selected = spheres.filter(s => s.mineral === mineral);
        const mesh = new InstancedMesh(geometry, mineral ? mineralMaterial : matrixMaterial, selected.length);
        mesh.name = mineral ? 'Captured mineral lobes' : 'Captured matrix aggregates';
        mesh.userData.minerals = mineral;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        for (const [index, sphere] of selected.entries()) {
          const radius = sphere.radius * displayScale;
          transform.makeScale(radius, radius, radius);
          transform.setPosition(sphere.x * displayScale, sphere.y * displayScale, sphere.z * displayScale);
          mesh.setMatrixAt(index, transform);
        }
        mesh.computeBoundingBox();
        mesh.computeBoundingSphere();
        group.add(mesh);
      }
      const matrix = spheres.filter(s => !s.mineral);
      means.set(name, Object.fromEntries(Object.entries(gritWindows)
        .map(([key, window]) => [key, windowSurfaceHeight(matrix, window)])));
      root.add(group);
      surfaces.set(name, group);
    }
    const lightRoot = new Group();
    lightRoot.name = 'Inspection key light';
    const key = new DirectionalLight(0xffffff, 3);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, {left: -18, right: 18, top: 18, bottom: -18, near: 0.1, far: 100});
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.bias = -0.00002;
    key.shadow.normalBias = 0.01;
    lightRoot.add(key, key.target);
    let asset, sync = () => {};
    const height = () => means.get(settings.state)[settings.window] * displayScale;
    const apply = () => {
      const window = gritWindows[settings.window];
      root.position.set(-window.x * displayScale, settings.alignHeight ? -height() : 0, -window.z * displayScale);
      for (const [name, group] of surfaces) {
        group.visible = name === settings.state;
        for (const mesh of group.children) mesh.visible = !mesh.userData.minerals || settings.minerals;
      }
      const azimuth = settings.azimuth * Math.PI / 180, elevation = settings.elevation * Math.PI / 180;
      const target = settings.alignHeight ? 0 : height();
      key.target.position.set(0, target, 0);
      key.position.set(40 * Math.sin(azimuth) * Math.cos(elevation),
        target + 40 * Math.sin(elevation), 40 * Math.cos(azimuth) * Math.cos(elevation));
      key.target.updateMatrixWorld(true);
      root.updateMatrixWorld(true);
      session.redraw();
    };
    const read = () => ({...settings, source: data.source, route: data.route,
      capture: data.states[settings.state].capture, captureSha256: data.states[settings.state].sha256,
      physicalSteps: data.states[settings.state].physicalSteps, matrixCount: data.matrixCount,
      mineralCount: settings.minerals ? data.mineralCount : 0, displayScale,
      surfaceHeightMetres: height() / displayScale, objectId: asset?.id,
      matchedPress: settings.state !== 'dragged', view: session.readView()});
    const frame = () => {
      const span = Math.max(gritWindows[settings.window].width, gritWindows[settings.window].depth) * displayScale;
      const y = settings.alignHeight ? 0 : height();
      session.setView({position: [span * 0.65, y + span * 1.0, span * 1.2], target: [0, y, 0], fov: 32});
      return read();
    };
    try {
      await session.attach(lightRoot, {owned: true, metadata: {label: lightRoot.name,
        source: 'itty-bitty-gritty:inspection-light', type: 'experiment'}});
      asset = await session.attach(root, {owned: true, metadata: {label: root.name,
        source: 'capture:grist-compaction/' + data.source.commit, type: 'experiment'}});
      apply();
      frame();
    } catch (error) {
      await session.dispose();
      geometry.dispose(); matrixMaterial.dispose(); mineralMaterial.dispose();
      throw error;
    }
    const operations = {
      configure(changes) {
        for (const key of Object.keys(changes)) {
          if (!Object.hasOwn(settings, key)) throw Error('Unknown inspection setting ' + key);
        }
        const previousWindow = settings.window;
        settings = validate({...settings, ...changes});
        apply();
        if (previousWindow !== settings.window) frame();
        sync();
        updateInputs({...settings});
        const effective = read();
        record({kind: 'grit-surfaces.configure', phase: 'applied', target: asset.id,
          requested: {...changes}, effective});
        return effective;
      },
      frame() {
        const result = frame();
        record({kind: 'grit-surfaces.frame', phase: 'applied', target: asset.id, effective: result});
        return result;
      },
    };
    const disposers = [];
    return {
      read, operations, snapshotInputs: () => ({...settings}),
      mount({root: panel, document, invoke}) {
        const controls = new Map();
        const status = document.createElement('p');
        status.setAttribute('role', 'status');
        const error = reason => {status.textContent = reason.message;};
        const change = (key, value) => invoke('configure', {[key]: value}).catch(error);
        function row(labelText, input) {
          const row = document.createElement('label');
          row.style.cssText = 'display:flex;align-items:center;gap:10px;margin:10px 0';
          const label = document.createElement('span');
          label.textContent = labelText;
          label.style.minWidth = '120px';
          input.style.flex = '1';
          input.setAttribute('aria-label', labelText);
          row.append(label, input); panel.append(row);
          return label;
        }
        for (const [key, label, options] of [['state', 'Physical state', stateLabels],
          ['window', 'Inspect', Object.fromEntries(Object.entries(gritWindows).map(([k, v]) => [k, v.label]))]]) {
          const select = document.createElement('select');
          for (const [value, text] of Object.entries(options)) select.add(new Option(text, value));
          select.onchange = () => change(key, select.value);
          row(label, select); controls.set(key, select);
        }
        for (const [key, label] of [['azimuth', 'Light azimuth'], ['elevation', 'Light elevation']]) {
          const input = document.createElement('input');
          input.type = 'number'; input.step = 'any'; input.className = 'transform-input';
          if (key === 'elevation') {input.min = '1'; input.max = '89';}
          input.oninput = () => {if (input.value.trim() && Number.isFinite(input.valueAsNumber)) change(key, input.valueAsNumber);};
          input.onblur = () => sync();
          const grip = row(label, input);
          disposers.push(host.controls.installNumberDrag({input, grip, step: 1}));
          controls.set(key, input);
        }
        for (const [key, label] of [['alignHeight', 'Align mean height'], ['minerals', 'Show inclusions']]) {
          const input = document.createElement('input'); input.type = 'checkbox';
          input.onchange = () => change(key, input.checked);
          row(label, input); controls.set(key, input);
        }
        const button = document.createElement('button'); button.textContent = 'Frame surface';
        button.onclick = () => invoke('frame').catch(error); panel.append(button, status);
        const explanation = document.createElement('p');
        explanation.textContent = 'Saved physical grains in millimetres. Switch states at the same camera pose, orbit, and drag the light angles. The matched press pair is at 108 steps. The later drag is at 284 steps.';
        panel.append(explanation);
        sync = () => {
          for (const [key, control] of controls) {
            if (control.type === 'checkbox') control.checked = settings[key];
            else if (document.activeElement !== control || control.readOnly) control.value = settings[key];
          }
          status.textContent = `${data.matrixCount.toLocaleString()} matrix aggregates · ${data.states[settings.state].physicalSteps} physical steps` +
            (settings.state === 'dragged' ? ' · later trajectory, age-matched control unavailable' : ' · matched press comparison');
        };
        sync();
      },
      async dispose() {
        for (const controller of disposers) controller?.dispose();
        await session.dispose();
        for (const group of surfaces.values()) for (const mesh of group.children) mesh.dispose();
        geometry.dispose(); matrixMaterial.dispose(); mineralMaterial.dispose();
        key.dispose();
      },
    };
  },
};

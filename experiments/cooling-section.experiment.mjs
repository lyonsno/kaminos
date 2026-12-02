import { BoxGeometry, Group, Mesh, MeshStandardMaterial, StorageBufferAttribute } from '../lib/three.webgpu.js';
import { uniform } from '../lib/three.tsl.js';
import { createCoolingSection, sectionConfig, SECTION_STEP } from './cooling-section/section-solver.mjs';
import { sectionSurface } from './cooling-section/section-display.mjs';

const DISPLAY_WIDTH = 8;
function requireOptions(value) {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) {
    throw Error('Cooling section options must be an object');
  }
}

export default {
  id: 'cooling-section',
  title: 'Cooling section',
  async create({ host, inputs = {}, record, updateInputs }) {
    const initialOptions = { ...inputs.material };
    const initial = sectionConfig(initialOptions);
    const session = await host.scene.open();
    const renderer = host.scene.renderer();
    const device = renderer?.backend?.device;
    if (!device) {
      await session.dispose();
      throw Error('Cooling section requires the shared WebGPU renderer');
    }

    const root = new Group();
    root.name = 'Cooling section';
    root.position.y = host.scene.ground().height + .28;
    const temperature = uniform(1);
    let options = initialOptions;
    let state, object, pending, error, gpuError, stop, button, status, display, debounce;
    let playing = false;
    let disposed = false;
    let draft = {};
    const fields = [];

    const read = () => ({
      ...state.solver.read(), objectId: object?.id, playing, pending: !!pending, error: gpuError ?? error,
      display: temperature.value ? 'temperature' : 'stone',
    });
    function sync() {
      if (button) button.textContent = playing ? 'Pause' : 'Run';
      if (display) display.value = read().display;
      if (status) {
        const { frontDepth, config, steps } = read();
        status.textContent = gpuError ?? error ?? (pending && !playing ? 'Updating section…' :
          `Front depth ${frontDepth.toFixed(2)} / ${config.depth} · ${steps} steps`);
      }
      for (const [input, key] of fields) {
        if (input.ownerDocument.activeElement !== input && !(key in draft)) {
          input.value = String(state.solver.config[key]);
        }
      }
    }
    function release(value) {
      if (!value) return;
      root.remove(value.face, value.back);
      value.solver.dispose();
      renderer._attributes.delete(value.attribute);
      for (const mesh of [value.face, value.back]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
    async function build(config, recipe) {
      const count = config.count;
      if (count * 16 > Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize)) {
        throw Error('Cooling section exceeds device allocation limits');
      }
      const width = DISPLAY_WIDTH;
      const height = width * config.depth / config.width;
      const attribute = new StorageBufferAttribute(new Float32Array(count * 4), 4);
      attribute.name = 'Cooling section state';
      let solver, face, back;
      try {
        renderer._attributes.update(attribute, 3);
        solver = await createCoolingSection({ device, options: recipe, pointBuffer: renderer.backend.get(attribute).buffer });
        face = sectionSurface(config, attribute, width, height, temperature);
        face.position.y = height / 2;
        back = new Mesh(new BoxGeometry(width + .06, height + .06, .22),
          new MeshStandardMaterial({ color: 0x252d32, roughness: .84 }));
        back.position.set(0, height / 2, -.112);
      } catch (cause) {
        solver?.dispose();
        renderer._attributes.delete(attribute);
        for (const mesh of [face, back]) {
          mesh?.geometry.dispose();
          mesh?.material.dispose();
        }
        throw cause;
      }
      release(state);
      state = { solver, attribute, face, back, height };
      root.add(back, face);
      session.redraw();
    }
    async function exclusive(work) {
      while (pending) await pending.catch(() => {});
      if (disposed) throw Error('Cooling section disposed');
      pending = Promise.resolve().then(work);
      sync();
      try {
        const result = await pending;
        error = null;
        return result;
      } catch (cause) {
        error = cause.message;
        playing = false;
        throw cause;
      } finally {
        pending = null;
        sync();
        session.redraw();
      }
    }
    const operations = {
      read,
      frame() {
        const centerY = root.position.y + state.height / 2;
        const canvas = renderer.domElement;
        const aspect = canvas.clientWidth > 0 && canvas.clientHeight > 0
          ? canvas.clientWidth / canvas.clientHeight : 1;
        const cameraDistance = Math.max(DISPLAY_WIDTH / aspect, state.height) * 1.74;
        return session.setView({ position: [.6, centerY + .42, cameraDistance],
          target: [0, centerY, 0] });
      },
      play(value) {
        if (typeof value !== 'boolean') throw Error('Boolean playback required');
        if (value && (gpuError ?? state.solver.read().fault)) throw Error(gpuError ?? state.solver.read().fault);
        playing = value;
        sync();
        session.redraw();
        return read();
      },
      async advance(args = {}) {
        requireOptions(args);
        await exclusive(() => {
          if (gpuError) throw Error(gpuError);
          return state.solver.advance(args.steps ?? 1);
        });
        return read();
      },
      async reset() {
        playing = false;
        await exclusive(async () => {
          await state.solver.reset();
          gpuError = null;
        });
        record({ kind: 'cooling-section.reset', effective: state.solver.read() });
        return read();
      },
      async setOptions(patch) {
        requireOptions(patch);
        playing = false;
        await exclusive(async () => {
          const recipe = { ...options, ...patch };
          const config = sectionConfig(recipe);
          faceSettings(config);
          const reshape = config.width !== state.solver.config.width || config.depth !== state.solver.config.depth;
          await build(config, recipe);
          gpuError = null;
          options = recipe;
          if (reshape) operations.frame();
          updateInputs?.({ material: options });
          record({ kind: 'cooling-section.configure', effective: state.solver.read() });
        });
        return read();
      },
      display(value) {
        if (value !== 'temperature' && value !== 'stone') throw Error('Unknown cooling section view');
        temperature.value = value === 'temperature' ? 1 : 0;
        sync();
        session.redraw();
        return read();
      },
      async snapshot() {
        playing = false;
        const result = await exclusive(() => state.solver.snapshot());
        return { ...result, points: Array.from(result.points) };
      },
    };
    function faceSettings(config) {
      if (!Number.isFinite(DISPLAY_WIDTH * config.depth / config.width)) throw Error('Cannot frame section');
    }
    const handleGpuError = event => {
      gpuError = event.error.message;
      playing = false;
      if (state) sync();
    };
    device.addEventListener('uncapturederror', handleGpuError);
    try {
      faceSettings(initial);
      await build(initial, options);
      object = await session.attach(root, { owned: true, metadata: { label: root.name, source: 'cooling-section:lattice', type: 'experiment' } });
      await operations.frame();
      stop = session.onFrame(() => {
        if (!playing || pending || disposed) return;
        const { frontDepth, config } = state.solver.read();
        if (frontDepth >= config.depth) {
          playing = false;
          sync();
          return;
        }
        const left = Math.ceil((config.depth - frontDepth) / (SECTION_STEP * config.frontSpeed));
        operations.advance({ steps: Math.min(3, left) }).catch(() => {});
      });
    } catch (cause) {
      device.removeEventListener('uncapturederror', handleGpuError);
      release(state);
      await session.dispose();
      throw cause;
    }
    const controls = [];
    return {
      read, operations,
      mount({ root: panel, document, invoke }) {
        const label = document.createElement('p');
        label.textContent = 'Watch the crack tips against the moving cooling band. Editing a setting restarts the section.';
        panel.append(label);
        const addButton = (label, name, argument) => {
          const element = document.createElement('button');
          element.textContent = label;
          element.onclick = () => invoke(name, typeof argument === 'function' ? argument() : argument).catch(() => {});
          panel.append(element);
          return element;
        };
        button = addButton('Run', 'play', () => !playing);
        addButton('Advance 10 steps', 'advance', { steps: 10 });
        addButton('Reset', 'reset');
        addButton('Frame section', 'frame');
        display = document.createElement('select');
        display.setAttribute('aria-label', 'Section view');
        for (const [value, name] of [['temperature', 'Temperature and cracks'], ['stone', 'Stone and cracks']]) {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = name;
          display.append(option);
        }
        display.onchange = () => invoke('display', display.value).catch(() => {});
        panel.append(display);
        const field = (title, key, step, min, description, max) => {
          const label = document.createElement('label');
          const grip = document.createElement('span');
          const input = document.createElement('input');
          grip.textContent = title;
          grip.title = description;
          input.setAttribute('aria-label', title);
          input.setAttribute('aria-description', description);
          input.type = 'number';
          input.step = 'any';
          input.min = String(min);
          if (max !== undefined) input.max = String(max);
          input.className = 'transform-input';
          label.append(grip, input);
          panel.append(label);
          controls.push(host.controls.installNumberDrag({ input, grip, step }));
          fields.push([input, key]);
          input.oninput = () => {
            if (!input.validity.valid || !input.value.trim()) return;
            draft[key] = input.valueAsNumber;
            clearTimeout(debounce);
            debounce = setTimeout(() => {
              const patch = draft;
              draft = {};
              invoke('setOptions', patch).catch(() => {});
            }, 160);
          };
        };
        field('Front speed', 'frontSpeed', .04, .0001, 'Depth advanced per unit material time. A faster front has a thinner thermal transition at the same diffusivity.');
        field('Thermal diffusivity', 'thermalDiffusivity', .04, .0001, 'Sets the thickness of the controlled cooling transition together with front speed.');
        field('Fracture energy', 'toughness', .0001, .000001, 'Energy per unit length assigned to breaking bonds across the section.');
        field('Contraction', 'contraction', .002, 0, 'Fractional shortening of freely cooled rock.', .99);
        field('Starter spacing', 'starterSpacing', .1, .0001, 'Nominal distance between the short initial surface cuts.');
        field('Section width', 'width', 1, 1, 'Physical width of the repeating section.');
        field('Section depth', 'depth', .5, .5, 'Physical depth from the cooled surface to the supported base.');
        field('Cells per unit', 'cellsPerUnit', 1, 1, 'Changes cell size while retaining the physical section and starter geometry.');
        status = document.createElement('p');
        status.setAttribute('role', 'status');
        status.style.cssText = 'overflow-wrap:anywhere;white-space:normal';
        panel.append(status);
        sync();
      },
      async dispose() {
        disposed = true;
        playing = false;
        clearTimeout(debounce);
        stop?.();
        for (const control of controls) control?.dispose();
        await pending?.catch(() => {});
        device.removeEventListener('uncapturederror', handleGpuError);
        release(state);
        await session.dispose();
      },
    };
  },
};

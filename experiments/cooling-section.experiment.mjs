import { writeOwnerExperimentAddress } from '../owner-experiment-entry.mjs';
import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, StorageBufferAttribute, Vector3 } from '../lib/three.webgpu.js';
import { uniform } from '../lib/three.tsl.js';
import { createCoolingSection, sectionConfig, SECTION_STEP } from './cooling-section/section-solver.mjs';
import { sectionMaterial } from './cooling-section/section-display.mjs';
import { sectionThermalHandoff } from './cooling-section/thermal-handoff.mjs';
import { SECTION_PROJECTIONS, createSectionProjectionGeometry, sectionProjection } from './cooling-section/section-projection.mjs';

const DISPLAY_WIDTH = 8;
const projectionDescriptions = {
  section: '',
  extrusion: '3D preview · carries grooves from the solved section straight through the block.',
  ring: '3D preview · wraps the solved grooves once around the inner rim and stretches them toward the outer rim.',
};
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
    let projection = sectionProjection(inputs.projection);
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
    let projectionSelect, projectionNote, thicknessControl, thicknessLabel;
    let handoff, handoffLink, handoffInfo;
    let handoffGeneration = 0;
    let playing = false;
    let disposed = false;
    let draft = {};
    const fields = [];

    const read = () => ({
      ...state.solver.read(), objectId: object?.id, playing, pending: !!pending, error: gpuError ?? error,
      display: temperature.value ? 'temperature' : 'stone',
      projection: { ...projection },
    });
    function clearHandoff() {
      handoffGeneration++;
      handoff = null;
      if (handoffLink) {
        handoffLink.hidden = true;
        handoffLink.removeAttribute('href');
        handoffInfo.textContent = '';
      }
    }
    function takeDraft() {
      clearTimeout(debounce);
      const patch = draft;
      draft = {};
      return patch;
    }
    function sync() {
      if (button) button.textContent = playing ? 'Pause' : 'Run';
      if (display) display.value = read().display;
      if (projectionSelect) {
        projectionSelect.value = projection.mode;
        projectionNote.textContent = projectionDescriptions[projection.mode];
        projectionNote.hidden = projection.mode === 'section';
        thicknessLabel.style.display = projection.mode === 'section' ? 'none' : '';
        if (thicknessControl.ownerDocument.activeElement !== thicknessControl) {
          thicknessControl.value = String(Number((100 * projection.thickness).toPrecision(12)));
        }
      }
      if (status) {
        const { frontDepth, config, steps } = read();
        const depth = Number(config.depth.toPrecision(8));
        const editing = (pending && !playing) || Object.keys(draft).length > 0;
        status.textContent = gpuError ?? error ?? (editing ? 'Updating section…' :
          `Front depth ${frontDepth.toFixed(2)} / ${depth} · ${steps} steps`);
        if (!gpuError && !error && !editing &&
            ((options.width ?? config.width) !== config.width || (options.depth ?? config.depth) !== config.depth)) {
          const width = Number(config.width.toPrecision(8));
          status.textContent += ` · Grid fits ${width} × ${depth} at ${config.cellsPerUnit} cells per unit`;
        }
      }
      for (const [input, key] of fields) {
        if (input.ownerDocument.activeElement !== input && !(key in draft)) {
          input.value = String(state.solver.config[key]);
        }
      }
    }
    function createPreview(config, materials, settings) {
      const width = DISPLAY_WIDTH;
      const height = width * config.depth / config.width;
      const thickness = width * settings.thickness;
      const geometry = createSectionProjectionGeometry(settings.mode, width, height, thickness, config);
      const flat = settings.mode === 'section';
      const face = new Mesh(geometry, flat ? materials.flat : materials.relief);
      if (!flat) {
        materials.depth.value = Math.min(.58 * width / config.columns, .2 * thickness, .2 * height);
        return { face };
      }
      const back = new Mesh(new BoxGeometry(width + .06, height + .06, .22),
        new MeshStandardMaterial({ color: 0x252d32, roughness: .84 }));
      back.position.set(0, height / 2, -.18);
      return { face, back };
    }
    function attachPreview(preview) {
      if (preview.back) root.add(preview.back);
      root.add(preview.face);
    }
    function releasePreview(preview) {
      if (!preview) return;
      root.remove(preview.face);
      preview.face.geometry.dispose();
      if (preview.back) {
        root.remove(preview.back);
        preview.back.geometry.dispose();
        preview.back.material.dispose();
      }
    }
    function release(value) {
      if (!value) return;
      releasePreview(value.preview);
      value.materials.flat.dispose();
      value.materials.relief.dispose();
      value.solver.dispose();
      renderer._attributes.delete(value.attribute);
    }
    async function build(config, recipe) {
      const count = config.count;
      if (count * 16 > Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize)) {
        throw Error('Cooling section exceeds device allocation limits');
      }
      const attribute = new StorageBufferAttribute(new Float32Array(count * 4), 4);
      attribute.name = 'Cooling section state';
      let solver, materials, preview;
      try {
        renderer._attributes.update(attribute, 3);
        solver = await createCoolingSection({ device, options: recipe, pointBuffer: renderer.backend.get(attribute).buffer });
        const depth = uniform(0);
        materials = { depth, flat: sectionMaterial(config, attribute, temperature),
          relief: sectionMaterial(config, attribute, temperature, depth) };
        preview = createPreview(config, materials, projection);
      } catch (cause) {
        releasePreview(preview);
        materials?.flat.dispose();
        materials?.relief.dispose();
        solver?.dispose();
        renderer._attributes.delete(attribute);
        throw cause;
      }
      release(state);
      state = { solver, attribute, materials, preview };
      attachPreview(preview);
      session.redraw();
    }
    const persist = () => updateInputs?.({ material: options, projection });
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
        const bounds = new Box3().setFromObject(root);
        const center = bounds.getCenter(new Vector3());
        const size = bounds.getSize(new Vector3());
        const canvas = renderer.domElement;
        const aspect = canvas.clientWidth > 0 && canvas.clientHeight > 0
          ? canvas.clientWidth / canvas.clientHeight : 1;
        const flat = projection.mode === 'section';
        const from = flat ? new Vector3(.04, .03, 1) : new Vector3(.56, .56, 1);
        const span = flat ? Math.max(size.x / aspect, size.y) :
          Math.max((size.x + .56 * size.z) / aspect, size.y + .4 * size.z);
        from.normalize().multiplyScalar(span * 1.74).add(center);
        return session.setView({ position: from.toArray(), target: center.toArray() });
      },
      async project(patch) {
        requireOptions(patch);
        if (disposed) throw Error('Cooling section disposed');
        const next = sectionProjection({ ...projection, ...patch });
        const modeChanged = next.mode !== projection.mode;
        if (!modeChanged && next.thickness === projection.thickness) return read();
        const preview = createPreview(state.solver.config, state.materials, next);
        releasePreview(state.preview);
        state.preview = preview;
        projection = next;
        attachPreview(preview);
        persist();
        sync();
        session.redraw();
        if (modeChanged) await operations.frame();
        record({ kind: 'cooling-section.projection', effective: read() });
        return read();
      },
      play(value) {
        if (typeof value !== 'boolean') throw Error('Boolean playback required');
        if (value && (gpuError ?? state.solver.read().fault)) throw Error(gpuError ?? state.solver.read().fault);
        if (value && handoff) clearHandoff();
        playing = value;
        sync();
        session.redraw();
        return read();
      },
      async advance(args = {}) {
        requireOptions(args);
        await exclusive(() => {
          if (gpuError) throw Error(gpuError);
          const result = state.solver.advance(args.steps ?? 1);
          if (handoff) clearHandoff();
          return result;
        });
        return read();
      },
      async reset() {
        clearHandoff();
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
        clearHandoff();
        playing = false;
        await exclusive(async () => {
          const recipe = { ...options, ...patch };
          const config = sectionConfig(recipe);
          if (Object.keys(patch).every(key => config[key] === state.solver.config[key])) {
            if (Object.keys(patch).some(key => options[key] !== recipe[key])) {
              options = recipe;
              persist();
            }
            return;
          }
          const reshape = config.width !== state.solver.config.width || config.depth !== state.solver.config.depth;
          await build(config, recipe);
          gpuError = null;
          options = recipe;
          if (reshape) operations.frame();
          persist();
          record({ kind: 'cooling-section.configure', effective: state.solver.read() });
        });
        return read();
      },
      async prepare3D() {
        clearHandoff();
        playing = false;
        sync();
        const patch = takeDraft();
        const apply = Object.keys(patch).length ? operations.setOptions(patch) : null;
        const generation = handoffGeneration;
        await apply;
        while (pending) await pending;
        if (disposed || playing || generation !== handoffGeneration) {
          throw Error('Section changed while preparing the 3D solve. Prepare again.');
        }
        const current = read();
        if (current.error || current.fault) throw Error(current.error ?? current.fault);
        handoff = sectionThermalHandoff({ version: 1, material: options, steps: current.steps });
        record({ kind: 'cooling-section.prepare-3d', handoff });
        sync();
        return handoff;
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
    const handleGpuError = event => {
      gpuError = event.error.message;
      playing = false;
      if (state) sync();
    };
    device.addEventListener('uncapturederror', handleGpuError);
    try {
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
        label.textContent = 'Watch the crack tips against the cooling band. Material edits restart the solve.';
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
        addButton('Frame view', 'frame');
        const prepare = document.createElement('button');
        prepare.type = 'button';
        prepare.textContent = 'Prepare 3D solve';
        handoffLink = document.createElement('a');
        handoffLink.textContent = 'Open 3D solve';
        handoffLink.className = 'owner-experiment-launch';
        handoffLink.target = '_blank';
        handoffLink.rel = 'noopener';
        handoffLink.hidden = true;
        handoffInfo = document.createElement('p');
        prepare.onclick = () => {
          prepare.disabled = true;
          invoke('prepare3D').then(plan => {
            if (plan !== handoff) return;
            handoffLink.href = writeOwnerExperimentAddress(document.URL, {
              id: 'thermal-jointing', inputs: { sectionHandoff: plan.input, viewMode: 1 },
            });
            handoffLink.hidden = false;
            handoffInfo.textContent = `Starts a ${plan.width} × ${plan.depth} × ${plan.width} solid with the same cooling front. Reference t ${plan.sourceTime.toFixed(3)}. The 3D specimen starts intact with open sides.`;
          }).catch(cause => { handoffInfo.textContent = cause.message; })
            .finally(() => { prepare.disabled = false; });
        };
        panel.append(prepare, handoffLink, handoffInfo);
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
        projectionSelect = document.createElement('select');
        projectionSelect.setAttribute('aria-label', 'Section projection');
        for (const [value, name] of Object.entries(SECTION_PROJECTIONS)) {
          const option = document.createElement('option');
          option.value = value;
          option.textContent = name;
          projectionSelect.append(option);
        }
        const changeProjection = patch => invoke('project', patch).catch(cause => {
          sync();
          projectionNote.hidden = false;
          projectionNote.textContent = cause.message;
        });
        projectionSelect.onchange = () => changeProjection({ mode: projectionSelect.value });
        panel.append(projectionSelect);

        thicknessLabel = document.createElement('label');
        const thicknessGrip = document.createElement('span');
        thicknessGrip.textContent = 'Preview thickness (% of width)';
        thicknessControl = document.createElement('input');
        thicknessControl.type = 'number';
        thicknessControl.min = '.1';
        thicknessControl.step = 'any';
        thicknessControl.className = 'transform-input';
        thicknessControl.setAttribute('aria-label', thicknessGrip.textContent);
        thicknessLabel.append(thicknessGrip, thicknessControl);
        panel.append(thicknessLabel);
        controls.push(host.controls.installNumberDrag({ input: thicknessControl, grip: thicknessGrip, step: 1 }));
        thicknessControl.oninput = () => {
          if (thicknessControl.validity.valid && thicknessControl.value.trim()) {
            changeProjection({ thickness: thicknessControl.valueAsNumber / 100 });
          }
        };
        projectionNote = document.createElement('p');
        panel.append(projectionNote);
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
          input.addEventListener('blur', sync);
          input.oninput = () => {
            if (!input.validity.valid || !input.value.trim()) return;
            clearHandoff();
            draft[key] = input.valueAsNumber;
            sync();
            clearTimeout(debounce);
            debounce = setTimeout(() => {
              invoke('setOptions', takeDraft()).catch(() => {});
            }, 160);
          };
        };
        field('Front speed', 'frontSpeed', .04, .0001, 'Depth advanced per unit material time. A faster front has a thinner thermal transition at the same diffusivity.');
        field('Thermal diffusivity', 'thermalDiffusivity', .04, .0001, 'Sets the thickness of the controlled cooling transition together with front speed.');
        field('Fracture energy', 'toughness', .0001, .000001, 'Energy per unit length assigned to breaking bonds across the section.');
        field('Contraction', 'contraction', .002, 0, 'Fractional shortening of freely cooled rock.', .99);
        field('Starter spacing', 'starterSpacing', .1, .0001, 'Nominal distance between the initial cuts in the 2D specimen. A prepared 3D solid starts intact.');
        field('Section width', 'width', 1, 1, 'Physical width of the repeating section, fitted to whole grid cells.');
        field('Section depth', 'depth', .5, .5, 'Physical depth to the supported base, fitted to whole grid cells below the starter cuts.');
        field('Cells per unit', 'cellsPerUnit', 1, 1, 'Enter a whole number. Changing cell size refits the requested dimensions to the new grid.');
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

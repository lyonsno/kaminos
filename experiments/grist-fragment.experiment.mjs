import * as THREE from '../lib/three.webgpu.js';
import {storage, wgslFn, positionGeometry, normalGeometry, transformNormalToView} from '../lib/three.tsl.js';
import {EARTH_GPU_MATH_WGSL} from '../earth-gpu/shader.mjs';
import {makeFragmentState, fragmentContactShader} from '../earth-gpu/fragment.mjs';
import {createFragmentHand} from '../earth-gpu/fragment-hand.mjs';
import {createRegionSolver} from '../earth-gpu/region-solver.mjs';
import {createPacketView} from '../earth-gpu/packet-view.mjs';

const VIEW_SCALE = 100;

export default {
  id:'grist-fragment',
  title:'Grist — fragment into yielding material',
  async create({host, inputs={}, record}) {
    const sourceUrl = inputs.fragment ?? new URL('./grist-fragment/arm-cell-19.json', import.meta.url).href;
    const response = await fetch(sourceUrl);
    if (!response.ok) throw Error('Fragment source failed: ' + response.status);
    const fragment = await response.json();
    const extent = inputs.fragmentExtent ?? .007;
    const slabSize = inputs.slabSize === undefined ? 4 : inputs.slabSize;
    const state = makeFragmentState({
      fragment, fragmentExtent:extent, density:inputs.density ?? 6500,
      slabSize, notch:false, samplesPerRegion:inputs.samplesPerRegion ?? (slabSize === null ? 1536 : 1024),
      gritCount:slabSize === null ? 24 : slabSize**2 * 12,
    });
    const trayWidth = slabSize === null ? state.width : slabSize * state.patchPitch[0];
    const trayDepth = slabSize === null ? state.depth : slabSize * state.patchPitch[1];
    const framing = slabSize === null ? 1 : Math.max(trayWidth, trayDepth) / .022;
    const session = await host.scene.open();
    const renderer = host.scene.renderer();
    const device = renderer.backend.device;
    const root = new THREE.Group();
    root.scale.setScalar(VIEW_SCALE);
    root.name = 'Yielding material and imported arm fragment';
    const tray = new THREE.Mesh(
      new THREE.BoxGeometry(trayWidth*VIEW_SCALE, .035, trayDepth*VIEW_SCALE),
      new THREE.MeshStandardMaterial({color:0x4f4941, roughness:.95}),
    );
    tray.name = 'Material tray';
    tray.position.y = -.025;
    let solver, view, hand, stopFrames, stopDrag, ui, style, status, playButton, numberDrag;
    let paused = inputs.paused ?? true;
    let disposed = false;
    let failure = null;
    let lastRay = null;
    let unsubmittedMove = false;
    let pendingRelease = false;
    let scriptedHold = true;
    let scriptedDelta = [0, 0, 0];
    let geometry, material, mesh;
    let pointerDriven = false;

    function read() {
      const adapter = renderer.backend.adapter;
      const info = adapter?.info ?? device.adapterInfo;
      return {
        route:'grist/imported-convex-fragment/yielding-support', paused, failure,
        source:{url:sourceUrl, ...state.fragment.source},
        fragment:{
          body:0, mass:state.fragment.mass, density:state.fragment.density, extent,
          vertices:state.fragment.vertices.length/3, faces:state.fragment.planeCount,
          inertia:state.fragment.inertiaModel,
        },
        bed:{
          slabSize, patches:state.regionCount, samples:state.sampleCount,
          trayWidth, trayDepth, samplesPerRegion:state.samplesPerRegion,
        },
        solver:solver?.read(),
        interaction:'Resident surface grab and drag',
        // Retain the original exact-drive operations for recorded studies.
        held:pointerDriven ? null : scriptedHold,
        grip:pointerDriven ? null : [...scriptedDelta],
        adapter:info ? {
          vendor:info.vendor ?? null, architecture:info.architecture ?? null,
          device:info.device ?? null, description:info.description ?? null,
          isFallbackAdapter:adapter?.isFallbackAdapter ?? info.isFallbackAdapter ?? null,
        } : null,
        coupling:'Complete convex hull contact against exposed material triangles with reciprocal material reaction',
        limits:'One imported rigid fragment in Grist material state',
        clock:'Two 1/480-second physical steps per accepted display batch; not wall-clock calibrated',
      };
    }

    function sync() {
      if (status) status.textContent = failure ?? (paused
        ? 'Press Play, then drag the silver fragment.'
        : 'Drag the silver fragment. Release to let it go.');
      if (playButton) playButton.textContent = paused ? 'Play' : 'Pause';
    }

    function localRay(world) {
      root.updateWorldMatrix(true, false);
      const inverse = root.matrixWorld.clone().invert();
      const origin = new THREE.Vector3(...world.origin).applyMatrix4(inverse);
      const direction = new THREE.Vector3(...world.origin)
        .add(new THREE.Vector3(...world.direction)).applyMatrix4(inverse).sub(origin);
      const scale = direction.length();
      if (!(scale > 0 && Number.isFinite(scale))) throw Error('Fragment transform cannot project the viewport ray');
      const normal = new THREE.Vector3(...world.normal).transformDirection(root.matrixWorld.clone().transpose());
      return {
        origin:origin.toArray(), direction:direction.normalize().toArray(), normal:normal.toArray(),
        maxDistance:Math.min((world.maxDistance ?? Infinity)*scale, 3.4028234663852886e38),
      };
    }

    function submitStep(steps) {
      if (!solver.advance({steps})) return false;
      unsubmittedMove = false;
      if (pendingRelease) {
        hand.release();
        pendingRelease = false;
      }
      session.redraw();
      return true;
    }

    function finishDrag({cancel=false}={}) {
      lastRay = null;
      // Retain a brief pull even if pointerup lands before the next accepted
      // frame. Queue release immediately after that step.
      if (!cancel && !paused && unsubmittedMove) {
        pendingRelease = true;
        submitStep(2);
      } else {
        hand.release();
        pendingRelease = false;
        unsubmittedMove = false;
      }
      record({kind:'grist-fragment.release', cancel});
    }

    const operations = {
      pause(value=true) {
        if (typeof value !== 'boolean') throw Error('Boolean pause required');
        paused = value;
        if (paused && (lastRay || pendingRelease)) finishDrag({cancel:true});
        record({kind:'grist-fragment.pause', value});
        sync();
        return read();
      },
      grab(ray) {
        if (paused || disposed || failure || !root.visible || !mesh.visible) return false;
        // With overlapping gestures, release the old grab before testing
        // the new ray. A missed ray cannot inherit an old anchor.
        if (lastRay || pendingRelease) hand.release();
        pendingRelease = false;
        unsubmittedMove = false;
        hand.grab(localRay(ray));
        pointerDriven = true;
        lastRay = ray;
        record({kind:'grist-fragment.grab', ray:{...ray,maxDistance:Number.isFinite(ray.maxDistance) ? ray.maxDistance : null}});
        return true;
      },
      drag(ray) {
        if (!lastRay || paused || disposed || failure) return false;
        const changed = ['origin', 'direction'].some(key => ray[key].some((v,i) => v !== lastRay[key][i]));
        if (changed) {
          hand.drag(localRay(ray));
          lastRay = ray;
          unsubmittedMove = true;
          record({kind:'grist-fragment.drag', ray:{...ray,maxDistance:Number.isFinite(ray.maxDistance) ? ray.maxDistance : null}});
        }
        return true;
      },
      release(cancel=false) {
        if (lastRay || pendingRelease) finishDrag({cancel});
        return read();
      },
      hold(value) {
        if (typeof value !== 'boolean') throw Error('Boolean hold required');
        lastRay = null;
        pendingRelease = false;
        unsubmittedMove = false;
        hand.stage();
        pointerDriven = false;
        scriptedHold = value;
        solver.control({gripEnabled:value});
        record({kind:'grist-fragment.hold', value});
        return read();
      },
      grip(value) {
        if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite))
          throw Error('Finite grip displacement required');
        lastRay = null;
        pendingRelease = false;
        unsubmittedMove = false;
        hand.stage();
        pointerDriven = false;
        scriptedDelta = [...value];
        solver.control({gripDelta:scriptedDelta});
        record({kind:'grist-fragment.grip', value});
        return read();
      },
      connection(value) {
        solver.control({strength:value});
        record({kind:'grist-fragment.connection', value});
        return read();
      },
      async advance({steps=1}={}) {
        await solver.wait();
        if (!submitStep(steps)) throw Error('Material step not admitted');
        await solver.wait();
        return read();
      },
      async snapshot() {
        const s = await solver.capture();
        const arrays = Object.fromEntries(['floats','tets','triangles','ties','linkWords'].map(key => [key, Array.from(s[key])]));
        return {...read(), physicalState:{...s, ...arrays}};
      },
      frame() {
        const target = [0,.45,0];
        const position = [2.5,2.1,2.8].map((value,axis)=>target[axis]+(value-target[axis])*framing);
        return session.setView({position,target,fov:35});
      },
    };

    try {
      view = createPacketView(renderer, {...state, grainCount:state.mineralCount, packetCount:state.sampleCount});
      root.add(view.group);
      const data = storage(view.bodyAttribute, 'vec4', state.floats.length/4).toReadOnly();
      const pose = wgslFn(`fn imported_fragment_position(v:vec3f,data:ptr<storage,array<vec4f>,read>)->vec3f{return (*data)[0].xyz+qrotate((*data)[1],v);}\n${EARTH_GPU_MATH_WGSL}`);
      const normal = wgslFn(`fn imported_fragment_normal(v:vec3f,data:ptr<storage,array<vec4f>,read>)->vec3f{return qrotate((*data)[1],v);}\n${EARTH_GPU_MATH_WGSL}`);
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(
        fragment.arrays.positions.map((v,i) => (v-state.fragment.center[i%3])*state.fragment.scale), 3));
      geometry.setIndex(fragment.arrays.indices);
      geometry.computeVertexNormals();
      material = new THREE.MeshStandardNodeMaterial({color:0xabb6c3, metalness:.55, roughness:.45});
      material.positionNode = pose({v:positionGeometry, data});
      material.normalNode = transformNormalToView(normal({v:normalGeometry, data}));
      mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'Imported arm fragment';
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      const residentRaycast = () => {};
      Object.defineProperty(mesh, 'raycast', {get:() => residentRaycast, set:() => {}});
      root.add(mesh);

      hand = await createFragmentHand({device, bodyBuffer:view.bodyBuffer, geometry});
      solver = await createRegionSolver({
        device, state, bodyBuffer:view.bodyBuffer, fragmentHandBuffer:hand.buffer,
        shaderCode:fragmentContactShader(state, {residentHand:true}), iterations:6, dt:1/480,
      });
      await session.attach(root, {owned:true, activate:false, metadata:{label:root.name, source:'kaminos:grist-fragment', type:'experiment'}});
      await session.attach(tray, {owned:true, activate:false, metadata:{label:tray.name, source:'kaminos:grist-fragment-tray', type:'experiment'}});
      operations.frame();
      const onError = error => {
        failure = error.message;
        paused = true;
        sync();
      };
      stopDrag = session.onSurfaceDrag(({phase, ray}) => {
        try {
          if (phase === 'start') return operations.grab(ray);
          if (phase === 'move') return operations.drag(ray);
          operations.release(phase === 'cancel');
          return true;
        } catch (error) {
          onError(error);
          return false;
        }
      }, {rayDrag:true, onError});
      stopFrames = session.onFrame(() => {
        if (disposed || paused) return;
        try {submitStep(2);}
        catch (error) {onError(error);}
      });

      return {
        read, operations,
        mount({document}) {
          style = document.createElement('style');
          style.textContent = 'body.grist-fragment-study{grid-template-columns:0 minmax(0,1fr) 316px!important}body.grist-fragment-study #experiment-instruments{display:none!important}.grist-fragment-controls{position:absolute;bottom:85px;left:18px;z-index:40;background:#24271fe8;color:#eee;padding:10px 12px;border-radius:9px;font:13px system-ui;max-width:580px}.grist-fragment-controls button,.grist-fragment-controls label{margin-right:14px}.grist-fragment-controls p{margin:9px 0 0}';
          document.head.append(style);
          document.body.classList.add('grist-fragment-study');
          ui = document.createElement('div');
          ui.className = 'grist-fragment-controls playback-controls';
          playButton = document.createElement('button');
          playButton.onclick = () => operations.pause(!paused);
          const reset = document.createElement('button');
          reset.textContent = 'Start again';
          reset.onclick = () => location.reload();
          const connection = document.createElement('label');
          connection.textContent = 'Connection ';
          const input = document.createElement('input');
          Object.assign(input, {type:'number', className:'transform-input', value:'1', min:'0', max:'1', step:'any'});
          input.style.width = '68px';
          input.setAttribute('aria-label', 'Connection strength');
          input.oninput = () => {
            const value = input.valueAsNumber;
            if (value >= 0 && value <= 1) operations.connection(value);
          };
          connection.append(input);
          status = document.createElement('p');
          ui.append(playButton, reset, connection, status);
          document.getElementById('viewport').append(ui);
          numberDrag = host.controls.installNumberDrag({input, grip:connection, step:.05});
          sync();
        },
        async dispose() {
          disposed = true;
          paused = true;
          stopFrames();
          stopDrag();
          numberDrag?.dispose();
          ui?.remove();
          style?.remove();
          host.controls.document?.body.classList.remove('grist-fragment-study');
          try {await solver.wait();}
          finally {
            solver.dispose();
            hand.dispose();
            view.dispose();
            await session.dispose();
          }
        },
      };
    } catch (error) {
      disposed = true;
      paused = true;
      stopFrames?.();
      stopDrag?.();
      solver?.dispose();
      hand?.dispose();
      view?.dispose();
      geometry?.dispose();
      material?.dispose();
      tray.geometry.dispose();
      tray.material.dispose();
      await session.dispose();
      throw error;
    }
  },
};

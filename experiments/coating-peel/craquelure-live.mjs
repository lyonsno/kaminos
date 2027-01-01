// Live multi-response appearance (Compact, Neural, Neural+bend, Thermal field) and
// 2-pane viewport comparison (Live | 4-Bounce SurfaceTeacher) on crack-conforming enamel shards.
import * as T from '../../lib/three.webgpu.js';
import { registerViewportComparison } from '../../viewport-comparison.mjs';
import { makeCoupon, materials } from './spray-display.mjs';
import { recipe } from './spray-cure.mjs';
import { sheetField, sheetChannels } from './blue-panel.mjs';
import { blueShader } from './blue-networks.mjs';
import { buildCrackedCouponData, crackedReferenceSource } from './cracked-coupon.mjs';

function disposeGroup(group) {
  if (!group) return;
  const mats = new Set();
  group.root.traverse(o => {
    o.geometry?.dispose();
    if (o.material) mats.add(o.material);
  });
  for (const m of mats) m.dispose();
}

const THERMAL_FIELD_WGSL = `
fn thermalCraquelure(normal: vec3<f32>, eye: vec3<f32>, thermalData: vec2<f32>, controls: vec4<f32>, film: vec3<f32>) -> vec3<f32> {
  let a = radians(controls.x);
  let b = radians(controls.y);
  let lightDir = normalize(vec3<f32>(cos(a) * cos(b), sin(b), sin(a) * cos(b)));
  let n = normalize(normal);
  let v = normalize(eye);
  let ndl = max(0., dot(n, lightDir));
  let h = normalize(lightDir + v);
  let spec = pow(max(0., dot(n, h)), 42.) * .42;
  let shade = .28 + .72 * ndl;

  // Normalized kiln temperature [0=quenched cold, 1=hot fired] & solved crack opening (um).
  let temp = clamp(thermalData.x, 0., 1.);
  let opening = max(0., thermalData.y);

  // Deep cold cobalt -> slate -> glowing amber-orange kiln cooling front.
  let cold = vec3<f32>(.035, .095, .24);
  let warm = vec3<f32>(.62, .16, .035);
  let frontBand = exp(-pow((temp - .46) / .20, 2.));
  let kiln = mix(cold, warm, temp) + vec3<f32>(.98, .44, .08) * .52 * frontBand;

  // Exposed substrate layers keep subtle metallic/ochre cue even in thermal view.
  let isSide = film.z >= 0.;
  let isSteel = (!isSide && film.y <= 0.) || (isSide && round(film.z) == 0.);
  let isPrimer = (!isSide && film.x <= 0. && !isSteel) || (isSide && round(film.z) == 1.);

  var base = kiln * shade + vec3<f32>(spec * .85);
  if (isPrimer) {
    base = mix(base, vec3<f32>(.82, .60, .30) * (.35 + .65 * ndl), .58);
  }
  if (isSteel) {
    base = mix(base, vec3<f32>(.76, .82, .86) * (.38 + .75 * ndl) + vec3<f32>(spec * 1.4), .70);
  }

  // Highlight solved physical crack aperture intensity on fracture walls & exposed primer slots.
  let crackGlow = smoothstep(.8, 18., opening);
  let crackTint = mix(vec3<f32>(.96, .74, .28), vec3<f32>(.48, .92, 1.0), 1. - temp);
  return max(mix(base, crackTint * (.55 + .55 * ndl) + vec3<f32>(spec), .58 * crackGlow), vec3<f32>(0.));
}
`;

export function craquelureLive(panel, pair, blue) {
  const finishes = materials.map((m, i) => ({ ...m, color: new T.Color('#' + blue.colors[i]).toArray() }));
  const { TSL } = T;
  const settings = TSL.uniform(new T.Vector4());

  const blueMaterial = new T.MeshBasicNodeMaterial({ side: T.DoubleSide });
  blueMaterial.lights = false;
  blueMaterial.name = 'Paint · thermally crazed blue enamel';

  const thermalMaterial = new T.MeshBasicNodeMaterial({ side: T.DoubleSide });
  thermalMaterial.lights = false;
  thermalMaterial.name = 'Paint · enamel thermal fracture field';

  const world = TSL.positionWorld;
  const facet = TSL.cross(TSL.dFdx(world), TSL.dFdy(world));
  const normal = TSL.varying(TSL.modelNormalMatrix.mul(TSL.normalGeometry).normalize());

  const textures = [];
  function atlas(w, h, planes) {
    const tex = new T.DataTexture(new Uint16Array(w * h * planes * 4), w, h * planes, T.RGBAFormat, T.HalfFloatType);
    tex.generateMipmaps = false;
    tex.minFilter = tex.magFilter = T.LinearFilter;
    textures.push(tex);
    return {
      update(data) {
        const target = tex.image.data;
        if (data.length !== target.length) throw Error('Invalid crazed enamel atlas dimensions');
        for (let i = 0; i < target.length; i++) target[i] = T.DataUtils.toHalfFloat(data[i]);
        tex.needsUpdate = true;
      },
      sample(index) {
        const point = TSL.uv().clamp(0, 1).mul(TSL.vec2(w - 1, h - 1)).add(TSL.vec2(0.5, TSL.float(index).mul(h).add(0.5)));
        return TSL.texture(tex, point.div(TSL.vec2(w, h * planes))).level(0);
      },
    };
  }

  const features = pair.local.grids.map(({ width, height, data }, i) => {
    const other = pair.deformation.grids[i];
    if (width !== other.width || height !== other.height) throw Error('Mismatched neural enamel grids');
    const t = atlas(width, height, 2);
    t.update([...data, ...other.data]);
    return t.sample(TSL.step(1.5, settings.z));
  });

  const field = atlas(recipe.nx, recipe.nz, sheetChannels / 4);
  blueMaterial.colorNode = TSL.wgslFn(blueShader(pair, blue.residual, finishes))(
    normal, TSL.cameraPosition.sub(world), facet, settings, TSL.attribute('film', 'vec3'), TSL.uv(),
    ...features, ...Array.from({ length: sheetChannels / 4 }, (_, i) => field.sample(i)),
  );
  thermalMaterial.colorNode = TSL.wgslFn(THERMAL_FIELD_WGSL)(
    normal, TSL.cameraPosition.sub(world), TSL.attribute('crackThermal', 'vec2'), settings, TSL.attribute('film', 'vec3'),
  );

  const geometry = new T.BufferGeometry();
  const pickMat = new T.MeshBasicMaterial({ side: T.DoubleSide });
  let capacityVerts = 0;
  let capacityIdx = 0;
  let couponData = null;
  let pickTargets = [];
  let occluders = [];
  let coarseCoupon = null;
  let coarseSurfaceState = null;
  let currentProfile = null;
  let poseKey = '';
  let history = null;
  let revision = 0;
  let root = null;
  let comparing = false;
  let comparisonStop = null;
  let mountedFrame = null;

  function ensureCapacity(reqVerts, reqIdx) {
    if (reqVerts <= capacityVerts && reqIdx <= capacityIdx) return;
    capacityVerts = Math.max(240000, Math.ceil(reqVerts * 1.4));
    // Keep index capacity an exact multiple of 3 (and 12) so three-mesh-bvh indirect
    // navigation indexing always receives an integer triangle count and 4-byte aligned buffer.
    capacityIdx = Math.ceil(Math.max(480000, reqIdx * 1.4) / 12) * 12;
    for (const [name, size] of Object.entries({ position: 3, normal: 3, uv: 2, film: 3, crackThermal: 2 })) {
      geometry.setAttribute(name, new T.BufferAttribute(new Float32Array(size * capacityVerts), size).setUsage(T.DynamicDrawUsage));
    }
    geometry.setIndex(new T.Uint32BufferAttribute(new Uint32Array(capacityIdx), 1).setUsage(T.DynamicDrawUsage));
  }

  function activeLiveMaterial() {
    return panel.state.mode === 'thermal' ? thermalMaterial : blueMaterial;
  }

  function updateUniforms() {
    const { mode, azimuth, elevation, whole } = panel.state;
    const neuralMode = { hybrid: 0, local: 1, deformation: 2, teacher: 2, thermal: 2 }[mode] ?? 2;
    settings.value.set(azimuth, elevation, neuralMode, Number(whole));
    if (root && mode !== 'teacher' && !panel.state.compare) {
      root.material = activeLiveMaterial();
    }
  }

  function syncComparison() {
    if (!mountedFrame) return;
    const want = panel.state.compare;
    if (want && !comparisonStop) {
      comparing = true;
      comparisonStop = registerViewportComparison(mountedFrame.renderer, 2, (index, draw) => {
        const prevMat = mountedFrame.root.material;
        const prevScreen = mountedFrame.screen.visible;
        try {
          if (index === 0) {
            mountedFrame.screen.visible = false;
            mountedFrame.root.material = activeLiveMaterial();
          } else {
            mountedFrame.screen.visible = prevScreen;
            mountedFrame.root.material = prevMat;
          }
          draw();
        } finally {
          mountedFrame.root.material = prevMat;
          mountedFrame.screen.visible = prevScreen;
        }
      });
    } else if (!want && comparisonStop) {
      comparing = false;
      comparisonStop();
      comparisonStop = null;
    }
  }

  function refresh(nextProfile = currentProfile) {
    updateUniforms();
    if (!nextProfile) return;
    currentProfile = nextProfile;
    const { load, peak } = panel.state;
    const shape = `${load}/${peak}`;
    const poseChanged = shape !== poseKey;
    if (poseChanged || !coarseCoupon) {
      history = panel.history();
      coarseSurfaceState = {
        film: new Float64Array(currentProfile.coarseSurface.film),
        cut: new Float64Array(currentProfile.coarseSurface.cut),
        ...(currentProfile.coarseSurface.primer ? { primer: new Float64Array(currentProfile.coarseSurface.primer) } : {}),
      };
      const nextCoarse = makeCoupon(coarseSurfaceState, { lights: null }, history);
      disposeGroup(coarseCoupon);
      coarseCoupon = nextCoarse;
      poseKey = shape;
    } else {
      coarseSurfaceState.film.set(currentProfile.coarseSurface.film);
      coarseSurfaceState.cut.set(currentProfile.coarseSurface.cut);
      if (coarseSurfaceState.primer && currentProfile.coarseSurface.primer) {
        coarseSurfaceState.primer.set(currentProfile.coarseSurface.primer);
      }
      coarseCoupon.refresh();
    }

    field.update(sheetField(coarseCoupon.top.geometry));

    const nextData = buildCrackedCouponData(currentProfile, history);
    couponData?.dispose();
    couponData = nextData;
    pickTargets = [
      new T.Mesh(couponData.enamelGeom, pickMat),
      new T.Mesh(couponData.subGeom, pickMat),
    ];
    occluders = [
      new T.Mesh(couponData.sideGeoms[0], pickMat),
      new T.Mesh(couponData.sideGeoms[1], pickMat),
      new T.Mesh(couponData.backGeom, pickMat),
    ];

    // Part metadata aligns 1:1 with crackedReferenceSource's SurfaceTeacher material assignment.
    const parts = [
      { g: couponData.enamelGeom, kind: 'enamel' },
      { g: couponData.wallGeom, kind: 'wall' },
      { g: couponData.subGeom, kind: 'substrate' },
      { g: couponData.sideGeoms[0], kind: 'fixed', layer: 0 },
      { g: couponData.sideGeoms[1], kind: 'fixed', layer: 1 },
      { g: couponData.backGeom, kind: 'fixed', layer: 0 },
    ];

    let totalVerts = 0;
    let totalIdx = 0;
    for (const p of parts) {
      totalVerts += p.g.attributes.position.count;
      totalIdx += p.g.index.count;
    }
    ensureCapacity(totalVerts, totalIdx);

    const attrs = geometry.attributes;
    const idxArr = geometry.index.array;
    const filmArr = attrs.film.array;
    const thermalArr = attrs.crackThermal.array;
    let vOff = 0;
    let iOff = 0;

    for (const { g, kind, layer } of parts) {
      const count = g.attributes.position.count;
      attrs.position.array.set(g.attributes.position.array, vOff * 3);
      attrs.normal.array.set(g.attributes.normal.array, vOff * 3);
      attrs.uv.array.set(g.attributes.uv.array, vOff * 2);

      const srcIdx = g.index.array;
      for (let m = 0; m < srcIdx.length; m++) {
        idxArr[iOff + m] = srcIdx[m] + vOff;
      }

      if (kind === 'enamel') {
        const coat = g.attributes.coatBalance.array;
        const steel = g.attributes.steelBalance.array;
        const th = g.attributes.crackThermal.array;
        for (let i = 0; i < count; i++) {
          const j = vOff + i;
          filmArr[j * 3] = coat[i] / recipe.pigmentLength;
          filmArr[j * 3 + 1] = steel[i];
          filmArr[j * 3 + 2] = -1;
          thermalArr[j * 2] = th[i * 2];
          thermalArr[j * 2 + 1] = th[i * 2 + 1];
        }
      } else if (kind === 'wall') {
        const th = g.attributes.crackThermal.array;
        for (let i = 0; i < count; i++) {
          const j = vOff + i;
          filmArr[j * 3] = 0;
          filmArr[j * 3 + 1] = 0;
          filmArr[j * 3 + 2] = 2; // Opaque vitreous enamel cleavage wall
          thermalArr[j * 2] = th[i * 2];
          thermalArr[j * 2 + 1] = th[i * 2 + 1];
        }
      } else if (kind === 'substrate') {
        const steel = g.attributes.steelBalance.array;
        const th = g.attributes.crackThermal.array;
        for (let i = 0; i < count; i++) {
          const j = vOff + i;
          filmArr[j * 3] = 0;
          filmArr[j * 3 + 1] = steel[i];
          filmArr[j * 3 + 2] = -1; // Primer when >0, Steel when <=0
          thermalArr[j * 2] = th[i * 2];
          thermalArr[j * 2 + 1] = th[i * 2 + 1];
        }
      } else {
        for (let i = 0; i < count; i++) {
          const j = vOff + i;
          filmArr[j * 3] = 0;
          filmArr[j * 3 + 1] = 0;
          filmArr[j * 3 + 2] = layer;
          thermalArr[j * 2] = 0.25;
          thermalArr[j * 2 + 1] = 0;
        }
      }

      vOff += count;
      iOff += srcIdx.length;
    }

    geometry.setDrawRange(0, totalIdx);
    geometry.clearGroups();
    geometry.addGroup(0, totalIdx, 0);
    geometry.index.needsUpdate = true;
    for (const attr of Object.values(attrs)) attr.needsUpdate = true;
    // Compute exact bounding sphere/box over only the active vertices [0, totalVerts).
    const box = new T.Box3();
    const pArr = attrs.position.array;
    const tmp = new T.Vector3();
    for (let i = 0; i < totalVerts; i++) {
      tmp.set(pArr[i * 3], pArr[i * 3 + 1], pArr[i * 3 + 2]);
      box.expandByPoint(tmp);
    }
    geometry.boundingBox = box;
    geometry.boundingSphere = box.getBoundingSphere(new T.Sphere());
    revision++;
    syncComparison();
  }

  return {
    geometry,
    get material() { return activeLiveMaterial(); },
    refresh,
    updateUniforms,
    syncComparison,
    get comparing() { return comparing; },
    get root() { return root; },
    get revision() { return revision; },
    get pickTargets() { return pickTargets; },
    get occluders() { return occluders; },
    mountComparisonDisplay(frame) {
      root = frame.root;
      mountedFrame = frame;
      syncComparison();
      return {
        sync: syncComparison,
        dispose() {
          comparisonStop?.();
          comparisonStop = null;
          comparing = false;
        },
      };
    },
    source: {
      schema: 'kaminos.cracked-enamel-reference.v2',
      materials: finishes,
      config: { thermalCraquelure: true, crackConformingShards: true },
      get triangles() {
        if (!currentProfile) return [];
        return crackedReferenceSource(currentProfile, finishes, history).triangles;
      },
    },
    dispose() {
      comparisonStop?.();
      comparisonStop = null;
      couponData?.dispose();
      couponData = null;
      disposeGroup(coarseCoupon);
      coarseCoupon = null;
      geometry.dispose();
      pickMat.dispose();
      blueMaterial.dispose();
      thermalMaterial.dispose();
      for (const tex of textures) tex.dispose();
    },
  };
}

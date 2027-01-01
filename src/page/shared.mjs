// Functions and constants that the code of two or more feature families calls, and that belong to none of them.
// The page and every module under src/page/ may import from here. This module imports from no family module;
// shared state it reads comes from src/workbench-state/stage.mjs.
import { LOCAL_LIQUID_EMITTER_TYPE } from '../local-liquid-setup.mjs';
import { registerAuthoredSceneObject } from '../scene-authored-runtime.mjs';
import { releasePreparedRoot } from '../scene-asset-preparation.mjs';
import { FLAME_EMITTER_ID, FLAME_EMITTER_TYPE } from '../scene-flame-emitter.mjs';
import { resolveFlameLightingRoute } from '../scene-authoring.mjs';
import { sceneObjectTransformState as sharedSceneObjectTransformState, applySceneObjectTransformState as sharedApplySceneObjectTransformState, applyMaterialStateToObject as sharedApplyMaterialStateToObject } from '../scene-object-state.mjs';
import { releaseInitialBeautyLevels } from '../scene-lod-budget.mjs';
import { disposeRepetitionCopy } from '../scene-repetition.mjs';
import { GLTFLoader, authoredAsh, sceneBurning, sceneDocument, sceneLifecycle, sceneLodAssetPool, sceneMaterials, sceneMembership, sceneRecords, workingScene } from '../workbench-state/stage.mjs';

// Fire light-field route params may ride the URL HASH as well as the query:
// settings-preset routes are contract-validated and reject unexpected
// volume_* query parameters, so on basin routes the light field is enabled
// the same way the composition-module seam is (#volume_light_field=1&...).
// Hash entries override query entries.
export function fireLightFieldRouteParams() {
  const merged = new URLSearchParams(window.location.search);
  for (const [key, value] of new URLSearchParams(window.location.hash.replace(/^#/, ''))) {
    if (key.startsWith('volume_light_field')) merged.set(key, value);
  }
  return resolveFlameLightingRoute(merged);
}

export function isFireLightFieldRoute(params = fireLightFieldRouteParams()) {
  return params.get('volume_light_field') === '1';
}

export function isAuthoredKilnCollisionRoute(params = new URLSearchParams(window.location.hash.replace(/^#/, ''))) {
  return params.get('volume_collision') === 'kiln';
}

// --- Helpers ---
export function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

// Proxy meshes live on their own three.js layer. The viewport camera enables it
// only in Proxy display; another camera (an agent's sub view, an inset) enables
// it to draw the proxies from its own viewpoint. require(source) keeps a
// source's proxy mesh alive while the viewport shows the full render.
export const PROXY_LAYER=3,FIRE_PROXY_LAYER=4;

export const LAMELLAR_PLACEHOLDER_CONTRACT = 'temporary-aesthetic-composition-primitive-not-final-lamellar-topology';

export const parseGiProxyGlb=async bytes => (await new GLTFLoader().register(parser => ({
    name: 'KaminosUntexturedGiProxy',
    beforeRoot() {
      delete parser.json.textures;
      delete parser.json.images;
      for (const mat of parser.json.materials ?? []) {
        delete mat.normalTexture;
        delete mat.occlusionTexture;
        delete mat.emissiveTexture;
        if (mat.pbrMetallicRoughness) {
          delete mat.pbrMetallicRoughness.baseColorTexture;
          delete mat.pbrMetallicRoughness.metallicRoughnessTexture;
        }
      }
    },
  })).parseAsync(bytes, '')).scene;
export async function loadPreparedLod(level,{untextured=false}={}){
  const sha=level.sha256??level.sha;
  if(typeof sha!=='string'||!/^([a-f0-9]{64})$/.test(sha))throw Error('LOD source requires its content identity');
  return sceneLodAssetPool.acquire((untextured?'gi:':'')+sha,async()=>{
    const response=await fetch(level.source??('/api/read?root=generated-meshes&path='+sha+'.glb'));
    if(!response.ok)throw Error('LOD source HTTP '+response.status);
    const bytes=await response.arrayBuffer();
    const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
    if(actual!==sha)throw Error('LOD content does not match its identity');
    return untextured?parseGiProxyGlb(bytes):(await new GLTFLoader().parseAsync(bytes,'')).scene;
  });
}

export function createVolumePrimitiveFixture(name = 'fire_sphere') {
  if (['lamellar_hook', 'lamellar_selected_hook'].includes(name)) {
    return createLamellarHookVolumePrimitiveFixture();
  }
  if (!['fire_sphere', 'fire_smoke_sphere'].includes(name)) return null;
  return {
    id: 'fixture-fire-smoke-sphere',
    kind: 'fire_smoke',
    shape: 'sphere',
    transform: {
      position: [0, -0.74, 0],
      rotation: [0, 0, 0],
      scale: [0.12, 0.12, 0.12],
    },
    channels: {
      density: 1,
      temperature: 1,
      fuel: 0.9,
      smoke: 1,
      emissive: 1,
      absorption: 0.85,
    },
    coupling: {
      source: 'route-fixture',
      targetHook: 'native-fluid-source',
    },
    simulation: {
      sourceRadius: 0.12,
      flowRate: 0.15,
      vorticity: 2.65,
    },
    render: {
      radiance: 1.65,
      glow: 1.15,
    },
  };
}

export function createLamellarHookVolumePrimitiveFixture() {
  return {
    id: 'fixture-lamellar-hook-selected',
    kind: 'lamellar_hook_emitter',
    shape: 'hook-derived',
    couplingSource: 'lamellar',
    targetHookId: 'lamellar-0-0-selected',
    topologyAuthority: 'placeholder',
    placeholderContract: LAMELLAR_PLACEHOLDER_CONTRACT,
    transform: {
      position: [0.18, -0.58, 0.16],
      rotation: [0, 0, 0],
      scale: [0.11, 0.11, 0.11],
    },
    channels: {
      density: 0.72,
      temperature: 0.86,
      fuel: 0.42,
      smoke: 0.58,
      emissive: 0.78,
      absorption: 0.58,
    },
    coupling: {
      source: 'lamellar',
      couplingSource: 'lamellar',
      targetHookId: 'lamellar-0-0-selected',
      witnessIdentity: 'kaminos-lamellar-witness-v0',
      effectiveRoute: 'sphere-domain-section-segment-witness-v0',
      routeGate: 'kaminos_lamellar_witness=1',
      controlIds: ['lamellar-view', 'lamellar-cut-radius', 'lamellar-layer-count'],
      placeholderContract: LAMELLAR_PLACEHOLDER_CONTRACT,
    },
    lamellarHook: {
      bandId: 'lamellar-0-0-selected',
      layerIndex: 0,
      bandIndex: 0,
      role: 'selected',
      centerlineSamples: [[0.32, -0.42, 0.18], [0.18, -0.28, 0.37], [0.02, -0.08, 0.48]],
      rimMask: 0.92,
      innerExposure: 0.66,
      shellOcclusion: 0.32,
      emissiveCatch: 0.78,
      placeholderContract: LAMELLAR_PLACEHOLDER_CONTRACT,
    },
    simulation: {
      sourceRadius: 0.11,
      flowRate: 0.18,
      vorticity: 2.25,
    },
    render: {
      radiance: 1.45,
      glow: 1.05,
    },
  };
}

export function makeSceneObjectId(prefix = 'object') {
  if (crypto?.randomUUID) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function disposeObjectTree(object) {
  sceneMaterials.releaseObject(object);
  releasePreparedRoot(object);releaseInitialBeautyLevels(object);
  if(object.userData?.disposeAshObject){object.userData.disposeAshObject();for(const [id,ash] of authoredAsh)if(ash.root===object)authoredAsh.delete(id);return;}
  sceneBurning?.forget(object);
  for(const child of [...(object.children||[])])if(child.userData?.kaminosRepetitionCopy)disposeRepetitionCopy(child);
  if(object.userData?.disposeBrazierRoom){object.userData.disposeBrazierRoom();return;}
  object.traverse(child => {
    if(child.isSurfaceSplatObject)child.dispose();
    if (child.geometry) child.geometry.dispose();
    if (child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        for (const prop of ['map','roughnessMap','metalnessMap','normalMap','displacementMap','envMap','aoMap','emissiveMap','alphaMap']) {
          if (m[prop]) { m[prop].dispose(); m[prop] = null; }
        }
        m.dispose();
      }
    }
  });
}

export function shouldClearSceneForImport(options = {}) {
  if (Object.prototype.hasOwnProperty.call(options, 'clear')) return options.clear !== false;
  return !document.getElementById('append-import-toggle')?.checked;
}

export function sceneObjectTransformState(object) {
  return sharedSceneObjectTransformState(object);
}

export function identitySceneTransform() {
  return {
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  };
}

export function primaryAuthoredFlameSource(){return workingScene.objects.find(record=>record.id===FLAME_EMITTER_ID)??workingScene.objects.find(record=>record.type===FLAME_EMITTER_TYPE)??null;}

export function cloneTransformState(transform = {}) {
  const identity = identitySceneTransform();
  return {
    position: numberTriplet(transform?.position, identity.position),
    rotation: numberTriplet(transform?.rotation, identity.rotation),
    scale: numberTriplet(transform?.scale, identity.scale),
  };
}

export function applySceneObjectTransformState(object, transform = {}) {
  return sharedApplySceneObjectTransformState(object, transform);
}

export function numberTriplet(value, fallback) {
  if (!Array.isArray(value) || value.length !== 3) return [...fallback];
  const parsed = value.map(Number);
  return parsed.every(Number.isFinite) ? parsed : [...fallback];
}

export function splatSceneTransformState(record) {
  if (!record) return identitySceneTransform();
  return cloneTransformState(record.sceneTransform || sceneObjectTransformState(record.object));
}

export function selectedSceneObjectEntry() {
  return workingScene.objects.find(obj => obj.id === workingScene.activeObjectId) || null;
}

export function selectedSceneGroupEntry() {
  return workingScene.groups.find(group => group.id === workingScene.activeGroupId) || null;
}

export function sceneObjectDisplayLabel(record) {
  return record?.label || record?.fileName || record?.id || 'Object';
}

export function sceneGroupDisplayLabel(group) {
  return group?.label || group?.id || 'Group';
}

export function pruneSceneGroups() {
  workingScene.pruneGroups();
}

export function localLiquidEmitterRecords() {
  return workingScene.objects.filter(entry => entry.type === LOCAL_LIQUID_EMITTER_TYPE).map(entry => ({
    id: entry.id,
    label: sceneObjectDisplayLabel(entry),
    type: entry.type,
    transform: sceneObjectTransformState(entry.object),
    localLiquidEmitter: structuredClone(entry.localLiquidEmitter),
  }));
}

export function registerSceneObject(object, metadata = {}, {activate = true} = {}) {
  return registerAuthoredSceneObject(object,metadata,{createId:kind=>makeSceneObjectId(kind),copyTransform:value=>cloneTransformState(value),
    readTransform:root=>sceneObjectTransformState(root),membership:()=>sceneMembership,changed:()=>sceneDocument.authoringChanged()},{activate});
}

export function removeSceneObjectInternal(id, options = {}) {
  return sceneMembership.remove(id,options);
}

export function clearScene(options={}) {return sceneLifecycle.clear(options);}

export function setInfo(msg) {
  document.getElementById('info-bar').textContent = msg;
  window._kaminosDirty?.();
}

export function fingerFluidPyroCompositionRequested(params = new URLSearchParams(window.location.search)) {
  return params.get('finger_fluid_pyro_composition') === '1';
}

export async function grFetchApi(endpoint, params = {}) {
  const qs = new URLSearchParams(params).toString();
  try {
    const resp = await fetch(`/api/${endpoint}?${qs}`);
    return await resp.json();
  } catch {
    return { error: 'Server not reachable. Use serve.py instead of python3 -m http.server' };
  }
}

export function greenroomHumanizeName(value, fallback = 'Untitled') {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  const basename = raw.split(/[\\/]/).pop() || raw;
  const stem = basename.replace(/\.[^.]+$/, '');
  const tokens = stem.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!tokens.length) return fallback;
  return tokens.map(token => {
    const lower = token.toLowerCase();
    if (['mlx', 'glb', 'obj'].includes(lower)) return lower.toUpperCase();
    if (['qem', 'vs3d'].includes(lower)) return lower[0].toUpperCase() + lower.slice(1);
    if (/^[A-Z0-9]{2,5}$/.test(token)) return token;
    return lower[0].toUpperCase() + lower.slice(1);
  }).join(' ');
}

export function kaminosApiReadRouteFromUrl(value) {
  if (!value) return null;
  try {
    const parsed = new URL(value, window.location.href);
    if (parsed.pathname !== '/api/read') return null;
    const requestedRoot = parsed.searchParams.get('root');
    const requestedPath = parsed.searchParams.get('path');
    if (!requestedRoot || !requestedPath) return null;
    return {
      requestedRoot,
      requestedPath,
      sourceParam: 'api_read_url',
    };
  } catch {
    return null;
  }
}

// --- Scene Save/Load ---
export function provenanceForSource(source) {
  if (!source) return null;
  const provenance = {};
  const jobMatch = source.match(/job_id=([^&]+)/);
  if (jobMatch) provenance.greenroom_job_id = jobMatch[1];
  provenance.source_url = source;
  if (source.startsWith('demos/')) {
    provenance.source_group = 'demo';
  } else if (source.startsWith('/api/job-output')) {
    provenance.source_group = 'greenroom';
  } else if (source.startsWith('/api/read?root=scratch')) {
    provenance.source_group = 'scratch';
  } else {
    provenance.source_group = 'local';
  }
  return provenance;
}

export function serializeSceneObject(entry) {
  return sceneRecords.serialize(entry);
}

export function sceneSelectionMembers(ids=workingScene.selection.ids){return [...new Set(ids.flatMap(id=>id==='flame-field'||id==='water-field'?[]:id.startsWith('@group:')?workingScene.groups.find(g=>g.id===id.slice(7))?.objectIds||[]:[id]))];}

export function applyMaterialStateToObject(object, state) {
  return sharedApplyMaterialStateToObject(object, state);
}

import {authoredMlsInlets,authoredMlsCellSize,authoredMlsParticleVolume} from './authored-mls-water.mjs';
import {describeAuthoredWaterDrop,resolveAuthoredWaterSampling} from './authored-water-drop.mjs';
import {createFingerFluidBoxReference} from './finger-fluid-box-fixtures.mjs';
import {
  LOCAL_LIQUID_EMITTER_SCHEMA,
  LOCAL_LIQUID_EMITTER_SOURCE,
  LOCAL_LIQUID_EMITTER_TYPE,
  defaultLocalLiquidSetup,
  normalizeLocalLiquidEmitter,
  normalizeLocalLiquidEmitterPose,
  normalizeLocalLiquidSetup,
} from './local-liquid-setup.mjs';

const clone = value => structuredClone(value);

export const DEFAULT_WATER_EMITTER = Object.freeze({schema:LOCAL_LIQUID_EMITTER_SCHEMA,mode:'continuous',baseRadius:.08,strength:1.15,rate:120,volumeRate:.005,lifetimeSeconds:null});

export function mergeAndValidateLocalLiquidEmitterPose(settings, currentPose, patch = {}) {
  const pose = normalizeLocalLiquidEmitterPose({ ...currentPose, ...patch });
  normalizeLocalLiquidEmitter(settings, pose);
  return pose;
}

export function createLocalLiquidEmitterSceneRecord({
  id,
  transform,
  settings = DEFAULT_WATER_EMITTER,
  label = 'Water emitter',
  fileName = label,
  groupId = null,
  createdAt = new Date().toISOString(),
} = {}) {
  if (typeof id !== 'string' || !id.trim()) throw new Error('Water emitter requires a stable scene object id');
  const pose = normalizeLocalLiquidEmitterPose(transform);
  const checked = normalizeLocalLiquidEmitter(settings, pose);
  // Newly authored sources carry a physical flow; saved legacy scenes resolve
  // their former particles/s against the saved whole-scene sampling below.
  // EXPERIMENT: hold the default water volume at its three-samples-per-5cm-cell value.
  const emitter = {...checked,volumeRate:checked.volumeRate??checked.rate*(.05**3/3)};
  return {
    id,
    source: LOCAL_LIQUID_EMITTER_SOURCE,
    type: LOCAL_LIQUID_EMITTER_TYPE,
    fileName,
    label,
    groupId,
    createdAt,
    transform: pose,
    localLiquidEmitter: emitter,
  };
}

// Add proposes a new record. Duplicate and document restoration already have
// an authored transform and must never run this placement search.
export function planWaterSource({id,mode,target,sources,selectedId,objects,setup}) {
  if(!['finite_drop','continuous'].includes(mode))throw Error('Unknown water source type');
  // Restored records can omit defaults even though their previews are complete.
  const finite=sources.filter(row=>row.localLiquidEmitter.mode==='finite_drop')
    .map(row=>({...row,localLiquidEmitter:normalizeLocalLiquidEmitter(row.localLiquidEmitter,row.transform)}));
  const reference=finite.find(row=>row.id===selectedId)??finite[0];
  const transform=reference?clone(reference.transform):{
    position:[target[0],target[1]+1,target[2]],rotation:[0,0,0],scale:[1,1,1],
  };
  if(reference){
    // Try each adjacent center in order, preserving the original pose if
    // none fits. Manual placement (including intentional overlap) stays free.
    const sampling=resolveAuthoredWaterSampling(sources,setup??{});
    const drop=reference.localLiquidEmitter.drop,bounds=sampling.container??sampling.worldBounds;
    const width=drop.width*transform.scale[0],radius=Math.sqrt(3)*width/2;
    const candidates=[0,1,2].flatMap(axis=>[1,-1].map(sign=>
      transform.position.map((value,k)=>value+(k===axis?sign*width*1.8:0))));
    const vacant=candidates.find(position=>
      position.every((value,k)=>value-radius>=bounds.min[k]&&value+radius<=bounds.max[k])&&
      finite.every(row=>Math.hypot(...position.map((value,k)=>value-row.transform.position[k]))>=
        radius+Math.sqrt(3)*row.localLiquidEmitter.drop.width*row.transform.scale[0]/2));
    if(vacant)transform.position=vacant;
  }
  const stream=mode==='continuous';
  if(stream){transform.rotation=[Math.PI/2,0,0];transform.scale=[1,1,1];}
  const settings=stream?DEFAULT_WATER_EMITTER:reference?.localLiquidEmitter??{
    schema:LOCAL_LIQUID_EMITTER_SCHEMA,mode,drop:{width:.5,samplesPerUnit:48},
  };
  const used=new Set(objects.map(row=>row.label||row.fileName||row.id));
  const base=stream?'Water emitter':'Water volume';
  let label=base;
  for(let n=2;used.has(label);n++)label=base+' '+n;
  return createLocalLiquidEmitterSceneRecord({id,label,transform,settings});
}

export function isLocalLiquidEmitterSceneRecord(record) {
  return record?.type === LOCAL_LIQUID_EMITTER_TYPE
    && record?.source === LOCAL_LIQUID_EMITTER_SOURCE
    && typeof record?.id === 'string'
    && !!record.id;
}

export function createWaterDropPreview(THREE,record,sampling){
    const d=describeAuthoredWaterDrop(record.localLiquidEmitter.drop,record.transform,sampling),n=d.samplesAcross,width=d.representedWidth/record.transform.scale[0];
    // The owner's release lattice, without a GPU solver or any simulation ticks.
    // One instanced draw; transient source data is released after construction.
    const {population}=createFingerFluidBoxReference({resolution:n,blockWidth:1});
    const preview=new THREE.InstancedMesh(new THREE.IcosahedronGeometry(width/n*.35,0),new THREE.MeshBasicMaterial({color:0x68d4e3,transparent:true,opacity:.55,depthWrite:false}),population.particleCount);
    const matrix=new THREE.Matrix4(),data=population.particleData;
    for(let i=0;i<population.particleCount;i++){const o=i*16;matrix.makeTranslation(data[o]*width,(data[o+1]-.9)*width,data[o+2]*width);preview.setMatrixAt(i,matrix);}
    preview.instanceMatrix.needsUpdate=true;preview.computeBoundingSphere();
    preview.name='Initial water particles';preview.userData.kaminosWaterPreview=true;
    preview.userData.initialParticleCount=population.particleCount;preview.userData.initialStateOnly=true;
    preview.userData.glyphRadius=width/n*.35;preview.userData.spacing=width/n;preview.userData.requestedVolume=d.requestedVolume;preview.userData.representedVolume=d.worldVolume;preview.userData.relativeVolumeError=d.relativeVolumeError;
    return preview;
}

export function createLocalLiquidEmitterObject(THREE, input, {sampling=null}={}) {
  if (!THREE?.Group || !THREE?.Mesh || !THREE?.CylinderGeometry || !THREE?.MeshStandardMaterial) {
    throw new Error('Water emitter scene objects require the current host Three.js constructors');
  }
  const savedRecord = input?.type === LOCAL_LIQUID_EMITTER_TYPE
    || input?.source === LOCAL_LIQUID_EMITTER_SOURCE
    || Object.hasOwn(input || {}, 'localLiquidEmitter');
  if (savedRecord && !isLocalLiquidEmitterSceneRecord(input)) {
    throw new Error('Malformed authored water emitter scene object; stable id, type, and source identity are required');
  }
  if (savedRecord && (!input.localLiquidEmitter || typeof input.localLiquidEmitter !== 'object')) {
    throw new Error(`Authored water emitter "${input.id}" is missing its saved settings`);
  }
  const record = createLocalLiquidEmitterSceneRecord({
    ...input,
    settings: savedRecord ? input.localLiquidEmitter : input?.settings,
  });
  const object = new THREE.Group();
  object.name = record.label;
  object.position.fromArray(record.transform.position);
  object.rotation.set(...record.transform.rotation);
  object.scale.fromArray(record.transform.scale);

  if(record.localLiquidEmitter.mode==='finite_drop'){
    const preview=createWaterDropPreview(THREE,record,sampling);
    object.add(preview);
    const guide=new THREE.Mesh(new THREE.BoxGeometry(record.localLiquidEmitter.drop.width,record.localLiquidEmitter.drop.width,record.localLiquidEmitter.drop.width),new THREE.MeshBasicMaterial({color:0xe4bd76,wireframe:true,transparent:true,opacity:.7,depthWrite:false}));
    guide.name='Water initial volume';guide.userData.kaminosWaterSourceGuide=true;guide.visible=false;object.add(guide);
    object.userData.kaminosSceneObject={...record,localLiquidEmitter:clone(record.localLiquidEmitter)};
    return {object,record};
  }

  const bodyMaterial = new THREE.MeshStandardMaterial({ color: 0x4a8588, metalness: 0.22, roughness: 0.42 });
  const nozzleMaterial = new THREE.MeshStandardMaterial({ color: 0xd0e7e4, metalness: 0.12, roughness: 0.28 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.072, 0.2, 18), bodyMaterial);
  body.rotation.x = Math.PI / 2;
  body.position.z = -0.07;
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.052, 0.04, 18), nozzleMaterial);
  nozzle.rotation.x = Math.PI / 2;
  nozzle.position.z = 0.04;
  object.add(body, nozzle);
  object.userData.kaminosSceneObject = {
    id: record.id,
    source: record.source,
    type: record.type,
    fileName: record.fileName,
    label: record.label,
    groupId: record.groupId,
    createdAt: record.createdAt,
    localLiquidEmitter: clone(record.localLiquidEmitter),
  };
  return { object, record };
}

export function normalizeLocalLiquidSceneDocument(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('Authored liquid scene document must be an object');
  }
  if (Object.hasOwn(document, 'objects') && !Array.isArray(document.objects)) {
    throw new Error('Authored scene objects must be an array when present');
  }
  const objects = document.objects || [];
  const hasDomain = Object.hasOwn(document, 'localLiquid') && document.localLiquid != null;
  const setup = hasDomain ? normalizeLocalLiquidSetup(document.localLiquid) : null;
  const claimedEmitters = objects.filter(record => record?.type === LOCAL_LIQUID_EMITTER_TYPE
    || record?.source === LOCAL_LIQUID_EMITTER_SOURCE
    || (Object.hasOwn(record || {}, 'localLiquidEmitter') && record.localLiquidEmitter != null));
  for (const record of claimedEmitters) {
    if (!isLocalLiquidEmitterSceneRecord(record)) {
      throw new Error('Malformed authored water emitter scene object; stable id, type, and source identity are required');
    }
    if (!record.localLiquidEmitter || typeof record.localLiquidEmitter !== 'object') {
      throw new Error(`Authored water emitter "${record.id}" is missing its saved settings`);
    }
  }
  const legacyParticleVolume=authoredMlsParticleVolume(authoredMlsCellSize(claimedEmitters,setup??{}));
  const emitters = claimedEmitters.map(record => createLocalLiquidEmitterSceneRecord({
    id: record.id,
    transform: record.transform,
    settings: {...record.localLiquidEmitter,volumeRate:record.localLiquidEmitter.volumeRate??(record.localLiquidEmitter.rate??1200)*legacyParticleVolume},
    label: record.label,
    fileName: record.fileName,
    groupId: record.groupId,
    createdAt: record.createdAt,
  }));
  if (emitters.length && !setup) {
    throw new Error('Authored water emitters require a saved local liquid domain');
  }
  const sceneIdCounts = new Map();
  for (const record of objects) {
    if (typeof record?.id === 'string') sceneIdCounts.set(record.id, (sceneIdCounts.get(record.id) || 0) + 1);
  }
  if (new Set(emitters.map(record => record.id)).size !== emitters.length
      || emitters.some(record => sceneIdCounts.get(record.id) !== 1)) {
    throw new Error('Authored water emitter scene object ids must be unique across the scene');
  }
  if (setup?.legacySource && emitters.length === 0) {
    const source = setup.legacySource;
    const occupiedIds = new Set(objects.map(record => record?.id).filter(id => typeof id === 'string'));
    let legacyId = 'local-liquid-emitter-legacy';
    for (let suffix = 2; occupiedIds.has(legacyId); suffix += 1) {
      legacyId = `local-liquid-emitter-legacy-${suffix}`;
    }
    emitters.push(createLocalLiquidEmitterSceneRecord({
      id: legacyId,
      transform: {
        position: [source.x, source.y, source.z],
        rotation: [Math.atan2(0.25, 1), 0, 0],
        scale: [1, 1, 1],
      },
      settings: {
        schema: LOCAL_LIQUID_EMITTER_SCHEMA,
        baseRadius: source.radius,
        strength: source.strength,
        rate: source.rate,
      },
    }));
  }
  const authoredDomain = setup?.legacySource
    ? (({ legacySource, ...domain }) => domain)(setup)
    : setup;
  if (authoredDomain && emitters.length) authoredMlsInlets(emitters,Date.now(),1,authoredMlsCellSize(emitters,authoredDomain));
  return { setup: authoredDomain, emitters };
}

export function localLiquidRuntimeSourceState(document, generation = 1) {
  const { setup, emitters } = normalizeLocalLiquidSceneDocument(document);
  return {
    domain: setup ? clone(setup) : null,
    emitters: clone(emitters),
    // Empty authored membership is an explicit stop-injection update. Keeping
    // a null packet here would let the mounted host retain a deleted inlet.
    inletPacket: setup ? authoredMlsInlets(emitters,Date.now(),generation,authoredMlsCellSize(emitters,setup)) : null,
    participation: setup ? 'authored-domain-present' : 'no-authored-domain',
  };
}

export function defaultLocalLiquidSceneDomain() {
  return defaultLocalLiquidSetup();
}

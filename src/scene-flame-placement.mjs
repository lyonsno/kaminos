// Editor-agnostic flame-domain and emitter placement controller.
// Free of DOM globals, Three.js scene helpers, and workbench stage state so both
// the main-thread authoring page and worker-owned fire runtimes can share one
// transactional placement owner with zero raw state setters.
import {
  FLAME_EMITTER_ID,
  FLAME_EMITTER_TYPE,
  defaultFlameEmitterPose,
  flameDomainTranslationForAcceptedPose,
  flamePoseFromImmersedControls,
  flamePoseInDomain,
  flamePoseToDomain,
  immersedControlsForFlamePose,
  normalizeFlameDomainScale,
  normalizeFlameDomainTranslation,
  normalizeFlameEmitterPose,
} from './scene-flame-emitter.mjs';

export function checkedFlameDomainPose(value) {
  const pose = normalizeFlameEmitterPose(value);
  if (pose.scale[0] === 0) throw new Error('Flame domain scale must be positive and finite');
  if (pose.rotation.some(component => component !== 0)) {
    throw new Error('The simulation box stays aligned with world axes; use Move or uniform Scale');
  }
  return pose;
}

export function domainTransformForPose(value) {
  const pose = checkedFlameDomainPose(value);
  const scale = pose.scale[0];
  return {
    translation: [pose.position[0], pose.position[1] - scale, pose.position[2]],
    scale,
  };
}

export function acceptedFlameDomainPose(translation = [0, 0, 0], scale = 1) {
  const checkedTranslation = normalizeFlameDomainTranslation(translation);
  const checkedScale = normalizeFlameDomainScale(scale);
  return {
    position: [checkedTranslation[0], checkedTranslation[1] + checkedScale, checkedTranslation[2]],
    rotation: [0, 0, 0],
    scale: [checkedScale, checkedScale, checkedScale],
  };
}

export function flameDomainTopYFromDimensions(dims) {
  return Array.isArray(dims) && dims.length === 3 && dims[0] > 0
    ? -1 + (2 * dims[1]) / dims[0]
    : 3;
}

function cloneDraft(draft) {
  return draft ? structuredClone(draft) : null;
}

export function createSceneFlamePlacement(initialAdapters = {}) {
  let adapters = { ...initialAdapters };
  let emitterPose = initialAdapters.initialEmitterPose
    ? normalizeFlameEmitterPose(initialAdapters.initialEmitterPose)
    : defaultFlameEmitterPose();
  let domainTranslation = initialAdapters.initialDomainTranslation
    ? normalizeFlameDomainTranslation(initialAdapters.initialDomainTranslation)
    : [0, 0, 0];
  let domainScale = initialAdapters.initialDomainScale !== undefined
    ? normalizeFlameDomainScale(initialAdapters.initialDomainScale)
    : 1;
  let followSource = initialAdapters.initialFollowSource !== undefined
    ? Boolean(initialAdapters.initialFollowSource)
    : true;
  let domainDraft = initialAdapters.initialDomainDraft
    ? checkedFlameDomainPose(initialAdapters.initialDomainDraft)
    : null;
  let injectionSuspended = Boolean(initialAdapters.initialInjectionSuspended ?? false);

  function snapshot() {
    return {
      emitterPose: structuredClone(emitterPose),
      domainTranslation: [...domainTranslation],
      domainScale,
      followSource,
      domainDraft: cloneDraft(domainDraft),
      injectionSuspended,
    };
  }

  function notify() {
    adapters.onStateChange?.(snapshot());
  }

  notify();

  function hasRuntimeDomainRelocator() {
    if (typeof adapters.hasRuntimeDomainRelocator === 'function') {
      return Boolean(adapters.hasRuntimeDomainRelocator());
    }
    return typeof adapters.relocateRuntimeDomain === 'function';
  }

  function hasRuntimeEmitterWriter() {
    if (typeof adapters.hasRuntimeEmitterWriter === 'function') {
      return Boolean(adapters.hasRuntimeEmitterWriter());
    }
    return typeof adapters.applyRuntimeEmitterPose === 'function';
  }

  function relocateDomain(nextTranslation, nextScale = domainScale) {
    const next = normalizeFlameDomainTranslation(nextTranslation);
    const scale = normalizeFlameDomainScale(nextScale);
    if (scale === domainScale && next.every((value, index) => value === domainTranslation[index])) {
      return false;
    }
    const previous = domainTranslation;
    const previousScale = domainScale;
    domainTranslation = next;
    domainScale = scale;
    notify();
    try {
      adapters.relocateRuntimeDomain?.(next, scale);
    } catch (error) {
      domainTranslation = previous;
      domainScale = previousScale;
      notify();
      adapters.relocateRuntimeDomain?.(previous, previousScale);
      throw error;
    }
    domainDraft = null;
    notify();
    adapters.refreshPreview?.();
    return true;
  }

  function writeEmitterPose(value, id = null) {
    const primary = adapters.primarySource?.() ?? null;
    const entry = id ? (adapters.findSource?.(id) ?? null) : primary;
    if (id && id !== (primary?.id ?? FLAME_EMITTER_ID) && !entry) {
      throw new Error('Flame source is not in the scene');
    }
    if (entry && entry !== primary) {
      if (typeof adapters.isSourceEntry === 'function' && !adapters.isSourceEntry(entry)) {
        throw new Error('Flame source is not in the scene');
      }
      const before = adapters.readSourcePose(entry);
      const next = normalizeFlameEmitterPose(value);
      try {
        adapters.writeSourcePose(entry, next);
        adapters.syncSources?.();
      } catch (error) {
        adapters.writeSourcePose(entry, before);
        throw error;
      }
      return structuredClone(next);
    }

    const next = normalizeFlameEmitterPose(value);
    adapters.projectSourceControls?.(entry);
    const wasSuspended = injectionSuspended;
    if (!hasRuntimeEmitterWriter()) {
      throw new Error('The ordinary flame source is not mounted');
    }
    const receipt = adapters.readEmitterReceipt?.() ?? null;
    if (receipt?.effective?.family === 'cluster') {
      throw new Error('Choose an analytic flame emitter before placing its source');
    }
    const authoredPresent = Boolean(adapters.isAuthoredFlamePresent?.() ?? true);
    const originInsideGrid = authoredPresent
      && flamePoseInDomain(next, domainTranslation, domainScale, adapters.readDomainShape?.() ?? {});
    if (originInsideGrid) {
      try {
        adapters.applyRuntimeEmitterPose(next, { sourceEnabled: true });
        injectionSuspended = false;
      } catch (error) {
        if (!/generated emitter support exceeds volume-local analytic bounds/.test(error?.message || '')) {
          throw error;
        }
        adapters.applyRuntimeEmitterPose(next, { sourceEnabled: false });
        injectionSuspended = true;
      }
    } else {
      adapters.applyRuntimeEmitterPose(next, { sourceEnabled: false });
      injectionSuspended = true;
    }
    emitterPose = next;
    notify();
    if (entry) adapters.writeSourcePose?.(entry, next);
    adapters.ensureEmitter?.();
    adapters.syncSources?.();
    if (wasSuspended !== injectionSuspended) {
      const world = Boolean(adapters.isWorldSourceSupplyEnabled?.());
      adapters.reportInfo?.(
        injectionSuspended
          ? (world
              ? 'Flame source is outside the world envelope; existing gas continues'
              : 'Flame source support outside current grid: injection paused; drag continues')
          : (world
              ? 'Flame source supplies the world field'
              : 'Flame source returned to the current simulation grid'),
      );
      adapters.renderObjectList?.();
    }
    return structuredClone(emitterPose);
  }

  function previewDomain(value) {
    const pose = checkedFlameDomainPose(value);
    const next = domainTransformForPose(pose);
    const previous = [...domainTranslation];
    const previousScale = domainScale;
    const previousDraft = domainDraft;
    if (!hasRuntimeDomainRelocator() || !hasRuntimeEmitterWriter()) {
      throw new Error('The flame simulation is not mounted');
    }
    const authoredPresent = Boolean(adapters.isAuthoredFlamePresent?.() ?? true);
    const receipt = adapters.readEmitterReceipt?.() ?? null;
    if (authoredPresent && receipt?.requested?.sourceLaw === 'immersed-source') {
      immersedControlsForFlamePose(
        receipt.requested,
        flamePoseToDomain(emitterPose, next.translation, next.scale),
        false,
      );
    }
    const analytic = authoredPresent && receipt?.effective?.family !== 'cluster';
    const relocate = adapters.relocateDomainHook ?? relocateDomain;
    const rewriteEmitter = adapters.writeEmitterPoseHook ?? writeEmitterPose;
    try {
      if (relocate(next.translation, next.scale) && analytic) {
        rewriteEmitter(emitterPose);
      }
    } catch (error) {
      relocate(previous, previousScale);
      if (analytic) rewriteEmitter(emitterPose);
      domainDraft = previousDraft;
      notify();
      throw error;
    }
    domainDraft = pose;
    notify();
    adapters.refreshPreview?.();
    return structuredClone(pose);
  }

  function clearDraft() {
    domainDraft = null;
    notify();
    adapters.refreshPreview?.();
  }

  function settleDomainEdit(event) {
    if (event.operation !== 'commit' && typeof event.afterContext !== 'boolean') {
      throw new Error('Flame domain follow-source must be Boolean');
    }
    previewDomain(event.after);
    followSource = event.operation === 'commit' ? false : event.afterContext;
    domainDraft = null;
    notify();
    adapters.refreshPreview?.();
    adapters.reportInfo?.(
      adapters.isWorldSourceSupplyEnabled?.()
        ? 'Fine coverage moved; overlapping detail and World gas continue'
        : 'Simulation box changed; overlapping gas retained · newly covered space starts as ambient',
    );
  }

  function writeDomainPlacement(value) {
    if (value?.followSource !== undefined && typeof value.followSource !== 'boolean') {
      throw new Error('Flame domain follow-source must be Boolean');
    }
    const nextFollow = value?.followSource === undefined ? followSource : value.followSource;
    previewDomain(value);
    followSource = nextFollow;
    domainDraft = null;
    notify();
    adapters.refreshPreview?.();
    return readDomainPlacement();
  }

  function followDomain(translation) {
    const nextTranslation = normalizeFlameDomainTranslation([...translation]);
    const previous = [domainTranslation, followSource, domainDraft];
    domainTranslation = nextTranslation;
    followSource = false;
    domainDraft = null;
    notify();
    const rewriteEmitter = adapters.writeEmitterPoseHook ?? writeEmitterPose;
    const place = () => {
      rewriteEmitter(emitterPose);
      adapters.refreshPreview?.();
    };
    try {
      place();
      return adapters.readLocalPrimitives ? adapters.readLocalPrimitives() : [];
    } catch (error) {
      [domainTranslation, followSource, domainDraft] = previous;
      notify();
      try {
        place();
      } catch {
        // Report the primary failure after best-effort restore in the prior domain.
      }
      throw error;
    }
  }

  function settleDomainForEmitterPose(pose, targetDomain = null) {
    if ((adapters.countFlameSources?.() ?? 0) > 1) return false;
    if (!targetDomain && (adapters.isWorldSourceSupplyEnabled?.() || !followSource)) return false;
    const next = targetDomain
      ? normalizeFlameDomainTranslation(targetDomain)
      : flameDomainTranslationForAcceptedPose(pose, domainTranslation, {
          injectionSuspended,
          scale: domainScale,
          shape: adapters.readDomainShape?.() ?? {},
        });
    const previous = [...domainTranslation];
    const previousScale = domainScale;
    const relocate = adapters.relocateDomainHook ?? relocateDomain;
    const rewriteEmitter = adapters.writeEmitterPoseHook ?? writeEmitterPose;
    if (!relocate(next)) {
      adapters.reportInfo?.(
        injectionSuspended
          ? 'Flame source support exceeds the current grid: injection paused'
          : 'Flame source moved within the current grid; the field continues',
      );
      return false;
    }
    try {
      rewriteEmitter(pose);
    } catch (error) {
      relocate(previous, previousScale);
      throw error;
    }
    adapters.reportInfo?.(
      injectionSuspended
        ? 'Flame source support still exceeds the relocated grid: injection paused'
        : 'Fine coverage moved to the released source; overlapping gas retained',
    );
    return true;
  }

  function relocateAutomaticCoverage(target) {
    const before = { translate: [...domainTranslation], scale: domainScale };
    const relocate = adapters.relocateDomainHook ?? relocateDomain;
    const rewriteEmitter = adapters.writeEmitterPoseHook ?? writeEmitterPose;
    try {
      relocate(target.translate, target.scale);
      if (adapters.primarySource?.()) rewriteEmitter(emitterPose);
      else adapters.syncSources?.();
    } catch (error) {
      relocate(before.translate, before.scale);
      if (adapters.primarySource?.()) rewriteEmitter(emitterPose);
      else adapters.syncSources?.();
      throw error;
    }
  }

  function adoptSourcePose(pose) {
    emitterPose = normalizeFlameEmitterPose(pose);
    notify();
    return structuredClone(emitterPose);
  }

  function adoptEmitterPoseFromImmersedControls(controlsSnapshot) {
    emitterPose = normalizeFlameEmitterPose(
      flamePoseFromImmersedControls(controlsSnapshot, domainTranslation, emitterPose, domainScale),
    );
    notify();
    return structuredClone(emitterPose);
  }

  function recordCockpitEmitterApplication(receipt, { pose = emitterPose, sourceLaw, sourceEnabled, authoredPresent } = {}) {
    if (sourceLaw === 'immersed-source' && typeof sourceEnabled === 'boolean') {
      const present = authoredPresent === undefined
        ? Boolean(adapters.isAuthoredFlamePresent?.() ?? true)
        : Boolean(authoredPresent);
      injectionSuspended = present && !sourceEnabled;
      notify();
    }
    if (receipt?.requested) receipt.requested.worldEmitterPose = structuredClone(pose);
    if (receipt?.effective) {
      receipt.effective.worldEmitterPose = structuredClone(pose);
      receipt.effective.domainTranslation = [...domainTranslation];
      receipt.effective.domainScale = domainScale;
    }
    return receipt;
  }

  function enforcePluralSourceFollow(sourceCount = adapters.countFlameSources?.() ?? 0) {
    if (sourceCount > 1 && followSource) {
      followSource = false;
      notify();
    }
    return followSource;
  }

  function syncWorldSourceSuspension() {
    if (adapters.isWorldSourceSupplyEnabled?.()) {
      const present = Boolean(adapters.isAuthoredFlamePresent?.());
      injectionSuspended = present && !Boolean(adapters.isSourceInsideWorld?.(emitterPose));
      notify();
    }
    return injectionSuspended;
  }

  function restoreFollowSource(nextFollow) {
    if (typeof nextFollow !== 'boolean') {
      throw new Error('Flame domain follow-source must be Boolean');
    }
    followSource = nextFollow;
    notify();
    return followSource;
  }

  function restoreFollowSourceFromHistory(before) {
    if (before && before.followSource !== undefined) {
      return restoreFollowSource(before.followSource);
    }
    return followSource;
  }

  function resetDefaultEmitter({ applyRuntime = false } = {}) {
    emitterPose = defaultFlameEmitterPose();
    injectionSuspended = false;
    notify();
    if (applyRuntime) adapters.applyRuntimeEmitterPose?.(emitterPose);
  }

  function beginDocumentRestore() {
    const saved = {
      emitterPose: structuredClone(emitterPose),
      domainTranslation: [...domainTranslation],
      domainScale,
      followSource,
      domainDraft: cloneDraft(domainDraft),
      injectionSuspended,
    };
    const relocate = adapters.relocateDomainHook ?? relocateDomain;
    return {
      resetDefaultEmitter,
      applyPlan(restorePlan) {
        const nextFollow = restorePlan.flameDomainFollowSource ?? true;
        if (typeof nextFollow !== 'boolean') {
          throw new Error('Flame domain follow-source must be Boolean');
        }
        relocate(restorePlan.flameDomainTranslation || [0, 0, 0], restorePlan.flameDomainScale ?? 1);
        followSource = nextFollow;
        notify();
      },
      rollback() {
        relocate(saved.domainTranslation, saved.domainScale);
        emitterPose = structuredClone(saved.emitterPose);
        followSource = saved.followSource;
        domainDraft = cloneDraft(saved.domainDraft);
        injectionSuspended = saved.injectionSuspended;
        notify();
      },
    };
  }

  function readDomainState() {
    return {
      translation: [...domainTranslation],
      scale: domainScale,
      followSource,
    };
  }

  function readDomainPlacement() {
    return {
      ...acceptedFlameDomainPose(domainTranslation, domainScale),
      followSource,
    };
  }

  function connect(nextAdapters = {}) {
    const { onStateChange } = adapters;
    adapters = {
      ...adapters,
      ...nextAdapters,
      onStateChange: nextAdapters.onStateChange ?? onStateChange,
    };
    notify();
    return api;
  }

  const api = {
    connect,
    state: snapshot,
    emitterPose: () => structuredClone(emitterPose),
    domainTranslation: () => [...domainTranslation],
    domainScale: () => domainScale,
    followSource: () => followSource,
    domainDraft: () => cloneDraft(domainDraft),
    injectionSuspended: () => injectionSuspended,
    acceptedDomainPose: () => acceptedFlameDomainPose(domainTranslation, domainScale),
    currentDomainPose: () => structuredClone(domainDraft || acceptedFlameDomainPose(domainTranslation, domainScale)),
    currentDomainTransform: () => domainTransformForPose(domainDraft || acceptedFlameDomainPose(domainTranslation, domainScale)),
    emitterPoseInDomain: (pose = emitterPose) => flamePoseToDomain(pose, domainTranslation, domainScale),
    readDomainState,
    readDomainPlacement,
    relocateDomain,
    previewDomain,
    clearDraft,
    settleDomainEdit,
    writeDomainPlacement,
    followDomain,
    writeEmitterPose,
    settleDomainForEmitterPose,
    relocateAutomaticCoverage,
    adoptSourcePose,
    adoptEmitterPoseFromImmersedControls,
    recordCockpitEmitterApplication,
    enforcePluralSourceFollow,
    syncWorldSourceSuspension,
    restoreFollowSource,
    restoreFollowSourceFromHistory,
    resetDefaultEmitter,
    beginDocumentRestore,
  };
  return Object.freeze(api);
}

export { FLAME_EMITTER_TYPE };

// Editor-agnostic flame simulation-box geometry and domain placement transaction.
// Shared across worker-owned plural-source runtimes and the main-thread authoring page:
// zero DOM globals, zero workbench stage imports, zero single-emitter singleton,
// zero cockpit receipt coupling, and zero raw state setters.
import { checkedPose } from './scene-edit-session.mjs';
import {
  normalizeFlameDomainScale,
  normalizeFlameDomainTranslation,
  normalizeFlameEmitterPose,
} from './scene-flame-emitter.mjs';

export function checkedFlameDomainPose(value) {
  checkedPose(value);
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

export function createFlameDomainPlacement(initialAdapters = {}) {
  let adapters = { ...initialAdapters };
  let translation = initialAdapters.initialTranslation
    ? normalizeFlameDomainTranslation(initialAdapters.initialTranslation)
    : [0, 0, 0];
  let scale = initialAdapters.initialScale !== undefined
    ? normalizeFlameDomainScale(initialAdapters.initialScale)
    : 1;
  let followSource = initialAdapters.initialFollowSource !== undefined
    ? Boolean(initialAdapters.initialFollowSource)
    : true;
  let draft = initialAdapters.initialDraft
    ? checkedFlameDomainPose(initialAdapters.initialDraft)
    : null;

  function snapshot() {
    return {
      translation: [...translation],
      scale,
      followSource,
      draft: cloneDraft(draft),
    };
  }

  function notify() {
    adapters.onStateChange?.(snapshot());
  }

  notify();

  function assertMounted() {
    if (typeof adapters.isMounted === 'function' && !adapters.isMounted()) {
      throw new Error(adapters.unmountedMessage || 'Load a fire domain before placing it');
    }
  }

  function assertWriteMounted() {
    assertMounted();
    if (typeof adapters.isWriteMounted === 'function' && !adapters.isWriteMounted()) {
      throw new Error(adapters.unmountedMessage || 'Load a fire domain before placing it');
    }
  }

  function relocateCore(nextTranslation, nextScale = scale) {
    const checkedTranslation = normalizeFlameDomainTranslation(nextTranslation);
    const checkedScale = normalizeFlameDomainScale(nextScale);
    if (checkedScale === scale && checkedTranslation.every((value, index) => value === translation[index])) {
      return false;
    }
    const previousTranslation = translation;
    const previousScale = scale;
    translation = checkedTranslation;
    scale = checkedScale;
    notify();
    try {
      adapters.relocateRuntime?.(checkedTranslation, checkedScale);
    } catch (error) {
      translation = previousTranslation;
      scale = previousScale;
      notify();
      try {
        adapters.relocateRuntime?.(previousTranslation, previousScale);
      } catch {
        // Preserve the primary relocation refusal if best-effort runtime re-assertion also fails.
      }
      throw error;
    }
    return true;
  }

  function relocate(nextTranslation, nextScale = scale) {
    const previousTranslation = [...translation];
    const previousScale = scale;
    const previousDraft = draft;
    if (!relocateCore(nextTranslation, nextScale)) {
      return false;
    }
    try {
      draft = null;
      notify();
      adapters.refreshPreview?.();
    } catch (error) {
      relocateCore(previousTranslation, previousScale);
      draft = previousDraft;
      notify();
      try { adapters.refreshPreview?.(); } catch {}
      throw error;
    }
    return true;
  }

  function preview(value) {
    assertWriteMounted();
    const pose = checkedFlameDomainPose(value);
    const next = domainTransformForPose(pose);
    const previousTranslation = [...translation];
    const previousScale = scale;
    const previousDraft = draft;
    const prepared = adapters.validateFrame?.(next.translation, next.scale);
    const changed = next.scale !== scale || next.translation.some((component, index) => component !== translation[index]);
    let runtimeMoved = false;
    try {
      if (changed) {
        runtimeMoved = relocateCore(next.translation, next.scale);
        adapters.syncFrameSources?.(next.translation, next.scale, prepared);
      }
      draft = pose;
      notify();
      adapters.refreshPreview?.();
    } catch (error) {
      if (runtimeMoved) {
        relocateCore(previousTranslation, previousScale);
        const restoredPrepared = adapters.validateFrame?.(previousTranslation, previousScale);
        adapters.syncFrameSources?.(previousTranslation, previousScale, restoredPrepared);
      }
      draft = previousDraft;
      notify();
      try { adapters.refreshPreview?.(); } catch {}
      throw error;
    }
    return structuredClone(pose);
  }

  function clearDraft() {
    draft = null;
    notify();
    adapters.refreshPreview?.();
  }

  function read() {
    assertMounted();
    return {
      ...acceptedFlameDomainPose(translation, scale),
      followSource,
    };
  }

  function write(value) {
    assertWriteMounted();
    const pose = checkedFlameDomainPose(value);
    if (value?.followSource !== undefined && typeof value.followSource !== 'boolean') {
      throw new Error('Flame domain follow-source must be Boolean');
    }
    const previousTranslation = [...translation];
    const previousScale = scale;
    const previousFollow = followSource;
    const previousDraft = draft;
    const nextFollow = value?.followSource === undefined ? followSource : value.followSource;
    const next = domainTransformForPose(pose);
    const prepared = adapters.validateFrame?.(next.translation, next.scale);
    const changed = next.scale !== scale || next.translation.some((component, index) => component !== translation[index]);
    let runtimeMoved = false;
    try {
      if (changed) {
        runtimeMoved = relocateCore(next.translation, next.scale);
        adapters.syncFrameSources?.(next.translation, next.scale, prepared);
      }
      followSource = nextFollow;
      draft = null;
      notify();
      adapters.refreshPreview?.();
    } catch (error) {
      if (runtimeMoved) {
        relocateCore(previousTranslation, previousScale);
        const restoredPrepared = adapters.validateFrame?.(previousTranslation, previousScale);
        adapters.syncFrameSources?.(previousTranslation, previousScale, restoredPrepared);
      }
      followSource = previousFollow;
      draft = previousDraft;
      notify();
      try { adapters.refreshPreview?.(); } catch {}
      throw error;
    }
    return read();
  }

  function settleEdit(event) {
    if (event.operation !== 'commit' && typeof event.afterContext !== 'boolean') {
      throw new Error('Flame domain follow-source must be Boolean');
    }
    preview(event.after);
    followSource = event.operation === 'commit' ? false : event.afterContext;
    draft = null;
    notify();
    adapters.refreshPreview?.();
    return read();
  }

  function followRuntimeTranslation(nextTranslation, onMoved) {
    const checkedTranslation = normalizeFlameDomainTranslation([...nextTranslation]);
    const previous = [translation, followSource, draft];
    translation = checkedTranslation;
    followSource = false;
    draft = null;
    notify();
    try {
      const answer = onMoved?.(snapshot());
      return answer;
    } catch (error) {
      [translation, followSource, draft] = previous;
      notify();
      throw error;
    }
  }

  function restoreSnapshot({
    translation: nextTranslation = translation,
    scale: nextScale = scale,
    followSource: nextFollow = followSource,
    draft: nextDraft = null,
    relocate: shouldRelocate = false,
  } = {}) {
    const checkedTranslation = normalizeFlameDomainTranslation(nextTranslation);
    const checkedScale = normalizeFlameDomainScale(nextScale);
    if (typeof nextFollow !== 'boolean') {
      throw new Error('Flame domain follow-source must be Boolean');
    }
    const checkedDraft = nextDraft === null ? null : checkedFlameDomainPose(nextDraft);
    if (shouldRelocate) {
      relocate(checkedTranslation, checkedScale);
    } else {
      translation = checkedTranslation;
      scale = checkedScale;
    }
    followSource = nextFollow;
    draft = checkedDraft;
    notify();
    return snapshot();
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
    translation: () => [...translation],
    scale: () => scale,
    followSource: () => followSource,
    draft: () => cloneDraft(draft),
    acceptedPose: () => acceptedFlameDomainPose(translation, scale),
    currentPose: () => structuredClone(draft || acceptedFlameDomainPose(translation, scale)),
    currentTransform: () => domainTransformForPose(draft || acceptedFlameDomainPose(translation, scale)),
    readState: () => ({ translation: [...translation], scale, followSource }),
    read,
    write,
    relocate,
    preview,
    clearDraft,
    settleEdit,
    followRuntimeTranslation,
    restoreSnapshot,
  };
  return Object.freeze(api);
}

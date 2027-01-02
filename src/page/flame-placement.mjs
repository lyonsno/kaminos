// Ordinary-page flame placement controller, read-only live placement bindings,
// and settings-problem summary shared by src/page/volume.mjs, src/page/flame.mjs,
// src/workbench-host/volume.host.mjs, and index.html without circular imports,
// test-only hooks, or raw state setters. Composes the shared editor-agnostic
// domain-box transaction from ../scene-flame-placement.mjs.
import {
  FLAME_EMITTER_ID,
  defaultFlameEmitterPose,
  flameDomainTranslationForAcceptedPose,
  flamePoseFromImmersedControls,
  flamePoseInDomain,
  flamePoseToDomain,
  immersedControlsForFlamePose,
  normalizeFlameDomainScale,
  normalizeFlameDomainTranslation,
  normalizeFlameEmitterPose,
} from '../scene-flame-emitter.mjs';
import {
  acceptedFlameDomainPose,
  checkedFlameDomainPose,
  createFlameDomainPlacement,
  domainTransformForPose,
  flameDomainTopYFromDimensions,
} from '../scene-flame-placement.mjs';
import { volumeSceneReceipt } from '../volume-scene-ontology.mjs';

export { acceptedFlameDomainPose, checkedFlameDomainPose, domainTransformForPose };

export function createPageFlamePlacement(initialAdapters = {}) {
  let adapters = { ...initialAdapters };
  let emitterPose = initialAdapters.initialEmitterPose
    ? normalizeFlameEmitterPose(initialAdapters.initialEmitterPose)
    : defaultFlameEmitterPose();
  let injectionSuspended = Boolean(initialAdapters.initialInjectionSuspended ?? false);
  let domainReady = false;

  const domain = createFlameDomainPlacement({
    initialTranslation: initialAdapters.initialDomainTranslation,
    initialScale: initialAdapters.initialDomainScale,
    initialFollowSource: initialAdapters.initialFollowSource,
    initialDraft: initialAdapters.initialDomainDraft,
    unmountedMessage: 'The flame simulation is not mounted',
    isWriteMounted: () => hasRuntimeDomainRelocator() && hasRuntimeEmitterWriter(),
    validateFrame(nextTranslation, nextScale) {
      const authoredPresent = Boolean(adapters.isAuthoredFlamePresent?.() ?? true);
      const receipt = adapters.readEmitterReceipt?.() ?? null;
      if (authoredPresent && receipt?.requested?.sourceLaw === 'immersed-source') {
        immersedControlsForFlamePose(
          receipt.requested,
          flamePoseToDomain(emitterPose, nextTranslation, nextScale),
          false,
        );
      }
      return authoredPresent && receipt?.effective?.family !== 'cluster';
    },
    relocateRuntime: (nextTranslation, nextScale) => adapters.relocateRuntimeDomain?.(nextTranslation, nextScale),
    syncFrameSources(_nextTranslation, _nextScale, analytic) {
      const authoredPresent = Boolean(adapters.isAuthoredFlamePresent?.() ?? true);
      const receipt = adapters.readEmitterReceipt?.() ?? null;
      const shouldSyncAnalytic = analytic ?? (authoredPresent && receipt?.effective?.family !== 'cluster');
      if (shouldSyncAnalytic) writeEmitterPose(emitterPose);
    },
    refreshPreview: () => adapters.refreshPreview?.(),
    onStateChange() {
      if (domainReady) notify();
    },
  });
  domainReady = true;

  function snapshot() {
    const d = domain.state();
    return {
      emitterPose: structuredClone(emitterPose),
      domainTranslation: d.translation,
      domainScale: d.scale,
      followSource: d.followSource,
      domainDraft: d.draft,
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

  function restorePrimaryEmission(entry, previousEmission, hadEmission) {
    if (!entry) return;
    if (typeof adapters.restoreSourceEmission === 'function') {
      adapters.restoreSourceEmission(entry, previousEmission, hadEmission);
      return;
    }
    if (hadEmission) {
      entry.emission = structuredClone(previousEmission);
      if (entry.object?.userData?.kaminosSceneObject) {
        entry.object.userData.kaminosSceneObject.emission = entry.emission;
      }
    } else {
      delete entry.emission;
      if (entry.object?.userData?.kaminosSceneObject) {
        delete entry.object.userData.kaminosSceneObject.emission;
      }
    }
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
    if (!hasRuntimeEmitterWriter()) {
      throw new Error('The ordinary flame source is not mounted');
    }
    const receipt = adapters.readEmitterReceipt?.() ?? null;
    if (receipt?.effective?.family === 'cluster') {
      throw new Error('Choose an analytic flame emitter before placing its source');
    }

    const prevEmitterPose = structuredClone(emitterPose);
    const wasSuspended = injectionSuspended;
    const prevObjectPose = entry && typeof adapters.readSourcePose === 'function'
      ? structuredClone(adapters.readSourcePose(entry))
      : null;
    const hadEmission = Boolean(entry && Object.hasOwn(entry, 'emission'));
    const prevEmission = hadEmission ? structuredClone(entry.emission) : undefined;

    try {
      adapters.projectSourceControls?.(entry);
      if (entry && typeof adapters.writeSourcePose === 'function') {
        adapters.writeSourcePose(entry, next);
      }
      const authoredPresent = Boolean(adapters.isAuthoredFlamePresent?.() ?? true);
      const originInsideGrid = authoredPresent
        && flamePoseInDomain(next, domain.translation(), domain.scale(), adapters.readDomainShape?.() ?? {});
      let nextSuspended;
      if (originInsideGrid) {
        try {
          adapters.applyRuntimeEmitterPose(next, { sourceEnabled: true });
          nextSuspended = false;
        } catch (error) {
          if (!/generated emitter support exceeds volume-local analytic bounds/.test(error?.message || '')) {
            throw error;
          }
          adapters.applyRuntimeEmitterPose(next, { sourceEnabled: false });
          nextSuspended = true;
        }
      } else {
        adapters.applyRuntimeEmitterPose(next, { sourceEnabled: false });
        nextSuspended = true;
      }
      emitterPose = next;
      injectionSuspended = nextSuspended;
      notify();
      if (entry && typeof adapters.writeSourcePose === 'function') {
        adapters.writeSourcePose(entry, next);
      }
      adapters.ensureEmitter?.();
      adapters.syncSources?.();
      if ( adapters.isWorldSourceSupplyEnabled?.() ) {
        syncWorldSourceSuspension();
      }
    } catch (error) {
      emitterPose = structuredClone(prevEmitterPose);
      injectionSuspended = wasSuspended;
      notify();
      if (entry) {
        if (prevObjectPose && typeof adapters.writeSourcePose === 'function') {
          adapters.writeSourcePose(entry, prevObjectPose);
        }
        restorePrimaryEmission(entry, prevEmission, hadEmission);
        adapters.projectSourceControls?.(entry);
      }
      try {
        adapters.applyRuntimeEmitterPose(structuredClone(prevEmitterPose), { sourceEnabled: !wasSuspended });
      } catch {
        // Keep the primary failure while restoring best-effort runtime/cockpit agreement.
      }
      emitterPose = structuredClone(prevEmitterPose);
      injectionSuspended = wasSuspended;
      notify();
      try {
        adapters.ensureEmitter?.();
        adapters.syncSources?.();
      } catch {
        // Preserve original failure.
      }
      throw error;
    }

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

  function settleDomainEdit(event) {
    domain.settleEdit(event);
    adapters.reportInfo?.(
      adapters.isWorldSourceSupplyEnabled?.()
        ? 'Fine coverage moved; overlapping detail and World gas continue'
        : 'Simulation box changed; overlapping gas retained · newly covered space starts as ambient',
    );
  }

  function followDomain(nextTranslation) {
    const place = () => {
      writeEmitterPose(emitterPose);
      adapters.refreshPreview?.();
    };
    try {
      return domain.followRuntimeTranslation(nextTranslation, () => {
        place();
        return adapters.readLocalPrimitives ? adapters.readLocalPrimitives() : [];
      });
    } catch (error) {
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
    if (!targetDomain && (adapters.isWorldSourceSupplyEnabled?.() || !domain.followSource())) return false;
    const next = targetDomain
      ? normalizeFlameDomainTranslation(targetDomain)
      : flameDomainTranslationForAcceptedPose(pose, domain.translation(), {
          injectionSuspended,
          scale: domain.scale(),
          shape: adapters.readDomainShape?.() ?? {},
        });
    const previous = domain.translation();
    const previousScale = domain.scale();
    if (!domain.relocate(next)) {
      adapters.reportInfo?.(
        injectionSuspended
          ? 'Flame source support exceeds the current grid: injection paused'
          : 'Flame source moved within the current grid; the field continues',
      );
      return false;
    }
    try {
      writeEmitterPose(pose);
    } catch (error) {
      domain.relocate(previous, previousScale);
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
    const before = { translate: domain.translation(), scale: domain.scale() };
    try {
      domain.relocate(target.translate, target.scale);
      if (adapters.primarySource?.()) writeEmitterPose(emitterPose);
      else adapters.syncSources?.();
    } catch (error) {
      domain.relocate(before.translate, before.scale);
      if (adapters.primarySource?.()) writeEmitterPose(emitterPose);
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
      flamePoseFromImmersedControls(controlsSnapshot, domain.translation(), emitterPose, domain.scale()),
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
      receipt.effective.domainTranslation = domain.translation();
      receipt.effective.domainScale = domain.scale();
    }
    return receipt;
  }

  function enforcePluralSourceFollow(sourceCount = adapters.countFlameSources?.() ?? 0) {
    if (sourceCount > 1 && domain.followSource()) {
      domain.restoreSnapshot({ ...domain.state(), followSource: false });
    }
    return domain.followSource();
  }

  function syncWorldSourceSuspension() {
    if (adapters.isWorldSourceSupplyEnabled?.()) {
      const present = Boolean(adapters.isAuthoredFlamePresent?.());
      injectionSuspended = present && !Boolean(adapters.isSourceInsideWorld?.(emitterPose));
      notify();
    }
    return injectionSuspended;
  }

  function restoreFollowSourceFromHistory(before) {
    if (before && before.followSource !== undefined) {
      domain.restoreSnapshot({ ...domain.state(), followSource: before.followSource });
    }
    return domain.followSource();
  }

  function restoreDomainContext({
    domain: nextDomain,
    domainScale: nextScale = 1,
    domainFollowSource = true,
    primaryPose = null,
    analyticOnly = false,
  } = {}) {
    const checkedDomain = normalizeFlameDomainTranslation(nextDomain);
    const checkedScale = normalizeFlameDomainScale(nextScale);
    if (typeof domainFollowSource !== 'boolean') {
      throw new Error('Flame domain follow-source must be Boolean');
    }
    if (primaryPose !== null) {
      emitterPose = normalizeFlameEmitterPose(primaryPose);
      notify();
    }
    domain.restoreSnapshot({
      translation: checkedDomain,
      scale: checkedScale,
      followSource: domainFollowSource,
      draft: null,
      relocate: true,
    });
    const authoredPresent = Boolean(adapters.isAuthoredFlamePresent?.());
    if (authoredPresent) {
      const receipt = adapters.readEmitterReceipt?.() ?? null;
      if (!analyticOnly || (hasRuntimeEmitterWriter() && receipt?.effective?.family !== 'cluster')) {
        writeEmitterPose(emitterPose);
      } else {
        adapters.syncSources?.();
      }
    } else if (analyticOnly) {
      adapters.syncSources?.();
    } else {
      if (hasRuntimeEmitterWriter()) {
        adapters.applyRuntimeEmitterPose(emitterPose, { sourceEnabled: false });
      }
      adapters.syncSources?.();
    }
  }

  function resetDefaultEmitter({ applyRuntime = false, sourceEnabled = false } = {}) {
    emitterPose = defaultFlameEmitterPose();
    injectionSuspended = false;
    notify();
    if (applyRuntime && hasRuntimeEmitterWriter()) {
      adapters.applyRuntimeEmitterPose(emitterPose, {
        sourceEnabled,
        authoredPresent: sourceEnabled,
        syncSceneMembership: false,
      });
    }
  }

  function beginDocumentRestore({ onRollbackAlways = null, onPreClearRollback = null } = {}) {
    const authoredPresent = Boolean(adapters.isAuthoredFlamePresent?.() ?? false);
    const saved = {
      emitterPose: structuredClone(emitterPose),
      domainTranslation: domain.translation(),
      domainScale: domain.scale(),
      followSource: domain.followSource(),
      domainDraft: domain.draft(),
      injectionSuspended,
      authoredPresent,
      sourceCount: typeof adapters.countFlameSources === 'function'
        ? adapters.countFlameSources()
        : (authoredPresent ? 1 : 0),
    };
    let runtimeEmitterTouched = false;
    let rolledBack = false;

    function rollback({ outgoingSceneRetired = false, cause = null } = {}) {
      if (rolledBack) return;
      rolledBack = true;
      const errors = [];
      const liveSourceCount = typeof adapters.countFlameSources === 'function'
        ? adapters.countFlameSources()
        : (outgoingSceneRetired ? 0 : saved.sourceCount);
      const effectiveAuthoredPresent = outgoingSceneRetired
        ? (saved.authoredPresent && liveSourceCount > 0)
        : (saved.authoredPresent && saved.sourceCount > 0);
      try {
        adapters.setAuthoredFlamePresent?.(effectiveAuthoredPresent);
      } catch (err) {
        errors.push(err);
      }
      try {
        domain.restoreSnapshot({
          translation: saved.domainTranslation,
          scale: saved.domainScale,
          followSource: saved.followSource,
          draft: saved.domainDraft,
          relocate: true,
        });
      } catch (err) {
        errors.push(err);
      }
      emitterPose = structuredClone(saved.emitterPose);
      injectionSuspended = effectiveAuthoredPresent ? saved.injectionSuspended : false;
      notify();
      const receipt = adapters.readEmitterReceipt?.() ?? null;
      const shouldReconcileRuntime = hasRuntimeEmitterWriter()
        && (runtimeEmitterTouched || outgoingSceneRetired || receipt !== null)
        && receipt?.effective?.family !== 'cluster';
      if (shouldReconcileRuntime) {
        const primaryAllowed = !effectiveAuthoredPresent
          ? false
          : (typeof adapters.isPrimarySourceEnabled === 'function' ? Boolean(adapters.isPrimarySourceEnabled()) : true);
        const sourceEnabled = effectiveAuthoredPresent && primaryAllowed && !saved.injectionSuspended;
        try {
          adapters.applyRuntimeEmitterPose(structuredClone(saved.emitterPose), {
            sourceEnabled,
            authoredPresent: effectiveAuthoredPresent,
            syncSceneMembership: false,
            skipImmersedSync: true,
          });
        } catch (err) {
          errors.push(err);
        }
        emitterPose = structuredClone(saved.emitterPose);
        injectionSuspended = effectiveAuthoredPresent ? saved.injectionSuspended : false;
        notify();
      }
      if (shouldReconcileRuntime || saved.authoredPresent || outgoingSceneRetired || runtimeEmitterTouched) {
        try {
          adapters.syncSources?.({ force: saved.authoredPresent || outgoingSceneRetired || runtimeEmitterTouched });
        } catch (err) {
          errors.push(err);
        }
      }
      try {
        onRollbackAlways?.();
      } catch (err) {
        errors.push(err);
      }
      if (!outgoingSceneRetired) {
        try {
          onPreClearRollback?.();
        } catch (err) {
          errors.push(err);
        }
      }
      if (errors.length > 0) {
        const uniqueMessages = [...new Set(errors.map(err => err?.message || String(err)))];
        const combined = errors.length === 1 || uniqueMessages.length === 1
          ? errors[0]
          : new Error(uniqueMessages.join('; '));
        const detail = combined?.message || String(combined);
        if (cause && typeof cause === 'object') {
          const existing = cause.reconciliationError;
          if (!existing) {
            cause.reconciliationError = combined;
          } else {
            const msgA = existing.message || String(existing);
            if (msgA !== detail) cause.reconciliationError = new Error(`${msgA}; ${detail}`);
          }
          if (typeof cause.message === 'string' && !cause.message.includes(detail)) {
            cause.message = `${cause.message} (rollback reconciliation failed: ${detail})`;
          }
        } else {
          throw combined;
        }
      }
    }

    return {
      resetDefaultEmitter({ applyRuntime = false, sourceEnabled = false } = {}) {
        emitterPose = defaultFlameEmitterPose();
        injectionSuspended = false;
        notify();
        if (applyRuntime && hasRuntimeEmitterWriter()) {
          runtimeEmitterTouched = true;
          try {
            adapters.applyRuntimeEmitterPose(emitterPose, {
              sourceEnabled,
              authoredPresent: sourceEnabled,
              syncSceneMembership: false,
            });
          } catch (error) {
            rollback({ cause: error });
            throw error;
          }
        }
      },
      applyPlan(restorePlan) {
        const nextFollow = restorePlan.flameDomainFollowSource ?? true;
        if (typeof nextFollow !== 'boolean') {
          throw new Error('Flame domain follow-source must be Boolean');
        }
        domain.restoreSnapshot({
          translation: restorePlan.flameDomainTranslation || [0, 0, 0],
          scale: restorePlan.flameDomainScale ?? 1,
          followSource: nextFollow,
          draft: null,
          relocate: true,
        });
      },
      rollback,
      abortIncomplete({ outgoingSceneRetired = false } = {}) {
        const incompleteError = new Error('Scene restoration did not complete');
        rollback({ outgoingSceneRetired, cause: incompleteError });
        if (incompleteError.reconciliationError) throw incompleteError;
        return false;
      },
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
    domainTranslation: () => domain.translation(),
    domainScale: () => domain.scale(),
    followSource: () => domain.followSource(),
    domainDraft: () => domain.draft(),
    injectionSuspended: () => injectionSuspended,
    acceptedDomainPose: () => domain.acceptedPose(),
    currentDomainPose: () => domain.currentPose(),
    currentDomainTransform: () => domain.currentTransform(),
    emitterPoseInDomain: (pose = emitterPose) => flamePoseToDomain(pose, domain.translation(), domain.scale()),
    readDomainState: () => domain.readState(),
    readDomainPlacement: () => domain.read(),
    relocateDomain: (nextTranslation, nextScale) => domain.relocate(nextTranslation, nextScale),
    previewDomain: value => domain.preview(value),
    clearDraft: () => domain.clearDraft(),
    settleDomainEdit,
    writeDomainPlacement: value => domain.write(value),
    followDomain,
    writeEmitterPose,
    settleDomainForEmitterPose,
    relocateAutomaticCoverage,
    adoptSourcePose,
    adoptEmitterPoseFromImmersedControls,
    recordCockpitEmitterApplication,
    enforcePluralSourceFollow,
    syncWorldSourceSuspension,
    restoreFollowSourceFromHistory,
    restoreDomainContext,
    resetDefaultEmitter,
    beginDocumentRestore,
  };
  return Object.freeze(api);
}

export let flameEmitterPose;
export let flameDomainTranslation;
export let flameDomainScale;
export let flameDomainFollowSource;
export let flameDomainDraft;
export let flameEmitterInjectionSuspended;

export const flamePlacement = createPageFlamePlacement({
  onStateChange(snapshot) {
    flameEmitterPose = snapshot.emitterPose;
    flameDomainTranslation = snapshot.domainTranslation;
    flameDomainScale = snapshot.domainScale;
    flameDomainFollowSource = snapshot.followSource;
    flameDomainDraft = snapshot.domainDraft;
    flameEmitterInjectionSuspended = snapshot.injectionSuspended;
  },
});

export function flameDomainTopY() {
  const dims = window.__kaminosVolumeGridPreview?.dimensions ?? window.__kaminosVolumeGridDimensions;
  return flameDomainTopYFromDimensions(dims);
}

// A problem named the way the panel shows it: the control's row label, or
// its id when it has none.
export function flameSettingsProblemLabel(problem) {
  // Only the label's own text: a help mark ("i") can sit inside it.
  const labelEl = document.getElementById(problem.id)?.closest?.('.slider-row')?.querySelector('.slider-label');
  const label = labelEl ? [...labelEl.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim() : '';
  return label || problem.id;
}

// The flame controls the loaded page holds invalid values for; while any
// exists, every flame-control press is refused.
export function describeFlameSettingsProblems() {
  const problems = window.__kaminosFlameSettingsProblems || [];
  const clamps = window.__kaminosFlameSettingsClamps || [];
  const parts = [];
  if (problems.length) parts.push(`FLAME EDITS REFUSED: ${problems.length} invalid control${problems.length === 1 ? '' : 's'} (${problems.map(flameSettingsProblemLabel).join(', ')}); ${problems.map(problem => problem.message).join('; ')}`);
  if (clamps.length) parts.push(`Clamped to range: ${clamps.map(clamp => clamp.message).join('; ')}`);
  const basin = window.__kaminosFlameBasinClampReport;
  if (basin?.clamps?.length) parts.push(`Basin ${basin.label} was clamped to range: ${basin.clamps.map(clamp => clamp.message).join('; ')}`);
  const fallback = window.__kaminosVolumeSettingsPresetReceipt?.runtimeFallback;
  if (fallback?.warning) parts.push(fallback.warning);
  const sceneMigration = window.__kaminosVolumeSettingsPresetReceipt?.serverProjection?.sceneMigration
    || volumeSceneReceipt(document.getElementById('volume-scene')?.dataset.volumeSceneRequest);
  if (sceneMigration?.migrated) parts.push(sceneMigration.migrationNote);
  return { text: parts.join(' || '), warning: parts.length > 0 };
}

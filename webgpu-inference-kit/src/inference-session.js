import { bindAllocationScope, createWebGpuAllocationScope } from './buffer-group.js';
import {
  createWebGpuBackendIdentity,
  requestBrowserWebGpuDevice,
} from './gpu-environment.js';
import {
  createWebGpuInferenceCoordinator,
} from './inference-coordinator.js';
import {
  createWebGpuInferenceRuntime,
} from './inference-runtime.js';
import {
  createWebGpuResourceResidency,
} from './resource-residency.js';
import {
  createWebGpuResourceFactory,
} from './resource-factory.js';
import {
  loadResidentWebGpuModelResources,
  loadWebGpuModelResources,
} from './model-resource-manifest.js';
import {
  acquireWebGpuModelResourceBundle,
} from './model-resource-source.js';
import {
  createWebGpuModelResourcePackageLoader,
  loadWebGpuModelResourcePackageFromSources,
} from './model-resource-package.js';
import {
  loadWebGpuModelResourceChunksFromSources,
} from './model-resource-chunk-plan.js';

export const WEBGPU_INFERENCE_SESSION_SCHEMA = 'kaminos.webgpu-inference-session.v0';
export const WEBGPU_INFERENCE_SESSION_DEVICE_LOSS_SCHEMA = 'kaminos.webgpu-inference-session-device-loss.v0';
export const WEBGPU_INFERENCE_SESSION_ROUTE_SCHEMA = 'kaminos.webgpu-inference-session-route.v0';

const RESERVED_RUNTIME_OPTIONS = [
  'routeId',
  'gpu',
  'adapter',
  'device',
  'queue',
  'deviceRequest',
  'backendIdentity',
  'admissionCoordinator',
  'resourceCaches',
];
const RESERVED_QUEUE_OPTIONS = ['routeId', 'runtime', 'admissionCoordinator'];

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value == null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function assertNoReservedOptions(options, reserved, label) {
  for (const key of reserved) {
    if (Object.hasOwn(options, key)) throw new Error(`session owns ${key}; ${label} cannot override it`);
  }
}

function errorWithAcquisitionReport(cause, report) {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  try {
    error.acquisitionReport = report;
    if (error.acquisitionReport === report) return error;
  } catch {}
  const wrapped = new Error(error.message);
  wrapped.name = error.name;
  wrapped.cause = error;
  wrapped.acquisitionReport = report;
  return wrapped;
}

function modelLeaseWithAcquisitionReport(lease, report) {
  return Object.freeze({ ...lease, acquisitionReport: report });
}

export async function createWebGpuInferenceSession(input = {}) {
  if (!isNonEmptyString(input.sessionId)) throw new Error('sessionId must be a non-empty string');
  if (input.residency != null) throw new Error('session owns resource residency; callers cannot override it');
  if (input.maxRoutes != null || input.routeLimit != null || input.retentionLimit != null) {
    throw new Error('the inference session does not impose a hidden route cap; retention is uncapped until explicit unregister');
  }
  const now = input.now || (() => globalThis.performance?.now?.() ?? Date.now());
  if (typeof now !== 'function') throw new Error('now must be a function');

  let context;
  let deviceOwnership;
  if (input.device) {
    if (input.backendIdentity == null && !isNonEmptyString(input.adapterName)) {
      throw new Error('adapter identity required for a borrowed device; provide backendIdentity or adapterName');
    }
    if (input.backendIdentity != null && input.backendIdentity.kind !== 'webgpu-local') {
      throw new Error('backendIdentity must describe webgpu-local execution');
    }
    const device = input.device;
    context = {
      adapter: input.adapter || null,
      device,
      queue: input.queue || device.queue,
      deviceRequest: input.deviceRequest || null,
      backendIdentity: input.backendIdentity || createWebGpuBackendIdentity({
        adapterName: input.adapterName,
        browser: input.browser || globalThis.navigator?.userAgent || null,
        requestedFeatures: input.requestedFeatures || [],
        // Absent capture stays absent — see gpu-environment.js; [] is only
        // lawful when explicitly observed.
        effectiveFeatures: input.effectiveFeatures ?? device.features ?? undefined,
        limits: input.limits ?? device.limits ?? undefined,
        timestampQuery: input.timestampQuery || 'unavailable',
      }),
    };
    deviceOwnership = input.deviceOwnership || 'borrowed';
  } else if (input.gpu) {
    const requested = await requestBrowserWebGpuDevice(input.gpu, input.deviceOptions || input);
    context = {
      ...requested,
      queue: input.queue || requested.device.queue,
    };
    deviceOwnership = input.deviceOwnership || 'owned';
  } else {
    throw new Error('inference session requires either an existing device or a gpu request surface');
  }
  if (deviceOwnership !== 'owned' && deviceOwnership !== 'borrowed') {
    throw new Error('deviceOwnership must be owned or borrowed');
  }
  if (!context.device || typeof context.device !== 'object') throw new Error('device must be an object');
  if (!context.queue || typeof context.queue !== 'object') throw new Error('device queue must be available');
  if (!context.device.lost || typeof context.device.lost.then !== 'function') {
    throw new Error('device.lost promise must be available');
  }
  context.backendIdentity = deepFreeze(clone(context.backendIdentity));

  const admissionCoordinator = input.admissionCoordinator || createWebGpuInferenceCoordinator({
    ...(input.coordinatorOptions || {}),
    now: input.coordinatorOptions?.now || now,
  });
  if (
    typeof admissionCoordinator.requestAdmission !== 'function'
    || typeof admissionCoordinator.snapshot !== 'function'
    || typeof admissionCoordinator.drain !== 'function'
  ) {
    throw new Error('admissionCoordinator must expose requestAdmission, snapshot, and drain');
  }
  const residency = createWebGpuResourceResidency({
    sessionId: input.sessionId,
    now,
  });
  const resourceFactory = createWebGpuResourceFactory({
    sessionId: input.sessionId,
    residency,
    now,
  });
  if (
    typeof residency.acquire !== 'function'
    || typeof residency.snapshot !== 'function'
    || typeof residency.invalidateAll !== 'function'
    || typeof residency.hasActiveLeases !== 'function'
    || typeof residency.routeSnapshot !== 'function'
  ) {
    throw new Error('residency must expose acquire, snapshot, invalidateAll, hasActiveLeases, and routeSnapshot');
  }

  const state = {
    status: 'active',
    deviceLoss: null,
    routes: new Map(),
    registeringRoutes: new Set(),
  };

  function statusError() {
    if (state.status === 'device-lost') {
      return new Error(`WebGPU device lost for session ${input.sessionId}: ${state.deviceLoss?.reason || 'unknown'}`);
    }
    return new Error(`inference session ${input.sessionId} is closed`);
  }

  function assertActive() {
    if (state.status !== 'active') throw statusError();
  }

  // A resident owns resources even between invocations. Only outstanding
  // work belongs in the host's handback check, never an idle model.
  const applications = new Set();
  const applicationWork = new Set();
  function retainApplication() {
    assertActive();
    const claim = {};
    applications.add(claim);
    return () => { applications.delete(claim); };
  }
  function retainApplicationWork(id) {
    const claim = { id };
    applicationWork.add(claim);
    return () => { applicationWork.delete(claim); };
  }
  const unsettledApplicationWork = () => Array.from(applicationWork, claim => claim.id);

  function assertAttached(route) {
    if (!route.attached) throw new Error(`route ${route.routeId} is unregistered and detached`);
  }

  function routeSnapshot(route) {
    return {
      schema: WEBGPU_INFERENCE_SESSION_ROUTE_SCHEMA,
      routeId: route.routeId,
      status: route.attached ? 'registered' : 'detached',
      queue: route.queue.snapshot(),
      residency: residency.routeSnapshot(route.routeId),
      runtimeDisposal: clone(route.runtimeDisposal),
    };
  }

  function snapshot() {
    return {
      schema: WEBGPU_INFERENCE_SESSION_SCHEMA,
      sessionId: input.sessionId,
      status: state.status,
      deviceOwnership,
      applicationCount: applications.size,
      unsettledApplicationWork: unsettledApplicationWork(),
      routeRetention: 'uncapped-until-explicit-unregister',
      closeAuthority: 'idle-routes-only-no-active-work-preemption',
      backendIdentity: clone(context.backendIdentity),
      deviceLoss: clone(state.deviceLoss),
      coordinator: admissionCoordinator.snapshot(),
      residency: residency.snapshot(),
      resourceFactory: resourceFactory.snapshot(),
      registeringRouteIds: [...state.registeringRoutes],
      routes: [...state.routes.values()].map(routeSnapshot),
    };
  }

  function recordDeviceLoss(info = {}) {
    if (state.deviceLoss) return state.deviceLoss;
    const reason = isNonEmptyString(info.reason) ? info.reason : 'unknown';
    state.deviceLoss = deepFreeze({
      schema: WEBGPU_INFERENCE_SESSION_DEVICE_LOSS_SCHEMA,
      sessionId: input.sessionId,
      reason,
      message: typeof info.message === 'string' ? info.message : '',
      atMs: now(),
      recoveryAuthority: 'caller-must-create-new-session-and-rebuild-device-resources',
      cancellationAuthority: 'pending-route-jobs-only-no-active-work-preemption',
    });
    if (state.status !== 'closed') state.status = 'device-lost';
    resourceFactory.invalidateAll(`device-lost:${reason}`);
    residency.invalidateAll({ reason: `device-lost:${reason}`, message: state.deviceLoss.message });
    for (const route of state.routes.values()) {
      for (const handle of route.jobHandles.values()) {
        handle.cancel(`device-lost:${reason}`);
      }
    }
    return state.deviceLoss;
  }

  const deviceLost = Promise.resolve(context.device.lost).then(
    info => recordDeviceLoss(info),
    error => recordDeviceLoss({ reason: 'unknown', message: String(error?.message || error) }),
  );

  async function registerRoute(routeInput = {}) {
    assertActive();
    if (!isNonEmptyString(routeInput.routeId)) throw new Error('routeId must be a non-empty string');
    if (state.routes.has(routeInput.routeId) || state.registeringRoutes.has(routeInput.routeId)) {
      throw new Error(`duplicate route ${routeInput.routeId}`);
    }
    const runtimeOptions = routeInput.runtimeOptions || {};
    const queueOptions = routeInput.queueOptions || {};
    if (!isPlainObject(runtimeOptions)) throw new Error('runtimeOptions must be an object');
    if (!isPlainObject(queueOptions)) throw new Error('queueOptions must be an object');
    assertNoReservedOptions(runtimeOptions, RESERVED_RUNTIME_OPTIONS, 'runtimeOptions');
    assertNoReservedOptions(queueOptions, RESERVED_QUEUE_OPTIONS, 'queueOptions');
    state.registeringRoutes.add(routeInput.routeId);
    try {
      const runtime = await createWebGpuInferenceRuntime({
        ...runtimeOptions,
        routeId: routeInput.routeId,
        adapter: context.adapter,
        device: context.device,
        queue: context.queue,
        deviceRequest: context.deviceRequest,
        backendIdentity: context.backendIdentity,
        admissionCoordinator,
      });
      assertActive();
      const queue = runtime.createInferenceQueue(queueOptions);
      const route = {
        routeId: routeInput.routeId,
        runtime,
        queue,
        attached: true,
        runtimeDisposal: null,
        pendingUploads: 0,
        jobHandles: new Map(),
        handle: null,
      };
      // A direct route has no app lifetime to own a failed upload. Keep
      // concurrent callers independent and only fence the failed prefix.
      async function upload(load, input) {
        const retainPartial = route.allocations?.retain ?? input.retainPartial;
        if (retainPartial) return load({ ...input, route: route.handle, retainPartial });
        const scope = createWebGpuAllocationScope(context.device);
        if (scope.queue !== runtime.queue) throw Error('upload must use the session queue');
        route.pendingUploads++;
        try {
          const value = await load({ ...input, route: route.handle, retainPartial: scope.retain });
          route.pendingUploads--;
          return value;
        } catch (error) {
          let recovery;
          const retryCleanup = () => recovery ??= scope.settle()
            .then(() => { route.pendingUploads--; })
            .catch(cause => { recovery = null; throw cause; });
          if (!scope.pending) route.pendingUploads--;
          else {
            try { await retryCleanup(); }
            catch (failure) {
              throw Object.assign(new AggregateError([error, failure], 'model upload cleanup failed', { cause: error }),
                { gpuRouteHeld: true, retryCleanup });
            }
          }
          throw error;
        }
      }
      function acquireResource(resourceInput = {}) {
        assertAttached(route);
        assertActive();
        if (!isPlainObject(resourceInput)) throw new Error('resource input must be an object');
        if (Object.hasOwn(resourceInput, 'routeId')) {
          throw new Error('session route owns routeId; acquireResource cannot override it');
        }
        return residency.acquire({ ...resourceInput, routeId: route.routeId });
      }
      const routeResidency = Object.freeze({
        acquire: acquireResource,
        acquireExisting(resourceInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(resourceInput)) throw new Error('resource input must be an object');
          if (Object.hasOwn(resourceInput, 'routeId')) {
            throw new Error('session route owns routeId; acquireExisting cannot override it');
          }
          return resourceFactory.acquireExisting({ ...resourceInput, routeId: route.routeId });
        },
        acquireOrCreate(resourceInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(resourceInput)) throw new Error('resource input must be an object');
          if (Object.hasOwn(resourceInput, 'routeId')) {
            throw new Error('session route owns routeId; acquireOrCreate cannot override it');
          }
          return resourceFactory.acquireOrCreate({ ...resourceInput, routeId: route.routeId });
        },
        snapshot() { return deepFreeze(residency.routeSnapshot(route.routeId)); },
      });
      route.handle = Object.freeze({
        routeId: route.routeId,
        runtime,
        residency: routeResidency,
        acquireResource,
        [bindAllocationScope](scope) {
          assertAttached(route);
          if (scope.queue !== runtime.queue || (route.allocations && route.allocations !== scope)) {
            throw Error('route already belongs to a different allocation owner');
          }
          route.allocations = scope;
        },
        loadModelResources(modelInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(modelInput)) throw new Error('model resource input must be an object');
          if (Object.hasOwn(modelInput, 'route')) {
            throw new Error('session route owns route; loadModelResources cannot override it');
          }
          return upload(loadWebGpuModelResources, modelInput);
        },
        loadResidentModelResources(modelInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(modelInput)) throw new Error('resident model resource input must be an object');
          if (Object.hasOwn(modelInput, 'route')) {
            throw new Error('session route owns route; loadResidentModelResources cannot override it');
          }
          if (Object.hasOwn(modelInput, 'bundle')) {
            throw new Error('resident model resource reuse does not accept source bundle custody');
          }
          return loadResidentWebGpuModelResources({ ...modelInput, route: route.handle });
        },
        async loadModelResourcesFromSource(modelInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(modelInput)) throw new Error('model resource source input must be an object');
          if (Object.hasOwn(modelInput, 'route')) {
            throw new Error('session route owns route; loadModelResourcesFromSource cannot override it');
          }
          if (Object.hasOwn(modelInput, 'bundle')) {
            throw new Error('loadModelResourcesFromSource owns intermediate bundle custody; use source instead of bundle');
          }
          const { manifest, source, signal, subtle } = modelInput;
          let acquired;
          try {
            acquired = await acquireWebGpuModelResourceBundle(manifest, source, {
              cache: modelInput.cache,
              fetch: modelInput.fetch,
              fetchOptions: modelInput.fetchOptions,
              ownership: modelInput.ownership,
              onProgress: modelInput.onProgress,
              now: modelInput.now,
              signal,
              subtle,
              maxBytes: modelInput.maxBytes,
              maxChunks: modelInput.maxChunks,
              maxProgressEvents: modelInput.maxProgressEvents,
            });
          } catch (error) {
            if (error?.report) throw errorWithAcquisitionReport(error, error.report);
            throw error;
          }
          try {
            assertAttached(route);
            assertActive();
            let lease;
            try {
              lease = await upload(loadWebGpuModelResources, {
                manifest,
                bundle: acquired.bundle,
                retainPartial: modelInput.retainPartial,
                signal,
                subtle,
              });
            } catch (error) {
              throw errorWithAcquisitionReport(error, acquired.report);
            }
            return modelLeaseWithAcquisitionReport(lease, acquired.report);
          } catch (error) {
            if (error?.acquisitionReport === acquired.report) throw error;
            throw errorWithAcquisitionReport(error, acquired.report);
          } finally {
            acquired.bundle.release();
          }
        },
        loadModelResourcePackageFromSources(packageInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(packageInput)) throw new Error('model resource package input must be an object');
          if (Object.hasOwn(packageInput, 'route')) {
            throw new Error('session route owns route; loadModelResourcePackageFromSources cannot override it');
          }
          return upload(loadWebGpuModelResourcePackageFromSources, packageInput);
        },
        createModelResourcePackageLoader(packageInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(packageInput)) throw new Error('model resource package loader input must be an object');
          if (Object.hasOwn(packageInput, 'route')) {
            throw new Error('session route owns route; createModelResourcePackageLoader cannot override it');
          }
          return createWebGpuModelResourcePackageLoader({ ...packageInput, route: route.handle });
        },
        loadModelResourceChunksFromSources(chunkInput = {}) {
          assertAttached(route);
          assertActive();
          if (!isPlainObject(chunkInput)) throw new Error('model resource chunk input must be an object');
          if (Object.hasOwn(chunkInput, 'route')) {
            throw new Error('session route owns route; loadModelResourceChunksFromSources cannot override it');
          }
          return upload(loadWebGpuModelResourceChunksFromSources, chunkInput);
        },
        enqueue(jobInput = {}) {
          assertAttached(route);
          assertActive();
          const handle = queue.enqueue(jobInput);
          route.jobHandles.set(handle.jobId, handle);
          return handle;
        },
        scheduleSchedulerDecision(decision) {
          assertAttached(route);
          assertActive();
          return queue.scheduleSchedulerDecision(decision);
        },
        drain() {
          assertAttached(route);
          return queue.drain();
        },
        snapshot() {
          return deepFreeze(routeSnapshot(route));
        },
        forgetJob(jobId) {
          assertAttached(route);
          const forgotten = queue.forgetJob(jobId);
          if (forgotten) route.jobHandles.delete(jobId);
          return forgotten;
        },
      });
      state.routes.set(route.routeId, route);
      return route.handle;
    } finally {
      state.registeringRoutes.delete(routeInput.routeId);
    }
  }

  function unregisterRoute(routeId) {
    const route = state.routes.get(routeId);
    if (!route) throw new Error(`unknown route ${routeId || '<missing>'}`);
    if (route.pendingUploads) throw Error(`route ${routeId} has unsettled model uploads`);
    const queueSnapshot = route.queue.snapshot();
    if (queueSnapshot.status !== 'idle') {
      throw new Error(`route ${routeId} must drain before unregister; active work is not preempted`);
    }
    if (residency.hasActiveLeases(routeId)) {
      throw new Error(`route ${routeId} must release every resource lease before unregister`);
    }
    if (resourceFactory.hasActiveFlights(routeId)) {
      throw new Error(`route ${routeId} must let every associated resource creation flight settle before unregister`);
    }
    route.runtimeDisposal = typeof route.runtime.dispose === 'function' ? route.runtime.dispose() : null;
    route.attached = false;
    state.routes.delete(routeId);
    return deepFreeze(routeSnapshot(route));
  }

  async function drain() {
    if (state.registeringRoutes.size > 0) {
      throw new Error('route registrations must settle before session drain');
    }
    await Promise.all([
      ...[...state.routes.values()].map(route => route.queue.drain()),
      admissionCoordinator.drain(),
      resourceFactory.drain(),
    ]);
    return deepFreeze(snapshot());
  }

  let deviceDestroyed = false;
  function finishClose() {
    const result = residency.invalidateAll({ reason: 'session-closed', disposeManaged: true });
    if (!result.managedDisposal.failedCount && !deviceDestroyed && deviceOwnership === 'owned') {
      context.device.destroy?.();
      deviceDestroyed = true;
    }
    return deepFreeze(snapshot());
  }

  function close() {
    if (applicationWork.size) {
      throw Object.assign(Error('application work must settle before session close'), { gpuRouteHeld: true });
    }
    if (state.status === 'closed') return finishClose();
    if (state.registeringRoutes.size > 0) {
      throw new Error('route registrations must settle before session close');
    }
    for (const route of state.routes.values()) {
      if (route.pendingUploads) throw Error('all model uploads must settle before close');
      if (route.queue.snapshot().status !== 'idle') {
        throw new Error('all routes must drain before close; active work is not preempted');
      }
    }
    if (residency.hasActiveLeases()) {
      throw new Error('all routes must release every resource lease before close');
    }
    if (resourceFactory.snapshot().activeFlightCount > 0) {
      throw new Error('all resource creation flights must settle before close');
    }
    if (applications.size) throw Error('retire applications before session close');
    state.status = 'closed';
    for (const route of state.routes.values()) {
      route.runtimeDisposal = typeof route.runtime.dispose === 'function' ? route.runtime.dispose() : null;
      route.attached = false;
    }
    return finishClose();
  }

  const session = Object.freeze({
    retainApplication, retainApplicationWork, unsettledApplicationWork,
    sessionId: input.sessionId,
    adapter: context.adapter,
    device: context.device,
    queue: context.queue,
    backendIdentity: deepFreeze(clone(context.backendIdentity)),
    admissionCoordinator,
    residency,
    resourceFactory,
    deviceLost,
    registerRoute,
    unregisterRoute,
    drain,
    close,
    snapshot() { return deepFreeze(snapshot()); },
  });

  await Promise.resolve();
  return session;
}

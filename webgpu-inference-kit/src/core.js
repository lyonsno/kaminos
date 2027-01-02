export { createWebGpuAllocationScope, createWebGpuBufferGroup } from './buffer-group.js';
export {
  captureQueuePrefix as captureWebGpuQueuePrefix, observeQueuePrefix, readQueueTime, submitQueuePrefix,
} from './queue-prefix.js';
export {
  chooseTiledGemmTile, createWebGpuTiledGemmShader, tiledGemmParts, tiledGemmTileShape, TILED_GEMM_PARAMS_WORDS,
} from './tiled-gemm-kernel.js';
export { createWebGpuApplicationRunner } from './application-runner.js';
export { createWebGpuLinearShader } from './linear-kernel.js';
export {
  FLASH_ATTENTION_BLOCK_QUERIES,
  FLASH_ATTENTION_PARAMS_WORDS,
  createWebGpuFlashAttentionShader,
  createWebGpuTiledFlashAttentionShader,
  flashAttentionDispatch,
  flashAttentionParams,
  flashAttentionStridedParams,
} from './flash-attention-kernel.js';
export { createWebGpuLatentPreview, latentPreviewShader, projectLatentPreview } from './latent-preview.js';
export { createWebGpuInferenceControl } from './inference-control.js';

export {
  assertAuthoritativeRouteReceipt,
  createWebGpuLocalRouteReceipt,
  validateRouteReceipt,
  WEBGPU_ROUTE_RECEIPT_SCHEMA,
} from './route-receipt.js';

export {
  defineTensorManifest,
  validateTensorManifest,
} from './tensor-manifest.js';

export {
  WEBGPU_PARITY_CAPTURE_SCHEMA,
  WEBGPU_PARITY_COMPARISON_SCHEMA,
  compareWebGpuParityArrays,
  createWebGpuParityCaptureRegistry,
} from './parity-primitives.js';

export {
  WEBGPU_BUFFER_USAGE,
  WEBGPU_COMPUTE_KERNEL_SCHEMA,
  WEBGPU_SHADER_STAGE,
  WEBGPU_TENSOR_SCHEMA,
  WEBGPU_UNIFORM_BUFFER_SCHEMA,
  assertTensorDataByteLength,
  createGpuTensor,
  createLinearDispatch,
  createUniformBuffer,
  defineComputeKernel,
  packUniforms,
} from './runtime-primitives.js';

export {
  WEBGPU_PHASE_PROGRAM_RUN_SCHEMA,
  WEBGPU_PHASE_PROGRAM_SCHEMA,
  defineWebGpuPhaseProgram,
  runWebGpuPhaseProgram,
} from './phase-program.js';

export {
  WEBGPU_PHASE_RESOURCE_PLAN_SCHEMA,
  WEBGPU_PHASE_RESOURCE_TRANSITION_SCHEMA,
  WEBGPU_PHASE_RESOURCE_WORKING_SET_SCHEMA,
  createWebGpuPhaseResourceWorkingSet,
  defineWebGpuPhaseResourcePlan,
} from './phase-resource-working-set.js';

export {
  WEBGPU_SCRATCH_ARENA_SCHEMA,
  WEBGPU_SCRATCH_ARENA_USE_SCHEMA,
  createWebGpuScratchArena,
} from './scratch-arena.js';

export {
  WEBGPU_WORKER_PHASE_PROGRESS_SCHEMA,
  WEBGPU_WORKER_PHASE_REPORT_SCHEMA,
  WEBGPU_WORKER_PHASE_REQUEST_SCHEMA,
  WEBGPU_WORKER_PHASE_RESULT_SCHEMA,
  runWebGpuWorkerPhase,
} from './worker-phase.js';

export {
  WEBGPU_INFERENCE_RUNTIME_SCHEMA,
  createCooperativeYield,
  createWebGpuInferenceRuntime,
  createWebGpuResourceCaches,
} from './inference-runtime.js';

export {
  WEBGPU_COOPERATIVE_BOUNDARY_MANIFEST_SCHEMA,
  defineWebGpuCooperativeBoundaryManifest,
} from './cooperative-boundary-manifest.js';

export {
  WEBGPU_COOPERATIVE_EXECUTION_REPORT_SCHEMA,
  WEBGPU_COOPERATIVE_PROGRESS_SCHEMA,
  WEBGPU_COOPERATIVE_RANGE_SCHEMA,
  createWebGpuCooperativeExecution,
} from './cooperative-execution.js';

export {
  WEBGPU_COOPERATIVE_REPORT_VALIDATION_SCHEMA,
  validateWebGpuCooperativeExecutionReport,
} from './cooperative-report-validation.js';

export {
  WEBGPU_BOUNDED_GPU_SUBMISSION_REPORT_SCHEMA,
  createWebGpuBoundedSubmissionQueue,
} from './bounded-gpu-submission.js';

export {
  WEBGPU_COOPERATIVE_ADAPTER_CONFORMANCE_REPORT_SCHEMA,
  runWebGpuCooperativeAdapterConformance,
} from './cooperative-adapter-conformance.js';

export {
  createWebGpuBackendIdentity,
  createWebGpuDeviceRequest,
  composeWebGpuDeviceRequirements,
  validateWebGpuDeviceRequirements,
  requestBrowserWebGpuDevice,
  validateWebGpuBackendIdentity,
} from './gpu-environment.js';

export {
  addStagedSubmitStage,
  createStagedSubmitProfile,
  finishStagedSubmitProfile,
  validateStagedSubmitProfile,
} from './staged-profile.js';

export {
  WEBGPU_INFERENCE_KIT_VERSION,
  createKernelProfileMetadata,
  createRouteKernelProfileMetadata,
  createRouteTimingMetadata,
  validateKernelProfileMetadata,
  validateRouteTimingMetadata,
} from './kernel-profile.js';

export {
  WEBGPU_WEIGHT_REPRESENTATION_PLAN_SCHEMA,
  createWebGpuWeightRepresentationPlan,
  packFp16WeightsToU32,
} from './weight-representation.js';

export {
  createWebGpuRuntimeProfile,
  createWebGpuRuntimeProfileInput,
  validateWebGpuRuntimeProfile,
  WEBGPU_RUNTIME_PROFILE_SCHEMA,
} from './runtime-profile.js';

export {
  createWebGpuRouteBackpressureProfile,
  createWebGpuRouteSchedulerProfile,
  validateWebGpuRouteBackpressureProfile,
  validateWebGpuRouteSchedulerProfile,
  WEBGPU_ROUTE_BACKPRESSURE_SCHEMA,
  WEBGPU_ROUTE_SCHEDULER_SCHEMA,
} from './scheduler-backpressure.js';

export {
  WEBGPU_ADAPTIVE_COMMAND_DUTY_OBSERVATION_SCHEMA,
  WEBGPU_ADAPTIVE_COMMAND_DUTY_PLANNER_SCHEMA,
  WEBGPU_ADAPTIVE_COMMAND_DUTY_RANGE_SCHEMA,
  createWebGpuAdaptiveCommandDutyPlanner,
} from './adaptive-command-duty.js';

export {
  WEBGPU_FOREGROUND_OPPORTUNITY_PRESSURE_SCHEMA,
  WEBGPU_FOREGROUND_OPPORTUNITY_RECEIPT_SCHEMA,
  WEBGPU_FOREGROUND_OPPORTUNITY_SCHEMA,
  WEBGPU_FOREGROUND_OPPORTUNITY_SERVICE_SCHEMA,
  WEBGPU_FOREGROUND_SERVICE_SCHEMA,
  createWebGpuForegroundOpportunityInterlock,
  createWebGpuForegroundService,
} from './foreground-opportunity.js';

export {
  WEBGPU_SCHEDULER_APPLICATION_SCHEMA,
  WEBGPU_SCHEDULER_BOUNDARY_SCHEMA,
  WEBGPU_SCHEDULER_DECISION_APPLICATION_SCHEMA,
  WEBGPU_SCHEDULER_INVOCATION_SCHEMA,
  createWebGpuSchedulerApplication,
} from './scheduler-application.js';

export {
  WEBGPU_INFERENCE_JOB_CANCELLATION_SCHEMA,
  WEBGPU_INFERENCE_JOB_COMPLETION_SCHEMA,
  WEBGPU_INFERENCE_QUEUE_SCHEMA,
  WEBGPU_SCHEDULER_DECISION_QUEUE_RECEIPT_SCHEMA,
  createWebGpuInferenceQueue,
} from './inference-queue.js';

export {
  WEBGPU_INFERENCE_ADMISSION_CANCELLATION_SCHEMA,
  WEBGPU_INFERENCE_ADMISSION_RELEASE_SCHEMA,
  WEBGPU_INFERENCE_ADMISSION_SCHEMA,
  WEBGPU_INFERENCE_COORDINATOR_SCHEMA,
  createWebGpuInferenceCoordinator,
} from './inference-coordinator.js';

export {
  WEBGPU_INFERENCE_SESSION_DEVICE_LOSS_SCHEMA,
  WEBGPU_INFERENCE_SESSION_ROUTE_SCHEMA,
  WEBGPU_INFERENCE_SESSION_SCHEMA,
  createWebGpuInferenceSession,
} from './inference-session.js';

export {
  WEBGPU_RESOURCE_RESIDENCY_INVALIDATION_SCHEMA,
  WEBGPU_RESOURCE_RESIDENCY_LEASE_SCHEMA,
  WEBGPU_RESOURCE_RESIDENCY_RESOURCE_SCHEMA,
  WEBGPU_RESOURCE_RESIDENCY_SCHEMA,
  createWebGpuResourceResidency,
} from './resource-residency.js';

export {
  WEBGPU_RESOURCE_CANCELLATION_MODES,
  WEBGPU_RESOURCE_FACTORY_SCHEMA,
  WEBGPU_RESOURCE_FLIGHT_SCHEMA,
  createWebGpuResourceFactory,
} from './resource-factory.js';

export {
  WEBGPU_MODEL_RESOURCE_BUNDLE_VERIFICATION_SCHEMA,
  WEBGPU_MODEL_RESOURCE_BUNDLE_CUSTODY_SCHEMA,
  WEBGPU_MODEL_RESOURCE_LEASE_SCHEMA,
  WEBGPU_MODEL_RESOURCE_MANIFEST_SCHEMA,
  WEBGPU_MODEL_RESOURCE_RESIDENT_REUSE_SCHEMA,
  WEBGPU_MODEL_RESOURCE_SHARING_POLICIES,
  WEBGPU_MODEL_RESOURCE_TENSOR_SCHEMA,
  defineWebGpuModelResourceManifest,
  loadResidentWebGpuModelResources,
  loadWebGpuModelResources,
  prepareWebGpuModelResourceBundle,
  validateWebGpuModelResourceManifest,
  verifyWebGpuModelResourceBundle,
} from './model-resource-manifest.js';

export {
  WEBGPU_MODEL_RESOURCE_SOURCE_PROGRESS_SCHEMA,
  WEBGPU_MODEL_RESOURCE_SOURCE_REPORT_SCHEMA,
  acquireWebGpuModelResourceBundle,
  describeWebGpuModelResourceSource,
} from './model-resource-source.js';

export {
  WEBGPU_MODEL_RESOURCE_CACHE_STORAGE_SCHEMA,
  createWebGpuModelResourceCacheStorage,
} from './model-resource-cache-storage.js';

export {
  WEBGPU_MODEL_RESOURCE_PACKAGE_SCHEMA,
  WEBGPU_MODEL_RESOURCE_PACKAGE_LEASE_SCHEMA,
  WEBGPU_MODEL_RESOURCE_PACKAGE_REPORT_SCHEMA,
  WEBGPU_MODEL_RESOURCE_PACKAGE_PROGRESS_SCHEMA,
  WEBGPU_MODEL_RESOURCE_PACKAGE_LOADER_SCHEMA,
  WEBGPU_MODEL_RESOURCE_PACKAGE_CHILD_LEASE_SCHEMA,
  WEBGPU_MODEL_RESOURCE_PACKAGE_CHILD_REPORT_SCHEMA,
  createWebGpuModelResourcePackageLoader,
  defineWebGpuModelResourcePackage,
  validateWebGpuModelResourcePackage,
  loadWebGpuModelResourcePackageFromSources,
} from './model-resource-package.js';

export {
  WEBGPU_MODEL_RESOURCE_CHUNK_PLAN_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_CUSTODY_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_VERIFICATION_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_PLAN_VERIFICATION_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_SOURCE_REPORT_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_LOAD_REPORT_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_PROGRESS_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_ALLOCATION_PROVENANCE_SCHEMA,
  defineWebGpuModelResourceChunkPlan,
  validateWebGpuModelResourceChunkPlan,
  loadWebGpuModelResourceChunksFromSources,
} from './model-resource-chunk-plan.js';

export {
  WEBGPU_COMMAND_DUTY_DESCRIPTOR_SCHEMA,
  WEBGPU_COMMAND_DUTY_OBSERVATION_SCHEMA,
  WEBGPU_COMMAND_DUTY_REPORT_SCHEMA,
  createWebGpuCommandDutyObservationFromReport,
  createWebGpuCommandDutyRecorder,
  createWebGpuCommandDutyDescriptor,
  createWebGpuCommandDutyObservation,
} from './command-duty-descriptor.js';

export {
  WEBGPU_HOST_PHASE,
  WEBGPU_HOST_PHASE_EVENT_BATCH_SCHEMA,
  WEBGPU_HOST_PHASE_RECORDER_SCHEMA,
  createWebGpuHostPhaseRecorder,
  projectWebGpuHostPhaseEvents,
} from './host-phase-recorder.js';

export {
  SCHEDULER_EVENT_TRACE_SCHEMA,
  SCHEDULER_VERIFICATION_RECEIPT_SCHEMA,
  classifySchedulerVerificationReceipt,
  createSchedulerVerificationReceipt,
  validateSchedulerVerificationReceipt,
} from './scheduler-verification-receipt.js';

export {
  classifyWebGpuRouteReceiptEvidence,
  classifyWebGpuRouteWorkerResultEvidence,
  WEBGPU_ROUTE_EVIDENCE_CLASSIFICATION_SCHEMA,
} from './route-receipt-consumer.js';

export {
  createWebGpuRouteSchemaContract,
} from './route-schema-contract.js';

export {
  createRouteReceiptArtifacts,
  createRouteReceiptInputArtifact,
  createWebGpuRouteReceiptFromArtifacts,
  finishAndValidateRouteProfile,
  validateRouteReceiptArtifact,
  validateRouteReceiptBackendIdentity,
} from './route-receipt-helper.js';

export {
  assertAuthoritativeRouteWorkerResult,
  createRouteInvocationRequest,
  createRouteWorkerResult,
  createWebGpuRouteRegistry,
  defineWebGpuRoute,
  validateRouteDefinition,
  validateRouteInvocationRequest,
  validateRouteWorkerResult,
  WEBGPU_ROUTE_DEFINITION_SCHEMA,
  WEBGPU_ROUTE_REQUEST_SCHEMA,
  WEBGPU_ROUTE_RESULT_SCHEMA,
} from './route-boundary.js';
export { WebGpuCommandDutyScheduler } from './command-duty-scheduler.js';

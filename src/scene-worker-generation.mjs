import {createKleinSceneWorkerAdapter} from './authoring-image-worker-adapter.mjs';
import {createAuthoringImageServingOptions} from './authoring-image-serving.mjs';

export {createTrellisSceneWorkerAdapter} from './authoring-trellis-worker-adapter.mjs';
export {createWebGpuInferenceSession} from '../webgpu-inference-kit/src/inference-session.js';

export function createImageAdapter(options,services){
 const serving=options===true?createAuthoringImageServingOptions():options;
 return createKleinSceneWorkerAdapter({...serving,...services});
}

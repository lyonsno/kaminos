export const KLEIN_AUTHORING_ROUTE_ID='flux2-klein.text-to-image.authoring-shared-device.v0';
export const KLEIN_PUBLISHED_WEIGHTS='https://huggingface.co/BasinShapers/flux2-klein-4b-webgpu/resolve/main';
export const AUTHORING_IMAGE_MODELS=Object.freeze({
  flux2:{name:'FLUX.2 [klein] 4B',routeId:KLEIN_AUTHORING_ROUTE_ID,levels:['4-bit','3-bit','2-bit']},
  flux3:{name:'FLUX.3 Image Klein',routeId:'flux3-klein.text-to-image.authoring-shared-device.v0',levels:['4-bit']},
});
export function imageModel(model){
  if(!Object.hasOwn(AUTHORING_IMAGE_MODELS,model))throw Error(`Unknown image model: ${model}`);
  return AUTHORING_IMAGE_MODELS[model];
}
export function authoringImageWeightRoot(config,model='flux2'){
  imageModel(model);
  const mounted=model==='flux3'?config?.flux3:config?.klein;
  if(mounted?.mounted&&typeof mounted.weightsUrl==='string'&&mounted.weightsUrl.trim())return mounted.weightsUrl;
  if(model==='flux3')throw Error(`Local FLUX.3 weights are unavailable: ${config?.modelAvailability?.flux3?.reason || 'No local package is installed on this server.'}`);
  return KLEIN_PUBLISHED_WEIGHTS;
}

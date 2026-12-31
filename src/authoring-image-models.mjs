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
// Voidless Rotate is a fine-tuned FLUX.2 Klein transformer. It uses the ordinary text encoder and decoder, so it is a
// transformer choice, not another image model.
export const KLEIN_TRANSFORMERS=Object.freeze(['standard','rotate']);
export const KLEIN_ROTATE_FACINGS=Object.freeze(['front-right','right','back-right','back']);
// Our wording: the pack does not say what prompt this transformer was trained with.
export const KLEIN_ROTATE_PROMPT='A 2 by 2 grid of four views of the same object: front-right, right side, back-right, back. Plain background.';
// The facing the model is asked for in each cell, in reading order. The pixels may show something else.
export function kleinRotateViews(width,height){
  const w=width/2,h=height/2;
  return KLEIN_ROTATE_FACINGS.map((facing,i)=>({facing,x:i%2*w,y:Math.floor(i/2)*h,width:w,height:h}));
}
// For 'rotate' this is the transformer's own directory: that package holds nothing else.
export function authoringImageWeightRoot(config,model='flux2',transformer='standard'){
  imageModel(model);
  if(!KLEIN_TRANSFORMERS.includes(transformer))throw Error(`Unknown transformer: ${transformer}`);
  if(transformer==='rotate'){
    if(model!=='flux2')throw Error('Turning an object uses FLUX.2 Klein');
    const mounted=config?.kleinRotate;
    if(mounted?.mounted&&typeof mounted.weightsUrl==='string'&&mounted.weightsUrl.trim())return `${mounted.weightsUrl.replace(/\/$/,'')}/dit-rotate`;
    throw Error(`Local Voidless Rotate weights are unavailable: ${config?.modelAvailability?.kleinRotate?.reason||'No local package is installed on this server.'}`);
  }
  const mounted=model==='flux3'?config?.flux3:config?.klein;
  if(mounted?.mounted&&typeof mounted.weightsUrl==='string'&&mounted.weightsUrl.trim())return mounted.weightsUrl;
  if(model==='flux3')throw Error(`Local FLUX.3 weights are unavailable: ${config?.modelAvailability?.flux3?.reason || 'No local package is installed on this server.'}`);
  return KLEIN_PUBLISHED_WEIGHTS;
}

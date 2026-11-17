import {compare} from './reference.mjs';

export function validatePackedResult(result,{nonce,vendor,fixtures,oracle}) {
  if(result?.nonce!==nonce)throw new Error('stale packed run');
  if(result.backend?.effective!=='webgpu'||result.backend.vendor?.toLowerCase()!==vendor.toLowerCase())throw new Error('wrong packed backend/vendor');
  if(result.result?.backend!=='webgpu'||result.result.results?.length!==fixtures.length)throw new Error('incomplete packed cases');
  for(let i=0;i<fixtures.length;i++){
    const f=fixtures[i],r=result.result.results[i],expected=oracle(f);
    if(JSON.stringify(r.shape)!==JSON.stringify([f.tokens,f.rows,f.columns])||r.groupSize!==f.groupSize)throw new Error('wrong packed shape/group');
    for(const [key,wanted]of [['output',expected.output],['inputGradient',expected.inputGradient]]){
      if(!Array.isArray(r[key]))throw new Error('missing packed numerical result');compare(r[key],wanted);
    }
    const shapes=[[f.rows,f.columns/8],[f.rows,f.columns/f.groupSize],[f.rows,f.columns/f.groupSize]];
    if(r.retainedBytes!==f.packed.byteLength+f.scales.byteLength+f.biases.byteLength||r.residuals?.length!==3
      ||r.residuals.some((v,j)=>JSON.stringify(v.shape)!==JSON.stringify(shapes[j])||v.dtype!==(j===0?'uint32':'float32')))throw new Error('invalid packed backward residuals');
  }
  return result;
}

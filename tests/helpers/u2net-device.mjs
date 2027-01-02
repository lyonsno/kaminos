const tick=()=>new Promise(r=>setImmediate(r));
export const graph={schema:'kaminos.u2net-package.v0',input:{name:'input',shape:[1,3,320,320]},output:'out',ops:[
  {op:'sigmoid',inputs:['input'],output:'out',outShape:[1,1,320,320]}]};
export function device({failPipeline=false,failMap=false}={}) {
  const buffers=[],log=[];
  return {buffers,log,features:new Set(),limits:{},lost:new Promise(()=>{}),destroyed:0,
    destroy(){this.destroyed++;},addEventListener(){},removeEventListener(){},
    createBuffer({size,usage}) { const b={size,usage,destroyed:0,destroy(){this.destroyed++;},
      async mapAsync(){if(failMap)throw Error('map failed');},unmap(){},getMappedRange(){return new ArrayBuffer(size);}};buffers.push(b);return b; },
    createShaderModule:()=>({}),createComputePipeline:()=>{if(failPipeline)throw Error('pipeline failed');return {getBindGroupLayout:()=>({})};},
    createBindGroup:()=>({}),createCommandEncoder:()=>({beginComputePass:()=>({setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}}),copyBufferToBuffer(){},finish:()=>('model')}),
    queue:{writeBuffer(){},submit(items){log.push(...items);},onSubmittedWorkDone:tick}
  };
}

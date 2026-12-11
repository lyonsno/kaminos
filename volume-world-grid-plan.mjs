// An independently allocated world field. Fine pressure is never read or written.
export function worldSmokePlan({flow=16,material=32,pressure=flow,extent=3,fineHeightRatio=2}={}) {
  if(!Number.isInteger(flow)||flow<2||!Number.isInteger(material)||material<2||!Number.isFinite(extent)||extent<=1||!Number.isFinite(fineHeightRatio)||fineHeightRatio<=0)throw Error('Invalid world smoke dimensions');
  if(!Number.isSafeInteger(pressure)||pressure<2)throw Error('Invalid world pressure dimensions: use an integral subdivision of velocity');
  // Preserve cubic cells and the default field, while retaining at least one
  // extent of headroom above every admitted fine outlet.
  const height=Math.max(2,Math.ceil((2*fineHeightRatio-1+2*extent)/(2*extent)));
  return {flowDims:[flow,height*flow,flow],materialDims:[material,height*material,material],pressureDims:[pressure,height*pressure,pressure],flowCells:height*flow**3,materialCells:height*material**3,pressureCells:height*pressure**3,flowPitch:2*extent/flow,materialPitch:2*extent/material,pressurePitch:2*extent/pressure,min:[-extent,-extent,-extent],max:[extent,(2*height-1)*extent,extent],fineFeedback:false};
}

// A dense padded velocity envelope, not a sparse shell. All gas is borrowed
// from the existing world material field. Coordinates use the world anchor.
export function intermediateFlowPlan(world,fineDims,padding=4) {
  if(fineDims.length!==3||fineDims.some(n=>!Number.isInteger(n)||n<2)||fineDims[0]!==fineDims[2]||!Number.isInteger(padding)||padding<2)throw Error('Invalid intermediate flow dimensions');
  const pitch=4/fineDims[0],dims=fineDims.map(n=>Math.ceil(n/2)+2*padding);
  const min=[-1-padding*pitch,-1-padding*pitch,-1-padding*pitch];
  const max=dims.map((n,i)=>min[i]+n*pitch);
  if(min.some((n,i)=>n<world.min[i])||max.some((n,i)=>n>world.max[i]))throw Error('Intermediate flow exceeds world bounds');
  return {...world,flowDims:dims,flowCells:dims.reduce((a,b)=>a*b,1),flowPitch:pitch,pressureDims:[...dims],pressureCells:dims.reduce((a,b)=>a*b,1),pressurePitch:pitch,min,max,materialMin:[...world.min],extraMaterialCells:0};
}

// Independent field counts over fixed physical coverage. The vertical padding
// equals the horizontal padding; the fine outlet remains inside the envelope.
export function intermediateSmokePlan(world,{flow=24,material=48,pressure=flow,extent=1.5,fineHeightRatio=2}={}) {
  const height=(fineHeightRatio+extent-1)/extent;
  if(!Number.isFinite(extent)||extent<=1||!Number.isFinite(fineHeightRatio)||fineHeightRatio<=0)throw Error('Invalid intermediate coverage');
  const min=[-extent,-extent,-extent],max=[extent,2*fineHeightRatio-2+extent,extent];
  if(min.some((v,i)=>v<world.min[i])||max.some((v,i)=>v>world.max[i]))throw Error('Intermediate field exceeds world bounds');
  for(const n of [flow,material,pressure])if(!Number.isInteger(n)||n<2||Math.abs(n*height-Math.round(n*height))>1e-8)throw Error('Intermediate dimensions must tile the requested coverage with cubic cells');

  const dims=n=>[n,Math.round(n*height),n],cells=n=>n*n*Math.round(n*height);
  return {flowDims:dims(flow),materialDims:dims(material),pressureDims:dims(pressure),
    flowCells:cells(flow),materialCells:cells(material),pressureCells:cells(pressure),
    flowPitch:2*extent/flow,materialPitch:2*extent/material,pressurePitch:2*extent/pressure,
    min,max,extraMaterialCells:cells(material),fineFeedback:false};
}

import flumpf from './flumpf-support-patches.experiment.mjs';
import {surfaceViews} from '../ash/surface-inspection.mjs';

export default {
  id:'flumpf-mesh-shoes', title:'Flumpf — mesh scrape tracks',
  create(context) {
    const {setup,shot,warmKey,inspection,packing}=context.inputs;
    if(setup!==undefined && !['crossed','drag','press','turn'].includes(setup))throw Error('Unknown ash setup');
    if(shot!==undefined && !['overview','bank','beds','close'].includes(shot))throw Error('Unknown ash framing');
    if(warmKey!==undefined && typeof warmKey!=='boolean')throw Error('Expected a warm key switch');
    if(inspection!==undefined && !Object.hasOwn(surfaceViews,inspection))throw Error('Unknown ash inspection');
    if(packing===true && [setup,shot,warmKey,inspection].some(v=>v!==undefined))throw Error('Use mesh shoes for this setup');
    return flumpf.create({...context, inputs:{...context.inputs, fixture:'shoes'}});
  },
};

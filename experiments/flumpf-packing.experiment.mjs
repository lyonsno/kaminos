import flumpf from './flumpf-support-patches.experiment.mjs';

export default {
  id:'flumpf-packing', title:'Flumpf — loose and packed ash',
  create(context) {
    return flumpf.create({...context,inputs:{...context.inputs,fixture:'shoes',packing:true}});
  },
};

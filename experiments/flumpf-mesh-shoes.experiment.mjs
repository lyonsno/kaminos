import flumpf from './flumpf-support-patches.experiment.mjs';

export default {
  id:'flumpf-mesh-shoes', title:'Flumpf — mesh scrape tracks',
  create(context) {
    return flumpf.create({...context, inputs:{...context.inputs, fixture:'shoes'}});
  },
};

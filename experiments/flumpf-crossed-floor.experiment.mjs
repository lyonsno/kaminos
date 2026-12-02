import flumpf from './flumpf-support-patches.experiment.mjs';

export default {
  id:'flumpf-crossed-floor', title:'Flumpf — crossed scrapes',
  create(context) {
    return flumpf.create({...context, inputs:{...context.inputs, fixture:'crossings'}});
  },
};

import flumpf from './flumpf-support-patches.experiment.mjs';

export default {
  id:'flumpf-firing-yard', title:'Flumpf — firing yard',
  create(context) {
    return flumpf.create({...context,inputs:{...context.inputs,fixture:'yard'}});
  },
};

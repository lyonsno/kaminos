import pipeExperiment from './flumpf-support-patches.experiment.mjs';

export default {
  id:'flumpf-kiln-field',
  title:'Flumpf — ten kilns',
  create(context) {
    return pipeExperiment.create({...context,inputs:{...context.inputs,fixture:'kilns'}});
  },
};

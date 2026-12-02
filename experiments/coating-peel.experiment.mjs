import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {createCoatingPeel} from './coating-peel/source.mjs';
export default surfaceTeacherExperiment({
  id:'coating-peel',title:'Chipped enamel · bending and release',
  readSchema:'kaminos.tracked-coating-experiment.v1',label:'Chipped enamel on oxide',
  sourceURL:'mechanical:tracked-coating-peel-v1',createSource:createCoatingPeel,
  initialView:{position:[1.48,.94,1.12],target:[.03,.12,0],fov:38},
  describeSource:(_config,source)=>source.mechanics,
  sweepLight(degrees){
    const a=degrees*Math.PI/180;
    return [{type:'directional',position:[Math.sin(a),Math.cos(a),.34],color:[2,1.96,1.88]}];
  },
  sourceControls:[['Load cycle','source','cycle',.02,0]],
  boundary:'0 starts with a chipped edge. At 1 the peak bending moment has peeled it back. At 2 the moment is removed and the film settles over its broken bonds. Oxide grain stays on the steel.',
});

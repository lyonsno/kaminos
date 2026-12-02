import { surfaceTeacherExperiment } from './surface-teacher-experiment.mjs';
import { createCoatingField } from './coating-field/source.mjs';

export default surfaceTeacherExperiment({
  id:'coating-field',title:'Weathered enamel · peeling field',
  readSchema:'kaminos.coating-field-experiment.v1',label:'Fractured enamel on oxide',
  sourceURL:'mechanical:periodic-coating-field-v1',createSource:createCoatingField,
  initialView:{position:[1.65,2.68,2.92],target:[.15,.035,.04],fov:39},
  describeSource:(_config,source)=>source.mechanics,
  sweepLight(degrees){
    const a=degrees*Math.PI/180;
    return [{type:'directional',position:[Math.sin(a),Math.cos(a),.34],color:[2,1.96,1.88]}];
  },
  sourceControls:[['Load cycle','source','cycle',.02,0]],
  sourceToggles:[['Show neighboring tiles','repeat']],
  boundary:'Load 0 to 1 to peel, then 1 to 2 to release. Each repeat contains fourteen enamel flakes. The neighboring tiles participate in the lighting.',
});

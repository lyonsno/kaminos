import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {createLipTransport} from './paint-lip/transport-source.mjs';

export default surfaceTeacherExperiment({
  id:'paint-lip-transport',title:'Peeling paint · path-traced reference',
  readSchema:'kaminos.paint-lip-transport-experiment.v1',label:'Enamel lip and exposed oxide',
  sourceURL:'authored:paint-lip-transport-v1',createSource:createLipTransport,
  initialView:{position:[1.24,1.18,1.62],target:[.57,.19,.03],fov:34},
  sweepLight(degrees){
    const radians=degrees*Math.PI/180;
    return [{type:'directional',position:[Math.sin(radians),Math.cos(radians),0],color:[2,2,2]}];
  },
  defaultMaterials:[],sourceControls:[
    ['Tip lift','source','lift',.005,.18],['Curl (rad)','source','curl',.02,0],
    ['Film thickness','source','thickness',.001,.001],
  ],
  boundary:'Authored transport reference. The yellow corner belongs to the oxide. Drag Key angle through zero to carry the shadow across it. Use studio lights switches to the scene rig.',
});

// Validate server submissions with the same grammar and placement readers as the editor.
import {readFileSync} from 'node:fs';
import {checkedPose} from '../../scene-edit-session.mjs';
import {checkedCameraView} from '../../scene-camera-views.mjs';
import {checkedGrammar,featureCenter} from './grammar.mjs';

let number=0;
try {
  for(const recipe of JSON.parse(readFileSync(0,'utf8'))){
    number++;
    const model=checkedGrammar(recipe.grammar);
    checkedPose(recipe.placement);
    checkedCameraView(recipe.view);
    const {near,far,projection}=recipe.view;
    if(!Number.isFinite(near)||!Number.isFinite(far)||near<=0||far<=near)throw Error('Invalid camera clipping planes');
    if(projection&&(typeof projection.orthographic!=='boolean'||typeof projection.auto!=='boolean'))throw Error('Invalid camera projection');
    featureCenter(model,recipe.feature);
  }
} catch(error){
  process.stderr.write('Pose '+number+' cannot be reopened: '+error.message+'\n');
  process.exitCode=1;
}

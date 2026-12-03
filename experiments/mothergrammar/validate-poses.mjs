// Validate server submissions with the same grammar and placement readers as the editor.
import {readFileSync} from 'node:fs';
import {checkedPose} from '../../scene-edit-session.mjs';
import {checkedWorkbenchView} from '../../workbench-scene-host.mjs';
import {checkedCameraView} from '../../scene-camera-views.mjs';
import {checkedGrammar,featureCenter} from './grammar.mjs';

let number=0;
try {
  for(const recipe of JSON.parse(readFileSync(0,'utf8'))){
    number++;
    const model=checkedGrammar(recipe.grammar);
    checkedPose(recipe.placement);
    checkedCameraView(recipe.view);
    checkedWorkbenchView({zoom:1,...recipe.view},true);
    featureCenter(model,recipe.feature);
  }
} catch(error){
  process.stderr.write('Pose '+number+' cannot be reopened: '+error.message+'\n');
  process.exitCode=1;
}

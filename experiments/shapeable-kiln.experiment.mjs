import workshop from './link-workshop.experiment.mjs';
import {compactKiln} from './link-workshop/compact-kiln.mjs';
export default {id:'shapeable-kiln',title:'Shape and articulate a kiln',async create(context){
 if(context.inputs?.objectId)return workshop.create(context);
 const source=compactKiln();return workshop.create({...context,inputs:{recipe:source.recipe,bodies:source.geometry,mode:'B',view:{position:[6.3,4.4,6.3],target:[-.5,1.35,-1.1]}}});
}};

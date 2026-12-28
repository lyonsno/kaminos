// kaminos-test: node
import assert from 'node:assert/strict';
import {checkedBurnable} from '../src/scene-burning-settings.mjs';
import {buildSceneDocument,planSceneRestore} from '../src/scene-persistence-core.js';
const record={id:'wood',type:'glb',source:'/api/read?root=assets&path=wood.glb',burnable:{enabled:true,material:'wood',structure:true}};
assert.equal(checkedBurnable(record).structure,true,'The ordinary burn property must retain requested structural analysis');
assert.equal(planSceneRestore(buildSceneDocument({objects:[record]})).objects[0].burnable.structure,true);
assert.throws(()=>checkedBurnable(record,{...record.burnable,structure:'yes'}),/structure/i);
assert.deepEqual(checkedBurnable(record,{enabled:true,material:'wood'}),{enabled:true,material:'wood'},'Existing burn settings preserve their meaning');
const fracture={...record,burnable:{...record.burnable,fracture:true}};
assert.equal(checkedBurnable(fracture).fracture,true,'Live fracture must be an ordinary persisted object property');
assert.equal(planSceneRestore(buildSceneDocument({objects:[fracture]})).objects[0].burnable.fracture,true);
assert.throws(()=>checkedBurnable(record,{...record.burnable,fracture:'yes'}),/fracture/i);

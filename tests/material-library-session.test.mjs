// kaminos-test: node
import {strict as assert} from 'node:assert';
import {readLibraryDraft, rememberLibraryDraft, savedLibraryKey} from '../material-library-session.mjs';

const saved = new Map();
const current = {gain:1.14,mode:'learned'};
const earlier = {gain:.9,mode:'source'};
rememberLibraryDraft(saved,'grist','current', {inputs:current,view:{fov:35}});
assert.equal(readLibraryDraft(saved,'grist','current',false),undefined,'Current opens the published setup');
assert.equal(readLibraryDraft(saved,'grist','earlier',true),undefined);
assert.equal(savedLibraryKey(saved,'grist'),'current','opening history cannot replace the last edit');
rememberLibraryDraft(saved,'grist','earlier',{inputs:earlier,view:{fov:42}});
assert.equal(savedLibraryKey(saved,'grist'),'earlier');
assert.deepEqual(readLibraryDraft(saved,'grist','current',true)?.inputs,current);
assert.deepEqual(readLibraryDraft(saved,'grist','earlier',true)?.inputs,earlier);
const oldRecord = new Map([['enamel',{key:'legacy',view:{fov:36}}]]);
assert.deepEqual(readLibraryDraft(oldRecord,'enamel','legacy',true)?.view,{fov:36});

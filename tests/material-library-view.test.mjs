// kaminos-test: node
import {strict as assert} from 'node:assert';
import {makeLibraryView, readLibraryView} from '../material-library-view.mjs';

const view = {position:[1,2,3], target:[0,0,0], up:[0,1,0], near:.01, far:100, fov:42};
const address = makeLibraryView('http://127.0.0.1:8634/?experiment=material-study',
  'http://127.0.0.1:8671', view);
assert.deepEqual(readLibraryView(address), {origin:'http://127.0.0.1:8671', view});
assert.equal(new URL(address).searchParams.get('experiment'), 'material-study');
assert.equal(readLibraryView(address.replace('127.0.0.1%3A8671', 'other.example')), null);
const bad = new URL(address);
bad.searchParams.set('library_view', JSON.stringify({...view, position:[null,2,3]}));
assert.deepEqual(readLibraryView(bad), {origin:'http://127.0.0.1:8671', view:null});

for (const origin of ['http://localhost:8671','http://[::1]:8671']) {
  assert.deepEqual(readLibraryView(makeLibraryView(address,origin,view)), {origin,view});
}
const setup = new URL(makeLibraryView(address,'http://localhost:8671',view,{mode:'compare',load:.64}));
assert.deepEqual(JSON.parse(setup.searchParams.get('experiment_inputs')), {mode:'compare',load:.64});

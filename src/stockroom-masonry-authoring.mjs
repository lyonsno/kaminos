import {dimensions, masonrySource, masonryType, stones} from './stockroom-masonry-record.mjs';
import {rebond} from './stockroom-masonry.mjs';
import {mountMasonryFields} from './stockroom-masonry-controls.mjs';

export function installMasonryAuthoring({document, edits, workingScene, selected, assertAvailable, createId,
  targets, load, remove, insertion, refresh, own, aim, hasBindings}) {
  function entry(id) {
    const row = workingScene.find(id);
    if (row?.type !== masonryType) throw Error('Select a masonry object');
    return row;
  }
  function target(id) {
    const key = '@masonry:' + id;
    if (!targets.has(key)) {
      edits.register(key, {
        read: () => entry(id).masonry,
        check: dimensions,
        write(recipe) {
          const row = entry(id), root = row.object;
          if (!rebond(root, recipe, {hasBindings: hasBindings(id)})) return;
          row.masonry = root.userData.kaminosSceneObject.masonry = root.userData.masonry;
          refresh({id, root});
        },
      });
      targets.add(key);
    }
    return key;
  }
  async function add(options) {
    assertAvailable();
    const arrival = workingScene.arrival();
    const id = createId();
    const record = {id, type: masonryType, source: masonrySource, label: 'Masonry', fileName: 'Masonry',
      masonry: dimensions(options), stock: stones.map(s => s.sha256)};
    const root = await load(record, null, {activate: true, isCurrent: arrival.isCurrent});
    try {
      root.position.fromArray(aim());
      refresh({id, root});
      await insertion(id);
      return id;
    } catch (error) {
      if (workingScene.find(id)?.object === root) remove(id, {recordHistory: false});
      throw error;
    }
  }
  function set(id, patch) {
    entry(id);
    assertAvailable();
    const key = target(id);
    try {return edits.apply(key, patch, 'Edit masonry');}
    catch (error) {
      if (edits.state().active?.id === key) edits.cancel();
      throw error;
    }
  }
  const panel = document.createElement('section');
  panel.innerHTML = '<h3>Masonry</h3>';
  document.getElementById('transform-inspector').append(panel);
  const fields = mountMasonryFields(panel, {
    read: () => selected()?.type === masonryType ? selected().object : null,
    locked: () => hasBindings(selected().id),
    history: {edits, id: () => target(selected().id), own},
    write(patch) {
      if (edits.state().active?.id === '@masonry:' + selected()?.id) edits.preview(patch);
    },
  });
  edits.subscribe(fields.sync);
  return {add, set, sync: fields.sync};
}

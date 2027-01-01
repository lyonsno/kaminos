import {loadMasonry, rebond} from '../src/stockroom-masonry.mjs';
import {dimensions, stones} from '../src/stockroom-masonry-record.mjs';
import {mountMasonryFields, stoneCount} from '../src/stockroom-masonry-controls.mjs';
import {disposeOwnedSceneTree} from '../src/workbench-scene-host.mjs';

export default {
  id: 'stockroom-masonry',
  title: 'Stockroom masonry',
  async create({host, inputs, record, updateInputs}) {
    const initial = dimensions(inputs);
    const session = await host.scene.open();
    let root, asset, fields;
    try {
      root = await loadMasonry(initial);
      const fresh = host.scene.objects().every(row => ['flame-emitter', 'simulation-domain'].includes(row.type));
      if (fresh) root.position.y = host.scene.ground().height + .16;
      asset = await session.attach(root, {owned: true, metadata: {
        label: 'Stockroom masonry', source: 'stockroom-masonry:' + stones.map(s => s.sha256).join(','), type: 'experiment',
      }});
      if (fresh) {
        session.setView({position: [2.6, 1.85, 5.1], target: [0, 1.28, 0]});
        host.scene.frame([root]);
      }
    } catch (error) {
      if (root && !asset) disposeOwnedSceneTree(root, []);
      await session.dispose();
      throw error;
    }
    function current() {
      if (!host.scene.objects().some(row => row.object === root)) throw Error('Masonry is no longer in the scene');
    }
    const read = () => ({
      objectId: asset.id, dimensions: {...root.userData.masonry}, stock: [...root.userData.stock], stones: stoneCount(root),
    });
    const operations = {
      resize(requested) {
        current();
        const hasBindings = host.scene.materials.read().bindings.some(binding => binding.objectId === asset.id);
        if (!rebond(root, requested, {hasBindings})) return read();
        host.scene.refreshPresentation(asset);
        const effective = read();
        fields?.sync();
        updateInputs({...effective.dimensions});
        record({kind: 'stockroom-masonry.resize', phase: 'applied', target: asset.id, requested, effective});
        return effective;
      },
      resetOrigin() {
        current();
        host.scene.setTransform(asset.id, {position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1]});
        return operations.frame();
      },
      frame() {
        current();
        host.scene.select(asset.id);
        host.scene.frame([root]);
        return session.readView();
      },
    };
    return {
      read, operations,
      mount({root: panel, document, invoke}) {
        fields = mountMasonryFields(panel, {read: () => root, write: patch => invoke('resize', patch)});
        for (const [action, title] of [['frame', 'Frame masonry'], ['resetOrigin', 'Reset to sill origin']]) {
          const button = document.createElement('button');
          button.type = 'button'; button.textContent = title;
          button.onclick = () => invoke(action).catch(fields.fail);
          panel.append(button);
        }
      },
      async dispose() {
        fields?.dispose();
        await session.dispose();
      },
    };
  },
};

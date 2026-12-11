// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createFacetInspection} from '../ash/facet-response.mjs';
import {MeshStandardNodeMaterial,TSL} from '../lib/three.webgpu.js';

test('the live appearance receives the packing source used to draw a new bed', () => {
  const tracked = [];
  const inspection = {mode:'facets', track(material,packed=false) {
    tracked.push({material,packed});
    return material;
  }};
  const surface=createSupportPatchSurface({inspection});
  try {
    const field=createFlumpf({rail:null,poreFraction:.25,floorHistory:true});
    field.add('floor',.01,.01,.025*field.pitch**2);
    surface.update(field);
    assert.ok(tracked.some(({packed,material})=>packed && surface.root.children.some(mesh=>mesh.material===material)),
      'newly drawn packed ash must use the live inspection material');
  } finally {surface.dispose();}
});

test('a failed draw restores the interactive bed and releases its comparison material with the tile', () => {
  const appearance=createFacetInspection();
  const source=appearance.track(new MeshStandardNodeMaterial());
  source.maskNode=TSL.float(1);
  const tile={material:source}, root={children:[tile]};
  let retained, disposed=0;
  assert.throws(()=>appearance.drawIntegral(root,()=>{
    retained=tile.material;
    assert.notEqual(retained,source);
    assert.equal(retained.maskNode,source.maskNode);
    assert.notEqual(retained.outputNode,source.outputNode);
    retained.addEventListener('dispose',()=>disposed++);
    throw Error('interrupted frame');
  }),/interrupted frame/);
  assert.equal(tile.material,source);
  appearance.drawIntegral(root,()=>assert.equal(tile.material,retained));
  source.dispose();
  assert.equal(disposed,1);
});

test('relighting and view changes preserve the other material controls', () => {
  const appearance=createFacetInspection({alignment:.3});
  const before=appearance.read();
  assert.throws(()=>appearance.configure({alignment:0,loose:-1}),/Invalid facet control/);
  assert.deepEqual(appearance.read(),before);
  appearance.configure({azimuth:80});
  appearance.set('normals');
  assert.deepEqual(appearance.read(),{...before,azimuth:80});
});

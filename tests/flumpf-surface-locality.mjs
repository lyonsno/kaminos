// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';

function meshDigests(draw) {
  return draw.root.children.map(({geometry})=>{
    const hash=createHash('sha256');
    for(const name of Object.keys(geometry.attributes).sort()){
      hash.update(name);
      hash.update(geometry.attributes[name].array);
    }
    return hash.update(geometry.index.array).digest('hex');
  }).sort();
}
function compareReconstruction(draw,field) {
  const fresh=createSupportPatchSurface();
  try {
    fresh.update(field);
    assert.deepEqual(meshDigests(draw),meshDigests(fresh));
  } finally {fresh.dispose();}
}

test('a landing rebuilds only the floor tiles that can sample it',()=>{
  const field=createFlumpf({rail:null,tileSize:1,depth:4,poreFraction:.25,floorHistory:true});
  for(let j=-2;j<=1;j++)for(let i=-2;i<=1;i++)field.add('floor',i+.5,j+.5,.02,0);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    for(const [x,z,level,tileCount] of [[-.55,-.55,4,1],[-.03,-.55,4,2],[-.03,-.03,4,4],[-.55,-.55,0,9]]){
      field.add('floor',x,z,.003,level);
      assert.equal(draw.update(field),tileCount,'floor tiles scheduled for this landing');
      compareReconstruction(draw,field);
    }
    const before=draw.read().surfaceRebuilds;
    assert.equal(draw.update(field),0);
    assert.equal(draw.read().surfaceRebuilds,before);
  } finally {draw.dispose();}
});

test('a local change on a mature measured roof leaves distant coating out of reconstruction',()=>{
  const pitch=.04;
  const field=createFlumpf({rail:null,poreFraction:.25,floorHistory:true,receivers:[{
    id:'kiln roof',minX:0,minZ:0,width:40,depth:12,pitch,measuredContour:true,
    sample:(x,z)=>z<.011 ? undefined : .35+.2*x,
  }]});
  const roof=field.footprints[0],draw=createSupportPatchSurface();
  for(let j=0;j<12;j++)for(let i=0;i<40;i++)field.depositColumn((i+.5)*pitch,(j+.5)*pitch,.003*pitch**2);
  const coating=roof.coating,visited=new Set();
  roof.coating=cell=>{visited.add(cell);return coating(cell);};
  try{
    draw.update(field);
    for(const [i,j] of [[3,2],[7,7],[8,1]]){
      visited.clear();
      field.depositColumn((i+.5)*pitch,(j+.5)*pitch,.004*pitch**2);
      draw.update(field);
      assert.ok(visited.size>0);
      assert.ok([...visited].every(cell=>cell.i<20),'a change on the left rebuilt the far half of the roof');
      compareReconstruction(draw,field);
    }
    visited.clear();
    draw.update(field);
    assert.equal(visited.size,0);
  } finally {draw.dispose();}
});

test('settled floor keeps its mesh, indices and upload buffers after a local landing',()=>{
  const field=createFlumpf({rail:null,tileSize:1,depth:4,poreFraction:.25,floorHistory:true});
  field.add('floor',.5,.5,.03,0);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const main=draw.root.children.find(m=>m.geometry.index.count===16*16*6);
    const index=main.geometry.index, position=main.geometry.attributes.position;
    field.add('floor',.46,.54,.001);
    draw.update(field);
    assert.ok(draw.root.children.includes(main),'an interior landing discarded the mature mesh');
    assert.equal(main.geometry.index,index);
    assert.equal(main.geometry.attributes.position,position);
    assert.ok(position.updateRanges.length && position.updateRanges[0].count<position.array.length);
    compareReconstruction(draw,field);
    field.sweep([.46,0,.54],[.52,0,.54],.12);
    draw.update(field);
    compareReconstruction(draw,field);
  } finally {draw.dispose();}
});

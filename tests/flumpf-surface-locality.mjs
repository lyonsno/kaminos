// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';

import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {BoxGeometry,Mesh} from '../lib/three.core.js';

function meshDigests(draw) {
  return draw.root.children.map(({geometry})=>{
    const hash=createHash('sha256');
    for(const name of Object.keys(geometry.attributes).sort()){
      hash.update(name);
      const attr=geometry.attributes[name];
      hash.update(attr.array.subarray(0,attr.count*attr.itemSize));
    }
    return hash.update(geometry.index.array.subarray(0,geometry.index.count)).digest('hex');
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

test('a mature roof keeps one draw and reuses its GPU buffers for fixed-topology landings',()=>{
  const pitch=.04;
  const field=createFlumpf({rail:null,receivers:[{id:'sheet',minX:0,minZ:0,width:24,depth:9,pitch,sample:()=>.25}]});
  for(let j=0;j<9;j++)for(let i=0;i<24;i++)field.depositColumn((i+.5)*pitch,(j+.5)*pitch,.004*pitch**2);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    assert.equal(draw.root.children.length,1,'one coated receiver should take one draw');
    const mesh=draw.root.children[0],position=mesh.geometry.attributes.position,index=mesh.geometry.index;
    field.depositColumn(.14,.14,.0000005);
    draw.update(field);
    assert.equal(mesh.geometry.attributes.position,position);
    assert.equal(mesh.geometry.index,index);
    assert.ok(position.updateRanges.length && position.updateRanges[0].count<position.array.length);
    compareReconstruction(draw,field);
  } finally {draw.dispose();}
});

test('coating growth and removal in different blocks preserve every retained vertex and index',async()=>{
  const {updateCoatingDraw}=await import('../ash/coating-draw.mjs');
  const {BufferGeometry,Float32BufferAttribute}=await import('../lib/three.core.js');
  const blocks=new Map();
  const block=(key,n)=>{
    const g=new BufferGeometry(),positions=[],indices=[];
    for(let t=0;t<n;t++){
      positions.push(key,t,0,key+1,t,0,key,t,1);
      indices.push(t*3,t*3+2,t*3+1);
    }
    g.setAttribute('position',new Float32BufferAttribute(positions,3));g.setIndex(indices);g.computeBoundingSphere();
    return g;
  };
  let actual=null;
  try{
    for(const edit of [[[0,2],[1,8],[2,3],[3,5],[4,4]],[[1,2],[3,9]],[[0,9],[2,0],[3,2]],[[0,20],[3,10]],[[0,0],[1,0],[3,0],[4,0]]]){
      const changes=new Map();
      for(const [key,n] of edit){
        const g=n ? block(key,n) : null;
        changes.set(key,g);
        blocks.get(key)?.dispose();
        if(g)blocks.set(key,g);else blocks.delete(key);
      }
      const next=updateCoatingDraw(actual,changes);
      if(next!==actual)actual?.dispose();
      actual=next;
      const full=updateCoatingDraw(null,blocks);
      try {
        const snap=g=>meshDigests({root:{children:g ? [{geometry:g}] : []}});
        assert.deepEqual(snap(actual),snap(full));
      } finally {full?.dispose();}
    }
    assert.equal(actual,null);
  }finally{actual?.dispose();for(const g of blocks.values())g.dispose();}
});

test('covered ground beside a dry strip updates in place even though the tile is irregular',()=>{
  const field=createFlumpf({rail:null,tileSize:1,depth:4,poreFraction:.25});
  for(let i=1;i<15;i++)for(let j=0;j<12;j++){
    field.add('floor',(i+.5)/16,(j+.5)/16,.005/256);
  }
  field.add('floor',.53,.90,.005/256); // isolated strand adds center vertices outside the landing
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const initial=draw.root.children.map(m=>m.geometry);
    field.add('floor',.52,.40,.003/256);
    draw.update(field);
    assert.deepEqual(draw.root.children.map(m=>m.geometry.uuid),initial.map(g=>g.uuid));
    assert.ok(draw.read().floorPartialUpdates>0);
    compareReconstruction(draw,field);
  } finally {draw.dispose();}
});

test('switching coating history rebuilds the draw with exactly the current attributes',async()=>{
  const {updateCoatingDraw}=await import('../ash/coating-draw.mjs');
  const {BufferGeometry,Float32BufferAttribute}=await import('../lib/three.core.js');
  const surface=new BufferGeometry();
  surface.setAttribute('position',new Float32BufferAttribute([0,0,0,0,0,1,1,0,0],3));
  surface.setIndex([0,1,2]);surface.computeBoundingSphere();
  const blocks=new Map([[0,surface]]);
  const before=updateCoatingDraw(null,blocks);
  surface.setAttribute('scrapeShear',new Float32BufferAttribute([1,0,1,0,1,0],2));
  const history=updateCoatingDraw(before,blocks);
  surface.deleteAttribute('scrapeShear');
  const plain=updateCoatingDraw(history,blocks);
  try {
    assert.ok(history.hasAttribute('scrapeShear'));
    assert.equal(plain.hasAttribute('scrapeShear'),false);
  } finally {for(const geometry of new Set([before,history,plain,surface]))geometry.dispose();}
});

test('recoating a measured block junction only visits the changed surface and its normal stencil',()=>{
  const pitch=.035;
  const field=createFlumpf({rail:null,poreFraction:.25,receivers:[{
    id:'stone',pitch,minX:0,minZ:0,width:16,depth:16,measuredContour:true,
    sample:(x,z)=>.25+.001*Math.sin(x*112+z*70),
  }]});
  const roof=field.footprints[0],draw=createSupportPatchSurface();
  const land=(i,j)=>field.depositColumn((i+.8)*pitch,(j+.35)*pitch,1.5e-6);
  for(let j=0;j<16;j++)for(let i=0;i<16;i++)land(i,j);
  try {
    draw.update(field);
    const mesh=draw.root.children[0],geometry=mesh.geometry;
    const coating=roof.coating,visited=new Set();
    roof.coating=cell=>{visited.add(cell);return coating(cell);};
    land(7,7);
    draw.update(field);
    assert.equal(mesh.geometry,geometry);
    assert.ok(visited.size>0 && [...visited].every(c=>Math.abs(c.i-7)<=3 && Math.abs(c.j-7)<=3),
      'one hit visited '+visited.size+' cells, beyond two changed rings and the normal halo');
    assert.ok(geometry.attributes.position.updateRanges.length);
    assert.equal(geometry.index.updateRanges.length,0);
    compareReconstruction(draw,field);
    land(1,2);land(13,14);
    draw.update(field);
    compareReconstruction(draw,field);
  } finally {draw.dispose();}
});

for(const flat of [false,true])test(`offscreen ${flat ? 'flat' : 'curved'} hits upload the changed rows without bridging untouched blocks`,t=>{
  const pitch=.035;
  const field=createFlumpf({rail:null,poreFraction:.25,receivers:[{
    id:'stone',pitch,minX:0,minZ:0,width:32,depth:16,measuredContour:true,
    sample:(x,z)=>flat ? .25 : .25+.001*Math.sin(x*112+z*70),
  }]});
  const land=(i,j)=>field.depositColumn((i+.8)*pitch,(j+.35)*pitch,1.5e-6);
  for(let j=0;j<16;j++)for(let i=0;i<32;i++)land(i,j);
  const draw=createSupportPatchSurface();
  try {
    draw.update(field);
    const g=draw.root.children[0].geometry;
    const copy=new Map(Object.values(g.attributes).map(a=>[a,a.array.slice()]));
    for(const [i,j] of [[3,3],[28,12],[3,3]]){land(i,j);draw.update(field);}
    assert.equal(draw.root.children[0].geometry,g);
    for(const [attr,gpu] of copy){
      let end=-1,uploaded=0;
      for(const r of attr.updateRanges){
        assert.ok(r.start>end,'pending intervals overlap or touch');
        end=r.start+r.count;
        gpu.set(attr.array.subarray(r.start,end),r.start);
        uploaded+=r.count;
      }
      assert.deepEqual(gpu,attr.array);
      t.diagnostic(`queued ${uploaded*attr.array.BYTES_PER_ELEMENT} bytes in ${attr.updateRanges.length} ranges of ${attr.array.byteLength}`);
      assert.ok(uploaded<attr.array.length*.18,'queued '+uploaded+' of '+attr.array.length+' elements for two local patches');
    }
    assert.equal(g.index.updateRanges.length,0);
    compareReconstruction(draw,field);
  }finally{draw.dispose();}
});

function triangles(draw) {
  const result=[];
  for(const mesh of draw.root.children){
    const g=mesh.geometry;
    for(let k=0;k<g.index.count;k+=3){
      const hash=createHash('sha256');
      for(let n=k;n<k+3;n++)for(const name of Object.keys(g.attributes).sort()){
        const a=g.attributes[name],s=g.index.getX(n)*a.itemSize;
        hash.update(name).update(a.array.subarray(s,s+a.itemSize));
      }
      result.push(hash.digest('hex'));
    }
  }
  return result.sort();
}

test('a new ridge can grow between settled tiles without streaming those tiles again',()=>{
  const field=createFlumpf({rail:null,tileSize:1,depth:3,poreFraction:.25});
  const draw=createSupportPatchSurface({batchFloor:true}),fresh=createSupportPatchSurface();
  function land(x){
    field.add('floor',8+x,.44,.00001);
    draw.update(field);
    return draw.root.children[0].geometry;
  }
  try {
    land(.44);land(1.44);
    const g=land(2.44),before=g.userData.coatingSpans;
    g.computeBoundingBox();
    assert.equal(g.boundingBox.min.x,8,'unused vertex space extended the floor back to the origin');
    const buffers=[g.index,...Object.values(g.attributes)];
    const uploaded=buffers.map(a=>a.array.slice());
    for(const a of buffers)a.clearUpdateRanges();
    assert.equal(land(.56),g);
    const after=g.userData.coatingSpans;
    assert.ok(after.get(0).vertexCount>before.get(0).vertexCount);
    assert.equal(g.attributes.ashPacking.updateRanges.length,0,'unchanged packing was queued');
    assert.equal(g.attributes.position.updateRanges.length,1);
    assert.ok(g.attributes.position.updateRanges[0].start>=before.get(0).vertexCount*3,
      'flat grid was queued along with the new center');
    for(const key of [1,2]){
      const span=after.get(key);
      assert.equal(span.vertex,before.get(key).vertex,'unrelated vertices shifted');
      for(const a of Object.values(g.attributes)){
        const start=span.vertex*a.itemSize,end=start+span.vertexCount*a.itemSize;
        assert.ok(a.updateRanges.every(r=>r.start+r.count<=start || r.start>=end));
      }
    }
    // Skip a draw, edit in place, then grow again before consuming the pending writes.
    assert.equal(land(.44),g);
    assert.equal(land(.32),g);
    assert.equal(g.attributes.ashPacking.updateRanges.length,0);
    for(const [i,a] of buffers.entries()){
      for(const {start,count} of a.updateRanges){
        assert.equal(start*a.array.BYTES_PER_ELEMENT%4,0);
        assert.equal(count*a.array.BYTES_PER_ELEMENT%4,0);
        uploaded[i].set(a.array.subarray(start,start+count),start);
      }
      assert.deepEqual(uploaded[i],a.array);
    }
    assert.equal(g.drawRange.count,g.index.count);
    assert.ok(g.index.array.subarray(0,g.index.count).every(v=>v<g.attributes.position.count));
    fresh.update(field);
    assert.deepEqual(triangles(draw),triangles(fresh));
  } finally {draw.dispose();fresh.dispose();}
});

test('yard batches retain the actual lit triangles through sleep, new landings, motion and reset',t=>{
  const field=createFlumpf({rail:null,tileSize:1,depth:4,poreFraction:.25});
  for(let i=-4;i<4;i++)for(let j=-2;j<2;j++)field.add('floor',i+.5,j+.5,.02,0);
  const draw=createSupportPatchSurface({batchFloor:true});
  function compare(){
    draw.update(field);
    const fresh=createSupportPatchSurface();
    try {
      fresh.update(field);
      t.diagnostic(`floor draws ${fresh.root.children.length} -> ${draw.root.children.length}`);
      assert.ok(draw.root.children.length<=fresh.root.children.length/3,'still drawing every floor tile');
      assert.deepEqual(triangles(draw),triangles(fresh));
      assert.ok(draw.root.children.every(mesh=>mesh.receiveShadow));
    } finally {fresh.dispose();}
  }
  try {
    compare();
    const ids=draw.root.children.map(m=>m.geometry.uuid);
    assert.equal(draw.update(field),0);
    assert.deepEqual(draw.root.children.map(m=>m.geometry.uuid),ids);
    field.add('floor',-.55,-.55,.002);
    compare();
    assert.deepEqual(draw.root.children.map(m=>m.geometry.uuid),ids);
    field.sweep([-.46,0,-.54],[.52,0,-.54],.12);
    compare();
    draw.update(createFlumpf({rail:null}));
    assert.equal(draw.root.children.length,0);
  }finally{draw.dispose();}
});

test('a sparse shoulder enters and leaves the next draw block without owning any bulk',()=>{
  const pitch=.035;
  const field=createFlumpf({rail:null,poreFraction:.25,receivers:[{
    id:'plate',pitch,minX:0,minZ:0,width:17,depth:10,measuredContour:true,sample:()=>.25,
  }]});
  const roof=field.footprints[0],draw=createSupportPatchSurface();
  const dose=1.5e-6;
  try{
    // Keep an unrelated deposit in the same destination block during removal.
    field.depositColumn(9.5*pitch,5.5*pitch,dose);
    draw.update(field);
    for(const [offset,volume] of [[7.98,.02*dose],[7.05,dose],[7.98,5*dose]]){
      field.depositColumn(offset*pitch,4.5*pitch,volume);
      draw.update(field);
      const mesh=draw.root.children[0],span=mesh.geometry.userData.coatingSpans.get(1);
      const shoulder=roof.neighbors(8,4);
      assert.equal(shoulder.thickness,0);
      assert.equal(span.cells.has(shoulder),offset>7.9,'only the part of the pile crossing the block belongs in it');
      assert.ok(mesh.geometry.attributes.ashPacking.array.every(Number.isFinite));
      compareReconstruction(draw,field);
    }
  }finally{draw.dispose();}
});

test('the first shoe contact unbatches only the worked tile, and rain can cover it again',()=>{
  const f=createFlumpf({rail:null,depth:4,poreFraction:.25});
  for(let i=0;i<3;i++)for(let j=0;j<2;j++)f.add('floor',(i+.5)*.64,(j+.5)*.64,.04*.64**2,0);
  const draw=createSupportPatchSurface({batchFloor:true});
  const sole=bakeUnderside(new Mesh(new BoxGeometry(.08,.02,.08)));
  const press=y=>{
    const a=[.26,y,.32],b=[.38,y,.32];
    return f.sweep(a,b,sole.radius,shoeSweep(sole,a,b,0));
  };
  const compare=()=>{
    const fresh=createSupportPatchSurface();
    try{
      fresh.update(f);
      assert.deepEqual(triangles(draw),triangles(fresh));
    }finally{fresh.dispose();}
  };
  try{
    draw.update(f);
    const n=draw.root.children.length,initial=draw.read();
    assert.equal(initial.surfaceTiles,20);
    assert.equal(n,4);
    assert.ok(initial.surfaceTiles>n);
    const remote=draw.root.children.find(m=>m.geometry.boundingSphere.center.x<0);
    assert.ok(remote);
    const far=remote.geometry;
    assert.equal(press(.15).floorContact,false);
    assert.equal(draw.update(f),0,'a shoe in air must not invalidate the bed');
    assert.equal(press(.047).floorContact,true);
    draw.update(f);
    assert.equal(draw.read().surfaceRebuilds-initial.surfaceRebuilds,1);
    assert.equal(draw.root.children.length,n+1);
    assert.ok(draw.root.children.includes(remote) && remote.geometry===far);
    const marked=draw.root.children.filter(m=>m.geometry.hasAttribute('uv'));
    assert.equal(marked.length,1);
    assert.ok(marked[0].material!==remote.material);
    compare();
    f.add('floor',.28,.32,1e-6);
    draw.update(f);
    compare();
    // Deep clean fallout hides the print. Remove its private draw as well.
    f.add('floor',.32,.32,.08*.64**2,0);
    draw.update(f);
    assert.equal(draw.root.children.length,n);
    assert.ok(!draw.root.children.includes(marked[0]));
    assert.ok(draw.root.children.includes(remote) && remote.geometry===far);
    compare();
    // A shallow rub can leave a mark with no change in bulk or topology.
    f.floorHistory.record(.31,.31,f.height('floor',.31,.31),1,0,1);
    assert.equal(draw.update(f),1);
    assert.equal(draw.root.children.length,n+1);
    assert.ok(draw.root.children.some(m=>m.geometry.hasAttribute('uv') && m.material.map));
    compare();
    draw.update(createFlumpf({rail:null}));
    assert.equal(draw.root.children.length,0);
  }finally{draw.dispose();}
});

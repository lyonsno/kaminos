// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {boxContactShape,materialContactShape,contactShapeFeatures,contactShapeSeparation} from '../fracture-contact-shape.mjs';

test('complete polygon determines its normal when its first three points are collinear',()=>{
 // Same failure as the clipped original arm joint at grid2, piece11, leaf5:
 // the first three boundary vertices are collinear on a valid support face.
 const box=boxContactShape([1,1,1]);
 const vertices=Float32Array.from([...box.vertices,-1,-1,0]);
 const shape={...box,vertices,faces:[[0,8,4,6,2],...box.faces.slice(1)]};
 assert.deepEqual(contactShapeFeatures(shape).normals[0],[-1,0,0]);
 assert.equal(contactShapeSeparation(shape,[0,0,0],box,[3,0,0]).separation,1);
 const degenerate={vertices:Float32Array.from([0,0,0,1,0,0,2,0,0]),faces:[[0,1,2]]};
 assert.throws(()=>contactShapeFeatures(degenerate),/Degenerate collision face/);
});

test('source hull deduplication uses the same coordinate precision as GPU support vertices',()=>{
 // Float64 points can differ yet become the same Float32 GPU support point.
 // Preserve all quantized support positions without duplicate vertices/edges.
 const positions=Float64Array.from([...boxContactShape([1,1,1]).vertices,1,1+1e-10,1,1,1,1+1e-10]);
 const shape=materialContactShape({positions,indices:Uint32Array.from({length:10},(_,i)=>i)},[0,0,0],[1,1,1]);
 const points=[];for(let i=0;i<shape.vertices.length;i+=3)points.push(Array.from(shape.vertices.subarray(i,i+3)).join(','));
 assert.equal(new Set(points).size,points.length,'distinct hull IDs must not collapse to one GPU point');
 assert.equal(points.length,8);
 for(const e of contactShapeFeatures(shape).edges)assert.notEqual(points[e[0]],points[e[1]]);
});

test('near-coplanar support patches keep a closed hull across separate boundary cycles',()=>{
 const points=[
  [.9729971885681152,.5771318078041077,1.2620551203765002e-14],
  [-.4287627339363098,.16382808983325958,6.236706978765202e-14],
  [.4540429711341858,.33703649044036865,4.634820291774498e-14],
  [.9177787899971008,.16604958474636078,1.2955413821000728e-14],
  [.9819781184196472,-.3677471876144409,-2.980494218535754e-15],
  [-.6549960374832153,-.8358346819877625,1.8470884950673103e-14],
  [-.29642266035079956,-.48138782382011414,5.496104398959763e-14],
 ];
 const shape=materialContactShape(
  {positions:Float32Array.from(points.flat()),indices:Uint32Array.from(points,(_,i)=>i)},
  [0,0,0],[1,1,1]
 );
 assert.equal(shape.kind,'convex-source');
 const {edges,edgeFaces}=contactShapeFeatures(shape);
 assert.ok(edgeFaces.every(faces=>faces.length===2),'Recovered hull edges need both adjacent faces');
 assert.equal(new Set(shape.faces.flat()).size-edges.length+shape.faces.length,2,
  'Recovered support must be one closed convex hull topology');
});

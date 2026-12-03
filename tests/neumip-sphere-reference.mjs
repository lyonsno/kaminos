// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Matrix4,SphereGeometry,Vector3} from '../lib/three.webgpu.js';
import {buildSphereReferenceQueries,loadSphereReference,sphereReferenceFrame} from '../experiments/neumip-sphere-reference.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`expected ${b}, got ${a}`);

test('source uses the native sphere chart, including the signs of the material ray coordinates',()=>{
 const geometry=new SphereGeometry(1,16,8);
 geometry.computeTangents();
 try{
  const {position,tangent,uv}=geometry.attributes;
  const vertex=4*17+4;
  const frame=sphereReferenceFrame(uv.getX(vertex),uv.getY(vertex));
  frame.normal.toArray().forEach((value,axis)=>close(value,position.array[vertex*3+axis]));
  frame.tangent.toArray().forEach((value,axis)=>close(value,tangent.array[vertex*4+axis]));
  close(tangent.getW(vertex),1);
 }finally{geometry.dispose();}
 const {normal,tangent}=sphereReferenceFrame(.125,.375);
 const bitangent=normal.clone().cross(tangent);
 const light=normal.clone().addScaledVector(tangent,.3).addScaledVector(bitangent,.2).normalize();
 const viewpoint=normal.clone().addScaledVector(tangent,.1).addScaledVector(bitangent,-.25).normalize();
 const result=buildSphereReferenceQueries({size:4,matrix:new Matrix4().toArray(),
  eye:normal.clone().addScaledVector(viewpoint,3).toArray(),uvScale:3,lights:[
   {type:'directional',position:light.toArray()},
   {type:'directional',position:light.clone().negate().toArray()},
  ]});
 const [front,back]=result.batches;
 const index=front.pixels.indexOf(4);
 assert.ok(index>=0);
 assert.ok(!back?.pixels.includes(4));
 const expected=[.375,.125,-viewpoint.dot(tangent),-viewpoint.dot(bitangent),
  -light.dot(tangent),-light.dot(bitangent),0,0];
 expected.forEach((value,channel)=>close(front.queries[8*index+channel],value));
 close(front.weights[index],normal.dot(light));
 assert.ok(result.visibleTexels>0&&result.visibleTexels<16);
});

test('reference payload must match the selected capture bytes',async()=>{
 const source={schema:'kaminos.captured-ground-source.v1',triangles:[{}],materials:[{}],
  config:{tileSize:.01},referenceHeight:.32};
 const encoded=JSON.stringify(source);
 const url='data:application/json,'+encodeURIComponent(encoded);
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(encoded))).toString('hex');
 assert.deepEqual(await loadSphereReference(url,digest),source);
 await assert.rejects(loadSphereReference(url,'0'.repeat(64)),/SHA-256 mismatch/);
});

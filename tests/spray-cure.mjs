// kaminos-test: node
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deposit, cure, scoreSegment, sample, pointAt, recipe} from '../experiments/coating-peel/spray-cure.mjs';
const total=a=>a.reduce((s,v)=>s+v,0);
const rough=a=>a.reduce((s,v,i)=>s+(i%recipe.nx?(v-a[i-1])**2:0),0);
test('one retained wet pass produces two distinct dry finishes with the same solids volume',()=>{
  const wet=deposit(34), copy=wet.slice(), fast=cure(wet,'short'), slow=cure(wet,'long');
  assert.ok(total(wet)>0,'spray deposited wet paint');
  for(const surface of [fast,slow]){
    assert.ok(Math.abs(total(surface.film)-total(wet)*recipe.solidFraction)<1e-7*total(wet));
    assert.ok(surface.film.every(x=>x>=0));
  }
  assert.deepEqual(wet,copy);
  assert.deepEqual(deposit(34),wet);
  assert.ok(rough(slow.film)<rough(fast.film)*.8,'long mobile time levels local relief');
});
test('a fixed-depth cut intersects three actual strata across the feather, on just one instance',()=>{
  const wet=deposit(34), cut=cure(wet,'long'), control=cure(wet,'short');
  const row=Math.floor(recipe.nz/2), a=pointAt(0,row), b=pointAt(recipe.nx-1,row);
  scoreSegment(cut,a,b,30);
  const layers=new Set();
  for(let i=0;i<recipe.nx;i++){
    const p=pointAt(i,row), hit=sample(cut,p);
    const t=cut.film[row*recipe.nx+i];
    assert.equal(hit.material,t>30?'Enamel':t+recipe.primer>30?'Primer':'Steel');
    assert.ok(Math.abs(hit.cut-30)<.00001);
    layers.add(hit.material);
    assert.equal(sample(control,p).cut,0);
  }
  assert.deepEqual([...layers].sort(),['Enamel','Primer','Steel']);
  const first=cut.cut.slice();scoreSegment(cut,a,b,30);assert.deepEqual(cut.cut,first);
});
test('a prescribed tool depth reaches the centerline between grid vertices',()=>{
  const s=cure(deposit(34),'short'),a=[.183,1.372],b=[6.123,3.458];
  scoreSegment(s,a,b,30);
  for(let n=0;n<=100;n++){
    const p=a.map((v,k)=>v+(b[k]-v)*n/100);
    assert.ok(Math.abs(sample(s,p).cut-30)<1e-6,'resolved score depth on the material path');
  }
});

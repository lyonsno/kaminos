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

test('the cured primer carries through identical enamel deposition, leveling and scoring', async()=>{
  const {primerComparison}=await import('../experiments/coating-peel/spray-cure.mjs');
  const {smooth,ridge,wet}=primerComparison(34);
  assert.deepEqual(wet,deposit(34));
  assert.ok(Math.abs(total(smooth.primer)-total(ridge.primer))<1e-6);
  assert.equal(Math.max(...smooth.primer),Math.min(...smooth.primer));
  const peak=ridge.primer.indexOf(Math.max(...ridge.primer));
  assert.ok(ridge.primer[peak]>smooth.primer[peak]+25);
  assert.ok(Math.abs(total(smooth.film)-total(ridge.film))<1e-6);
  assert.ok(!ridge.cut.some(Boolean)&&!smooth.cut.some(Boolean));
  assert.ok(ridge.film.some((h,i)=>Math.abs(h-smooth.film[i])>.5),'wet enamel flows in response to buried relief');
  const p=pointAt(peak%recipe.nx,Math.floor(peak/recipe.nx));
  const depth=Math.max(smooth.film[peak]+smooth.primer[peak]+1,ridge.film[peak]+1);
  for(const coupon of [smooth,ridge])scoreSegment(coupon,p,p,depth);
  assert.equal(sample(smooth,p).material,'Steel');
  assert.equal(sample(ridge,p).material,'Primer');
});

test('capillary flow damps the same small ripple faster in a thicker wet film', async()=>{
  const {cureByThickness}=await import('../experiments/coating-peel/spray-cure.mjs');
  assert.equal(typeof cureByThickness,'function','the thickness-dependent cure must be available');
  const {nx,nz,solidFraction}=recipe;
  const ripple=Float64Array.from({length:nx*nz},(_,k)=>Math.cos(32*Math.PI*((k%nx)+.5)/nx));
  const amplitude=a=>2*total(a.map((h,k)=>h*ripple[k]))/(nx*nz);
  const fixed=100;
  for(const base of [50,fixed,150]){
    const wet=ripple.map(x=>base+.04*x),copy=wet.slice();
    const surface=cureByThickness(wet);
    const fraction=amplitude(surface.film)/(solidFraction*amplitude(wet));
    // Discrete no-flux Laplacian eigenvalue, squared by capillary flow.
    const wave=4*Math.sin(16*Math.PI/nx)**2;
    const expected=Math.exp(-recipe.step*recipe.long*(base/fixed)**3*wave**2);
    assert.ok(Math.abs(fraction-expected)<.005,`ripple at ${base} microns: ${fraction} vs ${expected}`);
    assert.ok(Math.abs(total(surface.film)-solidFraction*total(wet))<1e-7*total(wet));
    assert.deepEqual(wet,copy);
  }
  const spray=deposit(34),paint=cureByThickness(spray).film;
  assert.ok(paint.every(x=>Number.isFinite(x)&&x>=0));
  assert.ok(Math.abs(total(paint)-solidFraction*total(spray))<1e-7*total(spray));
  assert.ok(!cureByThickness(spray.map(()=>0)).film.some(Boolean));
});

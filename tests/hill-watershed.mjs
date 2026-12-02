// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeFormation} from '../experiments/hill-terrain/formation.mjs';
import {makeWatershed} from '../experiments/hill-terrain/watershed.mjs';

const bytes=readFileSync(new URL('../experiments/hill-terrain/cache/pastoral-hill-tors.hill',import.meta.url));
const formation=decodeFormation(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
const build=(jointSpacing,exposure)=>makeWatershed(formation,{jointSpacing,exposure});
test('the same undercut releases the same source mass in different joint-sized pieces',()=>{
 const before=build(.8,0), wide=build(.8,1),close=build(.25,1);
 assert.equal(before.account.freeSlabs,0);
 assert.ok(wide.account.freeSlabs>0 && close.account.freeSlabs>wide.account.freeSlabs);
 assert.ok(Math.abs(wide.account.releasedMass-close.account.releasedMass)<1e-6);
 assert.ok(wide.account.fineMass>0 && wide.account.valleyFineMass>0);
 assert.ok(Math.abs(wide.account.weakSourceMass-wide.account.weakRemainingMass-wide.account.fineMass)<1e-6);
 assert.ok(Math.abs(wide.account.fineMass-wide.account.localFineMass-wide.account.valleyFineMass-wide.account.outletMass)<1e-6);
 for(const body of wide.model.bodies.filter(b=>!b.anchored)){
  const original=before.model.bodies.find(b=>b.id===body.id);
  assert.deepEqual(original.position,body.position);assert.equal(original.mass,body.mass);
 }
 assert.deepEqual(wide.ground.heights,close.ground.heights);
});
test('shed fines occupy a receiving bank with width and add their measured local mass to live soil',()=>{
 const intact=build(.8,0),cut=build(.8,.7);
 const {n,dx,cover}=cut.ground, delta=cover.map((d,i)=>d-intact.ground.cover[i]);
 const localRow=Math.ceil((1.5-cut.ground.z0)/cut.ground.dz);
 const widths=[localRow,localRow+1,localRow+2].map(z=>delta.slice(z*n,(z+1)*n).filter(d=>d>.001).length*dx);
 assert.ok(widths.every(width=>width>=.5),'a bank deposit must extend across several ground samples');
 const mass=s=>{let sum=0;for(let i=3;i<s.model.particles.length;i+=36)sum+=s.model.particles[i];return sum;};
 assert.ok(Math.abs(mass(cut)-mass(intact)-cut.account.localFineMass)<.01);
});

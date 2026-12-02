// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCoatingField} from '../experiments/coating-field/source.mjs';
import {peelHistory} from '../experiments/coating-peel/source.mjs';

test('a smaller peak changes the retained peel front during release at the same applied load',()=>{
 const large=peelHistory(1.5),small=peelHistory(1.375,.8);
 assert.ok(Math.abs(large.moment-small.moment)<1e-10,'same current load');
 assert.ok(large.fronts[30]>small.fronts[30]);
 const flake=(cycle,peakLoad)=>createCoatingField({cycle,peakLoad,repeat:false}).mechanics.flakes;
 const smaller=flake(1.375,.8);
 assert.ok(flake(1.5,1).some((f,i)=>f.peelLength>smaller[i].peelLength));
 assert.throws(()=>peelHistory(1,1.1),/peak/i);
});

test('a held-out peak cannot leak into the fitted shadow and angular boundaries retain their sign',async()=>{
 const {fitHorizon,predictVisibility}=await import('../experiments/coating-peel/grain-horizon.mjs');
 const frames=[];
 for(const peak of [.8,1])for(const release of [0,1]){
   frames.push({peak,release,angle:[-20,0,20],visible:[false,release===1,true]});
 }
 const m=fitHorizon(frames);
 assert.equal(predictVisibility(m,.9,0,-20),false);
 assert.equal(predictVisibility(m,.9,1,20),true);
 assert.equal(predictVisibility(m,.9,.25,0),false);
 assert.equal(predictVisibility(m,.9,.75,0),true);
 assert.throws(()=>fitHorizon([...frames,{...frames[0],peak:.95}]),/missing|incomplete/i);
 assert.throws(()=>predictVisibility(m,1.1,0,0),/outside/i);
});

// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import * as particle from '../src/volume-optical-particles.mjs';
import {opticalPacketIncidentFreshness} from '../src/volume-particle-packet-incident.mjs';

test('same-device packet fields describe complete Fine-local overlap lookup and refuse a wrong epoch',()=>{
 const buffer=size=>({size,usage:128});
 const identity={epoch:2,step:9,frame:14,materialStamp:'burning-A'};
 const field={identity,centers:buffer(32),radiance:buffer(32),
  receiverCount:2,grid:{origin:[-1,-1,-1],dims:[2,2,2],pitch:1}};
 const bind=next=>particle.checkedOpticalPacketIncident(next,identity,{maxStorageBufferBindingSize:1024,maxBufferSize:1024,maxComputeWorkgroupsPerDimension:64},128);
 assert.equal(bind(null),null);
 assert.throws(()=>bind({...field,maxAgeSteps:2}),/max age/);
 const accepted=bind(field);
 assert.equal(accepted.centers,field.centers,'GPU buffers are borrowed, not copied');
 assert.deepEqual(accepted.identity,identity);
 assert.throws(()=>bind({...field,identity:{...identity,epoch:3}}),/epoch/);
 assert.throws(()=>bind({...field,identity:{...identity,materialStamp:'burning-B'}}),/stamp/);
 assert.throws(()=>bind({...field,identity:{...identity,step:10}}),/future/);
 assert.throws(()=>bind({...field,identity:{...identity,frame:15}}),/future/);
 assert.throws(()=>bind({...field,centers:buffer(16)}),/centers/);
 assert.throws(()=>bind({...field,radiance:{size:32,usage:0}}),/radiance/);
 assert.throws(()=>bind({...field,grid:{...field.grid,pitch:0}}),/grid/);
 assert.equal(opticalPacketIncidentFreshness(accepted,2,9,'burning-A').ageSteps,0);
 assert.equal(opticalPacketIncidentFreshness(accepted,2,10,'burning-A').effective,'packet-incident-only');
 assert.equal(opticalPacketIncidentFreshness(accepted,2,11,'burning-A').effective,'legacy-light');
 assert.equal(opticalPacketIncidentFreshness(accepted,3,9,'burning-A').effective,'legacy-light');
 assert.equal(opticalPacketIncidentFreshness(accepted,2,9,'burning-B').effective,'legacy-light');
 field.grid.origin[0]=3;assert.equal(accepted.grid.origin[0],-1);
});

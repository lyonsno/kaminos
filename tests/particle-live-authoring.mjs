// kaminos-test: node
import assert from 'node:assert/strict';
import {createSceneLightingCadence} from '../src/scene-lighting-cadence.mjs';
import {opticalParticleSettings} from '../src/volume-optical-particles.mjs';

const pacer=createSceneLightingCadence({gain:1,softness:0});
assert.equal(pacer.due(0),true,'unmanaged scenes keep existing per-frame preparation');
pacer.configure({enabled:true,intervalMs:200,gain:2});
pacer.configure({gain:3});
assert.equal(pacer.due(0),true);
assert.equal(pacer.begin(0).gain,3,'one solve consumes the latest edit');
pacer.configure({gain:4});
assert.equal(pacer.due(300),false,'unfinished solve blocks additional work even after the cadence');
pacer.complete();
assert.equal(pacer.due(100),false);
assert.equal(pacer.due(200),true);
assert.equal(pacer.begin(200).gain,4);
pacer.configure({enabled:false});
assert.equal(pacer.due(999),false,'off stops preparation, including pending edits');
pacer.configure({enabled:true,gain:5});
assert.equal(pacer.due(999),false,'off/on cannot pile onto an outstanding solve');
pacer.complete();
assert.equal(pacer.begin(999).gain,5);
assert.throws(()=>pacer.configure({intervalMs:-1}),/interval/);
assert.equal(pacer.read().intervalMs,200,'rejected patch changes nothing');
pacer.clear();
assert.equal(pacer.due(999),true);

const flat=opticalParticleSettings().coverage;
assert.deepEqual(flat.footprint,[[0,1],[1,1]]);
assert.deepEqual(flat.opacity,[[0,1],[1,1]]);
assert.equal(flat.basis,'lifetime');
assert.equal(Object.hasOwn(flat,'gridTransfer'),false,'old saves retain threshold transfer');
for(const enabled of [false,true]){
 const gridTransfer={enabled,points:[[0,1],[.25,.75],[1,0]]};
 const saved=opticalParticleSettings({coverage:{basis:'mixing',heatMax:2,gridTransfer}});
 assert.deepEqual(opticalParticleSettings(JSON.parse(JSON.stringify(saved))).coverage.gridTransfer,gridTransfer);
 gridTransfer.points[1][1]=0;
 assert.equal(saved.coverage.gridTransfer.points[1][1],.75);
}
for(const gridTransfer of [null,{}, {enabled:1,points:[[0,1],[1,0]]},{enabled:false,points:[[0,2],[1,0]]},{enabled:true,points:[[0,-1],[1,0]]},{enabled:true,points:[[0,1],[.9,0]]}]){
 assert.throws(()=>opticalParticleSettings({coverage:{gridTransfer}}),/transfer|coverage/i);
}
assert.equal(flat.smoke.radius,1,'opening a previous preset does not spread smoke');
assert.throws(()=>opticalParticleSettings({coverage:{footprint:[[0,1],[.5,2],[.5,0],[1,1]]}}),/ordered/);
assert.throws(()=>opticalParticleSettings({coverage:{opacity:[[0,1],[1,-1]]}}),/nonnegative/);
const footprint=[[0,1],[.25,0],[1,2]];
const authored=opticalParticleSettings({coverage:{basis:'mixing',footprint}});
footprint[1][1]=7;
assert.equal(authored.coverage.footprint[1][1],0,'caller edits cannot mutate a submitted curve');
assert.equal(authored.coverage.basis,'mixing');

const heatCurve={basis:'heat',heatMax:2,scale:[[0,1],[.35,1.5],[1,1]],thickness:[[0,2],[1,1]]};
const heatSettings=opticalParticleSettings({coverage:heatCurve});
assert.deepEqual(heatSettings.coverage, opticalParticleSettings(JSON.parse(JSON.stringify(heatSettings))).coverage);
assert.equal(heatSettings.coverage.scale[1][0],Math.fround(.35));
assert.equal(heatSettings.coverage.thickness[0][1],2);
assert.equal(heatSettings.coverage.heatMax,2);
for(const heatMax of [0,-1,Infinity,1e-60,'1'])assert.throws(()=>opticalParticleSettings({coverage:{...heatCurve,heatMax}}),/heat/i);
assert.throws(()=>opticalParticleSettings({coverage:{scale:[[0,1],[1,1e25]]}}),/area/);
assert.throws(()=>opticalParticleSettings({coverage:{thickness:[[0,0],[1,1]]}}),/thickness/i);

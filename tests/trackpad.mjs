// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as scope from '../src/trackpad-reports.mjs';

// Reproduce the touchpad and adjacent interfaces seen by ioreg on Mac16,5.
// The contact values below are invented to exercise the proposed Apple layout.
const collection = (usagePage, usage, reportId) => ({usagePage, usage, inputReports: [{reportId}]});
const pad = {productName:'Apple Internal Keyboard / Trackpad', vendorId:0, productId:0,
  collections:[collection(1,2,2), collection(13,5,63), collection(65280,12,68)]};
const keyboard = {...pad, collections:[collection(1,6,1)]};

function packet(prefix = 38) {
  const view = new DataView(new ArrayBuffer(8 + prefix + 60), 8);
  view.setUint8(prefix - 16, 2);
  for (let i=0; i<2; ++i) {
    const j = prefix + i*30;
    view.setUint8(j+1,4);
    for(const [offset,n] of [[4,i?500:-2000],[6,i?75:1111],[16,30],[18,324],[20,180],[26,i?0:310]]) {
      view.setInt16(j+offset,n,true);
    }
  }
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

test('admit only the touchpad interface, excluding its mouse and keyboard reports', () => {
  assert.deepEqual(scope.padReportIds(keyboard), []);
  assert.deepEqual(scope.padReportIds(pad), [63,68]);
  assert.deepEqual(scope.padReportIds({...pad, collections:[...pad.collections,...keyboard.collections]}), []);
  assert.deepEqual(scope.padReportIds({...pad, productName:'Other device',vendorId:111}), []);
});

test('two simultaneous candidate contacts preserve raw X/Y, size, orientation and independent values including zero', () => {
  for(const prefix of [38,45]) {
    const result=scope.decodePad(68,packet(prefix));
    assert.equal(result.header,prefix);
    assert.deepEqual(result.contacts.map(c=>[c.x,c.y,c.major,c.minor,c.angle,c.pressure]),
      [[-2000,1111,324,180,30,310],[500,75,324,180,30,0]]);
  }
});

test('unknown, ambiguous or partial packets do not produce touches and a lift clears old points',()=>{
  const data=packet();
  for(const [id,b] of [[2,data],[63,data],[68,data.subarray(0,-1)],[68,new Uint8Array(1751)]]) {
    assert.equal(scope.decodePad(id,b),null);
  }
  const padded = new Uint8Array(1751);
  padded.set(data);
  assert.equal(scope.decodePad(68,padded)?.contacts.length,2);
  data[22]=3;
  assert.equal(scope.decodePad(68,data),null);
  data[22]=2;
  data[39]=2;
  data[69]=6;
  assert.deepEqual(scope.decodePad(68,data,38).contacts,[]);
  assert.deepEqual(scope.decodePad(68,new Uint8Array(38),38).contacts,[]);
  assert.equal(scope.decodePad(68,new Uint8Array(38)),null);
});

test('local traces round-trip bytes and timing, reject non-pad data, never import derived pressure',()=>{
  const frame={ms:41.75,id:68,bytes:packet()};
  const trace=scope.exportTrace([frame],{productName:pad.productName,ids:[63,68]});
  trace.frames[0].pressure=999;
  const copy=scope.importTrace(JSON.parse(JSON.stringify(trace)));
  assert.deepEqual(copy,[frame]);
  for(const patch of [{id:1},{ms:-1},{data:'not hex'},{data:''}]) {
    assert.throws(()=>scope.importTrace({...trace,frames:[{...trace.frames[0],...patch}]}));
  }
  assert.throws(()=>scope.importTrace({...trace,frames:[]}));
});

test('opening honours chooser cancellation, delayed completion and sibling interfaces', async()=>{
  const events=[];
  const device={...pad,async open(){events.push('open')},async close(){events.push('close')}};
  const hid={requestDevice:async options=>{events.push(options.filters);return [keyboard,device]}};
  await assert.rejects(scope.openPad({requestDevice:async()=>[]},()=>true),/selected/i);
  const session=await scope.openPad(hid,()=>true);
  assert.equal(session.device,device);
  assert.deepEqual(events,[[{usagePage:13,usage:5}],'open']);
  const delayed={...device, async open(){events.push('pending')}};
  const interrupted=await scope.openPad({requestDevice:async()=>[delayed]},()=>events.at(-1)!=='pending');
  assert.equal(interrupted.opened,false);
  assert.equal(events.at(-1),'close');
});

test('chooser returns before tab focus, then a focused start opens that pad without another chooser',async()=>{
  const events=[];
  const device={...pad,async open(){events.push('open')}};
  const hid={requestDevice:async()=>{events.push('picker');return [keyboard,device]}};
  const pending=await scope.openPad(hid,()=>false);
  assert.equal(pending.device,device);
  assert.equal(pending.opened,false);
  assert.deepEqual(events,['picker']);
  const live=await scope.openPad(hid,()=>true,undefined,pending.device);
  assert.equal(live.opened,true);
  assert.equal(live.device,device);
  assert.deepEqual(live.ids,[63,68]);
  assert.deepEqual(events,['picker','open']);
});

test('a remembered device still needs to pass the trackpad filter',async()=>{
  let opened=false;
  const other={...keyboard,async open(){opened=true}};
  const hid={requestDevice:async()=>[{...pad,async open(){opened=true}}]};
  await assert.rejects(scope.openPad(hid,()=>true,undefined,other),/supported Apple touchpad/);
  assert.equal(opened,false);
});

test('contact proximity survives reordered records while new touches receive a fresh label',()=>{
  let counter=0;
  const next=()=>++counter;
  const a={palm:false,x:100,y:0,pressure:30}, b={...a,x:400,pressure:5};
  const first=scope.followContacts([],[a,b],next);
  const swapped=scope.followContacts(first,[{...b,pressure:50},{...a,x:108}],next);
  assert.deepEqual(swapped.map(p=>[p.id,p.x,p.pressure]),[[1,108,30],[2,400,50]]);
  assert.equal(scope.followContacts(swapped,[{...a,palm:true}],next)[0].id,3);
  assert.equal(scope.followContacts([],[a],next)[0].id,4);
});

test('prefer the contact stream when Chrome also offers a status-only pad', async()=>{
  const status={...pad, collections:[collection(13,5,63)], async open(){}};
  const preferred={...pad, async open(){}};
  const hid={requestDevice:async()=>[status,preferred]};
  assert.deepEqual((await scope.openPad(hid,()=>true)).ids,[63,68]);
});

test('switching from a status-only grant does not revoke it or start either capture',async()=>{
  const events=[];
  const status={...pad,collections:[collection(13,5,63)],async open(){events.push('raw')},async forget(){events.push('forget')}};
  const next={...pad,async open(){events.push('contact')}};
  const hid={requestDevice:async()=>[status,keyboard,next]};
  const restored=await scope.openPad(hid,()=>false,undefined,status);
  assert.deepEqual(restored.ids,[63]);
  const replacement=await scope.choosePad(hid);
  assert.equal(replacement,next);
  assert.deepEqual(events,[]);
  await scope.openPad(hid,()=>true,undefined,replacement);
  assert.deepEqual(events,['contact']);
});

test('crossing contacts can follow distinct firmware IDs and a long quiet gap breaks a trace',()=>{
  let counter=0;
  const next=()=>++counter;
  const data=packet();
  data[38]=1; data[68]=2;
  const {contacts}=scope.decodePad(68,data);
  assert.deepEqual(contacts.map(p=>p.tag),[1,2]);
  const start=scope.followContacts([],contacts,next);
  const crossed=scope.followContacts(start,[{...contacts[0],x:480},{...contacts[1],x:-1960}],next,12);
  assert.deepEqual(crossed.map(p=>p.x),[480,-1960]);
  const after=scope.followContacts(crossed,contacts,next,1000);
  assert.deepEqual(after.map(p=>p.id),[3,4]);
});

test('an unsupported pressure reading preserves both positions and the other finger’s pressure',()=>{
  const payload=packet();
  const view=new DataView(payload.buffer,payload.byteOffset,payload.length);
  view.setInt16(38+30+26,-1,true);
  const decoded=scope.decodePad(68,payload);
  assert.deepEqual(decoded?.contacts.map(p=>[p.x,p.y,p.pressure,p.rawPressure]),[
    [-2000,1111,310,310],[500,75,null,-1],
  ]);
});

test('a padded hover cannot lock out the subsequent active layout',()=>{
  const hover=new Uint8Array(1751);
  Object.assign(hover,{21:1,22:1,38:4,39:2,43:1,45:16,55:64});
  const active=new Uint8Array(1751);
  Object.assign(active,{22:1,38:4,39:4,43:1,45:16,56:1,57:1,58:80,64:60});
  const first=scope.decodePad(68,hover);
  assert.equal(first,null);
  const result=scope.decodePad(68,active,37);
  assert.equal(result?.header,38);
  assert.deepEqual(result?.contacts.map(p=>[p.x,p.y,p.pressure]),[[256,4096,60]]);
  const ambiguous=active.slice();
  Object.assign(ambiguous,{30:1,47:4,50:20,52:50,64:100,66:60});
  assert.equal(scope.decodePad(68,ambiguous,38),null);
  active[22]=17;
  assert.equal(scope.decodePad(68,active),null);
});

test('lifting then touching down restarts just that finger, and report streams never share a trace',()=>{
  let count=0;
  function step(before,id,state,x,pressure) {
    const data=packet();
    const view=new DataView(data.buffer,data.byteOffset);
    data[69]=state;
    view.setInt16(72,x,true);
    view.setInt16(94,pressure,true);
    return scope.followContacts(before,scope.decodePad(id,data).contacts,()=>++count,10);
  }
  const a=step([],68,4,-5000,60);
  const b=step(a,68,5,-5000,5);
  const c=step(b,68,3,6900,240);
  assert.deepEqual(b.map(p=>p.id),[1,2]);
  assert.deepEqual(c.map(p=>p.id),[1,3]);
  assert.deepEqual(step(c,117,4,6900,80).map(p=>p.id),[4,5]);
});

test('replay cannot invent an offered report or accept a missing declaration',()=>{
  const frame={ms:0,id:68,bytes:packet()};
  const trace=scope.exportTrace([frame],{productName:pad.productName,ids:[63]});
  assert.throws(()=>scope.importTrace(trace),/report/i);
  delete trace.device.ids;
  assert.throws(()=>scope.importTrace(trace),/report/i);
});

test('reject invalid product names before the caller can replace its active recording',()=>{
  const trace=scope.exportTrace([{ms:0,id:63,bytes:Uint8Array.of(2)}],
    {productName:{toString:null},ids:[63]});
  assert.throws(()=>scope.importTrace(trace),/product name/i);
});

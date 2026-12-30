import {padBounds, quietMs, padReportIds, choosePad, openPad, decodePad, followContacts, exportTrace, importTrace, toHex} from './trackpad-reports.mjs';

const $ = id => document.getElementById(id);
const hex = n => '0x'+n.toString(16).padStart(2,'0');
const palette = ['#73f2ce','#ffad82','#ba9eff','#80ceff','#ffd970','#ff92cf','#caf87b','#ffa4aa','#68e0f5','#edb87a'];
const color = id => palette[(id-1)%palette.length];
const onscreen = () => document.visibilityState==='visible' && document.hasFocus();
const statusOnly = ids => ids.length===1 && ids[0]===0x3f;
const fingerHint = $('empty').textContent;
const historyMs = 4000;
// Fixed visual response with room for large raw values. 64 is a display
// midpoint, not a calibrated force. Never renormalize one finger by another.
const strength = p => p/(p+64);
let mode='idle', current, selected, metadata, anchor, clock=0, index=0, animation;
let frames=[], recent=[], points=[], serial=0, last, valid, generation=0;
const counts = new Map(), headers = new Map();
const choices = new Set();

function state(label, kind, message) {
  if ($('state').textContent===label && $('message').textContent===message) return;
  $('state').textContent=label;
  $('state').dataset.mode=kind;
  $('message').textContent=message;
}
function buttons() {
  const busy=mode==='opening' || mode==='loading' || mode==='closing';
  $('connect').disabled=busy || !navigator.hid;
  $('connect').textContent=mode==='live' ? 'Stop capture' : selected ? 'Start capture' :
    choices.size ? 'Choose trackpad' : 'Connect trackpad';
  $('forget').hidden=busy || mode==='live' || !selected?.forget;
  $('choose').hidden=busy || mode==='live' || !selected;
  $('load').disabled=busy || mode==='live';
  $('save').disabled=!frames.length;
  $('replay').hidden=mode==='live' || busy || !frames.length;
  $('replay').textContent=mode==='playing' ? 'Pause replay' : mode==='paused' ? 'Resume replay' : 'Replay';
}

function reset() {
  recent=[]; points=[]; clock=serial=index=0;
  last=valid=undefined;
  counts.clear();
  headers.clear();
}

function consume({ms,id,bytes}) {
  const report=counts.get(id) || {n:0};
  report.n++;
  report.bytes=bytes;
  counts.set(id,report);
  index++;
  if (id===0x3f) return; // A separate status report can arrive between contact frames.
  const frame=decodePad(id,bytes,headers.get(id));
  if (frame) headers.set(id,frame.header);
  else headers.delete(id);
  valid=!!frame;
  points=frame ? followContacts(points,frame.contacts,()=>++serial,ms-last) : [];
  last=ms;
  recent.push({ms,points});
  while (recent[0].ms<ms-historyMs) recent.shift();
}

function context(id) {
  const el=$(id), w=el.clientWidth, h=el.clientHeight, d=devicePixelRatio;
  if (el.width!==Math.round(w*d) || el.height!==Math.round(h*d)) {
    el.width=Math.round(w*d);
    el.height=Math.round(h*d);
  }
  const c=el.getContext('2d');
  c.setTransform(d,0,0,d,0,0);
  c.clearRect(0,0,w,h);
  return {w,h,c};
}

function paint(visible) {
  const {w,h,c}=context('map');
  c.fillStyle='#2b393f';
  for (let y=0;y<24;y++) for (let x=0;x<39;x++)
    c.fillRect((x+.5)*w/39,(y+.5)*h/24,1.3,1.3);
  c.fillStyle='#657c83';
  for (let i=1;i<12;i++) {
    const length=i%3===0 ? 10 : 5;
    for (const edge of [0,1]) {
      c.fillRect(i*w/12,edge*h,1,edge ? -length : length);
      c.fillRect(edge*w,i*h/12,edge ? -length : length,1);
    }
  }
  const {left,right,top,bottom}=padBounds;
  c.textAlign='center';
  c.textBaseline='middle';
  c.font='bold 13px ui-monospace,monospace';
  for (const p of visible) {
    const x=(p.x-left)*w/(right-left), y=(top-p.y)*h/(top-bottom);
    const ink=color(p.id);
    if (p.pressure!==null) {
      const r=19+strength(p.pressure)*Math.min(54,w/14);
      c.strokeStyle=ink;
      c.lineWidth=1.5;
      c.fillStyle=ink+'24';
      c.shadowColor=ink+'99';
      c.shadowBlur=16;
      c.beginPath(); c.arc(x,y,r,0,2*Math.PI); c.fill(); c.stroke();
      c.shadowBlur=0;
    }
    c.fillStyle=ink;
    c.beginPath(); c.arc(x,y,14,0,2*Math.PI); c.fill();
    c.fillStyle='#07131b';
    c.fillText(String(p.id),x,y,27);
  }
  const {c:g,w:gw,h:gh}=context('graph');
  const margin=38;
  const level=p=>gh-7-(gh-14)*strength(p);
  g.font='11px ui-monospace,monospace';
  g.textAlign='right';
  g.textBaseline='middle';
  for (const value of [0,32,64,192,1024]) {
    const y=level(value);
    g.fillStyle='#a7b5c0';
    g.fillText(String(value),margin-8,y);
    g.fillStyle='#29343e';
    g.fillRect(margin,y,gw-margin,1);
  }
  for (let i=0;i<=4;i++) g.fillRect(margin+i*(gw-margin-1)/4,4,1,gh-8);
  g.save();
  g.beginPath();
  g.rect(margin,0,gw-margin,gh);
  g.clip();
  let prev=new Map();
  g.lineWidth=2;
  for (const sample of recent) {
    const x=gw-2+(sample.ms-clock)*(gw-margin-2)/historyMs;
    const next=new Map();
    for (const p of sample.points) {
      if (p.pressure===null) continue;
      const y=level(p.pressure);
      const before=prev.get(p.id);
      g.strokeStyle=g.fillStyle=color(p.id);
      if (before) {
        g.beginPath(); g.moveTo(before.x,before.y); g.lineTo(x,y); g.stroke();
      } else g.fillRect(x-2,y-2,4,4);
      next.set(p.id,{x,y});
    }
    prev=next;
  }
  g.restore();
}

function rows(visible) {
  const list=$('rows');
  while (list.childElementCount>visible.length) list.lastChild.remove();
  visible.forEach((p,i)=>{
    if (!list.children[i]) {
      const row=document.createElement('div');
      row.className='contact';
      for (const tag of ['b','span','span','span','small']) row.append(document.createElement(tag));
      list.append(row);
    }
    const [id,x,y,pressure,area]=list.children[i].children;
    id.style.color=pressure.style.color=color(p.id);
    id.textContent='#'+p.id;
    x.textContent=p.x; y.textContent=p.y; pressure.textContent=p.pressure ?? '—';
    area.textContent=(p.palm ? 'Palm · ' : '')+'Axes '+p.major+' × '+p.minor+' · angle '+p.angle+' raw · tag '+p.tag+
      (p.pressure===null ? ' · pressure unknown ('+p.rawPressure+')' : '');
  });
}
function showBytes() {
  if (!$('details').open) return;
  $('bytes').textContent=Array.from(counts,([id,r])=>hex(id)+'\n'+toHex(r.bytes).match(/.{1,32}/g)?.join('\n')).join('\n\n');
}
$('details').ontoggle=showBytes;

function draw() {
  const live=mode==='live', stale=valid && clock-last>quietMs;
  const visible=stale ? [] : points;
  const count=visible.length;
  const receiving=index>0 && clock-frames[index-1].ms<quietMs;
  const rawOnly=live || frames.length ? statusOnly(metadata.ids) : selected && statusOnly(padReportIds(selected));
  if (live) {
    if (rawOnly) state(receiving ? 'Raw reports' : 'Listening','warning',
      'Only 0x3f is available. This scope can save raw reports but can’t plot fingers from them. Stop capture to choose another entry.');
    else if (!index) state('Listening','','Device open. Waiting for touchpad reports. Move a finger across the pad.');
    else if (!receiving) state('Listening','','Input quiet. Move a finger to check for new reports.');
    else if (!valid || stale) state('Raw reports','warning','Bytes are arriving. No current contact layout recognized. Save the trace for decoding.');
    else if (visible.some(p=>p.pressure===null))
      state('Receiving','live','Positions detected. A dot without a ring means pressure is unknown.');
    else state('Receiving','live','Candidate contacts. Hold two fingers still and vary the force under just one.');
  }
  $('count').textContent=valid&&!stale ? count+(count===1 ? ' contact' : ' contacts') : '— contacts';
  $('rest').hidden=!!count;
  if (rawOnly) {
    $('prompt').textContent=!live && frames.length ? 'Recorded status reports' : 'Status reports only';
    $('hint').textContent=index ? 'Inspect the raw reports below' : live ? 'Waiting for the first report' : 'Choose another entry to look for contacts';
  } else if (!index && choices.size) {
    $('prompt').textContent='Multiple paired entries';
    $('hint').textContent='Choose a trackpad above';
  } else if (!index) {
    $('prompt').textContent=live ? 'Touch the pad' : selected ? 'Trackpad selected' : 'Waiting for a trackpad';
    $('hint').textContent=live ? 'Waiting for the first report' : selected ? 'Click Start capture above' : 'Connect above or open a saved trace';
  } else {
    $('prompt').textContent=stale ? 'Input quiet' : valid ? 'No active fingers' : 'Contact layout unresolved';
    $('hint').textContent=stale ? 'Last positions hidden' : valid ? 'No active contacts in this frame' : 'Inspect the raw reports below';
  }
  $('last').textContent=index ? (live ? 'Capture' : 'Frame')+' · '+(clock/1000).toFixed(2)+' s' : 'No samples';
  $('now').textContent=live || !index ? 'Now' : 'Frame';
  $('source').textContent=valid&&!stale ? 'Candidate layout' : index ? 'No current sample' : 'No data';
  $('empty').hidden=!!count;
  $('empty').textContent=rawOnly ? 'The scope can’t read positions or pressure from 0x3f.' : fingerHint;
  $('total').textContent=index.toLocaleString()+(live || !index ? ' received' : ' / '+frames.length.toLocaleString());
  $('device').textContent=live || frames.length ? (live ? '' : 'Recording · ')+metadata.productName+' · Offered '+metadata.ids.map(hex).join(' / ')
    : selected ? selected.productName+' · Capture off' : 'WebHID · No device selected';
  $('packets').textContent=Array.from(counts,([id,r])=>
    hex(id)+' · '+r.n.toLocaleString()+(r.n===1 ? ' report · ' : ' reports · ')+r.bytes.length+' B'+(headers.has(id) ? ' · offset '+headers.get(id) : ' · raw')).join('\n');
  $('details').hidden=!index;
  showBytes();
  rows(visible);
  paint(visible);
}

function tick() {
  if (mode!=='live' && mode!=='playing') return;
  clock=performance.now()-anchor;
  if (mode==='playing') {
    while (index<frames.length && frames[index].ms<=clock) consume(frames[index]);
    if (index===frames.length) {
      clock=frames.at(-1).ms;
      mode='stopped';
      state('Replay ended','replay','Showing the last recorded frame.');
      buttons();
    }
  }
  draw();
  if (mode==='live' || mode==='playing') animation=requestAnimationFrame(tick);
}
function replay() {
  cancelAnimationFrame(animation);
  if (mode==='playing') {
    mode='paused';
    state('Replay paused','replay','Showing a recorded frame.');
  } else {
    if (mode!=='paused') reset();
    mode='playing';
    state('Replaying','replay','Playing recorded reports from memory.');
    anchor=performance.now()-clock;
    tick();
  }
  buttons();
}
$('replay').onclick=replay;

function receive(event) {
  if (mode!=='live' || event.device!==current || !onscreen() || !metadata.ids.includes(event.reportId)) return;
  const data=event.data;
  if (!data.byteLength) return;
  const frame={ms:performance.now()-anchor,id:event.reportId,
    bytes:new Uint8Array(data.buffer,data.byteOffset,data.byteLength).slice()};
  frames.push(frame);
  consume(frame);
  if (frames.length===1) buttons();
}

async function stop(reason) {
  if (mode!=='live') return;
  cancelAnimationFrame(animation);
  mode='closing';
  current.removeEventListener('inputreport',receive);
  clock=frames.at(-1)?.ms ?? 0;
  draw();
  buttons();
  state('Stopping','',reason);
  try {
    if (current.opened) await current.close();
    state('Stopped','',reason+(frames.length ? ' Showing the last recorded frame.' : ' No input reports received.'));
  } catch (e) {
    state('Listener removed','warning','Could not close the device. '+e.message);
  } finally {
    current=undefined;
    mode='stopped';
    buttons();
  }
}

let opening;
function paired(prefix='') {
  if (!selected) {
    state('Paired','',prefix+'Chrome remembers multiple trackpad entries. Choose one to start capture.');
    return;
  }
  const rawOnly=statusOnly(padReportIds(selected));
  const message=rawOnly ? 'This entry offers only 0x3f to the scope. Choose another to look for finger data, or start a raw capture.' :
    'Trackpad selected. Click Start capture in this tab.';
  state('Paired',rawOnly ? 'warning' : '',prefix+message+(frames.length ? ' Save the previous recording first to keep it.' : ''));
}

$('choose').onclick=async()=>{
  if (mode==='playing') replay();
  mode='opening';
  buttons();
  state('Connecting','','Choose a trackpad in Chrome.');
  try {
    selected=await choosePad(navigator.hid);
    paired();
  } catch (e) {
    if (selected) paired(e.message+' Previous selection retained. ');
    else state('Disconnected','warning',e.message);
  } finally {
    mode='stopped';
    buttons();
    draw();
  }
};

$('connect').onclick=async()=>{
  if (mode==='live') return stop('Capture stopped.');
  if (mode==='playing') replay();
  const ticket=++generation;
  mode='opening';
  buttons();
  if (!selected) state('Connecting','','Choose Apple Internal Keyboard / Trackpad in Chrome.');
  try {
    const {device,ids,opened}=await openPad(navigator.hid,()=>generation===ticket && onscreen(),d=>{
      choices.clear();
      opening=selected=d;
      state('Opening','','Trackpad selected. Waiting for Chrome to open it.');
    },selected);
    if (!opened) {
      mode='stopped';
      if (selected) paired();
      else state('Disconnected','warning','The trackpad disconnected before capture started.');
      return;
    }
    reset();
    current=device;
    frames=[];
    metadata={productName:device.productName, vendorId:device.vendorId, productId:device.productId,
      ids, started:new Date().toISOString(), userAgent:navigator.userAgent, reference:padBounds};
    mode='live';
    anchor=performance.now();
    current.addEventListener('inputreport',receive);
    tick();
  } catch (e) {
    mode='stopped';
    if (!opening && (selected || choices.size)) paired(e.message+' ');
    else state(opening && selected ? 'Open failed' : 'Disconnected','warning',
      (opening ? e.name+' · ' : '')+e.message+(frames.length ? ' Previous recording retained.' : ''));
  } finally {
    opening=undefined;
    buttons();
    if (mode!=='live') draw();
  }
};
function loseFocus(event) {
  // The picker itself can blur the window. Leaving the page also cancels
  // a request that is still waiting for the chooser's result.
  if (opening || event.type!=='blur') generation++;
  stop('Capture stopped when the page lost focus.');
}
window.addEventListener('blur',loseFocus);
window.addEventListener('pagehide',loseFocus);
document.addEventListener('visibilitychange',e=>{if (document.hidden) loseFocus(e)});
navigator.hid?.addEventListener('disconnect',e=>{
  if (choices.delete(e.device)) {
    if (choices.size===1) {
      [selected]=choices;
      choices.clear();
    }
    if (mode==='idle' || mode==='stopped') paired();
    buttons();
    draw();
    return;
  }
  if (e.device!==selected) return;
  selected=undefined;
  if (e.device===opening) generation++;
  if (e.device===current) stop('Trackpad disconnected.');
  else if (mode==='idle' || mode==='stopped') state('Disconnected','warning','Trackpad disconnected.');
  buttons();
  draw();
});

$('forget').onclick=async()=>{
  if (mode==='playing') replay();
  mode='closing';
  buttons();
  try {
    await selected.forget();
    selected=undefined;
    state('Permission removed','','Chrome will ask again next time.'+(frames.length ? ' Recorded trace retained.' : ''));
  } catch (e) {
    state('Could not forget','warning',e.message);
  } finally {
    mode='stopped';
    buttons();
    draw();
  }
};
$('save').onclick=()=>{
  const blob=new Blob([JSON.stringify(exportTrace(frames,metadata))],{type:'application/json'});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(blob);
  link.download='trackpad-'+new Date().toISOString().replaceAll(':','-')+'.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
$('load').onclick=()=>$('file').click();
$('file').onchange=async()=>{
  const file=$('file').files[0];
  if (!file || $('load').disabled) return;
  $('file').value='';
  if (mode==='playing') replay();
  mode='loading';
  buttons();
  try {
    const trace=JSON.parse(await file.text());
    const imported=importTrace(trace);
    metadata=trace.device;
    frames=imported;
    replay();
  } catch (e) {
    mode='stopped';
    state('Could not open trace','warning',e.message+(frames.length ? ' Previous recording retained.' : ''));
    buttons();
  }
};

async function restorePairing() {
  if (!navigator.hid?.getDevices) return;
  // Discover permission only. Never start a recording on load or focus.
  let devices;
  try { devices=await navigator.hid.getDevices(); }
  catch { return; } // The explicit chooser remains available.
  if (mode!=='idle') return;
  const pads=devices.filter(d=>padReportIds(d).length);
  if (!pads.length) return;
  if (pads.length===1) selected=pads[0];
  else for (const pad of pads) choices.add(pad);
  paired();
  buttons();
  draw();
}
if (!navigator.hid) state('WebHID unavailable','warning','Use Chrome on this Mac over localhost to connect. You can still open a saved trace.');
else {
  state('Disconnected','','Connect and choose Apple Internal Keyboard / Trackpad. Then touch the pad with two fingers.');
  restorePairing();
}
window.addEventListener('resize',draw);
buttons();
draw();

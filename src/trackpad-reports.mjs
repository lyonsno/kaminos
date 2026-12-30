// Device metadata from the built-in Mac16,5 pad, in sensor units. Positive Y is up.
// ioreg -a -r -c AppleMultitouchDevice -d 1, Sensor Surface Descriptor <IIhhhh.
export const padBounds = {left:-7456, right:7976, bottom:-163, top:9283};
const touchpad = {usagePage:13, usage:5};
export const quietMs=750; // Only controls visual continuity. All reports remain in the trace.
const traceType = 'kaminos.trackpad.v1';
const allowedIds = [0x3f, 0x44, 0x75];

// Chromium can return multiple interfaces of the same physical device.
// Admit the trackpad and its multitouch collection only on the same interface.
export function padReportIds({vendorId,productName,collections}) {
  const isPad = c => c.usagePage === touchpad.usagePage && c.usage === touchpad.usage;
  if (![0,0x05ac].includes(vendorId) || !/apple.*trackpad/i.test(productName) ||
      !collections.some(isPad) || collections.some(c => c.usagePage === 7 ||
        (c.usagePage === 1 && (c.usage === 6 || c.usage === 7)))) return [];
  const ids = new Set(), other = new Set();
  for (const c of collections) {
    const accept = isPad(c) || (c.usagePage === 0xff00 && c.usage === 12);
    for (const {reportId} of c.inputReports) (accept ? ids : other).add(reportId);
  }
  return allowedIds.filter(id => ids.has(id) && !other.has(id));
}

export async function choosePad(hid) {
  const selected = await hid.requestDevice({filters:[touchpad]});
  if (!selected.length) throw new Error('No new trackpad selected.');
  const device = selected.find(d => padReportIds(d).some(id=>id!==0x3f)) ??
    selected.find(d => padReportIds(d).length);
  if (!device) throw new Error('Chrome exposed no supported Apple touchpad reports.');
  return device;
}

export async function openPad(hid, focused, onSelected = () => {}, paired) {
  const device = paired ?? await choosePad(hid);
  const ids = padReportIds(device);
  if (!ids.length) throw new Error('Chrome exposed no supported Apple touchpad reports.');
  // Chrome can resolve the chooser while it still owns focus. Keep the
  // grant so a focused button press can start without reopening the chooser.
  onSelected(device, ids);
  if (!focused()) return {device, ids, opened:false};
  await device.open();
  if (!focused()) {
    await device.close();
    return {device, ids, opened:false};
  }
  return {device, ids, opened:true};
}

// Candidate framing only. AsahiLinux/linux, drivers/hid/hid-magicmouse.c,
// tp_header, tp_finger and magicmouse_raw_event_mtp. 38 bytes before contacts,
// or an 8-byte mouse prefix as on SPI. WebHID separates out the report ID.
// Depending on transport the ID may belong to that prefix or an outer wrapper.
function readFrame(bytes, header) {
  const size = bytes.byteLength;
  if (size < header || ((size-header)%30 !== 0 && size !== 1751)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const n = bytes[header-16];
  // MAX_CONTACTS in Asahi's driver. Keep unrecognized packets for replay.
  if (n>16 || header + 30*n > size) return null;
  const contacts = [];
  for (let i=0; i<n; i++) {
    const start = header + 30*i;
    const value = offset => view.getInt16(start+offset,true);
    const state = bytes[start+1], major = value(18);
    if (state>7 || major<0) return null;
    if (!major || state<3 || state>5) continue;
    const x=value(4), y=value(6), minor=value(20), rawPressure=value(26);
    if (x<padBounds.left || x>padBounds.right || y<padBounds.bottom || y>padBounds.top ||
        minor<0) return null;
    // Force can be unsupported even when the same record locates a finger.
    const pressure=rawPressure<0 ? null : rawPressure;
    contacts.push({tag:bytes[start],state,x,y,major,minor,pressure,rawPressure,angle:value(16),palm:bytes[start+2]===7});
  }
  return {header,contacts,slots:n};
}

export function decodePad(id, bytes, knownHeader) {
  if (id!==0x44 && id!==0x75) return null;
  // Padded packets can fit several offsets. Recheck on every report, including
  // hover records. Only use history for a lift after an unambiguous contact.
  const candidates = [38,37,45,46].map(h=>readFrame(bytes,h)).filter(Boolean);
  const occupied = candidates.filter(f=>f.slots>0);
  if (occupied.length>1) return null;
  const frame = occupied[0] ?? candidates.find(f=>f.header===knownHeader);
  if (!frame || (!frame.contacts.length && frame.header!==knownHeader)) return null;
  for (const point of frame.contacts) {
    point.reportId=id;
    point.header=frame.header;
  }
  return frame;
}

// Prefer a unique contact separator. If the firmware repeats tags, fall back
// to position. Do not join two pressure traces over a quiet gap.
export function followContacts(previous, points, nextId, elapsed=0) {
  if (elapsed>quietMs) previous=[];
  const hasTags = list => list.every(p=>p.tag!==undefined) && new Set(list.map(p=>p.tag)).size===list.length;
  const useTags=hasTags(previous) && hasTags(points);
  const pairs = [];
  for (const p of previous) for (const q of points) {
    // State 5 ends a press, state 3 starts a new one. Neither contact tags
    // nor proximity establish continuity across a report source change.
    if (p.state===5 || q.state===3 || p.reportId!==q.reportId || p.header!==q.header) continue;
    if (p.palm===q.palm && (!useTags || p.tag===q.tag)) pairs.push({p,q,d:Math.hypot(p.x-q.x,p.y-q.y)});
  }
  const used=new Set(), matches=new Map();
  for (const {p,q} of pairs.sort((a,b)=>a.d-b.d)) {
    if (!used.has(p) && !matches.has(q)) {
      used.add(p);
      matches.set(q,p.id);
    }
  }
  return points.map(q=>({...q,id:matches.get(q) ?? nextId()})).sort((a,b)=>a.id-b.id);
}

const hex = Array.from({length:256},(_,i)=>i.toString(16).padStart(2,'0'));
export const toHex = bytes => Array.from(bytes,b=>hex[b]).join('');
export function exportTrace(frames, device) {
  return {type:traceType, device, frames:frames.map(({ms,id,bytes})=>({ms,id,data:toHex(bytes)}))};
}

export function importTrace(trace) {
  if (trace?.type!==traceType || !Array.isArray(trace.frames) || !trace.frames.length)
    throw new Error('Choose a trackpad trace with recorded input.');
  const ids=trace.device?.ids;
  if (!Array.isArray(ids) || !ids.length || ids.some(id=>!allowedIds.includes(id)))
    throw new Error('Missing or invalid device report IDs.');
  if (typeof trace.device.productName!=='string' || !trace.device.productName.trim())
    throw new Error('Missing or invalid device product name.');
  let previous=0;
  return trace.frames.map(({ms,id,data})=>{
    if (!Number.isFinite(ms) || ms<previous || !ids.includes(id) ||
        typeof data!=='string' || !data.length || data.length%2 || /[^a-f0-9]/i.test(data))
      throw new Error('Invalid timing, packet or undeclared report ID.');
    previous=ms;
    const bytes = new Uint8Array(data.length/2);
    for (let i=0; i<bytes.length; i++) bytes[i]=Number.parseInt(data.slice(2*i,2*i+2),16);
    return {ms,id,bytes};
  });
}

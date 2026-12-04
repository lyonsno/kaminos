import {acceptLibraryCamera, makeLibraryView} from './material-library-view.mjs';

const byId = id => document.getElementById(id);
const picker = byId('picker'), entriesList = byId('entries'), source = byId('source');
const native = byId('native'), slot = byId('viewport-slot'), empty = byId('empty'), status = byId('status');
const storageKey = 'kaminos.material-experiments.resume.v1';
const saved = readSaved();
let entries = [], active, opening = 0;

function readSaved() {
  try {
    return new Map(Object.entries(JSON.parse(localStorage.getItem(storageKey) ?? '{}')));
  } catch {
    return new Map();
  }
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(saved)));
  } catch {
    // An ephemeral browser still keeps this tab's session.
  }
}

function tell(message) {
  status.textContent = message;
  status.hidden = !message;
}

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.error ?? `Library HTTP ${response.status}`);
  return data;
}

function button(label, run) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = label;
  control.addEventListener('click', run);
  return control;
}

function refreshRows() {
  const rows = entries.map(entry => {
    const row = document.createElement('li');
    row.setAttribute('aria-current', String(active?.id === entry.id));
    const name = document.createElement('span');
    name.textContent = entry.title;
    row.append(name);
    const prior = saved.get(entry.id);
    if (typeof prior?.key === 'string') row.append(button('Resume', () => open(entry, prior.key)));
    row.append(button('Current', () => open(entry)));
    if (entry.snapshots.length > 1) {
      const history = document.createElement('details');
      history.className = 'snapshot-history';
      const label = document.createElement('summary');
      label.textContent = 'Earlier snapshots';
      const earlier = entry.snapshots.slice(0, -1).reverse();
      history.append(label, ...earlier.map((snapshot, index) => {
        const revision = snapshot.revision.slice(0, 9);
        const repeated = earlier.some((item, other) => other !== index && item.revision === snapshot.revision);
        return button(repeated ? revision + ' · ' + (earlier.length - index) : revision,
                      () => open(entry, snapshot.key));
      }));
      row.append(history);
    }
    return row;
  });
  entriesList.replaceChildren(...rows);
}

async function open(entry, key) {
  const requestId = ++opening;
  const query = new URLSearchParams({id:entry.id});
  if (typeof key === 'string') query.set('key', key);
  tell(`Opening ${entry.title}…`);
  try {
    const resolved = await request(`/api/material-experiments/open?${query}`, {method:'POST'});
    if (requestId !== opening) return;
    const visited = saved.get(entry.id);
    const resume = visited?.key === resolved.key ? visited : {key:resolved.key};
    const frame = document.createElement('iframe');
    frame.title = `${entry.title} Workbench`;
    frame.src = makeLibraryView(resolved.url, location.origin, resume.view, resume.inputs);
    active = {...resolved, title:entry.title, frame};
    frame.addEventListener('load', () => {
      if (active?.frame === frame) tell('');
    }, {once:true});
    slot.replaceChildren(frame);
    empty.hidden = true;
    source.hidden = false;
    source.textContent = entry.title + ' · ' + resolved.revision.slice(0, 9) + ' · saved view';
    native.href = makeLibraryView(resolved.url, location.origin, resume.view, resume.inputs);
    native.hidden = false;
    saved.set(entry.id, resume);
    persist();
    const address = new URL(location.href);
    address.searchParams.set('entry', entry.id);
    address.searchParams.set('snapshot', resolved.key);
    history.replaceState(null, '', address);
    picker.open = false;
    refreshRows();
  } catch (error) {
    if (requestId === opening) tell(error.message);
  }
}

window.addEventListener('message', event => {
  if (!active || !acceptLibraryCamera(event, active)) return;
  const {id,key,url} = active;
  source.textContent = active.title + ' · ' + active.revision.slice(0, 9) + ' · view and setup kept';
  const {view,inputs} = event.data;
  saved.set(id, {key, view, inputs});
  native.href = makeLibraryView(url, location.origin, view, inputs);
  persist();
});
document.addEventListener('pointerdown', event => {
  if (picker.open && !picker.contains(event.target)) picker.open = false;
});
picker.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  picker.open = false;
  picker.querySelector('summary').focus();
});

try {
  ({entries} = await request('/api/material-experiments'));
  refreshRows();
  const query = new URL(location.href).searchParams;
  const initial = entries.find(entry => entry.id === query.get('entry'));
  if (initial) await open(initial, query.get('snapshot') ?? undefined);
  else if (entries.length) picker.open = true;
  else empty.textContent = 'No material experiments registered.';
} catch (error) {
  tell(error.message);
}

import {acceptLibraryCamera, isLibraryCamera, makeLibraryView} from './material-library-view.mjs';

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
    if (saved.has(entry.id)) row.append(button('Resume', () => open(entry, saved.get(entry.id)?.key)));
    row.append(button('Current', () => open(entry)));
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
    const resume = key === resolved.key ? saved.get(entry.id) : undefined;
    const view = resume?.view;
    const frame = document.createElement('iframe');
    frame.title = `${entry.title} Workbench`;
    frame.src = makeLibraryView(resolved.url, location.origin, view);
    active = {...resolved, title:entry.title, frame};
    frame.addEventListener('load', () => {
      if (active?.frame === frame) tell('');
    }, {once:true});
    slot.replaceChildren(frame);
    empty.hidden = true;
    source.hidden = false;
    source.textContent = entry.title + ' · ' + resolved.revision.slice(0, 9) + ' · saved view';
    native.href = makeLibraryView(resolved.url, location.origin, view);
    native.hidden = false;
    saved.set(entry.id, {key:resolved.key, ...(isLibraryCamera(view) ? {view} : {})});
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
  source.textContent = active.title + ' · ' + active.revision.slice(0, 9) + ' · camera kept';
  saved.set(id, {key, view:event.data.view});
  native.href = makeLibraryView(url, location.origin, event.data.view);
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

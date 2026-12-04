const MESSAGE = 'kaminos.material-library.view.v1';

function isLoopbackOrigin(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.origin === value && url.protocol === 'http:' && url.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function isLibraryCamera(view) {
  const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  return !!view && vector(view.position) && vector(view.target) && vector(view.up)
    && Number.isFinite(view.near) && view.near > 0
    && Number.isFinite(view.far) && view.far > view.near
    && Number.isFinite(view.fov) && view.fov > 0 && view.fov < 180;
}

export function makeLibraryView(runtime, origin, view) {
  const url = new URL(runtime);
  if (isLoopbackOrigin(origin)) url.searchParams.set('library_origin', origin);
  if (isLibraryCamera(view)) url.searchParams.set('library_view', JSON.stringify(view));
  return url.href;
}

export function readLibraryView(address) {
  const params = new URL(address).searchParams;
  const origin = params.get('library_origin');
  if (!isLoopbackOrigin(origin)) return null;
  let view;
  try {
    view = JSON.parse(params.get('library_view'));
  } catch {
    view = null;
  }
  return {origin, view:isLibraryCamera(view) ? view : null};
}

export function acceptLibraryCamera(event, active) {
  return event.source === active.frame.contentWindow && event.origin === new URL(active.url).origin
    && event.data?.type === MESSAGE && event.data.experiment === active.experiment
    && isLibraryCamera(event.data.view);
}

export function connectMaterialLibrary({readExperiment, readView, writeView, onChange}) {
  const frame = readLibraryView(location.href);
  if (!frame) return;
  if (frame.view) writeView(frame.view);
  if (window.parent === window) return;
  const send = () => window.parent.postMessage({type:MESSAGE, experiment:readExperiment(), view:readView()}, frame.origin);
  let timer;
  onChange(() => {
    clearTimeout(timer);
    timer = setTimeout(send, 150);
  });
  send();
}

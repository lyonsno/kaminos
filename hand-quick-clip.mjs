const DURATION_MS = 8000;
const OUTPUT_FPS = 24;

function visibleRect(node, viewport) {
  if (!node || node.hidden) return null;
  const r = node.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.right > viewport.left &&
    r.left < viewport.right && r.bottom > viewport.top && r.top < viewport.bottom ? r : null;
}

// These two cues are DOM overlays. Composite their current on-screen positions
// into the rendered viewport so the clip shows the same aim and grip state.
export function drawHandClipCues({document, canvas, viewport}) {
  const area = viewport.getBoundingClientRect();
  const aimRect = visibleRect(document.querySelector('[data-hand-proposal-aim]'), area);
  const label = document.querySelector('[data-hand-proposal]');
  const labelRect = visibleRect(label, area);
  if (!aimRect && !labelRect) return null;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(canvas.width / area.width, canvas.height / area.height);
  const cues = {};
  if (aimRect) {
    const x = aimRect.left - area.left + aimRect.width / 2;
    const y = aimRect.top - area.top + aimRect.height / 2;
    ctx.beginPath();
    ctx.arc(x, y, aimRect.width / 2 - 1, 0, 2 * Math.PI);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffdb9f';
    ctx.stroke();
    cues.aim = {x: x / area.width, y: y / area.height};
  }
  if (labelRect) {
    const x = labelRect.left - area.left, y = labelRect.top - area.top;
    ctx.fillStyle = '#251c13e8';
    ctx.fillRect(x, y, labelRect.width, labelRect.height);
    ctx.font = '12px system-ui';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffe9cc';
    ctx.fillText(label.textContent, x + 7, y + labelRect.height / 2);
    cues.label = label.textContent;
  }
  ctx.restore();
  return cues;
}

export function handClipFrame(hands, experiment, cues) {
  const state = hands.read();
  return {experiment, cues, hand: {
    enabled: state.enabled, phase: state.phase, error: state.error,
    model: state.model, effectiveModel: state.effectiveModel, auto: state.auto,
    route: state.identity?.routeId ?? null,
    captureId: state.last?.captureId ?? null,
    frameId: state.last?.frameId ?? null,
    sampleAgeMs: state.lastAgeMs,
    detected: state.last?.hands.map(hand => hand.handedness) ?? [],
    visualization: hands.visualization(),
  }};
}

function encodeVideo(win, blob) {
  return new Promise((resolve, reject) => {
    const reader = new win.FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

export function mountHandClip({document, root, getRecorder, getViewport}) {
  const win = document.defaultView;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hand-input-clip';
  root.insertBefore(button, root.querySelector('.hand-input-load'));
  const details = document.createElement('p');
  details.className = 'hand-input-clip-details';
  details.hidden = true;
  const resultStatus = document.createElement('span');
  resultStatus.setAttribute('role', 'status');
  const download = document.createElement('a');
  download.textContent = 'Download clip';
  download.hidden = true;
  details.append(resultStatus, download);
  root.querySelector('.hand-input-popover').append(details);

  let active = null, downloadUrl = null, disposed = false;
  function show(phase, text, label) {
    if (disposed) return;
    button.dataset.phase = phase;
    button.disabled = ['starting', 'saving'].includes(phase);
    button.textContent = text;
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  show('idle', '8s', 'Record an 8-second hand clip');
  button.onclick = async () => {
    if (active) {
      active.recorder.stop();
      return;
    }
    const recorder = getRecorder(), viewport = getViewport();
    const request = {recorder, abort: new AbortController()};
    active = request;
    const clipId = win.crypto.randomUUID();
    const filename = 'hand-clip-' + clipId + '.mp4';
    const startedAt = new Date().toISOString();
    delete button.dataset.clipId;
    details.hidden = true;
    download.hidden = true;
    if (downloadUrl) win.URL.revokeObjectURL(downloadUrl);
    downloadUrl = null;
    show('starting', 'Wait', 'Preparing hand clip');
    try {
      if (!recorder || !viewport) throw Error('The viewport recorder is unavailable');
      const even = value => Math.max(2, 2 * Math.round(value / 2));
      const clip = await recorder.start({width:even(viewport.clientWidth), height:even(viewport.clientHeight),
        frames:OUTPUT_FPS * DURATION_MS / 1000, fps:OUTPUT_FPS, format:'mp4', filename}, {
        liveViewport:true, durationMs:DURATION_MS, signal:request.abort.signal,
        onProgress:value => {
          if (value.status === 'recording') {
            const remaining = Math.ceil(Math.max(0, DURATION_MS - (value.sourceElapsedMs ?? 0)) / 1000);
            show('recording', remaining+'s', 'Stop and save hand clip');
          } else show('saving', 'Save', 'Saving hand clip');
        },
      });
      if (disposed) return;
      downloadUrl = win.URL.createObjectURL(clip.blob);
      download.href = downloadUrl;
      download.download = filename;
      download.hidden = false;
      details.hidden = false;
      const response = await win.fetch('/api/hand-input/clip', {
        method:'POST', headers:{'Content-Type':'application/json'}, signal:request.abort.signal,
        body:JSON.stringify({clipId, startedAt, frameCount:clip.frameCount, durationSeconds:clip.durationSeconds,
          pixels:clip.pixels, frames:clip.receipts, video:await encodeVideo(win,clip.blob)}),
      });
      const saved = await response.json();
      if (!response.ok || saved.clipId !== clipId || !saved.videoPath || !saved.reportPath) {
        throw Error(saved.error || 'No matching local clip was saved');
      }
      if (disposed) return;
      button.dataset.clipId = clipId;
      resultStatus.textContent = 'Saved locally. ';
      resultStatus.title = saved.videoPath;
      show('saved', 'Saved', 'Hand clip saved. Record another clip');
    } catch (error) {
      if (disposed) return;
      details.hidden = false;
      resultStatus.textContent = error.message + (download.hidden ? '' : ' ');
      show('error', 'Error', 'Hand clip: '+error.message);
    } finally {
      active = null;
    }
  };
  return () => {
    if (disposed) return;
    disposed = true;
    active?.abort.abort();
    if (downloadUrl) win.URL.revokeObjectURL(downloadUrl);
    button.remove();
    details.remove();
  };
}

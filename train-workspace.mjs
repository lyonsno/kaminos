const byId = id => document.getElementById(id);
let selected;
let timer;
let posting = false;

function facts(values) {
  return Object.entries(values).flatMap(([key, value]) => {
    const term = document.createElement('dt');
    term.textContent = key;
    const description = document.createElement('dd');
    description.textContent = value;
    return [term, description];
  });
}

async function refresh(resume = false) {
  clearTimeout(timer);
  try {
    const response = await fetch('./api/train/checkpoint', resume ? {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({digest: selected}),
    } : {cache: 'no-store'});
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || response.statusText);
    const {checkpoint, run, resumeIssue} = payload;
    byId('details').hidden = !checkpoint;
    if (!checkpoint) {
      selected = null;
      byId('job').textContent = '';
      byId('registration').textContent = 'No training report registered. Set KAMINOS_TRAIN_PROFILE on the local server to resume a saved run.';
      return;
    }
    const shown = run?.checkpoint ?? checkpoint;
    selected = checkpoint.digest;
    byId('registration').textContent = resumeIssue ? 'Checkpoint requires attention' : shown.status === 'completed' ? 'Training complete' : 'Saved at an optimizer boundary';
    byId('facts').replaceChildren(...facts({
      Projection: shown.projection, Runtime: [shown.backend, shown.vendor].join(' · '),
      Optimizer: shown.optimizer, Examples: shown.examples, 'Saved updates': [shown.update, shown.total].join(' / '),
      'Epoch · cursor': [shown.epoch, shown.cursor].join(' · '), 'Saved loss': shown.loss ?? 'Unavailable',
      Revision: shown.commit.slice(0, 12),
    }));
    byId('location').textContent = shown.file;
    byId('progress').max = shown.total;
    byId('progress').value = run?.progress?.update ?? shown.update;
    byId('resume').disabled = checkpoint.status !== 'checkpointed' || Boolean(run || resumeIssue);
    byId('job').textContent = run ? [
      'Greenroom', run.jobId, run.status, run.progress && ('update ' + run.progress.update), run.error,
    ].filter(Boolean).join(' · ') : resumeIssue ?? '';
    if (run && !['completed','failed','cancelled','unverified'].includes(run.status)) timer = setTimeout(refresh, 2500);
  } catch (error) {
    byId('resume').disabled = true;
    byId('registration').textContent = 'Could not read the current training state.';
    byId('job').textContent = error.message;
  }
}
byId('resume').addEventListener('click', async () => {
  if (posting) return;
  posting = true;
  byId('resume').disabled = true;
  await refresh(true);
  posting = false;
});
byId('file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const envelope = JSON.parse(await file.text());
    if (envelope.schema !== 'kaminos.training-checkpoint.v1' ||
        envelope.state?.schema !== 'kaminos.q4-training-state.v1' ||
        !Number.isInteger(envelope.state.update)) throw new Error('Unrecognized checkpoint format');
    byId('preview').textContent = [file.name, 'update ' + envelope.state.update,
      'loss ' + (envelope.state.lastLoss ?? 'unavailable'), 'local file preview'].join(' · ');
  } catch (error) {
    byId('preview').textContent = error.message;
  }
});
refresh();

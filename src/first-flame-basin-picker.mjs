export const REACTANT_PREVIEW_ID = '@reactant-preview';

// Collapse retired-combustion entries out of the placement dropdown so both
// editors offer placeable saved basins first plus one explicit Reactant preview.
export function installFirstFlameChoices({ document, entries, select, add, status, unit = false, allowPreview = true }) {
  const savedChoices = [];
  const unavailableChoices = [];
  let retiredCount = 0;

  for (const { presetId, label, sceneFlame } of entries) {
    const { mode = 'saved', reason = '' } = sceneFlame ?? {};
    if (mode === 'preview') {
      retiredCount += 1;
      continue;
    }
    const blocked = mode === 'unavailable';
    const option = document.createElement('option');
    option.value = presetId;
    option.textContent = (label || presetId) + (blocked ? ' · Unavailable' : '');
    (blocked ? unavailableChoices : savedChoices).push({ option, preview: false, blocked, reason });
  }

  const choices = [...savedChoices];
  if (allowPreview) {
    const option = document.createElement('option');
    option.value = REACTANT_PREVIEW_ID;
    option.textContent = 'Reactant preview · Built-in';
    choices.push({
      option,
      preview: true,
      blocked: false,
      reason: 'Built-in cheap Reactant preview (no saved basin selected).',
    });
  }
  choices.push(...unavailableChoices);

  for (const { option } of choices) select.append(option);

  const retiredSummary = retiredCount > 0
    ? `${retiredCount} retired-combustion basin${retiredCount === 1 ? '' : 's'} hidden${allowPreview ? ' (use Reactant preview).' : '.'}`
    : '';

  const selected = () => choices.find(choice => choice.option.value === select.value);
  function update() {
    if (select.disabled) return;
    const choice = selected();
    add.disabled = !choice || choice.blocked;
    add.textContent = choice?.preview ? 'Add Reactant preview' : 'Add Flame';
    if (!choices.length) {
      status.textContent = retiredSummary ? `${retiredSummary} Save a current fire basin before adding a flame.` : 'Save a fire basin before adding a flame.';
    } else if (choice?.blocked) {
      status.textContent = `${choice.reason} Choose another basin${allowPreview ? ' or Reactant preview' : ''}.`;
    } else if (choice?.preview) {
      status.textContent = retiredCount > 0
        ? `${choice.reason} Replaces ${retiredCount} retired-combustion basin${retiredCount === 1 ? '' : 's'}.`
        : choice.reason;
    } else if (!choice) {
      status.textContent = retiredSummary;
    } else {
      status.textContent = '';
    }
  }
  select.onchange = update;
  update();
  return selected;
}

export async function openFirstFlameModal({
  document,
  fetch = globalThis.fetch,
  validateVolumeSettingsPresetIndex,
  unit = false,
  edits,
  addFlame,
}) {
  const response = await fetch('/api/volume-settings-presets', { cache: 'no-store' });
  const index = await response.json();
  if (!response.ok) throw Error(index.error || 'Basin library unavailable');
  validateVolumeSettingsPresetIndex(index);
  const dialog = document.createElement('dialog');
  const request = new AbortController();
  let pendingAdd = false;
  dialog.id = 'scene-first-flame-dialog';
  dialog.innerHTML = `<form method="dialog"><h2>${unit ? 'Add Independent Flame' : 'Add Flame'}</h2><p>Choose a basin for the ${unit ? 'independent fire simulation' : 'first flame'}. Your scene and camera stay in place.</p><label>Fire basin <select id="scene-first-flame-basin"></select></label><p role="status"></p><button type="button" class="btn">Add Flame</button><button value="cancel" class="btn">Cancel</button></form>`;
  const select = dialog.querySelector('select');
  const prompt = document.createElement('option');
  prompt.value = '';
  prompt.textContent = 'Choose an immersed-source basin…';
  select.append(prompt);
  const add = dialog.querySelector('[type="button"]');
  const status = dialog.querySelector('[role="status"]');
  const choice = installFirstFlameChoices({ document, entries: index.entries, select, add, status, unit, allowPreview: true });
  add.onclick = async () => {
    const selected = choice();
    if (pendingAdd || request.signal.aborted || !selected || selected.blocked) return;
    add.disabled = true;
    select.disabled = true;
    pendingAdd = true;
    status.textContent = unit
      ? (selected.preview ? 'Starting independent Reactant preview…' : 'Starting independent fire…')
      : (selected.preview ? 'Starting the Reactant preview and preparing scene lighting…' : 'Starting fire and preparing scene lighting…');
    try {
      await addFlame(select.value, { signal: request.signal, expectPreview: selected.preview });
      if (!request.signal.aborted) dialog.close();
    } catch (error) {
      if (!request.signal.aborted) status.textContent = error.message;
    } finally {
      pendingAdd = false;
      if (!request.signal.aborted) {
        select.disabled = false;
        add.disabled = !choice() || choice().blocked;
      }
    }
  };
  const cancelRequest = () => {
    request.abort();
    status.textContent = '';
    if (pendingAdd && edits.state().active?.id === '@first-flame-field') edits.cancel();
  };
  dialog.querySelector('[value="cancel"]').onclick = cancelRequest;
  dialog.addEventListener('cancel', cancelRequest);
  dialog.addEventListener('close', () => { cancelRequest(); dialog.remove(); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

export async function loadFireUnitRuntimeBasin(id, {
  expectPreview,
  reopenPrompt = 'Refresh Basins',
  localScale,
  fetch = globalThis.fetch,
  validateVolumeSettingsPresetDocument,
  projectFireSettingsToSchema,
  flamePresetForLocalControls,
}) {
  const [artifactResponse, schemaResponse] = await Promise.all([
    fetch('/api/volume-settings-preset?runtime=1&id=' + encodeURIComponent(id), { cache: 'no-store' }),
    fetch('./schemas/volume-settings-preset-schema-v2.json'),
  ]);
  if (!artifactResponse.ok || !schemaResponse.ok) throw Error('Basin unavailable');
  const schema = await schemaResponse.json();
  const receipt = validateVolumeSettingsPresetDocument(await artifactResponse.json(), id, schema);
  const preview = Boolean(receipt.runtimeFallback);
  if (expectPreview !== undefined && (preview !== expectPreview || (!preview && receipt.presetId !== id))) {
    throw Error(`Basin availability changed. ${reopenPrompt} to check the current choices.`);
  }
  if (preview && id !== REACTANT_PREVIEW_ID && expectPreview !== true) {
    throw Error('Could not use the selected fire basin. ' + receipt.runtimeFallback.warning);
  }
  const settings = {
    ...projectFireSettingsToSchema(flamePresetForLocalControls(receipt.preset, localScale), schema),
    source: {
      presetId: receipt.presetId,
      label: receipt.label,
      ...(receipt.runtimeFallback ? { runtimeFallback: receipt.runtimeFallback } : {}),
    },
  };
  return { receipt, settings };
}

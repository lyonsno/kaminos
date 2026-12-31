// The page can mount a replacement preview. The worker requires the selected
// preset's identity, and independent units use a separate, non-runtime loader.
export function installFirstFlameChoices({document, entries, select, add, status, unit=false, allowPreview=false}) {
  const choices = entries.map(({presetId, label, sceneFlame}) => {
    const {mode='saved', reason=''} = unit ? {} : sceneFlame ?? {};
    const preview = mode === 'preview' && allowPreview;
    const blocked = mode === 'unavailable' || (mode === 'preview' && !preview);
    const option = document.createElement('option');
    option.value = presetId;
    option.textContent = (label || presetId) + (preview ? ' · Preview only' : blocked ? ' · Unavailable' : '');
    return {option, preview, blocked, reason};
  });
  // Keep the library order within each group, with placeable saves first.
  const rank = choice => choice.blocked ? 2 : choice.preview ? 1 : 0;
  for (const {option} of choices.sort((a,b) => rank(a) - rank(b))) select.append(option);

  const selected = () => choices.find(choice => choice.option.value === select.value);
  function update() {
    if (select.disabled) return;
    const choice = selected();
    add.disabled = !choice || choice.blocked;
    add.textContent = choice?.preview ? 'Add Reactant preview' : 'Add Flame';
    if (!choices.length) status.textContent = 'Save a fire basin before adding a flame.';
    else if (choice?.blocked) status.textContent = choice.reason + ' Choose another basin to add a flame.';
    else if (choice?.preview) status.textContent = choice.reason + ' The built-in Reactant preview has a different look. Your saved basin stays unchanged.';
    else status.textContent = '';
  }
  select.onchange = update;
  update();
  return selected;
}

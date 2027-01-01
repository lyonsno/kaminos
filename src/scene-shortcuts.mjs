// Focused controls own new scene shortcuts even while the pointer is over
// the viewport. Placement continues to route an already captured gesture.
export function isTextEntry(target) {
  return !!(target?.isContentEditable || target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])'));
}

export function isSceneShortcutTarget(target) {
  return !isTextEntry(target) && !target?.closest?.('.particle-live-popup,.particle-coverage-controls,.grid-editor');
}

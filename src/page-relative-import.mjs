// A module under src/ that imports a specifier it was handed resolves it
// against the page, as the page's inline module did. Bare specifiers and
// absolute URLs go to the import map unchanged.
export function pageRelativeSpecifier(specifier, pageBase) {
  const text = String(specifier);
  return /^\.{0,2}\//.test(text) ? new URL(text, pageBase).href : text;
}
const pageBase = globalThis.document?.baseURI;
export async function importFromPage(specifier, options) {
  const resolved = pageRelativeSpecifier(specifier, pageBase);
  return options === undefined ? import(resolved) : import(resolved, options);
}

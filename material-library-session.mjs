export function readLibraryDraft(saved, id, key, resume) {
  if (!resume || typeof key !== 'string') return undefined;
  const entry = saved.get(id);
  if (entry?.drafts && Object.hasOwn(entry.drafts,key)) return entry.drafts[key];
  if (!entry?.drafts && entry?.key === key && (entry.view || entry.inputs)) return entry;
  return undefined;
}

export function savedLibraryKey(saved, id) {
  const key = saved.get(id)?.key;
  return readLibraryDraft(saved,id,key,true) ? key : undefined;
}

export function rememberLibraryDraft(saved, id, key, draft) {
  const entry = saved.get(id);
  const legacy = readLibraryDraft(saved,id,entry?.key,true);
  const drafts = entry?.drafts ?? (legacy ? {[entry.key]:legacy} : {});
  saved.set(id,{key,drafts:{...drafts,[key]:draft}});
}

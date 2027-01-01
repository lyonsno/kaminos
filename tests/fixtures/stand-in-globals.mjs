/** Puts `values` on globalThis and returns a function that puts back what was there before. A name that was absent is
 * removed again, so `typeof window` and `'window' in globalThis` answer as they did. */
export function standInGlobals(values) {
  const replaced = Object.keys(values).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  Object.assign(globalThis, values);
  return () => {
    for (const [name, before] of replaced) {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete globalThis[name];
    }
  };
}

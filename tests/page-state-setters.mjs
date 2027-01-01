// kaminos-test: helper — gives a context that runs a slice of the page the state setters the slice calls
// The page writes its shared, replaced state through setters imported from src/workbench-state/stage.mjs. A test
// that cuts a function out of the page and runs it in a context of its own has the state as properties of that
// context, so it needs setters that write those. A test that imports a module and exercises it needs none of this.
import * as stage from '../src/workbench-state/stage.mjs';

// The setter of `name` is `set` followed by the name with its first letter capitalised.
const setters = Object.keys(stage)
  .filter(name => name !== 'publishStage' && name !== 'stageNames' && !stage.stageNames.includes(name))
  .map(name => ({ name, setter: `set${name[0].toUpperCase()}${name.slice(1)}` }))
  .filter(({ setter }) => typeof stage[setter] === 'function');

/** Adds each state setter to `context`, writing the context's own property. A setter the test supplies is kept. */
export function giveStateSetters(context) {
  for (const { name, setter } of setters) context[setter] ??= value => (context[name] = value);
  return context;
}

// The page's modules with a stage of their own, one set for each case of a test.
//
// A module under src/page/ reads the page's shared state by importing src/workbench-state/stage.mjs, and the stage takes
// each created-once object only once. A test whose cases each build their own objects gives each case its own copy:
//
//   const {clearScene} = pageModules({workingScene, scene}).load('src/page/shared.mjs');
//
// The copy is a second instance of the same source: nothing it holds is shared with another copy or with a plain import.
// Only the folders that may import the stage are copied. Every other module stays single, so a class from three.js is
// the same class in every copy. A test that needs one set of objects for the whole file can import the modules and
// publishStage directly.
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const COPIED = ['src/page/', 'src/workbench-state/', 'src/workbench-host/', 'src/workbench-wiring/'];
const STAGE = 'src/workbench-state/stage.mjs';
const roots = [];   // for each copy, the URL of the checkout it comes from, at its real path, as Node resolves imports
// A copy needs a file name of its own: Node drops a query when it loads a module synchronously.
const copyName = /\.copy(\d+)\.mjs$/;
const renamed = (url, copy) => url.replace(/\.mjs$/, `.copy${copy}.mjs`);
const isCopied = (url, root) => /\.mjs([?#]|$)/.test(url) && COPIED.some(folder => url.startsWith(root + folder));

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('page-copy:')) return { url: specifier.slice('page-copy:'.length), format: 'module', shortCircuit: true };
    const found = next(specifier, context), copy = copyName.exec(context.parentURL ?? '')?.[1];
    if (copy === undefined || !isCopied(found.url, roots[copy])) return found;
    if (!found.url.endsWith('.mjs')) throw Error(`${context.parentURL.replace(copyName, '.mjs')} imports ${specifier}: with a query or a hash that is a second instance of the module, which holds nothing of the page's; import it without`);
    return { ...found, url: renamed(found.url, copy) };
  },
  load(url, context, next) {
    if (!copyName.test(url)) return next(url, context);
    return { format: 'module', shortCircuit: true, source: readFileSync(new URL(url.replace(copyName, '.mjs')), 'utf8') };
  },
});
// Synchronous, so that a fixture which is a plain function can stay one.
const require = createRequire(import.meta.url);

/** One copy of the page's modules. `state` is what its stage holds from the start: created-once names and replaced ones
 * alike. Returns `load(file)`, which gives the exports of one module, by its path in the repository, and the copy's
 * `stage`, to hand over an object that is built later or to change replaced state. */
export function pageModules(state = {}, { root = fileURLToPath(new URL('../../', import.meta.url)) } = {}) {
  const checkout = realpathSync(root), from = pathToFileURL(checkout).href.replace(/\/?$/, '/'), copy = roots.push(from) - 1;
  const load = file => {
    const url = pathToFileURL(path.resolve(checkout, file)).href;
    if (!isCopied(url, from)) throw Error(`${file} would not be a copy: only modules in ${COPIED.join(', ')} are; import it as usual`);
    return require(`page-copy:${renamed(url, copy)}`);
  };
  const stage = load(STAGE);
  for (const [name, value] of Object.entries(state)) {
    const set = stage[`set${name.slice(0, 1).toUpperCase()}${name.slice(1)}`];
    if (set) set(value); else stage.publishStage({ [name]: value });
  }
  return { load, stage };
}

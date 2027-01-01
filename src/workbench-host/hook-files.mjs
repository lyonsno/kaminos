// The rules shared by files that take part in the page through named hooks:
// the entry's wiring files (../workbench-wiring/) and the scene's step files
// (../scene-steps/). The compose.mjs in each directory says what its hooks are.
//
// `kind` describes one of them:
//
//   label   begins every message ('Workbench wiring')
//   place   what the hooks are points of ('the entry')
//   takes   the parameters of install, as written ('(page, entry)')
//   hooks   a Set of the hook names
import {checkBindingNames,pageView} from './compose.mjs';

const inOrder=contributions=>[...contributions].sort((a,b)=>a.source<b.source?-1:a.source>b.source?1:0);

/**
 * Checks what a set of files declares, without installing any. Returns
 * {files, hooks: {name: [sources], …}}, both in the order the files run.
 * contributions: [{source, module}], where source names the file for messages.
 */
export function checkHookFiles(contributions,{label,place,takes,hooks:known}){
  const ordered=inOrder(contributions),hooks={};
  for(const {source,module} of ordered){
    const fail=reason=>{throw Error(`${label}: ${source} ${reason}`);};
    if(typeof module?.install!=='function')fail(`must export install${takes}`);
    if(!Array.isArray(module.needs))fail('must export needs, the page bindings it reads');
    if(module.writes!==undefined&&!Array.isArray(module.writes))fail('exports writes, which must be a list of page bindings');
    checkBindingNames(source,[...module.needs,...(module.writes??[])],label);
    if(!Array.isArray(module.hooks))fail(`must export hooks, the points of ${place} it takes part in`);
    const named=new Set();
    for(const name of module.hooks){
      if(!known.has(name))fail(`names the hook ${typeof name==='string'?name:JSON.stringify(name)}, which ${place} does not have; the hooks are ${[...known].join(', ')}`);
      if(named.has(name))fail(`names the hook ${name} twice`);
      named.add(name);(hooks[name]??=[]).push(source);
    }
  }
  return {files:ordered.map(({source})=>source),hooks};
}

/**
 * Installs checked files and returns, for every hook, the functions that take
 * it in the order they run: {name: [{source, run}], …}. bind: name =>
 * {value}, a live accessor for one page binding. `given` is passed to install
 * after the page.
 */
export function installHookFiles(contributions,{label,hooks:known},bind,...given){
  const taking=Object.fromEntries([...known].map(name=>[name,[]]));
  // Every file's page bindings are reached before the first file is installed, so a file that names one the
  // page does not have leaves none of the others half done.
  const views=inOrder(contributions).map(({source,module})=>({source,module,page:pageView(source,module.needs,module.writes??[],bind,label)}));
  for(const {source,module,page} of views){
    const provided=module.install(page,...given)??{};
    if(typeof provided!=='object')throw Error(`${label}: ${source} install() must return its hooks`);
    for(const name of module.hooks){
      if(typeof provided[name]!=='function')throw Error(`${label}: ${source} declares the hook ${name} but install() does not provide it`);
      taking[name].push({source,run:(...args)=>provided[name](...args)});
    }
    for(const name of Object.keys(provided))if(!module.hooks.includes(name))throw Error(`${label}: ${source} provides the hook ${name} without declaring it in hooks`);
  }
  return taking;
}

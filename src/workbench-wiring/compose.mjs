// Builds what happens around the Workbench experiment entry from the wiring
// files in this directory.
//
// A wiring file is any `*.wiring.mjs` file here. It exports
//
//   needs    every page binding its code reads, by name (may be empty)
//   writes   the page bindings its code assigns (optional)
//   hooks    the points of the entry it takes part in, by name (may be empty)
//   install  (page, entry) => an object with one function per hook it named
//
// Adding a step at the entry is adding a file: the server lists the
// directory, so there is no shared list and no shared line to edit. A
// checkout with no wiring files is an ordinary one.
//
// `install` runs once, after the host is composed and before the experiment
// entry is installed. `page` is the live view of page bindings a capability
// file gets (../workbench-host/compose.mjs): reading a binding not named in
// `needs`, or assigning one not named in `writes`, throws. `entry` is
//
//   host, document, root   the composed host, and where the entry is mounted
//   location, history      the page's address
//   experiments()          the experiment entry's API, or null until it is installed
//   open(id, inputs, context)   opens an experiment through it
//
// The hooks. Within one hook, files run in the order of their names.
//
//   selectedBefore()  a selected context for the owner controls, asked before
//   selectedAfter()   and after the page's own placement selection. The first
//                     answer that is not null or undefined is used, as if the
//                     page had written before ?? placement ?? after.
//   installed(experiments)   once, when the experiment entry is installed and
//                     before anything is opened.
//   allowFirstOpen()  return false to refuse the first open. Any file may.
//   firstOpen({id, inputsText, open})   decide what the first open is. id and
//                     inputsText are what the address names (id is null when it
//                     names nothing) and open() opens that. Only one file may
//                     take this hook; two is an error that names both, raised
//                     before any file is installed. With none, the addressed
//                     experiment is opened.
//   firstOpened({id}) once, after a first open that was allowed and did not
//                     fail; id is the experiment that is open, or null.
//   firstOpenSettled({id, refused, error})   once, when the first open is
//                     over however it ended: made, refused by a file
//                     (refused is true) or failed (error is what was thrown,
//                     and is still thrown to whoever asked).
//   address(change, {url, state})   before the address is rewritten for a
//                     change ({id, inputs, moduleUrl}; id is null on close).
//                     Return false to refuse the rewrite. Any file may, and
//                     the other files are still asked. A file may edit url, a
//                     URL, and put its own keys into state, which are added
//                     to history.state; two files setting one key is an error
//                     that names both.
//   changed(change, {rewritten})    after it, whether or not it was rewritten.
//   mounted(experiment, context)    an experiment was mounted and shown.
//   beforeClose(experiment)         awaited before an open experiment is
//                     disposed. Throw to refuse the close.
//
// A hook that throws is not caught here: the error reaches whoever asked, as
// it would from a line written in place.
import {checkBindingNames,loadWorkbenchHost,pageView} from '../workbench-host/compose.mjs';
import {readOwnerExperimentAddress,writeOwnerExperimentAddress} from '../owner-experiment-entry.mjs';

const LABEL='Workbench wiring';
export const WIRING_HOOKS=new Set(['selectedBefore','selectedAfter','installed','allowFirstOpen','firstOpen','firstOpened','firstOpenSettled','address','changed','mounted','beforeClose']);
const bySource=(a,b)=>a.source<b.source?-1:a.source>b.source?1:0;

/**
 * Checks a set of wiring files without installing any, and says which hooks
 * each takes: {files, hooks: {changed: [sources], …}, firstOpen: source or null}.
 * contributions: [{source, module}], where source names the file for messages.
 */
export function checkWorkbenchWiring(contributions){
  const ordered=[...contributions].sort(bySource),hooks={};
  for(const {source,module} of ordered){
    const fail=reason=>{throw Error(`${LABEL}: ${source} ${reason}`);};
    if(typeof module?.install!=='function')fail('must export install(page, entry)');
    if(!Array.isArray(module.needs))fail('must export needs, the page bindings it reads');
    if(module.writes!==undefined&&!Array.isArray(module.writes))fail('exports writes, which must be a list of page bindings');
    checkBindingNames(source,[...module.needs,...(module.writes??[])],LABEL);
    if(!Array.isArray(module.hooks))fail('must export hooks, the points of the entry it takes part in');
    const named=new Set();
    for(const name of module.hooks){
      if(!WIRING_HOOKS.has(name))fail(`names the hook ${typeof name==='string'?name:JSON.stringify(name)}, which the entry does not have; the hooks are ${[...WIRING_HOOKS].join(', ')}`);
      if(named.has(name))fail(`names the hook ${name} twice`);
      named.add(name);(hooks[name]??=[]).push(source);
    }
  }
  const claims=hooks.firstOpen??[];
  if(claims.length>1)throw Error(`${LABEL}: the first open is claimed by both ${claims[0]} and ${claims[1]}; only one file may decide what it is`);
  return {files:ordered.map(({source})=>source),hooks,firstOpen:claims[0]??null};
}

/**
 * contributions: [{source, module}]. bind: name => {value}, a live accessor
 * for one page binding. entry: {document, root, host, location, history,
 * experiments}, where experiments() is the installed experiment entry or null.
 *
 * Returns what the page's entry function calls:
 *   selected(placement)   the selected context, given the page's own answer as a function
 *   listeners             {onChange, onMounted, beforeClose} for installOwnerExperimentEntry
 *   installed()           run once the experiment entry is installed
 *   firstOpen()           makes the first open; resolves to the id that is open, null when
 *                         nothing is, undefined when a file refused it
 */
export function composeWorkbenchWiring({contributions=[],bind,entry}){
  checkWorkbenchWiring(contributions);
  if(typeof entry?.experiments!=='function')throw Error(`${LABEL}: entry.experiments must be a function that returns the installed experiment entry`);
  const experiments=()=>entry.experiments();
  const given=Object.freeze({...entry,experiments,open:(...args)=>experiments().open(...args)});
  const taking=Object.fromEntries([...WIRING_HOOKS].map(name=>[name,[]]));
  // Every file's page bindings are reached before the first file is installed, so a file that names one the
  // page does not have leaves none of the others half done.
  const views=[...contributions].sort(bySource).map(({source,module})=>({source,module,page:pageView(source,module.needs,module.writes??[],bind,LABEL)}));
  for(const {source,module,page} of views){
    const provided=module.install(page,given)??{};
    if(typeof provided!=='object')throw Error(`${LABEL}: ${source} install() must return its hooks`);
    for(const name of module.hooks){
      if(typeof provided[name]!=='function')throw Error(`${LABEL}: ${source} declares the hook ${name} but install() does not provide it`);
      taking[name].push({source,run:(...args)=>provided[name](...args)});
    }
    for(const name of Object.keys(provided))if(!module.hooks.includes(name))throw Error(`${LABEL}: ${source} provides the hook ${name} without declaring it in hooks`);
  }

  // The answer a page would get from writing `before ?? placement() ?? after` in place: the first that is
  // set, and otherwise whatever the last one asked said.
  const selected=placement=>{
    let answer;
    for(const {run} of taking.selectedBefore)if((answer=run())!=null)return answer;
    if((answer=placement())!=null)return answer;
    for(const {run} of taking.selectedAfter)if((answer=run())!=null)return answer;
    return answer;
  };

  const onChange=change=>{
    const {location,history}=entry,url=new URL(writeOwnerExperimentAddress(location.href,change));
    const state={},setBy=new Map();let refused=false;
    for(const {source,run} of taking.address){
      const own={};
      if(run(change,{url,state:own})===false)refused=true;
      for(const [key,value] of Object.entries(own)){
        if(setBy.has(key))throw Error(`${LABEL}: ${setBy.get(key)} and ${source} both set the history state key ${key}`);
        setBy.set(key,source);state[key]=value;
      }
    }
    if(!refused)history.replaceState(setBy.size?{...history.state,...state}:history.state,'',url.href);
    for(const {run} of taking.changed)run(change,{rewritten:!refused});
  };
  const onMounted=(...args)=>{for(const {run} of taking.mounted)run(...args);};
  const beforeClose=async experiment=>{for(const {run} of taking.beforeClose)await run(experiment);};

  const installed=async()=>{const api=experiments();for(const {run} of taking.installed)await run(api);};

  const makeFirstOpen=async outcome=>{
    for(const {run} of taking.allowFirstOpen)if(await run()===false){outcome.refused=true;return undefined;}
    const api=experiments(),{id,inputsText}=readOwnerExperimentAddress(entry.location);
    const open=()=>api.open(id,JSON.parse(inputsText));
    const [claim]=taking.firstOpen;
    if(claim)await claim.run({id,inputsText,open});
    else if(id)await open();
    const opened=api.state().id;
    for(const {run} of taking.firstOpened)await run({id:opened});
    return opened;
  };
  const firstOpen=async()=>{
    const outcome={id:null,refused:false};
    try{return await makeFirstOpen(outcome);}
    catch(error){outcome.error=error;throw error;}
    finally{
      if(!outcome.refused)outcome.id=experiments()?.state().id??null;
      for(const {run} of taking.firstOpenSettled)await run(outcome);
    }
  };

  return {selected,listeners:{onChange,onMounted,beforeClose},installed,firstOpen};
}

export async function discoverWorkbenchWiring({fetch=globalThis.fetch}={}){
  const response=await fetch('/api/workbench-wiring',{cache:'no-store'});
  if(!response.ok)throw Error('Workbench wiring discovery HTTP '+response.status);
  return (await response.json()).modules;
}

async function loadWiringFiles({discover=discoverWorkbenchWiring,load=url=>import(url)}={}){
  const urls=await discover();
  if(!Array.isArray(urls))throw Error(`${LABEL}: discovery did not list wiring files`);
  return Promise.all(urls.map(async source=>{
    try{return {source,module:await load(source)};}
    catch(error){throw Error(`${LABEL}: ${source} did not load: ${error.message}`,{cause:error});}
  }));
}

/**
 * Discovers and imports the capability files and the wiring files together,
 * composes the host, then installs the wiring files with it. The page
 * supplies `bind` over its own scope and the `entry` fields other than host.
 */
export async function loadWorkbench({bind,entry,discoverHost,discoverWiring,load}){
  const [host,contributions]=await Promise.all([
    loadWorkbenchHost({bind,...(discoverHost&&{discover:discoverHost}),...(load&&{load})}),
    loadWiringFiles({...(discoverWiring&&{discover:discoverWiring}),...(load&&{load})}),
  ]);
  return {host,wiring:composeWorkbenchWiring({contributions,bind,entry:{...entry,host}})};
}

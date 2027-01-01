// Builds the Workbench host from the capability modules in this directory.
//
// A capability module is any `*.host.mjs` file here. It exports
//
//   group    the host group it adds to, for example 'scene'
//   needs    every page binding its code reads, by name
//   writes   the page bindings its code assigns (optional). A binding it both
//            reads and assigns is named in both.
//   members  one declaration per member it adds, keyed by the path under the
//            group ('open', 'materials.create'); see contract.mjs
//   install  page => the members, as an object shaped like those paths
//
// Several modules may add to one group, and to one namespace inside it, as
// long as no two provide the same member. Adding a capability is adding a
// file: the server lists the directory, so there is no shared list to edit.
//
// `page` is a live view of the page bindings the module named. Reading one it
// did not name in `needs` throws, and so does assigning one it did not name in
// `writes`, so the two lists stay the whole account of what a capability takes
// from the page and what it changes there.
//
// Page bindings are the bridge to what the page module itself declares. A name
// the page only imports is imported here too, from the same place, and never
// asked of the page, so the bridge shrinks as regions leave the page.
import {checkMember} from './contract.mjs';

const IDENTIFIER=/^[A-Za-z_$][\w$]*$/;
// Words a module cannot use as the name of a binding, though they look like one.
const RESERVED=new Set(('arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if '+
  'implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield').split(' '));
/** Could this be the name of a page binding? The page reaches one by evaluating its name, so nothing else may get that far. */
export const isBindingName=name=>typeof name==='string'&&IDENTIFIER.test(name)&&!RESERVED.has(name);
/** Throws unless every entry of a file's `needs` and `writes` could name a page binding. */
export function checkBindingNames(source,names,label){
  for(const name of names)if(!isBindingName(name))throw Error(`${label}: ${source} names ${JSON.stringify(name)}, which is not a binding name`);
}
const SEGMENT=/^[A-Za-z_$][\w$]*$/;

/** Symbol under which a composed host carries its declarations: {'scene.open': {kind, …, source}}. */
export const WORKBENCH_HOST_MEMBERS=Symbol.for('kaminos.workbench-host.members');
export const workbenchHostMembers=host=>host?.[WORKBENCH_HOST_MEMBERS]??{};

/** A `bind` over a plain object, for tests and for callers that are not the page. */
export function bindingsFrom(values){
  return name=>({
    get value(){if(!(name in values))throw new ReferenceError(`${name} is not defined`);return values[name];},
    set value(next){values[name]=next;},
  });
}

/**
 * The live view of page bindings one file gets: the names in `needs` can be
 * read and the names in `writes` assigned, and nothing else. `label` begins
 * the messages ('Workbench host', 'Workbench wiring').
 */
export function pageView(source,needs,writes,bind,label='Workbench host'){
  const accessors=new Map();
  checkBindingNames(source,[...needs,...writes],label);
  for(const name of new Set([...needs,...writes])){
    let accessor;
    try{accessor=bind(name);void accessor.value;}
    catch(error){throw Error(`${label}: ${source} needs the page binding ${name}: ${error.message}`,{cause:error});}
    accessors.set(name,accessor);
  }
  const readable=new Set(needs),writable=new Set(writes);
  return new Proxy(Object.create(null),{
    get(_target,name){
      if(typeof name==='symbol')return undefined;
      if(!readable.has(name))throw Error(`${label}: ${source} reads the page binding ${name} without naming it in needs`);
      return accessors.get(name).value;
    },
    set(_target,name,value){
      if(!writable.has(name))throw Error(`${label}: ${source} assigns the page binding ${String(name)} without naming it in writes`);
      accessors.get(name).value=value;return true;
    },
    has:(_target,name)=>accessors.has(name),
  });
}

// A group or member named like something every object inherits (constructor,
// toString, __proto__) would be read from, or written to, Object.prototype.
const inherited=name=>name in Object.prototype;

function checkModule(source,module){
  const fail=reason=>{throw Error(`Workbench host: ${source} ${reason}`);};
  if(typeof module?.group!=='string'||!SEGMENT.test(module.group))fail('must export group, the host group it adds to');
  if(inherited(module.group))fail(`names its group ${module.group}, which every object already has; choose another name`);
  if(typeof module.install!=='function')fail('must export install(page)');
  if(!Array.isArray(module.needs))fail('must export needs, the page bindings it reads');
  if(module.writes!==undefined&&!Array.isArray(module.writes))fail('exports writes, which must be a list of page bindings');
  if(!module.members||typeof module.members!=='object'||!Object.keys(module.members).length)fail('must export members, one declaration per member it adds');
  for(const path of Object.keys(module.members)){
    const parts=path.split('.');
    if(!parts.every(part=>SEGMENT.test(part)))fail(`declares ${JSON.stringify(path)}, which is not a member path`);
    const taken=parts.find(inherited);
    if(taken)fail(`declares ${JSON.stringify(path)}, but ${taken} is a name which every object already has; choose another name`);
  }
}

/**
 * contributions: [{source, module}], where source names the file for messages.
 * bind: name => {value}, a live accessor for one page binding.
 */
export function composeWorkbenchHost({contributions,bind}){
  const host={},owners=new Map(),namespaces=new Map(),declarations={};
  const ordered=[...contributions].sort((a,b)=>a.source<b.source?-1:a.source>b.source?1:0);
  for(const {source,module} of ordered){
    checkModule(source,module);
    const {group,members}=module;
    const provided=module.install(pageView(source,module.needs,module.writes??[],bind));
    if(!provided||typeof provided!=='object')throw Error(`Workbench host: ${source} install() must return its members`);
    const local=new Set();
    for(const [path,declaration] of Object.entries(members)){
      const full=`${group}.${path}`,parts=path.split('.');
      checkMember(full,declaration);
      if(owners.has(full))throw Error(`Workbench host: ${full} is provided by both ${owners.get(full)} and ${source}`);
      if(namespaces.has(full))throw Error(`Workbench host: ${source} provides ${full} as a member, but ${namespaces.get(full)} adds members under it`);
      if(!Object.hasOwn(host,group))host[group]={};
      let target=host[group],from=provided,prefix=group;
      for(const part of parts.slice(0,-1)){
        prefix+=`.${part}`;
        if(owners.has(prefix))throw Error(`Workbench host: ${source} adds members under ${prefix}, which ${owners.get(prefix)} provides as a member`);
        if(!namespaces.has(prefix))namespaces.set(prefix,source);
        local.add(prefix);
        if(!Object.hasOwn(target,part))target[part]={};
        target=target[part];from=from?.[part];
      }
      const leaf=parts.at(-1),descriptor=from&&typeof from==='object'?Object.getOwnPropertyDescriptor(from,leaf):undefined;
      if(!descriptor)throw Error(`Workbench host: ${source} declares ${full} but install() does not provide it`);
      Object.defineProperty(target,leaf,{...descriptor,enumerable:true,configurable:true});
      owners.set(full,source);local.add(full);declarations[full]={...declaration,source};
    }
    // Everything install() returned must have been declared, at every level it declared a namespace.
    const undeclared=(object,prefix)=>{
      for(const key of Object.keys(object)){
        const full=`${prefix}.${key}`;
        if(!local.has(full))throw Error(`Workbench host: ${source} provides ${full} without declaring it in members`);
        if(namespaces.has(full)&&!owners.has(full))undeclared(object[key],full);
      }
    };
    undeclared(provided,group);
  }
  Object.defineProperty(host,WORKBENCH_HOST_MEMBERS,{value:Object.freeze(declarations)});
  return host;
}

export async function discoverWorkbenchHost({fetch=globalThis.fetch}={}){
  const response=await fetch('/api/workbench-host',{cache:'no-store'});
  if(!response.ok)throw Error('Workbench host discovery HTTP '+response.status);
  return (await response.json()).modules;
}

/** Discovers, imports and composes. The page supplies `bind` over its own scope. */
export async function loadWorkbenchHost({bind,discover=discoverWorkbenchHost,load=url=>import(url)}){
  const urls=await discover();
  if(!Array.isArray(urls)||!urls.length)throw Error('Workbench host: discovery listed no capability modules');
  const contributions=await Promise.all(urls.map(async source=>{
    try{return {source,module:await load(source)};}
    catch(error){throw Error(`Workbench host: ${source} did not load: ${error.message}`,{cause:error});}
  }));
  return composeWorkbenchHost({contributions,bind});
}

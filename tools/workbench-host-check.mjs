#!/usr/bin/env node
// Checks the Workbench host against the code on both sides of it.
//
//   node tools/workbench-host-check.mjs --repo-root "$PWD" [--json]
//
// 1. Composition: every src/workbench-host/**/*.host.mjs loads and composes
//    into one host, with no member provided twice, undeclared or missing.
// 2. Page bindings: every binding a capability file names in `needs` or
//    `writes` is declared at the top level of the page module, the ones it
//    writes can be assigned, and the page's own binder, run as written,
//    reaches each of them. A name the page only imports is a warning that
//    does not fail the check: the file can import it too.
// 3. Uses: every use of the host in experiments/, src/ and tests/fixtures/
//    names a member the composed host has. Files are parsed, so a comment or
//    a string is not code and a name means what its scope says it means.
// 4. Wiring: every src/workbench-wiring/**/*.wiring.mjs loads, names only
//    hooks the entry has, and at most one of them claims the first open.
//    Wiring files are not installed here, since installing one does its
//    work; what they declare is what is checked. The page bindings they name
//    are held to the page with the capability files' in step 2. Where several
//    files take one hook the order they run in is printed, and it is a warning
//    that does not fail the check when the hook uses only the first answer.
//
// 5. The entry function: installOwnerWorkbenchEntry in the page holds only the
//    statements listed in ENTRY_STATEMENTS. One it does not list is a step
//    kept in the page, and a warning that does not fail the check.
// 6. Scene steps: every src/scene-steps/**/*.step.mjs loads and names only
//    hooks the scene start has. Like wiring files they are not installed, and
//    the page bindings they name are checked in step 2.
// 7. The scene start: initScene in the page runs the step files, and has no
//    step that it did not have at the merge-base with main
//    (tools/scene-start-steps.mjs). Both are warnings that do not fail the
//    check. Without a merge-base it says that nothing was compared.
//
// It also prints how many distinct page bindings capability, wiring and step
// files reach by name, the size of the bridge to what still lives in the page,
// and how many `window` names wiring and step files assign, counted as
// tools/page-debt.mjs counts the page's own.
//
// Each problem is also given as one line that names the file, the member or
// binding, and what to do about it (`warnings` in the JSON report).
//
// Exit 0 when 1 to 4 and 6 hold, 1 when any does not, 2 on bad arguments, 3 when
// Node's parser cannot be loaded. The parser is the Acorn inside Node, as in
// tools/index-html-unresolved-names.mjs; run as a command, this tool restarts
// itself under --expose-internals to reach it.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {composeWorkbenchHost,isBindingName,workbenchHostMembers} from '../src/workbench-host/compose.mjs';
import {checkWorkbenchWiring,FIRST_ANSWER_HOOKS} from '../src/workbench-wiring/compose.mjs';
import {checkSceneSteps} from '../src/scene-steps/compose.mjs';
import {ACORN_INTERNAL_PATH,loadAcorn} from './index-html-unresolved-names.mjs';
import {assignedWindowNames} from './page-debt.mjs';
import {sceneStepsInCheckout} from './scene-start-steps.mjs';

export const HOST_DIRECTORY='src/workbench-host';
export const WIRING_DIRECTORY='src/workbench-wiring';
export const STEPS_DIRECTORY='src/scene-steps';
/** Names a capability may read that the browser provides, not the page module. */
export const PAGE_GLOBALS=new Set(['window','document']);
/** The page module function through which capability files reach page bindings by name. */
export const PAGE_BINDER='workbenchHostBinding';
/** `host` members that another editor's shell provides; an experiment may ask for them. */
export const OTHER_SHELL_MEMBERS=new Map([['particleQualityHost','the worker editor shell provides it (src/scene-worker-page-entry.mjs)']]);

const walk=(directory,keep,found=[])=>{
  if(!fs.existsSync(directory))return found;
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
    const file=path.join(directory,entry.name);
    if(entry.isDirectory())walk(file,keep,found);else if(keep(file))found.push(file);
  }
  return found;
};
const relative=(root,file)=>path.relative(root,file).split(path.sep).join('/');
const oneLine=text=>String(text).replace(/\s+/g,' ').trim();

export function listHostModules(root){
  return walk(path.join(root,HOST_DIRECTORY),file=>file.endsWith('.host.mjs')).map(file=>relative(root,file)).sort();
}

export async function loadHostContributions(root){
  const contributions=[];
  for(const source of listHostModules(root))contributions.push({source,module:await import(pathToFileURL(path.join(root,source)).href)});
  return contributions;
}

export function listWiringModules(root){
  return walk(path.join(root,WIRING_DIRECTORY),file=>file.endsWith('.wiring.mjs')).map(file=>relative(root,file)).sort();
}

/**
 * Loads the checkout's wiring files and checks what they declare, without
 * installing any. No files, or no directory, is an ordinary checkout.
 * Returns {ok, files, hooks, firstOpen} or {ok:false, error}, and the
 * contributions that loaded, for the page-binding check.
 */
export async function checkWiringFromCheckout(root){
  const contributions=[];
  try{
    for(const source of listWiringModules(root)){
      try{contributions.push({source,module:await import(pathToFileURL(path.join(root,source)).href)});}
      catch(error){throw Error(`Workbench wiring: ${source} did not load: ${oneLine(error.message)}`);}
    }
    return {wiring:{ok:true,...checkWorkbenchWiring(contributions)},contributions};
  }catch(error){return {wiring:{ok:false,error:error.message},contributions};}
}

export function listSceneSteps(root){
  return walk(path.join(root,STEPS_DIRECTORY),file=>file.endsWith('.step.mjs')).map(file=>relative(root,file)).sort();
}

/**
 * Loads the checkout's scene step files and checks what each declares, without
 * installing any. The page leaves out a file that cannot take part and runs the
 * others, so each is checked on its own: {ok, files, hooks} for those that can,
 * with `errors` for those that cannot, and the contributions that loaded.
 */
export async function checkStepsFromCheckout(root){
  const contributions=[],sound=[],errors=[];
  for(const source of listSceneSteps(root)){
    let module;
    try{module=await import(pathToFileURL(path.join(root,source)).href);}
    catch(error){errors.push(`Scene step: ${source} did not load: ${oneLine(error.message)}`);continue;}
    contributions.push({source,module});
    try{checkSceneSteps([{source,module}]);sound.push({source,module});}catch(error){errors.push(error.message);}
  }
  return {steps:{ok:!errors.length,...checkSceneSteps(sound),...(errors.length?{errors}:{})},contributions};
}

/** Stands in for any page value: readable, callable and constructible to any depth. */
export function standIn(){
  const target=function(){};
  const proxy=new Proxy(target,{get:(_t,key)=>typeof key==='symbol'||key==='then'?undefined:proxy,apply:()=>proxy,construct:()=>proxy});
  return proxy;
}

/** Composes the checkout's host over stand-in page values. Throws what composition throws. */
export async function composeFromCheckout(root){
  const contributions=await loadHostContributions(root);
  if(!contributions.length)throw Error(`Workbench host: ${HOST_DIRECTORY} holds no *.host.mjs modules`);
  const value=standIn();
  const host=composeWorkbenchHost({contributions,bind:()=>({get value(){return value;},set value(_next){}})});
  return {host,contributions,members:workbenchHostMembers(host)};
}

/** The text of the page's inline module, where capability modules' page bindings live. */
export function readPageModule(root,{page='index.html'}={}){
  return pageModuleIn(fs.readFileSync(path.join(root,page),'utf8'),page);
}

/** The same, from the text of the page. */
export function pageModuleIn(html,page='index.html'){
  const template=html.indexOf('<template id="kaminos-legacy-page-module">');
  if(template<0)throw Error(`${page}: the page module template was not found`);
  const script=html.indexOf('<script',template),templateEnd=html.indexOf('</template>',template);
  if(script<0||(templateEnd>=0&&script>templateEnd))throw Error(`${page}: the page module script was not found`);
  const open=html.indexOf('>',script)+1,close=html.indexOf('</script>',open);
  if(open<=0||close<0)throw Error(`${page}: the page module script was not found`);
  return html.slice(open,close);
}

/** The source of the page's binder, or null when the page module has none at its top level. */
export function findPageBinder(pageModule,{acorn=loadAcorn()}={}){
  const program=acorn.parse(pageModule,{ecmaVersion:'latest',sourceType:'module'});
  const binder=program.body.find(node=>node.type==='FunctionDeclaration'&&node.id?.name===PAGE_BINDER);
  return binder?pageModule.slice(binder.start,binder.end):null;
}

/** The names the page module imports, each with the specifier it comes from. */
export function pageImports(pageModule,{acorn=loadAcorn()}={}){
  const program=acorn.parse(pageModule,{ecmaVersion:'latest',sourceType:'module'}),imports=new Map();
  for(const node of program.body)if(node.type==='ImportDeclaration')for(const {local} of node.specifiers)imports.set(local.name,node.source.value);
  return imports;
}

const ENTRY_FUNCTION='installOwnerWorkbenchEntry';
/** What the entry function does on its own. Everything else around the entry is a wiring file's. */
export const ENTRY_STATEMENTS=[
  'if(ownerExperimentEntry)return;',
  "sceneOwnerControls??=createSceneOwnerControls({document,viewport:document.getElementById('viewport'),inspector:document.getElementById('transform-inspector'),selected:ownerControlsSelection,onContext:value=>sharedWorkbench?.setOwnerControlsActive(value)});",
  "const root=document.getElementById('experiment-owner-slot');",
  'const {host,wiring}=await loadWorkbench({bind:workbenchHostBinding,entry:{document,root,location,history,experiments:()=>ownerExperimentEntry}});',
  'workbenchWiring=wiring;',
  'ownerExperimentEntry=await installOwnerExperimentEntry({document,root,host,...wiring.listeners});',
  'window.kaminosWorkbenchExperiments=ownerExperimentEntry;',
  'return wiring.firstOpen();',
];

/**
 * The statements and parameters the page's entry function has beyond ENTRY_STATEMENTS, as written. They are
 * compared as code, so spacing and comments do not count. A page without the function has none.
 */
export function entryStepsInPage(pageModule,{acorn=loadAcorn()}={}){
  const options={ecmaVersion:'latest',sourceType:'module'},program=acorn.parse(pageModule,options);
  const entry=program.body.find(node=>node.type==='FunctionDeclaration'&&node.id?.name===ENTRY_FUNCTION);
  if(!entry)return {found:false,own:[]};
  const code=text=>[...acorn.tokenizer(text,{...options,allowAwaitOutsideFunction:true})].map(token=>text.slice(token.start,token.end)).join(' ').replace(/ ;$/,'');
  const known=new Set(ENTRY_STATEMENTS.map(code)),written=node=>oneLine(pageModule.slice(node.start,node.end));
  const own=entry.body.body.filter(node=>!known.has(code(pageModule.slice(node.start,node.end)))).map(written);
  if(entry.params.length)own.unshift(`(${entry.params.map(written).join(', ')})`);
  return {found:true,own};
}

/**
 * Runs the page's binder, as written, for one name: beside a binding of that
 * name, does the accessor it returns read that binding and assign it? A name
 * the binder declares for itself (a parameter, a local) answers with the
 * binder's own value instead, and that is what this reports.
 */
export function binderReaches(binder,name,{read=true,write=false}={}){
  const first={},second={},result={};
  const script=`'use strict';let ${name}=kaminosBinderProbeFirst;\n${binder}\n`+
    `const kaminosBinderProbeAccessor=${PAGE_BINDER}(${JSON.stringify(name)});`+
    `kaminosBinderProbeResult.read=kaminosBinderProbeAccessor.value===kaminosBinderProbeFirst;`+
    `kaminosBinderProbeAccessor.value=kaminosBinderProbeSecond;kaminosBinderProbeResult.write=${name}===kaminosBinderProbeSecond;`;
  try{vm.runInNewContext(script,{kaminosBinderProbeFirst:first,kaminosBinderProbeSecond:second,kaminosBinderProbeResult:result});}
  catch(error){return `running it for ${name} throws ${error.name}: ${error.message}`;}
  if(read&&!result.read)return `reading ${name} through it gives the binder's own value`;
  if(write&&!result.write)return `assigning ${name} through it does not change the page binding`;
  return null;
}

const KIND_ORDER=['page-module','binder','undeclared','unwritable','shadowed'];

/**
 * Which named bindings does the page module not declare, not allow writing, or
 * hide from its own binder? esbuild resolves the names the way the browser
 * will: `export {name}` fails for a name the module does not declare at its
 * top level, and it warns that an assignment to a constant or an import will
 * throw. The binder is then run for every name.
 */
export async function pageBindingProblems({pageModule,contributions,transform,acorn}){
  transform??=(await import('esbuild')).transform;
  const readers=new Map(),writers=new Map();
  for(const {source,module} of contributions){
    for(const name of module.needs??[]){if(!readers.has(name))readers.set(name,[]);readers.get(name).push(source);}
    for(const name of module.writes??[]){if(!writers.has(name))writers.set(name,[]);writers.get(name).push(source);}
  }
  const sources=name=>[...new Set([...(readers.get(name)??[]),...(writers.get(name)??[])])];
  const all=[...new Set([...readers.keys(),...writers.keys()])].sort();
  const names=all.filter(name=>!PAGE_GLOBALS.has(name));
  // Returns what esbuild objects to: errors, and warnings that say the code will throw.
  const probe=async code=>{
    try{return (await transform(code,{loader:'js',format:'esm',logLevel:'silent'})).warnings.map(w=>w.text).filter(text=>/will throw/.test(text));}
    catch(error){if(!error.errors)throw error;return error.errors.map(e=>e.text);}
  };
  const problems=[];
  const undeclared=new Set(),imports=pageImports(pageModule,{acorn});
  for(const text of await probe(pageModule+'\nexport {'+names.map((name,i)=>`${name} as __needs_${i}`).join(',')+'};\n')){
    const match=/^"([^"]+)" is not declared in this file$/.exec(text);
    if(match)undeclared.add(match[1]);else problems.push({kind:'page-module',message:text});
  }
  for(const name of names)if(undeclared.has(name))problems.push({kind:'undeclared',name,sources:sources(name),message:`the page module does not declare ${name}`});
  for(const [name,entries] of writers){
    const files=[...new Set(entries)];
    if(PAGE_GLOBALS.has(name)){problems.push({kind:'unwritable',name,sources:files,provider:'browser',message:`the browser provides ${name}, which cannot be assigned`});continue;}
    if(undeclared.has(name))continue;
    const errors=await probe(pageModule+`\n${name}=${name};\n`);
    if(errors.length)problems.push({kind:'unwritable',name,sources:files,provider:imports.has(name)?'import':'page',from:imports.get(name),message:`the page module does not allow assigning ${name}: ${errors[0]}`});
  }
  const binder=findPageBinder(pageModule,{acorn});
  let probed=0;
  if(binder===null)problems.push({kind:'binder',name:PAGE_BINDER,message:`the page module has no ${PAGE_BINDER} function at its top level`});
  else for(const name of all){
    probed++;
    const reason=binderReaches(binder,name,{read:readers.has(name),write:writers.has(name)});
    if(reason)problems.push({kind:'shadowed',name,sources:sources(name),reason,message:`${PAGE_BINDER} does not reach ${name}: ${reason}`});
  }
  const imported=[...readers.keys()].filter(name=>imports.has(name)).sort().map(name=>({name,from:imports.get(name),sources:[...new Set(readers.get(name))]}));
  const rank=problem=>KIND_ORDER.indexOf(problem.kind),named=problem=>problem.name??'';
  problems.sort((a,b)=>rank(a)-rank(b)||(named(a)<named(b)?-1:named(a)>named(b)?1:0));
  return {problems,imported,names:all,probed,binder:{found:binder!==null,source:binder}};
}

// ---------------------------------------------------------------------------
// Uses of the host, read from parsed code.
//
// A name holds the Workbench host when it is
//   - a function parameter named `host`;
//   - bound by the `host` key of an object pattern (`create({host})`,
//     `const {host}=context`, `({host:{scene}})`);
//   - declared from another name that holds it, or named `host` and declared
//     from `<something>.host`;
//   - `host`, declared nowhere in the file.
// Any other declaration of `host` (a DOM element, a call result, an import) is
// that file's own variable, and its members are not the Workbench host's.
//
// A chain is the members written after such a name (`host.scene.open`) or
// named by a pattern that takes it apart (`const {scene:{open}}=host`). A
// member taken apart by a pattern that names no key of it (`const [first]=
// host.scene.objects`, `{}`, `{...rest}`, `{[key]:name}`), or put into a
// member of another object (`({open:holder.open}=host.scene)`), is one too. A
// group or namespace kept under another name (`const {scene}=host`,
// `const fire=host.fire`) is counted as handed on and its later uses are not
// followed; neither are `this.host`, `x.host` or a key written in brackets.

const HOST_NAME='host';
const FUNCTIONS=new Set(['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression']);
const children=function*(node){
  for(const [key,value] of Object.entries(node)){
    if(key==='type'||key==='start'||key==='end'||key==='loc')continue;
    if(Array.isArray(value)){for(const item of value)if(item&&typeof item.type==='string')yield item;}
    else if(value&&typeof value.type==='string')yield value;
  }
};

class Scope{
  constructor(parent){this.parent=parent;this.names=new Map();}
  declare(name,isHost){if(!this.names.has(name))this.names.set(name,isHost);}
  // true or false for a declared name, undefined for one declared nowhere in the file
  holdsHost(name){for(let scope=this;scope;scope=scope.parent)if(scope.names.has(name))return scope.names.get(name);return undefined;}
}

const keyName=property=>!property.computed&&property.key.type==='Identifier'?property.key.name:property.key.type==='Literal'&&typeof property.key.value==='string'?property.key.value:null;
const unwrapped=node=>{while(node&&(node.type==='ChainExpression'||node.type==='ParenthesizedExpression'))node=node.expression;return node;};

/** Every member chain that starts at the host: {segments, line}, in the order written. */
export function findHostChains(text,{acorn=loadAcorn()}={}){
  let program;
  try{program=acorn.parse(text,{ecmaVersion:'latest',sourceType:'module',locations:true});}
  catch(asModule){
    try{program=acorn.parse(text,{ecmaVersion:'latest',sourceType:'script',locations:true,allowReturnOutsideFunction:true});}
    catch{throw asModule;}
  }
  const chains=[];
  const emit=(segments,node)=>chains.push({segments,line:node.loc.start.line});

  // The members an expression reads from the host, or null when it does not start there: {path, root}.
  const resolve=(node,scope)=>{
    node=unwrapped(node);
    if(!node)return null;
    if(node.type==='Identifier')return (scope.holdsHost(node.name)??node.name===HOST_NAME)?{path:[],root:node}:null;
    if(node.type==='MemberExpression'&&!node.computed&&node.property.type==='Identifier'){
      const object=resolve(node.object,scope);
      return object?{path:[...object.path,node.property.name],root:object.root}:null;
    }
    return null;
  };
  // What a declarator's initialiser reads from the host. `const host=context.host` is the host itself.
  const initial=(declarator,scope)=>{
    const value=resolve(declarator.init,scope);
    if(value||declarator.id.type!=='Identifier'||declarator.id.name!==HOST_NAME)return value?.path??null;
    const init=unwrapped(declarator.init);
    return init?.type==='MemberExpression'&&!init.computed&&init.property.name===HOST_NAME?[]:null;
  };
  // Declares the names in a binding pattern and reports the members it names.
  // `value` is the path, from the host, of what is being taken apart, or null.
  const pattern=(node,scope,value,{parameter=false,declare=true,report=true}={})=>{
    if(!node)return;
    // A pattern that names no key of a member it takes apart still reads that member.
    const whole=()=>{if(report&&value?.length)emit(value,node);};
    switch(node.type){
      case 'Identifier':
        if(report&&value?.length)emit(value,node);
        if(declare)scope.declare(node.name,value?value.length===0:parameter&&node.name===HOST_NAME);
        return;
      case 'AssignmentPattern':pattern(node.left,scope,value,{parameter,declare,report});return;
      case 'RestElement':pattern(node.argument,scope,null,{declare,report});return;
      case 'ArrayPattern':whole();for(const element of node.elements)pattern(element,scope,null,{declare,report});return;
      case 'ObjectPattern':{
        let named=false;
        for(const property of node.properties){
          if(property.type==='RestElement'){pattern(property.argument,scope,null,{declare,report});continue;}
          const key=keyName(property);
          if(key!==null)named=true;
          pattern(property.value,scope,key===null?null:value?[...value,key]:key===HOST_NAME?[]:null,{declare,report});
        }
        if(!named)whole(); // {}, {...rest} and {[key]:name} name no key
        return;
      }
      default:whole();return; // a member expression as an assignment target declares nothing, and takes what it is given
    }
  };
  // Defaults and computed keys inside a pattern are expressions of their own.
  const patternExpressions=(node,scope)=>{
    if(!node)return;
    if(node.type==='AssignmentPattern'){patternExpressions(node.left,scope);visit(node.right,scope);}
    else if(node.type==='RestElement')patternExpressions(node.argument,scope);
    else if(node.type==='ArrayPattern')for(const element of node.elements)patternExpressions(element,scope);
    else if(node.type==='ObjectPattern')for(const property of node.properties){
      if(property.type==='RestElement'){patternExpressions(property.argument,scope);continue;}
      if(property.computed)visit(property.key,scope);
      patternExpressions(property.value,scope);
    }else if(node.type==='MemberExpression')visit(node,scope);
  };
  // let, const, class, function and import names exist throughout their block.
  const hoist=(statements,scope)=>{
    for(let statement of statements){
      if((statement.type==='ExportNamedDeclaration'||statement.type==='ExportDefaultDeclaration')&&statement.declaration)statement=statement.declaration;
      if(statement.type==='FunctionDeclaration'||statement.type==='ClassDeclaration'){if(statement.id)scope.declare(statement.id.name,false);}
      else if(statement.type==='ImportDeclaration')for(const specifier of statement.specifiers)scope.declare(specifier.local.name,false);
      else if(statement.type==='VariableDeclaration'&&statement.kind!=='var')
        for(const declarator of statement.declarations)pattern(declarator.id,scope,initial(declarator,scope),{report:false});
    }
  };
  // var names exist throughout their function.
  const hoistVars=(node,scope)=>{
    if(node.type==='VariableDeclaration'&&node.kind==='var')
      for(const declarator of node.declarations)pattern(declarator.id,scope,initial(declarator,scope),{report:false});
    for(const child of children(node))if(!FUNCTIONS.has(child.type))hoistVars(child,scope);
  };
  const block=(statements,scope)=>{hoist(statements,scope);for(const statement of statements)visit(statement,scope);};

  function visit(node,scope){
    switch(node.type){
      case 'FunctionDeclaration':case 'FunctionExpression':case 'ArrowFunctionExpression':{
        const inner=new Scope(scope);
        if(node.type==='FunctionExpression'&&node.id)inner.declare(node.id.name,false);
        for(const parameter of node.params)pattern(parameter,inner,null,{parameter:true});
        for(const parameter of node.params)patternExpressions(parameter,inner);
        if(node.body.type==='BlockStatement'){hoistVars(node.body,inner);block(node.body.body,inner);}
        else visit(node.body,inner);
        return;
      }
      case 'BlockStatement':case 'StaticBlock':block(node.body,new Scope(scope));return;
      case 'SwitchStatement':{
        visit(node.discriminant,scope);
        const inner=new Scope(scope);hoist(node.cases.flatMap(entry=>entry.consequent),inner);
        for(const entry of node.cases){if(entry.test)visit(entry.test,inner);for(const statement of entry.consequent)visit(statement,inner);}
        return;
      }
      case 'ForStatement':case 'ForInStatement':case 'ForOfStatement':{
        const inner=new Scope(scope),head=node.type==='ForStatement'?node.init:node.left;
        if(head?.type==='VariableDeclaration')hoist([head],inner);
        for(const child of children(node))visit(child,inner);
        return;
      }
      case 'CatchClause':{
        const inner=new Scope(scope);
        if(node.param){pattern(node.param,inner,null,{report:false});patternExpressions(node.param,inner);}
        visit(node.body,inner);
        return;
      }
      case 'ClassDeclaration':case 'ClassExpression':{
        const inner=new Scope(scope);
        if(node.type==='ClassExpression'&&node.id)inner.declare(node.id.name,false);
        if(node.superClass)visit(node.superClass,scope);
        visit(node.body,inner);
        return;
      }
      case 'VariableDeclaration':
        // The names were declared when their block or function was entered; here the members are reported.
        for(const declarator of node.declarations){
          const value=initial(declarator,scope);
          pattern(declarator.id,scope,value,{declare:false});
          patternExpressions(declarator.id,scope);
          if(declarator.init&&!value?.length)visit(declarator.init,scope);
        }
        return;
      case 'AssignmentExpression':{
        const value=node.left.type==='ObjectPattern'?resolve(node.right,scope):null;
        if(!value)break;
        pattern(node.left,scope,value.path,{declare:false});
        patternExpressions(node.left,scope);
        return;
      }
      case 'MemberExpression':{
        const value=resolve(node,scope);
        if(value){emit(value.path,value.root);return;}
        visit(node.object,scope);
        if(node.computed)visit(node.property,scope);
        return;
      }
    }
    for(const child of children(node))visit(child,scope);
  }
  const top=new Scope(null);
  hoistVars(program,top);block(program.body,top);
  return chains;
}

/**
 * Files whose uses of the host are checked. In experiments/ a name that holds
 * the host is the Workbench host, so every group it is asked for must exist.
 * Elsewhere `host` names many other things, so only chains that start with a
 * host group are checked.
 */
export function listConsumerFiles(root){
  const code=file=>/\.m?js$/.test(file)&&!/\.bundle\.m?js$/.test(file);
  const hostDirectory=path.join(root,HOST_DIRECTORY)+path.sep;
  return [
    ...walk(path.join(root,'experiments'),code).map(file=>({file,strict:true})),
    ...walk(path.join(root,'src'),file=>code(file)&&!file.startsWith(hostDirectory)).map(file=>({file,strict:false})),
    ...walk(path.join(root,'tests','fixtures'),code).map(file=>({file,strict:false})),
  ].sort((a,b)=>a.file<b.file?-1:1);
}

/** Resolves one chain against declared member paths ('scene.open', 'fire.coverage.read'). */
export function resolveChain(segments,memberPaths,{strict=false}={}){
  const groups=new Set([...memberPaths].map(member=>member.split('.')[0]));
  const [group]=segments;
  if(!groups.has(group)){
    if(!strict||OTHER_SHELL_MEMBERS.has(group))return {state:'not-host'};
    return {state:'unresolved',path:group,reason:`${group} is not a host group`};
  }
  let prefix=group;
  for(const segment of segments.slice(1)){
    prefix+='.'+segment;
    if(memberPaths.has(prefix))return {state:'resolved',path:prefix};
    if(![...memberPaths].some(member=>member.startsWith(prefix+'.')))return {state:'unresolved',path:prefix,reason:`the host has no ${prefix}`};
  }
  return {state:'passed-along',path:prefix};
}

export function checkUses(root,memberPaths,{acorn=loadAcorn()}={}){
  const unresolved=[],passedAlong=[],unparsed=[];let checked=0,files=0;
  for(const {file,strict} of listConsumerFiles(root)){
    let chains;
    try{chains=findHostChains(fs.readFileSync(file,'utf8'),{acorn});}
    catch(error){unparsed.push({file:relative(root,file),error:error.message});continue;}
    let any=false;
    for(const {segments,line} of chains){
      const result=resolveChain(segments,memberPaths,{strict});
      if(result.state==='not-host')continue;
      any=true;checked++;
      const where={file:relative(root,file),line,chain:'host.'+segments.join('.')};
      if(result.state==='unresolved')unresolved.push({...where,reason:result.reason});
      else if(result.state==='passed-along')passedAlong.push({...where,path:result.path});
    }
    if(any)files++;
  }
  return {checked,files,unresolved,passedAlong,unparsed};
}

const DOCS='docs/workbench-common-main.md, "Adding a host capability"';
const WIRING_DOCS='docs/workbench-common-main.md, "Adding a step at the entry"';
const STEPS_DOCS='docs/workbench-common-main.md, "Adding a step to the scene start"';
const stepList=steps=>steps.map(step=>step.length>160?step.slice(0,160)+' …':step).join(' | ');
const listed=files=>files.length?files.join(' and '):'a capability file';

/** One line per problem: the file, the member or binding, and what to do about it. */
export function warningsFor(report){
  const lines=[],say=(what,remedy)=>lines.push(oneLine(`Workbench host: ${what}. Remedy: ${remedy}`));
  const {composition,bindings,uses,wiring}=report;
  if(wiring&&!wiring.ok)lines.push(oneLine(`${wiring.error}. Remedy: correct the file the message names (${WIRING_DOCS}). Until then the page cannot wire its entry and experiments do not open.`));
  if(!composition.ok)say(`the capability files in ${HOST_DIRECTORY} do not compose: ${composition.error}`,'correct the file the message names. Until then the page cannot build its host and experiments do not open.');
  if(bindings.error)say(`the page bindings could not be checked: ${bindings.error}`,'restore the page module in index.html, or bring tools/workbench-host-check.mjs up to date if the page module has moved.');
  for(const problem of bindings.problems??[]){
    const files=listed(problem.sources??[]),{name}=problem;
    if(problem.kind==='undeclared')say(`${files} names the page binding ${name}, which the page module does not declare at its top level`,`name a binding the page module declares at its top level, or import what the file uses from src/ instead of reaching into the page (${DOCS}).`);
    else if(problem.kind==='unwritable'&&problem.provider==='browser')say(`${files} lists ${name} in writes, but the browser provides ${name} and it cannot be assigned`,`take ${name} out of writes and set a property on it instead.`);
    else if(problem.kind==='unwritable'&&problem.provider==='import')say(`${files} lists ${name} in writes, but the page imports it from ${problem.from}, and only that module can assign it`,`take ${name} out of writes, and import and call the function that module exports for changing it; add one there if it has none (${DOCS}).`);
    else if(problem.kind==='unwritable')say(`${files} lists ${name} in writes, but the page declares it as a constant`,`take ${name} out of writes and change what it holds through its own methods, or declare it with let in the page.`);
    else if(problem.kind==='shadowed')say(`${files} names the page binding ${name}, which the page's ${PAGE_BINDER} cannot reach (${problem.reason})`,`rename what ${PAGE_BINDER} declares for itself in index.html so that it cannot match a page binding.`);
    else if(problem.kind==='binder')say(`index.html has no ${PAGE_BINDER} function at the top level of the page module, so capability files cannot reach page bindings`,`restore the function beside installOwnerWorkbenchEntry, or bring tools/workbench-host-check.mjs up to date if the bridge to the page has gone.`);
    else say(`the page module could not be read as a module: ${problem.message}`,'correct the page module in index.html.');
  }
  for(const {name,from,sources} of bindings.imported??[])say(`${listed(sources)} names the page binding ${name}, which the page itself imports from ${from}`,`import it in the file from the same place and take it out of needs; page bindings are for names the page module declares (${DOCS}).`);
  for(const [hook,files] of Object.entries(wiring?.hooks??{}))if(FIRST_ANSWER_HOOKS.has(hook)&&files.length>1)
    lines.push(oneLine(`Workbench wiring: ${files.slice(0,-1).join(', ')} and ${files.at(-1)} ${files.length>2?'all':'both'} answer ${hook}, which uses the first answer that is set, so ${files[0]} is asked first because of its name. Remedy: if that is not the order wanted, rename a file; if it is, the files' owners say so in ${WIRING_DOCS}.`));
  const own=report.entry?.own??[];
  if(own.length)lines.push(oneLine(`Workbench entry: ${ENTRY_FUNCTION} in index.html has ${own.length===1?'a step':own.length+' steps'} of its own: ${stepList(own)}. Remedy: put the step in a file in ${WIRING_DIRECTORY}/, or the capability in one in ${HOST_DIRECTORY}/, and leave the function as it is on main (${WIRING_DOCS}). If the function itself is meant to change, change ENTRY_STATEMENTS in tools/workbench-host-check.mjs with it.`));
  for(const error of report.steps?.errors??[])lines.push(oneLine(`${error}. Remedy: correct the file the message names (${STEPS_DOCS}). Until then the page starts without that file's steps.`));
  const {missing=[],added=[],options=[],shorter=false,base}=report.scene??{},steps=[...added,...options];
  if(missing.length)lines.push(oneLine(`Scene start: initScene in index.html does not run the step files in ${STEPS_DIRECTORY}: it has no ${missing.join(' | ')}. Remedy: take the lines main has for it; until then what those files add is missing from the page (${STEPS_DOCS}).`));
  if(steps.length&&!shorter)lines.push(oneLine(`Scene start: initScene in index.html has ${steps.length===1?'a step':steps.length+' steps'} this branch added since its merge-base with main ${base.slice(0,8)}: ${stepList(steps)}. Remedy: put ${steps.length===1?'it in a file':'them in files'} in ${STEPS_DIRECTORY}/, which adds to the scene host or runs when the editor is built, and leave the function as it is on main (${STEPS_DOCS}). A step that has to run in the middle of the function stays there; this line is then only a count.`));
  for(const use of uses.unresolved??[])say(`${use.file}:${use.line} uses ${use.chain}: ${use.reason}`,`use a member that a file in ${HOST_DIRECTORY} provides, or add a capability file that provides it (${DOCS}). If this is not the Workbench host, give the variable another name.`);
  for(const entry of uses.unparsed??[])say(`${entry.file} could not be parsed, so its uses of the host are not checked: ${entry.error}`,'correct the syntax, or bring the parser in tools/workbench-host-check.mjs up to date if the syntax is newer than it knows.');
  return lines;
}

export async function checkWorkbenchHost({root,transform,acorn=loadAcorn()}={}){
  const report={schema:'kaminos.workbench-host-check.v1',root,ok:false,composition:{ok:false},bindings:{ok:false},bridge:{count:0,names:[]},windowNames:{count:0,names:[]},uses:{ok:false},wiring:{ok:false},entry:{found:false,own:[]},steps:{ok:false},scene:{found:false,missing:[],unavailable:'the page module could not be read'},warnings:[]};
  const wired=await checkWiringFromCheckout(root);report.wiring=wired.wiring;
  const stepped=await checkStepsFromCheckout(root);report.steps=stepped.steps;
  // A file that cannot be read has already failed its own check by name.
  const text=file=>{try{return fs.readFileSync(path.join(root,file),'utf8');}catch{return '';}};
  const assigned=[...new Set([...listWiringModules(root),...listSceneSteps(root)].flatMap(file=>assignedWindowNames(text(file))))].sort();
  // A page that cannot be read or parsed is reported with the page bindings below.
  try{
    const pageModule=readPageModule(root);report.entry=entryStepsInPage(pageModule,{acorn});
    report.scene=sceneStepsInCheckout(root,{acorn,readPageModule:pageModuleIn,pageModule});
  }catch{}
  report.windowNames={count:assigned.length,names:assigned};
  let composed;
  try{
    composed=await composeFromCheckout(root);
    const members=Object.keys(composed.members).sort();
    report.composition={ok:true,modules:composed.contributions.map(c=>c.source),members:members.length,
      pageOnly:members.filter(member=>composed.members[member].pageOnly!==false).length,
      groups:[...new Set(members.map(member=>member.split('.')[0]))]};
  }catch(error){report.composition={ok:false,error:error.message};report.warnings=warningsFor(report);return report;}
  // An entry of a wiring or step file's needs or writes that could not name a binding has already failed that file's
  // check. It is left out here, so that the page is not blamed for it and the file's other names are still checked.
  const bindable=list=>Array.isArray(list)?list.filter(isBindingName):[];
  const reaching=[...composed.contributions,...[...wired.contributions,...stepped.contributions].map(({source,module})=>({source,module:{needs:bindable(module.needs),writes:bindable(module.writes)}}))];
  const named=[...new Set(reaching.flatMap(c=>[...(c.module.needs??[]),...(c.module.writes??[])]))].sort();
  report.bridge={count:named.length,names:named};
  try{
    const {problems,imported,probed,binder}=await pageBindingProblems({pageModule:readPageModule(root),contributions:reaching,transform,acorn});
    report.bindings={ok:!problems.length,names:named.length,probed,binder,problems,imported};
  }catch(error){report.bindings={ok:false,names:named.length,probed:0,error:error.message,problems:[]};}
  const uses=checkUses(root,new Set(Object.keys(composed.members)),{acorn});
  report.uses={ok:!uses.unresolved.length&&!uses.unparsed.length,...uses};
  report.ok=report.composition.ok&&report.bindings.ok&&report.uses.ok&&report.wiring.ok&&report.steps.ok;
  report.warnings=warningsFor(report);
  return report;
}

function sceneLine({unavailable,added=[],options=[],shorter,base}){
  if(unavailable)return `not compared: ${unavailable}`;
  const own=[...added,...options],at=`its merge-base with main ${base.slice(0,8)}`;
  return own.length&&shorter?`initScene is shorter than at ${at}; what this branch wrote in it: ${own.join(' | ')}`:`${own.length} ${own.length===1?'step':'steps'} added to initScene since ${at}`;
}

export function formatReport(report){
  const lines=[];
  const {composition,bindings,bridge,uses,wiring,steps,scene,windowNames}=report;
  const files=n=>`${n} ${n===1?'file':'files'}`,hookLines=hooks=>Object.entries(hooks??{}).filter(([,sources])=>sources.length>1).map(([hook,sources])=>`  ${hook} runs ${sources.join(', then ')}`);
  const sound=(name,{files:sources,hooks},none)=>{const taken=Object.entries(hooks).map(([hook,takers])=>`${hook} ${takers.length}`);
    return `${name}  OK  `+(!sources.length?none:files(sources.length)+(taken.length?': '+taken.join(', '):', no hooks'));};
  const wiringLine=wiring.ok?sound('wiring',wiring,'no wiring files'):`wiring  FAILED  ${wiring.error}`;
  lines.push(composition.ok?`composition  OK  ${composition.modules.length} modules, ${composition.members} members in ${composition.groups.length} groups (${composition.pageOnly} page-only)`:`composition  FAILED  ${composition.error}`);
  if(composition.ok){
    lines.push(bindings.ok?`page bindings  OK  ${bindings.names} names resolve in the page module and through its ${PAGE_BINDER}`:`page bindings  FAILED  ${bindings.error??bindings.problems.length+' problem(s)'}`);
    lines.push(`page bridge  ${bridge.count} distinct page ${bridge.count===1?'binding is':'bindings are'} reached by name through needs and writes`);
    const problems=uses.unresolved.length+uses.unparsed.length;
    lines.push(uses.ok?`uses  OK  ${uses.checked} host chains in ${uses.files} files resolve`:uses.unresolved.length?`uses  FAILED  ${uses.unresolved.length} of ${uses.checked} host chains do not resolve`:`uses  FAILED  ${problems} file(s) could not be parsed`);
    if(uses.passedAlong.length)lines.push(`  ${uses.passedAlong.length} place(s) hand a whole group or namespace on, so its members are not followed: ${[...new Set(uses.passedAlong.map(use=>use.file))].join(', ')}`);
  }
  lines.push(wiringLine);
  lines.push(...hookLines(wiring.hooks));
  lines.push(steps.ok?sound('scene steps',steps,'no step files'):`scene steps  FAILED  ${files(steps.errors?.length??0)} cannot take part`,...hookLines(steps.hooks));
  lines.push('scene start  '+sceneLine(scene));
  lines.push(`window names  ${windowNames.count} assigned from wiring and step files${windowNames.count?': '+windowNames.names.join(', '):''}`);
  for(const warning of report.warnings)lines.push('  '+warning);
  lines.push(report.ok?'OK':'FAILED');
  return lines.join('\n');
}

const invokedAsMain=(()=>{try{return Boolean(process.argv[1])&&fs.realpathSync(fileURLToPath(import.meta.url))===fs.realpathSync(path.resolve(process.argv[1]));}catch{return false;}})();
if(invokedAsMain){
  const args=process.argv.slice(2);let root=null,json=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--repo-root')root=args[++i];
    else if(args[i]==='--json')json=true;
    else{console.error(`unknown argument ${args[i]}; usage: node tools/workbench-host-check.mjs --repo-root <checkout> [--json]`);process.exit(2);}
  }
  if(!root){console.error('--repo-root is required; from the checkout, pass --repo-root "$PWD"');process.exit(2);}
  const parserPath=process.env.KAMINOS_UNRESOLVED_ACORN_MODULE||ACORN_INTERNAL_PATH;
  let acorn=null,loadError=null;
  try{acorn=createRequire(import.meta.url)(parserPath);}catch(error){loadError=error;}
  if(!acorn&&!process.execArgv.includes('--expose-internals')){
    // Run once more under the flag that exposes Node's own Acorn; nothing else changes.
    const child=spawnSync(process.execPath,['--expose-internals',...process.execArgv,...process.argv.slice(1)],{stdio:'inherit'});
    process.exit(child.status??1);
  }
  if(!acorn){console.error(`parser unavailable: Node ${process.version} does not provide ${parserPath} even with --expose-internals (${loadError?.message?.split('\n')[0]})`);process.exit(3);}
  const report=await checkWorkbenchHost({root:path.resolve(root),acorn});
  console.log(json?JSON.stringify(report,null,2):formatReport(report));
  process.exit(report.ok?0:1);
}

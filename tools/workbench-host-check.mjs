#!/usr/bin/env node
// Checks the Workbench host against the code on both sides of it.
//
//   node tools/workbench-host-check.mjs --repo-root "$PWD" [--json]
//
// 1. Composition: every src/workbench-host/**/*.host.mjs loads and composes
//    into one host, with no member provided twice, undeclared or missing.
// 2. Page bindings: every binding a capability module names in `needs` or
//    `writes` is declared at the top level of the page module, and the ones
//    it writes can be assigned.
// 3. Uses: every `host.<group>.<member>` written in experiments/, src/ and
//    tests/fixtures/ names a member the composed host has.
//
// Exit 0 when all three hold, 1 when any does not, 2 on bad arguments.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {composeWorkbenchHost,workbenchHostMembers} from '../src/workbench-host/compose.mjs';

export const HOST_DIRECTORY='src/workbench-host';
/** Names a capability may read that the browser provides, not the page module. */
export const PAGE_GLOBALS=new Set(['window','document']);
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

export function listHostModules(root){
  return walk(path.join(root,HOST_DIRECTORY),file=>file.endsWith('.host.mjs')).map(file=>relative(root,file)).sort();
}

export async function loadHostContributions(root){
  const contributions=[];
  for(const source of listHostModules(root))contributions.push({source,module:await import(pathToFileURL(path.join(root,source)).href)});
  return contributions;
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
  const html=fs.readFileSync(path.join(root,page),'utf8');
  const template=html.indexOf('<template id="kaminos-legacy-page-module">');
  if(template<0)throw Error(`${page}: the page module template was not found`);
  const open=html.indexOf('>',html.indexOf('<script',template))+1,close=html.indexOf('</script>',open);
  if(open<=0||close<0)throw Error(`${page}: the page module script was not found`);
  return html.slice(open,close);
}

/**
 * Which named bindings does the page module not declare, or not allow writing?
 * esbuild resolves the names the way the browser will: `export {name}` fails
 * for a name the module does not declare at its top level, and it warns that
 * an assignment to a constant or an import will throw.
 */
export async function pageBindingProblems({pageModule,contributions,transform}){
  transform??=(await import('esbuild')).transform;
  const readers=new Map(),writers=new Map();
  for(const {source,module} of contributions){
    for(const name of module.needs??[]){if(!readers.has(name))readers.set(name,[]);readers.get(name).push(source);}
    for(const name of module.writes??[]){if(!writers.has(name))writers.set(name,[]);writers.get(name).push(source);}
  }
  const names=[...new Set([...readers.keys(),...writers.keys()])].filter(name=>!PAGE_GLOBALS.has(name)).sort();
  // Returns what esbuild objects to: errors, and warnings that say the code will throw.
  const probe=async code=>{
    try{return (await transform(code,{loader:'js',format:'esm',logLevel:'silent'})).warnings.map(w=>w.text).filter(text=>/will throw/.test(text));}
    catch(error){if(!error.errors)throw error;return error.errors.map(e=>e.text);}
  };
  const problems=[];
  const undeclared=new Set();
  for(const text of await probe(pageModule+'\nexport {'+names.map((name,i)=>`${name} as __needs_${i}`).join(',')+'};\n')){
    const match=/^"([^"]+)" is not declared in this file$/.exec(text);
    if(match)undeclared.add(match[1]);else problems.push({kind:'page-module',message:text});
  }
  for(const name of names)if(undeclared.has(name))problems.push({kind:'undeclared',name,sources:[...(readers.get(name)??[]),...(writers.get(name)??[])],message:`the page module does not declare ${name}`});
  for(const [name,sources] of writers){
    if(undeclared.has(name)||PAGE_GLOBALS.has(name))continue;
    const errors=await probe(pageModule+`\n${name}=${name};\n`);
    if(errors.length)problems.push({kind:'unwritable',name,sources,message:`the page module does not allow assigning ${name}: ${errors[0]}`});
  }
  return problems;
}

const CHAIN=/(?<![.\w$\-/])host((?:\s*\??\.\s*[A-Za-z_$][\w$]*)+)/g;
const LOCAL_HOST=/\b(?:let|const|var)\b[^;\n]*?(?<![.\w$])host\s*=(?!=)/;
const DESTRUCTURED=/\{([^{}]*)\}\s*=\s*host\b(?!\s*\??[.\w$(])/g;

/** Every member chain rooted at an identifier named `host`, with where it is. */
export function findHostChains(text){
  const chains=[];
  for(const match of text.matchAll(CHAIN)){
    const segments=match[1].replace(/\s+/g,'').split(/\??\./).filter(Boolean);
    chains.push({segments,line:text.slice(0,match.index).split('\n').length});
  }
  return chains;
}

/**
 * Files whose `host` chains are checked. In experiments/ the identifier is the
 * Workbench host unless the file declares its own `host` variable, so there
 * every first segment must be a host group. Elsewhere `host` names many other
 * things, so only chains that start with a host group are checked.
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

export function checkUses(root,memberPaths){
  const unresolved=[],passedAlong=[];let checked=0,files=0;
  for(const {file,strict} of listConsumerFiles(root)){
    const text=fs.readFileSync(file,'utf8');
    const ownsHost=strict&&LOCAL_HOST.test(text);
    let any=false;
    for(const {segments,line} of findHostChains(text)){
      const result=resolveChain(segments,memberPaths,{strict:strict&&!ownsHost});
      if(result.state==='not-host')continue;
      any=true;checked++;
      const where={file:relative(root,file),line,chain:'host.'+segments.join('.')};
      if(result.state==='unresolved')unresolved.push({...where,reason:result.reason});
      else if(result.state==='passed-along')passedAlong.push({...where,path:result.path});
    }
    // `const {scene}=host` hands whole groups on under other names; report it rather than guess at their uses.
    for(const match of text.matchAll(DESTRUCTURED)){
      const line=text.slice(0,match.index).split('\n').length;
      for(const name of match[1].split(',').map(part=>part.split(':')[0].trim()).filter(Boolean)){
        const result=resolveChain([name],memberPaths,{strict:strict&&!ownsHost});
        if(result.state==='not-host')continue;
        any=true;checked++;
        const where={file:relative(root,file),line,chain:'{'+name+'}=host'};
        if(result.state==='unresolved')unresolved.push({...where,reason:result.reason});else passedAlong.push({...where,path:result.path});
      }
    }
    if(any)files++;
  }
  return {checked,files,unresolved,passedAlong};
}

export async function checkWorkbenchHost({root,transform}={}){
  const report={schema:'kaminos.workbench-host-check.v1',root,ok:false,composition:{ok:false},bindings:{ok:false},uses:{ok:false}};
  let composed;
  try{
    composed=await composeFromCheckout(root);
    const members=Object.keys(composed.members).sort();
    report.composition={ok:true,modules:composed.contributions.map(c=>c.source),members:members.length,
      pageOnly:members.filter(member=>composed.members[member].pageOnly!==false).length,
      groups:[...new Set(members.map(member=>member.split('.')[0]))]};
  }catch(error){report.composition={ok:false,error:error.message};return report;}
  try{
    const problems=await pageBindingProblems({pageModule:readPageModule(root),contributions:composed.contributions,transform});
    const names=new Set(composed.contributions.flatMap(c=>[...(c.module.needs??[]),...(c.module.writes??[])]));
    report.bindings={ok:!problems.length,names:names.size,problems};
  }catch(error){report.bindings={ok:false,error:error.message,problems:[]};}
  const uses=checkUses(root,new Set(Object.keys(composed.members)));
  report.uses={ok:!uses.unresolved.length,...uses};
  report.ok=report.composition.ok&&report.bindings.ok&&report.uses.ok;
  return report;
}

export function formatReport(report){
  const lines=[];
  const {composition,bindings,uses}=report;
  lines.push(composition.ok?`composition  OK  ${composition.modules.length} modules, ${composition.members} members in ${composition.groups.length} groups (${composition.pageOnly} page-only)`:`composition  FAILED  ${composition.error}`);
  if(composition.ok){
    lines.push(bindings.ok?`page bindings  OK  ${bindings.names} names resolve in the page module`:`page bindings  FAILED  ${bindings.error??bindings.problems.length+' problem(s)'}`);
    for(const problem of bindings.problems??[])lines.push(`  ${problem.message}${problem.sources?' (needed by '+problem.sources.join(', ')+')':''}`);
    lines.push(uses.ok?`uses  OK  ${uses.checked} host chains in ${uses.files} files resolve`:`uses  FAILED  ${uses.unresolved.length} of ${uses.checked} host chains do not resolve`);
    for(const use of uses.unresolved)lines.push(`  ${use.file}:${use.line}  ${use.chain}  — ${use.reason}`);
    if(uses.passedAlong.length)lines.push(`  ${uses.passedAlong.length} place(s) hand a whole group or namespace on, so its members are not followed: ${[...new Set(uses.passedAlong.map(use=>use.file))].join(', ')}`);
  }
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
  const report=await checkWorkbenchHost({root:path.resolve(root)});
  console.log(json?JSON.stringify(report,null,2):formatReport(report));
  process.exit(report.ok?0:1);
}

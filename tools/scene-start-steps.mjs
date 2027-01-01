// What a branch adds to initScene in index.html itself, for tools/workbench-host-check.mjs.
//
// initScene has its steps written inline and many branches add to it, so there
// is no list of what it may hold. It is compared with the same function at the
// branch's merge-base with main, statement by statement and as code: spacing
// and comments do not count. Counted are
//
//   - statements at the top level of the function that the merge-base does not
//     have. One that changed is told from one that was added by what it
//     declares, assigns or calls, so an edited step is not a new one;
//   - what is done after each edit, undo and redo, in the same way: the
//     statements of `settled` in the options of installScenePlacementTools;
//   - commands given to installCommandSearch under an id it is not given there;
//   - options given to createWorkbenchSceneHost that the merge-base does not
//     give it, or gives it differently.
//
// Each of these is something a step file can do. An edit anywhere else inside a
// statement that was there is not reported.
//
// Not counted are the statements that run the step files, and a call that only
// hands a value over to a module of src/workbench-state/. A branch that leaves
// the function shorter than it found it is moving code out, which is what the
// page is meant to do, so what it writes in its place is listed and not warned
// about. Shorter is by the number of tokens.
import {spawnSync} from 'node:child_process';
import {mergeBaseWithMain} from './page-debt.mjs';

const SCENE_FUNCTION='initScene',HOST='createWorkbenchSceneHost',EDITS='installScenePlacementTools',SEARCH='installCommandSearch',STATE=/^\.\/src\/workbench-state\//;
/** The lines through which initScene runs src/scene-steps/*.step.mjs. The third is around the scene host's options. */
export const STEP_RUNNERS=[
  'const sceneSteps=await loadSceneSteps({bind:workbenchHostBinding,failed:error=>{console.error(error);setInfo(error.message);}});',
  'sceneSteps.built();',
];
const STEP_OPTIONS='sceneSteps.sceneHost';
const PARSE={ecmaVersion:'latest',sourceType:'module'};
const oneLine=text=>text.replace(/\s+/g,' ').trim();

const childrenOf=node=>Object.entries(node).flatMap(([key,value])=>key==='type'?[]:Array.isArray(value)?value.filter(item=>typeof item?.type==='string'):typeof value?.type==='string'?[value]:[]);
const findAll=(node,wanted,found=[])=>{if(wanted(node))found.push(node);for(const child of childrenOf(node))findAll(child,wanted,found);return found;};
const find=(node,wanted)=>findAll(node,wanted)[0]??null;
const calls=name=>node=>node.type==='CallExpression'&&node.callee.type==='Identifier'&&node.callee.name===name;
const bare=node=>{while(node&&['AwaitExpression','ChainExpression','ParenthesizedExpression'].includes(node.type))node=node.argument??node.expression;return node;};

/** initScene in one page module, as code: null when the page module has no such function. */
function sceneStart(pageModule,acorn){
  const program=acorn.parse(pageModule,PARSE);
  const scene=program.body.find(node=>node.type==='FunctionDeclaration'&&node.id?.name===SCENE_FUNCTION);
  if(!scene)return null;
  const tokens=text=>[...acorn.tokenizer(text,{...PARSE,allowAwaitOutsideFunction:true,allowReturnOutsideFunction:true})].map(token=>text.slice(token.start,token.end));
  const code=text=>tokens(text).join(' ').replace(/ ;$/,''),text=node=>pageModule.slice(node.start,node.end);
  const setters=new Set(program.body.filter(node=>node.type==='ImportDeclaration'&&STATE.test(node.source.value)).flatMap(node=>node.specifiers.map(({local})=>local.name)));
  const handsOver=node=>{
    if(node.type==='IfStatement')return !node.alternate&&handsOver(node.consequent);
    if(node.type==='BlockStatement')return node.body.length>0&&node.body.every(handsOver);
    let call=node.type==='ExpressionStatement'?bare(node.expression):null;
    if(call?.type==='LogicalExpression')call=bare(call.right);
    return call?.type==='CallExpression'&&call.callee.type==='Identifier'&&setters.has(call.callee.name);
  };
  // What a statement is about, which stays the same when it is edited.
  const about=node=>{
    if(node.type==='VariableDeclaration')return 'declares '+node.declarations.map(({id})=>code(text(id))).join(', ');
    if(node.type==='FunctionDeclaration'||node.type==='ClassDeclaration')return 'declares '+node.id.name;
    const expression=node.type==='ExpressionStatement'?bare(node.expression):null;
    if(expression?.type==='AssignmentExpression')return 'assigns '+code(text(expression.left));
    if(expression?.type==='CallExpression'){
      // Two listeners on one target are two steps, so what a call names first is part of what it is about.
      const [first]=expression.arguments;
      return 'calls '+code(text(expression.callee))+(first?.type==='Literal'?' '+first.raw:'');
    }
    return node.type;
  };
  const steps=(nodes,label='')=>nodes.map(node=>({code:code(text(node)),about:about(node),skip:handsOver(node),text:label+oneLine(text(node))}));
  const option=(install,name)=>find(scene.body,calls(install))?.arguments[0]?.properties?.find(property=>property.key?.name===name)?.value??null;
  const settled=option(EDITS,'settled')?.body,commands=option(SEARCH,'commands');
  const statements=steps(scene.body.body),runs=new Set(STEP_RUNNERS.map(code));
  for(const statement of statements)if(runs.has(statement.code))statement.skip=true;
  // The same kind of thing is compared with its own kind: [statements, what follows an edit, commands].
  const kinds=[statements,steps(settled?.type==='BlockStatement'?settled.body:[],'settled: '),
    (commands?findAll(commands,calls('command')):[]).map(node=>({code:code(text(node.arguments[0]??node)),about:'command',skip:false,text:oneLine(text(node))}))];
  const host=find(scene.body,calls(HOST)),given=host?.arguments[0]??null;
  const options=given&&find(given,node=>node.type==='ObjectExpression');
  return {length:tokens(text(scene)).length,kinds,host:host&&{
    throughSteps:given?.type==='CallExpression'&&code(text(given.callee))===code(STEP_OPTIONS),
    options:new Map((options?.properties??[]).map(property=>[property.key&&!property.computed?String(property.key.name??property.key.value):code(text(property)),{code:code(text(property)),text:oneLine(text(property))}])),
  },missing:[...runs].flatMap((run,i)=>statements.some(statement=>statement.code===run)?[]:[STEP_RUNNERS[i]])};
}

/** The steps of `now` that `was` does not have, leaving out those that are an edit of one that is gone from it. */
function beyond(was,now){
  // A step both have, as often as both have it, is neither added nor gone.
  const left=new Map(),edited=new Map();
  for(const {code} of was)left.set(code,(left.get(code)??0)+1);
  const take=(counts,key)=>{const n=counts.get(key)??0;if(n)counts.set(key,n-1);return n>0;};
  const fresh=now.filter(({code})=>!take(left,code));
  for(const {code,about} of was)if(take(left,code))edited.set(about,(edited.get(about)??0)+1);
  return fresh.filter(({about})=>!take(edited,about)).filter(({skip})=>!skip).map(({text})=>text);
}

/**
 * Compares two page modules. Returns {found, missing, added, options,
 * shorter}: `found` is whether `page` has the function, `missing` what it
 * lacks of the lines that run the step files, `added` and `options` what it
 * has beyond `base`, as written, and `shorter` whether it is shorter than
 * there. Where nothing could be compared the last three are absent, and
 * `unavailable` says why.
 */
export function sceneStepsInPage(page,base,{acorn}){
  const now=sceneStart(page,acorn);
  if(!now)return {found:false,missing:[],unavailable:`index.html has no ${SCENE_FUNCTION}`};
  const missing=[...now.missing];
  if(now.host&&!now.host.throughSteps)missing.push(`${HOST}(${STEP_OPTIONS}({…}))`);
  if(base===undefined)return {found:true,missing};
  const was=sceneStart(base,acorn);
  if(!was)return {found:true,missing,unavailable:`the page there has no ${SCENE_FUNCTION}`};
  const added=now.kinds.flatMap((steps,kind)=>beyond(was.kinds[kind],steps));
  const before=was.host?.options??new Map();
  const options=[...(now.host?.options??[])].filter(([name,{code}])=>before.get(name)?.code!==code).map(([,{text}])=>text);
  return {found:true,missing,added,options,shorter:now.length<was.length};
}

/** sceneStepsInPage for a checkout: its page on disk against index.html at its merge-base with main. */
export function sceneStepsInCheckout(root,{acorn,readPageModule,pageModule}){
  const base=mergeBaseWithMain(root),alone=reason=>({unavailable:reason,...sceneStepsInPage(pageModule,undefined,{acorn})});
  if(!base.sha)return alone(base.unavailable);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(name)));
  const shown=spawnSync('git',['-C',root,'show',`${base.sha}:index.html`],{encoding:'utf8',env,maxBuffer:Infinity});
  const at=`the merge-base with main ${base.sha.slice(0,8)}`;
  if(shown.status!==0)return alone(`index.html at ${at} could not be read: ${oneLine(shown.error?.message??shown.stderr)}`);
  try{return {...sceneStepsInPage(pageModule,readPageModule(shown.stdout),{acorn}),base:base.sha};}
  catch(error){return alone(`the page module at ${at} could not be read: ${oneLine(error.message)}`);}
}

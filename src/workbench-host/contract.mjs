// What a feature may ask of the editor that hosts it.
//
// Every member of the Workbench host is declared by the module that provides
// it, as one of four kinds. Two kinds belong to the page and are not part of
// what a worker editor implements:
//
//   mount      mounts or drives the page's own interface: DOM nodes, inspector
//              panels, the workspace mode
//   live       hands out or accepts live objects: Three objects, a renderer or
//              GPU context, callbacks, promises, textures
//
// Two kinds exchange plain data:
//
//   operation  changes the scene or its settings. It states its object
//              handles, its revision and its disposal, each in words, with
//              'none' when there is none.
//   snapshot   returns plain data read from the scene
//
// An operation or snapshot whose present shape still passes something live
// (a callback in its result, a Three object among its arguments) says so with
// `pageOnly`, so the plain-data part can be told from the part that cannot
// cross to a worker.

const text=value=>typeof value==='string'&&value.trim().length>0;

export const mount=because=>({kind:'mount',pageOnly:because});
export const live=because=>({kind:'live',pageOnly:because});
export const snapshot=(returns,{pageOnly=false}={})=>({kind:'snapshot',returns,pageOnly});
export const operation=(does,{handles,revision,disposal,pageOnly=false}={})=>({kind:'operation',does,handles,revision,disposal,pageOnly});

/** Throws unless the declaration says everything its kind owes. */
export function checkMember(path,declaration){
  const fail=reason=>{throw Error(`Workbench host: ${path} ${reason}`);};
  if(!declaration||typeof declaration!=='object')fail('has no declaration');
  const {kind,pageOnly}=declaration;
  if(kind==='mount'||kind==='live'){if(!text(pageOnly))fail(`is ${kind} and must say what makes it page-only`);}
  else if(kind==='snapshot'){if(!text(declaration.returns))fail('is a snapshot and must say what it returns');}
  else if(kind==='operation'){
    if(!text(declaration.does))fail('is an operation and must say what it does');
    for(const field of ['handles','revision','disposal'])if(!text(declaration[field]))fail(`is an operation and must state its ${field} ('none' when it has none)`);
  }else fail(`has unknown kind ${JSON.stringify(kind)}; use mount, live, operation or snapshot`);
  if(pageOnly!==false&&!text(pageOnly))fail('must give pageOnly as a reason or leave it out');
  return declaration;
}

/** True when a worker editor could offer the member as declared. */
export const crossesToWorker=declaration=>declaration.pageOnly===false;

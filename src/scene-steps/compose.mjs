// Adds to the start of the scene from the step files in this directory.
//
// A step file is any `*.step.mjs` file here. It exports
//
//   needs    every page binding its code reads, by name (may be empty)
//   writes   the page bindings its code assigns (optional)
//   hooks    the points of the scene start it takes part in, by name
//   install  page => an object with one function per hook it named
//
// Adding to the scene start is adding a file: the server lists the directory,
// so there is no shared list and no shared line to edit, and initScene in
// index.html stays as it is. A checkout with no step files is an ordinary one.
//
// `page` is the live view of page bindings a capability file gets
// (../workbench-host/compose.mjs): reading a binding not named in `needs`, or
// assigning one not named in `writes`, throws. What the page only imports is
// imported here too, the scene, camera and controls from
// ../workbench-state/stage.mjs among them. `install` runs once, when the
// editor has been built and the scene host is about to be.
//
// The hooks. Within one hook, files run in the order of their names, which
// tools/workbench-host-check.mjs prints wherever a hook has more than one.
//
//   sceneHost(options)  what createWorkbenchSceneHost is about to be given,
//                       frozen. Return the options to add, or to put in place
//                       of one that is there; a replacement may call the one
//                       it replaces. Each file sees what the files before it
//                       returned.
//   built()             once, when the editor, the scene host and the shared
//                       Workbench exist, before the first frame. A promise it
//                       returns is not waited for.
//
// A step that fails does not stop the scene. A file that does not load, is
// not a step file or throws is left out, or its answer is; `failed` is called
// with an error that names it; and the other files still run.
import {checkHookFiles,installHookFiles} from '../workbench-host/hook-files.mjs';

const LABEL='Scene step';
export const SCENE_HOOKS=new Set(['sceneHost','built']);
const STEP_FILES={label:LABEL,place:'the scene start',takes:'(page)',hooks:SCENE_HOOKS};

/** Checks a set of step files without installing any: {files, hooks: {built: [sources], …}}. */
export const checkSceneSteps=contributions=>checkHookFiles(contributions,STEP_FILES);

/**
 * contributions: [{source, module}]. bind: name => {value}, a live accessor
 * for one page binding. failed(error) hears about each file that could not
 * take part, by name.
 *
 * Returns what initScene calls: sceneHost(options), the options to build the
 * scene host from, and built(). The files are installed at the first call.
 */
export function composeSceneSteps({contributions=[],bind,failed}){
  const report=(source,error)=>{
    const message=String(error?.message??error);
    failed(message.startsWith(LABEL+':')?error:Error(`${LABEL}: ${source} failed: ${message}`,{cause:error}));
  };
  let taking=null;
  const install=()=>{
    if(taking)return taking;
    taking=Object.fromEntries([...SCENE_HOOKS].map(name=>[name,[]]));
    // One file at a time, so that one that cannot take part leaves the others as they are.
    for(const file of [...contributions].sort((a,b)=>a.source<b.source?-1:a.source>b.source?1:0))try{
      checkSceneSteps([file]);
      for(const [name,runs] of Object.entries(installHookFiles([file],STEP_FILES,bind)))taking[name].push(...runs);
    }catch(error){report(file.source,error);}
    return taking;
  };
  return {
    sceneHost(options){
      for(const {source,run} of install().sceneHost){
        try{
          const added=run(Object.freeze({...options}));
          if(added==null)continue;
          if(typeof added!=='object')throw Error('sceneHost must return the options it adds');
          options={...options,...added};
        }catch(error){report(source,error);}
      }
      return options;
    },
    built(){
      for(const {source,run} of install().built){
        try{
          const done=run();
          if(typeof done?.then==='function')done.then(undefined,error=>report(source,error));
        }catch(error){report(source,error);}
      }
    },
  };
}

export async function discoverSceneSteps({fetch=globalThis.fetch}={}){
  const response=await fetch('/api/scene-steps',{cache:'no-store'});
  if(!response.ok)throw Error('discovery HTTP '+response.status);
  return (await response.json()).modules;
}

/** Discovers, imports and composes the step files. What cannot be listed or loaded goes to `failed`, and this never rejects. */
export async function loadSceneSteps({bind,failed,discover=discoverSceneSteps,load=url=>import(url)}){
  let urls=[];
  try{
    const listed=await discover();
    if(!Array.isArray(listed))throw Error('discovery did not list step files');
    urls=listed;
  }catch(error){failed(Error(`${LABEL}: the step files could not be listed: ${error.message}`,{cause:error}));}
  const loaded=await Promise.all(urls.map(async source=>{
    try{return {source,module:await load(source)};}
    catch(error){failed(Error(`${LABEL}: ${source} did not load: ${error.message}`,{cause:error}));return null;}
  }));
  return composeSceneSteps({contributions:loaded.filter(Boolean),bind,failed});
}

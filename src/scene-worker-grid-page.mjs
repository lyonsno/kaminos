import {createGridTuningInspector} from './volume-grid-tuning-ui.mjs';
import {GRID_TUNING_FIELDS,gridTuningPlan} from './volume-grid-tuning.mjs';

export function mountWorkerGridEditor({document,host,owner,report}){
 let snapshot=null,opening=false,editor;
 const request=async(op,data={})=>(await owner.page.request(op,data).completion).output;
 async function open(){
  if(opening)return;
  opening=true;
  try{
   const next=await request('fire.grid');
   if(snapshot&&next.generation!==snapshot.generation){editor.dispose();editor.root.remove();editor=create();}
   snapshot=next;editor.open();
  }catch(error){report(error.message);}
  finally{opening=false;}
 }
 function create(){
  return createGridTuningInspector({document,host,read:()=>snapshot?.controls??{},validate:gridTuningPlan,onOpen:open,
   isEnabled:()=>owner.flame.read().active,iterationsOnApply:true,
   async apply(values){
    const expected=Object.fromEntries(GRID_TUNING_FIELDS.map(([key])=>[key,snapshot.controls[key]]));
    try{snapshot=await request('fire.applyGrid',{values,expected,generation:snapshot.generation});}
    catch(error){snapshot=await request('fire.grid');throw error;}
   }});
 }
 editor=create();
 return {dispose(){editor.dispose();editor.root.remove();}};
}

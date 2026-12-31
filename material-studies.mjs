// Workbench owns local changes of experiment. A visit to a different revision
// leaves this document, its camera and any live simulation running in place.
const coast={
 bearing:270,storm:8,mode:'Column identity',
 view:{position:[3.25,2.99,-1.03],target:[1.32,.78,-.07],fov:37,up:[0,1,0]},
};

export function installMaterialStudies({document,root,open,expanded=false}){
 const drawer=document.createElement('details');
 drawer.className='material-studies';
 drawer.innerHTML=`
  <summary>Material studies</summary>
  <button type="button" hidden data-resume></button>
  <button type="button" data-coast><strong>Coastal basalt</strong><span>Wave 8 →</span></button>
  <p>Start here at wave 8. Advance to 9, then 10. Watch the peach ledge under the blue lip.</p>
  <div role="status"></div>
  <form hidden method="post" target="_blank" rel="noopener">
   <label>Published studies<select aria-label="Material study"></select></label>
   <fieldset>
    <select aria-label="Saved setup"></select>
    <strong data-response></strong>
    <p data-tip></p>
    <button type="submit">Open in new tab ↗</button>
   </fieldset>
  </form>`;
 const find=selector=>drawer.querySelector(selector);
 const local=find('[data-coast]'),message=find('[role=status]'),form=find('form');
 const [study,version]=drawer.querySelectorAll('select');
 let entries=[],request=0;
 function showSetup(){
  const entry=entries.find(item=>item.id===study.value);
  const shot=entry.snapshots.find(snapshot=>snapshot.key===version.value);
  form.action='/api/material-experiments/open?'+new URLSearchParams({id:entry.id,key:shot.key,visit:'launch'});
  find('[data-response]').textContent='Setup · '+(shot.response||shot.experiment);
  find('[data-tip]').textContent=shot.tip||'Reopens the published setup on its original revision.';
 }
 function chooseStudy(preferred){
  const actions=find('fieldset');
  actions.hidden=actions.disabled=!study.value;
  if(!study.value){form.removeAttribute('action');return;}
  const {snapshots}=entries.find(item=>item.id===study.value);
  // Named conditions follow the author's order. Older catalogues list history.
  const choices=snapshots.every(s=>s.label)?snapshots:snapshots.slice().reverse();
  version.replaceChildren(...choices.map(({label,revision,key},i)=>
   new Option((label||(i?'Earlier '+(snapshots.length-i):'Latest'))+' · '+revision.slice(0,9),key)));
  if(preferred&&snapshots.some(s=>s.key===preferred))version.value=preferred;
  showSetup();
 }
 study.onchange=()=>{
  chooseStudy();
  message.textContent='';
 };
 version.onchange=showSetup;
 // A user's pinned choice must never turn into a different visit on refresh.
 async function load(){
  const token=++request,id=study.value,key=version.value;
  form.hidden=true;
  message.textContent='Reading published studies…';
  try{
   const response=await fetch('/api/material-experiments',{cache:'no-store'});
   const data=await response.json();
   if(token!==request)return;
   if(!response.ok)throw Error(data.error||'HTTP '+response.status);
   entries=data.entries.reverse();
   study.replaceChildren(...entries.map(entry=>new Option(entry.title,entry.id)));
   if(!entries.length){message.textContent='No published studies here yet.';return;}
   if(id&&entries.some(entry=>entry.id===id))study.value=id;
   const missing=id&&!entries.find(e=>e.id===id)?.snapshots.some(s=>s.key===key);
   if(missing){
    const blank=new Option('Choose a study…','',true,true);
    blank.disabled=true;
    study.prepend(blank);study.value='';
   }
   chooseStudy(key);
   message.textContent=missing?'Previous setup unavailable. Choose another before opening.':'';
   form.hidden=false;

  }catch(error){
   if(token===request)message.textContent='Published studies unavailable. '+error.message;
  }
 }
 drawer.ontoggle=()=>{if(drawer.open)void load();};
 const resume=find('[data-resume]');
 const storageKey='kaminos.workbench.coast.v1';
 const storage=()=>document.defaultView.sessionStorage;
 let previous;
 try{
  previous=JSON.parse(storage().getItem(storageKey));
  if(previous?.storm>=0)showReturn();
 }catch(error){message.textContent='Coast unavailable. '+error.message;}
 function showReturn(){
  resume.textContent='Resume coast · Wave '+previous.storm;
  resume.hidden=false;
 }
 async function visitCoast(inputs){
  local.disabled=resume.disabled=true;
  try{
   await open('grist-basalt-front',structuredClone(inputs));
   drawer.open=false;
  }catch(error){message.textContent=error.message;}
  finally{local.disabled=resume.disabled=false;}
 }
 local.onclick=()=>visitCoast(coast);
 resume.onclick=()=>visitCoast(previous);
 root.prepend(drawer);
 drawer.open=expanded;
 return {
  beforeClose(study){
   if(study.id!=='grist-basalt-front')return;
   const snapshot=study.snapshotInputs();
   storage().setItem(storageKey,JSON.stringify(snapshot));
   previous=snapshot;
   showReturn();
  },
  mounted(study){
   if(study.id==='grist-basalt-front')resume.hidden=true;
  },
 };
}

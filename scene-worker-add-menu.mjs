import {validateVolumeSettingsPresetIndex} from './volume-settings-preset-contract.mjs';

async function chooseBasin(document,owner,signal){
 const response=await fetch('/api/volume-settings-presets',{cache:'no-store',signal});
 const index=await response.json();
 if(!response.ok)throw Error(index.error||'Basin library unavailable');
 validateVolumeSettingsPresetIndex(index);
 if(signal.aborted||document.getElementById('scene-first-flame-dialog'))return;
 const dialog=document.createElement('dialog');
 dialog.id='scene-first-flame-dialog';
 dialog.innerHTML='<form method="dialog"><h2>Add Flame</h2><p>Choose an immersed-source basin for the shared fire simulation. Further sources will use the same field.</p><label>Fire basin <select id="scene-first-flame-basin"><option value="">Choose a basin…</option></select></label><p role="status"></p><button type="button" class="btn" disabled>Add Flame</button> <button type="submit" class="btn">Cancel</button></form>';
 const select=dialog.querySelector('select'),add=dialog.querySelector('[type=button]'),status=dialog.querySelector('[role=status]'),cancel=dialog.querySelector('[type=submit]');
 for(const entry of index.entries){
  const option=document.createElement('option');option.value=entry.presetId;option.textContent=entry.label||entry.presetId;select.append(option);
 }
 if(!index.entries.length)status.textContent='Save a fire basin before adding a flame.';
 select.onchange=()=>{add.disabled=!select.value;status.textContent='';};
 dialog.oncancel=event=>{if(select.disabled)event.preventDefault();};
 add.onclick=async()=>{
  select.disabled=add.disabled=cancel.disabled=true;
  status.textContent='Starting fire…';
  try{await owner.editor.addObject('flame-emitter',{presetId:select.value});dialog.close();}
  catch(error){status.textContent=error.message;select.disabled=add.disabled=cancel.disabled=false;}
 };
 dialog.onclose=()=>dialog.remove();
 document.body.append(dialog);dialog.showModal();
}

// The toolbar and Shift+A use the same authored operations as the worker API.
export function installWorkerAddMenu({document,owner,assets,report}){
 const menu=document.getElementById('scene-add-menu'),trigger=document.getElementById('scene-add-menu-trigger');
 const popup=document.getElementById('scene-add-menu-popup'),file=document.getElementById('scene-mesh-file');
 const supported=new Set(['import-mesh','box','plane','sphere','cylinder','annular','camera','spot-light','flame-emitter','water-volume','water-emitter']);
 const controller=new AbortController(),{signal}=controller;
 for(const item of popup.querySelectorAll('[data-scene-add]')){
  if(!supported.has(item.dataset.sceneAdd)){item.disabled=true;item.title='Available in the standard editor';}
 }
 function toggle(open,focus=false){
  popup.hidden=!open;trigger.setAttribute('aria-expanded',String(open));
  if(focus)(open?popup.querySelector('[role="menuitem"]:enabled'):trigger)?.focus();
 }
 trigger.addEventListener('click',()=>toggle(popup.hidden,true),{signal});
 popup.addEventListener('click',async event=>{
  const action=event.target.closest('[data-scene-add]');
  if(!action||action.disabled)return;
  toggle(false,true);
  const kind=action.dataset.sceneAdd;
  if(kind==='import-mesh'){file.click();return;}
  try{
   if(kind==='flame-emitter'&&!owner.read().ui?.fields?.some(row=>row.id==='flame-field'))await chooseBasin(document,owner,signal);
   else await owner.editor.addObject(kind);
  }
  catch(error){report(error.message);}
 },{signal});
 file.addEventListener('change',async()=>{
  const choice=file.files[0];file.value='';
  if(choice)try{await assets.upload(choice);}catch(error){report(error.message);}
 },{signal});
 document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target))toggle(false);},{signal});
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!popup.hidden){event.preventDefault();toggle(false,true);return;}
  if(trigger.disabled||event.defaultPrevented||event.repeat||event.altKey||event.metaKey||event.ctrlKey||event.target.closest?.('input,textarea,select,[contenteditable=true],dialog'))return;
  if(event.shiftKey&&event.key.toLowerCase()==='a'){event.preventDefault();toggle(true,true);}
 },{signal});
 return {dispose(){controller.abort();document.getElementById('scene-first-flame-dialog')?.remove();toggle(false);}};
}

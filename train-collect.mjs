const el = id => document.getElementById(id);
if (window.parent !== window && new URLSearchParams(location.search).get('embedded')==='1') {
  document.querySelector('header a').onclick=event=>{
    event.preventDefault();window.parent.postMessage('kaminos.ablation.close',location.origin);
  };
}
const endpoint = './api/train/ablation';
let study, selected, frame, busy = false, selectionVersion = 0;

async function api(id, data) {
  const response = await fetch(endpoint + (id ? '?id=' + encodeURIComponent(id) : ''), {
    cache:'no-store', ...(data ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)} : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Collection request failed');
  return result;
}
function notice(message='', error=false) {
  el('status').hidden = !message;
  el('status').textContent = message;
  el('status').classList.toggle('error', error);
}
function clearMark() {
  selected = null;
  el('mark').reset();
  el('mark').hidden = true;
  el('mark-help').hidden = false;
  el('mark-title').textContent = 'Mark a reply';
}
function editMark(capture) {
  const saved = study.examples.find(e => e.capture.conversation === capture.conversation && e.capture.turn === capture.turn);
  const sibling = study.examples.find(e => e.capture.conversation === capture.conversation);
  selected = {capture, saved, studyId:study.id};
  el('mark').reset();
  el('mark').hidden = false;
  el('mark-help').hidden = true;
  el('mark-title').textContent = saved ? 'Edit saved example' : 'Mark reply · turn ' + (capture.turn + 1);
  el('save').textContent = saved ? 'Save changes' : 'Save example';
  el('quote').textContent = capture.reply || '(Empty reply)';
  el('split').value = sibling?.split || 'discovery';
  el('split').disabled = Boolean(sibling && !saved);
  el('split-help').textContent = saved ? 'Changing this moves every saved reply from the same conversation.' : 'Reserve fresh conversations for held-out evaluation. Every mark from one conversation stays in the same group.';
  if (saved) {
    el('mark').elements.label.value = saved.label;
    el('note').value = saved.note;
  }
  const transcript = capture.messages.map(m => {
    const p=document.createElement('p'), title=document.createElement('strong');
    title.textContent=m.role+' · '; p.append(title,m.content || '(empty)'); return p;
  });
  const facts=document.createElement('p');
  facts.textContent = [capture.model.name,capture.model.backend,capture.inputIds.length+' input tokens',
    capture.replyIds.length+' reply tokens','Finish: '+capture.finishReason,'Package: '+capture.model.manifestSha256].join(' · ');
  el('context').replaceChildren(facts,...transcript);
  notice();
  el('mark').querySelector('input[type=radio]').focus();
}
function draw() {
  clearMark();
  el('study-name').textContent=study.name;
  el('study-definition').textContent=study.description;
  const present=study.examples.filter(e=>e.label==='present').length;
  const held=study.examples.filter(e=>e.split==='held-out').length;
  el('counts').textContent=study.examples.length ? present+' present · '+(study.examples.length-present)+' absent · '+held+' held out' : 'No replies marked yet.';
  const rows = study.examples.slice().reverse().map(e=>{
    const row=document.createElement('button'), description=document.createElement('span'), excerpt=document.createElement('strong');
    row.type='button';row.className='saved-row';
    description.textContent=(e.label==='present'?'Present':'Absent')+' · '+(e.split==='held-out'?'Held out':'Discovery')+' · turn '+(e.capture.turn+1);
    excerpt.textContent=e.capture.reply || '(Empty reply)';row.append(description,excerpt);
    row.onclick=()=>{if (!busy) editMark(e.capture);}; return row;
  });
  el('examples').replaceChildren(...rows);
  if (!frame) {
    frame=document.createElement('iframe');frame.title='Qwen collection chat';
    frame.src='./models/qwen3_5/chat.html?collect=1';el('chat-mount').append(frame);
  }
}
function showCreate(open) {
  el('create-box').hidden=!open;
  el('workspace').hidden=open || !study;
  el('cancel').hidden=!study;
  el('new').hidden=open;
  if(open)el('name').focus();
}
async function openStudy(id) {
  const version=++selectionVersion;
  const data=await api(id);
  if(version!==selectionVersion)return;
  study=data;
  const url=new URL(location.href);url.searchParams.set('id',id);history.replaceState(null,'',url);
  el('collections').value=id;
  draw();showCreate(false);
}
async function load(prefer) {
  const {collections}=await api();
  const menu=el('collections');
  menu.replaceChildren(...collections.map(c=>new Option(c.name,c.id)));
  menu.disabled=!collections.length;
  if(!collections.length){menu.add(new Option('No collections yet',''));showCreate(true);return;}
  const candidate=collections.find(c=>c.id===prefer);
  if(prefer && !candidate)throw Error('The requested collection could not be found. Select a local collection.');
  await openStudy(candidate?.id || collections[0].id);
}
async function act(work) {
  if(busy)return;
  busy=true;el('new').disabled=true;el('save').disabled=true;el('create').querySelector('button').disabled=true;
  el('collections').disabled=true;el('discard').disabled=true;
  try {await work();} catch(e){notice(e.message,true);}
  finally {busy=false;el('new').disabled=false;el('save').disabled=false;el('create').querySelector('button').disabled=false;
    el('collections').disabled=!el('collections').value;el('discard').disabled=false;}
}
window.addEventListener('message', event=>{
  if(event.origin!==location.origin || !frame || event.source!==frame.contentWindow || event.data?.type!=='kaminos.ablation.turn')return;
  if(!busy && study && !el('workspace').hidden)editMark(event.data.capture);
});
el('new').onclick=()=>{notice();el('create').reset();showCreate(true);};
el('cancel').onclick=()=>showCreate(false);
el('discard').onclick=clearMark;
el('collections').onchange=()=>act(async()=>{notice();await openStudy(el('collections').value);});
el('create').onsubmit=event=>{
  event.preventDefault();
  const name=el('name').value,description=el('definition').value;
  void act(async()=>{
    const {id}=await api(null,{action:'create',collection:crypto.randomUUID(),name,description});
    await load(id);el('create').reset();notice('Collection created.');
  });
};
el('mark').onsubmit=event=>{
  event.preventDefault();
  if(!selected || selected.studyId!==study.id)return;
  const {capture,saved}=selected;
  const data={collection:study.id, label:el('mark').elements.label.value,split:el('split').value,note:el('note').value};
  void act(async()=>{
    await api(null,saved ? {...data,action:'annotate',conversation:capture.conversation,turn:capture.turn} : {...data,action:'save',capture});
    await openStudy(data.collection);notice(saved ? 'Example updated.' : 'Example saved.');
  });
};
el('export').onclick=()=>act(async()=>{
  const data=await api(study.id);
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='ablation-'+study.id+'.json';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
await act(()=>load(new URLSearchParams(location.search).get('id')));

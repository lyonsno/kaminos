import {q4Reference} from './webgpu-inference-kit/experiments/jax-gated-delta/q4-reference.mjs';
export async function mountTrainPanel(host) {
  if (host.dataset.mounted) return;
  host.dataset.mounted = 'true';
  const prefix = host.id ? host.id + '-' : '';
  host.classList.add('training-panel');
  host.innerHTML = `<h1>Train</h1>
<section><h2>Ablation examples</h2><p>Define a behavior and mark replies in a Qwen conversation. Save examples for discovery or held-out evaluation.</p>
<a href="./train-collect.html" data-control="collect">Open example collections →</a></section>
<dialog class="ablation-dialog" data-control="collector" aria-label="Ablation examples"></dialog>
<section hidden data-control="adapters"><h2>Trained chat adapters</h2><div data-control="adapter-list"></div></section>
<section><h2><label for="${prefix}library">Local checkpoint library</label></h2>
<select data-control="library" id="${prefix}library"></select> <button data-control="refresh" id="${prefix}refresh">Refresh</button><p data-control="registration" id="${prefix}registration" role="status"></p>
<button data-control="first" id="${prefix}first" hidden>Train first example</button>
<div data-control="details" id="${prefix}details" hidden><dl data-control="facts" id="${prefix}facts"></dl>
<p><button data-control="train" id="${prefix}train">Train again</button> <button data-control="resume" id="${prefix}resume">Resume from here</button> <button data-control="sample" id="${prefix}sample">Try saved examples</button></p>
<small data-control="reason" id="${prefix}reason"></small><div data-control="results" id="${prefix}results" aria-live="polite"></div>
<details><summary>Checkpoint file</summary><code data-control="location" id="${prefix}location" style="overflow-wrap:anywhere"></code></details>
<p><small>This adapter changes one projection. Use the saved examples to compare its output loss before and after training.</small></p></div>
<output data-control="job" id="${prefix}job" aria-live="polite"></output><output data-control="issues" id="${prefix}issues" aria-live="polite"></output></section>
<p><a data-control="chat" id="${prefix}chat" hidden>Open installed Qwen chat (separate model)</a></p>
<section><details><summary>Inspect an external checkpoint</summary>
<label for="${prefix}file">Checkpoint JSON</label> <input type="file" data-control="file" id="${prefix}file" accept=".json,application/json"><output data-control="preview" id="${prefix}preview" aria-live="polite"></output></details></section>`;
  const el = name => host.querySelector('[data-control="' + name + '"]');
  const dialog=el('collector');
  function openCollector() {
    if(dialog.open)return;
    // The editor reparents sidebar tools during startup. Keep the open dialog in the top layer.
    document.body.append(dialog);
    const frame=document.createElement('iframe');frame.title='Ablation example collections';
    frame.src='./train-collect.html?embedded=1';dialog.append(frame);dialog.showModal();
  }
  el('collect').onclick=event=>{
    if(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
    event.preventDefault();openCollector();
  };
  window.addEventListener('message',event=>{
    if(event.origin===location.origin && event.source===dialog.querySelector('iframe')?.contentWindow
      && event.data==='kaminos.ablation.close')dialog.close();
  });
  dialog.addEventListener('close',()=>dialog.replaceChildren());
  if(new URLSearchParams(location.search).get('collect')==='1')openCollector();
  const endpoint = './api/train/library';
  let selected, current, busy = false, version = 0;
  const number = value => Number.isFinite(value) ? value.toPrecision(6) : 'Unavailable';
  async function api(query='', options={}) {
    const response = await fetch(endpoint+query, {cache:'no-store', ...options});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || response.statusText);
    return result;
  }
  function facts(values) {
    return Object.entries(values).flatMap(([key,value])=>{
      const term=document.createElement('dt'), detail=document.createElement('dd');
      term.textContent=key; detail.textContent=value; return [term,detail];
    });
  }
  async function select(digest) {
    const v=++version;
    selected=digest; current=null; el('details').hidden=true; el('results').replaceChildren();
    el('sample').disabled=true; el('registration').textContent=digest?'Reading checkpoint…':'No checkpoints saved yet. Completed and paused training runs appear here automatically.';
    el('first').hidden=Boolean(digest);
    el('first').disabled=busy;
    if(!digest)return;
    const payload=await api('?digest='+digest);
    if(v!==version)return;
    const ck=payload.checkpoint; current=payload;
    el('registration').textContent=ck.status==='completed'?'Training complete':'Paused at an optimizer boundary';
    el('details').hidden=false; el('sample').disabled=false;
    el('facts').replaceChildren(...facts({'Saved updates':ck.update+' / '+ck.total,'Saved loss':number(ck.loss),
      Runtime:ck.backend+' · '+ck.vendor,Optimizer:ck.optimizer,'Training examples':ck.examples,'Epoch · cursor':ck.epoch+' · '+ck.cursor}));
    el('location').textContent=ck.file; actions();
  }
  function actions() {
    el('first').disabled=busy;
    if(!current)return;
    const {checkpoint,unavailable}=current;
    el('resume').hidden=checkpoint.status==='completed';
    el('resume').disabled=busy || Boolean(unavailable.resume);
    el('train').disabled=busy || Boolean(unavailable.train);
    el('reason').textContent=unavailable.train || (checkpoint.status!=='completed' && unavailable.resume) || '';
  }
  let lastIndex;
  async function load(prefer, onlyChanged=false) {
    const {entries,issues,chatUrl,adapters=[]}=await api();
    const identity=JSON.stringify([entries,issues,chatUrl,adapters]);
    if(onlyChanged && identity===lastIndex)return;
    lastIndex=identity;
    const menu=el('library');
    menu.replaceChildren(...entries.map(c=>new Option(
      [c.projection, c.status==='completed'?'completed':'paused', c.update+'/'+c.total+' updates', new Date(c.saved*1000).toLocaleString(), c.digest.slice(0,8)].join(' · '), c.digest)));
    if(entries.some(c=>c.digest===prefer))menu.value=prefer;
    el('chat').hidden=!chatUrl;
    if(chatUrl)el('chat').href=chatUrl;
    el('adapters').hidden=!adapters.length;
    el('adapter-list').replaceChildren(...adapters.map(adapter=>{
      const row=document.createElement('p');
      row.textContent=adapter.name+' · rank '+adapter.rank+' · '+adapter.targets+' projections ';
      if(chatUrl){
        const link=document.createElement('a'), url=new URL(chatUrl);
        url.searchParams.set('trained',adapter.digest);
        link.href=url.href;link.textContent='Try in chat';row.append(link);
      }
      return row;
    }));
    el('issues').textContent=issues.join('\n');
    if(!onlyChanged || selected!==menu.value)await select(menu.value);
  }
  function problem(error) { el('issues').textContent=error.message; }
  async function track(id) {
    const {run}=await api('?attempt='+id);
    if(!run)throw Error('This attempt has no saved queue receipt.');
    const progress=run.progress?.update;
    el('job').textContent=['Training run',run.jobId,run.status,progress!=null?'update '+progress:null,run.error].filter(Boolean).join(' · ');
    if(['completed','failed','cancelled'].includes(run.status)){
      busy=false; actions();localStorage.removeItem('kaminos.train.attempt');
      if(run.status==='completed')await load(run.checkpoint.digest);
    }else{
      busy=true;actions();setTimeout(()=>track(id).catch(problem),2000);
    }
  }
  async function start(action, digest=selected) {
    if(busy||!digest)return;
    busy=true; actions();
    const id=crypto.randomUUID().replaceAll('-','');
    localStorage.setItem('kaminos.train.attempt',id);
    try{
      await api('',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({digest,action,attempt:id})});
      await track(id);
    }catch(error){busy=false;actions();problem(error);}
  }
  el('first').onclick=()=>start('train','example');
  el('train').onclick=()=>start('train');
  el('resume').onclick=()=>start('resume');
  el('library').onchange=()=>select(el('library').value).catch(problem);
  el('refresh').onclick=()=>load(selected).catch(problem);
  el('sample').onclick=async()=>{
    const digest=selected;
    try{
      const {fixtures,params}=await api('?examples=1&digest='+digest);
      if(selected!==digest)return;
      const rows=fixtures.map((f,i)=>{
        const before=q4Reference(f), after=q4Reference(f,{...f.params,...params});
        return ['Example '+(i+1),number(before.loss),number(after.loss)];
      });
      const table=document.createElement('table');
      for(const [i,row] of [['Training example','Initial loss','Saved loss'],...rows].entries()){
        const tr=table.insertRow();
        for(const value of row){const cell=document.createElement(i===0?'th':'td');cell.textContent=value;tr.append(cell);}
      }
      el('results').replaceChildren(table);
    }catch(error){problem(error);}
  };
  el('file').onchange=async e=>{
    const file=e.target.files[0]; if(!file)return;
    try{const ck=JSON.parse(await file.text());
      if(ck.schema!=='kaminos.training-checkpoint.v1'||ck.state?.schema!=='kaminos.q4-training-state.v1'||!Number.isInteger(ck.state.update))throw Error('Unrecognized checkpoint format');
      el('preview').textContent=file.name+' · update '+ck.state.update+' · loss '+number(ck.state.lastLoss);
    }catch(error){el('preview').textContent=error.message;}
  };
  try {
    await load();
    const id=localStorage.getItem('kaminos.train.attempt');
    if(id)await track(id).catch(problem);
    setInterval(()=>{if(!document.hidden && host.getClientRects().length)load(selected,true).catch(problem);},5000);
  }catch(error){problem(error);}
}

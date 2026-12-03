// Generate and the scene editor share the same study. Only the clean plate enters FLUX.
export function installConditioningPoses({document:doc, openStudio, openGenerate, readRequest}) {
  const win=doc.defaultView, key='kaminos.authored-conditioning.v1';
  const panel=doc.createElement('section');panel.className='conditioning-poses';
  panel.innerHTML='<div class="conditioning-tools"><button type="button" data-author>Author conditioning</button><button type="button" data-submit hidden>Generate poses</button></div><div class="conditioning-strip"></div><div class="conditioning-feedback" role="status"></div><a data-results hidden>Open experiment results</a>';
  const pane=doc.querySelector('#asset-generate');
  const entry=doc.createElement('button');entry.type='button';entry.textContent='Author conditioning';entry.className='conditioning-entry';
  doc.querySelector('#asset-step-image h3').after(entry);
  const exit=doc.createElement('button');exit.type='button';exit.textContent='Image & mesh';exit.title='Return to ordinary image and mesh generation';
  panel.querySelector('.conditioning-tools').append(exit);
  const heading=doc.createElement('h3');heading.textContent='Authored poses';panel.prepend(heading);
  pane.append(panel);
  function mode(active){pane.dataset.authorPoses=String(active);entry.hidden=active;panel.hidden=!active;}
  exit.onclick=()=>{mode(false);updateAddress(null,false);};
  entry.onclick=()=>run(async()=>{mode(true);await openStudio();});
  const el=q=>panel.querySelector(q),note=el('[role=status]'),submit=el('[data-submit]'),link=el('[data-results]');
  const address=new URL(win.location.href);
  let draft={poses:[],flight:null}, busy=false, timer, results=[], sequence=0, restoringControls=null;
  try {const saved=JSON.parse(win.sessionStorage.getItem(key));if(Array.isArray(saved?.poses))draft=saved;} catch {}
  function save(){win.sessionStorage.setItem(key,JSON.stringify(draft));}
  function updateAddress(id,editing=true){
    const url=new URL(win.location.href);
    for(const name of ['conditioning_flight','author_conditioning'])url.searchParams.delete(name);
    if(editing){url.searchParams.set('workspace','authoring');url.searchParams.delete('experiment');url.searchParams.delete('experiment_inputs');
      if(id)url.searchParams.set('conditioning_flight',id);else url.searchParams.set('author_conditioning','1');}
    win.history.replaceState(win.history.state,'',url);
  }
  async function request(url,options){
    const response=await win.fetch(url,options);const data=await response.json();
    if(!response.ok){const error=Error(data.error||'Kaminos HTTP '+response.status);error.status=response.status;throw error;}
    return data;
  }
  function button(label,action){
    const b=doc.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>run(action);return b;
  }
  const terminal=phase=>['complete','failed','cancelled'].includes(phase);
  function sharedRecipe(){
    const {prompt,seed,size}=readRequest();
    return {prompt,seed,size,poses:draft.poses};
  }
  function alreadySubmitted(){
    try{return draft.accepted&&!terminal(draft.accepted.phase)&&draft.accepted.signature===JSON.stringify(sharedRecipe());}
    catch{return false;}
  }
  function syncSubmit(){submit.disabled=busy||!!alreadySubmitted();}
  function paint(){
    const strip=el('.conditioning-strip');strip.replaceChildren();
    el('[data-author]').disabled=busy;submit.hidden=!draft.poses.length;syncSubmit();
    draft.poses.forEach((pose,i)=>{
      const item=doc.createElement('div');item.className='conditioning-pose';
      const name='Pose '+(i+1),image=doc.createElement('img');image.src=pose.source;image.alt=name+' conditioning plate';
      const caption=doc.createElement('strong');caption.textContent=name;
      const reopen=button('Edit',()=>openStudio(pose.recipe));reopen.setAttribute('aria-label','Edit '+name);
      const remove=button('Remove',()=>{draft.poses.splice(i,1);invalidate();});remove.setAttribute('aria-label','Remove '+name);
      reopen.disabled=remove.disabled=busy;item.append(image,caption,reopen,remove);
      const result=results.find(row=>row.id==='pose-'+(i+1)+'-s1');
      if(result){const img=doc.createElement('img');img.src=result.source;img.alt=name+' FLUX result';const label=doc.createElement('span');label.textContent='FLUX.3 result';label.className='conditioning-result-label';item.append(label,img);}
      strip.append(item);
    });
  }
  function invalidate(){restoringControls=null;updateAddress(null);sequence++;clearTimeout(timer);draft.flight=null;draft.pending=null;draft.accepted=null;results=[];save();link.hidden=true;note.textContent='';paint();}
  async function run(action){
    if(busy)return;busy=true;paint();
    try{await action();}catch(error){note.textContent=error.message;}
    finally{busy=false;paint();}
  }
  function configure(){
    const select=doc.getElementById('asset-image-model');
    if(select.value!=='flux3'){select.value='flux3';select.dispatchEvent(new win.Event('change',{bubbles:true}));}
  }
  async function capture({recipe,png}){
    const blob=await(await win.fetch(png)).blob();
    const response=await request('/api/ingest-image?name=conditioning-pose.png',{method:'POST',body:blob});
    draft.poses.push({recipe,source:response.entry.source});invalidate();
    await openGenerate();mode(true);configure();
    note.textContent='Capture another pose or generate with the prompt, size, and seed below.';
  }
  async function follow(id,restore=false){
    const ticket=++sequence;clearTimeout(timer);
    try{
      const flight=await request('/api/conditioning-flights?id='+encodeURIComponent(id));
      if(ticket!==sequence)return;
      if(restore){
        const edited=restoringControls;
        restoringControls=null;
        draft={poses:flight.poses,flight:id};
        if(!edited?.has('asset-image-model'))configure();
        for(const [id,value] of [['asset-prompt',flight.prompt],['asset-image-size',flight.size],['asset-seed',flight.seed]]){
          doc.getElementById(id).value=edited?.get(id)??value;
        }
      }
      draft.accepted={id,phase:flight.phase,signature:JSON.stringify({prompt:flight.prompt,seed:flight.seed,size:flight.size,poses:flight.poses})};
      save();results=flight.results;
      link.href='/?workspace=authoring&image_experiment='+encodeURIComponent(id);link.hidden=false;
      note.textContent='FLUX.3 · '+flight.phase+' · '+results.length+'/'+flight.poses.length+' poses'+
        (flight.queuePosition!=null?' · queue position '+flight.queuePosition:'')+(flight.current?' · '+flight.current:'')+(flight.error?' · '+flight.error:'');
      paint();
      if(!terminal(flight.phase))timer=win.setTimeout(()=>follow(id),1800);
    }catch(error){if(ticket===sequence){note.textContent='Flight status unavailable · '+error.message;if(error.status!==404)timer=win.setTimeout(()=>follow(id,restore),5000);}}
  }
  async function generate(){
    const {model,prompt,seed,size,aspect,level}=readRequest();
    if(model!=='flux3'||aspect!=='square'||level!=='4-bit')throw Error('Choose FLUX.3, Square, and 4-bit for authored poses.');
    if(!prompt.trim())throw Error('Write a shared prompt for these poses.');
    if(alreadySubmitted())return;
    const recipe=sharedRecipe();
    if(JSON.stringify(recipe)!==draft.pending?.signature){draft.pending={id:win.crypto.randomUUID(),signature:JSON.stringify(recipe)};save();}
    const id=draft.pending.id;
    note.textContent='Submitting poses to Greenroom…';
    await request('/api/conditioning-flights',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,...recipe})});
    draft.flight=id;draft.accepted={id,phase:'submitted',signature:draft.pending.signature};draft.pending=null;save();updateAddress(id);await follow(id);
  }
  el('[data-author]').onclick=()=>run(()=>openStudio());submit.onclick=()=>run(generate);
  for(const name of ['input','change'])pane.addEventListener(name,event=>{
    if(restoringControls&&event.target.id)restoringControls.set(event.target.id,event.target.value);
    syncSubmit();
  });
  doc.getElementById('asset-prompt').addEventListener('keydown',event=>{
    if(pane.dataset.authorPoses==='true'&&event.key==='Enter'&&(event.metaKey||event.ctrlKey)){
      event.preventDefault();event.stopImmediatePropagation();if(draft.poses.length)void run(generate);
    }
  },true);
  mode(address.searchParams.has('conditioning_flight')||address.searchParams.has('author_conditioning'));
  paint();
  const flight=address.searchParams.get('conditioning_flight');
  if(flight||draft.flight){
    restoringControls=new Map();
    void follow(flight||draft.flight,true);
  }
  return {capture};
}

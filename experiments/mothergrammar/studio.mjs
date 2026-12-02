import {labels} from './grammar.mjs';

const drawings={
  opening:'<path d="M3 13 15 7l14 4-11 8z M3 13v4l15 6 11-8v-4 M8 13l8-3 8 2-7 4z"/>',
  'mount-a':'<path d="m7 22 16-14" stroke-dasharray="2.5 3"/><circle cx="23" cy="8" r="3"/><circle cx="8" cy="21" r="5" fill="currentColor"/>',
  'mount-b':'<path d="m7 22 16-14" stroke-dasharray="2.5 3"/><circle cx="8" cy="21" r="3"/><circle cx="23" cy="8" r="5" fill="currentColor"/>',
  sections:'<g transform="rotate(-30 16 15)"><ellipse cx="8" cy="15" rx="3" ry="8"/><ellipse cx="16" cy="15" rx="3" ry="8"/><ellipse cx="24" cy="15" rx="2.3" ry="5"/></g>'
};
const icon=id=>'<svg viewBox="0 0 32 30" width="32" height="30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true">'+drawings[id]+'</svg>';
const hints={opening:'Drag the arrows to place the mouth. Rotate or scale it with the viewport tools.',
  'mount-a':'Drag the arrows to move this end. The three sections follow the span.',
  'mount-b':'Drag the arrows to raise or swing this end. Watch the rings follow.',
  sections:'Slide this ring along the span, or change its radius below.'};
export function mountStudio({panel,doc,canvas,read,invoke}){
  const el=doc.createElement('section');el.className='mg-studio';
  const css=doc.createElement('link');css.rel='stylesheet';css.href=new URL('./studio.css',import.meta.url).href;doc.head.append(css);
  el.innerHTML='<h3>Edit a feature</h3><div class="mg-tools" role="group" aria-label="Feature tools"></div>'+
    '<div class="mg-sections" role="group" aria-label="Choose a section"></div>'+
    '<div class="mg-instruction" role="status"><strong></strong><span></span></div>'+
    '<div class="mg-section-fields"></div><div class="mg-preview"><h3>Conditioning image</h3><span>512 × 512</span></div>'+
    '<div class="mg-image"></div><div class="mg-strength"></div><div class="mg-actions"></div><output aria-live="polite"></output>';
  el.querySelector('.mg-image').append(canvas);panel.append(el);
  const status=el.querySelector('output');
  const act=async(name,input)=>{try{status.textContent='';return await invoke(name,input);}catch(e){status.textContent=e.message;}};
  function button(parent,text,fn){
    const b=doc.createElement('button');b.type='button';b.textContent=text;
    b.addEventListener('click',fn);parent.append(b);return b;
  }
  let lastSection='section-2';
  const buttons=Object.entries(drawings).map(([id])=>{
    const title=id==='sections'?'Sections':labels[id];
    const b=button(el.querySelector('.mg-tools'),title,()=>act('select',id==='sections'?lastSection:id));
    b.insertAdjacentHTML('afterbegin',icon(id));b.dataset.feature=id;return b;
  });
  const sections=el.querySelector('.mg-sections');
  const chips=read().grammar.sections.map((s,i)=>button(sections,'Ring '+(i+1),()=>act('select',s.id)));
  function slider(parent,label,min,max,step,apply){
    const row=doc.createElement('label');row.className='mg-slider';
    const caption=doc.createElement('span');caption.textContent=label;
    const value=doc.createElement('b'),input=doc.createElement('input');input.type='range';input.min=min;input.max=max;input.step=step;
    input.setAttribute('aria-label',label);row.append(caption,value,input);parent.append(row);
    input.oninput=()=>apply(Number(input.value));
    return (n,visible)=>{input.max=Math.max(Number(max),n);input.value=n;value.textContent=visible;};
  }
  const fields=el.querySelector('.mg-section-fields');
  const station=slider(fields,'Position on span',0,1,.005,t=>act('section',{id:lastSection,t}));
  const radius=slider(fields,'Ring radius',.005,.5,.005,radius=>act('section',{id:lastSection,radius}));
  const strength=slider(el.querySelector('.mg-strength'),'Connection strength',0,1,.01,v=>act('connection',v));
  const actions=el.querySelector('.mg-actions');
  button(actions,'Frame study',()=>act('frame'));
  button(actions,'Save link',async()=>{
    if(!await act('save'))return;
    const link=doc.createElement('a');link.href=doc.location.href;link.textContent='Reopen saved study';status.replaceChildren(link);
    try{await doc.defaultView.navigator.clipboard.writeText(link.href);link.textContent='Study link copied · Reopen';}catch{}
  });
  button(actions,'Export PNG',async()=>{
    const data=await act('image');if(!data)return;const a=doc.createElement('a');a.href=data;a.download='conditioning-study.png';a.click();
  });
  const badge=doc.createElement('div');badge.className='mg-viewport-mode';badge.setAttribute('aria-hidden','true');
  doc.getElementById('viewport')?.append(badge);
  function sync(){
    const state=read(),editing=state.mode==='feature',id=state.feature;
    const s=state.grammar.sections.find(item=>item.id===id);
    if(s)lastSection=s.id;
    const tool=s?'sections':id;
    for(const b of buttons)b.setAttribute('aria-pressed',String(editing&&b.dataset.feature===tool));
    const showSections=!!s&&editing;sections.hidden=fields.hidden=!showSections;
    chips.forEach((b,i)=>b.setAttribute('aria-pressed',String(editing&&s?.id===state.grammar.sections[i].id)));
    const name=editing?labels[id]:'Object mode';
    const title=el.querySelector('.mg-instruction strong'),hint=el.querySelector('.mg-instruction span');
    title.textContent=editing?'Editing '+name.toLowerCase():name;hint.textContent=editing?hints[tool]:'Choose a feature tool to resume editing.';
    badge.textContent=editing?'Editing · '+name:name;badge.dataset.editing=String(editing);
    if(s){station(s.t,Math.round(s.t*100)+'%');radius(s.radius,s.radius.toFixed(3));}
    strength(state.grammar.occupancy,Math.round(state.grammar.occupancy*100)+'%');
  }
  return {sync,dispose(){badge.remove();css.remove();el.remove();}};
}

import {structureFeature} from './structures.mjs';
import {labels,splitFeature,featureId,pistonBody,featureLabel} from './grammar.mjs';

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
  el.innerHTML='<div class="mg-create"><button type="button" class="mg-draw" aria-pressed="false"><svg aria-hidden="true" viewBox="0 0 32 30" width="32" height="30" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 22 16 12l5 5-10 10z M18 13l6-6 M21 16l6-6"/><circle cx="26" cy="7" r="3"/><circle cx="7" cy="24" r="3"/></svg>Draw piston</button><button type="button" class="mg-add-piece"><svg viewBox="0 0 32 30" width="30" height="28" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m3 19 12 4 10-8-12-4z M6 15l12 4 10-8-12-4z M3 19l3-4 M15 23l3-4 M25 15l3-4"/></svg>Add hinged piece</button></div>'+
    '<label class="mg-piston-choice" hidden>Piston<select aria-label="Choose piston"></select></label><h3>Edit a feature</h3><div class="mg-tools" role="group" aria-label="Feature tools"></div>'+
    '<div class="mg-sections" role="group" aria-label="Choose a section"></div>'+
    '<label class="mg-piece-choice" hidden>Edit<select aria-label="Choose structural piece"></select></label>'+
    '<section class="mg-structure" hidden><div class="mg-stations" role="group" aria-label="Structural features"></div></section>'+
    '<div class="mg-instruction" role="status"><strong></strong><span></span></div>'+
    '<div class="mg-piece-fields" hidden></div><div class="mg-profile-fields" hidden></div><div class="mg-profile-actions" hidden></div><div class="mg-mount-actions"></div><div class="mg-section-fields"></div><div class="mg-preview"><h3>Conditioning image</h3><span>512 × 512</span></div>'+
    '<div class="mg-image"></div><div class="mg-strength"></div><div class="mg-actions"></div><output aria-live="polite"></output>';
  el.querySelector('.mg-image').append(canvas);panel.append(el);
  const status=el.querySelector('output');
  const act=async(name,input)=>{try{status.textContent='';return await invoke(name,input);}catch(e){status.textContent=e.message;}};
  function button(parent,text,fn){
    const b=doc.createElement('button');b.type='button';b.textContent=text;
    b.addEventListener('click',fn);parent.append(b);return b;
  }
  const draw=el.querySelector('.mg-draw'),choice=el.querySelector('.mg-piston-choice'),select=choice.querySelector('select');
  draw.onclick=()=>act('armPiston');
  el.querySelector('.mg-add-piece').onclick=()=>act('addPiece');
  const pieceChoice=el.querySelector('.mg-piece-choice'),pieceSelect=pieceChoice.querySelector('select');
  pieceSelect.onchange=()=>act('select',pieceSelect.value?pieceSelect.value+'/hinge':'mount-b');
  const structural=el.querySelector('.mg-structure'),stations=el.querySelector('.mg-stations');
  const pieceFields=el.querySelector('.mg-piece-fields'),profileFields=el.querySelector('.mg-profile-fields'),profileActions=el.querySelector('.mg-profile-actions');
  let currentPiece=null,activeId=null,stationKey='',pieceKey='';

  select.onchange=()=>act('select',featureId(select.value,'mount-b'));
  let lastSection='section-2',current=null,choicesKey='';
  const scoped=id=>id==='opening'?id:featureId(current,id);
  const buttons=Object.entries(drawings).map(([id])=>{
    const title=id==='sections'?'Sections':labels[id];
    const b=button(el.querySelector('.mg-tools'),title,()=>act('select',scoped(id==='sections'?lastSection:id)));
    b.insertAdjacentHTML('afterbegin',icon(id));b.dataset.feature=id;return b;
  });
  const sections=el.querySelector('.mg-sections');
  const chips=read().grammar.sections.map((s,i)=>button(sections,'Ring '+(i+1),()=>act('select',scoped(s.id))));
  function slider(parent,label,min,max,step,apply){
    const row=doc.createElement('label');row.className='mg-slider';
    const caption=doc.createElement('span');caption.textContent=label;
    const value=doc.createElement('b'),input=doc.createElement('input');input.type='range';input.min=min;input.max=max;input.step=step;
    input.setAttribute('aria-label',label);row.append(caption,value,input);parent.append(row);
    input.oninput=()=>apply(Number(input.value));
    return (n,visible)=>{input.max=Math.max(Number(max),n);input.value=n;value.textContent=visible;};
  }
  const angle=slider(pieceFields,'Door angle',-110,110,1,angle=>act('piece',{id:currentPiece,angle}));
  const yaw=slider(pieceFields,'Hinge direction',-180,180,1,yaw=>act('piece',{id:currentPiece,yaw}));
  const skin=slider(pieceFields,'Fill between sections',0,1,.01,fill=>act('piece',{id:currentPiece,fill}));
  const width=slider(profileFields,'Section width',.05,4,.01,width=>act('profile',{id:activeId,width}));
  const height=slider(profileFields,'Section height',.02,2,.01,height=>act('profile',{id:activeId,height}));
  button(profileActions,'Insert section after',()=>act('insertProfile',{id:activeId}));
  const remove=button(profileActions,'Remove section',()=>act('removeProfile',{id:activeId}));
  const mountActions=el.querySelector('.mg-mount-actions');
  button(mountActions,'Place mount…',()=>act('armMount'));
  const fields=el.querySelector('.mg-section-fields');
  const station=slider(fields,'Position on span',0,1,.005,t=>act('section',{id:scoped(lastSection),t}));
  const radius=slider(fields,'Ring radius',.005,.5,.005,radius=>act('section',{id:scoped(lastSection),radius}));
  const strength=slider(el.querySelector('.mg-strength'),'Connection strength',0,1,.01,v=>act('connection',v));
  const actions=el.querySelector('.mg-actions');
  const captureButton=button(actions,'Add pose to Generate',async()=>{
    captureButton.disabled=true;
    try{const pose=await act('capture');if(pose)await doc.defaultView.kaminosAssets.conditioningPoses.capture(pose);}
    catch(error){status.textContent=error.message;}finally{captureButton.disabled=false;}
  });
  captureButton.classList.add('mg-capture');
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
    const state=read(),drawing=!!state.draw?.armed,editing=state.mode==='feature'&&!drawing;
    const {piston,part:id}=splitFeature(state.feature);
    const part=structureFeature(state.grammar,state.feature),pieces=state.grammar.pieces??[];
    current=part?null:piston;currentPiece=part?.piece.id??null;activeId=state.feature;
    const piecesKey=pieces.map(p=>p.id).join('/');
    pieceChoice.hidden=!pieces.length;
    if(pieceKey!==piecesKey){
      pieceKey=piecesKey;pieceSelect.replaceChildren();
      for(const [i,item] of [null,...pieces].entries()){
        const o=doc.createElement('option');o.value=item?.id??'';o.textContent=i?'Hinged piece '+i:'Opening and pistons';pieceSelect.append(o);
      }
    }
    pieceSelect.value=currentPiece??'';
    const profile=part?.profile;
    structural.hidden=!part;
    el.querySelector('.mg-tools').hidden=!!part;
    el.querySelector('.mg-tools').previousElementSibling.hidden=!!part;
    pieceFields.hidden=!part||!editing;
    profileFields.hidden=profileActions.hidden=!profile||!editing;
    if(part){
      const {piece}=part,ids=['hinge',...piece.profiles.map(p=>p.id)];
      const nextKey=piece.id+'/'+ids.join('/');
      if(nextKey!==stationKey){
        stationKey=nextKey;stations.replaceChildren();
        for(const id of ids){
          const fid=piece.id+'/'+id;
          const b=button(stations,id==='hinge'?'Hinge':'Section '+id.slice(8),()=>act('select',fid));b.dataset.id=fid;
        }
      }
      for(const b of stations.children)b.setAttribute('aria-pressed',String(editing&&b.dataset.id===activeId));
      angle(piece.angle,piece.angle+'°');yaw(piece.yaw,piece.yaw+'°');skin(piece.fill,Math.round(piece.fill*100)+'%');
      if(profile){width(profile.width,profile.width.toFixed(2));height(profile.height,profile.height.toFixed(2));}
      const used=[state.grammar,...state.grammar.pistons].some(p=>p.onSection?.includes(activeId));
      remove.disabled=used||piece.profiles.length<=2;remove.title=used?'A piston is seated here. Place its mount elsewhere first.':piece.profiles.length<=2?'Keep at least two sections.':'';
    }
    el.querySelector('.mg-strength').hidden=!!part;

    const body=pistonBody(state.grammar,current),extra=state.grammar.pistons??[],key=extra.map(p=>p.id).join('/');
    choice.hidden=!extra.length||!!part;
    if(key!==choicesKey){choicesKey=key;select.replaceChildren();
      for(const [index,value] of ['',...extra.map(p=>p.id)].entries()){
        const option=doc.createElement('option');option.value=value;option.textContent='Piston '+(index+1);select.append(option);
      }
    }
    select.value=current??'';draw.setAttribute('aria-pressed',String(drawing&&!state.draw.mount));
    const s=body.sections.find(item=>item.id===id);
    if(s)lastSection=s.id;
    const tool=s?'sections':id;
    for(const b of buttons)b.setAttribute('aria-pressed',String(editing&&b.dataset.feature===tool));
    const showSections=!!s&&editing;sections.hidden=fields.hidden=!showSections;
    chips.forEach((b,i)=>b.setAttribute('aria-pressed',String(editing&&s?.id===body.sections[i].id)));
    const mountIndex=id==='mount-a'?0:id==='mount-b'?1:-1;
    mountActions.hidden=mountIndex===-1||!editing;
    for(const b of buttons){
      const text=b.lastChild;
      if(text.nodeType===3&&b.dataset.feature.startsWith('mount-'))text.textContent=featureLabel(scoped(b.dataset.feature));
    }
    const name=editing?featureLabel(state.feature):'Object mode';
    const title=el.querySelector('.mg-instruction strong'),hint=el.querySelector('.mg-instruction span');
    title.textContent=editing?'Editing '+name.toLowerCase():name;hint.textContent=editing&&part?(profile?'Move, rotate or scale this section in the viewport. Any mounts seated here follow it.':'Move the hinge to carry the entire piece. Swing it with Door angle.')
      :editing?hints[tool]:'Choose a feature tool to resume editing.';
    badge.textContent=editing?'Editing · '+name:name;badge.dataset.editing=String(editing);
    if(editing&&mountIndex>=0)hint.textContent=(body.onSection?.[mountIndex]?'Attached to '+featureLabel(body.onSection[mountIndex]).toLowerCase()+'. ':body.onOpening?.[mountIndex]?'Attached to opening. ':'Free mount. ')+hints[id];
    if(drawing){
      title.textContent=state.draw.mount?'Place mount':state.draw.dragging?'Placing piston':'Draw piston';
      hint.textContent=state.draw.hint+' · Esc cancels';
      badge.textContent=state.draw.mount?'Place mount · Click a location':state.draw.dragging?state.draw.hint:'Draw piston · Drag between mounts';
      badge.dataset.editing='true';
    }else if(current&&editing){
      badge.textContent=select.selectedOptions[0].textContent+' · '+name;
    }
    if(s){station(s.t,Math.round(s.t*100)+'%');radius(s.radius,s.radius.toFixed(3));}
    strength(body.occupancy,Math.round(body.occupancy*100)+'%');
  }
  return {sync,message:text=>{status.textContent=text;},dispose(){badge.remove();css.remove();el.remove();}};
}

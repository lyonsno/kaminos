import {Mesh,DirectionalLight} from '../lib/three.core.js';
import {createNeuralAppearanceMaterial} from '../neural-appearance-material.mjs';
import {connectGristShot,lampVector,loadStudy,swatchGeometry} from '../grist-light.mjs';

function amount(name,value){
 if(!Number.isFinite(value)||!Number.isFinite(Math.fround(value))||value<0||(name==='repeats'&&Math.fround(value)===0))throw Error('Invalid Grist '+name);
 return value;
}
function heightMapping(mode){
 if(mode!=='capture'&&mode!=='surface')throw Error('Invalid Grist mapping');
 return mode;
}

export default {
 id:'grist-light',title:'Grist under moving light',
 async create({host,inputs,record,updateInputs}){
  let repeats=amount('repeats',inputs.repeats??1),relief=amount('relief',inputs.relief??10);
  let mapping=heightMapping(inputs.mapping??'capture');
  const catalog=inputs.catalog??'/scratch/artful-wet-motion/live.json';
  const study=await loadStudy(catalog),session=await host.scene.open().catch(e=>{study.dispose();throw e;});
  const original=session.readView(),light=new DirectionalLight(0xffffff,5);
  const runtimes=new Map(),loaded=new Map(),drags=[];
  const pair={a:inputs.a??study.a,b:inputs.b??study.b};
  let height=inputs.height??true,side=inputs.side??'b',angle=inputs.angle??0,shape=inputs.shape??'flat';
  let current,mesh,asset,sync=()=>{},pending=false,closed=false,stop=null,sign=1,issue='';
  let shot;
  const fieldErrors=new Map();
  const errorMessage=()=>[issue,...fieldErrors.values()].filter(Boolean).join(' · ');
  function sample(id){
   const choice=study.samples.find(s=>s.id===id);
   if(!choice)throw Error('Unknown Grist sample '+id);
   return choice;
  }
  function point(value){
   light.position.fromArray(lampVector(value));light.updateMatrixWorld();angle=value;
  }
  function frame(){
   const flat=shape==='flat';
   return session.setView({position:[0,1.25,flat?45:3.7],target:[0,1.25,0],near:.01,far:150,zoom:1,fov:flat?3:38});
  }
  function applyScale(){
   const {scale,pivot,relief:strength}=current.settings;
   scale.value=repeats;
   // Keep the front meridian or the inspected grain in place while scaling.
   if(shape==='sphere')pivot.value.set(.25,.5);
   else pivot.value.set(41.5/64,24.5/64);
   if(strength)strength.value=relief/100;
  }
  function surface(value){
   if(value===shape)return;
   const next=swatchGeometry(value),old=mesh.geometry;
   mesh.geometry=next;old.dispose();shape=value;applyScale();frame();
  }
  function centerGrain(){
   pause();surface('flat');
   // Center this 64-grid footprint. A 128-grid fit contributes four cells.
   const x=2*41.5/64-1,y=1.25+1-2*24.5/64;
   session.setView({position:[x,y,45],target:[x,y,0],near:.01,far:150,zoom:1,fov:.75});
  }
  async function runtime(id,track,mode){
   if(typeof track!=='boolean')throw Error('Choose whether to track grain height');
   if(!loaded.has(id))loaded.set(id,await study.load(sample(id)));
   if(closed)throw Error('Grist comparison closed');
   const {bundle,directDepth,directRelief}=loaded.get(id);
   const active=track&&directDepth?mode:'fixed';
   const key=id+'|'+active;
   if(!runtimes.has(key)){
    const next=createNeuralAppearanceMaterial(bundle,{},{studyLight:light,
     directDepth:active==='capture'?directDepth:null,directRelief:active==='surface'?directRelief:null});
    runtimes.set(key,next);
   }
   return runtimes.get(key);
  }
  function release(){
   shot?.dispose();
   stop?.();stop=null;
   for(const drag of drags)drag.dispose();
   for(const r of runtimes.values())if(r.material!==mesh?.material||!asset)r.dispose();
   if(!asset)mesh?.geometry.dispose();
   study.dispose();light.dispose();
  }
  try{
   sample(pair.a);sample(pair.b);
   if(!Object.hasOwn(pair,side))throw Error('Choose A or B');
   point(angle);light.target.updateMatrixWorld();
   current=await runtime(pair[side],height,mapping);applyScale();
   mesh=new Mesh(swatchGeometry(shape),current.material);
   mesh.name='Grist · learned direct response';mesh.position.y=1.25;
   asset=await session.attach(mesh,{owned:true,metadata:{label:mesh.name,type:'experiment',source:catalog}});
   host.scene.select(null);
   if(inputs.camera)session.setView(inputs.camera);else if(inputs.grain)centerGrain();else frame();
  }catch(e){release();await session.dispose();throw e;}
  const settings=()=>({catalog,...pair,side,angle,shape,height,mapping,repeats,relief,camera:session.readView()});
  const read=()=>{
   const active=sample(pair[side]),info=mesh.material.userData.neuralAppearance;
   const registered=host.scene.objects().some(o=>o.id===asset.id);
   const appliedMapping=info?.directMapping,appliedRepeats=current.settings.scale.value,appliedRelief=current.settings.relief?.value??null;
   const effective=registered&&mesh.material===current.material&&info?.source?.sha256===active.sha256&&info?.provenance?.study===active.id&&
    appliedMapping===(height&&info.provenance.directDepth!==null?mapping:'fixed')&&appliedRepeats===repeats&&
    appliedRelief===(appliedMapping==='surface'?relief/100:null);
   return {...settings(),objectId:asset.id,registered,effective,visible:mesh.visible,active:effective?active.id:null,
    appliedMapping,appliedRepeats,appliedRelief,
    source:info?.source,job:info?.provenance?.job,depthReads:info?.directHeightReads,grid:info?.latentLevels,
    light:light.position.toArray(),playing:!!stop,pending,error:errorMessage()};
  };
  function commit(kind){
   session.redraw();sync();
   const effective=read();
   updateInputs(settings());record({kind:'grist.'+kind,phase:'applied',target:asset.id,effective});
   return effective;
  }
  async function select({slot,id},track=height,mode=mapping){
   if(!Object.hasOwn(pair,slot)||pending)throw Error('Choose one available slot');
   const chosen=sample(id??pair[slot]);
   pending=true;issue='';sync();
   try{
    const next=await runtime(chosen.id,track,mode);
    if(closed)throw Error('Grist comparison closed');
    current=next;applyScale();mesh.material=next.material;
    pair[slot]=chosen.id;side=slot;height=track;mapping=mode;
   }catch(e){issue=e.message;throw e;}
   finally{pending=false;if(!closed)sync();}
   return commit('select');
  }
  function pause(){stop?.();stop=null;}
  const operations={
   select,
   height(value){return select({slot:side},value);},
   mapping(value){return select({slot:side},height,heightMapping(value));},
   repeats(value){repeats=amount('repeats',value);fieldErrors.delete('repeats');applyScale();return commit('repeats');},
   relief(value){relief=amount('relief',value);fieldErrors.delete('relief');applyScale();return commit('relief');},
   surface(value){surface(value);return commit('surface');},
   grain(){centerGrain();return commit('grain');},
   angle(value){point(value);pause();return commit('angle');},
   sweep(play){
    pause();
    if(play)stop=session.onFrame(({deltaSeconds})=>{
     let phase=((sign>0?angle+20:60-angle)+deltaSeconds*10)%80;
     sign=phase<40?1:-1;
     point(20-Math.abs(40-phase));session.redraw();sync();
    });
    return commit('sweep');
   },
   reset(){pause();point(0);frame();return commit('reset');}
  };
  return {read,operations,
   mount({root,document,invoke}){
    shot=connectGristShot(host.scene,settings,updateInputs);
    const el=(tag,parent,text,style)=>{
     const n=document.createElement(tag);if(text)n.textContent=text;
     if(style)n.style.cssText=style;parent.append(n);return n;
    };
    const wrap=el('section',root,'','display:grid;gap:9px;padding:10px 0;font:13px/1.45 system-ui;min-width:0;color:inherit');
    const row=()=>el('div',wrap,'','display:flex;align-items:center;gap:7px;min-width:0');
    const act=(op,arg)=>invoke(op,arg).catch(e=>{
     if(op==='repeats'||op==='relief')fieldErrors.set(op,e.message);
     else issue=e.message;
     sync();
    });
    const button=(parent,text,fn)=>{
     const btn=el('button',parent,text,'padding:6px 10px;cursor:pointer;min-height:30px');btn.type='button';btn.onclick=fn;return btn;
    };
    const menu=(parent,name,items,changed)=>{
     const sel=el('select',parent,'','min-width:0;flex:1;width:100%;height:31px;font-size:12px');
     sel.setAttribute('aria-label',name);
     for(const [id,label] of items)sel.add(new document.defaultView.Option(label,id));
     sel.onchange=()=>changed(sel.value);return sel;
    };
    const slots={};
    for(const slot of ['a','b']){
     const line=row(),name=slot.toUpperCase();
     const btn=button(line,name,()=>act('select',{slot}));
     btn.setAttribute('aria-label','Show '+name);
     const sel=menu(line,'Sample '+name,study.samples.map(s=>[s.id,s.label]),id=>act('select',{slot,id}));
     slots[slot]={btn,sel};
    }
    const swap=button(wrap,'Switch',()=>act('select',{slot:side==='a'?'b':'a'}));
    const description=el('div',wrap,'','min-height:3em;opacity:.87');
    const surfaceRow=row();el('span',surfaceRow,'Surface');
    const surface=menu(surfaceRow,'Surface',[['flat','Flat patch'],['folds','Folds'],['sphere','Sphere']],v=>act('surface',v));
    const field=(name,key,step,get)=>{
     const line=row(),grip=el('span',line,name,'flex:1');
     const input=el('input',line);
     Object.assign(input,{type:'number',min:'0',step:'any',className:'transform-input',value:get()});
     input.setAttribute('aria-label',name);
     let start;
     drags.push(host.controls.installNumberDrag({input,grip,step,onStart:()=>{start=get();},onEnd:()=>{if(input.readOnly)input.value=get();}}));
     input.onfocus=()=>{start=get();};
     input.onpointercancel=()=>{if(!closed&&start!==undefined)act(key,start);};
     input.onkeydown=e=>{if(e.key==='Enter')input.blur();};
     input.oninput=()=>{
      const v=input.valueAsNumber;
      if(input.validity.valid&&Number.isFinite(v)&&(v>0||key==='relief'))act(key,v);
     };
     input.onblur=()=>{input.value=get();};
     return {line,refresh(){if(input.readOnly||document.activeElement!==input)input.value=get();}};
    };
    const size=field('UV repeats','repeats',.05,()=>repeats);
    el('small',wrap,'Drag or type. More repeats make grains smaller.');
    const label=el('label',wrap,'','display:flex;align-items:center;gap:6px;cursor:pointer');
    const track=el('input',label);track.type='checkbox';track.onchange=()=>act('height',track.checked);
    el('span',label,'Track grain height');
    const mode=menu(wrap,'Height mapping',[['capture','Capture plane'],['surface','Surface preview']],v=>act('mapping',v));
    const strength=field('Relief %','relief',.5,()=>relief);
    const hint=el('small',wrap);
    const head=row();el('span',head,'Light travel');
    const value=el('output',head,'','margin-left:auto;font-variant-numeric:tabular-nums');
    const slider=el('input',wrap,'','display:block;width:100%;cursor:pointer;accent-color:#edad71');
    Object.assign(slider,{type:'range',min:-20,max:20,step:.1});slider.setAttribute('aria-label','Light travel');
    slider.oninput=()=>act('angle',slider.valueAsNumber);
    const actions=row();
    const play=button(actions,'Sweep',()=>act('sweep',!stop));
    button(actions,'Reset view & light',()=>act('reset'));
    const focus=button(wrap,'Center grain 42, 25',()=>act('grain'));
    const figure=el('div',wrap,'','font-size:12px;font-variant-numeric:tabular-nums');
    el('div',figure,'Grain 42, 25 · saved front view');
    const graph=el('canvas',figure,'','display:block;width:100%;background:#12161b;border-radius:5px;margin:4px 0');
    graph.width=540;graph.height=142;graph.setAttribute('aria-label','Saved frontal luminance');
    const legend=el('div',figure,'','display:flex;justify-content:space-between;gap:4px;flex-wrap:wrap');
    const trace=el('span',legend,'','color:#f3c47e'),fit=el('span',legend,'','color:#7fd4e9');
    const taught=el('span',legend,'','color:#e3a5db');
    let lastProfile,lastAngle;
    function plot(profile){
     if(lastAngle===angle&&lastProfile===profile)return;
     lastAngle=angle;lastProfile=profile;
     figure.hidden=!profile;
     if(!profile)return;
     const c=graph.getContext('2d');
     const top=Math.max(.15,...profile.trace,...profile.fit,...profile.taught??[]);
     const x=a=>16+508*(a+20)/40,y=v=>125-v*112/top;
     c.clearRect(0,0,540,142);
     function path(color,points,width){
      c.strokeStyle=color;c.lineWidth=width;c.beginPath();
      for(const [a,b] of points)c.lineTo(a,b);
      c.stroke();
     }
     path('#59636e',[[16,125],[524,125]],2);
     path('#b3bdc7',[[x(angle),6],[x(angle),134]],2);
     const i=Math.round((angle+20)/2);
     for(const [key,tag] of [['trace',trace],['fit',fit]]){
      path(tag.style.color,profile[key].map((v,j)=>[x(profile.angles[j]),y(v)]),4);
      tag.textContent=(key==='trace'?profile.angles[i]+'° · Trace ':'Fit ')+profile[key][i].toFixed(3);
     }
     taught.hidden=!profile.taught;
     if(profile.taught){
      const j=[1,7,10,13,19].indexOf(i);
      taught.textContent='● Taught'+(j===-1?'':' '+profile.taught[j].toFixed(3));
      c.fillStyle=taught.style.color;
      profile.taught.forEach((v,k)=>{
       c.beginPath();c.arc(x([-18,-6,0,6,18][k]),y(v),6,0,Math.PI*2);c.fill();
      });
     }
    }
    el('small',wrap,'One white light · finest grid · no scene reflections. Pause the sweep to keep the light angle. Switch samples to compare the same view.');
    const status=el('div',wrap,'','color:#ffba8d');status.setAttribute('role','status');
    let prev='';
    sync=()=>{
     slider.value=String(angle);value.textContent=(angle>0?'+':'')+angle.toFixed(1)+'°';
     plot(shape==='flat'?mesh.material.userData.neuralAppearance.provenance.grain:null);
     const error=errorMessage();
     const actual=read();
     const key=JSON.stringify([side,pair,pending,error,shape,height,repeats,mapping,relief,!!stop,actual.active,actual.visible]);
     if(key===prev)return;prev=key;
     for(const [slot,{btn,sel}] of Object.entries(slots)){
      sel.value=pair[slot];sel.disabled=btn.disabled=pending;
      btn.setAttribute('aria-pressed',String(slot===side));
      btn.style.backgroundColor=side===slot?'#edb77f':'';btn.style.color=side===slot?'#261707':'';
     }
     track.checked=mesh.material.userData.neuralAppearance.directHeightReads===2;
     focus.disabled=pending;
     track.disabled=pending||mesh.material.userData.neuralAppearance.provenance.directDepth===null;
     mode.disabled=pending||!track.checked;mode.value=mapping;
     size.refresh();strength.refresh();
     strength.line.style.display=track.checked&&mapping==='surface'?'flex':'none';
     hint.textContent=!track.checked?'Fixed UVs. No height shift.':mapping==='surface'
      ?'Preview only. Relief about mean height, with limited travel at grazing angles.'
      :'Original lookup. Resets at the edge of each tile.';
     if(shape==='sphere'&&!Number.isInteger(repeats))hint.textContent+=' Use whole repeats to close the longitude seam.';
     surface.value=shape;play.textContent=stop?'Pause':'Sweep';
     swap.textContent=side==='a'?'Switch to B':'Switch to A';swap.disabled=pending;
     description.textContent=actual.effective&&actual.visible
      ?side.toUpperCase()+' · Showing '+sample(actual.active).label+' · '+actual.appliedRepeats+'×. '+sample(actual.active).note
      :'No verified Grist response.';
     status.textContent=error|| (pending?'Loading selected checkpoint…':'');
    };
    sync();
   },
   async dispose(){closed=true;release();try{session.setView(original);}finally{await session.dispose();}}
  };
 }
};

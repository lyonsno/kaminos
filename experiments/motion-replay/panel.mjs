const colors = {left:'#42efda',right:'#ffb653',spine:'#f1dcff'};
export function paintProjection(canvas,pose){
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,canvas.width,canvas.height);
  if(!pose)return;
  ctx.lineJoin='round';ctx.lineCap='round';
  for(const [key,chain] of [['spine',[0,11,12,13]],['right',[12,14,15,16,18]],['left',[12,19,20,21,23]]]){
    ctx.beginPath();
    chain.forEach((id,i)=>i?ctx.lineTo(...pose.px[id]):ctx.moveTo(...pose.px[id]));
    ctx.lineWidth=10;ctx.strokeStyle='#081316b3';ctx.stroke();
    ctx.lineWidth=4;ctx.strokeStyle=colors[key];ctx.stroke();
    for(const j of chain){
      ctx.beginPath();ctx.arc(...pose.px[j],7,0,2*Math.PI);ctx.fillStyle=colors[key];ctx.fill();
      ctx.strokeStyle='#07171c';ctx.lineWidth=3;ctx.stroke();
    }
  }
}
const stamp=t=>{
  const ms=Math.round(t*1000);
  return Math.floor(ms/60000)+':'+String(Math.floor(ms/1000)%60).padStart(2,'0')+'.'+String(ms%1000).padStart(3,'0');
};
export function makePanel(doc,panel,meta,invoke,signal){
  const win=doc.defaultView;
  const style=doc.createElement('link');
  style.rel='stylesheet';style.href=new URL('./motion.css',import.meta.url).href;
  const resize=()=>win.dispatchEvent(new Event('resize'));
  style.addEventListener('load',resize,{signal});
  doc.head.append(style);
  const root=doc.createElement('section');
  root.id='motion-replay';
  root.innerHTML=`
  <header>
    <div class="mr-brand"><svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2.2"><ellipse cx="16" cy="16" rx="14" ry="7" transform="rotate(42 16 16)"/><ellipse cx="16" cy="16" rx="14" ry="7" transform="rotate(-42 16 16)"/></g><circle cx="16" cy="16" r="3" fill="currentColor"/></svg>
      <b></b><span>Motion replay</span></div>
    <div class="mr-tag"><i></i><span data-ref="count"></span></div>
    <button data-act="exit">Workbench ↗</button>
  </header>
  <div class="mr-sub mr-left"><strong>Camera</strong>
    <button data-act="wide">Full frame</button><button data-act="overlay" title="Show the 3D joints projected onto the original frame">Show fit</button>
  </div>
  <div class="mr-sub mr-right"><strong>3D fit</strong>
    <button data-view="front">Front</button><button data-view="side">Side</button><button data-view="back">Back</button><button data-view="threeQuarter" title="Oblique view from behind">¾</button>
  </div>
  <div class="mr-film"><canvas data-ref="camera"></canvas><canvas data-ref="projection"></canvas></div>
  <div class="mr-scene">
    <div data-ref="notice" role="status"></div>
    <div class="mr-caption"><span>Drag to orbit · Shift to pan · ⌘ scroll to zoom</span><span data-ref="model"></span></div>
  </div>
  <footer>
    <div class="mr-compare">
      <button data-act="mark" title="Measure each 3D change from the current pose">＋ Mark pose</button>
      <div class="mr-deltas" data-ref="diff" hidden>
        <button data-act="recall"></button><button data-act="clear" title="Clear the reference pose">×</button>
        <span>Head / chest <strong></strong></span><span>Chest / pelvis <strong></strong></span>
        <span class="mr-l">L blade / chest <strong></strong></span><span class="mr-r">R blade / chest <strong></strong></span>
      </div>
      <div data-ref="hint"><span class="mr-l">● Left</span><span class="mr-r">● Right</span><span>Mark a frame to measure 3D rotation from it.</span></div>
      <button data-act="zoom" title="Toggle between an eight-second window and the whole take">Zoom time</button>
    </div>
    <div class="mr-track">
      <div data-ref="ruler"></div>
      <div data-ref="ticks"></div>
      <input type="range" min="0" step="any" aria-label="Scrub both views" data-ref="range">
    </div>
    <div class="mr-transport">
      <button data-act="prev" aria-label="Previous frame" title="Previous frame  ←">❮</button>
      <button data-act="play" title="Play or pause  Space">▶ Play</button>
      <button data-act="next" aria-label="Next frame" title="Next frame  →">❯</button>
      <select aria-label="Playback speed"><option value=".25">¼×</option><option value=".5">½×</option><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option></select>
      <span class="mr-time" data-ref="time"></span>
      <span data-ref="frame"></span><div data-ref="marks"></div>
    </div>
  </footer>`;
  const find=s=>root.querySelector(s);
  const ref=Object.fromEntries([...root.querySelectorAll('[data-ref]')].map(el=>[el.dataset.ref,el]));
  const btn=Object.fromEntries([...root.querySelectorAll('[data-act]')].map(el=>[el.dataset.act,el]));
  find('.mr-brand b').textContent=meta.label;
  ref.model.textContent=meta.source+' · Rigid hands';
  for(const el of [ref.camera,ref.projection]){
    el.width=meta.width;el.height=meta.height;
  }
  const enter=doc.createElement('button');enter.type='button';
  enter.textContent='Show motion replay';panel.append(enter);
  doc.body.append(root);
  let state,zoom=false,low=0,high=meta.duration;
  const run=(name,input)=>invoke(name,input).catch(e=>{ref.notice.textContent=e.message;});
  const on=(el,event,fn)=>el.addEventListener(event,fn,{signal});
  function ruler(center){
    low=zoom?Math.max(0,Math.min(meta.duration-8,center-4)):0;
    high=zoom?Math.min(meta.duration,low+8):meta.duration;
    ref.range.min=low;ref.range.max=high;
    ref.ruler.replaceChildren();ref.ticks.replaceChildren();
    const interval=zoom?1:Math.max(1,Math.ceil(high/8/5)*5);
    for(let t=Math.ceil(low/interval)*interval;t<high;t+=interval){
      const label=doc.createElement('span');
      label.textContent=stamp(t).split('.')[0];
      label.style.left=(100*(t-low)/(high-low))+'%';
      ref.ruler.append(label);
    }
    for(const mark of meta.marks??[]){
      if(mark.t<low || mark.t>high)continue;
      const tick=doc.createElement('i');
      tick.style.left=100*(mark.t-low)/(high-low)+'%';
      ref.ticks.append(tick);
    }
  }
  ruler(0);
  for(const m of meta.marks??[]){
    const b=doc.createElement('button');b.type='button';b.textContent=m.label;
    b.title='Jump to '+stamp(m.t);
    on(b,'click',()=>run('seek',m.t));
    ref.marks.append(b);
  }
  on(enter,'click',()=>run('focus',true));
  on(btn.exit,'click',()=>run('focus',false));
  on(btn.play,'click',()=>run('play'));
  on(ref.camera,'click',()=>run('play'));
  on(btn.prev,'click',()=>run('step',-1));
  on(btn.next,'click',()=>run('step',1));
  on(btn.mark,'click',()=>run('mark'));
  on(btn.clear,'click',()=>run('unmark'));
  on(btn.recall,'click',()=>run('recall'));
  on(btn.overlay,'click',()=>run('overlay',!state.overlay));
  on(btn.wide,'click',()=>run('wide',!state.wide));
  on(btn.zoom,'click',()=>{zoom=!zoom;ruler(state.time??0);update(state);});
  on(find('select'),'change',event=>run('speed',Number(event.target.value)));
  root.querySelectorAll('[data-view]').forEach(b=>on(b,'click',()=>run('view',b.dataset.view)));
  on(ref.range,'input',()=>run('seek',Number(ref.range.value)));
  doc.addEventListener('keydown',e=>{
    if(!state?.focused || e.ctrlKey || e.metaKey || e.altKey || e.target?.matches?.('select,textarea,[contenteditable=true]'))return;
    if(!['ArrowLeft','ArrowRight',' ','Escape'].includes(e.key))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(e.key==='Escape')run('focus',false);
    else if(e.key===' '){if(!e.repeat)run('play');}
    else run('step',(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?10:1));
  },{capture:true,signal});
  function focus(on){
    doc.documentElement.classList.toggle('mr-focused',on);
    root.hidden=!on;resize();
  }
  function update(s){
    state=s;
    const t=s.time??0, requested=meta.times[s.target]??t;
    if(zoom && (requested<low || requested>high))ruler(requested);
    ref.range.value=requested;
    root.style.setProperty('--played',(100*(requested-low)/(high-low))+'%');
    root.style.setProperty('--loaded',clampPercent((meta.times[s.coverage]??meta.duration)-low, high-low));
    ref.count.textContent=s.state==='complete'?s.total.toLocaleString('en-US')+' frames · Single camera':s.state+' · '+s.coverage+' / '+s.total;
    ref.time.textContent=stamp(t);
    ref.frame.textContent=s.target!=null?'Seeking '+stamp(requested):'Frame '+(s.frame+1);
    ref.notice.textContent=s.status;
    btn.play.textContent=s.playing?'Ⅱ Pause':'▶ Play';
    btn.mark.disabled=!s.visible;
    btn.overlay.setAttribute('aria-pressed',s.overlay);
    btn.wide.setAttribute('aria-pressed',s.wide);
    btn.zoom.textContent=zoom?'Whole take':'Zoom time';
    root.classList.toggle('mr-wide',s.wide);
    const left=meta.center??meta.width/2;
    const container=ref.camera.parentElement;
    const cropped=meta.width-meta.height*container.clientWidth/Math.max(1,container.clientHeight);
    const fraction=cropped<=0?.5:Math.max(0,Math.min(1,.5+(left-meta.width*.5)/cropped));
    root.style.setProperty('--crop',s.wide?'50%':(100*fraction)+'%');
    const select=find('select');
    if(Number(select.value)!==s.rate)select.selectedIndex=[.25,.5,1,1.5,2].indexOf(s.rate);
    ref.hint.hidden=s.marked!=null;
    ref.diff.hidden=s.marked==null;
    if(s.marked!=null){
      btn.recall.textContent='↩ '+stamp(meta.times[s.marked]);
      ref.diff.querySelectorAll('strong').forEach((el,i)=>el.textContent=s.compare?s.compare[i].toFixed(1)+'°':'—');
    }
  }
  function clampPercent(x,d){return Math.max(0,Math.min(100,100*x/d))+'%';}
  const size=new ResizeObserver(()=>{if(state)update(state);});
  size.observe(ref.camera.parentElement);
  return {...ref,focus,update,remove(){size.disconnect();focus(false);root.remove();enter.remove();style.remove();}};
}

const labels={
  breath:'Diaphragm',back:'Back',gut:'Belly',pinch:'Fold',liftA:'Rear sling',liftB:'Front sling',
  tail:'Tail diagonal',hip:'Hip diagonal',chest:'Chest diagonal',neck:'Neck diagonal',
  rear:'Rear grip',front:'Front grip',
};
const keys={b:['breath'],a:['rear'],s:['back','gut'],d:['front'],j:['liftA'],k:['pinch'],l:['liftB']};
const css=`
.hector {font:12px/1.4 system-ui;color:#c5cacf;--aqua:#73e1d5;--pink:#ff9681;--amber:#f2c27e}
.hector .controls {display:flex;gap:5px;align-items:stretch}
.hector .controls button {flex:1 1 0;padding:7px 2px;margin:0;font:500 11px system-ui;border-color:#414449;background:#26292d;color:#e2e4e6;cursor:pointer}
.hector .controls button:disabled {opacity:.38;cursor:default}
.hector .controls button:enabled:hover {border-color:var(--accent,#a8acb5)}
.hector .controls button:focus-visible {outline:2px solid ivory}
.hector .controls button[aria-pressed=true] {background:var(--accent);color:#14202a;border-color:var(--accent)}
.hector .controls kbd {font:bold 12px ui-monospace,monospace;display:block;color:var(--accent);margin:1px 0 4px}
.hector .controls [aria-pressed=true] kbd {color:inherit}
.hector .group {margin:14px 0 6px;display:flex;align-items:center;justify-content:space-between;gap:6px;color:#eee}
.hector .group strong {font-weight:550;font-size:12px}
.hector .group label {display:flex;align-items:center;gap:4px;color:#b8bdc2}
.hector small,.hector p {font-size:11px;line-height:1.5;color:#aab1ba}
.hector p {margin:7px 0 0}
.hector [role=alert] {color:var(--pink)}
.hector .muscle {display:grid;grid-template-columns:1fr 62px 55px;gap:6px;align-items:center;margin:5px 0}
.hector .muscle output {font-size:11px;text-align:right;color:var(--aqua);font-variant-numeric:tabular-nums}
.hector .muscle input,.hector .muscle .authoring-number-wrap {width:100%;min-width:0}
.hector input[type=checkbox] {accent-color:var(--aqua)}
.hector .manual {display:flex;align-items:center;gap:8px}
.hector .manual .controls {flex:1.1}
.hector .manual small {flex:1}
.hector summary {font-weight:500}
.hector .help strong {color:#e7e9eb}
`;

export function instruments(root,invoke,installNumberDrag) {
  const doc=root.ownerDocument, win=doc.defaultView, events=new AbortController();
  const panel=doc.createElement('section');
  panel.className='hector';
  panel.innerHTML=`<style>${css}</style>
    <div class="controls"><button data-op="play">Pause</button><button data-op="step">+0.1 s</button><button data-op="reset">Reset</button><button data-op="frame">Frame</button></div>
    <div role="alert"></div>
    <div class="group"><strong>Breathing</strong><label><input type="checkbox" data-op="automatic"> Pace diaphragm</label></div>
    <div class="manual"><div class="controls" data-keys="b"></div><small>Hold B to inhale. Release to exhale.</small></div>
    <div class="group"><strong>Crawl</strong><small>Click to latch · Hold keys</small></div>
    <div class="controls" data-keys="asd"></div>
    <p>Grip the front, tuck, switch to the rear grip and let him stretch.</p>
    <div class="group"><strong>Chest arch</strong><small data-arch></small></div>
    <div class="controls" data-keys="jkl"></div>
    <div class="group"><strong>Bookmark</strong><small data-mark>In this session</small></div>
    <div class="controls"><button data-op="mark">Set mark</button><button data-op="restore" disabled>Return paused</button></div>
    <div class="group"><strong>Muscles</strong><label><input type="checkbox" data-op="wires"> Show all links</label></div>
    <details><summary>Individual pulls &amp; tensions</summary>
    <small>Drag activation (%) or click to type. Right column shows peak cable tension in model units.</small>
    <div data-muscles></div></details>
    <details class="help"><summary>How to read Hector</summary>
    <p><strong>Air</strong> is gas relative to relaxed capacity. Debt rises by 1.4% of that capacity each second. Inflow pays it down. This is an abstract breathing task.</p>
    <p><strong>Travel</strong> measures his center of mass against the ruler. A bright sole has traction only where it touches the floor. The foot readouts show load and slip.</p>
    <p><strong>Fold</strong> pulls the peak down. Release it and watch what stays put. Try loading both slings together, then relax.</p>
    <p><strong>Return</strong> restores the body, including momentum and inputs. Reset starts a fresh body and keeps the bookmark until you leave the experiment.</p></details>`;
  root.append(panel);
  const one=q=>panel.querySelector(q), op=name=>one('[data-op="'+name+'"]');
  const error=one('[role=alert]');
  const call=(name,input)=>{
    error.textContent='';
    return invoke(name,input).catch(e=>{error.textContent=e.message;});
  };
  const buttons=[],fields=[],down=new Set();
  let state;
  for (const row of panel.querySelectorAll('[data-keys]')) {
    for (const key of row.dataset.keys) {
      const names=keys[key], button=doc.createElement('button');
      button.type='button';
      button.dataset.key=key;
      button.style.setProperty('--accent',key==='k'?'var(--pink)':'asd'.includes(key)?'var(--amber)':'var(--aqua)');
      button.innerHTML='<kbd>'+key.toUpperCase()+'</kbd>'+(key==='s'?'Tuck':labels[names[0]]);
      const active=()=>names.every(n=>state.target[n]>0);
      button.onclick=()=>pull(key,key==='b'&&state.automatic?1:Number(!active()));
      buttons.push({button,active});
      row.append(button);
    }
  }
  function pull(key,value) {
    call('drive',Object.fromEntries(keys[key].map(n=>[n,value])));
  }
  for (const [name,label] of Object.entries(labels)) {
    if (name==='rear'||name==='front') continue;
    const row=doc.createElement('div');
    row.className='muscle';
    row.innerHTML='<span>'+label+'</span><input type="number" min="0" max="100" step="any" aria-label="'+label+' activation"><output></output>';
    one('[data-muscles]').append(row);
    const input=row.querySelector('input'),output=row.querySelector('output');
    const drag=installNumberDrag({grip:row.firstChild,input,step:1});
    input.oninput=()=>{if (input.value!==''&&input.validity.valid) call('drive',{[name]:Number(input.value)/100});};
    input.onkeydown=e=>{if (e.key==='Enter') input.blur();};
    input.onblur=()=>{input.value=String(state.target[name]*100);};
    fields.push({input,output,drag,name});
  }
  function release() {for (const key of down) pull(key,0);down.clear();}
  const listen=(type,fn)=>win.addEventListener(type,fn,{capture:true,signal:events.signal});
  listen('keydown',e=>{
    const key=e.key.toLowerCase();
    if (!Object.hasOwn(keys,key)||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||
        !panel.getClientRects().length||
        (!panel.contains(e.target)&&(e.target!==doc.body||win.kaminosSelection?.read().ids.length))||
        e.target.closest?.('input:not([type=checkbox]),textarea,select,[contenteditable=true],[role=dialog]')) return;
    e.preventDefault();e.stopImmediatePropagation();
    if (!e.repeat) {down.add(key);pull(key,1);}
  });
  listen('keyup',e=>{
    const key=e.key.toLowerCase();
    if (down.delete(key)) {e.preventDefault();e.stopImmediatePropagation();pull(key,0);}
  });
  listen('blur',release);
  for (const name of ['automatic','wires']) op(name).onchange=()=>call(name,op(name).checked);
  for (const name of ['mark','restore','reset','frame']) op(name).onclick=()=>call(name);
  op('step').onclick=()=>call('advance',state.hz/10);
  op('play').onclick=()=>call('play',!state.playing);
  const arch=one('[data-arch]'),mark=one('[data-mark]');
  function content(node,message) {if (node.textContent!==message) node.textContent=message;}
  return {
    sync(next) {
      state=next;
      content(op('play'),state.playing?'Pause':'Run');
      op('automatic').checked=state.automatic;
      op('wires').checked=state.wires;
      op('restore').disabled=state.mark===null;
      content(mark,state.mark===null?'In this session':(state.mark/state.hz).toFixed(2)+' s');
      content(arch,state.height<0?'Inverted':'Raised');
      arch.style.color=state.height<0?'var(--pink)':'var(--aqua)';
      for (const {button,active} of buttons) button.setAttribute('aria-pressed',String(active()));
      for (const {name,input,output} of fields) {
        if (doc.activeElement!==input && !input.hasAttribute('data-number-drag-active')) {
          const value=String(+(state.target[name]*100).toFixed(4));
          if (input.value!==value) input.value=value;
        }
        const peak=Math.max(...state.cables.filter(c=>c.name===name).map(c=>c.force));
        content(output,peak<.05?'slack':peak.toFixed(1));
      }
    },
    dispose(){events.abort();for(const {drag} of fields) drag.dispose();panel.remove();},
  };
}

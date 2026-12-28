import {drives} from './body.mjs';
import {trials} from './feasibility.mjs';
import {lift,plant} from './diagnostic.mjs';
import {task} from './task.mjs';

export function instruments(root,invoke,installNumberDrag) {
  const doc=root.ownerDocument,panel=doc.createElement('section');
  panel.className='h02';
  panel.innerHTML=`<style>
    .h02 {font:12px/1.4 system-ui;color:#d1d5d9}
    .h02 .row {display:flex;gap:5px;margin-bottom:6px;align-items:stretch}
    .h02 .row button {flex:1 1 0;padding:7px 0;font:500 11px system-ui;cursor:pointer;
      color:#eceff1;background:#282b30;border-color:#444850}
    .h02 .row button:disabled {opacity:.4;cursor:default}
    .h02 .row button:enabled:hover {border-color:#83eddc}
    .h02 button:focus-visible {outline:2px solid #e8f3e3}
    .h02 .row [data-op="replay"] {color:#ffda9f;border-color:#745930;background:#392d1e}
    .h02 .row [data-op="fork"] {color:#82f7e6;border-color:#317268;background:#103c38}
    .h02 .group {display:flex;align-items:center;justify-content:space-between;gap:5px;margin:12px 0 6px}
    .h02 .group strong {font-weight:550;color:#f7f5ef}
    .h02 .group label {display:flex;align-items:center;gap:5px;font-size:11px}
    .h02 input[type=checkbox] {accent-color:#74f3df}
    .h02 .muscle {display:grid;grid-template-columns:1fr 68px 56px;gap:4px;align-items:center;margin:5px 0}
    .h02 .muscle input,.h02 .muscle .authoring-number-wrap {width:100%;min-width:0}
    .h02 .muscle output {text-align:right;font:11px Menlo,monospace;color:#84e4d4}
    .h02 small,.h02 p {color:#b3bcc6;font-size:11px;line-height:1.5}
    .h02 p {margin:7px 0}
    .h02 [role=alert] {color:#ff9681}
    .h02 summary {cursor:pointer}
  </style>
  <div class="row"><button data-op="play">Pause</button><button data-op="step">+0.1 s</button><button data-op="frame">Frame</button></div>
  <div role="alert"></div>
  <div class="group"><strong>Feasibility</strong><small>Scripted · CPU</small></div>
  <div class="row"><button data-op="rise">Rise &amp; walk</button><button data-op="crawl">Crawl</button><button data-op="miss">Topple</button></div>
  <div class="row"><button data-op="stroll">Slow rise &amp; walk</button><button data-op="walk">Walk from high</button></div>
  <div class="group"><strong>Start a trial</strong><small>Manual · unscored</small></div>
  <div class="row"><button data-op="low">Four pads</button><button data-op="high">Hind feet</button></div>
  <div class="row"><button data-op="replay">Replay step &amp; fall</button><button data-op="fork">Fork now</button></div>
  <p data-hint></p>
  <div class="group"><strong>Snapshot</strong><small data-mark></small></div>
  <div class="row"><button data-op="snapshot">Save instant</button><button data-op="restore">Restore</button><button data-op="solo">Keep B</button></div>
  <div class="group"><strong>Breathing</strong><label><input type="checkbox" data-op="automatic"> Pace diaphragm</label></div>
  <div class="row"><button data-op="inhale">Inhale</button><button data-op="release">Release</button><button data-op="limp">Go limp</button></div>
  <div class="group"><strong>Legs</strong><small>Muscle presets</small></div>
  <div class="row"><button data-op="lift">Lift left</button><button data-op="plant">Extend left</button><button data-op="swing">Lift right</button></div>
  <details><summary>32 drives &amp; cable tensions</summary>
    <p>Drag a name or type excitation in percent. The last column gives current tension in Mg. Edits override that drive in the replay.</p>
    <div data-fields></div></details>
  <details><summary>Reading the plate</summary>
    <p>The pink dot tracks the center of mass. Arrows show the last vertical ground impulses. The floor is marked in leg lengths. The two limb pairs share a side view and may overlap.</p>
    <p>Pressure relative to ambient runs vertically against chest area, over the last eight seconds. Only intake past dead space replenishes reserve.</p>
    <p>Work counts positive energy from commanded shortening. Effort integrates mean squared activation. The scripts drive muscles 30 times a second. Rise and Topple both start low. Topple shifts weight more slowly and aims a little farther back.</p>
    <p>Fork freezes the clock. A continues the old commands when you run. Edit B and keep it, or restore the single saved instant.</p>
  </details>`;
  root.append(panel);
  const one=selector=>panel.querySelector(selector);
  const op=name=>one('[data-op="'+name+'"]'),error=one('[role=alert]');
  let state;
  function call(name,input) {
    error.textContent='';
    return invoke(name,input).catch(e=>{error.textContent=e.message;});
  }
  for(const trial of Object.keys(trials))op(trial).onclick=()=>call('sandbox',{trial});
  for(const stance of ['low','high']) op(stance).onclick=()=>call('reset',{stance});
  for(const name of ['frame','snapshot','restore','replay','fork','solo']) op(name).onclick=()=>call(name);
  op('play').onclick=()=>call('play',!state.playing);
  op('automatic').onchange=()=>call('automatic',op('automatic').checked);
  op('step').onclick=()=>call('step',task.hz/10);
  const swing=Object.fromEntries(Object.entries(lift).map(([k,v])=>[k.replace('left','right'),v]));
  for(const [name,patch] of Object.entries({lift,plant,swing,limp:drives.map(()=>0),
    inhale:{diaphragm:.72},release:{diaphragm:0}}))
    op(name).onclick=()=>call('applyAction',patch);
  const fields=drives.map(({name},i)=>{
    const row=doc.createElement('div');
    row.className='muscle';
    row.innerHTML='<span>'+name+'</span><input type="number" min="0" max="100" step="any" aria-label="'+name+' excitation"><output></output>';
    one('[data-fields]').append(row);
    const input=row.querySelector('input'),output=row.querySelector('output');
    const drag=installNumberDrag({grip:row.firstChild,input,step:1});
    input.oninput=()=>{
      if(input.value!==''&&input.validity.valid) call('applyAction',{[name]:Number(input.value)/100});
    };
    input.onkeydown=e=>{if(e.key==='Enter') input.blur();};
    input.onblur=()=>{input.value=String(+(state.action[i]*100).toFixed(4));};
    return {input,output,drag};
  });
  const hint=one('[data-hint]'),mark=one('[data-mark]');
  function label(node,value) {if(node.textContent!==value)node.textContent=value;}
  return {
    sync(s) {
      state=s;
      if(s.failure) label(error,'Stopped at tick '+s.failure.tick+' · '+s.failure.message);
      label(op('play'),s.playing?'Pause':'Run');
      op('automatic').checked=s.automatic;
      op('restore').disabled=s.mark===null;
      op('solo').disabled=!s.reference;
      for(const name of ['play','step','snapshot','fork']) op(name).disabled=!!s.failure;
      label(mark,s.mark===null?'None saved':(s.mark/task.hz).toFixed(2)+' s');
      label(hint,s.reference?'A keeps its commands. Change B below, then run both from this instant.':
        s.sandbox?trials[s.sandbox]+' · Fork at any instant. Release holds the diaphragm off on the edited copy.':
        'Try the replay. Fork as the gold foot lands, then lift the right leg and run.');
      for(const [i,{input,output}] of fields.entries()) {
        if(doc.activeElement!==input && !input.hasAttribute('data-number-drag-active')){
          const value=String(+(s.action[i]*100).toFixed(4));
          if(input.value!==value)input.value=value;
        }
        const cable=s.cables[i];
        label(output,cable.slack?'slack':cable.tension.toFixed(2));
      }
    },
    dispose(){for(const {drag} of fields)drag.dispose();panel.remove();},
  };
}

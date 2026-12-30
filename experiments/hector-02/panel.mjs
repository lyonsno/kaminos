import {mountPlaybackControls} from '../../src/playback-controls.mjs';
import {chestDrives,drivesFor} from './chest.mjs';
import {trialsFor} from './feasibility.mjs';
import {lift,plant} from './diagnostic.mjs';
import {task} from './task.mjs';
import {styles} from './style.mjs';

const f=n=>n.toFixed(3);
const percent=n=>Math.round(n*100)+'%';
const names={H:'Head',N:'Neck',B:'Belly',P:'Pelvis',V:'Lower belly',D0:'Hip',M:'Diaphragm'};
const label=id=>names[id]??id.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase());
const number=id=>chestDrives.findIndex(d=>d.name===id);
const pins=b=>[...Object.keys(b.overrides),...b.pulls.map(p=>p.node)];
function details(b,part) {
  if(part?.drive) {
    const i=number(part.drive),c=b.cables[i];
    return 'Drive '+percent(b.action[i])+'   Active '+percent(b.activation[i])+
      '\nTension '+f(c.tension)+' Mg   '+(c.slack?'Slack':'Loaded')+'\nLength '+f(c.length)+'   Rest '+f(c.rest);
  }
  if(!part?.node)return '';
  const p=b.nodes[part.node],c=b.contacts.find(c=>c.name===part.node);
  return 'x '+f(p.x)+'   y '+f(p.y)+(c?'\nPad '+c.pad+'   Slip '+f(c.slip):'');
}
function numbers(b) {
  return 'Flow '+f(b.flow)+'   Gas '+f(b.gas)+'\nPressure '+f(b.pressure)+'   Area '+f(b.area)+
    '\nReserve '+percent(b.reserve/b.capacity)+'   Strength '+percent(b.strength)+'\nBreaths '+b.cycles+
    '   Work '+f(b.work)+'\nEffort '+f(b.effort)+'   COM '+f(b.com.x)+', '+f(b.com.y)+
    '\nFeet L '+f(b.loads.leftFoot)+'   R '+f(b.loads.rightFoot)+
    '\nHands L '+f(b.loads.leftHand)+'   R '+f(b.loads.rightHand)+
    (b.chest?'\nAbdominal pressure '+f(b.respiration.abdominalPressure)+
      '\nRecoil   Lung '+f(b.respiration.lungRecoil)+'   Wall '+f(b.respiration.wallRecoil)+
      '\nContents '+percent(b.chest.contents)+'   Lung k '+b.chest.lung+'   Wall k '+b.chest.wall:'');
}
function graph(node,points) {
  const c=node.getContext('2d'),w=node.width,h=node.height;
  c.clearRect(0,0,w,h);if(!points.length)return;
  const x=points.map(p=>p.area),y=points.map(p=>p.pressure);
  const lo=Math.min(...x),top=Math.max(1,...y);
  const dx=Math.max(.001,Math.max(...x)-lo),dy=Math.max(.001,top-Math.min(1,...y));
  const line=(points,color)=>{c.beginPath();for(const p of points)c.lineTo(...p);c.strokeStyle=color;c.lineWidth=2;c.stroke();};
  const Y=p=>8+(top-p)*(h-16)/dy;
  line([[0,Y(1)],[w,Y(1)]],'#30505c');
  const path=points.map(p=>[8+(p.area-lo)*(w-16)/dx,Y(p.pressure)]);
  line(path,'#75edd8');c.beginPath();c.arc(...path.at(-1),4,0,Math.PI*2);c.fillStyle='#ffca8b';c.fill();
}

// A reference can be inspected but never driven. The command, tension, pin
// and editability of a row all come from the same selected animal.
export function driveTable(fields,summary,hint,call){
  let body,readOnly;
  const value=i=>String(+(body.action[i]*100).toFixed(4));
  for(const [i,{input}] of fields.entries()){
    input.oninput=()=>{
      if(readOnly){input.value=value(i);return;}
      if(input.value!==''&&input.validity.valid)call('applyAction',{[drivesFor(body)[i].name]:Number(input.value)/100});
    };
    input.onkeydown=e=>{if(e.key==='Enter')input.blur();};
    input.onblur=()=>{input.value=value(i);};
  }
  return s=>{
    readOnly=!!s.reference&&s.part?.lane==='A';
    body=readOnly?s.reference:s;
    const drives=drivesFor(body);
    const prefix=s.reference?readOnly?'A · ':'B · ':'';
    summary.textContent=prefix+drives.length+' drives and tensions'+(readOnly?' · read-only':'');
    hint.textContent=readOnly?'Original commands and tensions in Mg. Select B to edit.':
      'Drag a name or type a percentage to pin a command. The last column shows tension in Mg. Remove pins on the stage.';
    for(const [i,{input,output,row}] of fields.entries()){
      input.disabled=readOnly;
      if(readOnly||input.ownerDocument.activeElement!==input&&!input.hasAttribute('data-number-drag-active'))input.value=value(i);
      row.firstChild.textContent=prefix+drives[i].name;
      row.dataset.pinned=Object.hasOwn(body.overrides,drives[i].name);
      output.textContent=f(body.cables[i].tension);
    }
  };
}

export function instruments({controls,asset,invoke,initial,root}) {
  const {document:doc,installNumberDrag}=controls;
  const drives=drivesFor(initial),trials=trialsFor(initial.chest),version=initial.chest?'03':'02';
  const title=part=>part?label(part.drive??part.node):'Hector '+version;
  const make=tag=>doc.createElement(tag);
  const panel=make('section'),stage=make('div'),style=make('style');
  panel.className='h02-inspector';stage.className='h02-stage';style.textContent=styles;
  stage.innerHTML=`
    <nav class="h02-bar" aria-label="Hector controls">
      <span class="h02-title">Hector<sup>${version}</sup></span>
      <select aria-label="Trial" data-ui="trial">
        <optgroup label="Scripted">${Object.entries(trials).map(([id,text])=>'<option value="'+id+'">'+text+'</option>').join('')}
        <option value="replay">Step &amp; fall</option></optgroup>
        <optgroup label="Manual"><option value="low">Four pads</option><option value="high">Hind feet</option></optgroup>
      </select>
      <button data-ui="fresh" title="Start this trial from scratch without pins or recorded edits">New run</button>
      <div><button data-mode="hand" title="Pull a body part">Grab</button><button data-mode="drive" title="Drag a cable up or down">Muscle</button></div>
      <select data-ui="channel" aria-label="Muscle target"><option value="">Pick on body</option>
        ${drives.map(d=>'<option value="'+d.name+'">'+label(d.name)+'</option>').join('')}</select>
      <div aria-label="Choose a side"><button data-side="both">Both</button><button data-side="left" title="Reach the gold side">● Left</button><button data-side="right" title="Reach the turquoise side">● Right</button></div>
      <button data-ui="pin" title="Keep the next hold after release, or hold Shift while releasing">Pin next</button>
      <div data-ui="view"><button data-ui="out" title="Zoom out">−</button><button data-ui="frame" title="Center both animals">Fit</button><button data-ui="in" title="Zoom in">+</button></div>
      <div><button data-ui="inspect" title="Show precise measurements">Inspect</button><button data-ui="tools" title="Toggle the scene outliner">Scene</button></div>
    </nav>
    <div class="h02-status"></div><div class="h02-pins"></div>
    <div class="h02-hint" hidden></div><div class="h02-error" role="alert"></div>`;
  panel.innerHTML=`<h3></h3><output data-focus></output><output data-vitals></output>
    <details open><summary>Pressure × area · last 8 s</summary><canvas width="424" height="128"></canvas></details>
    <details><summary data-table></summary>
      <p data-instructions></p>
      <div data-fields></div></details>
    <details><summary>Reading Hector</summary><p>Gold is left, turquoise is right. A thicker cable is active. A taut, bright one is loaded. The pink arch separates the chest and belly. Air dots track measured flow, the chest fill tracks reserve. Fading muscles have less strength.</p>
      ${initial.chest?'<p>Violet lifts the top rib against the neck. Mint braces the bottom rib against the pelvis. The dot inside the belly carries weight. Its ring widens under compression. The three breathing trials name the active commands. Other cables can still carry passive loads.</p>':''}
      <p>Load spreads light beneath a pad. Streaks show slip. The pink dot projects the center of mass onto the support line. Lengths use leg lengths and forces use body weight. The gas reading is a ratio to ambient pressure.</p>
      <p>A keeps its recorded inputs and continues its own program. B takes your edits. Rewind and intervene to replace the future in B. Replay runs the recorded take. A saved instant restores as its own run.</p></details>`;
  stage.append(style);
  const one=selector=>stage.querySelector(selector),ui=name=>one('[data-ui="'+name+'"]');
  const err=one('.h02-error'),hint=one('.h02-hint'),status=one('.h02-status'),pinList=one('.h02-pins');
  const more=make('div');
  more.innerHTML=`<label><input type="checkbox"> Pace diaphragm</label>
    <label>Pin preset <select aria-label="Pin preset"><option value="">Choose…</option><option value="lift">Lift left</option>
    <option value="plant">Extend left</option><option value="swing">Lift right</option><option value="inhale">Diaphragm 72%</option>
    <option value="off">Diaphragm off</option><option value="limp">Go limp</option></select></label>
    <p>Shift-release pins a hold. Escape lets go. Tab returns to object editing. Space pauses.</p>`;
  let state=initial;
  const showError=e=>{err.textContent=e.message||String(e);};
  function call(name,input) {
    err.textContent='';
    return invoke(name,input).catch(showError);
  }
  const transport=mountPlaybackControls({document:doc,root:stage,label:'Hector playback',extra:more,
    read:()=>({playing:state.playing,time:(state.tick-state.start)/task.hz,duration:(state.end-state.start)/task.hz,
      stepSeconds:1/task.hz,rate:state.rate,busy:!!state.failure}),
    invoke(name,input) {
      switch(name) {
        case 'play':case 'pause':return invoke('play',name==='play');
        case 'step':return input.direction>0?invoke('step',1):invoke('seek',{tick:Math.max(state.start,state.tick-1)});
        case 'seek':return invoke('seek',{tick:state.start+Math.round(input.seconds*task.hz)});
        case 'rate':return invoke('rate',input.rate);
        case 'replay':return invoke('restart');
      }
    }});
  for(const [name,text,title] of [['snapshot','Save','Remember this instant'],['restore','Restore','Restore saved instant'],
      ['fork','Fork','Freeze here and compare two takes'],['solo','Keep B','Close A and keep playing B']]){
    const button=make('button');button.type='button';button.dataset.ui=name;button.textContent=text;button.title=title;
    button.onclick=()=>call(name);one('.playback-actions').append(button);
  }
  ui('trial').onchange=e=>{
    const id=e.target.value;
    if(id==='replay')call('replay');
    else if(Object.hasOwn(trials,id))call('sandbox',{trial:id});
    else call('reset',{stance:id});
  };
  for(const node of stage.querySelectorAll('[data-mode],[data-side]'))node.onclick=()=>
    call('tool',node.dataset.mode?{mode:node.dataset.mode,drive:null}:{side:node.dataset.side});
  ui('channel').onchange=e=>call('tool',{mode:'drive',drive:e.target.value||null});
  ui('pin').onclick=()=>state.held&&!state.grabbing?call('release'):call('tool',{pin:!state.tool.pin});
  ui('fresh').onclick=()=>call('fresh');
  ui('frame').onclick=()=>call('frame');
  ui('out').onclick=()=>call('zoom',1/1.24);ui('in').onclick=()=>call('zoom',1.24);
  for(const id of ['inspect','tools'])ui(id).onclick=()=>call('tool',{[id]:!state.tool[id]});
  more.querySelector('input').onchange=e=>call('automatic',e.target.checked);
  const swing=Object.fromEntries(Object.entries(lift).map(([k,v])=>[k.replace('left','right'),v]));
  more.querySelector('select').onchange=e=>{
    const presets={lift,plant,swing,inhale:{diaphragm:.72},off:{diaphragm:0},limp:drives.map(()=>0)};
    if(e.target.value)call('applyAction',presets[e.target.value]);
    e.target.value='';
  };
  const fields=drives.map(({name})=>{
    const row=make('div');
    row.className='muscle';
    row.innerHTML='<span>'+name+'</span><input type="number" min="0" max="100" step="any" aria-label="'+name+' excitation"><output></output>';
    panel.querySelector('[data-fields]').append(row);
    const input=row.querySelector('input'),output=row.querySelector('output');
    const drag=installNumberDrag({grip:row.firstChild,input,step:1});
    return {input,output,drag,row};
  });
  const syncDrives=driveTable(fields,panel.querySelector('[data-table]'),panel.querySelector('[data-instructions]'),call);
  const enter=make('button');enter.textContent='Interact with Hector';enter.onclick=()=>call('enter');
  root.append(enter);
  const mounted=controls.mountObject({asset,properties:panel,playback:stage});
  let pinKey='',lastFailure;
  function sync(s,tracks) {
    state=s;transport.update();
    if(lastFailure!==s.failure){err.textContent=s.failure?'Stopped at tick '+s.failure.tick+' · '+s.failure.message:'';lastFailure=s.failure;}
    const {tool:t,part}=s;
    doc.body.classList.toggle('hector-live',s.editing);
    doc.body.classList.toggle('hector-inspect',s.editing&&t.inspect);
    doc.body.classList.toggle('hector-tools',s.editing&&t.tools);
    stage.style.display=s.editing?'':'none';
    enter.hidden=s.editing;
    ui('trial').value=s.sandbox??(s.demo?'replay':s.stance);
    ui('channel').hidden=t.mode!=='drive';ui('channel').value=t.drive??'';
    for(const button of stage.querySelectorAll('[data-mode]'))button.setAttribute('aria-pressed',button.dataset.mode===t.mode);
    for(const button of stage.querySelectorAll('[data-side]'))button.setAttribute('aria-pressed',button.dataset.side===t.side);
    for(const name of ['pin','inspect','tools'])ui(name).setAttribute('aria-pressed',t[name]);
    ui('pin').textContent=s.held&&!s.grabbing?'Let go':t.pin?'Pin armed':'Pin next';
    ui('restore').disabled=s.mark===null;
    ui('restore').title=s.mark===null?'Save an instant first':'Restore tick '+s.mark;
    ui('solo').hidden=!s.reference;ui('fork').hidden=!!s.reference;
    ui('fork').disabled=ui('snapshot').disabled=!!s.failure;
    more.querySelector('input').checked=s.automatic;
    const newKey=JSON.stringify(pins(s));
    if(newKey!==pinKey){
      pinKey=newKey;pinList.replaceChildren();
      for(const id of pins(s)){
        const b=make('button');b.textContent=label(id)+'  ×';b.title='Unpin '+label(id);
        b.onclick=()=>call('unpin',id);pinList.append(b);
      }
      if(pins(s).length>1){
        const b=make('button');b.textContent='Clear pins';b.onclick=()=>call('unpin');pinList.prepend(b);
      }
    }
    status.hidden=!!s.reference;
    const kind=s.sandbox||s.demo?'Scripted':'Manual';
    const description=s.held?(s.held.drive?'Driving ':'Holding ')+title(s.held):
      t.mode==='drive'?t.drive?'Drag up or down · '+label(t.drive):'Drag a muscle up or down':
      'Grab his head, belly or foot';
    status.textContent=kind+' · '+(s.playing?'Live':'Paused')+'   /   '+description;
    if(t.inspect||!s.editing){
      const b=part?.lane==='A'&&s.reference?s.reference:s;
      panel.querySelector('h3').textContent=(s.reference?(part?.lane??'B')+' · ':'')+title(part);
      panel.querySelector('[data-focus]').textContent=details(b,part);
      panel.querySelector('[data-vitals]').textContent=(s.reference?'A · Original\n'+numbers(s.reference)+'\n\nB · Your take\n':'')+numbers(s);
      graph(panel.querySelector('canvas'),tracks[b===s?1:0]??[]);
      syncDrives(s);
    }
  }
  function tooltip(hit,x,y,held=false){
    hint.hidden=!hit;if(!hit)return;
    const b=hit.lane==='A'?state.reference:state;if(!b){hint.hidden=true;return;}
    const c=hit.drive?b.cables[number(hit.drive)]:null;
    const note=hit.lane==='A'?'Reference · edit B':held&&!state.playing?'Paused · Shift to pin':c?(c.slack?'Slack':'Loaded')+' · drag ↕':held?'Release to let go':'Drag to pull';
    hint.textContent=title(hit)+' · '+note;
    hint.style.left=Math.max(5,Math.min(stage.clientWidth-hint.offsetWidth-6,x+18))+'px';
    hint.style.top=Math.max(56,Math.min(stage.clientHeight-hint.offsetHeight-61,y-48))+'px';
  }
  return {sync,tooltip,showError,dispose(){
    for(const {drag} of fields)drag.dispose();
    transport.dispose();mounted.dispose();enter.remove();
    doc.body.classList.remove('hector-live','hector-tools','hector-inspect');
  }};
}

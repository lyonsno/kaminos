import {resolution,modelRows} from './paint-lip/appearance.mjs';
import checkpoint from './paint-lip/training/checkpoint.json' with {type:'json'};
import {makeSpecimen} from './paint-lip/render.mjs';
import {liftMin,liftMax,curlMax} from './paint-lip/basis.mjs';
import {disposeOwnedSceneTree} from '../workbench-scene-host.mjs';

const modes={learned:'Trained paint · lift + curl',basis:'Authored paint · lift + curl',learnedGeometry:'Trained paint · geometry',lift:'Lift only',window:'Flat window · lift + curl',reference:'Geometric reference'};
const views={
  mark:{position:[.94,2.65,1.20],target:[.49,.36,0],up:[0,1,0],fov:39},
  underside:{position:[2.58,1.25,1.16],target:[.44,.40,0],up:[0,1,0],fov:38},
};
function valid(state) {
  if(!Object.hasOwn(modes,state.mode)) throw Error('Unknown paint-lip representation');
  for(const [key,min,max] of [['lift',liftMin,liftMax],['curl',0,curlMax]]) {
    if(!Number.isFinite(state[key]) || state[key]<min || state[key]>max) throw Error(key+' outside specimen range');
  }
  return state;
}

const modelURL=new URL('./paint-lip/pigment-weights.bin',import.meta.url);
const usesWeights=mode=>mode==='learned' || mode==='learnedGeometry';

async function loadWeights() {
  const response=await fetch(modelURL);
  if(!response.ok) throw Error('Paint-lip model HTTP '+response.status);
  const bytes=await response.arrayBuffer();
  if(bytes.byteLength!==resolution*modelRows*16) throw Error('Incomplete paint-lip model');
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
  if(digest!==checkpoint.modelSha256) throw Error('Paint-lip weights differ from the trained checkpoint');
  return new Float32Array(bytes);
}

export default {
  id:'paint-lip',title:'Peeling paint · layer visibility',
  async create({host,inputs,record,updateInputs}) {
    let state=valid({lift:inputs.lift??.4,curl:inputs.curl??2.1,mode:inputs.mode??'basis'});
    const url=new URL('./paint-lip/correspondence.bin',import.meta.url);
    const response=await fetch(url);
    if(!response.ok) throw Error('Paint-lip atlas HTTP '+response.status);
    const packed=new Int16Array(await response.arrayBuffer());
    let weights,modelFailure;
    try {weights=await loadWeights();} catch(e) {modelFailure=e;}
    if(modelFailure && usesWeights(state.mode)) throw modelFailure;
    const session=await host.scene.open();let asset,specimen;
    try {
      specimen=makeSpecimen(packed,weights);
      specimen.update(state);
      asset=await session.attach(specimen.group,{owned:true,metadata:{label:specimen.group.name,type:'experiment',source:'paint-lip-layer-visibility'}});
      host.scene.select(null);
      session.setView(inputs.view??views.mark);
    } catch(e) {if(specimen && !asset)disposeOwnedSceneTree(specimen.group,[]);await session.dispose();throw e;}
    let sync=()=>{};
    let releaseControls=()=>{};
    const read=()=>({...state,objectId:asset.id,view:session.readView(),source:url.pathname,
      appearance:usesWeights(state.mode)?'trained per-face UV pigment':'authored pigment',
      model:usesWeights(state.mode)?{url:modelURL.pathname,sha256:checkpoint.modelSha256}:null,
      representation:(state.mode==='reference'||state.mode==='learnedGeometry')?'192-segment geometric strip':state.mode==='window'?'two-triangle angular lookup':'fixed-box angular lookup'});
    function apply(changes) {
      const next=valid({...state,...changes});
      if(modelFailure && usesWeights(next.mode)) throw modelFailure;
      specimen.update(next);state=next;session.redraw();sync();
      updateInputs?.({...state,view:session.readView()});
      const effective=read();record({kind:'paint-lip.pose',phase:'applied',requested:changes,effective});return effective;
    }
    const operations={setLift:lift=>apply({lift}),setCurl:curl=>apply({curl}),setMode:mode=>apply({mode}),
      setView(view){session.setView(view);updateInputs?.({...state,view:session.readView()});return read();},
      frame(name='mark'){if(!Object.hasOwn(views,name))throw Error('Unknown inspection view');return operations.setView(views[name]);}};
    return {read,operations,
      mount({root,document,invoke}) {
        releaseControls();
        const el=tag=>document.createElement(tag);
        const mode=el('select'),status=el('div'),fields={};
        status.setAttribute('role','status');mode.setAttribute('aria-label','Representation');
        for(const [value,title] of Object.entries(modes)){const option=el('option');option.value=value;option.textContent=title;option.disabled=Boolean(modelFailure && usesWeights(value));mode.append(option);}
        const row=(...controls)=>{const label=el('label');label.append(...controls);root.append(label);return label;};
        const call=(name,value)=>invoke(name,value).catch(e=>{status.textContent=e.message;sync();});
        row(mode);mode.addEventListener('change',()=>call('setMode',mode.value));
        const disposers=[];
        for(const [key,title,min,max,operation] of [['lift','Tip lift',liftMin,liftMax,'setLift'],['curl','Curl (rad)',0,curlMax,'setCurl']]){
          const grip=el('span'),input=el('input');grip.textContent=title+' ';input.type='number';
          input.min=String(min);input.max=String(max);input.step='any';input.className='transform-input';input.setAttribute('aria-label',title);
          fields[key]=input;row(grip,input);
          input.addEventListener('change',()=>call(operation,input.valueAsNumber));
          input.addEventListener('input',()=>{if(input.readOnly && input.validity.valid)call(operation,input.valueAsNumber);});
          disposers.push(host.controls.installNumberDrag({input,grip,step:.01}));
        }
        const buttons=el('div');
        for(const [name,title] of [['mark','Oxide mark'],['underside','Under lip']]){const b=el('button');b.type='button';b.textContent=title;b.addEventListener('click',()=>call('frame',name));buttons.append(b);}
        root.append(buttons,status);
        if(modelFailure) status.textContent='Trained paint unavailable. '+modelFailure.message;
        sync=()=>{mode.value=state.mode;for(const [k,input] of Object.entries(fields))input.value=String(Number(state[k].toFixed(4)));};
        sync();
        releaseControls=()=>{sync=()=>{};for(const release of disposers.splice(0))release?.dispose?.();};
        return releaseControls;
      },
      dispose:()=>{releaseControls();return session.dispose();}};
  }
};

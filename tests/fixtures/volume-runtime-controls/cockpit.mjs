// The volume cockpit as index.html defines it, in a document just large enough for src/page/volume.mjs to read its
// controls and write its labels. An id the page does not have is missing here too.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {receiveReconstructionControlLock, updateVolumeControlLabels} from '../../../src/page/volume.mjs';
import {setViewportDisplay} from '../../../src/workbench-state/stage.mjs';

const at=path=>new URL(`../../../${path}`,import.meta.url).pathname;
const definitions=JSON.parse(execFileSync('python3',[at('tools/scene-worker-control-definitions.py'),'--page',at('index.html')])).controls;
const ids=new Set([...readFileSync(at('index.html'),'utf8').matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]));
const camel=name=>name.slice('data-'.length).replace(/-([a-z])/g,(_,letter)=>letter.toUpperCase());

function element(id,definition={}){
 const dataset=Object.fromEntries(Object.entries(definition).filter(([name])=>name.startsWith('data-')).map(([name,value])=>[camel(name),value]));
 const own={id,type:definition.type,tagName:definition.type==='select-one'?'SELECT':'INPUT',min:definition.min,max:definition.max,value:String(definition.value??''),checked:!!definition.checked,
  options:(definition.options??[]).map(value=>({value})),dataset,style:{},classList:{toggle(){}},textContent:'',disabled:false,hidden:false};
 return Object.assign(own,{querySelectorAll:()=>[],closest:()=>own.row??={style:{},dataset:{}}});
}

// Runs `use(element)` with the cockpit as the page's document, `element(id)` being getElementById. `values` sets controls
// first: a boolean checks a box, anything else is the control's value. `search` is the page's query.
export function withVolumeCockpit(values,use,{search='',quality='full'}={}){
 const elements=new Map(),find=id=>{if(!ids.has(id))return null;if(!elements.has(id))elements.set(id,element(id,definitions[id]));return elements.get(id);};
 for(const [id,value]of Object.entries(values)){const control=find(id);if(!control)throw Error(`index.html has no control ${id}`);if(typeof value==='boolean')control.checked=value;else control.value=String(value);}
 const page={document:{getElementById:find,querySelectorAll:()=>[],createElement:()=>element('')},window:{location:{search,hash:''},dispatchEvent(){}}};
 const before=Object.keys(page).map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]);
 for(const [name,value]of Object.entries(page))Object.defineProperty(globalThis,name,{value,configurable:true,writable:true});
 setViewportDisplay({quality});receiveReconstructionControlLock({sync(){}});
 try{return use(find);}finally{for(const [name,was]of before)if(was)Object.defineProperty(globalThis,name,was);else delete globalThis[name];}
}

// What the cockpit says beside a control (`volume-curl` reads `volume-curl-val`) once the page has labelled these values.
export function volumeControlLabels(values={},options){
 return withVolumeCockpit(values,find=>{updateVolumeControlLabels();return id=>find(`${id}-val`).textContent;},options);
}

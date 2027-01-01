// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installMaterialStudies} from '../src/material-studies.mjs';

function mount(sessionStorage,open){
 const nodes=new Map();
 function querySelector(key){
  if(!nodes.has(key))nodes.set(key,{hidden:true});
  return nodes.get(key);
 }
 const document={defaultView:{sessionStorage},createElement:()=>({querySelector,querySelectorAll:()=>[{},{}]})};
 const studies=installMaterialStudies({document,root:{prepend(){}},open});
 return {studies,resume:querySelector('[data-resume]'),start:querySelector('[data-coast]')};
}

test('the last coast and the authored wave remain independent when switching back from Paint',async()=>{
 const saved=new Map(),opened=[];
 const storage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
 const {studies}=mount(storage);
 const inputs={storm:10,bearing:265,mode:'Column identity',view:{fov:37},transform:{scale:[1,1,1]}};
 studies.beforeClose({id:'grist-basalt-front',snapshotInputs:()=>inputs});
 studies.beforeClose({id:'enamel-hand-peel',snapshotInputs(){throw Error('Paint owns this sheet');}});
 const back=mount(storage,(id,input)=>opened.push({id,input}));
 assert.equal(back.resume.hidden,false);
 await back.resume.onclick();
 assert.deepEqual(opened[0],{id:'grist-basalt-front',input:inputs});
 await back.start.onclick();
 assert.equal(opened[1].input.storm,8);
 assert.equal(opened[1].input.bearing,270);
});

test('a refused save can stop disposal of the worked coast',()=>{
 const {studies}=mount({getItem:()=>null,setItem(){throw Error('Storage full');}});
 assert.throws(()=>studies.beforeClose({id:'grist-basalt-front',snapshotInputs:()=>({storm:10})}),/Storage full/);
});

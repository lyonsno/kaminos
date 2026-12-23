// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installOwnerExperimentEntry} from '../owner-experiment-entry.mjs';
const panel='e427da47-0675-49a8-8756-6af06275eabd';
const revision='c'.repeat(40);
async function links(hash){
 const byKey=new Map(),nodes=[];
 const make=()=>({addEventListener(){},replaceChildren(){},prepend(...items){nodes.push(...items);},
  querySelector(k){if(!byKey.has(k))byKey.set(k,make());return byKey.get(k);}});
 const root=make(),document={createElement:make,location:{hash}};root.append=()=>{};
 const old=globalThis.Option;globalThis.Option=class{};
 try{await installOwnerExperimentEntry({document,root,host:{},discover:async()=>[]});}
 finally{globalThis.Option=old;}
 return nodes.filter(n=>n.href);
}
test('Paint retains a return to the exact saved panel even when no observation can mount',async()=>{
 const [link]=await links('#paint_home='+revision+'&paint_panel='+panel);
 assert.ok(link,'missing recovery link before study opens');
 assert.equal(link.href,'http://127.0.0.1:8480/@'+revision+'?workspace=workbench&notes=0&paint='+panel);
 assert.equal(link.textContent,'← Return to my panel');
});
test('ordinary and malformed addresses do not provide navigation targets',async()=>{
 for(const hash of ['', '#paint_home=main&paint_panel='+panel, '#paint_home='+revision+'&paint_panel=https://other.test', '#paint_home=https://other.test&paint_panel='+panel])
  assert.deepEqual(await links(hash),[]);
});

// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBank,cutBank,depositLoad} from '../experiments/hill-terrain/connected-bank.mjs';

test('the removed-pile view runs the same storms without loose rocks or a cached replay',async t=>{
 const messages=[];
 const previous=globalThis.self;
 globalThis.self={postMessage:message=>messages.push(structuredClone(message))};
 t.after(()=>{if(previous)globalThis.self=previous;else delete globalThis.self;});
 t.mock.method(globalThis,'fetch',async()=>{throw Error('The control attempted to load an unrelated recording');});
 await import('../experiments/hill-terrain/connected-worker.mjs');
 await self.onmessage({data:{name:'short',pile:'removed'}});
 assert.equal(messages.at(-1).error,undefined);
 const stages=messages.flatMap(m=>m.event?[m.event]:[]);
 assert.equal(stages.length,17);
 assert.equal(messages.at(-1).stageOnly,true);
 assert.match(messages.at(-1).source,/removed/i);
 const bank=createBank(),first=cutBank(bank,2),fines=depositLoad(bank);
 assert.equal(stages[1].shapes.length,first.released.length);
 assert.deepEqual(stages[2].poses,[]);
 assert.equal(stages[2].fines.stored,fines.stored);
 assert.deepEqual(Array.from(stages[2].heights),Array.from(bank.ground.heights));
 assert.equal(stages.at(-1).pulse,8);
});

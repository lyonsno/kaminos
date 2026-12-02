// kaminos-test: node
import assert from 'node:assert/strict';
import {mkdtemp, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {summarizeSceneWorkerColdTrace, withSceneWorkerColdTrace} from '../tools/scene-worker-cold-load-trace.mjs';

const sessionId='scene', modelRunId='model', epoch={scene:0,load:0,device:1};
const pageSample={
  kind:'page-tick',t:8,timeOrigin:1000,sessionId,epoch,pendingFrame:'scene:2',
  lastFrame:{requestId:'scene:2',epoch,requestedAtMs:6,startedAtMs:6.5,settledAtMs:7,
    submissions:[{submissionStatus:'queue-submit-returned',returnedAtMs:6.8}]},
  image:{requestId:modelRunId,model:'flux2',stage:'Loading weights',progress:'Loading weights (text-encoder)'},
};
const cold=[pageSample,{...pageSample,t:10}];
const workerFrame={kind:'request',t:5,timeOrigin:1000,sessionId,epoch,requestId:'scene:2',operation:'frame'};
const generate={...workerFrame,t:3,requestId:'scene:1',operation:'image.generate',model:'flux2'};
const workerTick={kind:'worker-tick',t:2,timeOrigin:1000};
const tail={...workerTick,t:12};
const reply={kind:'frame-reply',t:7.5,timeOrigin:1000,sessionId,...pageSample.lastFrame};
const weightRoot='http://localhost/klein-weights';
const transfer={kind:'weight-transfer',url:weightRoot+'/te/te-layer00.bin',timeOrigin:1000,
  responseStart:6,responseEnd:11,responseStatus:200,transferSize:3000,encodedBodySize:2700};
const worker=[workerTick,generate,workerFrame,reply,transfer,tail];
const summarize=(page,rows=worker,id=modelRunId)=>summarizeSceneWorkerColdTrace({page,worker:rows,sessionId,modelRunId:id,weightRoot});

test('cold evidence must join the expected model run to the observed worker frame',()=>{
  assert.equal(summarize(cold).status,'captured');
  assert.equal(summarize(cold,worker,'cached-output').status,'incomplete');
  assert.equal(summarize(cold,worker.filter(row=>row!==workerFrame)).status,'incomplete');
  assert.equal(summarize(cold,[workerTick,{...generate,sessionId:'other'},workerFrame,tail]).status,'incomplete');
  assert.equal(summarize(cold,[...worker,{...generate,requestId:'scene:3'}]).status,'incomplete');
  assert.equal(summarize(cold,[]).status,'incomplete');
  assert.equal(summarize(cold.map(row=>({...row,image:{requestId:modelRunId,stage:'Denoising'}}))).status,'incomplete');
});

test('an acknowledged frame is not enough without a same-epoch submission receipt',()=>{
  assert.equal(summarize(cold,worker.filter(row=>row!==reply)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===reply?{...row,epoch:{...epoch,device:2}}:row)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===generate?{...row,model:'flux3'}:row)).status,'incomplete');
  assert.equal(summarizeSceneWorkerColdTrace({page:cold,worker,sessionId,modelRunId,priorModelRunId:modelRunId,weightRoot}).status,'incomplete');
  assert.equal(summarize(cold.map(row=>({...row,lastFrame:null}))).status,'captured');
});

test('the worker clock must bracket the loading interval for this request',()=>{
  assert.equal(summarize([pageSample]).status,'incomplete');
  assert.equal(summarize(cold,worker.slice(0,-1)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===generate?{...row,t:11}:row)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===workerFrame?{...row,t:2}:row)).status,'incomplete');
});

test('a mount listing or stale loading label is not an observed local text-encoder transfer',()=>{
  assert.equal(summarize(cold,worker.filter(row=>row!==transfer)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===transfer?{...row,url:'https://remote.test/te/te-layer00.bin'}:row)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===transfer?{...row,responseEnd:7}:row)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===transfer?{...row,transferSize:0}:row)).status,'incomplete');
  assert.equal(summarize(cold,worker.map(row=>row===transfer?{...row,encodedBodySize:0}:row)).status,'incomplete');
});

test('a pre-transfer frame remains context, not an in-transfer submission',()=>{
  assert.deepEqual(summarize(cold).inTransferSubmittedFrames,['scene:2']);
  const laterTransfer=worker.map(row=>row===transfer?{...row,responseStart:7}:row);
  const result=summarize(cold,laterTransfer);
  assert.deepEqual(result.submittedFrames,['scene:2']);
  assert.deepEqual(result.inTransferSubmittedFrames,[]);
});

test('a wrong served revision writes a failure report and never exercises a request',async()=>{
  const parent=await mkdtemp(join(tmpdir(),'kaminos-cold-trace-')), out=join(parent,'run');
  const page={url:()=> 'http://localhost/workbench',evaluate:async()=>({source:{commit:'other'},worker:{sessionId}})};
  let ran=false;
  await assert.rejects(withSceneWorkerColdTrace({page,out,expectedCommit:'expected'},()=>{ran=true;}),/wrong served commit/i);
  assert.equal(ran,false);
  const report=JSON.parse(await readFile(join(out,'report.json'),'utf8'));
  assert.equal(report.status,'failed');
  assert.equal(report.failure.phase,'source');
  assert.equal(report.observed.source.commit,'other');
});

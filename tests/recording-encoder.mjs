// kaminos-test: node
import {test} from 'node:test';import assert from 'node:assert/strict';
import {createRecordingSink,muxAvcMp4} from '../recording-mp4.mjs';
const settings={format:'mp4',fps:24},pixels={width:320,height:240};
test('unavailable codec refuses explicitly; no other format is silently used',async()=>{await assert.rejects(createRecordingSink({settings,pixels,VideoEncoder:null,VideoFrame:null}),/no WebCodecs/);class Unsupported{static async isConfigSupported(){return {supported:false};}}await assert.rejects(createRecordingSink({settings,pixels,VideoEncoder:Unsupported,VideoFrame:class{}}),/AVC encoding is unavailable/);});
test('encoder failure, missing frames, and missing AVC configuration refuse success',async()=>{let closes=0,mode='drop';class Frame{close(){closes++;}}class Encoder{static async isConfigSupported(c){return {supported:true,config:c};}constructor(c){this.callbacks=c;this.state='configured';}configure(){}encode(){if(mode==='error')this.callbacks.error(Error('device lost'));if(mode==='no-description')this.callbacks.output({byteLength:1,copyTo:d=>d[0]=0,type:'key',timestamp:0},{});}async flush(){}close(){this.state='closed';}}for(const scenario of ['drop','error','no-description']){mode=scenario;const sink=await createRecordingSink({settings,pixels,VideoEncoder:Encoder,VideoFrame:Frame});sink.add({},0);await assert.rejects(sink.finish(1));sink.dispose();}assert.equal(closes,3);assert.throws(()=>muxAvcMp4({...pixels,fps:24,samples:[],description:null}),/encoded frames/);});

test('diagnostic MP4 preserves elapsed time across dropped presentation frames', async()=>{
 const payload={...pixels,fps:24,sourceDurationMs:500,description:new Uint8Array([1])};
 const samples=[0,160000].map(timestamp=>({data:new Uint8Array([1]),key:true,timestamp}));
 const data=Buffer.from(await muxAvcMp4({...payload,samples}).arrayBuffer());
 const type=data.indexOf('stts');
 assert.equal(data.readUInt32BE(type+8),2);
 assert.deepEqual([data.readUInt32BE(type+16),data.readUInt32BE(type+24)],[160000,340000]);
});

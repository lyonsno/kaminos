// kaminos-test: node — a selected photo becomes TRELLIS input in the page: alpha images go straight to the
// alpha preparation, opaque photos go through browser U2Net first; no server step, no Canvas.
import test from 'node:test';import assert from 'node:assert/strict';
import {prepareImageForTrellis} from '../src/authoring-trellis-page.mjs';

function decoderFor({width,height,alpha}){
  return class{constructor(o){this.o=o;}async decode(){return {complete:true,image:{format:'RGBA',codedWidth:width,codedHeight:height,
    async copyTo(dst){for(let i=0;i<dst.length;i+=4){dst[i]=200;dst[i+1]=100;dst[i+2]=50;dst[i+3]=alpha(i/4);}return [{offset:0,stride:width*4}];},close(){}}};}close(){}};
}
const deps=calls=>({
  prepareTrellisAlphaRgba:async({pixels,width,height})=>{calls.push(['alpha',width,height,pixels[3]]);return {pixels:new Uint8Array(512*512*3),width:512,height:512,provenance:{route:'alpha'}};},
  removeForegroundU2Net:async({pixels,width,height,channels})=>{calls.push(['u2net',width,height,channels]);const rgba=new Uint8Array(pixels.length);rgba.set(pixels);rgba[3]=0;return {rgba,width,height,provenance:{route:'u2net'}};},
  runner:async()=>{calls.push(['runner']);return {run(){}};},
});
const png=new Uint8Array([137,80,78,71,13,10,26,10,0,0]);

test('an image with real alpha goes straight to the alpha preparation',async()=>{
  const calls=[];const out=await prepareImageForTrellis({bytes:png,ImageDecoderClass:decoderFor({width:4,height:2,alpha:i=>i===0?0:255}),...deps(calls)});
  assert.deepEqual(calls.map(c=>c[0]),['alpha']);assert.equal(out.provenance.segmentation,null);assert.equal(out.provenance.route,'input-alpha');
});

test('an opaque photo is segmented by browser U2Net first, then prepared once',async()=>{
  const calls=[];const out=await prepareImageForTrellis({bytes:png,ImageDecoderClass:decoderFor({width:4,height:2,alpha:()=>255}),...deps(calls)});
  assert.deepEqual(calls.map(c=>c[0]),['runner','u2net','alpha']);
  assert.equal(calls[1][3],4,'decoded RGBA goes to U2Net as four channels');
  assert.equal(calls[2][3],0,'the cutout alpha, not the opaque photo, reaches the alpha preparation');
  assert.equal(out.provenance.route,'browser-u2net');assert.equal(out.provenance.segmentation.route,'u2net');
  assert.equal(out.pixels.length,512*512*3);
  assert.equal(out.cutout.rgba[3],0,'the segmented cutout is returned for keeping');assert.equal(out.cutout.width,4);
});

test('no decoder means no fallback',async()=>{
  await assert.rejects(prepareImageForTrellis({bytes:png,ImageDecoderClass:undefined,...deps([])}),/ImageDecoder/);
});

function frameDecoder({format,width=4,height=2}){
  return class{constructor(){}async decode(){return {complete:true,image:{format,codedWidth:width,codedHeight:height,
    async copyTo(dst,options={}){
      if(['I420','NV12'].includes(format)&&options.format!=='RGBA')throw Error('planar copy needs a conversion format');
      const conv=options.format==='RGBA';
      for(let i=0;i<width*height;i++){const o=i*4;if(conv||format==='RGBX'){dst[o]=10;dst[o+1]=20;dst[o+2]=30;dst[o+3]=conv?255:7;}else{dst[o]=30;dst[o+1]=20;dst[o+2]=10;dst[o+3]=7;}}
      return [{offset:0,stride:width*4}];},close(){}}};}close(){}};
}
for(const format of ['I420','NV12','BGRX','RGBX'])
  test(`an opaque ${format} decode becomes RGBA for U2Net, with opaque alpha`,async()=>{
    const calls=[];let seen;const d=deps(calls);
    const out=await prepareImageForTrellis({bytes:png,type:'image/jpeg',ImageDecoderClass:frameDecoder({format}),...d,
      removeForegroundU2Net:async o=>{seen=o;return d.removeForegroundU2Net(o);}});
    assert.equal(out.provenance.route,'browser-u2net','an opaque photo is segmented');
    assert.deepEqual([...seen.pixels.slice(0,4)],[10,20,30,255],'RGB order with alpha 255');
    assert.equal(out.provenance.decoder.nativeFormat,format);
  });

test('encoded bytes without a MIME type are recognised by their signature',async()=>{
  const text=t=>[...t].map(c=>c.charCodeAt(0)),types={'image/png':png,'image/jpeg':[0xff,0xd8,0xff,0xe0],'image/webp':[...text('RIFF'),1,0,0,0,...text('WEBP')],'image/avif':[0,0,0,28,...text('ftypavif')]};
  for(const [type,bytes] of Object.entries(types)){
    let asked;const Decoder=decoderFor({width:4,height:2,alpha:()=>0});
    await prepareImageForTrellis({bytes:new Uint8Array(bytes),ImageDecoderClass:class extends Decoder{constructor(o){super(o);asked=o.type;}},...deps([])});assert.equal(asked,type);
  }
  await assert.rejects(prepareImageForTrellis({bytes:new Uint8Array(16),ImageDecoderClass:decoderFor({width:4,height:2,alpha:()=>0}),...deps([])}),/MIME type/);
});
test('a planar image that carries alpha keeps it',async()=>{
  const calls=[],Decoder=class{async decode(){return {complete:true,image:{format:'I420A',codedWidth:2,codedHeight:1,async copyTo(d){d.set([1,2,3,0,4,5,6,255]);},close(){}}};}close(){}};
  const out=await prepareImageForTrellis({bytes:png,type:'image/webp',ImageDecoderClass:Decoder,...deps(calls)});
  assert.equal(out.provenance.route,'input-alpha');assert.deepEqual(calls.map(c=>c[0]),['alpha']);
});

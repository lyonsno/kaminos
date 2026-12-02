import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';

const [origin, expectedRoot, out] = process.argv.slice(2);
await fs.mkdir(out, {recursive:true});
const report = {ok:false, phase:'source', origin, expectedRoot, cases:{}, errors:[],
  negative:process.env.SUPPRESS_DOCK_POINTER === '1'};
const save = () => fs.writeFile(join(out,'report.json'),JSON.stringify(report,null,2));
await save();
let context, page;
try {
  report.runtime = await (await fetch(origin+'/api/runtime-config')).json();
  assert.equal(report.runtime.source.repoRoot, expectedRoot);
  if (process.env.DOCK_WITNESS_COMMIT) {
    assert.equal(report.runtime.source.commit, process.env.DOCK_WITNESS_COMMIT);
    assert.equal(report.runtime.source.dirty,false);
  }
  const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'/Users/noahlyons/.local/state/kaminos/minion-visual-handoff-1004/browser-deps/node_modules/playwright-core/index.mjs');
  const executable=await fs.realpath(process.env.CHROMIUM_EXECUTABLE??'/Users/noahlyons/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
  assert.ok(!executable.includes('/Applications/Google Chrome.app/'));
  report.executable=executable;
  report.phase='launch';await save();
  context=await chromium.launchPersistentContext(join(out,'profile'),{
    executablePath:executable,headless:true,viewport:{width:1600,height:1040},
    args:['--use-mock-keychain','--password-store=basic','--enable-unsafe-webgpu'],
  });
  page=context.pages()[0]??await context.newPage();
  page.on('pageerror',e=>report.errors.push(e.stack));
  report.phase='mount';await save();
  const openWorkbench=()=>page.goto(origin+'/?workspace=workbench&experiment=stockroom-place&experiment_inputs=%7B%22tool%22%3A%22cutHatch%22%7D',{waitUntil:'domcontentloaded'});
  await page.addInitScript(()=>{
    window.dockRawInput=[];
    for(const name of ['pointerdown','pointermove','pointerup','pointercancel','keydown','click']){
      window.addEventListener(name,e=>window.dockRawInput.push({type:name,x:e.clientX,y:e.clientY,
        button:e.button,buttons:e.buttons,key:e.key,target:e.target?.id||e.target?.textContent?.slice(0,60)}),true);
    }
  });
  await openWorkbench();
  await page.waitForFunction(()=>window.kaminosWorkbenchExperiments?.state().id==='stockroom-place');
  report.renderer=await page.evaluate(()=>window.kaminosWorkbenchSceneState());
  assert.equal(report.renderer.rendererBackend,'webgpu');
  if(report.negative)await page.evaluate(()=>window.addEventListener('pointerdown',e=>{
    if(e.target?.id==='kaminos-host-renderer-canvas')e.stopImmediatePropagation();
  },true));
  const read=()=>page.evaluate(()=>window.kaminosWorkbenchExperiments.read());

  async function settle(){
    await page.evaluate(async()=>{
      await window.kaminosSceneLightingPreparation?.whenIdle();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
  }
  async function take(name){
    await settle();
    report.cases[name]={...await read(),status:await page.locator('[data-place-overlay] [role="status"]').textContent()};
    await page.screenshot({path:join(out,name+'.png')});
    await save();
    return report.cases[name];
  }
  const at=(x,z,y=1.2)=>page.evaluate(async ([x,z,y])=>{
    const {Vector3,Matrix4}=await import('/lib/three.core.js');
    const camera=window.kaminosCameraDebugState();
    const transform=new Matrix4().fromArray(camera.projectionMatrix).multiply(new Matrix4().fromArray(camera.matrixWorldInverse));
    const screen=new Vector3(x,y,z).applyMatrix4(transform);
    const canvas=document.getElementById('kaminos-host-renderer-canvas').getBoundingClientRect();
    return [canvas.left+(screen.x+1)*canvas.width/2,canvas.top+(1-screen.y)*canvas.height/2];
  },[x,z,y]);
  const drag=async(a,b)=>{await page.mouse.move(...a);await page.mouse.down();await page.mouse.move(...b,{steps:10});await page.mouse.up();};
  // Compare an untouched front plank from above. An outdated GPU instance
  // count can lose this plank even while the planner and raycaster report it.
  const look=(pos,target)=>page.evaluate(([position,target])=>window.kaminosSetCameraDebugPose({position,target}),[pos,target]);
  await look([-.2,7,.01],[-.2,1.2,0]);await settle();
  const sample=await at(-.7,.943);
  async function boardColor(){
    const png=await page.screenshot({clip:{x:Math.round(sample[0])-2,y:Math.round(sample[1])-2,width:5,height:5}});
    return page.evaluate(async data=>{
      const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();
      const ctx=document.createElement('canvas').getContext('2d');ctx.drawImage(img,0,0);
      return [...ctx.getImageData(2,2,1,1).data].slice(0,3);
    },png.toString('base64'));
  }
  const intact=await boardColor();
  await look([3.35,3.95,4.4],[-.4,1,0]);await settle();
  report.phase='cut';
  const base=await read();
  await drag(await at(-1.7,.16),await at(-.35,.72));
  const cut=await take('cut');assert.equal(cut.place.hatches.length,1);assert.ok(cut.plan.hatches[0].pieces.length>=3);
  await look([-.2,7,.01],[-.2,1.2,0]);await settle();const afterCut=await boardColor();
  report.untouchedPlank={sample,intact,afterCut};await take('deck-from-above');
  assert.ok(Math.max(...intact.map((v,i)=>Math.abs(v-afterCut[i])))<14,'Untouched plank remains drawn after adding cut fragments');
  await look([3.35,3.95,4.4],[-.4,1,0]);await settle();
  report.phase='mixed-history';
  const nativeHistory=()=>page.evaluate(()=>window.kaminosSceneEdits.state());
  const beforeMove=await nativeHistory();
  await page.evaluate(id=>window.kaminosSceneEdits.apply(id,{position:[.25,0,0]},'Move dock'),cut.objectId);
  await page.keyboard.press('Control+z');assert.deepEqual((await read()).place.hatches,cut.place.hatches);
  assert.equal((await nativeHistory()).undoCount,beforeMove.undoCount);
  await page.evaluate(()=>window.kaminosSceneEdits.undo());assert.equal((await read()).place.hatches.length,0);
  await page.keyboard.press('Control+Shift+z');assert.deepEqual((await read()).place.hatches,cut.place.hatches);
  await page.evaluate(()=>window.kaminosSceneEdits.redo());assert.equal((await nativeHistory()).undoCount,beforeMove.undoCount+1);
  await page.keyboard.press('Control+z');
  for(const [edge,x,z] of [['east',-.35,.44],['north',-1.02,.16],['south',-1.02,.72]]){
    await page.mouse.click(...await at(x,z,1.21));
    assert.equal((await read()).place.hatches[0].edge,edge);
    await page.keyboard.press('Control+z');assert.deepEqual((await read()).place,cut.place);
  }
  report.phase='ghost';
  const rim=await at(-1.7,.44,1.209);await page.mouse.move(...rim);await take('edge');
  const raised=await at(-1.7,.44,1.2+1.35),zero=await at(-1.7,.44);
  const travel=Math.hypot(raised[0]-zero[0],raised[1]-zero[1]);
  report.phase='lift';await drag(rim,[rim[0],rim[1]-travel*.5]);
  const lifted=await take('half-open');const leaf=lifted.place.hatches[0];assert.equal(leaf.edge,'west');assert.ok(Math.abs(leaf.angle-Math.PI/4)<.04);
  report.phase='move';
  await drag(await at(-1.02,.72,1.209),await at(-1.02,.20,1.209));
  const moved=await take('over-beam');const after=moved.place.hatches[0];assert.deepEqual(after.stock,leaf.stock);assert.equal(after.angle,leaf.angle);assert.equal(after.edge,leaf.edge);
  assert.ok(after.rect[1]<-.32&&after.rect[3]>.15&&after.rect[3]<.24);
  const covers=(b,z)=>Math.abs(b.position[0]+1.02)<b.size[0]/2&&Math.abs(b.position[2]-z)<b.size[2]/2;
  assert.ok(!moved.plan.boards.some(b=>covers(b,0)));assert.ok(moved.plan.frame.some(b=>b.id.startsWith('beam:')&&covers(b,0)));
  assert.deepEqual(moved.plan.frame,base.plan.frame);assert.ok(moved.plan.boards.some(b=>covers(b,.48)));
  await page.keyboard.press('Control+z');assert.deepEqual((await read()).place,lifted.place);
  await drag(await at(-1.02,.72,1.209),await at(-1.02,.20,1.209));
  report.phase='save';report.saved=await page.evaluate(()=>window.saveSceneAs({result:true,name:'Stockroom half-open hatch '+Date.now()}));assert.equal(report.saved.ok,true,JSON.stringify(report.saved));
  report.raw=await page.evaluate(()=>window.dockRawInput);
  assert.ok(report.raw.some(e=>e.type==='pointerdown')&&report.raw.some(e=>e.type==='keydown'));
  report.phase='reopen';await page.goto(report.saved.url);await page.waitForFunction(()=>window.kaminosWorkbenchExperiments?.state().id==='stockroom-place');
  const restored=await take('reopened');assert.deepEqual(restored.place.hatches,moved.place.hatches);
  assert.equal(restored.objectId,moved.objectId);
  const leafPixel=await at(-1.7+1.0*Math.cos(after.angle),-.08,1.212+1.0*Math.sin(after.angle));
  await drag(leafPixel,[leafPixel[0],leafPixel[1]-20]);
  const swung=await read();assert.ok(swung.place.hatches[0].angle>after.angle+.03,'Restored wood takes a leaf drag');
  assert.deepEqual(swung.place.hatches[0].rect,after.rect);
  assert.equal(report.errors.length,0);
  report.ok=true;report.phase='complete';
} catch(error) {
  report.error=error.stack;
  process.exitCode=1;
} finally {
  try{
    if(page&&!page.isClosed()){
      report.raw=(report.raw??[]).concat(await page.evaluate(()=>window.dockRawInput??[]));
      if(!report.ok) await page.screenshot({path:join(out,'failed.png')});
    }
  }catch(error){report.captureError=String(error);}
  try{if(context){await context.close();report.browserClosed=true;}}
  catch(error){report.closeError=String(error);report.ok=false;process.exitCode=1;}
  await save();
  console.log(JSON.stringify({ok:report.ok,phase:report.phase,error:report.error,errors:report.errors,report:join(out,'report.json')}));
}

// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';

test('the Workbench hand peel frees a different piece when the same lip is pulled around opposite sides of the pin',async()=>{
  const definitions=await readdir(new URL('../experiments/',import.meta.url));
  assert.ok(definitions.includes('enamel-hand-peel.experiment.json'),'Workbench has no hand-pullable enamel specimen');
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  function strip(side){
    const sheet=createSheet();
    const lip=sheet.nearestLip(0,.53);
    assert.ok(lip>=0);
    assert.equal(sheet.grab(sheet.pin),false,'bonded paint cannot be grabbed through the surface');
    assert.ok(sheet.grab(lip));
    sheet.pull([side*.63,.85,-.56]);
    const removed=sheet.release();
    assert.ok(removed.length>4,'a connected piece must come away');
    assert.ok(sheet.cells[sheet.pin].bonded && !sheet.cells[sheet.pin].removed);
    assert.ok(removed.every(i=>sheet.cells[i].removed));
    assert.equal(sheet.grab(lip),false);
    return new Set(removed);
  }
  const a=strip(-1), b=strip(1);
  assert.ok([...a].filter(i=>!b.has(i)).length+[...b].filter(i=>!a.has(i)).length>4,'the gesture changes the outline');
});

test('making only the buried pin weak changes how far the same pull disbonds paint',async()=>{
  const {createSheet,weatheredBond}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const result=[true,false].map(keepPin=>{
    const s=createSheet((x,z,variation)=>{
      const bond=weatheredBond(x,z,variation);
      if(!keepPin&&bond.threshold===.22)bond.threshold=.002;
      return bond;
    });
    const seated=s.cells.filter(c=>c.bonded).length;
    assert.ok(s.grab(s.nearestLip(0,.53)));
    s.pull([-.63,.85,-.56]);s.release();
    return {pin:s.cells[s.pin].bonded,released:seated-s.cells.filter(c=>c.bonded).length};
  });
  assert.deepEqual(result.map(r=>r.pin),[true,false]);
  assert.ok(result[1].released>result[0].released);
});

test('collinear pointer subdivision preserves torn and adhesive bonds',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const run=count=>{
    const s=createSheet();s.grab(s.nearestLip(0,.53));
    for(let i=1;i<=count;i++)s.pull([-.63,.85,-.56].map(v=>v*i/count));
    return [s.release().sort((a,b)=>a-b),s.cells.filter(c=>!c.bonded).map(c=>c.id),s.seams.map(e=>e.broken)];
  };
  assert.deepEqual(run(9),run(1));
});

test('fresh specimen checkpoints a released tear before replacing it and respects a failed checkpoint',async()=>{
  const {default:hand}=await import('../experiments/enamel-hand-peel.experiment.mjs');
  let hold=true;
  const session={attach:()=>({id:'hand'}),setView(){},readView:()=>({fov:41}),redraw(){},dispose(){}};
  const host={scene:{open:()=>session,rendering:()=>({renderer:{domElement:{style:{}}}})},controls:{}};
  const study=await hand.create({host,record(){},updateInputs(){}});
  try{
    const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
    const lip=createSheet().nearestLip(0,.53);
    assert.equal(study.operations.grab(lip),true);
    study.operations.pull([-.63,.85,-.56]);study.operations.release();
    assert.ok(study.read().removed>0);
    const worked=study.snapshotInputs();
    let saved;
    host.controls.beforeFreshSpecimen=id=>{
      assert.equal(id,hand.id);
      if(hold)throw Error('storage blocked');
      saved=study.snapshotInputs();
    };
    assert.throws(()=>study.operations.reset(),/storage blocked/);
    assert.deepEqual(study.snapshotInputs(),worked);
    hold=false;study.operations.reset();
    assert.deepEqual(saved,worked);
    assert.equal(study.read().removed,0);
  }finally{await study.dispose();}
});

test('Paint shows catchable edges as a separate guide, following the panel and the next tear',async()=>{
  const {default:hand}=await import('../experiments/enamel-hand-peel.experiment.mjs');
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {Scene}=await import('../lib/three.webgpu.js');
  const scene=new Scene();
  let specimen,guide,tick;
  const session={
    attach(root,{presentation}){scene.add(root);if(presentation)guide=root;else specimen=root;return {id:root.uuid};},
    setView(){},readView:()=>({fov:43}),redraw(){},dispose(){scene.clear();},onFrame(fn){tick=fn;},
  };
  const host={scene:{open:()=>session,rendering:()=>({renderer:{domElement:{style:{}}}})}};
  const start=inputs=>hand.create({host,inputs,record(){},updateInputs(){}});
  let study=await start();
  try{
    assert.ok(guide?.visible,'the first pull needs a visible hint before any pointer event');
    assert.equal(guide.parent,scene);
    assert.equal(guide.material.depthTest,true);
    assert.equal(guide.material.depthWrite,false);
    const outline=()=>Array.from(guide.geometry.attributes.position.array);
    const initial=outline();
    assert.ok(initial.length>0);
    specimen.position.x=.25;specimen.rotation.y=.45;tick();scene.updateMatrixWorld();
    assert.ok(guide.matrixWorld.equals(specimen.matrixWorld));
    specimen.visible=false;tick();assert.equal(guide.visible,false);
    specimen.visible=true;tick();assert.equal(guide.visible,true);
    const first=study.snapshotInputs();
    study.operations.showGrips(false);
    assert.equal(guide.visible,false);
    assert.deepEqual(study.snapshotInputs(),first);
    study.operations.showGrips(true);
    assert.ok(study.operations.grab(createSheet().nearestLip(0,.53)));
    assert.equal(guide.visible,false);
    study.operations.pull([-.63,.85,-.56]);study.operations.release();
    assert.ok(guide.visible);
    const worked=outline();
    assert.notDeepEqual(worked,initial);
    const inputs=study.snapshotInputs();
    await study.dispose();study=await start(inputs);
    assert.deepEqual(outline(),worked);
    study.operations.reset();assert.deepEqual(outline(),initial);
  }finally{await study.dispose();}
});

test('grips agree with direct facets and the partial loose area on either side of a tear',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {gripMap}=await import('../experiments/coating-peel/hand-grips.mjs');
  const s=createSheet(),lip=s.nearestLip(0,.53);
  for(const torn of [false,true]){
    if(torn){s.grab(lip);s.pull([-.63,.85,-.56]);s.release();}
    const map=gripMap(s),patches=s.cells.filter(s.canGrab).map(lip=>[lip,s.gripPatch(lip)]);
    let partial=0;
    for(const c of s.cells){
      const results=[c.c,...c.rest].map(({x,z})=>{
        const picked=map.pick(c.id,{x:(x+1.03)/2.06,y:(z+.76)/1.52});
        let expected=null;
        if(s.canGrab(c))expected=c.id;
        else if(!c.removed&&!c.bonded){
          let distance=.066;
          for(const [other,patch] of patches){
            if(!patch.has(c))continue;
            const d=Math.hypot(other.c.x-x,other.c.z-z);
            if(d<distance){expected=other.id;distance=d;}
          }
        }
        assert.equal(picked,expected,'material pick on facet '+c.id);
        return picked;
      });
      if(results.includes(null)&&results.some(i=>i!==null))partial++;
    }
    assert.ok(partial>0,'the grab area cuts across loose triangles');
  }
});

test('a catch beside a crack carries the paint under the pointer on the next pull',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {gripMap}=await import('../experiments/coating-peel/hand-grips.mjs');
  const s=createSheet(),delta=[-.63,.85,-.56];
  assert.ok(s.grab(s.nearestLip(0,.53)));
  s.pull(delta);s.release();
  // The nearest lip to this point on the loose skin is across a broken weld.
  const c=s.cells[1117],weights=[.1,.3,.6];
  const at=key=>c.rest.reduce((v,p,i)=>v+p[key]*weights[i],0);
  const lip=gripMap(s).pick(c.id,{x:(at('x')+1.03)/2.06,y:(at('z')+.76)/1.52});
  assert.notEqual(lip,null,'there is a reachable lip on this side of the crack');
  const y=c.p[0].y;
  assert.ok(s.grab(lip));s.pull(delta);
  assert.ok(c.p[0].y-y>.8,'the indicated paint should move with the hand');
  assert.ok(s.release().includes(c.id));
});

test('an inspection keeps grips hidden in this tab without changing the saved panel',async()=>{
  const {default:hand}=await import('../experiments/enamel-hand-peel.experiment.mjs');
  const session={attach:()=>({id:'hand'}),setView(){},readView:()=>({fov:43}),redraw(){},dispose(){}};
  const canvas=Object.assign(new EventTarget(),{style:{}});
  const host={scene:{open:()=>session,rendering:()=>({renderer:{domElement:canvas}})}};
  const data=new Map(),tab={sessionStorage:{getItem:key=>data.get(key),setItem:(k,v)=>data.set(k,v)}};
  async function open(defaultView,inputs){
    const document=Object.assign(new EventTarget(),{defaultView,createElement:()=>({style:{},setAttribute(){}})});
    const study=await hand.create({host,inputs,record(){},updateInputs(){assert.fail('guide edited the panel');}});
    study.mount({document,root:{append(){}}});
    return study;
  }
  let study=await open(tab);
  try{
    const saved=study.snapshotInputs();
    assert.ok(study.read().grips.enabled);
    study.operations.showGrips(false);
    assert.deepEqual(study.snapshotInputs(),saved);
    await study.dispose();study=await open(tab,saved);
    assert.equal(study.read().grips.enabled,false,'a return to inspection should keep the fracture clear');
    await study.dispose();study=await open({get sessionStorage(){throw Error('disabled');}},saved);
    assert.ok(study.read().grips.enabled);
    assert.equal(study.operations.showGrips(false),false);
  }finally{await study.dispose();}
});

async function paintViewport(){
  const {default:hand}=await import('../experiments/enamel-hand-peel.experiment.mjs');
  const {Scene,PerspectiveCamera,Vector3}=await import('../lib/three.webgpu.js');
  const {createWorkbenchSceneHost,createWorkbenchFrameService}=await import('../workbench-scene-host.mjs');
  const scene=new Scene(),camera=new PerspectiveCamera(43,1.5,.01,100);
  const frames=createWorkbenchFrameService({onError:error=>{throw error;}});
  const controls={target:new Vector3(),update(){camera.lookAt(this.target);}};
  // Deliver the canvas event directly to the experiment's capture listener.
  let captured=null;
  const canvas=Object.assign(new EventTarget(),{
    createElement:()=>({style:{},setAttribute(){}}),style:{cursor:'default'},
    getBoundingClientRect:()=>({left:0,top:0,width:1200,height:800}),
    setPointerCapture(id){captured=id;},hasPointerCapture:id=>captured===id,releasePointerCapture(){captured=null;},
  });
  const rows=new Set();
  const host={scene:createWorkbenchSceneHost({scene,camera,controls,onFrame:frames.onFrame,redraw(){},
    renderContext:()=>({renderer:{domElement:canvas,backend:{device:{}}}}),
    registerObject(root){rows.add(root);return {id:root.uuid};},findObject:root=>rows.has(root),
    removeObject({root}){rows.delete(root);scene.remove(root);},
  })};
  async function open(inputs){
    const study=await hand.create({host,inputs,record(){},updateInputs(){}});
    study.mount({document:canvas,root:{append(){}}});scene.updateMatrixWorld(true);return study;
  }
  function point(study,at={x:0,z:.53}){
    const {ndc:[x,y]}=study.operations.locate(at);return [(x+1)*600,(1-y)*400];
  }
  function send(type,[clientX,clientY]){
    const e=Object.assign(new Event(type,{cancelable:true}),{clientX,clientY,pointerId:1,button:0});
    canvas.dispatchEvent(e);return e.defaultPrevented;
  }
  return {scene,rows,camera,frames,canvas,open,point,send};
}

test('hover previews the connected grip before a pull and follows the new tear on return',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const sheet=createSheet(),{open,point,send}=await paintViewport();
  let study=await open();
  function preview(p){
    const before=study.snapshotInputs();
    send('pointermove',p);
    const {hovered,footprint}=study.read().grips;
    assert.notEqual(hovered,null);
    const group=sheet.gripPatch(sheet.cells[hovered]);
    assert.deepEqual(new Set(footprint),new Set([...group].map(c=>c.id)),'show all the loose paint the hand will carry');
    assert.deepEqual(study.snapshotInputs(),before,'exploring a grip must leave the panel alone');
    return footprint;
  }
  try{
    const small=preview(point(study,{x:.93,z:.54}));
    const p=point(study),wide=preview(p);
    assert.ok(wide.length>small.length);
    assert.ok(wide.some(i=>!sheet.canGrab(sheet.cells[i])),'the hold extends inland of the catchable lip');
    study.operations.showGrips(false);assert.deepEqual(study.read().grips.footprint,[]);
    study.operations.showGrips(true);assert.deepEqual(study.read().grips.footprint,wide);
    send('pointerleave',p);assert.deepEqual(study.read().grips.footprint,[]);
    preview(p);
    const {hovered}=study.read().grips;
    assert.ok(send('pointerdown',p));assert.equal(study.read().held,hovered);
    assert.deepEqual(study.read().grips.footprint,[]);
    // Replay the same stroke in material coordinates on an independent sheet.
    const delta=[-.63,.85,-.56];
    sheet.grab(hovered);sheet.pull(delta);sheet.release();
    study.operations.pull(delta);send('pointercancel',p);
    const next=preview(point(study));
    assert.notDeepEqual(next,wide);
    const saved=study.snapshotInputs();
    await study.dispose();study=await open(saved);
    assert.deepEqual(study.read().grips.footprint,[]);
    assert.deepEqual(preview(point(study)),next);
  }finally{await study.dispose();}
});

test('opaque foreground and clipped enamel cannot take a pull, including at the next exposed lip',async()=>{
  const {BoxGeometry,Mesh,MeshStandardMaterial}=await import('../lib/three.webgpu.js');
  const {scene,camera,frames,open,point,send}=await paintViewport();
  const study=await open(),cover=new Mesh(new BoxGeometry(1,.05,1),new MeshStandardMaterial());
  cover.position.set(.04,.48,.8);scene.add(cover);
  try{
    for(const worked of [false,true]){
      const p=point(study),end=[p[0]-180,p[1]-140],before=study.snapshotInputs().damage;
      function miss(reason){
        send('pointermove',p);assert.equal(study.read().grips.hovered,null,reason);
        assert.equal(send('pointerdown',p),false,reason);send('pointermove',end);send('pointerup',end);
        assert.equal(study.read().held,null);assert.deepEqual(study.snapshotInputs().damage,before);
      }
      cover.visible=true;scene.updateMatrixWorld(true);miss('covered');
      cover.visible=false;camera.far=2;camera.updateProjectionMatrix();miss('beyond the far plane');
      camera.far=100;camera.near=4;camera.updateProjectionMatrix();miss('behind the near plane');
      camera.near=.01;camera.updateProjectionMatrix();
      study.operations.showGrips(!worked);
      send('pointermove',p);const lip=study.read().grips.hovered;assert.notEqual(lip,null);
      frames.tick(0);cover.visible=true;frames.tick(16);
      assert.equal(study.read().grips.hovered,null,'another object moved in front of a fixed hand');
      cover.visible=false;frames.tick(32);
      assert.equal(study.read().grips.hovered,lip);
      assert.equal(send('pointerdown',p),true);assert.equal(study.read().held,lip);
      const removed=study.read().removed;
      send('pointermove',end);send('pointerup',end);assert.ok(study.read().removed>removed);
    }
  }finally{await study.dispose();cover.geometry.dispose();cover.material.dispose();}
});

test('a fixed pointer loses and regains its grip across a suspended panel',async()=>{
  const {scene,rows,frames,canvas,open,point,send}=await paintViewport(),study=await open();
  try{
    const p=point(study),[root]=rows;
    send('pointermove',p);frames.tick(0);
    const lip=study.read().grips.hovered;assert.notEqual(lip,null);
    scene.remove(root);frames.tick(16);
    assert.equal(study.read().grips.hovered,null);assert.equal(canvas.style.cursor,'default');
    scene.add(root);frames.tick(32);
    assert.equal(study.read().grips.hovered,lip);assert.equal(canvas.style.cursor,'grab');
    scene.remove(root);frames.tick(48);
    assert.equal(send('pointerdown',p),false);assert.equal(send('pointerup',p),false);
    assert.equal(study.read().grips.hovered,null);
    scene.add(root);frames.tick(64);
    assert.equal(study.read().grips.hovered,lip,'restore after a rejected click');
    assert.equal(canvas.style.cursor,'grab');
    assert.ok(send('pointerdown',p));assert.equal(study.read().held,lip);send('pointerup',p);
    frames.tick(80);
    assert.equal(study.read().grips.hovered,lip,'the same lip is still catchable after a click');
    assert.equal(canvas.style.cursor,'grab');
  }finally{await study.dispose();}
});

test('a fixed pointer loses the grip as soon as the panel moves away',async()=>{
  const {scene,rows,frames,canvas,open,point,send}=await paintViewport(),study=await open();
  try{
    const p=point(study);
    send('pointermove',p);frames.tick(0);assert.equal(canvas.style.cursor,'grab');
    const [root]=rows;root.position.x=1.2;
    frames.tick(16);scene.updateMatrixWorld();frames.tick(32);
    assert.equal(study.read().grips.hovered,null);assert.equal(canvas.style.cursor,'default');
    assert.equal(send('pointerdown',p),false);
  }finally{await study.dispose();}
});

test('rejecting a saved lens releases the panel and its guide before another inspection',async()=>{
  const {scene,rows,frames,open}=await paintViewport();
  const disposed=[];
  scene.addEventListener('childadded',({child})=>{
    if(child.isMesh)for(const resource of [child.material,child.geometry])
      resource.addEventListener('dispose',()=>disposed.push(resource));
  });
  function empty(){
    assert.equal(rows.size,0);assert.equal(scene.children.length,0);
    assert.equal(frames.state().activeSubscriptions,0);
  }
  await assert.rejects(open({view:{near:0}}),/Invalid scene view/);
  empty();assert.equal(disposed.length,2);
  const study=await open();
  try{
    study.operations.showGrips(false);
    assert.equal(scene.children.length,2);assert.ok(!scene.children.some(c=>c.isMesh&&c.visible));
  }finally{await study.dispose();}
  empty();assert.equal(disposed.length,4);
});

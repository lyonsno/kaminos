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
    sheet.clearLoose();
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
    assert.ok(study.read().detached>0);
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
    assert.equal(study.read().detached,0);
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
  const {createWorkbenchSceneHost,createWorkbenchFrameService}=await import('../src/workbench-scene-host.mjs');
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
  const sheet=createSheet(),{open,point,send,frames}=await paintViewport();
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
    assert.equal(study.read().removed,0,'release should leave the loose paint available');
    frames.tick(0);
    for(let i=1;i<=200&&study.read().settling;i++)frames.tick(i*20);
    sheet.advance(4);
    assert.equal(study.read().settling,false);
    const fallen=point(study);
    assert.ok(Math.abs(fallen[0]-p[0])>60,'the grip must follow the fallen paint');
    const next=preview(fallen);
    assert.equal(study.read().grips.hovered,hovered);
    assert.ok(next.includes(hovered));
    const saved=study.snapshotInputs();
    await study.dispose();study=await open(saved);
    assert.deepEqual(study.read().grips.footprint,[]);
    assert.deepEqual(preview(point(study)),next);
    sheet.clearLoose();study.operations.clearLoose();
    assert.deepEqual(study.read().grips.footprint,[]);
    const cut=preview(point(study));
    assert.notEqual(study.read().grips.hovered,hovered);
    assert.ok(!cut.includes(hovered));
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
      send('pointermove',end);send('pointerup',end);study.operations.clearLoose();assert.ok(study.read().removed>removed);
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

test('letting go preserves an attached curl and a free flake through their fall and a second catch',async()=>{
  const {createSheet,bedHeight}=await import('../experiments/coating-peel/hand-sheet.mjs');
  for(const free of [false,true]){
    const s=createSheet(),lip=s.nearestLip(0,.53),cell=s.cells[lip];
    const center=()=>cell.p.reduce((a,p)=>a+p.y/3,0);
    assert.ok(s.grab(lip));
    s.pull(free?[-.63,.85,-.56]:[0,.22,0]);
    const high=center(),pose=structuredClone(cell.p);
    const damage=()=>[s.cells.map(c=>c.bonded),s.seams.map(e=>e.broken)];
    const before=damage(),piece=s.release();
    assert.equal(piece.includes(lip),free);
    assert.equal(cell.removed,false,'letting go must not discard the flake');
    assert.deepEqual(cell.p,pose,'the first released pose must still be the held pose');
    s.advance(1/15);
    assert.ok(center()<high&&center()>high*.65,'resolve the arc between the hand and the bed');
    for(let f=0;f<360&&s.settling;f++)s.advance(1/60);
    assert.equal(s.settling,false,'the solver should go to sleep');
    assert.ok(center()<high*.55);
    assert.deepEqual(damage(),before);
    if(free){
      assert.ok(cell.p[0].x<-.4,'the loose flake lands where it was held');
      assert.ok(cell.p.every(p=>p.y>=bedHeight(p.x,p.z)+.016),'clear the underlying intact paint');
    }
    const landed=structuredClone(cell.p);
    s.advance(1);
    assert.deepEqual(cell.p,landed);
    assert.ok(s.grab(lip));
    assert.deepEqual(cell.p,landed,'a second grip must start in place');
    s.pull([0,.07,0]);assert.ok(cell.p[0].y>landed[0].y+.055);
    s.release();
  }
});

test('reseating preserves ruptures and only clearing takes detached pieces off the panel',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const s=createSheet(),lip=s.nearestLip(0,.53);
  s.grab(lip);s.pull([-.63,.85,-.56]);
  const piece=s.release(),broken=s.seams.map(e=>e.broken),bonds=s.cells.map(c=>c.bonded);
  assert.ok(piece.length>4&&s.canGrab(s.cells[lip]));
  const attached=s.cells.find(c=>!c.bonded&&c.c.x>.8);
  s.reseat();
  assert.equal(s.settling,true);
  assert.ok(s.canGrab(s.cells[lip])&&s.cells[lip].p[0].x>-.15);
  assert.deepEqual(s.seams.map(e=>e.broken),broken);assert.deepEqual(s.cells.map(c=>c.bonded),bonds);
  const cleared=s.clearLoose();
  assert.ok(piece.every(i=>cleared.includes(i)&&s.cells[i].removed));
  assert.ok(!attached.removed&&s.cells[s.pin].bonded);
  assert.deepEqual(s.clearLoose(),[]);
  s.reseat();assert.equal(s.grab(lip),false);
});

test('a saved Paint panel continues the same fall and the landed lip takes a real pointer grab',async()=>{
  const {open,frames,point,send}=await paintViewport();
  let study=await open();
  const capture=()=>JSON.parse(JSON.stringify(study.snapshotInputs()));
  const advance=(offset,count)=>{for(let i=0;i<count;i++)frames.tick(offset+i*20);};
  try{
    frames.tick(0);
    const p=point(study),end=[p[0]-180,p[1]-140];
    assert.ok(send('pointerdown',p));const lip=study.read().held;
    send('pointermove',end);send('pointerup',end);
    assert.ok(study.read().settling&&study.read().detached>0);
    assert.equal(study.read().removed,0);
    frames.tick(0);frames.tick(143);
    const drop=capture();
    assert.equal(drop.damage.version,2);
    advance(163,200);assert.equal(study.read().settling,false);
    const landed=capture();
    assert.notDeepEqual(landed.damage,drop.damage);
    await study.dispose();study=await open(drop);
    assert.deepEqual(capture(),drop);
    frames.tick(5000);advance(5020,200);
    assert.deepEqual(capture(),landed);
    await study.dispose();study=await open(landed);
    assert.deepEqual(capture(),landed);
    const next=point(study);
    assert.ok(Math.abs(next[0]-p[0])>60);
    assert.ok(send('pointerdown',next));assert.equal(study.read().held,lip);
    send('pointerup',next);assert.deepEqual(capture(),landed,'a click alone leaves settled paint undisturbed');
    study.operations.clearLoose();assert.ok(study.read().removed>0);
    assert.equal(study.read().lastTaken,study.read().removed);
    const cleared=capture();await study.dispose();study=await open(cleared);
    assert.equal(study.read().detached,0);assert.ok(study.read().removed>0);
    assert.equal(study.operations.grab(lip),false);
    const {bonds,removed,tears}=cleared.damage;
    await study.dispose();study=await open({...cleared,damage:{version:1,bonds,removed,tears}});
    assert.ok(study.read().removed>0);
    assert.equal(study.read().settling,true,'v1 has to reconstruct the surviving lip');
    frames.tick(10000);frames.tick(14000);
    assert.equal(study.read().settling,false);
    assert.equal(capture().damage.removed,removed);
    await assert.rejects(open({...drop,damage:{...drop.damage,pose:''}}),/pose/i);
  }finally{await study.dispose();}
});

test('a deep fold and a sideways drag come to rest without creeping across the steel',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  for(const delta of [[0,.72,-.43],[.75,.51,-.05],[.85,.94,-.25]]){
    const sheet=createSheet();
    sheet.grab(sheet.nearestLip(0,.53));sheet.pull(delta);sheet.release();
    sheet.advance(4);
    assert.equal(sheet.settling,false,'still sliding after four seconds '+delta);
  }
});

test('a deep fold mid-fall fits the Workbench request line and resumes at the same substep',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {writeOwnerExperimentAddress}=await import('../src/owner-experiment-entry.mjs');
  const s=createSheet();s.grab(s.nearestLip(0,.53));s.pull([0,.72,-.43]);s.release();
  s.advance(.123);
  const {damage,restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const value=damage(s);
  const href=writeOwnerExperimentAddress('http://localhost/?workspace=workbench',{id:'enamel-hand-peel',inputs:{damage:value}});
  // serve.py uses BaseHTTPRequestHandler's 65536-byte request line.
  assert.ok(('GET /'+new URL(href).search+' HTTP/1.1\r\n').length<=65536,'a direct reload would be refused');
  const copy=restore(JSON.parse(JSON.stringify(value)));
  s.advance(.13);copy.advance(.13);
  assert.deepEqual(damage(copy),damage(s));
});

test('a flake pulled off the near edge lands on the bench below the steel and stays catchable',async()=>{
  const {open,frames,point,send,scene}=await paintViewport();
  const {restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {connected}=await import('../experiments/coating-peel/hand-release.mjs');
  const {Box3}=await import('../lib/three.webgpu.js');
  const study=await open();
  try{
    frames.tick(0);
    const start=point(study),end=[start[0]-180,start[1]+110];
    assert.ok(send('pointerdown',start));const lip=study.read().held;
    send('pointermove',end);send('pointerup',end);
    for(let i=1;i<=180;i++)frames.tick(i*20);
    assert.equal(study.read().settling,false);
    const loose=[...connected(restore(study.snapshotInputs().damage).cells[lip])];
    const steel=new Box3().setFromObject(scene.getObjectByName('Steel edge'));
    const points=loose.flatMap(c=>c.p);
    assert.ok(loose.some(c=>c.id===lip)&&points.every(p=>p.z>steel.max.z),'clear the near edge');
    const bottom=Math.min(...points.map(p=>p.y))-.008;
    assert.ok(bottom<steel.max.y-.03,'the steel must end at the visible edge');
    const pad=scene.getObjectByName('Catch mat');
    assert.ok(pad?.visible&&pad.material.visible);
    const bounds=new Box3().setFromObject(pad);
    assert.ok(points.every(p=>p.z<=bounds.max.z&&p.x>=bounds.min.x&&p.x<=bounds.max.x));
    assert.ok(Math.abs(bottom-bounds.max.y)<.0001,'contact with the visible mat');
    const landed=point(study);
    assert.ok(send('pointerdown',landed));assert.equal(study.read().held,lip);
    send('pointerup',landed);
  }finally{await study.dispose();}
});

test('loose paint resting on other flakes stops moving after repeated pulls',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const sheet=createSheet();
  for(const lip of [1247,1125,1238,1204,1231,1014]){
    assert.ok(sheet.grab(lip));
    sheet.pull([sheet.cells[lip].c.x<-.1?-.63:.63,.85,-.56]);sheet.release();
    sheet.advance(.12);for(let i=0;i<8&&sheet.settling;i++)sheet.advance(1);
    assert.equal(sheet.settling,false,'persistent motion at lip '+lip);
  }
});

async function stackedPaint(stack=true){
  const {restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {open,point,send}=await paintViewport();
  const study=await open();
  try{
    const p=point(study);
    assert.ok(send('pointerdown',p));
    // Replay the two-piece tear from the 878px-tall browser canvas at the same field of view.
    const move=t=>[p[0]-180*(800/878)*t,p[1]-140*(800/878)*t];
    for(let i=1;i<=8;i++)send('pointermove',move(i/8));
    send('pointerup',move(1));
    const s=restore(study.snapshotInputs().damage);s.advance(4);
    if(stack){assert.ok(s.grab(1254));s.pull([-.4,.15,.04]);s.release();s.advance(4);}
    return s;
  }finally{await study.dispose();}
}

test('a six-pixel drag under the chip keeps all three of its faces catchable',async()=>{
  const {damage,restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {open,send,camera,frames}=await paintViewport();
  const {Vector3}=await import('../lib/three.webgpu.js');
  const s=await stackedPaint();
  let study=await open({damage:damage(s)});
  const center=id=>{
    const face=restore(study.snapshotInputs().damage).cells[id];
    const p=face.p.reduce((p,q)=>p.add(q),new Vector3()).multiplyScalar(1/3).project(camera);
    return [(1+p.x)*600,(1-p.y)*400];
  };
  const catches=()=>{
    for(const id of [1254,1255,1190]){
      const p=center(id);
      assert.ok(send('pointerdown',p));assert.equal(study.read().held,id,'catch the visible upper chip');
      send('pointerup',p);
    }
  };
  try{
    frames.tick(0);catches();
    const a=center(1247),b=[a[0]+6,a[1]];
    assert.ok(send('pointerdown',a));assert.equal(study.read().held,1247);
    send('pointermove',b);
    for(let i=1;i<=15;i++)frames.tick(i*20);
    send('pointerup',b);
    for(let i=16;i<=180;i++)frames.tick(i*20);
    assert.equal(study.read().settling,false);
    const saved=study.snapshotInputs();await study.dispose();study=await open(saved);
    catches();
  }finally{await study.dispose();}
});

test('taking a supporting strip makes the loose corner on top fall, even across a saved interruption',async()=>{
  const {restore,damage}=await import('../experiments/coating-peel/hand-state.mjs');
  const {bedHeight}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const s=await stackedPaint();
  const clearance=sheet=>Math.min(...sheet.cells[1254].p.map(q=>q.y-bedHeight(q.x,q.z)));
  const before=clearance(s);
  assert.ok(before>.021,'the small corner must be resting on the large strip');
  const chip=s.cells[1254];
  assert.ok(s.grab(1247));s.pull([.5,.4,-.3]);
  const lifted=clearance(s);
  assert.ok(lifted>before,'the strip lifts its load while sliding out');
  for(let i=0;i<3;i++){
    const p=chip.p[i],q=chip.p[(i+1)%3];
    assert.ok(Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)<1.04*chip.lengths[i],'support cannot stretch a passing chip');
  }
  s.release();
  assert.equal(clearance(s),lifted);
  s.advance(.04);
  assert.ok(clearance(s)<lifted&&clearance(s)>.01,'unsupported paint starts falling');
  const back=restore(damage(s));
  s.advance(4);back.advance(4);
  assert.ok(clearance(back)<.01,'now resting on oxide');
  assert.deepEqual(damage(back),damage(s));
});

test('a separate hand load leaves a falling piece in flight and a direct catch stops it in place',async()=>{
  const {restore,damage}=await import('../experiments/coating-peel/hand-state.mjs');
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const s=createSheet(),lip=s.nearestLip(0,.53);
  s.grab(lip);s.pull([-.63,.85,-.56]);s.release();s.advance(.104);
  const other=s.nearestLip(.83,.53),ref=restore(damage(s));
  assert.ok(s.grab(other));
  const compare=dt=>{
    s.advance(dt);ref.advance(dt);
    assert.deepEqual(s.cells[lip].p,ref.cells[lip].p);
    assert.deepEqual(s.cells[lip].prev,ref.cells[lip].prev);
  };
  compare(.068);
  s.pull([0,.045,0]);compare(.09);
  s.release();compare(.06);
  const caught=structuredClone(s.cells[lip].p);assert.ok(s.grab(lip));
  s.advance(.3);assert.deepEqual(s.cells[lip].p,caught);
  s.release();s.advance(4);assert.ok(s.cells[lip].p[0].y<caught[0].y);
});

test('a quick lift carries the chip, and continuing the same drag after a pause frees it',async()=>{
  const {bedHeight}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const s=await stackedPaint();
  const gap=()=>Math.min(...s.cells[1254].p.map(q=>q.y-bedHeight(q.x,q.z)));
  const before=gap();
  assert.ok(s.grab(1247));
  s.pull([.018,.045,0]);s.advance(1);
  assert.ok(gap()>before+.02,'the lower strip crosses multiple hand increments in one event');
  s.pull([.5,.4,-.3]);s.advance(1);
  assert.ok(gap()<.01,'the chip falls before the lower strip is released');
  s.release();
});

test('a strip and its optional chip both lose support when the bottom flake is withdrawn',async()=>{
  const {damage,restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {connected,wakeUnsupported}=await import('../experiments/coating-peel/hand-release.mjs');
  const {bedHeight}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const original=await stackedPaint(false);
  for(const withChip of [false,true]){
    const s=restore(damage(original));
    const place=(lip,d)=>{
      assert.ok(s.grab(lip));s.pull(d);s.release();s.advance(4);assert.ok(!s.settling);
    };
    // Center the upper pieces inside the footprint of the curled base.
    place(1271,[.45,.55,.4]);place(1248,[1.535,.4,.367]);
    if(withChip)place(1254,[1.135,.25,.42]);
    const gap=(sheet,id)=>Math.min(...[...connected(sheet.cells[id])].flatMap(f=>f.p.map(p=>p.y-bedHeight(p.x,p.z)-.008)));
    assert.ok(gap(s,1248)>.012);
    if(withChip)assert.ok(gap(s,1254)>.027);
    // Isolate loss of support from the hand lifting whatever it passes.
    for(const cells of [s.cells,[...s.cells].reverse()]){
      const awake=new Set();
      wakeUnsupported(cells,awake,bedHeight);
      assert.equal(awake.size,0,'intact stack stays at rest');
      wakeUnsupported(cells,awake,bedHeight,connected(s.cells[1271]));
      assert.ok(awake.has(s.cells[1248]));
      assert.equal(awake.has(s.cells[1254]),withChip);
    }
    const {send,open,frames}=await paintViewport();
    const study=await open({damage:damage(s)});
    try{
      const a=[1041.9659,750.2683],b=[681.9659,590.2683];
      assert.ok(send('pointerdown',a));assert.equal(study.read().held,1271);
      send('pointermove',b);send('pointerup',b);
      const fall=restore(study.snapshotInputs().damage);
      const faces=withChip?[1248,1254]:[1248];
      for(const id of faces)assert.ok(fall.fall?.awake.has(fall.cells[id]),'unsupported lip '+id+' chip='+withChip);
      if(withChip){
        frames.tick(0);frames.tick(150);
        const mid=study.snapshotInputs(),control=restore(mid.damage);
        const cell=control.cells[1254],h=study.operations.locate(cell.c);
        const pixel=h=>[(1+h.ndc[0])*600,(1-h.ndc[1])*400];
        const xy=pixel(h);
        assert.ok(send('pointerdown',xy));assert.equal(study.read().held,1254);
        frames.tick(167);send('pointerup',xy);
        control.advance(.017);
        const live=restore(study.snapshotInputs().damage),reopened=restore(mid.damage);
        assert.ok(reopened.grab(1254));reopened.advance(.017);reopened.release();
        for(const caught of [live,reopened]){
          assert.deepEqual(caught.cells[1249].p,control.cells[1249].p,'catching an overhead chip cannot raise the strip below');
          caught.advance(4);
          assert.ok(Math.abs(gap(caught,1248))<.0001&&gap(caught,1254)>.012);
        }
        for(let i=1;i<=160;i++)frames.tick(167+i*25);
        for(const id of [1254,1255,1190]){
          const p=pixel(study.operations.locate(control.cells[id].c));
          assert.ok(send('pointerdown',p));assert.equal(study.read().held,id);
          send('pointerup',p);
        }
      }
      fall.advance(.04);
      const back=restore(damage(fall));
      fall.advance(4);back.advance(4);
      assert.equal(back.settling,false);
      assert.deepEqual(damage(back),damage(fall));
      assert.ok(Math.abs(gap(back,1248))<.0001,'strip reaches mat');
      if(withChip)assert.ok(gap(back,1254)>.012&&gap(back,1254)<.019,'chip on strip');
    }finally{await study.dispose();}
  }
});

test('a chip torn free outside the grip falls before pointer-up and stays put on release',async()=>{
  const {open,frames,send,point}=await paintViewport();
  const {restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {connected}=await import('../experiments/coating-peel/hand-release.mjs');
  const study=await open();
  try{
    frames.tick(0);
    const p=point(study),move=t=>[p[0]-180*(800/878)*t,p[1]-140*(800/878)*t];
    assert.ok(send('pointerdown',p));
    for(let i=1;i<=8;i++)send('pointermove',move(i/8));
    const fresh=restore(null),at=id=>study.operations.locate(fresh.cells[id].c);
    const chip=at(1254),strip=at(1248);
    assert.equal(chip.id,1254);assert.equal(strip.id,1248);
    assert.equal(study.read().held,strip.id);assert.equal(study.read().detached,22);
    for(let i=1;i<=60;i++)frames.tick(i*20);
    const landed=at(chip.id);
    assert.ok(landed.ndc[1]<chip.ndc[1]-.01,'the separated chip should drop during the pause');
    assert.deepEqual(at(strip.id),strip);
    assert.equal(study.read().held,strip.id);
    send('pointerup',move(1));
    assert.deepEqual(at(chip.id),landed);
    const after=restore(study.snapshotInputs().damage);
    assert.equal(connected(after.cells[chip.id]).size,3);
    assert.ok(!after.fall.awake.has(after.cells[chip.id]));
    assert.ok(after.fall.awake.has(after.cells[strip.id]));
  }finally{await study.dispose();}
});

test('holding a distant corner leaves the connected curl free to fall',async()=>{
  const {restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {open,send,point,frames}=await paintViewport(),study=await open();
  try{
    frames.tick(0);
    const p=point(study),q=[p[0],p[1]-50];
    assert.ok(send('pointerdown',p));assert.equal(study.read().held,1248);
    send('pointermove',q);send('pointerup',q);
    for(let k=1;k<=4;k++)frames.tick(k*1000/60);
    const ref=restore(study.snapshotInputs().damage);
    assert.ok(ref.cells[1248].p[0].y>.1);
    const [x,y]=study.operations.locate(ref.cells[1277].c).ndc;
    const edge=[(1+x)*600,(1-y)*400];
    assert.ok(send('pointerdown',edge));assert.equal(study.read().held,1277);
    for(let k=5;k<=34;k++){
      frames.tick(k*1000/60);
      ref.advance((k*1000/60-(k-1)*1000/60)/1000);
    }
    send('pointerup',edge);
    const after=restore(study.snapshotInputs().damage);
    assert.ok(after.cells[1248].p[0].y<.04,'the curl fell while the corner was held');
    // Strain can travel through the continuous lip. Its resting height
    // should stay within one sixteenth of the film thickness of free fall.
    for(const [i,p] of after.cells[1248].p.entries())
      assert.ok(Math.abs(p.y-ref.cells[1248].p[i].y)<.001);
  }finally{await study.dispose();}
});

test('a stationary strip releases the chip that settled on it during a long catch',async()=>{
  const {restore,damage}=await import('../experiments/coating-peel/hand-state.mjs');
  const {bedHeight}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {wakeUnsupported}=await import('../experiments/coating-peel/hand-release.mjs');
  const s=await stackedPaint(false);
  for(const [id,d] of [[1271,[.45,.55,.4]],[1248,[1.515,.4,.337]],[1254,[1.115,.25,.39]]]){
    assert.ok(s.grab(id));s.pull(d);s.release();s.advance(4);
  }
  // One end already touches the mat. Removing the broad support
  // still changes the equilibrium of the strip and everything on it.
  const {connected}=await import('../experiments/coating-peel/hand-release.mjs');
  const resting=new Set();
  wakeUnsupported(s.cells,resting,bedHeight,connected(s.cells[1271]));
  assert.ok(resting.has(s.cells[1248])&&resting.has(s.cells[1254]));
  const {open,send,frames}=await paintViewport(),study=await open({damage:damage(s)});
  try{
    const a=[1041.9659,750.2683],b=[681.9659,590.2683];
    assert.ok(send('pointerdown',a));assert.equal(study.read().held,1271);
    send('pointermove',b);send('pointerup',b);frames.tick(0);frames.tick(150);
    const [x,y]=study.operations.locate(s.cells[1248].c).ndc;
    const p=[(1+x)*600,(1-y)*400];
    assert.ok(send('pointerdown',p));assert.equal(study.read().held,1248);
    for(let i=1;i<=200;i++)frames.tick(150+i*20);
    assert.equal(study.read().settling,false);
    send('pointerup',p);
    const back=restore(study.snapshotInputs().damage);
    assert.ok(back.cells[1248].p[0].y>.05);
    assert.ok(back.fall?.awake.has(back.cells[1254]),'the former support moved');
    for(let i=1;i<=160;i++)frames.tick(4150+i*25);
    back.advance(4);
    const landed=restore(study.snapshotInputs().damage);
    assert.deepEqual(damage(landed),damage(back));
    const unsupported=new Set();
    wakeUnsupported(landed.cells,unsupported,bedHeight);
    assert.equal(unsupported.size,0);assert.equal(landed.settling,false);
    assert.ok(landed.cells[1254].p.every(q=>q.y<0),'chip reached the bench stack');
  }finally{await study.dispose();}
});

test('an unsupported end can bend down on the very same strip as the fingers',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {connected}=await import('../experiments/coating-peel/hand-release.mjs');
  const s=createSheet(),lip=s.cells[1248],tip=s.cells[1255];
  s.grab(lip.id);s.pull([-.63,.85,-.56]);s.release();s.advance(.1);
  assert.ok(connected(lip).has(tip)&&!s.gripPatch(lip).has(tip));
  const fixed=structuredClone(lip.p),before=Math.min(...tip.p.map(q=>q.y));
  assert.ok(s.grab(lip.id));s.advance(1.5);
  assert.deepEqual(lip.p,fixed);
  assert.ok(Math.min(...tip.p.map(q=>q.y))<before-.005,'unsupported end can sag');
});

test('the same short curl and sideways tear survive a pause between pointer events',async()=>{
  const {restore}=await import('../experiments/coating-peel/hand-state.mjs');
  for(const [dx,dy] of [[0,-60],[-180,-140]]){
    const pull=async elapsed=>{
      const {open,point,send,frames}=await paintViewport(),study=await open();
      try{
        frames.tick(0);
        const p=point(study),q=i=>[p[0]+dx*i*100/878,p[1]+dy*i*100/878];
        assert.ok(send('pointerdown',p));
        for(let i=1;i<=8;i++){
          send('pointermove',q(i));
          if(elapsed)frames.tick(i*elapsed);
        }
        send('pointerup',q(8));
        const {bonds,tears}=study.snapshotInputs().damage;
        const s=restore(study.snapshotInputs().damage);
        assert.equal(s.cells[1248].removed,false);
        return {count:study.read().detached,bonds,tears};
      }finally{await study.dispose();}
    };
    const direct=await pull(0),paused=await pull(50);
    assert.equal(direct.count,dx?22:0);
    assert.deepEqual(paused,direct);
  }
});

test('regripping a falling curl fixes the fracture reference before the first displacement',async()=>{
  const {restore,damage}=await import('../experiments/coating-peel/hand-state.mjs');
  const {detached}=await import('../experiments/coating-peel/hand-release.mjs');
  async function recatch(before){
    const {open,point,send,frames}=await paintViewport(),study=await open();
    try{
      frames.tick(0);
      const p=point(study),q=[p[0],p[1]-50];
      assert.ok(send('pointerdown',p));send('pointermove',q);send('pointerup',q);
      let t=0;
      for(let i=1;i<=4;i++)frames.tick(t=i*1000/60);
      const s=restore(study.snapshotInputs().damage);
      const {id,ndc:[x,y]}=study.operations.locate(s.cells[1248].c);
      assert.equal(id,1248);
      const position=i=>[600*(1+x),400*(1-y)-130*i/8];
      assert.ok(send('pointerdown',position(0)));assert.equal(study.read().held,id);
      for(let i=0;i<before;i++)frames.tick(t+=17);
      send('pointermove',position(1));
      for(let i=before;i<3;i++)frames.tick(t+=17);
      for(let i=2;i<=8;i++){send('pointermove',position(i));frames.tick(t+=20);}
      send('pointerup',position(8));
      const atRelease=study.snapshotInputs().damage;
      frames.tick(t+4000);
      const settled=restore(study.snapshotInputs().damage);
      assert.equal(settled.settling,false);
      const {bonds,tears}=damage(settled);
      assert.equal(bonds,atRelease.bonds);assert.equal(tears,atRelease.tears);
      return {bonds,tears,free:detached(settled.cells).map(c=>c.id)};
    }finally{await study.dispose();}
  }
  const early=await recatch(1),late=await recatch(2);
  assert.ok(early.free.length>0);
  assert.deepEqual(early.free,late.free);
  assert.deepEqual(early,late);
});

test('the weathered lip stays curled under its own weight until its support changes',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  for(const pull of [false,true]){
    const s=createSheet(),end=s.cells[1277],initial=structuredClone(end.p);
    if(pull){assert.ok(s.grab(1248));s.pull([0,.14,0]);}
    else s.resume(new Set(s.cells.filter(c=>!c.bonded)));
    s.advance(.5);
    for(const [i,p] of end.p.entries())assert.ok(Math.abs(p.y-initial[i].y)<.004,'remote lip lost its bend');
    if(pull)assert.ok(s.cells[1248].p[0].y>.13);
  }
});

test('a strip with one corner on the mat still drops when its broad support slides out',async()=>{
  const {damage,restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {connected}=await import('../experiments/coating-peel/hand-release.mjs');
  const s=await stackedPaint(false);
  for(const [id,d] of [[1271,[.45,.55,.4]],[1248,[1.515,.4,.337]],[1254,[1.115,.25,.39]]]){
    assert.ok(s.grab(id));s.pull(d);s.release();s.advance(4);
  }
  const lower=[...connected(s.cells[1248])].flatMap(f=>f.p.map(q=>q.y));
  assert.ok(Math.min(...lower)<-.068&&Math.max(...lower)>-.052);
  const view={position:[1.2,1,3.8],target:[1.2,0,1],fov:43};
  const {open,send,frames}=await paintViewport(),study=await open({damage:damage(s),view});
  try{
    const a=[578.47,414.17],b=[578.47,594.17];
    assert.ok(send('pointerdown',a));assert.equal(study.read().held,1271);
    send('pointermove',b);send('pointerup',b);frames.tick(0);frames.tick(4000);
    const reopened=restore(study.snapshotInputs().damage);
    assert.ok(!reopened.settling);
    const chip=reopened.cells[1254];
    assert.ok(chip.p.every(q=>Math.abs(q.y+.0515)<.001),'one mat contact cannot hold up the rest of the strip and chip');
  }finally{await study.dispose();}
});

test('a stationary catch of an attached curl releases the same flap on either side of sleep',async()=>{
  const {restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {open,point,frames,send}=await paintViewport();
  const first=await open();
  let mid;
  try{
    frames.tick(0);
    const p=point(first),q=[p[0],p[1]-50];
    assert.ok(send('pointerdown',p));send('pointermove',q);send('pointerup',q);
    for(let i=1;i<=4;i++)frames.tick(i*1000/60);
    mid=first.snapshotInputs();
    assert.equal(first.read().detached,0);
    assert.ok(restore(mid.damage).cells[1248].p[0].y>.1);
  }finally{await first.dispose();}
  for(const count of [49,50]){
    const {open,frames,send}=await paintViewport(),study=await open(mid);
    try{
      frames.tick(0);
      const [x,y]=study.operations.locate(restore(mid.damage).cells[1248].c).ndc;
      const xy=[600*(1+x),400*(1-y)];
      assert.ok(send('pointerdown',xy));assert.equal(study.read().held,1248);
      for(let i=1;i<=count;i++)frames.tick(i*17);
      assert.equal(study.read().settling,count===49,'catch must straddle the sleep transition');
      send('pointerup',xy);frames.tick(count*17);frames.tick(count*17+4000);
      const {damage}=study.snapshotInputs(),s=restore(damage);
      assert.equal(damage.bonds,mid.damage.bonds);assert.equal(damage.tears,mid.damage.tears);
      assert.ok(!s.settling);
      assert.ok(s.cells[1248].p.every(q=>q.y<.02),'a sleeping flap cannot become a permanent support');
    }finally{await study.dispose();}
  }
});

test('reseating starts the fall of each loose piece without waiting for a remote pull',async()=>{
  const {restore}=await import('../experiments/coating-peel/hand-state.mjs');
  const {open,point,frames,send}=await paintViewport();
  let study=await open();
  const pixel=id=>{
    const c=restore(study.snapshotInputs().damage).cells[id];
    const [x,y]=study.operations.locate(c.c).ndc;
    return [(1+x)*600,(1-y)*400];
  };
  function pull(id,p,dx,dy,steps=1){
    assert.ok(send('pointerdown',p));assert.equal(study.read().held,id);
    for(let i=1;i<=steps;i++)send('pointermove',[p[0]+dx*i/steps,p[1]+dy*i/steps]);
    send('pointerup',[p[0]+dx,p[1]+dy]);
  }
  try{
    frames.tick(0);
    pull(1248,point(study),-180*800/878,-140*800/878,8);
    frames.tick(0);frames.tick(4000);
    pull(1277,pixel(1277),160,-140);
    frames.tick(4000);frames.tick(8000);
    assert.equal(study.read().detached,47);assert.equal(study.read().settling,false);
    const before=study.snapshotInputs().damage;
    study.operations.reseat();
    const mid=study.snapshotInputs();
    assert.ok(mid.damage.fall,'a detached chip should settle as part of reseating');
    frames.tick(8000);frames.tick(12000);
    const idle=study.snapshotInputs();
    assert.equal(idle.damage.fall,null);
    const control=restore(idle.damage);
    // The strip lies on steel. The chip touches steel at one corner
    // and rests a film thickness above it at the other two.
    const {bedHeight}=await import('../experiments/coating-peel/hand-sheet.mjs');
    const gaps=id=>control.cells[id].p.map(q=>q.y-bedHeight(q.x,q.z)-.008).sort((a,b)=>a-b);
    assert.ok(gaps(1248).every(g=>Math.abs(g)<.001));
    const [low,...high]=gaps(1254);
    assert.ok(Math.abs(low)<.001&&high.every(g=>Math.abs(g-.016)<.001));
    for(const remote of [false,true]){
      await study.dispose();study=await open(mid);
      frames.tick(12000);frames.tick(16000);
      assert.deepEqual(study.snapshotInputs(),idle);
      if(remote)pull(1277,pixel(1277),0,-12);
      frames.tick(16000);frames.tick(20000);
      const landed=study.snapshotInputs(),s=restore(landed.damage);
      assert.equal(s.settling,false);
      for(const k of ['bonds','tears','removed'])assert.equal(landed.damage[k],before[k]);
      await study.dispose();study=await open(landed);
      for(const id of [1248,1254]){
        assert.deepEqual(s.cells[id].p,control.cells[id].p);
        const p=pixel(id);
        assert.ok(send('pointerdown',p));assert.equal(study.read().held,id);send('pointerup',p);
      }
    }
  }finally{await study.dispose();}
});

test('a reseated curl still attached at the root settles before the next grip',async()=>{
  const {restore,damage}=await import('../experiments/coating-peel/hand-state.mjs');
  const {open,point,frames,send}=await paintViewport();
  let study=await open();
  const height=s=>s.cells[1248].p.reduce((sum,q)=>sum+q.y,0)/3;
  try{
    frames.tick(0);
    const [x,y]=point(study);
    assert.ok(send('pointerdown',[x,y]));assert.equal(study.read().held,1248);
    send('pointermove',[x,y-50]);send('pointerup',[x,y-50]);
    frames.tick(0);frames.tick(4000);
    assert.equal(study.read().detached,0);
    const {bonds,tears,removed}=study.snapshotInputs().damage;
    study.operations.reseat();
    const mid=study.snapshotInputs();
    assert.ok(height(restore(mid.damage))>.05,'start from the raised lip');
    frames.tick(4000);frames.tick(8000);
    const idle=study.snapshotInputs(),lip=restore(idle.damage);
    assert.ok(height(lip)<.01,'the attached curl should settle without a second pull');
    assert.equal(idle.damage.fall,null);
    assert.ok(lip.canGrab(lip.cells[1248]));
    for(const [key,value] of Object.entries({bonds,tears,removed}))assert.equal(idle.damage[key],value);
    const legacy=restore({version:1,bonds,tears,removed});
    legacy.advance(4);
    assert.deepEqual(damage(legacy),idle.damage);
    await study.dispose();study=await open(mid);
    frames.tick(8000);frames.tick(12000);
    assert.deepEqual(study.snapshotInputs(),idle);
  }finally{await study.dispose();}
});

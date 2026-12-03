// kaminos-test: node
import assert from 'node:assert/strict';
import * as T from '../lib/three.core.js';
import {createMechanismController} from '../experiments/link-workshop.experiment.mjs';
import {furnaceAssembly} from '../experiments/link-workshop/furnace.mjs';
import {createSceneEdits,transformPose} from '../scene-edit-session.mjs';
const source=furnaceAssembly(),scene=new T.Group(),entries=[],edits=createSceneEdits({read(){throw Error('ordinary object');},write(){}});let adapter;
const host={scene:{objects:()=>entries,async open(){return {async attach(root){scene.add(root);return {id:'mechanism',root};},redraw(){},readView(){return {};},onFrame(){return ()=>{};},async dispose(){}};}},controls:{document:{defaultView:{kaminosSceneEdits:edits,kaminosSelection:{set(){}}}},components:{register(id,a){adapter=a;return {changed(fn){edits.cancel();fn?.();},enter(){adapter.enter();},dispose(){}};}}}};
let root=new T.Group();root.userData.linkMechanism=source.recipe;root.userData.linkGeometry=source.geometry;root.position.set(2,1,-3);root.rotation.y=.2;scene.add(root);entries.push({id:'mechanism',object:root});
let runtime=await createMechanismController({host,inputs:{root}});
class El{constructor(tag){this.tagName=tag;this.style={};this.children=[];this.hidden=false;this.attributes={};}setAttribute(k,v){this.attributes[k]=v;}append(...items){for(const x of items)if(typeof x==='object')this.children.push(x);}replaceChildren(...items){this.children=items.filter(x=>typeof x==='object');}}
let mounted;const doc={activeElement:null,getElementById(){return null;},addEventListener(){},removeEventListener(){},createElement:tag=>new El(tag)};
host.controls.installNumberDrag=()=>({dispose(){}});host.controls.mountObject=m=>{mounted=m;return {dispose(){}};};
runtime.mount({root:new El('div'),document:doc,invoke:(op,args)=>Promise.resolve(runtime.operations[op](args))});runtime.operations.mode({value:'B'});
const find=(el,label)=>el?.textContent===label?el:el?.children?.map(n=>find(n,label)).find(Boolean);const button=find(mounted.playback,'Shape parts');assert.ok(button);const path=(el,target)=>el===target?[el]:el.children?.map(c=>path(c,target)).filter(Boolean).map(p=>[el,...p])[0];assert.ok(path(mounted.playback,button).every(e=>!e.hidden&&e.style.display!=='none'),'Shape parts must be reachable in Pose B, where the fixture starts');

// Tool identity, visible instructions and the invoked mode stay together across poses.
const byTool=(el,id)=>el?.attributes?.['data-mechanism-tool']===id?el:el?.children?.map(n=>byTool(n,id)).find(Boolean);
const visible=(el)=>path(mounted.playback,el)?.every(n=>!n.hidden&&n.style.display!=='none');
for(const id of ['select','shape','draw','connect','piston','mirror']){
 const toolButton=byTool(mounted.playback,id);
 assert.ok(toolButton&&visible(toolButton),`A labeled ${id} tool is discoverable from the starting pose`);
 assert.ok(toolButton.attributes['aria-label']&&toolButton.title&&toolButton.children.some(c=>c.attributes?.['aria-hidden']==='true'),`The ${id} icon has a name and usage hint`);
}
assert.equal(byTool(mounted.playback,'draw').disabled,true);
await byTool(mounted.playback,'shape').onclick();
assert.equal(runtime.read().tool,'shape');
assert.equal(byTool(mounted.playback,'shape').attributes['aria-pressed'],'true');
await byTool(mounted.playback,'select').onclick();
assert.equal(runtime.read().tool,'select');
runtime.operations.mode({value:'build'});
assert.equal(byTool(mounted.playback,'draw').disabled,false);
await byTool(mounted.playback,'piston').onclick();
assert.equal(runtime.read().tool,'piston');
runtime.operations.mode({value:'B'});
assert.equal(runtime.read().tool,'select','Leaving Build exits a build-only tool');

assert.equal(typeof runtime.operations.selectShape,'function','Each body constituent needs native shape selection');
const choices=runtime.operations.shapes();const wall=choices.find(s=>s.name==='Roof shell');assert.ok(wall);
runtime.operations.selectShape(wall);let handle=adapter.target(),before=handle.read();
const boundsHelper=scene.children.find(o=>o.userData.bodyShapeBounds);assert.ok(boundsHelper?.visible,'The selected constituent must have actual visible bounds, not just a framing target');
assert.equal(handle.type,'body-shape');assert.equal(handle.frameObjects.length,1,'Selected constituent supplies visible native bounds');
// TransformControls changes its proxy, then the host asks for the current target
// before forwarding that transform to preview. A target lookup must preserve it.
edits.begin(handle.id);
handle.object.position.x+=0.25;
assert.ok(Math.abs(adapter.target().object.position.x-before.position[0]-.25)<1e-8,
 'Looking up the active shape target must preserve the pending gizmo delta');
edits.cancel();
let parses=0;const parse=T.ObjectLoader.prototype.parse;T.ObjectLoader.prototype.parse=function(...a){parses++;return parse.apply(this,a);};
try{
 edits.begin(handle.id);for(const amount of [.1,.2,.3])edits.preview({...before,...transformPose(before,{operation:'translate',axis:'y',amount})});edits.commit();
 assert.equal(parses,0,'Shape dragging changes retained matrices without decoding meshes');
 const after=adapter.target().read();assert.ok(Math.abs(after.position[1]-before.position[1]-.3)<1e-7);
 assert.deepEqual(runtime.read().recipe,source.recipe,'Editing a shape never silently changes hinge spans or actuator endpoints');
 edits.undo();assert.ok(Math.abs(adapter.target().read().position[1]-before.position[1])<1e-7);edits.redo();assert.ok(Math.abs(adapter.target().read().position[1]-after.position[1])<1e-7);
 const count=runtime.operations.shapes().length;runtime.operations.duplicateShape();assert.equal(runtime.operations.shapes().length,count+1);runtime.operations.removeShape();assert.equal(runtime.operations.shapes().length,count);edits.undo();assert.equal(runtime.operations.shapes().length,count+1);edits.undo();assert.equal(runtime.operations.shapes().length,count);runtime.operations.selectShape(wall);
 const roofPacket=runtime.operations.exportBodies();const untouched=roofPacket.bodies.find(b=>b.id==='link:1');assert.ok(untouched);
 const door=runtime.operations.shapes().find(s=>s.name==='Door shell');runtime.operations.selectShape(door);handle=adapter.target();const initial=handle.read();
 edits.begin(handle.id);edits.preview({...initial,...transformPose(initial,{operation:'scale',axis:'z',frame:'local',amount:1.2})});edits.cancel();assert.deepEqual(adapter.target().read().scale,initial.scale);
 const packageBeforePose=runtime.operations.exportBodies();runtime.operations.selectBody({id:'link:1'});runtime.operations.mode({value:'B'});runtime.operations.move({joint:1,point:[.85,3.6],mode:'B'});
 assert.equal(runtime.operations.exportBodies().bodies.find(b=>b.id==='anchor:0').object.object.children[0].children[1].matrix[13],roofPacket.bodies.find(b=>b.id==='anchor:0').object.object.children[0].children[1].matrix[13],'Detail edit survives articulation');
 // Normal reconstruction retains edits without a feature-only state file.
 const recipe=structuredClone(root.userData.linkMechanism),geometry=structuredClone(root.userData.linkGeometry);edits.clear();await runtime.dispose();root.removeFromParent();entries.length=0;
 root=new T.Group();root.userData.linkMechanism=recipe;root.userData.linkGeometry=geometry;scene.add(root);entries.push({id:'mechanism',object:root});runtime=await createMechanismController({host,inputs:{root}});
 const restored=runtime.operations.shapes().find(s=>s.name==='Roof shell');runtime.operations.selectShape(restored);const restoredRoof=adapter.target().read();assert.ok(restoredRoof.position.every(Number.isFinite));
 assert.throws(()=>runtime.operations.selectShape({body:'anchor:0',path:[999]}),/shape/i);
}finally{T.ObjectLoader.prototype.parse=parse;edits.clear();await runtime.dispose();}
console.log('Native constituent shape transforms retain body ownership, history and reconstruction');

// An ordinary, unreturned body can be shaped without serializing its buffers
// again on every inspector/frame read before the first edit.
{
 const bare=new T.Group();bare.userData.linkMechanism=source.recipe;scene.add(bare);entries.length=0;entries.push({id:'mechanism',object:bare});const c=await createMechanismController({host,inputs:{root:bare}});
 let serializations=0;const original=T.Object3D.prototype.toJSON;T.Object3D.prototype.toJSON=function(...a){serializations++;return original.apply(this,a);};
 try{const part=c.operations.shapes().find(s=>s.body==='link:1');c.operations.selectShape(part);const count=serializations;for(let i=0;i<4;i++)adapter.target().read();assert.equal(serializations,count,'Repeated native reads reuse the prepared geometry snapshot');}finally{T.Object3D.prototype.toJSON=original;edits.clear();await c.dispose();}
}

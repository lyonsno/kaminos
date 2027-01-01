// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {press,bottle,meshFaces,coatedFaces,placement} from '../experiments/coating-peel/still-life.mjs';
import {Mesh,Matrix4,Vector3} from '../lib/three.webgpu.js';
import {recipe} from '../experiments/coating-peel/spray-cure.mjs';
import {makeCoupon} from '../experiments/coating-peel/spray-display.mjs';
import {referenceSource} from '../experiments/coating-peel/spray-reference.mjs';

const count=recipe.nx*recipe.nz;
const coat={film:new Float64Array(count).fill(40),cut:new Float64Array(count)};
const vertex=(g,i)=>new Vector3().fromBufferAttribute(g.attributes.position,i);

test('the live enamel and clipped teacher transfer the same primer, film and backing along the new support normal',()=>{
 const support=[],normal=[];
 for(let j=0;j<recipe.nz;j++)for(let i=0;i<recipe.nx;i++){
   support.push(new Vector3(i*.01,1+j*.006,j*.008));
   normal.push(new Vector3(0,.8,-.6));
 }
 const carrier={support,normal};
 const coupon=makeCoupon(coat,{lights:null},undefined,carrier);
 const front=vertex(coupon.top.geometry,0),back=vertex(coupon.bottom.geometry,0);
 assert.ok(front.distanceTo(support[0].clone().addScaledVector(normal[0],(recipe.primer+40)*.00022))<1e-6,'front must follow the supplied surface');
 assert.ok(back.distanceTo(support[0].clone().addScaledVector(normal[0],-recipe.stock*.00022))<1e-6);
 const {triangles}=referenceSource(coat,{long:true},undefined,undefined,carrier);
 const face=triangles.find(t=>t.coating);
 assert.deepEqual(face.a,front.toArray());
 assert.deepEqual(face.coating.opticalDepth,Array(3).fill(40/recipe.pigmentLength));
 assert.ok(triangles.some(t=>t.materialIndex===0&&t.a.every((v,i)=>v===back.getComponent(i))));
});


test('the dish and the lid curve in opposite directions and present continuous, upward charts',()=>{
 for(const shape of ['dish','lid']){
   const {support,normal}=press(shape);
   assert.equal(support.length,count);
   assert.ok(normal.every(n=>n.y>0&&Math.abs(n.length()-1)<1e-6));
   assert.ok(support.every((p,i)=>p.y>=recipe.stock*.00022*normal[i].y-1e-6));
   const rise=support[count>>1].y-support[recipe.nx>>1].y;
   assert.ok(shape==='dish'?rise<-.08:rise>.16);
 }
});
test('translating the striped bottle moves the traced geometry and preserves its local finish',()=>{
 const vessel=bottle();
 const read=()=>{vessel.updateMatrixWorld(true);return meshFaces(vessel);};
 const a=read();
 assert.ok(new Set(a.map(t=>t.materialIndex)).size>=3);
 vessel.position.x+=.36;
 const b=read();
 assert.equal(a.length,b.length);
 for(let i=0;i<a.length;i++){
   assert.ok(a[i].materialIndex>=3);
   assert.ok(Math.abs(b[i].a[0]-a[i].a[0]-.36)<1e-6);
   assert.deepEqual(a[i].finish,b[i].finish);
 }
});

test('teacher keeps changed placements out of the previous trace while an object is in motion',()=>{
 const move=placement('initial');
 assert.equal(move.defer('initial'),false);
 assert.equal(move.defer('placing'),true);
 assert.equal(move.defer('last'),true);
 assert.equal(move.defer('last'),false);
});
test('table-local conversion preserves world points, layer identity and normal direction',()=>{
 const m=new Mesh();
 m.rotation.z=Math.PI/2;m.position.x=.4;m.updateMatrixWorld(true);
 const face={a:[0,0,0],b:[1,0,0],c:[0,0,1],materialIndex:2,coating:{substrate:1},
   finish:[{normal:[0,1,0]},{normal:[0,1,0]},{normal:[0,1,0]}]};
 const [t]=coatedFaces([face],m,new Matrix4().makeTranslation(-.3,0,0));
 assert.equal(t.materialIndex,2);assert.equal(t.coating.substrate,1);
 assert.ok(new Vector3(...t.b).distanceTo(new Vector3(.1,1,0))<1e-6);
 assert.ok(new Vector3(...t.finish[0].normal).distanceTo(new Vector3(-1,0,0))<1e-6);
 assert.deepEqual(face.b,[1,0,0]);
});

test('a deferred comparison can change lights and enable tracing without building a hidden or moving scene',async()=>{
 const {surfaceTeacherExperiment}=await import('../experiments/surface-teacher-experiment.mjs');
 const {Scene,PerspectiveCamera,BufferGeometry}=await import('../lib/three.webgpu.js');
 const space=new Scene(),camera=new PerspectiveCamera(),device=new EventTarget();
 device.limits={maxTextureDimension2D:4096};
 const renderer={backend:{device},getDrawingBufferSize:v=>v.set(320,240)};
 let visible=false,deferred=true,inputs;
 const session={readView:()=>({}),setView(){},onFrame(){},redraw(){},dispose(){},
   attach(o){space.add(o);return {id:o.id};}};
 const study=surfaceTeacherExperiment({createSource:()=>({materials:[],config:{},
   get triangles(){assert.fail('no trace geometry while the comparison is deferred');}}),
   defaultTracing:false,sweepLight:()=>[],liveAppearance:{geometry:new BufferGeometry(),
     mountComparisonDisplay:()=>({sync(){},dispose(){},deferTrace:()=>deferred})}});
 const scene=await study.create({host:{scene:{open:()=>session,rendering:()=>({renderer,scene:space,camera}),
   isVisible:()=>visible}},record(){},updateInputs:value=>{inputs=value;}});
 try{
   const hidden=await scene.operations.configure({tracing:true,keyAngle:92});
   assert.equal(hidden.displaySourceVisible,false);
   assert.equal(hidden.effective,null);
   assert.equal(inputs.keyAngle,92);
   visible=true;
   const moving=await scene.operations.configure({keyAngle:-104});
   assert.equal(moving.effective,null);
   assert.equal(inputs.keyAngle,-104);
   deferred=false;
   await assert.rejects(scene.operations.configure({keyAngle:18}),/no trace geometry/);
 }finally{await scene.dispose();}
});

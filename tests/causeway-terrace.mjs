// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCausewayTrainingSource} from '../causeway-training-source.mjs';

test('terrace recipe exercises the actual three levels of one periodic joint exchange',()=>{
 const s=createCausewayTrainingSource({terrace:1,width:.12,depth:.12,relief:.0237});
 assert.equal(s.formation.kind,'periodic-area-feedback');
 const {upper,lower}=s.formation.exchange;
 assert.notDeepEqual(upper,lower);
 for(const part of ['upper','riser','lower','joint']){
  assert.ok(s.triangles.some(t=>t.region===part),part);
 }
 for(const t of s.triangles){
  for(const [x,y,z] of [t.a,t.b,t.c]){
   assert.ok(Number.isFinite(y)&&y<=s.referenceHeight);
   assert.ok(Math.abs(x)<=.06000001&&Math.abs(z)<=.06000001);
  }
 }
 assert.equal(s.periodic.width,.12);
 assert.ok(s.periodic.minY<s.periodic.maxY);
});

test('the old and new contact belong to both stones on opposite sides of the four-site tie',()=>{
 const source=createCausewayTrainingSource({terrace:1});
 const {exchange,sites,levels}=source.formation;
 // Verify that the declared event is at the intersection of the four power cells.
 const hi=levels.findIndex(l=>l.depth>exchange.depth),a=levels[hi-1],b=levels[hi];
 const f=(exchange.depth-a.depth)/(b.depth-a.depth);
 const scores=sites.map(([x,z],i)=>x*x+z*z-((1-f)*a.weights[i]+f*b.weights[i]));
 const participants=[...exchange.upper,...exchange.lower];
 for(const id of participants)assert.ok(Math.abs(scores[id]-Math.min(...scores))<1e-8);
 const wallHeights=[];
 for(const [pair,side] of [[exchange.upper,'upper'],[exchange.lower,'lower']]){
  const joint=source.triangles.filter(t=>t.region==='joint'&&pair.includes(t.column)&&pair.includes(t.neighbor));
  wallHeights.push(joint.flatMap(t=>[t.a[1],t.b[1],t.c[1]]));
  for(const id of pair){
   const other=pair.find(i=>i!==id);
   const faces=source.triangles.filter(t=>t.column===id&&t.neighbor===other);
   assert.ok(faces.some(t=>t.region==='joint'));
   assert.ok(faces.some(t=>t.region===side),'physical bevel on the exposed tread');
  }
  assert.ok(source.triangles.some(t=>t.region==='riser'&&pair.includes(t.column)&&pair.includes(t.neighbor)),'riser intersects this contact');
 }
 assert.ok(Math.min(...wallHeights[0]) > Math.max(...wallHeights[1]),'the old wall ends above the new wall');
});

test('opposite chart boundaries have matching rock and vertical cross sections',()=>{
 const source=createCausewayTrainingSource({terrace:1,width:.12,depth:.12,relief:.008});
 for(const axis of [0,2]){
  // Tessellation can split a straight boundary segment differently on either side.
  // Sample the full segment set below instead of requiring identical triangle indices.
  const crossings=sign=>{
   const lines=[];
   for(const t of source.triangles){
    const pts=[t.a,t.b,t.c].filter(p=>Math.abs(p[axis]-sign*.06)<1e-8);
    if(pts.length===2)lines.push({a:pts[0],b:pts[1],id:t.column});
   }
   const values=[];
   for(let i=0;i<93;i++){
    const h=.12*((i+.371)/93-.5),cross=[];
    for(const {a,b,id} of lines){
     const a0=a[2-axis],b0=b[2-axis];
     if((a0<h)===(b0<h))continue;
     const y=a[1]+(h-a0)*(b[1]-a[1])/(b0-a0);
     cross.push([id,y]);
    }
    cross.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);values.push(cross);
   }
   return values;
  };
  const left=crossings(-1),right=crossings(1);
  for(let i=0;i<left.length;i++){
   assert.ok(left[i].length>0);
   assert.equal(left[i].length,right[i].length);
   for(let j=0;j<left[i].length;j++){
    assert.equal(left[i][j][0],right[i][j][0]);
    assert.ok(Math.abs(left[i][j][1]-right[i][j][1])<1e-7);
   }
  }
 }
});

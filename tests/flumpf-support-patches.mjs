// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFlumpf} from '../ash/support-patches.mjs';

const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} differs from ${b}`);

test('coverage grows along a support, coalesces equal neighbors, and preserves a bare gap',()=>{
 const field=createFlumpf({tileSize:1,depth:3,rail:{x:0,y:.55,z:.5,radius:.1,length:2}});
 for(let u=-.9375;u<-.5;u+=.125)for(let v=.0625;v<.5;v+=.125)field.add('floor',u,v,.0005);
 assert.equal(field.patches('floor').length,1);
 field.add('floor',-.1875,.1875,.002);
 assert.equal(field.height('floor',-.375,.1875),0);
 const hits=field.depositColumn(-.7,.5,.0001,1.2);
 assert.equal(hits.support,'rail');
 for(const x of [-.6,-.5,-.4,-.3])field.depositColumn(x,.5,.0001,1.2);
 assert.ok(field.patches('rail').some(p=>p.u<-.65));
 assert.ok(field.patches('rail').some(p=>p.u+p.size>-.31));
 close(field.volume(),.0105);
});

test('a sweep cuts across a tile boundary and transfers only local mass into parcels and a retained berm',()=>{
 const field=createFlumpf({tileSize:1,depth:4});
 for(let x=-.96875;x<1;x+=.0625)for(let z=-.46875;z<.5;z+=.0625)field.add('floor',x,z,.12*.0625**2);
 field.add('floor',1.25,1.25,.002);
 const far=field.patches('floor').filter(p=>p.u>=1);
 const initial=field.volume();
 field.takeDirty();
 const change=field.sweep([-.7,.02,0],[.7,.02,0],.125);
 assert.ok(change.removed>0);
 assert.ok(change.tiles.includes('-1,-1')&&change.tiles.includes('0,0'));
 assert.equal(change.tiles.some(id=>id.startsWith('1,')),false);
 assert.ok(field.height('floor',-.03125,.03125)<.03);
 assert.ok(field.height('floor',.03125,.03125)<.03);
 close(field.volume(),initial);
 assert.ok(field.parcels.length>0);
 for(let i=0;i<120&&field.parcels.length;i++)field.advance(1/30);
 assert.equal(field.parcels.length,0);
 assert.ok(field.patches('floor').some(p=>p.height>.12&&Math.abs(p.v+p.size/2)>.125));
 assert.deepEqual(field.patches('floor').filter(p=>p.u>=1),far);
 assert.ok(field.height('floor',.03125,.03125)<.03);
 close(field.volume(),initial);
 assert.equal(field.advance(1/30),0);
});

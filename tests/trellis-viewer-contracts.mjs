// kaminos-test: node — the TRELLIS page's viewer frames each model by itself.
import test from 'node:test';import assert from 'node:assert/strict';
import {Box3,BoxGeometry,Group,Mesh,Vector3} from '../lib/three.webgpu.js';
import {placeInView} from '../models/trellis2/trellis-viewer.js';

test('a model is centred at the same size whatever was shown before it',()=>{
  const content=new Group(),box=(size,x)=>{const g=new Group(),m=new Mesh(new BoxGeometry(size,size,size));m.position.x=x;g.add(m);return g;};
  for(const object of [box(32,5),box(1,0),box(.01,-3)]){
    placeInView(content,object);content.updateMatrixWorld(true);
    assert.equal(content.children.length,1);const seen=new Box3().setFromObject(content);
    assert.ok(Math.abs(seen.getSize(new Vector3()).length()-1.55)<1e-4);assert.ok(seen.getCenter(new Vector3()).length()<1e-4);
  }
});

// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.core.js';
import {registerPresentedSurface} from '../src/scene-presented-surface.mjs';
import {createSelectionFeedback} from '../src/scene-selection-feedback.mjs';
const feedback=createSelectionFeedback.maskProxies(new THREE.Scene(),{selected:new THREE.MeshBasicMaterial(),active:new THREE.MeshBasicMaterial(),camera:new THREE.PerspectiveCamera()}),root=new THREE.Group(),oldGeometry=new THREE.BoxGeometry(),mesh=new THREE.Mesh(oldGeometry);root.add(mesh);
const rows=[{id:'creature',object:root}];feedback.update(rows,['creature']);const proxy=feedback.pairs()[0].proxy;assert.equal(proxy.geometry,oldGeometry);
const replacement=new THREE.SphereGeometry();mesh.geometry=replacement;feedback.update(rows,['creature']);
assert.ok(proxy.geometry===replacement,'Selected creature outline still uses the previous cast geometry');
assert.equal(feedback.pairs()[0].proxy,proxy,'Geometry exchange must preserve the selected scene/proxy identity');
assert.equal(mesh.geometry,replacement);assert.equal(root.children.length,1);
console.log('Selection feedback follows replacement geometry without duplicate bodies or selection changes');
const posed=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());posed.material.positionNode={pose:true};posed.material.maskNode={caps:true};posed.material.opacityNode={fuel:true};posed.material.alphaTest=.5;posed.position.x=3;posed.frustumCulled=false;
const release=registerPresentedSurface(mesh,{mesh:posed,pick:async()=>null});feedback.update(rows,['creature']);
const pair=feedback.pairs()[0];assert.equal(pair.source,posed);assert.equal(pair.proxy.matrix.elements[12],3);assert.equal(pair.proxy.material.positionNode,posed.material.positionNode);assert.equal(pair.proxy.material.opacityNode,posed.material.opacityNode);assert.equal(pair.proxy.material.maskNode,posed.material.maskNode);assert.equal(pair.proxy.material.alphaTest,.5);assert.equal(pair.proxy.frustumCulled,false);
root.visible=false;feedback.update(rows,['creature']);assert.equal(pair.proxy.visible,false);root.visible=true;
release();feedback.update(rows,['creature']);assert.equal(feedback.pairs()[0].source,mesh);

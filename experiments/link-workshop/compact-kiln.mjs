import * as T from '../../lib/three.core.js';
import {constructBodies} from './bodies.mjs';
import {checkedMechanism} from './model.mjs';

// A small vocabulary of independently shapeable constituents, carried by the
// ordinary rigid-body recipe. This seed makes no claim to collision-free travel.
export function compactKiln(){
 const recipe=checkedMechanism({schema:'kaminos.links.v1',period:6,nodes:[{parent:null,point:[0,2.6],label:'Kiln housing'},{parent:0,length:.65,angles:[-Math.PI/2,-.35],label:'Mouth cover'},{parent:null,point:[-.48,1.03],label:'Cylinder foot'}],pistons:[{a:2,b:1,z:.42}]});
 const {defs}=constructBodies(recipe),byId=new Map(defs.map(d=>[d.id,d]));
 const materials={enamel:new T.MeshStandardMaterial({color:0x173d38,metalness:.5,roughness:.3}),iron:new T.MeshStandardMaterial({color:0x272a29,metalness:.7,roughness:.5}),bronze:new T.MeshStandardMaterial({color:0x987346,metalness:.75,roughness:.4}),lining:new T.MeshStandardMaterial({color:0xd4c5a8,metalness:0,roughness:.8})};
 const clear=id=>{const g=byId.get(id).object;g.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});g.clear();return g;};
 const box=(g,name,size,position,material,rotation=0)=>{const o=new T.Mesh(new T.BoxGeometry(...size),materials[material]);o.name=name;o.position.set(...position);o.rotation.z=rotation;o.castShadow=o.receiveShadow=true;g.add(o);return o;};
 const house=clear('anchor:0'),shell=new T.Group();shell.name='Housing pieces';shell.position.y=-2.6;house.add(shell);
 box(shell,'Hearth shell',[2.0,.2,2.55],[-.95,.61,-1.15],'iron');
 box(shell,'Back shell',[.18,1.85,2.55],[-1.89,1.63,-1.15],'enamel');
 box(shell,'Brow',[2.13,.23,2.72],[-.89,2.51,-1.15],'enamel');
 for(const [name,z]of [['Near',.08],['Far',-2.38]]){
  box(shell,`${name} shoulder`,[1.95,1.7,.19],[-.98,1.6,z],'enamel');
  box(shell,`${name} refractory wall`,[1.74,1.5,.08],[-.98,1.62,z+(z>0?-.15:.15)],'lining');
  box(shell,`${name} mouth lip`,[.25,1.76,.13],[.09,1.61,z],'bronze');
  box(shell,`${name} roof step`,[1.6,.13,.13],[-1.0,2.68,z],'iron');
 }
 box(shell,'Mouth upper lip',[.27,.12,2.72],[.12,2.47,-1.15],'bronze');
 box(shell,'Mouth lower lip',[.27,.12,2.72],[.12,.73,-1.15],'bronze');
 box(shell,'Refractory back',[.08,1.5,2.19],[-1.75,1.62,-1.15],'lining');
 box(shell,'Refractory hearth',[1.72,.09,2.2],[-.93,.77,-1.15],'lining');
 for(const [i,x,z]of [[1,-1.55,-2.1],[2,-1.55,-.2],[3,-.25,-2.1],[4,-.25,-.2]]){
  box(shell,`Foot ${i}`,[.23,.5,.23],[x,.25,z],'iron');box(shell,`Foot plate ${i}`,[.46,.09,.42],[x,.05,z],'iron');
 }
 const door=byId.get('link:1').object;door.name='Mouth cover';door.traverse(o=>{if(o.isMesh){o.name='Operating lever';o.material=materials.bronze;}});
 box(door,'Door shell',[1.9,.17,2.38],[.95,.16,-1.15],'enamel');
 box(door,'Door lining',[1.62,.08,2.12],[.95,.02,-1.15],'lining');
 for(const [name,z]of [['Near',-.08],['Far',-2.22]])box(door,`${name} door rail`,[1.75,.08,.08],[.95,.3,z],'bronze');
 box(door,'Door end lip',[.12,.1,2.4],[1.83,.25,-1.15],'bronze');
 const mount=clear('anchor:2');box(mount,'Cylinder mounting foot',[.43,.28,.4],[0,0,.17],'iron');
 // Fixed sleeves remain on the housing; rotating sleeve remains on the door.
 function sleeve(g,name,at,length){const shape=new T.Shape();shape.absarc(0,0,.13,0,2*Math.PI,false);const hole=new T.Path();hole.absarc(0,0,.08,0,2*Math.PI,true);shape.holes.push(hole);const geo=new T.ExtrudeGeometry(shape,{depth:length,bevelEnabled:false,curveSegments:20});geo.translate(0,0,-length/2);const o=new T.Mesh(geo,materials.bronze);o.name=name;o.position.set(...at);g.add(o);}
 sleeve(door,'Moving hinge sleeve',[0,0,-1.15],2.0);sleeve(house,'Near fixed bearing',[0,0,.06],.2);sleeve(house,'Far fixed bearing',[0,0,-2.36],.2);
 const geometry={schema:'kaminos.assembly-geometry.v1',bodies:defs.map(d=>{d.object.position.set(0,0,0);d.object.quaternion.identity();d.object.updateMatrixWorld(true);return {id:d.id,geometryKey:d.geometryKey,object:d.object.toJSON()};})};
 const geometries=new Set(),mats=new Set();for(const d of defs)d.object.traverse(o=>{if(o.geometry)geometries.add(o.geometry);if(o.material)mats.add(o.material);});for(const g of geometries)g.dispose();for(const m of mats)m.dispose();
 return {recipe,geometry};
}

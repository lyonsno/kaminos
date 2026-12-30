import {BackSide, Box3, DoubleSide, Group, LatheGeometry, CylinderGeometry, Mesh, MeshStandardMaterial, Vector2, Matrix3, Matrix4, Ray, Vector3} from '../lib/three.core.js';
import {MeshBVH} from '../lib/three-mesh-bvh.module.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

import {disposeOwnedSceneTree} from '../src/workbench-scene-host.mjs';

const kiln = '57b5a7501f9fb8bb69ffa8dc1539d190fc6c5924a0d55ac9f9ca743f82a99d1d';
const timber = '7be0be2857ce5100ffa86f329e4068ba83ebb701c8582e2f982d28e68b8f8bdd';
const trough = '0d24383aa503956b927c7e9b0e52fcf6197a1c0928a0a465989b92fc9c458773';
const elbow = '97b805c0f6d6b4d608874a4dcebc7102f9edf10c9f563bd5e4fa5a146139ad03';

// Placements from the saved Ten kilns - bare receivers fixture, using the
// registered 25k-face kiln LOD for both rendering and receiving geometry.
const placements = [
  [kiln, "Kiln 01 - 0.75 span", 0.75, -4.8, -1.55, 0, -0.15],
  [kiln, "Kiln 02 - 1.05 span", 1.05, -2.4, -1.55, 0, -0.15],
  [kiln, "Kiln 03 - 1.35 span", 1.35, 0, -1.55, 0, -0.15],
  [kiln, "Kiln 04 - 1.65 span", 1.65, 2.4, -1.55, 0, -0.15],
  [kiln, "Kiln 05 - 2.05 span", 2.05, 4.8, -1.55, 0, -0.15],
  [kiln, "Kiln 06 - 0.90 span", 0.9, -4.8, 1.55, 0, 0.2],
  [kiln, "Kiln 07 - 1.20 span", 1.2, -2.4, 1.55, 0, 0.2],
  [kiln, "Kiln 08 - 1.50 span", 1.5, 0, 1.55, 0, 0.2],
  [kiln, "Kiln 09 - 1.80 span", 1.8, 2.4, 1.55, 0, 0.2],
  [kiln, "Kiln 10 - 2.35 span", 2.35, 4.8, 1.55, 0, 0.2],
  [timber, "Weathered timber - long", 2.1, -2.5, 0, 0, 0.18],
  [timber, "Weathered timber - crossed", 1.65, -2.4, 0.1, 0.24, 1.05],
  [trough, "Steel trough", 1.4, 0.15, 0.1, 0, 1.5],
  [elbow, "Open elbow", 1.1, 2.5, 0, 0, 0.2],
];

const assetURL = sha => '/api/read?' + new URLSearchParams({root:'generated-meshes',path:sha+'.glb'});

// An indirect BVH with a scalar side reports materialIndex zero for every
// hit. Its faceIndex still identifies the original geometry triangle.
function visibleGroupHit(tree,ray,materials) {
  const first=tree.raycastFirst(ray,DoubleSide);
  if (!first) return null;
  function visible(hit) {
    const offset=3*hit.faceIndex;
    const front=ray.direction.dot(hit.face.normal)<0;
    return tree.geometry.groups.some(({start,count,materialIndex})=>{
      if (offset<start || offset+2>=start+count) return false;
      const material=materials[materialIndex];
      return material && (material.side===DoubleSide || (material.side===BackSide ? !front : front));
    });
  }
  if (visible(first)) return first;
  let nearest=null;
  for (const hit of tree.raycast(ray,DoubleSide)) {
    if ((!nearest || hit.distance<nearest.distance) && visible(hit)) nearest=hit;
  }
  return nearest;
}

export function receivingSurface(root, id, bounds, pitch, trees) {
  const meshes = [];
  const worldRay = new Ray(new Vector3(), new Vector3(0,-1,0));
  const localRay = new Ray();
  const localNormal = new Vector3(), point = new Vector3();
  root.traverse(node => {
    if (!node.isMesh) return;
    if (!trees.has(node.geometry)) trees.set(node.geometry,new MeshBVH(node.geometry,{indirect:true}));
    const inverse = new Matrix4().copy(node.matrixWorld).invert();
    meshes.push({tree:trees.get(node.geometry), inverse, frame:node.matrixWorld.clone(),
      normals:new Matrix3().getNormalMatrix(node.matrixWorld), material:node.material});
    node.castShadow = true;
    node.receiveShadow = true;
  });
  return {
    id, pitch, measuredContour:true, bareMaxY:bounds.max.y, minX:bounds.min.x, minZ:bounds.min.z,
    width:Math.ceil((bounds.max.x-bounds.min.x)/pitch),
    depth:Math.ceil((bounds.max.z-bounds.min.z)/pitch),
    sample(x,z) {
      worldRay.origin.set(x,bounds.max.y+pitch,z);
      let y = -Infinity;
      for (const {tree,inverse,frame,normals,material} of meshes) {
        localRay.copy(worldRay).applyMatrix4(inverse);
        const hit = Array.isArray(material) ? visibleGroupHit(tree,localRay,material) : tree.raycastFirst(localRay,material.side);
        if (!hit || Math.abs(localNormal.copy(hit.face.normal).applyNormalMatrix(normals).y)<=.08) continue;
        y = Math.max(y,point.copy(hit.point).applyMatrix4(frame).y);
      }
      return y;
    },
    // Use the same frozen receiver frame even after Workbench places the fixture.
    visitGeometry(visit){
      for(const {tree,frame,material} of meshes)visit(tree.geometry,frame,material);
    },
    // Keep every projected hit accepted by this mesh, including steep bevels.
    heights(x,z,oriented=false){
      worldRay.origin.set(x,bounds.max.y+pitch,z);
      const heights=new Map();
      for(const {tree,inverse,frame,material,normals} of meshes){
        localRay.copy(worldRay).applyMatrix4(inverse);
        for(const hit of tree.raycast(localRay,material.side)){
          const y=point.copy(hit.point).applyMatrix4(frame).y;
          heights.set(y,localNormal.copy(hit.face.normal).applyNormalMatrix(normals).y>0);
        }
      }
      const sorted=[...heights.keys()].sort((a,b)=>b-a);
      return oriented ? sorted.map(y=>({y,front:heights.get(y)})) : sorted;
    },
  };
}

// Prepared stockroom meshes. The same triangles receive the ash and draw the metal.
const paver='1c1f01cb2529be7a4e0100d55f5df0817ab34958eb0b1d4f2a33bcaa0487b52d';
const grate='855168abd6c6a713ac2f9e844a3594a33d54db712ab9235ea35ca3ddcf03ed15';
const yardPlacements=[
  [kiln,'Refractory kiln',2.45,0,-.62,0,0],
  [trough,'Steel half-pipe',1.75,-1.92,-.20,0,1.25],
  [elbow,'Trough return',.92,-2.04,.97,0,-.34],
  [timber,'Timber stock',1.65,2.1,-.75,0,.13],
  [timber,'Short offcut',1.13,2.35,-.28,0,.28],
  [grate,'Cast-iron drain grate',.94,-1.38,1.64,0,-.11],
  [paver,'Clinker hearthstone',1.06,-.38,.89,0,.04],
  [paver,'Clinker hearthstone II',.88,.63,.94,0,-.06],
];

// An open bowl on trunnions, blocked out from the library's pouring-crucible
// reference. Its inner floor, rolled lip and uprights all receive fallout.
function crucibleStandIn(){
  const root=new Group();
  const ceramic=new MeshStandardMaterial({color:0x9d6044,roughness:.87});
  const iron=new MeshStandardMaterial({color:0x47443f,roughness:.68,metalness:.45});
  const profile=[[0,.20],[.16,.20],[.26,.30],[.34,.61],[.355,.64],[.355,.66],
    [.313,.66],[.307,.62],[.228,.32],[.135,.245],[0,.245]].map(([r,y])=>new Vector2(r,y));
  root.add(new Mesh(new LatheGeometry(profile,48),ceramic));
  for(const x of [-.40,.40]){
    const post=new Mesh(new CylinderGeometry(.027,.039,.59,16),iron);
    post.position.set(x,.295,0);root.add(post);
    const pin=new Mesh(new CylinderGeometry(.028,.028,.14,16),iron);
    pin.rotation.z=Math.PI/2;pin.position.set(x*.88,.54,0);root.add(pin);
  }
  root.position.set(1.78,0,.92);root.name='Pouring crucible · stand-in';
  return root;
}

export async function makeKilnFixture(group, yard=false, {grateOnly=false}={}) {
  const layout=grateOnly ? yardPlacements.filter(row=>row[0]===grate) : yard ? yardPlacements : placements;
  const sourceMeshes = new Map(), trees = new Map();
  const receivers = [], emission = [];
  let grateReceiver;
  const loader = new GLTFLoader();
  try {
    for (const asset of new Set(layout.map(row=>row[0]))) {
      sourceMeshes.set(asset,(await loader.loadAsync(assetURL(asset))).scene);
    }
    for (const [asset,id,span,x,z,lift,yaw] of layout) {
      const root = new Group();
      root.name = id;
      const src = sourceMeshes.get(asset).clone(true);
      root.add(src);
      root.rotation.y = yaw;
      root.updateMatrixWorld(true);
      const initial = new Box3().setFromObject(root);
      const size = initial.getSize(new Vector3());
      root.scale.setScalar(span / Math.max(size.x,size.y,size.z));
      root.updateMatrixWorld(true);
      const scaled = new Box3().setFromObject(root);
      const center = scaled.getCenter(new Vector3());
      root.position.set(x-center.x,lift-scaled.min.y,z-center.z);
      root.updateMatrixWorld(true);
      const bounds = new Box3().setFromObject(root);
      receivers.push(receivingSurface(root,id,bounds,.035,trees));
      if(asset===grate)grateReceiver=receivers.at(-1);
      emission.push({
        minX:bounds.min.x, minZ:bounds.min.z, y:bounds.max.y+.35,
        minRoofHeight:bounds.min.y+.65*(bounds.max.y-bounds.min.y),
        width:bounds.max.x-bounds.min.x, depth:bounds.max.z-bounds.min.z,
      });
      group.add(root);
    }
    if(yard && !grateOnly){
      const root=crucibleStandIn();root.updateMatrixWorld(true);
      const bounds=new Box3().setFromObject(root);
      receivers.push(receivingSurface(root,root.name,bounds,.035,trees));
      group.add(root);
    }
  } catch (error) {
    for (const source of sourceMeshes.values()) disposeOwnedSceneTree(source,[]);
    throw error;
  }
  const kilnCount = layout.filter(([asset]) => asset === kiln).length;
  return {receivers, emission, grateReceiver, kilnCount, partCount:receivers.length-kilnCount, kilnAsset:kiln};
}

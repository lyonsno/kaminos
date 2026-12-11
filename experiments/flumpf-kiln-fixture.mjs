import {BackSide, Box3, DoubleSide, Group, Matrix3, Matrix4, Ray, Vector3} from '../lib/three.core.js';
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
    id, pitch, measuredContour:true, minX:bounds.min.x, minZ:bounds.min.z,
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
  };
}

export async function makeKilnFixture(group) {
  const sourceMeshes = new Map(), trees = new Map();
  const receivers = [], emission = [];
  const loader = new GLTFLoader();
  try {
    for (const asset of new Set(placements.map(row=>row[0]))) {
      sourceMeshes.set(asset,(await loader.loadAsync(assetURL(asset))).scene);
    }
    for (const [asset,id,span,x,z,lift,yaw] of placements) {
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
      emission.push({
        minX:bounds.min.x, minZ:bounds.min.z, y:bounds.max.y+.35,
        minRoofHeight:bounds.min.y+.65*(bounds.max.y-bounds.min.y),
        width:bounds.max.x-bounds.min.x, depth:bounds.max.z-bounds.min.z,
      });
      group.add(root);
    }
  } catch (error) {
    for (const source of sourceMeshes.values()) disposeOwnedSceneTree(source,[]);
    throw error;
  }
  const kilnCount = placements.filter(([asset]) => asset === kiln).length;
  return {receivers, emission, kilnCount, partCount:receivers.length-kilnCount, kilnAsset:kiln};
}

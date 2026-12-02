// Structural profiles live in the swinging leaf's frame. Its hinge lives in the opening's frame.
import {Euler, Matrix4, Quaternion, Vector3} from '../../lib/three.core.js';

const triplet=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);
const rotation=opening=>new Quaternion().setFromEuler(new Euler(...opening.rotation));
export function openingPoint(point,opening,toLocal=false) {
  const p=new Vector3(...point), origin=new Vector3(...opening.position), scale=new Vector3(...opening.scale);
  return (toLocal?p.sub(origin).applyQuaternion(rotation(opening).invert()).divide(scale):
    p.multiply(scale).applyQuaternion(rotation(opening)).add(origin)).toArray();
}
export function piecePoint(model,piece,point,toLocal=false) {
  const frame=pieceFrame(model,piece);
  return new Vector3(...point).applyMatrix4(toLocal?frame.invert():frame).toArray();
}
export function pieceFrame(model,piece) {
  const frame=new Matrix4().compose(new Vector3(...model.opening.position),rotation(model.opening),new Vector3(...model.opening.scale));
  return frame.multiply(new Matrix4().makeTranslation(...piece.hinge))
    .multiply(new Matrix4().makeRotationY(piece.yaw*Math.PI/180)).multiply(new Matrix4().makeRotationX(-piece.angle*Math.PI/180));
}
export function profileMatrix(model,piece,profile) {
  return pieceFrame(model,piece).multiply(new Matrix4().compose(new Vector3(...profile.center),
    new Quaternion().setFromEuler(new Euler(...profile.rotation)),new Vector3(profile.width,profile.height,profile.thickness)));
}
export function structureFeature(model,id) {
  const [owner,part]=id.split('/');
  const piece=model.pieces?.find(p=>p.id===owner);
  if(!piece)return null;
  if(part==='hinge')return {piece,profile:null};
  const profile=piece.profiles.find(p=>p.id===part);
  if(!profile)throw Error('Unknown structural profile '+id);
  return {piece,profile};
}
export function seatPoint(model,id,point,toLocal) {
  const station=structureFeature(model,id);
  if(!station?.profile)throw Error('A rod seat needs an existing structural profile.');
  const {piece,profile}=station;
  // A material point follows its relative position across the section as the author reshapes it.
  const frame=profileMatrix(model,piece,profile);
  return new Vector3(...point).applyMatrix4(toLocal?frame.invert():frame).toArray();
}
export function checkPieces(pieces) {
  if(!Array.isArray(pieces))throw Error('Missing structural pieces.');
  const ids=new Set();
  for(const piece of pieces){
    if(!/^piece-[1-9]\d*$/.test(piece?.id)||ids.has(piece.id)||!triplet(piece.hinge)||!Number.isFinite(piece.angle)||!Number.isFinite(piece.yaw)||
       !Number.isFinite(piece.fill)||piece.fill<0||piece.fill>1||!Array.isArray(piece.profiles)||piece.profiles.length<2)
      throw Error('Each hinged piece needs a unique ID, hinge, angle, fill and at least two profiles.');
    ids.add(piece.id);
    const profiles=new Set();
    for(const p of piece.profiles){
      if(!/^profile-[1-9]\d*$/.test(p?.id)||profiles.has(p.id)||!triplet(p.center)||
        !triplet(p.rotation)||![p.width,p.height,p.thickness].every(n=>Number.isFinite(n)&&n>0))
        throw Error('Each profile needs a unique ID, finite center and positive dimensions.');
      profiles.add(p.id);
    }
  }
}
const nextId=(items,prefix)=>prefix+(1+items.reduce((max,item)=>Math.max(max,Number(item.id.slice(prefix.length))),0));
export function newPiece(pieces) {
  const offset=pieces.length*.38;
  return {id:nextId(pieces,'piece-'),hinge:[offset,.09,-.73],angle:42,yaw:0,fill:.24,
    profiles:[[.06,.02,1.95,.15],[.76,.13,2.12,.38],[1.46,.025,1.92,.13]]
      .map(([z,y,width,height],i)=>({id:'profile-'+(i+1),center:[0,y,z],rotation:[0,0,0],thickness:.044,width,height}))};
}
export function insertAfter(piece,profile) {
  const stations=piece.profiles,i=stations.indexOf(profile),next=stations[i+1];
  const neighbor=next??stations[i-1],factor=next ? .5 : -.5;
  const inserted={id:nextId(stations,'profile-'),
    center:profile.center.map((n,j)=>n+(neighbor.center[j]-n)*factor),
    rotation:[...profile.rotation],thickness:profile.thickness,
    width:next?(profile.width+next.width)/2:profile.width,
    height:next?(profile.height+next.height)/2:profile.height};
  stations.splice(i+1,0,inserted);
  return inserted;
}

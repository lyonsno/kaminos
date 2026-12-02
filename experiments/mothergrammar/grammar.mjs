import {openingPoint,piecePoint,seatPoint,structureFeature,checkPieces,newPiece} from './structures.mjs';

// Distances are in scene units. Section stations are fractions of the line joining the mounts.
export const labels = {opening:'Opening','mount-a':'Lower mount','mount-b':'Upper mount',
  'section-1':'First section','section-2':'Middle section','section-3':'Last section'};
export function initialGrammar() {
  return {schema:'kaminos.section-study.v1', opening:{position:[-.35,.57,.02],rotation:[0,0,0],scale:[1,1,1]},
    mounts:[[.96,.42,.74],[1.31,2.12,-.65]],
    sections:[{id:'section-1',t:.15,radius:.20},{id:'section-2',t:.54,radius:.20},{id:'section-3',t:.82,radius:.105}],
    occupancy:.38};
}
const vector=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const fraction=v=>Number.isFinite(v)&&v>=0&&v<=1;
const legacy='kaminos.section-study.v1', collection='kaminos.section-study.v2';
const defaultSections=()=>initialGrammar().sections;
const structural='kaminos.section-study.v3';
export function addStructure(source) {
  const next=checkedGrammar(source);
  next.schema=structural;next.pistons??=[];next.pieces??=[];
  next.pieces.push(newPiece(next.pieces));
  return checkedGrammar(next);
}
export function doorExample() {
  const next=addStructure(initialGrammar());
  next.onOpening=[true,false];next.onSection=[null,'piece-1/profile-2'];
  next.mounts=[[1.23,-.16,.65],[.54,-.18,0]];
  return checkedGrammar(next);
}
export function splitFeature(id) {
  const slash=id.indexOf('/');
  return slash<0?{piston:null,part:id}:{piston:id.slice(0,slash),part:id.slice(slash+1)};
}
export function featureLabel(id) {
  const {piston,part}=splitFeature(id);
  if(piston?.startsWith('piece-'))return part==='hinge'?'Hinge':'Cross section '+part.slice(8);
  if(piston&&part==='mount-a')return 'Barrel mount';
  if(piston&&part==='mount-b')return 'Rod mount';
  return labels[part];
}
export const featureId=(piston,part)=>piston?piston+'/'+part:part;
export function pistonBody(model,piston) {
  if(!piston)return model;
  const body=model.pistons?.find(item=>item.id===piston);
  if(!body)throw Error('Unknown piston '+piston);
  return body;
}
export function spanMounts(model,body) {
  return body.mounts.map((point,i)=>mountPoint(model,body,i,point,false));
}
function mountPoint(model,body,i,point,toLocal) {
  if(body.onSection?.[i])return seatPoint(model,body.onSection[i],point,toLocal);
  return body.onOpening?.[i]?openingPoint(point,model.opening,toLocal):[...point];
}
function checkSpan(model,body) {
  const {mounts,sections,occupancy}=body;
  if(!Array.isArray(mounts)||mounts.length!==2||!mounts.every(vector))
    throw Error('A piston needs two finite mount positions.');
  if(body.onSection!==undefined&&(!model.pieces||!Array.isArray(body.onSection)||body.onSection.length!==2||
    !body.onSection.every((id,i)=>id===null||(typeof id==='string'&&!body.onOpening?.[i]&&structureFeature(model,id)?.profile))))
    throw Error('Each section attachment must refer to one moving profile.');
  const [a,b]=spanMounts(model,body);
  if(Math.hypot(...a.map((v,i)=>v-b[i]))<1e-6)throw Error('The two mount centers must be distinct.');
  if(!Array.isArray(sections)||sections.length!==3||sections.some((s,i)=>s?.id!=='section-'+(i+1)||!fraction(s.t)||!Number.isFinite(s.radius)||s.radius<=0))
    throw Error('Each of the three sections needs its own station and a positive radius.');
  if(!fraction(occupancy))throw Error('Connection strength must be between zero and one.');
}
const attachmentPair=v=>Array.isArray(v)&&v.length===2&&v.every(x=>typeof x==='boolean');
export function checkedGrammar(source) {
  const {schema,opening,mounts,sections,occupancy,pistons}=source??{};
  if(![legacy,collection,structural].includes(schema)||!vector(opening?.position)||!vector(opening.rotation)||!vector(opening.scale)||opening.scale.some(v=>v<=0))
    throw Error('Opening needs a position, orientation and positive dimensions.');
  const grammar={schema,opening,mounts,sections,occupancy};
  if(schema!==legacy&&source.onOpening!==undefined){
    if(!attachmentPair(source.onOpening))throw Error('The initial span needs two attachment choices.');
    grammar.onOpening=[...source.onOpening];
  }
  if(schema===structural){
    checkPieces(source.pieces);grammar.pieces=source.pieces;
    if(source.onSection!==undefined)grammar.onSection=source.onSection;
  }
  checkSpan(grammar,grammar);
  if(schema!==legacy){
    if(!Array.isArray(pistons))throw Error('Missing piston collection.');
    const ids=new Set();
    for(const body of pistons){
      if(!/^piston-[1-9][0-9]*$/.test(body?.id)||ids.has(body.id)||!attachmentPair(body.onOpening))
        throw Error('Each piston needs a unique identifier and two attachment choices.');
      ids.add(body.id);checkSpan(grammar,body);
    }
    grammar.pistons=pistons;
  }
  return structuredClone(grammar);
}
export function appendPiston(source,{start,end,startOnOpening=false,endOnOpening=false,startSupport=null,endSupport=null}) {
  if(!vector(start)||!vector(end))throw Error('Draw two finite mount positions.');
  const next=checkedGrammar(source),pistons=next.pistons??=[];
  const id='piston-'+(pistons.reduce((highest,p)=>Math.max(highest,Number(p.id.slice(7))),1)+1);
  const onOpening=[startOnOpening,endOnOpening];
  const body={id,onOpening,sections:defaultSections(),occupancy:initialGrammar().occupancy};
  if(startSupport||endSupport)body.onSection=[startSupport,endSupport];
  body.mounts=[start,end].map((p,i)=>mountPoint(next,body,i,p,true));
  pistons.push(body);
  if(next.schema===legacy)next.schema=collection;
  return checkedGrammar(next);
}
export function featureCenter(source,id) {
  if(id==='opening')return [...source.opening.position];
  const structuralPart=structureFeature(source,id);
  if(structuralPart)return piecePoint(source,structuralPart.piece,structuralPart.profile?.center??[0,0,0]);
  const {piston,part}=splitFeature(id),body=pistonBody(source,piston);
  const [a,b]=spanMounts(source,body);
  if(part==='mount-a')return a;
  if(part==='mount-b')return b;
  const section=body.sections.find(s=>s.id===part);
  if(!section)throw Error('Unknown feature '+id);
  return a.map((v,i)=>v+(b[i]-v)*section.t);
}
export function moveFeature(source,id,position) {
  if(!vector(position))throw Error('A feature position needs three finite coordinates.');
  const next=checkedGrammar(source),station=structureFeature(next,id);
  if(station){
    if(station.profile)station.profile.center=piecePoint(next,station.piece,position,true);
    else station.piece.hinge=openingPoint(position,next.opening,true);
    return checkedGrammar(next);
  }
  const {piston,part}=splitFeature(id),body=pistonBody(next,piston);
  if(id==='opening')next.opening.position=[...position];
  else if(part==='mount-a'||part==='mount-b'){
    const i=part==='mount-a'?0:1;
    body.mounts[i]=mountPoint(next,body,i,position,true);
  }else{
    const section=body.sections.find(s=>s.id===part);
    if(!section)throw Error('Unknown feature '+id);
    const [a,b]=spanMounts(next,body),axis=b.map((x,i)=>x-a[i]);
    const dot=axis.reduce((sum,d,i)=>sum+d*(position[i]-a[i]),0);
    section.t=Math.max(0,Math.min(1,dot/axis.reduce((sum,d)=>sum+d*d,0)));
  }
  return checkedGrammar(next);
}

export function placeMount(source,{id,position,onOpening,support=null}) {
  const {piston,part}=splitFeature(id);
  if(!['mount-a','mount-b'].includes(part)||!vector(position)||typeof onOpening!=='boolean')throw Error('Choose a mount, a placement and a support.');
  const next=checkedGrammar(source),body=pistonBody(next,piston),i=part==='mount-a'?0:1;
  body.onOpening??=[false,false];body.onOpening[i]=onOpening;
  if(support||body.onSection){body.onSection??=[null,null];body.onSection[i]=support;}
  body.mounts[i]=mountPoint(next,body,i,position,true);
  if(next.schema===legacy)next.schema=collection;
  next.pistons??=[];
  return checkedGrammar(next);
}

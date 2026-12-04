import {fineWorld, makeFineJob, obstacleLobes, solveFineJob} from './local-refinement.mjs';
import {readClayBonds} from './clay-state.mjs';
export {readClayBonds} from './clay-state.mjs';

const worldScale=100;
const phi=(1+Math.sqrt(5))/2;
const icoVertices=[
 [-1,phi,0],[1,phi,0],[-1,-phi,0],[1,-phi,0],[0,-1,phi],[0,1,phi],
 [0,-1,-phi],[0,1,-phi],[phi,0,-1],[phi,0,1],[-phi,0,-1],[-phi,0,1],
];
const icoFaces=[
 [0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],
 [10,7,6],[7,1,8],[3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],
 [2,4,11],[6,2,10],[8,6,7],[9,8,1],
];
const unit=v=>{const length=Math.hypot(...v);return v.map(x=>x/length);};
const sphereFaces=icoFaces.map(face=>face.map(id=>unit(icoVertices[id])));
const midpoint=(a,b)=>unit(a.map((x,i)=>x+b[i]));
const stoneFaces=sphereFaces.flatMap(([a,b,c])=>{
 const ab=midpoint(a,b),bc=midpoint(b,c),ca=midpoint(c,a);
 return [[a,ab,ca],[b,bc,ab],[c,ca,bc],[ab,bc,ca]];
});
const boxFaces=[
 [0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],
 [3,7,6],[3,6,2],[0,4,7],[0,7,3],[1,2,6],[1,6,5],
];
const colors=[
 [.12,.09,.067],[.20,.14,.094],[.27,.194,.122],[.33,.24,.16],
 [.39,.31,.22],[.35,.32,.27],[.195,.209,.215],[.12,.129,.14],[.085,.072,.061],
];

export function readGritBindings(state){
 const words=new Uint32Array(state.linkWords.buffer,state.linkWords.byteOffset,state.linkWords.length);
 return state.bindings.flatMap((link,grain)=>words[link*16+6]
   ?[{grain,body:words[link*16+1]}]:[]);
}

function transformPoint(matrix,[x,y,z]){
 return [0,1,2].map(i=>matrix[i]*x+matrix[i+4]*y+matrix[i+8]*z+matrix[i+12]);
}

export function prepareWorkedIntegral(state,previous=[],poses,progress){
 if(!state.worked||!Number.isSafeInteger(state.physicalSteps))throw Error('A frozen worked-earth tray is required');
 progress?.({stage:'planning',packets:state.attachments.length});
 const job=makeFineJob(state,null,previous);
 const solved=solveFineJob(job,progress&&((completed,total)=>progress({
  stage:'relaxing',completed,total,packets:job.parents.length,
 })));
 const triangles=[];
 function face([a,b,c],materialIndex,identity){triangles.push({a,b,c,materialIndex,identity});}
 function grain(center,radius,material,identity,facets){
  const p=center.map(x=>x*worldScale),r=radius*worldScale;
  const world=v=>{
   if(!poses)return v;
   return transformPoint(poses.material,v.map(x=>x/worldScale));
  };
  for(const shape of facets)face(shape.map(v=>world(v.map((x,i)=>p[i]+r*x))),material,identity);
 }
 function box(center,dimensions,identity){
  const vertices=[
    [-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],
    [-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1],
  ].map(v=>{
   const p=v.map((x,i)=>center[i]+x*dimensions[i]*.5);
   return poses?transformPoint(poses.tray,[p[0],p[1]+.025,p[2]]):p;
  });
  for(const ids of boxFaces)face(ids.map(id=>vertices[id]),8,identity);
 }
 const bindings=readGritBindings(state);
 const total=solved.length+state.mobileCount;
 function reportGeometry(completed){
  if(completed===0||completed===total||completed%128===0)
   progress?.({stage:'geometry',completed,total,triangles:triangles.length});
 }
 reportGeometry(0);
 const width=state.width*worldScale,depth=state.depth*worldScale,wall=.05;
 const height=state.trayWallHeight===undefined?.36:state.trayWallHeight*worldScale;
 box([0,-.025,0],[width,.03,depth],'tray:floor');
 for(const side of [-1,1]){
  box([0,height/2-.015,side*(depth+wall)/2],[width+wall*2,height,wall],'tray:rim-z:'+side);
  box([side*(width+wall)/2,height/2-.015,0],[wall,height,depth],'tray:rim-x:'+side);
 }
 for(const [index,group] of solved.entries()){
  for(const child of group.children){
   const tone=(Math.imul(child.id+19,2654435761)>>>0)%4;
   grain(fineWorld(state,group,child,job.parents[index].frame),child.radius,tone,'fine:'+child.id,sphereFaces);
  }
  reportGeometry(index+1);
 }
 const gravel=state.ingredients[0].count;
 const clayStart=state.mineralCount;
 const clayEnd=clayStart+(state.clayCrumbCount??0);
 for(let id=0;id<state.mobileCount;id++){
  const material=id>=clayStart&&id<clayEnd?colors.length:id<gravel?5+(id%3):id<state.mineralCount?4:2+(id%2);
  for(const [lobe,{position,radius}] of obstacleLobes(state,id).entries()){
   grain(position,radius,material,'grit:'+id+':'+lobe,id<gravel?stoneFaces:sphereFaces);
  }
  reportGeometry(solved.length+id+1);
 }
 const seamDamage=state.bands.map(({first,count})=>Array.from({length:count},(_,i)=>
   state.linkWords[(state.attachments.length+first+i)*16+14]));
 return {
  schema:'kaminos.grist-worked-integral.v1',
  config:{
   step:state.physicalSteps,regions:state.regionCount,refinedParents:solved.length,
   reconstructedFrames:job.parents.filter(p=>p.frame.reconstructed).length,
   fineGrains:solved.reduce((sum,p)=>sum+p.children.length,0),mobileGrains:state.mobileCount,
   embeddedGrains:bindings.length,bindings,openSeams:seamDamage.filter(d=>d.every(x=>x>=1)).length,
   triangles:triangles.length,
   ...(state.deepWorked?{layers:state.layers,trayWallHeight:state.trayWallHeight}:{}),
   ...(state.clay?{clayCrumbs:state.clayCrumbCount,clayBonds:readClayBonds(state).length}:{}),
  },
  triangles,
  materials:[...colors.map(color=>({color,roughness:.93,metalness:0})),
   ...(state.clay?[{color:[.16,.082,.042],roughness:.82,metalness:0}]:[])],
 };
}

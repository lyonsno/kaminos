import {peelHistory,posedCoatingPoint} from './source.mjs';
import {recipe,width,length,scoreSegment,sample} from './spray-cure.mjs';

export const responses={teacher:'Teacher',hybrid:'Compact',local:'Neural',deformation:'Neural + bend'};
export const windowAt=(load,peak)=>peelHistory(peak?2-load/peak:0,peak);

// Material-space cross sections of the same beam as the sprayed coupon.
// Both the normal displacement and the shortening matter at a returning lip.
// All eight channels vanish on a flat sheet. No light, view or path queries.
export function neighborhood(history,u,v){
  const x=(u-.5)*.85-.015,z=(v-.5)*length*.85/width;
  const pair=(a,b)=>{
    const [px,py]=posedCoatingPoint(history,a,b);
    return [(px-a)*3,py*3];
  };
  return [...pair(Math.min(.41,x+.18),z),...pair(.41,z),...pair(.41,z-.09),...pair(.41,z+.09)];
}

function checked(s){
  const range=(k,lo,hi)=>Number.isFinite(s[k])&&s[k]>=lo&&s[k]<=hi;
  if(!Object.hasOwn(responses,s.mode)||!range('load',0,1)||!range('peak',s.load,1)||
     !range('azimuth',-180,180)||!range('elevation',0,90)||!range('depth',0,recipe.stock)||
     !['orbit','score','peel','light'].includes(s.tool)||typeof s.whole!=='boolean')
    throw Error('Invalid blue Paint response, tool, strip light or peel history');
  return s;
}
export function bluePanel(sheet,inputs={}){
  const {mode='deformation',peak=.89,load=.78,azimuth=18,elevation=42,depth=48,tool='orbit',whole=false}=inputs;
  let state=checked({mode,peak,load,azimuth,elevation,depth,tool,whole}),grip=null,revision=0;
  let strokes=[];
  function score({points,depth=state.depth}){
    if(!Array.isArray(points)||!points.length)throw Error('Supply a stroke on the enamel');
    for(const p of points)sample(sheet,p);
    points.forEach((p,i)=>scoreSegment(sheet,points[Math.max(0,i-1)],p,depth));
    strokes.push({points:points.map(p=>[...p]),depth});revision++;
  }
  for(const stroke of inputs.strokes??[])score(stroke);
  function configure(patch){
    const next=checked({...state,...patch});
    if(next.load!==state.load||next.peak!==state.peak)revision++;
    state=next;
  }
  return {sheet,score,configure,get state(){return state;},get revision(){return revision;},get grip(){return grip;},
    grab(point){sample(sheet,point);grip=[...point];},
    pull(value){
      if(!grip)throw Error('Catch the blue lip first');
      configure({load:value,peak:Math.max(value,state.peak)});
    },
    release(){grip=null;},
    cuts(next){sheet.cut.fill(0);strokes=[];revision++;for(const s of next)score(s);},
    history:()=>windowAt(state.load,state.peak),
    snapshot:()=>({...state,strokes:structuredClone(strokes)})};
}

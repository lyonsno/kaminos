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
export function checkedGrammar(source) {
  const {schema, opening, mounts, sections, occupancy}=source??{};
  if(schema!=='kaminos.section-study.v1'||!vector(opening?.position)||!vector(opening.rotation)||!vector(opening.scale)||opening.scale.some(v=>v<=0))
    throw Error('Opening needs a position, orientation and positive dimensions.');
  if(!Array.isArray(mounts)||mounts.length!==2||!mounts.every(vector)||Math.hypot(...mounts[0].map((v,i)=>v-mounts[1][i]))<1e-6)
    throw Error('The two mount centers must be distinct.');
  if(!Array.isArray(sections)||sections.length!==3||sections.some((s,i)=>s?.id!=='section-'+(i+1)||!fraction(s.t)||!Number.isFinite(s.radius)||s.radius<=0))
    throw Error('Each of the three sections needs its own station and a positive radius.');
  if(!fraction(occupancy))throw Error('Connection strength must be between zero and one.');
  return structuredClone({schema,opening,mounts,sections,occupancy});
}
export function featureCenter(source,id) {
  if(id==='opening')return [...source.opening.position];
  if(id==='mount-a'||id==='mount-b')return [...source.mounts[id==='mount-a'?0:1]];
  const section=source.sections.find(s=>s.id===id);
  if(!section)throw Error('Unknown feature '+id);
  const [a,b]=source.mounts;
  return a.map((v,i)=>v+(b[i]-v)*section.t);
}
export function moveFeature(source,id,position) {
  if(!vector(position))throw Error('A feature position needs three finite coordinates.');
  const next=checkedGrammar(source);
  if(id==='opening')next.opening.position=[...position];
  else if(id==='mount-a'||id==='mount-b')next.mounts[id==='mount-a'?0:1]=[...position];
  else {
    const section=next.sections.find(s=>s.id===id);
    if(!section)throw Error('Unknown feature '+id);
    const [a,b]=next.mounts, axis=b.map((x,i)=>x-a[i]);
    const dot=axis.reduce((sum,d,i)=>sum+d*(position[i]-a[i]),0);
    section.t=Math.max(0,Math.min(1,dot/axis.reduce((sum,d)=>sum+d*d,0)));
  }
  return checkedGrammar(next);
}

// Extract a stone surface from recorded front sections. x/z are periodic,
// y indexes front development. Inset and bevel expose the shared walls.
const wrap=(x,period)=>x-period*Math.floor(x/period+.5);
const samePair=(a,b)=>(a[2]===b[2]&&a[3]===b[3])||(a[2]===b[3]&&a[3]===b[2]);
export function frontExchanges(history){
 const events=[];
 for(let i=1;i<history.length;i++){
  const prev=history[i-1],curr=history[i];
  curr.edges.forEach((e,j)=>{if(!samePair(e,prev.edges[j]))events.push({step:i,wall:j,closed:prev.edges[j].slice(2),opened:e.slice(2)});});
 }
 return events;
}

export function frontSurface(seed,history,{section=64,terraced=true,identities=false,undercut=false,highlight=null,events=frontExchanges(history)}={}){
 const {period,cells}=seed,last=history.length-1,positions=[],colors=[],columns=[],shoreWalls=[];
 if(!Number.isInteger(section)||section<0||section>last)throw Error('Section outside development history');
 const color=id=>{
  if(highlight?.closed.includes(id))return [.45,.26,.16];
  if(highlight?.opened.includes(id))return [.13,.34,.32];
  const h=id*.61803399%1;
  if(identities)return [0,1,2].map(k=>.29+.16*Math.cos(2*Math.PI*(h+k/3)));
  const shade=.19+.065*Math.sin(id*39.9);
  return [shade*.83,shade*.92,shade];
 };
 const eventSteps=new Map();
 for(const event of events){
  if(!eventSteps.has(event.step))eventSteps.set(event.step,[]);
  eventSteps.get(event.step).push(event.wall);
 }
 const rims=[],opposite=new Map(),belts=[],collars=[];
 // In the detailed study the cap has a short straight collar. Stop before
 // the first change of connectivity so the original roots and joints survive.
 const spacing=period/Math.sqrt(cells.length);
 const top=cells.map(([x,z])=>Math.min(last,section+(terraced?Math.round(50*(1+(.75*Math.sin(2*Math.PI*x/period)+.25*Math.cos(2*Math.PI*z/period)))):0)));
 // Use the material's seed chart to select its tile image throughout the bake.
 const levelY=i=>.10+(last-i)*.006;
 function makeRing(s,id,overrides){
  const points=new Map(),sides=new Map(),origin=cells[id];
  for(const [j,e] of s.edges.entries()){
   if(e[2]!==id&&e[3]!==id)continue;
   const a=e[2]===id?e[0]:e[1],b=e[2]===id?e[1]:e[0];
   sides.set(j,[a,b]);
   for(const v of [a,b])if(!points.has(v)){
    const xy=overrides?.get(v)??s.vertices[v];
    points.set(v,[origin[0]+wrap(xy[0]-origin[0],period),origin[1]+wrap(xy[1]-origin[1],period)]);
   }
  }
  const c=[0,0];for(const p of points.values()){c[0]+=p[0]/points.size;c[1]+=p[1]/points.size;}
  return {points,sides,c,edges:s.edges};
 }
 function vertex(r,id,y,shrink){
  const p=r.points.get(id);return [p[0]+(r.c[0]-p[0])*shrink,y,p[1]+(r.c[1]-p[1])*shrink];
 }
 for(let id=0;id<cells.length;id++){
  const tint=color(id);
  const tri=(a,b,c,brightness=1,ink=tint)=>{positions.push(...a,...b,...c);for(let k=0;k<3;k++)colors.push(...ink.map(x=>x*brightness));};
  function trace(r,j){
   if(highlight?.wall!==j)return tint;
   const e=r.edges[j];return highlight.closed.includes(e[2])&&highlight.closed.includes(e[3])?[.75,.23,.055]:[.055,.49,.43];
  }
  function strip(a,ay,ak,b,by,bk){
   for(const [j,[v,w]] of a.sides){
    const pair=b.sides.get(j);if(!pair)continue;
    const p=vertex(a,v,ay,ak),q=vertex(a,w,ay,ak);
    const r=vertex(b,pair[0],by,bk),s=vertex(b,pair[1],by,bk);
    const ink=trace(a,j);tri(p,q,s,1,ink);tri(p,s,r,1,ink);
   }
  }
  const start=top[id],y=levelY(start),cap=makeRing(history[start],id);
  const firstTriangle=positions.length/9,firstWall=shoreWalls.length/4;
  const exchange=events.find(e=>e.step>start);
  const depth=Math.min(.32*spacing,.8*y,exchange ? .025+(exchange.step-start-.5)*.006 : Infinity);
  const outgoing=new Map(),incoming=new Map();
  for(const [wall,[a,b]] of cap.sides){
   const p=cap.points.get(a),q=cap.points.get(b),dx=q[0]-p[0],dz=q[1]-p[1],length=Math.hypot(dx,dz);
   if(!length)continue;
   const edge=cap.edges[wall],neighbor=edge[2]===id?edge[3]:edge[2];
   // Store the real top edge of each stone in its own periodic image.
   // A contact can disappear between the two cap depths at an exchange.
   const j=rims.length;
   rims.push({a:vertex(cap,a,y,.105),b:vertex(cap,b,y,.105),wall,id,neighbor});
   opposite.set(wall+'/'+id,j);
   if(undercut){
    // All rim stations, including the two sides of a corner, use one chart.
    outgoing.set(a,j);incoming.set(b,j);
    belts.push({id,a,b,center:[cap.c[0],y,cap.c[1]],outer:vertex(cap,a,y,.032),depth,tint:trace(cap,wall)});
   }
   shoreWalls.push(dz/length,-dx/length,y-levelY(top[neighbor]),length);
  }
  if(undercut)for(let j=firstWall;j<belts.length;j++){
   const r=belts[j];
   r.prev=incoming.get(r.a);r.next=outgoing.get(r.b);
   if(r.prev===undefined||r.next===undefined)throw Error('Open rim at cap junction');
  }
  const center=[cap.c[0],y,cap.c[1]];
  for(const [v,w] of cap.sides.values())tri(center,vertex(cap,w,y,.105),vertex(cap,v,y,.105),1.13);
  const bevel=.025,shoulder=undercut?.078125*depth:bevel;
  strip(cap,y,.105,cap,y-shoulder,.032);
  if(undercut){
   strip(cap,y-shoulder,.032,cap,y-depth,.032);
   collars.push(positions.length/9-firstTriangle);
  }
  let previous=cap,prevY=y-(undercut?depth:bevel);
  function descend(r,h){strip(previous,prevY,.032,r,h,.032);previous=r;prevY=h;}
  for(let i=start+1;i<=last;i++){
   const changed=eventSteps.get(i);
   if(undercut&&!changed&&levelY(i)-bevel>=y-depth)continue;
   if(changed){
    // Both pairs meet at the same four-way junction before the new wall grows.
    const mids=new Map();
    for(const j of changed){
     const [a,b]=history[i-1].edges[j],v=history[i-1].vertices[a],w=history[i-1].vertices[b];
     const mid=v.map((x,k)=>x+.5*wrap(w[k]-x,period));mids.set(a,mid);mids.set(b,mid);
    }
    const h=levelY(i-.5)-bevel;
    descend(makeRing(history[i-1],id,mids),h);
    // Keep the whole cross section continuous at the exchange. Other
    // junctions move too, even when the exchanged edge is on another stone.
    if(undercut)for(const v of previous.points.keys())if(!mids.has(v))mids.set(v,history[i-1].vertices[v]);
    const next=makeRing(history[i],id,mids);
    // Use the same inset center on both sides of the zero-length edge.
    next.c=previous.c;previous=next;
   }
   if(changed||i%8===0||i===last)descend(makeRing(history[i],id),levelY(i)-bevel);
  }
  descend(previous,0);
  for(const [v,w] of previous.sides.values())tri([previous.c[0],0,previous.c[1]],vertex(previous,v,0,.032),vertex(previous,w,0,.032));
  columns.push(firstTriangle,positions.length/9-firstTriangle,firstWall,shoreWalls.length/4-firstWall);
 }
 const shoreRims=new Float32Array(rims.length*16);
 for(const [j,r] of rims.entries()){
  const n=rims[opposite.get(r.wall+'/'+r.neighbor)];
  const paired=n?.neighbor===r.id;
  shoreRims.set([...r.a,paired?r.neighbor:-1,...r.b,r.wall],16*j);
  // Directed twins traverse the joint in opposite order. No wrap across
  // world space is needed when evaluating each column's own cut plane.
  if(undercut)belts[j].twin=paired?opposite.get(r.wall+'/'+r.neighbor):-1;
  if(paired)shoreRims.set([...n.b,0,...n.a,0],16*j+8);
 }
 return {...(undercut?{belts,collars}:{}),columns:new Uint32Array(columns),shoreRims,shoreWalls:new Float32Array(shoreWalls),positions:new Float32Array(positions),colors:new Float32Array(colors),exposure:top};
}

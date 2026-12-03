// A watershed has physical outlets. Tile layout and rendering do not enter this calculation.
// Water depths are metres over equal-area control volumes. The terrain graph is rebuilt
// when the soil or a solid changes; the water volume is carried onto the new graph.
export function surfaceRouting({n,dx,dz,heights,outlets}){
 const count=n*n,area=dx*dz,outside=count;
 if(!outlets?.length||outlets.some(i=>!Number.isInteger(i)||i<0||i>=count))throw Error('A region needs a physical outlet');
 const open=new Set(outlets),edges=[],down=new Int32Array(count).fill(-1),grade=new Float64Array(count);
 for(let i=0;i<count;i++){
  const x=i%n,z=Math.floor(i/n);
  for(let v=-1;v<=1;v++)for(let u=-1;u<=1;u++){
   if(x+u<0||x+u>=n||z+v<0||z+v>=n||(!u&&!v))continue;
   const j=i+v*n+u,slope=(heights[i]-heights[j])/Math.hypot(dx*u,dz*v);
   if(j>i)edges.push([i,j,Math.max(heights[i],heights[j])]);
   if(!open.has(i)&&(slope>grade[i]||(slope===0&&grade[i]===0&&j<i&&(down[i]<0||j<down[i])))){
    grade[i]=slope;down[i]=j;
   }
  }
 }
 for(const i of open)edges.push([i,outside,heights[i]]);
 edges.sort((a,b)=>a[2]-b[2]);
 const order=Array.from(heights.keys()).sort((a,b)=>heights[b]-heights[a]||b-a);
 // Joining components in saddle-height order gives each closed depression its
 // next spill elevation, even when there are smaller nested hollows inside it.
 const nodes=Array.from({length:count+1},(_,i)=>({height:i===outside?-Infinity:heights[i],cells:i===outside?0:1,open:i===outside}));
 const parents=Int32Array.from({length:count+1},(_,i)=>i),tops=Int32Array.from(parents);
 function root(k){while(parents[k]!==k){parents[k]=parents[parents[k]];k=parents[k];}return k;}
 for(const [from,to,height] of edges){
  const a=root(from),b=root(to);if(a===b)continue;
  const left=tops[a],right=tops[b],l=nodes[left],r=nodes[right];
  for(const child of [l,r])child.layer=child.open?0:(height-child.height)*child.cells*area;
  nodes.push({left,right,from,to,height,cells:l.cells+r.cells,open:l.open||r.open});
  parents[b]=a;tops[a]=nodes.length-1;
 }
 const treeRoot=nodes.length-1;
 // Contiguous leaf indices determine which side receives a spill at the actual saddle.
 const stack=[treeRoot];let cursor=0;
 while(stack.length){const k=stack.pop(),node=nodes[k];node.start=cursor;
  if(node.left===undefined)cursor++;else stack.push(node.right,node.left);
 }
 for(const node of nodes){
  node.end=node.left===undefined?node.start+1:nodes[node.right].end;
  node.capacity=(node.layer||0)+(node.left===undefined?0:nodes[node.left].capacity+nodes[node.right].capacity);
 }
 function route(depth,uptake,standing){
  const load=Float64Array.from(depth),through=new Float64Array(count),pond=new Float64Array(count);
  const excess=new Float64Array(nodes.length),stored=new Float64Array(nodes.length),layer=new Float64Array(nodes.length);
  const old=standing&&Float64Array.from(standing);
  let exported=0;
  for(const i of order){
   const passing=load[i]-(uptake?.(i,load[i])??0);
   through[i]=passing;
   const held=old?.[i]??0;
   if(open.has(i))exported+=(passing+held)*area;
   else if(down[i]>=0){load[down[i]]+=passing;if(old)old[down[i]]+=held;}
   else excess[i]=(passing+held)*area;
  }
  function add(k,water,entry){
   const node=nodes[k],take=Math.min(water,Math.max(0,node.capacity-stored[k]));
   if(!take)return water;
   let rest=take;
   if(node.left!==undefined){
    const {left,right,from,to}=node,l=nodes[left],enterLeft=nodes[entry].start>=l.start&&nodes[entry].start<l.end;
    rest=add(enterLeft?left:right,rest,entry);
    if(rest)rest=add(enterLeft?right:left,rest,enterLeft?to:from);
   }
   layer[k]+=rest;stored[k]+=take;return water-take;
  }
  for(let k=0;k<nodes.length;k++){
   const node=nodes[k];let spill=excess[k];
   if(node.left!==undefined){
    const {left,right}=node;
    if(node.open){exported+=excess[left]+excess[right];continue;}
    spill=add(right,excess[left],node.to)+add(left,excess[right],node.from);
    stored[k]=stored[left]+stored[right];
   }
   const take=Math.min(spill,node.layer||0);layer[k]+=take;stored[k]+=take;excess[k]=spill-take;
  }
  // A common layer adds the same physical water height to both children.
  for(let k=treeRoot;k>=0;k--){
   const node=nodes[k];if(!node.cells)continue;
   const h=layer[k]/(area*node.cells);
   if(node.left===undefined)pond[k]=h;
   else for(const child of [node.left,node.right])layer[child]+=h*nodes[child].cells*area;
  }
  return {pond,through,exported};
 }
 return {route,down,grade,order};
}

export function rainHour(ground,water,routing,rainMm,hours=1){
 const {area,capacity,intake,deepRate}=ground,source=new Float64Array(water.soil.length);
 const standing=new Float64Array(source.length),availableIntake=new Float64Array(source.length);
 let evaporation=0,deep=0;
 for(let i=0;i<source.length;i++){
  const potential=.00022*hours;
  const surfaceLoss=Math.min(water.pond[i],potential);
  const soilLoss=Math.min(water.soil[i],(potential-surfaceLoss)*Math.min(1,water.soil[i]/Math.max(.001,.5*capacity[i])));
  water.soil[i]-=soilLoss;
  const drain=Math.min(water.soil[i],deepRate[i]*hours*(water.soil[i]/Math.max(.001,capacity[i]))**2);
  water.soil[i]-=drain;deep+=drain*area;evaporation+=(surfaceLoss+soilLoss)*area;
  const held=water.pond[i]-surfaceLoss;
  const fromPond=Math.min(held,intake[i]*hours,Math.max(0,capacity[i]-water.soil[i]));
  water.soil[i]+=fromPond;standing[i]=held-fromPond;availableIntake[i]=intake[i]*hours-fromPond;
  source[i]=rainMm*.001;
 }
 const result=routing.route(source,(i,available)=>{
  const v=Math.min(available,availableIntake[i],Math.max(0,capacity[i]-water.soil[i]));
  water.soil[i]+=v;return v;
 },standing);
 water.pond=result.pond;
 water.budget.rain+=rainMm*.001*area*source.length;water.budget.exported+=result.exported;
 water.budget.evaporation+=evaporation;water.budget.deep+=deep;
 return result.through;
}

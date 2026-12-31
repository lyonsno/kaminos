// Quasistatic moment-loaded cleavage of a chipped coating edge. Each longitudinal
// strip is an inextensible beam. Moment balance gives curvature M/B. Extending
// the detached length releases M²/(2B) per unit area. Bonds fail irreversibly
// against a material-coordinate toughness field (nondimensional assumed values).
const rows=60, paintColumns=80, oxideColumns=40;
const minX=-.86, maxX=.94, halfDepth=.64;
const rigidity=.07, peakMoment=.285;
const zAt=i=>halfDepth*(2*i/rows-1);
const loadShape=z=>Math.exp(-((z-.025)**2)/.41**2);
const clamp=x=>Math.max(0,Math.min(1,x));
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=t=>t*t*(3-2*t);

function hash(i,j) {
  let h=Math.imul(i,374761393)+Math.imul(j,668265263);
  h=Math.imul(h^(h>>>13),1274126177);
  return ((h^(h>>>16))>>>0)/4294967296;
}
function noise(x,z) {
  const i=Math.floor(x),j=Math.floor(z),a=smooth(x-i),b=smooth(z-j);
  return mix(mix(hash(i,j),hash(i+1,j),a),mix(hash(i,j+1),hash(i+1,j+1),a),b);
}
const edgeX=z=>.305+.125*Math.exp(-((z-.025)**2)/.36**2)+.082*(noise(6.3,8*z)-.5)+.037*(noise(8.3,32*z)-.5);
const starterLength=z=>.019+.022*noise(3,z*9);
const edgeToughness=z=>.021+.012*noise(10,6*z);
const toughnessGradient=z=>.99+.16*noise(8,3*z);

// Material-coordinate arrest length for a strip whose toughness rises inland.
export function arrestLength(moment, rigidity, starter, toughness, gradient) {
  return starter + Math.max(0, (moment * moment / (2 * rigidity) - toughness) / gradient);
}

function applyMoment(state,moment) {
  for(let j=0;j<=rows;j++){
    const z=zAt(j),localMoment=moment*loadShape(z);
    // Gc(a) increases inland. At arrest G equals Gc, unless earlier loading
    // already broke bonds further inland. A pre-existing chipped edge seeds it.
    const candidate=arrestLength(localMoment,rigidity,starterLength(z),edgeToughness(z),toughnessGradient(z));
    state.fronts[j]=Math.max(state.fronts[j],candidate);
    state.curvatures[j]=localMoment/rigidity;
  }
  state.moment=moment;
}
export function peelHistory(cycle,peakLoad=1){
  if(!Number.isFinite(peakLoad)||peakLoad<0||peakLoad>1)throw Error('Peak load must be in [0, 1]');
  if(!Number.isFinite(cycle)||cycle<0||cycle>2)throw Error('Load cycle must be in [0, 2]');
  const state={fronts:new Float64Array(rows+1),curvatures:new Float64Array(rows+1),moment:0};
  applyMoment(state,peakLoad*peakMoment*Math.min(1,cycle));
  if(cycle>1)applyMoment(state,peakLoad*peakMoment*(2-cycle));
  return state;
}

function oxideGrain(x,z) {
  const drift=noise(x*6.5+1,z*6.5)*.027;
  const flakes=noise((x+drift)*18,(z-drift)*25);
  const grit=noise(x*65+1,z*66-3);
  const nodule=Math.exp(-((x-.303)**2/.039**2+(z-.020)**2/.036**2));
  // An oxide seam runs from exposed ground under the free edge. Its branching
  // relief and ochre pigment share material coordinates throughout reloading.
  const center=.015+.036*Math.sin(14*(x-.30))+.022*Math.sin(34*(x-.30));
  const seam=Math.exp(-(((z-center)/.023)**2))*smooth(clamp((x-.20)/.09))*smooth(clamp((.87-x)/.15));
  const fork=Math.exp(-(((z-center-.65*(x-.48))/.016)**2))*smooth(clamp((x-.47)/.06))*smooth(clamp((.73-x)/.1));
  const vein=Math.max(seam,fork)*(.60+.40*grit);
  return {height:.009*(flakes-.5)+.004*(grit-.5)+.011*nodule+.008*vein,
    hue:clamp(.58*flakes+.30*grit+.14*noise(5*x,5*z)-.14+.25*nodule+.64*vein)};
}
const filmThickness=(x,z)=>.017+.004*noise(15*x+1,14*z)+.003*noise(38*x,33*z);
const primerFraction=.43;
// Slight clearance separates the two mating triangulations at contact. The
// underlying oxide relief is present in the film rest shape even under paint.
const clearance=.00055;
const palette=[],bands=16;
function finish(lo,hi,rough,roughRange,grainFrequency,grainContrast) {
  const first=palette.length;
  for(let i=0;i<bands;i++){
    const f=i/(bands-1);
    palette.push({color:lo.map((v,j)=>mix(v,hi[j],f)),roughness:rough+roughRange*f,metalness:0,grain:{frequency:grainFrequency,contrast:grainContrast}});
  }
  return v=>first+Math.min(bands-1,Math.floor(clamp(v)*bands));
}
const enamel=finish([.036,.093,.094],[.16,.32,.28],.34,.24,170,.22);
const under=finish([.064,.045,.024],[.35,.247,.12],.68,.20,135,.65);
const primer=finish([.26,.112,.047],[.56,.32,.16],.73,.14,205,.60);
const oxide=finish([.019,.010,.009],[.65,.275,.062],.79,.18,125,.90);
const chalk=(x,z)=>clamp(.58*noise(x*6,z*5)+.32*noise(x*29,z*19)+.10*noise(x*63,z*47));

// Position on the existing peeled beam at a rest address. Interpolate the
// strip solution for consumers that resolve a finer surface than the sheet.
export function posedCoatingPoint(state,x,z,h=0,row=(z/halfDepth+1)*rows/2){
  const t=Math.max(0,Math.min(rows,row)),j=Math.floor(t),n=Math.min(rows,j+1);
  const root=edgeX(z)-mix(state.fronts[j],state.fronts[n],t-j);
  const s=x-root,k=mix(state.curvatures[j],state.curvatures[n],t-j);
  if(s<=0||k===0)return [x,h,z];
  const a=k*s;
  return [root+Math.sin(a)/k-h*Math.sin(a),2*Math.sin(a/2)**2/k+h*Math.cos(a),z];
}

export function createCoatingPeel({cycle=1,peakLoad=1}={}) {
  const state=peelHistory(cycle,peakLoad),triangles=[];
  const skin=[],bed=[];
  for(let j=0;j<=rows;j++){
    const z=zAt(j),edge=edgeX(z);
    skin[j]=[];bed[j]=[];
    for(let i=0;i<=paintColumns+oxideColumns;i++){
      const x=i<=paintColumns?mix(minX,edge,i/paintColumns):mix(edge,maxX,(i-paintColumns)/oxideColumns);
      const h=oxideGrain(x,z).height;
      bed[j][i]={rest:[x,h,z],p:[x,h,z]};
      if(i<=paintColumns){
        const thickness=filmThickness(x,z);
        skin[j][i]=[0,primerFraction,1].map(f=>{
          const y=h+clearance+thickness*f;
          return {rest:[x,y,z],p:posedCoatingPoint(state,x,z,y,j)};
        });
      }
    }
  }
  // Carry finite thickness along the deformed sheet normal. Averaged centered
  // tangents include the lateral slope of the moving crack front and oxide.
  const diff=(a,b)=>a.map((v,i)=>v-b[i]);
  const unitCross=(a,b)=>{
    const n=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
    const length=Math.hypot(...n);
    return n.map(v=>v/length);
  };
  const neighbors=(j,i,last)=>[[Math.min(rows,j+1),i],[Math.max(0,j-1),i],[j,Math.min(last,i+1)],[j,Math.max(0,i-1)]];
  const normal=points=>unitCross(diff(points[0],points[1]),diff(points[2],points[3]));
  for(let j=0;j<=rows;j++)for(let i=0;i<=paintColumns;i++){
    const incident=neighbors(j,i,paintColumns).map(([r,c])=>skin[r][c][0]);
    const n=normal(incident.map(v=>v.p)),restNormal=normal(incident.map(v=>v.rest));
    const [back,middle,front]=skin[j][i];
    for(const v of [middle,front]){
      const h=v.rest[1]-back.rest[1];
      v.p=back.p.map((p,axis)=>p+h*n[axis]);
      v.rest=back.rest.map((p,axis)=>p+h*restNormal[axis]);
    }
  }
  for(let j=0;j<=rows;j++)for(let i=0;i<=paintColumns+oxideColumns;i++){
    const v=bed[j][i],adjacent=neighbors(j,i,paintColumns+oxideColumns);
    v.normal=normal(adjacent.map(([r,c])=>bed[r][c].p));
    if(i<=paintColumns){
      for(const layer of [0,2]){
        const points=neighbors(j,i,paintColumns).map(([r,c])=>skin[r][c][layer].p);
        skin[j][i][layer].normal=normal(points).map(value=>layer===0?-value:value);
      }
    }
  }
  function opticalColor(surface,x,z){
    const h=oxideGrain(x,z).hue;
    const p=chalk(x,z);
    if(surface==='oxide')return palette[oxide(h)].color;
    if(surface==='underside')return palette[under(.58*h+.42*p)].color;
    if(surface==='primer')return palette[primer(h)].color;
    return palette[enamel(p)].color;
  }
  function quad(vertices,surface,materialIndex,cell) {
    const edgeNormal=unitCross(diff(vertices[1].p,vertices[0].p),diff(vertices[2].p,vertices[0].p));
    const faceEdge=surface==='primer'||surface==='enamel-edge';
    const finish=vertices.map(v=>{
      const [x,,z]=v.rest;
      return {uv:[x,z],normal:faceEdge?edgeNormal:v.normal,color:opticalColor(surface,x,z)};
    });
    for(const [half,indices] of [[0,[0,1,2]],[1,[0,2,3]]]){
      const [v0,v1,v2]=indices.map(i=>vertices[i]);
      triangles.push({a:v0.p,b:v1.p,c:v2.p,rest:[v0.rest,v1.rest,v2.rest],
        finish:indices.map(i=>finish[i]),surface,identity:surface+'/'+cell+'/'+half,materialIndex});
    }
  }
  for(let j=0;j<rows;j++)for(let i=0;i<paintColumns+oxideColumns;i++){
    const corners=[[j,i],[j+1,i],[j+1,i+1],[j,i+1]];
    const ground=corners.map(([r,c])=>bed[r][c]);
    const x=(ground[0].rest[0]+ground[2].rest[0])*.5,z=(zAt(j)+zAt(j+1))*.5,cell=i+'/'+j;
    const grain=oxideGrain(x,z);
    quad(ground,'oxide',oxide(grain.hue),cell);
    if(i>=paintColumns)continue;
    const stack=corners.map(([r,c])=>skin[r][c]);
    const top=stack.map(v=>v[2]),back=stack.map(v=>v[0]);
    quad(top,'paint',enamel(chalk(x,z)),cell);
    quad([back[0],back[3],back[2],back[1]],'underside',under(.58*grain.hue+.42*chalk(x,z)),cell);
    const boundaries=[i===0,j===rows-1,i===paintColumns-1,j===0];
    for(let e=0;e<4;e++)if(boundaries[e]){
      const a=stack[e],b=stack[(e+1)%4],edge=cell+'/'+e;
      quad([a[0],b[0],b[1],a[1]],'primer',primer(grain.hue),edge);
      quad([a[1],b[1],b[2],a[2]],'enamel-edge',enamel(chalk(x,z)),edge);
    }
  }
  // Contiguous optical groups keep the native editing mesh inexpensive. The
  // material addresses survive this order and the tracer's independent BVH sort.
  triangles.sort((a,b)=>a.materialIndex-b.materialIndex);
  return {schema:'kaminos.tracked-coating-peel.v1',config:peakLoad===1?{cycle}:{cycle,peakLoad},triangles,materials:palette,
    mechanics:{moment:state.moment,fronts:Array.from(state.fronts),curvatures:Array.from(state.curvatures)}};
}

export const coatingFinish = {palette, enamel, under, primer, oxide};
export {chalk, oxideGrain};

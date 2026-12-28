// Fixed-step planar mass/spring model. All dimensions are in model units.
// The two positive (CCW) circuits share the partition in opposite directions.
export const hz = 240;
const dt = 1/hz, mass = .18, gravity = 9.8;
const rest = [
  [-3,1.51],[-2.28,2.02],[-1.16,2.21],[0,2.18],[1.15,2.73],[2.3,2.18],[3,1.56],
  [-3,.91],[-2.2,.65],[-1.12,.52],[0,.56],[1.15,.54],[2.26,.65],[3,.94],
  [.71,1.67],[.71,1.07],[-2.61,0],[-1.76,0],[1.79,0],[2.64,0],[3.35,1.24],[-3.38,1.24],
];
export const lung = [10,11,12,13,20,6,5,4,3,14,15];
export const abdomen = [7,8,9,10,15,14,3,2,1,0,21];
export const pads = [[16,17],[18,19]];
const separation = (a,b) => Math.hypot(rest[a][0]-rest[b][0],rest[a][1]-rest[b][1]);
const spring = (a,b,k) => ({a,b,k,length:separation(a,b)});
export const frame = [
  ...[0,1,2,5,7,8,9,10,11,12].map(i=>spring(i,i+1,270)),
  ...[[0,21],[21,7],[7,0],[13,20],[20,6],[6,13],[21,8],[20,12],[0,8],[6,12]].map(([a,b])=>spring(a,b,280)),
  // Two stiff ribs spanning a braced chord. The apex may pass through it.
  spring(3,4,900),spring(4,5,900),spring(3,5,1300),spring(4,11,15),
  ...[[1,8],[2,9],[5,12]].map(([a,b])=>spring(a,b,160)),
  ...[[0,2],[1,3],[7,9],[8,10],[10,12],[11,13],[1,9],[2,8],[2,10],[3,9],[3,11],[5,11],[5,13]].map(([a,b])=>spring(a,b,55)),
  ...[[3,14],[14,15],[15,10]].map(([a,b])=>spring(a,b,145)),
  spring(3,10,680),spring(14,11,45),spring(15,5,25),spring(14,5,28),spring(15,11,42),
  ...[[16,17],[18,19],[16,7],[16,8],[17,8],[17,9],[18,11],[18,12],[19,12],[19,13]].map(([a,b])=>spring(a,b,410)),
];
const cable = (name,a,b,k,cut) => ({...spring(a,b,k),name,cut});
export const tendons = [
  cable('breath',3,14,420,.53),cable('breath',14,15,420,.53),cable('breath',15,10,420,.53),
  cable('back',0,6,95,.32),cable('gut',8,12,125,.35),
  cable('pinch',4,11,155,.66),cable('liftA',3,11,210,.41),cable('liftB',5,11,210,.41),
  cable('tail',1,10,110,.37),cable('hip',2,8,115,.38),
  cable('chest',3,12,110,.4),cable('neck',5,10,110,.4),
];
const names = [...new Set(tendons.map(t=>t.name)), 'rear','front'];

export function area(points,loop) {
  let sum = 0, a = points[loop.at(-1)];
  for (const i of loop) {
    const b = points[i];
    sum += a.x*b.y-a.y*b.x;
    a = b;
  }
  return sum*.5;
}

export function pressureForces(points,loop,pressure) {
  let prev = points[loop.at(-1)];
  for (let j=0; j<loop.length; j++) {
    const p = points[loop[j]], next = points[loop[(j+1)%loop.length]];
    p.fx += pressure*.5*(next.y-prev.y);
    p.fy += pressure*.5*(prev.x-next.x);
    prev=p;
  }
}

function center(points) {
  return points.reduce((s,p)=>s+p.x,0)/points.length;
}

export function createHector() {
  const points=rest.map(([x,y])=>({x,y,vx:0,vy:0,fx:0,fy:0,load:0}));
  const target=Object.fromEntries(names.map(name=>[name,0]));
  const h={points,target,activation:{...target},gas:area(points,lung),capacity:area(points,lung),preferred:area(points,abdomen),tick:0,debt:0};
  advance(h,5*hz);
  h.origin=center(points);
  h.capacity=h.gas;
  h.tick=0;
  h.debt=0;
  for (const p of points) p.fx=p.fy=0;
  return h;
}

export function drive(h,patch) {
  for (const [key,value] of Object.entries(patch)) {
    if (!names.includes(key) || !Number.isFinite(value) || value<0 || value>1) throw Error('Invalid activation for '+key);
  }
  Object.assign(h.target,patch);
}

function tension(link,activation,length) {
  return link.k*Math.max(0,length-link.length*(1.018-link.cut*activation));
}

function apply(points,link,activation) {
  const a=points[link.a], b=points[link.b], dx=b.x-a.x, dy=b.y-a.y;
  const length=Math.sqrt(dx*dx+dy*dy);
  const ux=dx/length, uy=dy/length;
  const velocity=(b.vx-a.vx)*ux+(b.vy-a.vy)*uy;
  const force=link.name ? tension(link,activation,length) : link.k*(length-link.length)+3.5*velocity;
  const fx=force*ux, fy=force*uy;
  a.fx+=fx; a.fy+=fy; b.fx-=fx; b.fy-=fy;
}

// Local resistance to folding through a neighbour. The arch triangulation
// fans from its apex and leaves it free to cross the braced chord.
const cells = [
  [3,14,4],[4,14,15],[15,10,11],[4,15,11],[4,11,5],[5,11,12],[5,12,6],[6,12,13],[6,13,20],
  [10,15,9],[15,14,9],[14,3,9],[3,2,9],[2,1,9],[1,8,9],[1,0,8],[0,7,8],[0,21,7],
  [7,16,8],[8,16,17],[8,17,9],[11,18,12],[12,18,19],[12,19,13],
];
const material = rest.map(([x,y])=>({x,y}));
const supports = cells.map(loop=>({loop,min:area(material,loop)*.46}));

function flow(h,size) {
  return 3.5*h.capacity*(1-h.gas/size);
}

function step(h) {
  const ps=h.points;
  for (const p of ps) {
    p.fx=-.25*p.vx;
    p.fy=-mass*gravity-.25*p.vy;
  }
  for (const name of names) {
    const gain = name==='front' || name==='rear' ? .32 : .057;
    h.activation[name]+=gain*(h.target[name]-h.activation[name]);
  }
  for (const link of frame) apply(ps,link);
  for (const t of tendons) apply(ps,t,h.activation[t.name]);
  for (const {loop,min} of supports) {
    const compression=min-area(ps,loop);
    if (compression>0) pressureForces(ps,loop,1400*compression);
  }
  const size=area(ps,lung);
  pressureForces(ps,lung,90*(h.gas/size-1));
  pressureForces(ps,abdomen,610*(1-area(ps,abdomen)/h.preferred));
  const exchange=dt*flow(h,size);
  h.gas+=exchange;
  // A dimensionless ventilation task. Demand is 1.4% of resting gas per
  // second. Only inward flow pays down debt. It never supplies a force.
  h.debt=Math.max(0,h.debt+.014*dt-Math.max(0,exchange)/h.capacity);
  for (let i=0;i<ps.length;i++) {
    const p=ps[i];
    p.vx+=p.fx*dt/mass;
    p.vy+=p.fy*dt/mass;
    p.load=0;
    if (p.y+p.vy*dt<=0) {
      const grip=i===16||i===17 ? h.activation.rear : i===18||i===19 ? h.activation.front : 0;
      const mu=.045+8*grip;
      p.load=-mass*p.vy/dt;
      p.vx-=Math.sign(p.vx)*Math.min(Math.abs(p.vx),-mu*p.vy);
      p.y=p.vy=0;
    }
    p.x+=p.vx*dt;
    p.y+=p.vy*dt;
  }
  h.tick++;
}

export function advance(h,ticks) {
  if (!Number.isSafeInteger(ticks)||ticks<0) throw Error('Expected a nonnegative whole step count');
  for (let i=0;i<ticks;i++) step(h);
}

export function observe(h) {
  const ps=h.points, a=ps[3], top=ps[4], b=ps[5];
  const dx=b.x-a.x, dy=b.y-a.y, size=area(ps,lung);
  return {
    tick:h.tick,debt:h.debt,gas:h.gas,capacity:h.capacity,lung:size,belly:area(ps,abdomen),pressure:h.gas/size,
    flow:flow(h,size),travel:center(ps)-h.origin,span:ps[20].x-ps[21].x,
    height:((top.y-a.y)*dx-(top.x-a.x)*dy)/Math.hypot(dx,dy),
    feet:pads.map(pair=>({
      load:ps[pair[0]].load+ps[pair[1]].load,
      slip:pair.reduce((s,i)=>s+(ps[i].load?Math.abs(ps[i].vx):0),0),
    })),
    cables:tendons.map(t=>{
      const a=ps[t.a], b=ps[t.b], length=Math.hypot(a.x-b.x,a.y-b.y);
      return {name:t.name,length,force:tension(t,h.activation[t.name],length)};
    }), target:{...h.target}, activation:{...h.activation},
  };
}

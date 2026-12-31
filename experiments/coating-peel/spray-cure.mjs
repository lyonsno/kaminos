// Material chart coordinates and deposited volumes are in mm and mm³. Film and
// tool depths are in µm normal to the substrate. The seed identifies one pass.
export const recipe=Object.freeze({nx:129,nz:105,pitch:.05,solidFraction:.52,primer:12,pigmentLength:6,
  short:2,long:520,step:.013,stock:210,toolHalfWidth:.18,toolFlatRadius:.075});
const {nx,nz,pitch}=recipe;
export const width=(nx-1)*pitch, length=(nz-1)*pitch;
export const pointAt=(i,j)=>[i*pitch,j*pitch];
const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
function randomSource(seed){
  let state=seed>>>0;
  return ()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return (state+.5)/4294967296;};
}
const enamelPass={drops:5600,center:.8,spread:2.02,slope:0};
// The narrow, oblique primer traverse crosses the feather of the enamel pass.
const primerPass={drops:660,center:2.85,spread:.16,slope:.22};
export function deposit(seed,pass=enamelPass){
  if(!Number.isSafeInteger(seed)||seed<0||seed>4294967295)throw Error('Invalid spray seed');
  const random=randomSource(seed),wet=new Float64Array(nx*nz);
  // The moving gun travels along z beyond both ends. Its transverse footprint
  // is Gaussian. Overspray that misses the coupon is lost at deposition.
  for(let k=0;k<pass.drops;k++){
    const transverse=pass.center+pass.spread*Math.sqrt(-2*Math.log(random()))*Math.cos(2*Math.PI*random());
    const z=-.65+(length+1.3)*(k+random())/pass.drops;
    const x=transverse+pass.slope*(z-length/2);
    const sigma=.045+.055*random(),volume=.00045+.00065*random();
    const radius=3.5*sigma,area=2*Math.PI*sigma*sigma;
    for(let j=Math.max(0,Math.ceil((z-radius)/pitch));j<=Math.min(nz-1,Math.floor((z+radius)/pitch));j++){
      for(let i=Math.max(0,Math.ceil((x-radius)/pitch));i<=Math.min(nx-1,Math.floor((x+radius)/pitch));i++){
        const r2=(i*pitch-x)**2+(j*pitch-z)**2;
        wet[j*nx+i]+=1000*volume/area*Math.exp(-r2/(2*sigma*sigma));
      }
    }
  }
  return wet;
}

// Linearized capillary thin-film equation on an equal-area lattice: flux
// follows the gradient of the surface Laplacian. Each internal transfer has
// an equal debit and credit. No flux across the boundary. Limit each outward
// transfer to 1/4 of the donor's stock so a dry cell cannot supply paint.
// At the comparison thickness, the nonlinear and linear films have equal mobility.
const referenceWetUm=100;
function level(wet,steps,base,localMobility=false){
  let h=wet.slice(),next=h.slice();
  const lap=new Float64Array(h.length);
  const top=base?new Float64Array(h.length):null;
  let dt;
  for(let remaining=steps;remaining>0;){
    let fraction=1;
    if(localMobility){
      let maxWet=0;
      for(const thickness of h)maxWet=Math.max(maxWet,thickness);
      // Keep the largest face coefficient within the linear solver's explicit step.
      fraction=Math.min(remaining,1/Math.max(1,(maxWet/referenceWetUm)**3));
    }
    remaining-=fraction;
    dt=recipe.step*fraction;
    if(base)for(let k=0;k<h.length;k++)top[k]=base[k]+h[k];
    const free=top??h;
    for(let j=0,k=0;j<nz;j++)for(let i=0;i<nx;i++,k++){
      lap[k]=(i?free[k-1]-free[k]:0)+(i+1<nx?free[k+1]-free[k]:0)
        +(j?free[k-nx]-free[k]:0)+(j+1<nz?free[k+nx]-free[k]:0);
    }
    next.set(h);
    for(let j=0,k=0;j<nz;j++)for(let i=0;i<nx;i++,k++){
      if(i+1<nx)transfer(k,k+1);
      if(j+1<nz)transfer(k,k+nx);
    }
    [h,next]=[next,h];
  }
  function transfer(a,b){
    const meanWet=(h[a]+h[b])*.5;
    const mobility=localMobility?(meanWet/referenceWetUm)**3:1;
    const q=clamp(dt*mobility*(lap[b]-lap[a]),-h[b]/4,h[a]/4);
    next[a]-=q;next[b]+=q;
  }
  return h;
}
export function cure(wet,history,primer){
  if(wet.length!==nx*nz||!['short','long'].includes(history))throw Error('Unknown coupon or cure');
  // Integrated wet mobility represents the time available before arrest. Both
  // histories then lose all solvent, leaving the same nonvolatile composition.
  const film=level(wet,recipe[history],primer).map(h=>Math.max(0,h)*recipe.solidFraction);
  return {film,cut:new Float64Array(film.length),...(primer?{primer}:{})};
}
// No-slip Newtonian thin-film flux is proportional to wet thickness cubed.
export function cureByThickness(wet){
  if(wet.length!==nx*nz||!wet.every(h=>Number.isFinite(h)&&h>=0))throw Error('Expected a nonnegative wet coupon');
  const leveled=level(wet,recipe.long,null,true);
  return {film:leveled.map(h=>Math.max(0,h)*recipe.solidFraction),cut:new Float64Array(wet.length)};
}
export function primerComparison(seed){
  const primerWet=deposit((seed^0xa9423ed1)>>>0,primerPass);
  const primer=cure(primerWet,'long').film.map(h=>recipe.primer+h);
  const mean=primer.reduce((sum,h)=>sum+h,0)/primer.length;
  const flat=new Float64Array(primer.length).fill(mean);
  const wet=deposit(seed);
  return {wet,smooth:cure(wet,'long',flat),ridge:cure(wet,'long',primer)};
}
function checkPoint(p){
  if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)||p[0]<0||p[0]>width||p[1]<0||p[1]>length)throw Error('Outside the coating chart');
}
export function scoreSegment(surface,a,b,depth){
  checkPoint(a);checkPoint(b);
  if(!Number.isFinite(depth)||depth<0||depth>recipe.stock)throw Error('Score depth exceeds the supported steel backing');
  const dx=b[0]-a[0],dz=b[1]-a[1],dist2=dx*dx+dz*dz,r=recipe.toolHalfWidth;
  for(let j=Math.max(0,Math.ceil((Math.min(a[1],b[1])-r)/pitch));j<=Math.min(nz-1,Math.floor((Math.max(a[1],b[1])+r)/pitch));j++){
    for(let i=Math.max(0,Math.ceil((Math.min(a[0],b[0])-r)/pitch));i<=Math.min(nx-1,Math.floor((Math.max(a[0],b[0])+r)/pitch));i++){
      const x=i*pitch-a[0],z=j*pitch-a[1],t=dist2?clamp((x*dx+z*dz)/dist2,0,1):0;
      const distance=Math.hypot(x-t*dx,z-t*dz);
      const k=j*nx+i;
      surface.cut[k]=Math.max(surface.cut[k],depth*clamp((r-distance)/(r-recipe.toolFlatRadius),0,1));
    }
  }
}
export function sample(surface,p){
  checkPoint(p);
  const x=p[0]/pitch,z=p[1]/pitch,i=Math.min(nx-2,Math.floor(x)),j=Math.min(nz-2,Math.floor(z)),u=x-i,v=z-j,k=j*nx+i;
  // Identical triangle diagonal and barycentric weights to the visible mesh.
  function interpolate(a){
    return u+v<=1?a[k]*(1-u-v)+a[k+1]*u+a[k+nx]*v:
      a[k+1]*(1-v)+a[k+nx]*(1-u)+a[k+nx+1]*(u+v-1);
  }
  const enamel=interpolate(surface.film),cut=interpolate(surface.cut);
  const remaining=enamel-cut,primer=surface.primer?interpolate(surface.primer):recipe.primer;
  return {enamel,primer,cut,remainingEnamel:Math.max(0,remaining),remainingPrimer:clamp(primer+remaining,0,primer),
    material:remaining>1e-8?'Enamel':remaining+primer>1e-8?'Primer':'Steel'};
}

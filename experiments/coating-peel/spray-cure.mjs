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
export function deposit(seed){
  if(!Number.isSafeInteger(seed)||seed<0||seed>4294967295)throw Error('Invalid spray seed');
  const random=randomSource(seed),wet=new Float64Array(nx*nz);
  // The moving gun travels along z beyond both ends. Its transverse footprint
  // is Gaussian. Overspray that misses the coupon is lost at deposition.
  for(let k=0;k<5600;k++){
    const x=.8+2.02*Math.sqrt(-2*Math.log(random()))*Math.cos(2*Math.PI*random());
    const z=-.65+(length+1.3)*(k+random())/5600;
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
function level(wet,steps){
  let h=wet.slice(),next=h.slice();
  const lap=new Float64Array(h.length);
  for(let n=0;n<steps;n++){
    for(let j=0,k=0;j<nz;j++)for(let i=0;i<nx;i++,k++){
      lap[k]=(i?h[k-1]-h[k]:0)+(i+1<nx?h[k+1]-h[k]:0)
        +(j?h[k-nx]-h[k]:0)+(j+1<nz?h[k+nx]-h[k]:0);
    }
    next.set(h);
    for(let j=0,k=0;j<nz;j++)for(let i=0;i<nx;i++,k++){
      if(i+1<nx)transfer(k,k+1);
      if(j+1<nz)transfer(k,k+nx);
    }
    [h,next]=[next,h];
  }
  function transfer(a,b){
    const q=clamp(recipe.step*(lap[b]-lap[a]),-h[b]/4,h[a]/4);
    next[a]-=q;next[b]+=q;
  }
  return h;
}
export function cure(wet,history){
  if(wet.length!==nx*nz||!['short','long'].includes(history))throw Error('Unknown coupon or cure');
  // Integrated wet mobility represents the time available before arrest. Both
  // histories then lose all solvent, leaving the same nonvolatile composition.
  const film=level(wet,recipe[history]).map(h=>Math.max(0,h)*recipe.solidFraction);
  return {film,cut:new Float64Array(film.length)};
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
  const remaining=enamel-cut;
  return {enamel,cut,remainingEnamel:Math.max(0,remaining),remainingPrimer:clamp(recipe.primer+remaining,0,recipe.primer),
    material:remaining>1e-8?'Enamel':remaining+recipe.primer>1e-8?'Primer':'Steel'};
}

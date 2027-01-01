import {peelHistory} from './source.mjs';
import {recipe,scoreSegment,sample,width,length} from './spray-cure.mjs';

export const responses={teacher:'Teacher',hybrid:'Compact',local:'Neural',deformation:'Neural + bend',directional:'Directional'};
export const windowAt=(load,peak)=>peelHistory(peak?2-load/peak:0,peak);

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
  function validate({points,depth=state.depth}){
    if(!Number.isFinite(depth)||depth<0||depth>recipe.stock)throw Error('Invalid cut depth');
    if(!Array.isArray(points)||!points.length)throw Error('Supply a stroke on the enamel');
    for(const p of points)sample(sheet,p);
  }
  function score({points,depth=state.depth}){
    validate({points,depth});
    points.forEach((p,i)=>scoreSegment(sheet,points[Math.max(0,i-1)],p,depth));
    strokes.push({points:points.map(p=>[...p]),depth});revision++;
  }
  for(const stroke of inputs.strokes??[])score(stroke);
  function configure(patch){
    const next=checked({...state,...patch});
    if(next.load!==state.load||next.peak!==state.peak)revision++;
    state=next;
  }
  function extend(p){
    const stroke=strokes.at(-1);
    if(!stroke)throw Error('Start a cut before extending it');
    const a=stroke.points.at(-1);
    scoreSegment(sheet,a,p,stroke.depth);
    stroke.points.push([...p]);revision++;
  }
  return {sheet,score,extend,configure,get strokeCount(){return strokes.length;},get state(){return state;},get revision(){return revision;},get grip(){return grip;},
    grab(point){sample(sheet,point);grip=[...point];},
    pull(value){
      if(!grip)throw Error('Catch the blue lip first');
      configure({load:value,peak:Math.max(value,state.peak)});
    },
    release(){grip=null;},
    cuts(next){next.forEach(validate);sheet.cut.fill(0);strokes=[];revision++;for(const s of next)score(s);},
    history:()=>windowAt(state.load,state.peak),
    snapshot:()=>({...state,strokes:structuredClone(strokes)})};
}

export const sheetChannels=8*8;
// Average the posed, scored surface in the material chart. A small square,
// a larger one, a transverse strip, the lip and four quadrants each give the receiver
// relative XYZ, mean normal, enamel opacity and exposed steel fraction.
// Integral images make this linear in the number of vertices per edit.
// Sixteen RGBA planes stack vertically, with no padding or seam wrapping.
export function sheetField(top){
  const {nx,nz,pigmentLength}=recipe;
  const {position,normal,coatBalance,steelBalance}=top.attributes;
  const pitch=nx+1,plane=nx*nz,field=new Float32Array(plane*sheetChannels);
  const integral=new Float64Array(pitch*(nz+1)*8);
  for(let z=0,k=0;z<nz;z++)for(let x=0;x<nx;x++,k++){
    const i=8*((z+1)*pitch+x+1);
    for(let c=0;c<8;c++){
      const j=i+c;
      const value=c<3?position.array[k*3+c]:c<6?normal.array[k*3+c-3]:
        c===6?1-Math.exp(-Math.max(0,coatBalance.getX(k))/pigmentLength):Number(steelBalance.getX(k)<=0);
      integral[j]=value+integral[j-8]+integral[j-8*pitch]-integral[j-8*pitch-8];
    }
  }
  function window(k,level,l,r,b,t){
    const left=8*Math.max(0,l),right=8*Math.min(nx,r);
    const low=8*pitch*Math.max(0,b),high=8*pitch*Math.min(nz,t);
    const count=(right-left)*(high-low)/(64*pitch);
    for(let c=0;c<8;c++){
      const sum=integral[high+right+c]-integral[high+left+c]-integral[low+right+c]+integral[low+left+c];
      field[((2*level+(c>>2))*plane+k)*4+(c%4)]=sum/count-(c<3?position.array[k*3+c]:0);
    }
  }
  for(let z=0,k=0;z<nz;z++)for(let x=0;x<nx;x++,k++){
    window(k,0,x-3,x+4,z-3,z+4);
    window(k,1,x-16,x+17,z-12,z+13);
    window(k,2,0,nx,z-7,z+8);
    window(k,3,nx-24,nx,z-5,z+6);
    // Include diagonal returns, which can be several mm away in both axes.
    // The shared row and column keep every window nonempty at the boundary.
    window(k,4,0,x+1,0,z+1);
    window(k,5,x,nx,0,z+1);
    window(k,6,0,x+1,z,nz);
    window(k,7,x,nx,z,nz);
  }
  return field;
}

// Match the live texture lookup including its texel-center convention.
export function atAddress(field,u,v,channels=sheetChannels){
  const {nx,nz}=recipe,x=Math.max(0,Math.min(1,u))*(nx-1),z=Math.max(0,Math.min(1,v))*(nz-1);
  const i=Math.min(nx-2,Math.floor(x)),j=Math.min(nz-2,Math.floor(z)),a=x-i,b=z-j;
  return Array.from({length:channels},(_,c)=>{
    const k=((c>>2)*nx*nz+j*nx+i)*4+(c%4);
    return (1-b)*((1-a)*field[k]+a*field[k+4])+b*((1-a)*field[k+nx*4]+a*field[k+nx*4+4]);
  });
}

// Reuse the smallest 7×7 support, in absolute coupon coordinates so we can
// compare two patches sampled at independently moving chart addresses.
export function patchField(top,field){
  const count=recipe.nx*recipe.nz,result=field.slice(0,count*8);
  const positions=top.attributes.position.array;
  for(let i=0;i<count;i++)for(let c=0;c<3;c++)result[4*i+c]+=positions[3*i+c];
  return result;
}

// Fixed-cost chart probes, independent of the registered mark. These describe
// potential reflectors. They cannot determine which patch is visible.
export const stations=8,spacing=.6; // millimetres
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=a=>{const l=Math.max(Math.hypot(...a),1e-6);return a.map(x=>x/l);};
const reflect=(i,n)=>{const k=2*dot(i,n);return i.map((x,j)=>x-k*n[j]);};
const sat=x=>Math.max(0,Math.min(1,x));
const signed=x=>Math.max(-1,Math.min(1,x));
export function directionalInputs(field,[u,v],normal,eye,light){
  const d=reflect(unit(eye).map(x=>-x),unit(normal)),h=Math.hypot(d[0],d[2]);
  const src=atAddress(field,u,v,4),result=[];
  for(let i=1;i<=stations;i++){
    const t=i*spacing/Math.max(h,1e-6);
    const x=u*width+t*d[0],z=v*length+t*d[2];
    const weight=sat(h*8)*sat(2+Math.min(x,z,width-x,length-z)/recipe.pitch);
    const p=atAddress(field,x/width,z/length,8);
    const r=unit([p[0]-src[0],p[1]-src[1],p[2]-src[2]]),m=unit(p.slice(3,6));
    const out=reflect(r,m),along=sat(dot(d,r)),toward=sat(dot(out,light));
    const alignment=Math.exp(100*(along-1));
    const values=[signed(8*(r[1]-d[1])), -dot(m,r),p[6],p[7],toward,
      signed(5*(out[1]-light[1])),alignment,alignment*Math.exp(38*(toward-1))];
    result.push(...values.map(f=>weight===0?0:weight*f));
  }
  return result;
}

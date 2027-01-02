const flat=Object.freeze([Object.freeze([0,1]),Object.freeze([1,1])]);
const smokeDefaults=Object.freeze({radius:1,minExtinction:.35,maxEmission:160,ageStart:5,ageRamp:5,maxFootprint:18});
export function particleCoverage(value={}){
 const {basis='lifetime',heatMax=1,footprint=flat,opacity=flat,thickness=flat,scale=flat,smoke={}}=value;
 if(!smoke||typeof smoke!=='object'||Array.isArray(smoke))throw Error('Invalid smoke footprint controls');
 for(const key of Object.keys(smoke))if(!Object.hasOwn(smokeDefaults,key))throw Error('Unknown smoke footprint control '+key);
 const plume=Object.fromEntries(Object.entries({...smokeDefaults,...smoke}).map(([key,value])=>{
  if(!Number.isFinite(value)||!Number.isFinite(Math.fround(value))||value<0||(key==='radius'&&value<1))throw Error('Invalid smoke footprint '+key);
  return [key,Math.fround(value)];
 }));
 if(!Number.isFinite(heatMax)||!(Math.fround(heatMax)>0)||!Number.isFinite(Math.fround(heatMax)))throw Error('Coverage heat maximum must be positive and representable');
 if(!['lifetime','mixing','heat'].includes(basis))throw Error('Unknown particle coverage basis');
 const knots=(points)=>{
  if(!Array.isArray(points)||points.length<2)throw Error('Coverage needs both endpoints');
  const result=points.map(point=>{
   if(!Array.isArray(point)||point.length!==2||!point.every(Number.isFinite)||point[1]<0||!Number.isFinite(Math.fround(point[1])))throw Error('Coverage knots need finite coordinates and a nonnegative multiplier');
   return point.map(Math.fround);
  });
  if(result[0][0]!==0||result.at(-1)[0]!==1||result.some(([x],i)=>i&&x<=result[i-1][0]))throw Error('Coverage knots must be strictly ordered from zero to one');
  return result;
 };
 const result={basis,heatMax:Math.fround(heatMax),footprint:knots(footprint),opacity:knots(opacity),thickness:knots(thickness),scale:knots(scale),smoke:plume};
 const {gridTransfer}=value;
 if(gridTransfer!==undefined){
  if(typeof gridTransfer?.enabled!=='boolean')throw Error('Grid transfer needs an explicit enabled flag');
  const points=knots(gridTransfer.points);
  if(gridTransfer.points.some(([,y])=>y>1))throw Error('Grid transfer share cannot exceed one');
  result.gridTransfer={enabled:gridTransfer.enabled,points};
 }
 return result;
}

export const PARTICLE_COVERAGE_WGSL=/* wgsl */`
struct CoverageCurves { counts:vec4<u32>, smokeOptics:vec4<f32>, smokeAge:vec4<f32>, basis:u32, heatMax:f32, gridCount:u32, spare:u32, points:array<vec2<f32>> }
@group(0) @binding(10) var<storage,read> coverage:CoverageCurves;
// Local material coefficients, independent of parcel weight, camera and draw gain.
fn smokeFootprintWeight(p:Particle,u:Options)->f32{
 if(u.acquisition.x!=2u||coverage.smokeOptics.x<=1.0||coverage.smokeOptics.z<=0.0){return 0.0;}
 let sigma=max(0.0,p.state.z)*u.material.x*u.material.y*u.material.w;
 if(sigma<=0.0){return 0.0;}
 let j=max(p.emission.r,max(p.emission.g,p.emission.b));
 var soot=1.0;if(coverage.smokeOptics.y>0.0){soot=clamp(sigma/coverage.smokeOptics.y-1.0,0.0,1.0);soot=soot*soot*(3.0-2.0*soot);}
 let dim=1.0-smoothstep(.5,1.0,j/coverage.smokeOptics.z);
 let age=max(0.0,p.anchor.w-1.0);
 var mature=select(0.0,1.0,age>=coverage.smokeAge.x);if(coverage.smokeAge.y>0.0){mature=smoothstep(0.0,1.0,(age-coverage.smokeAge.x)/coverage.smokeAge.y);}
 return soot*dim*mature;
}
fn coverageAt(t:f32,start:u32,count:u32)->f32{
 var low=start;var high=start+count-1u;
 while(high-low>1u){let mid=low+(high-low)/2u;if(t<coverage.points[mid].x){high=mid;}else{low=mid;}}
 let a=coverage.points[low];let b=coverage.points[high];
 return mix(a.y,b.y,clamp((t-a.x)/(b.x-a.x),0.0,1.0));
}
// Pre-limit radius, optical depth, local Z, then area-compensated screen scale.
fn coverageStyle(p:Particle,u:Options)->vec4<f32>{
 if(all(coverage.counts==vec4<u32>(0u))){return vec4<f32>(1.0);}
 let age=max(0.0,p.anchor.w-1.0);
 var life=p.motion.w;
 if(u.gain.z>0){life=max(life,age/u.gain.z);}
 if(u.lifeControl.x==0&&u.gain.z==0){life=0.0;}
 if(coverage.basis==1u&&p.emission.w>0.0){life=1.0-p.state.x/p.emission.w;}
 if(coverage.basis==2u){life=clamp(p.state.y/coverage.heatMax,0.0,1.0);}
 var style=vec4<f32>(1.0);
 if(coverage.counts.x>0u){style.x=coverageAt(life,0u,coverage.counts.x);}
 if(coverage.counts.y>0u){style.y=coverageAt(life,coverage.counts.x,coverage.counts.y);}
 let zStart=coverage.counts.x+coverage.counts.y;
 if(coverage.counts.z>0u){style.z=coverageAt(life,zStart,coverage.counts.z);}
 if(coverage.counts.w>0u){style.w=coverageAt(life,zStart+coverage.counts.z,coverage.counts.w);}
 return style;
}
`;

export function coverageBufferData({basis,heatMax,footprint,opacity,thickness,scale,smoke,gridTransfer}){
 const curves=[footprint,opacity,thickness,scale].map(points=>points.every(([,y])=>y===1)?[]:points);
 // A flat 100% means immediate transfer. Only disabled curves have no knots.
 const grid=gridTransfer?.enabled?gridTransfer.points:[];
 const size=curves.reduce((total,points)=>total+points.length,grid.length);
 const data=new ArrayBuffer(64+8*Math.max(2,size));
 new Uint32Array(data,0,4).set(curves.map(c=>c.length));
 new Float32Array(data,16,8).set([smoke.radius,smoke.minExtinction,smoke.maxEmission,smoke.maxFootprint,smoke.ageStart,smoke.ageRamp,0,0]);
 new Uint32Array(data,48,1)[0]=basis==='heat'?2:Number(basis==='mixing');
 new Float32Array(data,52,1)[0]=heatMax;
 new Uint32Array(data,56,1)[0]=grid.length;
 const xy=new Float32Array(data,64);let i=0;
 for(const points of [...curves,grid])for(const [x,y] of points){xy[i++]=x;xy[i++]=y;}
 return data;
}

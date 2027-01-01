// The centered box has the variance of the pixel projected onto each
// profile. Integrate its gradient by differencing the two spline heights.
// xy = resolved slope in the bed frame, z = residual RMS width multiplier.
export const ridgeWGSL = `
fn ashRidges(point:vec2<f32>, dx:vec2<f32>, dy:vec2<f32>, shear:vec2<f32>, work:f32, coherence:f32) -> vec3<f32> {
  // Loose grains already have structure. Split their variance evenly
  // between resolvable relief and finer slopes at full coherence. Work
  // steers more of the available variance into the existing profiles.
  let share=coherence*(.5+.5*clamp(work,0.,1.));
  if (share<=0.) {return vec3f(0.,0.,1.);}
  var sum=vec2f(0.);
  var resolved=0.;
  var total=0.;
  for(var i=0u;i<8u;i++){
    let angle=(f32(i)+.25)*.3926990817;
    let d=vec2f(cos(angle),sin(angle));
    let across=.5-.5*dot(shear,vec2f(cos(2.*angle),sin(2.*angle)));
    let weight=across*across*across;
    let x=dot(point,d)+f32(i)*.618;
    let width=length(vec2f(dot(dx,d),dot(dy,d)));
    let seed=(i+1u)*19349663u;
    var slope=0.;
    if(width<.01){
      slope=ashSpline(x,seed).y;
    }else{
      slope=(ashSpline(x+width*.5,seed).x-ashSpline(x-width*.5,seed).x)/width;
    }
    sum+=d*(weight*slope);
    total+=weight*weight;
    resolved+=weight*weight*ashRetained(width);
  }
  let scale=sqrt(18.*share*(1.+dot(shear,shear))/total);
  return vec3f(scale*sum,sqrt(max(0.,1.-share*resolved/total)));
}

// B7 is the autocorrelation of the cubic spline. Dividing the variance
// of the height difference by the point slope variance gives
// 3 (B7(0) - B7(w)) / w². Expand the first span to avoid cancellation.
fn ashRetained(w:f32)->f32 {
  let q=w*w;
  if(w<=1.){return 1.-q*(1./3.-q*(1./12.-w/48.));}
  let d=max(vec3f(4.,3.,2.)-w,vec3f(0.));
  let d3=d*d*d;
  return (2416.-dot(d3*d3*d,vec3f(1.,-8.,28.)))/(1680.*q);
}

// Same PCG knot seeds and cubic basis as the individual facet view.
fn ashSpline(x:f32,seed:u32)->vec2f {
  let k=bitcast<u32>(i32(floor(x)));
  let v=(vec4u(k-1u,k,k+1u,k+2u)^vec4u(seed))*747796405u+vec4u(2891336453u);
  let word=((v>>((v>>vec4u(28u))+vec4u(4u)))^v)*277803737u;
  let h=vec4f((word>>vec4u(22u))^word)*(1./4294967296.);
  let f=fract(x);
  let g=1.-f;
  let height=dot(h,vec4f(g*g*g,4.-3.*f*f*(2.-f),4.-3.*g*g*(2.-g),f*f*f))/6.;
  let slope=dot(h.yzw-h.xyz,vec3f(.5*g*g,.5+f*g,.5*f*f));
  return vec2f(height,slope);
}
`;

// Fujii rough diffuse (EON paper, eqs. 10–11, https://jcgt.org/published/0014/01/06/).
// Unit directions in the common bed frame (z up). The diffuse lobe returns
// pi times BRDF times incident cosine before tint and fill. The mapping
// from width and shear to the lobe is a hypothesis for this comparison.
// Radiance from the bit of surface the pixel sees. Projected area toward
// the eye belongs in a bed integral, not in this pixel's brightness.
// The lamp projection includes a masking estimate relative to the whole
// slope distribution. The eye still enters the reciprocal diffuse lobe.
export const powderWGSL = `
fn ashVisibleReturn(l:vec3<f32>,v:vec3<f32>,tilt:vec2<f32>,sigma:f32,shear:vec2<f32>,albedo:f32,spread:f32)->f32 {
  if(min(l.z,v.z)<=0.){return 0.;}
  let projected=ashAreaRatio(l,tilt,sigma,shear,spread);
  let invLen=inverseSqrt(1.+dot(tilt,tilt));
  return projected*invLen*ashDiffuse(l,v,sigma,shear,albedo);
}

// For integration over uniformly sampled bed coordinates only. Interchange
// lamp and eye after dividing by incident cosine. In the viewport we show
// local radiance without modeling which adjacent ridges hide this one.
fn ashBedReturn(l:vec3<f32>,v:vec3<f32>,tilt:vec2<f32>,sigma:f32,shear:vec2<f32>,albedo:f32,spread:f32)->f32 {
  return ashVisibleReturn(l,v,tilt,sigma,shear,albedo,spread)*ashAreaRatio(v,tilt,sigma,shear,spread);
}

// Approximate E[max(x + slope, 0)] for a projected slope distribution.
// q is twice the projected variance divided by pi, matching the Gaussian
// moment at the horizon. Keep the small tail stable on back-facing tilts.
fn ashPositive(x:f32,q:f32)->f32 {
  return max(x,0.)+.5*q/max(sqrt(x*x+q)+abs(x),1e-12);
}

fn ashAreaRatio(w:vec3<f32>,tilt:vec2<f32>,sigma:f32,shear:vec2<f32>,spread:f32)->f32 {
  let sw=w.xy-vec2f(dot(w.xy,shear),w.x*shear.y-w.y*shear.x);
  let k=dot(sw,sw)*.3183098862;
  let localArea=ashPositive(w.z+dot(tilt,w.xy),k*sigma*sigma);
  let bed=ashPositive(w.z,k*spread*spread);
  return localArea/max(bed,1e-8);
}

fn ashDiffuse(l:vec3<f32>,v:vec3<f32>,sigma:f32,shear:vec2<f32>,albedo:f32)->f32 {
  let stretch=mat2x2f(vec2f(1.-shear.x,-shear.y),vec2f(-shear.y,1.+shear.x));
  let mag=length(shear);
  let sl=stretch*l.xy;
  let sv=stretch*v.xy;
  let r=ashRoughness(sigma,shear);
  let af=1./(1.+.2877934092*r);

  // Energy compensation from EON, eqs. 14–19. For a sheared lobe the
  // azimuthal integral of s/t is scaled by the length of the contracted
  // horizontal direction. Its azimuthal mean is the normalized perimeter
  // of a unit ellipse (Ramanujan's approximation, h = |shear|²).
  let h=mag*mag;
  let mean=(1.+3.*h/(10.+sqrt(4.-3.*h)))/(1.+mag);
  let escape=af*(1.+r*.0724882125*mean);
  let trapped=max(0.,1.-escape);
  let dl=ashDeficit(l,sl,mag,r,af);
  let dv=ashDeficit(v,sv,mag,r,af);
  let bounce=albedo*escape*dl*dv/(max(1e-6,trapped)*(1.-albedo*trapped));
  return ashPowder(l,v,sigma,shear)+l.z*bounce;
}

fn ashDeficit(w:vec3<f32>,sw:vec2<f32>,mag:f32,r:f32,af:f32)->f32{
  let t=clamp(1.-w.z,0.,1.);
  let g=t*(.0571085289+t*(.491881867+t*(-.332181442+t*.0714429953)));
  let k=length(sw)/(max(1e-7,length(w.xy))*(1.+mag));
  return max(0.,1.-af*(1.+r*k*g));
}

fn ashRoughness(sigma:f32,shear:vec2<f32>)->f32{
  let w=sigma*sqrt(1.+dot(shear,shear));
  return w*inverseSqrt(.25+w*w);
}

fn ashPowder(l:vec3<f32>,v:vec3<f32>,sigma:f32,shear:vec2<f32>)->f32 {
  if(min(l.z,v.z)<=0.){return 0.;}
  let stretch=mat2x2f(vec2f(1.-shear.x,-shear.y),vec2f(-shear.y,1.+shear.x));
  let s=dot(l.xy,stretch*v.xy)/(1.+length(shear));
  let r=ashRoughness(sigma,shear);
  let cosine=select(1.,max(l.z,v.z),s>0.);
  return (l.z+(l.z/cosine)*s*r)/(1.+.2877934092*r);
}
`;

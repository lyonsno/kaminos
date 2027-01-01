import {recipe,width,length} from './spray-cure.mjs';
import {sheetChannels,stations,spacing} from './blue-panel.mjs';
import {directTerms} from './spray-fit-material.mjs';

// Store four neurons in a vector. The decoder uses the learned atlas and
// the current sheet field without tracing or a second render pass.
const number=x=>Math.fround(x).toExponential(8);
const vec=row=>'vec4<f32>('+row.map(number).join(',')+')';
export function networkBody(net,size){
  const {weights,bias}=net;
  let code='';
  const dimensions=[size,48,48,6],names=['x','hidden','b','c'];
  for(let i=0;i<3;i++){
    const w=weights[i],b=bias[i],n=dimensions[i],m=dimensions[i+1];
    if(w?.length!==n||b?.length!==m||!b.every(Number.isFinite)||
        !w.every(row=>row.length===m&&row.every(Number.isFinite)))throw Error('Damaged blue network');
    if(i===2){
      for(const [k,name] of ['wholeRGB','residualRGB'].entries()){
        const terms=[0,1,2].map(channel=>{
          const j=k*3+channel,terms=[number(b[j])];
          for(let a=0;a<n;a+=4)terms.push('dot(b'+a/4+','+vec(w.slice(a,a+4).map(r=>r[j]))+')');
          return terms.join('+');
        });
        code+='let '+name+'=vec3<f32>('+terms.join(',')+');\n';
      }
      break;
    }
    for(let j=0;j<m;j+=4){
      let sum=vec(b.slice(j,j+4));
      for(let a=0;a<n;a+=4){
        const matrix=w.slice(a,a+4).map(row=>vec(row.slice(j,j+4))).join(',');
        sum+='+mat4x4<f32>('+matrix+')*'+names[i]+a/4;
      }
      code+='let '+names[i+1]+j/4+'=max(vec4<f32>(0.),'+sum+');\n';
    }
  }
  return code;
}

// Match directionalInputs, including the fade beyond each material edge.
export const directionalBody=`
    let mirror=reflect(-v,shade);
    let reach=length(mirror.xz);
    let dims=vec2<f32>(${width},${length});
    let grid=vec2<f32>(${recipe.nx}.,${recipe.nz}.);
    let uv0=(clamp(address,vec2f(0.),vec2f(1.))*(grid-1.)+.5)/(grid*vec2f(1.,2.));
    let receiver=textureSampleLevel(patchMap,patchSampler,uv0,0.).xyz;
    var probes:array<vec4f,${2*stations}>;
    for(var k=0;k<${stations};k++){
      let xy=address*dims+mirror.xz*(f32(k+1)*${spacing}/max(reach,1e-6));
      let edges=min(xy,dims-xy);
      let mask=saturate(8.*reach)*saturate(2.+min(edges.x,edges.y)/${recipe.pitch});
      let texel=(clamp(xy/dims,vec2f(0.),vec2f(1.))*(grid-1.)+.5)/(grid*vec2f(1.,2.));
      let p=textureSampleLevel(patchMap,patchSampler,texel,0.);
      let q=textureSampleLevel(patchMap,patchSampler,texel+vec2f(0.,.5),0.);
      let delta=p.xyz-receiver;
      let r=delta/max(length(delta),1e-6);
      let meanNormal=vec3f(p.w,q.xy);
      let m=meanNormal/max(length(meanNormal),1e-6);
      let outgoing=reflect(r,m);
      let toward=saturate(dot(outgoing,center));
      let alignment=exp(100.*(saturate(dot(mirror,r))-1.));
      probes[k*2]=mask*vec4f(clamp(8.*(r.y-mirror.y),-1.,1.),-dot(m,r),q.zw);
      probes[k*2+1]=mask*vec4f(toward,clamp(5.*(outgoing.y-center.y),-1.,1.),alignment,alignment*exp(38.*(toward-1.)));
    }
`;

// Input order mirrors tools/blue-labels.mjs. The two heads are trained
// together. A mode change is a uniform update, including during a pull.
export function blueShader(pair,compact,materials){
  const physical=directTerms(materials);
  const field=Array.from({length:sheetChannels/4},(_,i)=>'remote'+i);
  if(!Array.isArray(compact)||compact.length!==28||!compact.every(row=>row.length===3&&row.every(Number.isFinite)))
    throw Error('Invalid compact fit');
  const choose='return 0.035*sinh(max(vec3<f32>(0.),select(residualRGB+encoded,wholeRGB,controls.w>0.5)));';
  const extra=pair.directional?',patchMap:texture_2d<f32>,patchSampler:sampler':'';
  const directional=pair.directional?`
    if(controls.z>2.5){
      ${directionalBody}
      ${Array.from({length:2*stations},(_,i)=>'let x'+(9+field.length+i)+'=probes['+i+'];').join('\n')}
      ${networkBody(pair.directional,36+sheetChannels+8*stations)}
      ${choose}
    }`:'';
  return `fn bluePaint(normal:vec3<f32>,eye:vec3<f32>,facet:vec3<f32>,controls:vec4<f32>,film:vec3<f32>,address:vec2<f32>,coarse:vec4<f32>,fine:vec4<f32>,${field.map(x=>x+':vec4<f32>').join(',')}${extra})->vec3<f32>{
    let a=radians(controls.x);let b=radians(controls.y);
    let center=vec3<f32>(cos(a)*cos(b),sin(b),sin(a)*cos(b));
    let across=vec3<f32>(-sin(a),0.,cos(a));
    let v=normalize(eye);
    let n=normalize(normal);
    let material=select(i32(round(film.z)),select(select(1,0,film.y<=0.),2,film.x>0.),film.z<0.);
    let transmission=select(0.,exp(-max(0.,film.x)),material==2 && film.z<0.);
    ${physical.setup}
    // The earlier linear fit uses the original interpolated normal for its basis.
    let axis=select(shade,n,controls.z<0.5);
    var bands=vec4<f32>(0.);
    var diffuse=0.;
    for(var i=0;i<7;i++){
      let l=normalize(center+across*(f32(i)-3.)*.10);
      let sum=v+l;
      ${physical.light}
      let amount=saturate(dot(axis,l))/7.;
      let peak=saturate(dot(axis,sum/max(length(sum),1e-8)));
      bands+=amount*pow(vec4<f32>(peak),vec4<f32>(8.,32.,128.,512.));
      diffuse+=amount;
    }
    if(controls.z<0.5){
      let w=array<vec3<f32>,28>(${compact.map(row=>'vec3<f32>('+row.map(number).join(',')+')').join(',')});
      let f=array<f32,7>(1.,saturate(dot(n,v)),diffuse,bands.x,bands.y,bands.z,bands.w);
      var rgb=direct;
      for(var j=0;j<7;j++){rgb+=f[j]*(w[material*7+j]+transmission*w[21+j]);}
      return max(rgb,vec3<f32>(0.));
    }
    let encoded=asinh(direct/.035);
    let x0=vec4<f32>(shade,g.x);
    let x1=vec4<f32>(g.yz,v.xy);
    let x2=vec4<f32>(v.z,center);
    let x3=vec4<f32>(select(0.,1.,material==0),select(0.,1.,material==1),select(0.,1.,material==2),transmission);
    let x4=vec4<f32>(2.*address-1.,nv,diffuse);
    let x5=bands;
    let x6=vec4<f32>(encoded/5.,dot(v,center));
    let x7=coarse;
    let x8=fine;
    if(controls.z<1.5){
      ${networkBody(pair.local,36)}
      ${choose}
    }
    ${field.map((x,i)=>'let x'+(9+i)+'='+x+';').join('\n')}
    ${directional}
    ${networkBody(pair.deformation,36+sheetChannels)}
    ${choose}
  }`;
}

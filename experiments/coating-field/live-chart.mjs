// A float texture holds each owner's sparse index grid and its original fitted rows.
// Pointers are texel offsets. Zero is reserved for an unobserved chart node.
export function packChart(model) {
  const lastOwner=Math.max(...model.owners.keys());
  const texels=Array.from({length:2*(lastOwner+1)},()=>[0,0,0,0]);
  for(const [owner,rows] of model.owners) {
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
    for(const row of rows) {
      left=Math.min(left,row[1]);right=Math.max(right,row[1]);
      top=Math.min(top,row[2]);bottom=Math.max(bottom,row[2]);
    }
    const width=right-left+1,height=bottom-top+1,grid=texels.length;
    texels[2*owner]=[left,top,width,height];
    for(let i=0;i<width*height;i++)texels.push([0,0,0,0]);
    texels[2*owner+1]=[grid,texels.length,rows.length,model.n];
    for(const row of rows) {
      texels[grid+(row[2]-top)*width+row[1]-left][0]=texels.length;
      texels.push([row[1],row[2],0,0]);
      const terms=model.terms;
      for(let k=3;k<row.length;k+=3*terms){
        for(let t=0;t<terms;t++)texels.push([row[k+t],row[k+t+terms],row[k+t+2*terms],0]);
      }
    }
  }
  const width=Math.ceil(Math.sqrt(texels.length)),height=Math.ceil(texels.length/width);
  const data=new Float32Array(width*height*4);
  texels.forEach((v,i)=>data.set(v,i*4));
  return {data,width,height,lastOwner};
}

export const readTexelWGSL=`fn coatingTexel(t:texture_2d<f32>, offset:i32)->vec4<f32>{
  let w=i32(textureDimensions(t).x);
  return textureLoad(t,vec2<i32>(offset%w,offset/w),0);
}`;

export function chartShaders(terms=2){
  if(![2,6].includes(terms))throw Error('Unsupported angular basis');
  const type=terms===2?'f32':'vec2<f32>';
  const evaluate=terms===2?`return coatingTexel(t,j).rgb+d*coatingTexel(t,j+1).rgb;`:`
  return coatingTexel(t,j).rgb+d.x*coatingTexel(t,j+1).rgb+d.y*coatingTexel(t,j+2).rgb
    +d.x*d.x*coatingTexel(t,j+3).rgb+d.x*d.y*coatingTexel(t,j+4).rgb+d.y*d.y*coatingTexel(t,j+5).rgb;`;
  const response=`fn angularRGB(t:texture_2d<f32>,j:i32,d:${type})->vec3<f32>{${evaluate}}`;
  const query=`fn queryCoating(t:texture_2d<f32>,addr:vec3<f32>,last:i32,d:${type},key:f32)->vec4<f32>{
  let owner=i32(round(addr.z));
  if(owner<0 || owner>last){return vec4<f32>(0.0);}
  let box=vec4<i32>(coatingTexel(t,2*owner));
  let header=vec4<i32>(coatingTexel(t,2*owner+1));
  if(header.z==0){return vec4<f32>(0.0);}
  var p=(addr.xy+1.0)*0.5;
  if(owner==0){p=fract(p);}
  p*=f32(header.w);
  let base=vec2<i32>(floor(p)); let frac=fract(p);
  let knot=select(0,1,key>0.0); let k=clamp(key/60.0+f32(1-knot),0.0,1.0);
  var ids:array<i32,4>;var weights:array<f32,4>;var total=0.0;
  for(var i=0;i<4;i++){
    let off=vec2<i32>(i%2,i/2); var node=base+off;
    if(owner==0){node=(node+header.w)%header.w;}
    let rel=node-box.xy;
    if(any(rel<vec2<i32>(0)) || any(rel>=box.zw)){continue;}
    let rowPtr=i32(coatingTexel(t,header.x+rel.y*box.z+rel.x).x);
    let w=select(1.0-frac.x,frac.x,off.x==1)*select(1.0-frac.y,frac.y,off.y==1);
    if(rowPtr!=0 && w>0.0){ids[i]=rowPtr;weights[i]=w;total+=w;}
  }
  if(total==0.0){
    var best=1e30;
    for(var i=0;i<header.z;i++){
      let rowPtr=header.y+${1+3*terms}*i;var delta=abs(p-coatingTexel(t,rowPtr).xy);
      if(owner==0){delta=min(delta,vec2<f32>(f32(header.w))-delta);}
      let dist=dot(delta,delta);
      if(dist<best){best=dist;ids[0]=rowPtr;}
    }
    weights[0]=1.0;total=1.0;
  }
  var rgb=vec3<f32>(0);
  for(var i=0;i<4;i++){
    if(weights[i]<=0.0){continue;}
    let j=ids[i]+1+${terms}*knot;
    let a=angularRGB(t,j,d); let b=angularRGB(t,j+${terms},d);
    rgb+=weights[i]*mix(a,b,k);
  }
  return vec4<f32>(max(rgb/total,vec3<f32>(0)),1.0);
}`;

  const blend=`fn liveCoating(a:texture_2d<f32>,b:texture_2d<f32>,addr:vec3<f32>,limits:vec2<i32>,d:${type},key:f32,load:f32,shift:vec2<f32>)->vec3<f32>{
  var p=addr;
  if(p.z<0.5){p=vec3<f32>(p.xy+2.0*shift,p.z);}
  if(load==0.0){return queryCoating(a,p,limits.x,d,key).rgb;}
  if(load==1.0){return queryCoating(b,p,limits.y,d,key).rgb;}
  let first=queryCoating(a,p,limits.x,d,key);
  let last=queryCoating(b,p,limits.y,d,key);
  if(first.w==0.0){return last.rgb;}
  if(last.w==0.0){return first.rgb;}
  return mix(first.rgb,last.rgb,load);
}`;

  return {response,query,blend};
}
const linear=chartShaders();
// Combined raw WGSL for standalone native shader consumers.
export const queryChartWGSL=linear.response+'\n'+linear.query,blendChartWGSL=linear.blend;

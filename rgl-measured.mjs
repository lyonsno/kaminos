// Evaluation port of rgl-epfl/brdf-loader@c9ea6f9f (Dupuy & Jakob, 2018).
// Copyright 2018 Jonathan Dupuy and Wenzel Jakob. BSD-3-Clause: LICENSES/rgl-brdf-loader.txt.
// The measured tensor remains in its adaptive parameterization: no angular LUT bake.
const F=Math.fround, PI=F(Math.PI), clamp=(x,a,b)=>Math.min(b,Math.max(a,x)), mix=(a,b,t)=>a*(1-t)+b*t;
export function parseRgl(input){
 const bytes=new Uint8Array(input.buffer??input,input.byteOffset??0,input.byteLength),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const fail=m=>{throw Error('RGL tensor '+m);};let cursor=0;
 const need=(offset,count)=>{if(!Number.isSafeInteger(offset)||offset<0||offset+count>bytes.length)fail('truncated field');};
 const u8=()=>{need(cursor,1);return view.getUint8(cursor++);};
 const u16=()=>{need(cursor,2);const x=view.getUint16(cursor,true);cursor+=2;return x;};
 const u32=()=>{need(cursor,4);const x=view.getUint32(cursor,true);cursor+=4;return x;};
 const u64=()=>{need(cursor,8);const x=Number(view.getBigUint64(cursor,true));cursor+=8;if(!Number.isSafeInteger(x))fail('unsafe offset');return x;};
 need(0,18);if(new TextDecoder().decode(bytes.subarray(0,12))!=='tensor_file\0')fail('header');cursor=12;
 if(u8()!==1||u8()!==0)fail('unsupported version');const count=u32(),fields={};
 for(let i=0;i<count;i++){
  const n=u16();need(cursor,n);const name=new TextDecoder().decode(bytes.subarray(cursor,cursor+n));cursor+=n;
  const dim=u16(),type=u8(),offset=u64(),shape=Array.from({length:dim},u64),size=shape.reduce((a,b)=>a*b,1);
  const stride=[0,1,1,2,2,4,4,8,8,2,4,8][type];if(!stride||!Number.isSafeInteger(size))fail('invalid type/shape');need(offset,size*stride);
  if(fields[name])fail('duplicate field');
  const data=type===10?Float32Array.from({length:size},(_,j)=>view.getFloat32(offset+4*j,true)):bytes.slice(offset,offset+size*stride);
  fields[name]={shape,type,data};
 }
 const get=(name,dim)=>{const f=fields[name];if(!f||f.type!==10||f.shape.length!==dim||f.shape.some(x=>x<1))fail('invalid '+name);if(!f.data.every(Number.isFinite))fail('nonfinite '+name);return f;};
 const phi=get('phi_i',1).data,theta=get('theta_i',1).data;
 for(const a of [phi,theta])for(let i=1;i<a.length;i++)if(a[i]<=a[i-1])fail('unordered angular domain');
 if(phi.length>2&&Math.round(2*PI/(phi.at(-1)-phi[0]))!==1)fail('unsupported anisotropic reduction');
 const ndf=get('ndf',2),sigma=get('sigma',2),vndf=get('vndf',4),rgb=get('rgb',5);
 if(vndf.shape[0]!==phi.length||vndf.shape[1]!==theta.length||rgb.shape[0]!==phi.length||rgb.shape[1]!==theta.length||rgb.shape[2]!==3)fail('parameter dimensions');
 const warp=f=>{if(f.shape.at(-1)<2||f.shape.at(-2)<2)fail('interpolant extent');return {w:f.shape.at(-1),h:f.shape.at(-2),data:f.data};};
 const v=warp(vndf),stride=v.w*v.h,slices=phi.length*theta.length;
 if(v.w<2||v.h<2)fail('warp extent');
 v.data=new Float32Array(vndf.data.length);v.conditional=new Float32Array(vndf.data.length);v.marginal=new Float32Array(slices*v.h);
 // Same trapezoidal CDF and normalization as Marginal2D's constructor.
 for(let s=0;s<slices;s++){
  const base=s*stride;let integral=0;
  for(let y=0;y<v.h;y++){
   let sum=0;for(let x=0;x<v.w-1;x++){
    sum+=.5*(vndf.data[base+y*v.w+x]+vndf.data[base+y*v.w+x+1]);v.conditional[base+y*v.w+x+1]=sum;
   }
  }
  for(let y=0;y<v.h-1;y++){
   integral+=.5*(v.conditional[base+(y+1)*v.w-1]+v.conditional[base+(y+2)*v.w-1]);v.marginal[s*v.h+y+1]=integral;
  }
  if(!(integral>0))fail('empty VNDF');const norm=Math.fround(1/v.marginal[(s+1)*v.h-1]);
  for(let j=0;j<stride;j++){v.data[base+j]=vndf.data[base+j]*norm;v.conditional[base+j]*=norm;}
  for(let j=0;j<v.h;j++)v.marginal[s*v.h+j]*=norm;
 }
 return {phi,theta,isotropic:phi.length<=2,ndf:warp(ndf),sigma:warp(sigma),vndf:v,rgb:warp(rgb),description:new TextDecoder().decode(fields.description?.data??new Uint8Array())};
}
function h0(h){return F(F(h[0]*h[0])+F(h[1]*h[1]));}
function interval(values,x){let lo=0,hi=values.length-1;while(hi-lo>1){const m=(lo+hi)>>1;if(values[m]<=x)lo=m;else hi=m;}return Math.min(lo,values.length-2);}
function parameters(b,phi,theta){
 const ix=b.phi.length>1?interval(b.phi,phi):0,iy=b.theta.length>1?interval(b.theta,theta):0;
 const x=b.phi.length>1?clamp((phi-b.phi[ix])/(b.phi[ix+1]-b.phi[ix]),0,1):0,y=b.theta.length>1?clamp((theta-b.theta[iy])/(b.theta[iy+1]-b.theta[iy]),0,1):0;
 const jx=Math.min(ix+1,b.phi.length-1),jy=Math.min(iy+1,b.theta.length-1),n=b.theta.length;
 return {s:[ix*n+iy,jx*n+iy,ix*n+jy,jx*n+jy],x,y};
}
function at(data,index,stride,p){return p?mix(mix(data[index+p.s[0]*stride],data[index+p.s[1]*stride],p.x),mix(data[index+p.s[2]*stride],data[index+p.s[3]*stride],p.x),p.y):data[index];}
function bilinear(f,u,p=null,channel=null){
 const x=u[0]*(f.w-1),y=u[1]*(f.h-1),ix=clamp(Math.floor(x),0,f.w-2),iy=clamp(Math.floor(y),0,f.h-2),tx=x-ix,ty=y-iy;
 const stride=f.w*f.h*(channel==null?1:3),i=iy*f.w+ix+(channel??0)*f.w*f.h;
 const r=k=>at(f.data,i+k,stride,p);
 return mix(mix(r(0),r(1),tx),mix(r(f.w),r(f.w+1),tx),ty);
}
export function evaluateRgl(b,wi,wo){
 if(Math.min(wi[2],wo[2])<=0)return [0,0,0];
 wi=wi.map(F);wo=wo.map(F);
 const h=wi.map((v,i)=>F(v+wo[i])),norm=F(Math.sqrt(F(F(h0(h))+F(h[2]*h[2]))));for(let i=0;i<3;i++)h[i]=F(h[i]/norm);
 const elevation=d=>2*Math.asin(clamp(.5*Math.hypot(d[0],d[1],d[2]-1),0,1));
 const ti=elevation(wi),pi=F(Math.atan2(wi[1],wi[0])),tm=elevation(h),pm=F(Math.atan2(h[1],h[0]));
 const u=[Math.sqrt(tm*2/PI),F(F(F(b.isotropic?F(pm-pi):pm)+PI)/F(2*PI))];u[1]-=Math.floor(u[1]);
 const p=parameters(b,pi,ti),v=b.vndf,x=u[0]*(v.w-1),y=u[1]*(v.h-1),ix=Math.min(Math.floor(x),v.w-2),iy=Math.min(Math.floor(y),v.h-2),tx=x-ix,ty=y-iy,stride=v.w*v.h,i=iy*v.w+ix;
 const r=k=>at(v.data,i+k,stride,p),c0=mix(r(0),r(v.w),ty),c1=mix(r(1),r(v.w+1),ty);
 const r0=at(v.conditional,(iy+1)*v.w-1,stride,p),r1=at(v.conditional,(iy+2)*v.w-1,stride,p);
 const sample=[(tx*(c0+.5*tx*(c1-c0))+mix(at(v.conditional,i,stride,p),at(v.conditional,i+v.w,stride,p),ty))/mix(r0,r1,ty),ty*(r0+.5*ty*(r1-r0))+at(v.marginal,iy,v.h,p)];
 const n=bilinear(b.ndf,u),s=bilinear(b.sigma,[Math.sqrt(ti*2/PI),(pi+PI)/(2*PI)]);
 return [0,1,2].map(c=>Math.max(0,bilinear(b.rgb,sample,p,c))*n/(4*s));
}
// Pack exact interpolation fields into a scalar atlas (four values per pixel).
export function packRgl(b){
 let n=0;const chunks=[],add=a=>{const offset=n;chunks.push(a);n+=a.length;return offset;};
 const phi=add(b.phi),theta=add(b.theta),field=f=>({w:f.w,h:f.h,data:add(f.data)});
 const ndf=field(b.ndf),sigma=field(b.sigma),vndf=field(b.vndf);vndf.conditional=add(b.vndf.conditional);vndf.marginal=add(b.vndf.marginal);
 const rgb=field(b.rgb),width=1024,height=Math.ceil(n/(width*4)),data=new Float32Array(width*height*4);let offset=0;for(const c of chunks){data.set(c,offset);offset+=c.length;}
 return {data,width,height,phi,theta,nPhi:b.phi.length,nTheta:b.theta.length,isotropic:b.isotropic,ndf,sigma,vndf,rgb};
}

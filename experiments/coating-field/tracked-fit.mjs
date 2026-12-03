// All directional labels are linear four-bounce radiance. Models fit in one
// folded material tile. The first-hit address always retains its flake owner.
export const originalFieldRevision='d0b4dbd5c548ba218748d559898214b07d3fe7c1';
export const pilot={schema:'kaminos.coating-address-pilot.v1',fieldRevision:'5c7fd2856957d1dc54decf02af6ea172416fd95a',
  period:2,resolution:80,chartResolution:64,trainViews:[-46,0,46],testViews:[-24,24],trainKeys:[-60,0,60],
  testKeys:[-60,-30,0,30,60],trainLoads:[0,1],loads:[0,.65,1],footprints:[[-.25,-.25],[.25,-.25],[-.25,.25],[.25,.25]],
  paths:2,bounces:4,environment:.18,keyZ:.34,keyColor:[2,1.96,1.88]};
const layers=['paint','underside','primer','enamel-edge'];
export function chartAddress(hit){
  if(!hit?.identity || !hit.rest?.every(Number.isFinite))throw Error('Missing first-hit material coordinates');
  const [instance,part]=hit.identity.split('/'),tile=instance.split(',').map(Number);
  if(tile.length!==2||!tile.every(Number.isInteger))throw Error('Invalid periodic instance');
  let owner=0;
  if(part!=='bed'||hit.surface!=='oxide'){
    const flake=/^flake-(\d+)$/.exec(part),layer=layers.indexOf(hit.surface);
    if(!flake||layer<0)throw Error('Unknown flake or surface owner');
    owner=1+4*Number(flake[1])+layer;
  }
  return [owner,hit.rest[0]-tile[0]*pilot.period,hit.rest[1],hit.rest[2]-tile[1]*pilot.period];
}
export function admitPilot(m){
  if(m?.schema!==pilot.schema||m.route!=='hardware'||m.phase!=='complete'||![pilot.fieldRevision,originalFieldRevision].includes(m.fieldRevision)||
    !/^[0-9a-f]{40}$/.test(m.captureRevision)||m.bounces!==4||m.period!==2||m.physicalTiles!==9||
    m.resolution!==pilot.resolution||m.paths!==pilot.paths||m.environment!==pilot.environment||
    ['trainViews','testViews','trainKeys','testKeys','trainLoads','loads','footprints'].some(k=>JSON.stringify(m[k])!==JSON.stringify(pilot[k])))throw Error('Expected completed hardware capture on the named periodic coating');
  for(const name of ['keyZ','keyColor','chartResolution']){
    if(JSON.stringify(m[name])!==JSON.stringify(pilot[name]))throw Error('Capture '+name+' differs from the required setting');
  }
  return m;
}
const radians=v=>v*Math.PI/180;
export function corners(address,n){
  const [owner,x,,z]=address,fx=(x+1)*n/2,fz=(z+1)*n/2;
  const ix=Math.floor(fx),iz=Math.floor(fz),a=fx-ix,b=fz-iz;
  const folded=(k)=>owner===0?(k%n+n)%n:k;
  return [[ix,iz,(1-a)*(1-b)],[ix+1,iz,a*(1-b)],[ix,iz+1,(1-a)*b],[ix+1,iz+1,a*b]]
    .map(([u,v,w])=>[folded(u),folded(v),w]);
}
const nodeKey=(owner,x,z)=>owner+'/'+x+'/'+z;

// Weighted local least squares of RGB = intercept + slope * sin(view).
// Each of three independent light knots has its own six fitted coefficients.
export function trainLocal(records,n=pilot.chartResolution){
  const sums=new Map();
  for(const {view,geometry,labels} of records){
    if(!pilot.trainViews.includes(view)||labels.length!==3||geometry.length%8||labels.some(a=>a.length!==geometry.length*3/8))throw Error('Unexpected training labels or view');
    const d=Math.sin(radians(view));
    for(let i=0;i<geometry.length/8;i++){
      const addr=geometry.subarray(i*8,i*8+4),owner=addr[0];
      for(const [x,z,w] of corners(addr,n)){
        if(w<=0)continue;
        const id=nodeKey(owner,x,z);
        if(!sums.has(id))sums.set(id,{owner,x,z,stat:new Float64Array(21)});
        const s=sums.get(id).stat;s[0]+=w;s[1]+=w*d;s[2]+=w*d*d;
        for(let light=0;light<3;light++)for(let c=0;c<3;c++){
          const j=3+light*6+2*c,rgb=labels[light][3*i+c];s[j]+=w*rgb;s[j+1]+=w*d*rgb;
        }
      }
    }
  }
  const rows=new Float32Array(sums.size*21);
  let row=0;
  for(const {owner,x,z,stat:s} of sums.values()){
    rows.set([owner,x,z],row);const mean=s[1]/s[0],variance=s[2]/s[0]-mean*mean;
    for(let j=3;j<21;j+=2){
      // A single observed tilt supports a constant radiance; the ridge smoothly
      // shrinks weakly observed directional slopes toward this limit.
      const y=s[j]/s[0],slope=(s[j+1]/s[0]-mean*y)/(Math.max(0,variance)+.0002);
      rows[row+j]=y-mean*slope;rows[row+j+1]=slope;
    }
    row+=21;
  }
  return openModel(rows,n);
}
export function openModel(rows,n=pilot.chartResolution,terms=2){
  if (![2,6].includes(terms))throw Error("Invalid coating response basis");
  const stride=3+9*terms;
  if(!(rows instanceof Float32Array)||!rows.length||rows.length%stride||!rows.every(Number.isFinite))throw Error('Incomplete fitted coefficient buffer');
  const nodes=new Map(),owners=new Map();
  for(let i=0;i<rows.length;i+=stride){
    const [owner,x,z]=rows.subarray(i,i+3),key=nodeKey(owner,x,z);
    if(![owner,x,z].every(Number.isSafeInteger)||owner<0||nodes.has(key))throw Error('Invalid learned chart node');
    const node=rows.subarray(i,i+stride);nodes.set(key,node);
    if(!owners.has(owner))owners.set(owner,[]);owners.get(owner).push(node);
  }
  return {n,rows,nodes,owners,terms};
}
export function queryLocal(model,addr,view,key,audit){
  return queryBasis(model,addr,[1,Math.sin(radians(view))],key,audit);
}
export function queryBasis(model,addr,basis,key,audit){
  const terms=basis.length;
  if(terms!==model.terms)throw Error('Wrong angular basis for chart');
  const lo=key<=0?0:1,t=(key-pilot.trainKeys[lo])/60;
  if(!(t>=0&&t<=1))throw Error('Outside captured light knots');
  const {n}=model,owner=addr[0],rgb=[0,0,0];let sum=0;
  function apply(node,w){
    for(let c=0;c<3;c++){
      const j=3+(lo*3+c)*terms;
      for(let k=0;k<terms;k++)rgb[c]+=w*basis[k]*((1-t)*node[j+k]+t*node[j+3*terms+k]);
    }
    sum+=w;
  }
  for(const [x,z,w] of corners(addr,n)){
    const node=model.nodes.get(nodeKey(owner,x,z));if(node&&w>0)apply(node,w);
  }
  if(!sum){
    const nodes=model.owners.get(owner);
    if(!nodes?.length){if(audit)audit.missing++;return null;}
    let nearest=null,min=Infinity;
    for(const node of nodes){
      let dx=Math.abs((addr[1]+1)*n/2-node[1]),dz=Math.abs((addr[3]+1)*n/2-node[2]);
      if(owner===0){dx=Math.min(dx,n-dx);dz=Math.min(dz,n-dz);}
      const r=dx*dx+dz*dz;if(r<min){min=r;nearest=node;}
    }
    apply(nearest,1);if(audit)audit.nearest++;
  }
  return rgb.map(v=>Math.max(0,v/sum));
}

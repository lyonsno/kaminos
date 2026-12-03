import {corners,openModel,pilot,queryBasis} from './tracked-fit.mjs';

export function angularBasis([x,y,z]){
  if(![x,y,z].every(Number.isFinite)||Math.abs(Math.hypot(x,y,z)-1)>1e-5)throw Error('Expected a unit incoming ray in specimen space');
  return [1,x,z,x*x,x*z,z*z];
}
export function queryCurved(model,address,direction,key,audit){
  return queryBasis(model,address,angularBasis(direction),key,audit);
}
// The statistics contain the 6×6 Gram matrix and nine right-hand sides, one
// per light and RGB channel. Solve all channels together for each chart node.
function solve(stat,terms){
  const width=terms+9;
  const a=new Float64Array(terms*width);
  for(let i=0;i<terms;i++){
    for(let j=0;j<terms;j++)a[i*width+j]=stat[i*15+j]/stat[0];
    if(i>0)a[i*width+i]+=.0002;
    for(let c=0;c<9;c++)a[i*width+terms+c]=stat[i*15+6+c]/stat[0];
  }
  // Positive definite after regularization of all non-constant terms.
  for(let k=0;k<terms;k++){
    const pivot=a[k*width+k];
    if(!(pivot>0))throw Error('Singular angular observations');
    for(let j=k+1;j<width;j++)a[k*width+j]/=pivot;
    for(let i=0;i<terms;i++){
      if(i===k)continue;
      const scale=a[i*width+k];
      for(let j=k+1;j<width;j++)a[i*width+j]-=scale*a[k*width+j];
    }
  }
  const weights=new Float32Array(9*terms);
  for(let c=0;c<9;c++)for(let i=0;i<terms;i++)weights[c*terms+i]=a[i*width+terms+c];
  return weights;
}
export function fitDirections(records,n=pilot.chartResolution,withControl=false){
  const stats=new Map();
  for(const {direction,geometry,labels} of records){
    const b=angularBasis(direction);
    if(!geometry.length||geometry.length%8||labels.length!==3||labels.some(a=>a.length!==3*geometry.length/8))throw Error('Misaligned directional labels');
    const products=b.flatMap(v=>b.map(q=>v*q));
    for(let i=0;i<geometry.length/8;i++){
      const address=geometry.subarray(8*i,8*i+4),owner=address[0];
      if(owner===-1)continue;
      for(const [x,z,w] of corners(address,n)){
        if(w<=0)continue;
        const key=owner+'/'+x+'/'+z;
        let row=stats.get(key);
        if(!row){row={address:[owner,x,z],stat:new Float64Array(90)};stats.set(key,row);}
        const s=row.stat;
        for(let j=0;j<6;j++){
          for(let k=0;k<6;k++)s[j*15+k]+=w*products[j*6+k];
          const weight=w*b[j];for(let l=0;l<3;l++)for(let c=0;c<3;c++)s[j*15+6+3*l+c]+=weight*labels[l][i*3+c];
        }
      }
    }
  }
  function finish(terms){
    const stride=3+9*terms,rows=new Float32Array(stats.size*stride);let i=0;
    for(const {address,stat} of stats.values()){rows.set(address,i);rows.set(solve(stat,terms),i+3);i+=stride;}
    return openModel(rows,n,terms);
  }
  const model=finish(6);if(withControl)model.control=finish(2);
  return model;
}

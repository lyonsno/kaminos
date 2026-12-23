// A partial cell can be missing metal far from a landing. Test only the
// actual clipped outline crossed by a lobe, cached with the static chart.
const outlines=new WeakMap();
export function outline(cell) {
  const contour=cell.contour;
  if(contour.fraction>=1-1e-8)return null;
  if(!outlines.has(contour)){
    const edges=[];
    for(const tri of contour.triangles)for(let i=0;i<3;i++){
      const a=tri[i],b=tri[(i+1)%3];
      if(a.rim && b.rim)edges.push([cell.i+a.u,cell.j+a.v,b.u-a.u,b.v-a.v]);
    }
    outlines.set(contour,edges);
  }
  return outlines.get(contour);
}

export function crosses(edges,u,v,x,z) {
  if(!edges)return false;
  for(const [a,b,du,dv] of edges){
    // A contour endpoint itself carries the measured zero-depth taper,
    // even if the line to the impact runs parallel to that edge.
    if((u===a && v===b) || (u===a+du && v===b+dv))return true;
    const det=x*dv-z*du;
    if(det===0)continue;
    const t=((u-a)*dv-(v-b)*du)/det;
    if(t<0 || t>1)continue;
    const s=((v-b)*x-(u-a)*z)/det;
    if(s>=0 && s<=1)return true;
  }
  return false;
}

// Online, volume-weighted central moments in cell widths.
function include(m,u,v,share){
  const x=m.offsetU??0,z=m.offsetV??0,du=u-x,dv=v-z;
  m.offsetU=x+share*du;
  m.offsetV=z+share*dv;
  m.covUU=(1-share)*((m.covUU??0)+share*du*du);
  m.covUV=(1-share)*((m.covUV??0)+share*du*dv);
  m.covVV=(1-share)*((m.covVV??0)+share*dv*dv);
}

// Keep the ordinary cell summary for the silhouette. Only split optical
// history when averaging a hit with the old centre would cross missing
// metal. Fractions survive a well-mixed cut without rewriting the groups.
export function rememberLanding(cell,u,v,share){
  const edges=cell.thickness>0 && cell.contour && outline(cell);
  if(edges){
    const x=cell.i+.5+u,z=cell.j+.5+v;
    const reachable=m=>(u===m.offsetU && v===m.offsetV) ||
      !crosses(edges,x,z,u-m.offsetU,v-m.offsetV);
    if(!cell.banks && !reachable(cell)){
      const {offsetU,offsetV,covUU,covUV,covVV}=cell;
      cell.banks=[{offsetU,offsetV,covUU,covUV,covVV,fraction:1}];
    }
    if(cell.banks){
      let target=cell.banks.find(reachable);
      if(!target){target={fraction:0};cell.banks.push(target);}
      for(const bank of cell.banks)bank.fraction*=1-share;
      target.fraction+=share;
      include(target,u,v,share/target.fraction);
    }
  }
  include(cell,u,v,share);
}

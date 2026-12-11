// Hydraulically connected air gaps above the actual bank solids. Each exposed
// floor carries its own water and sediment, including floors below an overhang.
import {hillside, middleBed, cutRows} from './strata-source.mjs';

export function bankSolids(history) {
  const {recipe,released,deposit}=history;
  const source=hillside(recipe), cut=new Set(cutRows(source,recipe.reach,recipe.location));
  const ids=deposit.flatMap(body=>body.ids),moved=new Set(ids);
  if(moved.size!==ids.length || new Set(released).size!==released.length || moved.size!==released.length ||
     released.some(id=>!Number.isInteger(id)||!source.slabs[id]||!moved.has(id))) throw Error('Incomplete settled rock inventory');
  const parts=[...source.bench,...source.soil,...source.strips.map((_,row)=>
    middleBed(row,cut.has(row)?recipe.depth:0,recipe.seed)), ...source.slabs.filter(s=>!moved.has(s.id))];
  for(const {ids,origin,pose} of deposit){
    if(!ids.length || origin.length!==3 || !origin.every(Number.isFinite) || pose.length!==7 || !pose.every(Number.isFinite) || Math.abs(Math.hypot(...pose.slice(3))-1)>1e-6)throw Error('Invalid settled rock pose');
    const [tx,ty,tz,a,b,c,d]=pose;
    for(const id of ids){
      const rock=source.slabs[id];
      const vertices=rock.vertices.map(v=>{
        const [x,y,z]=v.map((value,k)=>value-origin[k]);
        const u=2*(b*z-c*y),v2=2*(c*x-a*z),w=2*(a*y-b*x);
        return [x+d*u+b*w-c*v2+tx,y+d*v2+c*u-a*w+ty,z+d*w+a*v2-b*u+tz];
      });
      parts.push({...rock,kind:'fallen',vertices});
    }
  }
  return parts;
}

function prepare(part){
  const pts=part.vertices, xs=pts.map(p=>p[0]),zs=pts.map(p=>p[2]),tri=[];
  for(const f of part.faces)for(let k=1;k+1<f.length;k++){
    const [a,b,c]=[pts[f[0]],pts[f[k]],pts[f[k+1]]];
    const bx=b[0]-a[0],bz=b[2]-a[2],cx=c[0]-a[0],cz=c[2]-a[2],det=bx*cz-bz*cx;
    if(Math.abs(det)>1e-12)tri.push({a,b,c,bx,bz,cx,cz,det});
  }
  return {kind:part.kind,tri,left:Math.min(...xs),right:Math.max(...xs),rear:Math.min(...zs),front:Math.max(...zs)};
}
function section(parts,x,z){
  const spans=[];
  for(const p of parts){
    if(x<p.left-1e-9||x>p.right+1e-9||z<p.rear-1e-9||z>p.front+1e-9)continue;
    let lo=Infinity,hi=-Infinity;
    for(const {a,b,c,bx,bz,cx,cz,det} of p.tri){
      const u=((x-a[0])*cz-(z-a[2])*cx)/det,v=(bx*(z-a[2])-bz*(x-a[0]))/det;
      if(u< -1e-8||v< -1e-8||u+v>1+1e-8)continue;
      const y=a[1]+u*(b[1]-a[1])+v*(c[1]-a[1]);lo=Math.min(lo,y);hi=Math.max(hi,y);
    }
    if(hi-lo>1e-7)spans.push({lo,hi,kind:p.kind,loose:p.kind==='soil'?hi-lo:0});
  }
  spans.sort((a,b)=>a.lo-b.lo);
  const union=[];
  for(const s of spans){
    const prev=union.at(-1);
    if(!prev||s.lo>prev.hi+1e-7)union.push({...s});
    else if(s.hi>prev.hi){prev.hi=s.hi;prev.kind=s.kind;prev.loose=s.loose;}
  }
  return union.map((s,i)=>({height:s.hi,roof:union[i+1]?.lo??Infinity,kind:s.kind,loose:s.loose}));
}
// Split horizontal cells along the projected edges of the displaced solids.
// Both runs can share the union of their edges. Hydraulic widths and storage
// use the resulting physical lengths and areas, even below a ledge.
export function bankWaterGrid(solids,spacing,refinement=solids){
  if(!Number.isFinite(spacing)||spacing<=0||!solids.length)throw Error('A positive cell spacing and bank solids are required');
  const parts=solids.map(prepare),base=parts.filter(p=>p.kind==='bench');
  const domain=base.length?base:parts;
  const x0=spacing*Math.floor(Math.min(...domain.map(p=>p.left))/spacing),z0=spacing*Math.floor(Math.min(...domain.map(p=>p.rear))/spacing);
  const nx=Math.ceil((Math.max(...domain.map(p=>p.right))-x0)/spacing),nz=Math.ceil((Math.max(...domain.map(p=>p.front))-z0)/spacing);
  const bounds=refinement.filter(p=>p.kind==='fallen').map(p=>({...prepare(p),part:p}));
  const joints=[...new Set(refinement.filter(p=>p.kind!=='fallen').flatMap(p=>p.vertices.map(v=>v[2])))];
  const columns=Array.from({length:nx*nz},()=>[]),nodes=[],edges=[],strips=[];
  for(let ix=0;ix<nx;ix++){
    const x=x0+(ix+.5)*spacing,near=bounds.filter(b=>b.left<=x+spacing && b.right>=x-spacing);
    const cuts=[];
    for(let iz=0;iz<=nz;iz++)cuts.push(z0+iz*spacing);
    for(const b of near){
      cuts.push(...joints.filter(z=>z>=b.rear-spacing && z<=b.front+spacing));
      // Catch near-parallel rock faces that expose different widths at each
      // station. A midpoint across a sloping face otherwise overstates its sill.
      for(const f of b.part.faces)for(let i=0;i<f.length;i++){
        const a=b.part.vertices[f[i]],c=b.part.vertices[f[(i+1)%f.length]];
        cuts.push(a[2]);
        for(const station of [x-spacing/2,x,x+spacing/2]){
          if((a[0]-station)*(c[0]-station)>=0)continue;
          cuts.push(a[2]+(station-a[0])/(c[0]-a[0])*(c[2]-a[2]));
        }
      }
    }
    const zs=cuts.filter(z=>z>=z0 && z<=z0+nz*spacing).sort((a,b)=>a-b)
      .filter((z,i,s)=>!i || z-s[i-1]>1e-9);
    const stripe=[];
    for(let j=1;j<zs.length;j++){
      const lo=zs[j-1],hi=zs[j],z=(lo+hi)/2,col=Math.floor((z-z0)/spacing)*nx+ix;
      const layers=section(parts,x,z),ids=layers.map((s,k)=>{
        const id=nodes.length;
        nodes.push({...s,x,z,area:spacing*(hi-lo),column:col,sky:k===layers.length-1});
        columns[col].push(id);return id;
      });
      stripe.push({lo,hi,ids});
    }
    strips.push(stripe);
  }
  function join(one,two,x,z,width,axis){
    if(width<=1e-9||!one.ids.length||!two.ids.length)return;
    const face=section(parts,x,z);
    for(const a of one.ids)for(const b of two.ids)for(const f of face){
      const sill=Math.max(nodes[a].height,nodes[b].height,f.height),roof=Math.min(nodes[a].roof,nodes[b].roof,f.roof);
      if(roof-sill>1e-7)edges.push({a,b,sill,roof,width,axis,length:Math.abs(nodes[a][axis]-nodes[b][axis])});
    }
  }
  function exit(strip,width,axis){
    if(width<=1e-9)return;
    for(const a of strip.ids)edges.push({a,b:-1,sill:nodes[a].height,roof:nodes[a].roof,width,axis,length:nodes[a].area/width});
  }
  for(let ix=0;ix<nx;ix++){
    const st=strips[ix],next=strips[ix+1],x=x0+(ix+.5)*spacing;
    let k=0;
    for(let j=0;j<st.length;j++){
      const a=st[j];if(!a.ids.length)continue;
      if(!j || !st[j-1].ids.length)exit(a,spacing,'z');
      if(j+1<st.length)join(a,st[j+1],x,a.hi,spacing,'z');
      if(!next){exit(a,a.hi-a.lo,'x');continue;}
      while(k<next.length && next[k].hi<=a.lo)k++;
      for(let l=k;l<next.length && next[l].lo<a.hi;l++){
        const b=next[l],lo=Math.max(a.lo,b.lo),hi=Math.min(a.hi,b.hi);
        if(b.ids.length)join(a,b,x+spacing/2,(lo+hi)/2,hi-lo,'x');
        else exit(a,hi-lo,'x');
      }
    }
  }
  return {nx,nz,x0,z0,spacing,nodes,columns,edges};
}

import {imprintSide,remainingCeiling,savedCeiling,pressPlanes} from './coating-contact.mjs';
import {contourSubcell,contourVolume} from './receiver-contour.mjs';
import {landingProfile} from './landing-history.mjs';

// Split a triangle's material between the banks supplying its three knots.
// The integral of a linear depth is proportional to their sum. Inside a
// mixed triangle we approximate the shares as constant during clipping.
function triangleShares(cell,neighbors,pitch,repose) {
  if(cell.sources.length===1){
    const only=[[cell.sources[0].bank,1]];
    return ()=>only;
  }
  const profile=landingProfile(neighbors,pitch,cell,cell.sources,repose);
  const cache=new Map();
  return triangle=>{
    const shares=new Map();
    let total=0;
    for(const p of triangle){
      const rise=p.top-p.base;
      if(!(rise>0))continue;
      if(!cache.has(p)){
        const weights=profile.shares(p.u,p.v);
        let sum=0;
        for(const amount of weights.values())sum+=amount;
        for(const [bank,amount] of weights)weights.set(bank,rise*amount/sum);
        cache.set(p,weights);
      }
      for(const [bank,amount] of cache.get(p)){
        shares.set(bank,(shares.get(bank)??0)+amount);
        total+=amount;
      }
    }
    for(const [bank,amount] of shares)shares.set(bank,amount/total);
    return shares;
  };
}

// Charge each bank once for the fraction of its whole visible deposit
// swept away, including shoulders over surrounding cells. This walk is
// local to cutting strokes. Ordinary fallout needs no attribution maps.
export function measureLandingPress(touched,neighbors,geometry,pitch,repose) {
  const sheets=new Set(),loads=new Map(),edits=new Map();
  for(const {cell,part,result} of touched){
    if(!result.cutMask)continue;
    if(!edits.has(cell))edits.set(cell,[]);
    edits.get(cell)[part]=result;
    result.parts=[];
    for(const {bank,i,j} of cell.sources){
      if(loads.has(bank))continue;
      loads.set(bank,{cell:neighbors(i,j),total:0,cut:0,top:-Infinity});
      for(let z=j-1;z<=j+1;z++)for(let x=i-1;x<=i+1;x++){
        const sheet=neighbors(x,z);
        if(sheet?.nearby)sheets.add(sheet);
      }
    }
  }
  const n=imprintSide;
  for(const cell of sheets){
    const quad=geometry(cell);
    if(!quad.coated)continue;
    const shares=triangleShares(cell,neighbors,pitch,repose);
    for(const triangle of quad.faces){
      const part=triangle.part??0;
      const result=edits.get(cell)?.[part],previous=cell.marks?.[part];
      if(triangle.every(p=>p.top<=p.base))continue;
      const owners=shares(triangle);
      if(!result && !previous){
        const total=contourVolume([triangle],Infinity,n).depth;
        for(const [bank,share] of owners)if(loads.has(bank))loads.get(bank).total+=total*share;
        continue;
      }
      const u=triangle.map(p=>p.u*n),v=triangle.map(p=>p.v*n);
      for(let j=Math.floor(Math.min(...v));j<Math.max(...v);j++)
        for(let i=Math.floor(Math.min(...u));i<Math.max(...u);i++){
          const k=i+j*n,facets=contourSubcell([triangle],i,j,n);
          const prior=remainingCeiling(previous,cell.thickness,k);
          const total=contourVolume(facets,prior,n).depth;
          if(!total)continue;
          const cut=(result?.cutMask & (1<<k))
            ? Math.max(0,total-contourVolume(facets,savedCeiling(result.imprint,k),n).depth) : 0;
          for(const [bank,share] of owners){
            const load=loads.get(bank);
            if(!load)continue;
            load.total+=total*share;
            if(cut>0){
              load.cut+=cut*share;
              load.top=Math.max(load.top,result.cutTop);
              const weights=result.parts[k]??=new Map();
              weights.set(bank,(weights.get(bank)??0)+cut*share);
            }
          }
        }
    }
  }
  const debits=new Map();
  for(const [bank,{cell,total,cut,top}] of loads){
    if(!cut)continue;
    const amount=bank.weight*Math.min(1,cut/total);
    loads.get(bank).perUnit=amount/cut;
    bank.weight-=amount;
    bank.missing+=amount;
    if(!debits.has(cell))debits.set(cell,{removed:0,cutTop:-Infinity});
    const debit=debits.get(cell);
    debit.removed+=amount;
    debit.cutTop=Math.max(debit.cutTop,top);
  }

  const references=new Map();
  for(const {cell,part,result} of touched){
    const old=cell.marks?.[part]?.imprint,imprint=result.imprint;
    imprint.cuts=[];
    for(let k=0;k<n*n;k++){
      if(result.parts?.[k]){
        const paid=new Map(old?.cuts[k]?.paid);
        for(const [bank,share] of result.parts[k]){
          if(bank.weight)paid.set(bank,(paid.get(bank)??0)+share*loads.get(bank).perUnit);
        }
        let depth=0;
        for(const [bank,amount] of paid){
          if(bank.weight>0)depth+=amount;
          else paid.delete(bank);
        }
        if(depth){
          imprint.cuts[k]={paid,depth};
          if(!references.has(cell))references.set(cell,pressPlanes(geometry(cell).faces));
          const planes=references.get(cell);
          const saved=savedCeiling(imprint,k);
          const cuts=Array.isArray(saved) ? saved : [{cap:saved,remaining:1}];
          (imprint.refilledCuts??=[])[k]=cuts.map(c=>c.planes ? c : {...c,planes});
        }
      }else if(old?.cuts[k]){
        // Keep both the original planes and the original refill baseline.
        // pressCell has already interpolated them for the current stroke.
        imprint.cuts[k]=old.cuts[k];
        imprint.ceilings[k]=old.ceilings[k];
        if(imprint.refilledCuts || old.refilledCuts)
          (imprint.refilledCuts??=[])[k]=old.refilledCuts?.[k];
      }
    }
  }
  return debits;
}

// Follow each deposit actually under the landing through its contiguous
// cut. Never relay the grain to a new donor down a chain of overlapping
// deposits. This also makes the footprint independent of frame boundaries.
export function refillLandingPress(cell,k,part,volume,neighbors,area,room,restore) {
  const cut=cell.marks[part]?.imprint.cuts[k];
  if(!cut)return 0;
  const n=imprintSide;
  const group=[{cell,k,cut}],visited=new Set([cut]);
  const owners=new Map();
  let total=0;
  for(let i=0;i<group.length;i++){
    const current=group[i];
    for(const [bank,amount] of current.cut.paid)if(bank.weight>0){
      const owner=neighbors(bank.i,bank.j);
      const requested=amount*area(owner);
      owners.set(owner,(owners.get(owner)??0)+requested);
      total+=requested;
    }
    const x=current.k%n,z=Math.floor(current.k/n);
    function visit(u,v){
      const di=Math.floor(u/n),dj=Math.floor(v/n);
      const next=neighbors(current.cell.i+di,current.cell.j+dj);
      if(!next?.marks)return;
      const index=(v-dj*n)*n+(u-di*n);
      next.marks.forEach(mark=>{
        const candidate=mark?.imprint.cuts[index];
        if(!candidate || visited.has(candidate))return;
        for(const bank of candidate.paid.keys())if(bank.weight && cut.paid.has(bank) && current.cut.paid.has(bank)){
          visited.add(candidate);
          group.push({cell:next,k:index,cut:candidate});
          break;
        }
      });
    }
    visit(x-1,z);visit(x+1,z);visit(x,z-1);visit(x,z+1);
  }
  if(!total)return 0;
  // Replacing a missing part of the old profile restores its original
  // stock, including when the cut lies over a projected shoulder. The
  // uncut envelope stays fixed so another groove cannot sink. Excess ash
  // goes into the new impact distribution at the actual landing site.
  let fraction=Math.min(1,volume/total);
  for(const [owner,amount] of owners)if(amount)fraction=Math.min(fraction,room(owner)/amount);
  if(!fraction)return 0;
  for(const {cut} of group)for(const [bank,amount] of cut.paid)if(bank.weight>0){
    const filled=amount*fraction;
    bank.weight+=filled;
    bank.missing=Math.max(0,bank.missing-filled);
    if(filled<amount)cut.paid.set(bank,amount-filled);
    else cut.paid.delete(bank);
  }
  for(const [owner,amount] of owners)restore(owner,amount*fraction);
  return Math.min(volume,fraction*total);
}

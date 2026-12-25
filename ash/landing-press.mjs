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
    for(const [i,p] of triangle.entries()){
      const rise=p.top-p.base;
      if(!(rise>0))continue;
      if(!cache.has(p)){
        const weights=profile.shares(cell.mesh.triangles[triangle.index][i]);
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
              const sources=(result.imprint.support??=[])[k]??=new Set();
              sources.add(bank);
            }
          }
        }
    }
  }
  const debits=new Map(),pressed=new Set();
  for(const [bank,{cell,total,cut,top}] of loads){
    if(!cut)continue;
    const amount=bank.weight*Math.min(1,cut/total);
    bank.weight-=amount;
    if(bank.live && bank.weight>0)pressed.add(bank);
    if(!debits.has(cell))debits.set(cell,{removed:0,cutTop:-Infinity});
    const debit=debits.get(cell);
    debit.removed+=amount;
    debit.cutTop=Math.max(debit.cutTop,top);
  }

  // Freeze the old distribution once, over exactly the same receiver
  // knots used to draw it. Subsequent presses add into those same knots.
  // A partial press needs the uncut shoulders outside the sole too.
  if(pressed.size)for(const cell of sheets){
    if(!cell.mesh || !cell.sources?.some(l=>pressed.has(l.bank)))continue;
    const profile=landingProfile(neighbors,pitch,cell,cell.sources,repose);
    const seen=new Set();
    for(const tri of cell.mesh.triangles)for(const p of tri)if(!seen.has(p)){
      seen.add(p);
      profile.fix(p,pressed);
    }
  }
  for(const bank of pressed){bank.live=0;delete bank.gain;}

  // Hold the removal at its actual coordinates. The upper bound on a
  // surviving fragment is the sole height plus any new local thickness.
  // A new landing never walks to, or restores, another owner's stock.
  const references=new Map();
  for(const {cell,part,result} of touched){
    const old=cell.marks?.[part]?.imprint,imprint=result.imprint;
    imprint.support??=[];
    for(let k=0;k<n*n;k++){
      const owners=imprint.support[k];
      if(!owners){
        imprint.support[k]=old?.support?.[k];
        continue;
      }
      if(!references.has(cell))references.set(cell,pressPlanes(geometry(cell).faces));
      const planes=references.get(cell);
      const saved=savedCeiling(imprint,k);
      const cuts=Array.isArray(saved) ? saved : [{cap:saved,remaining:1}];
      (imprint.refilledCuts??=[])[k]=cuts.map(c=>c.planes ? c : {...c,planes});
    }
  }
  return debits;
}

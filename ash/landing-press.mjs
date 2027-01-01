import {imprintSide,remainingCeiling,savedCeiling,pressPlanes} from './coating-contact.mjs';
import {contourSubcell,contourVolume} from './receiver-contour.mjs';
import {landingProfile} from './landing-history.mjs';

// Split the visible deposit vertically at the old bed. A sole can
// skim the fresh layer, cut both, or reach just the old shoulder.
// Within each layer we approximate mixed donor shares as constant
// over a triangle, weighted by the contributions at its three knots.
function triangleLayers(cell,neighbors,pitch,repose) {
  if(cell.sources.length===1){
    const bank=cell.sources[0].bank;
    if(!bank.bed || !bank.live){
      const only=[[bank,1]];
      return triangle=>bank.live ? {live:only} : {bed:only,lower:triangle};
    }
  }
  const profile=landingProfile(neighbors,pitch,cell,cell.sources,repose);
  const cache=new Map();
  function knot(p,key){
    if(cache.has(p))return cache.get(p);
    const live=profile.liveShares(key),bed=new Map();
    let depth=0;
    for(const {bank} of cell.sources){
      const amount=bank.bed?.get(key);
      if(amount){bed.set(bank,amount);depth+=amount;}
    }
    const lower=live.size ? {...p,fill:p.base+depth,top:Math.min(p.top,p.base+depth)} : p;
    const point={live,bed,lower};
    cache.set(p,point);
    return point;
  }
  function shares(points,layer){
    const weights=new Map();
    let total=0;
    for(const point of points)for(const [bank,amount] of point[layer]){
      weights.set(bank,(weights.get(bank)??0)+amount);
      total+=amount;
    }
    if(!total)return null;
    for(const [bank,amount] of weights)weights.set(bank,amount/total);
    return weights;
  }
  return triangle=>{
    const points=triangle.map((p,i)=>knot(p,cell.mesh.triangles[triangle.index][i]));
    const live=shares(points,'live'),bed=shares(points,'bed');
    const lower=live && bed ? Object.assign(points.map(p=>p.lower),{index:triangle.index}) : triangle;
    return {live,bed,lower};
  };
}

function measure(triangle,i,j,n,prior,ceiling){
  const facets=i===undefined ? [triangle] : contourSubcell([triangle],i,j,n);
  const total=contourVolume(facets,prior,n).depth;
  const cut=total && ceiling!==undefined ?
    Math.max(0,total-contourVolume(facets,ceiling,n).depth) : 0;
  return {total,cut};
}

// Charge each bank once for the fraction of its whole visible deposit
// swept away, including shoulders over surrounding cells. This walk is
// local to cutting strokes. Ordinary fallout needs no attribution maps.
export function measureLandingPress(touched,neighbors,geometry,pitch,repose,pack) {
  const sheets=new Set(),loads=new Map(),edits=new Map();
  for(const {cell,part,result} of touched){
    if(!result.cutMask)continue;
    if(!edits.has(cell))edits.set(cell,[]);
    edits.get(cell)[part]=result;
    for(const {bank,i,j} of cell.sources){
      if(loads.has(bank))continue;
      loads.set(bank,{cell:neighbors(i,j),live:{total:0,cut:0,load:0},bed:{total:0,cut:0,load:0},top:-Infinity});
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
    const layers=triangleLayers(cell,neighbors,pitch,repose);
    for(const triangle of quad.faces){
      const part=triangle.part??0;
      const result=edits.get(cell)?.[part],previous=cell.marks?.[part];
      if(triangle.every(p=>p.top<=p.base))continue;
      const {live,bed,lower}=layers(triangle);
      function account(i,j){
        const k=i===undefined ? 0 : i+j*n;
        const prior=previous ? remainingCeiling(previous,cell.thickness,k) : Infinity;
        const ceiling=result?.cutMask & (1<<k) ? savedCeiling(result.imprint,k) : undefined;
        const all=measure(triangle,i,j,n,prior,ceiling);
        if(!all.total)return;
        function charge(owners,layer,total,cut){
          for(const [bank,share] of owners){
            const load=loads.get(bank);
            if(!load)continue;
            load[layer].total+=total*share;
            if(cut>0){
              load[layer].cut+=cut*share;
              // A cut on the shoulder belongs to the contributing bank,
              // but its pressure comes from the sole at the cut.
              load[layer].load+=cut*share*(result.rates?.[k]??0);
              load.top=Math.max(load.top,result.cutTop);
              const sources=(result.imprint.support??=[])[k]??=new Set();
              sources.add(bank);
            }
          }
        }
        if(bed){
          const old=live ? measure(lower,i,j,n,prior,ceiling) : all;
          const total=Math.min(all.total,old.total),cut=Math.min(all.cut,old.cut);
          charge(bed,'bed',total,cut);
          if(live)charge(live,'live',all.total-total,all.cut-cut);
        }else if(live)charge(live,'live',all.total,all.cut);
      }
      if(!result && !previous){
        account();
        continue;
      }
      const u=triangle.map(p=>p.u*n),v=triangle.map(p=>p.v*n);
      for(let j=Math.floor(Math.min(...v));j<Math.max(...v);j++)
        for(let i=Math.floor(Math.min(...u));i<Math.max(...u);i++)account(i,j);
    }
  }
  const debits=new Map(),pressed=new Set(),retired=new Set();
  const fraction=layer=>layer.total ? Math.min(1,layer.cut/layer.total) : 0;
  for(const [bank,{cell,live,bed,top}] of loads){
    const fixed=bank.fixed;
    const oldCut=fixed*fraction(bed),freshCut=bank.live*fraction(live);
    if(!oldCut && !freshCut)continue;
    // Closed pore volume follows the layer supplying the cut. A remote
    // loose trace cannot absorb the load on an already compacted bed.
    const old=pack(cell,fixed,oldCut,bank.bedClosed,bed.cut ? Math.min(1,bed.load/bed.cut) : 0);
    const fresh=pack(cell,bank.live,freshCut,bank.liveClosed,live.cut ? Math.min(1,live.load/live.cut) : 0);
    bank.fixed=fixed-oldCut;
    if(fixed && !bank.fixed){
      // A distant fresh deposit may still be growing in this bank.
      // Retire the old shape independently, including its press history.
      retired.add(bank);
      delete bank.bed;
      bank.bedClosed=0;
    }else bank.bedClosed=Math.max(0,bank.bedClosed+old.collapsed-old.carried);
    if(freshCut){
      const left=bank.live-freshCut;
      if(left){
        bank.fixed+=left;
        bank.bedClosed+=Math.max(0,bank.liveClosed+fresh.collapsed-fresh.carried);
        pressed.add(bank);
      }
      if(!left)delete bank.gain;
      bank.liveClosed=0;
      bank.live=0;
    }
    bank.weight=bank.fixed+bank.live;
    if(!debits.has(cell))debits.set(cell,{removed:0,cutTop:-Infinity,collapsed:0,carried:0});
    const debit=debits.get(cell);
    debit.removed+=oldCut+freshCut;
    debit.collapsed+=old.collapsed+fresh.collapsed;
    debit.carried+=old.carried+fresh.carried;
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
  for(const bank of pressed)delete bank.gain;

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
  // A shoulder can be cut on a different sheet from its source. Drop
  // the optical trace along with the physical ceiling wherever the last
  // owner ran out. Do this before a later press can reuse its storage.
  function retireSamples(imprint,cutMask){
    let changed=false;
    for(const [k,owners] of imprint.support.entries()){
      if(!owners)continue;
      for(const bank of owners){
        if(!bank.fixed || (retired.has(bank) && !(cutMask & (1<<k))))owners.delete(bank);
      }
      if(owners.size)continue;
      changed=true;
      delete imprint.support[k];
      delete imprint.refilledCuts?.[k];
      imprint.ceilings[k]=Infinity;
      imprint.worked[k]=imprint.relief[k]=0;
      if(imprint.shear)imprint.shear[2*k]=imprint.shear[2*k+1]=0;
    }
    return changed && !imprint.support.some(Boolean) && !imprint.worked.some(Boolean);
  }
  for(const cell of sheets){
    cell.marks?.forEach((mark,part)=>{
      if(mark && !edits.get(cell)?.[part] && retireSamples(mark.imprint,0))cell.marks[part]=null;
    });
  }
  for(const {result} of touched)result.expired=retireSamples(result.imprint,result.cutMask);
  return debits;
}

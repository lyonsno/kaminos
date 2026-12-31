// An entry stores an integral over depth in one skin texel. Amounts are
// in units of one skin depth, before the receiver's optical saturation.
// Only worked material needs storage. Layers may share immutable tails.
// Local rubbing also organizes the surface in place. A detached grain
// carries all its work. Its old arrangement does not cross that boundary.
export function put(under,at,depth,work,x,z,inPlace=work){
  if(!work)return under;
  const bottom=at-depth;
  if(under && under.at===at && under.bottom===bottom){
    inPlace+=under.inPlace;work+=under.work;x+=under.x;z+=under.z;
    under=under.under;
  }
  return {at,bottom,work,x,z,inPlace,under};
}

export function fraction(layer,cut){
  return cut>=layer.at ? 0 : cut<=layer.bottom ? 1 : (layer.at-cut)/(layer.at-layer.bottom);
}

// An empty probe cannot keep even the deep end of a tapered arrival.
// The same overlap is debited on the donor and credited on the packet.
// A press also shortens the retained column. Slope cuts rebase the
// local surface to the new common plane without compressing the column.
export function take(stock,plane,cut,after,compression=1,out,index,scale,empty=false){
  if(!stock || (!empty && cut===plane && after===plane && compression===1))return stock;
  let next,tail;
  for(let layer=stock;layer;layer=layer.under){
    const moved=empty ? 1 : fraction(layer,cut);
    if(out && moved){
      const gain=moved*scale;
      out[index+1]+=gain*layer.work;
      out[index+2]+=gain*layer.x;
      out[index+3]+=gain*layer.z;
    }
    if(moved===1)continue;
    const keep=1-moved;
    const left={at:after+(Math.min(layer.at,cut)-cut)*compression,
      bottom:after+(layer.bottom-cut)*compression,
      work:layer.work*keep,inPlace:layer.inPlace*keep,x:layer.x*keep,z:layer.z*keep};
    if(tail)tail.under=left;
    else next=left;
    tail=left;
  }
  return next;
}

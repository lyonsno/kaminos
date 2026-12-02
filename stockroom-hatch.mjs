// Rectangles and retained plank stock use dock-local x/z, in metres.
export const hatchEdges = ['west', 'east', 'north', 'south'];
export const plankTint = i => .85 + (i % 5) * .035;
const validRect = r => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[0] < r[2] && r[1] < r[3];
export function checkedHatches(values = []) {
  if (!Array.isArray(values)) throw Error('Expected dock hatches');
  const ids = new Set();
  const occupied=[];
  return values.map(({id, rect, edge, angle, stock}) => {
    if (typeof id !== 'string' || !id || ids.has(id) || !validRect(rect) ||
        !(edge === null || hatchEdges.includes(edge)) || !Number.isFinite(angle) ||
        angle < 0 || angle > Math.PI / 2 || (edge === null && angle !== 0) ||
        !Array.isArray(stock) || !stock.length || !stock.every(p => validRect(p.rect) && Number.isFinite(p.tint))) throw Error('Invalid dock hatch');
    if(occupied.some(r=>intersection(r,rect)) || stock.some(p=>
      p.rect[0]<-1e-7 || p.rect[1]<-1e-7 || p.rect[2]>rect[2]-rect[0]+1e-7 ||
      p.rect[3]>rect[3]-rect[1]+1e-7 || p.tint<=0))throw Error('Invalid cut plank footprint');
    occupied.push(rect);
    ids.add(id);
    return structuredClone({id, rect, edge, angle, stock});
  });
}
const bounds = ({position:[x,,z],size:[w,,d]}) => [x-w/2,z-d/2,x+w/2,z+d/2];
function intersection(a,b) {
  const r=[Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])];
  return validRect(r) ? r : null;
}
function piece(source,r,id) {
  return {...source,id,size:[r[2]-r[0],source.size[1],r[3]-r[1]],
    position:[(r[0]+r[2])/2,source.position[1],(r[1]+r[3])/2]};
}
function trim(items,r) {
  return items.flatMap(item => {
    const b=bounds(item), cut=intersection(b,r);
    if (!cut) return [item];
    const [l,n,h,s]=cut;
    return [[b[0],b[1],l,b[3]],[h,b[1],b[2],b[3]],[l,b[1],h,n],[l,s,h,b[3]]]
      .filter(validRect).map((box,i)=>piece(item,box,item.id+'/'+i));
  });
}
export function hatchStock(boards,rect,others) {
  if (!validRect(rect) || rect[2]-rect[0]<=.08 || rect[3]-rect[1]<=.08) throw Error('Drag a larger opening');
  if (others.some(h=>intersection(h.rect,rect))) throw Error('Leave space between openings');
  const stock=[];
  let lastZ=rect[1];
  const strips = boards.map((b,i)=>({r:intersection(bounds(b),rect),tint:plankTint(i)})).filter(b=>b.r).sort((a,b)=>a.r[1]-b.r[1]);
  for (const {r,tint} of strips) {
    if (r[0]>rect[0]+1e-6 || r[2]<rect[2]-1e-6 || r[1]-lastZ>.012001) throw Error('Keep the whole opening on the deck');
    lastZ=Math.max(lastZ,r[3]);
    stock.push({rect:r.map((v,i)=>v-rect[i%2]),tint});
  }
  if (!stock.length || rect[3]-lastZ>.012001) throw Error('Keep the whole opening on the deck');
  return stock;
}
export function cutDeck(plan,hatches){
  if (!hatches.length) return {...plan,hatches:[]};
  let boards=plan.boards.map((b,i)=>({...b,tint:plankTint(i)})),edges=plan.edges;
  for(const h of hatches){boards=trim(boards,h.rect);edges=trim(edges,h.rect);}
  return {...plan,boards,edges,hatches:hatches.map(h=>({...h,pieces:h.stock}))};
}
export function hingeFrame([x,z,X,Z],edge) {
  // Local +X points into the leaf; local +Z is the axle.
  if(edge==='west')return {x,z:(z+Z)/2,yaw:0,reach:X-x,length:Z-z};
  if(edge==='east')return {x:X,z:(z+Z)/2,yaw:Math.PI,reach:X-x,length:Z-z};
  if(edge==='north')return {x:(x+X)/2,z,yaw:-Math.PI/2,reach:Z-z,length:X-x};
  if(edge==='south')return {x:(x+X)/2,z:Z,yaw:Math.PI/2,reach:Z-z,length:X-x};
  throw Error('Pick a hatch edge');
}

// Render blocks share a draw with dense indices. Only changed or shifted
// spans have to reach the GPU.
import {Box3,BufferGeometry,BufferAttribute,Sphere} from '../lib/three.core.js';

export function queueUpload(attribute,first,end) {
  if(end<=first)return;
  // A culled draw may miss several uploads. Keep the union of touched
  // spans until Three consumes them, including edits arriving out of order.
  const ranges=attribute.updateRanges;
  let lo=0,hi=ranges.length;
  while(lo<hi){
    const k=(lo+hi)>>>1,r=ranges[k];
    if(r.start+r.count<first)lo=k+1;else hi=k;
  }
  let i=lo;
  while(i<ranges.length && ranges[i].start<=end){
    const r=ranges[i++];
    first=Math.min(first,r.start);
    end=Math.max(end,r.start+r.count);
  }
  ranges.splice(lo,i-lo,{start:first,count:end-first});
  attribute.needsUpdate=true;
}

function capacity(required,old) {
  return Math.max(required,old*2);
}

function allocate(example,vertices,indices,use32) {
  const result=new BufferGeometry();
  for(const [name,attr] of Object.entries(example.attributes)){
    const array=new attr.array.constructor(vertices*attr.itemSize);
    result.setAttribute(name,new BufferAttribute(array,attr.itemSize,attr.normalized));
  }
  result.setIndex(new BufferAttribute(use32 ? new Uint32Array(indices) : new Uint16Array(indices),1));
  return result;
}

// Retained spans can move in either direction when several deposits change
// topology in one tick. Copy left-moving spans first and right-moving spans
// back-to-front so a write never destroys an unread span.
function moveSpans(target,source,spans,offset,count,n) {
  function move(row) {
    const from=row.old[offset]*n, to=row[offset]*n, length=row[count]*n;
    if(target===source)target.copyWithin(to,from,from+length);
    else target.set(source.subarray(from,from+length),to);
  }
  if(source!==target){for(const row of spans)move(row);return;}
  for(const row of spans)if(row[offset]<row.old[offset])move(row);
  for(let i=spans.length-1;i>=0;i--)if(spans[i][offset]>spans[i].old[offset])move(spans[i]);
}

function sameAttributes(a,b) {
  const names=Object.keys(a.attributes);
  return names.length===Object.keys(b.attributes).length && names.every(name=>b.hasAttribute(name));
}

function sameLayout(target,span,block) {
  return span && block && span.vertexCount===block.attributes.position.count && span.indexCount===block.index.count &&
    sameAttributes(target,block);
}

// A new center can leave the entire grid unchanged. Compare the two CPU
// arrays before copying, including signed zero. Coverage is four bytes
// per vertex, so keep the ends on WebGPU word boundaries.
export function copyFloorRange(attr,start,source) {
  const dest=attr.array;
  let lo=0,hi=source.length;
  while(lo<hi && Object.is(dest[start+lo],source[lo]))lo++;
  if(lo===hi)return;
  while(hi>lo+1 && Object.is(dest[start+hi-1],source[hi-1]))hi--;
  const word=4/dest.BYTES_PER_ELEMENT;
  lo=Math.floor(lo/word)*word;
  hi=Math.ceil(hi/word)*word;
  dest.set(source.subarray(lo,hi),start+lo);
  queueUpload(attr,start+lo,start+hi);
}

function overwriteBlock(target,span,block,batchFloor) {
  for(const [name,source] of Object.entries(block.attributes)){
    const attr=target.attributes[name],start=span.vertex*attr.itemSize;
    if(batchFloor)copyFloorRange(attr,start,source.array);
    else {
      attr.array.set(source.array,start);
      queueUpload(attr,start,start+source.array.length);
    }
  }
  const index=target.index,local=block.index.array;
  let changed=false;
  for(let i=0;i<span.indexCount;i++){
    const value=span.vertex+local[i];
    if(index.array[span.index+i]!==value){index.array[span.index+i]=value;changed=true;}
  }
  if(changed)queueUpload(index,span.index,span.index+span.indexCount);
  span.cells=block.userData.cells;
  span.sphere=block.boundingSphere;
  target.boundingSphere.union(span.sphere);
  if(target.boundingBox){
    block.computeBoundingBox();
    target.boundingBox.union(block.boundingBox);
  }
}

// A landing on a settled sheet usually changes only heights, normals and
// coverage. Prove the local triangles stayed put before touching the draw.
// A cut or a changed fan can have the same vertex count but different indices.
export function overwriteCoatingRegion(target,span,patch,bounds) {
  const cells=patch.userData.cells;
  // A shoulder can recede from an otherwise occupied block. A patch
  // containing only surviving cells cannot overwrite the old triangles.
  for(const cell of span.cells.keys()){
    if(cell.i>=bounds.x0 && cell.i<bounds.x1 && cell.j>=bounds.z0 && cell.j<bounds.z1 &&
       !cells.has(cell))return false;
  }
  for(const [cell,source] of cells){
    const dest=span.cells.get(cell);
    if(!dest || dest.vertexCount!==source.vertexCount || dest.indexCount!==source.indexCount)return false;
    const delta=span.vertex+dest.vertex-source.vertex;
    for(let i=0;i<source.indexCount;i++)
      if(target.index.array[span.index+dest.index+i]!==patch.index.array[source.index+i]+delta)return false;
  }
  for(const [name,attr] of Object.entries(target.attributes)){
    const data=patch.attributes[name].array, n=attr.itemSize;
    for(const [cell,source] of cells){
      const start=(span.vertex+span.cells.get(cell).vertex)*n;
      attr.array.set(data.subarray(source.vertex*n,(source.vertex+source.vertexCount)*n),start);
      queueUpload(attr,start,start+source.vertexCount*n);
    }
  }
  span.sphere.union(patch.boundingSphere);
  target.boundingSphere.union(patch.boundingSphere);
  if(target.boundingBox){patch.computeBoundingBox();target.boundingBox.union(patch.boundingBox);}
  return true;
}

// Floor tiles add and remove center vertices as narrow ridges form. Share
// the spare capacity across the tiles on allocation. Later, keep each
// address unless it overlaps the preceding tile or crowds out the suffix.
// Keeping key order also keeps in-place moves safe in both directions.
function spaceFloorVertices(rows,spare,replace) {
  let end=0;
  for(let i=0;i<rows.length;i++){
    const row=rows[i],packed=row.vertex;
    const preferred=replace || !row.old ? packed+Math.floor(spare*i/rows.length) : row.old.vertex;
    row.vertex=Math.max(end,Math.min(preferred,packed+spare));
    row.span.vertex=row.vertex;
    end=row.vertex+row.vertexCount;
  }
  return end;
}

// Bounds requested by the scene must skip unused slots, just as the
// draw indices and the union of live tile spheres do.
function computeFloorBox() {
  const positions=this.attributes.position.array,box=new Box3();
  this.boundingBox??=new Box3();
  this.boundingBox.makeEmpty();
  for(const {vertex,vertexCount} of this.userData.coatingSpans.values()){
    this.boundingBox.union(box.setFromArray(positions.subarray(3*vertex,3*(vertex+vertexCount))));
  }
}

export function updateCoatingDraw(previous,changes,{batchFloor=false}={}) {
  const oldRows=previous?.userData.coatingSpans??new Map();
  if(previous && [...changes].every(([key,block])=>sameLayout(previous,oldRows.get(key),block))){
    for(const [key,block] of changes)overwriteBlock(previous,oldRows.get(key),block,batchFloor);
    return previous;
  }
  const live=new Set(oldRows.keys());
  for(const [key,block] of changes){if(block)live.add(key);else live.delete(key);}
  if(!live.size)return null;
  const rows=[],spans=new Map(),retained=[];
  let vertices=0,indices=0;
  for(const key of [...live].sort((a,b)=>a-b)){
    const old=oldRows.get(key),block=changes.get(key);
    const vertexCount=block?.attributes.position.count??old.vertexCount;
    const indexCount=block?.index.count??old.indexCount;
    const row={vertex:vertices,index:indices,vertexCount,indexCount,cells:block?.userData.cells??old?.cells,sphere:block?.boundingSphere??old.sphere};
    spans.set(key,row);
    const move={...row,span:row,old,block};
    rows.push(move);
    if(!block)retained.push(move);
    vertices+=vertexCount;indices+=indexCount;
  }
  const example=rows.find(r=>r.block)?.block??previous;
  const oldVertexCapacity=previous ? previous.attributes.position.array.length/3 : 0;
  const oldIndexCapacity=previous?.index.array.length??0;
  const vertexCapacity=oldVertexCapacity>=vertices ? oldVertexCapacity : capacity(vertices,oldVertexCapacity);
  const indexCapacity=oldIndexCapacity>=indices ? oldIndexCapacity : capacity(indices,oldIndexCapacity);
  const use32=vertexCapacity>=65535 || previous?.index.array instanceof Uint32Array;
  const replace=!previous || vertexCapacity!==oldVertexCapacity || indexCapacity!==oldIndexCapacity ||
    !sameAttributes(previous,example);
  if(batchFloor)vertices=spaceFloorVertices(rows,vertexCapacity-vertices,replace);
  const result=replace ? allocate(example,vertexCapacity,indexCapacity,use32) : previous;
  for(const [name,attr] of Object.entries(result.attributes)){
    const n=attr.itemSize,source=previous?.getAttribute(name);
    if(source)moveSpans(attr.array,source.array,retained,'vertex','vertexCount',n);
    for(const row of rows){
      if(row.block && batchFloor && !replace){
        copyFloorRange(attr,row.vertex*n,row.block.getAttribute(name).array);
        continue;
      }
      if(row.block)attr.array.set(row.block.getAttribute(name).array,row.vertex*n);
      if(!replace && (row.block || row.vertex!==row.old.vertex))queueUpload(attr,row.vertex*n,(row.vertex+row.vertexCount)*n);
    }
    attr.count=vertices;
  }
  const index=result.index;
  if(previous)moveSpans(index.array,previous.index.array,retained,'index','indexCount',1);
  for(const row of rows){
    if(row.block){
      const local=row.block.index.array;
      for(let k=0;k<row.indexCount;k++)index.array[row.index+k]=row.vertex+local[k];
    } else if(row.vertex!==row.old.vertex){
      const delta=row.vertex-row.old.vertex;
      for(let k=row.index;k<row.index+row.indexCount;k++)index.array[k]+=delta;
    }
    if(!replace && (row.block || row.index!==row.old.index || row.vertex!==row.old.vertex)){
      queueUpload(index,row.index,row.index+row.indexCount);
    }
  }
  index.count=indices;
  result.setDrawRange(0,indices);
  result.boundingSphere=new Sphere();
  for(const row of rows)result.boundingSphere.union(row.sphere);
  result.userData.coatingSpans=spans;
  if(batchFloor)result.computeBoundingBox=computeFloorBox;
  if(result.boundingBox)result.computeBoundingBox();
  return result;
}

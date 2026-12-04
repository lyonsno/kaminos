export const CLAY_LINK_KIND = 4;
export const CLAY_LINKS_PER_OWNER = 4;

export function readClayBonds({clay,clayStart,linkWords}){
 if(!clay)return [];
 const ids=new Uint32Array(linkWords.buffer,linkWords.byteOffset,linkWords.length);
 const bonds=[];
 for(let base=clayStart*16;base<linkWords.length;base+=16){
  if(ids[base+5]!==CLAY_LINK_KIND||ids[base+6]!==1)continue;
  bonds.push({a:ids[base],b:ids[base+1],rest:linkWords[base+13],damage:linkWords[base+14]});
 }
 return bonds;
}

// One center entry per represented body. Buckets contain linked lists, so
// neither dense cells nor bodies leaving the domain silently drop contacts.
export function volumeSpatialConfig(model,packed){
 const radius=Math.max(...model.bodies.map((_,i)=>packed.body[i*40+32]));
 if(!Number.isFinite(radius)||radius<=0)throw Error('Spatial contact needs bounded rock volumes');
 const width=Math.fround(2*radius*(1+1e-6));
 const origin=[...model.config.origin],span=model.config.dimensions.map(v=>v*model.config.cell);
 if(model.ground){
  const g=model.ground;
  let low=origin[1],high=low+span[1];
  for(const y of g.heights){low=Math.min(low,y-radius);high=Math.max(high,y+radius);}
  for(const body of model.bodies){high=Math.max(high,body.position[1]+radius);}
  origin[0]=g.x0-radius;origin[1]=low;origin[2]=g.z0-radius;
  span[0]=(g.n-1)*g.dx+2*radius;span[1]=high-low;span[2]=(g.n-1)*g.dz+2*radius;
 }
 const dimensions=span.map(v=>Math.max(1,Math.ceil(v/width)));
 const bytes=new ArrayBuffer(32),f=new Float32Array(bytes),u=new Uint32Array(bytes);f.set([...origin,width]);u.set([...dimensions,model.bodies.length],4);
 return{width,radius,dimensions,cellCount:dimensions.reduce((n,v)=>n*v,1),uniform:new Uint8Array(bytes)};
}

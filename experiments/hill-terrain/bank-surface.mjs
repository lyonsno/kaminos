// Each height represents a finite column. At a broken edge the exposed lower
// column owns its full half-cell; drawing a diagonal to the intact cell's
// centre would insert a triangle into the newly detached slab.
export function bankSurface(g,scar){
 const n=2*g.n-1,heights=new Float32Array(n*n),slope=-Math.tan(Math.PI/15);
 for(let z=0;z<n;z++)for(let x=0;x<n;x++){
  const i=(z>>1)*g.n+(x>>1),right=x&1,down=z&1;
  const j=i+right,k=i+down*g.n,l=k+right;
  // Barycentric centre of the same two triangles used by the ground shader.
  let h=.5*(g.heights[j]+g.heights[k]);
  if(scar[i]||scar[j]||scar[k]||scar[l]){
   const step=slope*g.dx*.5*right;
   h=Math.min(g.heights[i]+step,g.heights[k]+step,g.heights[j]-step,g.heights[l]-step);
  }
  heights[z*n+x]=h;
 }
 return {n,dx:g.dx*.5,dz:g.dz*.5,x0:g.x0,z0:g.z0,heights};
}

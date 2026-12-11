import {recipe,sample} from './spray-cure.mjs';
export function drawSection(canvas,surface,path){
  const scale=canvas.ownerDocument.defaultView.devicePixelRatio||1;
  const w=Math.round((canvas.clientWidth||240)*scale),h=Math.round(66*scale);
  canvas.width=w;canvas.height=h;
  const c=canvas.getContext('2d'),dist=[0];
  for(let i=1;i<path.length;i++)dist.push(dist[i-1]+Math.hypot(path[i][0]-path[i-1][0],path[i][1]-path[i-1][1]));
  const readings=[];let i=1;
  for(let x=0;x<w;x++){
    const d=x/(w-1)*dist.at(-1);
    while(i<dist.length-1&&dist[i]<d)i++;
    const t=(d-dist[i-1])/(dist[i]-dist[i-1])||0;
    const a=path[i-1],b=path[i]??a;
    readings.push(sample(surface,a.map((v,k)=>v+(b[k]-v)*t)));
  }
  let lo=-10,hi=recipe.primer;
  for(const r of readings){lo=Math.min(lo,r.enamel+recipe.primer-r.cut-3);hi=Math.max(hi,r.enamel+recipe.primer);}
  const y=v=>h*(hi+2-v)/(hi+2-lo);
  c.fillStyle='#20252a';c.fillRect(0,0,w,h);
  readings.forEach((r,x)=>{
    const outer=r.enamel+recipe.primer,top=outer-r.cut;
    for(const [base,ceiling,col] of [[lo,Math.min(top,0),'#8299a5'],[0,Math.min(top,recipe.primer),'#ca7453'],[recipe.primer,top,'#37a39a']]){
      if(ceiling<=base)continue;
      c.fillStyle=col;c.fillRect(x,y(ceiling),1,y(base)-y(ceiling)+.5);
    }
    c.fillStyle='#cddad7';c.fillRect(x,y(outer),1,scale);
  });
}

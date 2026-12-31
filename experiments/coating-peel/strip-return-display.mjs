import {Matrix4,Vector3} from '../../lib/three.core.js';
import {rays,measureBand,selectBand,entire,profile,radius} from './strip-return.mjs';

const colors=['#4ff0da','#ff9958'];
const columns=profile.length,rows=2*radius+1;
const savedRays=rays();
const vec=([x,y,z])=>new Vector3(x,y,z);
const signed=y=>(y>0?'+':'')+(1000*y).toFixed(1);

// Project actual second hits into the current inspection camera. Keep the
// receiving rays fixed to the marked exposure, even when looking from behind.
function project(overlay,frame,result,receivers,region){
  const {camera,canvas}=frame;
  const box=canvas.getBoundingClientRect(),w=Math.round(box.width),h=Math.round(box.height);
  if(w<=0||h<=0){overlay.hidden=true;overlay.viewKey=null;return;}
  const vp=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const key=[box.left,box.top,w,h,...vp.elements].join();
  if(overlay.viewKey===key)return;
  overlay.viewKey=key;
  overlay.style.left=box.left+'px';overlay.style.top=box.top+'px';
  overlay.width=w;overlay.height=h;overlay.hidden=false;
  const ctx=overlay.getContext('2d');
  const point=p=>{
    const v=vec(p).applyMatrix4(vp);
    if(v.z<0||v.z>1)return null;
    return [(v.x+1)*w/2,(1-v.y)*h/2];
  };
  const dots=result.points.map(p=>[point(p.position),p]);
  // Fixed display gain. A fading footprint must also fade in this overlay.
  ctx.globalCompositeOperation='lighter';
  for(const [size,gain] of [[9,100],[3,1800]]){
    for(const [pos,p] of dots){
      if(!pos)continue;
      ctx.fillStyle=colors[p.group];ctx.globalAlpha=Math.min(1,p.value*gain);
      ctx.fillRect(pos[0]-size/2,pos[1]-size/2,size,size);
    }
  }
  ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
  const row=(radius+region.offset)*columns;
  for(const [k,side] of [[region.start,-1],[region.end-1,1]]){
    const at=point(receivers[row+k].position);
    if(!at)continue;
    const [x,y]=at;
    ctx.beginPath();ctx.arc(x,y,7,side>0?-1.2:Math.PI-1.2,side>0?1.2:Math.PI+1.2);
    ctx.strokeStyle='#0a1525';ctx.lineWidth=4;ctx.stroke();
    ctx.strokeStyle='#fff';ctx.lineWidth=1.6;ctx.stroke();
  }
}

function drawBand(canvas,{signal},region){
  const ctx=canvas.getContext('2d'),im=ctx.createImageData(columns,rows);
  for(let i=0;i<columns*rows;i++){
    const a=signal[0][i],b=signal[1][i],v=(1-Math.exp(-18*(a+b)))/Math.max(1e-10,a+b);
    im.data.set([9+v*(70*a+246*b),15+v*(225*a+138*b),25+v*(193*a+54*b),255],i*4);
  }
  ctx.putImageData(im,0,0);
  ctx.fillStyle='#fff';
  for(const x of [region.start,region.end-1]){
    ctx.fillRect(x,0,1,radius+region.offset-1);
    ctx.fillRect(x,radius+region.offset+2,1,radius-region.offset-1);
  }
}

export function mountStripReturn({document,panel,change}){
  function add(tag,parent,text,cls){
    const el=document.createElement(tag);
    if(text)el.textContent=text;
    if(cls)el.className=cls;
    parent.append(el);return el;
  }
  const toggle=add('label',panel,'','strip-probe-switch');
  const enable=add('input',toggle);enable.type='checkbox';
  toggle.append(' Follow third line');
  enable.onchange=()=>change({follow:enable.checked,...(enable.checked?{mode:'teacher'}:{})});
  const card=add('section',panel,'','strip-probe');
  const header=add('header',card,'Second bounce');
  const samples=add('span',header);
  const note=add('div',card,'','strip-probe-note');
  const inside=add('div',card);inside.hidden=true;
  const band=add('canvas',inside);
  band.width=columns;band.height=rows;
  band.setAttribute('aria-label','Second reflection, left to right. Drag to inspect a segment.');
  const label=add('div',inside,'','strip-probe-label');
  const table=add('div',inside,'','strip-probe-table');
  for(const name of ['Source','Light','Contrast','Steel'])add('small',table,name);
  const fields=['Near cut','Far bend'].map((name,k)=>{
    add('b',table,name).style.color=colors[k];
    return [add('span',table),add('span',table),add('span',table)];
  });
  const parts=add('div',inside,'','strip-probe-note');
  const actions=add('div',card,'','strip-probe-actions');
  const restore=add('button',actions,'Whole line');
  restore.onclick=()=>change({region:entire});
  const reset=add('button',actions,'Original light');
  reset.onclick=()=>change({azimuth:18,elevation:39});
  const details=add('details',card);
  add('summary',details,'Reading the paths');
  add('p',details,'White brackets mark the original camera rays on the panel. Drag across the straightened strip to isolate part of the line. Drag vertically to check nearby rows.');
  add('p',details,'Colored dots show where the strip reflected before it reached the brackets. They show through the panel as you orbit. Teal and orange divide the 6.4 mm sheet at its midpoint. At the original light, teal marks the cut on the flat part of the sheet. Orange marks the raised bend.');
  add('p',details,'Light is the mean returned luminance. Contrast subtracts the average four rows above and below. Both use linear units × 1,000. Steel is the share of each source’s light reflected by exposed steel. Only the strip at hit two is counted. The scene includes the sky and later hits.');
  const overlay=add('canvas',document.body,'','strip-probe-overlay');
  overlay.setAttribute('aria-hidden','true');overlay.hidden=true;
  function select(e){
    const b=band.getBoundingClientRect();
    const col=Math.floor((e.clientX-b.left)*columns/b.width);
    const offset=Math.max(4-radius,Math.min(radius-4,Math.floor((e.clientY-b.top)*rows/b.height)-radius));
    const start=Math.max(0,Math.min(columns-25,col-12));
    change({region:{start,end:start+25,offset}});
  }
  band.onpointerdown=e=>{band.setPointerCapture(e.pointerId);select(e);};
  band.onpointermove=e=>{if(band.hasPointerCapture(e.pointerId))select(e);};

  let state,packet,receivers,queries,result,pending,geometry,live,lastKey='',epoch=0,disposed=false;
  function clear(text){
    epoch++;lastKey='';queries=packet=receivers=result=geometry=null;
    samples.textContent='';inside.hidden=overlay.hidden=true;note.textContent=text;
  }
  function present(){
    result=selectBand(packet,state.region);
    const {light,contrast,layers}=result,total=light[0]+light[1];
    inside.hidden=false;inside.inert=false;overlay.viewKey=null;
    samples.textContent=result.samples+' spp';
    // Keep the measured light explicit while the next readback is in flight.
    inside.dataset.light=state.azimuth+'° / '+state.elevation+'°';
    note.textContent='Pinned view · Drag on the band to sample';
    drawBand(band,result,state.region);
    const {start,end,offset}=state.region;
    label.textContent=(end-start===columns?'Whole line':`Columns ${start+1}–${end}`)+(offset?' · row '+(offset>0?'+':'')+offset:' · original row');
    fields.forEach(([a,b,c],k)=>{
      a.textContent=(light[k]*1000).toFixed(1);b.textContent=signed(contrast[k]);
      c.textContent=light[k]>0?Math.round(100*result.byLayer[k][0]/light[k])+'%':'—';
    });
    parts.textContent=total>0?['Steel','Primer','Enamel'].map((v,k)=>v+' '+Math.round(100*layers[k]/total)+'%').join(' · '):'No returned light';
    if(live)project(overlay,live,result,receivers,state.region);
  }
  async function measure({engine,root},token){
    if(!receivers){
      const pose=root.matrixWorld.clone();
      const origin=vec(savedRays[0].origin).applyMatrix4(pose).toArray();
      queries=savedRays.map(q=>({pixel:q.pixel,origin,direction:vec(q.direction).transformDirection(pose).toArray()}));
      const hits=await engine.firstHits(queries);
      if(token!==epoch)return;
      if(!hits.every(h=>h?.materialIndex===2))throw Error('The measured band has left the enamel');
      receivers=hits;
    }
    const next=await engine.secondLight(queries,{samples:128});
    if(token!==epoch||geometry!==engine.sourceTriangles)return;
    packet=measureBand(next);present();
  }
  return {
    sync(next){
      const active=next.follow&&next.mode==='teacher';
      const key=active?[next.azimuth,next.elevation].join():'';
      card.hidden=!next.follow;enable.checked=next.follow;
      const previous=state;state=next;
      if(!active)clear('Choose Four-bounce teacher to follow the line');
      else if(key!==lastKey){
        epoch++;packet=result=null;overlay.hidden=true;
        inside.inert=true;
        note.textContent=inside.hidden?'Tracing the strip…':'Updating · last light '+inside.dataset.light;
      }
      lastKey=key;
      if(packet&&previous?.region!==next.region)present();
    },
    frame(frame){
      if(disposed||!state?.follow||state.mode!=='teacher')return;
      live=frame;
      if(!frame){if(geometry)clear('Waiting for the visible teacher');return;}
      if(geometry!==frame.engine.sourceTriangles){
        clear('Tracing the strip…');geometry=frame.engine.sourceTriangles;
        lastKey=[state.azimuth,state.elevation].join();
      }
      if(result){project(overlay,frame,result,receivers,state.region);return;}
      if(pending||!lastKey)return;
      const token=epoch;
      pending=measure(frame,token).catch(e=>{
        if(epoch===token){clear('Trace unavailable · '+e.message);geometry=frame.engine.sourceTriangles;}
      }).finally(()=>{pending=null;});
    },
    read(){
      if(!result)return {active:!card.hidden,status:note.textContent};
      const {light,contrast,layers,byLayer,samples}=result;
      return {active:true,status:'measured',azimuth:state.azimuth,elevation:state.elevation,samples,light,contrast,layers,byLayer,
        region:state.region,sourceCount:result.points.length,view:'original registered rays',order:['near','far']};
    },
    dispose(){disposed=true;clear('Closed');overlay.remove();}
  };
}

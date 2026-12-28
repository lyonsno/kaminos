// Live cutaway on one registered Workbench plane. Illustration coordinates
// follow the projected mass points. Only the ruler translates with the view.
import {abdomen,lung,frame,tendons,pads} from './body.mjs';

export const width=1440, height=1240;
const cream='#fff0ce', cyan='#71edda', pink='#ff8c79', gold='#ffc46c';
const ink='#0b2026', dim='#99b2b3', grid='#254147';
const floor=824, unit=160;
const mix=(a,b,t)=>[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];
const add=([x,y],dx,dy)=>[x+dx,y+dy];
const signed=(v,d=2)=>(v<-.5*10**-d?'−':'+')+Math.abs(v).toFixed(d);

export function paint(c,s,trace) {
  const follow=Math.sign(s.travel)*Math.max(0,Math.abs(s.travel)-.22);
  const X=x=>width/2+(x-follow)*unit;
  const points=s.points.map(p=>[X(p.x),floor-p.y*unit]);
  const path=ids=>ids.map(i=>points[i]);
  const gradient=(y,z,colors)=>{
    const g=c.createLinearGradient(0,y,0,z);
    colors.forEach((color,i)=>g.addColorStop(i/(colors.length-1),color));
    return g;
  };
  function line(ps,color,w=2,dash=[]) {
    c.beginPath();c.moveTo(...ps[0]);
    for(const p of ps.slice(1)) c.lineTo(...p);
    c.strokeStyle=color;c.lineWidth=w;c.setLineDash(dash);c.stroke();c.setLineDash([]);
  }
  function dot([x,y],r,fill,edge=null,w=2,ry=r) {
    c.beginPath();c.ellipse(x,y,r,ry,0,0,2*Math.PI);
    c.fillStyle=fill;c.fill();
    if(edge){c.strokeStyle=edge;c.lineWidth=w;c.stroke();}
  }
  function text(str,x,y,size,color=cream,align='left',font='mono') {
    c.font=font==='mono'?'500 '+size+'px Menlo, monospace':font==='title'?'italic bold '+size+'px Georgia,serif':'600 '+size+'px system-ui';
    c.textAlign=align;c.fillStyle=color;
    c.fillText(str,x,y);
  }
  function arc(a,b,control,color,w) {
    c.beginPath();c.moveTo(...a);c.quadraticCurveTo(...control,...b);
    c.strokeStyle=color;c.lineWidth=w;c.stroke();
  }
  function loop(ps,fill,edge,w) {
    c.beginPath();c.moveTo(...ps[0]);
    for (const p of ps.slice(1)) c.lineTo(...p);
    c.closePath();c.fillStyle=fill;c.fill();
    if(edge){c.strokeStyle=edge;c.lineWidth=w;c.stroke();}
  }
  function local(a,b,fn) {
    c.save();c.translate(...a);c.rotate(Math.atan2(b[1]-a[1],b[0]-a[0]));
    fn(Math.hypot(b[1]-a[1],b[0]-a[0]));c.restore();
  }
  c.save();c.lineJoin='round';c.lineCap='round';
  c.fillStyle=gradient(0,height,['#10282f','#0c2028','#0c2028','#0e242a']);c.fillRect(0,0,width,height);
  const start=Math.floor(follow-5),end=Math.ceil(follow+5);
  for(let i=start;i<=end;i++) {
    const x=X(i);
    line([[x,188],[x,floor]],'#18333b',1.5);
    for (let y=floor-unit;y>190;y-=unit) {
      line([[x-6,y],[x+6,y]],'#38535a',2);
      line([[x,y-6],[x,y+6]],'#38535a',2);
    }
  }
  for(let y=floor-unit;y>190;y-=unit) line([[0,y],[width,y]],'#19353d',1.5);
  line([[54,165],[1386,165]],'#436168',2);
  text('Hector',52,111,86,cream,'left','title');
  dot([398,94],9,s.playing?cyan:gold);
  text(s.playing?'LIVE':'HELD',420,102,24,s.playing?cyan:gold);
  const meter=(x,label,value,col)=>{
    text(label,x,69,22,dim);
    text(value,x,124,42,col,'left','sans');
  };
  meter(540,'LUNG GAS',(100*s.gas/s.capacity).toFixed(1)+'%',cyan);
  meter(824,'AIR DEBT',(100*s.debt).toFixed(1)+'%',s.debt>.045?pink:cream);
  meter(1100,'TRAVEL',signed(s.travel)+' u',gold);

  // The ground is fixed in world coordinates. Ticks reveal slip even
  // when the cutaway follows a long crawl.
  line([[0,floor+5],[width,floor+5]],'#829e9b',4);
  for(let i=start*10;i<=end*10;i++) {
    const x=X(i/10);
    line([[x,floor+8],[x,floor+(i%10===0?35:i%5===0?25:17)]],i===0?gold:'#638384',2);
    if(i%10===0 && x>25 && x<width-25) text(String(i/10),x,floor+65,23,i===0?gold:dim,'center');
  }
  for(const [i,[a,b]] of pads.entries()) {
    const col=i===0?gold:cyan, active=s.activation[i?'front':'rear']>.1;
    const ankle=points[i?12:8], toe=points[a], tip=points[b];
    const color=active?gold:'#88afa7';
    for(const p of [toe,tip]) {
      line([ankle,add(p,0,-14)],ink,48);
      line([ankle,add(p,0,-14)],color,35);
      line([ankle,add(p,0,-14)],'#264948',23,[4,9]);
    }
    local(toe,tip,len=>{
      const a=[-11,-15],b=[len+11,-15];
      line([a,b],ink,37);
      line([a,b],active?gold:'#83b5ae',27);
      line([add(a,3,-6),add(b,-3,-6)],cream,4);
      for(let x=0;x<len;x+=18) line([[x,-11],[x+4,-4]],ink,4);
    });
    for (const id of [a,b]) {
      const p=points[id],load=s.points[id].load;
      if (load>0) line([add(p,-load*1.5,3),add(p,load*1.5,3)],active?gold:cream,8);
    }
    const foot=s.feet[i], mode=!foot.load?'AIR':foot.slip>.05?'SLIP':active?'GRIP':'REST';
    const x=i===0?72:784;
    text(i?'FRONT':'REAR',x,964,23,col);
    text(mode,x+105,964,23,active?gold:cream);
    text('load '+foot.load.toFixed(1)+'   slip '+foot.slip.toFixed(1),x+207,964,22,dim);
  }

  const outline=path([21,0,1,2,3,4,5,6,20,13,12,11,10,9,8,7,21]);
  line(outline,ink,66);line(outline,'#dfcaa1',43);
  // Individual flexible ribs are tied to the ventral and dorsal skin.
  function chamber(ids,colors,high,ribs) {
    c.save();
    loop(path(ids),gradient(315,floor,colors),high,9);
    c.clip();
    for(const [i,j] of ribs) {
      const a=points[i],b=points[j];
      for(let t=-.42;t<.6;t+=.17) {
        const top=add(a,unit*t,0),bottom=add(b,unit*t,0);
        const ctrl=add(mix(top,bottom,.5),i<3?-60:60,10);
        arc(top,bottom,ctrl,high+'30',10);
        arc(top,bottom,add(ctrl,10,0),high+'48',2);
      }
      for(let k=1;k<9;k++){
        const pt=mix(a,b,k/9);
        dot(add(pt,i<3?-32:32,0),k%3?3:6,high+'7a');
      }
    }
    const edges=path([...ids,ids[0]]);
    line(edges,'#11232970',49);
    line(edges,high+'a0',13);
    c.restore();
  }
  chamber(abdomen,['#f9884a','#c75a2e','#7d3b29'],gold,[[0,7],[1,8],[2,9],[3,10]]);
  chamber(lung,['#16b6ab','#118f90','#064454'],cyan,[[3,10],[4,11],[5,12],[6,13]]);

  function tendon(t,i) {
    const f=s.cables[i].force, signal=s.activation[t.name], a=points[t.a], b=points[t.b];
    const color=t.name==='pinch'?pink:t.name.startsWith('lift')?cyan:cream;
    if (signal>.02) {
      line([a,b],ink,15);
      line([a,b],f>.05?color:'#759c9e',7+Math.min(6,f/12),f>.05?[]:[8,12]);
      dot(a,10,color,ink,3);dot(b,10,color,ink,3);
    } else if (s.wires || ['liftA','liftB','pinch'].includes(t.name)) {
      line([a,b],color+(s.wires?'bd':'82'),s.wires?4:3,f>.05?[]:[7,11]);
    }
  }
  if(s.wires) for (const {a,b} of frame) line(path([a,b]),'#e7faf988',3);
  tendons.forEach((t,i)=>{if(t.name!=='breath')tendon(t,i);});

  const sternum=path([3,14,15,10]);
  line(sternum,ink,39);
  line(sternum,'#be4950',30);
  line(sternum,pink,21);
  line(sternum,cream,16,[3,13]);
  for (const p of sternum) dot(p,14,pink,ink,4);
  // Articulated plates sit on each link of the spine.
  for(let i=0;i<6;i++) {
    const col=(i===3||i===4)&&s.height<0?pink:cream;
    local(points[i],points[i+1],len=>{
      line([[0,0],[len,0]],ink,49);
      line([[0,0],[len,0]],'#9e8a69',34);
      const count=Math.max(1,Math.round(len/56));
      for(let j=0;j<count;j++) {
        const l=j*len/count+4,r=(j+1)*len/count-4;
        loop([[l,-11],[l+6,-25],[r-4,-25],[r,-12],[r-5,11],[l+6,11]],col,ink,3);
        line([[l+9,4],[r-10,4]],'#c8a77c',5);
      }
    });
  }
  for (const [i,p] of points.entries()) {
    if (i<=13 || s.wires) {
      dot(p,i<7?19:13,ink,cream,4);
      dot(p,i<7?9:5,i===4?pink:cream);
    }
  }

  // The eye, feelers and airway are attached to the head triangle.
  const chin=mix(points[6],points[13],.5);
  local(chin,points[20],len=>{
    for(const [i,tip] of [[0,[len-22,-140]],[1,[len+47,-116]]]) {
      const base=[len-27,-55], control=[len-35+i*26,-128];
      arc(base,tip,control,ink,15);arc(base,tip,control,cream,7);dot(tip,12,i?pink:gold,ink,4);
    }
    dot([len-24,-24],70,cream,ink,7,77);
    dot([len-6,-40],41,'#fffaf0',ink,6);
    dot([len+6,-40],24,ink);
    dot([len+13,-49],7,'#ffffff');
    dot([len-47,0],14,pink,null,0,8);
    arc([len-12,15],[len+21,15],[len+5,28],ink,6);
    const wind=s.flow/s.capacity;
    if(Math.abs(wind)>.002) {
      const x=len+54, reach=34+Math.min(46,Math.abs(wind)*450);
      const mid=wind>0?x:x+reach,dir=wind>0?1:-1;
      line([[x,10],[x+reach,10]],cyan,6);
      line([[mid+dir*14,-2],[mid,10],[mid+dir*14,22]],cyan,6);
    }
  });

  function label(name,x,y,anchor,color) {
    text(name,x,y,25,color,'center');
    line([[x,y+13],[x,y+36],anchor],color+'ce',2.5);
    dot(anchor,6,color,ink,2);
  }
  label('ABDOMEN',255,240,mix(points[1],points[8],.38),gold);
  label('DIAPHRAGM',615,240,mix(points[3],points[14],.62),pink);
  label('THORAX',1178,240,mix(points[5],points[12],.42),cyan);

  line([[54,1004],[1386,1004]],'#436168',2);
  text('AIRFLOW',60,1065,22,dim);
  text(signed(100*s.flow/s.capacity,1)+' %/s',60,1120,36,cyan,'left','sans');
  text('P / P₀   '+s.pressure.toFixed(3),60,1170,22,dim);
  const left=410,right=1374,top=1080,bottom=1195;
  text('LUNG GAS',left,1057,22,dim);
  text('8 s',right,1057,22,dim,'right');
  const lo=Math.min(.94,...trace),hi=Math.max(1.1,...trace);
  const y=v=>bottom-(bottom-top)*(v-lo)/(hi-lo);
  for(let i=0;i<=8;i++) {
    const x=left+(right-left)*i/8;
    line([[x,top],[x,bottom]],grid,2);
  }
  line([[left,y(1)],[right,y(1)]],'#567776',2,[7,10]);
  const wave=trace.map((gas,i)=>[right-(trace.length-1-i)*(right-left)/s.hz,y(gas)]);
  if(wave.length>1) {
    loop([[wave[0][0],bottom],...wave,[right,bottom]],gradient(top,bottom,['#5cebdc44','#5cebdc00']));
    line(wave,cyan,5);dot(wave.at(-1),7,cyan,ink,2);
  }
  c.strokeStyle='#0b2027';c.lineWidth=10;c.strokeRect(0,0,width,height);
  c.restore();
}

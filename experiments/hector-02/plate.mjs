import {abdomen,thorax,shape} from './body.mjs';
import {trials} from './feasibility.mjs';
import {task} from './task.mjs';

export const width=1440,height=1240;
const cream='#fff0ce',cyan='#74f3df',pink='#ff9382',gold='#ffc76a';
const ink='#08212a',dim='#b3cccb',grid='#34535b',floor=922;
const mix=(a,b,t)=>a.map((x,i)=>x+t*(b[i]-x));
const pct=x=>Math.round(100*x)+'%';
const f=x=>x.toFixed(2);

export function paint(c,s,[first=[],second=[]]=[]) {
  c.save();c.lineCap='round';c.lineJoin='round';
  const bg=c.createLinearGradient(0,0,0,height);
  bg.addColorStop(0,'#102b33');bg.addColorStop(.72,'#081f2a');bg.addColorStop(1,'#102b33');
  c.fillStyle=bg;c.fillRect(0,0,width,height);
  function line(ps,color,w=2,dash=[]) {
    c.strokeStyle=color;c.lineWidth=w;c.setLineDash(dash);
    c.beginPath();for(const p of ps) c.lineTo(...p);c.stroke();c.setLineDash([]);
  }
  function dot([x,y],r,color,edge,w=2) {
    c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=color;c.fill();
    if(edge) {c.lineWidth=w;c.strokeStyle=edge;c.stroke();}
  }
  function text(value,x,y,size=26,color=cream,align='left',font='mono') {
    c.textAlign=align;c.fillStyle=color;
    c.font=font==='title'?'italic bold '+size+'px Georgia,serif':
      font==='mono'?'500 '+size+'px Menlo,monospace':'600 '+size+'px system-ui';
    c.fillText(value,x,y);
  }
  function loop(ps,fill,edge,w) {
    c.beginPath();for (const p of ps)c.lineTo(...p);c.closePath();
    c.fillStyle=fill;c.fill();c.strokeStyle=edge;c.lineWidth=w;c.stroke();
  }

  text('Hector',42,92,84,cream,'left','title');
  text('02',361,64,38,gold);
  const title=s.failure?'SOLVER STOP':s.sandbox?trials[s.sandbox].toUpperCase():s.demo?'STEP & FALL':s.stance==='high'?'HIND FEET':'FOUR PADS';
  text(title,482,54,27,s.failure?pink:cyan);
  text((s.playing?'LIVE  ':'HOLD  ')+f(s.tick/task.hz)+' s',482,101,32);
  const reserve=s.reserve/s.capacity,gasColor=reserve<.25?pink:cyan;
  text('RESERVE',845,54,25,dim);
  text(pct(reserve),845,103,41,gasColor,'left','sans');
  line([[963,89],[1103,89]],grid,17);
  if(reserve>0)line([[963,89],[963+140*reserve,89]],gasColor,17);
  text('BREATHS',1190,54,25,dim);
  text(String(s.cycles),1190,103,41,cream,'left','sans');
  text('CPU',1397,99,23,dim,'right');
  line([[44,139],[1396,139]],grid);

  const bounds=body=>{
    const xs=Object.values(body.nodes).map(p=>p.x),ys=Object.values(body.nodes).map(p=>p.y);
    return {lo:Math.min(...xs)-.16,hi:Math.max(...xs)+.16,ceiling:Math.max(...ys)+.18};
  };
  const fit=(body,w)=>{
    const b=bounds(body);
    return Math.min((w-80)/(b.hi-b.lo), (floor-211)/Math.max(b.ceiling,body.stance==='high'||(body.sandbox&&body.sandbox!=='crawl')?2.2:1.12));
  };
  const twin=!!s.reference,panel=twin?720:1440;
  const scale=Math.min(fit(s,panel),twin?fit(s.reference,panel):Infinity);
  if(twin) {
    draw(s.reference,first,0,'A   ORIGINAL');
    line([[720,159],[720,1207]],grid);
  }
  draw(s,second,twin?720:0,twin?'B   EDITABLE':'');
  c.restore();

  function draw(body,history,left,label) {
    c.save();c.translate(left,0);c.beginPath();c.rect(0,145,panel,1095);c.clip();
    const n=body.nodes,b=bounds(body),u=scale;
    // An unchanging ruler in the single-step diagnostic until the specimen
    // reaches the edge. In split view both animals use the same scale.
    const target=body.sandbox?body.com.x+.23:body.stance==='low'?.45:.47;
    const center=Math.min(b.lo+(panel/2-40)/u,Math.max(b.hi-(panel/2-40)/u,target));
    const X=x=>panel/2+(x-center)*u, Y=y=>floor-y*u;
    const pt=({x,y})=>[X(x),Y(y)],p=id=>pt(n[id]),path=ids=>ids.map(p);
    const start=Math.floor((center-panel/2/u)*2),stop=Math.ceil((center+panel/2/u)*2);
    for(let i=start;i<=stop;i++) {
      const x=X(i/2);
      line([[x,215],[x,floor]],'#1e3942',1.4);
      for(let y=floor-u/2;y>232;y-=u/2) {
        line([[x-5,y],[x+5,y]],grid);line([[x,y-5],[x,y+5]],grid);
      }
      line([[x,floor],[x,floor+15]],i?dim:gold,3);
      for(let j=1;j<5;j++)line([[x+j*u/10,floor],[x+j*u/10,floor+7]],dim,1.5);
      if(x>36&&x<panel-35 && i%2===0) text(i/2+'',x,floor+47,23,i?dim:gold,'center');
    }
    line([[0,floor],[panel,floor]],dim,3);
    if(label) {
      text(label,42,191,26,left?gold:cyan);
      text(pct(body.reserve/body.capacity)+' reserve',panel-42,191,25,dim,'right');
    } else {
      text('L',45,193,29,gold);text('LEFT',83,192,25,dim);
      text('R',195,193,29,cyan);text('RIGHT',232,192,25,dim);
      text('CENTER OF MASS',panel-45,192,25,pink,'right');
      dot([panel-289,183],10,pink);
    }
    const joint=(a,r,color)=>{
      dot(a,r,cream,ink,4);dot(a,.54*r,ink);dot(a,.29*r,color);
    };
    const bone=(a,z,r,color)=>{
      const axis=[a,z];
      line(axis,ink,r+7);line(axis,color,r);line(axis,'#16343b',r*.53);
      line([mix(a,z,.22),mix(a,z,.78)],color,r*.16);
    };
    function limbs(side,color) {
      const near=side==='left',point=id=>p(side+id);
      const bar=(a,z,r)=>bone(a,z,r*u*(near?.81:1.36),color);
      const ankle=point('Ankle'),knee=point('Knee'),wrist=point('Wrist'),elbow=point('Elbow'),shoulder=point('Slide');
      bar(p('D0'),knee,.068);bar(knee,ankle,.052);
      bar(shoulder,elbow,.049);bar(elbow,wrist,.04);
      for(const [a,ids,r] of [[ankle,['Heel','Toe'],.025],[wrist,['Palm','Tip'],.02]]) {
        const ends=ids.map(point);
        loop([a,...ends],'#21404a',color,.011*u);
        line(ends,ink,r*u*2+5);line(ends,color,2*r*u);
        for(let i=1;i<7;i++)dot(mix(...ends,i/7),.005*u,ink);
      }
      for(const a of [ankle,knee,shoulder,wrist,elbow])joint(a,.035*u,color);
    }
    limbs('right',cyan);
    function cavity(ids,lo,hi,edge) {
      const ps=path(ids),g=c.createLinearGradient(0,Math.min(...ps.map(p=>p[1])),0,Math.max(...ps.map(p=>p[1])));
      g.addColorStop(0,lo);g.addColorStop(1,hi);
      loop(ps,g,ink,12);line([...ps,ps[0]],edge,5);
    }
    cavity(abdomen,'#fcbd69','#a54b2c',gold);
    cavity(thorax,'#5ce7c4','#126976',cyan);
    for (const [a,z,b,d] of [['D2','F0','D4','F1'],['D4','F1','D6','F2']]) {
      for(const t of [.33,.66]) {
        const from=mix(p(a),p(b),t),to=mix(p(z),p(d),t);
        line([from,to],'#e1fff746',.016*u);
        line([from,to],'#f6fff674',.005*u,[1,.025*u]);
      }
      line(path([b,d]),'#c6f8df',.016*u);
    }
    line(path(['D2','F0']),'#c6f8df',.014*u);
    line(path(['A','M','F0']),ink,.04*u);line(path(['A','M','F0']),pink,.026*u);
    dot(p('M'),.018*u,pink,ink,3);
    for (const [a,z] of [['P','D0'],['D6','N'],['N','H']]) bone(p(a),p(z),u*.065,cream);
    for(let i=0;i<6;i++) {
      const a=p('D'+i),z=p('D'+(i+1));
      line([a,z],ink,.075*u);line([a,z],cream,.053*u);
      line([mix(a,z,.24),mix(a,z,.76)],'#bac8b2',.024*u);
      joint(a,.034*u,i<2?gold:cyan);
    }
    joint(p('D6'),.035*u,cyan);
    for(const id of ['A','F0']) dot(p(id),.015*u,pink,ink,2);
    line(path(['D6','yoke']),cream,.018*u);
    limbs('left',gold);joint(p('D0'),.049*u,gold);
    const head=p('H'),r=u*shape.head;
    c.save();c.translate(...head);c.scale(r,r);
    c.rotate(Math.atan2(n.N.y-n.H.y,n.H.x-n.N.x)+(body.sandbox?Math.min(Math.PI/2,Math.max(0,body.q[2])):body.stance==='high'?Math.PI/2:0));
    for(const [x,y,col] of [[-.34,-1.36,gold],[.4,-1.27,pink]]) {
      line([[0,-.73],[x,y]],cream,.07);dot([x,y],.14,col,ink,.05);
    }
    dot([0,0],1,cream,ink,.1);dot([.28,-.13],.56,'#bee8e2',ink,.062);
    dot([.44,-.12],.31,ink);dot([.53,-.25],.098,cream);
    dot([-.42,.28],.13,pink);
    c.beginPath();c.arc(.27,.3,.3,.42,2.39);c.lineWidth=.066;c.strokeStyle=ink;c.stroke();
    c.restore();
    for(const contact of body.contacts) {
      const x=p(contact.name)[0],color=contact.pad?.startsWith('left')?gold:contact.pad?cyan:pink;
      line([[x-14,floor],[x+14,floor]],color,9);
      const y=floor-16-100*contact.normal*task.hz/shape.timeScale;
      line([[x,floor],[x,y]],color,5);line([[x-7,y+11],[x,y],[x+7,y+11]],color,4);
    }
    const m=pt(body.com);
    if(history.length) line(history.map(pt),pink,4,[3,9]);
    line([m,[m[0],floor]],pink,2.4,[5,8]);
    dot(m,13,ink,cream,3);dot(m,7,pink);
    line([[m[0]-10,floor],[m[0]+10,floor]],pink,6);
    line([[36,991],[panel-36,991]],grid);
    const {loads}=body,values=[loads.leftFoot,loads.rightFoot,loads.leftHand+loads.rightHand,loads.other];
    text('LOAD  /  Mg',42,1035,24,dim);
    for(const [i,name] of ['L FOOT','R FOOT','HANDS','BODY'].entries()) {
      const y=1075+i*41,color=[gold,cyan,cream,pink][i],value=values[i];
      text(name,42,y,23,color);
      line([[166,y-8],[321,y-8]],grid,13);
      if(value>0)line([[166,y-8],[166+155*Math.min(1,value),y-8]],color,13);
      text(f(value),431,y,23,cream,'right');
    }
    const x=twin?477:539,span=twin?195:402;
    text(twin?'P / AREA':'PRESSURE  /  AREA',x,1035,24,dim);
    const area=body.dead/task.deadSpace;
    const coord=s=>[x+span*(.5+(s.area/area-1)*8),1130-1200*(s.pressure-1)];
    c.save();c.beginPath();c.rect(x,1053,span,152);c.clip();
    line([[x,1130],[x+span,1130]],grid,2,[5,5]);line([[x+span/2,1053],[x+span/2,1205]],grid);
    if(history.length)line(history.map(coord),cyan,4);
    dot(coord(body),8,cream);
    c.restore();
    if(!twin) {
      for(const [i,[name,v,color]] of [
        ['LUNG P/P₀',body.pressure.toFixed(3),cyan],['WORK',f(body.work)+' MgL',cream],
        ['EFFORT',f(body.effort)+' s',cream],['STRENGTH',pct(body.strength),gold],
      ].entries()) {
        text(name,1036,1050+49*i,24,dim);text(v,1393,1050+49*i,26,color,'right');
      }
    }
    c.restore();
  }
}

import {abdomen,thorax,shape} from './body.mjs';
import {drivesFor} from './chest.mjs';
import {task} from './task.mjs';
import {reaches} from './feasibility.mjs';

const cream='#fff1d0',cyan='#57ead8',pink='#ff8c87',gold='#ffc268';
const ink='#061c26',dim='#9bbfc1';
const mix=(a,b,t)=>a.map((x,i)=>x+t*(b[i]-x));
const side=id=>id.startsWith('left')?'left':id.startsWith('right')?'right':null;
const tint=id=>side(id)==='left'?gold:side(id)==='right'?cyan:cream;
const matches=(id,choice)=>choice==='both'||!side(id)||choice===side(id);
const delta=(p,q)=>Math.hypot(p[0]-q[0],p[1]-q[1]);
const axis=(a,b)=>{const r=delta(a,b)||1;return [(b[0]-a[0])/r,(b[1]-a[1])/r];};
const offset=(p,n,x)=>p.map((v,i)=>v+x*n[i]);
const perp=([x,y])=>[-y,x];
const clip=x=>Math.min(1,Math.max(0,x));
const guides={
  Hip:['D0','Knee'],Knee:['Knee','Ankle'],Ankle:['Ankle','Toe'],
  Shoulder:['Slide','Elbow'],Elbow:['Elbow','Wrist'],
  lumbar:['D0','D2'],thorax:['D2','D6'],neck:['D6','H'],
};

// Guide pairs have constant moment arms in the solver. Their two painted
// paths identify the opposing drives, not anatomical cable lengths.
function strand(nodes,d,i,unit) {
  const name=d.name;
  if(d.path){
    const points=d.path.map(k=>nodes[k]);
    const handle=name==='diaphragm'?nodes.M:mix(points[0],points[1],.6);
    return {name,i,points,handle};
  }
  const s=side(name)??'',key=name.slice(s.length,-1);
  const [a,b]=guides[key].map(k=>nodes[k==='D0'?k:s+k]);
  const norm=perp(axis(a,b)),dir=Math.sign(d.r);
  const gap=(s==='right'?.064:.045)*unit;
  const points=[mix(a,b,.02),offset(mix(a,b,.32),norm,gap*dir),
    offset(mix(a,b,.64),norm,gap*dir),mix(a,b,.9)];
  return {name,i,points,handle:mix(points[1],points[2],.5)};
}

export function section(s,width,height,last=null,seconds=0) {
  const bodies=s.reference?[s.reference,s]:[s],span=width/bodies.length;
  const pts=bodies.flatMap(b=>[...Object.values(b.nodes),...b.pulls]);
  const lo=Math.min(...pts.map(p=>p.x)),hi=Math.max(...pts.map(p=>p.x));
  const roof=Math.max(1.09,...pts.map(p=>p.y))+.215;
  const floor=height-(width<670?149:119);
  const top=width<670?133:105;
  const goal=Math.max(1,Math.min((floor-top)/roof,(span-54)/(hi-lo+.42)));
  const center=(lo+hi)/2;
  // Follow one world even when one animal is far behind. Zoom out more
  // quickly than we zoom in so the antennae clear the toolbar during a rise.
  const follow=(a,b,k)=>a+(b-a)*(-Math.expm1(-seconds*k));
  const x=last?follow(last.x,center,6):center;
  const unit=last?follow(last.unit,goal,goal<last.unit?15:3):goal;
  const panes=bodies.map((body,i)=>{
    const left=i*span;
    const point=p=>[left+span/2+(p.x-x)*unit,floor-p.y*unit];
    const nodes=Object.fromEntries(Object.entries(body.nodes).map(([k,p])=>[k,point(p)]));
    return {left,span,floor,unit,point,nodes,body,lane:i===0&&s.reference?'A':'B',
      strands:drivesFor(body).map((d,j)=>strand(nodes,d,j,unit))};
  });
  return {width,height,panes,unit,x};
}

const grabs=['H','B','leftToe','leftHeel','leftPalm','leftTip','leftAnkle','leftKnee','leftSlide',
  'leftElbow','leftWrist','rightToe','rightHeel','rightPalm','rightTip','rightAnkle','rightKnee',
  'rightSlide','rightElbow','rightWrist','D0','D1','D2','D3','D4','D5','D6','F0','F1','F2','N','V','P'];
function distanceToSegment(p,a,b) {
  const dir=axis(a,b),len=delta(a,b);
  return delta(p,offset(a,dir,Math.max(0,Math.min(len,(p[0]-a[0])*dir[0]+(p[1]-a[1])*dir[1]))));
}
export function pick(view,x,y,mode,choice='both') {
  const pane=view.panes.find(p=>x>=p.left&&x<p.left+p.span);
  if(!pane)return null;
  const point=[x,y],{lane,nodes,unit,strands}=pane;
  let dist=Infinity,hit=null;
  const offer=(value,radius,d)=>{if(d<dist&&d<=radius){dist=d;hit={lane,...value};}};
  if(mode==='drive'){
    // Prefer visible handles where the chest paths cross.
    for(const {name,handle} of strands)if(matches(name,choice))
      offer({drive:name},11,delta(point,handle));
    if(hit)return hit;
    for(const {name,points} of strands)if(matches(name,choice))
      for(let i=1;i<points.length;i++)offer({drive:name},10,distanceToSegment(point,points[i-1],points[i]));
  }else{
    for(const node of grabs)if(matches(node,choice))
      offer({node},Math.max(15,unit*(node==='H'?.14:node==='B'?.116:.06)),delta(point,nodes[node]));
    for(const key of ['left','right'])if(matches(key,choice)){
      for(const [a,b] of [['Heel','Toe'],['Palm','Tip']]){
        const p=nodes[key+a],q=nodes[key+b];
        offer({node:key+(delta(point,p)<delta(point,q)?a:b)},14,distanceToSegment(point,p,q));
      }
    }
    if(!hit&&delta(point,nodes.M)<12)hit={lane,drive:'diaphragm'};
  }
  return hit;
}

export function paint(c,view,tracks,{mode,choice,hover,part,focusedDrive}) {
  const {width,height,panes}=view;
  c.save();c.lineCap='round';c.lineJoin='round';
  const bg=c.createLinearGradient(0,0,0,height);
  bg.addColorStop(0,'#102833');bg.addColorStop(.8,'#06202c');bg.addColorStop(1,'#08171f');
  c.fillStyle=bg;c.fillRect(0,0,width,height);
  function line(ps,color,w=2,dash=[]) {
    c.strokeStyle=color;c.lineWidth=w;c.setLineDash(dash);
    c.beginPath();for(const p of ps)c.lineTo(...p);c.stroke();c.setLineDash([]);
  }
  function dot([x,y],r,color,edge,w=2) {
    c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=color;c.fill();
    if(edge){c.lineWidth=w;c.strokeStyle=edge;c.stroke();}
  }
  function text(value,x,y,size=12,color=cream,align='left') {
    c.textAlign=align;c.fillStyle=color;c.font='600 '+size+'px system-ui';c.fillText(value,x,y);
  }
  function loop(ps,fill,edge,w) {
    c.beginPath();for(const p of ps)c.lineTo(...p);c.closePath();
    c.fillStyle=fill;c.fill();c.strokeStyle=edge;c.lineWidth=w;c.stroke();
  }
  function glow(p,r,col,squeeze=1) {
    c.save();c.translate(...p);c.scale(1,squeeze);
    const g=c.createRadialGradient(0,0,0,0,0,r);
    g.addColorStop(0,col+'bb');g.addColorStop(1,col+'00');dot([0,0],r,g);c.restore();
  }
  for(const {left,span,floor,unit:u,point:pt,nodes:n,body,lane,strands} of panes) {
    c.save();c.beginPath();c.rect(left,0,span,height);c.clip();
    const p=id=>n[id],path=ids=>ids.map(p),history=tracks[lane==='A'?0:1]??[];
    const origin=pt({x:0,y:0})[0],step=u*.5;
    const spacing=step*Math.max(1,Math.ceil(32/step));
    for(let x=origin+Math.ceil((left-origin)/spacing)*spacing;x<left+span;x+=spacing) {
      line([[x,68],[x,floor]],'#8fe0da0c',1);
      for(let y=floor-spacing;y>78;y-=spacing)dot([x,y],1.25,'#7fbdbc45');
      line([[x,floor],[x,floor+10]],dim,1.4);
      for(let i=1;i<5;i++)line([[x-spacing*i/5,floor],[x-spacing*i/5,floor+4]],'#92b4b6',1);
    }
    line([[left,floor],[left+span,floor]],'#628e94',1.6);
    if(origin>left+12&&origin<left+span-12){
      line([[origin,floor],[origin,floor+13]],gold,2);text('0',origin,floor+27,10,gold,'center');
    }
    const m=pt(body.com),supports=body.contacts.map(r=>p(r.name)[0]);
    if(supports.length)line([[Math.min(...supports),floor+1],[Math.max(...supports),floor+1]],'#c4eee788',5);
    for(const contact of body.contacts) {
      const x=p(contact.name)[0],col=contact.pad?tint(contact.name):pink;
      const load=Math.sqrt(contact.normal*task.hz/shape.timeScale);
      const r=5+load*35;
      glow([x,floor],r*1.65,col,.32);
      line([[x-r*.65,floor+1],[x+r*.65,floor+1]],col,2+load*5);
      if(Math.abs(contact.slip)>.006) {
        const dx=-Math.sign(contact.slip)*Math.min(75,Math.sqrt(Math.abs(contact.slip))*65);
        for(let j=0;j<3;j++)line([[x,floor-3-j*3],[x+dx*(1-j*.23),floor-3-j*3]],col+'c4',1.5);
      }
    }
    if(history.length>1)line(history.map(pt),pink+'69',2,[1,6]);
    line([m,[m[0],floor]],pink+'bc',1.4,[3,6]);
    glow([m[0],floor+3],23,pink,.28);
    line([[m[0]-6,floor+12],[m[0],floor+4],[m[0]+6,floor+12]],pink,3);
    if(panes.length>1){
      const x=left+16,y=83;
      const label=Object.hasOwn(reaches,body.sandbox)
        ?lane+'   '+(body.sandbox==='reachDome'?'DIAPHRAGM':'CHEST')+'   /   REACH '+(body.sandbox==='reachLater'?'0.50':'0.25')+' s'
        :lane==='A'?'A   ORIGINAL':'B   YOUR TAKE';
      text(label,x,y,13,lane==='A'?dim:gold);
      const pins=[...Object.keys(body.overrides),...body.pulls.map(p=>p.node)];
      const active=body.held?.drive??body.held?.node;
      const summary=active?'Holding '+active:pins.length?pins.length+' pinned · '+pins[0]+(pins.length>1?' …':''):'Free';
      text(summary,x,y+18,11,dim);
      if(lane==='B'){
        const gap=body.com.x-panes[0].body.com.x;
        if(Math.abs(gap)>.01)text(Math.abs(gap).toFixed(2)+' L '+(gap>0?'ahead':'behind'),x,y+36,11,gold);
      }
      line([[left,62],[left,floor+30]],'#4f797d',1);
    }
    const joint=(a,r,color)=>{
      dot(a,r,cream,ink,1.9);dot(a,.57*r,ink);dot(a,.28*r,color);
    };
    const bone=(a,z,r,color)=>{
      const axis=[a,z];
      line(axis,ink,r+4);line(axis,color,r);line(axis,'#16343b',r*.53);
      line([mix(a,z,.22),mix(a,z,.78)],color,r*.16);
    };
    function limbs(s,color) {
      c.save();if(!matches(s,choice))c.globalAlpha=.26;
      const near=s==='left',point=id=>p(s+id);
      const bar=(a,z,r)=>bone(a,z,r*u*(near?.81:1.36),color);
      const ankle=point('Ankle'),knee=point('Knee'),wrist=point('Wrist'),elbow=point('Elbow'),shoulder=point('Slide');
      bar(p('D0'),knee,.068);bar(knee,ankle,.052);
      bar(shoulder,elbow,.049);bar(elbow,wrist,.04);
      for(const [a,ids,r] of [[ankle,['Heel','Toe'],.025],[wrist,['Palm','Tip'],.02]]) {
        const ends=ids.map(point);
        loop([a,...ends],'#21404a',color,.011*u);
        line(ends,ink,r*u*2+3);line(ends,color,2*r*u);
        for(let i=1;i<7;i++)dot(mix(...ends,i/7),.005*u,ink);
      }
      for(const a of [ankle,knee,shoulder,wrist,elbow])joint(a,.035*u,color);
      c.restore();
    }
    limbs('right',cyan);
    function cavity(ids,lo,hi,edge) {
      const ps=path(ids),g=c.createLinearGradient(0,Math.min(...ps.map(p=>p[1])),0,Math.max(...ps.map(p=>p[1])));
      g.addColorStop(0,lo);g.addColorStop(1,hi);
      loop(ps,g,ink,6);line([...ps,ps[0]],edge,2);
    }
    cavity(abdomen,'#f3ad5b','#85452d',gold);
    if(body.chest?.contents){
      const {cargo,abdominalPressure}=body.respiration;
      const center=pt(cargo),r=.13*u*Math.sqrt(body.chest.contents);
      dot(center,r+2+Math.max(0,abdominalPressure)*.65,'#00000000','#ffe6b0',1.2);
      dot(center,r,'#703823',ink,1.4);
    }
    cavity(thorax,'#277073','#113140',cyan);
    // The reservoir is clipped to the actual thorax. It encodes available
    // reserve, which can stay empty despite a nonzero instantaneous flow.
    const chest=path(thorax),reserve=body.reserve/body.capacity;
    const gasColor=reserve<.25?pink:cyan;
    const top=Math.min(...chest.map(p=>p[1])),bottom=Math.max(...chest.map(p=>p[1]));
    const level=bottom-reserve*(bottom-top);
    c.save();c.beginPath();for(const q of chest)c.lineTo(...q);c.closePath();c.clip();
    const liquid=c.createLinearGradient(0,level,0,bottom+1);
    liquid.addColorStop(0,gasColor+'bf');liquid.addColorStop(1,gasColor+'36');
    c.fillStyle=liquid;c.fillRect(left,level,span,bottom-level);
    line([[left,level],[left+span,level]],cream,2);c.restore();
    for(const [a,z,b,d] of [['D2','F0','D4','F1'],['D4','F1','D6','F2']]) {
      for(const t of [.33,.66]) {
        const from=mix(p(a),p(b),t),to=mix(p(z),p(d),t);
        line([from,to],'#e1fff74a',.016*u);
      }
      line(path([b,d]),'#c6f8df',.016*u);
    }
    line(path(['D2','F0']),'#c6f8df',.014*u);
    for(const [a,z] of [['P','D0'],['D6','N'],['N','H']])bone(p(a),p(z),u*.065,cream);
    for(let i=0;i<6;i++){
      const a=p('D'+i),z=p('D'+(i+1));
      line([a,z],ink,.075*u);line([a,z],cream,.053*u);
      line([mix(a,z,.24),mix(a,z,.76)],'#bac8b2',.024*u);
      joint(a,.034*u,i<2?gold:cyan);
    }
    joint(p('D6'),.035*u,cyan);line(path(['D6','yoke']),cream,.018*u);
    limbs('left',gold);joint(p('D0'),.049*u,gold);
    const focus=hover?.lane===lane?hover:part?.lane===lane?part:null;
    for(const {points,handle,name,i} of strands){
      const marked=focus?.drive===name||body.held?.drive===name||focusedDrive===name;
      const diaphragm=name==='diaphragm';
      const {slack,tension}=body.cables[i],act=body.activation[i],health=body.strength;
      const extent=1-Math.exp(-tension*(i>=26?4:1.4));
      const col=diaphragm?pink:name==='neckLift'?'#c1a2ff':name==='ribBrace'?'#89ffc2':tint(name);
      const r=(diaphragm?3:i>=32?2.5:1.1)+u*.032*act*health;
      c.save();c.globalAlpha=marked?1:matches(name,choice)?(mode==='drive'||diaphragm||i>=32?.95:.58):.09;
      const strand=[];
      for(let j=0;j<points.length;j++){
        if(j&&slack){
          const mid=mix(points[j-1],points[j],.5);
          mid[1]+=Math.min(.034*u,delta(points[j-1],points[j])*.22);strand.push(mid);
        }
        strand.push(points[j]);
      }
      if(marked||diaphragm||i>=32)line(strand,ink,r+4);
      line(strand,'#7e9290',r);
      c.globalAlpha*=health*(.42+extent*.58);
      line(strand,col,r);
      if(!slack){c.globalAlpha*=extent;line(strand,'#fffff0',Math.max(1,r*.48));}
      c.restore();
      const pinned=Object.hasOwn(body.overrides,name);
      if(marked||pinned||diaphragm||(mode==='drive'&&matches(name,choice))) {
        const size=marked?7:diaphragm?5:3.5;
        dot(handle,size,pinned?pink:col,ink,1.8);
        if(pinned||marked)dot(handle,size+3,'#00000000',cream,1.3);
        if(marked) {
          const target=body.action[i];
          c.beginPath();c.arc(...handle,13,-Math.PI/2,Math.PI*(2*target-.5));c.strokeStyle=col;c.lineWidth=3;c.stroke();
        }
      }
    }
    const head=p('H'),r=u*shape.head;
    c.save();c.translate(...head);c.scale(r,r);
    c.rotate(Math.atan2(n.H[1]-n.N[1],n.H[0]-n.N[0])+(body.sandbox?Math.min(Math.PI/2,Math.max(0,body.q[2])):body.stance==='high'?Math.PI/2:0));
    for(const [x,y,col] of [[-.34,-1.36,gold],[.4,-1.27,pink]]) {
      line([[0,-.73],[x,y]],cream,.07);dot([x,y],.14,col,ink,.05);
    }
    dot([0,0],1,cream,ink,.1);dot([.28,-.13],.56,'#bee8e2',ink,.062);
    dot([.44,-.12],.31,ink);dot([.53,-.25],.098,cream);
    dot([-.42,.28],.13,pink);
    c.beginPath();c.arc(.27,.3,.3,.42,2.39);c.lineWidth=.066;c.strokeStyle=ink;c.stroke();
    c.restore();
    // Phase follows integrated net exchange. Still air never produces motion.
    const flow=body.flow,intensity=clip(Math.sqrt(Math.abs(flow)*23));
    if(intensity>.015){
      const outlet=offset(head,axis(p('N'),head),1.6*r);
      const throat=mix(p('D6'),p('F2'),.65),end=mix(p('D4'),p('F1'),.65);
      const route=[offset(head,[1,0],1.42*r),offset(head,[1,0],.84*r),throat,end];
      if(head[0]>p('N')[0]+r*.5)route[0]=outlet;
      const phase=(body.gas*210)%1;
      for(let j=0;j<10;j++) {
        const d=(j+phase)*.3,i=Math.floor(d),q=mix(route[i],route[i+1],d-i);
        if(delta(q,head)<r*.87)continue;
        const col=flow>0?'#c2fffa':'#ffc5b5';
        glow(q,5*intensity,col);dot(q,1.15+1.75*intensity,col);
      }
    }
    dot(m,6,ink,cream,1.4);dot(m,3.5,pink);
    if(focus?.node)dot(p(focus.node),focus.node==='H'?r+6:12,'#fff1d00c',cream,1.7);
    const held=body.held?.node?body.held:null;
    for(const pull of [...body.pulls.filter(p=>p.node!==held?.node),...held?[held]:[]]){
      const a=p(pull.node),z=pt(pull),weight=clip(delta(a,z)/(.21*u));
      line([a,z],ink,5+weight*3);line([a,z],pull===held?cream:pink,1.5+weight*3);
      dot(a,6,ink,cream);dot(z,7,pull===held?cream:pink,ink,2);
      dot(z,12,'#00000000',pull===held?cream:pink,1.5);
    }
    const cx=left+span/2;
    const y=floor+42;
    // Individual physiology remains visible even with overlapping limbs.
    if(span>265){
      const meters=[['RESERVE',reserve,gasColor],['STRENGTH',body.strength,cream]];
      for(const [i,[label,value,col]] of meters.entries()){
        const x=cx-128+129*i;
        text(label,x,y,10,dim);
        line([[x+66,y-4],[x+116,y-4]],'#294853',5);
        if(value>0)line([[x+66,y-4],[x+66+50*value,y-4]],col,5);
      }
    }
    c.restore();
  }
  c.restore();
}

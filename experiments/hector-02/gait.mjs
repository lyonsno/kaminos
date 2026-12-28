// Offline only. No simulator or controller imports. Rows start at tick zero.
// Each following row carries the impulses for the interval ending at its tick.
const hz=240,dt=Math.sqrt(9.81)/hz,windowTicks=8*hz;
const pads=['leftFoot','rightFoot','leftHand','rightHand','other'];
const finite=Number.isFinite;
const min=(a,f)=>a.reduce((m,x)=>Math.min(m,f(x)),Infinity);
const sum=(a,f)=>a.reduce((m,x)=>m+f(x),0);
function median(values) {
  if(!values.length) return null;
  values.sort((a,b)=>a-b);
  const i=values.length>>1;
  return values.length%2?values[i]:(values[i]+values[i-1])/2;
}
function measure(s,i,rows) {
  if(s?.tick!==i) throw Error('Missing or displaced tick '+i);
  if(s.failure) throw Error('Solver failure at tick '+i);
  const {D0:a,leftSlide:b,rightSlide:c}=s.nodes??{};
  const {capacity,reserve,cycles,work,fresh}=s;
  if(![a?.x,a?.y,b?.x,b?.y,c?.x,c?.y,s.com?.x,capacity,reserve,cycles,work,fresh].every(finite)||
    capacity<=0||capacity!==rows[0].capacity||reserve<0||reserve>capacity||
    ![-1,0,1].includes(s.phase?.dir)||!Number.isSafeInteger(cycles)||
    work<0||fresh<0||cycles<0||!Array.isArray(s.contacts)) throw Error('Invalid state at tick '+i);
  const prev=rows[i-1];
  if(i&&(work<prev.work||fresh<prev.fresh||cycles<prev.cycles||cycles>prev.cycles+1))
    throw Error('Inconsistent counters at tick '+i);
  const x=(b.x+c.x)/2-a.x,y=(b.y+c.y)/2-a.y;
  const force=[0,0,0,0,0],slip=[0,0];
  for(const hit of s.contacts) {
    const j=pads.indexOf(hit?.pad??'other');
    if(j<0||!hit?.name||!finite(hit.normal)||hit.normal<0||!finite(hit.slip))
      throw Error('Invalid contact at tick '+i);
    force[j]+=hit.normal/dt;
    if(j<2)slip[j]+=hit.normal*Math.abs(hit.slip);
  }
  for(const j of [0,1])if(force[j])slip[j]/=force[j]; // load-weighted |v| times dt
  return {tick:i,x:s.com.x,force,slip,angle:Math.abs(Math.atan2(x,y))*180/Math.PI,
    length:Math.hypot(x,y),reserve:reserve/capacity,cycles,work,fresh,dir:s.phase.dir};
}

// Back-date a transition to the first sample of the confirmed run. Samples
// in the hysteresis band keep their prior state and end a pending transition.
function bouts(points,j,mult) {
  const events=[],ranges=[];
  let on=false,run=0,start=0,off=1;
  const dwell=Math.ceil(.040*hz*mult);
  for(let i=1;i<points.length;i++) {
    const load=points[i].force[j];
    const change=on?load<.015*mult:load>.03*mult;
    run=change?run+1:0;
    if(run<dwell)continue;
    const at=i-run+1;
    if(on){ranges.push([start,at]);off=at;}
    else {
      start=at;
      if(at>1)events.push({tick:at,side:j,air:at-off});
    }
    on=!on;run=0;
  }
  if(on)ranges.push([start,points.length]);
  return {events,ranges};
}
function analyze(points,strictness) {
  const up=1+.2*strictness,down=1-.2*strictness;
  const contacts=pads.map((_,j)=>bouts(points,j,up));
  const raster=Object.fromEntries(contacts.map(({ranges},i)=>[pads[i],ranges]));
  const stance=points.map(()=>0);
  for(const [j,{ranges}] of contacts.entries())
    for(const [a,b] of ranges)for(let i=a;i<b;i++)stance[i]|=1<<j;
  const feet=contacts.slice(0,2).flatMap(c=>c.events).sort((a,b)=>a.tick-b.tick);
  const breaths=[];
  let inhale=points[0].dir===1?0:null;
  let since=points[0].fresh;
  for(let i=1;i<points.length;i++) {
    const r=points[i],p=points[i-1];
    if(r.dir===1&&p.dir!==1)inhale=i;
    if(r.cycles>p.cycles) {
      if(r.dir!==-1||r.fresh<=since||inhale===null)throw Error('Invalid respiratory cycle at tick '+i);
      since=r.fresh;
    }
    if(r.cycles>p.cycles&&inhale!==null){breaths.push([inhale,i]);inhale=null;}
  }
  const upright=p=>p.angle<=25*down&&p.length>=.55*up;
  function window(start,end) {
    const states=points.slice(start+1,end+1),n=states.length;
    const a=points[start],b=points[end];
    const distance=b.x-a.x,impulses=pads.map((_,i)=>sum(states,s=>s.force[i])*dt);
    const total=sum(impulses,v=>v),assist=total?sum(impulses.slice(2),v=>v)/total:1;
    const fraction=mask=>sum(states,s=>Number((stance[s.tick]&3)===mask))/n;
    const [flight,left,right,double]=[0,1,2,3].map(fraction);
    const angle=sum(states,s=>Number(s.angle<=25*down))/n;
    const length=min(states,s=>s.length);
    const count=breaths.filter(([i,j])=>i>start&&j<=end).length;
    const reserve=Math.min(a.reserve,min(states,s=>s.reserve));
    const drop=a.reserve-b.reserve;
    const slip=[];
    for(const j of [0,1])for(const [lo,hi] of contacts[j].ranges){
      const l=Math.max(start+1,lo),r=Math.min(end+1,hi);
      if(l>=r)continue;
      let d=0;
      for(let t=l;t<r;t++)d+=points[t].slip[j];
      slip.push(d);
    }
    const sliding=median(slip);
    const strikes=feet.filter(e=>e.tick>start&&e.tick<=end);
    let streak=0,alternate=0,paired=0,prior=null;
    for(const [i,e] of strikes.entries()){
      const simultaneous=strikes[i-1]?.tick===e.tick||strikes[i+1]?.tick===e.tick;
      if(simultaneous)paired++;
      if(simultaneous||e.air<.08*hz*up){streak=0;prior=null;continue;}
      streak=prior===null||prior===e.side?1:streak+1;
      prior=e.side;alternate=Math.max(alternate,streak);
    }
    const tests={upright:angle>=1-.1*down,length:length>=.55*up,
      assistance:assist<.01*down,steps:alternate>=2*Math.ceil(4*up),
      single:left>=.15*up&&right>=.15*up,flight:flight<=.05*down,double:double>=.02*up,
      distance:distance>=3*up,slip:sliding!==null&&sliding<.10*down,
      reserve:reserve>0&&drop<=.10*down,breaths:count>=Math.ceil(2*up)};
    const misses=Object.keys(tests).filter(k=>!tests[k]);
    let label='uncertain';
    if(!misses.length)label='walking';
    else if(distance>0&&strikes.length>=4&&impulses[4]<.01*total) {
      const hands=(impulses[2]+impulses[3])/total;
      if(hands>=.01&&angle<.5&&tests.length)label='crawling';
      else if(hands>=.01&&tests.upright&&tests.length)label='assisted';
      else if(paired>=strikes.length*.5&&flight>.05)label='hopping';
      else if(alternate>=4&&flight>.05&&tests.upright&&tests.length)label='running';
    }
    return {start,end,label,passes:!misses.length,misses,upright:angle,minLength:length,assist,
      alternating:alternate,left,right,double,flight,distance,medianSlip:sliding,minReserve:reserve,
      drop,breaths:count,work:b.work-a.work,fresh:b.fresh-a.fresh,impulses};
  }
  const windows=[];
  let streak=0,longest=0;
  for(let i=2*hz;i+windowTicks<points.length;i+=hz/10){
    const w=window(i,i+windowTicks);
    windows.push(w);
    streak=w.passes?(streak?streak+hz/10:windowTicks):0;
    longest=Math.max(longest,streak);
  }
  const a=points[0],b=points.at(-1),n=points.length-1;
  const best=windows.reduce((m,w)=>!m||w.misses.length<m.misses.length?w:m,null);
  const duty=contacts.map(({ranges})=>sum(ranges,([l,r])=>r-l)/n);
  const distance=b.x-a.x;
  return {label:best?.label??'uncertain',longest:longest/hz,windows,best,raster,strikes:feet,
    seconds:n/hz,distance,duty,allUpright:sum(points.slice(1),s=>Number(upright(s)))/hz,
    workPerDistance:distance>0?(b.work-a.work)/distance:null,fresh:b.fresh-a.fresh,
    respiratoryCycles:breaths.length,bodyContactFraction:duty[4],
    collapseCount:raster.other.length,collapsesPerMinute:raster.other.length*60*hz/n};
}
export function classify(rows,{strictness=0}={}) {
  if(!Array.isArray(rows)||rows.length<2)throw Error('Trace empty or incomplete');
  if(![-1,0,1].includes(strictness))throw Error('Invalid threshold sensitivity');
  return analyze(rows.map(measure),strictness);
}

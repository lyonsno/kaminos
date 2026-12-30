// Quarantined scripted controls. This module can read the current physical
// state and return excitations. It cannot move a root or apply forces.
import {shape,drives,joints,index,pose,sideNames} from './body.mjs';
import {layout,vec,add} from './links.mjs';
import {inertia} from './dynamics.mjs';
import {task} from './task.mjs';
import {chestDrives} from './chest.mjs';
const clamp=(v,l=0,h=1)=>Math.min(h,Math.max(l,v));
const smooth=t=>clamp(t)**2*(3-2*clamp(t));
const mix=(a,b,t)=>a+(b-a)*t;
const pi=Math.PI;

function ik(a,b,x,y,bend) {
  const elbow=bend*Math.acos(clamp((x*x+y*y-a*a-b*b)/(2*a*b),-1,1));
  return [Math.atan2(y,x)-Math.atan2(b*Math.sin(elbow),a+b*Math.cos(elbow)),elbow];
}
function leg(q,side,x,y,flat=0) {
  const [thigh,knee]=ik(shape.thigh,shape.shank,x,shape.ankle+y-q[1],-1);
  q[index(side+'Hip')]=thigh-q[2];
  q[index(side+'Knee')]=knee;
  q[index(side+'Ankle')]=flat-thigh-knee;
}
function arm(q,side,x,y) {
  const [upper,elbow]=ik(shape.upper,shape.forearm,x,.04+y-(q[1]+shape.shoulder[1]),1);
  q[index(side+'Shoulder')]=upper-q[2];
  q[index(side+'Elbow')]=elbow;
  q[index(side+'Wrist')]=-upper-elbow;
}
function stride(t,period,duty,reach,clearance,phase) {
  const u=(t/period+phase)%1,s=clamp((u-duty)/(1-duty));
  const h=Math.sin(pi*s)**2;
  return [reach*(.5-u+smooth(s)),clearance*h,1-smooth(h*5)];
}

// Inverse statics of a desired geometry. The ankle and wrist loads below
// are estimates used only to choose commands. Actual loads come from contact.
function balance(q,limbs,chest) {
  const g=layout(q,vec(),chest?.contents),{f,com}=inertia(g,vec(),0);
  const sum=limbs.reduce((a,[,w])=>a+w,0);
  for(const [side,w] of limbs) {
    const z=w/(sum||1),foot=side.endsWith('Foot'),key=side.replace(/Foot|Hand/,'');
    if(foot) {
      const a=g.nodes[key+'Heel'],b=g.nodes[key+'Toe'];
      const center=clamp((com.x-a.x)/(b.x-a.x));
      add(f,a.jy,z*(1-center));add(f,b.jy,z*center);
    } else add(f,g.nodes[key+'Palm'].jy,z);
  }
  const a=drives.map(()=>0);
  for(let i=0;i<26;i+=2) {
    const d=drives[i];
    const j=joints[d.keys.at(-1)];
    const offset=d.keys.reduce((s,k)=>s+q[index(k)]-joints[k].rest,0);
    const torque=j.k*(q[j.index]-j.rest)-f[j.index];
    const delta=torque/d.r+d.k*d.r*offset;
    const sign=Math.sign(delta);
    a[i+(sign<0?1:0)]=clamp((Math.abs(delta)/d.k+sign*d.r*offset)/(d.shortening*d.l0));
  }
  return a;
}

// Shift the hips back while the palms still carry load. Once the hands
// leave, solve for a leg reach that puts the support under the mass of
// the changing pose. Only the excitation vector reaches the stepper.
function rise(s,miss,brisk) {
  const back=.345,crouch=.645,tilt=.22,shift=miss?.83:.58,stand=1.35;
  // The loaded rise is a separate calibration. Shift the intended foot
  // placement by .004 L during transfer only. Adjacent settings can topple.
  const pre=.07,center=miss?.03:s.chest&&brisk?.051:.047;
  const t=s.tick/task.hz,start=shift+stand+.35;
  if(t>=start)return travel(s,false,start,true,brisk);
  const a=smooth(t/shift),b=smooth((t-shift)/stand),q=pose('low'),high=pose('high');
  const goal=tm=>tilt*smooth(tm/shift)+(pi/2-tilt)*smooth((tm-shift)/stand);
  q[1]=mix(mix(.82,crouch,a),.943,b);
  q[2]=goal(t);
  const angle=tilt*a;
  const x=.80+back*a-(.80*Math.cos(angle)+.16*Math.sin(angle));
  const y=.04-(mix(.82,crouch,a)+.8*Math.sin(angle)-.16*Math.cos(angle));
  const [arm,elbow]=ik(shape.upper,shape.forearm,x,y,1);
  const error=s.q[2]-goal(t-pre);
  const rate=(goal(t-pre+.01)-goal(t-pre-.01))/(.02*shape.timeScale);
  const flat=clamp(.55*error+.07*(s.v[2]-rate),-.25,.25)*a;
  let dx=back*a;
  for(let n=0;n<4;n++){
    for(const side of sideNames) {
      for(const [id,low] of [['Shoulder',arm-angle],['Elbow',elbow],['Wrist',-arm-elbow]]) {
        const j=index(side+id);q[j]=mix(low,high[j],b);
      }
      leg(q,side,dx,0,flat);
    }
    if(t>=shift)dx=inertia(layout(q,vec(),s.chest?.contents),vec(),0).com.x-center;
  }
  const front=clamp((inertia(layout(q,vec(),s.chest?.contents),vec(),0).com.x-dx-.01)/.8);
  const action=balance(q,sideNames.flatMap(key=>[[key+'Foot',1-front],[key+'Hand',front]]),s.chest);
  action[30]=t%1<.5?1:0;
  return action;
}

function travel(s,low,start=.45,up=false,brisk=false) {
  const q=pose(low?'low':'high');
  const t=s.tick/task.hz,p=low||brisk?22/30:.8,v=low?1.28:brisk?1.036:.455;
  const duty=low?.505:.6,clearance=low?.084:brisk?.064:.032;
  const u=Math.max(0,t-start),a=smooth(u/(brisk?1.65:1.15)),z=up?1:smooth(t/.4);
  q[1]=mix(q[1],low?.802:brisk?.92:.943,z);
  // Lean into the next step through the hips and counter rotation at
  // the loaded ankle. The two contacts can still slip or lift freely.
  const pitch=s.q[2]-pi/2;
  const vx=inertia(layout(s.q,s.v,s.chest?.contents),s.v,0).com.vx*shape.timeScale;
  const adj=low?0:clamp(.58*pitch+.25*(vx-v*a),-.3,.3);
  const flat=low?0:clamp(pitch+.1*s.v[2],-.12,.12);
  const limbs=[];
  for(let i=0;i<2;i++) {
    const key=sideNames[i];
    const [x,y,w]=stride(u,p,duty,v*p,clearance,i/2);
    const shift=adj*(1-.1*(.5-.5*Math.cos(2*pi*(u/p+i/2))));
    leg(q,key,a*x+z*(low?-.123:brisk?mix(-.047,-.144,a):-.047)+shift,a*y,flat);
    limbs.push([key+'Foot',mix(1,w,a)*(low?.53:1)]);
    if(low){
      const [x,y,w]=stride(u,p,duty,v*p,clearance,1-i/2);
      arm(q,key,a*x+z*(-.137),a*y);
      limbs.push([key+'Hand',mix(1,w,a)*.47]);
    }
  }
  const result=balance(q,limbs,s.chest),cycle=low?.8:1;
  result[30]=t%cycle<cycle/2?1:0;
  if(low) {
    result[28]=result[30];
    result[31]=1-result[30];
  }
  if(brisk)result[28]=result[30]*.7;
  return result;
}

export const trials={rise:'Rise & walk',crawl:'Crawl',miss:'Topple',stroll:'Stroll',walk:'Walk from high'};
const breaths={ribs:'Chest only',dome:'Diaphragm only',together:'Chest + diaphragm'};
export const reaches={
  reachEarly:'Chest · early reach',reachLater:'Delay the reach',reachDome:'Switch the breath',
};
export const trialsFor=chest=>chest?{...breaths,...reaches,...trials}:trials;
export const startsHigh=trial=>trial==='walk'||Object.hasOwn(breaths,trial)||Object.hasOwn(reaches,trial);
export const pairsWithEarly=trial=>trial==='reachLater'||trial==='reachDome';

// One breath and a left-arm pulse, timed as manual inputs on the 240 Hz
// diagnostic clock. The diaphragm command matches fresh intake at 0.5 s
// during the early reach on the default body. Never track a target live.
function reach(s,trial){
  const a=s.action.slice(),on=s.tick<task.hz/2,dome=trial==='reachDome';
  const onset=trial==='reachLater'?task.hz/2:task.hz/4;
  a[12]=s.tick>=onset&&s.tick<onset+task.hz/4?.20:0;
  a[30]=on&&dome?.4999285973608494:0;
  a[32]=on&&!dome?.8:0;
  a[33]=on&&!dome?.65:0;
  return a;
}

// The high diagnostic posture keeps the original constant support commands.
// Only the three named breathing commands cycle. The free body can still fall.
export function command(s,trial) {
  if(s.chest&&Object.hasOwn(reaches,trial))return reach(s,trial);
  if(s.chest&&Object.hasOwn(breaths,trial)){
    const on=s.tick%task.hz<task.hz/2;
    const a=s.action.slice();
    a[30]=on&&trial!=='ribs'?.65:0;
    a[32]=on&&trial!=='dome'?.8:0;
    a[33]=on&&trial!=='dome'?.65:0;
    return a;
  }
  const a=locomotion(s,trial);
  // Leave the additional chest muscles uncommanded in all locomotion trials.
  if(s.chest)while(a.length<chestDrives.length)a.push(0);
  return a;
}
function locomotion(s,trial){
  switch(trial) {
    case 'miss': case 'rise': case 'stroll': return rise(s,trial==='miss',trial==='rise');
    case 'walk': case 'crawl': return travel(s,trial==='crawl');
    default: throw Error('Unknown sandbox trial');
  }
}

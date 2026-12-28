// Proposed v0.1 diagnostic body. Angles in radians relative to the preceding
// link. The first three generalized coordinates translate and rotate freely.
export const sideNames=['left','right'];
export const shape={
  schema:'hector.body/02.1', pelvis:.18, spine:[.135,.135,.1375,.1375,.1375,.1375],
  neck:[.09,.09], head:.12, thigh:.47, shank:.45, ankle:.08, foot:.24,
  upper:.38, forearm:.37, hand:.12, shoulder:[-.02,-.16],
  hipBelly:.13, rib:.26, diaphragmOffset:.04, ribStations:[2,4,6], belly:.20, bow:.073,
  soleRadius:.025, heel:-.065, handRadius:.02, skin:.027, bone:.025,
  mass:{pelvis:.14,spine:.25,neck:.025,head:.065,rib:.028,belly:.018,bow:.018,
    thigh:.068,shank:.045,foot:.017,upper:.035,forearm:.026,hand:.009},
  mu:.9, gravity:1, timeScale:Math.sqrt(9.81),
};
export const joints={};
function joint(key,rest,low,high,k,d) {
  joints[key]={index:Object.keys(joints).length+3,rest,low,high,k,d};
}
for (let i=0;i<6;i++) joint('spine'+i,0,-.48,.48,14,.4);
for (let i=0;i<2;i++) joint('neck'+i,0,-.85,.85,1.5,.05);
for (let i=0;i<3;i++) joint('rib'+i,0,-.47,.47,.72,.025);
joint('belly',shape.belly,.115,.285,12,.25);
joint('bow',shape.bow,.009,.109,9,.15);
for (const side of sideNames) {
  joint(side+'Hip',-2.035,-3.65,-.36,.07,.14);
  joint(side+'Knee',-.82,-2.55,.04,.04,.09);
  joint(side+'Ankle',1.97,.65,2.96,.06,.055);
  joint(side+'Slide',0,-.05,.05,38,.6);
  joint(side+'Shoulder',-2.10,-3.6,-.42,.045,.068);
  joint(side+'Elbow',.76,-.035,2.55,.04,.055);
  joint(side+'Wrist',1.14,.28,2.46,.46,.032);
}
export const size=3+Object.keys(joints).length;
export const index=key=>joints[key].index;
export const drives=[];
// Constant-radius tendon guides at opposing sides of the hinge. The
// length derivative is the negative signed moment arm.
function pair(name,keys,r,k,c,limit) {
  for (const sign of [1,-1]) drives.push({name:name+(sign>0?'+':'-'),keys,r:r*sign,
    l0:.35,k,c,limit,shortening:.42});
}
for (const s of sideNames) {
  pair(s+'Hip',[s+'Hip'],.046,1300,3,175);
  pair(s+'Knee',[s+'Knee'],.042,1400,3,150);
  pair(s+'Ankle',[s+'Ankle'],.045,1600,3,120);
}
for (const s of sideNames) {
  pair(s+'Shoulder',[s+'Shoulder'],.034,690,2,80);
  pair(s+'Elbow',[s+'Elbow'],.031,570,2,70);
}
pair('lumbar',['spine0','spine1'],.05,950,3,130);
pair('thorax',['spine2','spine3','spine4','spine5'],.05,950,3,130);
pair('neck',['neck0','neck1'],.032,350,2,55);
drives.push(
  {name:'sling',path:['D1','F1','yoke','D6'],k:21,c:.14,shortening:.23,limit:5},
  {name:'diagonal',path:['V','D4'],k:26,c:.16,shortening:.24,limit:6},
  {name:'liftRear',path:['D1','F0'],k:24,c:.14,shortening:.35,limit:5},
  {name:'liftFront',path:['D3','F2'],k:22,c:.14,shortening:.32,limit:5},
  {name:'diaphragm',path:['A','M','F0'],k:65,c:.24,shortening:.26,limit:4},
  {name:'compress',path:['D1','B'],k:52,c:.2,shortening:.26,limit:4},
);
export const sternum=[['F0','F1'],['F1','F2']];
export const thorax=['F0','F1','F2','D6','D5','D4','D3','D2','A','M'];
export const abdomen=['V','B','F0','M','A','D1','D0'];
export const restQ=()=>[0,0,0,...Object.values(joints).map(j=>j.rest)];

// Geometry initialization only. No fixed point or orientation survives
// as a constraint on the free pelvis.
export function pose(stance) {
  if (!['low','high'].includes(stance)) throw Error('Expected low or high diagnostic stance');
  const q=restQ(), high=stance==='high';
  q[1]=high?.996:.82;
  q[2]=high?Math.PI/2:0;
  function chain(l1,l2,reach,sign) {
    const bend=sign*Math.acos((reach*reach-l1*l1-l2*l2)/(2*l1*l2));
    return [-Math.PI/2-Math.atan2(l2*Math.sin(bend),l1+l2*Math.cos(bend)),bend];
  }
  for (const side of sideNames) {
    const [thigh,knee]=chain(shape.thigh,shape.shank,q[1]-shape.ankle,-1);
    const [arm,elbow]=high?[-1.33,.38]:chain(shape.upper,shape.forearm,q[1]+shape.shoulder[1]-.04,1);
    const a={Hip:thigh-q[2],Knee:knee,Ankle:-thigh-knee,Shoulder:arm-q[2],Elbow:elbow,Wrist:-arm-elbow};
    for (const [key,value] of Object.entries(a)) q[index(side+key)]=value;
  }
  return q;
}

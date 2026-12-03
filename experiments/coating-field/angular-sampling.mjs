const radians=Math.PI/180;
function ring(tilt,count){
  const r=Math.sin(tilt*radians),y=-Math.cos(tilt*radians);
  return Array.from({length:count},(_,i)=>{
    const azimuth=i*360/count,a=azimuth*radians;
    const direction=[r*Math.cos(a),y,r*Math.sin(a)].map(v=>Math.abs(v)<1e-12?0:v);
    const entry={id:'t'+tilt+'a'+azimuth,direction};
    if(tilt===46 && (azimuth===0 || azimuth===180))entry.legacyTilt=azimuth===0?46:-46;
    return entry;
  });
}
export const training=[{id:'normal',direction:[0,-1,0],legacyTilt:0},...ring(46,8),...ring(68,4)];
export const held=[...ring(24,4),...ring(56,8).filter((_,i)=>i%2===1)];
export function rayAt(x,z,direction){
  const h=1.2,t=-h/direction[1];
  return {origin:[x-t*direction[0],h,z-t*direction[2]],direction};
}

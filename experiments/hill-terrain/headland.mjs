// The prescribed reach is shared by both histories. Heights are metres here;
// the older formation driver consumes quarter-scale coordinates.
import {formationConfig} from './formation.mjs';
import {formDippingWatershed} from './watershed-dip.mjs';

export function prescribeHeadland({resolution=97}={}){
 const config=formationConfig({resolution,width:3,length:3.6,incision:.24,apron:.2});
 const n=config.resolution,state=new Float64Array(4*n*n);
 for(let row=0;row<n;row++)for(let col=0;col<n;col++){
  const x=12*(col/(n-1)-.5),z=14.4*(row/(n-1)-.5);
  const brow=-2.55+2.8*Math.exp(-((z+.5)**2)/8);
  const across=x-brow,top=3.25-Math.tan(Math.PI/15)*x;
  const thalweg=.38+.38*Math.sin(.46*z),floor=1.72-.145*z;
  const bank=floor+.17*(x-thalweg)**2/(1+.25*Math.abs(x-thalweg));
  const crown=top-.07-.04*Math.tanh(z/2)+.18*Math.max(0,-across-1);
  // A steep pre-existing free face ends in weak rock a stream can undercut.
  const t=Math.max(0,Math.min(1,(across+.11)/.24)),edge=t*t*(3-2*t);
  const i=4*(row*n+col);
  state[i]=((1-edge)*crown+edge*bank)/4;
  state[i+1]=(.08*Math.min(1,Math.max(0,-across-.2))+.025*Math.min(1,Math.max(0,across-.25)))/4;
 }
 return {config,state};
}

export function cutHeadland(){
 const formation=prescribeHeadland();
 const section=formDippingWatershed(formation,{dipDegrees:12,stage:'first-release'});
 section.forcing=formation.config;
 section.ground.initialCover=Float32Array.from(section.ground.initial,(_,i)=>formation.state[4*i+1]*4);
 return section;
}

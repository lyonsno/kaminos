export const trainAngles=[-60,-30,0,30,60];
export const heldAngles=[-45,-15,15,45];
export const cycles=[0,.5,1];
const equal=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i]);

export function checkedStudy(m) {
  if(m?.schema!=='kaminos.coating-field-fit.v1'||m.period!==2||!equal(m.world,[-2,2,-2,2])||m.repeat!==true||
      !Number.isSafeInteger(m.resolution)||m.resolution<4||m.resolution%4!==0||
      !/^[a-f0-9]{40}$/.test(m.sourceRevision)||m.route!=='hardware'||
      !equal(m.cycles,cycles)||!equal(m.trainCycles,[0,1])||!equal(m.trainAngles,trainAngles)||!equal(m.heldAngles,heldAngles)||
      m.samples!==16||m.bounces!==4||m.environment!==.18||!equal(m.keyColor,[2,1.96,1.88])||m.keyZ!==.34||!equal(m.view,[0,-1,0])) {
    throw Error('Expected the repeated, fixed overhead coating capture under the four-bounce specimen light');
  }
  return m;
}

// On this symmetric training set sin(theta) is orthogonal to both other terms.
// Centering cosine solves the remaining intercept/cosine least-squares system.
export function fitAngular(frames) {
  if(frames.length!==trainAngles.length || !frames[0].length || !frames.every(a=>a.length===frames[0].length)) throw Error('Five equal training RGB arrays required');
  const s=trainAngles.map(a=>Math.sin(a*Math.PI/180)), c=trainAngles.map(a=>Math.cos(a*Math.PI/180));
  const cMean=c.reduce((a,b)=>a+b)/c.length, centered=c.map(v=>v-cMean);
  const norm=a=>a.reduce((sum,v)=>sum+v*v,0);
  const ss=norm(s),cc=norm(centered),length=frames[0].length,out=new Float32Array(3*length);
  for(let j=0;j<length;j++){
    let mean=0,sine=0,cosine=0;
    for(let i=0;i<frames.length;i++){
      const v=frames[i][j];mean+=v/frames.length;sine+=s[i]*v/ss;cosine+=centered[i]*v/cc;
    }
    out[j]=mean-cMean*cosine;out[length+j]=sine;out[2*length+j]=cosine;
  }
  return out;
}

export function compareCrop({manifest:m,fits,teacher},{cycle,angle,shiftX,shiftZ}) {
  const n=m.resolution,k=m.cycles.indexOf(cycle),angles=m.heldAngles;
  if(k<0||!Number.isFinite(angle)||angle<angles[0]||angle>angles.at(-1)||
     ![shiftX,shiftZ].every(v=>Number.isFinite(v)&&Math.abs(v)<=.5))throw Error('Requested comparison is outside the captured window');
  const hi=angles.findIndex(v=>v>=angle),lo=angle===angles[hi]?hi:hi-1;
  const mix=hi===lo?0:(angle-angles[lo])/(angles[hi]-angles[lo]);
  const a=teacher[k][lo],b=teacher[k][hi],size=3*n/2,stride=n*n*3;
  const offsetX=Math.round(n/4+shiftX*n/2), offsetZ=Math.round(n/4+shiftZ*n/2);
  const outFit=new Float32Array(size*size*3),outTeacher=new Float32Array(outFit.length);
  const sine=Math.sin(angle*Math.PI/180),cosine=Math.cos(angle*Math.PI/180);
  for(let z=0;z<size;z++)for(let x=0;x<size;x++){
    const wx=x+offsetX,wz=z+offsetZ,world=3*(wz*2*n+wx),local=3*(((wz+n/2)%n)*n+(wx+n/2)%n);
    const out=3*(z*size+x);
    for(let channel=0;channel<3;channel++){
      const i=local+channel;
      const left=fits[0][i]+sine*fits[0][stride+i]+cosine*fits[0][2*stride+i];
      const right=fits[1][i]+sine*fits[1][stride+i]+cosine*fits[1][2*stride+i];
      outFit[out+channel]=left+(right-left)*cycle;
      outTeacher[out+channel]=a[world+channel]*(1-mix)+b[world+channel]*mix;
    }
  }
  return {fit:outFit,teacher:outTeacher,size,bracket:[angles[lo],angles[hi]],offsetX,offsetZ};
}

export async function loadStudy(manifestURL) {
  const url=new URL(manifestURL,location.href);
  if(url.origin!==location.origin)throw Error('Choose a same-origin coating fit');
  async function response(url){
    const r=await fetch(url,{cache:'no-store',redirect:'error'});if(!r.ok)throw Error(url.pathname+' HTTP '+r.status);return r;
  }
  const m=checkedStudy(await (await response(url)).json());
  async function read(record,words){
    if(!record||!/^[a-f0-9]{64}$/.test(record.sha256)||typeof record.file!=='string')throw Error('Missing fitted capture block or digest');
    const file=new URL(record.file,url);if(file.origin!==url.origin)throw Error('Cross-origin data block');
    const bytes=await(await response(file)).arrayBuffer();
    if(bytes.byteLength!==words*4)throw Error('Wrong RGB size for '+record.file);
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    if(Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')!==record.sha256)throw Error('Digest mismatch for '+record.file);
    const values=new Float32Array(bytes);if(!values.every(Number.isFinite))throw Error('Nonfinite RGB in '+record.file);
    return values;
  }
  const tile=m.resolution*m.resolution*3;
  const fits=await Promise.all(m.trainCycles.map(c=>read(m.blocks['fit-'+c],tile*3)));
  const teacher=await Promise.all(m.cycles.map(c=>Promise.all(m.heldAngles.map(a=>read(m.blocks['teacher-'+c+'-'+a],tile*4)))));
  return {manifest:m,fits,teacher};
}

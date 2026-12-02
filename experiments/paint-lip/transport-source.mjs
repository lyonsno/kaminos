import {section} from './section.mjs';

const materials=[
  {color:[.027,.16,.24],roughness:.30,metalness:0}, // enamel
  {color:[.88,.85,.68],roughness:.37,metalness:0}, // top fiducial
  {color:[.021,.16,.13],roughness:.80,metalness:0}, // underside
  {color:[.41,.77,.57],roughness:.73,metalness:0}, // underside fiducial
  {color:[.24,.055,.019],roughness:.90,metalness:0}, // exposed oxide
  {color:[.92,.61,.015],roughness:.64,metalness:0}, // oxide fiducial
  {color:[.43,.22,.083],roughness:.78,metalness:0}, // primer cross-section
];

// Include indicator boundaries in the mesh so angular and footprint integration
// see the strokes at their actual width. Regular subdivisions resolve curvature.
function divisions(lo,hi,segments,breaks=[]) {
  return [...new Set([...Array.from({length:segments+1},(_,i)=>lo+(hi-lo)*i/segments),...breaks]
    .map(x=>Number(x.toFixed(9))))].sort((a,b)=>a-b);
}
const inRange=(x,lo,hi)=>x>lo && x<hi;
const topMark=(u,v)=>inRange(u,.454,.486)&&inRange(v,-.195,.065) ||
                     inRange(u,.454,.586)&&inRange(v,.033,.065);
const oxideMark=(u,v)=>inRange(u,.776,.804)&&inRange(v,-.055,.155) ||
                       inRange(u,.776,.854)&&inRange(v,.123,.155);

export function createLipTransport({lift=.3475,curl=2.2367,thickness=.012}={}) {
  if(!Number.isFinite(lift)||lift<.18||lift>.58 || !Number.isFinite(curl)||curl<0||curl>2.4 ||
     !Number.isFinite(thickness)||thickness<=0||thickness>.06)throw Error('Lip requires lift 0.18–0.58, curl 0–2.4 rad and film thickness above zero through 0.06');
  const triangles=[];
  function quad(a,b,c,d,materialIndex,identity){
    triangles.push({a,b,c,materialIndex,identity},{a,b:c,c:d,materialIndex,identity});
  }
  const mean=Math.asin(lift/(curl===0?1:Math.sin(curl/2)/(curl/2)));
  function skin(u,v,height) {
    const [x,y]=section(lift,curl,u);
    const angle=mean+curl*(.5-u);
    return [x-height*Math.sin(angle),y+height*Math.cos(angle),v];
  }
  function surface(us,vs,point,finish,reverse=false){
    for(let i=1;i<us.length;i++)for(let j=1;j<vs.length;j++){
      const u0=us[i-1],u1=us[i],v0=vs[j-1],v1=vs[j];
      const a=point(u0,v0),b=point(u0,v1),c=point(u1,v1),d=point(u1,v0);
      const [material,id]=finish((u0+u1)/2,(v0+v1)/2);
      if(reverse)quad(a,d,c,b,material,id);else quad(a,b,c,d,material,id);
    }
  }
  const us=divisions(0,1,96,[.159,.201,.258,.282,.454,.486,.586]);
  const vs=divisions(-.47,.47,1,[-.195,.033,.065]);
  surface(us,vs,(u,v)=>skin(u,v,thickness),(u,v)=>topMark(u,v)?[1,'enamel-mark']:[0,'enamel']);
  surface(us,vs,(u,v)=>skin(u,v,0),u=>inRange(u,.159,.201)||inRange(u,.258,.282)?[3,'underside-mark']:[2,'underside'],true);
  for(const side of [-.47,.47]){
    for(let i=1;i<us.length;i++)quad(skin(us[i-1],side,0),skin(us[i],side,0),
      skin(us[i],side,thickness),skin(us[i-1],side,thickness),6,'primer-edge');
  }
  for(const end of [0,1])for(let j=1;j<vs.length;j++)quad(skin(end,vs[j-1],0),skin(end,vs[j],0),
    skin(end,vs[j],thickness),skin(end,vs[j-1],thickness),6,'primer-edge');
  const gx=divisions(-.58,1.54,92,[0,.776,.804,.854]);
  const gz=divisions(-.825,.825,68,[-.055,.123,.155]);
  function oxide(x,z) {
    // Shallow pitting below the bond plane, continuous across the pigment edge.
    const grain=Math.sin(64*x+2*Math.sin(31*z))*Math.sin(77*z-.6*Math.sin(27*x));
    const pits=(.5+.5*grain)**3;
    const bond=Math.min(1,Math.abs(x)/.06);
    return [x,-bond*(.001+.006*pits),z];
  }
  surface(gx,gz,oxide,(u,v)=>oxideMark(u,v)?[5,'oxide-mark']:[4,'oxide']);
  return {schema:'kaminos.paint-lip-transport.v1',config:{lift,curl,thickness},materials,triangles};
}

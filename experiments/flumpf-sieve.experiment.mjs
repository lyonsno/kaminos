import {
  BoxGeometry, CylinderGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, OctahedronGeometry,
} from '../lib/three.core.js';
import {StorageInstancedBufferAttribute} from '../lib/three.webgpu.js';
import {ashHash} from '../ash/atmosphere-plan.mjs';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';

// Slots in a steel sheet. The gap in the right stroke holds the P counter.
const slots=[
  '#######..##.......##...##..##.....##..######...#######',
  '#######..##.......##...##..###...###..#######..#######',
  '##.......##.......##...##..###...###..##...##..##.....',
  '##.......##.......##...##..####.####..##.......##.....',
  '##.......##.......##...##..####.####..##...##..##.....',
  '######...##.......##...##..##.###.##..#######..######.',
  '######...##.......##...##..##.###.##..######...######.',
  '##.......##.......##...##..##..#..##..##.......##.....',
  '##.......##.......##...##..##.....##..##.......##.....',
  '##.......##.......##...##..##.....##..##.......##.....',
  '##.......#######..#######..##.....##..##.......##.....',
  '##.......#######...#####...##.....##..##.......##.....',
];
const columns=slots[0].length,rows=slots.length,pitch=.05,height=.34,thickness=.018,dt=1/30;
const width=(columns+4)*pitch,depth=(rows+4)*pitch;
const steel=(color,metalness=.45)=>new MeshStandardMaterial({color,roughness:.52,metalness});

function makePlate(solid){
  const runs=[];
  for(let j=0;j<rows+4;j++){
    let i=0;
    while(i<columns+4){
      const start=i;
      while(i<columns+4 && solid(i,j))i++;
      if(i>start)runs.push([start,i,j]);
      i++;
    }
  }
  const plate=new InstancedMesh(new BoxGeometry(),steel(0x33535b),runs.length);
  const transform=new Matrix4();
  runs.forEach(([a,b,j],i)=>{
    transform.makeScale((b-a)*pitch,thickness,pitch)
      .setPosition((a+b)*pitch/2-width/2,height-thickness/2,(j+.5)*pitch-depth/2);
    plate.setMatrixAt(i,transform);
  });
  plate.name='Perforated steel';
  plate.receiveShadow=true;
  return plate;
}

export function createSieve({scatter=true}={}){
  const solid=(i,j)=>slots[j-2]?.[i-2]!=='#';
  const plate=makePlate(solid);
  const field=createFlumpf({rail:null,depth:4,tileSize:16*pitch/3,receivers:[{
    id:'stencil',minX:-width/2,minZ:-depth/2,width:columns+4,depth:rows+4,pitch,bareMaxY:height,
    sample(x,z){return solid(Math.floor((x+width/2)/pitch),Math.floor((z+depth/2)/pitch)) ? height : -Infinity;},
  }]});
  // Stratify a full rectangular shower, independent of the openings.
  // Shuffle without replacement so a partial pour has no marching rows.
  const nx=3*columns,nz=3*rows,count=nx*nz;
  const order=Uint32Array.from({length:count},(_,i)=>i);
  let cursor=0,issued=0,volume=0;
  // Approximate a grazing bounce and the small wake under a cut edge.
  // Only the outer third of a slot facing steel participates. Seed by
  // position and layer so the same shower replays at any display rate.
  const exitPlane=scatter && {y:height-thickness,deflect(q){
    const u=q.x/pitch+columns/2,v=q.z/pitch+rows/2;
    const i=Math.floor(u),j=Math.floor(v);
    if(solid(i+2,j+2))return;
    const du=u-i-.5,dv=v-j-.5;
    const x=Math.abs(du)>1/6 && solid(i+2+Math.sign(du),j+2) ? Math.sign(du) : 0;
    const z=Math.abs(dv)>1/6 && solid(i+2,j+2+Math.sign(dv)) ? Math.sign(dv) : 0;
    if(!x && !z)return;
    const proximity=3*(Math.max(x*du,z*dv)-1/6);
    const seed=2*(issued+Math.floor(3*u)+nx*Math.floor(3*v));
    const bounce=2*ashHash(seed)-1;
    const normal=bounce*Math.abs(bounce),tangent=ashHash(seed+1)-.5;
    const speed=(.055+.105*proximity)/Math.hypot(x,z);
    q.vx=speed*(x*normal-z*tangent);
    q.vz=speed*(z*normal+x*tangent);
  }};
  const active=()=>cursor<issued || field.active();
  function pour(){issued+=count;}
  function step(){
    const stop=Math.min(issued,cursor+36);
    while(cursor<stop){
      const i=cursor%count,j=i+Math.floor(ashHash(cursor+1)*(count-i));
      const k=order[j];
      order[j]=order[i];order[i]=k;
      const u=(k%nx+.12+.76*((cursor*.754877666)%1))-nx/2;
      const v=(Math.floor(k/nx)+.12+.76*((cursor*.569840291)%1))-nz/2;
      const dose=1.25e-6;
      field.emit({x:u*field.pitch,y:height+.32,z:v*field.pitch,volume:dose});
      volume+=dose;cursor++;
    }
    field.advance(dt,exitPlane);
  }
  return {field,plate,pitch,height,rows,columns,scatter,step,active,pour,emitted:()=>volume,
    progress:()=>issued ? cursor/issued : 0,
    dispose(){plate.dispose();plate.geometry.dispose();plate.material.dispose();}};
}

function rig(){
  const root=new Group(),frame=new Group();
  root.name='Flumpf · letter sieve';
  root.add(frame);
  const brass=steel(0xc18c4b,.58),slate=steel(0x202a32,.08);
  function mount(group,geometry,material,x,y,z){
    const part=new Mesh(geometry,material);
    part.position.set(x,y,z);part.receiveShadow=true;group.add(part);
  }
  mount(root,new BoxGeometry(width+.14,.055,depth+.14),slate,0,-.0275,0);
  for(const sign of [-1,1]){
    mount(root,new BoxGeometry(width+.14,.014,.012),brass,0,-.016,sign*(depth+.14)/2);
    mount(frame,new BoxGeometry(width+.04,.034,.02),brass,0,height-.009,sign*(depth+.02)/2);
    mount(frame,new BoxGeometry(.02,.034,depth),brass,sign*(width+.02)/2,height-.009,0);
    for(const side of [-1,1]){
      const x=sign*(width/2-.04),z=side*(depth/2-.04);
      mount(frame,new CylinderGeometry(.018,.024,height,16),brass,x,height/2,z);
      mount(frame,new CylinderGeometry(.028,.028,.014,6),brass,x,height+.007,z);
    }
  }
  return {root,frame};
}

export default {
  id:'flumpf-sieve',title:'Flumpf — letter sieve',
  async create({host,record}){
    const session=await host.scene.open();
    const {root,frame}=rig();
    const base=host.scene.ground().height+.06;
    root.position.y=base;
    const surface=createSupportPatchSurface({batchFloor:true});
    root.add(surface.root);
    const grain=new OctahedronGeometry(.0036),powder=steel(0xe6d7bc,0);
    const matrix=new Matrix4();
    let sieve,flakes,asset,paused,showPlate,elapsed,autoReveal;
    let status,pauseButton,cutawayButton,pourButton,scatterButton;
    function read(){
      const {field}=sieve;
      return {fixtureId:asset?.id,active:sieve.active(),paused,showPlate,scatter:sieve.scatter,airborne:field.parcels.length,
        emitted:sieve.emitted(),volume:field.volume(),floorPatches:field.patchCount('floor'),
        caughtPatches:field.footprints[0].count,progress:sieve.progress(),view:session.readView()};
    }
    function refresh(){
      frame.visible=showPlate;
      for(const mesh of surface.root.children)if(mesh.userData.ashReceiver==='stencil')mesh.visible=showPlate;
      if(status){
        const s=read();
        pauseButton.textContent=paused?'Resume':'Pause';
        pauseButton.disabled=!s.active;
        pourButton.disabled=s.active;
        scatterButton.textContent=s.scatter?'Restart without scatter':'Restart with scatter';
        cutawayButton.textContent=showPlate?'See through plate':'Show plate';
        const phase=paused?'Paused':!s.active?'Settled':s.progress<1?'Sifting':'Settling';
        status.textContent=(s.scatter?'Edge scatter':'Straight fall')+' · '+phase+' · '+Math.round(100*s.progress)+'% poured · '+s.airborne+' in flight';
      }
      session.redraw();
    }
    function redraw(){
      const {field}=sieve;
      surface.update(field);
      const flying=field.parcels;
      if(flying.length && (!flakes || flying.length>flakes.instanceMatrix.count)){
        if(flakes){root.remove(flakes);flakes.dispose();}
        flakes=new InstancedMesh(grain,powder,flying.length*2);
        flakes.instanceMatrix=new StorageInstancedBufferAttribute(flakes.instanceMatrix.array,16);
        flakes.frustumCulled=false;
        root.add(flakes);
      }
      if(flakes){
        flakes.count=flying.length;
        for(let i=0;i<flying.length;i++){
          const p=flying[i];
          flakes.setMatrixAt(i,matrix.makeTranslation(p.x,p.y,p.z));
        }
        flakes.visible=flakes.count>0;
        if(flakes.visible)flakes.instanceMatrix.needsUpdate=true;
      }
      if(!sieve.active() && autoReveal)showPlate=false;
      refresh();
    }
    function start(){
      paused=false;elapsed=0;autoReveal=true;showPlate=true;
      sieve.pour();
      redraw();
    }
    function reset(scatter=sieve?.scatter){
      if(sieve){frame.remove(sieve.plate);sieve.dispose();}
      sieve=createSieve({scatter});frame.add(sieve.plate);start();
    }
    function applied(kind,value){
      record({kind:'flumpf.sieve.'+kind,phase:'applied',effective:value});
      return read();
    }
    const operations={
      setPaused(value){
        if(typeof value!=='boolean' || !sieve.active())throw Error('Pause or resume an active pour');
        paused=value;refresh();return applied('pause',value);
      },
      setPlate(value){
        if(typeof value!=='boolean')throw Error('Choose plate visibility');
        autoReveal=false;showPlate=value;refresh();return applied('plate',value);
      },
      pour(){
        if(sieve.active())throw Error('Let this pour settle first');
        start();return applied('pour',true);
      },
      reset(){reset();return applied('reset',true);},
      restartWithScatter(value){
        if(typeof value!=='boolean')throw Error('Choose whether to scatter ash at the edges');
        reset(value);return applied('scatter',value);
      },
    };
    async function dispose(){
      surface.dispose();
      if(!flakes){grain.dispose();powder.dispose();}
      await session.dispose();
    }
    try{
      reset();
      asset=await session.attach(root,{owned:true,presentation:true,metadata:{label:root.name,source:'flumpf:sieve',type:'experiment'}});
      session.setView({position:[0,base+4.15,2.8],target:[0,base+.12,0]});
      session.onFrame(({deltaSeconds})=>{
        if(paused || !sieve.active())return;
        elapsed+=Math.min(deltaSeconds,.1);
        if(elapsed<dt)return;
        while(elapsed>=dt && sieve.active()){sieve.step();elapsed-=dt;}
        redraw();
      });
    }catch(error){await dispose();throw error;}
    return {
      read,operations,dispose,
      mount({root,document,invoke}){
        const intro=document.createElement('p');
        intro.textContent='A shower falls across the entire sheet. The plate and the ash it catches hide after the pour. Peek underneath at any time.';
        status=document.createElement('p');
        function button(label,op,args=()=>[]){
          const b=document.createElement('button');
          b.type='button';b.textContent=label;
          b.addEventListener('click',()=>invoke(op,...args()).catch(e=>{status.textContent=e.message;}));
          return b;
        }
        pauseButton=button('Pause','setPaused',()=>[!paused]);
        cutawayButton=button('See through plate','setPlate',()=>[!showPlate]);
        pourButton=button('Sift another layer','pour');
        scatterButton=button('Restart without scatter','restartWithScatter',()=>[!sieve.scatter]);
        root.append(intro,pauseButton,cutawayButton,pourButton,button('Start over','reset'),scatterButton,status);
        refresh();
      },
    };
  },
};

import {BoxGeometry,Group,Mesh,MeshStandardMaterial} from '../lib/three.core.js';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';
import {makeKilnFixture} from './flumpf-kiln-fixture.mjs';
import {grateIndex,grateSurface} from './flumpf-grate-support.mjs';

const x=-1.38,release=2.6285465751946706,dose=1.5e-6;
const sites=[1.23,1.52,1.5015,1.7715,1.917,2.053];
const methods=new Map([['faces','Actual faces'],['layers','35 mm layers'],['layers5','7 mm layers'],['yard','Current yard']]);

// Same emitter, pose, solver clock and settling rule as the firing-yard
// reproduction. Isolate one stream so unrelated piles never merge.
export function createGratePour(receiver){
  let previous,index;
  return (method,offset,z,count,lift=0)=>{
    if(![0,.12].includes(lift) || !methods.has(method) || ![0,.5].includes(offset) || !sites.includes(z) ||
       !Number.isInteger(count) || count<1 || count>40)throw Error('Invalid grate replay');
    const chart={...receiver,width:receiver.width+1,depth:receiver.depth+1,
      minX:receiver.minX-offset*receiver.pitch,minZ:receiver.minZ-offset*receiver.pitch};
    // Raise the casting and emitter together over an independent catch tray.
    // Leave the original placement available to see floor interpenetration.
    if(lift){
      chart.bareMaxY+=lift;
      chart.sample=(x,z)=>receiver.sample(x,z)+lift;
      chart.heights=(x,z,oriented)=>receiver.heights(x,z,oriented).map(h=>
        oriented ? {...h,y:h.y+lift} : h+lift);
      chart.visitGeometry=visit=>receiver.visitGeometry((geom,matrix,material)=>{
        const frame=matrix.clone();
        frame.elements[13]+=lift;
        visit(geom,frame,material);
      });
    }
    if(method!=='yard'){
      const key=method+'/'+offset+'/'+lift;
      if(previous!==key){index=grateIndex(chart,method);previous=key;}
      chart.createSurface=(g,p)=>grateSurface(g,index,p);
    }
    const field=createFlumpf({rail:null,receivers:[chart],depth:4,poreFraction:.25});
    const surface=field.footprints[0],bare=field.column(x,z).y;
    let firstSpill=null;
    for(let k=1;k<=count;k++){
      field.emit({x,z,y:release+lift,volume:dose,floorLevel:4});
      while(field.active())field.advance(1/30);
      if(firstSpill===null && field.settlement().footprintShedVolume>1e-12)firstSpill=k;
    }
    // The bar tops are at 111 mm and the lower skin around 10 mm.
    let upper=0,lower=0;
    for(const c of surface.occupied()){
      const amount=(c.volume??c.thickness*surface.cellArea(c))+c.closed;
      if(c.y>lift+.06)upper+=amount;
      else lower+=amount;
    }
    const floor=field.patches('floor').reduce((v,c)=>v+c.volume+c.closed,0);
    if(Math.abs(upper+lower+floor-count*dose)>1e-12)throw Error('Grate replay lost stock');
    return {field,method,offset,x,z,count,lift,firstSpill,bare,height:field.column(x,z).y,upper,lower,floor};
  };
}

export default {
  id:'flumpf-grate',title:'Flumpf — grate spill',
  async create({host,record}){
    const session=await host.scene.open();
    const root=new Group(),base=host.scene.ground().height+.01;
    root.name='Cast-iron grate · isolated pour';
    root.position.y=base;
    const surface=createSupportPatchSurface({batchFloor:true});
    const tray=new Mesh(new BoxGeometry(1.25,.02,1.38),new MeshStandardMaterial({color:0x68625e}));
    tray.position.set(x,-.01,1.64);
    tray.receiveShadow=true;
    let grate,originalY,asset,pour,result,status,controls,hide;
    function read(){
      return {...result,metal:grate.visible,fixtureId:asset?.id,view:session.readView()};
    }
    function focus(wide=false){
      const z=wide?1.64:result.z,offset=z<1.64?-1:1;
      session.setView({position:wide?[x+.54,base+.93,z+.78]:[x+.064,base+result.lift+.211,z+offset*.152],
        target:[x,base+(wide ? .05+result.lift*.5 : .093+result.lift),z]});
    }
    function refresh(){
      if(status){
        const {method,offset,z,count,lift,bare,upper,lower,floor,firstSpill}=result;
        controls.forEach((c,i)=>{c.value=String([method,offset,z,count,lift][i]);});
        hide.textContent=grate.visible?'Hide metal':'Show metal';
        const cm=v=>(v*1e6).toFixed(2);
        status.textContent='First contact '+(bare*1e3).toFixed(2)+' mm · '+(firstSpill?'first spill on drop '+firstSpill:'no spill')+
          '\nBars '+cm(upper)+' · lower metal '+cm(lower)+' · floor '+cm(floor)+' cm³'+
          (lift?'':'\nYard height can let floor ash overlap the casting.')+
          (firstSpill && method!=='yard'?'\nSpill marks departure. Later slides and catches are estimates where metal surfaces overlap.':'');
      }
      session.redraw();
    }
    function replay(method,offset,z,count,lift){
      const {field,...state}=pour(method,offset,z,count,lift);
      grate.position.y=originalY+lift;
      surface.update(field);
      const move=result?.z!==z || result.lift!==lift;
      result=state;
      if(move)focus();
      refresh();
    }
    function applied(kind){
      record({kind:'flumpf.grate.'+kind,phase:'applied',effective:read()});
      return read();
    }
    async function dispose(){surface.dispose();await session.dispose();}
    try{
      const fixture=await makeKilnFixture(root,true,{grateOnly:true});
      const receiver=fixture.receivers[0];
      grate=root.getObjectByName(receiver.id);
      originalY=grate.position.y;
      pour=createGratePour(receiver);
      root.add(tray,surface.root);
      asset=await session.attach(root,{owned:true,presentation:true,metadata:{label:root.name,source:'flumpf:grate',type:'experiment'}});
      replay('faces',0,sites[0],40,.12);
    }catch(error){await dispose();throw error;}
    return {
      read,dispose,
      operations:{
        replay({method,offset,z,count,lift=result.lift}){replay(method,offset,z,count,lift);return applied('replay');},
        toggleMetal(){grate.visible=!grate.visible;refresh();return applied('metal');},
        focus(wide){focus(wide);refresh();return applied('focus');},
      },
      mount({root,document,invoke}){
        const intro=document.createElement('p');
        intro.textContent='Each 1.5 cm³ drop comes to rest before the next. Changing a setting replays the pour. Grid shifts leave the casting fixed.';
        status=document.createElement('p');
        status.style.whiteSpace='pre-line';
        const call=(...args)=>invoke(...args).catch(e=>{status.textContent=e.message;});
        function menu(name,options){
          const select=document.createElement('select');
          select.setAttribute('aria-label',name);
          for(const [value,label] of options){
            const option=document.createElement('option');
            option.value=value;option.textContent=label;select.append(option);
          }
          select.addEventListener('change',()=>{
            const [offset,z,count,lift]=controls.slice(1).map(c=>Number(c.value));
            call('replay',{method:controls[0].value,offset,z,count,lift});
          });
          return select;
        }
        function button(label,...args){
          const b=document.createElement('button');
          b.type='button';b.textContent=label;b.addEventListener('click',()=>call(...args));return b;
        }
        controls=[menu('Support',methods),menu('Grid',[[0,'Original grid'],[.5,'Shift by 17.5 mm']]),
          menu('Drop site',sites.map(z=>[z,'Z '+z+' m'])),menu('Dose',Array.from({length:40},(_,i)=>[i+1,i===0?'1 drop':(i+1)+' drops'])),
          menu('Placement',[[.12,'Raised 120 mm over tray'],[0,'Yard height · overlap possible']])];
        hide=button('Hide metal','toggleMetal');
        root.append(intro,...controls,status,hide,button('Close up','focus',false),button('Whole grate','focus',true));
        refresh();
      },
    };
  },
};

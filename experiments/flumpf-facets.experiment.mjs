import {BoxGeometry,CylinderGeometry,Group,Mesh,MeshStandardMaterial,Plane,Raycaster,Vector2,Vector3} from '../lib/three.core.js';
import {createFlumpf} from '../ash/support-patches.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {createFacetInspection,facetParameters,facetViews} from '../ash/facet-response.mjs';
import {moveShoe} from './flumpf-shoe-fixture.mjs';
import {registerViewportComparison} from '../src/viewport-comparison.mjs';

const powderViews=['scale','response','powder'];
const pairViews=['compare','fit','scale','response'];
const starting={feet:[.055,.031,.085],disk:[-.12,.047,-.08]};
function makeTool(id,base){
  const root=new Group(), material=new MeshStandardMaterial({color:id==='feet'?0x93562c:0x536571,roughness:.65});
  const part=(g,x,y,z)=>{const mesh=new Mesh(g,material);mesh.position.set(x,y,z);root.add(mesh);};
  if(id==='feet'){
    for(const x of [-.055,.055])part(new BoxGeometry(.036,.033,.052),x,.0165,0);
    part(new BoxGeometry(.157,.023,.044),0,.044,0);
  } else part(new CylinderGeometry(.055,.055,.04,24),0,.02,0);
  root.name=id==='feet'?'Two-foot scraper':'Round press';
  const reference=bakeUnderside(root);
  const tool={id,root,reference,map:reference};
  resetTool(tool,base);
  return tool;
}
function resetTool(tool,base){
  const position=starting[tool.id].slice();
  tool.root.position.set(position[0],base+position[1],position[2]);
  tool.root.rotation.set(0,0,0);tool.root.scale.setScalar(1);
  tool.map=tool.reference;tool.pose={position,yaw:0,pitch:0,roll:0,scale:[1,1,1]};
}
export function makeFacetBed(feet=makeTool('feet',0)){
  const field=createFlumpf({rail:null,floorHistory:true,poreFraction:.25});
  const h=.04, p=field.pitch;
  for(let i=-19;i<19;i++)for(let j=-13;j<13;j++)
    field.add('floor',(i+.5)*p,(j+.5)*p,h*p*p);
  const to=starting.feet, from=[to[0],to[1],-.17];
  field.sweep(from,to,feet.reference.radius,shoeSweep(feet.reference,from,to,0));
  return field;
}

function installToolDrag({renderer,camera},tools,select,refresh){
  const canvas=renderer.domElement,ray=new Raycaster(),pointer=new Vector2();
  const plane=new Plane(new Vector3(0,1,0)),point=new Vector3();
  const abort=new AbortController(), options={capture:true,signal:abort.signal};
  let drag=null, suppressClick=false;
  function aim(e){
    const r=canvas.getBoundingClientRect();
    pointer.set(2*(e.clientX-r.left)/r.width-1,1-2*(e.clientY-r.top)/r.height);
    ray.setFromCamera(pointer,camera);
    return r;
  }
  const consume=e=>{e.preventDefault();e.stopImmediatePropagation();};
  canvas.addEventListener('pointerdown',e=>{
    suppressClick=false;
    if(drag || e.button!==0 || e.altKey || e.metaKey || e.ctrlKey)return;
    const r=aim(e), hit=ray.intersectObjects(tools.map(t=>t.root),true)[0];
    if(!hit)return;
    const tool=tools.find(t=>t.root===hit.object.parent);
    if(!tool)return;
    plane.constant=-hit.point.y;
    const heightPerPixel=2*camera.position.distanceTo(hit.point)*Math.tan(camera.fov*Math.PI/360)/(camera.zoom*r.height);
    drag={id:e.pointerId,tool,anchor:hit.point,origin:tool.root.position.clone(),startY:e.clientY,vertical:e.shiftKey,heightPerPixel};
    consume(e);canvas.setPointerCapture(e.pointerId);select(tool);
  },options);
  canvas.addEventListener('pointermove',e=>{
    if(drag?.id!==e.pointerId)return;
    consume(e);
    if(drag.vertical)drag.tool.root.position.y=drag.origin.y+(drag.startY-e.clientY)*drag.heightPerPixel;
    else {
      aim(e);
      if(!ray.ray.intersectPlane(plane,point))return;
      drag.tool.root.position.copy(drag.origin).add(point.sub(drag.anchor));
    }
    refresh(drag.tool);
  },options);
  const finish=e=>{
    if(drag?.id!==e.pointerId)return;
    consume(e);drag=null;suppressClick=true;
    if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId);
  };
  for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,finish,options);
  canvas.addEventListener('click',e=>{if(suppressClick){consume(e);suppressClick=false;}},options);
  return ()=>{if(drag && canvas.hasPointerCapture(drag.id))canvas.releasePointerCapture(drag.id);abort.abort();};
}

export default {
  id:'flumpf-facets',title:'Flumpf — ash facets and their integral',
  async create({host,inputs={},record,updateInputs}){
    const inspection=createFacetInspection(inputs.parameters);
    inspection.set(inputs.view??'compare');
    const session=await host.scene.open(), base=host.scene.ground().height+.025;
    const tray=new Group();tray.name='Ash bed';tray.position.y=base;
    const plate=new Mesh(new BoxGeometry(.82,.022,.58),new MeshStandardMaterial({color:0x393e43,roughness:.96}));
    plate.position.y=-.011;tray.add(plate);
    const surface=createSupportPatchSurface({inspection,packingRelief:false});tray.add(surface.root);
    const tools=['feet','disk'].map(id=>makeTool(id,base));
    let field=makeFacetBed(tools[0]), bedHandle, stopComparison, stopDrag, elapsed=0, lastContact=null;
    let sync=()=>{}, bindings=[];
    const render=()=>{surface.update(field);session.redraw();};
    const comparison=()=>{
      const pair=pairViews.includes(inspection.mode);
      if(pair && !stopComparison){
        stopComparison=registerViewportComparison(host.scene.rendering().renderer,2,
          (index,draw)=>index===1?inspection.drawIntegral(surface.root,draw):draw());
      } else if(!pair && stopComparison){stopComparison();stopComparison=null;}
    };
    const read=()=>({view:inspection.mode,parameters:inspection.read(),lastContact,
      ashResponse:{kind:['normals','fitError'].includes(inspection.mode)?'diagnostic':pairViews.includes(inspection.mode)?'comparison':'analytic',neural:false,label:facetViews[inspection.mode],
        ...(powderViews.includes(inspection.mode)?{light:'lab',knotPitch:inspection.read().spacing/2.5/inspection.read().reduction}:{})},
      tools:tools.map(t=>({id:t.id,objectId:t.handle.id,position:t.pose.position.slice()})),
      volume:field.volume(),surface:surface.read()});
    function work(tool){
      const result=moveShoe(field,tool,base);
      if(!result)return false;
      lastContact=result;
      record({kind:'flumpf.facetStroke',phase:'applied',target:tool.handle.id,effective:{...result,pose:tool.pose}});
      return true;
    }
    function changed(){
      sync();session.redraw();
      updateInputs?.({...inputs,view:inspection.mode,parameters:inspection.read()});
    }
    const operations={
      setParameters(changes){inspection.configure(changes);changed();record({kind:'flumpf.facetParameters',phase:'applied',target:bedHandle.id,effective:inspection.read()});return read();},
      setView(view){inspection.set(view);comparison();changed();record({kind:'flumpf.facetView',phase:'applied',target:bedHandle.id,effective:view});return read();},
      moveTool({id,position,yaw}){
        const tool=tools.find(t=>t.id===id);
        if(!tool||!Array.isArray(position)||position.length!==3||!position.every(Number.isFinite)||(yaw!==undefined&&!Number.isFinite(yaw)))throw Error('Invalid ash tool pose');
        tool.root.position.set(position[0],base+position[1],position[2]);
        if(yaw!==undefined)tool.root.rotation.y=yaw;
        host.scene.refreshPresentation(tool.handle);work(tool);render();return read();
      },
      resetBed(){
        for(const t of tools){resetTool(t,base);host.scene.refreshPresentation(t.handle);}
        field=makeFacetBed(tools[0]);lastContact=null;elapsed=0;render();
        const state=read();record({kind:'flumpf.facetReset',phase:'applied',target:bedHandle.id,effective:state});return state;
      },
    };
    async function dispose(){
      stopDrag?.();
      stopComparison?.();stopComparison=null;
      for(const drag of bindings)drag?.dispose?.();
      surface.dispose();await session.dispose();
    }
    try{
      bedHandle=await session.attach(tray,{owned:true,presentation:true,metadata:{label:tray.name}});
      for(const t of tools)t.handle=await session.attach(t.root,{owned:true,metadata:{label:t.root.name,type:'experiment'}});
      host.scene.select(tools[0].handle.id);
      session.setView({position:[.02,base+1.10,.84],target:[0,base+.037,-.02]});
      render();comparison();
      stopDrag=installToolDrag(host.scene.rendering(),tools,t=>host.scene.select(t.handle.id),t=>{
        host.scene.refreshPresentation(t.handle);
        if(work(t))render();
      });
      session.onFrame(({deltaSeconds})=>{
        let changed=false;
        for(const t of tools)if(work(t))changed=true;
        if(field.active()){
          elapsed+=Math.min(deltaSeconds,.1);
          while(elapsed>=1/30){field.advance(1/30);elapsed-=1/30;changed=true;}
        } else elapsed=0;
        if(changed)render();
      });
    } catch(error){await dispose();throw error;}
    return {operations,read,dispose,mount({document,root,invoke}){
      const intro=document.createElement('p');
      intro.textContent='Drag to scrape. Shift-drag down to press or up to lift.';
      const identity=document.createElement('strong');
      identity.style.cssText='display:block;margin:6px 0';
      const viewLabel=document.createElement('label'), view=document.createElement('select');
      viewLabel.textContent='Ash inspection ';viewLabel.append(view);
      view.setAttribute('aria-label','Ash inspection');
      for(const [value,text] of Object.entries(facetViews)){const option=document.createElement('option');option.value=value;option.textContent=text;view.append(option);}
      const status=document.createElement('p');status.setAttribute('role','status');
      status.style.cssText=intro.style.cssText='font-size:12px;margin:5px 0;line-height:1.4';
      const error=e=>{status.textContent=e.message;};
      view.addEventListener('change',()=>invoke('setView',view.value).catch(error));
      root.append(identity,viewLabel,status,intro);
      const sizes=document.createElement('div');
      sizes.style.cssText='gap:5px;margin:8px 0';
      const buttons=[1,3,10].map(reduction=>{
        const b=document.createElement('button');
        b.textContent=['Full','⅓ size','⅒ size'][[1,3,10].indexOf(reduction)];
        b.addEventListener('click',()=>invoke('setParameters',{reduction}).catch(error));
        sizes.append(b);return {b,reduction};
      });
      root.append(sizes);
      const fields={},rows={};
      for(const [key,spec] of Object.entries(facetParameters)){
        const label=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');
        label.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 0';
        grip.textContent=spec.label;input.type='number';input.min=String(spec.min);input.max=String(spec.max);
        input.step='any';input.className='transform-input';input.style.maxWidth='6em';input.setAttribute('aria-label',spec.label);
        input.addEventListener('input',()=>{if(input.value!=='' && input.validity.valid)invoke('setParameters',{[key]:input.valueAsNumber}).catch(error);});
        input.addEventListener('blur',()=>{input.value=String(inspection.read()[key]);});
        rows[key]=label;fields[key]=input;label.append(grip,input);root.append(label);
        bindings.push(host.controls.installNumberDrag({input,grip,step:spec.step}));
      }
      const reset=document.createElement('button');reset.textContent='Reset ash bed';
      reset.addEventListener('click',()=>invoke('resetBed').catch(error));root.append(reset);
      sync=()=>{view.value=inspection.mode;
        const fit=['fit','fitError'].includes(view.value);
        identity.textContent=fit ? 'Fitted ash · 10 coefficients, no neural model' : 'Analytic facets · no neural model';
        const powder=powderViews.includes(view.value);
        const {reduction,spacing}=inspection.read();
        sizes.style.display=rows.scatter.style.display=rows.reduction.style.display=powder?'flex':'none';
        for(const {b,reduction:r} of buttons){
          b.setAttribute('aria-pressed',String(r===reduction));
          b.style.fontWeight=r===reduction?'bold':'normal';
        }
        if(powder)identity.textContent='Analytic powder · lab light · no neural model';
        rows.width.style.display=powder||['scene','integral','fit','fitError'].includes(view.value)?'none':'flex';
        const privateLight=!['scene','normals'].includes(view.value);
        for(const key of ['azimuth','elevation','fill'])rows[key].style.display=privateLight?'flex':'none';
        if(view.value==='fitError')rows.fill.style.display='none';
        const pitch=(spacing*400/reduction).toFixed(2)+' mm';
        status.textContent=({
          scale:'Same powder and lamp. Left · '+(spacing*400).toFixed(2)+' mm ridge pitch. Right · '+pitch+'. The bed stays fixed.',
          response:'Left · projected facets. Right · powder with diffuse bounces. Same '+pitch+' pitch. Orbit or turn the lamp.',
          powder:'Rough diffuse under the ash lamp. Ridge pitch · '+pitch+'. Set bounce reflectance to zero for direct light.',
          fit:'Left · eight facets weighted by visible area. Right · fitted return. Turn the lamp or orbit to compare. Trained on flat samples at default slopes.',
          fitError:'Brighter ash means a larger difference. Absolute error ×6 before tint and fill.',
          scene:'Scene lights reveal the ridges. Packing and fine texture set the roughness.',compare:'Left · facets. Right · mean light. Scrub in circles, then lift. Set Scrub texture to 0 to see direction alone.',filtered:'Averages small facets first, then fades unresolved ridges.',normals:'RGB shows the local facet normal in world coordinates.',facets:'Unfiltered close view. Zoom in to resolve individual facets.',integral:'Mean of eight facet responses around the local ridge tilt.'})[view.value];
        for(const [key,value] of Object.entries(inspection.read()))if(document.activeElement!==fields[key])fields[key].value=String(value);
      };sync();
    }};
  },
};

import {CanvasTexture,DoubleSide,LinearFilter,Mesh,MeshBasicMaterial,PlaneGeometry,SRGBColorSpace,Raycaster,Vector2,Vector3} from '../../lib/three.core.js';
import {diagnostic} from './diagnostic.mjs';
import {drivesFor} from './chest.mjs';
import {task} from './task.mjs';
import {paint,pick,section} from './plate.mjs';
import {instruments} from './panel.mjs';

const defaults={mode:'hand',side:'both',drive:null,pin:false,inspect:false,tools:false};
function settings(current,patch,ids){
  const t={...current,...patch};
  if(!['hand','drive'].includes(t.mode)||!['left','right','both'].includes(t.side)||
    ![t.pin,t.inspect,t.tools].every(v=>typeof v==='boolean')||
    (t.drive!==null&&!ids.includes(t.drive))||Object.keys(t).some(k=>!(k in defaults)))throw Error('Invalid Hector tool');
  return t;
}

export function hectorExperiment(version){
  const id='hector-'+version,label='Hector '+version,loaded=version==='03';
  const parked=new WeakMap(),ids=drivesFor({chest:loaded}).map(d=>d.name);
  return {id,title:label+(loaded?' · Opposing breaths':' · Will he stand up?'),create};

  async function create({host,inputs,record}) {
    if(!loaded&&inputs.chest!==undefined)throw Error('Chest settings require Hector 03');
    const {document}=host.controls,win=document.defaultView;
    const retained=!Object.keys(inputs).length&&parked.get(document);
    const trial=retained?.trial||diagnostic(loaded&&inputs.chest===undefined?{...inputs,chest:{}}:inputs);
    let tool=settings(defaults,retained?.tool??inputs.tool,ids);
    const session=await host.scene.open(),canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d',{alpha:false}),map=new CanvasTexture(canvas);
    map.colorSpace=SRGBColorSpace;map.generateMipmaps=false;map.minFilter=LinearFilter;
    const mesh=new Mesh(new PlaneGeometry(1,1),new MeshBasicMaterial({map,side:DoubleSide,toneMapped:false}));
    mesh.name=label;mesh.position.y=8;
    const viewCanvas=host.scene.renderer().domElement;
    const {camera}=host.scene.rendering(),ray=new Raycaster();
    const info=document.getElementById('info-bar');
    const checkInfo=()=>info?.toggleAttribute('data-hector-idle',/^(No asset loaded|Selected: Hector 0[23]|Hector 0[23])$/.test(info.textContent.trim()));
    const status=new MutationObserver(checkInfo);
    if(info){status.observe(info,{childList:true,subtree:true,characterData:true});checkInfo();}
    let asset,stop,ui,resize,seat,elapsed=0,skipFrame=true,editing=false,disposed=false;
    let state,view,part=null,hover=null,drag=null,pointer=null,scale=1;
    const listeners=new AbortController();
    const on=(target,name,fn)=>target.addEventListener(name,fn,{capture:true,signal:listeners.signal,passive:false});

    function fit(zoom=1){
      const {clientWidth:w,clientHeight:h}=viewCanvas;
      if(!w||!h)return;
      scale=win.devicePixelRatio||1;
      if(canvas.width!==Math.round(w*scale)||canvas.height!==Math.round(h*scale)){
        map.dispose();canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
        ctx.setTransform(scale,0,0,scale,0,0);
      }
      mesh.scale.set(w/100,h/100,1);mesh.updateMatrixWorld(true);
      const p=mesh.position,d=h/200/Math.tan(Math.PI/9);
      session.setView({position:[p.x,p.y,p.z+d],target:[p.x,p.y,p.z],zoom,fov:40});
      view=null;
    }
    function zoom(factor,anchor){
      if(!Number.isFinite(factor)||factor<=0)throw Error('Invalid zoom');
      const prev=session.readView(),next=Math.max(1,prev.zoom*factor);
      if(!Number.isFinite(next))throw Error('Invalid zoom');
      if(next===1){fit();return;}
      const pos=prev.position.slice(),target=prev.target.slice();
      if(anchor){
        const world=mesh.localToWorld(new Vector3(anchor[0]/view.width-.5,.5-anchor[1]/view.height,0));
        for(const [i,x] of world.toArray().entries()){
          const change=(x-target[i])*(1-prev.zoom/next);pos[i]+=change;target[i]+=change;
        }
      }
      session.setView({...prev,position:pos,target,zoom:next});
    }
    // Use the live scene camera for every pick, including after pan and zoom.
    const rawRaycast=mesh.raycast.bind(mesh);
    function local(event) {
      const r=viewCanvas.getBoundingClientRect();
      ray.setFromCamera(new Vector2(2*(event.clientX-r.left)/r.width-1,1-2*(event.clientY-r.top)/r.height),camera);
      const hits=[];rawRaycast(ray,hits);
      const uv=hits[0]?.uv;
      return uv&&view?[uv.x*view.width,(1-uv.y)*view.height]:null;
    }
    function hitAt(pos) {
      if(!pos||!view)return null;
      const pane=view.panes.find(p=>pos[0]>=p.left&&pos[0]<p.left+p.span);
      if(pane&&tool.mode==='drive'&&tool.drive)return {lane:pane.lane,drive:tool.drive};
      return pick(view,...pos,tool.mode,tool.side);
    }
    // In object mode only the animal belongs to the scene selection.
    mesh.raycast=(raycaster,hits)=>{
      if(!view)return;
      const candidates=[];rawRaycast(raycaster,candidates);
      for(const hit of candidates) {
        const pos=[hit.uv.x*view.width,(1-hit.uv.y)*view.height];
        if(pick(view,...pos,'hand')||pick(view,...pos,'drive'))hits.push(hit);
      }
    };
    function screen([x,y]){
      const ndc=mesh.localToWorld(new Vector3(x/view.width-.5,.5-y/view.height,0)).project(camera);
      const r=viewCanvas.getBoundingClientRect();
      return {x:r.left+(1+ndc.x)*r.width/2,y:r.top+(1-ndc.y)*r.height/2};
    }
    async function targets(){
      // Resolve against the presented camera after layout and ResizeObserver.
      await new Promise(resolve=>win.requestAnimationFrame(()=>win.requestAnimationFrame(resolve)));
      if(disposed)throw Error('Hector is unmounted');
      return view.panes.map(p=>({lane:p.lane,
        nodes:Object.fromEntries(Object.entries(p.nodes).map(([id,point])=>[id,screen(point)])),
        drives:Object.fromEntries(p.strands.map(d=>[d.name,screen(d.handle)]))}));
    }
    function read(){
      return {...trial.read(),objectId:asset?.id,hz:task.hz,editing,grabbing:!!drag,part:part&&{...part},tool:{...tool},view:session.readView()};
    }
    function feedback(){
      hover=editing&&pointer?drag?.hit??hitAt(local(pointer)):null;
      viewCanvas.style.cursor=hover?(hover.lane==='A'?'help':hover.drive?'ns-resize':drag?'grabbing':'grab'):'';
      const rect=viewCanvas.getBoundingClientRect();
      ui?.tooltip(hover,(pointer?.clientX??0)-rect.left,(pointer?.clientY??0)-rect.top,!!drag);
    }
    function draw(seconds=0) {
      if(disposed||!canvas.width)return;
      state=read();
      const tracks=trial.tracks();
      view=section(state,canvas.width/scale,canvas.height/scale,view,drag?0:seconds);
      feedback();
      paint(ctx,view,tracks,{mode:tool.mode,choice:tool.side,hover,part,focusedDrive:tool.drive});
      map.needsUpdate=true;ui?.sync(state,tracks);session.redraw();
    }
    function failure(error){
      if(!trial.read().failure)throw error;
      draw();
      record({kind:id+'.failure',phase:'failed',target:asset.id,effective:state.failure});
    }
    function select(input){
      if(input&&(!['A','B'].includes(input.lane)||(input.lane==='A'&&!state.reference)||
        (input.drive?!ids.includes(input.drive):!Object.hasOwn(state.nodes,input.node))))throw Error('Unknown body component');
      seat.changed(()=>{part=input&&{...input};});
    }
    function enter(){
      if(!editing)host.scene.select(asset.id);
      if(!seat.enter())throw Error('Select Hector before entering component mode');
    }
    function invoke(name,input) {
      if(name==='inspect')return read();
      if(name==='targets')return targets();
      if(name==='exportRun')return trial.invoke(name);
      let result;
      try{
        if(name==='enter')enter();
        else if(name==='frame')fit();
        else if(name==='zoom')zoom(typeof input==='number'?input:input.factor,input?.anchor);
        else if(name==='select')select(input);
        else if(name==='tool'){
          tool=settings(tool,input,ids);
          if(tool.drive&&tool.mode==='drive')select({lane:'B',drive:tool.drive});
        }else{
          if(drag&&!['hold','release','step','rate','play'].includes(name))finish(false);
          result=trial.invoke(name,input);
        }
      }catch(error){failure(error);throw error;}
      if(['step','reset','fresh','sandbox','play','replay','fork','restore','seek','loadRun','restart','rate'].includes(name)){elapsed=0;skipFrame=true;}
      if(['reset','fresh','sandbox','replay','restore','loadRun','solo','fork','seek','restart','step'].includes(name))view=null;
      if(['reset','fresh','sandbox','replay','restore','loadRun','solo'].includes(name)){part=null;tool.pin=false;}
      if(['fresh','reset','sandbox','replay','fork','loadRun','restore'].includes(name))fit();
      draw();
      const {tick,playing,automatic,action,mark,stance,demo,sandbox,held,rate}=state;
      record({kind:id+'.'+name,phase:'applied',target:asset.id,requested:input,
        effective:{bodyHash:state.bodyHash,chest:state.chest,tick,playing,automatic,action,mark,stance,demo,sandbox,held,rate,fork:!!state.reference,tool:{...tool},part}});
      return name==='snapshot'?result:state;
    }
    function finish(pin) {
      if(!drag)return;
      const id=drag.id;drag=null;
      if(viewCanvas.hasPointerCapture(id))viewCanvas.releasePointerCapture(id);
      tool.pin=false;
      invoke('release',{pin});
    }
    function consume(e){e.stopImmediatePropagation();e.preventDefault();}
    function update(e,pos) {
      const {hit,start,node,unit,value}=drag;
      if(hit.node&&pos)invoke('hold',{node:hit.node,x:node.x+(pos[0]-start[0])/unit,y:node.y-(pos[1]-start[1])/unit});
      if(hit.drive)invoke('hold',{drive:hit.drive,value:Math.min(1,Math.max(0,value+(drag.y-e.clientY)/145))});
    }
    function enabled(){return editing&&!disposed&&document.body.dataset.workspace==='workbench'&&host.scene.isVisible(asset.id);}
    on(viewCanvas,'pointerdown',e=>{
      if(!enabled()||drag||e.button!==0||e.altKey||e.ctrlKey||e.metaKey)return;
      const pos=local(e),hit=hitAt(pos);if(!hit)return;
      consume(e);pointer=e;invoke('select',hit);
      if(hit.lane==='A'||state.failure)return;
      drag={id:e.pointerId,start:pos,hit,node:state.nodes[hit.node],unit:view.unit,y:e.clientY,value:state.action[ids.indexOf(hit.drive)]};
      viewCanvas.setPointerCapture(e.pointerId);
      update(e,pos);
    });
    on(viewCanvas,'pointermove',e=>{
      if(!enabled()||drag&&drag.id!==e.pointerId)return;
      pointer=e;
      if(drag){consume(e);update(e,local(e));}
      else draw();
    });
    on(viewCanvas,'pointerup',e=>{
      if(drag?.id!==e.pointerId)return;
      consume(e);finish(e.shiftKey||tool.pin);
    });
    for(const name of ['lostpointercapture','pointercancel'])on(viewCanvas,name,e=>{
      if(drag?.id===e.pointerId)finish(false);
    });
    on(viewCanvas,'pointerleave',()=>{if(!drag&&pointer){pointer=null;draw();}});
    on(win,'blur',()=>{pointer=null;finish(false);});
    on(document,'visibilitychange',()=>{skipFrame=true;if(document.hidden)finish(false);});
    on(viewCanvas,'wheel',e=>{
      if(!enabled()||e.shiftKey||e.altKey||!e.deltaY)return;
      const anchor=local(e);if(!anchor)return;
      consume(e);
      if(!drag)invoke('zoom',{factor:Math.exp(-e.deltaY*(e.deltaMode?.06:.002)),anchor});
    });
    on(win,'keydown',e=>{
      if(!enabled()||e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.target.closest?.('input,select,textarea,[contenteditable=true],dialog'))return;
      if(e.code==='Escape'&&drag){consume(e);finish(false);}
      if(e.code==='Space'&&!e.target.closest?.('button,summary')){consume(e);invoke('play',!state.playing);}
    });
    async function dispose(){
      if(disposed)return;
      finish(false);disposed=true;
      listeners.abort();viewCanvas.style.cursor='';status.disconnect();info?.removeAttribute('data-hector-idle');
      if(state)parked.set(document,{trial,tool:{...tool,pin:false}});
      stop?.();resize?.disconnect();seat?.dispose();ui?.dispose();
      if(!asset){map.dispose();mesh.material.dispose();mesh.geometry.dispose();}
      await session.dispose();
    }
    try{
      asset=await session.attach(mesh,{owned:true,metadata:{type:'experiment',label:mesh.name,source:'experiment:'+id}});
      fit();draw();
      seat=host.controls.components.register(asset.id,{
        target:()=>null,inspect:()=>({part}),
        enter(){editing=true;draw();},
        exit(){editing=false;pointer=null;finish(false);draw();},
        pick(event){
          if(!enabled()||drag)return;
          const hit=hitAt(local(event));
          if(hit&&!part)invoke('select',hit);
        },
        selectAll(action){if(action==='deselect')invoke('select',null);},
      });
      enter();
      resize=new ResizeObserver(()=>{
        if(!viewCanvas.clientWidth||!viewCanvas.clientHeight)return;
        if(Math.round(viewCanvas.clientWidth*scale)===canvas.width&&Math.round(viewCanvas.clientHeight*scale)===canvas.height)return;
        finish(false);fit();draw();
      });
      resize.observe(viewCanvas);
      stop=session.onFrame(({deltaSeconds})=>{
        if(!state.playing||document.hidden||skipFrame){skipFrame=false;return;}
        elapsed+=deltaSeconds*task.hz*state.rate;
        const ticks=Math.floor(elapsed);
        if(ticks>0){
          elapsed-=ticks;
          try{trial.advance(ticks);}catch(error){failure(error);return;}
          draw(deltaSeconds);
        }
      });
      draw();
    }catch(error){await dispose();throw error;}
    const names=['play','step','reset','fresh','frame','snapshot','restore','fork','solo','inspect','applyAction','automatic',
      'replay','sandbox','tool','select','targets','enter','hold','release','unpin','rate','seek','restart','loadRun','exportRun','zoom'];
    return {read,dispose,operations:Object.fromEntries(names.map(name=>[name,input=>invoke(name,input)])),
      mount({root,invoke}){
        ui=instruments({controls:host.controls,asset,root,invoke,initial:state});
        draw();
      }};
  }
}
export default hectorExperiment('02');

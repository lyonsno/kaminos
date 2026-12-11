import {Group, Mesh, Raycaster, Vector2, Vector3} from '../lib/three.webgpu.js';
import {comparisonCrops,registerViewportComparison} from '../viewport-comparison.mjs';
import {recipe,width,length,sample,scoreSegment} from './coating-peel/spray-cure.mjs';
import {makeCoupon,makeLamp} from './coating-peel/spray-display.mjs';
import {drawSection} from './coating-peel/spray-profile.mjs';

const id='spray-cure',title='Sprayed enamel · cure and score',defaultLamp=[-80,58];
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
import {form} from './coating-peel/form-spray.mjs';
export default {id,title,async create({host,inputs={},record,updateInputs}){
  if(inputs.version!=null&&inputs.version!==1)throw Error('Unknown coating specimen version');
  const seed=inputs.seed??34,deposit=await form(seed);
  const specimens=[deposit.short,deposit.long].map(film=>({film,cut:new Float64Array(film.length)}));
  const strokes=[],modeState=inputs.mode??'light';
  let mode=modeState,depth=inputs.depth??30,light=inputs.light??defaultLamp.slice();
  function checked(){
    if(!['score','light'].includes(mode)||!Number.isFinite(depth)||depth<0||depth>recipe.stock||
      !Array.isArray(light)||light.length!==2||!light.every(Number.isFinite))throw Error('Invalid coating controls');
  }
  checked();
  function applyStroke(stroke){
    if(!Array.isArray(stroke.points)||!stroke.points.length)throw Error('Missing score path');
    stroke.points.forEach((p,i)=>scoreSegment(specimens[1],stroke.points[Math.max(0,i-1)],p,stroke.depth));
  }
  for(const s of inputs.strokes??[]){applyStroke(s);strokes.push(structuredClone(s));}
  const session=await host.scene.open(),{camera,renderer}=host.scene.rendering(),canvas=renderer.domElement;
  const env=makeLamp(),coupons=specimens.map(s=>makeCoupon(s,env)),group=new Group();
  group.name='Feathered spray on primed steel';
  coupons.forEach((coupon,i)=>{coupon.root.name=['Short leveling','Long leveling'][i];group.add(coupon.root);});
  const asset=await session.attach(group,{owned:true,metadata:{label:group.name,source:'experiment:spray-cure',type:'experiment'}});
  const abort=new AbortController(),ray=new Raycaster(),oldCursor=canvas.style.cursor;
  let stop,gesture=null,activeStroke=null,lastHit=null,labels,status,profile,caption,depthInput,lightButton,scoreButton,undoButton,saveLink,layout;
  let queuedFrame=0,dirty=false;
  function frame(){
    const paneAspect=canvas.clientWidth/(2*Math.max(1,canvas.clientHeight));
    const distance=Math.max(2.35,1.64/(2*Math.tan(17*Math.PI/180)*Math.max(.15,paneAspect)));
    const target=new Vector3(-.025,.07,0),pos=new Vector3(.07,.87,.49).normalize().multiplyScalar(distance).add(target);
    return session.setView({target:target.toArray(),position:pos.toArray(),fov:34});
  }
  if(inputs.view)session.setView(inputs.view);else frame();
  const snapshotInputs=()=>({version:1,seed,mode,depth,light:light.slice(),strokes:structuredClone(strokes),view:session.readView()});
  function read(){
    return {objectId:asset.id,route:'WebGPU · resolved film surface with studio-strip illumination',
      seed,mode,depth,light:[...light],view:session.readView(),strokeCount:strokes.length,
      lastHit,primerUm:recipe.primer,wetVolumeMm3:wetVolume,active:gesture?.mode??null};
  }
  const wetVolume=deposit.wet.reduce((a,b)=>a+b,0)*.001*recipe.pitch**2;
  function setLight(pair){
    if(!Array.isArray(pair)||pair.length!==2||!pair.every(Number.isFinite))throw Error('Expected azimuth and elevation');
    light=[pair[0],clamp(pair[1],8,88)];env.move(...light);session.redraw();
  }
  setLight(light);
  stop=registerViewportComparison(renderer,2,(i,draw)=>{
    coupons[0].root.visible=i===0;coupons[1].root.visible=i===1;
    try{draw();}finally{coupons[0].root.visible=true;coupons[1].root.visible=true;}
  });
  function section(){
    const s=strokes.at(-1);
    profile.hidden=caption.hidden=!s;
    if(s){drawSection(profile,specimens[1],s.points);caption.textContent='Last score · start → finish. Fine line shows the original face.';}
  }
  function sync(){
    if(!status)return;
    lightButton.setAttribute('aria-pressed',String(mode==='light'));scoreButton.setAttribute('aria-pressed',String(mode==='score'));
    depthInput.value=depth;depthInput.disabled=mode!=='score';undoButton.disabled=!strokes.length;
    status.textContent=lastHit?lastHit.material+' · '+lastHit.enamel.toFixed(1)+' µm enamel before cut · '+lastHit.cut.toFixed(1)+' µm cut':
      mode==='score'?'Drag across the right coupon. Hover to read the exposed layer.':'Drag on the viewport to move the studio strip.';
    canvas.style.cursor=gesture?'grabbing':mode==='score'?'crosshair':'grab';
  }
  function persist(){
    updateInputs(snapshotInputs());sync();if(profile)section();
  }
  function flush(){
    queuedFrame=0;if(!dirty)return;
    coupons[1].refresh();dirty=false;session.redraw();
  }
  function refresh(){
    dirty=true;if(!queuedFrame)queuedFrame=requestAnimationFrame(flush);
  }
  function finish(){
    if(!gesture)return;
    const g=gesture;gesture=null;
    if(g.mode==='score'&&activeStroke){strokes.push(activeStroke);record({kind:'spray.score',seed,...structuredClone(activeStroke)});activeStroke=null;}
    if(g.mode==='light')record({kind:'spray.light',light:light.slice()});
    if(canvas.hasPointerCapture(g.pointer))canvas.releasePointerCapture(g.pointer);
    if(queuedFrame)cancelAnimationFrame(queuedFrame);flush();persist();
  }
  function configure(patch){
    finish();
    const nextMode=patch.mode??mode,nextDepth=patch.depth??depth;
    if(!['light','score'].includes(nextMode)||!Number.isFinite(nextDepth)||nextDepth<0||nextDepth>recipe.stock)throw Error('Choose a valid tool and depth (0–210 µm)');
    if(patch.light)setLight(patch.light);
    mode=nextMode;depth=nextDepth;lastHit=null;persist();return read();
  }
  function undo(){
    finish();if(strokes.length){strokes.pop();specimens[1].cut.fill(0);for(const s of strokes)applyStroke(s);coupons[1].refresh();session.redraw();lastHit=null;persist();record({kind:'spray.undo'});}
    return read();
  }
  function locate({side=1,p}){
    sample(specimens[side],p);
    const mesh=coupons[side].top,g=mesh.geometry,positions=g.attributes.position;
    const [x,z]=p.map(v=>v/recipe.pitch),i=Math.min(recipe.nx-2,Math.floor(x)),j=Math.min(recipe.nz-2,Math.floor(z)),u=x-i,v=z-j,k=j*recipe.nx+i,n=recipe.nx;
    const weights=u+v<=1?[[k,1-u-v],[k+1,u],[k+n,v]]:[[k+1,1-v],[k+n,1-u],[k+n+1,u+v-1]];
    const q=new Vector3(),vertex=new Vector3();for(const [idx,w] of weights)q.addScaledVector(vertex.fromBufferAttribute(positions,idx),w);
    const world=mesh.localToWorld(q).toArray();q.project(camera);
    const crops=comparisonCrops(canvas.width,2),crop=crops[side];
    return {world,ndc:[q.x+(crop.left-crop.source)*2/canvas.width,q.y],...sample(specimens[side],p)};
  }
  // The comparison maps clientX to the common camera before native picking.
  // The original browser coordinate still identifies the physically clicked pane.
  const rawX=Object.getOwnPropertyDescriptor(MouseEvent.prototype,'clientX').get;
  function pane(e){const rect=canvas.getBoundingClientRect();return rawX.call(e)-rect.left<rect.width*.5?0:1;}
  function contact(e,side){
    const rect=canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height),camera);
    if(!group.visible||!group.parent||!host.scene.isVisible(asset.id))return null;
    const hits=[];
    for(const mesh of coupons[side].root.children)Mesh.prototype.raycast.call(mesh,ray,hits);
    if(!hits.length)return null;
    const hit=hits.reduce((a,b)=>a.distance<=b.distance?a:b);
    if(hit.object!==coupons[side].top)return null;
    const uv=hit.uv;
    return [clamp(uv.x,0,1)*width,clamp(uv.y,0,1)*length];
  }
  function inspect(side,p){lastHit=p?{side,p,...sample(specimens[side],p)}:null;sync();}
  function addPoint(p){
    const prev=activeStroke.points.at(-1);
    if(prev&&prev[0]===p[0]&&prev[1]===p[1])return;
    scoreSegment(specimens[1],prev??p,p,activeStroke.depth);activeStroke.points.push(p);
    inspect(1,p);refresh();
  }
  const consume=e=>{e.preventDefault();e.stopImmediatePropagation();};
  function down(e){
    if(gesture||e.target!==canvas||e.button!==0||e.shiftKey||e.altKey||e.ctrlKey||e.metaKey)return;
    if(mode==='score'){
      if(pane(e)!==1)return;
      const p=contact(e,1);if(!p)return;
      activeStroke={depth,points:[]};addPoint(p);
    }
    consume(e);gesture={pointer:e.pointerId,mode,x:rawX.call(e),y:e.clientY,start:[...light]};
    canvas.setPointerCapture(e.pointerId);sync();
  }
  function move(e){
    if(!gesture){if(mode==='score'&&e.target===canvas&&!e.buttons){const side=pane(e);inspect(side,contact(e,side));}return;}
    if(e.pointerId!==gesture.pointer)return;
    consume(e);
    if(gesture.mode==='light'){
      setLight([gesture.start[0]+(rawX.call(e)-gesture.x)*.32,gesture.start[1]-(e.clientY-gesture.y)*.22]);
    }else{
      const p=pane(e)===1&&contact(e,1);if(p)addPoint(p);else finish();
    }
  }
  function up(e){if(!gesture||e.pointerId!==gesture.pointer)return;if(e.type==='pointerup')move(e);consume(e);finish();}
  return {read,snapshotInputs,operations:{configure,undo,locate,frame,inspect:({side=1,p})=>sample(specimens[side],p),setup:snapshotInputs},
    mount({root,document}){
      const make=(tag,text,par=root)=>{const el=document.createElement(tag);if(text)el.textContent=text;par.append(el);return el;};
      const style=make('link');style.rel='stylesheet';style.href=new URL('./coating-peel/spray.css',import.meta.url).href;
      const panel=make('section');panel.className='spray-tools';
      const tools=make('div','',panel);tools.className='spray-tool-row';
      lightButton=make('button','Move light',tools);scoreButton=make('button','Score',tools);
      lightButton.onclick=()=>configure({mode:'light'});scoreButton.onclick=()=>configure({mode:'score'});
      const row=make('label','Cut depth (µm)',panel);depthInput=make('input','',row);depthInput.type='number';depthInput.min=0;depthInput.max=recipe.stock;depthInput.step='any';
      depthInput.onchange=()=>{if(depthInput.value&&depthInput.validity.valid)configure({depth:depthInput.valueAsNumber});else sync();};
      status=make('p','',panel);
      const legend=make('div','',panel);legend.className='spray-materials';
      for(const name of ['Enamel','Primer','Steel'])make('span',name,legend).className=name.toLowerCase();
      profile=make('canvas','',panel);profile.setAttribute('aria-label','Section along the last score');caption=make('small','',panel);
      undoButton=make('button','Undo last score',panel);undoButton.onclick=undo;
      saveLink=make('a','Reopen this specimen',panel);
      const link=()=>{const url=new URL(document.location.href);url.searchParams.set('experiment',id);url.searchParams.set('experiment_inputs',JSON.stringify(snapshotInputs()));saveLink.href=url.href;};
      saveLink.target='_blank';saveLink.rel='noopener';saveLink.onfocus=saveLink.onpointerenter=saveLink.onpointerdown=saveLink.onclick=link;link();
      const reference=make('a','Trace this specimen · 4 bounces',panel);
      reference.target='_blank';reference.rel='noopener';
      const traceLink=()=>{const url=new URL(document.location.href);url.searchParams.set('experiment','spray-cure-reference');url.searchParams.set('experiment_inputs',JSON.stringify(snapshotInputs()));reference.href=url.href;};
      reference.onfocus=reference.onpointerenter=reference.onpointerdown=reference.onclick=traceLink;traceLink();
      const viewport=canvas.parentElement;
      labels=make('div','',viewport);labels.className='spray-pane-labels';for(const text of ['Short leveling','Long leveling'])make('span',text,labels);
      const toolbar=viewport.querySelector('#authoring-viewport-tools');
      const place=()=>{labels.style.top=(toolbar?Math.max(8,toolbar.getBoundingClientRect().bottom-viewport.getBoundingClientRect().top+8):12)+'px';};
      layout=new ResizeObserver(place);layout.observe(viewport);if(toolbar)layout.observe(toolbar);place();
      for(const [event,fn] of Object.entries({pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,lostpointercapture:up}))
        document.addEventListener(event,fn,{capture:true,signal:abort.signal});
      sync();section();
    },async dispose(){
      abort.abort();if(queuedFrame)cancelAnimationFrame(queuedFrame);
      if(gesture&&canvas.hasPointerCapture(gesture.pointer))canvas.releasePointerCapture(gesture.pointer);
      layout?.disconnect();labels?.remove();canvas.style.cursor=oldCursor;stop?.();await session.dispose();
    }};
}};

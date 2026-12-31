import {Mesh, SphereGeometry, MeshBasicMaterial, BackSide, Group, PerspectiveCamera, Vector3} from '../../lib/three.core.js';
import {orbitCamera,panCamera} from '../../src/scene-navigation.mjs';
import {frameAt,seekTime,addPose,makeBody,relativeTurn} from './pose.mjs';
import {makePanel,paintProjection} from './panel.mjs';

const angles = [[13,12],[12,0],[19,12],[14,12]];
const clamp = (x,min,max)=>Math.max(min,Math.min(max,x));

export default {
  id:'motion-replay',
  title:'Motion replay',
  async create({host,inputs,record}){
    const doc=host.controls.document;
    if(!inputs.bundle) throw Error('Open Motion replay with the local capture link.');
    const base=new URL(inputs.bundle,doc.location.href);
    if(base.origin!==doc.location.origin || !base.pathname.endsWith('/')) throw Error('Expected a same-origin capture folder');
    const abort=new AbortController(), {signal}=abort;
    const url=file=>new URL(file,base).href;
    async function get(file,headers={}){
      const resp=await fetch(url(file),{signal,headers,cache:'no-store',redirect:'error'});
      if(!resp.ok) throw Error(file+' returned HTTP '+resp.status);
      return resp;
    }
    const meta=await (await get('manifest.json')).json();
    const {times,duration,rig,usable}=meta;
    if(meta.schema!=='motion-replay.v1' || !Array.isArray(times) || !times.length ||
        times.some((t,i)=>!Number.isFinite(t) || (i && t<=times[i-1])) || times[0]!==0 ||
        !Number.isFinite(duration) || duration<=times.at(-1) ||
        !Array.isArray(usable) || usable.length!==2 || !usable.every(Number.isFinite) ||
        usable[0]<0 || usable[0]>=usable[1] || usable[1]>duration ||
        ![meta.width,meta.height].every(n=>Number.isSafeInteger(n) && n>0) ||
        (inputs.time!==undefined && !Number.isFinite(inputs.time)) || rig?.xyz?.length!==24)
      throw Error('Invalid motion timeline or skeleton');
    const video=doc.createElement('video');
    if(!video.requestVideoFrameCallback) throw Error('This player needs video frame callbacks');
    video.muted=true; video.playsInline=true; video.preload='auto';
    const body=makeBody(rig,await (await get('rig.bin')).arrayBuffer());
    body.root.visible=false;
    body.root.name='Motion replay';
    const stage=new Group();
    const backdrop=new Mesh(new SphereGeometry(5,40,20),new MeshBasicMaterial({color:0x101c26,side:BackSide,toneMapped:false}));
    backdrop.raycast=()=>{};
    // Keep the orbit volume above the shared scene floor without changing it.
    const elevation=7;
    stage.position.y=elevation;
    backdrop.position.y=.94;
    stage.add(backdrop,body.root);
    const session=await host.scene.open();
    const original=session.readView();
    let handle;
    try{
      handle=await session.attach(stage,{owned:true,presentation:true,metadata:{source:'local:motion-replay'}});
    }catch(e){await session.dispose();throw e;}
    const poses=[];
    let screen, timer, frameId, index=-1, target=null, marked=null, loaded=false;
    let state='loading', failure='', offset=0, tail='', mediaTime=null;
    let overlay=Boolean(inputs.overlay), wide=false, focused=true;
    let rate=inputs.rate??.5;
    let initial=frameAt(times,inputs.time??usable[0]);
    let angle='front';
    const inShot=i=>i>=0 && times[i]>=usable[0] && times[i]<=usable[1];
    const available=i=>inShot(i) && poses[i]?.valid===true;
    const status=()=>failure || (index<0?'Loading camera…':!inShot(index)?'Outside the comparison interval':
      !poses[index]?(state==='loading'?'Loading poses…':state==='running'?'Pose pending':'No pose for this frame'):
      !poses[index].valid?'Pose unavailable':'');
    function read(){
      const compare=available(index) && available(marked) ? angles.map(([c,p])=>
        relativeTurn(poses[marked].R,poses[index].R,c,p)) : null;
      return {objectId:handle.id,frame:index,time:times[index]??null,mediaTime,target,marked,compare,
        rate,playing:!video.paused,overlay,wide,focused,source:meta.source,coverage:poses.length,
        total:times.length,state,status:status(),visible:body.root.visible,view:session.readView()};
    }
    function draw(){
      if(signal.aborted)return;
      const pose=poses[index];
      body.root.visible=Boolean(!status() && available(index));
      if(body.root.visible) body.setPose(pose);
      if(screen){
        screen.update(read());
        paintProjection(screen.projection,overlay && body.root.visible?pose:null);
      }
      session.redraw();
    }
    function fail(err){
      if(signal.aborted)return;
      video.pause();failure=err.message||String(err);
      state='error';target=null;draw();
    }
    async function extend(){
      const progress=await (await get('progress.json')).json();
      if(signal.aborted || failure)return;
      if(progress.frames_written>poses.length){
        const reply=await get('frames.jsonl',offset?{Range:'bytes='+offset+'-'}:{});
        if(offset && (reply.status!==206 || !reply.headers.get('Content-Range')?.startsWith('bytes '+offset+'-')))
          throw Error('Pose stream lost its position');
        const data=await reply.arrayBuffer();
        if(signal.aborted)return;
        offset+=data.byteLength;
        const lines=(tail+new TextDecoder().decode(data)).split('\n');
        tail=lines.pop();
        for(const line of lines) addPose(poses,times,JSON.parse(line),rig.xyz.length);
      }
      if(failure)return;
      state=progress.state;
      if(state==='complete' && (poses.length!==times.length || tail || progress.frames_written!==times.length))
        throw Error('Movie and pose counts differ');
      if(state!=='complete' && state!=='running') throw Error('Pose extraction interrupted');
      draw();
      if(state==='running') timer=setTimeout(()=>extend().catch(fail),3000);
    }
    // Commit the two images together, on presentation. During a seek both
    // stay at the previous decoded instant, even across a rapid direction change.
    function presented(now,info){
      if(signal.aborted || failure)return;
      frameId=video.requestVideoFrameCallback(presented);
      const i=frameAt(times,info.mediaTime+1e-6);
      if(Math.abs(times[i]-info.mediaTime)>1e-5) return fail(Error('Camera clock does not match the pose timeline'));
      if(target!==null && i!==target && video.paused) return;
      index=i;target=null;mediaTime=info.mediaTime;
      screen.camera.getContext('2d').drawImage(video,0,0,meta.width,meta.height);
      draw();
    }
    function seek(i){
      if(failure)return;
      video.pause();
      const next=clamp(i,0,times.length-1);
      if(!loaded){initial=next;return;}
      if(next===target)return;
      if(next===index && target===null && !video.seeking){draw();return;}
      target=next;
      video.currentTime=seekTime(times,next,duration);
      screen.update(read());
    }
    const views={front:[0,0,1],back:[0,0,-1],side:[1,0,0],threeQuarter:[.65,.17,-.74]};
    function view(name){
      if(!Object.hasOwn(views,name))throw Error('Unknown camera view');
      angle=name;
      const dist=2.17;
      const [x,y,z]=views[name];
      session.setView({position:[x*dist,elevation+.94+y*dist,z*dist],target:[0,elevation+.94,0],fov:34,zoom:1,near:.01,far:100});
      draw();
    }
    const actions={
      seek(t){if(!Number.isFinite(t))throw Error('Expected movie seconds');seek(frameAt(times,t));},
      step(n){if(!Number.isInteger(n))throw Error('Expected whole frames');seek((target??(index<0?initial:index))+n);},
      async play(on){
        if(on===false || (on==null && !video.paused)){video.pause();return;}
        if(failure || !loaded)return;
        if(index===times.length-1)seek(0);
        await video.play();
      },
      speed(x){if(![.25,.5,1,1.5,2].includes(x))throw Error('Unknown playback rate');video.playbackRate=rate=x;},
      view,
      overlay(on){overlay=Boolean(on);},
      wide(on){wide=Boolean(on);},
      mark(){if(!available(index))throw Error('Pick a frame with a pose');marked=index;},
      unmark(){marked=null;},
      recall(){if(marked!==null)seek(marked);},
      focus(on){focused=Boolean(on);backdrop.visible=focused;screen?.focus(focused);if(!focused)video.pause();},
    };
    const operations=Object.fromEntries(Object.entries(actions).map(([name,fn])=>[name,async input=>{
      await fn(input);if(signal.aborted)return;
      draw();
      const effective=read();
      if(name!=='seek' || target===null) record({kind:'motion-replay.'+name,phase:'applied',requested:input??null,effective});
      return effective;
    }]));
    return {
      read,operations,
      snapshotInputs:()=>({bundle:inputs.bundle,time:times[target??index]??times[initial],rate,overlay,view:angle}),
      mount({root,document,invoke}){
        screen=makePanel(document,root,meta,invoke,signal);
        screen.focus(true);
        primaryOrbit(doc,signal,session,()=>focused);
        view(inputs.view??'front');
        video.addEventListener('loadedmetadata',()=>{
          if(Math.abs(video.duration-duration)>.001 || video.videoWidth!==meta.width || video.videoHeight!==meta.height)
            return fail(Error('Movie dimensions or duration differ'));
          loaded=true;seek(initial);
        },{once:true,signal});
        // A reversal can finish on the very frame we already drew. The
        // compositor may legitimately have no new frame to present.
        video.addEventListener('seeked',()=>{
          if(!failure && !video.seeking && target===index && frameAt(times,video.currentTime)===index){
            target=null;
            draw();
          }
        },{signal});
        video.addEventListener('error',()=>fail(Error(video.error?.message||'Video failed to load')),{signal});
        for(const type of ['play','pause','ended'])video.addEventListener(type,draw,{signal});
        frameId=video.requestVideoFrameCallback(presented);
        actions.speed(rate);
        video.src=url('clip.mp4');
        extend().catch(fail);
      },
      async dispose(){
        abort.abort();clearTimeout(timer);
        if(frameId!=null)video.cancelVideoFrameCallback(frameId);
        video.pause();video.removeAttribute('src');video.load();
        screen?.remove();
        session.setView(original);
        await session.dispose();
      },
    };
  },
};

// Primary drag is available in the focused player. The native editor keeps
// its ordinary left-button selection everywhere else.
function primaryOrbit(doc,signal,session,enabled){
  const canvas=doc.querySelector('#kaminos-host-renderer-canvas');
  if(!canvas)return;
  let drag=null;
  const options={signal,capture:true};
  const finish=()=>{
    if(drag && canvas.hasPointerCapture(drag.id))canvas.releasePointerCapture(drag.id);
    drag=null;
  };
  doc.addEventListener('pointerdown',e=>{
    if(e.target!==canvas || !enabled() || e.button!==0 || e.pointerType==='touch')return;
    e.preventDefault();e.stopImmediatePropagation();
    drag={x:e.clientX,y:e.clientY,id:e.pointerId};
    canvas.setPointerCapture(e.pointerId);
  },options);
  doc.addEventListener('pointermove',e=>{
    if(!drag || e.pointerId!==drag.id)return;
    if(!enabled())return finish();
    e.preventDefault();e.stopImmediatePropagation();
    const v=session.readView();
    const c=new PerspectiveCamera(v.fov,canvas.clientWidth/canvas.clientHeight,v.near,v.far);
    const target=new Vector3().fromArray(v.target);
    c.position.fromArray(v.position);c.up.fromArray(v.up);c.lookAt(target);
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(e.shiftKey)panCamera(c,target,dx,dy,canvas.clientHeight);
    else orbitCamera(c,target,target.clone(),-dx*.005,-dy*.005);
    session.setView({position:c.position.toArray(),target:target.toArray(),up:c.up.toArray()});
    drag.x=e.clientX;drag.y=e.clientY;
  },options);
  for(const type of ['pointerup','pointercancel','lostpointercapture'])doc.addEventListener(type,e=>{
    if(drag && e.pointerId===drag.id){
      if(type==='pointerup'){e.preventDefault();e.stopImmediatePropagation();}
      finish();
    }
  },options);
  // Click events can be dispatched independently of pointerdown/up. The
  // Workbench also handles stray clicks as selection requests.
  for(const type of ['click','dblclick'])doc.addEventListener(type,e=>{
    if(enabled() && e.target===canvas){e.preventDefault();e.stopImmediatePropagation();}
  },options);
  signal.addEventListener('abort',finish,{once:true});
}

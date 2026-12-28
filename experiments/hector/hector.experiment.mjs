import {CanvasTexture, DoubleSide, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace} from '../../lib/three.core.js';
import {advance, createHector, drive, hz, observe} from './body.mjs';
import {paint, width, height} from './plate.mjs';
import {instruments} from './instruments.mjs';

const initial = inputs => {
  const body=createHector();
  drive(body,inputs.drive ?? {});
  const automatic=inputs.automatic ?? !Object.hasOwn(inputs.drive ?? {},'breath');
  if (typeof automatic!=='boolean') throw Error('Expected a boolean diaphragm mode');
  return {body,automatic,trace:[]};
};

export default {
  id:'hector', title:'Hector · breathe and crawl',
  async create({host,inputs,record}) {
    let trial=initial(inputs), playing=inputs.playing??true, wires=false, mark=null;
    if (typeof playing!=='boolean') throw Error('Expected a boolean playback setting');
    const session=await host.scene.open(), document=host.controls.document;
    const canvas=document.createElement('canvas');
    canvas.width=width; canvas.height=height;
    const ctx=canvas.getContext('2d',{alpha:false});
    const map=new CanvasTexture(canvas);
    map.colorSpace=SRGBColorSpace;
    map.generateMipmaps=false;
    map.minFilter=LinearFilter;
    // The unprinted edge of the plate extends under the editor's HUD.
    map.repeat.set(2,2);map.offset.set(-.5,-.5);
    const mesh=new Mesh(new PlaneGeometry(17.6,17.6*height/width),
      new MeshBasicMaterial({map,side:DoubleSide,toneMapped:false}));
    mesh.name='Hector · live section';
    mesh.position.y=8;
    let asset,stop,ui,resize,elapsed=0,skipFrame=true;
    const viewCanvas=host.scene.renderer().domElement;
    const fit=()=>{
      const {clientWidth:w,clientHeight:h}=viewCanvas;
      if (!w||!h) return;
      const span=8.84*Math.max(height/width/Math.max(.6,1-198/h),h/w);
      const distance=.5*span/Math.tan(Math.PI/9);
      const p=mesh.position, y=p.y-span*Math.min(.05,32/h);
      session.setView({position:[p.x,y,p.z+distance],target:[p.x,y,p.z],zoom:1,fov:40});
    };
    const visibility=()=>{skipFrame=true;};
    document.addEventListener('visibilitychange',visibility);
    const read=()=>({
      ...observe(trial.body),automatic:trial.automatic,playing,wires,
      mark:mark?.body.tick??null,objectId:asset?.id,solver:'planar-cpu',hz,
      points:trial.body.points.map(({x,y,vx,vy,load})=>({x,y,vx,vy,load})),
    });
    function draw() {
      const state=read();
      paint(ctx,state,trial.trace);
      map.needsUpdate=true;
      ui?.sync(state);
      session.redraw();
      return state;
    }
    function step(ticks) {
      if (!Number.isSafeInteger(ticks)||ticks<0) throw Error('Expected a nonnegative whole step count');
      const {body,trace,automatic}=trial;
      for (let i=0;i<ticks;i++) {
        // This switch only supplies a periodic muscle command. Both manual
        // and paced breaths still have to move the same partition and gas.
        if (automatic) body.target.breath=+(body.tick%(3*hz)<1.35*hz);
        advance(body,1);
        if (body.tick%8===0) {
          trace.push(body.gas/body.capacity);
          if (trace.length>8*hz/8+1) trace.shift(); // eight seconds on the strip
        }
      }
    }
    function clock() {elapsed=0;skipFrame=true;}
    function change(name,fn) {
      return input=>{
        fn(input);
        const state=draw();
        const {target,playing,automatic,tick,wires,mark}=state;
        record({kind:'hector.'+name,phase:'applied',target:asset.id,requested:input,
          effective:{tick,playing,automatic,target,wires,mark}});
        return state;
      };
    }
    const toggle=(name,fn)=>change(name,value=>{
      if (typeof value!=='boolean') throw Error('Expected boolean for '+name);
      fn(value);
    });
    async function dispose() {
      document.removeEventListener('visibilitychange',visibility);
      stop?.(); resize?.disconnect(); ui?.dispose();
      if (!asset) {map.dispose();mesh.material.dispose();mesh.geometry.dispose();}
      await session.dispose();
    }
    try {
      asset=await session.attach(mesh,{owned:true,metadata:{type:'experiment',label:mesh.name,source:'experiment:hector'}});
      const selection=document.defaultView.kaminosSelection;
      if (selection?.read().activeId===asset.id) selection.clear();
      fit();
      resize=new ResizeObserver(()=>{
        const {position,target}=session.readView();
        if (position[0]===target[0] && Math.abs(position[1]-target[1])<1e-6 && position[2]>target[2]) fit();
      });
      resize.observe(viewCanvas);
      stop=session.onFrame(({deltaSeconds})=>{
        if (!playing || document.hidden || skipFrame) {skipFrame=false;return;}
        elapsed+=deltaSeconds*hz;
        const ticks=Math.floor(elapsed);
        if (ticks>0) {elapsed-=ticks;step(ticks);draw();}
      });
      draw();
    } catch(error) {await dispose();throw error;}
    return {read,dispose,operations:{
      drive:change('drive',patch=>{
        drive(trial.body,patch);
        if (Object.hasOwn(patch,'breath')) trial.automatic=false;
      }),
      automatic:toggle('automatic',value=>{trial.automatic=value;trial.body.target.breath=0;}),
      play:toggle('play',value=>{playing=value;clock();}),
      wires:toggle('wires',value=>{wires=value;}),
      advance:change('advance',ticks=>{step(ticks);playing=false;clock();}),
      mark:change('mark',()=>{mark=structuredClone(trial);}),
      restore:change('restore',()=>{
        if (!mark) throw Error('Set a bookmark first');
        trial=structuredClone(mark);playing=false;clock();
      }),
      reset:change('reset',()=>{trial=initial(inputs);clock();}),
      frame:change('frame',fit),
    },mount({root,invoke}) {
      ui=instruments(root,invoke,host.controls.installNumberDrag);
      ui.sync(read());
    }};
  },
};

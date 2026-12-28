import {CanvasTexture, DoubleSide, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace} from '../../lib/three.core.js';
import {diagnostic} from './diagnostic.mjs';
import {task} from './task.mjs';
import {paint,width,height} from './plate.mjs';
import {instruments} from './panel.mjs';

// A page-local, headless trial can outlive its transient scene and controls.
// Reopening with explicit inputs starts a separate requested setup.
const parked=new WeakMap();
export default {
  id:'hector-02',title:'Hector 02 · Will he stand up?',
  async create({host,inputs,record}) {
    const key=host.controls.document;
    const trial=(!Object.keys(inputs).length && parked.get(key))||diagnostic(inputs);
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
    mesh.name='Hector 02 · sagittal section';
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
    let state;
    function read() {
      return {...trial.read(),objectId:asset?.id,hz:task.hz};
    }
    function draw() {
      state=read();
      paint(ctx,state,trial.tracks());
      map.needsUpdate=true;
      ui?.sync(state);
      session.redraw();
    }
    function failure(error) {
      if(!trial.read().failure) throw error;
      draw();
      record({kind:'hector-02.failure',phase:'failed',target:asset.id,effective:state.failure});
    }
    function invoke(name,input) {
      if(name==='inspect') return read();
      let result;
      try {
        if(name==='frame') fit();
        else result=trial.invoke(name,input);
      } catch(error) {failure(error);throw error;}
      if(['step','reset','sandbox','play','replay','fork','restore'].includes(name)) {elapsed=0;skipFrame=true;}
      draw();
      const {tick,playing,automatic,action,mark,stance,demo,sandbox}=state;
      record({kind:'hector-02.'+name,phase:'applied',target:asset.id,requested:input,
        effective:{tick,playing,automatic,action,mark,stance,demo,sandbox,fork:!!state.reference}});
      return name==='snapshot'?result:state;
    }
    async function dispose() {
      document.removeEventListener('visibilitychange',visibility);
      if(state) parked.set(key,trial);
      stop?.(); resize?.disconnect(); ui?.dispose();
      if (!asset) {map.dispose();mesh.material.dispose();mesh.geometry.dispose();}
      await session.dispose();
    }
    try {
      asset=await session.attach(mesh,{owned:true,metadata:{type:'experiment',label:mesh.name,source:'experiment:hector-02'}});
      const selection=document.defaultView.kaminosSelection;
      if (selection?.read().activeId===asset.id) selection.clear();
      fit();
      resize=new ResizeObserver(()=>{
        const {position,target}=session.readView();
        if (position[0]===target[0] && Math.abs(position[1]-target[1])<1e-6 && position[2]>target[2]) fit();
      });
      resize.observe(viewCanvas);
      stop=session.onFrame(({deltaSeconds})=>{
        if(!state.playing||document.hidden||skipFrame) {skipFrame=false;return;}
        elapsed+=deltaSeconds*task.hz;
        const ticks=Math.floor(elapsed);
        if(ticks>0) {
          elapsed-=ticks;
          try {trial.advance(ticks);}catch(error){failure(error);return;}
          draw();
        }
      });
      draw();
    } catch(error) {await dispose();throw error;}
    const names=['play','step','reset','frame','snapshot','restore','fork','solo','inspect','applyAction','automatic','replay','sandbox'];
    const operations=Object.fromEntries(names.map(name=>[name,input=>invoke(name,input)]));
    return {read,dispose,operations,mount({root,invoke}) {
      ui=instruments(root,invoke,host.controls.installNumberDrag);
      ui.sync(read());
    }};
  },
};

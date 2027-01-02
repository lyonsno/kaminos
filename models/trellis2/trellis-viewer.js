// A small viewer for the GLB this port writes (one mesh, one PBR material, embedded PNG textures) and
// for the coarse shape that arrives while it generates. Not a general glTF loader.
import {ACESFilmicToneMapping,AmbientLight,Box3,BoxGeometry,BufferAttribute,BufferGeometry,Color,DirectionalLight,Group,InstancedMesh,
  LinearSRGBColorSpace,Matrix4,Mesh,MeshBasicMaterial,MeshStandardMaterial,PerspectiveCamera,PMREMGenerator,Scene,SRGBColorSpace,Texture,Vector3,WebGPURenderer} from '../../lib/three.webgpu.js';

const TYPES={5126:Float32Array,5125:Uint32Array,5123:Uint16Array},SIZES={SCALAR:1,VEC2:2,VEC3:3,VEC4:4};
export function readGlb(glb){
  const view=new DataView(glb);
  if(view.getUint32(0,true)!==0x46546c67)throw Error('not a GLB');
  const jsonLength=view.getUint32(12,true),gltf=JSON.parse(new TextDecoder().decode(new Uint8Array(glb,20,jsonLength))),start=28+jsonLength;
  const bytes=i=>{const v=gltf.bufferViews[i];return new Uint8Array(glb,start+(v.byteOffset??0),v.byteLength);};
  const accessor=i=>{const a=gltf.accessors[i],n=a.count*SIZES[a.type],raw=bytes(a.bufferView),offset=a.byteOffset??0;
    return new TYPES[a.componentType](raw.slice(offset,offset+n*TYPES[a.componentType].BYTES_PER_ELEMENT).buffer);};
  const primitive=gltf.meshes[0].primitives[0],material=gltf.materials?.[primitive.material]?.pbrMetallicRoughness??{};
  const image=slot=>slot?new Blob([bytes(gltf.images[gltf.textures[slot.index].source].bufferView)],{type:'image/png'}):null;
  return {position:accessor(primitive.attributes.POSITION),normal:accessor(primitive.attributes.NORMAL),
    uv:primitive.attributes.TEXCOORD_0===undefined?null:accessor(primitive.attributes.TEXCOORD_0),index:accessor(primitive.indices),
    matrix:gltf.nodes?.[0]?.matrix??null,color:image(material.baseColorTexture),metallicRoughness:image(material.metallicRoughnessTexture)};
}

// Replace what is shown, centred and at one size. Measured before it is attached, so the previous
// model's scale has no part in it.
export function placeInView(content,object){
  for(const old of [...content.children]){content.remove(old);old.traverse(o=>{o.geometry?.dispose();o.material?.map?.dispose();o.material?.metalnessMap?.dispose();o.material?.dispose();});}
  object.updateMatrixWorld(true);
  const box=new Box3().setFromObject(object),center=box.getCenter(new Vector3()),scale=1.55/(box.getSize(new Vector3()).length()||1);
  content.add(object);content.scale.setScalar(scale);content.position.copy(center).multiplyScalar(-scale);
}
// Frames of the idle spin. They come every display frame, or only every so many milliseconds while a
// generation needs the same GPU: a turntable at full rate would take time from it for the whole run.
export function createSpinFrames({requestFrame=draw=>requestAnimationFrame(draw),wait=(fn,ms)=>setTimeout(fn,ms),cancel=id=>clearTimeout(id)}={}){
  let interval=0,waiting=null;
  const drop=()=>{const was=waiting;waiting=null;if(was)cancel(was.id);return was;};
  // Draw the waiting frame now: a drag, a zoom or a new model must not sit out the spin's pause.
  const hurry=()=>{const was=drop();if(was)requestFrame(was.draw);};
  return {interval:()=>interval,hurry,drop,
    every(ms){if(!Number.isFinite(ms)||ms<0)throw RangeError('spin interval must be zero or more milliseconds');interval=ms;if(!ms)hurry();},
    request(draw){
      if(!interval)return requestFrame(draw);
      waiting={draw,id:wait(()=>{waiting=null;requestFrame(draw);},interval)};
    }};
}
export async function createTrellisViewer(canvas){
  const renderer=new WebGPURenderer({canvas,antialias:true,alpha:true});await renderer.init();
  renderer.toneMapping=ACESFilmicToneMapping;renderer.setClearColor(0,0);
  const scene=new Scene(),camera=new PerspectiveCamera(32,1,.01,50),content=new Group();scene.add(content);
  // Soft panels to reflect: metal is black without surroundings.
  const studio=new Scene();studio.background=new Color(.16,.17,.19);
  for(const [x,y,z,w,h,level] of [[0,6,0,7,7,5],[-6,2,3,5,5,3],[6,1,2,4,5,2],[0,1,-7,8,3,1.5]]){
    const panel=new Mesh(new BoxGeometry(w,h,.1),new MeshBasicMaterial({color:new Color(level,level,level)}));panel.position.set(x,y,z);panel.lookAt(0,0,0);studio.add(panel);}
  const pmrem=new PMREMGenerator(renderer);scene.environment=pmrem.fromScene(studio,.04).texture;
  const key=new DirectionalLight(0xffffff,1.6);key.position.set(2,4,3);scene.add(key,new AmbientLight(0xffffff,.15));

  let yaw=.6,pitch=.25,distance=3,spin=true,queued=false,disposed=false,last=performance.now();const spinFrames=createSpinFrames();
  function draw(now){
    queued=false;if(disposed)return;
    const w=canvas.clientWidth,h=canvas.clientHeight,ratio=Math.min(devicePixelRatio,2);if(!w||!h)return;
    if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){renderer.setPixelRatio(ratio);renderer.setSize(w,h,false);camera.aspect=w/h;camera.fov=w<h?2*Math.atan(Math.tan(Math.PI*16/180)*h/w)*180/Math.PI:32;camera.updateProjectionMatrix();}
    if(spin)yaw+=Math.min(now-last,Math.max(50,spinFrames.interval()*2))*.0003;last=now;
    camera.position.set(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)).multiplyScalar(distance);camera.lookAt(0,0,0);
    renderer.render(scene,camera);if(spin)render(true);
  }
  // A drag, zoom or new model draws on the next display frame; only the idle spin is paced.
  function render(idle=false){
    if(disposed)return;
    if(queued){if(!idle)spinFrames.hurry();return;}
    queued=true;if(idle)spinFrames.request(draw);else requestAnimationFrame(draw);
  }
  const pointers=new Map();let pinch=0;
  canvas.addEventListener('pointerdown',e=>{canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,e);spin=false;pinch=0;});
  canvas.addEventListener('pointermove',e=>{const before=pointers.get(e.pointerId);if(!before)return;pointers.set(e.pointerId,e);
    if(pointers.size===2){const [a,b]=pointers.values(),d=Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);if(pinch)zoom(pinch/d);pinch=d;return;}
    yaw-=(e.clientX-before.clientX)*.008;pitch=Math.max(-1.45,Math.min(1.45,pitch+(e.clientY-before.clientY)*.008));render();});
  for(const name of ['pointerup','pointercancel'])canvas.addEventListener(name,e=>{pointers.delete(e.pointerId);pinch=0;});
  const zoom=f=>{distance=Math.max(1,Math.min(8,distance*f));render();};
  canvas.addEventListener('wheel',e=>{e.preventDefault();spin=false;zoom(Math.exp(e.deltaY*.0012));},{passive:false});
  canvas.addEventListener('keydown',e=>{const step={ArrowLeft:[-.15,0],ArrowRight:[.15,0],ArrowUp:[0,.1],ArrowDown:[0,-.1]}[e.key];
    if(step){e.preventDefault();spin=false;yaw+=step[0];pitch=Math.max(-1.45,Math.min(1.45,pitch+step[1]));render();}});
  const observer=new ResizeObserver(()=>render());observer.observe(canvas);

  function show(object){placeInView(content,object);render();}
  async function texture(blob,colorSpace){const t=new Texture(await createImageBitmap(blob,{colorSpaceConversion:'none',premultiplyAlpha:'none'}));t.flipY=false;t.colorSpace=colorSpace;t.anisotropy=8;t.needsUpdate=true;return t;}
  return {
    async showGlb(glb){
      const m=readGlb(glb),geometry=new BufferGeometry();
      geometry.setAttribute('position',new BufferAttribute(m.position,3));geometry.setAttribute('normal',new BufferAttribute(m.normal,3));
      if(m.uv)geometry.setAttribute('uv',new BufferAttribute(m.uv,2));geometry.setIndex(new BufferAttribute(m.index,1));
      const [map,orm]=await Promise.all([m.color&&texture(m.color,SRGBColorSpace),m.metallicRoughness&&texture(m.metallicRoughness,LinearSRGBColorSpace)]);
      const mesh=new Mesh(geometry,new MeshStandardMaterial({map,metalnessMap:orm,roughnessMap:orm,metalness:1,roughness:1}));
      if(m.matrix)mesh.applyMatrix4(new Matrix4().fromArray(m.matrix));
      const holder=new Group();holder.add(mesh);show(holder);return {triangles:m.index.length/3,vertices:m.position.length/3};
    },
    // Occupied cells of the coarse grid, in the same orientation as the finished mesh.
    showCells(cells,resolution,matrix){
      const n=cells.length/3,mesh=new InstancedMesh(new BoxGeometry(.92,.92,.92),new MeshStandardMaterial({color:0xb9c4cc,roughness:.75}),n),at=new Matrix4();
      for(let i=0;i<n;i++)mesh.setMatrixAt(i,at.makeTranslation(cells[i*3]+.5-resolution/2,cells[i*3+1]+.5-resolution/2,cells[i*3+2]+.5-resolution/2));
      if(matrix)mesh.applyMatrix4(new Matrix4().fromArray(matrix));
      const holder=new Group();holder.add(mesh);show(holder);
    },
    async snapshot(){queued=true;draw(performance.now());return new Promise(done=>canvas.toBlob(done,'image/png'));},
    view(next){({yaw=yaw,pitch=pitch,distance=distance}=next);spin=false;render();},
    // Milliseconds between frames of the idle spin; 0 is every display frame.
    spinEvery(ms){spinFrames.every(ms);},
    dispose(){disposed=true;spinFrames.drop();observer.disconnect();renderer.dispose();},
  };
}

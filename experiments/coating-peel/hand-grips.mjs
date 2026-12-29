import {BufferGeometry,DynamicDrawUsage,Float32BufferAttribute,Mesh,MeshBasicNodeMaterial,TSL,Vector3} from '../../lib/three.webgpu.js';

// A lip owns its full facet. An adjacent loose facet can offer purchase
// over only part of its area. Use the same material-space disks for both
// the visible footprint and the first-hit pointer test.
const reach=.066;
function offset(uv,lip){
  return [(uv.x*2.06-1.03-lip.c.x)/reach,(uv.y*1.52-.76-lip.c.z)/reach];
}

export function gripMap(sheet){
  const regions=sheet.cells.map(()=>[]),patches=new Map();
  for(const lip of sheet.cells.filter(sheet.canGrab)){
    const group=sheet.gripPatch(lip);
    patches.set(lip.id,group);
    regions[lip.id].push(lip);
    // Across a tear the nearest edge may carry a different strip.
    for(const c of group){
      if(sheet.canGrab(c))continue;
      const radius=Math.max(...c.rest.map(p=>Math.hypot(c.c.x-p.x,c.c.z-p.z)));
      if(Math.hypot(lip.c.x-c.c.x,lip.c.z-c.c.z)<reach+radius)regions[c.id].push(lip);
    }
  }
  function pick(id,uv){
    let best=null,distance=1;
    for(const lip of regions[id]){
      if(lip.id===id)return id;
      const d=Math.hypot(...offset(uv,lip));
      if(d<distance){distance=d;best=lip.id;}
    }
    return best;
  }
  function geometry(display){
    const positions=[],disk=[],edges=[];
    // Read the actual welded skin, including its reversed underside and
    // fracture walls. Distances in barycentric coordinates taper the glint
    // away from exposed edges without outlining internal triangle edges.
    for(const layer of [display.top,display.back,display.rim]){
      const {position,uv}=layer.geometry.attributes;
      const rim=layer===display.rim,ids=rim?display.rimIds:display.faceIds;
      ids.forEach((id,face)=>{
        const cell=sheet.cells[id];
        for(const lip of regions[id])for(let i=0;i<3;i++){
          const n=face*3+i,corner=layer===display.back?2-i:i;
          positions.push(position.getX(n),position.getY(n),position.getZ(n));
          if(lip===cell)disk.push(0,0);
          else disk.push(...offset({x:uv.getX(n),y:uv.getY(n)},lip));
          cell.edges.forEach((edge,j)=>{
            const open=lip===cell&&(!edge||edge.broken);
            edges.push(rim?0:!open||corner===(j+2)%3?1:0);
          });
        }
      });
    }
    const g=new BufferGeometry();
    g.setAttribute('position',new Float32BufferAttribute(positions,3));
    g.setAttribute('purchase',new Float32BufferAttribute(disk,2));
    g.setAttribute('edgeDistance',new Float32BufferAttribute(edges,3));
    return g;
  }
  return {pick,geometry,patches};
}

// The hand carries whole facets, including paint too far inland to pick.
// Reuse one buffer as the pointer moves. Only change its contents when
// crossing to a different lip. Reindex after a tear compacts the skin.
function footprintBuffer(display,patches){
  const faces=new Map();
  for(const layer of [display.top,display.back,display.rim]){
    const ids=layer===display.rim?display.rimIds:display.faceIds;
    ids.forEach((id,face)=>{
      if(!faces.has(id))faces.set(id,[]);
      faces.get(id).push({layer,face});
    });
  }
  let capacity=0;
  for(const group of patches.values()){
    let n=0;
    for(const cell of group)n+=3*faces.get(cell.id).length;
    capacity=Math.max(capacity,n);
  }
  const geometry=new BufferGeometry();
  const buffer=()=>new Float32BufferAttribute(capacity*3,3).setUsage(DynamicDrawUsage);
  const position=buffer(),edgeDistance=buffer();
  geometry.setAttribute('position',position);
  geometry.setAttribute('edgeDistance',edgeDistance);
  geometry.setDrawRange(0,0);
  let current=null;
  function select(id){
    if(current===id)return;
    current=id;
    const group=patches.get(id);
    let n=0;
    if(group)for(const cell of group){
      const boundary=cell.edges.map(e=>!e||e.broken||!group.has(e.a)||!group.has(e.b));
      for(const {layer,face} of faces.get(cell.id))for(let i=0;i<3;i++){
        position.copyAt(n,layer.geometry.attributes.position,face*3+i);
        const corner=layer===display.back?2-i:i;
        // Opposite-corner weights vanish along a boundary. Intact joins
        // inside the hold stay unmarked, even on the curled underside.
        for(let j=0;j<3;j++)edgeDistance.setComponent(n,j,layer===display.rim?0:!boundary[j]||corner===(j+2)%3?1:0);
        n++;
      }
    }
    geometry.setDrawRange(0,n);
    if(n)position.needsUpdate=edgeDistance.needsUpdate=true;
  }
  return {geometry,select,ids:()=>Array.from(patches.get(current)??[],c=>c.id)};
}

export function createGripGuide(sheet,display){
  let map=gripMap(sheet),buffer=footprintBuffer(display,map.patches);
  const {attribute,fwidth,length,min,mix,positionLocal,smoothstep,uniform,vec3}=TSL;
  const focus=uniform(new Vector3(0,-100,0));
  const r=length(attribute('purchase','vec2')),b=attribute('edgeDistance','vec3');
  const d=min(min(b.x,b.y),b.z);
  const glint=smoothstep(.02,.18,d).oneMinus();
  const distance=length(positionLocal.sub(focus));
  const warm=smoothstep(0,.16,distance).oneMinus();
  const spark=smoothstep(.005,.035,distance).oneMinus();
  const fill=smoothstep(.24,1,r).oneMinus().mul(.27).add(.035);
  const material=new MeshBasicNodeMaterial({transparent:true,depthWrite:false,toneMapped:false,
    polygonOffset:true,polygonOffsetUnits:-1});
  material.maskNode=r.lessThan(1);
  // The studio pass also tone maps presentation geometry. Keep the
  // highlight luminous over both the warm oxide and the pale enamel.
  const amber=mix(vec3(1.4,.42,.01),vec3(3.4,1.05,.012),glint);
  material.colorNode=mix(amber,vec3(5,3,.52),warm).add(spark.mul(4));
  material.opacityNode=fill.add(glint.mul(.68)).add(warm.mul(.61)).min(1);
  const mesh=new Mesh(map.geometry(display),material);
  mesh.name='Peel grips';mesh.userData.kaminosDocumentTransient=true;
  mesh.raycast=()=>{};mesh.matrixAutoUpdate=false;mesh.frustumCulled=false;
  // A warm wash under the catch, with a fine bright outline at the
  // limits of the hold. Keep the spot on the actual pointer on top.
  const wash=new MeshBasicNodeMaterial({transparent:true,depthWrite:false,toneMapped:false,
    polygonOffset:true,polygonOffsetUnits:-1});
  const pixels=b.div(fwidth(b).max(.0001));
  const outline=smoothstep(.45,1.55,min(min(pixels.x,pixels.y),pixels.z)).oneMinus();
  wash.colorNode=mix(vec3(1.65,.385,.012),vec3(4,2.45,.45),outline);
  wash.opacityNode=outline.mul(.44).add(.51).add(warm.mul(.14)).min(1);
  const patch=new Mesh(buffer.geometry,wash);
  patch.name='Paint in hand';patch.userData.kaminosDocumentTransient=true;
  patch.raycast=()=>{};patch.frustumCulled=false;patch.visible=false;
  patch.renderOrder=mesh.renderOrder-1;mesh.add(patch);
  return {mesh,pick:(id,uv)=>map.pick(id,uv),
    footprint:()=>mesh.visible?buffer.ids():[],
    focus(point,id=null){
      if(point)focus.value.copy(point);else focus.value.set(0,-100,0);
      buffer.select(id);patch.visible=id!==null;
    },
    rebuild(state){
      map=gripMap(state);
      mesh.geometry.dispose();mesh.geometry=map.geometry(display);
      buffer=footprintBuffer(display,map.patches);
      patch.geometry.dispose();patch.geometry=buffer.geometry;patch.visible=false;
    },
    sync(shown){
      const root=display.root;
      mesh.visible=!!(shown&&root.parent&&root.visible);
      if(!mesh.visible)return;
      root.updateWorldMatrix(true,false);
      mesh.matrix.copy(root.matrixWorld);mesh.matrixWorldNeedsUpdate=true;
    },
  };
}

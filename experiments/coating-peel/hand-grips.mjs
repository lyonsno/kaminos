import {BufferGeometry,Float32BufferAttribute,Mesh,MeshBasicNodeMaterial,TSL,Vector3} from '../../lib/three.webgpu.js';

// A lip owns its full facet. An adjacent loose facet can offer purchase
// over only part of its area. Use the same material-space disks for both
// the visible footprint and the first-hit pointer test.
const reach=.066;
function offset(uv,lip){
  return [(uv.x*2.06-1.03-lip.c.x)/reach,(uv.y*1.52-.76-lip.c.z)/reach];
}

export function gripMap(sheet){
  const regions=sheet.cells.map(()=>[]);
  for(const lip of sheet.cells.filter(sheet.canGrab)){
    regions[lip.id].push(lip);
    // Across a tear the nearest edge may carry a different strip.
    for(const c of sheet.gripPatch(lip)){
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
  return {pick,geometry};
}

export function createGripGuide(sheet,display){
  let map=gripMap(sheet);
  const {attribute,length,min,mix,positionLocal,smoothstep,uniform,vec3}=TSL;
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
  return {mesh,pick:(id,uv)=>map.pick(id,uv),
    focus(point){if(point)focus.value.copy(point);else focus.value.set(0,-100,0);},
    rebuild(state){
      map=gripMap(state);
      mesh.geometry.dispose();mesh.geometry=map.geometry(display);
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

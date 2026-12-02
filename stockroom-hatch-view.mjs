import * as T from './lib/three.core.js';
import {buildHingeParts,disposePart} from './experiments/link-workshop/hinge-primitives.mjs';
import {hingeFrame,hatchEdges} from './stockroom-hatch.mjs';

export function createHatchView(root){
  const rigs=new Map(),cube=new T.BoxGeometry();
  const rimMaterial=new T.MeshStandardMaterial({color:0x6b8583,metalness:.5,roughness:.52});
  const ghostMaterial=new T.MeshBasicMaterial({color:0x52e9bb,transparent:true,opacity:.32,depthWrite:false});
  const ghost=new T.Mesh(cube,ghostMaterial);
  ghost.visible=false;ghost.raycast=()=>{};ghost.userData.kaminosEditorHelper=true;root.add(ghost);
  const axleMaterial=new T.MeshBasicMaterial({color:0xffbf50});
  const axleHint=new T.Mesh(cube,axleMaterial);
  axleHint.visible=false;axleHint.raycast=()=>{};axleHint.userData.kaminosEditorHelper=true;root.add(axleHint);
  function create(h){
    const holder=new T.Group(),axis=new T.Group(),moving=new T.Group(),stock=new T.Group();
    root.add(holder);holder.add(axis);axis.add(moving);moving.add(stock);
    const rims=hatchEdges.map(edge=>{
      const mesh=new T.Mesh(cube,rimMaterial);mesh.userData.hatchPick={id:h.id,edge,kind:'rim'};holder.add(mesh);return mesh;
    });
    for(const p of h.stock){
      const mat=new T.MeshStandardMaterial({color:new T.Color(0xb6b9b0).multiplyScalar(p.tint),roughness:.7});
      const mesh=new T.Mesh(cube,mat),[x,z,X,Z]=p.rect;
      mesh.position.set((x+X)/2,-.0375,(z+Z)/2);mesh.scale.set(X-x,.075,Z-z);
      mesh.castShadow=mesh.receiveShadow=true;mesh.userData.hatchPick={id:h.id,kind:'leaf'};stock.add(mesh);
    }
    return {holder,axis,moving,stock,rims,hardware:[],stockKey:JSON.stringify(h.stock)};
  }
  function discard(rig){
    rig.holder.removeFromParent();rig.hardware.forEach(disposePart);
    rig.stock.children.forEach(m=>m.material.dispose());
  }
  function update(list,height){
    ghost.visible=axleHint.visible=false;
    for(const [id,rig] of rigs)if(!list.some(h=>h.id===id)){discard(rig);rigs.delete(id);}
    for(const h of list){
      let rig=rigs.get(h.id);
      if(!rig || rig.stockKey!==JSON.stringify(h.stock)){if(rig)discard(rig);rig=create(h);rigs.set(h.id,rig);}
      const [x,z]=h.rect;
      for(const [i,edge] of hatchEdges.entries()){
        const f=hingeFrame(h.rect,edge),mesh=rig.rims[i];
        mesh.position.set(f.x,height+.009,f.z);mesh.rotation.y=f.yaw;mesh.scale.set(.045,.018,f.length);
      }
      rig.axis.visible=!!h.edge;
      if(!h.edge)continue;
      const f=hingeFrame(h.rect,h.edge);
      rig.axis.position.set(f.x,height+.012,f.z);rig.axis.rotation.y=f.yaw;
      rig.moving.rotation.z=h.angle;
      rig.stock.rotation.y=-f.yaw;
      rig.stock.position.set(x-f.x,-.012,z-f.z).applyAxisAngle(new T.Vector3(0,1,0),-f.yaw);
      if(!rig.hardware.length){
        rig.hardware=buildHingeParts({family:'knuckle',size:1});
        rig.axis.add(rig.hardware[0],rig.hardware[2]);rig.moving.add(rig.hardware[1]);
      }
      for(const part of rig.hardware)part.scale.setScalar(Math.min(.30,f.length*.85,f.reach*.65));
      rig.hardware[0].userData.hatchPick=rig.hardware[2].userData.hatchPick={id:h.id,kind:'rim',edge:h.edge};
      rig.hardware[1].userData.hatchPick={id:h.id,kind:'leaf'};
    }
    root.updateWorldMatrix(true,true);
  }
  function hint(rect,height,edge){
    ghost.visible=!!rect;axleHint.visible=Boolean(rect&&edge);if(!rect)return;
    const f=hingeFrame(rect,edge??'west'),angle=edge ? .22 : 0;
    if(edge){
      axleHint.rotation.y=f.yaw;axleHint.scale.set(.035,.026,f.length);
      axleHint.position.set(f.x,height+.03,f.z);
    }
    ghost.rotation.order='YXZ';ghost.rotation.set(0,f.yaw,angle,'YXZ');
    ghost.scale.set(f.reach,.014,f.length);
    ghost.position.set(f.reach/2,0,0).applyEuler(ghost.rotation).add(new T.Vector3(f.x,height+.022,f.z));
  }
  return {update,hint,isHint:object=>object===ghost || object===axleHint,targets:()=>[...rigs.values()].flatMap(r=>[...r.rims,...(r.axis.visible?r.stock.children:[])]),
    dispose(){for(const rig of rigs.values())discard(rig);rigs.clear();ghost.removeFromParent();axleHint.removeFromParent();axleMaterial.dispose();ghostMaterial.dispose();rimMaterial.dispose();cube.dispose();}};
}

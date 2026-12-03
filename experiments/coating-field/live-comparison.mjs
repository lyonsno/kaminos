// All three columns show the same central camera crop. Only clip-space position
// changes. The learned response still sees the original eye and local surface.
import {Mesh,MeshBasicNodeMaterial,DoubleSide,TSL} from '../../lib/three.webgpu.js';

export function mountComparisonMeshes({scene,root,screenMaterial},appearance){
  const columns=[];
  const x=TSL.screenUV.x;
  const center=x.greaterThanEqual(1/3).and(x.lessThan(2/3));
  function addColumn(source,offset,mask){
    const material=new MeshBasicNodeMaterial({side:DoubleSide});
    material.lights=false;material.colorNode=source.colorNode;material.maskNode=mask;
    const clip=TSL.cameraProjectionMatrix.mul(TSL.modelViewMatrix).mul(TSL.vec4(TSL.positionLocal,1));
    material.vertexNode=TSL.vec4(clip.x.add(clip.w.mul(offset)),clip.yzw);
    const mesh=new Mesh(root.geometry,material);
    mesh.name=offset<0?'Original angular fit':'Two-angle angular fit';
    mesh.frustumCulled=false;mesh.matrixAutoUpdate=false;mesh.raycast=()=>{};
    mesh.userData.kaminosAODepthUnsupported=true;mesh.userData.kaminosSurfaceTeacherPresentation=true;
    scene.add(mesh);columns.push(mesh);
  }
  let enabled=false;
  function frame(visible){
    for(const mesh of columns){
      mesh.visible=enabled&&visible;
      if(mesh.visible){mesh.geometry=root.geometry;root.updateWorldMatrix(true,false);mesh.matrix.copy(root.matrixWorld);mesh.matrixWorldNeedsUpdate=true;}
    }
  }
  return {sync(){
    const next=appearance.comparing;
    if(next&&!columns.length){
      addColumn(appearance.original.material,-2/3,x.lessThan(1/3));
      addColumn(appearance.curved.material,2/3,x.greaterThanEqual(2/3));
    }
    if(next!==enabled){screenMaterial.maskNode=next?center:null;screenMaterial.needsUpdate=true;enabled=next;}
    frame(root.visible);
  },frame,dispose(){for(const m of columns){m.removeFromParent();m.material.dispose();}}};
}

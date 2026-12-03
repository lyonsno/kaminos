import {Group, Object3D, Raycaster, Vector2, Vector3, Matrix4, Quaternion, Euler} from '../lib/three.core.js';
import {checkedPose} from '../scene-edit-session.mjs';
import {initialGrammar, doorExample, addStructure, checkedGrammar, featureCenter, moveFeature, labels, appendPiston, pistonBody, splitFeature, featureId, featureLabel, placeMount} from './mothergrammar/grammar.mjs';
import {structureFeature,insertAfter,pieceFrame,profileMatrix} from './mothergrammar/structures.mjs';
import {makeParts, buildHandles, paintPlate} from './mothergrammar/drawing.mjs';
import {installPistonGesture} from './mothergrammar/draw-piston.mjs';
import {mountStudio} from './mothergrammar/studio.mjs';

const identity=()=>({position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]});
const defaultView={position:[4.1,3.8,5.85],target:[.16,1.04,0],fov:32,zoom:1,projection:{orthographic:false,auto:false}};
const poseOf=o=>({position:o.position.toArray(),rotation:[o.rotation.x,o.rotation.y,o.rotation.z],scale:o.scale.toArray()});
function put(o,p){o.position.fromArray(p.position);o.rotation.set(...p.rotation);o.scale.fromArray(p.scale);o.updateMatrixWorld();}
const matrix=p=>new Matrix4().compose(new Vector3(...p.position),new Quaternion().setFromEuler(new Euler(...p.rotation)),new Vector3(...p.scale));
function asPose(m){const o=new Object3D();m.decompose(o.position,o.quaternion,o.scale);return poseOf(o);}
function localPose(model,id){
  if(id==='opening')return model.opening;
  const p=identity();p.position=featureCenter(model,id);
  const {piston,part}=splitFeature(id);
  if(structureFeature(model,id))return p;
  const section=pistonBody(model,piston).sections.find(s=>s.id===part);
  if(section)p.scale.fill(section.radius);
  return p;
}

function featureMatrix(model,id){
  const target=structureFeature(model,id);
  return target?.profile?profileMatrix(model,target.piece,target.profile):matrix(localPose(model,id));
}

export default {
  id:'mothergrammar',title:'Conditioning studio',
  async create({host,inputs,record,updateInputs}){
    const doc=host.controls.document, win=doc.defaultView, edits=win.kaminosSceneEdits;
    const door=inputs.example==='lifting-door';
    let model=checkedGrammar(inputs.grammar??(door?doorExample():initialGrammar()));
    const root=new Group(),proxy=new Object3D();
    root.name='Opening and actuator';proxy.name='Active feature';
    put(root,checkedPose(inputs.placement??identity()));
    let selected=inputs.feature??(door&&!inputs.grammar?'piece-1/profile-2':'mount-b');
    featureCenter(model,selected);
    const session=await host.scene.open(), canvas=doc.createElement('canvas'),layer=doc.createElement('canvas');
    canvas.width=canvas.height=layer.width=layer.height=512;
    canvas.setAttribute('aria-label','Live grayscale conditioning image');
    let gesture,asset,seat,ui,parts,handles,editing=false,lastView='',lastWorld='',dirty=true,disposed=false,draft=null;
    const cleanups=[];
    const key='@grammar:'+root.uuid,shapeKey=key+':source';
    function rebuild(visible=model){
      if(handles){handles.removeFromParent();for(const m of handles.children){m.geometry.dispose();m.material.dispose();}}
      parts=makeParts(visible);handles=buildHandles(parts);root.add(handles);dirty=true;highlight();session.redraw();
    }
    function highlight(){
      for(const m of handles.children)m.material.emissive.setHex(editing&&m.userData.feature===selected?0x59401a:0);
      ui?.sync();
    }
    function paint(){
      if(disposed)return;
      const view=session.readView();root.updateWorldMatrix(true,false);
      const viewKey=JSON.stringify(view),worldKey=root.matrixWorld.elements.join(',');
      if(dirty||viewKey!==lastView||worldKey!==lastWorld){
        paintPlate(canvas,layer,parts,view,root.matrixWorld);dirty=false;lastView=viewKey;lastWorld=worldKey;
      }
    }
    const recipe=()=>({grammar:checkedGrammar(model),placement:poseOf(root),view:session.readView(),feature:selected});
    const read=()=>({...recipe(),mode:editing?'feature':'object',draw:gesture?.state(),objectId:asset.id});
    function snapshot(){
      if(draft)return structuredClone(draft);
      root.updateWorldMatrix(true,false);
      const world=root.matrixWorld.clone().multiply(featureMatrix(model,selected));
      return {...asPose(world),feature:selected,source:checkedGrammar(model),frame:root.matrixWorld.toArray()};
    }
    function positionProxy(){
      const p=snapshot();put(proxy,p);
    }
    function applyPose(value) {
      const id=value.feature,source=value.source,frame=new Matrix4().fromArray(value.frame);
      const world=frame.clone().multiply(featureMatrix(source,id));
      const start=asPose(world);
      const differs=field=>value[field].some((v,i)=>v!==start[field][i]);
      const moved=differs('position'),rotated=differs('rotation'),resized=differs('scale');
      if(!moved&&!rotated&&!resized)return checkedGrammar(source);
      if(frame.determinant()===0)throw Error('Give the study a nonzero scale to edit its features.');
      const inverse=frame.clone().invert();
      const position=new Vector3(...value.position).applyMatrix4(inverse).toArray();
      const next=moved?moveFeature(source,id,position):checkedGrammar(source);
      const station=structureFeature(next,id);
      if((id==='opening'||station?.profile)&&(rotated||resized)){
        // Carry the original world basis through the requested delta. A rotated opening can
        // already have world shear when its parent has unequal scales.
        const parentInverse=station?frame.clone().multiply(pieceFrame(source,station.piece)).invert():inverse;
        const local=parentInverse.multiply(matrix(value)).multiply(matrix(start).invert()).multiply(world);
        const pose=asPose(local),represented=matrix(pose);
        if(local.elements.some((n,i)=>Math.abs(n-represented.elements[i])>1e-7*Math.max(1,Math.abs(n))))
          throw Error('This transform would shear the selected feature. Use a uniform parent scale or adjust its dimensions in the panel.');
        if(station){
          station.profile.rotation=pose.rotation;
          [station.profile.width,station.profile.height,station.profile.thickness]=pose.scale;
        }else{next.opening.rotation=pose.rotation;next.opening.scale=pose.scale;}
      }else if(splitFeature(id).part.startsWith('section-')&&resized){
        const {piston,part}=splitFeature(id);
        const section=pistonBody(next,piston).sections.find(s=>s.id===part);
        const factors=value.scale.map((n,i)=>n/start.scale[i]);
        section.radius*=factors.sort((a,b)=>Math.abs(b-1)-Math.abs(a-1))[0];
      }
      return checkedGrammar(next);
    }
    function feature(id){
      featureCenter(model,id);
      if(gesture?.state().armed)gesture.cancel();
      if(!root.parent)throw Error('Restore the study to the scene first.');
      if(!editing){host.scene.select(asset.id);seat.activate();}
      seat.changed(()=>{selected=id;draft=null;positionProxy();highlight();});
      win.setGizmoMode('translate');session.redraw();return read();
    }
    function writeStudy(next,label){
      edits.apply(shapeKey,{model:checkedGrammar(next)},label);return read();
    }
    function dispose(){
      if(disposed)return;disposed=true;
      for(const cleanup of cleanups.reverse())cleanup();
      ui?.dispose();return session.dispose();
    }
    try {
      rebuild();
      asset=await session.attach(root,{owned:true,metadata:{source:'mothergrammar:study',label:root.name}});
      root.parent.add(proxy);cleanups.push(()=>proxy.removeFromParent());
      edits.register(shapeKey,{read:()=>({model:checkedGrammar(model)}),check:v=>({model:checkedGrammar(v.model)}),
        write:v=>{model=v.model;draft=null;
          try{featureCenter(model,selected);}catch{selected='mount-b';}
          rebuild();if(editing)positionProxy();}});
      cleanups.push(()=>{edits.discard(e=>e.id===shapeKey);edits.unregister(shapeKey);});
      edits.register(key,{read:snapshot,check:value=>{checkedPose(value);applyPose(value);return structuredClone(value);},
        write:value=>{model=applyPose(value);draft=structuredClone(value);rebuild();put(proxy,value);}});
      cleanups.push(()=>{edits.discard(e=>e.id===key);edits.unregister(key);});
      seat=host.controls.components.register(asset.id,{
        enter(){editing=true;draft=null;positionProxy();highlight();},
        exit(){if(gesture?.state().armed)gesture.cancel();editing=false;draft=null;highlight();},
        target(){if(!edits.state().active&&!edits.state().replaying)positionProxy();
          return {id:key,type:'conditioning-feature',label:featureLabel(selected),object:proxy,read:snapshot,localOrientation:poseOf(proxy).rotation,
            frameObjects:handles.children.filter(m=>m.userData.feature===selected)};},
        pick(event,{camera,canvas:surface}){
          const r=surface.getBoundingClientRect(),ray=new Raycaster();
          ray.setFromCamera(new Vector2((event.clientX-r.left)*2/r.width-1,1-(event.clientY-r.top)*2/r.height),camera);
          const hit=ray.intersectObjects(handles.children.filter(m=>m.userData.feature),false)[0];
          if(hit)feature(hit.object.userData.feature);
        }
      });
      cleanups.push(()=>seat.dispose());
      cleanups.push(edits.subscribe(state=>{if(!state.active&&!state.replaying){draft=null;if(editing)positionProxy();ui?.sync();}}));
      session.setView(inputs.view??defaultView);
      feature(selected);paint();
      cleanups.push(session.onFrame(paint));
    }catch(e){await dispose();throw e;}
    function drawPiston(stroke){
      if(!root.parent)throw Error('Restore the study to the scene first.');
      const next=appendPiston(model,stroke);
      writeStudy(next,'Draw piston');
      return feature(featureId(next.pistons.at(-1).id,'mount-b'));
    }
    gesture=installPistonGesture({
      surface:doc.getElementById?.('viewport')?.querySelector('canvas[data-engine]'),win,root,
      view:session.readView,canDraw:()=>!!root.parent&&root.matrixWorld.determinant()!==0,
      supportMeshes:()=>handles.children.filter(m=>m.userData.feature==='opening'||m.userData.feature?.includes('/profile-')),
      preview:value=>{rebuild(value?appendPiston(model,value):model);paint();},
      reportError:error=>ui?.message(error.message),commit:drawPiston,place:input=>writeStudy(placeMount(model,input),'Place mount'),notify:()=>ui?.sync()
    });
    cleanups.push(()=>gesture.dispose());
    const operations={
      addPiece(){
        const next=addStructure(model);writeStudy(next,'Add hinged piece');
        return feature(next.pieces.at(-1).id+'/profile-2');
      },
      piece({id,angle,yaw,fill}){
        const next=checkedGrammar(model),piece=next.pieces?.find(p=>p.id===id);
        if(!piece)throw Error('Choose a structural piece.');
        if(angle!==undefined)piece.angle=angle;
        if(yaw!==undefined)piece.yaw=yaw;
        if(fill!==undefined)piece.fill=fill;
        return writeStudy(next,'Adjust hinged piece');
      },
      profile({id,width,height}){
        const next=checkedGrammar(model),profile=structureFeature(next,id)?.profile;
        if(!profile)throw Error('Choose a cross section.');
        if(width!==undefined)profile.width=width;
        if(height!==undefined)profile.height=height;
        return writeStudy(next,'Reshape cross section');
      },
      insertProfile({id}){
        const next=checkedGrammar(model),station=structureFeature(next,id);
        if(!station?.profile)throw Error('Choose a cross section to insert after.');
        const added=insertAfter(station.piece,station.profile);
        writeStudy(next,'Insert cross section');
        return feature(station.piece.id+'/'+added.id);
      },
      removeProfile({id}){
        const next=checkedGrammar(model),station=structureFeature(next,id);
        if(!station?.profile||station.piece.profiles.length<=2)throw Error('A piece needs two or more cross sections.');
        if([next,...next.pistons].some(p=>p.onSection?.includes(id)))throw Error('Re-seat the attached piston mount before removing this section.');
        station.piece.profiles.splice(station.piece.profiles.indexOf(station.profile),1);
        writeStudy(next,'Remove cross section');return feature(station.piece.id+'/'+station.piece.profiles[0].id);
      },
      armPiston(){gesture.arm();return read();},drawPiston,
      armMount(){if(!['mount-a','mount-b'].includes(splitFeature(selected).part))throw Error('Select a mount to place.');gesture.arm(selected);return read();},
      placeMount(input){return writeStudy(placeMount(model,input),'Place mount');},
      select:feature,
      move({id,position}){return writeStudy(moveFeature(model,id,position),'Move '+featureLabel(id));},
      section({id,t,radius}){
        const next=checkedGrammar(model),{piston,part}=splitFeature(id),s=pistonBody(next,piston).sections.find(s=>s.id===part);
        if(!s)throw Error('Choose a section.');if(t!==undefined)s.t=t;if(radius!==undefined)s.radius=radius;
        return writeStudy(next,'Adjust '+labels[part]);
      },
      connection(value){if(structureFeature(model,selected))throw Error('Choose a piston to adjust its connection.');const next=checkedGrammar(model);pistonBody(next,splitFeature(selected).piston).occupancy=value;return writeStudy(next,'Change connection strength');},
      frame(){host.scene.frame([root]);paint();return read();},
      save(){const data=recipe();updateInputs(data);record({kind:'mothergrammar.save',phase:'applied',effective:data});return data;},
      capture(){paint();return {recipe:recipe(),png:canvas.toDataURL('image/png')};},
      image(){paint();return canvas.toDataURL('image/png');}
    };
    return {read,operations,dispose,mount({root:panel,invoke}){ui=mountStudio({panel,doc,canvas,read,invoke});ui.sync();}};
  }
};

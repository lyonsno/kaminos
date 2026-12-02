import {Group, Object3D, Raycaster, Vector2, Vector3, Matrix4, Quaternion, Euler} from '../lib/three.core.js';
import {checkedPose} from '../scene-edit-session.mjs';
import {initialGrammar, checkedGrammar, featureCenter, moveFeature, labels} from './mothergrammar/grammar.mjs';
import {makeParts, buildHandles, paintPlate} from './mothergrammar/drawing.mjs';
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
  const section=model.sections.find(s=>s.id===id);
  if(section)p.scale.fill(section.radius);
  return p;
}

export default {
  id:'mothergrammar',title:'Conditioning studio',
  async create({host,inputs,record,updateInputs}){
    const doc=host.controls.document, win=doc.defaultView, edits=win.kaminosSceneEdits;
    let model=checkedGrammar(inputs.grammar??initialGrammar());
    const root=new Group(),proxy=new Object3D();
    root.name='Opening and actuator';proxy.name='Active feature';
    put(root,checkedPose(inputs.placement??identity()));
    let selected=inputs.feature??'mount-b';
    if(!Object.hasOwn(labels,selected))throw Error('Unknown feature');
    const session=await host.scene.open(), canvas=doc.createElement('canvas'),layer=doc.createElement('canvas');
    canvas.width=canvas.height=layer.width=layer.height=512;
    canvas.setAttribute('aria-label','Live grayscale conditioning image');
    let asset,seat,ui,parts,handles,editing=false,lastView='',lastWorld='',dirty=true,disposed=false,draft=null;
    const cleanups=[];
    const key='@grammar:'+root.uuid,shapeKey=key+':source';
    function rebuild(){
      if(handles){handles.removeFromParent();for(const m of handles.children){m.geometry.dispose();m.material.dispose();}}
      parts=makeParts(model);handles=buildHandles(parts);root.add(handles);dirty=true;highlight();session.redraw();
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
    const read=()=>({...recipe(),mode:editing?'feature':'object',objectId:asset.id});
    function snapshot(){
      if(draft)return structuredClone(draft);
      root.updateWorldMatrix(true,false);
      const world=root.matrixWorld.clone().multiply(matrix(localPose(model,selected)));
      return {...asPose(world),feature:selected,source:checkedGrammar(model),frame:root.matrixWorld.toArray()};
    }
    function positionProxy(){
      const p=snapshot();put(proxy,p);
    }
    function applyPose(value) {
      const id=value.feature,source=value.source,frame=new Matrix4().fromArray(value.frame);
      const original=localPose(source,id),world=frame.clone().multiply(matrix(original));
      const start=asPose(world);
      const differs=field=>value[field].some((v,i)=>v!==start[field][i]);
      const moved=differs('position'),rotated=differs('rotation'),resized=differs('scale');
      if(!moved&&!rotated&&!resized)return checkedGrammar(source);
      if(frame.determinant()===0)throw Error('Give the study a nonzero scale to edit its features.');
      const inverse=frame.clone().invert();
      const position=new Vector3(...value.position).applyMatrix4(inverse).toArray();
      const next=moved?moveFeature(source,id,position):checkedGrammar(source);
      if(id==='opening'&&(rotated||resized)){
        // Carry the original world basis through the requested delta. A rotated opening can
        // already have world shear when its parent has unequal scales.
        const local=inverse.multiply(matrix(value)).multiply(matrix(start).invert()).multiply(world);
        const pose=asPose(local),represented=matrix(pose);
        if(local.elements.some((n,i)=>Math.abs(n-represented.elements[i])>1e-7*Math.max(1,Math.abs(n))))
          throw Error('This edit would shear the opening. Give the study uniform scale before rotating or resizing it.');
        next.opening.rotation=pose.rotation;next.opening.scale=pose.scale;
      }else if(id.startsWith('section-')&&resized){
        const section=next.sections.find(s=>s.id===id);
        const factors=value.scale.map((n,i)=>n/start.scale[i]);
        section.radius*=factors.sort((a,b)=>Math.abs(b-1)-Math.abs(a-1))[0];
      }
      return checkedGrammar(next);
    }
    function feature(id){
      if(!Object.hasOwn(labels,id))throw Error('Choose an opening, mount or section.');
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
        write:v=>{model=v.model;draft=null;rebuild();if(editing)positionProxy();}});
      cleanups.push(()=>{edits.discard(e=>e.id===shapeKey);edits.unregister(shapeKey);});
      edits.register(key,{read:snapshot,check:value=>{checkedPose(value);applyPose(value);return structuredClone(value);},
        write:value=>{model=applyPose(value);draft=structuredClone(value);rebuild();put(proxy,value);}});
      cleanups.push(()=>{edits.discard(e=>e.id===key);edits.unregister(key);});
      seat=host.controls.components.register(asset.id,{
        enter(){editing=true;draft=null;positionProxy();highlight();},
        exit(){editing=false;draft=null;highlight();},
        target(){if(!edits.state().active&&!edits.state().replaying)positionProxy();
          return {id:key,type:'conditioning-feature',label:labels[selected],object:proxy,read:snapshot,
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
    const operations={
      select:feature,
      move({id,position}){return writeStudy(moveFeature(model,id,position),'Move '+labels[id]);},
      section({id,t,radius}){
        const next=checkedGrammar(model),s=next.sections.find(s=>s.id===id);
        if(!s)throw Error('Choose a section.');if(t!==undefined)s.t=t;if(radius!==undefined)s.radius=radius;
        return writeStudy(next,'Adjust '+labels[id]);
      },
      connection(value){return writeStudy({...model,occupancy:value},'Change connection strength');},
      frame(){host.scene.frame([root]);paint();return read();},
      save(){const data=recipe();updateInputs(data);record({kind:'mothergrammar.save',phase:'applied',effective:data});return data;},
      image(){paint();return canvas.toDataURL('image/png');}
    };
    return {read,operations,dispose,mount({root:panel,invoke}){ui=mountStudio({panel,doc,canvas,read,invoke});ui.sync();}};
  }
};

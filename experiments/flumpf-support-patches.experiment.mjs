import {
  BoxGeometry, CylinderGeometry, DodecahedronGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial,
} from '../lib/three.core.js';
import {StorageInstancedBufferAttribute} from '../lib/three.webgpu.js';
import {createFlumpf} from '../ash/support-patches.mjs';
import {surfaceViews,ashResponse} from '../ash/surface-inspection.mjs';
import {createSupportPatchSurface} from '../ash/support-patch-surface.mjs';

import {prepareCrossings,dustCrossings,readCrossings} from './flumpf-crossed-bed.mjs';

const rail = {x: 0, y: .44, z: -.62, radius: .063, length: 1.6, segments:32};
const toolRadius = .16;
const start = [-1.28, .045, .25];
const dt = 1 / 30;

function prime(field) {
  const stride = 2 * field.pitch;
  for (let ix = -31; ix < 31; ix++) for (let iz = -29; iz < 28; iz++) {
    const x = (ix + .5) * stride, z = (iz + .5) * stride;
    const r = (x / 1.1) ** 2 + ((z - .19) / .86) ** 2;
    if (r >= 1) continue;
    const h = Math.round((.014 + .157 * (1 - r) ** 1.8) / .008) * .008;
    field.depositColumn(x, z, h * stride * stride, .2, 4);
  }
  for (let i = -38; i < 38; i++) for (const z of [-.04, -.02, 0, .02, .04]) {
    const x = (i + .5) * field.pitch;
    const h = .006 + .006 * (1 - (x / .8) ** 2) * (1 - (z / .05) ** 2);
    field.depositColumn(x, rail.z + z, h * field.pitch ** 2, .84);
  }
}

export default {
  id: 'flumpf-support-patches',
  title: 'Flumpf — pipe and scrape',
  async create({host, inputs, record, updateInputs}) {
    const yard = inputs.fixture === 'yard';
    function checkGrate(value){
      if(typeof value!=='boolean')throw Error('meshGrate must be a boolean');
      return value;
    }
    let meshGrate=yard && inputs.meshGrate!==undefined && checkGrate(inputs.meshGrate);
    let meshReceiver,grateToggle,grateIndex;
    const session = await host.scene.open();
    const base = host.scene.ground().height + .018;
    const fixture = new Group();
    const kilnField = yard || inputs.fixture === 'kilns';
    const shoes=inputs.fixture==='shoes';
    const detail=inputs.detail, yardShoe=yard && detail==='grate-scrape';
    const packing=shoes && inputs.packing===true;
    let comparison,preparePacking,transferButton,pressButton;
    const crossings = inputs.fixture === 'crossings' || shoes;
    const crossed=shoes && !packing && inputs.setup==='crossed';
    let study, shoeAPI, selected, compared, crossAfterSettling, secondPass;
    let comparisonMode=crossed?'cross':shoes && !packing ? inputs.setup??'drag' : 'drag';
    let inspection,keyButton,keyHint,shot=inputs.shot??(crossed?'bank':'overview');
    function keyLabel(){
      const state=inspection.keyState();
      if(keyHint){
        const hidden=state!=='on'||viewSelect.value!=='material';
        if(keyHint.hidden!==hidden)keyHint.hidden=hidden;
      }
      return state==='absent'?'Add warm key':state==='off'?'Remove warm key (off)':'Remove warm key';
    }
    async function closeStudy(errors=[]){
      for(const release of [()=>inspection?.dispose(),()=>surface.dispose(),()=>session.dispose()]){
        try{await release();}catch(error){errors.push(error);}
      }
      if(errors.length===1)throw errors[0];
      if(errors.length)throw new AggregateError(errors,'Failed to close the ash study');
    }
    if (shoes || yardShoe) {
      try {
        if (packing) ({preparePacking}=await import('./flumpf-packing-fixture.mjs'));
        shoeAPI=await import('./flumpf-shoe-fixture.mjs');
        study=yardShoe ? {tools:[shoeAPI.makeYardShoe(base)]} : await shoeAPI.makeShoeFixture(fixture,base);
        if(shoes && !packing)inspection=shoeAPI.inspectShoes(host.scene,session,base);
        selected=study.tools.find(t=>t.id===(packing ? 'bear' : yardShoe ? 'comb' : inputs.shoe??'comb'));
        if(!selected)throw Error('Unknown ash contact mesh');
      } catch(error) {await session.dispose();throw error;}
    }
    fixture.name = yard ? 'Firing yard' : crossings ? 'Matched ash beds' : kilnField ? 'Ten kilns and stockroom parts' : 'Pipe and ash bed';
    let kilnScene;
    if (kilnField) {
      try {
        const {makeKilnFixture} = await import('./flumpf-kiln-fixture.mjs');
        kilnScene = await makeKilnFixture(fixture,yard);
        if(yard){
          const {yardGrateSurface}=await import('./flumpf-grate-support.mjs');
          grateIndex=kilnScene.receivers.indexOf(kilnScene.grateReceiver);
          if(grateIndex<0)throw Error('The yard is missing its grate');
          meshReceiver={...kilnScene.grateReceiver,createSurface:yardGrateSurface};
        }
      } catch (error) {
        await session.dispose();
        throw error;
      }
    }
    // Ordinary contact closes pore space just as it does in the packing study.
    // The matched crossing-history control keeps its original loose beds.
    const poreFraction=crossings && !shoes ? 0 : .25;
    let inspectionPose=null,seedDetail=null;
    if(kilnField && detail==='kiln-lip'){
      const receiver=kilnScene.receivers[0], region=kilnScene.emission[0];
      const x=region.minX+region.width/2;
      const step=receiver.pitch/2;
      let front=null;
      for(let z=region.minZ;z<=region.minZ+region.depth;z+=step){
        const y=receiver.sample(x,z);
        if(y>=region.minRoofHeight)front={z,y};
      }
      if(!front)throw Error('No supported front lip on the kiln inspection mesh');
      const {z,y}=front;
      inspectionPose={target:[x,base+y,z],position:[x+.17,base+y+.07,z+.32]};
      seedDetail=field=>{
        for(let i=-9;i<=9;i++)for(let j=-5;j<=2;j++)
          field.depositColumn(x+i*step,z+j*step,.007*step*step,region.y);
      };
    } else if(yard){
      if(yardShoe){
        inspectionPose={target:[-.82,base+.04,1.6],position:[-.65,base+1.74,3.13]};
      }else if(detail==='grate'){
        const g=kilnScene.emission[grateIndex],x=g.minX+.5*g.width,z=g.minZ+.5*g.depth;
        inspectionPose={target:[x,base+.055,z],position:[x+.4,base+.83,z+.88]};
      }
      // An old dusting on the front ledge makes arriving flakes distinguishable
      // from the ash already resting on the hardware.
      const region=kilnScene.emission[0], pitch=kilnScene.receivers[0].pitch;
      seedDetail=field=>{
        // A single loose tile beside the grate. Its first contact creates history.
        if(yardShoe)field.add('floor',-.32,1.6,.024*field.tileSize**2,0);
        for(let i=-11;i<=11;i++)for(let j=0;j<7;j++){
          const x=region.minX+region.width*.5+i*pitch;
          const z=region.minZ+region.depth*(.64+.012*j);
          field.depositColumn(x,z,.0035*pitch*pitch,region.y);
        }
      };
    } else if(!kilnField && !crossings && detail==='pipe-end'){
      const x=rail.x+rail.length/2;
      inspectionPose={target:[x-.045,base+rail.y+.05,rail.z],position:[x+.17,base+rail.y+.12,rail.z+.29]};
      seedDetail=field=>{
        const step=field.pitch/2;
        for(let i=0;i<30;i++)for(let j=-5;j<=5;j++)
          field.depositColumn(x-(i+.5)*step,rail.z+j*step,.007*step*step,rail.y+.2);
      };
    }
    const makeField = (useMesh=meshGrate) => kilnField
      ? createFlumpf({rail:null,depth:4,poreFraction,receivers:useMesh
        ? kilnScene.receivers.with(grateIndex,meshReceiver) : kilnScene.receivers})
      : createFlumpf({rail:crossings ? null : rail, floorHistory:crossings,poreFraction, receivers:study ? [study.receiver] : []});
    fixture.position.y = base;
    const supportMaterial = new MeshStandardMaterial({color: 0x33373c, roughness: .53});
    const plateMaterial = new MeshStandardMaterial({color: 0x6c6660, roughness: .92});
    const toolMaterial = study ? null : new MeshStandardMaterial({color: 0xaa6940, roughness: .44});
    const flakeMaterial = new MeshStandardMaterial({color: 0xd4bfa2, roughness: 1});
    const supportMesh = (geometry, material, x, y, z) => {
      const mesh = new Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.receiveShadow = true;
      fixture.add(mesh);
      return mesh;
    };
    if (kilnField) {
      supportMesh(new BoxGeometry(yard ? 6.6 : 13, .055, yard ? 5.8 : 7.2), plateMaterial, 0, -.0275, 0);
      supportMaterial.dispose();
    } else if (crossings) {
      supportMesh(new BoxGeometry(2.65,.035,shoes ? 2.28 : 1.38),plateMaterial,0,-.0175,0);
      supportMaterial.dispose();
    } else {
      supportMesh(new BoxGeometry(3.3, .055, 2.65), plateMaterial, 0, -.0275, 0);
      const pipe = supportMesh(new CylinderGeometry(rail.radius, rail.radius, rail.length, rail.segments), supportMaterial, rail.x, rail.y, rail.z);
      pipe.rotation.z = Math.PI / 2;
      for (const x of [-.61, .61]) supportMesh(new CylinderGeometry(.027, .041, rail.y, 16), supportMaterial, x, rail.y / 2, rail.z);
    }
    const workedFloor=!!study && !packing && inputs.workedFloor!==false;
    const surface = createSupportPatchSurface({packingRelief:packing,batchFloor:yard,workedFloor});
    fixture.add(surface.root);
    const flakeGeometry = new DodecahedronGeometry(1, 0);
    let flakes = null, flakeCapacity = 0;
    const transform = new Matrix4();

    const tool = selected?.root ?? new Mesh(new CylinderGeometry(toolRadius, toolRadius, .19, 32).translate(0, .095, 0), toolMaterial);
    if (!study) {
      tool.name = 'Scraper · drag across the ash';
      tool.position.set(start[0], base + start[1], start[2]);
    }
    let field = makeField();
    function prepareBeds() {
      crossAfterSettling=shoeAPI.prepareShoes(field,study,selected,packing ? 'packing' : comparisonMode);
      secondPass=crossAfterSettling?'pending':null;
      if (packing) comparison=preparePacking(field,study.tools[0].map);
      compared=selected;
    }
    if(seedDetail)seedDetail(field);
    else if (shoes) prepareBeds();
    else if (crossings) prepareCrossings(field,toolRadius);
    else if (!kilnField && inputs.seeded !== false) prime(field);
    let last = [...start], lastScrape = null, fallout = yard, emissionTick = 0, elapsed = 0;
    let status, falloutButton, undersideView, lastMap, viewSelect, viewKey;
    let intensity = 1, falloutPattern = 'field';
    // A 1.5 cm³ packet adds ~1.2 mm across a full hearthstone cell.
    // Keep the number of moving flakes independent of the loose bulk.
    let packetCm3=1.5, packetInput;
    let roofs = [];
    function chooseRoofs() {
      if (!kilnField || yard) return;
      roofs = [0, kilnScene.kilnCount-1].map(index => {
        const support = field.footprints[index];
        const cell = support.crown(kilnScene.emission[index].minRoofHeight);
        if (!cell) throw Error(`No receiving roof on ${support.id}`);
        return {support,cell};
      });
    }
    chooseRoofs();
    const grateCm3=()=>field.footprints[grateIndex].bulkVolume*1e6;
    const read = () => ({
      route: 'support-local thickness and ballistic packets',
      fixtureId: fixtureAsset.id, toolId: selected?.handle?.id ?? toolAsset?.id ?? null, tool: selected?.pose.position ?? last.slice(), fallout,
      floorPatches: field.patchCount('floor'), railPatches: field.patchCount('rail'),
      volume: field.volume(), airborne: field.parcels.length, lastScrape,
      settling: field.active() || !!crossAfterSettling, ...field.settlement(),
      ...(yard && {packetCm3,meshGrate:field.footprints[grateIndex].kind==='casting',
        gratePatches:field.footprints[grateIndex].count,grateCm3:grateCm3()}),
      ...(yardShoe && {selected:selected.id,workedFloor}),
      ...(packing && {packing:comparison.read()}),
      ...(shoes && {workedFloor,selected:selected.id,compared:compared.id,pressOnly:comparisonMode==='press',comparisonMode,yaw:selected.pose.yaw, shoes:study.tools.map(t=>({id:t.id,label:t.label,asset:t.asset??null,contactSamples:t.map.hits})),
        sections:[shoeAPI.shoeSection(field,-.64),shoeAPI.shoeSection(field,.64)],
        timberVolume:field.footprints[0].occupied().reduce((v,c)=>v+c.thickness*field.footprints[0].cellArea(c),0)}),
      ...(crossings && !shoes && {crossings:readCrossings(field)}),
      ...(kilnField && {
        kilnCount:kilnScene.kilnCount, partCount:kilnScene.partCount, kilnAsset:kilnScene.kilnAsset,
        footprintPatches:field.footprints.reduce((sum,support)=>sum+support.count,0), intensity, falloutPattern,
        roofs:roofs.map(({support,cell})=>({
          id:support.id,x:cell.x,y:base+cell.y,z:cell.z,radius:cell.distance,depth:cell.thickness,
        })),
      }),
      ...surface.read(), view: session.readView(),
      ashResponse:ashResponse(surface.read().surfaceView,workedFloor),
      ...(inspection && {warmKeyId:inspection.keyId(),warmKeyState:inspection.keyState(),secondPass}),
    });
    const position = () => [tool.position.x, tool.position.y - base, tool.position.z];
    function syncView() {
      if (viewSelect) {
        viewSelect.value=surface.read().surfaceView;
        const response=ashResponse(viewSelect.value,workedFloor);
        viewKey.textContent=response.detail+(response.kind==='diagnostic' && viewSelect.value!=='rake' ? ' Unlit data.' : '');
      }
    }
    const sync = () => {
      if(grateToggle)grateToggle.checked=meshGrate;
      if (undersideView && lastMap!==selected.map) {
        lastMap=selected.map;
        const context=undersideView.getContext('2d');
        const pixels=context.createImageData(lastMap.n,lastMap.n);
        lastMap.values.forEach((q,i)=>{
          const shade=30+Math.round(.85*q);
          pixels.data.set([shade,shade,shade,q===255 ? 0 : 255],i*4);
        });
        context.putImageData(pixels,0,0);
      }
      if (status && packing) {
        const {stage,presses}=comparison.read();
        status.textContent=presses ? presses.map((r,i)=>(i?'Packed':'Loose')+' pad · '+(r.compacted*1e6).toFixed(0)+' cm³ compressed · '+(r.ejected*1e6).toFixed(0)+' cm³ displaced').join(' / ')
          : stage==='transferred' ? (field.active() ? 'Samples falling and settling' : 'Equal amounts of ash landed. Both pads can now be pressed.') : 'Left bed loose · right bed prepressed · equal starting height';
        if (transferButton) transferButton.disabled=stage!=='prepared';
        if (pressButton) pressButton.disabled=stage!=='transferred'||field.active();
      } else if (status && shoes) {
        const prepared=comparisonMode==='cross'
          ? compared.label+({pending:' · settling before the second pass',applied:' · one pass on left, crossed on right',missed:' · second pass missed the ash',cancelled:' · second pass interrupted'})[secondPass]
          : comparisonMode==='turn' ? compared.label+' · press on left, turn on right' : 'Smooth shoe on left · '+compared.label+' on right';
        status.textContent=lastScrape ? (secondPass==='cancelled'?'Cross interrupted · ':'')+study.tools.find(t=>t.id===lastScrape.shoe).label+' · '+(lastScrape.compacted*1e6).toFixed(1)+' cm³ compressed · '+(lastScrape.removed*1e6).toFixed(1)+' cm³ displaced' : prepared;
      } else if(status && yard) {
        const volume=grateCm3();
        const amount=volume>0 && volume<.05 ? '<0.1' : volume.toFixed(1);
        status.textContent=`${amount} cm³ on grate · ${field.parcels.length} packets moving${field.settlement().queuedSlopeCells ? ' · settling floor' : ''}`;
        if(lastScrape)status.textContent+=' · '+(lastScrape.removed*1e6).toFixed(1)+' cm³ displaced';
      } else if (status) status.textContent = `${field.patchCount('floor')} floor patches · ${kilnField ? field.footprints.reduce((sum,support)=>sum+support.count,0) + ' object patches' : field.patchCount('rail') + ' pipe patches'} · ${field.parcels.length} packets moving${field.settlement().queuedSlopeCells ? ' · settling floor' : ''}`;
      if (falloutButton) falloutButton.textContent = fallout ? 'Stop fallout' : 'Start fallout';
    };
    const redraw = () => {
      surface.update(field);
      if (field.parcels.length > flakeCapacity) {
        if (flakes) {fixture.remove(flakes);flakes.dispose();}
        flakeCapacity = Math.max(64, flakeCapacity * 2, field.parcels.length);
        flakes = new InstancedMesh(flakeGeometry, flakeMaterial, flakeCapacity);
        // The moving draw count grows within this allocation. Use storage
        // from the first draw so a smaller initial count cannot route it to a UBO.
        flakes.instanceMatrix = new StorageInstancedBufferAttribute(flakes.instanceMatrix.array,16);
        flakes.frustumCulled = false;
        fixture.add(flakes);
      }
      if (flakes) flakes.count = field.parcels.length;
      for (let i = 0; i < field.parcels.length; i++) {
        const p = field.parcels[i];
        const size = Math.max(.002, Math.min(.009, Math.cbrt(p.volume) * .25));
        transform.makeScale(size, size, size).setPosition(p.x, p.y, p.z);
        flakes.setMatrixAt(i, transform);
      }
      if (flakes) flakes.instanceMatrix.needsUpdate = true;
      sync();
      session.redraw();
    };
    const applyMove = (to) => {
      if (to.every((value, i) => Math.abs(value - last[i]) < 1e-8)) return false;
      const from = last;
      last = to;
      const change = field.sweep(from, to, toolRadius);
      if (change.removed > 0) {
        lastScrape = change;
        record({kind:'flumpf.scrape', phase:'applied', requested:{from, to, radius:toolRadius}, effective:change});
      }
      return true;
    };
    function moveShoes() {
      let moved=false;
      for (const t of study.tools) {
        const result=shoeAPI.moveShoe(field,t,base);
        if (!result) continue;
        moved=true;
        if (result.floorContact || result.removed>0 || result.compacted>0) {
          if(crossAfterSettling)secondPass='cancelled';
          crossAfterSettling=null;
          lastScrape=result;
          record({kind:'flumpf.shoeScrape',phase:'applied',effective:result});
        }
      }
      return moved;
    }
    const sample = (n) => {
      const k = Math.sin(n * 127.1 + 311.7) * 43758.5453;
      return k - Math.floor(k);
    };
    const step = () => {
      if (fallout && kilnField && falloutPattern === 'roofs') {
        const spread = Math.min(.085, ...roofs.map(({cell})=>.75*cell.distance));
        for (let i = 0; i < intensity*4; i++) {
          const n = emissionTick++;
          const radius = spread*Math.sqrt(sample(n*2)), angle = 2*Math.PI*sample(n*2+1);
          const dx = radius*Math.cos(angle), dz = radius*Math.sin(angle);
          for (const {cell} of roofs) field.emit({
            x:cell.x+dx,z:cell.z+dz,y:cell.y+.45,volume:.00011,floorLevel:4,
          });
        }
      } else if (fallout && yard) {
        for(let i=0;i<intensity*8;i++){
          const n=emissionTick++;
          field.emit({x:(sample(2*n)-.5)*5.9,z:(sample(2*n+1)-.5)*4.9,y:kilnScene.emission[0].y+.25,volume:packetCm3/1e6,floorLevel:4});
        }
      } else if (fallout && kilnField) {
        for (const region of kilnScene.emission) for (let i = 0; i < intensity; i++) {
          const n = emissionTick++;
          field.emit({
            x:region.minX + sample(n * 2) * region.width, z:region.minZ + sample(n * 2 + 1) * region.depth,
            y:region.y, volume:.00011, floorLevel:4,
          });
        }
      } else if (fallout) {
        for (let i = 0; i < 18; i++) {
          const n = emissionTick++;
          const x = (sample(n * 3) - .5) * 1.76;
          const z = i < 6 ? rail.z + (sample(n * 3 + 1) - .5) * .106 : .18 + (sample(n * 3 + 1) - .5) * 1.26;
          field.emit({x, z, y: .89 + sample(n * 3 + 2) * .07, volume: .000016, floorLevel: 4});
        }
      }
      field.advance(dt);
      if(crossAfterSettling && !field.active()){
        const cut=crossAfterSettling();
        secondPass=cut.removed>0 || cut.compacted>0 ? 'applied':'missed';
        crossAfterSettling=null;
      }
    };

    const shoeOverview=shoes ? {position:[0,base+3.3,2.5],target:[0,base+.02,0]} : null;
    // Only the reproducible starting strokes and inspection choices belong
    // to the bench recipe. read() reports the live camera and later edits.
    function remember(){
      if(inspection)updateInputs?.({...inputs,setup:comparisonMode==='cross'?'crossed':comparisonMode,
        shoe:compared.id,shot,warmKey:!!inspection.keyId(),inspection:surface.read().surfaceView});
    }
    function frameShoes(name){
      if(name==='overview')session.setView(shoeOverview);
      else inspection.frame(name);
      shot=name;
    }
    let fixtureAsset, toolAsset;
    try {
      fixtureAsset = await session.attach(fixture, {owned:true, presentation:true, metadata:{label:fixture.name, source:'flumpf:support-patches', type:'experiment'}});
      if (study) {
        for (const t of study.tools) t.handle=await session.attach(t.root,{owned:true,retireHistory:true,metadata:{label:t.label,source:t.asset??'flumpf:'+t.id,type:'experiment'}});
        toolAsset=selected.handle;
        if(!inspection || shot==='overview')host.scene.select(toolAsset.id);
        else host.scene.clearSelection(fixture.name+' · Choose Both beds to see the tools');
      } else if(!yard) toolAsset = await session.attach(tool, {owned:true, metadata:{label:tool.name, source:'flumpf:scraper', type:'experiment'}});
      if(inspection){
        inspection.setKey(inputs.warmKey??crossed);
        if(inputs.inspection!==undefined)surface.setView(inputs.inspection);
        frameShoes(shot);
      }
      else session.setView(inspectionPose ?? (yard ? {position:[4.2,base+2.9,7.5],target:[0,base+.78,0]} : shoes ? shoeOverview : crossings ? {position:[0,base+4.1,2.35],target:[0,base+.025,0]} : kilnField
        ? {position:[4.7,base+8.4,19.5],target:[0,base+.5,0]}
        : {position:[2.45,base+2.05,3.35],target:[0,base+.16,-.06]}));
      redraw();
      session.onFrame(({deltaSeconds}) => {
        if(keyButton){
          const label=keyLabel();
          if(keyButton.textContent!==label)keyButton.textContent=label;
        }
        const moved = study ? moveShoes() : !yard && applyMove(position());
        if (!fallout && !field.active() && !crossAfterSettling) {
          if (moved) redraw();
          elapsed = 0;
          return;
        }
        elapsed += Math.min(deltaSeconds, .1);
        const due = elapsed >= dt;
        while (elapsed >= dt) {step();elapsed -= dt;}
        if (due || moved) redraw();
      });
    } catch (error) {
      await closeStudy([error]);
    }

    let kilnFire=null, fireRequest=null;
    const ignition=new AbortController();
    function lightKiln() {
      if(kilnFire?.active()){
        host.scene.select(kilnFire.id);return kilnFire.id;
      }
      if(!fireRequest){
        const kiln=kilnScene.emission[0];
        const x=kiln.minX+kiln.width*.5,z=kiln.minZ+kiln.depth*.76;
        const hearth=base+(kiln.y-.35)*.37;
        fireRequest=host.fire.placeBasin(
          'vsp-71e0124c1a04c34ca6594f57b769c7a9ae1e9105de66e58a4b683ac23aa31db4',
          {label:'Kiln fire',signal:ignition.signal,scale:.20,position:[x,hearth+.12,z],
           emitter:{position:[x,hearth,z],rotation:[0,0,0],scale:[.085,.085,.085]}}
        ).then(placed=>{kilnFire=placed;return placed.id;}).finally(()=>{fireRequest=null;});
      }
      return fireRequest;
    }
    function resetYardShoe(){
      if(!yardShoe)return;
      shoeAPI.parkYardShoe(selected,base);
      lastScrape=null;
      host.scene.refreshPresentation(selected.handle);
    }
    const operations = {
      ...(yard && {
        lightKiln,
        setMeshGrate(value){
          if(checkGrate(value)===meshGrate)return read();
          // Changing supports invalidates resting ash and pending runoff.
          // Keep the fire, camera and fallout controls, replay the same rain.
          const next=makeField(value);
          seedDetail(next);
          field=next;
          meshGrate=value;
          resetYardShoe();
          emissionTick=elapsed=0;
          redraw();
          const state=read();
          record({kind:'flumpf.meshGrate',phase:'applied',effective:state.meshGrate});
          return state;
        },
        setPacketCm3(value) {
          if (!Number.isFinite(value) || !(value/1e6>0)) throw Error('Enter a positive volume in cm³');
          packetCm3=value;
          if (packetInput) packetInput.value=String(value);
          record({kind:'flumpf.packetCm3',phase:'applied',effective:value});
          return read();
        },
      }),
      setSurfaceView(view) {
        if ((view==='packing' && !poreFraction) || (view==='sliding' && !study)) throw Error('This fixture does not record that signal');
        surface.setView(view);
        syncView();
        remember();
        session.redraw();
        record({kind:'flumpf.surfaceView',phase:'applied',target:fixtureAsset.id,effective:view});
        return read();
      },
      ...(inspection && {
        frameAsh(name){
          frameShoes(name);
          remember();
          record({kind:'flumpf.frameAsh',phase:'applied',target:fixtureAsset.id,effective:session.readView()});
          return read();
        },
        setWarmKey(enabled){
          inspection.setKey(enabled,true);
          remember();
          session.redraw();
          record({kind:'flumpf.warmKey',phase:'applied',target:fixtureAsset.id,effective:inspection.keyId()});
          return read();
        },
      }),
      ...(packing && {
        transferSamples(){comparison.transfer();redraw();return read();},
        pressDeposits(){comparison.press();redraw();return read();},
      }),
      ...(shoes && {
        selectShoe(id) {
          const next=study.tools.find(t=>t.id===id);
          if (!next) throw Error('Unknown contact mesh');
          selected=next;host.scene.select(next.handle.id);
          sync();
          return read();
        },
        scrapeTimber() {
          const cell=field.footprints[0].crown(study.bounds.min.y);
          if (!cell) throw Error('Timber has no receiving surface');
          const root=selected.root, z=cell.z, y=cell.y+.002;
          // Approach above the beam before lowering onto the coat.
          for (const point of [[root.position.x,study.bounds.max.y+.3,root.position.z],[cell.x,study.bounds.max.y+.3,z],[cell.x,y,z],[cell.x,y,study.bounds.max.z+.11]]) {
            root.position.set(point[0],base+point[1],point[2]);moveShoes();
          }
          host.scene.refreshPresentation(selected.handle);
          session.setView({position:[cell.x,base+y+.75,z+.50],target:[cell.x,base+y,z+.06]});
          redraw();return read();
        },
      }),
      ...(crossings && {dust(depth) {
        dustCrossings(field,depth);
        redraw();
        record({kind:'flumpf.dust',phase:'applied',effective:{depth}});
        return read();
      }}),
      ...(kilnField && {
        setIntensity(value) {
          if (!Number.isSafeInteger(value) || value < 1) throw Error('Enter a positive fallout intensity');
          intensity = value;
          record({kind:'flumpf.falloutIntensity',phase:'applied',effective:value});
          return read();
        },
        setFalloutPattern(value) {
          if (value !== 'field' && (yard || value !== 'roofs')) throw Error('Unknown fallout pattern');
          falloutPattern = value;
          record({kind:'flumpf.falloutPattern',phase:'applied',effective:value});
          return read();
        },
      }),
      setFallout(value) {
        if (typeof value !== 'boolean') throw Error('Expected a fallout switch');
        fallout = value;
        sync();
        session.redraw();
        record({kind:'flumpf.fallout', phase:'applied', effective:value});
        return read();
      },
      moveTool(input) {
        if(yard && !yardShoe)throw Error('The firing yard has no scraper');
        const to=Array.isArray(input) ? input : input?.position;
        const yaw=input?.yaw;
        if (!Array.isArray(to) || to.length !== 3 || !to.every(Number.isFinite)) throw Error('Invalid scraper position');
        if (study) {
          if (yaw!==undefined && !Number.isFinite(yaw)) throw Error('Invalid shoe yaw');
          selected.root.position.set(to[0],base+to[1],to[2]);
          if (yaw!==undefined) selected.root.rotation.y=yaw;
          host.scene.refreshPresentation(selected.handle);moveShoes();redraw();return read();
        }
        tool.position.set(to[0], base + to[1], to[2]);
        host.scene.refreshPresentation(toolAsset);
        applyMove(to.slice());
        redraw();
        return read();
      },
      reset(mode) {
        comparisonMode=shoes && !packing && mode==='cross' ? 'cross' : mode==='turn' || mode==='press' ? mode : 'drag';
        fallout = yard;
        emissionTick = elapsed = 0;
        last = [...start];
        lastScrape = null;
        field = makeField();
        chooseRoofs();
        if(seedDetail)seedDetail(field);
        else if (shoes) prepareBeds();
        else if (crossings) prepareCrossings(field,toolRadius);
        else if (!kilnField && inputs.seeded !== false) prime(field);
        surface.clear();
        resetYardShoe();
        if (shoes) {
          for (const t of study.tools) host.scene.refreshPresentation(t.handle);
          if(inspection){
            frameShoes(comparisonMode==='cross'?'bank':'overview');
            remember();
          }else session.setView(shoeOverview);
        }
        else if(!yard) {
          tool.position.set(start[0], base + start[1], start[2]);
          host.scene.refreshPresentation(toolAsset);
        }
        redraw();
        record({kind:'flumpf.reset', phase:'applied', effective:read()});
        return read();
      },
    };
    return {
      read, operations,
      mount({root, document, invoke}) {
        const intro = document.createElement('p');
        intro.textContent = yardShoe ? 'Drag the comb along Z through the ash beside the grate. Stop fallout to inspect the tracks. Switching the grate resets the bed and comb.' : yard ? 'Ash falls over the yard. Light the kiln to open its fire controls.' : inspectionPose ? 'Orbit below the dusted metal edge. Start fallout to add more ash, or reset to restore the initial dusting.' : packing ? 'The back beds start at the same height. Drag the bear through either bed, or transfer equal amounts onto the clean front pads and press them with the same flat shoe.' : shoes ? 'Compare the two tracks, then select any mesh behind the beds and drag or turn it through the ash. Lower it until its underside touches.' : crossings ? 'Left bed was scraped across, then front to back. Right bed was scraped in reverse order. Dust the front half of each bed or drag the amber scraper to make another stroke.' : kilnField
          ? 'Use Whole field to cover all objects, or Compare two roofs to deliver the same stream to the smallest and largest kiln.'
          : 'Select the amber scraper in the scene. Use G then X to drag it through the mound. Raise it to move above the ash. Start fallout to grow the deposit on the pipe and floor.';
        status = document.createElement('p');
        status.setAttribute('role', 'status');
        const button = (label, run) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          b.addEventListener('click', () => run().catch(error => {status.textContent = error.message;}));
          return b;
        };
        falloutButton = button('Start fallout', () => invoke('setFallout', !fallout));
        if(inspection)intro.textContent='Use Both beds to pick a tool. Drag it through the ash.';
        const identity=document.createElement('strong');
        identity.textContent=workedFloor?'Worked ash · analytic, no neural model':'Ash · analytic, no neural model';
        identity.style.cssText='display:block;margin:6px 0';
        root.append(identity);
        if(yard){
          const fire=button('Light kiln',async()=>{
            fire.disabled=true;
            try {await invoke('lightKiln');fire.textContent='Tune kiln fire';}
            finally {fire.disabled=false;}
          });
          const casting=document.createElement('label');
          grateToggle=document.createElement('input');
          grateToggle.type='checkbox';
          grateToggle.addEventListener('change',()=>invoke('setMeshGrate',grateToggle.checked).catch(error=>{
            grateToggle.checked=meshGrate;
            status.textContent=error.message;
          }));
          casting.append(grateToggle,' Use grate mesh (restarts yard ash)');
          root.append(fire,casting);
        }
        const viewLabel=document.createElement('label');
        viewLabel.textContent='Ash inspection ';
        viewSelect=document.createElement('select');
        viewSelect.setAttribute('aria-label','Ash inspection');
        for (const [value,text] of Object.entries(surfaceViews)) {
          if ((value==='packing' && !poreFraction) || (value==='sliding' && !study)) continue;
          const option=document.createElement('option');
          option.value=value;option.textContent=text;viewSelect.append(option);
        }
        viewSelect.addEventListener('change',()=>invoke('setSurfaceView',viewSelect.value).catch(e=>{status.textContent=e.message;}));
        viewLabel.append(viewSelect);
        viewKey=document.createElement('p');
        viewKey.style.cssText=intro.style.cssText='font-size:12px;margin:5px 0;line-height:1.4';
        root.append(viewLabel,viewKey);
        syncView();
        if(inspection){
          keyHint=document.createElement('p');
          keyHint.style.cssText=viewKey.style.cssText;
          keyHint.textContent='The warm key starts on the right bed. Remove it to compare both beds.';
          keyButton=button(keyLabel(),()=>invoke('setWarmKey',!inspection.keyId()));
          const frames=document.createElement('div');
          frames.style.cssText='display:flex;gap:4px;flex-wrap:wrap;margin:6px 0';
          for(const [name,label] of [['beds','Both beds'],['bank','Right bank'],['close','Close detail']])
            frames.append(button(label,()=>invoke('frameAsh',name)));
          frames.append(keyButton);
          root.append(frames,keyHint,status);
        }
        root.append(intro);
        if (shoes) {
          const label=document.createElement('label'), select=document.createElement('select');
          label.textContent=packing ? 'Contact mesh ' : 'Right-hand shoe ';
          for (const t of study.tools) {
            const opt=document.createElement('option');opt.value=t.id;opt.textContent=t.label;select.append(opt);
          }
          select.value=selected.id;label.append(select);
          select.addEventListener('change',()=>invoke('selectShoe',select.value).catch(e=>{status.textContent=e.message;}));
          const preview=document.createElement('figure');
          undersideView=document.createElement('canvas');
          undersideView.width=undersideView.height=selected.map.n;
          undersideView.style.cssText='width:64px;height:64px;image-rendering:pixelated;background:#684946';
          const caption=document.createElement('figcaption');caption.textContent='Underside · dark touches first';
          preview.style.cssText='display:flex;gap:8px;align-items:center;margin:6px 0';
          preview.append(undersideView,caption);
          if (packing) {
            transferButton=button('Transfer equal samples',()=>invoke('transferSamples'));
            pressButton=button('Press both deposits',()=>invoke('pressDeposits'));
            root.append(label,preview,transferButton,pressButton,button('Reset packing beds',()=>invoke('reset')));
          } else root.append(label,preview,button('Compare on fresh beds',()=>invoke('reset')),button('Compare presses',()=>invoke('reset','press')),button('Compare crossed scrapes',()=>invoke('reset','cross')),button('Compare press and turn',()=>invoke('reset','turn')),button('Scrape raised timber',()=>invoke('scrapeTimber')));
        }
        if (crossings && !packing) {
          const label = document.createElement('label');
          label.textContent = 'Dusting depth ';
          const depth = document.createElement('input');
          depth.type = 'number';
          depth.min = '.001'; depth.step = '.001'; depth.value = '.004';
          label.append(depth);
          root.append(label,button('Dust front halves', () => invoke('dust',depth.valueAsNumber)));
        } else if (!packing) root.append(falloutButton);
        if (!shoes) root.append(button('Reset fixture', () => invoke('reset')));
        if (kilnField) {
          const patternLabel = document.createElement('label');
          patternLabel.textContent = 'Fallout pattern ';
          const select = document.createElement('select');
          for (const [value,text] of [['field','Whole field'],['roofs','Compare two roofs']]) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = text;
            select.append(option);
          }
          select.value = falloutPattern;
          select.addEventListener('change', () => invoke('setFalloutPattern',select.value));
          patternLabel.append(select);
          if(!yard)root.append(patternLabel);
          else {
            const dose=document.createElement('label');
            dose.textContent='Ash per packet (cm³) ';
            packetInput=document.createElement('input');
            packetInput.type='number';
            packetInput.step='any';
            packetInput.value=String(packetCm3);
            packetInput.addEventListener('change',()=>invoke('setPacketCm3',packetInput.valueAsNumber).catch(error=>{
              packetInput.value=String(packetCm3);
              status.textContent=error.message;
            }));
            dose.append(packetInput);
            root.append(dose);
          }
          const label = document.createElement('label');
          label.textContent = 'Fallout intensity ';
          const input = document.createElement('input');
          input.type = 'number';
          input.min = '1';
          input.value = String(intensity);
          input.addEventListener('change', () => invoke('setIntensity',input.valueAsNumber).catch(error => {
            input.value = String(intensity);
            status.textContent = error.message;
          }));
          label.append(input);
          root.append(label);
        }
        if(!inspection)root.append(status);
        sync();
      },
      async dispose() {
        ignition.abort();
        if(fireRequest)await fireRequest.catch(()=>{});
        kilnFire?.dispose();
        if(yard && !yardShoe){tool.geometry.dispose();toolMaterial.dispose();}
        if (!flakes) {flakeGeometry.dispose();flakeMaterial.dispose();}
        await closeStudy();
      },
    };
  },
};

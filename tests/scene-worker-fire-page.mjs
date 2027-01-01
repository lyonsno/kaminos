// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
const module=await import('../src/scene-worker-fire-page.mjs').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND'||error.url!==new URL('../src/scene-worker-fire-page.mjs',import.meta.url).href)throw error;return {};});
class Element {
 constructor(tag='div'){this.tagName=tag.toUpperCase();this.dataset={};this.children=[];this.listeners={};this.hidden=false;this.value='';this.type='';this.min='';this.max='';this.step='';this.style={};this.attributes={};}
 appendChild(child){this.append(child);return child;}
 append(...children){for(const child of children){child.parentNode=this;this.children.push(child);}}
 replaceChildren(...children){this.children=[];this.append(...children);}
 setAttribute(key,value){this.attributes[key]=String(value);}
 addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
 removeEventListener(type,fn){this.listeners[type]=(this.listeners[type]??[]).filter(value=>value!==fn);}
 dispatch(type){for(const listener of this.listeners[type]??[])listener({target:this});return this['on'+type]?.({target:this});}
 querySelectorAll(selector){return this.all().filter(node=>selector==='input,select,button'?['INPUT','SELECT','BUTTON'].includes(node.tagName):selector==='[data-worker-fire-control]'?node.dataset.workerFireControl!==undefined:false);}
 all(){return this.children.flatMap(child=>[child,...(child.all?.()??[])]);}
 get options(){return this.tagName==='SELECT'?this.children:undefined;}
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({call:request,particleQualityHost}={}){
 assert.equal(typeof module.createSceneWorkerFireInspector,'function','selected fire needs its worker inspector presentation');
 const root=new Element(),section=new Element('section'),sources=new Map(),calls=[],reports=[];
 const source=(id,type,value,extra={})=>{const field=new Element(type==='select-one'?'select':'input');Object.assign(field,{type,value,...extra});sources.set(id,field);return field;};
 source('volume-immersed-radius','range','0.1',{min:'0',max:'0.5'});
 source('volume-immersed-fuel','range','2',{min:'0',max:'10',step:'.1'});
 source('volume-emitter-source-law','select-one','immersed-source');
 for(const [value,text]of [['immersed-source','Immersed source'],['inflow-boundary','Boundary inflow']]){const option=new Element('option');Object.assign(option,{value,textContent:text});sources.get('volume-emitter-source-law').append(option);}
 source('volume-physical-exposure','range','0',{min:'-8',max:'8',step:'.1'});
 source('volume-render-scale','range','0.5',{min:'.1',max:'1',step:'.1'});
 source('volume-fast-bypass','range','1',{min:'0',max:'1',step:'1'});
 source('volume-physical-knee','number','1');source('volume-emitter-inlet-temperature','number','2');
 const win={addEventListener(){},removeEventListener(){}};
 const document={defaultView:win,activeElement:null,addEventListener(){},removeEventListener(){},createElement:tag=>Object.assign(new Element(tag),{ownerDocument:document}),getElementById:id=>sources.get(id)??null};
 let ui={objects:[{id:'source-a',type:'flame-emitter',label:'Flame A'}],fields:[{id:'flame-field'}],selection:{ids:['source-a'],activeId:'source-a'},history:{undoCount:0,redoCount:0},document:{filename:'saved.kaminos.json'}};
 const settings={'volume-emitter-source-law':{value:'immersed-source'},'volume-immersed-fuel':{value:3},'volume-emitter-inlet-temperature':{value:2},'volume-physical-exposure':{value:1},'volume-render-scale':{value:.5},'volume-fast-bypass':{value:1},'volume-physical-knee':{value:1},'volume-tone-mapping':{value:'agx'}};
 const owner=module.createSceneWorkerFireInspector({document,root,section,particleQualityHost,readUi:()=>ui,call:(name,input,options)=>{calls.push({name,input,options});return request?request(name,input):Promise.resolve({id:input.id,settings:structuredClone(settings)});},report:value=>reports.push(value)});
 return {owner,root,section,sources,calls,reports,settings,setUi:value=>{ui=value;},ui:()=>ui,field:id=>root.all().find(row=>row.dataset.workerFireControl===id)};
}
test('ordinary emitter selection uses shared group labels, local source applicability and live descriptors',async()=>{
 const f=fixture();f.owner.render();await tick();
 assert.equal(f.section.hidden,false);assert.equal(f.calls[0].name,'fire.inspect');assert.equal(f.calls[0].options.readOnly,true);
 assert.equal(f.field('volume-immersed-fuel').value,'3');assert.equal(f.field('volume-immersed-fuel').type,'number');assert.equal(f.field('volume-immersed-fuel').min,'0');
 assert.equal(f.field('volume-emitter-inlet-temperature'),undefined,'inflow-only field does not appear for immersed sources');
 assert.equal(f.field('volume-physical-knee'),undefined,'custom tone mapping field does not appear for AgX');
 assert.equal(f.field('volume-fast-bypass'),undefined,'domain-only quality stays with domain selection');
 assert(f.root.all().some(node=>node.textContent==='Emitter & feed'));
 assert(f.root.all().some(node=>node.textContent==='Flame appearance'));
 const options=f.field('volume-emitter-source-law').options;assert.deepEqual(options.map(node=>node.textContent),['Immersed source','Boundary inflow']);
 f.owner.dispose();
});
test('domain selection exposes shared simulation settings with original input semantics and display conversion',async()=>{
 const f=fixture();f.setUi({...f.ui(),selection:{ids:['flame-field'],activeId:'flame-field'}});f.owner.render();await tick();
 assert.equal(f.field('volume-render-scale').value,'50');assert.equal(f.field('volume-render-scale').min,'10');assert.equal(f.field('volume-render-scale').max,'100');
 assert.equal(f.field('volume-fast-bypass').type,'checkbox');assert.equal(f.field('volume-fast-bypass').checked,true);
 assert.equal(f.field('volume-immersed-fuel'),undefined,'emitter feed does not impersonate domain settings');
 assert(f.root.all().some(node=>node.textContent==='Ray marching'));f.owner.dispose();
});
test('edits retain the selected worker identity and accepted value rather than mutating legacy controls',async()=>{
 const f=fixture({call:async(name,input)=>({id:input.id,settings:{'volume-render-scale':{value:name==='fire.edit'?input.value:.5}}})});
 f.setUi({...f.ui(),selection:{ids:['flame-field'],activeId:'flame-field'}});f.owner.render();await tick();
 const field=f.field('volume-render-scale');field.value='75';field.dispatch('change');await tick();
 assert.deepEqual(f.calls.at(-1).input,{id:'flame-field',key:'volume-render-scale',value:.75});assert.equal(f.calls.at(-1).name,'fire.edit');
 assert.equal(f.sources.get('volume-render-scale').value,'0.5');assert.equal(f.field('volume-render-scale').value,'75');f.owner.dispose();
});
test('cached selection avoids repeated reads and history transitions refresh once',async()=>{
 const f=fixture();f.owner.render();await tick();for(let index=0;index<30;index++)f.owner.render();assert.equal(f.calls.length,1);
 f.setUi({...f.ui(),history:{undoCount:1,redoCount:0}});f.owner.render();f.owner.render();await tick();assert.equal(f.calls.length,2);f.owner.dispose();
});
test('selection changes, invalid responses and disposal cannot publish stale fire properties',async()=>{
 const pending=[];const f=fixture({call:(name,input)=>new Promise(resolve=>pending.push({input,resolve}))});
 f.owner.render();f.setUi({...f.ui(),selection:{ids:['flame-field'],activeId:'flame-field'}});f.owner.render();
 pending[0].resolve({id:'source-a',settings:{'volume-immersed-fuel':{value:9}}});await tick();assert.equal(f.field('volume-immersed-fuel'),undefined);
 pending[1].resolve({id:'wrong-domain',settings:{'volume-render-scale':{value:1}}});await tick();assert.equal(f.field('volume-render-scale'),undefined);assert.match(f.reports.at(-1),/identity/i);
 f.owner.refresh();f.owner.render();assert.equal(pending.length,3);f.owner.dispose();pending[2].resolve({id:'flame-field',settings:{'volume-render-scale':{value:.3}}});await tick();assert.equal(f.section.hidden,true);assert.equal(f.root.children.length,0);
});
test('failed edits restore accepted fields and deselection clears their cache',async()=>{
 const f=fixture({call:async(name,input)=>{if(name==='fire.edit')throw Error('Unsupported setting');return {id:input.id,settings:{'volume-immersed-fuel':{value:3},'volume-emitter-source-law':{value:'immersed-source'}}};}});
 f.owner.render();await tick();f.field('volume-immersed-fuel').value='4';f.field('volume-immersed-fuel').dispatch('change');await tick();assert.equal(f.field('volume-immersed-fuel').value,'3');assert.match(f.reports.at(-1),/Unsupported setting/);
 f.setUi({...f.ui(),selection:{ids:[],activeId:null}});f.owner.render();assert.equal(f.section.hidden,true);assert.equal(f.root.children.length,0);f.owner.dispose();
});
test('an inspect started before an undo cannot certify the newer history state',async()=>{
 const pending=[],f=fixture({call:(name,input)=>new Promise(resolve=>pending.push({name,input,resolve}))});
 f.owner.render();f.setUi({...f.ui(),history:{undoCount:0,redoCount:1}});f.owner.render();
 assert.equal(pending.length,2,'new history invalidates the in-flight read');
 pending[0].resolve({id:'source-a',settings:{'volume-physical-exposure':{value:8}}});await tick();assert.equal(f.field('volume-physical-exposure'),undefined);
 pending[1].resolve({id:'source-a',settings:{'volume-physical-exposure':{value:2}}});await tick();assert.equal(f.field('volume-physical-exposure').value,'2');f.owner.dispose();
});
test('a pending edit cannot leave a newly selected domain waiting for another UI update',async()=>{
 let settleEdit;const f=fixture({call:(name,input)=>name==='fire.edit'?new Promise(resolve=>{settleEdit=resolve;}):Promise.resolve({id:input.id,settings:{'volume-physical-exposure':{value:1}}})});
 f.owner.render();await tick();f.field('volume-physical-exposure').value='3';f.field('volume-physical-exposure').dispatch('change');
 f.setUi({...f.ui(),selection:{ids:['flame-field'],activeId:'flame-field'}});f.owner.render();
 settleEdit({id:'source-a',settings:{'volume-physical-exposure':{value:3}}});await tick();
 assert.equal(f.calls.at(-1).name,'fire.inspect');assert.equal(f.calls.at(-1).input.id,'flame-field');assert.equal(f.field('volume-physical-exposure').value,'1');f.owner.dispose();
});
test('page editor mounts the fire panel and read-only inspection does not count as a pending edit',async()=>{
 const {mountSceneWorkerEditor}=await import('../src/scene-worker-editor-page.mjs');
 const f=fixture(),root=f.root,section=f.section,nodes=new Map([['selected-flame-fields',root],['selected-flame-properties',section],['transform-inspector-name',new Element()],['transform-inspector-id',new Element()]]);f.owner.dispose();
 const document={defaultView:{addEventListener(){},removeEventListener(){}},activeElement:null,addEventListener(){},removeEventListener(){},querySelectorAll:()=>[],createElement:tag=>Object.assign(new Element(tag),{ownerDocument:document}),getElementById:id=>nodes.get(id)??f.sources.get(id)??null};
 const window={addEventListener(){},removeEventListener(){},history:{state:null,replaceState(){}}};
 const calls=[];let finish;
 const editor=mountSceneWorkerEditor({document,window,readCamera:()=>({}),readUi:f.ui,page:{request:(name,input)=>{calls.push({name,input});return {completion:new Promise(resolve=>{finish=resolve;})};}}});
 editor.render(f.ui());assert.deepEqual(calls,[{name:'fire.inspect',input:{id:'source-a'}}]);assert.equal(editor.edits.state().pending,0);
 finish({output:{id:'source-a',settings:{'volume-physical-exposure':{value:1}}}});await tick();assert.equal(f.field('volume-physical-exposure').value,'1');
 for(let index=0;index<20;index++)editor.render(f.ui());assert.equal(calls.length,1);editor.dispose();assert.equal(section.hidden,true);
});
test('initialization progress defers inspection until the worker accepts commands',async()=>{
 let available=false;const f=fixture();f.owner.dispose();
 const owner=module.createSceneWorkerFireInspector({document:{createElement:tag=>new Element(tag),getElementById:id=>f.sources.get(id)},root:f.root,section:f.section,readUi:f.ui,available:()=>available,call:(name,input)=>{f.calls.push({name,input});return Promise.resolve({id:input.id,settings:{}});}});
 owner.render();await tick();assert.equal(f.calls.length,0,'startup selection is presentation only until initialization completes');available=true;owner.render();await tick();assert.equal(f.calls.length,1);owner.dispose();
});

test('emitter radius above the legacy slider maximum stays editable',async()=>{
 const f=fixture();
 f.settings['volume-immersed-radius']={value:.8};
 f.owner.render();await tick();
 const radius=f.field('volume-immersed-radius');
 assert.equal(radius.value,'0.8');assert.equal(radius.max,'');
 radius.value='.75';radius.dispatch('change');await tick();
 assert.equal(f.calls.at(-1).name,'fire.edit');assert.equal(f.calls.at(-1).input.value,.75);
 f.owner.dispose();
});
test('worker outliner keeps disclosure and label together in the ordinary compact leading cell',async()=>{
 const {mountSceneWorkerEditor}=await import('../src/scene-worker-editor-page.mjs');
 const list=new Element(),empty=new Element(),nodes=new Map([['scene-object-list',list],['transform-inspector-empty',empty]]);
 const ui={objects:[{id:'source',type:'flame-emitter'}],fields:[{id:'flame-field',label:'Fire & smoke'}],selection:{ids:[],activeId:null}};
 const document={activeElement:null,createElement:tag=>new Element(tag),querySelectorAll:()=>[],getElementById:id=>nodes.get(id)??null};
 const editor=mountSceneWorkerEditor({document,window:{addEventListener(){},removeEventListener(){}},page:{request:()=>({completion:Promise.resolve({output:{}})})},readCamera:()=>({}),readUi:()=>ui});
 editor.render(ui);const row=list.children.find(node=>node.dataset.sceneWorkerItemId==='flame-field');const leading=row.children[0],toggle=leading.children.find(node=>node.tagName==='BUTTON');
 assert.equal(leading.tagName,'SPAN','first grid cell follows ordinary outline nesting');assert.equal(toggle?.className,'scene-outline-toggle','reuse compact 14px toggle rule');assert.equal(toggle.attributes['aria-expanded'],'true');assert.equal(leading.children.at(-1).textContent,'Fire & smoke');
 let stopped=false;toggle.onclick({stopPropagation(){stopped=true;}});assert.equal(stopped,true);const collapsed=list.children.find(node=>node.dataset.sceneWorkerItemId==='flame-field').children[0].children[0];assert.equal(collapsed.attributes['aria-expanded'],'false');assert.equal(list.children.some(node=>node.dataset.sceneWorkerItemId==='source'),false);editor.dispose();
});
test('a single valid flame field suppresses the irrelevant empty transform prompt',async()=>{
 const {mountSceneWorkerEditor}=await import('../src/scene-worker-editor-page.mjs');const empty=new Element();
 let ui={objects:[],fields:[{id:'flame-field'}],selection:{ids:['flame-field'],activeId:'flame-field'}};
 const editor=mountSceneWorkerEditor({document:{getElementById:id=>id==='transform-inspector-empty'?empty:null,querySelectorAll:()=>[]},window:{addEventListener(){},removeEventListener(){}},page:{request:()=>({completion:Promise.resolve({output:{}})})},readCamera:()=>({}),readUi:()=>ui});
 editor.render(ui);assert.equal(empty.hidden,true);
 ui={...ui,selection:{ids:[],activeId:null}};editor.render(ui);assert.equal(empty.hidden,false);assert.equal(empty.textContent,'No object selected');editor.dispose();
});

test('worker flame coefficients have the ordinary scrub grip and restore the accepted number on cancellation',async()=>{
 const f=fixture();f.owner.render();await tick();
 const fuel=f.field('volume-immersed-fuel');assert.equal(fuel.style.cursor,'ew-resize');
 fuel.value='4';fuel.dispatch('pointercancel');assert.equal(fuel.value,'3');
 assert.equal(f.calls.filter(x=>x.name==='fire.edit').length,0);
 f.owner.dispose();
});

test('a held numeric scrub previews before release and Escape cancels the worker edit',async()=>{
 const f=fixture();f.owner.render();await tick();
 const fuel=f.field('volume-immersed-fuel');
 fuel.classList={contains:name=>name==='scrubbing'};fuel.value='4';fuel.dispatch('input');await tick();
 assert.equal(f.calls.at(-1).input.phase,'preview');assert.equal(f.calls.at(-1).input.value,4);
 fuel.dispatch('pointercancel');await tick();const edits=f.calls.filter(c=>c.name==='fire.edit');
 assert.equal(edits.at(-1).input.phase,'cancel');assert.equal(edits.at(-1).input.gestureId,edits[0].input.gestureId);
 f.owner.dispose();
});

test('fire field inspector selects the requested emitter for placement, including scenes with multiple sources',async()=>{
 const f=fixture();const ui=f.ui();
 f.setUi({...ui,selection:{ids:['flame-field'],activeId:'flame-field'},objects:[...ui.objects,{id:'source-b',type:'flame-emitter',label:'Torch B'}]});
 f.owner.render();await tick();
 const select=f.root.all().find(el=>el.tagName==='BUTTON'&&el.textContent.includes('Torch B'));
 assert.ok(select,'the inspector must offer the second source');await select.dispatch('click');
 assert.deepEqual(f.calls.at(-1).input,{ids:['source-b'],activeId:'source-b'});
});

test('source actions respect the worker assembly boundary and reach a placeable ordinary source',async()=>{
 const THREE=await import('../lib/three.webgpu.js');
 const {createWorkingScene}=await import('../src/working-scene.mjs');
 const {createSceneWorkerAuthoring}=await import('../src/scene-worker-authoring.mjs');
 const scene=createWorkingScene();
 for(const id of ['loose','outlet'])scene.put({id,type:'flame-emitter',label:id,object:new THREE.Group()});
 scene.setGroups([{id:'burner',label:'Burner',objectIds:['outlet'],assembly:{kind:'burner',roles:{outlet:'outlet'}}}]);
 const ordinary={workingScene:scene,readBounds:()=>null,authored:{snapshot:()=>({objects:scene.objects.map(({id,type,label})=>({id,type,label})),groups:scene.groups,selection:scene.selection})}};
 const owner=createSceneWorkerAuthoring({THREE,ordinary,fields:()=>[{id:'flame-field'}]});
 const ctx={assertCurrent(){}},select=input=>owner.commands['scene.select'](input,ctx);
 assert.equal(select({ids:['outlet']}).ui.selection.activeId,'@group:burner');
 const f=fixture({call:async(name,input)=>name==='fire.inspect'?{id:input.id,settings:{}}:select(input)});
 f.setUi(select({ids:['flame-field']}).ui);f.owner.render();await tick();
 const buttons=f.root.all().filter(el=>el.tagName==='BUTTON');
 assert.ok(!buttons.some(el=>el.textContent.includes('outlet')),'group selection cannot start a source gesture');
 assert.ok(f.root.all().some(el=>el.textContent?.includes('Edit Mode')&&el.textContent.includes('outlet')));
 await buttons.find(el=>el.textContent.includes('loose')).dispatch('click');
 assert.equal(scene.selection.activeId,'loose');
});

test('fire domain keeps the Material, Flow and Quality views across asynchronous inspection',async()=>{
 const particleMenu=new Element(),f=fixture({particleQualityHost:particleMenu}),ui=f.ui();f.setUi({...ui,selection:{ids:['flame-field'],activeId:'flame-field'}});
 f.owner.render();await tick();
 const tabs=f.root.all().filter(el=>el.attributes.role==='tab');
 assert.deepEqual(tabs.map(el=>el.textContent),['Material','Flow','Quality']);
 tabs[2].dispatch('click');
 const panel=f.root.all().find(el=>el.id===tabs[2].attributes['aria-controls']);
 assert.equal(panel.hidden,false);assert(panel.all().includes(f.field('volume-render-scale')));assert(panel.all().includes(particleMenu));
 const field=f.field('volume-render-scale');
 f.owner.refresh();f.owner.render();
 assert.equal(f.field('volume-render-scale'),field,'background inspection preserves the scrollable subtree');
 await tick();assert.equal(f.field('volume-render-scale'),field,'identical responses preserve the focused control');
 assert.equal(tabs[2].attributes['aria-selected'],'true');f.owner.dispose();
});

test('a focused field follows undo unless it contains a local draft',async()=>{
 const f=fixture();f.owner.render();await tick();
 const input=f.field('volume-physical-exposure'),doc=input.ownerDocument;doc.activeElement=input;
 f.settings['volume-physical-exposure'].value=2;f.owner.refresh();f.owner.render();await tick();
 assert.equal(input.value,'2');
 input.value='2.5';input.dispatch('input');f.settings['volume-physical-exposure'].value=3;
 f.owner.refresh();f.owner.render();await tick();assert.equal(input.value,'2.5');
 input.dispatch('blur');assert.equal(input.value,'3');f.owner.dispose();
});

test('a rejected numeric edit restores the accepted value on blur',async()=>{
 const f=fixture();f.owner.render();await tick();const input=f.field('volume-physical-exposure');
 input.value='27';input.validity={valid:false};input.dispatch('input');input.dispatch('change');input.dispatch('blur');
 assert.equal(input.value,'1');assert.equal(f.calls.filter(call=>call.name==='fire.edit').length,0);
 f.owner.dispose();
});

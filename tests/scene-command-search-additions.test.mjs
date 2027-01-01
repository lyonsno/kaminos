// kaminos-test: node
// A feature in its own file adds its commands to the search the page installs.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installCommandSearch} from '../src/scene-command-search.mjs';

// Only as much document as installing the search touches.
function element(){
  const found=new Map();
  return {style:{},dataset:{},children:[],hidden:false,classList:{add(){}},append(...nodes){this.children.push(...nodes);},setAttribute(){},removeAttribute(){},addEventListener(){},replaceChildren(){this.children=[];},
    querySelector(selector){if(!found.has(selector))found.set(selector,element());return found.get(selector);},contains:()=>false,focus(){},scrollIntoView(){}};
}
function search(commands,options={}){
  const document={...element(),defaultView:{addEventListener(){}},createElement:element,head:element(),body:element(),activeElement:null};
  return installCommandSearch({document,viewport:element(),commands:()=>commands,...options});
}
const cube={id:'add.cube',category:'Add',label:'Cube',aliases:['box'],run:()=>'cube'};

test('added commands are found, run and blocked like the page’s own',()=>{
  let busy=null,reason='Nothing to add';const api=search([cube],{blocked:()=>busy});
  api.add([{id:'add.mechanism',category:'Add',label:'Mechanism',aliases:['links','joints'],shortcut:'Shift M',disabled:()=>reason,run:()=>'mechanism'}]);
  assert.deepEqual(api.search('add').map(command=>command.id),['add.cube','add.mechanism'],'after the page’s own');
  assert.deepEqual(api.search('joints').map(command=>[command.label,command.shortcut]),[['Mechanism','Shift M']]);
  assert.throws(()=>api.run('add.mechanism'),/Nothing to add/);reason=null;assert.equal(api.run('add.mechanism'),'mechanism');
  busy='A scene document action is running';assert.throws(()=>api.run('add.mechanism'),/document action/);
});

test('two commands cannot share an id: the one added later is refused and nothing of its list is kept',()=>{
  const api=search([cube]);api.add([{id:'add.mechanism',category:'Add',label:'Mechanism',run(){}}]);
  for(const id of ['add.cube','add.mechanism'])assert.throws(()=>api.add([{id:'add.new',category:'Add',label:'New',run(){}},{id,category:'Add',label:'Other',run(){}}]),new RegExp(`Command ${id.replace('.','\\.')} is already in the search`));
  assert.throws(()=>api.add([{id:'add.twice',label:'A',run(){}},{id:'add.twice',label:'B',run(){}}]),/Command add\.twice is already in the search/);
  assert.deepEqual(api.search('').map(command=>command.id),['add.cube','add.mechanism']);
});

test('a command needs an id, a label and something to run',()=>{
  const api=search([cube]);
  for(const entry of [{label:'A',run(){}},{id:'a',run(){}},{id:'a',label:'A'},null])assert.throws(()=>api.add([entry]),/needs an id, a label and run/);
});

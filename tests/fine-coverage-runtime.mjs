// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createPageFlamePlacement} from '../src/page/flame-placement.mjs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('function updateAutomaticFineCoverage('),html.indexOf('function readFineCoverageState('));
function fixture({mode='fire',present=true,active=null,failSync=false}={}){
 const calls=[];
 const ctx={performance,readFineCoverageSettings:()=>({mode}),fineCoverageStatus:{},authoringBusy:false,sceneDocument:{state:()=>({})},scenePlacementTools:{edits:{state:()=>({active})}},flameDomainDraft:null,
 fineCoverageController:{due:()=>true,release:()=>calls.push('release'),update:()=>({status:'move',target:{translate:[0,2,0],scale:1}}),accept:()=>calls.push('accept')},
 volumePrototype:{fineCoverageInputs:()=>({status:'active'})},flameDomainTranslation:[0,0,0],flameDomainScale:1,flameEmitterPose:{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]},primaryAuthoredFlameSource:()=>present?{id:'flame-emitter'}:null,
 refreshFlameDomainPreview:()=>{},window:{}};
 ctx.flamePlacement=createPageFlamePlacement({
  primarySource:ctx.primaryAuthoredFlameSource,
  relocateRuntimeDomain(translation){calls.push(translation[1]===2?'move':'rollback-move');},
  applyRuntimeEmitterPose(){calls.push('write-source');},
  syncSources(){
   if(failSync&&ctx.flamePlacement.domainTranslation()[1]===2){failSync=false;throw new Error('sync failed');}
   calls.push('sync-sources');
  },
 });
 vm.createContext(ctx);vm.runInContext(source,ctx);ctx.updateAutomaticFineCoverage(1);return {calls,status:ctx.fineCoverageStatus,placement:ctx.flamePlacement};
}
test('fire remaining after source removal can move coverage without manufacturing a source',()=>{
 const f=fixture({present:false});assert.ok(f.calls.includes('move'));assert.ok(f.calls.includes('sync-sources'));assert.ok(!f.calls.includes('write-source'));
});
test('automatic relocation reprojects existing sources, yields during manual Fine edits, and rolls back on failure',()=>{
 assert.deepEqual(fixture().calls,['move','write-source','sync-sources','accept']);
 assert.deepEqual(fixture({active:{id:'@flame-domain'}}).calls,[]);
 assert.deepEqual(fixture({mode:'off'}).calls,['release']);
 const failed=fixture({present:false,failSync:true});
 assert.deepEqual(failed.calls,['move','rollback-move','sync-sources']);
 assert.deepEqual(failed.placement.domainTranslation(),[0,0,0]);
 assert.equal(failed.status.status,'error');
});

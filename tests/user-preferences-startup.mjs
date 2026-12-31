// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {resolveStartupSceneDefaults} from '../src/user-preferences.mjs';
import {readPageSource} from './helpers/page-source.mjs';
test('explicit scene defaults prevent stale per-port tweaks being restored first',()=>{
 const text=readPageSource();
 const start=text.indexOf('function restoreSettings() {'),end=text.indexOf('// Auto-save on any sidebar control change',start);
 const controls={'exposure-slider':{value:'1',dispatchEvent(){}}};
 const context={resolveStartupSceneDefaults,location:{href:'http://localhost/'},startupPreferences:{sceneDefaults:{environment:{name:'studio',exposure:.7}}},localStorage:{getItem:()=>JSON.stringify({'exposure-slider':'4',environmentName:'studio'})},KAMINOS_SETTINGS_KEY:'kaminos-settings',PERSISTED_SLIDERS:['exposure-slider'],PERSISTED_CHECKBOXES:[],restoringSettings:false,document:{getElementById:id=>controls[id]},normalizeEnvironmentRecipes:()=>({}),setRimLight(){},HDR_ENVS:{studio:{}},Event:class {}};
 vm.createContext(context);vm.runInContext(text.slice(start,end)+';restoreSettings();',context);
 assert.equal(controls['exposure-slider'].value,'1','explicit defaults must bypass implicit last-tweak restoration before the ordinary default-scene loader runs');
});

test('saved Automatic navigation overrides a stale per-port choice, but absent preferences preserve it',()=>{
 const text=readPageSource();
 const a=text.indexOf('  const applyNavigationPreference=value=>'),b=text.indexOf('  const initialEnvironment =',a);
 assert.ok(a>=0&&b>a,'navigation preference installation must be extractable');
 for(const [revision,navigationInput,expected] of [['saved',null,'trackpad'],['saved','mouse','mouse'],['saved','trackpad','trackpad'],[null,null,'mouse']]){
  const input={value:'mouse',dispatchEvent(){this.dispatched=true;}};
  const c={installRelativeNumberDrag(){},startupDefaults:{requested:'scene'},resolveStartupSceneDefaults,startupPreferences:{navigationInput},userPreferences:{state:()=>({receipt:{revision}})},document:{getElementById:()=>input},navigator:{platform:'MacIntel'},Event:class{},installUserPreferences:()=>({}),factorySceneDocument:{},preferencesUI:null,window:{location:{search:''}}};
  vm.createContext(c);vm.runInContext(text.slice(a,b),c);assert.equal(input.value,expected,JSON.stringify({revision,navigationInput}));assert.equal(!!input.dispatched,revision!==null);
 }
});

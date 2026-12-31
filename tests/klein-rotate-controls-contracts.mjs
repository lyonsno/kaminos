// kaminos-test: node
// Turn object in the Generate panel: what it sets, what it gives back, and how its grid is shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import {turnObjectSettings} from '../src/authoring-image-generation-ui.mjs';
import {generationImageView,generationComparisonView,shownRotation} from '../src/authoring-generate-layout.mjs';
import {KLEIN_ROTATE_PROMPT,kleinRotateViews} from '../src/authoring-image-models.mjs';

const before={level:'2-bit',aspect:'landscape',reference:false,prompt:'a bronze lantern'};
test('Turn object sets the only settings it can run with, and leaving it puts back the previous ones',()=>{
  const on=turnObjectSettings({turning:true,current:before});
  assert.deepEqual(on.settings,{level:'4-bit',aspect:'square',reference:true,prompt:KLEIN_ROTATE_PROMPT});
  const again=turnObjectSettings({turning:true,held:on.held,current:on.settings});
  assert.deepEqual(again.held,before,'choosing it twice keeps the original settings');
  assert.deepEqual(turnObjectSettings({turning:false,held:again.held,current:again.settings}),{held:null,settings:before});
});
test('a prompt written while turning is kept when leaving it',()=>{
  const on=turnObjectSettings({turning:true,current:before});
  assert.equal(turnObjectSettings({turning:false,held:on.held,current:{...on.settings,prompt:'my words'}}).settings.prompt,'my words');
});
const grid={kind:'image',source:'/grid.png'},input={kind:'image',source:'/orb.png',preparedSource:'/orb-cutout.png'};
const rotation={schema:'kaminos.turned-views.v1',views:kleinRotateViews(1024,1024)};
test('a turned grid is shown raw with the facing asked for in each cell, even when a cut-out exists',()=>{
  const view=generationImageView({selected:grid,rotation,preparedSource:'/grid-cutout.png',showSegmented:true});
  assert.equal(view.source,'/grid.png');
  assert.match(view.label,/asked for/i);
  for(const facing of ['front-right','right','back-right','back'])assert.ok(view.label.includes(facing));
  const pair=generationComparisonView({selected:grid,rotation,comparison:input,preparedSource:'/grid-cutout.png',showSegmented:true});
  assert.equal(pair.left,'/orb.png');assert.equal(pair.right.source,'/grid.png');assert.equal(pair.label,view.label);
});
test('an ordinary image still shows its cut-out',()=>{
  assert.equal(generationImageView({selected:grid,preparedSource:'/grid-cutout.png',showSegmented:true}).source,'/grid-cutout.png');
});
test('the caption says when the background was removed before turning',()=>{
  const label=backgroundRemoved=>generationImageView({selected:grid,rotation:{...rotation,backgroundRemoved}}).label;
  assert.match(label(true),/background was removed/i);assert.doesNotMatch(label(false),/background/i);
});
test('a turned grid is recognized with or without an image history',()=>{
  const made={...grid,provenance:{rotation}};
  assert.equal(shownRotation({selected:made}),rotation,'a page without history');
  assert.equal(shownRotation({selected:grid,viewed:made}),rotation,'a selection that does not carry its provenance');
  assert.equal(shownRotation({selected:made,viewed:{source:'/other.png',provenance:{}}}),rotation,'history still on another image');
  assert.equal(shownRotation({selected:grid,viewed:{source:'/other.png',provenance:{rotation}}}),null);
  assert.equal(shownRotation({selected:null,viewed:made}),null);
});

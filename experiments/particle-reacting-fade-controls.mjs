// Shared by both Workbench hosts so a saved control has the same meaning on either route.
export const reactingFadeControls=[
 ['reactingFadeStart','Reacting fade starts (peer density)','At or below this density of other reacting material the fade is strongest. Self and nonburning peers contribute zero.',.001],
 ['reactingFadeFull','Reacting fully visible (peer density)','At or above this density the fade has no effect. Each carrier uses the selected exchange stencil. Exchange spacing and emitter subdivisions set the physical reach.',.001],
 ['reactingFadeStrength','Reacting suppression strength','0 disables the fade. 1 can hide eligible carriers completely. Scales emitted light, scattered light, and extinction. Chemistry continues.',.05],
 ['reactingFadeWeakBurn','Protect weak burns (× reference burn rate)','0 applies the full density fade to every positive measured burn. Above 0, fade strength ramps from zero to full at this multiple of the reference burn rate. Edits work while paused.',.01],
 ['reactingFadePeerBurn','Peer counts fully at (× reference burn rate)','0 gives every positively burning neighbor its full material weight. Above 0, weakly burning neighbors contribute progressively less. Changes apply on the next exchange step.',.05],
 ['reactingFadeAfterglow','Also fade glowing material after burnout','Includes measured zero-burn carriers that still emit intrinsic light. These receive the full density fade and supply zero peer support. Dark soot and unmeasured newborns stay visible.',null],
];
export const reactingFadeKeys=reactingFadeControls.map(([key])=>key);
export const reactingFadeStatusHelp='New or recycled slots stay visible until the next exchange measures their neighborhood. Pausing holds that evidence. Diagnostic, seed-neighbor and cohort views bypass the fade.';
export function reactingFadeStatus(fade){
 if(fade?.peerWeightPending)return 'Showing previous peer weights until the next exchange step';
 switch(fade?.status){
  case 'off':return 'Particle fade off';
  case 'active':return 'Particle fade active';
  case 'inspection-bypass':return 'Particle fade bypassed during diagnostic or cohort inspection';
  case 'waiting-for-exchange':return 'Particle fade waiting for an advancing, enabled exchange';
  default:return 'Particle fade awaiting renderer';
 }
}

export const velocityControls=[
 ['apertureBirth','Place births inside aperture','Emitter births only. Fold radial overshoot back inside the lip by radius inversion. Keep axial position, original sampled material and weight. If the destination cell has no admitted supply, keep the original position. Works with grid transport alone.',null],
 ['carryVelocity','Carry emitter velocity','Emitter births only. Carry motion relative to the sampled fluid. Switching off releases this history and leaves the chemistry intact. Disabling transport freezes slip. Zero grid flow gain still advances slip, with no displacement from it. No pressure feedback.',null],
 ['nozzleBlend','Exit velocity mix','New births only. 0 follows the local fluid. 1 replaces grid velocity at birth with the jet after wall contact. Sliding along the wall removes outward motion and can reduce speed.',.05,1],
 ['nozzleLength','Virtual throat (Fine cells)','New births only. Length of a virtual taper just upstream of the aperture. A longer taper turns rim flow more gently. 0 skips wall contact. Supply stays fixed. Placement, when enabled, uses the exit opening.',.25],
 ['nozzleRoughness','Rim inset (radius fraction)','New births only. 0 is a straight tube. Below 1, a fixed uneven three-lobed lip diverts the outer stream inward through one sliding contact. No time noise.',.01],
 ['velocityDecay','Slip decay per reference step','Exponential relaxation toward grid flow. 0 turns drag off. 0.125 gives an eight-step e-folding time. Inertia and neighbor sharing can still change slip.',.01],
 ['velocityMemory','Inertia against flow changes','0 follows grid changes immediately plus any surviving slip. 1 first retains the previous velocity, then relaxes toward the current grid at the decay rate. At 1 with zero decay motion can be ballistic.',.05,1],
 ['velocityExchange','Slip exchange per reference step','Mix slip with nearby carriers weighted by represented volume on the same lattice. 0 disables sharing. Requires transport, connected exchange and grouping. Uses the exchange cadence with its own exponential rate even at zero chemical strength or zero flow gain.',.01],
];
export function velocityInactive(settings,key){
 if(settings.acquisitionMode!==2)return true;
 if(key==='apertureBirth'||key==='carryVelocity')return false;
 if(key==='nozzleLength'||key==='nozzleRoughness')return !settings.apertureBirth&&!settings.carryVelocity;
 return !settings.carryVelocity;
}
export const velocityKeys=velocityControls.map(([key])=>key);

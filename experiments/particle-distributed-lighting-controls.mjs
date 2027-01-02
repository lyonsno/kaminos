export const distributedLightControls=[
 ['distributedLightEnabled','Use pyramid distributed lighting','Deposit every carrier’s emitted power (4π · I) and soot plus persistent smoke into one world-space mip pyramid, gather 12 icosahedron cones into a half-resolution fluence/flux-direction volume each frame, and illuminate soot, smoke, and surfaces.',{}],
 ['phaseAsymmetry','Phase asymmetry (g)','Linear scattering phase asymmetry in [-1, 1]: 0 is isotropic; positive values boost forward scattering on backlit soot rims.',{min:-1,max:1,step:.05,digits:2}],
 ['distributedMultiScatter','One-bounce multiple scattering','Feed albedo · κ · s · φ from the previous frame back into mip-0 power q with no extra pass. Useful for pale high-albedo smoke.',{}],
 ['distributedSootMask','Skip empty light cells (soot mask)','Gather only at light-volume cells holding or neighboring soot when surface lighting is off.',{}],
 ['distributedLightSurfaces','Light scene surfaces','Publish fluence φ and flux direction d tile atlases to scene surface receivers with P1 irradiance φ · max(0, 1/4 − dot(d, n)/2).',{}],
 ['distributedLightGain','Distributed light gain','Multiplier on gathered fluence φ for scattered smoke, particles, and surfaces.',{min:0,step:.05,digits:2}],
 ['distributedSkyRadiance','Ambient sky radiance','Uniform exterior radiance L_env added when gather rays leave the domain, attenuated by overlying smoke.',{min:0,step:.02,digits:3}]
];
export const distributedLightKeys=distributedLightControls.map(([key])=>key);
export const distributedLightInactive=(s,key)=>key!=='distributedLightEnabled'&&!s.distributedLightEnabled;
export function distributedLightStatus(receipt){
 if(!receipt||receipt.effective!=='pyramid-12-cone-gather')return 'Pyramid lighting: off';
 return `Pyramid ${receipt.sourceDims.join('×')} (${receipt.mipLevels} mips) → light ${receipt.lightDims.join('×')}`+(receipt.multiScatterActive?' · +1 bounce':'')+(receipt.sootMask?' · soot-masked':'');
}

export const airControls=[
 ['airEnabled','Entrain ambient air','Emitter births with Fine exchange over whole sheet. Adds a separate pool of cold oxygen carriers. Requires Accept new particles and active species exchange. Switching this, air slots or field resolution resets particles, transferred smoke and air supply.',{}],
 ['airCapacity','Extra air slots','Slots reserved for air in addition to the normal particle budget. If full, unclaimed air stays available. Changing this resets the population.',{min:1,step:256,digits:0}],
 ['airVolume','Air volume fraction','Share of each eligible cell represented as air, weighted by its remaining excess oxygen. Acts at birth. Zero suspends new air. A claimed cell needs incoming flow to supply more.',{step:.005,digits:4,max:1}],
 ['airBand','Extra contact rings','Zero checks the eight exchange nodes touching the air cell. Each ring reaches one more exchange cell in all directions. Wider searches cost more and still need physical contact to mix.',{step:1,digits:0}],
 ['airOxygenMin','Minimum excess oxygen','Minimum available oxygen after reserving the oxygen needed to burn local Fine fuel. The moving supply can only lower this amount. Zero still requires actual oxygen.',{step:.01,digits:4,max:1}],
 ['airFuelMin','Minimum excess fuel','At least one nearby exchange node must have more unpaired fuel than this after accounting for its oxygen. Measured in carrier fuel concentration.',{step:.001,digits:5}],
 ['airLifetime','Unmixed air lifetime','Retire untouched air after this many reaction reference steps. After material exchange the usual survival rules take over. Normal age, quiet life and domain exits still apply throughout.',{step:1,digits:2,min:.01}]
];
export const airKeys=airControls.map(([key])=>key);
export const airInactive=(s,key)=>s.acquisitionMode!==2||!s.exchangeWholeSheet||(key!=='airEnabled'&&!s.airEnabled);

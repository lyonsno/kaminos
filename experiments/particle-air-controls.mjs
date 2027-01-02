export const mixingSplits={
 label:'Mixing splits per cell edge',
 help:'Split each mixing cell along all three axes, across the volume or near the emitter. 1 keeps the base size. 2 makes eight smaller cells. With air entrainment, each full air particle then represents one eighth as much volume. Changing the air grid resets particles and stored smoke.'
};

export const airControls=[
 ['airEnabled','Entrain ambient air','Emitter births with Fine exchange over whole sheet. Starts one moving air sample per exchange cell. Fuel contact promotes it to a separate pool of cold oxygen carriers. Inflow at the domain faces supplies replacements. Requires Accept new particles and active species exchange. Switching this, air slots or field resolution resets particles, transferred smoke and air supply.',{}],
 ['airCapacity','Extra air slots','Slots reserved for air in addition to the normal particle budget. If full, unclaimed air continues moving. It can still leave or lose oxygen. Changing this resets the population.',{min:1,step:256,digits:0}],
 ['airVolume','Air volume fraction','Fraction of the available air sample volume to represent at birth. Each sample is spent once. Zero suspends new air while continuing to exchange the reference fuel used to judge burnout.',{step:.005,digits:4,max:1}],
 ['airBand','Extra contact rings','Zero reaches 1.5 exchange cell widths from the moving air point on each axis. Each ring extends that box by one cell per side. Wider searches cost more. Exchange still needs overlapping support.',{step:1,digits:0}],
 ['airOxygenMin','Minimum excess oxygen','Minimum excess oxygen in exchange-cell units after reserving oxygen for local Fine fuel. Inflow can contribute a partial cell at contact. Zero still requires oxygen.',{step:.01,digits:4,max:1}],
 ['airFuelMin','Minimum excess fuel','At least one carrier within contact reach must have more unpaired fuel than this after exchange. Measured in carrier fuel concentration.',{step:.001,digits:5}],
 ['airLifetime','Unmixed air lifetime','Retire untouched air after this many reaction reference steps. After material exchange the usual survival rules take over. Normal age, quiet life and domain exits still apply throughout.',{step:1,digits:2,min:.01}]
];
export const airKeys=airControls.map(([key])=>key);
export const airInactive=(s,key)=>s.acquisitionMode!==2||!s.exchangeWholeSheet||(key!=='airEnabled'&&!s.airEnabled);

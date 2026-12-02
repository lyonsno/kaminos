// Two equal beds, same scraper and paths. Only their order differs.
const centers = [-.64,.64];
const halfWidth = .54;
const bedDepth = .056;
const strokeDepth = .046;
const extent = .32;

function bedCells(field,visit) {
  const pitch = field.pitch*2;
  for (const center of centers) {
    const xmin = Math.ceil((center-halfWidth)/pitch-.5);
    const xmax = Math.floor((center+halfWidth)/pitch-.5);
    for (let ix=xmin;ix<=xmax;ix++) for (let iz=Math.ceil(-halfWidth/pitch-.5);iz<=Math.floor(halfWidth/pitch-.5);iz++) {
      visit((ix+.5)*pitch,(iz+.5)*pitch,pitch);
    }
  }
}

export function fillCrossedBeds(field) {
  bedCells(field,(x,z,pitch) => field.add('floor',x,z,bedDepth*pitch*pitch,4));
}
export function prepareCrossings(field,radius) {
  fillCrossedBeds(field);
  for (const center of centers) {
    const east = [[center-extent,strokeDepth,0],[center+extent,strokeDepth,0]];
    const north = [[center,strokeDepth,-extent],[center,strokeDepth,extent]];
    for (const segment of center < 0 ? [east,north] : [north,east]) field.sweep(...segment,radius);
  }
}

export function dustCrossings(field,depth) {
  if (!Number.isFinite(depth) || depth <= 0) throw Error('Enter a positive dusting depth');
  bedCells(field,(x,z,pitch) => {
    if (z > 0) field.emit({x,z,y:.22,volume:depth*pitch*pitch,floorLevel:4});
  });
}

export function readCrossings(field) {
  return centers.map(x => [-.03,.03].map(z => {
    const px = x+field.pitch/2;
    return {x:px,z,height:field.height('floor',px,z),mark:field.floorHistory.sample(px,z)};
  }));
}

export const MIXING_RECIPE = Object.freeze({
  gravel: 48,
  sand: 224,
  crumb: 960,
  bed: 1152,
  depth: .00235,
});

export const WORKED_EARTH_RECIPE = Object.freeze({
  ...MIXING_RECIPE,
  crumb: 192,
  depth: .00215,
  clodsAcross: 3,
});

const areaRatio=(5/3)**2;
export const LARGE_WORKED_EARTH_RECIPE = Object.freeze({
  ...WORKED_EARTH_RECIPE,
  clodsAcross: 5,
  gravel: Math.round(WORKED_EARTH_RECIPE.gravel*areaRatio),
  sand: Math.round(WORKED_EARTH_RECIPE.sand*areaRatio),
  crumb: Math.round(WORKED_EARTH_RECIPE.crumb*areaRatio),
});

const layers=10;
const layerThickness=WORKED_EARTH_RECIPE.depth*.86;
export const DEEP_WORKED_EARTH_RECIPE = Object.freeze({
  ...WORKED_EARTH_RECIPE,
  layers,
  layerThickness,
  layerPitch: layerThickness+.00012,
  seamGap: .00012,
  gravel: WORKED_EARTH_RECIPE.gravel*layers,
  sand: WORKED_EARTH_RECIPE.sand*layers,
  crumb: WORKED_EARTH_RECIPE.crumb*layers,
  trayWallHeight: .0215,
});

const BODY_WORDS = 24;

// A finite charge of three loose ingredients above a damp, continuous bed.
// Mass and inertia follow the actual collider geometry at each ingredient scale.
export function placeMixingIngredients({floats, grainCount, massScale, matrixMass, random, workedRecipe=null}) {
  const {gravel, sand, crumb, depth} = workedRecipe ?? MIXING_RECIPE;
  const layout = workedRecipe ? [
    {id:'gravel', name:'Gravel', count:gravel, x:-.011, z:-.0009, nx:16, nz:3, spacing:.0014, y:depth+.00085},
    {id:'sand', name:'Coarse sand', count:sand, x:-.0107, z:.0006, nx:32, nz:7, spacing:.00067, y:depth+.00055},
    {id:'crumb', name:'Dry crumbs', count:crumb, x:-.0112, z:-.0049, nx:24, nz:8, spacing:.00089, y:depth+.00075},
  ] : [
    {id:'gravel', name:'Gravel', count:gravel, x:.0024, z:-.0055, nx:7, nz:10, spacing:.00112, y:depth+.00076},
    {id:'sand', name:'Coarse sand', count:sand, x:.0017, z:-.0059, nx:16, nz:22, spacing:.00052, y:depth+.00195},
    {id:'crumb', name:'Dry crumbs', count:crumb, x:-.011, z:-.0058, nx:18, nz:18, spacing:.00068, y:depth+.00056},
  ];
  if(workedRecipe===LARGE_WORKED_EARTH_RECIPE){
    for(const row of layout){
      const oldWidth=(row.nx-1)*row.spacing,oldDepth=(row.nz-1)*row.spacing;
      row.nx=Math.round(row.nx*5/3);
      row.nz=Math.ceil(row.count/row.nx);
      row.x+=(oldWidth-(row.nx-1)*row.spacing)/2;
      row.z+=(oldDepth-(row.nz-1)*row.spacing)/2;
    }
  }
  const ingredients=[];
  let start=0;
  for(const {id,name,count,x,y,z,nx,nz,spacing} of layout) {
    let mass=0;
    for(let i=0;i<count;i++) {
      const offset=(start+i)*BODY_WORDS;
      const layers=workedRecipe?.layers??1,layer=i%layers,local=Math.floor(i/layers);
      const layerY=layer*(workedRecipe?.layerPitch??0);
      const jitter=[random()-.5,random()-.5,random()-.5];
      // Buried charges start in the clearance around the clods. The top
      // charge retains the loose bands that can be worked into the bed.
      const center=layer<layers-1?buriedIngredient(id,local,layerY,jitter):[
        x+(local%nx+jitter[0]*.24)*spacing,
        y+layerY+(Math.floor(local/(nx*nz))+jitter[1]*.24)*spacing,
        z+(Math.floor(local/nx)%nz+jitter[2]*.24)*spacing,
      ];
      if(id==='crumb') {
        const r=.00031+random()*.00007;
        const m=1250*4/3*Math.PI*r**3;
        const inv=massScale/m, inertia=inv/(.4*r*r);
        floats.set([...center,inv,0,0,0,1,0,0,0,r,0,0,0,r,0,0,2,random(),inertia,inertia,inertia,m],offset);
      } else {
        const scale=id==='sand'?.44:.91;
        const volumeScale=scale**3, inertiaScale=scale**5;
        floats.set(center,offset);
        floats[offset+3]/=volumeScale;
        for(const k of [11,15,16,17])floats[offset+k]*=scale;
        for(const k of [20,21,22])floats[offset+k]/=inertiaScale;
        floats[offset+23]*=volumeScale;
      }
      mass+=floats[offset+23];
    }
    ingredients.push({id,name,start,count,mass});
    start+=count;
  }
  ingredients.push({id:'bed',name:'Damp matrix',start,count:grainCount-start,mass:matrixMass});
  return ingredients;
}

function buriedIngredient(id,i,y,jitter){
  let center;
  if(id==='gravel'){
    const lane=Math.floor(i/12);
    center=[(lane<2?-1:1)*(.013+.00165*(lane%2)),y+.0011,(i%12-5.5)*.00174];
  }else{
    const sand=id==='sand',across=sand?32:24,spacing=sand?.00068:.00090;
    const row=Math.floor(i/across);
    center=[(i%across-(across-1)/2)*spacing,y+.00048+.00108*Math.floor(row/4),
      (sand?1:-1)*(.00765+spacing*(row%4))];
  }
  return center.map((position,k)=>position+jitter[k]*.00010);
}

// Grain contact visits adjacent buckets. One cell must cover the sum
// of the two largest possible body-to-lobe reaches, in any orientation.
export function mixingContactCell(floats, grainCount) {
  let reach=0;
  for(let i=0;i<grainCount;i++) {
    const o=i*BODY_WORDS;
    reach=Math.max(reach,Math.abs(floats[o+16])+floats[o+11],Math.abs(floats[o+17])+floats[o+15]);
  }
  return reach*2;
}

// Hector 03 is a separate diagnostic body. Keep the original cable order so
// both bodies can consume the same locomotion program.
import {drives,shape,thorax} from './body.mjs';
import {polygon} from './links.mjs';

// Elevate the top rib against the neck. Pulling the lower rim toward the
// front of the pelvis keeps the whole rib rack from simply riding up.
export const chestDrives=[...drives,
  {name:'neckLift',path:['N','F2'],k:65,c:.19,shortening:.30,limit:4},
  {name:'ribBrace',path:['V','F0'],k:35,c:.14,shortening:.20,limit:4},
];
export const drivesFor=s=>s.chest?chestDrives:drives;

// Contents replace a fraction of the trunk mass. The two recoil coefficients
// are pressures per fractional change in the corresponding area.
const defaults={contents:.06,lung:8,wall:8};
export function chestSettings(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||
      Object.keys(input).some(k=>!Object.hasOwn(defaults,k)))throw Error('Invalid chest settings');
  const settings={...defaults,...input};
  if(Object.values(settings).some(x=>!Number.isFinite(x)||x<0)||settings.contents>=shape.mass.spine)
    throw Error('Invalid chest settings');
  return settings;
}

// Close the bony cage across the diaphragm anchors. Its recoil has no
// direct bow lever arm. The lung bears on the complete moving boundary.
const cage=thorax.filter(key=>key!=='M');
export const recoilModel={cage,lungRest:.95,wallRest:1.05};
export function recoil(chest,nodes,lung,reference,force){
  const wall=polygon(nodes,cage);
  const lungRecoil=chest.lung*Math.max(0,lung.area/reference.lung-recoilModel.lungRest);
  const wallRecoil=chest.wall*Math.max(0,recoilModel.wallRest-wall.area/reference.wall);
  if(force){
    if(lungRecoil)force(lung.gradient,-lungRecoil,chest.lung/reference.lung);
    if(wallRecoil)force(wall.gradient,wallRecoil,chest.wall/reference.wall);
  }
  return {lungRecoil,wallRecoil,cageArea:wall.area};
}

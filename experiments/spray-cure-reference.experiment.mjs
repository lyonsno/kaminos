import {surfaceTeacherExperiment} from './surface-teacher-experiment.mjs';
import {form} from './coating-peel/form-spray.mjs';
import {stripLights} from './coating-peel/spray-display.mjs';
import {scoreSegment} from './coating-peel/spray-cure.mjs';
import {referenceSource} from './coating-peel/spray-reference.mjs';

const id='spray-cure-reference',title='Sprayed enamel · four-bounce reference';
export default {id,title,async create({host,inputs={},record,updateInputs}){
  const seed=inputs.seed??34,field=await form(seed);
  const surfaces=[field.short,field.long].map(film=>({film,cut:new Float64Array(film.length)}));
  for(const stroke of inputs.strokes??[])stroke.points.forEach((p,i)=>
    scoreSegment(surfaces[1],stroke.points[Math.max(0,i-1)],p,stroke.depth));
  const initialView={position:[.14,2.05,1.15],target:[-.025,.07,0],fov:34};
  const elevation=inputs.light?.[1]??58,azimuth=inputs.light?.[0]??-80;
  const reference=surfaceTeacherExperiment({id,title,label:'Sprayed steel coupon',sourceURL:'experiment:spray-cure-reference',
    initialView,createSource:({long=true}={})=>referenceSource(surfaces[Number(long)],{long}),
    sourceControls:[],sourceToggles:[['Long leveling (scored copy)','long']],
    sweepLight(angle){return stripLights(angle,elevation);},
    boundary:'Geometric faces carry enamel, primer and steel identity. Both histories use the same far-field strip.'});
  return reference.create({host,record,inputs:{...inputs,keyAngle:inputs.keyAngle??azimuth,scale:inputs.scale??.45,bounces:4,environment:.15},
    updateInputs:next=>updateInputs({...inputs,...next})});
}};

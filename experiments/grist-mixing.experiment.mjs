import {createGristRegions} from './grist-regions.experiment.mjs';
import {earthBench,checkSavedEarth,checkContinuation} from './grist-bench.mjs';
import {openFrozenEarth} from './grist-worked-inspection.mjs';

export default {
  id:'grist-mixing',
  title:'Grist — mix an earth specimen',
  async create(context){
    const {inputs={},bench=earthBench()}=context;
    const returning=inputs.returnToEarth===true;
    if(Object.hasOwn(inputs,'returnToEarth')&&!returning)throw Error('returnToEarth must be true');
    if(returning&&Object.keys(inputs).length!==1)throw Error('Keep returnToEarth separate from a setup');
    // The chooser supplies no recipe. Named setups always start from their own inputs.
    const saved=returning||context.fromChooser?await bench.read():undefined;
    if(returning&&!saved)throw Error('No saved Earth specimen in this browser');
    const options={compaction:true,mixing:true,worked:inputs.worked===true};
    if(!saved)return createGristRegions({...context,bench},options);
    checkSavedEarth(saved);
    context.updateInputs?.({returnToEarth:true});
    try{
      checkContinuation(saved);
      return await createGristRegions({...context,bench,inputs:saved.inputs,checkpoint:saved},{...options,worked:true});
    }catch(error){
      if(!saved.inspection)throw error;
      return openFrozenEarth(context,saved,error.message);
    }
  },
};

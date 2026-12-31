import {createGristRegions} from './grist-regions.experiment.mjs';
import {earthBench,checkSavedEarth,checkContinuation} from './grist-bench.mjs';
import {openFrozenEarth} from './grist-worked-inspection.mjs';

export default {
  id:'grist-mixing',
  title:'Grist — mix an earth specimen',
  async create(context){
    const {inputs={},bench=earthBench()}=context;
    if(!inputs||typeof inputs!=='object'||Array.isArray(inputs))throw Error('Earth inputs must be an object');
    for(const key of ['returnToEarth','earthBench']){
      if(!Object.hasOwn(inputs,key))continue;
      if(inputs[key]!==true)throw Error(key+' must be true');
      if(Object.keys(inputs).length!==1)throw Error('Keep '+key+' separate from a setup');
    }
    const options={compaction:true,mixing:true,worked:inputs.worked===true};
    // Only the chooser and the bench link may supply an example. A named setup
    // always starts fresh, and a saved-work address must resolve that work.
    if(!context.fromChooser&&!inputs.earthBench&&!inputs.returnToEarth)
      return createGristRegions({...context,bench},options);
    const saved=await bench.read();
    if(saved===undefined){
      if(inputs.returnToEarth)throw Error('No saved Earth specimen in this browser. Choose Grist in Experiments for the pressed clay example.');
      const example={worked:true,clay:true,clodPair:true,lifted:true,paused:true,clayCohesion:1.6};
      context.updateInputs?.(example);
      return createGristRegions({...context,bench,inputs:example},{...options,worked:true});
    }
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

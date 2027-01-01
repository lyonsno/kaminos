// Port of the entry wiring of cc/knotty-paint-four-1231: the paint bench and the material studies are
// installed beside the experiment entry, hear experiments being mounted and closed, keep the paint panel in
// history.state, drop the `paint` parameter from the address, and decide the first open.
import {installPaintBench} from '../paint-bench.mjs';
import {installMaterialStudies} from '../material-studies.mjs';

export const needs=['controls','window'];
export const hooks=['address','mounted','beforeClose','firstOpen'];
export function install(page,entry){
  const {root,document,location,history,open}=entry;
  const paint=installPaintBench({root,document,controls:page.controls,open});
  const studies=installMaterialStudies({document,root,open,
    expanded:new URLSearchParams(location.search).get('materials')==='open'});
  page.window.kaminosPaint=paint;
  return {
    beforeClose(study){paint.beforeClose(study);studies.beforeClose(study);},
    mounted(study,context){paint.mounted(study,context);studies.mounted(study);},
    address({id},{url,state}){paint.changed(id);url.searchParams.delete('paint');state.paintPanel=paint.panel();},
    async firstOpen({id,open}){
      const target=new URLSearchParams(location.search).get('paint');
      if(id&&history.state?.paintPanel&&page.window.performance.getEntriesByType('navigation')[0]?.type==='reload')
        await paint.navigate(history.state.paintPanel);
      else if(id)await open();
      else if(target)await paint.navigate(target);
    },
  };
}

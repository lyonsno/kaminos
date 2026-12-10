import {registerViewportComparison} from '../../src/viewport-comparison.mjs';

export function mountComparisonMeshes({renderer,root,screen},appearance){
  let stop=null;
  function drawPane(index,draw) {
    const material=root.material, visible=screen.visible;
    try{
      screen.visible=visible && index===1;
      if(index!==1)root.material=index===0?appearance.original.material:appearance.curved.material;
      draw();
    }finally{root.material=material;screen.visible=visible;}
  }
  return {sync(){
    if(appearance.comparing && !stop)stop=registerViewportComparison(renderer,3,drawPane);
    if(!appearance.comparing && stop){stop();stop=null;}
  },dispose(){stop?.();}};
}

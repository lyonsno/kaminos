// kaminos-test: node
import assert from 'node:assert/strict';
import {installPageSceneDraw} from './helpers/page-scene-draw.mjs';
import {applySceneEmissiveCamera} from '../src/scene-emissive-camera.mjs';
import {withViewportVisibility} from '../src/scene-visibility.mjs';
for(const matching of [true,false])for(const mountTransform of [true,false])for(const hasCameraSetter of [true,false]) {
  const raw={},matched={},draws=[];
  const pipeline={outputNode:matched,outputColorTransform:mountTransform,
    render(){draws.push({node:this.outputNode,transform:this.outputColorTransform});}};
  const host={setSceneCamera(){},render(){throw Error('GPU frame failed');},
    dispose(){pipeline.outputColorTransform=mountTransform;}};
  if(!hasCameraSetter)delete host.setSceneCamera;
  const fields={'volume-tone-mapping':{value:'agx'},'rendering-match-flame-camera':{checked:matching},'rendering-camera-status':{textContent:''}};
  installPageSceneDraw({
    sceneAssetPreparationActive:false,
    sceneBeautyLods:{setPreparation(){},withFrame:(_camera,_options,draw)=>draw()},camera:{},renderer:{domElement:{height:640}},polyEdit:null,sceneComponents:null,outputCaptureExtent:null,recordingFrameSink:null,fireLightFieldPass:null,sceneExposureControls:null,authoredWaterControls:null,sharedWorkbench:null,sceneGISettings:{mode:'gtao',view:'scene'},
    document:{getElementById:id=>fields[id]},window:{__kaminosVolumePrototype:{emissiveCameraState:()=>({})}},
    sceneEmissiveCamera:{update:()=>({effective:matching,toneMapping:'agx',whiteBalanceKelvin:6500,exposureEV:0})},
    applySceneEmissiveCamera,renderPipeline:pipeline,outlinedSceneOutput:raw,outlinedCameraOutput:matched,
    waterFeature:{host,render:options=>host.render(options),fail(error){host.dispose();this.host=null;this.failure=error.message;}},ordinarySceneTransportFrame:null,localLiquidFailure:null,console:{error(){}},
    syncWaterProxy(){},syncFireProxy(){},renderWithViewportShading:draw=>draw(),refreshLocalLiquidPerformance(){},setInfo(){},
    withViewportVisibility,viewportVisibilityObjects:()=>[],isSceneItemVisible:()=>true,
  })();
  assert.equal(draws.length,1);
  assert.equal(draws[0].node,matching?matched:raw,'the first failure fallback must restore the selected camera graph');
  assert.equal(draws[0].transform,!matching,'the first fallback applies exactly the selected display transform');
}
console.log('authored water first-fallback camera restoration passed');

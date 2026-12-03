// Repeat the same native camera crop after the scene, depth-tested editor tools,
// selection mask and display transform have all rendered. No CPU pixel transfer.
const comparisons = new WeakMap();
export function comparisonCrops(width, count) {
  return Array.from({length:count}, (_, i) => {
    const left = Math.round(i * width / count);
    const size = Math.round((i+1) * width / count) - left;
    return {left, width:size, source:Math.round((width-size)/2)};
  });
}
export function nativePixelX(crops, x) {
  const c = crops.find(c => x < c.left + c.width) ?? crops.at(-1);
  return x + c.source - c.left;
}

// Keep native pointer capture, click counts and trusted input. Only the canvas
// part of an event is translated. A drag keeps the translation at its origin.
function installPaneCoordinates(canvas, count) {
  const win = canvas.ownerDocument.defaultView;
  const drags = new Map();
  const types = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel',
    'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel'];
  let mouseDrag = null;
  function map(event) {
    const id = event.pointerId;
    const active = id === undefined ? mouseDrag : drags.get(id);
    if (!event.composedPath().includes(canvas) && active == null) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !canvas.width) return;
    const scale = canvas.width / rect.width;
    const x = (event.clientX - rect.left) * scale;
    const dx = active ?? (nativePixelX(comparisonCrops(canvas.width, count), x) - x) / scale;
    if (event.type === 'pointerdown') drags.set(id, dx);
    if (event.type === 'mousedown') mouseDrag = dx;
    if (event.type === 'mouseup') mouseDrag = null;
    if (event.type === 'pointerup' || event.type === 'pointercancel') drags.delete(id);
    if (!dx) return;
    for (const key of ['clientX', 'x', 'pageX', 'offsetX']) {
      const value = event[key];
      if (Number.isFinite(value)) Object.defineProperty(event, key, {value:value + dx, configurable:true});
    }
  }
  function reset() { drags.clear(); mouseDrag = null; }
  for (const type of types) win.addEventListener(type, map, true);
  win.addEventListener('blur', reset);
  return () => {
    for (const type of types) win.removeEventListener(type, map, true);
    win.removeEventListener('blur', reset);
    reset();
  };
}

export function registerViewportComparison(renderer, count, drawPane) {
  if(!Number.isInteger(count)||count<2||typeof drawPane!=='function')throw Error('A viewport comparison requires at least two drawable panes');
  if(comparisons.has(renderer))throw Error('A viewport comparison already owns this renderer');
  const device=renderer.backend.device, canvas=renderer.domElement;
  const context=canvas.getContext('webgpu');
  if(!context)throw Error('A WebGPU canvas is required for the viewport comparison');
  let packed, pipeline, bind, format;
  const stopInput=installPaneCoordinates(canvas,count);
  function resize(target) {
    if(format!==target.format){
      format=target.format;
      const module=device.createShaderModule({label:'Comparison display pixels',code:`
        @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
          let p = array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3));
          return vec4f(p[i],0,1);
        }
        @group(0) @binding(0) var packed:texture_2d<f32>;
        @fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
          return textureLoad(packed,vec2i(p.xy),0);
        }`});
      pipeline=device.createRenderPipeline({label:'Present native comparison crops',layout:'auto',
        vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format}]},primitive:{topology:'triangle-list'}});
    }
    if(packed?.width===target.width && packed.height===target.height && packed.format===format)return;
    packed?.destroy();
    packed=device.createTexture({label:'Native viewport comparison',size:[target.width,target.height],format,
      usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
    bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:packed.createView()}]});
  }
  function render(draw) {
    const target=context.getCurrentTexture();
    resize(target);
    for(const [i,c] of comparisonCrops(target.width,count).entries()){
      if(!c.width)continue;
      drawPane(i,draw);
      const encoder=device.createCommandEncoder();
      encoder.copyTextureToTexture({texture:target,origin:[c.source,0]},{texture:packed,origin:[c.left,0]},[c.width,target.height]);
      device.queue.submit([encoder.finish()]);
    }
    const encoder=device.createCommandEncoder();
    const pass=encoder.beginRenderPass({colorAttachments:[{view:target.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}]});
    pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.draw(3);pass.end();
    device.queue.submit([encoder.finish()]);
  }
  comparisons.set(renderer,render);
  return ()=>{if(comparisons.get(renderer)===render)comparisons.delete(renderer);stopInput();packed?.destroy();};
}
export function renderComparedViewport(renderer, draw, scenePasses) {
  const render=comparisons.get(renderer);
  if (!render) return draw();
  // Three normally caches scene colors for the entire animation tick. Each
  // variant needs a fresh scene color at the *same* camera pose and clock.
  const passes = [...new Set(scenePasses)];
  const prior = passes.map(pass => pass.updateBeforeType);
  try {
    for (const pass of passes) pass.updateBeforeType = 'render';
    let receipt;
    render(() => { receipt = draw(); });
    return receipt;
  } finally {
    passes.forEach((pass, i) => { pass.updateBeforeType = prior[i]; });
  }
}

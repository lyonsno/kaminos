import {loadLightComparison,modes,radianceImage,sampleLight} from './paint-lip/light-comparison.mjs';

const labels = {teacher:'Teacher', whole:'Trained fit', factored:'Direct + residual'};
const degrees = value => (value > 0 ? '+' : '') + Number(value.toFixed(3)) + '°';

function checkedSettings(value, data) {
  if (!modes.includes(value.mode)) throw Error('Choose a comparison source');
  if (!Number.isFinite(value.angle) || value.angle < data.angles[0] || value.angle > data.angles.at(-1)) throw Error('Angle must be between −60° and +60°');
  if (!data.footprints.some(f => f.lod === value.lod)) throw Error('Choose a captured footprint');
  if (!Number.isFinite(value.zoom) || value.zoom < 1 || !Array.isArray(value.pan) || value.pan.length !== 2 || !value.pan.every(Number.isFinite)) throw Error('Invalid crop magnification or pan');
  const travel = (value.zoom - 1)/2;
  return {...value, pan:value.pan.map(p => Math.max(-travel,Math.min(travel,p)))};
}

export default {
  id:'paint-lip-light-comparison',
  title:'Peeling paint · light comparison',
  async create({host,inputs,record,updateInputs}) {
    const manifestPath = inputs.manifest === undefined ? '/assets/paint-lip-light-comparison/manifest.json' : inputs.manifest;
    const data = await loadLightComparison(manifestPath, host.controls.document.baseURI);
    const m = data.manifest;
    let settings = checkedSettings({mode:inputs.mode ?? 'whole', angle:inputs.angle ?? -11.25, lod:inputs.lod ?? 0,
      zoom:inputs.zoom ?? 1, pan:inputs.pan ?? [0,0]}, m);
    let patch = sampleLight(data.footprints.get(settings.lod),settings.mode,settings.angle);
    let paint, sync, stage;
    const session = await host.scene.open();
    function read() {
      return {manifest:data.manifestURL,captureRevision:m.captureRevision,captureRoute:m.route,
        captureSHA256:m.captureSHA256,witnessSHA256:m.witnessSHA256,view:[...m.view],
        pose:{...m.pose},extent:[...m.extent],width:m.width,height:m.height,pathSamples:m.pathSamples,
        ...settings,pan:[...settings.pan],angleClass:patch.source,measuredBracket:[...patch.bracket],
        response:settings.mode === 'whole' ? 'five-knot whole-radiance fit' :
          settings.mode === 'factored' ? 'measured direct plus five-knot residual' : 'four-bounce teacher',
        interpolatesMeasurements:settings.mode !== 'whole' && patch.source === 'interpolated'};
    }
    function configure({angle=settings.angle,mode=settings.mode,lod=settings.lod,zoom=settings.zoom,pan=settings.pan,preview=false}={}) {
      const next=checkedSettings({angle,mode,lod,zoom,pan},m);
      const resample = next.angle !== settings.angle || next.mode !== settings.mode || next.lod !== settings.lod;
      settings=next;
      if(resample) {
        patch=sampleLight(data.footprints.get(lod),mode,angle);
        paint?.();
      }
      sync?.();
      if (!preview) {
        updateInputs({manifest:manifestPath,...settings});
        record({kind:'paint-lip-light-comparison.configure',phase:'applied',effective:read()});
      }
      return read();
    }
    return {read,operations:{configure},
      mount({root,document,invoke}) {
        const viewport = document.getElementById('viewport');
        if (!viewport) throw Error('A Workbench viewport is required');
        const sheet=document.createElement('link');
        sheet.rel='stylesheet'; sheet.href=new URL('./paint-lip/light-comparison.css',import.meta.url).href;
        root.append(sheet);
        const panel=document.createElement('div');
        panel.className='lip-comparison-controls';
        panel.innerHTML=`
          <fieldset><legend>Image source</legend><div class="lip-sources">
            <button type="button" data-mode="teacher">Teacher</button><button type="button" data-mode="whole">Trained fit</button>
            <button type="button" data-mode="factored">Direct + residual</button>
          </div></fieldset>
          <label class="lip-angle-label" for="lip-comparison-angle">Light angle <output></output></label>
          <input id="lip-comparison-angle" type="range" min="-60" max="60" step="0.05">
          <div class="lip-limits" aria-hidden="true"><span>−60°</span><span>0°</span><span>+60°</span></div>
          <div class="lip-step"><button type="button" data-step="-1" aria-label="Previous captured light">←</button>
            <span>Captured lights</span><button type="button" data-step="1" aria-label="Next captured light">→</button></div>
          <label>Sample footprint<select class="lip-footprint"><option value="0">Fine · LOD 0</option><option value="3">Wide · LOD 3</option></select></label>
          <label>Crop magnification<select class="lip-zoom"><option value="1">Fit</option><option value="2">2× · drag to pan</option><option value="4">4× · drag to pan</option></select></label>
          <details><summary>Capture and fit</summary><p>One overhead view and peel pose. The unit white key moves in the XY plane. Ambient radiance is zero.</p>
            <p>The hardware teacher used 64 path samples. Five angular coefficients per site fit 17 lights, with independent teacher samples at 16 held-out angles.</p>
            <a target="_blank" rel="noopener">Capture manifest ↗</a></details>
          <p role="alert"></p>`;
        root.append(panel);
        panel.querySelector('a').href=data.manifestURL;
        stage=document.createElement('section');
        stage.className='lip-comparison-stage';
        stage.setAttribute('aria-label','Matched oxide comparison');
        stage.innerHTML=`<header><div>EXPOSED OXIDE</div><h2></h2><p></p></header>
          <div class="lip-image-frame"><canvas aria-label="Yellow oxide mark under the moving light"></canvas></div>
          <footer><span>OVERHEAD · 48 × 52 SITES</span><span class="lip-footer-angle"></span></footer>`;
        viewport.append(stage);
        const canvas=stage.querySelector('canvas');
        canvas.width=m.width; canvas.height=m.height;
        const ctx=canvas.getContext('2d',{alpha:false}), image=ctx.createImageData(m.width,m.height);
        const angleField=panel.querySelector('input'), footprint=panel.querySelector('.lip-footprint'), zoom=panel.querySelector('.lip-zoom');
        const title=stage.querySelector('h2'), detail=stage.querySelector('header p'), frame=stage.querySelector('.lip-image-frame');
        const alert=panel.querySelector('[role=alert]');
        const change=patch=>invoke('configure',patch).catch(error=>{alert.textContent=error.message;});
        for (const button of panel.querySelectorAll('[data-mode]')) button.onclick=()=>change({mode:button.dataset.mode});
        angleField.oninput=()=>change({angle:angleField.valueAsNumber,preview:true});
        angleField.onchange=()=>change({angle:angleField.valueAsNumber});
        for (const button of panel.querySelectorAll('[data-step]')) button.onclick=()=>{
          const next=Number(button.dataset.step)>0 ? m.angles.find(a=>a>settings.angle) : m.angles.findLast(a=>a<settings.angle);
          if (next !== undefined) change({angle:next});
        };
        footprint.onchange=()=>change({lod:Number(footprint.value)});
        zoom.onchange=()=>change({zoom:Number(zoom.value)});
        let drag;
        frame.onpointerdown=event=>{
          if (settings.zoom===1 || event.button!==0) return;
          frame.setPointerCapture(event.pointerId); drag={id:event.pointerId,x:event.clientX,y:event.clientY,pan:settings.pan};
          event.preventDefault();
        };
        frame.onpointermove=event=>{
          if (!drag || event.pointerId!==drag.id) return;
          change({pan:[drag.pan[0]+(event.clientX-drag.x)/canvas.offsetWidth,
            drag.pan[1]+(event.clientY-drag.y)/canvas.offsetHeight],preview:true});
        };
        frame.onlostpointercapture=()=>{if (drag) { drag=null; change({}); }};
        paint=()=>{radianceImage(patch.rgb,image.data);ctx.putImageData(image,0,0);};
        sync=()=>{
          const {mode,lod,angle}=settings;
          const isBetween=patch.source==='interpolated';
          const bracket=patch.bracket.map(degrees).join(' and ');
          const exact=patch.source==='held-out'?'held-out light':'training light';
          title.textContent=labels[mode];
          detail.textContent=mode==='whole' ? 'Whole radiance inferred from five angular coefficients · ' +
            (isBetween?'between captured lights':exact) :
            mode==='teacher' ? (isBetween?'Teacher RGB interpolated between '+bracket:'Four-bounce measurement · '+exact) :
            (isBetween?'Direct RGB interpolated between '+bracket:'Measured direct · '+exact)+' + fitted residual';
          panel.querySelector('output').value=degrees(angle);
          stage.querySelector('.lip-footer-angle').textContent=degrees(angle)+' KEY  ·  LOD '+lod;
          for (const button of panel.querySelectorAll('[data-mode]')) button.setAttribute('aria-pressed',String(mode===button.dataset.mode));
          angleField.value=String(angle); footprint.value=String(lod);
          for (const button of panel.querySelectorAll('[data-step]')) button.disabled=Number(button.dataset.step)<0?angle===m.angles[0]:angle===m.angles.at(-1);
          if (![...zoom.options].some(o=>Number(o.value)===settings.zoom)) zoom.add(new Option(settings.zoom+'×',String(settings.zoom)));
          zoom.value=String(settings.zoom);
          frame.dataset.magnified=String(settings.zoom!==1);
          canvas.style.transform='translate('+settings.pan[0]*100+'%, '+settings.pan[1]*100+'%) scale('+settings.zoom+')';
        };
        paint(); sync();
      },
      async dispose(){stage?.remove();await session.dispose();}
    };
  }
};

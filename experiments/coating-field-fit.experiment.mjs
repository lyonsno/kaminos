import {loadStudy,compareCrop} from './coating-field/fit.mjs';

const formatAngle=a=>(a>0?'+':'')+Number(a.toFixed(2))+'°';
const defaults={cycle:1,angle:-45,shiftX:.5,shiftZ:.25,display:'pair'};

function putLinear(canvas,rgb){
  const ctx=canvas.getContext('2d',{alpha:false}),im=ctx.createImageData(canvas.width,canvas.height);
  for(let i=0;i<rgb.length;i++){
    const u=rgb[i],srgb=u<=.0031308?12.92*u:1.055*Math.pow(u,1/2.4)-.055;
    im.data[Math.floor(i/3)*4+i%3]=Math.round(255*Math.max(0,Math.min(1,srgb)));
    if(i%3===0)im.data[Math.floor(i/3)*4+3]=255;
  }
  ctx.putImageData(im,0,0);
}

export default {
  id:'coating-field-fit',title:'Patterned coating · learned light response',
  async create({host,inputs,record,updateInputs}){
    const manifest=inputs.manifest??'/assets/coating-field-fit/manifest.json';
    const study=await loadStudy(manifest);
    let settings=Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,inputs[k]??v]));
    const checkDisplay=value=>{if(!['pair','teacher','fit'].includes(value))throw Error('Choose paired, teacher or fitted presentation');};
    checkDisplay(settings.display);
    let pixels=compareCrop(study,settings),draw,stage;
    const session=await host.scene.open();
    function read(){return {manifest:new URL(manifest,host.controls.document.baseURI).href,sourceRevision:study.manifest.sourceRevision,
      route:study.manifest.route,view:study.manifest.view,period:study.manifest.period,trainingCycles:study.manifest.trainCycles,
      trainingAngles:study.manifest.trainAngles,measuredAngles:study.manifest.heldAngles,...settings,size:pixels.size,
      referenceBracket:pixels.bracket,teacherInterpolated:pixels.bracket[0]!==pixels.bracket[1],
      cropWorldOrigin:[-2+2*pixels.offsetX/study.manifest.resolution,-2+2*pixels.offsetZ/study.manifest.resolution]};}
    function configure({preview=false,...patch}={}){
      for(const key of Object.keys(patch))if(!(key in defaults))throw Error('Unknown comparison control '+key);
      const next={...settings,...patch};checkDisplay(next.display);
      const sampled=compareCrop(study,next);settings=next;pixels=sampled;draw?.();
      if(!preview){updateInputs({manifest,...settings});record({kind:'coating-field-fit.configure',phase:'applied',effective:read()});}
      return read();
    }
    return {read,operations:{configure},mount({root,document,invoke}){
      const panel=document.createElement('section');panel.className='coating-fit-controls';
      const link=document.createElement('link');link.rel='stylesheet';link.href=new URL('./coating-field/fit.css',import.meta.url).href;
      root.append(link,panel);
      panel.innerHTML=`<label>Show<select name="display"><option value="pair">Teacher and fit</option><option value="teacher">Teacher</option><option value="fit">Trained fit</option></select></label>
        <label>Loading state<select name="cycle"><option value="0">0 · initial, fitted</option><option value="0.5">0.5 · intermediate, held out</option><option value="1">1 · peak, fitted</option></select></label>
        <label>Key angle <output name="angle"></output><input name="angle" type="range" min="-45" max="45" step=".25"></label>
        <div class="field-lights"></div>
        <label>Move crop along X <output name="shiftX"></output><input name="shiftX" type="range" min="-.5" max=".5" step="any"></label>
        <label>Move crop along Z <output name="shiftZ"></output><input name="shiftZ" type="range" min="-.5" max=".5" step="any"></label>
        <details><summary>Capture and training</summary><p>The left view samples physical neighbors of the center tile. The fit repeats the center tile’s learned overhead radiance at the same world sites. Both show 1½ periods along each axis.</p>
        <p>Three angular coefficients per site fit five training lights at cycles 0 and 1. Cycle 0.5 interpolates those coefficients along the prescribed loading path. Four intermediate lights have separate four-bounce measurements.</p>
        <a target="_blank" rel="noopener">Capture manifest ↗</a></details><p role="alert"></p>`;
      panel.querySelector('a').href=read().manifest;
      const viewport=document.getElementById('viewport');
      stage=document.createElement('section');stage.className='coating-fit-stage';
      stage.innerHTML=`<header><h2>Patterned paint under load</h2><p></p></header>
        <div class="coating-fit-images"><figure data-image="teacher"><figcaption>Four-bounce teacher</figcaption><canvas aria-label="Physical neighboring coating tiles"></canvas></figure>
        <figure data-image="fit"><figcaption>Trained whole-radiance fit</figcaption><canvas aria-label="Periodic angular and load response"></canvas></figure></div>
        <footer>Overhead · edge ticks mark the 2-unit tile joins</footer>`;
      viewport.append(stage);
      for(const canvas of stage.querySelectorAll('canvas')){
        const image=document.createElement('div');image.className='coating-fit-image';canvas.replaceWith(image);image.append(canvas);
        for(const axis of ['x','z'])for(const boundary of [.5,1.5]){
          const tick=document.createElement('i');tick.dataset.axis=axis;tick.dataset.boundary=String(boundary);tick.setAttribute('aria-hidden','true');image.append(tick);
        }
      }
      const error=panel.querySelector('[role=alert]'),change=value=>invoke('configure',value).catch(e=>{error.textContent=e.message;});
      for(const angle of study.manifest.heldAngles){
        const b=document.createElement('button');b.type='button';b.textContent=formatAngle(angle);b.title='Measured held-out light';
        b.onclick=()=>change({angle});panel.querySelector('.field-lights').append(b);
      }
      for(const inp of panel.querySelectorAll('input')){
        const patch=()=>({[inp.name]:inp.valueAsNumber});
        inp.oninput=()=>change({...patch(),preview:true});inp.onchange=()=>change(patch());
      }
      for(const sel of panel.querySelectorAll('select'))sel.onchange=()=>change({[sel.name]:sel.name==='cycle'?Number(sel.value):sel.value});
      draw=()=>{
        const {display,angle,cycle,shiftX,shiftZ}=settings;
        for(const field of panel.querySelectorAll('input,select'))field.value=String(settings[field.name]);
        for(const [field,value] of Object.entries({angle:formatAngle(angle),shiftX:shiftX.toFixed(2),shiftZ:shiftZ.toFixed(2)}))panel.querySelector('output[name='+field+']').value=value;
        for(const fig of stage.querySelectorAll('figure')){
          const mode=fig.dataset.image;fig.hidden=display!=='pair'&&display!==mode;
          const canvas=fig.querySelector('canvas');if(canvas.width!==pixels.size||canvas.height!==pixels.size){canvas.width=pixels.size;canvas.height=pixels.size;}
          if(!fig.hidden)putLinear(canvas,pixels[mode]);
          for(const tick of fig.querySelectorAll('[data-axis]')){
            const x=tick.dataset.axis==='x',offset=x?pixels.offsetX:pixels.offsetZ;
            const ratio=(Number(tick.dataset.boundary)*study.manifest.resolution-offset)/pixels.size;
            tick.hidden=ratio<0||ratio>1;tick.style[x?'left':'top']=(ratio*100)+'%';
          }
        }
        const [a,b]=pixels.bracket;
        stage.querySelector('header p').textContent=formatAngle(angle)+' key · '+(a===b?'measured held-out light':'teacher RGB interpolated between '+formatAngle(a)+' and '+formatAngle(b))+
          ' · '+(cycle===.5?'held-out loading state':'fitted loading state');
      };
      draw();
    },async dispose(){stage?.remove();await session.dispose();}};
  }
};

import {predictVisibility} from './coating-peel/grain-horizon.mjs';

const initial={specimen:'field',angle:60,index:0};
const percent=n=>Math.round(n*100)+'%';
const fieldView={position:[1.63,1.05,1.12],target:[.87,.04,.17],fov:37};
const originalView={position:[1.48,.94,1.12],target:[.25,.07,.04],fov:34};
export default {
  id:'coating-grain',title:'Oxide grain · shadow on release',
  async create({host,inputs={},record,updateInputs}){
    const url='/assets/coating-grain/study.json';
    const response=await fetch(url,{cache:'no-store'});
    if(!response.ok)throw Error('Oxide-grain study HTTP '+response.status);
    const data=await response.json();
    if(data.schema!=='kaminos.tracked-grain-release.v1'||data.heldPeak!==.95||!/^[a-f0-9]{40}$/.test(data.revision)||
      data.trainPeaks.includes(data.heldPeak)||!['field','original'].every(k=>data.specimens?.[k]?.states?.length===41))
      throw Error('Missing measured withheld history or fitted grain');
    const session=await host.scene.open(),cfg={...initial};let stage,draw;
    function apply(values,save=false){
      const next={...cfg,...values};
      if(!(next.specimen==='field'||next.specimen==='original')||!data.testAngles.includes(next.angle)||
        !Number.isInteger(next.index)||next.index<0||next.index>40)throw Error('Choose a measured state or key');
      Object.assign(cfg,next);draw?.();
      if(save){updateInputs({...cfg});record({kind:'coating-grain.configure',phase:'applied',effective:read()});}
      return read();
    }
    function read(){
      const r=data.specimens[cfg.specimen],s=r.states[cfg.index],i=data.testAngles.indexOf(cfg.angle);
      return {...cfg,revision:data.revision,route:data.route,peak:data.heldPeak,release:s.release,receiver:r.receiver,
        point:r.point,measured:s.visible[i],fitted:predictVisibility(r.model,data.heldPeak,s.release,cfg.angle),caster:s.nearbyCaster[i]};
    }
    apply(Object.fromEntries(Object.entries(inputs).filter(([k])=>k in initial)));
    return {read,operations:{configure:v=>apply(v,true)},mount({root,document,invoke}){
      const style=document.createElement('link');style.rel='stylesheet';style.href=new URL('./coating-field/fit.css',import.meta.url).href;
      const panel=document.createElement('section');panel.className='coating-fit-controls';
      panel.innerHTML='<label>Tracked grain<select name="specimen"><option value="field">Oxide between tiled flakes</option><option value="original">Original oxide grain</option></select></label><label>Key angle <output name="angle"></output><input name="angle" type="range" min="-80" max="80" step="5"></label><label>Released load <output name="index"></output><input name="index" type="range" min="0" max="40" step="1"></label><a class="open">Inspect this physical state ↗</a><a href="/assets/coating-grain/study.json">Training and evaluation data ↗</a>';
      root.append(style,panel);
      stage=document.createElement('section');stage.className='coating-fit-stage';stage.style.cssText+=';justify-content:center;align-items:stretch;padding:clamp(16px,4vw,60px);overflow:auto';
      stage.innerHTML='<header><h2>When does the oxide see the light?</h2><p class="detail"></p></header><div class="bands"></div><p class="state" aria-live="polite"></p><footer>Each strip follows a release from 95% peak load to zero. Light means the key reaches the same oxide grain. Click either strip to inspect a measured state.</footer>';
      document.getElementById('viewport').append(stage);
      const figure=stage.querySelector('.bands'),colors=['#314642','#f2c780'];
      for(const name of ['Teacher','Trained prediction']){
        const el=document.createElement('figure'),label=document.createElement('figcaption'),strip=document.createElement('canvas');
        el.style.margin='18px 0';label.textContent=name;label.style.marginBottom='8px';strip.style.cssText='width:100%;height:42px;cursor:crosshair;display:block';
        strip.width=820;strip.height=42;strip.setAttribute('aria-label',name+' direct visibility across 41 release states');
        strip.onclick=e=>{const bounds=strip.getBoundingClientRect();invoke('configure',{index:Math.max(0,Math.min(40,Math.floor((e.clientX-bounds.left)*41/bounds.width)))});};
        el.append(label,strip);figure.append(el);
      }
      for(const f of panel.querySelectorAll('select,input'))f.oninput=()=>invoke('configure',{[f.name]:f.name==='specimen'?f.value:f.valueAsNumber});
      draw=()=>{
        const s=read(),r=data.specimens[cfg.specimen],i=data.testAngles.indexOf(cfg.angle);
        for(const f of panel.querySelectorAll('select,input'))f.value=String(cfg[f.name]);
        panel.querySelector('output[name=angle]').value=cfg.angle+'°';panel.querySelector('output[name=index]').value=percent(s.release);
        stage.querySelector('.detail').textContent=(cfg.specimen==='field'?'Tiled coating':'Single peeled coating')+' · '+cfg.angle+'° key · held-out peel history';
        for(const [k,c] of Array.from(figure.querySelectorAll('canvas')).entries()){
          const ctx=c.getContext('2d');
          r.states.forEach((v,j)=>{const lit=k?predictVisibility(r.model,data.heldPeak,v.release,cfg.angle):v.visible[i];ctx.fillStyle=colors[+lit];ctx.fillRect(j*20,0,20,42);});
          ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.strokeRect(cfg.index*20+1,1,18,40);
        }
        stage.querySelector('.state').textContent=percent(s.release)+' released · teacher '+(s.measured?'lit':'shadow')+' · prediction '+(s.fitted?'lit':'shadow')+(s.caster?' · caster '+s.caster:'');
        const field=cfg.specimen==='field';
        const params=new URLSearchParams({workspace:'workbench',experiment:field?'coating-field':'coating-peel',
          experiment_inputs:JSON.stringify({source:{cycle:1+s.release,peakLoad:data.heldPeak,...(field?{repeat:true}:{})},
            view:field?fieldView:originalView,keyAngle:cfg.angle,bounces:4,environment:.18,scale:.75})});
        panel.querySelector('.open').href='/?'+params;
      };
      draw();
    },async dispose(){stage?.remove();await session.dispose();}};
  }
};

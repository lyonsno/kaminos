import {loadPilot} from './coating-field/tracked-view.mjs';
import {pilot} from './coating-field/tracked-fit.mjs';

const defaults={cycle:.65,view:24,key:30,comparison:'tracked',crop:'field'};
function drawPixels(canvas,values,n,crop){
  const size=crop==='field'?n:40;
  const x0=crop==='field'?0:Math.min(n-size,Math.round((.995+1.5)*pilot.resolution/2)-size/2);
  const z0=crop==='field'?0:Math.round((-.234+1.5)*pilot.resolution/2)-size/2;
  canvas.width=size;canvas.height=size;
  const context=canvas.getContext('2d',{alpha:false}),image=context.createImageData(size,size);
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const src=((j+z0)*n+i+x0)*3,k=(j*size+i)*4;
    for(let c=0;c<3;c++){
      const v=values[src+c],srgb=v<=.0031308?12.92*v:1.055*v**(1/2.4)-.055;
      image.data[k+c]=255*Math.max(0,Math.min(1,srgb));
    }
    image.data[k+3]=255;
  }
  context.putImageData(image,0,0);
}
export default {
  id:'tracked-coating-field',title:'Peeling enamel · tracked material comparison',
  async create({host,inputs={},record,updateInputs}){
    const url=inputs.manifest??'/assets/tracked-coating-pilot/manifest.json',study=await loadPilot(url);
    let settings=Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,inputs[k]??v])),requested={...settings};
    function check(s){if(!['join','field'].includes(s.crop))throw Error('Choose the whole field or the seam crop');}
    check(settings);
    let pixels=await study.frame(settings),session=await host.scene.open(),stage,draw,status,generation=0;
    const read=()=>({schema:'kaminos.coating-address-viewer.v1',...settings,sourceRevision:study.manifest.fieldRevision,
      captureRevision:study.manifest.captureRevision,route:study.manifest.route,job:study.manifest.job,
      projection:'Oblique orthographic, pixels indexed on the oxide reference plane',physicalExtent:settings.crop==='field'?3:1,
      trainedViews:pilot.trainViews,trainedLoads:pilot.trainLoads,trainedKeys:pilot.trainKeys,heldAppearanceView:true,
      heldAppearanceLoad:!pilot.trainLoads.includes(settings.cycle),heldAppearanceKey:!pilot.trainKeys.includes(settings.key),
      correspondence:'Four baked GPU first-hit rest addresses per pixel at each offered pose and view',
      audit:{...pixels.audit},rmse:pixels.rmse,boundaryRMSE:pixels.boundaryRMSE});
    async function configure(patch){
      for(const key of Object.keys(patch))if(!(key in defaults))throw Error('Unknown pilot control '+key);
      const next={...requested,...patch};check(next);const token=++generation;requested=next;
      if(status)status.textContent='Loading comparison…';
      try{
        const result=await study.frame(next);
        if(token!==generation)return read();
        settings=next;pixels=result;if(status)status.textContent='';draw?.();
        updateInputs({manifest:url,...settings});record({kind:'coating-address.comparison',effective:read()});return read();
      }catch(error){if(token===generation){requested={...settings};if(status)status.textContent=error.message;draw?.();}throw error;}
    }
    return {read,operations:{configure},mount({root,document,invoke}){
      const link=document.createElement('link');link.rel='stylesheet';link.href=new URL('./coating-field/fit.css',import.meta.url).href;
      const panel=document.createElement('section');panel.className='coating-fit-controls';root.append(link,panel);
      const controls=[];
      function select(label,name,choices){
        const row=document.createElement('label'),select=document.createElement('select');row.textContent=label+' ';
        select.name=name;select.setAttribute('aria-label',label);
        for(const [v,title] of choices){const opt=document.createElement('option');opt.value=v;opt.textContent=title;select.append(opt);}
        select.onchange=()=>{const value=typeof defaults[name]==='number'?Number(select.value):select.value;void invoke('configure',{[name]:value}).catch(e=>{status.textContent=e.message;});};
        row.append(select);panel.append(row);controls.push(select);
      }
      select('Model','comparison',[['tracked','Material address'],['screen','Screen coordinates']]);
      select('View','view',pilot.testViews.map(a=>[a,a+'° · held out']));
      select('Load','cycle',pilot.loads.map(c=>[c,c===.65?'0.65 · held out':c===0?'0 · initial':'1 · peak']));
      select('Key light','key',pilot.testKeys.map(a=>[a,a+'°'+(pilot.trainKeys.includes(a)?'':' · held out')]));
      select('Framing','crop',[['field','1½ periods'],['join','Close-up of tile join']]);
      const details=document.createElement('details');details.innerHTML='<summary>Training and support</summary><p>Radiance is fitted at −46°, overhead and +46° under three lights at initial and peak load. Both offered views have independent four-bounce labels. The middle load blends the fitted responses.</p><p>The material fit queries each flake or oxide at its rest address. The screen control uses the same regression at reference-plane positions. Four rays sample each pixel. Correspondence for these angles and loads is baked offline.</p>';
      panel.append(details);status=document.createElement('p');status.setAttribute('role','status');panel.append(status);
      stage=document.createElement('section');stage.className='coating-fit-stage';
      stage.innerHTML='<header><h2>Peeling enamel under oblique light</h2><p></p></header><div class="coating-fit-images"><figure><figcaption>Four-bounce teacher</figcaption><div class="coating-fit-image"><canvas aria-label="Four-bounce reference"></canvas></div></figure><figure><figcaption></figcaption><div class="coating-fit-image"><canvas aria-label="Learned coating"></canvas></div></figure></div><footer></footer>';
      document.getElementById('viewport').append(stage);
      draw=()=>{
        for(const c of controls)c.value=String(settings[c.name]);
        const [left,right]=stage.querySelectorAll('canvas'),n=pilot.resolution*1.5;
        drawPixels(left,pixels.truth,n,settings.crop);drawPixels(right,pixels.rgb,n,settings.crop);
        for(const el of stage.querySelectorAll('.coating-fit-image'))el.style.aspectRatio=String(Math.cos(settings.view*Math.PI/180));
        stage.querySelectorAll('figcaption')[1].textContent=settings.comparison==='tracked'?'Learned material-address response':'Learned screen-coordinate response';
        stage.querySelector('header p').textContent=settings.view+'° view · '+settings.key+'° key · load '+settings.cycle;
        stage.querySelector('footer').textContent='Whole-field RGB RMSE '+pixels.rmse.toFixed(4)+' · '+pixels.audit.mixedPixels+' pixels span multiple owners · '+pixels.audit.unseen+' unsupported subpixel responses';
      };draw();
    },async dispose(){generation++;stage?.remove();await session.dispose();}};
  }
};

export default {
  id:'flame',title:'Flame',
  createWorker({host,inputs}) {
    if(Object.keys(inputs).length)throw Error('Flame inputs cannot replace the existing scene');
    const playback=host.flame,fire=host.fire,scene=host.scene;
    let stopPlayback=null,stopAuthoring=null,fireVisible=true,actionError=null;
    const read=()=>({
      ...playback.read(),
      ...(fire?.read?{emitter:fire.read(),visible:fireVisible}:{}),
    });
    const operations={
      setPaused:playback.setPaused,
      ...(fire?{
        setEnabled:value=>fire.setEnabled(value),
        setVisible:value=>{fireVisible=Boolean(value);fire.setVisible(fireVisible);return {visible:fireVisible};},
        select:target=>target==='domain'&&scene?.select?scene.select('flame-field'):fire.select(),
        addFlame:presetId=>fire.add(presetId),
      }:{}),
    };
    return {read,operations,
      mount({root,document,invoke}){
        const actions=document.createElement('div');actions.className='flame-basin-actions';
        const label=document.createElement('label'),pause=document.createElement('input'),status=document.createElement('div');
        pause.type='checkbox';pause.setAttribute('aria-label','Pause flame');label.append(pause,' Pause flame');
        let enabledInput=null,visibleInput=null,busy=false;
        function sync(){
          const {active,paused}=playback.read(),emitter=fire?.read?.();
          if(!busy)pause.checked=paused===true;pause.disabled=busy||!active;
          if(enabledInput){enabledInput.checked=emitter?.emissionEnabled===true;enabledInput.disabled=busy||!emitter?.authoredPresent;}
          if(visibleInput){visibleInput.checked=fireVisible;visibleInput.disabled=busy;}
          status.textContent=actionError??(active?(fire?.settings?.()?.source?.label||''):'No active flame');
        }
        if(fire){
          for(const [text,target] of [['Emitter','emitter'],['Simulation box','domain']]){
            const button=document.createElement('button');button.type='button';button.className='btn';button.textContent=text;
            button.addEventListener('click',()=>{actionError=null;invoke('select',target).then(()=>sync(),err=>{actionError=err.message||String(err);sync();});});
            actions.append(button);
          }
          root.append(actions);
        }
        root.append(label);
        if(fire){
          const enabledRow=document.createElement('label');enabledInput=document.createElement('input');
          enabledInput.type='checkbox';enabledInput.setAttribute('aria-label','Flame source enabled');enabledRow.append(enabledInput,' Source enabled');
          const visibleRow=document.createElement('label');visibleInput=document.createElement('input');
          visibleInput.type='checkbox';visibleInput.setAttribute('aria-label','Flame layer visible');visibleInput.checked=fireVisible;visibleRow.append(visibleInput,' Fire layer visible');
          enabledInput.onchange=async()=>{
            const next=enabledInput.checked;actionError=null;enabledInput.disabled=true;
            try{await invoke('setEnabled',next);}catch(err){actionError=err.message||String(err);}finally{sync();}
          };
          visibleInput.onchange=()=>{actionError=null;return invoke('setVisible',visibleInput.checked).then(()=>sync(),err=>{actionError=err.message||String(err);sync();});};
          root.append(enabledRow,visibleRow);
        }
        status.setAttribute('role','status');root.append(status);
        pause.onchange=async()=>{
          const value=pause.checked;actionError=null;busy=true;sync();
          try{await invoke('setPaused',value);busy=false;sync();}
          catch(error){actionError=error.message||String(error);busy=false;sync();}
        };
        stopPlayback=playback.subscribe(sync);
        stopAuthoring=scene?.materials?.subscribe?.(sync)??null;
        sync();
      },
      dispose(){
        stopPlayback?.();stopPlayback=null;
        stopAuthoring?.();stopAuthoring=null;
        if(!fireVisible){fireVisible=true;fire?.setVisible?.(true);}
      }};
  },
  async create({host,inputs}) {
    if(Object.keys(inputs).length)throw Error('Flame inputs cannot replace the existing scene; apply a preset explicitly');
    if(!host.flame?.open)throw Error('Flame Workbench host is unavailable');
    const flame=await host.flame.open();
    let paused,status,presets,apply,stop=()=>{};
    const sync=()=>{
      const state=flame.read();
      if(paused){paused.checked=state.paused;paused.disabled=!state.active;}
      if(status)status.textContent=state.active?(state.settings.source?.label||'Scene flame'):'No active flame';
    };
    const operations={
      read:flame.read,
      setControls:patch=>{const result=flame.setControls(patch);sync();return result;},
      setPaused:value=>{const result=flame.setPaused(value);sync();return result;},
      applyBasin:async id=>{await flame.applyBasin(id);sync();return flame.read();},
      saveBasin:input=>flame.saveBasin(input),
      select:target=>flame.select(target),frame:()=>flame.frame(),listBasins:()=>flame.listBasins(),
    };
    return {
      read:flame.read,operations,
      async mount({root,document,invoke}) {
        const commands=document.createElement('div');commands.className='flame-basin-actions';
        const failed=error=>{sync();status.textContent=error.message;};
        for(const [label,operation,value] of [['Emitter','select','emitter'],['Simulation box','select','domain'],['Frame','frame']]) {
          const button=document.createElement('button');button.type='button';button.className='btn';button.textContent=label;
          button.addEventListener('click',()=>invoke(operation,value).catch(failed));commands.append(button);
        }
        const pauseLabel=document.createElement('label');pauseLabel.className='slider-row';
        paused=document.createElement('input');paused.type='checkbox';paused.setAttribute('aria-label','Pause flame');
        pauseLabel.append(paused,' Paused');paused.addEventListener('change',()=>invoke('setPaused',paused.checked).catch(failed));
        const presetLabel=document.createElement('label');presetLabel.textContent='Preset';
        presets=document.createElement('select');presets.setAttribute('aria-label','Flame Workbench preset');
        const empty=document.createElement('option');empty.value='';empty.textContent='Choose a preset';presets.append(empty);
        apply=document.createElement('button');apply.type='button';apply.className='btn';apply.textContent='Apply preset';apply.disabled=true;
        presets.addEventListener('change',()=>{apply.disabled=!presets.value;});
        apply.addEventListener('click',async()=>{apply.disabled=true;try{await invoke('applyBasin',presets.value);}catch(error){failed(error);}finally{apply.disabled=!presets.value;}});
        status=document.createElement('div');status.className='owner-experiment-status';status.setAttribute('role','status');
        presetLabel.append(presets);root.append(commands,pauseLabel,presetLabel,apply,status);
        stop=flame.subscribe(sync);sync();
        try {for(const entry of (await flame.listBasins()).entries){const option=document.createElement('option');option.value=entry.presetId;option.textContent=entry.label;presets.append(option);}}
        catch(error){failed(error);}
      },
      dispose(){stop();},
    };
  },
};

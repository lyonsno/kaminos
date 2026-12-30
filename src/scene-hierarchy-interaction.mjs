// A reply to a previous selection or placement can replace the pressed row.
// Recover only a lost click on the same item in the same outliner.
const choices = new WeakMap();
export const isOutlineChoice = target => choices.has(target);
export function bindOutlineChoice(row, id, select, rename) {
  const activate = event => select({extend: !!event.shiftKey});
  choices.set(row, {id, activate});
  row.addEventListener('click', event => {
    if (event.target.closest?.('button,input')) return;
    if (event.detail === 2 && rename) rename();
    else activate(event);
  });
  row.addEventListener('keydown', event => {
    if (event.target !== row || event.defaultPrevented) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    activate(event);
  });
}

function choiceRow(target) {
  if (target.closest?.('button,input')) return null;
  return target.closest?.('.scene-object-row, .scene-group-row');
}

export function interruptedOutlinePress(event) {
  if (event.button !== 0) return null;
  const row = choiceRow(event.target), choice = choices.get(row);
  if (!choice) return null;
  const list = row.parentElement;
  return release => {
    const next = choiceRow(release.target);
    if (row === next || row.isConnected || next?.parentElement !== list) return;
    const current = choices.get(next);
    // The replacement confirms the hit. Only the pressed row knows
    // which document the gesture began in.
    if (current?.id === choice.id) choice.activate(release);
  };
}

// Selection owns the row; naming is an explicit second gesture.
export function bindSceneHierarchyRows(list,{scene,available=()=>true,onStale,selectObject,selectGroup,selectField,renameObject,renameGroup}) {
  const generation=scene?.generation;
  function choose(select,id,options){
    if(scene?.generation!==generation||!available())return onStale?.();
    return select(id,options);
  }
  for(const row of list.querySelectorAll('[data-scene-object-id], [data-scene-group-id], [data-scene-field-id]')) {
    const field = row.dataset.sceneFieldId;
    if (field) {
      bindOutlineChoice(row, field, options => choose(selectField, field, options));
      continue;
    }
    const group=!!row.dataset.sceneGroupId,id=row.dataset.sceneGroupId || row.dataset.sceneObjectId;
    const input=row.querySelector('.scene-name-input');
    input.readOnly=true;input.tabIndex=-1;
    let original=input.value,editing=false;
    function edit(){original=input.value;editing=true;input.readOnly=false;input.focus();input.select();}
    function end(cancel=false){if(!editing)return;editing=false;input.readOnly=true;
      if(cancel)input.value=original;
      else if(input.value!==original)(group?renameGroup:renameObject)(id,input.value);
      input.blur();
    }
    row.addEventListener('dblclick',event=>{if(!event.target.closest('button'))edit();});
    row.addEventListener('keydown',event=>{
      if(editing){if(event.key==='Escape'||event.key==='Enter'){event.preventDefault();event.stopPropagation();end(event.key==='Escape');}return;}
      if(event.target!==row)return;
      if(event.key==='F2'){event.preventDefault();edit();}
    });
    const select = group ? selectGroup : selectObject;
    bindOutlineChoice(row, group ? '@group:'+id : id, options => {
      if (!editing) choose(select, id, options);
    }, edit);
    input.addEventListener('blur',()=>end());
  }
}

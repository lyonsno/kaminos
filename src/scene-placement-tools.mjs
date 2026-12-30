import {interruptedOutlinePress} from './scene-hierarchy-interaction.mjs';
import {projectedBoxEdges} from './scene-selection.mjs';
import { Box3, Vector2, Vector3, Raycaster, Plane } from '../lib/three.core.js';
import { beginContinuousPointer } from './continuous-pointer.mjs';
import { installRelativeNumberDrag } from './scene-control-history.mjs';
import { createSceneEdits, settleScenePlacement, transformPose, axisVector } from './scene-edit-session.mjs';
import {scenePlacementHistory} from './scene-object-pose-history.mjs';

export function getPivotViewState(camera, point, width, height) {
  camera.updateMatrixWorld(true);
  const viewPoint = new Vector3(point.x, point.y, point.z).applyMatrix4(camera.matrixWorldInverse);
  const depth = -viewPoint.z;
  if (!Number.isFinite(depth) || depth < 0) return { state: 'behind-camera' };
  if (depth < camera.near || depth > camera.far) return { state: 'outside-view' };
  const projected = new Vector3(point.x, point.y, point.z).project(camera);
  if (![projected.x, projected.y, projected.z].every(Number.isFinite) || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || projected.z < -1 || projected.z > 1) {
    return { state: 'outside-view' };
  }
  return {
    state: 'visible',
    x: (projected.x + 1) * width / 2,
    y: (1 - projected.y) * height / 2,
  };
}

export function installScenePlacementTools({
  placementEdits=null, viewport, historyScope = null, camera, controls, gizmo, selected, read, write, object, refresh,
  allowed = () => true, busy = () => false, viewHeld = () => null, frameSelected = () => {}, withView = action => action(),
  domainGuide = () => null, viewReference = () => null, overlaysVisible = () => true,
  settled = () => {}, captureContext = () => null, historyScopes = [], prepare=()=>{}, transformSettings=()=>({orientation:'world'}),localOrientation=()=>read(selected())?.rotation||[0,0,0],
}) {
  const hud = document.createElement('div');
  hud.id = 'scene-edit-hud';
  hud.setAttribute('role', 'status');
  const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  overlay.id = 'scene-edit-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  viewport.append(overlay, hud);

  let modal = null, waiting = null, replayView = null;
  let continuous = null;
  let field = null;
  const fieldScrubbers = new WeakMap();
  let lastPointer = { x: 0, y: 0 };
  let hover = false;
  let historyScopeArmed = false;
  let suppressClick = false;
  let gizmoEditing = false;
  let gizmoPrior = null;
  let pointerOrigin = null;
  const priorControls = () => ({ controls: controls.enabled, gizmo: gizmo?.enabled, helper: gizmo?.getHelper().visible });
  const restoreControls = prior => {
    if (!prior) return;
    controls.enabled = prior.controls;
    if(gizmo){gizmo.enabled = prior.gizmo; gizmo.getHelper().visible = prior.helper;}
  };
  const history = scenePlacementHistory(object);
  const edits = placementEdits ?? createSceneEdits({ read, write, settled, captureContext, history,
    changed: () => { refresh(); draw(); }, admit: (target, phase) => {
    if (!allowed()) throw new Error('Finish preview or correction before editing placement');
    if (busy(target, phase)) throw new Error('Wait for the current authoring action before editing placement');
  } });
  const state = () => ({
    ...edits.state(), gizmoEditing, gizmoDragging: gizmo?.dragging, gizmoVisible: gizmo?.getHelper().visible,
    controlsEnabled: controls.enabled,
    gizmoPose:gizmo?.object?{position:gizmo.object.position.toArray(),rotation:[gizmo.object.rotation.x,gizmo.object.rotation.y,gizmo.object.rotation.z],scale:gizmo.object.scale.toArray()}:null,
    modal: modal ? { operation: modal.operation, axis: modal.axis, frame: modal.frame, plane: modal.plane, numeric: modal.numeric, snapping: modal.snap } : null,
  });
  const isText = target => !!target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])');
  const inHistoryScope = target => historyScopes.some(scope => scope === target || scope?.contains?.(target));
  const isSceneControl = target => target?.tagName === 'INPUT' && ['range', 'checkbox', 'color'].includes(target.type);
  const steal = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  const pose = () => read(selected());
  const inputView = () => ({camera,rect:viewport.getBoundingClientRect(),width:viewport.clientWidth,height:viewport.clientHeight});
  const pointerInViewport = point => {
    const rect = replayView?.rect ?? viewport.getBoundingClientRect();
    return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  };

  function screen(point, {camera,width,height} = inputView()) {
    const projected = point.clone().project(camera);
    return new Vector2((projected.x + 1) * width / 2, (1 - projected.y) * height / 2);
  }
  function ray(point, {camera,rect}) {
    const caster = new Raycaster();
    caster.setFromCamera(new Vector2(2 * (point.x - rect.left) / rect.width - 1, 1 - 2 * (point.y - rect.top) / rect.height), camera);
    return caster.ray;
  }
  // While a worker choice is in flight, capture placement input through
  // the same viewport, keyboard and cancellation paths as a live transform.
  // Only the open gesture takes new input. Each confirmed gesture keeps
  // its own inputs until its choice returns, even across a second choice.
  const confirmed = new Set();
  const capturing = () => !replayView && !!waiting;
  const reserved = () => !replayView && (!!waiting || confirmed.size > 0);
  // A resize or view change affects the inputs that follow it. Reuse the
  // snapshot until the viewport, camera pose or projection actually changes.
  function captureView(previous) {
    const view = inputView(), prior = previous?.camera;
    if (prior && prior.position.equals(camera.position) && prior.quaternion.equals(camera.quaternion)
      && prior.up.equals(camera.up) && prior.projectionMatrix.equals(camera.projectionMatrix)) {
      const a = previous.rect, b = view.rect;
      if (previous.width === view.width && previous.height === view.height
        && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height) return previous;
      if (prior !== camera) { view.camera = prior; return view; }
    }
    // Capture the viewport now and the pose in camera input order.
    withView(() => { view.camera = camera.clone(false); });
    return view;
  }
  function retain(input) {
    input.view = captureView(waiting.inputs.at(-1)?.view ?? waiting.view);
    waiting.inputs.push(input);
  }
  function waitForPose(start, confirm) {
    const pending = { anchor:lastPointer, view:captureView(), inputs:[], confirm };
    waiting = pending;
    return {
      accept() {
        const committed = confirmed.delete(pending);
        if (!committed && waiting !== pending) return;
        if (waiting === pending) waiting = null;
        const current = lastPointer;
        try {
          replayView = pending.view;
          lastPointer = pending.anchor;
          start();
          for (const input of pending.inputs) {
            if (!modal) break;
            replayView = input.view;
            if (input.key !== undefined) modalKey(input);
            else {
              lastPointer = { x: input.clientX, y: input.clientY };
              modalPointer(input);
            }
          }
          if (modal && committed) finish(true);
        } finally { replayView = null; lastPointer = current; }
        if (modal && !modal.awaitViewportEntry) lockModalPointer();
      },
      cancel() { confirmed.delete(pending); if (waiting === pending) waiting = null; },
    };
  }
  function finish(commit = true) {
    if (capturing()) {
      const pending = waiting;
      waiting = null;
      if (commit) { confirmed.add(pending); pending.confirm(); }
      return true;
    }
    if (!edits.state().active && !gizmoEditing) return false;
    const completed=modal?.completed;
    const prior = modal?.prior || gizmoPrior;
    const capture = field?.capture || (gizmoEditing ? pointerOrigin : null);
    const fieldInput = field?.input;
    modal = null; continuous?.stop(); continuous=null; field = null; gizmoEditing = false; gizmoPrior = null;
    if (fieldInput) fieldScrubbers.get(fieldInput)?.stop();
    if (gizmo?.dragging) { gizmo.pointerUp({ button: 0 }); gizmo.dragging = false; gizmo.axis = null; }
    if (capture?.target?.hasPointerCapture?.(capture.pointerId)) capture.target.releasePointerCapture(capture.pointerId);
    let error;
    try { settleScenePlacement(edits, commit, completed, () => restoreControls(prior)); }
    catch (caught) { error = caught; }
    draw();
    if (error) hud.textContent = error.message;
    return !error;
  }
  // Start each group preview from the accepted placements, expressed at
  // the current live handles. A grounded pelvis can move between two inputs.
  function groupStart({id,before,historyBefore}) {
    if (placementEdits || !(before?.roots || before?.members)) return null;
    const owner = history(id);
    return () => owner.restore(historyBefore);
  }
  function begin(id, label) {
    try { prepare(); edits.begin(id, label); return true; }
    catch (error) { hud.textContent = error.message; return false; }
  }
  function start(operation,completed=null) {
    // viewHeld() names another actor holding the viewport camera; a transform
    // started now would measure against a camera that is about to be restored.
    if (reserved() || !allowed() || busy(modal ? edits.state().active?.id : undefined) || viewHeld() || !selected()) return false;
    if (field) finish(true);
    if (!modal) {
      if (!begin(selected(), 'Transform')) return false;
      modal = { completed, axis: null, plane: false, frame: transformSettings().orientation || 'world', frameRotation: [...localOrientation()], numeric: '', snap: false, precise: false, prior: priorControls() };
    }
    // Operation changes are alternatives within one gesture. Always restart
    // from the accepted pose captured by begin(), then preview only this mode.
    const active = edits.state().active;
    modal.startPose = groupStart(active) ?? (() => active.before);
    edits.preview(modal.startPose());
    modal.operation = operation;
    modal.anchor = { ...lastPointer };
    modal.awaitViewportEntry = !pointerInViewport(lastPointer);
    modal.numeric = '';
    modal.amount = operation === 'scale' ? 1 : 0;
    if (operation === 'scale' && modal.axis && !transformSettings().explicit) modal.frame = 'local';
    controls.enabled = false;
    if(gizmo){gizmo.enabled=false;gizmo.getHelper().visible=false;}
    if(!continuous && !modal.awaitViewportEntry) lockModalPointer();
    draw();
    return true;
  }
  function lockModalPointer() {
    // Only a gesture that is still live after replay needs pointer lock.
    if (replayView) return;
    continuous=beginContinuousPointer(viewport,lastPointer,{move:({x,y,event})=>{
      if(!modal)return;lastPointer={x,y};modal.snap=event.ctrlKey;modal.precise=event.shiftKey;
      try{preview();}catch(error){finish(false);hud.textContent=error.message;}
    },lost:()=>finish(false),unavailable:()=>{hud.textContent+=' · Continuous pointer unavailable';}});
    continuous.request(lastPointer);
  }
  function preview() {
    if (!modal) return;
    const view = replayView ?? inputView();
    const {camera,rect,height} = view;
    const current = modal;
    const dx = lastPointer.x - current.anchor.x, dy = lastPointer.y - current.anchor.y;
    const original = current.startPose();
    const reference=viewReference(selected(),original);
    const pivot = new Vector3(...(reference?.point||original.position)), forward = camera.getWorldDirection(new Vector3()).negate();
    let planeNormal = forward.clone(), axis = current.axis ? axisVector(current.axis, current.frame, current.frameRotation) : null;
    if (axis && !current.plane) {
      planeNormal.addScaledVector(axis, -planeNormal.dot(axis));
      if (planeNormal.lengthSq() < 1e-8) planeNormal = camera.up.clone();
      planeNormal.normalize();
    } else if (axis) planeNormal = axis.clone();
    const plane = new Plane().setFromNormalAndCoplanarPoint(planeNormal, pivot);
    const startHit = ray(current.anchor,view).intersectPlane(plane, new Vector3());
    const endHit = ray(lastPointer,view).intersectPlane(plane, new Vector3());
    const unitsPerPixel = 2 * camera.position.distanceTo(pivot) / Math.abs(camera.projectionMatrix.elements[5]) / height;
    let delta = startHit && endHit ? endHit.sub(startHit) : new Vector3(dx * unitsPerPixel, -dy * unitsPerPixel, 0);
    let amount = current.operation === 'translate' ? (axis ? delta.dot(axis) : delta.length()) : current.operation === 'scale' ? 1 + dx / 150 : dx * .01;
    if (current.operation === 'rotate') {
      const center = reference?.screen?new Vector2(...reference.screen):screen(pivot,view);
      const a = new Vector2(current.anchor.x - rect.left - center.x, current.anchor.y - rect.top - center.y);
      const b = new Vector2(lastPointer.x - rect.left - center.x, lastPointer.y - rect.top - center.y);
      if (a.length() > 20 && b.length() > 20) amount = Math.atan2(a.x * b.y - a.y * b.x, a.dot(b)) * -1;
      if (axis && axis.dot(forward) < 0) amount *= -1;
    }
    if (current.precise) { delta.multiplyScalar(.1); amount = current.operation === 'scale' ? 1 + (amount - 1) * .1 : amount * .1; }
    if (current.numeric) {
      const value = Number(current.numeric);
      if (!Number.isFinite(value) || ['-', '.', '-.'].includes(current.numeric)) { draw(); return; }
      amount = current.operation === 'rotate' ? value * Math.PI / 180 : value;
      if (current.operation === 'translate' && (!current.axis || current.plane)) {
        if (delta.lengthSq() < 1e-12) delta = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        delta.normalize().multiplyScalar(amount);
      }
    }
    const snap = current.snap ? (current.operation === 'rotate' ? Math.PI / 36 : .1) : 0;
    let base=original;
    if(base.roots){
      // The selected roots stay at gesture-start identity; constraint cycling
      // changes only the frame used to apply this alternative transform.
      const rotation=current.frame==='local'?current.frameRotation:[0,0,0];
      base={...base,rotation:[...rotation],frame:{position:[...base.position],rotation:[...rotation],scale:[...base.scale]},preferences:{...base.preferences,orientation:current.frame}};
    }
    const next=transformPose(base, { ...current, amount, delta: delta.toArray(), viewAxis: forward.toArray(), snap });
    // A temporary constraint frame is meaningful only if the snapped gesture
    // actually moves the selection. A return also restores its original frame.
    const neutral=base.roots && ['position','rotation','scale'].every(part=>next[part].every((v,i)=>v===base[part][i]));
    edits.preview(neutral ? original : {...base,...next});
    current.amount = amount;
    draw();
  }
  function draw() {
    if (!hud.isConnected && !viewport.contains(hud)) return;
    camera.updateMatrixWorld(true);
    const id = selected(), target = id ? object(id) : null, current = modal;
    const label = target?.userData?.kaminosSceneObject?.label || id;
    const authoredPose = id ? pose() : null;
    const reference=id?viewReference(id,authoredPose):null;
    const pivotState = reference?{state:'camera-frame',x:reference.screen[0],y:reference.screen[1]}:authoredPose ? getPivotViewState(camera, { x: authoredPose.position[0], y: authoredPose.position[1], z: authoredPose.position[2] }, viewport.clientWidth, viewport.clientHeight) : null;
    const pivotRecovery = edits.state().active
      ? 'finish edit with Enter/Esc, then F to frame pivot and object'
      : 'F to frame pivot and object';
    const pivotHint = pivotState?.state === 'behind-camera'
      ? ` · Pivot hidden: selected pivot is behind the camera · ${pivotRecovery}`
      : pivotState?.state === 'outside-view'
        ? ` · Pivot hidden: selected pivot is outside the view · ${pivotRecovery}`
        : '';
    hud.dataset.alert = String(!!pivotHint);
    hud.dataset.active = String(!!edits.state().active);
    if (edits.state().replaying) hud.textContent = 'Restoring scene object…';
    else if (current) {
      const value = current.numeric || (current.operation === 'rotate' ? `${((current.amount || 0) * 180 / Math.PI).toFixed(1)}°` : (current.amount ?? (current.operation === 'scale' ? 1 : 0)).toFixed(3));
      hud.textContent = `${{ translate: 'Move', rotate: 'Rotate', scale: 'Scale' }[current.operation]} ${current.axis ? (current.plane ? 'plane ⟂ ' : '') + current.axis.toUpperCase() : ''} · ${current.axis ? current.frame : 'view'} · ${value} · ${current.snap ? 'Snap ' + (current.operation === 'rotate' ? '5°' : '0.1') + ' · ' : ''}Enter / LMB confirm · Esc / RMB cancel`;
    } else if (field) hud.textContent = 'Edit value · drag axis label to adjust · Enter confirm · Esc cancel';
    else hud.textContent = id ? `${label} · G Move · R Rotate · S Scale · X/Y/Z constrain · Ctrl snap · Shift fine · F frame · ⌘/Ctrl Z undo` : 'Select an object to place it';
    if (id) hud.textContent += pivotHint;
    if (pivotHint) {
      const viewportRect = viewport.getBoundingClientRect();
      const statusRect = document.getElementById('info-bar')?.getBoundingClientRect();
      hud.style.bottom = statusRect
        ? `${Math.max(34, viewportRect.bottom - statusRect.top + 8)}px`
        : '112px';
    } else hud.style.bottom = '';
    const width = viewport.clientWidth, height = viewport.clientHeight;
    overlay.setAttribute('viewBox', `0 0 ${width} ${height}`);
    let lines = '';
    const guide=domainGuide();
    if(guide){
      const box=new Box3(new Vector3(...guide.min),new Vector3(...guide.max));
      const edges=projectedBoxEdges(box,camera,{left:0,top:0,width,height});
      const path=edges.map(([ax,ay,bx,by])=>`M ${ax} ${ay} L ${bx} ${by}`).join(' ');
      lines=`<path data-domain-outline="" d="${path}" fill="none" stroke="${guide.selected?'#ffc66d':'#5bd8f5'}" stroke-width="${guide.width+(guide.selected?1:0)}" opacity="${guide.opacity}"/>`;
    }
    const line = (a, b, color, opacity = 1, dash = '') => {
      if ([a.x, a.y, b.x, b.y].every(Number.isFinite)) lines += `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" opacity="${opacity}" stroke-width="1.3" ${dash ? `stroke-dasharray="${dash}"` : ''}/>`;
    };
    if (overlaysVisible() && (pivotState?.state === 'visible'||reference)) {
      const origin = new Vector2(pivotState.x, pivotState.y);
      if(!reference)for (const [a, b] of [[[0, -5], [5, 0]], [[5, 0], [0, 5]], [[0, 5], [-5, 0]], [[-5, 0], [0, -5]]]) line(origin.clone().add(new Vector2(...a)), origin.clone().add(new Vector2(...b)), '#efa544');
      if (current?.axis) {
        const pivot = new Vector3(...(reference?.point||authoredPose.position)), p = origin;
        const d = axisVector(current.axis, current.frame, current.frameRotation).multiplyScalar(camera.position.distanceTo(pivot) * .01);
        const axisLine = screen(pivot.clone().add(d)).sub(p).normalize().multiplyScalar(Math.hypot(width, height));
        line(p.clone().sub(axisLine), p.clone().add(axisLine), { x: '#ed6565', y: '#8cca68', z: '#669fee' }[current.axis], .8, '5 3');
      }
    }
    overlay.innerHTML = lines;
  }
  function selectionChanged() { if (edits.state().active) finish(false); draw(); }
  const cleanup=[];
  function listen(target,type,fn,capture=false){
    if(!target?.addEventListener)return;
    target.addEventListener(type,fn,capture);cleanup.push(()=>target.removeEventListener(type,fn,capture));
  }
  listen(controls,'change',draw);
  const observer=new ResizeObserver(draw);observer.observe(viewport);
  listen(viewport,'pointerenter', () => { hover = true; });
  listen(viewport,'pointerleave', () => { hover = false; });
  listen(historyScope,'pointerdown', () => { historyScopeArmed = true; }, true);
  listen(document,'pointerdown', event => {
    if (!historyScope?.contains(event.target)) historyScopeArmed = false;
  }, true);
  listen(document,'pointermove', event => {
    if (historyScopeArmed && !historyScope?.contains(event.target) && !viewport.contains(event.target)) {
      historyScopeArmed = false;
    }
  }, true);
  listen(document,'pointermove', event => {
    if(continuous?.locked)return;
    lastPointer = { x: event.clientX, y: event.clientY };
    if (capturing()) {
      const {clientX,clientY,ctrlKey,shiftKey} = event;
      retain({clientX,clientY,ctrlKey,shiftKey});
    } else if (modal) modalPointer(event);
    if (field?.drag) {
      const delta = (event.clientX - field.startX) * (event.shiftKey ? .1 : 1) * field.step;
      field.input.value = String(field.startValue + delta);
      fieldInput(field.input);
    }
  }, true);
  listen(document,'mousedown',event=>{if(modal && continuous?.locked){steal(event);suppressClick=true;finish(event.button!==2);}},true);
  let outlinePress = null;
  listen(document,'pointerdown', event => {
    outlinePress = null;
    if (viewport.contains(event.target)) return;
    const release = interruptedOutlinePress(event);
    if (release) outlinePress = {pointerId:event.pointerId, release};
    if (modal || capturing()) finish(false);
  }, true);
  for (const type of ['pointerup','pointercancel']) listen(document,type,event=>{
    if (!outlinePress || outlinePress.pointerId !== event.pointerId) return;
    const {release} = outlinePress;
    outlinePress = null;
    if (type === 'pointerup') release(event);
  }, true);
  listen(viewport,'pointerdown', event => {
    pointerOrigin = { target: event.target, pointerId: event.pointerId, prior: priorControls() };
    if (!modal && !capturing()) return;
    steal(event); suppressClick = true; finish(event.button !== 2);
  }, true);
  for (const type of ['pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu']) listen(viewport,type, event => {
    if (modal || capturing() || suppressClick) { steal(event); if (type === 'click' || type === 'contextmenu') suppressClick = false; }
  }, true);
  function modalPointer(event) {
    modal.snap = event.ctrlKey;
    modal.precise = event.shiftKey;
    if (modal.awaitViewportEntry) {
      if (pointerInViewport(lastPointer)) {
        modal.anchor = { ...lastPointer };
        modal.awaitViewportEntry = false;
        lockModalPointer();
      }
    } else {
      try { preview(); } catch (error) { finish(false); hud.textContent = error.message; }
    }
  }
  function modalKey(event) {
    const key = event.key.toLowerCase();
    if (placementEdits && (event.metaKey || event.ctrlKey) && key === 'z') return;
    if (event.key === 'Escape') { finish(false); return; }
    if (event.key === 'Enter') { finish(true); return; }
    if (['g', 'r', 's'].includes(key)) {
      // A refused mode change must not reinterpret the next number in the old mode.
      if (!start({ g: 'translate', r: 'rotate', s: 'scale' }[key])) finish(false);
      return;
    }
    if (['x', 'y', 'z'].includes(key)) {
      if (modal.axis === key && modal.plane === event.shiftKey) {
        if(transformSettings().explicit){
          const first=transformSettings().orientation;
          if(modal.frame===first)modal.frame=first==='world'?'local':'world';
          else {modal.axis=null;modal.plane=false;modal.frame=first;}
        }else if (modal.frame === 'world' && modal.operation !== 'scale') modal.frame = 'local';
        else { modal.axis = null; modal.plane = false; modal.frame = 'world'; }
      } else { modal.axis = key; modal.plane = event.shiftKey; modal.frame = transformSettings().explicit?transformSettings().orientation:modal.operation === 'scale' ? 'local' : 'world'; }
    } else if (event.key === 'Backspace') modal.numeric = modal.numeric.slice(0, -1);
    else if (/^[0-9.\-]$/.test(event.key)) modal.numeric += event.key;
    modal.snap = event.ctrlKey; modal.precise = event.shiftKey; try { preview(); } catch (error) { finish(false); hud.textContent = error.message; }
  }
  listen(document,'keydown', event => {
    if (gizmoEditing && event.key === 'Escape') { steal(event); finish(false); return; }
    if (field && event.key === 'Escape') { steal(event); const input = field.input; finish(false); input.blur(); refresh(); return; }
    if (field && event.key === 'Enter') { steal(event); const input = field.input; finish(true); input.blur(); return; }
    const key = event.key.toLowerCase();
    if (!placementEdits && (event.ctrlKey || event.metaKey) && key === 'z' && inHistoryScope(event.target) && isSceneControl(event.target)) {
      if (!allowed() || busy()) return;
      steal(event);
      try { event.shiftKey ? edits.redo() : edits.undo(); }
      catch (error) { hud.textContent = error.message; }
      return;
    }
    if (isText(event.target)) return;
    if (capturing()) {
      steal(event);
      if (event.key === 'Escape' || event.key === 'Enter') finish(event.key === 'Enter');
      else {
        const {key,shiftKey,ctrlKey,metaKey} = event;
        retain({key,shiftKey,ctrlKey,metaKey});
      }
      return;
    }
    if(placementEdits && !modal && (event.ctrlKey||event.metaKey))return;
    if (modal) { steal(event); modalKey(event); return; }
    // Selecting an object from the scene list leaves focus on the document
    // body. Its transform keys should work without a second viewport hover;
    // focused sidebar controls still retain their own keyboard input.
    const neutralPageFocus = document.activeElement === document.body;
    const viewportScoped = hover || viewport.contains(document.activeElement);
    const historyScopedUndo = historyScopeArmed && (event.ctrlKey || event.metaKey) && key === 'z';
    if (!(viewportScoped || neutralPageFocus || historyScopedUndo || placementEdits && event.target?.closest?.('[data-scene-worker-item-id]'))) return;
    // With the pointer still over the outliner, navigation leaves framing
    // to this handler. The worker can defer it until bounds are current.
    const framing = key === 'f' || event.code === 'NumpadDecimal';
    if (placementEdits && framing ? !controls.enabled : !allowed() || busy()) return;
    if ((event.ctrlKey || event.metaKey) && key === 'z') {
      steal(event);
      try {
        const replay = event.shiftKey ? edits.redo() : edits.undo();
        if (replay && typeof replay.then === 'function') replay.catch(error => { hud.textContent = error.message; });
      } catch (error) { hud.textContent = error.message; }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const held = viewHeld();
    if (held && (framing || ['g', 'r', 's'].includes(key))) { steal(event); hud.textContent = held; return; }
    if (framing) { steal(event); frameSelected(); draw(); return; }
    if (['g', 'r', 's'].includes(key)) { steal(event); start({ g: 'translate', r: 'rotate', s: 'scale' }[key]); }
  }, true);
  listen(document,'keyup', event => {
    const {key,shiftKey,ctrlKey,metaKey} = event;
    if (key !== 'Control' && key !== 'Shift') return;
    if (capturing()) retain({key,shiftKey,ctrlKey,metaKey});
    else if (modal) modalKey(event);
  }, true);
  listen(window,'blur', () => { if (capturing() || edits.state().active) finish(false); });

  function fieldInput(input) {
    // Starting an edit can synchronously redraw the unfocused inspector.
    const requested = input.valueAsNumber;
    if (!input.value.trim() || !Number.isFinite(requested)) return;
    const returned = fieldScrubbers.get(input)?.atStart;
    const [group, axis] = input.dataset.transformField.split('.'), current = pose();
    if (!current) return;
    const index = { x: 0, y: 1, z: 2 }[axis], factor = group === 'rotation' ? Math.PI / 180 : 1;
    if (!field) {
      if (!begin(selected(), `Edit ${input.dataset.transformField}`)) { input.value = String(current[group][index] / factor); return; }
      field = { input, startValue:current[group][index], groupStart:groupStart(edits.state().active) };
    }
    // The inspector shows degrees. A return drag must recover the accepted
    // radians exactly, even when converting the displayed value loses a bit.
    try {
      const base = field.groupStart?.();
      const component = [...(base ?? current)[group]];
      component[index] = returned ? field.startValue : requested * factor;
      // A single live actor still receives only the edited component group.
      // Its owner supplies the placement basis from the start of the gesture.
      edits.preview({...base, [group]:component});
    } catch (error) { finish(false); input.value = String(pose()[group][index] / factor); hud.textContent = error.message; }
  }
  for (const input of (placementEdits ? [] : document.querySelectorAll('[data-transform-field]'))) {
    input.step = 'any';
    input.addEventListener('input', () => fieldInput(input));
    input.addEventListener('blur', () => { if (field?.input === input && !field.drag) finish(true); });
    input.addEventListener('change', () => { if (field?.input === input && !field.drag) finish(true); });
    input.addEventListener('pointercancel', () => { if (field?.input === input) finish(false); });
    const grip=input.closest('.transform-axis-field')?.querySelector('.transform-axis') || input;
    fieldScrubbers.set(input,installRelativeNumberDrag({grip,input,step:input.dataset.transformField.startsWith('rotation.')?.2:.01,
      onStart:()=>{if(edits.state().active)finish(true);}}));
  }
  listen(gizmo,'mouseDown', () => {
    if (!allowed()) return;
    gizmoPrior = pointerOrigin?.prior || priorControls(); gizmoEditing = true;
    if (!selected() || !begin(selected(), 'Gizmo transform')) finish(false);
  });
  listen(gizmo,'mouseUp', () => { if (gizmoEditing) { const prior = gizmoPrior; finish(true); queueMicrotask(() => restoreControls(prior)); } });
  draw();
  const statusBar = document.getElementById('info-bar');
  if (statusBar && typeof ResizeObserver !== 'undefined') {
    const statusResizeObserver = new ResizeObserver(() => draw());
    statusResizeObserver.observe(statusBar);cleanup.push(()=>statusResizeObserver.disconnect());
  }
  return {
    edits, state, start, finish, selectionChanged, draw, waitForPose, waiting:reserved, capturing,
    clearPending(){waiting=null;confirmed.clear();},
    startDuplicate: completed => start('translate', completed),
    dispose(){finish(false);observer.disconnect();cleanup.splice(0).forEach(stop=>stop());hud.remove();overlay.remove();},
    addHistoryScope: scope => historyScopes.push(scope),
    clear() { finish(false); edits.clear(); draw(); },
  };
}

// The Forge tab: its stations, their smoke offers and readouts, and the state they share. The page still builds the
// station scene, because that switches its tabs, and still sets the tab's window hooks.
import * as THREE from '../../lib/three.webgpu.js';
import { FORGE_HOST_REGISTRY_SNAPSHOT_SCHEMA, FORGE_HOST_STATION_ATTENTION_SCHEMA, buildForgeHostManifestFromRegistrySnapshot, buildForgeHostFixture, deriveForgeStationAttention, routeForgeHostSmokeOfferToChamber } from '../forge-host-core.js';
import { escapeHtml, setInfo } from './shared.mjs';
import { camera, controls, scene, vantageCaptureHeld } from '../workbench-state/stage.mjs';

export let forgeHostState = null;
export function setForgeHostState(value) { forgeHostState = value; }

export function disposeForgeHostStationScene() {
  if (!forgeHostState?.root) return;
  scene.remove(forgeHostState.root);
  forgeHostState.root.traverse(object => {
    if (object.geometry) object.geometry.dispose?.();
    if (object.material) {
      if (Array.isArray(object.material)) object.material.forEach(material => {
        material.map?.dispose?.();
        material.dispose?.();
      });
      else {
        object.material.map?.dispose?.();
        object.material.dispose?.();
      }
    }
  });
  forgeHostState.active = false;
  forgeHostState.smokeChamber = null;
  renderForgeHostSmokeChamber();
}

export function setForgeHostText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(value ?? '-');
}

export function renderForgeLabelTexture(visual, text) {
  if (!visual?.labelContext) return;
  const { labelCanvas: canvas, labelContext: context, labelTexture: texture, baseColor } = visual;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = 'rgba(10, 12, 14, 0.72)';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = baseColor.getStyle();
  context.lineWidth = 4;
  context.strokeRect(3, 3, canvas.width - 6, canvas.height - 6);
  context.fillStyle = '#f2f2e8';
  context.font = '700 34px sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(String(text || '').slice(0, 18), canvas.width / 2, canvas.height / 2);
  texture.needsUpdate = true;
}

export function makeForgeHostStationVisual(station) {
  const baseColor = new THREE.Color(station.visual?.color || station.statusColor || '#f0d28a');
  const radius = Number(station.visual?.radius || 0.22);
  const group = new THREE.Group();
  group.name = station.actorId;
  group.position.set(...station.anchor.position);
  group.userData.kaminosForgeStationActorId = station.actorId;

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 1.9, 0.012, 8, 96),
    new THREE.MeshBasicMaterial({ color: baseColor, transparent: true, opacity: 0.68, depthWrite: false })
  );
  ring.name = `${station.actorId}-selection-ring`;
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.015;

  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: baseColor,
    emissive: baseColor.clone().multiplyScalar(0.2),
    roughness: 0.28,
    metalness: 0.18,
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(radius, 36, 18), bodyMaterial);
  body.name = `${station.actorId}-orb`;
  body.position.y = radius + 0.04;

  const nose = new THREE.Mesh(
    new THREE.SphereGeometry(radius * 0.26, 16, 8),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  nose.name = `${station.actorId}-look-nub`;
  nose.position.set(0, radius + 0.06, radius * 1.06);

  const offerTarget = new THREE.Mesh(
    new THREE.IcosahedronGeometry(radius * 0.26, 1),
    new THREE.MeshBasicMaterial({ color: 0xf0d28a, transparent: true, opacity: 0.72, depthWrite: false })
  );
  offerTarget.name = `${station.actorId}-offer-target`;
  offerTarget.position.set(
    station.anchor.offerLookTarget[0] - station.anchor.position[0],
    station.anchor.offerLookTarget[1] - station.anchor.position[1],
    station.anchor.offerLookTarget[2] - station.anchor.position[2]
  );

  const labelCanvas = document.createElement('canvas');
  labelCanvas.width = 512;
  labelCanvas.height = 128;
  const labelContext = labelCanvas.getContext('2d');
  const labelTexture = new THREE.CanvasTexture(labelCanvas);
  labelTexture.colorSpace = THREE.SRGBColorSpace;
  labelTexture.generateMipmaps = false;
  labelTexture.minFilter = THREE.LinearFilter;
  labelTexture.magFilter = THREE.LinearFilter;
  const label = new THREE.Mesh(
    new THREE.PlaneGeometry(0.92, 0.23),
    new THREE.MeshBasicMaterial({ map: labelTexture, transparent: true, opacity: 0.94, depthWrite: false, side: THREE.DoubleSide })
  );
  label.name = `${station.actorId}-label`;
  label.position.set(0, 0.018, radius * 2.45);
  label.rotation.x = -Math.PI / 2;
  label.renderOrder = 9;

  group.add(ring);
  group.add(body);
  group.add(nose);
  group.add(offerTarget);
  group.add(label);

  const visual = {
    station,
    group,
    body,
    bodyMaterial,
    ring,
    nose,
    offerTarget,
    label,
    labelCanvas,
    labelContext,
    labelTexture,
    baseColor,
    lastAttention: null,
  };
  renderForgeLabelTexture(visual, station.visual?.ringLabel || station.callSign);
  return visual;
}

export function setForgeHostSelectedActor(actorId) {
  if (!forgeHostState?.active) return null;
  const exists = forgeHostState.visuals.some(visual => visual.station.actorId === actorId);
  forgeHostState.selectedActorId = exists ? actorId : forgeHostState.visuals[0]?.station.actorId || null;
  renderForgeHostStationList();
  updateForgeHostReadout();
  updateForgeHostStationFrame(performance.now() / 1000);
  window._kaminosDirty?.();
  return window.kaminosForgeHostDebugState();
}

export function renderForgeHostStationList() {
  const list = document.getElementById('forge-host-station-list');
  const empty = document.getElementById('forge-host-empty');
  if (!list || !empty) return;
  const stations = forgeHostState?.manifest?.stations || [];
  empty.style.display = stations.length ? 'none' : '';
  list.innerHTML = '';
  for (const station of stations) {
    const active = station.actorId === forgeHostState.selectedActorId;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = active ? 'forge-station-row active' : 'forge-station-row';
    button.dataset.forgeStationActorId = station.actorId;
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    button.innerHTML = `
      <span>
        <span class="forge-title">${escapeHtml(station.callSign)}</span>
        <span class="forge-meta">${escapeHtml(station.role)} / ${escapeHtml(station.status)}</span>
      </span>
      <span class="forge-chip">${escapeHtml(station.smokeOffers.length)} smoke</span>
    `;
    button.addEventListener('click', () => setForgeHostSelectedActor(station.actorId));
    list.appendChild(button);
  }
}

export function openForgeHostSmokeOffer(offerId) {
  const station = forgeHostState?.manifest?.stations?.find(item => item.actorId === forgeHostState.selectedActorId);
  const offerRecord = station?.smokeOffers?.find(item => item.id === offerId) || null;
  if (!offerRecord) throw new Error(`No Forge Host smoke offer: ${offerId}`);
  forgeHostState.lastOpenedOffer = offerRecord;
  forgeHostState.smokeChamber = routeForgeHostSmokeOfferToChamber(offerRecord, station);
  setInfo(`Smoke chamber: ${offerRecord.title}`);
  renderForgeHostStationList();
  renderForgeHostSmokeChamber();
  updateForgeHostReadout();
  window._kaminosDirty?.();
  return forgeHostState.smokeChamber;
}

export function renderForgeHostOfferList() {
  const list = document.getElementById('forge-host-offer-list');
  const summary = document.getElementById('forge-host-selected-summary');
  if (!list || !summary) return;
  const station = forgeHostState?.manifest?.stations?.find(item => item.actorId === forgeHostState.selectedActorId) || null;
  if (!station) {
    summary.textContent = 'Select a station';
    list.innerHTML = '';
    return;
  }
  summary.textContent = `${station.callSign} / ${station.role}`;
  list.innerHTML = '';
  for (const offerRecord of station.smokeOffers) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'forge-offer-row';
    button.dataset.forgeSmokeOfferId = offerRecord.id;
    button.innerHTML = `
      <span>
        <span class="forge-title">${escapeHtml(offerRecord.title)}</span>
        <span class="forge-meta">${escapeHtml(offerRecord.targetSurface)} / ${escapeHtml(offerRecord.sourceRef)}</span>
      </span>
      <span class="forge-chip">${escapeHtml(offerRecord.displayState)}</span>
    `;
    button.addEventListener('click', () => openForgeHostSmokeOffer(offerRecord.id));
    list.appendChild(button);
  }
}

export function renderForgeHostSmokeChamber() {
  const chamberEl = document.getElementById('forge-host-smoke-chamber');
  if (!chamberEl) return;
  const chamber = forgeHostState?.smokeChamber || null;
  chamberEl.dataset.forgeHostSmokeChamberActive = chamber ? 'true' : 'false';
  if (!chamber) {
    chamberEl.innerHTML = '<div class="forge-empty">Open a Smoke Offer</div>';
    return;
  }
  const affordances = (chamber.captureAffordances || []).map(affordance => (
    `<button type="button" class="btn" disabled data-forge-chamber-affordance="${escapeHtml(affordance.id)}">${escapeHtml(affordance.label)}</button>`
  )).join('');
  chamberEl.innerHTML = `
    <div class="forge-chamber-head">
      <div>
        <div class="forge-chamber-kicker">${escapeHtml(chamber.routeIdentity)}</div>
        <div class="forge-chamber-title">${escapeHtml(chamber.sourceOffer?.title || chamber.targetSurface)}</div>
      </div>
      <span class="forge-chip">${escapeHtml(chamber.displayState)}</span>
    </div>
    <div class="forge-readout">
      <div class="field"><span class="field-key">Producer</span><span class="field-val">${escapeHtml(chamber.producerDiaulos)}</span></div>
      <div class="field"><span class="field-key">Authority</span><span class="field-val">${escapeHtml(chamber.sourceAuthority)}</span></div>
      <div class="field"><span class="field-key">Surface</span><span class="field-val">${escapeHtml(chamber.targetSurface)}</span></div>
      <div class="field"><span class="field-key">Target</span><span class="field-val">${escapeHtml(chamber.targetUrl || '-')}</span></div>
      <div class="field"><span class="field-key">Source</span><span class="field-val">${escapeHtml(chamber.sourceRef)}</span></div>
      <div class="field"><span class="field-key">Warnings</span><span class="field-val">${escapeHtml((chamber.routeWarnings || []).join(', '))}</span></div>
    </div>
    <div class="forge-chamber-actions">${affordances}</div>
  `;
}

export function updateForgeHostReadout() {
  const debug = window.kaminosForgeHostDebugState?.();
  const selected = debug?.selectedStation || null;
  const attention = selected?.attention || null;
  setForgeHostText('forge-attention-schema', attention?.schema || FORGE_HOST_STATION_ATTENTION_SCHEMA);
  setForgeHostText('forge-attention-mode', attention?.mode || '-');
  setForgeHostText('forge-attention-target', attention?.primaryLookTarget || '-');
  setForgeHostText('forge-attention-proximity', attention ? Number(attention.operatorProximity).toFixed(2) : '-');
  renderForgeHostOfferList();
  renderForgeHostSmokeChamber();
}

export async function loadForgeHostRegistrySnapshot() {
  const response = await fetch('/api/forge-host/registry');
  const snapshot = await response.json();
  if (!response.ok || snapshot.error) {
    throw new Error(`Forge Host registry snapshot failed: ${snapshot.error || response.status}`);
  }
  if (snapshot.schema !== FORGE_HOST_REGISTRY_SNAPSHOT_SCHEMA) {
    throw new Error(`Forge Host registry snapshot schema mismatch: ${snapshot.schema || 'missing'}`);
  }
  return snapshot;
}

export async function buildForgeHostManifestForSource(source = 'fixture') {
  if (source === 'live_registry') {
    const registrySnapshot = await loadForgeHostRegistrySnapshot();
    return buildForgeHostManifestFromRegistrySnapshot(registrySnapshot, {
      fixtureManifest: buildForgeHostFixture(),
    });
  }
  return buildForgeHostFixture();
}

export function frameForgeHostCamera() {
  if (vantageCaptureHeld) { setInfo('The agent sub is taking a picture'); return; }
  if (!camera || !controls) return;
  camera.position.set(0.05, 1.85, 4.35);
  controls.target.set(0, -0.18, 0.16);
  camera.up.set(0, 1, 0);
  controls.update();
  window._kaminosDirty?.();
}

export function updateForgeHostStationFrame(timeSeconds = performance.now() / 1000) {
  if (!forgeHostState?.active) return false;
  const cameraPosition = camera ? camera.getWorldPosition(new THREE.Vector3()).toArray() : [0, 1.5, 4];
  const selectedActorId = forgeHostState.selectedActorId;
  for (const visual of forgeHostState.visuals) {
    const station = visual.station;
    const selected = station.actorId === selectedActorId;
    const attention = deriveForgeStationAttention(station, { selectedActorId, cameraPosition, timeSeconds });
    visual.lastAttention = attention;
    const rootPosition = new THREE.Vector3(...station.anchor.position);
    const lookTarget = new THREE.Vector3(...attention.lookTargetWorld);
    const direction = lookTarget.sub(rootPosition).normalize();
    const yaw = Math.atan2(direction.x, direction.z);
    const bob = Math.sin(timeSeconds * 1.4 + station.anchor.position[0] * 2.1) * 0.018;
    visual.group.rotation.y += (yaw - visual.group.rotation.y) * 0.08;
    visual.body.position.y = (station.visual.radius || 0.22) + 0.04 + bob;
    visual.nose.position.set(
      Math.sin(yaw) * (station.visual.radius || 0.22) * 1.08,
      (station.visual.radius || 0.22) + 0.08 + bob,
      Math.cos(yaw) * (station.visual.radius || 0.22) * 1.08
    );
    visual.ring.material.opacity = selected ? 0.95 : 0.48 + attention.operatorProximity * 0.22;
    visual.bodyMaterial.emissive.copy(visual.baseColor).multiplyScalar(selected ? 0.36 : 0.16 + attention.operatorProximity * 0.14);
    visual.offerTarget.visible = station.smokeOffers.length > 0;
    visual.offerTarget.rotation.y = timeSeconds * 1.2;
    visual.offerTarget.scale.setScalar(selected ? 1.22 : 0.92 + attention.operatorProximity * 0.18);
  }
  forgeHostState.frameCount++;
  if (forgeHostState.frameCount % 12 === 1) updateForgeHostReadout();
  return true;
}

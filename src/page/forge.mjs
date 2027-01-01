// The Forge tab: how a station and its readout are drawn, and where the tab's state is kept.
import * as THREE from '../../lib/three.webgpu.js';
import { FORGE_HOST_REGISTRY_SNAPSHOT_SCHEMA, buildForgeHostManifestFromRegistrySnapshot, buildForgeHostFixture } from '../forge-host-core.js';

export let forgeHostState = null;
export function setForgeHostState(value) { forgeHostState = value; }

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

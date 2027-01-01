// Reads an arrived object's materials as plain colour, roughness and metalness samples, the input to inspectArrivalMaterialProfile.
import * as THREE from '../lib/three.webgpu.js';

let materialSampleCanvas = null;
export function sampleTextureImageStats(image) {
  if (!image) return null;
  try {
    if (!materialSampleCanvas) {
      materialSampleCanvas = document.createElement('canvas');
      materialSampleCanvas.width = 8;
      materialSampleCanvas.height = 8;
    }
    const ctx = materialSampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.clearRect(0, 0, 8, 8);
    ctx.drawImage(image, 0, 0, 8, 8);
    const data = ctx.getImageData(0, 0, 8, 8).data;
    let r = 0, g = 0, b = 0, rawG = 0, rawB = 0, count = 0;
    const toLinear = c => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 16) continue;
      r += toLinear(data[i] / 255);
      g += toLinear(data[i + 1] / 255);
      b += toLinear(data[i + 2] / 255);
      rawG += data[i + 1] / 255;
      rawB += data[i + 2] / 255;
      count++;
    }
    if (!count) return null;
    return {
      linearRGB: [r / count, g / count, b / count],
      rawG: rawG / count,
      rawB: rawB / count,
    };
  } catch {
    return null;
  }
}

export function extractObjectMaterialSamples(object) {
  const samples = [];
  if (!object?.traverse) return samples;
  const box = new THREE.Box3();
  const size = new THREE.Vector3();
  const imageStatsCache = new Map();
  const getStats = img => {
    if (!img) return null;
    if (!imageStatsCache.has(img)) imageStatsCache.set(img, sampleTextureImageStats(img));
    return imageStatsCache.get(img);
  };
  object.traverse(child => {
    if (!child.isMesh || !child.material) return;
    let weight = 1;
    box.setFromObject(child);
    if (!box.isEmpty()) {
      box.getSize(size);
      weight = Math.max(0.05, size.length());
    } else if (child.geometry) {
      if (!child.geometry.boundingBox) child.geometry.computeBoundingBox?.();
      if (child.geometry.boundingBox && !child.geometry.boundingBox.isEmpty()) {
        box.copy(child.geometry.boundingBox).getSize(size);
        weight = Math.max(0.05, size.length());
      }
    }
    for (const mat of [].concat(child.material)) {
      if (!mat) continue;
      const baseColor = mat.color?.toArray ? mat.color.toArray() : [0.5, 0.5, 0.5];
      const mapStats = getStats(mat.map?.image || mat.map?.source?.data);
      const color = mapStats
        ? [baseColor[0] * mapStats.linearRGB[0], baseColor[1] * mapStats.linearRGB[1], baseColor[2] * mapStats.linearRGB[2]]
        : baseColor;
      const roughStats = getStats(mat.roughnessMap?.image || mat.roughnessMap?.source?.data);
      const metalStats = getStats(mat.metalnessMap?.image || mat.metalnessMap?.source?.data);
      const baseRough = Number.isFinite(mat.roughness) ? mat.roughness : 0.55;
      const baseMetal = Number.isFinite(mat.metalness) ? mat.metalness : 0.0;
      samples.push({
        color,
        roughness: roughStats ? baseRough * roughStats.rawG : baseRough,
        metalness: metalStats ? baseMetal * metalStats.rawB : baseMetal,
        weight,
      });
    }
  });
  return samples;
}

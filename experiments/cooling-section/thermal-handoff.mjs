import { thermalConfig, thermalOptions, THERMAL_POINT_SPACING } from '../thermal-jointing/mpm-solver.mjs';
import { SECTION_STEP, sectionConfig } from './section-solver.mjs';

export function sectionThermalHandoff(input) {
  if (input === null || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype ||
      input.version !== 1 || !Number.isSafeInteger(input.steps) || input.steps < 0 ||
      !input.material || Object.getPrototypeOf(input.material) !== Object.prototype ||
      Object.keys(input).some(key => !['version', 'material', 'steps'].includes(key))) {
    throw Error('Cooling section handoff requires version 1, material settings and a nonnegative step count');
  }
  const section = sectionConfig(input.material);
  const { columns, rows, count, spacing, frontThickness, starters, ...material } = section;
  // Axial springs of stiffness 1 and diagonal springs of stiffness .5 give
  // Lamé coefficients lambda = mu = .5 in the intact small-strain lattice.
  // Lift as unit-thickness plane strain and keep the existing 3D shear scale.
  const mu = 20;
  const energyScale = mu / .5;
  const target = thermalConfig({
    particlesPerAxis: Math.max(4, Math.round(section.width / THERMAL_POINT_SPACING)),
    thicknessPoints: Math.max(1, Math.round(section.depth / THERMAL_POINT_SPACING)),
    gridPadding: 4, boxWalls: false, fixedBase: true,
    mu, bulk: mu * (1 + 2 / 3),
    contraction: section.contraction, gravity: section.gravity * energyScale,
    toughness: section.toughness * energyScale,
    frontSpeed: section.frontSpeed, frontThickness: section.frontThickness,
  });
  return {
    input: { version: 1, material, steps: input.steps },
    target: thermalOptions(target),
    width: target.particlesPerAxis * THERMAL_POINT_SPACING,
    depth: target.heightPoints * THERMAL_POINT_SPACING,
    sourceTime: input.steps * SECTION_STEP,
    sourceFrontDepth: input.steps * SECTION_STEP * section.frontSpeed,
  };
}

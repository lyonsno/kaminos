import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TOP_LEVEL_PERIODIC_INVENTORY_SOURCE = /^volume.*\.(?:html|cjs|js|mjs|py|ts|tsx)$/;
const isPeriodicInventorySource = name => (
  TOP_LEVEL_PERIODIC_INVENTORY_SOURCE.test(name) || name === 'selective-head-live-runtime.mjs'
);
const sourceDirectories = ['', 'src', 'tools', 'pages'];
const qualifiedTrigAuthority = /\b(?:Math|np|numpy|math)\s*\.\s*(?:sin|cos|tan)\b/g;
const unqualifiedTrigCall = /(?<![\w.])(?:sin|cos|tan)\s*\(/g;
const destructuredTrigAuthority = /\b(?:const|let|var)\s*\{[^}]*\b(?:sin|cos|tan)\b[^}]*\}\s*=\s*(?:Math|np)\b/g;
const bareTrigAliasAuthority = /\b(?:const|let|var)\s+[A-Za-z_]\w*\s*=\s*(?:sin|cos|tan)\s*;/g;
const pythonImportedTrigAuthority = /^\s*from\s+(?:numpy|math)\s+import\s+[^#\n]*\b(?:sin|cos|tan)\b/g;
const pythonBareTrigAliasAuthority = /^\s*[A-Za-z_]\w*\s*=\s*(?:sin|cos|tan)\s*(?:#.*)?$/g;

function explicitTrigAuthorities(line) {
  return [
    ...line.matchAll(qualifiedTrigAuthority),
    ...line.matchAll(unqualifiedTrigCall),
    ...line.matchAll(destructuredTrigAuthority),
    ...line.matchAll(bareTrigAliasAuthority),
    ...line.matchAll(pythonImportedTrigAuthority),
    ...line.matchAll(pythonBareTrigAliasAuthority),
  ].sort((left, right) => left.index - right.index);
}

const admitted = new Map([
  ['volume-packet-bundle.mjs', [
    {class:'projected carrier orientation',line:/let axis=vec2<f32>\(cos\(angle\),sin\(angle\)\)/,calls:2},
  ]],
  ['volume-packet-network.mjs', [
    {class:'spherical receiver direction quadrature',line:/r\*cos\(phi\),r\*sin\(phi\)/,calls:2},
  ]],
  ['volume-material-packet-transport.mjs', [
    {class:'spherical emission direction quadrature',line:/radial\*cos\(phi\).*radial\*sin\(phi\)/,calls:2},
  ]],
  ['volume-optical-particles.mjs', [
    {class:'transported ribbon orientation',line:/x=base\*cos\(roll\)\+cross\(base,y\)\*sin\(roll\);/,calls:2},
    {class:'symmetric covariance eigenvalue',line:/return mean\+2\.0\*scale\*cos\(angle\)/,calls:1},
    {class:'particle covariance footprint geometry',line:/let axis=vec2<f32>\(cos\(angle\),sin\(angle\)\)/,calls:2},
    {class:'particle covariance footprint geometry',line:/let faxis=vec2<f32>\(cos\(theta\),sin\(theta\)\)/,calls:2},
    {class:'particle diagnostic cell color',line:/color=\.3\+\.7\*fract\(sin\(c\*vec3<f32>/,calls:1},
  ]],
  ['volume-core.js', [
    { class: 'operator-authored wind angle to direction', line: /windDirection = vec3<f32>\(cos\(windAngle\), 0\.0, sin\(windAngle\)\);/, calls: 2 },
    // Operator-authored immersed-source aim (yaw/pitch sliders) to a unit
    // direction, resolved once per uniform pack on the CPU; nothing animates.
    { class: 'operator-authored source aim to direction', line: /return \[Math\.cos\(pitch\) \* Math\.cos\(yaw\), Math\.sin\(pitch\), Math\.cos\(pitch\) \* Math\.sin\(yaw\)\];/, calls: 5 },
    // The slab basis anchors the pattern's orientation on the same yaw slider
    // (the horizontal perpendicular to the aim); resolved once per pack, static.
    { class: 'operator-authored source aim to direction', line: /const t = \[-Math\.sin\(yaw\), 0, Math\.cos\(yaw\)\];/, calls: 2 },
  ]],
  ['volume-world-smoke.mjs', [
    {class:'operator-authored wind angle to direction',line:/return \[Math\.cos\(angle\)\*gain,0,Math\.sin\(angle\)\*gain,height\];/,calls:2},
  ]],
  ['volume-inflow-aperture.mjs', [
    // Static authored geometry of the inflow aperture coverage map: jets placed
    // on the ring circle, and the porous bed's fixed directional field. Built
    // once per pattern on the CPU; nothing here animates a uniform.
    { class: 'inflow aperture static coverage geometry', line: /Math\.(?:cos|sin)\((?:angle\) \* circle|direction\)|\(q\[0\] \* Math\.cos\(direction\))/, calls: 5 },
  ]],
  ['volume-exact-basin-support-probe.py', [
    { class: 'offline model-probe static Fourier coordinate representation', line: /fourier\.extend\(\[np\.sin\(phase\), np\.cos\(phase\)\]\)/, calls: 2 },
  ]],
]);

function assertPeriodicAuthorshipInventory(entries) {
  const observedClasses = [];
  for (const [file, source] of entries) {
    const rules = admitted.get(file) || [];
    const ruleCounts = new Array(rules.length).fill(0);
    for (const [lineIndex, line] of source.split('\n').entries()) {
      assert.doesNotMatch(
        line,
        /\b(?:Math|np|numpy|math)\s*\[|\bgetattr\s*\(\s*(?:np|numpy|math|Math)\s*,|\bvars\s*\(|\b[A-Za-z_]\w*\s*\.\s*__dict__\b/,
        `${file}:${lineIndex + 1} has unresolved computed math authority: ${line.trim()}`,
      );
      const calls = explicitTrigAuthorities(line);
      if (!calls.length) continue;
      const matchingRuleIndexes = rules
        .map((rule, index) => rule.line.test(line) ? index : -1)
        .filter(index => index >= 0);
      assert.equal(
        matchingRuleIndexes.length,
        1,
        `${file}:${lineIndex + 1} has unclassified or ambiguously classified explicit periodic math: ${line.trim()}`,
      );
      const ruleIndex = matchingRuleIndexes[0];
      ruleCounts[ruleIndex] += calls.length;
      observedClasses.push(rules[ruleIndex].class);
    }
    for (const [ruleIndex, rule] of rules.entries()) {
      assert.equal(
        ruleCounts[ruleIndex],
        rule.calls,
        `${file} must retain exactly ${rule.calls} admitted ${rule.class} call(s), observed ${ruleCounts[ruleIndex]}`,
      );
    }
  }

  assert.deepEqual(
    [...new Set(observedClasses)].sort(),
    [
      'projected carrier orientation',
      'transported ribbon orientation',
      'spherical emission direction quadrature',
      'spherical receiver direction quadrature',
      'symmetric covariance eigenvalue',
      'particle covariance footprint geometry',
      'particle diagnostic cell color',
      'inflow aperture static coverage geometry',
      'operator-authored source aim to direction',
      'operator-authored wind angle to direction',
    ].sort(),
    'the remaining explicit trig inventory must contain only named geometry or static learned-coordinate classes',
  );
}

const sourceEntries = sourceDirectories.flatMap(directory =>
  readdirSync(join(root, directory)).filter(isPeriodicInventorySource).sort()
    .map(file => [file, readFileSync(join(root, directory, file), 'utf8')])
);
assertPeriodicAuthorshipInventory(sourceEntries);

const aliasedTrigEntries = sourceEntries.map(([file, source]) => [
  file,
  file === 'volume-core.js'
    ? source
      .replace('function updateUniforms(now) {', 'const periodicWindGain = Math.sin;\n\nfunction updateUniforms(now) {')
      .replace(
        'normalizeWindAngle(controlsSnapshot.windAngle) * Math.PI / 180;',
        'normalizeWindAngle(controlsSnapshot.windAngle) * Math.PI / 180 + periodicWindGain(now * 0.001);',
      )
    : source,
]);
assert.throws(
  () => assertPeriodicAuthorshipInventory(aliasedTrigEntries),
  /unclassified or ambiguously classified explicit periodic math/,
  'the inventory rejects a direct alias of Math.sin used to animate a simulation uniform',
);

for (const [name, declaration, expectedFailure] of [
  ['computed Math property', "const periodicWindGain = Math['sin'];", /unresolved computed math authority/],
  ['destructured Math alias', 'const { sin: periodicWindGain } = Math;', /unclassified or ambiguously classified explicit periodic math/],
]) {
  const entries = sourceEntries.map(([file, source]) => [
    file,
    file === 'volume-core.js'
      ? source
        .replace('function updateUniforms(now) {', `${declaration}\n\nfunction updateUniforms(now) {`)
        .replace(
          'normalizeWindAngle(controlsSnapshot.windAngle) * Math.PI / 180;',
          'normalizeWindAngle(controlsSnapshot.windAngle) * Math.PI / 180 + periodicWindGain(now * 0.001);',
        )
      : source,
  ]);
  assert.throws(
    () => assertPeriodicAuthorshipInventory(entries),
    expectedFailure,
    `the inventory rejects ${name} used to animate a simulation uniform`,
  );
}

const acceptedCrossLanguageFalseClosures = [];
for (const candidate of ['volume-restored-painter.ts', 'volume-restored-painter.tsx']) {
  if (!isPeriodicInventorySource(candidate)) {
    acceptedCrossLanguageFalseClosures.push(`${candidate} omitted from top-level inventory`);
  }
}
for (const [name, injectedPython] of [
  [
    'Python imported callable alias',
    'from numpy import sin as periodic_gain\nanimated_wind = periodic_gain(now * 0.001)',
  ],
  [
    'Python direct callable alias',
    'periodic_gain = np.sin\nanimated_wind = periodic_gain(now * 0.001)',
  ],
  [
    'Python unqualified callable alias',
    'from numpy import sin\nperiodic_gain = sin\nanimated_wind = periodic_gain(now * 0.001)',
  ],
  [
    'Python computed callable acquisition',
    'periodic_gain = getattr(np, "sin")\nanimated_wind = periodic_gain(now * 0.001)',
  ],
  [
    'Python module-dictionary callable acquisition',
    'periodic_gain = np.__dict__["sin"]\nanimated_wind = periodic_gain(now * 0.001)',
  ],
  [
    'Python module-dictionary get acquisition',
    'periodic_gain = np.__dict__.get("sin")\nanimated_wind = periodic_gain(now * 0.001)',
  ],
  [
    'Python imported module alias dictionary acquisition',
    'import numpy as n\nperiodic_gain = n.__dict__["sin"]\nanimated_wind = periodic_gain(now * 0.001)',
  ],
  [
    'Python vars module-dictionary callable acquisition',
    'periodic_gain = vars(np)["sin"]\nanimated_wind = periodic_gain(now * 0.001)',
  ],
]) {
  const entries = [...sourceEntries,['volume-negative-probe.py',injectedPython]];
  try {
    assertPeriodicAuthorshipInventory(entries);
    acceptedCrossLanguageFalseClosures.push(name);
  } catch {
    // The cross-language callable-authority boundary must reject the mutation.
  }
}
assert.deepEqual(
  acceptedCrossLanguageFalseClosures,
  [],
  'the periodic-authorship inventory must own TypeScript entries and Python trig callable aliases',
);

console.log('volume periodic authorship inventory contracts passed');

const capturedAngles = Array.from({length:33}, (_, index) => -60 + index * 3.75);
const fittedKnots = [-60, -30, 0, 30, 60];
const blockNames = ['teacher', 'direct', 'whole', 'residual'];
export const modes = ['teacher', 'whole', 'factored'];

function sameArray(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && expected.every((v,i) => v === actual[i]);
}

// This experiment displays one particular fixed-view capture and its two fits.
export function checkedManifest(m) {
  if (m?.schema !== 'paint-lip-light-comparison/v1' ||
      m.captureRevision !== '3fb4d6c3de35993039437e2a22579b61aff54af2' ||
      m.route !== 'hardware' || m.width !== 48 || m.height !== 52 || m.pathSamples !== 64 ||
      m.footprintResolution !== 512 || m.keyIntensity !== 1 || m.environment !== 0 || !sameArray(m.view,[0,0]) ||
      !sameArray(m.extent,[.775,.925,-.070,.170]) ||
      m.pose?.lift !== .3475 || m.pose.curl !== 2.2367 || m.pose.thickness !== .012) {
    throw Error('Expected the 48 × 52 hardware capture at the held overhead view and peel pose');
  }
  const indices = capturedAngles.map((_,i) => i);
  if (!sameArray(m.angles,capturedAngles) || !sameArray(m.knots,fittedKnots) ||
      !sameArray(m.train,indices.filter(i => !(i % 2))) || !sameArray(m.heldOut,indices.filter(i => i % 2))) {
    throw Error('Expected 33 captured lights, 17 training lights, 16 held-out lights and five fitted knots');
  }
  if (!Array.isArray(m.footprints) || !sameArray(m.footprints.map(f => f.lod).sort((a,b) => a-b), [0,3])) {
    throw Error('Expected footprint levels 0 and 3');
  }
  const paths = m.footprints.flatMap(f => blockNames.map(name => f[name]));
  if (paths.some(path => typeof path !== 'string' || !path.trim()) || new Set(paths).size !== paths.length) {
    throw Error('Each teacher, direct and fitted block needs its own file');
  }
  if (![m.captureSHA256,m.witnessSHA256,...paths.map(path => m.sha256?.[path])].every(
    digest => typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest))) {
    throw Error('Comparison requires capture, witness and RGB block SHA-256 digests');
  }
  return m;
}

function sameOrigin(path, base) {
  if (typeof path !== 'string' || !path.trim()) throw Error('Choose a same-origin comparison manifest');
  const url = new URL(path, base);
  if (url.origin !== new URL(base).origin || !['http:','https:'].includes(url.protocol)) {
    throw Error('Comparison data requires a same-origin URL');
  }
  return url;
}

export async function loadLightComparison(path, base, fetchData = fetch) {
  const manifestURL = sameOrigin(path,base);
  async function request(url) {
    const response = await fetchData(url,{cache:'no-store',redirect:'error'});
    if (!response.ok) throw Error(url.pathname + ' returned HTTP ' + response.status);
    return response;
  }
  const manifest = checkedManifest(await (await request(manifestURL)).json());
  const loadBlock = async (name, path) => {
    const count = ['whole','residual'].includes(name) ? manifest.knots.length : manifest.angles.length;
    const expected = count * manifest.width * manifest.height * 3 * 4;
    const buffer = await (await request(sameOrigin(path, manifestURL))).arrayBuffer();
    if (buffer.byteLength !== expected) throw Error(path + ' byte length differs from the declared RGB shape');
    const digest = await crypto.subtle.digest('SHA-256',buffer);
    const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('');
    if (hex !== manifest.sha256[path]) throw Error(path + ' differs from its manifest SHA-256 digest');
    const rgb = new Float32Array(buffer);
    if (!rgb.every(Number.isFinite)) throw Error(path + ' contains invalid radiance');
    return [name, rgb];
  };
  const footprints = new Map(await Promise.all(manifest.footprints.map(async f => {
    const entries = await Promise.all(blockNames.map(name => loadBlock(name,f[name])));
    return [f.lod, {...manifest, ...Object.fromEntries(entries)}];
  })));
  return {manifest, manifestURL:manifestURL.href, footprints};
}

function interval(axis, angle) {
  const upper = axis.findIndex(value => angle <= value);
  const lower = axis[upper] === angle ? upper : upper-1;
  return {lower, upper, t:lower === upper ? 0 : (angle-axis[lower])/(axis[upper]-axis[lower])};
}

// The fit's five evenly spaced triangular basis functions reduce to the two
// neighboring coefficients on each interval, including exact endpoint knots.
export function sampleLight(data, mode, angle) {
  const {angles,knots,width,height} = data;
  if (!Number.isFinite(angle) || angle < angles[0] || angle > angles.at(-1)) throw Error('Light angle outside the capture range');
  if (!modes.includes(mode)) throw Error('Unknown light comparison mode');
  const {lower,upper,t} = interval(angles,angle);
  const stride = width * height * 3;
  function blend(block, i, j, mix, out) {
    for (let k=0; k<stride; k++) out[k] += block[i*stride+k] * (1-mix) + block[j*stride+k] * mix;
  }
  const rgb = new Float32Array(stride);
  if (mode !== 'whole') blend(mode === 'teacher' ? data.teacher : data.direct,lower,upper,t,rgb);
  if (mode !== 'teacher') {
    const k = interval(knots,angle);
    blend(mode === 'whole' ? data.whole : data.residual,k.lower,k.upper,k.t,rgb);
  }
  const source = lower !== upper ? 'interpolated' : data.heldOut.includes(lower) ? 'held-out' : 'training';
  return {rgb,source,bracket:[angles[lower],angles[upper]]};
}

export function radianceImage(rgb, rgba) {
  for (let i=0, pixel=0; i<rgb.length; i+=3,pixel+=4) {
    for (let c=0; c<3; c++) {
      const value = rgb[i+c];
      const sRGB = value <= .0031308 ? 12.92*value : 1.055*value**(1/2.4)-.055;
      rgba[pixel+c] = Math.floor(255 * Math.max(0,Math.min(1,sRGB)));
    }
    rgba[pixel+3]=255;
  }
}

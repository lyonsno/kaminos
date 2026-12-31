import * as THREE from '../../lib/three.core.js';

// Presentation intervals are half-open. Seek inside the interval to keep media
// timescale rounding from selecting the frame just before a boundary.
export function frameAt(times, t) {
  let lo = 0, hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}
export function seekTime(times, i, duration) {
  return (times[i] + (times[i+1] ?? duration)) / 2;
}

const rows = (a, n, width) => Array.isArray(a) && a.length === n &&
  a.every(row => Array.isArray(row) && row.length === width && row.every(Number.isFinite));

export function addPose(frames, times, fit, count) {
  const i = frames.length;
  if (fit.i !== i || !Number.isFinite(fit.t) || fit.t !== times[i] || typeof fit.valid !== 'boolean')
    throw Error('Pose does not match movie frame ' + i);
  if (!fit.valid) {
    frames.push({t:fit.t,valid:false});
    return;
  }
  const R = fit.R?.map(r => r.flat());
  if (!rows(R,count,9) || !rows(fit.xyz,count,3) || !rows(fit.px,count,2))
    throw Error('Incomplete pose at movie frame ' + i);
  frames.push({t:fit.t,valid:true,R,xyz:fit.xyz,px:fit.px});
}

// The trace of Q0ᵀQ1 is the element-wise dot product, Q = parentᵀ child.
// Matrices are row major. This reports magnitude, independent of camera orbit.
export function relativeTurn(a,b,child,parent) {
  const entry = (r,i,j) => r[parent][i]*r[child][j] +
    r[parent][i+3]*r[child][j+3] + r[parent][i+6]*r[child][j+6];
  let trace = 0;
  for (let i=0;i<3;i++) for (let j=0;j<3;j++) trace += entry(a,i,j)*entry(b,i,j);
  return Math.acos(Math.max(-1,Math.min(1,(trace-1)/2))) * 180 / Math.PI;
}

// Local rig format, little-endian. Each vertex has two nonzero influences at
// most. The index section may start on a two-byte boundary.
export function makeBody(rig, bytes) {
  const {vertices:n,triangles:m,xyz,R} = rig;
  const rest = R.map(r => r.flat());
  if (![n,m].every(x=>Number.isSafeInteger(x) && x>0) || bytes.byteLength !== n*22+m*12 ||
      !rest.length || !rows(rest,xyz.length,9) || !rows(xyz,rest.length,3))
    throw Error('Invalid rest geometry');
  const pos = new Float32Array(bytes,0,n*3);
  const ids = new Uint8Array(bytes,n*12,n*2);
  const weights = new Float32Array(bytes.slice(n*14,n*22));
  const faces = new Uint32Array(bytes.slice(n*22));
  if (faces.some(v=>v>=n) || ids.some(i=>i>=xyz.length) || !pos.every(Number.isFinite))
    throw Error('Invalid vertex or bone index');
  const idx = new Uint16Array(n*4), w = new Float32Array(n*4), colors = new Float32Array(n*3);
  const palette = xyz.map((_,i) => new THREE.Color(rig.colors?.[i] ?? '#efdec3'));
  for(let i=0;i<n;i++) {
    if (!(Math.abs(weights[2*i]+weights[2*i+1]-1)<1e-5)) throw Error('Bad skin weights');
    for(let k=0;k<2;k++){
      idx[4*i+k] = ids[2*i+k];
      w[4*i+k] = weights[2*i+k];
    }
    palette[ids[2*i]].toArray(colors,i*3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.BufferAttribute(pos,3));
  g.setAttribute('color',new THREE.BufferAttribute(colors,3));
  g.setAttribute('skinIndex',new THREE.BufferAttribute(idx,4));
  g.setAttribute('skinWeight',new THREE.BufferAttribute(w,4));
  g.setIndex(new THREE.BufferAttribute(faces,1));
  g.computeVertexNormals();
  const material = new THREE.MeshStandardMaterial({color:0xc8cbd0,vertexColors:true,side:THREE.DoubleSide,roughness:.82});
  const mesh = new THREE.SkinnedMesh(g,material);
  mesh.frustumCulled = false;
  const bones = xyz.map(()=>new THREE.Bone());
  // Each orientation is absolute in body coordinates. Parenting to the
  // anatomical chain would apply every upstream rotation a second time.
  mesh.add(...bones);
  function place(rotations,points) {
    bones.forEach((bone,i)=>{
      const r = rotations[i], p = points[i];
      bone.matrixAutoUpdate = false;
      bone.matrix.set(r[0],r[1],r[2],p[0], r[3],r[4],r[5],p[1], r[6],r[7],r[8],p[2], 0,0,0,1);
      bone.matrixWorldNeedsUpdate = true;
    });
  }
  place(rest,xyz);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  const root = new THREE.Group();
  root.add(mesh);
  // Capture space has Y down and Z away from the lens. Keep the pelvis
  // fixed while retaining the original orientation relative to the camera.
  root.rotation.x = Math.PI;
  function setPose(pose) {
    place(pose.R,pose.xyz);
    const [x,y,z] = pose.xyz[0];
    root.position.set(-x, .6+y, z);
  }
  return {mesh,root,setPose};
}

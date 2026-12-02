// A positive angular margin means the direct light reaches this material address.
// Fit margins independently on each observed mechanical state, then interpolate.
function bracket(axis, value) {
  if (!Number.isFinite(value) || value < axis[0] || value > axis.at(-1)) throw Error('Outside fitted range');
  const right = axis.findIndex(x => x >= value);
  if (axis[right] === value) return [right, right, 0];
  return [right - 1, right, (value - axis[right-1]) / (axis[right] - axis[right-1])];
}
const sorted = values => [...new Set(values)].sort((a,b) => a-b);
const blend = (a,b,f) => a+(b-a)*f;

export function fitHorizon(frames) {
  if (!frames.length) throw Error('Missing training frames');
  const peaks = sorted(frames.map(f => f.peak)), releases = sorted(frames.map(f => f.release));
  const angles = frames[0].angle;
  if (angles.length < 2 || angles.some((a,i) => !Number.isFinite(a) || i && a<=angles[i-1])) throw Error('Angles must increase');
  const samples = new Map();
  for (const {peak,release,angle,visible} of frames) {
    if (angle.length!==angles.length || visible.length!==angles.length ||
        angle.some((a,i)=>a!==angles[i] || typeof visible[i]!=='boolean')) throw Error('Inconsistent angular labels');
    const key = peak+'/'+release;
    if (samples.has(key)) throw Error('Duplicate training state');
    const cuts = angles.slice(1).flatMap((a,i) => visible[i]===visible[i+1]?[]:[(a+angles[i])/2]);
    // One knot of local support keeps an unbounded always-lit angular interval
    // from overwhelming a neighboring state's measured cast edge.
    const margin = angles.map((a,i) => {
      const local = Math.max(a-(angles[i-1]??a), (angles[i+1]??a)-a);
      const distance = cuts.reduce((d,c)=>Math.min(d,Math.abs(a-c)),local);
      return (visible[i]?1:-1)*distance;
    });
    samples.set(key,margin);
  }
  const margins=peaks.map(p=>releases.map(r=>{
    const values=samples.get(p+'/'+r);if (!values) throw Error('Incomplete state grid');
    return values;
  }));
  return {peaks,releases,angles,margins};
}
export function visibilityMargin(m,peak,release,angle) {
  const [p,q,k]=bracket(m.peaks,peak), [r,s,t]=bracket(m.releases,release), [a,b,u]=bracket(m.angles,angle);
  const at=(i,j)=>blend(m.margins[i][j][a],m.margins[i][j][b],u);
  return blend(blend(at(p,r),at(p,s),t),blend(at(q,r),at(q,s),t),k);
}
export const predictVisibility=(m,peak,release,angle)=>visibilityMargin(m,peak,release,angle)>0;

export function crossingBrackets(rows, visible) {
  return rows.slice(1).flatMap((row,i)=>visible[i]===visible[i+1]?[]:[{
    from:rows[i].release,to:row.release,opens:visible[i+1]
  }]);
}

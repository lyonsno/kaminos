// Each row has a projected interval followed by (material coordinate, height, transverse position)
// pairs sampled across that interval. Even rows describe the face, odd the underside.
export const angles = 65, samples = 49, width = samples+1, rows = angles*2;
export const liftMin = .18, liftMax = .58, curlMax = 2.4;
export const liftCount = 5, curlCount = 5;
const stateSize = rows*width*4;
export const atlasBytes = liftCount*curlCount*stateSize*2;

export function selectPose(packed, lift, curl, output = new Float32Array(stateSize)) {
  if (packed.byteLength !== atlasBytes) throw Error('Incomplete paint-lip view atlas');
  if (!(lift >= liftMin && lift <= liftMax && curl >= 0 && curl <= curlMax)) throw Error('Pose outside the baked paint-lip range');
  const u = (lift-liftMin)/(liftMax-liftMin)*(liftCount-1), v = curl/curlMax*(curlCount-1);
  const i = Math.min(Math.floor(u),liftCount-2), j = Math.min(Math.floor(v),curlCount-2);
  const a = u-i, b = v-j, first = (i*curlCount+j)*stateSize;
  const nextLift = first+curlCount*stateSize;
  for(let k=0;k<stateSize;k++) {
    const low = packed[first+k]*(1-b) + packed[first+stateSize+k]*b;
    const high = packed[nextLift+k]*(1-b) + packed[nextLift+stateSize+k]*b;
    output[k] = (low*(1-a)+high*a)/32767;
  }
  return output;
}

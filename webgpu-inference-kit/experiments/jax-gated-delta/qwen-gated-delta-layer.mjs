import {checkpointedGatedDelta} from './checkpointed-recurrence.mjs';
import {createQ4LoraProjection} from './q4-lora.mjs';
import {runQwenLayerStage} from './qwen-layer-stage.mjs';

const preProjections = ['qkv','z','a','b'];
const postProjections = ['out','gate','up','down'];
const pick = (source, keys) => Object.fromEntries(keys.map(key => [key,source[key]]));

export function gatedDeltaProjectionDimensions(layout) {
  const {hiddenSize:H, intermediateSize:M, keyHeads, valueHeads, keyDim, valueDim} = layout;
  const valueWidth = valueHeads*valueDim;
  return {qkv:[H,2*keyHeads*keyDim+valueWidth], z:[H,valueWidth], a:[H,valueHeads], b:[H,valueHeads],
    out:[valueWidth,H], gate:[H,M], up:[H,M], down:[M,H]};
}

// A forward call borrows its inputs and owns one retained copy of each handle
// until backward or disposal. Both carried states are differentiable.
export function createQwenGatedDeltaLayer(jax, layout, adapters, {implementation='packed-affine4'} = {}) {
  const {hiddenSize:H, intermediateSize:M, keyHeads:KH, valueHeads:VH, keyDim:K, valueDim:V, convKernel:W, epsilon} = layout;
  if (![H,M,KH,VH,K,V,W].every(x => Number.isSafeInteger(x) && x > 0) || W < 2 || VH % KH
      || !Number.isFinite(epsilon) || epsilon <= 0) throw new Error('invalid Qwen gated-delta layout');
  const np = jax.numpy;
  const dimensions = gatedDeltaProjectionDimensions(layout);
  const kw = KH*K, channels = dimensions.qkv[1];
  const projections = Object.fromEntries(Object.entries(dimensions).map(([name,[columns,rows]]) => [
    name, createQ4LoraProjection({...adapters[name],columns,rows},{implementation,runtime:jax}),
  ]));
  const silu = value => value.ref.mul(jax.nn.sigmoid(value));
  function rms(x, weight) {
    const denom = np.sqrt(np.square(x.ref).mean(-1,{keepdims:true}).add(epsilon));
    return x.div(denom).mul(weight);
  }
  const stage = (fn,...args) => runQwenLayerStage(jax,fn,...args);
  const dot = (value, seed) => value.mul(seed).sum();

  return async function forward(hidden, carry, factors, base, {blockSize}) {
    const [batch,tokens] = hidden.shape;
    if (!batch || !tokens || !Number.isSafeInteger(blockSize) || blockSize < 1) throw new Error('invalid gated-delta input or block size');
    const hiddenShape = [batch,tokens,H], historyShape = [batch,W-1,channels], stateShape = [batch,VH,K,V];
    const device = hidden.device;
    function check(name,array,shape,dtype = jax.DType.Float32) {
      if (array?.shape?.length !== shape.length || shape.some((size,i)=>array.shape[i] !== size)
          || array.dtype !== dtype || array.device !== device) throw new Error('invalid Qwen gated-delta '+name);
    }
    check('hidden',hidden,hiddenShape);
    check('history',carry?.history,historyShape);
    check('state',carry?.state,stateShape);
    for (const [name,shape] of Object.entries({
      inputNorm:[H],postNorm:[H],deltaNorm:[V],conv:[channels,W],aLog:[VH],dtBias:[VH],
    })) check(name,base?.[name],shape);
    for (const [name,[columns,rows]] of Object.entries(dimensions)) {
      const {rank,groupSize=64} = adapters[name];
      check(name+'.a',factors?.[name]?.a,[rank,columns]);
      check(name+'.b',factors?.[name]?.b,[rows,rank]);
      check(name+'.packed',base.projections?.[name]?.packed,[rows,columns/8],jax.DType.Uint32);
      for (const field of ['scales','biases']) check(name+'.'+field,base.projections?.[name]?.[field],[rows,columns/groupSize]);
    }
    const project = (name,x,p,weights) => projections[name](
      {input:x.reshape([batch*tokens,dimensions[name][0]]),...p[name]},weights[name],
    ).reshape([batch,tokens,dimensions[name][1]]);
    function prepare(p,weights) {
      const normalized = rms(p.hidden,weights.inputNorm);
      const mixed = project('qkv',normalized.ref,p.factors,weights.projections);
      const z = project('z',normalized.ref,p.factors,weights.projections).reshape([batch,tokens,VH,V]);
      const a = project('a',normalized.ref,p.factors,weights.projections);
      const beta = jax.nn.sigmoid(project('b',normalized,p.factors,weights.projections));
      const joined = np.concatenate([p.history,mixed],1);
      const conv = Array.from({length:W},(_,tap)=>joined.ref.slice([],[tap,tap+tokens],[])
        .mul(weights.conv.ref.slice([],tap)));
      weights.conv.dispose();
      const convolved = silu(conv.reduce((acc,term)=>acc.add(term)));
      const history = joined.slice([],[tokens,tokens+W-1],[]);
      const q = np.repeat(rms(convolved.ref.slice([],[],[0,kw]).reshape([batch,tokens,KH,K]),1/K),VH/KH,2);
      const k = np.repeat(rms(convolved.ref.slice([],[],[kw,2*kw]).reshape([batch,tokens,KH,K]),1/Math.sqrt(K)),VH/KH,2);
      const v = convolved.slice([],[],[2*kw,channels]).reshape([batch,tokens,VH,V]);
      const logDecay = np.exp(weights.aLog).neg().mul(jax.nn.softplus(a.add(weights.dtBias)));
      return {sequence:{q,k,v,logDecay,beta},z,history};
    }
    function finish(p,weights) {
      const gated = rms(p.recurrent,weights.deltaNorm).mul(silu(p.z)).reshape([batch,tokens,VH*V]);
      const residual = p.hidden.add(project('out',gated,p.factors,weights.projections));
      const n = rms(residual.ref,weights.postNorm);
      const ff = silu(project('gate',n.ref,p.factors,weights.projections))
        .mul(project('up',n,p.factors,weights.projections));
      return residual.add(project('down',ff,p.factors,weights.projections));
    }

    const retained = [];
    const own = array => { retained.push(array); return array; };
    const retain = tree => jax.tree.map(array=>own(array.ref),tree);
    let early, late, preBase, postBase, prepared, recurrence, output;
    const release = () => {
      recurrence?.dispose();
      jax.tree.dispose([retained,prepared,recurrence?.output,recurrence?.state]);
    };
    try {
      early = retain({hidden,history:carry.history,factors:pick(factors,preProjections)});
      preBase = retain({...pick(base,['inputNorm','conv','aLog','dtBias']),projections:pick(base.projections,preProjections)});
      postBase = retain({...pick(base,['postNorm','deltaNorm']),projections:pick(base.projections,postProjections)});
      const postFactors = retain(pick(factors,postProjections));
      prepared = await stage(prepare,early,preBase);
      recurrence = await checkpointedGatedDelta(jax,{...prepared.sequence,state:carry.state},{blockSize});
      late = {hidden:early.hidden,factors:postFactors,recurrent:recurrence.output,z:prepared.z};
      output = await stage(finish,late,postBase);
    } catch (error) {
      release();
      throw error;
    }

    let open = true;
    return {
      output:{hidden:output,history:prepared.history.ref,state:recurrence.state.ref},
      blocks:recurrence.blocks,
      checkpointBytes:recurrence.checkpointBytes,
      async backward(seed) {
        if (!open) throw new Error('gated-delta layer inputs released');
        check('hidden cotangent',seed?.hidden,hiddenShape);
        check('history cotangent',seed?.history,historyShape);
        check('state cotangent',seed?.state,stateShape);
        open = false;
        let post, seq, pre, gradients;
        try {
          post = await stage(jax.grad((p,weights,ct)=>dot(finish(p,weights),ct)),late,postBase,seed.hidden);
          seq = await recurrence.backward({output:post.recurrent,state:seed.state});
          const preGrad = jax.grad((p,weights,ct)=>{
            const inputs = prepare(p,weights);
            const contributions = Object.keys(inputs.sequence).map(name=>dot(inputs.sequence[name],ct.sequence[name]));
            return dot(inputs.z,ct.z).add(dot(inputs.history,ct.history)).add(contributions.reduce((acc,term)=>acc.add(term)));
          });
          pre = await stage(preGrad,early,preBase,{sequence:pick(seq,['q','k','v','logDecay','beta']),z:post.z,history:seed.history});
          gradients = {hidden:pre.hidden.ref.add(post.hidden.ref),history:pre.history.ref,state:seq.state.ref,
            factors:jax.tree.ref({...pre.factors,...post.factors})};
          await jax.blockUntilReady(gradients);
          return gradients;
        } catch (error) {
          jax.tree.dispose(gradients);
          throw error;
        } finally {
          jax.tree.dispose([post,seq,pre]);
          release();
        }
      },
      dispose() {
        if (open) { open = false; release(); }
      },
    };
  };
}

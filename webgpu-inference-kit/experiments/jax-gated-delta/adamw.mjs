// Pure JAX step for matching trees of adapter parameters, moments and gradients.
// Trace inside jit; c1 and c2 are the scalar bias corrections for this update.
export function adamWTreeUpdate(jax, params, m, v, gradients, c1, c2, options) {
  const {tree, numpy: np} = jax;
  const [weights, shape] = tree.flatten(params);
  const [first, second, grads] = [m, v, gradients].map(value => {
    const [leaves, structure] = tree.flatten(value);
    if (!shape.equals(structure)) throw new Error('AdamW parameter tree mismatch');
    return leaves;
  });
  const next = [], nextM = [], nextV = [];
  const {beta1, beta2, learningRate, weightDecay, epsilon} = options;
  for (const [i, weight] of weights.entries()) {
    for (const leaf of [first[i], second[i], grads[i]]) {
      if (leaf.shape.length !== weight.shape.length || leaf.shape.some((n,j) => n !== weight.shape[j])) {
        throw new Error('AdamW parameter shape mismatch');
      }
    }
    const mm = first[i].mul(beta1).add(grads[i].ref.mul(1-beta1));
    const vv = second[i].mul(beta2).add(np.square(grads[i]).mul(1-beta2));
    const delta = mm.ref.div(c1.ref).div(np.sqrt(vv.ref.div(c2.ref)).add(epsilon)).mul(learningRate);
    next.push(weight.mul(1-learningRate*weightDecay).sub(delta));
    nextM.push(mm);
    nextV.push(vv);
  }
  c1.dispose();
  c2.dispose();
  return {params: tree.unflatten(shape,next), m: tree.unflatten(shape,nextM), v: tree.unflatten(shape,nextV)};
}

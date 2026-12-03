import {runQwenLayerStage} from './qwen-layer-stage.mjs';
import {vocabularyLossAndGradient} from './qwen-vocabulary-loss.mjs';

// Borrow the final block output and decoded frozen RMS weight. Labels align
// to the next token at each flattened batch/sequence position; -100 masks it.
export async function qwenOutputLossAndGradient(jax, hidden, weight, epsilon, labels, options) {
  const {numpy: np, DType} = jax;
  const [batch,tokens,width] = hidden.shape;
  if (hidden.shape.length !== 3 || !batch || !tokens || !width ||
      hidden.dtype !== DType.Float32 || weight.dtype !== DType.Float32 || hidden.device !== weight.device ||
      weight.shape.length !== 1 || weight.shape[0] !== width || !Number.isFinite(epsilon) || epsilon <= 0) {
    throw new Error('invalid Qwen output normalization');
  }
  const normalize = (input, scale) => {
    const rms = np.sqrt(np.square(input.ref).mean(-1,{keepdims:true}).add(epsilon));
    return input.mul(scale).div(rms).reshape([batch*tokens,width]);
  };
  const normalized = await runQwenLayerStage(jax,normalize,hidden,weight);
  let head;
  try {
    head = await vocabularyLossAndGradient(jax,normalized,labels,options);
    const backward = jax.grad((input,scale,seed) => normalize(input,scale).mul(seed).sum());
    const hiddenGradient = await runQwenLayerStage(jax,backward,hidden,weight,head.hiddenGradient);
    return {loss:head.loss, supervisedTokens:head.supervisedTokens, hiddenGradient};
  } finally {
    normalized.dispose();
    head?.hiddenGradient.dispose();
  }
}

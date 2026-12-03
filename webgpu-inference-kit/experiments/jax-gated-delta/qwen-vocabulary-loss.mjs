import {runQwenLayerStage} from './qwen-layer-stage.mjs';

// hidden is borrowed. loadTile transfers one frozen weight tile to this call;
// project consumes its inputs and returns that tile's logits. The result owns
// hiddenGradient. Masked labels are -100, and the mean covers supervised rows.
export async function vocabularyLossAndGradient(jax, hidden, labels, {vocabSize, tileRows, loadTile, project}) {
  const {numpy: np} = jax;
  const {device} = hidden;
  const [tokens, width] = hidden.shape;
  if (hidden.shape.length !== 2 || !tokens || !width || hidden.dtype !== jax.DType.Float32 ||
      labels.length !== tokens || !Number.isSafeInteger(vocabSize) || vocabSize < 1 || vocabSize > 0x7fffffff ||
      !Number.isSafeInteger(tileRows) || tileRows < 1) {
    throw new Error('invalid vocabulary loss shape or tile size');
  }

  let supervisedTokens = 0;
  for (const label of labels) {
    if (label === -100) continue;
    if (!Number.isInteger(label) || label < 0 || label >= vocabSize) {
      throw new Error('label outside the vocabulary');
    }
    supervisedTokens++;
  }
  if (!supervisedTokens) throw new Error('vocabulary loss needs a supervised token');

  let target, active, hiddenGradient;
  let partition = {};
  const stage = (fn, ...args) => runQwenLayerStage(jax, fn, ...args);
  const columns = (start, end) => np.arange(start, end, 1, {device});
  const keepdims = {keepdims: true};

  function logits(input, tile, count) {
    const scores = project(input, tile);
    if (scores.shape.length !== 2 || scores.shape[0] !== tokens || scores.shape[1] !== count ||
        scores.dtype !== jax.DType.Float32) {
      scores.dispose();
      throw new Error('invalid vocabulary projection output');
    }
    return scores;
  }

  try {
    target = np.array(Array.from(labels, label => [label]), {dtype: np.int32, device});
    active = np.array(Array.from(labels, label => [label === -100 ? 0 : 1 / supervisedTokens]),
      {dtype: np.float32, device});
    partition.maximum = np.full([tokens, 1], -Infinity, {device});
    partition.sum = np.zeros([tokens, 1], {device});
    partition.selected = np.zeros([tokens, 1], {device});
    for (let start = 0; start < vocabSize; start += tileRows) {
      const end = Math.min(start + tileRows, vocabSize);
      const tile = await loadTile(start, end);
      try {
        const next = await stage((input, weights, labels, previous) => {
          const scores = logits(input, weights, end - start);
          const selected = np.where(np.equal(labels, columns(start, end)), scores.ref, 0).sum(1, keepdims);
          const tileMax = scores.ref.max(1, keepdims);
          const maximum = np.maximum(previous.maximum.ref, tileMax);
          const sum = np.exp(scores.sub(maximum.ref)).sum(1, keepdims);
          return {
            maximum,
            sum: sum.add(previous.sum.mul(np.exp(previous.maximum.sub(maximum.ref)))),
            selected: selected.add(previous.selected),
          };
        }, hidden, tile, target, partition);
        jax.tree.dispose(partition);
        partition = next;
      } finally {
        jax.tree.dispose(tile);
      }
    }

    const lossValue = await stage((stats, mask) => stats.maximum.sub(stats.selected).add(np.log(stats.sum)).mul(mask).sum(),
      partition, active);
    let loss;
    try {
      [loss] = await lossValue.ref.data();
    } finally {
      lossValue.dispose();
    }
    if (!Number.isFinite(loss)) throw new Error('non-finite vocabulary loss');
    hiddenGradient = np.zeros(hidden.shape, {device});

    for (let start = 0; start < vocabSize; start += tileRows) {
      const end = Math.min(start + tileRows, vocabSize);
      const tile = await loadTile(start, end);
      try {
        const next = await stage((input, weights, labels, stats, mask, accumulated) => {
          const [scores, pullback] = jax.vjp(x => logits(x, weights, end - start), [input]);
          try {
            const probability = np.exp(scores.sub(stats.maximum)).div(stats.sum);
            stats.selected.dispose();
            const cotangent = probability.sub(np.equal(labels, columns(start, end)).astype(np.float32)).mul(mask);
            const [gradient] = pullback(cotangent);
            return accumulated.add(gradient);
          } finally {
            pullback.dispose();
          }
        }, hidden, tile, target, partition, active, hiddenGradient);
        jax.tree.dispose(hiddenGradient);
        hiddenGradient = next;
      } finally {
        jax.tree.dispose(tile);
      }
    }
    return {loss, supervisedTokens, hiddenGradient: hiddenGradient.ref};
  } finally {
    jax.tree.dispose([target, active, partition, hiddenGradient]);
  }
}

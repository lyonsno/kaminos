import assert from 'node:assert/strict';
import test from 'node:test';
import * as jax from '@jax-js/jax';

test('tiles produce the global masked cross-entropy and frozen-head input gradient', async () => {
  const {vocabularyLossAndGradient} = await import('./qwen-vocabulary-loss.mjs');
  await jax.init();
  const {numpy: np} = jax;
  const hiddenRows = [[1.25, -0.5], [100, -100], [-30, 110]];
  const weights = [[1, 0.5], [-1, 3], [2, 1], [0.25, 0.125], [-0.5, -1]];
  const labels = [4, -100, 2];
  const hidden = np.array(hiddenRows);
  const expectedGradient = [];
  let expectedLoss = 0;

  for (const [i, row] of hiddenRows.entries()) {
    if (labels[i] === -100) {
      expectedGradient.push(0, 0);
      continue;
    }
    const scores = weights.map(([a, b]) => a * row[0] + b * row[1]);
    const maximum = Math.max(...scores);
    const exps = scores.map(score => Math.exp(score - maximum));
    const sum = exps.reduce((a, b) => a + b);
    expectedLoss += (maximum - scores[labels[i]] + Math.log(sum)) / 2;
    for (let k = 0; k < row.length; k++) {
      const mean = weights.reduce((total, w, v) => total + w[k] * exps[v] / sum, 0);
      expectedGradient.push((mean - weights[labels[i]][k]) / 2);
    }
  }

  try {
    for (const tileRows of [2, 3, 5]) {
      const requests = [];
      const result = await vocabularyLossAndGradient(jax, hidden, labels, {
        vocabSize: weights.length,
        tileRows,
        loadTile(start, end) {
          requests.push([start, end]);
          return np.array(weights.slice(start, end));
        },
        project(input, rows) {
          return np.matmul(input, rows.transpose());
        },
      });
      try {
        assert.equal(result.supervisedTokens, 2);
        assert.ok(Math.abs(result.loss - expectedLoss) < 1e-5);
        for (const [i, value] of (await result.hiddenGradient.ref.data()).entries()) {
          assert.ok(Math.abs(value - expectedGradient[i]) < 1e-5, 'gradient element ' + i);
        }
        const tiles = Array.from({length: Math.ceil(weights.length / tileRows)}, (_, i) => [
          i * tileRows, Math.min((i + 1) * tileRows, weights.length),
        ]);
        assert.deepEqual(requests, [...tiles, ...tiles]);
        assert.equal(hidden.refCount, 1);
      } finally {
        result.hiddenGradient.dispose();
      }
    }
  } finally {
    hidden.dispose();
  }
});

test('rejects bad labels before loading tiles and releases loaded weights when projection fails', async () => {
  const {vocabularyLossAndGradient} = await import('./qwen-vocabulary-loss.mjs');
  const {numpy: np} = jax;
  const hidden = np.array([[1, -1]]);
  const correct = np.array([[2, -1], [3, 1]]);
  const wrong = np.array([[1, 3]]);
  const loaded = [];
  const options = {
    vocabSize: 4,
    tileRows: 2,
    loadTile(start) {
      const tile = start === 0 ? correct : wrong;
      loaded.push(tile);
      return tile.ref;
    },
    project: (input, tile) => np.matmul(input, tile.transpose()),
  };
  try {
    await assert.rejects(vocabularyLossAndGradient(jax, hidden, [4], options), /label outside the vocabulary/);
    await assert.rejects(vocabularyLossAndGradient(jax, hidden, [-100], options), /needs a supervised token/);
    assert.deepEqual(loaded, []);
    await assert.rejects(vocabularyLossAndGradient(jax, hidden, [0], options), /invalid vocabulary projection output/);
    assert.deepEqual(loaded, [correct, wrong]);
    for (const array of [hidden, correct, wrong]) assert.equal(array.refCount, 1);
  } finally {
    jax.tree.dispose([hidden, correct, wrong]);
  }
});

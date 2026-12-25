// kaminos-test: node
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { movingSupportSourceIdentity } from '../tools/hill-moving-support-consumer-witness.mjs';

test('the moving support witness resolves the pinned handoff and the separately developed consumer core', () => {
  const sources = movingSupportSourceIdentity();
  // These are the Git blobs at f8e1f6db, before the root files moved to src/.
  assert.equal(sources.effectiveHandoffBlobSha, '04216e02bd0bcdf74719b9ecfdafcf86fecda277');
  assert.equal(sources.baseBigPapaCoreBlobSha, 'efa111d70faacf8129a505bd1f61ada535cd7298');
  assert.match(sources.composedConsumerCoreBlobSha, /^[0-9a-f]{40}$/);
  assert.notEqual(sources.composedConsumerCoreBlobSha, sources.baseBigPapaCoreBlobSha);
});

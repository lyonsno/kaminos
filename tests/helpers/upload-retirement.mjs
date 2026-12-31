import assert from 'node:assert/strict';

// A borrowed device must keep the upload alive until a real covering fence settles.
export async function checkUploadRetirement(device, create, checkReleased) {
  for (const mode of ['missing', 'malformed', 'throw', 'reject', 'destroy-during-cleanup']) {
    const dev = device();
    let n = 0, retirement;
    const lazy = mode === 'destroy-during-cleanup';
    const app = lazy ? await create(dev, false) : null;
    dev.queue.onSubmittedWorkDone = () => {
      if (++n === 1) return Promise.reject(Error('upload failed'));
      if (n !== 2 || mode === 'missing') return undefined;
      if (mode === 'throw') throw Error('cleanup failed');
      if (mode === 'malformed') return { then: 1 };
      if (!lazy) return Promise.reject(Error('cleanup failed'));
      retirement = assert.rejects(app.destroy(), { gpuRouteHeld: true });
      return Promise.resolve();
    };
    let retry;
    if (lazy) {
      await assert.rejects(app.load());
      assert.ok(retirement);
      await retirement;
      retry = app.destroy;
    } else {
      const error = await create(dev, true).catch(e => e);
      assert.equal(error.gpuRouteHeld, true, mode);
      retry = error.retryCleanup;
    }
    checkReleased(dev, false, mode);
    dev.queue.onSubmittedWorkDone = async () => {};
    await retry();
    checkReleased(dev, true, mode);
    assert.equal(dev.destroyed, 0);
  }
}

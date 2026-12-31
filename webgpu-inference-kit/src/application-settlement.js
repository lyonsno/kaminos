// One admission, two lifetimes: settle the model inside the job, then drain
// the outer route. Queue receipts carry only name/message, not the hold.
export function createApplicationSettlement({ session, settle, message, onFatal }) {
  const errors = [];
  let heldError;
  function hold() {
    heldError = Object.assign(new AggregateError(errors, message), { gpuRouteHeld: true });
    onFatal(heldError);
    throw heldError;
  }

  async function finish(run, failure) {
    if (!run.frames) return;
    try { await run.control?.close(); } catch (error) { errors.push(error); }
    run.control = null;
    try { await settle?.(); } catch (error) { errors.push(error); }
    // Unregistering can destroy runtime buffers. Neither it nor the host's
    // frame handback is safe while GPU work is outstanding.
    if (!errors.length) {
      try {
        if (run.modelRoute) session.unregisterRoute(run.modelRoute.routeId);
        await run.frames.finish();
      } catch (error) { errors.push(error); }
    }
    if (errors.length) {
      if (failure) errors.unshift(failure);
      hold();
    }
  }

  async function drain(admission) {
    try { await admission.drain(); session.unregisterRoute(admission.routeId); }
    catch (error) { errors.push(error); hold(); }
  }

  return { finish, drain, get error() { return heldError; } };
}

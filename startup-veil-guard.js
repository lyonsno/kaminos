// Classic head script: startup feedback must not wait for the module graph,
// runtime configuration, or a GPU device. UI delay is timer scheduling delay,
// not GPU duration or rendered-frame throughput.
(function () {
  var STARTING = 'kaminos-starting';
  var FAILED = 'kaminos-startup-failed';
  var now = function () { return window.performance ? window.performance.now() : Date.now(); };
  var began = now(), phaseAt = began, lastPulse = began, ended = null;
  var phase = 'Loading application modules', status = 'starting';
  var lastDelay = null, maxDelay = 0, pulseTimer, watchdog;
  var phases = [{phase: phase, atMs: 0}];
  function starting() {
    return !!(document.body && document.body.classList.contains(STARTING));
  }
  function awaitingStartup() {
    return status === 'revealed' || (status === 'starting' && starting());
  }
  function read() {
    var at = ended === null ? now() : ended;
    return {schema: 'kaminos.startup.v1', status: status, phase: phase,
      elapsedMs: at - began, phaseElapsedMs: at - phaseAt,
      lastUiDelayMs: lastDelay, maxUiDelayMs: maxDelay,
      phases: phases.map(function (row) { return {phase: row.phase, atMs: row.atMs}; })};
  }
  function render() {
    var state = read();
    var phaseNode = document.getElementById('kaminos-startup-phase');
    var elapsedNode = document.getElementById('kaminos-startup-elapsed');
    var delayNode = document.getElementById('kaminos-startup-delay');
    if (phaseNode) phaseNode.textContent = phase;
    if (elapsedNode) elapsedNode.textContent = Math.round(state.elapsedMs) + ' ms elapsed · ' + Math.round(state.phaseElapsedMs) + ' ms in this stage';
    if (delayNode) delayNode.textContent = lastDelay === null ? 'UI scheduling: awaiting first sample' : 'UI scheduling delay: ' + Math.round(lastDelay) + ' ms · peak ' + Math.round(maxDelay) + ' ms';
  }
  function finish(nextStatus) {
    if (status !== 'starting' && status !== 'revealed') return;
    var at = now();
    if (status === 'starting') {
      // A synchronous stall can finish startup before its overdue timer runs.
      var overdue = Math.max(0, at - lastPulse - 250);
      if (overdue > 0) { lastDelay = overdue; maxDelay = Math.max(maxDelay, overdue); }
      window.clearTimeout(pulseTimer); window.clearTimeout(watchdog);
    }
    // Revealing the page stops the UI heartbeat, but startup is still in progress.
    status = nextStatus; ended = nextStatus === 'revealed' ? null : at;
  }
  window.kaminosStartup = {
    read: read,
    phase: function (label) {
      if ((status !== 'starting' && status !== 'revealed') || phase === label) return;
      phase = label; phaseAt = now(); phases.push({phase: phase, atMs: phaseAt - began});
      if (status === 'starting') render();
    },
    finish: finish,
  };
  function pulse() {
    if (status !== 'starting') return;
    if (document.body && !starting()) { finish('workspace-visible'); return; }
    var at = now(); lastDelay = Math.max(0, at - lastPulse - 250); maxDelay = Math.max(maxDelay, lastDelay); lastPulse = at;
    render(); pulseTimer = window.setTimeout(pulse, 250);
  }
  pulseTimer = window.setTimeout(pulse, 250);
  document.addEventListener('DOMContentLoaded', render, {once: true});
  function lift(failed) {
    if (!document.body) return;
    finish(failed ? 'failed' : 'revealed');
    if (failed) document.body.classList.add(FAILED);
    document.body.classList.remove(STARTING);
    var veil = document.getElementById('kaminos-startup-veil');
    if (veil) veil.remove();
  }
  window.addEventListener('error', function (event) {
    var target = event && event.target;
    var scriptFailure = !!(event && event.message) || !!(target && target.tagName === 'SCRIPT');
    if (scriptFailure && awaitingStartup()) lift(true);
  }, true);
  window.addEventListener('unhandledrejection', function () {
    if (awaitingStartup()) lift(true);
  });
  watchdog = window.setTimeout(function () {
    if (!starting() || status !== 'starting') return;
    var veil = document.getElementById('kaminos-startup-veil');
    if (!veil) return;
    var button = document.createElement('button');
    button.textContent = 'Show the page';
    button.addEventListener('click', function () { lift(false); });
    (document.getElementById('kaminos-startup-actions') || veil).append(button);
    veil.style.pointerEvents = 'auto';
  }, 20000);
  try {
    window.__kaminosEarlyRuntimeConfig = window.fetch('/api/runtime-config?startup=1', { cache: 'no-store' });
    // The worker page may never adopt this speculative request. Keep the
    // original rejection for any consumer without failing unrelated startup.
    window.__kaminosEarlyRuntimeConfig.catch(function () {});
  } catch (error) {
    window.__kaminosEarlyRuntimeConfig = null;
  }
  // Start consuming the scene body alongside the module graph. Let the
  // worker decode its own scene. The ordinary page still consumes text.
  var sceneFile = window.location && new window.URLSearchParams(window.location.hash.slice(1)).get('scene');
  if (sceneFile) {
    var worker = new window.URLSearchParams(window.location.search).get('scene_worker') === '1';
    var body;
    try {
      body = window.fetch('/api/read?root=scenes&path=' + encodeURIComponent(sceneFile) + '&raw=1', {cache:'no-store'}).then(function (response) {
        if (!response.ok) throw new Error('Scene unavailable: ' + sceneFile);
        return worker ? response.blob() : response.text();
      });
    } catch (error) { body = Promise.reject(error); }
    body.catch(function () {}); // Admission observes the same refusal after modules arrive.
    if (worker) window.__kaminosEarlySceneBlob = {filename:sceneFile,body:body};
    else window.__kaminosEarlySceneText = {filename:sceneFile,text:body};
  }
})();

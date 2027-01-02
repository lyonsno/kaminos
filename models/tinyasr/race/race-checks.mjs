// What a race arm and its clip results must show before their timings count as evidence.
// Each function returns a list of problems; an empty list admits the result.

// requested: { backend: 'webgpu' | 'wasm', threads?, beam? } from the arm's definition; route: what the page reported.
export function routeProblems(requested, route) {
  const problems = [];
  if (!route) return ['the page reported no route'];
  if (route.backend !== requested.backend) problems.push(`requested backend ${requested.backend}, effective ${route.backend}`);
  if (requested.backend === 'webgpu') {
    if (route.fallbackAdapter !== false) problems.push('WebGPU ran on a fallback (software) adapter or did not say');
    if (!route.vendor) problems.push('the WebGPU adapter did not identify its vendor');
  }
  if (requested.backend === 'wasm') {
    if (route.threads !== requested.threads) problems.push(`requested ${requested.threads} threads, effective ${route.threads}`);
    if (route.beam !== requested.beam) problems.push(`requested beam ${requested.beam}, effective ${route.beam}`);
    if (requested.threads > 1 && route.crossOriginIsolated !== true) problems.push('threads were requested without cross-origin isolation');
  }
  return problems;
}

// result: { seconds, runs: [{ totalMs, text }] } from one clip; repeats: how many runs were asked for.
export function clipProblems(result, repeats) {
  const problems = [];
  if (!(result?.seconds > 0)) problems.push('no clip duration');
  const runs = result?.runs ?? [];
  if (runs.length !== repeats) problems.push(`asked for ${repeats} runs, got ${runs.length}`);
  if (runs.length < 2) problems.push('fewer than two runs, so there is no warm timing');
  for (const [i, run] of runs.entries()) {
    if (!(Number.isFinite(run.totalMs) && run.totalMs > 0)) problems.push(`run ${i} has no positive time`);
    if (typeof run.text !== 'string' || !run.text.trim()) problems.push(`run ${i} produced no text`);
  }
  if (new Set(runs.map(run => run.text)).size > 1) problems.push('the transcript changed between runs of the same clip');
  return problems;
}

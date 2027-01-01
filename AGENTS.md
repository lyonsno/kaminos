# Kaminos Agent Guidance

## Repository layout

Workbench modules, styles and worker entries live in `src/`. Standalone pages live in `pages/` and preset schemas in `schemas/`. Start the server with `python3 serve.py` at the root. Its helpers live in `server/`. Shell launchers live in `scripts/`. Node and Python command-line tools and witnesses live in `tools/`. Run a witness from the checkout root with `node tools/<name>.mjs`. Use this form when replaying a command recorded before the move. Experiments live in `experiments/` and tests in `tests/`.

## Start Visual Work In The Shared Workbench

For work understood by viewing, manipulating or comparing a scene over time,
use a Workbench experiment as its development and operator-facing surface.
Examples include simulation, materials, rendering, animation, interactive
geometry and generated-asset comparisons. Read
[`docs/workbench-common-main.md`](docs/workbench-common-main.md) first and inspect
the closest existing contribution. Extend a suitable experiment or add an
owner-authored `*.experiment.mjs` in `experiments/`.

Compose with the existing scene, camera, inspector, controls and applicable
capture/recording tools. Feature modules own domain behavior and meaningful
operations; the experiment connects them to both human controls and agent calls.
The guide's executable material study supplies a small starting point.

Build friendly human-facing interactions around Kaminos objects, scene editing
and contextual tools by default. Put object properties in the relevant inspector,
use ordinary selection/placement and shared camera/playback controls, and expose
meaningful feature operations through the same agent-callable path. Keep the
visible UI focused on what the person is manipulating; avoid a panel of bespoke
buttons for every script step, fixed value or named test case.

Spatial manipulation of scene objects and their components belongs to the native editor. Domain features should make their objects participate in that editor. A separate experiment interface must not become the owner of selection and transforms merely because the feature introduced the object.

Fixtures are useful when a controlled setup is part of the experiment. Keep that
setup explicit and give its controls a clear purpose. When one-off machinery
reaches the operator, usually make the small extra investment that lets them
choose a target, adjust a meaningful parameter, navigate and repeat the action
without another code edit. Preserve those choices through the applicable shared
state/recording flow. Generalize the useful interaction, proportionately to the
work, rather than building a new framework or leaving fixture rails as the
human's only interface. See the guide's interaction guidance.

For straightforward asset inspection, use the existing asset viewer. For
authored scene changes, use the scene-authoring flow. Computational changes use
focused tests and their existing visual consumer where relevant. When task fit
is uncertain, ask the operator before choosing the development surface: describe
what needs to be observed or manipulated, recommend a route, and name the
uncertainty. Resolve ordinary API questions through source and current owners.
When a feature needs a shared capability that doesn't exist, add it with
tests. Contact the owner only when you change existing behavior they rely on,
or need something from them you can't do yourself; a tested change that
merges cleanly speaks for itself.

## Generated Part Authoring

The shared authored-carrier, generated-surface and shape-recovery work is mapped
in [`docs/generated-part-authoring.md`](docs/generated-part-authoring.md).
It locates existing registration, known-feature correction, body-appearance
return and Stockroom machinery, including exact branch status and the missing
compositions. It is an implementation map, not a claim that these stages are
already one integrated main-branch API.

## Physical Behavior And Fidelity

[Τύραννος: Noah, 2026-10-25, Codex thread
`01a166a3-d09d-74b0-8798-c59ff91ef6eb`.]

For physical phenomena in Kaminos, simulate the behavior by default and first
reuse existing simulation, material and transport machinery. Derive visible
change from that state. A procedural or time-driven substitute for physical
behavior is an explicit fidelity compromise to agree with the operator before
implementation, rather than an automatic prototype stage. When a faithful route
has appreciable computational cost, bring the concrete tradeoff and
recommendation to the operator. Material detail and rendering approximations may
express the physical state; they must not silently invent heating, combustion,
motion or material loss.

## Scene Lighting Default (SSGI)

Kaminos uses **SSGI (`mode: 'combined'` in `src/scene-gi.mjs` and `src/scene-gi-settings.mjs`)** by default, not standalone GTAO (`mode: 'gtao'` in `src/scene-ao-depth.mjs`). In `mode: 'combined'`, opaque scene geometry renders in two passes per frame: `SSGI opaque linear source` (`samples: 0`, exporting linear color, view normal, and cached `SceneSurfaceLighting` irradiance) and `SSGI material receiving` (`beauty`). When profiling or optimizing scene rendering, materials, or procedural geometry, target the default SSGI (`mode: 'combined'`) route rather than only standalone GTAO.

## Feature Branch Ancestry

Before editing on a feature branch, fetch `origin/main` and record the chosen
base ref, merge-base, and `git rev-list --left-right --count origin/main...HEAD`.
Branches based on an unmerged feature are valid when they need that dependency,
but name the dependency and owner and keep the branch visibly stacked. At the
first consumer-accepted smoke or implementation handoff, compare against the
current `origin/main` again and choose explicitly: port/land the owned slice on
current main, or carry the named stack with its integration owner and next
checkpoint. Recheck before adding another dependent slice. This catches a
branch that is becoming a second product line while its dependency remains
unintegrated.

## Installed model packages

Ordinary `python3 serve.py` resolves shared installations from
`~/.config/kaminos/models.json`; do not copy weight-path environment lists into
new worktree launchers. Register existing local packages with
`python3 server/model_installations.py register <model> --root <package>`. Inspect
`server/model_installations.py status` or `/api/runtime-config` for actual resolution
and availability. Explicit per-run model environment overrides still apply.
See [local model installations](docs/local-model-installations.md).

## Tests

WGSL behavior tests must execute production WGSL; new regex, substring or source-string assertions about shader behavior are prohibited. Start with [`docs/wgsl-testing/README.md`](docs/wgsl-testing/README.md) and the installed `node_modules/@kaminos/shader-herder/README.md`. Convert unchanged legacy checks incrementally. The shared pre-commit hook rejects covered direct source-text assertions from staged files. ESM shader imports and direct file reads are covered; CommonJS shader-module imports and indirect forms remain policy and review obligations.

Before a handoff, run the tests you touched with `npm test -- --only tests/a.mjs,tests/b.mjs`. Before landing, the full suite must report no new failures for the commit you land; the landing paragraph below says how to get that result. `npm test` may end with warnings, for example missing Python packages; they never fail the run and print their remedy. Declare the kind of each new test file on its first line, for example `// kaminos-test: node`, instead of editing the shared manifest. Prefer behavior tests over regular-expression assertions on `index.html` source. A test that needs the page's text gets it from `readPageSource()` in `tests/helpers/page-source.mjs` and does not read `index.html` itself. Agent browser runs stay within the live fire budget (at most 40 ray steps; live viewing uses 6 to 8 adaptive) unless the question needs the authored look; the scene witness enforces it. Details: `docs/testing.md`.

The runner gives tests a private HOME and refuses calls to tools that act on the machine (`gpu-greenroom`, `wezterm`, `claude` and the like), listing each attempt as a warning; a test that needs such a tool brings its own fake. Details: `docs/testing.md`.

Many worktrees link `node_modules` to one shared install. Never run `npm ci` or `npm install` through such a link or in the worktree it points to: it empties or changes the install for every linked worktree. For your own install, `unlink node_modules`, then `npm ci`.

For branches that touch the scene worker or its page controls, use `node tools/integrate-scene-worker.mjs --repo-root "$PWD" --rebase origin/main` after fetching. It regenerates the checked-in bundle from the combined sources. For a source conflict, stage the source resolutions and run the same helper with `--continue`. For stacks with merges, use `--stage` before committing the merge. See [worker integration](docs/landing.md#integrating-the-scene-worker).

Landing does not go through `node tools/land.mjs` for now, and main has no required check. The `tests` workflow runs on pushes to main and to lane branches (`cc/**`) as advisory only: it never fails, cancels or blocks anything, and every run posts one verdict notice. Trial (2026-10-17): the full suite no longer runs on the shared machine before landing. When landing is authorized, rebase on current `origin/main`, run the tests you touched locally, push the branch, and read that commit's run: `gh run list -R lyonsno/kaminos --workflow tests.yml --commit <sha>`, then `gh run view <id>` once it is completed. Land when its annotations show `tests clean: … new failures 0`, or `tests passed with warnings: … new failures 0` (read the warnings, all of them in the run's summary on GitHub if there are many; they never block). Compare them with the run for the main commit you rebased onto (`gh run list -R lyonsno/kaminos --workflow tests.yml --commit $(git merge-base HEAD origin/main)`): a warning your run shows and that one does not came from your change, so fix it before landing or say in the commit message why it stays; a commit that changes only its message (`git diff --quiet <sha you read> HEAD` succeeds) may land on the run you read. `tests not clean` lists failures to fix first. A run takes about 5–7 minutes: while it is in progress, wait. `tests no result: superseded` means a newer push replaced that commit; read the run for the tip you will land. Any other `tests no result`: re-run it once (`gh run rerun <id>`); if it still has none, or no run comes, run the full `npm test` locally at low parallelism (`npm test -- --parallel 2`), which must print `OK`. Then fast-forward main to that exact commit; if main moved meanwhile, rebase, push, and read the new commit's run. A CI gate returns only after a pilot shows lanes pass it without added overhead. Details: `docs/landing.md`.

## Retiring Surfaces

- The special Rim Light controls and startup singleton are removed. Create and edit lights as ordinary scene objects through Add → Light and the selected light inspector. Saved legacy rim lights convert to ordinary spot-light records on load.

Do not build on these; put new work where the successor lives.

- **The Pipeline tab and its graph** (dock, generator library, graph workbench, run shelf, `pipeline-ui-witness.mjs`) are removed. Generation UI belongs in the Generate tab. The server routes `/api/pipeline-manifest` and `/api/run-pipeline`, `pipelines/asset-pipelines.json`, `tools/pipeline-witness.mjs` and the `pipeline-runs` browse root stay so the Generate tab can host routes such as TRELLIS image-to-mesh; until it does, they are callable headlessly only.

## Fire Basins In Cooperative Inference Smokes

When using an exported fire basin with the WebGPU inference kit, read
`docs/basin-presets-for-inference-smokes.md`. It owns the import/mount recipe,
effective-look checks, and distinction between preset loading, shared-device
binding, and cooperative frame scheduling. Preserve the supplied basin instead
of substituting the generic fire route or a different renderer.

## Long-Running Smokes

- Treat agent wakeups as compute, not as a free process monitor. Do not put the
  model in a repeated short polling loop when the running job cannot benefit
  from intervention.
- Give each long-running smoke one durable supervisor. The smoke must write a
  terminal report on success or failure, including the failure phase and last
  trustworthy evidence when it exits before its primary artifact.
- Record requested and effective route, backend, model, kernel, and material
  configuration identity in the report whenever routing or fallback can alter
  the result. Missing, stale, partial, blank, fallback, or cached output must
  fail loud instead of looking authoritative.
- Prefer completion events and meaningful phase transitions over periodic
  model wakeups. A lightweight watcher may inspect process liveness and report
  state, but it should wake the owning agent only for terminal completion,
  failure, a phase transition that permits useful work, or a measured liveness
  anomaly.
- When event delivery is unavailable, choose a coarse recheck interval from
  observed phase duration and the earliest point where intervention could
  matter. Multi-minute GPU jobs should not produce ten-second or thirty-second
  model patrols merely to rediscover that they are still running.
- Continue independent work while the smoke runs when another safe slice is
  available. Do not recursively create polling shells, nested wait sessions,
  or status probes whose only result is another poll decision.
- Keep exhaustive parity and reference-oracle routes as offline acceptance
  gates. Interactive inference and operator workbenches should share the
  accepted runtime kernels while excluding CPU oracles, reference tensors, and
  proof-only readbacks from the serving path.

## Talking With The Person At The Page

Use Kaminos notes to discuss work with the person at the page. Resolve incoming
references and inspect their attached context; answer in the same thread. When
participating in a Workbench session, establish notes reachability through the
supported integration. See [docs/notes.md](docs/notes.md) for setup, delivery
behavior, and recovery.

# Build A Workbench Experiment

A Workbench experiment connects a feature's meaningful operations to a shared
working scene. People manipulate it through controls; agents invoke the same
operations and read their results. The feature keeps its own simulation,
animation, material or inference logic. Kaminos provides the surrounding place
to work: scene objects, camera, selection, lighting, inspector and frame loop.

## Choose A Starting Point

| Work | Start here |
| --- | --- |
| Tune, run or compare a visual/dynamic feature | Extend an existing experiment or contribute a discovered definition below |
| Inspect one image, mesh or splat | Open it through the ordinary asset viewer |
| Compose or edit an authored scene | [Scene operations](scene-authoring-operations.md) and [repeatable visual work](repeatable-visual-work.md) |
| Develop a computational kernel or backend | Focused tests and the existing visual consumer for the behavior being changed |

When the development surface is uncertain, describe the intended interaction to
the operator, recommend a route and ask which fits. Implementation questions go
to the relevant code and owner. Inspect the available host before planning an
extension; report a missing capability as the concrete operation your feature
needs. Domain modules can remain independently useful while the experiment
supplies their visible working context.

## Design For Interaction

Spatial manipulation of scene objects and their components belongs to the native editor. Domain features should make their objects participate in that editor. A separate experiment interface must not become the owner of selection and transforms merely because the feature introduced the object.

Start with what the person wants to do to an object or scene. Reuse selection,
placement, the relevant inspector, camera navigation and shared playback where
they fit. Present domain-specific controls in the context of their target, using
the same meaningful operations available to agents. Keep authored scene objects
on the ordinary editing and save path; an experiment's disposable setup has its
own explicit lifetime.

Prefer a selected emitter with editable rate and direction over separate
buttons for several hardcoded emissions. Prefer choosing a target and framing
it through camera controls over a row of named camera-pose buttons. A useful
preset can seed an editable setup; its initial values need not bound the
operator's exploration. Use familiar sliders, numeric fields, toggles and
selection tools for their corresponding values, with clear commands for actions.
Group controls by the work they support and expose details in context.

A controlled fixture is appropriate when fixed geometry, timing or inputs are
part of the question being tested. Make that role legible and preserve a
repeatable baseline. Most one-off machinery that reaches a human benefits from
a small amount of interaction design on the first pass: let them select the
relevant target, vary the meaningful settings, inspect the result and repeat
without asking for a code change. Retain edits through the applicable scene,
domain-state or recording service, and state the continuation actually supported.
Choose flexibility that serves the next useful interaction; a generic framework
is a separate investment.

## Bring a study into Workbench

**Material studies** opens a published example beside your working tab, using the Workbench UI of the pinned revision. A fresh example rebuilds the authored setup. It carries no later hand edits. Inside the working tab, **Paint** reopens its last panel on this browser origin. **Scored blue · teacher** visits the earlier scored-loop teacher in this tab with a return link to the interrupted panel. **Coastal basalt** starts at wave 8. Switching away saves the worked coast for **Resume coast** in this tab.

The reader uses `KAMINOS_MATERIAL_EXPERIMENTS` or `~/.config/kaminos/material-experiments.json`. Each item in `entries` has a stable lowercase `id`, a `title` and an oldest-first `snapshots` array. Each setup needs the full clean Git `revision`, the `experiment` ID, the complete saved `inputs` including the view, and any required existing local file read URLs in `assets`. Retain older setups. This branch only reads the catalogue and checks referenced files. It provides no asset installer.

Give each condition a short `label` such as “First peel · 0.89” or “Deeper peel · 0.95”. When all conditions have names, the picker respects the author’s order. Unnamed history opens latest first. Use `response` for the requested response and `tip` for one motion and the detail it reveals. Say what gets reconstructed. Edit these fields in place. A duplicate setup key is ambiguous.

To exercise the same setup headlessly, select an entry and key from `GET /api/material-experiments`, then `POST /api/material-experiments/open?id=<id>&key=<key>` to this Workbench. Open the returned `url` in the witness and confirm the experiment, source revision, camera and effective response with its own readout. The link starts a visit. Only the receiving experiment can report what actually loaded, including fallback. A verified capture requires checking that result separately.

## Showing where a material can be pulled

In Paint, open **Hand peel**. Slide along the gold seam before pressing. The bright spot marks the catch and the amber patch shows what will move with your hand at first. Try the corner, then the middle. A corner, a tear or a strip still stuck to the metal can narrow your grip. The hand has a fixed reach, so pressing harder or waiting longer has no effect. Your drag determines how the tear travels.

**Hide grips** clears the guide for inspection and leaves the pull available. The tab remembers this preference when session storage is available. Release a strip and look for the next catch along the torn edge.

For a new material, start with the author's grab test and the visible faces it applies to. In the [enamel example](../experiments/coating-peel/hand-grips.mjs), the same map supplies the pointer target and the extent of the guide. It asks the [solver](../experiments/coating-peel/hand-sheet.mjs) which loose paint each lip will carry. A nearby lip across a crack may move a different strip. Draw the entire initial hold on the current skin, including its back and sides. Some of that paint can only be lifted by starting at the edge. The experiment exposes the highlighted facet IDs in `read().grips.footprint` for comparison with the next grab.

The [experiment](../experiments/enamel-hand-peel.experiment.mjs) attaches the guide as a separate, depth-tested presentation. It follows the specimen and clears during the pull. Rebuild it from the material returned by release or restore. Check a first grab, a miss on the backing and another grab after a tear and reload. Pull the second time and verify that the patch under the pointer moves with the hand.

Let go of a shallow fold and watch it settle while the far end stays attached. Pull a strip farther sideways until it tears free. Hold still mid-pull. Only the grip stays fixed. The loose end can bend and a chip can drop onto the strip. Let go and both lose the support of your hand. The held strip drops onto the panel or the mat beneath its edge when you release it. Catch it where it lands. **Clear loose** removes only fully detached pieces. **Reseat** returns surviving paint to its original location and lets loose pieces settle there. Broken bonds and tears remain. **Fresh specimen** starts an undamaged panel.

The [sheet](../experiments/coating-peel/hand-sheet.mjs) records the connected paint at the instant you catch it. Travel from that pose drives fracture. One clock advances the rest of the sheet while you hold the grip. The short weathered edge resists changes in slope where it retains an original shortest path through intact seams to adhesive. A severed strip can turn freely. The [release solver](../experiments/coating-peel/hand-release.mjs) advances gravity, stretch, bending and friction in panel coordinates. It samples the finite bed, the mat and lower faces vertically. Try sliding a strip out from under a chip. Between frames the strip lifts the chip as a whole. The next gravity step lets the chip bend again. A chip that loses its support falls again. A separate grip leaves airborne pieces in flight. It can miss contact between moving pieces and self-contact in a folded lip.

Keep the experiment's complete `snapshotInputs()` when saving a panel. Pass it back as `inputs` on reopen. The [version 2 damage record](../experiments/coating-peel/hand-state.mjs) carries the pose, broken bonds, tears and removals. During a fall it also carries the moving facets, previous positions and step clock. A version 1 panel opens with the earlier rest reconstruction. In the experiment readout, `lastReleased` counts faces in the detached piece held at the last release. `detached` includes other detached fragments. `lastTaken` reports the number removed by clearing and returns to zero on release. Cursor position and guide visibility belong to the view.

## Authored water source controls

Select the water emitter to edit its pose, flow, aperture and launch speed in
the native inspector. `localLiquidEmitter.emissionEnabled` controls new emission
without changing the saved flow rate or removing water already in the scene.
Re-enabling uses the current settings; zero flow stays zero. Saved scenes retain
the switch; older sources without the field keep their existing behavior.
Before an experiment action consumes water properties entered in the inspector,
`await kaminosWaterSources.commitEdits()` accepts and validates pending native
drafts. Invalid drafts reject the action and remain available for correction.

## Run The Small Example

From the checkout, use an available port:

```sh
python3 serve.py 8095
```

Open `http://127.0.0.1:8095/?experiment=material-study&workspace=workbench`
in a WebGPU-capable browser. The experiment mounts a reference and candidate
sphere in the existing scene. Use **Frame comparison**, adjust **Candidate
roughness**, then orbit and change lighting through the ordinary inspector.
The reference stays at roughness 0.15. Source:
[`experiments/material-study.experiment.mjs`](../experiments/material-study.experiment.mjs).

The page exposes the same contribution to an attached agent browser:

```js
await page.waitForFunction(() => window.kaminosWorkbenchExperiments?.state().id === 'material-study');
const result = await page.evaluate(async () => {
  const experiments = window.kaminosWorkbenchExperiments;
  await experiments.invoke('frame');
  return experiments.invoke('setRoughness', 0.85);
});
```

`page` is the caller's existing Playwright page. This is a browser-side API;
terminal transport into an already-open operator tab composes separately.
The example adds no private renderer, camera or timer. Its operations emit into
the common recording channel when recording is mounted. Opening an experiment
alone supplies an interactive setup; capture/file retention is installed through
the existing investigation tools below.

## Contribute Your Feature

1. Copy the small definition to `experiments/<your-feature>.experiment.mjs` and
   choose a unique `id` and `title`. Add the adjacent `<your-feature>.experiment.json`
   containing `{"id":"your-feature","title":"Your feature"}` with the same values.
   The server reads that metadata without importing implementations; choosing an
   experiment imports its module and checks both values before calling its factory.
   Keep domain implementation in its own modules.
2. In `create({host, inputs, record})`, validate setup and await
   `host.scene.open()`. Attach owned Three objects with `session.attach(root,
   {owned: true, metadata})`, or load a GLB with `session.loadAsset({url})`.
   Register source identity and a useful label in metadata. Existing registered
   roots can be borrowed explicitly with `owned: false`.
   A feature-owned authored source uses the [scene record contribution](scene-record-domains.md)
   shared by native admission, history and document reconstruction.
3. Return `read`, `operations`, optional `mount`, and `dispose`. `read` describes
   actual state. Operations perform meaningful domain actions and record their
   effective values. `mount({root, document, invoke})` connects controls to those
   same operations. Dispose the session and any feature-owned subscriptions.
4. Refresh experiment discovery after adding files or editing metadata. Missing or
   malformed metadata and duplicate IDs appear as unavailable entries with source
   diagnostics; unrelated experiments remain usable. Fix the adjacent metadata and
   refresh to recover. The existing `/api/workbench-experiments` response retains
   `modules` for source inventory and adds `experiments` for the data-only catalogue.
   Each catalogue row has `moduleUrl` plus `id`/`title`, or a source-specific `error`.
   The entry's `list()` exposes those errors and `state().moduleUrl` identifies the
   running implementation even after a catalogue refresh. Reload after changing
   imported code. Open with `?experiment=<id>&experiment_inputs=<URL-encoded JSON>`.
   Reuse existing control grammar and ordinary scene/editor operations.
5. Exercise an actual control and the corresponding agent invocation. Inspect
   the resulting scene, then close/reopen to check your contribution's lifetime
   and supported reconstruction. Hand the operator the exercised setup and a
   short useful manipulation/question.

The example retains starting roughness through `experiment_inputs`; its slider
edits remain live state. To share an edited example setup, read its actual
roughness and pass that as inputs on reopening. General authored scene save,
domain reconstruction, and evolved simulation checkpoints each retain the state
their implementations support. Choose and state the continuation your feature
actually provides.

## Shared Tools And Extensions

- [Scene sessions](workbench-scene-session.md) scope registered objects and
  frame subscriptions within the existing application. App consumers await
  `host.scene.open()`. A frame's `deltaSeconds` is host presentation time;
  domain owners supply simulation clocks, hold and exact advance.
- [Investigation recording](investigation-recording.md) retains meaningful
  interventions, views and observation context. Record effective domain changes
  at the operation that performs them.
- [Owner investigation mount](owner-investigation-mount.md) supplies the Node
  capture/file writer and Capture/Finish lifetime. Reuse its installer and
  caller-owned output directory for a recorded handoff. Source-specific
  hold/present/reconstruction remains in the feature adapter.
- [Repeatable visual work](repeatable-visual-work.md) supplies ordinary authored
  scene edits, saved results and retained comparisons.
- [Notes](notes.md) carry the conversation about the work: a person leaves a
  note on a scene object for an agent by name, with the view, selection and
  served commit attached, and the answer comes back in the page's thread.
  Resolve the note's context and continue the investigation from that return;
  the notes guide owns registration, delivery and recovery.

Current main supplies the common scene/entry services described here. Specialized
Fluid hosts, numerical transport and sequence destinations have their own
consumer interfaces and integration revisions. Verify that the checkout you
serve contains the capability you choose. Extend the shared host through its
owner when a new feature needs an additional service; preserve the existing
working scene and ordinary editing behavior.

### Adding a host capability

The `host` an experiment receives is composed from the `*.host.mjs` files under
`src/workbench-host/`. To give experiments a new capability, add a file there;
leave `index.html` and the other capability files as they are. `serve.py` lists
the directory at `/api/workbench-host`, so there is no list to append to. A file
may add members to a group another file already provides (`scene`, `controls`,
`fire` and so on); two files providing the same member is refused when the page
composes the host.

A capability file is an ordinary module. It imports what it uses from `src/`.
Much of what the present capabilities use still lives in `index.html` and
cannot be imported, so a file may also name page bindings and reach them
through `page`:

```js
// src/workbench-host/scene-camera.host.mjs
import {live} from './contract.mjs';

export const group='scene';
export const needs=['camera'];   // the camera is still created in the page
export const members={camera:live('returns the live Three camera')};
export function install(page){return {camera:()=>page.camera};}
```

- Naming page bindings is a bridge to code that has not left the page yet, not
  the way capabilities are meant to get their dependencies. `needs` and
  `writes` are for names the page module itself declares; `needs` may also hold
  `window` and `document`. A name the page only imports is imported by the file
  that wants it, from the same place. When a region of the page becomes a
  module, the capabilities that named its bindings import from it instead and
  drop those names, so the bridge shrinks as the page does. The check below
  prints how many distinct page bindings are reached this way, and warns about
  a name in `needs` that the page only imports.
- `needs` names every page binding the file reads. `page.<name>` is the live
  binding, read at the moment of use; reading a name that is not in `needs`
  throws. A binding has to be declared at the top level of the page's module
  to be named.
- `writes` names the page bindings the file assigns, and is the exception: it
  replaces a page variable from outside the page. No capability file does it
  today. When a capability has to change something the page keeps, the code
  that owns it offers a function for that, and the file names the function in
  `needs` (`followFlameDomain` in `volume.host.mjs`). Such a function moves out
  of the page with its owner, and then the file imports it. A file that still
  needs `writes` says why in a comment beside the list. A binding the file both
  reads and assigns is named in both lists. A name the page imports cannot be
  assigned from here at all: only the module that exports it can change it.
- `members` declares each member the file provides, keyed by its path under the
  group (`'materials.create'`). The kinds are in
  `src/workbench-host/contract.mjs`: `mount` and `live` members are page-only
  and say why; an `operation` states its object handles, its revision and its
  disposal; a `snapshot` says what it returns. A member that returns live Three
  objects, a render context, callbacks or textures is page-only.
- `install(page)` returns the members. It runs once, when the Workbench entry is
  installed.

The declarations are a first classification by the shape of each member's
interface. They are not what a worker editor has agreed to implement, and
nothing reads them yet beyond checking that each says what its kind owes. A
member declared able to cross may still return its value synchronously, which
a worker editor could only answer asynchronously or from a copy it keeps; how
such reads are served is undecided. The worker editor at `?scene_worker=1`
builds its own smaller host in `src/scene-worker-page-entry.mjs`.

`node tools/workbench-host-check.mjs --repo-root "$PWD"` composes the host from
the checkout and reports, with exit status 1, a capability file that names a
page binding the page does not declare, cannot assign or cannot reach through
its `workbenchHostBinding` function; two files that provide one member; and an
experiment, a `src/` module or a test fixture that uses a `host` member nothing
provides. It reads consumers as parsed code: a group kept under another name
(`const {scene}=host`) is counted as handed on and its later uses are not
followed. `tests/workbench-host.test.mjs` runs the command on this checkout and
prints each finding as a warning, which does not fail the test run (see
[Warnings](testing.md#warnings)); it asserts the command's behaviour on small
checkouts that each hold one fault.

### Adding a step at the entry

What happens around the experiment entry — a listener for each change, a step
when the entry is wired, what is told when an experiment is mounted or
about to close, another answer for the owner controls' selected context, what
the first open is — is composed from the `*.wiring.mjs` files under
`src/workbench-wiring/`. To add a step, add a file there; leave
`installOwnerWorkbenchEntry` in `index.html` and the other wiring files as they
are. `serve.py` lists the directory at `/api/workbench-wiring`. A checkout with
no wiring files is an ordinary one.

```js
// src/workbench-wiring/closed-notice.wiring.mjs
export const needs=['setInfo'];           // the status line is still written by the page
export const hooks=['firstOpened','changed'];
export function install(page,entry){
  let opened=false;
  return {
    firstOpened({id}){opened=Boolean(id);},
    changed({id}){if(opened&&!id)page.setInfo('Experiment closed');opened=Boolean(id);},
  };
}
```

- `hooks` names the points the file takes part in, and `install(page, entry)`
  returns one function for each. It runs once, after the host is composed and
  before the experiment entry is installed. A file with no hooks is a step
  that runs then.
- `page` is what a capability file gets: `needs` and `writes` are the whole
  account of what the file takes from the page, and the same rule applies: a
  name the page only imports, an installer for instance, is imported here.
- `entry` holds `host`, `document`, `root` (where the entry is mounted),
  `location`, `history`, `experiments()` (the experiment entry's API, `null`
  until it is installed) and `open(id, inputs, context)`.
- Within one hook, files run in the order of their names. The check prints the
  order for every hook that more than one file takes.

| Hook | When, and what the answer does |
| --- | --- |
| `selectedBefore()`, `selectedAfter()` | Asked for the owner controls' selected context, before and after the page's own placement selection. The first answer that is not `null` or `undefined` is used; with none, the last one asked. |
| `allowFirstOpen()` | Return `false` to refuse the first open. Any file may. |
| `firstOpen({id, inputsText, open})` | Decides what the first open is. `id` and `inputsText` are what the address names (`id` is `null` when it names nothing) and `open()` opens that. One file only. |
| `firstOpened({id})` | After a first open that was allowed and did not fail. `id` is the experiment that is open, or `null`. |
| `firstOpenSettled({id, refused, error})` | When the first open is over, however it ended: made, refused by a file (`refused` is true) or failed (`error` is what was thrown, and is still thrown). |
| `address(change, {url, state})` | Before the address is rewritten for a change. Return `false` to refuse the rewrite. A file may edit `url` and put its own keys into `state`, which are added to `history.state`. |
| `changed(change, {rewritten})` | After it, whether or not the address was rewritten. |
| `mounted(experiment, context)` | An experiment was mounted and shown. `context` is the third argument `open` was given. |
| `beforeClose(experiment)` | Awaited before an open experiment is disposed, on close and on opening another. Throw to refuse the close: the experiment stays open and the call rejects with what was thrown. An open refused this way writes the reason to the status line; a close leaves that to whoever asked for it. |

Two decisions have one answer, and the rule for each is fixed:

- Any file may refuse an address rewrite. The other files are still asked and
  `changed` still runs, with `rewritten` false.
- Only one file may take `firstOpen`. Two is an error that names both, raised
  before any file is installed. Refusing the first open is `allowFirstOpen`,
  which any number of files may take alongside the one that decides it. A
  refusal wins: the file that decides the first open is then not asked. This
  rule was set on 2027-01-01 by the owner of the campaign that is breaking up
  the page; ask them if your feature needs it otherwise.

Two files may both take `selectedBefore`, or both `selectedAfter`, and only the
first answer that is set is used, so their names decide which is asked first.
The check warns about it. If that order is not the one wanted, rename a file; if
it is, the files' owners say so here.

Two files that put the same key into `state` are refused when the address is
next rewritten, with a message that names both and the key.

`installOwnerExperimentEntry` itself takes `onMounted(experiment, context)` and
`beforeClose(experiment)` beside `onChange`, so a shell that builds its own
entry can listen the same way.

`node tools/workbench-host-check.mjs --repo-root "$PWD"` also loads the wiring
files. It reports a file that does not load, names a hook the entry does not
have or leaves out `needs`, `hooks` or `install`; two files that claim the
first open; an entry of `needs` or `writes` that could not be a binding's name;
and a page binding a wiring file names that the page does not declare or cannot
assign. It also prints how many `window` names wiring files assign, counted as
`tools/page-debt.mjs` counts the page's own, so a name moved out of the page
into a wiring file is still seen. It does not install them, since installing a
wiring file does its work, so a file whose `install` returns different hooks
from the ones it declares is refused in the browser when the entry is wired,
and by a test of that file.

It also warns about a step kept in the entry function. The statements
`installOwnerWorkbenchEntry` has on main are listed in `ENTRY_STATEMENTS` in the
tool, and any other statement, and any parameter, is reported with the folder it
belongs in. This is what a branch sees after resolving a merge by keeping its
own side of the function. The warning never fails the check. It does not see a
step placed outside that function, one written into
`src/owner-experiment-entry.mjs`, or a statement of main's that was taken out.
To change the function itself, change the list with it.

## Application API

Owners use their own discovered `*.experiment.mjs` definition with the ordinary Kaminos scene, camera, selection and frame loop. `serve.py` discovers `experiments/` by default; `KAMINOS_EXPERIMENTS_DIR` selects a directory inside the served checkout. The common entry and retention modules remain the same modules used by the feature host. This main join supplies scene capabilities; numerical Fluid host capabilities remain separate.

`window.kaminosWorkbenchExperiments` supplies list/refresh/open/read/invoke/state/close. Refresh requests only catalogue metadata and proceeds independently of a pending activation or feature operation. It preserves the running experiment and its state. If refreshes overlap, the latest request owns the published catalogue; a discovery error keeps the last catalogue usable and is shown beside the chooser. `?experiment=<id>&experiment_inputs=<JSON>` opens a reproducible owner setup. A source-pose setup URL is distinct from a retained image/history investigation link. Adding files is discovered by Refresh; revising imported module code takes effect on page reload.

`create({host,inputs,record})` receives `host.controls.document`, the existing Modal number-drag installer, and `host.scene.open()`. Scene sessions provide loadAsset/attach/readView/setView/redraw/onFrame/dispose. They borrow the actual app scene and controls, preserve native placement by default, and release only their owned registrations. Frame callbacks receive `{timestampMs,deltaSeconds}` from the existing loop. Caller/domain owners supply source verification, playback, reconstruction and meaningful recording.

After restoring an actual loaded or attached root, call the explicit presentation operation:

```js
root.position.fromArray(recipe.position);
root.quaternion.fromArray(recipe.quaternion);
root.scale.fromArray(recipe.scale);
host.scene.refreshPresentation(asset);
```

`asset` is the current `{id,root,...}` registration receipt. The operation validates both registration ID and root identity, updates the root matrix, refreshes the existing transform inspector only when that same object is selected, and marks the app dirty. It returns `{id,transform,selectionMatched}`. It changes neither selection nor edit history, and the ordinary focused-input rule remains intact. Call once after restoration; normal `session.redraw()` remains the inexpensive playback operation. Diagnostic callers can use `window.kaminosWorkbenchRefreshPresentation(asset)` for the same operation.

Experiment controls occupy the shared left surface. Existing Selection/Scene, lighting and rendering controls are moved into the existing right inspector, preserving their nodes and handlers. Authoring and Workbench still use one scene and one set of controls. `window.kaminosWorkbenchSetInvestigation(node,{tool})` mounts an existing component; `window.kaminosMountInvestigationEntry(options)` mounts the shared addressable-entry presentation with a requested existing tool (default Assets). The existing common `mountInvestigation` supplies Node-side retention and lifetime; this join creates no recording service or backend.

## Environment parameter ownership

The accepted HDR environment recipe lives in `src/scene-environment-state.mjs`.
Per-map exposure, intensity, rotation and background grading are retained there;
map-background visibility is shared across map choices. Controls project and edit
that state through `src/scene-environment-controls.mjs`. Unsubmitted numeric drafts
are not inputs to scene saving, preference capture, history or newly loaded materials.
The existing `environment` scene-document fields and browser-local settings format
remain supported. Older document defaults keep their existing interpretation.

Agent edits use the same history targets as the controls:

```js
window.kaminosAuthoringParameters.set('@parameter:env-intensity-slider', {value: 0.73});
window.kaminosAuthoringParameters.set('@parameter:show-env-bg', {value: false});
```

Rotation, blur, background brightness and contrast use their existing control IDs
under `@parameter:`. These targets read accepted values, validate semantic ranges
and project to rendering and controls. Undo/Redo uses the same state operations.
Exposure keeps its existing `@parameter:exposure-slider` contract: while matched
it edits flame-camera EV; otherwise it edits the independent environment multiplier.
The independent multiplier survives matching and environment recall. UI bounds
expand to display valid stored recipes without rounding their accepted values.

Ambient occlusion uses `src/scene-ao-state.mjs` for accepted enable, strength, radius,
scale, thickness and falloff. The native controls and `@parameter:ao-toggle`,
`@parameter:ao-intensity`, `@parameter:ao-radius`, `@parameter:ao-scale`,
`@parameter:ao-thickness` and `@parameter:ao-falloff` history targets edit that same
owner. Saved scenes, preferences and new renderer passes read accepted values;
unfinished editor text stays local. Wireframe suppresses effective AO without
changing its authored settings. Existing `postprocessing.ao` and browser-local
settings remain supported, including legacy intensity-from-scale and
falloff-from-farBlend restoration. GTAO/combined-GI shading keeps its existing
rendering owner. Depth-of-field remains the existing placeholder.

## Compare live materials at the same feature

Open **Peeling enamel · live trained material** in Workbench and choose **Compare all three**. Orbit a lifted flake or drag **Key angle**. The original one-angle fit, four-bounce path tracer and two-angle fit show the same center crop, at the same magnification and instant of peel. Switch to any single response to see the wider neighborhood. Tab shows the editor triangles on the same specimen. Edge position comes from the shared mesh. Brightness under the lifted lip can differ even when every vertex agrees.

**Pick a point** on the enamel, then use **View A** and **View B** to revisit that material point from two directions with the same local ray X. The signed turn changes elevation around the local X axis. The point can disappear behind a flake. **Link to this comparison** saves the point, both poses, active response, light and peel load.

For another experiment, use the native scene and camera. Register a comparison while its multi-pane mode is active and release it when the mode exits or the experiment unmounts. Each callback temporarily installs one appearance, renders synchronously, and restores the shared scene even if drawing throws.

```js
const stop = registerViewportComparison(renderer, variants.length, (index, draw) => {
  const previous = mesh.material;
  try {
    mesh.material = variants[index];
    draw();
  } finally {
    mesh.material = previous;
  }
});
```

The ordinary WebGPU scene pipeline renders each variant and copies its center pixels after the editor overlays and display transform. It costs one native scene render per pane. The rest of the application ticks once. The crop mapping also supplies canvas picks and drag deltas. Keep HTML controls outside the repeated image. Check a visually distinctive feature in each pane against that variant rendered alone, with edit wires both off and on. Shared outlines alone cannot tell whether two variants accidentally sampled the same cached color.

The enamel implementation shows how to include an accumulated path-traced reference. The reusable point and camera controls accept a mesh, a perspective camera, the session's view accessors, and an owner-supplied setup link. Save the pair with the experiment inputs, and clear it when the source geometry changes. [Viewport comparison](../src/viewport-comparison.mjs) · [Enamel example](../experiments/coating-field/live-comparison.mjs) · [Point and view pair](../src/surface-view-pair.mjs) · [Shared controls](../src/surface-view-pair-controls.mjs)

### Experiments in the worker viewport

The worker viewport uses the shared experiment chooser. Declare `"worker": true`
in the adjacent experiment JSON and export `createWorker({host, inputs})` on
the experiment definition to supply controls for that viewport. The factory
runs on the page and sends operations to the active scene worker. Experiments
with only a page-scene factory appear as **page only**.

The Flame control calls `await host.flame.setPaused(true)` to hold the active
simulation while rendering and navigation continue. Pass `false` to resume.
The returned worker receipt contains `paused`, `frameCount` and `simStepCount`.
Use `host.flame.read()` for projected `{active, paused}` and
`host.flame.subscribe(listener)` for changes. A missing flame gives
`{active: false, paused: null}`. Playback is a live control.

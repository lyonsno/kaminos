# Testing

Run the suite from the repository root after `npm ci`. If `node_modules` is a link to another worktree's install (many worktrees share one), do not run `npm ci` or `npm install` in this worktree or in the one it points to: either empties or changes the shared install for every worktree linked to it. To get your own install, `unlink node_modules` (it removes only the link), then `npm ci`. The runner's summary names a shared install, and when packages are missing it gives that remedy.

```sh
npm test
npm test -- --only tests/a.mjs,tests/b.mjs
```

`tools/test-runner.mjs` runs every top-level `.mjs` and `.py` file in `tests/` whose kind is `node` or `python`. It writes a report and one complete log per test. Pass `--report <path>` to choose where. Other flags are `--parallel <n>`, `--timeout-ms <ms>`, `--kinds node,python` and `--only <files>`.

Tests run in a sandbox that keeps the common routes to the operator's real machine state away from them. Each run gives child tests a private HOME in a runner-owned directory under its logs directory, with the XDG directories, a fixture git identity, `main` as the default branch and no global or system git config or hooks (HOME's `.gitconfig` is the sandbox's, and `GIT_CONFIG_NOSYSTEM=1`, which also overrides a `GIT_CONFIG_SYSTEM` a test sets for its own children), and login-shell startup files that keep the stubs first on PATH after macOS's `path_helper`. It removes inherited variables that point at live services or steer startup files and git (any `*_PTY_BROKER_*`, `WEZTERM_*`, `CLAUDE_CODE_MESSAGING_*`, `SSH_AUTH_SOCK`, `GPU_GREENROOM_*`, `ZDOTDIR`, `BASH_ENV`, `ENV`, and git's routing and config variables), sets `KAMINOS_BIND_HOST=127.0.0.1`, and puts stubs first on PATH for tools that act on the machine: `gpu-greenroom`, `launchctl`, `wezterm`, `osascript`, `open`, `claude`, `codex`, `gemini` and `gh`, plus any names in `KAMINOS_TEST_SANDBOX_STUBS` (space-separated) for tools only some machines have. A stub records the call and refuses it (exit 97), and the run lists each attempt as a warning naming the test; give such a test its own fake. The Python dependency check runs with the sandbox HOME too. The report records the sandbox under `effective.sandbox` (including `scrubbed`, and `inherited`: store overrides, sockets and tokens that still reach tests) and attempts under `sandboxAttempts`; the run ledger records whether the sandbox was on. It does not cover everything: absolute paths a test or tool names itself, macOS framework lookups of the home directory, services on loopback, and inherited `KAMINOS_*` store overrides still reach tests, so a CLI or server a test starts should still get its own temp paths. `KAMINOS_TEST_SANDBOX=off` gives tests the real HOME and tools, and the summary says so.

Two environment variables shorten waits for the runner's and the landing tool's own contracts, and both are printed whenever they shorten the wait: `KAMINOS_LATE_LAUNCH_SETTLE_MS` (default 2000) is how long the runner waits after the last test for browser launches a test handed to a detached process; below the default such launches may be missed. `KAMINOS_LAND_POLL_MS` (default 30000) is the landing tool's poll interval; every poll is a gh call on the shared API limit. Leave both unset in ordinary runs.

Landing goes as `AGENTS.md` says: during the trial that began on 2026-10-17, the full suite's result for a lane commit comes from the advisory `tests` workflow run on its branch push, not from a local run on the shared machine. `docs/landing.md` describes the workflow, and `tools/land.mjs` for a future pilot.

`requirements.txt` at the repository root lists the Python distributions the suite needs: bare distribution names (`pillow`, not `PIL`), one per line, with comments and blank lines allowed. They belong in a repo-local venv; from the repository root, `uv venv --allow-existing .venv && uv pip install --python .venv/bin/python3 -r requirements.txt` creates it, completes it, or repairs one whose interpreter is broken (the system and Homebrew interpreters are externally managed and refuse `pip install`; CI installs into its own interpreter). If you have a working python3 that is not a uv shim, `python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt` also works on a fresh tree.

The runner uses one Python interpreter and names it, with where it came from, at the end of the summary line: `KAMINOS_PYTHON` when it is set; otherwise `.venv/bin/python3` under the repository root when it resolves to an executable file; otherwise the `python3` on your path. It checks the requirements with that interpreter, runs Python tests with it, and gives it to child tests that spawn a bare `python3`: with the venv, `.venv/bin` goes first on their `PATH`; with `KAMINOS_PYTHON`, a run-private directory under the logs holding a `python3` that execs it by its own path, so a venv interpreter keeps its venv. A programmatic caller that passes `executables.python` gets it for the check and the Python tests only. The report records the choice in `effective.pythonExecutable`.

The Python check never fails a run. Before running anything, whatever tests are selected, the runner checks that every distribution in `requirements.txt` is installed in that interpreter. Installed means the package metadata is present (`importlib.metadata`), not that the package imports: a broken install passes the check and fails in the test that uses it. A missing distribution, a line that is not a bare distribution name, an interpreter that cannot run, a `.venv/bin/python3` that does not resolve to an executable file (the runner then uses the `python3` on your path), or a `KAMINOS_PYTHON` that cannot be found is a warning naming what was found and the command that fixes it, written out for the checkout: the venv command above or, under `KAMINOS_PYTHON`, `uv pip install --python <that interpreter> -r requirements.txt`. The tests run either way, so a test that needs a missing package fails as an ordinary test failure. One exception: without Pillow, `tests/authoring-image-preparation-serving.py` exits 0 locally (counted as passed) and writes a `kaminos-test-warning:` line saying it skipped, so the skip shows in the summary, the report and the run ledger; under `CI` it still fails.

The runner checks that every package in `package-lock.json` is installed at the locked version before running anything, and records whether integrity could be verified. It hands child tests a stub executable through `KAMINOS_CHROME`, `CHROME_BIN`, `CHROME` and `KAMINOS_SHARP_WEBGPU_CHROME`. A witness that reaches a browser launch hits the stub, which records the attempt and fails; the run then fails and names the test. Witnesses that read other variables or hardcode a browser path are not covered.

## Native shader tests

For WGSL work, read [Testing WGSL behavior](wgsl-testing/README.md) first. New shader-behavior checks must execute the production WGSL rather than assert its source wording.

`@kaminos/shader-herder` is a development dependency installed from the versioned archive in `artifacts/shader-herder/`. Ordinary `npm ci` installs it and its locked Dawn binding. The test bridge imports this installed package; no neighboring checkout is needed. `SHADER_HERDER_ROOT` explicitly selects a development package root, and an invalid override fails instead of falling back to another source.

Run the shader checks through the normal runner:

```sh
npm test -- --only tests/shader-herder-resolution.mjs,tests/shader-herder-bridge.mjs,tests/shader-herder-production.mjs,tests/volume-flow-reconstruction-native.mjs,tests/volume-reactant-combustion-native.mjs,tests/fine-grid-witness-contract.mjs
```

The bridge requires an Apple hardware adapter. When a macOS Seatbelt sandbox specifically blocks Metal shared-event creation, it can run Dawn's null backend for compilation and pipeline validation, with a warning that numerical execution was unavailable. Other adapter or validation failures remain errors. `shader-herder-evidence:` records in each test's log identify the effective package entry, adapter, route and evidence authority. They distinguish `hardware` from `compiler-only`.

Fallback requires nonblank WGSL and at least one declared compute `entryPoint` whose pipeline passes validation. Omitted, blank or module-only inputs fail instead of skipping the numerical callback and certifying no work. Compiler-only records include counts of validated modules and compute pipelines. Explicit null/software options cannot invoke the hardware callback or receive hardware authority, including under strict mode. Adapter architecture is optional descriptive metadata; acceptance checks vendor, fallback status and numerical behavior.

Require hardware numerical execution for the production checks with:

```sh
SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/shader-herder-production.mjs,tests/volume-flow-reconstruction-native.mjs,tests/volume-reactant-combustion-native.mjs,tests/fine-grid-witness-contract.mjs
```

The bridge's own fallback tests deliberately simulate the sandbox restriction; run them without strict mode. Production coverage includes extracted immersed-source WGSL, optical emission/transmittance composition, flow reconstruction, local reactant burn/rate helpers and the actual Fine-grid restriction/momentum/prolongation witness. Local reaction tests use the production uniform packer and reject valid WGSL energy, oxidizer-consumption and time-rate faults; they do not establish the material kernel's texture bindings or soot/expansion writeback. The joined-step and World-tree tests on the older integration branch require their simulation stack; these checks do not establish that stack's current-main integration or rendered appearance.

The flow reconstruction pilot replaces twelve math-wording assertions in `tests/volume-flow-reconstruction-kernel-contracts.mjs` with three numerical tests in `tests/volume-flow-reconstruction-native.mjs`. Run both through the ordinary runner:

```sh
SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/volume-flow-reconstruction-kernel-contracts.mjs,tests/volume-flow-reconstruction-native.mjs
```

The native tests extract the renderer's actual sample struct and mixing, normal, reconstruction and sidecar functions. Controlled fields expose lane mixing/clamping, finite gradient normals, tangent direction, symmetric tap locations, radius/coherence and kernel-off tap counts. Each test includes a valid WGSL mutation whose numerical result must fail its oracle. Remaining source checks cover UI, admission and receipt wiring. The controlled fields isolate arithmetic and sampling policy; they do not exercise renderer texture bindings, trilinear interpolation or rendered appearance. Compiler-only fallback validates the evaluation bodies and pipelines, including the controls, while explicitly withholding numerical authority.

## Warnings

Warnings report something worth fixing that should not stop anyone's work. They never fail a run or change its exit code. The report lists them in `warnings`, each with its source (`python-dependencies`, `test`, `run-ledger`, `sandbox` or `runner`), the test that wrote it if any, and the message; the summary prints each one once, after the counts line. A test emits one by writing a line that begins `kaminos-test-warning: ` to stdout or stderr, for example `console.log('kaminos-test-warning: no WebGPU adapter, skipped the GPU leg')`. The line stays in the test's log and is left out of its failure signature, so a test that warns keeps the signature it would have without the warning.

Three warnings are measured from the checkout itself, in every run that includes their test: a full `npm test` and each run of the advisory workflow. Each writes what it measured to its test's log on every run and warns only when there is something to do, so a checkout with a fresh bundle, no misused page state and no added page debt gets no warning from any of them.

**Stale worker bundle.** `src/scene-worker.entry.bundle.mjs` is generated and checked in, and Git can merge it cleanly and leave its bytes stale. `tests/scene-worker-bundle-freshness-contracts.mjs` builds the bundle to a scratch file with `tools/build-scene-worker.mjs` and compares it with the tracked file. When the bytes differ it prints `kaminos-test-warning: worker bundle stale: …` with both hashes and sizes. From the checkout root, `node tools/build-scene-worker.mjs --repo-root . --report test-results/scene-worker-build.json` rebuilds the tracked file, and `src/scene-worker.entry.bundle.mjs` is the one file to commit: the build's report goes to `test-results/`, which Git ignores, where without `--report` it would be left beside the bundle in `src/` as an untracked file. `node tools/integrate-scene-worker.mjs --repo-root "$PWD" --stage` runs the same build and stages the bundle, after checking that no tracked file has unstaged edits and that every source the build read is tracked; `docs/landing.md` describes it under Integrating the scene worker, with the command that rebuilds during a rebase. When the comparison could not be made (the build failed, exited without a report that it built this tree, wrote nothing, or ran past five minutes) it prints `kaminos-test-warning: worker bundle not compared: …` with the reason; a bundle is never treated as fresh because the build did not run. A bundle that matches prints no warning, and the test's log records both hashes either way. `node tools/scene-worker-bundle-freshness.mjs --repo-root .` runs the comparison alone and exits 0 when fresh, 1 when stale and 2 when not compared; `--json` gives the full hashes and the build's phase. A checkout named through a symbolic link is checked at its real path.

**Page state.** `src/workbench-state/stage.mjs` holds the page state that modules outside the page import. `tests/page-state-writes-contracts.mjs` runs `tools/page-state-writes.mjs` over the checkout and prints one `kaminos-test-warning: page state: …` line, with the place and what to do, for each of these:

- a name handed to the stage as created once that the page assigns a second time, which leaves every module that imported it with the first object;
- a direct assignment to a name the page imports from the stage, which throws when the line runs and has to be a call to the name's setter;
- a created-once name that starts at one value in the page and another in the stage;
- a file that imports the stage and is not `index.html`, in `src/page/` or in `src/workbench-host/` (tests may);
- names in the stage that no module outside the page reads, in one line, when the branch adds them or removes their last reader. A file that may not import the stage does not count as a reader.

The page loads and passes the unresolved-names check with any of these. The test's log also has notes, which are no warnings: names main already had without a reader, names that one family's module alone reads, and a module that takes the stage as a whole object, which hides what it reads. `node tools/page-state-writes.mjs --repo-root .` prints the same. The check reads source text, so it does not see an assignment made from another file through an accessor, or an import whose path is computed.

To test a module that reads this state, give the stage what the module reads before calling it. When one set of objects serves the whole file, import `publishStage` and the setters and hand them over once. When each case builds its own, use `pageModules` from `tests/helpers/page-modules.mjs`: `pageModules({workingScene}).load('src/page/shared.mjs')` returns the exports of a copy of the module whose stage holds that `workingScene`, and what the module keeps for itself starts afresh in each copy. A name that was not given keeps the value `stage.mjs` starts it with: `undefined` for most, `null`, `false` or `[]` for some of those the page replaces.

**Page debt.** `tests/page-debt-contracts.mjs` writes three lines to its log in every run, each a count and what the branch adds to it:

- test files that read `index.html` text, split into those that extract code from it and run it and those that assert on its text;
- lines in the page's inline module, the module script in its `kaminos-legacy-page-module` template;
- distinct `window` names assigned in that module or in a source file (`.mjs`, `.js`, `.cjs`) under `src/`, and how many of them only a file under `src/` assigns. Generated bundles (`*.bundle.mjs`) are left out.

"Adds" is the difference between the working tree and the branch's merge-base with main (`origin/main` when the checkout has it, otherwise `main`). A line is printed as a warning, `kaminos-test-warning: page debt: …`, only when the branch raises that count: more test files reading the page's text in total, more lines in the module, or more `window` names. A name that leaves the page's module for a file under `src/` stays in the total: the line lists it as now only in `src/`, and calls a name gone only when nothing in either place assigns it any more. A new name warns wherever it is assigned. The warning names the test files or `window` names added and says what to do instead. A branch that changes none of the three, or lowers them, has its log lines and no warning. Two other things warn, because then the counts cannot be trusted. Without a merge-base (a shallow clone, or a checkout with no `main`) the lines give the counts, call the comparison unknown, and one warning, `page debt not compared: …`, says why. When the page has no module where the count looks for it, `page debt: module not measured: …` says so in place of the module's two lines; no other script is counted as the module. The census sorts each file under `tests/` by patterns in its text, so it is a consistent measure and not a proof of what a test does. `node tools/page-debt.mjs --repo-root .` prints the lines, and `--json` the files and names behind them and which lines are warnings.

## Run ledger

Each run of the command line, `npm test` included, appends JSON lines to `~/.local/state/kaminos/test-runs.jsonl`, creating the directory if needed. Before it parses its arguments it appends a `start` line: a `runId`, when it started, the repository root (`--root` or the working directory), its branch, the process id and the arguments. When it ends it appends a `finish` line with the same `runId`. A `start` with no `finish` is a run that was killed or crashed, for example one stopped for taking too long. Bad arguments give a `finish` in the `arguments` phase with the error and the arguments. A finished run's line records when the run finished, the repository root, branch and head commit and whether the tree was dirty, the selection (`full` or the `--only` list) and kinds, whether it passed and its failure phase, the counts, each warning's source, test and first line, the Python interpreter and its source, the duration and the report path. It records how the suite behaves in real work, so a check can be judged on recorded runs rather than on silence. `KAMINOS_RUN_LEDGER=<path>` writes it elsewhere and `KAMINOS_RUN_LEDGER=off` turns it off; `runSuite` called from code never writes it. A ledger that cannot be written is a warning, never a failure.

## Classifying a test

Declare the kind on the first line of a new test file:

```js
// kaminos-test: node
// kaminos-test: browser — drives Playwright against a served page
```

```py
# kaminos-test: manual — needs a live page URL
```

| Kind | Meaning |
| --- | --- |
| `node` | A self-contained Node script that exits 0 on success. |
| `python` | A self-contained Python script that exits 0 on success. |
| `browser` | Launches or drives a browser. Needs a reason. Run by `npm test` only when `KAMINOS_BROWSER` is set and the test opts in; see below. |
| `manual` | Needs arguments, a live page, or a private environment. Needs a reason. |
| `helper` | Imported or executed by other tests, never run on its own. Needs a reason. |

Files that existed when the runner was introduced are classified in `tests/suite.json`. A declaration that disagrees with that manifest is an error. An unclassified file fails the run, so a test can't silently go unexecuted.

Prefer behavior tests that import a module and exercise it. Avoid new assertions that match the text of `index.html` with regular expressions: they break when code moves and hide whether the behavior still works.

## Browser tests

A browser-kind test runs when `KAMINOS_BROWSER` names an executable file and the test opts in to that route, with the `route` token on its declaration line or `"route": true` in its `tests/suite.json` entry:

```js
// kaminos-test: browser route — loads the authoring page in a headless Chrome for Testing
```

```sh
KAMINOS_BROWSER="<path to Google Chrome for Testing>" npm test
KAMINOS_BROWSER="<path>" npm test -- --only tests/gui-smoke.mjs
```

Opt a test in only once every browser it launches, itself or through a witness, carries `--use-mock-keychain` and `--password-store=basic`: a Chrome started with a temporary `HOME` and without them makes macOS raise a "Keychain Not Found" dialog on the operator's screen at every launch, while the test still passes. Today only `tests/gui-smoke.mjs` and `tests/gui-smoke-contracts.mjs` opt in; opting in another lane's browser test is its owner's call. A browser-kind test that has not opted in is listed as not run, with its reason after "not opted in to the KAMINOS_BROWSER route". The runner checks the path before any test runs; a path that is missing, not a file, not executable, or whose real path, in the volume's own spelling, lies inside the installed `Google Chrome.app` (directly, through a link, or spelled in another case) fails the run in the `browser` phase, with the report written. Opted-in tests receive the executable's real path as `KAMINOS_CHROME`; `CHROME_BIN`, `CHROME` and `KAMINOS_SHARP_WEBGPU_CHROME` keep the stub, so a browser test that launches through one of those is recorded as a blocked launch. Node and Python tests keep the stub for all four. Without `KAMINOS_BROWSER`, browser-kind tests are listed as not run with their reason. The report's `effective.browser` records the executable, its real path and its `--version` (asked with the same two switches and a private profile directory that is removed afterwards, and bounded at ten seconds; `versionError` says why it is missing), or null.

Use Chrome for Testing, never the installed Google Chrome: a headless run of the installed app can take over the operator's browser. Locally, Playwright's Chromium (`~/Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`) is one, or install one without adding a dependency: `npx --yes @puppeteer/browsers install chrome@stable --path <dir>`, which prints the executable's path.

`tests/gui-smoke.mjs` serves the repository with `serve.py` on a free port, loads `/index.html` headless, adds two meshes through `window.kaminosSceneAuthoring`, selects the first Scene Objects row and opens every sidebar tab. It fails on any uncaught exception, console error, failed request logged as an error, or dialog, except entries in its `ALLOWED` list, each with a reason; an allowlist entry that matched nothing is printed so it can be removed. It never reaches the operator's stores: `serve.py` runs with `--volume-settings-store`, `--no-shared-basin-store`, `--volume-basin-session-store` and `--volume-cockpit-layout-store` pointing into a temporary run directory, with `HOME`, the scenes directory and the LERMS preview root there as well and without the caller's `KAMINOS_*` and `GPU_GREENROOM_DIR` variables, and the browser gets the same `HOME`; the run fails unless every path, and every store `serve.py` reports using, sits in that directory, which is removed at the end. The browser is launched with `--use-mock-keychain`, `--password-store=basic` and a profile inside the run directory. A `KAMINOS_CHROME` whose real path lies inside the installed Google Chrome, also through a link or in another case, is refused before anything starts. The server and the browser stay in the test's process group, so a runner timeout or interrupt stops them with it. The receipt, `kaminos-gui-smoke-<time>-<pid>.json` under the OS temp directory, is written when the run starts and at every phase, and its path is printed first: the executable, its real path and browser version, the isolation paths, the URL, each step and tab with its timing, every error with whether it was allowed, and the phase reached or failed in. `tests/gui-smoke-contracts.mjs` holds the smoke's harness contracts.

`tests/index-html-unresolved-names-contracts.mjs` is the static half, a node-kind test that warns and does not fail. It runs `tools/index-html-unresolved-names.mjs` over every inline script and handler attribute in `index.html` and, for each name used but declared nowhere the browser would find it, prints `kaminos-test-warning: index.html unresolved name <name> at <line>:<col>; check the name is defined in index.html or in a script it loads` to its output, which the runner lists in the report's `warnings` and prints in its summary (see Warnings above); then it passes. When the parser it uses (the acorn bundled in Node, reached with `--expose-internals`) is unavailable, it prints a warning saying so and passes. `KAMINOS_STRICT_UNRESOLVED=1` makes findings, and a checker that cannot run, fail the test. To see the findings with their scopes: `node tools/index-html-unresolved-names.mjs` (exit 1 when there are any).

## Live budget for agent browser runs

Agent browser runs stay within the live fire budget (`src/agent-live-budget.mjs`): at most 40 ray steps. Live viewing uses 6 to 8 adaptive steps and a high setting 32 to 40. Several saved basins are authored at up to 160 steps, an offline look. Unless a run needs the visuals, run it at a live tier, and keep GI/AO at no more than 4 taps, flame lighting at 2 or 3 taps and no more than 24 flame light directions. `tools/scene-object-witness.mjs` enforces the ray-step budget: it watches the fire's effective ray steps once a second, and when they stay above the budget for two observations the next page call fails with `over-live-budget`. Lowering the steps clears it, so a basin that loads heavy and is dropped to a live tier at once is fine; its scenarios do this after adding a flame (`applyLiveFireSteps`). Pass `--allow-over-live-budget 1` only when the question needs the authored look. Every report carries `liveBudget` with the highest step count the run reached.

## Known failures

`tests/quarantine.json` lists failures that existed when the runner was introduced. Each entry has a class, an owner, a reason and a signature.

- **Signature:** what identifies the failure. For a plain script it is the first error line of its output, with generic assertion messages carrying their detail lines. For a `node:test` file the runner adds a reporter that writes structured events beside the log, and the signature lists every failing test by its suite path and the thrown error's name and first message line, with the assertion itself when Node generated the message: its operator, the compared values shown bounded and followed by a hash of the values rendered to a larger bound (six levels deep, 10,000 array elements, 20,000 characters per string), or for `assert.ok` the asserted expression and, when the call spans lines, its location in the file. Values are rendered as `util.inspect` shows them, with stack frames removed, so Error values appear as name and message wherever they sit; a line of an Error's own message that begins with `at ` is removed with them, and a frame of an unusual shape, such as nested `eval` or a file name with spaces or brackets, can leave its location behind. Every failed hook and every error caught outside a test is listed too. A listed test is a known failure only while it fails with exactly that signature. When a signature changes, the report lists the entries added and removed.
- **Limits of the assertion detail:** the hash covers what `util.inspect` shows of the compared values (not private fields, non-enumerable properties, getter values or WeakMap contents), so an assertion that compares objects carrying per-run data such as a generated id or a timestamp signs differently every run and cannot be quarantined by its detail; give that assertion a message of its own, which replaces the detail with a stable one. Two values that differ only past the hash bound sign the same. For a multi-line `assert.ok`, Node keeps only the first line of the expression, so the signature carries that line, plus the call's location when that line is just the opening parenthesis: an edit to a later line of the same call does not change the signature, and an edit above a call that carries its location does.
- **Changed signature:** a different failure, a timeout, or a test that cannot start is a new failure.
- **Passing again:** a listed test that passes fails the run until its entry is removed, so the list only shrinks.
- **Unsigned failure:** a `node:test` file whose tests started but whose events cannot be trusted is reported as an unsigned failure, with the reason: it exited before its summary (with any exit code), or a forked child or worker inherited the reporter and wrote into the same file. It counts as a new failure and can never be known; fix the cause rather than quarantining it. A file that only imports the framework, or fails while loading, is signed from its output like a plain script and can be quarantined.
- **How the runner tells them apart:** every Node test is started with a preloaded exit hook that writes one line to the log naming the process, its exit code, and whether the test harness started running tests, which the runner's own reporter marks when the harness loads it. The harness loads reporters asynchronously, so a file that registers tests and exits in the same turn of the event loop is judged by its exit code alone; its tests never ran. The runner matches the process it spawned; a relayed child's line is ignored. If a `node:test` file's events record a failing test, the file fails whatever its exit code says.

## Test roots outside tests/

The inference kit, the model ports and the material-photo demo keep their own tests. `excludedRoots` in `tests/suite.json` names each one with the reason it isn't run here, and every report lists them. A test directory or `*.test.mjs` file that is neither covered nor excluded fails the run.

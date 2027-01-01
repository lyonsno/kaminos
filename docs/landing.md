# Landing on main

## Integrating the scene worker

`src/scene-worker.entry.bundle.mjs` ships with the checkout so the worker editor can start without a build step. Its inputs include the controls in `index.html`. Git can merge the generated text cleanly and still leave an old control or module in the file.

For a linear feature branch, start in its worktree with every change to tracked files committed and the lockfile dependencies available. Untracked files can stay, a linked `node_modules` among them: the helper never stages or commits one. The exception is an untracked file at a path `origin/main` tracks. Git will not overwrite it, so no rebase starts, and the command names the file to move or remove. Run

```sh
git fetch origin main
node tools/integrate-scene-worker.mjs --repo-root "$PWD" --rebase origin/main
```

This runs Git rebase, using the builder in the worktree being integrated. Use it with trusted code. Each time Git stops on the generated file, the helper builds a temporary worker from the combined source, stages the result and continues with the existing commit message. It also handles a modify/delete conflict at the former root path. Git may print conflict messages during the replay. The command checks the final tip even after a clean replay and makes a separate generated-only commit if its bytes need refreshing.

If Git stops on **source**, resolve and stage those files. Leave the generated worker alone. Run

```sh
node tools/integrate-scene-worker.mjs --repo-root "$PWD" --continue
```

The same command works after a normal `git rebase origin/main` stops for a file conflict. A branch predating the helper can use the script from another current checkout with `--repo-root` pointing at the branch being integrated. Run `git status` to inspect a stop. During a rebase, Git's usual `git rebase --abort` remains available.

For a stack with merges, preserve its history. Start the intended merge with `git merge --no-commit --no-ff <ref>`, stage any source resolutions and run

```sh
node tools/integrate-scene-worker.mjs --repo-root "$PWD" --stage
```

`--stage` also refreshes the worker after source edits or a completed plain rebase. It stages only generated output and leaves the commit to you. Stage your source first. This is also a way to clear the stale worker bundle warning: the build command that warning prints, described under Warnings in `docs/testing.md`, writes the same file from the working tree as it stands and stages nothing. A failed build leaves the previous output in place. So does a worker source that Git does not track yet: the command names the file and stops. Stage it, or commit it when no rebase or merge is open, and run the command again. Inspect the build report at `git rev-parse --git-path scene-worker-build.json` and rerun the appropriate command after repairs.

Inspect `git status` and the resulting diff, then test and push the feature as usual. The helper never fetches or pushes. A build can only establish that the chosen sources compile. The feature's tests still need to exercise their behavior.

## Status

Since 2026-10-14 main has no required check; force pushes and deletions are still refused. The `tests` workflow runs on pushes to main and, during the trial that began on 2026-10-17, to lane branches (`cc/**`), as advisory only (the suite runs at parallel 3 on the three-core runner; a branch run whose commit is no longer the branch tip when it starts skips the suite and posts `tests no result: superseded`): everything the runner would call a failure (a crash, new failures, stale or invalid quarantine, unclassified tests, browser launches, uncovered roots) and any runner warnings appear as warnings on the run and in its summary, through `tools/ci-advisory-warnings.mjs`; test results and setup failures never turn the run red. Every run posts one verdict notice: `tests clean` (a complete ok report, no new failures, nothing to warn about), `tests passed with warnings` (the same with warnings to read, which never block), `tests not clean` (the runner counted failures) or `tests no result` (nothing usable was checked). A failure to set up (checkout, toolchains, installs) is a warning too: the suite is skipped and the warning says nothing was checked. Each setup step and the suite have their own time limit, so a hang there ends that step as a warning; only something outside the steps, such as GitHub cancelling the job, can still end a run without success. No run is cancelled: runs have no concurrency group, so each push's run goes to the end (or, on a branch, skips as superseded). Because practically every run now concludes `success`, the tool below would read any run as green; it must read the advisory result before it can be used again. It no longer runs on `land/**` refs, so this tool cannot get a CI run and is not the landing route: land as `AGENTS.md` says. A CI gate comes back only after a pilot in which lanes land through it in their real work without added overhead. The rest of this page describes the tool for that pilot.

Lanes land by fast-forwarding `main` to their branch tip; there are no pull requests. On 2026-10-13 main went red because a lane pushed a commit to `main` that had never had a green run of the `tests` workflow for that exact commit. `tools/land.mjs` makes that push conditional.

From 2026-10-13 to 2026-10-14 main was protected by a required status check, `suite`, the job of the `tests` workflow. Only a run triggered by a push satisfied it: a `workflow_dispatch` run for the same commit did not, as GitHub documents, and a push to main of a commit whose only run was dispatched was refused with GH006 "Required status check suite is expected". The tool therefore gets the run by pushing a `land/<sha>` ref, never by dispatching.

## What it checks

The commit is read once, at the start; every step checks, triggers a run for and pushes that commit, not whatever HEAD is by then. In order; the first failure ends the run.

1. **clean-tree**: `git status --porcelain` is empty. Modified and untracked files both count.
2. **fetch**: `git fetch <remote> +refs/heads/main:refs/remotes/<remote>/main`.
3. **rebased**: `git merge-base <remote>/main <commit>` equals `<remote>/main`, so the branch contains current main and the push is a fast-forward. A commit main already contains is behind main; one that diverged must be rebased first. A rebase makes a new commit, which needs its own run.
4. **ci**: `gh run list -R <owner/name> --workflow tests.yml --commit <commit> --json ...`. Only a push run for the commit counts: a run whose head SHA is not the commit, or whose event is not `push` (a `workflow_dispatch` run, which the required check ignores), is listed in the receipt with `counted: false` and its reason, and is never awaited. The latest completed push run decides, and it must have concluded `success`. A failed run refuses; the message also reports main's own latest run with both run URLs ("main is also red at run N; compare the failures before attributing"), without deciding whose failure it is. A push run already queued or running is awaited. When no push run exists, the tool force-pushes the commit to its own ref, `land/<sha>` (never the lane's branch and never main, so a checkout on `main` or a branch that diverged from its remote copy changes nothing it should not). That push was the trigger: while the gate was on, `.github/workflows/tests.yml` ran on pushes to `land/**`. A `land/<sha>` ref already at the commit is deleted and pushed again, since pushing an unchanged ref fires nothing; one at another commit is replaced. The tool then lists runs for the commit until the push run appears and concludes. It never calls `gh workflow run`. A ref this run pushed is deleted when the attempt concludes, whatever the outcome, and the receipt records the deletion. A failed run is refused and the ref is not pushed again for it.
5. **push**: `git push <remote> <commit>:refs/heads/main`. If main moved between the check and the push, git rejects the non-fast-forward; that is reported as the outcome `main-moved` and not retried. Rebase onto the new main and land again once the rebased commit has its own green run. A push that exited 0 is landed whatever happens afterwards; main is read back for the receipt only.

## Waiting for a run

A run takes 10 to 70 minutes: the suite is about seven minutes, a macOS runner can queue for a while, and the job's own timeout is 60 minutes. Run the tool in the background, or run it again later: a re-run finds the pending push run and awaits it rather than pushing the ref again. While waiting, the tool polls every 30 seconds and prints one line to stderr per state change (pushed, queued, in progress, concluded). The wait is bounded per state by the workflow's own lifecycle: ten minutes for the push run to be listed at all after the `land/<sha>` push, GitHub's 24-hour queue limit, then the job's `timeout-minutes` from `.github/workflows/tests.yml` once it runs. SIGINT or SIGTERM ends the wait with a partial receipt naming the run being awaited, exit code 130; the run itself continues on GitHub. Interrupted after the ref push but before gh listed the run, a re-run within that window would push again and start a second run, so the message says to check `gh run list` first. By hand: `gh run watch <run id>`.

## Running it

```sh
node tools/land.mjs --dry-run    # every check against existing runs; changes nothing on the remote
node tools/land.mjs --ci-only    # get this commit's run green through land/<sha>, report, never push main
node tools/land.mjs              # land: push land/<sha> and wait if needed, then fast-forward main
```

Flags: `--dry-run` (implies `--no-dispatch`: no ref is pushed, so nothing runs); `--ci-only`; `--no-dispatch`, or its alias `--no-trigger` (refuse instead of pushing the `land/<sha>` ref, and say how to get a run); `--receipt <path>` (default `test-results/landing-<commit>-<time>.json` under the repository, a path git ignores); `--remote <name>` (default `origin`); `--repo <owner/name>` (default: from the remote's push URL); `--root <path>`; `--gh <path>` and `--git <path>` to substitute the executables. `--dry-run` and `--ci-only` exclude each other. Exit 0 when landed, or when a dry run or `--ci-only` passed every check; 1 when refused, including `main-moved`; 2 on bad arguments; 3 when the run could not find out: a fetch, gh query, `land/<sha>` push or main push that failed, a wait that outlived the workflow's lifecycle, or a receipt that could not be written; 130 when interrupted. It prints one summary line naming the outcome and the receipt.

## The receipt

JSON with schema `kaminos.landing-receipt.v2` (v2 replaced v1's `ci.dispatch` with `ci.trigger`):

- `outcome`: `landed`, `dry-run`, `ci-only`, `refused`, `main-moved`, `error` or `interrupted`, with `ok`, `reason`, the one-line `message` and, for an error, its `failurePhase`.
- `sha`, `branch` (null when detached), `remote` (name, push URL, the resolved repository and whether it came from the URL or `--repo`), and the mode flags.
- `main.before`, as fetched; `main.after`, as the remote reports it after the push stage, null when the run ended before it or main could not be read back (then `afterError` says why); `afterContainsSha`.
- `ci`: the workflow file, the first `gh` command and how many queries were made, the `--limit` and whether a listing filled it, every run returned (id, status, conclusion, workflow, head SHA, event, branch, URL, creation time, attempt, whether it counted and, when not, why: another commit, or not a push run), the run the decision rested on, main's own latest run when the decision was a failure, the trigger (the `land/<sha>` ref, whether it was already at the commit and so deleted and pushed again, the commit it held otherwise, whether it was pushed and when, whether it was deleted) and the wait (polls, elapsed time, every state change with its time, and the bounds with where the job timeout came from).
- `checks`: every check with `pass`, `fail` or `skipped` and its detail.
- `push`: exit code and both streams, or null when no push was attempted.
- `startedAt`, `finishedAt`, and the effective `git`, `gh` and poll interval.

The receipt is written whenever it can be, for a landing, a refusal, an error or an interruption alike; if writing it fails, the summary still prints, the error goes to stderr, and the exit code is 3. `tests/land-contracts.mjs` runs the tool against a bare origin, a clone and the stub `gh` in `tests/land-gh-stub.mjs`, on a clock the contracts control.

## Carrying a page change across the module's move

The page's application module used to be text inside `index.html`. It is now `legacy-page-remainder.mjs` at the repository root: the same lines, unchanged, started by `src/scene-page-entry.mjs`. A branch cut before that move, with its own edits to the module, stops on `index.html` when it takes main, with one conflict over the whole region: git sees main deleting 24,000 lines the branch edited. Do not resolve that by hand. `tools/page-module-port.mjs` re-expresses the branch's page change against the two files. It comes with main, so it is in the checkout as soon as the merge or rebase has started.

Merging main into the branch, when the merge stops on `index.html`:

```sh
out=$(mktemp -d)
node tools/page-module-port.mjs --base "$(git merge-base HEAD MERGE_HEAD)" --branch HEAD --out "$out" --check
git checkout --theirs index.html
git merge-file index.html "$out/moved-base/index.html" "$out/index.html"
git merge-file legacy-page-remainder.mjs "$out/moved-base/legacy-page-remainder.mjs" "$out/legacy-page-remainder.mjs"
git add index.html legacy-page-remainder.mjs
```

Rebasing onto main, at each commit that stops on `index.html`: the same, with `--base REBASE_HEAD~1 --branch REBASE_HEAD` and `git checkout --ours index.html` (in a rebase, "ours" is main with the commits replayed so far), then `git rebase --continue`. A rebase started with the scene worker helper above stops on `index.html` as on any source conflict: carry the change the same way, and continue with `node tools/integrate-scene-worker.mjs --repo-root "$PWD" --continue` in place of `git rebase --continue`.

The tool prints `identical: N hunks (M to legacy-page-remainder.mjs, K to index.html)` and exits 0 when the change was carried; `--check` makes it also move the branch's own page and require the same bytes. It exits 1 and says why when it cannot carry the change; stop there and ask, because a hand resolution of that conflict is how a page change gets lost. `git merge-file` exits with the number of conflicts it left. Zero is the usual answer. A positive number is a conflict the branch had with main before the move too, now marked in the file its text lives in; resolve it there as any other.

A merge that does not stop on `index.html` has nothing to carry. A test the branch added that opens `index.html` itself no longer finds the module's text there: it gets the page from `readPageSource()` in `tests/helpers/page-source.mjs`, as every other test does (see [testing.md](testing.md)), and the page-debt warning names such a file. A tool or witness that records `index.html` among its sources records `legacy-page-remainder.mjs` beside it.

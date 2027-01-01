---
status: current
---

# `omp-kit land`

Workers create an isolated checkout from the canonical repo with `ovnfs new --name <name> --rev origin/main`, edit and commit there, then hand the candidate to the project lead. The lead runs `omp-kit land --checkout <name> --bead <id> --review auto --message "<msg> [test]" --apply --yes`. Land takes reservations at integration; they are not worker isolation.

The lead's lower-level `--paths PATH... --message MSG --apply --yes` integration adapter creates its commit with `git commit --only`, so configured
`commit-msg` hooks run. Publication uses an ordinary non-force `git push`, so
configured `pre-push` hooks remain active. An optional repo check is registered at
`.omp/push-check`:
the exact regular UTF-8 blob in the landing base is the registration. A check
runs only when the exact candidate contains the same bytes; a new or changed
check is reported `SKIP` for that landing and may become active on a later one.
The file needs a #! line whose interpreter resolves on the machine; the file is
executed directly, so any shebang works (#!/bin/sh, #!/bin/bash,
#!/usr/bin/env bash) and the recorded version is `unknown`.
`OMP_LAND_REPOSITORY`, `OMP_LAND_CANDIDATE_SHA`, `OMP_LAND_CHECK_PATH`, and
`OMP_LAND_CHECK_SHA256` for candidate inspection. When a registered check passes
and the candidate carries the repository's scoped pre-push checker and scope baseline, land writes
`<git-dir>/omp-kit/push-check-receipt.json` before the publication push and passes
its absolute path as `OMP_LAND_CHECK_RECEIPT`. A cooperating pre-push hook must
recompute the commit, tree, changed paths, check/runner/baseline hashes and suite
selection from the pushed commit and accept only an exact match; a missing or
mismatched receipt runs the normal suites. The receipt can be written by any
agent, so it prevents duplicate test work, not malicious intent; CI remains an
independent check. Exit 0 is `PASS`, exit 77 is
`SKIP`, and other nonzero exits are `FAIL`. If the base has no registered check
or the candidate changes its bytes, status is `SKIP`; unavailable registered
execution is `UNRUN`. When no registered check ran (`checked_sha` is null), land
reports `post_push_verification: "unverified post-push"`, its result text names
the pushed sha as unverified post-push, and the `PUBLISHED` row in
`<git-dir>/omp-kit/land-tip-events.jsonl` records
`post_push_verification: "unverified post-push"` with the check's status,
reason, `checked_sha` and `pushed_sha`; no bare `SKIP` verdict row is written.
A registered check that passed for the pushed sha records
`post_push_verification: "verified"`.
`PUSHED` is reported only after the exact candidate is published by an ordinary, non-force push.
`REFUSED` means no publication; a constructed candidate may remain locally for inspection.
 Failed admission does not publish, and an origin advance after checking
 is refused without force or retry. A local `main` advance during the check
 refuses as `LAND_LOCAL_REF_MOVED` without pushing the stale candidate, so the
 new tip is judged by a fresh run instead of being stranded. `UNRUN` means
 admission or publication could not be verified. `SKIP` does not prove that a full suite passed.
On `PUSHED`, land removes every matching ovnfs checkout whose whole diff was published, after re-checking its diff and bytes plus modes right before `ovnfs rm`; `--checkout NAME` (or `land --patch` when the patch file lies inside a checkout's path) pins the removal to one checkout, and a checkout with any further change is kept and named. All files inside a removed checkout, including untracked and ignored ones, are removed with it. Pass `--keep-checkout` to keep all checkouts; `ovnfs rm <name>` is for abandoned ones.

LANDSERIAL1: `land` takes the fleet land lock itself at the publish step, after any queue ticket ordering and its gates or tip checks, for every publishing route, so two seats landing at once queue instead of racing on the tip. A waiting seat prints `land: queued behind <owner> <pid>`; a land that cannot take the lock within its timeout refuses `LAND_BUSY` and publishes nothing. The wait defaults to 300000 ms and `OMP_KIT_LAND_LOCK_WAIT_MS` (a non-negative integer) overrides it. The lock lives under `$XDG_STATE_HOME/omp-kit` (default `~/.local/state/omp-kit`) and is released on publication, refusal, or process exit, so a killed land never blocks the next.

| Result | Exit | Meaning |
|---|---|---|
| `PUSHED` | 0 | The exact candidate that was checked is now origin `main`. |
 | `REFUSED` | 1 | Nothing was published: a hook or check failed, origin moved after the check, or local `main` moved during it. |
| `UNRUN` | 77 | Admission or publication could not be verified. |

## `omp-kit ovnfs-land`

The normal worker handoff uses review mode above. For an integration explicitly requiring per-commit replay, the lead can use the lower-level adapter after the worker commits inside its isolated checkout:

```sh
omp-kit ovnfs-land --repo /path/to/shared --checkout /path/to/worker --base BASE --apply --yes --json
```

`BASE` is the commit used to create the worker checkout, not its latest commit.
Supply the worker's committed ovnfs checkout. The adapter can read other Git
checkout layouts, but that capability does not authorize another worker
isolation mode. It reads the checkout through Git; no Worktrunk executable is required.
The worker must have no staged, unstaged or untracked changes.

The linear commits in `BASE..worker-HEAD` are replayed in order, one normal
commit per worker commit, preserving each message, author and author date.
Their parent and committer change; the worker checkout's HEAD is never rebased or moved.
Merge commits and empty commits are refused before applying any changes.
An explicit base prevents unrelated main history from being replayed.

One Git-common-directory-keyed exclusive lock covers admission, application,
every commit, push and readback. Every touched path across all worker commits
(both endpoints of a rename, even edits later reverted) must be clean in shared
main, including ignored/untracked obstructions, and untouched on main since
`BASE`. A main edit followed by a revert still refuses. Dirty or diverged paths
are named and refused before any patch, index update or commit. Disjoint main
advances and unrelated staged/worktree changes are preserved byte-for-byte.
Submodule changes are not supported.

Application uses Git's checked binary patches, not `ovnfs apply` or a shared
cherry-pick sequencer. Native `git commit --only` runs configured commit hooks
for each landed commit, and ordinary non-force push runs publication hooks.
No stash, rebase, restore or automatic conflict resolution runs. A hook/push
failure after application retains the applied changes and any earlier landed
commits on main for inspection; `applied`, `commit`, `commits` and `published`
describe that partial state. It never discards bytes to roll back. On success land removes only the named ovnfs checkout (`--checkout NAME`, or `--patch` inside a checkout); without a name it reports matches and removes nothing, and `ovnfs rm <name>` is for abandoned ones. All files inside a removed checkout, including untracked and ignored ones, are removed with it. On refusal the worker's ovnfs checkout remains intact for inspection.

`PUSHED` requires origin main, local main, and the landed paths' index and
working tree to agree with the captured worker tip. The lock serializes
this verb, not arbitrary Git clients or editors: existing main custody and
publication protections remain required. No reservation guard is retired.

## `omp-kit save`

`omp-kit save -m MSG -- PATH...` is a lead-only recovery adapter for already-present,
authorized integration paths in the canonical checkout. It runs the same
owner, reservation, hook and push checks as path-mode land, with apply and
confirmation implied. Workers commit in their own ovnfs checkout and hand that
checkout to the lead; they do not use `save`.
It prints one line, `SAVED <sha> on origin in <n> s` or `REFUSED <code>: <remediation>`,
keeps land's exit code, and adds a `save` object under `--json`. Each save appends
`{ts, repo, sha, outcome, code, elapsed_s}` to `<git-common-dir>/omp-kit/save.log`.

## Selected-hunk patch mode

`omp-kit land --patch FILE --message MSG --apply --yes` reconstructs the caller's
selected hunks onto freshly fetched `origin/main`, rather than staging whole
shared-worktree files. Supply a standard `a/` / `b/` unified diff whose paths
are covered by the caller's current exclusive reservations. New files work;
`--patch` and `--paths` are mutually exclusive. Patch mode accepts an
optional `--base SHA`: the commit the patch was produced from. Land checks
the patch out on that tree and requires it to apply cleanly there — proof
the patch was authored on it — then records `Authored-On: SHA` in the
commit message itself, so ordinary edits carry an explicit proven base.
`--base` must be an ancestor of (or equal to) fresh `origin/main`, or land refuses as `LAND_BASE_NOT_ANCESTOR` before creating any commit. A patch that does not apply to the base, or an unknown
base, lands nothing; path mode does not supply source-checkout provenance.

For a current non-linked checkout, the stale-worktree hook records a missing
`Authored-On` trailer from `HEAD` only after the whole commit passes. It never
replaces an explicit claim or infers a base for linked source checkouts.
Release metadata messages keep their explicit `Supersedes` scope instead.
When `omp-kit land` reconstructs a patch, the target checkout's `HEAD` is not
an authoring base. Land still needs explicit provenance for peer-line edits.
Stale file timestamps and restoration checks still refuse regardless.

The patch is limited to 4 MiB. The bytes read and parsed are the bytes applied:
replacing the file during fetch cannot introduce an unselected hunk.
Git's three-way application preserves newer, non-conflicting origin content.
A non-applying patch or conflict names the affected files and hunks and creates
no commit. An origin advance during construction refuses publication without
retry or force; a constructed candidate can still exist locally.

Patch mode leaves the caller's local `main`, shared index and worktree unchanged.
`PUSHED` confirms the exact checked candidate on origin, not local catch-up;
inspect `base`, `localMain`, `commit` and the phase evidence separately.
Path and patch modes are lower-level integration adapters, not worker editing
routes. Use the committed-checkout review route above for ordinary work; patch
mode alone does not establish full UDS adoption or replace its reviewed publisher.

## Exact-parent mode (LANDSIBLING1)

A repository declares its pull-request CI gate in `.omp/pr-ci.json` on
`origin/main`. Its optional `required_checks` array (alias `checks`) names the
checks that must each have a passing row in the declared workflows; when the
array is absent, every job of the trusted workflow file at
`origin/main:.github/workflows/<workflow>.yml` must have a passing row and any
missing, skipped, cancelled, pending or failing job refuses the reuse. The
batch default and kit-default routes keep the legacy `cli-contracts` join.

`omp-kit land --exact-parent SHA --apply --yes` publishes one already-reviewed
commit whose sole parent is fresh `origin/main` while the canonical local
`main` holds unpushed commits that must stay held. Path and patch modes refuse
that state (`LAND_BASE_ADVANCE_REFUSED`) because they build the commit on local
`main`, and pushing local `main` would send the held commits too. The
shared-main pre-push member admits a push only when the pushed commit is on
the pushing repository's own `main`, so land does not relax it: it opens a
private ovnfs checkout at the commit (`ovnfs new --name exact-parent-<sha12>
--rev SHA`), sets that checkout's own `main` to the commit and publishes from
it. A real ovnfs checkout carries no `hooks` directory, so no pre-push member
runs there (the first release of this verb assumed it did and published
ungated; 2026-11-20). Land therefore runs the repository's own gate itself,
before anything is created: where `scripts/fresh-gate.sh` exists it is run on
the exact candidate in the canonical repository (`sh scripts/fresh-gate.sh
--commit SHA`) and the commit publishes only on its `FRESH-GATE: GREEN
commit=SHA` line with exit 0; anything else is `LAND_PUBLICATION_REFUSED`
with the gate's own last line, before the private checkout exists. The
deadline is `OMP_KIT_LAND_EXACT_GATE_DEADLINE_S` (integer, 1 to 7200,
default 2400). A gate that ends `FRESH-GATE: UNQUALIFIED` (exit 76: a changed
file's CPU time is over its ceiling on a run whose load put it outside the
qualification envelope, so it is neither RED nor GREEN) is the one verdict a
quieter machine decides, so land passes the gate `FRESH_GATE_QUIET_WAIT_S`
(the deadline less 600 s; 0 turns it off) and the gate waits for 1-minute load
below half the cores and reruns itself; still unqualified at the end is a
refusal like any non-GREEN. A gate that ends `FRESH-GATE: UNJUDGED` (exit 77: a
test run exited non-zero without naming a failing test, so a file that did not
complete is the whole evidence) is refused as `LAND_FRESH_GATE_UNJUDGED` rather
than `LAND_PUBLICATION_REFUSED`: nothing was judged, so the candidate is retried
as it stands and no bead's rework is charged for it. The retry is bounded: after
three consecutive deferred ticks for that same refusal the run ends
`BLOCKED:land-fresh-gate-unjudged`, naming the gate step, file and signal it
could not judge (`UNJUDGED_MAX_TICKS`; `PIPELINE_DEFER_MAX_TICKS` sets the
budget for other deferral causes). The gate's GREEN row also
lands in the canonical
ledger, which is what the `br` handoff check reads. A repository without the
script is unchanged.

Gates kept: the commit must name a sole parent equal to the freshly fetched
origin tip. When it does not, land no longer hands the work back for a hand
rebase and a second full gate: it fetches, re-parents the same patch onto the
fresh tip without a working tree (`git merge-tree --write-tree` is the
three-way merge `git rebase` performs, then `git commit-tree` carries the
author's name, email and date and the original message byte for byte, with the
land process as committer at the time it ran — the commit says who re-parented
it, and never claims the original committer made bytes they did not). It then
proves the result is the reviewed patch with `git range-diff <old
parent>..<candidate> <new tip>..<rebased>` (one commit pair printed with `=`,
so hunk offsets may move but no patch line may differ) and computes
`git patch-id --verbatim` over the same full-index diffs: a changed hunk,
context line or whitespace changes that id and refuses with the range-diff
output, while a different index blob from a moving base does not. Land
re-tests the successor's merged tree with the tests selected for its changed
paths by `scripts/affected-tests.ts`: every selected test must run and pass; a
red test is `LAND_EXACT_PARENT_REBASE_RETEST_FAILED` and publishes nothing.
When no selector exists, no changed paths exist, or the selector names no test,
the re-test is `UNRUN` and the full gate runs on the successor instead of
carrying an old verdict. A recorded gate verdict is carried only when the
re-test ran at least one selected test and no reviewed path changed on trunk;
otherwise the full gate runs on the successor. In a repository where J-34
applies — one whose commits are pull-request-CI scoped — a successor whose
patch is not byte-identical to the reviewed patch, or whose reviewed path
changed on trunk, stops with `LAND_EXACT_PARENT_REBASED_NEEDS_REVIEW` and
publishes nothing; it cannot inherit the approval. A repository without
pull-request CI keeps its inapplicable semantics. Land re-parents and retries
on that commit, at most twice. Both tip refusals count — the parent check
before the gate and the publication check that catches a tip moving under the
gate — and every other refusal class is unchanged. A rebase that would change
a hunk is `LAND_EXACT_PARENT_REBASE_CHANGED` — a new diff needs a new review,
never a silent land — and a conflict is
`LAND_EXACT_PARENT_REBASE_CONFLICT`, naming the files; either refuses before
any ref, checkout or publication is created.
`LAND_EXACT_PARENT_NOT_TIP` is the terminal refusal for a tip that moved again
after both re-parents.
range-diff renders a binary blob as `Binary files differ` and cannot tell two of them apart, so the
re-parent also compares each side's raw blob and mode identity (`git diff-tree --raw`, with the binary
paths read from `--numstat`): **a path git calls binary must publish exactly the reviewed blob**, whatever
its base did — a merge driver can build a third blob that nobody reviewed — and a text path that publishes
a different blob is refused unless its base blob moved, which is the legitimate re-parent whose hunk
offsets shifted. Either way the refusal is `LAND_EXACT_PARENT_REBASE_CHANGED`, even though the patch text
matched.

**The verbatim patch-id is the oracle that binds**: `git range-diff` and the
full-index diff sha256 still travel in the response and in a refusal, so a
reviewer sees exactly what moved; the verbatim patch-id ignores hunk offsets
and index lines but not whitespace or changed text, so a re-parent that only
moved hunk offsets or base blobs keeps the same patch-id. The result records
the patch ids and the `reviewed_diff_sha256` / `published_diff_sha256` side by
side — an audit can see that the approved hash is not the published one
without losing the proof that the change bytes are the same.
Every attempt that found the parent moved keeps its own row in the land tip ledger —
`NOT_TIP` for the check before the gate, `TIP_MOVED_DURING_GATE` for a tip that
moved under it — so the discarded time stays visible.

`refs/omp-kit/land-candidates/<sha>` is land's own bookkeeping: a commit it is about to publish
or re-parent is pinned there under its full resolved commit id, so a concurrent `git gc --prune`
cannot take the object away while a checkout or a retry is about to use it. The `--exact-parent`
value is resolved once to that full id, so an abbreviated name creates, records and deletes the
same pin as the full one. Publication prunes the pin it published; a refusal may keep one; a pin
that was already there when a land started belongs to whoever made it and is not that land's to
remove. `git for-each-ref refs/omp-kit/land-candidates` lists the namespace, and
`git update-ref -d <ref>` removes an entry that is yours. When a land cannot delete a pin it made,
its refusal keeps its original remediation and appends the ref and that command. The caller must hold current exclusive
reservations on every path
the commit changes, and the actual-parent qualification and the registered
`.omp/push-check` run on the exact candidate as in every other land mode.
`--message`, `--paths`, `--patch`, `--base`, `--review`,
`--bead`, `--checkout` and `--keep-checkout` are refused: the commit's own
message and bytes publish unchanged. The commit must exist in this repository
(`git fetch CHECKOUT SHA` brings its objects).

After a `PUSHED` result land removes the private checkout and runs an
ordinary converge in the canonical repository, which merges origin's commit
into local `main`; the held commits stay where they were and stay unpublished.
The result reports `exact_parent` (candidate, base, checkout, whether it was
removed), `exact_parent_rebase` when a re-parent happened (attempts, the
reviewed root commit, the re-parented commit, the tip it now sits on, the
`range-diff` verdict `IDENTICAL`, the commit pairs compared, the verbatim patch
id, inherited trunk paths, the selected-test re-test and the reviewed and
published full-index diff sha256), `exact_parent_receipt` (old and new sha,
old and new parent, reviewed and published diff sha256, verbatim patch-id,
inherited trunk paths, re-test status and the gate verdict, including whether
it was carried or run on the successor) and `local_reconcile` (converge state,
applied, new head, reason). The pipeline's bead comment records the receipt's
old and new sha, verbatim patch-id and re-test result, as does a break-glass
land's bead comment.
A failed reconcile leaves `PUSHED` standing and names the converge command to
run. Remove the verb if it ever publishes a commit that is not a descendant of
the remote tip.

### Merge-queue mode (LANDQUEUE1)

`omp-kit land --exact-parent SHA --queue --approved-diff SHA256 --apply --yes`
lands a reviewed single-commit candidate whose parent is an *ancestor* of
`origin/main`, binding the approval to the patch instead of the sha. The digest
is the reviewer's own: sha256 over `git diff <candidate>^ <candidate> --`.

When the tip has moved, the queue re-parents through the same `merge-tree`,
`git commit-tree`, `git range-diff` and verbatim patch-id prover exact-parent
mode uses, and refuses by name for a real conflict, changed patch or inherited
trunk change:
- `LAND_QUEUE_NOT_SINGLE_COMMIT` when the candidate is not one commit;
- `LAND_QUEUE_DIFF_CHANGED` when the reviewed patch's sha256 is not
  `--approved-diff` (re-review the diff, or pass the digest that was reviewed);
- `LAND_EXACT_PARENT_REBASE_CHANGED` when the verbatim patch-id changes on
  re-parent, carrying the `git range-diff` output for the reviewer;
- `LAND_EXACT_PARENT_REBASE_CONFLICT` when the merge conflicts;
- `LAND_QUEUE_INHERITED_TRUNK_CHANGE` when trunk changed a path the reviewed
  patch also touches, so merging would publish trunk content no reviewer saw;
- `LAND_EXACT_PARENT_REBASE_RETEST_FAILED` when a selected test on the merged
  tree is red; a zero-selected or unreadable re-test is `UNRUN` and runs the
  full gate instead of carrying a verdict.
If a gate verdict was already earned for the verbatim patch-id and the
selected-test re-test ran at least one test, the queue carries it instead of
rerunning the parent's gate; otherwise it runs the full gate on the successor
and publishes it only when that gate is green. Both shas, both diff digests,
the patch-id, inherited trunk paths, the re-test and the `range-diff` verdict
are recorded in `exact_parent_queue` beside `exact_parent_rebase` and
`exact_parent_receipt`. A candidate whose sole parent is already the tip lands
through the ordinary exact-parent path unchanged.

Each `--queue` land records a durable ticket before its first gate and waits
for the earlier tickets to finish. Position counts the current holder as
first. Progress goes to stderr, leaving `--json` stdout as one response.
On admission, `data.land_queue` records the position and holder at join.
If the wait expires, `LAND_QUEUE_WAIT_TIMEOUT` names the ticket, last
observed position and holder (candidate and PID), also in `data.land_queue`.
That ticket leaves the queue without publishing. Set
`OMP_KIT_LAND_QUEUE_WAIT_S` to limit the wait (default 2400 seconds, maximum
7200, also capped by the exact-parent gate budget). A duplicate live ticket
is refused. A stale ticket is retired only when its process incarnation is
proven gone; if ownership cannot be proved, land refuses rather than
skipping it.
`--approved-diff` without `--queue` is `LAND_QUEUE_APPROVAL_UNUSED`, and
`--queue` without `--exact-parent` is `LAND_QUEUE_REQUIRES_EXACT_PARENT`.

## Review mode (LANDPIPE1)

`omp-kit land --checkout NAME --bead ID --review auto --message MSG --apply --yes`
lets the project lead integrate a committed worker checkout in one act: it replays
acceptance boxes in the checkout, runs one independent-session review through
the native reviewer (`omp -p`, launched by the landing seat; a separate session
alone does not establish a non-author review), records the verdict as
`Review-Session:` / `Review-Verdict: LAND` trailers, reserves the touched
paths for the landing seat on the local Board, then lands through the single
publisher. `LAND` can publish; `FIX`, a refused land or an unparseable
verdict lands nothing. Read `land-review-<bead>.md` in the worker checkout
and relay actionable findings to the author on the Board. Foreign exclusive
holders fail fast before any review, and the reservation is released on each non-land
exit.
The review prompt carries the bead, the checkout diff and the replay log
as fenced untrusted data, and asks for findings plus a final line that is
exactly `VERDICT: LAND` or exactly `VERDICT: FIX`. The non-author gate stays
`omp-kit verify` at close.

## Full-suite verdict (LAND1)

The full-suite verdict for the exact tree (`scripts/full-suite-verdict.sh`) gates the release:
`scripts/release-local.sh` refuses unless the source tree has a reusable main-role PASS, and
`omp-kit land` requires it in its publication admission. A push runs the focused suites
`fresh-gate.sh` selects and prints `DEFERRED full-suite-verdict` with the command to run before the
release, so a push takes minutes (GATESPEED1, J-2026-10-31-09); `PRE_PUSH_FULL_SUITE=push` runs the
complete suite inside the push again. The focused suites never substitute for this verdict.

When a push changes executable judging inputs, the adapter runs the committed base's
`fresh-gate.sh` against the candidate archive before running the candidate's own gate.
This includes both gate scripts, `scripts/check-*.sh`, their runner/helper dependencies,
the compiled CLI source tree, dynamically selected tests and their fixtures, and judging
configuration. Selection uses the adapter's own path set, never candidate code.
A candidate that deletes or replaces a gate step with `exit 0` still faces base policy;
neither run reads dirty working-tree gate code. Other changes run the unchanged candidate
gate once, without an additional base fresh-gate invocation.
The candidate must always pass its own runner and checker contracts. Base-focused results
are separate and never stand in for candidate main-role qualification. With no remote base
(an initial push), only the candidate gate is available.

Measure five real local fixture pushes per change class (ordinary and gate-editing):

```sh
nice -n 10 sh -c '. ./tests/cli/pre-push-gate-fixtures.sh; latency_pushes' tests/cli/pre-push-gate.test.sh
```

Each sample publishes a new commit to a disposable bare origin through the real adapter;
output includes elapsed time, exit status, base-run count and machine load. The probe is
separate from the test entrypoint; it never substitutes for the contract suite. These tiny
fixture policies measure transport/adapter overhead, not production fresh-gate duration.

The complete declared suite is every bun test under `tests/cli`, `tests/fleet-guard`, `extensions` and `src`,
every shell suite `tests/cli/*.test.sh`, and every python suite under `tests/cli`, `tests/scripts` and
`tests/kit-gate` (`*_test.py`, `*.test.py`), run against the exact-commit archive. (`extensions` and `src`
held 54 bun test files, and `tests/kit-gate` one python suite, that no CI group runs; before CATALOG1 the
verdict never judged them.) Rows of
`scripts/gate-ci-only.tsv` defer those files only in base-role local checks. The one main-role
qualification runs every declared file, including the manifest rows, from a Git-initialized
exact-commit export. Its main-role PASS is the release qualification; no second CI-only
judgment is required. No focus selection, wall-budget deferral or unrelated success substitutes for it.

Each reusable verdict is keyed by a four-part identity:

* `tree` — the Git tree object of the exact candidate commit (exact source bytes).
* `role` — `base` judges a proposed commit using the base revision's gate; `main` judges a
  commit already on main using its own gate. Their verdicts never satisfy each other's lookup.
* `checks` — a path-and-byte digest of the full judge and its transitive helpers,
  fresh gate, budget CLI/configuration, temporary-directory helper, and CI-only manifest.
  `python3 scripts/suite-metrics.py identity --root . --scope full` prints this identity;
  changing any bound bytes invalidates earlier results. The judge exported by `land` comes
  entirely from the authoritative base, never the working tree.
* `runtime` — OS/architecture, Bun and Python versions, plus a digest of runner-affecting
  environment inputs (`PATH`, `LANG`, timeout and optional `FULL_SUITE_RUNTIME_ID`).

A repeated identical tree under unchanged role/check/runtime identity reuses the recorded
verdict without rerunning — `PASS` publishes, `FAIL` refuses. A changed tree, judge, role or
runtime never reuses. Schema-v3 evidence contains exactly one complete measured record for every
declared file, including files covered by the same-tree focused pass. Missing records, unknown
source closure, producer-identity mismatches, and older aggregate-only entries are cold. A
timed-out or incomplete execution retains its partial log but writes no reusable verdict; a
completed failing execution remains a reusable `FAIL`, never a `PASS`.

Each cache entry records the SHA-256 of its paired `.log`. A missing or altered log invalidates
the entry and forces a complete rerun; no verdict is reused without matching raw suite evidence.

The store is shared by checkouts with the same canonical Git origin, outside every checkout.
By default it is `$XDG_STATE_HOME/omp-kit/full-suite-verdicts` (or
`$HOME/.local/state/omp-kit/full-suite-verdicts` when unset), partitioned by repository identity.
`$XDG_CONFIG_HOME/omp-kit/full-suite-verdict.json` may set an absolute `store_root`; the
`FULL_SUITE_VERDICT_CACHE_DIR` environment variable overrides that location for a process. The
store is never committed. Pruning entries only costs a rerun. The suite is bounded by
`FULL_SUITE_TIMEOUT_SECS` (default 1800) and runs at nice 10 inside the gate's own admission.
One full suite runs at a time on the machine, whatever launched it (SUITESERIAL1): after a cache
miss the judge takes the suite lease (`scripts/suite-lease.sh`). A request for the exact tree and
role already running joins that run and reads its verdict; any other request waits in a bounded
queue or exits 75 with `SUITE_LEASE_QUEUE_FULL` or `SUITE_LEASE_WAIT_TIMEOUT`
(`FULL_SUITE_LEASE_QUEUE_MAX`, default 3; `FULL_SUITE_LEASE_WAIT_SECS`, default 3600). A suite
uses at most 6 inner workers, whatever `FULL_SUITE_JOBS` asks for.

Inspect stored entries with `omp-kit full-suite verdict list [TREE] [--repo PATH]`; use
`omp-kit full-suite verdict get TREE [--repo PATH]` for one tree. Listing includes invalid
records and reports tree, judge role/check identity/runtime, verdict and integrity status.

### Measured test budgets

Each file records its runner, exact argument vector, elapsed milliseconds, CPU time,
exit code, producer identity, output digest, and conservative whole-source-tree closure.
The verdict also records stage/run wall time, start/end load, and the actual worker counts.
`<record>.timings.<pid>.csv` sits beside each verdict, with `stage`, `file`, `elapsed_s`, `rc`,
`workers`, `load_1m`, CPU, command, judge, and closure columns.

Complete runs refresh native Bun `{"version":1,"files":{"path":milliseconds}}` maps in
`<store>/timings/core-test-timings.json` and `script-test-timings.json`; unobserved entries
are retained, as with Bun's `--update-timings`. The external maps survive archive cleanup and
are shared by checkouts of the same repository. The fresh-gate ledger remains
`<git-dir>/omp-kit/fresh-gate-runs.jsonl`; it records the terminal gate outcome and whole-gate
interval, separately from per-file test stages. An archive-only fixture does not write the
checkout's operational ledger unless explicitly requested.

`.github/test-budget.json` declares the 600-second push-p95 requirement, 900-second cycle
requirement, and the **starting heuristic** of 225 seconds per file (`full_cycle_s / 4`).
The fresh gate compares actual file-process duration to that cap; `OVER_BUDGET` names the
file, measurement, and cap even when the test itself passed.

```sh
bun scripts/test-budget.ts --derive --check
bun scripts/test-budget.ts --derive --check --workers 4 --timings-dir PATH
bun scripts/test-budget.ts --derive --verdict-history arrival-service.json --json
```

Default derivation prefers the durable cache maps when both exist, otherwise `.github`.
It reports recorded work `W`, longest file `p_max`, worker count `m`, all three budgets,
and the necessary lower bound `max(W / m, p_max)`. Exceeding either the file cap or cycle
lower bound fails the check. This is not a sufficient scheduling bound or a p95 guarantee.
If neither location has both timing maps, derivation refuses instead of inventing
durations. A complete measured full-suite run must supply the missing observations;
legacy aggregate-only verdicts cannot seed per-file maps.
Arrival/service history contains `{arrival_ms,service_ms}` samples; without measured
history, utilisation/variability remain `NOT_MEASURED`. The initial cap is not presented
as distribution-derived.

The ordinary regression uses a tiny fixture-only cap. The optional literal boundary
smoke runs a 10-second control, a 300-second file refused against the unchanged
225-second cap, and that same 300-second file through a fixture-only gate with budget
enforcement removed. The original refusal assertion must reject the mutant's successful
result. Allow about 11 minutes; the opt-in test has a 720-second harness timeout.

```sh
OMP_KIT_LITERAL_SUITE_BUDGET=1 bun test tests/cli/fresh-gate.test.ts \
  --test-name-pattern 'SUITEBUDGET1 literal'
```

`omp-kit land journal recover [--repo PATH]` is the separately authorized recovery/rotation verb for the land publication journal at `<git-dir>/omp-kit/land-tip-events.jsonl`. It acquires the exclusive kernel journal lock, validates the existing file, archives the full current bytes to a sibling file, and atomically replaces the journal with a compacted one that preserves every `TRANSPORT_INTENT` and `PUBLISHED_RECEIPT` row byte-for-byte in original order while archiving terminal telemetry (`NOT_TIP`, `PUBLISHED`, `TIP_MOVED_DURING_GATE`). It never pushes, fetches, verifies or closes, and it refuses corrupt, truncated, unknown or lock-held states with zero journal write.

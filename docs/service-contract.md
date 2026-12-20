---
status: current
---

# SVC1 service job contract (box 1)

Bead: `ompkit-rc-epic-land-fix-release-dogfood-rz5.113`. Every recurring piece of
the plan ships as an `omp-kit service` job (launchd on macOS, systemd user
timers on Linux), not a hand-rolled cron or a pane loop. This doc is the
contract; `service doctor` enforces it item by item.

## Contract items and their doctor checks

| # | Contract item | Status | Doctor check (`service doctor`) |
|---|---|---|---|
| 1 | install = render, diff, backup, bootstrap, verify, with receipt; `--dry-run` previews | IMPLEMENTED (`src/service.ts` `installService`, `planInstall`; cli `serviceCommand`) | `plist-present`, `plist-valid`, `plist-matches-renderer`, `loaded`, `binary-resolves` |
| 2 | uninstall restores (backup kept, bootout verified) | IMPLEMENTED (`uninstallService`, `uninstallSystemd`) | `plist-present` / `unit-present` after the fact |
| 3 | refuses a label loaded from another plist unless `--replace` | IMPLEMENTED (`LABEL_LOADED_ELSEWHERE`, both platforms) | `loaded` (path-mismatch FAIL) |
| 4 | off switch per job: uninstalled, or a disabled flag; off means no run and no receipt | WIRED: `service run` checks `readJobOff` first per job; OFF writes no receipt | `service run <job>` with `<job>.off` present |
| 5 | RunAtLoad false | RESOLVED: defs are `runAtLoad: false`; enforced by `contract-run-at-load` (see below) | `contract-run-at-load` (`src/service-contract.ts`, wired into `checkService`) |
| 6 | ProcessType Background | IMPLEMENTED in renderer | NEW: `contract-processtype` |
| 7 | explicit absolute PATH/HOME from config | IMPLEMENTED in renderer | NEW: `contract-env`, `contract-systemd-env` |
| 8 | no secrets or secret paths in the plist/unit (PUB1) | IMPLEMENTED by convention only | NEW: `contract-no-secrets`, `contract-systemd-no-secrets` (reuses canonical `looksSecret`, `src/mcp-sources.ts`) |
| 9 | single-flight lock: overlap exits SKIPPED-OVERLAP | SOURCE: per-job kernel-serialized claim updates; live or unknown holders are never age-stolen; release is fenced to the acquired nonce and directory identity. Installed qualification remains `rz5.113.1`. | `service-run.test.ts` and `service-run-admission.test.ts`: aged live keeper, unknown probe, replaced claim, same-clock reacquisition, and competing owned processes |
| 10 | load gate: measured CPU >= 80% busy (idle below 20%), or 1-min load >= 3.75x cores whatever the CPU reading, writes SKIPPED-LOAD and no work; heavy steps via `omp-kit heavy` at nice 10 | WIRED: `service run` gates on entry through kitlib `loadBlockReason` (real CPU tick sample and loadavg, `OMP_KIT_LOAD_OVERRIDE` and `OMP_KIT_CPU_BUSY_FAKE` test seams); skip writes receipt, no work | planted e2e high-load in `service-fleet.test.ts`; planted CPU-saturation in `admission-cpu.test.ts` |
| 11 | per-run time cap: kill past the cap, record TIMEOUT | WIRED for subprocess jobs (`omp-watch` via `runWithCap`+SIGKILL, per-job caps below cadence); in-process jobs are bounded by design, supervisor TimeoutStartSec covers installs | planted e2e TIMEOUT in `service-fleet.test.ts`; live `/bin/sleep` killed at cap |
| 12 | one receipt per run (job, version, start, duration, exit, outcome counts) feeding VALUE1 | PARTIAL: `scratch-reaper` + default jobs write `JobReceipt`; `load-watch`, `kit-update` do not | MISSING: `contract-receipt` (runtime; holder wires) |
| 13 | a failed action names path + reason in stderr and receipt | MISSING for `scratch-reaper` (`SCRATCH_APPLY_FAILED` counts only; live: exit 1 every run, unnamed) | Owned by REAP1 (`rz5.118`, blocks SVC1): fix lands there, this doc asserts it |
| 14 | logs rotated by doctor | IMPLEMENTED (`--fix` renames oversized own logs; `oversizedOwnLogs`, 50 MB threshold) | `log-dir-logs` |
| 15 | launchd macOS / systemd user timers Linux | IMPLEMENTED (si4 tracks Linux) | `unit-present`, `unit-matches-renderer`, `loaded` (linux) |
| 16 | one schedule owner per machine; doctor flags double scheduling | MISSING | MISSING: `contract-double-schedule` (runtime; holder wires) |
| 17 | fleet view: `status --all` / `list` report loaded, last exit, run age, run count, matching `launchctl print` | FIXED: parser accepts declared `--all`; rows carry loaded/lastExit/runs/last_run_at (box-2 commit) | `service status --all`, `service list` |

On macOS, uninstalling an installed job verifies a persistent launchd disable
and unload before moving its current plist to backup. A release refresh or
`service doctor --fix` leaves a disabled job alone. To restore a previously
uninstalled job, explicitly run `omp-kit service install JOB --apply --yes`;
the installer verifies that the label is enabled and loaded from the expected
plist. An unreadable disabled-state query does not authorize an automatic install.

## Agent Mail retention

The hourly `am-retain` job keeps the newest
`doctor/reclaimable/rotation-YYYYMMDDTHHMMSSZ` directory by its UTC name, not
filesystem mtime. Older rotations are permanently removed; the live database,
mail archive and unrelated directories are not retention targets.

Select the store explicitly when installing. Agent Mail reports its current
`storage_root` through the read-only `am doctor locks --json` interface:

```sh
store="$(am doctor locks --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["storage_root"])')" &&
AGENT_MAIL_STORAGE_ROOT="$store" omp-kit service install am-retain --apply --yes
```

Both native supervisors persist that approved scope. A manual
`service run am-retain` also requires `AGENT_MAIL_STORAGE_ROOT`; missing scope
refuses before deletion. The normal off switch, single-flight lock and load
admission apply. No Agent Mail CLI or Python interpreter is needed by the
running retention body.

The private `jobs/am-retain.log.jsonl` records each planned and completed removal
with its name and regular-file logical bytes. The intent is synced before
deletion. Links inside the selected store are not followed; an unsafe namespace
or unwritable record refuses, and the newest rotation is not walked. The receipt includes the
retention result. These records are not an undo copy.

## OMP session retention

The `session-retain` job reads the session producer's exact state schema and
latest committed `source.tick` from CC's state root. It does not consult a
staleness interval; ingestion proof is the matching byte frontier, not recent
producer activity.

The hourly `session-retain` job considers direct regular `.jsonl` files under
`~/.omp/profiles/*/agent/sessions` after their filesystem mtime is older than
14 days. Other agent or application session stores outside this tree are not
included.

A transcript is deleted only when the CC session producer's exact cursor
matches its canonical path, device, inode and current byte length, the producer
state has no pending intent, and the latest committed `source.tick` has the
same global byte position and no error. Missing, malformed or mismatched CC
evidence keeps the transcript. This is deliberately fail-closed; the job reads `cc.db` and
`producers/session.state.json` under the configured CC state root.

`jobs/session-retain.log.jsonl` fsyncs a planned record before unlink and a
removed record after it. The normal service admission and single-flight lock
apply. The receipt reports examined, kept and removed files; a retained
un-ingested file is not treated as deletion success.

## Cache, log and receipt retention

The hourly `cache-retain` job expires closed cache/log entries after 30 days
and ordinary receipts after 90 days. Registered namespaces are OMP's cache,
web cache, agent/profile caches and logs; the selected kit state's receipts,
operational receipts, job logs, composer, tracker-snapshot, reopen-rate and
diagnostics caches; and regenerable Chrome cache leaves. Browser discovery
includes named browser-profile stores and OMP headless daemon profiles.

An open profile is held whole. Unknown system-wide open-file evidence permits
no deletion. Symlinks, hard-linked files, login/configuration data, ownership
markers, SQLite sidecars and receipts with retained rollback backups are not
ordinary expirable entries. A reusable bundle is retained if any descendant
is fresh. Session journals remain the separate `session-retain` job's concern.

The normal off switch, load admission, keeper and single-flight rules apply.
A keeper-bound SDK worker has a 120-second deadline; timeout or incomplete
output cannot report successful completion. Planned deletion records are
fsynced before removal, and identity plus descendant freshness are rechecked
after that append. Counts retain completed effects if later journaling fails.

The job reuses 32 daily journal slots under `jobs`, bounding stable SDK lock
inodes without unlinking them. An 8 MiB journal admission budget refuses new
removals when full; completion records for already-planned effects remain
allowed. Closed old journal slots also follow the job-log expiry policy.
Installing or activating the schedule remains an explicit operator action.

## Stash retention

The stash janitor core (`src/stash-janitor.ts`, `runStashJanitor`) archives and
drops git stashes whose commit is more than 30 days old. It has no schedule of
its own, and its default is a dry run: without `apply` it writes no ref, file
or manifest and drops nothing, and still reports the counts per repository.

Repositories come from `OMP_KIT_STASH_REPOS` (a path-delimiter list) alone when
it is set; otherwise every `~/Developer/*` directory with a real `.git`, every
repository `fleet-watch.json` names and `~/.claude` when it is a repository. A
repository and its worktrees share one stash list and are visited once.

With `apply`, each old stash goes through four steps in order, and a failure at
any step keeps the stash and is reported as that repository's failure:

1. a backup ref `refs/stash-backup/<YYYYMMDD>/<NNN>` pointing at the stash
   commit, read back before the next step (`<NNN>` is the stash's index);
2. the stash's diff (`git stash show -p --binary --include-untracked`),
   written atomically to
   `<state>/stash-archive/<YYYYMMDD>/<repo>-<8 hex>/<NNN>.diff`; an empty or
   failed diff, or one larger than 64 MiB, keeps the stash;
3. an `archive` row appended and fsynced to
   `<state>/stash-archive/<YYYYMMDD>/manifest.jsonl`;
4. the drop. `git stash drop` takes an index, so the list is read again, the
   stash's current index is dropped, and the sha git prints is compared with
   the intended one. If another stash was dropped because a concurrent
   `git stash` moved the index, it is stored back at once under its own
   message, and the old stash waits for the next run. A `dropped` row follows
   a verified drop.

A dropped stash is restored with `git stash store -m <message> <sha>` using the
sha in its manifest row, for as long as its backup ref exists.

The janitor ages out its own backups on every `apply` run: backup refs whose
date is more than 90 days old are deleted with their old value checked, then
the matching `<state>/stash-archive/<YYYYMMDD>/` directory (diffs and manifest)
is removed. Each removal is recorded in `<state>/stash-archive/prune.jsonl`
first. A stash is therefore recoverable for at least 120 days after it was
made. An archive directory stays while a backup ref of its date could not be
deleted, or while any repository in the run could not be listed, timed out or
was not reached.

## Fleet lesson report producer

`service run fleet-lessons` runs the existing `omp-kit.fleet-lessons/v1`
producer in a keeper-bound, capped child; it does not substitute the matcher.
Cross-repository groups can create open `uphill,lesson` intake beads only in
the configured intake tracker, which must also be registered by a configured
repository. This check precedes producer writes.

Native intake and grade-marker reads request the complete inventory. Malformed
records, partial pages, nonzero offsets and inconsistent supplied totals are
not an authoritative empty inventory: intake creation is held and the report
names the failed input. Classifier shadow output remains advisory; `mode = "off"`
disables that optional request.

The compiled-CLI fixture exercises real native intake creation/readback,
replay deduplication and registered-only writes. Missing planning inputs still
produce a `BLOCKED` report and failed job receipt, not a healthy planning claim.
Fixture evidence does not qualify an installed release or authorize activation;
the broader learning and skill-admission criteria remain separate.

The managed report also records `cass_freshness` before surveying lessons.
Freshness compares `index.last_indexed_at` with the newest organic OMP,
Claude Code or Codex session file mtime, not `fresh=true` or an age counter
alone. Session metadata is observed after the status command, so files arriving
during that command are not hidden by an earlier scan. A missing database
fingerprint binding, partial/hollow/incompatible index, malformed status,
incomplete source scan or exhausted status budget stays `UNAVAILABLE`;
a stale checkpoint, mismatched fingerprint or active lexical rebuild stays
`STALE`. Its `FRESHNESS` warning includes both timestamps and the declared
rebuild PID/start-age when available. A reported PID is not an independently
verified live lock holder, and missing ownership remains unknown.

The metadata scan has a two-second budget; `cass status --json` and the
entire lexical fallback each have ten-second budgets. On stale/unavailable
status, fixed-string `rg` searches only session files modified in the last
24 hours, in batches of at most 128 paths to bound argument size. The report
retains matching filenames, scope and exits, never transcript text. A failed
or partial fallback is not an empty successful census. This preflight never
indexes, repairs, starts a daemon or promotes a skill. Report generation's
`run_status` still describes the existing registered lesson/planning producer;
it does not certify CASS freshness, corpus coverage, skill use or learning.
The read-only `fleet-lessons --project` path does not run this source scan.


### Advice currency and read-only replay

`omp-kit fleet-lessons [--project PATH]... --json` reads selected repositories
without running a service, classifier request or tracker intake. The managed
job and this read-only path share the same currency resolver. Only `active`
rows feed advice groups, intake plans and failure-class remediation; raw
`logged_since_last_report` remains an audit stream, not current advice.

Each repository exposes `active`, full-row `history`, `unresolved` with
reasons, invalid-line diagnostics and document-anchor notes. `entries_total`
counts parsed input rows, including check-ins; invalid rows remain in the
separate diagnostics. `history_count` counts retired advice and correction
audit rows. Check-in activity/doctor consumers continue
to use check-ins, not advice currency.

`lessonIdentity` identifies an actor. A record reference is instead
`lesson_<sha256>` of the fixed `omp-kit.lesson/v1` string/null tuple:
timestamp, repository, agent, pane, model, kind, class, what, evidence,
applicability, proposed fix and bead. Correction records append their
`corrects` target to that tuple, so same-time corrections for different
originals retain distinct audit identities. Property order,
`superseded_by` and numeric telemetry are not identity. Changing that protocol
would break persisted references.

`superseded_by` points to a replacement record id or a repo-relative
`path#anchor`/`path:line`. The referenced old row becomes history only when its
replacement chain resolves. Missing targets or applicability and cycles stay
unresolved, never current advice. Document checks establish file existence
inside the repository only, including symlink containment; line/anchor
content remains explicitly unverified.

To retire an existing row without rewriting its bytes, use the public
append path:

```sh
omp-kit lessons add --kind CORRECTION --class STALE_TEXT \
  --what "Retire the earlier advice in favor of the current policy" \
  --evidence "path/to/policy.md:61" --applies-to fleet \
  --corrects lesson_RECORD_ID --superseded-by path/to/policy.md:61 --json
```

The correction must target an earlier advice row. The original record stays
intact in history; correction records never become advice themselves. New
records default to repository applicability; a missing legacy scope is not
silently filled in.

`tests/e2e/lessons-supersede.e2e.sh` exercises the real public report and
append paths with healthy, unresolved, document and correction fixtures. It
prints fixture hashes, exact argv, exits, dispositions and assertion totals.
Set `OMP_KIT_BINARY` for an executable or `OMP_KIT_CLI` for a source
entrypoint. `--mutants` builds an unchanged compiled control and three
in-memory source mutations before replay; run that build slice only under
normal heavy-work admission. Neither source fixtures nor those probes
qualify an installed release.

## Single-flight state and upgrade boundary

Each job keeps its claim in `<job>.lock/pid` under the private jobs directory.
The claim contains the keeper PID, acquisition time and a random per-acquisition
token. The token distinguishes two acquisitions by the same PID in one clock
tick; it is not a kernel process-start timestamp.

`<job>.gate.sqlite` supplies SQLite's cross-process `BEGIN IMMEDIATE` writer
lock around claim mutations. It stores no SQL authority or schema. Keep this
inode: unlinking it would split current and incoming callers into different
locks. A busy gate or an unreadable claim fails closed as `SKIPPED-OVERLAP`;
that result does not prove a job body ran.

Only `ESRCH` establishes a dead PID eligible for reclaim. Age, `EPERM`,
malformed records and old records without a token do not authorize takeover.
Legacy or unverifiable state needs owner reconciliation under quiescence,
not an automatic age-based deletion. A releasing handle cannot remove a
replacement claim, and SQLite rollback does not undo filesystem effects
already performed if a mutation fails.

The source regressions exercise owned fixtures and the actual source CLI
timeout path. They do not establish an installed binary's source binding,
authorize service activation or qualify production scratch reclamation.


## QoS classes (SVCQOS1)

Each job declares a scheduling class in `ServiceJobDef.qos`. `contract-processtype`
and `contract-low-priority` check the rendered plist against that class.

- `background` (the default; every job except cc): ProcessType Background, Nice 10,
  LowPriorityIO true.
- `deadline` (cc only): ProcessType Standard, Nice 10, no LowPriorityIO. A deadline
  job rendered Background FAILs `contract-processtype`.

Why cc is deadline-bound: its fast lane must finish in 10 s every 15 s, and its slow
lane in 50 s every 60 s. At load ~16-18, one session-collector pass took a median of
0.78 s under `nice -n 10` and 2.56 s under `taskpolicy -b nice -n 10`. collect_host
took ~4.0 s against ~8.5 s. Under background QoS the fast lane overran its budget.

What still bounds it: Nice 10 is kept, and its IO is never raised above the default
class. It only loses the LowPriorityIO throttle. Interactive work runs at nice 0,
so cc still yields the CPU to it under contention.

systemd: `renderSystemdUnits` emits no Nice, IOSchedulingClass or CPUSchedulingPolicy
keys for any job, so units are unchanged for both classes.

## Resolved: RunAtLoad

The contract says RunAtLoad false. `KNOWN_JOBS` rendered `<true/>` for four jobs
(scratch-reaper, fleet-watch, fleet-lessons, load-watch); the defs are now
`runAtLoad: false` and `contract-run-at-load` enforces it. Installed plists
rendered before the flip report drift (`plist-matches-renderer`) until
reinstalled; `contract-env` may also FAIL on those stale installs (they carry
`~`-rooted PATH entries the current renderer no longer emits).

## Box 2 (fixed)

`service status --all` / `doctor --all` reached their handlers after a generic
parser exemption (a subcommand declaring `--all` accepts the flag in place of
its positional); list/status rows carry loaded, lastExit, runs and receipt
last_run_at. Proven by `tests/cli/service-fleet.test.ts` including a
live-install planted test.

## Wiring (landed)

`checkService` concats `checkPlistContract` over the installed (or freshly
rendered) plist; `checkServiceLinux` concats `checkSystemdContract` over the
installed unit (or `renderedService`). Live proof: `service doctor kit-update`
reports all six `contract-*` checks. `service doctor --all` on Josh's machine
still needs stale installs reinstalled (drifted plists report
`plist-matches-renderer` until `--fix` rewrites them).

## Retired Fleet Watch service

Fleet Watch is no longer in the service job table and cannot be installed or
run through `service`. Its configuration remains project routing and admission
data, not a monitoring subscription. `project status` reports each seat's last
mail-wake outcome and timestamp instead; see [fleet configuration](fleet-watch.md).

The service contract reports `HOME`, `PATH`, and (for systemd) `TMPDIR`
separately, so a path failure is attributed to the field that failed.

## Native seat lifecycle

NATIVESESSION1 (`ompkit-1ra0d.37`) removes the kit-owned seat lifecycle daemon.
Tern owns session persistence; OMP owns goal get/create/pause/resume/drop.
The service registry cannot install or re-arm that retired daemon. Applied
service installation reconciles `RETIRED_JOBS` before its unchanged-byte fast
path: an installed legacy launchd definition is booted out, verified absent,
and moved to backup. The systemd equivalent disables/stops its units,
verifies they are no longer active or enabled, then backs them up. A still-loaded
job refuses installation rather than reporting success. Definitions loaded
from another HOME are not taken over.

No installed legacy definition means there is nothing for the installer to
migrate; an externally launched process or a loaded job whose owner already
deleted its definition still requires that owner's explicit stop.

A native owner pause remains a pause. A goal-less session remains goal-less.
Native goal suppression is not a reason to inject a timed continuation.
Tern window/daemon replacement does not reload code inside a running OMP.

Every daemon status row carries `liveness`. It is `LIVE` only when the job is
loaded with a pid, and `DEAD` when it is loaded without a pid or launchd reports
the label not found. Any other unanswered query is `UNKNOWN`.

## Jobs shipping through this contract

Each row ships in its own bead, whose acceptance names SVC1: value-table
(VALUE1 `rz5.110`), ecosystem-dogfood (VALUE2 `rz5.111`), mission-scoreboard
(MP5 `rz5.97`), adoption-replay (ADOPT1 `rz5.107`), skill-gap-mining (SM1
`ompkit-4gak`), load-watch (LOAD2 `ompkit-w559`), learning-digest (MP7
`rz5.99`), prompt-grade (PROMPT1 `rz5.105`). Fleet Watch's job has since been retired.

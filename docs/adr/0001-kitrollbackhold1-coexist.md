# ADR 0001: The rollback-postimage hold coexists with repeat suppression

Date: 2026-12-18
Status: accepted
Bead: ompkit-k8kx6 (rules ompkit-upgradeloop-qum98.15 KITROLLBACKHOLD1)

## Context

A scheduled update that compensated a bad release (KITREC1 partial auto-undo) could be re-activated by the next
scheduled run: the plan saw a newer target and downloaded it again. Two mechanisms now claim that ground.
KITUPDATEOMP1's repeat suppression is keyed on the (target, omp) tuple: a second run after an UNDONE for the same
cause skips without unpacking, transient causes retry after six hours, deterministic causes never do. It reads job
rows only, so it cannot see a compensation when the tuple changes (a new OMP version) or when retention retires the
job rows it reads. The saved KITROLLBACKHOLD1 candidate 1e0caf7f4c removed that machinery deliberately: its parent
4859973244 already contains newestRepeatForOmp, KIT_UPDATE_REPEAT_WINDOW_MS, repeatSuppressesForever and the
KIT_UPDATE_REPEAT_SUPPRESSED skip, so the deletion is a design claim this ruling rejects rather than an artifact of a
stale base. Applying the candidate today would also revert thirty-eight commits landed on main across eight of the
thirteen files it touches.

## Decision

Both mechanisms stay. Nothing is retired. The postimage hold is keyed on the verified restored activation postimage
(receipt before/after: version, sha256, binary path, monotone proof) and runs before replan or download; repeat
suppression stays keyed on the tuple and runs where it always did. The two assertions that remain in
tests/cli/kit-update-job.test.ts are covered, not replaced:

- "KITUPDATEOMP1-once: a second scheduled run after an UNDONE for the same cause skips without unpacking" (main
  :698) stays; the hold applies only to the compensated target at the same judged omp tuple, so a changed omp
  version still retries that target and a genuinely newer distinct target is admitted.
- "KITUPDATEOMP1-once: transient causes retry after six hours, deterministic causes never do" (main :863) stays;
  invalid or degenerate restored evidence is REFUSED as KIT_UPDATE_HOLD_INVALID before planning, for every target,
  so time alone never retries a deterministic proof failure.

KITROLLBACKHOLD1 is therefore a fresh implementation on current main, not a rebind of 1e0caf7f4c (kept as a design
reference at refs/review/ompkit-upgradeloop-qum98.15/cc-pause-pending). Its four acceptance groups are unchanged:
tests/cli/kit-update-job.test.ts with tests/cli/kit-update-job-deferred-live.test.ts, tests/cli/kit-update-reconcile.test.ts,
tests/cli/kit-update.test.ts (UNDONETARGET1), and tests/cli/retention.test.ts.

## Consequences

The updater can neither silently lose a hold (the postimage outlives the job rows and the tuple) nor silently
duplicate one (the tuple window still stops a plain repeat where no receipt exists yet). The cost is two state
reads per scheduled tick instead of one, and an implementer must keep the two keys distinct: tuple for attempts,
postimage for compensation.

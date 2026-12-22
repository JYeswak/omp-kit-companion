# Kickoff — OVNFSLEAK1

## What it is

Every ovnfs checkout an agent creates must have an owner and a finite life, and must leave no
unlanded commit behind. Today 1,925 checkouts and 1,910 patch-distinct stranded commits have
accumulated across the fleet because creation is uncapped, exit paths do not clean up, the single
reaper is disabled and cannot remove commits, and no census proves the count returns to baseline.
This work builds the enforced lifecycle (stamp at creation, cleanup on exit, preserve-then-reap,
census). Start cleanup immediately under the preservation and ownership checks. Run the proof
with exactly five concurrent sessions per repository; proof completion does not authorize or delay removal.

## Who uses it

- **Seat / pod boss (FoggyTower, RoseSquirrel, TealPuma, …)**: creates checkouts through the stamped
  verb, gets a per-seat cap, and relies on land/verify/pipeline/lane-exit to retire them.
- **Background lane (task builder, reanchor, reviewer)**: gets its checkout removed in a trap on
  success, failure, abort or timeout; an abandoned lane's checkout is preserved then reaped.
- **Chief / observer**: reads one census per hour: total checkouts, live vs orphaned, unlanded
  stranding, growth, lost-commit count; alarms on regression.
- **Release owner**: installs the release, then reads the immediate five-session proof per repo:
  omp-kit-companion, CFS and skill-library-growth.

## End state

- `ovnfs ls --json` total is flat or falling after the release while exactly five agent sessions overlap per repo.
- Orphaned checkouts holding unlanded commits = 0.
- Commits not on `origin/main` are reachable through `refs/omp-kit/preserved/<checkout>` (or a
  verified bundle in the archive) before any checkout is removed; lost commits = 0.
- Every land, verify, pipeline and re-parent exit removes its own checkout, verified by readback.
- The one hourly job `ai.zeststream.ovnfs-reaper` runs the kit reaper (not a second reaper), finishes
  inside its budget, and reports candidates/removed/preserved rather than 0 on timeout.
- The 1,925 legacy checkouts are driven down with preservation receipts; live lanes and the
  explicit keep list are untouched.

## Constraints

- Preserve exact commit reachability (including non-HEAD work) or demonstrate byte-exact content
  equivalence before removing custody. Inventory ignored/local-only files and staged index objects
  independently of `ovnfs diff`; restore them from verified custody or retain the checkout.
- Re-point the existing `ai.zeststream.ovnfs-reaper` label to the installed checkout executor.
  Read back one loaded service; no competing checkout reaper.
- Delete by instance ID and unchanged touched time after rechecking owner and content. Preserve each
  unlanded commit, verify restoration of nonempty work, and keep active, keep-listed and unknown rows.
  Measure capacity before archive admission and retire superseded copies under the plan's retention rules.
- Preservation/commit proof runs Studio-side (rch workers sync no `.git`).
- All local test/gate reruns follow J-2026-12-21-02/#217267: no Studio test-load loops; one
  verify per bead/sha; hosted CI or remote workers judge code.
- Work is planned through jeff-planning-enhanced, gets non-author plan review, converts once to
  beads, and lands through the normal review/land/verify route under the build freeze's
  OVNFSLEAK1 allowance.

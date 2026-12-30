---
status: current
---

# Adopting the bead gate in another project

Every measurement here was taken on omp-kit on 2026-12-09 and is reproducible with the command shown. The
point of the page is that a second project can copy the gate without copying the bugs.

## 1. What makes a bead admissible

Three things, and a bead missing any of them is either skipped or unverifiable:

1. **A `paths:` line in the description** — the lane reads only this line. Measured: 535 of 903 open+rework
   beads had none, and the lane's response was `PIPE SKIP ... no paths line; exit 0`, so they were invisible
   rather than blocked. `python3 scripts/bead-paths-census.py` prints `open-ish / with_paths / skipped`.
2. **A `control:` box with a runnable command** and **a `planted:` box that fails before the change.**
   Measured: of 106 P0/P1 beads whose named test file existed, **77 declared no planted command at all**.
3. **A close that a non-author can replay** — see the discrimination rule below.

## 2. The discrimination rule (the one that cost us a night)

> A non-zero exit from a filtered run proves nothing unless a test actually matched and failed.

`bun test -t NAME` exits non-zero when *nothing* matches, which is indistinguishable from a real failure if
you read only `rc`. The gate is therefore three-valued:

| bucket | test at HEAD | test against the parent module | meaning |
|---|---|---|---|
| PINNED | passes, ≥1 test matched | fails, ≥1 test matched and failing | the acceptance discriminates |
| VACUOUS | exits 0 but matched **0** tests | — | the bead's own command is broken |
| NOPLANT | — | — | no planted command declared |

Reference check: `sh scripts/plant-parent.sh <module> <SYMBOL> -- bun test ./<file> -t <name>` must fail **and**
the same command without the wrapper must pass. Measured on omp-kit: **PINNED 0, UNPINNED 29, NOPLANT 77 of 106.**
Zero. Every "verified by a non-author" signature on that population was a signature on prose.

## 3. The ladder, and how it is measured

Joshua's rungs: 20 consecutive closes that needed no human touch, then 50, then 100. `omp-kit pipeline stats`
now prints `streak: current=N best=M next=K` (STREAK1 `ompkit-nrwhy`). A close counts only when the ledger is
`CLOSED` **and** the verifier recorded `PASS`; any `BLOCKED`/`PARKED`/`CANCELLED` between closes resets the run.
Use `omp-kit pipeline stats --result-root <dir> --json` and read `streak`, not a hand-kept count.

For the tracker side of the same question, `omp-kit beads clean-closes --since DATE [--project PATH]` counts the
beads closed cleanly in a window and names every close that fails one clause in its own bucket:

| bucket | what the close failed |
|---|---|
| `no-evidence` | the close reason names no export sha, command-with-exit-code, or ledger row |
| `no-verifier` | no reviewer/verifier gate pass by an actor other than the assignee |
| `unpinned` | the bead declares no planted-parent command |
| `vacuous` | the evidence shows no matched-and-failed test at the parent (a zero-match filter is not a failure) |
| `reopened` | the bead was reopened after the close (proven by its closed-transition gate row; `br reopen` clears `closed_at`) |

It reads the tracker through `br`, never the checked-in `issues.jsonl`, so a stale JSONL cannot inflate the count.

## 4. Capacity: measure admission, not ambition

Run the census before considering a concurrency change: `python3 scripts/bead-paths-census.py`. On omp-kit at
2026-12-09 ~16:05Z it printed (and the tracker drifts by a few per hour, so re-run it rather than quoting this):

| quantity | value |
|---|---|
| open + rework | 915 |
| with a `paths:` line | 377 |
| skipped for no `paths:` line | 538 |
| runnable as written (paths + control + planted) | 356 |
| of those, waiting on open blockers | 123 |
| of the skipped, path tokens in acceptance all exist at HEAD | 112 |

Raising the cap when 538 beads are inadmissible buys idle workers. Admission quality is the constraint.

**The drift is a throughput signal, not noise:** the population went 903 open+rework at 15:0xZ to 916 at
16:4xZ - thirteen beads created in under three hours - while verified closes for the day stayed at 12.
A backlog that grows 13 per 3 hours against single-digit verified closes is what "admission quality, not
cap" means in numbers.

## 5. Two concurrency rules learned the hard way

- **Count a run from spawn, not from its first ledger write.** A run occupies a slot from the moment the
  runner starts; the ledger appears minutes later. Measured: 3 runners live while `inflight` printed 0 on
  `lane-cap` 2 (CAPCOUNT1 `ompkit-jagsg`).
- **One run per (bead, lane).** The same bead ran twice on one lane (`ps` showed two `pipe-run-thr` processes
  for one bead), which defeats any cap because two of its slots are the same work (DUPRUN1 `ompkit-px3z5`).

## 6. Absence is not evidence

Three defects in one night, one shape: `br list` without `--status all` hides closed beads (a closure looked
like a disappearance); ledger mtimes say a `BUILDING` run is idle (nothing is written between stations); a
WARN that can never clear teaches readers to skip the doctor. The rule that covers all three:

> A presence proves activity. An absence proves only that the instrument cannot see it.

Before reporting a count that went down, name what left: `br list --status all`, `br audit log <id> --json`.

## 7. Copy-paste checks

```
# admission census (skipped vs runnable)
python3 scripts/bead-paths-census.py

# discrimination of the beads you are about to close
sh scripts/plant-parent.sh <module> <SYM> -- bun test ./<file> -t <name>   # must fail
bun test ./<file> -t <name>                                                # must pass, ≥1 matched

# ladder
omp-kit pipeline stats --result-root <dir> --json | jq '.data.streak'
```

Write test paths as `bun test ./tests/...` or `bun test /abs/tests/...`; a bare relative path such as
`bun test tests/...` is a substring filter to Bun and is refused by the acceptance lint.

The scripts named here live in this repo; a second project should copy them rather than re-derive the rules.

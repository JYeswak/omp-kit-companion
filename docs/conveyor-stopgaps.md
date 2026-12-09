---
status: current
---

# Conveyor stopgaps in `.triage/` and the kit beads that retire them

Date: 2026-12-08. Source: TRIAGERETIRE1 ompkit-r75se (CHANGE 1).
Checkout inventoried: `/Users/josh/checkouts/redmain-528f/.triage/` (1,527 entries on 2026-12-08).

## How the inventory was built

Lane service commands, not a directory listing: only scripts a running lane
service, a launchd job, or another live lane script actually invokes count as
live. Evidence, all read 2026-12-08:

- `ps` shows OMP queue lane services running
  `.triage/lane-queue.sh COLD|HOT|HOT2|COLD2 ... chief-171`
  (one process per lane, e.g. queue-COLD pid 13112, queue-HOT pid 17724).
- `lane-queue.sh` invokes `inflight.py` (cap wait) and
  `pipe-run-thr.sh "$b" "$N" "$RDX"` (one bead at a time).
- `pipe-run-thr.sh` invokes: `inflight.py` (cap check in `slot()` and
  `--overlap`), `attempt-reset.py` (orphan ledger), `route.py`
  (model pick, refused = hold bead), `resume-one.sh` (DEFERRED ledger),
  `attempt-log.py --apply-prior` + `attempt-log.py` (after every run),
  `andon.py stop` (BLOCKED/PARKED/REFUSED end); reads `lane-cap`,
  `andon/ALL|andon/<lane>` (wait loop), `slot.lock`/`slotq/` (ticket +
  lock); exports `PIPELINE_OMP=.../omp-fleet.sh`.
- `resume-one.sh` reads `andon/ALL` (hold) and `lane-cap` + `inflight.py`
  (admit-deferred cap), and invokes `attempt-log.py` and
  `andon.py stop auto` (BLOCKED/PARKED end).
- `route.py` runs `spend.py` as a subprocess and reads `lane-routes.json`.
- `conveyor-metric.py` is the chief tick's day scoreboard (hand-run);
  it reads conveyor ledgers, so the measurement still lives outside the kit.

## Live stopgaps (the check counts these; every row names a bead)

| Script | Invoked by | What it does | Retiring bead | Status |
|---|---|---|---|---|
| `lane-queue.sh` | OMP queue-* lane services (ps 2026-12-08) | Per-lane queue loop: pops `queue-<LANE>.txt`, runs one bead via pipe-run-thr.sh | `ompkit-fzkta` (SERVEON1) | live |
| `pipe-run-thr.sh` | lane-queue.sh | Admit/cap/andon/route/run for one bead; requeues on overlap, hold, or refused route | `ompkit-fzkta` (SERVEON1) | live |
| `resume-one.sh` | pipe-run-thr.sh (DEFERRED ledger) | Resumes a killed run from its ledger; stops andon on BLOCKED/PARKED end | `ompkit-fzkta` (SERVEON1) | live |
| `andon.py` (+ `andon/` state) | pipe-run-thr.sh, resume-one.sh | Stop-the-line: stop/release/status over `andon/<lane>`, `andon/ALL`, `andon/log.jsonl` | `ompkit-q99zz` (FLOORANDON1) | live |
| `lane-cap` + `inflight.py` (+ `slot.lock`/`slotq/`) | lane-queue.sh, pipe-run-thr.sh `slot()`, resume-one.sh | Capacity gate: in-flight runs below cap before any start | `ompkit-2qb1m` (FLOORANDON2) | live |
| `route.py` + `lane-routes.json` | pipe-run-thr.sh | Per-role model pick with pace/off_families/family-distinct reviewer rules | `ompkit-w6ndo` (ROUTESERVE1) | live |
| `spend.py` | route.py (subprocess) | Spend meter route.py paces credit providers against | `ompkit-w6ndo` (ROUTESERVE1) | live |
| `omp-fleet.sh` (`PIPELINE_OMP`) | pipe-run-thr.sh, resume-one.sh (env) | Fleet exec: per-role `--max-cost`, `off_families` refusal before omp starts | `ompkit-w6ndo` (ROUTESERVE1) | live |
| `attempt-log.py` | pipe-run-thr.sh, resume-one.sh | Per-attempt rows + PRIOR ATTEMPTS block fed into the next attempt | `ompkit-tt9m9` (ATTEMPTLOG1, filed 2026-12-08) | live |
| `attempt-reset.py` | pipe-run-thr.sh (orphan ledger only) | Retires a terminal ledger so the next run starts fresh | `ompkit-13mx3` (NEWATTEMPT1, shipped; native `--new-attempt` covers BLOCKED/PARKED) | live |
| `conveyor-metric.py` | chief tick day scoreboard (hand-run) | Day scoreboard: ends by state, BLOCKED Pareto, hand interventions, pass-bar streak | `ompkit-7kmy5` (FLOORMETRICS2) | live |

## Notes

- CHANGE 2 (file a bead per unretired stopgap): exactly one was needed.
  Routing already has ROUTESERVE1 `ompkit-w6ndo`, which names
  `route.py`/`lane-routes.json` as the operator script it replaces, so no
  new routing bead was filed. `attempt-log.py` had no bead (its header
  names unfiled ATTEMPTLOG1/ATTEMPTMEMORY1), so ATTEMPTLOG1
  `ompkit-tt9m9` was filed 2026-12-08.
- 2026-12-08 NE-24 interim fix (read-then-re-stat between queue read and
  pop with stand-down on mismatch) lives in `lane-queue.sh`; it retires
  with SERVEON1, which must own pick-and-start as one atomic dequeue.
- `attempt-reset.py`'s retiring bead is already CLOSED; the lane path
  that still calls it (orphan in-flight ledger, which `--new-attempt`
  refuses) is the remaining tail.

## Retired (not counted by the check)

| Script | Why retired |
|---|---|
| `lane-<LANE>.sh` single-shot chains (e.g. `lane-COLD.sh`) | Superseded by `lane-queue.sh` long-running queue services; leftover files wait on dead pids |

## Count

live=11 unretired=0 in_use=11

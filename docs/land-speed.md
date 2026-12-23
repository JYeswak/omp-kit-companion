---
status: current
---

# Making a land fast

Measured on this host on 2026-12-09/10, while the fleet was landing. Every number here has a command
beside it; nothing is estimated.

## Where a land's time went

| stage | before | after | how |
|---|---|---|---|
| cli-boot inside the gate | 6.21 s p50 (5 runs) | **1.97 s p50** | bounded concurrent batches at the gate's own worker width |
| staged members (gate) | 5.15-5.29 s | **2.0 s** | concurrent members, one private index per member |
| staged members (preflight) | 6.78 / 6.61 s | **1.9 s** | same, via `STAGED_CHECK_WORKERS` |
| advisory typecheck (preflight) | 12.3 s of a 15.5 s preflight | **12.70 s cold, 3.88 s warm** | runs beside the members; tsc incremental build info under `~/.cache/omp-kit/typecheck` |
| tip race | 4 refusals / 90 min; 277 s, 373 s, 459 s discarded | bounded wait, named holder, churn ledger | `land-tip.lock` held across parent read -> gate -> publish |
| canonical catch-up | published, then `MERGE_CONFLICT` after the fact | advisory `canonical_catch_up` before publish | the information moved earlier; a dirty canonical checkout never blocks a publish |

## The decomposition, measured from a real gate verdict (2026-12-10)

`FRESH-GATE: measured-verdict` from one land on `158a993216` (base `7a010187`, 2 changed files, 42 selected):

| phase | wall |
|---|---|
| manifest | 0.40 s |
| file-budget-policy | 0.10 s |
| cli-compile | 0.57 s |
| cli-boot | 4.15 s |
| harness-gate | 1.42 s |
| notes | 0.43 s |
| readme | 0.20 s |
| staged | 1.92 s |
| **fixed total** | **9.3 s** |
| **focused (affected tests)** | **244 s** of a 255 s gate |

So the fixed machinery — the part every optimisation above attacked — is now under ten seconds. What remains is
the affected set, run inline in the save. That is a qualification cost, not an admission cost, and it is the
subject of TWOSPEED1 (`ompkit-57o9k`).

## Width: the focused stage was pinned to 4 workers

`test_workers()` gives a quarter of the cores, but clamped at 4 — a cap tuned for 8-core laptops, which pinned
this 32-core host to 4. Measured on one commit (`d2d6fc5353`), each run in its own fresh clone:

| width | affected files | tests | focused wall | gate total |
|---|---|---|---|---|
| 2 | 41 | 191 | 190.5 s | 321.6 s |
| default (8) | 82 | 557 | 180.6 s | 189.4 s |

3.1 tests/s at width 8 against 1.0 at width 2, while executing 2.9x more tests. The sets differ because the
width is an input to the planner's budget arithmetic, so this is a throughput comparison, not a same-workload
A/B; the same-workload version is SELDRIFT1 (`ompkit-y4dxz`).

A methodological trap, measured the same night: two gate runs in ONE checkout are not an A/B. The first run's
`var/agent-tmp` and capsules changed the second run's selection (43 -> 99 files) and the second failed a fixture
on a scratch path the first had removed. Two independent clones per arm is the only valid shape.

The gate itself is unchanged in what it proves. Its p50 remains ~140 s focused, because affected tests are
the work; the changes above remove only the fixed cost paid on every save.

## Why a gate got slower after the remote lane was repaired (2026-12-10)

`full-suite-verdict.sh` enumerated tests/cli, tests/fleet-guard, extensions and src, while the store declares
`tests/pipeline` too and the remote coordinator shards from the store. Every worker shard handed a pipeline file
died with `shard file ... is not in the candidate's declared suite`; the coordinator returned rc=1 and the gate
ran the entire affected set locally (`FRESH-GATE: remote-unavailable: ... running N files locally`). That is
fixed (`4475bc8a`, PIPELINEROOT1), and the remote shards now run: `remote: ran=455 fail=0 on Linux workers`.

The consequence is honest and unwelcome: a gate on this repository now judges **79 files / 492 tests** where the
broken lane judged **41 files / 191 tests**, and the wall went from 190-255 s to **331-371 s**. The remote share
takes the time; the local share is 3 files. So repairing the lane bought coverage, not latency, and re-breaking
the enumeration would "speed up" lands by silently shrinking what is judged.

Land latency from here comes from not judging the whole affected set inside the save (TWOSPEED1 `ompkit-57o9k`),
or from balancing the remote shards better. Both are cheaper than trading coverage for speed.

## Reading it

- A locked land refuses with the holder's pid, owner and start time:
  `LAND_TIP_LOCK_TIMEOUT: Another land holds the tip lock: pid N (owner) since <ISO>; waited 240 s`.
- Every land appends one row to `<git-dir>/omp-kit/land-tip-events.jsonl` (`PUBLISHED`, `NOT_TIP`,
  `TIP_MOVED_DURING_GATE`), each with `elapsed_ms`; `TIP_MOVED_DURING_GATE`'s timer starts before the gate,
  so its value is the discarded work.
- The reusable-verdict store records a PASS only for a complete run (`FRESH-GATE: COMPLETION complete`); a fast-only run emits `FRESH-GATE: COMPLETION fast-only`, which admits the publication it was run for but is never recorded, and
  keys it by candidate, tree, base, judging closure, selection, runtime and host class. It is opt-in
  (`OMP_KIT_LAND_GATE_VERDICT=on`) because its measured reuse share is 2.4 % of land attempts.

## Verifying a claim here

```sh
# the preflight's fixed cost, cold then warm
sh scripts/commit-preflight.sh --message MSG --files <one file>   # run twice
# the staged members, concurrent and ordered
bun test ./tests/cli/fresh-gate-staged.test.ts
# the tip lock's refusals
bun test ./tests/cli/land-tip-lock.test.ts
# tip-move churn
bun test ./tests/cli/land-tip-events.test.ts
```

## What is still slow, and why

Affected tests are the remaining cost, and they run inside the save window. The fix is the split this work
sets up but does not land: **save** = staged checks + the bead's acceptance command on the exact tree
(seconds), **qualification** = the affected set, running off the save path and keyed by `(tree, base,
judge)`. Until that exists, a land is fast in its machinery and slow in its verification, and honesty
requires saying which is which.

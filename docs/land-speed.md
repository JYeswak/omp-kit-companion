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

The gate itself is unchanged in what it proves. Its p50 remains ~140 s focused, because affected tests are
the work; the changes above remove only the fixed cost paid on every save.

## Reading it

- A locked land refuses with the holder's pid, owner and start time:
  `LAND_TIP_LOCK_TIMEOUT: Another land holds the tip lock: pid N (owner) since <ISO>; waited 240 s`.
- Every land appends one row to `<git-dir>/omp-kit/land-tip-events.jsonl` (`PUBLISHED`, `NOT_TIP`,
  `TIP_MOVED_DURING_GATE`), each with `elapsed_ms`; `TIP_MOVED_DURING_GATE`'s timer starts before the gate,
  so its value is the discarded work.
- The reusable-verdict store records a PASS only for a complete run (`FRESH-GATE: COMPLETION complete`) and
  keys it by candidate, tree, base, judging closure, selection, runtime and host class. It is opt-in
  (`OMP_KIT_LAND_GATE_VERDICT=on`) because its measured reuse share is 2.4 % of land attempts.

## Verifying a claim here

```sh
# the preflight's fixed cost, cold then warm
sh scripts/commit-preflight.sh --message MSG --files <one file>   # run twice
# the gate's boot stage alone
bun test ./tests/cli/fresh-gate-cli-boot.test.ts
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

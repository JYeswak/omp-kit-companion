---
status: current
---

# Plan a change

Planning here means writing a fenced Markdown plan, checking that it states
what it must, and converting it into a native bead graph. `bun test
tests/cli/guides.test.ts` re-parses every fenced `sh` step and requires every
`omp-kit` step to name a verb from `omp-kit --help`.

## 1. Score the repository

`planning score` is diagnostic: it reports metrics and never grants admission.

```sh
omp-kit planning score --repo . --json
```

Read `data` in the envelope. A low score is a reason to write more of the plan,
not a gate the tool will flip for you.

Check `plan_coverage_matrix` on the mission row before conversion. File the plan's
commitments as top-level bullets under `## Requirements`, `## Decisions`, or
`## Invariants`, for example `` - `REQ-1`: Persist completed entries. `` Use
unique, case-sensitive IDs made of letters, digits, dots, underscores, or
hyphens, starting with a letter.

Under the `WHAT:` field in each fenced work item, add a bullet such as
`- Plan IDs: REQ-1, DEC-1`. Every work item must cite a declared ID, and every
declared ID must have a citing item. If an entry needs no item, append
`; no item because: <specific reason>` to its declaration instead. The score
names gaps and shows both directions in the mission row's metric evidence. It
checks the links, not whether each item's acceptance actually proves the claim.
Use `planning convert --dry-run` to check conversion separately.

## 2. Check the kickoff document

A kickoff must say what it is, who uses it, the end state and the constraints.
This verb checks presence, never sharpness.

```sh
omp-kit planning kickoff check --file KICKOFF.md --json
```

## 3. Rehearse the conversion

`planning convert` reads a fenced Markdown plan, splits it into work items and
proposes the dependency graph. `--dry-run` writes nothing outside its `--db`
directory.

```sh
omp-kit planning convert --plan PLAN.md --mission core8 --dry-run --db var/agent-tmp/plan-run
```

Fix the plan while the rehearsal still finds gaps; a conversion you cannot
rehearse is not ready to create beads.

## 4. Create the native graph

```sh
omp-kit planning convert --plan PLAN.md --mission core8 --admit --tracker-root .
```

`--admit` creates the tracker records. Run it only after the dry run is clean
and the plan's acceptance boxes are concrete.

## 4a. Stop a converged round or polish an epic

`planning round --close N` counts N comparisons (N+1 snapshots): it prints
`CONTINUE` after one quiet round and `STOP` only after two consecutive rounds
that change under 5% of the plan's lines or only wording.

```sh
omp-kit planning round --close 2 --out var/agent-tmp/plan-rounds --json
```

`planning round --beads EPIC` uses the same fresh-round pattern over an epic's
existing beads. It refuses a rewrite that drops any of the five `GOAL`/`NATIVE`/
`EXISTING`/`DECISION`/`BEST` lines before writing, and it never changes the
bead count.

```sh
omp-kit planning round --beads EPIC --json
```

## 5. Pick the next action

```sh
omp-kit next --role worker --repo . --json
omp-kit capabilities --command next --json
```

`next` recommends one loop action from the repository's state; `capabilities`
confirms what this build can actually run.

## Next

- [Land a change](land.md) — take one bead from claim to a closed acceptance.
- [Install omp-kit](install.md) — prerequisites and the first safe check.

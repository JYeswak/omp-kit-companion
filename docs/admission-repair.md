---
status: current
---

# Admission repair: a repeatable pass over a bead tracker

The conveyor can only start a bead it can read. This page is the pass that turns a backlog into
admissible beads, in the order that costs least, with the checks each step runs and the things it
refuses to guess. It is written to be executed against **any** project's tracker by a fresh agent.

## 0. Preconditions (refuse to start otherwise)

| check | command | refusal |
|---|---|---|
| tracker reachable | `br list --json --limit 0 --status all > /dev/null` | rc != 0: stop, the pass needs a live tracker |
| census runs | `python3 scripts/bead-paths-census.py` | non-zero or self-inconsistent: stop, fix the counter first |
| tree clean | `git status --porcelain` | any line that is not the pass's own work: stop, another writer is mid-operation |

**A reading taken while another writer is mid-operation is not a state.** Take the census, wait for
the writer's commit, take it again; only the second reading is quoted.

## 1. The order (cheapest first; stop when the budget or the pass's rate is hit)

| # | pass | what it does | why first |
|---|---|---|---|
| P0 | duplicate spawn guard | one bead twice in a queue: remove the duplicate, verify one runner | free; a cap counting the same work twice is not a cap |
| P1 | `paths:` line, all tokens exist | prepend `paths: <tokens from the acceptance commands>` | no authoring; the driver's own derivation already produces this set |
| P2 | `paths:` line, some tokens missing | **do not add** — the token is a file the bead expects to create | guessing paths reserves the wrong files |
| P3 | missing `planted:` box | add one template box naming a module and a test that must fail before the change | makes the close replayed, not signed |
| P4 | broken command (zero tests matched) | fix file/filter, or write the test the box names | a command that matches nothing is an unrun command |
| P5 | `paths:` names no test | add the test file the acceptance runs | the driver refuses a candidate with no test path |
| P6 | boxes in the description, field empty | move them into the acceptance field | a bead the tracker cannot lint cannot be verified |
| P7 | box shape `- [a]` (no checkbox) | rewrite as `- [ ] [a]` | the row freezes: update guards refuse to edit it |

Rate: **one bead per step, one comment per bead, census after every ten.** Never batch-edit a
description field without a per-bead read of what it currently says.

## 2. What the pass refuses to guess

- **A path that does not exist at HEAD.** The pass only writes tokens that resolve (`test -e`), and
  it never invents a file the bead is supposed to create.
- **Which test to write.** If the bead names no test and none exists, that is build work; the pass
  marks the bead and moves on (P4 refuses).
- **Whether a box's command is meaningful.** The pass can prove a command *runs and matches*; it
  cannot prove the assertion is the one the bead needs. That judgement stays with the author.
- **Whether a bead is already fixed.** That requires the discrimination check below, not the census.

## 3. The discrimination check (before any close, never instead of)

```
sh scripts/plant-parent.sh <module> <SYM> -- bun test ./<file> -t <name>   # must fail, >=1 test matched
bun test ./<file> -t <name>                                               # must pass, >=1 test matched
```

Write test paths as `bun test ./tests/...` or `bun test /abs/tests/...`; a bare relative path such as
`bun test tests/...` is a substring filter to Bun and is refused by the acceptance lint.

`bun test -t NAME` exits non-zero when **nothing** matches, which looks identical to a failing test.
Record the pass/fail counts, not the exit code: `PINNED` needs both halves matched. A zero-match run
is `VACUOUS`, not evidence. Measured on omp-kit 2026-12-09: of 106 P0/P1 beads whose named test file
existed, **PINNED 0, UNPINNED 29, NOPLANT 77** - the repair program exists because of that number.

## 4. Verification of the pass itself

```
python3 scripts/bead-paths-census.py            # with_paths rises, skipped falls, runnable rises
python3 tests/scripts/bead_paths_census_test.py # the counter still agrees with itself
```

A pass that moves `with_paths` but not `runnable` added visibility without admissibility: say so
rather than reporting it as capacity. On omp-kit only **4 of 112** derivable beads were in that state;
the other 108 need P3/P4 before the driver will take them.

## 5. Handoff

For each bead the pass touched: one comment with the command it ran and the result, the bead's state
after the change, and - if the pass refused to guess - which decision the author owes. A fresh
verifier then re-runs only the discrimination pair, not the whole pass.

## 6. Portability

Nothing above is omp-kit specific except the script names. For another project: run the census with
its tracker, substitute its plant-parent harness (any harness that reverts one module to the parent
commit works), and keep the order and the refusal list unchanged - those are the part that transfers.

---
status: current
---

# Bead acceptance grammar (REPLAYGATE1)

A bead closes when a non-author can replay its acceptance, not when a reader found
the prose convincing. This page is the grammar `scripts/check-bead-replayable.py`
enforces at close time and the reference for writing replayable acceptance.

The close checker is an independent Python grammar, not a shared validator with
`src/verify.ts`. Its predicates follow the documented forms (including verify's
dotted JSON field path), but its audit buckets are its own classification of
closed beads, not native `unreplayableReason` refusal categories; native verify
remains authoritative for replaying a box.

## One box, one line

Acceptance is a checkbox list. `br` numbers every bullet (`-`, `*` or `+`) whose
bracket holds ` `, `x` or `X`; the reader is `scripts/ac_phase.py`'s
`checklist_lines`, the Python twin of `src/acceptance-checklist.ts` proved against
br's own numbering. Lines inside a code fence are examples, not boxes.

```text
- [ ] [a] [build] control: <obligation> `<replay command>` -> <expected outcome>
- [ ] [b] [build] planted: <negative obligation> `<replay command>` -> <expected outcome>
```

* `[a]` is the box letter, `[build]` the phase (`build`, `landed`, `live` or
  `after <window>`).
* The **first backticked span** is the replay command. It must be followed by
  `-> <expected>` or `expect: <expected>`.
* The body's leading role word is `control:` for a non-regression check or
  `planted:` for a planted negative. A bead must carry at least one planted
  negative: a `[build]` box whose body starts `planted:` (the canonical
  `boxRole`/`isPlantedWitness` predicate in `src/verify.ts`). Prose mentioning
  `planted` is not a planted negative. Exception: under a live-readback permit
  (`--permit-export installed`) a bead whose every open replayable box is a
  deferred `[live]` or `[after]` box (a checked `[build]` box was already
  verified; this covers a verify-moved LIVEREADBACK child or an unlabeled
  all-live bead read back directly, before or after verify ticks them) needs no
  planted negative. An unchecked `[build]` obligation and ordinary closes still
  require a planted negative.
* `[v]` boxes are reviewer judgements; they are not replayed, and items with no
  tag are not boxes.

## Expected outcome

The expected outcome must be a predicate, not a sentence:

| Form | Meaning |
|---|---|
| `-> rc N` / `-> exit N` | exit status equals N |
| `-> rc N and prints TEXT` / `-> rc N, contains TEXT` | exit status and output |
| `-> N pass` / `-> N pass M fail` | test summary counts |
| `-> N fail` / `-> 0 fail` | failure summary counts |
| `-> prints TEXT` / `-> contains TEXT` | literal output text |
| `-> field NAME OP N` | one named unsigned integer field |
| `-> NAME.path = VALUE` / `-> NAME.path VALUE` / `NAME.path == VALUE` / `NAME.path: VALUE` | one dotted JSON field value (verify `JSON_PATH_PREDICATE`) |

A single literal token (for example `-> clean`) is also accepted, matching
verify's literal needle rule. A prose outcome half (`-> rc 0 and then the gate does
its job`) is refused when written and is not an expected outcome here.

## Close reason

A close must cite the export sha its replay ran in (7-64 hex characters), for
example `on export 0123456789abcdef`. At the close gate the cited sha is bound to
the export the verify close permit names: an export permit accepts only its own
export (or a 7+ hex prefix of it); a live-readback permit (`installed`) has no
export commit and skips the sha requirement. Prose-only acceptance boxes pasted
after a human read are not replay evidence.

## The checker

```text
python3 scripts/check-bead-replayable.py [--json]             # built-in controls
python3 scripts/check-bead-replayable.py --bead ID [--db PATH]
python3 scripts/check-bead-replayable.py --bead ID --close-reason TEXT [--permit-export SHA|installed]
python3 scripts/check-bead-replayable.py --audit-history [--json]
python3 scripts/check-bead-replayable.py --root DIR
```

* **Controls (no selector)** run a good bead and four negative controls: a box
  with no backticked command, a command with no expected outcome, replayable boxes
  with no planted negative, and a close reason with no export sha. Every control
  must be flagged and the good bead accepted; the summary prints the per-reason
  counts and `0 fail`.
* **`--bead ID`** judges one tracker bead (read-only `br show`, no auto-import or
  auto-flush) and exits 0 only when every box replays in shape, a planted negative
  is present (unless a live-readback permit closes an acceptance whose open boxes
  are deferred `[live]`/`[after]` boxes) and a closed bead's close reason cites an
  export sha.
* **`--close-reason TEXT`** judges a pending close reason with `--bead`; this is
  what `scripts/close-guard.sh` calls on `--sub close`. **`--permit-export`**
  binds the cited sha to the export the verify close permit named.
* **`--audit-history`** reports the 2026-12-09 ratchet baseline (1,617 closed
  beads, 524 replayable, 1,093 non-replayable: 247 no boxes, 767 unreplayable box,
  70 no planted negative, 9 no export sha) and the live counts over every closed
  bead. These four buckets are the checker's own classification, not native
  verify refusal categories; historical beads are not rewritten and the count
  ratchets down as beads are touched.
* **`--root DIR`** judges the fixture bead(s) under `DIR` (`fixture.txt`, optional
  `expect.json`). `fixture.txt` must hold one or more bead objects with a string
  `id`; an empty list or invalid member errors closed before judging.
  `tests/fixtures/replay-bad` is a planted prose-only bead that must be refused,
  naming the first offending line, with the fixture control printing `0 fail`
  because the refusal is the expected result.

Exit codes: 0 clean/pass (or expected fixture refusal / completed audit), 1 a
finding or control mismatch, 2 usage error. An `expect.json` whose `expect` is
not `refuse` or `pass` is an error, never treated as the default `pass`.

## Planted close-guard seam

The planted negative for this gate runs the real `scripts/close-guard.sh` with a
fixed valid export permit and begun verify-ledger attempt, using only files that
exist on true main (`scripts/kitlib-tmp.sh` for owned scratch, `scripts/close-guard.sh`
for the seam). It presents a prose-only bead whose close true main accepts
(`close-guard: OK`) and the candidate refuses with `REPLAYGATE1`, naming
`acceptance line 1` and `no-command`; an adjacent valid acceptance with a planted
negative still closes under a fresh permit. The fixture prints
`replaygate-plant: 0 fail` only when both the refusal and the adjacent valid close
hold, so a missing candidate file cannot stand in for a real refusal.

## The close gate

`scripts/close-guard.sh` runs the checker for every `--sub close` after the verify
permit check. A refusal exits 4 with `close-guard: REFUSED REPLAYGATE1 ...` and
lists every finding (all boxes and bead-level reasons at once), so prose
acceptance, a missing planted negative, or a close reason whose cited sha does
not match the verify permit cannot be closed. A live-readback permit (`installed`)
admits a deferred `[live]`/`[after]`-only acceptance without a planted negative,
while malformed deferred boxes and unchecked `[build]` obligations are still
refused. The gate is fail-closed: the
installed release ships `scripts/check-bead-replayable.py` beside the guard and
runs it through `python3` (packaged `scripts/*.py` are `0644`, so no executable
bit is required); a fixture copy without the checker (or a host without python3)
refuses the close rather than skipping the gate.

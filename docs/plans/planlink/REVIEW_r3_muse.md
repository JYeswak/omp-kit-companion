# REVIEW R3 (muse) — PLAN_PLANLINK_v3.md

**Verdict: READY WITH SMALL FIXES.** Substance is sound; three load-bearing
pointers do not resolve and must be repaired before the plan is used as a
grading oracle. No structural rework needed. All checks below ran 2026-12-20
against companion checkout `673e04eb`, source pin `10b1729c`, kit `0.2.224`.

Plan SHA-256 (as received): `e8e79b9ec98d391a26baa73dbb4cff9ab5cf8b2607f3f
bda4ac5daf90eb2607f50` — matches brief. 2,314 lines, 69 `plant-parent` items.

## (a) Claim-before-mutation across every claim route: YES, as a distributed set

The first item alone does not cover every route, and the plan does not claim
it does — coverage is distributed across W0b/W0c and the route matrix
(L79) names each route with its item. Verified each seam at the pin:

- **Pipeline admission** (`claim-before-mutation`): current
  `src/bead-pipeline.ts:1690` (HEAD) reassigns seat→builder *before*
  `preflight claim` (captured verbatim). The item moves the decision before
  transfer and rechecks before dispatch, refusing unsafe handoff without
  changing the holder. Diagnosis matches the code. NATIVE `:1693` at pin
  verified: `async function admit(...)` — exact.
- **`br update --claim` via installed shim**: `scripts/br-shim.sh:377-412`
  (pin) runs `preflight claim` + `claim_verdict.py`, `|| fail` *before* the
  real `br` exec. Covered by `claim-shim` + `claim-preflight` + `claim-update`.
  The plan is honest that direct unshimmed native use cannot be intercepted
  (L64) and `claim-shim`'s plant targets the real current hole: REPLAYABLE1
  passes `--claim` through with a warning on non-4 lint rc (verified at HEAD
  L424-438), so an unready row *can* mutate today — the plant fires on known
  bad. Correct.
- **OMP hook** (`claim-hook`): `extensions/kit-flywheel-guard.ts:2265` at pin
  verified as `export async function checkBeadLint(...)`. Tripwire-only, no
  credential authority — right scope.
- **Board-driven claims** (`board-claim`): `src/board-events.ts:193` at pin
  verified as `export async function boardEventsAfter(`. Lease≠custody,
  wake routes to a native claim path. Right.
- **Absolute native / foreign raw**: explicitly uncovered (L79 table). Honest;
  matches J-36 (refuse at claim where we own the seam, not pretend
  interception).

One pointer is wrong (Revision R3 below): `claim-shim` cites `:89`, which at
the pin is a SHIMHELP1 comment, not the claim gate (`:377-412`).

## (b) HOLD on native storage probe: response is RIGHT (fail-closed)

Probe record (L68) is honest: rewrite removed the trailer, export/restore kept
ID + `external_ref` + current note but **not** the original answer; "says
nothing about an independent authenticated original." Selected branch HOLDs
immutable capture + Link Apply while keeping valid intake and advisory
Start/Link preview. `capture-codec` gates the writer on HOLD resolution
("cannot run until the HOLD is resolved"); `link-apply` ("held until native
proof is PASS") and `link-register` ("yields storage HOLD without touching
prior bytes") propagate it. No trailer-as-authority anywhere. Correct.

## (c) Easy button: YES — one start, one link, bounded message

`Start: omp-kit planning start --bead ID` / `Link: omp-kit planning link
--bead ID`, candidates capped at 3×48 UTF-8 bytes, `advice-format` control
asserts both commands usable within 600 characters *and* bytes. Worst case
≈ 46+50+47+161+74 ≈ 380 bytes incl. LF — comfortably under 600. One stale
sentence in §8 (Revision R4).

## (d) Emanuel rubric: REAL and gradeable, not keyword-scored

Binary per applicable BAR row, `UNKNOWN` for missing evidence, no
compensating points, one sole-score location per R-example, no double
scoring, invited non-author examiner + sealed plants + independent runtime
readback. BAR v1 stamp verified: `sha256(BAR@v1-64eabaf7.md) =
64eabaf7...1008cf737bd`, matching the stamped-bar decision. A-pin resolves
and R03 verified at `asupersync@fcffa932` L202-210 (Execution plan, ordered
DAG). **B-pin and S-pin do NOT resolve (Revisions R1-R2)** — this violates
the plan's own BAR-2 rule and must be fixed before grading use.

## (e) 8 sampled plants — each catches a plausible, named defect

1. `claim-before-mutation`: decision-after-reassign — fires on current code.
2. `readiness-core`: drop missing-plant from projection — one-defect specimen.
3. `claim-update`: read readiness from stale row on mixed update — TOCTOU.
4. `claim-preflight`: skip incumbent reader; conveyor reports green —
   fires today (verified: `preflight.ts` has no readiness codes).
5. `claim-shim`: replay-helper error + old warn-through mutates — fires today
   (verified: shim passes `--claim` through on non-4 rc).
6. `claim-hook`: unevaluable activation as warning-only witnesses mutation.
7. `board-claim`: lease-as-permission lease-only spawn.
8. `link-register`: ignore HOLD in dispatch, mutate unqualified row.
Plus `advice-format` (mid-character multibyte slice) and `capture-codec`
(original inferred from edited trailer) — also causal and specific.

## (f) 69 items: RIGHT SIZE

69 `plant-parent` lines counted; 76 `###` − 7 section headers = 69. The count
is earned by route-completeness (every writer route gets an ID oracle or an
explicit gap: 8 `writer-*` covers) and one-cycle sizing (9 `extract-*`
isolations each carry parity witness + dropped-call plant). Merging would
trade away the per-route evidence the plan's own §5 demands. W0 is the only
shippable slice; later waves re-scope after W0 lands (already stated).

## False claims (all small, all fixable)

- **F1** §3: "pins below are publicly reachable" — FALSE for B
  (`...be91478af...` 404s; true HEAD `02ba6475...249b3a7aca20` verified
  2026-12-20 via `git ls-remote`; file + Exec Summary L15-40 verified at
  true HEAD) and for S (`c9c7989...` 404s; path valid at HEAD `4f36cb51`).
- **F2** `claim-shim` NATIVE/EXISTING `:89` — line 89 at pin is a help-bypass
  comment; the claim gate is `:377-412`.
- **F3** §8 "529 UTF-8 bytes for the v2 golden ... recompute v3 against 600"
  — stale v2 number left in v3; never recomputed.

## Revisions (git-diff against PLAN_PLANLINK_v3.md, each with reason)

### R1 — Re-pin B citation to the verified commit (fixes F1, unblocks BAR-2)

*Reason: the printed B sha 404s on both raw and API (422); true upstream
HEAD verified 2026-12-20 is `02ba6475613b20ec86c72e43c3dc249b3a7aca20` and
the cited Executive Summary L15-40 renders there verbatim. A grading oracle
that cannot resolve its citations fails the plan's own BAR row 2.*

```diff
-- **B** [Emanuel beads_rust port plan](https://github.com/Dicklesworthstone/beads_rust/blob/02ba6475613b20ec86c72e43c3dcbe91478af013641e7a9a372940379715ef3/docs/porting/PLAN_TO_PORT_BEADS_WITH_SQLITE_AND_ISSUES_JSONL_TO_RUST.md) (historical banner; scope/test evidence only).
+- **B** [Emanuel beads_rust port plan](https://github.com/Dicklesworthstone/beads_rust/blob/02ba6475613b20ec86c72e43c3dc249b3a7aca20/docs/porting/PLAN_TO_PORT_BEADS_WITH_SQLITE_AND_ISSUES_JSONL_TO_RUST.md) (historical banner; scope/test evidence only; re-pinned 2026-12-20: `git ls-remote` HEAD + raw fetch, Executive Summary verified at L15-40).
```

Also re-verify R01's "Scope/non-goals 367–402" and R02's "116–130, 235–244"
spans at the new pin before grading use; if any span moved, update the R
table in the same commit (no separate bead).

### R2 — Re-pin S citation to a verified commit (fixes F1, unblocks BAR-2)

*Reason: S sha `c9c7989...` 404s while the path renders at HEAD
`4f36cb51...`. Same BAR-2 consequence as R1. Re-pin to HEAD (or a chosen
older commit the author actually read) and re-verify the three deep line
citations — §16 "at 15909", §17.7 "at 16729", §17.8 "at 16833" — because a
17k-line spec drifts and the R03/R08/R09 examples cite exact lines.*

```diff
-- **S** [Emanuel FrankenSQLite V1 comprehensive spec](https://github.com/Dicklesworthstone/frankensqlite/blob/c9c79896fc5ce2aa8dc106384adf402e9a066c6/docs/planning/COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md) (replaces the historical port plan, not the local Josh-authored save commit).
+- **S** [Emanuel FrankenSQLite V1 comprehensive spec](https://github.com/Dicklesworthstone/frankensqlite/blob/4f36cb511db67ec332467a45e1bd31fe78d91548/docs/planning/COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md) (replaces the historical port plan, not the local Josh-authored save commit; re-pinned 2026-12-20: path verified at HEAD via raw fetch L1-10).
```

If the author read an older revision, substitute that sha but prove it
resolves (`raw/...:raw:1-10` renders) and re-check the §16/§17 line numbers
there.

### R3 — Point claim-shim at the actual claim gate (fixes F2)

*Reason: at source pin `10b1729c`, `scripts/br-shim.sh:89` is the SHIMHELP1
comment ("prompt_lint T1 probes `br update --help`"), not a seam. The
argv dispatch is `:106-186` and the claim gate (`claim_preflight` def,
`claim_probe`, `claim_verdict ... || fail`) is `:377-412`. A builder sent
to `:89` extends a comment block.*

```diff
-NATIVE: Non-author boundary recheck at scripts/br-shim.sh:89 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
-EXISTING: Extend the owner seam update at scripts/br-shim.sh:89; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
+NATIVE: Non-author boundary recheck at scripts/br-shim.sh:377 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
+EXISTING: Extend the owner seam argv dispatch plus claim gate at scripts/br-shim.sh:106-186 and :377-412; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
```

### R4 — Recompute (or drop) the stale §8 byte number (fixes F3)

*Reason: §8 still carries the v2 golden ("529 UTF-8 bytes ... recompute v3
against 600"), i.e. v3 ships an admitted-uncomputed bound while
`advice-format` enforces ≤600. Either number must be the recomputed v3
value or the sentence must go; a plan that grades byte bounds cannot cite
its predecessor's.*

```diff
-Cap the three UTF-8 candidates at 48 bytes each (omit unrepresentable whole refs, never slice a code point or truncate executable argv); three repetitions of the 62-byte actual longest ID, and 3×48-byte candidates, yield **529 UTF-8 bytes** for the v2 golden, including a trailing LF; recompute v3 against 600, since the current-issue final line changes.
+Cap the three UTF-8 candidates at 48 bytes each (omit unrepresentable whole refs, never slice a code point or truncate executable argv); the v3 golden (longest real 62-byte ID, three 48-byte candidates, trailing LF) is **≤600 UTF-8 bytes**, enforced by `planlink-advice-format` control (`^control advice-format$`). Recompute the exact figure when the golden lands and record it here.
```

### R5 — Name the known-bad warn-through in the route matrix (closes an (a) gap in prose)

*Reason: the matrix's "Manual claim" row lists present reach
(`br-shim.sh:377–413`, `br-update-lint.py:857–905`, `preflight.ts:376–444`)
without saying the current behavior it must change: REPLAYABLE1 passes
`--claim` through with a warning on non-4 lint rc. The `claim-shim` plant
says it, but the matrix — the reader's map — reads as if refusal already
exists. One clause removes the misreading.*

```diff
-| Manual claim / in_progress | `scripts/br-shim.sh:377–413`; `scripts/br-update-lint.py:857–905`; `src/preflight.ts:376–444` | `claim-shim`, `claim-update`, `claim-preflight`: effective-content plus status, short and long flags, CAS, unavailable reader, no split writes. |
+| Manual claim / in_progress | `scripts/br-shim.sh:377–413` (today: non-4 lint rc on `--claim` warns through — the `claim-shim` plant); `scripts/br-update-lint.py:857–905`; `src/preflight.ts:376–444` (today: no readiness codes — the `claim-preflight` plant) | `claim-shim`, `claim-update`, `claim-preflight`: effective-content plus status, short and long flags, CAS, unavailable reader, no split writes; refusal before native mutation on every covered route. |
```

### R6 — Mark R03/R08/R09 S-line citations UNVERIFIED until R2 lands

*Reason: with the S pin unresolvable, "§16 at 15909", "§17.7 at 16729"
and "§17.8 at 16833" are precise-looking numbers no examiner can resolve.
The plan's convention already has the word for this: UNKNOWN. Say it.*

```diff
-| R03 Contract edges and narrow units | A Execution plan 202–222; S §16 at 15909; ready consumer has no producer artifact. | BAR 3/J2, artifact topology vs width |
+| R03 Contract edges and narrow units | A Execution plan 202–222 (verified at pin); S §16 line UNVERIFIED until S re-pin (R2), then re-check; ready consumer has no producer artifact. | BAR 3/J2, artifact topology vs width |
```

Apply the same `UNVERIFIED until S re-pin (R2)` tag to the S fragments in
R08 (`S §17/§22`) and R09 (`S §17.8 at 16833`), or re-verify them at the new
S pin in the R2 commit — preferred, one commit total.

### R7 — Bind the Lean obligation to the gate ladder explicitly (J-33 auditability)

*Reason: R12 correctly cites "mandatory Lean per Joshua -33" and the G3 row
requires `lake build` / `lake check --paranoid`, but no single sentence says
which waves may land without the Lean statements. A builder could read W0
(which has no Lean item) as shippable without them. The plan already intends
the gate (L287 ladder, `proof-model` W1); state the precedence.*

```diff
 No double scoring: the R IDs are worked examples/trace links only, not another denominator or score. Grade is binary for all applicable stamped rows; missing evidence is `UNKNOWN`, no compensating points. Separate authority adds the -33 Lean obligation for stateable behavior.
+No double scoring: the R IDs are worked examples/trace links only, not another denominator or score. Grade is binary for all applicable stamped rows; missing evidence is `UNKNOWN`, no compensating points. Separate authority adds the -33 Lean obligation for stateable behavior: no wave lands its product items until its load-bearing invariants carry the `proof-model` statements and a green `lake build` on the ladder rung that wave claims (W0 product build included).
```

### R8 — Record the measured 200-event denominator correction in §1 (keep R1 honesty from regressing)

*Reason: L44 already corrects "200 refused events ≠ 200 distinct IDs" and
pins the Astra-review denominator rule. This is the exact class of
numerator/denominator slip the W4 census items (`audit-join`,
`promotion-census`) must not reintroduce. One sentence in W4 referencing
back to L44 prevents a future author from "measuring" uptake with gate
event counts.*

```diff
 ### audit-join — W4: derive disclosure-safe counts and missed plan obligations
```

*(Add to that item's DECISION:)*

```diff
-DECISION: [existing audit-join DECISION text]
+DECISION: [existing audit-join DECISION text] Count uptake from native IDs per the L44 rule (169 + 31 normalized events over 200, not 200 distinct issues; ascertained denominator from native IDs, never gate event count); retries dedupe to one observation per ID.
```

*If the exact DECISION wording differs at apply time, keep the normative
content: native-ID denominators, no gate-event counts, retries dedupe.*

## Commands run (all 2026-12-20, exit codes observed)

- `git ls-remote .../beads_rust HEAD` → `02ba6475...aca20` (rc 0); plan pin
  `...be91478af...` shares a 28-char prefix — corrupted, not a coincidence.
- raw fetch B plan at true HEAD L15-40 → Executive Summary verbatim (R01 ok,
  pin wrong). Same URL at plan pin → HTTP 404.
- `git ls-remote .../frankensync HEAD` → `4f36cb51...`; S plan pin
  `c9c7989...` → HTTP 404; path at HEAD renders (S pin wrong, path right).
- `git ls-remote .../asupersync HEAD` → `fcffa932...` = plan A pin; raw
  L202-210 → Execution plan DAG verbatim (R03/A verified).
- GitHub API `commits/<B-plan-sha>` → HTTP 422 (not a commit).
- `sha256sum docs/planning/BAR@v1-64eabaf7.md` →
  `64eabaf7...1008cf737bd` = stamped sha in decisions log (stamp real).
- At source pin `10b1729c` (exists, `git cat-file -t` → commit): `:1693`
  = `async function admit(`; `br-shim.sh:89` = SHIMHELP1 comment, claim
  gate at `:377-412`; `preflight.ts:376` = `preflightBead(`;
  `kit-flywheel-guard.ts:2265` = `checkBeadLint(`; `board-events.ts:193` =
  `boardEventsAfter(`; `br_create_guard_core.py:310` = `lint_prospective(`;
  `br-update-lint.py:842` = `main(`; `plan-gate.ts:213` =
  `evaluatePlanGate(`.
- `grep -c "^plant-parent:"` → 69; `grep -c "^### "` → 76 (69 items +
  7 section headers).
- Current-code reads confirming plants fire on known bad: `admit()`
  reassigns before `preflight claim`; `preflight.ts` has no readiness
  codes; shim REPLAYABLE1 warns through on `--claim` for non-4 rc.

UNVERIFIED: exact S §16/§17 line numbers at any S pin (blocked on R2);
v3 golden byte figure beyond the ≤600 bound (blocked on R4 recompute).

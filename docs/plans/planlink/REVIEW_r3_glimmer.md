# PLANLINK1 v3 — Round 3 review (fresh reviewer, glimmer)

**Verdict: READY WITH SMALL FIXES**

The architecture is sound and the mechanical gates pass. The remaining defects are
ordering, one missing killing acceptance, and two overclaims (BAR stamp status,
prompt durability under HOLD). All are fixable without redesign. Do not start
builds until revisions 1–4 land in the plan text.

Candidate reviewed: `PLAN_PLANLINK_v3.md`, SHA-256
`e8e79b9ec98d391a26baa73dbb4cff9ab5cf8c268f3bfa4ac5daf90eb2607f50`,
2,314 lines, 69 converter items. Code citations below were re-verified at the
plan's implementation pin `10b1729cb7cd3b2bd90062d43918206d4f37808f`
(companion). Measurements quoted from the plan (baseline counts, inode read,
upstream pins) were not re-run; they are marked UNVERIFIED where load-bearing.

---

## (a) Does claim-before-mutation stop an unready bead at every claim route?

**Mostly yes — with one ordering defect that makes the first build unable to
pass its own control, and one route with no killing acceptance.**

Verified seams at the pin:

- Pipeline admission reassigns **before** it checks: `src/bead-pipeline.ts:1693`
  reads the assignee, `:1701` reassigns seat-held → builder, `:1707` runs
  `preflight claim`, `:1711` runs `br update --claim`. The plan's
  `claim-before-mutation` (PLAN:88, :389–414) correctly targets this.
- But the preflight it moves earlier does **not** check readiness.
  `preflightBead` claim checks only status (`NOT_OPEN`), self-claim,
  `needs-director`, gated labels and WIP limit
  (`src/preflight.ts:408–443`). Prior-art and replayable-acceptance live in the
  shim's `br-update-lint.py:861–901` (`prior_gate`, `claim_gate`), i.e. in the
  `br update --claim` call at `:1711`, **after** the reassignment at `:1701`.
  So as written, the first build's control — "seat-held unready native row
  shows the original assignee … without reservation or spawn" — cannot pass for
  a readiness-only defect (missing WHAT/WHY, missing plant, unreplayable
  acceptance) unless readiness is inside the pre-mutation decision. The plan
  puts that readiness in `claim-preflight`, which depends on
  `claim-before-mutation` (PLAN:552) and `claim-update`, which depends on
  `readiness-core`, which depends on `claim-before-mutation` (PLAN:445). The
  DAG is inverted: the first build precedes the computation it needs.

Fix (revision 1): reorder the W0 chain to
`readiness-core → claim-update → claim-preflight → claim-before-mutation`
(and `claim-shim`/`claim-hook` after), or fold the incumbent readiness reader
into `claim-before-mutation`'s decision and drop the "first build" sequencing
claim. The other routes are covered by named owners: shim/update
(`claim-shim`, `claim-update`, PLAN:87), OMP hook (`claim-hook`, PLAN:86;
`extensions/kit-flywheel-guard.ts:2265` does run the lint helper pre-mutation),
Board leases (`board-claim`, PLAN:89), goal/next send-time recheck
(`effect-goal`, PLAN:89; `src/project-add.ts:1695` rechecks before effect),
and commit/push/land as build-admission gates (`effect-commit/-push/-land`,
PLAN:90; `scripts/commit-preflight.sh` is indeed feedback-only, `:5–17`).

Raw route hole: PLAN:91 honestly calls the absolute-native/`br` 0.7.6 raw
write "Explicitly unobserved", but no acceptance box kills it. A direct
`BR_REAL` `br update --claim` bypasses the shim entirely, so the bead is
already claimed when admission runs; `effect-pipeline`'s plant is only
"resumed state as fresh approval" (PLAN:1890). Add a plant: raw-claim an
unready row, then `pipeline run` must refuse with no reserve/spawn (revision 2).
J-2026-12-19-36's "refuse at claim and again at build admission" is satisfied
by build admission only if this plant exists.

## (b) The native storage HOLD — is the response right?

**Yes, with one user-facing contradiction.** The plan does the right things:
`native-store-probe` is a non-product probe run before any writer wiring
(PLAN:42, :415–440); `capture-codec` stores `UNKNOWN` under HOLD and never
installs a trailer as authority (PLAN:710–733); `link-apply` is held until
native proof is PASS (PLAN:1378–1404). The probe's control distinguishes
direct answer, rewrite survival, stale CAS and foreign reference, and the
observed trailer route yields HOLD, not a capture claim — exactly what the
measured loss (PLAN:68) requires.

Contradiction: §8's prompt still promises "later selection preserves the
original answer" (PLAN:355) and line 358 says "Apply accepts a later answer
without altering original answer", while under HOLD there is no durable
original to preserve. Fix (revision 3): make the final prompt line
probe-conditional, and gate `link-register`'s apply on probe-PASS evidence;
under HOLD it must register preview only.

## (c) Is the easy button really easy?

**One command to start, one to link: yes. Under 600 bytes: verified, but
fragile at the ID boundary.**

`omp-kit planning start --bead ID` and `omp-kit planning link --bead ID`
(PLAN:352–353) are the only two commands the user needs. I recomputed the
§8 golden independently: worst case with the 62-byte ID repeated three times
and three 48-byte candidates is **529 UTF-8 bytes** (277 for the short-ID
template), matching PLAN:358. The byte claim is correct.

Two weaknesses: (1) the 62-byte ID is the *observed* longest, not an enforced
bound — nothing re-checks the total after ID insertion, so a 70-byte ID
silently exceeds 600; (2) pre-release the verbs are "proposed" (PLAN:358,
:365–366), so the create-time prompt can print commands that do not yet
exist. Fix (revision 5): formatter must assert the total ≤ 600 after
substitution and drop the `Candidates:` line (never truncate an argv) on
overflow, with a plant for a 70-byte ID. The "proposed" labelling is already
handled; keep it.

## (d) Is the Jeffrey Emanuel rubric real and gradeable?

**The structure is real; the authority claim is false as written.**

R01–R12 (PLAN:108–119) map each example to a BAR row with a named falsifier,
grade is binary over applicable rows, missing evidence is `UNKNOWN`, no
compensating points, no double scoring, R IDs are trace links only. That is
gradeable, not keyword-scored. Upstream pins (PLAN:99–103) are UNVERIFIED by
me (not fetched).

False claim: PLAN:104 and PLAN:121 say "BAR v1" and "use the stamped bar".
The pinned `docs/planning/BAR@v1-64eabaf7.md` header reads
"DRAFT for the stamp" (J-2026-12-18-10); consensus rows 1–9 are scored but
unstamped, and J1–J9 are "candidate rows (stamped when Joshua says yes)"
(BAR:74). The plan scores R01 against J3 and R08 against J9 — candidate rows.
`grade-issuer` (PLAN:1243) must not mint a PASS against unstamped candidate
rows. Fix (revision 4): either Joshua stamps BAR@v1 first (record the stamp
receipt as a gate on `grade-issuer`), or `grade-issuer` enumerates consensus
rows 1–9 only with J rows advisory until stamped. Also enumerate the full
applicable row set + N/A rules in `grade-projection`; today §3 only says
"all applicable stamped rows" (PLAN:104) with no item listing them.

## (e) Eight sampled plants

All eight catch a plausible, observable defect; none is a tautology.

| Plant | Fault injected | Observable difference |
|---|---|---|
| `claim-before-mutation` (PLAN:410) | First decision moved after reassignment | Native assignee differs on refused twin |
| `native-store-probe` (PLAN:436) | Restore removed from probe with known lost original | False PASS disagrees with fresh tracker snapshot |
| `readiness-core` (PLAN:462) | Missing-plant result discarded from projection | One-defect specimen falsely qualifies |
| `duplicate-policy` (PLAN:514) | Similarity veto reinstalled | Second distinct filing returns no ID |
| `claim-update` (PLAN:541) | Readiness read from old row, not proposed content | Mixed update activates with a missing plant |
| `claim-preflight` (PLAN:568) | Incumbent readiness reader skipped in shared preflight | Conveyor reports green for one-defect row |
| `board-claim` (PLAN:652) | Board lease treated as native permission | Lease-only unready case spawns |
| `capture-codec` (PLAN:725) | Original inferred from edited trailer | Restored history disagrees with sealed original |

Weakest plant in the full set (not in the sample): `secret-storage` — "remove
one existing detection rule" names neither the rule nor the byte class, so a
plant could pass undetected if the removed rule is unused. Revision 7: name
the rule and fixture byte class.

## (f) Is 69 items the right size?

**Defensible in count; wrong in depth.** The 69 items map onto 7 claim/store
routes × claim/store/grade/effect layers plus 9 behavior-preserving
`extract-*` seams and 8 `writer-*` route covers — that decomposition is the
route matrix, not bloat. Cutting them would lose a route witness. The defect
is the critical path: `claim-before-mutation → readiness-core → claim-update
→ claim-preflight → claim-shim → claim-hook → store-hook → … → grade-reader
→ link-apply → effect-pipeline → runtime-differential → promotion-census →
release-policy` is ~15 deep and serial. Revision 6: decouple `slice-catalogue`
from `claim-preflight` (identity resolution is read-only; the W1 preview does
not need claim readiness) so Start/Link preview lands in parallel with W0.
Keep the extract/writer items; they are independent and one-cycle sized.

---

## Top 8 revisions

1. **Fix the W0 DAG inversion (PLAN:389, :441, :521, :548).** Readiness must
   be inside the pre-mutation decision. Reorder
   `readiness-core → claim-update → claim-preflight → claim-before-mutation`,
   or fold the readiness reader into the first build. As written the first
   build's control cannot pass for readiness-only defects because
   `src/preflight.ts:408–443` checks no readiness and reassignment
   (`src/bead-pipeline.ts:1701`) precedes the shim's readiness gate
   (`br-update-lint.py:861–901` via `br update --claim` at `:1711`).
2. **Add a raw-claim killing plant (PLAN:91, :1870).** Direct `BR_REAL`
   `br update --claim` on an unready row, then pipeline admission must refuse
   with no reserve/spawn. Without it, "protected build never trusts raw
   status" is a slogan, not a tested property.
3. **Make the prompt and Link apply HOLD-consistent (PLAN:355, :358, :1405).**
   "Preserves the original answer" may only print when the probe has PASSed;
   under HOLD print the UNKNOWN-preserving wording and register Link as
   preview-only until probe-PASS evidence exists.
4. **Stop calling BAR unstamped (PLAN:104, :121).** `docs/planning/BAR@v1-64eabaf7.md`
   is DRAFT; J1–J9 are candidate rows. Gate `grade-issuer` on a stamp receipt,
   or scope it to consensus rows 1–9 with J rows advisory.
5. **Enforce the 600-byte total after ID substitution (PLAN:358, :872).** The
   529-byte worst case holds only for the observed 62-byte ID. Add a
   total-length assertion and a 70-byte-ID plant that drops `Candidates:`
   rather than truncating an argv.
6. **Shorten the critical path (PLAN:764).** `slice-catalogue` should not
   depend on `claim-preflight`; identity resolution is read-only. Let W1
   Start/Link preview land in parallel with the W0 claim chain.
7. **Name the `secret-storage` plant (PLAN:468).** "Remove one existing
   detection rule" is not a sealed plant: name the rule, the byte class, and
   the fixture, with the parent-red named reason (BAR row 1).
8. **Enumerate the grade row set (PLAN:1216).** `grade-projection` must list
   every applicable BAR row, its evidence source, and the N/A rules; a
   `grade-issuer` PASS over an unenumerated subset is not a verdict.

## Verified / unverified

Verified at pin `10b1729`: `br-update-lint.py:855–910` claim/prior gates;
`src/bead-pipeline.ts:1693,1701,1707,1711` transfer-before-preflight order
and `:1244` fresh plan gate; `src/preflight.ts:408–443` claim predicates
(no readiness); `src/project-add.ts:1695` send-time recheck; `scripts/commit-preflight.sh:5–17`
feedback-only; `extensions/kit-flywheel-guard.ts:2265` pre-mutation lint;
`src/planning-skills.ts:341` `tokenRanker`; `scripts/br-shim.sh:377–413`
claim authority; BAR file draft/candidate status; prompt byte counts.
UNVERIFIED: plan's baseline measurements (PLAN:44, :72, :76), upstream
Emanuel pins (PLAN:99–103), research-artifact SHAs (PLAN:127–132).

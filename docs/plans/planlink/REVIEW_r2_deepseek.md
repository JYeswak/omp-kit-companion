# REVIEW r2 — PLANLINK1 v2 (DeepSeek)

**Verdict: NOT READY.**

Reviewed plan: `PLAN_PLANLINK_v2.md`, SHA-256 `849afe1c077449c25a448cfbfccfcbe91478af013641e7a9a372940379715ef3`.
Refine prompt: `REFINE_PROMPT_r2.md`, SHA-256 `ef6daef0d75269373cabd03d5f535abce4182e5c3332721c13c5ee7df19a09d4`.
Review basis: `omp-kit-companion` `origin/main` read at `0481ea7f711b8211c9d9f155d1d0f77986b14137` (2026-12-20T00:55:22-07:00). The plan's stated companion anchor `673e04eb44fc1c5324786b8214b5718edecf3f57` is not an ancestor of this `origin/main` (`git merge-base --is-ancestor` returned 1; merge-base `ec6ece4d03d703b837043423ba20efb3a411ea0c`), so several line ranges cited in the plan have drifted. The plan is anchored at 673e04eb; this review flags both drift and substantive errors.
Authority read: Joshua `J-2026-12-19-31` (record the answer, never forbid creation), `-32` (easy buttons), `-34`/`-35` (SOTA proof/fuzz and storage/build allocation), and `-36` (“agreed on claim not creation”). Plan-only review; I wrote only this file.

## Bottom line

The plan has the right high-level direction: creation must save valid work, readiness belongs at claim/build, plan eligibility must be scope-local, and the first release is advisory. It is not ready to admit because **W0 neither names the complete set of readiness checks nor covers the real claim seams**, and the item graph contains several cycles that are not one conveyor cycle. The most important correction is to stop treating W0 as one broad “move all readiness” package. Split it into exact, separately testable changes and put the new plan-link predicate behind advisory mode until its controls and grade reader exist.

## Blocking findings

### F1. W0 does not cover every create and claim path

The plan asserts that W0 moves readiness at `br create` and “native claim and build admission” (`PLAN_PLANLINK_v2.md:40,48,76,351-373`). The real seams are:

- `br create` via shim: `scripts/br-shim.sh:359-372` invokes `scripts/br-create-guard.py`, whose lint refusal is at `scripts/br-create-guard.py:222-231`. Covered only if W0 changes the guard and shim.
- OMP Bash `br create`/`br update`: `extensions/kit-flywheel-guard.ts:2265-2325` (`checkBeadLint`) runs `scripts/br-create-lint.py` / `scripts/br-update-lint.py`, but only for `toolName === "bash"` (`extensions/kit-flywheel-guard.ts:2266`). Covered only in instrumented Bash sessions.
- `br update --claim` via shim: `scripts/br-shim.sh:377-413` calls `omp-kit preflight claim` and `scripts/br-update-lint.py`. Covered.
- OMP conveyor claim: `src/bead-pipeline.ts:1707-1711` calls `omp-kit preflight claim` and then **native** `br update ... --claim` directly through `sh` (`const br = bin(env, "PIPELINE_BR", "br")`). This is not the Bash-tool hook, and the installed `/Users/josh/.local/bin/br` is the native 0.7.6 binary, not the shim (`type -a br`; `br --version` returned `br 0.7.6`). W0 leaf `readiness-cutover` owns only `scripts/br-create-guard.py`, `scripts/br-shim.sh`, `extensions/kit-flywheel-guard.ts`, and `scripts/br-update-lint.py` (`PLAN_PLANLINK_v2.md:361`); it does **not** own `src/preflight.ts`, `src/bead-pipeline.ts`, `scripts/br_create_guard_core.py`, or `scripts/br-create-lint.py`.
- `src/preflight.ts:376-444` is the shared claim preflight used by both the shim and the conveyor. Its `act === "claim"` branch (`:408-444`) checks status, assignee, gated labels, WIP and queued prior-art comments, but does not run the readiness set W0 claims to move. A readiness reducer placed only in `scripts/br-update-lint.py` will not protect the conveyor claim at `src/bead-pipeline.ts:1711` unless `PIPELINE_BR` happens to be the shim.
- `src/grader-next.ts:94-121` only emits a command (`br update ... --claim ...`); it does not itself claim. It is covered only when that command is executed through the hook or shim. The plan calls this “trace/role-qualified”; the code shows command generation, not enforcement.
- Board claims: `fleet-board/SKILL.md:53` says `vb tasks claim <id> --lease 45m --json` claims a **Board task**; `:60` says native `br` 0.7.6 is the tracker write path and that agents claim beads with `br ... --claim --actor`. `vb tasks claim` is not a bead claim. The plan does not mention this distinction at all.
- Fresh conveyor admission: `src/bead-pipeline.ts:1244-1245` calls `planAdmissionGate`; its body is `src/bead-pipeline.ts:1290-1338` (not `1282-1337` at current `origin/main`). That gate reads the existing v1 plan binding and whole-file graph (`src/plan-gate.ts:113-122`; `src/plan-verdict.ts:151`), and is the natural place to add the shared predicate. It is not in W0.
- Build admission: `scripts/commit-msg-bead.sh:1-120` only verifies that a commit message names an existing bead; `scripts/commit-preflight.sh:2-17` says it is author feedback, not commit admission. The plan puts actual build/effect adapters in `effect-adapters` W6 (`PLAN_PLANLINK_v2.md:911-935`). Therefore W0's acceptance sentence “failed native claim and build admission report d-negative-specimen with no custody” (`:373`) cannot be satisfied by W0's declared files.

**Required:** publish a route-by-route coverage matrix and make the common claim seam (`src/preflight.ts:preflightBead` plus `src/bead-pipeline.ts` fresh admission) part of W0 or name it as an explicit uncovered boundary. `vb tasks claim` must be stated as Board lease, never bead custody.

### F2. W0's readiness baseline is factually wrong for current `origin/main`

The plan's table says “All prospective readiness codes, including ... prior art ... replayable acceptance and plan link, report at create and refuse/status-unknown at build claim” (`PLAN_PLANLINK_v2.md:48`). The current code already does part of that:

- `scripts/br-update-lint.py:857-867` separates `claim_gate` (`--claim` or `--status in_review`), `prior_gate` (`--claim` or `--status in_progress`), and `full` content edits.
- `scripts/br-update-lint.py:861-862,888-889` already calls `priorart_failure` at claim and activation (contradicting the plan's statement that prior art is only a create veto).
- `scripts/br-update-lint.py:890-901` already calls `replayable_claim_refusal` at claim/review; this covers replayable acceptance grammar, but not `d-negative-specimen` as a content/house check.
- `scripts/br-create-lint.py:61-82` and `scripts/br_create_guard_core.py:310-338` show the create path runs `lint_prospective` = `lint_bead_failures` + `priorart_failure` + `replayable_findings`; `lint_bead_failures` (`scripts/bead_lint.py:1240-1254`) includes `b-what-why-acc`, `d-negative-specimen`, `h-placeholders`, plus release-goal/control/pitfalls checks. These are not all the same category as “plan link”.

**Required:** replace “move all readiness” with an exact code-by-code disposition table. At minimum: show `p-prior-art` and `r-verify-replayable` as already claim-enforced; add `b-what-why-acc`, `d-negative-specimen`, `h-placeholders` (and any other code currently in `lint_bead_failures` that the plan intends to move) as the actual W0 delta; keep storage/secret/malformed checks at create; and keep the new plan-link predicate advisory until the later qualification gate.

### F3. W0 is not one conveyor cycle and is missing owned files

`readiness-cutover` (`PLAN_PLANLINK_v2.md:351-373`) owns four files and claims one atomic package. The work it describes touches at least:

- `scripts/br_create_guard_core.py` — `lint_prospective` must split or be parameterized (`scripts/br_create_guard_core.py:310-338`), and the plan itself says to extend it (`PLAN_PLANLINK_v2.md:62`); the leaf does not list it.
- `scripts/br-create-lint.py` — the OMP create adapter (`scripts/br-create-lint.py:61-82`); not listed.
- `src/preflight.ts` — shared claim preflight (`:376-444`); not listed.
- `src/bead-pipeline.ts` — conveyor claim and fresh admission (`:1244-1245`, `:1707-1711`); not listed.
- Secret admission: the `kit-no-plaintext-secret` detector is closure-local inside `extensions/kit-agent-mail-guard.ts` (`secretScanner()` at `:549-552`; refusal at `:971-974`). It is not an exported reusable helper. “W0 reuses the detector ... at the storage boundary if absent” (`PLAN_PLANLINK_v2.md:47`) is new code plus an extraction, not “keep”.
- Duplicate/P0 downgrade: `scripts/br-create-guard.py:240-251` currently refuses possible duplicates (`BR_CREATE_POSSIBLE_DUPLICATE`), and `:255-265` refuses P0 over cap / invalid `--displaces`. Changing this to “save at P1 with advice” is a separate behaviour change, not a readiness move; it has no acceptance box in W0.

Over-cap files also break “one cycle” under this repo's own gates: `scripts/check-staged-module-size.sh:1-8,14` judges `.ts`, `.py` and `.sh` paths, and `scripts/module-size-check.ts:12-18` caps at 800 lines with no net growth above parent. At current `origin/main`, `extensions/kit-flywheel-guard.ts` is 3507 lines, `scripts/br-update-lint.py` is 980, `src/bead-pipeline.ts` is 7878, `src/planning-convert.ts` is 2279, `src/verify.ts` is 2620, `src/fleet-lessons.ts` is 914, `src/commands.ts` is 1616, and `src/cli.ts` is 7116. W0 cannot add lines to the guard/update-lint without a separate extraction or an exact zero-growth replacement; the leaf does not say which extracted file owns the new reducer.

**Required:** split into W0a (save-valid create and duplicate/P0 policy, including the secret helper if approved), W0b (claim readiness reducer and `preflight.ts`/pipeline adapter), and extraction beads for the over-cap files. Each extraction bead must own its new module and pass `check-staged-module-size`.

### F4. Plan-link enforcement contradicts the advisory-first promise

`PLAN_PLANLINK_v2.md:40` says “no new plan-link predicate is enforced in a pilot before its W0b control and parity.” Yet `:48` says “plan link ... refuse/status-unknown at build claim and fresh build admission,” and `:76` includes the plan-link adapter with claim/build. W0b controls and `scoped-grade` are W3 (`:599-623`), and `effect-adapters` is W6 (`:911-935`). If W0 enforces plan-link at claim before those, configured repos with `SLICE_UNRESOLVED`/`VERDICT_MISSING` can be refused again for a predicate that does not yet have a control or grade reader. That is the same failure class the plan is trying to remove.

**Required:** in W0, `PLAN_LINK_MISSING`, `SLICE_UNRESOLVED`, `PLAN_LINK_STALE`, `PLAN_GRADE_NOT_PASS`, and `PLAN_EVIDENCE_UNAVAILABLE` are advisory only; only the existing readiness codes that W0 deliberately moves may refuse at claim. The `PLAN_LINK_*` refusals move to the promotion/activation boundary after W0b controls, `scoped-grade`, and `effect-adapters` parity.

### F5. Board-driven claims and the build boundary are not specified

`vb tasks claim` is a Board lease, not a bead claim (`fleet-board/SKILL.md:53,60`). The plan never says what happens when a Board task names a bead or when `vb tasks run --ready` starts a worker. The only safe answer is explicit: a Board claim does not grant bead custody or build admission; the worker must still claim the bead through a covered seam (`br update --claim` via the installed shim/hook or `omp-kit preflight claim` plus the conveyor adapter). Board `res/<project>` reservations are file holds, not build readiness. Add this non-goal to §1 or §2 and add a negative test that a claimed Board task alone cannot pass build admission.

### F6. `native-store` is an unproven probe, not a W2 implementation

The plan's storage item (`PLAN_PLANLINK_v2.md:573-598`) remains a HYPOTHESIS. I verified installed `br 0.7.6` has `--append-notes` (help line 46), `--if-unchanged` (line 72), and `--external-ref` (line 105), and that `br gate report` and `br audit record` exist. I did **not** verify that `--append-notes` plus `--external-ref` plus `--if-unchanged` are one atomic write with the required identity/restore contract, nor that `br audit record`/gate rows survive export/restore with the needed key. The leaf's AC asserts “same ID after native round trip” and “restore reads original answer and linked ref” unconditionally; if the probe fails there is no passing branch, so W2 cannot be one cycle. It also names `scripts/br_create_guard_core.py` while W0 needs that same file.

**Required:** add a first-class `native-store-probe` decision item before `native-store` (or make `native-store` depend on the probe). Its acceptance must record PASS or HOLD; on HOLD, keep advisory Start/Link preview and hold Link Apply, as §1 already allows. Do not claim “immutable” from `--if-unchanged`; CAS proves concurrency safety, not immutability or non-content retention.

### F7. The 26-item graph is not one cycle per item, and several planted boxes are not single falsifiers

I checked every item block (`PLAN_PLANLINK_v2.md:351-961`). The following cannot meet the plan's own “one conveyor cycle, one real plant at the parent” claim:

- `readiness-cutover`: not one cycle (F1–F4 above).
- `writer-convert` (`:649-668`), `writer-verify` (`:689-708`), `writer-lessons` (`:709-728`): owned files `src/planning-convert.ts` (2279), `src/verify.ts` (2620), and `src/fleet-lessons.ts` (914) are over the 800-line cap; each needs an extraction cycle or a zero-growth replacement plan not present in the leaf.
- `effect-adapters` (`:911-935`): owns `src/bead-pipeline.ts` (7878) and changes commit-msg/push/land; no extraction or split; depends on `proof-integration` W7 while §7 (§:264) lists W6 before W8 and omits W7 from the delivery sentence.
- `native-store` (`:573-598`): probe unproven; no PASS/HOLD branch.
- `control-private` (`:525-548`), `control-cfs` (`:549-572`): own files in other repos (`COMPREHENSIVE_PLAN_FOR_OMP_KIT.md`, CFS `docs/stamp/plan.md`) but their acceptance runs `bun test tests/cli/planlink-controls.test.ts` in the companion repo. A companion fixture test cannot prove the private/CFS live control. They also depend only on `readiness-cutover`, not on the W3 grade reader, so the required grade evidence cannot exist at the parent.
- `chief-readback` (`:860-883`): owns private `skills/omp-kit-chief/scripts/tick.py` but its acceptance is another companion `tests/cli/planlink-audit.test.ts` fixture. That fixture can pass without executing the private tick; it is not a parent-failing plant for the owning file.
- `scoped-grade` (`:599-623`): one planted box combines “false churn” (must be accepted) and “changed own row” (must be refused). One box cannot fail for both unless split; split into a churn control and a changed-own-row negative.
- `native-store` planted box (“description rewrite or stale CAS”), `writer-reconcile` (“disabled writer and external q”), `proof-integration` (“axiom sorry and runtime defect”), and `effect-adapters` (“unchecked path and independent hold”) each pack multiple causal defects into one box. Split them so each named defect has its own parent-failing specimen.
- `release-policy` (`:937-960`): combines policy store, installed command registration, two-host artifact identity, rollback, sampling and promotion. That is not one cycle; split into policy/command, installed rollback proof, and promotion sampling.

All other items (`start-command`, `link-preview`, `create-advice`, `advisory-register`, `native-audit`, `writer-intake`, `writer-loop`, `writer-place`, `writer-repair`, `writer-tsv`, `writer-reconcile`) are structurally one small file/route each, subject to the parent-failing plant wording. `create-advice` is the only owner of the rendered prompt; W0's “emits the plan question” must not also render it (see F9).

### F8. Lean statements are in the right direction but W1 can still pass with `sorry`; one locality theorem is near-tautological

`proof-model` (`PLAN_PLANLINK_v2.md:451-474`) has a real-looking list of named theorems, but its control command is only `lake build` (`:472`). Lean compiles a `sorry` theorem successfully; the `lake check --paranoid` + `Audit.lean` + axiom audit is deferred to `proof-integration` W7 (`:884-910`). Therefore W1 can be green on a model with `sorry` or an added axiom, contrary to “bodies compiled in W1, no sorry” and G3. The planted negative tests a “bad proof model law” (custody using answer), not `sorry`/axiom injection.

The theorem statements also need tightening:

- `amendment_local` (`:294`) takes `sliceDigest x = sliceDigest y`, `sliceReview x = sliceReview y`, `applicableRows x = applicableRows y`, and `rootedGraph x = rootedGraph y` as hypotheses and concludes `eligible x = eligible y`. If `eligible` is defined solely from those projections, this is a definitional tautology; it does not prove that an unrelated native write preserves those projections. Add an `unrelatedNativeWrite` preservation lemma (and a test that an unrelated bead write changes none of the four) rather than asserting equality as a premise.
- `build_sound` (`:296`) says custody implies `currentSlice ∧ scopeCovered ∧ independentReview`; it omits the grade-pass/applicable-row obligation that `PLANLINK_v2` says build admission needs, and it must distinguish advisory mode from enforced mode. Otherwise the theorem is false in advisory mode or proves less than the claimed readiness predicate.
- `safe_capture_iff` (`:293`) assumes `capture` yields a `.stores` boolean. Include malformed-secret/storage failures in `safeToStore` and prove `capture` always preserves the original record/ID when it stores; otherwise it is only a restatement of a definition.
- The empty transitive axiom allowlist is a hypothesis. Require `#print axioms` measurement first; if any constructive proof uses `propext`/`Quot.sound`, record the exact allowlist and rationale instead of assuming empty.

### F9. Prompt ownership is split between W0 and W1

`PLAN_PLANLINK_v2.md:40` says W0 “preserves findings and emits the plan question.” `create-advice` W1 (`:427-450`) owns `extensions/prior-art.ts` “for one nonblocking rendered prompt” and says “Preserve JSON/stdout and avoid duplicate output.” W0 also owns `scripts/br-shim.sh`, `extensions/kit-flywheel-guard.ts`, and `scripts/br-update-lint.py`, which can print advice through the shim, the Bash hook, and the prior-art extension. Two independent renderers in one session will double-print unless W0 emits only a structured payload and W1 owns all rendering. The plan has no shared payload owner or suppression contract.

**Required:** make `create-advice` the sole renderer (or make W0 return a typed advice payload and W1 consume it); remove “emits the plan question” from W0's owned behavior and add a duplicate-output test across shim + OMP hook + `prior-art.ts`.

### F10. Secondary line/claim corrections

- At `origin/main` `0481ea7`, `extensions/kit-flywheel-guard.ts` lint constants are at `:2108-2116`, not `:2255-2276`; `checkBeadLint` is at `:2265-2325`, not `:2402-2482`. The plan's `673e04eb` citation is not false at its anchor, but it is stale for the requested `origin/main` check.
- `src/bead-pipeline.ts` claim is at `:1711`, not `:1708`; fresh admission call is `:1244-1245`, and `planAdmissionGate` is `:1290-1338`, not `:1282-1337`.
- `src/planning-convert.ts:382-404` should be `:381-398` at current `origin/main` (function at `:386-398`).
- `PLAN_PLANLINK_v2.md:961` says “26 leaves, 52 edges.” There are 26 items and 52 dependency edges, but only `release-policy` is a graph sink; the eight writer items are not graph leaves because `writer-reconcile` depends on them. Use “26 items, 52 edges, final sink `release-policy`.”
- Emanuel citations: the pinned B/S/A documents are reachable and the quoted line ranges are broadly accurate. Two framing issues: R01's B “Scope 367-402” is the scope/architecture boundary and non-goals, not an actor journey; R07's A “354-368” is the risk register, while the marginal-alternative argument is A `101-131`. Do not use those ranges as sole support for R01/R07 without naming the actual section. The R12 note correctly does not claim Emanuel used Lean for this plan.
- `PLAN_PLANLINK_v2.md:264` delivery sentence omits `proof-integration` W7 while `effect-adapters` W6 depends on it (`:915`). State W7 before W6 or renumber the labels.

## Answers to the four required questions

### (a) Is W0 truly one conveyor cycle and does it cover every create/claim path?

**No.** W0 is not one cycle and does not cover every path as written. It misses `src/preflight.ts:408-444`, `src/bead-pipeline.ts:1707-1711`, `scripts/br_create_guard_core.py:310-338`, `scripts/br-create-lint.py:61-82`, and the secret-detector extraction. It also misses Board task claims (`vb tasks claim`, `fleet-board/SKILL.md:53,60`) and does not distinguish Board lease from bead custody. Its build-admission acceptance cannot be satisfied by W0's owned files because build admission is in `effect-adapters` W6 and commit-msg/push hooks (`scripts/commit-msg-bead.sh`, `scripts/check-pushed-beads.sh`, `scripts/commit-preflight.sh:2-17`). At minimum split into W0a save-valid create, W0b claim readiness at `src/preflight.ts` + `scripts/br-update-lint.py`, and W0c conveyor/effect adapter; add the missing files and coverage tests.

### (b) Is each of the 26 items one cycle with a planted box that can fail at its parent?

Only the small new-file/route items are plausibly one cycle. The table below records the exceptions; “plant” means the named planted box is a single parent-failing defect, not a bundled assertion.

| Item | One cycle? | Planted box / note |
|---|---|---|
| readiness-cutover | No | Broader than four files; missing `src/preflight.ts`, `src/bead-pipeline.ts`, `br_create_guard_core.py`, `br-create-lint.py`; over-cap modules; no-P0/duplicate/secret boxes. |
| start-command | Yes | Plant competing plan/clobber fails if overwrite/duplicate guard removed. |
| link-preview | Yes | Plant cross-repo offer fails if repo filter removed. |
| create-advice | Yes, after single renderer | Plant multibyte overflow; add duplicate-output test. |
| proof-model | No | `lake build` passes with `sorry`; no axiom audit in W1; locality theorem needs preservation lemma. |
| advisory-register | Yes, with extraction | Over-cap `commands.ts`/`cli.ts`; plan already mentions extraction; verify no net growth. |
| control-companion | No (qualification) | Fixture can be one cycle; live grade depends on W3 `scoped-grade`. Add `qualify-controls` under W3. |
| control-private | No | Cross-repo file, companion fixture test; needs private repo test/authority and W3 grade. |
| control-cfs | No | Cross-repo CFS file, companion fixture test; needs CFS repo test/authority and W3 grade. |
| native-store | No | Probe/HOLD branch missing; over-cap overlap with W0; no atomic/restore evidence. |
| scoped-grade | No (plant split) | One box combines churn control and changed-own-row negative; split. |
| link-apply | Yes | Add foreign `external_ref` preservation test; plant stale offer race is single. |
| writer-convert | No | `src/planning-convert.ts` is 2279 lines; needs extraction. |
| writer-intake | Yes | `src/intake-verb.ts` 337 lines; one route. |
| writer-verify | No | `src/verify.ts` is 2620 lines; needs extraction. |
| writer-lessons | No | `src/fleet-lessons.ts` is 914 lines; needs extraction. |
| writer-loop | Yes | `src/loop-close.ts` 665 lines. |
| writer-place | Yes | `scripts/beads_place.py` 188 lines. |
| writer-repair | Yes | `scripts/agent-fix-beads.sh` 133 lines. |
| writer-tsv | Yes | `scripts/file-plan-beads.ts` 480 lines. |
| writer-reconcile | Yes after split | Plant bundles disabled writer + external `q`; split. |
| native-audit | Yes after split | Plant missing page + duplicate alias; split. |
| chief-readback | No | Owns private `tick.py` but tests companion fixture; needs actual private script execution/readback. |
| proof-integration | Yes after split | Plant bundles axiom/sorry/runtime defect; split. |
| effect-adapters | No | `src/bead-pipeline.ts` 7878 lines; plant bundles unchecked path + hold; build/admission is here, not W0. |
| release-policy | No | Bundles policy store, CLI registration, two-host release, rollback, sampling; split. |

The table's 26 rows are the full item set; the plan calls them 26 leaves. For every plant, the plan should state the exact parent mutation and the failing assertion, not only “rc 0 detecting ...”.

### (c) Are the Lean theorems real statements with a machine `sorry`/axiom ban?

The theorem list is a credible starting model, but it is not yet a machine-enforced proof contract. The `sorry`/axiom ban exists only in the later `proof-integration` command (`PLAN_PLANLINK_v2.md:895`), not in `proof-model` (`:472`). A `lake build`-only green in W1 can carry `sorry`. The statements `safe_capture_iff`, `unready_no_custody`, `answer_noninterference`, `stale_link_identity`, `link_preserves_answer`, and `episode_idempotent` are real enough to implement if their types are defined in `Planlink.lean`; `amendment_local` needs a genuine preservation theorem, and `build_sound` needs grade/applicability and an advisory/enforced distinction. Add `lake check --paranoid`, `Audit.lean`, a transitive axiom audit, and injected-`sorry`/injected-axiom negative tests to the W1 proof-model acceptance. Do not claim an empty axiom allowlist until `#print axioms` is measured.

### (d) What is the riskiest item to build first, and why?

**`native-store` (the storage probe) is the riskiest architectural item; W0 is the riskiest live-install item.** Native storage must prove one-create identity, a trailer/answer that survives description rewrites or restore, and a non-content link CAS with export/restore retention. I verified installed `br 0.7.6` has `--external-ref`, `--append-notes`, `--if-unchanged` and `br gate`/`br audit`, but not that they compose into the required atomic/identity-retention contract. If they do not, Link Apply must be held (as §1 says) and the whole answer/link/miss design changes. Build a bounded probe before W2 wiring and before exposing Link Apply. W0 is riskiest to install because it changes live create/claim refusal semantics across several adapters; first ship only its save-valid-create piece with a coverage matrix and preserve existing claim safety.

## Top 8 revisions (git-diff style)

The following are the eight changes I would require before re-review. Each is shown as a diff against the plan.

### R1. Correct the readiness delta and make plan-link advisory in W0

**Reason:** `p-prior-art` and `r-verify-replayable` already refuse at claim (`scripts/br-update-lint.py:861-862,890-901`); W0 must name only the actual delta and must not enforce plan-link before W0b/W3/W6.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -40,7 +40,9 @@
-Joshua decided... W0 is the first implementation item. It removes readiness refusals from both actual create adapters, preserves findings and emits the plan question. The first visible release is the advisory easy button; no new plan-link predicate is enforced in a pilot before its W0b control and parity.
+Joshua decided... W0 is the first implementation item. It removes only the readiness refusals named in W0a/W0b from the actual create adapters, preserves findings, and emits a typed advice payload (rendering is owned by create-advice). W0 does not enforce any new PLAN_LINK_* refusal; those remain advisory until W0b controls, scoped-grade, and effect-adapters parity are proven.
@@ -48,7 +50,12 @@
-| ... | **Move readiness.** All prospective readiness codes, including house format, prior art, planted negative, replayable acceptance and plan link, report at create and refuse/status-unknown at build claim and fresh build admission. Preserve exact per-check codes; ...
+| ... | **Move the exact delta.** `p-prior-art` and `r-verify-replayable` already refuse at claim (`scripts/br-update-lint.py:861-862,888-901`). W0 moves only `b-what-why-acc`, `d-negative-specimen`, `h-placeholders` and the explicitly listed other codes from `lint_bead_failures` (`scripts/bead_lint.py:1240-1254`) that are not storage/secret checks. Keep create storage safety, malformed-record refusal, and existing claim safety. `PLAN_LINK_MISSING`/`SLICE_UNRESOLVED`/`PLAN_LINK_STALE`/`PLAN_GRADE_NOT_PASS`/`PLAN_EVIDENCE_UNAVAILABLE` stay advisory in W0 and move to the later activation boundary. |
@@ -76,7 +83,7 @@
-HYPOTHESIS: Use one readiness reducer and adapters at `br update --claim` (pane shim and OMP tool path, existing `scripts/br-update-lint.py`), native claims in installed kit (e.g. `src/bead-pipeline.ts:1708`, `src/grader-next.ts` trace/role-qualified), `project`/next goal decision, and fresh conveyor admission **before** custody (`src/bead-pipeline.ts:1282–1337`). ...
+HYPOTHESIS: Use one readiness reducer at `src/preflight.ts:preflightBead` (`:408-444`) and `scripts/br-update-lint.py`, with adapters at the br shim (`scripts/br-shim.sh:377-413`), the OMP bash hook (`extensions/kit-flywheel-guard.ts:2265-2325`), the conveyor claim (`src/bead-pipeline.ts:1707-1711`), and fresh conveyor admission (`src/bead-pipeline.ts:1244-1245,1290-1338`). Record `src/grader-next.ts:94-121` as command emission only, not enforcement. Board `vb tasks claim` is task custody only. ...
```

### R2. Replace the W0 leaf with W0a/W0b/W0c and the complete file list

**Reason:** the current leaf owns four files (`PLAN_PLANLINK_v2.md:351-373`) but W0 requires the shared guard core, create lint adapter, preflight, conveyor claim, and secret helper. Split by conveyor cycle.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -351,24 +351,40 @@
-### readiness-cutover — W0: save incomplete beads and check readiness at claim
+### save-valid-create — W0a: save valid records without readiness vetoes
 type: feature
 priority: 1
 labels: kind:tooling, mission:planlink
 depends-on:
 ...
-HYPOTHESIS: Own scripts/br-create-guard.py, scripts/br-shim.sh, extensions/kit-flywheel-guard.ts and scripts/br-update-lint.py atomically for the existing installed admission family...
+HYPOTHESIS: Own scripts/br-create-guard.py, scripts/br-shim.sh, scripts/br_create_guard_core.py and scripts/br-create-lint.py. Keep malformed/native storage and the existing secret boundary; remove only the explicitly named readiness refusals and the duplicate/P0 refusal pair after its own test. Do not change claim-code behavior here.
+HYPOTHESIS: Add create-path tests for shim, OMP bash hook, `br create -f`, `br q`, and direct native create (explicitly unobserved), plus duplicate and P0-over-cap advice cases.
 ...
+### claim-readiness — W0b: one claim reducer for existing readiness codes
+depends-on: save-valid-create
+Own scripts/br-update-lint.py, src/preflight.ts, and the extraction module that moves b/d/h logic out of over-cap files. Add the claim reducer to `preflightBead` (`src/preflight.ts:408-444`) and `br-update-lint.py`; keep `p-prior-art`/`r-verify-replayable` behavior; no `PLAN_LINK_*` refusal.
+Acceptance: shim claim, pipeline claim, preflight claim all refuse the same code with no custody; remove reducer => each path admits.
+
+### conveyor-claim-adapter — W0c: adapter at the conveyor's direct claim
+depends-on: claim-readiness
+Own src/bead-pipeline.ts (with extraction to satisfy 800-line cap), src/grader-next.ts only if command text changes. The conveyor must call the shared predicate before `br update --claim` and before custody; add test that direct `PIPELINE_BR` cannot pass an unready claim.
```

### R3. Move build admission out of W0 and add the coverage matrix

**Reason:** W0's AC claims build refusal (`:373`) but build admission is in W6 `effect-adapters` and commit/push/land hooks, which W0 does not own. The current code shows `scripts/commit-msg-bead.sh` only checks bead existence and `scripts/commit-preflight.sh:2-17` is feedback.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -371,8 +371,9 @@
-- [ ] [a] [build] Control. ... failed native claim and build admission report d-negative-specimen with no custody.
+- [ ] [a] [build] Control. ... failed native claim reports d-negative-specimen with no custody; build admission is tested in `effect-adapters` W6, not here.
 - [ ] [a] [build] Planted negative. ... false admit with same real native record...
+- [ ] [a] [build] Route matrix: shim create, OMP bash create, shim claim, preflight claim, conveyor claim, pipeline fresh admission, `grader-next` command (hook/shim only), `vb tasks claim` (no bead custody), `br q`/batch (explicit gap or covered).
 ...
@@ -911,7 +912,10 @@
 ### effect-adapters — W6: use one predicate at actual protected boundaries
...
-HYPOTHESIS: Integrate src/bead-pipeline.ts, scripts/commit-msg-bead.sh, scripts/check-pushed-beads.sh and existing land gate...
+HYPOTHESIS: Integrate src/bead-pipeline.ts (extract first; 7878 lines), scripts/commit-msg-bead.sh, scripts/check-pushed-beads.sh and existing land gate; own actual build admission here. Add a negative test that removing the adapter lets an unready commit/push/land through.
```

### R4. Fix the over-cap cycle problem with explicit extraction items

**Reason:** `scripts/check-staged-module-size.sh:1-8,14` judges `.ts`, `.py`, and `.sh`; `module-size-check.ts:12-18` caps growth on the nine named over-cap modules plus `scripts/br-update-lint.py` (980 lines). Items that own these files cannot be one cycle unless they own a zero-growth replacement or an extraction child.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -361,5 +361,7 @@
+HYPOTHESIS: Depends on extraction beads: extract the lint/claim helper from `extensions/kit-flywheel-guard.ts` (3507 lines) and `scripts/br-update-lint.py` (980 lines) before adding behavior; extract `src/bead-pipeline.ts` (7878), `src/planning-convert.ts` (2279), `src/verify.ts` (2620), and `src/fleet-lessons.ts` (914) before adding call sites. Each extraction names its new module and has a zero-growth check.
@@ -649,6 +651,7 @@
 ### writer-convert ...
+HYPOTHESIS: Depends on an extraction child for `src/planning-convert.ts`; the writer change lands in the new module and `src/planning-convert.ts` does not grow.
@@ -689,6 +692,7 @@
 ### writer-verify ...
+HYPOTHESIS: Depends on an extraction child for `src/verify.ts`.
@@ -709,6 +713,7 @@
 ### writer-lessons ...
+HYPOTHESIS: Depends on an extraction child for `src/fleet-lessons.ts`.
@@ -911,7 +916,8 @@
 ### effect-adapters ...
+HYPOTHESIS: Depends on an extraction child for `src/bead-pipeline.ts`; no new lines in the over-cap file.
```

### R5. Separate duplicate/P0 policy and extract the secret scanner

**Reason:** `scripts/br-create-guard.py:240-251` currently refuses duplicates and `:255-265` refuses P0 over cap/invalid `--displaces`; silently saving P0 as P1 is a new product decision needing its own AC. `extensions/kit-agent-mail-guard.ts:549-552` keeps `secretScanner()` closure-local and `:971-974` is an Agent Mail refusal; it is not an exported create guard.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -45,3 +45,5 @@
+| Duplicate and P0 cap (`scripts/br-create-guard.py:240-265`) | **Separate W0a policy item.** Save distinct valid intake and show similar IDs in advice; do not refuse `--not-duplicate` merely for matching; keep invalid side-effect requests from modifying old beads. If requested P0 would cross the cap without proven displacement, save at P1 and print requested/stored priority + reason; add a test for P0->P1 and a test that no implicit demotion of another bead occurs. |
+| Secret admission | **Extract, don't call it keep.** `secretScanner()` is closure-local at `extensions/kit-agent-mail-guard.ts:549-552`; extract a shared secret-scan helper with its own test, then call it from both create adapters before native write. Prove synthetic secret rejected, redacted control accepted, no secret body in advice/event/ID, and zero tracker bytes. |
```

### R6. Make native storage a probe-first decision and reorder dependencies

**Reason:** installed `br update` supports `--external-ref` (help line 105), `--append-notes` (46), and `--if-unchanged` (72); `br gate report` and `br audit record` exist. But the atomic/restore/export contract is unverified, and the current leaf's AC has no HOLD branch.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -573,6 +573,14 @@
+### native-store-probe — W1: prove or hold native retention before wiring
+type: task
+priority: 1
+depends-on: readiness-cutover
+WHAT: Probe installed `br 0.7.6` for one native create, final trailer readback, `--external-ref --append-notes --if-unchanged` atomicity/idempotence, description rewrite recovery, and `br gate`/`br audit` export/restore retention. No product wiring in this item.
+ACCEPTANCE: PASS produces a durable ID and exact readback; HOLD records the failed contract, keeps Link Apply held, and leaves Start/Link preview advisory. Never claim immutable from CAS alone.
+
 ### native-store — W2: choose and wire native round-trip capture and link storage
-depends-on: readiness-cutover, advisory-register
+depends-on: native-store-probe, readiness-cutover, advisory-register
@@ -590,2 +598,3 @@
-- [ ] [a] [build] Control. ... restore reads original answer and linked ref for existing record.
+- [ ] [a] [build] Control. ... restore reads original answer and linked ref for existing record (only when native-store-probe is PASS).
+- [ ] [a] [build] HOLD branch: probe refused -> Link Apply is held; advisory Start/Link preview still works.
```

### R7. Put the `sorry`/axiom ban inside `proof-model` and strengthen the laws

**Reason:** `proof-model` only runs `lake build` (`:472`), so `sorry` passes; `lake check --paranoid` and `Audit.lean` are only in `proof-integration` (`:895`). `amendment_local` (`:294`) assumes the equality it should prove, and `build_sound` (`:296`) omits grade/applicability and advisory-mode distinction.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -293,7 +293,10 @@
-theorem amendment_local ... : sameBoundary x y → sliceDigest x = sliceDigest y → ... → eligible x = eligible y
+theorem unrelated_write_preserves_locality ... : unrelatedNativeWrite x w → sameBoundary x (applyWrite x w) → sliceDigest x = sliceDigest (applyWrite x w) ∧ rootedGraph x = rootedGraph (applyWrite x w)
+theorem eligible_of_projections ... : eligible x = eligibleOf (sliceDigest x) (sliceReview x) (applicableRows x) (rootedGraph x)
-theorem build_sound ... : (build x).custody = true → currentSlice x ∧ scopeCovered x ∧ independentReview x
+theorem build_sound_enforced ... : (enforcedBuild x).custody = true → currentSlice x ∧ scopeCovered x ∧ independentReview x ∧ gradePass x ∧ applicableRows x
+theorem advisory_not_enforced ... : (advisoryBuild x).custody = false
@@ -472,2 +475,4 @@
-- [ ] [a] [build] Control. HYPOTHESIS: `(cd formal/planlink && lake build) && bun test tests/cli/planlink-model.test.ts` ...
+- [ ] [a] [build] Control. HYPOTHESIS: `(cd formal/planlink && lake build && lake check --paranoid && lake env lean Audit.lean) && bun test tests/cli/planlink-model.test.ts` ...
+- [ ] [a] [build] Planted negative. Inject `sorry`, `sorryAx`, and an added `axiom` one at a time; each must fail the W1 `lake check --paranoid`/`Audit.lean` box even when `lake build` returns 0.
```

### R8. Move cross-repo controls and chief readback to owning-repo tests; split bundled plants and release-policy

**Reason:** `control-private` (`:525-548`) and `control-cfs` (`:549-572`) own files in other repos but test via companion `tests/cli/planlink-controls.test.ts`; `chief-readback` (`:860-883`) owns private `tick.py` but tests via companion `planlink-audit.test.ts`. Those fixtures cannot fail at the owning parent. Also `scoped-grade` (`:620`), `native-store` (`:589`), `writer-reconcile` (`:828`), `proof-integration` (`:904`), and `effect-adapters` (`:927`) pack multiple defects into one planted box.

```diff
--- a/PLAN_PLANLINK_v2.md
+++ b/PLAN_PLANLINK_v2.md
@@ -525,7 +525,9 @@
-control-private ... depends-on: readiness-cutover
+control-private ... depends-on: readiness-cutover, qualify-controls
+ACCEPTANCE: private repo runs `bun test`/its own reader against `COMPREHENSIVE_PLAN_FOR_OMP_KIT.md`; companion fixture is only the stale-twin test. Do not claim private live grade until W3 `qualify-controls`.
+control-cfs ... same owning-repo rule for CFS `docs/stamp/plan.md`.
@@ -860,7 +862,9 @@
-chief-readback ... ACCEPTANCE: `bun test tests/cli/planlink-audit.test.ts ...`
+chief-readback ... ACCEPTANCE: private `skills/omp-kit-chief/scripts/tick.py` runs against the typed audit fixture and actual output is read back; companion test is only a contract fixture, not the parent proof.
@@ -599,7 +601,9 @@
-scoped-grade Planted negative: ... 'plant whole hash and changed own row'
+split: (a) unrelated sibling/500 writes -> eligible (control); (b) changed own digest/dependency/independence -> refused (negative).
@@ -911,7 +915,9 @@
-effect-adapters Planted negative: 'plant unchecked path and independent hold'
+split: (a) hidden src write on unchecked path -> refusal; (b) new-policy rollback with independent hold -> hold remains red.
@@ -937,7 +943,10 @@
-release-policy ...
+split release-policy into W8a (policy store + command registration), W8b (two-host release/install + measured rollback), W8c (promotion sampling/evidence). Each is one conveyor cycle; none claims promotion from fixture alone.
```

## Recommended admission conditions

Do not convert this plan until:

1. W0 is split and the route matrix names all six coverage gaps (F1); no `PLAN_LINK_*` refusal is in W0 (F4).
2. `src/preflight.ts:preflightBead` and `src/bead-pipeline.ts:1707-1711` are owned by a W0b/W0c item, and build admission is explicitly W6 (F1/F3).
3. `native-store-probe` returns a recorded PASS or HOLD (F6).
4. `proof-model` has `lake check --paranoid` + `Audit.lean` + injected `sorry`/axiom negative tests, and `amendment_local` has a preservation lemma (F8).
5. Cross-repo controls/chief readback run the owning repo's actual script, not only a companion fixture; all bundled plants are split (F7).
6. The nine over-cap modules plus `scripts/br-update-lint.py` have extraction owners or zero-growth replacement tests (F3).
7. The plan's line refs are refreshed against `0481ea7` or the plan explicitly pins `673e04eb` as its only source anchor (F10).

## What I did not verify

- I did not run the plan's proposed `bun test` commands; most target files are new and not present in this tree.
- I did not run `lake build`/`lake check`; no Lean project exists in the checked tree.
- I did not test `br update --append-notes --external-ref --if-unchanged` against a live tracker; I only read the installed help and command availability.
- I did not reproduce the 200 gate-event refusals or the 79-snapshot P7 counts; those are taken as quoted by the plan/R1 evidence and are not independently re-counted here.

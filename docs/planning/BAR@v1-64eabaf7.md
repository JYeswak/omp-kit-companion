# BAR.md — the planning standard (draft for Joshua's stamp, 2026-12-18)

Status: **DRAFT for the stamp** (J-2026-12-18-10). Drafted by FoggyValley (not a wizard) from the three wizards' files; TealPuma is the challenger. No plan is graded here.
Round: 3 ideas files → 3 cross-score files → 3 reactions → 3 rebuttals (FABLE, SEAT, and MUSE's late one at 11:26Z — included, so phase 6.5 has all three). **Phases 6.75 (steelman) and 6.9 (blind spots) were skipped.**
Challenge: TealPuma's challenge (#189537) — 2 KEEP, 13 FIX — was accepted in full (#189548) and applied in place. Every FIX corrected a "today" citation, a builder claim or a test that could not fire; the criteria themselves are unchanged.

## How a row got in

- **CONSENSUS**: both non-author wizards scored the criterion 700+ in `BAR_SCORES_*`. Duplicates merged (SEAT 1 = MUSE 1 = FABLE 1; SEAT 2 = MUSE 4; SEAT 3 = FABLE 2; SEAT 7 = FABLE 7; SEAT 9 = FABLE 3). Narrowed to the form a scorer named.
- **CONTESTED**: one 700+, one under — both reasons, one line each.
- **KILLED**: both under 400 — none among the 30.
- **Joshua**: later rules and CHIEF-NOTES inputs, marked with their ids.
- No score was adjusted by a rebuttal: each hill was defended only by its author, and the low scorer's rebuttal either attacked it or was silent (appendix A2).

## CONSENSUS — the stamped rows

Each row: criterion · pass/fail test · 0.2.220 check (code line) or builder bead · planted failing plan line.

**1. Executable acceptance, planted negative, frozen oracle** — SEAT 1 (930/940), MUSE 1 (880/950), FABLE 1 (920/930).
- *Criterion:* every executable bead has verifier-replayable acceptance boxes (a command and expected outcome); every behaviour change has a control and a planted negative that fails at the parent for the named reason; the check is bound to where it is judged (a clean export, a CI lane), and the oracle exists before the build.
- *Test:* admission refuses VAGUE_ACCEPTANCE, VACUOUS_PLANTED_NEGATIVE, OUTPUT_CONTRACT_MISSING, ORACLE_MISSING, ACCEPTANCE_SCOPE_UNCOVERED; examiner runs each planted command at the parent in a clean export (non-zero, naming the refused thing) and asks of a sampled box "what is the cheapest wrong implementation that passes this?"
- *Today:* partly — `src/planning-convert.ts:1892-1897,1917`; `src/planning-score.ts:644-677` bead_self_contained checks acceptance presence and description length only ("not semantic acceptance"). Planted-parent and consumer reach are not checked: builders `ompkit-14ice` REPLAYGATE1, `ompkit-89qba` BOXRECORD1, `ompkit-d0zi7` TESTPATH1, `ompkit-0zuq4` PLANTVACUOUS1.
- *Planted failing line:* `- [ ] [a] [build] it works. \`npm test\` -> rc 0` (no planted negative, no oracle, no output contract).

**2. Every load-bearing claim about the world resolves at a pinned revision and is true** — SEAT 3 (890/870), FABLE 2 (880/900).
- *Criterion:* every load-bearing statement about existing code, tools, trackers, data, dependencies or research carries a citation a third party can resolve at a pinned revision (path:line, commit, command + output + date, tracker id, link), quoted or hashed if mutable; statements about the target are marked HYPOTHESIS/OPEN, never FACT.
- *Test:* resolve every citation at its pin; sample ten FACTs and re-derive them independently; pass = none refuted.
- *Today:* no check in 0.2.220 — `SCORE_METRIC_NAMES` has 12 names (`src/planning-score.ts:136`), none for citations; `ORACLE_MISSING` at `planning-convert.ts:1897` only requires an oracle file. No builder bead yet (PLANOPS item 3 maps it and files one; `ompkit-pmscw` builds admission provenance and blend completeness, not citation resolution).
- *Planted failing line:* "`omp-kit planning blind` ships in 0.2.220 (`src/planning-blind.ts`)." (no such verb or file).

**3. The graph is an argument for execution order: contract on every edge, units sized to one cycle** — SEAT 7 (820/750), FABLE 7 (760/780).
- *Criterion:* no cycles; every blocking edge names the contract that crosses it; the plan states ready-set width, longest chain, critical path; each unit owns disjoint paths and fits one conveyor cycle (size from the measured record).
- *Test:* cycle and edge-without-artifact checks are tool-side: admission refuses DEPENDENCY_CYCLE, DANGLING_DEPENDENCY, REQUIRED_INPUT_UNRESOLVED, REQUIRED_INPUT_EDGE_MISSING, UNNECESSARY_DEPENDENCY; `planning score` bead_breadth (default max_files 5, max_components 3). Path overlap inside the ready set is examiner-only at 0.2.220 (the conveyor's own reservation refuses a held path at dispatch; neither admission nor the score checks it).
- *Today:* partly — `src/planning-convert.ts:1877,1904-1913`; `src/planning-score.ts:680-714`. Semantic DAG checks: `ompkit-tz1p6.8` HW-04; dependency parse: `ompkit-tzd2f5` PLANDEPS1.
- *Planted failing line:* two beads in the same file linked by `depends-on` with no artifact named across the edge.

**4. A unit is self-contained for a fresh, cheaper agent** — SEAT 9 (770/790), FABLE 3 (830/850).
- *Criterion:* a sampled fresh read-only agent, given only the unit and the repository manual, restates its purpose, files, contracts, checks and first three actions with zero blocking questions.
- *Test:* fresh-agent simulation on at least 5 units or 10% (always the most obscure); restated checks equal the unit's; every named file exists or is declared new.
- *Today:* no fresh-agent check in 0.2.220; `planning-score.ts:663-677` (bead_self_contained) measures description length + acceptance presence only. No builder bead yet (`ompkit-gpddf` PLANROUND1 is CLOSED and was a fresh-conversation review round, not a unit-readability test).
- *Planted failing line:* "The builder must discover the reader and wire it up."

**5. Every "must" has an enforcer and a negative test** — FABLE 5 (840/850).
- *Criterion:* every normative sentence (must, never, always, only, required) names the mechanism that enforces it and a test that fails without it, or is labelled a convention with its reason; judgment words have an operational definition or a named judge.
- *Test:* extract normative sentences; each has a resolving enforcer reference or a convention tag; run the negative test; examiner samples five rules: "show me what refuses a violation."
- *Today:* not checked in 0.2.220. No builder bead yet (`ompkit-1ra0d.252` PLANGATE1 gates a plan on the planning score; it does not check enforcers).
- *Planted failing line:* "Every review must be independent." (no enforcer, no test).

**6. One whole-system plan before beads; nothing lost in either direction** — MUSE 2 (800/780).
- *Criterion:* the plan covers the whole system before conversion; every requirement, decision and invariant has a stable id and at least one work item citing it; every work item cites its plan ids; conversion is by tool; the two-way coverage matrix has zero orphans or an explicit "no item because".
- *Test:* extract ids and build the matrix; orphans = 0; five sampled plan sentences find their item, five items find their sentence; the fresh-agent test.
- *Today:* partly — `planning-score.ts:617,620` (converted_once, coverage_checks) count commit tags, not a join; `planning-convert.ts:1917` ACCEPTANCE_SCOPE_UNCOVERED covers WHAT scope. Builder: `ompkit-pmscw` PLANPROV1 for the blend/provenance half only; no builder bead for the two-way requirement↔bead matrix yet.
- *Planted failing line:* a plan requirement with no bead id (or a bead citing no plan id).

**7. No undispositioned unknowns; zero BLOCKS_PLAN** — MUSE 5 (740/740).
- *Criterion:* every unknown has exactly one disposition — blocks the plan (zero at admission), blocks a named unit, assumed with the observation that would overturn it, probe unit, human decision (question, recommendation, default, approver), out of scope — and each human decision carries those fields.
- *Test:* lint for TBD, "decide later", bare OPEN; required fields on every human decision; BLOCKS_PLAN = 0.
- *Today:* no lint in 0.2.220; `planning-convert.ts:1831` REVIEW_OBJECTIONS_OPEN only refuses an admission review with open objections. Builder: `ompkit-0ckbe.16` PLANREG1 (blocked) is the related typed-unknowns bead; no builder bead for the lint yet.
- *Planted failing line:* "TBD — someone will decide the API later."

**8. The delivery route is covered against what the route has actually done (station pre-mortem)** — FABLE 4 (810/820).
- *Criterion:* the plan lists every station its units pass (build, review, push/PR, CI, land, verify, release, install, live use, rollback); every failure class in the trailing record at a material rate has a row — evidence, and a mitigation that is an unblocked work item landing before the first feature unit, or a named residual (indicator, owner, revisit date); the expected close rate starts from the measured base rate.
- *Test:* join the ledger's end-state histogram to the plan's station table; uncovered classes above threshold = 0; each mitigation id exists, is an ancestor of the first feature unit and is not blocked; each residual has its four fields.
- *Today:* not checked in 0.2.220. No builder bead yet (no bead builds the station-table↔ledger-histogram join; `ompkit-1ra0d.160` PLANPROCESS1 is blocked and is not that join).
- *Planted failing line:* "CI/land: we will watch it closely and fix issues as they come."
- *Joshua J-2026-12-18-06, merged here:* every landing, CI, budget, timeout or publish failure is a planning failure, so the station table is a pre-mortem of every station the work passes through. The plan test stays the join above; the classification rule is a process rule (a failed station is treated as a planning defect), not a plan-in-hand test.

**9. The plan says how it could be wrong and how to back out** — FABLE 10 (700/810).
- *Criterion:* every hypothesis, target and success measure names its metric, a data source that exists today (a command returning a number now), the baseline, threshold, sample size at which the comparison can tell the difference, and the decision it triggers; every milestone has a kill criterion; every behaviour change has an off switch, the exact rollback command, the trigger and a check that exercises it.
- *Test:* run the source command today; compute power from the stated baseline and sample; parse the rollback command and run its check; examiner: "at this baseline and sample, can the falsifier fire?"
- *Today:* not checked in 0.2.220. No builder bead yet (`ompkit-tpbxb` PLANCLOSE1 is the plan-round stop rule and polish loop, not falsifier power or rollback).
- *Planted failing line:* "F1: 40 runs per arm at the 1.9% baseline to detect a 1.9% → 3.7% lift; adopt if p<0.05." (cannot fire at that lift; needs ≈1,203 per arm).

## JOSHUA — candidate rows (stamped when Joshua says yes)

**J1 merged.** Station pre-mortem (J-2026-12-18-06) is folded into stamped row 8 above (its classification rule is kept there as a process rule, not a plan test).

**J2. One product file per bead — J-2026-12-18-25.** A bead's default size is one product file plus its own test file and its own changelog.d fragment; a bead owning more files says why on the bead (the change must land atomically); prefer expand-contract. *Test:* count owned product files per converted bead: at most one, or a stated reason. *Today:* `planning-score.ts:680-681` bead_breadth defaults max_files 5, max_components 3 (not 1); `ompkit-msg1ym` PLANWIDTH1 (CLOSED on main at 076a282b) makes `planning convert --dry-run` emit `beads_over_one_product_file` with the product files listed, a stated reason being examiner-read (not in 0.2.220; rides the next cut); size ratchet `ompkit-g3ex2n` MODULESIZE1 (CLOSED on main). *Planted failing line:* a bead owning four product files with no reason.

**J3. End state in the present tense plus an end-state visual — J-2026-12-18-33.** Every plan describes its finished end state in the present tense, as if built, and carries an end-state visual of it; `omp-kit planning score` checks for both (an End state section in the present tense and its visual). *Test:* the plan has the section and the visual. *Today:* `ompkit-wiwghk` PLANENDSTATE1 (CLOSED on main at 1134943945) adds `plan_end_state` and `plan_end_state_visual` to the planning score (not in 0.2.220; rides the next cut). *Planted failing line:* under an `## End state` heading, "We will eventually ship a dashboard that …" with no visual — the heading makes both the future-tense and the missing-visual check fire.

**J4. Planted-defect menu sealed until findings are filed — DEF-7 (#182726).** The planted-defect menu is sealed until every reviewer has filed findings, and the seal is checkable (the planted copy's sha256 recorded before findings; the menu not readable before the findings file exists). *Test:* the recorded planted menu's sha256 and its timestamp predate the findings file (or a read-receipt); the seal itself is the criterion. *Today:* not checked in 0.2.220; no builder bead yet. *Planted failing line:* "PLANTED-r1.txt sits in the shared folder beside the reviewers' outputs."

**J5. Successor trigger and next action — J-2026-12-18-13; CHIEF-NOTES.** The plan names its successor trigger (what the substrate does when its beads run out) and the per-stage next action a seat is sent; an owner action that is only "post a task to a busy seat" has no delivery mechanism. *Test:* both resolve to an allowed verb, or the plan names the bead that builds the trigger — no successor-trigger verb exists in 0.2.220 (`omp-kit next` is read-only, `pipeline serve` is disabled), so the building bead comes first; every owner action names its delivery mechanism. *Today:* not checked in 0.2.220; no builder bead yet. *Planted failing line:* "When the beads are done, someone decides what is next."

**J6 (challenge: KEEP). Hash-freeze at DONE; rounds ran — CHIEF-NOTES (rewrite after DONE; RoseSquirrel #183682).** A plan or ideas artifact is hash-frozen at the DONE post and a later change starts a new round; a plan counts as planned only when its rounds ran, not when the gate exists. *Test:* compare sha256 to the frozen hash; round count from recorded review rounds. *Today:* partly — `planning-score.ts:614` plan_rounds counts review-round tags (≥5 default); no freeze check. Builder: `ompkit-pmscw` PLANPROV1 ROUNDS_NOT_FRESH. *Planted failing line:* "DONE posted 05:41Z; file rewritten 05:43Z."

**J7. Reproducible means byte-exact on two machines — J-2026-12-18-44/-45.** Every plan carries a two-machine byte-compare acceptance box: build the same exact inputs on Studio and a Contabo worker via `rch`, compare every generated artifact byte-for-byte, and refuse publish on the first differing byte. The box ships with a planted host-value negative: a host name, user, home path, clock, locale or agent-name value in the output must make the box refuse. Rendered screenshots come from the one pinned capture environment (container image digest, Chromium build, bundled fonts, software raster, fixed DPR/locale/timezone); the measured noise is the cross-machine difference, not a single-host repeat. Applies to omp-kit, SkillGrowth, CFS and every future project (encoded in how-we-work section 2). *Test:* the plan has the box and its planted negative; run the box's compare on a host-value mutant and see it refuse. *Today:* `omp-kit repro check` is being built as REPROXM1 `ompkit-hyrqf2` (P0, TealPuma; first defect `render.mjs:276` AGENT_NAME); `planning-score.ts` has no axis for it yet. *Planted failing line:* "- [ ] [a] [build] reproducible: the build runs twice on Studio and gives the same output. \`npm run build\` -> rc 0" (one host, no byte-compare, no host-value negative).

**J8. Every plan section is matched to the skills that already solve it, before the first review round — J-2026-12-18-46.** Every section is matched by tool (not hand lookup) to the skills that already solve it; each matched skill's must-have items become acceptance boxes or carry a written not-applicable reason. Tooling: `omp-kit planning skills` (PLANSKILLS1 `ompkit-ilz0d2`); interim (verified present in 0.2.221): `omp-kit skills find` per section. Selection is measured by SkillGrowth against the frozen labelled set `docs/evidence/planskills1-20261218/labels.jsonl` (sha256 `31c9d8f2e87342301ca965041f938c1bd9ac28f9a0324bd5c924657015d308b8`, manifest.sha256 pinned) by `scripts/sg/plan_skills_eval.py` on pinned retrieval (`retrieval-frozen.jsonl`); the floors are micro recall@10 >= 16 %, precision@10 >= 0.07, abstention >= 0.95 on its 21-row heldout split (SG commits `2f7fff81`..`af0dd9d2`; below floor -> evaluator exits 1). Match-row shape (one contract for PLANSKILLS1 and the examiner): `skills.json` = `{sections:[{section_id, heading_path, traits[], ranked:[{skill, score}], chosen:[{skill, items:[{item, covered_by, reason}]}]}]}` where `covered_by` is a plan acceptance-box id and `reason` is the written not-applicable reason; a must-have item needs exactly one of them. Skill text: jeff-planning-enhanced step 3b. *Test:* every section carries a match row; each must-have item of an applied skill has an acceptance box or a written not-applicable reason (an unmatched must-have fails admission); selection quality passes the measured floors on the labelled set. *Today:* `omp-kit skills find` ships (BM25 + embedding leg); SkillGrowth slice 1 is built and frozen (60 sections, evaluator, pinned retrieval, floor, commits `2f7fff81`..`af0dd9d2`); slice 2 (`omp-kit planning skills`) and a planning-score axis do not exist yet. *Planted failing line:* a section that applies `frontend-foundations` with no acceptance box for its must-have items and no not-applicable reason.

**J9. Plans design their tests before beads: a `## Tests` table and a gate ladder declared once — J-2026-12-18-50.** Every plan carries a `## Tests` table: one row per behaviour with what, why (the defect it catches), how (the technique by step 3c exact skill name: `tdd`, `testing-conformance-harnesses`, `testing-golden-artifacts`, `testing-metamorphic`, `testing-fuzzing`, `testing-real-service-e2e-no-mocks`, `testing-schema-pinned-fixtures`, or a declared mapping to one of them), its gate rung on the oracle-gates ladder with a time budget, and the planted mutant it must kill; rows are deterministic from the start (fix-flaky-tests); the gate ladder is declared once in the plan with fields `rung` (G1..Gn), `command`, `time budget`, `runner`, and installed into CI from it; bead acceptance boxes come from the table at convert; convert refuses `MISSING_TESTS_TABLE`, `TESTS_ROW_INCOMPLETE` (why/how/gate/mutant), and `LADDER_RUNG_UNDECLARED`. Skill text: jeff-planning-enhanced step 3c. Tooling: PLANTEST1 `ompkit-i1p0zd` (testing slice of PLANSKILLS1 `ompkit-ilz0d2`). *Test:* every behaviour in the plan has a Tests row with all fields; the ladder is declared once and every rung names an executor; convert refuses missing fields or an undeclared ladder; each row's mutant is killed by its command. CFS consumer challenge (#191630): each row names an existing running lane and exact command, and no row silently depends on GitHub Actions minutes. *Today:* no Tests-table axis in `planning-score.ts`, `planning convert` does not read a Tests table; PLANTEST1 is open (P0, TealPuma). *Planted failing line:* a `## Tests` row that says "unit tests in CI" for how and gate rung, with no mutant.

## CONTESTED (one 700+, one under)

- **SEAT 2 / MUSE 4 — station pre-mortem** (FABLE 680/650; MUSE 820; SEAT 830). FABLE: over-ranked; the pre-mortem study measures confidence, not outcomes; stamp a risk register + one sharp station question. MUSE/SEAT: the plan pre-mortems every station, each row hardened or a named residual.
- **SEAT 4 — architecture contracts, invariants, ADRs** (FABLE 690; MUSE 740). FABLE: stamp "every invariant has a named test", not "ADR has two options". MUSE: 740.
- **SEAT 8 — working-backwards outcome and trace** (FABLE 730; MUSE 170). FABLE: keep with the trace test as its teeth. MUSE: outcome prose is not causal; the trace lint belongs to traceability; guidance only.
- **SEAT 10 — tooling wiring plus anti-ceremony** (FABLE 790; MUSE 260). FABLE: stamp the wiring half. MUSE: 260.
- **MUSE 3 — independence enforced by the tool** (FABLE 380; SEAT 890). SEAT: 890, the criterion he would add most readily. FABLE: a correct code fix, not a plan criterion — every plan passes it identically once fixed; fix it this week, do not stamp.
- **MUSE 8 — outcome stated first with its number** (FABLE 600; SEAT 700). FABLE: narrower than SEAT 8; Jeff's own plans would fail it. SEAT: 700.
- **MUSE 9 — convergence the interested party cannot fake** (FABLE 350; SEAT 720). SEAT: 720. FABLE: review protocol, not a bar criterion; the plant was "caught" with a diff.
- **MUSE 10 — small beads, named verbs, stated rollback** (FABLE 650; SEAT 790). FABLE: three criteria in one; size and verbs are the better parts. SEAT: 790.
- **FABLE 6 — in, out and done not arguable** (MUSE 380; SEAT 760). MUSE: prose and taste. SEAT: 760; FABLE's rebuttal: the sorting test plus one new rule.
- **FABLE 8 — nothing lost between plan and work items** (MUSE 520; SEAT 700). MUSE: 520. SEAT: 700.

**Below the bar (neither ≥700, not killed):** SEAT 5 (470/680), SEAT 6 (580/190), MUSE 6 (390/640), MUSE 7 (570/620), FABLE 9 (430/660).
**KILLED (both under 400):** none.

---

## Evidence appendix

### A1. Score matrix (both non-author scores; 700+ in bold)

| source criterion | scored by FABLE | scored by MUSE | scored by SEAT | status |
|---|---:|---:|---:|---|
| SEAT 1/C07 executable acceptance, planted negative, frozen oracle | **930** | **940** | — | consensus |
| MUSE 1 falsifiable acceptance (control + parent-red planted) | **880** | — | **950** | consensus |
| FABLE 1 the oracle exists before the build, and it can fail | — | **920** | **930** | consensus |
| SEAT 3/C03 evidence-labelled reality, resolvable citations | **890** | **870** | — | consensus |
| FABLE 2 claims about the world look up and are true | — | **880** | **900** | consensus |
| SEAT 7/C12 dependency graph, slices, sizing | **820** | **750** | — | consensus |
| FABLE 7 graph contract on every edge, units sized to one cycle | — | **760** | **780** | consensus |
| SEAT 9/C21+C22 context packets, fresh-agent simulation | **770** | **790** | — | consensus |
| FABLE 3 fresh cheaper agent starts any unit from the unit alone | — | **830** | **850** | consensus |
| FABLE 5 every must has an enforcer + negative test | — | **840** | **850** | consensus |
| MUSE 2 whole-system plan, two-way coverage | **800** | — | **780** | consensus |
| MUSE 5 no undispositioned unknowns | **740** | — | **740** | consensus |
| FABLE 4 delivery route covered against its record | — | **810** | **820** | consensus |
| FABLE 10 how it could be wrong, how to back out | — | **700** | **810** | consensus |
| SEAT 2/C06 station pre-mortem, hardening or typed residual | 680 | **820** | — | contested |
| MUSE 4 station pre-mortem, hardened or named residual | 650 | — | **830** | contested |
| SEAT 4/C05 architecture contracts, invariants, ADRs | 690 | **740** | — | contested |
| SEAT 8/C01 working-backwards outcome + trace | **730** | 170 | — | contested |
| SEAT 10/C23+C30 tooling wiring + anti-ceremony | **790** | 260 | — | contested |
| MUSE 3 independence enforced by the tool | 380 | — | **890** | contested |
| MUSE 8 outcome first with its number | 600 | — | **700** | contested |
| MUSE 9 convergence cannot be faked | 350 | — | **720** | contested |
| MUSE 10 small beads, verbs, rollback | 650 | — | **790** | contested |
| FABLE 6 in/out/done not arguable | — | 380 | **760** | contested |
| FABLE 8 nothing lost plan↔items | — | 520 | **700** | contested |
| SEAT 5/C09 outcome metric, power rule | 470 | 680 | — | below |
| SEAT 6/C08 multi-lab review, stop rule | 580 | 190 | — | below |
| MUSE 6 cost/capacity line | 390 | — | 640 | below |
| MUSE 7 outside view on numbers | 570 | — | 620 | below |
| FABLE 9 no decision left to a builder | 430 | 660 | — | below |

Bold = 700+. Consensus = both non-author scores 700+; merged duplicates are the same criterion in two wizards' words (FABLE: SEAT 1 = MUSE 1, SEAT 2 = MUSE 4; the pairs SEAT 3/FABLE 2, SEAT 7/FABLE 7, SEAT 9/FABLE 3 are the same property, scored 700+ on every score).

Sources: `BAR_SCORES_FABLE_ON_OTHERS.md` (ranked table), `BAR_SCORES_MUSE_ON_OTHERS.md:14-39`, `BAR_SCORES_SEAT_ON_OTHERS.md:175-195`; all read at the hashes in `FREEZE-phase6.md`.

### A2. Rebuttal dispositions (phase 6.5, all three rebuttals in)

- **FABLE** defended **F9** (SEAT 660, MUSE 430): a six-run probe returned zero cold-start questions while the same runs listed 56 unresolved decisions, 75% that the property belongs; 50% that it is its own row. Defended **F6** (MUSE 380): "380 is wrong", a unit was found CLOSED while its stated outcome was not true; 85% it belongs, 65% the sorting test gates. Attacked **MUSE 9** (350): review protocol, not a bar criterion. Attacked **MUSE 3** (380): fix the hole, do not stamp (95%).
- **SEAT** defended **SEAT 6** (580/190) as a narrowed bound review-evidence contract (plan sha256, tool-validated non-author reviewer, recorded fresh context, sealed plant bound to a finding, P0/P1 dispositions, computable stop), 72%. Defended **SEAT 8** (730/170) as outcome contract + trace, 80%. Attacked **MUSE 7** (88%) and **MUSE 6** (86%) as universal criteria; kept narrow cores inside the falsifier and station rows.
- **MUSE** defended **MUSE 6** (390/640) narrowed to a stated line + ceiling + fallback, 78%; defended **MUSE 9** (350/720), 71%; attacked **SEAT 8** (84%) and **SEAT 6** (88%) as guidance or examination procedure, not bar rows.
- No consensus changed: each hill was defended only by its author; the low scorer's stated objection was not withdrawn or answered by the scorer. The narrowed cores are noted in the rows and in CONTESTED.

### A3. Round inputs and hashes

- Phase 6 freeze (`FREEZE-phase6.md`): BAR_IDEAS_*/BAR_SCORES_* sha256 recorded. Integrity note: `BAR_IDEAS_MUSE.md` was rewritten after its DONE post (57,476 → 44,015 bytes); all three scorers scored the frozen bytes.
- Rebuttals: `BAR_REBUTTAL_FABLE.md` (a99b04ae…), `BAR_REBUTTAL_SEAT.md` (8f8f… frozen at phase 6.5), `BAR_REBUTTAL_MUSE.md` (11:26Z, late, included per #188848; 17,501 bytes, sha256 e4829692751177500c5bfa76c62d771eaa49374f31bf28e43f8b3c6bd7948a0c, #188752 — hash re-checked against the file).
- Phases 6.75 and 6.9: **skipped** (no steelman or blind-spot round).
- CHIEF-NOTES inputs mapped: DEF-7 → J4; J-2026-12-18-13 → J5; unanswered tick tasks → J5; rewrite after DONE → J6; RoseSquirrel #183682 (rounds ran, not gate exists) → J6; J-2026-12-18-33 → J3; J-2026-12-18-06 → J1; J-2026-12-18-25 → J2; J-2026-12-18-44/-45 → J7; J-2026-12-18-46 → J8; J-2026-12-18-50 → J9.
- 0.2.220 citations read from tag `v0.2.220`: `src/planning-score.ts` (metrics at :597-734), `src/planning-convert.ts` (admission at :1815-1919, review identity at :2126-2133).

**Not stamped, deliberately:** plan length, review-round counts, a fixed section template, closed-bead counts, which model wrote it (all three wizards' "deliberately not criteria").

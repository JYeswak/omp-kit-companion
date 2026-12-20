# PLANLINK1 — Save the task; prove readiness at claim and build

**Revision 5; 2026-12-20.** Check-1 repair only; no product, tracker or policy change. Mission `planlink`; immutable v4 `5e81d31a9fd8b125b6cafb7343f87063cfa702e38d1da30294a30bce5415a7ec`; GapGrill refusal SHA-256 `3a276346d0186b6d9cd90873d6436de978040769a60d869afe77fa5453a2b7de`. Implementation pin `10b1729cb7cd3b2bd90062d43918206d4f37808f`; tagged mechanical oracle v0.2.224 source (`7e6eb443ae67f6a3df7fc69ba2821aa3a7fe606e`). J-2026-12-19-31, -32, -33, -34, -35, -36 and -38 unchanged. Earlier disposition tables remain historical.

## What it is

PL-01: Save the bead and record an answer to “Is there a plan for this?” without imposing readiness at intake. PL-02: Check the same readiness policy at claim and build. PL-03: Use a versioned, current, independently reviewed slice; unrelated edits do not invalidate it. PL-04: Grade against one Emanuel-grounded stamped rubric. PL-05: Learn from failures in the owning plan, not only repair beads. PL-06: Report per-pod coverage, misses and uptake. PL-07: Map failure and recovery at every station. PL-08: Prove, install and roll back at established authority boundaries. PL-09: Ship the two easy buttons first, advisory.

## Who uses it

A person, agent or kit writer files work. The builder sees the exact missing evidence before custody. The plan owner gets one repair action per verified incident and reuses unaffected evidence. A public operator reads the native audit without the private chief tick; a pod lead sees the same result in the tick. In the first minute a manual filer gets a durable native ID, the five choices, and the exact Start and Link commands once installed.

## End state

The tracker saves valid records with or without a ready plan. The CLI prints readiness findings as advice, asks the plan question, and offers a draft or an existing slice. An agent claiming to build and an agent crossing build admission see the same evidence decision. An approved executable carrier can still land the already-bound candidate under existing land rules. An independent review applies to the slice it reviewed, not neighboring prose. A failure requiring new work adds a measured miss and amends the affected part of the plan. Unrelated qualified work continues.

```mermaid
flowchart LR
  File[Valid bead] --> Save[Native save + answer + advisory findings]
  Save --> Button[Start or Link]
  Button --> Evidence[Reviewed slice + current applicable grade]
  Evidence --> Claim{Claim readiness}
  Claim -->|ready| Effect{Build readiness and actual paths}
  Claim -->|not ready| Button
  Effect -->|ready| Existing[Existing build / review / delivery]
  Effect -->|not ready| Button
  Existing --> Miss[Verified failure needs work]
  Miss --> Save
  Miss --> Repair[Amend affected row and plant]
  Repair --> Evidence
  Save --> Tick[Audit + owning pod tick]
```

## Constraints

J-2026-12-19-36: readiness never vetoes capture; defer it to claim and build. Keep storage safety, custody, contender locking, non-author verification, pause, release and operator permissions. One native insert for a covered create; no model, network, git-object scan, plan parse or grade on the create hot path. Full prompt stays below 600 UTF-8 bytes, including the longest real ID and three offers. Keep existing v1 formats byte-compatible; Lean and fuzz tooling are build/CI only. Non-goals: new tracker, background watcher, plan database, production br fork, same-user security promise, auto-approval, new release tier, or changes to unrelated conveyor policy. Plan-only authoring must not need the plan it writes. Conventions: phase names identify work, not permission; unqualified metrics are diagnostic.

## 1. Ordered policy: save, advise, then qualify (PL-01, PL-02)

**Joshua decided (J-2026-12-19-36, verbatim):** “Bead readiness checks refuse at claim, not at creation. br create records the bead and reports its lint findings and the plan question as advice; the readiness checks (prior art, planted negative, verify-replayable acceptance, plan link) refuse when an agent claims the bead to build it and again at build admission. Creation is refused only for a record the tracker cannot store safely (malformed record, secret). Extends J-2026-12-19-31.” Storage/permission/I/O failures are native failures, never relabelled as readiness refusals or success. No reply is required to save. No fallback may restore a readiness veto at create.

W0a = safe storage and duplicate/P0 policy; W0b = incumbent claim-readiness parity; W0c = pre-mutation native/conveyor coverage. **First W0 product sequence:** `readiness-core` → `claim-update` → `claim-preflight` → `claim-before-mutation`; `claim-shim` and `claim-hook` follow. `proof-model` supplies frozen W0 laws and the focused G3 check before W0 product landing. An exact independently approved incumbent bootstrap (committed plan, authorized scope, reviewer, admission receipt, refusal twin) is required; none is asserted in v4. Plan-only authority is not permission to change executable policy. The separate `native-store-probe` precedes original capture/Link wiring. Compatibility receivers and diagnostic must be green before switching the old create readiness vetoes in the pilot release. W0 emits typed findings only; `create-advice` renders exactly once after confirmed native ID.

Historical L window `[2026-12-17T04:17Z, 2026-12-20T06:47Z)`: 200 normalized refuse events (169 + 31, 93 direct create + 107 Bash); not 200 distinct issue IDs. Median 1.74763 s; nearest-rank p95 rank 190/200 = 9.34384 s. Ascertain opportunity denominator from native IDs, not gate event count (Astra review §8; pinned review SHA above).

| Existing boundary | Disposition and discriminator |
|---|---|
| Malformed native payload or synthetic unsafe bytes | Keep at storage. Inspect exactly the final bytes once including stdin, files, quick and bulk routes; no issue and no echo on denial. `extensions/kit-agent-mail-guard.ts:549–552` closure-local reader is extracted and tested, not already reusable. |
| `p-prior-art` | Already checked on claim and explicit activation at `scripts/br-update-lint.py:861–862,888–889`; demote only the create veto, preserve and share claim/build. |
| `r-verify-replayable` and outcome syntax | Already checked on bare claim/review and activating update at `scripts/br-update-lint.py:890–901`; preserve claim/build and close uncovered adapter/read-unavailable cases. |
| `b-what-why-acc`, `d-negative-specimen`, `h-placeholders` | Actual delta: findings from `scripts/bead_lint.py:1240–1254` join pre-mutation claim/build; create and ordinary open repair can save. Isolate missing lexical plant, wrong box role and vacuous mutant as different cases. |
| Other full-prospective findings (`scripts/br_create_guard_core.py:310–338`) | Separate code inventory during W0b: apply readiness-class findings to effective row at claim/build; retain only native storage safety as create veto, and preserve independent temporal/review, graph and `p-pitfalls` checks at their owning transitions. Never convert an unevaluable required check into a grant. |
| Duplicate / `--not-duplicate` / P0 cap / `--displaces` (`scripts/br-create-guard.py:240–265`) | Separate W0a policy. Save distinct valid intake, show similar IDs, keep requested priority as data and deny unauthorized activation or secondary mutation, not the save. Explicit comment separate, with no displaced neighbor on bad secondary input; after insert preserve ID on secondary failure. |
| PLAN_LINK_MISSING, SLICE_UNRESOLVED, PLAN_LINK_STALE, PLAN_GRADE_NOT_PASS, PLAN_EVIDENCE_UNAVAILABLE | W0 through W7 new PLANLINK findings advisory only. Require verified independent scoped grade and positive control per repo, full parity, observation and rollback before refusing these at claim/build. Incumbent gates remain in force separately. |

| Code | Choice and input |
|---|---|
| `linked` | Use a plan slice. Proposed `--plan-answer linked`; capture the nominated ref, not authority. |
| `small` | Small local change: one declared product path plus its own test/fragment, no shared API, schema, security, hook, infra or release change. A current micro-slice qualifies; the answer never does. |
| `failure` | Failure-born. Capture a bounded bead/commit/run origin when known (proposed `--origin`), or `unattributed`; reuse native `discovered-from` for bead origin; a provenance edge is not an execution dependency. |
| `non-build` | Question, research, triage, plan/bar authorship or already authorized operational output: declare the expected output or verb. Plan authoring stays in explicit plan paths. A land/execute carrier for an already-approved candidate is `linked`/derived from its receipt and exact candidate scope; no duplicate slice and never a new product diff. |
| `new-plan` | No qualifying slice known. `no-plan`, `existing-plan-no-slice`, `unanswered`, `invalid-answer` are distinct. Save; begin in the existing plan if present. |

Derive confirmed `failure` first, then matching `linked`, then `small`; explicitly supplied claims are evidence, not qualification. Default is `new-plan` with its real source/reason. Later explicit selection resolves intent, never changes `answer_at_create` or improves the at-create numerator. Capture small and non-build declarations in the initial native issue write only after a PASS for original capture; while held, retain unknown provenance, allow intake, and never equate a later selection with a verified original. Effective scope is computed independently of the answer. Safe installed capture owns the protocol; direct uninstrumented upstream users cannot be pretended intercepted.

**Writers and storage.** Reuse installed native argv/metadata and result paths, split immutable answer from mutable resolution. Carry explicit bounded nomination separately from foreign `external_ref`. Derivation is provenance, not authority; capture a later answer separately. Do not block on stdin, consume unbounded data or infer answers from edited text. Managed create, q, bulk, alias/no-db, converter, intake, verify children, lessons, loop, placement, repair and TSV each get a real ID oracle or an explicit coverage gap. Placement emits argv, not a write (`scripts/beads_place.py:145–158`). Preserve exact stderr/stdout and native quiet/JSON/ID-only conventions; quiet suppression is not a displayed impression. Source families and readback contracts are in §9.

**Observed native probe (br 0.7.6; owned scratch, 2026-12-20).** Native init/create/show/update/sync/import completed rc 0 in separate source and restore trackers. Create `plprobe-htm` carried final `PLANLINK/1 answer=new-plan` and `external_ref=fixture:foreign`; ordinary rewrite without a secondary receipt removed the trailer. Stale combined notes/ref update rc 6 touched neither field. Current CAS rc 0 and native export/import preserved the same ID, `fixture:foreign` and current `scoped-link-1` note, **not** the original answer. This falsifies trailer durability and says nothing about an independent authenticated original or gate/audit rows in restores. Selected branch: **HOLD** on immutable capture and Link Apply until independently proven; valid intake and advisory Start/Link preview stay available. Probe the native original, then separately current CAS, timeline/restore ordering and gate/audit retention, interruption between first write and secondary receipt, and a two-choice concurrent winner. CAS is row conflict detection, not immutability, nor atomic with a separate audit command. Never describe edited current notes or forged/fenced trailer as original authority. No secondary issue insert; on ambiguous reply use the original durable ID or explicit `UNKNOWN`.

## 2. One scoped build decision (PL-02, PL-03)

**Baseline.** Companion anchor `673e04eb44fc1c5324786b8214b5718edecf3f57`, installed kit 0.2.224/br 0.7.6 (round-1 read). `.omp/plan.toml` resolves `ROADMAP.md` (0 parsed slices); private kit `COMPREHENSIVE_PLAN_FOR_OMP_KIT.md` (0); CFS `docs/stamp/plan.md` (77). No `.omp/plan-reviews.jsonl` in the three; only private verdict recorded, `FAIL`. `planSliceDigests` is at `src/planning-convert.ts:386–398`. Of 79 companion snapshots with configured planGate in `[2026-12-13,2026-12-20)`, 0 had an empty reason list: `SLICE_UNRESOLVED` 68, `VERDICT_MISSING` 68 (overlap), `SCORER_UNAVAILABLE` 11; 63 shadow, 16 enforced. `src/plan-gate.ts:114,122,298` and `src/plan-verdict.ts:151` explain the two broad stale paths. These baseline facts are neither adoption rate for actual builds nor measured compliance after rollout.

**Bootstrap and pilot scope.** The first implementation uses the incumbent reviewed build path, or holds if no valid packet/scope exists. Prepare one real low-risk executable control per owner repo; qualify it only with the independent issuer and reader. Companion uses ROADMAP, private uses its comprehensive plan, and CFS uses its stamped plan. Each owner proves its own parser, approved committed plan, scope, qualified twin and stale twin through the actual owning runtime. Companion rehearses only its own receipt consumers; §9 records the owner lanes and exact digest handoff. Shared tracker is not shared signing authority, GOAL approval or effect identity.

**Identity vs freshness.** Keep `.omp/plan.toml` and `[missions.<m>] plan`. Use normalized known remote identity and exact effect repository, not tracker path or `source_repo` alone; for explicit exact-local approvals bind the repository's established authority and immutable candidate. Stable route tuple = repo + configured mission + canonical relative ordinary blob path + slice slug. Historical provenance records full Git object ID and file SHA-256 at reviewed revision plus slice digest. At the effect resolve the current approved plan blob; the historical whole-file digest and commit prove what was read, **not what may remain eligible**. Never compare a current whole-file or whole-tracker digest to the historical pin as a freshness condition. The 2026-12-20 cross-repo `stat -f %i` read returned the same native export inode, 5072280664, for both roots; control normalizes known repo identity and rejects missing/ambiguous ownership rather than guessing from tracker root. Validate both local plan config readers (private `scripts/plan_config.py` and companion `src/planning-score.ts:830–851,894–924,1206–1243`); same repo/mission duplicate path coalesces; ambiguous mapping is `PLAN_CONFIG_INVALID`.

**Locality invariant.** Once identity, policy and independent upstream authority are established, slice eligibility depends exclusively on: (1) the canonical digest of the exact current parsed slice, (2) its non-author review bound to that digest and scope, (3) still-applicable grade rows whose cited section digests and authority/versions are unchanged, (4) the rooted admission projection for that slice within its mission (own ID, scope, acceptance, explicitly consumed artifact/dependency edges and reachable applicable obligations). No unrelated bead, sibling slice, status/label/comment churn, or mutable whole export hash is in that projection. Read and use native admission to prove origination, but never re-run the v1 whole-graph/whole-file freshness test as conjunctive authority. A changed own slice, own review, referenced required artifact/scope, or applicable grade evidence stales affected slices; changes to unrelated rows do not. Grade freshness is revalidated at most seven days after applicability attestation and immediately upon material input/authority changes; unchanged authorized evidence can be reused, never age-free. W3 plants 50 sibling amendments and 500 unrelated native writes with zero relinks and continuous eligibility; also a relevant own edit, forged/revoked examiner, dependency change and applicable grade-row change, each rejected. The separate proposed W3 `.omp/plan-grades/<mission>.v2.json` binds row evidence without changing installed v1 schema; `planning score --mission` is proposed, not a current flag.

**Route matrix (rechecked at companion source pin, not an assertion of present enforcement).** For each supported path fixture settings must prove process → native ID/decision → persisted status/assignee/version → reservation/spawn/no effect. Uncovered supported routes hold promotion, not intake. Board lease and file reservation are not bead authority. A same-user raw program cannot be intercepted by proclamation; protected build never trusts raw status. Bind the approved actor/epoch, actual tracker/repo/ID, effective (post-edit) row, destination holder, approved revision/scope, and independently revalidated plan/policy. Native conflict rc 6 confers no grant. No mutation before decision; already-held cleanup does not authorize new effects.

| Route | Actual seam / present reach | Planned owner and exact discriminator |
|---|---|---|
| Create: installed shim | `scripts/br-shim.sh:359–372`; `scripts/br-create-guard.py:196–275` guarded path | `store-hook`, `duplicate-policy`: one durable ID for safe incomplete input; physical failure is different; side-effect failure cannot discard ID. |
| Create: quick, bulk, aliases, raw `--db`, `--status in_progress` | `scripts/br_create_guard_core.py:103–108,188–245`; native `br create --help`, `br q --help` (2026-12-20, rc 0) | `writer-transport`, `writer-reconcile`: each new ID accounted once, JSON/ID-only intact, dry-run zero. Request activation separately after safe create; unsupported/import/closed forms explicitly classified, not blanket rewritten. |
| OMP hook | `extensions/kit-flywheel-guard.ts:2265–2325` Bash guard; live call/result separate | `claim-hook`, `store-hook`, `create-advice`: actual invocation covers bounded bytes, unevaluable readiness advice, storage refusal and exactly one output. |
| Manual claim / in_progress | `scripts/br-shim.sh:377–413` preflights; REPLAYABLE1 rc other than 0/4 warns through for bare claim at `:432–440`; `scripts/br-update-lint.py:857–905` separately handles readiness; `src/preflight.ts:408–443` has no readiness codes | `claim-shim`, `claim-update`, `claim-preflight`: effective-content plus status, short and long flags, CAS, unavailable reader, no split writes. |
| Native pipeline transfer / claim / resume | `src/bead-pipeline.ts:1701,1707,1711` old transfer / preflight / claim; fresh gate at `1244–1245` | **`claim-before-mutation`** consumes readiness from `claim-preflight`: seat-held unready issue leaves unchanged holder/state/version, no reserve/spawn; same real row fixed reaches build. `effect-pipeline`: fresh/resume/reuse recheck, no late mutation, same actor and version. |
| Board, next, project goals | `src/board-events.ts:235–251,291–300` wake source; `src/grader-next.ts:94–121` recommendation; `src/project-add.ts:1695–1713` actual send recheck | `board-claim`, `effect-goal`: claimed Board task alone gives zero bead custody; wrong epoch or tracker stops before native effect; print is not execution; preserve original send-time receipt. |
| Protected commit, push, land | `scripts/commit-preflight.sh:5–17` feedback only, actual hooks are `scripts/commit-msg-bead.sh`, `scripts/check-pushed-beads.sh` and land | `effect-commit`, `effect-push`, `effect-land`: prove separately actual paths including unstated, renamed/deleted, mixed and parent-config deletion; hold survives rollback. |
| Absolute native / foreign raw | Owned scratch `br` 0.7.6 (2026-12-20): absolute native `br update --claim` rc 0 on a safe issue lacking acceptance; native `br show` rc 0 returned `in_progress` with assignee `planlink-raw-probe`. No installed pipeline proof claimed. | `claim-before-mutation` and `effect-pipeline`: raw-claim deliberately, then independently exercise installed build admission. Named readiness refusal before reserve/spawn, unchanged row since raw claim. A raw write is neither intercepted authority nor coverage. |

Historical provenance binds exact prior immutable commit/blob and admission receipt. Current freshness follows canonical scope and applicable rows only. Independent issuer `grade-issuer` uses incumbent hosted protected approval or exact immutable locally approved candidate. Check identity of the base reviewer, non-author relationship, schema/BAR version, original oracle and reviewed bytes, applicability reason (including legitimate N/A), target scope and validity bounds. A digest or caller-written PASS is not authorization. V2 row evidence is separate from installed v1 schema. Shadow comparisons are per-case and include equally scored hard-plant swaps; activate only the predicates proven replacing old freshness, not independent gates. Preserve existing goal receipt send-time check. Wrong repo, revoked/partial/stale or unapproved evidence cannot mint authority.

Default every tracked path to build, including source, tests that change policy, codegen, gates, hooks, infrastructure and material shipped prompts/skills. Stable trusted `plan_paths` (declared plan docs, explicit plan-review/grade files) and narrow `nonbuild_paths` (own changelog fragment when alone; existing read-only/authorized operation receipts) are exceptions by component-aware matches; no blanket `docs/**` or `var/**` carve-out. Do not trust an exemption modified in the staged diff under test; use approved parent config. Unknown or mixed scope is build. Exact plan-only and approved candidate carriers are classified by actual path/receipt, not labels; adding a product path requalifies. Actual diff not a subset of nominated slice or declared small path is `PLAN_SCOPE_CONFLICT`, even if an earlier claim passed. `PLAN_LINK_MISSING`, `SLICE_UNRESOLVED`, `PLAN_LINK_STALE`, `PLAN_GRADE_NOT_PASS`, `PLAN_EVIDENCE_UNAVAILABLE` carry one repair argv and stable station; an answer or label cannot waive them. Policy advisory reports only the new PLANLINK predicate until activation. The incumbent independent gates stay in the path until a parity-proven atomic replacement, never a general pause override.

## 3. One grade, from upstream and BAR v1 (PL-04)

Checked upstream default-branch HEADs with `git ls-remote … HEAD` and raw contents on 2026-12-20; pins below are publicly reachable, not local save commits. These citations show planning practices, not claims that the listed products shipped their plans.

- **B** [Emanuel beads_rust port plan](https://github.com/Dicklesworthstone/beads_rust/blob/02ba6475613b20ec86c72e43c3dc249b3a7aca20/docs/porting/PLAN_TO_PORT_BEADS_WITH_SQLITE_AND_ISSUES_JSONL_TO_RUST.md) (historical port proposal, not current implementation; `git ls-remote` HEAD rc 0 and raw text rc 0; rechecked lines 15–40, 116–130, 235–244 and 367–402).
- **S** [Emanuel FrankenSQLite V1 comprehensive spec](https://github.com/Dicklesworthstone/frankensqlite/blob/4f36cb511db67ec332467a45e1bd31fe78d91548/docs/planning/COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md) (FrankenSQLite V1 successor spec at the verified `frankensqlite` HEAD, not a local save; `git ls-remote` HEAD rc 0 and raw fetch rc 0, 18,231 lines).
- **A**, **R**, **M** [Asupersync dependency replacement](https://github.com/Dicklesworthstone/asupersync/blob/fcffa9327d344297abecaf27b05e7d7ad36502e1/COMPREHENSIVE_DEPENDENCY_REPLACEMENT_PLAN.md), [master plan](https://github.com/Dicklesworthstone/asupersync/blob/fcffa9327d344297abecaf27b05e7d7ad36502e1/COMPREHENSIVE_MASTER_PLAN_FOR_RABS_ASUPERSYNC_NATIVE.md), [plan v4](https://github.com/Dicklesworthstone/asupersync/blob/fcffa9327d344297abecaf27b05e7d7ad36502e1/asupersync_plan_v4.md).
- **BAR authority:** The pinned companion file `docs/planning/BAR@v1-64eabaf7.md:1–3` is literally headed **DRAFT for the stamp**, with J rows labelled candidates at line 74. That header is not authorization. Separate approval **J-2026-12-18-53** explicitly stamps the exact SHA-256 `64eabaf7772807a10821f82169cd45aaaaa5adfa3525c7bec50f01008cf737bd`, including consensus 1–9 and J1–J9 with the challenger fixes. Issuance requires the existing trusted approval readback for that exact digest and full scope; absent or mismatched receipt → advisory only / `UNKNOWN`, never PASS from the header, filename, or a substitute subset.

| Example | Evidence / falsifier | Sole score location |
|---|---|---|
| R01 Actor journey/non-goals | B Executive Summary 15–40 and Scope/non-goals 367–402; a supposedly daemon-free route adds a daemon. | BAR J3 and 6, end state and scope, respectively |
| R02 Enforcer and plant | B Safety Invariants 116–130 and Guardrail → Test 235–244; a refusal after the forbidden effect. | BAR 5 |
| R03 Contract edges and narrow units | A Execution plan 202–222; S §16 Implementation Phases 15909–15923; ready consumer has no producer artifact. | BAR 3/J2, artifact topology vs width |
| R04 Independent frozen oracle | S §17.7 Conformance 16729–16763; B Conformance 1659–1702; a candidate computes its own expected answers. | BAR 1 for oracle and 2 for source provenance |
| R05 Counted failure and recovery | B Threat Model 76–106; S §21 Risk Register at 17788; A 321–337; a write-before-receipt crash has no recovery. | BAR 8 |
| R06 Reversible compatibility | A 215–222, 287–291; B Migration 1705 onward; old persisted reads break. | BAR 9 for rollback; extra compatible-reader proof is proposed only |
| R07 Like-for-like marginal alternative | A 101–131 and 354–368; candidate takes credit for incumbent work. | BAR 9 baseline/constraint; candidate-only incremental evidence is unscored pending version compare |
| R08 Layered hazard-driven commands | B Test Requirements 149–154; S §17 Testing Strategy at 16351 / §22 Verification Gates at 18002; a passing command exercised no applicable case. | BAR 1 and J9, run proof vs designed ladder |
| R09 Quantified distance and tail | R product targets 350–368; A perf 188–199; S §17.8 Performance Regression 16833–16855; green median hides refusals. | BAR 9; additional frontier dimension unscored until stamped |
| R10 Owned unknowns and defaults | A 87–99/321–337; B Questions 1741 onward; UNKNOWN becomes authority. | BAR 7 |
| R11 Material revisions and source changes | R adversarial corrections 31–46 and revision precedence 122,124–138; a new date without a new source read. | BAR 2/J6, source truth vs actual review/freeze |
| R12 Proof/runtime agreement | M mathematical spine 78–119; modeled PASS cannot produce real PASS. | BAR 1 for differential; mandatory Lean per Joshua -33, not a claim Emanuel uses Lean here |

No double scoring: the R IDs are worked examples/trace links only, not another denominator or score. Grade is binary over every applicable approved row; missing evidence is `UNKNOWN`, no compensating points. J1 is merged into row 8, not scored twice. Joshua -33 is separate from BAR: no wave lands product behavior before the relevant frozen Lean statements and successful G3 proof at its exact candidate. This includes W0, whose focused model and paranoid/audit checks precede the cutover; an isolated probe can run earlier. W7 adds installed CI enforcement, not the first Lean check. Proposed refinements (compatibility cutover fidelity, incremental alternative, frontier overhead as an independently discriminating property) can change the rubric only through `omp-kit planning process compare --current v1 --candidate v2 --battery DIR --json`, a fixed replay battery and no lost hard plant/new unjustified refusal. Until then use the stamped bar, not a private second version. Use invited non-author examiner, review of exact bytes, sealed plants and independent runtime readback; local seat strings do not authenticate authority. A micro-slice gets the same applicable hard rules, with written N/A for genuinely absent behavior only.

### Grade coverage and evidence

The projector enumerates the following closed row set once per scope, then computes applicability from the approved scope, not the claimant. An evidence row binds the version, section/requirement IDs, exact original evidence digest, authority/reviewer, effect scope and validity; present without authoritative evidence is `UNKNOWN`. For partially applicable rows record each applicable obligation and an explicit reason for excluded subclauses. No N/A for a failed, unreachable, unavailable or missing check. PLANLINK exercises all consensus rows; a narrower control can mark an absent subclause N/A only when the independent examiner records the excluded non-behavior and the scope witness. A J row cannot authorize anything without the exact stamp; standing owner requirements keep their own authority independently of the grade.

| Row | Required source / scope rule |
|---|---|
| 1 | Exact parent/control/mutant replay and frozen original oracle; executable acceptance is not optional. |
| 2 | Pinned source transcripts and revision/digest readback; no N/A for stated facts. |
| 3 | Native DAG, input/output contract join and owned-path budget; a root has no incoming edge to prove. |
| 4 | Fresh reader restatement of sampled exact item and its first actions; no builder self-review. |
| 5 | Enforcer + named causal negative per obligation; convention has explicit non-enforcement reason. |
| 6 | Two-way requirement/verb/item matrix plus native coverage; explicit no-item reason for true non-goals. |
| 7 | Typed disposition, owner and falsifier/default/reopen rule; empty blockers are checked, not inferred. |
| 8 / J1 merged | Station map and measured failure/residual join; pure preview does not claim a station it cannot reach. |
| 9 | Falsifier and measured baseline/source/denominator, scoped off switch and rollback proof; no live-switch clause for demonstrably read-only scope. |
| J2 | Owned product-file list and atomic exception rationale checked against native converted scope. |
| J3 | Present-tense end state and visual from the reviewed plan. |
| J4 | Seal digest/time or non-access receipt before independent review, plus named counterexample. |
| J5 | Exact successor/next action from native verb readback or an owning dependency, never a fake run. |
| J6 | Exact plan freeze + genuine reviewer artifacts, not synthetic round tags. |
| J7 | Exact two-host byte compare and host-value mutant when the scope ships an artifact; no artifact produced must be evidenced. |
| J8 | Section-to-skill match and obligation-to-box (or reviewed reason) from tool evidence with truthful timestamps; no backdating. |
| J9 | Behavior-to-technique, gate and killed plant in the single test matrix; zero-testing claim not inferred from absence. |

### Frontier methods, dated research and limits

**Research recheck (2026-12-20, revision 4):** All four hashes still match the verified round-2 synthesis; no newly claimed method or tool adoption. TernRestore’s four original `2026-12-20-TernRestore-sota-*` artifacts carry `as_of=2026-12-19`, retained in the approved local research store and pinned below. Muse research, independent DeepSeek verification on all four; TA’s same-lab fallback is superseded. Retain immutable inputs with the plan or approved private artifact reference, recheck each round and after seven days. No backdated skills evidence; run native `planning skills` before the next independent freeze and bind exact adjacent bytes without copying private material into a public export. J-2026-12-19-35: heavy toolchains/corpora on registered ZestWork classes, build-heavy proof/fuzz/mutation on Contabo through rch; new dev dependencies need measured adoption; no runtime additions.

| Brief alias / file suffix | Artifact SHA-256 and cross-lab decision |
|---|---|
| LV `lean-software-verification.json` | `56c786854232a4e4363fb07b5f25c4e0208d26013bc5f67c29b676ae6896d69f` — independent, 0–1 verified, 2–3 corrected, 4 unchecked |
| LA `lean-agent-proving.json` | `203d755ad847a48d4fa38aa12ae27d2ce1ac225b307d0c61e617dcf05a1ef876` — independent, 0/1/2/4 verified, 3 corrected |
| FP `fuzzing-property-testing.json` | `f880f93698c8cf164a6d5a17c57e25cd416c0c435adbe2e0ce18b6041a1580c0` — independent, 0/2/3/4 verified, 1 corrected |
| TA `test-adequacy.json` | `6dd37a87263fbae5057e0a47d3b2df9e3e425919a77e475f20fffa979fcaac97` — independent verifier `openscale/deepseek/deepseek-v4.1-flash`, published finding 1 verified, 2–5 retained with corrections below |

| Brief finding index | Disposition and effect on PLANLINK |
|---|---|
| LV 0 | Apply Cedar-style type-directed generation and saved shrunk corpus for scoped grade/CAS/claim. W7 compares executable independent Lean outputs to production plus real effect readback, not candidate-expected output; do not import the paper's millions as a per-PR target. |
| LV 1 | Apply pinned Lean stable v4.37.1 and `lean-action` v1.8.0 (`lake-check`, `axiom-audit`), Linux runner with user namespaces; G3 verifies sandboxed `lake check --paranoid` as well as `lake build`. Refuse absent/silently skipped kernel checking. |
| LV 2 | Apply corrected kernel environment transitive audit; explicit allowlist empty for our constructive core, not the upstream default axioms. Native execution fuzzing is not kernel proof; no `native_decide`-trust shortcut. |
| LV 3 | Apply pin discipline (`lean-toolchain`, Lake target and dependency manifest); reject sweeping claims about Cedar's release process or dependency requirements not supported by the cited README. Keep core-only until a measured task needs more. |
| LV 4 | Reject as a source for a Cedar release condition: not independently checked at this index. PLANLINK's own no-drift G3 remains justified by live product/model disagreement. |
| LA 0 | Apply frozen statement digest and proof-body-only specialist work in an isolated branch; independent build, semantic witness, and transitive axiom audit accept, not the prover agent. No mandatory external paid prover. |
| LA 1 | Apply adversarial statement review: independently plant weakened/vacuous statement and measure test rejection before accepting kernel green. |
| LA 2 | Apply split statement approval vs proof authorship; model cannot edit the theorem header to make it pass. G3 includes a fresh reviewed statement digest. |
| LA 3 | Apply corrected role division: experts choose the property; proof agents implement; scoped differential ties model to code. Reject generalizing Signal/AlphaProof compiled-device guarantees to this CLI. |
| LA 4 | Apply sketch then small checkable lemmas and independently checked proof repair; no automatic Mathlib/agent/MCP dependency. |
| FP 0 | Apply Jazzer.js on a pinned Node-only scheduled parser driver exported from the same pure reducer; prove Bun/Node parse parity before adoption, never replace Bun journey. Reject Jazzer embedded in installed runtime. |
| FP 1 | Apply measured pinned fast-check 5.0.0 ESM smoke with `seed`, `path`, `numRuns` from Parameters docs (not from the release blog); compare with existing corpus driver and only add dependency when deterministic replay and shrinking beat it without CIs regressing. |
| FP 2 | Apply spec-guided distinct positive/negative generators: one mutates trusted inputs, one mutates normalized state; independent Lean oracle, meaningful contract metamorphisms and sealed negative. |
| FP 3 | Apply two tiers, short merge smoke plus scheduled remote coverage-guided parser run and corpus minimization; reject importing a 10-minute default to the fast merge gate. |
| FP 4 | Apply reviewer checks on proposed model-generated oracles: meaningful divergence and kill of independent hazard, never use paper mutation percentages as an acceptance or correctness proxy. |
| TA 0 / TESTGENEVAL | Apply the warning against test-count or coverage-as-adequacy: verified Python benchmark 35.2% coverage and 18.8% mutation score are not PLANLINK floors. Every reachable seam gets a sealed causal plant and a ready control. |
| TA 1 / ACH | Apply independent human mutant screening and rerun. 140/191 accepted tests = 73%, not mutation score; corrected Table 8 1.6–10.6% with a killing test, class churn 55–76% by platform. No numeric transfer. |
| TA 2 / LEAM | Apply buildability/reachability, equivalent and duplicate triage before counting a mutant. Current v5 compares 76.47% vs 44.15% (32.99 pp reported), with 32.73/9.38/3.64 pp validity penalties, not the older v4 numbers. Reject Java ratios as Bun evidence. |
| TA 3 / MutGen | Apply adding a sealed replay for a surviving relevant mutant only after independent review; Table I full Gen vanilla 77.9%/69.9%, MutGen 89.5%/89.1%; summarization also contributes. Reject causal attribution of all lift to mutation feedback. |
| TA 4 / Meta Engineering | Evaluate focused, independently classified source-level mutation of changed pure seams in PR; scheduled wider replay only with measured cost and deterministic witnesses. This split is PLANLINK design, not a Meta finding. Reject a global score, untriaged generated mutants and unconditional StrykerJS adoption. |

### Competing designs and leverage

| Choice | Reason / measured constraint |
|---|---|

| Candidate choice: inspect only bounded cached hints at create | Cold import and parse of 77-slice CFS plan: 137–445 ms in five runs. Use bounded per approved blob cache for advisory hints only; cold path says run Link, never starts Bun/git to resolve an offer on intake. Fresh resolver on explicit command and apply. |
| Eligibility: one relevant immutable projection + current effect inputs | Zero green of 79 at v1; remove whole-tracker/whole-file coupling, test locality and relevant negative before switching. Offline proof cannot establish OS identity, Git reachability, nondurable receipts or actual native writes; those have real boundary witnesses. |
| Adequacy: a passing assertion is weaker than one that kills its intended defect | Seal independent hand plants first; compare assertion-strengthening and focused mutation only on pure seams, classify equivalent/unreachable vs live survivors, do not optimize a global mutation score. Bare branch coverage is diagnostic only. |
| Recovery: one true incident plus one ID per distinct repair | Causal identity needs a verified source. With only 22 of 901 creates carrying `discovered-from` in the reviewer cut, measure unmatched/attribution openly rather than converting bug keywords into evidence. |

## 4. Misses become a plan edit (PL-05)

New native bead caused by failure counts once, even if later closed or initially `linked`; verified episode separately once per `{origin repo, plan mission, run/incident id}`. Two distinct repair beads for one real incident yield two repair beads, one episode. A retry or replay of the same event is not a new case. Keep `suspected`, `confirmed`, `unattributed`, `not-a-miss` with reason and immutable origin pin. A planned recovery needing no new ID is not a new plan miss. When a confirmed failure needs a new native ID even despite planned recovery, that ID counts against the origin. Exploratory scope is kept distinct. Reuse an existing repair when it already owns the problem. Count under original scope, not fixed revision; unresolved is visible, not zero.

The next staffed tick offers one native next action to the accountable seat: supply or verify origin (do not block intake), amend the owning failure row and causal plant, obtain non-author scoped review, land the new approved revision and replay the original failing witness. A one-row micro-amendment is cheaper than re-planning a repo; target <15 minutes of owner work, measure separately. Recurrence three times in 14 days routes to an independent examiner of affected scope only; broken authorization or safety rolls back the affected rollout at once. No standing auto-create at idle, no private diagnostic copy is a source of record.

## 5. Baselines and native observation (PL-06)

**Cohorts.** `omp-kit` and `omp-kit-companion` share the native `ompkit` tracker; CFS is a separate population. A 2026-12-20 recheck saw same inode `5072280664`/6134 exported rows for the first pair and a different inode for CFS (inodes transient); the round's prior read had 6098 shared rows and 6090 `source_repo: omp-kit`, demonstrating why that field alone is insufficient. Deduplicate tracker reads by canonical tracker identity and native bead ID, key repo denominators by effect/origin identity and unmatched as its own bucket. HYPOTHESIS: W0 freezes `br list --status all --deferred --limit 0 --json --no-auto-import --no-auto-flush` against closed UTC bounds and joins native outcome readback. Fable reproduced 900 creates in the round's window, 93/900 plan-shaped refs (73 `native:<slug>` born on one day; refs are not qualified slices), control `ompkit-o9i8g6.3 → chief2:tickalign`; a different boundary returned 901 with 403 bugs and 22 discovered-from edges. Don't merge the 900/901 denominators; record exact timestamps, reporter, raw producer counts and the join before W0 frozen-rate claims. Recent answer probe 20 shared + 10 CFS, not three independent trackers or a random estimator; no observed selected create answer, 0/23 hand-filed non-build in Fable's sample, seven machine-carried non-build children. Longest actual pilot bead ID reread: `ompkit-root-epic-native-first-omp-kit-user-value-roadma-691.10` (62 ASCII bytes).

`planning audit` (proposed W4) is a bounded read-only join, no persistent census database: native bead readback plus `extensions/gate-events.ts:140–143,235–291` existing typed event stream, native admission and release receipts. Any cache is derived and disposable; a partial/truncated/malformed page is `SOURCE_PARTIAL`/UNKNOWN with reason. `~/.claude/skills/omp-kit-chief/scripts/tick.py:125–148` resolves trackers, `359–380` reads bead outcomes, `633` starts render; private `josh-claude-config` installs the consumer by its own authority. The public command exposes the same values without private HOME. Do not export task prose.

Record at producers before exposure (not a late join): native readback ID, actual rendered/suppressed eligibility, explicit Start/Link, first durable plan, outcome, claim/build decision and release identity, without task text. Count displayed/eligible, explicit Start and Link/displayed, durable within 60 s/all explicit Start attempts including errors and timeouts. Prompt-to-first-durable includes the no-action cohort separately censored at 24 h. Successful-only latency is diagnostic. Per-pod option shares distinguish selected, derived, unanswered and unknown. Native pages and event joins may be partial; neither a hidden prompt nor an inferred answer is a human impression/selection. Link candidate hit rate is conditional on candidates displayed; show no offer separately. Observe one causal repair separately from two failure-born IDs; unresolved origin/partial windows stay visible.

## 6. Station map and failure table (PL-07)

Owners below are named pilot seats accountable for recovery, not necessarily builders or independent reviewers. **K** RoseSquirrel (companion/private kit pod), **T** AmberHeron (kit gate/install evidence), **C** CrimsonHorizon (CFS consumer), **R** TernRestore (research handoff), **P** PeachLeopard (chief routing/rollback), **V** TealPuma (non-author replay or another independently registered verifier if authored). Reallocation requires a named eligible successor acknowledged in the existing tracker/Board; tick prints seat, refusal and repair command. Across pilot repos the owning pair is K/T for companion/private, C for CFS; the producer seat is accountable for cross-pod failures. This is assignment in the candidate, not a claim of acceptance or availability. Re-read seat ownership before admission. Source for checklist: `jeff-planning-enhanced` §3e (line 48 in installed/active 2026-12-20 copy), not 3c/3d.

| Station | Input → output | Accountable seat / recovery route |
|---|---|---|
| Create and storage | Valid scoped native input → ID/replayable advice or explicit unsafe refusal/unknown | K/C; native `br show`, same capture route |
| Start / Link / native reconcile | ID and effect repo → draft, current offer, or exact CAS receipt | K/C; Start/Link or owning amendment; no live ref overwrite |
| Grade and review | Approved Git bytes, relevant output projection, raw oracle → signed/independent grade evidence, scoped next action | V and owning K/C for remediation; existing planning review/admission |
| Claim | Ready candidate and intended scope → atomic claim or named finding, no custody on refusal | T/C; installed `br update --claim`, no label bypass |
| Build/check/review | Claimed packet, parent, paths, role proof → exact replayed artifact or named failure | K/C; conveyor/prior route, binder checks actual paths |
| Push, PR and CI | Candidate and trusted path proof → matching PR/CI receipt | T for companion; K/C on approved local routes; existing PR/local checks |
| Land and verify | Qualified artifact and protected authority → ancestry and native non-author close readback | T/C land, V verify; do not close on a putative receipt |
| Release/install/live | Exact reviewed release + two-host outputs + authority → installed bytes and replayed user journey | T/C; release recipe, protected operator readback |
| Audit/repair/rollback/idle | Typed readback and originating failure/hold → one accountable repair, mode reduction, verified rollback, or no work | P tick, K/C repair, R dates; keep unrelated gates/pauses, use native next |

Observation windows: **L** event window in §1; **P7** 229 valid companion snapshots, 35 states (374 files, 231 valid; duplicates possible, no independent rate), `[2026-12-13,2026-12-20)`; **R1** round-1 dated inventory/cold controls; **U** plausible or presently unverifiable in this source, not a measured zero. Review sources are pinned in §intro and §5. The neighboring conveyor plan owns broader stations; keep its rows separate from PLANLINK-specific product measures while joining every exact snapshot state below.

| ID / cause | Count | Prevent | Detect | Recover / seat | Plant or known-bad witness |
|---|---:|---|---|---|---|
| F01 New metadata or missing plan vetoes save | U | Native writer forwards with typed default | saved ID/readiness disposition mismatch | Recover original ID; revert added create decision only / K | absent and malformed metadata still save once |
| F02 Supported writer leaves no answer | U | Native shared writer contract | census route coverage | original ID retained, re-observe/repair / K/C | unplug verified writer; gap not zero |
| F03 Manual/claim scope or false small/non-build | U | verified effects and trusted parent path classification | scope/refusal evidence at each seam | requalify actual diff / T/C | alleged docs-only task also changes `src/` |
| F04 Wrong, dirty, missing or escaping plan object | U | effect repo + ordinary committed blob | invalid/missing evidence code | fetch approved ref or fix config / K/C | dirty/unreachable object or symlink |
| F05 Grade red or forged independence | 1 FAIL (R1) | exact applicable row attestations | author/examiner/admitter conflict | independent regrade original scope / V | author-as-examiner or red required row |
| F06 Lost ack/CAS race/false repair | U | atomic create, versioned CAS apply | conflicting revision or readback unknown | read original ID/offer, never repeat naked create / K | concurrent edits; no overwritten link |
| F07 False/duplicate miss | U | verified causal source; two denominators | unattributed count and repeated stable ID | confirmed/reclassified once / P/K/C | two beads, one episode; retry adds neither |
| F08 Tick leakage, partial page or drift | U | bounded schema and allowlist | PARTIAL/UNKNOWN, not zero | repair source and replay / P | repeated cursor, malformed page and private canary |
| F09 Empty/ranked-stale offer or robot stdin | U | deterministic bounded suggestions; exact revalidation | no candidate, stale or cancel | run Start or re-preview / K/C | stale offer, weak/no match and EOF |
| F10 Starter clobber/wrong repo/skills index unavailable | U | exclusive same-path start, correct repo; save before optional skills | actual bytes/digest and typed cause | resume existing draft/repair index / K/C | concurrent starters; fail skills separately |
| F11 Broad graph checksum stales good work | 0/79 green overall (P7, not causal attribution) | rooted current projection | unrelated-churn requal/relocation writes | replace v1 freshness only under parity / T | 500 unrelated native changes |
| F12 Bootstrap/install drift or rollback weakens another gate | U | positive control per repo; atomic compatible activation | installed effect/receipt mismatch | protected hold/rollback then replay / T/C | wrong installed version, unrelated hold remains |
| F13 Research stalls or idle manufactures work | U | one dated verified action, current authorized next | expired evidence or empty source | R renews relevant evidence; P leaves idle | missing brief or empty eligible queue |
| F14 Create lint refusal | 169 `BEAD_LINT_REFUSED` (L) | W0 moves to claim/build | refusal by station | save valid input; act on advice / K | missing plant: saved; claim same code refuses |
| F14U Create lint not evaluable | 31 `BEAD_LINT_UNEVALUABLE` (L) | no readiness veto at create | degraded advice, deny unknown at claim | replay evaluator, preserve ID / K | unavailable evaluator, saved; no build custody |
| F14S Unsafe create and unsafe downgraded cap operation | U | preserve malformed/secret denial; no implicit displacement | native failure with no ID, P0 readback | correct safe input or request approved displacement / K | malformed and synthetic secret never write; over-cap valid item saves P1 |
| F15 Link/repair meets legacy content gate | 172 update refusals overall (L; link not yet shipped) | no description edit; native CAS store before activation | content lint refusal on link | choose proved native non-content route / K | old bead missing plant still accepts metadata update |
| F16 Description rewrite drops original answer | U | durable native history + typed ID receipt | receipt known, trailer missing | repair metadata without rewriting history / P/K | description rewritten, original count preserved |
| F17 Sibling plan amendment invalidates every review | 0/79 overall (P7; no independent amendment events) | scope-local digests and grade evidence | relink churn per sibling amendment | regrade changed slice only / T/V | 50 sibling amendments, own mutation still stales |
| F18 No qualifying slices / reason `SLICE_UNRESOLVED` | 68 reasons, two plans with 0 slices (P7/R1) | W0b control per repo and useful Start | reason and zero slice census | author owning control/micro-slice / K/C | empty plan does not admit or show false offer |
| F18V `VERDICT_MISSING` | 68 reasons (P7) | attach independent scoped grade before activation | missing verdict | produce grade, not bypass / V/K/C | remove exact grade artifact |
| F18S `SCORER_UNAVAILABLE` | 11 reasons (P7) | capability/version readback and no authority from unknown | unavailable scorer | restore compatible installed reader / T | broken scorer path |
| F19 Shared tracker resolves wrong plan/counts twice | 2 roots, 1 shared tracker (R1) | resolve from scoped effect/origin, emit both keys | duplicate or mismatched identity | repair own mapping, no ambient cwd inference / P/K | linked A seen by B, two aliases read once |
| F20 Plan-only edit needs itself | U | approved plan-path-only scope | reason on plan-only action | use plan bootstrap authority / K/C | pure plan passes; add product path and require slice |
| F21 Default flood masks no answers | U (no installed PLANLINK) | distinguish explicit/derived/default at original create | route share threshold | fix highest-default route, no promotion / K | ten defaulted creates fail threshold |
| F22 Stubs become competing plans | U | existing mission picks one pending stub per ID | ages and duplicates | resume path, amend owning plan, no promotion credit / K/C | Start twice under existing plan |
| F23 Unobserved `q`, batch, eval, subprocess, restore | observed uncovered route classes; no event denominator | route census not same-user interception | unmatched ID count | bounded reconciliation, no guessed affirmative / P | native `br q` absent from events, then detected |
| F24 Size cap refuses integration | 9 files >800 at pin (R1) | offsetting extraction or zero net growth | member 57 size output | split and rebaseline / T | add one line to over-cap fixture rolls red |
| F25 Origin unavailable | 22/901 have an edge; not miss prevalence (R1) | optional origin plus discrete unknown | attribution share | ask accountable owner in next action / K/C | no origin saved, remains unattributed |
| F26 Cheaper dishonest relabel | 403 bug creates/7 days, exposure only (R1) | low-cost micro-slice and noninterference | compare manual non-build to actual diff | shorten needed repair; grade affected route / K/C | held-out mislabel `non-build`, build still refuses |
| F27 Lean missing or skipped | 0 incumbent hosted Lake jobs in R1 inventory | required named CI job, missing is UNKNOWN | proof receipt missing | restore job, keep enforcement unpromoted / T | remove job or admit `sorryAx` |
| F28 Cold rank breaches capture budget | 137–445 ms cold (n=5, R1) | read warm cached offers only | cold/warm per-route p95 | create without offers, explicit Link / K | remove cache; no runtime process/Git lookup at create |
| F29 Hard gate retirement changes unrelated admission | U | parity before replacement, one policy switch | independent guard differential | reinstate incumbent mode or protected hold / T/C | v2 eligible but incumbent release/pause fails |

### Adjacent observed snapshots — one row per exact state

Names and counts were re-read from bounded ordinary `var/pipeline/*.json` using `bead,state,attempt,updatedAt` and P7 UTC cutoff; 21 CLOSED is a control, not a failure. Runner episodes must dedupe by repo/bead/attempt with actual batch receipt. No PLANLINK rate uses the neighboring 22/357 fleet baseline from Joshua -30; W0 joins uncovered classes and routes neighboring fixes to their owner, not duplicate tasks.

| State (cause) | P7 | Prevent | Detect | Recover / seat | Plant |
|---|---:|---|---|---|---|
| `BLOCKED:needs-spec` (unready acceptance) | 21 | W0 readiness contract | exact spec check | amend acceptance / K | remove planted box |
| `BLOCKED:plan-gate` (missing authority) | 16 | W0b/W3 grade | scoped reason | renew affected row / T | age out grade |
| `BLOCKED:packet-invalid` | 3 | validate contract | packet reason | fix source packet / K | corrupt schema |
| `BLOCKED:packet-forbidden-read` | 1 | validate declared access | read verdict | narrow lane / K | request forbidden path |
| `BLOCKED:packet-over-budget` | 1 | cap packet | size reason | reduce approved scope / K | one over limit |
| `BLOCKED:admit:preflight` | 3 | early exact candidate preflight | native reason | fix affected proof / T | introduce failing test |
| `DEFERRED:admit:load` | 2 | capacity guard | resource reason | native next when admitted / T | no eligible capacity |
| `DEFERRED:reservation` | 7 | lease owns intended paths | conflicting owner | resume when available / K | competing lease |
| `DEFERRED:replay-env` | 1 | pin replay env | missing env | restore same input / T | omit runtime |
| `BLOCKED:parent-overlay` | 1 | exact parent | overlay mismatch | reparent checked / K | moved parent |
| `BLOCKED:replay-checkout` | 1 | bounded isolated copy | checkout refusal | reopen exact export / K | missing object |
| `PARKED:budget-exhausted` | 16 | approved budget | reason and usage | release custody, eligible lane / T | budget exhausted |
| `PARKED:provider-refusal` | 13 | preserve provider boundary | typed refusal | choose permitted route / T | refused provider |
| `BLOCKED:ROLE_NO_RESULT` | 7 | require native artifact | absent result | reconcile or reroute / K | exit without artifact |
| `BLOCKED:ROLE_TIMEOUT` | 21 | cancellation scope | time/exit readback | resume checkpoint / K | stalled role |
| `BLOCKED:ROLE_FAILED` | 6 | typed failure | role exit reason | repair causal failure / K | nonzero role |
| `BLOCKED:BUILDER_NOT_DONE` | 1 | scoped done contract | missing accepted output | finish original boxes / K | prose-only DONE |
| `BLOCKED:replay-fail` | 11 | independent exact export | replay exit | fix named test / V | failing export box |
| `BLOCKED:PLANTED_MISMATCH` | 1 | sealed causal plant | result vs expected | fix oracle/behavior / V | unrelated exit code |
| `BLOCKED:CANDIDATE_ESCAPES_PATHS` | 1 | exact owned paths | actual diff; no trust of self-label | requalify scope / K | edit adjacent product path |
| `BLOCKED:CANDIDATE_NOT_DESCENDANT` | 1 | bind parent | ancestry readback | reparent or reauthor / T | unrelated tip |
| `BLOCKED:SECOND_REVIEW_STALE` | 4 | fresh non-author pin | reviewer SHA mismatch | request fresh read / V | stale second receipt |
| `BLOCKED:REVIEW_LAB_UNKNOWN` | 1 | verify lab identity | missing identity | use reachable independent reviewer / V | omit lab |
| `BLOCKED:reviewer-gate` | 1 | retain approval boundary | review refusal | fix exact issue / V | explicit review red |
| `BLOCKED:pr-open` | 22 | authenticated repo/ref | native PR refusal | find existing or repair candidate / T | wrong repo/ref |
| `PARKED:pr-ci-red` | 4 | scoped CI checks | matching CI red | fix original failing job / T | matching SHA red |
| `BLOCKED:pr-ci-unavailable` | 2 | read exact required jobs | missing CI receipt | read or rerun permitted job / T | successful old SHA only |
| `BLOCKED:pr-land-unverified` | 14 | authorize exact PR/CI/ancestry | merge unverified | reconcile actual receipt / T | merge acknowledgement without ancestry |
| `BLOCKED:land-1` | 1 | protected land contract | land rc 1 | repair exact refusal / T | stale or unauthorized target |
| `BLOCKED:land--15` | 1 | resume-safe custody | interruption | reconcile same effect / T | terminated land |
| `BLOCKED:verify-refused` | 1 | independent attestation | named verify refusal | rerun affected check / V | self-verification |
| `BLOCKED:COMMENT_FAILED` | 1 | verify original native ID | missing ack | recover comment readback / V | abort after write |
| `BLOCKED:boxes-open` | 1 | nonempty replayable acceptance | open boxes at close | run missing boxes / V | unticked box |
| `CANCELLED:operator` | 20 | preserve authorized cancellation | terminal receipt | keep parked / P | retry paused effect |
| `CLOSED` (positive control) | 21 | exact accept/close | tracker readback | no duplicate close / V | absent acknowledgment is not closed |

**One success line:** per pilot repo in a closed seven-day observed window, at least 80% of instrumented would-build admissions have a current eligible slice, and **zero** readiness create refusals; baseline indicators are 0/79 reason-free configured gate snapshots (proxy, not same denominator) and 200 refuse events in 3.02 days. Missing route data never counts as pass. Report qualified/reached plus refused and unknown so an enforced gate cannot make the denominator green by dropping refusals. Keep the neighboring conveyor’s own 80% daily test-batch CLOSED goal distinct.

**Named retirements/merges:** retire `p-prior-art`, `d-negative-specimen`, `r-verify-replayable` and the rest of readiness as create **vetoes**, preserve same codes/advice and reuse checks at claim/build. Replace whole-export `STALE_GRAPH` and whole-plan `plan_revision` slice-review equality with v2 rooted projection/digest, respectively, at migration (no AND). Merge overlapping `BLOCKED:needs-spec` and `BLOCKED:plan-gate` into one readiness station after sibling parity, keep per-code reasons and historical state aliases in readback. Retire `PIPELINE_PLAN_GATE=shadow` only after committed policy and rollback parity; keep earlier independent policy until then. Replace `BUILD_LABELS` effect classification, not unrelated lint or `p-pitfalls` behavior, once path-spec parity passes. No speculative removal of legacy TSV writer: migrate only verified remaining caller(s) and keep their path if used. W0 reports zero uncovered authority/lost-task classes and any class with ≥2 episodes per pod in seven days requires an owner and recovery or dated residual (next staffed tick). Section 6 tests each readiness change before installing it; neighboring residuals reviewed by K/C at first staffed tick after W0 evidence.

## 7. Work order, proof and rollback (PL-08)

**Delivery.** W0 implements the shared readiness chain before the pre-mutation claim/build guard. Exact-scope G3 proof is required at landing, including W0. Read-only identity, catalogue, Start and Link preview can be built independently of W0 claim readiness, but advisory installation and prompt exposure still require the packaged safety and receiver parity. Run the native storage probe independently before wiring its producer; observed HOLD stops durable-original/Link Apply evidence, not safe intake. W0b/W0c claim convergence, W0a safe storage policy and diagnostics complete together at the first advisory release, after installed registration and result-time rendering. W3 supplies grade and current evidence, W4 closes visibility and repair, W6 binds protected effects off or in shadow, W7a installs proof/fuzz gates before use, W7b compares assembled effects, W8 qualifies installed rollback and observes promotion windows. Advisory is the first product release; unsupported native durability leaves Link Apply held. No clock or W label grants authority.

**File budget (companion pinned origin).** Parent source counts with the module rule in scripts/module-size-check.ts:12–25: `extensions/kit-agent-mail-guard.ts` 1314, `extensions/kit-flywheel-guard.ts` 3451, `scripts/br-update-lint.py` 980, `scripts/release-local.sh` 2058, `src/bead-pipeline.ts` 7878, `src/cli.ts` 7116, `src/commands.ts` 1616, `src/fleet-lessons.ts` 914, `src/land.ts` 4471, `src/planning-convert.ts` 2279, `src/planning-score.ts` 1274, `src/project-add.ts` 2082, `src/verify.ts` 2620. The 800-line check permits no growth on over-cap ancestors (`scripts/module-size-check.ts:12–25`). `extract-*` is an atomic extraction of donor and receiver, each with parity and no-growth checks. W0 first guard, claim-update/hook/store-hook, agent-mail detector and package producer use replacement/extraction without growing their donor; no new net lines hidden in the over-cap paths. Gate-plane fixtures that pin old create veto are cut over with its consumer, not deleted. Run staged size check against the actual candidate parent, not the number printed here.

### Gate ladder

| Rung | Purpose and named command | Bound and result |
|---|---|---|
| G1 | Exact source/protocol, configured syntax, focused bun/Python tests, schema fixtures and check-staged-module-size; command paths in individual items. | ≤15s focused export target, measured p95; no unnumbered global suite. Fixtures use repo-root and owned TMPDIR. |
| G2 | Installed shell and TS entry adapters on real isolated native br and Git repos; action, rc, resulting ID/effect/absence, sealed menu. | ≤45s focused controlled journey; use `fixtureDeadlineS()`/existing fixture helpers, no wallclock assertions as correctness or control sleeps. |
| G3 | Pinned Lean 4.37.1 Linux job with user namespaces: `lake build`, `lake check --paranoid`, `lake env lean Audit.lean`, type manifest, kernel dependencies, executable differential, and short bounded fuzz. Pin resolved lean-action v1.8.0 commit and explicitly enable options; missing/skipped runs are UNKNOWN. | Target ≤90s p99 with measured headroom; heavy bounded campaigns remote. |
| G4 | TARGET: Actual platform/package producer from `scripts/release-local.sh` and exact approved commit through `omp-kit repro check --commit SHA --artifact PRODUCER --hosts studio,contabo-3 --json`; nonempty expected artifacts, host provenance and exact byte compare. | Changed host byte names `REPRO_MISMATCH` and no tag; `bash scripts/release-local.sh --source SHA --version X.Y.Z --dry-run` is separate and not repro (`scripts/release-local.sh:1220–1231`). Installed-live and after-window readback separate from build fixtures. |

## Tests

| What | Why | How | Gate | Kill evidence |
|---|---|---|---|---|
| Pre-mutation incumbent claim/build and safe create | F14 and F14U: late refusal changes holder or loses a task | Isolated real `br` with ready twin: safe unready create rc 0 + exact ID; guarded claim rc 4; pipeline invocation rc 0 plus `BLOCKED:needs-spec`, named defect, no assignment/reserve/spawn. Hook verdict separate. | G2 | Preflight moved after transfer changes actual holder on refusal. Independently plant wrong box role, missing lexical plant and a semantically vacuous assertion. |
| Final-byte safety and distinct duplicate policy | F14S/F16 | Synthetic unsafe input writes zero bytes/rows and does not echo; similar valid records return two distinct IDs and do not mutate existing priority or holder. | G1/G2 | Missing safety check causes forbidden native write; similarity veto loses a valid distinct ID. |
| Original capture and link CAS | F02/F06/F15/F16 | Isolated native store, interruption, rewrite, fresh restore; exact version, foreign ref and one CAS winner. Unsupported original capture is HOLD, not fake history. | G2 | Known lost original must not PASS; separate stale CAS plant changes old bytes if mishandled. |
| Usable Start/Link and output | F09/F10/F22 | Installed literal command, one returned native ID, bounded UTF-8, correct review/link follow-through and no stdin. | G2/G4 | Duplicate emitter, overwrite of edited draft and foreign candidate are independent specimens. |
| Scoped issuer/current reader | F05/F11/F17/F19 | Approved native receipt, unchanged unrelated churn, owning-repo ready/stale twins, proof of identity and applicable grade. | G2/G3 | Self-issued same-base PASS, swapped hard BAR row and changed shared dependency each fail without conflating reasons. |
| Fuzz type and bytes | F14S/F23/F27 | Sealed seeds, bounded corpus, reached action and named first different effect. Unsafe bytes → zero writes; bad readiness metadata → save/advice, no grant; stale Link → no mutation; malformed census → partial. | G3 | Removing parser/adapter guard activates the named wrong effect, not setup crash; false unsafe rejection also fails. |
| Constructive proof plus actual effects | F27 | `lake build`, `lake check --paranoid`, `lake env lean Audit.lean`; independent differential across production reducers and native ordered effects. | G3 | Always-deny, altered theorem, sorry, axiom, skipped check, otherwise unchanged decision with actual unexpected transfer each a separate failure. |
| Census, owner repair and rollback | F07/F08/F12/F29 | Native producer IDs, after-window per-repo evidence, installed rollback under failed grade readback, independent denial unchanged. | G2/G4 | Missing page, cross-repo borrowing, pooled window or rollback restores the create veto. |

Commands under item acceptance for new files are build specifications, not run observations. Seal independent review cases before author code and compare reached positive/control at parent and candidate. Missing file/import, zero tests, skip, timeout, wrong rc or generic failure is not a witness. Apply native CLI ergonomics and safety, TypeScript discriminated unions, bounded Python/argv, schema pinning, real native e2e, Lean formal feedback, mutation/fuzz and two-host installer checks at owned edges. No backend/frontend work. Use native `planning skills` to bind current sections before the next review; do not backdate. `ORACLE:` binds original review evidence; per-item case assertions remain subject to independent executable replay before live apply. Do not let the builder rewrite expected outcomes.

### Lean 4 statements and proof tie-in

These are **planned** constructive Lean statements, not compiled proofs. Fix independent truth tables over native permission to store, actor/holder, mode, operation, current grade/review, approved scope, source identity and time. Bool branch results and Prop specs remain separately defined. A proof about normalized permission does not prove an I/O write; actual native observations are separate. A shadow PLANLINK finding never itself grants custody; an incumbent gate may still allow an authorized route during advisory. Plan-only authority is a separate case.

```lean
theorem safe_capture_iff (r : Record) (rd : Readiness) : (capture r rd).mayStore = true ↔ SafeStorageSpec r
theorem capture_original (r : Record) (rd : Readiness) : (capture r rd).mayStore = true → (capture r rd).original = some r
theorem claim_exact (x : Evidence) : (claim x).granted = true ↔ ClaimAllowedSpec x
theorem build_exact (x : Evidence) : (build x).granted = true ↔ BuildAllowedSpec x
theorem enforced_grade (x : Evidence) : x.mode = .enforce → (claim x).granted = true ∨ (build x).granted = true → CurrentGradeSpec x ∧ IndependentReviewSpec x ∧ ScopeCoveredSpec x
theorem raw_claim_not_grant (x : Evidence) : ¬ IncumbentReadinessSpec x → (build (x.withNativeClaimed true)).granted = false
theorem claim_answer_independent (x : Evidence) (a b : Answer) : claim (x.withAnswer a) = claim (x.withAnswer b)
theorem build_answer_independent (x : Evidence) (a b : Answer) : build (x.withAnswer a) = build (x.withAnswer b)
theorem advisory_no_new_grant (x : Evidence) : (shadow x).newGrant = false
theorem unrelated_preserves (x : Evidence) (w : NativeWrite) : UnrelatedWriteSpec x w → projections (applyWrite x w) = projections x
theorem eligible_of_projections (x : Evidence) : eligible x = decideEligibility (projections x)
theorem link_exact (b : Bead) (o : Offer) : applyLink b o = .linked (expectedLink b o) ↔ ValidOfferSpec b o
theorem denied_link_unchanged (b : Bead) (o : Offer) : ¬ ValidOfferSpec b o → applyLink b o = .stale b
theorem link_preserves_answer (b b' : Bead) (o : Offer) : applyLink b o = .linked b' → b'.answerAtCreate = b.answerAtCreate
theorem competing_offer_at_most_one (b b' : Bead) (a c : Offer) : a.version = c.version → a.choice ≠ c.choice → applyLink b a = .linked b' → applyLink b' c = .stale b'
theorem first_miss (s : Census) (e : Episode) : NewConfirmedSpec s e → episodeCount (mergeEpisode s e) = episodeCount s + 1
theorem episode_idempotent (s : Census) (e : Episode) : mergeEpisode (mergeEpisode s e) e = mergeEpisode s e
```

Freeze names, elaborated statements and dependency definitions independently; add existence for granted claim/build, a current successful link and first causal miss. `UnrelatedWriteSpec` names disjoint source/membership and closure without assuming resulting projection equality; include unequal outside bytes and a changed applicable negative. W1 audit consumes exact manifest and transitive `#print axioms`/kernel inspection plus project-source ban (including unused local postulates); empty allowlist is a **target**. If core axioms occur, report exact declarations and rationale to the independent reviewer rather than passing with a wider default. WarningAsError, `lake check --paranoid`, `Audit.lean`, isolated mutants and non-skipped exact Linux job all matter. No `sorry`, `admit`, `sorryAx`, unapproved `axiom`/`constant`, native trust shortcut or wrapper-only green. Check denial effects unchanged separately. W7 compares ordered typed decisions and real side effects only after the area has a runnable production adapter; a missing Linux checker or unresolved storage path remains UNKNOWN/HOLD.

### Promotion and rollback

Advisory release is gated by the W0 scoped G3 proof, W0 route plants, real unsafe denial, installer help+copy and first command occurrence, not by full grade rollout. Enforce per repo only on its independently qualified positive/stale pair, scoped grade and proof, exact native effect parity, complete writer/census and a closed seven-day sample with ≥300 eligible hazard opportunities across enabled routes (cover each claim/build/writer boundary and no route with material unknown), zero hard failure. Zero in 300 iid opportunities has one-sided 95% bound ≈0.994% (same-seed correlated fixtures do not count as 300 independent live observations). Require ≥99% structurally valid native records and ≥80% explicit/derived **at create** for human/agent routes; report machine separately; if hand-chosen non-build >5%, independently compare eventual scopes on 20 or all if fewer. Zero PLANLINK readiness create refusals, separate physical/unsafe declines; any hard safety/custody/lost task issue stops/rolls back. Target p95 incremental capture ≤150ms on same instrumented writer, cold and warm separately, paired with off-control and bounded G2. For ≥30 explicit Start actions: reject if fewer than 80% **of all starts** durable within 60s or successful-only p95 >60s; report 24h censored actions. Zero candidate use can be a detection rather than guilt: meaningful hit-rate needs known scoped requests; sample at least 30 displayed choices, retain no-offer separately. At 22/357 closures over 14 days fleet-wide, a 20% → 10% two-arm repeat-failure test (~199 verified builds/arm at α=.05, power .80) is not a rollout condition at today's throughput (~255 days at 22/14 days); interim signal is independently re-tested recurrence per amended row, no causal improvement claim.

HYPOTHESIS: Policy store: one reviewed committed `.omp/plan.toml [planlink].mode=advisory|enforce`, approved parent policy for decisions, absent config = existing behavior with no new PLANLINK enforcement. Proposed W8 `omp-kit planning policy set --repo REPO --planlink advisory --apply --yes` edits only the rollback candidate and prints existing route. No success until that candidate lands via existing approved companion PR/CI or private/CFS exact local route (`omp-kit land --exact-parent CANDIDATE --apply --yes` with scoped standing approvals), and `planning policy show --repo REPO --json` plus protected effect readback says advisory and existing unrelated deny survives. Measure decision→actual effect (expected maximum 15 minutes for any promoted route as tested, not assumed). If too slow **do not promote** until a single authorized, audited effect-side hold can only lower this new policy and survives an independent replay; decline ad hoc per-host expiring hold files that silently re-enable. Emergency protected pause is preexisting and remains independent; no mechanical off switch may unpause. Bad advisory release uses the existing approved reinstall/rollback only with a proven safe-capture-capable predecessor, or holds promotion until a compatible recovery build exists. Exercise a protected policy-only rollback with grade lookup broken and another gate still red; keep valid create, notes/history and independent hold intact. Rollback fault or auth unknown escalates to P/T without automatic live changes.

### Admission and ownership

`proof-model` and `native-store-probe` are independent foundations; the first W0 product chain starts at `readiness-core`. `claim-before-mutation` is the first end-to-end receiving guard, after `claim-preflight`. Prepare original fixtures, bind checks and artifacts by item, refresh open owner status before assignment; reconcile PLANGATE1 `ompkit-1ra0d.252`, PLANSTATION1 `ompkit-23a46`, PLANARC `ompkit-1ra0d.254`, PLANVERSION1 `ompkit-20flav`, PLANFRONTIER1 `ompkit-4s7p88`, PLANTEST1 `ompkit-i1p0zd`, NEXTACTION1 `ompkit-b03it`; no duplicate jobs. Verify this exact candidate with kickoff and convert dry-run using an owned fresh DB, not the tracker. Before live apply: non-author verifies/signs off on this exact revision and the two round-3 reviews, adverse tests sealed from reviewers, consumer challenge in each repo, sample at least five obscure leaves with a cheaper fresh seat, zero material objections, narrow any not-build-ready leaf before conversion, handoff all acceptance and seal SHA. This candidate has no `Planning-Review:` approval yet. Apply once with `omp-kit planning convert --plan PLAN --mission planlink --apply --tracker-root REPO --actor SEAT --yes --json` only after review/approved integration path, then native coverage/cycle/readback and `--admit` with non-author and exact evidence; dry-run gives no approval. Approve native receipt only under existing release/effect authority. Record J6 DONE hash; an edit starts a new round. The `omp-kit next --role director --help` read on 2026-12-20 returned rc 0 and “without changing anything”; installed successor delivery remains NEXTACTION1, not a new watcher. Empty or unavailable is reported as such, no synthetic beads.

## 8. Easy button and verbs (PL-09)

After the advisory CLI registration lands, on a successfully stored create (same on TTY/tool and typed robot result; quiet records only):

```text
Is there a plan for this? Saved ompkit-abc1.
Start: omp-kit planning start --bead ompkit-abc1
Link: omp-kit planning link --bead ompkit-abc1
Candidates: release:replay, release:install, release:rollback
Creation answer: not verified; Link is preview only.
```

Cap each of three complete candidate refs at 48 UTF-8 bytes. Count the final UTF-8 bytes after both command IDs, the displayed ID, the capability-dependent final line and trailing LF are inserted. With the observed 62-byte ID and three full candidates, this exact template is **508 bytes under HOLD** and **512 under PASS** (PASS final line: “Link Apply keeps the verified original answer unchanged.”). With a 70-byte test ID it is 532/536 bytes, **not** an overflow. With a 100-byte formatter fixture it is 622/626 bytes: drop the whole `Candidates:` line and remeasure (461/465), never truncate either argv. If still over 600, use the proven exact short selector from the scoped resolver and recount; never expose an unresolvable or ambiguous selector, and hold release coverage if both exact commands cannot be rendered under the cap. The golden asserts final bytes and both selectors' native readback, including multibyte refs; the 70-byte case checks substitution and the 100-byte case kills removal of the overflow guard. Before registry/install evidence, label proposed commands as proposed; live advice cannot advertise an uninstalled command. Under HOLD keep the original `UNKNOWN`, register and advertise preview only, and never parse later intent as original provenance. Only PASS plus explicit review can expose Apply or show original-answer preservation.

## Verbs

| Verb | Status and actor | Result / safe recovery |
|---|---|---|
| `br create …`; `br q`; `br create -f FILE`; `br show ID --json --no-auto-import --no-auto-flush`; `br update ID --claim --actor SEAT`; `br update --if-unchanged`; `br dep list ID --type discovered-from --json`; `br dep cycles --json` | current native operations, filer/claimant/admitter | Store valid work, read exact ID, refuse readiness at new checked seam. Managed `--plan-answer CODE`, `--origin ID` and independent `--plan-ref REF` proposed W0/W1; no upstream br flags of that name. |
| `omp-kit planning start --bead ID [--mission M] [--json]` | **proposed W1**, filer/owner | Existing plan → one `docs/plans/M/pending/ID.md` draft without making it a competing current plan; seeded from any present WHAT/WHY/acceptance, missing material explicitly unqualified. No plan → deterministic valid slug from bead, write `docs/plans/M/PLAN_M.md` from pinned template (brief, end state/visual, Verbs, Tests, failure/frontier), not auto-registered. Atomic no overwrite; print exact saved path/digest and command. Repeat returns same path `PLAN_START_EXISTS`; skills failure after write is `SKILLS_UNAVAILABLE`, not lost bytes. |
| `omp-kit planning link --bead ID [--json]` and `… --select REF --offer TOKEN --apply --yes [--answer CODE]` | **proposed W1 preview; W3 Apply only with independently verified native PASS**, filer | Bounded deterministic lexical shortlist (reuse `tokenRanker` in `src/planning-skills.ts:341`), at most three, tie by stable ref, threshold/no-match, exact reasons. JSON never reads input. HOLD registers preview only and keeps the original UNKNOWN. PASS and independent review are required before exposing Apply; then exact offer/choice and CAS/revalidation, cancel/no-offer never mutate; stale/foreign points to repair. No grade fabricated. |
| `omp-kit planning kickoff check --file PATH --json`; `planning skills --plan PATH --json`; `planning prompt refine --plan PATH`; `planning round`; `planning reviews`; `planning convert`; `planning process compare`; `planning score` | current, author/independent examiner; scoped grade issuance and show are proposed W3, not installed `score --mission` | Current author flow checks real draft, writes tool metadata only when authorized, reviews then converts once; no extra review by score. |
| `omp-kit planning audit --repo REPO --days 7 --json` | **proposed W4**, public/tick owner | Read-only bounded diagnosis for masses/single reason; no repair by audit. Same native producer to chief; owner uses `br show` and Link/Start, no public private-HOME requirement. |
| `omp-kit planning policy show --repo REPO --json`; `planning policy set --repo REPO --planlink advisory --apply --yes` | **proposed W8**, authorized operator | Reviews/applies a local candidate edit only; land and installed effect readback distinguish requested from live. |
| `omp-kit next --role director --json`; `omp-kit pipeline run …`; `omp-kit land`; `omp-kit verify`; `omp-kit repro check` | current, director and authorized effect owner | Retain native route, precise refusal/next actions, no new job runner or side store. |

## 9. Converter-ready companion items

J-2026-12-19-38: run PLANDAG1 in owned scratch first: kickoff, convert dry-run, native readback with installed-tag `judgeItem` + conveyor `readBeadFields`, `acceptanceUncoveredAtParent`, `admissibility`, separate native init/apply, then scratch admit. A shape PASS cannot attest code or dispense with independent review. PLANCITETARGET1 (`ompkit-n8jywy`, D-F01) can scan target command/path lines as claims; retain real behavior and label known diagnostics rather than forging evidence. A missing `Planning-Review` record here is intentional. After independent sign-off, convert once under each owning tracker, replay coverage in both directions, polish in place and admit before any build. No synthetic authority or post-conversion rewrite of reviewed scopes. The release integration milestone is `promotion-census`, with final `release-policy` sink; `advisory-install` is the earlier advisory-only release milestone, not an enforcement success.

Each planned item is one owned cycle. An atomic cross-file edit means caller/receiver or descriptor/dispatcher, not an excuse for bundling unrelated work. `paths:` covers changed source/test paths. For fragments the native ID is assigned by converter; `changelog.d/` reserves the namespace but the actual brief/packet restricts delivery to the **one** `fragmentPathFor(native ID)` file when required (`src/bead-pipeline.ts:2441`, companion tag citation). Never block other seats on the entire directory: materialize the exact path via native ID at dispatch and refuse a second fragment. The `plant-parent:` row is a named existing anchor, not an assertion that future code already exists. Original external review bytes serve as independent human oracles for the case specifications; they are not runnable fixture files and do not license self-written expected outcomes. At build, the owning test overlays only candidate test assets on the exact parent: first control reaches the named bad outcome; separate bounded mutation demonstrates the discriminating assertion, then clean candidate passes. Behavior-preserving extraction instead uses parent/candidate positive parity and a deliberately dropped-caller mutant. Record selected case, exact failing field or verification step, native readback and candidate SHA. No missing imports, empty selectors or unsupported commands as evidence.

**Owning-repo grants are not part of this public tracker apply.** Companion and private share a tracker but not qualifying repo; CFS and the config repo have their own authority. Before public join each owner reconciles its bounded local lifecycle through native PLANDAG1 with its own exact reviewed scope; consult that repo’s current configured land route, never assert companion hosted CI on private work. The public items below own only the receipt reader for those external arms, which holds if required receipt is absent. Handoff carries exact repo identity, parent/candidate SHA, plan and oracle digests, actual selected native issue, executing/verifying roles, refusal/allow status and fixture identity; owners keep raw logs in their approved store, no dedicated receipt database.

| Owner lane | Owned file/scope | Owning test and false case (planned target, not claimed run) | Handoff |
|---|---|---|---|
| Private omp-kit | `COMPREHENSIVE_PLAN_FOR_OMP_KIT.md`, one reviewed additive plan row, owner-owned test `scripts/planlink-private-control.py` | Run that repo’s `scripts/plan_config.py` reader through `python3 scripts/planlink-private-control.py --mode candidate`, actual same tracker protected claim/target; `--mode stale-twin` independently alters own digest and expects denial, not a companion fixture grant. | exact-local scoped approval and native decision into `control-private` |
| CFS | `docs/stamp/plan.md`, scoped additive row without changed neighboring digests; owner-owned test `scripts/planlink-cfs-control.sh` | `bash scripts/planlink-cfs-control.sh candidate` through CFS’s configured plan reader/receipt path; `stale-twin` changes scope or tracker alone and is refused. No copied private transcript or fabricated hosted status. | owner report and exact approved no-CI route receipt into `control-cfs` |
| josh-claude-config | `skills/omp-kit-chief/scripts/tick.py`, owning test `skills/omp-kit-chief/scripts/test_planlink_readback.py` | `python3 skills/omp-kit-chief/scripts/test_planlink_readback.py` drives the actual tick script with a sealed bounded audit payload and captures rendered counts and causal next action; controlled `UNKNOWN` removal must change owner output. | config repo native land proof and exact script readback into `chief-readback` |

**Named dispositions for remaining unknowns.** Native storage durability is a measured HOLD for the tested path; `native-store-probe` owns the alternate/prerequisite decision. Bootstrap, external controls, grade issuer trust per repo, and protected rollback eligibility each hold their own item until the named owner produces the receipt; none holds valid intake. No active approved external tool/rule change is presumed. The v3 revision itself grants no implementation or protected effect authority.

```text
### claim-before-mutation — W0c first end-to-end receiving guard: guard a real conveyor handoff before mutation
type: task
priority: 0
labels: mission:planlink
depends-on: claim-preflight
existing: (new)
discovered-from: (none)
WHAT: (a) Put the incumbent claim preflight before transfer, including the seat-held to builder-held case, then recheck immediately before build dispatch. Covers PL-02 PL-08 F03 F14U.
paths: src/bead-pipeline.ts src/preflight.ts tests/cli/planlink-claim-before-mutation.test.ts changelog.d/
plant-parent: src/bead-pipeline.ts admit [a]
GOAL: Put the incumbent claim preflight before transfer, including the seat-held to builder-held case, then recheck immediately before build dispatch.
NATIVE: Non-author boundary recheck at src/bead-pipeline.ts:1693 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam admit at src/bead-pipeline.ts:1693; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic caller+preflight contract: a destination-aware read-only preflight binds current holder, destination actor, repo/ID and row version; check the already-authorized holder and target, never implement handoff as an exemption. Combine transfer+claim at a native CAS boundary only if proven; otherwise refuse unsafe handoff without changing the original holder. Existing independent gates remain in path. Zero net line count on the pinned pipeline donor; replace transfer-first branch, do not append. No new PLAN_LINK enforcement. Consume the claim-preflight readiness decision before touching holder or reserve. Raw in_progress is not evidence of readiness; repeat the same readiness check before a new effect even when tracker status already says claimed.
BEST: A seat-held unready native row shows the original assignee, status and version, without reservation or spawn, while the same row with incumbent requirements satisfied reaches build; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Move the first decision after reassignment; the native assignee differs on the refused twin. This is the isolated fault a green test must rule out.
OUTPUT: claim-before-mutation-evidence
INPUT: claim-preflight/claim-preflight-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: A seat-held unready native row shows the original assignee, status and version, without reservation or spawn, while the same row with incumbent requirements satisfied reaches build: `bun test tests/cli/planlink-claim-before-mutation.test.ts -t '^control claim-before-mutation$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Move the first decision after reassignment; the native assignee differs on the refused twin: `bun test tests/cli/planlink-claim-before-mutation.test.ts -t '^plant claim-before-mutation$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Trust raw in_progress as readiness; absolute native claim rc 0 assigns an unready row, then installed pipeline must refuse for d-negative-specimen before reserve and spawn; the mutant reaches an actual reserve or spawn; TARGET: `bun test tests/cli/planlink-claim-before-mutation.test.ts -t '^plant raw-claim incumbent$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### native-store-probe — W0 non-product probe: classify native capture and restore
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Record a native capability decision for initial-write originals and CAS relink, independently of readiness. Covers PL-01 PL-08 F02 F15 F16.
paths: tests/cli/planlink-native-store-probe.test.ts
plant-parent: scripts/br_create_guard_core.py lint_prospective [a]
GOAL: Record a native capability decision for initial-write originals and CAS relink, independently of readiness.
NATIVE: Non-author boundary recheck at scripts/br_create_guard_core.py:310 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam lint_prospective at scripts/br_create_guard_core.py:310; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Use creation plus immediate interruption (omit secondary receipt) and ordinary description rewrite; test ordinary export/restore, and independently gate/audit retention or an approved native prerequisite. Confirm stale CAS rc 6/no changed row, and just one winner under two distinct choices. A valid HOLD is an evidence output, not a closure of storage or Link implementation.
BEST: A fresh native restore gives one exact ID and distinguishes direct answer, rewrite survival, stale CAS conflict and foreign reference; the observed trailer route gives HOLD, not a successful capture claim; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Remove restore from a probe with the known lost original; its false PASS disagrees with the fresh tracker snapshot. This is the isolated fault a green test must rule out.
OUTPUT: native-store-probe-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: A fresh native restore gives one exact ID and distinguishes direct answer, rewrite survival, stale CAS conflict and foreign reference; the observed trailer route gives HOLD, not a successful capture claim; TARGET: `bun test tests/cli/planlink-native-store-probe.test.ts -t '^control native-store-probe$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Remove restore from a probe with the known lost original; its false PASS disagrees with the fresh tracker snapshot: `bun test tests/cli/planlink-native-store-probe.test.ts -t '^plant native-store-probe$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### readiness-core — W0b: compute code-by-code incumbent readiness
type: task
priority: 0
labels: mission:planlink
depends-on: proof-model
existing: (new)
discovered-from: (none)
WHAT: (a) Project storage-safety and readiness outcomes separately from the same effective parsed row. Covers PL-01 PL-02 F14 F14U.
paths: scripts/br_create_guard_core.py tests/cli/planlink-readiness-core.test.ts changelog.d/
plant-parent: scripts/br_create_guard_core.py lint_prospective [a]
GOAL: Project storage-safety and readiness outcomes separately from the same effective parsed row.
NATIVE: Non-author boundary recheck at scripts/br_create_guard_core.py:310 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam lint_prospective at scripts/br_create_guard_core.py:310; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Typed results cover all findings from lint_prospective; no unrecognized readiness code can silently become permission. Authoring-only findings stay as diagnostics until their owning non-build policy deliberately checks them. Use the independently frozen W0 decision laws and fixture mapping from proof-model; a named phenotype (missing-plant-only) is red before any activation adapter consumes this output.
BEST: Prior art and replay retain their existing claim behavior while missing WHAT/WHY/acceptance alone yields the named readiness reason; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Discard the missing-plant result from the readiness projection; the one-defect specimen falsely qualifies. This is the isolated fault a green test must rule out.
OUTPUT: readiness-core-evidence
INPUT: proof-model/proof-model-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Prior art and replay retain their existing claim behavior while missing WHAT/WHY/acceptance alone yields the named readiness reason: `bun test tests/cli/planlink-readiness-core.test.ts -t '^control readiness-core$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Discard the missing-plant result from the readiness projection; the one-defect specimen falsely qualifies: `bun test tests/cli/planlink-readiness-core.test.ts -t '^plant readiness-core$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### secret-storage — W0a: extract the storage-safety detector
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract the existing bounded detector and keep agent-mail behavior unchanged. Covers PL-01 F14S.
paths: extensions/kit-agent-mail-guard.ts extensions/kit-secret-scan.ts tests/cli/planlink-secret-storage.test.ts changelog.d/
plant-parent: extensions/kit-agent-mail-guard.ts secretScanner [a]
GOAL: Extract the existing bounded detector and keep agent-mail behavior unchanged.
NATIVE: Non-author boundary recheck at extensions/kit-agent-mail-guard.ts:549 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam secretScanner at extensions/kit-agent-mail-guard.ts:549; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic extraction: use the existing rule source and give installed adapters one safe findings contract, not a duplicate rule list. No new heuristic or secret value recorded. Donor must not grow. This is defensive product engineering. Use kit-no-plaintext-secret at rules-fleet/kit-no-plaintext-secret.md with existing tests/live/scenarios.json:112–113 fire and near-miss fixtures; only record the rule, reason and native row count. The incumbent agent-mail boundary calls its positive refusal AM_BODY_SECRET. For real storage, the missing or bypassed matcher must fail the fixture at the named unsafe-data oracle, not from a fixture setup error.
BEST: The existing scanner and exported entry agree on clean controls and a synthetic unsafe record without revealing its content; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: A missing literal-key assignment matcher lets the existing synthetic non-placeholder assignment reach the native tracker. A placeholder assignment is a separate accepted twin, not an unsafe match.
OUTPUT: secret-storage-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: The existing scanner and exported entry agree on clean controls and a synthetic unsafe record without revealing its content; TARGET: `bun test tests/cli/planlink-secret-storage.test.ts -t '^control secret-storage$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Disable the literal API-key environment-assignment matcher of kit-no-plaintext-secret for the Stripe assignment byte class; replay plaintext-secret-fire from the sealed existing scenario, require the shared storage-unsafe verdict and zero native rows, with plaintext-secret-near accepted; TARGET: `bun test tests/cli/planlink-secret-storage.test.ts -t '^plant secret-storage$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### duplicate-policy — W0a: separate duplicate and P0 advice from saving
type: task
priority: 1
labels: mission:planlink
depends-on: readiness-core
existing: (new)
discovered-from: (none)
WHAT: (a) Use the storage/readiness projection at the installed native writer and keep the durability result distinct from duplicate advice, original priority and requested effects. Covers PL-01 F14 F16.
paths: scripts/br-create-guard.py tests/cli/planlink-duplicate-policy.test.ts changelog.d/
plant-parent: scripts/br-create-guard.py main [a]
GOAL: Keep the durability result distinct from suggested duplicate, original priority, and requested side effects.
NATIVE: Non-author boundary recheck at scripts/br-create-guard.py:183 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam main at scripts/br-create-guard.py:183; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Do not silently deduplicate or change requested priority: keep reported requested value and leave unauthorized P0 activation/displacement unperformed with explicit disposition. Explicit comment-target stays distinct. Preserve confirmed ID after secondary failures. Use the separated storage verdict at scripts/br-create-guard.py for the actual native write; publish typed readiness findings, not readiness refusal. Arm this version only with the OMP and guarded claim receivers and installed diagnostic on the same release.
BEST: Similar but distinct safe rows each return a durable native ID; no preexisting row is changed by a bad separate displacement request; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Reinstall the similarity veto; the second distinct filing returns no ID. This is the isolated fault a green test must rule out.
OUTPUT: duplicate-policy-evidence
INPUT: readiness-core/readiness-core-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Similar but distinct safe rows each return a durable native ID; no preexisting row is changed by a bad separate displacement request; TARGET: `bun test tests/cli/planlink-duplicate-policy.test.ts -t '^control duplicate-policy$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Reinstall the similarity veto; the second distinct filing returns no ID; TARGET: `bun test tests/cli/planlink-duplicate-policy.test.ts -t '^plant duplicate-policy$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### claim-update — W0b: apply readiness to the effective activation row
type: task
priority: 1
labels: mission:planlink
depends-on: readiness-core
existing: (new)
discovered-from: (none)
WHAT: (a) Apply the full relevant rule set before claim or activation even with simultaneous edits. Covers PL-02 F14U.
paths: scripts/br-update-lint.py tests/cli/planlink-claim-update.test.ts changelog.d/
plant-parent: scripts/br-update-lint.py main [a]
GOAL: Apply the full relevant rule set before claim or activation even with simultaneous edits.
NATIVE: Non-author boundary recheck at scripts/br-update-lint.py:842 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam main at scripts/br-update-lint.py:842; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Use exact zero-growth replacement of existing claim-gate branches; preserve ordinary open repair and in_review defenses. Missing helper or failed scoped read is not a grant; unsupported multi-ID activation has no partial write.
BEST: A corrected effective row activates, while an update adding an uncovered flaw with activation leaves the original row and custody untouched; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Read readiness from the old row instead of the proposed content; the mixed update activates with a missing plant. This is the isolated fault a green test must rule out.
OUTPUT: claim-update-evidence
INPUT: readiness-core/readiness-core-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: A corrected effective row activates, while an update adding an uncovered flaw with activation leaves the original row and custody untouched: `bun test tests/cli/planlink-claim-update.test.ts -t '^control claim-update$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Read readiness from the old row instead of the proposed content; the mixed update activates with a missing plant: `bun test tests/cli/planlink-claim-update.test.ts -t '^plant claim-update$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### claim-preflight — W0b: share actual readiness at native preflight
type: task
priority: 1
labels: mission:planlink
depends-on: claim-update
existing: (new)
discovered-from: (none)
WHAT: (a) Use the same code set against current bytes and pass row-version custody evidence to the calling actor. Covers PL-02 F03 F14U.
paths: src/preflight.ts tests/cli/planlink-claim-preflight.test.ts changelog.d/
plant-parent: src/preflight.ts preflightBead [a]
GOAL: Use the same code set against current bytes and pass row-version custody evidence to the calling actor.
NATIVE: Non-author boundary recheck at src/preflight.ts:376 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam preflightBead at src/preflight.ts:376; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Preserve all incumbent capacity/assignee/blocked checks. Reviewed parent names the installed Python adapter; no independent TS predicate for the same criteria.
BEST: Installed preflight and update agree on a ready row and on a one-defect row; stale version cannot change assignee, status, or reserve; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Skip the incumbent readiness reader in shared preflight; the conveyor native path reports green for the one-defect row. This is the isolated fault a green test must rule out.
OUTPUT: claim-preflight-evidence
INPUT: claim-update/claim-update-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Installed preflight and update agree on a ready row and on a one-defect row; stale version cannot change assignee, status, or reserve: `bun test tests/cli/planlink-claim-preflight.test.ts -t '^control claim-preflight$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Skip the incumbent readiness reader in shared preflight; the conveyor native path reports green for the one-defect row: `bun test tests/cli/planlink-claim-preflight.test.ts -t '^plant claim-preflight$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### claim-shim — W0b: cover installed manual claim and activation
type: task
priority: 1
labels: mission:planlink
depends-on: claim-preflight, claim-before-mutation
existing: (new)
discovered-from: (none)
WHAT: (a) Require the shared decision and exact row CAS for authorized installed mutations. Covers PL-02 F14U.
paths: scripts/br-shim.sh tests/cli/planlink-claim-shim.test.ts changelog.d/
plant-parent: scripts/br-shim.sh update [a]
GOAL: Require the shared decision and exact row CAS for authorized installed mutations.
NATIVE: Non-author boundary recheck at scripts/br-shim.sh:377–412 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend argv dispatch at scripts/br-shim.sh:106–186 and claim gate at scripts/br-shim.sh:377–412; preserve separate REPLAYABLE1 behavior at 432–440 as the known-bad specimen, not a named new privilege.
DECISION: Distinguish a rider command from a raw write; combined content+activation and supported argv normalized once; check actual native subprocess and preserve incumbent auth/capacity.
BEST: Wrapped claim and explicit in_progress return the same typed defect before write; qualified claimant progresses once; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Force a replay-helper error then old warn-through; the incomplete row mutates. This is the isolated fault a green test must rule out.
OUTPUT: claim-shim-evidence
INPUT: claim-preflight/claim-preflight-evidence, claim-before-mutation/claim-before-mutation-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Wrapped claim and explicit in_progress return the same typed defect before write; qualified claimant progresses once: `bun test tests/cli/planlink-claim-shim.test.ts -t '^control claim-shim$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Force a replay-helper error then old warn-through; the incomplete row mutates: `bun test tests/cli/planlink-claim-shim.test.ts -t '^plant claim-shim$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### claim-hook — W0b: align OMP claim guard with native boundary
type: task
priority: 1
labels: mission:planlink
depends-on: claim-shim
existing: (new)
discovered-from: (none)
WHAT: (a) Keep instrumented OMP Bash on the same installed claim contract. Covers PL-02 F14U.
paths: extensions/kit-flywheel-guard.ts tests/cli/planlink-claim-hook.test.ts changelog.d/
plant-parent: extensions/kit-flywheel-guard.ts checkBeadLint [a]
GOAL: Keep instrumented OMP Bash on the same installed claim contract.
NATIVE: Non-author boundary recheck at extensions/kit-flywheel-guard.ts:2265 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam checkBeadLint at extensions/kit-flywheel-guard.ts:2265; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Zero-growth replacement of existing checkBeadLint branches; OMP hook supplies UX and a tripwire, not credential authority.
BEST: Tool-call and tool-result over real process argv agree with the shim, including failed helper and unsupported shape; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Turn an unevaluable activation into warning-only; the integration fixture witnesses native mutation. This is the isolated fault a green test must rule out.
OUTPUT: claim-hook-evidence
INPUT: claim-shim/claim-shim-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Tool-call and tool-result over real process argv agree with the shim, including failed helper and unsupported shape: `bun test tests/cli/planlink-claim-hook.test.ts -t '^control claim-hook$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Turn an unevaluable activation into warning-only; the integration fixture witnesses native mutation: `bun test tests/cli/planlink-claim-hook.test.ts -t '^plant claim-hook$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### board-claim — W0c: keep Board leases out of native custody
type: task
priority: 1
labels: mission:planlink
depends-on: claim-preflight
existing: (new)
discovered-from: (none)
WHAT: (a) Route a Board wake through the known target actor, epoch, effect repo and bead identity without granting custody. Covers PL-02 F03 F20.
paths: src/board-events.ts tests/cli/planlink-board-claim.test.ts changelog.d/
plant-parent: src/board-events.ts boardEventsAfter [a]
GOAL: Route a Board wake through the known target actor, epoch, effect repo and bead identity without granting custody.
NATIVE: Non-author boundary recheck at src/board-events.ts:193 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam boardEventsAfter at src/board-events.ts:193; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Verify actual task-to-work consumer, not a printed command. Standalone Board coordination remains Board-only; preserve unrelated reservations.
BEST: A valid wake selects a native claim path; stale/wrong-tracker lease never moves the bead or starts work; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Treat a Board lease as native permission; a lease-only unready case spawns. This is the isolated fault a green test must rule out.
OUTPUT: board-claim-evidence
INPUT: claim-preflight/claim-preflight-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: A valid wake selects a native claim path; stale/wrong-tracker lease never moves the bead or starts work: `bun test tests/cli/planlink-board-claim.test.ts -t '^control board-claim$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Treat a Board lease as native permission; a lease-only unready case spawns: `bun test tests/cli/planlink-board-claim.test.ts -t '^plant board-claim$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### store-hook — W0a: demote create lint at the tool/shim boundary
type: task
priority: 1
labels: mission:planlink
depends-on: claim-hook, duplicate-policy, secret-storage, native-store-probe
existing: (new)
discovered-from: (none)
WHAT: (a) Suit actual argv, including inputs that cannot be readiness-linted, to storage-only safe decisions and typed findings. Covers PL-01 F14 F14S.
paths: scripts/br-create-lint.py extensions/kit-flywheel-guard.ts tests/cli/planlink-store-hook.test.ts changelog.d/
plant-parent: scripts/br-create-lint.py main [a]
GOAL: Suit actual argv, including inputs that cannot be readiness-linted, to storage-only safe decisions and typed findings.
NATIVE: Non-author boundary recheck at scripts/br-create-lint.py:61 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam main at scripts/br-create-lint.py:61; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic helper/result protocol and zero growth at the OMP donor; inspect the exact bounded final bytes, not a second file read. Preserve quiet/JSON/ID-only contracts. Public switch only after matrix parity; no renderer here.
BEST: Valid managed file/stdin/positional captures return one native ID; a malformed or synthetic unsafe input never persists or echoes the payload; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Promote an unevaluable readiness result back to rc 4; the safe file/stdin fixture loses its ID. This is the isolated fault a green test must rule out.
OUTPUT: store-hook-evidence
INPUT: claim-hook/claim-hook-evidence, duplicate-policy/duplicate-policy-evidence, secret-storage/secret-storage-evidence, native-store-probe/native-store-probe-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Valid managed file/stdin/positional captures return one native ID; a malformed or synthetic unsafe input never persists or echoes the payload: `bun test tests/cli/planlink-store-hook.test.ts -t '^control store-hook$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Promote an unevaluable readiness result back to rc 4; the safe file/stdin fixture loses its ID: `bun test tests/cli/planlink-store-hook.test.ts -t '^plant store-hook$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### gate-plane-parity — W0: update installed diagnostic without deleting the negative
type: task
priority: 1
labels: mission:planlink
depends-on: store-hook, board-claim
existing: (new)
discovered-from: (none)
WHAT: (a) Exercise the installed save-and-deny twin instead of requiring create rc 4 for readiness. Covers PL-01 PL-02 F14 F14U.
paths: src/gate-plane.ts tests/cli/planlink-gate-plane-parity.test.ts tests/cli/gate-plane.test.ts tests/cli/bead-replayable.test.ts tests/cli/br-shim.test.ts changelog.d/
plant-parent: src/gate-plane.ts inspectGatePlane [a]
GOAL: Exercise the installed save-and-deny twin instead of requiring create rc 4 for readiness.
NATIVE: Non-author boundary recheck at src/gate-plane.ts:75 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam inspectGatePlane at src/gate-plane.ts:75; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Move the existing mutation witness relationally; update impacted existing assertions in the atomic consumer cutover, keep unrelated marker uniqueness. Same run proves ready twin and no mutation on refusal.
BEST: A real safe unready ID reads back, the guarded claim rc 4 names its defect, and pipeline exits 0 with BLOCKED:needs-spec; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Accept after create advice without checking the refused claim; the deliberately unguarded path is detected. This is the isolated fault a green test must rule out.
OUTPUT: gate-plane-parity-evidence
INPUT: store-hook/store-hook-evidence, board-claim/board-claim-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: A real safe unready ID reads back, the guarded claim rc 4 names its defect, and pipeline exits 0 with BLOCKED:needs-spec; TARGET: `bun test tests/cli/planlink-gate-plane-parity.test.ts -t '^control gate-plane-parity$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Accept after create advice without checking the refused claim; the deliberately unguarded path is detected; TARGET: `bun test tests/cli/planlink-gate-plane-parity.test.ts -t '^plant gate-plane-parity$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### capture-codec — W1: bind capture and post-write readback to the native capability
type: task
priority: 1
labels: mission:planlink
depends-on: native-store-probe, store-hook
existing: (new)
discovered-from: (none)
WHAT: (a) Keep answer, provenance, current resolution and nomination distinct, with one native write or explicit unknown under HOLD. Covers PL-01 F02 F15 F16.
paths: src/planlink-capture.ts tests/cli/planlink-capture-codec.test.ts changelog.d/
plant-parent: scripts/br_create_guard_core.py lint_prospective [a]
GOAL: Keep answer, provenance, current resolution and nomination distinct, with one native write or explicit unknown under HOLD.
NATIVE: Non-author boundary recheck at scripts/br_create_guard_core.py:310 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam lint_prospective at scripts/br_create_guard_core.py:310; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Do not install a trailer as authority. With observed HOLD, only an independently proven native original/custody prerequisite can enable durable capture; transient typed observations must be labelled as such. Separate bounded nominated ref from foreign external_ref. The qualified original writer cannot run until the HOLD is resolved, but advisory path does not need it.
BEST: Versioned PASS fixture preserves answer across edit and restore; under HOLD the valid issue still exists and stored answer is UNKNOWN; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Infer an original answer from an edited trailer; restored history disagrees with the sealed original. This is the isolated fault a green test must rule out.
OUTPUT: capture-codec-evidence
INPUT: native-store-probe/native-store-probe-evidence, store-hook/store-hook-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Versioned PASS fixture preserves answer across edit and restore; under HOLD the valid issue still exists and stored answer is UNKNOWN; TARGET: `bun test tests/cli/planlink-capture-codec.test.ts -t '^control capture-codec$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Infer an original answer from an edited trailer; restored history disagrees with the sealed original: `bun test tests/cli/planlink-capture-codec.test.ts -t '^plant capture-codec$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-transport — W1: centralize effectful native capture before clients
type: task
priority: 1
labels: mission:planlink
depends-on: capture-codec
existing: (new)
discovered-from: (none)
WHAT: (a) Use a bounded argv/ID/readback protocol shared by supported writer adapters. Covers PL-01 PL-06 F15 F16.
paths: src/planlink-writer.ts tests/cli/planlink-writer-transport.test.ts changelog.d/
plant-parent: src/intake-verb.ts runIntakeVerb [a]
GOAL: Use a bounded argv/ID/readback protocol shared by supported writer adapters.
NATIVE: Non-author boundary recheck at src/intake-verb.ts:126 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runIntakeVerb at src/intake-verb.ts:126; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Preserve native stdin, tags, quiet and foreign public fields; derive one observation per new ID, never on reuse or restored import. Native transport faults never become readiness refusals.
BEST: An interrupted reply recovers the original confirmed ID or leaves UNKNOWN, with just one tracker row; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Blindly retry ambiguous create by title; duplicate native ID is witnessed. This is the isolated fault a green test must rule out.
OUTPUT: writer-transport-evidence
INPUT: capture-codec/capture-codec-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: An interrupted reply recovers the original confirmed ID or leaves UNKNOWN, with just one tracker row: `bun test tests/cli/planlink-writer-transport.test.ts -t '^control writer-transport$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Blindly retry ambiguous create by title; duplicate native ID is witnessed; TARGET: `bun test tests/cli/planlink-writer-transport.test.ts -t '^plant writer-transport$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### scoped-identity — W1: resolve canonical issue and approved slice identity
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Bind effect repo plus configured mission, approved blob, canonical file/slug and native issue independent of external_ref. Covers PL-02 PL-03 F06 F19.
paths: src/planlink-identity.ts tests/cli/planlink-scoped-identity.test.ts changelog.d/
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
GOAL: Bind effect repo plus configured mission, approved blob, canonical file/slug and native issue independent of external_ref.
NATIVE: Non-author boundary recheck at src/plan-gate.ts:213 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam evaluatePlanGate at src/plan-gate.ts:213; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep original immutable approved commit/blob and admission receipt as provenance, not blanket freshness. Unknown/multiple matches and foreign external_ref never mint authority. Read-only resolver; no dependency on claim-preflight. If full ID cannot fit user copy, reserve no new state: enable a proposed short selector only after the actual command can resolve it uniquely to the original approved repo/ID and rejects ambiguous or stale alternatives.
BEST: A shared native tracker with two effect repos resolves the same textual slug to two authorized blobs; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Resolve with tracker cwd alone; the other repo candidate leaks into eligibility. This is the isolated fault a green test must rule out.
OUTPUT: scoped-identity-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: A shared native tracker with two effect repos resolves the same textual slug to two authorized blobs: `bun test tests/cli/planlink-scoped-identity.test.ts -t '^control scoped-identity$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Resolve with tracker cwd alone; the other repo candidate leaks into eligibility: `bun test tests/cli/planlink-scoped-identity.test.ts -t '^plant scoped-identity$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### slice-catalogue — W1: share bounded read-only plan lookup
type: task
priority: 1
labels: mission:planlink
depends-on: scoped-identity
existing: (new)
discovered-from: (none)
WHAT: (a) Reuse token ranking without invoking the adjacent skills writer or accepting unchecked paths. Covers PL-02 PL-09 F22.
paths: src/planlink-catalogue.ts tests/cli/planlink-slice-catalogue.test.ts changelog.d/
plant-parent: src/planning-skills.ts tokenRanker [a]
GOAL: Reuse token ranking without invoking the adjacent skills writer or accepting unchecked paths.
NATIVE: Non-author boundary recheck at src/planning-skills.ts:341 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam tokenRanker at src/planning-skills.ts:341; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Bound candidate read and output without parsing unrelated plan lines as authority; identity is not approval.
BEST: Fixture yields three deterministic choices across separate configured missions and no match for the wrong repo; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Remove stable tie ordering; a permuted inputs fixture produces different choices. This is the isolated fault a green test must rule out.
OUTPUT: slice-catalogue-evidence
INPUT: scoped-identity/scoped-identity-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Fixture yields three deterministic choices across separate configured missions and no match for the wrong repo: `bun test tests/cli/planlink-slice-catalogue.test.ts -t '^control slice-catalogue$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Remove stable tie ordering; a permuted inputs fixture produces different choices: `bun test tests/cli/planlink-slice-catalogue.test.ts -t '^plant slice-catalogue$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### start-command — W1: start one draft without overwriting an existing plan
type: task
priority: 1
labels: mission:planlink
depends-on: slice-catalogue
existing: (new)
discovered-from: (none)
WHAT: (a) Create exactly one deterministic pending stub for an existing plan or one complete unregistered draft for a new plan. Covers PL-09 F09 F10.
paths: src/planning-start.ts tests/cli/planlink-start-command.test.ts changelog.d/
plant-parent: src/commands.ts planning [a]
GOAL: Create exactly one deterministic pending stub for an existing plan or one complete unregistered draft for a new plan.
NATIVE: Non-author boundary recheck at src/commands.ts:9 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planning at src/commands.ts:9; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Print exact current-issue next actions from draft through reviewed current slice and Link; robots never wait on input. Preserve missing content as unqualified. Use native atomic file creation and separately record first durable file.
BEST: Repeated official use returns the first exact path while retaining user edits; a new-plan specimen contains all J-32 sections; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Allow an overwrite of a previously edited stub; content digest changes on repeat. This is the isolated fault a green test must rule out.
OUTPUT: start-command-evidence
INPUT: slice-catalogue/slice-catalogue-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Repeated official use returns the first exact path while retaining user edits; a new-plan specimen contains all J-32 sections; TARGET: `bun test tests/cli/planlink-start-command.test.ts -t '^control start-command$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Allow an overwrite of a previously edited stub; content digest changes on repeat: `bun test tests/cli/planlink-start-command.test.ts -t '^plant start-command$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### link-preview — W1: render deterministic scoped read-only offers
type: task
priority: 1
labels: mission:planlink
depends-on: slice-catalogue
existing: (new)
discovered-from: (none)
WHAT: (a) Show scoped candidates for the returned ID and no side effects. Covers PL-02 PL-09 F06 F22.
paths: src/planning-link.ts tests/cli/planlink-link-preview.test.ts changelog.d/
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
GOAL: Show scoped candidates for the returned ID and no side effects.
NATIVE: Non-author boundary recheck at src/plan-gate.ts:213 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam evaluatePlanGate at src/plan-gate.ts:213; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Use exact verified issue, plan version and stable slug tuple; opening, cancelling or previewing never approves or grants custody.
BEST: Shared-tracker pair yields only local candidates; zero matches is explicit; stdin closed still returns and snapshot unchanged; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Omit effect repo from offer binding; the foreign same-slug fixture ranks. This is the isolated fault a green test must rule out.
OUTPUT: link-preview-evidence
INPUT: slice-catalogue/slice-catalogue-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Shared-tracker pair yields only local candidates; zero matches is explicit; stdin closed still returns and snapshot unchanged; TARGET: `bun test tests/cli/planlink-link-preview.test.ts -t '^control link-preview$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Omit effect repo from offer binding; the foreign same-slug fixture ranks: `bun test tests/cli/planlink-link-preview.test.ts -t '^plant link-preview$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### advice-format — W1: own short prompt formatting only
type: task
priority: 1
labels: mission:planlink
depends-on: slice-catalogue
existing: (new)
discovered-from: (none)
WHAT: (a) Render one actionable current-issue message within the UTF-8 bound. Covers PL-09 F09 F10.
paths: src/planlink-advice.ts tests/cli/planlink-advice-format.test.ts changelog.d/
plant-parent: extensions/prior-art.ts parseBrCreates [a]
GOAL: Render one actionable current-issue message within the UTF-8 bound.
NATIVE: Non-author boundary recheck at extensions/prior-art.ts:231 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam parseBrCreates at extensions/prior-art.ts:231; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: A short selector is permitted only if the command can resolve it unambiguously; omit hints before executable steps. No writer or tool hook in this unit. Measure the fully substituted prompt in UTF-8, not a template or a nominal character count. The 70-byte case stays under 600 and retains candidates; the 100-byte case drops the full optional line and remeasures. If still over, use only a proven exact short selector; otherwise hold the affected exposure. Distinguish HOLD wording and preview-only route from PASS wording.
BEST: Longest real fixture IDs and multibyte candidates retain both usable commands within 600 characters and bytes; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Slice a multibyte candidate mid-character; decoded output or byte-bound assertion fails. This is the isolated fault a green test must rule out.
OUTPUT: advice-format-evidence
INPUT: slice-catalogue/slice-catalogue-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Fully substituted 62-byte and 70-byte ID specimens with complete multibyte refs, native ID resolution for both argv and distinct HOLD/PASS copy; TARGET: `bun test tests/cli/planlink-advice-format.test.ts -t '^control advice-format$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Remove final UTF-8 overflow handling; 100-byte substituted ID retains candidates and exceeds 600; names and argv stay exact in the repaired specimen; TARGET: `bun test tests/cli/planlink-advice-format.test.ts -t '^plant advice-format$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Byte-slice the last multibyte ref; independent UTF-8 fixture detects a split code point; TARGET: `bun test tests/cli/planlink-advice-format.test.ts -t '^plant advice-format utf8$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### producer-events — W1: instrument observed outcomes before exposure
type: task
priority: 1
labels: mission:planlink
depends-on: writer-transport, start-command, link-preview
existing: (new)
discovered-from: (none)
WHAT: (a) Define one correlated typed event projection for real mutations and observed exposure points. Covers PL-05 PL-06 F07 F08 F12.
paths: src/planlink-events.ts tests/cli/planlink-producer-events.test.ts changelog.d/
plant-parent: extensions/prior-art.ts parseBrCreates [a]
GOAL: Define one correlated typed event projection for real mutations and observed exposure points.
NATIVE: Non-author boundary recheck at extensions/prior-art.ts:231 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam parseBrCreates at extensions/prior-art.ts:231; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Only stable minimal identities, solution-relevant timings and bounded decision categories; no task text. Incomplete native input stays UNKNOWN and cannot grant. Start and effect callers integrate their own producer using this versioned shape. TARGET: Producer emits allowlisted PlanlinkEventV1 {v:1,trackerId,effectRepo,issueId,operationId,stage,at,route,outcome,releaseId,origin}; stage = 'create'|'impression'|'start'|'plan-file'|'link'|'claim'|'build'; include decision:null|{wouldBuild:boolean,sliceEligible:boolean|null,hardFailure:'UNSAFE_WRITE'|'READY_CREATE_VETO'|'CUSTODY_BEFORE_CHECK'|'LOST_TASK'|null} only for applicable protected outcomes with nonnull decision on measured build opportunities. operationId stable across retry or hook/shim duplicate of one logical operation, minted at the owning command boundary and propagated to its result, never generated at census read. stage outcomes: create='created'|'restore'|'dry-run'|'reuse'|'refused'; impression='shown'|'suppressed'; start/link/claim/build='ok'|'refused'|'unknown'; plan-file='durable'|'unknown'. Optional suppression/cancellation is an outcome, not a displayed event. releaseId = installed artifact identifier or null; at = UTC ISO instant; match start/plan-file by the same operationId; cookie expiry and stale start never synthesize success. Retry key = [trackerId,effectRepo,issueId,stage,operationId]; collapse same outcome to earliest at, conflicted outcomes mark partial. The enclosing event scan gives {state:'COMPLETE'|'SOURCE_PARTIAL',reason:string|null,events:PlanlinkEventV1[]} for the request's bounded captured source, not a promise that every native write is observed. Absent events or ambiguous alias never fill coverage with guessed values. TARGET: origin is null or {originRepo,originTrackerId,planPath,planCommit,mission,sourceIssueId,attempt,stationId}; only validated first create with a native discovered-from edge and exact trusted failed-run receipt admits this shape into ConfirmedFailureV1 {failureTrackerId,failureIssueId,origin}. Native edge target must be [originTrackerId,sourceIssueId]; run repo, bead, attempt and failed station must match the original captured pin, not later link or free text. A missing run or mutable/unproven original remains unattributed; no embedded repair claim is trusted. Episode key = [originRepo,mission,sourceIssueId,attempt]; failure key = [failureTrackerId,failureIssueId]; two distinct failure IDs for the same run episode count twice as misses and once as episode. Only the confirmed native release/correction receipt can change repair count.
BEST: Created ID, impression/suppression, explicit Start/Link, durable file and effect verdict keep their own denominators; repeated retries dedupe; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Treat quiet suppression as a displayed prompt; uptake denominator drifts. This is the isolated fault a green test must rule out.
OUTPUT: producer-events-evidence
INPUT: writer-transport/writer-transport-evidence, start-command/start-command-evidence, link-preview/link-preview-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Created ID, impression/suppression, explicit Start/Link, durable file and effect verdict keep their own denominators; repeated retries dedupe: `bun test tests/cli/planlink-producer-events.test.ts -t '^control producer-events$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Treat quiet suppression as a displayed prompt; uptake denominator drifts: `bun test tests/cli/planlink-producer-events.test.ts -t '^plant producer-events$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-pipeline — Isolate fresh preflight and custody recheck without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: claim-before-mutation
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/bead-pipeline.ts src/pipeline-planlink-admission.ts tests/cli/planlink-extract-pipeline.test.ts changelog.d/
plant-parent: src/bead-pipeline.ts planAdmissionGate [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/bead-pipeline.ts:1290 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planAdmissionGate at src/bead-pipeline.ts:1290; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Skip the extracted invocation; a stale resume incorrectly enters BUILDING. This is the isolated fault a green test must rule out.
OUTPUT: extract-pipeline-evidence
INPUT: claim-before-mutation/claim-before-mutation-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-pipeline.test.ts -t '^control extract-pipeline$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Skip the extracted invocation; a stale resume incorrectly enters BUILDING: `bun test tests/cli/planlink-extract-pipeline.test.ts -t '^plant extract-pipeline$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-commands — Isolate planning command descriptors without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/commands.ts src/planning-command-table.ts tests/cli/planlink-extract-commands.test.ts changelog.d/
plant-parent: src/commands.ts planning [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/commands.ts:9 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planning at src/commands.ts:9; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Remove an existing planning option; descriptor baseline loses its exact argv. This is the isolated fault a green test must rule out.
OUTPUT: extract-commands-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-commands.test.ts -t '^control extract-commands$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Remove an existing planning option; descriptor baseline loses its exact argv: `bun test tests/cli/planlink-extract-commands.test.ts -t '^plant extract-commands$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-cli — Isolate planning CLI dispatch without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/cli.ts src/planning-cli-dispatch.ts tests/cli/planlink-extract-cli.test.ts changelog.d/
plant-parent: src/cli.ts planning [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/cli.ts:108 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planning at src/cli.ts:108; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Drop one existing planning command from dispatch; takeover fixture returns UNKNOWN_COMMAND. This is the isolated fault a green test must rule out.
OUTPUT: extract-cli-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-cli.test.ts -t '^control extract-cli$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Drop one existing planning command from dispatch; takeover fixture returns UNKNOWN_COMMAND; TARGET: `bun test tests/cli/planlink-extract-cli.test.ts -t '^plant extract-cli$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-convert — Isolate native converter create invocations without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/planning-convert.ts src/planning-native-create.ts tests/cli/planlink-extract-convert.test.ts changelog.d/
plant-parent: src/planning-convert.ts runBrCommand [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/planning-convert.ts:705 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runBrCommand at src/planning-convert.ts:705; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Omit synthetic epic invocation; ID mapping is incomplete. This is the isolated fault a green test must rule out.
OUTPUT: extract-convert-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-convert.test.ts -t '^control extract-convert$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Omit synthetic epic invocation; ID mapping is incomplete; TARGET: `bun test tests/cli/planlink-extract-convert.test.ts -t '^plant extract-convert$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-verify — Isolate verification child create and readback without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/verify.ts src/verify-native-child.ts tests/cli/planlink-extract-verify.test.ts changelog.d/
plant-parent: src/verify.ts verifyBead [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/verify.ts:1245 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam verifyBead at src/verify.ts:1245; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Drop child readback and retry; parent cross-reference no longer resolves. This is the isolated fault a green test must rule out.
OUTPUT: extract-verify-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-verify.test.ts -t '^control extract-verify$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Drop child readback and retry; parent cross-reference no longer resolves: `bun test tests/cli/planlink-extract-verify.test.ts -t '^plant extract-verify$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-lessons — Isolate fleet lessons native create call sites without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/fleet-lessons.ts src/fleet-lesson-native.ts tests/cli/planlink-extract-lessons.test.ts changelog.d/
plant-parent: src/fleet-lessons.ts verifiedBead [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/fleet-lessons.ts:715 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam verifiedBead at src/fleet-lessons.ts:715; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Leave the class route on the old path; stable reuse receipt disagrees. This is the isolated fault a green test must rule out.
OUTPUT: extract-lessons-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-lessons.test.ts -t '^control extract-lessons$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Leave the class route on the old path; stable reuse receipt disagrees: `bun test tests/cli/planlink-extract-lessons.test.ts -t '^plant extract-lessons$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-project — Isolate project goal validation and exact receipt recheck without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/project-plan-eligibility.ts tests/cli/planlink-extract-project.test.ts changelog.d/
paths: src/project-add.t*
plant-parent: src/project-add.ts applyProjectGoal [a src/project-add.ts:1627]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/project-add.ts:1627 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam applyProjectGoal at src/project-add.ts:1627; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move. D-F01 ompkit-n8jywy: the supported narrow prefix is for converter rehearsal only. TARGET: At dispatch resolve it to exactly src/project-add.ts at the trusted parent and pass that single literal path with the remaining exact owned paths. Empty or multiple matches hold the item; no extra file inherits authority.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Skip the extracted send-time receipt check; stale carrier now sends. This is the isolated fault a green test must rule out.
OUTPUT: extract-project-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-project.test.ts -t '^control extract-project$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Skip the extracted send-time receipt check; stale carrier now sends: `bun test tests/cli/planlink-extract-project.test.ts -t '^plant extract-project$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-score — Isolate existing planning-config readers without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/planning-score.ts src/planning-config-reader.ts tests/cli/planlink-extract-score.test.ts changelog.d/
plant-parent: src/planning-score.ts runPlanningScore [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/planning-score.ts:886 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runPlanningScore at src/planning-score.ts:886; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Drop a declared mission during extraction; verified config yields the wrong blob. This is the isolated fault a green test must rule out.
OUTPUT: extract-score-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-score.test.ts -t '^control extract-score$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Drop a declared mission during extraction; verified config yields the wrong blob: `bun test tests/cli/planlink-extract-score.test.ts -t '^plant extract-score$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### extract-land — Isolate existing protected land qualification seam without changing its behavior
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Extract a focused seam and make the caller use it without changing externally observable outcomes. Covers PL-08 F20.
paths: src/land.ts src/land-planlink-admission.ts tests/cli/planlink-extract-land.test.ts changelog.d/
plant-parent: src/land.ts landDispatch [a]
GOAL: Extract a focused seam and make the caller use it without changing externally observable outcomes.
NATIVE: Non-author boundary recheck at src/land.ts:4313 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam landDispatch at src/land.ts:4313; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Two product paths are atomic because the extracted body and its existing caller must compile together. Require no net growth in the donor, under 800 for the new module, actual staged module gate, and one parity witness plus the named dropped-call test; no unrelated move.
BEST: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Skip exact-parent authority in extraction; unauthorized candidate reaches effect. This is the isolated fault a green test must rule out.
OUTPUT: extract-land-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned parent and candidate replay the same real input and produce the same tool result and mutation envelope: `bun test tests/cli/planlink-extract-land.test.ts -t '^control extract-land$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Skip exact-parent authority in extraction; unauthorized candidate reaches effect: `bun test tests/cli/planlink-extract-land.test.ts -t '^plant extract-land$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### advisory-register — W1: register and install Start and Link preview
type: task
priority: 1
labels: mission:planlink
depends-on: extract-commands, extract-cli, start-command, link-preview
existing: (new)
discovered-from: (none)
WHAT: (a) Make both upcoming commands callable from the public package before emitting advice. Covers PL-08 PL-09 F09 F22.
paths: src/planning-command-table.ts src/planning-cli-dispatch.ts README.md tests/cli/planlink-advisory-register.test.ts changelog.d/
plant-parent: src/commands.ts planning [a]
GOAL: Make both upcoming commands callable from the public package before emitting advice.
NATIVE: Non-author boundary recheck at src/commands.ts:9 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planning at src/commands.ts:9; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic descriptor+dispatch+documented command ref; update generated embed only if triggered by these paths, see source producer contract before admitting. Handler stays invisible to users until package/smoke clears; no Link Apply claim.
BEST: Installed binary with bundled template executes both literal argv against native IDs; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Ship help but remove the Link dispatch handler; installed preview returns UNKNOWN_COMMAND. This is the isolated fault a green test must rule out.
OUTPUT: advisory-register-evidence
INPUT: extract-commands/extract-commands-evidence, extract-cli/extract-cli-evidence, start-command/start-command-evidence, link-preview/link-preview-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Installed binary with bundled template executes both literal argv against native IDs: `bun test tests/cli/planlink-advisory-register.test.ts -t '^control advisory-register$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Ship help but remove the Link dispatch handler; installed preview returns UNKNOWN_COMMAND; TARGET: `bun test tests/cli/planlink-advisory-register.test.ts -t '^plant advisory-register$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### create-advice — W1: render exactly once after native readback
type: task
priority: 1
labels: mission:planlink
depends-on: advisory-register, advice-format, producer-events, gate-plane-parity
existing: (new)
discovered-from: (none)
WHAT: (a) Render using only confirmed returned ID and installed command availability. Covers PL-01 PL-09 F09 F15.
paths: extensions/prior-art.ts tests/cli/planlink-create-advice.test.ts changelog.d/
plant-parent: extensions/prior-art.ts parseBrCreates [a]
GOAL: Render using only confirmed returned ID and installed command availability.
NATIVE: Non-author boundary recheck at extensions/prior-art.ts:231 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam parseBrCreates at extensions/prior-art.ts:231; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: One renderer; suppress quiet/robot and unsupported host without pretending an impression. Capture inferred/selected/unanswered distinction and exact current-issue commands; result cannot be inferred from a title. TARGET: Producer emits allowlisted PlanlinkEventV1 {v:1,trackerId,effectRepo,issueId,operationId,stage,at,route,outcome,releaseId,origin}; stage = 'create'|'impression'|'start'|'plan-file'|'link'|'claim'|'build'; include decision:null|{wouldBuild:boolean,sliceEligible:boolean|null,hardFailure:'UNSAFE_WRITE'|'READY_CREATE_VETO'|'CUSTODY_BEFORE_CHECK'|'LOST_TASK'|null} only for applicable protected outcomes with nonnull decision on measured build opportunities. operationId stable across retry or hook/shim duplicate of one logical operation, minted at the owning command boundary and propagated to its result, never generated at census read. stage outcomes: create='created'|'restore'|'dry-run'|'reuse'|'refused'; impression='shown'|'suppressed'; start/link/claim/build='ok'|'refused'|'unknown'; plan-file='durable'|'unknown'. Optional suppression/cancellation is an outcome, not a displayed event. releaseId = installed artifact identifier or null; at = UTC ISO instant; match start/plan-file by the same operationId; cookie expiry and stale start never synthesize success. Retry key = [trackerId,effectRepo,issueId,stage,operationId]; collapse same outcome to earliest at, conflicted outcomes mark partial. The enclosing event scan gives {state:'COMPLETE'|'SOURCE_PARTIAL',reason:string|null,events:PlanlinkEventV1[]} for the request's bounded captured source, not a promise that every native write is observed. Absent events or ambiguous alias never fill coverage with guessed values. TARGET: origin is null or {originRepo,originTrackerId,planPath,planCommit,mission,sourceIssueId,attempt,stationId}; only validated first create with a native discovered-from edge and exact trusted failed-run receipt admits this shape into ConfirmedFailureV1 {failureTrackerId,failureIssueId,origin}. Native edge target must be [originTrackerId,sourceIssueId]; run repo, bead, attempt and failed station must match the original captured pin, not later link or free text. A missing run or mutable/unproven original remains unattributed; no embedded repair claim is trusted. Episode key = [originRepo,mission,sourceIssueId,attempt]; failure key = [failureTrackerId,failureIssueId]; two distinct failure IDs for the same run episode count twice as misses and once as episode. Only the confirmed native release/correction receipt can change repair count.
BEST: Tool call plus real shim result yields one prompt naming the ID, with no native stdout contamination; refusal yields no offer; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Allow both pre-call and result-time emissions; counted displays become two. This is the isolated fault a green test must rule out.
OUTPUT: create-advice-evidence
INPUT: advisory-register/advisory-register-evidence, advice-format/advice-format-evidence, producer-events/producer-events-evidence, gate-plane-parity/gate-plane-parity-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Tool call plus real shim result yields one prompt naming the ID, with no native stdout contamination; refusal yields no offer: `bun test tests/cli/planlink-create-advice.test.ts -t '^control create-advice$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Allow both pre-call and result-time emissions; counted displays become two: `bun test tests/cli/planlink-create-advice.test.ts -t '^plant create-advice$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### grade-projection — W3: compute applicable closure, not whole tracker freshness
type: task
priority: 1
labels: mission:planlink
depends-on: scoped-identity, extract-score
existing: (new)
discovered-from: (none)
WHAT: (a) Canonicalize approved row evidence, slice/acceptance/path dependencies and applicable reviewed policy. Covers PL-02 PL-03 PL-04 F11 F17 F19.
paths: src/planlink-projection.ts tests/cli/planlink-grade-projection.test.ts changelog.d/
plant-parent: src/planning-convert.ts planSliceDigests [a]
GOAL: Canonicalize approved row evidence, slice/acceptance/path dependencies and applicable reviewed policy.
NATIVE: Non-author boundary recheck at src/planning-convert.ts:386 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planSliceDigests at src/planning-convert.ts:386; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Shared applicable section change is a separate causal negative, no AND with historic whole-plan export. Use frozen oracle digest and explicit dependency closure, fail closed on duplicate slug or missing edges. Enumerate approved 1 control/oracle, 2 pinned source, 3 DAG/contracts, 4 fresh restatement, 5 enforcer+negative, 6 coverage matrix, 7 dispositions, 8/J1 station evidence, 9 falsifier/rollback, and J2 atomic paths, J3 end state, J4 seal, J5 successor, J6 freeze/rounds, J7 two-host evidence, J8 skills, J9 gate ladder. Align evidence and scope cases to §3. N/A requires positive independent scope evidence of an absent subclause plus rationale; missing evidence is UNKNOWN. Omitted, unknown or double-counted mandatory row refuses issuance.
BEST: Fifty sibling edits and five hundred unrelated writes preserve grant; changed own required evidence makes it stale; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Hash the full current tracker export; unrelated writes revoke valid eligibility. This is the isolated fault a green test must rule out.
OUTPUT: grade-projection-evidence
INPUT: scoped-identity/scoped-identity-evidence, extract-score/extract-score-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Fifty sibling edits and five hundred unrelated writes preserve grant; changed own required evidence makes it stale; TARGET: `bun test tests/cli/planlink-grade-projection.test.ts -t '^control grade-projection$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Hash the full current tracker export; unrelated writes revoke valid eligibility; TARGET: `bun test tests/cli/planlink-grade-projection.test.ts -t '^plant grade-projection$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Project only the supplied rows and silently omit J9 from an otherwise green exact packet; the independent mandatory-row inventory refuses; TARGET: `bun test tests/cli/planlink-grade-projection.test.ts -t '^plant grade-projection missing row$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### grade-issuer — W3: independently issue a scoped BAR verdict
type: task
priority: 1
labels: mission:planlink
depends-on: grade-projection
existing: (new)
discovered-from: (none)
WHAT: (a) Use the incumbent exact-commit approval authority to publish row-scoped evidence, not claimant text. Covers PL-03 PL-04 F17 F18.
paths: src/planlink-grade-issuer.ts .omp/planlink-grade.v2.schema.json tests/cli/planlink-grade-issuer.test.ts changelog.d/
plant-parent: src/planning-score.ts runPlanningScore [a]
GOAL: Use the incumbent exact-commit approval authority to publish row-scoped evidence, not claimant text.
NATIVE: Non-author boundary recheck at src/planning-score.ts:886 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runPlanningScore at src/planning-score.ts:886; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic schema and emitter; sign-off = native/hosted protected approval bound to issuer/base identity, reviewed digest, scope, applicable rows, times, revocations and oracle bytes. No new authority or key system. For exact-local owners the authorized approver and immutable candidate come from their incumbent consent route. No approved issuer route means HOLD for that repo. Exact BAR approval readback is an additional input to issuance: J-2026-12-18-53 and exact SHA-256 64eabaf7772807a10821f82169cd45aaaaa5adfa3525c7bec50f01008cf737bd, including J1–J9 with J1 folded into row 8. Literal DRAFT header never counts as approval. Lost, narrower or digest-mismatched approval is UNKNOWN, including when the claimant supplies correct evidence bytes.
BEST: Authorized independent approved revision binds evidence and required row decisions; same base identity and unapproved caller cannot mint a usable PASS; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Treat identical evidence hash as proof of reviewer authority; a sealed self-issue falsely verifies. This is the isolated fault a green test must rule out.
OUTPUT: grade-issuer-evidence
INPUT: grade-projection/grade-projection-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Authorized independent approved revision binds evidence and required row decisions; same base identity and unapproved caller cannot mint a usable PASS: `bun test tests/cli/planlink-grade-issuer.test.ts -t '^control grade-issuer$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Treat identical evidence hash as proof of reviewer authority; a sealed self-issue falsely verifies: `bun test tests/cli/planlink-grade-issuer.test.ts -t '^plant grade-issuer$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Treat a digest-mismatched stamp as binding the whole consensus and J-row scope; no usable grade if exact approval is absent; TARGET: `bun test tests/cli/planlink-grade-issuer.test.ts -t '^plant grade-issuer stamp$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### grade-reader — W3: compare incumbent and scoped reader in shadow
type: task
priority: 1
labels: mission:planlink
depends-on: grade-issuer
existing: (new)
discovered-from: (none)
WHAT: (a) Read a separate v2 grade without changing the installed v1 schema and recompute current applicability at use. Covers PL-02 PL-03 PL-04 F11 F17.
paths: src/planlink-grade-reader.ts tests/cli/planlink-grade-reader.test.ts changelog.d/
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
GOAL: Read a separate v2 grade without changing the installed v1 schema and recompute current applicability at use.
NATIVE: Non-author boundary recheck at src/plan-gate.ts:213 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam evaluatePlanGate at src/plan-gate.ts:213; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Reject present but stale, duplicated, unexplained N/A, old scope, wrong base, partial, or unauthorized evidence. Keep historical admission receipt and existing readiness guards. Default advisory is not an enforcement pass. TARGET: Provide a repair projection from the independently authorized reader: {decision:'PASS'|'DENY'|'UNKNOWN',effectRepo,planPath,planCommit,mission,reviewer,reviewReceiptId,oracleSha256}; PASS requires every field, and caller consumes projected typed readback, not a separate persisted grade-reader-evidence file. Unknown identity or stale scope remains UNKNOWN.
BEST: Sealed aggregate-tied cases expose a changed hard BAR row; unconfigured repo retains v1 behavior; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Compare only aggregate counts; the hard-plant swap falsely qualifies. This is the isolated fault a green test must rule out.
OUTPUT: grade-reader-evidence
INPUT: grade-issuer/grade-issuer-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Sealed aggregate-tied cases expose a changed hard BAR row; unconfigured repo retains v1 behavior: `bun test tests/cli/planlink-grade-reader.test.ts -t '^control grade-reader$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Compare only aggregate counts; the hard-plant swap falsely qualifies: `bun test tests/cli/planlink-grade-reader.test.ts -t '^plant grade-reader$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### control-companion — W3: qualify the real companion plan slice
type: task
priority: 1
labels: mission:planlink
depends-on: grade-reader
existing: (new)
discovered-from: (none)
WHAT: (a) Deliver a minimal reviewed companion case through the incumbent authority. Covers PL-02 PL-04 F18.
paths: ROADMAP.md tests/cli/planlink-control-companion.test.ts
plant-parent: ROADMAP.md Roadmap [a]
GOAL: Deliver a minimal reviewed companion case through the incumbent authority.
NATIVE: Non-author boundary recheck at ROADMAP.md:5 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam Roadmap at ROADMAP.md:5; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: No maintenance exemption; run existing approved plan-only lane for the edit and an incumbent approved scope/review for build. Lack of bootstrap receipt holds the attempted build, not creation.
BEST: Real versioned low-risk ROADMAP slice reaches authorized claim/build and an independently isolated stale twin does not; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Borrow a neighbor slice approval; wrong-scope control grants. This is the isolated fault a green test must rule out.
OUTPUT: control-companion-evidence
INPUT: grade-reader/grade-reader-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Real versioned low-risk ROADMAP slice reaches authorized claim/build and an independently isolated stale twin does not: `bun test tests/cli/planlink-control-companion.test.ts -t '^control control-companion$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Borrow a neighbor slice approval; wrong-scope control grants: `bun test tests/cli/planlink-control-companion.test.ts -t '^plant control-companion$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### control-private — W3: ingest separately qualified private-kit evidence
type: task
priority: 1
labels: mission:planlink
depends-on: grade-reader
existing: (new)
discovered-from: (none)
WHAT: (a) Verify the native exact-local receipt from the owning repo, not locally simulated qualifying code. Covers PL-02 PL-04 F19.
paths: src/planlink-control-private.ts tests/cli/planlink-control-private.test.ts changelog.d/
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
GOAL: Verify the native exact-local receipt from the owning repo, not locally simulated qualifying code.
NATIVE: Non-author boundary recheck at src/plan-gate.ts:213 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam evaluatePlanGate at src/plan-gate.ts:213; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Companion item owns receipt check only. §9 owner lane edits, runs and attests the actual private plan control; consume exact digest and standing-authority proof as an external input, not a non-local dependency slug.
BEST: Owner-side plan reader and native claim/build outcome for its comprehensive plan validate in the public join without any private checkout reads; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Accept the companion plan blob for the shared tracker ID; private receipt is no longer required. This is the isolated fault a green test must rule out.
OUTPUT: control-private-evidence
INPUT: grade-reader/grade-reader-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Owner-side plan reader and native claim/build outcome for its comprehensive plan validate in the public join without any private checkout reads; TARGET: `bun test tests/cli/planlink-control-private.test.ts -t '^control control-private$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Accept the companion plan blob for the shared tracker ID; private receipt is no longer required; TARGET: `bun test tests/cli/planlink-control-private.test.ts -t '^plant control-private$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### control-cfs — W3: ingest separately qualified CFS evidence
type: task
priority: 1
labels: mission:planlink
depends-on: grade-reader
existing: (new)
discovered-from: (none)
WHAT: (a) Validate the owning CFS exact-parent route and unchanged neighboring slice digests. Covers PL-02 PL-04 F19 F20.
paths: src/planlink-control-cfs.ts tests/cli/planlink-control-cfs.test.ts changelog.d/
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
GOAL: Validate the owning CFS exact-parent route and unchanged neighboring slice digests.
NATIVE: Non-author boundary recheck at src/plan-gate.ts:213 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam evaluatePlanGate at src/plan-gate.ts:213; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Companion receipt contract only; §9 requires owning CFS native script and approved route, with no private-home test dependency or foreign write in public apply.
BEST: Actual CFS Control receipt reconciles repo/tracker/original approval and the isolated wrong-scope twin; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Treat companion fixture PASS as CFS coverage; omitted CFS release now looks qualified. This is the isolated fault a green test must rule out.
OUTPUT: control-cfs-evidence
INPUT: grade-reader/grade-reader-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Actual CFS Control receipt reconciles repo/tracker/original approval and the isolated wrong-scope twin: `bun test tests/cli/planlink-control-cfs.test.ts -t '^control control-cfs$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Treat companion fixture PASS as CFS coverage; omitted CFS release now looks qualified: `bun test tests/cli/planlink-control-cfs.test.ts -t '^plant control-cfs$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### link-apply — W3: apply a trusted current offer by native conditional update
type: task
priority: 1
labels: mission:planlink
depends-on: link-preview, capture-codec, grade-reader
existing: (new)
discovered-from: (none)
WHAT: (a) Use independently proven native conditional storage for the chosen exact offer, preserving original answer and foreign ref. Covers PL-01 PL-02 PL-09 F06 F15.
paths: src/planning-link.ts tests/cli/planlink-link-apply.test.ts changelog.d/
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
GOAL: Use independently proven native conditional storage for the chosen exact offer, preserving original answer and foreign ref.
NATIVE: Non-author boundary recheck at src/plan-gate.ts:213 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam evaluatePlanGate at src/plan-gate.ts:213; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Link apply is held until native proof is PASS, no substitute described as delivery; revalidate plan-only drift independently of native row timestamp; use a real scoped child if explicitly selected or return PLAN_SCOPE_CONFLICT.
BEST: One of two same-version authorized offers wins and one loses; HOLD and preview leave bytes unchanged; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Remove version comparison; both competing values commit. This is the isolated fault a green test must rule out.
OUTPUT: link-apply-evidence
INPUT: link-preview/link-preview-evidence, capture-codec/capture-codec-evidence, grade-reader/grade-reader-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: One of two same-version authorized offers wins and one loses; HOLD and preview leave bytes unchanged; TARGET: `bun test tests/cli/planlink-link-apply.test.ts -t '^control link-apply$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Remove version comparison; both competing values commit: `bun test tests/cli/planlink-link-apply.test.ts -t '^plant link-apply$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### link-register — W3: expose Link apply through actual installed dispatch
type: task
priority: 1
labels: mission:planlink
depends-on: link-apply, advisory-register
existing: (new)
discovered-from: (none)
WHAT: (a) Publish the same Link command syntax and conditional authority in descriptor, handler and README. Covers PL-08 PL-09 F06.
paths: src/planning-command-table.ts src/planning-cli-dispatch.ts README.md tests/cli/planlink-link-register.test.ts changelog.d/
plant-parent: src/cli.ts planning [a]
GOAL: Publish the same Link command syntax and conditional authority in descriptor, handler and README.
NATIVE: Non-author boundary recheck at src/cli.ts:108 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planning at src/cli.ts:108; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic descriptor, dispatch and CLI documentation; safe diagnostics without unqualified mutation. No claim of native immutability. On HOLD build/ship only preview and report UNKNOWN original; skip Apply handler and help/offer options. After independently verified native PASS and versioned authorization, register Apply and require current evidence again at dispatch. A near-miss with stale PASS cannot mutate.
BEST: Installed Link with exact offer runs real CAS or yields storage HOLD without touching prior bytes; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Ignore storage HOLD in dispatch; installed caller mutates an unqualified row. This is the isolated fault a green test must rule out.
OUTPUT: link-register-evidence
INPUT: link-apply/link-apply-evidence, advisory-register/advisory-register-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: HOLD registers only preview and no Apply verb or help option, with no native changes; a separately approved native PASS exposes and executes exact CAS; TARGET: `bun test tests/cli/planlink-link-register.test.ts -t '^control link-register$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Register the Apply branch on HOLD; actual installed help or argv exposes unauthorized Apply even if a second guard blocks mutation; TARGET: `bun test tests/cli/planlink-link-register.test.ts -t '^plant link-register$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-convert — Cover the convert writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events, extract-convert
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible ID mutation. Covers PL-01 PL-05 PL-06 F15 F16.
paths: src/planning-native-create.ts tests/cli/planlink-writer-convert.test.ts changelog.d/
plant-parent: src/planning-convert.ts runBrCommand [a]
GOAL: Use one native transport and audit the concrete consumer-visible ID mutation.
NATIVE: Non-author boundary recheck at src/planning-convert.ts:705 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runBrCommand at src/planning-convert.ts:705; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: Synthetic epic and plan item recorded exactly once with original stable refs; dry-run creates no live impressions; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Omit just synthetic epic from observed writer calls; independent native reconciliation sees the missing ID. This is the isolated fault a green test must rule out.
OUTPUT: writer-convert-evidence
INPUT: producer-events/producer-events-evidence, extract-convert/extract-convert-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Synthetic epic and plan item recorded exactly once with original stable refs; dry-run creates no live impressions; TARGET: `bun test tests/cli/planlink-writer-convert.test.ts -t '^control writer-convert$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Omit just synthetic epic from observed writer calls; independent native reconciliation sees the missing ID: `bun test tests/cli/planlink-writer-convert.test.ts -t '^plant writer-convert$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-intake — Cover the intake writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible ID mutation. Covers PL-01 PL-05 PL-06 F15 F16.
paths: src/intake-verb.ts tests/cli/planlink-writer-intake.test.ts changelog.d/
plant-parent: src/intake-verb.ts runIntakeVerb [a]
GOAL: Use one native transport and audit the concrete consumer-visible ID mutation.
NATIVE: Non-author boundary recheck at src/intake-verb.ts:126 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runIntakeVerb at src/intake-verb.ts:126; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: Forced create and reuse with an explicit isolated DB yield one confirmed ID and no second insertion; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Lose the returned ID on the create branch; native readback and audit diverge. This is the isolated fault a green test must rule out.
OUTPUT: writer-intake-evidence
INPUT: producer-events/producer-events-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Forced create and reuse with an explicit isolated DB yield one confirmed ID and no second insertion: `bun test tests/cli/planlink-writer-intake.test.ts -t '^control writer-intake$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Lose the returned ID on the create branch; native readback and audit diverge: `bun test tests/cli/planlink-writer-intake.test.ts -t '^plant writer-intake$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-verify — Cover the verify writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events, extract-verify
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible ID mutation. Covers PL-01 PL-05 PL-06 F15 F16.
paths: src/verify-native-child.ts tests/cli/planlink-writer-verify.test.ts changelog.d/
plant-parent: src/verify.ts verifyBead [a]
GOAL: Use one native transport and audit the concrete consumer-visible ID mutation.
NATIVE: Non-author boundary recheck at src/verify.ts:1245 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam verifyBead at src/verify.ts:1245; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: Retry after deferred child insert reuses one exact child, parent ref resolves and no extra impression appears; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Blindly insert again after missing parent ack; native child count becomes two. This is the isolated fault a green test must rule out.
OUTPUT: writer-verify-evidence
INPUT: producer-events/producer-events-evidence, extract-verify/extract-verify-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Retry after deferred child insert reuses one exact child, parent ref resolves and no extra impression appears: `bun test tests/cli/planlink-writer-verify.test.ts -t '^control writer-verify$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Blindly insert again after missing parent ack; native child count becomes two: `bun test tests/cli/planlink-writer-verify.test.ts -t '^plant writer-verify$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-lessons — Cover the lessons writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events, extract-lessons
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible ID mutation. Covers PL-01 PL-05 PL-06 F15 F16.
paths: src/fleet-lesson-native.ts tests/cli/planlink-writer-lessons.test.ts changelog.d/
plant-parent: src/fleet-lessons.ts verifiedBead [a]
GOAL: Use one native transport and audit the concrete consumer-visible ID mutation.
NATIVE: Non-author boundary recheck at src/fleet-lessons.ts:715 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam verifiedBead at src/fleet-lessons.ts:715; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: Class and intake branches reuse both stable existing native references without double-counting; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Drop only class metadata; class route fails independent native readback. This is the isolated fault a green test must rule out.
OUTPUT: writer-lessons-evidence
INPUT: producer-events/producer-events-evidence, extract-lessons/extract-lessons-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Class and intake branches reuse both stable existing native references without double-counting: `bun test tests/cli/planlink-writer-lessons.test.ts -t '^control writer-lessons$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Drop only class metadata; class route fails independent native readback; TARGET: `bun test tests/cli/planlink-writer-lessons.test.ts -t '^plant writer-lessons$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-loop — Cover the loop writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible ID mutation. Covers PL-01 PL-05 PL-06 F15 F16.
paths: src/loop-close.ts tests/cli/planlink-writer-loop.test.ts changelog.d/
plant-parent: src/loop-close.ts runLoopClose [a]
GOAL: Use one native transport and audit the concrete consumer-visible ID mutation.
NATIVE: Non-author boundary recheck at src/loop-close.ts:443 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runLoopClose at src/loop-close.ts:443; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: First capture and retry preserve one native ID, including old advisory duplicate result; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Retry not-duplicate after original save; the isolated native census observes an extra issue. This is the isolated fault a green test must rule out.
OUTPUT: writer-loop-evidence
INPUT: producer-events/producer-events-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: First capture and retry preserve one native ID, including old advisory duplicate result: `bun test tests/cli/planlink-writer-loop.test.ts -t '^control writer-loop$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Retry not-duplicate after original save; the isolated native census observes an extra issue: `bun test tests/cli/planlink-writer-loop.test.ts -t '^plant writer-loop$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-place — Cover the place writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible emitted command. Covers PL-01 PL-05 PL-06 F15 F16.
paths: scripts/beads_place.py tests/cli/planlink-writer-place.test.ts changelog.d/
plant-parent: scripts/beads_place.py main [a]
GOAL: Use one native transport and audit the concrete consumer-visible emitted command.
NATIVE: Non-author boundary recheck at scripts/beads_place.py:161 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam main at scripts/beads_place.py:161; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: Preview writes zero; execution of its exact suggested command reaches the intended tracker and emits one impression; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Bind suggested command to wrong tracker; target readback does not find expected ID. This is the isolated fault a green test must rule out.
OUTPUT: writer-place-evidence
INPUT: producer-events/producer-events-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Preview writes zero; execution of its exact suggested command reaches the intended tracker and emits one impression: `bun test tests/cli/planlink-writer-place.test.ts -t '^control writer-place$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Bind suggested command to wrong tracker; target readback does not find expected ID: `bun test tests/cli/planlink-writer-place.test.ts -t '^plant writer-place$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-repair — Cover the repair writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible ID mutation. Covers PL-01 PL-05 PL-06 F15 F16.
paths: scripts/agent-fix-beads.sh tests/cli/planlink-writer-repair.test.ts changelog.d/
plant-parent: scripts/agent-fix-beads.sh create [a]
GOAL: Use one native transport and audit the concrete consumer-visible ID mutation.
NATIVE: Non-author boundary recheck at scripts/agent-fix-beads.sh:16 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam create at scripts/agent-fix-beads.sh:16; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: A real isolated silent insert returns exact ID only and preserves issue URL reference; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Write advisory text to stdout; the downstream ID parser reports invalid bytes. This is the isolated fault a green test must rule out.
OUTPUT: writer-repair-evidence
INPUT: producer-events/producer-events-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: A real isolated silent insert returns exact ID only and preserves issue URL reference; TARGET: `bun test tests/cli/planlink-writer-repair.test.ts -t '^control writer-repair$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Write advisory text to stdout; the downstream ID parser reports invalid bytes: `bun test tests/cli/planlink-writer-repair.test.ts -t '^plant writer-repair$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-tsv — Cover the tsv writer route
type: task
priority: 1
labels: mission:planlink
depends-on: producer-events
existing: (new)
discovered-from: (none)
WHAT: (a) Use one native transport and audit the concrete consumer-visible ID mutation. Covers PL-01 PL-05 PL-06 F15 F16.
paths: scripts/file-plan-beads.ts tests/cli/planlink-writer-tsv.test.ts changelog.d/
plant-parent: scripts/file-plan-beads.ts create [a]
GOAL: Use one native transport and audit the concrete consumer-visible ID mutation.
NATIVE: Non-author boundary recheck at scripts/file-plan-beads.ts:3 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam create at scripts/file-plan-beads.ts:3; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep all existing route flags and trusted inputs. Test using a fresh native tracker; no live execution, mailbox write or external issue mutation. The independent ID enumeration, not producer telemetry, is the oracle. TARGET: Each successful route returns a writer evidence receipt {v:1,route,trackerId,effectRepo,issueId,operationId,outcome:'created'|'reuse'|'restore'|'dry-run',at,releaseId:string|null}; use producer-events operationId, one exact native ID after readback, and no observation when a preview writes nothing. Only created enters adoption; retain noncreated receipts solely as provenance. Route names follow the item slug except writer-place = place-exec.
BEST: Resume after native insert finds plan:key and preserves foreign ref and unknown/confirmed original per capability; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Overwrite the opaque external reference on TSV resume; native restore diverges. This is the isolated fault a green test must rule out.
OUTPUT: writer-tsv-evidence
INPUT: producer-events/producer-events-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Resume after native insert finds plan:key and preserves foreign ref and unknown/confirmed original per capability: `bun test tests/cli/planlink-writer-tsv.test.ts -t '^control writer-tsv$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Overwrite the opaque external reference on TSV resume; native restore diverges: `bun test tests/cli/planlink-writer-tsv.test.ts -t '^plant writer-tsv$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### writer-reconcile — W4: join independently observed writer and native IDs
type: task
priority: 1
labels: mission:planlink
depends-on: writer-convert, writer-intake, writer-verify, writer-lessons, writer-loop, writer-place, writer-repair, writer-tsv, create-advice
existing: (new)
discovered-from: (none)
WHAT: (a) Do not mistake observed process success for complete writer coverage. Covers PL-05 PL-06 F07 F08 F15.
paths: src/planlink-writer-reconcile.ts tests/cli/planlink-writer-reconcile.test.ts changelog.d/
plant-parent: src/intake-verb.ts runIntakeVerb [a]
GOAL: Do not mistake observed process success for complete writer coverage.
NATIVE: Native issue array shape at src/planning-convert.ts:726–755; bounded gate event writer at extensions/gate-events.ts:236–242; PipelineLedger source identity at src/bead-pipeline.ts:178–203 (pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Read native tracker rows, normalized producer-events records, and exact trusted pipeline run ledgers; no Board wake inference.
DECISION: Separate route-not-registered from unobserved external ID in evidence and test as separate cases. Keep restore and dry-run provenance out of adoption counts. TARGET: Inventory producer executes resolved native br 0.7.6 once per distinct configured tracker, explicit database and argv list --all --deferred --limit 0 --no-auto-import --no-auto-flush --json. Use kitlib bounded subprocess: 15 seconds, 64 MiB output max, 100,000 issues max. Require rc 0, no timeout or truncation and native envelope {issues,total,limit:0,offset:0,has_more:false}, nonnegative safe integer total equal to issues.length, nonempty IDs, UTC createdAt from created_at, allowed issue types; a compatibility bare array has no completeness attestation and is SOURCE_PARTIAL even when its known rows parse. duplicate identity or malformed row makes the source partial. Do not invoke br offset on a moving database. After this one capture, normalize and sort by issueId in ASCII lexical order, materialize manifest before handing off any pages, and chunk by 256 (test chunk size 1). Native row payload contains no title/description/acceptance. Each source emits exactly one manifest independently of delivered chunks: Manifest = {trackerId, snapshotId, totalRows, pageSize, pageCount, idsDigest, pageDigests:string[]}; Page = {trackerId, snapshotId, index, nextIndex, rows}; indices zero-based, nextIndex = index + 1 except final null. Page count = max(1, ceil(totalRows / pageSize)); all nonfinal pages full, last has exact remainder; totalRows=0 means one actual empty page index 0 with null nextIndex; absent page is never an empty page. idsDigest is SHA-256 of the UTF-8 compact JSON array of issueId strings in manifest order (no trailing LF); pageDigests[index] uses the same canonical key order for normalized full page rows, allowing a surviving chunk to be validated even if a neighbor is missing; snapshotId is a fresh capture ID from the caller; no reuse across reads. Sum, ordered IDs/digest, per-index digest, consecutive chain and equal tracker/snapshot scope must all match. A corrupt page contributes no known rows; verified remaining pages can still contribute lower bounds. Timestamps and source errors travel in envelope metadata, not snapshot identity. Missing/corrupt manifest, timeout, rival version, missing index, duplicate row, malformed body or digest mismatch yields SOURCE_PARTIAL with known valid counts clearly lower bounds, null denominator/rates, and a named reason. Compare only validated page rows, do not invent placeholder misses for an absent page. TARGET: RepairConfirmationV1 = {v:1,originRepo,mission,sourceIssueId,attempt,stationId,amendmentCommit,oracleSha256,reviewer,reviewReceiptId,candidateReplay:'PASS'}; scope matches origin; trust only a confirmed verifier/owned native verify readback from a previously completed correction, not a writer event, later link or claimant-supplied digest. Repairs key = [originRepo,mission,sourceIssueId,attempt,stationId,amendmentCommit] (same receipt repeated adds zero). Caller supplies validated previous confirmations explicitly; this is not a dependency on the currently unbuilt miss-repair item or a new persistent store. TARGET: Export collectWriterReconcile(request,readers): Promise<WriterReconcileV1>; request = {window:{from,to,asOf},trackers:[{trackerId,dbPath}],allowedEffectRepos:string[],registeredRoutes:Route[],expectedRoutes:Route[],eventPath:string,runReceiptRoot:string}; readers = {native(argv):bounded subprocess result,eventScan(path,window):verified envelope,failedRun(root,origin):verified exact failed ledger or null,previousRepairs(window):verified previous confirmations[]}. CLI binds native/event/run inputs, test injects sources from owned scratch. Output adds previousRepairs:RepairConfirmationV1[] from the verified previous readback. unregisteredRoutes = expected minus registered independent of native counts; unobservedNativeKeys are valid rows with no confirmed receipt/first event after excluding explicit restore/dry-run/reuse. In control one managed create matches, independent uninstrumented native q is the unknown second ID; plant drops just managed receipt and matching writer event while retaining the native managed row, giving two unknown keys. A proof label names this in-memory contract, not nine disk files; writer receipts and create-advice events are observed normalized rows of the configured producer stream, using eventScan rather than each route emitting an extra file. TARGET: Manifest, Page, NativeRow, PlanlinkEventV1, ConfirmedFailureV1, RepairConfirmationV1 and WriterReconcileV1 are proposed exported types in src/planlink-writer-reconcile.ts for this interface, and only CensusV1/buildCensus are exported by src/planlink-census.ts. Producer-events owns writing PlanlinkEventV1 bytes, not this join. The pure join imports type-only, no br, Board, storage or event adapter. The parent decodeNativeList is a witness only: writer reconcile parses the raw paginated JSON envelope itself to retain created_at and strip text. Pass allowed issue types through unchanged; unlisted type is BAD_NATIVE_ROW/partial. SourceReason = 'SOURCE_UNBOUND'|'NATIVE_READ_FAILED'|'BAD_NATIVE_ENVELOPE'|'BAD_NATIVE_ROW'|'BAD_MANIFEST'|'MISSING_PAGE'|'BAD_PAGE'|'DUPLICATE_NATIVE_ID'|'EVENT_SCAN_PARTIAL'|'CONFLICTED_EVENT'|'UNREGISTERED_ROUTE'|'UNOBSERVED_NATIVE_ID'|'UNMATCHED_EVENT'|'BAD_ORIGIN'|'BAD_REPAIR'; collect unique applicable codes in ASCII order, no overwrite or precedence. SOURCE_PARTIAL iff any code applies; all valid retained counts are lower bounds; exact denominators null. TARGET: Hash page rows as compact JSON array of objects with fields inserted in this exact order: issueId, createdAt, issueType, effectRepo, firstRoute, preexisting; no repr/whitespace/trailing LF. Normalize fields before chunking so hashing and reducer consume the same bytes. Source SnapshotId is a fresh UUIDv4 per collect call's tracker read, not derived from IDs; snapshots are request-local, receiving version/UUID disagreement or wrong scope is BAD_PAGE. TARGET: No CLI is owned here. Native relative argv derives from request explicit absolute resolved native executable and DB: readers.native(argv: string[]) => Promise<{rc:number|null,stdout:string,timed_out:boolean,truncated:boolean}>. TARGET: Runtime adapter calls run from src/kitlib/run.ts with supplied 15s/64MiB bounds; reads receive explicit dbPath plus the listed native argv. Take optional test chunkSize integer 1..256 default 256 from request; request per tracker includes stable configured trackerId and physical DB path, dedupe canonical realpath plus dev/inode before capture, reject conflicting mapping. Canonical repo IDs are already provided by authorized caller config (canonical remote project identity), and exact string membership is required, not inferred. Native input mapping needs only id, created_at, issue_type; valid ISO with offset containing time converts to millisecond UTC ISO, or BAD_NATIVE_ROW; allowed lowercase type enum is the NativeRow set above, otherwise BAD_NATIVE_ROW. Duplicate literal id within one physical source, including across pages of one manifest, is DUPLICATE_NATIVE_ID; same ID across separate trackers is independent. Persist no source file here. TARGET: Request fields additionally `nativeBr` absolute verified executable (existing resolveRealBr), `chunkSize?` global 1..256; invalid value returns SOURCE_PARTIAL BAD_NATIVE_ENVELOPE without reads. For each deduplicated tracker invoke exact argv [nativeBr,'--db',dbPath,'list','--all','--deferred','--limit','0','--no-auto-import','--no-auto-flush','--json']. Trusted caller resolves symlink, verifies real DB file, groups physical aliases by dev/inode, rejects one tracker key bound to different DB and passes unique bindings; no stat/read seam inside reducer, duplicate trackerId request -> SOURCE_UNBOUND. Missing page/bad digest are receiving reducer/transport faults (including offline replay), not claimed a native partial page bug; native producer itself always returns the entire set from one read or a typed partial source. `reasonCodes: SourceReason[]` and primary `reason:SourceReason|null` go directly on each sources element and eventScan element; prior string reason fields mean this enum, not arbitrary text.
TARGET: Add reasonCodes:SourceReason[] to each source and eventScan; reason is primary = first sorted code or null. Native nonzero or timeout/truncated -> NATIVE_READ_FAILED, shape/pagination total -> BAD_NATIVE_ENVELOPE, malformed input row -> BAD_NATIVE_ROW. BAD_MANIFEST/MISSING_PAGE/BAD_PAGE are join classifications on received chunks; propagate preexisting source reason. Native discovered-from is an optional read via readers.originEdge(trackerId,issueId): Promise<null|{targetTrackerId,targetIssueId}>; implementation binds native br dep list ID --type discovered-from --json, independent of br list. Call only for candidate first-created rows with nonnull origin; exactly one matching edge or BAD_ORIGIN. Read bounded native ledger via readers.failedRun(root,origin): Promise<null|{repo,trackerId,bead,attempt,stationId,state:'FAILED'|'BLOCKED',approvedPin:{planPath,planCommit,mission}}> with resolved actual owner run evidence (default evidence root from installed caller); exact match to event's proposed origin fields, never derive a plan pin from failing text or proposed later link. Descriptor for source actual fail reason selected by owner mapping from its pinned run state; absent proof is unattributed. previousRepairs supplies only previously verified owner evidence through callback; shape, exact matching origin episode/station and independently confirmed review ID, original oracle digest and candidate replay PASS required, unresolved gives BAD_REPAIR; no code to accept a bare hash.
TARGET: A validated event is allowlisted V1, known stage/outcome, normalized UTC, route and effectRepo in explicitly configured sets with a captured stable operationId. Exact [trackerId,issueId] match to decoded native ID independently binds it; first create uses earliest at among validated stage=create/outcome=created with matching installed writer evidence, coalesce identical retry key, at-ties with conflicting route/repo become CONFLICTED_EVENT and unresolved. No ID joined from dry-run/refused. Only create/restore marks preexisting (also exclude create/reuse from counting created, but on its own does not set preexisting); native rows with no validated created/restore receipt are unobserved in-window. Native capture remains whole bounded tracker; window filters observation events at from inclusive/to exclusive and row cohort by createdAt, with standalone confirmed earlier events used solely for first provenance, not metric counting. All stage=build rows carry decision or EVENT_SCAN_PARTIAL; optional decision on claim allowed for recorded failure, otherwise null (non-build cannot mint would-build eligibility).
TARGET: NativeRow = {issueId, createdAt, issueType: 'task'|'feature'|'bug'|'epic'|'chore', effectRepo: canonicalRepoId|null, firstRoute: Route|null, preexisting: boolean}. trackerId comes from the enclosing source bound to the resolved native tracker; same canonical tracker aliases are enumerated once. effectRepo/firstRoute come from the first validated create event matched to native issue identity, never source_repo or tracker path; null on conflict or absence. Native key = [trackerId,issueId]. Route = 'convert'|'intake'|'verify'|'lessons'|'loop'|'place-exec'|'repair'|'tsv'|'managed-create'|'quick'|'bulk'; no event for placement preview, dry-run, foreign raw, restore or reuse. preexisting only with explicit import/restore evidence, never inferred from no event.
TARGET: Producer emits allowlisted PlanlinkEventV1 {v:1,trackerId,effectRepo,issueId,operationId,stage,at,route,outcome,releaseId,origin}; stage = 'create'|'impression'|'start'|'plan-file'|'link'|'claim'|'build'; include decision:null|{wouldBuild:boolean,sliceEligible:boolean|null,hardFailure:'UNSAFE_WRITE'|'READY_CREATE_VETO'|'CUSTODY_BEFORE_CHECK'|'LOST_TASK'|null} only for applicable protected outcomes with nonnull decision on measured build opportunities. operationId stable across retry or hook/shim duplicate of one logical operation, minted at the owning command boundary and propagated to its result, never generated at census read. stage outcomes: create='created'|'restore'|'dry-run'|'reuse'|'refused'; impression='shown'|'suppressed'; start/link/claim/build='ok'|'refused'|'unknown'; plan-file='durable'|'unknown'. Optional suppression/cancellation is an outcome, not a displayed event. releaseId = installed artifact identifier or null; at = UTC ISO instant; match start/plan-file by the same operationId; cookie expiry and stale start never synthesize success. Retry key = [trackerId,effectRepo,issueId,stage,operationId]; collapse same outcome to earliest at, conflicted outcomes mark partial. The enclosing event scan gives {state:'COMPLETE'|'SOURCE_PARTIAL',reason:string|null,events:PlanlinkEventV1[]} for the request's bounded captured source, not a promise that every native write is observed. Absent events or ambiguous alias never fill coverage with guessed values.
TARGET: origin is null or {originRepo,originTrackerId,planPath,planCommit,mission,sourceIssueId,attempt,stationId}; only validated first create with a native discovered-from edge and exact trusted failed-run receipt admits this shape into ConfirmedFailureV1 {failureTrackerId,failureIssueId,origin}. Native edge target must be [originTrackerId,sourceIssueId]; run repo, bead, attempt and failed station must match the original captured pin, not later link or free text. A missing run or mutable/unproven original remains unattributed; no embedded repair claim is trusted. Episode key = [originRepo,mission,sourceIssueId,attempt]; failure key = [failureTrackerId,failureIssueId]; two distinct failure IDs for the same run episode count twice as misses and once as episode. Only the confirmed native release/correction receipt can change repair count.
TARGET: Export WriterReconcileV1 = {v:1,window:{from,to,asOf},sources:[{trackerId,manifest:Manifest|null,pages:Page[],state:'COMPLETE'|'SOURCE_PARTIAL',reason:string|null}],eventScan:{state,reason,events},confirmedFailures:ConfirmedFailureV1[],previousRepairs:RepairConfirmationV1[],unobservedNativeKeys:[trackerId,issueId][],unregisteredRoutes:Route[]}. Window argument and trusted configured tracker/effect-repo mapping supplied by the caller. Source path is explicit for both native DB and configured producer event/run receipt, never private HOME discovery. In-memory handoff to audit-join; do not persist a new ledger or precompute joined census/rates. Compare each route's independent exact native readback to its versioned writer receipts; unknown native ID and missing registered route are different lists. First actions: implement the bounded native snapshot normalizer, emit manifest/chunks and join receipts, then replay isolated native fixtures with one missing receipt.
BEST: Supported calls reconcile independently enumerated native IDs and unseen native q stays UNKNOWN; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness. ORACLE files are examiner evidence beside the versioned plan; no runtime import or requirement to retrieve them on parent. The explicitly described isolated fixture and expected native/typed difference above are the runtime oracle. Apply product behavior only in listed paths.
WHY: Disable one writer observation while native persists; gap counter must not stay zero. This is the isolated fault a green test must rule out.
OUTPUT: writer-reconcile-evidence
INPUT: writer-convert/writer-convert-evidence, writer-intake/writer-intake-evidence, writer-verify/writer-verify-evidence, writer-lessons/writer-lessons-evidence, writer-loop/writer-loop-evidence, writer-place/writer-place-evidence, writer-repair/writer-repair-evidence, writer-tsv/writer-tsv-evidence, create-advice/create-advice-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Supported calls reconcile independently enumerated native IDs and unseen native q stays UNKNOWN: `bun test tests/cli/planlink-writer-reconcile.test.ts -t '^control writer-reconcile$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Disable one writer observation while native persists; gap counter must not stay zero: `bun test tests/cli/planlink-writer-reconcile.test.ts -t '^plant writer-reconcile$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### audit-join — W4: derive disclosure-safe counts and missed plan obligations
type: task
priority: 1
labels: mission:planlink
depends-on: writer-reconcile
existing: (new)
discovered-from: (none)
WHAT: (a) Join per-effect-repo native IDs, per-invocation events and causal failure episodes. Covers PL-05 PL-06 F07 F08 F12.
paths: src/planlink-census.ts tests/cli/planlink-audit-join.test.ts changelog.d/
plant-parent: src/planning-convert.ts decodeNativeList [a]
GOAL: Join per-effect-repo native IDs, per-invocation events and causal failure episodes.
NATIVE: Native inventory decoder src/planning-convert.ts:726–755, gate event writer extensions/gate-events.ts:236–242, and run identity src/bead-pipeline.ts:178–203 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Build a pure reduction over WriterReconcileV1; no tracker/network read in the join and no Board event source. The inventory source consumes br list, and producer event rows/causal runs come from the writer reconciliation adapter.
DECISION: Unknown rows and stale scopes stay explicit. No action at 24h censor, successful latency and all explicit starts are separate metrics. Planned recovery does not erase a new failure-born ID. Use independently confirmed native IDs for the opportunity denominator and deduplicate retries per observation key. Historical §1 is 169 + 31 = 200 normalized refusal events, not 200 distinct issues; no success or uptake denominator may use gate event counts alone. TARGET: Inventory producer executes resolved native br 0.7.6 once per distinct configured tracker, explicit database and argv list --all --deferred --limit 0 --no-auto-import --no-auto-flush --json. Use kitlib bounded subprocess: 15 seconds, 64 MiB output max, 100,000 issues max. Require rc 0, no timeout or truncation and native envelope {issues,total,limit:0,offset:0,has_more:false}, nonnegative safe integer total equal to issues.length, nonempty IDs, UTC createdAt from created_at, allowed issue types; a compatibility bare array has no completeness attestation and is SOURCE_PARTIAL even when its known rows parse. duplicate identity or malformed row makes the source partial. Do not invoke br offset on a moving database. After this one capture, normalize and sort by issueId in ASCII lexical order, materialize manifest before handing off any pages, and chunk by 256 (test chunk size 1). Native row payload contains no title/description/acceptance. Each source emits exactly one manifest independently of delivered chunks: Manifest = {trackerId, snapshotId, totalRows, pageSize, pageCount, idsDigest, pageDigests:string[]}; Page = {trackerId, snapshotId, index, nextIndex, rows}; indices zero-based, nextIndex = index + 1 except final null. Page count = max(1, ceil(totalRows / pageSize)); all nonfinal pages full, last has exact remainder; totalRows=0 means one actual empty page index 0 with null nextIndex; absent page is never an empty page. idsDigest is SHA-256 of the UTF-8 compact JSON array of issueId strings in manifest order (no trailing LF); pageDigests[index] uses the same canonical key order for normalized full page rows, allowing a surviving chunk to be validated even if a neighbor is missing; snapshotId is a fresh capture ID from the caller; no reuse across reads. Sum, ordered IDs/digest, per-index digest, consecutive chain and equal tracker/snapshot scope must all match. A corrupt page contributes no known rows; verified remaining pages can still contribute lower bounds. Timestamps and source errors travel in envelope metadata, not snapshot identity. Missing/corrupt manifest, timeout, rival version, missing index, duplicate row, malformed body or digest mismatch yields SOURCE_PARTIAL with known valid counts clearly lower bounds, null denominator/rates, and a named reason. Compare only validated page rows, do not invent placeholder misses for an absent page. TARGET: RepairConfirmationV1 = {v:1,originRepo,mission,sourceIssueId,attempt,stationId,amendmentCommit,oracleSha256,reviewer,reviewReceiptId,candidateReplay:'PASS'}; scope matches origin; trust only a confirmed verifier/owned native verify readback from a previously completed correction, not a writer event, later link or claimant-supplied digest. Repairs key = [originRepo,mission,sourceIssueId,attempt,stationId,amendmentCommit] (same receipt repeated adds zero). Caller supplies validated previous confirmations explicitly; this is not a dependency on the currently unbuilt miss-repair item or a new persistent store. TARGET: WriterReconcileV1 also carries previousRepairs:RepairConfirmationV1[]. Derive firstFileWithin60s iff same operationId has durable file at or after start and <=60s; count all in-window start attempts, refusals/errors included, and nearest-rank p95 only of successful durations. For would-build counts, one opportunity per [trackerId,issueId,effectRepo,releaseId] per UTC window among independently read-back issues with a build decision (wouldBuild=true), use last observed would-build decision by timestamp per [trackerId,issueId,effectRepo,releaseId] ignoring route retries; assign it to the decision route and count only one in summed route totals. Equal-time conflict or missing sliceEligible makes that cohort partial. EligibleNativeIds are first created in window and read back natively, not event volume. Count each hard-failure key even if its final retry passed; any independently evidenced hard failure refuses promotion. Count one repair only from prior verified confirmation on matching original station, not mere change in link. Historical 200 events are not an input. Warehouse/Board/author review bytes are not runtime fixture dependencies. TARGET: Manifest, Page, NativeRow, PlanlinkEventV1, ConfirmedFailureV1, RepairConfirmationV1 and WriterReconcileV1 are proposed exported types in src/planlink-writer-reconcile.ts for this interface, and only CensusV1/buildCensus are exported by src/planlink-census.ts. Producer-events owns writing PlanlinkEventV1 bytes, not this join. The pure join imports type-only, no br, Board, storage or event adapter. The parent decodeNativeList is a witness only: writer reconcile parses the raw paginated JSON envelope itself to retain created_at and strip text. Pass allowed issue types through unchanged; unlisted type is BAD_NATIVE_ROW/partial. SourceReason = 'SOURCE_UNBOUND'|'NATIVE_READ_FAILED'|'BAD_NATIVE_ENVELOPE'|'BAD_NATIVE_ROW'|'BAD_MANIFEST'|'MISSING_PAGE'|'BAD_PAGE'|'DUPLICATE_NATIVE_ID'|'EVENT_SCAN_PARTIAL'|'CONFLICTED_EVENT'|'UNREGISTERED_ROUTE'|'UNOBSERVED_NATIVE_ID'|'UNMATCHED_EVENT'|'BAD_ORIGIN'|'BAD_REPAIR'; collect unique applicable codes in ASCII order, no overwrite or precedence. SOURCE_PARTIAL iff any code applies; all valid retained counts are lower bounds; exact denominators null. TARGET: One global opportunity key [trackerId,issueId,effectRepo,releaseId] and last in-window relevant build event determine cohort membership; route is a group label, not a key member. Independently read-back = a validated native row under the manifest. A row may be present yet be unobserved; unresolved IDs (missing/mismatched create evidence) increment unknownIssueIds once by native key, in effectRepo=null unless a verified effect owner exists. Unmatched events add UNMATCHED_EVENT but never a native ID. Unregistered routes add UNREGISTERED_ROUTE and no fake IDs. Propagate partial global sources to known repo partitions when attribution cannot bound the loss. Failure counts and pendingMisses belong to originRepo, not eventual filer; unknown origin remains null partition. Confirmed failures must match a retained native failure row and immutable origin type; repairs must match an existing confirmed episode plus station, otherwise BAD_REPAIR; authority validates provenance upstream, pure join checks keys and rejects contradictory shape, not authenticate arbitrary bytes. Dedupe start attempts by logical retry key, then start→first durable plan-file same operationId; nearest-rank p95 of successful durations only. Count one first shown impression per native issue/repo with no explicit start/link in 24h as censored at asOf>=shown+24h; do not censor an attempted action as no action. eligibleBuilds counts known would-build; qualifiedBuilds is the subset with sliceEligible=true; hard failure is separately a veto. Group routeCounts by [route,releaseId] with ASCII sort; null release becomes its own unknown group, never merged with an installed release. Synthetic controls hand-construct manifest/page literals with independently expected digests using JSON encoding of ordered fixture IDs, then feed the exact same valid capture to buildCensus before and after dropping page index 1. The pure join test need not invoke the native collector, which has its own isolated native check. TARGET: Hash page rows as compact JSON array of objects with fields inserted in this exact order: issueId, createdAt, issueType, effectRepo, firstRoute, preexisting; no repr/whitespace/trailing LF. Normalize fields before chunking so hashing and reducer consume the same bytes. Source SnapshotId is a fresh UUIDv4 per collect call's tracker read, not derived from IDs; snapshots are request-local, receiving version/UUID disagreement or wrong scope is BAD_PAGE. TARGET: Page rows already contain checked attribution from the producer. Do not reassign them from event text; a disagreeing create event makes that key CONFLICTED_EVENT and unknown. For each validated native key, count only joined shown/start/build events; unmatched events add UNMATCHED_EVENT and no observation counters. Source-level loss (missing page, bad manifest, unbound event read or unknown route scope) globally makes all requested partitions partial, null eligibleNativeIds/eligibleBuilds/qualifiedBuilds, and retains known counts; localized key conflicts mark only affected partition including null attribution. Supplied unobservedNativeKeys add UNOBSERVED_NATIVE_ID once per actual valid native ID in its source-derived partition; unregisteredRoutes are previously computed missing capabilities and add UNREGISTERED_ROUTE, not phantom native IDs. Explicit preexisting, epic, and rows outside window do not enter eligibleNativeIds. Consider only build decisions with wouldBuild=true for latest eligibility; later irrelevant event does not cancel a would-build opportunity. If hardFailure is present, that outcome never increments qualifiedBuilds, but does not erase its eligibleBuilds denominator; any previously seen relevant hard failure still vetoes promotion. Case expected counts: missing index has 2 known, all three eligibility counters null, which is the null-rate assertion (no explicit rate field). Full empty capture has knownNativeIds=0, eligibleNativeIds/eligibleBuilds/qualifiedBuilds=0 and p95=null; no percentage calculated.
TARGET: NativeRow = {issueId, createdAt, issueType: 'task'|'feature'|'bug'|'epic'|'chore', effectRepo: canonicalRepoId|null, firstRoute: Route|null, preexisting: boolean}. trackerId comes from the enclosing source bound to the resolved native tracker; same canonical tracker aliases are enumerated once. effectRepo/firstRoute come from the first validated create event matched to native issue identity, never source_repo or tracker path; null on conflict or absence. Native key = [trackerId,issueId]. Route = 'convert'|'intake'|'verify'|'lessons'|'loop'|'place-exec'|'repair'|'tsv'|'managed-create'|'quick'|'bulk'; no event for placement preview, dry-run, foreign raw, restore or reuse. preexisting only with explicit import/restore evidence, never inferred from no event.
TARGET: Producer emits allowlisted PlanlinkEventV1 {v:1,trackerId,effectRepo,issueId,operationId,stage,at,route,outcome,releaseId,origin}; stage = 'create'|'impression'|'start'|'plan-file'|'link'|'claim'|'build'; include decision:null|{wouldBuild:boolean,sliceEligible:boolean|null,hardFailure:'UNSAFE_WRITE'|'READY_CREATE_VETO'|'CUSTODY_BEFORE_CHECK'|'LOST_TASK'|null} only for applicable protected outcomes with nonnull decision on measured build opportunities. operationId stable across retry or hook/shim duplicate of one logical operation, minted at the owning command boundary and propagated to its result, never generated at census read. stage outcomes: create='created'|'restore'|'dry-run'|'reuse'|'refused'; impression='shown'|'suppressed'; start/link/claim/build='ok'|'refused'|'unknown'; plan-file='durable'|'unknown'. Optional suppression/cancellation is an outcome, not a displayed event. releaseId = installed artifact identifier or null; at = UTC ISO instant; match start/plan-file by the same operationId; cookie expiry and stale start never synthesize success. Retry key = [trackerId,effectRepo,issueId,stage,operationId]; collapse same outcome to earliest at, conflicted outcomes mark partial. The enclosing event scan gives {state:'COMPLETE'|'SOURCE_PARTIAL',reason:string|null,events:PlanlinkEventV1[]} for the request's bounded captured source, not a promise that every native write is observed. Absent events or ambiguous alias never fill coverage with guessed values.
TARGET: origin is null or {originRepo,originTrackerId,planPath,planCommit,mission,sourceIssueId,attempt,stationId}; only validated first create with a native discovered-from edge and exact trusted failed-run receipt admits this shape into ConfirmedFailureV1 {failureTrackerId,failureIssueId,origin}. Native edge target must be [originTrackerId,sourceIssueId]; run repo, bead, attempt and failed station must match the original captured pin, not later link or free text. A missing run or mutable/unproven original remains unattributed; no embedded repair claim is trusted. Episode key = [originRepo,mission,sourceIssueId,attempt]; failure key = [failureTrackerId,failureIssueId]; two distinct failure IDs for the same run episode count twice as misses and once as episode. Only the confirmed native release/correction receipt can change repair count.
TARGET: Export buildCensus(input: WriterReconcileV1): CensusV1 from the owned census module. WriterReconcileV1 = {v:1,window:{from,to,asOf},sources:[{trackerId,manifest:Manifest|null,pages:Page[],state:'COMPLETE'|'SOURCE_PARTIAL',reason:string|null}],eventScan:{state:'COMPLETE'|'SOURCE_PARTIAL',reason:string|null,events:PlanlinkEventV1[]},confirmedFailures:ConfirmedFailureV1[],previousRepairs:RepairConfirmationV1[],unobservedNativeKeys:[trackerId,issueId][],unregisteredRoutes:Route[]}. Caller supplies versioned data after a bounded read; no topic matching or Board wake adapter. Start by validating manifest and preserving missing-page reason, then dedupe native/event/failure keys and aggregate, then run exact assertions on closed, empty and damaged batches.
TARGET: Public CensusV1 = {v:1,window:{from,to,asOf},partitions:[{effectRepo:string|null,state:'COMPLETE'|'SOURCE_PARTIAL',reasonCodes:string[],knownNativeIds:number,eligibleNativeIds:number|null,shown:number,suppressed:number,startAttempts:number,firstFileWithin60s:number,successfulStartP95Ms:number|null,noActionCensored24h:number,eligibleBuilds:number|null,qualifiedBuilds:number|null,unknownIssueIds:number,planMisses:number,episodes:number,confirmedRepairs:number,routeCounts:{route,releaseId,eligibleNativeIds,eligibleBuilds,qualifiedBuilds,unknownIssueIds,hardFailures}[],pendingMisses:ConfirmedFailureV1[]}]} sorted by repo/route. window UTC from inclusive/to exclusive; at asOf censor impressions without explicit start or Link until 24h, eligible if elapsed >=24h. Empty complete sample gives integer zero counts but no computed rate or percentile; missing data never turns into zero. Two failure IDs with the same origin count two, even when file recovery was preplanned. Validate scopes/events and never output the native payload, task prose or counterparty secrets.
BEST: Two new failure IDs in one causal episode count two plan misses, one episode, and one repair; aliasing does not duplicate; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness. ORACLE files are examiner evidence beside the versioned plan; no runtime import or requirement to retrieve them on parent. The explicitly described isolated fixture and expected native/typed difference above are the runtime oracle. Apply product behavior only in listed paths.
WHY: Drop an intermediate native page; partial source cannot look all-clear. This is the isolated fault a green test must rule out.
OUTPUT: audit-join-evidence
INPUT: writer-reconcile/writer-reconcile-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Three one-row pages plus independent actual empty tracker page, two confirmed failure IDs in one episode, duplicate logical event, and one independently confirmed repair; compare exact counts, empty-state and null rate. Use a valid retained capture plus the separately verified repair tuple exposed in census input; TARGET: `bun test tests/cli/planlink-audit-join.test.ts -t '^control audit-join$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Independently remove index 1 from a three-page capture; retain manifest and pages 0/2; require SOURCE_PARTIAL, MISSING_PAGE, two known rows, null denominator and no false all-clear; TARGET: `bun test tests/cli/planlink-audit-join.test.ts -t '^plant audit-join$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### native-audit — W4: publish read-only native audit argv
type: task
priority: 1
labels: mission:planlink
depends-on: audit-join, link-register
existing: (new)
discovered-from: (none)
WHAT: (a) Make installed audit one bounded public consumer for all repo partitions. Covers PL-05 PL-06 F07 F08 F12.
paths: src/planning-audit.ts src/planning-command-table.ts src/planning-cli-dispatch.ts README.md tests/cli/planlink-native-audit.test.ts changelog.d/
plant-parent: src/cli.ts planning [a]
GOAL: Make installed audit one bounded public consumer for all repo partitions.
NATIVE: Read-only planning handler registration at src/cli.ts:107–111; descriptor table at src/commands.ts:1065–1069. Extend extracted predecessors, not those parent files.
EXISTING: Do not re-edit original CLI parent seams; use the already extracted planning modules from this item’s dependencies.
DECISION: Atomic operation registration and documented argv. Versioned minimal schema only; no private config needed for public run; pagination/dedup belong to the upstream join. TARGET: command=planning audit --repo REPO --days N [--json], REPO required, N integer 1..7 default 7; resolve one configured effect repo via the installed companion planning config resolver. Repo may share its configured native tracker; projector returns the selected partition (unknown partition retained separately for coverage). Native collector input receives explicit tracker DB bind plus installed event evidence file and owned result root resolved from existing configured state; unknown configuration/source becomes structured partial, never private HOME-by-guessing. For tests inject a bounded Collector via existing CLI dependency injection or a subprocess pointed at owned fixture config/state, no production options for alternate authority. Invocation passes installed clock as asOf and [asOf-N*86400s,asOf); CLI calls collectWriterReconcile then buildCensus; imports neither Board helpers nor review documents. Atomic registration extends the extracted planning command table + dispatcher used by link-register, not src/cli.ts:108. Box fixture runs installed candidate CLI with one selected complete and one selected partial cohort separately. Wrong or missing --repo or invalid --days rc 2 INVALID_AUDIT_ARGS; valid read rc 0 with status COMPLETE or SOURCE_PARTIAL so clients can see known numbers. Text emits status, named reasons, counts and UNKNOWN where JSON has null. JSON stdout only; no writes. First steps: wire extracted descriptor/handler, bind bounded collector and projection, replay installed fixtures and compare envelope including null. TARGET: Public CensusV1 = {v:1,window:{from,to,asOf},partitions:[{effectRepo:string|null,state:'COMPLETE'|'SOURCE_PARTIAL',reasonCodes:string[],knownNativeIds:number,eligibleNativeIds:number|null,shown:number,suppressed:number,startAttempts:number,firstFileWithin60s:number,successfulStartP95Ms:number|null,noActionCensored24h:number,eligibleBuilds:number|null,qualifiedBuilds:number|null,unknownIssueIds:number,planMisses:number,episodes:number,confirmedRepairs:number,routeCounts:{route,releaseId,eligibleNativeIds,eligibleBuilds,qualifiedBuilds,unknownIssueIds,hardFailures}[],pendingMisses:ConfirmedFailureV1[]}]} sorted by repo/route. window UTC from inclusive/to exclusive; at asOf censor impressions without explicit start or Link until 24h, eligible if elapsed >=24h. Empty complete sample gives integer zero counts but no computed rate or percentile; missing data never turns into zero. Two failure IDs with the same origin count two, even when file recovery was preplanned. Validate scopes/events and never output the native payload, task prose or counterparty secrets. TARGET: Add exact read-only descriptor `planning audit` following `planning score` registration (parent src/cli.ts:5951); named options repo, days, json; use the predecessor's extracted descriptor/dispatch exports, inserting audit alongside link, not changing original entry point. Export runPlanningAudit({repo,days,json}, deps): Promise<{rc:0|2,stdout:string,stderr:string}>; deps = {resolveRepo(repo): Promise<BoundAuditRepo|null>, now(): ISO UTC string, collect(bound,window):Promise<WriterReconcileV1>}. Adapter resolves --repo as absolute or cwd-relative checkout root via realpath and Git remote identity; trusted caller binds canonical tracker key + absolute DB + event file + run receipt root to that root through explicit PLANLINK_AUDIT_REPO, PLANLINK_AUDIT_TRACKER_ID, BEADS_DB, PLANLINK_EVENT_LOG, PLANLINK_RUN_RECEIPT_ROOT environment inputs (not inferred from caller’s HOME). Require exact repo equality before use. Invalid/missing requested repo or invalid days → rc 2, JSON err {v:1,code:'INVALID_AUDIT_ARGS'} when JSON selected; configured root with absent or failed evidence bindings → rc 0 SOURCE_PARTIAL with SOURCE_UNBOUND and null eligibility, not a missing-repo exception. Control activates installed candidate using owned fixture root and passed binds, verifies exact selected and effectRepo:null partitions on separate complete vs one-missing-page scenarios. Render text first line COMPLETE or SOURCE_PARTIAL, then each selected/null partition's effectRepo (null prints UNKNOWN), reason codes sorted, and count keys in CensusV1 projection order; null renders UNKNOWN, zero prints 0. Plant compares same nonempty fixture after replacing null/partial state with zero/COMPLETE at renderer boundary; assert the selected building path detects mismatch. Inert source mutation belongs solely to fixture, not production runner. Output only schema fields: string IDs, ISO UTC timestamps, count integers/null, enum fields and original episode identifiers, never title, description, tokens, argv payloads or raw native rows. The existing read-only wrapper owns source capture, not this command. TARGET: BoundAuditRepo = {root:absolutePath,effectRepo:canonicalRemoteId,trackerId:string,dbPath:absolutePath,eventPath:absolutePath,runReceiptRoot:absolutePath}; exact root input realpath equals realpath of PLANLINK_AUDIT_REPO, effectRepo resolver normalizes the repo's installed Git remote origin to owner/repo, no second config service. Explicit env bind trackerId, dbPath, eventPath, runReceiptRoot respectively PLANLINK_AUDIT_TRACKER_ID, BEADS_DB, PLANLINK_EVENT_LOG, PLANLINK_RUN_RECEIPT_ROOT. Missing/mismatched binds mean bound cohort read SOURCE_UNBOUND, not a usage error; caller supplies authorized mapping, CLI offers diagnostics not authorization. API: from predecessor writer-reconcile import collectWriterReconcile(request,readers):Promise<WriterReconcileV1>; from audit-join buildCensus(input:WriterReconcileV1):CensusV1. ConfirmedFailureV1 in audit partitions is a typed failureTrackerId,failureIssueId and origin:{originRepo,originTrackerId,planPath,planCommit,mission,sourceIssueId,attempt,stationId}, not consumed by renderer except validated passthrough. Local Collector can be the collect callback already specified; no new service. Extracted table uses existing CommandSpec row for name/flags and installed dispatch registration registerCommandHandler('planning audit', handler); exact private TS symbol names from predecessor not mandated, but call real local extracted table rather than adding a parallel dispatcher.
TARGET: Maintain SOURCE_PARTIAL for any collector non-complete state or propagated validated reason; copy reasonCodes from predecessor as-is (opaque strings), only emit local SOURCE_UNBOUND for unavailable bound inputs; no newly invented source-code enum. An audit response always emits exactly one selected repo partition (synthesize typed zero counts iff verified complete empty, otherwise partial, zero known and null denominators) plus at most one known unattributed partition with effectRepo=null. Drop all other repo partitions, no merging counts. rc 2 JSON error goes stdout only with configured --json; text error goes stderr, never a valid CensusV1; rc 0 JSON body on stdout. G2 control boots the actual candidate command via bun src/cli.ts planning audit with a fresh native br fixture and owned explicit env bindings; packaged proof only belongs to advisory-install. Complete fixture capture has three one-row pages and expected selected 3 known/3 eligible; partial injected at collector boundary from the independent audit-join fixture retains two known, SOURCE_PARTIAL and null eligibility, shown in parsed JSON and text UNKNOWN. Plant calls the same real handler with a fault-injected renderer in its focused test harness, replacing state/null only; compare to frozen expected output and require the comparator to fail. No production override or alternate-authority flags.
TARGET: NativeAuditV1 = {v:1,status:'COMPLETE'|'SOURCE_PARTIAL',effectRepo,window:{from,to,asOf},partitions:CensusV1.partitions}; same partitions as buildCensus, filtered by exact effectRepo plus unattributed partition. Output uses the allowlisted census fields only; consumers receive that JSON/stdout, not another path or a restatement of predecessor logs.
BEST: Installed planning audit reads one exact typed partial result and has no writes; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness. ORACLE files are examiner evidence beside the versioned plan; no runtime import or requirement to retrieve them on parent. The explicitly described isolated fixture and expected native/typed difference above are the runtime oracle. Apply product behavior only in listed paths.
WHY: Strip UNKNOWN on CLI output; a partial source is rendered as complete. This is the isolated fault a green test must rule out.
OUTPUT: native-audit-evidence
INPUT: audit-join/audit-join-evidence, link-register/link-register-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Installed planning audit reads one exact typed partial result and has no writes; TARGET: `bun test tests/cli/planlink-native-audit.test.ts -t '^control native-audit$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Strip UNKNOWN on CLI output; a partial source is rendered as complete; TARGET: `bun test tests/cli/planlink-native-audit.test.ts -t '^plant native-audit$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### miss-repair — W4: close a plan miss through its causal amendment
type: task
priority: 1
labels: mission:planlink
depends-on: native-audit, grade-reader
existing: (new)
discovered-from: (none)
WHAT: (a) Route owner action to origin pin, wrong or missing station row, sealed replay and independent amendment readback. Covers PL-05 PL-06 F07 F12.
paths: src/planlink-miss-repair.ts tests/cli/planlink-miss-repair.test.ts changelog.d/
plant-parent: src/verify.ts verifyBead [a]
GOAL: Route owner action to origin pin, wrong or missing station row, sealed replay and independent amendment readback.
NATIVE: Non-author boundary recheck at src/verify.ts:1245 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: The verifyBead source anchors trusted closure readback only; do not edit verify.ts. Public owner receives the read-only proposal, then uses its existing native plan review and verify authority.
DECISION: Use existing native task/update/next authority; no autocreate on retry and no automatic approval. Consume exact correction receipt, keep unresolved attribution visible. TARGET: In existing effect owner, consume NativeAuditV1 {v:1,status,effectRepo,window,partitions:[{state,reasonCodes,planMisses,episodes,confirmedRepairs,pendingMisses:ConfirmedFailureV1[]}, ...]} from native-audit stdout and a grade-reader allow projection {decision:'PASS'|'DENY'|'UNKNOWN',effectRepo,planPath,planCommit,mission,reviewer,reviewReceiptId,oracleSha256}. The latter is a minimal local projected readback of independently accepted grade evidence from current grade reader; never assume a file named grade-reader-evidence. Inputs also include the approved immutable origin station map and an optional owner-submitted correction Receipt. NativeAuditV1 may be partial: keep original counts, return HOLD rather than change authorizations when inputs incomplete. ConfirmedFailureV1 = {failureTrackerId,failureIssueId,origin:{originRepo,originTrackerId,planPath,planCommit,mission,sourceIssueId,attempt,stationId}}; author reclassification through a later Link is out of scope. TARGET: Native readback callback for these consumers is an injected boundary, not an installed new authentication service: async resolve(id:string): Promise<null|{repo:string,candidateCommit:string,verifier:string,author:string,stdout:Uint8Array,bodySha256:string}>. Return null on missing, ambiguous, incomplete, unauthenticated or same-base actor readback. Active caller supplies this only from protected owner evidence (verified execute receipt plus trusted exact revision, never a manifest's self-asserted PASS); no alternate inferred authority. repo is canonical known repo ID, commits lowercase full Git SHA, verifier/author canonical base names, ID literal native receipt locator, bodySha256 lowercase 64-hex SHA-256 of the exact UTF-8 evidence bytes. Read-only consumer treats unavailable callback as HOLD, with no fallback or live writes. ownerReadback = {originDb:string,originStations:Map<string,'missing'|'wrong'|'valid'>,correction:RepairConfirmationV1|null,resolve:id=>readback}. Pure validator calls resolve for correction.reviewReceiptId and compares trusted repo/commit/base reviewer, verifies exact original oracle digest/case, ran=true, knownBadFailureRefused=true, candidateResult=PASS encoded as final JSON line in protected stdout; on missing trust or valid rather than faulty station never auto-amend. MissRepairV1.reason is null for PROPOSE/VERIFIED or 'SOURCE_PARTIAL'|'ORIGIN_UNKNOWN'|'GRADE_NOT_PASS'|'STATION_NOT_ACTIONABLE'|'CORRECTION_UNVERIFIED' for HOLD, evaluated in that order. Pick nextArgv only for PROPOSE; VERIFIED and HOLD return null. Owner applies existing governed plan edit/land and independent verify; no CLI, watcher or product route edits in this leaf.
TARGET: Export proposeMissRepair(audit, scopedGrade, ownerReadback): MissRepairV1 = {v:1,status:'PROPOSE'|'VERIFIED'|'HOLD',reason,episode:[originRepo,mission,sourceIssueId,attempt]|null,stationId:string|null,retained:{planMisses,episodes},confirmedRepairs:number,nextArgv:string[]|null,repair:RepairConfirmationV1|null}. First deterministic proposal for matching eligible origin/station sorted lexically is the existing native read-only command ['br','show',sourceIssueId,'--db',originDb,'--json','--no-auto-import','--no-auto-flush'] where read-only originDb is supplied by trusted owner config; owner then amends missing station row (not present at origin) or wrong row (original oracle replay reproduces failure) in planPath using existing approved plan/land route. No file edits, updates, task creation or authorization from this item. HOLD with named UNKNOWN on missing origin/station/receipt/grade; PROPOSE for a validated origin needing repair without a submitted correction. For VERIFIED, require trusted ownerReadback (injected interface to installed authority) resolves exact amendment commit, plan path and station, reviewer base distinct from author, original sealed oracle digest and observed rc/assertion (known-bad before and candidate replay PASS) under native approved verify. Validate scope and no later Link substitution. Dedup identical RepairConfirmationV1 keys, keep original counts. Fixture uses two failure IDs same attempt/station, one valid verified correction and altered later Link; assert 2/1/1 and exact original owner path. Start by implementing immutable keys, validate scope+reviewer and typed result, replay isolated POS/negative and note no writes.
TARGET: RepairConfirmationV1 = {v:1,originRepo,mission,sourceIssueId,attempt,stationId,amendmentCommit,oracleSha256,reviewer,reviewReceiptId,candidateReplay:'PASS'}; scope matches origin; trust only a confirmed verifier/owned native verify readback from a previously completed correction, not a writer event, later link or claimant-supplied digest. Repairs key = [originRepo,mission,sourceIssueId,attempt,stationId,amendmentCommit] (same receipt repeated adds zero). Caller supplies validated previous confirmations explicitly; this is not a dependency on the currently unbuilt miss-repair item or a new persistent store.
BEST: Two failure IDs in one incident retain old counts while one affected-slice repair earns exactly one independent confirmation; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness. ORACLE files are examiner evidence beside the versioned plan; no runtime import or requirement to retrieve them on parent. The explicitly described isolated fixture and expected native/typed difference above are the runtime oracle. Apply product behavior only in listed paths.
WHY: Treat later link as changing origin; original plan loses its miss in replay. This is the isolated fault a green test must rule out.
OUTPUT: miss-repair-evidence
INPUT: native-audit/native-audit-evidence, grade-reader/grade-reader-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Two failure IDs in one incident retain old counts while one affected-slice repair earns exactly one independent confirmation: `bun test tests/cli/planlink-miss-repair.test.ts -t '^control miss-repair$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Treat later link as changing origin; original plan loses its miss in replay: `bun test tests/cli/planlink-miss-repair.test.ts -t '^plant miss-repair$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### chief-readback — W4: verify owner-side installed tick consumption
type: task
priority: 1
labels: mission:planlink
depends-on: native-audit, miss-repair
existing: (new)
discovered-from: (none)
WHAT: (a) Validate the external config-owned tick readback rather than emulating it in public fixtures. Covers PL-05 PL-06 F08 F12.
paths: src/planlink-chief-receipt.ts tests/cli/planlink-chief-readback.test.ts changelog.d/
plant-parent: src/planning-convert.ts decodeNativeList [a]
GOAL: Validate the external config-owned tick readback rather than emulating it in public fixtures.
NATIVE: Native projection seam src/planning-convert.ts:726–755 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f); owner runner and receipt producer are external to companion.
EXISTING: Do not extend boardEventsAfter. This item owns a pure receipt validator; runtime-differential consumes its output.
DECISION: See §9 owner lane: actual config repo skills/omp-kit-chief/scripts/tick.py and its owning test. Companion only checks allowed receipt schema/digest; do not modify the private tick via companion tracker apply. TARGET: Pure verifyChiefReadback(auditBytes,repairBytes,receipt,authority): ChiefReadbackV1; no edits to Board outbox or private tree in public build. Read exact bounded stdout from native-audit and versioned MissRepairV1 from miss-repair, each UTF-8 bytes <=4 MiB; digests SHA-256 raw bytes (incl terminating LF if present); parse only fields needed. Relevant audit projection: {v,status,effectRepo,window,partitions:[{knownNativeIds,unknownIssueIds,reasonCodes,state}]}; repair projection: {v,status,stationId,nextArgv,retained}. Owner cross-repo instrument always attests real config repo tick via skills/omp-kit-chief/scripts/tick.py and owner test skills/omp-kit-chief/scripts/test_planlink_readback.py in that repo. Public test never needs private checkout or path/env and never treats invented receipt as owner truth: stub only the verifier authority inside the isolated contract fixture. At live readback a passed audit/repair projection alone is insufficient; authority must independently resolve an exact owner-native land/verify receipt for the identified non-author, code and captured stdout confirming real execution. No auto-dispatch or re-execution in the reader. TARGET: Native readback callback for these consumers is an injected boundary, not an installed new authentication service: async resolve(id:string): Promise<null|{repo:string,candidateCommit:string,verifier:string,author:string,stdout:Uint8Array,bodySha256:string}>. Return null on missing, ambiguous, incomplete, unauthenticated or same-base actor readback. Active caller supplies this only from protected owner evidence (verified execute receipt plus trusted exact revision, never a manifest's self-asserted PASS); no alternate inferred authority. repo is canonical known repo ID, commits lowercase full Git SHA, verifier/author canonical base names, ID literal native receipt locator, bodySha256 lowercase 64-hex SHA-256 of the exact UTF-8 evidence bytes. Read-only consumer treats unavailable callback as HOLD, with no fallback or live writes. `verifyChiefReadback` is async. Require one exact audit partition where partition.effectRepo equals the top-level effectRepo string (not null); duplicate or missing is HOLD. v=1 for both documents; audit.status and partition.state in COMPLETE|SOURCE_PARTIAL, status comparison is to selected partition.state, not global status; knownNativeIds and unknownIssueIds are nonnegative integer counts, compared directly. MissRepairV1.status in PROPOSE|VERIFIED|HOLD; required nextArgv is array of strings or null, compare to the authority stdout and receipt with exact order; validated HOLD has null nextArgv. Other window/station/reason/retained fields don't affect this check; bundle digest still binds their bytes. Require authority stdout strict UTF-8, use its final nonempty line as exactly one Rendered JSON object with knownNativeIds,unknownIssueIds,status,nextArgv; no other fields required for that final line. Compare receipt configRepo/runner exact literals. Body audit/repair/stdout digest strings lowercase 64-hex; match independently computed SHA-256 plus trusted authority payload. HOLD reason enum INVALID_INPUT (shape/version/UTF-8/size), UNVERIFIED_OWNER (lookup/identity/owner), DIGEST_MISMATCH or RENDER_MISMATCH, choose earliest in that order. VERIFIED returns authority-parsed rendered, not receipt's copy.
TARGET: TickReceiptV1 = {v:1,configRepo:'josh-claude-config',candidateCommit,verifier,ownerReceiptId,runner:'skills/omp-kit-chief/scripts/tick.py',auditSha256,repairSha256,stdoutSha256,rendered:{knownNativeIds:number,unknownIssueIds:number,status:'COMPLETE'|'SOURCE_PARTIAL',nextArgv:string[]|null}}. Authority receives the receipt ID and returns authenticated repo/candidate/verifier and the exact captured stdout bytes; parse that tick's final JSON summary using rendered's shape and compare, with stdout digest and exact forwarded nextArgv. Check equality to the audit's selected effectRepo partition (ignore other unnamed partitions for counts) and MissRepairV1 nextArgv. Missing rendered field, bad digest, caller-only receipt, mismatch or no selected partition => {v:1,status:'HOLD',reason,ownerReceiptId:null}; accepted => {v:1,status:'VERIFIED',reason:null,ownerReceiptId,rendered} in memory (chief-readback-evidence). Control uses isolated verified-owner authority fixture with knownNativeIds=2, unknownIssueIds=1, SOURCE_PARTIAL and exact matching nextArgv. Plant removes rendered.unknownIssueIds while keeping all digests and synthetic receipt; require HOLD and no forwarded action. First bind digest/authority, then compare typed summary, then replay the mutated fixture. Independent owning run remains mandatory before product credit.
BEST: Verified owner tick reads bounded actual audit payload, retains UNKNOWN, and routes the exact repair action; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness. ORACLE files are examiner evidence beside the versioned plan; no runtime import or requirement to retrieve them on parent. The explicitly described isolated fixture and expected native/typed difference above are the runtime oracle. Apply product behavior only in listed paths.
WHY: Accept a public fixture-only receipt; required owner-side rendered count is absent. This is the isolated fault a green test must rule out.
OUTPUT: chief-readback-evidence
INPUT: native-audit/native-audit-evidence, miss-repair/miss-repair-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Verified owner tick reads bounded actual audit payload, retains UNKNOWN, and routes the exact repair action; TARGET: `bun test tests/cli/planlink-chief-readback.test.ts -t '^control chief-readback$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Accept a public fixture-only receipt; required owner-side rendered count is absent; TARGET: `bun test tests/cli/planlink-chief-readback.test.ts -t '^plant chief-readback$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### proof-model — W1: install a checked constructive proof kernel before dependent gates
type: task
priority: 1
labels: mission:planlink
depends-on: (none)
existing: (new)
discovered-from: (none)
WHAT: (a) Freeze independent finite specs and theorem/type digests; compile proof and transitive audit in this unit. Covers PL-02 PL-03 PL-08 F27.
paths: formal/planlink/Planlink.lean formal/planlink/Audit.lean formal/planlink/lakefile.toml formal/planlink/lean-toolchain tests/cli/planlink-proof-model.test.ts
plant-parent: src/preflight.ts preflightBead [a]
GOAL: Freeze independent finite specs and theorem/type digests; compile proof and transitive audit in this unit.
NATIVE: Non-author boundary recheck at src/preflight.ts:376 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam preflightBead at src/preflight.ts:376; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic original Lake workspace: a proof module without its mandatory same-unit kernel audit is inadmissible. W1 executes separate warning-only sorry, admit, sorryAx, added unused postulate, imported axiom, altered theorem type, missing theorem and disabled-audit specimens. No trust shortcuts, no Lean in installed runtime. Empty axiom set is a target, not an observation; #print axioms and full transitive environment audit require independent approval of an exact allowable set, never silently broaden it. First G3 scope covers W0 storage/readiness separation and claim/build admission before mutation; use frozen independent legal authorization cases, including raw native status not granting build. Each product-wave candidate carries exact green relevant proofs before land; formal calibration does not depend on the runtime guard. W7 adds exact trusted CI wiring and assembled differential.
BEST: Pinned lake build, paranoid check and Audit.lean attest every frozen theorem and a genuine granted claim/build, accepted offer and first miss witness; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Replace the claim reducer with always deny; independently supplied positive witness cannot be proved. This is the isolated fault a green test must rule out.
OUTPUT: proof-model-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Pinned lake build, paranoid check and Audit.lean attest every frozen theorem and a genuine granted claim/build, accepted offer and first miss witness; TARGET: `(cd formal/planlink && lake build && lake check --paranoid && lake env lean Audit.lean) && bun test tests/cli/planlink-proof-model.test.ts -t '^control proof-model$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Replace the claim reducer with always deny; independently supplied positive witness cannot be proved: `bun test tests/cli/planlink-proof-model.test.ts -t '^plant proof-model$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: warning-only sorry against the exact manifest and kernel audit: `bun test tests/cli/planlink-proof-model.test.ts -t '^plant warning-only sorry$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: sorryAx against the exact manifest and kernel audit: `bun test tests/cli/planlink-proof-model.test.ts -t '^plant sorryAx$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: imported axiom against the exact manifest and kernel audit: `bun test tests/cli/planlink-proof-model.test.ts -t '^plant imported axiom$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: unused project axiom against the exact manifest and kernel audit: `bun test tests/cli/planlink-proof-model.test.ts -t '^plant unused project axiom$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: renamed frozen law against the exact manifest and kernel audit: `bun test tests/cli/planlink-proof-model.test.ts -t '^plant renamed frozen law$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: disabled audit against the exact manifest and kernel audit: `bun test tests/cli/planlink-proof-model.test.ts -t '^plant disabled audit$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### proof-locality — W3: bind preservation and enforcement law families to typed inputs
type: task
priority: 1
labels: mission:planlink
depends-on: proof-model, grade-reader
existing: (new)
discovered-from: (none)
WHAT: (a) Certify unrelated-write projection preservation separately from eligibility arithmetic and real applicable-input changes. Covers PL-02 PL-03 PL-05 F11 F17 F27.
paths: formal/planlink/PlanlinkLocality.lean formal/planlink/Audit.lean tests/cli/planlink-proof-locality.test.ts
plant-parent: src/planning-convert.ts planSliceDigests [a]
GOAL: Certify unrelated-write projection preservation separately from eligibility arithmetic and real applicable-input changes.
NATIVE: Non-author boundary recheck at src/planning-convert.ts:386 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planSliceDigests at src/planning-convert.ts:386; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic theorem set and audit manifest extension. Frozen types include policy/advisory, scope, review, grade, offer CAS and miss effects; preserve audit flags. Treat conditions as independent truth tables, never use an assumption to restate the theorem.
BEST: A constructive pair has differing unrelated plan bytes and native graph status but same eligible slice; a shared required input can differ and invalidate; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Define eligibility from whole native bytes; unrelated-history specimen loses its witness. This is the isolated fault a green test must rule out.
OUTPUT: proof-locality-evidence
INPUT: proof-model/proof-model-evidence, grade-reader/grade-reader-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: A constructive pair has differing unrelated plan bytes and native graph status but same eligible slice; a shared required input can differ and invalidate: `bun test tests/cli/planlink-proof-locality.test.ts -t '^control proof-locality$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Define eligibility from whole native bytes; unrelated-history specimen loses its witness: `bun test tests/cli/planlink-proof-locality.test.ts -t '^plant proof-locality$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### effect-paths — W6: classify the actual protected effect paths
type: task
priority: 1
labels: mission:planlink
depends-on: grade-reader, claim-preflight, proof-model
existing: (new)
discovered-from: (none)
WHAT: (a) Read trusted parent policy and actual staged/pushed/landed path set instead of caller-declared labels. Covers PL-02 PL-03 F03 F20 F29.
paths: src/planlink-effect-scope.ts tests/cli/planlink-effect-paths.test.ts changelog.d/
plant-parent: src/preflight.ts preflightBead [a]
GOAL: Read trusted parent policy and actual staged/pushed/landed path set instead of caller-declared labels.
NATIVE: Non-author boundary recheck at src/preflight.ts:376 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam preflightBead at src/preflight.ts:376; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Default tracked or unknown change to build; keep absent repo config distinct from candidate stripping enforcing config. Readiness, storage and independent policy are different decisions.
BEST: Exact approved plan-only/candidate carriers pass while mixed scope and rename/delete into product require build scope; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Read path exemption from the staged candidate; candidate can self-authorize a new product path. This is the isolated fault a green test must rule out.
OUTPUT: effect-paths-evidence
INPUT: grade-reader/grade-reader-evidence, claim-preflight/claim-preflight-evidence, proof-model/proof-model-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Exact approved plan-only/candidate carriers pass while mixed scope and rename/delete into product require build scope; TARGET: `bun test tests/cli/planlink-effect-paths.test.ts -t '^control effect-paths$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Read path exemption from the staged candidate; candidate can self-authorize a new product path: `bun test tests/cli/planlink-effect-paths.test.ts -t '^plant effect-paths$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### effect-pipeline — W6: bind fresh and resumed admission to verified actual scope
type: task
priority: 1
labels: mission:planlink
depends-on: extract-pipeline, effect-paths, board-claim, link-apply
existing: (new)
discovered-from: (none)
WHAT: (a) Revalidate exact parent and effect identity before transfer, reserve and spawn on fresh/resume/work reuse. Covers PL-02 PL-08 F03 F20.
paths: src/pipeline-planlink-admission.ts tests/cli/planlink-effect-pipeline.test.ts changelog.d/
plant-parent: src/bead-pipeline.ts planAdmissionGate [a]
GOAL: Revalidate exact parent and effect identity before transfer, reserve and spawn on fresh/resume/work reuse.
NATIVE: Non-author boundary recheck at src/bead-pipeline.ts:1290 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planAdmissionGate at src/bead-pipeline.ts:1290; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Runs new PLANLINK findings in shadow until activation; incumbent capture/readiness behavior unchanged. One decision at each actual effect, not only ledger admission.
BEST: Already-held cleanup may finish without new build authority; stale resumed build never reserves or spawns; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Treat resumed state as fresh approval; a stale scope reaches BUILDING. This is the isolated fault a green test must rule out.
OUTPUT: effect-pipeline-evidence
INPUT: extract-pipeline/extract-pipeline-evidence, effect-paths/effect-paths-evidence, board-claim/board-claim-evidence, link-apply/link-apply-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: Already-held cleanup may finish without new build authority; stale resumed build never reserves or spawns: `bun test tests/cli/planlink-effect-pipeline.test.ts -t '^control effect-pipeline$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Treat resumed state as fresh approval; a stale scope reaches BUILDING: `bun test tests/cli/planlink-effect-pipeline.test.ts -t '^plant effect-pipeline$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Trust raw in_progress as readiness; absolute native claim rc 0 assigns an unready row, then installed pipeline must refuse for d-negative-specimen before reserve and spawn; the mutant reaches an actual reserve or spawn; TARGET: `bun test tests/cli/planlink-effect-pipeline.test.ts -t '^plant raw-claim fresh build$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### effect-commit — W6: qualify staged work at commit-msg, not feedback
type: task
priority: 1
labels: mission:planlink
depends-on: effect-paths
existing: (new)
discovered-from: (none)
WHAT: (a) Attach the scoped read to the actual commit authorizing boundary. Covers PL-02 PL-08 F03 F20.
paths: scripts/commit-msg-bead.sh tests/cli/planlink-effect-commit.test.ts changelog.d/
plant-parent: scripts/commit-msg-bead.sh commit [a]
GOAL: Attach the scoped read to the actual commit authorizing boundary.
NATIVE: Non-author boundary recheck at scripts/commit-msg-bead.sh:2 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam commit at scripts/commit-msg-bead.sh:2; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Respect prior independent hook outcomes; existing commit-preflight remains author feedback; no user-visible guard activated until parity.
BEST: An approved plan-only candidate can commit, but staged product path growth refuses before commit; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Read only the bead declared paths; hidden staged product file reaches commit. This is the isolated fault a green test must rule out.
OUTPUT: effect-commit-evidence
INPUT: effect-paths/effect-paths-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: An approved plan-only candidate can commit, but staged product path growth refuses before commit: `bun test tests/cli/planlink-effect-commit.test.ts -t '^control effect-commit$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Read only the bead declared paths; hidden staged product file reaches commit: `bun test tests/cli/planlink-effect-commit.test.ts -t '^plant effect-commit$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### effect-push — W6: qualify the actual pushed candidate paths
type: task
priority: 1
labels: mission:planlink
depends-on: effect-paths
existing: (new)
discovered-from: (none)
WHAT: (a) Bind actual commits and path scope to the trusted reader in the push gate. Covers PL-02 PL-08 F03 F20.
paths: tests/cli/planlink-effect-push.test.ts changelog.d/
paths: scripts/check-pushed-beads.s*
plant-parent: scripts/check-pushed-beads.sh case [a scripts/check-pushed-beads.sh:28]
GOAL: Bind actual commits and path scope to the trusted reader in the push gate.
NATIVE: Non-author boundary recheck at scripts/check-pushed-beads.sh:28 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam case at scripts/check-pushed-beads.sh:28; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Keep independent push checks in place and preserve exact SHA semantics; warehouse/hosted status is not this readback. D-F01 ompkit-n8jywy: the supported narrow prefix is for converter rehearsal only. TARGET: At dispatch resolve it to exactly scripts/check-pushed-beads.sh at the trusted parent and pass that single literal path with the remaining exact owned paths. Empty or multiple matches hold the item; no extra file inherits authority.
BEST: Qualified unchanged range passes; mixed late path or rename outside slice refuses before hosted effect; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Check the last commit only; an earlier hidden product path crosses the push boundary. This is the isolated fault a green test must rule out.
OUTPUT: effect-push-evidence
INPUT: effect-paths/effect-paths-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Qualified unchanged range passes; mixed late path or rename outside slice refuses before hosted effect: `bun test tests/cli/planlink-effect-push.test.ts -t '^control effect-push$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Check the last commit only; an earlier hidden product path crosses the push boundary: `bun test tests/cli/planlink-effect-push.test.ts -t '^plant effect-push$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### effect-land — W6: check the protected candidate against approved parent policy
type: task
priority: 1
labels: mission:planlink
depends-on: extract-land, effect-paths
existing: (new)
discovered-from: (none)
WHAT: (a) Validate land authority and actual diff, including exact-local owned route. Covers PL-02 PL-08 F03 F20 F29.
paths: src/land-planlink-admission.ts tests/cli/planlink-effect-land.test.ts changelog.d/
plant-parent: src/land.ts landDispatch [a]
GOAL: Validate land authority and actual diff, including exact-local owned route.
NATIVE: Non-author boundary recheck at src/land.ts:4313 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam landDispatch at src/land.ts:4313; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Do not weaken incumbent authority, ancestry, CI or independent hold; work against isolated native git effects until activation.
BEST: Valid approved exact candidate may land; candidate removal of enforcing policy does not bypass scope check; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Trust candidate policy deletion; a prohibited diff lands. This is the isolated fault a green test must rule out.
OUTPUT: effect-land-evidence
INPUT: extract-land/extract-land-evidence, effect-paths/effect-paths-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Valid approved exact candidate may land; candidate removal of enforcing policy does not bypass scope check; TARGET: `bun test tests/cli/planlink-effect-land.test.ts -t '^control effect-land$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Trust candidate policy deletion; a prohibited diff lands: `bun test tests/cli/planlink-effect-land.test.ts -t '^plant effect-land$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### effect-goal — W6: keep goal delivery and next selection tied to scoped custody
type: task
priority: 1
labels: mission:planlink
depends-on: extract-project, effect-paths, board-claim
existing: (new)
discovered-from: (none)
WHAT: (a) Distinguish read-only recommendation from goal send and bind the actual scoped target before send. Covers PL-02 PL-08 F03 F20.
paths: src/project-plan-eligibility.ts src/grader-next.ts tests/cli/planlink-effect-goal.test.ts changelog.d/
plant-parent: src/project-add.ts applyProjectGoal [a src/project-add.ts:1627]
GOAL: Distinguish read-only recommendation from goal send and bind the actual scoped target before send.
NATIVE: Non-author boundary recheck at src/project-add.ts:1627 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam applyProjectGoal at src/project-add.ts:1627; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic adapter interface plus actual recommendation producer; project secret/owner/paused protections stay. Read-only `next` does not claim and output alone is not evidence.
BEST: Recommendation cannot claim; exact installed writer and goal recheck refuse a stale receipt before send; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Reuse a previously approved goal after plan scope change; send witness fires. This is the isolated fault a green test must rule out.
OUTPUT: effect-goal-evidence
INPUT: extract-project/extract-project-evidence, effect-paths/effect-paths-evidence, board-claim/board-claim-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Recommendation cannot claim; exact installed writer and goal recheck refuse a stale receipt before send: `bun test tests/cli/planlink-effect-goal.test.ts -t '^control effect-goal$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Reuse a previously approved goal after plan scope change; send witness fires: `bun test tests/cli/planlink-effect-goal.test.ts -t '^plant effect-goal$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### proof-gate — W7a: require the exact independent proof job
type: task
priority: 1
labels: mission:planlink
depends-on: proof-model, proof-locality
existing: (new)
discovered-from: (none)
WHAT: (a) Run frozen Lean verification and reject silently skipped workflow status. Covers PL-08 F27.
paths: .github/workflows/planlink-proof.yml tests/cli/planlink-proof-gate.test.ts
plant-parent: src/bead-pipeline.ts planAdmissionGate [a]
GOAL: Run frozen Lean verification and reject silently skipped workflow status.
NATIVE: Non-author boundary recheck at src/bead-pipeline.ts:1290 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planAdmissionGate at src/bead-pipeline.ts:1290; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: CI wiring requires the exact job name/identity through existing trust, not a new advisory label. Missing or unavailable evidence is UNKNOWN. Use approved resolved lean-action commit, not mutable tag at merge.
BEST: Linux runner with user namespaces attests exact admitted commit and theorem digest using pinned dependencies; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Skip actual sandboxed proof and keep green job name; required attestation goes missing. This is the isolated fault a green test must rule out.
OUTPUT: proof-gate-evidence
INPUT: proof-model/proof-model-evidence, proof-locality/proof-locality-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Linux runner with user namespaces attests exact admitted commit and theorem digest using pinned dependencies: `bun test tests/cli/planlink-proof-gate.test.ts -t '^control proof-gate$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Skip actual sandboxed proof and keep green job name; required attestation goes missing: `bun test tests/cli/planlink-proof-gate.test.ts -t '^plant proof-gate$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### fuzz-replay — W7a: exercise independent seeded parser and transition adequacy
type: task
priority: 1
labels: mission:planlink
depends-on: proof-model, writer-transport, grade-reader
existing: (new)
discovered-from: (none)
WHAT: (a) Use bounded deterministic typed/byte generators, stable seed and shrink replay with cause-specific effect oracles. Covers PL-08 F14S F27.
paths: tests/cli/planlink-fuzz.ts tests/cli/planlink-fuzz-replay.test.ts
plant-parent: scripts/br_create_guard_core.py lint_prospective [a]
GOAL: Use bounded deterministic typed/byte generators, stable seed and shrink replay with cause-specific effect oracles.
NATIVE: Non-author boundary recheck at scripts/br_create_guard_core.py:310 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam lint_prospective at scripts/br_create_guard_core.py:310; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: No fuzz exploit or intrusion lane; defensive functional assertions at local own interfaces. Remote scheduled corpora only after deterministic short repro; fast-check/Jazzer/Stryker dev adoption gated by measured replay, cost and validity.
BEST: Fixed seeds exercise accepted safe malformed readiness, unsafe no-insert, stale Link no-update and malformed audit partial; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Mishandle a fenced non-authority trailer as an admitted answer; independent outcome/receipt comparator catches the seed. This is the isolated fault a green test must rule out.
OUTPUT: fuzz-replay-evidence
INPUT: proof-model/proof-model-evidence, writer-transport/writer-transport-evidence, grade-reader/grade-reader-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Fixed seeds exercise accepted safe malformed readiness, unsafe no-insert, stale Link no-update and malformed audit partial: `bun test tests/cli/planlink-fuzz-replay.test.ts -t '^control fuzz-replay$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Mishandle a fenced non-authority trailer as an admitted answer; independent outcome/receipt comparator catches the seed: `bun test tests/cli/planlink-fuzz-replay.test.ts -t '^plant fuzz-replay$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### runtime-differential — W7b: compare the assembled adapters against Lean and native effects
type: task
priority: 1
labels: mission:planlink
depends-on: proof-gate, fuzz-replay, link-register, chief-readback, effect-pipeline, effect-commit, effect-push, effect-land, effect-goal, control-companion, control-private, control-cfs
existing: (new)
discovered-from: (none)
WHAT: (a) Compare typed Lean outcomes plus ordered actual store, link, assignment, reserve, spawn and miss readbacks after all actual consumers exist. Covers PL-01 PL-02 PL-05 PL-08 F11 F20 F27.
paths: tests/cli/planlink-lean-vectors.ts tests/cli/planlink-runtime-differential.test.ts
plant-parent: src/bead-pipeline.ts admit [a]
GOAL: Compare typed Lean outcomes plus ordered actual store, link, assignment, reserve, spawn and miss readbacks after all actual consumers exist.
NATIVE: Non-author boundary recheck at src/bead-pipeline.ts:1693 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam admit at src/bead-pipeline.ts:1693; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Native real effects complement model proof. Seal proof vectors independently from runtime implementation; no candidate-generated expected output. Run product and model data from exact candidate under incumbent CI. TARGET: Publish RuntimeEvidenceV1 = {v:1,effectRepo,releaseId,installedCandidate,verifiedAt,verifier,verifyReceiptId,verdict:'PASS'|'HOLD',coveredRoutes:Route[],hardFailures:number}; exact real boundary differential including actual effects, never model-only. Reuse existing exact verified receipt readback; pass versioned fields, not a new file convention.
BEST: Native and model outcomes agree on authorized and denied sequences and on unchanged unrelated updates; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Keep returned decision unchanged but move the native assignee in the refused path; readback differs despite equal decisions. This is the isolated fault a green test must rule out.
OUTPUT: runtime-differential-evidence
INPUT: proof-gate/proof-gate-evidence, fuzz-replay/fuzz-replay-evidence, link-register/link-register-evidence, chief-readback/chief-readback-evidence, effect-pipeline/effect-pipeline-evidence, effect-commit/effect-commit-evidence, effect-push/effect-push-evidence, effect-land/effect-land-evidence, effect-goal/effect-goal-evidence, control-companion/control-companion-evidence, control-private/control-private-evidence, control-cfs/control-cfs-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Native and model outcomes agree on authorized and denied sequences and on unchanged unrelated updates: `bun test tests/cli/planlink-runtime-differential.test.ts -t '^control runtime-differential$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Keep returned decision unchanged but move the native assignee in the refused path; readback differs despite equal decisions: `bun test tests/cli/planlink-runtime-differential.test.ts -t '^plant runtime-differential$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### policy-mode — W8a: register committed advisory mode and one-way policy request
type: task
priority: 1
labels: mission:planlink
depends-on: native-audit, gate-plane-parity, effect-paths
existing: (new)
discovered-from: (none)
WHAT: (a) Read approved parent policy and generate only the reviewed local policy candidate. Covers PL-02 PL-08 F12 F29.
paths: src/planning-policy.ts src/planning-command-table.ts src/planning-cli-dispatch.ts README.md tests/cli/planlink-policy-mode.test.ts changelog.d/
plant-parent: src/cli.ts planning [a]
GOAL: Read approved parent policy and generate only the reviewed local policy candidate.
NATIVE: Non-author boundary recheck at src/cli.ts:108 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam planning at src/cli.ts:108; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Atomic user-visible policy syntax and dispatcher. Do not introduce a self-approved override or bypass, and no automatic live changes. A mode reader on a broken grade can still lower only the new predicate through incumbent authority.
BEST: Installed show distinguishes requested candidate from protected current value; independent hold remains separate; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Honor added candidate-side exemption as current policy; protected readback grants too early. This is the isolated fault a green test must rule out.
OUTPUT: policy-mode-evidence
INPUT: native-audit/native-audit-evidence, gate-plane-parity/gate-plane-parity-evidence, effect-paths/effect-paths-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Installed show distinguishes requested candidate from protected current value; independent hold remains separate; TARGET: `bun test tests/cli/planlink-policy-mode.test.ts -t '^control policy-mode$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Honor added candidate-side exemption as current policy; protected readback grants too early: `bun test tests/cli/planlink-policy-mode.test.ts -t '^plant policy-mode$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### package-repro — W8b: use the real package producer for two-host byte proof
type: task
priority: 1
labels: mission:planlink
depends-on: advisory-register
existing: (new)
discovered-from: (none)
WHAT: (a) Pin the exact candidate and reuse the actual shipped platform producer for the two-host compare. Covers PL-08 F12 F29.
paths: scripts/release-local.sh tests/cli/planlink-package-repro.test.ts changelog.d/
plant-parent: scripts/release-local.sh repro_artifact [a]
GOAL: Pin the exact candidate and reuse the actual shipped platform producer for the two-host compare.
NATIVE: Non-author boundary recheck at scripts/release-local.sh:1222 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam repro_artifact at scripts/release-local.sh:1222; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Run bash release-local dry-run separately; it intentionally skips repro. Accepted release proof runs repro check on the selected commit and no alternate PLANLINK artifact definition. Produced archive provenance and installed readback are different artifacts.
BEST: Two real hosts produce the same expected nonempty artifact set and exact artifact bytes; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Inject one producer host byte; affected archive is identified and no tag is authorized. This is the isolated fault a green test must rule out.
OUTPUT: package-repro-evidence
INPUT: advisory-register/advisory-register-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Two real hosts produce the same expected nonempty artifact set and exact artifact bytes: `bun test tests/cli/planlink-package-repro.test.ts -t '^control package-repro$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Inject one producer host byte; affected archive is identified and no tag is authorized; TARGET: `bun test tests/cli/planlink-package-repro.test.ts -t '^plant package-repro$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### advisory-install — W8b: qualify the first advisory package on the actual user journey
type: task
priority: 1
labels: mission:planlink
depends-on: package-repro, create-advice, gate-plane-parity, advisory-register
existing: (new)
discovered-from: (none)
WHAT: (a) Install a byte-proven advisory release with legacy claim protection and valid create available. Covers PL-01 PL-02 PL-08 PL-09 F12 F14.
paths: scripts/planlink-install-smoke.sh tests/cli/planlink-advisory-install.test.ts changelog.d/
plant-parent: scripts/release-local.sh repro_artifact [a]
GOAL: Install a byte-proven advisory release with legacy claim protection and valid create available.
NATIVE: Non-author boundary recheck at scripts/release-local.sh:1222 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam repro_artifact at scripts/release-local.sh:1222; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Do not require scoped enforcement, grade rollout or Link Apply for advisory exposure. Capture durability under HOLD is unknown; advisory release clears only route safety and current usable preview. Independent gate/rollback smoke exact release ID.
BEST: Installed tool stores one safe unready issue and invokes both printed commands; native claim denied and ready twin reaches its test build; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Install the old readiness-veto binary; unready intake cannot read back a durable ID. This is the isolated fault a green test must rule out.
OUTPUT: advisory-install-evidence
INPUT: package-repro/package-repro-evidence, create-advice/create-advice-evidence, gate-plane-parity/gate-plane-parity-evidence, advisory-register/advisory-register-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Installed tool stores one safe unready issue and invokes both printed commands; native claim denied and ready twin reaches its test build: `bun test tests/cli/planlink-advisory-install.test.ts -t '^control advisory-install$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Install the old readiness-veto binary; unready intake cannot read back a durable ID; TARGET: `bun test tests/cli/planlink-advisory-install.test.ts -t '^plant advisory-install$'` -> rc 0
- [ ] [a] [live] Installed advisory smoke for selected release and isolated native tracker; TARGET: `bash scripts/planlink-install-smoke.sh --installed` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### rollback-lane — W8b: rehearse actual protected rollback under broken grade lookup
type: task
priority: 1
labels: mission:planlink
depends-on: advisory-install, effect-land, policy-mode
existing: (new)
discovered-from: (none)
WHAT: (a) Run prior-approved one-way change limited to advisory under existing exact route, with hold remaining red. Covers PL-01 PL-02 PL-08 F12 F29.
paths: scripts/planlink-rollback-smoke.sh tests/cli/planlink-rollback-lane.test.ts changelog.d/
plant-parent: src/land.ts landDispatch [a]
GOAL: Run prior-approved one-way change limited to advisory under existing exact route, with hold remaining red.
NATIVE: Non-author boundary recheck at src/land.ts:4313 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam landDispatch at src/land.ts:4313; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Reinstall only a qualified capture-safe predecessor; absent one keep activation on HOLD and prepare a compatible recovery build. No expiry can lift an independent hold. TARGET: Publish RollbackEvidenceV1 = {v:1,effectRepo,releaseId,installedCandidate,verifiedAt,verifier,verifyReceiptId,verdict:'PASS'|'HOLD',elapsedSeconds,advisoryConfirmed:boolean,independentHoldRetained:boolean,validUnreadyCreateSaved:boolean}; actual protected readback from rollback-lane, bound exact candidate and release, no generated fixture accepted as operational authority. Reuse existing exact verified receipt readback; pass versioned fields, not a new file convention.
BEST: Protected readback reports advisory within 15 minutes and still stores safe unready work while independent denial remains; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Force failed grade lookup and require its success before rollback; legitimate lowering can no longer happen. This is the isolated fault a green test must rule out.
OUTPUT: rollback-lane-evidence
INPUT: advisory-install/advisory-install-evidence, effect-land/effect-land-evidence, policy-mode/policy-mode-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Protected readback reports advisory within 15 minutes and still stores safe unready work while independent denial remains: `bun test tests/cli/planlink-rollback-lane.test.ts -t '^control rollback-lane$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Force failed grade lookup and require its success before rollback; legitimate lowering can no longer happen: `bun test tests/cli/planlink-rollback-lane.test.ts -t '^plant rollback-lane$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### promotion-census — W8c: observe full per-repo seven-day windows before promotion
type: task
priority: 1
labels: mission:planlink
depends-on: rollback-lane, runtime-differential, native-audit
existing: (new)
discovered-from: (none)
WHAT: (a) Require complete route-separated denominators and zero hard failure before enabling any repo. Covers PL-05 PL-06 PL-08 F07 F08 F12 F29.
paths: scripts/planlink-promotion-window.ts .omp/verify-inputs.json tests/cli/planlink-promotion-census.test.ts changelog.d/
plant-parent: src/planning-score.ts runPlanningScore [a]
GOAL: Require complete route-separated denominators and zero hard failure before enabling any repo.
NATIVE: Non-author boundary recheck at src/planning-score.ts:886 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam runPlanningScore at src/planning-score.ts:886; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Pinned per-repo installed release/window and named verifier; 300 distinct eligible opportunities and 80% slice qualification are gates only in a fully observed cohort. Verified Start/Link and quiet suppression remain separate from enrollment. After evidence only; no automatic writes. Use independently confirmed native IDs for the opportunity denominator and deduplicate retries per observation key. Historical §1 is 169 + 31 = 200 normalized refusal events, not 200 distinct issues; no success or uptake denominator may use gate event counts alone. TARGET: Implement evaluatePromotion(bundle,verifyReceipt): PromotionCensusV1 plus read-only shell entry bun scripts/planlink-promotion-window.ts --verified-window 7d --bundle PATH. PATH is an explicit caller-supplied regular document <=256 KiB in verifier’s owned evidence root; no live repo discovery and no writes. --verified-window other than 7d, missing PATH/bundle malformed => rc 2 INVALID_PROMOTION_INPUT; completed assessment stdout JSON rc 0 if QUALIFY, rc 1 on HOLD, never changes policy. Keep runPlanningScore as the parent witness that scores do not grant authority; do not edit it. Bundle = {v:1,effectRepo,releaseId,installedCandidate,observedWindow:{from,to},expectedRoutes:Route[],verifier,windowReceiptId,audit:NativeAuditV1,rollback:RollbackEvidenceV1,runtime:RuntimeEvidenceV1}. verifyReceipt is the existing exact native non-author verification boundary, invoked for window, rollback and runtime; bind each to effectRepo, releaseId, installedCandidate, verifier and exact supplied evidence bytes, not trust a caller-created string. NativeAuditV1 = {v:1,status,effectRepo,window:{from,to,asOf},partitions:[{effectRepo,state,eligibleNativeIds,eligibleBuilds,qualifiedBuilds,unknownIssueIds,routeCounts:[{route,releaseId,eligibleNativeIds,eligibleBuilds,qualifiedBuilds,unknownIssueIds,hardFailures}]}]}; complete exactly one matching repo partition and calendar-free seven successive UTC days (to-from=604800s, asOf>=to, no premise of SDK clock); any partial input, missing/extra unexpected route opportunity, unknown issue, null denominator, unexpected release or verified hard failure -> HOLD. Rollback must PASS, time<=900s and all three safety flags true. Runtime must PASS, all expected routes covered, zero hard failures. Expected routes nonempty and unique. Same native ID counted once for threshold and slice ratio across retries/routes inside a cohort; use canonical first route for adoption and single final in-window build decision by native issue key for qualification. The report's per-route count rows partition these same globally deduplicated native opportunities; no double-count across route retries. A skipped route cannot be covered by a different repo or release. Use independently read native ids, never event count. Hard failure includes unsafe write, readiness-create veto, unauthorized custody, lost task or lost independent hold. TARGET: Native readback callback for these consumers is an injected boundary, not an installed new authentication service: async resolve(id:string): Promise<null|{repo:string,candidateCommit:string,verifier:string,author:string,stdout:Uint8Array,bodySha256:string}>. Return null on missing, ambiguous, incomplete, unauthenticated or same-base actor readback. Active caller supplies this only from protected owner evidence (verified execute receipt plus trusted exact revision, never a manifest's self-asserted PASS); no alternate inferred authority. repo is canonical known repo ID, commits lowercase full Git SHA, verifier/author canonical base names, ID literal native receipt locator, bodySha256 lowercase 64-hex SHA-256 of the exact UTF-8 evidence bytes. Read-only consumer treats unavailable callback as HOLD, with no fallback or live writes. `evaluatePromotion` lives and exports from the owned script, not runPlanningScore. verifyReceipt is the above resolve callback; check the three distinct receipt IDs on exact repo, candidate, verifier, and independent author, then exact approved body from authority stdout (final JSON line equals canonical candidate receipt body; hash compact JSON bytes excluding own receipt locator). The [after] non-author supplies admitted PLANLINK_PROMOTION_BUNDLE and PLANLINK_PROMOTION_AUTHORITY input files; derive evidence root from their common owned parent; no ambient directory grant. public CLI resolves bundle and authority inputs only under that explicit owned root, rejects symlinks/traversal/outside/missing/oversize/non-UTF-8/shape errors with rc 2 and stdout {v:1,code:'INVALID_PROMOTION_INPUT'}. Fixture tests inject the authority and bounded input; no env needed on [build]. A missing [after] input fails rc 2, not skip. Route is one of convert|intake|verify|lessons|loop|place-exec|repair|tsv|managed-create|quick|bulk. Audit aggregates once upstream; promotion consumes integer counts (not ID arrays) and does no second raw dedup or reassignment. Audit status and partition state COMPLETE|SOURCE_PARTIAL; only both COMPLETE eligible. UTC canonical ISO strings, repo normalized string, release ID immutable exact string, SHA lowercase full Git hex, verifier canonical base string. reasonCodes include SOURCE_PARTIAL, WINDOW_MISMATCH, SCOPE_MISMATCH, ROUTE_GAP, UNVERIFIED_RECEIPT, HARD_FAILURE, ROLLBACK_UNPROVEN, RUNTIME_UNPROVEN, SAMPLE_TOO_SMALL, QUALIFICATION_BELOW_FLOOR; collect all applicable codes, lexically sorted. Missing denominator has null, known empty is 0 and stays HOLD; any positive hardFailures suffices. TARGET: evaluatePromotion is async; shape/parse input failure returns/presents INVALID_PROMOTION_INPUT with rc 2 (not HOLD); unsupported evidence or assessments stay typed HOLD. NativeAudit status or selected partition.state not COMPLETE gives SOURCE_PARTIAL, missing/unknown denominators null; for sound counts copy totals from that exact partition and compare equality to sums across nonaliased selected route rows. Other effectRepo partitions are ignored, never added. An unattributed null partition with unknownIssueIds>0 is SOURCE_PARTIAL because the selected cohort may be affected. Per-route required >0 is eligibleBuilds; unknownIssueIds must be zero for partition and every required route. Missing or extra route in selected exact release → ROUTE_GAP, wrong release/duplicate selected repo, candidate or receipt bind → SCOPE_MISMATCH. WINDOW_MISMATCH: exactly 604800 seconds and audit from/to/asOf inconsistent or inverted/future cut; SOURCE_PARTIAL includes null related totals; UNVERIFIED_RECEIPT: failed authority lookup/digest or same-base author as verifier; HARD_FAILURE: any positive count; ROLLBACK_UNPROVEN: false flag, not PASS or >900 seconds; RUNTIME_UNPROVEN: missing covered route or not PASS; SAMPLE_TOO_SMALL: known eligibleBuilds<300 or zero opportunity; QUALIFICATION_BELOW_FLOOR: valid nonzero count under 80%. Known available totals stay numeric on HOLD (including true zero), missing/partial alone yields null. installedCandidate equals full candidateCommit.
TARGET: Attestation body Window = {kind:'window',effectRepo,releaseId,installedCandidate,verifier,from,to,asOf,auditSha256}, with auditSha256 over compact UTF-8 JSON of its declared versioned object in fixed field order from the producer; Rollback and Runtime use their declared V1 shapes minus verifyReceiptId with kind='rollback'/'runtime' first. Need verified repo/candidate/verifier distinct from protected owner author for all three. TARGET: Resolve through existing run-bound non-author input to the after verifier: existing `omp-kit verify --input` admitted authenticity/custody supplies a read-only authority index via admitted PLANLINK_PROMOTION_AUTHORITY (`authority.json`, {v:1, receipts:[{id,repo,candidateCommit,verifier,author,bodySha256,body}]}, bound to that verifier job before the test). TARGET: Extend the exact export declaration at .omp/verify-inputs.json with PLANLINK_PROMOTION_BUNDLE and PLANLINK_PROMOTION_AUTHORITY needed_by planning:promotion-window; verify uses --input NAME=PATH for each. Both cap 256 KiB; reject mismatch owner/custody. Run-bound checks isolate accidental reuse, not a same-user security boundary; independently trusted owner still supplies the protected receipt. No detached path or self-asserted directory is authority; input missing/not admitted => UNVERIFIED_RECEIPT. Index lookup exact ID and rejects duplicate/missing IDs. Parse exactly one compact JSON body per index row, UTF-8 bytes with declared key order, no trailing LF; use the digest over that body, then compare type and exact fields. Bundle cannot supply or override index. For the unit controls inject this lookup directly so red does not rely on setup. Do not author any authority file as product state; caller binds incoming receipts from protected native verify under its existing owner route.
TARGET: PromotionCensusV1 = {v:1,effectRepo,releaseId,installedCandidate,window:{from,to},verdict:'QUALIFY'|'HOLD',reasonCodes:string[],eligibleNativeIds:number|null,eligibleBuilds:number|null,qualifiedBuilds:number|null}. Require >=300 distinct eligible would-build opportunities with >0 per expected route and 5*qualifiedBuilds >= 4*eligibleBuilds, native-confirmed unknown/missing = 0. Window fixture A 300/240 and no gaps passes; equally sized B with 239 qualifies fewer than 80% and stays HOLD even beside A. A more qualified A2 makes pooled implementation falsely pass B; test separately. After box runs against authorized real bundle injected through PLANLINK_PROMOTION_BUNDLE, not a private HOME default or fixture. First implement typed bundle wrapper and per-repo validation, then replay control and pooled mutant, then check live candidate in approved post-install evidence lane.
TARGET: RollbackEvidenceV1 = {v:1,effectRepo,releaseId,installedCandidate,verifiedAt,verifier,verifyReceiptId,verdict:'PASS'|'HOLD',elapsedSeconds,advisoryConfirmed:boolean,independentHoldRetained:boolean,validUnreadyCreateSaved:boolean}; actual protected readback from rollback-lane, bound exact candidate and release, no generated fixture accepted as operational authority. RuntimeEvidenceV1 = {v:1,effectRepo,releaseId,installedCandidate,verifiedAt,verifier,verifyReceiptId,verdict:'PASS'|'HOLD',coveredRoutes:Route[],hardFailures:number}; exact real boundary differential including actual effects, never model-only.
BEST: In-scope complete window per repo qualifies; missing opportunity, partial sample or absolute native gap returns HOLD without pooling; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness. ORACLE files are examiner evidence beside the versioned plan; no runtime import or requirement to retrieve them on parent. The explicitly described isolated fixture and expected native/typed difference above are the runtime oracle. Apply product behavior only in listed paths.
WHY: Pool separately unqualified repo window with another repo; the weak cohort falsely qualifies. This is the isolated fault a green test must rule out.
OUTPUT: promotion-census-evidence
INPUT: rollback-lane/rollback-lane-evidence, runtime-differential/runtime-differential-evidence, native-audit/native-audit-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md, REVIEW_r3_muse.md, REVIEW_r3_glimmer.md
ACCEPTANCE:
- [ ] [a] [build] control: In-scope complete window per repo qualifies; missing opportunity, partial sample or absolute native gap returns HOLD without pooling; TARGET: `bun test tests/cli/planlink-promotion-census.test.ts -t '^control promotion-census$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Pool separately unqualified repo window with another repo; the weak cohort falsely qualifies: `bun test tests/cli/planlink-promotion-census.test.ts -t '^plant promotion-census$'` -> rc 0
- [ ] [a] [after] Complete seven-day per-repo installed observation and non-author review; TARGET: `bun scripts/planlink-promotion-window.ts --verified-window 7d --bundle "$PLANLINK_PROMOTION_BUNDLE"` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

```text
### release-policy — W8c: version the scoped activation and qualify installed effects
type: task
priority: 1
labels: mission:planlink
depends-on: promotion-census
existing: (new)
discovered-from: (none)
WHAT: (a) Switch all covered new PLANLINK consumers together for a qualified repo without restoring a create veto. Covers PL-01 PL-02 PL-08 F12 F20 F29.
paths: .omp/plan.toml tests/cli/planlink-release-policy.test.ts
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
GOAL: Switch all covered new PLANLINK consumers together for a qualified repo without restoring a create veto.
NATIVE: Non-author boundary recheck at src/plan-gate.ts:213 (source pin 10b1729cb7cd3b2bd90062d43918206d4f37808f).
EXISTING: Extend the owner seam evaluatePlanGate at src/plan-gate.ts:213; bind original Astra and DeepSeek review evidence instead of author-generated expected output.
DECISION: Repeat installed and exact protected effect readback; a gap holds only affected repo promotion. When rehearsal says HOLD, no enforcing policy edit or production trace is claimed. Never count a review, local fixture or candidate config as release evidence. TARGET: Consume PromotionCensusV1 {v:1,effectRepo,releaseId,installedCandidate,window:{from,to},verdict,reasonCodes,eligibleNativeIds,eligibleBuilds,qualifiedBuilds}. QUALIFY binds one exact repo/install/window and named trusted approval; absent or cross-repo HOLD cannot enable policy.
BEST: Effective protected mode replays installed native capture, claim, pipeline, commit/push/land and unchanged independent deny on the exact release; witness the independently reviewed contrary result before any live effect.
Pitfalls: Synthetic cases only, exact parent, no empty selection or generic fallthrough, no live tracker writes from the acceptance harness.
WHY: Leave one old whole-export veto conjunctive; unrelated churn still refuses an otherwise qualified scoped effect. This is the isolated fault a green test must rule out.
OUTPUT: release-policy-evidence
INPUT: promotion-census/promotion-census-evidence
ORACLE: REVIEW_r2_astra.md, REVIEW_r2_deepseek.md
ACCEPTANCE:
- [ ] [a] [build] control: Effective protected mode replays installed native capture, claim, pipeline, commit/push/land and unchanged independent deny on the exact release: `bun test tests/cli/planlink-release-policy.test.ts -t '^control release-policy$'` -> rc 0
- [ ] [a] [build] planted: Planted negative: Leave one old whole-export veto conjunctive; unrelated churn still refuses an otherwise qualified scoped effect: `bun test tests/cli/planlink-release-policy.test.ts -t '^plant release-policy$'` -> rc 0
NO-CLAIM: No live conversion, approval, or authorization to use the resulting build outside the owning release guard.
```

**DAG (computed from direct edges).** 69 items, 121 edges, one sink `release-policy` reaching all 68 predecessors. Ready set 12; widest earliest level 12; maximum precedence antichain 23; longest chain 20 items. Critical chain: proof-model → readiness-core → claim-update → claim-preflight → claim-before-mutation → claim-shim → claim-hook → store-hook → capture-codec → writer-transport → producer-events → writer-convert → writer-reconcile → audit-join → native-audit → miss-repair → chief-readback → runtime-differential → promotion-census → release-policy. Native audit is a direct input to promotion; preview remains independent of W0 claim preparation. Actual parallelism is lower under same-path, tracker and release constraints.

## Round-1 dispositions

Input and review evidence rechecked before revision: Fable `94f61e9985633a1373f84bb4160691e06e74b3fd79586f72da310ffeb0a73923`; Muse `08a94dc352437555a7dcfb8fdd0b194e647500e70d4cbcfb80b4ab40daa5b221` (its quoted SHA has a transcription error; actual reviewed v1 is the exact hash above). A revision accepted with narrower design is labeled applied only when it resolves the objection; unneeded/unsafe proposed mechanisms have their reason below. This is not examiner approval of v2.

| Reviewer | Rev ID | Disposition | Reason after evidence recheck | Section |
|---|---|---|---|---|
| Fable | 1 | Applied | Native kickoff parser expects four named sections and exact five-column `## Tests`; separate behavioral table and convertible items replace phases-only shape. | Intro, 7, 9 |
| Fable | 2 | Applied | Independently counted 79 ledger evals, zero reason-free; configured plan paths and lack of reviews mean three controls, not hope. | 2, W0b |
| Fable | 3 | Applied | The two v1 equality checks are broad; separate provenance from freshness and require rooted projections under churn and real change. | 2, 7 |
| Fable | 4 | Applied | Recounted 200 refusals in 3.02 days; Joshua's later -36 resolves the decision, so no alternative requiring asking him again. | 1, F14, W0 |
| Fable | 5 | Applied | Preflight header is author feedback; qualify actual scope in commit-msg, push/land, claim and fresh build, not the build label, with plan-only bootstrap. | 2, W6 |
| Fable | 6 | Applied | Existing result can be all defaults; route-specific at-create chosen threshold and independent non-build drift audit. | 5, 7 |
| Fable | 7 | Applied | Update lint can refuse content writes; rank non-content stores and require CAS/restore; reject description-edit fallback. | 1, native-store |
| Fable | 8 | Applied | Public remote HEAD/raw docs reachable; use current FrankenSQLite successor, corrected ranges, one BAR denominator. | 3 |
| Fable | 9 | Applied | Reproduced 35 exact states / 229 P7 snapshots, separate non-observed risks; add exact named gates, owners, and numerator not altered by enforcement. | 6 |
| Fable | 10 | Applied | Rechecked longest real 62-byte ID; one pending stub under existing mission, stable answer/resolve, cache only on create, actual byte cap. | 7, 8 |
| Fable | 11 | Applied | >800-line cap, meaningful model before effect, advisory first; W0 first per -36, public advisory release before full gate. | 7, 9 |
| Fable | 12 | Applied | Store mode and measure actual landed/installed rollback. A local expiring override could auto-re-enable divergent policy: reject that subproposal; hold promotion when actual protected rollback is too slow. | 7 |
| Fable | 13 | Applied | Re-read same inode and different repo plans; partition by scoped effect/origin, not tracker cwd or `source_repo` alone. | 2, 5 |
| Fable | 14 | Applied | Verify current score lacks `--mission`, native next takes `--role`, `repro check` uses byte compare, and 1−0.05^(1/300)≈0.994%. | 2, 5, 7, 8 |
| Muse | R1 | Rejected | Invalid v1 object confirmed; proposed correction is still a local save commit, not public; use the reachable superseding S spec instead. | 3 |
| Muse | R2 | Applied | Guard constants/emission and real shell create handoff exist; envelope parsing is not refusal. | 1 |
| Muse | R3 | Applied | Current 3e is line 48, not the earlier 3c/3d range. | 6 |
| Muse | R4 | Applied | Chief private skill source actually found and anchors re-read; do not imply public kit has a chief daemon. | 5 |
| Muse | R5 | Applied | Real cited writer/claim and effect seams require actual scope, path and expected-output witness; optional declarations never qualify. | 1, 2, 7 |
| Muse | R6 | Applied | The sampled carrier and plan-authorship classes are real; use existing receipt and pure plan path, never a product mutation exemption. | 1, 2 |
| Muse | R7 | Applied | Installed help does not register any of the proposed Start/Link/Audit/Policy verbs; proposed labels and first install gate are explicit. | 8, W1 |
| Muse | R8 | Applied | Both plausible and measured rows retained; named removal parity and a measured single success line; reject vague TBD direction. | 6 |
| Muse | R9 | Applied | Native roots share one inode; invariant keys include distinct valid effect/origin repo when observable. | 2, 5 |
| Muse | R10 | Applied | Fable replay confirms 900/93 in one cut, returned population varies; label estimates and freeze native joins before comparisons, don't mix 901. | 5 |
| Muse | R11 | Applied | All-start 60s numerator has denominator of all attempts; tail among successful saves is separate and censored states explicit. | 5, 7 |
| Muse | R12 | Applied | Public and private consumers use one bounded native read-only audit over records already written; no additional store. | 5, W4 |

## Round-2 dispositions (final)

Rechecked exact v2 and review hashes, tagged box/admission exports, origin source pin and named anchors, decision ledger, all four SOTA brief hashes, and native restore result above. For Astra, A1–A8 are its eight review sections and A9 is its minor evidence/citation block; A10 separates its strongest extra prescribed witness from planned product testing. For DeepSeek, R1–R8 are its eight diffs (F1–F10 mapped); R9–R14 separately disposition its question-answer prescriptions or citation-only details not in those diffs. Rejected means not accepted as proposed, not removed without a replacement.

| Reviewer | Revision | Disposition | Rechecked evidence and resolution |
|---|---|---|---|
| Astra | A1 role pair, outcome grammar, prior art, test overlay | Applied | v0.2.224 exported `judgeItem`/admissibility expect leading role; explicit WHAT/WHY/prior-art/paths and commands, all data preserved through native conversion. Tests describe reached controls and separately killed mutants; pipeline BLOCKED rc 0 is not guarded claim rc 4. |
| Astra | A2 pre-mutation guard, full matrix and atomic release | Applied | Pinned pipeline `1701/1707/1711` transfer precedes check. First product slice moves incumbent checks before transfer/reserve/spawn; W0 split into compatibility additions and packaged cutover. Board, raw native, manual, OMP, resume and actual effects explicitly separate. |
| Astra | A3 probe, native capture, registration and ordering | Applied | Native br 0.7.6 destructive-to-trailer but harmless isolated rewrite/restore gave HOLD. Capture→transport→writers→join; identity/catalogue→handlers→installed command→result-time prompt. No immutable conclusion from CAS and no fake current external ref authority. |
| Astra | A4 issuer and locality | Applied | `src/plan-gate.ts` incumbent whole-input gate and `src/planning-convert.ts:386–398` content-only slice; independent approved issuer and applicable per-case closure precede gate; preserve goal receipt recheck. |
| Astra | A5 Lean non-vacuity and proof before consumers | Applied | Lean research independently verified; W1 exact theorem/definition audit, constructive positive witnesses, separate mutant failures before production differential, no claim of execution. |
| Astra | A6 partition, real writer and owner sizing | Applied | Pinned source counts and exact owner paths, per-writer causes, split over-cap and same-path sequencing. Private/CFS/config proof in their owners, no foreign public tracker apply. |
| Astra | A7 independent method and recovery loop | Applied | TA SHA now binds DeepSeek cross-lab correction; route producer before exposure, seven-day reread, skill evidence before next independent freeze, explicit causal amendment and honest uptake denominators. |
| Astra | A8 real release/parity and rollback | Applied | `scripts/release-local.sh:1220–1231` dry-run skip and same producer; actual two-host artifact, installed-live box and executable `[after]` window readback. Safe-capture-capable rollback preserves independent hold; no universal fuzz no-write result. |
| Astra | A9 timing, anchors, reach and Emanuel evidence | Applied | Rechecked pinned tag/origin/current source coordinates; nearest-rank 190th vs 191st, placement emits argv and next only prints; citations preserve public upstream principles without borrowing implementation claims. |
| Astra | A10 active product proof prior to reviewing a plan-only revision | Rejected | Dry-run native consumer and deliberately mutated role twin replayed in owned scratch; actual unsafe/late custody product mutation proof belongs to `claim-before-mutation` and existing incumbent authorization, not allowed by plan revision. Do not call plan lint delivery. |
| DeepSeek | R1/F2/F4/F9 exact code delta and advisory renderer | Applied | `scripts/br-update-lint.py:861–901` already checks prior art/replayable; enumerate remaining create findings, demote readiness only, sole result-time renderer, no new W0 PLAN_LINK refusal. |
| DeepSeek | R2/F1/F5 W0 routing and Board distinction | Applied | `src/preflight.ts:376–444`, `src/bead-pipeline.ts:1701–1711`, shim, hook, recommended command versus effect, Board lease and raw terminal boundaries mapped and owned. |
| DeepSeek | R3/F3 cap and separate adapters | Applied | Pinned module counts and zero-growth/extraction per donor; shared source writes ordered; all protected effect writers split. |
| DeepSeek | R4/F3 split duplicate/P0 and extract safety | Applied | `scripts/br-create-guard.py:240–265` separate advisory behavior; secret detector in the existing agent-mail guard is a closure and needs explicit extraction. Preserve ordinary native failure/unsafe distinctions. |
| DeepSeek | R5/F6 native probe before wiring | Applied | Native br 0.7.6 stale CAS rc 6; fresh restore showed one ID, retained current selected note/ref but lost original trailer. PASS/HOLD contract and actual HOLD carried forward; advisory remains available. |
| DeepSeek | R6/F9 one renderer | Applied | `extensions/prior-art.ts:231` currently recognizes pre-call create text; only result-time advice renders, correlated by confirmed ID and invocation, with competing-emitter test. |
| DeepSeek | R7/F8 Lean adequacy and locality | Applied | `lake check --paranoid`, `Audit.lean`, allowlist measurement, injected sorry/axiom and genuine unrelated-write preservation in W1 proof family; assured positive cases separate from absence. |
| DeepSeek | R8/F7 owning repo controls, plants, and release | Applied | Exact local provenance for CFS/private/config, proof after consumers, uncovered path and independent hold split, register/package/install/rollback/window distinct. |
| DeepSeek | R9/F10 stale code coordinates and graph terminology | Applied | Pinned origin code `10b1729c…`; exact tag used only as mechanical checker. Items not called leaves; proof ladder and release sink follow computed graph. |
| DeepSeek | R10 first storage experiment | Applied | Non-product native probe run and kept earlier than any writer change; distinct from first product build. |
| DeepSeek | R11 ship save-valid-create before receiver parity | Rejected | Incumbent pipeline transfer before check and direct native bypass showed risk; first build is Astra’s pre-mutation guard, compatibility receivers precede any live switch. The product never refuses readiness at create after switch. |
| DeepSeek | R12 dependency from owner lane to public `qualify-controls` | Rejected | Native convert projects one tracker/local DAG; different repo approvals and public build exports cannot grant foreign scope. Public join instead consumes independently reviewed owner receipts; private/CFS run and verify their own real control. |
| DeepSeek | R13 `--if-unchanged` alone as atomic original store | Rejected | Stale CAS test guards a current row; native restore contradicts immutable original. Keep capability explicitly held rather than infer the guarantee. |
| DeepSeek | R14 “one cycle” for every previously accepted route without consumer replay | Rejected | Existing placement is preview argv and reconciliation is later read-only join; `create-advice`, census and proof formerly bundled distinct consumers. Use separately checkable producer and readback items as above. |

## 10. Round-3 dispositions (final)

Rechecked v3 and both review hashes, pinned source lines, the draft BAR bytes and separate exact approval, upstream HEADs and source ranges, all four TernRestore research hashes, the native raw-claim precondition in owned scratch, and the exact UTF-8 formatter examples. Earlier dispositions are historical. The next step is non-author sign-off on these bytes, not another full review round unless a material issue is identified. The v4 review sign-off instruction is superseded by the check-1 repair below; the author does not sign.

| Revision | Status | Re-checked evidence and change |
|---|---|---|
| Glimmer 1 | Applied | At `10b1729c`, preflight 408–443 checks status, identity, gated labels/WIP, not readiness; pipeline 1701 updates holder before 1707 preflight and 1711 native claim. Put readiness-core → claim-update → claim-preflight → claim-before-mutation in the actual graph, after the relevant formal foundation. |
| Glimmer 2 | Applied | Absolute native br 0.7.6 in scratch returned rc 0 and installed `in_progress` for a safe issue lacking acceptance. Added distinct raw-claim plants with refusal/no-reserve/no-spawn oracles at both the receiving guard and protected effect; did not claim the new product tests ran. |
| Glimmer 3 | Applied | The measured v3 rewrite/restore lost the original answer even when issue ID and current note persisted. HOLD copy says original not verified and exposes only preview; Apply registration and current dispatch need verified PASS; no overwritten provenance. |
| Glimmer 4 | Applied | BAR file lines 1–3 and 74 are draft/candidate wording. Its computed SHA exactly matches Joshua’s separate J-2026-12-18-53, which approves consensus and J1–J9; gate issuance on that exact trusted approval. Do not downgrade proven J rows or infer a stamp from the draft itself. |
| Glimmer 5 | Applied | Measure the final UTF-8 output. The suggested 70-byte overflow premise is false (532/536); retain it as a below-budget control and use a 100-byte fixture (622/626) to kill missing overflow handling. Drop the entire optional candidate line first, never truncate argv. |
| Glimmer 6 | Applied | `tokenRanker` is read-only at the source seam; removed identity’s claim-preflight edge, so catalogue/preview can progress independently. Recomputed measured graph from actual dependency fields. |
| Glimmer 7 | Applied | Pinned existing detector is `kit-no-plaintext-secret`; native safety plant names the literal API-key assignment class and existing `plaintext-secret-fire`/`plaintext-secret-near` fixture pair, with named refusal and zero rows. No credential-shaped string reproduced. |
| Glimmer 8 | Applied | Re-read all consensus and J rows, including J1’s merge. Added explicit applicability, evidence and N/A rules with a mandatory-row omission plant, and never issue PASS on UNKNOWN. |
| Muse 1 | Applied | `git ls-remote` and raw read returned rc 0 for `beads_rust` HEAD `02ba6475…aca20`; v3 already used that exact SHA, contrary to the review's copied hash. Retained it and added the independently checked 15–40, 116–130, 235–244 and 367–402 witness. |
| Muse 2 | Applied | `git ls-remote` and raw fetch returned rc 0 for actual `frankensqlite` HEAD `4f36cb51…1548`, 18,231 lines. The exact old v3 pin also fetched with identical content, contrary to the reported broken pointer; map the plan to current verified HEAD and retain historical framing. |
| Muse 3 | Applied | Pinned `br-shim` line 89 is SHIMHELP1 commentary; cite real argv dispatch 106–186 and claim gate 377–412. |
| Muse 4 | Applied | Recomputed exact v4 textual golden: 508/512 UTF-8 bytes after substituting the observed 62-byte ID and three complete 48-byte refs. Removed the stale v2 total. |
| Muse 5 | Applied | Pinned shim 432–440 warns through on bare claim for lint rc outside 0/4, while explicit activation fails closed. Route matrix now names this and missing readiness in shared preflight. |
| Muse 6 | Applied | Rechecked current S headings from raw source: §16 15909, §17 16351, §17.7 16729, §17.8 16833, §21 17788, §22 18002. No outstanding UNVERIFIED marker for these spans. |
| Muse 7 | Applied | J-2026-12-19-33 and existing G3 specify Lean, not an optional final adapter. Product landing per wave requires exact-candidate relevant frozen proof, including W0; move the kernel dependency before W0. W7 remains trusted CI wiring/assembled replay. |
| Muse 8 | Applied | §1 reports 200 normalized events not distinct issues. Both audit join and promotion census independently count native-ID opportunities and deduplicate retries; event count is not the denominator. |

## 11. Check-1 repair (v5)

| GapGrill finding | Disposition | Rechecked boundary and revised contract |
|---|---|---|
| Missing join and retry inputs | Applied | Writer reconciliation defines the bounded snapshot, native/effect keys, producer invocation tuple, trusted failed-run origin and previous verified repair inputs. The receiving item restates the typed shape and exact reducer fixtures. |
| Missing-page plant had no completeness oracle | Applied | Native br 0.7.6 scratch list returned rc 0 and the pagination envelope with total=0, limit=0, offset=0, has_more=false for an empty tracker; nonempty `total` matched all three exact IDs. Read once with caps, require the native envelope’s total/provenance, then normalize, manifest and chunk inside one capture. A terminal empty capture has an actual zero-row page; a missing interior index fails independently against the manifest and keeps only lower-bound counts. |
| Wrong Board seam | Applied | `boardEventsAfter` is for wakes, not the audit. Native inventory decoder, bounded producer event and exact causal run are separate source seams; audit joining is pure. |
| Same dependency-contract ambiguity downstream | Applied | Specify exact public audit, repair, owner tick, and promotion handoffs, expected failures and independently replayable fixtures in the affected items; retain no new persistent audit store. See the standalone item contracts, not neighboring narrative. |

Planning-Review: {"author":"chief's lanes","reviewer":"GapGrill","evidence":"PLANLINK_v5_REVIEW_GAPGRILL.md","elapsed_minutes":12,"budget_minutes":30,"open_objections":[],"marginal_value":"No material objection remains; audit-join alone is buildable, the 69-item DAG has no cycles and one consumed terminal sink, sampled decisions state reasons, and v4 to v5 changes are bounded.","delivery":{"kind":"release","integration":"promotion-census","release":"release-policy","optional":[]}}

# Conveyor: from replayable bead to independently verified close — v6

## What it is

The end-to-end repair and qualification plan for J-2026-12-19-30. This round changes the plan, not the driver, authority, enrollment or tracker. Preserve the checked manual route while proof is built. The published baseline is **22/357 recorded CLOSED (6.16%)**; reopened **first attempts are 4/107 CLOSED (3.7%)**, not a hand-free cohort. Source pins and denominators are below.

## Who uses it

Planners get all evaluable admission errors and one actionable next command without losing the ability to file ordinary tasks. A builder works one sealed, replayable slice. A qualified independent reviewer judges the exact candidate; the route operator can see where it stopped, who owns it and what can lawfully resume. A non-author verifier sees the published bytes and original obligations. A new repo owner can install the same control plane without a private chief loop.

## End state

```mermaid
flowchart TD
  A[Plan, paired oracle, exact scope] --> S[Installed selector; read-only preview]
  S --> G[Admission: stop, policy, budget, stable attempt and one fenced holder]
  G --> B[Build, seal, portable replay]
  B --> R[Exact independent review and high-risk second vote]
  B --> Q[Hosted exact-head CI or authorized exact local proof]
  R --> L[Join ordered required proofs; conditional native publication]
  Q --> L
  L --> V[Authoritative publication readback; non-author verify original build boxes]
  V -->|live required| I[Park same attempt; signed install and exact live evidence]
  V -->|code only| C[Recheck original obligations; one native close]
  I --> C
  C --> S
  G -. interruption .-> D[Read-only reconcile exact intended effect]
  L -. lost reply .-> D
  C -. lost reply .-> D
  D -->|causal effect observed| N[Advance same attempt only]
  D -->|definitively settled non-effect| N
  D -->|old request pending, unknown, foreign or stop| H[Hold; retain custody/evidence and name owner]
```

## Constraints

J-2026-12-19-36: safe intake/creation remains available; no unresolved plan authorizes a native build claim or a build start. Re-evaluate at both acts with the shared exact comparator. Make the typed refusal actionable, not a policy override. J-2026-12-19-38: a Clean scratch conversion does not authorize a goal, tracker mutation, or construction; the sole next action is independent review of these exact bytes. No `Planning-Review` record is issued for an author draft.

No fresh mutation when stop is set, authority is unproved, or an earlier request may still commit. Never downgrade hosted proof because it is unavailable. The tracker and remote are truth sources, not a log's PASS string. Hard limits: one fenced holder per effect, provisioned disk and spend before claim, no live external mutations in tests, and existing approval boundaries on all real writes. Lean is CI/build only. Qualification is per registered repo and route, not fleet-wide. Dry-run conversion is not admission. TARGET: The durable reviewed plan goes at `docs/plans/PLAN_CONVEYOR_v5.md` at its own reviewed commit; this scratch copy supersedes nothing. Source changes and admission require a separately bound non-author review.

## Evidence and measurement conventions

E0/E4 originals are needed at promotion: the integrator copies the frozen E0 JSON and original R2 evidence to the repo evidence path, compares original hashes, keeps E4's inline list and frozen export, and reviews the resulting final bytes. Scratch paths are locators in this review, not durable release inputs. Do not promote this draft or imply the archives already landed.

- **E0 (publication baseline):** `var/agent-tmp/conveyor-evidence-20261220.json`, SHA-256 `27690b443788b2543b014a5ae1f492414b9801da2e4e25706a45c194df59893b`. Frozen 2026-12-20 brief, ledger-mtime trailing window. 357 attempts: 243 BLOCKED, 58 PARKED, 23 CANCELLED, 11 DEFERRED, 22 CLOSED; companion 21/231, private kit 0/26, CFS 1/88, SkillGrowth 0/12. E0 day buckets report no closes on or after 12-19; 12-19 has seven blocks. E0 is not a fixed test-batch cohort, distinct-bead yield, proof of hand-free continuation, or an experiment. `E0.manual_route` reports a separate 30 checked manual closures across three goals at the chief's 06:04Z cut; neither add those to nor subtract them from 357.
- **E1 (reopened ledgers):** read the four roots listed by E0, parse `*.json` recursively and keep JSON objects with nonempty `state` and UTC mtime date 2026-12-06 through 2026-12-20 inclusive; role/replay outputs without a state do not qualify. Keep archived attempts separately and bucket using the containing root (the ledger's `repo` field may point at another code repo). 352 readable attempt rows: companion 231, private 21, CFS 88, SkillGrowth 12; round-1 scan claim rechecked: 547 JSON paths visited, 352 selected, zero recorded OS/JSON failures. For a flat `root/*.json` scan only, 350 rows (private 19). The two extra recursive rows are private nested records ompkit-hhqsz attempt 2 (replay-fail) and ompkit-hhqsz head (ROLE_TIMEOUT). E0→E1 differences are entirely in private root totals, not explained beyond that: 2 needs-spec, 1 ROLE_TIMEOUT, 1 packet-invalid and 1 reservation deferral are no longer recoverable in this scan. E0 has no frozen member list, so don't ascribe file loss/deletion or a particular mtime change. E0's top 25 sum 323; 11 BLOCKED and 1 DEFERRED remain by class and match the 12 E1 singleton rows; with CLOSED this accounts for 357 with no residual count, but individual tail names are E1 corroboration, not proof E0 retained those exact files. Literal UTC 12-20 E1 had six terminal rows (4 needs-spec, 2 plan-gate) with no `gates:` marker, not a downstream stage sample.
- **E2 (prior art):** companion `947b07e60b7b006f610ba97c558a420383ba6aaf:docs/factory-floor-map.md` §§4,7,8 (2026-12-09/10); older controller/station counts are diagnostic, not denominator inputs. Adopt native wrappers/adapters instead of authoring another scheduler. Existing reader/station test paths are enumerated in the fix sequence.
- **Q6 (v6 launch/rehearsal parent):** `origin/main` at commit `07aead901de251757942993ca866b327e9d10680`. Q5 remains the round-5 measurement base; the checked plant anchors retain their same source entrypoints.
- **Q5 (v5 historical rehearsal parent):** `origin/main` at commit `3dde75cfb50c7d43277f820d5aac553375695706`. Q4 = `360d115cb37e7cbdc0ce36b9af003288417f4a99` is the round-4 source locator; Q = `10b1729cb7cd3b2bd90062d43918206d4f37808f` and P/PG = `673e04eb44fc1c5324786b8214b5718edecf3f57` are earlier locators. The release predicates use tag v0.2.224 (`7e6eb443ae67f6a3df7fc69ba2821aa3a7fe606e`), not a mutable checkout or the launch parent. Re-resolve the exact direct parent at build/admission; scratch checks do not authorize a protected effect.
- **E3 (authority):** `~/.agents/AGENTS.md` conveyor section; Joshua decisions under `omp-kit-orchestration/decisions/joshua.jsonl`: lines 1615 (J-2026-12-18-39), 1650 (-19-10), 1664 (-19-24), 1670–1673 (-19-30 through -33). **E4** is the frozen bead list in Appendix A. **Observed** = ledger/installed help or code at the described pin; **target** = proposed contract, not today's behavior. Citations of an unqualified specimen such as `cfs-x.json` resolve under the root's `var/pipeline`; prefixes `private:`, `CFS:`, and `SkillGrowth:` disambiguate; otherwise companion.

**E1 producer, read-only:** under Python 3, read `docs/plans/conveyor/conveyor-evidence-20261220.json` for the `roots` array (E0 sha256 27690b443788b2543b014a5ae1f492414b9801da2e4e25706a45c194df59893b); `for root in roots: for p in Path(root).rglob('*.json'): stat mtime; if the UTC date is in [2026-12-06, 2026-12-20], json.loads(p.read_text()); retain dicts with a nonempty state`; count errors explicitly, group by physical root and keep raw path. R1 re-execution rc 0: 547 visited, 352 eligible, zero recorded failures; 351 unique `(root, bead, attempt)`, 350 `(ledger.repo, bead, attempt)`. All 21 private-root rows identify the companion code repo. Neither key is a causal identity: private top-level and nested attempt-2 `ompkit-hhqsz` disagree; companion/private `ompkit-1ra0d.160` do too. A moved pointer is not a second attempt. E0's “14 days” spans 15 inclusive date labels; its precise producer clock and missing member IDs are not recoverable. Do not pool E0, E1 or E2.

**E5, v0.2.217 regime split.** `git tag --contains b0c2daf43b --sort=version:refname` and the same for `f4af8bc74c`: both output v0.2.217 first, rc 0 (2026-12-20). Only 47/352 ledgers have `landObservation.client`; the all-state columns below are therefore **time proxies**, not a fabricated per-kit census. Inclusive pre/proxy cutoff is the timestamp of the last old-default-budget ledger, 2026-12-18 06:35:16.897860 UTC: 235 earlier incl. boundary, 5 CLOSED; 117 later, 17 CLOSED, all under plan-gate shadow; no enforcing close is established by those 17. The later exact first-attempt subset is 3/34, with 20/34 stopped at admission (Fable R2 evidence). Three later F09 attempts still ran land client ≤0.2.216; none is recorded at ≥0.2.217 and 12 later different-tip observations CLOSED. Direct build kit attribution for old rows is unknown. Since UTC 12-19, 8/8 attempts stopped before builder (4 needs-spec, 4 plan-gate); in the later 117, 31 were needs-spec or plan-gate. `git show -s --format='%h %ci %s' afda4be13c` dates the plan gate 2026-12-17 23:53:09 -0700 = 12-18 06:53:09 UTC. The old default cap and clean-successor false negative keep regression coverage, not speculative new repairs; CFS `land-1` and old packet refusals are **not** called fixed (no CFS attempt after the cutoff).

**First-attempt baseline:** companion 4/73, CFS 0/25, private kit 0/6, SkillGrowth 0/3. 107 first-attempt records and 107 distinct beads; 27 lacked admissible specs. Compare directionally, not as the denominator for promotion. Current producer measurements: 78 nonempty land qualification samples, median 47.5 s, nearest-rank p95 142.8 s, max 198.6 s; same 78 land-lease observations median 36 ms, nearest-rank p95 147 ms; review-to-hosted median 511.2 s of 11, max 836.7 s (not isolated CI time). R1's earlier quantile readout was 47.0/140.6 s; neither is a proposed budget. Tokens: 751,047,971 across the reopened attempts, 135,950,629 in the 22 recorded closes (18.1%); 34.1M per recorded close; 6.2M median successful total in the R1 read, not a fundamental lower bound. Cap at the old builder 4M sat near median successful builder use: R1 reports 3.54M p50, 8.80M p95, 11/22 above 4M. F02 37 old-default runs, zero after cut; F03 33 E1 (11 with old 600s builder deadline), 3 later. A wait chart without censored cases and causal station markers is not throughput evidence.

### Station pass-rate method

Event-prefix counts in E1 are `gates:` 279, `builder checkout` 261, `driver replay green` 117, `land lease acquired` 78, `landed ` 26; field counts are candidate SHA 169, review APPROVE 136, land SHA 30, verifier PASS 24, CLOSED 22. Count each predicate at most once per attempt. The headline counts are markers; E1 joins on the same attempt for each ratio below, with no numerator outside its stated predecessor-marker population. These are conditional marker rates, still not true station pass rates because a marker is not proof of entry, result, or causal success. `gates:` → checkout is 261/279 (93.5%); checkout → candidate 169/261; candidate → approve 136/169, candidate → driver replay green 117/169; land lease → landed field 30/78, field → verifier PASS 24/30, PASS → CLOSED 22/24. Each of the four landed-field/no-ordinary-land-event rows is F18; verifier PASS without close is F27 `ompkit-yyrog` or F34 `ompkit-5197gm.2`. A role `PENDING` doesn't distinguish never entered from no result, a `gates:` event isn't a claim receipt, an `admitted by` string isn't successful admission, and a populated land field isn't remote proof. C00 owns typed entry/pass denominators by stage, cause, role instance, repo, route and attempt. C13 owns native close attribution. Publishing true success rates from these proxies would repeat the original failure.

## Station map

| Station / owner | Inputs → authoritative output | Code at source pin | Measured pass/proxy and gap |
|---|---|---|---|
| 0 Intent, plan, conversion, creation / planner + independent plan reviewer | Intent, prior art, exact scopes/paths, planned inputs/outputs, independent plan and slice review, positive and real plant → tracker bead with replayable boxes and `mission:slug`, plan verdict and review artifacts. Legacy local exception if authorized, not a fabricated slice. | `src/planning-convert.ts:1129,1659` `runPlanningConvertApply/runPlanningConvert`; `src/planning-score.ts:886` `runPlanningScore`; `PG:102,174,213` `recordPlanVerdict/readPlanReviewRecords/evaluatePlanGate`; creation guards `scripts/br_create_guard_core.py:78,143–151` and `scripts/bead_lint.py:303–321` (E2 §7). | No total creations/checked specs. Observed loss at next station: 41 needs-spec and 18 plan-gate /357, not creation failure rates. |
| 1 Select / serve controller | Active enrollment and checked tracker-ready input, valid admission, reachable exe, resource/budget capacity, no pause → one nomination then one owned admission, or explicit no-work/deferral. | P:7107 `listServeCandidates`, 7240 `runServe`; service renderer P:6906 `renderPipelineServeService`. | No installed job in the measured domain; no qualified installed sample supplied; historical count unknown. One-shot invocations not separable from E0. Manual start does not prove unattended dispatch. |
| 2 Admit / driver + resource owners | Repo + tracker roots, parent, paths, packet, exact bead revision/plan, volume and identity → `gates:` then claim/reserved scope + checkout ownership; reject all spec defects pre-spend with next argv. | P:6117 `runBeadPipeline`, 6274–6284 spec, 1178 `admissionGates`, 1287 `planAdmissionGate`, 1690 `admit`, 5760 `reserveDiffPaths`. | 279/352 gate acknowledgments (79.3%); 261/352 checkout markers (74.1%; 261/279 following gate acknowledgement). Literal UTC 12-20: 0/6 either. Plan-gate ledger denominator: 85 records carry planGate; 81 configured; 0 passed (63 would-block shadow, 18 enforcing refusals). This is the historical R2 cut; do not treat shadow as a pass. No release-wide denominator. |
| 3 Build + seal / builder, driver seals | Pinned parent and permitted files, replay contract, spend allocation → sealed single candidate with changed-path set/diff identity, replayable evidence, commit/trailer format. | P:2204 `spawnRole`, 2836 `builderStation`, 2879 `checkBuilderOutput`, 2555 `controlRedProblem`. | 169 candidate SHA marks / 261 checkout marks (64.8% proxy; includes reuse and unmatched original starts). |
| 4 Review / independent reviewer, + second decision for high-risk | Exact sealed diff, risk scope and plant → exact independent approval/rework, driver replay, current tracker review gate; no authored claim. | P:3402 `reviewerStation`, 3556 `secondReviewerStation`, 3887 `replayEvidence`, 3837 `inReviewComment`, 3497 `gateCloseSatisfied`. | 136 review APPROVE /169 candidate marks (80.5% funnel proxy); 117/169 driver replay marker (69.2%; recorded anywhere in attempt, final exact pass not inferable from it). |
| 5 Open PR & settle CI / hosted adapter | Sealed head (today after review), current remote head, required checks and repo route → PR identity plus exact candidate check results; local branch yields exact approved local PASS with no PR. | P:4411 `openCandidatePr`, 4617 `landArgvFor`, 4622 `qualifyCandidatePr`; `src/pr.ts:636` `prOpenCommand`. | E1 52/60 green among ledgers with `prCi.state` populated, including 4 red, 3 unavailable, 1 pending; opening per-attempt denominator unknown (25 pr-open blocks in E0). |
| 6 Land & read back / native land adapter | Exact review, current tip, hosted green or approved local CI, land lease → published candidate or separately proved successor, verified on declared target ref. | P:4687 `landStation`, 4986 `reparentCandidate`, 4842 readback refusal; `src/land.ts:4288` `landCommand`. | 30 landed fields /78 land-lease marks (38.5% joined marker ratio; 26 explicit landed event marks, and the other 4 are F18; don't equate recorded field with valid publication). |
| 7 Release / install / use / rollback, only for live-required boxes / release claimant and repo owner | Qualified immutable release source → signed byte-identical artifact, installed identity, original live acceptance or same-authority rollback. A landed bead may park without holding builder paths. | P:5219 `parkAwaitingInstall`, 5313 `resumeAwaitingInstall`, P:5255/5291 `installedReleaseProbe/liveReplay`; `scripts/release-local.sh:555` `install_release`, plus supported repo deploy route. | No per-release denominator in attempt corpus; no `awaiting-install` terminal in E1. Independent train measured through release receipts, not inferred from CLOSED. |
| 8 Verify / independent non-author | Published readback/export SHA, expected boxes and identity → replay disposition for every box, exact non-author approval where required; a fail cannot authorize rebuilding published bytes. | P:5090 `verifierStation`, 5157 `closeStation` native `omp-kit verify` invocation; `tests/cli/verify-published.test.ts`. | 24 role PASS /30 landed fields (80% proxy; role PASS is weaker than validated replay). |
| 9 Close / native verify and tracker | Exact independent complete replay, live evidence if required and tracker conditions → accounted transition ID for CLOSED, release holds/checkout without dropping unresolved work. | P:5157 `closeStation`, 5567 `terminal`, 1386 `releaseCustody`; `src/verify.ts:1340,1381` `verifyBead`, publication and tracker close. | 22/24 role PASS to recorded CLOSED (91.7% joined marker proxy); authoritative end-state count 22/357, manual credit separate. |

**Current route nuance.** Older no-hosted-CI runs lacked required PR evidence and could not take the exception. The pinned `qualifyCandidatePr` at 4632–4646 already attempts PIPECFS1's narrow absent-PR decision + local PASS; if proof is missing it refuses before PR, and an existing PR stays on the hosted path. The bead was marked closed in E0, not proof of every repo's enrollment, signed binary, local producer or actual installed service. Keep the checked manual route in these repos until the same installed candidate is proved for exact local receipt, no PR, and publication readback. F09 is publication-unknown until independent readback; ancestry alone cannot assign a causal writer. See Published-unclosed stock.

## Failure table

Each row specifies an expected observation and owning seam, not a recorded kill. Build proof distinguishes one real parent defect per item; the candidate-side mutation matrix reports all independently named branch kills, and binding tests reuse the underlying case vectors without duplicating plant IDs. E0 and E1 counts are historical; E1 pre/post sums to 235/117. Prospective exposures are not zero counts.

| ID and outcome | E0 | E1 pre / post | Root cause or evidence | Prevent | Detect | Recover | Accountable role, plant and wrong outcome to reject |
|---|---:|---:|---|---|---|---|---|
| F01 BLOCKED:needs-spec | 41 | 26 / 13 | `ompkit-sorpu` no accepted plant, `ompkit-105foo.attempt1` missing `plant-parent`, and CFS `cfs-g41ku.attempt1–3`; P:6274–6284 refuses unbuildable spec before spawn. Existing `scripts/br_create_guard_core.py:143–151` and `scripts/bead_lint.py:303–321` are not equivalent to runtime admission; “no check at write time” is too strong. E1 39 static: 12 no control, 8 no plant, 8 unreplayable, 8 paths omit named files, 2 missing plant-parent, 1 live command missing. | Share parser/preview; show all safely evaluable errors. Ask plan-link question without banning creation; gate executable dispatch on scope and replayability. | Pre-spend pointer to offending box and exact `verify --record` example. | Route original criteria to planner; wake on changed valid spec, never reinterpret old PASS. | Planner · P-F01: Delete control, plant marker, parent, owned path or replay argv one at a time; use live box with no command; all six identified before tracker or role calls. |
| F02 PARKED:budget-exhausted | 37 | 37 / 0 | `ompkit-2yhml.attempt2` builder 8.22M vs 4M, CFS `cfs-156mn` builder 4.93M vs 4M; P:2311–2313,2359–2374,6600. Old default 4M/2M, v0.2.217 removed it; zero in later cohort. Keep explicit-cap regression, not a new default cap. | Reserve hard authorized cost where provider enforces it; bound attempt residue across roles and reroutes; split bad estimates, do not auto-raise limits. | Measured usage vs reservation at the trusted budget; UNKNOWN is not zero. | Park, release capacity and retain exact checkpoint; wake on authorized reset/matching headroom, or split without guessing cost. | Spend owner · P-F02: Meter crosses an explicit token cap mid-role; zero next debit, while no-configured-cap control still runs. |
| F03 BLOCKED:ROLE_TIMEOUT | 34 | 30 / 3 | `ompkit-d8hqh.attempt6` reviewer 900s, CFS `cfs-kvk4c.31` builder 180s; P:2321–2337. Did not exit inside role deadline; hung, slow model, late child cleanup and lost result are not equivalent. `tests/pipeline/role-exit-late.test.ts:74–95` already covers valid result then linger. | Classify observable finality and deadline; reserve enough runtime from matched signal, not a blind heartbeat extension. | Independently observe progress, finalized bound result, role exit and owned process group. | Keep valid authenticated finalized result once; otherwise cancel only owned group, recover sealed work or repeat missing role once per changed cause/cap. | Role runner · P-F03: Never return a bound result before measured deadline; stay alive after valid result in control; only the owned child may be stopped. |
| F04 BLOCKED:pr-open | 25 | 19 / 6 | All 25 reopened: 21 `PR_PUSH_REFUSED` (`ompkit-zxrgx`, `ompkit-uj2sa.attempt3`), 3 `PR_HOOKS_UNAVAILABLE`, 1 no confirmed numbered binding (`ompkit-ey4i2.9.attempt2`); P:4411–4530. None has `prCi.state`. CFS claim-release collision is additional, not cause of PR-open. E1 21 push refusals split 11 candidate fresh-gate red, 8 WIP_BASE_NOT_ANCESTOR, 2 other inc. 500. | Run actual candidate pre-push affected members before review; do bounded fresh-base requalification before PR push, never carry a stale vote. | Verify remote head and PR identity on ambiguous reply. Distinguish push/hook refusal from CI wait. | Adopt one exact existing PR if visible; if proved absent and transient changed, retry PR step only; route policy/auth to its owner. | Hosted adapter operator · P-F04: Exercise candidate red hook, stale ancestor, hook unavailable, transport 500 and missing numbered identity; red stops before PR; only stale base admits bound retest. |
| F05 CANCELLED:operator | 23 | 13 / 10 | `ompkit-ddzug.attempt3` superseded; `ompkit-54pd2` already manually closed; `ompkit-zakmy.attempt1` wrong paths. P:5620 `cancelLedger`, 7577 `runCancel`. Valid user intent, not uniformly a defect. | Read prior close/claim/scope at admit; support a true cancel and separate system suspend. | Durable cancel tombstone with reason/actor; verify child stopped and actual external effects. | Never redeliver that run; clean same-incarnation holds, discover publish/close that won its race and send to standard verify if appropriate. | Service operator · P-F05: Cancel during shared driver, then request automatic fresh attempt; no peer kill, no start, tombstone remains readable. |
| F06 BLOCKED:land-1 | 21 | 21 / 0 | All 21 record `LAND_PR_CI_UNAVAILABLE` and “no pull request carries” that SHA, e.g. `ompkit-4rsrc`, private `ompkit-88gkq`, CFS `cfs-8tshm.attempt1`; P:4888,4966 creates `land-${rc}` dynamically. Not obsolete vocabulary nor limited to no-hosted repos. | Decide route before any PR; preserve raw historical reasons and normalize typed cause at read time. | Native exact policy/receipt/remote query, not exit number or inferred branch CI. | Preserve exact candidate and recover configured route. Use no-PR route only with standing decision + exact local PASS + no existing PR; never fall back on outage. | Repo route owner · P-F06: Remove hosted PR; lose approved local receipt; no route downgrade, exact signed no-PR control passes. |
| F07 BLOCKED:plan-gate | 18 | 0 / 18 | 11/18 `SCORER_UNAVAILABLE` (packaged config); 7/18 both `SLICE_UNRESOLVED` + `VERDICT_MISSING`, plus 63 separately observed shadow would-blocks. At Q companion resolves ROADMAP.md with zero slices via single-plan registry; missing grade alone is not the root cause. | Resolve mission and exact independently reviewed slice; verify current packaged grader and reject shadow at a live act. | Emit specific packaged / registry / review / binding reason with exact argv. | Plan owner repairs registry, grades exact bytes and records independent slice review; checked manual path until enforcing proof. | Planner · P-F07: missing packaged scorer or stale/wrong registered slice; zero build starts and no claim. |
| F08 BLOCKED:replay-fail | 17 | 11 / 6 | E0/E1 17 vs flat 16. `ompkit-d8hqh.attempt10` focused command exits 1; `ompkit-4rsrc.attempt2` expects live ledger absent in export; CFS `cfs-g41ku.attempt4,6` repeatedly fail box c. P:3833,3887–3963. Usually no parent/control judgement in the legacy ledger, so no uniform root cause. | Freeze independent original oracle and paired parent/candidate/plant; target portable export exactly. | Record named assertion reached vs failing tool/config/time or defect reproduced at parent. | Infra: retry exact candidate on compatible route once. Qualified candidate red: rework before publish. Broken oracle: return to planner. Published behavior gets its own incident/repair, not rebuilt silently. | Independent replay owner · P-F08: Original assertion fails on exact candidate; same rc on missing tool is not judged candidate red or PASS. |
| F09 BLOCKED:pr-land-unverified | 17 | 14 / 3 | All 17 reported successor SHAs are ancestors of pinned local origin/main. All recorded land clients ≤0.2.216; exact causality and historical authorization are not established by ancestry. | Check current base and exact receipt under narrow final publication lease. Proof of published successor must be stronger than PR green. | Native readback of authoritative ref, reviewed digest and provenance. UNKNOWN is not “not published”. | First reconcile external effect. Continue only from proved published subject, or reparent under policy and re-qualify changed proof, never verify unpublished or push twice. | Publication owner · P-F09: Native readback returns only unrelated green tip vs exact freshly authorized successor; no false confirmation or repeat push. |
| F10 PARKED:provider-refusal | 17 | 16 / 1 | 17 historical parks; `ompkit-0ckbe.16.attempt2` no fallback for reviewer; `ompkit-1ra0d.252.1.attempt3` shows configured fallbacks but parked, not proof of why they did not run. P:2077–2098,2305–2306,2417,6600; pinned `role-fallback-refusal.test.ts:80–89` already exercises quota fallback. | Classify operational quota/transport separately from semantic/safety refusal and missing permissions. Reserve aggregate headroom and preserve independent roles. | Typed child/provider result; trust no human-reported “fallbacks available” without available authorized route. | Resume missing role using only known eligible alternatives for classified transient causes; semantic/unknown permission stops stay stopped, no second lab to evade them. | Route owner · P-F10: Return semantic refusal with alternate lab available; only classified temporary 429 or 5xx can select a qualified substitute. |
| F11 BLOCKED:packet-invalid | 10 | 9 / 0 | P:2786, E3: relative result-dir refusal in 9/25h; `ompkit-lvg5x.attempt3` and `ompkit-lxfxa.attempt2` specimens; do not attribute all 10 to one flag. | Canonicalize unambiguous paths against explicit repo once; reject unknown shape/path before any ledger run. | CLI emits validator pointer and nonzero exit without model call. | `serve` submits canonical argv; unknown input error routed to packet owner. | Planner · P-F11: Give a relative result directory anchored elsewhere; report field and next argv before role effect. |
| F12 BLOCKED:ROLE_NO_RESULT | 9 | 3 / 6 | `ompkit-5197gm.2.attempt4` exited 0 without readable bound result; P:2352–2355. Missing/unreadable result observed, specific crash point not proved. | Atomic finalization plus exact attempt and role identity; do not infer from stdout. | Independent note of exit and schema/readback. | Recover exact validated result if one exists; else rerun only missing role. | Role runner · P-F12: Exit clean with no result or unreadable result; exact authenticated child result is not interchangeable with stdout. |
| F13 BLOCKED:ROLE_FAILED | 8 | 6 / 2 | `ompkit-zxrgx.attempt4` exit 1 blocked on checkout Git include config; `ompkit-yog09.attempt3` signal -9 without error; P:2339–2343. Terminal does not imply model outage. | Validate runner/cwd and keep protected Git config checks. | Classify native exit/signal, safe diagnostic; explain UNKNOWN without copying untrusted bytes. | Correct authorized environment; retry only classified transient when cause changed, not policy refusal. | Role runner · P-F13: Child returns 1 or signal -9; preserve typed cause and no vote; do not treat policy stop as provider outage. |
| F14 DEFERRED:reservation | 8 | 2 / 5 | `ompkit-ljtuu6`, `ompkit-zva09`; P:5760–5785 reserves changed paths under competing holds. | Prefer disjoint work, stable canonical path ordering, lease identity. | Reservation oracle reports holder, overlap and expiry. | Wake on release/expiry, then reacquire atomically; no force-release of live owner. | Tracker custody owner · P-F14: Hold overlapping paths from a live peer; no second reservation and no foreign release. |
| F15 BLOCKED:BUILDER_NOT_DONE | 6 | 5 / 1 | `ompkit-df90aq.attempt2` builder verdict BLOCKED; P:2879 onward rejects non-DONE. | Bring gates/spec into packet; expose unmet obligations in result. | Semantic verdict and per-box evidence, not clean process exit. | Feed exact unmet box to eligible rework path with partial sealed; split when scope exceeds budget. | Role runner · P-F15: Builder rc0 returns BLOCKED on a named box; no candidate seal or review. |
| F16 BLOCKED:admit:preflight | 5 | 3 / 2 | Five reopened: four native claim preflights say `NOT_OPEN` (`ompkit-hyrqf2.1.attempt1` also identifies existing custody), one `ompkit-hhqsz.attempt1` explicitly names existing assignee; P:1690–1706. Not an affected-test red. | Re-read tracker at actual claim; CAS once with own registered identity. | Report current status/assignee and every typed preflight reason. | Do not take over active claimant; defer until valid dependency or custody event, select eligible disjoint work meanwhile. | Tracker custody owner · P-F16: Mutate ready status to NOT_OPEN and change assignee in separate barriers before claim; neither reassigns. |
| F17 PARKED:pr-ci-red | 4 | 1 / 3 | `ompkit-5197gm.2.attempt5`, `ompkit-3nzwu.attempt9`; exact hosted red or failing checks, P:4655–4671. | Cheap earlier deterministic checks; exact PR checks remain mandatory. | Required job/class/message per candidate SHA; “pending” is not red. | Deterministic red → rework; no automatic rerun-to-green. Infra fail handled separately. | Hosted CI operator · P-F17: Fail a required check on exact head; no ref update or reruns to green. |
| F18 BLOCKED:SECOND_REVIEW_STALE | 4 | 0 / 4 | All four (`ompkit-2yhml`, `ompkit-4ym6p`, `ompkit-dtbokv`, `ompkit-g3ex2n`) have a landed SHA and say land published a successor after main moved, but second review was on the prior candidate/base; P:4792–4797,4860–4864. Historical check can catch after publication, not just stale pending review. | At native writer fence refuse high-risk successor before publication unless its exact second approval policy binds. Re-request only required fresh review. | Compare exact candidate/base/diff/authority at act, then cross-check remote effect. Any unauthorized published bytes are an incident. | Before publish: re-qualify; if effect already occurred, preserve it and hold close pending real independently authorized recovery. No blind republish or reset. | Publication owner · P-F18: Move base after second vote with same patch; stale second approval causes zero actual ref updates. |
| F19 BLOCKED:IN_REVIEW_FAILED | 4 | 4 / 0 | All four CFS (`cfs-efydc.attempt7`, `cfs-kve6m`, `cfs-qzckf`, `cfs-xo9mp.attempt4`) attempted policy-illegal `rework→in_review`; P:3837–3850. Not a reviewer process error. | Use native policy-approved transitions and exact owned tracker version; preserve valid review and self-replay. | Read native transition refusal and post-effect receipt/status after lost ACK. | Repair lawful custody/status (e.g. re-enter `in_progress` only when policy, ownership and exact proof allow); do not rewrite DB or rerun review by default. | Tracker custody owner · P-F19: Use CFS strict transitions for rework→in_review; no fallback intermediate write without policy and CAS. |
| F20 BLOCKED:pr-ci-unavailable | 3 | 0 / 3 | `ompkit-tzd2f5.attempt4`, `ompkit-3nzwu`; reader cannot prove CI/receipt, P:4646,4676. | Pin route; distinguish outage, legitimate no-CI config, unknown repo. | Typed adapter status plus exact route proof. | Watch/resume on hosted recovery; local route only statutory existing authorization + exact local CI receipt + no PR. | Hosted CI operator · P-F20: Hosted outage or unavailable required receipt; separate from red/pending; no local exception manufactured. |
| F21 BLOCKED:reviewer-gate | 3 | 0 / 3 | 1 tracker write-lock timeout (`ompkit-tzd2f5.attempt1`), 2 `min_reviewers` gate not required by that workflow (SkillGrowth `skill-library-growth-tier1-contabo-209h{,.attempt6}`); P:3484–3501. No reviewer logic failure shown. | Resolve repo workflow once at this edge; honor genuine independence evidence without inventing a gate in an unenrolled policy. | Read exact gate state+reason+tracker version and check if intended write landed. | Resume committed result, wait bounded on lock, escalate policy mismatch to workflow owner without coercive gate edits. | Tracker custody owner · P-F21: Set no min_reviewers, then required-but-unreadable; honor each repo policy without invented reviewer gate. |
| F22 BLOCKED:CANDIDATE_ESCAPES_PATHS | 3 | 1 / 2 | `ompkit-ey4i2.9.attempt1`, `cfs-jf9t5.attempt2`; candidate path check P:748,805–813,2879 onward. | Scope writable paths, include generated/test siblings or split before running. | Tree diff (including renames, links, submodules) vs canonical path set. | Do not expand silently; retain candidate, route to planner or builder for approved reduction. | Independent replay owner · P-F22: Seal one changed file outside the normalized reserved set; refuse before vote. |
| F23 BLOCKED:packet-over-budget | 2 | 1 / 1 | `ompkit-ljtuu6.attempt1`, CFS `cfs-d2sjd.attempt4`: serialized packet 4305/4887 bytes over cap, P:2779–2794. Not tick/time/token/spend budget. Serialized sizes 4,305 / 4,887 bytes exceed the 4,096-byte cap by 209 / 791. | Measure mandatory packet bytes pre-spend; if they do not fit, split scope. | Report byte limit and overage, preserve exact acceptance and authority. | Return scoped split advice; no truncating proof. | Planner · P-F23: Perturb serialized packet to 4,095/4,096/4,097 bytes; exact boundary and no spawn over cap. |
| F24 DEFERRED:admit:load | 2 | 1 / 1 | `ompkit-1ra0d.160`, `ompkit-hyrqf2.3`, load1 80.37/80.87 on 32 cores exceeded 2.5x; P:1214. | Reserve rate/slot at spawn; leave existing saved work accessible. | Native load + heavy lease assessment, not an inference from backlog. | Admit next eligible lighter/disjoint or approved remote work; wake when load falls. | Admission resource owner · P-F24: Cross owned measured load/headroom predicate while agent is ready; defer without claim or false idle. |
| F25 BLOCKED:reuse-format | 2 | 2 / 0 | Both (`private:ompkit-oyf45.attempt2`, `SkillGrowth:skill-library-growth-gxsg.attempt2`) report required sole final `Bead:` trailer problems; P:2634,6076–6080. Not an observed diff mismatch. | Run native format and reuse identity checks before accepting a reused subject. | Typed format separately from proof or digest mismatch. | Preserve candidate; correct trailer/fragment with existing author and reseal for fresh appropriate approvals or choose an explicitly new attempt. | Checkout custodian · P-F25: Supply a malformed reuse ref; do not load or re-seal it. |
| F26 BLOCKED:replay-checkout | 1 | 0 / 1 | `ompkit-3nzwu.attempt7`: checkout `…-replay-7` already exists, P:3887. | Exact attempt/incarnation ownership on temp objects. | Inspect owner/ref/workspace, no name-only kill/delete. | Adopt only exact matching owner/ref, else allocate new owned scratch and route old one to reaper. | Checkout custodian · P-F26: Foreign replay checkout already exists; do not adopt or remove it. |
| F27 BLOCKED:boxes-open | 1 | 0 / 1 | `ompkit-yyrog`: box c unsatisfied, P:3728,6701. | No close with any required box missing, vacuous or unjudged. | Diff expected/observed box IDs on one export. | Identify owner/test, wait for valid proof; no autofill pass. | Independent closing verifier · P-F27: One original box open despite generic verifier PASS; no native close request. |
| F28 BLOCKED:CANDIDATE_NOT_DESCENDANT | 1 | 0 / 1 | `ompkit-grillready-owpvfo.attempt6`: wrong history, P:2895. | Candidate seal records pinned parent and restricts ancestry shape. | Compare parent/diff rather than git object existence. | Contain wrong checkout; clean successor gets freshly bound review and CI. | Independent replay owner · P-F28: Replace valid candidate with unrelated DAG; no approval or replay credit. |
| F29 DEFERRED:replay-env | 1 | 0 / 1 | `ompkit-fp72.120.16.193`: required replay environment missing for box d, P:3928–3957. | Portability test the export without private HOME/implicit tooling; profile declares dependencies. | Missing executable/capability proves environment issue, not assertion red. | Retry exact candidate in compatible approved environment, not a weakened gate. | Independent replay owner · P-F29: Detach required replay mount; missing environment is a hold not assertion red. |
| F30 BLOCKED:PLANTED_MISMATCH | 1 | 1 / 0 | `ompkit-r54bi.attempt1`: plant rc3 vs declared rc1, P:2956. | Match named failure/artifact + exit; plant identical-to-control must fail admission. | Oracle pair records defect marker reached. | Return to planner for exact fix, then re-admit, no accepted green. | Planner · P-F30: Replace expected mutant exit 1 with exit 3 or the same rc with wrong assertion in distinct cases; neither counts as a kill. |
| F31 BLOCKED:REVIEW_LAB_UNKNOWN | 1 | 1 / 0 | `ompkit-9iuoe.attempt1`: nonexistent/unknown lab, P:912–922. | Resolve known labs and no identity aliases at selection. | Lab map lookup before spend and same-seat normalization. | Choose a preapproved known, distinct lab; otherwise park. | Route owner · P-F31: Supply an unknown review lab; no substitution that bypasses independence. |
| F32 BLOCKED:packet-forbidden-read | 1 | 0 / 1 | Pinned packet text classifier at src/bead-packet.ts:246 refused a forbidden URI prefix; this is not an observed protected input read. | Permitlist resolved paths, private material stays out of role packets/logs. | Refusal before spawn; retain reason code, not contents. | Redact/minimize plan-owned evidence or use a qualified non-export path under existing authority. | Planner · P-F32: Insert disallowed URI prefix in fixture packet text; refuse without logged payload or any reader call. |
| F33 BLOCKED:land--15 | 1 | 0 / 1 | `ompkit-t859v.1.attempt3`: SIGTERM at reparent/land with LAND_REPARENT_REUSED_APPROVAL, P:4888,4966. | Persist intent before publish, distinguish operator cancel vs unexpected loss. | Read signal, driver incarnation and authoritative effect. | Resume same land only after exact ref proves not published, or go directly to verify; uncertain remains parked. | Publication owner · P-F33: Kill child during submission and delay old remote commit beyond first empty read; no second writer or credit. |
| F34 BLOCKED:verify-refused | 1 | 0 / 1 | `ompkit-5197gm.2`: native verify rc2, P:5187–5195; classify exact cause from full oracle, not rc alone. | Preflight non-author identity, exact remote/export and approval class. | Native verify reason and live close readback. | Scope/identity refusal → correct independent claimant, no impersonation; readback missing → wait. | Independent closing verifier · P-F34: Native verifier refuses even with role PASS; no independent-close receipt issued. |
| F35 BLOCKED:COMMENT_FAILED | 1 | 1 / 0 | `ompkit-ddzug.attempt6`: tracker `.write.lock` timeout, P:1626. | Evidence checkpoint before tracker edges and duplicate-safe idempotency key. | Tracker readback distinguishes committed-but-lost-ACK. | Reconcile original comment/transition, retry only absent operation at bounded lock release; no hand edits. | Tracker custody owner · P-F35: Lock native comment write separately from tracker close; no false status or custody release on response loss. |
| F36 BLOCKED:parent-overlay | 1 | 1 / 0 | `ompkit-hbt6q.1`: parent checkout reset returned -15, P:2561,2581,2623. | Prepare parent in owned exact export, never reset live checkout. | Report killed process vs invalid parent side-by-side. | Clean new parent test export and rerun parent proof only; explicit cancel honored. | Independent replay owner · P-F36: Kill parent checkout reset (-15); keep typed infra refusal; do not mark product proof green. |
| F37 BLOCKED:parent-proof-timeout | 1 | 1 / 0 | `cfs-kvk4c.30.attempt1`: targeted node control timed out, P:2547,2588. | Plan small resource-independent parent box and measured deadline. | Record no assertion reached vs slow qualified failure. | Reschedule compatible exact fixture once; persistent slow spec goes back for split. | Independent replay owner · P-F37: Advance injected monotonic clock while parent control runs; timeout is missing proof and never an asserted fail. |
| S00 CLOSED | 22 | 5 / 17 | P:5157–5215 and ompkit-v02ou contain recorded review, landed marker and CLOSE; future credit requires an independent remote and tracker-event join. | Identity and publication proof prevent false green. | Tracker CLOSE + exact public and independent proof, not ledger alone. | No redo; preserve and retain proof. | Independent qualification verifier · P-S00: Duplicate a real native close and swap verifier actor to author separately; valid exact close credits once, neither altered row is credited twice or credited falsely. |
| H01 Bead missing, stale graph, canceled goal, wrong tracker/tenant | — | — | plan + tracker and worktree have different authority/path (P:1287–1344,1690). | Keep repo/remote/tracker/plan/slice identities distinct; rebind current assignment and pause at claim. | Read actual tracker ID, status, expected versions and cause. | No claim on mismatch; refresh authoritative graph with owner, start unrelated work. | Planner · P-H01: Use identical bead ID in another tracker, stale graph and paused goal in isolated controls; no foreign claim. |
| H02 Creation rush: broad/vacuous/pathless box or missing exe returns expected rc | — | — | parent predicate can pass without exercising intended behavior (P:2555–2600; E2 §§7.2,7.5). | Compare control + plant by real reached assertion + artifact; bound scope and portable paths. | Buildability preview exhibits named reason; no process scheduled. | Return exact diagnostics to planner; don't auto-rewrite specs. | Planner · P-H02: Vacuous plant greens at parent and missing exe returns expected rc; both are unjudged/no claim. |
| H03 Empty queue, blocked DAG, unclaimable ready, late readiness/wake | — | — | A reported ready item is not a claim (P:7107,7240). | Eligible/paused/owner and dependency filter with deterministic ready ordering and bounded fair scan. | Distinguish idle, no eligible after filtering, starvation and adapter unavailable. | One wake on next native event or bounded wake backstop; controlled successor as below. | Service operator · P-H03: Ready read fails while rank is nonempty; distinguish due and no eligible from dependency unavailable. |
| H04 Duplicate run / disjoint result dirs / overlapping path spelling | — | — | Filesystem path lock alone doesn't fence bead or external effects (P:465,5760,6117). | One key = canonical repo+tracker+bead, fencing by run incarnation and current receipt; canonicalize owned paths. | Compare running exact holder and externally read claim/lease. | Loser returns exact owner/run; never executes side effect. | Custody operator · P-H04: Start two drivers with alternate result dirs and equivalent path spelling, one mutation key and at most one holder. |
| H05 Driver crashes mid-station; PID recycled; result written but transition lost | — | — | `writeLedgerAtomic` uses a sibling rename within one file, not process/effect boundary (P:500,5567,5620). | Checkpoint intent, bind identity/sequence and idempotency; let process supervision use native facts. | Parent process incarnation and effect-oracle readback, not PID or mtime alone. | If committed, record observation and advance; if absent retry fenced; if unknown hold locally, safe reclaim after proof. | Custody operator · P-H05: Crash after role result before checkpoint, then recycle PID; exact old result accepted at most once. |
| H06 Host or daemon restart; old result file arrives after takeover | — | — | Worktree/role response may outlive its parent (P:2204,7492). | Child process group tied to one run and result epoch; preserve protected user pause across restart. | Lease + instance + subject mismatch; re-read supervisor and durable state. | No automatic goal unpause; replay old result only under current exact idempotency proof, otherwise quarantine. | Custody operator · P-H06: Restart host and replay old epoch result; generation check at writer denies old actor. |
| H07 Reservation leak, failed release, lease expires mid-push | — | — | Process or RPC exits after reserve/before release (P:1375,4350,5760). | Write intent before acquisition, renew with holder/fence; no holder transfer without readback. | Compare reservation/claim census with exact run and actual paths. | Proven-dead owned cleanup/TTL with recoverable saved candidate; revalidate or hold if ownership uncertain. | Tracker custody owner · P-H07: Expire own reservation mid-phase and inject foreign successor; refuse foreign clear and stale work. |
| H08 Disk full, inode/quota/detached mount/read-only dir | — | — | Disk sampled before work then concurrent writes (P:1178). | Atomic per physical backing-device/container byte admission; writer cap, count active time/slots. | Distinguish capacity refusal from wrong mount and failed write; no emergency floor reduction. | Stop owned writer, preserve known durable proof, release lease, reroute eligible builds or wait for headroom. | Admission resource owner · P-H08: Inject quota, inode, read-only mount and ENOSPC independently before claim; no unowned writes. |
| H09 ovnfs unreachable, orphan checkout with unsaved work | — | — | P:554,1498: mount or snapshot byte loss. | Owned immutable seal for committed candidate, live cwd registration, mapping from driver key. | Check service, actual mount and source index/protected dirt. | Hold new work, preserve dirty snapshots, only retire wholly owned/proven redundant checkouts; approved failover not shared mutable checkout. | Checkout custodian · P-H09: Take ovnfs offline with a dirty orphan; preserve bytes and restore from saved exact ref only after valid observation. |
| H10 Quota, provider outage, missing credential; independently bound verifier unavailable | — | — | P:634,2087,2204,7216. | Authorized budget reservations, independently configured route lists and non-author availability. | Distinguish quota/reset, safety, unauthorized, transport, cost meter UNKNOWN. | Use admitted alternative or defer until known reset with budget; never raise cap, rotate keys or impersonate. | Route owner · P-H10: Independent verifier has no allowed executable or quota while builder can run; no role identity alias. |
| H11 Result or ledger corrupt/truncated/schema mismatch; file path link | — | — | P:472–513 may conflate malformed with absent; crashes and multiple readers. | Same-directory atomic checked publish, preserve original, version validates values cross-field; result root ownership. | Check parse and schema/proof before effect; do not treat corrupt as fresh. | Mark/quarantine path read-only; recover from last valid event plus Git/tracker readback, refuse ambiguous restore. | Custody operator · P-H11: Truncate ledger, swap symlink target and give a newer intent schema separately; none means absent. |
| H12 Disk write succeeded but durability lost on host kill; clock rollback/expiry skew | — | — | P:500,4321 commit/lease clock and IO. | Qualify durable flush of intent before effects if required for the supported host-loss boundary; seconds for performance, monotonic process deadlines; wall clock only audit/expiry with skew bound. | Unreadable generation, state ahead of journal, or invalid expiry. | Reconcile with authoritative service, hold new effect until owner fence/clock proven. | Service operator · P-H12: Rollback wall clock across lease expiry and advance role clock; no new lease from skew or relaxed deadline; torn fsync remains unknown. |
| H13 CI flake / missing merge_group / duplicate webhook / canceled CI | — | — | P:4622 check poller; `merge_group` needs independent check trigger in any future queue adoption. | Freeze required checks, pin exact head/digest, only approved measured infra retry. | Expose red assertion, infra, unknown or canceled separately; ignore stale/duplicate events. | Replay one proved infra event or deterministic parent/candidate comparison; never choose any attempt that happened to turn green. | Hosted CI operator · P-H13: Duplicate webhook, omit mandatory merge_group and cancel job; no exact CI qualification. |
| H14 Green wrong SHA / PR force-moved / approval replayed after drift | — | — | P:4628,4842,4986. | Pin full candidate, parent, tree/digest and review; independent lab+seat; exact CI subject. | Poll live PR head and target before effect, compare receipts. | Rebind fresh approvals/checks where identity changes or fail with the preserved candidate. | Publication owner · P-H14: Green PR on wrong SHA and force-move during wait; actual origin remains unchanged until fresh exact proof. |
| H15 Push/base race, non-fast-forward, ref lock, conflict, empty successor | — | — | P:4350–4400,4986; old review may no longer apply. | Short owned writer lease + native compare-and-swap; don't spend CI while holding land-wide lease. | Show winner and whether reviewed patch already exists in authoritative ref; no empty diff credit. | Reparent under current pin, re-review when proof changes; native already-applied exact evidence or new clear owner for conflicts. | Publication owner · P-H15: Move parent under competing fast-forward and conflict; zero unconditional updates, bounded exact fresh qualification. |
| H16 Unpublished commit sent to verify or local origin tracking stale | — | — | P:5090, `tests/cli/verify-published.test.ts`: local commit resolves without published proof. | Require remote target readback pinned to same exported SHA/ancestry (trusted exact repo route); no close on PR green, local branch, unrelated remote. | Ask declared remote and native verify; evidence missing is UNKNOWN. | When transport returns, read same ref, then replay; never “verify unpublished” or push from verify. | Publication owner · P-H16: Keep stale local origin ref while actual bare origin lacks candidate; no native verifier invitation. |
| H17 Close written but caller lost reply, close already by manual route | — | — | P:5157 then 5567 writes separately. | Idempotency on stable tracker event/assertion ids and origin. | Read old/new tracker receipts and compare causal actor/run, not timestamp. | Finish custody cleanup only; don't count manual close as conveyor or write a second close. | Independent closing verifier · P-H17: Native tracker commits close and drops ACK; new epoch reads exact event and does not tick or close again. |
| H18 Invalid/excessive authority, unknown policy, reviewer impersonates author | — | — | P:897,3497,5157; same actor aliases and tracker transition policies. | Existing independently administered roles, no same-user flag as authority; require configured repo reviewer gate. | Authenticate same-seat lineage (including parent), policy and required approval scopes. | Route to genuinely independent seat/configure policy; no implicit min-reviewer bypass. | Independent closing verifier · P-H18: Replay valid-looking approval from author/parent/alias or expired policy; only independent original export is accepted. |
| H19 Absent route guessed from temporary outage; local receipt for older SHA | — | — | P:4632–4646; PR opening can destroy legitimate no-CI path. | Explicit approved decision, route enrollment, exact local PASS, no existing PR. | Worktree login/CI failure cannot change route; scan authoritative PR registry. | Reconcile exact state; hold missing receipt, use existing permitted manual route only where still valid. | Repo route owner · P-H19: Change hosted outage into apparent no-CI configuration and provide a local receipt for old SHA; neither authorizes land. |
| H20 Signed build not byte-repeatable, tag already made, signature/notary failure | — | — | release source and controller authorities separate; `scripts/release-local.sh` resume path and E3/guide. | Same immutable inputs, single release claimant, compare supported target bytes on two eligible machines; enforce existing signing/readback. | A packaging result alone is not enough: verify identity, bytes, signature/attestation, source and repository binding. | Keep last known-good release; resume attest of exact existing draft, no duplicate tag or publish red. | Release claimant · P-H20: Inject machine-specific bytes/signing interruption; byte mismatch refuses before tag/activation. |
| H21 Partial install, runtime wrong version, live box fails or unsafe rollback | — | — | P:5219,5255–5335; `install_release` exact version != running role proof. | Atomic activation with previous signed identity retained; approved live target and escape route per repo. | Check installed version + running worker + independent live probe, detect interrupted activation. | Roll back to previous qualified artifact under current authority; re-run live check, keep bead unclosed. No auto schema rollback absent approved route. | Release claimant · P-H21: Interrupt activation and fail rollback retrieval; read next updater activation and durable hold, not just version string. |
| H22 Unknown terminal, skew in count, duplicate/manual credit, cherry-picked cohort | — | — | P:6627 digest/ledger reader; insufficient provenance from timestamps/text. | Native receipt correlation plus preselected sealed daily IDs; fixed denominator and exact event ownership. | Diff membership+causal credit vs tracker/remote; unknown or omitted never success. | Recompute deterministically from original source; keep fallback if evidence incomplete. | Independent qualification sealer · P-H22: Reseal after observed success; invalidate cohort without reselecting any slot. |
| H23 Board unavailable or alert delivery unacknowledged | — | — | P:1354 post not dispatch nor proof. | Native recovery acts don't depend on successful message; causally keyed repair task. | Consumer acknowledgment distinct from delivery attempts; digest exposes pending action. | Retry idempotently within budget; no block on unrelated work and no synthetic owner. | Service operator · P-H23: Simulate Board down and accepted post lost separately; preserve pending key and original responsible owner. |
| H24 Old supervisor still starting after native cutover, global pause lost | — | — | P:7240 plus historical lane scripts (E2 §§1,8). | Exactly one registered claim writer; shadow read-only; handoff/drain old before enabling new; check andon/owner pause before claim and effects. | Compare active service identities to one desired config and exact IDs. | Stop new admissions immediately; settle in-flight by native readback, then roll back dispatcher if needed. | Service operator · P-H24: Run old and new service simultaneously or lose pause during cutover; no competing starts. |
| H25 Evidence redaction/missing provenance; tests depend on candidate-owned expectation | — | — | P:3887–3963 role-supplied text is not acceptance; E3 approval boundaries. | Pin independent expected oracle bytes and strict semantic fixture; output only reason, digest and locator, not secrets. | Verify non-vacuous signal and original protection; poisoned or unknown contract not green. | Quarantine affected proof, rerun stripped exact export after owner fixes, retain old valid evidence. | Independent replay owner · P-H25: Edit own expected witness, remove assertion selection and log a private fixture marker; fail without emitting marker. |
| H26 Add-on service unavailable, new terminal reason not handled | — | — | Default cause routing is underspecified, historical E2 state strings group different failures. | Exhaustive controller dispatch over typed cause + unknown arm without side effects, bounded poison isolation. | Independent seeded unknown response yields refusal with owner. | Park that run with next action and receipt; dispatch next eligible work. | Repo operator · P-H26: Add previously undeclared reason without route and plant, then simulate addon unknown; gate refuses former, latter visible UNKNOWN and no mutation. |
| H27 Missing role executable | 0 each as separate E1 terminal states | — | P:552–580. Other zero cases are split below. | Preflight exact binaries/version, lease and owned workspace; distinguish fixture caps, CI wait and real red. | Typed cause + explicit zero/unknown fields; counters are selected-window observations only. | Defer until actual predicate clears; budget stop stays parked; do not consume reviewer as fallback for a missing binary. | Role runner · P-H27: Remove exact role executable; typed non-start differs from a timed out process, no debit. |
| H28 Release awaiting installation; wrong rollout target or broken live oracle | 0 `PARKED:awaiting-install` in E1 | — | P:5219–5339; tests at `tests/pipeline/live-station.test.ts:72–135` cover older installed version and a live box failure. | Keep target and exact qualifying version in independent contract; do not claim build bytes prove runtime. | Reinstall/resume checks current target version, approval and signed live state. | Resume the same awaiting-install attempt on qualified readback, otherwise bounded indexed due probe; no new builder. | Release operator · P-H28: Deliver wrong rollout target or stale/dropped release event; no second build; bounded due recheck on same key. |
| H29 Policy answer on new failure lost, duplicate repair bead, or no plan-link choice | — | — | J-2026-12-19-31/-32 and E2; task creation cannot double as release authority. | Use existing PLANLINK1 exact commands/cards once available; record answer and reuse frozen plan failure row. | Dedupe by native tracker data and cause, count admitted/rejected no-plan starts separately. | Capture task without stopping creation; dispatch only after valid build link or chartered local exception. Route genuinely new cause to owning plan, add plant and rerun review. | Planner · P-H29: Repeat same cause while plan answer missing and task creation goes through; tick sees unresolved answer, only valid link can authorize build. |

| H30 Untrusted role payload requests denied authority | — | — | Bead/packet/role text is not authorization, and malformed-URI and redaction checks alone do not contain actions. | Separate capability envelope from its untrusted data; allow only scoped paths and typed operations, keep credential bytes out of role prompts. | At-act refusal names boundary and locator; no payload or credentials in telemetry. | Quarantine only the affected attempt; rotate only on independently established disclosure through normal authority. | Role boundary owner · P-H30: denied synthetic canary read, external call and off-scope write are independently observed as zero effects. |
| H31 Wrong plan or zero slices | 70 of 81 historical configured plan-gate evaluations | — | Companion Q registration points at zero-slice ROADMAP.md. | Resolve scoped mission before grade and slice. | Refuse missing plan/slice; never silently select another mission. | Register and grade the correct committed plan. | Plan registry owner · P-H31: same slug in different missions and empty roadmap never admit the wrong bead. |
| H32 Broad stale-review invalidation | — | — | Current grade binds the full plan bytes. | Fresh whole-plan grade plus exact per-slice binding; require new review only for changed slice contract. | Emit which grade and slice was stale. | Keep unrelated active plans; re-review exactly changed slices. | Plan registry owner · P-H32: stale changed slice cannot borrow unchanged proof. |
| H33 New source outcome omitted | 53 commits between P and Q; new U39 | — | Duty and reason inventory can miss moved source or terminal additions. | Pin exact source and run registry parity. | Extract known literal, compare production normalized registry, preserve raw unknown. | Re-pin and review changed scope before assignment. | Gate owner · P-H33: new fixture literal refuses as unrecognized and never broadens authority. |
| H34 Manual claim of sealed family | — | — | Manual route and scheduled route coexist. | Native scoped hold while one sealed actor has the slot; retain checked manual route for other work. | Read tracker events against the immutable slot. | Record a loss, never replace the slot; release only owned holds. | Sealer · P-H34: manual claim refuses and a pre-existing out-of-band close scores zero. |
| H35 Original oracle altered or absent | — | — | R2 plan named non-existent or builder-owned fixture oracles. | Seal original hashes outside the builder work paths. | Missing oracle refuses admission; candidate escape fails before replay. | Recover exact original bytes or independently rereview version. | Admission/replay owner · P-H35: one absent and one edited oracle cannot yield evidence. |
| H36 Missing Lean toolchain or Linux namespace | — | — | An executable environment is required for kernel and paranoid checks; a 4.28 prototype is not the 4.37.1 candidate. | Pinned build-only Lean toolchain and capable runner. | Distinguish environment stop from proof failure. | Restore exact approved runtime inputs; no fallback checker. | Formal owner · P-H36: an absent toolchain or namespace cannot produce a proof receipt. |
| H37 Weakening via environment on a live invocation | 63 shadow would-blocks at the R2 cut | — | Q has explicit `PIPELINE_PLAN_GATE=shadow`; fixture overrides must not define live decisions. | Remove ambient authority and reject live use of diagnostic gate/command/resource/tool overrides. | Typed knob-name-only refusal; no secret value. | Run only the scoped authorized instance or preserve manual route. | Runner owner · P-H37: each live downgrade refuses before claim or scores zero; diagnostic never credits. |
| H38 Sustained host saturation | Studio 32 cores; observed load ≈84–138; review witnessed 104.97 followed by operator cancel on ompkit-n8jywy | — | Old driver defers above 2.5×cores=80; fleet rule 6 says load alone is not a build veto. The driver guard is a scheduling behavior, not permission or actual headroom. | Defensive scheduling above 80; gate on observed CPU headroom, memory and I/O, use authorized remote placement when applicable. | Typed measured headroom/unknown and one named capacity escalation after 3 consecutive deferrals. | Keep owned attempt due; remote Linux proofs, Mac-only on a healthy host. MACLOAD1 skill-library-growth-tnnn measures CPU-sum, not shipped authority. | capacity owner · P-H38: No foreign work is stopped and no threshold raised; high load without actual saturation does not veto, actual exhausted slot has zero starts and remains scored. |
| H39 Fix landed but not installed | E5 saw three later attempts using land client ≤0.2.216 | — | Repo tip is not installed version. | Bind exact repair capability to signed executable identity before slot. | Report required versus active digest and event. | Install approved release, resume same attempt. | release claimant · P-H39: Pre-repair executable holds; fresh source head alone never clears it. |
| H40 Hosted CI budget exhausted | CFS standing budget exception ends 12-31; no stock hosted budget inferred | — | Provider budget is neither red check nor ordinary outage. | Check route-specific funded hosted prerequisites before PR and again before land, no policy downgrade. | Typed exhausted receipt and candidate hold. | Wait for budget reset/authorized existing route, never a retry loop. | hosted CI operator · P-H40: Exhausted adapter yields budget hold and no duplicate PR or bypass. |
| H41 Forbidden packet text | Fable R3: one of 95 projected packets refused | — | Production substring scan applies to readable fields, not only argv. | Run exact packet builder on every projected item; preserve no-spawn guard. | Preview reports phrase and affected field without reading unauthorized source. | Planner rewords or repairs sizing; re-review same slice. | packet owner · P-H41: Forbidden literal in WHAT is refused in fixture; sanitized control builds a packet. |
| H42 Lean missing from selected lane | Q ordinary Bun long job has no pinned Lean; Lean v4.37.1 is a separate build dependency | — | All selected formal paths need a real hosted lane with Lean, not an acknowledged skip. | Required hosted Linux isolation probe and positive strict matrix coverage for each formal suite. | Report exact uncovered path or missing toolchain; fail closed. | Reroute to pinned capable lane; never make Bun-only or skipped suite a pass. | CI proof owner · P-H42: Delete Lean lane and assert exact uncovered theorem suite. |
| H43 Foreign dirty content in allowed path | Prospective; overlaps path but is not F22 path escape | — | Allowed filename alone does not identify actor-owned bytes. | Capture exact base and clean index/product bytes before builder writes. | Cross-check patch base, body and index binding before retention and publication. | Retain foreign user state untouched; re-export clean pinned candidate. | candidate custodian · P-H43: Inject foreign uncommitted lines under owned filename; no publication/adoption. |
| H44 Independent holder absent or late | Prospective; not executable/provider failure | — | Sealer/verifier/scorer roles have finite reservations; RoseSquirrel owns PLANADOPT1. | Name disjoint actors and independent deputies before due cutoff. | Missing role at seal or missing watermark on booked slot is typed. | Before seal no start; after seal score no-start/missing evidence explicitly, preserve all rows. | independent qualification owner · P-H44: Operator cannot substitute for missing sealer or verifier. |
| H45 Slot stall or window budget shortfall | Prospective; per-attempt cap is not all-window funding | — | Five daily starts and install/verifier work have real cost. | Reserve admissible 35-slot workload and per-slot cap before admitting window. | Missing paid capacity or slot deadline is recorded; no double spend. | Release only identified unused reservation; retain stalled starts as zeros, never refill it. | budget/slot custodian · P-H45: Unstarted or budget-stalled slot stays in cohort and cannot produce pass. |
| H46 `STALE_GRAPH` because another mission or ordinary custody changed | Prospective after enforcing pass; Fable R4 found 0/80 plan-gate ledgers with zero reasons. Shared export: 6,142 rows; hash moved inside the 160 s sample; 23 last-written beads in 1 h (median gap 118 s), 185 in 24 h. | — | At Q4 the writer hashes the complete tracker export, and the reader refuses any changed byte (`src/plan-gate.ts:113-124`, `src/plan-verdict.ts:147-152`). | Bind a versioned, canonical mission-only list: native ID, exact external ref, sorted dependency IDs and original acceptance digest; exclude status, assignee, comments and unrelated missions. | Refuse changed mission graph with exact added/removed row or changed field; reject legacy or unreadable binding. | Re-grade the affected mission on its own changed graph; do not churn scores on unrelated writes. | Registry owner · P-H46: unrelated issue plus legitimate claim keeps the next slice admitted; edited acceptance or dependency independently names the row with STALE_GRAPH. |

### Declared gaps, secondary outcomes and historical strata

The first 33 U rows are Fable’s omissions; U34–U38 are additional exact string literals found by the pinned source scan that were previously described or grouped rather than enumerated. E2 counts are not added to E1. D and A are outcome families, not duplicate primary-attempt counts. D rows are counted only where evidence supports a count.

| ID and outcome | Count / stratum | Cause/evidence | Prevent | Detect | Recover | Accountable role, plant and wrong outcome to reject |
|---|---|---|---|---|---|---|
| U01 BLOCKED:diff-unreadable | 0 / 0; E2 — | P:5769: Diff fails to parse on sealed tree | Bind readable exact tree and command exit | Refuse proof without normalized diff | Restore materialization; never review unseen bytes | Independent replay owner · P-U01: Unreadable diff must not produce seal |
| U02 BLOCKED:reuse-candidate-missing | 0 / 0; E2 — | P:5962: Object not present | Retain candidate ref before checkout release | Query exact commit object | Fetch bound ref or retain hold | Checkout custodian · P-U02: Drop candidate object; no replacement build |
| U03 BLOCKED:reuse-escapes-paths | 0 / 0; E2 — | P:5998: Candidate exceeds reopened scope | Recheck normalized scope on reuse | Compare changed paths to original | Re-spec; never widen under old approval | Checkout custodian · P-U03: Add out-of-scope retained path; no adoption |
| U04 BLOCKED:no-builder-checkout | 0 / 0; E2 — | P:6371: Checkout observation missing | Seal ref and checkout ownership | Check registered path and object | Restore exact checkout or hold | Checkout custodian · P-U04: Delete checkout and retained ref; no new role |
| U05 BLOCKED:pr-ci-pending | 0 / 0; E2 — | P:4466: Required checks haven't settled | Limit wait on exact SHA with one due retry | Distinguish pending from red and unknown | Resume exact CI observation only | Hosted CI operator · P-U05: Pending across deadline never publishes |
| U06 BLOCKED:role-max-cost | 0 / 0; E2 — | P:2313: Authorized cost budget reached | Reserve hard aggregate debit before each route | Separate cost denial from token estimate | Await authorized budget or split | Spend owner · P-U06: Exhaust cost with alternate viable route; no spawn |
| U07 BLOCKED:land-parent | 0 / 0; E2 — | P:4950: Pinned parent cannot qualify | Fetch and bind target base at act | Show exact observed parent and candidate | Hold or reparent and requalify | Publication owner · P-U07: Remove parent object; no publish |
| U08 BLOCKED:parent-checkout | 0 / 0; E2 1 | P:2608: Parent materialization fails | Validate owned parent checkout first | Report materialization separately from assertion | Recover exact checkout once | Independent replay owner · P-U08: Refuse checkout command; no fake green |
| U09 BLOCKED:pr-review-stale | 0 / 0; E2 — | P:4630: Review head differs from PR subject | Bind exact approved diff/head before opening | Compare current PR head and approval | Close no PR automatically; require fresh review | Hosted adapter operator · P-U09: Swap head after vote; no advance to land |
| U10 BLOCKED:reuse-mismatch | 0 / 0; E2 — | P:5984: Saved candidate identity doesn't match original | Verify seal digest, base and acceptance | Compare immutable tuple | Hold for exact original proof | Checkout custodian · P-U10: Swap valid retained bytes; no adoption |
| U11 BLOCKED:reuse-checkout-missing | 0 / 0; E2 — | P:5991: Recorded reuse checkout disappeared | Preserve candidate ref independent of checkout | Read path and owner separately | Recreate from valid retained ref only | Checkout custodian · P-U11: Remove checkout after parking; reuse exact ref or hold |
| U12 BLOCKED:ratchet-unavailable | 0 / 0; E2 — | P:2505: Parent proof/tool cannot be evaluated | Validate parent gate and tool availability | Report named unjudged check | Restore tool; no waiver | Independent replay owner · P-U12: Remove ratchet binary; no accepted replay |
| U13 BLOCKED:land-fresh-gate-unjudged | 0 / 0; E2 — | P:4912: Gate did not decide candidate | Require named per-member outcomes | Diff timeout/no result from red | Repair environment; preserve state | Independent replay owner · P-U13: Return no verdict with rc0; no ref update |
| U14 BLOCKED:land-retest-unrun | 0 / 0; E2 — | P:4928: Reparented commit not retested | Recheck exact new tree before writer | Compare admitted proof commit with prepared commit | Run changed proof, reacquire authority | Publication owner · P-U14: Mutate base with same patch, skip retest; no update |
| U15 BLOCKED:verify-frontend-gate | 0 / 0; E2 — | P:5112: Required frontend proof missing | Freeze original live/build obligation set | Compare exact target frontend proof | Route qualified repair; keep published open | Independent closing verifier · P-U15: Remove required frontend evidence; no close |
| U16 BLOCKED:rework-exhausted | 0 / 0; E2 23 | P:277: Scope too large for another lawful replay | Require one-cycle acceptance; stop repeated deterministic cause | Record actual repeated box and holder | Planner splits original work; preserve sealed bytes | Role runner · P-U16: Force identical third refusal and denied handoff; no unowned success |
| U17 BLOCKED:verify-fail | 0 / 0; E2 4 | P:5147: Published bytes fail a real box | Portable exact sealed replay before land | Run independent published original oracle | Repo owner chooses admitted fix-forward/rollback | Independent closing verifier · P-U17: Published commit with one red original box stays open |
| U18 BLOCKED:close-gate | 0 / 0; E2 — | P:5173: Tracker-required policy comparison fails | Bind tracker root, revision and policy | Distinguish required denial from missing optional policy | Restore original proof; leave open | Independent closing verifier · P-U18: Deny required close policy after verifier PASS; no close |
| U19 BLOCKED:live-tick | 0 / 0; E2 — | P:5345: Live proof tick returns uncertain or refused | Persist original item IDs and expected tracker revision | Read exact native tick event and box state | Settle same tick; hold if pending | Independent closing verifier · P-U19: Lose live tick ACK; at most one tick and no guessed credit |
| U20 BLOCKED:verify-checkout | 0 / 0; E2 — | P:5105: Published verification checkout unavailable | Reserve valid verification mount | Report mount and subject independently | Restore exported candidate checkout | Independent closing verifier · P-U20: Detach verifier mount after publication; no close |
| U21 BLOCKED:pr-mismatch | 0 / 0; E2 — | P:4499: Number exists for wrong repo/base/head | Exact tuple on open and readback | Query native PR binding | Hold or select matching confirmed PR | Hosted adapter operator · P-U21: Return a different head on same number; not accepted |
| U22 BLOCKED:second-review-rework | 0 / 0; E2 — | P:4768: Independent second reviewer rejects | Keep votes bound before final writer | Store original REWORK red and exact subject | Rework and obtain fresh required votes | Publication owner · P-U22: Nonauthor second vote REWORK never publishes |
| U23 BLOCKED:spawn-failed | 0 / 0; E2 1 | P:430: Executable fails before ledger finalization | Pre-start journal binds debited spawn | Observe spawn error/resource | Settle owned debit without assuming role spent zero | Role runner · P-U23: Refuse exec between intent and process start; no duplicate debit |
| U24 BLOCKED:empty-diff | 0 / 0; E2 — | P:5777: No change remains after reparent | Compare semantic effect, ancestry and independent proof | Distinguish already authorized publication from-empty changed candidate | Hold, or observe exact causal publish only | Publication owner · P-U24: Reparent into empty diff with foreign equal patch; no credit |
| U25 BLOCKED:land-fresh-gate-unqualified | 0 / 0; E2 — | P:4903: Proof doesn't cover required set/tree | Bind check set and exported tree | State named missing member | Run qualified proof or return planner | Independent replay owner · P-U25: Remove required check from receipt while checks are green; no land |
| U26 BLOCKED:parent-moved | 0 / 0; E2 2 | P:4932: Live origin moves from prior base | Conditional update, bounded refresh | Read current target ref not local cache | Requalify fresh exact authority | Publication owner · P-U26: Move origin before write lease; no stale update |
| U27 BLOCKED:land-reservation | 0 / 0; E2 4 | P:4964: Target path hold active at land | Separate short writer lease and path hold | Read holder, generation and expiry | Retry only after actual holder changes | Tracker custody owner · P-U27: Foreign reservation between approval and land; no clear or push |
| U28 BLOCKED:land-fresh-gate-red | 0 / 0; E2 6 | P:6544: Affected candidate gate genuine red | Run exact pre-push members before review | Identify same member/failing assertion | Rework candidate; do not cancel as generic failure | Independent replay owner · P-U28: Add one line to over-cap source and require size member refuse before review |
| U29 BLOCKED:serve-error | 0 / 0; E2 — | P:7310: Selector or service entry errors | Check registration and current adapters | Report typed unhealthy not idle | Recover entrypoint and reconcile prior start | Service operator · P-U29: Kill listing subprocess; no dequeue or fake IDLE |
| U30 BLOCKED:live-replay-fail | 0 / 0; E2 1 legacy replay-live | P:5296: Qualified installed live oracle actually fails | Bind installed subject and original live check | Observe live red distinct from missing install | Hold published obligation; route approved recovery | Release operator · P-U30: Wrong live behavior from right version cannot tick |
| U31 BLOCKED:land-red-main | 0 / 0; E2 — | P:4925: Main itself fails a required proof | Run exact parent and candidate independently | Classify baseline red separately | Pause this route pending repaired parent | Publication owner · P-U31: Red main with green candidate; no publish |
| U32 BLOCKED:reuse-conflict | 0 / 0; E2 — | P:5983: Retained work conflicts with current basis | Separate read-only reuse from reparent write | Show conflict and preserve original | Resolve under new authorization and votes | Checkout custodian · P-U32: Conflict reusing safe old candidate; no discarded bytes |
| U33 BLOCKED:handoff-owner | 0 / 0; E2 — | P:5572: Successor rejects or can't show custody | Require accepted exact native transfer | Read actual assignee and status | Retain original responsibility and explicit hold | Tracker custody owner · P-U33: Reject handoff after rework cap; no silent ownership loss |
| U34 BLOCKED:already-published | 0 / 0; E2 — | P:6540: Mutation appears applied before this call | Look for same effect before new attempt | Check causal event plus authoritative ancestry | Resume original verifier only if lawful | Independent closing verifier · P-U34: Foreign published bytes do not count as this attempt |
| U35 BLOCKED:candidate-fetch | 0 / 0; E2 1 | P:3871: Candidate cannot fetch to export | Resolve reviewed object before replay | Read exact fetch and object evidence | Restore compatible transport and retry bounded | Independent replay owner · P-U35: Remove object after output; no approval |
| U36 BLOCKED:land-env | 0 / 0; E2 — | P:4279: Land environment missing | Check exact native installed prerequisites | Typed environment wait separate from policy | Return after environment clears only | Repo route owner · P-U36: Unset approved land dependency; no write |
| U37 BLOCKED:land-lease | 0 / 0; E2 — | P:4340: No current writer lease | Conditional acquire scoped lease | Own holder epoch and target ref | Hold or wait for settlement | Custody operator · P-U37: Expire or swap lease before write; no update |
| U38 BLOCKED:reservation | 0 / 0; E2 49 | P:1725: Claimed attempt has no valid path hold | Journal reservation intent before claim | Read exact holder and status | Reconcile intermediate writes; do not clear foreign | Tracker custody owner · P-U38: Reservation fails immediately after claim; retain lawful disposition |
| U39 BLOCKED:land-gate-member-refused | 0 / 0 in historical set; new at Q | Q `src/bead-pipeline.ts:4922`: scoped gate member refuses | Check required member context before land | Distinguish member and reason from red candidate CI | Wait only for the named condition; never bypass | Land owner · P-U39: foreign reservation yields zero ref changes and no retry storm |
| D01 Unset Board channel, no accepting consumer | 55 no-channel E1: 41 blocked, 14 parked; P:1356 | 41 blocked, 14 parked; P:1356 | Resolve registered destination at enrollment; durable pending alert key | Separate missing route, unavailable service, lost ack and unclaimed task | Repair registration and reconcile exact task; retain ownership until accepted | Service operator · P-D01: Unset channel then restore; exactly one delivered action or visible pending owned output |
| D02 Partial claim-release policy collision | 27 E1: 23 collisions and 4 after illegal rework→in_review; P:5517–5563 | 23 collisions and 4 after illegal rework→in_review; P:5517–5563 | CAS each permitted native transition incl. intermediate cleanup | Read status, revision, assignee independently; rc0 clear is not blocked state | Settle only same holder's effects; route unresolved debt | Tracker custody owner · P-D02: Old owner replaced after first step; no foreign status clear |
| D03 Result lacks immutable child origin | 22 E1 role-result omissions reported by Astra (16 builder, 6 reviewer); P:2178–2198 | Evidence in count column; distinct recovery boundary. | Bind spawned child, attempt, unique session and epoch | Distinguish driver-derived identity from supplied identity | Allow missing text claim only if exact same child independently proved | Role runner · P-D03: Supply stale result with omitted identity; no vote or approval |
| D04 Pre-ledger death, stale rank, wrong tracker | E2 crash/cap risk; P:3279–3282,6153,7107–7135 | Evidence in count column; distinct recovery boundary. | Authoritative ready/show; account in-flight starts before dequeue | Distinguish stale nomination, pre-ledger failure and actual idle | Reconcile one start key; keep absent read unavailable not no work | Service operator · P-D04: Same bead in second tracker and crash before ledger; neither wrong claim nor false IDLE |
| D05 Poisoned deferral/starvation/restart churn | P:5700–5714,7376–7425; historical E2 12 concurrency deferrals distinct | Evidence in count column; distinct recovery boundary. | Persist bounded budgets and fair due rotation across restart | Observe oldest eligible age, total and per-cause debt, heartbeat and cap | Quarantine stable refusal, bounded backoff and named lane fallback | Service operator · P-D05: Alternate poisoned reasons across restart; fresh item moves at cap 1 and total budget exhausts |
| D06 Unknown meter and real spend authorization | P:2311–2313,2374,7231–7237 | Evidence in count column; distinct recovery boundary. | Stable atomic debit before spawn/fallback | Separate unknown debit, quota reset, model refusal and cap | Reconcile provider with owner; no duplicate debit/refund | Spend owner · P-D06: Lower meter noisy reading and kill between debit and launch; no double reserve/refund |
| D07 Impossible fit vs temporary disk/exec/mount unavailability | P:552–580,1201–1214,5094 | Evidence in count column; distinct recovery boundary. | Check backing volume, inode/quota and executable once before mutation | Expose impossibility, temporary or unknown without collapsing them | Split impossible request; recheck temporary host or use permitted alternate | Admission resource owner · P-D07: Permanent oversize with plenty of bytes on wrong volume and separately missing binary; no recurrent spend |
| D08 Schema refusal/role identity/reuse exclusions | P:912–964,2883–2895,3425–3435,5962–6043,6600–6602 | Evidence in count column; distinct recovery boundary. | Validate authenticated result, route/model/lab and retained object separately | Typed schema, wrong lab, wrong epoch and path differences | Quarantine ambiguous result; recover only exact valid retained candidate | Role runner · P-D08: Corrupt schema and replay old child; zero approval |
| D09 PR proof or wait cap not qualified | P:4466,4630,4763–4768,4903–4932 | Evidence in count column; distinct recovery boundary. | Bind exact required CI set and approved subject | Differentiate missing, pending, expired and red; route unchanged | Narrow wait if resolvable; rework actual red; no fallback for unknown | Hosted CI operator · P-D09: Delay required check past limit while another head is green; never publish |
| D10 Already published or close cleanup partially applied | P:5112,5147,5173,5345,5353–5356,5582–5588,6540 | Evidence in count column; distinct recovery boundary. | Journal exact proof/tick/close and independent cleanup custody | Read causal event vs foreign close and residual hold | Resume missing lawful effect only; after close run only owned cleanup | Independent closing verifier · P-D10: Kill after close before cleanup; exactly one native close and recovered cleanup |
| D11 Authority expires or changes during a run | CFS J-2026-12-14-13 through 2026-12-31; P:4622–4648. Hosted budgets are different from policy. | Evidence in count column; distinct recovery boundary. | Validate decision id, repo, expiry and exact route at actual write | Print old/new policy digest and dated route refusal; no fabricated fallback | Before write hold until fresh owner authority; frozen window becomes UNQUALIFIED only with external authority evidence | Repo route owner · P-D11: Expire local decision in isolation and test both loss of hosted budget and hosted enablement; no old grant used |
| D12 Upgrade or fallback reader cannot understand newer outstanding intent | P schema-1 persistence; installer and rollback ADR | Evidence in count column; distinct recovery boundary. | Version separate sidecars and prove previous compatible reader/settlement or disable | Old reader sees unsupported intent version distinctly from unreadable/absent | Pause admissions; retain compatible read-only reconciliation and exact evidence | Release claimant · P-D12: Downgrade with pending PR and close after ack loss; no empty reconstruction or repeat |
| D13 Checkout leak / orphan reaped at 72h | 104 E1 checkout-removal refusals; home rules J-2026-11-24-07 | Evidence in count column; distinct recovery boundary. | Retain sealed ref or attached artifact and prove reachability before releasing owned checkout | Count refused cleanup and aged live parked subjects | Restore exact checkout from protected ref, or hold | Checkout custodian · P-D13: Age and remove checkout but keep pinned candidate; resume never rebuilds |
| D14 Kit changes during active run or scored window | 52 tags over 12-06–12-19 local labels (Fable tag census); only 47/352 client markers | Evidence in count column; distinct recovery boundary. | Pin absolute signed service executable; stamp every invocation | Compare version and digest at start/verify/retry | Never silently migrate scored slot; preserve original manifest and safely reconcile incompatible intent only | Service operator · P-D14: Resume older fixture under newer binary; no unintended writes or credit |
| D15 Unattended host lacks PATH/HOME, gh/SSH/keychain or unlocked volume | No qualified installed sample; launchd in observed domain not found | Evidence in count column; distinct recovery boundary. | Use exact launchd identity/environment and real read-only credential/volume probes before claim; no secrets in log | Typed failing probe on repeated unlock/restart and distinct from idle | Hold and leave operator next command, resume on changed cause only | Service operator · P-D15: Independently unset PATH/HOME, lock FileVault target, remove credential/keychain, suspend during role; no unsafe start or false deadline |
| D16 Provider route retired/capability invalidated mid-window | P provider refusal distinct; no occurrence asserted for sealed cohort | Evidence in count column; distinct recovery boundary. | Seal route/capability fingerprint and budget authority; monitor same receipts | Record exact changed authority vs temporary provider loss | Keep failed bookable slots; mark whole week UNQUALIFIED only on external route invalidation with receipt | Independent qualification sealer · P-D16: Retire model midweek then transient 429 separately; only first invalidates cohort |
| D17 Published not closed | 17 ancestral F09 reports plus 8 surfaced shas.landed markers in E1; see stock section | Evidence in count column; distinct recovery boundary. | Journal exact publication/verify obligations before removing builder custody | List unresolved with proof tiers and native tracker state | No new publish; verify same attempt or independently route already-published regression | Independent closing verifier · P-D17: Plant published open, foreign ancestor and descendant tip; only causal published open gets verify continuation |
| A01 Moved and orphaned historic files | E2 54 moved, 5 BUILDING, 3 REVIEWING, 1 ADMITTED after driver death | Evidence in count column; distinct recovery boundary. | Canonical run identity and pre-start intent | Follow relocation with original attempt and holder | Exclude pointers but retain orphan backlog and exact checkpoint | Pipeline accounting owner · P-A01: Moved cycle/dangling pointer and kill in each of the three stages; no duplicate |
| A02 Historic checkout/claim/load refusal | E2 checkout 2, claim 2, load 1 (13 preflight covered by F16) | Evidence in count column; distinct recovery boundary. | Check mount, tracker eligibility and measured admission separately | Typed owner and stage | Retry changed temporary prerequisite only; never take peer holder | Tracker custody owner · P-A02: Detach checkout, race claim and cross load threshold independently; zero unowned starts |
| A03 Historic blocked/deferred land reservation | E2 49 blocked, 4 land blocked, 2 deferred land | Evidence in count column; distinct recovery boundary. | Exact scoped lease and recorded holder | Separate blocked ownership vs due wait | Only settle own stale hold and resume land alone | Tracker custody owner · P-A03: Attempt release for stale self and live peer with different generations; no foreign release |
| A04 Historic builder/reviewer wrong label, model or diff | E2 builder label 3, reviewer label 3, same model 1, wrong diff 2 | Evidence in count column; distinct recovery boundary. | Bind identity lineage and exact reviewed digest | Check subject, role/incarnation, trust and model family | Reject and obtain eligible replacement on same exact retained subject | Role runner · P-A04: Swap label and model alias, give prior diff independently; no vote |
| A05 Historic live replay unavailable | E2 1 | Evidence in count column; distinct recovery boundary. | Bind executable environment and target before scoring | Differentiate no qualified release from real regression | Wait for exact target; never rebuild published work | Release operator · P-A05: Remove installed target and compare against separately red live assertion |
| A06 Historic killed land and fresh-gate red | E2 land -9 ×3, fresh-gate red 6 | Evidence in count column; distinct recovery boundary. | Preserve write intent and exact preconditions | Independently query remote; isolate baseline vs candidate failure | Adopt single causal publication or retain unknown | Publication owner · P-A06: Kill on push and see delayed commit; compare genuine parent and candidate red separately |
| A07 Historic rework exhausted | E2 23; handoff-owner separate U row | Evidence in count column; distinct recovery boundary. | Keep one-cycle scope and bounded cause retries | Read actual third refusal and accepted handoff | Hold exact partial proof with planner, preserve legitimate handoff | Role runner · P-A07: Three repeated deterministic refusals plus refused handoff; no fourth unchecked build |
| A08 Historic published verifier FAIL | E2 4 verify fail, 1 refuse | Evidence in count column; distinct recovery boundary. | Freeze criteria and independently export exact subject | Separate rejection of command from negative assertion | Repo owner decides authorized repair; no rebuild of current run | Independent closing verifier · P-A08: Published assertion red after green review remains open |
| A09 Historic parent moved/checkout/fetch | E2 2/1/1 | Evidence in count column; distinct recovery boundary. | Qualify materialization and parent at act | Compare actual target and available object separately | Refresh lawful affected proof or hold missing object | Publication owner · P-A09: Move tip while fetch fails and remove checkout separately; no stale proof |
| A10 Historic CONTROL and PLANTED failures | E2 2 control, 3 planted | Evidence in count column; distinct recovery boundary. | Seal positive and negative assertion identities | Check command, failure cause and evaluated predicate | Repair spec, not threshold | Planner · P-A10: Fail control, let mutant survive and create wrong-assertion rc in distinct cases |
| A11 Historic spawn failure/concurrency deferrals | E2 spawn failed 1, deferred concurrency 12 | Evidence in count column; distinct recovery boundary. | Account pre-ledger spawn against cap | Observe reservation and actual child count | Reconcile first intent; bounded backoff | Role runner · P-A11: Race the last allowed start and kill winner before ledger; at most one spawn |

## Writer, recovery and close contracts

A run key is `(registered-code-repo, registered-tracker, bead-family, immutable board/admission revision, attempt-id)`; a stable operation key adds station, exact resource and original effect subject. Operation keys survive process generations; epochs represent fenced custody, not entitlement to repeat business effects. Persist intent before external I/O with immutable acceptance and policy digests, condition/preimage, owner and role binding. Keep installed schema-1 unchanged: a separate validated sidecar is written by the same native authority and checked at cutover. An unresolved intent is never erased by a new attempt, unsupported reader, config edit or rollback. The at-act writer enforces current epoch and target CAS or native uniqueness; a local read-followed-by-write is not fencing. Same-user tripwires alone are not permission boundaries.

| Effect state | Lawful next action | Required proof |
|---|---|---|
| Exact causal effect present | Adopt checkpoint once on the original attempt. | Authoritative receipt/event for stable key, exact resource, subject, actor and generation; verify current state/ancestry separately. |
| No effect definitively settled | Bounded repeat of the same operation only after a changed eligible cause and revalidating current authority and budget. | Transaction definitively rejected, external fenced/idempotent key guarantees old request cannot later commit, or independently serialized manual settlement. An empty poll is not such proof. |
| Potentially in flight, remote unreachable, foreign, contradictory or unknown | Read-only reconcile or scoped safe cleanup of already-resolved own custody; retain intent, assign owner and next observation. | Old driver/process exit alone, green PR, latest tip, same patch or matching local tracker cache is insufficient. |

At the at-act writer, reject stale HIGH-risk second approval **and** wrong-SHA CI/approval before native ref update. Bind actual current required checks, exact candidate/parent/patch, target, policy, independent principals and original approval provenance across **all** direct and native pipeline routes. Never relabel an approval during reparent; ordinary-risk reparent stays allowed only under the existing exact policy. Candidate pre-push affected proof runs before review; with stale WIP base, reparent once through the existing native helper, rerun affected proof, and re-ask changed votes; qualifying lawful overlap is optional, never an excuse to skip review. Tests distinguish after-publication catch from actual prevention by counting native remote updates.

Stop/andon at the same write boundary covers `serve`, direct `run`, `resume`, retry, and alternate result dirs. At P:7797–7839 stop writes records; P:7856–7861 release returns `ANDON_RELEASE_PENDING`. Do not infer enforcement or release availability. Targeted and ALL stop, owner pause and explicit cancel are distinct; targeted stop leaves unrelated scope intact. Persist cancel tombstone before an auto-new-attempt path; a corrupt record is unknown, never absent. Old replies can inform readback but not authorize new writes. Do not signal a shared driver or foreign process. On drain timeout preserve unresolved custody/intent; do not grant a new epoch. Per-key/all clear uses compare-and-clear, independent proof of CLOSED countermeasure and the exact installed containing release; never auto-clear money, owner pause or unknown by age.

Pinned call order at P:6557–6575 is verifier, then live park if needed. P:5313–5356 currently rereads acceptance; P:7533 can explicitly resume the park while normal serve skips it. Target: exact published non-author build replay → if live is required park same attempt and wake on qualified signed install or due retry → assert original IDs, phase, digest and applicable policy before each write → one native close event. Bind tracker root for every write and verifier identity on both sides; reject borrowed author, builder or parent session. Generic verify's `LIVEREADBACK` child/refactoring acceptance (src/verify.ts:2000–2005,2064–2099) does not discharge the original set on this route. Unproved live/after box stays open; manual ticks do not complete the live oracle. Track native event IDs for ticks, comment, acceptance changes if permitted, close and custody cleanup; an interrupted compensation is not a proved rollback. A distinct admitted repair bead may fix the published regression, but the original attempt does not rebuild or republish.

### Published-unclosed stock

Read-only source procedure: from each F09 ledger extract `reported SHA`, run `git merge-base --is-ancestor SHA origin/main` at local origin/main `5167162f32cdc763b9cefe3260f3118bd4b67a07`, and keep the approval subject distinct from the successor. R1 rerun: **17/17** ancestry positives on that local ref. Additional **8** non-CLOSED ledger rows have `shas.landed`: four F18, `ompkit-yyrog`, `ompkit-5197gm.2`, `ompkit-ddzug` and CFS `cfs-l4ft6`. Report **25 historical published-unclosed candidate attempts vs 22 recorded closes** (22/47 diagnostic marker yield only); evidence tiers: 17 ancestral reports, 8 land markers, neither by itself causal; distinct today-open stock requires authoritative target + native tracker query. Fable's 2026-12-20 native `br show` rc 0 on 24 companion affected beads found 23 subsequently closed outside those attempts; R1 rechecked stranded **`ompkit-1ra0d.252.2` still blocked**, commit `d7b60b0c9d` ancestral. CFS current state not attested. Do not award historical closes, rewrite attempts or auto-adopt another writer's bytes. Independent closing verifier drains the original exact causal published case after independently rechecking risk, approvals, tracker and original oracles; a mismatch stays open and routes to the repo/route owner, with rollback only through existing approvals. Promotion requires zero **unresolved attributable published-unclosed stock for the qualifying repo at cutoff**, including older adjudicated stock and explicit hold for uncertain publications; prove with transferred or closed native custody, never hide the row.

## Gate inventory and safe cuts

| Gate at pinned seam | Hazard and diagnostic refusal count (E1; pre/post when known) | Keep, merge or cut |
|---|---|---|
| Creation + admission spec, P:6274 | 39 malformed/replay/scope specs (26/13) | Merge semantics around pure parser, not timing: keep input lint and race-sensitive writer recheck. |
| Plan link + gate, PG:213 | 18 packaging/binding refusals (0/18), not 18 bad plans | Pack scorer correctly; shift scoring to bound approval receipt, at dispatch retain live exact link/digest/reader, policy and anti-stale check. |
| Load, disk, cap, P:1178 | Two load holds (1/1), zero disk terminals in this cut only | Keep backed-volume quota and single claimed slot; visible defer distinct from impossible fit. |
| Parent/plant, P:2555 | Three named E1 branch refusals | Keep exact positive and actual mutant checks; distinguish wrong return status/witness. |
| Path and ancestry seal, P:2879 | Three path escapes (1/2) | Keep exact path certificate and ancestry; dedupe equivalent spelling via canonical view. |
| Role and rework, P:3402/6470 | Fable 16 exact review REWORK events; generic event substring occurs in 18 ledgers | Keep independent voting and actual required role custody; remove duplicate replay only on same export/inputs with equal catch and independent non-author final replay. |
| Second vote, P:3556/4792 | Four stale votes (0/4) reported only after publish | Retain and move exact high-risk protection into native writer. |
| Driver replay, P:3887 | 17 replay-fail (11/6) | Keep candidate/parent/plant witnesses; one equivalent replay before vote, recheck after any subject change. |
| Pre-push hook at PR, src/pr.ts:636 | 11 fresh-gate red and 8 stale base among 21 push refusals; regime subcounts unproved | Move equivalent fast pre-push members before review, retain at-act policy and exact hosted checks. |
| Hosted PR/exception, P:4622 | Four red (1/3), three unavailable (0/3), one pending marker | Keep exact required CI or earned no-PR local decision, never merge modes. |
| Land lease and gate, P:4687 | 21 `land-1` (21/0); four cancels cite module size; 78 timing marks, 27 over 60 seconds in R1 | Keep final CAS and fresh required check; single short ref-writer lease. Do not retune lease using the land-call clock. |
| Published verify/close, P:5090/3497 | Two landed verification interruptions in E1; three reviewer-gate refusals (0/3), two not actual local policy | Keep independent exact proof and native readback; enforce real policy, delete invented `min_reviewers` default. |
| Service stop and replay, P:7240/7856 | No qualified installed sample; unknown cost/catches | No legacy writer removal until installed service, stop/drain and affected proof show parity. |

Before any cut, compare current and proposed decisions with the same exact operands in read-only shadow with **one** writer, one prior real catch and one distinguishing plant. Record unique catches, false passes, actual p50/p95 incl. censored/blocked population, seconds/tokens saved, owner and reversible switch. If last real evidence is absent, use an identified plant and keep guard until independent evidence supports cut. `max(review,CI)` is an optimistic lower bound only; actual longest path includes admission/build, candidate replay, required sequential roles, queue and checks, native readback, independent verify, live proof and close. Retries add visits; unfinished attempts stay censored. Guide’s admission 30 s/land 60 s clocks are separately measured from review→hosted and release latency. Highest measured pressure is admission/spec, exact proof and the land call, not lease wait. Provider, storage and queue capacity use the minimum observed sustainable station rate after rejected/censored work; one concurrent actuator is not a throughput promise.

Retained reuse scope (K1–K9): share parsers and policy reads; one replay per unchanged trusted subject; one native recovery writer; dedupe PR by exact key while preserving native final CAS; enforce actual tracker policy only; move duplicate checks off the hot path only at proven parity; retain a single trace/accounting producer; retire a wrapper only after last production consumer and old ownership are proved gone. Feed verified counterexamples to the existing skill/plan under J-2026-12-19-31 and demonstrate a consuming replay; merely filing a lesson buys no credit. Installed `skill-mine --source` accepts `cass|mail|git|owner`; Board/rework is not that source list.

## Per-repo qualification

J-2026-12-18-39: each repo owner starts five small test beads daily while the checked manual path stays normal. Qualify at ≥28/35 causal, independent, hand-rescue-free CLOSED across seven consecutive UTC start days, for one repo, approved route and exact installed conductor lineage. Evaluate the rolling seven-day start cohort daily; day x+1 drops day x−6 only by calendar rule. Publish every numbered rolling look (overlap noted, no replacement, no suppressed failures). A failed or unqualified window reverts operating requirement to checked manual per policy; the next daily seal continues, not a quarter cooldown. Diagnose raw rate and admission pass rate beside the qualified cohort; 4/107 historic first-attempt and 3/34 post-cutoff (20 stopped at admission) are not causal estimates. 17/63 shadow closes are not enforcing proof; the historical configured gate passed 0/81.

Daily schedule and evidence are committed before each UTC start day. The independent sealer and deputies own no conveyor work or releases in that repo, never operate any cohort start or choose a later result, and are distinct from the accountable operator and sampled contributors; RoseSquirrel is ineligible because she owns PLANADOPT1 and has started runs. The responsible pod planner appoints an eligible seat before the first seal, with independent verifier and scorer/deputy names, conflict receipts and expiry. No eligible person or funded stock at seal = UNQUALIFIED with typed reason, manual route remains. Missing verifier after binding is not a license to self-verify or remove a slot. The operator owns sanctioned starts only; record exact repo UUID, sealed daily key, conductor binary digest, original attempt ID and trigger. Scheduled owner-approved `pipeline run` and locked `serve` both count; automated same-attempt resume does not add a start.

Snapshot the eligible ready families, excluding reused/manual prior closes, generic seed work, missing fund/authority or independent scope and families younger than 48h. Publish raw pool and exclusion counts (one declared reason per family; unaccounted exclusions fail closed), admission pass rate, anonymous draws, fixed scoped tie-break and seed committed before snapshot capture. Risk bands use the independently applied RISKTIER1 rubric or its reviewed registered equivalent, not planner labels. Allocate five fresh distinct families daily; no reuse across the active window or registered repo aliases. At every seal validate the resulting 35 (or prebooked initial seven days) against the immutable trailing 30-day closed-work risk distribution and live-required share. Each observed risk band and live-required share must be at least half its measured baseline share (ceil the integer floor), with exact counts; hold at seal when incompatible, never choose easier work. Reserve total capacity and authorized spend, including one proven install/verification opportunity per live family, before booking. Daily holds don't block unrelated manual work. CFS authorization only to its documented expiry; shared companion/private tracker stock is not additive. No evidence justifies counting SkillGrowth on a 35-slot fixed denominator today (review found seven executable-ready, zero box-lint-pass; see round-3 histories).

A normal slot adjudicates [scheduled start, +24h); on one needing live readback the independently published next scheduled release deadline and install wake cutoff are frozen at seal, never added after outcome and capped at seven days from its start. Credit remains attributed to the original seven-day start cohort. Report pending cuts separately and publish final score once all adjudication cutoffs and source watermarks pass, including failures. Require causal publication ref event, matching candidate and independent original build/land/live/after proof, native tracker close ID, complete no-rescue journal, installed identity and assumption evidence. Booked no start, admission refusal, held quota, missing internal event stream, late close, superseded pin, unauthorized hand rescue and uncertain stock attribution count zero or fail the window, never disappear. Only pre-seal insufficient supply or independently timestamped external withdrawal may mark UNQUALIFIED; all looks remain visible. Attributable published-unclosed stock joins exact repo, run/slot or causal operation key and ref-side digest. An independent tracker/ref reviewer owns ambiguous joins; uncertain stock holds promotion, never passes by declaring it unrelated. Promote only at ≥28/35 with zero override, invariant violation and unresolved attributable or ambiguous stock. Two consecutive safety-green monitored windows and independent failover proof still gate retiring the old actuator; don't present overlapping looks as independent corroboration.

For historical availability and sample limits, see E5 and the R2 independent readback. A 28/35 single diagnostic window has one-sided 95% exact lower bound ≈.657; overlapping looks are dependent and do not estimate a population rate or lift. Report all looks and comparisons without a significance claim.

## Tests

| What | Why | How | Gate | Kill evidence |
|---|---|---|---|---|
| T00 census, invocation and exact reporting | Root aliases and missing evidence inflate throughput | Golden and metamorphic: rename physical root without changing logical identity; do not coalesce disputed roots | G1 affected tests; ≤10 s provisional | P-A01, P-H22 and duplicate canonical identity with different outcome |
| T01 acceptance, argv and input parser | Shape-valid but ambiguous specs spend model or green a vacuous box | Native CLI plus exact shared parser differential and seeded grammar corpus; independent assertion names | G1 per-reader; ≤10 s provisional | P-F01, F11, F23, F30, F32, H02, A10 and parser mutant `unterminated fence` |
| T02 plan/identity linkage | Missing/stale/scorer failure accepted, or human cannot file work | Pure expected decisions plus real reader/CLI fixture | G1 expected partitions; G2 installed package fixture; ≤15 s provisional | P-F07, H01, H29; missing dependent oracle, verdict and linked slice independently |
| T03 resource and claim | Claim happens before guaranteed custody or pipeline steals holder | Native br fixture and bounded filesystem/lease injections | G2; ≤20 s provisional | P-F14/F16/F24/H07–09/D02/D07/A02/A03; assert exact actor/status and effect count |
| T04 role origin/exit | Old/foreign/unobservable result votes or shared process terminated | Native owned fixture process with deterministic barrier/deadline and normalized origin oracle | G2; ≤20 s provisional; G3 unattended suspend | P-F03/F10/F12/F13/F15/F31/H10/H27/D03/D08/D15/A04/A07/A11; no true live provider work |
| T05 spend | Fallback and restart debit the same cap twice | Counter expectation and command effect journal | G2; ≤10 s provisional | P-F02/D06 conditional debit is persisted before spawn; fail when repeated |
| T06 seal, replay and retain | Unanchored diff, lost parked object, zero case or broken parent qualifies | Exact portable export from native fixture Git repo, robust original hash and use-site journal | G2; ≤20 s provisional | P-F08/F22/F25/F26/F28/F29/F36/F37/H09/H25/D13; differentiate assertion, no fixture and missing environment |
| T07 PR and hosted qualification | Wrong head/check or hooks failure presented as green | Exact JSON/CLI adapter contract plus fixture query/readback | G2; ≤20 s provisional | P-F04/F17/F20/H13/D09 and all PR terminal U rows; required member cannot be skipped |
| T08 route, pre-push gate and parent | Red/unknown baseline or expired authority means wrongful publication | Exact route decision and one native bare ref readback | G2; ≤20 s provisional | P-F06/H15/H19/D11/A09; red main vs candidate independently; 12-31 expiry conditioned on actual grant |
| T09 authority and actual publication | Wrong SHA, second approval or unsettled old push can pass | Native bare origin writer, conditional update and affected ledger export, exact resource and idempotent event count | G2; ≤20 s provisional | P-F09/F18/F33/H14/H16/A06; zero actual writes on stale approval and never credit foreign ancestry |
| T10 strictly original verify/close | PASS without live or matching tracker event falsely closes | Two native br fixture trackers; exact published export and original immutable assertion set | G2; ≤20 s provisional; G3 independent release/close | P-F27/F34/H17/H18/H28/D10/D17/A05/A08 plus close/live terminal rows; real rule proved on native tracker |
| T11 journal, fencing and interrupted side effect | Lost outcome is mistaken for no possible effect | Controlled before/after barrier for every reserve, role, PR, publication, live tick, close, cleanup and compensation; fake clocks only in harness | G2; ≤20 s per shard provisional | P-F05/H04–H07/H11/H12/H24, reserve and crosstalk; kill no stale lease, no duplicate, no wrongful cleanup; delayed old request succeeds once |
| T12 installed scheduler, Board and host | Missing channel, host sleep or permanent poison keeps lane falsely healthy | Native registered runtime on exact isolated launcher, offline fixture Board lost ACK and host preflight injects each missing prerequisite | G2 ≤20 s fixture; G3 30 s preflight cap, cap-one one-start; stop before writes on failure | P-H03/H23/H24/D01/D04/D05/D14/D15; no ambient auth credentials, no competing writer |
| T13 diagnostic and qualified cohort | Retrospective selection and manual or duplicate credit | Actual native stats/digest parser; immutable schedule + original and independent mutation readback, golden per-slot adjudications | G1 count; G2 ≤20 s; G4 full window distinct from per-command cap | P-S00/H22/D16/D17; 27/35 fail, 28/35 pass if otherwise complete; missing stream, wrong pin and unsafe stock refuse distinction |
| T14 release, install and recover | Differing artifacts or held version can silently activate | Paired machine byte compare, authenticated readback, scheduler next activation | G2 ≤20 s fixture; G3 bounded authorized exact target | P-H20/H21/D12/D14/H28; different payload refuses; rollback miss retains explicit hold |
| T15 tracker transitions | Policy-illegal status/clear and a counterfeit receipt | Native br isolated policy in both repos plus lost-ACK journal | G2 ≤20 s; G3 CFS consumer | P-F19/F21/F35/D02/A07; read current status, action actor and residual holds, not only rc |
| T16 formal invariants tied to production (first proof item checks sorry/import, native_decide and custom axiom) | Self-fulfilling proof or test of a duplicate reducer | Audited Lean build, model-vector differential at owning functions and used native CLI seam | G2F warm ≤90 s provisionally; cold provision separate | Named theorem obligation, wrong native call, missing reason and weakened signature killed independently |
| T17 CI and release selected paths | Jobs exist but never run, or installer hard-depends on Lean | Run selected CI planner/runner and deliberate missing lane using independent expected paths | G1/G2F; G4 stock signed install | Omitting actual executed named test, audit or fixture causes failure; stock app with no Lean still starts |
| T18 executable seeded fuzz across untrusted input | Byte/schema/grammar ambiguity, unexpected crash or unsafe advance | Owned per-boundary Bun test; reference, exact grammar differential, mocked state only for pure oracle, native isolated acceptance for effects | G1 quick 3×256 cases per family; G2 seed-corpus batch 32×625 per family with time/case report | Mutate missing end marker or gloss over wrong exact SHA, malformed identity, stale key, unavailable evidence, or absent watermark; each owning unit fails on the input and reports replay seed |
| T19 numeric/terminal parity | Open template literal silently creates unowned class | Type-checked table and static generated inventory into a real consumer, runtime UNKNOWN control | G1 ≤10 s provisional | P-H26 and planted extra `BLOCKED:zz-unlisted` fail with omitted id and owner |
| T21 capability envelope | Untrusted instruction may cause off-scope action or credential exposure | Seed the real role authority adapter with benign synthetic canary strings, run owned local no-effect observers for three boundaries | G2 named tests P-H30 and P-ROLE-INPUT-FUZZ | Preserve typed denial, zero outside effects and no bytes in receipt |
| T22 strict flow admission | Shadow passes, wrong plan registry, manual claim and missing original oracles make observed results unsafe | Exact reader/CLI with two registry entries, needle fixtures and scoped tracker reads | G1 and G2; ORACLELANE1 required | P-H31–P-H37, P-CLAIM-NATIVE, P-CLAIM-INTAKE, P-ORACLE-SELECTOR |
| T20 creation/admit compatibility | Lint and admit interpret same text differently | At least 60 constituent fixtures including all 6 F01 branches; exact Python creation control and real TS admit predicate agreement plus independent expected corpus | G1 ≤10 s provisional | Lint accepting absent control while native rejects fails on the named case (and independent expected effect stream) |

Budgets above are **provisional ceilings**, not fabricated p99; before first admission record repeated affected run p99 and headroom, use `fixtureDeadlineS()` for test processes; use `runFixture`/`runFixtureAsync`, owned temp and `kitlib` process helpers. Test files are plan-owned targets, not claimed present. Export exactly approved source; fixture git init owns its root and `GIT_CEILING_DIRECTORIES`; `TMPDIR` is beneath the owned export active root. No copy of real HOME, signed tokens, branch state or private client bytes. G3/G4 require scoped route approval and per-operation hard stop: read-only prerequisite ≤30s, one 60s land check target/one actual bounded canary effect, hosted CI obeys the pinned route timeout, approved install timeout/rollback owner recorded before effects; cutoff or unavailable proof preserves manual route and unresolved evidence. Whole multi-day sample is an observation window, not a checkout or child wait. Exact product deadlines need independently evidenced p99 plus headroom; probe host sleep without touching production machines.

Parent discrimination and mutation coverage are different. Each item has one selected, owned, behavior-level parent witness through a stable entrypoint. Driver tests use the stock harness `PIPELINE_MODULE` override; other tests explicitly select the substituted module with `CONVEYOR_PARENT_MODULE`. Do not import a candidate-only symbol from the substituted parent module. Emit `not ok P_ID` only after setup, successful import, one selected assertion and a named old/new readback mismatch; no crash, bad tool or missing import marker. Name every candidate test with the selector `conveyor <underscored_slug> <P_ID_with_underscores>`; keep the exact independent case ID in the test output and require one named positive neighboring control. The reviewer compares the full selected case-ID set against the linked frozen casebook section and reruns the single-branch mutants; count alone is never acceptance. Mutation and parent selection stay independent. Stryker on pinned Contabo corroborates applicable TS cases; use actual native runners for Lean and hosted fixtures. Tests already green at the parent are controls until the newly required observable differs.

Fuzz families in executable boxes: bead/box/packet/paths (spec-preview), plan verdict/review/link (plan-check), role JSON/identity (role-origin), journal+intent interleavings (journal), Git/PR/CI receipts (hosted-check), tracker/native partial/stale replies (tracker-release), signed metadata/targets (release-hold), schedule/rescue joins (cohort-score), and failure-to-plan/lesson inputs if changed (plan-link). For fast-check candidate, prove same production Bun surface, deterministic seeds [17,73,221] and 256 each; else reuse repo deterministic generator. Print cases/s, total/failed cases, p99, replay seed and minimal case. Daily batch adds pinned 32-seed family list using PRNG seed constants 1..32 with 625 cases/seed; keep unique killing minimized examples under versioned oracle, not time random. Normal parser output or exact typed refusal only, no crash/mutation or forbidden disclosure. Use independent model or per-fixture expected decisions wherever exists; metamorphic no-spawn, equivalent spelling and invalid evidence never broadens authority supplement rather than replace it. No LLM-generated expected files without independent binding. Each named non-equivalent production mutant must be killed; equivalent, build-broken and unjudged are distinct and never counted as passed. Adjacent telemetry-only items admit no product security theorem on their own; kernel invariants cover decision edges and typed boundaries, not whether a printer counts a line.


## Formal invariants (J-2026-12-19-33/-34)

There is no shipped reducer at P. TARGET: C10x moves the actual decision code from the imperative conductor into `src/pipeline-decide.ts`: finite normalized reason/disposition, `decideRun(state,event)`, `decidePlanGate(input)` (the latter lives in the dedicated plan-check core), `ownerOf(reason)` and `retryClass(reason)`. `step` returns state and decision, not an I/O callback. New authority/close logic is owned at native writer seams; the orchestration imports and delegates actual decisions, not a separate exercise table. Closed `Reason` variants include unknown with original raw string kept as diagnostic evidence; dynamic old `land-${rc}` goes through a typed legacy adapter, not an open runtime union. `DEFERRED` and `PARKED:awaiting-install` hold the same attempt; terminal retry is an explicitly authorized fresh attempt with no outstanding nonsettled obligation. Unknown, stop and cancel may still observe/settle already issued effects and act on explicitly safe own cleanup; no new business effect.

From Fable Appendix B (independently reported Lean 4.28.0, `lean -DwarningAsError=true` rc0; removing the verified conjunct rc1, open goal `s.verified = true`), retain the `Reachable` inductive base + genuine `step`, inverse close guard and absorbing proofs. Refine the model with typed identity, original obligation set, two epochs, causal receipts, durable intent and delayed old request. No `Event.setPass Bool` or conclusion embedded in `Reachable`. Only a trusted adapter-normalized witness matching repo, target, original acceptance digest, attempt, stable operation key, exact candidate, current policy and independently registered actor can establish a predicate. Assumptions: authoritative conditional writes and transport key uniqueness where available, reliable trusted reader/watermark, atomic durable intent, comparable verified local identities, and authentic released install readback. External liveness, resource fairness beyond the due queue, provider integrity and eventual answers are outside the theorem. Refusal reasons and lawful owner are checked by branch-level witness corpus and closed registry parity, not by a theorem that constructs them trivially from a total mapping.

| Checked theorem target: proposition (Lean 4 notation) | Plant or falsifying witness |
|---|---|
| `planGate_sound : ∀ x, (decidePlanGate x = .admit → HasBoundGrade x ∧ HasCurrentSliceReview x ∧ Independent x ∧ Scoped x ∧ ¬Paused x)` | Admit stale or self-bound graded slice. |
| `planGate_total : ∀ x, (WellFormed x → (ValidPlan x ↔ (decidePlanGate x = .admit)))`; `planGate_illformed : ∀ x, (¬ WellFormed x → (decidePlanGate x ≠ .admit))` (`ValidPlan` independent specification; normalize unreadable/unknown explicitly) | Reject valid fully bound local-policy control or treat unreadable evidence as allowed. |
| `closed_sound : ∀ s, (Reachable s → ((s.disposition = .closedByConveyor) → (ExactPublished s ∧ IndependentVerify s ∧ AllOriginalObligations s ∧ (LiveRequired s → ExactLive s) ∧ SeenCausalClose s)))`; `external_close_inert : ∀ s e, ((s.disposition = .closedExternally) → (¬ BusinessWrite (step s e).2 ∧ ¬ Credited (step s e).1))` | Manual closure reaches a distinct terminal disposition with no effect or credit; removing the verified conjunct fails the owned proof. |
| `issueClose_sound : ∀ τ i k, (Valid τ → (IssuesClose τ i k → ∃ p v, ExactPublishBefore τ i k p ∧ IndependentVerifyBefore τ i k p v ∧ OriginalObligationsBefore τ i k v))` | Manual tick or generic child replaces original obligation. |
| `publish_guard : ∀ τ i k s, (Valid τ → (IssuesPublish τ i k s → CurrentEpochAt τ i k ∧ CurrentBaseAt τ i s ∧ ExactRequiredChecksAt τ i s ∧ ExactVotesAt τ i s ∧ ¬StoppedAt τ i k))` | Old second approval, green wrong SHA or stop between lease and writer. |
| `stale_or_unknown_no_write : ∀ s e, (Reachable s → ((Stale s e ∨ PriorUnsettled s e) → ¬ BusinessWrite (step s e).2))` | Empty read while old request remains pending. |
| `credit_once : ∀ ctx τ k, (Valid τ → (NativeApplyUnique τ → (PromotionCreditCount ctx τ (promotionFamily k) ≤ 1)))` | Native uniqueness is a named integration assumption, not a conclusion. Repeat delayed native ACK and one family credits at most once. |
| `credit_sound : ∀ ctx τ i k, (Valid τ → (Credits ctx τ i k → ∃ p v c, ExactPublishBefore τ i k p ∧ IndependentVerifyBefore ctx τ i k p v ∧ OriginalObligationsBefore τ i k v ∧ CausalCloseBefore τ i k v c ∧ CompleteNoRescueBefore ctx τ i k))` | Truncated manual mutation stream produces credit. |
| `takeover_fences : ∀ τ i j k a b, (Valid τ → (IssuesWrite τ i k a → (IssuesWrite τ j k b → ((EpochAt τ i k = EpochAt τ j k) → (a = b)))))`; `stale_epoch_no_write : ∀ τ i k a, (Valid τ → ((EpochOf a k < EpochAt τ i k) → ¬ IssuesWrite τ i k a))` | A same-key write from a displaced epoch cannot occur, even if its PID/actor looks valid; different events in a current epoch must share holder. |
| `closed_absorbing : ∀ s e, (IsClosed s → ((BusinessState (step s e).1 = BusinessState s) ∧ ¬ BusinessWrite (step s e).2))` | `IsClosed` is the disjoint union of both dispositions; safe cleanup does not change business state. |
| `cancel_sticky : ∀ τ a i j, (Valid τ → (CancelSeen τ i a → (i < j → ¬ IssuesNewFor τ j a)))` | Cancel lost after restart or corrupt read treated as absent. |
| `retries_bounded : ∀ s, (Reachable s → s.retries ≤ retryCap ∧ (∀ r, s.retriesByCause r ≤ causeCap r))` | Restart clears persisted cap; changing reason repeatedly evades global bound. |
| `retry_needs_changed_cause : ∀ s e, (Reachable s → (IssuesRepeat (step s e).2 → PriorSettledNonEffect s e ∧ ChangedCause s e ∧ AuthorityCurrent s e))` | Old epoch, still pending, stale authority and same failed cause rejected independently. |
| `resume_progress : ∀ s e, (Reachable s → (DueAndQualified s e → ((measure (step s e).1 < measure s) ∨ (IsTerminal (step s e).1 ∧ HasOwner (step s e).1))))` | Freeze Nat measure using remaining approved steps per phase and bounded retry/reconcile allowance; it cannot use output of `step` or define due as having advanced. Test inhabited due step that self-loops and old-epoch settlement that lacks an owner. |

TARGET: First proof slice provisions core Lean v4.37.1. Boxes start at the repo root: `cd formal/conveyor && lake --wfail build` and `cd formal/conveyor && lake exe conveyor-audit` enter the pinned directory before elan resolves Lean. Audit records version and rejects `Lean.versionString` unequal to 4.37.1. Every proof item runs both commands without a root toolchain or runtime Lean dependency. The audit inspects the original explicit inventory via `Lean.collectAxioms`, allowing only `propext`, `Quot.sound`, and `Classical.choice`; imported and direct sorry, `native_decide`, an imported custom axiom, and omitted audit/paranoid checker or missing toolchain are distinct negatives. Pin leanprover/lean-action v1.8.0 by immutable action revision with required Linux namespaces (`unshare -Ur true`); no skip or downgrade. The independent owner freezes elaborated theorem types and candidate proof edits cannot change them. Oracle-lane ignores only the generated `formal/conveyor/.lake/` cache before proof replay. Stock release stays Lean-free.

**Differential T16.** Lean `lake exe conveyor-vectors` emits stable normalized JSON for exhaustive finite guard partitions and typed action/reason witnesses, plus fixed seeded generated trace prefixes; compare decision, effect kind/key, owner, next state, retry/wake and credit after every prefix. The TS harness imports the actual shipped decision functions and drives a real local conductor/CLI entry with native fixture tracker and bare ref. Verify instrumentation proves at-act sites invoked the seam and no forbidden I/O occurred (not merely same helper invoked from test). Require matched IDs both directions, nonzero samples by registered reason and intentional reject for an extra silently ignored production reason; corpus includes historical clean successor, delayed ACK, early cancellation and signed installed live path cases. On formal proof friction, shrink/replay the first diverging witness, classify model/testing/runtime mismatch, and fix owning source; never weaken independent statement to align. See SOTA receipt ledger for adopted methods.


## Proof and test methods: verified frontier research

As-of 2026-12-19; received through TernRestore’s 2026-12-20 research lanes for J-2026-12-19-34. Exact receipt lookup: `$HOME/.local/state/omp-kit/research/omp-kit/2026-12-20-TernRestore-sota-<lane>.json`. The Garry Tan plan seed was checked at saved private commit `0e35b9316f`; the numbered shared receipts below are the evidence source for this round. Recheck before each review/freeze and after seven days; compare a second lawful method if the first fails and feed a confirmed lesson into consuming tests or the plan. Build tools approved under J-2026-12-19-35; provision artifacts on registered ZestWork storage and build-heavy lanes on approved Contabo/RCH workers. Linux user namespaces are a gate dependency, not a runtime privilege or one-machine reproducibility substitute.

| Receipt lane and finding | Decision and plan application |
|---|---|
| lean-software-verification #0 Cedar verification-guided typed differential | Apply: independent reference model, type-directed trace generator, small deterministic regression corpus in CI, then scaled batch. Do not borrow Cedar’s counts as conveyor evidence. |
| lean-software-verification #1 Lake sandbox/kernel replay | Apply: pinned Lake kernel replay/paranoid on Linux CI; explicitly refuse skipped audit, no stock runtime dependency. |
| lean-software-verification #2 corrected transitive axiom audit | Apply: inspect kernel imports with explicit allowlist, independent of source grep. `lean-action` options evidenced by that action, not axiom-audit README. |
| lean-software-verification #3 corrected Cedar pins | Apply: toolchain and dependency manifest pinned; start core-only, not an automatic Cedar dependency or Mathlib. Reject release-sync/caching attribution to the Cedar paper. |
| lean-software-verification #4 model-sync receipt unchecked | Reject as research evidence. Current model/code/differential coupling remains independently required by this plan’s Lean gate and #0. |
| lean-agent-proving #0 EasyProver frozen statement and Comparator | Apply: non-author freezes statement and target spec, isolated proof-only agent, comparison and Lean kernel verify exact statement. |
| lean-agent-proving #1 formal benchmark statement mismatch | Apply: obligation→consumer witness mapping and independent intent review; a theorem count is not behavioral proof. |
| lean-agent-proving #2 fabricated axioms | Apply: disjoint statement and proof roles, transitive axiom audit plus planted imported axiom. |
| lean-agent-proving #3 corrected AlphaProof Code | Apply: independent owners choose theorem and bug reintroduction plants. No borrowed security/scale claim or assertion that their result applies here. |
| lean-agent-proving #4 Seed Prover decomposition | Apply: bounded proof splits, verified helper lemmas, incremental checks and search; no model/tool migration or Mathlib expansion required. |
| fuzzing-property-testing #0 Jazzer.js Node-only | Reject as primary/runtime fuzzer: production is Bun; cross-runtime coverage is optional only after checking identical bindings. Keep exact Bun entry under test. |
| fuzzing-property-testing #1 corrected fast-check 5.0 evidence | Apply a pinned fast-check 5.0 candidate **only after** exact Bun deterministic seed/count/replay+shrink and toolchain smoke; otherwise continue the repository's existing deterministic generator with same contract. Do not infer Bun or seed API specifics from the release blog. |
| fuzzing-property-testing #2 spec-guided differential | Apply independent positive/negative grammar plus production equivalence, metamorphic no-advance/no-extra-effect and minimization; parser agreement alone can reproduce shared defects. |
| fuzzing-property-testing #3 ClusterFuzzLite budgets | Apply bounded presubmit, separate daily larger batch and corpus prune retaining unique killed mutant; adopt cadence not 10-minute default or a separate runtime. |
| fuzzing-property-testing #4 LLM oracles limited | Reject generated expectations as gate authority; allowed to suggest inputs only until non-author validates expected results and freezes corpus. |
| test-adequacy #0 low automatic mutation kill | Apply: assert named negative/invoked-case count plus independently planted kill, never judge from coverage or a green alone. |
| test-adequacy #1 corrected Meta ACH | Apply: targeted candidate mutants, human/independent oracle review; no inherited acceptance or mutation-rate KPI. |
| test-adequacy #2 validity cost for LLM mutants | Apply: independent compile and behavioral validity triage; record equivalent/invalid/unjudged separately, no invented score. |
| test-adequacy #3 surviving-mutant feedback | Apply: route each real survivor back to controlling test/plan owner, change one oracle, replay same witness. |
| test-adequacy #4 targeted mutation vs sweep cost | Apply: few named load-bearing production mutants per slice (all failure plants mandatory); run wider measured batch only if it buys new protection. |

Verified toolchain note from TernRestore: Lean v4.37.1 (2026-12-17); leanprover/lean-action v1.8.0 (2026-12-19), with `lake-check: true/paranoid` and `axiom-audit` inputs; pin the immutable action revision corresponding to v1.8.0 at build and use the existing Lean CI runner admission path. C17 has no dependency edge to building the independent release reproducibility tool; exact rollout authority consumes both results.



**Non-vacuity, independently typed:** validate each witness by constructing the reachable state rather than importing a pre-filled true Boolean.

| Theorem / family | Production seam and actual native consumer | Owning model / bound test and counterexample |
|---|---|---|
| planGate_sound, planGate_total, planGate_illformed; `planGate_inhabited : ∃ x, (WellFormed x ∧ (decidePlanGate x = .admit))` | decidePlanGate via existing evaluatePlanGate/planAdmissionGate; build and claim | proof-plan → plan-check and bind-admission; early plan-enforcing is a checked adapter, then receives the model control in bind-admission; stale, self review, malformed, and two valid mission witnesses |
| closed_sound; `closed_inhabited : ∃ s, (Reachable s ∧ (s.disposition = .closedByConveyor))` | decideRun at closeStation and executeActs | proof-close → close-original, bind-close; missed original obligation |
| issueClose_sound; `issuesClose_inhabited : ∃ τ i k, (Valid τ ∧ IssuesClose τ i k)` | closeStation -> verifyBead/native br transition | proof-close → verify-native, bind-close; matching published/install proofs and foreign tracker |
| publish_guard; `publish_inhabited : ∃ τ i k s, (Valid τ ∧ IssuesPublish τ i k s)` | conditional writer in landExactParentRun | proof-publish → publish-writer, bind-publication; exact votes, wrong SHA and stale base |
| stale_or_unknown_no_write; `stale_reachable : ∃ s e, (Reachable s ∧ Stale s e)` | decideRun at effect fence and resume readback | proof-retry → effect-fence, bind-publication; delayed old request pending |
| credit_once; `credit_inhabited : ∃ τ i k, (Valid τ ∧ Credits ctx τ i k)` | stable effect key + native close and cohort scorer | proof-credit → cohort-score, qualification-readback; repeated ACK never double credits |
| credit_sound | causal close/rescue joins read by installed cohort CLI | proof-credit → cohort-score; truncated negative journal fails |
| takeover_fences, stale_epoch_no_write; `takeover_inhabited : ∃ τ i j k a, (Valid τ ∧ IssuesWrite τ i k a ∧ IssuesWrite τ j k a ∧ i ≠ j)`; `stale_epoch_inhabited : ∃ τ i k a, (Valid τ ∧ EpochOf a k < EpochAt τ i k)` | current-at-act fence at admit and native owner writers | proof-publish → effect-fence and bind-admission; stale former holder |
| closed_absorbing | decideRun at native resume/close | proof-close → close-settle, bind-close; one reachable close then attempt to build again |
| cancel_sticky; `cancel_inhabited : ∃ τ i a, (Valid τ ∧ CancelSeen τ i a)` | andon latch at native protected entry | proof-retry → effect-fence, stop-writer and bind-service; restart loses cancel |
| retries_bounded, retry_needs_changed_cause; `retry_inhabited : ∃ s e, (Reachable s ∧ IssuesRepeat (step s e).2)` | rework and ROUNDCAP1 in driver, no parallel counter | proof-retry → role-exit, serve-due; changed-cause retry plus same-cause, cap and restart controls |
| resume_progress; `resume_inhabited : ∃ s e, (Reachable s ∧ DueAndQualified s e)` | resume run selector and installed service | proof-retry → serve-due, bind-service; qualified due self-loop fails |

A separate witness `external_close_inhabited : ∃ s, (Reachable s ∧ (s.disposition = .closedExternally))` exercises an externally closed native tracker while the conductor owns no close. An independent review checks that `ValidPlan`, `WellFormed`, `Reachable` and `Valid` are defined independently of outcomes; enumerate missing, unreadable, unknown, stale, positive and stopped input normal forms. No proof of progress outside qualified events. G2 checks case parity through each real site and G2F regenerates committed Lean vector bytes; final differential checks the actual conductor transaction trace, not merely a duplicate TypeScript reducer.


The adequacy receipt is cross-lab: Meta Muse researcher, DeepSeek V4.1 Flash verifier; the first same-lab fallback is superseded. Corrected literature arithmetic is not conveyor evidence. ACH arXiv 2501.12862 v1: 140/191 reviewed mutants accepted (73%); 9,095 build-and-pass mutants from 10,795 classes. MutGen 2506.02954 v8: 204 subjects; 89.5%/89.1% in its two suites, not a conveyor bar. LLMorpheus 2406.09843 v5 corrects the compared rates to 76.47% versus 44.15% and reports 32.99 points under its own aggregation; do not subtract the headline rates and relabel the reported statistic. Stryker is an affected TypeScript adequacy measurement on approved Contabo, not an always-on runtime or a borrowed percentage target: pin the runner, transformer and suite, measure cost and completed valid/invalid/equivalent/surviving channels on the exact changed modules, report process and sampled stock, and use named mandatory kills as before. No whole-repo mutator in presubmit. Pinned fast-check 5.0 ESM release is a candidate gated on Bun runtime deterministic cases, replay and shrink; exact fixture generator stays the fallback. No claim that Jazzer.js covers Bun.

| Verified brief | SHA-256 of receipt received 2026-12-20 |
|---|---|
| lean-agent-proving | `203d755ad847a48d4fa38aa12ae27d2ce1ac225b307d0c61e617dcf05a1ef876` |
| fuzzing-property-testing | `f880f93698c8cf164a6d5a17c57e25cd416c0c435adbe2e0ce18b6041a1580c0` |
| test-adequacy | `6dd37a87263fbae5057e0a47d3b2df9e3e425919a77e475f20fffa979fcaac97` |
| lean-software-verification | `56c786854232a4e4363fb07b5f25c4e0208d26013bc5f67c29b676ae6896d69f` |

**Executable assumption ledger.** At M3 and G4, the read-only proof/qualification consumers require one exact versioned evidence row per assumption and route with `assumption_id`, producer, exact native input/attempt, evidence digest, freshness, status and invalidation. Any UNKNOWN, stale binding, wrong repo, or unproved assumption holds that route and the corresponding credit, never changes a theorem's hypotheses. Positive readbacks and deliberate removal/mismatch cases are frozen in the casebook.

| ID and condition | Authoritative observation / negative | Consumer |
|---|---|---|
| A-NATIVE unique native apply and stable operation | Isolated authorized tracker/ref CAS barrier and delayed ACK; two native writes for one key refuses | effect-fence, proof-differential, cohort-score |
| A-ENV due environment is qualified | Exact installed host profile, admitted resources/authority and known source watermark; missing namespace, released pin or expired budget stays nonqualifying | host-preflight, proof-differential, qualification-readback |
| A-PLAN independent valid plan | Current mission+tracker and frozen elaborated normal-form grade and slice signature; valid second mission witness and stale/self-review negative, no output-derived definitions | plan-check, bind-admission |
| A-JOURNAL durable intent, causal trace and complete sources | Crash barrier point and exact negative rescue/event watermarks; missing producer raises unknown or fail, never no-effect | journal, proof-differential, qualification-readback |

## Conversion, dependencies and rollout

**Flow track first — checked manual bootstrap (P0).** ORACLELANE1, plan-registry, plan-enforcing, spec-parser and spec-preview reach M1 **admission only**. No first-wave close is promised. PR push/open, replay/land, role-result failures, reservation collision and hosted gates remain checked-manual until the relevant downstream fix is proved. Native CLI claim-readiness, candidate-prepush, pr-open, role-finality run at P0 on independently available paths. D02 tracker-release is P0 behind its P0 intent/fence and split proofs. Publish-writer stays P1 behind protected-write prerequisites, not early flow. Formal kernel work does not postpone the first real admission.

**PLANADOPT1 (`ompkit-3s9r4`) owns the first enforcing run.** RoseSquirrel is the adoption owner, not the sealer. Use the checked-manual bootstrap for the reviewed ORACLELANE1, plan-registry (`ompkit-lvx48z.2`) and plan-enforcing (`ompkit-lvx48z.3`) changes. The converter must not require the verdict that this bootstrap exists to establish. PLANADOPT1 is not another converter item and must not borrow an existing bead's slice ref.

1. **Register a second mission, not a new default.** Preserve `[plan]` (`name = "plan"`, `path = "ROADMAP.md"`) in `.omp/plan.toml` and leave `.omp/mission.toml` unchanged. After the reviewed registry and enforcing reader are landed and installed through the normal release route, add `[plans.conveyor]` with `path = "docs/plans/conveyor/PLAN_CONVEYOR_v6.md"` to `.omp/plan.toml`. Do not repoint the default to force admission. On parent `58406525e119f2e0984033248904f644f57c9ef3`, the native parser found zero slices in the default roadmap and 68 here. The authoritative tracker export had one `conveyor:<slug>` row per slice, with no extra or duplicate refs and no blank acceptance. Reconcile against the final reviewed plan and current export before grading; do not reconvert or turn the epic's bare `conveyor` ref into a slice.
2. **Grade the final approved snapshot.** With hosted CI green at the local main head and the qualified registry build active, run `env -u OMP_KIT_PLAN_CONFIG OMP_KIT_PLAN_MISSION=conveyor omp-kit planning score --repo . --record --json` from the companion root. Require a recorded `PASS` for mission `conveyor`, not merely a zero exit or a written file. The registry writer records schema 2 at `.omp/plan-verdicts/ce8da97457ff05c19252776bfca37126f97b14a0781335ddc9bf19caa9b54b89.json`, binding the full plan bytes, canonical mission rows from `.beads/issues.jsonl`, and scorer identity. Use the final published source and actual scorer tuning. Do not hand-write a green verdict or reuse the legacy default mission's whole-export `.omp/plan-verdict.json`. A legacy rehearsal cannot qualify adoption: its whole-export binding goes `STALE_GRAPH` after any tracker export change. After rollout, an unrelated tracker edit and a same-mission custody change must preserve the scoped grade; changed original acceptance or dependency edges must refuse with the affected row and require a fresh grade.
3. **Bind independent review to each scheduled slice.** In `.omp/plan-reviews.jsonl`, record one schema-2 row per reviewed bead with `mission`, `slug`, `bead_id`, `slice_sha256`, `plan_revision`, `author`, `reviewer`, `evidence`, and `recorded_at`. Compute the slice digest with `planSliceDigests` and use the SHA-256 of the full reviewed plan file for `plan_revision`, not the review report's normalized-body hash. The reviewer must differ from the author and the admitting actor after base-seat normalization. Keep the actual evidence for `conveyor:oracle-lane` (`ompkit-lvx48z.1`), `conveyor:plan-registry` (`.2`), `conveyor:plan-enforcing` (`.3`), `conveyor:candidate-prepush` (`.8`), `conveyor:pr-open` (`.9`), `conveyor:role-finality` (`.10`), and the chosen canary. A whole-plan review is not a substitute for slice evidence. Re-review the amendment before recording its revision.
4. **Authorize and observe one real start.** The proposed canary is `ompkit-lvx48z.12` (`conveyor:converter-what`), separate from the parked enforcement build. The planning owner ratifies the canary, independent reviewer and sealer, and the allowed effects. Recheck eligibility, existing ledger and custody, registered repo and host health, native capacity, and signed installed executable identity before launch. From the companion root the checked argv is:

   ```sh
   env -u PIPELINE_PLAN_GATE omp-kit pipeline run --bead ompkit-lvx48z.12 \
     --repo "$PWD" --parent "$(git rev-parse origin/main)" \
     --paths src/planning-convert.ts --paths tests/cli/conveyor-converter-what.test.ts \
     --result-dir "$PWD/var/pipeline" --board-channel omp-kit --json
   ```

   Run without diagnostic overrides. On the pinned driver, `pipeline run` has no admission-only stop; after a green gate it can claim, reserve, and spawn. If authority covers only admission, hold the live launch until the installed route can enforce that boundary. A declined or paused route, missing or stale record, capacity refusal, or installed-version mismatch retains the checked-manual route and leaves PLANADOPT1 open with the typed reason and recovery owner. Never fall back to shadow.

5. **Seal and read back the actual admission.** A non-author seals `.omp/conveyor-adoption.json` against the authoritative canary ledger and the signed installed executable. The receipt binds the repo UUID, allowed source roots, plan/slice/track, ledger relative path and digest, and installed version/path/digest. `bun run conveyor-admission-readback` must require `configured=true`, `shadow=false`, zero plan reasons, exact non-null slice and verdict bindings, and an actual admissible start on that route after installation. Merely creating an `ADMITTED` ledger, a green diagnostic, or stale, fake, or shadow evidence cannot pass. Bootstrap `plan-enforcing` builds and parks by the checked-manual route. Resume it only after the independently bound receipt exists and the checked-out repo and installed kit carry the readback; early resume remains `BLOCKED:live-replay-fail`. Do not close PLANADOPT1 or the parked slice on fixture success. This proves admission only, not publication or graduation.

**Kernel track after flow dispatch:** stable native effect identities, durable intent, current ownership fence, terminal and on-demand recovery, at-act publication/close, exact installed writer and causal qualification. Both tracks can perform independent planning/proof in parallel, but the kernel does not delay the first real enforcing run. Each eligible post-M1 new slice is first attempted on the enforcing checked pipeline with explicit authority, then recorded by cohort-shadow; manual fallback preserves both attempts and never supplies a qualifying slot. No operational test proceeds solely to fill a count, or if a source or release precondition is not admitted.

Use PLANDAG1 Before beads for the fenced items. An all-new *scratch* projection uses `(new)` even where a live predecessor exists. `relates:` is provenance; exact original outputs form all `producer/output` hard edges. The independent integrator must reconcile every ABSORBED native owner against the approved scope/acceptance before live conversion and choose exact reuse, authorized supersession, or an independent authorized change. Never open a second live owner for the same effect or auto-close an outside ticket. A CLOSED owner supplies compatible exact evidence only, and can never be an open blocker. Close/hold states cited below came from a read-only native view; refresh ownership before an actual handoff. Do not turn `relates:` into a fake hard prerequisite. At act, authority, host, ref, proved original evidence, installation and custody checks remain mandatory even when no tracker edge names them.

TARGET: Use the immutable sibling casebook (digest `2bead4f67d6b1276b4a1462e92d33ab379d038a0f6ae7c7eb66b0249c754f665`). Project every native bead through the real production packet builder with actual fields, live files, and width/byte ceiling contexts; all roles must be admitted. Projected packets are evaluated separately from box-lint; empty selectors, unauthorized packet text and oversized packets fail. An owner never edits the casebook to accept its own output. Check the exact staged code-only module size gate: .ts/.tsx/.js/.jsx/.mjs/.cjs/.sh/.bash/.py above 800 lines may stay at or below the immediate parent's count, not be forced to shrink; capture bytes and longest line to prevent packing statements as a workaround. JSON/YAML/Lean have no imposed 800-line ceiling.

Normally one product module and its focused test. If no module exists at Q4, the item places its working call into one existing owned caller alongside the new module, an atomic exception: keep the disabled/old route's semantics unchanged outside the scoped check and consume its earlier typed inputs. Binding siblings share the production path so serialize same-path reservations; don't mistake graph width for permission to edit concurrently. For each Lean family the existing workflow inventory connects the new proof and the prior audit; both are mutated at their correct seams, independently. No audit/path gap is replaced by an unrelated dummy parent. Real parent evidence runs at the exact immediate follow-up commit, not a fabricated ancestor.

Rollout: a clean scratch projection needs renewed independent reviews on this revision, cold authorless item challenge, fresh configured scoring and a durable evidence archive. Only after a plan is independently approved locally may the owner bind exact versioned plan, apply live once, admit binding, and approve exact receipt via native plan-bound goal. G1/G2 are manual safe affected proofs. Install same signed candidate on clean approved route with service disabled first; cap-one product trial is separate authorization. On stop or failed ledger read, preserve pending effects and keep new admissions off; no unauthorized ref, service, or plan-grade writes. Old actuator remains off/held until separately approved rollback readback and nonzero authorized consumer canary. Qualification and release are distinct acts. No new paid service, host rollout, enablement or live tracker creation in this revision.

| Milestone | Go evidence | Stop / recovery |
|---|---|---|
| M0 fleet baseline | Historical raw/causal strata, eligibility and rehearsed all-new graph distinguished | Accounting verifier preserves unknowns and no fake supply. |
| M1 first real enforcing admission | Exact no-shadow installed ledger for one independently bound canary; ORACLELANE1 selected behavior, preview, no claim on refused fixture. This is admission, not close. | Keep downstream blockers on checked manual route. |
| M2 protected writes | Entry requires candidate-prepush and PR-open proof on one authorized bead plus a tracker-release D02 pre-entry readback by the current tracker-custody claimant and an independent verifier: execute the item's exact `conveyor tracker_release P_D02` filter on its approved candidate/native tracker fixture, and independently check the authorized live tracker event IDs without creating a foreign claim: zero second reservation, zero foreign release, illegal rework-to-review refusal, same native tracker and events as later mutator. Before that readback no protected kernel write. Exit requires exact native ref, state, original-obligation and stock conservation. | Stop and reconcile exact operation, never clear foreign custody. |
| M3 anchored kernel | Pinned axiom audit, theorem non-vacuity, installed-CLI and conductor-vectors parity, named per-plant cut-point witnesses | Hold affected root/failure only. Keep the original case and authority; replan when a claim fails. |
| M4 install and run | Existing REPROXM1 proof plus one clean signed cap-one installed opportunity and restart/drain proof | Preserve release hold; approved owner restores and verifies compatible version. |
| M5 qualification | Prebooked 28/35, zero unsafe or unresolved stock, full independent readback | Return to checked manual, retain all windows; no quiet widening. |

Native conversion uses scratch only until signed review. Delivery anchors for the later independent `Planning-Review` record: integration `proof-ci` covers `proof-differential`, all required branch and installed inputs, and hosted parity; release `qualification-readback` consumes integration, hosted proof, installed route, cohort CLI, and signed artifact results. One terminal readback reaches every required item. No approval record yet; REVIEW_INVALID is expected only for the present author draft, not a final admission waiver.

**Graph:** 68 items, 174 typed local edges, depth 19 including roots (oracle-lane, effect-key, release-repro). One owned parent discriminator per item, 199 globally unique named candidate mutations with independent execution. The proof-ci integration reaches all 66 preceding items; the terminal qualification readback consumes that and the installed receipts. Shared paths serialize on real ownership. The signed conclusion is a separate act.

### External ownership (observed read-only)

| Native predecessor | Observed state / disposition | Scope carried and at-act evidence |
|---|---|---|
| `ompkit-23a46` | closed · ADOPT EVIDENCE: exact compatible delivered behavior, no dispatch | plan-check, plan-intake, reason-registry |
| `ompkit-2blle` | open · ABSORBED: only the cited native contract; existing owner not moved | resource-fit |
| `ompkit-2dqpi` | open · ABSORBED: only the cited native contract; existing owner not moved | role-exit, role-finality, role-origin, role-route |
| `ompkit-301x4` | open · ABSORBED: only the cited native contract; existing owner not moved | route-proof |
| `ompkit-5esaw` | open · ABSORBED: only the cited native contract; existing owner not moved | candidate-prepush, pr-open |
| `ompkit-6riy6` | open · ABSORBED: only the cited native contract; existing owner not moved | effect-fence, effect-key, journal |
| `ompkit-6xeham` | open · ABSORBED: only the cited native contract; existing owner not moved | sealed-replay |
| `ompkit-75qvk` | closed · ADOPT EVIDENCE: exact compatible delivered behavior, no dispatch | serve-due |
| `ompkit-895ey` | open · ABSORBED: only the cited native contract; existing owner not moved | retained-candidate |
| `ompkit-b03it` | open · ABSORBED: only the cited native contract; existing owner not moved | board-route, serve-due, serve-select |
| `ompkit-cpo5k` | open · ABSORBED: only the cited native contract; existing owner not moved | land-parent |
| `ompkit-d7a5v` | open · ABSORBED: only the cited native contract; existing owner not moved | release-hold |
| `ompkit-dnyuw` | open · ABSORBED: only the cited native contract; existing owner not moved | publication-observe |
| `ompkit-dv2n6` | open · ABSORBED: only the cited native contract; existing owner not moved | spec-parser, spec-preview, cli-check-wire, claim-readiness |
| `ompkit-fzkta` | open · ABSORBED: only the cited native contract; existing owner not moved | host-preflight, install-wake, service-job (sole activation owner) |
| `ompkit-htv6k` | open · ABSORBED: only the cited native contract; existing owner not moved | spend-ledger |
| `ompkit-jlog8` | open · ABSORBED: only the cited native contract; existing owner not moved | effect-fence, journal, publication-settle |
| `ompkit-n40nm` | open · ABSORBED: only the cited native contract; existing owner not moved | cli-cohort-wire, close-settle, cohort-score, cohort-seal, ledger-invocation |
| `ompkit-os297j` | open · ABSORBED: only the cited native contract; existing owner not moved | close-original |
| `ompkit-pb8jl` | open · ABSORBED: only the cited native contract; existing owner not moved | census, cohort-shadow, ledger-invocation |
| `ompkit-q99zz` | open · ABSORBED: only the cited native contract; existing owner not moved | stop-writer |
| `ompkit-qdgwz` | open · ABSORBED: only the cited native contract; existing owner not moved | hosted-check, pr-open |
| `ompkit-wgmq1b.3` | open · ABSORBED: only the cited native contract; existing owner not moved | serve-select |
| `ompkit-zzj4p` | open · ABSORBED: only the cited native contract; existing owner not moved | tracker-release |
| `ompkit-0ckbe.26` | open · exact-scope handoff candidate, not adopted in scratch | oracle-lane; match original hosted selector and strict coverage tests before live action |
| `ompkit-3s9r4` | active outside owner · later registry adoption only | plan-registry, plan-enforcing; record compatible authoritative current verdict and per-slice review, cannot clear zero slices alone |
| `ompkit-hyrqf2` | shipped REPROXM1 · no new producer | release-repro reads the existing checked signed conductor receipt; a different digest refuses qualification |

`ompkit-1ra0d.252.2` is historical drain specimen, never a dependency of its own repair. Existing exact outside owners may proceed under their own authority. No live conversion with an outstanding duplicate ownership conflict. A prerequisite outside this DAG is an at-act compatibility or authorization case, never a `depends-on:` native ID.

### Converter items

```text
### oracle-lane — C17a tests/pipeline hosted lane
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: (none)
existing: (new)
relates: ompkit-0ckbe.26
discovered-from: P-ORACLE-LANE, P-ORACLE-SELECTOR
WHAT: (a) Make the existing hosted CI planner select the conveyor oracle tests and exercise the actual long-tier fast-cover strict coverage gate. Keep its tracked inventory, frozen matrix, and coverage assertion atomic so there is no unowned scheduled lane.
paths: .gitignore .github/long-tier-tools.py .github/release-test-tiers.json .github/workflows/ci-long.yml tests/cli/long-tier-coverage.test.sh docs/rust-port/PLAN_TO_PORT_OMP_KIT_TO_RUST.md tests/cli/conveyor-oracle-lane.test.ts
plant-parent: .github/long-tier-tools.py cmd_fast_cover [a]
OUTPUT: hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section oracle-lane — P-ORACLE-LANE, P-ORACLE-SELECTOR.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate.  The owned supporting paths are one atomic wiring contract, not an additional independently deployable behavior.
TARGET: Own the exact ignore entry formal/conveyor/.lake/ before the first proof item; assert transient Lake cache files never escape root status and other formal sources remain visible.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/cli/conveyor-oracle-lane.test.ts -t '^conveyor oracle_lane '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_ORACLE_LANE named behavioral assertion: `sh scripts/plant-parent.sh .github/long-tier-tools.py CONVEYOR_PARENT_MODULE -- bun test tests/cli/conveyor-oracle-lane.test.ts -t '^conveyor oracle_lane P_ORACLE_LANE$'` -> rc 1 and prints not ok P_ORACLE_LANE
- [ ] [a] [build] control: ORACLELANE1 strict fast-cover specimen: `sh tests/cli/long-tier-coverage.test.sh` -> rc 0
NO-CLAIM: No claim that listed-only tests ran in hosted CI; the first live selected proof is an independent post-land milestone.
```

```text
### plan-registry — Flow: resolve exact reviewed plans in a multi-mission repository
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
relates: ompkit-3s9r4, ompkit-23a46
discovered-from: P-H31, P-H32, P-H46
WHAT: (a) Resolve the exact mission and reviewed slice; preserve the legacy ROADMAP default. Bind the grade to canonical planned rows of that mission only. Unrelated rows and ownership transitions leave it current; changed acceptance or dependencies refuse before claim.
paths: src/bead-pipeline.ts src/plan-gate.ts src/plan-verdict.ts src/planning-score.ts tests/pipeline/plan-registry.test.ts tests/pipeline/admit-plan.test.ts tests/cli/plan-admission.test.ts changelog.d/lvx48z.2.md
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
OUTPUT: per-mission-reviewed-slice
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section plan-registry — P-H31, P-H32, P-H46.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: Use one comparator on the score record writer and both claim/build reads. Grade a single mission snapshot and version the binding; legacy whole-export receipts require an authorized re-grade, never an automatic rebind. Sort by scoped ID; each uniquely valid mission row binds native ID, exact external ref, sorted dependency IDs and original acceptance digest. Preserve per-row field digests beside the aggregate so STALE_GRAPH names added, removed or changed row and field. Missing, duplicate, unreadable or misbound rows refuse. Unrelated mission rows, status, assignee and comments are outside the digest. Rewrite both original stale-graph tests atomically. The selected candidate registry control runs the specific graph regressions of both owned test files with exact case names via the existing fixture-process runner; separately require the expected case count and no failed or missed test.
TARGET: Staged code ceiling for src/planning-score.ts: pin measured 1274 lines; compare bytes and longest line to immediate parent. Net zero is permitted; no packed statements.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/plan-registry.test.ts -t '^conveyor plan_registry '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_H46 named behavioral assertion: `sh scripts/plant-parent.sh src/plan-gate.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/plan-registry.test.ts -t '^conveyor plan_registry P_H46$'` -> rc 1 and prints not ok P_H46
- [ ] [a] [build] control: Exact staged code ceiling specimen: `bun test tests/pipeline/plan-registry.test.ts -t '^module ceiling plan_registry$'` -> 1 pass
NO-CLAIM: No live effect or authority change.
```

```text
### plan-enforcing — Flow: enforce plan readiness at claim and build
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: plan-registry
existing: (new)
discovered-from: P-H37, P-CLAIM-READINESS, P-ENFORCE-REGISTRY
WHAT: (a) Enforce the loaded plan receipt before native build custody and reject live shadow. Extend the driver ledger with exact run and installed binary binding, plus a PLANADOPT1 bounded readback of one authorized real admission. Preserve safe task creation and local-only diagnostics.
paths: src/bead-pipeline.ts scripts/conveyor-admission-readback.ts tests/pipeline/plan-enforcing.test.ts package.json
plant-parent: src/bead-pipeline.ts planAdmissionGate [a]
OUTPUT: strict-build-admit-contract
INPUT: plan-registry/per-mission-reviewed-slice
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: The observed shadow cohort is not evidence of enforcing admission; both effect boundaries must agree. Oracle ORACLES_CONVEYOR_v6.md; TARGET: section plan-enforcing — P-H37, P-CLAIM-READINESS, P-ENFORCE-REGISTRY.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate.  The owned supporting paths are one atomic wiring contract, not an additional independently deployable behavior.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/plan-enforcing.test.ts -t '^conveyor plan_enforcing '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_H37 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/plan-enforcing.test.ts -t '^conveyor plan_enforcing P_H37$'` -> rc 1 and prints not ok P_H37
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/plan-enforcing.test.ts -t '^module ceiling plan_enforcing$'` -> 1 pass
- [ ] [a] [live] Exact installed enforcement receipt using launch ledger fields in src/bead-pipeline.ts:1319-1335: `bun run conveyor-admission-readback` -> rc 0
NO-CLAIM: No live effect or authority change.
```

```text
### spec-parser — C01 shared acceptance grammar
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
relates: ompkit-dv2n6
discovered-from: P-SPEC-PARSER
WHAT: (a) Share the production grammar across readers and reject a runnable box for an undeclared WHAT scope before dispatch. Return each independently invalid scope alongside existing malformed outcome reasons. Keep packet sizing independent of spend.
paths: src/pipeline-spec.ts tests/pipeline/acceptance-grammar.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts readBeadFields [a]
OUTPUT: acceptance-argv-grammar
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section spec-parser — P-SPEC-PARSER.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At readBeadFields wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/acceptance-grammar.test.ts -t '^conveyor spec_parser '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_SPEC_PARSER named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/acceptance-grammar.test.ts -t '^conveyor spec_parser P_SPEC_PARSER$'` -> rc 1 and prints not ok P_SPEC_PARSER
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/acceptance-grammar.test.ts -t '^module ceiling spec_parser$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### spec-preview — C01b pre-spend check surface
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: spec-parser
existing: (new)
relates: ompkit-dv2n6
discovered-from: P-F01, P-F11, P-F23, P-F30, P-F32, P-H02, P-A10, P-FUZZ-SPEC-PREVIEW, P-H41
WHAT: (a) One non-mutating check emits valid replay contract or aggregate typed refusal plus next argv. Keep create/update task capture usable, existing guard compares same accepted grammar fixtures until equivalent.
paths: src/pipeline-preview.ts tests/pipeline/spec-preview.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts admissibility [a]
OUTPUT: no-write-admission-previews
INPUT: spec-parser/acceptance-argv-grammar
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section spec-preview — P-F01, P-F11, P-F23, P-F30, P-F32, P-H02, P-A10, P-FUZZ-SPEC-PREVIEW, P-H41.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At admissibility wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/spec-preview.test.ts -t '^conveyor spec_preview '` -> 10 pass
- [ ] [a] [build] planted: Planted negative: P_F01 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/spec-preview.test.ts -t '^conveyor spec_preview P_F01$'` -> rc 1 and prints not ok P_F01
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/spec-preview.test.ts -t '^module ceiling spec_preview$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### cli-check-wire — Expose nonmutating check through native command
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: spec-preview
existing: (new)
relates: ompkit-dv2n6
discovered-from: P-CLI-CHECK-WIRE
WHAT: (a) Wire native parser and help to existing check surface and exact repair output, options and product share model. Read-only diagnostics may not grant authorization. Preserve classifier parity and show the no-write predicate directly from the installed CLI.
paths: src/commands.ts tests/cli/pipeline-admission-wire.test.ts README.md
plant-parent: src/commands.ts pipeline [a]
OUTPUT: installed-readiness-command
INPUT: spec-preview/no-write-admission-previews
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section cli-check-wire — P-CLI-CHECK-WIRE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/commands.ts=1616. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
TARGET: Update the existing README pipeline command reference with the exact added flags and current installed syntax; keep the unrelated command entries unchanged.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/cli/pipeline-admission-wire.test.ts -t '^conveyor cli_check_wire '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_CLI_CHECK_WIRE named behavioral assertion: `sh scripts/plant-parent.sh src/commands.ts CONVEYOR_PARENT_MODULE -- bun test tests/cli/pipeline-admission-wire.test.ts -t '^conveyor cli_check_wire P_CLI_CHECK_WIRE$'` -> rc 1 and prints not ok P_CLI_CHECK_WIRE
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/cli/pipeline-admission-wire.test.ts -t '^module ceiling cli_check_wire$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### claim-readiness — Flow: one admitted predicate at native claim
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: plan-registry, cli-check-wire
existing: (new)
discovered-from: P-CLAIM-NATIVE, P-CLAIM-INTAKE
WHAT: (a) Route build claims through the same read-only readiness contract used at build. Refuse missing plan proof with actionable reason but allow safe intake and non-build claims. Use the already guarded tracker claim adapter; no alternate writer.
paths: scripts/br-update-lint.py tests/cli/conveyor-claim-readiness.test.ts
plant-parent: scripts/br-update-lint.py main [a]
OUTPUT: native-claim-readiness-policy
INPUT: plan-registry/per-mission-reviewed-slice, cli-check-wire/installed-readiness-command
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: J-2026-12-19-36 places plan readiness at the claim act, not task creation. Oracle ORACLES_CONVEYOR_v6.md; TARGET: section claim-readiness — P-CLAIM-NATIVE, P-CLAIM-INTAKE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured scripts/br-update-lint.py=980. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/cli/conveyor-claim-readiness.test.ts -t '^conveyor claim_readiness '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_CLAIM_NATIVE named behavioral assertion: `sh scripts/plant-parent.sh scripts/br-update-lint.py CONVEYOR_PARENT_MODULE -- bun test tests/cli/conveyor-claim-readiness.test.ts -t '^conveyor claim_readiness P_CLAIM_NATIVE$'` -> rc 1 and prints not ok P_CLAIM_NATIVE
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/cli/conveyor-claim-readiness.test.ts -t '^module ceiling claim_readiness$'` -> 1 pass
NO-CLAIM: No live effect or authority change.
```

```text
### candidate-prepush — C07a pre-push exact affected proof before review
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
relates: ompkit-5esaw
discovered-from: P-U13, P-U25, P-U28
WHAT: (a) Run the existing portable affected pre-push members against the exact candidate before any reviewer is requested; preserve the current manual route and distinguish missing module, red candidate, malformed result and unavailable check. Compare actual candidate-head bytes at the PR call.
paths: src/pr.ts tests/pipeline/candidate-prepush.test.ts
plant-parent: src/pr.ts prOpenCommand [a]
OUTPUT: candidate-affected-prepush
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section candidate-prepush — P-U13, P-U25, P-U28.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/candidate-prepush.test.ts -t '^conveyor candidate_prepush '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_U28 named behavioral assertion: `sh scripts/plant-parent.sh src/pr.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/candidate-prepush.test.ts -t '^conveyor candidate_prepush P_U28$'` -> rc 1 and prints not ok P_U28
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### pr-open — C07 native exact PR acknowledgement
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: candidate-prepush
existing: (new)
relates: ompkit-5esaw, ompkit-qdgwz
discovered-from: P-F04, P-U09, P-U21, P-H40
WHAT: (a) Before the native PR writer, distinguish red affected hooks, reparent, remote denial, missing PR binding, wrong head, stale review and exhausted hosted budget. Read exact head before retry. Budget holds without fanout or policy downgrade. Durable settlement uses this writer later.
paths: src/pr.ts tests/pipeline/pr-bind.test.ts
plant-parent: src/pr.ts prOpenCommand [a]
OUTPUT: exact-pr-create-readback
INPUT: candidate-prepush/candidate-affected-prepush
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section pr-open — P-F04, P-U09, P-U21, P-H40.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/pr-bind.test.ts -t '^conveyor pr_open '` -> 5 pass
- [ ] [a] [build] planted: Planted negative: P_F04 named behavioral assertion: `sh scripts/plant-parent.sh src/pr.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/pr-bind.test.ts -t '^conveyor pr_open P_F04$'` -> rc 1 and prints not ok P_F04
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### role-finality — C04b bound role deadline and process finality
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
relates: ompkit-2dqpi
discovered-from: P-F03, P-F12, P-H27, P-U23, P-A11
WHAT: (a) Observe finalized artifact and native exit separately, cancel only matching child process time/group, with active-time and wall/in-flight lease bounds kept distinct. Sleep/deadline probes never extend untrusted custody. Fix the existing conductor branch in place before extracting the shared model; later bind-role preserves that result.
paths: src/bead-pipeline.ts tests/pipeline/role-exit-late.test.ts
plant-parent: src/bead-pipeline.ts roleResultSchema [a]
OUTPUT: native-role-finality
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section role-finality — P-F03, P-F12, P-H27, P-U23, P-A11.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/role-exit-late.test.ts -t '^conveyor role_finality '` -> 6 pass
- [ ] [a] [build] planted: Planted negative: P_F12 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/role-exit-late.test.ts -t '^conveyor role_finality P_F12$'` -> rc 1 and prints not ok P_F12
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/role-exit-late.test.ts -t '^module ceiling role_finality$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### role-input-boundary — Flow: contain untrusted role instructions inside the authorized sandbox
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
discovered-from: P-H30, P-ROLE-INPUT-FUZZ
WHAT: (a) Keep request text and model output inert until the production role boundary validates the authorized capability envelope. Exercise attempts to request a synthetic secret, an off-scope file, or an external action using only isolated local fixtures. Refusal telemetry stores the type and source locator, never untrusted content or the secret.
paths: src/bead-pipeline.ts tests/pipeline/role-input-boundary.test.ts
plant-parent: src/bead-pipeline.ts buildRolePrompt [a]
OUTPUT: scoped-role-capability-check
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Packet parsing and redaction alone neither grant nor contain capability. The at-act boundary rejects denied effects, not just suspicious words. Oracle ORACLES_CONVEYOR_v6.md; TARGET: section role-input-boundary — P-H30, P-ROLE-INPUT-FUZZ.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/role-input-boundary.test.ts -t '^conveyor role_input_boundary '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_H30 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/role-input-boundary.test.ts -t '^conveyor role_input_boundary P_H30$'` -> rc 1 and prints not ok P_H30
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/role-input-boundary.test.ts -t '^module ceiling role_input_boundary$'` -> 1 pass
NO-CLAIM: No live effect or authority change.
```

```text
### converter-what — Flow: reject an empty converter WHAT scope
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
discovered-from: P-WHAT-PLACEHOLDER
WHAT: (a) Refuse a scoped-label-only WHAT before the converter writes tracker rows. Keep terse actionable scopes. This prevents an empty task packet from becoming a native claimable build item; do not add a length floor or gate drafting.
paths: src/planning-convert.ts tests/cli/conveyor-converter-what.test.ts
plant-parent: src/planning-convert.ts parsePlan [a]
OUTPUT: nonempty-what-parser
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section converter-what — P-WHAT-PLACEHOLDER.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/planning-convert.ts=2279. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/cli/conveyor-converter-what.test.ts -t '^conveyor converter_what '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_WHAT_PLACEHOLDER named behavioral assertion: `sh scripts/plant-parent.sh src/planning-convert.ts CONVEYOR_PARENT_MODULE -- bun test tests/cli/conveyor-converter-what.test.ts -t '^conveyor converter_what P_WHAT_PLACEHOLDER$'` -> rc 1 and prints not ok P_WHAT_PLACEHOLDER
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/cli/conveyor-converter-what.test.ts -t '^module ceiling converter_what$'` -> 1 pass
NO-CLAIM: No live effect or authority change.
```

```text
### tracker-release — C15a strict tracker cleanup at native writer
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: journal, effect-fence
existing: (new)
relates: ompkit-zzj4p
discovered-from: P-F19, P-F21, P-F35, P-U33, P-D02, P-FUZZ-TRACKER-RELEASE
WHAT: (a) Condition normal, park, cancel and partial claimant clear on exact policy, native tracker revision and expected holder. Distinguish rework and in_review, preserve legal existing proof.
paths: src/pipeline-tracker-custody.ts tests/pipeline/terminal-release.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts releaseCustody [a]
OUTPUT: exact-tracker-custody
INPUT: journal/durable-intent-store, effect-fence/current-at-act-fence
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: The C15a strict tracker cleanup at native writer seam owns the expected and forbidden observations for P-F19, P-F21, P-F35, P-U33. Preserve the original responsible caller and no-effects branches. Oracle ORACLES_CONVEYOR_v6.md; TARGET: section tracker-release — P-F19, P-F21, P-F35, P-U33, P-D02, P-FUZZ-TRACKER-RELEASE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At releaseCustody wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/terminal-release.test.ts -t '^conveyor tracker_release '` -> 7 pass
- [ ] [a] [build] planted: Planted negative: P_F19 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/terminal-release.test.ts -t '^conveyor tracker_release P_F19$'` -> rc 1 and prints not ok P_F19
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/terminal-release.test.ts -t '^module ceiling tracker_release$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### resource-fit — C03a reserve backing capacity before claim
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: spec-preview
existing: (new)
relates: ompkit-2blle
discovered-from: P-F24, P-H08, P-D07, P-H38
WHAT: (a) Use SBH plus authoritative backing-volume and quota admission at actual destination, prove owned budget measures including inodes, temporary failures and genuinely impossible fits. Separate load advisory from measured CPU, I/O and memory admission on the registered host and enforce safe remote placement or one owned deferral.
paths: src/pipeline-resource-fit.ts tests/pipeline/resource-fit.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: admission-capacity-adapter
INPUT: spec-preview/no-write-admission-previews
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section resource-fit — P-F24, P-H08, P-D07, P-H38.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/resource-fit.test.ts -t '^conveyor resource_fit '` -> 5 pass
- [ ] [a] [build] planted: Planted negative: P_H38 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/resource-fit.test.ts -t '^conveyor resource_fit P_H38$'` -> rc 1 and prints not ok P_H38
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/resource-fit.test.ts -t '^module ceiling resource_fit$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### plan-check — C02 read exact bound plan approval
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: plan-registry, proof-plan
existing: (new)
relates: ompkit-23a46, ompkit-3s9r4
discovered-from: P-F07, P-H01, P-FUZZ-PLAN-CHECK
WHAT: (a) Make the at-act normalized plan result give the owning blocking diagnosis and exact repair target for a stale or foreign grade, without scoring during claim. Keep all existing diagnostic causes, scoped evidence, no-authority behavior, and independent review.
paths: src/pipeline-plan-decision.ts tests/pipeline/plan-admission.test.ts src/plan-gate.ts
plant-parent: src/plan-gate.ts evaluatePlanGate [a]
OUTPUT: normalized-plan-decisions
INPUT: plan-registry/per-mission-reviewed-slice, proof-plan/plan-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section plan-check — P-F07, P-H01, P-FUZZ-PLAN-CHECK.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At evaluatePlanGate wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import. The owned supporting paths are one atomic wiring contract, not an additional independently deployable behavior.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/plan-admission.test.ts -t '^conveyor plan_check '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_F07 named behavioral assertion: `sh scripts/plant-parent.sh src/plan-gate.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/plan-admission.test.ts -t '^conveyor plan_check P_F07$'` -> rc 1 and prints not ok P_F07
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### census — C00 inventory attempts without invented identity
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
relates: ompkit-pb8jl
discovered-from: P-A01
WHAT: (a) Produce physical/raw observed attempts and state/phase provenance without conflating roots, aliases and canonical keys, unreadable results invalid for accounting.
paths: src/pipeline-census.ts tests/pipeline/census.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: attempt-identity-events
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section census — P-A01.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/census.test.ts -t '^conveyor census '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_A01 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/census.test.ts -t '^conveyor census P_A01$'` -> rc 1 and prints not ok P_A01
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/census.test.ts -t '^module ceiling census$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### effect-key — C11a stable business key and prior intent
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: (none)
existing: (new)
relates: ompkit-6riy6
discovered-from: P-H04
WHAT: (a) Specify canonical run and operation keys stable across generations, capability, expiry and original proof digest matching. No lock writer added in this slice.
paths: src/pipeline-effect-key.ts tests/pipeline/effect-key.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts ledgerPathFor [a]
OUTPUT: stable-effect-keys
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section effect-key — P-H04.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At ledgerPathFor wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/effect-key.test.ts -t '^conveyor effect_key '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_H04 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/effect-key.test.ts -t '^conveyor effect_key P_H04$'` -> rc 1 and prints not ok P_H04
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/effect-key.test.ts -t '^module ceiling effect_key$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### release-repro — C14 consume shipped two-host reproducibility evidence
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: (none)
existing: (new)
discovered-from: P-H20
WHAT: (a) Read the shipped REPROXM1 receipt for the exact signed conductor commit, platform and artifact; refuse qualification on missing, stale or different bytes. Reuse omp-kit repro check and the release-cut receipt; write no release builder.
paths: src/pipeline-release-receipt.ts tests/pipeline/release-repro-receipt.test.ts src/kit-update-job.ts
plant-parent: src/kit-update-job.ts pollPublishedRelease [a]
OUTPUT: exact-conductor-repro-proof
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section release-repro — P-H20.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At pollPublishedRelease wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/kit-update-job.ts=963. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/release-repro-receipt.test.ts -t '^conveyor release_repro '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_H20 named behavioral assertion: `sh scripts/plant-parent.sh src/kit-update-job.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/release-repro-receipt.test.ts -t '^conveyor release_repro P_H20$'` -> rc 1 and prints not ok P_H20
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/release-repro-receipt.test.ts -t '^module ceiling release_repro$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-project — C16a pin Lean build and audit workspace
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: oracle-lane
existing: (new)
discovered-from: P-PROOF-SORRY-DEPENDENCY, P-PROOF-SORRY-THEOREM, P-PROOF-NATIVE-DECIDE, P-PROOF-CUSTOM-AXIOM, P-PROOF-PROJECT, P-H36, P-PROOF-SKIP-AUDIT, P-PROOF-NAMESPACE, P-H42
WHAT: (a) Install PC-00: pinned core Lean, inventory audit and required Linux paranoid lane. Prove every named bootstrap mutation separately; exclude formal suites from Bun-only tiers only with positive Lean coverage.
paths: formal/conveyor/lakefile.lean formal/conveyor/lean-toolchain formal/conveyor/lake-manifest.json formal/conveyor/Audit.lean .github/workflows/ci.yml .github/workflows/ci-long.yml tests/pipeline/formal-toolchain.test.ts
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: pinned-lean-audit-runner
INPUT: oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: proof-project/PC-00 exact producer, workflow and mutation inventory.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate.  The owned supporting paths are one atomic wiring contract, not an additional independently deployable behavior.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-toolchain.test.ts -t '^conveyor proof_project '` -> 10 pass
- [ ] [a] [build] planted: Planted negative: P_H42 named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/formal-toolchain.test.ts -t '^conveyor proof_project P_H42$'` -> rc 1 and prints not ok P_H42
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### plan-intake — Bind native plan reader to decision
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: plan-check
existing: (new)
relates: ompkit-23a46
discovered-from: P-PLAN-INTAKE
WHAT: (a) Use normalized source verdict/slice to call the decision, retaining existing bundle fallback and legacy decision rights only when exact and current.
paths: src/plan-gate.ts tests/pipeline/plan-gate-reader.test.ts
plant-parent: src/plan-gate.ts readPlanVerdictRecord [a]
OUTPUT: normalized-grade-and-slice
INPUT: plan-check/normalized-plan-decisions
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section plan-intake — P-PLAN-INTAKE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/plan-gate-reader.test.ts -t '^conveyor plan_intake '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PLAN_INTAKE named behavioral assertion: `sh scripts/plant-parent.sh src/plan-gate.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/plan-gate-reader.test.ts -t '^conveyor plan_intake P_PLAN_INTAKE$'` -> rc 1 and prints not ok P_PLAN_INTAKE
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### ledger-invocation — C00 record immutable invocation and kit
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: census
existing: (new)
relates: ompkit-pb8jl, ompkit-n40nm
discovered-from: P-LEDGER-INVOCATION
WHAT: (a) Write a distinct companion sidecar using native kitlib primitives for exact UTC event facts, kitVersion, invocation, actor, trigger, scope and stable run id, preserve installed schema-1.
paths: src/pipeline-invocation.ts tests/pipeline/ledger-invocation.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts writeLedgerAtomic [a]
OUTPUT: invocation-event-envelope
INPUT: census/attempt-identity-events
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section ledger-invocation — P-LEDGER-INVOCATION.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At writeLedgerAtomic wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/ledger-invocation.test.ts -t '^conveyor ledger_invocation '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_LEDGER_INVOCATION named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/ledger-invocation.test.ts -t '^conveyor ledger_invocation P_LEDGER_INVOCATION$'` -> rc 1 and prints not ok P_LEDGER_INVOCATION
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/ledger-invocation.test.ts -t '^module ceiling ledger_invocation$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### cohort-shadow — C13a early read-only cohort accounting
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: census
existing: (new)
relates: ompkit-pb8jl
discovered-from: P-COHORT-SHADOW
WHAT: (a) Print early diagnostics and the historical baseline without sole-run promotion, including per-repo supply upper bound and unknown origin.
paths: src/pipeline-cohort-report.ts tests/pipeline/cohort-report.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: snapshot-attempt-report
INPUT: census/attempt-identity-events
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section cohort-shadow — P-COHORT-SHADOW.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/cohort-report.test.ts -t '^conveyor cohort_shadow '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_COHORT_SHADOW named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/cohort-report.test.ts -t '^conveyor cohort_shadow P_COHORT_SHADOW$'` -> rc 1 and prints not ok P_COHORT_SHADOW
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/cohort-report.test.ts -t '^module ceiling cohort_shadow$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-plan — C16a1 prove PlanGate unit
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: proof-project
existing: (new)
discovered-from: P-PROOF-PLAN
WHAT: (a) Freeze normalized PlanGate propositions and import the audited helper lemma set. Both planGate_sound and planGate_total must hold under trusted evidence. Add only the matching frozen theorem family and its declaration inventory to the required hosted Lake target; freeze Spec separately before proof writes.
paths: formal/conveyor/Spec/PlanGate.lean formal/conveyor/Proofs/PlanGate.lean tests/pipeline/formal-plan-gate.test.ts formal/conveyor/Audit.lean .github/workflows/ci.yml
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: plan-theorem-vectors
INPUT: proof-project/pinned-lean-audit-runner
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-plan — P-PROOF-PLAN; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-plan-gate.test.ts -t '^conveyor proof_plan '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_PLAN named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/formal-plan-gate.test.ts -t '^conveyor proof_plan P_PROOF_PLAN$'` -> rc 1 and prints not ok P_PROOF_PLAN
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### journal — C11a durable intent and readback journal
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: effect-key
existing: (new)
relates: ompkit-6riy6, ompkit-jlog8
discovered-from: P-H05, P-H11, P-FUZZ-JOURNAL
WHAT: (a) Own bounded append/CAS receipt state with typed corrupt/unknown vs absent and reconciliation after interrupted persistence. Separate installed schema-1 product baseline.
paths: src/pipeline-intent.ts tests/pipeline/intent-journal.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts writeLedgerAtomic [a]
OUTPUT: durable-intent-store
INPUT: effect-key/stable-effect-keys
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section journal — P-H05, P-H11, P-FUZZ-JOURNAL.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At writeLedgerAtomic wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/intent-journal.test.ts -t '^conveyor journal '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_H05 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/intent-journal.test.ts -t '^conveyor journal P_H05$'` -> rc 1 and prints not ok P_H05
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/intent-journal.test.ts -t '^module ceiling journal$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### plan-link — 3f record build plan choice and failure cause
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: plan-intake, spec-preview
existing: (new)
discovered-from: P-H29, P-FUZZ-PLAN-LINK
WHAT: (a) Capture linked, start-plan, investigate-only, or incident-update choice, command/help and native tracker/tick same wire shape. Never refuse filing tasks, gate unfinished plan links only at building admission. See external tooling hold.
paths: src/pipeline-plan-link.ts tests/pipeline/plan-link.test.ts src/planning-convert.ts
plant-parent: src/planning-convert.ts runPlanningAdmission [a]
OUTPUT: intake-plan-link-contract
INPUT: plan-intake/normalized-grade-and-slice, spec-preview/no-write-admission-previews
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section plan-link — P-H29, P-FUZZ-PLAN-LINK.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runPlanningAdmission wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/planning-convert.ts=2279. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/plan-link.test.ts -t '^conveyor plan_link '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_H29 named behavioral assertion: `sh scripts/plant-parent.sh src/planning-convert.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/plan-link.test.ts -t '^conveyor plan_link P_H29$'` -> rc 1 and prints not ok P_H29
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/plan-link.test.ts -t '^module ceiling plan_link$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### effect-fence — C11a epoch enforce at mutation
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: journal, proof-publish, proof-retry
existing: (new)
relates: ompkit-6riy6, ompkit-jlog8
discovered-from: P-H06, P-U37
WHAT: (a) At-write compare epoch/resource ticket and outstanding key, using native authority and CAS/unique-key semantics. Unsettled prior write remains held even if process is known dead.
paths: src/pipeline-fence.ts tests/pipeline/effect-fence.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts admit [a]
OUTPUT: current-at-act-fence
INPUT: journal/durable-intent-store, proof-publish/publish-theorem-vectors, proof-retry/retry-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section effect-fence — P-H06, P-U37.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At admit wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/effect-fence.test.ts -t '^conveyor effect_fence '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_H06 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/effect-fence.test.ts -t '^conveyor effect_fence P_H06$'` -> rc 1 and prints not ok P_H06
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/effect-fence.test.ts -t '^module ceiling effect_fence$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### release-hold — C14 durable verified rollback hold
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: release-repro, journal
existing: (new)
relates: ompkit-d7a5v
discovered-from: P-H21, P-D12, P-FUZZ-RELEASE-HOLD, P-H39
WHAT: (a) Reuse installed rollback policy and next updater hold, never reconstruct missing pending intents as empty. No new writer for live state. Compare the installed conductor against the exact repair version required by the candidate route; a landed but uninstalled fix defers on the same attempt.
paths: src/kit-update-job.ts tests/pipeline/release-version-guard.test.ts
plant-parent: src/kit-update-job.ts retainReleases [a]
OUTPUT: pinned-conductor-update-hold
INPUT: release-repro/exact-conductor-repro-proof, journal/durable-intent-store
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section release-hold — P-H21, P-D12, P-FUZZ-RELEASE-HOLD, P-H39.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/kit-update-job.ts=963. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/release-version-guard.test.ts -t '^conveyor release_hold '` -> 5 pass
- [ ] [a] [build] planted: Planted negative: P_H21 named behavioral assertion: `sh scripts/plant-parent.sh src/kit-update-job.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/release-version-guard.test.ts -t '^conveyor release_hold P_H21$'` -> rc 1 and prints not ok P_H21
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/release-version-guard.test.ts -t '^module ceiling release_hold$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### stop-writer — C11-stop authoritative sticky stop and cancel
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: effect-fence, proof-retry
existing: (new)
relates: ompkit-q99zz
discovered-from: P-F05, P-H12
WHAT: (a) Extend existing choke point to stop all fresh mutations under registered target, preserve possible/released state and settle only own prior work. Scope ALL and targeted independently, compare-and-clear only exact installed countermeasure.
paths: src/pipeline-andon.ts tests/pipeline/andon-at-act.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: persistent-andon-fence
INPUT: effect-fence/current-at-act-fence, proof-retry/retry-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section stop-writer — P-F05, P-H12.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/andon-at-act.test.ts -t '^conveyor stop_writer '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_F05 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/andon-at-act.test.ts -t '^conveyor stop_writer P_F05$'` -> rc 1 and prints not ok P_F05
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/andon-at-act.test.ts -t '^module ceiling stop_writer$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### role-origin — C04a authenticate role finalization
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: effect-fence
existing: (new)
relates: ompkit-2dqpi
discovered-from: P-D03, P-D08, P-A04, P-FUZZ-ROLE-ORIGIN
WHAT: (a) Bind authenticated spawn/session, epoch and lab prior to accepting result, missing identity text can recover only from authentic child evidence, never from relabeling stale payload.
paths: src/pipeline-role-origin.ts tests/pipeline/role-origin.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts roleResultSchema [a]
OUTPUT: normalized-role-result-origin
INPUT: effect-fence/current-at-act-fence
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section role-origin — P-D03, P-D08, P-A04, P-FUZZ-ROLE-ORIGIN.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At roleResultSchema wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/role-origin.test.ts -t '^conveyor role_origin '` -> 5 pass
- [ ] [a] [build] planted: Planted negative: P_D03 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/role-origin.test.ts -t '^conveyor role_origin P_D03$'` -> rc 1 and prints not ok P_D03
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/role-origin.test.ts -t '^module ceiling role_origin$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### spend-ledger — C05 atomic bounded aggregate spend
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: journal, effect-fence
existing: (new)
relates: ompkit-htv6k
discovered-from: P-F02, P-U06, P-D06
WHAT: (a) Fence explicitly authorized debit caps across role and fallbacks, no default token cap reintroduced. Meter uncertainty and model availability distinct.
paths: src/pipeline-spend.ts tests/pipeline/spend-intent.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts resolveBudgets [a]
OUTPUT: pre-spawn-debit
INPUT: journal/durable-intent-store, effect-fence/current-at-act-fence
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section spend-ledger — P-F02, P-U06, P-D06.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At resolveBudgets wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/spend-intent.test.ts -t '^conveyor spend_ledger '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_F02 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/spend-intent.test.ts -t '^conveyor spend_ledger P_F02$'` -> rc 1 and prints not ok P_F02
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/spend-intent.test.ts -t '^module ceiling spend_ledger$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### reason-registry — C10x reason and pure next-action authority
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: effect-fence, stop-writer, proof-plan
existing: (new)
relates: ompkit-23a46
discovered-from: P-H26, P-H33
WHAT: (a) Own normalized production decisions over closed state and reason, current trusted inputs and I/O-free decisions. Reuse existing native hooks. Coverage maps every emitted reason and raw legacy spelling (unknown is safe and preserves input).
paths: src/pipeline-decide.ts tests/pipeline/decision-registry.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts isTerminal [a]
OUTPUT: typed-conductor-decisions
INPUT: effect-fence/current-at-act-fence, stop-writer/persistent-andon-fence, proof-plan/plan-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section reason-registry — P-H26, P-H33.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At isTerminal wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/decision-registry.test.ts -t '^conveyor reason_registry '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_H26 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/decision-registry.test.ts -t '^conveyor reason_registry P_H26$'` -> rc 1 and prints not ok P_H26
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/decision-registry.test.ts -t '^module ceiling reason_registry$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### board-route — C12 registered route and acknowledged handoff
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: journal, stop-writer
existing: (new)
relates: ompkit-b03it
discovered-from: P-H23, P-D01
WHAT: (a) Resolve registered Board location before unattended admit, preserve stable pending key and original honor of custody until readback confirms receipt and claimed repair. All channel and blocking errors typed.
paths: src/pipeline-blocker-route.ts tests/pipeline/blocker-route.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts boardBin [a]
OUTPUT: durable-andon-delivery
INPUT: journal/durable-intent-store, stop-writer/persistent-andon-fence
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section board-route — P-H23, P-D01.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At boardBin wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/blocker-route.test.ts -t '^conveyor board_route '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_H23 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/blocker-route.test.ts -t '^conveyor board_route P_H23$'` -> rc 1 and prints not ok P_H23
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/blocker-route.test.ts -t '^module ceiling board_route$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### admit-custody — C03 qualify and reserve exact paths before effects
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: resource-fit, stop-writer, tracker-release
existing: (new)
relates: ompkit-3s9r4
discovered-from: P-F14, P-F16, P-H07, P-U27, P-U38, P-A02, P-A03
WHAT: (a) Record settlement intent before native claim, then compare ready/assignee and reserve canonical owned paths, lawful compensation only for same actor and revision.
paths: src/pipeline-admit-custody.ts tests/pipeline/admit-custody.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts admit [a]
OUTPUT: exact-resource-reservation
INPUT: resource-fit/admission-capacity-adapter, stop-writer/persistent-andon-fence, tracker-release/exact-tracker-custody
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section admit-custody — P-F14, P-F16, P-H07, P-U27, P-U38, P-A02, P-A03.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At admit wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/admit-custody.test.ts -t '^conveyor admit_custody '` -> 8 pass
- [ ] [a] [build] planted: Planted negative: P_F14 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/admit-custody.test.ts -t '^conveyor admit_custody P_F14$'` -> rc 1 and prints not ok P_F14
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/admit-custody.test.ts -t '^module ceiling admit_custody$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### retained-candidate — C11a retain one sealed candidate independently of checkout
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: journal, admit-custody
existing: (new)
relates: ompkit-895ey
discovered-from: P-F25, P-F26, P-H09, P-U02, P-U03, P-U04, P-U10, P-U11, P-U32, P-D13, P-H43
WHAT: (a) Use existing ref/owned checkout machinery to retain prior proof evidence, check actual subject and authorized scope on restore. Reaper or conflict never prompts blind rebuild. Bind a clean parent snapshot and reject foreign uncommitted content even within a held path.
paths: src/pipeline-retain-candidate.ts tests/pipeline/candidate-retention.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: reviewed-candidate-recovery
INPUT: journal/durable-intent-store, admit-custody/exact-resource-reservation
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section retained-candidate — P-F25, P-F26, P-H09, P-U02, P-U03, P-U04, P-U10, P-U11, P-U32, P-D13, P-H43.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/candidate-retention.test.ts -t '^conveyor retained_candidate '` -> 12 pass
- [ ] [a] [build] planted: Planted negative: P_H43 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/candidate-retention.test.ts -t '^conveyor retained_candidate P_H43$'` -> rc 1 and prints not ok P_H43
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/candidate-retention.test.ts -t '^module ceiling retained_candidate$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### serve-select — C12a native registered eligible work selection
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: admit-custody, board-route, plan-intake
existing: (new)
relates: ompkit-b03it, ompkit-wgmq1b.3
discovered-from: P-H03, P-U29, P-D04
WHAT: (a) Use actual healthy tracker ready and show reads and known registration/role envelopes, ranking orders only current eligible work, no false idle after failed adapter, record bounded pre-ledger spawn intent.
paths: src/pipeline-serve-select.ts tests/pipeline/serve-select.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: registered-due-validator
INPUT: admit-custody/exact-resource-reservation, board-route/durable-andon-delivery, plan-intake/normalized-grade-and-slice
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section serve-select — P-H03, P-U29, P-D04.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/serve-select.test.ts -t '^conveyor serve_select '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_H03 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/serve-select.test.ts -t '^conveyor serve_select P_H03$'` -> rc 1 and prints not ok P_H03
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/serve-select.test.ts -t '^module ceiling serve_select$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### bind-admission — Invoke pure admission and first-effect guard from driver
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: admit-custody, plan-link, ledger-invocation, reason-registry, claim-readiness, plan-enforcing, proof-plan, proof-publish, proof-retry, plan-intake, tracker-release
existing: (new)
discovered-from: P-BIND-ADMISSION
WHAT: (a) After the listed producers pass, replace driver admission/first claim with their readbacks and guarded native effect. Create the owned conductor-admission test; exercise scoped preview, native guarded claim and exact custody in scratch.
paths: src/bead-pipeline.ts tests/pipeline/conductor-admission.test.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: driver-admit-station
INPUT: admit-custody/exact-resource-reservation, plan-link/intake-plan-link-contract, ledger-invocation/invocation-event-envelope, reason-registry/typed-conductor-decisions, claim-readiness/native-claim-readiness-policy, plan-enforcing/strict-build-admit-contract, proof-plan/plan-theorem-vectors, proof-publish/publish-theorem-vectors, proof-retry/retry-theorem-vectors, plan-intake/normalized-grade-and-slice, tracker-release/exact-tracker-custody
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section bind-admission — P-BIND-ADMISSION.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
TARGET: Replay the consumed producer vectors through native driver call sites; keep the separate unique parent branch for this item.
TARGET: Before edits, replay the selected existing native call with the merged producer updates. The remaining conductor splice must still be red for the named effect. If it already passes, stop under CONTROL_PASSES_AT_PARENT and scope the actual residual; do not delete a producer call to manufacture a parent defect.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/conductor-admission.test.ts -t '^conveyor bind_admission '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_BIND_ADMISSION named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/conductor-admission.test.ts -t '^conveyor bind_admission P_BIND_ADMISSION$'` -> rc 1 and prints not ok P_BIND_ADMISSION
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/conductor-admission.test.ts -t '^module ceiling bind_admission$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### role-exit — C04c normalize role exit and deterministic rework
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: role-finality, tracker-release, proof-retry
existing: (new)
relates: ompkit-2dqpi
discovered-from: P-F13, P-F15, P-U16, P-A07
WHAT: (a) Map native exit/signal, semantic NOT_DONE, repeated deterministic original assertion and failed handoff to distinct dispositions. Preserve partial sealed work and give planner exact unmet obligation. Extend the shipped ROUNDCAP1 persistence and classification; do not add a second counter.
paths: src/pipeline-round-cap.ts tests/pipeline/role-disposition.test.ts
plant-parent: src/pipeline-round-cap.ts atRoundCap [a]
OUTPUT: persistent-round-cap
INPUT: role-finality/native-role-finality, tracker-release/exact-tracker-custody, proof-retry/retry-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section role-exit — P-F13, P-F15, P-U16, P-A07.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/role-disposition.test.ts -t '^conveyor role_exit '` -> 5 pass
- [ ] [a] [build] planted: Planted negative: P_F13 named behavioral assertion: `sh scripts/plant-parent.sh src/pipeline-round-cap.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/role-disposition.test.ts -t '^conveyor role_exit P_F13$'` -> rc 1 and prints not ok P_F13
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### role-route — C04d route only operation-level transient refusal
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: role-finality, spend-ledger, role-origin
existing: (new)
relates: ompkit-2dqpi
discovered-from: P-F10, P-F31, P-H10
WHAT: (a) Apply required lab/model/capability before a fallback reservation, do not route around permission or semantic refusal.
paths: src/pipeline-role-route.ts tests/pipeline/role-fallback-refusal.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: policy-preserving-role-dispatch
INPUT: role-finality/native-role-finality, spend-ledger/pre-spawn-debit, role-origin/normalized-role-result-origin
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section role-route — P-F10, P-F31, P-H10.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/role-fallback-refusal.test.ts -t '^conveyor role_route '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_F10 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/role-fallback-refusal.test.ts -t '^conveyor role_route P_F10$'` -> rc 1 and prints not ok P_F10
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/role-fallback-refusal.test.ts -t '^module ceiling role_route$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### sealed-replay — C06 seal portable exact tree and original witnesses
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: retained-candidate, spec-preview
existing: (new)
relates: ompkit-6xeham
discovered-from: P-F08, P-F22, P-F28, P-F29, P-F36, P-F37, P-H25, P-U01, P-U08, P-U12, P-U35, P-H35
WHAT: (a) Use native affected replay once on exact exported tree, preserving original plan and role proof binding. Classify parent, environment and candidate failures by oracle. Valid reviewers still independent.
paths: src/pipeline-sealed-replay.ts tests/pipeline/sealed-replay.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: sealed-replay-export
INPUT: retained-candidate/reviewed-candidate-recovery, spec-preview/no-write-admission-previews
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section sealed-replay — P-F08, P-F22, P-F28, P-F29, P-F36, P-F37, P-H25, P-U01, P-U08, P-U12, P-U35, P-H35.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/sealed-replay.test.ts -t '^conveyor sealed_replay '` -> 13 pass
- [ ] [a] [build] planted: Planted negative: P_F08 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/sealed-replay.test.ts -t '^conveyor sealed_replay P_F08$'` -> rc 1 and prints not ok P_F08
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/sealed-replay.test.ts -t '^module ceiling sealed_replay$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### serve-due — C12 bounded due queue and drain
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: serve-select, effect-fence, stop-writer, proof-retry
existing: (new)
relates: ompkit-b03it, ompkit-75qvk
discovered-from: P-D05
WHAT: (a) Own due order, charged waits across reboot, fair fresh work and drain stop/pause. No alternate scheduler/driver writer. Capsule names best action, bounded alternative and evidence consumer.
paths: src/pipeline-serve-due.ts tests/pipeline/serve-due.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: same-attempt-resume-selection
INPUT: serve-select/registered-due-validator, effect-fence/current-at-act-fence, stop-writer/persistent-andon-fence, proof-retry/retry-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section serve-due — P-D05.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/serve-due.test.ts -t '^conveyor serve_due '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_D05 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/serve-due.test.ts -t '^conveyor serve_due P_D05$'` -> rc 1 and prints not ok P_D05
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/serve-due.test.ts -t '^module ceiling serve_due$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### cohort-seal — C13 immutable cohort schedule and supply
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: serve-select, ledger-invocation, cohort-shadow
existing: (new)
relates: ompkit-n40nm
discovered-from: P-H22, P-D16, P-H34, P-QUAL-PREBOOK, P-H44
WHAT: (a) Seal eligible and independently risk-scored daily starts, the numbered rolling seven-day window, independent role roster, mix floors, sponsor capacity and available budget. Refuse unknown attribution or a missed sealer without silently resealing or replacing a slot.
paths: src/pipeline-cohort-seal.ts tests/pipeline/cohort-seal.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: immutable-booked-attempt-slots
INPUT: serve-select/registered-due-validator, ledger-invocation/invocation-event-envelope, cohort-shadow/snapshot-attempt-report
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section cohort-seal — P-H22, P-D16, P-H34, P-QUAL-PREBOOK, P-H44.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/cohort-seal.test.ts -t '^conveyor cohort_seal '` -> 6 pass
- [ ] [a] [build] planted: Planted negative: P_H22 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/cohort-seal.test.ts -t '^conveyor cohort_seal P_H22$'` -> rc 1 and prints not ok P_H22
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/cohort-seal.test.ts -t '^module ceiling cohort_seal$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### route-proof — C08 no-PR exact independent authorized local proof
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: sealed-replay
existing: (new)
relates: ompkit-301x4
discovered-from: P-F06, P-H19, P-U36, P-D11
WHAT: (a) Validate real hosted or scoped no-CI authority and local same-head required checks before any PR and again at act. Expiry or previously visible PR invalidates exception.
paths: src/pipeline-route-proof.ts tests/pipeline/route-proof.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: exact-route-authority
INPUT: sealed-replay/sealed-replay-export
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section route-proof — P-F06, P-H19, P-U36, P-D11.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/route-proof.test.ts -t '^conveyor route_proof '` -> 5 pass
- [ ] [a] [build] planted: Planted negative: P_F06 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/route-proof.test.ts -t '^conveyor route_proof P_F06$'` -> rc 1 and prints not ok P_F06
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/route-proof.test.ts -t '^module ceiling route_proof$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-retry — C16a4 prove cancel sticky and bounded lawful progress
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: proof-project
existing: (new)
discovered-from: P-PROOF-RETRY
WHAT: (a) Prove cancel_sticky, retries_bounded, retry_needs_changed_cause and resume_progress over persisted line decisions, unknown external evidence gives a legitimate hold. Add only the matching frozen theorem family and its declaration inventory to the required hosted Lake target; freeze Spec separately before proof writes.
paths: formal/conveyor/Spec/Retry.lean formal/conveyor/Proofs/Retry.lean tests/pipeline/formal-retry.test.ts formal/conveyor/Audit.lean .github/workflows/ci.yml
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: retry-theorem-vectors
INPUT: proof-project/pinned-lean-audit-runner
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-retry — P-PROOF-RETRY; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-retry.test.ts -t '^conveyor proof_retry '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_RETRY named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/formal-retry.test.ts -t '^conveyor proof_retry P_PROOF_RETRY$'` -> rc 1 and prints not ok P_PROOF_RETRY
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### land-parent — C07b C09 refresh stale base safely
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: candidate-prepush, effect-fence
existing: (new)
relates: ompkit-cpo5k
discovered-from: P-H15, P-U07, P-U14, P-U24, P-U26, P-U31, P-A09, P-LAND-NONANCESTOR
WHAT: (a) Pin fresh base before PR and bounded reparent once through native helper, rerun affected proof and require fresh policy votes as needed. Parent-red and suspect empty candidate stay held.
paths: src/pipeline-land-parent.ts tests/pipeline/land-parent.test.ts src/land.ts
plant-parent: src/land.ts landExactParentRun [a]
OUTPUT: current-parent-and-replay
INPUT: candidate-prepush/candidate-affected-prepush, effect-fence/current-at-act-fence
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section land-parent — P-H15, P-U07, P-U14, P-U24, P-U26, P-U31, P-A09, P-LAND-NONANCESTOR.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At landExactParentRun wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/land.ts=4471. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/land-parent.test.ts -t '^conveyor land_parent '` -> 9 pass
- [ ] [a] [build] planted: Planted negative: P_H15 named behavioral assertion: `sh scripts/plant-parent.sh src/land.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/land-parent.test.ts -t '^conveyor land_parent P_H15$'` -> rc 1 and prints not ok P_H15
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/land-parent.test.ts -t '^module ceiling land_parent$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### bind-role — Invoke origin, replay and role route from driver
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: bind-admission, role-route, role-exit, role-input-boundary
existing: (new)
discovered-from: P-BIND-ROLE
WHAT: (a) Replace role lookup and decision splice for authenticated result plus focused pre-review replay in one station, unrelated role limits and actual run entry stay intact. Exercise native at-act behavior through the conductor with consumed station fixtures; use unique binding P-id, not duplicate producer IDs.
paths: src/bead-pipeline.ts tests/pipeline/conductor-role.test.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: driver-role-station
INPUT: bind-admission/driver-admit-station, role-route/policy-preserving-role-dispatch, role-exit/persistent-round-cap, role-input-boundary/scoped-role-capability-check
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section bind-role — P-BIND-ROLE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
TARGET: Replay the consumed producer vectors through native driver call sites; keep the separate unique parent branch for this item.
TARGET: Before edits, replay the selected existing native call with the merged producer updates. The remaining conductor splice must still be red for the named effect. If it already passes, stop under CONTROL_PASSES_AT_PARENT and scope the actual residual; do not delete a producer call to manufacture a parent defect.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/conductor-role.test.ts -t '^conveyor bind_role '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_BIND_ROLE named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/conductor-role.test.ts -t '^conveyor bind_role P_BIND_ROLE$'` -> rc 1 and prints not ok P_BIND_ROLE
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/conductor-role.test.ts -t '^module ceiling bind_role$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### host-preflight — C12 unattended host prerequisite readback
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: serve-select, route-proof
existing: (new)
relates: ompkit-fzkta
discovered-from: P-D15
WHAT: (a) Check exact signed binary, registered launchd identity and PATH/HOME, volume, GitHub/SSH/keychain route and role clock before dequeue, who sees action on each failure.
paths: src/pipeline-host-preflight.ts tests/pipeline/host-preflight.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: installed-host-capabilities
INPUT: serve-select/registered-due-validator, route-proof/exact-route-authority
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section host-preflight — P-D15.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/host-preflight.test.ts -t '^conveyor host_preflight '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_D15 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/host-preflight.test.ts -t '^conveyor host_preflight P_D15$'` -> rc 1 and prints not ok P_D15
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/host-preflight.test.ts -t '^module ceiling host_preflight$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### hosted-check — C07 exact required CI set
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: pr-open
existing: (new)
relates: ompkit-qdgwz
discovered-from: P-F17, P-F20, P-H13, P-U05, P-D09, P-FUZZ-HOSTED-CHECK
WHAT: (a) Compare approved head, required CI set and native run status, missing, canceled, stale, pending and genuine red all differ. Webhook only wakes.
paths: src/pipeline-hosted-proof.ts tests/pipeline/hosted-proof.test.ts src/pr.ts
plant-parent: src/pr.ts prOpenCommand [a]
OUTPUT: pinned-head-hosted-evidence
INPUT: pr-open/exact-pr-create-readback
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section hosted-check — P-F17, P-F20, P-H13, P-U05, P-D09, P-FUZZ-HOSTED-CHECK.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At prOpenCommand wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/hosted-proof.test.ts -t '^conveyor hosted_check '` -> 7 pass
- [ ] [a] [build] planted: Planted negative: P_F17 named behavioral assertion: `sh scripts/plant-parent.sh src/pr.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/hosted-proof.test.ts -t '^conveyor hosted_check P_F17$'` -> rc 1 and prints not ok P_F17
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### publish-writer — C09a native at-act publish CAS
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: land-parent, hosted-check, route-proof, reason-registry, proof-publish, tracker-release
existing: (new)
relates: ompkit-dnyuw
discovered-from: P-F18, P-H14, P-U22
WHAT: (a) Hook final actual writer into shared current decision and immutable original authority, including ordinary/manual and conductor routes. Reject stale second review and wrong-SHA CI without relabel, even when patch is same.
paths: src/land.ts src/converge.ts tests/pipeline/land-writer-proof.test.ts
plant-parent: src/land.ts landExactParentRun [a]
OUTPUT: conditional-land-writer
INPUT: land-parent/current-parent-and-replay, hosted-check/pinned-head-hosted-evidence, route-proof/exact-route-authority, reason-registry/typed-conductor-decisions, proof-publish/publish-theorem-vectors, tracker-release/exact-tracker-custody
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section publish-writer — P-F18, P-H14, P-U22.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q6 measured src/land.ts=4471, src/converge.ts=836. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/land-writer-proof.test.ts -t '^conveyor publish_writer '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_F18 named behavioral assertion: `sh scripts/plant-parent.sh src/land.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/land-writer-proof.test.ts -t '^conveyor publish_writer P_F18$'` -> rc 1 and prints not ok P_F18
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/land-writer-proof.test.ts -t '^module ceiling publish_writer$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### publication-observe — C09 exact causal publication readback
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: publish-writer
existing: (new)
relates: ompkit-dnyuw
discovered-from: P-F09, P-H16
WHAT: (a) Bind authoritative target ancestry AND operation receipt to approved subject, keep unrelated tip, hand publish and foreign equal patch distinct, retain regression for old v0.2.217 successor contrast.
paths: src/pipeline-land-observation.ts tests/pipeline/publication-observation.test.ts src/land.ts
plant-parent: src/land.ts afterLand [a]
OUTPUT: exact-publication-receipt
INPUT: publish-writer/conditional-land-writer
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section publication-observe — P-F09, P-H16.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At afterLand wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/land.ts=4471. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/publication-observation.test.ts -t '^conveyor publication_observe '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_F09 named behavioral assertion: `sh scripts/plant-parent.sh src/land.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/publication-observation.test.ts -t '^conveyor publication_observe P_F09$'` -> rc 1 and prints not ok P_F09
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/publication-observation.test.ts -t '^module ceiling publication_observe$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### publication-settle — C11b/c delayed PR/ref write settlement
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: publication-observe, pr-open, effect-fence, stop-writer, tracker-release
existing: (new)
relates: ompkit-jlog8
discovered-from: P-F33, P-A06
WHAT: (a) Observe stable pending PR/ref keys after child exit, restart or delayed competing ACK, no retry until definitively settled non-effect under current authority.
paths: src/pipeline-publication-settle.ts tests/pipeline/publication-settle.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: durable-publication-settlement
INPUT: publication-observe/exact-publication-receipt, pr-open/exact-pr-create-readback, effect-fence/current-at-act-fence, stop-writer/persistent-andon-fence, tracker-release/exact-tracker-custody
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section publication-settle — P-F33, P-A06.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/publication-settle.test.ts -t '^conveyor publication_settle '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_F33 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/publication-settle.test.ts -t '^conveyor publication_settle P_F33$'` -> rc 1 and prints not ok P_F33
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/publication-settle.test.ts -t '^module ceiling publication_settle$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### close-original — C10 immutable original-set exact close check
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: publication-observe, reason-registry, tracker-release, proof-close
existing: (new)
relates: ompkit-os297j
discovered-from: P-F27, P-F34, P-H18, P-U15, P-U17, P-U18, P-U20, P-A08
WHAT: (a) Verify exact causal published export, distinct child identity, original box IDs/digest/phase/current policy and native tracker root. Generic child handoff is not completion on this route.
paths: src/pipeline-close-proof.ts tests/pipeline/close-original.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts closeStation [a]
OUTPUT: original-obligation-proof
INPUT: publication-observe/exact-publication-receipt, reason-registry/typed-conductor-decisions, tracker-release/exact-tracker-custody, proof-close/close-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section close-original — P-F27, P-F34, P-H18, P-U15, P-U17, P-U18, P-U20, P-A08.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At closeStation wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/close-original.test.ts -t '^conveyor close_original '` -> 9 pass
- [ ] [a] [build] planted: Planted negative: P_F27 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/close-original.test.ts -t '^conveyor close_original P_F27$'` -> rc 1 and prints not ok P_F27
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/close-original.test.ts -t '^module ceiling close_original$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-publish — C16a3 prove publish and exclusive ownership
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: proof-project
existing: (new)
discovered-from: P-PROOF-PUBLISH
WHAT: (a) Prove publish_guard, stale_or_unknown_no_write and takeover_fences with current exact votes, epoch and definitively settled non-effect distinct from empty read. Add only the matching frozen theorem family and its declaration inventory to the required hosted Lake target; freeze Spec separately before proof writes.
paths: formal/conveyor/Spec/Publish.lean formal/conveyor/Proofs/Publish.lean tests/pipeline/formal-publish.test.ts formal/conveyor/Audit.lean .github/workflows/ci.yml
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: publish-theorem-vectors
INPUT: proof-project/pinned-lean-audit-runner
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-publish — P-PROOF-PUBLISH; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-publish.test.ts -t '^conveyor proof_publish '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_PUBLISH named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/formal-publish.test.ts -t '^conveyor proof_publish P_PROOF_PUBLISH$'` -> rc 1 and prints not ok P_PROOF_PUBLISH
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### bind-publication — Invoke native PR/ref settlement from driver
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: bind-role, publication-settle, hosted-check, route-proof, land-parent
existing: (new)
discovered-from: P-BIND-PUBLICATION, P-U39
WHAT: (a) Replace stale approval handoff and settle exact PR/ref before resuming the same stage, preserve normal already-observed outcomes and readback authority. Exercise native at-act behavior through the conductor with consumed station fixtures; use unique binding P-id, not duplicate producer IDs.
paths: src/bead-pipeline.ts tests/pipeline/conductor-publication.test.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: driver-publication-station
INPUT: bind-role/driver-role-station, publication-settle/durable-publication-settlement, hosted-check/pinned-head-hosted-evidence, route-proof/exact-route-authority, land-parent/current-parent-and-replay
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section bind-publication — P-BIND-PUBLICATION, P-U39.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
TARGET: Replay the consumed producer vectors through native driver call sites; keep the separate unique parent branch for this item.
TARGET: Before edits, replay the selected existing native call with the merged producer updates. The remaining conductor splice must still be red for the named effect. If it already passes, stop under CONTROL_PASSES_AT_PARENT and scope the actual residual; do not delete a producer call to manufacture a parent defect.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/conductor-publication.test.ts -t '^conveyor bind_publication '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_BIND_PUBLICATION named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/conductor-publication.test.ts -t '^conveyor bind_publication P_BIND_PUBLICATION$'` -> rc 1 and prints not ok P_BIND_PUBLICATION
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/conductor-publication.test.ts -t '^module ceiling bind_publication$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### close-settle — C11d native closure and cleanup reconciliation
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: close-original, stop-writer
existing: (new)
relates: ompkit-n40nm
discovered-from: P-H17, P-U19, P-D10
WHAT: (a) Reconcile comment/tick/close/cleanup at each prior-effect checkpoint against each distinct native event. Do not let one acknowledged close certify a different plan or outstanding obligation.
paths: src/pipeline-close-settle.ts tests/pipeline/close-settle.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts closeStation [a]
OUTPUT: exact-native-close-settlement
INPUT: close-original/original-obligation-proof, stop-writer/persistent-andon-fence
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section close-settle — P-H17, P-U19, P-D10.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At closeStation wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/close-settle.test.ts -t '^conveyor close_settle '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_H17 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/close-settle.test.ts -t '^conveyor close_settle P_H17$'` -> rc 1 and prints not ok P_H17
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/close-settle.test.ts -t '^module ceiling close_settle$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### published-stock — C18 native digest stock and continuation
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: publication-settle, close-original, cohort-shadow
existing: (new)
relates: ompkit-1ra0d.252.2
discovered-from: P-U34, P-D17
WHAT: (a) Expose published-unclosed by proof tier, authoritative target and tracker status, an exact causal case can only resume at verifier on same attempt, not PR or land. Live drain is a subsequent separately authorized act.
paths: src/pipeline-published.ts tests/pipeline/published-stock.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts closeStation [a]
OUTPUT: attributable-incomplete-publications
INPUT: publication-settle/durable-publication-settlement, close-original/original-obligation-proof, cohort-shadow/snapshot-attempt-report
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section published-stock — P-U34, P-D17.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At closeStation wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/published-stock.test.ts -t '^conveyor published_stock '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_U34 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/published-stock.test.ts -t '^conveyor published_stock P_U34$'` -> rc 1 and prints not ok P_U34
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/published-stock.test.ts -t '^module ceiling published_stock$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-close — C16a2 prove closed and original close admission
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: proof-project
existing: (new)
discovered-from: P-PROOF-CLOSE
WHAT: (a) Start from Fable inverse close guard and rich receipt witnesses, prove closed_sound, issueClose_sound and closed_absorbing. Add only the matching frozen theorem family and its declaration inventory to the required hosted Lake target; freeze Spec separately before proof writes.
paths: formal/conveyor/Spec/Close.lean formal/conveyor/Proofs/Close.lean tests/pipeline/formal-close.test.ts formal/conveyor/Audit.lean .github/workflows/ci.yml
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: close-theorem-vectors
INPUT: proof-project/pinned-lean-audit-runner
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-close — P-PROOF-CLOSE; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-close.test.ts -t '^conveyor proof_close '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_CLOSE named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/formal-close.test.ts -t '^conveyor proof_close P_PROOF_CLOSE$'` -> rc 1 and prints not ok P_PROOF_CLOSE
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### verify-native — Strict original obligation option in native verify
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: close-original
existing: (new)
discovered-from: P-VERIFY-NATIVE
WHAT: (a) Add exact route-owned original acceptance binding to existing native verify. Cannot tick another tracker or defer original boxes into a child when conveyor attribution is requested. Other documented native verify workflows unchanged.
paths: src/verify.ts tests/pipeline/verify-original-route.test.ts
plant-parent: src/verify.ts verifyBead [a]
OUTPUT: strict-native-original-verifier
INPUT: close-original/original-obligation-proof
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section verify-native — P-VERIFY-NATIVE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/verify.ts=2620. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/verify-original-route.test.ts -t '^conveyor verify_native '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_VERIFY_NATIVE named behavioral assertion: `sh scripts/plant-parent.sh src/verify.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/verify-original-route.test.ts -t '^conveyor verify_native P_VERIFY_NATIVE$'` -> rc 1 and prints not ok P_VERIFY_NATIVE
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/verify-original-route.test.ts -t '^module ceiling verify_native$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### install-wake — C10/C14 same-attempt awaiting install wake
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: close-original, close-settle, release-hold, serve-due
existing: (new)
relates: ompkit-fzkta
discovered-from: P-H28, P-U30, P-A05
WHAT: (a) On accepted signed installed release event or bounded due probe resume exact published attempt, exact original boxes and attested version. No rebuild, other wakes unaffected.
paths: src/pipeline-install-wake.ts tests/pipeline/wake-station.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts closeStation [a]
OUTPUT: matching-installed-resume-proof
INPUT: close-original/original-obligation-proof, close-settle/exact-native-close-settlement, release-hold/pinned-conductor-update-hold, serve-due/same-attempt-resume-selection
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section install-wake — P-H28, P-U30, P-A05.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At closeStation wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/wake-station.test.ts -t '^conveyor install_wake '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_H28 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/wake-station.test.ts -t '^conveyor install_wake P_H28$'` -> rc 1 and prints not ok P_H28
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/wake-station.test.ts -t '^module ceiling install_wake$'` -> 1 pass
- [ ] [a] [build] control: Existing parked, old release and live refusal controls at tests/pipeline/live-station.test.ts:72-135: `bun test tests/pipeline/live-station.test.ts -t 'a live bead parks|a live box that fails'` -> 2 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### cohort-score — C13 native stats slot join and causal credit
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: cohort-seal, close-settle, published-stock, proof-credit
existing: (new)
relates: ompkit-n40nm
discovered-from: P-S00, P-FUZZ-COHORT-SCORE, P-QUAL-STREAM, P-H45
WHAT: (a) Join scheduled slots to native effect identities, no-rescue trusted streams, complete observations and independent cutoffs. Return 35 adjudications and stock with no fiction. Require complete authority and budget evidence; joined attributable and unknown-cause stock both hold graduation. Missing booked role or capacity counts as a new observed loss, never a substituted pass.
paths: src/pipeline-cohort-credit.ts tests/pipeline/cohort-credit.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: causal-per-slot-adjudications
INPUT: cohort-seal/immutable-booked-attempt-slots, close-settle/exact-native-close-settlement, published-stock/attributable-incomplete-publications, proof-credit/credit-theorem-vectors
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section cohort-score — P-S00, P-FUZZ-COHORT-SCORE, P-QUAL-STREAM, P-H45.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/cohort-credit.test.ts -t '^conveyor cohort_score '` -> 5 pass
- [ ] [a] [build] planted: Planted negative: P_S00 named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/cohort-credit.test.ts -t '^conveyor cohort_score P_S00$'` -> rc 1 and prints not ok P_S00
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/cohort-credit.test.ts -t '^module ceiling cohort_score$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### bind-close — Invoke one exact verifier/live/close decision from driver
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: bind-publication, verify-native, close-settle, install-wake
existing: (new)
discovered-from: P-BIND-CLOSE
WHAT: (a) Replace one close station splice with exact published checkpoint, typed live park or native readback, require caller-supplied tracker identity to reach every native writer. Exercise native at-act behavior through the conductor with consumed station fixtures; use unique binding P-id, not duplicate producer IDs.
paths: src/bead-pipeline.ts tests/pipeline/conductor-close.test.ts
plant-parent: src/bead-pipeline.ts closeStation [a]
OUTPUT: driver-close-station
INPUT: bind-publication/driver-publication-station, verify-native/strict-native-original-verifier, close-settle/exact-native-close-settlement, install-wake/matching-installed-resume-proof
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section bind-close — P-BIND-CLOSE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
TARGET: Replay the consumed producer vectors through native driver call sites; keep the separate unique parent branch for this item.
TARGET: Before edits, replay the selected existing native call with the merged producer updates. The remaining conductor splice must still be red for the named effect. If it already passes, stop under CONTROL_PASSES_AT_PARENT and scope the actual residual; do not delete a producer call to manufacture a parent defect.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/conductor-close.test.ts -t '^conveyor bind_close '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_BIND_CLOSE named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/conductor-close.test.ts -t '^conveyor bind_close P_BIND_CLOSE$'` -> rc 1 and prints not ok P_BIND_CLOSE
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/conductor-close.test.ts -t '^module ceiling bind_close$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-credit — C16a5 prove exact causal credit
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: proof-project
existing: (new)
discovered-from: P-PROOF-CREDIT
WHAT: (a) Prove credit_once and credit_sound over bound publication/native event/independent verifier and complete no-rescue interval. Add only the matching frozen theorem family and its declaration inventory to the required hosted Lake target; freeze Spec separately before proof writes.
paths: formal/conveyor/Spec/Credit.lean formal/conveyor/Proofs/Credit.lean tests/pipeline/formal-credit.test.ts formal/conveyor/Audit.lean .github/workflows/ci.yml
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: credit-theorem-vectors
INPUT: proof-project/pinned-lean-audit-runner
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-credit — P-PROOF-CREDIT; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-credit.test.ts -t '^conveyor proof_credit '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_CREDIT named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/formal-credit.test.ts -t '^conveyor proof_credit P_PROOF_CREDIT$'` -> rc 1 and prints not ok P_PROOF_CREDIT
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### cli-cohort-wire — Expose native stats cohort and digest stock
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: cli-check-wire, cohort-score, published-stock
existing: (new)
relates: ompkit-n40nm
discovered-from: P-CLI-COHORT-WIRE
WHAT: (a) Add cohort read-only selection to existing stats, expose same read-only stock in digest. Seal is separate from score, exact intended schedule is provisioned by independent owner.
paths: src/commands.ts tests/cli/pipeline-cohort-wire.test.ts README.md
plant-parent: src/commands.ts pipeline [a]
OUTPUT: installed-cohort-reader
INPUT: cli-check-wire/installed-readiness-command, cohort-score/causal-per-slot-adjudications, published-stock/attributable-incomplete-publications
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section cli-cohort-wire — P-CLI-COHORT-WIRE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/commands.ts=1616. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
TARGET: Update the existing README pipeline command reference with the exact added flags and current installed syntax; keep the unrelated command entries unchanged.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/cli/pipeline-cohort-wire.test.ts -t '^conveyor cli_cohort_wire '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_CLI_COHORT_WIRE named behavioral assertion: `sh scripts/plant-parent.sh src/commands.ts CONVEYOR_PARENT_MODULE -- bun test tests/cli/pipeline-cohort-wire.test.ts -t '^conveyor cli_cohort_wire P_CLI_COHORT_WIRE$'` -> rc 1 and prints not ok P_CLI_COHORT_WIRE
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/cli/pipeline-cohort-wire.test.ts -t '^module ceiling cli_cohort_wire$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### bind-service — Invoke native pause/due/start decisions from driver
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: bind-close, serve-due, host-preflight
existing: (new)
discovered-from: P-BIND-SERVICE
WHAT: (a) Call already tested selector, due/stop APIs, stable pre-start debit/claim and pinned invocation from the service entry. Retire replaced branches and keep trace-only readback. Exercise native at-act behavior through the conductor with consumed station fixtures; use unique binding P-id, not duplicate producer IDs.
paths: src/bead-pipeline.ts tests/pipeline/conductor-serve.test.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: driver-serve-entry
INPUT: bind-close/driver-close-station, serve-due/same-attempt-resume-selection, host-preflight/installed-host-capabilities
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section bind-service — P-BIND-SERVICE.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
TARGET: Replay the consumed producer vectors through native driver call sites; keep the separate unique parent branch for this item.
TARGET: Before edits, replay the selected existing native call with the merged producer updates. The remaining conductor splice must still be red for the named effect. If it already passes, stop under CONTROL_PASSES_AT_PARENT and scope the actual residual; do not delete a producer call to manufacture a parent defect.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/conductor-serve.test.ts -t '^conveyor bind_service '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_BIND_SERVICE named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/conductor-serve.test.ts -t '^conveyor bind_service P_BIND_SERVICE$'` -> rc 1 and prints not ok P_BIND_SERVICE
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/conductor-serve.test.ts -t '^module ceiling bind_service$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-vectors — C16b export typed Lean witnesses
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: proof-plan, proof-close, proof-publish, proof-retry, proof-credit, proof-project
existing: (new)
discovered-from: P-PROOF-VECTORS
WHAT: (a) Produce deterministic Lean prefix vectors including all action partitions and real normalized witness IDs, audit expected named declarations and cross-reference source contract.
paths: formal/conveyor/Vectors.lean formal/conveyor/vectors/conveyor.json .github/workflows/ci.yml tests/pipeline/formal-vector-contract.test.ts
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: reproducible-lean-prefix-vectors
INPUT: proof-plan/plan-theorem-vectors, proof-close/close-theorem-vectors, proof-publish/publish-theorem-vectors, proof-retry/retry-theorem-vectors, proof-credit/credit-theorem-vectors, proof-project/pinned-lean-audit-runner
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-vectors — P-PROOF-VECTORS; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate.  The owned supporting paths are one atomic wiring contract, not an additional independently deployable behavior.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-vector-contract.test.ts -t '^conveyor proof_vectors '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_VECTORS named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/formal-vector-contract.test.ts -t '^conveyor proof_vectors P_PROOF_VECTORS$'` -> rc 1 and prints not ok P_PROOF_VECTORS
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### service-job — C12 use existing locked signed service entry
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: bind-service, release-hold
existing: (new)
relates: ompkit-fzkta
discovered-from: P-H24, P-D14
WHAT: (a) Render and start only the existing locked job entry, with explicit preview, cap 1, verified host, old-writer drain, actor-independent route and immutable cohort pin. Fixture qualification precedes signed installed canary.
paths: src/service.ts tests/pipeline/service-startup.test.ts
plant-parent: src/service.ts installService [a]
OUTPUT: installed-cap-one-owner-job
INPUT: bind-service/driver-serve-entry, release-hold/pinned-conductor-update-hold
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section service-job — P-H24, P-D14.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/service.ts=2018. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/service-startup.test.ts -t '^conveyor service_job '` -> 3 pass
- [ ] [a] [build] planted: Planted negative: P_H24 named behavioral assertion: `sh scripts/plant-parent.sh src/service.ts CONVEYOR_PARENT_MODULE -- bun test tests/pipeline/service-startup.test.ts -t '^conveyor service_job P_H24$'` -> rc 1 and prints not ok P_H24
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/service-startup.test.ts -t '^module ceiling service_job$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-differential — C16b exercise shipped decision and real adapters
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: proof-vectors, spec-preview, tracker-release, admit-custody, role-finality, retained-candidate, bind-admission, sealed-replay, land-parent, bind-role, hosted-check, close-original, bind-publication, bind-close, bind-service, proof-project, ledger-invocation, cohort-score, effect-fence
existing: (new)
discovered-from: P-PROOF-DIFFERENTIAL
WHAT: (a) Emit and assert the actual conductor decision trace at the at-act driver seam, not a replica reducer. Join stable operation, epoch, outcome and causal native permit events to the frozen Lean vectors and assumption ledger; a detached vector agrees with no operational trace until this join.
paths: src/bead-pipeline.ts src/pipeline-parity.ts tests/pipeline/formal-differential.test.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: conductor-proof-parity
INPUT: proof-vectors/reproducible-lean-prefix-vectors, spec-preview/no-write-admission-previews, tracker-release/exact-tracker-custody, admit-custody/exact-resource-reservation, role-finality/native-role-finality, retained-candidate/reviewed-candidate-recovery, bind-admission/driver-admit-station, sealed-replay/sealed-replay-export, land-parent/current-parent-and-replay, bind-role/driver-role-station, hosted-check/pinned-head-hosted-evidence, close-original/original-obligation-proof, bind-publication/driver-publication-station, bind-close/driver-close-station, bind-service/driver-serve-entry, proof-project/pinned-lean-audit-runner, ledger-invocation/invocation-event-envelope, cohort-score/causal-per-slot-adjudications, effect-fence/current-at-act-fence
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-differential — P-PROOF-DIFFERENTIAL; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/formal-differential.test.ts -t '^conveyor proof_differential '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_DIFFERENTIAL named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/formal-differential.test.ts -t '^conveyor proof_differential P_PROOF_DIFFERENTIAL$'` -> rc 1 and prints not ok P_PROOF_DIFFERENTIAL
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/formal-differential.test.ts -t '^module ceiling proof_differential$'` -> 1 pass
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### proof-ci — C17 affected Lean and differential CI
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: proof-differential, service-job, cli-cohort-wire, converter-what, release-repro, proof-project
existing: (new)
discovered-from: P-PROOF-CI
WHAT: (a) In required Linux CI run the pinned Lake build and transitive audit, exact vector parity and integrated installed-runner, CLI and signed artifact fixtures. A missing case or receipt fails closed. Keep stock installs Lean-free and the bootstrap audit unchanged.
paths: .github/workflows/ci.yml tests/cli/conveyor-formal-selection.test.ts
plant-parent: .github/workflows/ci.yml jobs [a]
OUTPUT: hosted-proof-parity-check
INPUT: proof-differential/conductor-proof-parity, service-job/installed-cap-one-owner-job, cli-cohort-wire/installed-cohort-reader, converter-what/nonempty-what-parser, release-repro/exact-conductor-repro-proof, proof-project/pinned-lean-audit-runner
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section proof-ci — P-PROOF-CI; shared TARGET: proof-project/PC-00.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. 
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/cli/conveyor-formal-selection.test.ts -t '^conveyor proof_ci '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_PROOF_CI named behavioral assertion: `sh scripts/plant-parent.sh .github/workflows/ci.yml CONVEYOR_PARENT_MODULE -- bun test tests/cli/conveyor-formal-selection.test.ts -t '^conveyor proof_ci P_PROOF_CI$'` -> rc 1 and prints not ok P_PROOF_CI
- [ ] [a] [build] control: Frozen Lean kernel target with fatal warnings: `cd formal/conveyor && lake --wfail build` -> rc 0
- [ ] [a] [build] control: Exact transitive declaration inventory: `cd formal/conveyor && lake exe conveyor-audit` -> rc 0
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### qualification-readback — Read installed qualification and prevent false graduation
type: task
priority: 1
labels: mission:conveyor, conveyor
depends-on: service-job, proof-ci, cli-cohort-wire, converter-what, release-repro, proof-differential, oracle-lane
existing: (new)
discovered-from: P-QUALIFICATION-READBACK
WHAT: (a) Read exact cohort record and current authority/safety/stock guards, no automatic route switch. Require independent consumer receipt and retire prior actuator only after same signed source proves all required methods.
paths: src/pipeline-qualification.ts tests/pipeline/qualification-readback.test.ts src/bead-pipeline.ts
plant-parent: src/bead-pipeline.ts runBeadPipeline [a]
OUTPUT: independent-qualification-decision
INPUT: service-job/installed-cap-one-owner-job, proof-ci/hosted-proof-parity-check, cli-cohort-wire/installed-cohort-reader, converter-what/nonempty-what-parser, release-repro/exact-conductor-repro-proof, proof-differential/conductor-proof-parity, oracle-lane/hosted-oracle-selector
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section qualification-readback — P-QUALIFICATION-READBACK.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At runBeadPipeline wire this slice output to its existing consumer in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
TARGET: For staged code ceilings compare immediate parent with candidate; Q5 measured src/bead-pipeline.ts=7878. Net zero is permitted. Record bytes and longest line, with no statement packing. Use the real staged rule only for code extensions.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/qualification-readback.test.ts -t '^conveyor qualification_readback '` -> 2 pass
- [ ] [a] [build] planted: Planted negative: P_QUALIFICATION_READBACK named behavioral assertion: `sh scripts/plant-parent.sh src/bead-pipeline.ts PIPELINE_MODULE -- bun test tests/pipeline/qualification-readback.test.ts -t '^conveyor qualification_readback P_QUALIFICATION_READBACK$'` -> rc 1 and prints not ok P_QUALIFICATION_READBACK
- [ ] [a] [build] control: Scoped staged module headroom specimen: `bun test tests/pipeline/qualification-readback.test.ts -t '^module ceiling qualification_readback$'` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

```text
### plan-review-writer — C02b native schema-2 independent slice review writer
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: plan-registry, plan-intake
existing: (new)
relates: ompkit-3s9r4, ompkit-23a46, ompkit-lvx48z.20
discovered-from: P-H32, P-H46
WHAT: (a) Add one native schema-2 slice-review writer for `.omp/plan-reviews.jsonl`: append the row from plan-adoption step 3 with mission, slug, bead_id, slice_sha256, plan_revision, author, reviewer, evidence and recorded_at; derive both digests from exact reviewed plan bytes, require bead external_ref <mission>:<slug>, refuse self-review or duplicate/stale rows, and keep lvx48z.20 reader-only.
paths: src/plan-review-writer.ts tests/pipeline/plan-review-writer.test.ts src/planning-review-record.ts
plant-parent: src/planning-review-record.ts runPlanningReviewRecord [a]
OUTPUT: native-schema2-slice-review
INPUT: plan-registry/per-mission-reviewed-slice, plan-intake/normalized-grade-and-slice
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section plan-registry — P-H32, P-H46.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. At the native planning command wire this slice output to its existing consumer path `src/planning-review-record.ts` in the same edit. This paired producer/caller ownership is atomic: the parent assertion uses the already reachable invocation, not a new export or absent import.
ACCEPTANCE:
- [ ] [a] [build] control: Target casebook suite and exact minimal-mutation inventory: `bun test tests/pipeline/plan-review-writer.test.ts -t '^conveyor plan_review_writer '` -> 4 pass
- [ ] [a] [build] planted: Planted negative: P_H32 named behavioral assertion: `sh scripts/plant-parent.sh src/planning-review-record.ts PLAN_REVIEW_WRITER_MODULE -- bun test tests/pipeline/plan-review-writer.test.ts -t '^conveyor plan_review_writer P_H32$'` -> rc 1 and prints not ok P_H32
- [ ] [a] [build] control: Writer boundary rejects missing mission, mismatched bead ref, stale slice digest, self-review and duplicate rows with zero file change: `bun test tests/pipeline/plan-review-writer.test.ts -t '^conveyor plan_review_writer boundary '` -> 1 pass
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam.
```

The .69–.72 blocks are newly authored canonical representations of the existing native contracts. Their original three fragment files and original review provenance were not recovered here. Native WHAT/WHY/paths/plant and all acceptance cases remain unchanged, including .71[c] and closed history; OUTPUT/ORACLE/existing are explicit authored mappings, not recovered original metadata. This amendment supplies no new runtime, row/ref/status or reconversion authority.

```text
### readback-supersede — Reworked bead moves its live readback child to the new export
type: task
priority: 1
labels: mission:conveyor, plan:conveyor-verify, project:omp-kit-companion
depends-on: (none)
existing: (new)
discovered-from: chief assignment 2026-12-23
WHAT: (a) A live readback child follows a reworked bead to the new export instead of blocking: bead, deferred acceptance and an earlier export of the same bead match, the child is moved (superseded) to the new export, visible in the record, and the bead leaves pending through the moved child; the readback itself is redone on the new export, with no silent pass.
(b) Refusals stay sharp: different acceptance text is refused, and two children are refused with both ids named.
paths: src/verify.ts src/verify-showlock.ts tests/cli/readback-supersede.test.ts changelog.d/readback-supersede.md
plant-parent: src/verify.ts VERIFY_MODULE [a]
WHY: A reworked bead stays pending because its child was built for the old export and a row with more than one readback is refused outright; the child has nowhere to go on the new export.
ACCEPTANCE:
- [ ] [a] [build] control: reworked bead moves its child to the new export and pending clears `bun test ./tests/cli/readback-supersede.test.ts -t 'moves child to new export'` -> rc 0
- [ ] [a] [build] planted: planted negative: parent without the move keeps pending `sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- bun test ./tests/cli/readback-supersede.test.ts -t 'moves child to new export'` -> rc 1
- [ ] [b] [build] control: changed acceptance text and twin children are refused with ids named `bun test ./tests/cli/readback-supersede.test.ts -t 'refuses changed text and twin children'` -> rc 0
- [ ] [b] [build] planted: planted negative: parent without the refusals lets one case through `sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- bun test ./tests/cli/readback-supersede.test.ts -t 'refuses changed text and twin children'` -> rc 1
NO-CLAIM: Readback handoff change alone; it grants no release or publish step.
MISSING-PROVENANCE: original fragment /Users/josh/Developer/clutterfreespaces.ios/var/agent-tmp/crimson-orch.11844/plans/conveyor-verify.md:4 is absent; this block is recovered from native tracker bead ompkit-lvx48z.69 (description, acceptance criteria, labels, priority, timestamps) and owner repository evidence where present; the original plan review/verdict is not claimed, and unrecovered OUTPUT/INPUT/ORACLE/TARGET are not invented. Private source/review recovery requested from author CrimsonHorizon on Board #284338.
```

```text
### boxfile-missing — Box with missing test file refused at review approve and land
type: task
priority: 1
labels: mission:conveyor, plan:conveyor-verify, project:omp-kit-companion
depends-on: (none)
existing: (new)
discovered-from: chief assignment 2026-12-23
WHAT: (a) A box whose named test file lives in neither the parent nor the candidate is refused where the candidate lives: at review approve first, before anybody approves, and at land in the candidate tree; admission before a candidate lives stays a hint.
(b) One batched existence check covers the candidate side in under 200 ms; a box whose file lives in the parent or the candidate passes, and the batch call time is measured.
paths: src/bead-pipeline.ts src/cli.ts src/land.ts tests/cli/boxfile-missing.test.ts changelog.d/boxfile-missing.md
plant-parent: src/bead-pipeline.ts BEAD_PIPELINE_MODULE [a]
WHY: Boxes ran a file that lived at none of the named commits, and the miss showed at verify after push instead of at review or land time.
ACCEPTANCE:
- [ ] [a] [build] control: box naming a missing file is refused at review approve and at land `bun test ./tests/cli/boxfile-missing.test.ts -t 'refuses missing file at approve and land'` -> rc 0
- [ ] [a] [build] planted: planted negative: parent without the candidate check lets the missing file through `sh scripts/plant-parent.sh src/bead-pipeline.ts BEAD_PIPELINE_MODULE -- bun test ./tests/cli/boxfile-missing.test.ts -t 'refuses missing file at approve and land'` -> rc 1
- [ ] [b] [build] control: file present in parent or candidate passes and batch time is measured `bun test ./tests/cli/boxfile-missing.test.ts -t 'passes present file and measures batch time'` -> rc 0
- [ ] [b] [build] planted: planted negative: parent without the batch check misses the timing bound `sh scripts/plant-parent.sh src/bead-pipeline.ts BEAD_PIPELINE_MODULE -- bun test ./tests/cli/boxfile-missing.test.ts -t 'passes present file and measures batch time'` -> rc 1
NO-CLAIM: Gate placement change alone; it changes no approval policy and publishes nothing.
MISSING-PROVENANCE: original fragment /Users/josh/Developer/clutterfreespaces.ios/var/agent-tmp/crimson-orch.11844/plans/conveyor-verify.md:24 is absent; this block is recovered from native tracker bead ompkit-lvx48z.70 (description, acceptance criteria, labels, priority, timestamps) and owner repository evidence where present; the original plan review/verdict is not claimed, and unrecovered OUTPUT/INPUT/ORACLE/TARGET are not invented. Private source/review recovery requested from author CrimsonHorizon on Board #284338.
```

```text
### ciwaitname1 — Ci wait matches either workflow name and answers at once on unknown names
type: task
priority: 1
labels: mission:conveyor, plan:conveyor-ciwait, project:omp-kit-companion
depends-on: (none)
existing: (new)
discovered-from: chief assignment 2026-12-23
WHAT: (a) The wait finds a sha row by either cached name: the GitHub workflow name and the cached row name both find the row, or the workflow file decides; the requested name, the row name and the file all count as the same workflow.
(b) When the sha has cached rows but none carry the requested workflow name, the wait answers at once, naming the workflow names the sha does have; an unknown name never burns the whole timeout, and the test itself measures the answer time.
paths: src/ci-cache.ts src/cli.ts tests/cli/ci-wait-name.test.ts changelog.d/ci-wait-name.md
plant-parent: src/ci-cache.ts CI_CACHE_MODULE [a]
WHY: A wait with the GitHub workflow name found nothing in a cache whose rows carried the shorter row name, waited the whole timeout and ended unavailable with last row null although the run finished long before.
ACCEPTANCE:
- [ ] [a] [build] control: both names find the row `bun test ./tests/cli/ci-wait-name.test.ts -t 'both names find the row'` -> rc 0
- [ ] [a] [build] planted: planted negative: parent matching one name misses the other `sh scripts/plant-parent.sh src/ci-cache.ts CI_CACHE_MODULE -- bun test ./tests/cli/ci-wait-name.test.ts -t 'both names find the row'` -> rc 1
- [ ] [b] [build] control: unknown name answers at once naming the names on hand `bun test ./tests/cli/ci-wait-name.test.ts -t 'unknown name answers at once'` -> rc 0
- [ ] [b] [build] planted: planted negative: parent burns the timeout on an unknown name `sh scripts/plant-parent.sh src/ci-cache.ts CI_CACHE_MODULE -- bun test ./tests/cli/ci-wait-name.test.ts -t 'unknown name answers at once'` -> rc 1
- [ ] [c] [build] control: an open cached run is asked again until it is finished `bun test ./tests/cli/ci-wait-name.test.ts -t 'open run re-asked until finished'` -> rc 0
- [ ] [c] [build] planted: planted negative: parent keeps an open run stale and never re-asks it `sh scripts/plant-parent.sh src/ci-cache.ts CI_CACHE_MODULE -- bun test ./tests/cli/ci-wait-name.test.ts -t 'open run re-asked until finished'` -> rc 1
NO-CLAIM: Name matching change alone; it changes no polling cadence and publishes nothing.
MISSING-PROVENANCE: original fragment /Users/josh/Developer/clutterfreespaces.ios/var/agent-tmp/crimson-orch.11844/plans/conveyor-ciwait.md:4 is absent; this block is recovered from native tracker bead ompkit-lvx48z.71 (description, acceptance criteria, labels, priority, timestamps) and owner repository evidence where present; the original plan review/verdict is not claimed, and unrecovered OUTPUT/INPUT/ORACLE/TARGET are not invented. Private source/review recovery requested from author CrimsonHorizon on Board #284338.
```

```text
### envplantform1 — Witness check accepts an env prefix on plant-parent boxes
type: task
priority: 1
labels: mission:conveyor, plan:conveyor-envplant, project:omp-kit-companion
depends-on: (none)
existing: (new)
discovered-from: chief assignment 2026-12-23
WHAT: (a) The witness check accepts an optional env prefix: env plus following VAR=value words in front of the plant-parent call counts as the witness invocation, and the plain call without env keeps working.
(b) A genuinely empty plant, with no command after the separator, stays refused in both the plain and the env form; both full forms are recognised and both empty forms are not.
paths: src/verify.ts tests/cli/env-plant-form.test.ts changelog.d/envplantform1.md
plant-parent: src/verify.ts VERIFY_MODULE [a]
WHY: The witness branch took the leading env word for the executable, missed a plant-parent box carrying env up front, and judged the box at the direct parent instead of the pinned parent.
ACCEPTANCE:
- [ ] [a] [build] control: plain and env forms both count as the witness call `bun test ./tests/cli/env-plant-form.test.ts -t 'plain and env forms recognised'` -> rc 0
- [ ] [a] [build] planted: planted negative: parent missing the env skip loses the witness `sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- bun test ./tests/cli/env-plant-form.test.ts -t 'plain and env forms recognised'` -> rc 1
- [ ] [b] [build] control: empty plant refused in both forms with env full recognised `bun test ./tests/cli/env-plant-form.test.ts -t 'empty refused and env full recognised'` -> rc 0
- [ ] [b] [build] planted: planted negative: parent missing the env skip loses the env full call `sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- bun test ./tests/cli/env-plant-form.test.ts -t 'empty refused and env full recognised'` -> rc 1
NO-CLAIM: Witness recognition change alone; it changes no replay policy and publishes nothing.
MISSING-PROVENANCE: original fragment /Users/josh/Developer/clutterfreespaces.ios/var/agent-tmp/crimson-orch.11844/plans/conveyor-envplant.md:4 is absent; this block is recovered from native tracker bead ompkit-lvx48z.72 (description, acceptance criteria, labels, priority, timestamps) and owner repository evidence where present; the original plan review/verdict is not claimed, and unrecovered OUTPUT/INPUT/ORACLE/TARGET are not invented. Private source/review recovery requested from author CrimsonHorizon on Board #284338.
```

```text
### planstations1-public-gate — Admit reviewed first-history/no-CI plans without fabricating ledger
type: task   priority: 2
labels: plan:conveyor, mission:conveyor, conveyor, how-we-work, PLANSTATIONS1, no-CI
depends-on: plan-registry
existing: ompkit-lvx48z.73 (amend)
discovered-from: ompkit-aimy2j
OUTPUT: planning-stations-first-history-no-ci
ORACLE: oracle/planning-stations.test.ts
WHAT: (a) Repair src/planning-stations.ts in omp-kit-companion (repo C) so checkPlanningStations/planning conversion admits a reviewed plan with a complete Station pre-mortem and no-CI route under J-2026-12-13-20 on first history when no terminal conveyor ledger exists (sampled_attempts=0, observed_close_rate=null), without inventing ledger history/rates or using an apply shortcut/bootstrap. Preserve PLAN_STATION_LEDGER_UNREADABLE for an unreadable result directory, PLAN_STATION_LEDGER_EMPTY for genuinely absent or unproven evidence outside that reviewed no-CI admission (with report status NOT_MEASURED while unmeasured/unknown), all known required-station and material-failure controls, the existing unreviewed-draft early return, and the no-CI scope. Readable zero terminal history must report UNKNOWN/null (sampled_attempts=0, observed_close_rate=null), not a measured close rate or delivery credit, and must be distinguished from an unreadable ledger (PLAN_STATION_LEDGER_UNREADABLE); preserve exact no-CI authority J-2026-12-13-20. Admission must come from the trusted actual caller/repo route (J-2026-12-13-20), never a plan-text literal or caller-supplied reviewed=true; a genuine registered/readable zero-terminal-history source is distinct from an arbitrary empty/nonexistent result directory, unreadable/malformed ledger, or unknown/unreadable metadata; same reviewed text against an unregistered empty directory, unreadable/malformed ledger, or known material/required-station failure with zero terminal successes retains original refusal; no separate theory/runtime home or guessed rates. Each acceptance box binds one distinct named native test case (no duplicate identical command repeated across boxes; native once-run producer, no synthetic evidence). Observed failure: HWW plan 26490ed1/skills 2ae01639 native dry-run exit1, items1, created0, sole FAIL PLAN_STATION_LEDGER_EMPTY at /Users/josh/.claude/var/pipeline; closed feature ompkit-aimy2j; draft-only repair ompkit-31lxl7; immutable successor v6 preserves the failure and no code admission is claimed here.
plant-parent: src/planning-stations.ts checkPlanningStations [a]
WHY: Current src/planning-stations.ts:129-148 returns early only for an unreviewed draft without a station section; a reviewed first-history plan with no terminal conveyor attempts and no-CI route reaches PLAN_STATION_LEDGER_EMPTY and cannot admit a normal converter item even though no pipeline ledger exists to sample. A public gate repair belongs to its actual source repo/plan, not a fabricated private ledger.
ACCEPTANCE:
- [ ] [a] [build] planted: Planted negative: trusted actual caller/repo first-history/no-CI plan with complete Station pre-mortem is admitted with sampled_attempts 0 and observed_close_rate null reported as UNKNOWN/null (not a measured rate or delivery credit) without writing a ledger `bun test ./tests/cli/planning-stations.test.ts -t "PLANSTATIONS1 trusted first-history no-CI admission"` -> rc 0
- [ ] [a] [build] control: same reviewed text against unregistered empty dir/unknown metadata yields EMPTY/NOT_MEASURED and unreadable/malformed ledger yields PLAN_STATION_LEDGER_UNREADABLE; arbitrary caller reviewed=true cannot bypass trusted route `bun test ./tests/cli/planning-stations.test.ts -t "PLANSTATIONS1 unregistered empty and unreadable ledger refusal"` -> rc 0
- [ ] [a] [build] control: known material/required-station failure with zero terminal successes still refuses missing proof and unreviewed-draft early return remains intact `bun test ./tests/cli/planning-stations.test.ts -t "PLANSTATIONS1 required station material failure controls"` -> rc 0
NO-CLAIM: plan-only item; no source write, installation, build, run, converter apply, land, ledger fabrication, inferred history/rate, apply shortcut, unsupported bootstrap, hand-created build bead, HOME edit, goal change, or native claim is made here; no public gate qualified yet. Normal reviewed converter ownership/claim must be recorded separately after independent non-author review; RusticPine holds no additional claim (5/5 cap). Expected close rate baseline 14.00% is source-derived from 100 terminal attempts in the companion var/pipeline ledger observed during the owned dry-run; 100.00% is the local-route plan target only. No history or rate is fabricated.
```

```text
### next-completeness — Incomplete or truncated next producer reads stop with UNKNOWN exit 3 and named source
type: task
priority: 0
labels: mission:conveyor, conveyor
depends-on: (none)
existing: (new)
relates: ompkit-3s9r4
discovered-from: Board #284581/#284662/#284588/#284789
WHAT: (a) Repair the next producer-completeness wire contract in the companion so incomplete or truncated reads stop with explicit UNKNOWN instead of an empty action list, while keeping the complete-empty outcome unchanged.
TARGET: In src/next.ts treat total_truncated subprocess output and malformed or partial list envelopes (has_more must be boolean and false) as UNKNOWN; on an incomplete or truncated decision producer read (tracker, ready, git, triage, Board settlement) return exit 3 with overall UNKNOWN, stage UNKNOWN, named stage_fact, next_action null, no actions key, empty commands, and errors[0].code UNKNOWN naming source and reason; keep complete-empty exit 0 with actions [].
TARGET: Export NEXT_UNAVAILABLE_DATA_SCHEMA and NEXT_RESULT_DATA_SCHEMA (oneOf NEXT_DATA_SCHEMA and NEXT_UNAVAILABLE_DATA_SCHEMA), wire NEXT_RESULT_DATA_SCHEMA through the next command dataSchema in src/commands.ts, document exit 3 and both data shapes in docs/next.md, and in src/selfdrive.ts preserve the named producer fact, source, reason, stage and facts digest in the SELFDRIVE_INPUT_EXPIRED refusal and ledger. Add the changelog.d fragment under the resolved bead id when the new bead is created.
TARGET: Board #284789 source-only rework is included in rework patch 8d1837f42053059f78987895a22250cbd0221b970b970e399e697a903376f638 (base a858e8ed; supersedes 148a6763; reverse check passes in the candidate checkout): NEXT_UNAVAILABLE_DATA_SCHEMA sets actions:false and NEXT_DATA_SCHEMA sets overall:false; validateJsonSchema tests reject actions [] on UNKNOWN in both schemas and accept unchanged UNKNOWN refusal and rc0 actions [] controls; runtime next-completeness tests also validate UNKNOWN data and reject runtime UNKNOWN data with actions []. Route non-author review, then replay/PR/land; no live apply or credit.
paths: src/next.ts src/commands.ts src/selfdrive.ts src/next-action-settlement.ts docs/next.md tests/cli/next-action-settlement.test.ts tests/cli/next-completeness.test.ts tests/cli/next-scoped-live.test.ts tests/cli/next-scoped.test.ts tests/cli/next.test.ts tests/cli/selfdrive-dispatch.test.ts changelog.d/next-completeness.md
plant-parent: src/next.ts command [a]
OUTPUT: next-completeness-wire-contract
INPUT: reason-registry/next-action-authority, plan-registry/per-mission-reviewed-slice
ORACLE: ORACLES_CONVEYOR_v6.md
WHY: Oracle ORACLES_CONVEYOR_v6.md; TARGET: section reason-registry — P-NEXT-COMPLETENESS.
TARGET: Use the named casebook section. One selected parent branch, plus every independent minimal named mutant and neighboring control on the real candidate. The rework patch sha256 8d1837f42053059f78987895a22250cbd0221b970b970e399e697a903376f638 (10 files against base a858e8ed709ec66e90272f4850b88cec8960d464; supersedes 148a6763) must be replayed onto current origin/main after canonical/prepush ordering and receive a changelog.d fragment under the resolved bead id before PR/land. TealPuma decision: fold total_truncated into this reviewed broader NextCompletenessFixLane migration; do not land narrow dd1fa7cf/bbcae846 separately and create no duplicate bead, credit or service.
TARGET: SG #284746 live evidence: unpatched bfe4301d next returns ok:true stage UNKNOWN actions 0 rc 0 with unknown_obs kickoff; the 148a6763 candidate returns ok:false UNKNOWN kickoff missing actions 0 rc 3; SG has no KICKOFF/NEXT-PLAN, installed 0.239 is old, and the SG owner must resolve kickoff and Board settlement before A→B credit; 7 tests 82/0/838. No credit.
TARGET: CFS #284835 blocker: current main bfe4301d next returns ok:true UNKNOWN actions 0 rc 0 with ready UNKNOWN 50-row partial, blocking CFS 50-row guard and Board settlement plus SG kickoff; this rework's UNKNOWN/partial/50-row contract must stop it with exit 3 UNKNOWN and no actions, and no credit is claimed until independently verified.
TARGET: Board #284950 adapter page-end contract: live Board GET /tasks?limit=100&for=<actor> returns tasks and cursor only with no has_more (FoggyValley43/OrangeRiver23), while src/next-action-settlement.ts:230 requires typeof has_more === 'boolean' and turns a complete page into incomplete-read blocking CFS/SG settlement. Treat absent has_more as no more (or align the Board /tasks endpoint to emit it) while a present non-boolean has_more stays UNKNOWN complete=false, and add a positive test against the live Board tasks+cursor-without-has_more shape; include in route/PR replay.
ACCEPTANCE:
- [ ] [a] [build] control: next stops with exit 3, overall and stage UNKNOWN, named stage_fact, next_action null, no actions key, empty commands, UNKNOWN error code, and valid exported schema for total_truncated output, installed .239 tracker truncation, and no-plan 50-row ready fallback including CFS #284835 ready UNKNOWN 50-row partial: `bun test tests/cli/next-completeness.test.ts -t '^(command treats total_truncated output as UNKNOWN|next stops with explicit UNKNOWN reason)'` -> 3 pass
- [ ] [a] [build] control: complete empty producer keeps exit 0 with actions [] and validates against the exported result schema: `bun test tests/cli/next-completeness.test.ts -t '^complete empty producer keeps established exit 0'` -> 1 pass
- [ ] [a] [build] control: exported NEXT_RESULT_DATA_SCHEMA and NEXT_UNAVAILABLE_DATA_SCHEMA reject actions [] on UNKNOWN via validateJsonSchema and accept unchanged refusal and rc0 actions [] controls: `bun test tests/cli/next.test.ts -t '^exported schema rejects actions on UNKNOWN'` -> 1 pass
- [ ] [a] [build] control: updated settlement, scoped, next and selfdrive caller controls keep no-action refusals and established warnings, and selfdrive preserves the named producer refusal and ledger: `bun test tests/cli/next-action-settlement.test.ts tests/cli/next-scoped.test.ts tests/cli/next.test.ts tests/cli/selfdrive-dispatch.test.ts -t '^(H03 partial scan and duplicate claim|next: failed or partial ready source|missing git baseline leaves skill applicability UNKNOWN|stopped next UNKNOWN keeps its named producer)'` -> 4 pass
- [ ] [a] [build] control: Board /tasks positive live shape with tasks and cursor but no has_more completes the page instead of incomplete-read, present non-boolean has_more remains UNKNOWN, and CFS 50-row guard plus SG kickoff/Board settlement are no longer blocked: `bun test tests/cli/next-action-settlement.test.ts -t '^H03 Board adapter pagination'` -> 1 pass
- [ ] [a] [build] control: live native no-plan 50-row fallback refuses with exit 3 and named UNKNOWN reason: `bun test tests/cli/next-scoped-live.test.ts -t '^live native fixture: nonempty scope ready adapter'` -> 1 pass
- [ ] [a] [build] planted: Planted negative: P_NEXT_COMPLETENESS named behavioral assertion at parent before the change: `sh scripts/plant-parent.sh src/next.ts NEXT_COMPLETENESS_MODULE -- bun test tests/cli/next-completeness.test.ts -t 'command treats total_truncated output as UNKNOWN'` -> rc 1 and prints not ok
NO-CLAIM: Not live enrollment, product shipping, a role approval or authority to mutate external state. Only the named control and mutation result at this seam; does not claim installed 0.2.239 upgrade, bead creation, PR, land, or any ledger rewrite.
```

## Carry-over and disposition of all 281 beads

**E4** = `var/agent-tmp/conveyor-plan/open-conveyor-beads-20261220.json`, SHA-256 `5c4656e8fa8086f27f0ea2addbdf0b088bd9d6cbfa5a73b2d497824e8e8b3113`, ~06:12Z. Frozen producer (2026-12-20), rc 0, argv: `br list --status open --json --no-auto-import --limit 2000` in companion, keep lowercased `title` plus `labels` containing `conveyor` or `pipeline`. This is the selected shared kit queue. CFS's sales pipeline metadata and a cross-tracker description scan are different universes, not eligible replacements. This appendix assigns exactly one primary owner to each frozen ID. C-prefix means reconcile/retain under that row and consume only the narrow fix acceptance it actually owns; X-prefix means not part of this cut, leave with owner. One mapped cluster is not one executable bead and mapping does not close anything. TARGET: Recheck live `br show --json`, existing dependency/custody and artifacts before selecting from this snapshot. Check every active status for duplicates before filing an actually missing unit. No invented alias or re-opening of an already closed bead is authorized.

**High-leverage anchor reconciliation (read-only `br show` of these IDs):** PIPECHECK1 `ompkit-dv2n6` is C01 intake, not a metric; FLOORMETRICS1 `ompkit-pb8jl` is the existing event-time owner, not a reason for a second collector; CONVEYID1 `ompkit-n40nm` owns trace joins; PASSBAR1 `ompkit-02eio`'s 20/50/100 streak remains a different diagnostic from the 28/35 promotion proof; `ompkit-at0oz` specifically names illegal `rework → in_review`, with `ompkit-zzj4p` legal next-verb contract under C15; `ompkit-avqyq` is publication acknowledgement and `ompkit-dnyuw` high-risk second review, grouped under C09/C09a. C17 reuses `ompkit-h8m9y` and `ompkit-0ckbe.26` for actual CLI/CI coverage, while unrelated CHECKWIRE1 (`ompkit-uzgz6`) remains X4. Reuse or narrow `ompkit-ovmkn` based on installed fallback proof; do not claim the historical symptom still occurs in all source cases. SERVEON1 `ompkit-fzkta` and NEXTACTION1 `ompkit-b03it` supply install and handoff; `ompkit-6auza` externally landed work enters observe/verify, not a second publish or conveyor close credit. AGENTSSTAMP1 `ompkit-zeo0j` is installed-check wiring/docs subordinate to policy; cannot stamp a false route as green. Existing global plans PLANLINK1, PLANFRONTIER1, RIPTICK1 and two-host REPROXM1 are external dependencies, not forced into E4.

**E2 duties stay separate by purpose:** P1 FEED → native selection; P2 RESTART and P4 RESET → intent/fenced recovery and poison deferrals; P3 STOP of doomed active work → role disposition separate from P7 ANDON at writer; P5 RE-SPEC → preview/plan binding; P6 RELEASE → authorized holder-only custody; P8 HAND-LAND → authorized manual route, never conveyor credit; P9 INFRA → installed entrypoint/config drift before dequeue. The original C codes below index work packages across converter slugs, not tickets or closing scope. No file superseded by this scratch plan.

| Code | Count | Disposition and reason |
|---|---:|---|
| C00 | 7 | Retain: run instrumentation/raw terminal and trusted phase counters. |
| C01 | 32 | Retain: packet/box/parent proof and author preview; C01b covers creator parity. |
| C02 | 3 | Retain: installed plan proof and current approved bead binding. |
| C03 | 29 | Retain: exact mount, enclosure, reservation and claim; C03a handles volume oracle. |
| C04 | 14 | Retain: role supervision/operational fallback and phasic results. |
| C05 | 4 | Retain: spend admission and eligible usage-aware routing. |
| C06 | 8 | Retain: seal/replay/independent review and plants. |
| C07 | 10 | Retain: exact PR/open/CI and classified transport continuation. |
| C08 | 22 | Retain: configured land route, qualified parent, current lease and guard cut. |
| C09 | 5 | Retain: publication readback, pre-act high-risk binding, reconciled reparent. |
| C10 | 7 | Retain: verify at the actual exact accepted SHA, evidence and native close. |
| C11 | 22 | Retain: durable attempt/owned reserve/PR/land/close and stops; split effect transitions. |
| C12 | 18 | Retain: exclusive service, ready selector and authorized successor. |
| C13 | 8 | Retain: batch/countermetric joins and causal qualification; no substitution of legacy streak. |
| C14 | 14 | Retain: signed release train, install readback, repeatability and rollback. |
| C15 | 2 | Retain: native tracker workflow and lawful terminal/review transition. |
| C17 | 2 | Retain: CI consumer of tested conveyor oracle; C16a/b are the mandated Lean gap, not assumed in cohort. |
| X1 | 6 | Park from this plan: competing runtime/stage-parity/shared-checkout paths. Restore to scope only after a measured irreducible native limitation or separately authorized compatible seam. |
| X2 | 32 | Park from this plan: unrelated general security/approval platform including passkeys. Preserve existing authenticated role restrictions and leave other security enhancements with their owner. |
| X3 | 3 | Absorb only unique hazards under C12; parallel legacy writer itself is retired only after installed parity and approved stopped runtime. |
| X4 | 32 | Out of this cut: preserve existing owner roadmap, broader reliability and unrelated product scopes (including keyword false friends). Not promotion prerequisites. |
| X5 | 1 | Reject simultaneous speculative builders in this cut; require separated evidence before adding contention and second cost; a single live builder with bounded restart is the design. |

### Appendix A — exact bead IDs by primary disposition

**C00 (7)**

- `ompkit-0b31n`, `ompkit-5kb5r`, `ompkit-7kmy5`, `ompkit-arnte`, `ompkit-pb8jl`, `ompkit-pwhfr`, `ompkit-tt9m9`

**C01 (32)**

- `ompkit-0zuq4`, `ompkit-1grsa`, `ompkit-2cymr`, `ompkit-2httr`, `ompkit-490au`, `ompkit-4cuc0`, `ompkit-6qshn`
- `ompkit-97qgi`, `ompkit-bcco8`, `ompkit-builder-skill-hint-fd6uj`, `ompkit-dv2n6`, `ompkit-elhyx`, `ompkit-f2jxi`, `ompkit-f9fbh`
- `ompkit-haflw`, `ompkit-htc7r`, `ompkit-inm5q`, `ompkit-lpy38`, `ompkit-n49ug`, `ompkit-o1ods`, `ompkit-o7z54`
- `ompkit-parentexec1-1eb7v`, `ompkit-pi3nm`, `ompkit-rhgy5`, `ompkit-sf1o0`, `ompkit-t6an4`, `ompkit-tb3scr`, `ompkit-ubnwd`
- `ompkit-unkez`, `ompkit-vt4om`, `ompkit-w7xn6`, `ompkit-zeo0j`

**C02 (3)**

- `ompkit-2blle`, `ompkit-3s9r4`, `ompkit-v663b`

**C03 (29)**

- `ompkit-0ckj9`, `ompkit-0fsvh`, `ompkit-0muyj`, `ompkit-1ra0d.62`, `ompkit-4eeko`, `ompkit-5pzta`, `ompkit-6dwbp`
- `ompkit-6e4cv`, `ompkit-774u.80`, `ompkit-7jp4f`, `ompkit-bkyu2`, `ompkit-cs3pm`, `ompkit-dxxz21`, `ompkit-dzlys`
- `ompkit-fvwfl.2`, `ompkit-gs9id`, `ompkit-j1mql`, `ompkit-jagsg`, `ompkit-kw9py.1`, `ompkit-n8kl7`, `ompkit-r0m7x`
- `ompkit-ryzi3`, `ompkit-s37qn`, `ompkit-u92eb`, `ompkit-ukcv4`, `ompkit-vt6oa`, `ompkit-vtzcm.4`, `ompkit-z574r`
- `ompkit-zdibp`

**C04 (14)**

- `ompkit-2dqpi`, `ompkit-5m3dp2`, `ompkit-6sypf`, `ompkit-d3yv1`, `ompkit-lfojw`, `ompkit-ovmkn`, `ompkit-pz5lt`
- `ompkit-qbpbh`, `ompkit-rdpr6o`, `ompkit-unkyg`, `ompkit-x0tjq`, `ompkit-xs07j`, `ompkit-y184f`, `ompkit-zum7i.347.2`

**C05 (4)**

- `ompkit-29hot`, `ompkit-aw0fh`, `ompkit-f5c6j`, `ompkit-htv6k`

**C06 (8)**

- `ompkit-5f96v`, `ompkit-fpj82`, `ompkit-h5j21`, `ompkit-kvbdb`, `ompkit-ml8nq`, `ompkit-qg50n`, `ompkit-vae40e`
- `ompkit-z9m6d`

**C07 (10)**

- `ompkit-5esaw`, `ompkit-6xeham`, `ompkit-8zhg7`, `ompkit-cqpa6`, `ompkit-h5iyo`, `ompkit-qdgwz`, `ompkit-utyr4`
- `ompkit-ywscye`, `ompkit-zo4czi`, `ompkit-zva09`

**C08 (22)**

- `ompkit-301x4`, `ompkit-4iduw`, `ompkit-4rsrc`, `ompkit-4z642`, `ompkit-akog1`, `ompkit-bmk99`, `ompkit-cpo5k`
- `ompkit-dnwu7`, `ompkit-fvtku`, `ompkit-j7uuv`, `ompkit-land-lead-time-qgi3e`, `ompkit-land-partial-scope-6cej5`, `ompkit-ptx2fz`, `ompkit-t7y0r`
- `ompkit-t859v.5`, `ompkit-th9gj`, `ompkit-uujst`, `ompkit-vmnrq`, `ompkit-wbse4`, `ompkit-we1gz`, `ompkit-yog09`
- `ompkit-z1if1`

**C09 (5)**

- `ompkit-0i56g`, `ompkit-avqyq`, `ompkit-claim-import-vzhq7`, `ompkit-dnyuw`, `ompkit-nmh86`

**C10 (7)**

- `ompkit-1he6m`, `ompkit-21bed`, `ompkit-bn21u`, `ompkit-erwmm`, `ompkit-hqn0r`, `ompkit-hqn0r.1`, `ompkit-os297j`

**C11 (22)**

- `ompkit-2qb1m`, `ompkit-6riy6`, `ompkit-895ey`, `ompkit-ai9gw`, `ompkit-d7a5v`, `ompkit-efnao`, `ompkit-ffm4s`
- `ompkit-fp72.135.3.88`, `ompkit-gpmee`, `ompkit-houtz`, `ompkit-izc9m`, `ompkit-jlog8`, `ompkit-muicf`, `ompkit-ph38l`
- `ompkit-px3z5`, `ompkit-q99zz`, `ompkit-xe0m7`, `ompkit-z0cux`, `ompkit-z33ty`, `ompkit-zum7i.259.1`, `ompkit-zum7i.259.2`
- `ompkit-zum7i.259.3`

**C12 (18)**

- `ompkit-2kw1i`, `ompkit-5197gm.70`, `ompkit-5ff7m`, `ompkit-6auza`, `ompkit-b03it`, `ompkit-daily-pool-1gbmo`, `ompkit-day-route-a5obv`
- `ompkit-fzkta`, `ompkit-fzkta.1`, `ompkit-kgpsq`, `ompkit-rrxut`, `ompkit-syuv3`, `ompkit-t2x34`, `ompkit-w6ndo`
- `ompkit-wgmq1b.3`, `ompkit-xh1js`, `ompkit-y4dxz`, `ompkit-y4uzq`

**C13 (8)**

- `ompkit-02eio`, `ompkit-4umtj`, `ompkit-774u.63`, `ompkit-hostfixture1-c0e57`, `ompkit-kt0vu`, `ompkit-n40nm`, `ompkit-n8l2t`
- `ompkit-vmlc0`

**C14 (14)**

- `ompkit-7frxo`, `ompkit-8kwbp`, `ompkit-meovd`, `ompkit-rrlj1`, `ompkit-syku8`, `ompkit-zum7i.275.1`, `ompkit-zum7i.275.2`
- `ompkit-zum7i.275.3`, `ompkit-zum7i.276.1`, `ompkit-zum7i.276.2`, `ompkit-zum7i.276.3`, `ompkit-zum7i.280.1`, `ompkit-zum7i.280.2`, `ompkit-zum7i.280.3`

**C15 (2)**

- `ompkit-at0oz`, `ompkit-zzj4p`

**C17 (2)**

- `ompkit-0ckbe.26`, `ompkit-h8m9y`

**X1 (6)**

- `ompkit-0ckbe`, `ompkit-0ckbe.8`, `ompkit-43l8p`, `ompkit-f0hmz`, `ompkit-la38a`, `ompkit-qs8hr`

**X2 (32)**

- `ompkit-1ra0d.27.1`, `ompkit-1ra0d.27.2`, `ompkit-1ra0d.27.3`, `ompkit-wbeoi.1`, `ompkit-wbeoi.10`, `ompkit-wbeoi.11`, `ompkit-wbeoi.12`
- `ompkit-wbeoi.13`, `ompkit-wbeoi.14`, `ompkit-wbeoi.15`, `ompkit-wbeoi.16`, `ompkit-wbeoi.17`, `ompkit-wbeoi.18`, `ompkit-wbeoi.19`
- `ompkit-wbeoi.2`, `ompkit-wbeoi.20`, `ompkit-wbeoi.21`, `ompkit-wbeoi.22`, `ompkit-wbeoi.23`, `ompkit-wbeoi.24`, `ompkit-wbeoi.25`
- `ompkit-wbeoi.26`, `ompkit-wbeoi.27`, `ompkit-wbeoi.28`, `ompkit-wbeoi.29`, `ompkit-wbeoi.3`, `ompkit-wbeoi.4`, `ompkit-wbeoi.5`
- `ompkit-wbeoi.6`, `ompkit-wbeoi.7`, `ompkit-wbeoi.8`, `ompkit-wbeoi.9`

**X3 (3)**

- `ompkit-0ckbe.24`, `ompkit-by7jp`, `ompkit-gewk0`

**X4 (32)**

- `ompkit-au2e6.2.1`, `ompkit-au2e6.2.3`, `ompkit-fp72.19.1.9.3`, `ompkit-fp72.23`, `ompkit-gfdao`, `ompkit-imbvy`, `ompkit-ipctz.1`
- `ompkit-ipctz.2`, `ompkit-nr4sz`, `ompkit-p153u.1`, `ompkit-p153u.2`, `ompkit-p153u.3`, `ompkit-p153u.4`, `ompkit-regex-load-km63m`
- `ompkit-uzgz6`, `ompkit-ve3xs`, `ompkit-xe0m7.2`, `ompkit-xe0m7.3`, `ompkit-z26gg`, `ompkit-zum7i.266.2`, `ompkit-zum7i.266.3`
- `ompkit-zum7i.268.1`, `ompkit-zum7i.268.2`, `ompkit-zum7i.293.1`, `ompkit-zum7i.293.2`, `ompkit-zum7i.293.3`, `ompkit-zum7i.345.1`, `ompkit-zum7i.345.2`
- `ompkit-zum7i.346.1`, `ompkit-zum7i.346.2`, `ompkit-zum7i.348.1`, `ompkit-zum7i.348.2`

**X5 (1)**

- `ompkit-d5e88`

Appendix check: extract backtick-delimited IDs only under Appendix A; the count and distinct count are both 281, and set equality with E4 is exact (no missing IDs, no additions). Inline anchors above deliberately reference the same IDs but are not second dispositions.


## Round-one review decisions

Applied means the underlying revision was adopted as specified or with the named evidence-based adjustment; rejected means the proposed act is not carried out. Never counts as implementation, shipping or independent approval.

| Reviewer | Revision | Decision | Reason (reopened evidence) | Plan section |
|---|---|---|---|---|
| Fable | R1 | Applied | P:60–65 has open semantic reasons and P:5157 close is imperative; Appendix B guard adopted, stronger claims separately targeted and compiled by future gate. | Formal invariants; C10x/C16 |
| Fable | R2 | Applied | First-attempt census 4/107 and historical 52-tag movement require pinned invocation/kit, independent supply and early shadow; 35 is not claimed available. | Qualification |
| Fable | R3 | Applied | Installed parser and native dry-run syntax opened; fenced scope, owned paths, paired commands and independent oracle for every slice; no staged sidecar outside assignment. | Conversion |
| Fable | R4 | Applied | Recomputed exact last-cap ledger cutoff; all 37 old-default; observed land client in only 47, so remaining split explicitly a timing proxy. | E5/failure table |
| Fable | R5 | Applied | Source at P matched all 33 named codes; added five further exact branch literals and actual month-one plants rather than catch-all. | Failure table U/D |
| Fable | R6 | Applied | Read all 17 reported SHAs against pinned local origin, the 8 landed markers and stranded tracker; qualify 25 as historical candidates, not 25 currently open or causal effects. | Published-unclosed stock |
| Fable | R7 | Applied | CI pin search verifies no pipeline oracle lane; ORACLELANE1 and PLANADOPT1 confirmed; release reproduction versus formal release-admission edges separate. | Conversion/rollout |
| Fable | R8 | Applied | Missing row-level plants confirmed in original T01–T17; unique plants, named role, executable paired boxes, native fuzz/routing parity. | Failure table; Tests |
| Fable | R9 | Applied | P: size 7,879, module gate 800 lines, same-file claims collide. New slices and shrinking integration enforce scope. Reject an arbitrary <6,000 requirement until debt measured and blocks independently sized. | Conversion |
| Fable | R10 | Applied | A new refusal name alone cannot fix 11 candidate fresh-gate red and 8 non-ancestor cases; split pre-review exact replay + native reparent and creation lint. | F01/F04; C01/C07 |
| Fable | R11 | Applied | Read gating call sites and all refusal split; native final safety kept; merge only under same-oracle shadow. | Gate inventory |
| Fable | R12 | Applied | Read actual timings and token sums; distinguish quantile choice, sample survival and station vs hosted intervals rather than a universal floor. | E5; Gate inventory |
| Fable | m1 | Applied | Observed installed --source cass/mail/git/owner only; no fabricated Board/rework CLI. | Gate inventory |
| Fable | m2 | Rejected | Installed planning skills writes a sibling skills.json; assignment allows only this plan, dry-run cleanliness does not require that sidecar. Use native command on exact durable revision before admission. | Conversion |
| Fable | m3 | Applied | Checker expects four headings; in same plan, no separate artifact. Native status word is PASS, not CLEAN. | Kickoff |
| Fable | m4 | Applied | Durable target plan path and exact commit binding named; draft remains at requested location. | Constraints |
| Fable | m5 | Applied | git show reports 2026-12-17 23:53:09 -0700; normalize to 12-18 06:53:09Z. | E5 |
| Fable | m6 | Applied | br search exact candidate titles absent in companion/private. Record gap/owner, explicit in-plan slices, no invented external bead. | Conversion |
| Fable | m7 | Applied | Checked native citation rules; pin E0/E1 artifact evidence and avoid relying on unresolved draft path guesses. | Evidence; conversion receipt |
| Fable | m8 | Applied | Binomial exact tail confirmed at .70/.75; range caveat and observed first-attempt baseline retained. | Qualification |
| Fable | m9 | Applied | Compiled plan graph width distinct from same-path serialization and cap-one route. | Conversion |
| Astra | 1 | Applied | Source shows mutation before pending reservation at P:1693–1720; stable intent/fence precedes claims, regulated writer and service; graph one product seam per slice. | Writer contract; Conversion |
| Astra | 2 | Applied | Native planning parser and current plan-gate lack exact plan verdict on companion; versioned link gates building, not filing a task, explicit native CLI gap. | Constraints; Conversion |
| Astra | 3 | Applied | P:7856 release pending; service's record write isn't at-act enforcement; direct run/resume, targeted ALL, shared driver, malformed cancel and drain cases. | Writer contract; D/H |
| Astra | 4 | Applied | P:4815–4889/4966 adapter can't settle dead caller; delayed old native event plant pairs writer comparison and immutable origin. | Writer contract; T09/T11 |
| Astra | 5 | Applied | P:5313–5356/6557–6575/7533 and native verify child conversion checked; preserve original obligations and same-attempt installed wake, native tracker key incl. cleanup. | Close and live contracts |
| Astra | 6 | Applied | 352 physical/351 root keys/350 code keys checked at native source; frozen prebooked slots, failed launch, censoring and immutable rescues independently assessed. | Qualification |
| Astra | 7 | Applied | Opened historical factory-floor-map §4 and duties P1–P9. Unique old outcomes get A and U rows, counts separate, manual P8 never conveyor credit. | Failure table; Appendix A |
| Astra | 8 | Applied | P:1356/2178/5517 plus raw ledger counts 55 no Board, 27 claim release, 22 missing role-origin verb events; D01–D12 have distinct plants/next actions. | Failure table D |
| Astra | 9 | Applied | T04/T15 sampled original unchecked shapes; every row has exact fixture/filter, paired control and production kill, bounded seed inputs. | Tests; Conversion |
| Astra | 10 | Applied | P:989 and 7533 disprove universal terminal wait; bound trace to native seam, causal events and typed assumptions instead of free Boolean approvals. | Formal invariants |
| Astra | 11 | Applied | 78 timed land marks and 11 post-review-to-hosted marks are limits not CI latency; hold safety guard until alternate witness and measured real use. | Gate inventory |
| Astra | 12 | Applied | Checked date boundary, 4,305/4,887 sizes, packet classifier and stranded case; no extrapolation from local launchd or unobserved source. | Evidence; F23/F32/S00 |
| Muse | R1 | Applied | Original T00–T17 lacks seeded fuzz; eight actual input groups and plan-link input, exact oracle/build commands, seeded failures mandatory. | Tests T18 |
| Muse | R2 | Applied | Immutable freeze avoids sealer choosing success even with H22; designated non-author RoseSquirrel and sealed candidate rules. | Qualification |
| Muse | R3 | Applied | J-2026-12-14-13 expires after 12-31 and provider/capability can disappear independently; branch each and show immutable failed vs unqualified window. | D11/D16; Qualification |
| Muse | R4 | Rejected | At P the renderer is disabled/pending; an unsanctioned source-built service canary is unnecessary. Build signed train first without enabling; exact installed and externally authorized cap-one rehearsal follows. Dev fixture stays diagnostic only. | Conversion rollout |
| Muse | R5 | Applied | Warning-only Lean default insufficient (Appendix B proof rc and lake help); enforce transitive audit and real reason witness parity instead of fake existence theorem or grep-only check. | Formal invariants |
| Muse | R6 | Applied | P old T11 didn't inject skew, P:2321 fast/late deadline conflated; make T11 clock mutation and G3 watchdog-host suspend distinct. | H12/D15; Tests |
| Muse | R7 | Applied | Existing resume branch near P:7533 owns writes; state explanation included in digest, no reconcile mutate flag or second mutator. | Writer contract; Conversion |
| Muse | R8 | Applied | Installed planning score consumes registered repo plan, not arbitrary scratch file; independent grade on exact durable binding is mandatory before actual apply/admit, not format-only dry run. | Conversion |
| Muse | R9 | Applied | Re-ran read-only recursive Python procedure with 547 paths visited, zero selected OS/parse errors, and source-gate commit UTC. | Evidence E1/E5 |
| Muse | R10 | Applied | Pinned land writer/driver approval carry points require separately planted wrong CI SHA and stale approval, no ref change before requalifying. | H14; Publish writer |

## Round-two review dispositions

| Reviewer | Revision | Disposition | Re-checked evidence and decision |
|---|---|---|---|
| Fable | R1 | Applied | Converter treats non-(new) as native ids; native box grammar and producer/output keys used throughout; separate original casebook named. |
| Fable | R2 | Applied | verify.ts parentShowsTestFailure recognizes TAP; bound parent helper plus unique marker and exact selected candidate case; at most four plants each. |
| Fable | R3 | Applied | Q .omp registration has zero ROADMAP slices and evaluatePlanGate requires scope; 0/81 configured passes, split registry from enforcing caller. |
| Fable | R4 | Applied | Origin/main pin, 53 commits; shipped REPROXM1 and ROUNDCAP1 reused; U39 and ADMITPLANT1 explicit. |
| Fable | R5 | Applied | Read-only br show: 2 closed, 22 open across 24 external owners; removed outside blocker edges and three adoption loops. |
| Fable | R6 | Applied | 63 shadow positives not enforcing; proof bootstrap no longer gates early direct PR or registry fixes; each typed edge has actual output. |
| Fable | R7 | Applied | Independent sample/holds and original streams; ordinary scheduling allowed, internal losses fail, monitored weeks and retirement are separate. |
| Fable | R8 | Applied | Added H31–H37 and claim-time check; reserve H30 for DeepSeek scope, separately inventory env downgrade at H37. |
| Fable | R9 | Applied | Individually scoped bind tests cover actual driver/context cases; no generic binding proof substitutes a watched native effect. |
| Fable | R10 | Applied | Disproved original precedence, corrected guarded equivalence, added non-vacuity, first proof audit and separately ordered family vectors. |
| Fable | R11 | Applied | Archived evidence rollout is a pre-admission requirement; scratch-only assignment cannot perform the durable source archive or generalize a review signature. |
| Fable | m1 denominator | Applied | 85 rows carry the field, 81 configured, 0 passed; 18 enforcing refusals plus 63 would-blocks. |
| Fable | m2 shadow closes | Applied | 17/117 later raw closes ran under shadow as the review established; no enforcing credit. |
| Fable | m3 vectors path | Applied | Explicit owned output `formal/conveyor/vectors/conveyor.json`. |
| Fable | m4 plant count | Applied | One assertion/marker per plant rather than one status for a series. |
| Fable | m5 private plan slices | Applied | R2 readback kept as historical zero-slice report; shared pool not additive. |
| Fable | m6 adequacy verifier | Applied | TernRestore test adequacy receipt contains DeepSeek different-lab verifier and corrected source numbers. |
| Fable | m7 shrink counts | Applied | Q source line counts measured; every >800 owned surface names bound counts and strict stage gate. |
| Fable | Keep existing native ids in scratch and write immediate review record | Rejected | All-new scratch tracker has no matching ids; R2 critique did not independently approve changed bytes; adopt exact scopes only before live admission. |
| DeepSeek | R1 | Applied | All WHATs substantive; add scoped placeholder converter refusal and positive control. |
| DeepSeek | R2 | Applied | Q long-tier planner and tier files, existing shell selection test, named selectors and independent hosted proof. |
| DeepSeek | R3 | Applied | New H30 scoped defensive corpus and role-envelope guard on the production callsite; no live secret or remote tool stimulus. |
| DeepSeek | R4 | Applied | Pre-registered single quarterly attempt, immutable sequence, independently certified eligible risk bands and external-only qualification exception. |
| DeepSeek | R5 | Applied | Pinned toolchain and first proof item plant matrix; no fallback Linux/no audit; explicit theorem-to-seam mapping. |
| DeepSeek | R6 | Applied | Separate counted parent assertion for each ID, no aggregate exit and no only-first marker. |
| DeepSeek | R7 | Applied | Q src/land.ts is 4,471 lines; strict signed pre/post count and staged gate for every owned module above ceiling. |
| DeepSeek | R8 | Applied | Read all 24 native statuses go into external ownership table; both closed owners are adoption evidence only. |
| DeepSeek | R1 twelve-word filter | Rejected | A syntactic length floor is not semantic clarity; reject scoped-label-only or empty and independently cold-read succinct substantive text. |
| DeepSeek | R4 second window at alpha .025 | Rejected | J-2026-12-18-39 uses 28/35 for operations. Prevent multiplicity with preregistration, complete reporting, no replacement and separate descriptive inference. |
| DeepSeek | R8 closed owner as existing id | Rejected | It would make a verified all-new scratch round foreign and imply permission to amend closed work. Carry source evidence only; no write. |

## Round-three review dispositions

| Reviewer | Revision | Disposition | Re-checked evidence and decision |
|---|---|---|---|
| Fable | R1 / C1 | Applied | PLANADOPT1 native owner and missing records re-read; assigned ordered grade, independent slice reviews, exact installed binding, one admission-only live box and P0 direct repairs. |
| Fable | R2 / C2 | Applied | Pinned Lake help confirms flags; first proof item owns audited pipeline and former bootstrap, proof families exercise their actual owned workflow inventory, proof-differential edits the real driver trace. |
| Fable | R3 | Applied | Code-only staged matcher and <= immediate-parent rule checked; no YAML/JSON false ceilings; disclose bytes and widest line. |
| Fable | R4 | Applied | Removed forbidden ready substring; all projected roles packet checked within fixture envelope. |
| Fable | R5 | Applied | Folded all 26 witness shards into owners; removed repeated plant IDs, one selected causal parent case and full candidate mutation set per item. |
| Fable | R6 | Applied | Split closed variants and restated uniqueness as a premise, cross-event write fencing and Nat decrease/owned terminal progress. |
| Fable | R7 | Applied | Explicit proof-publish/retry into effect fence and retry into stop; bind-admission consumes independently proved model, while flow precedes integration. |
| Fable | R8 | Applied | Rolling seven-day starts per standing rule, pool mix floors and independent sealer, no RoseSquirrel, live deadlines fixed before outcomes. |
| Fable | R8 request another operator decision | Rejected | Standing J-2026-12-18-39 already specifies five/day and seven days. No new decision or cadence override required. |
| Fable | R9 | Applied | H38–H42 cover persistent overload, installed staleness, hosted minutes, packet refusal and skipped formal execution. Rule 6 and current threshold both stated. |
| Fable | R10 | Applied | Q4 existing live-station tests at lines 72–135 cited and run as neighboring control; new affected cases in the wake suite keep the historical test unchanged. |
| Fable | R11 | Applied | Corrected old universal independent-kill claim; distinguish original parent observation, named report and actual per-mutant evidence. |
| Fable | R12 | Applied | Second-mission positive and exact live/role/PR exceptions discriminate newly changed behavior, not a refusal Q already proved. |
| Muse | R1 | Applied | M1 only installed enforcing admission; checked-manual downstream until P0 blockers are proved. |
| Muse | R2 | Applied | D02 exact same tracker, foreign holder/second reservation/illegal transition readback is M2 entry; tracker-release raises P0. |
| Muse | R3 | Applied | Use pre-existing invocation, one named assertion after setup; a whole-seam or test import failure is not a mutation. |
| Muse | R4 | Applied | Casebook names real single-cut failures for binding, theorem, fuzz and previously generic rows; no repeated WHAT templates. |
| Muse | R5 | Applied | Named proof assumptions, evidence schemas and missing/stale classifications feed exact graduation guard; no inferred native uniqueness. |
| Muse | R6 | Applied | Own ambiguous stock joins; use certified risk bands and explicit mix/exclusion floors; rolling operating cadence. |
| Muse | R7 | Applied | H43–H45 cover dirty same-path bytes, independent absence, and aggregate funding/slot stall. |
| Muse | R8 | Applied | 26 same-path shards folded; converter-what priority 1 retains concrete empty native tracker creation prevention and no word filter. |

## Round-four review dispositions

| Finding | Disposition | Evidence and decision |
|---|---|---|
| K1 / R4-1 | Applied | H46, six owned family paths (four added), canonical per-mission graph plus field digests, migration refusal, PLANADOPT1 action/readback and original paired tests. |
| J1 / R4-2 | Applied | All 18 boxes enter the pinned Lake directory; exact independent version check. Ignore only .lake output in oracle-lane; no extra proof-project path or root toolchain. |
| S1 | Applied | Driver witnesses use the shared PIPELINE_MODULE override; other repository adapters retain their scoped override. |
| S2 | Applied | Spec scope and actionable plan diagnosis now distinguish the two observed parents. Parent cases are not claimed executed as product tests. |
| S3 | Applied | All 68 WHY fields name the casebook section and every ID; reviewer compares the exact named selection, not just count. |
| S4 | Applied | Resume after adoption receipt plus exact released kit/checkout; no terminal absent-receipt replay. Keep the package runner invocation previously passed by live and citation checks instead of swapping to a new direct script command. |
| S5 | Applied | Make all ancestors of early P0s P0; protected publish-writer is P1 down its actual kernel path. Name D02 claimant and verifier plus exact case filter. |
| S6 | Applied | Shortened both WHATs within the production 400-byte field, preserving refusal and proof details. |
| S7 | Applied | Same-holder double-event and stale-epoch witnesses match the actual theorem predicates. |
| S8 | Applied | Both CLI items own the README usage row and staged readback of affected installed syntax. |
| S9 | Applied | Re-pin to current origin/main; anchor historical observations at Q4. Latest coverage matrix is diagnostic/zero stock weight, not a readiness waiver. |
| Additional bind audit | Explicit build invariant | Each binding item names a still-untouched call site after producers; if its scoped parent already passes, the builder stops for rescope under CONTROL_PASSES_AT_PARENT; not a fixture that turns green by dropping an oracle. |

## Round 5 GapGrill disposition

| Check-1 observation | Disposition | Replacement evidence |
|---|---|---|
| No exact normalized model, causal order or closed no-rescue evidence | Applied | Casebook PC-03 and proof-credit now define concrete records, one joint causal witness, explicit sealed interval coverage, independent actor and the inhabited theorems. |
| No `formal/` producer, Lake pin or audit declaration inventory | Applied | Proof-project PC-00 creates the exact package, no-dependency lock, pinned action, typed transitive audit, eight direct proof-consumer links and exact per-family declaration owners. |
| Generic jobs token was mistaken for first existing job or unresolved module | Applied | PC-02 treats substituted bytes as YAML, preserves resolve-omp-versions and checks precisely the newly owned named row/step; mutation result is separate. |
| Same missing handoffs elsewhere | Applied | All nine proof case sections and three high-risk runtime consumers state the named upstream inputs, bounded native entry and distinct controls. |

Planning-Review: {"reviewer":"GapGrill","evidence":"var/plan-review-next-completeness-6dbc6352-gapgrill.md","elapsed_minutes":2,"budget_minutes":30,"open_objections":[],"marginal_value":"Verified corrected next-completeness 6dbc6352: plan sha 1a107e00, slice digest 27a9f3f0, ORACLES sha 62b4641e, src/next-action-settlement.ts path added, stale review removed, 7 checkbox boxes all commands, P-NEXT-COMPLETENESS Board page-end contract; no material objection.","author":"RusticPine","delivery":{"kind":"independent"}}

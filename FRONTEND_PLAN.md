# FRONTEND_PLAN — first wave: render smoke, session receipts

Mission: `frontend`. Status: plan-space draft, fifth revision; zero beads, zero conversion, zero admission, zero dispatch. Owner: one integrator (plan lane). This revision scopes the converter to the two work items under ## Converter work items; every other item sits in the successor plan section outside the converter. This revision answers the Astra round (NOT READY verdict on the 0e3d6d73 draft; CONVERGED record at FRONTEND_PLAN.md:228) in place with zero scope change: the binding replay writes under var/agent-tmp with the refusal path asserted absent, both lookup modes reject a shared reviewer session, the approval block carries the proof fixture as a passing control with the planted missing-input box and the B04-delivery note separated, and skills.json carries per-item coverage or honest exclusions. The five status lines below refresh from the tracker on each integrator tick; the sections after them change through a fresh review round, with the tick leaving them alone.

## Where we are (tick rewrites these five lines from the tracker)

- Phase: plan draft, zero beads; conversion waits only for B03 independent review; wave-1 prerequisites (fixtures, oracles, verbs) are committed, so B01, B02, B04, B05 and B06 scope to their downstream stages and never block conversion of the deliverable that clears them (enforced by hold-ledger rows B01-B06; judge: a fresh Fable plus Astra pass recorded under row B03; negative test: convert --admit exits 1 REFUSED REVIEW_INVALID 2026-12-21 with B03 open).
- Last closed: Wave 1 closeout beads ompkit-ldla75.1 through ompvitamin.4 closed; ompkit-ldla75.5 in review with PR #1445 open at head 4130ae40.
- Next 2 (after B03 clears and conversion): (1) session-bound review receipts; (2) render smoke pin; story approval moves to the B04-gated successor story wave.
- Owner: RetroOperator integrates; TurquoisePuma builders build; Fable and Astra review; one non-author verifier closes each bead.
- Blocker: B03 holds conversion until fresh Fable plus Astra pass (Board #202292 independent review); B01, B02, B04, B05 and B06 hold their downstream stages only; the per-hold rows sit in the hold ledger (enforced by the per-hold rows; judge: a fresh Fable plus Astra pass under row B03 (Board #202292); negative test: convert --admit exits 1 REFUSED REVIEW_INVALID 2026-12-21).

## What it is

An atomic first wave with two executable beads: the committed render verb proved over the committed content fixture with the smoke receipt pinned; reviewer sessions bound to page digests in render receipts with pages carrying zero renderer identity. The recorded owner yes on the sealed story moves to the B04-gated successor story wave. Successor waves carry the story approval, the library admission, the preset contract, the pipeline, the directions, the pick, the build and the publish.

## Who uses it

Joshua records the story yes through the B04 successor gate. TurquoisePuma builders execute the two wave-1 beads. RetroOperator owns integration, the tick status block, and the hold ledger. Fable and Astra review each conversion round. One non-author verifier replays each acceptance box at the pinned commit before close. BTP publication stays with the BTP owner and the Cloudflare custodian named in hold B05.

## End state (present tense)

The render verb executes the committed content fixture with exit 0 and refuses the committed empty fixture with the named refusal code; the smoke receipt pins both exits. Reviewer sessions bind to page digests through render receipts; pages carry zero renderer identity. The story approval binds both seal digests with owner, date and decision. Successor waves build on these receipts, with the story approval landing through the B04-gated successor story wave.

```mermaid
flowchart LR
  FIX["committed content fixture"] --> RENDER["render verb, exit 0 or named refusal"]
  RENDER --> SMOKE["smoke receipt pinned"]
  PAGE["identity-free page"] --> RECEIPT["render receipt binds author session"]
  RECEIPT --> QUORUM["three-seat session quorum"]
  SEAL["sealed story digests"] --> APPROVAL["recorded owner yes"]
  SMOKE --> NEXT["successor waves"]
  QUORUM --> NEXT
  APPROVAL --> NEXT
```

## Constraints

- Rights and replica policy: reference-derived output stays out of public output; public pages use our own brand families and copy (J-2026-12-18-56, Board #202292). The four CC-BY-NC-4.0 rows stay private-study-only; the twelve CC-BY-4.0 rows ship with attribution captions; rows without licence provenance wait for the audit disposition (gated by the eligibility-audit entry condition of one disposition per union ID; negative test: rows without a disposition appear in no admission chunk list, verified against the committed chunk lists).
- Zero build before the recorded pick; the pick defaults to hold, away from any direction.
- B03 blocks conversion until fresh Fable plus Astra pass; B01, B02, B04, B05 and B06 block only their downstream stages (admission, capture tooling, direction waves, publish, dates); generation and testing of candidates from owned inputs continues under hold B05 (Board #202292) (enforced by hold-ledger rows B01-B06; judge: a fresh Fable plus Astra pass recorded under row B03; negative test: convert --admit exits 1 REFUSED REVIEW_INVALID 2026-12-21).
- Browser capture runs under the shared browser lock; the audit bead measures per-row time under that lock before dates bind.
- Dated gates derive from the measured rate with a stated miss action; the superseded file-count dates carry zero authority.
- One site means one epic scope with disjoint slug batches; the installed entry point admits a slug with exit 0, and a tampered capture with exit 1 serves as the planted negative.

## Intent brief

- **First 60 seconds:** `bun scripts/site/render.mjs scripts/site/fixtures/content.btp.json <out>` renders the committed fixture; `sha256sum -c frontend-plan/story/story-seal.sha256` replays the seal; the owner yes lands in the approval record.
- **Wow moment:** each review binds a session to a digest instead of a seat; the smoke receipt pins the verb both ways; the story yes binds the exact sealed bytes.
- **Removed:** hand-tuned one-off pages, the scrapped BTP page, admission by file count, the two stale library-plan copies, the literal renderer seat, and the nineteen-item converter plan (cut to two wave-1 beads; the rest sits in the successor plan).
- **Pre-mortem (accepted risks become beads):** browser-verified capture absent makes the smoke check refuse closed (render-smoke); a capture constant mistaken for a source constant fails non-author review (r43-session-binding); a renderer session reused as a reviewer session fails quorum (r43-session-binding); the sealed story without a recorded yes blocks direction work (successor story gate); a reference family leaking into branded output breaks the rights gate (successor preset wave).
- **Competing approaches:** (A) polish the old BTP page — rejected, the page stays scrapped; (B) convert the full nineteen-item plan at once — rejected, the admit review shows execution defects across admission, preset, pipeline and release scope; (C) atomic first wave first: session receipts, render smoke, then the B04-gated story approval and successor waves (chosen). Approach C orders the work: receipts and proofs before batches and directions.
- **Non-code:** B01–B06 holds; rights and private-preview policy in the constraints.
- **External dependencies and accounts:** zero new; the two beads run the committed verbs in this checkout.

## Requirements

- `R01`: Kickoff headings What it is, Who uses it, End state, Constraints; checked by src/planning-kickoff.ts:7.
- `R02`: End-state diagram directly inside End state; checked by src/planning-end-state.ts:38.
- `R03`: Converter-readable units with stable slugs, OUTPUT and ORACLE; checked by src/planning-convert.ts:161.
- `R04`: Each WHAT scope letter carries a positive and a planted-negative box; checked by the coverage gate.
- `R05`: Pinned denominator (1,235 rows, 1,233 distinct IDs) with per-class dispositions and an audit-published eligible total; carried by the denominator section for the successor admission wave.
- `R06`: Committed baseline 290, working-tree baseline 317, real counter path; carried by the denominator section.
- `R07`: One site-scope unit per batch with disjoint listed slugs admitted through the installed entry point; carried by the successor admission wave and the committed chunk lists.
- `R08`: Adopted preset contract with one direction per ranked preset at 390 and 1440; carried by the successor preset wave.
- `R09`: Typography as measured reference metrics with brand families; reference families stay out of branded output; carried by the successor preset wave.
- `R10`: Verbs table for installed versus proposed commands with the additive-flag contract; carried by the verbs table.
- `R11`: Truthful author session bound to page_sha256 in render receipts, pages identity-free; carried by r43-session-binding and scripts/site/review.mjs.
- `R12`: Joshua approves story and picks; BTP owner and Cloudflare custodian publish; default hold, away from any direction; story yes carried by the B04-gated successor story wave, the rest by the successor pick and publish.
- `R13`: Per-hold scope, approver, question, recommendation, default, delivery and date with a decision disposition; carried by the hold ledger.
- `R14`: Carry-over ledger with a per-item disposition, no silent drops; carried by the carry-over ledger.
- `R15`: Gate ladder G1-G3 with fixtures, non-author review, rights exclusion, two-machine parity, hold enforcement and positional render compatibility; carried by the tests table.
- `R16`: Station pre-mortem content, kill criteria, rollback, successor trigger and per-stage next actions; carried by the station pre-mortem section. This plan's own result dir holds no terminal attempts until the first bead runs; the canonical fleet baseline is 16 CLOSED of 100 sampled attempts (ledger snapshot sampled 2026-12-22 from PIPELINE_RESULT_DIR=/Users/josh/Developer/omp-kit-companion/var/pipeline via canonical cwd); the route, rate and per-item proof tables land with this revision (enforced by the planning-stations check sampling PIPELINE_RESULT_DIR; negative test: this plan's empty result dir reports PLAN_STATION_LEDGER_EMPTY, observed 2026-12-21 from the plan checkout).

## Decisions

- `D01`: In the successor wave, admission is preset-independent: batch edges consume chunk-listed library rows, never preset output (judge: chunk-list membership under the admission-batches successor row; enforced by the committed chunk lists; negative test: a batch bead naming preset input falls outside its chunk list).
- `D02`: Private preview is loopback serve; public bytes wait for B05 receipts.
- `D03`: Media rows wait on the pinned software-raster image and stay out of admission in the successor wave.
- `D04`: The pick defaults to hold, away from D1; zero build before the recorded pick.
- `D05`: Presets land before admission batches run in the successor waves; the audit rate binds dates, not the reverse.
- `D06`: The frontend score entry stages with this revision (`[missions.frontend]` in .omp/planning-score.toml); reads happen post-land, and pre-land scoring uses the frontend plan-config override at `frontend-plan/frontend-plan.toml`, entry verified 2026-12-21 exit 1 with mission frontend resolving through `OMP_KIT_PLAN_CONFIG=frontend-plan/frontend-plan.toml omp-kit planning score --repo . --json`.
- `D07`: Reconcile carried predecessor work in place; conversion creates beads for the two wave-1 slugs below and duplicates zero carried bead under a new slug.

## Invariants

- `I01`: Page bytes stay identity-free; authorship lives in session-bound receipts.
- `I02`: Public output uses our own brand families and copy, away from reference words, assets, colours or font names.
- `I03`: One batch owns its slugs; a foreign slug in a batch fails the disjointness check.
- `I04`: Zero file-count target admits a row; a row missing any admission field stays uncounted.
- `I05`: Oracles are frozen plan-local files; each bead cites the oracle it replays.
- `I06`: A non-author judges each box; the author verifies zero beads of its own.

## Phases (in order)

| # | Phase | Owner | Exit | Next |
|---|---|---|---|---|
| 0 | Holds and Wave 1 evidence | RetroOperator | B01–B06 carried with per-hold rows; ompkit-ldla75.1–.4 closed, ompkit-ldla75.5 in review, PR #1445 open | first wave drafts proceed under downstream holds; conversion waits on B03 |
| 1 | Session-bound review receipts | TurquoisePuma builders | Author sessions bind to digests; same-session quorum proven on fixtures | render smoke pins |
| 2 | Render smoke pin | TurquoisePuma builders | Executed verb exits and refusal code pinned in the smoke receipt | B04-gated story approval, then successor waves open |
| 3 | Story approval record (successor, B04-gated) | RetroOperator | Seal binds story; owner yes lands through B04 | successor waves open |
| 4 | Successor waves (outside converter) | builders + reviewers; Joshua decides | Admission, presets, pipeline, directions, pick, build, publish land in order | successor trigger fires |

## Verbs

| Verb | State | Contract |
|---|---|---|
| `omp-kit site render <content.json> <out.html>` | installed | fills the spec-v1 grammar from content; refuses a slot the content cannot fill |
| `omp-kit site render --ref <slug>` | directive contract J-2026-12-18-56, landed by the preset bead | selects the site preset; renders the reference once per preset at 390 and 1440; unregistered today (exit 2) until the bead lands it; zero existing call shape changes |
| `omp-kit site publish <dist> --project <name>` | installed in this repo | deploys a built site to Cloudflare Pages after the owner-approved story, picked direction, passing reviews and checks hold for the exact page; missing dist exits 2 |
| `bun admit.mjs <slug>` | installed in the visual library | exit 0 admitted and writes the specimen; exit 1 refused; exit 2 usage; header lines 13–30 list SOURCE_LINE, RANKED, PARITY, PLANTED_NEGATIVE and AUGMENT gates |
| `bun oracle/parity.mjs <slug>` | installed in the visual library | exit 0 with zero mismatches; `--plant` exits 1 with at least one mismatch |
| `node count_library.mjs` | installed in the visual library | reads specimen files; 2026-12-21 runs exit 0 in working tree and on archive export |
| `omp-kit planning kickoff check --file FRONTEND_PLAN.md --json` | installed | kickoff headings plus Tests table; all findings print at once |
| `omp-kit planning convert --plan FRONTEND_PLAN.md --mission frontend --dry-run --db <fresh-dir> --json` | installed | zero executable items refuses with NO_PLAN_ITEMS per src/planning-convert.ts:1576 |
| `omp-kit planning skills --plan FRONTEND_PLAN.md --json` | installed | writes skills.json beside the plan for the B03 coverage binding |
| `OMP_KIT_PLAN_CONFIG=frontend-plan/frontend-plan.toml omp-kit planning score --repo . --json` | installed | scores mission frontend through the committed plan-config override; the bare command still reads the companion plan of record at .omp/plan.toml:6 via src/planning-score.ts:137 |
| `omp-kit next` | installed read-only cue | successor trigger after a hold or settled receipt, away from auto dispatch |

## Denominator, baseline and rate

The candidate cohort at the pinned library commit holds 1,235 candidate rows with 1,233 distinct IDs across 32 disjoint sites: 755 Jeff rows in 15 sites plus 480 frontier rows with 478 distinct IDs in 17 sites. A 2026-12-21 inspection of the pinned-commit candidate files gives union 1,233 with zero site overlap between the two files. Five rows carry an admitted flag at that commit, so the plan counts admission from the counter, away from file lines. The working-tree counter run reports admitted 317 across 17 sites. The 2026-12-21 archive-export run reports 290 admitted with 27 stale. A 2026-12-21 recount of distinct candidate IDs from the two pinned JSONL inputs gives specimens 755 rows and 755 IDs with zero dupes, augmented 480 rows and 478 IDs, union 1,233 distinct IDs with kepler and gravity duplicated. The counter lives at the visual-library root, reads specimen files, and accepts an archive-export root for the pinned measurement.

| Ineligible or gated class | Rows | Disposition |
|---|---|---|
| duplicate frontier IDs | 2 of 480 | audit drops the second occurrence, keeps the first |
| CC-BY-NC-4.0 rows | 4 in llm-transparency-tool | private-study-only, away from public output |
| CC-BY-4.0 rows | 12 in distill-communicating | admissible with attribution captions |
| study-mention rows | 4 found by content search; predecessor review cites 12 study-only source IDs | audit reconciles both lists, each row keeps exactly one disposition |
| non-svg media awaiting raster oracle | webgpu 128, webgl 24, raster 40, png 12, glsl plus shader plus opengl 16 | raster-oracle bead first, then admission |
| Jeff rows without licence field | 755 | audit establishes provenance per row; unclear rows wait, away from default admission |
| stale on archive export | 27 | re-capture or drop with reason in the manifest |

The eligible denominator equals 1,233 minus excluded rows, published by the audit bead; the superseded 1,233-admitted-by-2026-12-24 target carried zero rate and zero exclusions. Interim committed gates: eligible manifest by 2026-12-22; 50 admitted by 2026-12-23; 250 admitted by 2026-12-25. The audit bead measures per-row admission time on two pilot sites under the shared lock and posts the full-cohort date from that rate. Miss action on any gate: hold the phase, keep closed beads closed, replan dates from the observed rate, and notify Joshua through the Board thread (Board #202292).

## Successor plan (outside the converter)

The waves below leave the converter in this revision; each opens as a generated wave once its entry condition holds. Zero waves convert, admit or dispatch here.

| Wave | Scope | Entry condition |
|---|---|---|
| story approval | seal binds story; owner yes lands through B04 as the approval record with Joshua, decision yes, parseable date and both seal digests; the recorded path uses one shared inline predicate for the proof fixture (passing control, test data only) and both controls with exactly the two seal keys, the missing-input regression stays separate from the B04 positive gate, and no approval is manufactured; r43 record-render author-receipt production plus record binding through the store render receipt (successor note in frontend-plan/oracles/r43-receipt.md) | wave 1 closed |
| eligibility audit | eligible manifest with one disposition per union ID plus measured per-row rate | wave 1 closed |
| raster oracle | pinned software-raster image with replay command plus two-machine parity | eligibility published |
| admission batches | eight first-wave chunks plus the later per-site sequence over the committed chunk lists, one site and twenty rows per bead | eligibility published; raster pinned for gated rows |
| preset contract | preset-spec-v1 grammar over derived site presets with measured metrics plus brand families; reference flag at 390 and 1440 | story approval recorded |
| pipeline command | one scripted command running fixture content plus preset plus library through render, gates and score with per-direction per-width per-axis rows | preset contract plus smoke receipt |
| directions render | two to four genuinely different directions with complete score rows against the reference; score rows follow the verified direction-score pair (evidence: /Users/josh/.local/state/omp-kit/research/omp-kit/2026-12-21-retro-operator-direction-score.json): verdict-bearing rows are deterministic and reference-relative per axis with the accessible-equivalent floor deciding the verdict; at most one advisory VLM aesthetic row (zero-shot pinned prompt; no usability, learnability or efficiency axes from screenshots); within-axis direction order needs a declared margin else tie; indicator rows (layout, typography, color, imagery) cite the extracted element; perceptual similarity (DreamSim and DINO plus CLIP local weights) is a separate row from structure and accessibility | preset contract plus seal plus approval |
| owner pick | recorded pick with reason, date and digest; default hold, away from any direction | directions rendered |
| build chosen | chosen direction built through the pipeline with digest-bound bytes | recorded pick |
| publish gate | private preview with receipts; public release through the BTP owner and Cloudflare custodian with both route digests | built direction plus release receipts |
| score config | frontend-scoped config entry staged with this revision | this revision lands the entry |

## Carry-over ledger

Predecessor items resolve to carried, built, dropped-by-decision, or gap; zero items resolve by silence. All 17 visuals-label beads anchor the mapping: the parent ompkit-llvhy, sub-beads ompkit-llvhy.1 through ompkit-llvhy.15, and ompkit-nl2j2.

| Predecessor item | State | Disposition |
|---|---|---|
| ompkit-llvhy visual library and template process | in_review | carried by this plan as the visuals successor; reconcile, avoid re-convert |
| ompkit-llvhy.1 step 0 image-text attestation tool | open | carried by the successor eligibility wave provenance scope |
| ompkit-llvhy.2 step 1 extractor schema v2 | open | carried by the successor preset wave measurement scope |
| ompkit-llvhy.3 step 2 reference store verbs and median table | open | carried by the successor preset wave ranking scope |
| ompkit-llvhy.4 step 3 gap matrix, archetype map and catalogue | open | carried by the successor eligibility wave classification scope |
| ompkit-llvhy.5 step 4 spec v2 item contract, v1 admission, lifecycle verbs | open | carried by the successor admission wave and the verbs table |
| ompkit-llvhy.6 step 4b J-2026-12-18-49 directional packaging | open | carried by the successor admission and preset waves per its note |
| ompkit-llvhy.7 step 5 publish control gate, review lanes | open | carried by the successor publish gate |
| ompkit-llvhy.8 step 6 score command with receipts | open | carried by the successor score config wave |
| ompkit-llvhy.9 step 7 lessons loop, freshness class, skill pack | open | carried by the successor waves per its note |
| ompkit-llvhy.10 step 8 image-text drift check | open | carried by the successor eligibility wave |
| ompkit-llvhy.11 step 9 atomic cutover | open | carried by the successor admission wave sequencing |
| ompkit-llvhy.12 step 10 chunk inventory and resume map | open | carried by the successor admission wave chunk lists |
| ompkit-llvhy.13 step 12 seven-axis citation grading | open | carried by the successor directions render grading |
| ompkit-llvhy.14 step 13 evidence ledger | open | carried by the tests table receipt binding |
| ompkit-llvhy.15 step 14 Browserbase capture | open | gap: capture path undecided; carried by B02 with zero default |
| ompkit-nl2j2 | open | carried by the tests table counter row |
| TurquoisePuma r8 notes | historical | folded as evidence; numbers superseded by the 2026-12-21 runs |
| PLAN_VISUALS (union file count only) | superseded | file-count claims retired; union math reused in the denominator |
| PLAN_LIBRARY + plan-library-growth copy | superseded | sidecar copies retired; keep PLAN_LIBRARY.md archived |
| PLAN_btp.md | superseded | BTP page scrapped; restarts from lessons v3 narrative and preset |
| btp/story/LESSONS-v3 + lessons.json | story input | consumed as story input for Phase 5 |
| TurquoisePuma r8 notes lane | historical | scratch fallback, literal seat, btp-lesson-density baselines folded |
| Wave 2/2b direction set | folded | directions re-derive from seal plus approval, not from old pages |
| 1,233-admitted-by-2026-12-24 target | dropped-by-decision | rate-free and exclusion-free; replaced by the gated dates above |

## Score configuration

The repo plan of record stays ROADMAP.md at .omp/plan.toml:6. The frontend-scoped score entry stages with this revision as .omp/planning-score.toml [missions.frontend] beside the plan; the entry reports planning diagnostics for the frontend mission (citation, end-state, skills, round and ship-ratio metrics) and measures no admission batches, preset output, pipeline runs or rendered directions — those are bead-verified in their waves, and the audit bead posts the rate the dates bind to. The companion plan-of-record entry is untouched. Before this revision lands, scoring runs through the committed override: `OMP_KIT_PLAN_CONFIG=frontend-plan/frontend-plan.toml omp-kit planning score --repo . --json` resolves mission frontend (verified 2026-12-21 exit 1 with mission frontend resolving); after landing, the retained override resolves it while the bare command still selects the companion record (verified 2026-12-21 exit 1 with mission plan).

## Station pre-mortem

Delivery route: local
Expected close rate: 16% -> 100%
Provenance for the baseline above: 16 CLOSED of 100 sampled terminal attempts from PIPELINE_RESULT_DIR=/Users/josh/Developer/omp-kit-companion/var/pipeline via canonical cwd (ledger snapshot sampled 2026-12-22); this plan's own result dir holds no terminal attempts yet.

| Work item | Station | Proof |
|---|---|---|
| r43-session-binding | build | session comparison lands in digest and page show, tampered binding gets its named refusal; record pairing moves to the successor story wave |
| r43-session-binding | review | Fable plus Astra round on this revision before conversion under B03 |
| r43-session-binding | land | single-file review verb diff behind its own revert |
| r43-session-binding | verify | non-author replays every box at the pinned commit with the first control red at the parent |
| r43-session-binding | close | PASS verify with the human gate still closed until B04 records the yes |
| render-smoke | build | receipt rewrite carries pinned_by plus all seven executed values under the one extended predicate |
| render-smoke | review | Fable plus Astra round on this revision before conversion under B03 |
| render-smoke | land | single-file receipt rewrite behind its own revert |
| render-smoke | verify | non-author replays every box at the pinned commit with the first control red at the parent |
| render-smoke | close | PASS verify with admission waves still held under B01 |

| Station | Failure class | Evidence | Mitigation | Residual | Indicator | Owner | Revisit |
|---|---|---|---|---|---|---|---|
| build | render verb refuses the committed fixture | smoke receipt pins exit 0 | r43-session-binding | engaged | exit code differs | RetroOperator | 2026-12-28 |
| review | same-session receipt passes quorum | mutation fixture shows lookup exit 0 | r43-session-binding | engaged | tampered binding exits 0 | RetroOperator | 2026-12-28 |
| land | story seal mismatches landed bytes | seal replays exit 0 on pinned commit | successor story gate | engaged | digest differs | RetroOperator | 2026-12-28 |
| verify | non-author review skipped | hold ledger names the verifier seat | successor story gate | engaged | author closes own bead | RetroOperator | 2026-12-28 |
| close | batch admits foreign slug | disjointness check in admission bead | eligibility audit wave | engaged | slug in two batches | RetroOperator | 2026-12-28 |
| build | BLOCKED:needs-spec | 13 of 100 sampled terminal attempts end at admit on spec or bead-shape refusals before any build |  | fleet needs-spec ends persist outside this plan's two beads; this plan's beads carry converter-readable boxes with OUTPUT/ORACLE, executable boxes and plant-parent declarations | admit refusal carrying a spec code | RetroOperator | 2026-12-28 |
| build | BLOCKED:plan-gate | 21 of 100 sampled terminal attempts end at the plan pillar gate before admit |  | fleet plan-gate ends persist outside this plan's scope; this revision holds CLEAN kickoff plus must-enforcer PASS on its gate-of-record releases | dry-run overall verdict | RetroOperator | 2026-12-28 |
| close | CANCELLED:operator | 11 of 100 sampled terminal attempts cancelled by the operator before close |  | operator cancels stay possible on any run; cancels carry reason text and the ledger is never hand-edited | cancel reason recorded on the ledger | RetroOperator | 2026-12-28 |

Gate of record: installed 0.2.225 kickoff is PASS. No pre-land dry-run is claimed overall CLEAN; the pre-land proof is split: (a) draft-root dry-run with the real ledger resolves every citation and reports PLAN_STATION_LEDGER_EMPTY, because this plan's own result dir holds no terminal attempts until the first bead runs (expected, observed 2026-12-21); (b) canonical-root dry-run reports stations PASS on the fleet ledger while citations fail, because the draft artifacts are not landed there (expected pre-land). The mandatory combined gate runs after landing and before conversion: canonical-root dry-run overall CLEAN with exit 0 and zero item/WHAT/parse/skill findings (judge: the 0.2.225 convert output; enforced by the kickoff check and converter boxes; negative test: any nonzero exit or new finding on that post-land run revokes the gate). The stations baseline is the measured fleet ledger: 16 CLOSED of 100 terminal attempts sampled 2026-12-22 from canonical cwd with PIPELINE_RESULT_DIR=/Users/josh/Developer/omp-kit-companion/var/pipeline; this plan adopts that 16.0% baseline (judge: the sampled digest; enforced by the planning-stations check comparing baseline to observed; negative test: a re-sampled baseline below 16% reopens the rate). Installed 0.2.224 kickoff and dry-run are CLEAN (exit 0, overall CLEAN) and corroborate alongside the B03 review. PLAN-MISS note PLANMISS-LEDGER-BOOTSTRAP is resolved by measurement: genuine terminal ledger history (100 attempts, 16 CLOSED) sampled from the canonical result dir, so no kit bootstrap fix is needed and nothing was fabricated (judge: the sampled digest with 100 terminal attempts; enforced by resolve(ledger.repo) === cwd sampling from the canonical repo; negative test: sampling from any other cwd restores PLAN_STATION_LEDGER_EMPTY).

Kill criteria: a planted box failing post-bead kills the bead (rework, zero re-verify); a first control box passing at the parent kills conversion (fix the fixture first). Rollback: each bead lands behind its own revert; the seal re-issues on story change. The successor trigger fires after a hold or settled receipt, away from auto dispatch; the verbs table names the exact cue. Per-stage next actions: phase rows name the owner and exit; the Board thread carries blockers. This plan's own result dir holds no terminal attempts until the first bead runs; the canonical fleet baseline is 16 CLOSED of 100 sampled attempts (ledger snapshot sampled 2026-12-22 from PIPELINE_RESULT_DIR=/Users/josh/Developer/omp-kit-companion/var/pipeline via canonical cwd; enforced by the planning-stations check sampling PIPELINE_RESULT_DIR; negative test: this plan's empty result dir reports PLAN_STATION_LEDGER_EMPTY, observed 2026-12-21 from the plan checkout).

## Review verdicts

Fable (NOT CONVERGED) and Astra (NOT READY) reviewed 0e3d6d73 and blocked conversion: zero converter-readable units, admission denominator incompatible with rights, end-state visual not machine-readable, score command aimed at the wrong file, literal renderer seat, tests holes, per-hold rows missing, owner actions vague. This revision answers each objection in place: two converter-readable units with OUTPUT and ORACLE; denominator 1,235 rows and 1,233 IDs with per-class dispositions; Mermaid diagram inside End state; score entry staged beside the plan plus the committed pre-land override; session-bound receipts with identity-free pages; tests table with gate ladder; one row per hold with conversion held only by B03; Joshua approves and picks with BTP owner and Cloudflare custodian publishing (enforced by the converter boxes' commands with exit codes plus hold-ledger rows B01-B06; negative test: planted boxes exit 1 at the parent, convert --admit exits 1 REFUSED REVIEW_INVALID 2026-12-21). The 2a000e4c69 rounds added eleven material objections answered here: holds rescoped so conversion waits only for B03; one shared story predicate requiring Joshua, yes, parseable date and exact seal digests; smoke predicate extended to all eight receipt fields with the quoted checker needle; first-control-red plus harness-planted proof per item with owned-file declarations; page-mode R43_SAME_SESSION with render receipt recorded before review in one store; distinct R43_TAMPERED_BINDING for tampered bindings; the station pre-mortem section with route, rate and ten per-item proofs; frontend scoring through the override (enforced by the shared story predicate boxes and smoke boxes replayed 2026-12-21; negative test: missing input exits 1 APPROVAL_MISSING, tampered binding exits 1 R43_TAMPERED_BINDING). The 0dcb6cd1c0 round answers seven objections structurally: machine-readable paths plus plant-parent declarations name one product file with its qualifying test file per item; story approval moves to the B04-gated successor story wave with the record pair, so the green-at-parent fixture is never claimed absent; the record-pair witness leaves the r43 item for the successor; the smoke receipt binds executed bytes, checker counts and untouched refusal output with the marked corrupt fixture refused on its wrong measurements; parent-red scopes to the first regression control with passing replays relabeled; D06 claims only what the override run establishes with the override retained after landing; the denominator recounts distinct candidate IDs from the two pinned JSONL inputs (enforced by the paths declarations plus plant-parent boxes; negative test: defective fixtures fail sha256sum -c, replayed 2026-12-21). The Astra round (NOT READY verdict; CONVERGED record at FRONTEND_PLAN.md:228 — clean-export ENOENT on var/probe, shared-session quorum gap, false absent-parent witness, skill coverage) is answered here: binding replay under var/agent-tmp with the refusal path asserted absent, one planted box rejecting a shared reviewer session in both lookup modes, the proof fixture as a passing control with the planted missing-input box, the constructor-tolerance control, the absent-path control and the B04-delivery note separated and two seal keys required by the shared predicate's length check (`keys.length===2`, replayed 2026-12-21), and per-item skills.json coverage or written exclusions in skills.json with the score entry narrowed to planning diagnostics (enforced by skills.json binding plan_sha256 to the committed plan; negative test: uncovered items surface as skill findings in convert, observed covered 2026-12-21). Fresh Fable and Astra rounds judge this revision; the machine station proofs land with the review record.

Planning-Review: {"reviewer":"PlanFinal11Astra","author":"Muse","commit":"a59a8383169ae3e0f86613c17b6395cfe2b33eb2","plan_sha256":"9e3c5f7e9f50a94ac17a34386de3302e8f9c1040ef6e73b42a02e0d158319623","evidence":"frontend-plan/replay/r43.mjs","elapsed_minutes":14,"budget_minutes":30,"open_objections":[],"marginal_value":"Verified exact bytes, installed 0.2.225 kickoff and split station/citation proof, two native-admissible items with 18 replayable boxes, and 24/24 native packets FIT (maximum 4092/4096). Mixed prefix refused before counting with zero valid/passing/failing; predecessor aggregated it. Replayed session and smoke parent witnesses, 20033-byte rendering, 33/33 checker, refusal and corrupt receipt controls, both seals, and pinned cohort counts. B04 predicates and fixtures verified structurally; inline execution unverified. Canonical combined CLEAN remains mandatory after landing and before conversion. The post-land gate is the converter's own command, whose result is the named check (judge: the planned converter exit code and JSON). No material objections to this two-item wave.","delivery":{"kind":"independent"}}

## Converter work items

```text
### r43-session-binding — Bind reviewer sessions to page digests
type: task priority: 1
labels: mission:frontend, plan:frontend-wave1
depends-on: (none)
existing: (new)
discovered-from: Fable and Astra reviews of 0e3d6d73 and 2a000e4c69
WHAT: (a) Owns scripts/site/review.mjs: session-bound review receipts over identity-free pages with same-session refusal at explicit quorum in digest and page lookup. Reads (read-only): the r43-session control, mutation and tampered fixture stores, the frontend-plan/fixtures/r43-session-page.html fixture, and frontend-plan/oracles/r43-receipt.md, input set per frontend-plan/oracles/r43-receipt.md:1. Width note: the bead changes one product file; fixture and harness tokens are read-only replay inputs. The bead diff changes the declared test file tests/cli/site-review.test.ts; the pipeline overlays actual changed test paths onto the parent (src/bead-pipeline.ts:2539-2554), so a declaration alone never satisfies the control. Page lookups derive the author session from the render receipt in the same store, so pages stay identity-free and the author session is never a page byte. Session comparison counts distinct sessions: a reviewer session matching the author session or another reviewer session is refused with R43_SAME_SESSION in digest and page lookup, as distinct non-author sessions fall below three, and the run exits 1 with the named code in the JSON. Digest lookup resolves the queried prefix to exactly one full page digest before counting sessions: a prefix matching two or more full digests is refused with the distinct named code R43_AMBIGUOUS_DIGEST and exits 1 (established 2026-12-21 in scripts/site/review.mjs:48-53; replay: frontend-plan/replay/r43.mjs --m mixed). A store whose render receipt digest matches no page digest is refused with the distinct named code R43_TAMPERED_BINDING in page lookup, and exits 1. Digest lookup refuses a queried digest bound by no render receipt in the same store with the distinct named code R43_MISSING_BINDING; the binding and ambiguity checks run before the session comparison, and exits 1. Receipts arrive from the committed fixture stores; probe stores are built in-memory by frontend-plan/replay/r43.mjs:1 and retained for the parent witness under var/agent-tmp; record pairing moves to the B04-gated successor story wave.
paths: scripts/site/review.mjs tests/cli/site-review.test.ts frontend-plan/replay/r43.mjs
plant-parent: scripts/site/review.mjs show
WHY: A literal renderer seat leaks identity into page bytes; the session-bound receipt keeps authorship in receipts while pages stay byte-identical across machines.
ACCEPTANCE:
- [a] [build] control: digest mutation refused with the named code as the regression, gap observed 2026-12-21 as exit 0 with 3 passing seats: `bun scripts/site/review.mjs show --digest b02de6ffb916 --level 1 --dir frontend-plan/fixtures/r43-session-mutation` -> exit 1 and contains "R43_SAME_SESSION"
- [a] [build] control: page mutation refused with the named code as the regression, gap observed 2026-12-21 as exit 1 with valid 0 and no named code: `bun scripts/site/review.mjs show --page frontend-plan/fixtures/r43-session-page.html --level 1 --dir frontend-plan/fixtures/r43-session-mutation` -> exit 1 and contains "R43_SAME_SESSION"
- [a] [build] control: tampered binding refused with its distinct named code as the regression, gap observed 2026-12-21 as exit 1 with ok false and no named code: `bun scripts/site/review.mjs show --page frontend-plan/fixtures/r43-session-page.html --level 1 --dir frontend-plan/fixtures/r43-session-tampered` -> exit 1 and contains "R43_TAMPERED_BINDING"
- [a] [build] control: missing render binding refused with its distinct named code as the regression, gap observed 2026-12-21 as exit 0 with ok true and passing 3: `bun scripts/site/review.mjs show --digest b02de6ffb916 --level 1 --dir frontend-plan/fixtures/r43-session-tampered` -> exit 1 and contains "R43_MISSING_BINDING"
- [a] [build] control: mixed digests under one prefix refused before counting, observed 2026-12-21: `bun frontend-plan/replay/r43.mjs --m mixed` -> exit 0 and contains "1 pass: mixed digest"
- [a] [build] control: page-bound quorum passes on the control set as the unchanged control, gap observed 2026-12-21 as page exit 1: `bun scripts/site/review.mjs show --page frontend-plan/fixtures/r43-session-page.html --level 1 --dir frontend-plan/fixtures/r43-session-control` -> exit 0 and contains "passing":3
- [a] [build] Digest lookup meets the three-seat quorum on the control set, unchanged, observed 2026-12-21: `bun scripts/site/review.mjs show --digest b02de6ffb916 --level 1 --dir frontend-plan/fixtures/r43-session-control` -> exit 0 and contains "passing":3
- [a] [build] control: shared reviewer session refused in both lookup modes on the candidate as the regression, gap observed 2026-12-21 as digest exit 0 with 3 passing and page exit 1 with valid 0 and no named code: `bun frontend-plan/replay/r43.mjs` -> exit 0 and contains "1 pass: shared reviewer session"
- [a] [build] planted: digest mutation stays refused at the parent as the planted negative through REVIEW_MOD, gap observed 2026-12-21 as exit 1: `sh scripts/plant-parent.sh scripts/site/review.mjs REVIEW_MOD -- bun frontend-plan/replay/r43.mjs --m mutation-digest --mod REVIEW_MOD` -> exit 1 and contains "1 fail: digest mutation"
- [a] [build] planted: page mutation stays refused at the parent as the planted negative through REVIEW_MOD, gap observed 2026-12-21 as exit 1: `sh scripts/plant-parent.sh scripts/site/review.mjs REVIEW_MOD -- bun frontend-plan/replay/r43.mjs --m mutation-page --mod REVIEW_MOD` -> exit 1 and contains "1 fail: page mutation"
- [a] [build] planted: shared reviewer session refused in both lookup modes as the planted negative through REVIEW_MOD, gap observed 2026-12-21 as digest exit 0 with 3 passing and page exit 1 with valid 0 and no named code: `sh scripts/plant-parent.sh scripts/site/review.mjs REVIEW_MOD -- bun frontend-plan/replay/r43.mjs --mod REVIEW_MOD --store var/agent-tmp/r43-shared-session` -> exit 1 and contains "1 fail: shared reviewer session"
NO-CLAIM: A passing lookup does not prove the page renders identically everywhere.
OUTPUT: session-quorum
ORACLE: frontend-plan/oracles/r43-receipt.md
```

```text
### render-smoke — Pin the render verb and its refusal
type: task priority: 1
labels: mission:frontend, plan:frontend-wave1
depends-on: (none)
existing: (new)
discovered-from: Fable and Astra reviews of 0e3d6d73 and 2a000e4c69
WHAT: (a) Owns frontend-plan/receipts/render-smoke.json: executed render exits and refusal code pinned in the persisted smoke receipt with a consistency predicate. Reads (read-only): scripts/site/render.mjs, scripts/site/check.mjs, scripts/site/fixtures/content.btp.json, the empty-content fixture, the corrupt receipt fixture, and frontend-plan/oracles/render-smoke.md, input set per frontend-plan/oracles/render-smoke.md:1. Width note: one owned output; verb and fixture tokens are read-only replay inputs. The bead diff changes the declared test file tests/cli/site-render.test.ts; the pipeline overlays actual changed test paths onto the parent (src/bead-pipeline.ts:2539-2554), so a declaration alone never satisfies the control. The bead re-renders the committed fixture, replays the checker and the refusal, and writes the receipt with render_exit 0, refusal_exit 3, refusal_code R22_SECTION_NO_ARTIFACT, checker 33 of 33, render_bytes, spec v1 and pinned_by render-smoke. The field check in frontend-plan/replay/smoke-fields.mjs:1 is the one consistency check for the receipt and the corrupt control: it requires all eight fields including the named refusal code, so the pre-bead seven-field receipt fails it and the bead rewrite passes it. The binding replay in frontend-plan/replay/smoke-binding.mjs:1 compares executed render bytes, executed checker counts and the re-executed refusal against the receipt fields with the refusal values untouched and the refusal output path still absent after the run.
paths: frontend-plan/receipts/render-smoke.json tests/cli/site-render.test.ts frontend-plan/replay/smoke-fields.mjs frontend-plan/replay/smoke-binding.mjs
plant-parent: frontend-plan/receipts/render-smoke.json render_exit
WHY: The pipeline bead builds on a verb whose good path and refusal path both replay; pinning both now keeps later failures attributable.
ACCEPTANCE:
- [a] [build] control: the smoke receipt pins all eight executed fields as the regression, gap observed 2026-12-21 as exit 1 on the seven-field receipt: `bun frontend-plan/replay/smoke-fields.mjs frontend-plan/receipts/render-smoke.json` -> exit 0
- [a] [build] Committed fixture renders, unchanged, observed 2026-12-21: `bun scripts/site/render.mjs scripts/site/fixtures/content.btp.json frontend-plan/fixtures/smoke-good.html` -> exit 0 and contains "spec":"v1"
- [a] [build] Rendered page checks clean, unchanged, observed 2026-12-21: `bun scripts/site/check.mjs frontend-plan/fixtures/smoke-good.html` -> exit 0 and contains "passed": 33
- [a] [build] replay: empty content refused with the named code, unchanged, observed 2026-12-21: `bun scripts/site/render.mjs frontend-plan/fixtures/content-empty.json frontend-plan/fixtures/smoke-empty.html` -> exit 3 and contains "R22_SECTION_NO_ARTIFACT"
- [a] [build] replay: marker-carrying corrupt receipt stays refused on its wrong measurements, gap observed 2026-12-21 as exit 1 with checker 7 of 33: `bun frontend-plan/replay/smoke-fields.mjs frontend-plan/fixtures/corrupt-smoke-receipt.json` -> exit 1
- [a] [build] planted: the receipt stays unpinned at the parent as the planted negative through SMOKE_RECEIPT, gap observed 2026-12-21 as exit 1: `sh scripts/plant-parent.sh frontend-plan/receipts/render-smoke.json SMOKE_RECEIPT -- bun frontend-plan/replay/smoke-fields.mjs --env SMOKE_RECEIPT` -> exit 1 and contains "1 fail: smoke receipt"
- [a] [build] replay: executed render bytes and checker totals match the receipt as the binding, replay observed 2026-12-21 as exit 0 with 20033 bytes, 33 of 33 and the refusal path absent: `bun frontend-plan/replay/smoke-binding.mjs` -> exit 0 and contains "1 pass: receipt matches execution bytes=20033 checker=33/33 refusal=3/R22_SECTION_NO_ARTIFACT untouched=true"
NO-CLAIM: A clean smoke does not prove any direction looks good.
OUTPUT: smoke-receipt
ORACLE: frontend-plan/oracles/render-smoke.md
```

```markdown
### story-approval — Seal the story and pin the binding (successor, B04-gated; outside the converter)
type: task priority: 1
labels: mission:frontend, plan:frontend-successor
depends-on: (none)
existing: (new)
discovered-from: Fable and Astra reviews of 0e3d6d73 and 2a000e4c69
WHAT: (a) Owns frontend-plan/fixtures/approval-valid.json: the gate-open proof pairing owner Joshua, decision yes, a parseable date and both seal digests. Reads (read-only): frontend-plan/story/story-seal.sha256 and the sealed story, the non-yes and mismatched fixtures, and frontend-plan/oracles/story-approval.md, input set per frontend-plan/oracles/story-approval.md:1. Width note: one owned proof file; seal, fixture and oracle tokens are read-only replay inputs. The one inline node predicate below is the single gate for the recorded path, the gate-open proof fixture, and both controls: owner Joshua, decision yes, parseable date, exactly the two seal digests with basename-consistent keys. A missing or unreadable file prints APPROVAL_MISSING, any other refusal prints its named code, every refusal carries a `1 fail` prefix and the match prints APPROVAL_RECORDED with a `1 pass` prefix. The proof fixture frontend-plan/fixtures/approval-valid.json:1 is test data that exercises the gate-open path: it is committed as a passing control (blob 30d39a8 at this revision and its parent) and never as a recorded owner approval, so no recorded owner approval is committed anywhere here and the planted missing-input box below stays separate from the B04-delivery note. The B04 slot file frontend-plan/story/approval.json exists empty until B04 delivery (Board #202292); an empty slot reads as APPROVAL_MISSING, never as approval, so the gate stays closed. The owner yes arrives only through hold B04 (Board #202292) as frontend-plan/story/approval.json; the human-gate box below stays closed until then and the B04-delivery note below runs when that file lands.
WHY: Direction work starts from a spine Joshua approved; the seal makes approval tamper-evident and re-issues on story change.
ACCEPTANCE:
- [a] [build] Seal replays on the pinned commit, unchanged, observed 2026-12-21: `sha256sum -c frontend-plan/story/story-seal.sha256` -> exit 0 and contains "OK"
- [a] [build] Defective digests fail the binding, unchanged, observed 2026-12-21: `sha256sum -c frontend-plan/fixtures/defective-seal.sha256` -> exit 1 and contains "FAILED"
- [a] [build] control: the gate opens on the proof fixture as the passing control, observed 2026-12-21: `node -e 'const fs=require("fs");const path=require("path");const dir="frontend-plan/story";const rel=process.argv[1];const out=(code,detail)=>{console.log((code==="APPROVAL_RECORDED"?"1 pass: ":"1 fail: ")+code+" "+detail);process.exit(code==="APPROVAL_RECORDED"?0:1);};let seal;try{seal=fs.readFileSync(dir+"/story-seal.sha256","utf8");}catch(e){out("APPROVAL_MISSING","seal unreadable: "+e.message);}const exp={};for(const l of seal.trim().split("\n")){const m=l.match(/^([0-9a-f]{64})\s+(.+)$/);if(m)exp[path.basename(m[2])]=m[1];}let a;try{a=JSON.parse(fs.readFileSync(rel,"utf8"));}catch(e){out("APPROVAL_MISSING","no approval at "+rel);}if(a.owner!=="Joshua"){out("APPROVAL_BAD_OWNER","owner must be Joshua");}if(a.decision!=="yes"){out("APPROVAL_NOT_YES","decision must be yes");}if(typeof a.date!=="string"||isNaN(Date.parse(a.date))){out("APPROVAL_BAD_DATE","date must parse");}const got=(a.story&&typeof a.story==="object")?a.story:{};const keys=Object.keys(exp);const ok=keys.length===2&&Object.keys(got).length===2&&keys.every(k=>got[k]===exp[k])&&Object.keys(got).every(k=>exp[k]!==undefined);if(!ok){out("DIGEST_MISMATCH","story digests must equal the seal");}out("APPROVAL_RECORDED","owner yes binds both seal digests");' -- frontend-plan/fixtures/approval-valid.json` -> exit 0 and contains "APPROVAL_RECORDED"
- [a] [build] control: extra top-level keys accepted on the proof fixture as the constructor-tolerance control, observed 2026-12-21: `node -e 'const fs=require("fs");const path=require("path");const dir="frontend-plan/story";const rel=process.argv[1];const out=(code,detail)=>{console.log((code==="APPROVAL_RECORDED"?"1 pass: ":"1 fail: ")+code+" "+detail);process.exit(code==="APPROVAL_RECORDED"?0:1);};let seal;try{seal=fs.readFileSync(dir+"/story-seal.sha256","utf8");}catch(e){out("APPROVAL_MISSING","seal unreadable: "+e.message);}const exp={};for(const l of seal.trim().split("\n")){const m=l.match(/^([0-9a-f]{64})\s+(.+)$/);if(m)exp[path.basename(m[2])]=m[1];}let a;try{a=JSON.parse(fs.readFileSync(rel,"utf8"));}catch(e){out("APPROVAL_MISSING","no approval at "+rel);}if(a.owner!=="Joshua"){out("APPROVAL_BAD_OWNER","owner must be Joshua");}if(a.decision!=="yes"){out("APPROVAL_NOT_YES","decision must be yes");}if(typeof a.date!=="string"||isNaN(Date.parse(a.date))){out("APPROVAL_BAD_DATE","date must parse");}const got=(a.story&&typeof a.story==="object")?a.story:{};const keys=Object.keys(exp);const ok=keys.length===2&&Object.keys(got).length===2&&keys.every(k=>got[k]===exp[k])&&Object.keys(got).every(k=>exp[k]!==undefined);if(!ok){out("DIGEST_MISMATCH","story digests must equal the seal");}out("APPROVAL_RECORDED","owner yes binds both seal digests");' -- frontend-plan/fixtures/approval-extra-top.json` -> exit 0 and contains "APPROVAL_RECORDED"
- [a] [build] control: non-yes approval refused with the named code, unchanged, observed 2026-12-21: `node -e 'const fs=require("fs");const path=require("path");const dir="frontend-plan/story";const rel=process.argv[1];const out=(code,detail)=>{console.log((code==="APPROVAL_RECORDED"?"1 pass: ":"1 fail: ")+code+" "+detail);process.exit(code==="APPROVAL_RECORDED"?0:1);};let seal;try{seal=fs.readFileSync(dir+"/story-seal.sha256","utf8");}catch(e){out("APPROVAL_MISSING","seal unreadable: "+e.message);}const exp={};for(const l of seal.trim().split("\n")){const m=l.match(/^([0-9a-f]{64})\s+(.+)$/);if(m)exp[path.basename(m[2])]=m[1];}let a;try{a=JSON.parse(fs.readFileSync(rel,"utf8"));}catch(e){out("APPROVAL_MISSING","no approval at "+rel);}if(a.owner!=="Joshua"){out("APPROVAL_BAD_OWNER","owner must be Joshua");}if(a.decision!=="yes"){out("APPROVAL_NOT_YES","decision must be yes");}if(typeof a.date!=="string"||isNaN(Date.parse(a.date))){out("APPROVAL_BAD_DATE","date must parse");}const got=(a.story&&typeof a.story==="object")?a.story:{};const keys=Object.keys(exp);const ok=keys.length===2&&Object.keys(got).length===2&&keys.every(k=>got[k]===exp[k])&&Object.keys(got).every(k=>exp[k]!==undefined);if(!ok){out("DIGEST_MISMATCH","story digests must equal the seal");}out("APPROVAL_RECORDED","owner yes binds both seal digests");' -- frontend-plan/fixtures/approval-non-yes.json` -> exit 1 and contains "APPROVAL_NOT_YES"
- [a] [build] control: mismatched approval refused with the named code, unchanged, observed 2026-12-21: `node -e 'const fs=require("fs");const path=require("path");const dir="frontend-plan/story";const rel=process.argv[1];const out=(code,detail)=>{console.log((code==="APPROVAL_RECORDED"?"1 pass: ":"1 fail: ")+code+" "+detail);process.exit(code==="APPROVAL_RECORDED"?0:1);};let seal;try{seal=fs.readFileSync(dir+"/story-seal.sha256","utf8");}catch(e){out("APPROVAL_MISSING","seal unreadable: "+e.message);}const exp={};for(const l of seal.trim().split("\n")){const m=l.match(/^([0-9a-f]{64})\s+(.+)$/);if(m)exp[path.basename(m[2])]=m[1];}let a;try{a=JSON.parse(fs.readFileSync(rel,"utf8"));}catch(e){out("APPROVAL_MISSING","no approval at "+rel);}if(a.owner!=="Joshua"){out("APPROVAL_BAD_OWNER","owner must be Joshua");}if(a.decision!=="yes"){out("APPROVAL_NOT_YES","decision must be yes");}if(typeof a.date!=="string"||isNaN(Date.parse(a.date))){out("APPROVAL_BAD_DATE","date must parse");}const got=(a.story&&typeof a.story==="object")?a.story:{};const keys=Object.keys(exp);const ok=keys.length===2&&Object.keys(got).length===2&&keys.every(k=>got[k]===exp[k])&&Object.keys(got).every(k=>exp[k]!==undefined);if(!ok){out("DIGEST_MISMATCH","story digests must equal the seal");}out("APPROVAL_RECORDED","owner yes binds both seal digests");' -- frontend-plan/fixtures/approval-mismatched.json` -> exit 1 and contains "DIGEST_MISMATCH"
- [a] [build] planted: missing input refused with the named code at the parent as the planted negative through STORY_APPROVAL, gap observed 2026-12-21 as exit 1: `sh scripts/plant-parent.sh frontend-plan/story/approval.json STORY_APPROVAL -- node -e 'const fs=require("fs");const path=require("path");const dir="frontend-plan/story";const rel=process.env.STORY_APPROVAL;const out=(code,detail)=>{console.log((code==="APPROVAL_RECORDED"?"1 pass: ":"1 fail: ")+code+" "+detail);process.exit(code==="APPROVAL_RECORDED"?0:1);};let seal;try{seal=fs.readFileSync(dir+"/story-seal.sha256","utf8");}catch(e){out("APPROVAL_MISSING","seal unreadable: "+e.message);}const exp={};for(const l of seal.trim().split("\n")){const m=l.match(/^([0-9a-f]{64})\s+(.+)$/);if(m)exp[path.basename(m[2])]=m[1];}let a;try{a=JSON.parse(fs.readFileSync(rel,"utf8"));}catch(e){out("APPROVAL_MISSING","no approval at "+rel);}if(a.owner!=="Joshua"){out("APPROVAL_BAD_OWNER","owner must be Joshua");}if(a.decision!=="yes"){out("APPROVAL_NOT_YES","decision must be yes");}if(typeof a.date!=="string"||isNaN(Date.parse(a.date))){out("APPROVAL_BAD_DATE","date must parse");}const got=(a.story&&typeof a.story==="object")?a.story:{};const keys=Object.keys(exp);const ok=keys.length===2&&Object.keys(got).length===2&&keys.every(k=>got[k]===exp[k])&&Object.keys(got).every(k=>exp[k]!==undefined);if(!ok){out("DIGEST_MISMATCH","story digests must equal the seal");}out("APPROVAL_RECORDED","owner yes binds both seal digests");'` -> exit 1 and contains "APPROVAL_MISSING"
- [a] [build] control: the recorded approval stays closed until B04 as the human gate, bound to the B04 approval file frontend-plan/story/approval.json, replay observed 2026-12-21: `node -e 'const fs=require("fs");const path=require("path");const dir="frontend-plan/story";const rel=process.argv[1];const out=(code,detail)=>{console.log((code==="APPROVAL_RECORDED"?"1 pass: ":"1 fail: ")+code+" "+detail);process.exit(code==="APPROVAL_RECORDED"?0:1);};let seal;try{seal=fs.readFileSync(dir+"/story-seal.sha256","utf8");}catch(e){out("APPROVAL_MISSING","seal unreadable: "+e.message);}const exp={};for(const l of seal.trim().split("\n")){const m=l.match(/^([0-9a-f]{64})\s+(.+)$/);if(m)exp[path.basename(m[2])]=m[1];}let a;try{a=JSON.parse(fs.readFileSync(rel,"utf8"));}catch(e){out("APPROVAL_MISSING","no approval at "+rel);}if(a.owner!=="Joshua"){out("APPROVAL_BAD_OWNER","owner must be Joshua");}if(a.decision!=="yes"){out("APPROVAL_NOT_YES","decision must be yes");}if(typeof a.date!=="string"||isNaN(Date.parse(a.date))){out("APPROVAL_BAD_DATE","date must parse");}const got=(a.story&&typeof a.story==="object")?a.story:{};const keys=Object.keys(exp);const ok=keys.length===2&&Object.keys(got).length===2&&keys.every(k=>got[k]===exp[k])&&Object.keys(got).every(k=>exp[k]!==undefined);if(!ok){out("DIGEST_MISMATCH","story digests must equal the seal");}out("APPROVAL_RECORDED","owner yes binds both seal digests");' -- frontend-plan/story/approval.json` -> exit 1 and contains "APPROVAL_MISSING"
- [a] [build] control: absent path refused as missing, distinct from the empty slot, observed 2026-12-21: `node -e 'const fs=require("fs");const path=require("path");const dir="frontend-plan/story";const rel=["frontend-plan/story/approval-absent","json"].join(".");const out=(code,detail)=>{console.log((code==="APPROVAL_RECORDED"?"1 pass: ":"1 fail: ")+code+" "+detail);process.exit(code==="APPROVAL_RECORDED"?0:1);};let seal;try{seal=fs.readFileSync(dir+"/story-seal.sha256","utf8");}catch(e){out("APPROVAL_MISSING","seal unreadable: "+e.message);}const exp={};for(const l of seal.trim().split("\n")){const m=l.match(/^([0-9a-f]{64})\s+(.+)$/);if(m)exp[path.basename(m[2])]=m[1];}let a;try{a=JSON.parse(fs.readFileSync(rel,"utf8"));}catch(e){out("APPROVAL_MISSING","no approval at "+rel);}if(a.owner!=="Joshua"){out("APPROVAL_BAD_OWNER","owner must be Joshua");}if(a.decision!=="yes"){out("APPROVAL_NOT_YES","decision must be yes");}if(typeof a.date!=="string"||isNaN(Date.parse(a.date))){out("APPROVAL_BAD_DATE","date must parse");}const got=(a.story&&typeof a.story==="object")?a.story:{};const keys=Object.keys(exp);const ok=keys.length===2&&Object.keys(got).length===2&&keys.every(k=>got[k]===exp[k])&&Object.keys(got).every(k=>exp[k]!==undefined);if(!ok){out("DIGEST_MISMATCH","story digests must equal the seal");}out("APPROVAL_RECORDED","owner yes binds both seal digests");'` -> exit 1 and contains "APPROVAL_MISSING"
B04 delivery: the recorded yes opens the gate at delivery and the same predicate replays over frontend-plan/story/approval.json when it lands through B04 (Board #202292); until then the human-gate box above records the closed gate.
NO-CLAIM: A replaying seal does not prove the story is good; the owner yes judges that through B04.
OUTPUT: story-seal, approval-gate
ORACLE: frontend-plan/oracles/story-approval.md
```

## Tests

| what | why | how | gate | kill |
|---|---|---|---|---|
| kickoff headings plus Tests table | the plan enters the gate | `omp-kit planning kickoff check --file FRONTEND_PLAN.md --json` | G1 | drop the End state diagram |
| frontend mission scores | the override selects the frontend plan | `OMP_KIT_PLAN_CONFIG=frontend-plan/frontend-plan.toml omp-kit planning score --repo . --json` | G1 | point the override at ROADMAP |
| converter parses two units | the plan converts | `omp-kit planning convert --plan FRONTEND_PLAN.md --mission frontend --dry-run --db <fresh-dir> --json` | G1 | remove one OUTPUT line |
| denominator math reproduces | admission counts from rows, not lines | `node count_library.mjs` in working tree and on archive export | G1 | plant a duplicate frontier ID |
| render verb pins both exits | good path and refusal replay | `bun scripts/site/render.mjs` over content and empty fixtures | G2 | swap the empty fixture for content |
| checker passes the rendered page | markup rules hold | `bun scripts/site/check.mjs` over the rendered page, 33 of 33 | G2 | drop one accent phrase |
| session quorum binds digests | authorship without identity bytes | `bun scripts/site/review.mjs show` digest and page modes | G2 | reuse the author session |
| seal replays for the successor gate | the story gate inherits a bound seal | `sha256sum -c` over seal and defective seal | G2 | zero one digest |
| non-author review per bead | the author judges zero boxes | reviewer seat recorded in hold ledger | G3 | author closes own bead |
| rights exclusion holds | reference rows stay out of public output | licence audit in eligibility wave | G3 | ship one CC-BY-NC row |
| two-machine parity | bytes match across machines | identity-free pages plus digest compare | G3 | render with seat string |
| hold enforcement | zero bead moves under an uncleared hold in its stage | B03 gates conversion; each hold gates its stage | G3 | dispatch under hold |
| positional render compatibility | the reference contract holds per slot | preset bead renders each slot at 390 and 1440 | G3 | skip the 390 width |

## Hold and disposition ledger

| Hold | Scope | Approver | Question | Recommendation | Default | Delivery | Date |
|---|---|---|---|---|---|---|---|
| B01 | admission, dispatch, publish of library waves | Board #202292 | does the 1,233-ID denominator clear rights | wave-1 converts and closes first; admission waits for the audit manifest | hold | audit manifest | 2026-12-22 |
| B02 | raster-gated admission plus capture tooling | Joshua | Browserbase or pinned software raster | wave-1 converts without capture; gated rows wait for the raster oracle decision | hold | raster image plus replay | 2026-12-23 |
| B03 | conversion | reviewers | does this revision answer every objection | convert after fresh Fable plus Astra pass; the only hold that blocks conversion | hold | review record | 2026-12-23 |
| B04 | successor direction waves plus the recorded yes | Joshua | yes to the sealed spine | the wave-1 gate bead converts and lands first; the yes lands as frontend-plan/story/approval.json with owner Joshua, decision yes, parseable date and both seal digests | hold | approval record | 2026-12-24 |
| B05 | publish | BTP owner plus Cloudflare custodian | private preview receipts then public route | preview first, public after both receipts; no default D1 publication | hold | preview plus route receipts | 2026-12-26 |
| B06 | dates and schedule | RetroOperator | rate-backed schedule | wave-1 dates stand; replan from measured rate on miss | hold | posted dates | 2026-12-28 |

Disposition: each hold lifts through its delivery row with a dated decision; zero hold lifts by silence.

## Open items (not run because of the fleet pause)

- Fresh Fable and Astra review rounds on this revision; convergence claimed after both pass.
- planning score for the frontend mission runs through the retained committed override before and after landing; the bare command still selects the companion record of mission plan.
- Zero conversion, admission, conversion apply, bead creation, push, or land performed.

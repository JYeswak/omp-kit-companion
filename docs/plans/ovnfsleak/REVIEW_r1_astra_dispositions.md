# OVNFSLEAK1 — R1–R3 review dispositions

2026-12-21. Astra reviewed revision 1 SHA-256 `e3da7d08ab4e55cb31b04f8d4fd33f54a69a61cd2f7648cf8814f165646ac060`: [objections, not ready](REVIEW_r1_astra.md). This is the revision 2 editorial disposition, not a second non-author verdict. File references below bind the revised plan SHA recorded under Checks.

| Finding | Disposition and revised evidence |
|---|---|
| Astra 1 — immediate cleanup, five sessions | Accepted. [Plan:16](PLAN_OVNFSLEAK_v1.md#L16), [Plan:70](PLAN_OVNFSLEAK_v1.md#L70), [Plan:138–150](PLAN_OVNFSLEAK_v1.md#L138-L150), and [Kickoff:9–11,21–26](KICKOFF.md#L9-L26) separate deletion predicates from exactly five overlapping sessions per proof repo. No proof-to-remove edge. |
| Astra 2 — DAG contracts | Accepted. [Plan:225–373](PLAN_OVNFSLEAK_v1.md#L225-L373) carries 18 explicit producer/output contracts, including preservation to exit, census to legacy and shutdown to proof. [Owner control:198–199](PLAN_OVNFSLEAK_v1.md#L198-L199) uses stamp/cap readback without census. |
| Astra 3 — ownership and write scope | Accepted. [Plan:182–373](PLAN_OVNFSLEAK_v1.md#L182-L373) names shared-path order, atomic registration/service/model exceptions, CLI and chief sites, test selectors, external install owner, and release-fragment slots; by rule new fragment names resolve to actual bead IDs at allocation. [Plan:88–99](PLAN_OVNFSLEAK_v1.md#L88-L99) assigns Studio operator action and rollback. |
| Astra 4 — data, owner and same-instance safety | Accepted. [Plan:48–52](PLAN_OVNFSLEAK_v1.md#L48-L52) binds owner, fresh content and both daemon predicates to the original instance, and verifies restoration at the default base with divergent HEAD, untracked/binary and conflicting-ref controls. [T3–T4:135–136](PLAN_OVNFSLEAK_v1.md#L135-L136) kill the relevant plants; [evidence:15](evidence-20261221.json#L15) pins 946 missing timestamps. |
| Astra 5 — CI and Lean model | Accepted. [Plan:145–155](PLAN_OVNFSLEAK_v1.md#L145-L155) lists explicit G1 files and G2 Lake + differential commands; [Plan:309–327](PLAN_OVNFSLEAK_v1.md#L309-L327) gives the model item exact Lean, Lake, schema, CI and differential paths, named controls/plants and model handoff. |
| Astra 6 — actual shutdown and exclusive assignment | Accepted. [Plan:60](PLAN_OVNFSLEAK_v1.md#L60), [Plan:246–264](PLAN_OVNFSLEAK_v1.md#L246-L264) and [Plan:288–306](PLAN_OVNFSLEAK_v1.md#L288-L306): exit-cleanup produces the callable contract; TealPuma has all three production paths and the lifecycle test. Parent witness is `fleetGuard`, linked to `extensions/fleet-guard.ts:428,556–566` and `src/fleet-guard/seat-end.ts:63`, not a label write. |
| Astra 7 — immediate proof, installed scope and negative oracle | Accepted. [Plan:70,138](PLAN_OVNFSLEAK_v1.md#L70), [T6:138](PLAN_OVNFSLEAK_v1.md#L138), and [Plan:331–351](PLAN_OVNFSLEAK_v1.md#L331-L351) bind a barrier, controlled expiry, individually reachable sentinel OIDs and an identical-fixture named orphan negative. Amend `ompkit-0yvlh3`, extending `0ba6ea7879`; installed receipts cover companion, CFS and SLG. |
| Astra 8 — test boundaries and recovery | Accepted. [Plan:52,106–143](PLAN_OVNFSLEAK_v1.md#L106-L143) sets the growth and loss oracle, F5/F10 recovery, literal boundaries and the causal-plant contract. [Plan:50,135](PLAN_OVNFSLEAK_v1.md#L50-L52) separates zero-worktree delta from unreachable HEAD; [Plan:215–221](PLAN_OVNFSLEAK_v1.md#L215-L221) maps to exact control/plant selectors. |
| Astra 9 — evidence and skill coverage | Accepted with evidence boundaries. [Plan:9–14](PLAN_OVNFSLEAK_v1.md#L9-L14), [evidence:11](evidence-20261221.json#L11) and [evidence:86–91](evidence-20261221.json#L86-L91) distinguish 1,631 dirty, 929 unmatched session IDs and non-evidence of owner death. [Plan:166–172](PLAN_OVNFSLEAK_v1.md#L166-L172) gives the portable verified four-finding receipt pair; narrowed technique-specific Lean/fuzz/mutation inquiries have named owners/deadlines, not fabricated completed reviews. [Skills:3](skills.json#L3) pins current bytes and [Skills:710–859](skills.json#L710-L859) illustrates section-specific proofs/exclusions; all 80 chosen items have dispositions. No undefined R5 label. |
| Astra 10 — operations and success evidence | Accepted. R2 mapped stations, dependencies, install/readback, rollback, live sweep receipts, ownership and successor separately from fixture evidence. Its timed service-rate claim is superseded by R2 finding 9 below. |
| GapGrill 1 — custody stock and retention | Accepted. [Plan:72–80](PLAN_OVNFSLEAK_v1.md#L72-L80) makes measured byte/volume accounting, held reservations, pre-Phase-1 cap and physical archive floor explicit, and gives patch-equivalence or exact accepted closure plus eligible archive/retirement and offsite retrieval. [T3:135](PLAN_OVNFSLEAK_v1.md#L135), [T8:140](PLAN_OVNFSLEAK_v1.md#L140) exercise retirement and capacity boundaries. |
| GapGrill 2 — absolute executable/non-kit creation path | Accepted. [Plan:56–58](PLAN_OVNFSLEAK_v1.md#L56-L58) distinguishes the DCGCHECKOUT1 replacement feedback from actual managed-store authority at the broker and OS principal boundary. [T1:133](PLAN_OVNFSLEAK_v1.md#L133) and [Plan:192–199](PLAN_OVNFSLEAK_v1.md#L192-L199) cover absolute binary and stock-shell probes and the one-variable authority plant. External unenrolled stores are excluded, not counted as managed enforcement. |

## Checks tied to revision 2

- `omp-kit planning skills --plan docs/plans/ovnfsleak/PLAN_OVNFSLEAK_v1.md --refresh --json`, rc 0; 14 sections, 80 items dispositioned (63 covered, 17 exclusions). Final dry-run skill findings: 0.
- `omp-kit planning convert --plan docs/plans/ovnfsleak/PLAN_OVNFSLEAK_v1.md --mission ovnfsleak --dry-run --db "$OWNED_SCRATCH/db3" --json`, rc 0, `CLEAN`: nine executable items, one epic, 18 dependency edges, zero cycles, zero tracker lint, zero item/parse/dependency/creation findings, citations `PASS` (2/2), enforcers `PASS`, zero skill findings. Dry-run creates synthetic records in scratch; actual use of `existing: ompkit-0yvlh3` is an amendment, not a duplicate. Source receipt JSON SHA-256 `d2ed404a99f44565e3c124845f27906868742cf801005e04a05331512bbbd521`.
- `omp-kit planning kickoff check --file docs/plans/ovnfsleak/KICKOFF.md --json`, rc 0/`PASS`, all four headings present.
- Native station analyzer reports `NOT_MEASURED` (0 local pipeline terminal receipts). The observed historical checkout-service close rate in §1 is not a measured native conveyor close rate. No code acceptance commands, installed proof, live cleanup or native admission ran here. Fresh non-author revision 2 review targets the SHA below.

| Artifact | SHA-256 |
|---|---|
| `PLAN_OVNFSLEAK_v1.md` | `3dc22d417bfda4bca109f2dbfecd02db271eeb6711a11004e979f6d451f7eed0` |
| `KICKOFF.md` | `6860aa8b76197757af637e93e520360cfd4b20c712a23ca489ebfee47fce6406` |
| `skills.json` | `9c4bd9b99c2bf84f375730d444b7de0be8aac8b50139feed03c16afe38ca3c2f` |
| `evidence-20261221.json` | `b1b1fce219ef53dbd4d76a964eb09626df1d76dfe412d3b0fe7ada4974bfe8c7` |

## R2 Astra objections — revision 3 dispositions

Astra reviewed R2 plan SHA-256 `3dc22d417bfda4bca109f2dbfecd02db271eeb6711a11004e979f6d451f7eed0`. The nine findings below are addressed in R3; this record is the editor's disposition, not independent approval of R3.

| R2 finding | Disposition and revised evidence |
|---|---|
| 1. Existing `in_review` umbrella cannot be amended by append | Accepted. [Reconciliation](PLAN_OVNFSLEAK_v1.md#L214-L218) preserves `ompkit-0yvlh3` and its audit history, replaces the field via an authorized compare-and-update before admission, and makes the 12 lines in the [leak-soak fence](PLAN_OVNFSLEAK_v1.md#L369-L399) the exact replacement text. Carries [a] inventory, [b] forced cleanup and WIP retirement, [d] live cleanup and fast clean land; replaces [c]'s timing with immediate five-session proof. Dry-run materialization matched all 12 acceptance lines exactly. Live reconciliation, apply and admission were not run. |
| 2. Preservation can miss ignored-only, whitespace-sensitive or non-HEAD work | Accepted. [I1/I3](PLAN_OVNFSLEAK_v1.md#L58-L60) inventory private trees and commit roots independently of `ovnfs diff`, distinguish policy-listed reproducible caches, and use exact reachability or byte-exact preimage/postimage equivalence rather than `git cherry` alone. Unverifiable content retains custody. T3 exercises all three missed-work specimens; retention uses the same rule. |
| 3. Broker cutover has unmigrated clients and unsafe disposal | Accepted. [Managed client migration](PLAN_OVNFSLEAK_v1.md#L70-L74) assigns pipeline, landing, list/diff/seal/reopen, name-only disposal and cancellation to the broker/settlement routes, with both daemon predicates. The exit-cleanup write set includes `src/ovnfs-checkouts.ts` and `src/seat-job.ts`. Restricted pipeline/cancel/land controls precede ACL cutover; TealPuma keeps the exclusive shutdown scope. |
| 4. G1 can activate before its fixtures exist | Accepted. [Critical path](PLAN_OVNFSLEAK_v1.md#L111) makes the legacy build fixture, and transitively census and reaper, prerequisites of model/CI activation. The legacy live audit is on existing umbrella [d] after release; S5 cleanup does not depend on [c] or on the proof verdict. |
| 5. No-reap mutant necessarily affects count checks, and old shell oracle is omitted | Accepted. [T6](PLAN_OVNFSLEAK_v1.md#L84) freezes one matched baseline; `ORPHANED_UNLANDED` is primary, with total, orphan and growth each +1 and unrelated checks unchanged. Both SOAK1 files are in scope at the new pin `0ba6ea7879d3b216848da355b066751e244123c8`; the plan checks the fresh parent contains it, and extends the existing shell oracle rather than leaving its two-orphan assertion. Installed planning versions observed: kit `0.2.225`, ovnfs `v0.13.2`. |
| 6. Service assets were not tied to released installation | Accepted. [S0](PLAN_OVNFSLEAK_v1.md#L103-L115) and reaper-service scope own release payload/reference closure for both installers and plists, standalone package control, staged provision/enroll/cutover, credential revocation and ACL rollback. Live [d] requires the released artifact and installed service readback, not source-path success. |
| 7. Verified technique briefs missing before design freeze | Accepted. [Research dispositions](PLAN_OVNFSLEAK_v1.md#L192-L204), [formal invariants](PLAN_OVNFSLEAK_v1.md#L173-L181) and T3/T7/T9 integrate the verified pair under `$HOME/.local/state/omp-kit/research/omp-kit/`: `2026-12-21-FoggyTower-ovnfsleak-techniques.json` and `2026-12-21-FoggyTower-ovnfsleak-techniques-verifier.json`. They specify 10,000 differential traces, zero unfinished Lean proofs, explicit crash-state enumeration and atomic publication, nine planted defects and changed-line mutation filtering. Rust typestate is a design analogy, not a shipped language feature. |
| 8. Native test table not detected | Accepted. [Tests](PLAN_OVNFSLEAK_v1.md#tests) uses the exact `## Tests` heading and five native columns, retaining T1–T11. Native check returned `tests.overall=PASS`, `tests.code=TESTS_OK`, 11 rows. |
| 9. 25-minute service claim lacks a receipt | Accepted. [Baseline](PLAN_OVNFSLEAK_v1.md#L11-L17) and F9 remove the 25-minute/0-per-hour claim from R2 and report zero-removal records, two permission-parked rows and unknown elapsed service run. Capacity remains an at-run measured gate with the frozen floor and ceiling formulas; no untied later census or disk totals are promoted to plan evidence. |

### R3 checks

- `omp-kit planning convert --plan docs/plans/ovnfsleak/PLAN_OVNFSLEAK_v1.md --mission ovnfsleak --dry-run --db <fresh-isolated-dir> --json`: rc 0, `CLEAN`; 9 items + epic, 22 edges, 0 cycles, 0 citation, enforcer, skill, item, dependency or native lint findings. Isolated acceptance readback equaled the canonical 12-line fence; native scratch retired (`deleted:true`).
- `omp-kit planning kickoff check --file <PLAN-or-KICKOFF> --json`: PLAN overall `PASS`, tests `PASS` / `TESTS_OK` (11); KICKOFF overall `PASS`, all four kickoff sections present. The separate kickoff brief does not duplicate the Tests table and reports `TESTS_TABLE_MISSING` only for that secondary diagnostic.
- `omp-kit planning skills --plan docs/plans/ovnfsleak/PLAN_OVNFSLEAK_v1.md --refresh --json`: rc 0, 17 sections. Final revision rebound to 102 dispositions (77 covered, 25 reasoned exclusions) and no `SKILL_*` findings.
- No live deployment, cleanup, tracker write, apply/admit, commit or push. The installed proof, ACL cutover and original-bead reconciliation remain execution criteria, not claims of delivery.

| Artifact | R3 SHA-256 |
|---|---|
| `PLAN_OVNFSLEAK_v1.md` | `56b4cec7c8f6fcfea0afde34262a8d6d8cd558d3d50b89c2c0f55be34eff36a4` |
| `KICKOFF.md` | `40231cec157ceca83421c9fe09aa82c343eaf26f19c672347dadc21046a9b1dd` |
| `skills.json` | `bd4d13455c25f0dabd14e76568ead8ae22531fe9c309de2a0000d074596e2935` |
| Technique brief | `0eb5d23f705fc9d4b9a1563fe0574acdaeeea048aba3febb66aa2d0b24d1d6db` |
| Technique verifier | `e4a3d6702e9e3ee0af8d3a8c2bc89ee90b24297659532370a6f398e32aff0da1` |

## R3 Astra objections — revision 4 dispositions

Astra reviewed plan `56b4cec7c8f6fcfea0afde34262a8d6d8cd558d3d50b89c2c0f55be34eff36a4` and confirmed R2 findings 3, 4, 6, 7, 8 and 9 resolved. R4 addresses the seven remaining/new objections below. This is the editor's disposition, not a signed review.

| R3 finding | R4 disposition |
|---|---|
| 1. Acceptance-only amendment leaves stale prose and fails conveyor admission | Accepted. [Plan §11](PLAN_OVNFSLEAK_v1.md#11-converter-items) gives the existing owner one timestamp-guarded description/acceptance/status update with claimant handoff and transition comment. The active description takes the converter's owned paths and scoped `plant-parent:`; prior wording/receipts stay in linked history. Mirrored actual `ompkit-0yvlh3` declined acceptance-only with `no plant-parent line`. The combined projection showed `open`, four owned paths, no uncovered paths, zero box-lint refusals or legacy boxes and conveyor `ok=true`. This exercised the native readback/checker, not a live status transition or full graph admission. |
| 2. Recorded reviewer cannot self-admit | Accepted. [Plan §11](PLAN_OVNFSLEAK_v1.md#11-converter-items) binds original completed review evidence to the reviewed bytes before apply/admit; `$ADMITTER` is the actual seat and neither the author nor reviewer. A reviewer acting as admitter is a negative, not a workaround. |
| 3. Umbrella acceptance repeated producer witnesses | Accepted. The first control in [leak-soak](PLAN_OVNFSLEAK_v1.md#L371-L401) is the changed qualifying shell test over the SOAK1 entrypoint; overlay against the exact parent expects completed receipts with unsupported content, not argument, setup or process failure. Each planted witness exercises the new SOAK1 comparison or inventory, forced-exit or live receipt auditor. Producer G1 commands remain on producer items. |
| 4. Land without `--apply` does not publish | Accepted. [S2](PLAN_OVNFSLEAK_v1.md#L102) and [live [d]](PLAN_OVNFSLEAK_v1.md#L206) use approved `omp-kit land --exact-parent "$CANDIDATE" --apply --yes --json`. The live auditor binds its publication receipt to main tip/parent, checkout instance and WIP ref retirement; plan-only output is rejected. |
| 5. Staged-only Git object can escape worktree inventory | Accepted. [I3](PLAN_OVNFSLEAK_v1.md#L58), T3 and the preserve item separately capture the index, modes/stages/flags and referenced object bytes; restore independently and include index freshness before disposal. The specimen stages unique bytes then restores the worktree to base; omitting the staged object is a custody failure. Unsupported or unverifiable index state retains the checkout. |
| 6. Shell proof can skip and still exit zero | Accepted. [T6/G3](PLAN_OVNFSLEAK_v1.md#tests) requires `--qualify`, real isolated daemon preflight, two present and parseable five-worker receipts and the paired oracle. Missing ovnfs, SKIP output and each missing receipt fail qualification. Optional skips do not qualify. |
| 7. Dirty orphan behavior misreported | Accepted. [Pinned baseline](PLAN_OVNFSLEAK_v1.md#L44) distinguishes eligibility of confirmed idle dirty orphans from the verified nonempty-patch requirement in the apply path. |

### R4 checks

- Native dry-run: rc 0 `CLEAN`, 9 items + epic, 22 edges, no cycles, citation, enforcer, skill, item, dependency or native lint findings.
- Native kickoff: PLAN overall `PASS`, `TESTS_OK` / 11 rows; KICKOFF overall `PASS`, four sections present. The KICKOFF brief does not duplicate the plan's Tests table.
- Final skill refresh: rc 0; 17 sections, 103 dispositions (79 covered, 24 reasoned exclusions), no `SKILL_*` findings.
- Only isolated dry-run databases and mirrored variants were written. No live tracker change, publication, signed admission, commit or push. The full existing-ID graph rehearsal and live apply/admit remain gated by actual independent review and transition authority.

| Artifact | R4 SHA-256 |
|---|---|
| `PLAN_OVNFSLEAK_v1.md` | `0369042a6b553676bfc5c8dc3c507ecbce2b5487f039f576ca66856183d9f6e2` |
| `KICKOFF.md` | `9e7d517b407121c1de31973263b3675d003438c4b29e6d53566416cc015b43c6` |
| `skills.json` | `9454f78fec2f41dea685ec08af9235788acedbb654437103f1b954f96f9ad7dd` |

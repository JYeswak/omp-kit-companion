---
status: current
---

# Plan requirements register (PLANREG1, `ompkit-0ckbe.16`)

Every open question in `PLAN_TO_PORT_OMP_KIT_TO_RUST.md` (question table at
`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:35-60`, 20 rows) and every open shape named by the
bead — the stale-epoch refusal shape (`§4.7.1`), the proven quiescence bar (`§4.7.4`,
`EXISTING_CONVEYOR_STRUCTURE.md:811` open questions), and the tick/event ordering
surface (`EXISTING_CONVEYOR_STRUCTURE.md:68-85,151,221-223`; `CONFORMANCE.md:78`) —
carries one stable id and exactly one disposition below. The drafting-history gate
(`§8.3` item 5, `PLAN_TO_PORT_OMP_KIT_TO_RUST.md:612-618`) is recorded as `DEC-01`
because the plan text names the gate as open without naming which gate it is or what
evidence closes it.

## Disposition vocabulary

Exactly one per row. `BLOCKS_PLAN` stops plan approval. `BLOCKS_BUILD` stops the named
implementation slice. `ASSUME_REVERSIBLY` records the working default plus the observation
that would overturn it (the falsifier). `DEFER_TO_BEAD` hands the row to a live tracker
bead named in Resolver. `HUMAN_DECISION` names the gate whose approver decides. No row
is advisory prose: a row without a resolver, gate, or falsifier where one is required
fails `scripts/check-plan-register.py`.

## Register

| ID | Question | Disposition | Resolver | Close condition |
|---|---|---|---|---|
| REQ-01 | Final dispatch/packaging at cutover: separate `pipeline` binary dispatched by the TS CLI, or a linked-in module? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:41`, `§2` point 4, `§3.5`) | HUMAN_DECISION | joshua-cutover | Joshua approves the executable/dispatch arrangement before packaging; spec extraction proceeds regardless. |
| REQ-02 | Ledger schema: keep v1 + epoch sidecar through cutover, or bump to v2 for `CANCELLED:*`/receipts? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:42`, `§4.4`, `CONFORMANCE.md:87-92`) | HUMAN_DECISION | joshua-ledger-schema | Joshua signs off on v1-compatible sidecar vs v2 migration before dual implementation; recommendation is v1 sidecar, migration deferred. |
| REQ-03 | Which cancel contract is the TS oracle? The plan text still reads "given `cancel-76zaf` is unlanded", but `ompkit-76zaf` is CLOSED and landed while the row still reads as open: answered-and-stale. (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:43`, `§1`, `CONFORMANCE.md:87-92`) | DEFER_TO_BEAD | ompkit-z33ty | `ompkit-z33ty` (OPEN ledger fence) lands the per-ledger lock+epoch protocol in TS first; the landed TS becomes the oracle and this row's prose is corrected to name it. |
| REQ-04 | Stale-epoch write refusal shape? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:44`, `§4.7.1`) | BLOCKS_BUILD | - | Blocks the driver slice until the new explicit terminal `BLOCKED:stale-epoch` plus its fixture is specified and frozen. |
| REQ-05 | Does `br` offer a conditional/compare-and-swap update for claim release? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:45`, `§4.7.2`, `§8.5` claim TOCTOU) | ASSUME_REVERSIBLY | - | Falsifier: a `br --help` or source probe surfaces a conditional-update flag; this row is then re-cut as DEFER_TO_BEAD to the tracker bead and the reconcile-after-mutate text is deleted. Until then the no-checkpoint-between-read-and-mutate discipline plus reconcile-read stands. |
| REQ-06 | Proven quiescence bar for cancel success? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:46`, `§4.7.4`, `EXISTING_CONVEYOR_STRUCTURE.md:811` open questions) | BLOCKS_BUILD | - | Blocks the driver slice until "driver + runner-owned process groups gone" is fixture-pinned by a native test; a machine-wide grandchild reaper stays out of scope. |
| REQ-07 | Approve the four outside-dependency exceptions (`serde`/`serde_json`, `sha2`, `thiserror`, `tracing` facade) against the zero-outside rule? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:47`, `§5.2`, `§8.3.1`) | HUMAN_DECISION | joshua-deps | Joshua approves or rejects the four as one decision before implementation; zero-outside holds until decided. |
| REQ-08 | `rustix` (fs feature) as a fifth exception for the ledger flock fence, or owned `flock` guard? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:48`, `§5.2` fs2 row) | ASSUME_REVERSIBLY | - | Falsifier: non-author review rejects the owned `pipeline-fs` guard as unmaintainable; only then is a fifth-exception decision opened and this row re-cut. |
| REQ-09 | Crate names: `pipeline-*` or `omp-` prefix? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:49`, `§5.5.1`) | ASSUME_REVERSIBLY | - | Falsifier: publishing or documentation evidence requires the `omp-` prefix on the public surface; the workspace is then renamed and this row is re-cut. |
| REQ-10 | Bead granularity: 8 beads (bead-per-crate) or merge 1–4 into one foundation bead? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:50`, `§5.4`) | ASSUME_REVERSIBLY | - | Falsifier: a foundation bead's acceptance cannot be owned end to end by one worker; the graph is then split and this row is re-cut. |
| REQ-11 | If `rch` refuses `/Users/josh/checkouts/...` as project root, move the workspace or extend the canonical root? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:51`, `§6.1`) | ASSUME_REVERSIBLY | - | Falsifier: the setup probe shows the canonical root cannot be extended; the workspace then moves under `~/Developer` and this row is re-cut. |
| REQ-12 | Do the Contabo workers carry the pinned nightly's miri component? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:52`, `§6.2`) | ASSUME_REVERSIBLY | - | Falsifier: the setup probe shows no lane carries the pinned miri component; G9 is then re-scoped to a designated lane before any Rust slice, never skipped silently. |
| REQ-13 | Fuzz harness: `cargo-fuzz` or `proptest` smoke? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:53`) | ASSUME_REVERSIBLY | - | Falsifier: the proptest smoke meets an input class it cannot express; `cargo-fuzz` is then adopted for exactly that class. |
| REQ-14 | Hyperfine "no regression" band and ledger battery? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:54`, `§6.3` G11) | DEFER_TO_BEAD | ompkit-qs8hr | The setup bead proposes the band from measured noise under `ompkit-qs8hr` (OPEN RUSTGATE1); once approved the band is ratchet-only. |
| REQ-15 | Hosted CI binding split: signal-only, or promote some hosted gates to binding? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:55`, `§7.5`) | ASSUME_REVERSIBLY | - | Falsifier: the Contabo lane is unavailable for a full binding window; the split is then re-decided under `ompkit-qs8hr` and this row is re-cut. |
| REQ-16 | On successful `CLOSED`, does the tracker claim stay assigned or get cleared? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:56`, `EXISTING_CONVEYOR_STRUCTURE.md:811`, `CONFORMANCE.md:87-92`) | BLOCKS_BUILD | - | Blocks the land/close slice until current TS behavior is frozen in a fixture; no redesign during the port. |
| REQ-17 | Which effects need exactly-once vs explicit at-least-once/unknown? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:57`, `§4.1-4.2`) | BLOCKS_BUILD | - | Blocks the driver slice until every remote effect carries intent/receipt with `OutcomeUnknown` plus reconcile-before-retry in the frozen contract. |
| REQ-18 | Recovery contract for an `ovnfs new`/`snap` that completed but was never checkpointed, including duplicate-name behavior? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:58`, `§4.1` custody row, `EXISTING_CONVEYOR_STRUCTURE.md:744-760`) | BLOCKS_BUILD | - | Blocks the driver slice until intent-before-create registration, deterministic-name reconcile, and the duplicate-name rule are in the adapter contract. |
| REQ-19 | Public run token-budget flags and digest's ignored `--board-channel`: keep frozen as-is? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:59`, `§7.1`, `EXISTING_CONVEYOR_STRUCTURE.md:718-725`) | ASSUME_REVERSIBLY | - | Falsifier: parser evidence shows the flags are live rather than dead-but-frozen; the parity claim is then deleted and the surface is re-specified. |
| REQ-20 | What kill criteria stop the port? (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:60`, `§3.5`) | BLOCKS_PLAN | - | Blocks plan approval until the three tripwires (oracle failure, parity plateau, substrate failure) are recorded with the `NEGATIVE_EVIDENCE.md` stop rule; any one halts the port back to TS-only. |
| UNK-01 | Stale-epoch refusal: exact terminal code, refusal string, and the fixture that pins a stale writer losing to a terminal or newer-epoch ledger. (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:275-280`, `CONFORMANCE.md:67-69`, `ompkit-z33ty` acceptance) | BLOCKS_BUILD | - | Blocks the driver slice until the refusal code and its fixture are frozen; silent mapping to an existing code is refused. |
| UNK-02 | Quiescence predicate: the measurable definition of "cancel succeeded" — driver plus runner-owned process groups gone, proven by a native test. (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:280`, `EXISTING_CONVEYOR_STRUCTURE.md:773-791`, `CONFORMANCE.md:70`) | BLOCKS_BUILD | - | Blocks the driver slice until the predicate and its native proof are frozen; signal delivery alone is never the success criterion. |
| UNK-03 | Tick/event ordering: `ticks > maxTicks` terminal boundary, `deferredTicks` series retention, same-station duplicate-event suppression, and changed-code reason replacement. (`EXISTING_CONVEYOR_STRUCTURE.md:68-85,151,221-223`, `CONFORMANCE.md:78`, `FEATURE_PARITY.md:39`) | BLOCKS_BUILD | - | Blocks the deferral-matrix slice until the full station truth table is fixture-pinned; a neighboring green test cannot cover an uncovered row. |
| DEC-01 | Plan and bead readiness (`§8.3` item 5): the drafting history is not the required clean review evidence, and the corresponding gate stays open. The gate is the distinct-lab blend round plus fresh-context convergence rounds with independent close evidence (`PLAN_TO_PORT_OMP_KIT_TO_RUST.md:518-536`, `ROUND-LOG.md` R1-R7 note). | HUMAN_DECISION | joshua-plan-readiness | Joshua confirms the blend round happened and its adopt/reject ledger is recorded, or explicitly waives it; until then no Rust implementation slice opens on plan authority. |

## Known beads

Beads a `DEFER_TO_BEAD` resolver may name. `--resolve` refuses any other id as unresolved.

- `ompkit-76zaf` — CLOSED and landed: the cancel contract (`CANCELLED` terminal, `pipeline cancel`).
- `ompkit-z33ty` — OPEN: the per-ledger lock+epoch fence; acceptance is stale-epoch refusal, no cancel overwrite of a new attempt, and startup-gap terminality.
- `ompkit-qs8hr` — OPEN RUSTGATE1: the measured start gate (20 consecutive no-touch closes, zero live stopgaps, 14 days of station times, per-type coverage, planted-defect drill).
- `ompkit-6sypf` — OPEN TASKTYPE1: the task-type vocabulary, admit refusal, ledger type field, and `by_type` metrics.
- `ompkit-pb8jl` — OPEN station-time baseline (FLOORMETRICS1): 14 days of station times feeding RUSTGATE1.
- `ompkit-0ckbe` — parent epic: the conveyor-slice port program this register belongs to.

## Known gates

Gates a `HUMAN_DECISION` resolver may name. `--resolve` refuses any other gate as unnamed.

- `joshua-cutover` — final executable/dispatch arrangement at cutover (REQ-01).
- `joshua-ledger-schema` — v1 sidecar vs v2 migration (REQ-02).
- `joshua-deps` — the four outside-dependency exceptions as one decision (REQ-07).
- `joshua-plan-readiness` — the blend round and independent close evidence (DEC-01).
- `RUSTGATE1` — the measured start gate owning bands and preconditions (REQ-14, REQ-15 fallback).

## Maintenance

Adding a question appends a row with the next `REQ-NN`/`UNK-NN`/`DEC-NN` id; ids are never
reused and rows are never deleted, only re-cut with the superseding row named. The checker
(`scripts/check-plan-register.py`) is the enforcement: `--resolve` additionally proves every
resolver is live (a bead in Known beads, a gate in Known gates) and every reversibility claim
carries a falsifier an implementer could observe.

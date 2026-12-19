---
status: draft
---

# Existing Conveyor Structure: State and Persistence

## 1. Overview and specification conventions

This document specifies the conveyor's state-bearing contract for the Rust port. The current implementation is `src/bead-pipeline.ts`; land evidence also comes from `src/land.ts`. Source citations use repository-relative `path:line` ranges so an implementer can locate the exact declaration or decision. When source branches or returns a value, the value is quoted exactly. A claim marked `[INFERENCE]` is derived rather than directly stated by the source.

The cancellation material is explicitly **near-future and unlanded**: it describes `/Users/josh/checkouts/cancel-76zaf`, not the current `src` tree. Do not implement it as current behavior until that change lands. Its citations therefore use the `cancel-76zaf/` prefix.

### Contents

1. Overview and specification conventions
2. Data types and budgets
3. States and transitions
4. Defect classes
5. On-disk formats
6. Invariants
7. CLI surface — reserved for pass 3
8. Subprocess and effect contracts — reserved for pass 4

The CLI and subprocess/effect sections are reserved for the later passes; this document does not define those contracts.

## 2. Data types and budgets

### 2.1 State types

The current `TerminalState` is `"CLOSED" | \`BLOCKED:${string}\` | \`PARKED:${string}\``. The current `PipelineState` adds `"ADMITTED" | "BUILDING" | "REVIEWING" | "LANDING" | "VERIFYING" | \`DEFERRED:${string}\`` to that terminal union. `DeferFrom` is `"ADMITTED" | "RESERVING" | "LANDING" | "VERIFYING" | "REPLAYING"`. ( `src/bead-pipeline.ts:41-59`.)

**Unlanded extension:** the cancellation change adds `\`CANCELLED:${string}\`` to the terminal predicate and emits `CANCELLED:operator`; treat this as an unlanded addition, not as a current enum member. (`cancel-76zaf/src/bead-pipeline.ts:614-616,3305-3375`.)

### 2.2 `PipelineLedger`

The field list and declared types below are the complete current `PipelineLedger` shape. The initial value is constructed by `newLedger`; old v1 records are filled only by the explicit `normalizeLedger` rules below. Optional fields are absent until a writer sets them. (`src/bead-pipeline.ts:146-201,490-559`.)

| Field and exact type | Meaning | Initial/default value and writer |
|---|---|---|
| `v: number` | Ledger schema version. | `1`, set by `newLedger`; `readLedger` accepts only `v === 1`. (`src/bead-pipeline.ts:146-147,511-559,313-320`.) |
| `bead: string` | Bead identifier and ledger filename stem. | Required `PipelineRunOptions.bead`; copied by `newLedger`. (`src/bead-pipeline.ts:148,203-205,511-559`.) |
| `repo: string` | Repository root used by the run. | Required `PipelineRunOptions.repo`; copied by `newLedger`. (`src/bead-pipeline.ts:149,203-205,511-559`.) |
| `parent: string` | Parent commit against which the candidate is judged. | Explicit `opts.parent` or the resolved parent supplied to `newLedger`; reparenting updates it. (`src/bead-pipeline.ts:150,511-559,2798-2855`.) |
| `paths: string[]` | Declared owned paths. Empty means none declared; the diff paths are reserved after review. | Copy of declared paths, or `[]`; `reserveDiffPaths` fills it from the reviewed diff when empty. (`src/bead-pipeline.ts:151,511-559,3314-3330`.) |
| `seat: string` | Seat identity running the driver. | Trimmed `opts.seat ?? env.AGENT_NAME`; a blank value is refused before admission. (`src/bead-pipeline.ts:152,401-407,511-559`.) |
| `lead: string` | Lead identity used for status/coordination. | `opts.lead ?? env.PIPELINE_LEAD ?? seat`; set when the ledger is initialized. (`src/bead-pipeline.ts:153,511-559`.) |
| `boardChannel: string \| null` | Board channel associated with the run. | `opts.boardChannel ?? env.PIPELINE_BOARD_CHANNEL ?? null`; set by `newLedger`. (`src/bead-pipeline.ts:154,511-559`.) |
| `attempt: number` | Current attempt index. | `opts.attempt ?? 1`; builder rework increments it in-place; `prepareNewAttempt` archives the previous ledger and returns the next index. (`src/bead-pipeline.ts:155,511-559,3647-3675,3376-3437`.) |
| `labels: { builder: string; reviewer: string; verifier: string }` | Exact role identities used for the three seats. | Each uses its explicit label or `${seat}-${role}-${bead}`; `newLedger` sets them. (`src/bead-pipeline.ts:156,511-559`.) |
| `models: { builder: string; reviewer: string; verifier: string }` | Currently selected model per role. | First resolved model for each role; model fallback can change the selected role model. (`src/bead-pipeline.ts:157,438-460,511-559,1280-1314`.) |
| `fallbackModels: { builder: string[]; reviewer: string[]; verifier: string[] }` | Remaining ordered model choices for each role. | Resolved model list after its first item, or `[]`; `normalizeLedger` fills a missing object with three empty arrays. (`src/bead-pipeline.ts:158,453-460,490-509,511-559`.) |
| `requireDistinctReviewModel: boolean` | Whether reviewer model must differ from builder model. | `opts.requireDistinctReviewModel ?? false`; set by `newLedger`. (`src/bead-pipeline.ts:159,511-559,561-579`.) |
| `state: PipelineState` | Current durable station/state. | `"ADMITTED"` initially; run, station, deferral, and terminal paths update it. (`src/bead-pipeline.ts:160,511-559,3475-3848`.) |
| `roles: { builder: RoleRecord; reviewer: RoleRecord; verifier: RoleRecord }` | Per-role identity, attempt, outcome, usage and workspace record. | Each role begins as `blankRole`; role stations update the records. (`src/bead-pipeline.ts:161,467-488,511-559,1270-1370`.) |
| `activeRoles: string[]` | Role names currently active in the driver. | `[]`; role spawn/finish paths add and remove entries. (`src/bead-pipeline.ts:162,511-559,1288-1299`.) |
| `shas: { candidate: string \| null; landed: string \| null; diff: string \| null }` | Candidate commit, landed commit, and reviewed diff identity. | Each starts `null`; builder, replay/review, land and reparent paths set the applicable value. (`src/bead-pipeline.ts:163,511-559,1817-1851,2732-2741,2798-2855`.) |
| `reservation: { paths: string[]; released: boolean; holder: string; pending?: boolean }` | Paths owned through the reservation layer, their release status and owner label. | `paths` starts as the declared paths, `released` is true iff that list is empty, `holder` starts as the builder label, and `pending` is absent. Reservation transitions write all fields; see §6. (`src/bead-pipeline.ts:164-175,511-559,893-910,3341-3373`.) |
| `checkouts: { name: string; path: string; role: string }[]` | Role checkout names, paths and roles retained for custody and cleanup. | `[]`; checkout creation and cleanup paths update it. (`src/bead-pipeline.ts:176,511-559,1400-1436`.) |
| `reparents: ReparentRecord[]` | Oldest-first record of parent/candidate transformations. | `[]`; `reparentCandidate` and `freshGateRework` append records. (`src/bead-pipeline.ts:177,511-559,2551-2571,2815-2855`.) |
| `snapshots: { checkout: string; id: string }[]` | Snapshot identifiers preserving checkout work. | `[]`; snapshot/cleanup paths append entries. `normalizeLedger` supplies `[]` if missing. (`src/bead-pipeline.ts:178,490-509,511-559,3376-3437`.) |
| `events: string[]` | Append-only human-readable run events. | `newLedger` writes its initial admission event; `event` appends later events. (`src/bead-pipeline.ts:179,511-559,747-750`.) |
| `tokensTotal: number \| null` | Total role tokens when known. | `null`; usage/finish paths update it. (`src/bead-pipeline.ts:180,511-559,1300-1370`.) |
| `boxes: BoxDisposition[]` | One disposition for each acceptance box. | `[]`; acceptance processing fills it. `normalizeLedger` supplies `[]` if missing. (`src/bead-pipeline.ts:181,490-509,511-559,2280-2290`.) |
| `evidence: EvidenceRecord[]` | Per-box command/replay evidence. | `[]`; driver replay and role-result processing append records. `normalizeLedger` supplies `[]` if missing. (`src/bead-pipeline.ts:182,490-509,511-559,2412-2457`.) |
| `budgets: { builder: number \| null; reviewer: number \| null; verifier: number \| null }` | Per-role token budgets; `null` means unbounded. | Resolved budgets; with no flag and no env every role is `null` (no cap, J-2026-12-17-05). Missing legacy `budgets` normalizes to all `null`. (`src/bead-pipeline.ts:183,664-680,682-696,806-860`.) |
| `deferredFrom?: DeferFrom` | Station to resume after a deferred state. | Absent initially; set by `deferOrBlock`, removed on resume. (`src/bead-pipeline.ts:184,3252-3303,3511-3526`.) |
| `deferredSince?: string` | Timestamp of the current deferral series. | Absent initially; set by `deferOrBlock`, removed on resume. (`src/bead-pipeline.ts:185,3252-3303,3511-3526`.) |
| `deferredTicks?: number` | Number of consecutive deferral ticks in the current series. | Absent initially; set/incremented by `deferOrBlock`, removed on resume. (`src/bead-pipeline.ts:186,3252-3303,3511-3526`.) |
| `replayEnv?: { box: string; at: string; candidate: RunEvidence; parent: RunEvidence }` | Candidate and parent replay evidence when the replay environment itself fails. | Absent until replay environment diagnosis records it; removed when a later replay is green. (`src/bead-pipeline.ts:187-192,2412-2457`.) |
| `fragmentKept?: boolean` | Whether the parent has `changelog.d` and its fragment should be kept. | Absent means not yet read and treated as kept; cleared when parent changes. (`src/bead-pipeline.ts:193,1808-1823,2850-2855`.) |
| `landTiming?: { waitMs: number; qualifyMs: number }` | Milliseconds spent waiting for the land lease and qualifying land operations. | Absent before land; land station initializes `waitMs` and `qualifyMs: 0`, then accumulates qualification time. (`src/bead-pipeline.ts:194,2698-2722`.) |
| `updatedAt: string` | Last durable ledger-write timestamp. | ISO timestamp set on every `writeLedgerAtomic` call. (`src/bead-pipeline.ts:195,324-329,511-559`.) |

**Normalization is deliberately limited.** `readLedger` requires valid JSON, an object, and `v === 1`; it returns `null` for a failed parse or failed normalization. For a v1 record, `normalizeLedger` fills missing `boxes`, each `fallbackModels` array, `evidence`, `reservation.holder` (from `seat`), `snapshots`, `reparents`, `budgets`, and each role's `workspace`, `sawBuilderResult`, and `maxTokens`. It does not supply defaults for other absent fields or migrate a different version. (`src/bead-pipeline.ts:313-320,490-509`.)

### 2.3 State-bearing record types

| Type | Exact fields and values | Meaning, writers and defaults |
|---|---|---|
| `RoleRecord` | `label: string; model: string; attempt: number; outcome: "PENDING" \| "DONE" \| "APPROVE" \| "REWORK" \| "PASS" \| "FAIL"; calls: number \| null; tokens: number \| null; candidateSha: string \| null; workspace: string \| null; sawBuilderResult: boolean; maxTokens: number \| null`. | `blankRole` defaults `attempt: 0`, `outcome: "PENDING"`, `calls/tokens/candidateSha/workspace/maxTokens: null`, and `sawBuilderResult: false`; `newLedger` assigns the role's budget to `maxTokens`. Role stations populate actual role values. `workspace` is the builder/verifier checkout or reviewer's read-only temporary directory; `null` is pre-spawn. `maxTokens: null` means unbounded. `sawBuilderResult` remains false because role packets do not carry result files. (`src/bead-pipeline.ts:72-86,467-488,511-559,1270-1370`.) |
| `BoxDisposition` | `box: string; disposition: "satisfied" \| "partial" \| "not_applicable" \| "blocked" \| "unsatisfied"; evidenceId?: string; boundary?: string; reason?: string; refusal?: string`. | One record per acceptance box. Acceptance checking writes its disposition; close requires all boxes to satisfy its evidence rule. Optional fields have no default. (`src/bead-pipeline.ts:88-98,2280-2290,2925-2937`.) |
| `EvidenceRecord` | `id: string; box: string; command: string; rc: number; outputSha256: string; outcome: "pass" \| "fail" \| "refused" \| "indeterminate"; role: string; replayClass: "driver-replayed" \| "agent-reported"`. | Evidence is tied to a box and role. Only `driver-replayed` evidence can satisfy a box at close; agent-reported evidence remains recorded but cannot substitute for driver replay. (`src/bead-pipeline.ts:100-115,2280-2290,2925-2937`.) |
| `RunEvidence` | `sha: string; rc: number \| null; timedOut: boolean; pass: number \| null; fail: number \| null; output: string`. | Nested in `replayEnv`; `runEvidence` retains only the final 8,000 output characters. (`src/bead-pipeline.ts:117-125,2412-2414`.) |
| `ReparentRecord` | `fromParent: string; toParent: string; fromCandidate: string; toCandidate: string \| null; diffSha: string; at: string; outcome: "reparented" \| "rework"; reason: string \| null`. | Records full parent/candidate SHA lineage. A successful reparent stores `reason: null`; rework stores the reason. Appended by reparent/fresh-gate paths. (`src/bead-pipeline.ts:127-144,2551-2571,2815-2855`.) |
| `DeferredInfo` | `code: string; reason: string; since: string; ticks: number`. | Returned in `PipelineResult.deferred` while a non-terminal deferral remains. `since` and `ticks` are the current deferral series values. (`src/bead-pipeline.ts:65-70,3252-3303`.) |

### 2.4 Run options and result

The flattened field set of `PipelineRunOptions` is below; role model and budget choices are inherited into the interface. All fields not marked `?` are required. (`src/bead-pipeline.ts:203-237`.)

```ts
interface PipelineRunOptions {
  bead: string;
  repo: string;
  parent?: string;
  paths?: string[];
  seat?: string;
  lead?: string;
  builderLabel?: string;
  reviewerLabel?: string;
  verifierLabel?: string;
  requireDistinctReviewModel?: boolean;
  builderMaxTokens?: number;
  reviewerMaxTokens?: number;
  verifierMaxTokens?: number;
  attempt?: number;
  newAttempt?: boolean;
  boardChannel?: string | null;
  resultDir: string;
  timeoutS?: number;
  env?: Env;
  builderModel?: string;
  reviewerModel?: string;
  verifierModel?: string;
}
```

`bead`, `repo` and `resultDir` are required. `parent` is otherwise resolved from the current repository parent; absent `paths` uses the acceptance's declared paths, with an empty list meaning none declared. Seat defaults to `AGENT_NAME` and must be nonblank; lead defaults to `PIPELINE_LEAD` then seat. Role labels default to `${seat}-${role}-${bead}`. Model priority is explicit role option, `PIPELINE_<ROLE>_MODEL` or `PIPELINE_MODEL`, then the seat profile default; the driver refuses with `MODEL_REQUIRED` if none exists, rather than selecting a hardcoded provider. Comma-separated models are ordered fallbacks. `attempt` defaults to `1`; `newAttempt` defaults false. `boardChannel` resolves from option, `PIPELINE_BOARD_CHANNEL`, then `null`. (`src/bead-pipeline.ts:401-460,511-559,3475-3530`.)

`PipelineResult` has these exact fields:

```ts
interface PipelineResult {
  bead: string;
  state: PipelineState;
  ledgerPath: string;
  landedSha: string | null;
  verifierOutcome: string | null;
  tokensTotal: number | null;
  detail: string;
  deferred?: DeferredInfo;
}
```

(`src/bead-pipeline.ts:239-249`.)

### 2.5 Budgets and bounded waits

| Budget/limit | Default and rule | Source |
|---|---|---|
| Builder token budget | No cap (`null`) unless `--builder-max-tokens` or `PIPELINE_BUILDER_MAX_TOKENS` sets one. | `src/bead-pipeline.ts:664-680` |
| Reviewer token budget | No cap (`null`) unless `--reviewer-max-tokens` or `PIPELINE_REVIEWER_MAX_TOKENS` sets one. | `src/bead-pipeline.ts:664-680` |
| Verifier token budget | No cap (`null`) unless `--verifier-max-tokens` or `PIPELINE_VERIFIER_MAX_TOKENS` sets one. | `src/bead-pipeline.ts:664-680` |
| Budget selection | Explicit role option, then `PIPELINE_<ROLE>_MAX_TOKENS`, else unbounded (`null`); a configured value is finite and positive and is floored, anything else present-but-invalid is refused with `INVALID_BUDGET`. A `null` budget never parks. | `src/bead-pipeline.ts:664-696,2148-2158` |
| Overall run timeout | `DEFAULT_TIMEOUT_S = 600`; `timeoutS`/`PIPELINE_TIMEOUT_S` overrides are read at option construction. | `src/bead-pipeline.ts:35-39,3475-3480,4131-4143` |
| Builder role timeout | Full `timeoutS`. | `src/bead-pipeline.ts:1023-1033` |
| Reviewer and verifier role timeout | A finite positive `PIPELINE_REVIEWER_TIMEOUT_S` or `PIPELINE_VERIFIER_TIMEOUT_S` is capped at `timeoutS`; otherwise `Math.max(60, Math.floor(timeoutS / 3))`. | `src/bead-pipeline.ts:1023-1033` |
| Active role cap | `DEFAULT_MAX_AGENTS = 5`; `PIPELINE_MAX_AGENTS` overrides it. The gate refuses invalid values below `1` and defers when `active + 1 > maxAgents`. | `src/bead-pipeline.ts:35-39,707-715` |
| Free-disk requirement | `DEFAULT_DISK_NEED_BYTES = 10 * 1024 * 1024 * 1024`; `PIPELINE_DISK_NEED_BYTES` overrides it. Unreadable free space defers; a finite positive requirement is compared with free bytes. | `src/bead-pipeline.ts:35-39,716-723` |
| Load ceiling | ADMITFIX1: admission defers at measured CPU >= 80% busy (idle below 20%) or at `load1 >= HEAVY_LOAD1_HARD_FACTOR * ncpu` (3.75x) whatever the CPU reading; the no-CPU-reading fallback keeps 2.5x. | `src/kitlib/load.ts`, `src/bead-pipeline.ts:1144-1149` |
| Deferral ticks | `DEFAULT_DEFER_MAX_TICKS = 120`; `PIPELINE_DEFER_MAX_TICKS` is accepted only as a nonnegative integer, otherwise the default applies. The wait becomes terminal when `ticks > maxTicks`. | `src/bead-pipeline.ts:589-598,3252-3303` |
| Checkout visibility wait | `CHECKOUT_WAIT_DEFAULT_S = 5`; `PIPELINE_CHECKOUT_WAIT_S` is accepted when finite and `>= 0`, otherwise `5`; poll interval `CHECKOUT_POLL_MS = 100`. At the bound the code records that checkout is not visible and proceeds to spawn. | `src/bead-pipeline.ts:360-385` |
| Rework counter | Rework increments the attempt in-place. `reworks > 2` emits `BLOCKED:rework-exhausted`; therefore the third rework request is terminal. | `src/bead-pipeline.ts:3647-3675,3705-3712` |
| Reparent counter | `MAX_REPARENTS = 3`; repeated parent movement past this limit emits `BLOCKED:parent-moved`. | `src/bead-pipeline.ts:2483,2766-2767` |
| Rework reason | `REWORK_REASON_MAX = 500` characters; stored/prompted reason is sliced to that length. | `src/bead-pipeline.ts:1637,1652,2132,2556-2569` |
| Land-lease wait | Deadline is `started + Math.max(1, timeoutS) * 1000`; retry interval is `LAND_LEASE_POLL_MS = 25`. | `src/bead-pipeline.ts:2574-2575,2628-2666` |
| Serve concurrency | Default `5`; `--max-concurrent` or `PIPELINE_MAX_CONCURRENT` overrides it and must be finite and `>= 1`. | `src/bead-pipeline.ts:4391-4395` |
| Serve reserve/spend line | `--reserve` or `PIPELINE_RESERVE` defaults to `0.1`; the stop line is `1 - reserve` (thus `0.9` at default). `--interval-s` or `PIPELINE_SERVE_INTERVAL_S` defaults to `60` seconds; nonfinite/nonpositive values also use `60`. | `src/bead-pipeline.ts:4396-4415,4487-4493` |

## 3. States and transitions

### 3.1 State families and terminal predicate

| Current state family/value | Meaning in the driver | Terminal? |
|---|---|---|
| `ADMITTED` | Admission gates and initial reservation/claim station. | No. |
| `BUILDING` | Builder station or builder rework. | No. |
| `REVIEWING` | Reviewer station. | No. |
| `LANDING` | Candidate replay/reservation/land station. | No. |
| `VERIFYING` | Independent verifier and close station. | No. |
| `DEFERRED:${string}` | A retryable wait with a recorded resume station. | No. |
| `CLOSED` | Successful terminal outcome. | Yes. |
| `BLOCKED:${string}` | Terminal refusal/defect outcome. | Yes. |
| `PARKED:${string}` | Terminal parked outcome, with the special `PARKED:awaiting-install` resume path. | Yes. |
| `CANCELLED:${string}` | **Unlanded only**; the proposed cancellation terminal family. | **Unlanded**; proposed terminal. |

The current `isTerminal` predicate is true only for `CLOSED`, strings beginning `BLOCKED:`, or strings beginning `PARKED:`. `isDeferred` tests for `DEFERRED:` separately. The unlanded cancellation predicate adds `CANCELLED:`. (`src/bead-pipeline.ts:581-587`; `cancel-76zaf/src/bead-pipeline.ts:614-616`.)

### 3.2 Main transition table

| From | Trigger / condition | To | Code site |
|---|---|---|---|
| No ledger | First run constructs and writes a v1 ledger. | `ADMITTED` | `newLedger`; `src/bead-pipeline.ts:511-559,3475-3530` |
| `ADMITTED` | Required bead/spec preflight fails. | `BLOCKED:needs-spec` | `src/bead-pipeline.ts:3541-3565` |
| `ADMITTED` | Admission gate or admission operation refuses. Transient gates defer; terminal refusals block. | `DEFERRED:<code>` or `BLOCKED:<code>` | `admissionGates` / `admit`; `src/bead-pipeline.ts:707-733,868-924,3586-3615` |
| `ADMITTED` | Gates, claim, declared-path reservation and checkout admission succeed. | `BUILDING` | `src/bead-pipeline.ts:3586-3615` |
| `BUILDING` | Builder candidate is accepted for review. | `REVIEWING` | `reviewerStation`; `src/bead-pipeline.ts:1788-1858,2091-2134` |
| `REVIEWING` | Reviewer returns `REWORK` and the rework allowance remains. Attempt increments in place, candidate/diff are reset, and builder label rotates. | `BUILDING` | `src/bead-pipeline.ts:3647-3675,3705-3712` |
| `REVIEWING` | Reviewer returns `REWORK` after the allowed rework count. | `BLOCKED:rework-exhausted` | `src/bead-pipeline.ts:3705-3712` |
| `REVIEWING` | Reviewer approves; candidate replay and post-review diff reservation succeed; bead moves to in-review. | `LANDING` | `src/bead-pipeline.ts:3717-3791` |
| `LANDING` | Land lease, parent alignment, or a transient publication/Board/reservation condition is retryable. | `DEFERRED:<code>` | `landStation` / `deferOrBlock`; `src/bead-pipeline.ts:2628-2666,2698-2778,3252-3303` |
| `LANDING` | Parent moved and exact reviewed bytes can be reparented. | Remains in land flow; candidate/parent SHAs and `reparents` update, replay runs again. | `src/bead-pipeline.ts:2798-2859` |
| `LANDING` | Parent moved or fresh gate requires new work. | `BUILDING` after the rework path. | `src/bead-pipeline.ts:2693-2697,2551-2571,3760-3791` |
| `LANDING` | Land succeeds and the landed SHA is known; verifier station begins. | `VERIFYING` | `src/bead-pipeline.ts:2724-2741,2882-2938,3798-3808` |
| `VERIFYING` | Independent verifier passes, driver replay proves all required boxes, and close/custody steps succeed. | `CLOSED` | `src/bead-pipeline.ts:2925-2937,3808-3821` |
| `VERIFYING` | Verifier passes but one or more boxes require installation before live replay. | `PARKED:awaiting-install` | `src/bead-pipeline.ts:2987-3027` |
| `PARKED:awaiting-install` | `pipeline resume` sees the required SHA is not installed. | `PARKED:awaiting-install` | `src/bead-pipeline.ts:3084-3138` |
| `PARKED:awaiting-install` | Install is present; live boxes replay and pass. | `VERIFYING`, then `CLOSED` | `src/bead-pipeline.ts:3084-3138` |
| `PARKED:awaiting-install` | Install is present; live replay/tick fails. | `BLOCKED:live-replay-fail` or `BLOCKED:live-tick` | `src/bead-pipeline.ts:3074-3122` |
| `DEFERRED:<code>` | Explicit resume or eligible serve tick. The recorded `deferredFrom` chooses the station; missing value falls back to `ADMITTED`. Deferral fields are removed before resuming. | `DEFER_RESUME_STATE[deferredFrom]` | `src/bead-pipeline.ts:598,3511-3526` |
| Existing `CLOSED`, `BLOCKED:*`, or non-install `PARKED:*` | Normal run finds a terminal ledger. It returns the existing terminal state rather than rerunning roles; `--new-attempt` is required where allowed. | Same state, or new `ADMITTED` ledger after archive | `src/bead-pipeline.ts:3483-3503,3376-3437` |
| Any state | **Unlanded:** operator cancel request is accepted and cancellation cleanup completes. | `CANCELLED:operator` | `cancel-76zaf/src/bead-pipeline.ts:3305-3375,3590-3618` |
| `CANCELLED:*` | **Unlanded:** future normal run/resume does not restart it; the cancellation state cannot be overwritten. | Same terminal state | `cancel-76zaf/src/bead-pipeline.ts:333-361,3305-3375` |

`DEFER_RESUME_STATE` is exactly:

```ts
{
  ADMITTED: "ADMITTED",
  RESERVING: "REVIEWING",
  LANDING: "LANDING",
  VERIFYING: "VERIFYING",
  REPLAYING: "REVIEWING",
}
```

The names describe the restart point: `ADMITTED` restarts admission; `RESERVING` retries the reviewer-to-land reservation move; `LANDING` retries land; `VERIFYING` retries verifier; `REPLAYING` resumes at reviewer. (`src/bead-pipeline.ts:55-59,598`.)

### 3.3 Deferral rules

`DEFER_MAX_TICKS` defaults to `120`. `PIPELINE_DEFER_MAX_TICKS` overrides it only when it parses as a nonnegative integer. `deferOrBlock` increments ticks from a prior ledger only when its `deferredFrom` matches; if the prior series is from the same station, it retains `since`. A deferral is terminal when `ticks > maxTicks`, using the `PipelineDeferral.blocked` state when supplied, otherwise `BLOCKED:<code>`. (`src/bead-pipeline.ts:589-598,3252-3303`.)

`deferredFrom`, `deferredSince`, and `deferredTicks` are written with the deferred state and deleted on resume. Repeated refusal of the same code at the same station suppresses a duplicate event; a changed code can update the reason while preserving the same station's series. A deferred result carries `DeferredInfo { code, reason, since, ticks }`. (`src/bead-pipeline.ts:3252-3303,3511-3526`.)

Current deferral codes and resume stations:

| `DeferredInfo.code` | `deferredFrom` | Trigger | Terminal state after limit | Source |
|---|---|---|---|---|
| `admit:concurrency` | `ADMITTED` | Active role count plus next role exceeds `PIPELINE_MAX_AGENTS`. | `BLOCKED:admit:concurrency` | `src/bead-pipeline.ts:712-715,707-733` |
| `admit:disk-unreadable` | `ADMITTED` | Free bytes cannot be read. | `BLOCKED:admit:disk-unreadable` | `src/bead-pipeline.ts:716-720` |
| `admit:disk` | `ADMITTED` | Free bytes are below a finite positive disk requirement. | `BLOCKED:admit:disk` | `src/bead-pipeline.ts:716-723` |
| `admit:load` | `ADMITTED` | Load is at or above `2.5 × cores`. | `BLOCKED:admit:load` | `src/bead-pipeline.ts:724-728` |
| `admit:mount` | `ADMITTED` or `LANDING` | Checkout mount probe fails; during land-to-verifier this is recorded from `LANDING`. | `BLOCKED:admit:mount` | `src/bead-pipeline.ts:729-733,2882-2888` |
| `board-unavailable` | `ADMITTED`, `RESERVING`, or `LANDING` | Board request did not settle; any unproven held paths stay recorded. | `BLOCKED:board-unavailable` except reservation move defaults to `BLOCKED:reservation` | `src/bead-pipeline.ts:868-924,3341-3370` |
| `reservation` | `ADMITTED`, `RESERVING`, or `LANDING` | Another holder has one or more requested paths; admission releases its claim/partial hold, reservation move releases partial grant and waits with no hold. | `BLOCKED:reservation` | `src/bead-pipeline.ts:868-924,3314-3370` |
| `replay-env` | `REPLAYING` | Candidate and parent replay fail in the environment-specific branch. | `BLOCKED:replay-fail` | `src/bead-pipeline.ts:2452-2457` |
| `land-lease` | `LANDING` | Git dir/start-time cannot be read, or repo land lease stays held through timeout. | `BLOCKED:land-lease` | `src/bead-pipeline.ts:2621-2666` |
| `land-gate-tempfail` | `LANDING` | Land gate exits temporary-failure class. | `BLOCKED:land-<rc>` | `src/bead-pipeline.ts:2744-2748` |
| `land-converge-busy` | `LANDING` | Land publication is refused because converge lock is busy. | `BLOCKED:land-<rc>` | `src/bead-pipeline.ts:2744-2750` |
| `land-red-main` | `LANDING` | Output matches red-main/andon/release-verdict/main-role markers. | `BLOCKED:land-red-main` | `src/bead-pipeline.ts:2753-2754` |
| `land-parent` | `LANDING` | Exact-parent-changed refusal, but fetched origin/main is already the ledger's parent. | `BLOCKED:land-parent` | `src/bead-pipeline.ts:2756-2763` |
| `board-unavailable` | `LANDING` | Land reports Board unreachable/unavailable. | `BLOCKED:land-<rc>` | `src/bead-pipeline.ts:2773-2774` |
| `land-reservation` | `LANDING` | Land reports reservation/reserved-by/conflict. | `BLOCKED:land-reservation` | `src/bead-pipeline.ts:2775-2776` |

`admit:concurrency-config` is not a wait: invalid maximum-agent configuration is a terminal gate failure. This distinction matters because its name resembles the deferred `admit:concurrency` code. (`src/bead-pipeline.ts:707-715`.)

### 3.4 Attempt and archive behavior

Builder rework increments `ledger.attempt` in-place; it is not a separate ledger archive. A new attempt is different: `prepareNewAttempt` permits archiving only a terminal non-`CLOSED` ledger when tracker status is `open` or `blocked`, role/parent resolution succeeds, and no archive for the current attempt exists. It preserves the builder checkout's head in `refs/omp-kit/pipeline/<bead>/attempt<N>`, snapshots dirty/untracked builder work before removing the checkout, records the attempt event, writes the archive copy as `<bead>.attempt<N>.json`, and returns the next attempt index. `CLOSED` is not reopened this way. (`src/bead-pipeline.ts:3376-3437`.)

Normal resume uses the same `<bead>.json` ledger path. There is no separate restart-ledger filename. Existing role result files are removed before a role spawn; the attempt archive is the ledger copy, not a copy of each role result file. (`src/bead-pipeline.ts:3475-3530,1288-1290,3376-3437`.)

**Unlanded cancellation:** when cancellation finishes cleanup, `CANCELLED:operator` is terminal and cannot be overwritten. It clears `activeRoles`, releases the run's claim to `open` with no assignee, releases custody/checkouts, preserves a builder's unique unlanded commit, and removes the request only after cleanup; incomplete cleanup leaves the request for retry. The cancellation handler does not post a blocker comment or Board post. (`cancel-76zaf/src/bead-pipeline.ts:333-361,3305-3375`.)

## 4. Defect classes

This section enumerates state strings written or returned by the pipeline driver. `PipelineState` intentionally uses string templates for `BLOCKED:<code>`, `PARKED:<code>`, and `DEFERRED:<code>`; therefore the wrapper rows below are part of the contract, not a finite enum. The current terminal predicate is in `src/bead-pipeline.ts:581-587`; the run-level catch that maps errors is at `src/bead-pipeline.ts:3831-3848`.

### 4.1 `BLOCKED:*`

| State code or exact template | Emitting site / condition |
|---|---|
| `BLOCKED:spawn-failed` | Role subprocess spawn returns `ENOENT`; `shSpawn` wraps the failure. (`src/bead-pipeline.ts:388-397`.) |
| `BLOCKED:role-max-cost` | Role max-cost refusal. (`src/bead-pipeline.ts:1327`.) |
| `BLOCKED:ratchet-unavailable` | Ratchet command/tool unavailable at either role-stage gate. (`src/bead-pipeline.ts:1488,1497`.) |
| `BLOCKED:parent-overlay` | Parent overlay cannot be built or validated. (`src/bead-pipeline.ts:1535,1555,1594`.) |
| `BLOCKED:parent-proof-timeout` | Parent proof reaches its timeout. (`src/bead-pipeline.ts:1562`.) |
| `BLOCKED:parent-checkout` | Parent checkout cannot be established. (`src/bead-pipeline.ts:1582`.) |
| `BLOCKED:packet-over-budget` | `packetErrorOutcome` maps the packet size refusal. (`src/bead-pipeline.ts:1753-1755`.) |
| `BLOCKED:packet-forbidden-read` | `packetErrorOutcome` maps forbidden packet reads. (`src/bead-pipeline.ts:1753-1755`.) |
| `BLOCKED:packet-invalid` | `packetErrorOutcome` maps packet validation failure. (`src/bead-pipeline.ts:1753-1755`.) |
| `BLOCKED:${role}-gate` | Reporter gate failure; exact code template is formed at the report-stage site. (`src/bead-pipeline.ts:2153`.) |
| `BLOCKED:boxes-open` | One or more required acceptance boxes are open. (`src/bead-pipeline.ts:2289`.) |
| `BLOCKED:replay-fail` | Candidate/parent replay fails, including exhaustion of `DEFERRED:replay-env`. (`src/bead-pipeline.ts:2323,2330,2452-2457`.) |
| `BLOCKED:candidate-fetch` | Candidate cannot be brought into the replay checkout. (`src/bead-pipeline.ts:2371-2376`.) |
| `BLOCKED:replay-checkout` | Replay checkout creation/inspection fails. (`src/bead-pipeline.ts:2395`.) |
| `BLOCKED:land-lease` | `DEFERRED:land-lease` exceeds its tick limit. (`src/bead-pipeline.ts:2621-2666`.) |
| `BLOCKED:land-red-main` | Land red-main/andon refusal is terminal after `DEFERRED:land-red-main` exhausts. (`src/bead-pipeline.ts:2753-2754`.) |
| `BLOCKED:land-parent` | Exact-parent-changed but candidate parent is already origin/main; this retry ends at the deferral limit. (`src/bead-pipeline.ts:2756-2763`.) |
| `BLOCKED:land-reservation` | Land reports a reservation conflict; this retry ends at the deferral limit. (`src/bead-pipeline.ts:2775-2776`.) |
| `BLOCKED:parent-moved` | Reparent machinery fails, or origin/main moves again after `MAX_REPARENTS`. (`src/bead-pipeline.ts:2795-2809,2766-2767`.) |
| `BLOCKED:land-${land.rc ?? "unknown"}` | Non-retryable land refusal uses the exact `land.rc` value or `unknown`; also the terminal fallback for `land-gate-tempfail`, `land-converge-busy`, and land `board-unavailable`. (`src/bead-pipeline.ts:2744-2750,2773-2779`.) |
| `BLOCKED:admit:concurrency-config` | Invalid `PIPELINE_MAX_AGENTS`; this is a direct blocked gate, not a deferred wait. (`src/bead-pipeline.ts:707-715`.) |
| `BLOCKED:admit:concurrency` | `DEFERRED:admit:concurrency` exceeds its tick limit. (`src/bead-pipeline.ts:712-715,3252-3303`.) |
| `BLOCKED:admit:disk-unreadable` | `DEFERRED:admit:disk-unreadable` exceeds its tick limit. (`src/bead-pipeline.ts:716-720,3252-3303`.) |
| `BLOCKED:admit:disk` | `DEFERRED:admit:disk` exceeds its tick limit. (`src/bead-pipeline.ts:716-723,3252-3303`.) |
| `BLOCKED:admit:load` | `DEFERRED:admit:load` exceeds its tick limit. (`src/bead-pipeline.ts:724-728,3252-3303`.) |
| `BLOCKED:admit:mount` | `DEFERRED:admit:mount` exceeds its tick limit; the verifier admission path also blocks on this code. (`src/bead-pipeline.ts:729-733,2882-2888,3252-3303`.) |
| `BLOCKED:verify-checkout` | Verifier checkout cannot be established. (`src/bead-pipeline.ts:2897`.) |
| `BLOCKED:verify-fail` | Independent verifier returns a fail outcome. (`src/bead-pipeline.ts:2935`.) |
| `BLOCKED:close-gate` | Close gate rejects the verified result. (`src/bead-pipeline.ts:2956`.) |
| `BLOCKED:verify-refused` | Verifier returns a refused/indeterminate result that the verification path does not accept. (`src/bead-pipeline.ts:2968-2976`.) |
| `BLOCKED:live-replay-fail` | Live acceptance replay fails. (`src/bead-pipeline.ts:3074,3079`.) |
| `BLOCKED:needs-spec` | Required acceptance/spec is absent or invalid. (`src/bead-pipeline.ts:3114,3541-3547`.) |
| `BLOCKED:live-tick` | Live box tick fails. (`src/bead-pipeline.ts:3122`.) |
| `BLOCKED:no-builder-checkout` | Diff-path reservation cannot locate a builder checkout. (`src/bead-pipeline.ts:3314-3319`.) |
| `BLOCKED:diff-unreadable` | Candidate diff paths cannot be read. (`src/bead-pipeline.ts:3321-3323`.) |
| `BLOCKED:empty-diff` | Approved candidate touches no paths. (`src/bead-pipeline.ts:3325-3327`.) |
| `BLOCKED:reservation` | Reservation release/reserve is refused without a retryable another-holder/Board condition, or retryable reservation waits exhaust. (`src/bead-pipeline.ts:3341-3373,3252-3303`.) |
| `BLOCKED:rework-exhausted` | Reviewer requests a rework beyond the in-run rework cap. (`src/bead-pipeline.ts:3705-3712`.) |
| `BLOCKED:land-fresh-gate-red` | Land fresh-gate rework machinery returns the terminal refusal. (`src/bead-pipeline.ts:2551-2571,3781`.) |
| `BLOCKED:REVIEWER_EQUALS_BUILDER` | Independence validation rejects identical builder and reviewer identities. (`src/bead-pipeline.ts:561-579,3567-3571`.) |
| `BLOCKED:VERIFIER_NOT_INDEPENDENT` | Independence validation rejects verifier identity/model setup. (`src/bead-pipeline.ts:561-579,3567-3571`.) |
| `BLOCKED:ROLE_IS_SEAT` | Independence validation rejects a role that is the driver seat. (`src/bead-pipeline.ts:561-579,3567-3571`.) |
| `BLOCKED:REVIEW_MODEL_EQUALS_BUILD_MODEL` | Required distinct reviewer model check fails. (`src/bead-pipeline.ts:561-579,3567-3571`.) |
| `BLOCKED:COMMENT_FAILED` | In-review comment refusal reaches the run-level `PipelineRefusal` wrapper. (`src/bead-pipeline.ts:826,3831-3848`.) |
| `BLOCKED:OVERLAY_MISSING` | Role overlay is missing and the run-level catch wraps the refusal code. (`src/bead-pipeline.ts:1273,3831-3848`.) |
| `BLOCKED:ROLE_TIMEOUT` | Role timeout refusal reaches the run-level catch. (`src/bead-pipeline.ts:1333,3831-3848`.) |
| `BLOCKED:ROLE_FAILED` | Role process failure reaches the run-level catch. (`src/bead-pipeline.ts:1336,3831-3848`.) |
| `BLOCKED:ROLE_NO_RESULT` | Role result is absent/invalid and reaches the run-level catch. (`src/bead-pipeline.ts:1345,1348,3831-3848`.) |
| `BLOCKED:NO_BUILDER_CHECKOUT` | Builder checkout is missing at builder station. (`src/bead-pipeline.ts:1792`.) |
| `BLOCKED:BUILDER_NOT_DONE` | Builder result is not done. (`src/bead-pipeline.ts:1804-1805,3831-3848`.) |
| `BLOCKED:BUILDER_LABEL_MISMATCH` | Builder result label does not match. (`src/bead-pipeline.ts:1806-1808,3831-3848`.) |
| `BLOCKED:BUILDER_BAD_SHA` | Builder candidate SHA is invalid. (`src/bead-pipeline.ts:1809-1811,3831-3848`.) |
| `BLOCKED:CANDIDATE_NOT_DESCENDANT` | Candidate is not a descendant of the expected parent. (`src/bead-pipeline.ts:1817-1820,3831-3848`.) |
| `BLOCKED:CANDIDATE_DIFF_UNREADABLE` | Candidate diff cannot be read. (`src/bead-pipeline.ts:1821-1823,3831-3848`.) |
| `BLOCKED:CANDIDATE_ESCAPES_PATHS` | Candidate changes paths outside the declared boundary. (`src/bead-pipeline.ts:1824-1827,3831-3848`.) |
| `BLOCKED:CONTROL_FAILED` | A control command fails. (`src/bead-pipeline.ts:1830-1837,3831-3848`.) |
| `BLOCKED:PLANTED_NOT_CAUGHT` | A planted failure is not caught. (`src/bead-pipeline.ts:1841-1844,3831-3848`.) |
| `BLOCKED:PLANTED_MISMATCH` | Planted-control result does not match the expected result. (`src/bead-pipeline.ts:1845-1851,3831-3848`.) |
| `BLOCKED:BEAD_UNREADABLE` | Bead data cannot be read for review. (`src/bead-pipeline.ts:2015-2021,3831-3848`.) |
| `BLOCKED:REVIEWER_LABEL_MISMATCH` | Reviewer result label does not match. (`src/bead-pipeline.ts:2106-2109,3831-3848`.) |
| `BLOCKED:REVIEW_DIFF_MISMATCH` | Reviewer result names a different diff. (`src/bead-pipeline.ts:2110-2116,3831-3848`.) |
| `BLOCKED:REVIEWER_RESULT_INCOMPLETE` | Reviewer result is incomplete. (`src/bead-pipeline.ts:2117-2124,3831-3848`.) |
| `BLOCKED:REVIEWER_BAD_VERDICT` | Reviewer verdict is not accepted. (`src/bead-pipeline.ts:2125-2134,3831-3848`.) |
| `BLOCKED:IN_REVIEW_FAILED` | Tracker transition to in-review fails. (`src/bead-pipeline.ts:2349,3831-3848`.) |
| `BLOCKED:LAND_SHA_UNKNOWN` | Land exits success but no landed SHA can be established. (`src/bead-pipeline.ts:2724-2739,3831-3848`.) |
| `BLOCKED:VERIFIER_LABEL_MISMATCH` | Verifier result label does not match. (`src/bead-pipeline.ts:2910-2914,3831-3848`.) |
| `BLOCKED:VERIFIER_WRONG_SHA` | Verifier result names the wrong SHA. (`src/bead-pipeline.ts:2915-2919,3831-3848`.) |
| `BLOCKED:VERIFIER_WORKSPACE_EQUALS_BUILDER` | Verifier and builder workspaces are not independent. (`src/bead-pipeline.ts:2920-2923,3831-3848`.) |
| `BLOCKED:VERIFIER_SAW_BUILDER_RESULT` | Verifier result says it saw the builder result. (`src/bead-pipeline.ts:2924-2926,3831-3848`.) |
| `BLOCKED:VERIFIER_BAD_VERDICT` | Verifier verdict is invalid. (`src/bead-pipeline.ts:2927-2937,3831-3848`.) |
| `BLOCKED:VERIFIER_IS_SEAT` | Verifier identity is the driver seat. (`src/bead-pipeline.ts:2945,3831-3848`.) |
| `BLOCKED:${error.code}` | Run-level catch preserves a code already prefixed `BLOCKED:` and wraps other `PipelineRefusal` codes. This is the generic template; the specific station codes above are the concrete state-bearing cases in this conveyor slice. (`src/bead-pipeline.ts:3831-3848`.) |
| `BLOCKED:serve-error` | Serve catches a run exception and returns this top-level result state; it is not written as a per-bead ledger state. (`src/bead-pipeline.ts:4438-4441`.) |

The run-level catch inserts `PipelineRefusal.code` without case normalization when it forms `BLOCKED:<code>`. Preserve the exact uppercase source codes shown in the preceding rows. (`src/bead-pipeline.ts:3831-3848`.)

### 4.2 `PARKED:*`

| State | Emitting site / condition |
|---|---|
| `PARKED:provider-refusal` | Provider refusal from builder/reviewer/verifier role path; the role is parked rather than retried through a provider fallback at those catch sites. (`src/bead-pipeline.ts:3633-3635,3668-3670,3700-3702,3798-3800`.) |
| `PARKED:budget-exhausted` | Budget exhaustion in the run-level catch. (`src/bead-pipeline.ts:3837-3838`.) |
| `PARKED:awaiting-install` | Verification passed but a live acceptance box awaits installation before its replay can run. (`src/bead-pipeline.ts:2994,3003`.) |

## 5. On-disk formats

### 5.1 Per-bead ledger and temporary write

`ledgerPathFor(resultDir, bead)` validates the bead as `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` and returns `<resultDir>/<bead>.json`. `readLedger` reads JSON, accepts only an object with `v === 1`, normalizes its v1 fields, and otherwise returns `null`. `writeLedgerAtomic` sets `updatedAt`, writes pretty JSON plus a newline to `<ledgerPath>.tmp.<randomUUID()>`, then renames that temporary path over the ledger path. (`src/bead-pipeline.ts:306-329`.)

The `.tmp.<uuid>` path is a write temporary, not an archive format. The schema version remains `1` in the current source. (`src/bead-pipeline.ts:35-39,324-329`.)

### 5.2 Attempt archive and restart behavior

The archive path is `<resultDir>/<bead>.attempt<N>.json`, where `N` is the terminal ledger's current `attempt`. Archive is refused if that destination already exists. Before removing a builder checkout, `prepareNewAttempt` saves its HEAD under `refs/omp-kit/pipeline/<bead>/attempt<N>` and snapshots dirty/untracked builder work; it records the archive event in the ledger and renames the ledger to the archive path. Role result files are not copied into this archive. (`src/bead-pipeline.ts:3376-3437`.)

The resumed run uses the same `<bead>.json` path. Role result files use separate per-role names and stale result files are removed before a new spawn. (`src/bead-pipeline.ts:3475-3530,1019-1021,1288-1290`.)

### 5.3 Land lease

The repo-wide land lease path is `<git-common-dir>/omp-kit/land-lease.json`; when `--git-common-dir` cannot be obtained, the code falls back to the absolute git dir. The `omp-kit` directory is made with mode `0700`. The JSON object has exactly these fields:

```json
{"pid":123,"start":"<process-start-token>","bead":"<bead-id>","at":"<ISO timestamp>"}
```

It is written with `flag: "wx"` and mode `0600`. On read, `pid` must be a positive integer and `start` a nonempty string; absent/non-string `bead` and `at` become empty strings. Release unlinks only when both `pid` and `start` match the lease holder. (`src/bead-pipeline.ts:2584-2598,2604-2673`.)

### 5.4 Cancellation request — unlanded only

The unlanded request file is `<ledgerPath>.cancel` (not a `.json` suffix). Its written JSON object has exactly these fields:

```json
{"reason":"<operator reason>","by":"<operator identity>","attempt":1,"at":"<ISO timestamp>"}
```

The reader applies a request only when its `attempt` equals the current ledger attempt; a blank/missing `reason` becomes `"no reason recorded"`, a blank/missing `by` becomes `"unknown"`, and the reader ignores `at`. A stale request from an earlier attempt is ignored. It is removed only after cancellation cleanup completes. This file and behavior are in the unlanded `cancel-76zaf` change, not in the current source. (`cancel-76zaf/src/bead-pipeline.ts:618-631,333-361,4894-4896,3305-3375`.)

That unlanded version also adds optional ledger field `driver: { pid: number; start: string; shared: boolean }`, with the driver identity set when cancellation is armed; `shared` prevents signalling a driver shared by serve, and empty `start` means the identity cannot be proven. It is not part of current `PipelineLedger`. (`cancel-76zaf/src/bead-pipeline.ts:202-207,3176-3179,3741-3744`.)

### 5.5 Role result files

Each role result path is `<resultDir>/<bead>.<role>.result.json`, where role is builder, reviewer, or verifier. The driver removes a stale file before spawn and reads/validates the newly written file afterward. (`src/bead-pipeline.ts:1019-1021,1288-1290,1339-1360`.)

The role result object is `RoleFile` with these exact field names and types:

```ts
{
  v: number;
  bead: string;
  role: string;
  agent: string;
  model: string;
  attempt: number;
  parentSha: string;
  verdict: string;
  candidateSha?: string;
  landedSha?: string;
  diffSha256?: string;
  independence?: {
    wroteChange?: boolean;
    wroteFixture?: boolean;
    priorRoles?: string[];
  };
  commands?: { cmd: string; rc: number; outputSha256?: string }[];
  control?: { cmd: string; rc: number };
  planted?: { cmd: string; rc: number };
  usage?: { calls?: number | null; tokens?: number | null };
  findings?: string[];
}
```

(`src/bead-pipeline.ts:999-1017`.)

### 5.6 Serve spend state

`<resultDir>/.serve-spend.json` stores the last serve spend-gate record, plus `at`. Its exact record fields are:

```ts
{
  usedFraction: number | null;
  resetsAt: number | null;
  line: number;
  concurrency: number;
  reason: "under-line" | "over-line" | "released" | "reset" | "UNKNOWN";
  at: string;
}
```

The reader uses only numeric finite `usedFraction` as the previous meter reading. Writes are best-effort; failure loses reset detection, not the already-decided gate. (`src/bead-pipeline.ts:4287-4294,4330-4348`.)

### 5.7 Andon and break-glass

The current pipeline driver does not read or write a dedicated Andon marker file. In the land refusal text, it checks for `RED MAIN`, `ANDON`, `RELEASE VERDICT`, `MAIN-ROLE`, `LAND_MAIN`, or `REDMAIN`; that text match is the `land-red-main` deferral/blocked path. (`src/bead-pipeline.ts:2751-2755`.)

The land digest reads `<absolute-git-dir>/omp-kit/break-glass.jsonl`. Each accepted row has exact fields `bead: string`, `sha: string`, `actor: string`, and `at: string`; malformed/torn rows are skipped, and the digest keeps rows from the last seven days. This is a read input, not an Andon file written by the conveyor. (`src/land.ts:2532-2539,2548,2616-2648`; pipeline use: `src/bead-pipeline.ts:3855-3860,3915-3926`.)

### 5.8 Inline replay evidence

`RunEvidence` is stored inside the ledger's optional `replayEnv` field; it is not a separate result file. The record contains exact keys `sha`, `rc`, `timedOut`, `pass`, `fail`, and `output`; output is capped to the last 8,000 characters. (`src/bead-pipeline.ts:117-125,187-192,2412-2414`.)

## 6. Invariants

1. **Ledger identity and version:** one main ledger path is derived from the validated bead id, and current readers accept only v1. Invalid JSON or a different version is treated as unreadable (`null`), not silently migrated. (`src/bead-pipeline.ts:306-320`.)
2. **Durable ledger writes:** every atomic ledger write refreshes `updatedAt`, serializes the ledger as pretty JSON with a trailing newline, and renames a UUID temporary file over the current path. (`src/bead-pipeline.ts:324-329`.)
3. **Reservation `pending` is not one generic retry bit:** for `ADMITTED`, pending means the reserve may not have completed; never release that unproven hold, and let the next reserve under the same holder settle it. For `RESERVING`/`LANDING`, pending means the old hold may exist; the next tick releases then reserves once. (`src/bead-pipeline.ts:168-175,893-910,3341-3373,3588-3617`.)
4. **Do not stack reservations:** when moving a hold, release the old holder first; persist the new holder and `pending: true` before issuing reserve; after success set `pending: false`. (`src/bead-pipeline.ts:3333-3373`.)
5. **Reservation ownership is explicit:** `reservation.holder` is the `AGENT_NAME` under which reserve/release executes. Initial declared paths are held by the builder label; post-approval candidate diff paths are transferred to the seat before land. (`src/bead-pipeline.ts:164-171,893-910,3305-3330,3341-3373`.)
6. **Declared and inferred paths differ:** a nonempty declared `paths` list is reserved at admission. With no declared paths, the driver derives the candidate diff after review, reserves those paths before land, and persists the derived list into `ledger.paths`. (`src/bead-pipeline.ts:151,890-910,3314-3330`.)
7. **Claim release is conditional on ownership:** release a claim only when the current assignee is the builder label owned by this run; do not clear or mutate another holder's claim. When release is due, return the bead to `open` without an assignee; claim/status update failure falls back to clearing the assignee separately. (`src/bead-pipeline.ts:3153-3223`.)
8. **Terminal custody and claims are settled before reporting:** terminal handling releases the owned reservation/checkout custody before claim/comment handling. `CLOSED` does not create a blocker comment; a deferred result is not converted to a blocker post. (`src/bead-pipeline.ts:3226-3249,3252-3303`.)
9. **Deferral does not mean terminal:** `DEFERRED:*` is not terminal, is excluded from active-role counting, retains the resume station and tick series, and resumes from the exact `DEFER_RESUME_STATE` map. (`src/bead-pipeline.ts:581-598,3252-3303,3511-3526`.)
10. **Reservation deferral preserves only proven or intentionally pending custody:** a competing holder's granted partial reservation is released before waiting; if the Board did not confirm an admission reserve, its pending record is preserved and never released as proven. (`src/bead-pipeline.ts:893-910,3271-3282,3341-3370`.)
11. **Acceptance close requires driver evidence:** exactly one disposition is maintained for each acceptance box. Only driver-replayed evidence can satisfy a close requirement; role-reported evidence alone is not proof of a successful driver replay. (`src/bead-pipeline.ts:88-115,2280-2290,2925-2937`.)
12. **Reviewer and verifier are independent checks:** a reviewer is checked against builder identity/model policy; the verifier cannot be the seat, cannot reuse builder workspace, and must not report seeing the builder result. (`src/bead-pipeline.ts:561-579,2920-2926,2945`.)
13. **Candidate lineage is constrained:** the builder candidate must be a descendant of the recorded parent and stay within the declared path boundary; reparenting is accepted without a new review only when its full-index diff remains byte-identical to the reviewed diff. (`src/bead-pipeline.ts:1817-1837,2786-2855`.)
14. **Attempt archival preserves recoverable work:** before removing builder checkout, preserve its head under the attempt ref and snapshot dirty/untracked work; refuse archive collision rather than overwrite an existing attempt archive. (`src/bead-pipeline.ts:3376-3437`.)
15. **Role result files are attempt-scoped:** delete the previous role result before spawn; the driver validates the new result against bead, role, attempt, parent, model, identity and expected verdict fields before using it. (`src/bead-pipeline.ts:999-1017,1288-1290,1339-1360`.)
16. **Land lease release is holder-specific:** only unlink a lease when both process id and process start token match the acquiring process, preventing a reused PID from releasing another land's lease. (`src/bead-pipeline.ts:2669-2673`.)
17. **Andon text is not an independent persisted state file:** land refusal markers are classified from command output; break-glass is the separate JSONL input described in §5.7. (`src/bead-pipeline.ts:2751-2755`; `src/land.ts:2532-2539,2616-2648`.)
18. **Unlanded cancellation is an irreversible terminal contract:** once cancellation cleanup records `CANCELLED:*`, writes cannot replace it with another state, it cannot be resumed as work, and the request is removed only after cleanup succeeds. The unique unlanded builder commit is preserved. This invariant applies only after that change lands. (`cancel-76zaf/src/bead-pipeline.ts:333-361,3305-3375`.)

## 7. CLI surface — pass 3

### 7.1 Commands, argument types, defaults, and validation

The current public grammar is `omp-kit pipeline run|serve|digest|resume|stats [FLAGS] [--json]`; `cancel` below is only in the near-future, unlanded checkout. Values are parsed as strings, then the command handler applies the numeric or semantic validation noted below. A repeatable value flag is accumulated as newline-separated values. Global flags available on each command are `--json` (machine output), `--robot` (JSON without interaction), `--no-color`, and `--help`/`-h`; `--json` and `--robot` select the same result envelope. (`src/commands.ts:10-20,305-311,915-971`; `src/cli.ts:348-395`.)

| Subcommand | Usage |
|---|---|
| `run` | `omp-kit pipeline run --bead ID --repo PATH --parent SHA --paths P [--paths P...] --result-dir DIR [--json]` (`--parent` and `--paths` are optional in the handler despite this help synopsis). (`src/commands.ts:916-934`.) |
| `serve` | `omp-kit pipeline serve --repo PATH --result-dir DIR [--once] [--max-concurrent N] [--json]`. (`src/commands.ts:935-952`.) |
| `digest` | `omp-kit pipeline digest --result-dir DIR [--json]`. (`src/commands.ts:953-957`.) |
| `resume` | `omp-kit pipeline resume --bead ID --result-dir DIR [--json]`. (`src/commands.ts:958-966`.) |
| `stats` | `omp-kit pipeline stats --result-root DIR [--json]`. (`src/commands.ts:967-970`.) |
| `cancel` *(near-future, unlanded)* | `omp-kit pipeline cancel --bead ID --result-dir DIR --reason TEXT [--json]`. (`cancel-76zaf/src/commands.ts:971-980`.) |

In tables below, “string” is the CLI parser type; “number” means a string parsed by the handler as a finite JavaScript number. Switches are boolean and default off. There is no command-specific default for a missing required value: the handler returns the cited refusal. (`src/commands.ts:10-20`; `src/cli.ts:357-394`.)

**`run` flags** (`src/commands.ts:916-934`; defaults/validation: `src/bead-pipeline.ts:401-458,4131-4207`):

| Flag | Type | Default / environment fallback | Validation or behavior |
|---|---|---|---|
| `--bead ID` | string | required | Bead ID is later constrained to `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. |
| `--repo PATH` | string | required | Repository root for tracker and landing operations. |
| `--parent SHA` | string | `origin/main` if omitted | Explicit value must be 7–64 hexadecimal characters; otherwise `origin/main` must resolve to such a SHA. |
| `--paths PATH` | repeatable string | omitted means read the bead's `paths:` declaration; no env fallback | Each occurrence contributes an owned path; parser joins repetitions with `\n`. |
| `--actor NAME` | string | `AGENT_NAME` | Whitespace-only/missing seat refuses before admission. |
| `--lead NAME` | string | `PIPELINE_LEAD`, then seat | Trimmed; empty resolves to the seat. |
| `--builder-label LABEL` | string | `<seat>-builder-<bead>` | Identity is checked against the other role labels. |
| `--reviewer-label LABEL` | string | `<seat>-reviewer-<bead>` | Must be distinct from builder. |
| `--verifier-label LABEL` | string | `<seat>-verifier-<bead>` | Must be distinct from builder, reviewer, and seat. |
| `--builder-model MODEL` | string | `PIPELINE_BUILDER_MODEL`, then `PIPELINE_MODEL`, then the seat profile model | Model list may be comma-separated ordered fallbacks; no implicit provider is invented. |
| `--reviewer-model MODEL` | string | `PIPELINE_REVIEWER_MODEL`, then `PIPELINE_MODEL`, then the seat profile model | Same model-list behavior. |
| `--verifier-model MODEL` | string | `PIPELINE_VERIFIER_MODEL`, then `PIPELINE_MODEL`, then the seat profile model | Same model-list behavior. |
| `--require-distinct-review-model` | bool | false | Refuses if reviewer and builder model are equal. |
| `--new-attempt` | bool | false | Requires a terminal, retryable ledger and bead status `open` or `blocked`; refusal leaves the attempt unchanged. |
| `--result-dir DIR` | string | `PIPELINE_RESULT_DIR` | Required if the env value is absent. |
| `--timeout-s N` | string → number | `PIPELINE_TIMEOUT_S`, else 600 seconds | Must be finite and `> 0`. |
| `--board-channel CHANNEL` | string | `PIPELINE_BOARD_CHANNEL`, else null | No additional value validation. |

The role labels are derived by the documented templates, and the model fallback order/profile lookup is implemented at the cited lines. `PIPELINE_BUILDER_MAX_TOKENS`, `PIPELINE_REVIEWER_MAX_TOKENS`, and `PIPELINE_VERIFIER_MAX_TOKENS` are also read by the driver (defaults 4,000,000 / 2,000,000 / 2,000,000; finite positive values are floored), but the corresponding `--builder-max-tokens`, `--reviewer-max-tokens`, and `--verifier-max-tokens` flags are absent from the public `run` grammar. The handler has a validation branch for those flags, but the CLI parser rejects them before the handler; do not treat them as supported flags in a Rust CLI parity surface. (`src/bead-pipeline.ts:470-488,4164-4175`; `src/commands.ts:916-934`; `src/cli.ts:375-394`.) Likewise, `runOne` checks a `--seat` fallback, but `--seat` is only declared for `serve`, so it is not a public `run` flag. (`src/bead-pipeline.ts:4182-4184`; `src/commands.ts:916-952`.)

**`serve` flags** (`src/commands.ts:935-952`; handler defaults/validation: `src/bead-pipeline.ts:4131-4143,4376-4415`):

| Flag | Type | Default / environment fallback | Validation or behavior |
|---|---|---|---|
| `--repo PATH` | string | required | Repository containing the beads. |
| `--actor NAME` | string | `AGENT_NAME` | Must resolve to a nonblank seat. |
| `--seat NAME` | string | alias after `--actor`; then `AGENT_NAME` | Same seat identity; `--actor` wins when both are supplied. |
| `--lead NAME` | string | `PIPELINE_LEAD`, then seat | No separate validation. |
| `--builder-model MODEL`, `--reviewer-model MODEL`, `--verifier-model MODEL` | string each | respective `PIPELINE_<ROLE>_MODEL`, then `PIPELINE_MODEL`, then seat profile model | Same model-list and profile rules as `run`. |
| `--require-distinct-review-model` | bool | false | Refuses when reviewer model equals builder model. |
| `--max-concurrent N` | string → number | `PIPELINE_MAX_CONCURRENT`, else 5 | Finite and at least 1; handler does not require an integer. |
| `--reserve F` | string → number | `PIPELINE_RESERVE`, else 0.10 | Finite and `0 <= F < 1`. |
| `--provider P` | string | builder model's provider prefix; undefined if no builder model resolves | Provider passed to the usage-meter read. |
| `--once` | bool | false | One bounded pass, then exit. |
| `--interval-s N` | string → number | `PIPELINE_SERVE_INTERVAL_S`, else 60 seconds | A finite positive value is used; absent, nonfinite, zero, or negative values fall back to 60 rather than refuse. |
| `--result-dir DIR` | string | `PIPELINE_RESULT_DIR` | Required if env value is absent. |
| `--timeout-s N` | string → number | `PIPELINE_TIMEOUT_S`, else 600 seconds | Must be finite and `> 0`. |
| `--board-channel CHANNEL` | string | `PIPELINE_BOARD_CHANNEL`, else null | No additional value validation. |

**`digest` flags** (`src/commands.ts:953-957`; handler: `src/bead-pipeline.ts:4131-4143,4593-4614`):

| Flag | Type | Default / environment fallback | Validation or behavior |
|---|---|---|---|
| `--result-dir DIR` | string | `PIPELINE_RESULT_DIR` | Required if env value is absent. |
| `--lead NAME` | string | `PIPELINE_LEAD`, then `AGENT_NAME`, then literal `lead` | No additional validation. |
| `--board-channel CHANNEL` | string | `PIPELINE_BOARD_CHANNEL`, else null | Accepted by grammar/base options but ignored by digest. |

There is no public `digest --timeout-s` flag (although `PIPELINE_TIMEOUT_S` is consumed by its shared base-options routine). `--post` is not in the public grammar; a legacy handler check returns `POST_REMOVED` if called with it, but the normal parser rejects it first. (`src/commands.ts:953-957`; `src/bead-pipeline.ts:4137-4142,4601-4605`; `src/cli.ts:375-394`.)

**`resume` flags** (`src/commands.ts:958-966`; handler: `src/bead-pipeline.ts:4617-4658`):

| Flag | Type | Default / environment fallback | Validation or behavior |
|---|---|---|---|
| `--bead ID` | string | required | Identifies an existing ledger; ID validation is the same 1–64-character pattern as `run`. |
| `--result-dir DIR` | string | `PIPELINE_RESULT_DIR` | Required if env value is absent. |
| `--repo PATH` | string | ledger's recorded repo | Override only. |
| `--actor NAME` | string | ledger's recorded seat | Override only; not `AGENT_NAME` by default. |
| `--lead NAME` | string | ledger's recorded lead | Override only; not `PIPELINE_LEAD` by default. |
| `--board-channel CHANNEL` | string | explicit flag, then `PIPELINE_BOARD_CHANNEL`, then ledger value | Override only. |
| `--timeout-s N` | string → number | `PIPELINE_TIMEOUT_S`, else 600 seconds | Must be finite and `> 0`. |

Resume uses the ledger's role models, labels, parent, path list, distinct-model policy, and attempt; there are no public role-model override flags on `resume`. (`src/bead-pipeline.ts:4634-4655`.)

**`stats` flags** (`src/commands.ts:967-970`; handler: `src/bead-pipeline.ts:4662-4672`):

| Flag | Type | Default / environment fallback | Validation or behavior |
|---|---|---|---|
| `--result-root DIR` | string | `PIPELINE_RESULT_DIR` | Required if env value is absent. |
| `--result-dir DIR` | string | alias for `--result-root`; otherwise `PIPELINE_RESULT_DIR` | Same behavior as `--result-root`; no path validation before reading. |

**`cancel` flags (near-future, unlanded only)** (`cancel-76zaf/src/commands.ts:971-979`; handler: `cancel-76zaf/src/bead-pipeline.ts:4876-4929`):

| Flag | Type | Default / environment fallback | Validation or behavior |
|---|---|---|---|
| `--bead ID` | string | required | Same bead-ID validation as `run`. |
| `--result-dir DIR` | string | `PIPELINE_RESULT_DIR` | Required if env value is absent. |
| `--reason TEXT` | string | required | A blank/whitespace-only value is treated as absent; recorded as the operator's reason. |
| `--actor NAME` | string | `AGENT_NAME`, then literal `unknown` | No additional validation. |
| `--repo PATH` | string | ledger's repo | Needed as an absolute path if the ledger stores a relative repo path. |
| `--roles-gone` | bool | false | Required on a retry after the previous cancel SIGKILLed the driver; operator confirms its role processes are gone. |
| `--timeout-s N` | string → number | `PIPELINE_TIMEOUT_S`, else 600 seconds | Must be finite and `> 0`. |

### 7.2 Environment read by the driver

`cleanEnv` copies defined process environment values. The entries below are the driver’s explicit `PIPELINE_*` reads plus the dynamic executable overrides; an override is used only when nonblank, otherwise its listed executable default is selected. (`src/bead-pipeline.ts:284-304`.)

| Environment variable | Default / validation | Meaning |
|---|---|---|
| `PIPELINE_RESULT_DIR` | No default; command must supply a result directory if absent. | Shared fallback for run/serve/digest/resume/stats and unlanded cancel. (`src/bead-pipeline.ts:4131-4136,4662-4667`; `cancel-76zaf/src/bead-pipeline.ts:4876-4896`.) |
| `PIPELINE_TIMEOUT_S` | 600; CLI base-options validation requires finite `> 0`. | Overall subprocess deadline unless command option/explicit run option supersedes it. (`src/bead-pipeline.ts:35-39,4137-4143,3475-3479`.) |
| `PIPELINE_LEAD` | Run/serve default to seat; digest falls through to `AGENT_NAME`, then `lead`. | Lead identity for pipeline posts/digest. (`src/bead-pipeline.ts:3505-3506,4390,4606`.) |
| `PIPELINE_BOARD_CHANNEL` | Null when absent. | Default channel; digest accepts but does not use the channel. (`src/bead-pipeline.ts:4131-4143,4601-4614`.) |
| `PIPELINE_MAX_CONCURRENT` | 5; finite and `>= 1` for `serve`. | Maximum concurrently active beads for one serve pool. (`src/bead-pipeline.ts:4391-4395`.) |
| `PIPELINE_RESERVE` | 0.10; finite and `0 <= value < 1` for `serve`. | Spend reserve fraction; used with the provider usage fraction to gate starts. (`src/bead-pipeline.ts:4396-4400,4363-4373`.) |
| `PIPELINE_SERVE_INTERVAL_S` | 60; finite positive values accepted; invalid/nonpositive resets to 60. | Delay between serve-loop passes. (`src/bead-pipeline.ts:4412-4415`.) |
| `PIPELINE_MAX_AGENTS` | 5; finite and `>= 1`, otherwise admission reports `admit:concurrency-config`. | Per-result-directory cap on concurrent role agents, including reviewer/verifier. (`src/bead-pipeline.ts:36,610-625,707-714`.) |
| `PIPELINE_DISK_NEED_BYTES` | 10 GiB; only a finite positive number activates the threshold. | Minimum free bytes under the result directory before role spawn; invalid/nonpositive values do not trigger that comparison. (`src/bead-pipeline.ts:35-39,716-723`.) |
| `PIPELINE_FAKE_LOAD1`, `PIPELINE_FAKE_NCPU`, `OMP_KIT_CPU_BUSY_FAKE` | If absent use host 1-minute load, CPU count and a live per-core CPU tick sample. | Explicit admission-probe inputs; load gate defers when measured CPU busy is at least 80% or finite load1 is at least 3.75 × finite positive CPU count; the no-CPU-reading fallback uses 2.5×. (`src/bead-pipeline.ts:1144-1149`, `src/kitlib/load.ts`.) |
| `PIPELINE_CHECKOUT_ROOT` | Absent/blank uses the mount named by `ovnfs status`; no named/configured mount means the comparison passes. | Expected ovnfs checkout mount root; a configured root must match the named mount, and `df` must report it as a mount point. (`src/bead-pipeline.ts:653-683`.) |
| `PIPELINE_SBH_ADAPTER` | Enabled unless exactly `"0"`. | Optional advisory probe `sbh check --need 10G`; unavailable/refused advisory does not replace the portable `df` gate. (`src/bead-pipeline.ts:737-744`.) |
| `PIPELINE_CHECKOUT_WAIT_S` | 5 seconds; finite nonnegative accepted, otherwise 5. | Bound for waiting until a new checkout's `.git` path appears; polling interval is 100 ms. (`src/bead-pipeline.ts:360-385`.) |
| `PIPELINE_DEFER_MAX_TICKS` | 120; only nonnegative integer accepted, otherwise 120. | Consecutive deferral limit. (`src/bead-pipeline.ts:590-596`.) |
| `PIPELINE_REVIEWER_TIMEOUT_S`, `PIPELINE_VERIFIER_TIMEOUT_S` | If absent/invalid/nonpositive, `max(60, floor(PIPELINE_TIMEOUT_S / 3))`; valid override is capped at overall timeout. | Role-specific reviewer/verifier wall-clock caps; builder uses the whole overall timeout. (`src/bead-pipeline.ts:1022-1034`.) |
| `PIPELINE_ROLE_MAX_COST` | Unset/blank means no `--max-cost` option. | Trimmed optional per-role `omp` max-cost argument. (`src/bead-pipeline.ts:1275-1287`.) |
| `PIPELINE_BUILDER_MODEL`, `PIPELINE_REVIEWER_MODEL`, `PIPELINE_VERIFIER_MODEL` | No model default from these vars alone. | Role-specific model choice, after explicit flag and before generic model/profile fallback. (`src/bead-pipeline.ts:410-458`.) |
| `PIPELINE_MODEL` | No hardcoded model default. | Shared model fallback after role-specific env and before seat profile. Model lists may be comma-separated. (`src/bead-pipeline.ts:438-458`.) |
| `PIPELINE_BUILDER_MAX_TOKENS` | Unset/blank means no cap; a set value is a finite positive number, floored. | Builder token budget. (`src/bead-pipeline.ts:664-680`.) |
| `PIPELINE_REVIEWER_MAX_TOKENS` | Unset/blank means no cap; a set value is a finite positive number, floored. | Reviewer token budget. (`src/bead-pipeline.ts:664-680`.) |
| `PIPELINE_VERIFIER_MAX_TOKENS` | Unset/blank means no cap; a set value is a finite positive number, floored. | Verifier token budget. (`src/bead-pipeline.ts:664-680`.) |
| `PIPELINE_PASSING_CONTROL` | Bead's `control:` box command, else first acceptance command, else empty string. | Overrides the passing-control command read from acceptance criteria. (`src/bead-pipeline.ts:2011-2045`.) |
| `PIPELINE_PLANTED_FAILURE` | Bead's `planted:` box command, else empty string. | Overrides the planted-failure command read from acceptance criteria. (`src/bead-pipeline.ts:2011-2045`.) |
| `PIPELINE_KIT` | `omp-kit` | Driver executable override for kit subcommands. (`src/bead-pipeline.ts:294-297,868-870,2708-2719,2959-2963`.) |
| `PIPELINE_BR` | `br` | Tracker executable override. (`src/bead-pipeline.ts:869-870,2011-2015`.) |
| `PIPELINE_OVNFS` | `ovnfs` | Checkout-management executable override. (`src/bead-pipeline.ts:660-665,914-919`.) |
| `PIPELINE_OMP` | `omp` | Role runner and usage-meter executable override. (`src/bead-pipeline.ts:1287,4351-4358`.) |
| `PIPELINE_GIT` | `git` | Git executable override used by pipeline helpers. (`src/bead-pipeline.ts:1380,2076-2082`.) |
| `PIPELINE_PYTHON` | `python3` | Python executable override for the changed-path check. (`src/bead-pipeline.ts:1499`.) |
| `PIPELINE_BV` | `bv` | Candidate-order probe; falls back to `br ready` if it fails or yields no IDs. (`src/bead-pipeline.ts:4242-4271`.) |
| `PIPELINE_VB` | `vb` | Board executable fallback; superseded by nonblank `OMP_KIT_BOARD_CLI`. (`src/bead-pipeline.ts:299-304`.) |
| `PIPELINE_SBH` | `sbh` | Executable override for the advisory check. (`src/bead-pipeline.ts:740-744`.) |
| `PIPELINE_FRESH_GATE` | `<repo>/scripts/fresh-gate.sh` | Script path for rerunning the fresh gate after a RED land gate. (`src/bead-pipeline.ts:2544-2563`.) |

Other non-`PIPELINE_*` inputs read here: `AGENT_NAME` supplies the seat identity (and child process attribution); `OMP_PROFILES_DIR` overrides the profile directory, defaulting to `$HOME/.omp/profiles`; `HOME` is used only to derive that default. (`src/bead-pipeline.ts:401-406,415-435`.) The unlanded land child sets `OMP_KIT_PIPELINE_LAND=1` itself via the imported `PIPELINE_LAND_ENV` constant; this is an internal child-process marker, not an operator CLI option. (`src/land.ts:2537,2655`; `src/bead-pipeline.ts:31,2711-2719`.)

### 7.3 `--json` contract and exit statuses

`--json` and `--robot` serialize a compact JSON object followed by exactly one newline; stdout contains the envelope and stderr is empty. The envelope's insertion order is `ok`, `tool_version`, `data`, `meta`, `warnings`, `commands`, `errors`. `meta` is `{schema_version:"1",verification:...}`. `ok` is exactly `code === 0`; `tool_version` is the running kit version; `data` recursively sorts object keys lexicographically. Pipeline arrays preserve their source order. Warnings/commands default to `[]`; errors are sorted by `code`, then `message`, then `remediation`. Error objects serialize `code`, `message`, `remediation` in that order. (`src/output.ts:4-16,18-42,58-67`; `src/cli.ts:148-150,6382-6394`.)

All subcommands put `overall` inside `data` (there is no top-level `overall` or `verification`). Successful `run`/`resume` data contains `overall`, `bead`, `state`, `landed`, `verifier`, `tokens`, `detail`, `ledger`, and optional `deferred`; a normal terminal `BLOCKED:*`/`PARKED:*` result still has exit 0. `serve` data is `overall:"SERVED"`, `source`, `beads` (rows `bead,state,landed,verifier,tokens`), `deferred`, `needs_spec`, and `spend` (`usedFraction,resetsAt,line,concurrency,reason`). `digest` JSON data uses `overall:"OK"`, `digest`, `posted:false`, `break_glass`, `hand_tracker_writes`, and `deferred_ticks`; `stats` JSON data uses `overall:"OK"`, `rows`, `text` (each row has `model,role,attempted,firstPassApproveRate,verifiedCloseRate,medianTokensPerVerifiedClose`); unlanded cancel success uses `overall`/`state`, `bead`, `detail`, `problems`, and `ledger`. These handlers set `meta.verification` to `PERFORMED` on successful read/run results. (`src/bead-pipeline.ts:3951-4022,4201,4287-4294,4573-4586,4606-4614,4668-4672`; `cancel-76zaf/src/bead-pipeline.ts:5001-5009`.)

The common `refusal()` envelope is code 2 with `data:{"overall":"REFUSED"}`, one `{code,message,remediation}` entry in `errors`, and verification `UNVERIFIED`; parser refusals instead carry `data:{"overall":"NOT_RUN"}` and verification `NOT_RUN`. Unlanded cancel's incomplete cleanup is a special code-2 result with `data.overall:"INCOMPLETE"` and verification `PERFORMED`. (`src/bead-pipeline.ts:4103-4112`; `src/cli.ts:343-345`; `cancel-76zaf/src/bead-pipeline.ts:4954-4969,5001-5007`.)

| Process exit | Pipeline meaning |
|---|---|
| `0` | Handler success; also the expected result for `run` when its terminal state is `BLOCKED:*` or `PARKED:*` (the state is data, not an error code). |
| `1` | Uncaught handler failure becomes `HANDLER_FAILED` with `data.overall:"UNVERIFIED"` and a diagnostics-path remediation; an outer CLI failure prints `CLI_FAILURE: <message>` to stderr. |
| `2` | Parser/handler refusal, or unlanded cancel `INCOMPLETE`; see exact codes below. |
| `130` / `143` | Pipeline process interrupted by SIGINT / SIGTERM after registered run cleanup. |

The kit-wide exit table additionally names 3 (`unavailable`), 4 (`retryable`), and 77 (`not_run`); the pipeline handlers themselves declare only 0 and 2, with generic CLI exception handling producing 1. (`src/cli.ts:148-150,6339-6352,6443-6449`; `src/bead-pipeline.ts:3440-3447,4103-4107`.)

### 7.4 Refusal codes and exact messages

Parser refusals happen before the pipeline handler. The following text is emitted verbatim by the generic parser, with `${...}` denoting the corresponding runtime value; parser refusals use code 2, `NOT_RUN` data/verification, and the common envelope above. (`src/cli.ts:343-345,375-414,417-440`.)

| Code | Exact message | Exact remediation |
|---|---|---|
| `UNKNOWN_FLAG` | `Unknown flag: ${name}` | If one unique one-edit correction exists: `Use ${hint} exactly; run omp-kit --help for grammar.` Otherwise: `Run omp-kit --help for valid flags.` |
| `MISSING_VALUE` | `${name} needs ${flag.value}` | `Use ${name} ${flag.value}.` |
| `UNEXPECTED_VALUE` | `${name} does not take a value` | `Use ${name} without a value.` |
| `UNKNOWN_SUBCOMMAND` | `Unknown subcommand: ${bad}` | `Try ${route(hints[0]!)} exactly${hints.length > 1 ? \` (or ${hints.slice(1).map(route).join(", ")})\` : ""}; no command was run.` when a nearest command exists; otherwise `Run omp-kit --help; no command was run.` where `route(name)` is `omp-kit pipeline ${name}`. |
| `INVALID_FLAG` | `${flag} is not valid for ${command.name}` | `Run omp-kit help ${parent ? \`${parent.name} \` : ""}${command.name}.` |
| `UNEXPECTED_SEPARATOR` | `The \`--\` command separator is supported only by heavy, save or rch lease` | `Pass child arguments only to heavy, save or rch lease; no child command was run.` |
| `UNEXPECTED_ARGUMENT` | `Unexpected argument: ${rest[0]}` | `Run omp-kit help ${command.name}.` |
| `MISSING_ARGUMENT` | `${command.name} needs ${command.argument}` | `Run omp-kit help ${command.name}.` |
| `INVALID_FLAG` for `--info` | `--info is a standalone global request` | `Run omp-kit --info.` |

The command's own direct refusal envelopes and fixed remediation strings are below. For `run`, internal `PipelineRefusal`s whose codes are `MODEL_REQUIRED`, `NO_SEAT_IDENTITY`, `MISSING_FLAG`, `INVALID_FLAG`, `INVALID_BEAD`, `INVALID_BUDGET`, `PARENT_UNRESOLVED`, or `NEW_ATTEMPT_REFUSED` become code-2 refusal errors with remediation `Fix the flags or environment; nothing ran.` Other run-stage `PipelineRefusal`s become a code-0 `BLOCKED:<code>` data result with `detail` equal to the original message, not an `errors[]` refusal. Internal `PROVIDER_REFUSAL` and `BUDGET_EXHAUSTED` map to `PARKED` states and are not CLI refusal envelopes. (`src/bead-pipeline.ts:4103-4112,4202-4208`; `src/bead-pipeline.ts:1321-1366`.)

| Subcommand / code | Exact message | Exact remediation |
|---|---|---|
| Base options `MISSING_FLAG` (`run`, `serve`, `digest`, `resume`; unlanded `cancel`) | `pipeline ${sub} needs --result-dir DIR (or PIPELINE_RESULT_DIR)` | `Pass the missing flag; nothing ran.` (For cancel: `Pass the missing flag; nothing was stopped.`) |
| Base options `INVALID_FLAG` | `--timeout-s needs a positive number of seconds` | `Pass the missing flag; nothing ran.` (For cancel: `Pass the missing flag; nothing was stopped.`) |
| `run` `MISSING_FLAG` | `pipeline run needs --bead ID` | `Pass --bead <id>; nothing ran.` |
| `run` `MISSING_FLAG` | `pipeline run needs --repo PATH` | `Pass --repo <path>; nothing ran.` |
| `run` `INVALID_FLAG` | `pipeline run --parent needs a hex SHA` | `Pass the exact parent commit or omit it to use origin/main; nothing ran.` |
| `run` `INVALID_FLAG` (handler branch for flags not in public grammar) | `token budgets need positive numbers` | `Pass --builder-max-tokens/--reviewer-max-tokens/--verifier-max-tokens N; nothing ran.` |
| `run` `NO_SEAT_IDENTITY` | `pipeline runs as the seat process: pass --actor/--seat NAME or export AGENT_NAME; nothing was admitted` | `Fix the flags or environment; nothing ran.` |
| `run` `MODEL_REQUIRED` | `no model for role ${role}: pass --${role}-model PROVIDER/ID[,FALLBACK/ID...], set ${envKey}, or add default_model to the seat profile for ${seat}; the driver never invents a provider` **or** `no model for role ${role}: the model list ${JSON.stringify(spec)} names none` | `Fix the flags or environment; nothing ran.` |
| `run` `INVALID_BEAD` | `refusing bead id ${JSON.stringify(bead)}; want 1-64 chars of A-Za-z0-9._-` | `Fix the flags or environment; nothing ran.` |
| `run` `INVALID_BUDGET` | `${envKey} (or flag) must be a positive token count; refusing an unbounded-or-typo budget silently` | `Fix the flags or environment; nothing ran.` |
| `run` `PARENT_UNRESOLVED` | `origin/main is unreadable in ${repo} (rc ${String(rc)}); pass --parent <hex SHA>` | `Fix the flags or environment; nothing ran.` |
| `run` `NEW_ATTEMPT_REFUSED` | `--new-attempt refused for ${bead}: ${why}; nothing changed` | `Fix the flags or environment; nothing ran.` |
| `serve` `MISSING_FLAG` | `pipeline serve needs --repo PATH` | `Pass the repo the beads belong to; nothing ran.` |
| `serve` `NO_SEAT_IDENTITY` | `pipeline serve needs a seat: --actor NAME or AGENT_NAME` | `Run from a seat; nothing ran.` |
| `serve` `INVALID_FLAG` | `pipeline serve --max-concurrent needs a positive number` | `Pass --max-concurrent N; nothing ran.` |
| `serve` `INVALID_FLAG` | `pipeline serve --reserve needs a fraction from 0 up to (not including) 1` | `Pass --reserve 0.10 or unset it; nothing ran.` |
| `serve` `SERVE_CANDIDATES` | `serve cannot list candidates: bv missed and br is not runnable (${error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120)})`; or `serve cannot list candidates: bv missed and br ready refused (rc ${String(rc)}): ${stderr.slice(0, 160)}`; or `serve cannot list candidates: br ready returned invalid JSON` | `Fix the repo or tracker state; nothing ran.` |
| Any `PipelineRefusal` escaping the `serve` pool | The original `error.code` and `error.message` are passed through. | `Fix the repo or tracker state; nothing ran.` |
| `digest` `POST_REMOVED` *(handler branch unreachable through current grammar)* | `pipeline digest no longer posts; success needs no reader` | `Drop --post; read the ledger or meter instead. BLOCKED/PARKED posts fire from the pipeline itself.` |
| `resume` `MISSING_FLAG` | `pipeline resume needs --bead ID` | `Pass --bead <id>; nothing ran.` |
| `resume` invalid ledger/bead ID | `refusing bead id ${JSON.stringify(bead)}; want 1-64 chars of A-Za-z0-9._-` | `Fix the bead id; nothing ran.` |
| `resume` `RESUME_NOT_FOUND` | `no ledger for ${bead} in ${resultDir}; resume continues a recorded pipeline, it never starts one` | `Run pipeline run first, or point --result-dir at the run's dir.` |
| `resume` any later `PipelineRefusal` | The original `error.code` and `error.message` are passed through. | `Fix the flags or environment; the ledger is unchanged.` |
| `resume` `NOT_AWAITING_INSTALL` | `${opts.bead} has no ledger parked ${AWAITING_INSTALL} with a landed sha in ${opts.resultDir}` | Exit 2; common refusal envelope: `ok:false`, `data:{"overall":"REFUSED"}`, `meta.verification:"UNVERIFIED"`, and `errors:[{"code":"NOT_AWAITING_INSTALL","message":<exact message above>,"remediation":"Fix the flags or environment; the ledger is unchanged."}]`. |
| `stats` `MISSING_FLAG` | `pipeline stats needs --result-root DIR` | `Pass --result-root <dir>; nothing ran.` |
| `cancel` `MISSING_FLAG` *(unlanded)* | `pipeline cancel needs --bead ID` | `Pass --bead <id>; nothing was stopped.` |
| `cancel` `MISSING_FLAG` *(unlanded)* | `pipeline cancel needs --reason TEXT: an operator stop records why` | `Pass --reason '<why>'; nothing was stopped.` |
| `cancel` invalid bead ID *(unlanded)* | `refusing bead id ${JSON.stringify(bead)}; want 1-64 chars of A-Za-z0-9._-` | `Fix the bead id; nothing was stopped.` |
| `cancel` `CANCEL_NOT_FOUND` *(unlanded)* | `no ledger for ${bead} in ${resultDir}` | `Point --result-dir at the run's dir; nothing was stopped.` |
| `cancel` `ALREADY_TERMINAL` *(unlanded)* | `${bead} is already ${ledger.state}; nothing to cancel` | `Nothing was stopped; a new run needs pipeline run --new-attempt.` |
| `cancel` `CANCEL_DRIVER_UNKNOWN` *(unlanded)* | `cannot prove whether pid ${String(driver?.pid)} is still ${bead}'s driver (no readable start time)` | `Nothing was stopped; check that pid by hand, stop it, then rerun pipeline cancel.` |
| `cancel` `CANCEL_SHARED_DRIVER` *(unlanded)* | `${bead} is under pipeline serve (pid ${String(driver.pid)}), which drives other runs too and may write this ledger` | `Nothing was stopped; stop that serve process (its runs release their holds), then rerun pipeline cancel.` |
| `cancel` `CANCEL_REPO_RELATIVE` *(unlanded)* | `the ledger records the repo as ${JSON.stringify(repo)}, a relative path` | `Nothing was stopped; rerun with --repo <absolute path of the bead's repo>.` |
| `cancel` `CANCEL_ROLES_UNCONFIRMED` *(unlanded)* | `${bead}'s driver was SIGKILLed by an earlier cancel; its role processes were left to the run reaper` | `Check that no process of this run is left (its checkout paths), then rerun pipeline cancel with --roles-gone.` |
| `cancel` `RUN_ENDED_FIRST` *(unlanded)* | `${ledger.bead} ended ${onDisk} before the cancel took effect; its outcome stands` | `Nothing was cancelled; the run's own outcome stands. A new run needs pipeline run --new-attempt.` |
| `cancel` `CANCEL_DRIVER_ALIVE` *(unlanded, code 2 / INCOMPLETE)* | `driver pid ${pid} did not exit` | `Stop that pid by hand, then rerun pipeline cancel; the request stays.` |
| `cancel` `CANCEL_DRIVER_KILLED` *(unlanded, code 2 / INCOMPLETE)* | `driver pid ${pid} was SIGKILLed` | `Check that no process of this run is left (its checkout paths), then rerun pipeline cancel with --roles-gone; the request stays.` |
| `cancel` `CANCEL_INCOMPLETE` *(unlanded, code 2 / INCOMPLETE)* | `${problems.join("; ")}` | `Fix the named condition, then rerun pipeline cancel; it finishes what is left.` |

The current handler also contains a `BATCH_REMOVED` branch with message `pipeline batch was replaced by the code dispatcher pipeline serve` and remediation `Use omp-kit pipeline serve --repo PATH --result-dir DIR --once; no model dispatches batches.`; `batch` is not in the grammar, so a real invocation gets `UNKNOWN_SUBCOMMAND` instead. The handler's fallback message is `pipeline needs run|serve|digest|resume|stats` with remediation `Use omp-kit pipeline serve --repo PATH --result-dir DIR --once, or pipeline run --bead ID --repo PATH --result-dir DIR.`; it is likewise not the normal parser path. (`src/bead-pipeline.ts:4675-4685`; `src/commands.ts:915-971`.) In the unlanded checkout both grammar and fallback include `cancel`. (`cancel-76zaf/src/commands.ts:915-980`; `cancel-76zaf/src/bead-pipeline.ts:5025-5038`.) `serve` in the unlanded checkout also has the additional exact refusal `serve ended before its first round finished` under code `SERVE_CANDIDATES`; it uses the same `Fix the repo or tracker state; nothing ran.` remediation. (`cancel-76zaf/src/bead-pipeline.ts:4744,4887-4890`.)

Any uncaught pipeline handler exception is not a pipeline refusal: CLI returns code 1, `HANDLER_FAILED`, `data.overall:"UNVERIFIED"`, and either `Inspect diagnostics at ${path}; no success or rollback is implied.` or `Diagnostics could not be persisted; the redacted cause is retained above. No success or rollback is implied.` The message includes the redacted exception name/message and optional stack head. (`src/cli.ts:6324-6352,6384-6394`.)

### 7.5 Human output versus JSON

Without JSON/robot mode, the shared renderer prints `data.text` when present, otherwise pretty-prints the stable `data` object with two-space indentation. It appends one newline unless the text already ends in one. Warnings/errors go to stderr; when `errors` is nonempty stdout is empty. (`src/output.ts:69-86`.)

| Subcommand | Human-mode stdout |
|---|---|
| `run` | Pretty JSON of its `data` object; normal `BLOCKED:*` and `PARKED:*` are still returned as data with exit 0. |
| `serve` | Pretty JSON of its `data` object (`overall`, source, run rows, deferrals, needs-spec rows, spend). |
| `digest` | `pipeline digest for @<lead>`, then up to 39 more lines from the ledger digest (40 total). Each row reports bead/state/landed/verifier/tokens and optional hand-tracker writes, deferral, or open boxes, followed by builder/reviewer/verifier model/label/call/token/attempt/outcome lines. Empty or unreadable directories emit the exact corresponding `pipeline digest: no bead ledgers` or `pipeline digest: result dir unreadable` line. |
| `resume` | Pretty JSON of the same result fields as `run`. |
| `stats` | Plain text `pipeline stats: no role attempts` when empty, otherwise one line per sorted model/role: `<model> <role>: attempted=N firstPassApprove=<rate|-> verifiedClose=<rate|-> medianTokens=<n|->`; rates use two decimals. An unreadable directory prints `pipeline stats: result dir unreadable`. |
| `cancel` *(unlanded)* | Pretty JSON on success; an incomplete/refused result has no stdout and prints the refusal code/message/remediation to stderr. |

Digest formatting and truncation are `renderDigest(...).slice(0,40)`; stats text and unreadable/empty strings are produced by `renderStats`. The successful digest JSON field is named `digest`, while its human `data.text` is named `text`; stats always returns `text` and only includes `rows` in JSON/robot mode. (`src/bead-pipeline.ts:3929-4022,4593-4614,4662-4672`; `cancel-76zaf/src/bead-pipeline.ts:4954-5009`.)

### 7.6 Kit subprocess interfaces used by the driver

This records only the `omp-kit` argv/data boundary; detailed lifecycle, ownership, timeout, retry, and effect contracts belong to §8/pass 4.

| Verb | Driver argv shape | Output the driver consumes |
|---|---|---|
| `omp-kit reserve` | `[kit, "reserve", ...paths, "--reason", bead, "--project", repo]`; `AGENT_NAME` is the reservation holder (builder label at admission, then the new holder when transferring paths). | Exit code is primary. On nonzero, concatenated stdout+stderr is searched for Board-transient / competing-holder markers and a bounded excerpt is retained; successful stdout is not parsed. (`src/bead-pipeline.ts:868-910,3341-3370`.) |
| `omp-kit release` | `[kit, "release", ...paths, "--project", repo]`; `AGENT_NAME` is set to the recorded holder. | Exit code; on failure, stdout+stderr is classified for transient/ownership markers and a bounded excerpt is retained; no JSON parsing. (`src/bead-pipeline.ts:3341-3355`; standalone cleanup wrapper `src/bead-pipeline.ts:769-777`.) |
| `omp-kit land` | `[kit, "land", "--exact-parent", candidate, "--apply", "--yes", "--json"]`; cwd is the repo; child env sets `AGENT_NAME=seat` and `OMP_KIT_PIPELINE_LAND=1`. | On exit 0, parse JSON `data.pushed_sha`, else `data.candidate_sha`; if neither validates as 7–64 hex, read `refs/remotes/origin/main` with Git. On nonzero, parse stdout `errors[]` entries (`code`, `message`, `remediation`) when present; otherwise use raw stdout/stderr. (`src/bead-pipeline.ts:2518-2523,2708-2738`.) |
| `omp-kit verify` | `[kit, "verify", bead, "--export", landed, "--project", repo, "--actor", seat, "--verifier-label", verifierLabel, "--verifier-parent", seat, "--verifier-session", "pipeline-${bead}-${attempt}", "--json"]`; cwd is repo and `AGENT_NAME=seat`. | Exit code is primary. On nonzero, joined stdout/stderr is searched for `LABEL_IS_AUTHOR`, `LABEL_IS_PARENT`, `SESSION_REQUIRED`, and `LABEL_REQUIRED`; otherwise bounded combined output is retained. Successful JSON is not parsed by the driver. (`src/bead-pipeline.ts:2940-2977`.) |

## 8. Subprocess, cancellation, and crash-recovery contracts

### 8.1. Effect boundary and process lifecycle

This section describes the conveyor in the assigned `origin/main` source snapshot; it distinguishes driver effects from effects delegated to `omp-kit`, `ovnfs`, `br`, Git, and user-authored acceptance commands. A driver subprocess is started with an argv array, not through a shell unless a row explicitly says `/bin/sh -c` or `sh <script>`. `sh()` passes the environment as a replacement environment and defaults to a copy of every defined driver variable after removing undefined entries; this is a cleaned environment, **not** an allow-list. A call with no `cwd` inherits the driver cwd. `sh()` also applies the outer deadline and reports rc/stdout/stderr/timedOut; stdout and stderr are each capped at 4 MiB while excess bytes are drained and discarded. (`src/bead-pipeline.ts:284-292,344-358,3470-3474`; `src/kitlib/run.ts:336-379`)

The process runner starts each direct child in a detached session/process group, sends stdin from `/dev/null`, and on deadline sends SIGTERM to the owned process group, waits the default 2-second grace, then sends SIGKILL and reaps the leader; it also kills descendants that keep inherited output pipes open beyond that grace. An abort signal kills/reaps the owned group immediately. On driver exit, a synchronous exit hook sweeps tracked child groups with SIGKILL; if the driver is killed before that hook can run, the detached `scripts/pysafe.py` reaper watches the parent pipe and sweeps groups whose leader PID/start incarnation still matches. This is scoped to groups registered by this runner, not arbitrary processes. (`src/kitlib/run.ts:10-20,162-214,336-379,384-448`)

Current `SIGINT`/`SIGTERM` handling is not equivalent to structured cancellation: `armSignalRelease` waits for its armed callbacks, releases the run's reservation, persists, then exits 130/143; the process-exit hook then kills child groups. It does not first prove that every child operation has stopped, and the signal handler does not itself settle the claim, checkout, or land lease. (`src/bead-pipeline.ts:3434-3457,3570-3574`; `src/kitlib/run.ts:384-448`)

### 8.2. Driver subprocess contract

| Effect / argv shape | cwd and environment | Deadline and kill path | Output consumed | Failure to ledger / recovery policy |
|---|---|---|---|---|
| Disk/mount/load admission probes: `df -kP <path>`, `ovnfs status`, `sbh check --need 10G`. | `df` has its target path; `ovnfs status` uses the repo cwd. `sh()` uses the cleaned driver environment; `sbh` is advisory. | `df` and `ovnfs status` are bounded to 30 s; `sbh` is likewise bounded. Normal runner timeout/group-kill/reaper applies. | `df` parses available blocks; `ovnfs status` parses the reported mount, followed by `df`; `sbh` output is not a mandatory gate result. | Missing/unreadable disk or mount evidence defers admission; a down/mismatched mount defers. An unavailable `sbh` advisory does not by itself block. (`src/bead-pipeline.ts:628-639,660-684,707-745`) |
| Tracker reads and transitions: `br show <bead> [--json]`, `br update <bead> ...`, `br comments add <bead> ...`, `br gate report <bead> ...`, `br gate list <bead> --json`, `br audit log <bead> --json`, and the verifier's `br close <bead> ...`. | Generally repo cwd; calls without explicit cwd inherit the driver cwd. Uses cleaned environment; commands that carry an actor pass it as `--actor <seat|builder>`. | Outer pipeline timeout (`br audit log` is capped at 30 s; individual probes have the caps shown in source); process-group timeout/reaper applies. | `br show`, `br gate list`, and `br audit log` parse JSON. Most `br update`, `br comments add`, and `br gate report` decisions use rc only; gate-report/list pairs are read back before closure. | Admission/claim/read errors become `admit:*` refusals or deferred/blocked gates; failed in-review transition becomes `IN_REVIEW_FAILED`; a role gate or missing/malformed gate evidence refuses closure. Some terminal comments are best-effort and record an event instead of changing terminal state. `br close` is inside `omp-kit verify`, so it may have completed even if the outer driver has not yet recorded `CLOSED`. (`src/bead-pipeline.ts:823-829,862-889,2012-2046,2148-2185,2319-2361,3134-3145,3168-3244,3855-3893`; `src/verify.ts:1544-1558`) |
| Claim and release: `br update <bead> --claim --actor <builder>`; release reads `br show`, then updates assignee/status for the matching owner. | Repo cwd inherited; cleaned environment; actor is explicit. | Outer pipeline timeout and owned process-group cleanup. | Claim/release uses rc and subsequent tracker state/ownership; it does not parse a durable driver-side claim token. | Claim failures enter admission refusal handling. Release only acts when the ledger's role still owns the tracker claim; a mismatch leaves the external claim alone and is reported in detail. Deferral releases to open, terminal blocked releases to blocked/open as appropriate, while successful close retains the closed record according to tracker policy. (`src/bead-pipeline.ts:862-889,3134-3145,3168-3217`) |
| Reservation: `omp-kit reserve <bead> --paths <...> --holder <label> --reason bead --project <repo>`; release: `omp-kit release <bead> --paths <...> --holder <label> --project <repo>`. | Repo cwd; cleaned environment plus `AGENT_NAME=<recorded holder>` for release and the intended holder for reserve. | Outer pipeline timeout/group-kill/reaper; the Board adapter also bounds its HTTP request. | Reserve/release primarily consume rc and diagnostic text. The adapter journals a pending reservation, uses a stable request key/token, and confirms/reuses the same hold on retry. | Ledger records a pending reservation before the external reserve and clears pending only after success. A transient/unknown Board result defers with pending state retained; explicit conflict/invalid requests follow the admission refusal mapping. Release marks the ledger released only on rc 0; absent reservation is a no-op. Board state files are delegated effects (listed in §8.3). (`src/bead-pipeline.ts:769-788,868-925,3308-3368`; `src/fleet-guard/board-reservations.ts:283-309,445-476,498-627`) |
| Workspace custody: `ovnfs status [repo]`, `ovnfs new --name <deterministic-name> --rev <sha>`, `ovnfs snap <checkout> --label pipeline ...`, `ovnfs rm <name>`. | Repo cwd; cleaned driver environment. `status` probes the repo's mount; `new`/`snap`/`rm` target the explicit checkout/name. | Per-call pipeline timeout; runner kills/reaps its owned group. | `status` parses mount; `new` parses the final stdout line as a path; `snap` parses its final stdout line as a snapshot id. `rm` uses rc. | Failed `new` is `admit:checkout` or the corresponding role/verify checkout refusal; failed snapshot keeps checkout custody and records the failure; rm failures are recorded, not silently treated as cleanup success. Checkout paths/snapshot ids are persisted in the ledger only after successful output is observed. (`src/bead-pipeline.ts:660-684,769-788,790-829,898-925,1579-1592,2393-2404,2470-2471,2876-2918`) |
| Role agent: `omp -p --mode json --no-title --yolo --max-time <seconds> --cwd <roleCwd> --config <overlay> --model <model> [--max-cost <cost>] @<promptFile>`. | Builder and verifier cwd are their owned checkouts; reviewer cwd is an owned temporary directory. `AGENT_NAME=<role label>` is passed. Prompt and overlay are written in an owned temporary directory; role result is `<resultDir>/<bead>.<role>.result.json`. | Builder gets the pipeline deadline; reviewer/verifier get their configured shorter deadline (default one-third, at least 60 s, capped at the pipeline deadline). The agent's own `--max-time` is also set. Timeout kills the process group and uses the reaper path above. | Driver reads the role result JSON file as authority and parses JSONL usage where available; it does not treat terminal text alone as a completed result. | A valid result file can be accepted even if the process timed out; otherwise timeout is `ROLE_TIMEOUT`, nonzero is `ROLE_FAILED`, missing/invalid result is `ROLE_NO_RESULT`. Provider refusal parks; cost/budget outcomes park/block by their specific code. Only provider-unavailable with no result may try a fallback model. (`src/bead-pipeline.ts:1019-1072,1267-1371`; `src/kitlib/tmp.ts:12-32,87-103`) |
| Git inspection and mutation: helper argv is `[PIPELINE_GIT || "git", ...args]`; examples include `status`, `rev-parse`, `ls-tree`, `archive`, `log`, `diff`, `show`, `rev-list`, `cat-file`, `merge-base`, `fetch`, `reset --hard`, `clean -fdq`, `update-ref`, and `commit-tree`. | The caller supplies repo/checkout cwd, or uses Git's explicit `-C`; cleaned environment plus `GIT_NO_REPLACE_OBJECTS=1`. A land subcommand additionally sanitizes `GIT_*` before its internal Git calls. | Pipeline timeout through runner; nested land Git probes use their own bounded deadlines, and push/commit have separate land deadlines. The outer runner still owns and can terminate the land process group. | Callers parse commits/refs, file lists, status, diffs, and return codes; output is not one common Git schema. | Inspection errors map to their owning gate (`BLOCKED`/`DEFERRED`); failed fetch/reparent/retry work may be re-evaluated or refused. `update-ref`, `reset`, `clean`, commit construction, and fetch change repository state outside the ledger. (`src/bead-pipeline.ts:1374-1381,1427-1505,1534-1597,1600-1851,2075-2083,2374-2404,2470-2573,2611-2678,2798-2865,3030-3065,3402-3420`; `src/land.ts:30-44,68-78,116-187`) |
| Acceptance/fresh-gate helpers: `/bin/sh -c <acceptance command>`, `tar -xf <archive> -C <dir>`, Python ratchet script, and `sh <fresh-gate-script> --commit ... [--base ...]`. | Acceptance command cwd is the role checkout or verifier's exported clean tree; ratchet cwd is the builder checkout; fresh-gate cwd is repo. Environment is the cleaned pipeline env, with verify's stricter scrub and fresh-gate's `GIT_DIR`, `GIT_WORK_TREE`, and `BEADS_DB` overrides/removals. | Outer pipeline timeout; acceptance verification's nested box deadline is 900 s; fresh-gate minimum is 2400 s. Group kill/reaper applies to the outer spawned process. | Acceptance uses exit status and captured evidence; ratchet parses its text report; fresh gate parses `(fail)` lines / RED status. `tar` is checked by rc and resulting files. | Acceptance replay failure is `BLOCKED:replay-fail`; ratchet/gate evidence failure blocks or requests rework; a fresh-gate RED result returns to rework or blocks after the configured exhaustion. User-authored acceptance commands may themselves write any filesystem path or perform further effects not enumerable from the driver. (`src/bead-pipeline.ts:1427-1505,2319-2335,2545-2573`; `src/verify.ts:1232-1295,1297-1335,1379-1446`) |
| Publication: `omp-kit land --exact-parent <sha> --apply --yes --json`. | Repo cwd; cleaned environment plus `AGENT_NAME=<seat>` and `OMP_KIT_PIPELINE_LAND=1`; `omp-kit land` strips Git override variables for its internal Git calls. | Outer `timeoutS` plus an exclusive land lease. Inner push deadline defaults to 2400 s (clamped 1–7200); commit deadline defaults to 2400 s (max 7200) plus bounded lock wait; inner Git probes are bounded. The outer group kill/reaper still applies. | Parses JSON `pushed_sha`/`candidate_sha`; if absent after rc 0, probes `refs/remotes/origin/main`. On refusal it parses error codes/messages/remediation or falls back to combined output. | Exact-parent movement triggers bounded reparent/retry; temporary busy/RED main or andon conditions defer/block; Board/reservation conflict is deferred/blocked; other nonzero rc becomes `BLOCKED:land-rc`. Output matching RED MAIN/ANDON/RELEASE VERDICT patterns is treated as `DEFERRED:land-red-main` and may become terminal after retry exhaustion. There is no direct andon command or andon file write in the driver; it interprets land output. (`src/bead-pipeline.ts:2574-2667,2686-2777`; `src/land.ts:68-78,116-187`) |
| Verification and close: `omp-kit verify <bead> --export <landed> --project <repo> --actor <seat> --verifier-label <verifierLabel> --verifier-parent <seat> --verifier-session pipeline-<bead>-<attempt> --json`. | Repo cwd; cleaned environment plus `AGENT_NAME=<seat>`. Verifier export has its own scrubbed env and isolated checkout. | Outer pipeline timeout; nested acceptance boxes are bounded to 900 s. Outer process-group termination/reaper applies. | Driver uses rc and refusal markers (`LABEL_IS_AUTHOR`, `LABEL_IS_PARENT`, `SESSION_REQUIRED`, `LABEL_REQUIRED`); successful JSON is not parsed as authority. `omp-kit verify` performs acceptance/check-acceptance, gate reporting, and tracker close internally. | Nonzero refusal markers map to `BLOCKED:verify-refused`; other verify errors block. If close succeeds but the outer driver dies before persisting `CLOSED`, a resume can invoke verification again. The inner tracker operations and acceptance replay therefore need idempotent/reconcile semantics. (`src/bead-pipeline.ts:2876-2980`; `src/verify.ts:1232-1295,1297-1335,1379-1446,1544-1558`) |
| Blocker notification: `vb post <channel> <text> --label kind=pipeline-blocker --idempotency-key pipeline-<bead>-<code>`. | No cwd override; inherits driver cwd. Cleaned environment. | Pipeline timeout/group kill/reaper. | No stdout schema is consumed; rc is observed. The idempotency key is explicit. | Failed post adds a ledger event but does not change the terminal state; the stable key makes retry deduplication possible at the Board service. Terminal state is written before notification, so a driver crash can leave a terminal ledger without the post having occurred. (`src/bead-pipeline.ts:751-763,3220-3233`) |
| Serve usage: `omp usage --json --provider <provider>`. | Repo cwd; cleaned environment. | `min(timeoutS, 60)`; runner group kill/reaper applies. | Parses provider usage JSON; unreadable/failed results are `null`. Writes `.serve-spend.json` best-effort, non-atomically. | Unknown usage yields `UNKNOWN` spend with concurrency 0; a missing/corrupt spend-state file loses reset detection but does not bypass the current spend gate. (`src/bead-pipeline.ts:4324-4367,4345-4355`) |
| Pipeline audit and installed-release reads: `br audit log <bead> --json`, `omp-kit --info --json`, and Git ref/tag probes. | Repo cwd; cleaned environment, with the same `GIT_NO_REPLACE_OBJECTS=1` patch for Git. | `br audit log` is capped at 30 s; other calls use their owning pipeline deadline and runner cleanup. | Parses audit JSON, `omp-kit` release/source-tag JSON, and Git refs/ancestry. | Unreadable audit evidence becomes absent/unknown; release-tag or installed-source mismatch is refused by the live-box check, not silently accepted. (`src/bead-pipeline.ts:3025-3065,3855-3893`) |

### 8.3. Files and state written outside the ledger

The rows below distinguish paths written directly by the driver from files and repository state written by delegated tools. The ledger's own temporary file plus atomic rename is covered in §5.1 and is not counted as an “outside-ledger” effect here. (`src/bead-pipeline.ts:324-329`)

| Path/effect | Writer and contents | Cleanup, retry, or recovery |
|---|---|---|
| `<resultDir>/<bead>.<role>.result.json` | Role agent writes the authority result; driver unlinks any stale file immediately before spawning a fresh role. (`src/bead-pipeline.ts:1019-1034,1286-1290`) | Role temp prompt/overlay are cleaned, but the result file is in the result directory. Resume of an uncheckpointed role removes it and reruns the role; provider work/spend may therefore repeat. (`src/bead-pipeline.ts:1267-1371`; `src/kitlib/tmp.ts:87-103`) |
| Owned role/verification/gate temporary directories | Driver writes `prompt.md`, `overlay.yml`, unpacked archives, ratchet inputs, and clean verifier exports beneath owned private temp dirs; each has `.owner` metadata. (`src/bead-pipeline.ts:1267-1290,1427-1505`; `src/verify.ts:1232-1295,1297-1335`; `src/kitlib/tmp.ts:12-32`) | Registered cleanup runs at exit/SIGHUP/SIGINT/SIGTERM; SIGKILL cannot run JS cleanup, so an owner-marked temp may remain for the scratch reaper. Verify failure output is intentionally retained as evidence rather than deleted. (`src/kitlib/tmp.ts:87-103`; `src/verify.ts:1413-1427`) |
| `<git-common-dir>/omp-kit/land-lease.json` | Driver creates the directory and file exclusively (`wx`), mode 0700/0600, with PID/start/bead/time. (`src/bead-pipeline.ts:2574-2667`) | Normal path releases only if PID and start still match; on hard death, a later lease acquirer probes incarnation and removes a stale/dead owner's lease. A lease is not itself a ledger writer fence. (`src/bead-pipeline.ts:2574-2667`) |
| `ovnfs` checkouts and snapshots; Git checkout/index/refs/objects | `ovnfs new/snap/rm`, Git fetch/reset/clean/update-ref/commit-tree, builder/reviewer/verifier agents, and fresh-gate commands mutate workspaces and/or repo metadata. (`src/bead-pipeline.ts:769-829,898-925,1374-1381,1534-1597,2319-2335,2545-2573,2798-2865`) | Ledger records checkout/snapshot custody only after output is observed and state is persisted. A crash between external success and ledger persistence can orphan a checkout/snapshot or leave Git state ahead of the ledger. `[INFERENCE]` Duplicate-name `ovnfs new` behavior is not established by the driver. |
| Board reservation adapter state directory | Indirect `omp-kit reserve/release` adapter writes per-profile pending journal, token, and last-good snapshot state files; pending file includes the retry identity/token and is atomically written. (`src/fleet-guard/board-reservations.ts:283-309,445-476,498-627`) | Same reservation retry can confirm/reuse the hold; release/cleanup must be retried or reconciled if the outer driver dies before clearing its ledger `pending`/`released` fields. (`src/bead-pipeline.ts:769-788,898-925`) |
| Verifier scratch export and retained evidence | `omp-kit verify` creates isolated export/checkouts and may preserve failed output under `<repo>/var/verify-evidence/...`; `br` gate/close operations update external tracker state. (`src/verify.ts:1232-1295,1297-1335,1413-1427,1544-1558`) | Temporary export cleanup is the verifier's responsibility; retained failure evidence is intentionally durable. A second invocation must not misrepresent a previously completed tracker close. (`src/bead-pipeline.ts:2934-2980`) |
| `<resultDir>/.serve-spend.json` | Driver writes one JSON object (`usedFraction`, etc. plus timestamp) directly with `writeFileSync`, not a temp/rename transaction; write errors are swallowed. (`src/bead-pipeline.ts:4336-4343`) | Corruption/missing state reads as no previous tick; loses reset detection only. The current usage gate still treats unreadable usage as `UNKNOWN`/zero concurrency. (`src/bead-pipeline.ts:4324-4333,4361-4367`) |
| Attempt archive `<ledger>.attempt<N>.json` and `refs/omp-kit/pipeline/<bead>/attempt<N>` | `--new-attempt` stores the old builder SHA in an attempt ref when available, snapshots dirty work, cleans prior checkouts, updates/reopens the tracker when needed, persists the old ledger, then renames it to the attempt archive. (`src/bead-pipeline.ts:3387-3431`) | These are separate Git/filesystem/tracker writes, not a single transaction. `[INFERENCE]` A crash after archive rename but before the new ledger is written can leave no live ledger; `newLedger` defaults to attempt 1 when no `opts.attempt` is supplied, and the shown startup path reads the live ledger, not the archive. (`src/bead-pipeline.ts:511-558,3475-3559,3387-3431`) |
| `<ledger>.cancel` (unlanded design only) | The unlanded `cancel-76zaf` branch writes a per-ledger cancellation request; current `origin/main` does not have this cancel verb or file protocol. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:618-632,3304-3375`; current `src/bead-pipeline.ts:3434-3457`) | Request remains when cleanup cannot prove completion; it is unlinked only after cancellation cleanup succeeds. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:3304-3375,4846-5013`) |
| Arbitrary acceptance-command writes | `/bin/sh -c <box.cmd>` and fresh-gate scripts can write outside all named driver paths; their declared command strings are input, not a bounded filesystem manifest. (`src/bead-pipeline.ts:2319-2335,2545-2573`; `src/verify.ts:1379-1446`) | The driver can capture status/output and run in a checkout/export, but cannot claim that all effects are listed or rolled back. Rust must keep these as an explicit untrusted effect boundary. |

### 8.4. Obligations that must balance

| Acquire/start | Matching settle/release | Current evidence / Rust structured-concurrency obligation |
|---|---|---|
| Tracker claim (`br update --claim`) | Either release the owned claim to the appropriate open/blocked state, or close it as `CLOSED` under the documented tracker policy. | Current release checks owner before changing state; successful close intentionally follows a different terminal policy. Rust must represent the two valid terminal outcomes explicitly, and must not release a claim owned by another seat. (`src/bead-pipeline.ts:862-889,3134-3145,3168-3217`; `src/verify.ts:1544-1558`) |
| Reservation of a path set by a specific holder | Release exactly the reserved paths for exactly that holder; holder transfer must settle old ownership before acquiring the new holder. | Current ledger records `pending` before reserve, confirms afterward, and marks released only on successful release. Rust must preserve this acquire/confirmed/release state machine across cancellation and restart; no `Drop` may release while a child can still write in the checkout. (`src/bead-pipeline.ts:769-788,898-925,3308-3368`) |
| `ovnfs new` checkout or snapshot custody | Persist observed checkout/snapshot identity; then preserve it intentionally, snapshot dirty work, or remove it and confirm removal. | Current dirty builder work is snapshotted rather than blindly discarded; a recorded checkout is retained on snapshot failure. Rust must make custody explicit before the side effect can outlive its owner, including creation that completes while cancellation is pending. (`src/bead-pipeline.ts:769-829,790-829,3387-3431`) |
| Role subprocess/process group and its owned temporary workspace | Join/cancel the role, reap its complete process group, and clean its owned temp (or leave an owner-marked recoverable residue after uncatchable SIGKILL). | `run()` owns process groups and its reaper, while role liveness is also tracked in memory. Rust must use structured child scopes: parent cancellation propagates, every child is joined/reaped before custody release, and nested descendants cannot escape the cancellation boundary. (`src/bead-pipeline.ts:1267-1371`; `src/kitlib/run.ts:162-214,336-448`; `src/kitlib/tmp.ts:12-32,87-103`) |
| Exclusive land lease | Release on every ordinary result; after hard death, allow a later owner to prove the old PID/start incarnation is dead before reclaiming. | Current lease is an exclusive PID+start file with stale-owner probing and `finally` release, but is separate from the ledger-writer lease proposed in `ompkit-z33ty`. Rust must make lease ownership cancel-safe and prevent stale owners from publishing. (`src/bead-pipeline.ts:2574-2667`; `br show ompkit-z33ty --json`) |
| Board reservation pending journal / HTTP operation | Resolve the request to one confirmed hold or confirmed absence/release; keep retry identity if response is unknown. | Adapter's pending journal and stable key allow retry of the same reservation, unlike an unjournaled fire-and-forget call. Rust must retain `OutcomeUnknown` rather than guessing failure and acquiring a second hold. (`src/fleet-guard/board-reservations.ts:445-476,498-627`) |
| Cancel request (unlanded design) | Remove request only after driver/roles are gone, hold is released, claim state is settled, and checkout custody is settled; retain the request if any cleanup fails. | This is the explicit success predicate in the unlanded cancel code. Rust must give cancellation a joinable completion result, not report success merely because SIGTERM/SIGKILL was sent. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:3304-3375,4846-5013`) |

### 8.5. Cancellation and race catalogue

Current `origin/main` has signal-time reservation release, child process-group cleanup, and a parent-death reaper, but not `pipeline cancel`, a cancel request file, or an epoch-fenced ledger writer. The following unlanded behavior is design evidence, not current-main behavior. (`src/bead-pipeline.ts:3434-3457`; `src/kitlib/run.ts:162-214,384-448`; `/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:3304-3375,3597-3661`)

| Race / window | What closes it in TypeScript (or open) | Rust structured-concurrency guarantee |
|---|---|---|
| **Signal while a role/child is active:** signal handler can release reservation before all spawned work is proven quiescent. A role may have nested descendants. | Current handler awaits release/persist then exits; `run.ts` exit cleanup kills runner-owned groups, and the detached reaper handles parent death. `pipeline cancel` on the unlanded branch writes the request, signals the recorded driver, and requires `--roles-gone` after forced kill; it does not itself record each process-group ID. Review evidence: `br comments list ompkit-76zaf` (AmberHeron, 2026-12-08 21:57Z) records a wrapper/child kill that missed a pipeline grandchild and calls for the full run process group to be stopped. This is only closed if all descendants remain in runner-owned groups and reaper cleanup is observed; **durable process-group ownership is open**. | Cancellation propagates to every child scope; child effects stop or reach a typed indeterminate outcome; the driver joins/reaps the entire descendant tree before releasing claim/reservation/checkout custody. Persist group/owner identity sufficient for an external cancel process to verify quiescence. |
| **Startup-gap cancellation:** process may be doing admission/starting before PID+start identity is written to the ledger. | Unlanded code has a startup-gap test and a sticky `.cancel` check on ledger writes; cancel request can be completed without a driver record. However the described fencing bead calls out that a stale writer can still publish after its prior check. Review history says cancelled state is terminal and `run`, `resume`, `serve`, and active counting skip it (`br comments list ompkit-76zaf`, AmberHeron, 2026-12-08 22:09Z). External effects between checks remain open. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:333-362,3743-3756,3630-3661`; `/Users/josh/checkouts/cancel-76zaf/tests/pipeline/cancel.test.ts:183-208`) | Atomically acquire writer epoch/owner before admission or any side effect; cancel either finds that owner or fences its epoch before settling. Every later effect admission checks the same epoch under a serialized boundary. |
| **Check-then-rename ledger race:** writer reads “not cancelled,” pauses, cancellation writes terminal state and returns, then stale writer renames a nonterminal ledger over it. | **Open in TS.** This is the exact `ompkit-z33ty` race: `writeLedgerAtomic` checks on-disk state then writes temp+renames without cross-process serialization. Sticky cancellation checks do not fence a writer that already passed the check. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:333-362`; `br show ompkit-z33ty --json`) | Per-ledger exclusive writer lease plus monotonically increasing epoch; every write takes the lease, re-reads live owner/epoch and attempt, refuses stale epoch, then renames while still holding the fence. |
| **Cancellation cleanup versus a new attempt:** cancel cleanup is still waiting on I/O while `--new-attempt` archives cancelled state and starts a new ledger; stale cleanup can overwrite or remove new-attempt state. | **Open in TS.** `ompkit-z33ty` explicitly names this as review-round-5 failure; attempt-bound cancel requests alone do not fence writes. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:333-362,3387-3431`; `br show ompkit-z33ty --json`) | Bind every write and cleanup operation to `(bead, attempt, epoch)`; archive/new-attempt takes ownership under the same lock before cleanup, and old-attempt cleanup cannot mutate new-attempt files or ledger. |
| **Late checkout creation:** cancellation sweeps checkouts while an in-flight create can still return a path after the earlier sweep. | Unlanded `runCancel` performs up to three sweeps; catch path removes late paths that are already known. The request is retained when cleanup fails. This bounds a known race but is not an atomic create/register operation; **late unregistered effect remains open**. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:3304-3375,3597-3628`; `/Users/josh/checkouts/cancel-76zaf/tests/pipeline/cancel.test.ts:183-208`) | Make checkout creation a child operation under a custody scope; before exposing success, register the path under the current epoch. Cancellation joins creation, then sweeps every registered path for that epoch. |
| **Reservation outcome unknown:** Board may commit reserve/release but driver times out or dies before observing rc. | Current ledger's `pending` marker and Board adapter's per-profile journal/stable retry identity permit retry/reconciliation of the same reservation. This closes duplicate reserve only if that journal remains available and is replayed. (`src/bead-pipeline.ts:898-925`; `src/fleet-guard/board-reservations.ts:445-476,498-627`) | Preserve operation idempotency key and typed unknown outcome; reconcile against Board before acquiring/releasing again. Do not clear local obligation until remote state is confirmed. |
| **Claim ownership TOCTOU:** tracker owner/status may change between `br show` and the subsequent `br update` used to release/change it. | Current release checks matching owner before update, but those are separate subprocesses; no cross-command compare-and-swap token is visible in the driver. **Open at this seam.** (`src/bead-pipeline.ts:3134-3145,3168-3217`) | Use tracker-side conditional transition/version or reconcile after mutation; never infer ownership from a stale read. |
| **Land lease held during cancellation or hard death.** | Normal `finally` releases the PID+start lease; a later acquirer probes and removes stale dead-owner file. SIGKILL skips `finally`, so recovery is by stale-owner probe. It is a mutual-exclusion lock, not a ledger epoch. (`src/bead-pipeline.ts:2574-2667`) | Lease guard must be cancellation-safe and stale ownership fenced; an aborted publisher cannot commit after its lease epoch is superseded. |
| **Remote land succeeds but response/ledger checkpoint is lost.** | **No atomic transaction** spans remote publication and ledger persistence. `LANDING` with no recorded landed SHA can rerun `omp-kit land`; exact-parent checks and origin/main probing provide reconciliation, but a killed timeout leaves remote outcome unknown. `[INFERENCE]` from the separated land call and later ledger checkpoint. (`src/bead-pipeline.ts:2686-2777,3671-3814`) | Treat remote push as a recoverable effect with stable candidate identity; inspect remote ref and reconcile before retry. Do not release lease/claim or claim failure until result is resolved or represented as indeterminate. |
| **Multi-call tracker close/comment/post sequence is interrupted.** | Gate report/list are read back before close, but tracker close, comments, claim release, blocker post, and ledger persistence are separate effects. `vb post` has idempotency key; ordinary `br comments add` does not. Terminal state is persisted before some best-effort notifications. (`src/bead-pipeline.ts:2148-2185,2319-2361,3220-3233`; `src/verify.ts:1544-1558`) | Each external effect needs an idempotency identity or readback reconciliation. Persist an effect intent/receipt separately from the overall terminal state; retry only the unresolved effect. |

The `ompkit-z33ty` ticket states that the ledger fence was split from `ompkit-76zaf` after five independent review rounds. Its requested fix is the same per-ledger lock+epoch protocol above; its acceptance is stale-epoch write refusal, no cancel overwrite of a new attempt, and startup-gap cancellation remaining terminal after the old writer resumes. (`br show ompkit-z33ty --json`)

### 8.6. Crash point and replay matrix

Resume is from the persisted ledger checkpoint, not a transaction log for every subprocess. A deferred ledger resumes from its recorded `deferredFrom`; a fresh role/station can therefore replay when the prior station's side effect succeeded but its resulting ledger checkpoint did not. Terminal-ledger startup is a short-circuit, which makes “persist terminal state, then post notification” a one-way partial-completion window. (`src/bead-pipeline.ts:3475-3559,3528-3574,3671-3814,3220-3233`)

| Effect | Driver dies just before | Dies during / outcome unknown | Dies just after external success but before ledger checkpoint | Resume/replay behavior and Rust requirement |
|---|---|---|---|---|
| Read-only probes (`df`, `ovnfs status`, `br show`, `git rev-parse`, `omp usage`, `br audit log`) | No effect to undo. | Probe is killed/reaped; output may be partial and discarded. | Result was only in memory unless separately written. | Owning gate/read is retried on resume; usage unknown gives zero concurrency; never promote absent evidence to success. (`src/bead-pipeline.ts:628-684,2012-2046,4324-4367,3855-3893`) |
| Claim acquire/release (`br update`) | Tracker unchanged. | Tracker may have applied update before response was lost. | Ledger may still show old claim/owner or no release confirmation. | Admission/resume reads tracker and may reissue the claim; release path checks owner and retries if still held. Driver does not have a durable transaction receipt for a lost ack. Rust should conditionally transition and reconcile. (`src/bead-pipeline.ts:862-889,3134-3145,3168-3217`) |
| Reservation reserve/release | No remote hold yet; pending marker may already be in ledger for reserve. | Board outcome can be ambiguous; adapter pending journal retains request key/token for replay. | Remote hold can exist while ledger still says pending; release can have succeeded while ledger still says held. | Retry/reconcile same hold via the journal; do not generate a second reservation identity. Only clear ledger state after remote confirmation. (`src/bead-pipeline.ts:769-788,898-925`; `src/fleet-guard/board-reservations.ts:445-476,498-627`) |
| Checkout creation / snapshot / removal | No checkout/snapshot to settle. | Child is group-killed/reaped; if `ovnfs` completed before returning, path/id may not have reached driver. | If result was returned but not persisted, ledger can omit the newly created path/snapshot. | Resume uses recorded checkout list and can rerun deterministic creation; cleanup may not know an unrecorded path. Duplicate-name behavior is not established here. `[INFERENCE]` Potential orphan. Rust must durably register effect intent/path before external create or reconcile by deterministic name. (`src/bead-pipeline.ts:790-829,898-925,1579-1592,2876-2918`) |
| Role run and result file | No role side effect, except prompt/temp creation. | Agent is killed/reaped on timeout/driver exit; it may have written result or Git changes. | Result file and/or builder commit can exist while role result, candidate SHA, or role state is not in the ledger. | A new spawn deletes stale role-result file and reruns the role from the last persisted station; provider call/spend and builder work may repeat. Rust must preserve output/commit receipts and make external model execution visibly at-least-once/unknown rather than imply exactly-once. (`src/bead-pipeline.ts:1019-1072,1267-1371,1427-1505`) |
| Acceptance replay / ratchet / fresh gate | No command effect. | Script is killed; any filesystem/Git writes already made remain in its checkout/repo. | A passing result can be lost before gate/state checkpoint; station may replay. | Replay from the prior checkpoint; only a captured pass/ref can advance. Acceptance side effects are not generically reversible; Rust must declare the command boundary and preserve evidence. (`src/bead-pipeline.ts:1427-1505,2319-2335,2545-2573`) |
| `br comments add`, in-review status, gate report/list | No tracker change. | A comment or transition may have landed before lost response. | Ledger can remain pre-transition; resume can add duplicate comments or repeat a gate transition. | Comments are not keyed by the driver; gate state is re-read before closure, but the whole sequence is not atomic. Rust must use idempotency keys where supported or reconcile by exact transition/evidence identity. (`src/bead-pipeline.ts:823-829,2148-2185,2319-2361`) |
| Land lease and `omp-kit land` | Lease not held, no publication yet. | Lease file can remain after SIGKILL and be reclaimed only after PID/start probe; remote push may be uncertain. | Remote branch may have advanced while ledger lacks `landed` SHA and lease was not normally released. | `LANDING` with null landed SHA re-enters land; with recorded SHA it resumes verifier. Exact-parent/origin probes help but are not a receipt spanning push+ledger. Rust must re-read remote state before replay and fence stale owners. (`src/bead-pipeline.ts:2574-2667,2686-2777,3671-3814`) |
| Verify/close | No acceptance/close effect yet. | Inner `omp-kit verify` can have run acceptance, reported gate, or closed tracker before its process is killed. | `br close` may be done while driver ledger has not reached `CLOSED`. | Resume can invoke verify again; success JSON is not parsed by outer driver. Inner calls must be idempotent/read-back-safe, or driver must discover closed evidence before replay. (`src/bead-pipeline.ts:2876-2980`; `src/verify.ts:1232-1295,1379-1446,1544-1558`) |
| Terminal blocker comment / `vb post` / claim and reservation release | Terminal effect has not occurred. | Some external effects may land while the terminal function is interrupted. | Terminal ledger may already be persisted before best-effort comment/post; terminal startup short-circuit can skip a missing notification. `vb post` uses stable idempotency key; `br comments add` does not. | Current effect is not uniformly replayed. Rust should keep independent pending/done receipts for terminal notification and resource release instead of treating terminal state as proof all cleanup/notifications completed. (`src/bead-pipeline.ts:751-763,769-788,3220-3233,3480-3497`) |
| `--new-attempt` ref/snapshot/cleanup/archive/reopen | No attempt transition yet. | Git refs, snapshot, checkout removal, tracker reopen, or ledger write may have partially completed. | Rename may have archived the old ledger before a fresh ledger was created; old effects are not one atomic transaction. | Retrying the operation can repeat earlier steps. `[INFERENCE]` With no live ledger and default `newLedger` attempt 1, a crash after archive rename can lose the intended next-attempt number unless an archive scan/recovery rule exists. Rust should use an atomic attempt manifest or recoverable journal and fence by attempt epoch. (`src/bead-pipeline.ts:3387-3431,3475-3559,511-558`) |
| Current SIGINT/SIGTERM and unlanded `pipeline cancel` | Before signal/cancel request, current pipeline remains resumable. | Current signal releases reservation then exits; runner kills/reaps owned groups. Unlanded cancel retains `.cancel` on incomplete cleanup and SIGKILL path asks for `--roles-gone`. | A signal alone does not prove claim/checkouts/remote effects settled. Unlanded successful cancel requires cancelled ledger, hold released, claim inactive, and request removed. | Current signal does not mean terminal cancellation; resume continues from checkpoint. Unlanded cancel request is retried and terminal state is not released by normal run/resume. Rust should expose cancellation as a joinable operation with a completion receipt. (`src/bead-pipeline.ts:3434-3457`; `/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:3304-3375,3630-3661,4846-5013`; `/Users/josh/checkouts/cancel-76zaf/tests/pipeline/cancel.test.ts:145-181,210-290`) |

### 8.7. Architecture decisions that the Rust pass must preserve

1. **Cancellation is a structured join, not a signal side effect.** On cancellation, stop admission, fence future writes, cancel/join child tasks and process groups, resolve or record every in-flight external outcome, then settle reservation, claim, checkout, and land lease. Current SIGINT/SIGTERM only releases reservation before exit; the unlanded cancel design adds sticky cancellation and cleanup but still has the cross-process ledger-fence races above. (`src/bead-pipeline.ts:3434-3457`; `/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:3304-3375`; `br show ompkit-z33ty --json`)
2. **Every externally visible effect needs a durable identity and replay rule.** The current Board reservation adapter has a pending journal/retry identity, and blocker posts use a stable idempotency key; `br comments add`, role-provider calls, checkout creation, and the land-push/ledger pair do not share an equivalent driver-level receipt. (`src/fleet-guard/board-reservations.ts:445-476,498-627`; `src/bead-pipeline.ts:751-763,823-829,1267-1371,2686-2777`)
3. **Treat writes as an effect ledger, not just a station checkpoint.** Keep `(bead, attempt, writer epoch)` and per-effect intent/confirmed/unknown outcomes; do not allow stale writer or old attempt to publish a ledger rename, delete a new checkout, release a new holder's reservation, or declare `CLOSED`/`CANCELLED` before the corresponding external obligations are settled. The epoch/lock remedy is specified by `ompkit-z33ty`; the current two-step cancel check/rename is not that remedy. (`/Users/josh/checkouts/cancel-76zaf/src/bead-pipeline.ts:333-362`; `br show ompkit-z33ty --json`)
4. **The effects that must balance are claim acquire/release-or-close, reservation acquire/release, checkout create/register/snapshot-or-remove, child spawn/join/reap, and land-lease acquire/release.** Successful close and retained evidence are intentional terminal outcomes, not leaks; every other incomplete pair must stay visible and recoverable. (`src/bead-pipeline.ts:769-829,862-925,2574-2667,3134-3217`; `src/verify.ts:1413-1427,1544-1558`)

**Open questions for Joshua**

- For `CLOSED`, should the tracker claim remain assigned to the verifier/seat, or should close always clear the claim? Current code intentionally does not use the ordinary blocked/open claim-release path after close. (`src/bead-pipeline.ts:3134-3145,3168-3217`; `src/verify.ts:1544-1558`)
- Is cancellation success allowed once the driver and runner-owned groups are gone, or must the ledger persist every process-group identity and independently prove that no detached grandchild remains? The 76zaf incident review specifically records a pipeline grandchild surviving wrapper/child termination. (`br comments list ompkit-76zaf`, AmberHeron, 2026-12-08 21:57Z; `src/kitlib/run.ts:162-214,384-448`)
- What is the supported recovery contract for an `ovnfs new` or `ovnfs snap` that completed but whose result was not checkpointed, and for a crash after `--new-attempt` archive rename but before its new ledger write? The driver does not establish duplicate-name behavior or a transaction spanning those writes. (`src/bead-pipeline.ts:790-829,3387-3431,3475-3559`)
- Which effects require exactly-once semantics versus explicit at-least-once/indeterminate outcomes? In particular, role-provider spend, `br comments add`, remote land, and user-authored acceptance commands currently lack one common replay receipt. (`src/bead-pipeline.ts:823-829,1267-1371,2319-2335,2686-2777`)

# Sibling Surface: asupersync

sibling-surface:v1

exact-pin: asupersync = "=0.6.0"

| Fact | Value |
|---|---|
| Fleet crate | `asupersync` (sibling repo, consumed as a published crate only) |
| Declared pin | `asupersync = { version = "=0.6.0", default-features = false }` (`rust/Cargo.toml`) |
| Verification base | Local tree `~/Developer/asupersync` at `497544e27d` (`v0.5.0-2747-g497544e27d`, 2026-10-13), whose `Cargo.toml` says `version = "0.6.0"`, edition 2024 |
| Registry note | crates.io `asupersync` max is `0.7.0` (published 2026-11-21), newer than the base. Citations below are to the local `497544e27d` tree; the `flock` fence decision and the `write_atomic` / `kill_process_tree` symbol presence were re-verified against the published `0.7.0` tarball. Bumping the pin is an explicit manifest edit, which is the audit trail. |
| Public-item count | 139 lines matching `^pub (fn|struct|enum|trait|mod|use|const|type)` in `src/lib.rs` at the base |
| Manifest root scanned | `rust` (field `manifest-root: rust`) |
| Check | `sh scripts/check-sibling-discipline.sh --surface docs/rust-port/SIBLING-SURFACE.md` |

manifest-root: rust

## Why this file exists (Rule 4)

Version numbers tell you what you asked for. Imported symbols tell you what
you actually coupled to. This file records the registry surface the port may
draw on, and the consumed subset it does draw on, so a widened import shows
up as a diff in review instead of passing silently. The check fails when a
live `asupersync::X` first-segment symbol is absent here, and when the pin
recorded above disagrees with the manifests.

## Registry surface at the base

### Always-on modules (`src/lib.rs`, ungated `pub mod`)

actor, adapter_certification, agent_swarm, app, atp, audit, bytes, cancel,
channel, codec, combinator, config, conformance, console, cx, decoding,
encoding, epoch, error, evidence, evidence_sink, gen_server, http, io, lab,
link, migration, monitor, net, obligation, observability, plan, prelude,
raptorq, record, remote, runtime, future, security, service, session, spork,
stream, supervision, sync, time, trace, tracing_compat, transport, types,
util, web.

### Feature / platform-gated modules

cli (`cli` feature); database (`sqlite`|`postgres`|`mysql` features); tls;
desktop_profile, desktop_samples (`desktop-runtime-profile` feature);
fs, grpc, messaging, process, server, signal (all `not(target_arch = "wasm32")`).

Test-only `*_conformance_tests` / `*_metamorphic_tests` / `*_golden_tests`
modules are excluded: they are harnesses, not API.

### Root re-exports (`pub use`, convenient-access surface)

conformance::traceability; config: AdaptiveConfig, BackoffConfig,
ConfigError, ConfigLoader, EncodingConfig, PathSelectionStrategy,
RaptorQConfig, ResourceConfig, RuntimeProfile, SecurityConfig, TimeoutConfig,
TransportConfig; cx: Cx, Scope; decoding: DecodingConfig, DecodingError,
DecodingPipeline, DecodingProgress, RejectReason, SymbolAcceptResult;
encoding: EncodedSymbol, EncodingError, EncodingPipeline, EncodingStats;
epoch: BarrierResult, BarrierTrigger, Epoch, EpochBarrier, EpochBulkheadError,
EpochCircuitBreakerError, EpochClock, EpochConfig, EpochContext, EpochError,
EpochId, EpochJoin2, EpochPolicy, EpochRace2, EpochScoped, EpochSelect,
EpochSource, EpochState, EpochTransitionBehavior, SymbolValidityWindow,
bulkhead_call_in_epoch, bulkhead_call_weighted_in_epoch,
circuit_breaker_call_in_epoch, epoch_join2, epoch_race2, epoch_select;
error: AcquireError, BackoffHint, Error, ErrorCategory, ErrorKind,
Recoverability, RecoveryAction, RecvError, Result, ResultExt, SendError;
lab: LabConfig, LabRuntime; future (module): yield_now; remote:
CancelRequest, CompensationResult, ComputationName,
DEFAULT_REMOTE_SERVICE_IDEMPOTENCY_RETENTION,
DEFAULT_REMOTE_SERVICE_MAX_FRAME_BYTES,
DEFAULT_REMOTE_SERVICE_MAX_IDEMPOTENCY_RECORDS_PER_PEER, DedupDecision,
IdempotencyKey, IdempotencyRecord, IdempotencyRequestFingerprint,
IdempotencyStore, Lease, LeaseError, LeaseRenewal, LeaseState, NodeId,
Phase0RemoteFailure, Phase0RetryPolicy, Phase0SimulationConfig, RemoteCap,
RemoteComputationDispatchError, RemoteComputationFuture,
RemoteComputationInvocation, RemoteComputationRegistry,
RemoteComputationServiceError, RemoteError, RemoteHandle, RemoteMessage,
RemoteOutcome, RemotePeerAdmissionError, RemotePeerAdmissionPolicy,
RemotePeerHello, RemotePeerSession, RemoteProtocolVersion, RemoteRuntime,
RemoteServiceRejectionCode, RemoteServiceWireLimits, RemoteServiceWireOutcome,
RemoteServiceWireRequest, RemoteServiceWireResponse, RemoteTaskId,
ResultDelivery, Saga, SagaState, SagaStepError, SpawnAck, SpawnAckStatus,
SpawnRejectReason, SpawnRequest, spawn_remote; remote (tls-gated):
RemoteComputationSession, RemoteComputationSessionStart,
RemoteServiceSessionCommand, RemoteServiceSessionError,
RemoteServiceSessionEvent, call_tls_computation_once,
serve_tls_computation_once; types: Budget, CancelKind, CancelReason,
CapabilityBudget, CapabilityBudgetDimension, CapabilityBudgetRefusal,
CapabilityBudgetRequirements, DeserializationError, Deserializer,
ObligationId, Outcome, OutcomeError, PanicPayload, Policy,
RemainingBudget, SerdeCodec, SerializationError, SerializationFormat,
Serializer, Severity, TaskId, Time, TransitionTaskState, TypeDescriptor,
TypeMismatchError, TypeRegistry, TypedDecoder, TypedEncoder, TypedSymbol,
TYPED_SYMBOL_HEADER_LEN, TYPED_SYMBOL_MAGIC, TYPED_SYMBOL_VERSION,
WASM_ABI_MAJOR_VERSION, WASM_ABI_MINOR_VERSION,
WASM_ABI_SIGNATURE_FINGERPRINT_V1, WASM_ABI_SIGNATURES_V1,
WasmAbiBoundaryEvent, WasmAbiCancellation, WasmAbiChangeClass,
WasmAbiCompatibilityDecision, WasmAbiErrorCode, WasmAbiFailure,
WasmAbiOutcomeEnvelope, WasmAbiPayloadShape, WasmAbiRecoverability,
WasmAbiSignature, WasmAbiSymbol, WasmAbiValue, WasmAbiVersion,
WasmAbiBump, WasmAbortInteropSnapshot, WasmAbortInteropUpdate,
WasmAbortPropagationMode, WasmBoundaryState, WasmBoundaryTransitionError,
WasmExportDispatcher, WasmHandleKind, WasmHandleRef, WasmOutcomeExt,
WasmTaskCancelRequest, WasmTaskSpawnBuilder, apply_abort_signal_event,
apply_runtime_cancel_phase_event, classify_wasm_abi_compatibility,
join_outcomes, outcome_to_error_boundary_action, outcome_to_suspense_state,
outcome_to_transition_state, required_wasm_abi_bump,
validate_wasm_boundary_transition, wasm_abi_signature_fingerprint,
wasm_boundary_state_for_cancel_phase; macros (`proc-macros` feature):
asupersync_macros: ProtoMessage, ProtoOneof, join, join_all, lab_test,
main, race, scope, select, session_protocol, spawn, test.

## Consumed symbols

None yet. The port has no crates (`rust/Cargo.toml` carries an empty
`members` list), so the consumed set is empty and that is a legitimate,
measured answer — not a gap. When the first crate lands, extend this section
with one row per consumed symbol:

| Symbol | Used in | Since |
|---|---|---|
| _(none)_ | — | — |

Rule: adding a use of an unlisted `asupersync::` path must extend this table
in the same bead, or `--surface` refuses naming the symbol.

## Regeneration

This file is derived, not hand-kept. To re-derive against the pinned base:

1. `grep -cE '^pub (fn|struct|enum|trait|mod|use|const|type)' src/lib.rs`
   in the asupersync tree (expect 139 at `497544e27d`).
2. Re-read the `pub use` blocks into "Root re-exports" above.
3. Run `sh scripts/check-sibling-discipline.sh --root rust` (Rule 1, 0 fail)
   and `sh scripts/check-sibling-discipline.sh --surface docs/rust-port/SIBLING-SURFACE.md`
   (Rule 4, 0 fail).

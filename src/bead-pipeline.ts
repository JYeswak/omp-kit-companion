/**
 * Deterministic admit, build, review, land, verify and close; only the headless role processes call models.
 * Schema-1 custody stays in the bead's ledger. Its separate intent journal fences and recovers interrupted effects.
 * Paths stay portable; local sbh and ovnfs are optional adapters.
 */
import { createHash, randomUUID } from "node:crypto";
import { cpus, loadavg } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { OWNER_SEAT_PATTERN } from "./checkout-owners.ts";
import { killLiveGroups, runSync, type RunResult, type RunTimings } from "./kitlib/run.ts";
import { armSignalRelease, checkoutFromListing, readCancelRequestFile, reconcileCancelledCheckout, runConveyorChild as sh, seatRunScope, terminationSignalReceived, type CancelRequest, type CheckoutInstance, type ChildRun, type SeatRunScope, type ShellOptions } from "./seat-job.ts"; import { decodeListedSnapshot, settlePipelineCheckout, settlePipelineRemoval, settlePipelineReplayCheckouts, type ListedSnapshot } from "./checkout-settle-wire.ts";
import { DEFER_RESUME_STATE, deferMaxTicks, interruptActiveStation, INTERRUPTED, isDeferred, isTerminal, setActiveInterruptedStation, type ResumedDeferral } from "./pipeline-interrupted.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { appendPipelineEvent as event, normalizePipelineEventTimes, truncatePipelineEvents } from "./pipeline-event-times.ts";
import { isRecord } from "./type-guards.ts";
import { extractServeCandidateIds } from "./pipeline-serve-candidates.ts";
import { readLocalArtifact, strictJson } from "./kitlib/artifact.ts";
import { acquireDriverLease, releaseDriverLease, type DriverLease } from "./pipeline-active-run.ts";
import { ANDON_ALL, ANDON_LOG, andonDir, andonStatus, recordStop, unsafeKeyReason, type StopOutcome } from "./pipeline-andon.ts";
import { acceptanceBaseline, archivedDispatches, atRoundCap, firstDispatchAcceptance, isDispatchFile, qualifyRetry, streakOf, type RoundCapRow, type SizingBead, type SizingDecision } from "./pipeline-round-cap.ts";
import { machineBounds } from "./kitlib/machine.ts";
import { incarnation, isDead, probeIncarnation, safePid } from "./kitlib/proc.ts";
import { localScratchRoot, ownedTmp, ownedTmpRoot } from "./kitlib/tmp.ts";
import { judge, notRequiredTransition } from "./verify.ts";
import { closeGateUndeclared } from "./tracker-gate.ts";
import { admissionCorrection, checkPipelineSpec, packetBlock, packetPreview, previewLocationIssues, previewRefusal, specIssues, type PreviewContext, type PreviewDecision, type SpecIssue } from "./pipeline-preview.ts";
import { ledgerFeederPitfall, ledgerPitfalls, PITFALL_FEEDER_WORST_CASE, REWORK_REASON_MAX } from "./pipeline-pitfalls.ts";
import { acceptanceDerivation, acceptanceUncoveredAtParent, declaredCovers, derivationRefusal, fragmentPathFor, parseDeclaredPaths } from "./admit-derive.ts";
import type { DerivedPath, PathDerivation } from "./admit-derive.ts";
export { acceptanceDerivation, acceptanceFilesAtParent, acceptanceNamedPaths, acceptanceObjectsAtParent, acceptancePathsUncovered, acceptanceScratchPaths, acceptanceUncoveredAtParent, censusNoPathsAcceptance, declaredCovers, fragmentPathFor, parseDeclaredPaths } from "./admit-derive.ts";
export { admissionCorrection };
import { isBuildAcceptance, parseAcceptanceSpec, type AcceptanceBox, type LiveBox } from "./pipeline-spec.ts";
import { staleTestRework } from "./stale-test.ts"; import { acceptanceProblems, HOUSE_ROLE_WORD, isTestPath } from "./acceptance-grammar.ts";
export { isTestPath };
import { readTrackerStreak, renderStats, type StreakSummary } from "./pipeline-stats.ts";
export { renderStats, STREAK_MILESTONES } from "./pipeline-stats.ts";
export type { StatsRow } from "./pipeline-stats.ts";
export type { StreakSummary };
import { buildBeadPacket, FORBIDDEN_READS, PACKET_BUDGET_BYTES, packetContextFromDescription, PacketError, type BeadPacketInput, type PacketContext, type PacketRole } from "./bead-packet.ts";
import { providerRefused, providerTransient, providerUnavailable, providerRequestId, providerRetryBackoff, roleDeferFrom } from "./provider-retry.ts";
import { ensureVerifierCheckout } from "./verifier-checkout.ts";
import { buildRolePrompt } from "./role-prompt.ts";
import { loadCeilingSentences, moduleCeilingReworkReason, worstCaseCeilingSentences } from "./module-ceilings.ts"; import { builderPitfalls } from "./packet-skill-line.ts";
import { buildRoleSpawnArgv, isRoleSchemaRefusal, ROLE_SCHEMA_PARK_STATE, ROLE_SCHEMA_REFUSAL_CODE, roleSchemaRefusalMessage, writeRoleSchemaFile, type RoleSpawnSpec } from "./role-output-schema.ts";
export { buildRoleSpawnArgv, type RoleSpawnSpec };
import type { ParsedCommand } from "./cli.ts";
import { admitLargeByteWork, trackedTreeBytes } from "./disk-admission.ts";
import { capacityOwnerNotice, resourceFitAdmission } from "./pipeline-resource-fit.ts";
import { PIPELINE_LAND_ENV, readBreakGlassRows, type BreakGlassRow } from "./land.ts";
import { auditHandTrackerWrites, digestBeadRows, snapshotLedgers, type LedgerSnapshot } from "./pipeline-digest.ts";
import { cleanMergeQueueReparent, reparentReceiptSummary, type CleanReparentProof } from "./land-reparent.ts";
import { prCiForCommit, prPushDeadlineSeconds, type PrCiVerdict } from "./pr.ts";
import { ABSENT_PR_CI_POLICY_PATH, LOCAL_CI_LEDGER_PATH, PR_CI_UNAVAILABLE_RETRIES, absentPrCiStatus, landArgvFor, localCiPass, parseAbsentPrCiDecision, queueRouteFor, readAbsentPrCiDecision, retryableUnavailablePrCi, type AbsentPrCiStatus } from "./pipeline-pr-ci.ts";
export { ABSENT_PR_CI_POLICY_PATH, LOCAL_CI_LEDGER_PATH, absentPrCiStatus, landArgvFor, localCiPass, parseAbsentPrCiDecision, queueRouteFor, readAbsentPrCiDecision, retryableUnavailablePrCi, type AbsentPrCiStatus }; export { runLandTrain, type LandTrainCandidate, type LandTrainDeps, type LandTrainResult } from "./land-train.ts";
import { recordLocalCiEvidence } from "./pipeline-local-ci.ts";
import { globsOverlap } from "./fleet-guard/board-reservations.ts";
import { acceptSecondReview, chain as secondReviewChain, classifyPaths, highRiskPatterns, openSecondReviewPlan, recordRequestedReviewer, requestedSecondReviewer, secondReviewGateProblem, type SecondReviewChain } from "./high-risk-review.ts";
import { observeNativeLandPublication, type LandPublicationObservation, type LandReviewReady } from "./pipeline-land-observation.ts";
import { makeLedgerLocator, originalProofMatches } from "./pipeline-effect-key.ts";
import { appendIntent, readCheckpointArtifact, readIntentJournal, reconcileIntent, type IntentBinding } from "./pipeline-intent.ts";
import { labOf, loadModelLabs, UNKNOWN_LAB, type LabRules, type ModelLabs } from "./planning-labs.ts";
import { releaseRoot } from "./paths.ts";
import { evaluatePlanGate } from "./plan-gate.ts";
import { admissionRuntimeRefusal } from "./runtime-contract-gates.ts"; import { frontendAdmissionGate, frontendVerifyGate, type FrontendGateRecord } from "./frontend-gate.ts";
import { loadPlanningScoreConfig, loadRepoPlanConfig, type PlanConfigEntry, type PlanningScoreTuning } from "./planning-score.ts"; import { pipelineSelfdrivePass, resolveSelfdriveLoopPaths } from "./selfdrive.ts";
export const PIPELINE_VERSION = 1;
export const DEFAULT_MAX_AGENTS = 5;
// PIPELINEDEADLINE1 (ompkit-d3yv1): 600 s sat below nearly every successful build. Measured 2026-12-17 from
// the builder session journals of ledgers whose builder ended DONE: 280, 644, 792, 824, 871, 939, 1091,
// 1864 s — median 848 s, max 1864 s, 7 of 8 over the old default — and 15 of 65 ledgers end
// BLOCKED:ROLE_TIMEOUT while the builder was mid-work. 2400 s covers the slowest recorded success with room;
// the reviewer/verifier share (roleTimeout: timeoutS/3) becomes 800 s. PIPELINE_TIMEOUT_S,
// PIPELINE_REVIEWER_TIMEOUT_S, PIPELINE_VERIFIER_TIMEOUT_S and --timeout-s override it unchanged.
export const DEFAULT_TIMEOUT_S = 2400;
export const DEFAULT_DISK_NEED_BYTES = 10 * 1024 * 1024 * 1024;
export const LOAD_FACTOR = 2.5;
export type TerminalState =
	| "CLOSED"
	| `BLOCKED:${string}`
	| `PARKED:${string}`
	/** CANCELADMIT1: an operator stopped the run with `pipeline cancel`; no resume, retry or serve tick restarts it. */
	| `CANCELLED:${string}`;
export type PipelineState =
	| "ADMITTED"
	| "BUILDING"
	| "REVIEWING"
	| "LANDING"
	| "VERIFYING"
	| `DEFERRED:${string}`
	| TerminalState;
/**
 * The station a deferred ledger resumes at. `ADMITTED`: the admission (gates, claim, declared-path reserve);
 * `RESERVING`: the custody move after APPROVE and the green replay; `LANDING`: the land; `VERIFYING`: the close (a pending hosted CI).
 */
export type DeferFrom = "ADMITTED" | "BUILDING" | "REVIEWING" | "RESERVING" | "LANDING" | "VERIFYING" | "REPLAYING";
/** `omp-kit reserve` refused because another holder has a path (RESERVATION_CONFLICT); RESERVED_BY_OTHER is the staged-path check's code for the same hold. Either clears when the holder releases or the hold expires. */
const RESERVATION_HELD = /RESERVATION_CONFLICT|RESERVED_BY_OTHER/;
/** A wait that clears by itself (load, a held reservation, a busy converge lock, an unreachable Board), as a run returns it. */
export interface DeferredInfo {
	code: string;
	reason: string;
	since: string;
	ticks: number;
}
export interface RoleRecord {
	label: string;
	model: string;
	attempt: number;
	outcome: "PENDING" | "DONE" | "APPROVE" | "REWORK" | "PASS" | "FAIL";
	calls: number | null;
	tokens: number | null;
	/** Input + output + cache writes, only when typed usage covers every assistant message. */
	uncachedTokens?: number | null;
	candidateSha: string | null;
	/** Checkout path (builder/verifier) or read-only temp dir (reviewer); null before first spawn. */
	workspace: string | null;
	/** Whether the role ever saw the builder's result file. Always false: packets never carry result files. */
	sawBuilderResult: boolean;
	/** Per-role token budget; null means unbounded. Recorded, never silent. */
	maxTokens: number | null;
	/** Which TTSR mode the role ran under (PIPELINE_ROLE_TTSR); null before first spawn. */
	ttsrMode: RoleTtsrMode | null;
	/** Exact argv of the role's last spawn; absent before the first spawn. */
	argv?: string[];
	/** Tail of the child's stderr from the role's last spawn; absent before the first spawn. */
	stderrTail?: string;
}
/** One acceptance box disposition (FrankenGit agent-protocol idea 1): exactly one per box, none missing. */
export type BoxDispositionState = "satisfied" | "partial" | "not_applicable" | "blocked" | "unsatisfied";
export interface BoxDisposition {
	box: string;
	disposition: BoxDispositionState;
	/** satisfied -> the evidence record id that proves it. */
	evidenceId?: string;
	/** partial -> the boundary of what was proven. */
	boundary?: string;
	/** not_applicable -> why the box does not apply. */
	reason?: string;
	/** blocked -> the typed refusal code. */
	refusal?: string;
}
export type EvidenceOutcome = "pass" | "fail" | "refused" | "indeterminate";
export type ReplayClass = "driver-replayed" | "agent-reported";
/** One replay evidence record (idea 2): command, rc, output sha256, outcome, role, replay class. */
export interface EvidenceRecord {
	id: string;
	box: string;
	command: string;
	rc: number;
	outputSha256: string;
	outcome: EvidenceOutcome;
	role: string;
	replayClass: ReplayClass;
	/** REVIEWDEADLINE1: wall clock of the driver's replay of this box in ms; absent on records written before it was recorded. */
	durationMs?: number;
}
/** One run of a replay box, kept whole in the ledger by the `DEFERRED:replay-env` wait: the commit, exit, bun's summary counts when its output has them, and the last 8000 characters of output. */
export interface RunEvidence {
	sha: string;
	rc: number | null;
	timedOut: boolean;
	pass: number | null;
	fail: number | null;
	output: string;
}
/**
 * One re-parent decision taken when origin/main moved between review and land,
 * kept whole (full shas) so the lineage of an approval can be audited.
 */
export interface ReparentRecord {
	fromParent: string;
	toParent: string;
	fromCandidate: string;
	/** The re-parented commit: the one that lands for `reparented`; for `rework` the clean merge when there was one, else null. */
	toCandidate: string | null;
	/** The reviewed full-index diff hash (sha256): the bytes the approval binds. */
	diffSha: string;
	at: string;
	/** `reparented`: the reviewed bytes survive on the new tip. `rework`: they do not, and the bead went back to its builder on the new tip; also a fresh-gate RED at land, where `fromParent === toParent` (the parent did not move). `already-published` (PIPELINEEMPTYREPARENT1): the merged tree equals the tip's tree, so the reviewed change is already in origin/main; `toCandidate` is the tip and the run ends pointing at `omp-kit verify`. */
	outcome: "reparented" | "rework" | "already-published";
	/** What the rework builder was told; null for `reparented`. */
	reason: string | null;
}
export interface PipelineLedger {
	v: number;
	bead: string;
	repo: string;
	parent: string;
	/** Declared owned paths; empty means none declared (diff paths reserved post-review). */
	paths: string[];
	/** DERIVEPATHS1: the acceptance-derived owned paths and each path's basis when the bead declared no `paths:` line; absent otherwise. */
	derivedPaths?: DerivedPath[];
	seat: string;
	lead: string;
	boardChannel: string | null;
	attempt: number;
	labels: { builder: string; reviewer: string; verifier: string };
	/** Earlier builder labels this run claimed under before a rework rotated them; the claim release covers all of them. */
	priorBuilders?: string[];
	/** The model each role is running now; after a provider-unavailable fallback, the model it fell back to. */
	models: { builder: string; reviewer: string; verifier: string };
	/** Models still to try per role, in order, when the current one is provider-unavailable. */
	fallbackModels: { builder: string[]; reviewer: string[]; verifier: string[] };
	requireDistinctReviewModel: boolean;
	/** A snapshot of lab diversity policy; it does not grant review independence. */
	reviewLabRules?: LabRules;
	/** GATEAPPROVE1: the second-review chain for a HIGH-risk bead; absent means protection was never armed. */
	secondReview?: string;
	/** GATEAPPROVE1: the gate provider the recorded second reviewer reports as (`reviewer:<second-reviewer label>`); the close precondition requires its verdict. */
	secondReviewProvider?: string;
	state: PipelineState;
	roles: { builder: RoleRecord; reviewer: RoleRecord; verifier: RoleRecord };
	activeRoles: string[];
	shas: { candidate: string | null; landed: string | null; diff: string | null };
	/** Hosted CI evidence for the exact candidate; absent on the legacy route. */
	prCi?: PrCiVerdict;
	/** The receipt of a clean re-parent that carried the approval to the published sha, recorded on the bead at close. */
	landReparent?: { old_sha: string; new_sha: string; patch_id: string; retest_status: string };
	/** Private unreviewed evidence only; never used as a land candidate. */
	parkedBuilder?: { checkout: string; sha: string; diff: string };
	/**
	 * `holder` is the AGENT_NAME the paths are reserved under: the builder label during the build, the seat from before land.
	 * `pending` is written to disk before a reserve call and cleared after it, and it serves two flows that must not be merged.
	 * RESERVING/LANDING (`moveReservation`): set on a resumed ledger, the hold may or may not exist, and the resume releases then reserves once.
	 * ADMITTED (`admit`): the admit reserve was never confirmed, so the hold cannot be proven and is never released; the next tick's reserve, as the same holder, settles it.
	 */
	reservation: { paths: string[]; released: boolean; holder: string; pending?: boolean };
	checkouts: { name: string; path: string; role: string }[];
	/** Every re-parent decision, oldest first. */
	reparents: ReparentRecord[];
	/**
	 * Sealed ovnfs snapshots of builder checkouts that held uncommitted or untracked work when custody was released.
	 * `id` is the sticky snapshot and `tree` the sealed tree it materializes through `ovnfs new --from id`.
	 */
	snapshots: { checkout: string; id: string; tree: string }[];
	/** Provisional native recovery locators. Not a snapshot success or permission to clean up the fallback. */
	snapshotRecoveries?: SnapshotRecovery[];
	events: string[]; /** eventTimes: nondecreasing ISO-8601 UTC ordering stamp = max(raw wall time, prior high-water), never elapsed time; eventWallTimes: raw ISO-8601 UTC wall-clock observation captured at append, whether the clock moved backward or forward; both index-aligned, null = written before times existed; neither field establishes elapsed station duration (that belongs to FLOORMETRICS2 only from captured monotonic endpoints in one established comparable clock domain, else UNKNOWN). */ eventTimes?: (string | null)[]; eventWallTimes?: (string | null)[];
	tokensTotal: number | null;
	/** Per-box dispositions: exactly one per acceptance box, none missing. */
	boxes: BoxDisposition[];
	/** Replay evidence: only driver-replayed records count toward close. */
	evidence: EvidenceRecord[];
	/** Recorded per-role token budgets; null means unbounded. */
	budgets: { builder: number | null; reviewer: number | null; verifier: number | null };
	/** A `DEFERRED:*` ledger: the station it resumes at, when the wait began and how many ticks it has lasted. Cleared when the wait ends. */
	deferredFrom?: DeferFrom;
	deferredSince?: string;
	deferredTicks?: number;
	/** Ticks refused in a row for the current deferral code, which is what a cause's own cap (deferral.maxTicks) counts. Cleared with the wait. */
	deferredCodeTicks?: number;
	/** REPLAYENV1: the replay box that missed at the candidate and at the parent alike, with both runs. Set by the `DEFERRED:replay-env` wait, deleted when the replay goes green. */
	replayEnv?: { box: string; at: string; candidate: RunEvidence; parent: RunEvidence };
	/** Whether the parent keeps a changelog.d/ directory, so the run owns and requires the bead's release-note fragment. Absent: not yet read (and treated as kept). Cleared whenever `parent` is reassigned. */
	fragmentKept?: boolean;
	/**
	 * PATHSEXT1 (ompkit-z576h): out-of-paths files the builder asked to add to
	 * the run (`EXTEND: <path>` in its findings) and the reviewer has not yet
	 * granted. Set by the builder station, consumed by the reviewer station;
	 * absent (or empty) means no extension is pending.
	 */
	extensionRequested?: string[];
	/**
	 * LANDRACE1: milliseconds spent waiting for this repo's single-writer land lease, and milliseconds spent
	 * qualifying inside it (the `omp-kit land` calls). Absent until the land station runs.
	 */
	landTiming?: { waitMs: number; qualifyMs: number };
	frontendGate?: FrontendGateRecord;
	/** Observations only: admission never depends on these optional ledger fields. */
	landReviewReady?: LandReviewReady;
	landHadRefusal?: true;
	/** --reuse-candidate (ompkit-zakmy): the archived approved candidate this attempt adopts instead of building; kept until adopted so a deferral or resume never rebuilds it. */
	reuseSource?: ReuseSource;
	landObservation?: LandPublicationObservation;
	/**
	 * LANDAB1: whole-land retries on the same candidate after an unreproducible
	 * fresh-gate RED (the rerun went GREEN). Max 1; a second RED classifies with
	 * its own refusal instead of retrying again.
	 */
	landRetries?: number;
	/**
	 * CANCELADMIT1: the process driving this run (pid and start time), written when the run arms its signal release.
	 * `shared` is true when that process drives other runs too (pipeline serve), so `pipeline cancel` must not signal it.
	 */
	driver?: { pid: number; start: string; shared: boolean };
	/** Set only on a `BLOCKED:rework-exhausted` ledger: the named owner and the action the bead needs. */
	handoff?: PipelineHandoff;
	/**
	 * PLANSTATION1 (ompkit-23a46): the plan gate's verdict at fresh admission (configured or not, the
	 * digests it adjudicated, reasons and failing metrics). Absent on legacy ledgers and before the gate runs.
	 */
	planGate?: {
		configured: boolean;
		shadow: boolean;
		mission: string | null;
		slug: string | null;
		planRevision: string | null;
		graphRevision: string | null;
		scorerId: string | null;
		sliceSha256: string | null;
		reasons: string[];
		metrics: string[];
		at: string;
	};
	/** PLANADOPT1: the exact run and installed binary binding, and whether this invocation can credit admission. */
	launch?: { runId: string; live: boolean; credit: boolean; diagnosticOverride: string | null; binary: { path: string; installed: boolean; sha256: string | null; version: string | null }; at: string };
	updatedAt: string;
}
/**
 * Who owns a rework-exhausted bead next and what they must do, written to the ledger before the terminal state is published.
 * `via` is `lead` when the run's lead is a durable agent name, `seat` when the lead was not and the driver seat, whose
 * recorded incarnation is still the live process, took the bead instead. The terminal code stays `BLOCKED:rework-exhausted`.
 */
export interface PipelineHandoff {
	owner: string;
	action: "needs-spec";
	via: "lead" | "seat";
	reason: string;
}
export interface RoleModelChoice {
	builderModel?: string;
	reviewerModel?: string;
	verifierModel?: string;
}
export interface RoleBudgetChoice {
	builderMaxTokens?: number;
	reviewerMaxTokens?: number;
	verifierMaxTokens?: number;
}
export interface PipelineRunOptions extends RoleModelChoice, RoleBudgetChoice {
	bead: string;
	repo: string;
	parent?: string;
	/** Declared owned paths; empty (or absent) means none declared. */
	paths?: string[];
	seat?: string;
	lead?: string;
	builderLabel?: string;
	reviewerLabel?: string;
	verifierLabel?: string;
	requireDistinctReviewModel?: boolean;
	requireDistinctReviewLab?: boolean;
	/** GATEAPPROVE1: arm the second review for this run. On by default; PIPELINE_REQUIRE_SECOND_REVIEW=0 is the recorded opt-out. */
	requireSecondReview?: boolean; secondReviewer?: string;
	builderMaxTokens?: number;
	reviewerMaxTokens?: number;
	verifierMaxTokens?: number;
	attempt?: number;
	/** Archive a terminal ledger as <bead>.attempt<N>.json and start attempt N+1 (NEWATTEMPT1). */
	newAttempt?: boolean;
	splitInto?: readonly string[];
	planningMiss?: string;
	/** With --new-attempt: adopt the archived attempt's approved candidate instead of rebuilding it (ompkit-zakmy). Refused unless its diff still matches the recorded approval digest. */
	reuseCandidate?: boolean;
	/** With --reuse-candidate: adopt this operator-named commit instead of the ledger's candidate (ompkit-o0c6z); the fresh review is its only approval. */
	reuseSha?: string;
	boardChannel?: string | null;
	resultDir: string;
	timeoutS?: number;
	env?: Env;
	/** A native seat job stops just its own run, never the shared seat process. */
	signal?: AbortSignal;
	/** Set by pipeline serve: this process drives several runs, so its pid is not one run's to signal. */
	sharedDriver?: boolean; driverLease?: DriverLease;
}
export interface PipelineResult {
	bead: string;
	state: PipelineState;
	ledgerPath: string;
	landedSha: string | null;
	verifierOutcome: string | null;
	tokensTotal: number | null;
	detail: string;
	/** Set when `state` is a `DEFERRED:*` wait: the code, why, since when, and how many ticks. */
	deferred?: DeferredInfo;
}
export class PipelineRefusal extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.name = "PipelineRefusal";
		this.code = code;
	}
}
/** What a station reports when its refusal clears by itself: the run defers (or, past the tick limit, blocks as `blocked`). */
export interface Deferral {
	/** The suffix of the `DEFERRED:<code>` state, e.g. `admit:load` or `land-red-main`. */
	code: string;
	/** The terminal state the same refusal becomes after PIPELINE_DEFER_MAX_TICKS ticks. */
	blocked: PipelineState;
	detail: string;
	from: DeferFrom;
	/** An admit-time reserve that another holder won: the claim (and any partly granted hold) is returned in the same step. */
	release?: "claim";
	/** A hold the run cannot prove stays recorded: no release is attempted and the ledger is not marked released. */
	keepHold?: boolean;
	/** Optional station-specific cap on deferred ticks, never above PIPELINE_DEFER_MAX_TICKS. */
	maxTicks?: number;
}
/** Not a PipelineRefusal on purpose: every `BLOCKED:` catch rethrows it to the one handler that defers. */
export class PipelineDeferral extends Error {
	readonly deferral: Deferral;
	constructor(deferral: Deferral) {
		super(deferral.detail);
		this.name = "PipelineDeferral";
		this.deferral = deferral;
	}
}
export type Env = Record<string, string>;
function cleanEnv(env: Record<string, string | undefined>): Env {
	const out: Env = {};
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined) out[key] = value;
	}
	return out;
}
function bin(env: Env, key: string, fallback: string): string {
	const value = env[key];
	return value !== undefined && value.trim() !== "" ? value : fallback;
}
function isExecutableFile(path: string): boolean {
	try {
		const st = statSync(path);
		return st.isFile() && (st.mode & 0o111) !== 0;
	} catch {
		return false;
	}
}
/**
 * PIPEOMPPATH1: resolve the role binary once, before any side effect. The pipeline spawns its roles with
 * `omp -p`, so when omp is not runnable (a supervised service, launchd or cron whose PATH lacks it) the run used to
 * claim the bead, reserve its paths and open a checkout before failing BLOCKED:spawn-failed on ENOENT. Resolving
 * here turns that into an immediate OMP_NOT_FOUND with nothing claimed, and every spawn then uses one absolute path.
 */
export function resolveOmpBin(env: Env): string {
	const configured = (env["PIPELINE_OMP"] ?? "").trim();
	const candidate = configured === ""
		? findOnPath(env, "omp")
		: configured.includes("/")
			? resolve(configured)
			: findOnPath(env, configured);
	if (candidate === null || !isExecutableFile(candidate)) {
		const what = configured === ""
			? `omp is not an executable file on PATH (${env["PATH"] ?? "<PATH unset>"})`
			: `PIPELINE_OMP=${JSON.stringify(configured)} does not name an executable file`;
		throw new PipelineRefusal("OMP_NOT_FOUND", `${what}, so no role could be spawned; set PIPELINE_OMP to the omp binary; nothing was claimed, reserved or checked out`);
	}
	return candidate;
}
function findOnPath(env: Env, name: string): string | null {
	for (const dir of (env["PATH"] ?? "").split(":")) {
		if (dir.trim() === "") continue;
		const candidate = join(dir, name);
		if (isExecutableFile(candidate)) return candidate;
	}
	return null;
}
/** Board CLI honors the kit-wide OMP_KIT_BOARD_CLI override (diagnostics precedent). */
function boardBin(env: Env): string {
	const override = env["OMP_KIT_BOARD_CLI"];
	if (override !== undefined && override.trim() !== "") return override;
	return bin(env, "PIPELINE_VB", "vb");
}
export const ledgerPathFor = makeLedgerLocator(
	(bead) => new PipelineRefusal("INVALID_BEAD", `refusing bead id ${JSON.stringify(bead)}; want 1-64 chars of A-Za-z0-9._-`),
);

function guardedLedgerRead(path: string): PipelineLedger | null {
	const found = readCheckpointArtifact(path, 32 << 20);
	if (found.kind === "absent") return null;
	if (found.kind !== "ready") throw new PipelineRefusal(`LEDGER_${found.kind.toUpperCase()}`, `cannot read ledger ${path}: ${found.reason}`);
	try {
		const parsed = strictJson(found.artifact.bytes, { path });
		if (isRecord(parsed) && parsed.v === 1 && isRecord(parsed.shas) && isRecord(parsed.roles)) return normalizeLedger(parsed as unknown as PipelineLedger);
	} catch {
		// No malformed file is treated as a missing checkpoint by the driver.
	}
	throw new PipelineRefusal("LEDGER_CORRUPT", `invalid schema-1 ledger ${path}`);
}
export function readLedger(path: string): PipelineLedger | null {
	try { return guardedLedgerRead(path); } catch { return null; }
}
// CANCELADMIT1: stale writers cannot replace a cancelled checkpoint.
class PipelineCancelled extends Error {
	readonly state: TerminalState;
	/** Checkouts this run recorded in memory that the cancelled ledger on disk does not name: made after the cancel swept, so this run removes them. */
	readonly late: { name: string; path: string; role: string }[];
	constructor(bead: string, state: TerminalState, late: { name: string; path: string; role: string }[]) {
		super(`${bead} was cancelled (${state}); this run stops here`);
		this.name = "PipelineCancelled";
		this.state = state;
		this.late = late;
	}
}
const LEDGER_DURABILITY = { mode: 0o600, durability: "full" } as const;
const builderIntent = new WeakMap<PipelineLedger, { path: string; binding: IntentBinding; revision: string; resultDigest: string }>();
function writeLedgerAtomic(path: string, ledger: PipelineLedger): void {
	seatRunScope.getStore()?.signal?.throwIfAborted();
	if (!ledger.state.startsWith("CANCELLED:")) {
		const onDisk = guardedLedgerRead(path);
		if (onDisk !== null && onDisk.state.startsWith("CANCELLED:")) {
			const known = new Set(onDisk.checkouts.map((checkout) => checkout.name));
			const late = ledger.checkouts.filter((checkout) => !known.has(checkout.name)).map((checkout) => ({ ...checkout }));
			throw new PipelineCancelled(ledger.bead, onDisk.state as TerminalState, late);
		}
	}
	ledger.updatedAt = new Date().toISOString();
	const intent = builderIntent.get(ledger);
	const { candidate, diff } = ledger.shas;
	if (intent && ledger.state === "BUILDING" && ledger.roles.builder.outcome === "DONE" && candidate !== null && diff !== null) {
		const { calls, tokens, uncachedTokens = null } = ledger.roles.builder;
		const settled = appendIntent(intent.path, intent.revision, { ...intent.binding, state: "applied", candidate, diff, resultDigest: intent.resultDigest, calls, tokens, uncachedTokens });
		if (settled.kind !== "written") throw new PipelineRefusal("INTENT_JOURNAL_HELD", `cannot settle builder intent at ${intent.path}: ${settled.reason}`);
		builderIntent.delete(ledger);
	}
	const bytes = Buffer.from(`${JSON.stringify(ledger, null, 2)}\n`);
	atomicReplaceBytes(resolve(path), bytes, LEDGER_DURABILITY);
}
function sha256Hex(bytes: Uint8Array | string): string {
	const hash = createHash("sha256");
	hash.update(typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes));
	return hash.digest("hex");
}
/** Seconds a fresh role checkout may take to become visible (an NFS mount can lag `ovnfs new` by seconds); PIPELINE_CHECKOUT_WAIT_S overrides. */
const CHECKOUT_WAIT_DEFAULT_S = 5;
const CHECKOUT_POLL_MS = 100;

/**
 * Wait, bounded, until `<checkout>/.git` is visible before any process is
 * spawned in the checkout. A checkout still absent at the bound is spawned
 * in anyway: the spawn's own ENOENT is then recorded as BLOCKED:spawn-failed.
 */
async function awaitCheckoutVisible(ledger: PipelineLedger, env: Env, checkoutPath: string): Promise<void> {
	const raw = Number(env["PIPELINE_CHECKOUT_WAIT_S"] ?? CHECKOUT_WAIT_DEFAULT_S);
	const waitS = Number.isFinite(raw) && raw >= 0 ? raw : CHECKOUT_WAIT_DEFAULT_S;
	const gitPath = join(checkoutPath, ".git");
	const started = Date.now();
	let waited = false;
	while (!existsSync(gitPath)) {
		if (Date.now() - started >= waitS * 1000) {
			event(ledger, `checkout ${checkoutPath} not visible after ${String(waitS)}s; spawning anyway`);
			return;
		}
		waited = true;
		const tick = Promise.withResolvers<void>();
		setTimeout(tick.resolve, CHECKOUT_POLL_MS);
		await tick.promise;
	}
	if (waited) event(ledger, `checkout ${checkoutPath} became visible after ${String(Date.now() - started)}ms`);
}
/** Run the tracker CLI in the run's repository: `br` locates its tracker from the process directory, so every driver call passes `--repo`'s directory as cwd. */
function brRun(env: Env, repo: string | undefined, argv: readonly string[], timeoutS: number): Promise<ChildRun> {
	return sh([bin(env, "PIPELINE_BR", "br"), ...argv], { env, timeoutS, cwd: repo });
}
/** `sh` for a process the driver starts in a role checkout: a spawn that fails ENOENT is a recorded BLOCKED:spawn-failed, never an unhandled exception. */
async function shSpawn(argv: string[], opts: ShellOptions, what: string): Promise<ChildRun> {
	try {
		return await sh(argv, opts);
	} catch (error) {
		const code = (error as { code?: unknown } | null)?.code;
		if (code === "ENOENT" || (error instanceof Error && error.message.startsWith("ENOENT"))) {
			throw new PipelineRefusal("BLOCKED:spawn-failed", `${what}: spawn failed (${error instanceof Error ? error.message : String(error)}); custody released`);
		}
		throw error;
	}
}
function seatOf(opts: PipelineRunOptions, env: Env): string {
	const seat = (opts.seat ?? env["AGENT_NAME"] ?? "").trim();
	if (OWNER_SEAT_PATTERN.test(seat)) return seat;
	throw new PipelineRefusal("NO_SEAT_IDENTITY", "pipeline needs a valid checkout owner: pass --actor/--seat NAME or export AGENT_NAME; nothing was admitted");
}
/** The seat's own default, used after explicit models and configured role defaults. */
export function readSeatDefaultModel(seat: string, env: Env): string | null {
	const profilesDir = env["OMP_PROFILES_DIR"] ?? (env["HOME"] !== undefined && env["HOME"] !== "" ? join(env["HOME"], ".omp", "profiles") : null);
	if (profilesDir === null) return null;
	const configPath = join(profilesDir, seat, "agent", "config.yml");
	let text: string;
	try {
		text = readFileSync(configPath, "utf8");
	} catch {
		return null;
	}
	let fallback: string | null = null;
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.startsWith("#") || !trimmed.includes(":")) continue;
		const key = trimmed.slice(0, trimmed.indexOf(":")).trim();
		const raw = trimmed.slice(trimmed.indexOf(":") + 1).trim().replace(/^["']|["']$/g, "").split(/\s+#/)[0]?.trim() ?? "";
		if (raw === "") continue;
		if (key === "default_model") return raw;
		if (key === "model" && fallback === null) fallback = raw;
	}
	return fallback;
}
function roleModelOverride(role: PacketRole, opts: RoleModelChoice, env: Env): string | undefined {
	const flag = role === "builder" ? opts.builderModel : role === "reviewer" ? opts.reviewerModel : opts.verifierModel;
	if (flag?.trim()) return flag.trim();
	const fromEnv = env[`PIPELINE_${role.toUpperCase()}_MODEL`] ?? env["PIPELINE_MODEL"];
	return fromEnv?.trim() || undefined;
}
function modelLabsFor(env: Env): ModelLabs | null {
	try {
		return loadModelLabs(env["PIPELINE_MODEL_LABS"]);
	} catch {
		throw new PipelineRefusal("MODEL_LABS_INVALID", "cannot read the model-labs policy; check config/model-labs.toml or PIPELINE_MODEL_LABS");
	}
}
/** Flag, role/global env, configured role default, then the seat profile. Never invent a provider. */
function roleModelSpec(role: PacketRole, opts: RoleModelChoice, env: Env, seat: string, config?: ModelLabs | null): string {
	const override = roleModelOverride(role, opts, env);
	if (override !== undefined) return override;
	const defaults = config === undefined ? modelLabsFor(env) : config;
	if (defaults?.roles[role] !== undefined) return defaults.roles[role];
	const fromProfile = readSeatDefaultModel(seat, env);
	if (fromProfile !== null) return fromProfile;
	throw new PipelineRefusal(
		"MODEL_REQUIRED",
		`no model for role ${role}: pass --${role}-model PROVIDER/ID[,FALLBACK/ID...], set PIPELINE_${role.toUpperCase()}_MODEL, or configure a role or profile default; the driver never invents a provider`,
	);
}

/** The role's ordered model list; duplicates keep their first position. */
export function resolveRoleModels(role: PacketRole, opts: RoleModelChoice, env: Env, seat: string, config?: ModelLabs | null): string[] {
	const spec = roleModelSpec(role, opts, env, seat, config);
	const unique = [...new Set(spec.split(",").map(model => model.trim()).filter(Boolean))];
	if (unique.length === 0) {
		throw new PipelineRefusal("MODEL_REQUIRED", `no model for role ${role}: the model list ${JSON.stringify(spec)} names none`);
	}
	return unique;
}

export function resolveRoleModel(role: "builder" | "reviewer" | "verifier", opts: RoleModelChoice, env: Env, seat: string): string {
	return resolveRoleModels(role, opts, env, seat)[0] as string;
}

/**
 * RESUMEMODEL1 (ompkit-75qvk): a resume that names a role model (`--builder-model`,
 * `--reviewer-model`, `--verifier-model`) moves every still-PENDING role onto the
 * named list; a role that already ran keeps its recorded model. No flag means no
 * change: the recorded models (and their fallbacks) survive the resume untouched.
 * Env/profile defaults never re-resolve here: only an explicit resume flag moves a
 * role, so a resume under a different seat profile cannot silently swap models.
 */
export function applyResumeModels(ledger: PipelineLedger, opts: RoleModelChoice): { changed: ("builder" | "reviewer" | "verifier")[] } {
	const changed: ("builder" | "reviewer" | "verifier")[] = [];
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		const spec = role === "builder" ? opts.builderModel : role === "reviewer" ? opts.reviewerModel : opts.verifierModel;
		if (spec === undefined || spec.trim() === "") continue;
		if (ledger.roles[role].outcome !== "PENDING") continue;
		const models = [...new Set(spec.split(",").map((model) => model.trim()).filter((model) => model !== ""))];
		if (models.length === 0) continue;
		if (ledger.models[role] === models[0] && ledger.fallbackModels[role].join("\n") === models.slice(1).join("\n")) continue;
		ledger.models[role] = models[0] as string;
		ledger.fallbackModels[role] = models.slice(1);
		ledger.roles[role].model = models[0] as string;
		event(ledger, `${role} model resumed as ${models[0] as string}: a resume flag moves a pending role, a finished role keeps its recorded model`);
		changed.push(role);
	}
	return { changed };
}

function blankRole(label: string, model: string): RoleRecord {
	return { label, model, attempt: 0, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null };
}
// No built-in token cap (J-2026-12-17-05): roles run unbounded unless the
// run passes an explicit per-role flag or PIPELINE_<ROLE>_MAX_TOKENS env.
// A present-but-invalid value is still refused rather than run silent.

/** Per-role token budgets (idea 4): flags, then env, else unbounded (null). Recorded in the ledger. */
export function resolveBudgets(opts: RoleBudgetChoice, env: Env): { builder: number | null; reviewer: number | null; verifier: number | null } {
	const resolve = (flagValue: number | undefined, envKey: string): number | null => {
		const text = env[envKey];
		const raw = flagValue ?? (text !== undefined && text !== "" ? Number(text) : null);
		if (raw === null) return null;
		if (!Number.isFinite(raw) || (raw as number) <= 0) {
			throw new PipelineRefusal("INVALID_BUDGET", `${envKey} (or flag) must be a positive token count; refusing a typo budget silently`);
		}
		return Math.floor(raw as number);
	};
	return {
		builder: resolve(opts.builderMaxTokens, "PIPELINE_BUILDER_MAX_TOKENS"),
		reviewer: resolve(opts.reviewerMaxTokens, "PIPELINE_REVIEWER_MAX_TOKENS"),
		verifier: resolve(opts.verifierMaxTokens, "PIPELINE_VERIFIER_MAX_TOKENS"),
	};
}

/** Forward-fill for ledgers written before boxes/evidence/budgets existed. */
export function normalizeLedger(ledger: PipelineLedger): PipelineLedger {
	if (!Array.isArray(ledger.boxes)) ledger.boxes = [];
	if (ledger.fallbackModels === undefined || ledger.fallbackModels === null) ledger.fallbackModels = { builder: [], reviewer: [], verifier: [] };
	if (!Array.isArray(ledger.evidence)) ledger.evidence = [];
	// Ledgers written before the holder was recorded reserved under the seat.
	if (typeof ledger.reservation.holder !== "string") ledger.reservation.holder = ledger.seat;
	if (!Array.isArray(ledger.snapshots)) ledger.snapshots = [];
	for (const snapshot of ledger.snapshots) {
		if (snapshot !== null && typeof snapshot === "object" && typeof snapshot.tree !== "string") snapshot.tree = "";
	}
	if (!Array.isArray(ledger.reparents)) ledger.reparents = [];
	if (ledger.budgets === undefined || ledger.budgets === null) {
		ledger.budgets = { builder: null, reviewer: null, verifier: null };
	}
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		const record = ledger.roles[role];
		if (record.workspace === undefined) record.workspace = null;
		if (record.sawBuilderResult === undefined) record.sawBuilderResult = false;
		if (record.maxTokens === undefined) record.maxTokens = null;
		if (record.ttsrMode === undefined) record.ttsrMode = null;
	}
	// PATHSEXT1: ledgers written before extensions existed carry no request.
	if (!Array.isArray(ledger.extensionRequested)) ledger.extensionRequested = []; normalizePipelineEventTimes(ledger);
	// CLAIMRELLBL1: ledgers written before rework tracked earlier builder labels hold no prior claim.
	if (!Array.isArray(ledger.priorBuilders)) ledger.priorBuilders = [];
	return ledger;
}

/** Cap on reviewer-approved out-of-paths additions per candidate: a wider diff is re-scoped, not extended. */
export const MAX_PATH_EXTENSIONS = 4;

/**
 * Gate and release-control files an extension can never cover. Mirrors
 * config/high-risk-paths.toml (`gates` + `authority`): keep the two in sync;
 * paths-extend.test.ts fails when they drift. Covers the archived judge set:
 * the four gate patterns, every JUDGING_FILES entry from scripts/suite-metrics.py,
 * and scripts/gate-ci-only.tsv. A candidate touching one still ends
 * CANDIDATE_ESCAPES_PATHS even when the builder and reviewer name it.
 */
export const PROTECTED_EXTENSION_PATTERNS: readonly string[] = [
	"scripts/fresh-gate.sh", "scripts/commit-preflight.*", "scripts/check-commit-*", "scripts/check-staged-*",
	"scripts/affected-tests.ts", "src/affected-tests.ts", "scripts/release-*", "scripts/bead_lint.py", "scripts/kitlib_ratchet*", "scripts/kitlib-ratchet*",
	".githooks/**", "src/land.ts", "src/verify.ts", "config/high-risk-paths.toml",
	"extensions/kit-flywheel-guard.ts", "extensions/dcg-tool-bridge.ts", "src/fleet-guard/**",
	// JUDGING_FILES closure (scripts/suite-metrics.py) plus the archived gate-only manifest.
	"scripts/full-suite-verdict.sh", "scripts/full-suite-verdict-store.py", "scripts/suite-metrics.py", "scripts/full-suite-remote.py",
	"scripts/full_suite_sweep.py", "scripts/remote-run-sweep.sh", "scripts/suite_role_shellcheck.py", "scripts/disk_admission.py",
	"scripts/test-role.json", "scripts/fresh-gate-ledger.py", "scripts/suite-hermetic-env.sh", "scripts/seed-sdk-source.ts",
	"tests/cli/kit-sdk-source.ts", "src/omp-source-cache.ts", "src/state-root.ts", "src/kitlib/run.ts",
	"src/kitlib/pysafe-source.ts", "src/kitlib/tmp.ts", "src/kitlib/copy.ts", "src/kitlib/lock.ts", "src/kitlib/proc.ts",
	"scripts/kitlib_run.py", "scripts/kitlib_tmp.py", "scripts/pinned_python.py", "scripts/fixed-env.sh", "scripts/pysafe.py",
	"scripts/kitlib-tmp.sh", "scripts/kitlib-proc.sh", "scripts/kitlib-shimpath.sh", "scripts/suite-lease.sh", "scripts/kitlib_lock.py",
	"scripts/kitlib_proc.py", "scripts/test-budget.ts", "scripts/kitlib-ratchet-signal-baseline.json", ".github/test-budget.json", ".github/release-test-tiers.json",
	"scripts/gate-ci-only.tsv",
];

/** Shell-glob match with the high-risk list's semantics: `*` stays inside a segment, `**` spans any depth, `?` is one non-slash char. */
function extensionGlobMatch(pattern: string, path: string): boolean {
	const p = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*");
	return new RegExp(`^${p}$`).test(path);
}

/** Whether a path is gate or release-control material no extension may cover. */
export function isProtectedExtensionPath(path: string): boolean {
	return PROTECTED_EXTENSION_PATTERNS.some((pattern) => extensionGlobMatch(pattern, path));
}

const EXTEND_LINE = /^\s*EXTEND\s*:\s*(\S+)\s*$/i;

/**
 * `EXTEND: <path>` lines a role names in its findings; deduped, first-seen
 * order. The builder requests with them, the reviewer grants with them; an
 * APPROVE that names none grants nothing.
 */
export function parseExtensionPaths(findings: readonly unknown[]): string[] {
	const out: string[] = [];
	for (const entry of findings) {
		if (typeof entry !== "string") continue;
		for (const line of entry.split("\n")) {
			const match = EXTEND_LINE.exec(line);
			if (match !== null) {
				const named = (match[1] ?? "").trim();
				if (named !== "" && !out.includes(named)) out.push(named);
			}
		}
	}
	return out;
}

/**
 * PATHSEXT1 builder check: every touched path outside the owned set must be
 * requested, must not be gate/release-control material, and must fit the cap.
 * Anything else is the historical CANDIDATE_ESCAPES_PATHS with its message;
 * a fifth extra path ends CANDIDATE_EXTENSION_OVER_CAP.
 */
export function resolveExtensionRequest(outside: readonly string[], requested: readonly string[]): { extra: string[] } {
	const wanted = requested.filter((named) => outside.includes(named));
	const unrequested = outside.filter((named) => !wanted.includes(named));
	if (unrequested.length > 0) throw new PipelineRefusal("CANDIDATE_ESCAPES_PATHS", `candidate touches unowned paths: ${unrequested.join(", ")}`);
	const prot = wanted.filter(isProtectedExtensionPath);
	if (prot.length > 0) throw new PipelineRefusal("CANDIDATE_ESCAPES_PATHS", `candidate touches protected gate paths no extension covers: ${prot.join(", ")}`);
	if (wanted.length > MAX_PATH_EXTENSIONS) throw new PipelineRefusal("CANDIDATE_EXTENSION_OVER_CAP", `extension asks for ${String(wanted.length)} extra paths, at most ${String(MAX_PATH_EXTENSIONS)}: ${wanted.join(", ")}`);
	return { extra: wanted };
}

/**
 * PATHSEXT1 reviewer check. A REWORK returns the rework reason and never a
 * BLOCKED refusal; an APPROVE must grant every requested path with its own
 * `EXTEND: <path>` lines or the run ends REVIEWER_EXTENSION_INCOMPLETE.
 */
export function reviewExtensionOutcome(input: { verdict: "APPROVE" | "REWORK"; requested: readonly string[]; findings: readonly unknown[]; noFindingsReason: string }): { rework: string } | { extra: string[] } {
	if (input.verdict === "REWORK") {
		const reason = input.findings
			.filter((line): line is string => typeof line === "string" && line.trim() !== "")
			.map((line) => line.trim())
			.join("; ");
		return { rework: (reason !== "" ? reason : input.noFindingsReason).slice(0, REWORK_REASON_MAX) };
	}
	const approved = parseExtensionPaths(input.findings).filter((named) => input.requested.includes(named));
	const missing = input.requested.filter((named) => !approved.includes(named));
	if (missing.length > 0) throw new PipelineRefusal("REVIEWER_EXTENSION_INCOMPLETE", `reviewer APPROVE names no EXTEND line for: ${missing.join(", ")}`);
	return { extra: [...input.requested] };
}

const DIAGNOSTIC_EXACT = new Set(["OMP_KIT_BOARD_CLI", "PIPELINE_PLAN_GATE", "PIPELINE_OMP", "PIPELINE_BR", "PIPELINE_KIT", "PIPELINE_OVNFS", "PIPELINE_VB", "PIPELINE_GIT", "PIPELINE_BV", "PIPELINE_SBH", "PIPELINE_BUN", "PIPELINE_KIT_ROOT"]);
/** PLANADOPT1: an installed binary or explicitly marked run is live; an isolated diagnostic never credits. */
export const invocationIsLive = (env: Env, moduleDir: string = import.meta.dir): boolean =>
	env["PIPELINE_DIAGNOSTIC"] === "1" ? false : env["PIPELINE_LIVE"] === "1" || moduleDir.includes("$bunfs") || (!Bun.main.endsWith(".ts") && !Bun.main.endsWith("[eval]"));
/** The first diagnostic gate/command/resource/tool override present, named without its value. */
export const liveDiagnosticOverride = (env: Env): string | null =>
	env["PIPELINE_CALLER_OVERRIDE"] !== undefined ? env["PIPELINE_CALLER_OVERRIDE"] || null : (Object.keys(env).sort().find(key => (env[key] ?? "").trim() !== "" && (DIAGNOSTIC_EXACT.has(key) || key.startsWith("PIPELINE_FAKE_") || key.startsWith("PIPELINE_MEASURED_"))) ?? null);
function installedBinaryBinding(): { path: string; installed: boolean; sha256: string | null; version: string | null } {
	const path = resolve(process.execPath), installed = import.meta.dir.includes("$bunfs") || !Bun.main.endsWith(".ts");
	const sha256 = installed ? (() => { try { return createHash("sha256").update(readFileSync(path)).digest("hex"); } catch { return null; } })() : null;
	const version = installed ? (() => { try { const manifest = JSON.parse(readFileSync(join(releaseRoot(path), "release-manifest.json"), "utf8")) as { version?: unknown }; return typeof manifest.version === "string" ? manifest.version : null; } catch { return null; } })() : null;
	return { path, installed, sha256, version };
}
function newLedger(opts: PipelineRunOptions & { parent: string; derived?: readonly DerivedPath[] }, env: Env, seat: string, lead: string, modelLists: Record<PacketRole, string[]>, reviewLabRules?: LabRules): PipelineLedger {
	const models = { builder: modelLists.builder[0] as string, reviewer: modelLists.reviewer[0] as string, verifier: modelLists.verifier[0] as string };
	// Default role labels carry the bead id: the tracker admits one in_progress
	// bead per label, so concurrent beads under one seat must not share them.
	const labels = {
		builder: opts.builderLabel?.trim() || `${seat}-builder-${opts.bead}`,
		reviewer: opts.reviewerLabel?.trim() || `${seat}-reviewer-${opts.bead}`,
		verifier: opts.verifierLabel?.trim() || `${seat}-verifier-${opts.bead}`,
	};
	const declared = [...(opts.paths ?? [])];
	// DERIVEPATHS1: a bead with no declared line owns the paths its acceptance derived, and the ledger says so. The
	// reservation is taken on them like any declared hold; the event is the audit trail of the derivation.
	const derived = [...(opts.derived ?? [])];
	const owned = declared.length > 0 ? declared : derived.map((entry) => entry.path);
	const derivedShown = derived.map((entry) => `${entry.path} (${entry.basis})`).join(", ");
	const budgets = resolveBudgets(opts, env);
	const builderRecord = blankRole(labels.builder, models.builder);
	const reviewerRecord = blankRole(labels.reviewer, models.reviewer);
	const verifierRecord = blankRole(labels.verifier, models.verifier);
	builderRecord.maxTokens = budgets.builder;
	reviewerRecord.maxTokens = budgets.reviewer;
	verifierRecord.maxTokens = budgets.verifier;
	const seedTime = new Date().toISOString(), live = invocationIsLive(env), override = liveDiagnosticOverride(env);
	return {
		v: 1,
		bead: opts.bead,
		repo: opts.repo,
		parent: opts.parent,
		paths: owned,
		...(derived.length === 0 ? {} : { derivedPaths: derived }),
		seat,
		lead,
		boardChannel: opts.boardChannel?.trim() || env["PIPELINE_BOARD_CHANNEL"]?.trim() || null,
		attempt: opts.attempt ?? 1,
		labels,
		priorBuilders: [],
		models,
		fallbackModels: { builder: modelLists.builder.slice(1), reviewer: modelLists.reviewer.slice(1), verifier: modelLists.verifier.slice(1) },
		requireDistinctReviewModel: opts.requireDistinctReviewModel ?? false,
		...(reviewLabRules === undefined ? {} : { reviewLabRules }),
		secondReview: secondReviewChain({
			mode: opts.requireSecondReview === false || env["PIPELINE_REQUIRE_SECOND_REVIEW"] === "0" ? "off" : "flag",
			flag: false,
			reviewedBy: null,
			checkedBy: null, ...((opts.secondReviewer ?? env["PIPELINE_SECOND_REVIEWER"] ?? "").trim() === "" ? {} : { requestedReviewer: (opts.secondReviewer ?? env["PIPELINE_SECOND_REVIEWER"] ?? "").trim() }),
		}),
		state: "ADMITTED",
		roles: { builder: builderRecord, reviewer: reviewerRecord, verifier: verifierRecord },
		activeRoles: [],
		shas: { candidate: null, landed: null, diff: null },
		reservation: { paths: owned, released: owned.length === 0, holder: labels.builder },
		checkouts: [],
		snapshots: [],
		reparents: [],
		events: derived.length > 0
			? [`admitted by ${seat} for lead ${lead}; paths derived from the acceptance (no \`paths:\` line): ${derivedShown}`]
			: owned.length === 0
				? [`admitted by ${seat} for lead ${lead}; no declared paths, reservation deferred to post-review diff paths`]
				: [`admitted by ${seat} for lead ${lead}`], eventTimes: [seedTime], eventWallTimes: [seedTime],
		tokensTotal: null,
		boxes: [],
		evidence: [],
		budgets,
		extensionRequested: [],
		launch: { runId: `${opts.bead}#${String(opts.attempt ?? 1)}`, live, credit: live && override === null, diagnosticOverride: override, binary: installedBinaryBinding(), at: seedTime },
		updatedAt: seedTime,
	};
}

/** Independence: three distinct agent labels; the seat is never a role. */
export function assertIndependence(ledger: PipelineLedger): void {
	const { builder, reviewer, verifier } = ledger.labels;
	if (reviewer === builder) {
		throw new PipelineRefusal("REVIEWER_EQUALS_BUILDER", `refusing reviewer label ${JSON.stringify(reviewer)}: the reviewer must differ from the builder; pick distinct --builder-label/--reviewer-label`);
	}
	if (verifier === builder || verifier === reviewer) {
		throw new PipelineRefusal("VERIFIER_NOT_INDEPENDENT", `refusing verifier label ${JSON.stringify(verifier)}: the verifier must differ from builder and reviewer; pick a third --verifier-label`);
	}
	if (builder === ledger.seat || reviewer === ledger.seat || verifier === ledger.seat) {
		throw new PipelineRefusal("ROLE_IS_SEAT", "refusing a role label equal to the seat: role agents are background agents of the seat, never the seat itself");
	}
	const refusal = reviewerModelRefusal(ledger, ledger.models.reviewer);
	if (refusal !== null) throw refusal;
}

function distinctLabRefusal(rules: LabRules, builder: string, reviewer: string): PipelineRefusal | null {
	const builderLab = labOf(builder, rules);
	const reviewerLab = labOf(reviewer, rules);
	if (builderLab === UNKNOWN_LAB || reviewerLab === UNKNOWN_LAB) {
		return new PipelineRefusal("REVIEW_LAB_UNKNOWN", `cannot establish distinct review labs for ${builder} and ${reviewer}; check the model-labs provider mapping`);
	}
	return builderLab === reviewerLab
		? new PipelineRefusal("REVIEW_LAB_EQUALS_BUILD_LAB", `reviewer model ${reviewer} and builder model ${builder} share lab ${builderLab}; choose a distinct --reviewer-model`)
		: null;
}

export interface DistinctReviewerChoice {
	model: string;
	index: number;
	builderFamily: string;
	tried: { model: string; family: string; reason: string }[];
}

/**
 * SAMEFAMILY1: a lane with multiple candidate models must pick a reviewer from
 * another family than the builder, or refuse at admission with every candidate
 * tried and why each was rejected. Unknown families are never accepted as
 * distinct because they cannot prove independence.
 */
export function selectDistinctReviewerModel(builder: string, candidates: readonly string[], rules: LabRules): DistinctReviewerChoice {
	const builderFamily = labOf(builder, rules);
	const tried: DistinctReviewerChoice["tried"] = [];
	for (let index = 0; index < candidates.length; index += 1) {
		const model = candidates[index] as string;
		const family = labOf(model, rules);
		if (builderFamily !== UNKNOWN_LAB && family !== UNKNOWN_LAB && family !== builderFamily) {
			return { model, index, builderFamily, tried };
		}
		const reason = builderFamily === UNKNOWN_LAB
			? `builder ${builder} has unknown family`
			: family === UNKNOWN_LAB
				? "candidate family is unknown"
				: `same family ${family} as builder`;
		tried.push({ model, family, reason });
	}
	const attempts = tried.length === 0
		? "no reviewer candidates configured"
		: tried.map((entry) => `${entry.model} (${entry.family}: ${entry.reason})`).join("; ");
	throw new PipelineRefusal(
		"ROUTE_NO_DISTINCT_REVIEWER",
		`no reviewer candidate has a distinct family from builder ${builder} (${builderFamily === UNKNOWN_LAB ? "UNKNOWN" : builderFamily}); candidates tried: ${attempts}`,
	);
}

function reviewerModelRefusal(ledger: PipelineLedger, model: string): PipelineRefusal | null {
	if (ledger.requireDistinctReviewModel && model === ledger.models.builder) {
		return new PipelineRefusal(
			"REVIEW_MODEL_EQUALS_BUILD_MODEL",
			`refusing reviewer model ${JSON.stringify(model)}: --require-distinct-review-model is set and the reviewer must not run the builder model`,
		);
	}
	return ledger.reviewLabRules === undefined ? null : distinctLabRefusal(ledger.reviewLabRules, ledger.models.builder, model);
}

/**
 * CLAIMRELLBL1: every builder label that may hold this run's claim or its
 * earlier reservation. The current builder label first, then each earlier
 * builder label a rework rotated away from, deduplicated. The claim release
 * and the earlier-hold settlement both consult this list, so a bead claimed
 * or reserved under an earlier label is never stranded when the label moves.
 */
export function builderClaimLabels(ledger: Pick<PipelineLedger, "labels"> & { priorBuilders?: readonly string[] }): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const label of [ledger.labels.builder, ...(ledger.priorBuilders ?? [])]) {
		if (typeof label !== "string" || label === "" || seen.has(label)) continue;
		seen.add(label);
		out.push(label);
	}
	return out;
}

/** The cancel request `pipeline cancel` writes beside a ledger; the run's signal handler reads it. Not a `.json` file, so no ledger scan sees it. */
function cancelRequestPath(ledgerPath: string): string {
	return `${ledgerPath}.cancel`;
}

/** The cancel request for this attempt only: a request written for an earlier attempt of the bead is ignored. */
function readCancelRequest(ledgerPath: string, attempt: number): CancelRequest | null {
	return readCancelRequestFile(cancelRequestPath(ledgerPath), attempt);
}

/** Allow three more land attempts after a gate that did not judge the candidate. */
const UNJUDGED_MAX_TICKS = 3;

/** The concurrency cap counts every in-flight role agent, not just builders. */
function countActiveAgents(resultDir: string, exceptBead: string): number {
	let count = 0;
	let entries: string[] = [];
	try {
		entries = readdirSync(resultDir);
	} catch {
		return 0;
	}
	for (const entry of entries) {
		if (!entry.endsWith(".json") || entry === `${exceptBead}.json`) continue;
		const ledger = readLedger(join(resultDir, entry));
		if (ledger === null || isTerminal(ledger.state) || isDeferred(ledger.state)) continue;
		count += Math.max(ledger.activeRoles.length, 1);
	}
	return count;
}

/** Portable free-bytes check: `df -kP` reports the same statvfs numbers everywhere. */
type VolumeSpace = { free: number; capacity: number | null; mount: string | null };

/**
 * ADMITDISKVOL1 (measured 2026-12-10): free space is a property of the VOLUME holding the result directory,
 * not of the host. A lane whose result root sat on a 9.3 GiB sibling volume was refused with
 * `admit:disk ... need 10737418240` forever while the main disk had 132 GB free, and the detail named two byte
 * counts and no mount, so the reader had to guess. The capacity comes back with the free bytes for the same
 * reason: a need larger than the volume can ever hold cannot clear by waiting, and must not defer silently.
 * `PIPELINE_FAKE_FREE_BYTES` is the test seam (the load gate already has `PIPELINE_FAKE_LOAD1`).
 */
async function volumeSpace(dir: string, env: Env, timeoutS: number): Promise<VolumeSpace | null> {
	const fake = env["PIPELINE_FAKE_FREE_BYTES"];
	if (fake !== undefined) {
		const value = Number(fake);
		if (Number.isFinite(value) && value >= 0) {
			return { free: value, capacity: null, mount: "PIPELINE_FAKE_FREE_BYTES" };
		}
	}
	const df = await sh(["df", "-kP", dir], { env, timeoutS: Math.min(timeoutS, 30) });
	if (df.rc === 0) {
		const lines = df.stdout.trim().split("\n");
		if (lines.length >= 2) {
			const cells = (lines[1] ?? "").trim().split(/\s+/);
			const capacity = Number(cells[1]);
			const available = Number(cells[3]);
			if (Number.isFinite(available) && available >= 0) {
				return {
					free: available * 1024,
					capacity: Number.isFinite(capacity) && capacity > 0 ? capacity * 1024 : null,
					mount: cells[5] ?? null,
				};
			}
		}
	}
	return null;
}

/** Same directory after dropping trailing slashes, or after symlinks resolve (a /var fixture dir is /private/var on disk). */
function samePath(a: string, b: string): boolean {
	const bare = (value: string): string => (value.length > 1 ? value.replace(/\/+$/, "") : value);
	if (bare(a) === bare(b)) return true;
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return false;
	}
}

/**
 * MOUNTADMIT1 (ompkit-999ki): is the ovnfs checkout mount alive, and is it the checkout root? The live daemon's `ovnfs status`
 * names its mount; that mount must equal the checkout root (PIPELINE_CHECKOUT_ROOT, else the mount the daemon names) and the
 * root must be a mount point, so a dead daemon, a root served by another mount and a plain directory standing where the mount
 * should be all read as down. A status that names no mount with no root configured has nothing to compare and passes. Runs
 * through the same command seam as every other tool, so a test fakes `ovnfs` and `df`.
 */
async function probeCheckoutMount(env: Env, cwd: string, timeoutS: number): Promise<{ ok: boolean; detail: string; root: string | null }> {
	const probeS = Math.min(timeoutS, 30);
	let status: ChildRun;
	try {
		status = await sh([bin(env, "PIPELINE_OVNFS", "ovnfs"), "status"], { cwd, env, timeoutS: probeS });
	} catch (error) {
		return { ok: false, detail: `ovnfs status could not run: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300), root: env["PIPELINE_CHECKOUT_ROOT"]?.trim() || null };
	}
	const said = `${status.stdout}${status.stderr}`.trim().replace(/\s+/g, " ").slice(0, 240);
	if (status.rc !== 0 || status.timedOut) {
		return { ok: false, detail: `ovnfs status ${status.timedOut ? "timed out" : `exited ${String(status.rc)}`}: ${said}`, root: env["PIPELINE_CHECKOUT_ROOT"]?.trim() || null };
	}
	const named = /^mount\s+(\S.*?)\s*$/m.exec(status.stdout)?.[1] ?? null;
	const configured = env["PIPELINE_CHECKOUT_ROOT"]?.trim() ?? "";
	const root = configured !== "" ? configured : named;
	if (root === null) return { ok: true, detail: "ovnfs status names no mount and no PIPELINE_CHECKOUT_ROOT is set; nothing to compare", root: null };
	if (named === null) return { ok: false, detail: `ovnfs status names no mount; checkout root ${root}; status: ${said}`, root };
	if (!samePath(named, root)) return { ok: false, detail: `ovnfs mount ${named} is not the checkout root ${root}`, root };
	const df = await sh(["df", "-kP", root], { env, timeoutS: probeS });
	const row = df.stdout.trim().split("\n")[1] ?? "";
	const mountedOn = row.trim().split(/\s+/).slice(5).join(" ");
	if (df.rc !== 0 || mountedOn === "") return { ok: false, detail: `df of checkout root ${root} failed (rc ${String(df.rc)}): ${(df.stderr || df.stdout).trim().slice(0, 160)}`, root };
	if (!samePath(mountedOn, root)) return { ok: false, detail: `checkout root ${root} is not a mount point (it sits on ${mountedOn})`, root };
	return { ok: true, detail: `mount ${named} is the checkout root`, root };
}

/**
 * CHECKOUTFLOOR1 (ompkit-conveyor-checkout-floor-6bn8e): free bytes on the volume holding the checkout
 * root. The generic PIPELINE_FAKE_FREE_BYTES prices the result volume, never this one, so it is masked
 * here; PIPELINE_FAKE_BACKING_FREE_BYTES (+ optional PIPELINE_FAKE_BACKING_MOUNT) is this gate's own seam.
 */
async function backingVolumeSpace(root: string, env: Env, timeoutS: number): Promise<VolumeSpace | null> {
	const fake = env["PIPELINE_FAKE_BACKING_FREE_BYTES"];
	if (fake !== undefined) {
		const value = Number(fake);
		if (!Number.isFinite(value) || value < 0) return null;
		return { free: value, capacity: null, mount: env["PIPELINE_FAKE_BACKING_MOUNT"] ?? "PIPELINE_FAKE_BACKING_MOUNT" };
	}
	const rest = { ...env };
	delete rest["PIPELINE_FAKE_FREE_BYTES"];
	return volumeSpace(root, rest, timeoutS);
}

interface GateVerdict {
	ok: boolean;
	code: string;
	detail: string;
	/** A refusal that clears by itself (load, disk, concurrency, a held declared path): the run defers instead of blocking. */
	defer?: boolean;
	/** The terminal state a deferred refusal becomes past the tick limit, when it is not `BLOCKED:<code>`. */
	blocked?: PipelineState;
	/** The hold may exist on the Board and this run cannot prove it: the deferral keeps it recorded and never releases it unproven. */
	keepHold?: boolean;
}

/**
 * A Board answer that did not settle a reservation call clears by itself: the Board is slow or unreachable, or the create's outcome
 * was not confirmed (the reserve verb wraps BOARD_RESERVATION_UNRESOLVED in BOARD_UNAVAILABLE). Another holder, an ownership refusal
 * and a request the Board answered and refused (HTTP 4xx) do not clear by waiting: they win over a transient marker in the same text.
 */
export function boardTransient(text: string): boolean {
	return /BOARD_UNAVAILABLE|BOARD_RESERVATION_UNRESOLVED/.test(text) && !/RESERVED_BY_OTHER|RESERVATION_CONFLICT|NOT_OWNER|not (?:the )?owner|HTTP 4\d\d/i.test(text);
}

async function admissionGates(ledger: PipelineLedger, env: Env, opts: { timeoutS: number; resultDir: string }): Promise<GateVerdict> {
	const liveOverride = invocationIsLive(env) ? liveDiagnosticOverride(env) : null;
	if (liveOverride !== null) return { ok: false, code: "admit:diagnostic-override", detail: `live invocation refuses diagnostic override ${liveOverride}; remove ${liveOverride} and run the installed release without diagnostic overrides` };
	// The cap fits the host unless PIPELINE_MAX_AGENTS says otherwise (how-we-work §6, J-2026-12-09-10):
	// a five-agent default on a two-core VPS oversubscribes, and on a 32-core Studio it wastes it. The basis
	// is recorded in the ledger event so the number is visible rather than assumed.
	const hostCap = machineBounds().concurrency(2, 8);
	const maxAgents = Number(env["PIPELINE_MAX_AGENTS"] ?? String(hostCap.value));
	if (!Number.isFinite(maxAgents) || maxAgents < 1) {
		return { ok: false, code: "admit:concurrency-config", detail: `PIPELINE_MAX_AGENTS=${JSON.stringify(env["PIPELINE_MAX_AGENTS"] ?? "")} is not a positive number` };
	}
	event(ledger, `agent cap ${maxAgents}: ${env["PIPELINE_MAX_AGENTS"] === undefined ? hostCap.basis : "PIPELINE_MAX_AGENTS override"}`);
	const active = countActiveAgents(opts.resultDir, ledger.bead);
	if (active + 1 > maxAgents) {
		return { ok: false, code: "admit:concurrency", detail: `${active} role agent(s) in flight across ${opts.resultDir}; cap is ${maxAgents} per seat including reviewer and verifier`, defer: true };
	}
	const need = Number(env["PIPELINE_DISK_NEED_BYTES"] ?? String(DEFAULT_DISK_NEED_BYTES));
	const space = await volumeSpace(opts.resultDir, env, opts.timeoutS);
	if (space === null) {
		return { ok: false, code: "admit:disk-unreadable", detail: `free bytes under ${opts.resultDir} could not be read; refusing to spawn without a disk gate`, defer: true };
	}
	const where = space.mount === null ? opts.resultDir : `${space.mount} (holding ${opts.resultDir})`;
	// A need the volume can never hold is not a wait: it is a configuration defect. Deferring it spins the lane
	// forever with no reader-visible difference from a busy disk, which is how a conveyor goes quiet while the
	// host looks healthy.
	if (space.capacity !== null && Number.isFinite(need) && need > space.capacity) {
		return {
			ok: false,
			code: "admit:disk-impossible",
			detail: `need ${need} bytes, but ${where} can hold at most ${space.capacity} bytes; this cannot clear by waiting - move the result root to a larger volume or lower PIPELINE_DISK_NEED_BYTES`,
		};
	}
	if (Number.isFinite(need) && need > 0 && space.free < need) {
		return { ok: false, code: "admit:disk", detail: `only ${space.free} bytes free on ${where}; need ${need}`, defer: true };
	}
	const load1 = env["PIPELINE_FAKE_LOAD1"] !== undefined ? Number(env["PIPELINE_FAKE_LOAD1"]) : loadavg()[0] ?? 0;
	const ncpu = env["PIPELINE_FAKE_NCPU"] !== undefined ? Number(env["PIPELINE_FAKE_NCPU"]) : Math.max(cpus().length, 1);
	const fit = resourceFitAdmission({ env, load1, ncpu, needBytes: need, freeBytes: space.free, capacityBytes: space.capacity, destination: where });
	if (!fit.admitted) return { ok: false, code: fit.code, detail: fit.detail, defer: fit.defer };
	const mount = await probeCheckoutMount(env, ledger.repo, opts.timeoutS);
	if (!mount.ok) {
		return { ok: false, code: "admit:mount", detail: `the checkout mount is not live; no checkout created and no role started: ${mount.detail}`, defer: true };
	}
	// CHECKOUTFLOOR1 (ompkit-conveyor-checkout-floor-6bn8e): the builder checkout lives on the backing volume
	// behind the checkout root; a healthy result volume never overrides it or unmeasured identity.
	if (mount.root !== null) {
		const backing = await backingVolumeSpace(mount.root, env, opts.timeoutS);
		if (backing === null) {
			return { ok: false, code: "admit:backing-unresolved", detail: `backing bytes under the checkout root ${mount.root} could not be read; no claim and no checkout on an unmeasured volume`, defer: true };
		}
		const tree = trackedTreeBytes(ledger.repo, ledger.parent);
		if (tree === null) {
			return { ok: false, code: "admit:backing-unsized", detail: `the exact parent tree of ${ledger.parent} could not be measured; refusing to create bytes that cannot be sized`, defer: true };
		}
		const verdict = admitLargeByteWork(mount.root, tree, { probe: () => ({ free: backing.free, size: backing.capacity ?? backing.free }) });
		if (!verdict.allowed) {
			return { ok: false, code: "admit:backing-disk", detail: `only ${String(verdict.freeBytes)} bytes free on ${backing.mount ?? mount.root} (holding the checkout root); need ${String(verdict.neededBytes)} for the exact parent tree plus floor ${String(verdict.floorBytes)}; the result volume does not override the backing store`, defer: true };
		}
	}
	// PLANSTATION1 (ompkit-23a46): the plan gate is an admit precondition, never a seventh station.
	// It runs on fresh admission/re-dispatch of an ADMITTED ledger here, before claim, reserve or spawn;
	// BUILDING/REVIEWING/LANDING ledgers never re-enter this branch, so running work is never blocked retroactively.
	const planGate = await planAdmissionGate(ledger, env, opts.timeoutS);
	if (!planGate.ok) return { ok: false, code: "plan-gate", detail: planGate.detail };
	const frontendGate = await frontendAdmissionGate(ledger, env, opts.timeoutS); if (!frontendGate.ok) return { ok: false, code: "frontend-gate", detail: frontendGate.detail };
	return { ok: true, code: "admit:ok", detail: `disk free ${space.free} bytes on ${space.mount ?? opts.resultDir}; load ${load1} on ${ncpu} cores; ${active} agent(s) in flight` };
}

/**
 * PLANBUNFS1 (ompkit-aw0oi): resolve the kit root for the plan gate when the
 * driver runs from a bundled binary. A compiled release serves sources from
 * `/$bunfs/...`, so `resolve(import.meta.dir, "..")` points at a virtual path
 * with no `config/planning-score.toml` and the gate refuses SCORER_UNAVAILABLE.
 * `PIPELINE_KIT_ROOT` still wins as an explicit override; otherwise a bundled
 * run resolves through the executable's release root (`<prefix>/releases/<v>`
 * via `releaseRoot(process.execPath)`), and a source run keeps the
 * `import.meta.dir` layout. `moduleDir`/`execPath` are injectable so the
 * packaged entry is testable without a real binary.
 */
export function resolvePipelineKitRoot(
	env: Env,
	moduleDir: string = import.meta.dir,
	execPath: string = process.execPath,
): string {
	const override = env["PIPELINE_KIT_ROOT"];
	if (override !== undefined && override !== "") return override;
	const bundled = moduleDir.includes("$bunfs");
	if (bundled) {
		try {
			return releaseRoot(execPath);
		} catch {
			return resolve(moduleDir, "..");
		}
	}
	try {
		if (!Bun.main.endsWith(".ts")) return releaseRoot(execPath);
	} catch {
		// No release identity follows from an unrecognized launcher: source layout.
	}
	return resolve(moduleDir, "..");
}

/**
 * PLANSTATION1: evaluate the repository's recorded plan verdict and the bead's recorded non-author
 * slice review at fresh admission. A repository with no `.omp/plan.toml` is not configured and admits
 * as before; every configured repository fails closed on missing, stale, red or self-reviewed evidence.
 * `PIPELINE_PLAN_GATE=shadow` records the would-be refusal and admits (pilot rollout).
 */
async function planAdmissionGate(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<{ ok: true } | { ok: false; detail: string }> {
	const at = new Date().toISOString();
	const home = env["HOME"] ?? process.env.HOME ?? "";
	let planConfig: PlanConfigEntry | null;
	try {
		planConfig = loadRepoPlanConfig(ledger.repo, home);
	} catch (error) {
		const detail = `plan gate refused: reasons: PLAN_CONFIG_INVALID (${error instanceof Error ? error.message : String(error)})`;
		ledger.planGate = { configured: true, shadow: false, mission: null, slug: null, planRevision: null, graphRevision: null, scorerId: null, sliceSha256: null, reasons: ["PLAN_CONFIG_INVALID"], metrics: [], at };
		event(ledger, detail);
		return { ok: false, detail };
	}
	if (planConfig === null) {
		ledger.planGate = { configured: false, shadow: false, mission: null, slug: null, planRevision: null, graphRevision: null, scorerId: null, sliceSha256: null, reasons: [], metrics: [], at };
		event(ledger, "plan gate: not configured (no .omp/plan.toml); admit proceeds");
		const runtime = admissionRuntimeRefusal(ledger.repo, null, ledger.reservation.paths); if (!runtime.ok) return { ok: false, detail: runtime.detail }; if (runtime.warning !== undefined) event(ledger, runtime.warning); return { ok: true };
	}
	const runtime = admissionRuntimeRefusal(ledger.repo, planConfig, ledger.reservation.paths); if (!runtime.ok) return { ok: false, detail: runtime.detail }; if (runtime.warning !== undefined) event(ledger, runtime.warning); const kitRoot = resolvePipelineKitRoot(env);
	let tuning: PlanningScoreTuning;
	try {
		tuning = loadPlanningScoreConfig(kitRoot, ledger.repo, home).tuning;
	} catch (error) {
		const detail = `plan gate refused: reasons: SCORER_UNAVAILABLE (${error instanceof Error ? error.message : String(error)})`;
		ledger.planGate = { configured: true, shadow: false, mission: planConfig.mission, slug: null, planRevision: null, graphRevision: null, scorerId: null, sliceSha256: null, reasons: ["SCORER_UNAVAILABLE"], metrics: [], at };
		event(ledger, detail);
		return { ok: false, detail };
	}
	const fields = await readBeadFields(env, ledger.bead, timeoutS, ledger.repo);
	const evaluation = evaluatePlanGate({
		repoRoot: ledger.repo, mission: planConfig.mission, planPath: planConfig.planPath,
		beadExternalRef: fields.externalRef ?? null, beadId: ledger.bead, seat: ledger.seat, tuning,
	});
	const shadow = env["PIPELINE_PLAN_GATE"] === "shadow";
	ledger.planGate = {
		configured: true, shadow, mission: evaluation.mission, slug: evaluation.slug,
		planRevision: evaluation.planRevision, graphRevision: evaluation.graphRevision,
		scorerId: evaluation.scorerId, sliceSha256: evaluation.sliceSha256,
		reasons: evaluation.reasons, metrics: evaluation.metrics, at,
	};
	if (!evaluation.ok) {
		if (shadow) {
			event(ledger, `plan gate (shadow): would block BLOCKED:plan-gate: ${evaluation.detail}`);
			return { ok: true };
		}
		event(ledger, evaluation.detail);
		return { ok: false, detail: evaluation.detail };
	}
	event(ledger, `${evaluation.detail} (graph ${(evaluation.graphRevision ?? "").slice(0, 12)} scorer ${evaluation.scorerId.slice(0, 12)})`);
	return { ok: true };
}

/**
 * sbh is an optional detected adapter only: when present its verdict is
 * recorded, but the portable `df` gate above governs. Absence is normal.
 */
async function sbhAdvisory(env: Env, timeoutS: number): Promise<string> {
	if (env["PIPELINE_SBH_ADAPTER"] === "0") return "sbh adapter disabled by PIPELINE_SBH_ADAPTER=0; portable default governs";
	const probe = await sh([bin(env, "PIPELINE_SBH", "sbh"), "check", "--need", "10G"], { env, timeoutS: Math.min(timeoutS, 30) });
	if (probe.rc === 0) return `sbh advisory: sufficient (${probe.stdout.trim().slice(0, 120)})`;
	return "sbh advisory unavailable; portable default governs";
}

/** One Board thread mentioning the lead, only for BLOCKED/PARKED outcomes that need a decision. Success needs no reader. */
async function postBlocker(env: Env, ledger: PipelineLedger, code: string, detail: string, timeoutS: number, handoffUnconfirmed = false): Promise<void> {
	if (ledger.boardChannel === null || ledger.boardChannel.trim() === "") {
		event(ledger, `blocker Board post skipped: no board channel (pass --board-channel or PIPELINE_BOARD_CHANNEL); ${code} ${detail}`);
		return;
	}
	const owner = ledger.handoff?.owner ?? ledger.lead;
	const next = ledger.handoff === undefined
		? "Reopen when the named condition is fixed; the driver never retries a refusal."
		: `${handoffLine(ledger.handoff)}${handoffUnconfirmed ? " Intended handoff only; confirm the tracker assignee before reopening." : ""}`;
	const text = `@${owner} BLOCKED ${ledger.bead} ${code}: ${detail}. ${next}`;
	const post = await sh(
		[boardBin(env), "post", ledger.boardChannel, text, "--label", "kind=pipeline-blocker", "--idempotency-key", `pipeline-${ledger.bead}-${code}`],
		{ env, timeoutS },
	);
	event(ledger, post.rc === 0 ? `blocker posted in ${ledger.boardChannel} mentioning ${owner}` : `blocker post failed (rc ${String(post.rc)}): ${post.stderr.slice(0, 200)}`);
}

/**
 * Release the hold the ledger records, as its holder. Null when nothing was recorded as held or the release succeeded
 * (release of an absent hold is a no-op); otherwise the refusal text, with the record left unreleased for a later retry.
 */
async function releaseReservation(env: Env, ledger: PipelineLedger, timeoutS: number): Promise<string | null> {
	if (ledger.reservation.released || ledger.reservation.paths.length === 0) return null;
	const kit = bin(env, "PIPELINE_KIT", "omp-kit");
	const rel = await sh([kit, "release", ...ledger.reservation.paths, "--project", ledger.repo], { env: { ...env, AGENT_NAME: ledger.reservation.holder }, timeoutS });
	ledger.reservation.released = rel.rc === 0;
	if (rel.rc === 0) ledger.reservation.pending = false;
	const text = `reservation release failed (rc ${String(rel.rc)}): ${rel.stderr.slice(0, 160)}`;
	event(ledger, rel.rc === 0 ? `released reservation ${ledger.reservation.paths.join(", ")}` : text);
	return rel.rc === 0 ? null : text;
}

async function releaseCustody(env: Env, ledger: PipelineLedger, path: string, timeoutS: number): Promise<void> {
	await releaseReservation(env, ledger, timeoutS);
	for (const checkout of ledger.checkouts) {
		if (checkout.role === "builder" && ledger.parkedBuilder?.checkout === checkout.name) {
			event(ledger, `kept checkout ${checkout.name}: unreviewed ${ledger.parkedBuilder.sha} (${ledger.parkedBuilder.diff}) parked over budget`);
			continue;
		}
		// ROLETIMEOUTRESCUE1 (ompkit-qbpbh): a builder stopped at its deadline may already have committed its
		// candidate, and with no result file that commit is the only copy. keepBuilderWork snapshots a dirty
		// tree and returns no snapshot for a clean one, so the checkout would be removed with the commit still
		// unrecorded (review finding, 2026-12-17). Keep it, as cancelLedger already does for its own sweep.
		// Scoped to BLOCKED:ROLE_TIMEOUT with nothing recorded: that is the state where the builder had no
		// result file at all (ompkit-jyrsu). Every other blocked path keeps its existing cleanup — the
		// keep-partial PIPELINESNAPKEEP1 tests require a clean committed checkout to be removed there.
		if (checkout.role === "builder" && (ledger.state === "BLOCKED:BUILDER_CANDIDATE_NOT_HEAD" || ledger.state === "BLOCKED:BUILDER_TOUCHED_REPO")) { event(ledger, `kept checkout ${checkout.name}: the builder result was refused (${ledger.state}), not removed`); continue; }
		if (checkout.role === "builder" && ledger.state === "BLOCKED:ROLE_TIMEOUT" && ledger.shas.candidate === null) {
			const head = existsSync(checkout.path) ? await runGit(env, checkout.path, ["rev-parse", "HEAD"], timeoutS) : null;
			const sha = head !== null && head.rc === 0 ? head.stdout.trim() : "";
			if (timedOutCommitIsCandidate(ledger.parent, sha)) {
				const onParent = await runGit(env, checkout.path, ["merge-base", "--is-ancestor", ledger.parent, sha], timeoutS);
				if (onParent.rc === 0) {
					event(ledger, `kept checkout ${checkout.name}: it holds commit ${sha.slice(0, 12)} on ${ledger.parent.slice(0, 12)}, its only copy, for the next attempt`);
					continue;
				}
			}
		}
		let snapshot: SealedSnapshot | null = null;
		if (checkout.role === "builder") {
			const kept = await keepBuilderWork(env, ledger, checkout, timeoutS);
			if (!kept.keep) continue;
			snapshot = kept.snapshot;
		}
		await removeCheckout(env, ledger, path, checkout, snapshot, ledger.repo, timeoutS);
	}
}

interface KeptSnapshot {
	checkout: string;
	id: string;
	tree: string;
}

type SealedSnapshot = KeptSnapshot & { original: CheckoutInstance };
type SnapshotRecovery = { attempt: number; snapshot: KeptSnapshot; original: CheckoutInstance; recovery: CheckoutInstance };

async function checkoutInstance(env: Env, repo: string, name: string, timeoutS: number): Promise<CheckoutInstance | null> {
	const ovnfs = bin(env, "PIPELINE_OVNFS", "ovnfs");
	const run = await sh([ovnfs, "ls", name, "--json"], { cwd: repo, env, timeoutS });
	return run.rc === 0 ? checkoutFromListing(run.stdout, name) : null;
}

/** Confirm through the native listing that a snapshot is listed with a sealed tree (and, when asked, the expected checkout/tree). */
async function listedSnapshot(
	env: Env,
	ovnfs: string,
	target: string | null,
	cwd: string,
	id: string,
	timeoutS: number,
	want: { checkout?: string; tree?: string; dependent?: string } = {},
): Promise<ListedSnapshot> {
	const ls = await sh([ovnfs, "ls", ...(target === null ? [] : [target]), "--json"], { cwd, env, timeoutS });
	return decodeListedSnapshot(ls, target, id, want);
}

/**
 * Custody release never discards unique bytes: a builder checkout holding
 * uncommitted or untracked work is frozen with `ovnfs snap --wait`, confirmed
 * sealed through the native listing, and removed only while its snapshot is
 * retained (`ovnfs rm --sticky-snapshots`). The seal is only a proposed
 * recovery pointer until removal and the retained readback succeed.
 * Returns keep=false when the work cannot be proven safe (status unreadable,
 * snapshot refused, or snapshot not listed with a sealed tree), so the checkout stays.
 */
async function keepBuilderWork(env: Env, ledger: PipelineLedger, checkout: { name: string; path: string }, timeoutS: number): Promise<{ keep: boolean; snapshot: SealedSnapshot | null }> {
	const previous = ledger.snapshotRecoveries?.find(row => row.original.name === checkout.name);
	if (previous !== undefined) {
		event(ledger, `checkout ${checkout.name} not removed again: its recovery locator already names ${previous.recovery.name}`);
		return { keep: false, snapshot: null };
	}
	if (!existsSync(checkout.path)) return { keep: true, snapshot: null };
	const status = await runGit(env, checkout.path, ["status", "--porcelain", "--untracked-files=all"], timeoutS);
	if (status.rc !== 0) {
		event(ledger, `checkout ${checkout.name} kept: status unreadable (rc ${String(status.rc)}): ${status.stderr.slice(0, 120)}`);
		return { keep: false, snapshot: null };
	}
	const changed = status.stdout.split("\n").filter((line) => line.trim() !== "").length;
	if (changed === 0) return { keep: true, snapshot: null };
	const original = await checkoutInstance(env, ledger.repo, checkout.name, timeoutS);
	if (original === null || original.path !== checkout.path) {
		event(ledger, `checkout ${checkout.name} kept: dirty checkout instance was not confirmed`);
		return { keep: false, snapshot: null };
	}
	const ovnfs = bin(env, "PIPELINE_OVNFS", "ovnfs");
	const snap = await sh([ovnfs, "snap", checkout.name, "--label", `pipeline ${ledger.bead} attempt ${String(ledger.attempt)}`, "--wait"], { cwd: ledger.repo, env, timeoutS });
	const id = snap.stdout.trim().split("\n").pop()?.trim() ?? "";
	if (snap.rc !== 0 || id === "") {
		event(ledger, `checkout ${checkout.name} kept: ${String(changed)} changed path(s) and snapshot failed (rc ${String(snap.rc)}): ${snap.stderr.slice(0, 120)}`);
		return { keep: false, snapshot: null };
	}
	const confirmed = await listedSnapshot(env, ovnfs, checkout.name, ledger.repo, id, timeoutS, { checkout: checkout.name });
	if (!confirmed.ok) {
		event(ledger, `checkout ${checkout.name} kept: ${String(changed)} changed path(s) and snapshot ${id} not confirmed usable: ${confirmed.detail}`);
		return { keep: false, snapshot: null };
	}
	return { keep: true, snapshot: { checkout: checkout.name, id, tree: confirmed.tree, original } };
}

/**
 * Remove a checkout through the one shared authority. A checkout with a kept
 * snapshot is removed with `--sticky-snapshots` so the snapshot is never
 * discarded by the removal. Keep a reopened dependent checkout until native
 * readback proves the exact retained snapshot. A failed readback must not
 * strand the builder bytes or advertise a broken snapshot pointer.
 */
async function removeCheckout(
	env: Env,
	ledger: PipelineLedger | null,
	path: string,
	checkout: { name: string; role?: string },
	snapshot: SealedSnapshot | null,
	repo: string,
	timeoutS: number,
	label = `checkout ${checkout.name}`,
	retainedRef?: string,
): Promise<{ removed: boolean; snapshotRetained: boolean | null; detail: string }> {
	const ovnfs = bin(env, "PIPELINE_OVNFS", "ovnfs");
	const recovery = snapshot === null ? null : `${checkout.name}-recover-${randomUUID().slice(0, 8)}`;
	let recoveryPath: string | undefined;
	if (snapshot !== null && recovery !== null) {
		const opened = await sh([ovnfs, "new", "--from", snapshot.id, "--name", recovery], { cwd: repo, env, timeoutS, ...(ledger === null ? {} : { finishCheckoutCreate: { name: recovery, role: "recovery", run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, seat: ledger.seat, repo, base: null } }) });
		const checked = opened.rc === 0
			? await listedSnapshot(env, ovnfs, checkout.name, repo, snapshot.id, timeoutS, { ...snapshot, dependent: recovery })
			: { ok: false, detail: `reopen failed (rc ${String(opened.rc)}): ${opened.stderr.slice(0, 120)}` } as const;
		const instance = checked.ok ? await checkoutInstance(env, repo, recovery, timeoutS) : null;
		// CHECKOUTHOOKS1: the retained recovery checkout is created by the conveyor too, so a hand push from it is gated like any other.
		if (ledger !== null && instance !== null) {
			await awaitCheckoutVisible(ledger, env, instance.path);
			if (await wireCheckoutHooks(instance.path, repo, env, timeoutS) === "failed") {
				event(ledger, `recovery checkout ${recovery} could not be wired to the source pre-push gate; a hand push from it would run no gate`);
			}
		}
		if (ledger === null || instance === null) {
			const detail = `${label} kept: recovery checkout ${recovery} not confirmed: ${checked.ok ? "no bound ledger or checkout instance" : checked.detail}`;
			if (ledger !== null) event(ledger, detail);
			return { removed: false, snapshotRetained: null, detail };
		}
		recoveryPath = instance.path;
		const locator: SnapshotRecovery = {
			attempt: ledger.attempt,
			snapshot: { checkout: snapshot.checkout, id: snapshot.id, tree: snapshot.tree },
			original: snapshot.original,
			recovery: instance,
		};
		(ledger.snapshotRecoveries ??= []).push(locator);
		try {
			writeLedgerAtomic(path, ledger);
			const reopened = readLedger(path);
			if (reopened?.bead !== ledger.bead || reopened.attempt !== ledger.attempt ||
				!reopened.snapshotRecoveries?.some(row => JSON.stringify(row) === JSON.stringify(locator))) {
				throw new Error("provisional locator did not read back");
			}
		} catch (error) {
			const detail = `${label} kept: recovery locator for ${recovery} not durable: ${error instanceof Error ? error.message : String(error)}`;
			event(ledger, detail);
			return { removed: false, snapshotRetained: null, detail };
		}
	}
	const parentOverlay = checkout.role === "parent" && ledger?.shas.candidate
		? { candidate: ledger.shas.candidate, includes: isTestPath } : undefined;
	const rm = await settlePipelineRemoval({
		name: checkout.name, repo, env, run: ledger === null ? undefined : `${ledger.bead}#${String(ledger.attempt)}`,
		ticket: ledger?.bead, role: checkout.role, retainedRef, parentOverlay,
		pinHead: checkout.role === "builder" && retainedRef === undefined,
		snapshot: snapshot !== null && recoveryPath !== undefined ? { originalId: snapshot.original.id, recoveryPath } : undefined,
	});
	if (rm.rc !== 0) {
		const detail = `${label} removal refused (rc ${String(rm.rc)}): ${rm.stderr.slice(0, 120)}${recovery === null ? "" : `; recovery checkout ${recovery} retained`}`;
		if (ledger !== null) event(ledger, detail);
		return { removed: false, snapshotRetained: null, detail };
	}
	if (snapshot === null || recovery === null) {
		const detail = `removed ${label}`;
		if (ledger !== null) event(ledger, detail);
		return { removed: true, snapshotRetained: null, detail };
	}
	// Removed checkout snapshots are orphans in the daemon inventory, not in
	// the repo or live-checkout selectors.
	const confirmed = await listedSnapshot(env, ovnfs, null, repo, snapshot.id, timeoutS, { ...snapshot, dependent: recovery });
	if (!confirmed.ok) {
		const detail = `${label} removed but snapshot ${snapshot.id} is not confirmed retained: ${confirmed.detail}; keep recovery checkout ${recovery}`;
		if (ledger !== null) event(ledger, detail);
		return { removed: true, snapshotRetained: false, detail };
	}
	// This cleanup does not remove its own fallback. The locator remains usable
	// even if the driver stops before publishing the final snapshot receipt.
	const detail = `removed ${label}; snapshot ${snapshot.id} (tree ${snapshot.tree}) retained; reopen with: ovnfs new --from ${snapshot.id}; recovery checkout ${recovery} retained`;
	if (ledger !== null) {
		ledger.snapshots.push({ checkout: snapshot.checkout, id: snapshot.id, tree: snapshot.tree });
		event(ledger, detail);
		try {
			writeLedgerAtomic(path, ledger);
			await postBeadComment(env, ledger, `pipeline ${detail}`, timeoutS);
		}
		catch (error) { event(ledger, `snapshot ${snapshot.id} comment failed: ${error instanceof Error ? error.message : String(error)}`); }
	}
	return { removed: true, snapshotRetained: true, detail };
}

async function postBeadComment(env: Env, ledger: PipelineLedger, text: string, timeoutS: number): Promise<void> {
	const comment = await brRun(env, ledger.repo, ["comments", "add", ledger.bead, text, "--actor", ledger.seat], timeoutS);
	if (comment.rc !== 0) {
		throw new PipelineRefusal("COMMENT_FAILED", `bead comment for ${ledger.bead} refused (rc ${String(comment.rc)}): ${comment.stderr.slice(0, 200)}`);
	}
	event(ledger, `bead comment posted (${text.length} chars)`);
}

function roleLine(role: string, record: RoleRecord, outcome: string): string {
	const tokens = record.tokens === null ? "UNKNOWN" : String(record.tokens);
	const calls = record.calls === null ? "UNKNOWN" : String(record.calls);
	return `${role}: model=${record.model} label=${record.label} calls=${calls} tokens=${tokens} attempt=${record.attempt} outcome=${outcome}`;
}

function commentBlock(ledger: PipelineLedger): string {
	return [
		roleLine("builder", ledger.roles.builder, ledger.roles.builder.outcome),
		roleLine("reviewer", ledger.roles.reviewer, ledger.roles.reviewer.outcome),
		roleLine("verifier", ledger.roles.verifier, ledger.roles.verifier.outcome),
		boxesLine(ledger),
	].join("\n");
}

export const CHECKOUT_NAME_MAX = 32;

/**
 * CHECKOUTHOOKS1 (ompkit-9vgbt): an ovnfs checkout gets its own git dir and no hooks, so a `git push` from
 * it runs no gate at all - not the fresh gate, not the raw-main-push refusal. Point the checkout's
 * core.hooksPath at the source repository's installed hooks so every push from a checkout is judged
 * exactly as one from the canonical repo. A source with no hooks directory is left alone: there is
 * nothing to inherit, and inventing a path would be a gate that never runs.
 */
export type CheckoutHooksWire = "wired" | "source-has-no-hooks" | "failed";

export async function wireCheckoutHooks(checkout: string, repo: string, env: Env, timeoutS: number): Promise<CheckoutHooksWire> {
	const git = bin(env, "PIPELINE_GIT", "git");
	const source = await sh([git, "-C", repo, "rev-parse", "--path-format=absolute", "--git-path", "hooks"], { env, timeoutS });
	const hooks = source.rc === 0 ? source.stdout.trim() : "";
	if (hooks === "" || !isAbsolute(hooks)) return "failed";
	// Git only runs a hook that is executable; a present but non-executable pre-push is a gate that never runs.
	let runnable = false;
	try { runnable = (statSync(join(hooks, "pre-push")).mode & 0o111) !== 0; } catch { runnable = false; }
	if (!runnable) return "source-has-no-hooks";
	const wired = await sh([git, "-C", checkout, "config", "core.hooksPath", hooks], { env, timeoutS });
	return wired.rc === 0 ? "wired" : "failed";
}

/**
 * ovnfs checkout name within CHECKOUT_NAME_MAX chars (longer names alias on
 * truncation). Standalone drivers derive it from bead, role, and attempt;
 * seat drivers add a per-run nonce so lost-reply recovery can prove ownership.
 */
export function checkoutName(bead: string, role: "build" | "replay" | "verify" | "parent" | "pr" | "stale", attempt: number, serial = 0): string {
	// `serial` keeps a second checkout for the same role and attempt (a replay after a re-parent) from colliding with a first one that could not be removed.
	const base = `w1-${bead}-${role}-${attempt}${serial > 0 ? `-p${String(serial)}` : ""}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
	const nonce = seatRunScope.getStore()?.checkoutNonce;
	if (nonce !== undefined) return `${base.slice(0, CHECKOUT_NAME_MAX - 17)}-${sha256Hex(`${nonce}:${base}`).slice(0, 16)}`;
	if (base.length <= CHECKOUT_NAME_MAX) return base;
	const hash = sha256Hex(base).slice(0, 12);
	return `${base.slice(0, CHECKOUT_NAME_MAX - 13)}-${hash}`;
}

/**
 * Admit: claim the bead as the builder label, then reserve and check out.
 * The builder-actor preflight refuses while the bead is assigned to anyone
 * but the builder label, so a seat-held bead is reassigned first, as the
 * seat; any other holder stays BLOCKED (the driver never steals a bead).
 */
async function admit(ledger: PipelineLedger, env: Env, opts: { timeoutS: number; resultDir: string }): Promise<GateVerdict> {
	const kit = bin(env, "PIPELINE_KIT", "omp-kit");
	const { assignee } = await readBeadFields(env, ledger.bead, opts.timeoutS, ledger.repo);
	if (assignee !== null && assignee !== ledger.labels.builder) {
		if (assignee !== ledger.seat) {
			return { ok: false, code: "admit:preflight", detail: `${ledger.bead} is assigned to ${assignee}: ask the holder` };
		}
		const reassign = await brRun(env, ledger.repo, ["update", ledger.bead, "--assignee", ledger.labels.builder, "--actor", ledger.seat], opts.timeoutS);
		if (reassign.rc !== 0) {
			return { ok: false, code: "admit:preflight", detail: `br reassign refused (rc ${String(reassign.rc)}): ${reassign.stderr.slice(0, 240)}` };
		}
		event(ledger, `reassigned ${ledger.bead} from ${assignee} to ${ledger.labels.builder}`);
	}
	const preflight = await sh([kit, "preflight", "claim", ledger.bead, "--project", ledger.repo, "--actor", ledger.labels.builder, "--json"], { env, timeoutS: opts.timeoutS });
	if (preflight.rc !== 0) {
		return { ok: false, code: "admit:preflight", detail: `preflight claim refused (rc ${String(preflight.rc)}): ${(preflight.stdout + preflight.stderr).slice(0, 240)}` };
	}
	const claim = await brRun(env, ledger.repo, ["update", ledger.bead, "--claim", "--actor", ledger.labels.builder], opts.timeoutS);
	if (claim.rc !== 0) {
		return { ok: false, code: "admit:claim", detail: `br claim refused (rc ${String(claim.rc)}): ${claim.stderr.slice(0, 240)}` };
	}
	// Declared paths are optional: with none declared the builder works in its
	// own checkout (isolation already prevents collisions while building) and
	// the driver reserves the candidate diff's paths after APPROVE, before land.
	if (ledger.reservation.paths.length > 0) {
		// The ledger names the hold before the reserve call can create it, marked unconfirmed: a run killed anywhere inside the call leaves a record a rerun settles by reserving again.
		ledger.reservation.released = false;
		ledger.reservation.pending = true;
		writeLedgerAtomic(ledgerPathFor(opts.resultDir, ledger.bead), ledger);
		const reserve = await sh([kit, "reserve", ...ledger.reservation.paths, "--reason", ledger.bead, "--project", ledger.repo], { env: { ...env, AGENT_NAME: ledger.labels.builder }, timeoutS: opts.timeoutS });
		if (reserve.rc !== 0) {
			const refused = reserve.stdout + reserve.stderr;
			const detail = `reservation refused (rc ${String(reserve.rc)}): ${refused.slice(0, 240)}`;
			// The Board did not settle the call: the hold may exist, so it stays recorded (pending) and the next tick's reserve, which the Board replays by its journaled key, settles it.
			if (boardTransient(refused)) return { ok: false, code: "board-unavailable", detail, defer: true, blocked: "BLOCKED:reservation", keepHold: true };
			// Another holder has the declared paths: that clears when they release or the hold expires, so the admit is retried. Any other refusal is final.
			return { ok: false, code: "reservation", detail, defer: RESERVATION_HELD.test(refused) };
		}
		// Confirmed, and on disk before anything else can be killed: a rerun of a run that died after this line releases the proven hold before it reserves again, never a second set on top.
		ledger.reservation.pending = false;
		writeLedgerAtomic(ledgerPathFor(opts.resultDir, ledger.bead), ledger);
		event(ledger, `reserved ${ledger.reservation.paths.join(", ")} for ${ledger.bead}`);
	} else {
		event(ledger, "no declared paths: reservation deferred to post-review diff paths");
	}
	const name = checkoutName(ledger.bead, "build", ledger.attempt);
	const ovnfs = bin(env, "PIPELINE_OVNFS", "ovnfs");
	const created = await sh([ovnfs, "new", "--name", name, "--rev", ledger.parent], { cwd: ledger.repo, env, timeoutS: opts.timeoutS, finishCheckoutCreate: { name, role: "builder", run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, seat: ledger.seat, repo: ledger.repo, base: ledger.parent } });
	const checkoutPath = created.stdout.trim().split("\n").pop() ?? "";
	if (created.rc !== 0 || checkoutPath === "" || !checkoutPath.startsWith("/")) {
		return { ok: false, code: "admit:checkout", detail: `ovnfs checkout ${name} at ${ledger.parent} failed (rc ${String(created.rc)}): ${created.stderr.slice(0, 240)}` };
	}
	ledger.checkouts.push({ name, path: checkoutPath, role: "builder" });
	event(ledger, `builder checkout ${name} at ${checkoutPath}`);
	await awaitCheckoutVisible(ledger, env, checkoutPath);
	if (await wireCheckoutHooks(checkoutPath, ledger.repo, env, opts.timeoutS) === "failed") {
		return { ok: false, code: "admit:checkout", detail: `builder checkout ${checkoutPath} could not be wired to the source pre-push gate; a push from it would run no gate` };
	}
	return { ok: true, code: "admit:ok", detail: "claim, reservation and builder checkout hold" };
}
const ROLE_EFFECTS = ["read-file", "write-file", "network", "tracker"] as const;
export type RoleCapability = Readonly<{ effect: typeof ROLE_EFFECTS[number]; target: string }>;
type RoleInputSource = "request" | "model-output";
type RoleInputDecision<T> = { kind: "dispatched"; value: T } | {
	kind: "refused"; code: "ROLE_INPUT_INVALID" | "ROLE_SCOPE_DENIED"; source: RoleInputSource;
};

/** Execute only the trusted, exact grant; the caller supplies the audit locator independently of role bytes. */
export function dispatchRoleInput<T>(
	scope: readonly RoleCapability[], source: RoleInputSource, text: string, execute: (grant: RoleCapability) => T,
): RoleInputDecision<T> {
	const refuse = (code: Extract<RoleInputDecision<T>, { kind: "refused" }>["code"]): RoleInputDecision<T> => ({ kind: "refused", code, source });
	if (text.length > 16 * 1024) return refuse("ROLE_INPUT_INVALID");
	let value: unknown;
	try {
		value = strictJson(new TextEncoder().encode(text), { path: source, maxDepth: 2 });
	} catch {
		return refuse("ROLE_INPUT_INVALID");
	}
	if (!isRecord(value) || typeof value.effect !== "string" || typeof value.target !== "string"
		|| Object.keys(value).length !== 2 || !ROLE_EFFECTS.some(effect => effect === value.effect)) return refuse("ROLE_INPUT_INVALID");
	const request = value as RoleCapability;
	const grant = scope.find(({ effect, target }) => effect === request.effect && target === request.target);
	if (grant === undefined) return refuse("ROLE_SCOPE_DENIED");
	return { kind: "dispatched", value: execute(grant) };
}

export { buildRolePrompt, roleResultSchema } from "./role-prompt.ts"; export type { RoleIdentity } from "./role-prompt.ts";

interface RoleSpawn {
	file: RoleFile;
	promptBytes: number;
	resultDigest: string;
	budgetError?: PipelineRefusal;
}

interface RoleFile {
	v: number;
	bead: string;
	role: string;
	agent: string;
	model: string;
	/** The review session id the role ran in, when the spawn or the role states one. */
	session?: string;
	attempt: number;
	parentSha: string;
	candidateSha?: string;
	landedSha?: string;
	diffSha256?: string;
	independence?: { wroteChange?: boolean; wroteFixture?: boolean; priorRoles?: string[] };
	commands?: { cmd: string; rc: number; outputSha256?: string }[];
	control?: { cmd: string; rc: number };
	planted?: { cmd: string; rc: number };
	usage?: { calls?: number | null; tokens?: number | null };
	verdict: string;
	findings?: string[];
}

function roleResultFile(resultDir: string, bead: string, role: PacketRole): string {
	return join(resultDir, `${bead}.${role}.result.json`);
}

/** The second reviewer's agent label: a reviewer spawn, but never the first reviewer's label. */
export function secondReviewerLabel(ledger: Pick<PipelineLedger, "seat" | "bead"> & { secondReview?: string }): string {
	return (ledger.secondReview === undefined ? null : requestedSecondReviewer(ledger.secondReview)) ?? `${ledger.seat}-second-reviewer-${ledger.bead}`;
}

/** The second reviewer's result file: beside the first reviewer's, never overwriting it. */
export function secondReviewerResultFile(resultDir: string, bead: string): string {
	return join(resultDir, `${bead}.second-reviewer.result.json`);
}

/** The driver-owned session token's prompt section: states the token and the echo rule. Appended only to second-reviewer prompts. */
export function secondReviewerPromptSuffix(token: string): string {
	return `\nYou are the second reviewer for this run. Your review session id is ${token}: write it verbatim in your result file's "session" field. The first reviewer's verdict is not in your packet and you must not look for it; judge the candidate diff independently.`;
}
/** Judgment margin added on top of 2N when a role deadline is sized from recorded replays (REVIEWDEADLINE1). */
export const REPLAY_JUDGMENT_MARGIN_S = 300;

/**
 * REVIEWDEADLINE1: total seconds of the latest driver replay pass over the
 * ledger's acceptance boxes. Each box keeps its most recent recorded replay
 * duration, so a later pass replaces an earlier one instead of adding to it;
 * records without durationMs (old ledgers, agent-reported evidence) count 0.
 */
export function recordedReplaySeconds(ledger: PipelineLedger): number {
	const latest = new Map<string, number>();
	for (const record of ledger.evidence) {
		if (record.replayClass !== "driver-replayed") continue;
		const duration = record.durationMs;
		if (duration === undefined || !Number.isFinite(duration) || duration <= 0) continue;
		latest.set(record.box, duration);
	}
	let totalMs = 0;
	for (const value of latest.values()) totalMs += value;
	return totalMs / 1000;
}

// Reviewer/verifier overrides win; otherwise REVIEWDEADLINE1 budgets twice the recorded box replay plus judgment, capped by the builder budget.
export function roleTimeout(role: PacketRole, timeoutS: number, env: Env, replaySeconds = 0): number {
	if (role === "builder") return timeoutS;
	const key = role === "reviewer" ? "PIPELINE_REVIEWER_TIMEOUT_S" : "PIPELINE_VERIFIER_TIMEOUT_S";
	const override = Number(env[key] ?? "");
	if (Number.isFinite(override) && override > 0) return Math.min(override, timeoutS);
	const share = Math.min(timeoutS, Math.max(60, Math.floor(timeoutS / 3)));
	if (!Number.isFinite(replaySeconds) || replaySeconds <= 0) return share;
	return Math.min(timeoutS, Math.max(share, Math.ceil(2 * replaySeconds + REPLAY_JUDGMENT_MARGIN_S)));
}

// PIPELINE_ROLE_TTSR defaults to mid-stream interruption; warn moves the same rules after the turn.
export type RoleTtsrMode = "interrupt" | "warn";
export const ROLE_TTSR_MODES: readonly RoleTtsrMode[] = ["interrupt", "warn"];
export const DEFAULT_ROLE_TTSR_MODE: RoleTtsrMode = "interrupt";
export const ROLE_TTSR_ENV = "PIPELINE_ROLE_TTSR";

export function resolveRoleTtsr(env: Env): RoleTtsrMode {
	const raw = (env[ROLE_TTSR_ENV] ?? "").trim();
	if (raw === "") return DEFAULT_ROLE_TTSR_MODE;
	if (raw === "interrupt" || raw === "warn") return raw;
	throw new PipelineRefusal("INVALID_ROLE_TTSR", `${ROLE_TTSR_ENV} must be "interrupt" or "warn", got ${JSON.stringify(raw)}; refusing a trial arm the ledger cannot name`);
}

export function roleOverlayYaml(mode: RoleTtsrMode = DEFAULT_ROLE_TTSR_MODE): string {
	if (mode !== "interrupt" && mode !== "warn") {
		throw new PipelineRefusal("INVALID_ROLE_TTSR", `role overlay TTSR mode must be "interrupt" or "warn", got ${JSON.stringify(mode)}`);
	}
	return `async:\n  printWake: false\ntodo:\n  reminders: false\ngoal:\n  continuationModes: []\nttsr:\n  mode: ${mode}\n`;
}

/**
 * Record which TTSR mode a role ran under on its ledger record, so a
 * randomized trial can compare conveyor roles with mid-stream rule
 * interrupts against roles where the same rules arrived as after-turn
 * warnings. Returns the overlay YAML the spawn must write.
 */
export function applyRoleTtsrMode(ledger: { roles: Record<PacketRole, Pick<RoleRecord, "ttsrMode">> }, role: PacketRole, mode: RoleTtsrMode): string {
	ledger.roles[role].ttsrMode = mode;
	return roleOverlayYaml(mode);
}

export interface RoleUsage {
	calls: number | null;
	tokens: number | null;
	uncachedTokens: number | null;
}

/** Count assistant message ends once; terminal copies can disprove coverage, not add duplicate usage. */
export function parseRoleUsage(stdout: string): RoleUsage {
	type LegacyUsage = { calls: number | null; tokens: number | null };
	const legacy = (): LegacyUsage => ({ calls: null, tokens: null });
	const primaryLegacy = legacy();
	const turnLegacy = legacy();
	let finalLegacy: LegacyUsage | null = null;
	let ends = 0;
	type Totals = { messages: number; raw: number; uncached: number; measured: boolean; complete: boolean };
	const totals = (): Totals => ({ messages: 0, raw: 0, uncached: 0, measured: false, complete: true });
	const messages = totals();
	const turns = totals();
	let final: Totals | null = null;
	let complete = true;
	const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
	const asRecord = (value: unknown): Record<string, unknown> | undefined =>
		typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
	const observe = (value: unknown, total: Totals): void => {
		const message = asRecord(value);
		if (typeof message?.["role"] !== "string") total.complete = false;
		if (message?.["role"] !== "assistant") return;
		total.messages += 1;
		const row = asRecord(message["usage"]);
		const raw = row?.["totalTokens"];
		if (!count(raw)) {
			total.complete = false;
			return;
		}
		total.measured = true;
		total.raw += raw;
		const input = row?.["input"];
		const output = row?.["output"];
		const read = row?.["cacheRead"];
		const written = row?.["cacheWrite"];
		if (count(input) && count(output) && count(read) && count(written) && input + output + read + written === raw) {
			total.uncached += input + output + written;
		} else total.complete = false;
	};
	const harvest = (value: unknown, depth: number, usage: LegacyUsage): void => {
		if (depth > 6 || value === null || typeof value !== "object") return;
		if (Array.isArray(value)) {
			for (const item of value) harvest(item, depth + 1, usage);
			return;
		}
		const record = value as Record<string, unknown>;
		const row = asRecord(record["usage"]);
		if (row !== undefined) {
			if ("tokens" in row || "calls" in row) complete = false;
			if (count(row["tokens"])) usage.tokens = (usage.tokens ?? 0) + row["tokens"];
			if (count(row["calls"])) usage.calls = (usage.calls ?? 0) + row["calls"];
		}
		const input = record["input_tokens"];
		const output = record["output_tokens"];
		const total = record["total_tokens"];
		if ("total_tokens" in record || "input_tokens" in record || "output_tokens" in record) complete = false;
		if (count(total)) usage.tokens = (usage.tokens ?? 0) + total;
		else if (count(input) && count(output)) usage.tokens = (usage.tokens ?? 0) + input + output;
		for (const item of Object.values(record)) harvest(item, depth + 1, usage);
	};
	for (const line of stdout.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed.startsWith("{")) continue;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			const event = asRecord(parsed);
			if (event === undefined) {
				complete = false;
				continue;
			}
			if ("message_end" in event) {
				ends += 1;
				complete = false;
			} else if (event["type"] === "message_end") {
				observe(event["message"], messages);
			} else if (event["type"] === "turn_end") {
				observe(event["message"], turns);
				harvest(event, 0, turnLegacy);
				continue;
			} else if (event["type"] === "agent_end") {
				final = totals();
				finalLegacy = legacy();
				harvest(event, 0, finalLegacy);
				if (Array.isArray(event["messages"])) {
					for (const message of event["messages"]) observe(message, final);
				} else final.complete = false;
				continue;
			}
			harvest(event, 0, primaryLegacy);
		} catch {
			complete = false;
		}
	}
	let { calls, tokens } = primaryLegacy;
	if (messages.measured) tokens = (tokens ?? 0) + messages.raw;
	const matches = (echo: Totals): boolean => echo.complete && echo.messages === messages.messages
		&& echo.raw === messages.raw && echo.uncached === messages.uncached;
	// A known terminal aggregate is a lower bound for a missing or damaged canonical stream.
	for (const echo of [turns, final]) {
		if (echo === null) continue;
		if (echo.measured) tokens = Math.max(tokens ?? 0, (primaryLegacy.tokens ?? 0) + echo.raw);
	}
	for (const echo of [turnLegacy, finalLegacy]) {
		if (echo?.tokens != null) tokens = Math.max(tokens ?? 0, echo.tokens);
		if (echo?.calls != null) calls = Math.max(calls ?? 0, echo.calls);
	}
	const observedCalls = Math.max(ends + messages.messages, turns.messages, final?.messages ?? 0);
	if (observedCalls > 0) calls = Math.max(calls ?? 0, observedCalls);
	const covered = complete && messages.complete && messages.measured && count(messages.raw)
		&& (turns.messages === 0 ? turns.complete : matches(turns)) && (final === null || matches(final));
	return { calls, tokens, uncachedTokens: covered ? messages.uncached : null };
}

/** Switch to the next model the run policy allows; the guard covers the actual fallback models too. */
function advanceRoleModel(ledger: PipelineLedger, role: PacketRole, reason: "provider" | "lab" = "provider"): string | null {
	const list = ledger.fallbackModels[role];
	const failed = ledger.models[role];
	while (list.length > 0) {
		const next = list.shift() as string;
		if (next === failed) {
			event(ledger, `${role} fallback ${next} skipped: it is the model that just failed`);
			continue;
		}
		const refusal = role === "reviewer" ? reviewerModelRefusal(ledger, next) : null;
		if (refusal !== null) {
			const detail = refusal.code === "REVIEW_MODEL_EQUALS_BUILD_MODEL"
				? "--require-distinct-review-model is set and it is the builder's model" : refusal.message;
			event(ledger, `reviewer fallback ${next} skipped: ${detail}`);
			continue;
		}
		ledger.models[role] = next;
		ledger.roles[role].model = next;
		event(ledger, reason === "provider"
			? `${role} (${ledger.labels[role]}) hit a provider refusal or unavailable error on ${failed}; respawned once on ${next} with the same packet and checkout`
			: `reviewer changed from ${failed} to ${next} to keep a distinct lab from the actual builder ${ledger.models.builder}`);
		return next;
	}
	return null;
}

/**
 * The child's terminal assistant error. Roles run with `--mode json`, where omp
 * reports a terminal provider failure only as the last assistant message's
 * `stopReason: "error"` and `errorMessage` in a message_end, turn_end or
 * agent_end event (print-mode.ts), then exits 1. Empty when the last assistant
 * message did not end in an error.
 */
function childTerminalError(child: ChildRun): string {
	let terminal = "";
	for (const line of child.stdout.split("\n")) {
		if (!line.trimStart().startsWith("{")) continue;
		let event: { type?: unknown; message?: unknown; messages?: unknown };
		try {
			event = JSON.parse(line) as typeof event;
		} catch {
			continue;
		}
		const messages = event.type === "agent_end" && Array.isArray(event.messages) ? event.messages : event.type === "message_end" || event.type === "turn_end" ? [event.message] : [];
		for (const message of messages) {
			if (typeof message !== "object" || message === null) continue;
			const { role, stopReason, errorMessage } = message as { role?: unknown; stopReason?: unknown; errorMessage?: unknown };
			if (role !== "assistant") continue;
			terminal = (stopReason === "error" || stopReason === "aborted") && typeof errorMessage === "string" ? errorMessage : "";
		}
	}
	return terminal;
}

/**
 * The child's error text: plain stdout lines, the terminal error and stderr.
 * Every other JSON line is the role's event stream and echoes the work it did,
 * so it is never searched.
 */
function childErrorText(child: ChildRun): string {
	const plain: string[] = [];
	for (const line of child.stdout.split("\n")) {
		if (line.trim() === "") continue;
		if (!line.trimStart().startsWith("{")) plain.push(line);
	}
	return `${plain.join("\n")}\n${childTerminalError(child)}\n${child.stderr}`;
}

/** Why a role exited nonzero with no result: its terminal error, else the stderr tail without fleet-guard banner lines. */
function roleFailedReason(child: ChildRun): string {
	const terminal = childTerminalError(child).trim();
	if (terminal !== "") return terminal.slice(0, 300);
	const tail = child.stderr.split("\n").filter((line) => !/^\s*fleet-guard:/.test(line)).join(" ").replace(/\s+/g, " ").trim().slice(-240).trim();
	return tail !== "" ? tail : "no error output (stderr held only fleet-guard lines)";
}

/** The retry command a failed role's detail names: the role model flag, the failed model, and the channel when absent. */
function roleRetryHint(role: PacketRole, model: string, boardChannel: string | null): string {
	const channel = boardChannel === null || boardChannel.trim() === "" ? "; pass --board-channel CHANNEL or PIPELINE_BOARD_CHANNEL so the pod hears of the park" : "";
	return `retry with --${role}-model PROVIDER/ID (failed model: ${model}) or set PIPELINE_${role.toUpperCase()}_MODEL${channel}`;
}

/**
 * The identity fields the driver controls and states in the role's prompt. A
 * result that omits one gets the driver's value (one ledger event per filled
 * field): different model families comply with the result schema differently,
 * and a correct verdict must not be lost to a field the driver already knows.
 * A field that is present is never touched, so a differing value still reaches
 * the label and SHA checks. Fields only the role can supply (verdict,
 * candidateSha, diffSha256, landedSha) are never filled.
 */
function fillRoleIdentity(ledger: PipelineLedger, role: PacketRole, file: RoleFile, pinned?: { agent: string; model: string }): void {
	const known: Pick<RoleFile, "bead" | "agent" | "model" | "attempt" | "parentSha"> = {
		bead: ledger.bead,
		agent: pinned?.agent ?? ledger.labels[role],
		model: pinned?.model ?? ledger.models[role],
		attempt: ledger.attempt,
		parentSha: ledger.parent,
	};
	const record = file as unknown as Record<string, unknown>;
	for (const field of ["bead", "agent", "model", "attempt", "parentSha"] as const) {
		if (record[field] !== undefined && record[field] !== null) continue;
		record[field] = known[field];
		event(ledger, `${role} result omitted ${field}; the driver filled ${JSON.stringify(known[field])}`);
	}
}

// The inherited fd keeps the exact bead fenced until its native processes stop, even if the driver dies first.
const roleLeases = new WeakMap<PipelineLedger, number>();

interface FinalizedRoleResult {
	raw: string;
	file: RoleFile;
	bytes: Uint8Array;
	digest: string;
}

function readFinalRoleResult(path: string, deadlineMs: number): FinalizedRoleResult | null {
	try {
		const before = lstatSync(path);
		if (!before.isFile() || Math.max(before.mtimeMs, before.ctimeMs) > deadlineMs) return null;
		const artifact = readLocalArtifact(path, { allowedRoot: dirname(path), maxBytes: 4 << 20 });
		const after = lstatSync(path);
		if (artifact.ino !== before.ino || artifact.dev !== before.dev || after.ino !== before.ino || after.ctimeMs !== before.ctimeMs) return null;
		const raw = new TextDecoder().decode(artifact.bytes);
		const file = JSON.parse(raw) as RoleFile;
		return file !== null && typeof file === "object" && !Array.isArray(file) ? { raw, file, bytes: artifact.bytes, digest: artifact.sha256 } : null;
	} catch {
		return null;
	}
}

async function spawnRole(
	ledger: PipelineLedger,
	role: PacketRole,
	input: RolePacketInput,
	env: Env,
	timeoutS: number,
	cwd: string,
	opts?: { label?: string; model?: string; promptSuffix?: string; fallbackModels?: string[]; changedPaths?: readonly string[]; acceptanceTail?: readonly string[]; deferFrom?: DeferFrom },
): Promise<RoleSpawn> {
	// Keep the second reviewer's model fallback cursor independent of the first reviewer.
	let spawnModel = opts?.model;
	const spawnFallbacks = [...(opts?.fallbackModels ?? [])];
	const advanceSpawn = (): string | null => {
		if (spawnModel === undefined) return advanceRoleModel(ledger, role);
		while (spawnFallbacks.length > 0) {
			const next = spawnFallbacks.shift() as string;
			if (next === spawnModel) continue;
			const skip = role === "reviewer" ? reviewerModelRefusal(ledger, next) : null;
			if (skip !== null) {
				event(ledger, `second reviewer fallback ${next} skipped: ${skip.code === "REVIEW_MODEL_EQUALS_BUILD_MODEL" ? "--require-distinct-review-model is set and it is the builder's model" : skip.message}`);
				continue;
			}
			event(ledger, `second reviewer (${label}) hit a provider refusal or unavailable error on ${spawnModel}; respawned once on ${next} with the same packet`);
			spawnModel = next;
			return next;
		}
		return null;
	};
	if (role === "reviewer" && ledger.reviewLabRules !== undefined) {
		const refusal = reviewerModelRefusal(ledger, spawnModel ?? ledger.models.reviewer);
		if (refusal !== null) {
			if (spawnModel !== undefined) throw refusal;
			if (advanceRoleModel(ledger, role, "lab") === null) throw refusal;
		}
	}
	const label = opts?.label ?? ledger.labels[role];
	const target = input.output.resultFile;
	if (existsSync(target)) unlinkSync(target);
	const reviewPaths = opts?.changedPaths?.toSorted();
	let promptBytes = 0;
	const owned = ownedTmp(`pipeline-${role}`);
	try {
		const promptFile = join(owned.path, "prompt.md");
		const overlayFile = join(owned.path, "overlay.yml");
		const ttsrMode = resolveRoleTtsr(env);
		ledger.roles[role].ttsrMode = ttsrMode;
		event(ledger, `role ${role} (${label}) runs under TTSR mode ${ttsrMode} (${ROLE_TTSR_ENV}=${JSON.stringify(env[ROLE_TTSR_ENV] ?? "")})`);
		writeFileSync(overlayFile, roleOverlayYaml(ttsrMode), "utf8");
		if (!existsSync(overlayFile)) {
			throw new PipelineRefusal("OVERLAY_MISSING", `refusing to spawn ${role}: the single-shot overlay was not written; a bare omp -p is a loop, not one shot`);
		}
		// Only the builder and verifier get a checkout; the reviewer sees the scoped packet.
		const spawnCwd = role === "reviewer" ? owned.path : cwd;
		const maxCost = env["PIPELINE_ROLE_MAX_COST"]?.trim() || undefined;
		const runOnce = async (): Promise<{ result: ChildRun; artifact: FinalizedRoleResult | null }> => {
			const model = spawnModel ?? ledger.models[role];
			// A path per physical launch, not per role/attempt; even a fallback has a new destination.
			const resultFile = join(owned.path, `${randomUUID()}.result.json`);
			const wire = { ...input, role, output: { ...input.output, resultFile } };
			const { packet } = reviewPaths === undefined ? buildBeadPacket(opts?.acceptanceTail === undefined ? wire : { ...wire, acceptance: [...wire.acceptance, ...opts.acceptanceTail] }) : fitReviewerPacket(wire, reviewPaths, opts?.acceptanceTail);
			let prompt = buildRolePrompt(role, JSON.stringify(packet), { bead: ledger.bead, agent: label, model, attempt: ledger.attempt, parentSha: ledger.parent });
			if (opts?.promptSuffix !== undefined) prompt += opts.promptSuffix;
			promptBytes = new TextEncoder().encode(prompt).length;
			writeFileSync(promptFile, prompt, "utf8");
			const schemaFile = writeRoleSchemaFile(owned.path, role);
			const argv = buildRoleSpawnArgv({ ompBin: bin(env, "PIPELINE_OMP", "omp"), promptFile, overlayFile, cwd: spawnCwd, model, label, timeoutS, schemaFile, ...(maxCost === undefined ? {} : { maxCost }) });
			ledger.roles[role].argv = [...argv];
			const fd = roleLeases.get(ledger);
			const timings: RunTimings = { spawn_started_ms: null, started_ms: null, exited_ms: null };
			const wallDeadline = Date.now() + timeoutS * 1000;
			const activeDeadline = performance.now() + timeoutS * 1000;
			const stop = new AbortController();
			// A suspend or forward clock jump may expire wall custody before the active timer. Never renew it.
			const wallProbe = setInterval(() => {
				if (Date.now() >= wallDeadline && performance.now() < activeDeadline) stop.abort();
			}, 250);
			ledger.activeRoles.push(role);
			try {
				const result = await shSpawn(argv, {
					cwd: spawnCwd, env: { ...env, AGENT_NAME: label }, timeoutS, timings,
					signal: stop.signal, ...(fd === undefined ? {} : { inherit_fds: [fd] }),
				}, `role ${role} (${label}) in ${spawnCwd}`);
				ledger.roles[role].stderrTail = result.stderr.slice(-4000);
				return { result, artifact: readFinalRoleResult(resultFile, wallDeadline) };
			} catch (error) {
				if (!stop.signal.aborted || error !== stop.signal.reason) throw error;
				return { result: { rc: null, stdout: "", stderr: "", timedOut: true }, artifact: null };
			} finally {
				clearInterval(wallProbe);
				ledger.activeRoles = ledger.activeRoles.filter((name) => name !== role);
			}
		};
		let observed = await runOnce();
		const hasVerdict = (): boolean => {
			const file = observed.artifact?.file;
			return file !== undefined && typeof file.verdict === "string"
				&& (file.bead ?? ledger.bead) === ledger.bead && file.role === role && (file.agent ?? label) === label;
		};
		let transientRetry = false, transientRequestId: string | null = null;
		// Transient provider 5xx retries once on the same model, then defers; it never falls back. A timeout or clean exit never retries.
		while (observed.result.rc !== 0 && !observed.result.timedOut && !hasVerdict()) {
			const text = childErrorText(observed.result), modelNow = spawnModel ?? ledger.models[role];
			if (transientRetry) {
				if (providerRefused(text)) break;
				if (providerTransient(text) || providerUnavailable(text)) throw new PipelineDeferral({ code: "provider-transient", blocked: "BLOCKED:ROLE_FAILED", detail: `role ${role} (${label} on ${modelNow}) still failed on a provider transient error after one same-model retry (${providerRequestId(text) ?? transientRequestId ?? "no request id was reported"}): ${roleFailedReason(observed.result)}; ${roleRetryHint(role, modelNow, ledger.boardChannel)}`, from: opts?.deferFrom ?? roleDeferFrom(role) });
				break;
			}
			if (providerTransient(text)) { transientRetry = true; transientRequestId = providerRequestId(text); event(ledger, `role ${role} (${label} on ${modelNow}) hit a transient provider server error; retrying once on the same model after a short backoff`); await providerRetryBackoff(env); observed = await runOnce(); continue; }
			if ((!providerUnavailable(text) && !providerRefused(text)) || advanceSpawn() === null) break;
			observed = await runOnce();
		}
		const { result: runResult, artifact } = observed;
		const model = spawnModel ?? ledger.models[role];
		const combined = `${runResult.stdout}\n${runResult.stderr}`;
		if (runResult.rc !== null && runResult.rc < 0 && terminationSignalReceived() !== null) {
			const station = role === "builder" ? INTERRUPTED.building : role === "reviewer" ? INTERRUPTED.reviewing : INTERRUPTED.verifying;
			throw new PipelineDeferral({ code: `${station.code}-interrupted`, blocked: "BLOCKED:ROLE_FAILED", detail: `role ${role} (${label} on ${model}) exited by signal (rc ${String(runResult.rc)}) while the driver was interrupted; ${roleRetryHint(role, model, ledger.boardChannel)}`, from: station.from });
		}
		if (!runResult.timedOut && !hasVerdict() && providerRefused(childErrorText(runResult))) {
			throw new PipelineRefusal("PROVIDER_REFUSAL", `role ${role} (${label} on ${model}) reported a provider refusal; ${roleRetryHint(role, model, ledger.boardChannel)}; parking with custody released and partials kept`);
		}
		// SIGTERM/grace is for group cleanup, never more time to submit a verdict.
		const lateAccepted = runResult.timedOut && hasVerdict();
		if (runResult.rc === 3 && /cost-gate|max-cost/i.test(combined)) {
			const channel = ledger.boardChannel === null ? "; pass --board-channel CHANNEL or PIPELINE_BOARD_CHANNEL so the pod hears of the park" : "";
			throw new PipelineRefusal("BLOCKED:role-max-cost", `role ${role} (${label} on ${model}) hit the --max-cost cap; raise PIPELINE_ROLE_MAX_COST or shrink the bead${channel}`);
		}
		if (lateAccepted) {
			event(ledger, `role ${role} (${label}) wrote its result but did not exit within ${timeoutS}s; result accepted, process stopped`);
		} else {
			if (runResult.timedOut) {
				// Preserve a timed-out builder's commit for replay; do not adopt it as a verdict.
				let committedNote = "";
				if (role === "builder") {
					const head = await runGit(env, spawnCwd, ["rev-parse", "HEAD"], 15);
					const sha = head.rc === 0 ? head.stdout.trim() : "";
					let onParent = false;
					if (timedOutCommitIsCandidate(ledger.parent, sha)) {
						const check = await runGit(env, spawnCwd, ["merge-base", "--is-ancestor", ledger.parent, sha], 15);
						onParent = check.rc === 0;
					}
					committedNote = timedOutCommitNote(ledger.parent, sha, onParent);
					if (committedNote !== "") event(ledger, `builder timed out after committing ${sha} on ${ledger.parent}; candidate not adopted`);
				}
				throw new PipelineRefusal("ROLE_TIMEOUT", `role ${role} (${label} on ${model}) did not exit within ${timeoutS}s; ${roleRetryHint(role, model, ledger.boardChannel)}${committedNote}`);
			}
			if (runResult.rc !== 0) {
				if (isRoleSchemaRefusal(runResult.rc, hasVerdict())) {
					throw new PipelineRefusal(ROLE_SCHEMA_REFUSAL_CODE, roleSchemaRefusalMessage(role, label, model, input.output.resultFile, ledger.boardChannel));
				}
				throw new PipelineRefusal("ROLE_FAILED", `role ${role} (${label} on ${model}) exited ${String(runResult.rc)}: ${roleFailedReason(runResult)}; ${roleRetryHint(role, model, ledger.boardChannel)}`);
			}
		}
		if (artifact === null) {
			throw new PipelineRefusal("ROLE_NO_RESULT", `role ${role} (${label} on ${model}) exited 0 but wrote no readable current result at ${target}; ${roleRetryHint(role, model, ledger.boardChannel)}`);
		}
		const { raw, file } = artifact;
		atomicReplaceBytes(resolve(target), artifact.bytes, { mode: 0o600, durability: role === "builder" ? "full" : "none" });
		fillRoleIdentity(ledger, role, file, spawnModel !== undefined || opts?.label !== undefined ? { agent: label, model } : undefined);
		// Measured stream first, self-report fallback; otherwise usage is unknown.
		const stream = parseRoleUsage(runResult.stdout);
		recordUsage(ledger.roles[role], file, stream);
		ledger.roles[role].workspace = spawnCwd;
		ledger.roles[role].sawBuilderResult = false;
		// Agent-reported verdicts are audit only: recorded, never satisfying.
		const verdict = typeof file.verdict === "string" ? file.verdict : null;
		if (verdict !== null) recordAgentEvidence(ledger, role, { command: `${role} result file ${input.output.resultFile}`, output: raw, verdict });
		// Preserve aggregate usage for audit; only a complete provider stream can discount cache reads.
		const budget = ledger.budgets[role];
		const used = stream.uncachedTokens ?? ledger.roles[role].tokens;
		if (budget !== null && used !== null && used > budget) {
			const measure = stream.uncachedTokens === null ? "aggregate" : "uncached";
			const error = new PipelineRefusal("BUDGET_EXHAUSTED", `role ${role} (${label} on ${model}) used ${used} ${measure} tokens over its ${budget} budget; raise it with --${role}-max-tokens N or PIPELINE_${role.toUpperCase()}_MAX_TOKENS; parking with custody released`);
			if (role !== "builder") throw error;
			return { file, promptBytes, resultDigest: artifact.digest, budgetError: error };
		}
		if (verdict === null) throw new PipelineRefusal("ROLE_NO_RESULT", `role ${role} (${label} on ${model}) reported no string verdict; ${roleRetryHint(role, model, ledger.boardChannel)}`);
		return { file, promptBytes, resultDigest: artifact.digest };
	} finally {
		owned.cleanup();
	}
}

/** ROLETIMEOUTRESCUE1 (ompkit-qbpbh): a 40-hex HEAD that differs from the ledger's parent is a possible candidate for a builder killed at its deadline. */
export function timedOutCommitIsCandidate(parent: string, headSha: string): boolean {
	return /^[0-9a-f]{40}$/.test(headSha) && headSha !== parent;
}

/** Make timed-out work findable, not adoptable without acceptance evidence (ompkit-qbpbh). */
export function timedOutCommitNote(parent: string, headSha: string, descendantOfParent: boolean): string {
	if (!timedOutCommitIsCandidate(parent, headSha) || !descendantOfParent) return "";
	return `; its checkout already holds commit ${headSha} on ${parent}: candidate NOT adopted (no result file), its checkout is kept for the next attempt`;
}

/** The environment for every git process the driver runs against a role checkout: replace objects are off, so a `git replace` in the checkout's private git dir cannot make the driver read a decoy instead of the real parent or candidate. */
function noReplaceEnv(env: Env): Env {
	return { ...env, GIT_NO_REPLACE_OBJECTS: "1" };
}

async function runGit(env: Env, cwd: string, args: string[], timeoutS: number): Promise<ChildRun> {
	return sh([bin(env, "PIPELINE_GIT", "git"), ...args], { cwd, env: noReplaceEnv(env), timeoutS });
}

function recordUsage(record: RoleRecord, file: RoleFile, stream: RoleUsage): void {
	const calls = stream.calls ?? file.usage?.calls;
	const tokens = stream.tokens ?? file.usage?.tokens;
	record.calls = typeof calls === "number" && Number.isFinite(calls) ? calls : null;
	record.tokens = typeof tokens === "number" && Number.isFinite(tokens) ? tokens : null;
	record.uncachedTokens = stream.uncachedTokens;
}

function sumTokens(ledger: PipelineLedger): number | null {
	let total = 0;
	let known = false;
	for (const record of [ledger.roles.builder, ledger.roles.reviewer, ledger.roles.verifier]) {
		if (record.tokens !== null) {
			total += record.tokens;
			known = true;
		}
	}
	return known ? total : null;
}

/**
 * Packet owned paths. The packet schema needs at least one path; a bead with
 * no declared paths builds in its own checkout, so the checkout root stands
 * in (the diff paths are reserved post-review instead).
 */
type PacketLedger = Pick<PipelineLedger, "bead" | "repo" | "parent" | "paths" | "fragmentKept">;
export function packetPaths(ledger: PacketLedger): string[] {
	if (ledger.paths.length === 0) return ["."];
	const fragment = fragmentPathFor(ledger.bead);
	return ledger.fragmentKept !== false && !ledger.paths.includes(fragment) ? [...ledger.paths, fragment] : [...ledger.paths];
}

/** Require notes when the immutable parent uses changelog.d/ or its tree is unreadable; memoize only for that parent. */
export async function fragmentRequired(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<boolean> {
	if (ledger.fragmentKept !== undefined) return ledger.fragmentKept;
	const tree = await runGit(env, ledger.repo, ["ls-tree", "-d", "--name-only", ledger.parent, "changelog.d"], timeoutS);
	ledger.fragmentKept = tree.rc !== 0 || tree.stdout.split("\n").some((line) => line.trim() === "changelog.d");
	return ledger.fragmentKept;
}
/** A change under these roots ships, so the land's notes gate wants its release-note fragment (scripts/release-notes.ts SHIPPED_PATH). */
const SHIPPED_PATH = /^(?:src|rules|scripts|extensions|installer)\//;
/** Roots that never ship as product code: documentation, fleet rules, skills, the case corpus and release notes. */
const NON_PRODUCT_ROOT = /^(?:docs|rules-fleet|skills|cases|changelog\.d)\//;
/** The TESTPATH1 test classifier is imported from acceptance-grammar.ts (one copy). */

/**
 * Whether every changed path is test material or documentation-class (root README.md, docs/, rules-fleet/, skills/,
 * cases/, changelog.d/): the candidate changes no product code, so no control can be red at a parent that already
 * carries every non-test path. Such a candidate is judged by its planted box, not by control-red-at-parent.
 */
export function changesNoProduct(changed: readonly string[]): boolean {
	return changed.length > 0 && changed.every((path) => isTestPath(path) || path === "README.md" || NON_PRODUCT_ROOT.test(path));
}

/** The commit requirements the land's notes gate enforces, stated in the builder packet. */
function commitRules(bead: string, fragmentKept: boolean): string {
	const note = fragmentKept ? `; a change under src/, rules/, scripts/, extensions/ or installer/ also adds its release note at ${fragmentPathFor(bead)}` : "";
	return `commit format: exactly one commit on the parent; the subject ends [test]; the message ends with the trailer line "Bead: ${bead}"${note}; before committing run \`sh scripts/commit-preflight.sh --message <your message file> --files <the paths you changed>\` and fix every refusal until it exits 0`;
}

/**
 * The kitlib ratchet (raw process spawns, schema allowances) judged on the
 * candidate before any reviewer is spawned. The checker is the PARENT
 * commit's scripts/*.py materialized into driver-owned scratch, never the
 * builder checkout's copy, so a candidate cannot weaken or delete the check
 * that judges it. It runs with the builder checkout as cwd, so `--head` and
 * `--base` resolve in that checkout's git dir, with replace objects disabled
 * for the driver's git calls and the ratchet's own (a `git replace` in the
 * builder's private git dir must not swap the parent or the candidate). A
 * parent whose tree lacks the script skips the check. Returns the ratchet's
 * own output as the rework reason, or null when it passes; a parent that
 * cannot be read or whose script cannot be materialized is
 * BLOCKED:ratchet-unavailable, never a silent pass.
 */
export async function kitlibRatchetProblem(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<string | null> {
	const checkout = ledger.checkouts.find((entry) => entry.role === "builder");
	const candidate = ledger.shas.candidate;
	if (checkout === undefined || candidate === null) return null;
	const script = "scripts/kitlib_ratchet.py";
	const listed = await runGit(env, checkout.path, ["ls-tree", "--name-only", ledger.parent, "--", script], timeoutS);
	if (listed.rc !== 0) {
		throw new PipelineRefusal("BLOCKED:ratchet-unavailable", `the parent ${ledger.parent.slice(0, 12)} tree could not be read in the builder checkout (rc ${String(listed.rc)}): ${listed.stderr.slice(0, 160)}`);
	}
	if (listed.stdout.trim() === "") return null;
	const owned = ownedTmp("pipeline-ratchet");
	try {
		const archive = join(owned.path, "parent-scripts.tar");
		const packed = await runGit(env, checkout.path, ["archive", "--format=tar", "-o", archive, ledger.parent, "--", ":(glob)scripts/*.py"], timeoutS);
		const unpacked = packed.rc === 0 ? await sh(["tar", "-xf", archive, "-C", owned.path], { env, timeoutS }) : packed;
		if (unpacked.rc !== 0 || !existsSync(join(owned.path, script))) {
			throw new PipelineRefusal("BLOCKED:ratchet-unavailable", `the parent's ${script} could not be materialized (rc ${String(unpacked.rc)}): ${unpacked.stderr.slice(0, 160)}`);
		}
		const done = await sh([bin(env, "PIPELINE_PYTHON", "python3"), "-B", join(owned.path, script), "--head", candidate, "--base", ledger.parent, "--format", "text"], { cwd: checkout.path, env: noReplaceEnv(env), timeoutS });
		if (done.rc === 0 && !done.timedOut) return null;
		const output = `${done.stdout}\n${done.stderr}`.replace(/\s+/g, " ").trim();
		return `${script} refused the candidate (exit ${done.timedOut ? "timeout" : String(done.rc)}): ${output.slice(0, 300)}`;
	} finally {
		owned.cleanup();
	}
}

/**
 * Red-green proof, run before any reviewer: the CONTROL box's command runs in
 * a checkout of the PARENT commit with the CANDIDATE's test paths overlaid
 * (isTestPath: tests, their fixtures and data, co-located *.test.* files) and
 * nothing else, so product code of any layout stays at the parent while the
 * tests and their fixtures come along. The control must NOT meet its stated
 * outcome there: the new tests fail against the old code, and not merely for
 * lack of a fixture. Three refusals:
 *   - the candidate changed product code but no test path: no test proves the
 *     change, whether or not the control would be red (NO_TEST_PATH);
 *   - the control still passes at the parent (CONTROL_PASSES_AT_PARENT), which
 *     also makes `planted: true -> rc 0` harmless;
 *   - the control times out at the parent: that is not a red, it is
 *     BLOCKED:parent-proof-timeout.
 * A candidate that changes no product code (changesNoProduct: only tests, docs,
 * rules-fleet, skills, cases) cannot make its control red at the parent by
 * construction; it skips the parent run and is judged by its planted box, which
 * the acceptance must carry (NO_PLANTED_BOX otherwise).
 * Returns the rework reason, or null when the control is red or the planted box
 * judges the candidate.
 */
export async function controlRedProblem(ledger: PipelineLedger, env: Env, acceptance: BeadAcceptance, timeoutS: number): Promise<string | null> {
	const control = acceptance.boxes.find((box) => box.role === "control");
	const builder = ledger.checkouts.find((entry) => entry.role === "builder");
	const candidate = ledger.shas.candidate;
	if (control === undefined || builder === undefined || candidate === null) return null;
	const names = await runGit(env, builder.path, ["diff", "--name-only", "--no-renames", "--diff-filter=ACMRT", ledger.parent, candidate, "--"], timeoutS);
	if (names.rc !== 0) throw new PipelineRefusal("BLOCKED:parent-overlay", `the candidate's changed paths could not be listed (rc ${String(names.rc)}): ${names.stderr.slice(0, 160)}`);
	const changed = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
	if (changesNoProduct(changed)) {
		if (!acceptance.boxes.some((box) => box.role === "planted")) {
			return `NO_PLANTED_BOX: the candidate changes no product code (only tests, README.md, docs, rules-fleet, skills, cases or release notes), so its control cannot be red at the parent; its planted box is the proof and the acceptance has none`;
		}
		event(ledger, `control box [${control.label}] not run at the parent: the candidate's ${String(changed.length)} changed path(s) are all tests or documentation-class, so its planted box is the proof`);
		return null;
	}
	const overlay = changed.filter(isTestPath);
	if (overlay.length === 0) {
		return `NO_TEST_PATH: the candidate changed no test path (a tests/, test/, spec/, __tests__/ or Tests/ path, or a *.test.*, *.spec.*, *_test.* or *Tests.* file; no test proves the change); add or change a test that fails against the old code and passes with the change`;
	}
	const at = await prepareParentCheckout(ledger, env, timeoutS);
	const owned = ownedTmp("pipeline-overlay");
	try {
		const archive = join(owned.path, "candidate-overlay.tar");
		const packed = await runGit(env, builder.path, ["--literal-pathspecs", "archive", "--format=tar", "-o", archive, candidate, "--", ...overlay], timeoutS);
		const unpacked = packed.rc === 0 ? await sh(["tar", "-xf", archive, "-C", at.path], { env, timeoutS }) : packed;
		if (unpacked.rc !== 0) {
			throw new PipelineRefusal("BLOCKED:parent-overlay", `the candidate's ${String(overlay.length)} test path(s) could not be overlaid on the parent checkout (rc ${String(unpacked.rc)}): ${unpacked.stderr.slice(0, 160)}`);
		}
	} finally {
		owned.cleanup();
	}
	const ran = await shSpawn(["/bin/sh", "-c", control.cmd], { cwd: at.path, env, timeoutS }, `red-green proof of control box [${control.label}] in ${at.path}`);
	if (ran.timedOut) {
		throw new PipelineRefusal("BLOCKED:parent-proof-timeout", `the control box [${control.label}] \`${control.cmd}\` did not finish within ${String(timeoutS)}s at the parent ${ledger.parent.slice(0, 12)}; a control that cannot run there is not a red, so the red-green proof is unproven`);
	}
	if (judge(control.expected, ran.rc, `${ran.stdout}\n${ran.stderr}`).pass) {
		return `CONTROL_PASSES_AT_PARENT: control box [${control.label}] \`${control.cmd}\` already meets its stated outcome "${control.expected}" at the parent ${ledger.parent.slice(0, 12)} even with the candidate's ${String(overlay.length)} changed test path(s) (tests and fixtures) overlaid, so the tests do not exercise the change; the control must fail against the old code`;
	}
	event(ledger, `control box [${control.label}] is red at the parent ${ledger.parent.slice(0, 12)} with ${String(overlay.length)} candidate test path(s) overlaid (rc ${String(ran.rc)})`);
	return null;
}

/**
 * The parent checkout for a proof at `ledger.parent`: created once per ledger (role "parent"), fetched when a re-parent moved
 * the tip past it, then hard-reset and cleaned so no earlier round's overlay or build output survives into this run.
 */
async function prepareParentCheckout(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<PipelineLedger["checkouts"][number]> {
	let at = ledger.checkouts.find((entry) => entry.role === "parent");
	if (at === undefined) {
		const name = checkoutName(ledger.bead, "parent", ledger.attempt);
		const created = await sh([bin(env, "PIPELINE_OVNFS", "ovnfs"), "new", "--name", name, "--rev", ledger.parent], { cwd: ledger.repo, env, timeoutS, finishCheckoutCreate: { name, role: "parent", run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, seat: ledger.seat, repo: ledger.repo, base: ledger.parent } });
		const path = created.stdout.trim().split("\n").pop() ?? "";
		if (created.rc !== 0 || path === "" || !path.startsWith("/")) {
			throw new PipelineRefusal("BLOCKED:parent-checkout", `parent checkout at ${ledger.parent} failed (rc ${String(created.rc)}): ${created.stderr.slice(0, 200)}`);
		}
		at = { name, path, role: "parent" };
		ledger.checkouts.push(at);
		await awaitCheckoutVisible(ledger, env, path);
		if (await wireCheckoutHooks(path, ledger.repo, env, timeoutS) === "failed") {
			throw new PipelineRefusal("BLOCKED:parent-checkout", `parent checkout ${path} could not be wired to the source pre-push gate; a push from it would run no gate`);
		}
	}
	// The new tip after a re-parent is not in a checkout that predates it.
	const haveParent = await runGit(env, at.path, ["cat-file", "-e", `${ledger.parent}^{commit}`], timeoutS);
	if (haveParent.rc !== 0) await runGit(env, at.path, ["fetch", "--no-tags", "--quiet", ledger.repo, ledger.parent], timeoutS);
	const reset = await runGit(env, at.path, ["reset", "--hard", "-q", ledger.parent], timeoutS);
	const cleaned = reset.rc === 0 ? await runGit(env, at.path, ["clean", "-fdq"], timeoutS) : reset;
	if (cleaned.rc !== 0) {
		throw new PipelineRefusal("BLOCKED:parent-overlay", `the parent checkout could not be reset (rc ${String(cleaned.rc)}): ${cleaned.stderr.slice(0, 160)}`);
	}
	return at;
}

// TESTIMMUT1: runner selected by a modified pre-existing test file; test-shaped names without a runner are "unknown".
type ImmutabilityRunner = "bun" | "sh" | "python" | "unknown"; const immutabilityTestKind = (path: string): ImmutabilityRunner | null => { const base = path.slice(path.lastIndexOf("/") + 1); if (base.endsWith(".test.ts")) return "bun"; if (base.endsWith(".test.sh") || (path.startsWith("tests/") && !path.startsWith("tests/fixtures/") && base.endsWith(".sh"))) return "sh"; if (base.endsWith("_test.py")) return "python"; return base.includes(".test.") || base.includes("_test.") || base.includes(".spec.") ? "unknown" : null; }; const immutabilityRunnerArgv = (kind: Exclude<ImmutabilityRunner, "unknown">, file: string, env: Env): string[] | null => { const runner = kind === "bun" ? bin(env, "PIPELINE_BUN", "bun") : kind === "python" ? bin(env, "PIPELINE_PYTHON", "python3") : "sh"; if (runner.includes("/") ? !isExecutableFile(runner) : findOnPath(env, runner) === null) return null; return kind === "bun" ? [runner, "test", `./${file}`] : kind === "python" ? [runner, "-B", file] : ["sh", file]; }; const isPathBoundary = (ch: string): boolean => ch === "" || /[\s,;:`'"()[\]{}<>]/.test(ch);
const declaredNamesFile = (declared: readonly string[] | undefined, file: string): boolean => { if (declared === undefined || file === "") return false; return declared.some((line) => { for (let idx = line.indexOf(file); idx >= 0; idx = line.indexOf(file, idx + 1)) { if (isPathBoundary(idx === 0 ? "" : (line[idx - 1] ?? "")) && isPathBoundary(idx + file.length >= line.length ? "" : (line[idx + file.length] ?? ""))) return true; } return false; }); }; const testChangeTrailerNamesFile = (message: string, file: string): boolean => message.split(/\r?\n/).some((line) => { const match = /^\s*Test-Change:\s*(.+?)\s*$/.exec(line), rest = match?.[1] ?? "", split = /\s/.exec(rest); return match !== null && split !== null && rest.slice(0, split.index).trim() === file && rest.slice(split.index + 1).trim() !== ""; }); const clippedImmutabilityPath = (file: string): string => { const clipped = file.slice(0, TEST_IMMUTABILITY_PATH_MAX), lower = clipped.toLowerCase(); for (const needle of FORBIDDEN_READS) if (lower.includes(needle)) return ""; return clipped; };
// TESTIMMUT1 (ompkit-3yr0t): parent-version test proof before review; FAIL reworks unless waived (APPROVAL_REQUIRED).
export async function testImmutabilityProblem(ledger: PipelineLedger, env: Env, _acceptance: BeadAcceptance, timeoutS: number, declared?: readonly string[]): Promise<{ lines: string[]; rework: string | null }> { void _acceptance; const builder = ledger.checkouts.find((entry) => entry.role === "builder"), candidate = ledger.shas.candidate; if (builder === undefined || candidate === null || candidate === "") { const line = "TEST_IMMUTABILITY: NOT_APPLICABLE"; event(ledger, line); return { lines: [line], rework: null }; } const names = await runGit(env, builder.path, ["diff", "--name-only", "--no-renames", "--diff-filter=MD", ledger.parent, candidate, "--"], timeoutS); if (names.rc !== 0) throw new PipelineRefusal("BLOCKED:test-immutability", `the candidate's modified test paths could not be listed (rc ${String(names.rc)}): ${names.stderr.slice(0, 160)}`); const judged = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean).filter((path) => immutabilityTestKind(path) !== null); const tree = await runGit(env, builder.path, ["ls-tree", "-r", "--name-only", ledger.parent], timeoutS); if (tree.rc !== 0) throw new PipelineRefusal("BLOCKED:test-immutability", `the parent tree's test files could not be listed (rc ${String(tree.rc)}): ${tree.stderr.slice(0, 160)}`); if (judged.length === 0) { const line = tree.stdout.split("\n").map((line) => line.trim()).filter(Boolean).filter((path) => immutabilityTestKind(path) !== null).length === 0 ? "TEST_IMMUTABILITY: NOT_APPLICABLE" : "TEST_IMMUTABILITY: PASS"; event(ledger, line); return { lines: [line], rework: null }; }
	const message = await runGit(env, builder.path, ["log", "-1", "--format=%B", candidate], timeoutS), commitMessage = message.rc === 0 ? message.stdout : "", at = await prepareParentCheckout(ledger, env, timeoutS); try { let fetched = await runGit(env, at.path, ["fetch", "--no-tags", "--quiet", builder.path, candidate], timeoutS); if (fetched.rc !== 0) fetched = await runGit(env, at.path, ["fetch", "--no-tags", "--quiet", builder.path, "HEAD"], timeoutS); if (fetched.rc !== 0) throw new PipelineRefusal("BLOCKED:test-immutability", `the candidate ${candidate.slice(0, 12)} could not be fetched into the parent checkout (rc ${String(fetched.rc)}): ${fetched.stderr.slice(0, 160)}`); const reset = await runGit(env, at.path, ["reset", "--hard", "-q", candidate], timeoutS), cleaned = reset.rc === 0 ? await runGit(env, at.path, ["clean", "-fdq"], timeoutS) : reset; if (cleaned.rc !== 0) throw new PipelineRefusal("BLOCKED:test-immutability", `the parent checkout could not take the candidate ${candidate.slice(0, 12)} (rc ${String(cleaned.rc)}): ${cleaned.stderr.slice(0, 160)}`); for (const file of judged) { const restored = await runGit(env, at.path, ["--literal-pathspecs", "checkout", ledger.parent, "--", file], timeoutS); if (restored.rc !== 0) throw new PipelineRefusal("BLOCKED:test-immutability", `the parent version of ${file} could not be restored (rc ${String(restored.rc)}): ${restored.stderr.slice(0, 160)}`); } const outcomes: { file: string; outcome: "PASS" | "FAIL" | "UNKNOWN"; waived: boolean }[] = []; for (const file of judged) { const kind = immutabilityTestKind(file); let outcome: "PASS" | "FAIL" | "UNKNOWN" = "UNKNOWN"; if (kind !== null && kind !== "unknown") { const argv = immutabilityRunnerArgv(kind, file, env); if (argv !== null) { const ran = await shSpawn(argv, { cwd: at.path, env, timeoutS }, `test immutability check of ${file} against candidate ${candidate.slice(0, 12)}`); if (!ran.timedOut) outcome = ran.rc === 0 ? "PASS" : "FAIL"; } } outcomes.push({ file, outcome, waived: outcome === "FAIL" && (declaredNamesFile(declared, file) || testChangeTrailerNamesFile(commitMessage, file)) }); }
	const unwaivedFail = outcomes.find((entry) => entry.outcome === "FAIL" && !entry.waived); if (unwaivedFail !== undefined) { const safe = clippedImmutabilityPath(unwaivedFail.file), line = safe === "" ? "TEST_IMMUTABILITY: FAIL" : `${TEST_IMMUTABILITY_FAIL_PREFIX}${safe}`; event(ledger, line); return { lines: [line], rework: `TEST_IMMUTABILITY: FAIL ${unwaivedFail.file}: the parent version of this test no longer passes against the candidate's source; a changed pre-existing test needs GATEAPPROVE1's separate approval (name it in EXISTING TESTS THAT PIN THIS or add a Test-Change: <file> <original assertion> trailer)`.slice(0, 1200) }; } const waivedFail = outcomes.find((entry) => entry.outcome === "FAIL" && entry.waived); if (waivedFail !== undefined) { const safe = clippedImmutabilityPath(waivedFail.file), approval = safe === "" ? "APPROVAL_REQUIRED: separate non-author approval of a changed test file (AGENTS.md rule 2)" : `APPROVAL_REQUIRED: separate non-author approval of ${safe} (AGENTS.md rule 2)`, lines = ["TEST_IMMUTABILITY: PASS", approval]; for (const line of lines) event(ledger, line); return { lines, rework: null }; } const unknown = outcomes.find((entry) => entry.outcome === "UNKNOWN"); if (unknown !== undefined) { const safe = clippedImmutabilityPath(unknown.file), line = safe === "" ? "TEST_IMMUTABILITY: UNKNOWN" : `TEST_IMMUTABILITY: UNKNOWN ${safe}`; event(ledger, line); return { lines: [line], rework: null }; } const line = "TEST_IMMUTABILITY: PASS"; event(ledger, line); return { lines: [line], rework: null }; } finally { await runGit(env, at.path, ["reset", "--hard", "-q", ledger.parent], timeoutS); await runGit(env, at.path, ["clean", "-fdq"], timeoutS); } }

/**
 * Judge the builder's candidate against the notes gate before any reviewer is
 * spawned: one commit on the parent, exactly one `Bead:` line and it is the
 * `Bead: <id>` trailer as the final message line, and the fragment added
 * or modified by the candidate when shipped paths changed. Returns the exact reasons, or null when the commit is well formed.
 */
export async function commitFormatProblem(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<string | null> {
	const checkout = ledger.checkouts.find((entry) => entry.role === "builder");
	const candidate = ledger.shas.candidate;
	if (checkout === undefined || candidate === null) return null;
	const problems: string[] = [];
	const count = await runGit(env, checkout.path, ["rev-list", "--count", `${ledger.parent}..${candidate}`], timeoutS);
	const commits = Number(count.stdout.trim());
	if (count.rc !== 0 || !Number.isInteger(commits)) {
		problems.push(`the candidate's commits on ${ledger.parent.slice(0, 12)} could not be counted`);
	} else if (commits !== 1) {
		problems.push(`the candidate is ${String(commits)} commits on the parent, not exactly one (squash: git reset --soft ${ledger.parent} && git commit)`);
	}
	const message = await runGit(env, checkout.path, ["log", "-1", "--format=%B", candidate], timeoutS);
	const lines = message.stdout.trimEnd().split("\n");
	const lastLine = (lines[lines.length - 1] ?? "").trim();
	const beadLines = lines.filter((line) => line.trim().startsWith("Bead:"));
	const trailer = `Bead: ${ledger.bead}`;
	if (message.rc !== 0 || beadLines.length !== 1 || beadLines[0]!.trim() !== trailer || lastLine !== trailer) {
		problems.push(`the commit message must end with exactly one "Bead:" line, the trailer line "${trailer}"`);
	}
	const names = await runGit(env, checkout.path, ["diff", "--name-only", "--no-renames", ledger.parent, candidate, "--"], timeoutS);
	if (names.rc === 0 && names.stdout.split("\n").some((line) => SHIPPED_PATH.test(line.trim())) && await fragmentRequired(ledger, env, timeoutS)) {
		const fragment = fragmentPathFor(ledger.bead);
		const added = await runGit(env, checkout.path, ["diff", "--name-only", "--no-renames", "--diff-filter=AM", ledger.parent, candidate, "--", fragment], timeoutS);
		if (added.rc !== 0 || !added.stdout.split("\n").some((line) => line.trim() === fragment)) {
			problems.push(`the change touches shipped paths but ${fragment} is not added or changed by the commit`);
		}
	}
	return problems.length === 0 ? null : problems.join("; ");
}
/** Longest checkout path the reviewer packet is sized for before its checkout exists. */
const CHECKOUT_PATH_ALLOWANCE = 160;
/** What a role is told about the planted box when its stated rc is 0 (a mutation test that passes); empty for the usual failing planted command. */
function plantedNote(acceptance: BeadAcceptance): string {
	return acceptance.boxes.some((box) => box.role === "planted" && statedRc(box.expected) === 0) ? "; the planted command is a mutation test whose stated rc is 0: its planted.rc must be 0" : "";
}
const HEX64_WORST_CASE = "0".repeat(64);
/** Byte bound on the owned-path list the reviewer and verifier packets carry. */
const OWNED_PATHS_READONLY_MAX_BYTES = 600;
type RolePacketInput = Omit<BeadPacketInput, "role" | "output"> & { output: { resultFile: string; candidateSha: string } };
export function builderPacketInput(ledger: PacketLedger, acceptance: BeadAcceptance, resultDir: string, reworkReason?: string, moduleCeilings: readonly string[] = [], skillInstalled?: boolean, workspace?: string, ledgerPitfall: string | null = ledgerFeederPitfall(ledger, resultDir)): RolePacketInput {
	const rework = reworkReason === undefined ? "" : `; REWORK REQUIRED, fix exactly this by amending your one commit: ${reworkReason.slice(0, REWORK_REASON_MAX)}`;
	return {
		bead: ledger.bead,
		repo: ledger.repo,
		parentSha: ledger.parent,
		...(workspace === undefined ? {} : { workspace }),
		ownedPaths: packetPaths(ledger),
		excluded: [],
		acceptance: acceptance.commands,
		passingControl: acceptance.passingControl, plantedFailure: acceptance.plantedFailure,
		gateContract: `AGENTS.md rule 2; non-author APPROVE of the exact diff; the seat lands; the verifier closes; ${commitRules(ledger.bead, ledger.fragmentKept !== false)}${plantedNote(acceptance)}; red-green: the control command must not meet its stated outcome at the parent commit, only with your change; stale tests pinned to the old behaviour are updated in the same commit, keeping their purpose; `
			+ `commit preflight is staged-checks only (--tests is voluntary and remote-only via Contabo/rch, never the Studio); tests come from GitHub CI or an on-purpose remote run; evidence: every acceptance box you finish must be RUN and its command with its rc recorded in commands[] before you submit DONE - a submit whose commands[] carries no executed command is what rework is made of${rework}`,
		pitfalls: builderPitfalls(ledgerPitfalls(acceptance.pitfalls, ledgerPitfall), [acceptance.what, acceptance.why, acceptance.fix, acceptance.scope, ...acceptance.commands, ...packetPaths(ledger)], skillInstalled),
		...(moduleCeilings.length === 0 ? {} : { moduleCeilings: [...moduleCeilings] }),
		what: acceptance.what, why: acceptance.why, fix: acceptance.fix, scope: acceptance.scope,
		output: { resultFile: roleResultFile(resultDir, ledger.bead, "builder"), candidateSha: "" },
	};
}
/** Reviewers and verifiers get a counted prefix; only builders need the full owned-path list. */
function summarizedPaths(ledger: PacketLedger): string[] {
	const all = packetPaths(ledger);
	const shown: string[] = [];
	let bytes = 0;
	for (const path of all) {
		if (shown.length > 0 && bytes + path.length + 1 > OWNED_PATHS_READONLY_MAX_BYTES) break;
		shown.push(path);
		bytes += path.length + 1;
	}
	return shown.length === all.length ? shown : [...shown, `+${String(all.length - shown.length)} more`];
}
function verifierPacketInput(ledger: PacketLedger, acceptance: BeadAcceptance, resultDir: string, landed: string): RolePacketInput {
	return {
		bead: ledger.bead,
		repo: ledger.repo,
		parentSha: ledger.parent,
		targetSha: landed,
		ownedPaths: summarizedPaths(ledger),
		excluded: [],
		acceptance: acceptance.commands,
		passingControl: acceptance.passingControl,
		plantedFailure: acceptance.plantedFailure,
		gateContract: `replay the ORIGINAL acceptance at the landed SHA; you never saw the change, the fixture, or any prior verdict${plantedNote(acceptance)}`,
		pitfalls: [],
		output: { resultFile: roleResultFile(resultDir, ledger.bead, "verifier"), candidateSha: "" },
	};
}
/** A reviewer reads the digest-bound diff in the checkout, not from the packet. */
function reviewerPacketInput(ledger: PacketLedger, acceptance: BeadAcceptance, resultDir: string, resultFile: string, view: { candidate: string; diffHash: string; checkoutPath: string }, ledgerPitfall: string | null = ledgerFeederPitfall(ledger, resultDir)): RolePacketInput {
	return {
		bead: ledger.bead,
		repo: ledger.repo,
		parentSha: ledger.parent,
		targetSha: view.candidate,
		ownedPaths: summarizedPaths(ledger),
		excluded: [],
		acceptance: [...acceptance.commands, `DIFF_SHA256:${view.diffHash}`],
		passingControl: acceptance.passingControl,
		plantedFailure: acceptance.plantedFailure,
		gateContract: `non-author APPROVE of the exact candidate diff; read it yourself: git -C ${view.checkoutPath} diff --full-index --binary parentSha targetSha (its sha256 is DIFF_SHA256); gate the exact bytes, never a summary${plantedNote(acceptance)}`,
		pitfalls: ledgerPitfalls(acceptance.pitfalls, ledgerPitfall),
		output: { resultFile, candidateSha: view.candidate },
	};
}
function changedPathsEntry(paths: readonly string[], shown: number): string {
	const rest = paths.length - shown;
	const more = rest > 0 ? `${shown > 0 ? "," : ""}+${String(rest)} more (git diff --name-only)` : "";
	return `CHANGED_PATHS:${paths.slice(0, shown).join(",")}${more}`;
}
// TESTIMMUT1 sizing: FAIL/UNKNOWN path is clipped at 160 chars, plus the waiver line.
const TEST_IMMUTABILITY_PATH_MAX = 160, TEST_IMMUTABILITY_FAIL_PREFIX = "TEST_IMMUTABILITY: FAIL ", TEST_IMMUTABILITY_WORST_TAIL: readonly string[] = [`${TEST_IMMUTABILITY_FAIL_PREFIX}${"x".repeat(TEST_IMMUTABILITY_PATH_MAX)}`, `APPROVAL_REQUIRED: separate non-author approval of ${"x".repeat(TEST_IMMUTABILITY_PATH_MAX)} (AGENTS.md rule 2)`];
/** Fit against the wire destination, retaining the largest packet already built. */
function fitReviewerPacket(wire: BeadPacketInput, paths: readonly string[], tail: readonly string[] = []) {
	const make = (shown: number) => buildBeadPacket({ ...wire, acceptance: [...wire.acceptance, changedPathsEntry(paths, shown), ...tail] });
	const fit = (shown: number) => {
		try { return make(shown); }
		catch (error) {
			if (error instanceof PacketError && error.code === "PACKET_OVER_BUDGET") return null;
			throw error;
		}
	};
	let lo = 0, hi = paths.length;
	const full = fit(hi);
	if (full !== null) return full;
	let best = make(lo);
	while (hi - lo > 1) {
		const mid = Math.floor((lo + hi) / 2), packet = fit(mid);
		if (packet === null) hi = mid;
		else { lo = mid; best = packet; }
	}
	return best;
}
function reviewerPacketProbe(ledger: PacketLedger, acceptance: BeadAcceptance, resultDir: string, checkoutPath = `/${"x".repeat(CHECKOUT_PATH_ALLOWANCE - 1)}`): BeadPacketInput {
	// Same root and widths as ownedTmp's reviewer directory and the UUID result file, without allocating either.
	const resultFile = join(localScratchRoot(ownedTmpRoot()).root, `pipeline-reviewer.${process.pid}.xxxxxx`, `${"0".repeat(36)}.result.json`);
	const input = reviewerPacketInput(ledger, acceptance, resultDir, resultFile, { candidate: HEX64_WORST_CASE, diffHash: HEX64_WORST_CASE, checkoutPath }, PITFALL_FEEDER_WORST_CASE);
	return { ...input, role: "reviewer", acceptance: [...input.acceptance, "CHANGED_PATHS:+99999 more (git diff --name-only)", ...TEST_IMMUTABILITY_WORST_TAIL] };
}
function packetProbes(ledger: PacketLedger, acceptance: BeadAcceptance, resultDir: string): BeadPacketInput[] {
	return [
		{ ...builderPacketInput(ledger, acceptance, resultDir, "x".repeat(REWORK_REASON_MAX), worstCaseCeilingSentences(packetPaths(ledger)), undefined, `/${"x".repeat(CHECKOUT_PATH_ALLOWANCE - 1)}`, PITFALL_FEEDER_WORST_CASE), role: "builder" },
		reviewerPacketProbe(ledger, acceptance, resultDir),
		{ ...verifierPacketInput(ledger, acceptance, resultDir, HEX64_WORST_CASE), role: "verifier" },
	];
}
export function packetBudgetProblem(ledger: PipelineLedger, acceptance: BeadAcceptance, resultDir: string): { state: PipelineState; detail: string } | null {
	for (const packet of packetProbes(ledger, acceptance, resultDir)) {
		const checked = packetPreview(packet);
		if ("code" in checked) return { state: packetBlock(checked.code), detail: `the ${packet.role} packet cannot be built before any spend: ${checked.detail}` };
	}
	return null;
}
/** BEVIDENCE1 (ompkit-acceptance-oracle-eb263): a DONE submit must carry at least one executed command.
 * Measured on the 83 beads that have both a builder and a verifier record: 11 builders (0.13) recorded any
 * command at all, and zero of those 11 were contradicted by the verifier - so the defect is absent
 * evidence, not false evidence. A command naming neither a changed path nor the test runner is ceremony
 * and is refused too, which is the planted negative this exists to catch. */
export function builderEvidenceProblem(commands: readonly { cmd?: unknown; rc?: unknown }[], touched: readonly string[]): string | null {
	if (commands.length === 0) return "the result carries no commands[] at all";
	const green = commands.filter((entry) => typeof entry === "object" && entry !== null && entry.rc === 0 && typeof entry.cmd === "string" && entry.cmd.trim().length > 0);
	if (green.length === 0) return "no recorded command exited 0";
	const mentionsTouchedOrRunner = (entry: { cmd?: unknown }): boolean => {
		const cmd = String(entry.cmd);
		return /\btest\b/i.test(cmd) || touched.some((path) => path.length > 0 && cmd.includes(path));
	};
	if (!green.some(mentionsTouchedOrRunner)) return `no recorded command names a changed path (${touched.slice(0, 3).join(", ")}) or the test runner`;
	return null;
}
async function builderStation(ledger: PipelineLedger, env: Env, opts: { timeoutS: number; resultDir: string; acceptance: BeadAcceptance; reworkReason?: string }): Promise<void> {
	ledger.state = "BUILDING";
	const checkout = ledger.checkouts.find((entry) => entry.role === "builder");
	if (checkout === undefined) {
		throw new PipelineRefusal("NO_BUILDER_CHECKOUT", "admission left no builder checkout; cannot build");
	}
	const proofDigest = sha256Hex(JSON.stringify(opts.acceptance));
	const location = ledgerPathFor(opts.resultDir, ledger.bead, {
		run: { repo: ledger.repo, tracker: env["BEADS_DB"] ?? env["BEADS_DIR"] ?? ledger.repo, admission: ledger.labels.builder, attempt: ledger.attempt },
		operation: { station: "builder-checkpoint", resource: checkout.name, subject: ledger.parent }, proofDigest,
	});
	const path = `${location.path}.intents.jsonl`;
	const binding = { operationKey: location.operationKey, proofDigest };
	const prior = reconcileIntent(readIntentJournal(path), binding);
	if (prior.kind === "hold") throw new PipelineRefusal("INTENT_JOURNAL_HELD", `cannot start builder from ${path}: ${prior.reason}`);
	const resultPath = roleResultFile(opts.resultDir, ledger.bead, "builder");
	let spawn: RoleSpawn, repoBefore: RepoOwnedSnapshot | null = null;
	if (prior.kind === "recover") {
		const found = readCheckpointArtifact(resultPath, 4 << 20), expected = prior.receipt.resultDigest;
		if (found.kind !== "ready" || (expected !== undefined && found.artifact.sha256 !== expected)) {
			throw new PipelineRefusal("INTENT_RESULT_UNPROVEN", `cannot recover exact builder result at ${resultPath}: ${found.kind}`);
		}
		const file = strictJson(found.artifact.bytes, { path: resultPath }) as RoleFile;
		fillRoleIdentity(ledger, "builder", file);
		if ("revision" in prior) { recordUsage(ledger.roles.builder, file, { calls: null, tokens: null, uncachedTokens: null }); ledger.roles.builder.workspace = checkout.path; builderIntent.set(ledger, { path, binding, revision: prior.revision, resultDigest: found.artifact.sha256 }); }
		else Object.assign(ledger.roles.builder, { calls: prior.receipt.calls, tokens: prior.receipt.tokens, uncachedTokens: prior.receipt.uncachedTokens, workspace: checkout.path });
		spawn = { file, promptBytes: 0, resultDigest: found.artifact.sha256 };
	} else {
		buildBeadPacket(reviewerPacketProbe(ledger, opts.acceptance, opts.resultDir, checkout.path));
		await fragmentRequired(ledger, env, opts.timeoutS);
		const readParent = (file: string): Promise<string | null> => runGit(env, checkout.path, ["cat-file", "-p", `${ledger.parent}:${file}`], opts.timeoutS).then((got) => (got.rc === 0 ? got.stdout : null));
		const moduleCeilings = await loadCeilingSentences(ledger.paths, readParent);
		const intent = appendIntent(path, prior.revision, { ...binding, state: "pending" });
		if (intent.kind !== "written") throw new PipelineRefusal("INTENT_JOURNAL_HELD", `cannot record builder intent at ${path}: ${intent.reason}`);
		repoBefore = await repoOwnedSnapshot(ledger, env, opts.timeoutS);
		spawn = await spawnRole(ledger, "builder", builderPacketInput(ledger, opts.acceptance, opts.resultDir, opts.reworkReason, moduleCeilings, undefined, checkout.path), env, opts.timeoutS, checkout.path);
		if (spawn.budgetError === undefined) { const checkpoint = appendIntent(path, intent.revision, { ...binding, state: "pending", resultDigest: spawn.resultDigest, next_safe_action: "verify-checkpoint-then-recover" }); if (checkpoint.kind !== "written") throw new PipelineRefusal("INTENT_JOURNAL_HELD", `cannot record builder checkpoint at ${path}: ${checkpoint.reason}`); builderIntent.set(ledger, { path, binding, revision: checkpoint.revision, resultDigest: spawn.resultDigest }); }
	}
	if (spawn.budgetError !== undefined) {
		try {
			const candidate = await checkBuilderOutput(ledger, env, opts, checkout.path, spawn.file, true, repoBefore);
			const head = await runGit(env, checkout.path, ["rev-parse", "--verify", "HEAD"], opts.timeoutS);
			const { role, bead, parentSha, model, attempt } = spawn.file;
			const sha = head.stdout.trim();
			if (head.rc === 0 && sha === candidate.sha && sha !== ledger.parent
				&& ledger.extensionRequested?.length === 0 && role === "builder" && bead === ledger.bead
				&& parentSha === ledger.parent && model === ledger.models.builder && attempt === ledger.attempt) {
				ledger.parkedBuilder = { checkout: checkout.name, sha, diff: candidate.diff };
			}
		} catch (error) {
			if (!(error instanceof PipelineRefusal)) throw error;
			event(ledger, `over-budget builder result not retained as a candidate: ${error.code}`);
		}
		throw spawn.budgetError;
	}
	const { sha: candidate, diff: diffHash } = await checkBuilderOutput(ledger, env, opts, checkout.path, spawn.file, false, repoBefore);
	if (prior.kind === "recover" && prior.receipt.state === "applied" && (prior.receipt.candidate !== candidate || prior.receipt.diff !== diffHash)) {
		throw new PipelineRefusal("INTENT_RESULT_UNPROVEN", "recovered builder result differs from its settled commit or diff");
	}
	ledger.shas.candidate = candidate;
	ledger.shas.diff = diffHash;
	ledger.roles.builder.candidateSha = candidate;
	ledger.roles.builder.outcome = "DONE";
	ledger.roles.builder.attempt = ledger.attempt;
	event(ledger, `builder DONE ${candidate} diff ${diffHash.slice(0, 12)} control PASS planted FAIL`);
}
interface RepoOwnedSnapshot { commits: Set<string>; status: Set<string>; }
async function repoOwnedSnapshot(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<RepoOwnedSnapshot | null> {
	if (ledger.paths.length === 0) return null;
	const commits = await runGit(env, ledger.repo, ["rev-list", "--branches", "--not", "--remotes", "--", ...ledger.paths], timeoutS);
	const status = await runGit(env, ledger.repo, ["status", "--porcelain", "--untracked-files=all", "--", ...ledger.paths], timeoutS);
	if (commits.rc !== 0 || status.rc !== 0) throw new PipelineRefusal("BUILDER_TOUCHED_REPO", `could not read the canonical repository at owned paths in ${ledger.repo}: ${(commits.stderr + status.stderr).slice(0, 200)}`);
	return { commits: new Set(commits.stdout.split("\n").map((line) => line.trim()).filter(Boolean)), status: new Set(status.stdout.split("\n").map((line) => line.trim()).filter(Boolean)) };
}
async function assertRepoUntouched(ledger: PipelineLedger, env: Env, before: RepoOwnedSnapshot | null, timeoutS: number): Promise<void> {
	if (before === null) return;
	const after = await repoOwnedSnapshot(ledger, env, timeoutS);
	if (after === null) return;
	const newCommits = [...after.commits].filter((sha) => !before.commits.has(sha)), newStatus = [...after.status].filter((line) => !before.status.has(line));
	if (newCommits.length === 0 && newStatus.length === 0) return;
	const parts = [newCommits.length > 0 ? `new unpublished commit(s) at owned paths: ${newCommits.join(", ")}` : "", newStatus.length > 0 ? `changed owned path(s) in the canonical tree: ${newStatus.join("; ")}` : ""].filter(Boolean);
	throw new PipelineRefusal("BUILDER_TOUCHED_REPO", `the builder changed ${ledger.repo} at the bead's owned paths: ${parts.join("; ")}`);
}
async function checkBuilderOutput(
	ledger: PipelineLedger, env: Env, opts: { timeoutS: number; acceptance: BeadAcceptance }, cwd: string, file: RoleFile, canonicalize = false, repoBefore: RepoOwnedSnapshot | null = null,
): Promise<{ sha: string; diff: string }> {
	if (file.verdict !== "DONE") throw new PipelineRefusal("BUILDER_NOT_DONE", `builder verdict is ${JSON.stringify(file.verdict)}, not DONE`);
	if (file.agent !== ledger.labels.builder) throw new PipelineRefusal("BUILDER_LABEL_MISMATCH", `builder result names agent ${JSON.stringify(file.agent)}, not ${JSON.stringify(ledger.labels.builder)}`);
	if ((file.findings != null && !Array.isArray(file.findings)) || (file.commands != null && !Array.isArray(file.commands))) {
		throw new PipelineRefusal("BUILDER_BAD_RESULT", "builder findings and commands must be arrays when present");
	}
	let candidate = typeof file.candidateSha === "string" ? file.candidateSha.trim() : "";
	if (!/^[0-9a-f]{7,64}$/i.test(candidate)) throw new PipelineRefusal("BUILDER_BAD_SHA", "builder result carries no hex candidate SHA");
	const head = await runGit(env, cwd, ["rev-parse", "--verify", "HEAD"], opts.timeoutS);
	const resolved = await runGit(env, cwd, ["rev-parse", "--verify", `${candidate}^{commit}`], opts.timeoutS);
	const headSha = head.rc === 0 ? head.stdout.trim() : "", resolvedSha = resolved.rc === 0 ? resolved.stdout.trim() : "";
	if (headSha === "" || resolvedSha === "" || resolvedSha !== headSha) throw new PipelineRefusal("BUILDER_CANDIDATE_NOT_HEAD", `builder candidate ${candidate} does not resolve to the checkout HEAD ${headSha || "(unresolvable)"} in ${cwd}`);
	if (canonicalize) candidate = resolvedSha;
	await assertRepoUntouched(ledger, env, repoBefore, opts.timeoutS);
	const ancestor = await runGit(env, cwd, ["merge-base", "--is-ancestor", ledger.parent, candidate], opts.timeoutS);
	if (ancestor.rc !== 0) throw new PipelineRefusal("CANDIDATE_NOT_DESCENDANT", `candidate ${candidate} is not a descendant of parent ${ledger.parent}`);
	// --no-renames: a rename is a deletion of the old path plus an addition, so moving an unowned file never hides behind an allowed new path.
	const names = await runGit(env, cwd, ["diff", "--name-only", "--no-renames", ledger.parent, candidate, "--"], opts.timeoutS);
	if (names.rc !== 0) throw new PipelineRefusal("CANDIDATE_DIFF_UNREADABLE", `candidate diff for ${candidate} could not be read`);
	const added = await runGit(env, cwd, ["diff", "--name-only", "--no-renames", "--diff-filter=A", ledger.parent, candidate, "--"], opts.timeoutS);
	if (added.rc !== 0) throw new PipelineRefusal("CANDIDATE_DIFF_UNREADABLE", `candidate added paths for ${candidate} could not be read`);
	const touched = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
	const addedPaths = new Set(added.stdout.split("\n").map((line) => line.trim()).filter(Boolean));
	// Post-review reserve covers the exact diff, including the bead's fragment and newly added tests, never edited or removed unowned tests.
	const fragment = await fragmentRequired(ledger, env, opts.timeoutS) ? fragmentPathFor(ledger.bead) : null;
	const outside: string[] = [];
	if (ledger.paths.length > 0) {
		for (const path of touched) {
			if (path === fragment) continue;
			if (ledger.paths.some((owned) => declaredCovers(owned, path))) continue;
			if (addedPaths.has(path) && isTestPath(path)) {
				ledger.paths.push(path);
				event(ledger, `added test outside paths: ${path}`);
				continue;
			}
			outside.push(path);
		}
	}
	if (outside.length > 0) {
		// PATHSEXT1: only reviewer approval can extend declared paths; without a request name every outside path.
		const { extra } = resolveExtensionRequest(outside, parseExtensionPaths(file.findings ?? []));
		ledger.extensionRequested = extra;
		event(ledger, `extension requested: ${extra.join(", ")}`);
	} else {
		ledger.extensionRequested = [];
	}
	// BEVIDENCE1 remains advisory until builders and fixtures report commands (ompkit-acceptance-oracle-eb263).
	const evidenceProblem = builderEvidenceProblem((file.commands ?? []) as { cmd?: unknown; rc?: unknown }[], touched);
	if (evidenceProblem !== null) event(ledger, `builder evidence missing: ${evidenceProblem}`);
	const controlBox = opts.acceptance.boxes.find((box) => box.role === "control");
	const plantedBox = opts.acceptance.boxes.find((box) => box.role === "planted");
	const controlRc = controlBox === undefined ? 0 : (statedRc(controlBox.expected) ?? 0);
	const control = file.control?.rc;
	if (typeof control !== "number" || control !== controlRc) {
		const status = typeof control === "number" ? String(control) : "invalid";
		throw new PipelineRefusal("CONTROL_FAILED", `builder's control exited ${status}, not the rc ${String(controlRc)} its box states; the harness is not trusted`);
	}
	const planted = file.planted?.rc;
	if (typeof planted !== "number" || !Number.isInteger(planted) || planted < 0 || planted > 255) {
		throw new PipelineRefusal("PLANTED_NOT_CAUGHT", "builder reported no valid planted exit status");
	}
	const plantedRc = plantedBox === undefined ? null : statedRc(plantedBox.expected);
	if (plantedBox === undefined ? planted === 0 : plantedRc !== null && planted !== plantedRc) {
		throw planted === 0
			? new PipelineRefusal("PLANTED_NOT_CAUGHT", "builder's planted failure passed; the acceptance cannot catch regressions and is not trusted")
			: new PipelineRefusal("PLANTED_MISMATCH", `builder's planted command exited ${String(planted)}, not the rc ${String(plantedRc)} its box states; the acceptance is not trusted`);
	}
	const fullDiff = await runGit(env, cwd, ["diff", "--full-index", "--binary", ledger.parent, candidate, "--"], opts.timeoutS);
	if (fullDiff.rc !== 0) throw new PipelineRefusal("CANDIDATE_DIFF_UNREADABLE", "full-index candidate diff could not be read for review binding");
	return { sha: candidate, diff: sha256Hex(fullDiff.stdout) };
}
export type { AcceptanceBox, LiveBox } from "./pipeline-spec.ts";
export interface PlantParentDecl { path: string; symbol: string }
const PLANT_PARENT_LINE = /^\s*plant-parent\s*:\s*(\S+)\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(?:\s+\[[^\]]*\])?\s*$/im;
export function parsePlantParent(description: string): PlantParentDecl | null { const match = PLANT_PARENT_LINE.exec(description); return match === null ? null : { path: match[1]!, symbol: match[2]! }; }
export interface BeadAcceptance extends PacketContext {
	commands: string[];
	passingControl: string;
	plantedFailure: string;
	pitfalls: string[];
	boxes: AcceptanceBox[];
}
export interface BeadFields {
	acceptance: BeadAcceptance;
	paths: string[];
	live: boolean;
	/** Boxes verify cannot replay, each as `[letter] reason`; a bead with any is not admissible. */
	unreplayable: string[];
	/** Tracker's current holder, or null when unassigned. Admit claims as the
	 * builder label, so a seat-held bead must be reassigned first. */
	assignee: string | null;
	/** Tracker's current status (`open`, `in_progress`, `in_review`, ...), or null when the row carries none. */
	status: string | null;
	/** The bead's tracker `external_ref` (`<mission>:<slug>` written by planning convert), or null when absent. */
	externalRef?: string | null;
	/** The tracker row's `updated_at` stamp, the compare-and-swap proof `br update --if-unchanged` needs; absent when the row carries none. */
	updatedAt?: string;
	/**
	 * The bead's `[live]` boxes that carry a runnable command, in acceptance order. A bead with these is admitted: its
	 * `[build]` boxes run the pipeline as usual, and the live boxes are replayed on the installed CLI by `pipeline resume`
	 * once an installed release contains the landed sha. Absent when the fields were built without live parsing.
	 */
	liveBoxes?: LiveBox[];
	/** `[live]` boxes without a runnable command, each as `[letter] reason`; a bead with any is not admissible. */
	liveUnrunnable?: string[];
	/**
	 * Files an acceptance box names that the declared paths miss and the bead must create (absent at the parent); the
	 * driver records them when it reads the bead with `resolveParent`, and `admissibility` refuses naming them.
	 * ADMITDEFECT1. ADMITPLANT1 adds plantParentDecl (null = none declared, undefined = not judged) and plantParentProblem.
	 */
	newPaths?: string[]; plantParentDecl?: PlantParentDecl | null; plantParentProblem?: string | null;
	/** DERIVEPATHS1: acceptance-derived owned paths when the bead declares no `paths:` line; `admissibility` refuses a missing token or no named file. */
	derivation?: PathDerivation;
	declaredTestChanges?: string[]; // TESTIMMUT1: description's EXISTING TESTS THAT PIN THIS paragraph lines; a named changed test file waives a FAIL.
}
function asText(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join("\n");
	return "";
}
/** Build-box projection for callers reading acceptance text without bead WHAT context. */
export function parseAcceptanceBoxes(text: string): { boxes: AcceptanceBox[]; live: boolean; unreplayable: string[] } {
	return parseAcceptanceSpec(text, undefined, "build").build;
}
/** Live-box projection for callers reading acceptance text without bead WHAT context. */
export function parseLiveBoxes(text: string): { boxes: LiveBox[]; unrunnable: string[] } {
	return parseAcceptanceSpec(text, undefined, "live").installed;
}
/** The exit status a box's stated outcome names (`rc N` or `exit N`), or null when it states its outcome by output instead. */
export function statedRc(expected: string): number | null {
	const m = /^(?:rc|exit)\s+(\d+)/i.exec(expected.trim());
	return m === null ? null : Number(m[1]);
}

function beadRow(doc: unknown): Record<string, unknown> {
	if (Array.isArray(doc)) {
		const first: unknown = doc[0];
		if (first !== null && typeof first === "object") return first as Record<string, unknown>;
		return {};
	}
	if (doc !== null && typeof doc === "object") return doc as Record<string, unknown>;
	return {};
}

function declaredTestChangesFromDescription(description: string): string[] { const lines = description.split(/\r?\n/), start = lines.findIndex((line) => /^\s*EXISTING TESTS THAT PIN THIS\b/.test(line)); if (start < 0) return []; const out: string[] = []; for (let i = start; i < lines.length; i += 1) { const line = lines[i] ?? ""; if (line.trim() === "") break; out.push(line); } return out; }

/** Read the bead's own fields (acceptance + description + labels) from the tracker. BEADREADNOLOCK1: the lock wait is bounded, the data source is unchanged, and the flag trails the subcommand because a fixture tracker dispatches on `$1`/`$2` (a leading flag broke the FRONTENDGATE1 control). */
export async function readBeadFields(env: Env, bead: string, timeoutS: number, repo?: string, readonly = false): Promise<BeadFields & { sizing: SizingBead }> {
	const readonlyFlags = readonly ? ["--no-auto-import", "--no-auto-flush"] : [];
	const where = repo ?? process.cwd();
	const show = await brRun(env, repo, ["show", bead, "--format", "json", "--lock-timeout", "5000", ...readonlyFlags], timeoutS);
	if (show.rc !== 0) {
		throw new PipelineRefusal("BEAD_UNREADABLE", `br show ${bead} failed in ${where} (rc ${String(show.rc)}): ${show.stderr.slice(0, 200)}`);
	}
	let doc: unknown;
	try {
		doc = JSON.parse(show.stdout);
	} catch {
		throw new PipelineRefusal("BEAD_UNREADABLE", `br show ${bead} in ${where} returned invalid JSON`);
	}
	const row = beadRow(doc);
	const acceptanceText = asText(row["acceptance_criteria"]);
	const description = asText(row["description"]);
	const context = packetContextFromDescription(description);
	const { build, installed } = parseAcceptanceSpec(acceptanceText, context.what);
	const { boxes, live, unreplayable } = build;
	const paths = parseDeclaredPaths(description, row["labels"]);
	const rawAssignee = row["assignee"];
	const assignee = typeof rawAssignee === "string" && rawAssignee.trim() !== "" ? rawAssignee.trim() : null;
	const rawStatus = row["status"];
	const status = typeof rawStatus === "string" && rawStatus.trim() !== "" ? rawStatus.trim() : null;
	const rawExternalRef = row["external_ref"];
	const externalRef = typeof rawExternalRef === "string" && rawExternalRef.trim() !== "" ? rawExternalRef.trim() : null;
	const rawUpdated = row["updated_at"];
	const updatedAt = typeof rawUpdated === "string" && rawUpdated.trim() !== "" ? rawUpdated.trim() : undefined;
	const control = boxes.find((box) => box.role === "control");
	const planted = boxes.find((box) => box.role === "planted");
	const passingControl = env["PIPELINE_PASSING_CONTROL"] ?? control?.cmd ?? boxes[0]?.cmd ?? "";
	const plantedFailure = env["PIPELINE_PLANTED_FAILURE"] ?? planted?.cmd ?? "";
	return {
		acceptance: { commands: boxes.map((box) => box.cmd), passingControl, plantedFailure, ...context, boxes },
		paths,
		live,
		unreplayable,
		assignee,
		status,
		externalRef, plantParentDecl: parsePlantParent(description), sizing: { id: row["id"], description, acceptanceText, dependents: row["dependents"] },
		declaredTestChanges: declaredTestChangesFromDescription(description),
		...(updatedAt === undefined ? {} : { updatedAt }),
		liveBoxes: installed.boxes,
		liveUnrunnable: installed.unrunnable,
	};
}

type LegacyAdmission = { ok: true } | { ok: false; reason: string };
/** Task capture keeps its existing verdict shape; a hands-off check receives the complete contract or all issues. */
export function admissibility(fields: BeadFields): LegacyAdmission;
export function admissibility(fields: BeadFields, preview: PreviewContext): PreviewDecision;
export function admissibility(fields: BeadFields, preview?: PreviewContext): LegacyAdmission | PreviewDecision {
	let control: SpecIssue | null = null;
	const roleWord = (box: { role?: string; body?: string }, role: "control" | "planted"): boolean => box.role === role || (typeof box.body === "string" && HOUSE_ROLE_WORD.exec(box.body)?.[1]?.toLowerCase() === role);
	if (!fields.acceptance.boxes.some((box) => roleWord(box, "control"))) {
		const corrected = admissionCorrection(fields.acceptance.boxes, "no control box");
		control = { code: "CONTROL_MISSING", field: "control", detail: "no control box: write `control:` as the leading word of one acceptance box (it is judged by its stated rc)"
			+ (corrected === null ? "" : `; corrected shape: ${corrected}`) };
	}
	if (preview !== undefined) return checkPipelineSpec(fields, preview, control);
	const [first] = specIssues(fields, control);
	if (first !== undefined) return { ok: false, reason: first.detail };
	const derivedProblem = derivationRefusal(fields.paths, fields.derivation);
	return derivedProblem === null ? { ok: true } : { ok: false, reason: derivedProblem };
}

export async function plantedParentProblemAtParent(env: Env, repo: string, declaration: PlantParentDecl | null | undefined, boxes: readonly AcceptanceBox[], parent: string | null, timeoutS: number): Promise<string | null> {
	if (declaration === null || declaration === undefined || parent === null || !boxes.some(isBuildAcceptance)) return null;
	const path0 = declaration.path.replace(/^\.\//, "");
	const short = parent.slice(0, 12);
	if (path0 === "" || path0.startsWith("/") || path0.split("/").includes("..")) return `plant-parent line names ${JSON.stringify(declaration.path)}, which is not a repo-relative path; name the parent module as a repository path (for example src/bead-pipeline.ts)`;
	const atParent = await runGit(env, repo, ["cat-file", "-t", `${parent}:${path0}`], timeoutS); const atKind = atParent.stdout.trim(); if (atParent.rc !== 0 || atKind !== "blob") return `plant-parent line names ${path0}, which the parent ${short} does not hold as a file (${atKind === "" ? "absent" : atKind}); name a module the parent tree already has and the symbol inside it`; const shown = await runGit(env, repo, ["show", `${parent}:${path0}`], timeoutS); if (shown.rc !== 0) return `plant-parent line names ${path0}, which could not be read at parent ${short}`;
	const wordAt = (word: string): boolean => { for (let at = shown.stdout.indexOf(word); at !== -1; at = shown.stdout.indexOf(word, at + 1)) if (!/[\w$]/.test(at === 0 ? "" : shown.stdout[at - 1]!) && !/[\w$]/.test(shown.stdout[at + word.length] ?? "")) return true; return false; }; const missing = declaration.symbol.split(".").find((part) => !wordAt(part)); return missing === undefined ? null : `plant-parent line names symbol ${declaration.symbol}, which ${path0} at parent ${short} does not hold; name the symbol the planted negative proves absent at the parent`;
}

/** Parent defaults to the repo's current origin/main; the driver never invents one. */
export async function resolveParent(env: Env, repo: string, timeoutS: number): Promise<string> {
	const rev = await sh([bin(env, "PIPELINE_GIT", "git"), "-C", repo, "rev-parse", "origin/main"], { env: noReplaceEnv(env), timeoutS });
	const sha = rev.stdout.trim().split("\n").pop() ?? "";
	if (rev.rc !== 0 || !/^[0-9a-f]{7,64}$/i.test(sha)) {
		throw new PipelineRefusal("PARENT_UNRESOLVED", `origin/main is unreadable in ${repo} (rc ${String(rev.rc)}); pass --parent <hex SHA>`);
	}
	return sha;
}
/**
 * REVIEWBIND1 (ompkit-7dn2l): the review must bind the bytes it judges, not
 * the bytes at pipeline start. builderStation binds when the builder
 * finishes, but a resume (or any commit after that bind) can move the judged
 * bytes, so reviewerStation rebinds immediately before spawning the
 * reviewer. The REVIEW_DIFF_MISMATCH refusal stays: it catches a reviewer
 * that judged other bytes than the rebound ones.
 */
export async function bindDiffHash(env: Env, cwd: string, parent: string, candidate: string, timeoutS: number): Promise<string> {
	const fullDiff = await runGit(env, cwd, ["diff", "--full-index", "--binary", parent, candidate, "--"], timeoutS);
	if (fullDiff.rc !== 0) throw new PipelineRefusal("CANDIDATE_DIFF_UNREADABLE", "candidate diff could not be read for review binding");
	return sha256Hex(fullDiff.stdout);
}

async function reviewerStation(
	ledger: PipelineLedger,
	env: Env,
	opts: { timeoutS: number; resultDir: string; acceptance: BeadAcceptance; reworks: number; extraAcceptance?: readonly string[] },
): Promise<"approve" | { rework: string }> {
	ledger.state = "REVIEWING";
	const checkout = ledger.checkouts.find((entry) => entry.role === "builder");
	const candidate = ledger.shas.candidate ?? "";
	// REVIEWBIND1: rebind at the last responsible moment; the ledger value may
	// predate a resume or a mid-run commit.
	const diffHash = await bindDiffHash(env, checkout?.path ?? ledger.repo, ledger.parent, candidate, opts.timeoutS);
	ledger.shas.diff = diffHash;
	const names = checkout === undefined ? undefined : await runGit(env, checkout.path, ["diff", "--name-only", "--no-renames", ledger.parent, candidate, "--"], opts.timeoutS);
	const changed = (names?.stdout ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
	const spawn = await spawnRole(
		ledger,
		"reviewer",
		reviewerPacketInput(ledger, opts.acceptance, opts.resultDir, roleResultFile(opts.resultDir, ledger.bead, "reviewer"), { candidate, diffHash, checkoutPath: checkout?.path ?? ledger.repo }),
		env,
		roleTimeout("reviewer", opts.timeoutS, env, recordedReplaySeconds(ledger)),
		ledger.repo, { changedPaths: changed, ...(opts.extraAcceptance === undefined ? {} : { acceptanceTail: opts.extraAcceptance }) },
	);
	const file = spawn.file;
	if (file.agent !== ledger.labels.reviewer) throw new PipelineRefusal("REVIEWER_LABEL_MISMATCH", `reviewer result names agent ${JSON.stringify(file.agent)}, not ${JSON.stringify(ledger.labels.reviewer)}`);
	if (file.diffSha256 !== undefined && file.diffSha256 !== diffHash) {
		throw new PipelineRefusal("REVIEW_DIFF_MISMATCH", "reviewer judged different bytes than the driver bound; refusing the review");
	}
	if (file.verdict === "APPROVE") {
		// Only the reviewer can say which bytes it approved: an APPROVE that names neither the diff hash nor the candidate binds nothing.
		if (file.diffSha256 === undefined) throw new PipelineRefusal("REVIEWER_RESULT_INCOMPLETE", "reviewer APPROVE carries no diffSha256, so it names no bytes; refusing the review");
		const named = typeof file.candidateSha === "string" ? file.candidateSha.trim() : "";
		if (named === "") throw new PipelineRefusal("REVIEWER_RESULT_INCOMPLETE", "reviewer APPROVE carries no candidateSha, so it names no commit; refusing the review");
		if (!/^[0-9a-f]{7,64}$/i.test(named) || !candidate.toLowerCase().startsWith(named.toLowerCase())) {
			throw new PipelineRefusal("REVIEW_DIFF_MISMATCH", `reviewer approved ${JSON.stringify(named)}, not the candidate ${candidate}; refusing the review`);
		}
	}
	ledger.roles.reviewer.attempt = ledger.attempt;
	// PATHSEXT1 (ompkit-z576h): the reviewer grants a pending extension with its
	// own EXTEND lines; the granted paths join the run, so the post-review reserve
	// takes them and they land with the diff. An APPROVE that grants nothing ends
	// REVIEWER_EXTENSION_INCOMPLETE; a REWORK below returns the rework as usual.
	const pendingExtension = ledger.extensionRequested ?? [];
	if (file.verdict === "APPROVE" && pendingExtension.length > 0) {
		const grant = reviewExtensionOutcome({ verdict: "APPROVE", requested: pendingExtension, findings: file.findings ?? [], noFindingsReason: "" });
		if (!("extra" in grant)) throw new PipelineRefusal("REVIEWER_EXTENSION_INCOMPLETE", "reviewer APPROVE granted no extension paths; refusing the review");
		for (const granted of grant.extra) if (!ledger.paths.includes(granted)) ledger.paths.push(granted);
		ledger.extensionRequested = [];
		event(ledger, `extended paths: ${grant.extra.join(", ")}`);
	}
	if (file.verdict === "APPROVE") {
		ledger.roles.reviewer.outcome = "APPROVE";
		ledger.roles.reviewer.candidateSha = candidate;
		const review = ledger.landReviewReady;
		if (review?.attempt !== ledger.attempt || review.candidate !== candidate || review.base !== ledger.parent || review.diffSha256 !== diffHash) {
			ledger.landReviewReady = { at: new Date().toISOString(), attempt: ledger.attempt, candidate, base: ledger.parent, diffSha256: diffHash };
			delete ledger.landHadRefusal;
		}
		event(ledger, `reviewer APPROVE ${candidate.slice(0, 12)} diff ${diffHash.slice(0, 12)}`);
		return "approve";
	}
	if (file.verdict === "REWORK") {
		ledger.roles.reviewer.outcome = "REWORK";
		// PATHSEXT1: the request dies with the candidate; the rework builder re-requests against its own diff.
		const findings = (file.findings ?? []).filter((line): line is string => typeof line === "string" && line.trim() !== "").map((line) => line.trim()).join("; ");
		event(ledger, `reviewer REWORK: ${findings.slice(0, 240)}`);
		// The rework builder's whole world is its packet: the reviewer's own words go in it, never nothing.
		const reason = findings !== "" ? findings : `the reviewer asked for rework without findings; read ${roleResultFile(opts.resultDir, ledger.bead, "reviewer")} and fix what it names`;
		return { rework: reason.slice(0, REWORK_REASON_MAX) };
	}
	throw new PipelineRefusal("REVIEWER_BAD_VERDICT", `reviewer verdict is ${JSON.stringify(file.verdict)}, not APPROVE or REWORK`);
}

/**
 * Workflow gates (br 0.7.6 gate engine, res-R2). A tracker whose policy gates `in_review -> closed` with
 * `min_reviewers: 1` gets that verdict recorded under `reviewer:<label>` with the seat as --actor, and
 * `br gate list --json` read as the close precondition. A tracker that declares no such gate refuses the
 * report with its own exact text; that is a gateless tracker, not a failed review (VERIFYGATE1,
 * ompkit-os297j), so the refusal is recorded and the close precondition asks the workflow instead.
 */
async function reportGate(env: Env, ledger: PipelineLedger, role: "reviewer" | "verifier", note: string, timeoutS: number, provider?: string): Promise<void> {
	const name = provider ?? `reviewer:${ledger.labels[role]}`;
	const reported = await brRun(env, ledger.repo, ["gate", "report", ledger.bead, "--gate", "min_reviewers",
		"--provider", name, "--status", "pass", "--to", "closed",
		"--note", note, "--actor", ledger.seat], timeoutS);
	if (reported.rc !== 0 && notRequiredTransition(reported.stderr) === null) {
		throw new PipelineRefusal(`BLOCKED:${role}-gate`, `gate report for ${name} refused (rc ${String(reported.rc)}): ${reported.stderr.slice(0, 200)}`);
	}
	event(ledger, reported.rc === 0 ? `gate min_reviewers pass by ${name} (${note.slice(0, 80)})` : `gate min_reviewers not required by this tracker's workflow; skipping the report (${reported.stderr.trim().slice(0, 160)})`);
}

/** Close precondition: `br gate list` must show a passed min_reviewers verdict for closed. */
async function gateCloseSatisfied(env: Env, ledger: PipelineLedger, timeoutS: number): Promise<{ ok: boolean; detail: string }> {
	const listed = await brRun(env, ledger.repo, ["gate", "list", ledger.bead, "--json"], timeoutS);
	if (listed.rc === 0 && closeGateUndeclared(listed.stdout)) return { ok: true, detail: "this tracker's workflow declares no min_reviewers gate for its close, so there is no row to require; the run's own review verdict is the review record" };
	if (listed.rc !== 0) {
		return { ok: false, detail: `gate list refused (rc ${String(listed.rc)}): ${listed.stderr.slice(0, 160)}` };
	}
 try {
		const doc: unknown = JSON.parse(listed.stdout);
		const rows: unknown[] = (() => {
			if (doc !== null && typeof doc === "object" && "history" in doc && Array.isArray(doc.history)) {
				return doc.history;
			}
			if (Array.isArray(doc)) return doc;
			return [];
		})();
		const satisfied = rows.some((row) => {
			if (row === null || typeof row !== "object") return false;
			return "gate" in row && "passed" in row && "to_status" in row
				&& row.gate === "min_reviewers" && row.passed === true && row.to_status === "closed";
		});
		// GATEAPPROVE1: on a HIGH-risk bead the pass must come from the
		// recorded second reviewer, reported by the seat; any other pass is a
		// hand-recorded forgery, never an approval.
		const provider = ledger.secondReviewProvider;
		if (provider !== undefined) {
			const problem = secondReviewGateProblem(rows, { provider, seat: ledger.seat });
			return problem === null
				? { ok: true, detail: `min_reviewers pass for closed is recorded from the second reviewer ${provider}` }
				: { ok: false, detail: `close precondition failed: ${problem}` };
		}
		return satisfied
			? { ok: true, detail: "min_reviewers pass for closed is recorded" }
			: { ok: false, detail: "gate list shows no passed min_reviewers verdict for closed; refusing close" };
	} catch {
		return { ok: false, detail: "gate list returned invalid JSON; refusing close" };
	}
}
/**
 * GATEAPPROVE1: the session a role's result file claims, or null when the
 * file is missing, unreadable, or states none. The driver never invents a
 * session: an absent one refuses the second review, never passes it.
 */
function claimedRoleSession(resultDir: string, bead: string, role: "builder" | "reviewer"): string | null {
	try {
		const parsed = JSON.parse(readFileSync(roleResultFile(resultDir, bead, role), "utf8")) as Partial<RoleFile> | null;
		const session = typeof parsed?.session === "string" ? parsed.session.trim() : "";
		return session === "" ? null : session;
	} catch {
		return null;
	}
}

/**
 * GATEAPPROVE1: the second review itself. Spawns one fresh reviewer session
 * under the seat's second-reviewer label with a driver-owned session token,
 * on a model distinct from the builder's, and binds its APPROVE to this
 * candidate and this session. Every mismatch refuses the land: a missing or
 * foreign result never becomes a rework, a retry, or a pass.
 */
async function secondReviewerStation(
	ledger: PipelineLedger,
	env: Env,
	opened: string,
	opts: { timeoutS: number; resultDir: string; acceptance: BeadAcceptance; candidate: string; diffHash: string; checkoutPath: string; changed: readonly string[] },
): Promise<string> {
	const label = secondReviewerLabel(ledger);
	const token = randomUUID();
	// A model distinct from the builder's, preferring one that ran neither
	// the build nor the first review; the lab rules refuse a same-lab pick.
	const firstModel = ledger.roles.reviewer.model;
	const pool = [ledger.models.reviewer, ...ledger.fallbackModels.reviewer].filter((model): model is string => typeof model === "string" && model !== "");
	const pick = pool.find((model) => model !== ledger.models.builder && model !== firstModel && reviewerModelRefusal(ledger, model) === null)
		?? pool.find((model) => reviewerModelRefusal(ledger, model) === null)
		?? null;
	if (pick === null) {
		throw new PipelineRefusal("SECOND_REVIEW_NO_MODEL", `no reviewer model is distinct from the builder model ${JSON.stringify(ledger.models.builder)}; refusing the second review`);
	}
	// Best-effort distinctness: the first find prefers a model that ran
	// neither the build nor the first review, but the fallback may return
	// the builder's or the first reviewer's model. Log which bound holds so
	// the approval record never overstates the separation.
	if (pick === ledger.models.builder || (firstModel !== "" && pick === firstModel)) {
		event(ledger, `second reviewer model ${pick} is not distinct (builder ${ledger.models.builder}, first reviewer ${firstModel || "unset"}); lab rules still apply, approval binds candidate+session`);
	}
	// The reviewer usage slot keeps the first review's record: the second
	// run's self-reported usage is audit-only, carried on the event below.
	const usageBefore = { calls: ledger.roles.reviewer.calls, tokens: ledger.roles.reviewer.tokens, uncachedTokens: ledger.roles.reviewer.uncachedTokens, workspace: ledger.roles.reviewer.workspace };
	const packet = reviewerPacketInput(ledger, opts.acceptance, opts.resultDir, secondReviewerResultFile(opts.resultDir, ledger.bead), opts);
	const spawn = await spawnRole(ledger, "reviewer", packet, env, roleTimeout("reviewer", opts.timeoutS, env, recordedReplaySeconds(ledger)), ledger.repo, {
		label, model: pick, promptSuffix: secondReviewerPromptSuffix(token), fallbackModels: pool.filter((model) => model !== pick), changedPaths: opts.changed, deferFrom: "LANDING",
	});
	ledger.roles.reviewer.calls = usageBefore.calls;
	ledger.roles.reviewer.tokens = usageBefore.tokens;
	ledger.roles.reviewer.uncachedTokens = usageBefore.uncachedTokens;
	ledger.roles.reviewer.workspace = usageBefore.workspace;
	const file = spawn.file;
	if (file.agent !== label) {
		throw new PipelineRefusal("SECOND_REVIEW_LABEL_MISMATCH", `second reviewer result names agent ${JSON.stringify(file.agent)}, not ${JSON.stringify(label)}; refusing the second review`);
	}
	if (file.verdict !== "APPROVE") {
		throw new PipelineRefusal("SECOND_REVIEW_NOT_APPROVED", `second reviewer verdict is ${JSON.stringify(file.verdict)}, not APPROVE; refusing the land without rework`);
	}
	if (file.diffSha256 === undefined || file.diffSha256 !== opts.diffHash) {
		throw new PipelineRefusal("SECOND_REVIEW_DIFF_MISMATCH", "second reviewer judged different bytes than the driver bound; refusing the second review");
	}
	const accepted = acceptSecondReview(opened, {
		reviewedBy: label,
		builder: ledger.labels.builder,
		firstReviewer: ledger.labels.reviewer,
		seat: ledger.seat,
		session: typeof file.session === "string" ? file.session : null,
		sessionToken: token,
		builderSession: claimedRoleSession(opts.resultDir, ledger.bead, "builder"),
		reviewerSession: claimedRoleSession(opts.resultDir, ledger.bead, "reviewer"),
		candidateSha: opts.candidate,
		approvedSha: typeof file.candidateSha === "string" ? file.candidateSha : null,
		model: typeof file.model === "string" ? file.model : pick,
	});
	const reportedCalls = file.usage?.calls;
	const reportedTokens = file.usage?.tokens;
	const selfReport = typeof reportedCalls === "number" && typeof reportedTokens === "number"
		? `${String(reportedCalls)} calls ${reportedTokens} tokens`
		: "unreported usage";
	event(ledger, `second reviewer ${label} APPROVE ${opts.candidate.slice(0, 12)} session ${(typeof file.session === "string" ? file.session : "").slice(0, 12)} model ${typeof file.model === "string" ? file.model : pick} (${selfReport}, agent-reported, audit only)`);
	await reportGate(env, ledger, "reviewer", `APPROVE ${opts.candidate.slice(0, 12)} ${opts.diffHash.slice(0, 12)} second ${label}`, opts.timeoutS, `reviewer:${label}`);
	return accepted;
}

/**
 * Evidence and box dispositions (FrankenGit ideas 1-2). Every acceptance box
 * gets exactly one disposition; the driver replay marks them satisfied with
 * driver-replayed evidence ids. Agent-reported records are kept for audit
 * but never satisfy a box: only driver-replayed records count toward close.
 * The digest and the close comment list every box not `satisfied`, and close
 * requires all boxes `satisfied` or `not_applicable`.
 */

function ensureBoxes(ledger: PipelineLedger, acceptance: BeadAcceptance): void {
	for (const box of acceptance.boxes) {
		if (!ledger.boxes.some((entry) => entry.box === box.label)) {
			ledger.boxes.push({ box: box.label, disposition: "unsatisfied" });
		}
	}
	if (acceptance.plantedFailure === "" && !ledger.boxes.some((entry) => entry.box === "planted")) {
		ledger.boxes.push({ box: "planted", disposition: "not_applicable", reason: "no planted box in acceptance" });
	}
	if (acceptance.passingControl === "" && !ledger.boxes.some((entry) => entry.box === "control")) {
		ledger.boxes.push({ box: "control", disposition: "not_applicable", reason: "no control box in acceptance" });
	}
}

function setBox(ledger: PipelineLedger, box: string, update: Partial<BoxDisposition> & { disposition: BoxDispositionState }): void {
	const existing = ledger.boxes.find((entry) => entry.box === box);
	if (existing === undefined) {
		const fresh: BoxDisposition = { box, disposition: update.disposition };
		if (update.evidenceId !== undefined) fresh.evidenceId = update.evidenceId;
		if (update.boundary !== undefined) fresh.boundary = update.boundary;
		if (update.reason !== undefined) fresh.reason = update.reason;
		if (update.refusal !== undefined) fresh.refusal = update.refusal;
		ledger.boxes.push(fresh);
		return;
	}
	existing.disposition = update.disposition;
	if (update.evidenceId !== undefined) existing.evidenceId = update.evidenceId; else delete existing.evidenceId;
	if (update.boundary !== undefined) existing.boundary = update.boundary; else delete existing.boundary;
	if (update.reason !== undefined) existing.reason = update.reason; else delete existing.reason;
	if (update.refusal !== undefined) existing.refusal = update.refusal; else delete existing.refusal;
}

function recordDriverEvidence(
	ledger: PipelineLedger,
	input: { box: string; command: string; rc: number | null; output: string; passed: boolean; refusal?: string; durationMs?: number },
): EvidenceRecord {
	const record: EvidenceRecord = {
		id: `ev-${ledger.evidence.length + 1}`,
		box: input.box,
		command: input.command,
		rc: input.rc ?? -1,
		outputSha256: sha256Hex(input.output.slice(0, 65536)),
		outcome: input.rc === null ? "indeterminate" : input.passed ? "pass" : "fail",
		role: "driver",
		replayClass: "driver-replayed",
		...(typeof input.durationMs === "number" && Number.isFinite(input.durationMs) && input.durationMs >= 0 ? { durationMs: Math.round(input.durationMs) } : {}),
	};
	ledger.evidence.push(record);
	if (record.outcome === "pass") {
		setBox(ledger, input.box, { disposition: "satisfied", evidenceId: record.id });
	} else {
		setBox(ledger, input.box, { disposition: "blocked", refusal: input.refusal ?? "BLOCKED:replay-fail" });
	}
	return record;
}

function recordAgentEvidence(
	ledger: PipelineLedger,
	role: PacketRole,
	input: { command: string; output: string; verdict: string },
): EvidenceRecord {
	const outcome: EvidenceOutcome = input.verdict === "DONE" || input.verdict === "APPROVE" || input.verdict === "PASS"
		? "pass"
		: input.verdict === "REWORK" || input.verdict === "FAIL" ? "fail" : "refused";
	const record: EvidenceRecord = {
		id: `ev-${ledger.evidence.length + 1}`,
		box: "(verdict)",
		command: input.command,
		rc: 0,
		outputSha256: sha256Hex(input.output.slice(0, 65536)),
		outcome,
		role: ledger.labels[role],
		replayClass: "agent-reported",
	};
	ledger.evidence.push(record);
	event(ledger, `agent-reported ${role} verdict ${input.verdict} recorded as ${record.id}; never satisfies a box`);
	return record;
}

/** Boxes not `satisfied`, for the digest and the close comment. Empty means all green. */
export function openBoxes(ledger: PipelineLedger): BoxDisposition[] {
	return ledger.boxes.filter((entry) => entry.disposition !== "satisfied" && entry.disposition !== "not_applicable");
}

function boxesLine(ledger: PipelineLedger): string {
	if (ledger.boxes.length === 0) return "boxes: none recorded";
	return `boxes: ${ledger.boxes.map((entry) => `${entry.box}=${entry.disposition}${entry.evidenceId === undefined ? "" : `(${entry.evidenceId})`}`).join(" ")}`;
}

/** Close requires every box `satisfied` or `not_applicable`. */
function requireBoxesClosed(ledger: PipelineLedger): void {
	const open = openBoxes(ledger);
	if (open.length > 0) {
		throw new PipelineRefusal("BLOCKED:boxes-open", `close refused: boxes not satisfied: ${open.map((entry) => `${entry.box}=${entry.disposition}`).join(", ")}`);
	}
}

export interface DriverReplayResult {
	records: EvidenceRecord[];
}

/** Called when a box misses its stated outcome at the candidate, before the refusal is thrown. It may throw a `PipelineDeferral`; otherwise it returns text appended to the refusal's detail. */
type ReplayMissHook = (box: AcceptanceBox, run: { rc: number | null; timedOut: boolean; output: string }) => Promise<string>;

/**
 * REPLAYLOG1 (ompkit-uj2sa): a replay-fail used to keep only the command and
 * rc, so every miss cost a hand rerun to tell flake, load and real failure
 * apart. The driver now keeps each replayed box's bounded output tail in a
 * per-box log file and reruns a missed box once in the same checkout, so the
 * cause is readable without a hand rerun.
 */
const REPLAY_TAIL_LINES = 200;
const REPLAY_TAIL_BYTES = 64 * 1024;
const REPLAY_COMMENT_LINES = 8;
const REPLAY_COMMENT_CHARS = 800;

/** Last 200 lines of the combined box output, then the last 64 KiB of those. */
export function replayTail(output: string): string {
	const tail = output.split(/\r?\n/).slice(-REPLAY_TAIL_LINES).join("\n");
	return tail.length > REPLAY_TAIL_BYTES ? tail.slice(-REPLAY_TAIL_BYTES) : tail;
}

/** Per-box log file for a replayed box: <resultDir>/<bead>.replay-<letter>.log, label lowercased. */
export function replayLogPath(resultDir: string, bead: string, label: string): string {
	return join(resultDir, `${bead}.replay-${label.toLowerCase()}.log`);
}

/**
 * Last up-to-8 non-empty tail lines, capped at 800 chars with per-line
 * truncation, for the ledger event and the bead comment; the full tail lives
 * in the log file.
 */
export function replayTailLines(tail: string): string {
	const lines = tail.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim() !== "").slice(-REPLAY_COMMENT_LINES);
	const clipped = lines.map((line) => line.length > 200 ? `${line.slice(0, 200)}...` : line);
	let out = "";
	for (const line of clipped) {
		const next = out === "" ? line : `${out} | ${line}`;
		if (next.length > REPLAY_COMMENT_CHARS) break;
		out = next;
	}
	if (out === "" && clipped.length > 0) return clipped[0]!.slice(0, REPLAY_COMMENT_CHARS);
	return out === "" ? "(no output)" : out;
}

/**
 * The driver itself replays every acceptance box in a checkout at the given
 * SHA (code only, zero model calls). Each box passes iff its rc matches the
 * house-form expectation (control exits 0, planted exits non-zero, others
 * exit the stated rc). Every replayed box keeps its bounded output tail in a
 * per-box log file in resultDir, green boxes included. A miss reruns the box
 * once in the same checkout with the same timeout and appends the second
 * bounded tail under a --- rerun --- marker; the rerun is diagnostic only and
 * never satisfies the box. The first mismatch records a blocked box and throws.
 */
export async function driverReplayAt(
	ledger: PipelineLedger,
	env: Env,
	cwd: string,
	sha: string,
	acceptance: BeadAcceptance,
	timeoutS: number,
	resultDir: string,
	onMiss?: ReplayMissHook,
): Promise<DriverReplayResult> {
	ensureBoxes(ledger, acceptance);
	mkdirSync(resultDir, { recursive: true });
	const records: EvidenceRecord[] = [];
	for (const box of acceptance.boxes) {
		const replayStarted = Date.now();
		const run = await shSpawn(["/bin/sh", "-c", box.cmd], { cwd, env, timeoutS }, `driver replay of box [${box.label}] in ${cwd}`);
		const replayMs = Date.now() - replayStarted;
		const output = `${run.stdout}\n${run.stderr}`;
		const path = replayLogPath(resultDir, ledger.bead, box.label);
		const firstTail = replayTail(output);
		writeFileSync(path, `# box [${box.label}] rc ${run.timedOut ? "timeout" : String(run.rc)}\n${firstTail}\n`);
		if (run.timedOut) {
			records.push(recordDriverEvidence(ledger, { box: box.label, command: box.cmd, rc: null, output, passed: false, durationMs: replayMs }));
			const rerun = await shSpawn(["/bin/sh", "-c", box.cmd], { cwd, env, timeoutS }, `driver rerun of box [${box.label}] in ${cwd}`);
			const rerunOutput = `${rerun.stdout}\n${rerun.stderr}`;
			appendFileSync(path, `--- rerun ---\n# box [${box.label}] rerun rc ${rerun.timedOut ? "timeout" : String(rerun.rc)}\n${replayTail(rerunOutput)}\n`);
			const note = onMiss === undefined ? "" : await onMiss(box, { rc: null, timedOut: true, output });
			const rerunDesc = rerun.timedOut ? "rerun timed out" : `rerun rc ${String(rerun.rc)}`;
			throw new PipelineRefusal("BLOCKED:replay-fail", `driver replay: box [${box.label}] timed out at ${sha.slice(0, 12)}; ${rerunDesc}; land refused; log ${path}: ${replayTailLines(firstTail)}${note}`);
		}
		const verdict = judge(box.expected, run.rc, output);
		const passed = verdict.pass;
		records.push(recordDriverEvidence(ledger, { box: box.label, command: box.cmd, rc: run.rc, output, passed, durationMs: replayMs }));
		if (!passed) {
			const rerun = await shSpawn(["/bin/sh", "-c", box.cmd], { cwd, env, timeoutS }, `driver rerun of box [${box.label}] in ${cwd}`);
			const rerunOutput = `${rerun.stdout}\n${rerun.stderr}`;
			appendFileSync(path, `--- rerun ---\n# box [${box.label}] rerun rc ${rerun.timedOut ? "timeout" : String(rerun.rc)}\n${replayTail(rerunOutput)}\n`);
			const note = onMiss === undefined ? "" : await onMiss(box, { rc: run.rc, timedOut: false, output });
			const rerunPass = !rerun.timedOut && judge(box.expected, rerun.rc, rerunOutput).pass;
			const rerunDesc = rerun.timedOut ? "rerun timed out" : `rerun rc ${String(rerun.rc)}${rerunPass ? " (flake: nondeterministic in the shared replay checkout)" : ""}`;
			throw new PipelineRefusal("BLOCKED:replay-fail", `driver replay: box [${box.label}] \`${box.cmd}\` exited rc ${String(run.rc)}, which does not meet its stated outcome "${box.expected}" (${verdict.detail}) at ${sha.slice(0, 12)}; ${rerunDesc}; land refused; log ${path}: ${replayTailLines(firstTail)}${note}`);
		}
	}
	event(ledger, `driver replay green at ${sha.slice(0, 12)}: ${records.map((record) => `${record.box}=${record.id}`).join(" ")}`);
	return { records };
}

async function inReviewComment(env: Env, ledger: PipelineLedger, timeoutS: number): Promise<void> {
	const candidate = ledger.shas.candidate ?? "";
	const diff = ledger.shas.diff ?? "";
	const text = [
		`APPROVE ${ledger.labels.reviewer} ${candidate.slice(0, 12)} ${diff.slice(0, 12)} | control PASS | planted FAIL | replay acceptance green`,
		`DONE ${ledger.repo}@${candidate}`,
		commentBlock(ledger),
	].join("\n");
	await postBeadComment(env, ledger, text, timeoutS);
	const moved = await brRun(env, ledger.repo, ["update", ledger.bead, "--status", "in_review", "--transition-comment", text, "--actor", ledger.seat], timeoutS);
	if (moved.rc !== 0) {
		throw new PipelineRefusal("IN_REVIEW_FAILED", `in_review transition refused (rc ${String(moved.rc)}): ${moved.stderr.slice(0, 200)}`);
	}
	event(ledger, "moved to in_review with APPROVE comment");
	// The reviewer verdict is recorded in the tracker gate engine only now: br validates `--to closed` against the current
	// status, and only `in_review -> closed` is a gated edge (`in_progress -> closed` is not even an allowed transition).
	try {
		await reportGate(env, ledger, "reviewer", `APPROVE ${candidate.slice(0, 12)} ${diff.slice(0, 12)}`, timeoutS);
	} catch (error) {
		if (error instanceof PipelineRefusal) event(ledger, `the bead stays in_review: its reviewer gate report was refused`);
		throw error;
	}
}
/**
 * The candidate commit exists only in the builder's checkout until the driver
 * brings it home. Replay (`ovnfs new --rev`) and land (`omp-kit land
 * --exact-parent`) both resolve it in the canonical repo and neither fetches,
 * so every path fetches it from the builder checkout before the first replay.
 * Fetching a commit already present is a no-op, so the re-parent path may
 * repeat it.
 */
async function bringCandidateIntoRepo(ledger: PipelineLedger, env: Env, candidate: string, timeoutS: number): Promise<void> {
	const builder = ledger.checkouts.find((entry) => entry.role === "builder");
	const refuse = (why: string): PipelineRefusal => new PipelineRefusal("BLOCKED:candidate-fetch", `candidate ${candidate} could not be brought into ${ledger.repo}: ${why}`);
	if (builder === undefined) throw refuse("the ledger holds no builder checkout to fetch it from");
	const brought = await runGit(env, ledger.repo, ["fetch", "--no-tags", "--quiet", builder.path, candidate], timeoutS);
	if (brought.rc !== 0) throw refuse(`git fetch from ${builder.path} exited rc ${String(brought.rc)}: ${brought.stderr.slice(0, 160)}`);
	const present = await runGit(env, ledger.repo, ["cat-file", "-e", `${candidate}^{commit}`], timeoutS);
	if (present.rc !== 0) throw refuse(`it is still not a commit there after the fetch (rc ${String(present.rc)})`);
}

/**
 * Evidence gate before land (code only, zero model calls). The driver itself
 * replays the packet's acceptance commands, the passing control (must exit 0)
 * and the planted failure (must exit non-zero) in a fresh checkout at the
 * candidate SHA. Any mismatch is BLOCKED:replay-fail: a reviewer APPROVE is
 * acted on only when the driver's own replay is green, so a reviewer that
 * waves through a passing planted failure can never reach land.
 */
async function replayEvidence(ledger: PipelineLedger, env: Env, opts: { timeoutS: number; resultDir: string; acceptance: BeadAcceptance; serial?: number; parentCheck?: boolean }): Promise<void> {
	const candidate = ledger.shas.candidate ?? "";
	await bringCandidateIntoRepo(ledger, env, candidate, opts.timeoutS);
	const ovnfs = bin(env, "PIPELINE_OVNFS", "ovnfs");
	const name = checkoutName(ledger.bead, "replay", ledger.attempt, opts.serial ?? 0);
	const created = await sh([ovnfs, "new", "--name", name, "--rev", candidate], { cwd: ledger.repo, env, timeoutS: opts.timeoutS, finishCheckoutCreate: { name, role: "replay", run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, seat: ledger.seat, repo: ledger.repo, base: candidate } });
	const replayPath = created.stdout.trim().split("\n").pop() ?? "";
	if (created.rc !== 0 || replayPath === "" || !replayPath.startsWith("/")) {
		throw new PipelineRefusal("BLOCKED:replay-checkout", `replay checkout at candidate ${candidate} failed (rc ${String(created.rc)}): ${created.stderr.slice(0, 200)}`);
	}
	ledger.checkouts.push({ name, path: replayPath, role: "replay" });
	await awaitCheckoutVisible(ledger, env, replayPath);
	if (await wireCheckoutHooks(replayPath, ledger.repo, env, opts.timeoutS) === "failed") {
		throw new PipelineRefusal("BLOCKED:replay-checkout", `replay checkout ${replayPath} could not be wired to the source pre-push gate; a push from it would run no gate`);
	}
	const onMiss: ReplayMissHook | undefined = opts.parentCheck === true
		? (box, run) => parentMissCheck(ledger, env, { box, run, candidate, acceptance: opts.acceptance, timeoutS: opts.timeoutS })
		: undefined;
	await driverReplayAt(ledger, env, replayPath, candidate, opts.acceptance, opts.timeoutS, opts.resultDir, onMiss);
}

/** What a bun test run reports in its summary: the `N pass` and `N fail` lines; null for a count the output does not carry. */
function testCounts(output: string): { pass: number | null; fail: number | null } {
	const pass = /^\s*(\d+) pass\s*$/m.exec(output);
	const fail = /^\s*(\d+) fail\s*$/m.exec(output);
	return { pass: pass === null ? null : Number(pass[1]), fail: fail === null ? null : Number(fail[1]) };
}

function runEvidence(sha: string, run: { rc: number | null; timedOut: boolean; output: string }): RunEvidence {
	return { sha, rc: run.rc, timedOut: run.timedOut, ...testCounts(run.output), output: run.output.slice(-8000) };
}

function describeRun(run: RunEvidence): string {
	if (run.timedOut) return "timed out";
	const counts = run.pass === null || run.fail === null ? "no test summary" : `${String(run.pass)} pass ${String(run.fail)} fail`;
	return `rc ${String(run.rc)}, ${counts}`;
}

/**
 * REPLAYENV1: a box that misses at the candidate is run once more at the clean parent. When the parent misses it too, and the
 * box ran tests there (bun's `N pass` / `N fail` summary with at least one test, or a timeout), the failure belongs to the
 * environment, not the change: the run defers `DEFERRED:replay-env` with the reviewed candidate kept. A parent that passes, a
 * miss that ran no test, the first control (red at the parent by construction) and planted boxes keep BLOCKED:replay-fail.
 * A parent run that cannot be made never defers: the candidate miss stands, with the reason appended to its detail.
 */
async function parentMissCheck(
	ledger: PipelineLedger,
	env: Env,
	ctx: { box: AcceptanceBox; run: { rc: number | null; timedOut: boolean; output: string }; candidate: string; acceptance: BeadAcceptance; timeoutS: number },
): Promise<string> {
	const { box, run, candidate, timeoutS } = ctx;
	if (box.role === "planted" || box === ctx.acceptance.boxes.find((entry) => entry.role === "control")) return "";
	let ran: ChildRun;
	try {
		const at = await prepareParentCheckout(ledger, env, timeoutS);
		ran = await shSpawn(["/bin/sh", "-c", box.cmd], { cwd: at.path, env, timeoutS }, `parent replay of box [${box.label}] in ${at.path}`);
	} catch (error) {
		if (error instanceof PipelineRefusal) return ` (parent replay not run: ${error.message})`;
		throw error;
	}
	const parent = runEvidence(ledger.parent, { rc: ran.rc, timedOut: ran.timedOut, output: `${ran.stdout}\n${ran.stderr}` });
	const testsRan = parent.pass !== null && parent.fail !== null && parent.pass + parent.fail >= 1;
	const missed = ran.timedOut || !judge(box.expected, ran.rc, `${ran.stdout}\n${ran.stderr}`).pass;
	if (!missed || !(ran.timedOut || testsRan)) return "";
	const candidateRun = runEvidence(candidate, run);
	ledger.replayEnv = { box: box.label, at: new Date().toISOString(), candidate: candidateRun, parent };
	recordDriverEvidence(ledger, { box: box.label, command: box.cmd, rc: ran.rc, output: `${ran.stdout}\n${ran.stderr}`, passed: false });
	setBox(ledger, box.label, { disposition: "unsatisfied", reason: "replay-env: also misses at the parent" });
	throw new PipelineDeferral({
		code: "replay-env",
		blocked: "BLOCKED:replay-fail",
		from: "REPLAYING",
		detail: `box [${box.label}] \`${box.cmd}\` misses its stated outcome "${box.expected}" at the candidate ${candidate.slice(0, 12)} (${describeRun(candidateRun)}) and at the parent ${ledger.parent.slice(0, 12)} (${describeRun(parent)}): an environment failure, not the change's; the reviewed candidate is kept and \`pipeline resume\` re-runs the replay`,
	});
}

/** Removes replay checkouts through verified settlement; unstamped or unproven checkouts stay for custody. */
async function removeReplayCheckouts(ledger: PipelineLedger, env: Env, _timeoutS: number): Promise<number> {
	const result = settlePipelineReplayCheckouts({ checkouts: ledger.checkouts, repo: ledger.repo, env, run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, onEvent: (message) => event(ledger, message) });
	ledger.checkouts = result.kept as PipelineLedger["checkouts"];
	return result.remaining;
}

/** Times one land may re-parent the candidate onto a newer origin/main before the bead is blocked: main moved again after every rebase. */
const MAX_REPARENTS = 3;

/** A land the reviewed bytes did not survive: the bead goes back to a builder on `tip` with `reworkReason`. `parent-moved`: origin/main moved and the change no longer re-parents byte-identical; `fresh-gate`: the land's fresh gate went RED on the unchanged parent. */
interface ReparentRework {
	reworkReason: string;
	tip: string;
	kind: "parent-moved" | "fresh-gate" | "already-published";
}

/** One entry of `omp-kit land --json` errors[]: the typed cause of a refusal. */
interface LandError {
	code: string;
	message: string;
	remediation: string;
}

/** Decode typed producer fields separately from diagnostics, which may contain arbitrary test text. */
function landFailureOf(land: ChildRun): { text: string; code: string | undefined; refLocked: boolean } {
	type LandFailureEnvelope = {
		ok?: unknown;
		errors?: unknown;
		data?: { overall?: unknown; convergence?: { reason?: unknown; pushed?: unknown } };
	};
	let parsed: LandFailureEnvelope | null = null;
	try { parsed = JSON.parse(land.stdout) as LandFailureEnvelope | null; }
	catch { /* Older land invocations may emit text only. */ }
	const errors: LandError[] = [];
	if (Array.isArray(parsed?.errors)) {
		for (const entry of parsed.errors) {
			if (entry === null || typeof entry !== "object") continue;
			const row = entry as Record<string, unknown>;
			if (typeof row["code"] !== "string") continue;
			errors.push({ code: row["code"], message: typeof row["message"] === "string" ? row["message"] : "", remediation: typeof row["remediation"] === "string" ? row["remediation"] : "" });
		}
	}
	return {
		code: errors[0]?.code,
		text: errors.length > 0 ? errors.map((error) => `${error.code}: ${error.message}${error.remediation === "" ? "" : ` (remediation: ${error.remediation})`}`).join(" | ")
			: `${land.stdout}\n${land.stderr}`.trim().slice(0, 4000),
		refLocked: parsed?.ok === false && parsed.data?.overall === "REFUSED" &&
			parsed.data.convergence?.reason === "CONVERGE_REF_LOCKED" && parsed.data.convergence.pushed === false &&
			errors.some(error => error.code === "LAND_PUBLICATION_REFUSED"),
	};
}

/** Seconds the diagnostic rerun of the fresh gate may take: land's own gate deadline. */
const FRESH_GATE_RERUN_S = 2400;

function capText(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 3))}...`;
}

/** A failing test with the `tests/...:` header file it was seen under, if any. */
function failSites(output: string): { name: string; file: string | null }[] {
	const sites: { name: string; file: string | null }[] = [];
	const seen = new Set<string>();
	let current: string | null = null;
	for (const raw of output.split("\n")) {
		const line = raw.trim();
		const header = /^(tests\/[^:]*):$/.exec(line);
		if (header !== null) {
			current = header[1] ?? null;
			continue;
		}
		if (!line.startsWith("(fail)")) continue;
		const name = line.slice("(fail)".length).trim().replace(/ \[[\d.]+m?s\]$/, "");
		if (name === "" || seen.has(name)) continue;
		seen.add(name);
		sites.push({ name, file: current });
	}
	return sites;
}

 /** The failing tests a fresh-gate run names: bun's `(fail) <name> [<time>]` lines, in first-seen order. */
 function failLines(output: string): string[] {
	return failSites(output).map((site) => site.name);
 }

/**
 * GATENAMES1 (ompkit-6k0eg): a land RED from a shell or python test names no
 * bun `(fail)` line, so the rerun's own record names the cause instead. The
 * fresh gate records every selected file's own run (`evidence.files[]` with
 * `path`, `rc` and `command`) in the repo's git common dir at
 * `omp-kit/fresh-gate-runs.jsonl`, one JSON object per line carrying the
 * candidate in `commit`. The newest row for the candidate names every failed
 * file as `<path> rc <n> (ran: <command joined by spaces>)`.
 */
export function gateRecordFailureNames(content: string, candidate: string): string[] {
	const names: string[] = [];
	const seen = new Set<string>();
	let row: unknown = null;
	for (const line of content.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		let entry: unknown;
		try {
			entry = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (typeof entry !== "object" || entry === null || !("commit" in entry)) continue;
		if (entry.commit !== candidate) continue;
		row = entry;
	}
	if (typeof row !== "object" || row === null) return names;
	let files: unknown;
	if ("evidence" in row && typeof row.evidence === "object" && row.evidence !== null && "files" in row.evidence) {
		files = row.evidence.files;
	} else if ("files" in row) {
		files = row.files;
	}
	if (!Array.isArray(files)) return names;
	for (const file of files) {
		if (typeof file !== "object" || file === null) continue;
		if (!("path" in file) || typeof file.path !== "string" || file.path === "") continue;
		if (!("rc" in file) || typeof file.rc !== "number" || !Number.isInteger(file.rc) || file.rc === 0) continue;
		let cmd = "";
		if ("command" in file && Array.isArray(file.command) && file.command.length > 0 && file.command.every((part: unknown): part is string => typeof part === "string")) {
			cmd = ` (ran: ${file.command.join(" ")})`;
		}
		const name = `${file.path} rc ${String(file.rc)}${cmd}`;
		if (seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}
	return names;
}

/**
 * The newest fresh-gate-runs.jsonl row for the candidate, as failure names.
 * A missing or unreadable file (or git) means no names, so the caller keeps
 * today's reason. Never throws.
 */
export async function freshGateRecordNames(env: Env, repo: string, candidate: string, timeoutS: number): Promise<string[]> {
	try {
		const common = await runGit(env, repo, ["rev-parse", "--git-common-dir"], timeoutS);
		if (common.rc !== 0) return [];
		const runsFile = resolve(repo, common.stdout.trim(), "omp-kit", "fresh-gate-runs.jsonl");
		let content: string;
		try {
			content = readFileSync(runsFile, "utf8");
		} catch {
			return [];
		}
		return gateRecordFailureNames(content, candidate);
	} catch {
		return [];
	}
}

/** Portable load line for the ledger and bead comments: the admission gate's own measure. */
function loadLine(env: Env): string {
	const load1 = env["PIPELINE_FAKE_LOAD1"] !== undefined ? Number(env["PIPELINE_FAKE_LOAD1"]) : loadavg()[0] ?? 0;
	const ncpu = env["PIPELINE_FAKE_NCPU"] !== undefined ? Number(env["PIPELINE_FAKE_NCPU"]) : Math.max(cpus().length, 1);
	return `load ${load1} on ${ncpu} cores`;
}

/**
 * LANDAB1: a land's fresh-gate RED is classified before any builder is called.
 * The gate is rerun once more on the candidate (code only, no model call):
 * (b) a GREEN rerun means the RED did not reproduce, so the whole land is
 * retried once on the same candidate (`landRetries`, max 1); (c) a RED rerun
 * with named failures runs each failing file at the CLEAN parent through the
 * PIPELINE_BUN seam: every name failing at both is `environment` (a
 * DEFERRED:land-env wait that retries the land alone, never a rework), any
 * name passing at the parent is a `regression` (a rework as before, with the
 * parent pass added to the reason). A rerun with no (fail) line, a parent
 * that cannot be run, or a name without a provable parent failure stays
 * today's rework (`unclassified`): never a deferral on a guess. A land always
 * passes a whole fresh gate, never a rerun of only the failing files.
 * Counted against the rework budget by the caller, except the environment
 * deferral (no rebuild, no re-review, no budget spent) and the same-candidate
 * retry (no builder call at all).
 */
type FreshGateFate = { kind: "rework"; rework: ReparentRework } | { kind: "retry" };

function freshGateReworkRecord(ledger: PipelineLedger, old: string, verdict: string, names: string, extra: string | null): ReparentRework {
	const tail = extra === null ? "" : ` ${extra}`;
	const reason = `land's fresh gate went RED on your commit ${old.slice(0, 12)}. Failing tests: ${capText(names, 200)}.${tail} Gate said: ${capText(verdict, 90)}. Amend your one commit (parent stays ${ledger.parent.slice(0, 12)}) until scripts/fresh-gate.sh --commit passes.`.slice(0, REWORK_REASON_MAX);
	ledger.reparents.push({ fromParent: ledger.parent, toParent: ledger.parent, fromCandidate: old, toCandidate: null, diffSha: ledger.shas.diff ?? "", at: new Date().toISOString(), outcome: "rework", reason });
	event(ledger, `land refused ${old} on a RED fresh gate: ${names}; sent back to a builder`);
	return { reworkReason: reason, tip: ledger.parent, kind: "fresh-gate" };
}

async function freshGateRework(ledger: PipelineLedger, env: Env, timeoutS: number, refusal: string, landLoad: string): Promise<FreshGateFate> {
	const old = ledger.shas.candidate ?? "";
	const script = bin(env, "PIPELINE_FRESH_GATE", join(ledger.repo, "scripts", "fresh-gate.sh"));
	// Both forms land can quote: "FRESH-GATE: RED: <why>" (the gate's stderr) and the step line "RED <label> producer_rc=<n>".
	const verdict = /scripts\/fresh-gate\.sh: ((?:FRESH-GATE: )?RED\b.*?)(?= \(remediation: |$)/s.exec(refusal)?.[1] ?? "FRESH-GATE: RED";
	const landNamed = failLines(refusal);
	const landNames = landNamed.length > 0 ? landNamed.join("; ") : "none named in the land refusal";
	// (a) The diagnostic rerun on the candidate.
	if (!existsSync(script)) {
		return { kind: "rework", rework: freshGateReworkRecord(ledger, old, verdict, `none named (${script} does not exist, no (fail) line)`, null) };
	}
	const base = await runGit(env, ledger.repo, ["rev-parse", "--verify", `${old}^`], timeoutS);
	const { GIT_DIR: _gateGitDir, GIT_WORK_TREE: _gateWorkTree, BEADS_DB: _gateBeadsDb, ...gateEnv } = env;
	const gate = await sh(["sh", script, "--commit", old, ...(base.rc === 0 ? ["--base", base.stdout.trim()] : [])], { cwd: ledger.repo, env: gateEnv, timeoutS: Math.max(timeoutS, FRESH_GATE_RERUN_S) });
	const rerunNote = gate.timedOut === true ? "the rerun timed out" : `the rerun exited rc ${String(gate.rc)}`;
	const rerunLoad = loadLine(env);
	const sites = failSites(`${gate.stdout}\n${gate.stderr}`);
	// GATENAMES1: a shell or python test that fails before printing a bun
	// `(fail)` line still names its own run in the gate's record. Those names
	// ride with the (fail) lines; a missing or unreadable record changes
	// nothing, so every reason below keeps today's text without one.
	const recordNames = await freshGateRecordNames(env, ledger.repo, old, timeoutS);
	const namedFailures = [...sites.map((site) => site.name), ...recordNames].join("; ");
	// (b) A GREEN rerun means the RED did not reproduce: host load, not the change.
	if (gate.timedOut !== true && gate.rc === 0) {
		if ((ledger.landRetries ?? 0) >= 1) {
			return { kind: "rework", rework: freshGateReworkRecord(ledger, old, verdict, `none named (${rerunNote} twice; the gate flakes, treating as a build problem)`, null) };
		}
		ledger.landRetries = (ledger.landRetries ?? 0) + 1;
		const text = `land-ab unreproducible: land's fresh gate went RED naming ${capText(landNames, 200)} at ${landLoad}, but the rerun on ${old.slice(0, 12)} exited 0 (GREEN) at ${rerunLoad}; retrying the whole land once on the same candidate (landRetries=${String(ledger.landRetries)}).`;
		event(ledger, text);
		await postBeadComment(env, ledger, text, timeoutS);
		return { kind: "retry" };
	}
	// A rerun that exits non-zero with no (fail) line names the gate record's
	// failed files; with no record it stays today's rework.
	if (sites.length === 0) {
		if (recordNames.length > 0) {
			return { kind: "rework", rework: freshGateReworkRecord(ledger, old, verdict, recordNames.join("; "), null) };
		}
		return { kind: "rework", rework: freshGateReworkRecord(ledger, old, verdict, `none named (${rerunNote}, no (fail) line)`, null) };
	}
	// (c) A/B each failing file at the CLEAN parent: controlRedProblem leaves the
	// candidate's test overlay in the parent checkout, so reset and clean it first
	// (as controlRedProblem does), or the candidate's own new tests would also
	// fail there and read as environment.
	const unavailable = (why: string): FreshGateFate => ({
		kind: "rework",
		rework: freshGateReworkRecord(ledger, old, verdict, namedFailures, `Parent A/B unavailable: ${why}; treating as a build problem, not load.`),
	});
	const parentEntry = ledger.checkouts.find((entry) => entry.role === "parent");
	if (parentEntry === undefined) {
		return unavailable("no parent checkout recorded (the red-green proof never made one)");
	}
	if (!existsSync(parentEntry.path)) {
		// The red-green proof's checkout is gone (disk cleanup, a removed fixture):
		// drop the stale pointer so the next replay recreates it instead of ENOENT.
		ledger.checkouts = ledger.checkouts.filter((entry) => entry !== parentEntry);
		return unavailable("the recorded parent checkout is gone (removed before the run could use it)");
	}
	let at: PipelineLedger["checkouts"][number];
	try {
		at = await prepareParentCheckout(ledger, env, timeoutS);
	} catch (error) {
		return unavailable(`the parent checkout could not be reset (${capText(error instanceof Error ? error.message : String(error), 160)})`);
	}
	const bun = bin(env, "PIPELINE_BUN", "bun");
	const files = [...new Set(sites.map((site) => site.file).filter((file): file is string => file !== null))];
	const parentFails = new Map<string, Set<string>>();
	const ranFiles = new Set<string>();
	for (const file of files) {
		if (!existsSync(join(at.path, file))) continue;
		let run: ChildRun;
		try {
			run = await shSpawn([bun, file], { cwd: at.path, env, timeoutS }, `parent A/B of ${file} at ${ledger.parent.slice(0, 12)}`);
		} catch (error) {
			return unavailable(`the bun seam failed (${capText(error instanceof Error ? error.message : String(error), 160)})`);
		}
		if (run.timedOut === true) {
			return unavailable(`${file} timed out after ${String(timeoutS)}s at the parent`);
		}
		ranFiles.add(file);
		parentFails.set(file, new Set(failLines(`${run.stdout}\n${run.stderr}`)));
	}
	// Only a name that fails at both proves the environment. A failing name
	// whose file is absent at the parent, or that is not a (fail) line of its
	// parent run, counts as passing there — but only a pass proven by an
	// actual parent run is named: names without a provable parent failure stay
	// today's silent rework, so a candidate-only test never reads as load.
	const failedBoth: string[] = [];
	const provenPass: string[] = [];
	const unproven: string[] = [];
	const absentNotes: string[] = [];
	for (const site of sites) {
		if (site.file !== null && ranFiles.has(site.file)) {
			if ((parentFails.get(site.file) ?? new Set<string>()).has(site.name)) {
				failedBoth.push(site.name);
				continue;
			}
			provenPass.push(site.name);
			continue;
		}
		unproven.push(site.name);
		if (site.file !== null && !existsSync(join(at.path, site.file))) absentNotes.push(`${site.name} (${site.file} absent at the parent)`);
	}
	if (provenPass.length === 0 && unproven.length === 0) {
		const shared = failedBoth.join("; ");
		const detail = `land-ab environment: ${capText(shared, 300)} fail at the candidate and at the clean parent ${ledger.parent.slice(0, 12)} alike, so the RED is load, not the change; retrying the land alone (DEFERRED:land-env, no rebuild, no re-review)`;
		event(ledger, detail);
		await postBeadComment(env, ledger, `land-ab environment: the land's fresh gate went RED, and every failing test also fails at the clean parent, so this is host load, not your change. Shared failures: ${capText(shared, 400)}. The land will be retried as-is; no rebuild.`, timeoutS);
		throw new PipelineDeferral({ code: "land-env", blocked: "BLOCKED:land-env", detail, from: "LANDING" });
	}
	if (provenPass.length === 0) {
		return { kind: "rework", rework: freshGateReworkRecord(ledger, old, verdict, namedFailures, null) };
	}
	const both = failedBoth.length > 0 ? ` ${failedBoth.join("; ")} fail at both.` : "";
	const absent = absentNotes.length > 0 ? ` ${absentNotes.join("; ")}.` : "";
	const unprovenNote = unproven.length > 0 ? ` ${unproven.join("; ")} have no provable parent failure (absent file or no header) and count as passing.` : "";
	return {
		kind: "rework",
		rework: freshGateReworkRecord(ledger, old, verdict, namedFailures, `Parent A/B at ${ledger.parent.slice(0, 12)}: ${provenPass.join("; ")} pass at the clean parent and fail at the candidate, so this is a regression, not load.${both}${absent}${unprovenNote}`),
	};
}

/** How often a waiter rechecks the repo land lease. Short enough that a released lease is taken before the next land starts. */
const LAND_LEASE_POLL_MS = 25;

interface LandLeaseHold {
	path: string;
	owner: { pid: number; start: string };
	waited: boolean;
	waitMs: number;
}

interface LandLeaseRecord {
	pid: number;
	start: string;
	bead: string;
	at: string;
}

function readLandLease(path: string): LandLeaseRecord | null {
	try {
		const value = JSON.parse(readFileSync(path, "utf8")) as Partial<LandLeaseRecord>;
		if (typeof value.pid !== "number" || !Number.isInteger(value.pid) || value.pid <= 0) return null;
		if (typeof value.start !== "string" || value.start === "") return null;
		return { pid: value.pid, start: value.start, bead: typeof value.bead === "string" ? value.bead : "", at: typeof value.at === "string" ? value.at : "" };
	} catch {
		return null;
	}
}

/**
 * Repo-wide single-writer lease for the qualify-to-push window (LANDRACE1, ompkit-odae1).
 * A local git-dir lock, not `omp-kit heavy --lane`: a lane name cannot hold a colon or a repo path,
 * and wrapping `land` in heavy would take a global slot the land gate also needs.
 * One file per repository; the holder is this process's pid and start time.
 */
async function landLeasePath(env: Env, repo: string, timeoutS: number): Promise<string> {
	// Repo-wide, not worktree-wide: a linked worktree has its own git dir but shares the main
	// worktree's common dir, so two lands on different worktrees of one repository take the same
	// lease (LANDRACE1). Ancient gits without --git-common-dir fall back to the absolute git dir.
	const common = await runGit(env, repo, ["rev-parse", "--git-common-dir"], timeoutS);
	const dir = common.rc === 0 && common.stdout.trim() !== ""
		? common
		: await runGit(env, repo, ["rev-parse", "--absolute-git-dir"], timeoutS);
	const raw = dir.stdout.trim();
	const root = raw.startsWith("/") ? raw : join(repo, raw);
	if (dir.rc !== 0 || root === "") {
		throw new PipelineDeferral({ code: "land-lease", blocked: "BLOCKED:land-lease", detail: `land lease refused: git dir of ${repo} is unreadable (rc ${String(dir.rc)})`, from: "LANDING" });
	}
	const home = join(root, "omp-kit");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	return join(home, "land-lease.json");
}

async function acquireLandLease(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<LandLeaseHold> {
	const started = Date.now();
	const me = await incarnation(process.pid);
	if (me === null) {
		throw new PipelineDeferral({ code: "land-lease", blocked: "BLOCKED:land-lease", detail: "land lease refused: this process has no readable start time, so a pid-keyed lease cannot be taken", from: "LANDING" });
	}
	const path = await landLeasePath(env, ledger.repo, timeoutS);
	const deadline = started + Math.max(1, timeoutS) * 1000;
	let waited = false;
	const body = `${JSON.stringify({ pid: me.pid, start: me.start, bead: ledger.bead, at: new Date(started).toISOString() })}\n`;
	while (Date.now() < deadline) {
		try {
			writeFileSync(path, body, { flag: "wx", mode: 0o600 });
			return { path, owner: { pid: me.pid, start: me.start }, waited, waitMs: Date.now() - started };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			waited = true;
			const holder = readLandLease(path);
			if (holder === null) {
				try { unlinkSync(path); } catch { /* the holder released between the read and the unlink */ }
				continue;
			}
			// Same process, other land: wait. Do not treat our own live pid as stale.
			if (holder.pid === me.pid && holder.start === me.start) {
				const pause = Promise.withResolvers<void>();
				setTimeout(pause.resolve, LAND_LEASE_POLL_MS);
				await pause.promise;
				continue;
			}
			if (isDead(await probeIncarnation({ pid: holder.pid, start: holder.start }))) {
				try { unlinkSync(path); } catch { /* another waiter took the stale file */ }
				continue;
			}
			const pause = Promise.withResolvers<void>();
			setTimeout(pause.resolve, LAND_LEASE_POLL_MS);
			await pause.promise;
		}
	}
	throw new PipelineDeferral({ code: "land-lease", blocked: "BLOCKED:land-lease", detail: `land lease for ${ledger.repo} still held after ${String(timeoutS)}s`, from: "LANDING" });
}

function releaseLandLease(hold: LandLeaseHold): void {
	const current = readLandLease(hold.path);
	if (current === null || current.pid !== hold.owner.pid || current.start !== hold.owner.start) return;
	try { unlinkSync(hold.path); } catch { /* a missing file is already released */ }
}

/**
 * The lease was held by another land, so the tip may have moved while we waited. Qualify against that tip
 * before the first land call, so this run lands on its first try instead of losing the race.
 * Null when the tip is already our parent, or when the fetch cannot be read (the land loop handles that refusal).
 * A rework from the align is returned as-is; the lease is released by the caller.
 */
async function alignLandToTip(ledger: PipelineLedger, env: Env, timeoutS: number, ctx: { acceptance: BeadAcceptance; resultDir: string; requireFreshReview: boolean }): Promise<ReparentRework | null> {
	const fetched = await runGit(env, ledger.repo, ["fetch", "origin", "refs/heads/main"], timeoutS);
	if (fetched.rc !== 0) return null;
	const tipRead = await runGit(env, ledger.repo, ["rev-parse", "--verify", "refs/remotes/origin/main"], timeoutS);
	const tip = tipRead.stdout.trim();
	if (tipRead.rc !== 0 || !/^[0-9a-f]{7,64}$/i.test(tip) || tip === ledger.parent) return null;
	event(ledger, `land lease waited; origin/main is ${tip.slice(0, 12)}, qualifying against it before land`);
	return reparentCandidate(ledger, env, timeoutS, ctx);
}

/** Publish only from a driver-owned, untouched checkout, never the builder's working tree. */
async function openCandidatePr(ledger: PipelineLedger, env: Env, timeoutS: number, persist: () => void, candidate: string): Promise<PrCiVerdict> {
	const ovnfs = bin(env, "PIPELINE_OVNFS", "ovnfs"), name = checkoutName(ledger.bead, "pr", ledger.attempt);
	const refuse = (why: string): PipelineRefusal => new PipelineRefusal("BLOCKED:pr-open", `cannot open a pull request for ${candidate}: ${why}`);
	let checkout = ledger.checkouts.find((entry) => entry.name === name);
	if (checkout === undefined) {
		const created = await sh([ovnfs, "new", "--name", name, "--rev", candidate], { cwd: ledger.repo, env, timeoutS, finishCheckoutCreate: { name, role: "pr", run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, seat: ledger.seat, repo: ledger.repo, base: candidate } }); const path = created.stdout.trim().split("\n").pop() ?? "";
		if (created.rc !== 0 || !isAbsolute(path)) throw refuse(`publication checkout failed (rc ${String(created.rc)}): ${created.stderr.slice(0, 200)}`);
		checkout = { name, path, role: "pr" }; ledger.checkouts.push(checkout); persist();
	}
	await awaitCheckoutVisible(ledger, env, checkout.path); if (await wireCheckoutHooks(checkout.path, ledger.repo, env, timeoutS) === "failed") throw refuse(`publication checkout ${checkout.path} could not be wired to the source pre-push gate`);
	try {
		const reviewed = ledger.shas.diff; let publish = candidate, parentMoved: { from: string; to: string } | null = null;
		const parentRead = await runGit(env, checkout.path, ["rev-parse", "--verify", `${candidate}^`], timeoutS), candidateParent = parentRead.rc === 0 ? parentRead.stdout.trim() : "";
		if (candidateParent !== "") {
			const fetched = await runGit(env, ledger.repo, ["fetch", "origin", "refs/heads/main"], timeoutS); const tipRead = fetched.rc === 0 ? await runGit(env, ledger.repo, ["rev-parse", "--verify", "refs/remotes/origin/main"], timeoutS) : null, tip = tipRead?.rc === 0 ? tipRead.stdout.trim() : "";
			if (!/^[0-9a-f]{40,64}$/.test(tip)) throw refuse(`origin/main could not be read (rc ${String(fetched.rc)}): ${fetched.stderr.slice(0, 160)}`);
			if (tip !== candidateParent) {
				const tipRef = "refs/pipeline/pr-open-tip", pulled = await runGit(env, checkout.path, ["fetch", "--no-tags", "--quiet", ledger.repo, `+refs/remotes/origin/main:${tipRef}`], timeoutS), pulledTip = await runGit(env, checkout.path, ["rev-parse", "--verify", tipRef], timeoutS);
				if (pulled.rc !== 0 || pulledTip.rc !== 0) throw refuse(`the new origin/main ${tip.slice(0, 12)} could not be brought into the publication checkout (rc ${String(pulled.rc)}): ${pulled.stderr.slice(0, 160)}`);
				const freshTip = pulledTip.stdout.trim(), atTip = await runGit(env, checkout.path, ["checkout", "--quiet", "--detach", freshTip], timeoutS); if (atTip.rc !== 0) throw refuse(`the publication checkout could not move to the new origin/main (rc ${String(atTip.rc)}): ${atTip.stderr.slice(0, 160)}`);
				const ident = await runGit(env, checkout.path, ["show", "-s", "--format=%cn%x1f%ce", candidate], timeoutS), [committerName, committerEmail] = ident.stdout.trim().split("\x1f"); if (ident.rc !== 0 || !committerName || !committerEmail) throw refuse("the candidate's committer identity could not be read");
				const picked = await runGit(env, checkout.path, ["-c", `user.name=${committerName}`, "-c", `user.email=${committerEmail}`, "-c", "commit.gpgsign=false", "cherry-pick", candidate], timeoutS), conflictDiff = async (): Promise<string> => await bindDiffHash(env, checkout.path, freshTip, candidate, timeoutS).catch(() => "unreadable");
				if (picked.rc !== 0) { await runGit(env, checkout.path, ["cherry-pick", "--abort"], timeoutS); throw new PipelineRefusal("BLOCKED:parent-moved", `cannot open a pull request for ${candidate}: origin/main moved ${candidateParent.slice(0, 12)} -> ${freshTip.slice(0, 12)} and the change conflicts with the new tip; reviewed diff ${reviewed ?? "none"} vs fresh diff ${await conflictDiff()}; nothing was pushed`); }
				const next = (await runGit(env, checkout.path, ["rev-parse", "--verify", "HEAD"], timeoutS)).stdout.trim(), replayed = await bindDiffHash(env, checkout.path, freshTip, next, timeoutS).catch(() => null); if (reviewed === null || replayed !== reviewed) throw new PipelineRefusal("BLOCKED:parent-moved", `cannot open a pull request for ${candidate}: origin/main moved ${candidateParent.slice(0, 12)} -> ${freshTip.slice(0, 12)} and re-parenting changes the reviewed diff (${reviewed ?? "none"} -> ${replayed ?? "unreadable"}); nothing was pushed`);
				const brought = await runGit(env, ledger.repo, ["fetch", "--no-tags", "--quiet", checkout.path, next], timeoutS); if (brought.rc !== 0) throw refuse(`the re-parented commit could not be fetched into ${ledger.repo} (rc ${String(brought.rc)}): ${brought.stderr.slice(0, 160)}`);
				publish = next; parentMoved = { from: candidateParent, to: freshTip };
			}
		}
		const head = await runGit(env, checkout.path, ["rev-parse", "--verify", "HEAD"], timeoutS); if (head.rc !== 0 || head.stdout.trim() !== publish) throw refuse("the publication checkout does not have the exact reviewed HEAD");
		for (const flags of [[], ["--push"]]) {
			const args = ["remote", "get-url", ...flags, "--all", "origin"], source = await runGit(env, ledger.repo, args, timeoutS), copy = await runGit(env, checkout.path, args, timeoutS);
			if (source.rc !== 0 || copy.rc !== 0 || source.stdout !== copy.stdout) throw refuse("the publication checkout does not have the repository's origin");
		}
		// A different candidate gets its own branch, never a force-push or an update that replaces another candidate's CI.
		const slug = `${ledger.bead.slice(0, 24)}-pipeline-${candidate.slice(0, 24)}`;
		const opened = await sh([bin(env, "PIPELINE_KIT", "omp-kit"), "pr", "open", "--bead", ledger.bead, "--slug", slug, "--reviewer", ledger.labels.reviewer, "--json"], { cwd: checkout.path, env: { ...noReplaceEnv(env), AGENT_NAME: ledger.seat }, timeoutS: Math.max(timeoutS, prPushDeadlineSeconds() + 360) });
		if (opened.rc !== 0) throw refuse(landFailureOf(opened).text);
		let data: { sha?: string; digest?: string; pr?: { number?: number; url?: string } } | undefined; try { data = JSON.parse(opened.stdout)?.data; } catch { /* Require a bound acknowledgement below. */ }
		const pr = data?.pr?.number; if (data?.sha !== publish || data?.digest !== reviewed || typeof pr !== "number" || !Number.isSafeInteger(pr) || pr < 1) throw refuse("pr open did not confirm the reviewed commit and diff on a numbered pull request");
		if (publish !== candidate && parentMoved !== null) {
			ledger.parent = parentMoved.to; ledger.shas.candidate = publish; ledger.roles.builder.candidateSha = publish; ledger.roles.reviewer.candidateSha = publish;
			if (ledger.landReviewReady !== undefined) ledger.landReviewReady = { ...ledger.landReviewReady, candidate: publish, base: parentMoved.to }; delete ledger.fragmentKept;
			ledger.reparents.push({ fromParent: parentMoved.from, toParent: parentMoved.to, fromCandidate: candidate, toCandidate: publish, diffSha: reviewed ?? "", at: new Date().toISOString(), outcome: "reparented", reason: null });
			event(ledger, `re-parented ${candidate.slice(0, 12)} onto origin/main ${parentMoved.to.slice(0, 12)} as ${publish.slice(0, 12)}; reviewed diff ${(reviewed ?? "").slice(0, 12)} byte-identical (parent was ${parentMoved.from.slice(0, 12)})`);
		}
		const result: PrCiVerdict = { state: "pending", sha: publish, pr, url: data.pr?.url ?? null, detail: "waiting for hosted checks on the opened pull request", failed: [] }; ledger.prCi = result; persist(); return result;
	} finally { const settled = await settlePipelineCheckout({ name, repo: ledger.repo, env, run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, role: "pr" }); if (settled?.removed === true) ledger.checkouts = ledger.checkouts.filter((entry) => entry !== checkout); }
}

function prCiDetail(ci: PrCiVerdict): string {
	const pr = ci.url ?? (ci.pr !== null && ci.pr > 0 ? `pull request #${String(ci.pr)}` : "pull-request CI");
	return `${pr} for ${ci.sha}: ${ci.failed.length === 0 ? ci.detail : ci.failed.join(", ")}`;
}

function waitForPrCi(ci: PrCiVerdict): never {
	throw new PipelineDeferral({ code: "pr-ci-pending", blocked: "BLOCKED:pr-ci-pending", detail: prCiDetail(ci), from: "LANDING" });
}

/**
 * PRCIWAIT1 (ompkit-l45e6): a pending pull-request CI is re-read, in place, for up to
 * `PIPELINE_PR_CI_WAIT_S` seconds before the run defers. A check suite that turns green
 * inside the wait lands in the same run; a suite still pending past the wait defers as
 * before and the next resume re-reads it. Unset means 1800 s, because the station opens
 * the pull request itself and its first read is therefore always pending; 0 disables
 * the wait (immediate defer, the pre-l45e6 route). Each re-read is several `gh` calls,
 * so they come every `PIPELINE_PR_CI_POLL_S` seconds (default 30), never faster. The
 * wait never authorizes a different commit: every re-read names the same candidate SHA,
 * and the approval binding in qualifyCandidatePr still gates the land.
 */
export const PR_CI_WAIT_DEFAULT_S = 1800;
export const PR_CI_POLL_DEFAULT_S = 30;

/** Only an explicit number turns the wait down; an empty or mistyped value keeps the default rather than silently disabling it. */
export function prCiWaitSeconds(env: Env): number {
	const text = (env["PIPELINE_PR_CI_WAIT_S"] ?? "").trim();
	const raw = text === "" ? PR_CI_WAIT_DEFAULT_S : Number(text);
	if (!Number.isFinite(raw)) return PR_CI_WAIT_DEFAULT_S;
	return raw > 0 ? raw : 0;
}

export function prCiPollSeconds(env: Env): number {
	const raw = Number(env["PIPELINE_PR_CI_POLL_S"] ?? PR_CI_POLL_DEFAULT_S);
	return Number.isFinite(raw) && raw > 0 ? raw : PR_CI_POLL_DEFAULT_S;
}

/** A different pull request heading the candidate replaces the acknowledged one; landing the old acknowledgement would gate the wrong CI. */
function checkPrMismatch(fresh: PrCiVerdict, known: PrCiVerdict | undefined, candidate: string): void {
	if (known?.pr != null && known.pr > 0 && fresh.pr !== null && fresh.pr > 0 && fresh.pr !== known.pr) {
		throw new PipelineRefusal("BLOCKED:pr-mismatch", `pull request #${String(fresh.pr)} replaced #${String(known.pr)} for ${candidate}`);
	}
}

/** Carry the acknowledged pull request across re-reads. GitHub's commit search can lag PR creation, so a read that finds no PR yet keeps the acknowledgement and stays pending instead of reopening. */
function withKnownPr(fresh: PrCiVerdict, known: PrCiVerdict | undefined): PrCiVerdict {
	if (known?.pr == null || known.pr <= 0) return fresh;
	let ci = fresh;
	if (ci.state === "absent" && ci.pr === null) ci = { ...ci, state: "pending", detail: "waiting for GitHub to index the exact pull request" };
	return { ...ci, pr: known.pr, url: ci.url ?? known.url };
}

function readCandidatePrCi(repo: string, sha: string, env: Env): PrCiVerdict {
	// The native reader takes its adapter and scope from the environment. Match the
	// settings passed to native land even for an embedded pipeline with its own env.
	// No await while those process-wide keys are set.
	const keys = ["OMP_KIT_GH", "OMP_KIT_PR_CI_SCOPE"] as const;
	const saved = keys.map((key) => process.env[key]);
	const set = (key: string, value: string | undefined): void => {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	};
	try {
		keys.forEach((key) => set(key, env[key]));
		return prCiForCommit(repo, sha);
	} finally {
		keys.forEach((key, index) => set(key, saved[index]));
	}
}

async function qualifyCandidatePr(ledger: PipelineLedger, env: Env, timeoutS: number, persist: () => void): Promise<PrCiVerdict | null> {
	const candidate = ledger.shas.candidate ?? "";
	let ci = readCandidatePrCi(ledger.repo, candidate, env);
	let known = ledger.prCi?.sha === candidate ? ledger.prCi : undefined;
	if (ci.state === "not-applicable" && known === undefined) return null;
	const review = ledger.landReviewReady;
	if (ledger.roles.reviewer.outcome !== "APPROVE" || ledger.roles.reviewer.candidateSha !== candidate ||
		review?.candidate !== candidate || review.base !== ledger.parent || review.diffSha256 !== ledger.shas.diff || review.attempt !== ledger.attempt) {
		throw new PipelineRefusal("BLOCKED:pr-review-stale", `pull-request landing needs an independent approval bound to ${candidate} on ${ledger.parent}`);
	}
	// PIPECFS1: a repo recording an absent-PR-CI decision never opens a PR for
	// an uncarried commit; it needs a local-CI PASS for the exact candidate.
	if (ci.pr === null) {
		const local = await recordLocalCiEvidence({ repo: ledger.repo, bead: ledger.bead, attempt: ledger.attempt, candidate, env, timeoutS, run: sh });
		if (local.kind === "checkout-failed") throw new PipelineRefusal("BLOCKED:pr-ci-unavailable", local.why);
		const gate = absentPrCiStatus(ledger.repo, candidate);
		if (gate.kind === "ready") {
			event(ledger, `absent-PR-CI ${gate.decision}: landing ${candidate.slice(0, 12)} without hosted pull-request CI on a recorded local-CI PASS`);
			ledger.prCi = { state: "absent", sha: candidate, pr: null, url: null, detail: `absent-PR-CI ${gate.decision}: no pull request carries ${candidate.slice(0, 12)}; local-CI PASS recorded`, failed: [] };
			persist();
			return null;
		}
		if (gate.kind === "missing") throw new PipelineRefusal("BLOCKED:pr-ci-unavailable", gate.why);
	}
	if (ci.state === "absent" && ci.pr === null && known?.pr == null) {
		known = await openCandidatePr(ledger, env, timeoutS, persist, candidate);
		ci = readCandidatePrCi(ledger.repo, known.sha, env);
	}
	checkPrMismatch(ci, known, candidate);
	ci = withKnownPr(ci, known);
	ledger.prCi = ci;
	if (ci.state === "red") throw new PipelineRefusal("PARKED:pr-ci-red", prCiDetail(ci));
	// A pending read with no pull request (a declared workflow missing on main) cannot settle by waiting.
	const waitS = ci.pr === null && (known?.pr == null || known.pr <= 0) ? 0 : prCiWaitSeconds(env);
	// PRCIWAIT1: a pending read is re-read inside the wait. An unavailable read of a known pull
	// request (transient gh failure, rate limit, or an unindexed pull request) is retried a bounded
	// number of times with backoff inside the same deadline; a read that becomes pending keeps
	// waiting there and defers as pr-ci-pending at the deadline. Structural unavailability is not retried.
	if (waitS > 0 && (ci.state === "pending" || retryableUnavailablePrCi(ci, known))) {
		const pollMs = prCiPollSeconds(env) * 1000;
		const deadline = Date.now() + waitS * 1000;
		let delayMs = pollMs;
		let unavailableRetries = 0;
		while (Date.now() < deadline && (ci.state === "pending" || retryableUnavailablePrCi(ci, known))) {
			if (ci.state === "unavailable") {
				if (unavailableRetries >= PR_CI_UNAVAILABLE_RETRIES) break;
				unavailableRetries++;
			}
			const tick = Promise.withResolvers<void>();
			setTimeout(tick.resolve, Math.max(1, Math.min(delayMs, deadline - Date.now())));
			await tick.promise;
			const fresh = readCandidatePrCi(ledger.repo, known?.sha ?? candidate, env);
			checkPrMismatch(fresh, known, candidate);
			ci = withKnownPr(fresh, known);
			if (ci.state === "unavailable") delayMs *= 2;
		}
		ledger.prCi = ci;
		if (ci.state === "red") throw new PipelineRefusal("PARKED:pr-ci-red", prCiDetail(ci));
		if (ci.state === "green") event(ledger, `pull-request CI settled inside the ${String(waitS)}s wait; landing ${candidate.slice(0, 12)} in this run`);
	}
	if (ci.state === "pending") waitForPrCi(ci);
	if (ci.state !== "green" || ci.pr === null || ci.pr < 1) throw new PipelineRefusal("BLOCKED:pr-ci-unavailable", prCiDetail(ci));
	persist();
	return ci;
}
/**
 * Land the candidate. Returns null once it is landed; returns the rework when
 * the reviewed change must go back to a builder: origin/main moved and it cannot
 * be re-parented onto the new tip with its bytes unchanged, or land's fresh gate
 * went RED on it (the caller sends the bead back to a builder).
 */
async function landStation(ledger: PipelineLedger, env: Env, timeoutS: number, ctx: { acceptance: BeadAcceptance; resultDir: string; persist: () => void }): Promise<ReparentRework | null> {
	ledger.state = "LANDING";
	let highRisk = false;
	// GATEAPPROVE1: the second approval binds candidate and parent. A clean
	// lease-align re-parent updates these; land's published receipt-bound
	// clean re-parent is accepted by cleanMergeQueueReparent before close.
	let approvedCandidate: string | null = null;
	let approvedParent: string | null = null;
	const refuseStaleSecondApproval = (): void => {
		if (!highRisk || approvedCandidate === null || approvedParent === null) return;
		if (ledger.shas.candidate !== approvedCandidate || ledger.parent !== approvedParent) {
			throw new PipelineRefusal("SECOND_REVIEW_STALE", `origin/main moved after the second review approved ${(approvedCandidate ?? "").slice(0, 12)} on parent ${(approvedParent ?? "").slice(0, 12)}; the approval binds that commit only, so the re-parented commit needs a new review: now candidate ${(ledger.shas.candidate ?? "").slice(0, 12)} on parent ${ledger.parent.slice(0, 12)}`);
		}
	};
	// GATEAPPROVE1: a HIGH-risk bead (gate, test or authority paths) needs a
	// second, fresh non-author APPROVE before it can publish. Checked before the
	// lease so a refused land holds nothing, and never parked: a park would strand
	// the bead for good, because every PARKED:* is terminal and serve never resumes it.
	{
		// ompkit-6ydb2: a resumed LANDING ledger has no live builder checkout; the
		// candidate is already in the repo, so the repo reads the same diff.
		const checkout = ledger.checkouts.find((entry) => entry.role === "builder");
		const candidate = ledger.shas.candidate ?? "";
		const diffCwd = checkout !== undefined && existsSync(checkout.path) ? checkout.path : ledger.repo;
		const names = candidate === "" ? { rc: 0, stdout: "", stderr: "" } : await runGit(env, diffCwd, ["diff", "--name-only", "--no-renames", ledger.parent, candidate, "--"], timeoutS);
		if (names.rc !== 0) throw new PipelineRefusal("CANDIDATE_DIFF_UNREADABLE", `changed paths for ${candidate || ledger.parent} could not be read before the second-review check`);
		const changed = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
		const configPath = join(ledger.repo, "config", "high-risk-paths.toml");
		// The list is read only when present: a fixture repo or a repo with no
		// gate files legitimately has none, and a runtime refusal here would block
		// every land in those repos (measured: 9 land tests). The "list was deleted"
		// case is caught by the committed check instead, not by guessing at runtime.
		if (existsSync(configPath)) {
			const { gates, authority } = highRiskPatterns(readFileSync(configPath, "utf8"));
			const high = classifyPaths([...gates, ...authority], changed);
			if (high.hit) { highRisk = true;
				const baseChain = ledger.secondReview ?? secondReviewChain({ mode: "off", flag: false, reviewedBy: null, checkedBy: null });
				const { opened, supplied } = openSecondReviewPlan(baseChain, { envLabel: env["PIPELINE_SECOND_REVIEWER"] ?? null, now: new Date().toISOString(), reviewer: ledger.labels.reviewer, candidate, highPaths: high.matched, seat: ledger.seat, bead: ledger.bead, labels: ledger.labels });
				ledger.secondReview = opened; // Record the supplied label before acceptSecondReview validates it.
				// A recorded approval that still binds this candidate is
				// re-validated without a new spawn; any other state spawns one
				// fresh second review below, never reusing an old verdict.
				const recorded: { secondReview: SecondReviewChain } = JSON.parse(opened);
				const approval = recorded.secondReview.approval ?? null;
				if (approval !== null && approval.sha.toLowerCase() === candidate.toLowerCase() && candidate !== "") {
					ledger.secondReview = acceptSecondReview(opened, {
						reviewedBy: approval.by,
						builder: ledger.labels.builder,
						firstReviewer: ledger.labels.reviewer,
						seat: ledger.seat,
						session: approval.session,
						builderSession: claimedRoleSession(ctx.resultDir, ledger.bead, "builder"),
						reviewerSession: claimedRoleSession(ctx.resultDir, ledger.bead, "reviewer"),
						candidateSha: candidate,
						approvedSha: approval.sha,
						model: approval.model,
					});
				} else { acceptSecondReview(opened, { reviewedBy: supplied, builder: ledger.labels.builder, firstReviewer: ledger.labels.reviewer, seat: ledger.seat });
					let diffHash = ledger.shas.diff ?? "";
					if (diffHash === "" && candidate !== "") {
						diffHash = await bindDiffHash(env, diffCwd, ledger.parent, candidate, timeoutS);
						ledger.shas.diff = diffHash;
					}
					// A failed or timed-out spawn defers the land alone (never a
					// close, never a park): the detail names the spawn attempt.
					// A second REWORK defers the same way; identity and tamper
					// refusals propagate, so a forged record never retries.
					const secondLabel = secondReviewerLabel(ledger);
					try {
						ledger.secondReview = await secondReviewerStation(ledger, env, opened, {
							timeoutS, resultDir: ctx.resultDir, acceptance: ctx.acceptance,
							candidate, diffHash, checkoutPath: diffCwd, changed,
						});
					} catch (error) {
						if (error instanceof PipelineDeferral) throw error;
						if (error instanceof PipelineRefusal && (error.code === "ROLE_TIMEOUT" || error.code === "ROLE_FAILED" || error.code === "ROLE_NO_RESULT" || error.code === "SECOND_REVIEW_NO_MODEL" || error.code === "PROVIDER_REFUSAL")) {
							const kind = error.code === "ROLE_TIMEOUT" ? "timeout" : "spawn";
							throw new PipelineDeferral({ code: `second-review:${kind}`, blocked: `BLOCKED:second-review-${kind}`, detail: `second reviewer spawn (${secondLabel}) attempt ${String(ledger.attempt)} failed: ${error.code} ${error.message.slice(0, 200)}; retrying the land alone`, from: "LANDING" });
						}
						if (error instanceof PipelineRefusal && error.code === "SECOND_REVIEW_NOT_APPROVED") {
							throw new PipelineDeferral({ code: "second-review:rework", blocked: "BLOCKED:second-review-rework", detail: `second reviewer (${secondLabel}) attempt ${String(ledger.attempt)} did not APPROVE: ${error.message.slice(0, 240)}; retrying the land alone`, from: "LANDING" });
						}
						throw error;
					}
				}
				ledger.secondReviewProvider = `reviewer:${secondReviewerLabel(ledger)}`;
				approvedCandidate = candidate;
				approvedParent = ledger.parent;
			}
		}
	}
	// Hosted CI waits outside the repository-wide publication lease.
	const prCi = await qualifyCandidatePr(ledger, env, timeoutS, ctx.persist);
	const reparentContext = { acceptance: ctx.acceptance, resultDir: ctx.resultDir, requireFreshReview: prCi !== null };
	const hold = await acquireLandLease(ledger, env, timeoutS);
	ledger.landTiming = { waitMs: hold.waitMs, qualifyMs: 0 };
	event(ledger, `land lease acquired after ${String(hold.waitMs)}ms (${hold.waited ? "waited" : "uncontended"})`);
	try {
	if (hold.waited) {
		const aligned = await alignLandToTip(ledger, env, timeoutS, reparentContext);
		if (aligned !== null) return aligned;
		// alignLandToTip returns null after a clean re-parent only, where reparentCandidate proved the
		// reviewed diff byte-identical and replayed acceptance green; carry the second approval to that
		// re-parented patch-id. Any other candidate change stays stale below.
		if (highRisk && approvedCandidate !== null && ledger.shas.candidate !== null && ledger.shas.candidate !== approvedCandidate) {
			approvedCandidate = ledger.shas.candidate;
			approvedParent = ledger.parent;
			event(ledger, `lease align cleanly re-parented the approved candidate to ${approvedCandidate.slice(0, 12)}; carrying the second approval`);
		}
		refuseStaleSecondApproval();
	}
		const kit = bin(env, "PIPELINE_KIT", "omp-kit");
		let reparents = 0;
		for (;;) {
			// The loop's own re-parent swaps the candidate in place; refuse
			// before any land call on bytes the second review never bound.
			refuseStaleSecondApproval();
			const candidate = ledger.shas.candidate ?? "";
			// The driver runs as the seat process (AGENT_NAME = the seat), which is the
			// author of record for its background agents. It never passes another
			// actor's identity: no --actor flag, seat env only.
			const qualifyStart = Date.now();
			// PIPECFS1: replay the bootstrap exception the qualify granted: the
			// native land records the reading plus the decision in its ledger.
			// A not-applicable repo (no GitHub remote) lands with no flag.
			if (prCi === null) await recordLocalCiEvidence({ repo: ledger.repo, bead: ledger.bead, attempt: ledger.attempt, candidate, env, timeoutS, run: sh });
			const absent = prCi === null ? absentPrCiStatus(ledger.repo, candidate) : { kind: "no-policy" as const };
			const absentDecision = absent.kind === "ready" ? absent.decision : null;
			const queue = await queueRouteFor(ledger.parent, candidate, ledger.repo, timeoutS, (cwd, args, t) => runGit(env, cwd, args, t));
			const land = await sh(landArgvFor(kit, candidate, absentDecision, queue), {
				cwd: ledger.repo,
				env: { ...env, AGENT_NAME: ledger.seat, [PIPELINE_LAND_ENV]: "1" },
				timeoutS,
			});
			const prior: { waitMs: number; qualifyMs: number } = ledger.landTiming ?? { waitMs: hold.waitMs, qualifyMs: 0 };
			const finishedAt = Date.now();
			ledger.landTiming = { waitMs: prior.waitMs, qualifyMs: prior.qualifyMs + (finishedAt - qualifyStart) };
			if (land.rc === 0) {
				let landed = "";
				let parsedEnvelope: unknown = null;
				try {
					parsedEnvelope = JSON.parse(land.stdout);
					const envelope = parsedEnvelope as { data?: { pushed_sha?: string; candidate_sha?: string } };
					const observation = observeNativeLandPublication(envelope, ledger.landReviewReady, {
						rc: land.rc, observedAt: new Date(finishedAt).toISOString(), candidate, base: ledger.parent,
						diffSha256: ledger.shas.diff ?? "", attempt: ledger.attempt, highRisk, priorRefusal: ledger.landHadRefusal === true,
					});
					if (observation !== null) ledger.landObservation = observation;
					landed = envelope.data?.pushed_sha ?? (prCi === null ? envelope.data?.candidate_sha : undefined) ?? "";
				} catch {
					landed = "";
				}
				let reparented: CleanReparentProof | null = null;
				if (prCi !== null && landed.toLowerCase() !== prCi.sha.toLowerCase()) {
					reparented = cleanMergeQueueReparent(parsedEnvelope, prCi.sha, landed, ledger.shas.diff ?? "");
					if (reparented === null) {
						throw new PipelineRefusal("BLOCKED:pr-land-unverified", `${prCiDetail(prCi)}; land did not confirm publication of that exact commit and reported no clean re-parent (reported ${landed || "no pushed SHA"})`);
					}
				}
				if (!/^[0-9a-f]{7,64}$/i.test(landed)) {
					const rev = await runGit(env, ledger.repo, ["rev-parse", "--verify", "refs/remotes/origin/main"], timeoutS);
					landed = rev.rc === 0 ? rev.stdout.trim() : "";
				}
				if (!/^[0-9a-f]{7,64}$/i.test(landed)) {
					throw new PipelineRefusal("LAND_SHA_UNKNOWN", "land exited 0 but named no landed SHA and origin/main is unreadable");
				}
				// GATEAPPROVE1: a clean receipt-bound re-parent carries the
				// second approval to the published patch-id; any other published
				// SHA refuses stale here. The publication stays recorded when
				// refused: the commit exists, it needs a new review.
				if (highRisk && approvedCandidate !== null && landed.toLowerCase() !== approvedCandidate.toLowerCase()) {
					reparented = cleanMergeQueueReparent(parsedEnvelope, approvedCandidate, landed, ledger.shas.diff ?? "");
					if (reparented === null) {
						ledger.shas.landed = landed;
						event(ledger, `published ${landed.slice(0, 12)} is not the approved candidate ${approvedCandidate.slice(0, 12)} and has no clean re-parent proof; refusing stale`);
						throw new PipelineRefusal("SECOND_REVIEW_STALE", `land published ${landed.slice(0, 12)} but the second review approved ${approvedCandidate.slice(0, 12)} on parent ${(approvedParent ?? "").slice(0, 12)} and land reported no receipt-bound clean re-parent; the published commit needs a new review`);
					}
					event(ledger, `published ${landed.slice(0, 12)} is a receipt-bound clean re-parent of approved ${approvedCandidate.slice(0, 12)}; carrying the second approval to the published patch-id`);
				}
				ledger.shas.landed = landed;
				if (typeof parsedEnvelope === "object" && parsedEnvelope !== null && "data" in parsedEnvelope && typeof parsedEnvelope.data === "object" && parsedEnvelope.data !== null && !Array.isArray(parsedEnvelope.data)) {
					const receipt = reparentReceiptSummary(parsedEnvelope.data as Record<string, unknown>);
					if (receipt !== null) ledger.landReparent = receipt;
				}
				event(ledger, reparented === null
					? `landed ${landed} (exact parent ${candidate})`
					: `landed ${landed} (clean merge-queue re-parent of approved ${candidate} on ${reparented.base}; range-diff IDENTICAL)`);
				return null;
			}
			ledger.landHadRefusal = true;
			const { text: refusal, code, refLocked } = landFailureOf(land);
			if (land.rc !== null && land.rc < 0 && terminationSignalReceived() !== null) {
				const station = INTERRUPTED.landing;
				throw new PipelineDeferral({ code: `${station.code}-interrupted`, blocked: `BLOCKED:land-${land.rc}`, detail: `land interrupted by signal (rc ${String(land.rc)}): ${refusal}`, from: station.from });
			}
			if (code === "LAND_QUEUE_DIFF_CHANGED" || code === "LAND_QUEUE_INHERITED_TRUNK_CHANGE") {
				throw new PipelineRefusal(code === "LAND_QUEUE_DIFF_CHANGED" ? "BLOCKED:land-queue-diff-changed" : "BLOCKED:land-queue-inherited-trunk-change", `land queue refused (rc ${String(land.rc)}): ${refusal}`);
			}
			// Native land rechecks CI at publication; its later refusal wins over our earlier reading.
			if (prCi !== null && (code === "LAND_PR_CI_RED" || code === "LAND_PR_CI_PENDING" || code === "LAND_PR_CI_UNAVAILABLE")) {
				const state = code === "LAND_PR_CI_RED" ? "red" : code === "LAND_PR_CI_PENDING" ? "pending" : "unavailable";
				const current = { ...prCi, state, detail: refusal } satisfies PrCiVerdict;
				ledger.prCi = current;
				if (state === "red") throw new PipelineRefusal("PARKED:pr-ci-red", prCiDetail(current));
				if (state === "pending") waitForPrCi(current);
				throw new PipelineRefusal("BLOCKED:pr-ci-unavailable", prCiDetail(current));
			}
			const upper = `${land.stdout}\n${land.stderr}`.toUpperCase();
			// Waits that clear by themselves defer (DEFERRED:land-*) and are retried at the land alone; past PIPELINE_DEFER_MAX_TICKS they end as the old BLOCKED:land-<rc>.
			const exhausted: PipelineState = `BLOCKED:land-${land.rc ?? "unknown"}`;
			const waitFor = (code: string, detail: string, blocked: PipelineState = exhausted): PipelineDeferral => new PipelineDeferral({ code, blocked, detail, from: "LANDING" });
			// A gate that exited 75 on a busy machine never judged the commit.
			if (/LAND_GATE_TEMPFAIL/.test(upper)) throw waitFor("land-gate-tempfail", `land refused (rc ${String(land.rc)}): ${refusal}`);
			// Both the kit CAS lease and Git's per-ref lock can block publication without judging the change.
			if (refLocked || /LAND_PUBLICATION_REFUSED[^]*CONVERGE_BUSY/.test(upper)) throw waitFor("land-converge-busy", `land refused (rc ${String(land.rc)}): ${refusal}`);
			// GATEUNJUDGED1 (ompkit-loosx): the gate exited non-zero without naming a failing test, so nothing was
			// judged. The candidate is retried as-is and the bead's rework budget is never charged for it: three such
			// refusals on 2026-12-09 burned the last rework of candidates that reran GREEN on the same commit.
			// PIPEUNQ1 (ompkit-tp1a2): the load wave failed above the qualification ceiling, which is a
			// verdict about the host, not the commit. Defer on the same three-tick budget the unjudged cause
			// uses, so the pipeline never charges a builder for a saturated machine.
			if (/LAND_FRESH_GATE_UNQUALIFIED|FRESH-GATE: UNQUALIFIED\b/.test(upper)) {
				throw new PipelineDeferral({
					code: "land-fresh-gate-unqualified",
					blocked: "BLOCKED:land-fresh-gate-unqualified",
					detail: `land refused without a qualification (rc ${String(land.rc)}): ${refusal}`,
					from: "LANDING",
					maxTicks: UNJUDGED_MAX_TICKS,
				});
			}
			if (/LAND_FRESH_GATE_UNJUDGED|FRESH-GATE: UNJUDGED\b/.test(upper)) {
				throw new PipelineDeferral({
					code: "land-fresh-gate-unjudged",
					blocked: "BLOCKED:land-fresh-gate-unjudged",
					detail: `land refused without a judged verdict (rc ${String(land.rc)}): ${refusal}`,
					from: "LANDING",
					maxTicks: UNJUDGED_MAX_TICKS,
				});
			}
			// LANDPUBENV1 (ompkit-h2nju): a member refusal carrying a seat/Board identity code is a host condition: retry, not rework.
			const memberRefusal = /refused by ([A-Za-z0-9_.-]+)(?:: ([A-Z][A-Z0-9_]{2,}))?/.exec(refusal);
			if (memberRefusal !== null && /^(?:AGENT_NAME_REQUIRED|BOARD_[A-Z_]+|IDENTITY_[A-Z_]+|BR_SHIM_[A-Z_]+|TRACKER_[A-Z_]+|RESERVATION_[A-Z_]+)$/.test(memberRefusal[2] ?? "")) throw waitFor("land-gate-member-refused", `land gate refused at ${memberRefusal[1]} (rc ${String(land.rc)}): ${refusal}`, "BLOCKED:land-gate-member-refused");
			// land's publication gate refused the exact candidate because scripts/fresh-gate.sh went RED: LANDAB1 classifies the RED (rerun + parent A/B) before any builder is called. A gate refused heavy admission never judged the commit; that stays terminal.
			if (/LAND_PUBLICATION_REFUSED[^]*scripts\/fresh-gate\.sh: (?:FRESH-GATE: )?RED\b/.test(refusal) && !/heavy refused admission/i.test(refusal)) {
				const fate = await freshGateRework(ledger, env, timeoutS, refusal, loadLine(env));
				if (fate.kind === "retry") continue;
				return fate.rework;
			}
			if (/RED MAIN|ANDON|RELEASE VERDICT|MAIN-ROLE|LAND_MAIN|REDMAIN/.test(upper)) {
				throw waitFor("land-red-main", `land refused on red main / andon (rc ${String(land.rc)}): ${refusal}`, "BLOCKED:land-red-main");
			}
			if (/LAND_EXACT_PARENT_REBASE_RETEST_UNRUN/.test(upper)) {
				throw waitFor("land-retest-unrun", `land could not run the selected-test re-test for the re-parented tree (rc ${String(land.rc)}): ${refusal}`, "BLOCKED:land-retest-unrun");
			}
			if (/LAND_EXACT_PARENT_REBASE_RETEST_FAILED/.test(upper)) {
				if (reparents >= MAX_REPARENTS) {
					throw new PipelineRefusal("BLOCKED:parent-moved", `the re-parented tree's selected tests stayed red after ${String(MAX_REPARENTS)} attempts: ${refusal}`);
				}
				const back = await reparentCandidate(ledger, env, timeoutS, { ...reparentContext, forceRework: `the re-parented tree's selected tests failed: ${refusal}` });
				if (back !== null) return back;
				reparents += 1;
				continue;
			}
			// LAND_EXACT_PARENT_CHANGED while the fetched tip is already the candidate parent is not a reservation and not a re-parent: record DEFERRED:land-parent. A tip that actually moved still re-parents. Matched before the reservation class, so a refusal that also names a reservation never wins.
			// LANDREBASE1 (ompkit-t5bco): land itself now re-parents an identical diff and retries, so the only
			// notes it sends here are the ones where that re-parent was refused — a conflict or a changed patch.
			// Those are the same parent-moved disposition this branch already gives a NOT_TIP land: the bead goes
			// back to a builder on the new tip, and never blocks as an unknown land rc.
			if (/EXACT_PARENT_NOT_TIP|EXACT_PARENT_CHANGED|EXACT_PARENT_REBASE_CONFLICT|QUEUE_REBASE_CONFLICT|EXACT_PARENT_REBASE_CHANGED|EXACT_PARENT_REBASED_NEEDS_REVIEW|PARENT MOVED|PARENT-MOVED|NOT_TIP/.test(upper)) {
				if (/LAND_EXACT_PARENT_CHANGED/.test(upper)) {
					const fetched = await runGit(env, ledger.repo, ["fetch", "origin", "refs/heads/main"], timeoutS);
					const tipRead = fetched.rc === 0 ? await runGit(env, ledger.repo, ["rev-parse", "--verify", "refs/remotes/origin/main"], timeoutS) : null;
					const tip = tipRead?.stdout.trim() ?? "";
					if (tipRead !== null && tipRead.rc === 0 && tip === ledger.parent) {
						throw waitFor("land-parent", `land refused LAND_EXACT_PARENT_CHANGED while the candidate parent is already origin/main ${tip.slice(0, 12)}; retrying the land, not recording a reservation: ${refusal}`, "BLOCKED:land-parent");
					}
				}
				if (reparents >= MAX_REPARENTS) {
					throw new PipelineRefusal("BLOCKED:parent-moved", `land refused: origin/main moved again after each of ${String(MAX_REPARENTS)} re-parents; rebuild on the new tip: ${refusal}`);
				}
				const back = await reparentCandidate(ledger, env, timeoutS, reparentContext);
				if (back !== null) return back;
				reparents += 1;
				continue;
			}
			// The Board could not be read: land never admits on a stale snapshot, and the Board answers again within minutes. The reviewed candidate is kept.
			if (/BOARD_UNREACHABLE|BOARD_UNAVAILABLE/.test(upper)) throw waitFor("board-unavailable", `land refused (rc ${String(land.rc)}): ${refusal}`);
			if (/RESERVATION|RESERVED_BY|CONFLICT/.test(upper)) {
				throw waitFor("land-reservation", `land refused on reservation conflict (rc ${String(land.rc)}): ${refusal}`, "BLOCKED:land-reservation");
			}
			throw new PipelineRefusal(`BLOCKED:land-${land.rc ?? "unknown"}`, `land refused (rc ${String(land.rc)}): ${refusal}`);
		}
	} finally {
		releaseLandLease(hold);
	}
}
/**
 * Parent moved: re-parent the reviewed commit onto the new origin/main tip
 * without touching a working tree (`git merge-tree --write-tree` plus
 * `git commit-tree`, keeping the candidate's author, committer and message).
 * The reviewed change is unchanged only when the full-index diff of the new
 * commit against the new tip hashes to the diff the reviewer approved; then
 * the new commit becomes the builder checkout's HEAD, reaches the canonical
 * repository that land runs in, is replayed green, and the land is retried
 * on it (null). A conflict, or a diff whose bytes differ, is not blocked: it
 * returns a rework, because a new diff needs a new build and a new review.
 * BLOCKED:parent-moved is for the machinery failing (no checkout, fetch, tip
 * or merge), never for the change itself.
 */
export async function reparentCandidate(ledger: PipelineLedger, env: Env, timeoutS: number, ctx: { acceptance: BeadAcceptance; resultDir?: string; requireFreshReview?: boolean; forceRework?: string }): Promise<ReparentRework | null> {
	const blocked = (why: string): PipelineRefusal => new PipelineRefusal("BLOCKED:parent-moved", `land refused: parent moved and ${why}; rebuild on the new tip`);
	const checkout = ledger.checkouts.find((entry) => entry.role === "builder");
	const old = ledger.shas.candidate;
	const reviewed = ledger.shas.diff;
	if (checkout === undefined || old === null || reviewed === null) throw blocked("there is no builder checkout or reviewed candidate to re-parent");
	// A resume after a close finds the builder checkout removed; a re-parent needs a writable checkout, so it refuses by name instead of spawning git in a missing directory.
	if (!existsSync(checkout.path)) throw blocked(`the builder checkout ${checkout.path} is gone (custody released it)`);
	const fetched = await runGit(env, ledger.repo, ["fetch", "origin", "refs/heads/main"], timeoutS);
	if (fetched.rc !== 0) throw blocked(`origin/main could not be fetched (rc ${String(fetched.rc)})`);
	const tipRead = await runGit(env, ledger.repo, ["rev-parse", "--verify", "refs/remotes/origin/main"], timeoutS);
	const newBase = tipRead.stdout.trim();
	if (tipRead.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(newBase)) throw blocked("origin/main is unreadable");
	if (newBase === ledger.parent) throw blocked(`the candidate's parent already is origin/main ${newBase.slice(0, 12)}`);
	const tipRef = "refs/pipeline/reparent-tip";
	const pulled = await runGit(env, checkout.path, ["fetch", "--no-tags", "--quiet", ledger.repo, `+refs/remotes/origin/main:${tipRef}`], timeoutS);
	const pulledTip = await runGit(env, checkout.path, ["rev-parse", "--verify", tipRef], timeoutS);
	if (pulled.rc !== 0 || pulledTip.rc !== 0) throw blocked(`the new tip could not be brought into the builder checkout (rc ${String(pulled.rc)}): ${pulled.stderr.slice(0, 160)}`);
	const tip = pulledTip.stdout.trim();
	const fromParent = ledger.parent;
	const sendBack = (why: string, toCandidate: string | null): ReparentRework => {
		const reason = `origin/main moved ${fromParent.slice(0, 12)} -> ${tip.slice(0, 12)} while your commit ${old.slice(0, 12)} was in review, and ${why}. Rebuild the same change as exactly one commit whose parent is ${tip}: the tip is in your checkout as ${tipRef} (git rebase --onto ${tip} ${fromParent} HEAD, resolve any conflicts), then report that commit.`;
		ledger.reparents.push({ fromParent, toParent: tip, fromCandidate: old, toCandidate, diffSha: reviewed, at: new Date().toISOString(), outcome: "rework", reason });
		event(ledger, `re-parent of ${old} onto origin/main ${tip} needs a rework: ${why}`);
		return { reworkReason: reason, tip, kind: "parent-moved" };
	};
	if (ctx.forceRework !== undefined) return sendBack(ctx.forceRework, null);
	if (ctx.requireFreshReview === true) return sendBack("the new commit needs its own review and pull-request CI", null);
	const merged = await runGit(env, checkout.path, ["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${fromParent}`, tip, old], timeoutS);
	const mergedLines = merged.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
	if (merged.rc === 1) return sendBack(`it conflicts with the new tip${mergedLines.length > 1 ? ` (${mergedLines.slice(1).join(", ").slice(0, 120)})` : ""}`, null);
	const tree = mergedLines[0] ?? "";
	if (merged.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) throw blocked(`the merge with the new tip could not be computed (rc ${String(merged.rc)}): ${merged.stderr.slice(0, 160)}`);
	// PIPELINEEMPTYREPARENT1 (ompkit-88l5o): the same change reached origin/main while the candidate was in review, so the
	// merged tree equals the tip tree (empty delta). The reviewed change is already published: record it, point at the
	// verify route and end the run instead of charging a rework that rebuilds bytes main already has.
	const tipTree = await runGit(env, checkout.path, ["rev-parse", "--verify", `${tip}^{tree}`], timeoutS);
	if (tipTree.rc === 0 && tipTree.stdout.trim() === tree) {
		const verifyRoute = `omp-kit verify ${ledger.bead} --export ${tip}`;
		const reason = `the reviewed change is already in origin/main ${tip}: the re-parented tree equals the tip tree (empty delta), so nothing needs rebuilding; close the bead with: ${verifyRoute}`;
		ledger.reparents.push({ fromParent, toParent: tip, fromCandidate: old, toCandidate: tip, diffSha: reviewed, at: new Date().toISOString(), outcome: "already-published", reason });
		ledger.parent = tip;
		ledger.shas.candidate = tip;
		event(ledger, `re-parent of ${old} onto origin/main ${tip}: the reviewed change is already published (empty delta); verify with ${verifyRoute}`);
		return { reworkReason: reason, tip, kind: "already-published" };
	}
	const meta = await runGit(env, checkout.path, ["show", "-s", "--format=%an%x1f%ae%x1f%aD%x1f%cn%x1f%ce%x1f%B", old], timeoutS);
	const [authorName, authorEmail, authorDate, committerName, committerEmail, ...rest] = meta.stdout.split("\x1f");
	const message = rest.join("\x1f").trimEnd();
	if (meta.rc !== 0 || authorName === undefined || authorEmail === undefined || authorDate === undefined || committerName === undefined || committerEmail === undefined || message === "") {
		throw blocked("the candidate commit's identity and message could not be read");
	}
	const made = await sh([bin(env, "PIPELINE_GIT", "git"), "commit-tree", tree, "-p", tip, "-m", message], {
		cwd: checkout.path,
		env: { ...noReplaceEnv(env), GIT_AUTHOR_NAME: authorName, GIT_AUTHOR_EMAIL: authorEmail, GIT_AUTHOR_DATE: authorDate, GIT_COMMITTER_NAME: committerName, GIT_COMMITTER_EMAIL: committerEmail },
		timeoutS,
	});
	const next = made.stdout.trim();
	if (made.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(next)) throw blocked(`the re-parented commit could not be created (rc ${String(made.rc)}): ${made.stderr.slice(0, 160)}`);
	const diff = await runGit(env, checkout.path, ["diff", "--full-index", "--binary", tip, next, "--"], timeoutS);
	if (diff.rc !== 0) throw blocked("the re-parented diff could not be read");
	const nextDiff = sha256Hex(diff.stdout);
	if (nextDiff !== reviewed) return sendBack(`re-parenting it merges cleanly but changes the reviewed diff (${reviewed.slice(0, 12)} -> ${nextDiff.slice(0, 12)}), so it needs a new review`, next);
	// Make the new commit the builder checkout's HEAD: that is how a candidate becomes visible to the other checkouts through the `ovnfs/<name>` remote.
	const moved = await runGit(env, checkout.path, ["checkout", "--quiet", "--detach", next], timeoutS);
	if (moved.rc !== 0) throw blocked(`the builder checkout could not move to the re-parented commit (rc ${String(moved.rc)}): ${moved.stderr.slice(0, 160)}`);
	// The re-parented commit is in the builder checkout only. The replay below fetches it into the canonical repo (bringCandidateIntoRepo); fetching it here first keeps a fetch failure a parent-moved refusal.
	const brought = await runGit(env, ledger.repo, ["fetch", "--no-tags", "--quiet", checkout.path, next], timeoutS);
	if (brought.rc !== 0) throw blocked(`the re-parented commit could not be fetched into ${ledger.repo} (rc ${String(brought.rc)}): ${brought.stderr.slice(0, 160)}`);
	ledger.reparents.push({ fromParent, toParent: tip, fromCandidate: old, toCandidate: next, diffSha: reviewed, at: new Date().toISOString(), outcome: "reparented", reason: null });
	ledger.parent = tip;
	delete ledger.fragmentKept;
	ledger.shas.candidate = next;
	ledger.roles.builder.candidateSha = next;
	event(ledger, `re-parented ${old} onto origin/main ${tip} as ${next}; reviewed diff ${reviewed} byte-identical (parent was ${fromParent})`);
	// A replay checkout that cannot be removed stays in the ledger so custody release cleans it; the next replay takes a distinct name.
	await removeReplayCheckouts(ledger, env, timeoutS);
	// REPLAYLOG1: the re-parented replay writes its per-box logs under the result dir. Every pipeline caller passes one; a
	// direct caller without it is refused by name here instead of replaying with nowhere to keep the evidence.
	if (ctx.resultDir === undefined) throw blocked("no result dir was given to keep the re-parented replay's box logs");
	// Not persisted here: the ledger on disk keeps the reviewed state until the land finishes or the run ends, so a kill mid-re-parent resumes from review, never from a half-landed state.
	await replayEvidence(ledger, env, { timeoutS, resultDir: ctx.resultDir, acceptance: ctx.acceptance, serial: ledger.reparents.length });
	try {
		await postBeadComment(env, ledger, `REPARENT ${old.slice(0, 12)} -> ${next.slice(0, 12)} onto origin/main ${tip.slice(0, 12)} | reviewed diff ${reviewed.slice(0, 12)} byte-identical | acceptance replayed green at the new commit`, timeoutS);
	} catch (error) {
		event(ledger, `reparent comment failed: ${error instanceof Error ? error.message : String(error)}`);
	}
	return null;
}
/**
 * A land-bound bead goes back to a builder: the earlier APPROVE does not cover
 * the new bytes, and the tracker should show it back in rework (`in_review ->
 * rework`, then `rework -> in_review` at the next APPROVE; `in_review ->
 * in_progress` is not an allowed transition). The tracker move is best effort;
 * the rework runs either way.
 */
async function reopenForReparentRework(env: Env, ledger: PipelineLedger, reason: string | undefined, timeoutS: number): Promise<void> {
	ledger.roles.reviewer.outcome = "PENDING";
	const text = `REWORK ${ledger.bead}: ${reason ?? "origin/main moved"}`.slice(0, 700);
	const moved = await brRun(env, ledger.repo, ["update", ledger.bead, "--status", "rework", "--transition-comment", text, "--actor", ledger.seat], timeoutS);
	event(ledger, moved.rc === 0 ? "moved to rework for the land rework" : `rework transition refused (rc ${String(moved.rc)}): ${moved.stderr.slice(0, 160)}; the rework continues`);
}

async function verifierStation(ledger: PipelineLedger, env: Env, opts: { timeoutS: number; resultDir: string; acceptance: BeadAcceptance }): Promise<void> {
	// A mount that went away since admission defers the verifier; the landed ledger resumes here when it is back.
	const mount = await probeCheckoutMount(env, ledger.repo, opts.timeoutS);
	if (!mount.ok) {
		throw new PipelineDeferral({ code: "admit:mount", blocked: "BLOCKED:admit:mount", detail: `the checkout mount is not live; no verifier checkout created and no role started: ${mount.detail}`, from: "LANDING" });
	}
	ledger.state = "VERIFYING";
	const landed = ledger.shas.landed ?? "";
	// Own checkout at the landed SHA; the verifier prompt receives the
	// acceptance commands and the landed SHA only, never the builder result.
	const resolved = await ensureVerifierCheckout({
		checkouts: () => ledger.checkouts, prune: (entry) => { ledger.checkouts = ledger.checkouts.filter((row) => row !== entry); }, push: (entry) => { ledger.checkouts.push(entry); },
		landed, exists: existsSync, event: (line) => event(ledger, line), name: (serial) => checkoutName(ledger.bead, "verify", ledger.attempt, serial),
		runGit: (cwd, args) => runGit(env, cwd, args, opts.timeoutS), keep: (entry) => keepBuilderWork(env, ledger, entry, opts.timeoutS),
		remove: (entry, snapshot) => removeCheckout(env, ledger, ledgerPathFor(opts.resultDir, ledger.bead), entry, snapshot as SealedSnapshot | null, ledger.repo, opts.timeoutS),
		create: (name) => sh([bin(env, "PIPELINE_OVNFS", "ovnfs"), "new", "--name", name, "--rev", landed], { cwd: ledger.repo, env, timeoutS: opts.timeoutS, finishCheckoutCreate: { name, role: "verifier", run: `${ledger.bead}#${String(ledger.attempt)}`, ticket: ledger.bead, seat: ledger.seat, repo: ledger.repo, base: landed } }),
	});
	if (resolved.error !== null) throw new PipelineRefusal("BLOCKED:verify-checkout", resolved.error);
	const checkoutPath = resolved.checkoutPath;
	await awaitCheckoutVisible(ledger, env, checkoutPath);
	if (await wireCheckoutHooks(checkoutPath, ledger.repo, env, opts.timeoutS) === "failed") {
		throw new PipelineRefusal("BLOCKED:verify-checkout", `verifier checkout ${checkoutPath} could not be wired to the source pre-push gate; a push from it would run no gate`);
	}
	const frontendGate = await frontendVerifyGate(ledger, env, checkoutPath, landed, opts.timeoutS); if (frontendGate !== null) throw new PipelineRefusal("BLOCKED:verify-frontend-gate", frontendGate);
	const spawn = await spawnRole(
		ledger,
		"verifier",
		verifierPacketInput(ledger, opts.acceptance, opts.resultDir, landed),
		env,
		roleTimeout("verifier", opts.timeoutS, env, recordedReplaySeconds(ledger)),
		checkoutPath,
	);
	const file = spawn.file;
	if (file.agent !== ledger.labels.verifier) throw new PipelineRefusal("VERIFIER_LABEL_MISMATCH", `verifier result names agent ${JSON.stringify(file.agent)}, not ${JSON.stringify(ledger.labels.verifier)}`);
	if ((file.landedSha ?? "").trim() !== landed) {
		throw new PipelineRefusal("VERIFIER_WRONG_SHA", `verifier replayed ${JSON.stringify(file.landedSha ?? "")}, not the landed SHA ${landed}`);
	}
	// Typed independence (idea 3): the verifier must differ from the builder
	// in workspace and agent label and must not have seen the builder file.
	// The driver replays the acceptance at the landed SHA itself (code, zero
	// model calls) in the verifier checkout: those driver-replayed records
	// are what satisfy the boxes, the agent PASS is the independent judgment.
	if (checkoutPath === ledger.roles.builder.workspace) {
		throw new PipelineRefusal("VERIFIER_WORKSPACE_EQUALS_BUILDER", "refusing verify: the verifier checkout equals the builder workspace; independent replay needs its own checkout");
	}
	if (ledger.roles.verifier.sawBuilderResult) {
		throw new PipelineRefusal("VERIFIER_SAW_BUILDER_RESULT", "refusing verify: the verifier saw the builder result file; the replay is not independent");
	}
	ledger.roles.verifier.attempt = ledger.attempt;
	if (file.verdict === "PASS") {
		ledger.roles.verifier.outcome = "PASS";
		event(ledger, `verifier PASS at ${landed.slice(0, 12)}`);
		await driverReplayAt(ledger, env, checkoutPath, landed, opts.acceptance, opts.timeoutS, opts.resultDir);
		requireBoxesClosed(ledger);
		return;
	}
	if (file.verdict === "FAIL") {
		ledger.roles.verifier.outcome = "FAIL";
		throw new PipelineRefusal("BLOCKED:verify-fail", `verifier FAIL at ${landed.slice(0, 12)}: ${(file.findings ?? []).join("; ").slice(0, 240)}; findings go to a new bead, no rebuild`);
	}
	throw new PipelineRefusal("VERIFIER_BAD_VERDICT", `verifier verdict is ${JSON.stringify(file.verdict)}, not PASS or FAIL`);
}

/** The model family an arm belongs to: `openai/gpt-6-luna:high` and `openai/gpt-6-luna` are one family. */
export function modelFamily(model: string): string {
	return model.replace(/:(?:high|medium|low|auto|max|min)$/, "");
}

async function closeStation(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<void> {
	const landed = ledger.shas.landed ?? "";
	// Never `br close` as the verifier or the author. The seat's process owns
	// the tracker write; the background verifier identity rides the verify flags.
	if (ledger.labels.verifier === ledger.seat) {
		throw new PipelineRefusal("VERIFIER_IS_SEAT", "refusing close: the verifier label must differ from the seat that records it");
	}
	// Close requires every box satisfied or not_applicable; the digest and
	// this comment list any box not satisfied.
	requireBoxesClosed(ledger);
	// The verifier replay is recorded in the tracker gate engine before closed
	// (the bead is in_review since the reviewer APPROVE), and `br gate list` is the close precondition: without a passed
	// min_reviewers verdict for closed the driver refuses instead of verifying.
	await reportGate(env, ledger, "verifier", `verifier replay PASS at ${landed.slice(0, 12)}`, timeoutS);
	const gate = await gateCloseSatisfied(env, ledger, timeoutS);
	if (!gate.ok) {
		throw new PipelineRefusal("BLOCKED:close-gate", `close precondition failed: ${gate.detail}`);
	}
	event(ledger, `close precondition: ${gate.detail}`);
	const kit = bin(env, "PIPELINE_KIT", "omp-kit");
	const session = `pipeline-${ledger.bead}-${ledger.attempt}`;
	// LIFECYCLEJOIN1 (ompkit-pozta): disclose the verifier's model family so the close reason stops reading
	// `family: unknown`; the verify attempt id and acceptance digest ride the same reason.
	const verify = await sh(
		[kit, "verify", ledger.bead, "--export", landed, "--project", ledger.repo, "--actor", ledger.seat, "--verifier-label", ledger.labels.verifier, "--verifier-parent", ledger.seat, "--verifier-session", session, "--family", modelFamily(ledger.models.verifier), "--json"],
		{ cwd: ledger.repo, env: { ...env, AGENT_NAME: ledger.seat }, timeoutS },
	);
	const combined = `${verify.stdout}\n${verify.stderr}`;
	if (verify.rc !== 0) {
		if (/LABEL_IS_AUTHOR/.test(combined)) {
			throw new PipelineRefusal("BLOCKED:verify-refused", `verify refused LABEL_IS_AUTHOR: verifier label ${JSON.stringify(ledger.labels.verifier)} equals the author; pick an independent verifier`);
		}
		if (/LABEL_IS_PARENT/.test(combined)) {
			throw new PipelineRefusal("BLOCKED:verify-refused", "verify refused LABEL_IS_PARENT: the verifier label must differ from its parent seat");
		}
		if (/SESSION_REQUIRED|LABEL_REQUIRED/.test(combined)) {
			throw new PipelineRefusal("BLOCKED:verify-refused", `verify refused on identity: ${combined.slice(0, 200)}`);
		}
		throw new PipelineRefusal("BLOCKED:verify-refused", `verify refused (rc ${String(verify.rc)}): ${combined.slice(0, 240)}`);
	}
	ledger.tokensTotal = sumTokens(ledger);
	const reparentLine = ledger.landReparent === undefined
		? []
		: [`re-parent old=${ledger.landReparent.old_sha} new=${ledger.landReparent.new_sha} patch-id=${ledger.landReparent.patch_id} re-test=${ledger.landReparent.retest_status}`];
	const text = [
		`VERIFY-PASS ${ledger.labels.verifier} ${landed.slice(0, 12)} ledger:${session} | independence builder!=reviewer!=verifier | acceptance replayed green`,
		...reparentLine,
		commentBlock(ledger),
	].join("\n");
	await postBeadComment(env, ledger, text, timeoutS);
	ledger.state = "CLOSED";
	event(ledger, `closed at ${landed}`);
}

/**
 * LIVESTATION1: a bead with `[live]` boxes is built, reviewed, landed and build-verified like any other, but
 * "installed and used" cannot be proven by the landed bytes, so nothing closes yet. The run parks here with the landed
 * sha: the claim is kept (the bead stays in_review, which the later close needs), custody is released, and no Board
 * post fires (this waits on an install, it asks for no decision). `pipeline resume --bead` finishes it.
 */
export const AWAITING_INSTALL = "PARKED:awaiting-install" as const;

async function parkAwaitingInstall(env: Env, ledger: PipelineLedger, path: string, liveBoxes: readonly LiveBox[], timeoutS: number): Promise<PipelineResult> {
	const landed = ledger.shas.landed ?? "";
	for (const box of liveBoxes) {
		if (!ledger.boxes.some((entry) => entry.box === box.label)) {
			ledger.boxes.push({ box: box.label, disposition: "unsatisfied", reason: "live box: replays on the installed CLI at resume" });
		}
	}
	ledger.state = AWAITING_INSTALL;
	ledger.tokensTotal = sumTokens(ledger);
	event(ledger, `${AWAITING_INSTALL}: ${landed} landed and build-verified; ${String(liveBoxes.length)} live box(es) wait for an installed release containing it`);
	await releaseCustody(env, ledger, path, timeoutS);
	writeLedgerAtomic(path, ledger);
	const text = [
		`${AWAITING_INSTALL} ${ledger.bead}: landed ${landed}; the build boxes are verified, nothing is closed. Live box(es) ${liveBoxes.map((box) => `[${box.label}]`).join(" ")} replay on the installed CLI once an installed release contains ${landed.slice(0, 12)}: \`omp-kit pipeline resume --bead ${ledger.bead} --result-dir ${dirname(path)}\`. The claim stays; the bead stays in_review until that resume closes it.`,
		commentBlock(ledger),
	].join("\n");
	try {
		await postBeadComment(env, ledger, text, timeoutS);
	} catch (error) {
		event(ledger, `park comment failed: ${error instanceof Error ? error.message : String(error)}`);
	}
	writeLedgerAtomic(path, ledger);
	return {
		bead: ledger.bead,
		state: ledger.state,
		ledgerPath: path,
		landedSha: landed,
		verifierOutcome: ledger.roles.verifier.outcome === "PENDING" ? null : ledger.roles.verifier.outcome,
		tokensTotal: ledger.tokensTotal,
		detail: `parked at ${landed}: ${String(liveBoxes.length)} live box(es) await an installed release`,
	};
}

type InstallProbe = { contains: true; tag: string; releaseSha: string } | { contains: false; detail: string };

/** Whether the installed `omp-kit` is a release whose source tag's commit contains the landed sha. Never throws; a failed probe is `contains: false` with its reason. */
async function installedReleaseProbe(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<InstallProbe> {
	const landed = ledger.shas.landed ?? "";
	const kit = bin(env, "PIPELINE_KIT", "omp-kit");
	const info = await sh([kit, "--info", "--json"], { env, timeoutS });
	let tag: string | null = null;
	if (info.rc === 0) {
		try {
			const doc: unknown = JSON.parse(info.stdout);
			const data = doc !== null && typeof doc === "object" ? (doc as Record<string, unknown>)["data"] : null;
			const release = data !== null && typeof data === "object" ? (data as Record<string, unknown>)["release"] : null;
			const raw = release !== null && typeof release === "object" ? (release as Record<string, unknown>)["source_tag"] : null;
			if (typeof raw === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw)) tag = raw;
		} catch {
			tag = null;
		}
	}
	if (tag === null) {
		return { contains: false, detail: `the installed ${kit} reports no release source tag (rc ${String(info.rc)}); it is not an installed release, so the live boxes cannot run on one` };
	}
	const resolve = (): Promise<ChildRun> => runGit(env, ledger.repo, ["rev-parse", "--verify", "--quiet", `${tag}^{commit}`], timeoutS);
	let resolved = await resolve();
	if (resolved.rc !== 0) {
		await runGit(env, ledger.repo, ["fetch", "--quiet", "origin", `refs/tags/${tag}:refs/tags/${tag}`], timeoutS);
		resolved = await resolve();
	}
	const releaseSha = resolved.stdout.trim().split("\n").pop() ?? "";
	if (resolved.rc !== 0 || !/^[0-9a-f]{7,64}$/i.test(releaseSha)) {
		return { contains: false, detail: `the installed release's tag ${tag} does not resolve in ${ledger.repo}, so it cannot be shown to contain ${landed.slice(0, 12)}` };
	}
	const ancestor = await runGit(env, ledger.repo, ["merge-base", "--is-ancestor", landed, releaseSha], timeoutS);
	if (ancestor.rc === 0) return { contains: true, tag, releaseSha };
	if (ancestor.rc === 1) return { contains: false, detail: `the installed release ${tag} (${releaseSha.slice(0, 12)}) does not contain the landed ${landed.slice(0, 12)}; install a release cut after it` };
	return { contains: false, detail: `ancestry of ${landed.slice(0, 12)} in ${tag} could not be read (rc ${String(ancestor.rc)}): ${ancestor.stderr.slice(0, 160)}` };
}

/** Replay each live box on the installed CLI (the driver's PATH), judged by its stated outcome like every other box; the first failure blocks. */
async function liveReplay(ledger: PipelineLedger, env: Env, liveBoxes: readonly LiveBox[], timeoutS: number): Promise<void> {
	for (const box of liveBoxes) {
		const ran = await shSpawn(["/bin/sh", "-c", box.cmd], { cwd: ledger.repo, env, timeoutS }, `live replay of box [${box.label}]`);
		const output = `${ran.stdout}\n${ran.stderr}`;
		if (ran.timedOut) {
			recordDriverEvidence(ledger, { box: box.label, command: box.cmd, rc: null, output, passed: false, refusal: "BLOCKED:live-replay-fail" });
			throw new PipelineRefusal("BLOCKED:live-replay-fail", `live replay: box [${box.label}] timed out on the installed CLI; nothing closed`);
		}
		const verdict = judge(box.expected, ran.rc, output);
		recordDriverEvidence(ledger, { box: box.label, command: box.cmd, rc: ran.rc, output, passed: verdict.pass, refusal: "BLOCKED:live-replay-fail" });
		if (!verdict.pass) {
			throw new PipelineRefusal("BLOCKED:live-replay-fail", `live replay: box [${box.label}] \`${box.cmd}\` exited rc ${String(ran.rc)} on the installed CLI, which does not meet its stated outcome "${box.expected}" (${verdict.detail}); nothing closed`);
		}
	}
}

/**
 * `pipeline resume` of a ledger parked PARKED:awaiting-install. While the installed release does not contain the
 * landed sha the ledger is untouched and the result says why. Once it does, the live boxes replay on the installed CLI;
 * when every one passes the boxes are ticked (so verify defers nothing to a readback child) and the bead closes through
 * the same verify close as any other bead. A failing live box blocks the bead with its evidence recorded.
 */
export async function resumeAwaitingInstall(opts: PipelineRunOptions): Promise<PipelineResult> {
	const env: Env = { ...(opts.env ?? cleanEnv(process.env)) };
	const timeoutS = opts.timeoutS ?? Number(env["PIPELINE_TIMEOUT_S"] ?? String(DEFAULT_TIMEOUT_S)) ?? DEFAULT_TIMEOUT_S;
	const path = ledgerPathFor(opts.resultDir, opts.bead);
	const ledger = readLedger(path);
	if (ledger === null || ledger.state !== AWAITING_INSTALL || (ledger.shas.landed ?? "") === "") {
		throw new PipelineRefusal("NOT_AWAITING_INSTALL", `${opts.bead} has no ledger parked ${AWAITING_INSTALL} with a landed sha in ${opts.resultDir}`);
	}
	const landed = ledger.shas.landed ?? "";
	const result = (state: PipelineState, detail: string): PipelineResult => ({
		bead: ledger.bead,
		state,
		ledgerPath: path,
		landedSha: landed,
		verifierOutcome: ledger.roles.verifier.outcome === "PENDING" ? null : ledger.roles.verifier.outcome,
		tokensTotal: ledger.tokensTotal,
		detail,
	});
	const probe = await installedReleaseProbe(ledger, env, timeoutS);
	if (!probe.contains) return result(AWAITING_INSTALL, probe.detail);
	try {
		const fields = await readBeadFields(env, ledger.bead, timeoutS, ledger.repo);
		const liveBoxes = fields.liveBoxes ?? [];
		if ((fields.liveUnrunnable ?? []).length > 0) {
			throw new PipelineRefusal("BLOCKED:needs-spec", `live acceptance boxes with no runnable command: ${(fields.liveUnrunnable ?? []).join("; ")}`);
		}
		event(ledger, `installed release ${probe.tag} (${probe.releaseSha.slice(0, 12)}) contains ${landed.slice(0, 12)}: replaying ${String(liveBoxes.length)} live box(es) on the installed CLI`);
		await liveReplay(ledger, env, liveBoxes, timeoutS);
		writeLedgerAtomic(path, ledger);
		if (liveBoxes.length > 0) {
			const ticked = await brRun(env, ledger.repo, ["update", ledger.bead, "--check-acceptance", liveBoxes.map((box) => String(box.item)).join(","), "--actor", ledger.seat], timeoutS);
			if (ticked.rc !== 0) {
				throw new PipelineRefusal("BLOCKED:live-tick", `the live boxes passed but ticking them was refused (rc ${String(ticked.rc)}): ${ticked.stderr.slice(0, 200)}`);
			}
			event(ledger, `ticked live box(es) ${liveBoxes.map((box) => `[${box.label}]`).join(" ")}`);
		}
		const me = await incarnation(process.pid);
		ledger.driver = { pid: process.pid, start: me?.start ?? "", shared: opts.sharedDriver === true };
		ledger.state = "VERIFYING";
		writeLedgerAtomic(path, ledger);
		await closeStation(ledger, env, timeoutS);
		await releaseCustody(env, ledger, path, timeoutS);
		writeLedgerAtomic(path, ledger);
		return result(ledger.state, `closed at ${landed} after the live boxes passed on installed ${probe.tag}`);
	} catch (error) {
		if (error instanceof PipelineRefusal && error.code.startsWith("BLOCKED:")) {
			return terminal(env, ledger, path, error.code as PipelineState, error.message, timeoutS);
		}
		throw error;
	}
}

async function blockedComment(env: Env, ledger: PipelineLedger, code: string, detail: string, timeoutS: number): Promise<void> {
	const text = [
		`${code} ${ledger.bead}: ${detail}`,
		ledger.handoff === undefined ? `Reopen when the named condition is fixed; the driver never retries a refusal.` : handoffLine(ledger.handoff),
		commentBlock(ledger),
	].join("\n");
	try {
		await postBeadComment(env, ledger, text, timeoutS);
	} catch (error) {
		event(ledger, `blocked comment failed: ${error instanceof Error ? error.message : String(error)}`);
	}
}

const REWORK_EXHAUSTED = "BLOCKED:rework-exhausted";
const HANDOFF_OWNER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

function handoffLine(handoff: PipelineHandoff): string {
	return `Handoff: owner ${handoff.owner}, action ${handoff.action} - split the bead or cut its acceptance to boxes one builder can satisfy, then rerun with --new-attempt; the driver never retries a refusal.`;
}

/** Why `name` cannot own a handed-off bead, or null. A run's role labels end with the run; a name outside the agent-name grammar cannot be assigned. */
function handoffOwnerProblem(ledger: PipelineLedger, name: string | undefined): string | null {
	if (typeof name !== "string" || name.trim() === "") return "no name";
	if (!HANDOFF_OWNER_NAME.test(name)) return `${JSON.stringify(name)} is not an agent name`;
	if ([...builderClaimLabels(ledger), ledger.labels.reviewer, ledger.labels.verifier].includes(name)) return `${name} is a role label of this run, which ends with it`;
	return null;
}

/** The driver seat may own a handed-off bead only while the incarnation recorded for this run is still the live process. */
async function driverSeatRunning(ledger: PipelineLedger): Promise<boolean> {
	const driver = ledger.driver;
	if (driver === undefined || driver.start === "") return false;
	const live = await incarnation(driver.pid);
	return live !== null && live.start === driver.start;
}

/** The handoff a rework-exhausted run publishes: the lead when it is a durable name, else the verified-running driver seat, else a refusal naming why neither could own it. */
async function reworkExhaustedHandoff(ledger: PipelineLedger, reason: string): Promise<{ handoff: PipelineHandoff } | { refusal: string }> {
	const leadProblem = handoffOwnerProblem(ledger, ledger.lead);
	if (leadProblem === null) return { handoff: { owner: ledger.lead, action: "needs-spec", via: "lead", reason } };
	const seatProblem = handoffOwnerProblem(ledger, ledger.seat) ?? ((await driverSeatRunning(ledger)) ? null : `${ledger.seat} has no verifiable running driver`);
	if (seatProblem === null) return { handoff: { owner: ledger.seat, action: "needs-spec", via: "seat", reason } };
	return { refusal: `no durable owner: lead ${leadProblem}; seat ${seatProblem}` };
}

const HANDOFF_ROUTABLE_STATUSES: readonly string[] = ["open", "in_progress", "in_review", "rework"];

/**
 * Route a rework-exhausted bead to its handoff owner under compare-and-swap, in place of the generic claim release.
 * Only a bead this run holds (a builder label) or that nobody holds, in open / in_progress / in_review / rework, is
 * routed; closed, deferred, blocked and foreign-assigned beads are left alone. Every write carries `--if-unchanged` with the
 * `updated_at` just read, so a reassignment between the read and the write makes the write fail instead of overwriting it;
 * a row with no `updated_at` is refused, and no write ever falls back to an unconditional assignee change. The strict
 * policy has no `rework -> blocked` edge, so a rework bead steps through open under its own stamp, then the row is read
 * again for the stamp and ownership of the final write. The write is made as the run's seat. The row must read back
 * blocked and assigned to the owner. Returns why the bead was not routed (also a ledger event), or null when it was
 * routed or deliberately left alone.
 */
async function handOffReworkExhausted(env: Env, ledger: PipelineLedger, handoff: PipelineHandoff, timeoutS: number): Promise<string | null> {
	const refuse = (why: string): string => {
		event(ledger, `handoff not routed: ${why}`);
		return `handoff not routed: ${why}`;
	};
	const read = async (): Promise<BeadFields | string> => {
		try {
			return await readBeadFields(env, ledger.bead, timeoutS, ledger.repo);
		} catch (error) {
			return `bead unreadable (${error instanceof Error ? error.message : String(error)})`;
		}
	};
	const holders = builderClaimLabels(ledger);
	// The row's status, holder and stamp, or the reason this run must not write it: `keep` is a bead that is not this run's to route.
	const gate = (row: BeadFields): { stamp: string; status: string } | { keep: string } | { refuse: string } => {
		if (row.status === null || !HANDOFF_ROUTABLE_STATUSES.includes(row.status)) return { keep: `${ledger.bead} is ${row.status ?? "statusless"}, a status the handoff never takes` };
		if (row.assignee !== null && !holders.includes(row.assignee)) return { keep: `${ledger.bead} is assigned to ${row.assignee}, not held by ${holders.join(", ")} and not unassigned` };
		if (row.updatedAt === undefined) return { refuse: `the tracker row for ${ledger.bead} carries no updated_at, so the route cannot be made conditional` };
		return { stamp: row.updatedAt, status: row.status };
	};
	const first = await read();
	if (typeof first === "string") return refuse(first);
	const opened = gate(first);
	if ("keep" in opened) {
		event(ledger, `handoff kept: ${opened.keep}`);
		return null;
	}
	if ("refuse" in opened) return refuse(opened.refuse);
	const update = (stamp: string, ...args: string[]): Promise<ChildRun> => brRun(env, ledger.repo, ["update", ledger.bead, ...args, "--if-unchanged", stamp, "--actor", ledger.seat], timeoutS);
	const text = `${REWORK_EXHAUSTED} ${ledger.bead}: pipeline handed the bead to ${handoff.owner} (action ${handoff.action}) and parked it blocked. next=omp-kit pipeline run --bead ${ledger.bead} --new-attempt (with the same --repo and --result-dir) once it is re-specced`.slice(0, 700);
	let stamp = opened.stamp;
	if (opened.status === "rework") {
		const stepped = await update(stamp, "--status", "open", "--transition-comment", `${text} (rework -> open -> blocked: the tracker policy has no rework -> blocked edge)`.slice(0, 700));
		if (stepped.rc !== 0) return refuse(`rework -> open refused (rc ${String(stepped.rc)}): ${stepped.stderr.slice(0, 160)}`);
		event(ledger, `moved ${ledger.bead} rework -> open to hand it off`);
		const again = await read();
		if (typeof again === "string") return refuse(`after rework -> open, ${again}`);
		const reopened = gate(again);
		if ("keep" in reopened) return refuse(`after rework -> open, ${reopened.keep}`);
		if ("refuse" in reopened) return refuse(`after rework -> open, ${reopened.refuse}`);
		if (reopened.status !== "open") return refuse(`after rework -> open, ${ledger.bead} reads ${reopened.status}`);
		stamp = reopened.stamp;
	}
	const reached = await update(stamp, "--status", "blocked", "--assignee", handoff.owner, "--transition-comment", text);
	if (reached.rc !== 0) return refuse(`${ledger.bead} was not changed to blocked under ${handoff.owner} (rc ${String(reached.rc)}): ${reached.stderr.slice(0, 160)}`);
	const back = await read();
	if (typeof back === "string") return refuse(`route unverified: ${back}`);
	if (back.status !== "blocked" || back.assignee !== handoff.owner) return refuse(`route failed: ${ledger.bead} reads ${back.status ?? "statusless"} and ${back.assignee === null ? "unassigned" : `assigned to ${back.assignee}`}, not blocked under ${handoff.owner}`);
	event(ledger, `handed off claim: ${ledger.bead} blocked, assigned to ${handoff.owner} with action ${handoff.action}`);
	return null;
}

/**
 * Hand a run's claim back. A BLOCKED or PARKED run parks its bead `blocked`
 * (NEWATTEMPT1): `br ready` and `omp-kit next` stop offering a bead that no
 * route will run until an operator reruns it with `pipeline run --new-attempt`.
 * A DEFERRED run is a wait, not a block, so its bead goes back to `open` and
 * the next tick re-admits it. Only a claim this run holds is released: a bead
 * assigned to anyone but the builder label (an admit refused because another
 * holder owns it) is never touched. The strict tracker policy allows
 * `blocked` directly from `in_progress`, `in_review` and `open`, but has no
 * `rework -> blocked` edge (`rework -> open -> blocked`) and no
 * `in_review -> open` edge (`in_review -> rework -> open`). The transition
 * comment names the code and, for a park, the rerun command. A status the run
 * never holds a claim in is left alone: `closed` (the tracker keeps the
 * assignee on close, and `closed -> open` is an allowed edge, so releasing
 * would reopen a verified close), `deferred` and `blocked` (someone else's
 * deliberate hold). Ordinary releases can clear an assignee when parking is refused. After a failed handoff, every release
 * mutation must still prove the builder owns the current row: missing stamps or a rejected write stop that release.
 * Returns why the release did not complete (also a ledger event), or null.
 */
async function releaseClaim(env: Env, ledger: PipelineLedger, state: PipelineState, timeoutS: number, requireStamp = false): Promise<string | null> {
	const skip = (reason: string): string => {
		const why = `claim release skipped: ${reason}`;
		event(ledger, why);
		return why;
	};
	let fields: BeadFields;
	try {
		fields = await readBeadFields(env, ledger.bead, timeoutS, ledger.repo);
	} catch (error) {
		return skip(`bead unreadable (${error instanceof Error ? error.message : String(error)})`);
	}
	const { assignee, status } = fields;
	// CLAIMRELLBL1: the bead may still be claimed under an earlier builder label a rework rotated away from.
	if (assignee === null || !builderClaimLabels(ledger).includes(assignee)) {
		event(ledger, `claim kept: ${ledger.bead} is ${assignee === null ? "unassigned" : `assigned to ${assignee}`}, not held by ${builderClaimLabels(ledger).join(", ")}`);
		return null;
	}
	if (status === "closed" || status === "deferred" || status === "blocked") {
		event(ledger, `claim kept: ${ledger.bead} is ${status}, a status this run never releases`);
		return null;
	}
	const target = state.startsWith("DEFERRED:") || state.startsWith("CANCELLED:") ? "open" : "blocked";
	let stamp = fields.updatedAt;
	if (requireStamp && stamp === undefined) return skip("tracker row has no updated_at");
	const update = (...args: string[]): Promise<ChildRun> =>
		brRun(env, ledger.repo, ["update", ledger.bead, ...args, ...(requireStamp ? ["--if-unchanged", stamp!] : []), "--actor", ledger.seat], timeoutS);
	const text = target === "open"
		? `released by pipeline ${state}: claim returned so the next tick can admit`
		: `${state} ${ledger.bead}: pipeline released its claim and parked the bead blocked. next=omp-kit pipeline run --bead ${ledger.bead} --new-attempt (with the same --repo and --result-dir) once the named condition is fixed`.slice(0, 700);
	let from = status ?? "in_progress";
	// The edge the policy lacks: open is reached from in_review through rework; blocked is reached from rework through open.
	const via = target === "open" && from === "in_review" ? "rework" : target === "blocked" && from === "rework" ? "open" : null;
	if (via !== null) {
		const stepped = await update("--status", via, "--transition-comment", `${text} (${from} -> ${via} -> ${target}: the tracker policy has no ${from} -> ${target} edge)`.slice(0, 700));
		if (stepped.rc === 0) {
			event(ledger, `moved ${ledger.bead} ${from} -> ${via} to release the claim`);
			from = via;
			if (requireStamp) {
				try {
					const next = await readBeadFields(env, ledger.bead, timeoutS, ledger.repo);
					if (next.assignee !== assignee || next.status !== via) return skip(`tracker holder or status changed after moving to ${via}`);
					if (next.updatedAt === undefined) return skip(`tracker row has no updated_at after moving to ${via}`);
					stamp = next.updatedAt;
				} catch (error) {
					return skip(`after moving to ${via}, bead unreadable (${error instanceof Error ? error.message : String(error)})`);
				}
			}
		} else {
			if (requireStamp) return skip(`${from} -> ${via} refused (rc ${String(stepped.rc)}): ${stepped.stderr.slice(0, 160)}`);
			event(ledger, `${from} -> ${via} refused (rc ${String(stepped.rc)}): ${stepped.stderr.slice(0, 160)}`);
		}
	}
	const reached = from === target ? null : from === "rework" && target === "blocked" ? null : await update("--status", target, "--assignee", "", "--transition-comment", text);
	if (reached !== null && reached.rc === 0) {
		event(ledger, `released claim: ${ledger.bead} ${target}, no assignee (was ${assignee} at ${status ?? "unknown status"})`);
		return null;
	}
	if (requireStamp && reached !== null) return skip(`conditional release refused (rc ${String(reached.rc)}): ${reached.stderr.slice(0, 160)}`);
	const cleared = await update("--assignee", "");
	if (reached === null && from === target && cleared.rc === 0) {
		event(ledger, `released claim: ${ledger.bead} already ${target}, assignee cleared (was ${assignee})`);
		return null;
	}
	const refusal = reached ?? cleared;
	const why = `claim release failed: ${ledger.bead} is ${from} under ${assignee} (rc ${String(refusal.rc)}): ${refusal.stderr.slice(0, 160)}${cleared.rc === 0 ? "; the assignee was cleared on its own" : "; the assignee could not be cleared either"}`;
	event(ledger, why);
	return why;
}

/** Fail the ledger into a terminal state, release custody, comment, and post one blocker mention. */
async function terminal(env: Env, ledger: PipelineLedger, path: string, state: PipelineState, detail: string, timeoutS: number): Promise<PipelineResult> {
	if (state === REWORK_EXHAUSTED) {
		// A would-be exhausted handoff needs a named durable owner and the action before anything is published; without one it is refused, not published unowned.
		const routed = await reworkExhaustedHandoff(ledger, detail);
		if ("refusal" in routed) {
			state = "BLOCKED:handoff-owner";
			detail = `rework-exhausted handoff refused: ${routed.refusal}; ${detail}`;
		} else {
			ledger.handoff = routed.handoff;
			detail = `${detail}; intended handoff: owner ${routed.handoff.owner}, action ${routed.handoff.action}`;
		}
	}
	ledger.state = state;
	ledger.tokensTotal = sumTokens(ledger);
	event(ledger, `${state}: ${detail}`);
	// The terminal state reaches disk before releaseCustody removes any checkout: a driver that stops between the two leaves a
	// terminal ledger whose resume re-releases custody, never a BUILDING/REVIEWING ledger naming a checkout that is gone.
	writeLedgerAtomic(path, ledger);
	await releaseCustody(env, ledger, path, timeoutS);
	writeLedgerAtomic(path, ledger);
	const code = state.startsWith("BLOCKED:") ? state : state.startsWith("PARKED:") ? state : `BLOCKED:${state}`;
	if (state !== "CLOSED") {
		await blockedComment(env, ledger, code, detail, timeoutS);
		const handoff = state === REWORK_EXHAUSTED ? ledger.handoff : undefined;
		const handoffFailure = handoff === undefined ? null : await handOffReworkExhausted(env, ledger, handoff, timeoutS);
		if (handoffFailure !== null) detail = `${detail}; ${handoffFailure}`;
		if (handoff === undefined || handoffFailure !== null) {
			const unreleased = await releaseClaim(env, ledger, state, timeoutS, handoffFailure !== null);
			if (unreleased !== null) detail = `${detail}; ${unreleased}`;
		}
		await postBlocker(env, ledger, code, detail, timeoutS, handoffFailure !== null);
		writeLedgerAtomic(path, ledger);
	}
	return {
		bead: ledger.bead,
		state,
		ledgerPath: path,
		landedSha: ledger.shas.landed,
		verifierOutcome: ledger.roles.verifier.outcome === "PENDING" ? null : ledger.roles.verifier.outcome,
		tokensTotal: ledger.tokensTotal,
		detail,
	};
}

/**
 * CANCELADMIT1: end a run as `CANCELLED:operator`. Releases the hold, removes the run's checkouts (dirty builder work is
 * snapshotted first; a builder checkout holding an unlanded commit, its only copy, is kept) and returns the claim (the bead
 * goes back to open with no assignee), then drops the cancel request. No blocker comment and no Board post: an operator
 * stop is a decision, not a defect. Being terminal, the ledger is never resumed; a new run needs `pipeline run --new-attempt`.
 * The state is forced before every write because a driver step still in flight can set another state on the same in-memory
 * ledger. A driver's own signal handler passes `sweep: false`: its roles are still running until it exits, so checkouts are
 * inspected only by `pipeline cancel` after the driver is gone, and the request stays for it. Returns what is left.
 */
async function cancelLedger(env: Env, ledger: PipelineLedger, path: string, request: CancelRequest, timeoutS: number, sweep: boolean): Promise<string[]> {
	const problems: string[] = [];
	if (sweep && request.checkout !== undefined) {
		const removed = await reconcileCancelledCheckout(cancelRequestPath(path), request, bin(env, "PIPELINE_OVNFS", "ovnfs"), { cwd: ledger.repo, env });
		if (!removed.ok) return [removed.reason]; // Neither the hold nor the retry marker may be released yet.
		ledger.checkouts = ledger.checkouts.filter(checkout => checkout.name !== request.checkout?.name);
		event(ledger, `removed cancelled checkout ${removed.path}`);
	}
	const settle = (): void => {
		// A run that ended on its own (CLOSED, BLOCKED, PARKED) before the cancel took effect keeps its outcome.
		const onDisk = readLedger(path)?.state;
		if (onDisk !== undefined && isTerminal(onDisk) && !onDisk.startsWith("CANCELLED:")) throw new PipelineRefusal("RUN_ENDED_FIRST", `${ledger.bead} ended ${onDisk} before the cancel took effect; its outcome stands`);
		ledger.state = "CANCELLED:operator";
		ledger.activeRoles = [];
		writeLedgerAtomic(path, ledger);
	};
	if (!ledger.events.some((line) => line.startsWith("CANCELLED:operator: "))) event(ledger, `CANCELLED:operator: by ${request.by}: ${request.reason}`);
	ledger.tokensTotal = sumTokens(ledger);
	settle();
	// The driver's own handler only marks the cancel: its roles still run until it exits, so the hold, the claim and the
	// checkouts stay until `pipeline cancel` sees the driver gone. Releasing the hold earlier would let another bead take
	// paths a still-running builder or land is writing.
	if (!sweep) return problems;
	const hold = await releaseReservation(env, ledger, timeoutS);
	if (hold !== null) problems.push(hold);
	settle();
	// A driver step in flight when the signal arrived can record one more checkout: sweep until none is new.
	const handled = new Set<string>();
	for (let round = 0; sweep && round < 3; round += 1) {
		const fresh = ledger.checkouts.filter((checkout) => !handled.has(checkout.name));
		if (fresh.length === 0) break;
		for (const checkout of fresh) {
			handled.add(checkout.name);
			if (checkout.role === "builder" && ledger.shas.landed === null) {
				// The builder may have committed before the driver recorded the candidate: any commit past the parent is the only copy.
				const head = existsSync(checkout.path) ? await runGit(env, checkout.path, ["rev-parse", "HEAD"], timeoutS) : null;
				const committed = ledger.shas.candidate ?? (head !== null && head.rc === 0 && head.stdout.trim() !== ledger.parent ? head.stdout.trim() : null);
				if (committed !== null) {
					event(ledger, `kept checkout ${checkout.name}: it holds commit ${committed.slice(0, 12)}, its only copy, for the next attempt`);
					continue;
				}
			}
			let snapshot: SealedSnapshot | null = null;
			if (checkout.role === "builder") {
				const kept = await keepBuilderWork(env, ledger, checkout, timeoutS);
				if (!kept.keep) continue;
				snapshot = kept.snapshot;
			}
			const removed = await removeCheckout(env, ledger, path, checkout, snapshot, ledger.repo, timeoutS);
			if (!removed.removed) problems.push(removed.detail);
			if (removed.snapshotRetained === false && snapshot !== null) problems.push(`snapshot ${snapshot.id} of ${checkout.name} not confirmed retained after removal`);
		}
		settle();
	}
	const claim = await releaseClaim(env, ledger, ledger.state, timeoutS);
	if (claim !== null) problems.push(claim);
	// releaseClaim leaves a claim it does not hold (another assignee, or a builder label a rework rotated): report one that is still active.
	try {
		const after = await readBeadFields(env, ledger.bead, timeoutS, ledger.repo);
		if (after.status === "in_progress" || after.status === "in_review" || after.status === "rework") problems.push(`${ledger.bead} is still ${after.status} under ${after.assignee ?? "no assignee"}`);
	} catch (error) {
		problems.push(`claim state unreadable after release: ${error instanceof Error ? error.message : String(error)}`);
	}
	settle();
	// The request stays until everything is released, so a rerun of pipeline cancel finishes what this one could not.
	if (sweep && problems.length === 0) {
		try {
			unlinkSync(cancelRequestPath(path));
		} catch {
			// Already gone: a second finisher of the same cancel.
		}
	}
	return problems;
}

/**
 * A refusal that clears by itself is a wait, not a block. The ledger becomes the non-terminal `DEFERRED:<code>` (never
 * `ADMITTED`, which `countActiveAgents` counts), keeps everything it holds, and records the station it resumes at, since
 * when it waits and how many ticks. No comment, no Board blocker. A tick that defers again for the same reason appends no
 * event. Past PIPELINE_DEFER_MAX_TICKS the refusal ends as the terminal state it always was, with the tick count in its detail.
 */
async function deferOrBlock(
	ctx: { env: Env; ledger: PipelineLedger; path: string; timeoutS: number; resumed: ResumedDeferral | null },
	deferral: Deferral,
): Promise<PipelineResult> {
	const { env, ledger, path, timeoutS, resumed } = ctx;
	// `ticks` is the run's total consecutive deferred ticks, which the digest shows. A cause's own budget (deferral.maxTicks,
	// e.g. the UNJUDGED retry cap) counts only the ticks refused for that same code, so a Board blip between them does not
	// spend it; the global PIPELINE_DEFER_MAX_TICKS bound stays on the total.
	const prior = resumed !== null && resumed.from === deferral.from ? resumed : null;
	const ticks = (prior?.ticks ?? 0) + 1;
	const sameCode = prior !== null && prior.code === deferral.code;
	const codeTicks = (sameCode ? (resumed?.codeTicks ?? 1) : 0) + 1;
	const globalMax = deferMaxTicks(env);
	const max = Math.min(globalMax, deferral.maxTicks ?? globalMax);
	const counted = deferral.maxTicks === undefined ? ticks : codeTicks;
	if (counted > max) {
		const limit = max === globalMax ? "PIPELINE_DEFER_MAX_TICKS" : "consecutive-tick cap";
		return terminal(env, ledger, path, deferral.blocked, `${deferral.detail}; still refused after ${String(counted - 1)} deferred tick(s) (${limit}=${String(max)})`, timeoutS);
	}
	const code = `DEFERRED:${deferral.code}`;
	if (deferral.release === "claim") {
		// The claim taken before the refused reserve goes back in the same step: the bead is open with no assignee, so the next tick re-admits it.
		if (deferral.keepHold !== true) await releaseReservation(env, ledger, timeoutS);
		await releaseClaim(env, ledger, code as PipelineState, timeoutS);
	} else if (deferral.from === "ADMITTED" && deferral.keepHold !== true && ledger.reservation.pending !== true) {
		// A gate refused before this tick held anything, and any earlier hold was released at the tick's start: nothing is left to release next tick.
		// An unconfirmed admit hold (kept, or pending from an earlier tick) is the exception: it stays recorded unreleased until a reserve or release settles it.
		ledger.reservation.released = true;
	} else if ((deferral.from === "RESERVING" || deferral.from === "LANDING") && deferral.code !== "board-unavailable" && !deferral.code.endsWith("-interrupted")) {
		// The wait holds no path: a land deferred behind a lost race (or a custody move refused by another holder) would otherwise block every same-path bead for the whole retry interval.
		// The next tick re-takes the hold before it lands. A release the Board refuses stays recorded unreleased, so the retry releases first. An unreachable Board cannot take a release either: that wait keeps its record for the retry.
		const releaseFailure = await releaseReservation(env, ledger, timeoutS);
		// A release that answered nonzero (a lost acknowledgement, or the hold expired while it waited) leaves the hold's state unknown: record it as reconciliation-required, so the retry releases and re-reserves, and land is not invoked until that reserve is acknowledged.
		if (releaseFailure !== null) ledger.reservation.pending = true;
	}
	if (prior !== null && resumed !== null && prior.code === deferral.code) truncatePipelineEvents(ledger, resumed.eventMark);
	else event(ledger, `${code}: ${deferral.detail}`);
	const since = prior?.since ?? new Date().toISOString();
	ledger.state = code as PipelineState;
	ledger.deferredFrom = deferral.from;
	ledger.deferredSince = since;
	ledger.deferredTicks = ticks;
	ledger.deferredCodeTicks = codeTicks;
	writeLedgerAtomic(path, ledger);
	return {
		bead: ledger.bead,
		state: ledger.state,
		ledgerPath: path,
		landedSha: ledger.shas.landed,
		verifierOutcome: ledger.roles.verifier.outcome === "PENDING" ? null : ledger.roles.verifier.outcome,
		tokensTotal: ledger.tokensTotal,
		detail: `${code} (tick ${String(ticks)}): ${deferral.detail}${code === "DEFERRED:admit:capacity" && capacityOwnerNotice(ticks) ? " [capacity-owner notice]" : ""}`,
		deferred: { code: deferral.code, reason: deferral.detail, since, ticks },
	};
}

/**
 * Move custody of the owned paths before land. After APPROVE and the driver's
 * green replay the builder's holds are released (as the builder label that
 * holds them) and exactly the candidate diff's paths are reserved under the
 * seat, which lands. A path held by another run defers (DEFERRED:reservation,
 * nothing held across the wait); only a refusal that names no other holder is
 * BLOCKED:reservation (custody released, one blocker mention). Beads with no declared paths held
 * nothing during the build and only reserve.
 */
async function reserveDiffPaths(ledger: PipelineLedger, env: Env, timeoutS: number, persist: () => void, deferFrom: DeferFrom = "RESERVING"): Promise<void> {
	if (ledger.reservation.holder === ledger.seat && !ledger.reservation.released && ledger.reservation.pending !== true && ledger.reservation.paths.length > 0) return;
	const candidate = ledger.shas.candidate ?? "";
	const builderCheckout = ledger.checkouts.find((entry) => entry.role === "builder");
	// ompkit-6ydb2: a LANDING ledger resumed after custody released the builder
	// checkout has no live path to read the diff from. The candidate already lives
	// in the canonical repo (bringCandidateIntoRepo runs before the first replay),
	// so the repo reads the same diff; recreating the checkout would redo a fetch
	// the driver already performed. A repo that also lost the objects still fails
	// closed as BLOCKED:diff-unreadable below.
	const diffCwd = builderCheckout !== undefined && existsSync(builderCheckout.path) ? builderCheckout.path : ledger.repo;
	const names = await runGit(env, diffCwd, ["diff", "--name-only", ledger.parent, candidate, "--"], timeoutS);
	if (names.rc !== 0) {
		throw new PipelineRefusal("BLOCKED:diff-unreadable", `candidate diff paths unreadable (rc ${String(names.rc)}): ${names.stderr.slice(0, 160)}`);
	}
	const paths = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
	if (paths.length === 0) {
		throw new PipelineRefusal("BLOCKED:empty-diff", `candidate ${candidate.slice(0, 12)} touches no paths; an APPROVE of nothing never lands`);
	}
	await moveReservation(ledger, env, ledger.seat, paths, timeoutS, persist, deferFrom);
	if (ledger.paths.length === 0) ledger.paths = paths;
}

/**
 * Release whatever the reservation's current holder holds, then reserve
 * `paths` under `to`. Holds are matched by AGENT_NAME, so each call runs as
 * the holder it acts for. The release lands first and is recorded, and the
 * new hold is recorded as pending on disk (`persist`) before the reserve call
 * can create it: a run killed anywhere in between, or a refused reserve that
 * granted part of the paths, leaves a record custody release or a rerun frees.
 */
export async function moveReservation(ledger: PipelineLedger, env: Env, to: string, paths: string[], timeoutS: number, persist: () => void, deferFrom: DeferFrom | null = null): Promise<void> {
	const kit = bin(env, "PIPELINE_KIT", "omp-kit");
	const held = ledger.reservation;
	if (!held.released && held.paths.length > 0) {
		const rel = await sh([kit, "release", ...held.paths, "--project", ledger.repo], { env: { ...env, AGENT_NAME: held.holder }, timeoutS });
		if (rel.rc !== 0) {
			const relRefused = rel.stdout + rel.stderr;
			// The Board did not answer (a request failure, not an ownership refusal): the hold stays recorded unreleased, so the next tick releases first, then reserves.
			if (deferFrom !== null && /BOARD_UNAVAILABLE/.test(relRefused) && !/RESERVED_BY_OTHER|NOT_OWNER|not (?:the )?owner/i.test(relRefused)) {
				throw new PipelineDeferral({ code: "board-unavailable", blocked: "BLOCKED:reservation", detail: `release of ${held.holder}'s hold refused (rc ${String(rel.rc)}): ${relRefused.slice(0, 240)}`, from: deferFrom });
			}
			throw new PipelineRefusal("BLOCKED:reservation", `release of ${held.holder}'s hold refused (rc ${String(rel.rc)}): ${relRefused.slice(0, 240)}`);
		}
		held.released = true;
		event(ledger, `released ${held.holder}'s hold on ${held.paths.join(", ")}`);
	}
	ledger.reservation = { paths, released: false, holder: to, pending: true };
	persist();
	const reserve = await sh([kit, "reserve", ...paths, "--reason", ledger.bead, "--project", ledger.repo], { env: { ...env, AGENT_NAME: to }, timeoutS });
	if (reserve.rc !== 0) {
		const refused = reserve.stdout + reserve.stderr;
		// The Board did not answer (a request failure, not another holder): the reserve is retried alone on the next tick, and the pending record above lets that retry release then reserve once.
		if (deferFrom !== null && /BOARD_UNAVAILABLE/.test(refused) && !RESERVATION_HELD.test(refused)) {
			throw new PipelineDeferral({ code: "board-unavailable", blocked: "BLOCKED:reservation", detail: `reservation under ${to} refused (rc ${String(reserve.rc)}): ${refused.slice(0, 240)}`, from: deferFrom });
		}
		// Another holder has a path: that clears when they release or their hold expires, so the move is retried. Any part of the paths granted before the refusal is released by the deferral, so the wait holds nothing.
		if (deferFrom !== null && RESERVATION_HELD.test(refused)) {
			throw new PipelineDeferral({ code: "reservation", blocked: "BLOCKED:reservation", detail: `reservation under ${to} refused (rc ${String(reserve.rc)}): ${refused.slice(0, 240)}`, from: deferFrom });
		}
		throw new PipelineRefusal("BLOCKED:reservation", `reservation under ${to} refused (rc ${String(reserve.rc)}): ${refused.slice(0, 240)}`);
	}
	ledger.reservation.pending = false;
	event(ledger, `reserved ${paths.join(", ")} for ${ledger.bead} under ${to}`);
}

/** What --reuse-candidate carries from the archived attempt: the approved commit, base and diff digest. */
export interface ReuseSource {
	candidate: string;
	base: string;
	diffSha256: string;
}

const retryRefusal = (bead: string, why: string): PipelineRefusal => new PipelineRefusal("NEW_ATTEMPT_REFUSED", `--new-attempt refused for ${bead}: ${why}; no new dispatch`);
type DispatchArchive = { number: number; ledger: PipelineLedger | null };

async function retrySizing(env: Env, opts: PipelineRunOptions, timeoutS: number, fields: SizingBead, archives: DispatchArchive[], active: PipelineLedger | null) {
	return qualifyRetry({
		bead: opts.bead, dispatches: archives.length + Number(active !== null),
		fields, original: firstDispatchAcceptance(archives, active), children: opts.splitInto ?? [], miss: opts.planningMiss,
		refuse: why => retryRefusal(opts.bead, why),
		readChild: async id => {
			try {
				ledgerPathFor(opts.resultDir, id);
				return (await readBeadFields(env, id, timeoutS, opts.repo)).sizing;
			} catch (error) {
				if (error instanceof PipelineRefusal) throw retryRefusal(opts.bead, error.message);
				throw error;
			}
		},
		readComments: async () => {
			const comments = await brRun(env, opts.repo, ["comments", "list", opts.bead, "--json"], timeoutS);
			if (comments.rc !== 0) throw retryRefusal(opts.bead, `cannot read oversize-justified notes (tracker rc ${comments.rc}): ${comments.stderr.slice(0, 200)}`);
			return comments.stdout;
		},
	});
}

async function recordSplit(env: Env, repo: string, bead: string, text: string, seat: string, timeoutS: number): Promise<void> {
	const comment = await brRun(env, repo, ["comments", "add", bead, text, "--actor", seat], timeoutS);
	if (comment.rc !== 0) throw retryRefusal(bead, `cannot record the split (tracker rc ${comment.rc}): ${comment.stderr.slice(0, 200)}`);
}

/** Preserve and archive a terminal retry before starting the next dispatch. */
async function prepareNewAttempt(env: Env, existing: PipelineLedger, path: string, opts: PipelineRunOptions, timeoutS: number, archives: DispatchArchive[]): Promise<{ attempt: number; reuse: ReuseSource | null }> {
	const refuse = (why: string): PipelineRefusal => retryRefusal(existing.bead, why);
	if (existing.state === "CLOSED") throw refuse("its ledger is CLOSED, so there is nothing to retry");
	if (!isTerminal(existing.state)) throw refuse(`its ledger is ${existing.state}, a run in flight; use pipeline resume`);
	const seat = seatOf(opts, env);
	resolveRoleModel("builder", opts, env, seat);
	resolveRoleModel("reviewer", opts, env, seat);
	resolveRoleModel("verifier", opts, env, seat);
	if (opts.parent === undefined) await resolveParent(env, opts.repo, timeoutS);
	const attempt = existing.attempt;
	const archive = join(dirname(path), `${existing.bead}.attempt${String(attempt)}.json`);
	if (existsSync(archive)) throw refuse(`${archive} already exists`);
	const { status, paths: beadPaths, sizing } = await readBeadFields(env, existing.bead, timeoutS, opts.repo);
	if (status !== "open" && status !== "blocked") throw refuse(`the bead is ${status ?? "in an unknown status"}; only open or blocked beads are rerun`);
	const decision = await retrySizing(env, opts, timeoutS, sizing, archives, existing);
	const candidate = existing.shas.candidate;
	// Validate reuse before touching the tracker, ledger or checkouts.
	let reuse: ReuseSource | null = null;
	if (opts.reuseCandidate === true && opts.reuseSha !== undefined) {
		// An operator-named commit still gets a fresh review bound to its diff.
		const reuseRefuse = (why: string): PipelineRefusal => new PipelineRefusal("NEW_ATTEMPT_REFUSED", `--new-attempt --reuse-candidate --reuse-sha refused for ${existing.bead}: ${why}; nothing changed`);
		const named = await runGit(env, opts.repo, ["rev-parse", "--verify", "--quiet", `${opts.reuseSha}^{commit}`], timeoutS);
		const sha = named.stdout.trim();
		if (named.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) throw reuseRefuse(`the named commit ${opts.reuseSha} is not in ${opts.repo}`);
		const tip = opts.parent ?? (await resolveParent(env, opts.repo, timeoutS));
		const shared = await runGit(env, opts.repo, ["merge-base", sha, tip], timeoutS);
		const base = shared.stdout.trim();
		if (shared.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(base)) throw reuseRefuse(`the named commit ${sha.slice(0, 12)} shares no history with main ${tip.slice(0, 12)}`);
		if (base === sha) throw reuseRefuse(`the named commit ${sha.slice(0, 12)} is already on main`);
		// The same path set the new attempt's ledger is built from, not the archived one an earlier attempt may have widened.
		const outside = await reusePathsOutside(env, opts.repo, base, sha, opts.paths ?? beadPaths, existing.bead, timeoutS);
		if (outside.length > 0) throw reuseRefuse(`the named commit touches paths outside the bead: ${outside.join(", ")}`);
		let digest: string;
		try {
			digest = await bindDiffHash(env, opts.repo, base, sha, timeoutS);
		} catch (error) {
			throw reuseRefuse(`the named commit's diff could not be read: ${error instanceof Error ? error.message : String(error)}`);
		}
		reuse = { candidate: sha, base, diffSha256: digest };
		event(existing, `reuse staged for named commit ${sha.slice(0, 12)} on ${base.slice(0, 12)} diff ${digest.slice(0, 12)}`);
	} else if (opts.reuseCandidate === true) {
		const reuseRefuse = (why: string): PipelineRefusal => new PipelineRefusal("NEW_ATTEMPT_REFUSED", `--new-attempt --reuse-candidate refused for ${existing.bead}: ${why}; nothing changed`);
		const review = existing.landReviewReady;
		if (candidate === null) throw reuseRefuse("the archived attempt has no candidate commit to reuse");
		if (review === undefined) throw reuseRefuse("the archived attempt has no recorded approval to reuse");
		if (review.candidate !== candidate || review.base !== existing.parent || review.attempt !== attempt) {
			throw reuseRefuse("the recorded approval does not bind the archived candidate on its parent");
		}
		if (!/^[0-9a-f]{64}$/i.test(review.diffSha256)) throw reuseRefuse("the recorded approval digest is not a sha256");
		if ((await runGit(env, opts.repo, ["cat-file", "-e", `${candidate}^{commit}`], timeoutS)).rc !== 0) {
			throw reuseRefuse(`the candidate ${candidate.slice(0, 12)} is not in ${opts.repo}`);
		}
		let digest: string;
		try {
			digest = await bindDiffHash(env, opts.repo, existing.parent, candidate, timeoutS);
		} catch (error) {
			throw reuseRefuse(`the candidate diff could not be read: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (!originalProofMatches(digest, review.diffSha256)) {
			throw reuseRefuse("the candidate diff no longer matches the recorded approval digest, so the candidate is stale or edited");
		}
		reuse = { candidate, base: existing.parent, diffSha256: review.diffSha256 };
		event(existing, `reuse staged for ${candidate.slice(0, 12)} on ${existing.parent.slice(0, 12)} diff ${review.diffSha256.slice(0, 12)}`);
	}

	// Keep what the attempt built before anything is removed.
	const ref = `refs/omp-kit/pipeline/${existing.bead}/attempt${String(attempt)}`;
	let saved = false;
	for (const checkout of existing.checkouts.filter((entry) => entry.role === "builder")) {
		if (!existsSync(checkout.path)) continue;
		const head = await runGit(env, checkout.path, ["rev-parse", "--verify", "HEAD"], timeoutS);
		const kept = head.rc === 0 && (await runGit(env, opts.repo, ["fetch", "--no-tags", "--quiet", checkout.path, `+HEAD:${ref}`], timeoutS)).rc === 0;
		if (!kept) throw refuse(`the head of builder checkout ${checkout.name} could not be saved as ${ref}`);
		saved = true;
		event(existing, `saved builder checkout ${checkout.name} head ${head.stdout.trim().slice(0, 12)} as ${ref}`);
		const keepWork = await keepBuilderWork(env, existing, checkout, timeoutS);
		if (!keepWork.keep) continue;
		await removeCheckout(env, existing, path, checkout, keepWork.snapshot, opts.repo, timeoutS, undefined, ref);
	}
	if (!saved && candidate !== null && (await runGit(env, opts.repo, ["cat-file", "-e", `${candidate}^{commit}`], timeoutS)).rc === 0) {
		const made = await runGit(env, opts.repo, ["update-ref", ref, candidate], timeoutS);
		if (made.rc === 0) event(existing, `saved candidate ${candidate.slice(0, 12)} as ${ref}`);
	}

	if (decision?.split) await recordSplit(env, opts.repo, opts.bead, decision.text, seat, timeoutS);
	if (decision !== null) event(existing, decision.text);
	if (status === "blocked") {
		const reopen = await brRun(env, opts.repo, ["update", existing.bead, "--status", "open", "--assignee", "", "--transition-comment", `pipeline run --new-attempt: attempt ${String(attempt + 1)} replaces ${existing.state}`, "--actor", seat], timeoutS);
		if (reopen.rc !== 0) throw refuse(`the tracker would not reopen the blocked bead (rc ${String(reopen.rc)}): ${reopen.stderr.slice(0, 200)}`);
		event(existing, `reopened ${existing.bead} blocked -> open for attempt ${String(attempt + 1)}`);
	}
	event(existing, `archived as ${archive}; attempt ${String(attempt + 1)} starts`);
	writeLedgerAtomic(path, existing);
	renameSync(path, archive);
	// A cancel request left by the archived attempt never applies to the new one.
	try {
		unlinkSync(cancelRequestPath(path));
	} catch {
		// None was left.
	}
	return { attempt: attempt + 1, reuse };
}

/** Paths base..head touches that neither the bead's declared paths nor its changelog fragment cover (none when no paths are declared). */
async function reusePathsOutside(env: Env, repo: string, base: string, head: string, paths: readonly string[], bead: string, timeoutS: number): Promise<string[]> {
	if (paths.length === 0) return [];
	const listed = await runGit(env, repo, ["diff", "--name-only", "--no-renames", base, head], timeoutS);
	if (listed.rc !== 0) throw new PipelineRefusal("BLOCKED:reuse-candidate-missing", `the paths of ${head.slice(0, 12)} could not be read (rc ${String(listed.rc)})`);
	const fragment = fragmentPathFor(bead);
	return listed.stdout.split("\n").map((line) => line.trim()).filter((path) => path !== "" && path !== fragment && !paths.some((owned) => declaredCovers(owned, path)));
}

/** `git patch-id --stable` of base..head, or null when the diff is empty. */
async function stablePatchId(env: Env, cwd: string, base: string, head: string, timeoutS: number): Promise<string | null> {
	const diff = await runGit(env, cwd, ["diff", "--full-index", "--binary", base, head], timeoutS);
	if (diff.rc !== 0) throw new Error(`git diff ${base.slice(0, 12)}..${head.slice(0, 12)} rc ${String(diff.rc)}`);
	if (diff.stdout === "") return null;
	const id = await sh([bin(env, "PIPELINE_GIT", "git"), "patch-id", "--stable"], { cwd, env: noReplaceEnv(env), timeoutS, stdin: diff.stdout });
	const first = id.stdout.trim().split(/\s+/)[0] ?? "";
	if (id.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(first)) throw new Error(`git patch-id rc ${String(id.rc)}`);
	return first;
}

/**
 * Adopt a staged reuse source into the new attempt (ompkit-zakmy): the
 * archived candidate becomes this attempt's candidate with no builder spawn.
 * On the same parent it is adopted as-is; when origin/main moved past the
 * archived base it is re-parented with a clean merge-tree cherry-pick, and
 * any conflict or byte change refuses (BLOCKED:reuse-conflict /
 * BLOCKED:reuse-mismatch) with nothing landed. The fresh reviewer below
 * binds the adopted commit and its digest, never the archived approval.
 */
async function adoptReuseCandidate(ledger: PipelineLedger, env: Env, reuse: ReuseSource, timeoutS: number): Promise<void> {
	const blocked = (code: string, why: string): PipelineRefusal => new PipelineRefusal(code, `reuse-candidate refused for ${ledger.bead}: ${why}; nothing landed`);
	const checkout = ledger.checkouts.find((entry) => entry.role === "builder");
	if (checkout === undefined || !existsSync(checkout.path)) {
		throw blocked("BLOCKED:reuse-checkout-missing", "the new attempt has no builder checkout to adopt the candidate into");
	}
	if ((await runGit(env, ledger.repo, ["cat-file", "-e", `${reuse.candidate}^{commit}`], timeoutS)).rc !== 0) {
		throw blocked("BLOCKED:reuse-candidate-missing", `the archived candidate ${reuse.candidate.slice(0, 12)} is not in ${ledger.repo}`);
	}
	// The build station's path check never runs for an adopted commit, so it runs here, against this attempt's paths.
	const outside = await reusePathsOutside(env, ledger.repo, reuse.base, reuse.candidate, ledger.paths, ledger.bead, timeoutS);
	if (outside.length > 0) throw blocked("BLOCKED:reuse-escapes-paths", `the candidate touches paths outside the bead: ${outside.join(", ")}`);
	const have = await runGit(env, checkout.path, ["fetch", "--no-tags", "--quiet", ledger.repo, reuse.base, reuse.candidate], timeoutS);
	if (have.rc !== 0) throw blocked("BLOCKED:reuse-candidate-missing", `the archived base and candidate could not be brought into the builder checkout (rc ${String(have.rc)})`);
	const gotParent = await runGit(env, checkout.path, ["rev-parse", "--verify", `${reuse.candidate}^`], timeoutS);
	if (gotParent.rc !== 0) throw blocked("BLOCKED:reuse-candidate-missing", "the archived candidate's parent is unreadable");
	let adopted = reuse.candidate;
	if (gotParent.stdout.trim() !== ledger.parent) {
		const merged = await runGit(env, checkout.path, ["merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${reuse.base}`, ledger.parent, reuse.candidate], timeoutS);
		const lines = merged.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
		if (merged.rc === 1) {
			throw blocked("BLOCKED:reuse-conflict", `the archived candidate does not apply cleanly on the new parent ${ledger.parent.slice(0, 12)}${lines.length > 1 ? ` (${lines.slice(1).join(", ").slice(0, 120)})` : ""}`);
		}
		const tree = lines[0] ?? "";
		if (merged.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) {
			throw blocked("BLOCKED:reuse-conflict", `the re-parent merge with the new parent could not be computed (rc ${String(merged.rc)}): ${merged.stderr.slice(0, 160)}`);
		}
		const ident = await runGit(env, checkout.path, ["show", "-s", "--format=%an%n%ae%n%aD%n%cn%n%ce", reuse.candidate], timeoutS);
		const body = await runGit(env, checkout.path, ["show", "-s", "--format=%B", reuse.candidate], timeoutS);
		const [authorNameRaw, authorEmailRaw, authorDateRaw, committerNameRaw, committerEmailRaw] = ident.stdout.split("\n");
		const authorName = authorNameRaw?.trim() === "" ? undefined : authorNameRaw?.trim();
		const authorEmail = authorEmailRaw?.trim() === "" ? undefined : authorEmailRaw?.trim();
		const authorDate = authorDateRaw?.trim() === "" ? undefined : authorDateRaw?.trim();
		const committerName = committerNameRaw?.trim() === "" ? undefined : committerNameRaw?.trim();
		const committerEmail = committerEmailRaw?.trim() === "" ? undefined : committerEmailRaw?.trim();
		const message = body.stdout.trimEnd();
		if (ident.rc !== 0 || body.rc !== 0 || authorName === undefined || authorEmail === undefined || authorDate === undefined || committerName === undefined || committerEmail === undefined || message === "") {
			throw blocked("BLOCKED:reuse-conflict", "the archived candidate's identity and message could not be read");
		}
		const made = await sh([bin(env, "PIPELINE_GIT", "git"), "commit-tree", tree, "-p", ledger.parent, "-m", message], {
			cwd: checkout.path,
			env: { ...noReplaceEnv(env), GIT_AUTHOR_NAME: authorName, GIT_AUTHOR_EMAIL: authorEmail, GIT_AUTHOR_DATE: authorDate, GIT_COMMITTER_NAME: committerName, GIT_COMMITTER_EMAIL: committerEmail },
			timeoutS,
		});
		const next = made.stdout.trim();
		if (made.rc !== 0 || !/^[0-9a-f]{40,64}$/.test(next)) {
			throw blocked("BLOCKED:reuse-conflict", `the re-parented commit could not be created (rc ${String(made.rc)}): ${made.stderr.slice(0, 160)}`);
		}
		adopted = next;
		event(ledger, `re-parented reused candidate ${reuse.candidate.slice(0, 12)} onto ${ledger.parent.slice(0, 12)} as ${adopted.slice(0, 12)}`);
	}
	// On the archived base the adopted diff must be the approved bytes. A re-parented
	// commit's index lines and offsets differ whenever main touched the same files
	// elsewhere, so it must carry the same change instead: the same stable patch-id.
	// An emptied patch (main already holds the change) has no patch-id and is refused.
	const readFailed = (error: unknown): never => {
		throw blocked("BLOCKED:reuse-mismatch", `the adopted diff could not be read: ${error instanceof Error ? error.message : String(error)}`);
	};
	const bound = await bindDiffHash(env, checkout.path, ledger.parent, adopted, timeoutS).catch(readFailed);
	if (adopted === reuse.candidate) {
		if (bound !== reuse.diffSha256) {
			throw blocked("BLOCKED:reuse-mismatch", `the adopted commit changes the approved bytes (${reuse.diffSha256.slice(0, 12)} -> ${bound.slice(0, 12)}), so it needs a new build and review`);
		}
	} else {
		const approved = await stablePatchId(env, checkout.path, reuse.base, reuse.candidate, timeoutS).catch(readFailed);
		const replayed = await stablePatchId(env, checkout.path, ledger.parent, adopted, timeoutS).catch(readFailed);
		if (approved === null || replayed === null || approved !== replayed) {
			throw blocked("BLOCKED:reuse-mismatch", `the re-parented commit does not carry the approved change (patch-id ${approved?.slice(0, 12) ?? "none"} -> ${replayed?.slice(0, 12) ?? "none"}), so it needs a new build and review`);
		}
	}
	const moved = await runGit(env, checkout.path, ["checkout", "--quiet", "--detach", adopted], timeoutS);
	if (moved.rc !== 0) throw blocked("BLOCKED:reuse-checkout-missing", `the builder checkout could not move to the adopted commit (rc ${String(moved.rc)})`);
	if (adopted !== reuse.candidate) {
		const brought = await runGit(env, ledger.repo, ["fetch", "--no-tags", "--quiet", checkout.path, adopted], timeoutS);
		if (brought.rc !== 0) throw blocked("BLOCKED:reuse-candidate-missing", `the re-parented commit could not be fetched into ${ledger.repo} (rc ${String(brought.rc)})`);
	}
	ledger.shas.candidate = adopted;
	ledger.shas.diff = bound;
	ledger.roles.builder = {
		...blankRole(ledger.labels.builder, ledger.models.builder),
		outcome: "DONE",
		candidateSha: adopted,
		attempt: ledger.attempt,
		workspace: checkout.path,
		calls: 0,
		tokens: 0,
	};
	// The pre-review format gate answers a malformed commit with a rework round, which here would rebuild what the
	// operator asked to reuse: a malformed adopted commit (no single `Bead:` trailer, a missing fragment) refuses instead.
	const malformed = await commitFormatProblem(ledger, env, timeoutS);
	if (malformed !== null) {
		ledger.shas.candidate = null;
		ledger.shas.diff = null;
		throw blocked("BLOCKED:reuse-format", `the adopted commit is not well formed (${malformed}); fix its message or fragment and name it again`);
	}
	delete ledger.landReviewReady;
	delete ledger.landHadRefusal;
	delete ledger.reuseSource;
	event(ledger, `reused approved candidate ${reuse.candidate.slice(0, 12)} as ${adopted.slice(0, 12)} without a rebuild; a fresh review binds it next`);
}

async function cancelSeatRun(scope: SeatRunScope, ledger: PipelineLedger, opts: PipelineRunOptions, env: Env, error: unknown): Promise<PipelineResult> {
	// Abort kills the groups owned by this job; join them before giving up custody.
	await Promise.allSettled(scope.children);
	const path = ledgerPathFor(opts.resultDir, ledger.bead);
	const state = guardedLedgerRead(path)?.state;
	if (state !== undefined && isTerminal(state)) throw error; // Another outcome won the race.
	const timeoutS = opts.timeoutS ?? Number(env["PIPELINE_TIMEOUT_S"] ?? DEFAULT_TIMEOUT_S);
	const cancel = { by: ledger.seat, reason: "conveyor seat job cancelled", attempt: ledger.attempt, checkout: scope.checkoutInFlight, killed: scope.checkoutInFlight !== undefined };
	delete ledger.driver; // The seat is still alive, but no longer drives this attempt.
	// An unpublished ledger has taken no custody. Record the cancel without touching the tracker.
	if (state === undefined) {
		ledger.reservation.released = true;
		ledger.events[0] = `seat ${ledger.seat} cancelled before admission`;
	} else atomicReplaceBytes(cancelRequestPath(path), Buffer.from(`${JSON.stringify({ ...cancel, at: new Date().toISOString() })}\n`), LEDGER_DURABILITY);
	const problems = await seatRunScope.run({ cwd: scope.cwd, children: scope.children },
		() => cancelLedger(env, ledger, path, cancel, timeoutS, state !== undefined));
	if (cancel.checkout !== undefined && problems.length > 0 && !ledger.state.startsWith("CANCELLED:")) {
		writeLedgerAtomic(path, ledger); // Leave a retryable request, not a live seat driver.
		throw new Error(problems.join("; "));
	}
	return {
		bead: ledger.bead, state: ledger.state, ledgerPath: path, landedSha: ledger.shas.landed,
		verifierOutcome: null, tokensTotal: ledger.tokensTotal,
		detail: problems.length === 0 ? cancel.reason : `${cancel.reason}; cleanup incomplete: ${problems.join("; ")}`,
	};
}

/**
 * A run killed by SIGTERM/SIGINT releases its hold before it exits (crash-only: a SIGKILL leaves the ledger record the rerun
 * releases). A run cancelled under it (CANCELADMIT1) stops at its next ledger write and reports the cancelled state.
 */
export async function runBeadPipeline(opts: PipelineRunOptions): Promise<PipelineResult> {
	let disarm = (): void => {};
	let driver: DriverLease | undefined = opts.driverLease;
	const env = { ...(opts.env ?? cleanEnv(process.env)) };
	const scope: SeatRunScope | undefined = opts.signal === undefined
		? undefined : { cwd: opts.repo, signal: opts.signal, children: new Set(), checkoutNonce: randomUUID() };
	try {
		const captured = liveDiagnosticOverride(env);
		if (captured !== null && invocationIsLive(env)) throw new PipelineRefusal("admit:diagnostic-override", `live invocation refuses diagnostic override ${captured}; remove ${captured} and run the installed release without diagnostic overrides`);
		env["PIPELINE_CALLER_OVERRIDE"] = captured ?? "";
		env["PIPELINE_OMP"] = resolveOmpBin(env);
		const path = ledgerPathFor(opts.resultDir, opts.bead);
		mkdirSync(opts.resultDir, { recursive: true });
		if (driver === undefined) {
			const acquired = await acquireDriverLease({ resultDir: opts.resultDir, ledgerPath: path, bead: opts.bead });
			if (!acquired.ok) throw new PipelineRefusal(acquired.code, acquired.message);
			driver = acquired.driver;
		}
		const fd = driver.lease.fd;
		const drive = () => runBeadPipelineArmed(opts, env, fd, (fn) => { disarm = fn; });
		return await (scope === undefined ? drive() : seatRunScope.run(scope, drive));
	} catch (error) {
		if (scope?.ledger !== undefined && (scope.signal?.aborted || scope.checkoutInFlight !== undefined)) {
			return await cancelSeatRun(scope, scope.ledger, opts, env, error);
		}
		if (!(error instanceof PipelineCancelled)) throw error;
		const path = ledgerPathFor(opts.resultDir, opts.bead);
		const ledger = readLedger(path);
		// Checkouts this run made after the cancel swept: remove them here, the only place that knows them.
		const lateTimeoutS = opts.timeoutS ?? DEFAULT_TIMEOUT_S;
		for (const late of error.late) {
			let snapshot: SealedSnapshot | null = null;
			if (late.role === "builder") {
				if (ledger === null) continue;
				const kept = await keepBuilderWork(env, ledger, late, lateTimeoutS);
				if (!kept.keep) continue;
				snapshot = kept.snapshot;
			}
			await removeCheckout(env, ledger, path, late, snapshot, opts.repo, lateTimeoutS, `late checkout ${late.name} made by the cancelled run`);
		}
		if (ledger !== null && error.late.length > 0) writeLedgerAtomic(path, ledger);
		return {
			bead: opts.bead,
			state: error.state,
			ledgerPath: path,
			landedSha: ledger?.shas.landed ?? null,
			verifierOutcome: null,
			tokensTotal: ledger?.tokensTotal ?? null,
			detail: `cancelled while running (${error.state}); this run stopped at its next ledger write`,
		};
	} finally {
		disarm();
		releaseDriverLease(driver);
	}
}

async function runBeadPipelineArmed(opts: PipelineRunOptions, env: Env, leaseFd: number, onArm: (disarm: () => void) => void): Promise<PipelineResult> {
	const timeoutS = opts.timeoutS ?? Number(env["PIPELINE_TIMEOUT_S"] ?? String(DEFAULT_TIMEOUT_S)) ?? DEFAULT_TIMEOUT_S;
	const path = ledgerPathFor(opts.resultDir, opts.bead);
	let existing = guardedLedgerRead(path);
	const archives = existing === null || opts.newAttempt ? archivedDispatches(path, opts.bead, readLedger) : [];
	let nextAttempt: number | undefined;
	let recoveredSizing: SizingDecision | null = null;
	let pendingReuse: ReuseSource | null = null;
	if (existing === null && archives.length > 0) {
		// A stop between archive and fresh ledger write cannot reset the dispatch count.
		if (!opts.newAttempt) throw retryRefusal(opts.bead, "archived dispatches exist without a live ledger; use --new-attempt");
		if (opts.reuseCandidate) throw retryRefusal(opts.bead, "candidate reuse needs a terminal live ledger");
		const fields = await readBeadFields(env, opts.bead, timeoutS, opts.repo);
		if (fields.status !== "open") throw retryRefusal(opts.bead, "recovery from archive needs an open bead");
		recoveredSizing = await retrySizing(env, opts, timeoutS, fields.sizing, archives, null);
		nextAttempt = archives.at(-1)!.number + 1;
	} else if (existing === null && opts.splitInto?.length) throw retryRefusal(opts.bead, "--split-into needs an earlier dispatch");
	if (existing !== null && opts.newAttempt === true) {
		const prepared = await prepareNewAttempt(env, existing, path, opts, timeoutS, archives);
		nextAttempt = prepared.attempt;
		pendingReuse = prepared.reuse;
		existing = null;
	} else if (existing !== null && !isTerminal(existing.state) && readCancelRequest(path, existing.attempt) !== null) {
		// A cancel was requested for this attempt and not finished (its driver was killed before marking it): nothing may continue the run.
		return {
			bead: existing.bead,
			state: existing.state,
			ledgerPath: path,
			landedSha: existing.shas.landed,
			verifierOutcome: null,
			tokensTotal: existing.tokensTotal,
			detail: `a cancel is pending for attempt ${String(existing.attempt)}; nothing ran. Finish it with pipeline cancel --bead ${existing.bead}`,
		};
	} else if (existing !== null && isTerminal(existing.state)) {
		const hint = existing.state === "CLOSED" ? "" : `; to retry, run pipeline run --bead ${existing.bead} --new-attempt (archives this ledger, starts attempt ${String(existing.attempt + 1)})`;
		let detail = `ledger already terminal (${existing.state}); no model call, nothing re-ran${hint}`;
		// A terminal run whose release was refused still names a hold: retry it, so the paths stop blocking the line. A
		// cancelled run's hold is `pipeline cancel`'s to release, after it has seen the driver gone, never a replay's.
		if (!existing.state.startsWith("CANCELLED:") && !existing.reservation.released && existing.reservation.paths.length > 0) {
			const failure = await releaseReservation(env, existing, timeoutS);
			writeLedgerAtomic(path, existing);
			detail = `${detail}; ${failure === null ? "released the hold its ledger still named" : failure}`;
		}
		// An interruption between the terminal write and custody release leaves checkouts on disk. Release them here, so a
		// finished run never strands files; keepBuilderWork still proves any unique bytes are snapshotted first.
		if (existing.checkouts.some((entry) => existsSync(entry.path))) {
			await releaseCustody(env, existing, path, timeoutS);
			writeLedgerAtomic(path, existing);
			detail = `${detail}; checkout cleanup attempted; see the ledger for retained checkouts`;
		}
		return {
			bead: existing.bead,
			state: existing.state,
			ledgerPath: path,
			landedSha: existing.shas.landed,
			verifierOutcome: existing.roles.verifier.outcome === "PENDING" ? null : existing.roles.verifier.outcome,
			tokensTotal: existing.tokensTotal,
			detail,
		};
	}
	const seat = seatOf(opts, env);
	const lead = (opts.lead ?? env["PIPELINE_LEAD"] ?? seat).trim() || seat;
	const scope = seatRunScope.getStore();
	function armSeatLedger(ledger: PipelineLedger): void {
		if (scope === undefined) return;
		scope.ledger = ledger;
		scope.signal?.throwIfAborted();
	}
	let ledger: PipelineLedger;
	let resumedDeferral: ResumedDeferral | null = null;
	if (existing !== null) {
		ledger = existing;
		armSeatLedger(ledger);
		ledger.updatedAt = new Date().toISOString();
		// RESUMEMODEL1: explicit resume flags move pending roles onto the named
		// models before the run continues; recorded models survive otherwise.
		applyResumeModels(ledger, opts);
		const explicitSecondReviewer = (opts.secondReviewer ?? env["PIPELINE_SECOND_REVIEWER"] ?? "").trim(); if (explicitSecondReviewer !== "") ledger.secondReview = recordRequestedReviewer(ledger.secondReview ?? secondReviewChain({ mode: "off", flag: false, reviewedBy: null, checkedBy: null }), explicitSecondReviewer);
		if (opts.requireDistinctReviewLab && ledger.reviewLabRules === undefined) {
			ledger.reviewLabRules = modelLabsFor(env)?.labs ?? {};
		}
		// A crash may interrupt handoff after the builder changed models. The
		// pending reviewer can change; an already-recorded reviewer cannot.
		if (ledger.reviewLabRules !== undefined && ledger.roles.builder.outcome === "DONE"
			&& ledger.roles.reviewer.outcome === "PENDING"
			&& reviewerModelRefusal(ledger, ledger.models.reviewer) !== null) {
			advanceRoleModel(ledger, "reviewer", "lab");
		}
		if (isDeferred(ledger.state)) {
			// A deferred tick appends no ledger event: the wait is carried by deferredTicks, and only the station it left is re-entered.
			const from = ledger.deferredFrom ?? "ADMITTED";
			resumedDeferral = { from, code: ledger.state.slice("DEFERRED:".length), ticks: ledger.deferredTicks ?? 0, codeTicks: ledger.deferredCodeTicks ?? ledger.deferredTicks ?? 0, since: ledger.deferredSince ?? ledger.updatedAt, eventMark: ledger.events.length };
			ledger.state = DEFER_RESUME_STATE[from];
			delete ledger.deferredFrom;
			delete ledger.deferredSince;
			delete ledger.deferredTicks;
			delete ledger.deferredCodeTicks;
			// An admission that waited has built nothing: it starts from the tick's own origin/main.
			if (from === "ADMITTED" && opts.parent !== undefined) {
				ledger.parent = opts.parent;
				delete ledger.fragmentKept;
			}
			// Out of DEFERRED on disk first, so the cap counts it as the in-flight run it is again.
			writeLedgerAtomic(path, ledger);
		} else {
			event(ledger, `resumed from ${ledger.state} with no model call`);
		}
	} else {
		// Parent defaults to the repo's current origin/main; the packet is
		// built from the bead's own fields only, never by a model.
		const parent = opts.parent ?? await resolveParent(env, opts.repo, timeoutS);
		const fields = await readBeadFields(env, opts.bead, timeoutS, opts.repo);
		// DERIVEPATHS1: a bead with no `paths:` line owns the files its acceptance names at the parent.
		if ((opts.paths ?? fields.paths).length === 0) {
			const derivation = await acceptanceDerivation(env, opts.repo, fields.acceptance.boxes, parent, timeoutS);
			fields.derivation = derivation;
			if (derivation.missing.length === 0 && derivation.named > 0) fields.paths = derivation.paths;
		}
		const roles = ["builder", "reviewer", "verifier"] as const;
		const config = opts.requireDistinctReviewLab || roles.some(role => roleModelOverride(role, opts, env) === undefined)
			? modelLabsFor(env) : null;
		const models = {
			builder: resolveRoleModels("builder", opts, env, seat, config),
			reviewer: resolveRoleModels("reviewer", opts, env, seat, config),
			verifier: resolveRoleModels("verifier", opts, env, seat, config),
		};
		const defaultReviewer = config?.roles.reviewer !== undefined && roleModelOverride("reviewer", opts, env) === undefined;
		const reviewLabRules = opts.requireDistinctReviewLab || defaultReviewer ? config?.labs ?? {} : undefined;
		if (defaultReviewer && reviewLabRules !== undefined) {
			const selected = selectDistinctReviewerModel(models.builder[0] as string, models.reviewer, reviewLabRules);
			if (selected.index > 0) models.reviewer.unshift(...models.reviewer.splice(selected.index, 1));
		}
		ledger = newLedger({ ...opts, parent, paths: opts.paths ?? fields.paths, derived: fields.derivation?.entries, attempt: nextAttempt ?? opts.attempt }, env, seat, lead, models, reviewLabRules);
		armSeatLedger(ledger);
		// `--paths` widens what the run owns, exactly as it does for the ledger and at land.
		fields.newPaths = await acceptanceUncoveredAtParent(env, opts.repo, opts.bead, opts.paths ?? fields.paths, fields.acceptance.boxes, parent, timeoutS); fields.plantParentProblem = await plantedParentProblemAtParent(env, opts.repo, fields.plantParentDecl, fields.acceptance.boxes, parent, timeoutS);
		const admiss = admissibility(fields);
		event(ledger, acceptanceBaseline(fields.sizing.acceptanceText));
		if (pendingReuse !== null) ledger.reuseSource = pendingReuse; // A deferred run can still adopt the candidate.
		if (recoveredSizing?.split) await recordSplit(env, opts.repo, opts.bead, recoveredSizing.text, seat, timeoutS);
		if (recoveredSizing !== null) event(ledger, recoveredSizing.text);
		const refusal: { state: PipelineState; detail: string } | null = admiss.ok
			? packetBudgetProblem(ledger, fields.acceptance, opts.resultDir)
			: { state: "BLOCKED:needs-spec", detail: admiss.reason };
		if (refusal !== null) {
			ledger.state = refusal.state;
			const reason = admiss.ok ? `refused before any claim, checkout or spawn: ${refusal.detail}` : `not admissible: ${refusal.detail}`;
			event(ledger, reason);
			writeLedgerAtomic(path, ledger);
			await blockedComment(env, ledger, refusal.state, refusal.detail, timeoutS);
			writeLedgerAtomic(path, ledger);
			return {
				bead: ledger.bead,
				state: ledger.state,
				ledgerPath: path,
				landedSha: null,
				verifierOutcome: null,
				tokensTotal: null,
				detail: reason,
			};
		}
		writeLedgerAtomic(path, ledger);
	}
	try {
		assertIndependence(ledger);
	} catch (error) {
		if (error instanceof PipelineRefusal) return terminal(env, ledger, path, `BLOCKED:${error.code}`, error.message, timeoutS);
		throw error;
	}
	const finish = (state: PipelineState, detail: string): Promise<PipelineResult> => terminal(env, ledger, path, state, detail, timeoutS);
	const persist = (): void => writeLedgerAtomic(path, ledger);
	roleLeases.set(ledger, leaseFd);
	const deferHere = (deferral: Deferral): Promise<PipelineResult> => deferOrBlock({ env, ledger, path, timeoutS, resumed: resumedDeferral }, deferral);
	if (scope === undefined) setActiveInterruptedStation(null);
	if (scope === undefined) onArm(armSignalRelease(async () => {
		const cancel = readCancelRequest(path, ledger.attempt);
		if (cancel !== null) {
			// Stop every role group this driver started before acknowledging: the CANCELLED ledger written next is then
			// `pipeline cancel`'s evidence that the roles are gone, not just that the ledger changed.
			event(ledger, `cancel: SIGKILLed ${String(killLiveGroups())} live role group(s) before acknowledging`);
			await cancelLedger(env, ledger, path, cancel, timeoutS, false);
			return;
		}
		event(ledger, "termination signal: releasing the run's hold before exit");
		if (interruptActiveStation(ledger, terminationSignalReceived() ?? "SIGTERM", resumedDeferral)) persist();
		await releaseReservation(env, ledger, timeoutS);
		persist();
	}));
	// An unreadable start time is recorded as "", which `pipeline cancel` treats as unprovable and refuses to signal.
	const me = await incarnation(process.pid);
	ledger.driver = { pid: process.pid, start: me?.start ?? "", shared: scope !== undefined || opts.sharedDriver === true };
	persist();
	try {
		// Fresh admit reads the bead's fields once up front (one br show);
		// resume and later stations re-read them (one br show each).
		// Subprocesses, not model calls, so re-reading is cheap and keeps
		// the ledger the only custody.
		if (ledger.state === "ADMITTED") {
			if (existing !== null) {
				// A killed run's admit may have reserved: release it before admit reserves again, never stack a second set. A hold whose
				// reserve the Board never confirmed (pending) is not released unproven: admit's reserve below settles it as the same holder.
				if (ledger.reservation.pending !== true) {
					const stale = await releaseReservation(env, ledger, timeoutS);
					if (stale !== null) {
						// The Board could not prove or take the release (no local proof for the claim epoch, or no answer): the hold stays recorded and the next tick releases again.
						if (boardTransient(stale)) return deferHere({ code: "board-unavailable", blocked: "BLOCKED:reservation", detail: `a killed run's hold could not be released yet: ${stale}`, from: "ADMITTED", keepHold: true });
						return finish("BLOCKED:reservation", `a killed run's hold could not be released, so no second set is reserved: ${stale}`);
					}
				}
				persist();
			}
			setActiveInterruptedStation(INTERRUPTED.admission);
			const gates = await admissionGates(ledger, env, { timeoutS, resultDir: opts.resultDir });
			if (!gates.ok) {
				return gates.defer === true
					? deferHere({ code: gates.code, blocked: `BLOCKED:${gates.code}`, detail: gates.detail, from: "ADMITTED" })
					: finish(`BLOCKED:${gates.code}`, gates.detail);
			}
			event(ledger, `gates: ${gates.detail}; ${await sbhAdvisory(env, timeoutS)}`);
			const admitted = await admit(ledger, env, { timeoutS, resultDir: opts.resultDir });
			if (!admitted.ok) {
				return admitted.defer === true
					? deferHere({ code: admitted.code, blocked: admitted.blocked ?? `BLOCKED:${admitted.code}`, detail: admitted.detail, from: "ADMITTED", release: "claim", ...(admitted.keepHold === true ? { keepHold: true } : {}) })
					: finish(`BLOCKED:${admitted.code}`, admitted.detail);
			}
			ledger.state = "BUILDING";
			writeLedgerAtomic(path, ledger);
		}
		if (ledger.reservation.pending === true) {
			// A resume found a reserve that may or may not have happened: release it as its holder, then reserve once.
			const pending = ledger.reservation;
			await moveReservation(ledger, env, pending.holder, [...pending.paths], timeoutS, persist, pending.holder === ledger.seat ? (ledger.state === "LANDING" ? "LANDING" : "RESERVING") : null);
			persist();
		}
		// RESUMEHOLD1 (ompkit-z0cux): a continued builder round re-takes a released hold under its holder, or refuses as a fresh admit would.
		if (existing !== null && (resumedDeferral === null || resumedDeferral.from === "BUILDING" || resumedDeferral.from === "REVIEWING") && (ledger.state === "BUILDING" || ledger.state === "REVIEWING") && ledger.reservation.released && ledger.reservation.paths.length > 0) { await moveReservation(ledger, env, ledger.reservation.holder, [...ledger.reservation.paths], timeoutS, persist); persist(); }
		const fields = await readBeadFields(env, ledger.bead, timeoutS, ledger.repo);
		ensureBoxes(ledger, fields.acceptance);
		const acceptance: BeadAcceptance = fields.acceptance;
		event(ledger, `acceptance: ${acceptance.boxes.map((box) => box.label).join(",")}`);
		// Every pre-review step (the commit-format check, the ratchet, the control proof, the review packet) reads the builder checkout. A
		// resume can find it gone when an interrupted release removed it before the ledger said so: refusing by name beats an ENOENT.
		const builderAt = ledger.checkouts.find((entry) => entry.role === "builder");
		if ((ledger.state === "BUILDING" || ledger.state === "REVIEWING") && builderAt !== undefined && ledger.shas.candidate !== null && !existsSync(builderAt.path)) {
			return finish("BLOCKED:no-builder-checkout", `the builder checkout ${builderAt.path} is gone (custody released it); the reviewed candidate ${ledger.shas.candidate.slice(0, 12)} cannot be judged without it`);
		}
		// A resume between a re-parent rework decision and its builder's result has no in-memory reason: the last re-parent record keeps it.
		const lastReparent = ledger.reparents.at(-1);
		const resumedReason = lastReparent?.outcome === "rework" ? (lastReparent.reason ?? undefined) : undefined;
		// --reuse-candidate (ompkit-zakmy): the staged archived candidate is
		// adopted with no builder spawn, on this run or on the resume after a
		// deferral; the pre-review checks, fresh review, replay, reserve and
		// land below all run against it as usual.
		if (ledger.state === "BUILDING" && ledger.shas.candidate === null && ledger.reuseSource !== undefined) {
			await adoptReuseCandidate(ledger, env, ledger.reuseSource, timeoutS);
			writeLedgerAtomic(path, ledger);
		}
		if (ledger.state === "BUILDING" && ledger.shas.candidate === null) {
			setActiveInterruptedStation(INTERRUPTED.building);
			try {
				await builderStation(ledger, env, { timeoutS, resultDir: opts.resultDir, acceptance, ...(resumedReason === undefined ? {} : { reworkReason: resumedReason }) });
			} catch (error) {
				if (error instanceof PipelineRefusal && error.code === "PROVIDER_REFUSAL") {
					return finish("PARKED:provider-refusal", error.message);
				}
				throw error;
			}
			writeLedgerAtomic(path, ledger);
		}
		let reworks = (ledger.roles.reviewer.outcome === "REWORK" ? 1 : 0) + ledger.reparents.filter((entry) => entry.outcome === "rework").length;
		// A custody move that waited on the Board resumes after the review and replay it already passed: neither runs again.
		let approvedResume = resumedDeferral?.from === "RESERVING";
		// A replay that missed at the candidate and the parent alike waited: the reviewed candidate is kept, so it re-runs the replay only.
		let replayResume = resumedDeferral?.from === "REPLAYING";
		// Back to a fresh builder: a reviewer REWORK, a candidate refused before review, or a re-parent the reviewed
		// bytes did not survive. Resolves to the result when the round ends the run, else null once the new candidate is built.
		const reworkRound = async (reason: string | undefined, fromLand: boolean): Promise<PipelineResult | null> => {
			ledger.attempt += 1;
			// CLAIMRELLBL1: remember the earlier builder label so the terminal claim release still finds a bead claimed under it.
			ledger.priorBuilders = [...(ledger.priorBuilders ?? []), ledger.labels.builder];
			ledger.labels.builder = `${ledger.seat}-builder-${ledger.bead}-r${reworks}`;
			ledger.roles.builder = blankRole(ledger.labels.builder, ledger.models.builder);
			ledger.shas.candidate = null;
			ledger.shas.diff = null;
			delete ledger.prCi;
			ledger.state = "BUILDING";
			event(ledger, `rework round ${reworks}: rebuilding as ${ledger.labels.builder}`);
			if (fromLand) await reopenForReparentRework(env, ledger, reason, timeoutS);
			if (!ledger.reservation.released && ledger.reservation.paths.length > 0) {
				// The rework builder runs under a new label: its hold must follow it.
				try {
					await moveReservation(ledger, env, ledger.labels.builder, [...ledger.reservation.paths], timeoutS, persist);
				} catch (error) {
					if (error instanceof PipelineRefusal) return finish(error.code as PipelineState, error.message);
					throw error;
				}
			}
			writeLedgerAtomic(path, ledger);
			setActiveInterruptedStation(INTERRUPTED.building);
			try {
				await builderStation(ledger, env, { timeoutS, resultDir: opts.resultDir, acceptance, ...(reason === undefined ? {} : { reworkReason: reason }) });
			} catch (error) {
				if (error instanceof PipelineRefusal && error.code === "PROVIDER_REFUSAL") {
					return finish("PARKED:provider-refusal", error.message);
				}
				throw error;
			}
			writeLedgerAtomic(path, ledger);
			return null;
		};
		// Review, replay, reserve, land. A land that finds the reviewed bytes cannot survive a moved origin/main
		// goes back to a builder on the new tip, and the new candidate runs the whole cycle again.
		for (;;) {
			for (;;) {
				if (!approvedResume && !replayResume && (ledger.state === "BUILDING" || ledger.state === "REVIEWING")) {
					let vote: "approve" | "rework";
					let reviewerReason: string | null = null;
					// A malformed candidate goes back to its builder before any reviewer is spawned.
					const formatProblem = await commitFormatProblem(ledger, env, timeoutS);
					const ratchetProblem = formatProblem === null ? await kitlibRatchetProblem(ledger, env, timeoutS) : null;
					const redProblem = formatProblem === null && ratchetProblem === null ? await controlRedProblem(ledger, env, acceptance, timeoutS) : null;
					const ceilingProblem = formatProblem === null && ratchetProblem === null && redProblem === null ? await moduleCeilingReworkReason({ parent: ledger.parent, candidate: ledger.shas.candidate, builderCwd: ledger.checkouts.find((entry) => entry.role === "builder")?.path ?? null, ownedPaths: ledger.paths, runGit: (cwd, args) => runGit(env, cwd, args, timeoutS) }) : null;
					let problem = formatProblem ?? ratchetProblem ?? redProblem ?? ceilingProblem ?? (await staleTestRework(ledger, env, timeoutS, (message) => event(ledger, message), { runGit, bringCandidateIntoRepo, checkoutName, bin, awaitCheckoutVisible, shSpawn, sh, refuse: (code, message) => new PipelineRefusal(code, message) })) ?? null;
					let problemKind = formatProblem !== null ? "commit format" : ratchetProblem !== null ? "kitlib ratchet" : redProblem !== null ? "control red-green proof" : ceilingProblem !== null ? "module size ceiling" : "stale test";
					try {
						if (problem === null) {
							setActiveInterruptedStation(INTERRUPTED.reviewing);
							const immutability = await testImmutabilityProblem(ledger, env, acceptance, timeoutS, fields.declaredTestChanges), judged = await reviewerStation(ledger, env, { timeoutS, resultDir: opts.resultDir, acceptance, reworks, extraAcceptance: immutability.lines });
							vote = judged === "approve" ? "approve" : "rework";
							if (judged !== "approve") reviewerReason = judged.rework;
							if (immutability.rework !== null) { vote = "rework"; problem = immutability.rework; problemKind = "test immutability"; const failLine = immutability.lines.find((line) => line.startsWith(TEST_IMMUTABILITY_FAIL_PREFIX)), failFile = failLine === undefined ? "" : failLine.slice(TEST_IMMUTABILITY_FAIL_PREFIX.length).trim(); event(ledger, `test immutability FAIL ${failFile}: reviewer verdict discarded until GATEAPPROVE1's separate approval exists`); }
						} else {
							event(ledger, `${problemKind} refused before review: ${problem}`);
							vote = "rework";
						}
					} catch (error) {
						if (error instanceof PipelineRefusal && error.code === "PROVIDER_REFUSAL") {
							return finish("PARKED:provider-refusal", error.message);
						}
						throw error;
					}
					writeLedgerAtomic(path, ledger);
					if (vote === "approve") break;
					reworks += 1;
					// Planning signal (J-2026-12-09-09, ompkit-all-boxes-z96ru): a bead sized for one round should not
					// need a second, and the round count is the only per-bead evidence of the size the plan got wrong.
					event(ledger, `planning signal: rework round ${reworks}${reworks === 1 ? " (a bead sized for one round should not need a second)" : ""}`);
					if (reworks > 2) {
						return finish("BLOCKED:rework-exhausted", `planning-too-big: ${reworks} rework rounds - a bead that needs more than two rounds was too big when it was written, so split it or cut its acceptance to boxes one builder can satisfy; ${problem === null ? "reviewer asked for a third rework" : `the candidate was refused before review a third time (${problemKind}): ${problem}`}`);
					}
					const sent = await reworkRound(problem ?? reviewerReason ?? undefined, false);
					if (sent !== null) return sent;
				} else {
					break;
				}
			}
			// A reviewer APPROVE is acted on only when the driver's own replay is
			// green: replay the acceptance, control and planted failure in a fresh
			// checkout at the candidate before the in-review comment or the land.
			if (!approvedResume && (ledger.state === "REVIEWING" || ledger.state === "BUILDING")) {
				try {
					let serial: number | undefined;
					if (replayResume) {
						// The wait kept its replay checkout: remove it, or name the next one past the ones that stay.
						const remaining = await removeReplayCheckouts(ledger, env, timeoutS);
						serial = ledger.reparents.length + remaining;
					}
					setActiveInterruptedStation(INTERRUPTED.replaying);
					await replayEvidence(ledger, env, { timeoutS, resultDir: opts.resultDir, acceptance, parentCheck: true, ...(serial === undefined ? {} : { serial }) });
					delete ledger.replayEnv;
				} catch (error) {
					if (error instanceof PipelineRefusal && error.code.startsWith("BLOCKED:")) {
						return finish(error.code as PipelineState, error.message);
					}
					throw error;
				}
				writeLedgerAtomic(path, ledger);
			}
			approvedResume = false;
			replayResume = false;
			if (ledger.state === "REVIEWING" || ledger.state === "BUILDING") {
				setActiveInterruptedStation(INTERRUPTED.reserving);
				try {
					await reserveDiffPaths(ledger, env, timeoutS, persist);
				} catch (error) {
					if (error instanceof PipelineRefusal && error.code.startsWith("BLOCKED:")) {
						return finish(error.code as PipelineState, error.message);
					}
					throw error;
				}
				writeLedgerAtomic(path, ledger);
			}
			if (ledger.state === "REVIEWING" || ledger.state === "BUILDING") {
				try {
					await inReviewComment(env, ledger, timeoutS);
				} catch (error) {
					if (error instanceof PipelineRefusal) return finish(error.code.startsWith("BLOCKED:") ? (error.code as PipelineState) : `BLOCKED:${error.code}`, error.message);
					throw error;
				}
				writeLedgerAtomic(path, ledger);
			}
			// A ledger left in LANDING with nothing landed (a land that never finished) lands again; it has no landed SHA to verify.
			if (ledger.state === "REVIEWING" || ledger.state === "BUILDING" || (ledger.state === "LANDING" && ledger.shas.landed === null)) {
				// Every unlanded LANDING entry lands under the seat's hold on the candidate paths, whatever put it here (a deferral that released the hold, an expired hold, an interrupted tick): custody is the reservation actually held, never an in-memory marker.
				if (ledger.state === "LANDING") {
					setActiveInterruptedStation(INTERRUPTED.landing);
					await reserveDiffPaths(ledger, env, timeoutS, persist, "LANDING");
					writeLedgerAtomic(path, ledger);
				}
				ledger.state = "LANDING";
				setActiveInterruptedStation(INTERRUPTED.landing);
				let back: ReparentRework | null;
				try {
					back = await landStation(ledger, env, timeoutS, { acceptance, resultDir: opts.resultDir, persist });
				} catch (error) {
					if (error instanceof PipelineRefusal && (error.code.startsWith("BLOCKED:") || error.code === "PARKED:pr-ci-red")) {
						return finish(error.code as PipelineState, error.message);
					}
					throw error;
				}
				if (back !== null) {
					if (back.kind === "already-published") return finish("BLOCKED:already-published", back.reworkReason);
					reworks += 1;
					if (reworks > 2) {
						return back.kind === "fresh-gate"
							? finish("BLOCKED:land-fresh-gate-red", `land refused: the fresh gate went RED on the reviewed change and the rework budget is spent: ${back.reworkReason}`)
							: finish("BLOCKED:parent-moved", `land refused: origin/main moved to ${back.tip.slice(0, 12)} and the reviewed change needs a rework, but the rework budget is spent: ${back.reworkReason}`);
					}
					ledger.parent = back.tip;
					delete ledger.fragmentKept;
					const sent = await reworkRound(back.reworkReason, true);
					if (sent !== null) return sent;
					continue;
				}
				writeLedgerAtomic(path, ledger);
			}
			break;
		}
		if (ledger.state === "LANDING") {
			setActiveInterruptedStation(INTERRUPTED.verifying);
			try {
				await verifierStation(ledger, env, { timeoutS, resultDir: opts.resultDir, acceptance });
			} catch (error) {
				if (error instanceof PipelineRefusal && (error.code === "PROVIDER_REFUSAL")) {
					return finish("PARKED:provider-refusal", error.message);
				}
				if (error instanceof PipelineRefusal && error.code.startsWith("BLOCKED:")) {
					return finish(error.code as PipelineState, error.message);
				}
				throw error;
			}
			writeLedgerAtomic(path, ledger);
		}
		if (ledger.state === "VERIFYING") {
			const liveBoxes = fields.liveBoxes ?? [];
			if (liveBoxes.length > 0) return parkAwaitingInstall(env, ledger, path, liveBoxes, timeoutS);
			setActiveInterruptedStation(INTERRUPTED.verifying);
			try {
				await closeStation(ledger, env, timeoutS);
			} catch (error) {
				if (error instanceof PipelineRefusal && error.code.startsWith("BLOCKED:")) {
					return finish(error.code as PipelineState, error.message);
				}
				throw error;
			}
			await releaseCustody(env, ledger, path, timeoutS);
			writeLedgerAtomic(path, ledger);
		}
		return {
			bead: ledger.bead,
			state: ledger.state,
			ledgerPath: path,
			landedSha: ledger.shas.landed,
			verifierOutcome: ledger.roles.verifier.outcome === "PENDING" ? null : ledger.roles.verifier.outcome,
			tokensTotal: ledger.tokensTotal,
			detail: ledger.state === "CLOSED" ? `closed at ${ledger.shas.landed}` : `resumed to ${ledger.state}`,
		};
	} catch (error) {
		if (error instanceof PipelineDeferral) return deferHere(error.deferral);
		if (error instanceof PacketError) return finish(packetBlock(error.code), error.message);
		if (error instanceof PipelineRefusal && (error.code === "PROVIDER_REFUSAL" || error.code === "BUDGET_EXHAUSTED" || error.code === ROLE_SCHEMA_REFUSAL_CODE)) {
			return finish(error.code === "PROVIDER_REFUSAL" ? "PARKED:provider-refusal" : error.code === "BUDGET_EXHAUSTED" ? "PARKED:budget-exhausted" : ROLE_SCHEMA_PARK_STATE, error.message);
		}
		if (error instanceof PipelineRefusal && error.code.startsWith("BLOCKED:")) {
			return finish(error.code as PipelineState, error.message);
		}
		if (error instanceof PipelineRefusal) {
			return finish(`BLOCKED:${error.code}`, error.message);
		}
		throw error;
	}
}

/* ------------------------------------------------------------------ */
/* serve / digest / stats                                              */
/* ------------------------------------------------------------------ */

/** What the digest reads from outside the ledgers: the tracker's hand writes per bead and the week's break-glass lands (LANDSTATUS1). */
export interface DigestExtras {
	/** `br audit log` status_changed events by an actor that is not the bead's pipeline seat or its role labels; null when the audit log is unreadable or has no snapshot-bound pipeline provenance. */
	handWrites: Map<string, number | null>;
	breakGlass: { windowDays: number; rows: BreakGlassRow[] };
	snapshot: LedgerSnapshot | null;
}

const BREAK_GLASS_WINDOW_DAYS = 7;
function listLedgers(resultDir: string): PipelineLedger[] | null {
	let entries: string[];
	try {
		entries = readdirSync(resultDir).filter((name) => name.endsWith(".json") && !name.endsWith(".tmp"));
	} catch {
		return null;
	}
	entries.sort();
	const ledgers: PipelineLedger[] = [];
	for (const entry of entries) {
		const ledger = readLedger(join(resultDir, entry));
		if (ledger !== null) ledgers.push(ledger);
	}
	return ledgers;
}

async function handTrackerWrites(ledger: PipelineLedger, env: Env, timeoutS: number): Promise<number | null> {
	let audit: ChildRun;
	try {
		audit = await sh([bin(env, "PIPELINE_BR", "br"), "audit", "log", ledger.bead, "--json"], { cwd: existsSync(ledger.repo) ? ledger.repo : undefined, env, timeoutS: Math.min(timeoutS, 30) });
	} catch {
		return null;
	}
	if (audit.rc !== 0) return null;
	try {
		return auditHandTrackerWrites(ledger, JSON.parse(audit.stdout));
	} catch {
		return null;
	}
}

export async function digestExtras(resultDir: string, env: Env, timeoutS: number): Promise<DigestExtras> {
	const snapshot = snapshotLedgers(resultDir, readLedger);
	const ledgers = snapshot?.current ?? [];
	const handWrites = new Map<string, number | null>();
	for (let at = 0; at < ledgers.length; at += 8) {
		const chunk = ledgers.slice(at, at + 8);
		const counts = await Promise.all(chunk.map((ledger) => handTrackerWrites(ledger, env, timeoutS)));
		chunk.forEach((ledger, index) => handWrites.set(ledger.bead, counts[index] ?? null));
	}
	// Break-glass lands are recorded in the repository they landed in; the ledgers name it. With no ledger yet, the current repository stands in.
	const repos = new Set(ledgers.map((ledger) => ledger.repo).filter((repo) => existsSync(repo)));
	if (repos.size === 0) {
		const top = await runGit(env, process.cwd(), ["rev-parse", "--show-toplevel"], Math.min(timeoutS, 30)).catch(() => null);
		if (top !== null && top.rc === 0 && top.stdout.trim() !== "") repos.add(top.stdout.trim());
	}
	const sinceMs = Date.now() - BREAK_GLASS_WINDOW_DAYS * 24 * 60 * 60 * 1000;
	const seen = new Set<string>();
	const rows: BreakGlassRow[] = [];
	for (const repo of repos) {
		for (const row of readBreakGlassRows(repo, sinceMs)) {
			const key = `${row.bead}@${row.sha}`;
			if (seen.has(key)) continue;
			seen.add(key);
			rows.push(row);
		}
	}
	return { handWrites, breakGlass: { windowDays: BREAK_GLASS_WINDOW_DAYS, rows }, snapshot };
}

export function digestLines(resultDir: string, extras?: DigestExtras): string[] {
	const ledgers = extras?.snapshot === undefined ? listLedgers(resultDir) : extras.snapshot === null ? null : extras.snapshot.all;
	if (ledgers === null) return ["pipeline digest: result dir unreadable"];
	const lines: string[] = [];
	if (extras !== undefined) lines.push(`break-glass lands in the last ${String(extras.breakGlass.windowDays)} days: ${String(extras.breakGlass.rows.length)}${extras.breakGlass.rows.length === 0 ? "" : ` (${extras.breakGlass.rows.map((row) => row.bead).join(",")})`}`);
	for (const ledger of ledgers) {
		const tokens = ledger.tokensTotal === null ? "UNKNOWN" : String(ledger.tokensTotal);
		const hand = extras === undefined ? "" : ` hand_tracker_writes=${String(extras.handWrites.get(ledger.bead) ?? "UNKNOWN")}`;
		const waiting = isDeferred(ledger.state) ? ` deferred_ticks=${String(ledger.deferredTicks ?? 0)} deferred_since=${ledger.deferredSince ?? "-"}` : "";
		lines.push(`${ledger.bead} ${ledger.state} landed=${ledger.shas.landed ?? "-"} verifier=${ledger.roles.verifier.outcome} tokens=${tokens}${hand}${waiting}${openBoxes(ledger).length === 0 ? "" : ` boxes-open=${openBoxes(ledger).map((entry) => `${entry.box}=${entry.disposition}`).join(",")}`}`);
		lines.push(`  ${roleLine("builder", ledger.roles.builder, ledger.roles.builder.outcome)}`);
		lines.push(`  ${roleLine("reviewer", ledger.roles.reviewer, ledger.roles.reviewer.outcome)}`);
		lines.push(`  ${roleLine("verifier", ledger.roles.verifier, ledger.roles.verifier.outcome)}`);
	}
	return lines.length > (extras === undefined ? 0 : 1) ? lines : [...lines, "pipeline digest: no bead ledgers"];
}

export function renderDigest(resultDir: string, lead: string, extras?: DigestExtras): string {
	const header = `pipeline digest for @${lead}`;
	return [header, ...digestLines(resultDir, extras)].slice(0, 40).join("\n");
}

export const PIPELINE_SERVE_LABEL = "com.omp-kit.pipeline-serve";

export interface PipelineServeServiceInput {
	kitLauncher: string;
	repo: string;
	resultDir: string;
	seat: string;
	lead: string;
	maxConcurrent: number;
	intervalS: number;
	path: string;
}

export interface PipelineServeServiceRender {
	label: string;
	programArguments: string[];
	launchdPlist: string;
	install: { macos: string[] };
	uninstall: { macos: string[] };
	guidance: string;
}

/**
 * Operator-facing `pipeline-serve` service entry: one `serve --once` pass per
 * StartInterval tick. The kit installs it Disabled via `service install
 * pipeline-serve` (never bootstrapped or enabled); enable stays a separate
 * operator act. The pass itself never posts on success: BLOCKED/PARKED
 * outcomes post their one mention from the pipeline, exactly as in foreground runs.
 */
export function renderPipelineServeService(input: PipelineServeServiceInput): PipelineServeServiceRender {
	const programArguments = [input.kitLauncher, "pipeline", "serve",
		"--repo", input.repo, "--result-dir", input.resultDir,
		"--actor", input.seat, "--lead", input.lead,
		"--max-concurrent", String(input.maxConcurrent), "--interval-s", String(input.intervalS), "--once", "--json"];
	const xml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
	const plistPath = `$HOME/Library/LaunchAgents/${PIPELINE_SERVE_LABEL}.plist`;
	const launchdPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${PIPELINE_SERVE_LABEL}</string>
	<key>Disabled</key>
	<true/>
	<key>ProgramArguments</key>
	<array>
${programArguments.map((argument) => `\t\t<string>${xml(argument)}</string>`).join("\n")}
	</array>
	<key>StartInterval</key>
	<integer>${Math.max(60, Math.floor(input.intervalS))}</integer>
	<key>EnvironmentVariables</key>
	<dict>
		<key>PATH</key>
		<string>${xml(input.path)}</string>
	</dict>
	<key>ThrottleInterval</key>
	<integer>60</integer>
</dict>
</plist>
`;
	return {
		label: PIPELINE_SERVE_LABEL,
		programArguments,
		launchdPlist,
		install: {
			macos: [`omp-kit service install pipeline-serve --apply --yes`],
		},
		uninstall: {
			macos: [`omp-kit service uninstall pipeline-serve --apply --yes`],
		},
		guidance: `Install via omp-kit service install pipeline-serve --apply --yes (landed Disabled and never bootstrapped; enable is a separate operator act). Each tick runs one pipeline serve --once pass (bounded by --max-concurrent); the label stays ${PIPELINE_SERVE_LABEL} so services scope inventory shows it.`,
	};
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

interface CliOk {
	code: 0 | 2;
	data: Record<string, unknown>;
	errors?: { code: string; message: string; remediation: string }[];
	verification: "PERFORMED" | "UNVERIFIED" | "NOT_RUN";
}

function refusal(code: string, message: string, remediation: string): CliOk {
	return { code: 2, data: { overall: "REFUSED" }, errors: [{ code, message, remediation }], verification: "UNVERIFIED" };
}

function flag(request: ParsedCommand, name: string): string | undefined {
	const value = request.flags.get(name);
	if (value === undefined || value === true) return undefined;
	const trimmed = value.trim();
	return trimmed === "" ? undefined : trimmed;
}

function csvFlag(request: ParsedCommand, name: string): string[] {
	const value = request.flags.get(name);
	if (value === undefined || value === true) return [];
	return String(value).split("\n").map((part) => part.trim()).filter(Boolean);
}

function boolFlag(request: ParsedCommand, name: string): boolean {
	return request.flags.get(name) === true;
}

function baseOpts(request: ParsedCommand, sub: string): { env: Env; resultDir: string; timeoutS: number; boardChannel: string | null } {
	const env = cleanEnv(process.env);
	const resultDir = flag(request, "--result-dir") ?? flag(request, "--result-root") ?? env["PIPELINE_RESULT_DIR"];
	if (resultDir === undefined) {
		throw new PipelineRefusal("MISSING_FLAG", `pipeline ${sub} needs --result-dir DIR (or PIPELINE_RESULT_DIR)`);
	}
	const timeoutRaw = flag(request, "--timeout-s") ?? env["PIPELINE_TIMEOUT_S"];
	const timeoutS = timeoutRaw === undefined ? DEFAULT_TIMEOUT_S : Number(timeoutRaw);
	if (!Number.isFinite(timeoutS) || timeoutS <= 0) {
		throw new PipelineRefusal("INVALID_FLAG", "--timeout-s needs a positive number of seconds");
	}
	const boardChannel = flag(request, "--board-channel") ?? (env["PIPELINE_BOARD_CHANNEL"]?.trim() || null);
	return { env, resultDir, timeoutS, boardChannel };
}

async function runCheck(request: ParsedCommand): Promise<CliOk> {
	const env = cleanEnv(process.env);
	const input = { bead: flag(request, "--bead") ?? "", repo: flag(request, "--repo") ?? process.cwd(),
		resultDir: flag(request, "--result-dir") ?? env["PIPELINE_RESULT_DIR"] ?? "", parent: flag(request, "--parent") ?? "" };
	const reply = (verdict: PreviewDecision): CliOk => ({
		code: verdict.ok ? 0 : 2, data: { overall: verdict.ok ? "READY" : "REFUSED", ...verdict,
			text: verdict.ok ? "replay contract ready; nothing ran" : verdict.issues.map(issue => `${issue.code}: ${issue.detail}`).join("\n") }, verification: "PERFORMED",
	});
	const bad = previewLocationIssues(input, true);
	if (bad.length > 0) return reply(previewRefusal(bad, input));
	const timeoutS = Math.min(30, DEFAULT_TIMEOUT_S);
	try {
		const parent = await runGit(env, input.repo, ["rev-parse", "--verify", `${input.parent || "origin/main"}^{commit}`], timeoutS);
		input.parent = parent.rc === 0 ? parent.stdout.trim() : "";
		const fields = await readBeadFields(env, input.bead, timeoutS, input.repo, true);
		const paths = csvFlag(request, "--paths");
		if (paths.length > 0) fields.paths = paths;
		const filing = acceptanceProblems({ id: input.bead, description: fields.sizing.description, acceptanceCriteria: fields.sizing.acceptanceText, fields, repo: input.repo });
		const decided = (verdict: PreviewDecision): CliOk => filing.length === 0 ? reply(verdict) : reply(previewRefusal([...filing, ...(verdict.ok ? [] : verdict.issues.filter((issue) => !filing.some((problem) => problem.code === issue.code)))], input));
		if (filing.some((problem) => problem.code === "ACCEPTANCE_IN_DESCRIPTION")) return reply(previewRefusal(filing, input));
		if (input.parent === "") return decided(admissibility(fields, input));
		if (fields.paths.length === 0) {
			const derivation = await acceptanceDerivation(env, input.repo, fields.acceptance.boxes, input.parent, timeoutS);
			fields.derivation = derivation;
			const problem = derivationRefusal(fields.paths, derivation);
			if (problem !== null) return decided(previewRefusal([{ code: "OWNED_PATHS", field: "paths", detail: problem }], input));
			fields.paths = derivation.paths;
		}
		fields.newPaths = await acceptanceUncoveredAtParent(env, input.repo, input.bead, fields.paths, fields.acceptance.boxes, input.parent, timeoutS);
		fields.plantParentProblem = await plantedParentProblemAtParent(env, input.repo, fields.plantParentDecl, fields.acceptance.boxes, input.parent, timeoutS);
		return decided(admissibility(fields, { ...input, packets: packetProbes({ ...input, paths: fields.paths }, fields.acceptance, input.resultDir) }));
	} catch (error) {
		if (error instanceof PipelineRefusal) return reply(previewRefusal([{ code: error.code, field: "bead", detail: error.message }], input));
		throw error;
	}
}

async function runOne(request: ParsedCommand): Promise<CliOk> {
	let base: { env: Env; resultDir: string; timeoutS: number; boardChannel: string | null };
	try {
		base = baseOpts(request, "run");
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Pass the missing flag; nothing ran.");
		throw error;
	}
	const bead = flag(request, "--bead") ?? request.argument;
	const repo = flag(request, "--repo");
	const parentFlag = flag(request, "--parent");
	if (bead === undefined) return refusal("MISSING_FLAG", "pipeline run needs --bead ID", "Pass --bead <id>; nothing ran.");
	if (repo === undefined) return refusal("MISSING_FLAG", "pipeline run needs --repo PATH", "Pass --repo <path>; nothing ran.");
	if (parentFlag !== undefined && !/^[0-9a-f]{7,64}$/i.test(parentFlag)) {
		return refusal("INVALID_FLAG", "pipeline run --parent needs a hex SHA", "Pass the exact parent commit or omit it to use origin/main; nothing ran.");
	}
	// Parent defaults to origin/main and paths to the bead's own `paths:`
	// line; both resolvable without a model call.
	const numFlag = (name: string): number | undefined => {
		const raw = flag(request, name);
		if (raw === undefined) return undefined;
		const num = Number(raw);
		if (!Number.isFinite(num) || num <= 0) return NaN;
		return Math.floor(num);
	};
	const builderMaxTokens = numFlag("--builder-max-tokens");
	const reviewerMaxTokens = numFlag("--reviewer-max-tokens");
	const verifierMaxTokens = numFlag("--verifier-max-tokens");
	if (builderMaxTokens !== undefined && Number.isNaN(builderMaxTokens) || reviewerMaxTokens !== undefined && Number.isNaN(reviewerMaxTokens) || verifierMaxTokens !== undefined && Number.isNaN(verifierMaxTokens)) {
		return refusal("INVALID_FLAG", "token budgets need positive numbers", "Pass --builder-max-tokens/--reviewer-max-tokens/--verifier-max-tokens N; nothing ran.");
	}
	const newAttempt = boolFlag(request, "--new-attempt");
	const rawSplit = flag(request, "--split-into"), planningMiss = flag(request, "--planning-miss");
	const splitInto = rawSplit?.split(",").map(value => value.trim());
	if (request.flags.has("--split-into") && (!newAttempt || splitInto === undefined || splitInto.includes("")) || request.flags.has("--planning-miss") && splitInto === undefined) {
		return refusal("INVALID_FLAG", "a split needs --new-attempt --split-into ID,ID --planning-miss TEXT", "Pass the linked child bead IDs and a one-line planning miss; nothing ran.");
	}
	const reuseCandidate = boolFlag(request, "--reuse-candidate");
	if (reuseCandidate && !newAttempt) {
		return refusal("INVALID_FLAG", "pipeline run --reuse-candidate needs --new-attempt", "Pass --new-attempt with --reuse-candidate; nothing ran.");
	}
	const reuseSha = flag(request, "--reuse-sha");
	if (reuseSha !== undefined && (!reuseCandidate || !/^[0-9a-f]{7,64}$/i.test(reuseSha))) {
		return refusal("INVALID_FLAG", "pipeline run --reuse-sha needs --new-attempt --reuse-candidate and a commit sha", "Pass --new-attempt --reuse-candidate --reuse-sha <sha>; nothing ran.");
	}
	try {
		const result = await runBeadPipeline({
			bead,
			repo,
			parent: parentFlag,
			paths: (() => { const p = csvFlag(request, "--paths"); return p.length === 0 ? undefined : p; })(),
			seat: flag(request, "--actor") ?? flag(request, "--seat"),
			lead: flag(request, "--lead"),
			builderLabel: flag(request, "--builder-label"),
			reviewerLabel: flag(request, "--reviewer-label"),
			verifierLabel: flag(request, "--verifier-label"),
			builderModel: flag(request, "--builder-model"),
			reviewerModel: flag(request, "--reviewer-model"),
			verifierModel: flag(request, "--verifier-model"),
			requireDistinctReviewModel: boolFlag(request, "--require-distinct-review-model"),
			requireDistinctReviewLab: boolFlag(request, "--require-distinct-review-lab"), ...(flag(request, "--second-reviewer") === undefined ? {} : { secondReviewer: flag(request, "--second-reviewer") }),
			newAttempt, splitInto, planningMiss,
			reuseCandidate,
			...(reuseSha === undefined ? {} : { reuseSha }),
			builderMaxTokens,
			reviewerMaxTokens,
			verifierMaxTokens,
			resultDir: base.resultDir,
			timeoutS: base.timeoutS,
			boardChannel: base.boardChannel,
			env: base.env,
		});
		const derived = readLedger(result.ledgerPath)?.derivedPaths ?? [];
		return { code: 0, data: { overall: result.state, bead: result.bead, state: result.state, landed: result.landedSha, verifier: result.verifierOutcome, tokens: result.tokensTotal, detail: result.detail, ledger: result.ledgerPath, ...(derived.length === 0 ? {} : { paths_derived: derived }), ...(result.deferred === undefined ? {} : { deferred: result.deferred }) }, verification: "PERFORMED" };
	} catch (error) {
		if (error instanceof PipelineRefusal) {
			if (error.code === "OMP_NOT_FOUND" || error.code === "MODEL_REQUIRED" || error.code === "MODEL_LABS_INVALID" || error.code === "NO_SEAT_IDENTITY" || error.code === "MISSING_FLAG" || error.code === "INVALID_FLAG" || error.code === "INVALID_BEAD" || error.code === "INVALID_BUDGET" || error.code === "PARENT_UNRESOLVED" || error.code === "NEW_ATTEMPT_REFUSED") {
				return refusal(error.code, error.message, "Fix the flags or environment; nothing ran.");
			}
			return { code: 0, data: { overall: `BLOCKED:${error.code}`, bead, state: `BLOCKED:${error.code}`, detail: error.message }, verification: "PERFORMED" };
		}
		throw error;
	}
}

/** Code dispatcher loop: picks beads by code and keeps up to the cap of path-disjoint pipeline runs in flight. Zero model calls in serve itself. */
export interface ServeNeedSpec {
	bead: string;
	reason: string;
}

/** Serve picks beads by code: `bv --robot-triage --json` order when bv answers, else `br ready --json` priority order. */
export async function listServeCandidates(env: Env, repo: string, timeoutS: number): Promise<{ ids: string[]; source: string }> {
	let bvProbe: ChildRun | null = null;
	try {
		bvProbe = await sh([bin(env, "PIPELINE_BV", "bv"), "--robot-triage", "--json"], { cwd: repo, env, timeoutS: Math.min(timeoutS, 60) });
	} catch {
		bvProbe = null;
	}
	if (bvProbe !== null && bvProbe.rc === 0) {
		try {
			const ids = extractServeCandidateIds(JSON.parse(bvProbe.stdout));
			if (ids.length > 0) return { ids, source: "bv --robot-triage" };
		} catch {
			/* fall through to br ready */
		}
	}
	let ready: ChildRun;
	try {
		ready = await sh([bin(env, "PIPELINE_BR", "br"), "ready", "--json"], { cwd: repo, env, timeoutS: Math.min(timeoutS, 60) });
	} catch (error) {
		throw new PipelineRefusal("SERVE_CANDIDATES", `serve cannot list candidates: bv missed and br is not runnable (${error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120)})`);
	}
	if (ready.rc !== 0) {
		throw new PipelineRefusal("SERVE_CANDIDATES", `serve cannot list candidates: bv missed and br ready refused (rc ${String(ready.rc)}): ${ready.stderr.slice(0, 160)}`);
	}
	try {
		return { ids: extractServeCandidateIds(JSON.parse(ready.stdout)), source: "br ready" };
	} catch {
		throw new PipelineRefusal("SERVE_CANDIDATES", "serve cannot list candidates: br ready returned invalid JSON");
	}
}

/** Two sets of owned paths overlap when any pair does by the reservation layer's own test (either covers the other); a trailing slash names a directory, and `.` the whole repo. */
export function pathsOverlap(a: readonly string[], b: readonly string[]): boolean {
	const pattern = (value: string): string => {
		const trimmed = value.trim().replace(/\/+$/, "");
		return trimmed === "" || trimmed === "." ? "**" : trimmed;
	};
	return a.some((left) => b.some((right) => globsOverlap(pattern(left), pattern(right))));
}

/* ------------------------------------------------------------------ */
/* serve spend pacing (J-2026-12-04-25): one usage read per tick.      */
/* ------------------------------------------------------------------ */

/** Per-tick spend record: (u, R, line, concurrency, reason) in the serve JSON. */
export interface ServeSpend {
	usedFraction: number | null;
	resetsAt: number | null;
	line: number;
	concurrency: number;
	reason: "under-line" | "over-line" | "released" | "reset" | "UNKNOWN";
}

/** Max usedFraction across the provider report, with its paired window resetsAt. */
function parseSpendUsage(stdout: string, provider: string | undefined): { u: number; r: number | null } | null {
	let doc: unknown;
	try {
		doc = JSON.parse(stdout);
	} catch {
		return null;
	}
	if (doc === null || typeof doc !== "object" || !("reports" in doc) || !Array.isArray(doc.reports)) return null;
	let best: { u: number; r: number | null } | null = null;
	for (const report of doc.reports) {
		if (report === null || typeof report !== "object") continue;
		const row = report as Record<string, unknown>;
		if (provider !== undefined && row["provider"] !== provider) continue;
		if (!("limits" in row) || !Array.isArray(row.limits)) continue;
		for (const limit of row.limits) {
			if (limit === null || typeof limit !== "object") continue;
			const entry = limit as Record<string, unknown>;
			const amount = entry["amount"];
			if (amount === null || typeof amount !== "object") continue;
			const u = (amount as Record<string, unknown>)["usedFraction"];
			if (typeof u !== "number" || !Number.isFinite(u)) continue;
			let r: number | null = null;
			const window = entry["window"];
			if (window !== null && typeof window === "object") {
				const resetsAt = (window as Record<string, unknown>)["resetsAt"];
				if (typeof resetsAt === "number" && Number.isFinite(resetsAt)) r = resetsAt;
			}
			if (best === null || u > best.u) best = { u, r };
		}
	}
	return best;
}

function readLastSpendU(resultDir: string): number | null {
	try {
		const raw = JSON.parse(readFileSync(join(resultDir, ".serve-spend.json"), "utf8")) as { usedFraction?: unknown };
		if (raw !== null && typeof raw === "object" && typeof raw.usedFraction === "number" && Number.isFinite(raw.usedFraction)) {
			return raw.usedFraction;
		}
	} catch {
		/* no prior tick: no reset check */
	}
	return null;
}

function writeSpendState(resultDir: string, spend: ServeSpend): void {
	try {
		mkdirSync(resultDir, { recursive: true });
		writeFileSync(join(resultDir, ".serve-spend.json"), `${JSON.stringify({ ...spend, at: new Date().toISOString() })}\n`, "utf8");
	} catch {
		/* the gate already decided; a lost state file only loses reset detection */
	}
}

/** One bounded `omp usage --json --provider` read; null when unreadable. */
async function readSpendUsage(env: Env, repo: string, provider: string | undefined, timeoutS: number): Promise<{ u: number; r: number | null } | null> {
	if (provider === undefined) return null;
	try {
		const probed = await sh([bin(env, "PIPELINE_OMP", "omp"), "usage", "--json", "--provider", provider], { cwd: repo, env, timeoutS: Math.min(timeoutS, 60) });
		if (probed.rc !== 0) return null;
		return parseSpendUsage(probed.stdout, provider);
	} catch {
		return null;
	}
}

/** Spend gate for one serve tick. Release means no meter, not a higher meter:
 * inside a released window anything runs (only a provider refusal stops a
 * spawn); outside it, usage at or over the line starts nothing. A usage drop
 * since the last tick is an observed reset and resumes full speed this tick. */
function applySpendGate(args: { u: number | null; r: number | null; line: number; lastU: number | null; released: boolean; maxConcurrent: number }): ServeSpend {
	const { u, r, line, lastU, released, maxConcurrent } = args;
	if (u === null) return { usedFraction: null, resetsAt: null, line, concurrency: 0, reason: "UNKNOWN" };
	if (lastU !== null && u < lastU) return { usedFraction: u, resetsAt: r, line, concurrency: maxConcurrent, reason: "reset" };
	if (released) return { usedFraction: u, resetsAt: r, line, concurrency: maxConcurrent, reason: "released" };
	if (u >= line) return { usedFraction: u, resetsAt: r, line, concurrency: 0, reason: "over-line" };
	return { usedFraction: u, resetsAt: r, line, concurrency: maxConcurrent, reason: "under-line" };
}

async function runServe(request: ParsedCommand): Promise<CliOk> {
	let base: { env: Env; resultDir: string; timeoutS: number; boardChannel: string | null };
	try {
		base = baseOpts(request, "serve");
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Pass the missing flag; nothing ran.");
		throw error;
	}
	const repo = flag(request, "--repo");
	if (repo === undefined) return refusal("MISSING_FLAG", "pipeline serve needs --repo PATH", "Pass the repo the beads belong to; nothing ran.");
	// PIPEOMPPATH1: a service whose PATH lacks omp must refuse here, before it lists, claims or checks out anything.
	try {
		const captured = liveDiagnosticOverride(base.env);
		if (captured !== null && invocationIsLive(base.env)) throw new PipelineRefusal("admit:diagnostic-override", `live invocation refuses diagnostic override ${captured}; remove ${captured} and run the installed release without diagnostic overrides`);
		base.env["PIPELINE_CALLER_OVERRIDE"] = captured ?? "";
		base.env["PIPELINE_OMP"] = resolveOmpBin(base.env);
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Set PIPELINE_OMP to the omp binary; nothing ran.");
		throw error;
	}
	const seat = flag(request, "--actor") ?? flag(request, "--seat") ?? base.env["AGENT_NAME"];
	if (seat === undefined || seat.trim() === "") {
		return refusal("NO_SEAT_IDENTITY", "pipeline serve needs a seat: --actor NAME or AGENT_NAME", "Run from a seat; nothing ran.");
	}
	const lead = flag(request, "--lead") ?? base.env["PIPELINE_LEAD"] ?? seat;
	const maxRaw = flag(request, "--max-concurrent") ?? base.env["PIPELINE_MAX_CONCURRENT"];
	const maxConcurrent = maxRaw === undefined ? 5 : Number(maxRaw);
	if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1) {
		return refusal("INVALID_FLAG", "pipeline serve --max-concurrent needs a positive number", "Pass --max-concurrent N; nothing ran.");
	}
	const reserveRaw = flag(request, "--reserve") ?? base.env["PIPELINE_RESERVE"];
	const reserve = reserveRaw === undefined ? 0.1 : Number(reserveRaw);
	if (!Number.isFinite(reserve) || reserve < 0 || reserve >= 1) {
		return refusal("INVALID_FLAG", "pipeline serve --reserve needs a fraction from 0 up to (not including) 1", "Pass --reserve 0.10 or unset it; nothing ran.");
	}
	const providerFlag = flag(request, "--provider");
	let provider: string | undefined = providerFlag;
	if (provider === undefined) {
		try {
			const model = resolveRoleModel("builder", { builderModel: flag(request, "--builder-model") }, base.env, seat.trim());
			const slash = model.indexOf("/");
			provider = slash > 0 ? model.slice(0, slash) : model;
		} catch {
			provider = undefined;
		}
	}
	const once = boolFlag(request, "--once"), selfdrive = boolFlag(request, "--selfdrive");
	const intervalRaw = flag(request, "--interval-s") ?? base.env["PIPELINE_SERVE_INTERVAL_S"];
	const intervalS = intervalRaw === undefined ? 60 : Number(intervalRaw);
	const intervalMs = (Number.isFinite(intervalS) && intervalS > 0 ? intervalS : 60) * 1000;
	/**
	 * SERVEPOOL1: serve keeps a pool of --max-concurrent slots and never awaits a whole chunk. Every round (the start, any
	 * run's end, the interval) reads usage, lists the candidates again against the then-current origin/main and fills the
	 * free slots in candidate order. A candidate whose paths overlap an in-flight run's waits in the list: it is not started
	 * and then deferred. A bead this serve already ran and that is still not terminal (a DEFERRED:* wait above all) is
	 * started again only when its condition can have cleared: after any land, or one interval after its run ended.
	 * `--once` is the same pool with a budget of --max-concurrent starts: it returns when that budget's runs have ended,
	 * or sooner when no run is in flight and a round starts nothing.
	 */
	const servePool = async (): Promise<{ beads: PipelineResult[]; needsSpec: ServeNeedSpec[]; refused: { bead: string; code: string; detail: string }[]; source: string; spend: ServeSpend }> => {
		const inflight = new Map<string, { declared: string[]; done: Promise<void> }>();
		const ran = new Map<string, { result: PipelineResult; endedAt: number; lands: number }>();
		const order: string[] = [];
		const unreadable = new Map<string, PipelineResult>();
		const needsSpec = new Map<string, string>();
		const refused = new Map<string, { code: string; detail: string }>();
		let lands = 0;
		let ends = 0;
		let starts = 0;
		// The loop refills without limit. A --once pass is one tick: it starts at most the cap's worth of runs in all, and beads beyond that wait for the next pass.
		const budget = once ? maxConcurrent : Number.POSITIVE_INFINITY;
		let first: { source: string; spend: ServeSpend } | null = null;
		let crash: { error: unknown } | null = null;
		const serveError = (id: string, detail: string): PipelineResult => ({
			bead: id, state: "BLOCKED:serve-error", ledgerPath: ledgerPathFor(base.resultDir, id),
			landedSha: null, verifierOutcome: null, tokensTotal: null, detail,
		});
		// A run's paths as far as they are known now: the declared ones plus what its ledger names (a bead with no declared paths reserves its diff's paths before land).
		const knownPaths = (id: string, declared: readonly string[]): string[] => {
			const ledger = readLedger(ledgerPathFor(base.resultDir, id));
			return [...new Set([...declared, ...(ledger?.paths ?? []), ...(ledger?.reservation.paths ?? [])])];
		};
		const start = (id: string, fields: BeadFields, parent: string, driverLease: DriverLease): void => {
			const landedBefore = readLedger(ledgerPathFor(base.resultDir, id))?.shas.landed ?? null;
			if (once && !order.includes(id)) order.push(id);
			starts += 1;
			const done = (async (): Promise<void> => {
				let result: PipelineResult;
				try {
					result = await runBeadPipeline({
						bead: id, repo, parent, paths: fields.paths, seat, lead,
						builderModel: flag(request, "--builder-model"),
						reviewerModel: flag(request, "--reviewer-model"),
						verifierModel: flag(request, "--verifier-model"),
						requireDistinctReviewModel: boolFlag(request, "--require-distinct-review-model"),
						requireDistinctReviewLab: boolFlag(request, "--require-distinct-review-lab"),
						resultDir: base.resultDir, timeoutS: base.timeoutS,
						boardChannel: base.boardChannel, env: base.env, sharedDriver: true, driverLease,
					});
				} catch (error) {
					if (error instanceof PipelineRefusal) result = serveError(id, `BLOCKED:${error.code}: ${error.message}`);
					else {
						// Not a refusal: a --once pass rethrows it, but only after the runs still in flight have ended. The loop serves on.
						if (once) crash ??= { error };
						result = serveError(id, `serve run threw: ${error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200)}`);
					}
				}
				// The slot frees and the land counts in the same step the run ends, so the round that follows sees both.
				inflight.delete(id);
				ends += 1;
				if (result.landedSha !== null && result.landedSha !== landedBefore) lands += 1;
				// The loop keeps a record only while the bead can be picked again (its ledger is not terminal, or it has none): that record is what paces the retry.
				const after = readLedger(ledgerPathFor(base.resultDir, id));
				if (once || after === null || !isTerminal(after.state)) ran.set(id, { result, endedAt: Date.now(), lands });
				else ran.delete(id);
			})();
			inflight.set(id, { declared: fields.paths, done });
		};
		/** One round: gate, list, classify, fill. Returns when the earliest waiting bead is due again (Infinity when none waits). */
		const round = async (): Promise<number> => {
			// One usage read per round, before anything starts. Unreadable usage starts nothing.
			const measured = await readSpendUsage(base.env, repo, provider, base.timeoutS);
			const lastU = readLastSpendU(base.resultDir);
			const line = 1 - reserve;
			// Released means no meter, not a higher meter: a future resetsAt at
			// most 24h out releases the reserve. A past resetsAt never releases
			// (a real reset is the usage drop already handled in the gate).
			const now = Date.now();
			const released = measured !== null && measured.r !== null && measured.r - now >= 0 && measured.r - now <= 24 * 3600 * 1000;
			const spend = applySpendGate({ u: measured === null ? null : measured.u, r: measured === null ? null : measured.r, line, lastU, released, maxConcurrent });
			if (spend.usedFraction !== null) writeSpendState(base.resultDir, spend);
			const { ids, source } = await listServeCandidates(base.env, repo, base.timeoutS);
			// Read every round: a land moves origin/main, and a refilled slot builds on the new one.
			const parent = await resolveParent(base.env, repo, base.timeoutS);
			first ??= { source, spend };
			if (!once) {
				unreadable.clear();
				needsSpec.clear();
				refused.clear();
			}
			let dueAt = Number.POSITIVE_INFINITY;
			// A deferred ledger is a run waiting on a condition that clears by itself: it is picked again whether or not the bead is ready (a deferred land holds an in_review bead).
			const deferredIds: string[] = []; for (const ledger of listLedgers(base.resultDir) ?? []) { await markDriverLost(ledgerPathFor(base.resultDir, ledger.bead), ledger); if (isDeferred(ledger.state)) deferredIds.push(ledger.bead); }
			const pending = [...new Set([...deferredIds, ...ids])].filter((id) => {
				if (inflight.has(id)) return false;
				const ledger = readLedger(ledgerPathFor(base.resultDir, id));
				if (ledger !== null && isTerminal(ledger.state)) return false;
				// A cancel pending for this attempt means the run must not continue: never spend a slot on it.
				if (ledger !== null && readCancelRequest(ledgerPathFor(base.resultDir, id), ledger.attempt) !== null) return false;
				const prior = ran.get(id);
				if (prior === undefined || lands > prior.lands || now - prior.endedAt >= intervalMs) return true;
				dueAt = Math.min(dueAt, prior.endedAt + intervalMs);
				return false;
			});
			// Admissibility is read-only, so every pending bead classifies; only free slots start, and only up to the spend budget.
			const held = [...inflight].map(([id, run]) => knownPaths(id, run.declared));
			for (const id of pending) {
				let fields: BeadFields;
				try {
					fields = await readBeadFields(base.env, id, base.timeoutS, repo);
				} catch (error) {
					if (!(error instanceof PipelineRefusal)) throw error;
					unreadable.set(id, serveError(id, `BLOCKED:${error.code}: ${error.message}`));
					continue;
				}
				unreadable.delete(id);
				if (fields.paths.length === 0) {
					const derivation = await acceptanceDerivation(base.env, repo, fields.acceptance.boxes, parent, base.timeoutS);
					fields.derivation = derivation;
					if (derivation.missing.length === 0 && derivation.named > 0) fields.paths = derivation.paths;
				}
				fields.newPaths = await acceptanceUncoveredAtParent(base.env, repo, id, fields.paths, fields.acceptance.boxes, parent, base.timeoutS); fields.plantParentProblem = await plantedParentProblemAtParent(base.env, repo, fields.plantParentDecl, fields.acceptance.boxes, parent, base.timeoutS);
				const admiss = admissibility(fields);
				if (!admiss.ok) {
					needsSpec.set(id, admiss.reason);
					continue;
				}
				needsSpec.delete(id);
				if (crash !== null || starts >= budget || inflight.size >= spend.concurrency) continue;
				// Path-aware admission: a bead that overlaps an in-flight run waits here for that run to end.
				const paths = knownPaths(id, fields.paths);
				if (held.some((other) => pathsOverlap(paths, other))) continue;
				const acquired = await acquireDriverLease({ resultDir: base.resultDir, ledgerPath: ledgerPathFor(base.resultDir, id), bead: id });
				if (!acquired.ok) { refused.set(id, { code: acquired.code, detail: acquired.message }); continue; }
				refused.delete(id);
				start(id, fields, parent, acquired.driver);
				held.push(paths);
			}
			return dueAt;
		};
		for (;;) {
			const endsBefore = ends;
			let dueAt = Number.POSITIVE_INFINITY;
			try {
				dueAt = await round();
			} catch (error) {
				// Nothing has started yet: a --once pass refuses as before. Later, and in the loop, the next round retries; the runs in flight are never abandoned.
				if (once && first === null) throw error;
			}
			// A --once pass has started its budget: nothing more to pick, only its runs to wait for.
			if (once && starts >= budget) break;
			// A run ended while the round was reading: its slot and its paths are free now, so fill again before waiting or returning.
			if (ends !== endsBefore) continue;
			if (once && inflight.size === 0) break;
			// Wake at the first run to end, or when a waiting bead is due again, or on the interval.
			const { promise, resolve } = Promise.withResolvers<void>();
			const timer = setTimeout(resolve, Math.max(0, Math.min(intervalMs, dueAt - Date.now())));
			await Promise.race([promise, ...[...inflight.values()].map((run) => run.done)]);
			clearTimeout(timer);
		}
		await Promise.all([...inflight.values()].map((run) => run.done));
		const thrown = crash as { error: unknown } | null;
		if (thrown !== null) throw thrown.error;
		const opened = first as { source: string; spend: ServeSpend } | null;
		if (opened === null) throw new PipelineRefusal("SERVE_CANDIDATES", "serve ended before its first round finished");
		return {
			beads: [...unreadable.values(), ...order.flatMap((id) => { const entry = ran.get(id); return entry === undefined ? [] : [entry.result]; })],
			needsSpec: [...needsSpec].map(([bead, reason]) => ({ bead, reason })),
			refused: [...refused].map(([bead, value]) => ({ bead, ...value })),
			source: opened.source, spend: opened.spend,
		};
	};
	// Without --once the pool never returns: it serves until the process is stopped.
	try { const selfdrivePass = await pipelineSelfdrivePass({ enabled: selfdrive, repo, seat: seat.trim(), resultDir: base.resultDir, env: base.env, timeoutS: base.timeoutS, templatePath: selfdrive ? resolveSelfdriveLoopPaths({ releaseRoot: resolvePipelineKitRoot(base.env) }).templatePath : undefined, pane: flag(request, "--selfdrive-pane") ?? base.env["PIPELINE_SELFDRIVE_PANE"] }); if (selfdrivePass !== null && !selfdrivePass.ok) return selfdrivePass.refusal; const { beads, needsSpec, refused, source, spend } = await servePool();
		return {
			code: 0,
			data: {
				overall: "SERVED", source, ...(selfdrivePass === null || !selfdrivePass.ok ? {} : { selfdrive: selfdrivePass.result }),
				beads: beads.map((result) => ({ bead: result.bead, state: result.state, landed: result.landedSha, verifier: result.verifierOutcome, tokens: result.tokensTotal })),
				deferred: beads.flatMap((result) => (result.deferred === undefined ? [] : [{ bead: result.bead, ...result.deferred }])),
				needs_spec: needsSpec,
				refused,
				spend,
			},
			verification: "PERFORMED",
		};
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Fix the repo or tracker state; nothing ran.");
		throw error;
	}
}

async function runDigest(request: ParsedCommand): Promise<CliOk> {
	let base: { env: Env; resultDir: string; timeoutS: number; boardChannel: string | null };
	try {
		base = baseOpts(request, "digest");
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Pass the missing flag; nothing ran.");
		throw error;
	}
	// Read-only: success needs no reader and no post. BLOCKED/PARKED posts
	// fire from the pipeline itself via postBlocker, never from a digest.
	if (boolFlag(request, "--post")) {
		return refusal("POST_REMOVED", "pipeline digest no longer posts; success needs no reader", "Drop --post; read the ledger or meter instead. BLOCKED/PARKED posts fire from the pipeline itself.");
	}
	const lead = flag(request, "--lead") ?? base.env["PIPELINE_LEAD"] ?? base.env["AGENT_NAME"] ?? "lead";
	const extras = await digestExtras(base.resultDir, base.env, base.timeoutS);
	const text = renderDigest(base.resultDir, lead, extras);
	const handWrites = Object.fromEntries(extras.handWrites);
	const breakGlass = { window_days: extras.breakGlass.windowDays, count: extras.breakGlass.rows.length, rows: extras.breakGlass.rows };
	// Consecutive deferred ticks per bead, read from the DEFERRED:* ledgers themselves so the count survives any result-dir layout.
	const deferredTicks = Object.fromEntries((extras.snapshot?.all ?? []).filter((ledger) => isDeferred(ledger.state)).map((ledger) => [ledger.bead, ledger.deferredTicks ?? 0]));
	if (request.json || request.robot) return { code: 0, data: { overall: "OK", digest: text, posted: false, break_glass: breakGlass, hand_tracker_writes: handWrites, beads: digestBeadRows(extras.snapshot?.current ?? [], extras.handWrites), deferred_ticks: deferredTicks }, verification: "PERFORMED" };
	return { code: 0, data: { overall: "OK", text, posted: false, break_glass: breakGlass, hand_tracker_writes: handWrites, beads: digestBeadRows(extras.snapshot?.current ?? [], extras.handWrites), deferred_ticks: deferredTicks }, verification: "PERFORMED" };
}

async function runResume(request: ParsedCommand): Promise<CliOk> {
	let base: { env: Env; resultDir: string; timeoutS: number; boardChannel: string | null };
	try {
		base = baseOpts(request, "resume");
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Pass the missing flag; nothing ran.");
		throw error;
	}
	const bead = flag(request, "--bead") ?? request.argument;
	if (bead === undefined) return refusal("MISSING_FLAG", "pipeline resume needs --bead ID", "Pass --bead <id>; nothing ran.");
	let path: string;
	try {
		path = ledgerPathFor(base.resultDir, bead);
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Fix the bead id; nothing ran.");
		throw error;
	}
	const ledger = readLedger(path);
	if (ledger === null) return refusal("RESUME_NOT_FOUND", `no ledger for ${bead} in ${base.resultDir}; resume continues a recorded pipeline, it never starts one`, "Run pipeline run first, or point --result-dir at the run's dir."); await markDriverLost(path, ledger);
	try {
		const resumeOpts: PipelineRunOptions = {
			bead: ledger.bead,
			repo: flag(request, "--repo") ?? ledger.repo,
			parent: ledger.parent,
			paths: ledger.paths,
			seat: flag(request, "--actor") ?? ledger.seat,
			lead: flag(request, "--lead") ?? ledger.lead,
			// RESUMEMODEL1: only an explicit resume flag moves a role; otherwise
			// the recorded models survive (applyResumeModels is a no-op).
			builderModel: flag(request, "--builder-model"),
			reviewerModel: flag(request, "--reviewer-model"),
			verifierModel: flag(request, "--verifier-model"),
			requireDistinctReviewModel: ledger.requireDistinctReviewModel,
			attempt: ledger.attempt,
			resultDir: base.resultDir,
			timeoutS: base.timeoutS,
			boardChannel: base.boardChannel ?? ledger.boardChannel,
			env: base.env,
		};
		let result: PipelineResult;
		try {
			result = ledger.state === AWAITING_INSTALL ? await resumeAwaitingInstall(resumeOpts) : await runBeadPipeline(resumeOpts);
		} catch (error) {
			if (!(error instanceof PipelineCancelled)) throw error;
			result = { bead: ledger.bead, state: error.state, ledgerPath: ledgerPathFor(base.resultDir, ledger.bead), landedSha: ledger.shas.landed, verifierOutcome: null, tokensTotal: ledger.tokensTotal, detail: `cancelled while resuming (${error.state})` };
		}
		return { code: 0, data: { overall: result.state, bead: result.bead, state: result.state, landed: result.landedSha, verifier: result.verifierOutcome, tokens: result.tokensTotal, detail: result.detail, ledger: result.ledgerPath, ...(result.deferred === undefined ? {} : { deferred: result.deferred }) }, verification: "PERFORMED" };
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Fix the flags or environment; the ledger is unchanged.");
		throw error;
	}
}

/** ORPHANLEDGER1 (ompkit-6riy6): a non-terminal ledger whose recorded driver is gone becomes DEFERRED:driver-lost at the station it left; candidate, holds and checkouts stay. */
async function markDriverLost(path: string, ledger: PipelineLedger): Promise<boolean> {
	if (isTerminal(ledger.state) || isDeferred(ledger.state) || ledger.driver === undefined || !["ADMITTED", "BUILDING", "REVIEWING", "LANDING", "VERIFYING"].includes(ledger.state)) return false;
	const state = await driverState(ledger.driver); if (!isDead(state)) return false; const at = new Date().toISOString(); const from = ledger.state as DeferFrom; ledger.state = "DEFERRED:driver-lost"; ledger.deferredFrom = from; ledger.deferredSince = at; ledger.deferredTicks = 1; ledger.deferredCodeTicks = 1; ledger.updatedAt = at;
	event(ledger, `driver pid ${String(ledger.driver.pid)} is gone (${state}) during ${from}: DEFERRED:driver-lost`); writeLedgerAtomic(path, ledger); return true; }
/** How long `pipeline cancel` waits for a signalled run to finish its own cancel and exit before it stops the run with SIGKILL. */
const CANCEL_WAIT_MS = 60_000;

/**
 * The recorded driver's state: "live" only when its pid still runs with the recorded start time. With no recorded start,
 * a pid signal 0 cannot find is "dead" and anything else is "unknown"; an unreadable probe is "unknown".
 */
async function driverState(driver: { pid: number; start: string }): Promise<string> {
	if (driver.start === "") {
		try {
			process.kill(driver.pid, 0);
			return "unknown";
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "ESRCH" ? "dead" : "unknown";
		}
	}
	try {
		return (await probeIncarnation({ pid: driver.pid, start: driver.start })).state;
	} catch {
		return "unknown";
	}
}

/**
 * CANCELADMIT1: the one sanctioned stop for a conveyor run. Writes a cancel request beside the ledger, signals the run's own
 * recorded driver (pid and start time, never a name match) and waits until that process is gone; the driver's exit sweeps
 * every process group its roles started. Whatever the driver did not release (a ledger with no live driver, a deferred
 * wait, a dead run, a release that failed) is finished here, with tracker calls run from the bead's repo. Exit 0 only when
 * the ledger is CANCELLED, its hold released, its claim no longer active and the request gone; otherwise 2 names what is
 * left and the request stays, so a second cancel finishes it. Refuses a driver it cannot identify and a shared
 * `pipeline serve` driver mid-station, and never releases anything while the driver may still run.
 */
async function runCancel(request: ParsedCommand): Promise<CliOk> {
	let base: { env: Env; resultDir: string; timeoutS: number; boardChannel: string | null };
	try {
		base = baseOpts(request, "cancel");
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Pass the missing flag; nothing was stopped.");
		throw error;
	}
	const bead = flag(request, "--bead") ?? request.argument?.split(" ")[1];
	if (bead === undefined) return refusal("MISSING_FLAG", "pipeline cancel needs --bead ID", "Pass --bead <id>; nothing was stopped.");
	const reason = flag(request, "--reason");
	if (reason === undefined) return refusal("MISSING_FLAG", "pipeline cancel needs --reason TEXT: an operator stop records why", "Pass --reason '<why>'; nothing was stopped.");
	let path: string;
	try {
		path = resolve(ledgerPathFor(base.resultDir, bead));
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Fix the bead id; nothing was stopped.");
		throw error;
	}
	const ledger = readLedger(path);
	if (ledger === null) return refusal("CANCEL_NOT_FOUND", `no ledger for ${bead} in ${base.resultDir}`, "Point --result-dir at the run's dir; nothing was stopped.");
	const holdLeft = (l: PipelineLedger): boolean => !l.reservation.released && l.reservation.paths.length > 0;
	const leftover = ledger.state.startsWith("CANCELLED:") && (existsSync(cancelRequestPath(path)) || holdLeft(ledger));
	if (isTerminal(ledger.state) && !leftover) return refusal("ALREADY_TERMINAL", `${bead} is already ${ledger.state}; nothing to cancel`, "Nothing was stopped; a new run needs pipeline run --new-attempt.");
	// Even a cancel finishing an earlier one probes the driver: nothing is released while it may still run.
	const driver = ledger.driver;
	const state = driver === undefined ? "none" : await driverState(driver);
	if (state === "unknown") {
		return refusal("CANCEL_DRIVER_UNKNOWN", `cannot prove whether pid ${String(driver?.pid)} is still ${bead}'s driver (no readable start time)`, "Nothing was stopped; check that pid by hand, stop it, then rerun pipeline cancel.");
	}
	const live = driver !== undefined && state === "live";
	// A live serve driver is signalled for no single bead, and between its ticks it can still write this ledger: refuse while it runs.
	if (live && driver.shared) {
		return refusal("CANCEL_SHARED_DRIVER", `${bead} is under pipeline serve (pid ${String(driver.pid)}), which drives other runs too and may write this ledger`, "Nothing was stopped; stop that serve process (its runs release their holds), then rerun pipeline cancel.");
	}
	// The tracker is found from the working directory, so cleanup must run in the bead's own repo; a relative path from the run cannot be trusted here.
	const repo = flag(request, "--repo") ?? ledger.repo;
	if (!isAbsolute(repo)) {
		return refusal("CANCEL_REPO_RELATIVE", `the ledger records the repo as ${JSON.stringify(repo)}, a relative path`, "Nothing was stopped; rerun with --repo <absolute path of the bead's repo>.");
	}
	const by = flag(request, "--actor") ?? base.env["AGENT_NAME"] ?? "unknown";
	// After a SIGKILL the role processes are the reaper's; this command cannot see them, so the operator confirms they are gone.
	const killedMark = (): boolean => {
		try {
			const raw: unknown = JSON.parse(readFileSync(cancelRequestPath(path), "utf8"));
			return typeof raw === "object" && raw !== null && "killed" in raw && raw.killed === true;
		} catch {
			return false;
		}
	};
	const rolesGone = boolFlag(request, "--roles-gone");
	const unconfirmed = (): CliOk => refusal("CANCEL_ROLES_UNCONFIRMED", `${bead}'s driver stopped without acknowledging the cancel (or was SIGKILLed); its role processes were left to the run reaper`, "Check that no process of this run is left (its checkout paths), then rerun pipeline cancel with --roles-gone.");
	if (killedMark() && !rolesGone) return unconfirmed();
	if (!existsSync(cancelRequestPath(path))) writeFileSync(cancelRequestPath(path), `${JSON.stringify({ reason, by, attempt: ledger.attempt, at: new Date().toISOString() })}\n`, "utf8");
	let how: string;
	if (live && !driver.shared) {
		// Gone means dead, reused or a zombie; an unreadable probe is treated as still running.
		const gone = async (): Promise<boolean> => isDead((await driverState(driver)) as Parameters<typeof isDead>[0]);
		try {
			process.kill(safePid(driver.pid), "SIGTERM");
		} catch {
			// ESRCH: it exited between the probe and the signal; the wait below sees it gone.
		}
		let exited = false;
		const deadline = Date.now() + CANCEL_WAIT_MS;
		while (!exited && Date.now() < deadline) {
			// The run finishes its cancel from its signal handler and then exits; nothing to await but the process.
			await Bun.sleep(100);
			exited = await gone();
		}
		how = `signalled driver pid ${String(driver.pid)}; it exited`;
		if (!exited) {
			// Record first that the roles become the reaper's, so a cancel that dies right after the kill still makes the next one confirm them gone.
			writeFileSync(cancelRequestPath(path), `${JSON.stringify({ reason, by, attempt: ledger.attempt, killed: true, at: new Date().toISOString() })}\n`, "utf8");
			if ((await driverState(driver)) === "live") process.kill(safePid(driver.pid), "SIGKILL");
			const killDeadline = Date.now() + 5_000;
			while (!exited && Date.now() < killDeadline) {
				await Bun.sleep(100);
				exited = await gone();
			}
			if (!exited) {
				return {
					code: 2,
					data: { overall: "INCOMPLETE", bead, state: ledger.state, detail: `driver pid ${String(driver.pid)} is still running after SIGTERM and SIGKILL; nothing was released`, problems: [], ledger: path },
					errors: [{ code: "CANCEL_DRIVER_ALIVE", message: `driver pid ${String(driver.pid)} did not exit`, remediation: "Stop that pid by hand, then rerun pipeline cancel with --roles-gone once no process of this run is left; the request stays." }],
					verification: "PERFORMED",
				};
			}
			// SIGKILL skips the driver's own exit sweep; its role groups are left to the run reaper, which sweeps them
			// asynchronously. Release nothing now; the request marked above makes the rerun need --roles-gone.
			return {
				code: 2,
				data: { overall: "INCOMPLETE", bead, state: readLedger(path)?.state ?? ledger.state, detail: `driver pid ${String(driver.pid)} did not exit within ${String(CANCEL_WAIT_MS / 1000)}s and was SIGKILLed; its role processes are swept by the run reaper, so nothing was released yet`, problems: [], ledger: path },
				errors: [{ code: "CANCEL_DRIVER_KILLED", message: `driver pid ${String(driver.pid)} was SIGKILLed`, remediation: "Check that no process of this run is left (its checkout paths), then rerun pipeline cancel with --roles-gone; the request stays." }],
				verification: "PERFORMED",
			};
		}
	} else {
		how = leftover ? "finishing a cancel left incomplete" : driver === undefined ? "no driver recorded; finished the ledger here" : `driver pid ${String(driver.pid)} is not driving this run (${state === "live" ? "a serve process between ticks" : state}); finished the ledger here`;
	}
	// The driver's acknowledgement is the CANCELLED ledger its handler writes after sweeping its role groups. A recorded
	// driver that is gone without it (killed by someone else, crashed, or a cancel of ours that SIGKILLed it) left its
	// roles to the run reaper: nothing is released until the operator confirms them gone. A serve process between ticks
	// runs no role of this bead, and a run with no driver record had not started one.
	const after = readLedger(path)?.state;
	if (after !== undefined && isTerminal(after) && !after.startsWith("CANCELLED:")) {
		// The run ended on its own (CLOSED, BLOCKED, PARKED) while this cancel waited: its outcome stands.
		try {
			unlinkSync(cancelRequestPath(path));
		} catch {
			// Already gone.
		}
		return refusal("RUN_ENDED_FIRST", `${bead} ended ${after} before the cancel took effect; its outcome stands`, "Nothing was cancelled. A new run needs pipeline run --new-attempt.");
	}
	const acked = readLedger(path)?.state.startsWith("CANCELLED:") ?? false;
	const unswept = driver !== undefined && !(state === "live" && driver.shared) && !acked;
	if (unswept && !killedMark()) writeFileSync(cancelRequestPath(path), `${JSON.stringify({ reason, by, attempt: ledger.attempt, killed: true, at: new Date().toISOString() })}\n`, "utf8");
	if ((unswept || killedMark()) && !rolesGone) return unconfirmed();
	let current = readLedger(path) ?? ledger;
	let problems: string[] = [];
	// A writer that passed the cancelled-ledger check just before the cancel landed can still rename over it once: finish again until it holds.
	for (let round = 0; round < 3 && (!current.state.startsWith("CANCELLED:") || existsSync(cancelRequestPath(path)) || holdLeft(current)); round += 1) {
		const cwd = process.cwd();
		try {
			// The tracker is found from the working directory, so the claim is released from the bead's own repo.
			process.chdir(repo);
			problems = await cancelLedger(base.env, current, path, readCancelRequest(path, current.attempt) ?? { reason, by }, base.timeoutS, true);
		} catch (error) {
			if (!(error instanceof PipelineRefusal && error.code === "RUN_ENDED_FIRST")) throw error;
			try {
				unlinkSync(cancelRequestPath(path));
			} catch {
				// Already gone.
			}
			return refusal("RUN_ENDED_FIRST", error.message, "Nothing was cancelled; the run's own outcome stands. A new run needs pipeline run --new-attempt.");
		} finally {
			process.chdir(cwd);
		}
		current = readLedger(path) ?? current;
		if (problems.length > 0) break;
	}
	if (!current.state.startsWith("CANCELLED:")) problems.push(`ledger is ${current.state}, not cancelled`);
	if (holdLeft(current)) problems.push(`hold still recorded on ${current.reservation.paths.join(", ")}`);
	if (existsSync(cancelRequestPath(path)) && problems.length === 0) problems.push("cancel request still present");
	if (problems.length > 0) {
		return {
			code: 2,
			data: { overall: "INCOMPLETE", bead, state: current.state, detail: how, problems, ledger: path },
			errors: [{ code: "CANCEL_INCOMPLETE", message: problems.join("; "), remediation: "Fix the named condition, then rerun pipeline cancel; it finishes what is left." }],
			verification: "PERFORMED",
		};
	}
	return { code: 0, data: { overall: current.state, bead, state: current.state, detail: how, problems, ledger: path }, verification: "PERFORMED" };
}

async function runStats(request: ParsedCommand): Promise<CliOk> {
	const env = cleanEnv(process.env);
	const resultRoot = flag(request, "--result-root") ?? flag(request, "--result-dir") ?? env["PIPELINE_RESULT_DIR"];
	if (resultRoot === undefined) {
		return refusal("MISSING_FLAG", "pipeline stats needs --result-root DIR", "Pass --result-root <dir>; nothing ran.");
	}
	let tracker: StreakSummary | null = null;
	try {
		tracker = await readTrackerStreak(process.cwd(), { env });
	} catch {
		tracker = null;
	}
	const stats = renderStats(resultRoot, tracker);
	if (request.json || request.robot) {
		return { code: 0, data: { overall: "OK", rows: stats.rows, streak: stats.streak, pipelineStreak: stats.pipelineStreak, trackerStreak: stats.trackerStreak, streakDisagree: stats.disagree, beadsAtRoundCap: stats.beadsAtRoundCap, text: stats.text }, verification: "PERFORMED" };
	}
	return { code: 0, data: { overall: "OK", text: stats.text }, verification: "PERFORMED" };
}

/**
 * The verb of `pipeline andon <verb>`. The real parser makes `andon` the command and the verb its one
 * argument; the pipeline test harness passes the whole tail ("andon stop") in `argument` with
 * `command.name === "pipeline"`, so both spellings resolve here.
 */
function andonVerb(request: ParsedCommand): string | null {
	const words = (request.argument ?? "").trim().split(/\s+/).filter(Boolean);
	const verb = request.command.name === "andon" ? words[0] : words[1];
	return verb === undefined ? null : verb;
}

/** A countermeasure bead's tracker state, or null when no repo can show it. */
function countermeasureState(bead: string, repos: string[], env: Env, timeoutS: number): string | null {
	const argv = [bin(env, "PIPELINE_BR", "br"), "show", bead, "--format", "json"];
	for (const cwd of repos) {
		let show: RunResult;
		try {
			show = runSync(argv, { cwd, env, deadline_s: Math.min(timeoutS, 30), max_output_bytes: 1 << 20 });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") continue;
			throw error;
		}
		if (show.rc !== 0) continue;
		let doc: unknown;
		try {
			doc = JSON.parse(new TextDecoder().decode(show.stdout));
		} catch {
			return null;
		}
		if (Array.isArray(doc) && doc.length !== 1) return null;
		const row = (Array.isArray(doc) ? doc[0] : doc) as { id?: unknown; status?: unknown } | null;
		if (row !== null && typeof row === "object" && row.id === bead && typeof row.status === "string") return row.status;
		return null;
	}
	return null;
}

function andonStopData(outcome: StopOutcome): Record<string, unknown> {
	return {
		overall: outcome.changed ? "CHANGED" : "UNCHANGED",
		key: outcome.key,
		since: outcome.record.since,
		why: outcome.record.why,
		bead: outcome.record.bead,
		state: outcome.record.state,
		class: outcome.record.class,
		repeat: outcome.record.repeat,
		text: `ANDON STOP ${outcome.key}: ${outcome.record.why}`,
	};
}

function andonStop(request: ParsedCommand, base: { env: Env; resultDir: string; timeoutS: number }, dir: string): CliOk {
	const bead = flag(request, "--bead");
	const all = boolFlag(request, "--all");
	if (all === (bead !== undefined)) {
		return refusal("ANDON_REFUSED", "andon stop needs exactly one of --bead ID or --all", "Pass --bead ID with --state STATE for one key, or --all for the whole line; nothing was stopped.");
	}
	const why = flag(request, "--why");
	const repeat = boolFlag(request, "--repeat");
	const stopClass = flag(request, "--class");
	const countermeasure = flag(request, "--countermeasure");
	if (all) {
		// Only the structured stop can retain a countermeasure; otherwise keep the manual form.
		const outcome = recordStop(dir, { key: ANDON_ALL, why, manual: countermeasure === undefined ? why : undefined, countermeasure });
		return { code: 0, data: andonStopData(outcome), verification: "PERFORMED" };
	}
	const state = flag(request, "--state");
	if (bead === undefined || state === undefined) {
		return refusal("ANDON_REFUSED", "andon stop --bead needs --state STATE", "Pass --bead ID --state STATE (what the bead ended with); nothing was stopped.");
	}
	if (bead === ANDON_ALL) {
		return refusal("ANDON_REFUSED", `${ANDON_ALL} is not a bead id; --all stops the whole line`, "Use --all for the whole line, or pass the bead id; nothing was stopped.");
	}
	if (bead === ANDON_LOG) {
		return refusal("ANDON_REFUSED", `${ANDON_LOG} is the andon log, not a key`, "Pass the bead id; nothing was stopped.");
	}
	const unsafe = unsafeKeyReason(bead);
	if (unsafe !== null) {
		return refusal("ANDON_REFUSED", `refusing andon key ${JSON.stringify(bead)}: ${unsafe}`, "Pass the bead id as the tracker spells it; nothing was stopped.");
	}
	try {
		ledgerPathFor(base.resultDir, bead);
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal("ANDON_REFUSED", error.message, "Pass the bead id as the tracker spells it (1-64 chars of A-Za-z0-9._-); nothing was stopped.");
		throw error;
	}
	const outcome = recordStop(dir, { key: bead, bead, state, class: stopClass, repeat, why, countermeasure });
	return { code: 0, data: andonStopData(outcome), verification: "PERFORMED" };
}

function runAndonStatus(request: ParsedCommand, base: { env: Env; resultDir: string; timeoutS: number }, dir: string): CliOk {
	const repos = csvFlag(request, "--repo");
	const search = repos.length > 0 ? repos : [process.cwd()];
	const data = andonStatus(dir, (bead) => countermeasureState(bead, search, base.env, base.timeoutS));
	return { code: 0, data: { overall: "OK", ...data }, verification: "PERFORMED" };
}

/** CLI entry for `omp-kit pipeline andon stop|status`; `release` lands with the countermeasure check (ompkit-muicf). */
async function runAndon(request: ParsedCommand): Promise<CliOk> {
	let base: { env: Env; resultDir: string; timeoutS: number; boardChannel: string | null };
	try {
		base = baseOpts(request, "andon");
	} catch (error) {
		if (error instanceof PipelineRefusal) return refusal(error.code, error.message, "Pass --result-dir DIR (or PIPELINE_RESULT_DIR); nothing ran.");
		throw error;
	}
	const verb = andonVerb(request);
	if (verb === null) {
		return refusal("MISSING_ARGUMENT", "pipeline andon needs a verb: stop, release or status", "Use omp-kit pipeline andon status --result-dir DIR, or stop --bead ID --state STATE; nothing ran.");
	}
	const dir = andonDir(base.resultDir);
	if (verb === "stop") return andonStop(request, base, dir);
	if (verb === "status") return runAndonStatus(request, base, dir);
	if (verb === "release") {
		return refusal("ANDON_RELEASE_PENDING", "andon release is not shipped in this slice (bead ompkit-muicf, FLOORANDON1b)", "Nothing changed. Stop with pipeline andon stop and read the countermeasure state from pipeline andon status; release lands with the countermeasure check.");
	}
	return refusal("ANDON_REFUSED", `unknown andon verb ${JSON.stringify(verb)}; want stop, release or status`, "Use omp-kit pipeline andon stop|release|status; nothing ran.");
}

/** CLI entry for `omp-kit pipeline run|serve|digest|resume|stats|cancel|andon`. Batch was replaced by the code dispatcher `serve`. */
export async function pipelineCommand(request: ParsedCommand): Promise<CliOk> {
	const sub = request.command.name === "pipeline" ? (request.argument ?? "").split(" ")[0] ?? "" : request.command.name;
	if (sub === "run") return runOne(request);
	if (sub === "check") return runCheck(request);
	if (sub === "serve") return runServe(request);
	if (sub === "batch") return refusal("BATCH_REMOVED", "pipeline batch was replaced by the code dispatcher pipeline serve", "Use omp-kit pipeline serve --repo PATH --result-dir DIR --once; no model dispatches batches.");
	if (sub === "digest") return runDigest(request);
	if (sub === "resume") return runResume(request);
	if (sub === "stats") return runStats(request);
	if (sub === "cancel") return runCancel(request);
	if (sub === "andon") return runAndon(request);
	return refusal("MISSING_ARGUMENT", "pipeline needs run|serve|digest|resume|stats|cancel|andon", "Use omp-kit pipeline serve --repo PATH --result-dir DIR --once, or pipeline run --bead ID --repo PATH --result-dir DIR.");
}

export { PACKET_BUDGET_BYTES };

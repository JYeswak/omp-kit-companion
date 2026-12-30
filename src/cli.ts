#!/usr/bin/env bun
import { runReservation } from "./board-reservations-cli.ts";
import { pipelineCommand } from "./bead-pipeline.ts"; import { nextActionCommand } from "./next-action.ts"; import { canonHandbackCommand } from "./canon-handback.ts";
import { preflightBead, preflightCommit } from "./preflight.ts"; import { priorArtSearchCommand, priorArtBlindCommand } from "./prior-art-cli.ts";
import { reviewApproveCommand } from "./approval-command.ts";
import { sliceVerify } from "./slice-verify.ts";
import { liveReadback, liveReadbackAll, landedBeadCommitMap, parseBoxes, recordBox, unreplayableReason, validateBackgroundVerifierAuthor, verifyBead, verifyMigrationCount, verifyProject, verifySweep } from "./verify.ts"; import { rebindVerifyLedger, resolveVerifyStateRoot } from "./verify-ledger.ts"; import { runLedgerRebindCommand } from "./verify-ledger-rebind.ts";
import { readLoopCloseConfig, runLoopClose, type LoopCloseConfig } from "./loop-close.ts";
import { gateEventsPath } from "../extensions/gate-events.ts";
import { inspectModelLedger, observeWorkingModel, MODEL_JOURNAL_WINDOW_BYTES, MODEL_LEDGER_MAX_FILES, MODEL_LEDGER_MAX_READ_BYTES, MODEL_LEDGER_RETENTION_DAYS, MODEL_LEDGER_MAX_DAY_BYTES, MODEL_LEDGER_MAX_EVENT_BYTES } from "./model-ledger.ts";
import { renderEnvelope } from "./kitlib/findings.ts";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { cpus, loadavg, tmpdir } from "node:os";
import { createInterface } from "node:readline";
import { isatty } from "node:tty";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { COMMANDS as BASE_COMMANDS, GLOBAL_FLAGS, REFUSAL_DATA_SCHEMA, commandFlags, findCommand as findRegisteredCommand, type Command, type Flag } from "./commands.ts";
import { RELEASE_DATA } from "./release-assets.ts";
import { siteCatalogCommand, siteCheckCommand, siteCreditsCommand, siteCommand, siteMetricsCommand, siteNewCommand, sitePublishCommand, siteRenderCommand, siteReviewCommand, siteScoreCommand, siteSelftestCommand, siteVisualCommand } from "./site.ts";
import { integrationsWorkRoot, ownedTmp, type OwnedTmp } from "./kitlib/tmp.ts";
import { run as runBounded, runSync as runBoundedSync, type RunResult } from "./kitlib/run.ts";
import { runIsolatedShell, runtimeTempRoot } from "./runtime.ts";
import { listRepoCheckouts } from "./ovnfs-checkouts.ts";
import { audit, undo, why } from "./audit.ts";
import { LAND_GUARD_PUBLIC_IDENTITY, inspectLandGuard } from "./land.ts";
import { landCommandWithClose, landJournalCommand } from "./land-close.ts";
import { pushCheckCommand } from "./push-check.ts"; import { reproCheckCommand } from "./repro-check.ts";
import { prOpenCommand } from "./pr.ts";
import { shipsignalCommand } from "./shipsignal-sources.ts";
import { ovnfsLandCommand } from "./ovnfs-land.ts";
import { saveCommand } from "./save.ts";
import { convergeCommand } from "./converge.ts";
import { stateCommand } from "./state.ts";
import { applyExtensions, inspectPendingExtensions, planExtensions } from "./apply-extensions.ts";
import { analyzeRegexBudgetOutput, applyPlugin, planPlugin, pluginPackageHash, pluginProfileHashes, readPluginReceipt, undoPlugin, type PluginProfile, type PluginRunner, type PluginSnapshot, type RegexBudgetSelection } from "./apply-plugin.ts";
import { applyPolicyPlan, inspectPolicySettings, planPolicy, undoPolicyReceipt } from "./apply-policy.ts";
import { applyRulePlan, collisionRefusal, planRules } from "./apply-rules.ts";
import { applyMigration, planMigration, planMigrationMutation } from "./migrate.ts";
import { applyRepairPlan, planDeepDoctor, planRepair, type RepairDecision } from "./repair.ts";
import { applyRepoIndexRepair, planRepoIndexRepair } from "./repo-index.ts";
import { ContextInputError, contextFinding, runCapabilitiesCheck, runContextInventory, validateProfileName } from "./context.ts";
import { renderSkillSet, SkillSetInputError } from "./skill-set.ts";
import { nativeRchExecutor, runRchCycle } from "./rch-cycle.ts";
import { CORPUS_PLAN, CorpusInputError, runCorpus } from "./corpus.ts";
import { calibrateCorpus, type CalibrationInput, type FireLabel } from "./rule-calibration.ts";
import { DIAGNOSTIC_SCOPE_COMPONENTS, diagnose, health, inspectDicklesworthstone, inspectRegexTools, type DiagnosticStatus, type Finding } from "./diagnostics.ts";
import { githubFinding, probeGithubCapabilities } from "./gh-doctor.ts";
import { inspectWorkFleet, resolveWorkRoots } from "./work-doctor.ts";
import { applyBrowserReap, collectBrowserProcesses, inspectBrowserProcesses, planBrowserReap } from "./browser-doctor.ts";
import { AgentChromeError, localAgentChrome } from "./agent-chrome.ts";
import { inspectOmpSessions } from "./session-doctor.ts";
import { censusLoad, loadAlert } from "./load-doctor.ts";
import { desktopTernWindow } from "./tern-native.ts";
import { defaultTernIo, type TernSeatBinding } from "./plane-tern.ts";
import { inspectSecrets, secretsScanInputFromEnv } from "./secrets-doctor.ts";
import { runWorktreeResync, staleWorktreeDoctor } from "./worktree-resync.ts";
import { inspectPushLatency } from "./push-latency.ts";
import { releaseReadyFinding } from "./release-ready.ts";
import { inspectLspReadiness, planLspSetup, type LspReadinessInput, type LspReadinessReport } from "./lsp-readiness.ts";
import { probeLspReadiness } from "./lsp-probe.ts";
import { inspectMcpReadiness, mcpExample } from "./mcp-readiness.ts";
import { discoverSources, inspectMcpSources, listOmpProfiles, readSource, selectProfiles, type OmpProfileDir } from "./mcp-sources.ts";
import { applyMcpPlan, chooseMcpSelection, McpApplyError, parseEnvCommand, parseTimeouts, planMcpApply, planMcpEdit, readOverride, type McpApplyPlan, type WizardIo } from "./mcp-apply.ts";
import { parseCallSpec, parseExpectSpec, probeMcpProfiles, type McpCallSpec } from "./mcp-probe.ts";
import { defaultInventoryDeps, inventoryServices, ServicesInputError } from "./services.ts";
import { auditMemoryAtRest } from "./memory-audit.ts";
import { inspectMemoryReadiness } from "./memory-readiness.ts";
import { applyKitUpdate, KitUpdateHoldError, kitUpdateEnvelope, planKitUpdate, reconcilePendingUpdate, undoKitUpdate, type KitUpdateInput } from "./kit-update.ts";
import { KIT_UPDATE_REPO_PATTERN, kitUpdateJobOverall, kitUpdateStatus, relinkKitPlugin, retainReleases, runKitUpdateJob, runningReleaseVersion } from "./kit-update-job.ts";
import { runStartProbe } from "./start-probe.ts";
import { claudeSaveServiceConfig, claudeSaveUserConfigPath, runClaudeSaveJob, runGitleaksScan, type GitleaksScanRequest } from "./claude-save-job.ts";
import { ensureMutationStateRoot, writePrivate, type PendingInspection } from "./mutations.ts";
import { releaseRoot, resolveOmpIdentity } from "./paths.ts";
import { inspectProjectTrust } from "./project-trust.ts";
import { applyProjectAdd, applyProjectGoal, planProjectAdd, planProjectGoal, projectStatus, projectStatusAll, undoProjectAdd } from "./project-add.ts";
import { PROFILE_RECIPE_KINDS, renderRecipe } from "./profile-recipes.ts";
import { confirmMutation, renderOutput, type PresentationResult } from "./output.ts";
import { isPostcheckProfile, readLiveVerdictIds, redactFullTestCause, redactFullTestText, runFullTest, type FullTestCause, type FullTestReport } from "./full-test-runner.ts";
import { ompFingerprint, recordTestReceipt, type OmpFingerprint } from "./omp-watch.ts"; import { cleanupOffNotice, ensureStateRootDir, inspectStateRoot, repairStateRootMode, type StateRootIssue } from "./state-root.ts";
import { graphHygieneCommand } from "./graph-hygiene.ts";
import { runFastTest, type FastTestReport } from "./test-runner.ts";
import { bundledTestVerdict } from "./test-verdict.ts";
import { parseRepeatReceipt, repeatScenarioResult, repeatVerdict, type RepeatReceipt } from "./repeat-stats.ts";
import { runMutants, MutantsInputError } from "./mutants.ts";
import { runMetamorphicReport } from "./metamorphic.ts";
import { INTEGRATIONS, runIntegrations, IntegrationsInputError } from "./integrations.ts";
import { ExternalPackInputError, readExternalPackSnapshot, runExternalPackTest } from "./external-pack.ts";
import { runInstalledRuleReview } from "./rule-review-runner.ts";
import { FalseFireInputError, runFalseFireReduction } from "./false-fire.ts";
 import { matchesBounded } from "./regex-guards.ts";
import { CACHE_NAME, STALE_AFTER_MS, readCacheFile, readStatus, waitForCi } from "./ci-cache.ts";
import { runCiPollerServiceJob } from "./main-red.ts";
import { dispatchServiceTick } from "./service-run.ts";
import { ExternalLiveInputError, runExternalLive, type ExternalLiveInput } from "./external-live.ts";
import { KNOWN_JOBS, CC_SERVICE_ADAPTER, checkService, checkServiceLinux, defaultRunner, executableFile, installService, installServiceDisabled, installSystemd, installSystemdDisabled, jobReceiptPath, lockedJobCapMs, notifyJobFailure, oversizedOwnLogs, planInstall, plistPath, queryPrint, readInstalledPlist, renderLaunchdPlist, renderSystemdUnits, resolveFleetAdapter, resolveWatchTarget, runLoadWatch, serviceLabel, stableLauncher, serviceHome, superviseScratchJob, systemctlState, systemdTimer, uninstallService, uninstallSystemd, type ServiceCheck, type ServiceJobDef } from "./service.ts";
import { ccServiceCommand, daemonLiveness, fleetFlushLogPath, fleetWatchConfigPath, jobCodePrefix, launchdLoaded, resolveOperatorCommand, type OperatorCommand, type ServiceProgram } from "./service.ts";
import { ccStateDir, scratchRetentionRoot, scratchRetentionWrites } from "./service.ts";
import { retainOmpSessions } from "./session-retain.ts";
import { ledgerRetentionMountRefusal, retainStateLedgers, type LedgerRetentionReport } from "./ledger-retain.ts";
import { applyScratch, callerSeat, createScratch, defaultLiveness, defaultRunner as scratchRunner, disposalGate, exportCommitToScratch, fileGapReports, fleetWatchRepos, isApplyFailure, isInspectionUnknown, logOwedFlag, OWED_FLAG_POINTS, owesRelease, ownedScratch, planScratch, releaseScratch, SCRATCH_BINS, type ScratchApplyResult } from "./scratch.ts";
import { admitLargeByteWork, admitTrackedTree } from "./disk-admission.ts"; import { runScratchMoveCommand } from "./scratch-move-command.ts";
import { admitScratchWrite, auditScratchBudgets, defaultBudgetLedgerPath, releaseBudgetEntry, SCRATCH_EXPORT_DIRECTORY, SCRATCH_REAPER_ENTRY_BUDGET, SCRATCH_REAPER_HEADROOM_MS, selfOpenProbe, updateScratchUsers } from "./scratch.ts";
import { applyCheckoutReap, CHECKOUT_IDLE_DAYS_DEFAULT, checkoutArchiveRoot, diffCheckoutEmpty, listIdleEmptyCheckouts, planCheckoutReap, sizeCheckoutBytes } from "./checkout-reap.ts"; import { checkoutBrokerCommand, checkoutNewCommand } from "./checkout-broker.ts";
import { checkoutsCommand } from "./checkout-reap-command.ts"; import { censusCommand } from "./checkout-census-probe.ts"; import { hooksWhereCommand } from "./hooks-where.ts";
import { appendLog, type ScratchReleaseOptions } from "./scratch.ts";
import { registerTernHandlers } from "./tern/omp-adapter.ts";
import { hasInheritedHeavyLease, runHeavy } from "./heavy.ts";
import { runPlanningScore } from "./planning-score.ts"; import { planningSkillsCommand } from "./planning-skills-cli.ts";
import { runPlanningProcessCompareCli } from "./planning-version.ts";
import { runPlanningKickoff } from "./planning-kickoff.ts"; import { runPlanningAdoptCommand } from "./planning-adopt.ts";
import { runPlanningReviews } from "./planning-reviews.ts"; import { planningReviewCommand } from "./planning-review-record.ts";
import { runPlanningRound } from "./planning-round.ts"; import { planningRoundModesCommand, writeRoundSnapshot } from "./planning-close.ts";
import { runPlanningAdmission, runPlanningConvert } from "./planning-convert.ts";
import { runPlanningPrompt } from "./planning-prompt.ts";
import { missionAnchorStatus, validateMissionRecord } from "./mission.ts";
import { closeQueue, landingCommits, readDrainStore, resolveProjectDb, staleClaims } from "./drain.ts";
import { chooseGraderNext, formatGraderSelection, graderUnavailableSources, type GraderCandidate, type QueueObservation } from "./grader-next.ts";
import { realGradableCandidates } from "./grader-next-sources/gradable.ts";
import { ccGapCandidates } from "./grader-next-sources/cc-gaps.ts";
import { defaultLivenessProbe, holderVerdict, readLivenessSources } from "./holder-liveness.ts";
import { checkInfraCandidate, diffInfraPins, parseInfraPins, promoteInfra, updatePinVersion, type InfraPins } from "./infra.ts";
import { TOOL_NAME_PATTERN, defaultUpgradeRunner, dependentBinaries, findRepoPins, installedDependents, planUpgrade, verifyDependents } from "./infra-upgrade.ts";
import { appendReapReceipt, defaultGitLockLedgerPath, indexLockStaleAfterMs, maybeMoveStaleIndexLock, reapRepoGitLocks, reapStaleAfterMs, reportOrphanedGitHelpers } from "./index-lock.ts";
import { goalSwapCommand } from "./goal-swap-cli.ts";
import { acknowledgeTernPending, dispatchCliSend, routeSendTarget, ternSendSeat } from "./send.ts";
import { findSeatRecordForPane, gateSeatChannelSend, NO_SEAT, seatChannelStateDir, sendSeatChannelMessage } from "./seat-channel.ts";
import { SHA_PATTERN, discoverFleetRepos, formatShaText, lookupSha, type ShaRunner } from "./sha.ts";
import { admitActuator, type AdmissionInput } from "./actuator-admission.ts";
import { reservationAgeFinding } from "./reservation-age.ts";
import { flushPending, inspectFleetScope, liveFleetIo, logFlushReport } from "./fleet-flywheel-doctor.ts";
import { gateFleetWake, inspectFleetLiveset, LIVESET_REMEDIATION, loadFleetLiveset } from "./fleet-liveset.ts";
import { readKitLoad } from "./kit-load-receipt.ts";
import { compareVersions } from "./plugin-release.ts";
import { applyActivationManifest, inspectActivation, liveActivationDeps, recordOptOut, updatePostApplyEnvelope } from "./activation.ts";
import { inspectOwnership, liveOwnershipIo } from "./ownership-doctor.ts";
import { inspectMissionRch, liveMissionRchIo } from "./mission-rch.ts";
import { liveRespawnIdentity, parsePsElapsed, reportStalePanes, respawnPanes, type RespawnDeps } from "./fleet-respawn.ts";
import { readHotPaths } from "./fleet-guard/hot-cap.ts";
import { acquireDaemonLock, acquireRunLock, claimIncarnation, DAEMON_HELD_EXIT, observeServiceLaunchers, OVERLAP_EXIT, readJobOff, readRunClaim, RUN_TIME_CAPS_MS, runWithCap, type RunLock } from "./service-run.ts";
import { ensureServiceLauncher, installPrefix, isServiceLauncher, launcherChildPath, launcherExitStatus, serviceLauncherPath } from "./service-launcher.ts";
import { appendLesson, appendLessonAndCommit, collectCheckinActivity, inspectLessons, isLessonClass, latestCheckinAt, lessonIdentity, lessonRecordId, readLessonsLog, writeCheckin, writeCheckinAndCommit, type AddLessonInput, type CheckinInput } from "./lessons.ts";
import { lessonsDoctorCommand } from "./lessons-doctor-cli.ts";
import { buildFleetLessonsReport, FleetRepoSnapshot, readFleetRepoSnapshot, runFleetLessonsOnce } from "./fleet-lessons.ts";
import { renderMine, runMine } from "./mine.ts"; import { minePatternsCommand } from "./mine-patterns.ts";
import { readSkillMineStatus, renderSkillMineText, runSkillMine } from "./skill-mine.ts";
import { CoverageInputError, renderCoverageText, runCoverage, COVERAGE_DEFAULT_GRACE_HOURS } from "./skill-mine-coverage.ts";
import { runMilestone } from "./milestone.ts";
import { ccSpool, type CcSpool } from "./cc-spool.ts";
import { custodyCheckCommand } from "./custody.ts";
import { intakeCommand } from "./intake-verb.ts";
import { valueCommand } from "./value.ts";
import { createImsgRunner, findImsgBin, notifyBlocked, pollBridge, probeSelfChatMode, readBridgeConfig, restoreNotice, restoreNoticeDue, runBrief, sendReply, type BridgeConfig, type Deliver, type RestoreSeat } from "./imessage-bridge.ts";
import { loadFleetWatchConfig } from "./fleet-watch.ts";
import { looksSecret } from "./mcp-sources.ts";
import { formatNext, next } from "./next.ts";
import { agentMailRetentionRoot, retainAgentMailRotations } from "./am-retain.ts";
import { retainFleetCaches } from "./cache-retain.ts";
import { beadsMigrateCommand } from "./beads-migrate.ts"; import { beadsRepairAcceptanceShapeCommand } from "./beads-acceptance-repair.ts";
import { cleanClosesCommand } from "./clean-closes.ts";
import { BRIEF_SCRATCH_CREATE, briefCacheDir, briefContract, briefCandidates, renderBrief } from "./brief.ts";
import { buildExplainReport } from "./explain.ts";
import { toolsVerifyCommand } from "./tools-manifest.ts"; import { loopCommand, tickCommand } from "./tick-loop.ts";
import { toolsCatalogCommand } from "./tool-catalog.ts";
import { TOOL_UPDATE_LOOKUP_CODE, runToolUpdate, toolsUpdateCommand } from "./tool-update.ts";
import { skillsCanaryCommand, skillsFindCommand, skillsIndexCommand, skillsManualCommand } from "./skills-cli.ts";
import { checkFrontend } from "../skills/frontend-foundations/scripts/check.mjs";
import { selftestFrontend } from "../skills/frontend-foundations/scripts/check-selftest.mjs";
import { checkFrontendLooks, designOnlyClosePreflight } from "./frontend-looks.ts";
const SCHEMA_VERSION = "1";
const PROOF_CLASSES = ["G1 registration", "G2 payload", "G3 prefixes", "G4 isolated live", "installed files", "project shadow", "effective profile"] as const;
const EXIT_CODES = { success: 0, finding: 1, usage_or_blocked: 2, unavailable: 3, retryable: 4, not_run: 77 } as const;

const LIVESET_SETS = ["should_live_and_is", "should_live_but_isnt", "live_but_shouldnt_be", "unknown_unmapped"] as const;
const livesetCommand: Command = {
	name: "liveset", flags: [], usage: "fleet liveset", example: "omp-kit fleet liveset --json", runnable: false,
	description: "Read-only comparison of desired and observed fleet seats; exit 1 on drift or incomplete evidence",
	dataSchema: { type: "object", required: ["overall", "path", "enforcement", ...LIVESET_SETS],
		properties: { overall: { enum: ["OK", "FINDINGS"] }, path: { type: "string" }, enforcement: { enum: ["report-only", "enforce"] },
			...Object.fromEntries(LIVESET_SETS.map(name => [name, { type: "array", items: { type: "object" } }])) } },
};
const ternWindowCommand: Command = {
	name: "tern-window", usage: "fleet tern-window [--tern BIN]", flags: [
		{ name: "--tern", value: "BIN", description: "Native Tern executable (default: tern)" },
	],
	description: "Read the unique local Tern desktop window key; refuse missing or ambiguous desktop evidence",
	example: "omp-kit fleet tern-window --json", runnable: false,
	dataSchema: { type: "object", required: ["window_key"], properties: { window_key: { type: "string" } } },
};
const kitLoadCommand: Command = {
	name: "kit-load", argument: "PID",
	usage: "fleet kit-load PID --session-file PATH --version VERSION [--activation ID]",
	flags: [
		{ name: "--session-file", value: "PATH", description: "Native Tern journal path for this PID" },
		{ name: "--version", value: "VERSION", description: "Exact Kit version expected by the rollout controller" },
		{ name: "--activation", value: "ID", description: "Optional exact native session_activation ID observed after the restart" },
	],
	description: "Read journal- and manifest-bound Kit execution evidence for one live session; never restarts it",
	example: "omp-kit fleet kit-load 1234 --session-file /absolute/session.jsonl --version 0.2.192 --json",
	runnable: false,
	dataSchema: { type: "object", required: ["overall", "expected_version", "loaded"], properties: {
		overall: { enum: ["CURRENT", "STALE", "UNKNOWN"] },
		expected_version: { type: "string" },
		loaded: { type: ["object", "null"] },
	} },
};
const COMMANDS: readonly Command[] = [...BASE_COMMANDS.map(command => command.name === "fleet"
	? { ...command, usage: "fleet liveset|tern-window|kit-load|flush-pending|respawn", description: "Inspect and operate on fleet seats", subcommands: [...(command.subcommands ?? []), livesetCommand, ternWindowCommand, kitLoadCommand] }
	: command), siteCommand];
const findCommand = (name: string, children: readonly Command[] = COMMANDS) => findRegisteredCommand(name, children);

export type CliResult = PresentationResult;
export type ParsedCommand = { command: Command; parent?: Command; flags: ReadonlyMap<string, string | true>; argument?: string; positionals?: readonly string[]; commandArgs?: readonly string[]; json: boolean; robot: boolean };
export type CommandHandler = (request: ParsedCommand) => CliResult | Promise<CliResult>;
const handlers = new Map<string, CommandHandler>();
// DISKADMIT1 (ompkit-774u.9.8): the Python creators of large bytes (scripts/disk_admission.py) call this
// rule through the installed binary so they cannot drift from src/disk-stage.ts. Text mode prints data.text.
registerCommandHandler("disk-admit", (request) => {
	const rawBytes = request.flags.get("--bytes");
	const bytes = typeof rawBytes === "string" && rawBytes !== "" ? Number(rawBytes) : Number.NaN;
	if (!Number.isFinite(bytes) || bytes < 0)
		return refusal("DISK_ADMIT_INVALID", "disk-admit needs a non-negative --bytes count", "Pass --bytes N (for example --bytes 3221225472).");
	const pathFlag = request.flags.get("--path");
	const path = typeof pathFlag === "string" && pathFlag !== "" ? pathFlag : process.cwd();
	const result = admitLargeByteWork(path, bytes);
	const line = result.allowed
		? `DISK_ADMIT ALLOWED free_bytes=${result.freeBytes} needed_bytes=${result.neededBytes} floor_bytes=${result.floorBytes}`
		: `DISK_ADMIT ${result.code} free_bytes=${result.freeBytes ?? "unknown"} needed_bytes=${result.neededBytes} floor_bytes=${result.floorBytes}`;
	const data = { overall: result.allowed ? "OK" : "FINDINGS", line, code: result.allowed ? "ALLOWED" : result.code,
		freeBytes: result.freeBytes, neededBytes: result.neededBytes, floorBytes: result.floorBytes, text: line };
	return { code: result.allowed ? 0 : 10, data, verification: "PERFORMED" };
});
registerCommandHandler("writewatch census", writewatchCommand); registerCommandHandler("writewatch coverage", writewatchCommand); registerCommandHandler("tick run", tickCommand); registerCommandHandler("tick report", tickCommand); registerCommandHandler("tick prove", tickCommand); registerCommandHandler("tick selftest", tickCommand); registerCommandHandler("loop", loopCommand);
registerCommandHandler("graph hygiene", graphHygieneCommand);
registerCommandHandler("tools verify", toolsVerifyCommand);
registerCommandHandler("tools catalog", toolsCatalogCommand);
registerCommandHandler("tools update", toolsUpdateCommand);
registerCommandHandler("skills find", skillsFindCommand);
registerCommandHandler("skills index", skillsIndexCommand);
registerCommandHandler("skills manual", skillsManualCommand);
registerCommandHandler("skills canary-report", skillsCanaryCommand);
registerCommandHandler("frontend check", frontendCheckCommand);
registerCommandHandler("site render", siteRenderCommand);
registerCommandHandler("site check", siteCheckCommand); registerCommandHandler("site credits", siteCreditsCommand);
registerCommandHandler("site catalog", siteCatalogCommand);
registerCommandHandler("site new", siteNewCommand);
registerCommandHandler("site visual", siteVisualCommand);
registerCommandHandler("site review", siteReviewCommand);
registerCommandHandler("site score", siteScoreCommand);
registerCommandHandler("site selftest", siteSelftestCommand);
registerCommandHandler("site metrics", siteMetricsCommand); registerCommandHandler("site publish", sitePublishCommand);
registerCommandHandler("backend init", request => runBackendCommand("init", request));
registerCommandHandler("backend check", request => runBackendCommand("check", request));
registerCommandHandler("browser ensure", agentChromeCommand);
registerCommandHandler("pipeline run", pipelineCommand);
registerCommandHandler("pipeline digest", pipelineCommand);
registerCommandHandler("pipeline resume", pipelineCommand);
registerCommandHandler("pipeline stats", pipelineCommand);
registerCommandHandler("pipeline cancel", pipelineCommand);
registerCommandHandler("pipeline serve", pipelineCommand);
registerCommandHandler("pipeline andon", pipelineCommand); registerCommandHandler("pipeline next-action", nextActionCommand);
registerCommandHandler("worktree resync", runWorktreeResync); registerCommandHandler("hooks where", hooksWhereCommand);

/** Register a real handler by grammar path (e.g. "apply rules"); absent handlers remain unavailable. */
export function registerCommandHandler(path: string, handler: CommandHandler): void {
	const parts = path.split(" ");
	const parent = findCommand(parts[0] ?? "");
	const command = parts.length === 2 ? findCommand(parts[1] ?? "", parent?.subcommands) : parent;
	if (parts.length > 2 || !command || (parts.length === 2 && !parent?.subcommands)) throw new Error(`unknown grammar command: ${path}`);
	if ((command.runnable && path !== "status") || handlers.has(path)) throw new Error(`command already registered: ${path}`);
	handlers.set(path, handler);
}

/** oq1h.6: grammar paths whose handler shells out to a native binary, with the binaries probed on PATH. Drain verbs read a beads tracker and emit br reclaim commands, so they gate on the tracker CLI. */
const TOOL_GATED_COMMANDS: Record<string, readonly string[]> = {
	"save": ["am"],
	"send": ["ntm", "tmux"],
	"rch lease": ["rch"],
	"fleet flush-pending": ["tmux"],
	"fleet respawn": ["tmux"],
	"fleet liveset": ["tern"],
	"fleet tern-window": ["tern"],
	"planning convert": ["br"],
	"beads migrate": ["br", "python3"], "beads repair-acceptance-shape": ["br"],
	"beads clean-closes": ["br"],
	"drain close-queue": ["br"],
	"drain stale-claims": ["br"],
	"intake": ["br"],
	"imessage poll": ["imsg"],
	"imessage send": ["imsg"],
	"imessage notify-blocked": ["imsg"],
	"imessage brief": ["imsg"],
};

const TOOL_UNAVAILABLE_CODES: Record<string, string> = {
	"am": "AGENT_MAIL_UNAVAILABLE",
	"ntm": "NTM_UNAVAILABLE",
	"tmux": "TMUX_UNAVAILABLE",
	"imsg": "IMSG_UNAVAILABLE",
	"rch": "RCH_UNAVAILABLE",
	"tern": "TERN_UNAVAILABLE",
	"br": "BR_UNAVAILABLE",
};

const toolPresence: Record<string, boolean> = {};
function toolPresent(tool: string): boolean {
	const cached = toolPresence[tool];
	if (cached !== undefined) return cached;
	const found = Bun.which(tool) !== null;
	toolPresence[tool] = found;
	return found;
}

function isRunnable(command: Command, path: string): boolean {
	if (command.subcommands) return command.subcommands.some((child) => isRunnable(child, `${path} ${child.name}`));
	return (command.runnable || handlers.has(path)) && (TOOL_GATED_COMMANDS[path]?.every(toolPresent) ?? true);
}

function unavailableCommands(commands: readonly Command[] = COMMANDS, prefix = ""): { path: string; reason: string; missing_tools: string[]; remediation: string }[] {
	return commands.flatMap((command) => {
		const path = `${prefix}${command.name}`;
		if (command.subcommands) return unavailableCommands(command.subcommands, `${path} `);
		if (isRunnable(command, path)) return [];
		const wired = command.runnable || handlers.has(path);
		const missing_tools = wired ? (TOOL_GATED_COMMANDS[path] ?? []).filter(tool => !toolPresent(tool)) : [];
		return [{ path, missing_tools,
			reason: missing_tools.length ? `Missing required tools on PATH: ${missing_tools.join(", ")}.` : "Handler not yet available; no action will be taken.",
			remediation: missing_tools.length ? `Install ${missing_tools.join(", ")} and make it available on PATH; presence does not prove health or authorization.` : "Use omp-kit capabilities --json to discover runnable handlers.",
		}];
	});
}

function availableCommands(commands: readonly Command[] = COMMANDS, prefix = ""): Command[] {
	return commands.filter((command) => isRunnable(command, `${prefix}${command.name}`)).map((command) => ({
		...command,
		runnable: true,
		flags: command.flags.filter((flag) => flag.available !== false),
		...(command.subcommands ? { subcommands: availableCommands(command.subcommands, `${prefix}${command.name} `) } : {}),
	}));
}

function printableFlags(flags: readonly Flag[]): string {
	return flags.map((flag) => `  ${flag.name}${flag.aliases?.length ? ` (${flag.aliases.join(", ")})` : ""}${flag.value ? ` ${flag.value}` : ""}  ${flag.description}${flag.available === false ? " (not yet available)" : ""}`).join("\n");
}

function help(command?: Command, parent?: Command): string {
	if (command) {
		const children = command.subcommands?.map((child) => `  ${child.usage} — ${child.description}${isRunnable(child, `${command.name} ${child.name}`) ? "" : " (not yet available)"}`).join("\n");
		return [`Usage: omp-kit ${command.usage}`, command.description,
			unavailableCommands([command], parent ? `${parent.name} ` : "").map(item => `${item.reason} ${item.remediation}`).join("\n"),
			children ? `Subcommands:\n${children}` : "", `Flags:\n${printableFlags(commandFlags(command))}`,
			`Example: ${command.example}`].filter(Boolean).join("\n\n");
	}
	const scoped = COMMANDS.flatMap((command) => [
		...(command.flags.length ? [`  ${command.name}: ${command.flags.map((flag) => flag.name).join(" ")}`] : []),
		...(command.subcommands?.filter((child) => child.flags.length).map((child) => `  ${command.name} ${child.name}: ${child.flags.map((flag) => flag.name).join(" ")}`) ?? []),
	]);
	return ["Usage: omp-kit [GLOBAL FLAGS] [COMMAND] [FLAGS]", "Bare invocation shows help; use status to inspect kit and OMP presence without modifying profiles.",
		"Commands:", ...COMMANDS.map((item) => `  ${item.usage} — ${item.description}${isRunnable(item, item.name) ? "" : " (not yet available)"}`),
		`Global flags:\n${printableFlags(GLOBAL_FLAGS)}`, "Scoped flags:", ...scoped,
		"Automation: use --json or --robot for machine-readable output.",
		"Discover: omp-kit capabilities --json; omp-kit schema --json; omp-kit robot-docs guide.",
		"Presence: omp-kit status --json. Next action: omp-kit next --role worker|director.",
		"Exit categories: see exit_codes in omp-kit schema --json.",
		"Use omp-kit help TOPIC for flag details. Unavailable handlers refuse without mutation."].join("\n");
}

/** Adjacent transpositions preserve the intended letters, unlike a tied substitution. */
function adjacentTransposition(value: string, candidate: string): boolean {
	if (value.length !== candidate.length) return false;
	let i = 0;
	while (i < value.length && value[i] === candidate[i]) i++;
	return i + 1 < value.length && value[i] === candidate[i + 1] && value[i + 1] === candidate[i]
		&& value.slice(i + 2) === candidate.slice(i + 2);
}

function nearest(value: string, choices: readonly string[]): string[] {
	let distance = 3;
	let matches: { name: string; transposed: boolean }[] = [];
	for (const candidate of choices) {
		if (Math.abs(value.length - candidate.length) >= 3) continue;
		const rows = Array.from({ length: 3 }, () => new Array<number>(candidate.length + 1).fill(0));
		for (let j = 0; j <= candidate.length; j++) rows[0]![j] = j;
		for (let i = 1; i <= value.length; i++) {
			const row = rows[i % 3]!, previous = rows[(i - 1) % 3]!;
			row[0] = i;
			for (let j = 1; j <= candidate.length; j++) {
				row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (value[i - 1] === candidate[j - 1] ? 0 : 1));
				if (i > 1 && j > 1 && value[i - 1] === candidate[j - 2] && value[i - 2] === candidate[j - 1])
					row[j] = Math.min(row[j]!, rows[(i - 2) % 3]![j - 2]! + 1);
			}
		}
		const score = rows[value.length % 3]![candidate.length]!;
		if (score >= 3) continue;
		if (score < distance) { distance = score; matches = []; }
		if (score === distance) matches.push({ name: candidate, transposed: adjacentTransposition(value, candidate) });
	}
	const transposed = matches.filter(match => match.transposed);
	if (transposed.length === 1) return [transposed[0]!.name, ...matches.filter(match => !match.transposed).map(match => match.name)];
	return matches.length === 1 ? [matches[0]!.name] : [];
}

// Reviewed discovery intents; these are suggestions, never executable aliases.
const COMMAND_INTENTS: Readonly<Record<string, string>> = {
	inspect: "status",
	diagnose: "doctor",
	discover: "capabilities",
};

// A correction is one insertion, deletion, substitution, or adjacent transposition.
function singleEdit(value: string, candidate: string): boolean {
	if (Math.abs(value.length - candidate.length) > 1) return false;
	let i = 0;
	while (i < value.length && value[i] === candidate[i]) i++;
	if (i === value.length) return candidate.length === value.length + 1;
	if (value.length === candidate.length)
		return value.slice(i + 1) === candidate.slice(i + 1)
			|| (value[i] === candidate[i + 1] && value[i + 1] === candidate[i]
				&& value.slice(i + 2) === candidate.slice(i + 2));
	return value.length > candidate.length
		? value.slice(i + 1) === candidate.slice(i)
		: value.slice(i) === candidate.slice(i + 1);
}

function flagCorrection(value: string, command?: Command, parent?: Command): string | undefined {
	const scoped = [...(command?.flags ?? []), ...(parent?.flags ?? [])];
	for (const flags of [scoped, GLOBAL_FLAGS]) {
		const candidates = [...new Set(flags.flatMap((flag) => [flag.name, ...(flag.aliases ?? [])]))]
			.filter((candidate) => singleEdit(value, candidate));
		if (candidates.length) return candidates.length === 1 ? candidates[0] : undefined;
	}
	return undefined;
}

function diskExportAdmission(repo: string, commit: string): { allowed: true } | { allowed: false; code: string; detail: string } {
	// A commit whose tree cannot be measured refuses rather than exporting blind (DISKADMIT1).
	const admission = admitTrackedTree(repo, commit);
	return admission.allowed ? { allowed: true } : { allowed: false, code: admission.code, detail: admission.detail };
}

function refusal(code: string, message: string, remediation: string): CliResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

type ParseResult = { request: ParsedCommand } | { failure: CliResult; json: boolean };
function parse(args: readonly string[]): ParseResult {
	const separator = args.indexOf("--");
	const outerArgs = separator < 0 ? args : args.slice(0, separator);
	const childArgs = separator < 0 ? undefined : args.slice(separator + 1);
	const json = outerArgs.includes("--json") || outerArgs.includes("--robot");
	// A lone --version/-V is the conventional version query; `update --version X.Y.Z` keeps its meaning.
	const lone = outerArgs.filter((arg) => arg !== "--json" && arg !== "--robot" && arg !== "--no-color");
	if (lone.length === 1 && (lone[0] === "--version" || lone[0] === "-V"))
		return { request: { command: { name: "--version", usage: "--version", description: "Print the kit version", flags: [], example: "omp-kit --version", runnable: true }, flags: new Map(), json, robot: outerArgs.includes("--robot") } };
	const positional: string[] = [];
	const flags = new Map<string, string | true>();
	let command: Command | undefined;
	let parent: Command | undefined;
	for (let i = 0; i < outerArgs.length; i++) {
		const token = outerArgs[i] ?? "";
		if (!token.startsWith("-")) {
			positional.push(token);
			if (positional.length === 1) command = findCommand(token);
			if (positional.length === 2 && command?.subcommands) {
				const child = findCommand(token, command.subcommands);
				if (child || !command.subcommandOptional || !command.argument) { parent = command; command = child; }
			}
			continue;
		}
		const equals = token.indexOf("=");
		const rawName = equals < 0 ? token : token.slice(0, equals);
		const attached = equals < 0 ? undefined : token.slice(equals + 1);
		const known = [...GLOBAL_FLAGS, ...COMMANDS.flatMap((item) => item.flags), ...COMMANDS.flatMap((item) => item.subcommands?.flatMap((child) => child.flags) ?? [])];
		const matchesFlag = (candidate: Flag): boolean => candidate.name === rawName || candidate.aliases?.includes(rawName ?? "") === true;
		const parentFlag = command && !parent?.subcommandOptional ? parent?.flags.find(matchesFlag) : undefined;
		const flag = parentFlag ?? command?.flags.find(matchesFlag) ?? GLOBAL_FLAGS.find(matchesFlag) ?? known.find(matchesFlag);
		const name = flag?.name ?? rawName;
		if (!flag) {
			const hint = flagCorrection(rawName ?? token, command, parent);
			return { failure: refusal("UNKNOWN_FLAG", `Unknown flag: ${name}`, hint ? `Use ${hint} exactly; run omp-kit --help for grammar.` : "Run omp-kit --help for valid flags."), json };
		}
		if (flag.value) {
			const value = attached ?? outerArgs[++i];
			if (!value || value.startsWith("--")) return { failure: refusal("MISSING_VALUE", `${name} needs ${flag.value}`, `Use ${name} ${flag.value}.`), json };
			flags.set(name ?? "", flag.repeatable && typeof flags.get(name ?? "") === "string" ? `${String(flags.get(name ?? ""))}\n${value}` : value);
			if (command?.name === "brief" && name === "--paths") {
				while (outerArgs[i + 1] && !outerArgs[i + 1]!.startsWith("-")) flags.set(name, `${String(flags.get(name))}\n${outerArgs[++i]}`);
			}
		} else {
			if (attached !== undefined) return { failure: refusal("UNEXPECTED_VALUE", `${name} does not take a value`, `Use ${name} without a value.`), json };
			flags.set(name ?? "", true);
		}
	}
	if (flags.has("--info") && positional.length === 0) return { request: { command: { name: "--info", usage: "--info", description: "Executable identity", flags: [], example: "omp-kit --info", runnable: true }, flags, json, robot: flags.has("--robot") } };
	if (flags.has("--info")) return { failure: refusal("INVALID_FLAG", "--info is a standalone global request", "Run omp-kit --info."), json };
	if (!positional.length) command = findCommand(args.length === 0 || flags.has("--help") ? "help" : "status");
	if (!command) {
		const candidates = parent?.subcommands ?? COMMANDS;
		const bad = positional[parent ? 1 : 0] ?? "";
		if (!parent && bad === "handoff") return { failure: refusal("UNKNOWN_COMMAND", "handoff is not a command; use the existing landing and verification workflow",
			"Hand over with omp-kit land --checkout <n> --bead <id> --review auto --message <msg> --apply --yes. Preview independent verification with omp-kit verify <bead> --export <sha> --dry-run; no command was run."), json };
		const semantic = parent ? undefined : COMMAND_INTENTS[bad];
		const hints = semantic && candidates.some((item) => item.name === semantic)
			? [semantic]
			: nearest(bad, candidates.map((item) => item.name));
		const route = (name: string) => `omp-kit ${parent ? `${parent.name} ` : ""}${name}`;
		return { failure: refusal(parent ? "UNKNOWN_SUBCOMMAND" : "UNKNOWN_COMMAND", `Unknown ${parent ? "subcommand" : "command"}: ${bad}`, hints.length ? `Try ${route(hints[0]!)} exactly${hints.length > 1 ? ` (or ${hints.slice(1).map(route).join(", ")})` : ""}; no command was run.` : "Run omp-kit --help; no command was run."), json };
	}
	const rchLease = parent?.name === "rch" && command.name === "lease";
	if (separator >= 0 && command.name !== "heavy" && command.name !== "save" && !rchLease) return { failure: refusal("UNEXPECTED_SEPARATOR", "The `--` command separator is supported only by heavy, save or rch lease", "Pass child arguments only to heavy, save or rch lease; no child command was run."), json };
	const allowedFlags = [...GLOBAL_FLAGS, ...(!parent?.subcommandOptional ? parent?.flags ?? [] : []), ...command.flags].map((item) => item.name);
	for (const flag of flags.keys()) if (!allowedFlags.includes(flag)) return { failure: refusal("INVALID_FLAG", `${flag} is not valid for ${command.name}`, `Run omp-kit help ${parent ? `${parent.name} ` : ""}${command.name}.`), json };
	const consumed = parent ? 2 : (positional.length ? 1 : 0);
	const rest = positional.slice(consumed);
	if (command.name === "heavy" || rchLease) {
		const route = rchLease ? "rch lease" : "heavy";
		if (rest.length) return { failure: refusal("UNEXPECTED_ARGUMENT", "Pass the child command after `--`", `Use omp-kit ${route} [flags] -- COMMAND [ARG ...]; no child command was run.`), json };
		if (!flags.has("--help") && (!childArgs || childArgs.length === 0)) return { failure: refusal("MISSING_ARGUMENT", `${route} needs \`-- COMMAND [ARG ...]\``, "Pass the child command after `--`; no command was run."), json };
		if (command.name === "heavy" && !flags.has("--help") && json) return { failure: refusal("RAW_OUTPUT_MODE", "heavy preserves the child command's raw output", "Omit --json/--robot before `--`; pass child-specific flags after `--`."), json };
	} else if (command.name === "save") {
		if (rest.length) return { failure: refusal("UNEXPECTED_ARGUMENT", "Pass the paths to save after `--`", "Use omp-kit save -m MSG -- PATH...; nothing was committed."), json };
		if (!flags.has("--help") && typeof flags.get("--message") !== "string") return { failure: refusal("MISSING_VALUE", "save needs -m MSG", "Use omp-kit save -m MSG -- PATH...; nothing was committed."), json };
		if (!flags.has("--help") && (!childArgs || childArgs.length === 0)) return { failure: refusal("MISSING_ARGUMENT", "save needs `-- PATH...`", "Pass each reserved path after `--`; nothing was committed."), json };
	} else if (command.name === "send" && !parent) {
		// Sending keeps exactly three positionals; acknowledgement is a separate, zero-positional operation.
		// The imessage send subcommand (`imessage send TEXT`) carries one positional and skips this gate.
		if (!flags.has("--help") && rest.length !== (flags.has("--ack-pending") ? 0 : 3)) {
			return { failure: refusal("MISSING_ARGUMENT", "send needs SESSION PANE MESSAGE, or --ack-pending RECORD alone",
				"Run omp-kit help send; nothing was sent or cleared."), json };
		}
	} else if ((!command.argument && rest.length) || (command.argument && rest.length > (command.maxArguments ?? (command.name === "help" ? 2 : 1)))) {
		return { failure: refusal("UNEXPECTED_ARGUMENT", `Unexpected argument: ${rest[0]}`, `Run omp-kit help ${command.name}.`), json };
	}
// A subcommand that declares --all accepts the flag in place of its positional (service status/doctor --all).
// BOXRECORD1 (ompkit-89qba): verify --record likewise stands alone, proposing a box with no bead.
// BOXRECORD-FINDING1 (ompkit-284oo): --record stands alone and refuses verifier flags; see the verify handler.
const declaredFlags = (parent ? [...parent.flags, ...command.flags] : command.flags).map((flag) => flag.name);
if (command.argument && !rest.length && command.name !== "help" && command.name !== "heavy" && !rchLease && !flags.has("--help") && !(flags.has("--all") && declaredFlags.includes("--all")) && !(flags.has("--record") && declaredFlags.includes("--record")) && !(command.name === "check" && flags.has("--story") && declaredFlags.includes("--story"))) return { failure: refusal("MISSING_ARGUMENT", `${command.name} needs ${command.argument}`, `Run omp-kit help ${command.name}.`), json };
	const scope = flags.get("--scope");
	if (typeof scope === "string") {
		const grammar = (parent ? [...parent.flags, ...command.flags] : command.flags).find((flag) => flag.name === "--scope")?.value;
		if (grammar?.includes("|") && !grammar.split("|").includes(scope)) {
			return { failure: refusal("INVALID_VALUE", `Unknown scope: ${scope}`, `Use --scope ${grammar}.`), json };
		}
	}
	const planIsInputFile = parent?.name === "planning" && command.name === "convert";
	if (flags.has("--plan") && flags.has("--apply") && !planIsInputFile)
		return { failure: refusal("CONFLICTING_FLAGS", "--plan and --apply cannot be combined", `Choose one mode for ${command.name}.`), json };
	if (flags.has("--deep") && !flags.has("--yes")) return { failure: refusal("CONSENT_REQUIRED", "doctor --deep requires explicit --yes", "Review the guarded deep probe, then supply --yes."), json };
	const commandArgs = command.name === "converge" ? outerArgs : childArgs;
	return { request: { command, parent, flags, argument: rest.join(" ") || undefined, positionals: rest, ...(commandArgs ? { commandArgs } : {}), json, robot: flags.has("--robot") } };
}

function kitIdentity() {
	const source = Bun.main.endsWith(".ts");
	let root: string | undefined;
	let status = "UNVERIFIED";
	try {
		root = source ? resolve(dirname(Bun.main), "..") : releaseRoot(process.execPath);
		if (!source) status = "RELEASE_ROOT_RESOLVED";
	} catch { /* No release identity follows from an unrecognized launcher. */ }
	let version = "unreleased";
	let sourceTag: string | null = null;
	if (root && !source) {
		try {
			const metadata: unknown = JSON.parse(readFileSync(join(root, "release-manifest.json"), "utf8"));
			if (metadata && typeof metadata === "object" &&
				"version" in metadata && typeof metadata.version === "string" &&
				"source_tag" in metadata && typeof metadata.source_tag === "string") {
				version = metadata.version;
				sourceTag = metadata.source_tag;
			}
		} catch { /* A missing manifest is not a verified version. */ }
	}
	return { version, release: { identity: status, source_tag: sourceTag, root: root ?? null, executable: process.execPath, entrypoint: Bun.main }, data_paths: { state: process.env.XDG_STATE_HOME ?? join(process.env.HOME ?? "", ".local", "state"), data: process.env.XDG_DATA_HOME ?? join(process.env.HOME ?? "", ".local", "share") }, platform: { os: process.platform, arch: process.arch } };
}

async function writewatchCommand({ command, flags, json }: ParsedCommand): Promise<CliResult> {
	const root = kitIdentity().release.root;
	const reinstall = "Install a release that ships the writewatch recorder and producer registry.";
	if (!root) return refusal("WRITEWATCH_UNAVAILABLE", "Cannot locate the release root.", reinstall);
	const script = join(root, "scripts", "writewatch.py");
	const sub = command.name;
	const state = flags.get("--state");
	const argv = ["python3", "-B", script];
	if (typeof state === "string") argv.push("--state", resolve(state));
	argv.push(sub);
	if (!existsSync(script)) return refusal("WRITEWATCH_UNAVAILABLE", "The writewatch recorder is absent.", reinstall);

	if (sub === "census") {
		const registry = flags.get("--registry");
		const path = typeof registry === "string" ? resolve(registry) : join(root, "scripts", "writewatch-producers.json");
		if (!existsSync(path)) return {
			code: 1, data: { overall: "NOT_RUN" }, verification: "NOT_RUN",
			errors: [{ code: "WRITEWATCH_REGISTRY_MISSING", message: `Producer registry not found: ${path}`,
				remediation: typeof registry === "string" ? "Supply an existing registry with --registry or omit the flag." : reinstall }],
		};
		const hours = flags.get("--hours");
		if (typeof hours === "string") {
			const value = Number(hours);
			if (!Number.isFinite(value) || value <= 0)
				return refusal("INVALID_VALUE", "--hours needs a positive finite number.", "Use --hours 24 or omit the flag.");
			argv.push(String(value));
		}
		argv.push("--registry", path);
		const top = flags.get("--top");
		if (typeof top === "string") {
			const value = Number(top);
			if (!Number.isInteger(value) || value < 1 || value > 200)
				return refusal("INVALID_VALUE", "--top needs an integer between 1 and 200.", "Use --top 15 or omit the flag.");
			argv.push("--top", String(value));
		}
		if (json) argv.push("--json");
	} else {
		if (flags.has("--require-bounded") && flags.has("--require-gap-free"))
			return refusal("CONFLICTING_FLAGS", "Choose one coverage requirement.", "Use --require-bounded or --require-gap-free.");
		if (flags.has("--require-bounded")) argv.push("--require-bounded");
		if (flags.has("--require-gap-free")) argv.push("--require-gap-free");
	}

	const result = await runBounded(argv, { deadline_s: sub === "census" ? 120 : 5, grace_s: 1, max_output_bytes: 1024 * 1024 });
	const decoder = new TextDecoder();
	const { rc } = result;
	if (result.timed_out || result.killed || result.truncated || (rc !== 0 && rc !== 1 && rc !== 3 && rc !== 4) || !result.stdout.length) {
		return { code: result.rc === 2 && !result.timed_out && !result.truncated ? 2 : 1, data: { overall: "UNVERIFIED" },
			verification: "UNVERIFIED", errors: [{
				code: "WRITEWATCH_QUERY_FAILED",
				message: result.timed_out ? "Observer query exceeded its deadline." : result.truncated ? "Observer output exceeded its limit." :
					decoder.decode(result.stderr).trim() || "The observer returned no result.",
				remediation: `Run omp-kit writewatch ${sub} --help; check the journal and registry paths.`,
			}] };
	}
	const output = decoder.decode(result.stdout);
	if (!json) return { code: rc, data: { text: output }, verification: "PERFORMED" };
	return { code: rc, data: { report: JSON.parse(output) as unknown }, verification: "PERFORMED" };
}

async function agentChromeCommand({ flags }: ParsedCommand): Promise<CliResult> {
	try {
		const endpoint = flags.get("--expect-endpoint"), profile = flags.get("--omp-profile");
		const data = await localAgentChrome(!flags.has("--launch"), {
			...(typeof endpoint === "string" ? { endpoint } : {}), ...(typeof profile === "string" ? { ompProfile: profile } : {}),
		});
		return { code: 0, data: { overall: "OK", ...data }, verification: "PERFORMED" };
	} catch (error) {
		if (!(error instanceof AgentChromeError)) throw error;
		return refusal(error.code, error.message,
			"Use only the shared agent endpoint and a named OMP profile with its relay disabled. Do not launch Chrome directly or stop a running browser.");
	}
}

async function frontendCheckCommand({ flags }: ParsedCommand): Promise<CliResult> {
	const root = kitIdentity().release.root;
	if (!root) return refusal("RELEASE_ROOT_UNAVAILABLE", "Could not locate frontend foundations.", "Use the installed Kit binary or run the source CLI.");
	const selftest = flags.has("--selftest");
	if (!selftest && ["--check", "--sealer", "--build-reference", "--approval-decisions-only"].some(flag => flags.has(flag))) {
		return refusal("SELFTEST_REQUIRED", "Fixture overrides require --selftest.", "For project verification, use only the project and evidence flags.");
	}
	const skill = join(root, "skills", "frontend-foundations");
	const messages: string[] = [], findings: string[] = [];
	const options = {
		cwd: process.cwd(), reference: join(skill, "references", "foundations.md"), run: runBounded,
		out: (text: string) => { messages.push(text); }, err: (text: string) => { findings.push(text); },
	};
	let status: number;
	if (selftest) {
		const node = Bun.which("node");
		if (!node) return refusal("NODE_UNAVAILABLE", "The frontend selftest needs Node for its fixtures.", "Install Node on PATH or run the project checker without --selftest.");
		const kit = Bun.main.endsWith(".ts") ? [process.execPath, Bun.main] : [process.execPath];
		const fixtures = ownedTmp("frontend-selftest", { bead: "ompkit-l500m" });
		try {
			status = await selftestFrontend(flags, {
				...options, kit: [...kit, "frontend", "check"], node, fixtures: fixtures.path,
				renderer: join(skill, "scripts", "build-reference.mjs"),
			});
		} catch (error) {
			options.err(error instanceof Error ? error.message : String(error));
			status = 1;
		} finally {
			fixtures.cleanup();
		}
	} else {
		const ran = await checkFrontendLooks({ cwd: options.cwd, flags, options, check: checkFrontend });
		if ("refusal" in ran) return { code: 1, data: { overall: "REFUSED", text: ran.refusal }, errors: [{ code: "FRONTEND_LOOK_REQUIRED", message: ran.refusal, remediation: "Name one look with --look NAME, one file with --in PATH, or verify every look with --all." }], verification: "NOT_RUN" }; else status = ran.status;
	}
	const code = status === 0 ? 0 : 1;
	return {
		code, verification: "PERFORMED",
		data: { overall: code ? "REFUSED" : selftest ? "SELFTEST_PASS" : "VERIFIED", text: messages.join("\n") },
		...(code ? { errors: [{ code: selftest ? "FRONTEND_SELFTEST_FAILED" : "FOUNDATIONS_UNVERIFIED",
			message: findings.join("\n"), remediation: selftest ? "Inspect the failed fixture." : "Resolve the findings before shipping." }] } : {}),
	};
}

async function runBackendCommand(action: "init" | "check", { command, flags }: ParsedCommand): Promise<CliResult> {
	const root = kitIdentity().release.root;
	if (!root) return refusal("RELEASE_ROOT_UNAVAILABLE", "Could not locate backend foundations.", "Use the installed Kit binary or run the source CLI.");
	const selftest = flags.has("--selftest");
	if (selftest && command.flags.some(flag => flag.name !== "--selftest" && flags.has(flag.name)))
		return refusal("SELFTEST_OPTIONS_REFUSED", "Backend selftest uses only the shipped fixtures.", "Run backend check --selftest without project options.");
	const argv = [process.execPath, "run", "--no-env-file", "--config=/dev/null", join(root, "skills", "backend-foundations", "scripts", `${action}.mjs`)];
	for (const flag of command.flags) {
		const value = flags.get(flag.name);
		if (value === undefined) continue;
		argv.push(flag.name);
		if (typeof value === "string") argv.push(value);
	}
	const result = await runBounded(argv, { cwd: process.cwd(), env: { ...process.env, BUN_BE_BUN: "1" },
		deadline_s: action === "init" || flags.has("--prepare-approval") ? 30 : selftest ? 245 : 7500,
		max_output_bytes: 2 * 1048576, max_total_bytes: 2 * 1048576 });
	const failure = result.timed_out || result.killed ? "Foundations process timed out." :
		result.truncated ? "Foundations process exceeded its output limit." : "";
	const needsJudge = !failure && action === "check" && !selftest && !flags.has("--prepare-approval") && result.rc === 3;
	const code = !failure && (result.rc === 0 || needsJudge) ? 0 : 1;
	const decode = new TextDecoder();
	return {
		code, verification: "PERFORMED",
		data: { overall: code ? "REFUSED" : selftest ? "SELFTEST_PASS" : action === "init" ? "INITIALIZED" :
			flags.has("--prepare-approval") ? "APPROVAL_PAYLOAD" : needsJudge ? "NEEDS_JUDGE" : "VERIFIED", text: decode.decode(result.stdout).trimEnd() },
		...(code ? { errors: [{ code: selftest ? "BACKEND_SELFTEST_FAILED" :
			action === "init" ? "FOUNDATIONS_INIT_REFUSED" : "FOUNDATIONS_UNVERIFIED",
			message: [decode.decode(result.stderr).trimEnd(), failure].filter(Boolean).join("\n") || "Foundations process did not complete.",
			remediation: selftest ? "Inspect the failed fixture." : "Resolve the findings and rerun the command." }] } : {}),
	};
}

function ompIdentity(): Record<string, unknown> {
	try {
		const identity = resolveOmpIdentity(process.env);
		let version: string | null = null;
		try {
			const metadata: unknown = JSON.parse(readFileSync(join(identity.packageRoot, "package.json"), "utf8"));
			if (metadata && typeof metadata === "object" && "version" in metadata && typeof metadata.version === "string") version = metadata.version;
		} catch { /* Source identity is resolved; reported version remains unknown. */ }
		return { status: "PRESENT", location: identity.launcher, source: identity.source, native_root: identity.nativeRoot, version, version_proof: version ? "PACKAGE_METADATA" : "UNVERIFIED" };
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { status: reason.includes("executable not found on PATH") ? "UNAVAILABLE" : "UNVERIFIED", location: null, version: null, reason };
	}
}

function schema(version: string): Record<string, unknown> {
	const commandData = Object.fromEntries([
		...COMMANDS.flatMap((command) => [
			[command.name, command.dataSchema ?? REFUSAL_DATA_SCHEMA],
			...(command.subcommands?.map((child) => [`${command.name} ${child.name}`, child.dataSchema ?? REFUSAL_DATA_SCHEMA]) ?? []),
		]),
		["--info", GLOBAL_FLAGS.find((flag) => flag.name === "--info")?.dataSchema ?? REFUSAL_DATA_SCHEMA],
	]);
	return { schema_version: SCHEMA_VERSION, tool_version: version,
		commands: COMMANDS, global_flags: GLOBAL_FLAGS, exit_codes: EXIT_CODES, proof_classes: PROOF_CLASSES,
		command_data: commandData, usage_error_data: REFUSAL_DATA_SCHEMA,
		envelope: { type: "object", required: ["ok", "tool_version", "data", "meta", "warnings", "commands", "errors"], properties: {
			ok: { type: "boolean" }, tool_version: { type: "string" }, data: { anyOf: Object.values(commandData) },
			meta: { type: "object", required: ["schema_version", "verification"], properties: { schema_version: { type: "string" }, verification: { enum: ["PERFORMED", "NOT_RUN", "UNVERIFIED"] } } },
			warnings: { type: "array", items: { type: "string" } }, commands: { type: "array", items: { type: "string" } },
			errors: { type: "array", items: { type: "object", required: ["code", "message", "remediation"], properties: {
				code: { type: "string" }, message: { type: "string" }, remediation: { type: "string" },
			} } },
		} },
	};
}

function completion(shell: string): string {
	const flagWords = (flags: readonly Flag[]) => flags.flatMap((flag) => [
		flag.name,
		...(flag.value?.includes("|") ? flag.value.split("|") : []),
	]).join(" ");
	const verbs = COMMANDS.map((command) => command.name).join(" ");
	const globals = GLOBAL_FLAGS.flatMap((flag) => [flag.name, ...(flag.aliases ?? [])]).join(" ");
	const bashCases = COMMANDS.map((command) => {
		const subcommands = command.subcommands?.map((child) => child.name).join(" ");
		const flags = flagWords(command.flags);
		const children = command.subcommands?.map((child) => `${command.name}:${child.name}) words='${globals} ${flagWords(child.flags)}';;`).join(" ") ?? "";
		return `${command.name}:) words='${globals} ${flags}${subcommands ? ` ${subcommands}` : ""}';; ${children}`;
	}).join(" ");
	if (shell === "bash") return `# omp-kit documented grammar (unavailable handlers still refuse)
_omp_kit() {
  local words='${verbs} ${globals}' command='' subcommand='' i
  for ((i=1; i<COMP_CWORD; i++)); do
    case "\${COMP_WORDS[i]}" in
      ${COMMANDS.map((command) => command.name).join("|")}) command="\${COMP_WORDS[i]}";;
      ${COMMANDS.flatMap((command) => command.subcommands?.map((child) => child.name) ?? []).join("|")}) subcommand="\${COMP_WORDS[i]}";;
    esac
  done
  case "$command:$subcommand" in ${bashCases} esac
  if [[ -z "$command" ]]; then words='${verbs} ${globals}'; fi
  COMPREPLY=( $(compgen -W "$words" -- "\${COMP_WORDS[COMP_CWORD]}") )
}
complete -F _omp_kit omp-kit
`;
	if (shell === "zsh") {
		const branches = COMMANDS.map((command) => {
			const childWords = command.subcommands?.map((child) => child.name).join(" ") ?? "";
			const flags = flagWords(command.flags);
			const children = command.subcommands?.map((child) => `${child.name}) choices=(${globals} ${flagWords(child.flags)});;`).join(" ");
			return `${command.name}) choices=(${childWords} ${flags} ${globals});${children ? ` case "\${words[3]}" in ${children} esac;` : ""};`;
		}).join(" ");
		return `#compdef omp-kit
# Documented grammar; dispatch refuses unavailable handlers
_omp_kit() {
  local -a choices
  choices=(${verbs} ${globals})
  case "\${words[2]}" in ${branches} esac
  _describe 'omp-kit command or flag' choices
}
compdef _omp_kit omp-kit
`;
	}
	const scoped = COMMANDS.flatMap((command) => [
		...command.flags.map((flag) => `complete -c omp-kit -n '__fish_seen_subcommand_from ${command.name}' -l ${flag.name.slice(2)}${flag.value ? ` -r${flag.value.includes("|") ? ` -a '${flag.value.split("|").join(" ")}'` : ""}` : ""}`),
		...(command.subcommands?.flatMap((child) => [
			`complete -c omp-kit -f -n '__fish_seen_subcommand_from ${command.name}' -a '${child.name}'`,
			...child.flags.map((flag) => `complete -c omp-kit -n '__fish_seen_subcommand_from ${child.name}' -l ${flag.name.slice(2)}${flag.value ? ` -r${flag.value.includes("|") ? ` -a '${flag.value.split("|").join(" ")}'` : ""}` : ""}`),
		]) ?? []),
	]).join("\n");
	return `# omp-kit documented grammar; dispatch refuses unavailable handlers
${COMMANDS.map((command) => `complete -c omp-kit -f -n '__fish_use_subcommand' -a '${command.name}'`).join("\n")}
${GLOBAL_FLAGS.flatMap((flag) => [`complete -c omp-kit -l ${flag.name.slice(2)}`, ...(flag.aliases?.map((alias) => `complete -c omp-kit -s ${alias.slice(1)}`) ?? [])]).join("\n")}
${scoped}
`;
}

/** Components a read-only inventory can prove. Everything else is reported but never judged by health. */
const HEALTH_JUDGED_COMPONENTS: Record<string, true> = {
	kit: true, manifest: true, omp: true, state_root: true, installed_rules: true, omp_drift: true, planning_skill: true, beads: true,
};

interface NotJudgedComponent { component: string; status: DiagnosticStatus; reason: string }

async function workDoctor(request: ParsedCommand): Promise<CliResult> {
	const projectFlag = request.flags.get("--project");
	const rootFlag = typeof projectFlag === "string" ? projectFlag : request.flags.get("--root");
	const timeoutFlag = request.flags.get("--timeout-ms");
	const jobsFlag = request.flags.get("--jobs");
	const timeoutMs = typeof timeoutFlag === "string" && Number.isFinite(Number(timeoutFlag)) ? Number(timeoutFlag) : undefined;
	const concurrency = typeof jobsFlag === "string" && Number.isFinite(Number(jobsFlag)) ? Number(jobsFlag) : undefined;
	const report = await inspectWorkFleet({ roots: resolveWorkRoots(typeof rootFlag === "string" ? rootFlag : undefined), ...(timeoutMs === undefined ? {} : { perRepoTimeoutMs: timeoutMs }), ...(concurrency === undefined ? {} : { concurrency }) });
	return { code: 0, data: { ...report, model_ledger: inspectModelLedger(receiptStateRoot(), typeof projectFlag === "string" ? resolve(projectFlag) : undefined) }, commands: ["omp-kit doctor --scope work --json"], verification: "PERFORMED" };
}
async function workFleetDoctor(request: ParsedCommand): Promise<CliResult> {
	const fleet = request.flags.has("--fleet");
	const strandedOnly = request.flags.has("--stranded-only");
	const projectFlag = request.flags.get("--project");
	const rootFlag = typeof projectFlag === "string" ? projectFlag : request.flags.get("--root");
	if (fleet && (typeof projectFlag === "string" || typeof rootFlag === "string")) return refusal("CONFLICTING_FLAGS", "--fleet scans the canonical work roots and cannot be combined with --project or --root", "Use --fleet alone, or --root/--project to scope the scan.");
	if (strandedOnly && typeof projectFlag === "string") return refusal("CONFLICTING_FLAGS", "--stranded-only cannot be combined with --project", "Use --stranded-only with --root or --fleet; a single --project repo is always reported whole.");
	const timeoutFlag = request.flags.get("--timeout-ms");
	const jobsFlag = request.flags.get("--jobs");
	const timeoutMs = typeof timeoutFlag === "string" && Number.isFinite(Number(timeoutFlag)) ? Number(timeoutFlag) : undefined;
	const concurrency = typeof jobsFlag === "string" && Number.isFinite(Number(jobsFlag)) ? Number(jobsFlag) : undefined;
	const report = await inspectWorkFleet({ roots: resolveWorkRoots(typeof rootFlag === "string" ? rootFlag : undefined), ...(timeoutMs === undefined ? {} : { perRepoTimeoutMs: timeoutMs }), ...(concurrency === undefined ? {} : { concurrency }), ...(strandedOnly ? { strandedOnly: true } : {}) });
	return { code: 0, data: { ...report, fleet, stranded_only: strandedOnly, model_ledger: inspectModelLedger(receiptStateRoot(), typeof projectFlag === "string" ? resolve(projectFlag) : undefined) }, commands: ["omp-kit doctor --scope work --json"], verification: "PERFORMED" };
}
function sessionDoctor(): CliResult {
	const report = inspectOmpSessions();
	return { code: 0, data: report, commands: ["omp-kit doctor --scope sessions --json"], verification: "PERFORMED" };
}
function loadDoctor(): CliResult {
	const report = censusLoad();
	return { code: 0, data: { scope: "load", overall: report.verdict, ...report }, commands: ["omp-kit doctor --scope load --json"], verification: "PERFORMED" };
}
function secretsDoctor(request: ParsedCommand): CliResult {
	const root = request.flags.get("--root");
	const report = inspectSecrets(secretsScanInputFromEnv(process.env, { ...(typeof root === "string" ? { root } : {}), staged: request.flags.has("--staged"), cwd: process.cwd() }));
	return { code: report.overall === "PASS" ? 0 : report.overall === "FAIL" ? 1 : 3, data: report, commands: ["omp-kit doctor --scope secrets --json"], verification: report.overall === "UNVERIFIED" ? "UNVERIFIED" : "PERFORMED" };
}
async function loadWatchCommand(): Promise<CliResult> {
	const stateRoot = join(process.env.XDG_STATE_HOME ?? join(process.env.HOME ?? "", ".local", "state"), "omp-kit", "load");
	const report = await runLoadWatch(stateRoot);
	return { code: 0, data: { scope: "load", overall: report.verdict, ...report }, commands: ["omp-kit load watch --json"], verification: "PERFORMED" };
}
function readJsonFile(path: string, label: string): unknown {
	try { return JSON.parse(readFileSync(path, "utf8")); } catch (error) { throw new Error(label + " is not valid JSON: " + (error instanceof Error ? error.message : String(error))); }
}

async function ruleCalibrationDoctor(request: ParsedCommand): Promise<CliResult> {
	const corpusRaw = request.flags.get("--corpus-report") ?? process.env.OMP_KIT_CORPUS_REPORT;
	const labelsRaw = request.flags.get("--labels") ?? process.env.OMP_KIT_FALSE_FIRE_LABELS;
	if (typeof corpusRaw !== "string" || typeof labelsRaw !== "string" || !isAbsolute(corpusRaw) || !isAbsolute(labelsRaw)) {
		return refusal("CALIBRATION_INPUT_REQUIRED", "doctor --scope rules calibration needs absolute --corpus-report and --labels paths", "Provide an F2 corpus JSON report and a deterministic false-fire label JSON file; no sessions were read.");
	}
	try {
		const corpusEnvelope = readJsonFile(corpusRaw, "corpus report") as Record<string, unknown>;
		const corpus = (corpusEnvelope.data && typeof corpusEnvelope.data === "object" ? (corpusEnvelope.data as Record<string, unknown>).corpus : corpusEnvelope.corpus) ?? corpusEnvelope;
		const labelEnvelope = readJsonFile(labelsRaw, "false-fire labels");
		const labels = Array.isArray(labelEnvelope) ? labelEnvelope : (labelEnvelope && typeof labelEnvelope === "object" && Array.isArray((labelEnvelope as Record<string, unknown>).labels) ? (labelEnvelope as Record<string, unknown>).labels : []);
		const seedRaw = request.flags.get("--seed");
		const sampleRaw = request.flags.get("--sample-size");
		const thresholdRaw = request.flags.get("--noisy-lower-bound");
		const input: CalibrationInput = { corpus: corpus as CalibrationInput["corpus"], labels: labels as FireLabel[], seed: seedRaw === undefined ? 1 : Number(seedRaw), sample_size: sampleRaw === undefined ? 64 : Number(sampleRaw), noisy_lower_bound: thresholdRaw === undefined ? 0.05 : Number(thresholdRaw) };
		const calibration = calibrateCorpus(input);
		return { code: 0, data: { overall: "OK", scope: "rules", status: "OK", calibration }, verification: "PERFORMED" };
	} catch (error) {
		return refusal("CALIBRATION_INPUT_INVALID", error instanceof Error ? error.message : String(error), "Fix the report or label JSON; no writes or session reads were performed.");
	}
}

/** CYCLE1: report exclusive Board holds older than the configured limit. */
async function inspectReservationAge(request: ParsedCommand): Promise<Finding> {
	const project = typeof request.flags.get("--project") === "string" ? resolve(String(request.flags.get("--project"))) : process.cwd();
	return reservationAgeFinding({ projectKey: project, hotPaths: readHotPaths(project) });
}

function landDoctorFinding(project: string): Finding {
	const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { cwd: project, stdout: "pipe", stderr: "pipe" });
	if (top.exitCode !== 0) return { component: "land", status: "UNVERIFIED",
		reason: "The selected project is not inside a Git repository; no land guard identity was read",
		recommended_action: "Run doctor --scope land inside a Git checkout.",
		evidence: { ...LAND_GUARD_PUBLIC_IDENTITY, owner: "UNKNOWN", owner_capability: "UNKNOWN", actual_parent_capability: "UNKNOWN", decision: "UNKNOWN" } };
	const identity = inspectLandGuard(resolve(String(top.stdout).trim()));
	return { component: "land", status: identity.decision === "READY" ? "OK" : "UNVERIFIED",
		reason: identity.reason,
		recommended_action: identity.decision === "READY"
			? "Land owned paths normally; the guard qualifies each candidate against its actual publication parent."
			: "Resolve the pane identity and reservations, then re-run doctor --scope land.",
		evidence: { ...identity } };
}

async function diagnosticInventory(request: ParsedCommand): Promise<CliResult> {
	if (request.command.name === "doctor" && request.flags.has("--deep")) {
		const scope = String(request.flags.get("--scope") ?? "effective_profile");
		if (scope === "lsp") return deepLspDoctor(request);
		const report = await planDeepDoctor({ root: kitIdentity().release.root ?? "", home: process.env.HOME ?? "", stateRoot: receiptStateRoot() ?? "", scope, confirmed: request.flags.has("--yes") });
		return { code: 2, data: { overall: "UNVERIFIED", deep_probe: report }, errors: [{
			code: report.refusal.code, message: report.refusal.reason,
			remediation: "Use read-only omp-kit doctor --json; no migratory probe was run or backup created.",
		}], verification: "UNVERIFIED" };
	}
	if (request.command.name === "doctor" && request.flags.get("--scope") === "model") {
		const model = observeWorkingModel();
		return { code: model.status === "KNOWN" ? 0 : 3,
			data: { overall: model.status === "KNOWN" ? "OK" : "UNVERIFIED", scope: "model", model,
				state_root: receiptStateRoot(), kit: kitIdentity(),
				omp: { status: "UNVERIFIED", location: null, version: null, reason: "Only the originating tool's journal entry was inspected" },
				findings: [], limits: { journal_window_bytes: MODEL_JOURNAL_WINDOW_BYTES,
					max_files: MODEL_LEDGER_MAX_FILES, max_read_bytes: MODEL_LEDGER_MAX_READ_BYTES,
					retention_days: MODEL_LEDGER_RETENTION_DAYS, max_day_bytes: MODEL_LEDGER_MAX_DAY_BYTES,
					max_event_bytes: MODEL_LEDGER_MAX_EVENT_BYTES } },
			verification: model.status === "KNOWN" ? "PERFORMED" : "UNVERIFIED" };
	}
	if (request.command.name === "doctor" && request.flags.get("--scope") === "push-latency") {
		const report = inspectPushLatency();
		return { code: report.overall === "PARTIAL" ? 1 : 0, data: { ...report }, verification: "PERFORMED" };
	}
	if (request.command.name === "doctor" && request.flags.get("--scope") === "release") {
		const kit = kitIdentity(), root = kit.release.root;
		if (!root) return refusal("INVENTORY_UNAVAILABLE", "Kit release root is unavailable", "Run an installed omp-kit executable or the source CLI from its checkout.");
		const project = request.flags.get("--project");
		const finding = releaseReadyFinding(typeof project === "string" ? resolve(project) : process.cwd(), root);
		const overall = health([finding]);
		return { code: 0, data: { overall, kit,
			omp: { status: "UNVERIFIED", location: null, version: null, reason: "OMP identity is not needed for release readiness" },
			findings: [finding], evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
			recommended_actions: finding.status === "OK" ? [] : [finding.recommended_action] },
			verification: overall === "OK" ? "PERFORMED" : "UNVERIFIED" };
	}
	if (request.command.name === "doctor" && request.flags.get("--scope") === "browsers") {
		const collected = collectBrowserProcesses();
		const report = inspectBrowserProcesses(collected.processes, collected.sessions, Date.now(), collected.clones);
		return { code: 0, data: { overall: report.status === "OK" ? "OK" : "WARN", scope: "browsers", ...report }, commands: ["omp-kit doctor --scope browsers --json"], verification: "PERFORMED" };
	}
	if (request.command.name === "doctor" && request.flags.get("--scope") === "regex-tools") {
		const toolFinding = inspectRegexTools();
		const data = {
			overall: health([toolFinding]),
			kit: kitIdentity(),
			omp: { status: "UNVERIFIED", location: null, version: null, reason: "OMP was not inspected for regex-tools scope" },
			findings: [toolFinding],
			evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
			recommended_actions: toolFinding.status === "OK" ? [] : [toolFinding.recommended_action],
		};
		return {
			code: 0, data, commands: ["omp-kit doctor --scope regex-tools --json"],
			verification: toolFinding.status === "OK" ? "PERFORMED" : "UNVERIFIED",
		};
	}
	const kit = kitIdentity();
	const root = kit.release.root;
	const home = process.env.HOME;
	if (!root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no profile or rule data was read.",
		}], verification: "UNVERIFIED" };
	}
	const doctorScope = request.command.name === "doctor" && typeof request.flags.get("--scope") === "string" ? String(request.flags.get("--scope")) : undefined;
	const requiredComponents = doctorScope ? DIAGNOSTIC_SCOPE_COMPONENTS[doctorScope] : undefined;
	// Unknown and unscoped inventories retain the full identity path. Known
	// independent scopes must not discover or provision unrelated OMP sources.
	let needsOmp = requiredComponents === undefined;
	for (let index = 0; requiredComponents && !needsOmp && index < requiredComponents.length; index++) {
		const component = requiredComponents[index];
		needsOmp = component === "omp" || component === "effective_rules" || component === "omp_drift" || component === "policy";
	}
	let ompPath: string | undefined, ompLauncher: string | undefined;
	if (needsOmp) {
		try {
			const identity = resolveOmpIdentity(process.env);
			for (const directory of (process.env.PATH ?? "").split(delimiter)) {
				const candidate = resolve(directory || ".", "omp");
				try {
					if (realpathSync(candidate) === identity.launcher) { ompPath = candidate; ompLauncher = identity.launcher; break; }
				} catch { /* The next PATH entry may contain the validated launcher. */ }
			}
		} catch { /* Diagnose records an unavailable or conflicting OMP identity explicitly. */ }
	}
	const projectFlag = request.flags.get("--project");
	const diagnosticProject = typeof projectFlag === "string" && projectFlag ? resolve(projectFlag) : process.cwd();
	const diagnosedFindings = await diagnose({ root, home, project: diagnosticProject, inventoryOnly: request.command.name === "status", recordRchBaseline: request.command.name === "doctor", ...(doctorScope ? { scope: doctorScope } : {}), ...(ompPath ? { ompPath } : {}) });
	const nativeSettings = request.command.name === "doctor" && (request.flags.get("--scope") === "settings" || request.flags.get("--scope") === "policy") ?
		inspectPolicySettings({ root, home, profileConfigHome: process.env.XDG_CONFIG_HOME, ...(ompLauncher ? { ompPath: ompLauncher } : {}) }) : null;
	const allFindings = nativeSettings ? [...diagnosedFindings.filter(item => item.component !== "policy"), nativeSettings] : diagnosedFindings;
	const ompFinding = allFindings.find((item) => item.component === "omp");
	const ompEvidence = ompFinding?.evidence;
	const availability = ompEvidence?.availability;
	const omp = {
		status: availability === "PRESENT" || availability === "UNAVAILABLE" ? availability : "UNVERIFIED",
		location: typeof ompEvidence?.location === "string" ? ompEvidence.location : null,
		version: typeof ompEvidence?.version === "string" ? ompEvidence.version : null,
		version_proof: typeof ompEvidence?.version_proof === "string" ? ompEvidence.version_proof : "UNVERIFIED",
		reason: ompFinding?.reason ?? "OMP identity was not inspected",
	};
	let findings = allFindings;
	if (request.command.name === "doctor") {
		const scope = request.flags.get("--scope");
		if (scope === "dicklesworthstone") {
			findings = [await inspectDicklesworthstone()];
		} else if (scope === "fleet") {
			findings = inspectFleetScope(liveFleetIo());
		} else if (scope === "ownership") {
			findings = inspectOwnership(liveOwnershipIo());
		} else if (scope === "land") {
			findings = [landDoctorFinding(diagnosticProject)];
		} else if (scope === "reservations") {
			findings = [await inspectReservationAge(request)];
		} else if (scope === "github") {
			findings = [githubFinding(await probeGithubCapabilities({ foreignRepo: "can1357/oh-my-pi", ownedRepo: "JYeswak/omp-kit-companion" }))];
		} else if (scope === "mission") {
			// ompkit-5vph (TurquoiseSummit): per-repo rows carry dynamic components (mission_rch:<repo>),
			// so the static DIAGNOSTIC_SCOPE_COMPONENTS filter cannot cover them; return them whole like fleet/ownership.
			findings = inspectMissionRch(liveMissionRchIo());
		} else if (typeof scope === "string") {
			const selected = DIAGNOSTIC_SCOPE_COMPONENTS[scope] ?? [scope];
			const scoped = allFindings.filter((item) => selected.includes(item.component));
			findings = scoped.length ? scoped : [{
				component: scope,
				status: "UNVERIFIED",
				reason: `Read-only ${scope} inspection is not yet implemented; no profile or configuration probe was run`,
				recommended_action: "Review the existing OMP configuration manually without running a migratory probe.",
			}];
		} else {
			findings = [...allFindings, ...["policy", "extensions", "router"].filter((component) => !allFindings.some((item) => item.component === component)).map((component): Finding => ({
				component, status: "UNVERIFIED",
				reason: `Read-only ${component} inspection is not yet implemented; no profile or configuration probe was run`,
				recommended_action: "Review the existing OMP configuration manually without running a migratory probe.",
			}))].sort((left, right) => left.component.localeCompare(right.component));
		}
	}
	const byComponent = (component: string) => findings.find((item) => item.component === component)?.status ?? "NOT_RUN";
	const data = {
		overall: health(findings), kit, omp, findings,
		evidence: { effective_profile: byComponent("effective_profile"), installed_rules: byComponent("installed_rules"), matcher: byComponent("matcher") },
		recommended_actions: [...new Set(findings.filter((item) => item.status !== "OK").map((item) => item.recommended_action))],
	};
	const strict = request.command.name === "health";
	const notJudged: NotJudgedComponent[] = strict ? findings.filter((item) => !HEALTH_JUDGED_COMPONENTS[item.component])
		.map((item) => ({ component: item.component, status: item.status, reason: item.reason }))
		.sort((left, right) => left.component.localeCompare(right.component)) : [];
	const judgedOverall = strict ? health(findings.filter((item) => HEALTH_JUDGED_COMPONENTS[item.component])) : null;
	const healthData = strict ? { ...data, overall: judgedOverall, not_judged: notJudged } : data;
	if (availability === "UNAVAILABLE") return { code: 3, data: healthData, errors: [{
		code: "OMP_UNAVAILABLE", message: omp.reason, remediation: ompFinding?.recommended_action ?? "Install OMP and put it on PATH.",
	}], verification: "UNVERIFIED" };
	const failedRequired = findings.find((item) => (item.component === "kit" || item.component === "manifest" || item.component === "plugin_links") && item.status === "FAIL");
	if (failedRequired) return { code: 1, data: healthData, errors: [{
		code: "REQUIRED_FINDING_FAILED", message: failedRequired.reason, remediation: failedRequired.recommended_action,
	}], verification: "UNVERIFIED" };
	if (strict) return {
		code: judgedOverall !== "OK" ? 1 : 0,
		data: healthData,
		commands: ["omp-kit doctor --json"],
		verification: judgedOverall === "OK" ? "PERFORMED" : "UNVERIFIED",
	};
	return {
		code: 0,
		data,
		commands: ["omp-kit capabilities --json", "omp-kit doctor --json"],
		verification: data.overall === "OK" ? "PERFORMED" : "UNVERIFIED",
	};
}

function lspReadiness(request: ParsedCommand): CliResult {
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no LSP configuration was read.",
		}], verification: "UNVERIFIED" };
	}
	const selected = request.flags.get("--project");
	let project: string;
	try {
		project = realpathSync(typeof selected === "string" ? resolve(process.cwd(), selected) : process.cwd());
		if (!isAbsolute(project) || !statSync(project).isDirectory()) throw new Error("not an absolute directory");
	} catch {
		return refusal("INVALID_PROJECT", "Selected LSP project is not an accessible absolute directory", "Provide an existing project directory with --project PATH.");
	}
	const omp = ompIdentity();
	if (omp.status !== "PRESENT" || typeof omp.location !== "string") {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "OMP_UNAVAILABLE", message: typeof omp.reason === "string" ? omp.reason : "Validated OMP launcher is unavailable",
			remediation: "Install a supported OMP package and put its launcher on PATH; no LSP server was started.",
		}], verification: "UNVERIFIED" };
	}
	const file = request.flags.get("--file");
	const input: LspReadinessInput = { home, project, ompPath: omp.location,
		...(process.env.PATH ? { pathEnv: process.env.PATH } : {}),
		...(typeof file === "string" ? { file } : {}) };
	if (request.parent?.name === "lsp") {
		const plan = planLspSetup(input);
		return { code: 0, data: { overall: plan.report.status, report: plan.report, instructions: plan.instructions },
			commands: ["omp-kit doctor --scope lsp --json"], verification: "UNVERIFIED" };
	}
	const report = inspectLspReadiness(input);
	const actions = [...new Set(report.servers.map((server) => server.recommended_action))];
	if (!actions.length) actions.push("Review the installed OMP LSP defaults and project configuration; server runtime was not probed.");
	const findings: Finding[] = [{
		component: "lsp", status: report.status,
		reason: report.opaque_layers.length ? "Some LSP configuration layers are unreadable or unsupported"
			: report.servers.some((server) => server.eligible) ? "Configured server eligibility is possible; runtime was not probed"
				: "No configured server is eligible for the selected session cwd and file; runtime was not probed",
		recommended_action: actions[0]!,
	}];
	return { code: 0, data: { overall: report.status, kit, omp, findings,
		evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
		recommended_actions: actions, report }, commands: ["omp-kit lsp setup --plan --json"], verification: "UNVERIFIED" };
}

async function deepLspDoctor(request: ParsedCommand): Promise<CliResult> {
	if (!request.flags.has("--yes")) return refusal("DEEP_CONSENT_REQUIRED", "Deep LSP probing requires explicit --yes consent.", "Rerun with --deep --yes only after reviewing the private-fixture probe scope.");
	const project = request.flags.get("--project");
	const file = request.flags.get("--file");
	if (typeof project !== "string" || !isAbsolute(project)) return refusal("INVALID_PROJECT", "Deep LSP probing requires an explicit absolute --project path.", "Provide an existing project directory with --project ABSOLUTE_PATH.");
	if (typeof file !== "string" || !isAbsolute(file)) return refusal("INVALID_FILE", "Deep LSP probing requires an explicit absolute --file path.", "Provide an in-project source file with --file ABSOLUTE_PATH.");
	const staticResult = lspReadiness(request);
	if (staticResult.code !== 0) return staticResult;
	type StaticLspData = { report?: LspReadinessReport; kit?: Record<string, unknown>; omp?: { location?: unknown; [key: string]: unknown }; findings?: Finding[]; evidence?: Record<string, unknown> };
	const staticData = staticResult.data as unknown as StaticLspData;
	if (!staticData.report || !staticData.kit || !staticData.omp || typeof staticData.omp.location !== "string" ||
		!Array.isArray(staticData.findings) || !staticData.evidence) {
		return refusal("LSP_INVENTORY_UNAVAILABLE", "Static LSP inventory did not produce a validated OMP identity and report.", "Rerun omp-kit doctor --scope lsp --json; no deep probe was run.");
	}
	const home = process.env.HOME;
	if (!home || !isAbsolute(home)) return refusal("INVENTORY_UNAVAILABLE", "An absolute HOME is required to snapshot the selected LSP profile inputs.", "Run the installed kit with an absolute HOME; no deep probe was run.");
	const probe = await probeLspReadiness({ readiness: staticData.report, home, ompPath: staticData.omp.location,
		...(process.env.PATH ? { pathEnv: process.env.PATH } : {}) });
	const passed = probe.status === "PASS";
	const probeStatus: Finding["status"] = probe.status === "MISSING" || probe.status === "WRONG_MARKER" ? "DEGRADED" : "UNVERIFIED";
	const findings = staticData.findings.map(finding => finding.component === "lsp" ? {
		...finding, status: probeStatus,
		reason: passed ? "OMP's real lsp tool passed its private synthetic TypeScript route; target project runtime remains unverified." : probe.reason,
		recommended_action: passed ? "The target project's language-server runtime remains unverified; this probe exercised a private fixture." : probe.reason,
	} : finding);
	const data = { overall: health(findings), kit: staticData.kit, omp: staticData.omp, findings,
		evidence: { ...staticData.evidence, lsp_probe: probe.status },
		recommended_actions: passed ? ["The OMP LSP route passed in a synthetic fixture; target project runtime remains unverified."] : [probe.reason],
		report: staticData.report, deep_probe: probe };
	const code = passed ? 0 : probe.status === "MISSING" ? 3 : 2;
	return { code, data,
		...(passed ? {} : { errors: [{ code: "LSP_" + probe.status, message: probe.reason,
			remediation: "Correct the reported preflight or runtime failure and rerun this explicitly consented probe; it does not execute workspace-configured commands." }] }),
		verification: passed ? "PERFORMED" : "UNVERIFIED" };
}

function projectTrustInventory(request: ParsedCommand): CliResult {
	const kit = kitIdentity();
	if (!kit.release.root || !process.env.HOME || !isAbsolute(process.env.HOME)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no project configuration was read.",
		}], verification: "UNVERIFIED" };
	}
	const omp = ompIdentity();
	if (omp.status !== "PRESENT") {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "OMP_UNAVAILABLE", message: "Validated OMP package metadata is unavailable",
			remediation: "Install a supported OMP package and put its launcher on PATH; no project code was run.",
		}], verification: "UNVERIFIED" };
	}
	const selected = request.flags.get("--project");
	// Deliberately do not realpath: the inspector must see and reject a symlinked selected root.
	const project = typeof selected === "string" ? resolve(process.cwd(), selected) : process.cwd();
	const finding = inspectProjectTrust({ project,
		...(omp.version_proof === "PACKAGE_METADATA" && typeof omp.version === "string" ? { ompVersion: omp.version } : {}) });
	// A checkout can itself be the kit root or contain the installed OMP launcher. Hide all
	// identity paths on this scoped route, including XDG paths, rather than leaking project.
	const safeKit = { version: kit.version, release: { identity: kit.release.identity, root: null, executable: null, entrypoint: null },
		data_paths: {}, platform: kit.platform };
	const safeOmp = { status: omp.status, location: null, version: omp.version, version_proof: omp.version_proof };
	return { code: 0, data: { overall: finding.status, kit: safeKit, omp: safeOmp,
		findings: [finding], evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
		recommended_actions: [finding.recommended_action] }, verification: "UNVERIFIED" };
}

async function memoryInventory(request: ParsedCommand): Promise<CliResult> {
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no memory rows were read.",
		}], verification: "UNVERIFIED" };
	}
	const xdgStateHome = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	if (!isAbsolute(xdgStateHome)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "XDG_STATE_HOME must be absolute for a reliable memory store inventory",
			remediation: "Use an absolute XDG_STATE_HOME or leave it unset to inspect the HOME state root.",
		}], verification: "UNVERIFIED" };
	}
	const omp = ompIdentity();
	if (omp.status !== "PRESENT" || typeof omp.location !== "string") {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "OMP_UNAVAILABLE", message: "Validated OMP package is unavailable for memory inspection",
			remediation: "Install a supported OMP package and put its launcher on PATH; no backend was started.",
		}], verification: "UNVERIFIED" };
	}
	const requested = request.flags.get("--profile");
	const selected = typeof requested === "string" ? requested : "default";
	if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(selected) || selected.endsWith(".")) {
		return refusal("INVALID_PROFILE", "Selected profile name is not a safe OMP profile name", "Use a simple existing OMP profile name without path separators.");
	}
	const report = await inspectMemoryReadiness({ home, project: process.cwd(), profile: selected, ompPath: omp.location, xdgStateHome,
		...(typeof omp.source === "string" && typeof omp.version === "string"
			? { packageRoot: dirname(omp.source), ompVersion: omp.version } : {}) });
	const profileObservation = { selected, source: typeof requested === "string" ? "NAMED_ON_DISK" : "DEFAULT_ON_DISK", effective_active_profile: "UNVERIFIED" };
	const finding: Finding = { component: "memory", status: report.status, reason: report.reason,
		recommended_action: report.recommended_action, evidence: { ...report, profile_observation: profileObservation } };
	return { code: 0, data: { overall: report.status, kit, omp, findings: [finding],
		evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
		recommended_actions: [report.recommended_action] }, verification: "UNVERIFIED" };
}

function mcpInventory(request: ParsedCommand): CliResult {
	const selected = request.flags.get("--profile");
	if (typeof selected !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(selected) || selected.endsWith(".")) {
		return refusal("PROFILE_REQUIRED", "MCP inventory requires an explicitly selected profile", "Use omp-kit doctor --scope mcp --profile NAME, or --profile default for the default profile.");
	}
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no MCP config was read.",
		}], verification: "UNVERIFIED" };
	}
	const omp = ompIdentity();
	if (omp.status !== "PRESENT" || typeof omp.location !== "string") {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "OMP_UNAVAILABLE", message: "Validated OMP package is unavailable for MCP inspection",
			remediation: "Install a supported OMP package and put its launcher on PATH; no MCP server was started.",
		}], verification: "UNVERIFIED" };
	}
	try {
		const agentDir = selected === "default" ? join(home, ".omp", "agent") : join(home, ".omp", "profiles", selected, "agent");
		if (!statSync(agentDir).isDirectory()) throw new Error("not a directory");
	} catch {
		return refusal("PROFILE_UNAVAILABLE", "Selected MCP profile does not exist as a directory", "Select an existing OMP profile; this command never creates one.");
	}
	const report = inspectMcpReadiness({ home, profile: selected, project: process.cwd(), ompPath: omp.location,
		...(process.env.PATH ? { pathEnv: process.env.PATH } : {}), ...(receiptStateRoot() ? { stateRoot: receiptStateRoot()! } : {}),
		logDir: join(home, ".omp", "logs") });
	const finding: Finding = { component: "mcp", status: report.status, reason: report.reason,
		recommended_action: report.recommended_action, evidence: { ...report } };
	// Configured MCP commands can live under the checkout; suppress all absolute identity paths.
	const safeKit = { version: kit.version, release: { identity: kit.release.identity, root: null, executable: null, entrypoint: null },
		data_paths: {}, platform: kit.platform };
	const safeOmp = { status: omp.status, location: null, version: omp.version, version_proof: omp.version_proof };
	return { code: 0, data: { overall: report.status, kit: safeKit, omp: safeOmp, findings: [finding],
		evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
		recommended_actions: [report.recommended_action] }, verification: "UNVERIFIED" };
}

async function contextInventory(request: ParsedCommand): Promise<CliResult> {
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !kit.release.executable || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no profile was inspected.",
		}], verification: "UNVERIFIED" };
	}
	const omp = ompIdentity();
	if (omp.status !== "PRESENT" || typeof omp.location !== "string") {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "OMP_UNAVAILABLE", message: "Validated OMP package is unavailable for context inspection",
			remediation: "Install a supported OMP package and put its launcher on PATH; no profile was inspected.",
		}], verification: "UNVERIFIED" };
	}
	const requested = request.flags.get("--profile");
	let profile = "default";
	if (typeof requested === "string") {
		try {
			profile = validateProfileName(requested);
		} catch {
			return refusal("INVALID_PROFILE", "Selected profile name is not a safe OMP profile name", "Use a simple existing OMP profile name without path separators.");
		}
	}
	const selected = request.flags.get("--project");
	let project: string;
	try {
		project = realpathSync(typeof selected === "string" ? resolve(process.cwd(), selected) : process.cwd());
		if (!isAbsolute(project) || !statSync(project).isDirectory()) throw new Error("not an absolute directory");
	} catch {
		return refusal("INVALID_PROJECT", "Selected context project is not an accessible absolute directory", "Provide an existing project directory with --project PATH.");
	}
	let inventory;
	try {
		inventory = await runContextInventory({ root: kit.release.root, executablePath: kit.release.executable,
			home, profile, project });
	} catch (error) {
		if (error instanceof ContextInputError) {
			return { code: error.code === "INVALID_PROFILE" || error.code === "INVALID_PROJECT" ? 2 : 3,
				data: { overall: "UNVERIFIED" }, errors: [{
					code: error.code, message: error.message,
					remediation: "Check the selected profile, project, and installed OMP identity; no profile was changed.",
				}], verification: "UNVERIFIED" };
		}
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "CONTEXT_UNAVAILABLE", message: error instanceof Error ? error.message : String(error),
			remediation: "Check the installed release and OMP native loaders; no profile was changed.",
		}], verification: "UNVERIFIED" };
	}
	const finding: Finding = contextFinding(inventory, profile,
		typeof requested === "string" ? "NAMED_ON_DISK" : "DEFAULT_ON_DISK");
	return { code: 0, data: { overall: finding.status, kit, omp, findings: [finding],
		evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
		recommended_actions: [finding.recommended_action] }, verification: "UNVERIFIED" };
}

async function servicesInventory(request: ParsedCommand): Promise<CliResult> {
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no service was inspected.",
		}], verification: "UNVERIFIED" };
	}
	const services = request.flags.get("--services");
	if (typeof services === "string" && !isAbsolute(services)) {
		return refusal("INVALID_SERVICES", "Declared services file requires an absolute path",
			"Pass an absolute schema_version 1 declared-jobs JSON file; no service was changed.");
	}
	const omp = ompIdentity();
	const dirsOverride = process.env.OMP_KIT_SERVICES_DIRS;
	let report;
	try {
		report = inventoryServices(
			{ home, ...(typeof services === "string" ? { servicesPath: services } : {}) },
			defaultInventoryDeps(home, process.env.PATH ?? "/usr/bin:/bin",
				typeof dirsOverride === "string" && dirsOverride ? dirsOverride.split(":") : undefined));
	} catch (error) {
		if (error instanceof ServicesInputError) {
			return refusal(error.code, error.message, "Correct the declared services file; no service was changed.");
		}
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "SERVICES_UNAVAILABLE", message: error instanceof Error ? error.message : String(error),
			remediation: "Check launchd availability; no service was changed.",
		}], verification: "UNVERIFIED" };
	}
	const finding: Finding = { component: "services", status: report.status, reason: report.reason,
		recommended_action: report.status === "OK" ? "No action required."
			: "Inspect flagged jobs with launchctl; this command never loads, unloads, or writes.",
		evidence: { ...report } };
	return { code: 0, data: { overall: report.status, kit, omp, findings: [finding],
		evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
		recommended_actions: [finding.recommended_action] }, verification: "UNVERIFIED" };
}

async function activationDoctor(): Promise<CliResult> {
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no safeguard was inspected.",
		}], verification: "UNVERIFIED" };
	}
	const report = await inspectActivation(kit.release.root, home, liveActivationDeps(kit.release.root, home));
	const finding: Finding = { component: "activation", status: report.overall === "PASS" ? "OK" : "FAIL",
		reason: report.manifest_issue ? `Activation manifest unreadable: ${report.manifest_issue}`
			: report.overall === "PASS"
				? `${report.items.length} safeguard(s) on${report.off_with_reason ? `; ${report.off_with_reason} off with a recorded reason` : ""}`
				: `${report.off_no_reason} safeguard(s) off with no recorded reason`,
		recommended_action: report.overall === "PASS" ? "No action required."
			: "Turn each safeguard on with its apply verb, or record an opt-out reason (`omp-kit activation opt-out --item ITEM --reason TEXT`); this command never applies or records.",
		evidence: { ...report } };
	return { code: report.overall === "PASS" ? 0 : 1, data: { overall: report.overall, kit, findings: [finding],
		evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" },
		recommended_actions: [finding.recommended_action],
		commands: ["omp-kit doctor --scope activation --json"] }, verification: "PERFORMED" };
}

function activationOptOutCommand(request: ParsedCommand): CliResult {
	const home = process.env.HOME;
	if (!home || !isAbsolute(home) || resolve(home) !== home)
		return refusal("OPT_OUT_HOME_INVALID", "An absolute canonical HOME is required; no opt-out was recorded",
			"Run with an absolute HOME; nothing was written.");
	const item = request.flags.get("--item");
	if (typeof item !== "string" || item.trim().length === 0)
		return refusal("OPT_OUT_ITEM_REQUIRED", "An opt-out needs a manifest item id; nothing was recorded",
			"Pass --item ITEM naming the safeguard from `omp-kit doctor --scope activation --json`.");
	const reason = request.flags.get("--reason");
	if (typeof reason !== "string" || reason.trim().length === 0)
		return refusal("OPT_OUT_REASON_REQUIRED", "An opt-out needs a non-empty reason; nothing was recorded",
			"Pass --reason TEXT; empty reasons are refused and nothing is written.");
	const by = request.flags.get("--by");
	try {
		const record = recordOptOut(home, item, reason, typeof by === "string" ? { by } : undefined);
		return { code: 0, data: { overall: "OK", optout: record },
			commands: ["omp-kit doctor --scope activation --json"], verification: "PERFORMED" };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const code = message.split(":")[0] ?? "OPT_OUT_FAILED";
		return refusal(/^[A-Z][A-Z0-9_]*$/.test(code) ? code : "OPT_OUT_FAILED",
			`Opt-out refused (${message}); nothing was written`, "Fix the named input and retry; a corrupt record is never appended to.");
	}
}

async function privateMemoryAudit(request: ParsedCommand): Promise<CliResult> {
	if (!request.flags.has("--yes"))
		return refusal("CONSENT_REQUIRED", "Private memory audit needs separate explicit consent; no store was inspected",
			"Review the selected store root and covered fields, then pass memory audit --store-root PATH --yes.");
	const storeRoot = request.flags.get("--store-root");
	if (typeof storeRoot !== "string" || !isAbsolute(storeRoot) || resolve(storeRoot) !== storeRoot)
		return refusal("INVALID_STORE_ROOT", "Private memory audit requires a canonical absolute store root",
			"Pass the absolute directory containing mnemopi.db and all named banks; no store was inspected.");
	const home = process.env.HOME;
	if (!home || !isAbsolute(home)) return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
		code: "HOME_UNAVAILABLE", message: "An absolute HOME is required to bound the private audit",
		remediation: "Set an absolute HOME before inspecting a selected store.",
	}], verification: "UNVERIFIED" };
	const omp = ompIdentity();
	if (omp.status !== "PRESENT" || typeof omp.location !== "string")
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "OMP_UNAVAILABLE", message: "A pinned supported OMP installation is required for the private audit",
			remediation: "Install a supported OMP package; unknown versions cannot yield a clean audit.",
		}], verification: "UNVERIFIED" };
	const report = await auditMemoryAtRest({ consent: "AUDIT_PRIVATE_MEMORY", home, project: process.cwd(),
		storeRoot, ompPath: omp.location,
		...(typeof omp.source === "string" && typeof omp.version === "string"
			? { packageRoot: dirname(omp.source), ompVersion: omp.version } : {}) });
	// Never return source identity paths, scanned rows, snippets, or hashes.
	const audit = { status: report.status, reason: report.reason, version: report.version,
		coverage: report.coverage, categories: report.categories };
	const overall = report.status === "MATCHES" ? "FAIL" : report.status === "UNVERIFIED" ? "UNVERIFIED" : "OK";
	return { code: report.status === "MATCHES" ? 1 : report.status === "UNVERIFIED" ? 3 : 0,
		data: { overall, audit }, verification: "UNVERIFIED" };
}

function receiptStateRoot(): string | null {
	const home = process.env.HOME;
	if (!home || !isAbsolute(home) || resolve(home) !== home) return null;
	const xdg = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	return isAbsolute(xdg) && resolve(xdg) === xdg ? join(xdg, "omp-kit") : null;
}

/** Commands whose receipts live in the private state root; checked before consent so the real cause is shown. */
const STATE_ROOT_COMMANDS: Record<string, true> = {
	audit: true, explain: true, why: true, undo: true, repair: true, update: true,
	"apply rules": true, "apply policy": true, "apply extensions": true, "apply plugin": true, "apply mcp": true,
	"skill-mine": true, "skill-mine status": true, "skills manual": true,
	"service install": true, "service uninstall": true, "service run": true, "project add": true, "project status": true,
};

function stateRootRefusal(issue: StateRootIssue): CliResult {
	if (issue.problem === "MODE")
		return refusal("STATE_ROOT_PERMISSIONS", `Kit state root ${issue.path} has mode ${issue.mode}; receipts require ${issue.expected}, owned by you`,
			"Run omp-kit repair --scope state --plan, then --apply --yes. It changes only that directory's mode; its contents are untouched.");
	return refusal("STATE_UNSAFE", `Kit state root ${issue.path} is unusable (${issue.problem}, mode ${issue.mode})`,
		"Make it a real directory you own with mode 0700 (or move it aside); the kit will not change it.");
}

function receiptCommand(request: ParsedCommand): CliResult {
	const stateRoot = receiptStateRoot();
	if (!stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
		"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset; no receipt was changed.");
	try {
		if (request.command.name === "audit")
			return { code: 0, data: { overall: "UNVERIFIED", receipts: audit(stateRoot) }, verification: "UNVERIFIED" };
		if (!request.argument) return refusal("MISSING_ARGUMENT", "A receipt ID is required", "Pass a receipt ID reported by audit.");
		if (request.command.name === "why")
			return { code: 0, data: { overall: "UNVERIFIED", receipt: why(stateRoot, request.argument) }, verification: "UNVERIFIED" };
		if (request.command.name === "undo") {
			// Sidecar ids are UUIDs; anything else skips these branches untouched for why() to judge.
			if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(request.argument)) {
				const pluginPath = join(stateRoot, `plugin-${request.argument}.json`);
				if (existsSync(pluginPath)) {
					const omp = resolveOmpIdentity(process.env).launcher;
					const home = process.env.HOME;
					if (!home || !isAbsolute(home) || resolve(home) !== home || !isAbsolute(omp))
						return refusal("OMP_UNAVAILABLE", "A canonical HOME and OMP launcher are required for plugin undo", "Restore the original profile paths and retry the recorded plugin undo.");
					const receipt = readPluginReceipt(pluginPath, request.argument);
					const storeHash = receipt.rows.find(row => row.after?.package_hash)?.after?.package_hash ??
						receipt.rows.find(row => row.before?.package_hash)?.before?.package_hash ?? "";
					const runner = createPluginRunner(omp, home, pluginProfiles(home), receipt.store, storeHash);
					const rows = undoPlugin(receipt, runner, stateRoot);
					return { code: rows.some(row => row.status === "REFUSED") ? 1 : 0, data: { overall: "UNVERIFIED", status: rows.some(row => row.status === "REFUSED") ? "PARTIAL" : "RESTORED", receipt_id: request.argument, rows }, verification: "UNVERIFIED" };
				}
				const policyPath = join(stateRoot, `policy-${request.argument}.json`);
				if (existsSync(policyPath)) {
					const omp = resolveOmpIdentity(process.env).launcher;
					const home = process.env.HOME;
					if (!home || !isAbsolute(home) || resolve(home) !== home || !isAbsolute(omp))
						return refusal("OMP_UNAVAILABLE", "A canonical HOME and OMP launcher are required for policy undo", "Restore the recorded TTSR values and retry the recorded policy undo.");
					const rows = undoPolicyReceipt(stateRoot, request.argument, { home, ompPath: omp });
					const refused = rows.some(row => row.status === "REFUSED");
					const restored = rows.some(row => row.status === "RESTORED");
					return { code: refused ? 1 : 0, data: { overall: "UNVERIFIED", status: refused ? "PARTIAL" : restored ? "RESTORED" : "UNCHANGED", receipt_id: request.argument, rows }, verification: "UNVERIFIED" };
				}
			}
		}
		const recorded = why(stateRoot, request.argument);
		if (recorded.kind === "update") {
			if (recorded.scope === "omp")
				return refusal("OMP_UNDO_UNAVAILABLE", "The upstream OMP updater has no verified inverse",
					"Inspect the update receipt and follow OMP's own documented recovery instructions; do not claim a kit rollback reversed OMP.");
			const root = kitIdentity().release.root;
			if (!root) return refusal("KIT_UNDO_UNAVAILABLE", "An installed kit release is needed for guarded kit rollback",
				"Run the selected installed kit executable with the same private state root.");
			const restored = undoKitUpdate({ prefix: dirname(dirname(root)), stateRoot, receiptId: request.argument });
			return { code: restored.updatePending ? 1 : 0,
				data: { overall: "UNVERIFIED", status: restored.status, receipt_id: restored.receiptId,
					active_version: restored.activeVersion, pending_recovery: restored.updatePending,
					omp_rollback: "NOT_PERFORMED" },
				...(restored.updatePending ? { errors: [{
					code: "PENDING_RECOVERY", message: "Kit symlink restored, but the failed update receipt remains pending",
					remediation: "Inspect audit and both component postimages; a failed test was not converted to successful update proof.",
				}] } : {}), verification: "UNVERIFIED" };
		}
		const result = undo(stateRoot, request.argument, { confirmed: true });
		return { code: 0, data: { overall: "UNVERIFIED", status: result.status, id: request.argument,
			receipt_id: result.id, files: result.files }, verification: "UNVERIFIED" };
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		if (code === "PENDING_RECOVERY" || code === "MUTATION_FAILED")
			return { code: 1, data: { overall: "UNVERIFIED" }, errors: [{
				code: "PARTIAL_UNDO", message: "Receipt or inverse mutation requires recovery before another action",
				remediation: "Inspect audit and current postimages; no automatic rollback or receipt deletion occurred.",
			}], verification: "UNVERIFIED" };
		const safe = ["BACKUP_CORRUPT", "FRESH_PLAN", "ALREADY_UNDONE", "STATE_UNSAFE", "UNSAFE_PATH",
			"LOCK_BUSY", "INVALID_PLAN", "KIT_RECEIPT_INVALID", "POSTIMAGE_CHANGED", "PRIOR_RELEASE_CHANGED",
			"SIDECAR_CORRUPT", "SIDECAR_OVERSIZED", "SIDECAR_PERMISSIONS"];
		return refusal(safe.includes(code) ? code : "RECEIPT_UNAVAILABLE",
			"Receipt cannot be verified or undone without changing unverified state",
			"Inspect the private receipt and current postimages; do not force replacement.");
	}
}
async function fullSuiteVerdictCommand(request: ParsedCommand): Promise<CliResult> {
	const args = (request.argument ?? "").split(" ").filter(Boolean);
	const [action, tree] = args;
	if ((action !== "list" && action !== "get") || args.length > 2 || (action === "get" && args.length !== 2))
		return refusal("INVALID_ARGUMENT", "Use `full-suite verdict list [TREE]` or `full-suite verdict get TREE`",
			"Run `omp-kit help full-suite verdict` for the exact read-only grammar.");
	if (tree !== undefined && ((tree.length !== 40 && tree.length !== 64) || [...tree].some(char => !"0123456789abcdef".includes(char))))
		return refusal("INVALID_TREE", "TREE must be a complete lowercase Git tree hash",
			"Pass the 40-character SHA-1 or 64-character SHA-256 tree from the target repository.");
	const repoFlag = request.flags.get("--repo");
	if (repoFlag !== undefined && typeof repoFlag !== "string")
		return refusal("INVALID_REPO", "--repo must name a Git repository path", "Use `--repo PATH`.");
	const root = kitIdentity().release.root;
	if (!root) return refusal("VERDICT_STORE_UNAVAILABLE", "The installed kit root is unavailable",
		"Run this command from a complete omp-kit source checkout or installed release.");
	const helper = join(root, "scripts", "full-suite-verdict-store.py");
	if (!existsSync(helper)) return refusal("VERDICT_STORE_UNAVAILABLE", "The verdict-store helper is missing from this kit release",
		"Install a release containing scripts/full-suite-verdict-store.py and scripts/suite-metrics.py.");
	const argv = ["python3", helper, "list", "--repo", resolve(typeof repoFlag === "string" ? repoFlag : process.cwd()),
		"--judge-root", root];
	if (tree !== undefined) argv.push("--tree", tree);
	let result;
	try {
		result = await runBounded(argv, { deadline_s: 30, max_output_bytes: 16 << 20, max_total_bytes: 32 << 20 });
	} catch {
		return refusal("VERDICT_STORE_UNAVAILABLE", "The bounded verdict-store query could not start",
			"Verify Python 3 and the installed full-suite verdict-store files; no records were changed.");
	}
	const decoder = new TextDecoder();
	if (result.timed_out || result.truncated || result.rc !== 0)
		return refusal("VERDICT_STORE_ERROR", "The shared verdict store could not be read completely",
			`${decoder.decode(result.stderr).trim() || "Inspect the repository and external verdict-store configuration; no records were changed."}`);
	let parsed: unknown;
	try { parsed = JSON.parse(decoder.decode(result.stdout)); }
	catch { return refusal("VERDICT_STORE_ERROR", "The verdict-store helper returned invalid JSON",
		"Inspect the installed helper and store files; no records were changed."); }
	if (typeof parsed !== "object" || parsed === null || !("records" in parsed) || !Array.isArray(parsed.records) ||
		!("store" in parsed) || typeof parsed.store !== "string" || !("repo_key" in parsed) || typeof parsed.repo_key !== "string")
		return refusal("VERDICT_STORE_ERROR", "The verdict-store response is incomplete",
			"Inspect the installed helper and store files; no records were changed.");
	const records = parsed.records as Array<Record<string, unknown>>;
	const lines = records.map(row => {
		const judge = typeof row.judge === "object" && row.judge !== null ? row.judge as Record<string, unknown> : {};
		const recordTree = typeof row.tree === "string" ? row.tree : "<unknown>";
		const role = typeof judge.role === "string" ? judge.role : "<unknown>";
		const checks = typeof judge.checks_sha256 === "string" ? judge.checks_sha256 : "<unknown>";
		const runtime = typeof judge.runtime === "string" ? judge.runtime : "<unknown>";
		const verdict = typeof row.verdict === "string" ? row.verdict : "INVALID";
		const integrity = typeof row.integrity === "string" ? row.integrity : "INVALID";
		return `${recordTree} judge=${role} checks=${checks} runtime=${runtime} verdict=${verdict} integrity=${integrity} record=${String(row.record ?? "<unknown>")}`;
	});
	const text = [`store: ${parsed.store}`, ...lines].join("\n");
	return { code: 0, data: { ...parsed, text }, verification: "PERFORMED" };
}

registerCommandHandler("audit", receiptCommand);
registerCommandHandler("why", receiptCommand);
async function explainCommand(request: ParsedCommand): Promise<CliResult> {
	const selectedSeat = request.flags.get("--seat");
	const seat = typeof selectedSeat === "string" ? selectedSeat : process.env.AGENT_NAME ?? "";
	if (!seat) return refusal("MISSING_SEAT", "No seat was selected.", "Pass --seat NAME or set AGENT_NAME.");
	const selectedLast = request.flags.get("--last");
	let last = 50;
	if (selectedLast !== undefined) {
		if (typeof selectedLast !== "string" || selectedLast.length === 0 || selectedLast.length > 3)
			return refusal("INVALID_LAST", "--last must be an integer from 1 to 500.", "Pass --last N with 1 <= N <= 500.");
		for (const character of selectedLast) if (character < "0" || character > "9")
			return refusal("INVALID_LAST", "--last must be an integer from 1 to 500.", "Pass --last N with 1 <= N <= 500.");
		last = Number(selectedLast);
		if (last < 1 || last > 500)
			return refusal("INVALID_LAST", "--last must be an integer from 1 to 500.", "Pass --last N with 1 <= N <= 500.");
	}
	try {
		return { code: 0, data: await buildExplainReport(seat, last), verification: "UNVERIFIED" };
	} catch (error) {
		if (error instanceof Error && error.message === "invalid seat name")
			return refusal("INVALID_SEAT", "Seat names must be 1–64 ASCII letters, digits, hyphens or underscores.", "Pass --seat NAME or set AGENT_NAME to a seat name.");
		return refusal("EXPLAIN_UNAVAILABLE", "The local refusal history could not be read safely.", "Check the kit state root; no history was changed.");
	}
}
registerCommandHandler("explain", explainCommand);
registerCommandHandler("undo", receiptCommand);
registerCommandHandler("land", landCommandWithClose); registerCommandHandler("land journal", landJournalCommand); registerCommandHandler("canon-handback", canonHandbackCommand);
registerCommandHandler("push-check", pushCheckCommand); registerCommandHandler("repro check", reproCheckCommand);
registerCommandHandler("pr open", prOpenCommand);
registerCommandHandler("shipsignal", shipsignalCommand);
registerCommandHandler("ovnfs-land", ovnfsLandCommand);
registerCommandHandler("save", saveCommand);
registerCommandHandler("converge", convergeCommand);
registerCommandHandler("state", stateCommand);
registerCommandHandler("full-suite verdict", fullSuiteVerdictCommand);
registerCommandHandler("custody check", custodyCheckCommand);
registerCommandHandler("intake", intakeCommand);
registerCommandHandler("value", valueCommand);
registerCommandHandler("beads migrate", request => {
	const root = kitIdentity().release.root;
	if (root === null) return { code: 3, data: { overall: "UNAVAILABLE" },
		errors: [{ code: "KIT_ROOT_UNAVAILABLE", message: "The canonical migration linter's release root could not be resolved",
			remediation: "Use a recognized source checkout or release bin/omp-kit; no tracker was changed." }], verification: "UNVERIFIED" };
	return beadsMigrateCommand(request, root);
});
registerCommandHandler("beads repair-acceptance-shape", request => beadsRepairAcceptanceShapeCommand(request)); registerCommandHandler("beads clean-closes", cleanClosesCommand);

function rulesCommand(request: ParsedCommand): CliResult {
	const root = kitIdentity().release.root, home = process.env.HOME;
	if (!root || !home || !isAbsolute(home))
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run the compiled kit release with an absolute HOME; no rule or ownership record was changed.",
		}], verification: "UNVERIFIED" };
	const xdgState = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	if (!isAbsolute(xdgState) || resolve(xdgState) !== xdgState)
		return refusal("INVALID_STATE_ROOT", "Private state root must be absolute and canonical", "Set an absolute XDG_STATE_HOME or leave it unset.");
	try {
		const fleet = request.flags.has("--fleet");
		const plan = planRules({ root, home, stateRoot: join(xdgState, "omp-kit"), fleet });
		const entries = plan.entries.map(({ name, action, owned }) => ({ name, action, owned }));
		const data = { overall: plan.blocked ? "FAIL" : "UNVERIFIED", action: "PLAN",
			fleet, entries, changes: plan.changes, unknown_markdown: plan.unknownMarkdown,
			receipt_id: null as string | null };
		if (plan.blocked) {
			const refusal = collisionRefusal(plan.entries);
			return { code: 2, data, errors: [{
				code: "RULE_COLLISION", message: refusal.message,
				remediation: refusal.remediation,
			}], verification: "UNVERIFIED" };
		}
		if (!request.flags.has("--apply")) return { code: 0, data, verification: "UNVERIFIED" };
		const result = applyRulePlan(plan, { confirmed: true });
		return { code: 0, data: { ...data, action: result.status, receipt_id: result.id }, verification: "UNVERIFIED" };
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		if (code === "PENDING_RECOVERY" || code === "MUTATION_FAILED")
			return { code: 1, data: { overall: "UNVERIFIED" }, errors: [{
				code: "PARTIAL_APPLY", message: "Rule apply may have a durable pending receipt",
				remediation: "Inspect pending receipts and confirm postimages before attempting another apply; no rollback is implied.",
			}], verification: "UNVERIFIED" };
		const safe = ["SOURCE_INVALID", "STATE_UNSAFE", "UNSAFE_PATH", "RULE_COLLISION", "FRESH_PLAN",
			"INVALID_PLAN", "RULES_FAILED", "INSUFFICIENT_SPACE", "LOCK_BUSY"];
		return refusal(safe.includes(code) ? code : "RULE_PLAN_FAILED",
			"Rule plan or apply refused without claiming a completed change",
			"Inspect the release manifest and exact rule ownership, then replan.");
	}
}

registerCommandHandler("apply rules", rulesCommand);
function pluginProfiles(home: string): PluginProfile[] {
	const profiles: PluginProfile[] = [];
	const configFiles = (dir: string): string[] => {
		try { return readdirSync(dir).filter(name => ["config.yml", "config.yaml"].includes(name)); } catch { return []; }
	};
	const writable = (dir: string): boolean => { try { return (statSync(dir).mode & 0o200) !== 0; } catch { return true; } };
	profiles.push({ name: "default", configFiles: configFiles(join(home, ".omp", "agent")), pluginDir: join(home, ".omp", "plugins"), writable: writable(join(home, ".omp", "plugins")) });
	try {
		for (const name of readdirSync(join(home, ".omp", "profiles")).sort()) {
			if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) continue;
			profiles.push({ name, configFiles: configFiles(join(home, ".omp", "profiles", name, "agent")), pluginDir: join(home, ".omp", "profiles", name, "plugins"), writable: writable(join(home, ".omp", "profiles", name, "plugins")) });
		}
	} catch {}
	return profiles;
}

export function nativePluginInvoke(omp: string, home: string, profile: string, args: readonly string[]): { code: number; stdout: string; stderr: string } {
	const env = { ...process.env, HOME: home };
	delete env.OMP_PROFILE; delete env.PI_PROFILE; delete env.PI_CODING_AGENT_DIR;
	// PLUGINCWD1 (ompkit-hc7gs): never inherit the caller's cwd. Under launchd it is $HOME, and omp started in $HOME
	// without --cwd moves to /tmp, where any stray untrusted project file makes omp-trust-guard refuse to start
	// (2026-10-22: every auto-relink since 0.2.6x was REFUSED PLUGIN_LIST_UNAVAILABLE by /private/tmp/bunfig.toml).
	const cwd = join(home, ".local", "state", "omp-kit", "plugin-invoke");
	mkdirSync(cwd, { recursive: true, mode: 0o700 });
	const result = Bun.spawnSync([omp, ...(profile === "default" ? [] : ["--profile", profile]), ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
	return { code: result.exitCode ?? 1, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function pluginFilesystemKind(path: string): "ABSENT" | "FILE" | "DIRECTORY" | "SYMLINK" | "OTHER" {
	try {
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) return "SYMLINK";
		if (stat.isFile()) return "FILE";
		if (stat.isDirectory()) return "DIRECTORY";
		return "OTHER";
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "ABSENT";
		throw error;
	}
}

function pluginPackageMetadata(root: string): { hash: string; version: string; rules: string[] } {
	const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, unknown>;
	if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) || manifest.name !== "omp-kit-companion" ||
		typeof manifest.version !== "string" || !manifest.version)
		throw new Error("PLUGIN_PACKAGE_METADATA_INVALID");
	const rules = readdirSync(join(root, "rules"))
		.filter(name => /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name))
		.map(name => name.slice(0, -3));
	return { hash: pluginPackageHash(root), version: manifest.version, rules };
}

export function createPluginRunner(omp: string, home: string, profiles: readonly PluginProfile[], store: string, storeHash: string): PluginRunner {
	const byName = new Map(profiles.map(profile => [profile.name, profile]));
	const invoke = (profile: string, args: readonly string[]) => {
		const normalized = args[0] === "--profile" && args[1] === profile ? args.slice(2) : args;
		return nativePluginInvoke(omp, home, profile, normalized);
	};
	const snapshot = (name: string): PluginSnapshot => {
		const profile = byName.get(name);
		const pluginDir = profile?.pluginDir;
		const linkPath = join(home, name === "default" ? ".omp/plugins" : `.omp/profiles/${name}/plugins`, "node_modules/omp-kit-companion");
		const base: PluginSnapshot = { installed: false, target: null, link_path: linkPath, plugins_dir_hash: null, lock_hash: null };
		if (!pluginDir) return { ...base, snapshot_issue: "PROFILE_UNAVAILABLE" };
		try {
			const pluginDirKind = pluginFilesystemKind(pluginDir);
			const nodeModulesDir = join(pluginDir, "node_modules");
			const nodeModulesKind = pluginFilesystemKind(nodeModulesDir);
			const lockPath = join(pluginDir, "omp-plugins.lock.json");
			const lockFsKind = pluginFilesystemKind(lockPath);
			const linkKind = pluginFilesystemKind(linkPath);
			let issue: string | undefined;
			if (!["ABSENT", "DIRECTORY"].includes(pluginDirKind) ||
				!["ABSENT", "DIRECTORY"].includes(nodeModulesKind) ||
				!["ABSENT", "SYMLINK", "DIRECTORY"].includes(linkKind) ||
				!["ABSENT", "FILE"].includes(lockFsKind)) issue = "PROFILE_PLUGIN_PATH_UNSAFE";
			let hashes: Pick<PluginSnapshot, "plugins_dir_hash" | "lock_hash"> | undefined;
			try { hashes = pluginProfileHashes(pluginDir); }
			catch (error) { issue ??= error instanceof Error ? error.message : String(error); }

			const listedResult = invoke(name, ["plugin", "list", "--json"]);
			if (listedResult.code !== 0 || listedResult.stderr.trim()) issue ??= "PLUGIN_LIST_UNAVAILABLE";
			let listed: Record<string, unknown> = {};
			try {
				const parsed: unknown = JSON.parse(listedResult.stdout);
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("PLUGIN_LIST_INVALID");
				listed = parsed as Record<string, unknown>;
			} catch { issue ??= "PLUGIN_LIST_INVALID"; }
			const entries = ["npm", "marketplace"].flatMap(key => Array.isArray(listed[key]) ? listed[key] : []);
			const kit = entries.find(item => item && typeof item === "object" && String((item as Record<string, unknown>).name ?? "") === "omp-kit-companion") as Record<string, unknown> | undefined;
			const installed = kit !== undefined;
			const listedPath = typeof kit?.path === "string" && isAbsolute(kit.path) ? kit.path : null;
			if (installed !== (linkKind !== "ABSENT") || (installed && !listedPath)) issue ??= "PLUGIN_LIST_FILESYSTEM_MISMATCH";
			let target: string | null = null;
			let targetText: string | null = null;
			if (linkKind === "SYMLINK") targetText = readlinkSync(linkPath);
			if (linkKind === "SYMLINK" || linkKind === "DIRECTORY") target = realpathSync(linkPath);
			if (listedPath && target) {
				try {
					if (realpathSync(listedPath) !== target) issue ??= "PLUGIN_LIST_TARGET_MISMATCH";
				} catch { issue ??= "PLUGIN_LIST_TARGET_UNAVAILABLE"; }
			}
			let packageHash: string | null = null, version: string | null = null;
			if (installed && target) {
				try {
					const metadata = pluginPackageMetadata(target);
					packageHash = metadata.hash;
					version = metadata.version;
				} catch (error) { issue ??= error instanceof Error ? error.message : String(error); }
			}
			const policy = invoke(name, ["config", "get", "ttsr.disabledRules", "--json"]);
			let disabledRules: readonly string[] | undefined;
			if (policy.code !== 0 || policy.stderr.trim() || policy.stdout.length > 64 * 1024) issue ??= "PROFILE_POLICY_UNVERIFIED";
			else {
				try {
					const value = JSON.parse(policy.stdout) as Record<string, unknown>;
					if (!value || value.key !== "ttsr.disabledRules" || !Array.isArray(value.value) ||
						!value.value.every(rule => typeof rule === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(rule)))
						throw new Error("PROFILE_POLICY_UNVERIFIED");
					disabledRules = value.value as string[];
				} catch { issue ??= "PROFILE_POLICY_UNVERIFIED"; }
			}
			return {
				...base,
				installed,
				target,
				plugins_dir_hash: hashes?.plugins_dir_hash ?? null,
				lock_hash: hashes?.lock_hash ?? null,
				package_hash: packageHash,
				version,
				link_target_text: targetText,
				link_kind: linkKind,
				lock_kind: lockFsKind === "ABSENT" ? "ABSENT" : lockFsKind === "FILE" ? "FILE" : "OTHER",
				plugin_dir_present: pluginDirKind === "DIRECTORY",
				node_modules_present: nodeModulesKind === "DIRECTORY",
				...(disabledRules ? { disabled_rules: disabledRules } : {}),
				...(issue ? { snapshot_issue: issue } : {}),
			};
		} catch (error) {
			return { ...base, snapshot_issue: error instanceof Error ? error.message : String(error) };
		}
	};
	return {
		invoke,
		snapshot,
		setDisabledRules: (profile, rules) => invoke(profile, ["config", "set", "ttsr.disabledRules", JSON.stringify(rules), "--json"]),
		// PLUGINPOSTIMAGE1 (ompkit-upgradeloop-qum98.19.1): judge the snapshot its caller already took. A second
		// snapshot here launched another `omp plugin list` and `omp config get` per profile for the same fact.
		postcheck: (profile, current = snapshot(profile)) =>
			current.snapshot_issue === undefined && current.installed &&
				(current.target === store || (current.link_kind !== "SYMLINK" && current.package_hash === storeHash))
				? { ok: true }
				: { ok: false, reason: current.snapshot_issue ?? "POSTCHECK_PARTIAL:PLUGIN_PACKAGE_MISMATCH" },
	};
}

function pluginCommand(request: ParsedCommand): CliResult {
	const root = kitIdentity().release.root, home = process.env.HOME, stateRoot = receiptStateRoot();
	if (!root || !home || !isAbsolute(home) || resolve(home) !== home || !stateRoot)
		return refusal("INSTALL_UNAVAILABLE", "An installed kit, canonical absolute HOME and private state root are required", "Run the compiled kit release with a canonical HOME; no plugin mutation was attempted.");
	const storeFlag = request.flags.get("--store");
	const store = typeof storeFlag === "string" ? storeFlag : root;
	if (!isAbsolute(store) || resolve(store) !== store) return refusal("INVALID_STORE", "Plugin store must be an absolute canonical package root", "Pass --store ABSOLUTE_DIR containing package.json, rules/, and extensions/.");
	const allProfiles = pluginProfiles(home), namedProfiles = allProfiles.filter(profile => profile.name !== "default");
	const selected = request.flags.get("--profiles");
	// The bare form plans the default profile only when the listing succeeded and
	// names no profiles; it never silently plans every named profile. A failed
	// listing and a non-empty one both refuse with the exact selecting flags.
	if (selected === undefined && !request.flags.has("--include-default")) {
		let namedListed = true;
		try { readdirSync(join(home, ".omp", "profiles")); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") namedListed = false; }
		if (!namedListed)
			return refusal("INVALID_PROFILES", "Named OMP profile listing failed", "Use --profiles all or --profiles NAME[,NAME], or pass --include-default for the default profile.");
		if (namedProfiles.length)
			return refusal("INVALID_PROFILES", "No OMP profiles were selected", "Use --profiles all or --profiles NAME[,NAME], or pass --include-default for the default profile.");
	}
	let selectedNames = namedProfiles.map(profile => profile.name);
	if (selected !== undefined) {
		if (typeof selected !== "string") return refusal("INVALID_PROFILES", "Profile selection must be a name list or all", "Use --profiles all or --profiles NAME[,NAME].");
		if (selected !== "all") selectedNames = selected.split(",");
	}
	if (selectedNames.some(name => !matchesBounded(name, 128, /^[a-z0-9][a-z0-9._-]{0,63}$/) || name.endsWith(".") || name === "default") ||
		new Set(selectedNames).size !== selectedNames.length)
		return refusal("INVALID_PROFILES", "Profile selection must name distinct existing named profiles", "Use --profiles all, --profiles NAME[,NAME], or --include-default for the default profile.");
	const existingNames = new Set(namedProfiles.map(profile => profile.name));
	if (selectedNames.some(name => !existingNames.has(name))) return refusal("INVALID_PROFILES", "A selected named profile does not exist", "Select existing OMP profiles with --profiles all or --profiles NAME[,NAME].");
	const includeDefault = request.flags.has("--include-default") || (selected === undefined && namedProfiles.length === 0);
	const selectedSet = new Set(selectedNames);
	const profiles = allProfiles.filter(profile => profile.name === "default" ? includeDefault : selectedSet.has(profile.name));
	if (!profiles.length) return refusal("INVALID_PROFILES", "No OMP profiles were selected", "Select named profiles with --profiles all or --profiles NAME[,NAME], or pass --include-default for the default profile.");
	const omp = resolveOmpIdentity(process.env).launcher;
	if (!omp || !isAbsolute(omp)) return refusal("OMP_UNAVAILABLE", "The OMP launcher is unavailable", "Install OMP or provide the canonical launcher; no profile was changed.");
	try {
		const metadata = pluginPackageMetadata(store);
		const reportPath = request.flags.get("--regex-budget-report");
		let reportOutput: string | undefined, regexBudget: RegexBudgetSelection | undefined;
		if (reportPath !== undefined) {
			if (typeof reportPath !== "string" || !isAbsolute(reportPath) || resolve(reportPath) !== reportPath)
				return refusal("INVALID_REGEX_BUDGET_REPORT", "Regex-budget report path must be absolute and canonical", "Pass the captured scripts/regex-budget.ts output file as an absolute path.");
			reportOutput = readFileSync(reportPath, "utf8");
			regexBudget = analyzeRegexBudgetOutput(reportOutput);
		}
		const runner = createPluginRunner(omp, home, allProfiles, store, metadata.hash);
		const snapshots = new Map(profiles.map(profile => [profile.name, runner.snapshot(profile.name)]));
		const plan = planPlugin(store, profiles, snapshots, {
			store_version: metadata.version,
			package_hash: metadata.hash,
			available_rules: metadata.rules,
			...(regexBudget ? { regex_budget: regexBudget } : {}),
		});
		const blocked = plan.skipped.length > 0 || plan.steps.some(step => step.refusal_reason !== undefined);
		const data = {
			overall: blocked ? "FAIL" : "UNVERIFIED",
			action: "PLAN",
			store,
			package_hash: metadata.hash,
			regex_budget: regexBudget ?? null,
			steps: plan.steps,
			skipped: plan.skipped,
			receipt_id: null as string | null,
		};
		if (!request.flags.has("--apply")) return { code: blocked ? 1 : 0, data, verification: "UNVERIFIED" };
		const receipt = applyPlugin(plan, runner, stateRoot, reportOutput);
		const failed = receipt.rows.some(row => row.status !== "APPLIED" && row.status !== "UNCHANGED");
		return {
			code: failed ? 1 : 0,
			data: { ...data, action: failed ? "PARTIAL" : "APPLIED", receipt_id: receipt.id, rows: receipt.rows },
			verification: "UNVERIFIED",
		};
	} catch (error) {
		return refusal("PLUGIN_APPLY_FAILED", error instanceof Error ? error.message : String(error), "Inspect the profile plan and receipt; no unverified rollback was attempted.");
	}
}

registerCommandHandler("apply plugin", pluginCommand);

function migrateCommand(request: ParsedCommand): CliResult {
	const root = kitIdentity().release.root, home = process.env.HOME;
	if (!root || !home || !isAbsolute(home))
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run the compiled kit release with an absolute HOME; no rule file was changed.",
		}], verification: "UNVERIFIED" };
	const xdgState = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	if (!isAbsolute(xdgState) || resolve(xdgState) !== xdgState)
		return refusal("INVALID_STATE_ROOT", "Private state root must be absolute and canonical", "Set an absolute XDG_STATE_HOME or leave it unset.");
	try {
		const plan = planMigration({ root, home, stateRoot: join(xdgState, "omp-kit") });
		const data = { overall: "UNVERIFIED", action: "PLAN", rows: plan.rows, pluginRules: plan.pluginRules,
			pluginAbsent: plan.pluginAbsent, removable: plan.removable, keptCount: plan.kept, receipt_id: null as string | null };
		if (!request.flags.has("--apply")) return { code: 0, data, verification: "UNVERIFIED" };
		if (plan.pluginAbsent) return { code: 2, data, errors: [{
			code: "PLUGIN_ABSENT", message: "No installed plugin serves kit rules; removing legacy copies would orphan them",
			remediation: "Install the kit plugin first, then re-run migrate --apply --yes; nothing was changed.",
		}], verification: "UNVERIFIED" };
		planMigrationMutation(plan, { root, home, stateRoot: join(xdgState, "omp-kit") });
		const result = applyMigration(plan, { root, home, stateRoot: join(xdgState, "omp-kit") }, { confirmed: true });
		return { code: 0, data: { ...data, action: "APPLIED", receipt_id: result.receiptId, kept: result.kept,
			backup_dir: result.backupDir, removed: result.removed, verified: result.verified }, verification: "UNVERIFIED" };
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		if (code === "OMP_UNAVAILABLE") return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "OMP_UNAVAILABLE", message: "OMP is not resolvable, so plugin sources cannot be read",
			remediation: "Install OMP and re-run; no rule file was changed.",
		}], verification: "UNVERIFIED" };
		if (code === "PLUGIN_ABSENT") return { code: 2, data: { overall: "UNVERIFIED" }, errors: [{
			code: "PLUGIN_ABSENT", message: "No installed plugin serves kit rules; removing legacy copies would orphan them",
			remediation: "Install the kit plugin first, then re-run migrate --apply --yes; nothing was changed.",
		}], verification: "UNVERIFIED" };
		if (code === "MIGRATE_VERIFY_FAILED") return { code: 1, data: { overall: "UNVERIFIED" }, errors: [{
			code: "MIGRATE_VERIFY_FAILED", message: "Post-apply source check failed; backup copies were kept",
			remediation: "Inspect the backup dir and ttsr list output; restore from backup or undo the receipt.",
		}], verification: "UNVERIFIED" };
		const safe = ["SOURCE_INVALID", "STATE_UNSAFE", "UNSAFE_PATH", "FRESH_PLAN", "INVALID_PLAN",
			"PLUGIN_LIST_FAILED", "RULES_FAILED", "INSUFFICIENT_SPACE", "LOCK_BUSY", "PENDING_RECOVERY", "MUTATION_FAILED"];
		return refusal(safe.includes(code) ? code : "MIGRATE_FAILED",
			"Rule migration refused without claiming a completed change",
			"Inspect the plugin install and exact rule bytes, then replan.");
	}
}

registerCommandHandler("migrate", migrateCommand);

async function projectAddCommand(request: ParsedCommand): Promise<CliResult> {
	const home = process.env.HOME;
	if (!home || !isAbsolute(home) || resolve(home) !== home) {
		return refusal("PROJECT_HOME_UNAVAILABLE", "A canonical absolute HOME is required", "Set HOME to an absolute path with no symlinks.");
	}
	try {
		const undoId = request.flags.get("--undo");
		if (typeof undoId === "string") {
			if (!request.flags.has("--yes")) {
				return refusal("PROJECT_UNDO_UNCONFIRMED", "Undo needs explicit confirmation", "Re-run with --yes to restore every store byte-identically and close the created seats.");
			}
			const undone = await undoProjectAdd({ receiptId: undoId, env: process.env });
			if (!undone.ok) {
				return { code: 2, data: { overall: "FAIL", scope: "project", action: "UNDO" }, errors: [{ code: undone.code, message: undone.detail, remediation: undone.remediation }], verification: "UNVERIFIED" };
			}
			return { code: 0, data: { overall: "OK", scope: "project", action: "UNDONE", session: undone.undone.session, files: undone.undone.files, panes: undone.undone.panes, agents: undone.undone.agents }, verification: "UNVERIFIED" };
		}
		const repo = request.argument;
		if (!repo) return refusal("PROJECT_REPO_MISSING", "A repo path is required", "Pass project add REPO --session NAME.");
		const session = request.flags.get("--session");
		if (typeof session !== "string" || session.trim() === "") {
			return refusal("PROJECT_SESSION_MISSING", "A --session NAME is required", "Pass --session like skillgrowth.");
		}
		const workersRaw = request.flags.get("--workers");
		const workers = workersRaw === undefined ? 1 : Number(workersRaw);
		if (!Number.isSafeInteger(workers)) {
			return refusal("PROJECT_WORKERS_INVALID", "workers must be an integer 0..16", "Pass --workers N with 0 to 16 worker seats beside the director.");
		}
		const profile = request.flags.get("--profile");
		const model = request.flags.get("--model");
		const mission = request.flags.get("--mission");
		const goal = request.flags.get("--goal");
		const orientation = request.flags.get("--orientation");
		const input = {
			repo, cwd: process.cwd(), session: session.trim(), workers, profile: typeof profile === "string" ? profile : "default",
			...(model === undefined ? {} : { model }), ...(mission === undefined ? {} : { mission }),
			...(goal === undefined ? {} : { goal }), ...(orientation === undefined ? {} : { orientation }), env: process.env,
		};
		if (!request.flags.has("--apply")) {
			const planned = planProjectAdd(input);
			if (!planned.ok) {
				return { code: 2, data: { overall: "FAIL", scope: "project", action: "PLAN" }, errors: [{ code: planned.code, message: planned.detail, remediation: planned.remediation }], verification: "UNVERIFIED" };
			}
			return { code: 0, data: { overall: "UNVERIFIED", scope: "project", action: "PLAN", session: planned.plan.session, repo: planned.plan.repo, seats: planned.plan.seats, stores: planned.plan.stores, turnOn: planned.plan.turnOn, deliveries: planned.plan.deliveries }, verification: "UNVERIFIED" };
		}
		const applied = await applyProjectAdd(input);
		if (!applied.ok) {
			return { code: applied.receiptId === undefined ? 2 : 1, data: { overall: "FAIL", scope: "project", action: "APPLY", ...(applied.receiptId === undefined ? {} : { receipt_id: applied.receiptId }), ...(applied.partial === true ? { state: "PARTIAL" } : {}) }, errors: [{ code: applied.code, message: applied.detail, remediation: applied.remediation }], verification: "UNVERIFIED" };
		}
		return { code: 0, data: { overall: "OK", scope: "project", action: "APPLIED", session: applied.result.session, agents: applied.result.agents, receipt_id: applied.result.receiptId, census: applied.result.census }, verification: "UNVERIFIED" };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const code = /^[A-Z][A-Z_0-9]+$/.test(message) ? message : "PROJECT_FAILED";
		return refusal(code, `project add failed: ${message.slice(0, 300)}`, "Inspect the named store or seat host; a PARTIAL run leaves a receipt for project add --undo RECEIPT --yes.");
	}
}

async function projectStatusOneCommand(session: string): Promise<CliResult> {
	const result = await projectStatus({ session, env: process.env });
	if (!result.ok) return { code: 2, data: { overall: "UNKNOWN", scope: "project", action: "STATUS" },
		errors: [{ code: result.code, message: result.detail, remediation: result.remediation }], verification: "UNVERIFIED" };
	const status = result.status, named = status.seats.filter(seat => seat.named).length;
	const complete = status.coverage.state === "OBSERVED";
	return { code: complete ? 0 : 1, data: { overall: complete ? "OBSERVED" : "UNKNOWN", scope: "project", action: "STATUS",
		session: status.session, repo: status.repo, panesRecorded: status.panesRecorded, seats: status.seats, beads: status.beads, sources: status.sources,
		coverage: status.coverage, last_commit: status.lastCommit, goal: status.goal, census: { named: `${named}/${status.seats.length}` }, observation_only: true }, verification: "UNVERIFIED" };
}

async function projectStatusAllCommand(): Promise<CliResult> {
	const result = await projectStatusAll({ env: process.env });
	if (!result.ok) return { code: 2, data: { overall: "UNKNOWN", scope: "project", action: "STATUS" },
		errors: [{ code: result.code, message: result.detail, remediation: result.remediation }], verification: "UNVERIFIED" };
	return { code: result.complete ? 0 : 1, data: { overall: result.complete ? "OBSERVED" : "UNKNOWN", scope: "project", action: "STATUS",
		expected: result.expected, observed: result.observed, sessions: result.sessions, sources: result.sources, goal: result.goal, observation_only: true }, verification: "UNVERIFIED" };
}

async function projectStatusCommand(request: ParsedCommand): Promise<CliResult> {
	const home = process.env.HOME;
	if (!home || !isAbsolute(home) || resolve(home) !== home) {
		return refusal("PROJECT_HOME_UNAVAILABLE", "A canonical absolute HOME is required", "Set HOME to an absolute path with no symlinks.");
	}
	const session = request.argument;
	const all = request.flags.has("--all");
	if (session && all) return refusal("PROJECT_STATUS_AMBIGUOUS", "Choose a session or --all, not both", "Remove the session name or --all.");
	try {
		if (all) return await projectStatusAllCommand();
		if (!session) return refusal("PROJECT_SESSION_MISSING", "A session name or --all is required", "Pass project status SESSION or project status --all.");
		return await projectStatusOneCommand(session);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const code = /^[A-Z][A-Z_0-9]+$/.test(message) ? message : "PROJECT_FAILED";
		return refusal(code, `project status failed: ${message.slice(0, 300)}`, "Inspect the fleet-watch config and seat host.");
	}
}

async function projectGoalCommand(request: ParsedCommand): Promise<CliResult> {
	const home = process.env.HOME;
	if (!home || !isAbsolute(home) || resolve(home) !== home) {
		return refusal("PROJECT_HOME_UNAVAILABLE", "A canonical absolute HOME is required", "Set HOME to an absolute path with no symlinks.");
	}
	try {
		const session = request.argument;
		if (!session) return refusal("PROJECT_SESSION_MISSING", "A session name is required", "Pass project goal SESSION --set TEXT.");
		const set = request.flags.get("--set");
		const fromFile = request.flags.get("--from-file");
		const planPath = request.flags.get("--plan-path");
		const mission = request.flags.get("--mission");
		const trackerRoot = request.flags.get("--tracker-root");
		const receiptSha256 = request.flags.get("--admission-receipt");
		let planAdmission;
		if ([planPath, mission, trackerRoot, receiptSha256].some(flag => flag !== undefined)) {
			if ((set === undefined && fromFile === undefined) || request.flags.has("--pause") || request.flags.has("--drop"))
				return refusal("PLAN_ADMISSION_MODE_INVALID", "Only goal replacement accepts a plan binding.", "Remove the admission flags or use --set / --from-file.");
			if (typeof receiptSha256 !== "string" || !/^[0-9a-f]{64}$/.test(receiptSha256))
				return refusal("PLAN_ADMISSION_RECEIPT_REQUIRED", "Plan-bound replacement requires the approved SHA-256; zero sends.",
					"Run planning convert --admit, obtain approval for that binding, and pass --admission-receipt SHA256.");
			if (typeof planPath !== "string" || !planPath.trim() || typeof mission !== "string" || !mission.trim()
				|| typeof trackerRoot !== "string" || !trackerRoot.trim())
				return refusal("PLAN_ADMISSION_INPUT_REQUIRED", "A receipt must be checked against its plan, mission and tracker.",
					"Pass --plan-path PATH --mission M --tracker-root DIR.");
			planAdmission = { planPath, mission, trackerRoot, receiptSha256 };
		}
		const goal = { session: session.trim(), set: typeof set === "string" ? set : undefined, fromFile: typeof fromFile === "string" ? fromFile : undefined,
			pause: request.flags.has("--pause"), drop: request.flags.has("--drop"), ...(planAdmission === undefined ? {} : { planAdmission }), env: process.env };
		if (!request.flags.has("--apply")) {
			const planned = await planProjectGoal(goal);
			if (!planned.ok) {
				return { code: 2, data: { overall: "FAIL", scope: "project", action: "PLAN" }, errors: [{ code: planned.code, message: planned.detail, remediation: planned.remediation }], verification: "UNVERIFIED" };
			}
			return { code: 0, data: { overall: "UNVERIFIED", scope: "project", action: "PLAN", session: planned.plan.session, seat: planned.plan.seat, current_goal: planned.plan.currentGoal, new_goal: planned.plan.newGoal, deliveries: planned.plan.deliveries, gate: planned.plan.gate, admission: planned.plan.admission }, verification: "UNVERIFIED" };
		}
		const applied = await applyProjectGoal(goal);
		if (!applied.ok) {
			return { code: applied.partial === true ? 1 : 2, data: { overall: "FAIL", scope: "project", action: "APPLY" }, errors: [{ code: applied.code, message: applied.detail, remediation: applied.remediation }], verification: "UNVERIFIED" };
		}
		return { code: 0, data: { overall: "OK", scope: "project", action: applied.result.status, session: applied.result.session, seat: applied.result.seat, previous_goal: applied.result.previousGoal, goal_id: applied.result.goalId, admission: applied.result.admission }, verification: "UNVERIFIED" };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const code = /^[A-Z][A-Z_0-9]+$/.test(message) ? message : "PROJECT_FAILED";
		return refusal(code, `project goal failed: ${message.slice(0, 300)}`, "Inspect the fleet-watch config and seat host; the goal was not changed.");
	}
}

registerCommandHandler("project add", projectAddCommand);
registerCommandHandler("project status", projectStatusCommand);
registerCommandHandler("project goal", projectGoalCommand);

function extensionCommand(request: ParsedCommand): CliResult {
	const root = kitIdentity().release.root, home = process.env.HOME;
	if (!root || !home || !isAbsolute(home))
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run the compiled kit release with an absolute HOME; no extension or profile was changed.",
		}], verification: "UNVERIFIED" };
	const xdgState = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	if (!isAbsolute(xdgState) || resolve(xdgState) !== xdgState)
		return refusal("INVALID_STATE_ROOT", "Private state root must be absolute and canonical", "Set an absolute XDG_STATE_HOME or leave it unset.");
	const selected = request.flags.get("--profiles");
	let profiles: "all" | string[] = "all";
	if (typeof selected === "string" && selected !== "all") {
		profiles = selected.split(",");
		if (profiles.some(name => !matchesBounded(name, 128, /^[a-z0-9][a-z0-9._-]{0,63}$/) || name.endsWith(".") || name === "default") ||
			new Set(profiles).size !== profiles.length)
			return refusal("INVALID_PROFILES", "Profile selection must name distinct existing named profiles",
				"Use --profiles all, --profiles NAME[,NAME], or --include-default for the default profile.");
	}
	const stateRoot = join(xdgState, "omp-kit");
	try {
		const plan = planExtensions({ root, home, stateRoot, project: process.cwd(), profiles,
			includeDefault: request.flags.has("--include-default"), fleet: request.flags.has("--fleet"), ...(typeof request.flags.get("--only") === "string" ? { only: (request.flags.get("--only") as string).split(",") } : {}) });
		const steps = plan.steps.map(step => ({ kind: step.kind, ...(step.profile ? { profile: step.profile } : {}) }));
		const guard = plan.guard;
		if (!request.flags.has("--apply"))
			return { code: guard.status === "FAIL" ? 1 : 0,
				data: { overall: guard.status === "FAIL" ? "FAIL" : "UNVERIFIED", action: "PLAN", guard,
					steps, skipped_profiles: plan.skippedProfiles, skipped_reasons: plan.skippedReasons, already_listed_profiles: plan.alreadyListedProfiles,
					extensions: plan.extensions, receipt_id: null }, verification: "UNVERIFIED" };
		const applied = applyExtensions(plan);
		return { code: guard.status === "FAIL" ? 1 : 0,
			data: { overall: guard.status === "FAIL" ? "FAIL" : "UNVERIFIED", action: applied.receiptId ? "APPLIED" : "NO_CHANGE",
				guard, steps, skipped_profiles: plan.skippedProfiles, skipped_reasons: plan.skippedReasons, already_listed_profiles: plan.alreadyListedProfiles,
				extensions: plan.extensions, receipt_id: applied.receiptId }, verification: "UNVERIFIED" };
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		if (["PENDING_RECOVERY", "MUTATION_FAILED"].includes(code)) {
			let pending: PendingInspection[] = [];
			try { pending = inspectPendingExtensions(stateRoot); } catch { /* Unsafe state cannot be described as recovered. */ }
			return { code: 1, data: { overall: "UNVERIFIED", pending },
				errors: [{ code: "PARTIAL_APPLY", message: "Extension apply may have left a durable pending receipt",
					remediation: "Inspect pending receipts and verify postimages before a new apply; no rollback is implied." }],
				verification: "UNVERIFIED" };
		}
		const safe = ["UNMANAGED_EXTENSION_COLLISION", "MISSING_PROFILE", "UNRECOGNIZED_PROFILE",
			"UNRECOGNIZED_PROFILE_CONFIG", "INVALID_EXTENSION_POLICY", "MISSING_EXTENSION_INPUT",
			"UNSAFE_PATH", "UNSAFE_PROJECT", "FRESH_PLAN", "INVALID_PLAN", "STATE_UNSAFE", "LOCK_BUSY"];
		return refusal(code.startsWith("INVALID_EXTENSION_SELECTION") ? "INVALID_EXTENSION_SELECTION" : safe.includes(code) ? code : "EXTENSION_PLAN_FAILED",
			code.startsWith("INVALID_EXTENSION_SELECTION") ? code.slice("INVALID_EXTENSION_SELECTION".length).replace(/^: */, "") || "Extension selection is invalid" : "Extension plan or apply refused without claiming a completed mutation",
			code.startsWith("INVALID_EXTENSION_SELECTION") ? "Pass --only NAME[,NAME] using names from the selected policy." : "Inspect the selected profile, extension destination, and private pending receipts, then replan.");
	}
}

registerCommandHandler("apply extensions", extensionCommand);

const MCP_SELECTION_FLAGS = "--from claude|cursor|codex|project|ABS_PATH --servers NAME[,NAME]|all --profiles all|NAME[,NAME], then --plan, or --apply --yes";

/** A walk-through needs a real terminal on every stream and no machine-output mode; edit mode is never interactive. */
function interactiveMcpApply(request: ParsedCommand): boolean {
	return !request.json && !request.robot && !request.flags.has("--servers") && !request.flags.has("--profiles") &&
		!request.flags.has("--env-command") && !request.flags.has("--enable") && !request.flags.has("--timeout-ms") &&
		!Object.hasOwn(process.env, "CI") && process.env.TERM !== "dumb" && isatty(0) && isatty(1) && isatty(2);
}

function ompMcpSchema(): { schema: unknown; path: string } | null {
	try {
		const path = join(resolveOmpIdentity(process.env).packageRoot, "src", "config", "mcp-schema.json");
		return { schema: JSON.parse(readFileSync(path, "utf8")), path };
	} catch { return null; }
}

function terminalIo(): WizardIo & { close(): void } {
	const lines = createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
	return {
		say: text => { process.stderr.write(`${text}\n`); },
		ask: async question => { process.stderr.write(question); const next = await lines.next(); return next.done ? "" : String(next.value); },
		close: () => { void lines.return?.(); },
	};
}

function mcpPlanText(plan: McpApplyPlan): string {
	const lines = plan.source ? [`source: ${plan.source.id} (${plan.source.path})`, `schema: ${plan.schema.path}`]
		: [`edit: ${[...(plan.edits?.env_commands ?? []).map(edit => `${edit.server} env.${edit.key}=${edit.command}`), ...(plan.edits?.enable ?? []).map(name => `enable ${name}`), ...(plan.edits?.timeouts ?? []).map(edit => `${edit.server} timeout=${edit.ms}`)].join("; ")}`, `schema: ${plan.schema.path}`];
	for (const server of plan.servers) {
		const notes = [server.env_refs.length ? `env refs ${server.env_refs.map(ref => ref.key === ref.var ? ref.key : `${ref.key}<-${ref.var}`).join(",")}` : "",
			server.env_literal.length ? `env literal ${server.env_literal.join(",")}` : "", server.env_unset.length ? `UNSET NOW ${server.env_unset.join(",")}` : "",
			server.override ? `override ${server.override}` : "", server.display.timeout ? `timeout ${String(server.display.timeout)}ms` : ""].filter(Boolean);
		lines.push(`server ${server.name}${notes.length ? `: ${notes.join("; ")}` : ""}`);
	}
	for (const row of plan.profiles) {
		lines.push("", `${row.action.padEnd(9)} ${row.profile}${row.reason ? ` - ${row.reason}` : ""}${row.already_present.length ? ` (already present: ${row.already_present.join(",")})` : ""}${row.conflicts.length ? ` (CONFLICT, left untouched: ${row.conflicts.join(",")})` : ""}`);
		if (row.diff) lines.push(row.diff);
	}
	if (plan.servers.some(server => server.env_unset.length))
		lines.push("", "UNSET NOW: OMP passes an unset env-name reference through as the literal name (config/resolve-config-value.ts); export it where omp runs or in the profile's agent/.env.");
	return lines.join("\n");
}

/** Shared refusal mapping for apply mcp: nothing is claimed written unless a receipt exists. */
function mcpApplyFailure(error: unknown): CliResult {
	if (error instanceof McpApplyError) return { code: 2, data: { overall: "NOT_RUN", findings_detail: error.findings },
		errors: [{ code: error.code, message: error.message, remediation: "Nothing was written. Fix the named server, source, override or edit, then replan." }], verification: "NOT_RUN" };
	const code = error instanceof Error ? error.message : "";
	if (code.startsWith("MISSING_PROFILE") || code === "INVALID_PROFILES" || code === "INVALID_SOURCE")
		return refusal(code.split(":")[0]!, code, `Pass ${MCP_SELECTION_FLAGS}; profiles are enumerated from ~/.omp at run time.`);
	if (["PENDING_RECOVERY", "MUTATION_FAILED"].includes(code))
		return { code: 1, data: { overall: "UNVERIFIED" }, errors: [{ code: "PARTIAL_APPLY", message: "MCP apply may have left a durable pending receipt",
			remediation: "Inspect omp-kit audit and the profile files before another apply; no rollback is implied." }], verification: "UNVERIFIED" };
	return refusal(["FRESH_PLAN", "INVALID_PLAN", "STATE_UNSAFE", "LOCK_BUSY", "UNSAFE_PATH"].includes(code) ? code : "MCP_APPLY_FAILED",
		"MCP plan or apply refused without claiming a completed mutation", "Inspect the selected profiles and omp-kit audit, then replan.");
}

/** Edit mode: change servers already in the profiles (env !command values, disabledServers removals); reads no source. */
function applyMcpEdit(request: ParsedCommand, home: string, stateRoot: string): CliResult {
	const flag = (name: string) => { const value = request.flags.get(name); return typeof value === "string" ? value : undefined; };
	for (const name of ["--from", "--servers", "--override", "--env-literal"])
		if (request.flags.has(name)) return refusal("INVALID_FLAG", `${name} belongs to import mode; --env-command, --enable, and --timeout-ms edit servers already in the profiles`,
			"Run an edit as omp-kit apply mcp --profiles NAMES|all [--env-command SERVER:KEY=!CMD]... [--enable NAMES]... [--timeout-ms NAME=N]... --plan, and imports separately.");
	const profileSelection = flag("--profiles");
	if (!profileSelection) return refusal("MCP_SELECTION_REQUIRED", "apply mcp edit mode needs --profiles NAMES|all", "Pass --profiles all|NAME[,NAME], then --plan, or --apply --yes.");
	const schema = ompMcpSchema();
	if (!schema) return refusal("OMP_SCHEMA_UNAVAILABLE", "The installed OMP src/config/mcp-schema.json cannot be read", "Install OMP and put its launcher on PATH; nothing is written without schema validation.");
	const { profiles: allProfiles, skipped } = listOmpProfiles(home);
	try {
		const envCommands = (flag("--env-command") ?? "").split("\n").filter(Boolean).map(parseEnvCommand);
		const enable = (flag("--enable") ?? "").split(",").map(name => name.trim()).filter(Boolean);
		const timeoutRaw = flag("--timeout-ms") ?? (request.flags.has("--from") ? undefined : flag("--startup-timeout-ms"));
		let timeouts = new Map<string, number>();
		if (timeoutRaw !== undefined) {
			if (/^\d+$/.test(timeoutRaw.trim())) throw new McpApplyError("INVALID_TIMEOUT", "Edit mode --timeout-ms needs NAME=N[,NAME=N]; a bare N names no server");
			timeouts = new Map(timeoutRaw.split(",").map(part => {
				const [name, raw] = part.split("=", 2);
				if (!name || raw === undefined || !/^\d{1,9}$/.test(raw) || Number(raw) < 1000)
					throw new McpApplyError("INVALID_TIMEOUT", "--timeout-ms needs NAME=N[,NAME=N] with N >= 1000");
				return [name, Number(raw)] as [string, number];
			}));
		}
		const plan = planMcpEdit({ profiles: selectProfiles(allProfiles, profileSelection), stateRoot, schema: schema.schema, schemaPath: schema.path, envCommands, enable, timeouts });
		const text = mcpPlanText(plan);
		const data = { overall: "UNVERIFIED", action: "PLAN", source: null, servers: [], edits: plan.edits, overrides: [], schema: plan.schema,
			profiles: plan.profiles, skipped_profiles: skipped, receipt_id: null as string | null, text };
		if (!request.flags.has("--apply")) return { code: 0, data, verification: "UNVERIFIED" };
		const applied = applyMcpPlan(plan);
		const touched = [...new Set([...envCommands.map(edit => edit.server), ...enable, ...timeouts.keys()])];
		return { code: 0, data: { ...data, action: applied.receiptId ? "APPLIED" : "NO_CHANGE", receipt_id: applied.receiptId,
			text: `${text}\n\n${applied.receiptId ? `APPLIED receipt ${applied.receiptId}; undo with: omp-kit undo ${applied.receiptId} --yes` : "NO_CHANGE"}` },
			commands: applied.receiptId ? [`omp-kit undo ${applied.receiptId} --yes`, `omp-kit test --mcp --profiles ${profileSelection} --servers ${touched.join(",")}`] : [],
			verification: "UNVERIFIED" };
	} catch (error) { return mcpApplyFailure(error); }
}

async function applyMcpCommand(request: ParsedCommand): Promise<CliResult> {
	const home = process.env.HOME, stateRoot = receiptStateRoot();
	if (!home || !isAbsolute(home) || !stateRoot)
		return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and private state root are required", "Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset; no profile was read.");
	if (request.flags.has("--env-command") || request.flags.has("--enable") || request.flags.has("--timeout-ms")
		|| (request.flags.has("--startup-timeout-ms") && !request.flags.has("--from"))) return applyMcpEdit(request, home, stateRoot);
	const interactive = interactiveMcpApply(request);
	const flag = (name: string) => { const value = request.flags.get(name); return typeof value === "string" ? value : undefined; };
	if (!interactive && (!flag("--servers") || !flag("--profiles") || !flag("--from")))
		return refusal("MCP_SELECTION_REQUIRED", "apply mcp without a terminal needs an explicit source, server and profile selection",
			`Pass ${MCP_SELECTION_FLAGS}. On a terminal, omit --servers and --profiles to be walked through it.`);
	const schema = ompMcpSchema();
	if (!schema) return refusal("OMP_SCHEMA_UNAVAILABLE", "The installed OMP src/config/mcp-schema.json cannot be read", "Install OMP and put its launcher on PATH; nothing is written without schema validation.");
	const { profiles: allProfiles, skipped } = listOmpProfiles(home);
	let from = flag("--from"), serverSelection = flag("--servers"), profileSelection = flag("--profiles");
	const io = interactive ? terminalIo() : null;
	try {
		if (io) {
			const sources = discoverSources(home, process.cwd());
			const chosen = await chooseMcpSelection(io, { from, profiles: allProfiles.map(profile => profile.name),
				sources: (from && !sources.some(source => source.id === from) ? [readSource(from, home, process.cwd())] : sources).map(source => ({ id: source.id, servers: source.servers.map(server => server.name) })) });
			if (!chosen) return refusal("MCP_SELECTION_CANCELLED", "No complete selection was made; nothing was written", `Run again, or pass ${MCP_SELECTION_FLAGS}.`);
			({ from } = chosen);
			serverSelection = chosen.servers.join(",");
			profileSelection = chosen.profiles.join(",");
		}
		const source = readSource(from!, home, process.cwd());
		if (source.status !== "PRESENT") return refusal("SOURCE_UNAVAILABLE", `MCP source ${source.id} is ${source.status}: ${source.path}`, "Pick a present, parseable source with omp-kit doctor --scope mcp --sources.");
		const overrides = (flag("--override") ?? "").split("\n").filter(Boolean).map(readOverride);
		const servers = serverSelection === "all" ? source.servers.map(server => server.name) : serverSelection!.split(",").map(name => name.trim()).filter(Boolean);
		const timeoutFlag = flag("--startup-timeout-ms");
		const plan = planMcpApply({ source, servers, profiles: selectProfiles(allProfiles, profileSelection!), stateRoot, schema: schema.schema, schemaPath: schema.path,
			overrides, envLiteral: new Set((flag("--env-literal") ?? "").split(",").map(name => name.trim()).filter(Boolean)),
			...(timeoutFlag ? { timeouts: parseTimeouts(timeoutFlag, servers) } : {}) });
		const text = mcpPlanText(plan);
		const data = { overall: "UNVERIFIED", action: "PLAN", source: plan.source, servers: plan.servers, overrides: plan.overrides, schema: plan.schema,
			profiles: plan.profiles, skipped_profiles: skipped, receipt_id: null as string | null, text };
		let applying = request.flags.has("--apply");
		if (io) {
			io.say(text);
			if (request.flags.has("--plan")) return { code: 0, data, verification: "UNVERIFIED" };
			if (!plan.mutation) return { code: 0, data: { ...data, action: "NO_CHANGE" }, verification: "UNVERIFIED" };
			applying = (await io.ask("Apply this plan to the listed profiles? Type CONFIRM to proceed: ")).trim() === "CONFIRM";
			if (!applying) return refusal("CONSENT_REQUIRED", "apply mcp was not confirmed; nothing was written", "Review the plan, then type CONFIRM, or pass --apply --yes.");
		}
		if (!applying) return { code: 0, data, verification: "UNVERIFIED" };
		const applied = applyMcpPlan(plan);
		return { code: 0, data: { ...data, action: applied.receiptId ? "APPLIED" : "NO_CHANGE", receipt_id: applied.receiptId,
			text: `${text}\n\n${applied.receiptId ? `APPLIED receipt ${applied.receiptId}; undo with: omp-kit undo ${applied.receiptId} --yes` : "NO_CHANGE"}` },
			commands: applied.receiptId ? [`omp-kit undo ${applied.receiptId} --yes`, `omp-kit test --mcp --profiles ${profileSelection} --servers ${servers.join(",")}`] : [],
			verification: "UNVERIFIED" };
	} catch (error) { return mcpApplyFailure(error); } finally { io?.close(); }
}

registerCommandHandler("apply mcp", applyMcpCommand);
registerCommandHandler("activation opt-out", activationOptOutCommand);

function mcpSourcesInventory(): CliResult {
	const home = process.env.HOME;
	if (!home || !isAbsolute(home)) return refusal("INVENTORY_UNAVAILABLE", "An absolute HOME is required", "Run with an absolute HOME; no MCP config was read.");
	const report = inspectMcpSources(home, process.cwd());
	const servers = Object.keys(report.matrix).length;
	const action = "Import with omp-kit apply mcp --from SOURCE --servers NAMES --profiles all --plan, then prove with omp-kit test --mcp --profiles all --servers NAMES.";
	const finding: Finding = { component: "mcp_sources", status: "UNVERIFIED", reason: `Read-only: ${servers} MCP servers across ${report.sources.filter(source => source.status === "PRESENT").length} harness configs, ${report.profiles.length} OMP profiles; nothing started`,
		recommended_action: action };
	const kit = kitIdentity(), omp = ompIdentity();
	return { code: 0, data: { overall: "UNVERIFIED", kit: { version: kit.version, release: { identity: kit.release.identity }, data_paths: {}, platform: kit.platform },
		omp: { status: omp.status, location: null, version: omp.version }, findings: [finding],
		evidence: { effective_profile: "NOT_RUN", installed_rules: "NOT_RUN", matcher: "NOT_RUN" }, recommended_actions: [action], mcp_sources: report },
		verification: "UNVERIFIED" };
}

async function mcpTestCommand(request: ParsedCommand): Promise<CliResult> {
	for (const flag of ["--full", "--record", "--capabilities", "--rules", "--cases", "--live-fixture", "--project", "--integrations", "--profile", "--plan", "--out", "--metamorphic", "--mutants", "--repeat"])
		if (request.flags.has(flag)) return refusal("INVALID_FLAG", `test --mcp cannot be combined with ${flag}`, "Run omp-kit test --mcp --profiles all|NAME[,NAME] [--servers NAMES] [--call SERVER:TOOL:JSON --expect SERVER:REGEX]...");
	const home = process.env.HOME, stateRoot = receiptStateRoot();
	const selection = request.flags.get("--profiles");
	if (typeof selection !== "string") return refusal("PROFILE_REQUIRED", "test --mcp needs --profiles all|NAME[,NAME]", "Name the profiles to prove; nothing was started.");
	if (!home || !isAbsolute(home) || !stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and private state root are required", "Set an absolute HOME; nothing was started.");
	const timeoutRaw = request.flags.get("--startup-timeout-ms");
	const startupTimeoutMs = typeof timeoutRaw === "string" ? Number(timeoutRaw) : 180_000;
	if (!Number.isInteger(startupTimeoutMs) || startupTimeoutMs < 1000 || startupTimeoutMs > 3_600_000)
		return refusal("INVALID_TIMEOUT", "--startup-timeout-ms needs an integer from 1000 to 3600000", "Pass milliseconds, e.g. --startup-timeout-ms 180000.");
	const callTimeoutRaw = request.flags.get("--call-timeout-ms");
	const callTimeoutMs = typeof callTimeoutRaw === "string" ? Number(callTimeoutRaw) : 120_000;
	if (!Number.isInteger(callTimeoutMs) || callTimeoutMs < 1000 || callTimeoutMs > 3_600_000)
		return refusal("INVALID_TIMEOUT", "--call-timeout-ms needs an integer from 1000 to 3600000", "Pass milliseconds, e.g. --call-timeout-ms 200000.");
	let launcher: string;
	try { launcher = resolveOmpIdentity(process.env).launcher; }
	catch { return refusal("OMP_UNAVAILABLE", "No validated OMP launcher on PATH", "Install OMP and put omp on PATH; nothing was started."); }
	let calls: McpCallSpec[], profiles: OmpProfileDir[], expects: { server: string; pattern: string }[];
	try {
		calls = String(request.flags.get("--call") ?? "").split("\n").filter(Boolean).map(parseCallSpec);
		expects = String(request.flags.get("--expect") ?? "").split("\n").filter(Boolean).map(parseExpectSpec);
		profiles = selectProfiles(listOmpProfiles(home).profiles, selection);
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		return refusal(code.split(":")[0] || "INVALID_SELECTION", code, "Use --call SERVER:TOOL:{\"arg\":1}, --expect SERVER:REGEX and --profiles all|NAME[,NAME]; nothing was started.");
	}
	const serverRaw = request.flags.get("--servers");
	const servers = typeof serverRaw === "string" && serverRaw !== "all" ? serverRaw.split(",").map(name => name.trim()).filter(Boolean) : undefined;
	if (calls.some((call, index) => calls.findIndex(other => other.server === call.server) !== index))
		return refusal("INVALID_CALL", "At most one --call per server", "Pass one --call SERVER:TOOL:JSON per server.");
	for (const [index, expect] of expects.entries()) {
		const call = calls.find(item => item.server === expect.server);
		if (!call || expects.findIndex(other => other.server === expect.server) !== index)
			return refusal("INVALID_EXPECT", `--expect ${expect.server} needs exactly one --call for that server and at most one --expect`, "Pass --call SERVER:TOOL:JSON and one --expect SERVER:REGEX per server; nothing was started.");
		call.expect = expect.pattern;
	}
	const workDir = ownedTmp("omp-kit-mcp-test").path;
	let rows;
	try { rows = await probeMcpProfiles({ ompPath: launcher, profiles, ...(servers ? { servers } : {}), calls, startupTimeoutMs, callTimeoutMs, workDir }); }
	finally { rmSync(workDir, { recursive: true, force: true }); }
	const pass = rows.length > 0 && rows.every(row => row.status === "PASS");
	const receiptId = `mcp-test-${new Date().toISOString().replace(/[:.]/g, "")}-${process.pid}`;
	const report = { schema_version: 1, receipt_id: receiptId, recorded_at: new Date().toISOString(), startup_timeout_ms: startupTimeoutMs, call_timeout_ms: callTimeoutMs,
		method: "fresh omp --mode rpc per profile on a private mirror of its agent config; env references and !command values checked; /mcp test per server; one mock-model tool call per --call, judged by --expect and an error-text check",
		claim_limit: "CALLABLE means the server answered one call through OMP with no error-shaped text and the answer matched --expect; it does not prove the answer is right beyond that pattern", profiles: rows };
	ensureMutationStateRoot(stateRoot);
	mkdirSync(join(stateRoot, "mcp-tests"), { recursive: true, mode: 0o700 });
	writePrivate(join(stateRoot, "mcp-tests", `${receiptId}.json`), `${JSON.stringify(report, null, 2)}\n`);
	const text = [`overall: ${pass ? "PASS" : "FAIL"}  receipt: ${receiptId}`, ...rows.flatMap(row => [
		`${row.status.padEnd(5)} ${row.profile}${row.ready_ms !== null ? ` (ready ${row.ready_ms} ms)` : ""}${row.detail ? ` - ${row.detail}` : ""}`,
		...row.servers.map(server => `  ${server.status.padEnd(17)} ${server.server}${server.tools !== null ? ` tools=${server.tools}` : ""}${server.connect_ms !== null ? ` connect=${server.connect_ms}ms` : ""}${server.call ? ` call=${server.call.tool} ${server.call.ms ?? "?"}ms: ${server.call.result_excerpt.slice(0, 80)}` : ""}${server.status === "CALLABLE" ? "" : ` - ${server.detail}`}`),
	]), "", report.claim_limit].join("\n");
	return { code: pass ? 0 : 1, data: { overall: pass ? "PASS" : "FAIL", mcp: { ...report, profiles: rows }, text }, verification: "PERFORMED" };
}

function policyCommand(request: ParsedCommand): CliResult {
	const root = kitIdentity().release.root, home = process.env.HOME, stateRoot = receiptStateRoot();
	if (!root || !home || !isAbsolute(home))
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run from an intact compiled release with an absolute HOME; no policy was changed.",
		}], verification: "UNVERIFIED" };
	if (!stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
		"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset.");
	const selected = request.flags.get("--profiles");
	const profiles: "all" | string[] | undefined = typeof selected === "string" ? selected === "all" ? "all" : selected.split(",") : undefined;
	if (profiles !== undefined && profiles !== "all" && (profiles.some(name => !matchesBounded(name, 128, /^[a-z0-9][a-z0-9._-]{0,63}$/) || name.endsWith(".") || name === "default") ||
		new Set(profiles).size !== profiles.length))
		return refusal("INVALID_PROFILES", "Profile selection must name distinct existing named profiles",
			"Use --profiles all, --profiles NAME[,NAME], or --include-default for the default profile.");
	try {
		const plan = planPolicy({ root, home, stateRoot, project: process.cwd(), profileConfigHome: process.env.XDG_CONFIG_HOME, ...(profiles === undefined ? {} : { profiles }), includeDefault: request.flags.has("--include-default") });
		const data = { overall: plan.blockedProfiles.length ? "FAIL" : "UNVERIFIED", action: "PLAN", profiles: plan.profiles,
			steps: plan.steps.map(step => ({ profile: step.profile, path: step.path, key: "ttsr." + step.key, command: step.command })),
			blocked_profiles: plan.blockedProfiles, backup_id: null as string | null, receipt_id: null as string | null };
		if (plan.blockedProfiles.length) return { code: 2, data, errors: [{
			code: "DISABLED_RULE_REFUSED", message: "Selected profiles contain disabled names that policy would re-enable",
			remediation: "Keep disabled names unchanged; generic --yes cannot authorize a re-enable.",
		}], verification: "UNVERIFIED" };
		if (!request.flags.has("--apply")) return { code: 0, data, verification: "UNVERIFIED" };
		const result = applyPolicyPlan(plan, { confirmed: true });
		return { code: 0, data: { ...data, action: result.status, backup_id: result.backupId, receipt_id: result.backupId },
			verification: "UNVERIFIED" };
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		const code = message.split(":")[0] ?? "";
		if (code === "PROFILE_LIST_UNVERIFIED") return refusal(code, "Optional TTSR profile list is invalid or unsafe",
			"Fix XDG_CONFIG_HOME/omp-kit/ttsr-profiles.json (default: $HOME/.config/omp-kit/ttsr-profiles.json), or pass explicit --profiles.");
		if (code === "UNVERIFIED_PROFILE") {
			const detail = message.startsWith(`${code}:`) ? message.slice(code.length + 1).trim().slice(0, 200) : "";
			const [rawName, rawIssue] = detail.split(",");
			const name = (rawName ?? "").trim(), issue = (rawIssue ?? "").trim();
			const command = name && name !== "default" ? `omp --profile ${name} config get ttsr.enabled --json` : "omp config get ttsr.enabled --json";
			const who = name ? `"${name}"${issue ? ` (${issue})` : ""}` : "the selected profile";
			return refusal(code, `Native OMP config get could not verify profile ${who}`,
				`Run ${command} to reproduce the native read, fix what it reports, then replan.`);
		}

		if (code === "POLICY_APPLY_PARTIAL") {
			const [, backupId, profile, key] = message.split(":");
			return { code: 1, data: { overall: "UNVERIFIED", action: "PARTIAL", backup_id: backupId ?? null, failed_profile: profile ?? null, failed_key: key ?? null }, errors: [{
				code, message: "Native policy apply did not complete; the original profile config is backed up under backup_id " + (backupId ?? "unknown"),
				remediation: "Inspect the named backup and each native TTSR key; do not retry until readback and profile state are reconciled.",
			}], verification: "UNVERIFIED" };
		}
		if (code === "PENDING_RECOVERY" || code === "MUTATION_FAILED") return { code: 1, data: { overall: "UNVERIFIED" }, errors: [{
				code: "PARTIAL_APPLY", message: "Policy apply may have left a durable pending receipt",
				remediation: "Inspect audit and verify exact postimages before another write; no rollback is implied.",
			}], verification: "UNVERIFIED" };
		const safe = ["SOURCE_INVALID", "STATE_UNSAFE", "UNSAFE_PATH", "UNSAFE_PROJECT",
			"MISSING_PROFILE", "UNRECOGNIZED_PROFILE", "UNRECOGNIZED_PROFILE_CONFIG", "UNRECOGNIZED_DISABLED_RULES",
			"PROFILE_INVENTORY_UNVERIFIED", "UNVERIFIED_PROFILE", "NATIVE_CONFIG_UNAVAILABLE", "NATIVE_CONFIG_RESULT_INVALID", "OMP_CONFIG_UNAVAILABLE", "OMP_IDENTITY_MISMATCH",
			"INVALID_POLICY", "INVALID_PROFILE_SELECTION", "DISABLED_RULE_REFUSED", "FRESH_PLAN", "INVALID_PLAN",
			"INSUFFICIENT_SPACE", "LOCK_BUSY"];
		const fallback = refusal(safe.includes(code) ? code : "POLICY_PLAN_FAILED",
			"Policy plan or apply refused without claiming a completed change",
			"Inspect the declared TTSR policy, selected profile configs and disabled rules, then replan.");
		// "CODE: detail" reports the detail; a bare safe code adds nothing beyond errors[].code,
		// but any other colon-less message (e.g. "omp executable not found on PATH") is itself the cause.
		const coded = message.startsWith(`${code}:`);
		const cause = (coded ? message.slice(code.length + 1) : safe.includes(code) ? "" : message).trim().slice(0, 200);
		if (!cause) return fallback;
		return { ...fallback,
			data: { ...fallback.data, cause_code: code, cause_message: cause },
			errors: fallback.errors?.map(error => ({ ...error, message: coded ? `${code}: ${cause}` : cause })),
		};
	}
}

registerCommandHandler("apply policy", policyCommand);

function repairPlanData(decision: Extract<RepairDecision, { status: "READY" }>) {
	return { overall: "UNVERIFIED", scope: decision.scope, action: "PLAN", changes: decision.changes,
		steps: decision.steps.map(({ action, path, profile, key, command }) => ({
			action, path, ...(profile ? { profile } : {}), ...(key ? { key } : {}), ...(command ? { command } : {}),
		})), receipt_id: null as string | null, backup_id: null as string | null };
}

function repairApplyFailure(error: unknown, data: ReturnType<typeof repairPlanData>): CliResult | null {
	const message = error instanceof Error ? error.message : "";
	const code = message.split(":")[0] ?? "";
	if (code === "POLICY_APPLY_PARTIAL") {
		const [, backupId] = message.split(":");
		return { code: 1, data: { ...data, action: "PARTIAL", backup_id: backupId ?? null }, errors: [{
			code, message: "Native policy repair did not complete; backup_id " + (backupId ?? "unknown"),
			remediation: "Inspect backup manifest and read back every selected TTSR key before retrying.",
		}], verification: "UNVERIFIED" };
	}
	if (["PENDING_RECOVERY", "MUTATION_FAILED"].includes(code)) return { code: 1, data: { ...data, action: "PARTIAL" }, errors: [{
		code: "PARTIAL_APPLY", message: "Repair may have a durable pending receipt",
		remediation: "Run omp-kit audit --json and reconcile its postimages before another repair; no rollback is implied.",
	}], verification: "UNVERIFIED" };
	return null;
}

async function repairCommand(request: ParsedCommand): Promise<CliResult> {
	const root = kitIdentity().release.root, home = process.env.HOME, stateRoot = receiptStateRoot();
	const scope = request.flags.get("--scope");
	if (scope === "repo-index") {
		// REPOINDEX1 (ompkit-repo-index-jjalr): report a foreign .git/index or a promisor remote that is
		// not this repository's origin; with --apply, keep the foreign bytes and rebuild from HEAD only
		// when the index carries no real staged work.
		if (!stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
			"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset.");
		const cwd = process.cwd();
		const plan = planRepoIndexRepair(cwd);
		const report = plan.report;
		const base = { overall: "UNVERIFIED" as const, scope: "repo-index", verdict: report.verdict,
			index_only: report.indexOnly, head_only: report.headOnly, staged: report.staged, promisor: report.promisor, detail: report.detail };
		if (plan.status === "REFUSED")
			return { code: 2, data: { ...base, action: "REFUSED", changes: 0, steps: [], receipt_id: null },
				errors: [{ code: plan.code ?? "REPO_INDEX_REFUSED", message: plan.reason ?? report.detail,
					remediation: "Inspect the reported counts (index_only, head_only, staged): commit or stash readable staged work, or clear the index lock, then run `omp-kit repair --scope repo-index --json` again; nothing was changed." }],
				verification: "UNVERIFIED" };
		const steps = report.verdict === "CLEAN" ? []
			: [{ action: "rebuild index from HEAD and keep the foreign bytes" + (report.promisor.length ? `; drop promisor remote(s): ${report.promisor.join(", ")}` : ""), path: report.gitDir ?? cwd }];
		const data = { ...base, action: "PLAN", changes: steps.length, steps, receipt_id: null as string | null };
		if (!request.flags.has("--apply")) return { code: 0, data, verification: "UNVERIFIED" };
		try {
			const result = applyRepoIndexRepair(cwd, plan, stateRoot);
			return { code: 0, data: { ...data, action: result.status, receipt_id: result.receipt, removed_remotes: result.removedRemotes }, verification: "PERFORMED" };
		} catch (error) {
			const code = error instanceof Error ? error.message.split(":")[0] ?? "" : "";
			return refusal(code === "REPO_INDEX_UNREADABLE" || code === "REPO_INDEX_REBUILD_FAILED" ? code : "REPO_INDEX_REPAIR_FAILED",
				"Selected repair refused without claiming completion",
				"Inspect the named scope and private receipts, then run `omp-kit repair --scope repo-index --json` again.");
		}
	}
	if (scope === "state") {
		if (!stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
			"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset.");
		const issue = inspectStateRoot(stateRoot);
		const step = { action: "chmod 0700", path: stateRoot };
		const data = { overall: "UNVERIFIED", scope: "state", receipt_id: null };
		if (!issue) return { code: 0, data: { ...data, action: "UNCHANGED", changes: 0, steps: [] }, verification: "PERFORMED" };
		if (issue.problem !== "MODE") return stateRootRefusal(issue);
		if (!request.flags.has("--apply"))
			return { code: 0, data: { ...data, action: "PLAN", changes: 1, steps: [step], previous_mode: issue.mode }, verification: "UNVERIFIED" };
		const repaired = repairStateRootMode(stateRoot);
		return { code: 0, data: { ...data, action: "APPLIED", changes: 1, steps: [step], previous_mode: repaired.previous_mode },
			verification: "PERFORMED" };
	}
	if (!root || !home || !isAbsolute(home))
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run the compiled kit release with an absolute HOME; no repair was attempted.",
		}], verification: "UNVERIFIED" };
	if (!stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
		"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset.");
	const decision = await planRepair({ root, home, stateRoot, project: process.cwd(), profileConfigHome: process.env.XDG_CONFIG_HOME, ...(typeof scope === "string" ? { scope } : {}) });
	if (decision.status === "REFUSED") return { code: 2,
		data: { overall: "UNVERIFIED", scope: decision.scope, action: "REFUSED" },
		errors: [{ code: decision.refusal.code, message: "No bounded repair is authorized for this state",
			remediation: decision.refusal.reason }], verification: "UNVERIFIED" };
	const data = repairPlanData(decision);
	if (!request.flags.has("--apply")) return { code: 0, data, verification: "UNVERIFIED" };
	try {
		const result = applyRepairPlan(decision, { confirmed: true });
		return { code: 0, data: { ...data, action: result.status, receipt_id: result.receiptId, backup_id: result.backupId },
			verification: "UNVERIFIED" };
	} catch (error) {
		const failure = repairApplyFailure(error, data);
		if (failure) return failure;
		const code = error instanceof Error ? error.message.split(":")[0] ?? "" : "";
		const safe = ["FRESH_PLAN", "INVALID_PLAN", "UNSAFE_PATH", "STATE_UNSAFE", "LOCK_BUSY",
			"RULE_COLLISION", "UNMANAGED_EXTENSION_COLLISION", "DISABLED_RULE_REFUSED", "PROFILE_UNVERIFIED", "UNVERIFIED_PROFILE", "NATIVE_CONFIG_UNAVAILABLE", "NATIVE_CONFIG_RESULT_INVALID"];
		return refusal(safe.includes(code) ? code : "REPAIR_PLAN_FAILED",
			"Selected repair refused without claiming completion",
			"Inspect the named scope and private receipts, then run omp-kit repair --scope NAME --plan --json again.");
	}
}

registerCommandHandler("repair", repairCommand);

async function externalLiveTest(input: ExternalLiveInput): Promise<CliResult> {
	const report = await runExternalLive(input);
	return { code: report.status === "PASS" ? 0 : report.status === "FAIL" ? 1 : 3,
		data: { overall: report.status, test: report.fast, live: report.live },
		verification: report.status === "BLOCKED" ? "UNVERIFIED" : "PERFORMED",
		warnings: ["public-synthetic is a caller classification, not a privacy guarantee; the fixture is strictly data-only."],
		...(report.status === "PASS" ? {} : { errors: [{ code: report.status,
			message: "The external G1-G3 and G4 proof did not pass",
			remediation: "Check the selected pack, public-synthetic fixture, native matcher, and live marker evidence." }] }) };
}

function externalTestFailure(error: unknown, live: boolean): CliResult {
	if (error instanceof ExternalLiveInputError) return refusal(error.code, "The selected external live fixture could not be validated",
		"Correct the strict public-synthetic data schema; live fixtures never accept executable or path-bearing fields.");
	if (error instanceof ExternalPackInputError) return refusal(error.code, error.message,
		"Correct the external static rule markdown and seven-column cases TSV, then rerun.");
	return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
		code: live ? "EXTERNAL_LIVE_UNAVAILABLE" : "EXTERNAL_TEST_UNAVAILABLE",
		message: "The selected external matcher proof could not complete",
		remediation: "Check the installed kit release, OMP native matcher, and selected static inputs; unavailable observations are never passing quiet cases.",
	}], verification: "UNVERIFIED" };
}

async function externalTestCommand(request: ParsedCommand): Promise<CliResult> {
	const rules = request.flags.get("--rules"), cases = request.flags.get("--cases");
	const liveFixture = request.flags.get("--live-fixture");
	const liveRequested = request.flags.has("--live-fixture");
	if (request.flags.has("--full")) return refusal("CONFLICTING_FLAGS", "--full cannot be combined with an external pack",
		"Choose bundled --full mode or external --rules/--cases mode; external mode never runs project code.");
	if (request.flags.has("--project")) return refusal("CONFLICTING_FLAGS", "--project is only valid for bundled test mode",
		"Run external G1-G3 checks without --project; no project code is inspected or executed.");
	if (typeof rules !== "string" || typeof cases !== "string") return refusal("INVALID_EXTERNAL_PACK", "--rules and --cases must be supplied together",
		"Pass an absolute --rules directory and --cases TSV file, or omit both for the bundled test.");
	if (liveRequested && (typeof liveFixture !== "string" || !isAbsolute(liveFixture))) {
		return refusal("INVALID_EXTERNAL_LIVE_INPUT", "--live-fixture requires an absolute JSON path",
			"Pass a data-only public-synthetic fixture; commands and private transcripts are not accepted.");
	}
	const identity = kitIdentity();
	if (!identity.release.root || !identity.release.executable) return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
		code: "INSTALL_UNAVAILABLE", message: "Installed kit root is unavailable",
		remediation: "Run from an intact compiled release containing its bundled matcher harness.",
	}], verification: "UNVERIFIED" };
	try {
		const pack = readExternalPackSnapshot(rules, cases);
		if (typeof liveFixture === "string") return await externalLiveTest({
			root: identity.release.root, executablePath: identity.release.executable, pack, fixturePath: liveFixture,
		});
		const report = await runExternalPackTest({ root: identity.release.root, executablePath: identity.release.executable, pack });
		return { code: report.exitCode, data: { overall: report.status, test: report }, verification: "UNVERIFIED" };
	} catch (error) {
		return externalTestFailure(error, liveRequested);
	}
}

async function capabilitiesTestCommand(request: ParsedCommand): Promise<CliResult> {
	for (const flag of ["--full", "--rules", "--cases", "--live-fixture", "--record"] as const) {
		if (request.flags.has(flag)) {
			return refusal("CONFLICTING_FLAGS", `${flag} cannot be combined with --capabilities`,
				"Run the required-capability check alone; it never runs matcher packs or records.");
		}
	}
	const capabilities = request.flags.get("--capabilities");
	if (typeof capabilities !== "string" || !isAbsolute(capabilities)) {
		return refusal("INVALID_CAPABILITIES", "--capabilities requires an absolute JSON path",
			"Pass an absolute schema_version 1 capabilities file; commands and transcripts are not accepted.");
	}
	const identity = kitIdentity();
	const home = process.env.HOME;
	if (!identity.release.root || !identity.release.executable || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run from an intact compiled release with an absolute HOME.",
		}], verification: "UNVERIFIED" };
	}
	const project = request.flags.get("--project");
	if (typeof project === "string" && !isAbsolute(project)) {
		return refusal("INVALID_PROJECT", "Project inspection requires an absolute path",
			"Pass an absolute --project path; project code is never executed.");
	}
	try {
		const report = await runCapabilitiesCheck({ root: identity.release.root, executablePath: identity.release.executable,
			home, profile: "default", project: typeof project === "string" ? project : process.cwd(), capabilitiesPath: capabilities });
		const passed = report.overall === "PASS";
		return { code: passed ? 0 : 1, data: { overall: report.overall, capabilities: report }, verification: "UNVERIFIED",
			...(!passed ? { errors: [{ code: "CAPABILITY_MISSING",
				message: `${report.missing} required capabilities are MISSING`,
				remediation: "Restore the missing capabilities with OMP's native knobs, then re-run the check." }] } : {}) };
	} catch (error) {
		if (error instanceof ContextInputError) {
			const invalid = error.code === "INVALID_CAPABILITIES" || error.code === "INVALID_CONTEXT_SELECTION"
				|| error.code === "INVALID_TIMEOUT";
			return invalid
				? refusal(error.code, error.message, "Correct the selected capabilities file and scope; no profile was changed.")
				: { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
					code: error.code, message: error.message,
					remediation: "Check the installed release and OMP native loaders; no profile was changed.",
				}], verification: "UNVERIFIED" };
		}
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "CAPABILITY_CHECK_UNAVAILABLE", message: error instanceof Error ? error.message : String(error),
			remediation: "Check the installed release and OMP native loaders; no profile was changed.",
		}], verification: "UNVERIFIED" };
	}
}
async function mutantsCommand(request: ParsedCommand): Promise<CliResult> {
	for (const flag of ["--full", "--record", "--capabilities", "--live-fixture", "--project", "--repeat", "--scenario", "--baseline"]) {
		if (request.flags.has(flag)) {
			return refusal("INVALID_FLAG", `test --mutants cannot be combined with ${flag}`,
				"Run mutation adequacy on the bundled pack or one external --rules/--cases pair; nothing was measured.");
		}
	}
	const identity = kitIdentity();
	const home = process.env.HOME;
	if (!identity.release.root || !identity.release.executable || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "MUTANTS_UNAVAILABLE", message: "Installed kit release or absolute HOME is unavailable",
			remediation: "Run from an intact compiled release with an absolute HOME; no rules were mutated.",
		}], verification: "UNVERIFIED" };
	}
	const selected = (name: string): string | undefined => {
		const value = request.flags.get(name);
		return typeof value === "string" ? value : undefined;
	};
	const rules = selected("--rules");
	const cases = selected("--cases");
	const budgetRaw = selected("--mutant-budget-secs");
	try {
		const report = await runMutants({ root: identity.release.root, executablePath: identity.release.executable,
			...(rules !== undefined ? { rules } : {}), ...(cases !== undefined ? { cases } : {}),
			...(budgetRaw !== undefined ? { budgetSecs: Number(budgetRaw) } : {}) });
		return { code: 0, data: { overall: "OK", mutants: report }, verification: "UNVERIFIED" };
	} catch (error) {
		if (error instanceof MutantsInputError) {
			return refusal(error.code, error.message, "Correct the selection; no rules were mutated and nothing was written.");
		}
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "MUTANTS_UNAVAILABLE", message: error instanceof Error ? error.message : String(error),
			remediation: "Check the installed release and OMP native matcher; no rules were mutated.",
		}], verification: "UNVERIFIED" };
	}
}

async function integrationsCommand(request: ParsedCommand): Promise<CliResult> {
	for (const flag of ["--full", "--record", "--capabilities", "--rules", "--cases", "--live-fixture", "--project"]) {
		if (request.flags.has(flag)) {
			return refusal("INVALID_FLAG", `test --integrations cannot be combined with ${flag}`,
				"Run integration proof on named profiles; nothing was measured.");
		}
	}
	const identity = kitIdentity();
	const home = process.env.HOME;
	if (!identity.release.root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INTEGRATIONS_UNAVAILABLE", message: "Installed kit release or absolute HOME is unavailable",
			remediation: "Run from an intact compiled release with an absolute HOME; no profile was read.",
		}], verification: "UNVERIFIED" };
	}
	if (request.flags.has("--plan")) {
		return { code: 0, data: { overall: "OK", integrations_plan: {
			reads: ["agent/config.yml extensions list", "agent/mcp.json servers", "agent/hooks tree"],
			integrations: [...INTEGRATIONS],
			writes: "isolated HOME under the work dir plus the optional --out report; the real profile is never written",
		} }, verification: "UNVERIFIED" };
	}
	const profileRaw = request.flags.get("--profile");
	if (typeof profileRaw !== "string" || profileRaw.trim() === "") {
		return refusal("PROFILE_REQUIRED", "test --integrations needs --profile NAME[,NAME...]",
			"Name the profiles to prove; the default profile is never assumed.");
	}
	const profiles = profileRaw.split(",").map(part => part.trim()).filter(part => part.length > 0);
	if (profiles.some(name => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name))) {
		return refusal("INVALID_PROFILE", "Profile names must be simple directory names",
			"Use the profile directory name under .omp/profiles.");
	}
	const outRaw = request.flags.get("--out");
	if (outRaw !== undefined && (typeof outRaw !== "string" || !isAbsolute(outRaw))) {
		return refusal("INVALID_INTEGRATIONS_SELECTION", "integrations --out needs an absolute file path",
			"Pass an absolute --out path or omit it; the matrix still returns on stdout.");
	}
	// xa5s.5: a set OMP_KIT_TEST_WORK_ROOT must name a validated caller-owned scratch root (runtimeTempRoot); the work
	// dir goes under it, and an unowned or foreign-workspace root fails closed before any profile is read.
	let workRoot: string | undefined;
	if (process.env.OMP_KIT_TEST_WORK_ROOT !== undefined) {
		try { workRoot = runtimeTempRoot(); } catch (error) {
			return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
				code: "INTEGRATIONS_UNAVAILABLE",
				message: `${error instanceof Error ? error.message : String(error)}: ${process.env.OMP_KIT_TEST_WORK_ROOT}`,
				remediation: "Set OMP_KIT_TEST_WORK_ROOT to an owned dir under OMP_KIT_CASE_CWD/var/agent-tmp whose .owner names that workspace, or unset it; no profile was read.",
			}], verification: "UNVERIFIED" };
		}
	}
	// kitlib owned dir (ompkit-b3zgu): its .owner keys the reaper on dead runs; auto-cleanup is off because --keep
	// keeps it past exit, so removal stays the finally below. INTEGNFS1: an unspecified work root must not land
	// under /tmp (runIntegrations refuses it), which localScratchRoot does when the preferred root is copy-hostile.
	let workDir: string;
	let workDirBasis: string;
	if (workRoot !== undefined) {
		workDir = ownedTmp("omp-kit-integrations", { autoCleanup: false, root: workRoot }).path;
		workDirBasis = "explicit";
	} else {
		const chosen = integrationsWorkRoot(tmpdir()); // tempsafe: the preferred root is the caller's TMPDIR; integrationsWorkRoot moves it off a copy-hostile or /tmp root
		if ("refusal" in chosen) {
			return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
				code: "INTEGRATIONS_UNAVAILABLE",
				message: chosen.refusal,
				remediation: "Set TMPDIR to a copy-friendly local directory, or set OMP_KIT_TEST_WORK_ROOT to an owned dir under OMP_KIT_CASE_CWD/var/agent-tmp; no profile was read.",
			}], verification: "UNVERIFIED" };
		}
		workDir = ownedTmp("omp-kit-integrations", { autoCleanup: false, root: chosen.root }).path;
		workDirBasis = chosen.basis;
	}
	// Per-case fake HOMEs inherit XDG_CACHE_HOME inside the work dir; uv would
	// otherwise grow a gigabyte cache per case home. Share one per-run cache.
	const uvCache = join(workDir, "uv-cache");
	mkdirSync(uvCache, { recursive: true });
	const priorUvCache = process.env.UV_CACHE_DIR;
	process.env.UV_CACHE_DIR = uvCache;
	const keepWorkDir = request.flags.has("--keep");
	try {
		const report = await runIntegrations({ root: identity.release.root, home,
			profiles, workDir, workDirBasis, ...(typeof outRaw === "string" ? { out: outRaw } : {}) });
		return { code: 0, data: { overall: "OK", integrations: report }, verification: "UNVERIFIED" };
	} catch (error) {
		if (error instanceof IntegrationsInputError) {
			return refusal(error.code, error.message, "Correct the selection; no profile was read and nothing was written.");
		}
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INTEGRATIONS_UNAVAILABLE", message: error instanceof Error ? error.message : String(error),
			remediation: "Check the installed release and OMP installation; no profile was changed.",
		}], verification: "UNVERIFIED" };
	} finally {
		if (priorUvCache === undefined) delete process.env.UV_CACHE_DIR; else process.env.UV_CACHE_DIR = priorUvCache;
		if (!keepWorkDir) rmSync(workDir, { recursive: true, force: true });
	}
}

export async function repeatTestCommand(request: ParsedCommand): Promise<CliResult> {
	for (const flag of ["--full", "--record", "--capabilities", "--rules", "--cases", "--live-fixture", "--project", "--integrations", "--profile", "--plan", "--out", "--metamorphic", "--mutants"] as const) {
		if (request.flags.has(flag)) {
			return refusal("INVALID_FLAG", `test --repeat cannot be combined with ${flag}`,
				"Run repeat flake verdicts on live scenarios only; nothing was measured.");
		}
	}
	const rawN = request.flags.get("--repeat");
	if (typeof rawN !== "string" || !/^[1-9][0-9]*$/.test(rawN) || Number(rawN) > 1000) {
		return refusal("INVALID_REPEAT", "test --repeat needs a run count 1-1000",
			"Pass --repeat N with 1 <= N <= 1000; no scenario was run.");
	}
	const runs = Number(rawN);
	const scenarioRaw = request.flags.get("--scenario");
	if (scenarioRaw !== undefined && (typeof scenarioRaw !== "string" || scenarioRaw.trim() === "")) {
		return refusal("INVALID_SCENARIO", "test --repeat --scenario needs a scenario id",
			"Name a scenario from tests/live/scenarios.json or omit --scenario for the full live set.");
	}
	const baselineRaw = request.flags.get("--baseline");
	if (baselineRaw !== undefined && (typeof baselineRaw !== "string" || !isAbsolute(baselineRaw))) {
		return refusal("INVALID_BASELINE", "test --repeat --baseline needs an absolute receipt path",
			"Pass an absolute --baseline JSON receipt path or omit it; nothing was measured.");
	}
	const identity = kitIdentity();
	const home = process.env.HOME;
	const root = identity.release.root;
	if (!root || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run from an intact compiled release with an absolute HOME.",
		}], verification: "UNVERIFIED" };
	}
	const scenario = typeof scenarioRaw === "string" ? scenarioRaw : undefined;
	let inventory: Set<string>;
	try { inventory = new Set(readLiveVerdictIds(root)); }
	catch {
		return refusal("SCENARIO_INVENTORY_UNAVAILABLE", "The shipped live scenario inventory is missing or invalid",
			"Run from an intact release; no scenario was run.");
	}
	if (scenario && !inventory.has(scenario)) {
		return refusal("UNKNOWN_SCENARIO", `Scenario ${scenario} does not produce a full-mode verdict`,
			"Choose a non-plant, non-probe scenario from tests/live/scenarios.json or omit --scenario.");
	}
	let baseline: RepeatReceipt | undefined;
	if (typeof baselineRaw === "string") {
		try { baseline = parseRepeatReceipt(JSON.parse(readFileSync(baselineRaw, "utf8"))); } catch (error) {
			return refusal("INVALID_BASELINE", error instanceof Error ? error.message : "Baseline receipt could not be read",
				"Pass a repeat receipt (version 1 with integer runs/failures) or omit --baseline.");
		}
	}
	if (baseline?.scenario && scenario && baseline.scenario !== scenario) {
		return refusal("INVALID_BASELINE", `SCENARIO_MISMATCH: current ${scenario} vs baseline ${baseline.scenario}`,
			"Compare a scenario only against its own baseline receipt; nothing was run.");
	}
	const expectedIds = scenario ? new Set([scenario]) : inventory;
	const args = scenario ? ["--scenario", scenario] : [];
	// A selected case can use its bounded retry; a full cohort needs the complete G4 window.
	const perRunMs = scenario ? 270_000 : 900_000;
	const results: ("pass" | "fail")[] = [];
	let failureExcerpt: string | null = null;
	const privateRoots = [root, home, process.env.OMP_KIT_TEST_WORK_ROOT ?? "", process.env.OMP_KIT_E2E_EVIDENCE_DIR ?? ""];
	const safeExcerpt = (text: string) => redactFullTestText(text, privateRoots).trim().slice(-2000);
	const unavailable = (message: string, detail: string): CliResult => ({
		code: 3, data: { overall: "UNVERIFIED", repeat: {
			...(scenario ? { scenario } : {}), requested_runs: runs, completed_runs: results.length, results,
			failure_excerpt: safeExcerpt(detail),
		} }, errors: [{ code: "REPEAT_HARNESS_UNAVAILABLE", message,
			remediation: "Check the installed OMP launcher and isolated live harness; only complete scenarios count." }], verification: "UNVERIFIED",
	});
	for (let index = 0; index < runs; index += 1) {
		let child;
		try {
			child = await runIsolatedShell("scripts/e2e-live.sh", args, root, identity.release.executable, { deadlineMs: perRunMs });
		} catch (error) {
			return unavailable("The isolated live harness could not complete", error instanceof Error ? error.message : String(error));
		}
		const verdict = repeatScenarioResult(child, expectedIds);
		const output = child.stdout + child.stderr;
		if (verdict === null)
			return unavailable(`Live harness returned rc ${child.code} without complete matching scenario evidence`, output);
		results.push(verdict);
		if (verdict === "fail") failureExcerpt = safeExcerpt(output);
	}
	const failures = results.filter((entry) => entry === "fail").length;
	const verdict = repeatVerdict({ version: 1, ...(scenario ? { scenario } : {}), runs, failures, results }, ...(baseline ? [{ baseline }] : []));
	const code = verdict.kind === "above-target" || verdict.kind === "regressed" ? 1 : 0;
	return { code, data: { overall: code ? "FAIL" : "OK",
		repeat: { version: 1, ...(scenario ? { scenario } : {}), runs, failures, results,
			verdict: verdict.kind, failure_rate: verdict.failure_rate, ci_lower: verdict.ci_lower, ci_upper: verdict.ci_upper,
			p_value: verdict.p_value, effect_size_h: verdict.effect_size_h, n_needed_post_hoc: verdict.n_needed_post_hoc,
			...(failureExcerpt === null ? {} : { failure_excerpt: failureExcerpt }) } }, verification: "UNVERIFIED" };
}

async function metamorphicCommand(request: ParsedCommand): Promise<CliResult> {
	for (const flag of ["--full", "--record", "--capabilities", "--live-fixture", "--project", "--repeat", "--scenario"]) {
		if (request.flags.has(flag)) {
			return refusal("INVALID_FLAG", `test --metamorphic cannot be combined with ${flag}`,
				"Run metamorphic relations on the bundled pack or one external --rules/--cases pair; nothing was measured.");
		}
	}
	const identity = kitIdentity();
	const home = process.env.HOME;
	if (!identity.release.root || !identity.release.executable || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "METAMORPHIC_UNAVAILABLE", message: "Installed kit release or absolute HOME is unavailable",
			remediation: "Run from an intact compiled release with an absolute HOME; no relations were measured.",
		}], verification: "UNVERIFIED" };
	}
	const selected = (name: string): string | undefined => {
		const value = request.flags.get(name);
		return typeof value === "string" ? value : undefined;
	};
	const rules = selected("--rules");
	const cases = selected("--cases");
	for (const path of [rules, cases]) {
		if (path !== undefined && (!isAbsolute(path) || resolve(path) !== path)) {
			return refusal("INVALID_PATH", "Metamorphic selection requires canonical absolute paths",
				"Pass absolute --rules and --cases paths; nothing was measured.");
		}
	}
	const report = await runMetamorphicReport({ root: identity.release.root, executablePath: identity.release.executable,
		...(rules !== undefined ? { rules } : {}), ...(cases !== undefined ? { cases } : {}) });
	return { code: report.status === "FAIL" ? 1 : report.status === "PASS" ? 0 : 3,
		data: { overall: report.status === "PASS" ? "OK" : report.status, metamorphic: report }, verification: "UNVERIFIED" };
}

async function fastTestCommand(request: ParsedCommand): Promise<CliResult> {
	const external = request.flags.has("--rules") || request.flags.has("--cases") || request.flags.has("--live-fixture");
	if (request.flags.has("--mutants")) return mutantsCommand(request);
	if (request.flags.has("--capabilities")) return capabilitiesTestCommand(request);
	if (request.flags.has("--integrations")) return integrationsCommand(request);
	if (request.flags.has("--mcp")) return mcpTestCommand(request);
	for (const flag of ["--profiles", "--servers", "--call", "--expect", "--startup-timeout-ms", "--call-timeout-ms"])
		if (request.flags.has(flag)) return refusal("INVALID_FLAG", `${flag} is only valid with test --mcp`, "Run omp-kit test --mcp --profiles all|NAME[,NAME].");
	if (request.flags.has("--repeat")) return repeatTestCommand(request);
	if (request.flags.has("--metamorphic")) return metamorphicCommand(request);
	if (external && request.flags.has("--record"))
		return refusal("INVALID_FLAG", "--record applies to the bundled test only", "Drop --record, or run omp-kit test --record without external packs.");
	if (external) return externalTestCommand(request);
	const full = request.flags.has("--full");
	const identity = kitIdentity();

	const home = process.env.HOME;
	if (!identity.release.root || !home || !isAbsolute(home))
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INSTALL_UNAVAILABLE", message: "Installed kit root or absolute HOME is unavailable",
			remediation: "Run from an intact compiled release with an absolute HOME.",
		}], verification: "UNVERIFIED" };
	const project = request.flags.get("--project");
	if (typeof project === "string" && !isAbsolute(project))
		return refusal("INVALID_PROJECT", "Project inspection requires an absolute path",
			"Pass an absolute --project path; project code is never executed.");
	const input = { root: identity.release.root, executablePath: identity.release.executable,
		home, ...(typeof project === "string" ? { project } : {}) };
	// Fingerprint before the run: if OMP changes mid-test, the next status reports drift instead of a false OK.
	let omp: OmpFingerprint = { version: null, launcher_sha256: null };
	try { omp = ompFingerprint(resolveOmpIdentity(process.env)); } catch { /* recorded as an unknown OMP */ }
	let report: FullTestReport | FastTestReport | null = null;
	try { report = full ? await runFullTest(input) : await runFastTest(input); } catch { /* refused below; still recorded */ }
	let recorded: boolean | undefined;
	if (request.flags.has("--record")) {
		const stateRoot = receiptStateRoot();
		recorded = stateRoot !== null && recordTestReceipt(stateRoot, { schema_version: 1, kit_version: identity.version,
			scope: full ? "full" : "fast", status: report?.status ?? "UNAVAILABLE", recorded_at: new Date().toISOString(), ...omp });
	}
	if (!report) return { code: 3, data: { overall: "UNVERIFIED", ...(recorded === undefined ? {} : { recorded }) }, errors: [{
		code: full ? "FULL_TEST_UNAVAILABLE" : "FAST_TEST_UNAVAILABLE",
		message: "The selected matcher/live proof could not complete",
		remediation: "Check the installed release and OMP native matcher; no effective profile was certified.",
	}], verification: "UNVERIFIED" };
	const verdict = bundledTestVerdict(report, { postcheck: full && isPostcheckProfile() });
	return { code: report.exitCode, data: {
		overall: verdict.overall,
		unprovable: verdict.unprovable,
		...(verdict.diagnostic_blockers.length ? { diagnostic_blockers: verdict.diagnostic_blockers } : {}), ...(verdict.not_judged?.length ? { not_judged: verdict.not_judged } : {}),
		test: report, ...(recorded === undefined ? {} : { recorded }),
	}, verification: verdict.overall === "PASS" ? "PERFORMED" : "UNVERIFIED" };
}

registerCommandHandler("test", fastTestCommand);

async function reviewRulesCommand(request: ParsedCommand): Promise<CliResult> {
	const selectedPath = (name: string): string | null => {
		const value = request.flags.get(name);
		return typeof value === "string" && isAbsolute(value) ? value : null;
	};
	const incumbentRules = selectedPath("--incumbent-rules"), incumbentCases = selectedPath("--incumbent-cases");
	const candidateRules = selectedPath("--candidate-rules"), candidateCases = selectedPath("--candidate-cases");
	if (!incumbentRules || !incumbentCases || !candidateRules || !candidateCases) {
		return refusal("REVIEW_INPUT_REQUIRED", "Select both rule directories and both authored case files using absolute paths",
			"Run omp-kit help review rules; no missing side is replaced by the bundled pack.");
	}
	const root = kitIdentity().release.root;
	if (!root) return { code: 3, data: { overall: "UNVERIFIED", status: "UNAVAILABLE", scope: "MATCHER_PREFIX_ONLY", review: null },
		errors: [{ code: "KIT_RELEASE_UNAVAILABLE", message: "An installed kit release is required for native rule review",
			remediation: "Use an installed release with its bundled matcher harness and existing OMP installation." }], verification: "UNVERIFIED" };
	const report = await runInstalledRuleReview({ root, executablePath: process.execPath, incumbentRules, incumbentCases, candidateRules, candidateCases });
	const code = report.status === "UNAVAILABLE" ? 3 : report.review?.status === "NO_DELTA_IN_EXERCISED_WITNESSES" ? 0 : 1;
	return { code, data: { ...report, overall: report.status === "UNAVAILABLE" ? "UNVERIFIED" : report.review?.status },
		verification: report.status === "COMPLETE" ? "PERFORMED" : "UNVERIFIED",
		warnings: ["Only selected authored matcher/prefix observations; not semantic equivalence, live blocking, or effective-profile certification."],
		errors: report.reason ? [{ code: report.reason, message: "The selected paired native comparison could not be fully bound",
			remediation: "Check the selected files, resource limits, and installed OMP identity; unavailable observations are never passing quiet cases." }] : [] };
}

registerCommandHandler("review rules", reviewRulesCommand);

async function reviewReduceCommand(request: ParsedCommand): Promise<CliResult> {
	const rules = request.flags.get("--rules"), fixture = request.flags.get("--fixture");
	if (typeof rules !== "string" || !isAbsolute(rules) || typeof fixture !== "string" || !isAbsolute(fixture)) {
		return refusal("FALSE_FIRE_INPUT_REQUIRED", "Select an absolute --rules directory and --fixture JSON file",
			"Use a strict schema_version 1 false-fire fixture containing only public-synthetic witness data.");
	}
	const release = kitIdentity().release;
	if (!release.root || !release.executable) {
		return { code: 3, data: { overall: "UNVERIFIED", scope: "NATIVE_G2_G3_FALSE_FIRE", status: "UNAVAILABLE",
			attempts: 0, original_bytes: 0, candidate_bytes: null, replay_fixture: null },
		errors: [{ code: "KIT_RELEASE_UNAVAILABLE", message: "An installed compiled release is required for native false-fire reduction",
			remediation: "Run from an intact installed release with its bundled native matcher harness." }], verification: "UNVERIFIED" };
	}
	try {
		const report = await runFalseFireReduction({
			root: release.root, executablePath: release.executable, rulesDirectory: rules, fixturePath: fixture,
			replayOnly: request.flags.has("--replay-only"),
		});
		const success = report.status === "REDUCED" || report.status === "UNCHANGED" || report.status === "REPRODUCED";
		return { code: success ? 0 : report.status === "NOT_REPRODUCED" ? 1 : 3,
			data: { overall: report.status, ...report }, verification: success ? "PERFORMED" : "UNVERIFIED",
			warnings: ["public-synthetic is a caller classification, not a privacy guarantee; only allowlisted witness fields and identity hashes are exported."],
			...(!success ? { errors: [{ code: report.status, message: "The selected native false-fire proof did not produce a replayable reduction",
				remediation: "Check the public-synthetic fixture, selected rules, installed OMP identity, and matcher availability; no fixture is exported on a miss." }] } : {}) };
	} catch (error) {
		if (error instanceof FalseFireInputError || error instanceof ExternalPackInputError) {
			return refusal(error.code, "The selected false-fire fixture or external rules could not be validated",
				"Correct the strict fixture schema and static rule pack; private transcripts are not accepted.");
		}
		return { code: 3, data: { overall: "UNVERIFIED", scope: "NATIVE_G2_G3_FALSE_FIRE", status: "UNAVAILABLE",
			attempts: 0, original_bytes: 0, candidate_bytes: null, replay_fixture: null }, errors: [{
			code: "FALSE_FIRE_UNAVAILABLE", message: "The selected native false-fire proof could not complete",
			remediation: "Check the installed release and selected static inputs; no quiet result or replay fixture was certified.",
		}], verification: "UNVERIFIED" };
	}
}

registerCommandHandler("review reduce", reviewReduceCommand);
registerCommandHandler("review approve", reviewApproveCommand);
/**
 * SVCSKIP1 (ompkit-h3pto.44): the kit's own jobs answer exit 4 when an attempt DEFERS (SKIPPED-OVERLAP with the
 * holder pid) and never wrote a mutation. Reading that as a failed body is
 * what kept scratch-reaper, session-retain, cache-retain, kit-update and ci-poller "red" through healthy runs.
 * The class is derived from the exit code alone (receipts are not rewritten on every failing path, so a stale
 * SKIPPED receipt would relabel a later failure as deferred). directProgram: a job that renders its own argv and
 * never runs through the kit's supervising launcher keeps its own exit meanings - autocut documents 4 as refused.
 */
export type LastExitClass = "ok" | "deferred" | "failed" | "unknown";
export function classifyLastExit(lastExit: number | null, directProgram = false): LastExitClass {
	if (lastExit === null) return "unknown";
	if (lastExit === 0) return "ok";
	if (lastExit === 4) return directProgram ? "failed" : "deferred";
	return "failed";
}
/** Last run time from the job receipt; null when the job never wrote one. */
function readJobFinishedAt(home: string, jobName: string): string | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(jobReceiptPath(home, jobName), "utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("finished_at" in parsed)) return null;
		return typeof parsed.finished_at === "string" ? parsed.finished_at : null;
	} catch {
		return null;
	}
}

/** Write a job receipt; false when the state root refuses (caller reports). Three guarded call sites share this shape. */
function recordJobReceipt(home: string, jobName: string, receipt: Record<string, unknown>): boolean {
	try {
		const path = jobReceiptPath(home, jobName);
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		// A skipped tick from this keeper is not a receipt from a legacy keeper.
		const persisted = jobName === "scratch-reaper" && !("retention" in receipt) ? { ...receipt, retention: null } : receipt;
		const json = `${JSON.stringify(persisted)}\n`;
		if (jobName === "scratch-reaper") atomicReplaceBytes(path, Buffer.from(json), { mode: 0o600, durability: "file" });
		else writeFileSync(path, json, { mode: 0o600 });
		return true;
	} catch {
		return false;
	}
}

/**
 * REAPERREAD1 consumer gap (ompkit-h3pto.36 / ompkit-lxfxa): the verdict a scheduled reader must see.
 * A failed action outranks an incomplete census, and a partial sweep must never be reported as OK at the
 * one place the job records its result. `unknown` counts roots this run could not inspect.
 */
export function scratchReaperCensus(result: Pick<ScratchApplyResult, "overall" | "receipt">,
	failed: number, inspectionUnknown = 0): { overall: "OK" | "PARTIAL" | "INCOMPLETE" | "FINDINGS"; unknown: number } {
	// REAPERREAD1 (ompkit-h3pto.36): two different blind spots. A scratch root the scan cannot read is PARTIAL and still
	// fails the run (SCRATCHPARTIAL1: dead dirs may be waiting behind it). A quarantine directory the expiry cannot read
	// is INCOMPLETE: nothing there was going to be reaped, no rerun can succeed while the volume denies the read, and
	// naming it keeps the census honestly open without a permanently red job.
	// REAPEREPERM1 (ompkit-a5whw): a root the OS denies outright (EACCES/EPERM - a removable volume launchd cannot
	// read) is the same blind spot: failed_count is 0 and nothing ran there, so it is INCOMPLETE (named per root and
	// counted in unknown) rather than a failed run. A root unreadable for any other reason keeps PARTIAL.
	const roots = result.receipt.unreadable_roots.length;
	const denied = new Set(result.receipt.os_denied_roots ?? []).size;
	const partialRoots = Math.max(0, roots - denied);
	return { overall: failed > 0 ? "FINDINGS" : partialRoots > 0 ? "PARTIAL" : denied > 0 || inspectionUnknown > 0 ? "INCOMPLETE" : "OK",
		unknown: roots + inspectionUnknown };
}

/** First failed reaper action for the job summary, in failure-count order. */
export function firstFailure(result: Pick<ScratchApplyResult, "applied" | "killed" | "expired">): string {
	const failed = result.applied.find(isApplyFailure);
	if (failed) return `; first: ${failed.dir} ${failed.reason}`;
	const unkilled = result.killed.find(kill => !kill.ok);
	if (unkilled) return `; first: pid ${unkilled.pid} ${unkilled.command} not reaped`;
	const expiry = result.expired.find(isApplyFailure);
	return expiry ? `; first: ${expiry.dir} ${expiry.reason}` : "";
}

/** Only the current service keeper may enter this body in its owned child. */
async function runScratchReaperBody(home: string): Promise<CliResult> {
	// REAPTIMEOUT1: the census outgrew an unbounded scan (TIMEOUT every run since 2026-11-04), so each
	// run covers a budgeted slice and persists its cursor; successive runs advance to full coverage.
	// The deadline keeps headroom past applyScratch for browser, ledger and receipt work inside the cap.
	const capOverride = Number(process.env.OMP_KIT_RUN_CAP_MS);
	const cap = Number.isFinite(capOverride) && capOverride > 0 ? capOverride : RUN_TIME_CAPS_MS["scratch-reaper"];
	const bodyStartedAt = Date.now();
	const result = applyScratch(home, {
		liveness: defaultLiveness(), run: scratchRunner, home, runtimeRepo: kitIdentity().release.root,
		onInspect: path => { process.send?.({ action: "INSPECT", path }); },
		entryBudget: SCRATCH_REAPER_ENTRY_BUDGET,
		// Only the scheduled job (launchd or systemd set OMP_KIT_JOB) can be blocked by a mount; a shell run reads every mount and a probe would spend its cap.
		probeNetworkMounts: process.env.OMP_KIT_JOB === "scratch-reaper",
		// NFSPROBE1: a mount is probed by this same binary (see selfOpenProbe).
		mountProbe: selfOpenProbe,
		deadlineMs: Date.now() + Math.max(60_000, cap - SCRATCH_REAPER_HEADROOM_MS),
	});
	process.send?.({ action: "BROWSER_INSPECT", path: home });
	const browserInventory = collectBrowserProcesses();
	const browserPlan = planBrowserReap(inspectBrowserProcesses(browserInventory.processes, browserInventory.sessions));
	const browserResult = applyBrowserReap(browserPlan, {
		kill: pid => defaultRunner(["kill", "-TERM", String(pid)]).code === 0,
		quarantine: path => { try { const root = join(home, ".local", "state", "omp-kit", "browser-quarantine"); mkdirSync(root, { recursive: true, mode: 0o700 }); renameSync(path, join(root, `${Date.now()}-${path.split("/").pop() ?? "clone"}`)); return true; } catch { return false; } },
	});
	const failed = result.applied.filter(isApplyFailure).length + result.killed.filter(kill => !kill.ok).length
		+ result.expired.filter(isApplyFailure).length;
	const refused = result.receipt.refused_count;
	// STATERETAIN1 (ompkit-1ra0d.62): ledger rotation rides the reaper verb, never its own service.
	const ledgerRoot = receiptStateRoot() ?? (isAbsolute(home) ? join(home, ".local", "state", "omp-kit") : null);
	let ledgerRetention: LedgerRetentionReport | null = null;
	if (ledgerRoot !== null) {
		try {
			ledgerRetention = await retainStateLedgers(ledgerRoot);
		} catch (error) {
			ledgerRetention = { stateRoot: ledgerRoot, rotated: [], receiptsArchived: [], skipped: [],
				errors: [`ledger-retention: ${error instanceof Error ? error.message : String(error)}`] };
		}
	}
	// Bounded and fail-open: at most 10 checkouts per run, every refusal named, archives verified before rm.
	const cwd = process.cwd();
	let checkoutReaped: string[] = [];
	let checkoutKept: { name: string; reason: string }[] = [];
	let checkoutArchives: string[] = [];
	let checkoutFreedBytes = 0;
	let checkoutEligible = 0;
	let checkoutFreedBytesDf: number | null = null;
	try {
		// NFSPROBE1: the checkouts live on the mount whose opens block for a launchd-launched process; never start their inventory then.
		if ((result.blockedMounts ?? []).length > 0) throw new Error("network-mount-blocked");
		// CHECKOUTBUDGET1: no per-checkout `du` (it runs into its 30 s deadline on every NFS checkout; reclaimed bytes are
		// the df delta below) and no reap starts without 180 s left before the cap, so a slow archive cannot cause TIMEOUT.
		const checkoutResult = applyCheckoutReap({ idleDays: CHECKOUT_IDLE_DAYS_DEFAULT,
			list: () => listIdleEmptyCheckouts(cwd, CHECKOUT_IDLE_DAYS_DEFAULT),
			diff: (name) => diffCheckoutEmpty(name, cwd),
			archiveRoot: checkoutArchiveRoot(home), maxReaps: 10, log: (event) => appendLog(home, event),
			deadlineMs: bodyStartedAt + cap - 30_000,
			onReap: name => { process.send?.({ action: "CHECKOUT_REAP", path: name }); } });
		checkoutReaped = checkoutResult.reaped;
		checkoutKept = checkoutResult.kept;
		checkoutArchives = checkoutResult.archives;
		checkoutFreedBytes = checkoutResult.freedBytes;
		checkoutEligible = checkoutResult.eligible;
		checkoutFreedBytesDf = checkoutResult.freedBytesDf;
	} catch {
		checkoutKept = [{ name: "<inventory>", reason: (result.blockedMounts ?? []).length > 0 ? "network-mount-blocked" : "checkout-inventory-unavailable" }];
	}
	// REAPERREAD1 consumer gap: the scheduled receipt is what a reader sees later, so the census verdict must
	// survive into it. Reporting OK here while applyScratch returned PARTIAL made an incomplete census
	// indistinguishable from a clean sweep at the only place the scheduled job records its result.
	const inspectionUnknown = [...result.applied, ...result.expired].filter(isInspectionUnknown).map(verdict => verdict.dir);
	const census = scratchReaperCensus(result, failed, inspectionUnknown.length);
	return { code: failed > 0 ? 1 : census.overall === "PARTIAL" ? 1 : 0,
		data: { overall: census.overall, job: "scratch-reaper", scanComplete: result.scanComplete,
			inspectUnknown: inspectionUnknown,
		stats: { roots: result.roots.length, sessions: result.applied.length, browser_orphans: browserResult.killed.length, browser_clones: browserResult.quarantined.length, orphans: result.orphans.length,
			reaped: result.applied.filter(v => v.action === "REAP").length,
			quarantined: result.applied.filter(v => v.action === "QUARANTINE").length,
			applied: result.applied.length, refused,
			deleted: result.expired.length, failures: failed,
			unknown: census.unknown,
			reapableBytes: result.reapableBytes, quarantinableBytes: result.quarantinableBytes },
		sessions: result.applied, orphans: result.orphans, killed: result.killed, expired: result.expired, ledgerRetention,
		checkouts: { eligible: checkoutEligible, reaped: checkoutReaped, kept: checkoutKept, archives: checkoutArchives, freedBytes: checkoutFreedBytes, freedBytesDf: checkoutFreedBytesDf }, blockedMounts: result.blockedMounts ?? [] },
		errors: [...(failed > 0 ? [{ code: "SCRATCH_APPLY_FAILED", message: `scratch-reaper had ${failed} failed action(s)${firstFailure(result)}`, remediation: "Inspect the applied verdicts and scratch reap JSONL receipt; refused paths were left in place." }] : []),
			...[...result.applied, ...result.expired].filter((verdict) => verdict.cause === "state-root-refused").slice(0, 1).flatMap((verdict) => verdict.detail === undefined ? [] : [{ code: "SCRATCH_CLEANUP_OFF", message: verdict.detail, remediation: verdict.detail }])],
		verification: "UNVERIFIED" };
}

/** Decode only the expected worker's structured result; malformed output never becomes success. */
function parseServiceWorkerResult(stdout: string, exit: number, expectedJob: string): CliResult {
	const decoded: unknown = JSON.parse(stdout);
	if (decoded === null || typeof decoded !== "object" || !("data" in decoded)
		|| decoded.data === null || typeof decoded.data !== "object" || Array.isArray(decoded.data)
		|| !("job" in decoded.data) || decoded.data.job !== expectedJob
		|| !("errors" in decoded) || !Array.isArray(decoded.errors)) throw new Error("invalid service worker envelope");
	const entries: readonly unknown[] = decoded.errors;
	const errors: { code: string; message: string; remediation: string }[] = [];
	for (const entry of entries) {
		if (entry === null || typeof entry !== "object"
			|| !("code" in entry) || typeof entry.code !== "string"
			|| !("message" in entry) || typeof entry.message !== "string"
			|| !("remediation" in entry) || typeof entry.remediation !== "string") throw new Error("invalid service worker error");
		errors.push({ code: entry.code, message: entry.message, remediation: entry.remediation });
	}
	const code = exit === 0 ? 0 : exit === 2 ? 2 : exit === 3 ? 3 : exit === 4 ? 4 : 1;
	return { code, data: { ...decoded.data }, errors, verification: "UNVERIFIED" };
}

async function runCacheRetainWorker(job: string, home: string, jobsDir: string, claim: string): Promise<CliResult> {
	const keeper = readRunClaim(jobsDir, job);
	if (job !== "cache-retain" || keeper === null || keeper.pid !== process.ppid || claimIncarnation(keeper) !== claim) {
		return refusal("CACHE_RETAIN_KEEPER_CHANGED", "The cache worker is not bound to its current service keeper",
			"Run service run cache-retain normally; no cache work was performed.");
	}
	delete process.env.OMP_KIT_CACHE_RETAIN_CLAIM;
	// Fixed daily slots bound both retained journals and the SDK's stable coordination inodes.
	const slot = (BigInt(Date.now()) / 86_400_000n) % 32n;
	const recordPath = join(jobsDir, `cache-retain.${slot}.log.jsonl`);
	const report = await retainFleetCaches(home, recordPath, { stateRoot: dirname(jobsDir), budgetMs: Math.max(1, RUN_TIME_CAPS_MS[job] - 30_000) });
	return { code: report.overall === "OK" || report.overall === "PARTIAL" ? 0 : report.overall === "UNVERIFIED" ? 3 : 1,
		data: { ...report, job, record_path: recordPath },
		errors: report.errors.map(message => ({ code: "CACHE_RETAIN_FAILED", message,
			remediation: "Inspect retention findings and the per-run journal; held or unverified entries are retained." })),
		verification: "UNVERIFIED" };
}

async function runCacheRetainJob(home: string, jobsDir: string, claim: string, capMs: number, env: Record<string, string>, runLoad: { load1: number; ncpu: number }): Promise<CliResult> {
	const job = "cache-retain";
	const started = new Date().toISOString();
	const cap = Math.min(Math.max(1, Math.trunc(capMs)), RUN_TIME_CAPS_MS[job]);
	const argv = [process.execPath];
	if (!import.meta.path.startsWith("/$bunfs/")) argv.push(import.meta.path);
	argv.push("service", "run", job, "--json");
	env.OMP_KIT_CACHE_RETAIN_CLAIM = claim;
	let status = "FAILED";
	let result: CliResult;
	try {
		const run = await runBounded(argv, { cwd: process.cwd(), env, deadline_s: cap / 1000, max_output_bytes: 1 << 20 });
		if (run.timed_out || run.killed || run.truncated || run.total_truncated || run.rc === null) {
			status = run.timed_out ? "TIMEOUT" : "FAILED";
			result = { code: 1, data: { overall: "UNVERIFIED", job, status, killed: run.killed, truncated: run.truncated || run.total_truncated },
				errors: [{ code: run.timed_out ? "TIMEOUT" : "CACHE_RETAIN_WORKER_INCOMPLETE",
					message: run.timed_out ? "The cache-retain worker exceeded its deadline" : "The cache-retain worker did not return complete bounded output",
					remediation: "Inspect per-run journals; earlier removals may have completed before interruption." }], verification: "UNVERIFIED" };
		} else {
			const decoder = new TextDecoder("utf-8", { fatal: true });
			result = parseServiceWorkerResult(decoder.decode(run.stdout), run.rc, job);
			status = result.code === 0 ? (result.data.overall === "PARTIAL" ? "PARTIAL" : "OK") : "FAILED";
		}
	} catch (error) {
		result = { code: 1, data: { overall: "UNVERIFIED", job, status },
			errors: [{ code: "CACHE_RETAIN_WORKER_FAILED", message: redactedHandlerCause(error).cause_message,
				remediation: "Inspect worker diagnostics; no successful completion is implied." }], verification: "UNVERIFIED" };
	}
	const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: result.code, omp_version: null, status, cap_ms: cap };
	if (!recordJobReceipt(home, job, receipt)) {
		result.code = 3;
		result.data.overall = "UNAVAILABLE";
		result.data.receipt_written = false;
		result.errors = [...(result.errors ?? []), { code: "RECEIPT_UNAVAILABLE", message: "The cache job receipt could not be written",
			remediation: "Repair the private state root; inspect the preserved counts and per-run journal for completed effects." }];
		return result;
	}
	result.data.receipt = receipt;
	return result;
}

type InheritedChild = Bun.Subprocess<"inherit" | "ignore", "inherit", "inherit">;
function spawnInheritedChild(argv: readonly string[], env: Record<string, string | undefined>, stdin: "inherit" | "ignore"): InheritedChild {
	// The one inherited-stdio supervised child of the service plane (the cc daemon and the service launcher): live stdio and no deadline are its contract, so run() (captured, bounded) cannot stand in.
	return Bun.spawn(argv as [string, ...string[]], { env: env as Record<string, string>, stdout: "inherit", stderr: "inherit", stdin }); // kitlib: inherited-stdio supervised child, see above
}

/**
 * CC14 (.18.2): the `service run cc` body. Holds the one-instance lock for
 * the child lifetime (launchd restarts us; a second concurrent holder is
 * refused ALREADY_RUNNING before we get here), execs the fleet checkout's
 * `cc.py serve --lanes` with CC_STATE set, forwards termination so no
 * orphaned server survives the service stop, and maps the child exit.
 */
async function runCcService(home: string, adapter: string, lock: RunLock): Promise<CliResult> {
	const cmd = ccServiceCommand(home, adapter);
	let child: InheritedChild | null = null;
	try {
		child = spawnInheritedChild(cmd.argv, { ...process.env, CC_STATE: cmd.env.CC_STATE }, "ignore");
	} catch (error) {
		lock.release();
		return refusal("CC_SERVICE_SPAWN_FAILED", `Could not start the cc service: ${(error as Error).message}`,
			"Verify python3 resolves and the fleet checkout holds scripts/cc/cc.py; no server was started.");
	}
	const running = child;
	const forward = () => { try { running.kill("SIGTERM"); } catch { /* already gone; the wait below reports it */ } };
	process.once("SIGTERM", forward);
	process.once("SIGINT", forward);
	let exit: number;
	try {
		exit = await running.exited;
	} finally {
		process.off("SIGTERM", forward);
		process.off("SIGINT", forward);
		lock.release();
	}
	if (exit === 0) {
		return { code: 0, data: { overall: "OK", job: "cc", status: "EXITED", exit }, verification: "UNVERIFIED" };
	}
	return { code: exit, data: { overall: "ERROR", job: "cc", status: "EXITED", exit },
		errors: [{ code: "CC_SERVICE_EXIT", message: `The cc service exited with code ${exit}`,
			remediation: "Inspect the cc error log; launchd restarts the daemon (ThrottleInterval 60 s)." }],
		verification: "UNVERIFIED" };
}

/**
 * CLOSEPASS1b (ompkit-774u.52.1): one tick of a lockedRun job (close-pass). The supervisor runs
 * `service run <job>`; this holds the kit per-job run lock for the whole configured argv, so a tick
 * that finds the lock held starts no process, leaves the running pass unsignalled, and logs one
 * SKIPPED-OVERLAP line naming the holder pid (stderr, which launchd/systemd route to the job's err log).
 */
async function runLockedConfiguredJob(home: string, jobsDir: string, job: ServiceJobDef & { program: ServiceProgram }): Promise<CliResult> {
	const off = readJobOff(join(home, ".local", "state", "omp-kit", `${job.name}.off`));
	if (off.disabled) return { code: 0, data: { overall: "OK", job: job.name, status: "OFF", ...(off.reason ? { reason: off.reason } : {}) }, verification: "UNVERIFIED" };
	const loadParts = (process.env.OMP_KIT_LOAD_OVERRIDE ?? "").split("/");
	const runLoad = process.env.OMP_KIT_LOAD_OVERRIDE !== undefined
		? { load1: Number(loadParts[0]), ncpu: Number(loadParts[1] ?? "") }
		: { load1: loadavg()[0] ?? 0, ncpu: cpus().length };
	try {
		mkdirSync(jobsDir, { recursive: true, mode: 0o700 });
	} catch { /* acquireRunLock reports unusable directories */ }
	const unavailable: CliResult = { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
		errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
			remediation: "Repair the state root; the job receipt is missing." }], verification: "UNVERIFIED" };
	const claimed = acquireRunLock(jobsDir, job.name);
	if (claimed.status !== "ACQUIRED") {
		const now = new Date().toISOString();
		process.stderr.write(`${now} ${job.name} SKIPPED-OVERLAP holder_pid=${claimed.holderPid ?? "unknown"}: a pass is running; no second pass was started\n`);
		const receipt = { ...runLoad, started_at: now, finished_at: now, exit: OVERLAP_EXIT, omp_version: null, status: "SKIPPED-OVERLAP", holder_pid: claimed.holderPid };
		if (!recordJobReceipt(home, job.name, receipt)) return unavailable;
		return { code: OVERLAP_EXIT, data: { overall: "OK", job: job.name, status: "SKIPPED-OVERLAP", holder_pid: claimed.holderPid, holder_age_ms: claimed.holderAgeMs, receipt }, verification: "UNVERIFIED" };
	}
	try {
		// Cap choice lives in lockedJobCapMs (src/service.ts) so tests pin it directly.
		// Four fifths of the interval by default; pipeline-serve is floored at six
		// driver deadlines (see lockedJobCapMs): a pass must outlive one bead, and
		// the SKIPPED-OVERLAP lock above already serializes ticks.
		const capMs = lockedJobCapMs(job);
		const env: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
		const started = new Date().toISOString();
		const result = await runBounded(job.program.argv, { deadline_s: capMs / 1000, cwd: job.program.cwd, env });
		const decoder = new TextDecoder();
		if (result.stderr.byteLength > 0) process.stderr.write(decoder.decode(result.stderr));
		const status = result.timed_out ? "TIMED-OUT" : result.rc === 0 ? "COMPLETE" : "FAILED";
		const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: result.rc, omp_version: null, status };
		if (!recordJobReceipt(home, job.name, receipt)) return unavailable;
		return { code: result.rc === 0 ? 0 : 1, data: { overall: result.rc === 0 ? "OK" : "FINDINGS", job: job.name, status, stdout: decoder.decode(result.stdout), receipt },
			...(result.rc === 0 ? {} : { errors: [{ code: `${jobCodePrefix(job.name)}_FAILED`, message: `${job.name} exited ${result.rc}${result.timed_out ? " after its time cap" : ""}`,
				remediation: `Read omp-kit service logs ${job.name} --errors; the next tick retries.` }] }), verification: "UNVERIFIED" };
	} finally {
		claimed.lock.release();
	}
}

/** OVNFSTRACK1: one tool-update tick. Holds the run lock, never the global load gate: high load defers only the daemon swap (binary + skill still land). */
/** AUTOVERIFY1: serially replay landed in_review beads on local verify under runHeavy admission. */
interface ClosePassSummary {
	closed: number;
	rework: number;
	deferred: number;
	no_landed: number;
	refused_identity: number;
	unreadable_trackers: number;
	failed: number;
	unreplayable: Record<string, number>;
}

function closePassTrackers(home: string): string[] {
	const trackers = fleetWatchRepos(home).map(entry => resolve(entry.repo));
	const cwd = resolve(process.cwd());
	if (existsSync(join(cwd, ".beads", "beads.db"))) trackers.push(cwd);
	return [...new Set(trackers)];
}

function parseInReviewRows(stdout: Uint8Array): { id: string; assignee: string | null; createdBy: string | null; acceptance: string }[] {
	let parsed: unknown;
	try { parsed = JSON.parse(new TextDecoder().decode(stdout)); } catch { return []; }
	const list = Array.isArray(parsed) ? parsed : (typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { issues?: unknown }).issues) ? (parsed as { issues: unknown[] }).issues : []);
	const rows: { id: string; assignee: string | null; createdBy: string | null; acceptance: string }[] = [];
	for (const raw of list) {
		if (typeof raw !== "object" || raw === null) continue;
		const row = raw as Record<string, unknown>;
		if (row.status !== "in_review" || typeof row.id !== "string" || row.id === "") continue;
		rows.push({
			id: row.id,
			assignee: typeof row.assignee === "string" && row.assignee.trim() !== "" ? row.assignee.trim() : null,
			createdBy: typeof row.created_by === "string" && row.created_by.trim() !== "" ? row.created_by.trim()
				: typeof row.createdBy === "string" && row.createdBy.trim() !== "" ? row.createdBy.trim() : null,
			acceptance: typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "",
		});
	}
	return rows;
}

async function runClosePassService(home: string, jobsDir: string, job: ServiceJobDef, lock: { release: () => void }, runLoad: { load1: number; ncpu: number }): Promise<CliResult> {
	const started = new Date().toISOString();
	const summary: ClosePassSummary = { closed: 0, rework: 0, deferred: 0, no_landed: 0, refused_identity: 0, unreadable_trackers: 0, failed: 0, unreplayable: {} };
	const results: { bead: string; outcome: string; detail?: string }[] = [];
	const error = (code: string, message: string, remediation: string): CliResult => {
		return { code: 1, data: { overall: "FINDINGS", job: job.name, summary, results }, errors: [{ code, message, remediation }], verification: "UNVERIFIED" };
	};
	try {
		const trackers = closePassTrackers(home);
		const childEnv: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") childEnv[key] = value;
		const kit = Bun.main.endsWith(".ts") ? [process.execPath, Bun.main] : [process.execPath];
		const actor = "omp-kit";
		const label = "close-pass";
		const parent = "omp-kit";
		for (const tracker of trackers) {
			const listed = await runBounded(["br", "list", "--status", "in_review", "--json"], { cwd: tracker, deadline_s: 60, env: childEnv, max_output_bytes: 16 * 1024 * 1024 });
			if (listed.rc !== 0) {
				summary.unreadable_trackers += 1;
				results.push({ bead: tracker, outcome: "CLOSE_PASS_TRACKER_UNREADABLE", detail: `br list failed in ${tracker}: ${new TextDecoder().decode(listed.stderr).trim().slice(0, 300)}` });
				continue;
			}
			const rows = parseInReviewRows(listed.stdout);
			if (rows.length === 0) continue;
			const landed = await landedBeadCommitMap(tracker, childEnv);
			for (const row of rows) {
				for (const box of parseBoxes(row.acceptance)) {
					const reason = unreplayableReason(box);
					if (reason !== null) summary.unreplayable[reason] = (summary.unreplayable[reason] ?? 0) + 1;
				}
				const landedSha = landed.get(row.id);
				if (landedSha === undefined) {
					summary.no_landed += 1;
					results.push({ bead: row.id, outcome: "NO_LANDED_BEAD_COMMIT" });
					continue;
				}
				const session = `close-pass-${process.pid}-${row.id}`;
				const authorCheck = validateBackgroundVerifierAuthor({ label, parent, session }, row.assignee, row.createdBy, actor);
				if (!authorCheck.ok) {
					summary.refused_identity += 1;
					results.push({ bead: row.id, outcome: authorCheck.code, detail: authorCheck.detail });
					continue;
				}
				const output = join(jobsDir, `.close-pass-${process.pid}-${row.id}.json`);
				rmSync(output, { force: true });
				const verifyArgv = [...kit, "verify", row.id, "--export", landedSha, "--project", tracker, "--tracker", tracker,
					"--actor", actor, "--verifier-label", label, "--verifier-parent", parent, "--verifier-session", session, "--json"];
				const rc = await runHeavy(["/bin/sh", "-c", 'out=$1; shift; "$@" >"$out" 2>&1', "close-pass-verify", output, ...verifyArgv], { label: job.name, noWait: true });
				let envelope: { data?: { overall?: unknown; code?: unknown }; errors?: unknown } | null = null;
				let rawOutput = "";
				try {
					rawOutput = readFileSync(output, "utf8");
					const jsonAt = rawOutput.indexOf('{"ok":');
					if (jsonAt >= 0) envelope = JSON.parse(rawOutput.slice(jsonAt)) as { data?: { overall?: unknown; code?: unknown }; errors?: unknown };
				} catch { /* unreadable verifier output is failed below */ }
				rmSync(output, { force: true });
				if (rc === 75) {
					summary.deferred += 1;
					results.push({ bead: row.id, outcome: "DEFERRED" });
					continue;
				}
				const overall = typeof envelope?.data?.overall === "string" ? envelope.data.overall : null;
				if (rc === 0 && overall === "CLOSED") {
					summary.closed += 1;
					results.push({ bead: row.id, outcome: "CLOSED" });
				} else if (rc === 1 || overall === "REWORK") {
					summary.rework += 1;
					results.push({ bead: row.id, outcome: overall ?? "REWORK" });
				} else {
					summary.failed += 1;
					const first = Array.isArray(envelope?.errors) && typeof envelope.errors[0] === "object" && envelope.errors[0] !== null
						? (envelope.errors[0] as { code?: unknown; message?: unknown }) : null;
					results.push({ bead: row.id, outcome: overall ?? "VERIFY_FAILED", detail: typeof first?.message === "string" ? first.message : `verify exited ${rc}: ${rawOutput.slice(0, 300)}` });
				}
			}
		}
		const summaryLine = { event: "close-pass.summary", ...summary };
		process.stderr.write(`${JSON.stringify(summaryLine)}\n`);
		const finished = new Date().toISOString();
		const receipt = { ...runLoad, started_at: started, finished_at: finished, exit: summary.failed === 0 ? 0 : 1, omp_version: null, status: summary.failed === 0 ? "COMPLETE" : "FAILED", summary };
		if (!recordJobReceipt(home, job.name, receipt)) return error("RECEIPT_UNAVAILABLE", "Job receipt could not be written to the private state root", "Repair the state root; the close-pass result was measured but not receipted.");
		return { code: summary.failed === 0 ? 0 : 1, data: { overall: summary.failed === 0 ? "OK" : "FINDINGS", job: job.name, status: summary.failed === 0 ? "COMPLETE" : "FAILED", summary, results, receipt },
			...(summary.failed === 0 ? {} : { errors: [{ code: "CLOSE_PASS_FAILED", message: `${summary.failed} candidate verifier run(s) failed`, remediation: "Read results; the in_review beads remain unclosed." }] }), verification: "UNVERIFIED" };
	} finally {
		lock.release();
	}
}

async function runToolUpdateService(home: string, jobsDir: string, job: ServiceJobDef): Promise<CliResult> {
	const off = readJobOff(join(home, ".local", "state", "omp-kit", `${job.name}.off`));
	if (off.disabled) return { code: 0, data: { overall: "OK", job: job.name, status: "OFF", ...(off.reason ? { reason: off.reason } : {}) }, verification: "UNVERIFIED" };
	try {
		mkdirSync(jobsDir, { recursive: true, mode: 0o700 });
	} catch { /* acquireRunLock reports unusable directories */ }
	const unavailable: CliResult = { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
		errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
			remediation: "Repair the state root; the job receipt is missing." }], verification: "UNVERIFIED" };
	const claimed = acquireRunLock(jobsDir, job.name);
	if (claimed.status !== "ACQUIRED") {
		const receipt = { started_at: new Date().toISOString(), finished_at: new Date().toISOString(), exit: OVERLAP_EXIT, omp_version: null, status: "SKIPPED-OVERLAP", holder_pid: claimed.holderPid ?? null, holder_age_ms: claimed.holderAgeMs ?? null };
		if (!recordJobReceipt(home, job.name, receipt)) return unavailable;
		return { code: OVERLAP_EXIT, data: { overall: "OK", job: job.name, status: "SKIPPED-OVERLAP", receipt }, verification: "UNVERIFIED" };
	}
	try {
		const override = process.env.OMP_KIT_LOAD_OVERRIDE;
		let load1: number, ncpu: number;
		if (override !== undefined) {
			const parts = override.split("/");
			load1 = Number(parts[0]);
			ncpu = Number(parts[1] ?? "");
		} else {
			load1 = loadavg()[0] ?? 0;
			ncpu = cpus().length;
		}
		const started = new Date().toISOString();
		const result = await runToolUpdate({ home, mode: "apply", deferSwapOnHighLoad: true, load1, ncpu });
		const installedVersion = result.status === "UPDATED" || result.status === "DEFERRED_LOAD" ? result.latest : (result.status === "CURRENT" ? result.installed : null);
		const lookupUnavailable = result.status === "REFUSED" && result.code === TOOL_UPDATE_LOOKUP_CODE;
		const receipt = { load1, ncpu, started_at: started, finished_at: new Date().toISOString(), exit: lookupUnavailable ? 0 : result.exitCode, omp_version: null, status: lookupUnavailable ? "LOOKUP_UNAVAILABLE" : result.status, installed_ovnfs_version: installedVersion, result };
		if (!recordJobReceipt(home, job.name, receipt)) return unavailable;
		if (lookupUnavailable) {
			return { code: 0, data: { overall: "OK", job: job.name, ...result, status: "LOOKUP_UNAVAILABLE", receipt }, verification: "UNVERIFIED" };
		}
		if (result.status === "REFUSED") {
			return { code: 1, data: { overall: "FINDINGS", job: job.name, ...result, receipt }, errors: [{ code: result.code, message: result.reason, remediation: "Read the refusal reason; no file was replaced." }], verification: "UNVERIFIED" };
		}
		if (result.status === "FAILED") {
			return { code: 1, data: { overall: "FINDINGS", job: job.name, ...result, receipt }, errors: [{ code: result.code, message: result.reason, remediation: "The previous binary was restored; inspect serve.log uppers and remove the orphan upper after deciding." }], verification: "UNVERIFIED" };
		}
		return { code: 0, data: { overall: "OK", job: job.name, ...result, receipt }, verification: "UNVERIFIED" };
	} finally {
		claimed.lock.release();
	}
}

async function serviceCommand(request: ParsedCommand): Promise<CliResult> {
	const sub = request.command.name;
	const platform = process.platform;
	let home: string;
	try {
		home = serviceHome();
	} catch {
		return { code: 3, data: { overall: "UNAVAILABLE", job: request.argument ?? "" },
			errors: [{ code: "HOME_UNAVAILABLE", message: "Service commands need an absolute HOME",
				remediation: "Run with an absolute HOME; no service was changed." }], verification: "UNVERIFIED" };
	}
	const all = request.flags.has("--all");
	const names = sub === "list" || all ? Object.keys(KNOWN_JOBS) : [request.argument?.trim() ?? ""];
	if (names.length === 0 || names.some(name => !KNOWN_JOBS[name])) {
		return refusal("UNKNOWN_JOB", `Unknown service job: ${request.argument ?? "(none)"}`,
			`Known jobs: ${Object.keys(KNOWN_JOBS).join(", ")}.`);
	}
	if (sub === "run" && names.includes("fleet-flush")) {
		const held = gateFleetWake(loadFleetLiveset(process.env, home), { project: null }, { action: "fleet-flush", flush: true, provisional: true });
		if (held) return refusal(held.code, held.detail, LIVESET_REMEDIATION);
	}
	if (platform !== "darwin" && platform !== "linux") {
		return { code: 3, data: { overall: "UNAVAILABLE", job: names.join(",") },
			errors: [{ code: "UNSUPPORTED_PLATFORM", message: `Service lifecycle supports macOS launchd and Linux systemd, not ${platform}`,
				remediation: "Run service commands on macOS or Linux; nothing was changed." }], verification: "UNVERIFIED" };
	}
	const linux = platform === "linux";
	const scoped: Record<string, ServiceJobDef> = {};
	// Operator-configured jobs: their command is read once per invocation from
	// fleet-watch.json; an absent or unusable entry keeps the job UNCONFIGURED, never a crash.
	const operator: Record<string, Exclude<OperatorCommand, { status: "CONFIGURED" }>> = {};
	try {
		for (const name of names) {
			const def = KNOWN_JOBS[name]!;
			const command = def.commandConfigKey === undefined ? null : resolveOperatorCommand(home, def.commandConfigKey);
			if (command !== null && command.status !== "CONFIGURED") operator[name] = command;
			scoped[name] = { ...def, label: serviceLabel(name), ...(command?.status === "CONFIGURED" ? { program: command.program } : {}) };
		}
	} catch {
		return refusal("TEST_LABEL_NAMESPACE_INVALID", `OMP_KIT_TEST_LABEL_NAMESPACE=${process.env.OMP_KIT_TEST_LABEL_NAMESPACE ?? "(unset)"} is not a test namespace`,
			"Set OMP_KIT_TEST_LABEL_NAMESPACE=com.omp-kit.test.<random> in tests and smoke runs only; production leaves it unset.");
	}
	// LOOPCLOSEWIRE1: loop-close is operator-configured like the commandConfigKey jobs, but its
	// config supplies a repo rather than a command, so it resolves here in parallel.
	const loopCloseUnset: Record<string, { status: "UNCONFIGURED" | "INVALID"; reason: string; configPath: string }> = {};
	const loopCloseReady: Record<string, LoopCloseConfig> = {};
	for (const name of names) {
		if (name !== "loop-close") continue;
		const resolved = readLoopCloseConfig(home);
		if (resolved.ok) loopCloseReady[name] = resolved.config;
		else loopCloseUnset[name] = { status: resolved.code === "LOOP_CLOSE_CONFIG_INVALID" ? "INVALID" : "UNCONFIGURED", reason: resolved.message, configPath: resolved.configPath };
	}
	const loopCloseRefusal = (name: string): CliResult => {
		const unset = loopCloseUnset[name]!;
		return refusal(`LOOP_CLOSE_${unset.status === "INVALID" ? "CONFIG_INVALID" : "UNCONFIGURED"}`, `loop-close has no usable config: ${unset.reason}`,
			`Add "loopClose": {"repo": "/absolute/dir"} to ${unset.configPath} (or set LOOP_CLOSE_REPO); nothing was changed.`);
	};
	const unconfiguredRefusal = (name: string): CliResult => {
		const command = operator[name]!;
		const def = KNOWN_JOBS[name]!;
		const code = `${jobCodePrefix(name)}_${command.status === "INVALID" ? "CONFIG_INVALID" : "UNCONFIGURED"}`;
		return refusal(code, `${name} has no usable command: ${command.reason}`,
			`Add "${def.commandConfigKey}": {"argv": ["/absolute/program", "arg", ...], "cwd": "/absolute/dir"} to ${command.configPath}; nothing was changed.`);
	};
	// STABLETCC1: what a rendered job runs. macOS: the service launcher at one path that survives releases (src/service-launcher.ts);
	// elsewhere the stable CLI path, whose symlink chain is fine because only macOS keys consent by path.
	const programFor = (make = false): string => {
		const stable = stableLauncher(home);
		if (linux) return stable;
		const prefix = installPrefix(home);
		const service = serviceLauncherPath(prefix);
		if (make) {
			try { ensureServiceLauncher(prefix); return service; } catch { return stable; }
		}
		if (executableFile(service)) return service;
		try { realpathSync(join(prefix, "bin", "omp-kit")); return service; } catch { return stable; }
	};
	const resolveJob = (name: string) => {
		const job = scoped[name]!;
		const launcher = programFor();
		const watch = job.kind === "watch" ? resolveWatchTarget() : null;
		return { job, launcher, watch };
	};
	if (sub === "list") {
		return { code: 0, data: { overall: "OK", job: names.join(","), jobs: names.map(name => {
			const { job, launcher } = resolveJob(name);
			const installed = platform === "darwin" ? readInstalledPlist(home, job.label) : null;
			const print = platform === "darwin" ? queryPrint(job.label) : null;
			const state = linux ? systemctlState(job, defaultRunner) : null;
			const loaded = print !== null ? launchdLoaded(print) : (state !== null && (state.enabled || state.active));
			return { name, label: job.label, kind: job.kind, launcher, installed: installed !== null, loaded,
				lastExit: print?.lastExit ?? null, last_exit_class: classifyLastExit(print?.lastExit ?? null, job.program !== undefined && job.lockedRun !== true), runs: print?.runs ?? null, last_run_at: readJobFinishedAt(home, name),
				note: loaded && installed === null ? "Loaded in the live domain but not installed by this kit; list inspects without changing it." : null };
		}) }, verification: "UNVERIFIED" };
	}
	if (sub === "install") {
		const dry = request.flags.has("--dry-run");
		const wantPlan = request.flags.has("--plan");
		if (!dry && !wantPlan && !request.flags.has("--apply")) {
			return refusal("INSTALL_REQUIRES_APPLY", `service install ${names[0]} replaces the plist and bootstraps it`,
				"Re-run with --apply --yes, or add --dry-run to preview the render without changing anything.");
		}
		const [name] = names;
		const resolved = resolveJob(name!);
		const { job, watch } = resolved;
		let launcher = resolved.launcher;
		// SENTINELLIVE1: an operator-configured job without its command refuses before any
		// render, backup or bootstrap, so nothing is written.
		if (operator[job.name] !== undefined) return unconfiguredRefusal(job.name);
		// LOOPCLOSEWIRE1: installing an unconfigured loop-close would schedule a job that
		// files into the wrong tracker; refuse before any render, backup or bootstrap.
		if (loopCloseUnset[job.name] !== undefined) return loopCloseRefusal(job.name);
		// CC14: the cc daemon is only offered when its fleet adapter
		// resolves; otherwise the shipped companion stays inert. This gate
		// runs before any plan render so `service install cc --plan` refuses
		// on adapter-absent hosts instead of previewing a dead install.
		if (job.name === "cc") {
			const adapter = resolveFleetAdapter(home, CC_SERVICE_ADAPTER);
			if (!adapter.ok) {
				return refusal("FLEET_ADAPTER_ABSENT", `Daemon job ${job.name} needs the fleet checkout holding ${CC_SERVICE_ADAPTER}: ${adapter.reason}`,
					"Run on the fleet host with the omp-kit checkout present (OMP_KIT_FLEET_ROOT or fleet-watch.json); the shipped companion stays inert without it.");
			}
		}
		// STABLETCC1: the CLI must exist at the stable path; on macOS the rendered program is the service launcher, a copy of the
		// active release made here (an apply) so the job never names a per-release path. A plan or dry run only names it.
		if (!executableFile(stableLauncher(home))) {
			return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
				errors: [{ code: "LAUNCHER_UNAVAILABLE", message: `Stable launcher ${stableLauncher(home)} is missing or not executable`,
					remediation: "Install the kit at the stable path first; no service was changed." }], verification: "UNVERIFIED" };
		}
		// An apply makes the launcher copy; a host with no active release to copy from (a hand-placed CLI, a source run) keeps the stable
		// CLI path, which was the behavior before the launcher and is reported in `program`. An install is never refused for want of it.
		if (!linux && !dry && !wantPlan) launcher = programFor(true);
		if (job.kind === "watch" && !watch) {
			return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
				errors: [{ code: "WATCH_TARGET_UNAVAILABLE", message: "OMP package is not resolvable, so there is nothing for the watcher to watch",
					remediation: "Install OMP, then reinstall the job; no service was changed." }], verification: "UNVERIFIED" };
		}
		if (platform === "linux") {
			const units = renderSystemdUnits(home, job, launcher, watch);
			if (dry) return { code: 0, data: { overall: "UNVERIFIED", job: job.name, dry_run: true, service: units.service, timer: units.timer, path: units.path }, verification: "UNVERIFIED" };
			if (wantPlan) return { code: 0, data: { overall: "UNVERIFIED", job: job.name, plan: true, service: units.service, timer: units.timer, path: units.path }, verification: "UNVERIFIED" };
			// PIPELINE1: installDisabled jobs are written Disabled and never enabled or started.
			const result = job.installDisabled === true
				? installSystemdDisabled(home, job, units, defaultRunner, request.flags.has("--replace"))
				: installSystemd(home, job, units, defaultRunner, request.flags.has("--replace"));
			return { code: result.ok ? 0 : 1, data: { overall: result.ok ? (result.changed ? "CHANGED" : "OK") : "FINDINGS", job: job.name, ...result }, verification: "UNVERIFIED",
				errors: result.ok ? [] : [{ code: result.error ?? "INSTALL_FAILED", message: result.detail, remediation: "Check systemctl output and rerun." }] };
		}
		const installed = readInstalledPlist(home, job.label);
		if (dry) {
			const plan = planInstall(home, job, launcher, watch, installed);
			return { code: 0, data: { overall: "UNVERIFIED", job: job.name, label: job.label, dry_run: true, changed: !plan.alreadyInstalled, backup: plan.backup, diff: plan.diff, plist: plan.plist }, verification: "UNVERIFIED" };
		}
		if (wantPlan) {
			const rendered = planInstall(home, job, launcher, watch, installed);
			return { code: 0, data: { overall: "UNVERIFIED", job: job.name, label: job.label, plan: true, changed: !rendered.alreadyInstalled, backup: rendered.backup, diff: rendered.diff, plist: rendered.plist, ...(job.program ? { program: job.program } : {}) }, verification: "UNVERIFIED" };
		}
		// PIPELINE1: installDisabled jobs are written with <key>Disabled</key>, launchctl disable runs,
		// and the job is never bootstrapped or enabled. Enable stays a separate operator act.
		const result = job.installDisabled === true
			? installServiceDisabled(home, job, launcher, watch, installed, queryPrint(job.label), defaultRunner, request.flags.has("--replace"))
			: installService(home, job, launcher, watch, installed, queryPrint(job.label), defaultRunner,
				request.flags.has("--replace"), request.flags.has("--preserve-disabled"));
		return { code: result.ok ? 0 : 1, data: { overall: result.ok ? (result.changed ? "CHANGED" : "OK") : "FINDINGS", job: job.name, label: job.label, program: launcher, ...result }, verification: "UNVERIFIED",
			errors: result.ok ? [] : [{ code: result.error ?? "INSTALL_FAILED", message: result.detail, remediation: "Check launchctl output and rerun; a backup was kept when a plist was replaced." }] };
	}
	if (sub === "uninstall") {
		if (!request.flags.has("--dry-run") && !request.flags.has("--apply")) {
			return refusal("UNINSTALL_REQUIRES_APPLY", `service uninstall ${names[0]} boots out the job and moves its plist to backup`,
				`Inspect with omp-kit service status ${names[0]} --json; uninstall has no preview. To request removal, run omp-kit service uninstall ${names[0]} --apply --yes.`);
		}
		const [name] = names;
		const job = scoped[name!]!;
		if (linux) {
			if (request.flags.has("--dry-run")) {
				return { code: 0, data: { overall: "UNVERIFIED", job: job.name, dry_run: true }, verification: "UNVERIFIED" };
			}
		const result = uninstallSystemd(home, job, defaultRunner);
		return { code: 0, data: { overall: result.changed ? "CHANGED" : "OK", job: job.name, label: job.label, changed: result.changed, backup: result.backup, detail: result.detail, already_absent: result.alreadyAbsent }, verification: "UNVERIFIED" };
		}
		if (request.flags.has("--dry-run")) {
			const installed = readInstalledPlist(home, job.label);
			return { code: 0, data: { overall: "UNVERIFIED", job: job.name, label: job.label, dry_run: true, already_absent: installed === null }, verification: "UNVERIFIED" };
		}
		const result = uninstallService(home, job, defaultRunner, request.flags.has("--purge-logs"));
		return { code: result.ok ? 0 : 1, data: { overall: result.ok ? (result.changed ? "CHANGED" : "OK") : "FINDINGS",
			job: job.name, label: job.label, changed: result.changed, backup: result.backup, detail: result.detail, already_absent: result.alreadyAbsent },
			errors: result.ok ? [] : [{ code: result.error ?? "UNINSTALL_FAILED", message: result.detail, remediation: "Check launchd registration before retrying." }],
			verification: "UNVERIFIED" };
	}
	if (sub === "status") {
		const rows = names.map(name => {
			const job = scoped[name!]!;
			let row: Record<string, unknown> & { loaded: boolean | null; installed: boolean };
			let liveness: string;
			if (linux) {
				const state = systemctlState(job, defaultRunner);
				row = { name, label: job.label, installed: state.fragmentPath !== null, loaded: state.enabled || state.active,
					query_ok: true, query_error: null,
					state: state.active ? "active" : state.enabled ? "enabled" : "absent", fragmentPath: state.fragmentPath, lastExit: null, last_exit_class: classifyLastExit(null, job.program !== undefined && job.lockedRun !== true), runs: null, last_run_at: readJobFinishedAt(home, name) };
				liveness = state.active ? "LIVE" : "DEAD";
			} else {
				const installed = readInstalledPlist(home, job.label);
				const print = queryPrint(job.label);
				const loaded = launchdLoaded(print);
				row = { name, label: job.label, installed: installed !== null, loaded,
					query_ok: print.query_ok, query_error: print.query_error,
					state: print.state, pid: print.pid, runs: print.runs, lastExit: print.lastExit, last_exit_class: classifyLastExit(print.lastExit, job.program !== undefined && job.lockedRun !== true), loaded_plist: print.path, last_run_at: readJobFinishedAt(home, name) };
				liveness = daemonLiveness({ loaded, pid: print.pid, query_error: print.query_error });
			}
			const loopUnset = loopCloseUnset[name];
			if (loopUnset !== undefined) {
				row.configured = loopUnset.status;
				row.config_reason = loopUnset.reason;
				if (!row.installed && row.loaded !== true) {
					row.state = "UNCONFIGURED";
					liveness = "UNKNOWN";
				}
			} else if (name === "loop-close") {
				row.configured = "CONFIGURED";
			} else {
				const unconfigured = operator[name];
				if (unconfigured !== undefined) {
					row.configured = unconfigured.status;
					row.config_reason = unconfigured.reason;
					// Never installed and not running: there is nothing to supervise. A sentinel run outside
					// the supervisor is invisible here, so liveness is UNKNOWN, not DEAD.
					if (!row.installed && row.loaded !== true) {
						row.state = "UNCONFIGURED";
						liveness = "UNKNOWN";
					}
				} else if (job.commandConfigKey !== undefined) {
					row.configured = "CONFIGURED";
				}
			}
			if (job.kind === "daemon") row.liveness = liveness;
			return row;
		});
		const down = rows.some(row => row.loaded === false && row.state !== "UNCONFIGURED");
		return { code: down ? 1 : 0, data: { overall: down ? "FINDINGS" : "OK", job: names.join(","), status: rows }, verification: "UNVERIFIED" };
	}
	if (sub === "doctor") {
		if (request.flags.has("--fix") && !request.flags.has("--apply")) {
			return refusal("FIX_REQUIRES_APPLY", "doctor --fix changes plists and logs",
				"Re-run with --fix --apply --yes; without --apply this is a read-only report.");
		}
		if (request.flags.has("--fix")) {
			const stateRoot = receiptStateRoot();
			const issue = stateRoot ? inspectStateRoot(stateRoot) : null;
			if (issue) return stateRootRefusal(issue);
		}
		const allChecks: ServiceCheck[] = [];
		let fixed = 0;
		for (const name of names) {
			const job = scoped[name!]!;
			const loopUnset = loopCloseUnset[name!];
			if (loopUnset !== undefined) {
				// No repo to run in; --fix never installs an unconfigured job.
				allChecks.push({ id: "configured", status: "WARN", job: name,
					message: `${name} is ${loopUnset.status}: ${loopUnset.reason}`,
					remediation: `Add "loopClose": {"repo": "/absolute/dir"} to ${loopUnset.configPath}, then run omp-kit service install ${name} --apply --yes.` });
				continue;
			}
			const unconfigured = operator[name!];
			if (unconfigured !== undefined) {
				// No command to render or compare; --fix never installs an unconfigured job.
				const check: ServiceCheck = { id: "configured", status: "WARN",
					message: `${name} is ${unconfigured.status}: ${unconfigured.reason}`,
					remediation: `Add "${job.commandConfigKey}": {"argv": [...], "cwd": "..."} to ${unconfigured.configPath}, then run omp-kit service install ${name} --apply --yes.` };
				allChecks.push({ ...check, job: name });
				continue;
			}
			const launcher = programFor();
			const watch = job.kind === "watch" ? resolveWatchTarget() : null;
			const checks = linux
				? checkServiceLinux({ home, job, launcher, unit: `omp-kit-${name}.service`, timer: null, pathUnit: null,
					renderedService: renderSystemdUnits(home, job, launcher, watch).service, ...systemctlState(job, defaultRunner) })
				: checkService({ home, job, launcher, watch, installed: readInstalledPlist(home, job.label), print: queryPrint(job.label),
					rendered: renderLaunchdPlist(home, job, launcher, watch).text });
			if (request.flags.has("--fix")) {
				const drifted = checks.find(check => check.id === "plist-matches-renderer" || check.id === "unit-matches-renderer");
				const missing = checks.find(check => (check.id === "plist-present" || check.id === "unit-present") && check.status === "FAIL");
				const unloaded = checks.find(check => check.id === "loaded" && check.status === "FAIL");
				if ((drifted && drifted.status !== "PASS") || missing || unloaded) {
					const installed = linux ? null : readInstalledPlist(home, job.label);
					if (!linux) { try { ensureServiceLauncher(installPrefix(home)); } catch { /* installService below reports a launcher that is still missing */ } }
					const result = linux
						? job.installDisabled === true
							? installSystemdDisabled(home, job, renderSystemdUnits(home, job, launcher, watch), defaultRunner)
							: installSystemd(home, job, renderSystemdUnits(home, job, launcher, watch), defaultRunner)
						: job.installDisabled === true
							? installServiceDisabled(home, job, launcher, watch, installed, queryPrint(job.label), defaultRunner, false)
							: installService(home, job, launcher, watch, installed, queryPrint(job.label), defaultRunner, false, true);
					if (result.ok && !result.skipped) fixed++;
				}
				for (const path of oversizedOwnLogs(home, job)) {
					try {
						renameSync(path, `${path}.1`);
						fixed++;
					} catch { /* rotation failure stays a finding */ }
				}
			}
			allChecks.push(...checks.map(check => ({ ...check, job: name })));
		}
		const failed = allChecks.filter(check => check.status === "FAIL").length;
		const warned = allChecks.filter(check => check.status === "WARN").length;
		return { code: failed > 0 || warned > 0 ? 1 : 0,
			data: { overall: failed > 0 || warned > 0 ? "FINDINGS" : "OK", job: names.join(","), fixed, checks: allChecks }, verification: "UNVERIFIED" };
	}
	if (sub === "logs") {
		const [name] = names;
		const job = scoped[name!]!;
		const count = Number(request.flags.get("-n") ?? 50);
		const file = join(home, "Library", "Logs", "omp-kit", request.flags.has("--errors") ? `${job.name}.err.log` : `${job.name}.out.log`);
		let text: string;
		try {
			const lines = readFileSync(file, "utf8").split("\n");
			text = (Number.isSafeInteger(count) && count > 0 ? lines.slice(-count) : lines).join("\n");
		} catch {
			return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
				errors: [{ code: "LOGS_UNAVAILABLE", message: `Log file ${file} is absent or unreadable`,
					remediation: "Install and run the job first; nothing was changed." }], verification: "UNVERIFIED" };
		}
		return { code: 0, data: { overall: "OK", job: job.name, text }, verification: "UNVERIFIED" };
	}

	if (sub === "run") {
		const [name] = names;
		const job = scoped[name!]!;
		const root = receiptStateRoot();
		const jobsDir = root ? join(root, "jobs") : join(home, ".local", "state", "omp-kit", "jobs");
		// NFSPROBE1: the reaper's mount probe is this binary opening one mount point and exiting; it takes no lock and writes no state.
		const mountProbePath = process.env.OMP_KIT_SCRATCH_PROBE;
		if (mountProbePath !== undefined && job.name === "scratch-reaper") {
			try {
				realpathSync(mountProbePath);
				readdirSync(mountProbePath);
				return { code: 0, data: { overall: "OK", job: job.name, probe: mountProbePath }, verification: "UNVERIFIED" };
			} catch (error) {
				return { code: 2, data: { overall: "UNVERIFIED", job: job.name, probe: mountProbePath, error: error instanceof Error ? error.message : String(error) }, verification: "UNVERIFIED" };
			}
		}
		// OVNFSTRACK1: native tool-update body. It holds the run lock itself and does its own
		// high-load swap deferral (binary + skill even when loaded, swap deferred). lockedRun stays
		// true so the supervisor path remains `service run tool-update`.
		if (job.name === "tool-update") return await runToolUpdateService(home, jobsDir, job);
		// SENTINELLIVE1: a configured-command job is executed by launchd/systemd directly from its
		// rendered argv. A hand `service run` would start a second, unsupervised copy (the failure
		// this job exists to end), so it is refused; the supervisor is the only runner.
		// CLOSEPASS1b: a lockedRun job is the exception; its supervisor runs this path, and the run lock
		// held here is what keeps a hand run or an overlapping tick from starting a second copy.
		// IMSGRUN1 (ompkit-1ra0d.240): only a configured-command job (commandConfigKey) runs here. A
		// lockedRun job with a native body (imessage-bridge, imessage-brief) has no program and falls
		// through to its body below; sending it here crashed every tick on job.program.argv.
		if (job.lockedRun === true && job.commandConfigKey !== undefined) {
			if (operator[job.name] !== undefined) return unconfiguredRefusal(job.name);
			return runLockedConfiguredJob(home, jobsDir, { ...job, program: job.program! });
		}
		if (job.commandConfigKey !== undefined) {
			return refusal(`${jobCodePrefix(job.name)}_SUPERVISED`, `${job.name} runs only under its service supervisor, from the configured ${job.commandConfigKey} argv`,
				`Install it with omp-kit service install ${job.name} --apply --yes and read omp-kit service status ${job.name}; no process was started.`);
		}
		// SVC1 run gates, in order: off switch, single-flight, load gate. The
		// time cap applies where the job body runs below. Daemons take a
		// separate path: one-instance flock for the process lifetime, with
		// the second concurrent holder refused ALREADY_RUNNING (exit 75).
		const off = readJobOff(join(home, ".local", "state", "omp-kit", `${job.name}.off`));
		if (off.disabled) {
			return { code: 0, data: { overall: "OK", job: job.name, status: "OFF", ...(off.reason ? { reason: off.reason } : {}) }, verification: "UNVERIFIED" };
		}
		if (job.kind === "daemon") {
			const adapter = resolveFleetAdapter(home, CC_SERVICE_ADAPTER);
			if (!adapter.ok) {
				return refusal("FLEET_ADAPTER_ABSENT", `Daemon job ${job.name} needs the fleet checkout holding ${CC_SERVICE_ADAPTER}: ${adapter.reason}`,
					"Run on the fleet host with the omp-kit checkout present (OMP_KIT_FLEET_ROOT or fleet-watch.json); the shipped companion stays inert without it.");
			}
			const held = acquireDaemonLock(jobsDir, job.name);
			if (held.status !== "ACQUIRED") {
				return { code: DAEMON_HELD_EXIT, data: { overall: "BUSY", job: job.name, status: "ALREADY_RUNNING" },
					errors: [{ code: "ALREADY_RUNNING", message: `Another ${job.name} instance holds the one-instance lock`,
						remediation: "Do not start a second instance; inspect the running one." }], verification: "UNVERIFIED" };
			}
			if (job.name === "cc") return runCcService(home, adapter.adapter, held.lock);
			held.lock.release();
			return refusal("SERVICE_BODY_UNIMPLEMENTED", `No service body is implemented for ${job.name}`,
				"Do not activate this job until its producer is wired; no matcher was substituted.");
		}
		const cacheClaim = process.env.OMP_KIT_CACHE_RETAIN_CLAIM;
		if (cacheClaim !== undefined) return runCacheRetainWorker(job.name, home, jobsDir, cacheClaim);
		const scratchClaim = process.env.OMP_KIT_SCRATCH_CLAIM;
		if (scratchClaim !== undefined) {
			const keeper = readRunClaim(jobsDir, job.name);
			if (job.name !== "scratch-reaper" || keeper === null || keeper.pid !== process.ppid
				|| claimIncarnation(keeper) !== scratchClaim || typeof process.send !== "function") {
				return refusal("SCRATCH_KEEPER_CHANGED", "The scratch worker is not bound to its current service keeper",
					"Run service run scratch-reaper normally; no scratch work was performed.");
			}
			delete process.env.OMP_KIT_SCRATCH_CLAIM;
			try { return runScratchReaperBody(home); }
			finally { process.disconnect?.(); }
		}
		const delegatedClaim = process.env.OMP_KIT_FLEET_LESSONS_CLAIM;
		if (delegatedClaim !== undefined) {
			const keeper = readRunClaim(jobsDir, job.name);
			if (job.name !== "fleet-lessons" || keeper === null || keeper.pid !== process.ppid
				|| claimIncarnation(keeper) !== delegatedClaim) {
				return refusal("FLEET_LESSONS_KEEPER_CHANGED", "The producer child is not bound to its current service keeper",
					"Run service run fleet-lessons normally; no producer work was performed.");
			}
			const kitRoot = kitIdentity().release.root;
			if (root === null || kitRoot === null) {
				return refusal("FLEET_LESSONS_ROOT_UNAVAILABLE", "The producer needs a canonical kit and private state root",
					"Run from a qualified kit release with absolute HOME and XDG_STATE_HOME.");
			}
			try {
				const produced = runFleetLessonsOnce({ kitRoot, home, stateRoot: dirname(root) });
				return { code: produced.status === "OK" ? 0 : 1,
					data: { overall: produced.status === "OK" ? "OK" : "FINDINGS", job: job.name,
						producer_status: produced.status, report_schema: produced.report.schema,
						report_path: produced.report_path, archive_path: produced.archive_path, blockers: produced.blockers },
					verification: "UNVERIFIED" };
			} catch (error) {
				return { code: 1, data: { overall: "FINDINGS", job: job.name },
					errors: [{ code: "FLEET_LESSONS_FAILED", message: error instanceof Error ? error.message : String(error),
						remediation: "Inspect the configured lesson inputs and producer state; the producer did not complete." }],
					verification: "UNVERIFIED" };
			}
		}
		try {
			mkdirSync(jobsDir, { recursive: true, mode: 0o700 });
		} catch { /* acquireRunLock reports unusable directories */ }
		// OMP_KIT_LOAD_OVERRIDE is a test-only seam (load1/ncpu); production reads the machine.
		// ompkit-reaper-disk-admission-747za: no load gate on service runs — every admitted run does its
		// work at any load. load1/ncpu below is recorded on receipts only, never a stop.
		const loadOverride = process.env.OMP_KIT_LOAD_OVERRIDE;
		let load1: number, ncpu: number;
		if (loadOverride !== undefined) {
			const parts = loadOverride.split("/");
			load1 = Number(parts[0]);
			ncpu = Number(parts[1] ?? "");
		} else {
			const loads = loadavg();
			load1 = loads[0] ?? 0;
			ncpu = cpus().length;
		}
		const claimed = acquireRunLock(jobsDir, job.name);
		if (claimed.status !== "ACQUIRED") {
			const receipt = { started_at: new Date().toISOString(), finished_at: new Date().toISOString(), exit: OVERLAP_EXIT, omp_version: null, status: "SKIPPED-OVERLAP", load1, ncpu };
			if (!recordJobReceipt(home, job.name, receipt)) {
				return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
					errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
						remediation: "Repair the state root; the job did not run." }], verification: "UNVERIFIED" };
			}
			return { code: OVERLAP_EXIT, data: { overall: "OK", job: job.name, status: "SKIPPED-OVERLAP", holder_age_ms: claimed.holderAgeMs, receipt }, verification: "UNVERIFIED" };
		}
		const lock = claimed.lock;
		const runLoad = { load1, ncpu };
		// ompkit-bj08.5: holder incarnation at gate time; bodies re-read the
		// claim and refuse when the lock changed hands in between.
		const gateClaim = readRunClaim(jobsDir, job.name);
		const gateVersion = gateClaim === null ? null : claimIncarnation(gateClaim);
		// ompkit-bj08.5: bind the lock holder incarnation across the gate-to-body
		// gap; a changed or unreadable claim refuses with zero effects.
		// ompkit-bj08.5 [d]: authority and launchers are re-read here, at the
		// mutation boundary — never constants. The off switch is re-read
		// because a pause declared after the pre-lock check (line ~2520)
		// must still refuse; an off marker appearing in the gap yields OFF
		// here and the SKIPPED-ADMISSION receipt below. The launcher set is
		// observed via ps, not derived from the keeper claim, so a live
		// second launcher outside the claim refuses. An unobservable ps
		// snapshot confirms nothing (fail-closed). Generations stay
		// temporal: gate-time versus body-time incarnations of the claim.
		const bodyClaim = readRunClaim(jobsDir, job.name);
		const bodyVersion = bodyClaim === null ? null : claimIncarnation(bodyClaim);
		const bodyOff = readJobOff(join(home, ".local", "state", "omp-kit", `${job.name}.off`));
		const bodyLaunchers = observeServiceLaunchers(defaultRunner, job.name, { home, stateRoot: dirname(jobsDir) });
		const runAdmission: AdmissionInput = {
			launcherBinding: "keeper",
			authority: bodyOff.disabled ? "OFF" : "ACTIVE",
			authorityConfirmed: "launchers" in bodyLaunchers,
			authorityGeneration: bodyVersion,
			launchers: "launchers" in bodyLaunchers ? bodyLaunchers.launchers : [],
			keeper: bodyClaim === null ? null : { pid: bodyClaim.pid, command: `service run ${job.name}` },
			packet: { action: "service-run", ownedAction: "service-run", generation: gateVersion },
			governedActions: ["service-run"],
		};
		if (admitActuator(runAdmission).verdict === "REFUSE") {
			lock.release();
			const admissionReceipt = { started_at: new Date().toISOString(), finished_at: new Date().toISOString(), exit: OVERLAP_EXIT, omp_version: null, status: "SKIPPED-ADMISSION", ...runLoad };
			if (!recordJobReceipt(home, job.name, admissionReceipt)) {
				return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
					errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
						remediation: "Repair the state root; the job did not run." }], verification: "UNVERIFIED" };
			}
			return { code: OVERLAP_EXIT, data: { overall: "OK", job: job.name, status: "SKIPPED-ADMISSION", receipt: admissionReceipt }, verification: "UNVERIFIED" };
		}
		// OMP_KIT_RUN_CAP_MS is a test-only seam; production uses RUN_TIME_CAPS_MS.
		const capOverride = Number(process.env.OMP_KIT_RUN_CAP_MS);
		const capMs = Number.isFinite(capOverride) && capOverride > 0 ? capOverride : (RUN_TIME_CAPS_MS[job.name] ?? 600_000);
		const childEnv: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") childEnv[key] = value;
		if (job.name === "load-watch") {
			const stateRoot = join(process.env.XDG_STATE_HOME ?? join(home, ".local", "state"), "omp-kit", "load");
			const report = await runLoadWatch(stateRoot).finally(() => lock.release());
			const alert = loadAlert(report);
			const alerted = alert === null ? null : notifyJobFailure({ title: "omp-kit: machine overloaded", message: alert,
				platform: process.platform, run: defaultRunner, notifySendPresent: Bun.which("notify-send") !== null });
			return { code: 0, data: { overall: report.verdict, job: job.name, ...report, alert, alerted }, verification: "UNVERIFIED" };
 		}
		if (job.name === "imessage-bridge") {
			const started = new Date().toISOString();
			const fail = (code: number, overall: "OK" | "FINDINGS" | "UNAVAILABLE", receipt: Record<string, unknown>, errors?: { code: string; message: string; remediation: string }[]): CliResult => {
				lock.release();
				if (!recordJobReceipt(home, job.name, receipt)) {
					return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
						errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
							remediation: "Repair the state root; the bridge tick did not record." }], verification: "UNVERIFIED" };
				}
				return { code, data: { overall, job: job.name, ...receipt }, ...(errors ? { errors } : {}), verification: "UNVERIFIED" };
			};
			const resolved = readBridgeConfig(home);
			if (!resolved.ok) {
				return fail(1, "FINDINGS", { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 1, omp_version: null, status: resolved.code },
					[{ code: resolved.code, message: resolved.message, remediation: resolved.remediation }]);
			}
			const bin = findImsgBin();
			if (bin === null) {
				return fail(3, "UNAVAILABLE", { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 3, omp_version: null, status: "IMSG_UNAVAILABLE" },
					[{ code: "IMSG_UNAVAILABLE", message: "imessage-bridge needs the native imsg binary, which is not on PATH",
						remediation: "Install imsg (brew install steipete/tap/imsg); the next tick retries. Install itself is unaffected." }]);
			}
			const poll = await pollBridge({ home, config: resolved.config, imsgBin: bin, deliver: bridgeDeliver(home, resolved.config) });
			if (poll.status !== "OK") {
				return fail(1, "FINDINGS", { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 1, omp_version: null, ...poll.receipt },
					[{ code: poll.status, message: `imessage-bridge tick ended ${poll.status}`, remediation: "Read the receipt; the cursor still guards redelivery." }]);
			}
			// RESTORENOTICE1: the notice never changes the tick's exit status; only the receipt records it.
			const restore = await readRestoreNotice(home, resolved.config, bin);
			return fail(0, "OK", { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 0, omp_version: null, ...poll.receipt, markers: poll.markers, restore_notice: restore });
		}
		if (job.name === "imessage-brief") {
			const started = new Date().toISOString();
			const resolved = readBridgeConfig(home);
			lock.release();
			if (!resolved.ok) {
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 1, omp_version: null, status: resolved.code };
				if (!recordJobReceipt(home, job.name, receipt)) {
					return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
						errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
							remediation: "Repair the state root; the brief did not record." }], verification: "UNVERIFIED" };
				}
				return refusal(resolved.code, resolved.message, resolved.remediation);
			}
			const bin = findImsgBin();
			if (bin === null) {
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 3, omp_version: null, status: "IMSG_UNAVAILABLE" };
				recordJobReceipt(home, job.name, receipt);
				return { code: 3, data: { overall: "UNAVAILABLE", job: job.name, receipt },
					errors: [{ code: "IMSG_UNAVAILABLE", message: "imessage-brief needs the native imsg binary, which is not on PATH",
						remediation: "Install imsg (brew install steipete/tap/imsg); the next tick retries." }], verification: "UNVERIFIED" };
			}
			const brief = runBrief({ home, config: resolved.config, imsgBin: bin });
			const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: brief.sent ? 0 : 1, omp_version: null, ...brief.receipt, counts: brief.counts };
			if (!recordJobReceipt(home, job.name, receipt)) {
				return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
					errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
						remediation: "Repair the state root; the brief did not record." }], verification: "UNVERIFIED" };
			}
			if (!brief.sent) {
				return { code: 1, data: { overall: "FINDINGS", job: job.name, ...brief.receipt, counts: brief.counts, receipt },
					errors: [{ code: String(brief.receipt.status), message: "The daily brief was not sent", remediation: "Read the receipt; nothing was recorded." }], verification: "UNVERIFIED" };
			}
			return { code: 0, data: { overall: "OK", job: job.name, ...brief.receipt, counts: brief.counts, keys: brief.keys, receipt }, verification: "UNVERIFIED" };
		}
 		if (job.name === "ci-poller") {
			// MAINREDP0: the body lives in main-red.ts (1c owns it); the
			// branch only releases the lock through the job runner.
			return runCiPollerServiceJob(home, job.name, () => lock.release(),
				(name) => dispatchServiceTick(name, { home, nowMs: Date.now(),
					run: (argv, options) => runBounded(argv, { deadline_s: options.deadline_s, max_output_bytes: options.max_output_bytes }).then(result => ({ rc: result.rc, stdout: result.stdout, stderr: result.stderr })) }));
		}
		if (job.name === "claude-save") {
			let config;
			try { config = claudeSaveServiceConfig(home, process.env); }
			catch (error) {
				lock.release();
				return refusal("CLAUDE_SAVE_CONFIG", error instanceof Error ? error.message : String(error),
					`Fix ${claudeSaveUserConfigPath(home)}: a JSON object whose "branches" and "gitlinks" are string arrays.`);
			}
			const gitleaksBin = Bun.which("gitleaks");
			const gitleaks = gitleaksBin === null ? undefined : (request: GitleaksScanRequest) => runGitleaksScan(gitleaksBin, request);
			const result = await runClaudeSaveJob(config, { gitleaks,
				notify: message => notifyJobFailure({ title: "omp-kit claude-save", message, platform: process.platform, run: defaultRunner, notifySendPresent: Bun.which("notify-send") !== null }) });
			lock.release();
			const overall = result.status === "FAILED" ? "FINDINGS" : result.status === "REFUSED" ? "REFUSED" : "OK";
			return { code: result.status === "FAILED" || result.status === "REFUSED" ? 1 : 0, data: { overall, job: job.name, ...result }, verification: "UNVERIFIED" };
		}
		if (job.name === "am-retain") {
			const started = new Date().toISOString();
			const recordPath = join(jobsDir, "am-retain.log.jsonl");
			try {
				const storageRoot = agentMailRetentionRoot(process.env.AGENT_MAIL_STORAGE_ROOT);
				if (storageRoot === null) {
					return refusal("AM_RETAIN_ROOT_REQUIRED", "Agent Mail retention has no explicitly selected storage root",
						"Set AGENT_MAIL_STORAGE_ROOT when installing or running am-retain; read am doctor locks --json for Agent Mail's storage_root.");
				}
				const retention = retainAgentMailRotations(storageRoot, recordPath);
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 0,
					omp_version: null, status: "OK", retention };
				if (!recordJobReceipt(home, job.name, receipt)) {
					return { code: 3, data: { overall: "UNAVAILABLE", job: job.name, record_path: recordPath },
						errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Retention completed but its job receipt could not be written",
							remediation: "Read the durable deletion journal before retrying; do not infer that nothing was removed." }], verification: "UNVERIFIED" };
				}
				return { code: 0, data: { overall: "OK", job: job.name,
					status: retention.removed.length ? "CHANGED" : "UNCHANGED", ...retention,
					receipt_path: jobReceiptPath(home, job.name) }, verification: "UNVERIFIED" };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 1,
					omp_version: null, status: "FAILED", record_path: recordPath, message };
				const receiptWritten = recordJobReceipt(home, job.name, receipt);
				return { code: 1, data: { overall: "FINDINGS", job: job.name, record_path: recordPath, receipt_written: receiptWritten },
					errors: [{ code: "AM_RETAIN_FAILED", message,
						remediation: "Inspect the selected store and deletion journal; unsafe paths and unrecorded deletions are refused." }], verification: "UNVERIFIED" };
			} finally { lock.release(); }
		}
		if (job.name === "session-retain") {
			const started = new Date().toISOString();
			const recordPath = join(jobsDir, "session-retain.log.jsonl");
			try {
				const retention = retainOmpSessions(home, ccStateDir(home), recordPath);
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 0,
					omp_version: null, status: "OK", retention };
				if (!recordJobReceipt(home, job.name, receipt)) {
					return { code: 3, data: { overall: "UNAVAILABLE", job: job.name, record_path: recordPath },
						errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Retention completed but its job receipt could not be written",
							remediation: "Inspect the durable session deletion journal before retrying; do not infer that nothing was removed." }], verification: "UNVERIFIED" };
				}
				return { code: 0, data: { overall: "OK", job: job.name,
					status: retention.removed.length ? "CHANGED" : "UNCHANGED", ...retention,
					receipt_path: jobReceiptPath(home, job.name) }, verification: "UNVERIFIED" };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 1,
					omp_version: null, status: "FAILED", record_path: recordPath, message };
				const receiptWritten = recordJobReceipt(home, job.name, receipt);
				return { code: 1, data: { overall: "FINDINGS", job: job.name, record_path: recordPath, receipt_written: receiptWritten },
					errors: [{ code: "SESSION_RETAIN_FAILED", message,
						remediation: "Inspect the CC session cursor, source tick, and session tree; unverified transcripts are retained." }], verification: "UNVERIFIED" };
			} finally { lock.release(); }
		}
		if (job.name === "cache-retain") {
			try {
				if (bodyVersion === null) return refusal("CACHE_RETAIN_KEEPER_CHANGED", "The cache job has no current keeper incarnation",
					"Retry the ordinary service run; no cache work was performed.");
				return await runCacheRetainJob(home, jobsDir, bodyVersion, capMs, childEnv, runLoad);
			} finally { lock.release(); }
		}
		if (job.name === "close-pass") return await runClosePassService(home, jobsDir, job, lock, runLoad);
		if (job.name === "loop-close") {
			// LOOPCLOSEWIRE1: without an explicitly configured repo the job refuses
			// instead of filing into $HOME.
			const configured = loopCloseReady[job.name];
			if (configured === undefined) {
				lock.release();
				return loopCloseRefusal(job.name);
			}
			const started = new Date().toISOString();
			let result;
			try {
				result = await runLoopClose({
					ledgerPath: process.env.LOOP_CLOSE_LEDGER ?? gateEventsPath(process.env, home),
					statePath: join(root, "loop-close.json"), home, repo: configured.repo,
					actor: process.env.AGENT_NAME ?? "loop-close", env: childEnv, capMs,
				});
			} catch (error) {
				lock.release();
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 1, omp_version: null, status: "FAILED" };
				if (!recordJobReceipt(home, job.name, receipt)) {
					return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
						errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
							remediation: "Repair the state root; the loop-close run did not record." }], verification: "UNVERIFIED" };
				}
				return { code: 1, data: { overall: "FINDINGS", job: job.name, receipt }, verification: "UNVERIFIED",
					errors: [{ code: "LOOP_CLOSE_FAILED", message: error instanceof Error ? error.message : String(error),
						remediation: "Read the receipt; the aborted run filed nothing." }] };
			}
			lock.release();
			const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: result.ok ? 0 : 1, omp_version: null, status: result.ok ? "OK" : "FINDINGS" };
			if (!recordJobReceipt(home, job.name, receipt)) {
				return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
					errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
						remediation: "Repair the state root; the loop-close run may already have filed." }], verification: "UNVERIFIED" };
			}
			return { code: result.ok && result.findings.length === 0 ? 0 : 1, data: { overall: result.ok && result.findings.length === 0 ? "OK" : "FINDINGS", job: job.name, ...result, receipt }, verification: "UNVERIFIED",
				errors: result.ok && result.findings.length === 0 ? [] : [{ code: "LOOP_CLOSE_FINDINGS",
					message: `${result.summary}; findings: ${result.findings.slice(0, 3).join("; ")}`,
					remediation: "Read the summary row and findings; rerun after repairing the named input." }] };
		}
		if (job.name === "rch-reclaim-schedule") return import("./rch/reclaim-schedule.ts").then(m => m.runRchReclaimService(home, recordJobReceipt, runLoad)).finally(() => lock.release()); if (job.name === "watcher-health") return import("./watcher-health-service.ts").then(m => m.runWatcherHealthService(home, recordJobReceipt, runLoad)).finally(() => lock.release());
		const launcher = stableLauncher(home);
		if (!executableFile(launcher)) {
			lock.release();
			return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
				errors: [{ code: "LAUNCHER_UNAVAILABLE", message: `Stable launcher ${launcher} is missing or not executable`,
					remediation: "Install the kit at the stable path first; the job did not run." }], verification: "UNVERIFIED" };
		}
		if (job.name === "kit-update") {
			const enabled = process.env.OMP_KIT_UPDATE_ENABLED === "1";
			const indexPath = process.env.OMP_KIT_UPDATE_INDEX, archivePath = process.env.OMP_KIT_UPDATE_ARCHIVE;
			const version = process.env.OMP_KIT_UPDATE_VERSION, sourceTag = process.env.OMP_KIT_UPDATE_SOURCE_TAG;
			const repo = process.env.OMP_KIT_UPDATE_REPO;
			const pollConfigured = process.env.OMP_KIT_UPDATE_POLL === "github" && !!repo && KIT_UPDATE_REPO_PATTERN.test(repo);
			const staticConfigured = !!indexPath && !!archivePath && !!version && !!sourceTag;
			if (!staticConfigured && !pollConfigured) { lock.release(); return refusal("KIT_UPDATE_JOB_CONFIG", "kit-update needs OMP_KIT_UPDATE_INDEX, ARCHIVE, VERSION and SOURCE_TAG, or OMP_KIT_UPDATE_POLL=github with OMP_KIT_UPDATE_REPO=owner/repo", "Set the certified local release inputs or the poll inputs, or leave the job disabled."); }
			const identity = kitIdentity();
			if (!identity.release.root) { lock.release(); return refusal("KIT_UPDATE_JOB_UNAVAILABLE", "An installed kit release is required for kit-update", "Install a certified kit release before enabling the job."); }
			const platform = { os: process.platform === "darwin" ? "darwin" as const : "linux" as const, arch: process.arch === "arm64" ? "arm64" as const : "x64" as const, libc: process.platform === "darwin" ? "none" as const : "gnu" as const };
			const result = await runKitUpdateJob({ enabled, prefix: dirname(dirname(identity.release.root)), stateRoot: receiptStateRoot() ?? "", home: process.env.HOME ?? "", platform, pollRelease: async () => (staticConfigured ? { indexPath: indexPath!, archivePath: archivePath!, version: version!, sourceTag: sourceTag! } : null) }, { notify: message => notifyJobFailure({ title: "omp-kit update", message, platform: process.platform, run: defaultRunner, notifySendPresent: Bun.which("notify-send") !== null }) });
			lock.release();
			const overall = kitUpdateJobOverall(result);
			return { code: overall === "FINDINGS" || result.status === "REFUSED" ? 1 : 0, data: { overall, job: job.name, ...result }, verification: "UNVERIFIED" };
		}
		if (job.name === "fleet-flush") {
			const report = flushPending(liveFleetIo(), true);
			try { logFlushReport(fleetFlushLogPath(home), report, Date.now()); } catch {}
			lock.release();
			return { code: report.overall === "UNAVAILABLE" ? 3 : report.liveset_code || report.panes.some(pane => pane.liveset_code) ? 1 : 0,
				data: { job: job.name, ...report }, verification: "UNVERIFIED" };
		}
		if (job.name === "scratch-reaper") {
			if (bodyVersion === null) {
				lock.release();
				return refusal("SCRATCH_KEEPER_CHANGED", "The scratch job has no current keeper incarnation",
					"Retry the ordinary service run; no scratch work was performed.");
			}
			const started = new Date().toISOString();
			const retentionRoot = dirname(jobReceiptPath(home, job.name)) === jobsDir
				? scratchRetentionRoot(dirname(jobsDir)) : null;
			const argv = [process.execPath];
			if (!import.meta.path.startsWith("/$bunfs/")) argv.push(import.meta.path);
			argv.push("service", "run", job.name, "--json");
			childEnv.OMP_KIT_SCRATCH_CLAIM = bodyVersion;
			try {
				const run = await superviseScratchJob(argv, childEnv, capMs);
				let status = run.status;
				let result: CliResult;
				// REAPERDENY1 (ompkit-axoy4): only a worker result that parsed proves the archives it made.
				let workerReported = false;
				if (status === "TIMEOUT" || status === "CANCELLED") {
					result = { code: 1, data: { overall: "FINDINGS", job: job.name, status, interruptedAction: run.lastAction },
						errors: [{ code: status, message: `The owned scratch worker ${status === "TIMEOUT" ? "exceeded its deadline" : "was cancelled"}`,
							remediation: "Inspect the interrupted action; the worker process group was stopped and may have completed earlier actions." }],
						verification: "UNVERIFIED" };
				} else {
					try {
						result = parseServiceWorkerResult(run.stdout, run.exit, job.name);
						workerReported = true;
					} catch {
						status = "FAILED";
						result = { code: 1, data: { overall: "FINDINGS", job: job.name, status, interruptedAction: run.lastAction },
							errors: [{ code: "SCRATCH_WORKER_FAILED", message: "The owned scratch worker did not return a valid job result",
								remediation: "Inspect local worker diagnostics; no successful completion is implied." }], verification: "UNVERIFIED" };
					}
				}
				const keeper = readRunClaim(jobsDir, job.name);
				if (!keeper || keeper.pid !== process.pid || claimIncarnation(keeper) !== bodyVersion)
					return refusal("SCRATCH_KEEPER_CHANGED", "The scratch keeper changed before its receipt could be published",
						"The current keeper owns the job receipt; the completed worker's claims were not published.");
				const retention = workerReported && retentionRoot
					? scratchRetentionWrites(job, retentionRoot, createHash("sha256").update(bodyVersion).digest("hex"), result.data.ledgerRetention)
					: null;
				// REAPTIMEOUT1: the in-flight action survives in the receipt, so the next TIMEOUT names its cause.
				const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: result.code,
					omp_version: null, status, cap_ms: capMs, interruptedAction: run.lastAction, retention };
				if (!recordJobReceipt(home, job.name, receipt)) {
					return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
						errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
							remediation: "Repair the state root; the scratch worker may already have run." }], verification: "UNVERIFIED" };
				}
				result.data.receipt = receipt;
				// TICKSCANREC1 (ompkit-0xi4o): the CEO tick jobs signal reads this job's launchd stdout log one JSON
				// object per line for a top-level scanComplete boolean (ceo_tick.py m_jobs). Write that record as one
				// compact line here and keep the key out of the pretty result a non-JSON run prints after it: a pretty
				// `"scanComplete": true,` line would make the tick's json.loads(line) fail and hide the older rows.
				if (!request.json) {
					const scanComplete = result.data.scanComplete === true;
					delete result.data.scanComplete;
					process.stdout.write(`${JSON.stringify({ scanComplete, job: job.name, overall: result.data.overall ?? null, at: receipt.finished_at })}\n`);
				}
				return result;
			} finally { lock.release(); }
		}
		if (job.name !== "omp-watch" && job.name !== "fleet-lessons") {
			lock.release();
			return refusal("SERVICE_BODY_UNIMPLEMENTED", `No service body is implemented for ${job.name}`,
				"Do not activate this job until its producer is wired; no matcher was substituted.");
		}
		const bodyCommand = job.name === "fleet-lessons" ? "service run fleet-lessons" : "test --record";
		if (job.name === "fleet-lessons") {
			if (bodyVersion === null) {
				lock.release();
				return refusal("FLEET_LESSONS_KEEPER_CHANGED", "The producer has no current keeper incarnation",
					"Retry the ordinary service run; no producer work was performed.");
			}
			childEnv.OMP_KIT_FLEET_LESSONS_CLAIM = bodyVersion;
		}
		const started = new Date().toISOString();
		const argv = job.name === "fleet-lessons"
			? [launcher, "service", "run", "fleet-lessons", "--json"]
			: [launcher, "test", "--record", "--json"];
		const run = await runWithCap({ argv, cwd: home, env: childEnv, capMs });
		const ompVersion = job.name === "omp-watch" ? (() => { try { return ompIdentity().version; } catch { return null; } })() : null;
		if (run.status === "TIMEOUT") {
			const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit: 1, omp_version: ompVersion, status: "TIMEOUT" };
			if (!recordJobReceipt(home, job.name, receipt)) {
				lock.release();
				return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
					errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
						remediation: "Repair the state root, then rerun; the test itself may have passed." }], verification: "UNVERIFIED" };
			}
			lock.release();
			return { code: 1, data: { overall: "FINDINGS", job: job.name, status: "TIMEOUT", receipt,
					detail: `${bodyCommand} exceeded the ${capMs} ms cap and was killed after ${run.elapsedMs} ms.` },
				errors: [{ code: "TIMEOUT", message: `${bodyCommand} exceeded the ${capMs} ms cap and was killed`,
					remediation: "Run the recorded command manually with --json and read its failures." }], verification: "UNVERIFIED" };
		}
		let exit = run.exit ?? 1;
		let status = run.status;
		let fleetResultInvalid = false;
		if (job.name === "fleet-lessons" && run.status === "OK") {
			let child: unknown;
			try { child = JSON.parse(run.out); } catch { /* Refused below as an invalid producer outcome. */ }
			const data = child && typeof child === "object" && "data" in child ? child.data : null;
			if (child && typeof child === "object" && "ok" in child && child.ok === true
				&& data && typeof data === "object" && "job" in data && data.job === job.name) {
				if ("status" in data && data.status === "OFF") {
					lock.release();
					return { code: 0, data: { overall: "OK", job: job.name, status: "OFF",
						...("reason" in data && typeof data.reason === "string" ? { reason: data.reason } : {}) }, verification: "UNVERIFIED" };
				}
				fleetResultInvalid = !("producer_status" in data && data.producer_status === "OK"
					&& "report_schema" in data && data.report_schema === "omp-kit.fleet-lessons/v1");
			} else {
				fleetResultInvalid = true;
			}
			if (fleetResultInvalid) { exit = 1; status = "FAILED"; }
		}
		const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit, omp_version: ompVersion, status };
		try {
			mkdirSync(dirname(jobReceiptPath(home, job.name)), { recursive: true, mode: 0o700 });
			writeFileSync(jobReceiptPath(home, job.name), `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
		} catch {
			lock.release();
			return { code: 3, data: { overall: "UNAVAILABLE", job: job.name },
				errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
					remediation: "Repair the state root, then rerun; the test itself may have passed." }], verification: "UNVERIFIED" };
		}
		// The watcher exists to be seen when the post-update test fails: notify in-process, best-effort.
		const notification = exit !== 0 && job.name === "omp-watch"
			? notifyJobFailure({ title: "omp-kit", message: "omp-kit test did not pass after an OMP update. Run: omp-kit test --json",
				platform, run: defaultRunner, notifySendPresent: Bun.which("notify-send") !== null })
			: { attempted: false, method: "none" as const };
		lock.release();
		return { code: exit === 0 ? 0 : 1, data: { overall: exit === 0 ? "OK" : "FINDINGS", job: job.name, status, receipt, notification }, verification: "UNVERIFIED",
			errors: exit === 0 ? [] : [{ code: fleetResultInvalid ? "FLEET_LESSONS_RESULT_INVALID" : "JOB_FAILED",
				message: fleetResultInvalid ? "The child exited successfully without confirming a fleet lessons report" : `${bodyCommand} exited ${exit}: ${run.out.trim().slice(0, 300)}`,
				remediation: "Run the recorded command manually with --json and read its failures." }] };
	}
	return refusal("UNKNOWN_SERVICE_COMMAND", `Unknown service subcommand: ${sub}`, "Run omp-kit help service for exact grammar.");
}

/** Acknowledgement has no transport dependency and never shares the sending branch. */
function acknowledgePendingSendCommand(request: ParsedCommand, path: string, dropDir: string): CliResult {
	if (request.argument || [...request.flags.keys()].some((name) => name !== "--ack-pending" && name !== "--drop-dir" && name !== "--json")) {
		return refusal("PENDING_ACK_ARGUMENTS", "Acknowledgement cannot include a message or send flags",
			"Run omp-kit send --ack-pending RECORD [--drop-dir PATH]; nothing was sent or cleared.");
	}
	const ack = acknowledgeTernPending(path, dropDir);
	if (!ack.ok) return refusal(ack.code, ack.detail, "Inspect the exact pending record; an attempt that may still land is acknowledgeable only after its window.");
	return { code: 0, data: { overall: "OK", status: "ACKNOWLEDGED", session: ack.sessionId, pane: ack.seatKey,
		marker: ack.marker, sends: 0, pending_path: path, detail: ack.detail }, verification: "UNVERIFIED" };
}

/** SEND1: send a fleet message and prove the marker landed; exit code is delivery, not the send call. */
async function sendCommand(request: ParsedCommand): Promise<CliResult> {
	try {
		serviceHome();
	} catch {
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "HOME_UNAVAILABLE", message: "Send needs an absolute HOME",
				remediation: "Run with an absolute HOME; nothing was sent." }], verification: "UNVERIFIED" };
	}
	const stateRoot = receiptStateRoot();
	if (!stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
		"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset; nothing was sent.");
	const dropFlag = request.flags.get("--drop-dir");
	if (typeof dropFlag === "string" && !isAbsolute(dropFlag)) {
		return refusal("INVALID_DROP_DIR", "The drop folder requires a canonical absolute path",
			"Pass an absolute --drop-dir; nothing was sent.");
	}
	const dropDir = typeof dropFlag === "string" ? dropFlag : join(stateRoot, "send-drop");
	const ackFlag = request.flags.get("--ack-pending");
	if (typeof ackFlag === "string") return acknowledgePendingSendCommand(request, ackFlag, dropDir);
	// The parser joins the three positionals; session and pane never contain
	// spaces, so the first two tokens delimit and the remainder is the message.
	const [session, pane, ...messageParts] = (request.argument ?? "").split(" ").filter(part => part !== "");
	if (!session || !pane || messageParts.length === 0) {
		return refusal("MISSING_ARGUMENT", "send needs SESSION PANE MESSAGE", "Run omp-kit send SESSION PANE MESSAGE; nothing was sent.");
	}
	const reasonFlag = request.flags.get("--no-bead-reason");
	const untilFlag = request.flags.get("--until-delivered");
	let untilDeliveredMs: number | undefined;
	if (typeof untilFlag === "string") {
		if (!/^[0-9]+$/.test(untilFlag)) return refusal("INVALID_UNTIL_DELIVERED", "The deferred-delivery bound needs non-negative integer seconds",
			"Pass --until-delivered <seconds>; nothing was sent.");
		untilDeliveredMs = Number(untilFlag) * 1000;
	}
	const noBeadReason = typeof reasonFlag === "string" ? reasonFlag : undefined;
	// SEND1 Tern route (rz5.125) + TERNADDR1 (ompkit-fixjo): a tern:<block> pane is a Tern seat; tmux is never consulted.
	const route = routeSendTarget(pane);
	if (route.route === "refused") return refusal(route.code, route.detail, "Address a Tern seat as tern:<decimal block id> from `tern inspect --json`; nothing was sent.");
	let ternSeat: TernSeatBinding | undefined;
	if (route.route === "tern") {
		let config: unknown = null;
		try { config = JSON.parse(readFileSync(fleetWatchConfigPath(serviceHome()), "utf8")); } catch { config = null; }
		const flag = (name: string): string | undefined => { const value = request.flags.get(name); return typeof value === "string" ? value : undefined; };
		ternSeat = ternSendSeat(config, session, pane, { cwd: flag("--cwd"), ternSession: flag("--tern-session"), windowKey: flag("--window-key") });
	}
	const dispatched = await dispatchCliSend({ session, pane, message: messageParts.join(" "), dropDir, noBeadReason, untilDeliveredMs, ternSeat });
	if (dispatched.route === "tern") {
		const tern = dispatched.result;
		if (tern.status === "REFUSED") return refusal(tern.code, tern.detail, tern.code === "TERN_WINDOW_UNBOUND"
			? "Open the fleet Tern window with `tern --control EP` and pass --window-key EP (or set windowKey in fleet-watch.json); nothing was sent."
			: tern.code === "REPLACED_UNPROVEN" ? tern.detail : "Nothing was sent; fix the named cause and resend.");
		const data = { session, pane, status: tern.status, tern_code: tern.code, queue_states: tern.queue_states,
			marker: tern.marker, sends: tern.sends, drop_path: tern.drop_path, detail: tern.detail, session_file: tern.sessionFile,
			offset: tern.offset, bead_ids: tern.bead_ids, no_bead_reason: tern.no_bead_reason };
		if (tern.status === "OK") return { code: 0, data: { overall: "OK", ...data }, verification: "UNVERIFIED" };
		return { code: 1, data: { overall: tern.status, ...data }, verification: "UNVERIFIED",
			errors: [{ code: tern.status, message: tern.detail,
				remediation: tern.drop_path ? `Relay the message manually; the full text is at ${tern.drop_path}.` : "Retry the send; no drop file was written." }] };
	}
	const result = dispatched.result;
	if (result.status === "BEAD_REQUIRED") {
		return refusal("BEAD_REQUIRED", "A work dispatch must cite a bead id (kernel inv 4: beads are the execution substrate)",
			"Nothing was sent: cite the bead from br ready, or create it first; for a deliberate exception pass --no-bead-reason \"<why>\".");
	}
	if (result.liveset_code) {
		if (result.sends === 0) return refusal(result.liveset_code, result.detail, LIVESET_REMEDIATION);
		return { code: 1, data: { overall: "REFUSED", ...result }, verification: "UNVERIFIED",
			errors: [{ code: result.liveset_code, message: result.detail, remediation: "Inspect the existing draft and any recovery copy; no further keys were sent." }] };
	}
	if (result.status === "ADMISSION_REFUSED") return refusal(result.code ?? "ADMISSION_REFUSED", result.detail, result.code === "NO_SEAT" ? "Address an omp kit-seat pane with a fresh seat heartbeat; a bare shell or missing record is refused and nothing was sent." : "The send was refused by pause/custody admission; nothing was sent.");
	const beads = { bead_ids: result.bead_ids, no_bead_reason: result.no_bead_reason, code: result.code ?? result.status, request_path: result.request_path ?? null, receipt_path: result.receipt_path ?? null };
	if (result.status === "TMUX_AMBIGUOUS") {
		return { code: 1, data: { overall: "REFUSED", session, pane, status: result.status, tmux_socket: null, marker: "", sends: 0, drop_path: null, detail: result.detail, ...beads }, verification: "UNVERIFIED",
			errors: [{ code: "TMUX_AMBIGUOUS", message: result.detail,
				remediation: "Set TMUX or TMUX_TMPDIR to select the intended server; nothing was sent." }] };
	}
	if (result.status === "OK") {
		return { code: 0, data: { overall: "OK", session, pane, status: result.status, tmux_socket: result.tmux_socket, marker: result.marker, sends: result.sends, drop_path: null, detail: result.detail, ...beads }, verification: "UNVERIFIED" };
	}
	if (result.status === "DELIVERED") {
		return { code: 0, data: { overall: "OK", session, pane, status: result.status, tmux_socket: result.tmux_socket, marker: result.marker, sends: result.sends, drop_path: null, detail: result.detail, ...beads }, verification: "UNVERIFIED" };
	}
	if (result.status === "PENDING_SUBMIT") return { code: 1, data: { overall: "PENDING_CONSUME", session, pane, status: result.status, tmux_socket: result.tmux_socket, marker: result.marker, sends: result.sends, drop_path: null, detail: result.detail, ...beads }, verification: "UNVERIFIED", errors: [{ code: result.code ?? result.status, message: result.detail, remediation: result.receipt_path ? `Do not resend: the seat accepted the request and delivery was not observed; inspect the receipt at ${result.receipt_path}.` : "Do not resend: the seat accepted the request and delivery was not observed; inspect the seat receipt." }] };
	return { code: 1, data: { overall: "NOT_DELIVERED", session, pane, status: result.status, tmux_socket: result.tmux_socket, marker: result.marker, sends: result.sends, drop_path: result.drop_path, detail: result.detail, ...beads }, verification: "UNVERIFIED",
		errors: [{ code: result.code ?? result.status, message: result.detail,
			remediation: result.drop_path ? `Relay the message manually; the full text is at ${result.drop_path}.` : "Retry the send; no drop file was written." }] };
}

const INFRA_BINARIES: Record<string, string> = { bun: "bun", "typescript-language-server": "typescript-language-server" };

function testRoleScript(name: string): string {
	const root = kitIdentity().release.root ?? join(import.meta.dir, "..");
	return join(root, "scripts", name);
}

function editablePinPath(path: string): boolean {
	if (!isAbsolute(path) || resolve(path) === testRoleScript("test-role.json")) return false;
	try {
		return realpathSync(path) !== realpathSync(testRoleScript("test-role.json")) && lstatSync(path).isFile();
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" && !existsSync(path);
	}
}

/** Read and parse a pin file; fail-closed on missing, unsafe or malformed input. */
function readInfraPinFile(pinPath: string): { pins: InfraPins } | { error: string } {
	try {
		const stat = lstatSync(pinPath);
		if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) {
			return { error: `Pin file ${pinPath} is not a safe regular file` };
		}
	} catch {
		return { error: `Pin file ${pinPath} is missing or unreadable` };
	}
	const pins = parseInfraPins(readFileSync(pinPath, "utf8"));
	if (!pins) return { error: `Pin file ${pinPath} is malformed or carries no pins` };
	return { pins };
}

function installedInfraVersions(): Record<string, string | null> {
	const versions: Record<string, string | null> = {};
	for (const [tool, binary] of Object.entries(INFRA_BINARIES)) {
		try {
			const run = defaultRunner([binary, "--version"]);
			versions[tool] = run.code === 0 ? (run.stdout.trim().split("\n")[0] ?? null) : null;
		} catch {
			versions[tool] = null;
		}
	}
	return versions;
}

function installedTestRoleVersions(pins: InfraPins): Record<string, string | null> {
	const run = defaultRunner(["python3", "-I", "-B", testRoleScript("full-suite-remote.py"), "runtime", "--json"]);
	if (run.code !== 0) throw new Error(run.stderr.trim() || "the test role runtime probe failed");
	const observed: unknown = JSON.parse(run.stdout);
	if (!observed || typeof observed !== "object" || Array.isArray(observed)) {
		throw new Error("the test role runtime probe did not return an inventory");
	}
	const rows = observed as Record<string, unknown>;
	return Object.fromEntries(Object.keys(pins.tools).map((tool) => [tool, typeof rows[tool] === "string" ? rows[tool] : null]));
}

/** TOOL1: pin, check, promote and undo the toolchain the gates run on. */
async function infraCommand(request: ParsedCommand): Promise<CliResult> {
	const sub = request.command.name;
	const home = process.env.HOME;
	if (!home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNAVAILABLE", command: sub },
			errors: [{ code: "HOME_UNAVAILABLE", message: "Infra commands need an absolute HOME",
				remediation: "Run with an absolute HOME; nothing was changed." }], verification: "UNVERIFIED" };
	}
	const flag = (name: string): string | undefined => {
		const value = request.flags.get(name);
		return typeof value === "string" ? value : undefined;
	};
	if (sub === "pin") {
		const pinPath = flag("--file") ?? testRoleScript("test-role.json");
		if (!isAbsolute(pinPath)) {
			return refusal("INVALID_PIN_FILE", "The pin file requires a canonical absolute path",
				"Pass an absolute --file PATH; nothing was changed.");
		}
		const read = readInfraPinFile(pinPath);
		if ("error" in read) {
			return { code: 3, data: { overall: "UNAVAILABLE", command: sub },
				errors: [{ code: "PIN_FILE_UNAVAILABLE", message: read.error,
					remediation: "Certify a toolchain version with infra check/promote first; nothing was changed." }], verification: "UNVERIFIED" };
		}
		let versions: Record<string, string | null>;
		try {
			versions = read.pins.testRole ? installedTestRoleVersions(read.pins) : installedInfraVersions();
		} catch (error) {
			return refusal("TEST_ROLE_PROBE_UNAVAILABLE", error instanceof Error ? error.message : String(error),
				"Run `omp-kit infra pin --json` from an intact release; nothing was changed.");
		}
		const drift = diffInfraPins(read.pins, versions);
		if (drift.length === 0) {
			return { code: 0, data: { overall: "OK", command: sub, status: "OK", drift, detail: "Installed toolchain matches every pin." }, verification: "UNVERIFIED" };
		}
		const first = drift[0]!;
		return { code: 1, data: { overall: "FINDINGS", command: sub, status: "DRIFT", drift,
				detail: `${first.tool} is ${first.installed ?? "unknown"}, pinned ${first.pinned}.` },
			errors: [{ code: "INFRA_DRIFT", message: `${drift.length} pinned tool(s) differ from installed`,
				remediation: "Run infra check on a candidate, then promote with --human; nothing was changed." }], verification: "UNVERIFIED" };
	}
	const stateRoot = receiptStateRoot();
	if (!stateRoot) {
		return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
			"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset; nothing was changed.");
	}
	if (sub === "undo") {
		if (!request.flags.has("--apply") || !request.flags.has("--yes")) {
			return refusal("UNDO_REQUIRES_APPLY", "infra undo restores the pin file from a promote backup",
				"Re-run with --apply --yes; without --apply this is a read-only refusal.");
		}
		const receiptPath = flag("--receipt");
		if (!receiptPath || !isAbsolute(receiptPath)) {
			return refusal("MISSING_ARGUMENT", "infra undo needs --receipt PATH",
				"Pass the promote receipt holding the backup path; nothing was changed.");
		}
		let receipt: unknown;
		try {
			receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
		} catch {
			return refusal("RECEIPT_UNREADABLE", `Promote receipt ${receiptPath} is missing or unparsable`,
				"Pass the receipt written by infra promote; nothing was changed.");
		}
		if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) ||
			!("pin_backup" in receipt) || typeof receipt.pin_backup !== "string" ||
			!("pin_file" in receipt) || typeof receipt.pin_file !== "string" ||
			!("tool" in receipt) || typeof receipt.tool !== "string") {
			return refusal("RECEIPT_INVALID", `Promote receipt ${receiptPath} names no pin backup`,
				"Pass the receipt written by infra promote; nothing was changed.");
		}
		let backupText: string;
		try {
			backupText = readFileSync(receipt.pin_backup, "utf8");
		} catch {
			return refusal("BACKUP_MISSING", `Pin backup ${receipt.pin_backup} is absent; the pin file is untouched`,
				"Restore the pin file manually from version control; nothing was changed.");
		}
		const pinPath = flag("--file") ?? receipt.pin_file;
		const backupPins = parseInfraPins(backupText);
		if (pinPath !== receipt.pin_file || !editablePinPath(pinPath) || !backupPins || backupPins.testRole) {
			return refusal("INVALID_PIN_FILE", "The backup must certify the receipt's editable pin file, not the packaged test role",
				"Use the receipt's original editable path; nothing was changed.");
		}
		writeFileSync(pinPath, backupText, { mode: 0o600 });
		const readBack = readInfraPinFile(pinPath);
		if ("error" in readBack) {
			return { code: 1, data: { overall: "FINDINGS", command: sub, status: "UNVERIFIED", receipt_id: receiptPath,
					detail: `Pin file restored from backup but does not parse: ${readBack.error}` },
				errors: [{ code: "UNDO_UNVERIFIED", message: readBack.error,
					remediation: "Inspect the restored pin file manually." }], verification: "UNVERIFIED" };
		}
		return { code: 0, data: { overall: "CHANGED", command: sub, status: "RESTORED", receipt_id: receiptPath,
				detail: `Pin file restored from ${receipt.pin_backup}; ${receipt.tool} reads back ${JSON.stringify(readBack.pins.tools[receipt.tool] ?? null)}.` }, verification: "UNVERIFIED" };
	}
	const tool = flag("--tool"), candidate = flag("--candidate");
	if (!tool || !candidate) {
		return refusal("MISSING_ARGUMENT", `infra ${sub} needs --tool NAME --candidate VERSION`,
			"Pass the tool and candidate version; nothing was changed.");
	}
	const binaryName = INFRA_BINARIES[tool];
	if (!binaryName) {
		return refusal("UNKNOWN_TOOL", `Unknown tool ${tool}`,
			`Known tools: ${Object.keys(INFRA_BINARIES).join(", ")}; nothing was changed.`);
	}
	if (sub === "promote" && (!request.flags.has("--apply") || !request.flags.has("--yes"))) {
		return refusal("PROMOTE_REQUIRES_APPLY", "infra promote rewrites the pin file",
			"Re-run with --human --apply --yes; without --apply this is a read-only refusal.");
	}
	if (sub === "promote" && !request.flags.has("--human")) {
		return refusal("HUMAN_REQUIRED", "Only Josh promotes; agents prepare the check",
			"Josh re-runs with --human --apply --yes; nothing was changed.");
	}
	const pinPath = flag("--file") ?? "";
	if (sub === "promote" && !editablePinPath(pinPath)) {
		return refusal("INVALID_PIN_FILE", "Single-tool promotion requires an explicit editable pin file, not the packaged test role",
			"Pass an absolute --file PATH for standalone pins; nothing was changed.");
	}
	const binary = flag("--binary");
	if (!binary || !isAbsolute(binary) || !executableFile(binary)) {
		return refusal("CANDIDATE_UNAVAILABLE", `Candidate binary ${binary ?? "(none)"} is missing or not executable`,
			"Pass an executable --binary PATH; nothing was changed.");
	}
	const prefix = flag("--prefix") ?? join(stateRoot, "infra-check", `${tool}-${candidate}`);
	if (!isAbsolute(prefix)) {
		return refusal("INVALID_PREFIX", "The isolated prefix requires a canonical absolute path",
			"Pass an absolute --prefix DIR; nothing was changed.");
	}
	mkdirSync(join(prefix, "bin"), { recursive: true, mode: 0o700 });
	const staged = join(prefix, "bin", binaryName);
	writeFileSync(staged, readFileSync(binary), { mode: 0o755 });
	chmodSync(staged, 0o755);
	const probe = defaultRunner([staged, "--version"]);
	if (probe.code !== 0 || !probe.stdout.includes(candidate)) {
		return { code: 1, data: { overall: "FINDINGS", command: sub, tool, version: candidate, status: "FAIL", failed_stage: "candidate-mismatch",
				detail: `Staged ${binaryName} does not report ${candidate}.` },
			errors: [{ code: "CANDIDATE_MISMATCH", message: `Staged binary reports ${probe.stdout.trim().slice(0, 80) || `exit ${probe.code}`}, not ${candidate}`,
				remediation: "Pass the binary for the candidate version; nothing else was changed." }], verification: "UNVERIFIED" };
	}
	const readLoad = (): { load1: number; ncpu: number } => {
		const loads = loadavg();
		return { load1: loads[0] ?? 0, ncpu: cpus().length };
	};
	// ompkit-reaper-disk-admission-747za: load is diagnostic only — recorded on every result, never a stop.
	const load = readLoad();
	// Resolve the actual origin once. A local tracking ref, dirty tree or reused export
	// must never stand in for the hosted commit the check certifies.
	const gitContext = Object.keys(process.env).filter(key => key.startsWith("GIT_")).flatMap(key => ["-u", key]);
	const exportRunner: typeof scratchRunner = (args, opts) =>
		scratchRunner(["env", ...gitContext, "GIT_TERMINAL_PROMPT=0", ...args], opts);
	const repoTop = exportRunner(["git", "rev-parse", "--show-toplevel"], { timeoutMs: 5_000 });
	if (repoTop.code !== 0 || repoTop.stdout.trim() === "") {
		return refusal("NOT_A_CHECKOUT", "infra check runs in a contributor checkout",
			"Run from a checkout with a configured origin; no candidate was certified.");
	}
	const repo = repoTop.stdout.trim();
	const originTip = exportRunner(["git", "-C", repo, "ls-remote", "--exit-code", "--refs", "origin", "refs/heads/main"], { timeoutMs: 10_000 });
	const commit = /^([0-9a-f]{40}|[0-9a-f]{64})\trefs\/heads\/main$/.exec(originTip.stdout.trim())?.[1];
	if (originTip.code !== 0 || !commit) {
		return refusal("ORIGIN_MAIN_UNAVAILABLE", "Could not read one exact hosted origin/main commit",
			"Restore origin access and retry; no candidate was certified.");
	}
	let exportScratch: OwnedTmp;
	try { exportScratch = ownedTmp("infra-check-export", { root: prefix }); }
	catch {
		return refusal("ARCHIVE_FAILED", "Could not allocate a new owned candidate export",
			"Check the staged prefix and available disk; no candidate was certified.");
	}
	const childEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") childEnv[key] = value;
	let report;
	try {
		const fault = exportCommitToScratch(repo, commit, exportScratch.path, exportRunner);
		if (fault !== null) return refusal("ARCHIVE_FAILED", `Could not export hosted origin/main ${commit}: ${fault}`,
			"Fetch origin/main into this checkout, then retry; no candidate was certified.");
		const exportDir = join(exportScratch.path, SCRATCH_EXPORT_DIRECTORY);
		report = await checkInfraCandidate({ tool, version: candidate, repoRoot: exportDir, pathPrefix: prefix, baseEnv: childEnv,
			exec: { run: (argv, opts) => {
				const run = Bun.spawnSync([...argv], { cwd: opts.cwd, env: opts.env, stdout: "pipe", stderr: "pipe" });
				return Promise.resolve({ code: run.exitCode, out: `${run.stdout.toString()}\n${run.stderr.toString()}` });
			} } });
	} finally {
		try {
			exportScratch.cleanup();
		} catch { /* export cleanup is best-effort; evidence is in the report */ }
	}
	if (sub === "check") {
		if (report.status === "PASS") {
			return { code: 0, data: { overall: "OK", command: sub, tool, version: candidate, status: report.status,
					failed_stage: null, stages: report.stages, log_tail: report.logTail,
					load1: load.load1, ncpu: load.ncpu,
					detail: `${tool} ${candidate} passed the ladder with the candidate first on PATH.` }, verification: "UNVERIFIED" };
		}
		return { code: 1, data: { overall: "FINDINGS", command: sub, tool, version: candidate, status: report.status,
				failed_stage: report.failedStage, stages: report.stages, log_tail: report.logTail,
				load1: load.load1, ncpu: load.ncpu,
				detail: `${tool} ${candidate} failed at ${report.failedStage ?? "an unknown stage"}.` },
			errors: [{ code: "CHECK_FAILED", message: `${tool} ${candidate} failed the ladder at ${report.failedStage ?? "an unknown stage"}`,
				remediation: "Inspect the failing stage; the machine toolchain is unchanged." }], verification: "UNVERIFIED" };
	}
	if (sub !== "promote") {
		return refusal("UNKNOWN_INFRA_COMMAND", `Unknown infra subcommand: ${sub}`, "Run omp-kit help infra for exact grammar.");
	}
	if (report.status !== "PASS") {
		return { code: 1, data: { overall: "FINDINGS", command: sub, tool, version: candidate, status: report.status,
				failed_stage: report.failedStage, stages: report.stages, log_tail: report.logTail,
				load1: load.load1, ncpu: load.ncpu,
				detail: `Refusing promote: ${tool} ${candidate} failed at ${report.failedStage ?? "an unknown stage"}.` },
			errors: [{ code: "CHECK_FAILED", message: "A passing check for the exact candidate is required before promote",
				remediation: "Fix the failing stage and re-run infra check; nothing was changed." }], verification: "UNVERIFIED" };
	}
	const installed = installedInfraVersions()[tool] ?? null;
	if (installed === null || !installed.includes(candidate)) {
		return refusal("INSTALLED_MISMATCH", `${tool} is installed as ${installed ?? "unknown"}, not ${candidate}`,
			`Upgrade ${tool} to ${candidate} first, then promote to certify it; nothing was changed.`);
	}
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const certification = `ladder-${stamp}-${tool}-${candidate}-PASS`;
	const existing = readInfraPinFile(pinPath);
	if ("error" in existing) {
		if (existsSync(pinPath)) {
			return refusal("INVALID_PIN_FILE", existing.error, "Use a valid standalone pin file; nothing was changed.");
		}
		const created = `# Toolchain pins: versions certified by ladder runs. See TOOL1.\n[tools.${tool}]\nversion = "${candidate}"\nreceipt = "${certification}"\n`;
		mkdirSync(dirname(pinPath), { recursive: true, mode: 0o700 });
		writeFileSync(pinPath, created, { mode: 0o600, flag: "wx" });
		const receiptId = join(stateRoot, `infra-promote-${tool}-${stamp}.json`);
		writeFileSync(receiptId, JSON.stringify({ tool, from: null, to: candidate, check: "PASS", at: new Date().toISOString(), pin_receipt: certification, prior_receipt: null, pin_backup: null, pin_file: pinPath }), { mode: 0o600 });
		return { code: 0, data: { overall: "CHANGED", command: sub, tool, version: candidate, status: "PROMOTED",
				receipt_id: receiptId, detail: `${tool} ${candidate} certified as the first pin.` }, verification: "UNVERIFIED" };
	}
	const promoted = await promoteInfra({ tool, version: candidate, pins: existing.pins,
		check: { tool, version: candidate, status: "PASS" }, receipt: certification,
		human: true, install: () => Promise.resolve(true) });
	if (promoted.status !== "PROMOTED") {
		return { code: 1, data: { overall: "FINDINGS", command: sub, tool, version: candidate, status: promoted.status,
				detail: promoted.reason },
			errors: [{ code: "PROMOTE_REFUSED", message: promoted.reason,
				remediation: "Satisfy the guard and re-run; nothing was changed." }], verification: "UNVERIFIED" };
	}
	const backup = `${pinPath}.backup-${stamp}`;
	writeFileSync(backup, readFileSync(pinPath, "utf8"), { mode: 0o600 });
	const bumped = updatePinVersion(readFileSync(pinPath, "utf8"), tool, candidate, certification);
	if (!bumped) {
		return { code: 1, data: { overall: "FINDINGS", command: sub, tool, version: candidate, status: "FAILED",
				detail: `Pin file ${pinPath} resists the version bump; backup at ${backup}.` },
			errors: [{ code: "PIN_UPDATE_FAILED", message: `Pin file ${pinPath} resists the version bump`,
				remediation: `Restore from ${backup} or edit the pin file manually; the pin is unchanged.` }], verification: "UNVERIFIED" };
	}
	writeFileSync(pinPath, bumped, { mode: 0o600 });
	const receiptId = join(stateRoot, `infra-promote-${tool}-${stamp}.json`);
	writeFileSync(receiptId, JSON.stringify({ ...promoted.receipt, pin_backup: backup, pin_file: pinPath }), { mode: 0o600 });
	return { code: 0, data: { overall: "CHANGED", command: sub, tool, version: candidate, status: "PROMOTED",
			receipt_id: receiptId, detail: `${tool} certified at ${candidate}; backup at ${backup}.` }, verification: "UNVERIFIED" };
}

for (const subcommand of ["list", "install", "uninstall", "status", "doctor", "logs", "run"]) registerCommandHandler(`service ${subcommand}`, serviceCommand);
registerCommandHandler("load watch", loadWatchCommand);
registerCommandHandler("heavy check-lease", async ({ argument, flags }): Promise<CliResult> => {
	// An empty or whitespace label parses to undefined (the shared parser joins args, so `check-lease ""` is one
	// empty argument), and hasInheritedHeavyLease(undefined) matches a lease-less process: the check would report a
	// live lease and exit 0. A guard must fail closed, so refuse before asking.
	const label = (argument ?? "").trim();
	if (label === "") {
		return refusal("MISSING_ARGUMENT", "heavy check-lease needs LABEL",
			"Pass the label of the ancestor heavy slot to prove, e.g. `omp-kit heavy check-lease release-preflight --priority release`.");
	}
	const priority = flags.get("--priority");
	if (priority !== undefined && priority !== "release") {
		return refusal("INVALID_HEAVY_PRIORITY", "Lease priority must be release.", "Pass --priority release or omit the flag.");
	}
	const requested = priority === undefined ? label : `${label} (priority ${priority})`;
	if (await hasInheritedHeavyLease(label, priority)) {
		return { code: 0, data: { text: `Live inherited heavy-work lease: ${requested}`, label }, verification: "PERFORMED" };
	}
	return { code: 4, data: { overall: "REFUSED", label }, verification: "PERFORMED",
		errors: [{ code: "HEAVY_LEASE_UNPROVED", message: `No live inherited heavy-work lease for ${requested}`,
			remediation: "Run this check under the admitted heavy-work command. No slot was acquired." }] };
});
registerCommandHandler("goal-swap", goalSwapCommand); registerCommandHandler("send", sendCommand);

/** IMSGCHIEF1: shared resolve for the imessage verbs: absolute HOME, state root, config, imsg. */
function imessageBase(request: ParsedCommand): { home: string; config: BridgeConfig; imsgBin: string } | CliResult {
	let home: string;
	try {
		home = serviceHome();
	} catch {
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "HOME_UNAVAILABLE", message: "imessage needs an absolute HOME", remediation: "Run with an absolute HOME; nothing was delivered." }], verification: "UNAVAILABLE" };
	}
	const stateRoot = receiptStateRoot();
	if (!stateRoot) {
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "INVALID_STATE_ROOT", message: "A canonical absolute HOME and state root are required", remediation: "Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset; nothing was delivered." }], verification: "UNAVAILABLE" };
	}
	const resolved = readBridgeConfig(home);
	if (!resolved.ok) return refusal(resolved.code, resolved.message, resolved.remediation);
	const imsgBin = findImsgBin();
	if (imsgBin === null) {
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "IMSG_UNAVAILABLE", message: `${request.command.name} needs the native imsg binary, which is not on PATH`,
				remediation: "Install imsg (brew install steipete/tap/imsg), then re-run; nothing was delivered." }], verification: "NOT_RUN" };
	}
	return { home, config: resolved.config, imsgBin };
}

/** Bridge prompts go directly to a fresh, bound seat inbox, never through its composer. */
function bridgeDeliver(home: string, config: BridgeConfig): Deliver {
	const route = routeSendTarget(config.pane);
	const stateDir = seatChannelStateDir(process.env, home);
	return async text => {
		if (route.route !== "tern") return { ok: false, marker: "", code: route.route === "refused" ? route.code : "TMUX_SEND_DISABLED" };
		const seat = findSeatRecordForPane(stateDir, config.pane, { cwd: config.cwd });
		if (seat.status !== "FRESH") return { ok: false, marker: "", code: NO_SEAT };
		const held = gateSeatChannelSend(loadFleetLiveset(process.env, home), seat, config.pane);
		if (held) return { ok: false, marker: "", code: held.code };
		const outcome = await sendSeatChannelMessage({
			stateDir, record: seat.record, content: text, pollMs: 100, deadlineMs: 15_000, wait: Bun.sleep, now: Date.now,
		});
		if (outcome.status === "REFUSED" && outcome.receipt?.status !== "reconciled") return { ok: false, marker: "", code: outcome.code };
		// Checkpoint a published request as queued even if its delivery remains unproved.
		const delivered = outcome.status === "DELIVERED";
		return { ok: delivered, marker: outcome.requestId ?? "", code: outcome.code, queued: !delivered };
	};
}

/** kern.boottime shape: `{ sec = 1763046157, usec = 0 } ...`; anchored, digits only. */
const BOOT_TIME_PATTERN = /^[^{]*\{\s*sec = ([0-9]+),/;

/**
 * RESTORENOTICE1: one notice per boot when any managed seat's latest goal
 * state is paused. Portable by skipping: a non-darwin host, an unreadable
 * boot time, or an unreadable project status skips the notice. Never throws
 * and never resumes a goal; the outcome only lands in the job receipt.
 */
async function readRestoreNotice(home: string, config: BridgeConfig, imsgBin: string): Promise<{ status: string; key?: string }> {
	try {
		if (process.platform !== "darwin") return { status: "SKIPPED" };
		const booted = await runBounded(["sysctl", "-n", "kern.boottime"], { deadline_s: 10 });
		const match = BOOT_TIME_PATTERN.exec(new TextDecoder().decode(booted.stdout));
		if (booted.rc !== 0 || match === null || match[1] === undefined) return { status: "SKIPPED" };
		const bootTimeS = Number(match[1]);
		if (!restoreNoticeDue(home, bootTimeS, Math.floor(Date.now() / 1000))) return { status: "NOT_DUE" };
		const fleet = loadFleetWatchConfig(process.env.OMP_KIT_FLEET_WATCH_CONFIG ?? fleetWatchConfigPath(home));
		const seats: RestoreSeat[] = [];
		for (const entry of fleet.sessions) {
			if (typeof entry.session !== "string" || entry.session === "") return { status: "SKIPPED" };
			const status = await projectStatus({ session: entry.session, env: process.env });
			if (!status.ok || status.status.coverage.state !== "OBSERVED") return { status: "SKIPPED" };
			// OBSERVED coverage already requires known boolean goal state for every seat.
			for (const seat of status.status.seats) seats.push({ session: status.status.session, seat: seat.name ?? seat.pane,
				goalPaused: seat.goalPaused === true, goalPausedAt: seat.goalPausedAt });
		}
		const noticed = restoreNotice({ home, config, imsgBin, bootTimeS, seats });
		return { status: noticed.status, key: noticed.key };
	} catch {
		return { status: "SKIPPED" };
	}
}

async function imessagePollCommand(request: ParsedCommand): Promise<CliResult> {
	const base = imessageBase(request);
	if (!("config" in base)) return base;
	const poll = await pollBridge({ home: base.home, config: base.config, imsgBin: base.imsgBin, deliver: bridgeDeliver(base.home, base.config) });
	if (poll.status !== "OK") {
		return { code: 1, data: { overall: "FINDINGS", command: "imessage poll", ...poll.receipt },
			errors: [{ code: poll.status, message: `imessage poll ended ${poll.status}`, remediation: "Read the receipt fields; the cursor still guards redelivery." }], verification: "UNVERIFIED" };
	}
	return { code: 0, data: { overall: "OK", command: "imessage poll", ...poll.receipt, markers: poll.markers }, verification: "UNVERIFIED" };
}

async function imessageSendCommand(request: ParsedCommand): Promise<CliResult> {
	const base = imessageBase(request);
	if (!("config" in base)) return base;
	const text = request.argument ?? "";
	const runImsg = createImsgRunner(process.env, base.home, 20);
	const probe = probeSelfChatMode({ config: base.config, imsgBin: base.imsgBin, runImsg, home: base.home });
	const reply = sendReply({ home: base.home, config: base.config, imsgBin: base.imsgBin, runImsg, text, selfChat: probe.selfChat });
	if (!reply.sent) {
		return { code: 1, data: { overall: "FINDINGS", command: "imessage send", ...reply.receipt },
			errors: [{ code: String(reply.receipt.status), message: "The reply was not sent", remediation: "Read the receipt; the lead text is unchanged and nothing was recorded." }], verification: "UNVERIFIED" };
	}
	return { code: 0, data: { overall: "OK", command: "imessage send", ...reply.receipt }, verification: "UNVERIFIED" };
}

async function imessageNotifyCommand(request: ParsedCommand): Promise<CliResult> {
	const base = imessageBase(request);
	if (!("config" in base)) return base;
	const key = request.flags.get("--key");
	const text = request.flags.get("--text");
	if (typeof key !== "string" || typeof text !== "string") {
		return refusal("MISSING_ARGUMENT", "notify-blocked needs --key KEY and --text TEXT", "Run omp-kit imessage notify-blocked --key KEY --text TEXT --json; nothing was pushed.");
	}
	const runImsg = createImsgRunner(process.env, base.home, 20);
	const probe = probeSelfChatMode({ config: base.config, imsgBin: base.imsgBin, runImsg, home: base.home });
	const pushed = notifyBlocked({ home: base.home, config: base.config, imsgBin: base.imsgBin, runImsg, key, text, selfChat: probe.selfChat });
	if (!pushed.sent && !pushed.deduped) {
		return { code: 1, data: { overall: "FINDINGS", command: "imessage notify-blocked", ...pushed.receipt },
			errors: [{ code: String(pushed.receipt.status), message: "The blocked push was not sent", remediation: "Read the receipt; the key is undeduped so the next tick retries." }], verification: "UNVERIFIED" };
	}
	return { code: 0, data: { overall: "OK", command: "imessage notify-blocked", ...pushed.receipt }, verification: "UNVERIFIED" };
}

async function imessageBriefCommand(request: ParsedCommand): Promise<CliResult> {
	const base = imessageBase(request);
	if (!("config" in base)) return base;
	const runImsg = createImsgRunner(process.env, base.home, 20);
	const probe = probeSelfChatMode({ config: base.config, imsgBin: base.imsgBin, runImsg, home: base.home });
	const brief = runBrief({ home: base.home, config: base.config, imsgBin: base.imsgBin, runImsg, selfChat: probe.selfChat });
	if (!brief.sent) {
		return { code: 1, data: { overall: "FINDINGS", command: "imessage brief", ...brief.receipt, counts: brief.counts },
			errors: [{ code: String(brief.receipt.status), message: "The daily brief was not sent", remediation: "Read the receipt; nothing was recorded." }], verification: "UNVERIFIED" };
	}
	return { code: 0, data: { overall: "OK", command: "imessage brief", ...brief.receipt, counts: brief.counts, keys: brief.keys }, verification: "UNVERIFIED" };
}
registerCommandHandler("imessage poll", imessagePollCommand);
registerCommandHandler("imessage send", imessageSendCommand);
registerCommandHandler("imessage notify-blocked", imessageNotifyCommand);
registerCommandHandler("imessage brief", imessageBriefCommand);

function shaCommand(request: ParsedCommand): CliResult {
	const sha = request.argument ?? "";
	if (!SHA_PATTERN.test(sha))
		return refusal("SHA_MALFORMED", `sha needs a 4-40 hex commit prefix, got ${sha || "(none)"}`,
			"Run omp-kit sha <sha> with the cited commit prefix; nothing was searched.");
	const home = process.env.HOME;
	if (!home || !isAbsolute(home))
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "HOME_UNAVAILABLE", message: "sha needs an absolute HOME to discover fleet repos",
				remediation: "Run with an absolute HOME; nothing was searched." }], verification: "UNVERIFIED" };
	const repoFlag = request.flags.get("--repo");
	let repos: string[];
	if (repoFlag !== undefined) {
		repos = String(repoFlag).split("\n").filter((entry) => entry !== "");
		const bad = repos.find((entry) => !isAbsolute(entry));
		if (repos.length === 0 || bad)
			return refusal("INVALID_REPO", "sha --repo needs absolute repo paths",
				"Pass --repo /absolute/repo (repeatable); nothing was searched.");
	} else {
		repos = discoverFleetRepos(home);
	}
	const runner: ShaRunner = (args, opts) => {
		const out = Bun.spawnSync(args as [string, ...string[]], { stdout: "pipe", stderr: "pipe", timeout: opts?.timeoutMs });
		return { code: out.exitCode, stdout: out.stdout.toString(), stderr: out.stderr.toString() };
	};
	const results = lookupSha(runner, repos, sha);
	const hits = results.filter((row) => row.present);
	const text = formatShaText(sha, repos, results);
	if (!hits.length)
		return { code: 1, data: { overall: "NOT_FOUND", sha, repos, hits: [], text }, verification: "UNVERIFIED" };
	return { code: 0, data: { overall: "OK", sha, repos, hits, text }, verification: "UNVERIFIED" };
}
registerCommandHandler("sha", shaCommand);

interface FrontierSourceStatus {
	id: string;
	state: string;
	last_success_at: string | null;
	detail?: string | null;
}

interface FrontierIntake {
	version: 1;
	date: string;
	observed_at: string | null;
	coverage: "fresh" | "degraded";
	sources: FrontierSourceStatus[];
	producers: FrontierSourceStatus[];
	items: { title: string; url: string; published_at: string; gap: { id: string } | null }[];
}

async function dailyBriefCommand(request: ParsedCommand): Promise<CliResult> {
	const mode = request.command.name;
	if (request.flags.has("--repo") || request.flags.has("--paths"))
		return refusal("INVALID_FLAG", "--repo and --paths are for the build-contract brief", "Run omp-kit brief --repo PATH, or omit those flags for frontier/build.");
	const date = request.flags.get("--date");
	if (typeof date === "string" && !/^\d{4}-\d{2}-\d{2}$/.test(date))
		return refusal("INVALID_DATE", "Expected --date YYYY-MM-DD", "Supply a calendar date.");
	if (request.flags.has("--preview") && request.flags.has("--status"))
		return refusal("CONFLICTING_FLAGS", "--preview and --status cannot be combined", "Choose preview (network reads) or status (saved evidence only).");
	const home = process.env.HOME;
	const root = process.env.OMP_KIT_DAILY_BRIEF_ROOT ?? (home && isAbsolute(home) ? join(home, "Developer", "daily-brief") : "");
	if (!isAbsolute(root))
		return refusal("BRIEF_ROOT_UNAVAILABLE", "The daily-brief root must be absolute", "Set OMP_KIT_DAILY_BRIEF_ROOT to the installed daily-brief checkout.");
	const fallback = "Check that the daily-brief checkout has FRONTIERBRIEF1, or run omp-kit brief frontier --status.";
	// The full builder enforces its own 100-second operator budget. Leave time for it to
	// classify the timeout before the kit's process-group reaper is the backstop.
	const argv = [join(root, "brief"), mode, typeof date === "string" ? date : ""];
	if (mode === "frontier")
		argv.push(request.flags.has("--preview") ? "preview" : request.flags.has("--status") ? "status" : "collect");
	let result: RunResult;
	try {
		result = await runBounded(argv, { cwd: root, deadline_s: mode === "build" ? 105 : 35, max_output_bytes: 512 << 10 });
	} catch {
		return refusal("BRIEF_UNAVAILABLE", "Cannot start the daily-brief producer", fallback);
	}
	if (result.timed_out || result.rc === 124)
		return { code: 1, data: { overall: "DEGRADED", text: "ai.daily-brief.build: timeout" },
			errors: [{ code: "BRIEF_TIMEOUT", message: "ai.daily-brief.build: timeout", remediation: fallback }], verification: "UNVERIFIED" };
	const output = Buffer.from(result.stdout).toString("utf8").trim();
	if (mode === "build" && result.rc === 0 && !result.truncated)
		return { code: 0, data: { overall: "OK", text: output }, verification: "UNVERIFIED" };
	if (mode === "frontier" && (result.rc === 0 || result.rc === 1) && !result.truncated) {
		try {
			const evidence: FrontierIntake = JSON.parse(output);
			if (evidence.version !== 1 || !Array.isArray(evidence.sources) || !Array.isArray(evidence.items)
				|| !Array.isArray(evidence.producers) || !["fresh", "degraded"].includes(evidence.coverage))
				throw new Error("invalid frontier intake");
			const rows = [...evidence.producers, ...evidence.sources];
			const text = [`Frontier intake ${evidence.date}: ${evidence.coverage}`,
				...rows.map(row => `${row.id}: ${row.state} (last success: ${row.last_success_at ?? "none"})${row.detail ? ` — ${row.detail}` : ""}`),
				...evidence.items.map(item => `${item.title} [${item.published_at}; ${item.gap?.id ?? "unmatched"}] ${item.url}`)].join("\n");
			return { code: result.rc, data: { ...evidence, text }, verification: "UNVERIFIED" };
		} catch {
			return refusal("BRIEF_EVIDENCE_UNAVAILABLE", "The producer did not return supported frontier evidence", fallback);
		}
	}
	// Adapter/launcher stderr may include upstream error text. Do not forward it to users.
	return refusal("BRIEF_UNAVAILABLE", `The daily-brief producer exited ${result.rc ?? "without a status"}`, fallback);
}

registerCommandHandler("brief frontier", dailyBriefCommand);
registerCommandHandler("brief build", dailyBriefCommand);
registerCommandHandler("brief", async request => {
	const repo = request.flags.get("--repo");
	if (typeof repo !== "string") return refusal("MISSING_REPO", "brief requires --repo PATH", "Run omp-kit brief --repo PATH.");
	try {
		const contract = await briefContract(repo, undefined, { cacheDir: briefCacheDir(), fresh: true });
		const paths = request.flags.get("--paths");
		const candidates = await briefCandidates(contract, typeof paths === "string" ? paths.split("\n") : []);
		return { code: 0, data: { ...contract, candidates, text: renderBrief(contract, candidates) }, verification: "UNVERIFIED" };
	} catch (error) {
		return refusal("BRIEF_UNAVAILABLE", error instanceof Error ? error.message : String(error), "Restore readable repository/gate inputs; no contract was issued.");
	}
});
/** TOOLPIN1: before a tool/library upgrade list every fleet pin and installed dependent; after it, start every dependent. */
function infraUpgradeCommand(request: ParsedCommand): CliResult {
	const sub = request.command.name;
	const tool = request.flags.get("--tool");
	if (typeof tool !== "string" || !TOOL_NAME_PATTERN.test(tool))
		return refusal("MISSING_ARGUMENT", `infra ${sub} needs --tool NAME (brew formula or tool name)`, "Pass --tool NAME; nothing was changed.");
	const dependents = installedDependents(tool, defaultUpgradeRunner);
	if (sub === "upgrade-verify") {
		if (dependents === null)
			return { code: 3, data: { overall: "UNAVAILABLE", command: sub, tool },
				errors: [{ code: "BREW_UNAVAILABLE", message: `brew uses --installed ${tool} failed`, remediation: "Restore Homebrew; no dependent was checked." }], verification: "UNVERIFIED" };
		const binaries = dependentBinaries(dependents, defaultUpgradeRunner);
		const failures = verifyDependents(binaries, defaultUpgradeRunner);
		const text = failures.length
			? [`${failures.length} dependent binary(ies) of ${tool} no longer start:`, ...failures.map((entry) => `  ${entry.formula}: ${entry.binary} — ${entry.reason}`)].join("\n")
			: `All ${binaries.length} binaries of ${dependents.length} installed dependent(s) of ${tool} start.`;
		if (failures.length)
			return { code: 1, data: { overall: "FINDINGS", command: sub, tool, dependents, checked: binaries.length, failures, text },
				errors: [{ code: "DEPENDENT_BROKEN", message: `${failures.map((entry) => entry.formula).join(", ")} no longer start after the ${tool} upgrade`,
					remediation: `Reinstall or upgrade the named dependents (brew upgrade/reinstall), or roll back ${tool}; rerun infra upgrade-verify --tool ${tool}.` }], verification: "UNVERIFIED" };
		return { code: 0, data: { overall: "OK", command: sub, tool, dependents, checked: binaries.length, failures, text }, verification: "UNVERIFIED" };
	}
	const home = process.env.HOME;
	const repoFlag = request.flags.get("--repo");
	const repos = repoFlag !== undefined ? String(repoFlag).split("\n").filter((entry) => entry !== "") : home && isAbsolute(home) ? discoverFleetRepos(home) : [];
	if (repos.length === 0 || repos.some((entry) => !isAbsolute(entry)))
		return refusal("INVALID_REPO", "infra upgrade-plan needs absolute fleet repos (absolute HOME or --repo PATH)", "Pass --repo /absolute/repo (repeatable); nothing was changed.");
	const read = (path: string): string | null => {
		try {
			const stat = lstatSync(path);
			return stat.isFile() && stat.size <= 256 * 1024 ? readFileSync(path, "utf8") : null;
		} catch {
			return null;
		}
	};
	const pins = repos.flatMap((repo) => findRepoPins(repo, tool, read));
	const pinPlan = request.flags.get("--pin-plan");
	const plan = planUpgrade(pins, dependents ?? [], typeof pinPlan === "string" ? pinPlan : undefined);
	const dependentLine = dependents === null ? "installed dependents: UNKNOWN (brew uses failed)" : `installed dependents (${dependents.length}): ${dependents.join(", ") || "none"}`;
	const after = `after upgrading run: omp-kit infra upgrade-verify --tool ${tool}`;
	const pinLines = pins.map((pin) => `  ${join(pin.repo, pin.file)} (${pin.kind}) ${pin.version}`);
	if (!plan.ok) {
		const text = [`REFUSED: ${plan.uncovered.length} fleet pin(s) of ${tool} not covered by --pin-plan:`, ...plan.uncovered.map((pin) => `  ${join(pin.repo, pin.file)} (${pin.kind}) ${pin.version}`), dependentLine, after].join("\n");
		return { code: 1, data: { overall: "FINDINGS", command: sub, tool, status: "REFUSED", pins, uncovered: plan.uncovered, dependents, text },
			errors: [{ code: "UNPLANNED_PIN", message: `${tool} is pinned at ${plan.uncovered.map((pin) => join(pin.repo, pin.file)).join(", ")}`,
				remediation: `Pass --pin-plan TEXT naming every listed pin file and how it is bumped in the same change; do not upgrade ${tool} yet.` }], verification: "UNVERIFIED" };
	}
	const text = [pins.length ? `Every fleet pin of ${tool} is covered by the plan:` : `No fleet repo pins ${tool}.`, ...pinLines, dependentLine, after].join("\n");
	return { code: 0, data: { overall: "OK", command: sub, tool, status: "CLEAR", pins, uncovered: [], dependents, text }, verification: "UNVERIFIED" };
}
for (const subcommand of ["upgrade-plan", "upgrade-verify"]) registerCommandHandler(`infra ${subcommand}`, infraUpgradeCommand);
for (const subcommand of ["pin", "check", "promote", "undo"]) registerCommandHandler(`infra ${subcommand}`, infraCommand);

async function scratchCommand(request: ParsedCommand): Promise<CliResult> {
	const sub = request.command.name;
	let home: string;
	try {
		home = serviceHome();
	} catch {
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "HOME_UNAVAILABLE", message: "Scratch commands need an absolute HOME",
				remediation: "Run with an absolute HOME; no scratch was changed." }], verification: "UNVERIFIED" };
	}
	// Test seam (UNOWNEDGATE1): OMP_KIT_SCRATCH_FREE_PCT pins the free percent the reaper's pressure rules read
	// (the 12 h RECLAIM idle bound, plan pressure), like OMP_KIT_SCRATCH_ROOTS pins its roots; unset reads statfs.
	const pinnedFree = Number(process.env.OMP_KIT_SCRATCH_FREE_PCT);
	const deps = { liveness: defaultLiveness(), run: scratchRunner, runtimeRepo: kitIdentity().release.root,
		...(process.env.OMP_KIT_SCRATCH_FREE_PCT && Number.isFinite(pinnedFree) ? { statfs: () => ({ bavail: pinnedFree, blocks: 100 }) } : {}),
		onProgress: (verdict: { dir: string; action: string; reason: string; error?: string }) => {
			process.stderr.write(`scratch ${sub}: ${verdict.action} ${verdict.dir} (${verdict.reason})${verdict.error ? ` ${verdict.error}` : ""}\n`);
		} };
	if (sub === "use" || sub === "unuse") {
		if (!request.argument) return refusal("SCRATCH_USE_PATH_REQUIRED", `scratch ${sub} needs a directory path`,
			`Run omp-kit scratch ${sub} ABSOLUTE_DIR [--pid PID]; nothing was recorded.`);
		// RELEASELIVE1 (ompkit-5fn07): the user is --pid, else the process that ran omp-kit (its parent: the shell or
		// runner that will keep working in the dir after this command exits).
		const pidFlag = request.flags.get("--pid");
		const pid = pidFlag === undefined ? process.ppid : typeof pidFlag === "string" && String(Number(pidFlag)) === pidFlag && Number.isSafeInteger(Number(pidFlag)) && Number(pidFlag) > 0 ? Number(pidFlag) : 0;
		if (pid === 0) return refusal("SCRATCH_USE_PID_INVALID", "--pid needs a positive integer pid", "Pass --pid PID of the process that works in the dir; nothing was recorded.");
		const used = await updateScratchUsers(request.argument, pid, sub, { liveness: deps.liveness });
		if (!used.ok) return refusal("SCRATCH_USE_REFUSED", `scratch ${sub} refused: ${used.reason}`,
			sub === "use" ? "Pass an owned scratch dir (one with .owner) and the pid of a running process; nothing was recorded."
				: "Pass an owned scratch dir with a readable .users file; nothing was removed.");
		return { code: 0, data: { overall: "CHANGED", action: sub === "use" ? "USER_REGISTERED" : "USER_REMOVED", dir: used.dir,
			user: used.user, users: used.users, pruned: used.pruned }, verification: "UNVERIFIED" };
	}
	if (sub === "budget") {
		// WRITERBUDGET1 (ompkit-9kunz): the write-side answer the creation cap never gave. Actual bytes, not
		// reserved nominal bytes; an unmeasurable tree is refused, never admitted blind.
		const dirFlag = request.flags.get("--dir");
		const bytesFlag = request.flags.get("--bytes");
		const dir = typeof dirFlag === "string" ? dirFlag : undefined;
		if (dir !== undefined && !isAbsolute(dir))
			return refusal("SCRATCH_BUDGET_DIR_REQUIRED", "--dir needs an absolute scratch directory",
				"Pass the reservation's absolute dir as recorded in the budget ledger; nothing was measured.");
		let requested: number | undefined;
		if (bytesFlag !== undefined) {
			if (typeof bytesFlag !== "string" || !/^\d{1,18}$/.test(bytesFlag))
				return refusal("SCRATCH_BUDGET_BYTES_INVALID", "--bytes needs a non-negative integer byte count",
					"Pass the exact additional bytes the writer intends; nothing was measured.");
			requested = Number(bytesFlag);
		}
		if (requested !== undefined && dir === undefined)
			return refusal("SCRATCH_BUDGET_DIR_REQUIRED", "--bytes needs the --dir it writes into",
				"Pass --dir ABSOLUTE_DIR with --bytes N; nothing was measured.");
		const rows = auditScratchBudgets(defaultBudgetLedgerPath(process.env), dir === undefined ? null : { dir });
		if (requested === undefined)
			return { code: 0, data: { overall: rows.some(candidate => candidate.over || candidate.reason !== null) ? "FINDINGS" : "OK",
				dir: dir ?? null, rows }, verification: "PERFORMED" };
		if (dir === undefined)
			return refusal("SCRATCH_BUDGET_DIR_REQUIRED", "--bytes needs the --dir it writes into",
				"Pass --dir ABSOLUTE_DIR with --bytes N; nothing was measured.");
		const admission = admitScratchWrite(dir, requested);
		const data = { overall: admission.admitted ? "OK" : "FINDINGS", dir: admission.dir, writer: admission.writer,
			bead: admission.bead, budgetBytes: admission.budgetBytes, consumedBytes: admission.consumedBytes,
			requestedBytes: admission.requestedBytes, admitted: admission.admitted, pool: admission.pool, detail: admission.detail };
		if (admission.admitted) return { code: 0, data, verification: "PERFORMED" };
		return { code: 2, data,
			errors: [{ code: admission.code ?? "SCRATCH_WRITE_REFUSED", message: admission.detail,
				remediation: "Release or shrink this reservation, or write outside it; the write was refused, nothing was written." }],
			verification: "PERFORMED" };
	}
	if (sub === "move") return runScratchMoveCommand(request, home, deps); 	if (sub === "release") {
		if (!request.argument) return refusal("SCRATCH_RELEASE_PATH_REQUIRED", "scratch release needs a directory path",
			"Run omp-kit scratch release ABSOLUTE_DIR from the owning session or one of its child processes.");
		const legacyOwner = request.flags.has("--legacy-owner"), legacyReason = request.flags.get("--reason");
		if ((legacyOwner || legacyReason !== undefined)
			&& (!legacyOwner || typeof legacyReason !== "string" || legacyReason.trim() === "" || !request.flags.has("--yes")))
			return refusal("SCRATCH_LEGACY_CONFIRMATION_REQUIRED",
				"Legacy ownership release requires --legacy-owner --reason TEXT --yes",
				"Supply all three only for a completed eligible legacy task; no directory was marked or changed.");
		const binFlag = request.flags.get("--bin"), refFlag = request.flags.get("--ref");
		const bin = SCRATCH_BINS.find((candidate) => candidate === binFlag);
		if ((binFlag !== undefined && bin === undefined) || (refFlag !== undefined && typeof refFlag !== "string"))
			return refusal("SCRATCH_RELEASE_BIN_INVALID", `--bin must be one of ${SCRATCH_BINS.join("|")} and --ref a file:PATH or bead:ID value`,
				"Pass --bin throwaway, or --bin evidence|promote with --ref; a hold is declared when the directory is created.");
		// Delete-at-once (ompkit-774u.15, SCRATCHRETIRE1): --now retires the released dir in the same turn after the
		// reaper-grade rechecks; a failed recheck keeps the marked dir and is not success.
		const now = request.flags.has("--now");
		// PIDIDENT1 (ompkit-a0vy1): the capability `scratch new` returned authorizes the release from any process. The
		// flag wins over the environment variable; neither is ever logged or echoed.
		const capabilityFlag = request.flags.get("--capability");
		const capability = typeof capabilityFlag === "string" ? capabilityFlag : process.env.OMP_KIT_SCRATCH_CAPABILITY?.trim() || undefined;
		const options: ScratchReleaseOptions = { ...(bin ? { bin } : {}), ...(typeof refFlag === "string" ? { ref: refFlag } : {}), ...(now ? { now: true as const } : {}), ...(capability ? { capability } : {}) };
		if (legacyOwner && typeof legacyReason === "string") {
			options.legacyOwner = true;
			options.reason = legacyReason;
		}
		const released = releaseScratch(request.argument, home, deps, options);
		if (!released.ok && released.changed) {
			releaseBudgetEntry(defaultBudgetLedgerPath(), released.dir);
			return refusal("SCRATCH_RELEASE_HELD",
				`Scratch released but not retired: ${released.reason}${released.detail ? ` — ${released.detail}` : ""}`,
				"Clear the cause (close open files, restore the owner record), then rerun the same release with --now.");
		}
		if (!released.ok && released.reason === "user-live") return refusal("USER_LIVE",
			`Scratch release refused: ${released.detail ?? "a registered user is live"}`,
			"The user must finish, or run `omp-kit scratch unuse DIR --pid PID`; no directory was marked or deleted.");
		// SCRATCHSIBLING1 (ompkit-fp72.120.16.214): another live incarnation of this seat made the dir.
		if (!released.ok && released.reason === "sibling-live") return refusal("SCRATCH_RELEASE_SIBLING_LIVE",
			`Scratch release refused: ${released.detail ?? "another live incarnation of this seat made the directory"}`,
			"Leave it to the agent that made it, or pass that agent's --capability TOKEN; no directory was marked or deleted.");
		if (!released.ok) return refusal("SCRATCH_RELEASE_REFUSED",
			`Scratch release refused: ${released.reason}${released.detail ? ` — ${released.detail}` : ""}`,
			released.reason === "caller-not-owner"
				? "Pass the capability `scratch new` returned for this directory: --capability TOKEN (or OMP_KIT_SCRATCH_CAPABILITY=TOKEN), or release from the owning seat; no directory was quarantined."
				: released.detail ?? "Use the exact owned task directory from its owner process; no directory was quarantined.");
		releaseBudgetEntry(defaultBudgetLedgerPath(), released.dir);
		return { code: 0, data: { overall: released.changed ? "CHANGED" : "OK", action: "RELEASED",
			dir: released.dir, changed: released.changed, bin: bin ?? null, ref: typeof refFlag === "string" ? refFlag : null,
			deleted: released.reason === "owner-released-deleted" }, verification: "UNVERIFIED" };
	}
	if (sub === "plan") {
		const plan = planScratch(home, deps);
		return { code: 0, data: { overall: plan.overall, scanComplete: plan.scanComplete, roots: plan.roots,
			sessions: plan.sessions.map(row => row.sizeStatus === "UNKNOWN" ? { ...row, sizeBytes: null } : row),
			orphans: plan.orphans,
			reapableBytes: plan.reapableBytes, quarantinableBytes: plan.quarantinableBytes, totals: plan.totals,
			rootMetrics: plan.rootMetrics, pressure: plan.pressure, quarantineBuckets: plan.quarantineBuckets,
			unownedActiveRule: plan.unownedActiveRule }, verification: "UNVERIFIED" };
	}
	if (sub === "apply") {
		if (!request.flags.has("--apply")) {
			return refusal("SCRATCH_REQUIRES_APPLY", "scratch apply deletes scratch and kills orphaned harness servers",
				"Re-run with --apply --yes, or run scratch plan to preview without changing anything.");
		}
		const root = receiptStateRoot();
		const jobsDir = root ? join(root, "jobs") : join(home, ".local", "state", "omp-kit", "jobs");
		const mountRefusal = ledgerRetentionMountRefusal(dirname(jobsDir));
		if (mountRefusal !== undefined) return refusal("ARCHIVE_MOUNT_REFUSED", mountRefusal, "Mount the archive volume and retry; scratch apply did not start.");
		try { mkdirSync(jobsDir, { recursive: true, mode: 0o700 }); } catch { /* acquireRunLock reports unusable directories */ }
		const claimed = acquireRunLock(jobsDir, "scratch-reaper");
		if (claimed.status !== "ACQUIRED")
			return { code: OVERLAP_EXIT, data: { overall: "BUSY", holder_pid: claimed.holderPid }, verification: "UNVERIFIED" };
		let result;
		try {
			result = applyScratch(home, { ...deps, home });
		} finally {
			claimed.lock.release();
		}
		const failed = result.applied.filter(isApplyFailure).length + result.killed.filter(kill => !kill.ok).length
			+ result.expired.filter(isApplyFailure).length;
		// STATERETAIN1 (ompkit-1ra0d.62): ledger rotation rides the reaper verb, never its own service.
		let applyLedgerRetention: LedgerRetentionReport | null = null;
		if (root !== null) {
			try {
				applyLedgerRetention = await retainStateLedgers(root);
			} catch (error) {
				applyLedgerRetention = { stateRoot: root, rotated: [], receiptsArchived: [], skipped: [],
					errors: [`ledger-retention: ${error instanceof Error ? error.message : String(error)}`] };
			}
		}
		const dbFlag = request.flags.get("--db");
		const db = typeof dbFlag === "string" && dbFlag !== "" ? dbFlag : undefined;
		const actor = process.env.AGENT_NAME ?? "omp-kit-scratch";
		// AC3 files guarded gaps to their beads only with --file-gaps; otherwise the exact commands are printed.
		const gapFiled = request.flags.has("--file-gaps")
			? fileGapReports(home, result.gapReport, { actor, ...(db ? { db } : {}), run: scratchRunner })
			: null;
		const gapFileCommands = gapFiled === null
			? Object.entries(result.gapReport.by_class).filter(([, entry]) => !entry.guard.startsWith("NO GUARD"))
				.map(([cls, entry]) => `br comments add ${entry.guard} -m "SCRATCH GAP (<at>): ${entry.count} reclaimed dir(s) in class ${cls}" --actor ${actor}${db ? ` --db ${db}` : ""}`)
			: [];
		const inspectionUnknown = [...result.applied, ...result.expired].filter(isInspectionUnknown).map(verdict => verdict.dir);
		const census = scratchReaperCensus(result, failed, inspectionUnknown.length);
		return { code: failed > 0 ? 1 : census.overall === "PARTIAL" ? 1 : 0,
			data: { overall: census.overall, inspectUnknown: inspectionUnknown, unknown: census.unknown,
				roots: result.roots, sessions: result.applied,
				orphans: result.orphans, killed: result.killed, expired: result.expired, receipt: result.receipt,
				reapableBytes: result.reapableBytes, quarantinableBytes: result.quarantinableBytes, totals: result.totals,
				rootMetrics: result.rootMetrics, pressure: result.pressure, quarantineBuckets: result.quarantineBuckets,
				unownedActiveRule: result.unownedActiveRule, gapReport: result.gapReport, ledgerRetention: applyLedgerRetention,
				...(gapFiled === null ? { gapFileCommands } : { gapFiled }) },
			verification: "UNVERIFIED" };
	}
	if (sub === "new") {
		const labelFlag = request.flags.get("--label"), beadFlag = request.flags.get("--bead"), exportFlag = request.flags.get("--export");
		// SCRATCHNULL1 (ompkit-fp72.120.16.194): mktemp's contract. --print-dir prints only the absolute dir and exits 0, or
		// prints nothing on stdout and exits nonzero, so `$(...)` can never turn a refusal into a path such as ./null.
		// Keep using --json and its release capability for callers that need
		// to transfer authority to another process outside their shell.
		const printDir = request.flags.has("--print-dir");
		if (printDir && request.json)
			return refusal("SCRATCH_NEW_FLAG_INVALID", "--print-dir and --json are exclusive",
				`Use --json and keep the capability: ${BRIEF_SCRATCH_CREATE.replace("<x>", "X")}. --print-dir alone prints only the dir (no capability).`);
		if (typeof labelFlag !== "string" || labelFlag === "")
			return refusal("SCRATCH_NEW_LABEL_REQUIRED", "scratch new needs --label LABEL",
				"Run omp-kit scratch new --label <name> [--bead <id>] [--export <commit>] from the owning repo.");
		if ((beadFlag !== undefined && typeof beadFlag !== "string") || (exportFlag !== undefined && typeof exportFlag !== "string"))
			return refusal("SCRATCH_NEW_FLAG_INVALID", "--bead and --export take string values",
				"Pass --bead <bead-id> and --export <commit-sha>.");
		let repo: string;
		try {
			repo = resolve(process.cwd());
		} catch {
			return refusal("SCRATCH_NEW_REPO_UNAVAILABLE", "scratch new needs a resolvable working directory",
				"Run from the repo that will own the scratch; nothing was created.");
		}
		if (typeof exportFlag === "string") {
			// DISKADMIT1 (ompkit-774u.9.8): refuse the export before the first byte, so no directory is created
			// whose archive would breach the volume's floor + sbh burst.
			const admission = diskExportAdmission(repo, exportFlag);
			if (!admission.allowed)
				return refusal(admission.code,
					`scratch new --export refused before creating ${labelFlag}: ${admission.detail}; no scratch directory was created.`,
					admission.code === "DISK_OBSERVER_UNAVAILABLE"
						? "Free the volume (sbh) or retry when it can be inspected; nothing was created."
						: "Free disk (sbh), release scratch dirs (omp-kit scratch release), or export into an existing scratch on a volume with room; nothing was created.");
		}
		const created = createScratch(labelFlag, repo, { ...deps, callerSeat: () => callerSeat(deps.run) },
			{ ...(typeof beadFlag === "string" ? { bead: beadFlag } : {}) }, true, undefined, printDir);
		if (!created.ok) {
			if (created.remedy !== undefined)
				return { code: 2, data: { overall: "NOT_RUN", remedy: created.remedy },
					errors: [{ code: "SCRATCH_NEW_UNSUPPORTED_MOUNT", message: `scratch new refused: ${created.reason} — ${created.detail ?? ""}`,
						remediation: "Run omp-kit scratch new from the physical canonical repository (the checkout's source folder), not from an ovnfs checkout; nothing was created." }], verification: "NOT_RUN" };
			const detail = created.detail ?? "Use a fresh label; run from the repo that will own the scratch.";
			return refusal("SCRATCH_NEW_REFUSED",
				`scratch new refused: ${created.reason}${created.detail ? ` — ${created.detail}` : ""}`, detail);
		}
		const exportDir = typeof exportFlag === "string" ? join(created.dir, SCRATCH_EXPORT_DIRECTORY) : undefined;
		const reason = typeof exportFlag === "string" ? exportCommitToScratch(repo, exportFlag, created.dir, deps.run) : null;
		if (printDir) {
			if (reason === null) return { code: 0, data: { overall: "OK", text: created.dir }, verification: "UNVERIFIED" };
			return { code: 1, data: { overall: "FINDINGS" }, errors: [{ code: "SCRATCH_NEW_EXPORT_FAILED",
				message: `scratch new made ${created.dir} but the export failed: ${reason}`,
				remediation: "Release the directory from the creating seat or shell; --print-dir does not return a capability." }], verification: "UNVERIFIED" };
		}
		// SCRATCHCAPFMT1: JSON has one bearer field, even when an allocated dir's export fails. Never repeat it in display strings.
		if (request.json) {
			const allocation = { dir: created.dir, ...(exportDir ? { exportDir } : {}), capability: created.capability };
			if (reason !== null) return { code: 1, data: { overall: "FINDINGS", ...allocation, reason },
				errors: [{ code: "SCRATCH_NEW_EXPORT_FAILED", message: `scratch new made ${created.dir} but the export failed: ${reason}`,
					remediation: "Use data.dir and data.capability for scratch release; do not print the response." }], verification: "UNVERIFIED" };
			return { code: 0, data: { overall: "OK", ...allocation, exportLine: created.exportLine }, verification: "UNVERIFIED" };
		}
		// Explicit text mode still gives the creator one pasteable release command, even when a created dir needs cleanup.
		const releaseHint = `omp-kit scratch release "${created.dir}" --capability "${created.capability}" --bin throwaway --now`;
		const releaseText = `scratch dir:\n${created.dir}\n\nrelease when done:\n${releaseHint}`;
		return reason === null
			? { code: 0, data: { overall: "OK", text: releaseText }, verification: "UNVERIFIED" }
			: { code: 1, data: { overall: "FINDINGS", text: releaseText },
				warnings: [`SCRATCH_NEW_EXPORT_FAILED: ${reason}; the scratch directory still needs cleanup.`], verification: "UNVERIFIED" };
	}
	// SCRATCHSIBLING1 (ompkit-fp72.120.16.214): `--session ID` names the calling incarnation for mine and gate. The guard
	// extensions run in the seat's omp process, whose environment names no session, and pass the calling tool's own session
	// here; a shell inherits PI_SESSION_ID instead. Attribution only: release authority never reads this flag.
	const sessionFlag = (sub === "mine" || sub === "gate") && request.flags.has("--session") ? request.flags.get("--session") : undefined;
	const namedSeat = typeof sessionFlag === "string" ? callerSeat(deps.run, { ...process.env, PI_SESSION_ID: sessionFlag }) : null;
	if (sessionFlag !== undefined && namedSeat?.own !== sessionFlag)
		return refusal("SCRATCH_SESSION_INVALID", "--session must be an omp session id (8-64 chars of 0-9A-Za-z-)",
			"Pass the calling agent's own omp session id, or omit --session to use PI_SESSION_ID; nothing was listed.");
	const censusDeps = namedSeat === null ? deps : { ...deps, callerSeat: () => namedSeat };
	if (sub === "mine") {
		const atFlag = request.flags.get("--at");
		const point = OWED_FLAG_POINTS.find((candidate) => candidate === atFlag);
		if (atFlag !== undefined && point === undefined)
			return refusal("SCRATCH_MINE_POINT_INVALID", `--at must be one of ${OWED_FLAG_POINTS.join("|")}`,
				"Pass the disposal point that is asking, or omit --at for a pure read.");
		const rows = ownedScratch(home, censusDeps);
		const unreleased = rows.filter(owesRelease);
		if (point !== undefined) logOwedFlag(home, point, rows);
		let repoRoot: string | null = null;
		try {
			const top = runBoundedSync(["git", "rev-parse", "--show-toplevel"], { cwd: process.cwd(), deadline_s: 3, max_output_bytes: 64 * 1024 });
			if (!top.timed_out && !top.killed && !top.truncated && top.rc === 0) {
				const out = new TextDecoder().decode(top.stdout).trim();
				if (out.length > 0) repoRoot = out;
			}
		} catch {
			repoRoot = null;
		}
		const inventory = repoRoot === null
			? { ovnfs: "unavailable" as const, checkouts: [], note: "ovnfs checkouts omitted: not inside a Git repository." }
			: await listRepoCheckouts(repoRoot);
		return { code: 0, data: { overall: unreleased.length > 0 ? "FINDINGS" : "OK", dirs: rows, unreleased: unreleased.length,
			overBudget: rows.filter(row => row.overBudget).length,
			ovnfs: inventory.ovnfs, checkouts: inventory.checkouts, ovnfsNote: inventory.note,
			note: "Read-only apart from --at, which appends one flag row to the reap log. Release each unreleased dir with omp-kit scratch release DIR --bin throwaway|evidence|promote [--ref ...]; a hold is declared at creation." }, verification: "UNVERIFIED" };
	}
	if (sub === "gate") {
		// Enforcement surface for closers with no native gate (ompkit-774u.15): wave close runs
		// `omp-kit scratch gate --at wave`, push runs --at push. Refuse on positive owed only; an
		// unlistable census is fail-open (UNPROVEN), never a block.
		const atFlag = request.flags.get("--at");
		const point = OWED_FLAG_POINTS.find((candidate) => candidate === atFlag);
		if (point === undefined)
			return refusal("SCRATCH_GATE_POINT_REQUIRED", `--at must be one of ${OWED_FLAG_POINTS.join("|")}`,
				"Pass the disposal point that is asking: review, close, wave, push or session-end.");
		// An explicit session-end gate may retire abandoned task throwaways. The attribution flag cannot confer
		// mutation authority; the actual calling incarnation still has to own the cleanup.
		const actualSeat = point === "session-end" ? callerSeat(deps.run) : null;
		const mayCleanTask = actualSeat !== null && (namedSeat === null || namedSeat.own === actualSeat.own);
		const gate = disposalGate(home, point, mayCleanTask ? { ...deps, callerSeat: () => actualSeat } : censusDeps,
			undefined, mayCleanTask);
		const cleanup = gate.cleanup === undefined ? {} : { cleanup: gate.cleanup };
		if (gate.unproven && gate.decision === "ok")
			return { code: 0, data: { overall: "UNPROVEN", point, owed: [] as string[], ...cleanup,
				note: "Ownership could not be listed; fail-open, nothing was blocked." }, verification: "UNVERIFIED" };
		if (gate.decision === "refuse") {
			const blocked = new Map(gate.owed.map(row => [row.dir, `${row.dir} (${row.state}, bin ${row.bin})`]));
			for (const row of gate.cleanup?.held ?? []) blocked.set(row.dir, `${row.dir} (${row.reason}${row.detail ? `: ${row.detail}` : ""})`);
			const owed = [...blocked.values()];
			return { code: 1, data: { overall: "REFUSED", point, owed, ...cleanup },
				errors: [{ code: "SCRATCH_OWED",
					message: `Disposal refused at ${point}: ${owed.length} scratch dir(s) still held: ${owed.slice(0, 5).join("; ")}${owed.length > 5 ? ` and ${owed.length - 5} more` : ""}`,
					remediation: "Release each with omp-kit scratch release DIR --bin throwaway|evidence|promote [--ref file:PATH]; a hold is discharged by closing its bead." }],
				verification: "UNVERIFIED" };
		}
		return { code: 0, data: { overall: "OK", point, owed: [] as string[], ...cleanup }, verification: "UNVERIFIED" };
	}
	return refusal("UNKNOWN_SCRATCH_COMMAND", `Unknown scratch subcommand: ${sub}`, "Run omp-kit help scratch for exact grammar.");
}
for (const subcommand of ["plan", "release", "move", "apply", "mine", "new", "gate", "use", "unuse", "budget"]) registerCommandHandler(`scratch ${subcommand}`, scratchCommand);

for (const subcommand of ["plan", "reap", "reaper"]) registerCommandHandler(`checkouts ${subcommand}`, checkoutsCommand); registerCommandHandler("checkouts census", censusCommand); registerCommandHandler("checkout new", checkoutNewCommand); registerCommandHandler("checkout broker", checkoutBrokerCommand);

async function scratchIndexLockCommand(request: ParsedCommand): Promise<CliResult> {
	const repoFlag = request.flags.get("--repo");
	if (typeof repoFlag !== "string" || !isAbsolute(repoFlag) || resolve(repoFlag) !== repoFlag)
		return refusal("SCRATCH_REPO_REQUIRED", "scratch index-lock needs --repo ABSOLUTE_DIR",
			"Pass the repository root holding .git; nothing was changed.");
	if (request.flags.has("--apply"))
		return { code: 1, data: { overall: "FINDINGS", verdict: "APPLY_REFUSED", receipt: null }, verification: "UNVERIFIED" };
	const minAgeFlag = request.flags.get("--min-age-ms");
	const minAge = typeof minAgeFlag === "string" ? Number(minAgeFlag) : null;
	if (minAge !== null && (!Number.isInteger(minAge) || minAge < 0))
		return refusal("SCRATCH_MIN_AGE_INVALID", "--min-age-ms must be a non-negative integer", "Pass milliseconds, e.g. --min-age-ms 120000; nothing was changed.");
	// REAPCLI1 (ompkit-fp72.19.1.9.1): `--reap --yes` runs the gated reaper the help documents (empty, aged, no lsof
	// holder, no live index-writing git command in the worktree, unchanged identity; rename aside, never unlink, one ledger row each).
	// It used to fall through to the dry-run reporter and move nothing (jev's lock sat 7 days; cfsios today).
	const gitHelpers = reportOrphanedGitHelpers(repoFlag, scratchRunner);
	if (request.flags.has("--reap") && request.flags.has("--yes")) {
		const ledgerFlag = request.flags.get("--ledger");
		const ledger = typeof ledgerFlag === "string" ? ledgerFlag : defaultGitLockLedgerPath(process.env.HOME ?? "");
		const results = reapRepoGitLocks(repoFlag, { run: scratchRunner, staleAfterMs: minAge ?? reapStaleAfterMs() });
		let reaped = 0;
		let ledgerFailed = false;
		for (const result of results) {
			if (result.verdict !== "REAPED" || !result.receipt) continue;
			reaped++;
			if (!appendReapReceipt(ledger, result.receipt)) ledgerFailed = true;
		}
		return { code: ledgerFailed ? 1 : 0, data: {
			overall: ledgerFailed ? "FINDINGS" : reaped > 0 ? "CHANGED" : "OK", ledger, reaped,
			results: results.map(result => ({ file: result.file, verdict: result.verdict, holders: result.holders ?? [], moved_to: result.receipt?.movedTo ?? null })),
			orphaned_git_helpers: gitHelpers.helpers, git_helper_report: gitHelpers.status,
		}, verification: "PERFORMED" };
	}
	const outcome = maybeMoveStaleIndexLock(join(repoFlag, ".git"), {
		run: scratchRunner, staleAfterMs: minAge ?? indexLockStaleAfterMs(), dryRun: true,
	});
	return { code: 0, data: { overall: "OK", verdict: outcome.verdict, holders: outcome.holders ?? [], receipt: outcome.receipt ?? null,
		orphaned_git_helpers: gitHelpers.helpers, git_helper_report: gitHelpers.status }, verification: "UNVERIFIED" };
}
registerCommandHandler("scratch index-lock", scratchIndexLockCommand);
 async function ciStatusCommand(request: ParsedCommand): Promise<CliResult> {
 	const sub = request.command.name;
 	if (sub !== "status") return refusal("UNKNOWN_CI_COMMAND", `Unknown ci subcommand: ${sub}`, "Run omp-kit help ci for exact grammar.");
 	const stateRoot = receiptStateRoot();
 	if (stateRoot === null) return refusal("CI_STATE_UNAVAILABLE", "ci status needs a canonical absolute HOME/state root",
 		"Set a canonical HOME and XDG_STATE_HOME; nothing was fetched.");
 	const cache = readCacheFile(join(stateRoot, CACHE_NAME));
	if (cache === null) return { code: 3, data: { overall: "UNAVAILABLE", stale_after_ms: STALE_AFTER_MS, repos: {} }, verification: "UNVERIFIED" };
 	const data = readStatus(cache, Date.now());
	return { code: data.overall === "OK" ? 0 : 3, data: { overall: data.overall, stale_after_ms: data.stale_after_ms, repos: data.repos }, verification: "UNVERIFIED" };
 }
 registerCommandHandler("ci status", ciStatusCommand);
registerCommandHandler("ci wait", async (request) => {
	const startedAt = Date.now();
	const repo = request.flags.get("--repo");
	const sha = request.flags.get("--sha");
	const workflow = request.flags.get("--workflow") ?? "CI";
	const scope = request.flags.get("--scope") ?? "main";
	const since = request.flags.get("--since");
	const timeout = request.flags.get("--timeout-s") ?? "3600";
	if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) ||
		typeof sha !== "string" || !/^[a-fA-F0-9]{7,40}$/.test(sha) ||
		typeof workflow !== "string" || workflow.trim() === "" ||
		(scope !== "main" && scope !== "pr") ||
		typeof timeout !== "string" || !/^[0-9]+$/.test(timeout) || Number(timeout) <= 0 || Number(timeout) > 2147483 ||
		(since !== undefined && (typeof since !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(since) || !Number.isFinite(Date.parse(since)))))
		return refusal("INVALID_CI_WAIT", "ci wait requires --repo OWNER/REPO, --sha HEX (7–40), --scope main|pr, valid --since ISO8601 and positive --timeout-s (at most 2147483)", "Run omp-kit help ci.");
	if (scope === "pr") return {
		code: 3,
		data: { overall: "UNAVAILABLE", repo, sha, workflow, cache_age_ms: null, last_row: null },
		errors: [{
			code: "CI_PR_SCOPE_UNAVAILABLE",
			message: "ci wait subscribes to main-branch CI only; it cannot judge a pull request head.",
			remediation: "Open the exact pull request's checks to diagnose it. Land reads the required checks for the exact candidate once; do not poll or treat this refusal as a verdict.",
		}],
		verification: "UNVERIFIED",
	};
	const stateRoot = receiptStateRoot();
	if (stateRoot === null) return refusal("CI_STATE_UNAVAILABLE", "ci wait needs a canonical absolute HOME/state root", "Set canonical HOME and XDG_STATE_HOME.");
	const data = await waitForCi(join(stateRoot, CACHE_NAME), { repo, sha, workflow,
		sinceMs: typeof since === "string" ? Date.parse(since) : startedAt, timeoutMs: Number(timeout) * 1000 });
	return { code: data.overall === "PASS" ? 0 : data.overall === "FAIL" ? 1 : 3, data, verification: "UNVERIFIED" };
});
async function fleetCommand(request: ParsedCommand): Promise<CliResult> {
	if (request.command.name === "liveset") {
		const { ok, data, errors } = inspectFleetLiveset();
		const text = !request.json ? [`Fleet liveset (${data.enforcement}) — ${data.path}`, ...LIVESET_SETS.flatMap(name => [
			`${name} (${data[name].length})`,
			...data[name].map(row => `  ${row.agent ?? row.seat ?? "unknown"} in ${row.project ?? "unknown project"}${row.reason ? ` — ${row.reason}` : ""}`),
		])].join("\n") : null;
		return { code: ok ? 0 : 1, data: { overall: ok ? "OK" : "FINDINGS", ...data, ...(text ? { text } : {}) },
			errors: errors.map(error => ({ code: error.code, message: error.detail, remediation: "Check the operator file and native runtime evidence; nothing was changed." })), verification: errors.length > 0 ? "UNVERIFIED" : "PERFORMED" };
	}
	const report = flushPending(liveFleetIo(), request.flags.has("--apply"));
	if (report.overall === "UNAVAILABLE") return { code: 3, data: report, errors: [{ code: "TMUX_UNAVAILABLE", message: "No live tmux server answered list-panes", remediation: "Run on the fleet host; set TMUX_TMPDIR when the fleet uses a private socket directory." }], verification: "UNVERIFIED" };
	if (report.liveset_code) return refusal(report.liveset_code, "Fleet flush is not admitted by the operator liveset", LIVESET_REMEDIATION);
	return { code: report.panes.some((pane) => pane.result === "STILL_STUCK" || pane.liveset_code) ? 1 : 0, data: report, verification: report.applied ? "PERFORMED" : "UNVERIFIED" };
}
registerCommandHandler("fleet flush-pending", fleetCommand);
registerCommandHandler("fleet liveset", fleetCommand);
registerCommandHandler("fleet kit-load", request => {
	const argument = request.argument ?? "";
	const pid = Number(argument);
	const home = process.env.HOME;
	const journal = request.flags.get("--session-file");
	const expected = request.flags.get("--version");
	const activation = request.flags.get("--activation");
	if (!/^[1-9]\d*$/.test(argument) || !Number.isSafeInteger(pid) ||
		!home || !isAbsolute(home) || typeof journal !== "string" || !isAbsolute(journal) ||
		typeof expected !== "string" || compareVersions(expected, expected) !== 0 ||
		(activation !== undefined && (typeof activation !== "string" || !/^[A-Za-z0-9_-]{1,96}$/.test(activation))))
		return refusal("INVALID_KIT_LOAD_QUERY", "Provide the exact live PID, absolute session file and expected x.y.z version.", "Run omp-kit help fleet kit-load.");
	const observed = readKitLoad(home, pid, journal);
	const loaded = observed && (activation === undefined || observed.activationId === activation) ? observed : null;
	const order = loaded ? compareVersions(loaded.version, expected) : null;
	const overall = loaded?.version === expected ? "CURRENT" : order === -1 ? "STALE" : "UNKNOWN";
	return { code: overall === "CURRENT" ? 0 : overall === "STALE" ? 1 : 3,
		data: { overall, expected_version: expected, loaded,
			text: loaded ? `${overall}: PID ${pid} loaded Kit ${loaded.version} at activation ${loaded.activationId}` : `UNKNOWN: no matching Kit activation for PID ${pid}` },
		verification: overall === "UNKNOWN" ? "UNVERIFIED" : "PERFORMED" };
});
registerCommandHandler("fleet tern-window", (request) => {
	const binary = request.flags.get("--tern");
	const native = defaultTernIo().run([typeof binary === "string" ? binary : "tern", "inspect", "--json"]);
	const desktop = desktopTernWindow(native);
	if (!desktop.ok) return { code: 3, data: {},
		errors: [{ code: desktop.code, message: desktop.reason, remediation: "Use an explicit Tern selector or start exactly one local desktop window." }],
		verification: "UNVERIFIED" };
	return { code: 0, data: { window_key: desktop.key, text: desktop.key }, verification: "PERFORMED" };
});

/** Live RespawnDeps for fleet respawn: identity from record + inspect; start
 * time and exclusive holds from local read-only probes. */
function liveRespawnDeps(): RespawnDeps {
	return {
		...liveRespawnIdentity(),
		psStartMs: (pids: readonly number[]) => {
			const out = new Map<number, number | null>();
			if (pids.length === 0) return out;
			const run = Bun.spawnSync(["ps", "-o", "pid=,etime=", "-p", pids.join(",")], { stdout: "pipe", stderr: "pipe" });
			if (run.exitCode !== 0) return out;
			const now = Date.now();
			for (const line of run.stdout.toString().split("\n")) {
				const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
				if (!match) continue;
				const elapsed = parsePsElapsed(match[2]!);
				out.set(Number(match[1]), elapsed === null ? null : now - elapsed);
			}
			return out;
		},
		exclusiveHolds: (agent: string) => {
			try {
				const run = Bun.spawnSync(["am", "file_reservations", "active", process.cwd(), "--format", "json"], { stdout: "pipe", stderr: "pipe" });
				if (run.exitCode !== 0) return [];
				const rows: unknown = JSON.parse(run.stdout.toString());
				if (!Array.isArray(rows)) return [];
				const holds: string[] = [];
				for (const row of rows) {
					if (typeof row !== "object" || row === null || !("agent" in row) || !("paths" in row) || !("exclusive" in row)) continue;
					if (row.agent !== agent || row.exclusive !== true) continue;
					const paths: unknown = row.paths;
					if (!Array.isArray(paths)) continue;
					for (const path of paths) {
						if (typeof path === "string") holds.push(path);
					}
				}
				return holds;
			} catch {
				return [];
			}
		},
	};
}

function latestAppliedRelinkAt(): { createdAt: string; ms: number } | null {
	const stateRoot = receiptStateRoot();
	if (!stateRoot) return null;
	let best: { createdAt: string; ms: number } | null = null;
	let entries: string[] = [];
	try {
		entries = readdirSync(join(stateRoot, "receipts"));
	} catch {
		return null;
	}
	for (const entry of entries) {
		if (!entry.startsWith("plugin-") || !entry.endsWith(".json")) continue;
		try {
			const receipt = readPluginReceipt(join(stateRoot, "receipts", entry));
			const applied = receipt.rows.some((row) => row.status === "APPLIED");
			if (!applied) continue;
			const ms = Date.parse(receipt.created_at);
			if (Number.isNaN(ms)) continue;
			if (!best || ms > best.ms) best = { createdAt: receipt.created_at, ms };
		} catch {
			continue;
		}
	}
	return best;
}

async function respawnCommand(request: ParsedCommand): Promise<CliResult> {
	const panesFlag = request.flags.get("--panes");
	const selection = typeof panesFlag === "string" ? panesFlag.split(",").map((pane) => pane.trim()).filter((pane) => pane.length > 0) : [];
	const apply = request.flags.has("--apply") && request.flags.has("--yes");
	if (apply && selection.length === 0) {
		return refusal("PANES_REQUIRED", "fleet respawn --apply needs explicit --panes SESSION:window.pane labels",
			"Name the panes to respawn; nothing was changed.");
	}
	const io = liveFleetIo();
	const processes = io.processes();
	const relink = latestAppliedRelinkAt();
	if (!apply) {
		const report = reportStalePanes(io, liveRespawnDeps(), relink?.createdAt ?? null, "no applied plugin relink receipt found", processes);
		return { code: 0, data: { overall: "OK", applied: false, panes: report.panes }, verification: "UNVERIFIED" };
	}
	const result = respawnPanes(io, liveRespawnDeps(), relink?.createdAt ?? null, "no applied plugin relink receipt found", relink?.ms ?? 0, processes, selection, true);
	const failed = result.outcomes.some((outcome) => outcome.result === "FAILED" || outcome.liveset_code);
	return { code: failed ? 1 : 0, data: { overall: failed ? "FINDINGS" : "OK", applied: result.applied, panes: result.outcomes }, verification: result.applied ? "PERFORMED" : "UNVERIFIED" };
}
registerCommandHandler("fleet respawn", respawnCommand);
/**
 * ompkit-3isy.1 UPDREC1: resolve a PARTIAL update receipt whose postimages
 * verify. Requires --yes: the operator attests they inspected the audit and
 * postimages, exactly what the PENDING_RECOVERY remediation asks for.
 */
async function reconcileUpdateCommand(stateRoot: string, id: string, confirmed: boolean, prefixFlag: unknown): Promise<CliResult> {
	if (!confirmed)
		return refusal("CONSENT_REQUIRED", "Reconciling a pending update receipt resolves it; pass --yes after inspecting the audit and postimages",
			"Run omp-kit audit --json, verify both component postimages, then re-run with --yes; nothing was changed.");
	if (!/^[a-f0-9-]+$/.test(id))
		return refusal("INVALID_RECEIPT", "The reconcile target must name a pending receipt id",
			"Pass the receipt id from the PARTIAL update output; nothing was changed.");
	try {
		let prefix: string | undefined;
		if (prefixFlag !== undefined) {
			if (typeof prefixFlag !== "string" || !isAbsolute(prefixFlag) || resolve(prefixFlag) !== prefixFlag)
				return refusal("INVALID_PREFIX", "The reconcile prefix must be a canonical absolute install prefix",
					"Pass the absolute kit prefix holding releases/, or omit --prefix to derive it from the receipt postimage; nothing was changed.");
			prefix = prefixFlag;
		}
		const result = reconcilePendingUpdate({ stateRoot, prefix, id });
		const store = dirname(dirname(result.verified.binary));
		const binary = join(dirname(dirname(store)), "bin", "omp-kit");
		const relink = await relinkKitPlugin(binary, store);
		const envelope = { code: 0, data: { overall: "OK", scope: "kit", action: "RECONCILED", receipt_id: result.receiptId,
			active_version: result.activeVersion, verified: result.verified } };
		if (!relink.ok) {
			const failure = updatePostApplyEnvelope(envelope, relink, null, store);
			// A reconcile is APPLIED only after every covered profile is verified; retain the failed attempt details.
			return { ...failure, data: { ...failure.data, plugin_relink: "NOT_RUN" } };
		}
		const relinked = { ...envelope.data, plugin_relink: "APPLIED", plugin_receipt_id: relink.receiptId,
			plugin_undo_command: relink.undoCommand, plugin_relink_detail: relink.detail };
		// STATERETAIN1: a reconcile completes an activation whose postcheck failed, which is how every local
		// install since 0.2.106 ended; without retention here releases/ grew to 78 dirs. Same keep set as update.
		const prefixRoot = dirname(dirname(store));
		const retention = retainReleases(prefixRoot, stateRoot, result.activeVersion, [runningReleaseVersion(prefixRoot)]);
		if (retention.status === "FAILED") return { code: 1, data: { ...relinked, overall: "FINDINGS", retention }, errors: [{
			code: "KIT_RETENTION_FAILED",
			message: `Reconcile applied, but release retention failed: ${retention.reason ?? "unknown"}`,
			remediation: "Inspect the prefix releases/ and state poll-* dirs; rerun the reconcile or prune manually after verifying the active link.",
		}], verification: "UNVERIFIED" };
		return { code: 0, data: { ...relinked, retention }, verification: "UNVERIFIED" };
	} catch (error) {
		const code = error instanceof Error ? error.message : "";
		if (code === "PENDING_RECOVERY") return { code: 1, data: { overall: "FAIL", scope: "kit", action: "REFUSED", receipt_id: id },
			errors: [{ code, message: "Recorded postimage does not match the live install; the receipt stays pending",
				remediation: "Inspect omp-kit audit and the live postimages; reconcile only a false PARTIAL, or undo the update." }], verification: "UNVERIFIED" };
		if (code === "KIT_RECEIPT_INVALID") return refusal("KIT_RECEIPT_INVALID", "No pending update receipt with that id, or its activation record is missing or moved on",
			"List pending receipts with omp-kit audit --json; nothing was changed.");
		if (code === "LOCK_BUSY") return refusal("LOCK_BUSY", "Another kit update holds the update lock",
			"Wait for it to finish, then retry; nothing was changed.");
		return refusal("KIT_RECONCILE_REFUSED", "The pending receipt could not be reconciled",
			"Inspect omp-kit audit and the private receipt; nothing was changed.");
	}
}
function updateHoldRefusal(error: KitUpdateHoldError): CliResult {
	const invalid = error.code === "KIT_UPDATE_HOLD_INVALID";
	const held = error.code === "KIT_UPDATE_ROLLBACK_HELD";
	const message = invalid ? "The kit activation evidence cannot establish a safe update"
		: held ? `Kit ${error.version} is held after rollback`
		: "An explicit retry must name the same held release as --version";
	return { code: 2, data: { overall: "FINDINGS", action: "REFUSED", status: invalid ? "INVALID" : held ? "HELD" : "REFUSED",
		receipt_id: error.receiptId, target_version: error.version, reason: error.code }, errors: [{
		code: error.code, message,
		remediation: invalid ? "Inspect the named activation receipt; do not retry until its identity is understood."
			: held ? `Wait for a newer release, or pass --retry-held ${error.version} with --apply and the exact certified release index and archive.`
			: "Run omp-kit update status to find a held version before specifying --retry-held.",
	}], verification: "UNVERIFIED" };
}

function updateStatusCommand(request: ParsedCommand): CliResult {
	const stateRoot = receiptStateRoot(), release = kitIdentity().release.root;
	const prefix = request.flags.get("--prefix") ?? (release ? dirname(dirname(release)) : null);
	if (!stateRoot || typeof prefix !== "string" || !isAbsolute(prefix) || resolve(prefix) !== prefix)
		return refusal("UPDATE_CONTEXT_UNAVAILABLE", "Cannot read kit update status without a canonical install prefix and state root",
			"Run the installed kit or supply its absolute prefix with --prefix.");
	try {
		const status = kitUpdateStatus(prefix, stateRoot);
		return { code: status.status === "UNKNOWN" ? 3 : 0, data: { overall: status.status === "READY" ? "OK" : "FINDINGS", ...status }, verification: "UNVERIFIED" };
	} catch (error) {
		if (error instanceof KitUpdateHoldError) return updateHoldRefusal(error);
		return refusal("KIT_UPDATE_STATUS_UNAVAILABLE", "Cannot verify pending kit update state",
			"Inspect the native update state; no network or install action was performed.");
	}
}

async function updateCommand(request: ParsedCommand): Promise<CliResult> {
	const scope = "kit";
	const applying = request.flags.has("--apply");
	const home = process.env.HOME, stateRoot = receiptStateRoot(), release = kitIdentity().release.root;
	if (!home || !isAbsolute(home) || !stateRoot || !release)
		return refusal("UPDATE_CONTEXT_UNAVAILABLE", "An installed kit and canonical absolute HOME/state root are required",
			"Install a verified local kit archive, then set a canonical HOME and XDG_STATE_HOME.");
	const reconcileId = request.flags.get("--reconcile");
	const version = request.flags.get("--version"), indexPath = request.flags.get("--index"), archivePath = request.flags.get("--archive");
	const retryHeld = request.flags.get("--retry-held");
	if (retryHeld !== undefined && (!applying || typeof reconcileId === "string" || typeof retryHeld !== "string" || retryHeld !== version))
		return updateHoldRefusal(new KitUpdateHoldError("KIT_RETRY_HELD_MISMATCH", null));
	if (typeof reconcileId === "string") return reconcileUpdateCommand(stateRoot, reconcileId, request.flags.has("--yes"), request.flags.get("--prefix"));
	if (typeof version !== "string" || typeof indexPath !== "string" || typeof archivePath !== "string" ||
		![indexPath, archivePath].every(path => isAbsolute(path) && resolve(path) === path))
		return refusal("LOCAL_SOURCE_REQUIRED", "Kit update requires an exact version and matching absolute local index/archive paths",
			"Pass --version X.Y.Z --index ABSOLUTE_INDEX --archive ABSOLUTE_ARCHIVE; no public latest endpoint is assumed.");
	if ((process.platform !== "darwin" && process.platform !== "linux") || (process.arch !== "arm64" && process.arch !== "x64"))
		return refusal("UNSUPPORTED_PLATFORM", "No native kit archive target is available for this operating system or architecture",
			"Use a supported macOS or GNU/Linux arm64/x64 target.");
	const input: KitUpdateInput = { prefix: dirname(dirname(release)), stateRoot, home, platform: {
		os: process.platform, arch: process.arch, libc: process.platform === "darwin" ? "none" : "gnu",
	}, version, sourceTag: `v${version}`, indexPath, archivePath };
	const plan = await planKitUpdate(input);
	if (!("current" in plan))
		return { code: plan.exitCode, data: { overall: "UNVERIFIED", scope, action: "REFUSED", reason: plan.reason },
			verification: "UNVERIFIED" };
	if (!applying)
		return { code: 0, data: { overall: "UNVERIFIED", scope, action: "PLAN",
			kit: { status: plan.status, start: plan.current.version, target: plan.release.version,
				source: plan.provenance, asset_sha256: plan.release.asset.sha256 },
		}, verification: "UNVERIFIED" };
	try {
		const outcome = await applyKitUpdate(plan, typeof retryHeld === "string" ? { retryHeld } : {});
		const envelope = kitUpdateEnvelope(plan, outcome);
		if (outcome.status !== "UPDATED") return envelope;
		// TCCPROMPT1: probe omp after installing, before the plugin link moves. Only a
		// probe that does not finish inside the deadline refuses the update with
		// UPGRADE_HELD: the plugin link is not moved and no notice goes out. A start
		// that exits (zero or not) is healthy, and an unspawnable omp is unprobeable,
		// so both proceed to relinking. The probe sits here, not before the install,
		// because applyKitUpdate is atomic and omp is deliberately absent from
		// hermetic updater journeys (PARTIAL there must stay PARTIAL). No hold file is
		// written (upgrade-hold.ts is a read-only switch with no writer API).
		const probe = await runStartProbe();
		if (probe.timedOut) {
			return { code: 1,
				data: { overall: "FINDINGS", scope, action: "REFUSED", reason: "UPGRADE_HELD",
					start_probe: { started: probe.started, timed_out: probe.timedOut, exit: probe.exit, tail: probe.tail } },
				errors: [{ code: "UPGRADE_HELD",
					message: `omp did not start inside the deadline; the kit update to ${plan.release.version} was held after installing: plugin link not moved, no notice emitted`,
					remediation: "Start omp once by hand; when it answers, retry the update or reconcile the pending receipt." }],
				verification: "UNVERIFIED" };
		}
		const prefix = dirname(dirname(release));
		const binary = join(prefix, "bin", "omp-kit");
		const store = outcome.activeVersion ? join(prefix, "releases", outcome.activeVersion) : null;
		const link = store
			? await relinkKitPlugin(binary, store)
			: { ok: false as const, detail: "updated release version is missing or invalid" };
	if (!link.ok) return updatePostApplyEnvelope(envelope, link, null, store);
		const manifest = await applyActivationManifest({ root: store, home, stateRoot, binary });
		const finished = updatePostApplyEnvelope(envelope, link, manifest, store);
		if (finished.code !== 0 || outcome.activeVersion === null) return finished;
		// STATERETAIN1 (ompkit-1ra0d.62): a manual update retains like the job does —
		// active, last five, pinned and the still-running release survive; older
		// release and poll dirs are pruned on the same path. A failed retention
		// is FINDINGS, never a silent skip.
		const retention = retainReleases(prefix, stateRoot, outcome.activeVersion, [runningReleaseVersion(prefix)]);
		if (retention.status === "FAILED") {
			return { code: 1, data: { ...finished.data, overall: "FINDINGS", retention }, errors: [...(finished.errors ?? []), {
				code: "KIT_RETENTION_FAILED",
				message: `Kit update applied, but release retention failed: ${retention.reason ?? "unknown"}`,
				remediation: "Inspect the prefix releases/ and state poll-* dirs; rerun the update or prune manually after verifying the active link.",
			}], verification: "UNVERIFIED" };
		}
		return { ...finished, data: { ...finished.data, retention } };
	} catch (error) {
		if (error instanceof KitUpdateHoldError) return updateHoldRefusal(error);
		const code = error instanceof Error ? error.message : "";
		if (code === "PENDING_RECOVERY") return { code: 1, data: { overall: "FAIL", scope, action: "PARTIAL" },
			errors: [{ code, message: "Previous kit/OMP update requires recovery",
				remediation: "Inspect omp-kit audit and verify both component postimages before another update." }], verification: "UNVERIFIED" };
		if (code.startsWith("KIT_ATTESTATION_")) return refusal(code.split(":", 1)[0]!, code,
			"Supply the exact archive's authentic .sigstore.json bundle, gh and Python 3; restore GitHub tag/verification authority. No update was activated.");
		return refusal("KIT_UPDATE_REFUSED", "Kit version, archive, state or lock failed locked revalidation",
			"Inspect the exact archive and audit receipt; no completed update is claimed.");
	}
}
function planningScoreCommand(request: ParsedCommand): CliResult {
	const repoFlag = request.flags.get("--repo");
	if (repoFlag !== undefined && (typeof repoFlag !== "string" || !repoFlag.trim()))
		return refusal("INVALID_FLAG", "--repo requires a non-empty repository path", "Use omp-kit planning score --repo PATH or --fleet.");
	const kitRoot = kitIdentity().release.root ?? resolve(import.meta.dir, "..");
	return runPlanningScore({ kitRoot, ...(typeof repoFlag === "string" ? { repoPath: repoFlag } : {}), fleet: request.flags.has("--fleet"), cwd: process.cwd(), home: process.env.HOME, record: request.flags.has("--record") });
}
registerTernHandlers(registerCommandHandler);
registerCommandHandler("planning process", (request) => runPlanningProcessCompareCli(request.flags, kitIdentity().release.root ?? resolve(import.meta.dir, ".."), request.argument)); registerCommandHandler("planning score", planningScoreCommand); registerCommandHandler("planning skills", planningSkillsCommand); registerCommandHandler("prior-art search", priorArtSearchCommand); registerCommandHandler("prior-art blind", priorArtBlindCommand);
function planningConvertCommand(request: ParsedCommand): CliResult {
	const planFlag = request.flags.get("--plan");
	const missionFlag = request.flags.get("--mission");
	const dryRun = request.flags.has("--dry-run");
	const apply = request.flags.has("--apply");
	if (request.flags.has("--admit")) {
		if (dryRun || apply || ["--db", "--yes", "--amend-acceptance"].some(flag => request.flags.has(flag)))
			return refusal("MODE_CONFLICT", "--admit is read-only and cannot be combined with conversion flags.", "Use only --admit --plan PATH --mission M --tracker-root DIR [--actor ACTOR].");
		const actorFlag = request.flags.get("--actor");
		if (request.flags.has("--actor") && (typeof actorFlag !== "string" || !actorFlag.trim()))
			return refusal("INVALID_FLAG", "--actor requires a non-empty actor name.", "Pass the admitting actor name, or omit --actor to skip the self-admit identity check.");
		const trackerRoot = request.flags.get("--tracker-root");
		if (typeof planFlag !== "string" || !planFlag.trim() || typeof missionFlag !== "string" || !missionFlag.trim()
			|| typeof trackerRoot !== "string" || !trackerRoot.trim())
			return refusal("INVALID_FLAG", "--admit requires --plan, --mission and --tracker-root.", "Use --admit --plan PATH --mission M --tracker-root DIR.");
		return runPlanningAdmission({ planPath: planFlag, mission: missionFlag, trackerRoot, ...(typeof actorFlag === "string" ? { actor: actorFlag } : {}) });
	}
	if (dryRun && apply)
		return refusal("MODE_CONFLICT", "Choose exactly one of --dry-run or --apply.", "Use --dry-run with --db DIR or --apply with --tracker-root DIR.");
	if (!dryRun && !apply)
		return refusal("MODE_REQUIRED", "Planning conversion requires either --dry-run or --apply.", "Use --dry-run with --db DIR or --apply with --tracker-root DIR.");
	if (typeof planFlag !== "string" || !planFlag.trim())
		return refusal("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Use omp-kit planning convert --plan PATH --mission M with one explicit mode.");
	if (typeof missionFlag !== "string" || !missionFlag.trim())
		return refusal("INVALID_FLAG", "--mission requires a non-empty slug", "Use omp-kit planning convert --plan PATH --mission M with one explicit mode.");
	const actor = request.flags.get("--actor");
	if (request.flags.has("--actor") && !apply)
		return refusal("INVALID_FLAG", "--actor is valid only with --apply or --admit.", "Dry-run writes use the synthetic planning-convert-dry-run actor, not a verified identity; --admit accepts it as the admitting actor.");
	if (apply) {
		if (typeof actor !== "string" || !actor.trim())
			return refusal("INVALID_FLAG", "--apply requires an explicit --actor for native audit attribution.", "Pass the actual writer name; this flag does not verify pane identity or authorize policy bypass.");
		if (request.flags.has("--db"))
			return refusal("INVALID_FLAG", "--db is valid only with --dry-run.", "Use --apply with --tracker-root DIR.");
		const trackerRoot = request.flags.get("--tracker-root");
		if (typeof trackerRoot !== "string" || !trackerRoot.trim())
			return refusal("INVALID_FLAG", "--tracker-root requires a non-empty selected tracker path", "Use omp-kit planning convert --plan PATH --mission M --apply --tracker-root DIR --actor ACTOR.");
		return runPlanningConvert({ planPath: planFlag, mission: missionFlag, apply: true, trackerRoot, actor, amendAcceptance: request.flags.has("--amend-acceptance"), cwd: process.cwd() });
	}
	if (request.flags.has("--tracker-root"))
		return refusal("INVALID_FLAG", "--tracker-root is valid only with --apply.", "Use --dry-run with --db DIR.");
	if (request.flags.has("--yes"))
		return refusal("INVALID_FLAG", "--yes is valid only with --apply.", "Use --dry-run with --db DIR, or choose --apply to confirm a tracker write.");
	if (request.flags.has("--amend-acceptance"))
		return refusal("INVALID_FLAG", "--amend-acceptance is valid only with --apply.", "Use --dry-run with --db DIR, or choose --apply with --amend-acceptance to reconcile changed acceptance.");
	const databaseFlag = request.flags.get("--db");
	if (typeof databaseFlag !== "string" || !databaseFlag.trim())
		return refusal("INVALID_FLAG", "--db requires a non-empty isolated directory", "Use a fresh path under var/agent-tmp with an .owner file.");
	return runPlanningConvert({ planPath: planFlag, mission: missionFlag, dbDir: databaseFlag, cwd: process.cwd() });
}
registerCommandHandler("planning convert", planningConvertCommand);
function planningPromptCommand(request: ParsedCommand): CliResult {
	const flag = (name: string): string | undefined | CliResult => {
		const value = request.flags.get(name);
		if (value === undefined) return undefined;
		if (typeof value !== "string" || !value.trim()) return refusal("INVALID_FLAG", `${name} requires a non-empty value`, "Use omp-kit help planning.");
		return value;
	};
	const plan = flag("--plan"), out = flag("--out");
	for (const value of [plan, out]) if (typeof value === "object") return value;
	const competingFlag = request.flags.get("--competing");
	if (competingFlag !== undefined && (typeof competingFlag !== "string" || competingFlag.split("\n").some(file => !file.trim())))
		return refusal("INVALID_FLAG", "--competing requires a non-empty file path", "Use --competing FILE once per competing plan.");
	return runPlanningPrompt({ kitRoot: kitIdentity().release.root ?? resolve(import.meta.dir, ".."), name: request.argument ?? "",
		...(typeof plan === "string" ? { plan } : {}), competing: typeof competingFlag === "string" ? competingFlag.split("\n") : [],
		fleet: request.flags.has("--fleet"), ...(typeof out === "string" ? { out } : {}), cwd: process.cwd(), env: process.env });
}
registerCommandHandler("planning prompt", planningPromptCommand);
function planningKickoffCommand(request: ParsedCommand): CliResult {
	if (request.argument !== "check")
		return refusal("INVALID_ARGUMENT", "Use `planning kickoff check --file PATH`", "Run `omp-kit help planning kickoff` for the exact grammar.");
	const fileFlag = request.flags.get("--file");
	if (typeof fileFlag !== "string" || !fileFlag.trim())
		return refusal("INVALID_FLAG", "--file requires a non-empty kickoff Markdown path", "Use omp-kit planning kickoff check --file PATH.");
	return runPlanningKickoff({ file: fileFlag, cwd: process.cwd() });
}
registerCommandHandler("planning kickoff", planningKickoffCommand); registerCommandHandler("planning adopt", runPlanningAdoptCommand);
function planningReviewsCommand(request: ParsedCommand): CliResult {
	const plan = request.flags.get("--plan");
	const findings = request.flags.get("--findings");
	const dispositions = request.flags.get("--dispositions"); const sealRounds = request.flags.get("--seal-rounds");
	if (typeof plan !== "string" || !plan.trim())
		return refusal("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Use omp-kit planning reviews --plan PATH --findings PATH --dispositions PATH.");
	if (typeof findings !== "string" || !findings.trim())
		return refusal("INVALID_FLAG", "--findings requires a non-empty JSONL path", "Use omp-kit planning reviews --plan PATH --findings PATH --dispositions PATH.");
	if (typeof dispositions !== "string" || !dispositions.trim())
		return refusal("INVALID_FLAG", "--dispositions requires a non-empty JSONL path", "Use omp-kit planning reviews --plan PATH --findings PATH --dispositions PATH.");
	return runPlanningReviews({ plan, findings, dispositions, table: request.flags.has("--table"), sealRounds: typeof sealRounds === "string" && sealRounds.trim() ? sealRounds : undefined, cwd: process.cwd() });
}
registerCommandHandler("planning reviews", planningReviewsCommand); registerCommandHandler("planning review", planningReviewCommand);
async function planningRoundCommand(request: ParsedCommand): Promise<CliResult> {
	const plan = request.flags.get("--plan");
	const mission = request.flags.get("--mission");
	const reviewerModel = request.flags.get("--reviewer-model");
	const out = request.flags.get("--out"); const plantedMenu = request.flags.get("--planted-menu"); const modeResult = planningRoundModesCommand(request, { cwd: process.cwd(), kitRoot: kitIdentity().release.root ?? resolve(import.meta.dir, "..") }); if (modeResult !== null) return modeResult;
	if (typeof plan !== "string" || !plan.trim())
		return refusal("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
	if (typeof mission !== "string" || !mission.trim())
		return refusal("INVALID_FLAG", "--mission requires a non-empty slug", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
	if (typeof reviewerModel !== "string" || !reviewerModel.trim())
		return refusal("INVALID_FLAG", "--reviewer-model requires a non-empty model", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
	if (typeof out !== "string" || !out.trim())
		return refusal("INVALID_FLAG", "--out requires a non-empty directory", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
	const result = await runPlanningRound({ plan, mission, reviewerModel, outDir: out, plantedMenu: typeof plantedMenu === "string" && plantedMenu.trim() ? plantedMenu : undefined, cwd: process.cwd(), kitRoot: kitIdentity().release.root ?? resolve(import.meta.dir, "..") }); writeRoundSnapshot(result, plan, out); return result;
}
registerCommandHandler("planning round", planningRoundCommand);
function missionValidateCommand(request: ParsedCommand): CliResult {
	const projectFlag = request.flags.get("--project");
	if (projectFlag !== undefined && (typeof projectFlag !== "string" || !projectFlag.trim()))
		return refusal("INVALID_FLAG", "--project requires a non-empty path", "Use omp-kit mission validate --project PATH or run from the project root.");
	const projectRoot = resolve(typeof projectFlag === "string" ? projectFlag : process.cwd());
	const report = validateMissionRecord(projectRoot);
	const code = report.errors.some(error => error.startsWith("MISSION_RECORD_MISSING:"))
		? 2
		: report.overall === "VALID" ? 0 : 1;
	return { code, data: { ...report }, verification: "PERFORMED" };
}
registerCommandHandler("mission validate", missionValidateCommand);
// GATEDIAG1 (ompkit-fp72.135.3.16): one complete diagnostic before the act; nothing is changed.
function preflightResult(env: Awaited<ReturnType<typeof preflightCommit>>): CliResult {
	const blocking = env.findings.filter(f => f.blocking).length;
	return { code: env.ok ? 0 : 1, data: { overall: env.ok ? "OK" : "FINDINGS", act: env.act, target: env.target, snapshot: env.snapshot, blocking, findings: env.findings, text: renderEnvelope(env) }, verification: "PERFORMED" };
}
function preflightProject(request: ParsedCommand): string | CliResult {
	const flag = request.flags.get("--project");
	if (flag !== undefined && (typeof flag !== "string" || !flag.trim())) return refusal("INVALID_FLAG", "--project requires a non-empty path", "Pass --project PATH or run from the repository root.");
	return resolve(typeof flag === "string" ? flag : process.cwd());
}
// AUTOCOMPLETE1 [b] (ompkit-fp72.135.3.17): the one non-author close verb; CLOSEPASS1 (ompkit-774u.52) --live-readback [--all].
registerCommandHandler("verify", async request => {
	const actorFlag = request.flags.get("--actor");
	const actor = typeof actorFlag === "string" && actorFlag.trim() ? actorFlag.trim() : process.env.AGENT_NAME;
	const familyFlag = request.flags.get("--family");
	const family = typeof familyFlag === "string" ? familyFlag : undefined;
	const lessonFlag = request.flags.get("--lesson");
	if (lessonFlag !== undefined && (typeof lessonFlag !== "string" || !lessonFlag.trim()))
		return refusal("INVALID_FLAG", "--lesson requires non-empty text", "Pass --lesson TEXT or leave an author Lesson: comment before verification.");
	const lesson = typeof lessonFlag === "string" ? lessonFlag : undefined;
	// LESSONCLASS1 (ompkit-oomwx): the close lesson is typed. Both flags are required whenever a lesson is
	// recorded; each is validated by the lessons writer before any tracker act, so a bad class or a target
	// the export does not contain refuses the close instead of writing an unusable row.
	const lessonClassFlag = request.flags.get("--lesson-class");
	if (lessonClassFlag !== undefined && (typeof lessonClassFlag !== "string" || !lessonClassFlag.trim()))
		return refusal("INVALID_FLAG", "--lesson-class requires a failure class", "Pass --lesson-class CLASS from omp-kit lessons add --help, or leave the lesson unrecorded.");
	const lessonClass = typeof lessonClassFlag === "string" ? lessonClassFlag.trim() : undefined;
	const lessonTargetFlag = request.flags.get("--lesson-target");
	if (lessonTargetFlag !== undefined && (typeof lessonTargetFlag !== "string" || !lessonTargetFlag.trim()))
		return refusal("INVALID_FLAG", "--lesson-target requires path:line or 'NONE: <reason>'", "Pass --lesson-target src/x.ts:12, or 'NONE: no code target'.");
	const lessonTarget = typeof lessonTargetFlag === "string" ? lessonTargetFlag.trim() : undefined;
	// VERIFYBG1 (ompkit-1ra0d.258): a background task verifier rides --verifier-label with its parent
	// seat and session id; the recorder stays --actor/AGENT_NAME. Any one flag requires all three.
	const verifierText = (name: string): string | null | undefined => {
		const value = request.flags.get(name);
		if (value === undefined) return undefined;
		if (typeof value !== "string" || !value.trim()) return null;
		return value.trim();
	};
	const vLabel = verifierText("--verifier-label"), vParent = verifierText("--verifier-parent"), vSession = verifierText("--verifier-session");
	if (vLabel === null || vParent === null || vSession === null)
		return refusal("INVALID_FLAG", "a background verifier flag needs non-empty text", "Pass --verifier-label L --verifier-parent P --verifier-session S, all three with text.");
	const verifier = vLabel === undefined && vParent === undefined && vSession === undefined ? undefined : { label: vLabel ?? "", parent: vParent ?? "", session: vSession ?? "" };
	const repo = verifyProject(request.flags.get("--project"));
	// VERIFYXREPO1 (ompkit-haadl): --tracker decouples bead resolution from the export repo.
	// Absent, the tracker resolves from --project exactly as before.
	const trackerFlag = request.flags.get("--tracker");
	if (trackerFlag !== undefined && (typeof trackerFlag !== "string" || !trackerFlag.trim()))
		return refusal("INVALID_FLAG", "--tracker requires a non-empty path", "Pass --tracker PATH naming the repo whose tracker holds the bead, or omit it to resolve the tracker from --project.");
	const trackerRepo = typeof trackerFlag === "string" && trackerFlag.trim() ? verifyProject(trackerFlag) : undefined;
	// EXPORTCFSENV1 (ompkit-m3nny): --input NAME=PATH (repeatable) offers an export-declared run input to this replay.
	const inputFlag = request.flags.get("--input");
	const inputs: { name: string; path: string }[] = [];
	for (const value of typeof inputFlag === "string" ? inputFlag.split("\n") : inputFlag === undefined ? [] : [""]) {
		const eq = value.indexOf("=");
		if (eq <= 0 || eq === value.length - 1)
			return refusal("INVALID_FLAG", `--input needs NAME=PATH, got ${JSON.stringify(value)}`, "Pass --input NAME=/absolute/path for each input the export declares in .omp/verify-inputs.json.");
		if (inputs.some(input => input.name === value.slice(0, eq)))
			return refusal("INVALID_FLAG", `--input names ${value.slice(0, eq)} more than once`, "Pass each declared input once.");
		inputs.push({ name: value.slice(0, eq), path: value.slice(eq + 1) });
	}
	if (inputs.length > 0 && (request.flags.get("--live-readback") === true || request.flags.get("--record") !== undefined))
		return refusal("INVALID_FLAG", "--input applies only to an exact-export replay", "Use --input with omp-kit verify BEAD --export SHA.");
	const dryRun = request.flags.get("--dry-run") === true;
	if (request.flags.get("--all") === true && request.flags.get("--live-readback") !== true) return refusal("INVALID_FLAG", "--all is only valid with --live-readback", "Use omp-kit verify --live-readback --all.");
	// SELFREPLAY1 (ompkit-1elej): the assignee's own pre-handover replay of the exact published export; it stands alone.
	const selfReplay = request.flags.get("--self-replay") === true;
	if (selfReplay && (dryRun || request.flags.get("--live-readback") === true || verifier !== undefined)) return refusal("INVALID_FLAG", "--self-replay cannot combine with --dry-run, --live-readback or a background verifier", "Use omp-kit verify BEAD --export SHA --self-replay on its own, as the bead's assignee.");
	// BOXRECORD1 (ompkit-89qba): `--record` is a thin wrapper over recordBox: it runs
	// one command with the bounded runner and prints the proposed box; it never touches a bead.
	// BOXRECORD-FINDING1 (ompkit-284oo): the code side is right: --record stands alone, takes
	// no BEAD positional, and refuses --dry-run, --live-readback, --all, verifier flags and --self-replay.
	const recordCmd = request.flags.get("--record"), expectTextFlag = request.flags.get("--expect-text");
	if (recordCmd === undefined && expectTextFlag !== undefined) return refusal("INVALID_FLAG", "--expect-text requires --record", "Use omp-kit verify --record \"COMMAND\" --expect-text \"TEXT\".");
	if (recordCmd !== undefined) {
		if (request.argument) return refusal("UNEXPECTED_ARGUMENT", "--record takes no bead argument", "Run omp-kit verify --record \"COMMAND\" with no BEAD; --record proposes a box without touching any bead.");
		if (dryRun || request.flags.get("--live-readback") === true || request.flags.get("--all") === true || verifier !== undefined) return refusal("INVALID_FLAG", "--record cannot combine with --dry-run, --live-readback, --all or a background verifier", "Run omp-kit verify --record \"COMMAND\" on its own.");
		if (selfReplay) return refusal("INVALID_FLAG", "--record cannot combine with --self-replay", "Run omp-kit verify --record \"COMMAND\" on its own.");
		try {
			const rec = await recordBox(recordCmd.trim(), { cwd: repo, expectedText: typeof expectTextFlag === "string" ? expectTextFlag : undefined });
			return { code: 0, data: request.json ? { overall: "OK", box: rec.box, command: rec.command, rc: rec.rc, observed: rec.observed, expected: rec.expected } : { text: rec.box }, verification: "PERFORMED" };
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { code: 1, data: { overall: "UNVERIFIED" }, errors: [{ code: "RECORD_REFUSED", message, remediation: "Run a command that exits completely and prints the claimed text; nothing was recorded." }], verification: "NOT_RUN" };
		}
	}
	if (request.flags.get("--live-readback") === true) {
		if (!actor) return refusal("NO_SEAT_IDENTITY", "no --actor and no AGENT_NAME", "Pass --actor NAME or export AGENT_NAME.");
		if (request.flags.get("--all") === true) {
			const all = await liveReadbackAll({ repo, trackerRepo, actor, family, lesson, dryRun, ...(lessonClass === undefined ? {} : { lessonClass }), ...(lessonTarget === undefined ? {} : { lessonTarget }) });
			const unread = all.visited.length === 0 && !all.ok;
			let code: 0 | 1 | 2 = unread ? 2 : 0;
			let replayed = false;
			for (const result of all.results) {
				if (result.code !== "CLOSED" && result.code !== "DRY_RUN" && result.code !== "REWORK") code = 2;
				else if (result.code === "REWORK" && code === 0) code = 1;
				if (result.replays.length > 0) replayed = true;
			}
			return { code, data: { overall: unread ? "UNVERIFIED" : all.ok ? "OK" : "FINDINGS", visited: all.visited, results: all.results.map(r => ({ bead: r.bead, code: r.code, replays: r.replays, acts: r.acts, log: r.log, ...(r.rollback === undefined ? {} : { rollback: r.rollback }) })), log: all.log }, verification: dryRun || !replayed ? "NOT_RUN" : "PERFORMED" };
		}
		if (!request.argument) return refusal("MISSING_ARGUMENT", "A LIVEREADBACK bead id is required", "Use omp-kit verify CHILD --live-readback, or --live-readback --all.");
		const live = await liveReadback({ bead: request.argument, repo, trackerRepo, actor, family, lesson, dryRun, ...(lessonClass === undefined ? {} : { lessonClass }), ...(lessonTarget === undefined ? {} : { lessonTarget }) });
		return { code: live.code === "CLOSED" || live.code === "DRY_RUN" ? 0 : live.code === "REWORK" ? 1 : 2, data: { overall: live.code, bead: live.bead, export: live.export, replays: live.replays, acts: live.acts, log: live.log, ...(live.rollback === undefined ? {} : { rollback: live.rollback }) }, verification: live.code === "DRY_RUN" || live.replays.length === 0 ? "NOT_RUN" : "PERFORMED" };
	}
	if (!request.argument) return refusal("MISSING_ARGUMENT", "A bead id is required", "Use omp-kit verify BEAD --export SHA.");
	const exportSha = request.flags.get("--export");
	if (typeof exportSha !== "string" || !/^[0-9a-f]{7,40}$/.test(exportSha.trim())) return refusal("INVALID_FLAG", "--export requires a commit sha", "Pass --export <sha> of the exact commit to replay.");
	if (!actor && verifier === undefined) return refusal("NO_SEAT_IDENTITY", "no --actor and no AGENT_NAME", "Pass --actor NAME or export AGENT_NAME.");
	const recorder = actor ?? verifier?.parent ?? "";
	if (verifier !== undefined && recorder === "") return refusal("NO_SEAT_IDENTITY", "no --actor, no AGENT_NAME and no verifiable parent seat", "Pass --verifier-label L --verifier-parent P --verifier-session S with a registered parent seat.");
	// The producer of --input files is the process that started this CLI run.
	const res = await verifyBead({ bead: request.argument, exportSha: exportSha.trim(), repo, trackerRepo, actor: recorder, family, lesson, dryRun, ...(lessonClass === undefined ? {} : { lessonClass }), ...(lessonTarget === undefined ? {} : { lessonTarget }), ...(selfReplay ? { selfReplay } : {}), ...(verifier === undefined ? {} : { verifier }), ...(inputs.length > 0 ? { inputs, inputProducer: process.ppid } : {}) });
	const code = res.code === "SELF_REPLAY" ? (res.ok ? (res.receipt?.path === null ? 2 : 0) : 1) : res.code === "CLOSED" || res.code === "DRY_RUN" ? 0 : res.code === "REWORK" ? 1 : 2;
	return { code, data: { overall: res.code, bead: res.bead, export: res.export, replays: res.replays, acts: res.acts, log: res.log, ...(res.receipt === undefined ? {} : { receipt: res.receipt }), ...(res.child === undefined ? {} : { child: res.child }), ...(res.rollback === undefined ? {} : { rollback: res.rollback }) }, verification: res.code === "DRY_RUN" || res.replays.length === 0 ? "NOT_RUN" : "PERFORMED" };
}); registerCommandHandler("verify ledger", request => runLedgerRebindCommand(request, resolveVerifyStateRoot(process.env), rebindVerifyLedger));
registerCommandHandler("verify sweep", async request => {
	const flag = request.flags.get("--tracker");
	const trackers = typeof flag === "string" ? flag.split("\n") : [];
	if (!trackers.length || trackers.some(repo => !repo.trim()))
		return refusal("MISSING_FLAG", "verify sweep needs at least one non-empty --tracker PATH", "Run omp-kit verify sweep --tracker PATH [--json].");
	const result = await verifySweep(trackers);
	if (!result.ok)
		return { code: 1, data: { overall: "UNREADABLE" }, errors: [{ code: "TRACKER_UNREADABLE", message: result.database + ": " + result.reason, remediation: "Make the tracker readable and rerun; an unread tracker is never a clean sweep." }], verification: "NOT_RUN" };
	const s = result.summary;
	const bad = s.unparseable + s.no_boxes.length;
	const head = "verify sweep: " + s.beads + " bead(s), " + s.boxes + " box(es): decidable " + s.decidable + ", unparseable " + s.unparseable + ", pending_live " + s.pending_live + (s.no_boxes.length ? ", beads with no boxes " + s.no_boxes.length : "");
	const lines = [head, ...s.findings.filter(f => f.kind === "UNPARSEABLE").map(f => "UNPARSEABLE " + f.bead + " box " + f.box + " " + f.label + ": " + f.reason)];
	if (s.no_boxes.length) lines.push("NO_BOXES " + s.no_boxes.join(", "));
	const text = lines.join("\n");
	return { code: bad === 0 ? 0 : 3, data: request.json ? { overall: bad === 0 ? "OK" : "UNPARSEABLE", ...s, text } : { overall: bad === 0 ? "OK" : "UNPARSEABLE", text }, verification: "PERFORMED" };
});
registerCommandHandler("verify migration-count", async request => {
	const flag = request.flags.get("--tracker");
	const trackers = typeof flag === "string" ? flag.split("\n") : [];
	if (!trackers.length || trackers.some(repo => !repo.trim()))
		return refusal("MISSING_FLAG", "verify migration-count needs at least one non-empty --tracker PATH", "Run omp-kit verify migration-count --tracker PATH [--tracker PATH ...].");
	const result = await verifyMigrationCount(trackers);
	if (!result.ok) return { code: 1, data: { overall: "UNVERIFIED" }, errors: [{
		code: "TRACKER_UNREADABLE", message: `${result.database}: ${result.reason}`,
		remediation: "Make the tracker readable and rerun with every --tracker; no count was produced.",
	}], verification: "UNVERIFIED" };
	const data = { count: result.items.length, items: result.items };
	return { code: 0, data: request.json ? data : { text: String(data.count) }, rawJson: true, verification: "PERFORMED" };
});

// SLICEVERIFY1 (ompkit-t7cn7.7): change-vs-export verdict for one overlay.
registerCommandHandler("slice-verify", async request => {
	const raw = (name: string): string[] => String(request.flags.get(name) ?? "").split("\n").map(s => s.trim()).filter(Boolean);
	const overlays = raw("--overlay");
	if (!overlays.length) return refusal("MISSING_FLAG", "--overlay needs at least one PATH", "Use omp-kit slice-verify --overlay PATH [--test FILE] [--changed-file F...] [--base SHA].");
	const base = request.flags.get("--base");
	if (base !== undefined && (typeof base !== "string" || !/^[0-9a-f]{4,40}$/i.test(base.trim()))) return refusal("INVALID_FLAG", "--base requires a commit sha", "Pass --base <sha> or omit it for HEAD.");
	const res = await sliceVerify({ repo: verifyProject(request.flags.get("--project")), base: typeof base === "string" && base.trim() ? base.trim() : undefined, overlay: overlays, tests: raw("--test"), changedFiles: raw("--changed-file") });
	return { code: res.exitCode, data: { overall: res.code, base: res.base, selection: res.selection, files: res.files, shellcheck: res.shellcheck, log: res.log, ...(res.error ? { error: res.error } : {}) }, verification: "PERFORMED" };
});
registerCommandHandler("preflight commit", async request => {
	const repo = preflightProject(request);
	if (typeof repo !== "string") return repo;
	const message = request.flags.get("--message");
	if (message !== undefined && (typeof message !== "string" || !message.trim())) return refusal("INVALID_FLAG", "--message requires a file path", "Pass --message FILE.");
	return preflightResult(await preflightCommit(repo, { message: typeof message === "string" ? resolve(message) : undefined }));
});
for (const act of ["claim", "in-review", "close"] as const) {
	registerCommandHandler(`preflight ${act}`, async request => {
		const repo = preflightProject(request);
		if (typeof repo !== "string") return repo;
		if (!request.argument) return refusal("MISSING_ARGUMENT", "A bead id is required", `Use omp-kit preflight ${act} BEAD.`);
		const actor = request.flags.get("--actor");
		if (actor !== undefined && (typeof actor !== "string" || !actor.trim())) return refusal("INVALID_FLAG", "--actor requires a name", "Pass --actor NAME.");
		if (act === "close" && request.flags.has("--design-only")) return designOnlyClosePreflight(request, repo, act);
		return preflightResult(await preflightBead(act, repo, request.argument, { actor: typeof actor === "string" ? actor : undefined }));
	});
}

function missionAnchorCommand(request: ParsedCommand): CliResult {
	const projectFlag = request.flags.get("--project");
	if (projectFlag !== undefined && (typeof projectFlag !== "string" || !projectFlag.trim()))
		return refusal("INVALID_FLAG", "--project requires a non-empty path", "Use omp-kit mission anchor --project PATH (repeat per repo) or run from the project root.");
	const roots = typeof projectFlag === "string" ? projectFlag.split("\n").map(root => root.trim()).filter(root => root.length > 0) : [process.cwd()];
	if (roots.length === 0)
		return refusal("INVALID_FLAG", "--project requires a non-empty path", "Use omp-kit mission anchor --project PATH (repeat per repo) or run from the project root.");
	const rows = roots.map(root => missionAnchorStatus(resolve(root)));
	const drift = rows.filter(row => row.verdict !== "AGREE");
	return { code: drift.length === 0 ? 0 : 1, data: { overall: drift.length === 0 ? "AGREE" : "DRIFT", repos: rows }, verification: "PERFORMED" };
}
registerCommandHandler("mission anchor", missionAnchorCommand);

async function rchLeaseCommand(request: ParsedCommand): Promise<CliResult> {
	const slotsFlag = request.flags.get("--slots");
	const slots = typeof slotsFlag === "string" ? Number(slotsFlag) : NaN;
	if (!Number.isSafeInteger(slots) || slots < 1) return refusal("INVALID_FLAG", "--slots requires the positive native slot demand for this command", "Pass --slots N; no remote command was submitted.");
	const worker = request.flags.get("--worker"), project = request.flags.get("--project");
	if ((worker !== undefined && (typeof worker !== "string" || !worker.trim())) || (project !== undefined && (typeof project !== "string" || !project.trim())))
		return refusal("INVALID_FLAG", "--worker and --project require non-empty values", "Use an exact worker ID and canonical working directory.");
	const executable = Bun.which("rch");
	if (!executable) return { code: 3, data: { overall: "UNAVAILABLE" }, errors: [{ code: "RCH_UNAVAILABLE", message: "Native rch was not found", remediation: "Install the qualified native RCH; no local fallback was attempted." }], verification: "NOT_RUN" };
	const nativeOptions: string[] = [];
	for (const flag of ["--job", "--clean-overlay", "--no-overlay", "--source-content-receipt"]) if (request.flags.has(flag)) nativeOptions.push(flag);
	for (const flag of ["--base", "--dependency-base", "--overlay-path", "--result-dir", "--require-tool"]) {
		const value = request.flags.get(flag);
		if (typeof value === "string") for (const item of value.split("\n")) nativeOptions.push(flag, item);
	}
	const abort = new AbortController();
	const cancelled = () => abort.abort();
	process.once("SIGINT", cancelled);
	process.once("SIGTERM", cancelled);
	try {
		const cycle = await runRchCycle({ worker: typeof worker === "string" ? worker : undefined, requiredSlots: slots, command: request.commandArgs ?? [], nativeOptions,
			apply: request.flags.has("--apply"), signal: abort.signal }, nativeRchExecutor(realpathSync(executable), resolve(typeof project === "string" ? project : process.cwd())));
		const failure = cycle.compilerExit !== null && cycle.compilerExit !== 0 ? cycle.compilerExit : cycle.nativeExit;
		const code = cycle.overall === "COMPLETE" || cycle.overall === "PLAN" ? 0 : cycle.overall === "CANCELLED" ? 130 : cycle.overall === "REFUSED" ? 77 : cycle.overall === "BUILD_FAILED" && failure !== null && failure !== 0 ? failure : 1;
		return { code, data: { overall: cycle.overall, cycle, text: cycle.lease }, verification: "PERFORMED" };
	} finally {
		process.off("SIGINT", cancelled);
		process.off("SIGTERM", cancelled);
	}
}
registerCommandHandler("rch lease", rchLeaseCommand);
function drainFlag(flag: string | true | undefined): string | null {
	if (typeof flag !== "string" || !flag.trim()) return null;
	return flag;
}
function drainCloseQueueCommand(request: ParsedCommand): CliResult {
	const project = drainFlag(request.flags.get("--project"));
	let db = drainFlag(request.flags.get("--db"));
	let repo = drainFlag(request.flags.get("--repo"));
	if (db !== null && project !== null) return refusal("INVALID_FLAG", "--db and --project cannot be used together", "Use --db PATH with --repo DIR, or --project DIR alone.");
	if (project !== null) {
		try { db = resolveProjectDb(resolve(project)); }
		catch { return refusal("INVALID_FLAG", `no tracker database under ${project} (expected ${project}/.beads/beads.db)`, "Point --project at a dir holding .beads/beads.db."); }
		if (repo === null) repo = project;
	}
	if (db === null) return refusal("INVALID_FLAG", "--db requires a tracker beads.db path", "Use omp-kit drain close-queue --db PATH --repo DIR.");
	if (repo === null) return refusal("INVALID_FLAG", "--repo requires the git checkout holding landing commits", "Use omp-kit drain close-queue --db PATH --repo DIR.");
	let store;
	try { store = readDrainStore(resolve(db)); }
	catch { return refusal("UNREADABLE_DB", `cannot read tracker database at ${db}`, "Point --db at a readable beads.db."); }
	const openIds = new Set(store.issues.filter(issue => issue.status === "open").map(issue => issue.id));
	let landings;
	try { landings = landingCommits(resolve(repo), openIds); }
	catch { return refusal("UNREADABLE_REPO", `cannot read git history in ${repo}`, "Point --repo at the git checkout holding landing commits."); }
	const rows = closeQueue(store.issues, store.comments, landings);
	return { code: 0, data: { overall: "OK", rows }, verification: "PERFORMED" };
}
registerCommandHandler("drain close-queue", drainCloseQueueCommand);
function drainStaleClaimsCommand(request: ParsedCommand): CliResult {
	const project = drainFlag(request.flags.get("--project"));
	let db = drainFlag(request.flags.get("--db"));
	if (db !== null && project !== null) return refusal("INVALID_FLAG", "--db and --project cannot be used together", "Use --db PATH or --project DIR, not both.");
	if (project !== null) {
		try { db = resolveProjectDb(resolve(project)); }
		catch { return refusal("INVALID_FLAG", `no tracker database under ${project} (expected ${project}/.beads/beads.db)`, "Point --project at a dir holding .beads/beads.db."); }
	}
	if (db === null) return refusal("INVALID_FLAG", "--db requires a tracker beads.db path", "Use omp-kit drain stale-claims --db PATH.");
	let store;
	try { store = readDrainStore(resolve(db)); }
	catch { return refusal("UNREADABLE_DB", `cannot read tracker database at ${db}`, "Point --db at a readable beads.db."); }
	const now = Date.now();
	const sources = readLivenessSources(defaultLivenessProbe(), now);
	const rows = staleClaims(store.issues, store.comments, now, holder => holderVerdict(holder, sources, now));
	const liveness_sources = Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, source.ok ? "READ" : `UNREADABLE: ${source.why}`]));
	return { code: 0, data: { overall: "OK", rows, liveness_sources }, verification: "PERFORMED" };
}
registerCommandHandler("drain stale-claims", drainStaleClaimsCommand);

async function graderNextCommand(request: ParsedCommand): Promise<CliResult> {
	const repo = resolve(String(request.flags.get("--repo") ?? process.cwd()));
	const agent = String(request.flags.get("--agent") ?? process.env.AGENT_NAME ?? "");
	const gradableResult = await realGradableCandidates(repo, agent);
	const gradable: QueueObservation<GraderCandidate[]> = gradableResult.status === "OK"
		? { status: "KNOWN", source: gradableResult.source, value: gradableResult.rows }
		: { status: gradableResult.status, source: gradableResult.source, reason: gradableResult.reason };
	const unavailable = (source: string, reason: string): QueueObservation<never> => ({ status: "UNKNOWN", source, reason });
	const cutAdmission = unavailable("BACKLOGMIG1", "public cut-scoped backlog producer is not implemented");
	const ccGapResult = await ccGapCandidates(repo);
	const ccGaps: QueueObservation<GraderCandidate[]> = ccGapResult.status === "OK"
		? { status: "KNOWN", source: ccGapResult.source, value: ccGapResult.rows }
		: { status: ccGapResult.status, source: ccGapResult.source, reason: ccGapResult.reason };
	const remainingGapSources = [
		{ source: "scratch plan gap report", reason: "exact actionable bead mapping is not implemented" },
		{ source: "PySafe findings", reason: "finding-to-bead mapping is not implemented" },
		{ source: "bead_lint_backlog", reason: "comparable gap cost is not implemented" },
		{ source: "sitrep dirt/no_fix", reason: "typed sitrep source adapter is not implemented" },
	];
	const gaps = ccGaps.status === "KNOWN"
		? unavailable("gap producers", "additional gap sources are not implemented")
		: ccGaps;
	const downtime = unavailable("downtime chores", "typed downtime-source adapter is not implemented");
	const queue = { gradable, cutAdmission, gaps, downtime };
	const selection = chooseGraderNext(agent, repo, queue);
	const unknownSources = [
		...graderUnavailableSources(queue),
		...remainingGapSources.map(source => ({ ...source, status: "UNKNOWN" as const })),
	];
	const text = `${formatGraderSelection(selection, queue)}\nUnavailable source adapters:\n${remainingGapSources
		.map(source => `- UNKNOWN ${source.source}: ${source.reason}`).join("\n")}`;
	return {
		code: selection.status === "UNKNOWN" || selection.status === "FAILED" ? 3 : 0,
		data: {
			status: selection.status,
			next_action: selection.status === "ACTION" ? selection.action : null,
			unknown_sources: unknownSources,
			...(selection.status === "ACTION" ? {} : { reason: selection.reason }),
			text,
		},
		...(selection.status === "UNKNOWN" || selection.status === "FAILED"
			? { errors: [{ code: selection.status, message: selection.reason, remediation: "Restore every higher-priority queue source before treating the queue as empty." }] }
			: {}),
		verification: "PERFORMED",
	};
}
registerCommandHandler("grader next", graderNextCommand);

registerCommandHandler("update", updateCommand);
registerCommandHandler("update status", updateStatusCommand);

function lessonRecordCommand(request: ParsedCommand): CliResult {
	const flags = request.flags;
	const root = resolve(String(flags.get("--project") ?? process.cwd()));
	const bead = flags.get("--bead");
	if (flags.has("--commit") && (typeof bead !== "string" || bead.trim().length === 0))
		return refusal("LESSONS_COMMIT_BEAD_REQUIRED", "--commit requires an explicit --bead", "Name the bead for the normal commit hooks; no hook is bypassed.");
	try {
		if (request.command.name === "checkin") {
			const items = (flag: string): string[] => typeof flags.get(flag) === "string" ? String(flags.get(flag)).split("\n") : [];
			const input: CheckinInput = {
				...(flags.has("--done") ? { done: items("--done") } : {}),
				blocked: items("--blocked"), next: items("--next"),
				...(flags.has("--minutes") ? { minutes: Number(flags.get("--minutes")) } : {}),
				...(flags.has("--tokens") ? { tokens: Number(flags.get("--tokens")) } : {}),
				...(typeof bead === "string" ? { bead } : {}),
			};
			const identity = lessonIdentity(root);
			const previous = readLessonsLog(root);
			if (previous.status === "INVALID") throw new Error("LESSONS_LOG_INVALID");
			const activity = flags.has("--done") ? undefined : collectCheckinActivity(root,
				existsSync(join(root, ".beads")) ? root : null, identity, latestCheckinAt(previous.entries, identity.agent));
			if (activity && activity.status !== "OK")
				return refusal("CHECKIN_ACTIVITY_UNAVAILABLE", activity.warnings.join("; "),
					"Restore the native activity source, or pass explicit --done items; no check-in was written.");
			const options = { identity, ...(activity ? { activity: activity.events } : {}) };
			if (flags.has("--commit")) {
				const result = writeCheckinAndCommit(root, input, options);
				return { code: 0, data: { overall: "OK", ...result }, verification: "PERFORMED" };
			}
			return { code: 0, data: { overall: "OK", entry: writeCheckin(root, input, options), commit: null }, verification: "PERFORMED" };
		}
		const kind = String(flags.get("--kind") ?? "LESSON");
		const classification = String(flags.get("--class") ?? "");
		if ((kind !== "LESSON" && kind !== "GAP" && kind !== "NEGATIVE" && kind !== "CORRECTION") || !isLessonClass(classification))
			return refusal("LESSON_KIND_OR_CLASS_INVALID", "Name a supported lesson kind and class", "Run omp-kit help lessons add.");
		const scope = flags.get("--applies-to");
		if (scope !== undefined && scope !== "repo" && scope !== "fleet")
			return refusal("LESSON_APPLIES_TO_INVALID", "--applies-to must be repo or fleet", "Run omp-kit help lessons add.");
		const supersededBy = flags.get("--superseded-by");
		const corrects = flags.get("--corrects");
		const input: AddLessonInput = {
			kind, class: classification, what: String(flags.get("--what") ?? ""), evidence: String(flags.get("--evidence") ?? ""),
			...(typeof bead === "string" ? { bead } : {}),
			...(scope !== undefined ? { applies_to: scope } : {}),
			...(typeof supersededBy === "string" ? { superseded_by: supersededBy } : {}),
			...(typeof corrects === "string" ? { corrects } : {}),
		};
		if (flags.has("--commit")) {
			const result = appendLessonAndCommit(root, input);
			return { code: 0, data: { overall: "OK", ...result, lesson_id: lessonRecordId(result.entry) }, verification: "PERFORMED" };
		}
		const entry = appendLesson(root, input);
		return { code: 0, data: { overall: "OK", entry, lesson_id: lessonRecordId(entry), commit: null }, verification: "PERFORMED" };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const code = message.split(":")[0] ?? "LESSONS_FAILED";
		if (code.startsWith("LESSONS_COMMIT_")) {
			return { code: 1, data: { overall: "UNVERIFIED" },
				errors: [{ code, message, remediation: "Rows may already be saved locally; preserve them and resolve the named hook or convergence refusal." }],
				verification: "UNVERIFIED" };
		}
		return refusal(code.startsWith("LESSON") || code.startsWith("CHECKIN") ? code : "LESSONS_FAILED",
			message, "Preserve local rows and peer changes; resolve the named path, hook or publication refusal before retrying.");
	}
}

registerCommandHandler("fleet-lessons", request => {
	const project = request.flags.get("--project");
	const projects = typeof project === "string" ? project.split("\n") : [process.cwd()];
	const paths = new Set<string>();
	const repos: FleetRepoSnapshot[] = [];
	for (const project of projects) {
		const path = resolve(project);
		if (paths.has(path)) continue;
		paths.add(path);
		repos.push(readFleetRepoSnapshot(path, path));
	}
	const report = buildFleetLessonsReport({ generatedAt: new Date(), previousReportAt: null, repos, scoreChanges: [] });
	return {
		code: 0, data: { overall: repos.every(repo => repo.status === "OK") && report.unresolved.length === 0 ? "OK" : "UNVERIFIED", report },
		verification: "PERFORMED",
	};
});

for (const verb of ["reserve", "release", "reservations"] as const) {
	registerCommandHandler(verb, async request => {
		const project = request.flags.get("--project");
		const reason = request.flags.get("--reason");
		const ttl = request.flags.get("--ttl");
		const outcome = await runReservation({
			verb, globs: (request.argument ?? "").split(/\s+/).filter(Boolean),
			...(typeof project === "string" ? { project } : {}), ...(typeof reason === "string" ? { reason } : {}),
			...(typeof ttl === "string" && Number.isFinite(Number(ttl)) ? { ttl: Number(ttl) } : {}),
			create: request.flags.has("--create"), checkStaged: request.flags.has("--check-staged"), stale: request.flags.get("--stale"),
		});
		return { code: outcome.code, data: outcome.data, ...(outcome.error ? { errors: [outcome.error] } : {}), verification: outcome.code === 0 ? "PERFORMED" : "UNVERIFIED" };
	});
}

registerCommandHandler("mine", async request => {
	const root = kitIdentity().release.root, project = request.flags.get("--project");
	if (request.flags.has("--patterns")) return minePatternsCommand(request);
	const report = await runMine({ since: String(request.flags.get("--since") ?? ""), until: String(request.flags.get("--until") ?? ""),
		all: request.flags.has("--all"), ...(typeof project === "string" ? { project } : {}), ...(root ? { root } : {}) });
	return { code: 0, data: { ...report, ...(!request.json && !request.robot ? { text: renderMine(report) } : {}) }, verification: "PERFORMED" };
});

registerCommandHandler("skill-mine", async request => {
	const home = process.env.HOME;
	const stateRoot = receiptStateRoot();
	if (!home || !stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
		"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset; no mining was performed.");
	const repeated = (value: string | true | undefined): string[] | undefined =>
		typeof value === "string" ? value.split("\n").map(part => part.trim()).filter(Boolean) : undefined;
	// --source additionally splits each repetition on commas; a valueless
	// --source is refused at the use site instead of mining everything.
	const nonNegativeInt = (raw: string | true | undefined, flag: string): number | undefined => {
		if (typeof raw !== "string") return undefined;
		const value = Number(raw);
		if (!Number.isInteger(value) || value < 0) throw new Error(`${flag} needs a non-negative integer`);
		return value;
	};
	let maxNew: number | undefined;
	let wallBudgetS: number | undefined;
	let sources: string[] | undefined;
	try {
		maxNew = nonNegativeInt(request.flags.get("--max-new"), "--max-new");
		wallBudgetS = nonNegativeInt(request.flags.get("--wall-budget-s"), "--wall-budget-s");
		const sourceRaw = request.flags.get("--source");
		if (sourceRaw === true) throw new Error("--source needs a value: repeat --source cass|mail|git|owner");
		sources = typeof sourceRaw === "string"
			? sourceRaw.split("\n").flatMap(line => line.split(",")).map(part => part.trim()).filter(Boolean)
			: undefined;
		if (sources !== undefined) {
			for (const name of sources) {
				if (name !== "cass" && name !== "mail" && name !== "git" && name !== "owner") {
					throw new Error(`--source must be one of cass, mail, git, owner, got ${JSON.stringify(name)}`);
				}
			}
			if (sources.length === 0) throw new Error("--source must be one of cass, mail, git, owner, got no values");
		}
	} catch (error) {
		return refusal("INVALID_FLAG", error instanceof Error ? error.message : String(error),
			"Pass --max-new N and --wall-budget-s S with N, S >= 0, and repeat --source cass|mail|git|owner; no mining was performed.");
	}

	const since = request.flags.get("--since");
	const sessionsRoot = request.flags.get("--sessions-root");
	let report;
	try {
		report = await runSkillMine({
			...(typeof since === "string" ? { since } : {}),
			...(repeated(request.flags.get("--project")) ? { projects: repeated(request.flags.get("--project")) } : {}),
			...(repeated(request.flags.get("--skills-dir")) ? { skillsDirs: repeated(request.flags.get("--skills-dir")) } : {}),
			...(typeof request.flags.get("--mail-archive") === "string" ? { mailArchive: request.flags.get("--mail-archive") as string } : {}),
			...(typeof sessionsRoot === "string" ? { sessionsRoot } : {}),
			...(typeof request.flags.get("--sink") === "string" ? { sink: request.flags.get("--sink") as string } : {}),
			...(maxNew !== undefined ? { maxNew } : {}),
			...(wallBudgetS !== undefined ? { wallBudgetS } : {}),
			...(sources !== undefined ? { sources } : {}),
			apply: request.flags.has("--apply"),

			home, pathValue: process.env.PATH ?? "", cwd: process.cwd(), stateDir: stateRoot,
		});
	} catch (error) {
		return refusal("INVALID_FLAG", error instanceof Error ? error.message : String(error),
			"Pass --since Nd or an ISO date and repeat --source cass|mail|git|owner; no mining was performed.");
	}
	return {
		code: report.overall === "OK" ? 0 : 1,
		data: { ...report, ...(!request.json && !request.robot ? { text: renderSkillMineText(report) } : {}) },
		verification: "PERFORMED",
	};
	});

registerCommandHandler("skill-mine status", () => {
	const stateRoot = receiptStateRoot();
	if (!stateRoot) return refusal("INVALID_STATE_ROOT", "A canonical absolute HOME and state root are required",
		"Set an absolute HOME and XDG_STATE_HOME, or leave XDG_STATE_HOME unset; nothing was read.");
	const status = readSkillMineStatus(stateRoot);
	return { code: 0, data: { overall: status.configured ? "OK" : "UNVERIFIED", status }, verification: "PERFORMED" };
});

registerCommandHandler("skill-mine coverage", async request => {
	const backlog = request.flags.get("--backlog");
	if (typeof backlog !== "string" || backlog.length === 0) {
		return refusal("INVALID_FLAG", "skill-mine coverage needs --backlog PATH",
			"Pass the rule-backlog JSONL path; nothing was checked.");
	}
	let graceHours = COVERAGE_DEFAULT_GRACE_HOURS;
	const graceRaw = request.flags.get("--grace-hours");
	if (typeof graceRaw === "string") {
		const parsed = Number(graceRaw);
		if (!Number.isFinite(parsed) || parsed < 0) {
			return refusal("INVALID_FLAG", `skill-mine coverage needs --grace-hours >= 0, got ${JSON.stringify(graceRaw)}`,
				"Pass a non-negative grace window in hours; nothing was checked.");
		}
		graceHours = parsed;
	} else if (graceRaw === true) {
		return refusal("INVALID_FLAG", "skill-mine coverage needs --grace-hours N",
			"Pass a non-negative grace window in hours; nothing was checked.");
	}
	let nowMs: number | undefined;
	const nowRaw = request.flags.get("--now");
	if (typeof nowRaw === "string") {
		const parsed = Date.parse(nowRaw);
		if (Number.isNaN(parsed)) {
			return refusal("INVALID_FLAG", `skill-mine coverage needs --now as an ISO-8601 date, got ${JSON.stringify(nowRaw)}`,
				"Pass an ISO-8601 date or omit --now; nothing was checked.");
		}
		nowMs = parsed;
	} else if (nowRaw === true) {
		return refusal("INVALID_FLAG", "skill-mine coverage needs --now ISO",
			"Pass an ISO-8601 date or omit --now; nothing was checked.");
	}
	let report;
	try {
		report = await runCoverage({ backlog, graceHours, ...(nowMs !== undefined ? { nowMs } : {}) });
	} catch (error) {
		if (error instanceof CoverageInputError) {
			return refusal("INVALID_BACKLOG", error.message, "Fix the backlog path and contents; nothing was checked.");
		}
		throw error;
	}
	return {
		code: report.exit_code,
		data: { ...report, ...(!request.json && !request.robot ? { text: renderCoverageText(report) } : {}) },
		verification: "PERFORMED",
	};
});

async function dispatch(request: ParsedCommand, version: string): Promise<CliResult> {
	const { command, parent, flags } = request;
	const path = `${parent ? `${parent.name} ` : ""}${command.name}`;
	if (flags.has("--help")) return { code: 0, data: { text: command.name === "help" ? help() : help(command, parent) }, verification: "PERFORMED" };
	if (parent?.name === "milestone") return runMilestone(request);
	if (command.name === "--version") return { code: 0, data: { text: `omp-kit ${version}`, version }, verification: "PERFORMED" };
	if (command.name === "--info") {
		const kit = kitIdentity();
		return { code: 0, data: { ...kit, omp: ompIdentity(), dependencies: { bun: "embedded when compiled", omp: "optional for help; required for status/test" } }, verification: "UNVERIFIED" };
	}
	if (path === "lessons") return { code: 0, data: { text: help(command) }, verification: "PERFORMED" };
	if (path === "lessons add" || path === "checkin") return lessonRecordCommand(request);
	if (path === "lessons doctor") return lessonsDoctorCommand(request);
	const handler = handlers.get(path);
	// Pending acknowledgement only edits the send ledger; it neither observes nor actuates a terminal.
	const missingTool = (path === "send" && flags.has("--ack-pending"))
		|| (path === "fleet tern-window" && flags.has("--tern")) ? undefined
		: TOOL_GATED_COMMANDS[path]?.find((tool) => !toolPresent(tool));
	if (missingTool) {
		// Absent consent refuses before any dependency verdict: without --yes nothing mutates either way, so the refusal must not depend on which native tools this host has. The --yes and preview paths keep the tool refusal.
		if (handler && command.mutation && flags.has("--apply") && !flags.has("--yes")) {
			return refusal("CONSENT_REQUIRED", `${path} was not confirmed; no mutation was attempted`, `Review the plan, then pass --yes. This host also lacks the native ${missingTool} binary: install it first.`);
		}
		const code = TOOL_UNAVAILABLE_CODES[missingTool] ?? "TOOL_UNAVAILABLE";
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code, message: `${path} needs the native ${missingTool} binary, which is not on PATH`,
				remediation: `Install ${missingTool}, then re-run; nothing was executed and no mutation was attempted.` }], verification: "NOT_RUN" };
	}
	if (handler && (STATE_ROOT_COMMANDS[path] || (path === "test" && flags.has("--record"))) && !(path === "repair" && flags.get("--scope") === "state")) {
		const stateRoot = receiptStateRoot();
		const issue = stateRoot ? inspectStateRoot(stateRoot) : null;
		if (issue) return stateRootRefusal(issue);
	}
	if (handler) {
		// An interactive apply mcp walk-through asks once, after showing the plan.
		if (command.mutation && (flags.has("--apply") || command.name === "undo") && !(path === "apply mcp" && interactiveMcpApply(request))) {
			const accepted = await confirmMutation({
				action: command.name === "undo" ? `${path} ${request.argument ?? ""}`.trim() : path,
				explicit: true,
				yes: flags.has("--yes"),
				json: request.json,
				robot: request.robot,
				noColor: flags.has("--no-color"),
			});
			if (!accepted) return refusal("CONSENT_REQUIRED", `${path} was not confirmed; no mutation was attempted`, "Review the plan, then pass --yes or type CONFIRM at an interactive terminal.");
		}
		return handler(request);
	}
	if (command.name === "help") {
		const words = request.argument?.split(" ") ?? [];
		const top = words.length ? findCommand(words[0] ?? "") : undefined;
		const topic = words.length === 2 ? findCommand(words[1] ?? "", top?.subcommands) : top;
		if (words.length && !topic) return refusal("UNKNOWN_TOPIC", `Unknown help topic: ${request.argument}`, "Run omp-kit --help for exact topics.");
		return { code: 0, data: { text: help(topic, words.length === 2 ? top : undefined) }, verification: "PERFORMED" };
	}
	if (command.name === "doctor" && flags.has("--fleet") && flags.get("--scope") !== "work") return refusal("INVALID_FLAG", "--fleet is only valid for doctor --scope work", "Use omp-kit doctor --scope work --fleet.");
	if (command.name === "doctor" && flags.has("--stranded-only") && flags.get("--scope") !== "work") return refusal("INVALID_FLAG", "--stranded-only is only valid for doctor --scope work", "Use omp-kit doctor --scope work --stranded-only.");
	if (command.name === "doctor" && flags.get("--scope") === "work" && (flags.has("--fleet") || flags.has("--stranded-only"))) return workFleetDoctor(request);
	if (command.name === "doctor" && flags.get("--scope") === "work") return workDoctor(request);
	if (command.name === "doctor" && flags.get("--scope") === "sessions") return sessionDoctor();
	if (command.name === "doctor" && flags.get("--scope") === "load") return loadDoctor();
	if (command.name === "doctor" && flags.get("--scope") === "secrets") return secretsDoctor(request);
	if (command.name === "doctor" && flags.get("--scope") === "stale-worktree") return staleWorktreeDoctor(request);
	if (command.name === "doctor" && flags.has("--staged")) return refusal("INVALID_FLAG", "--staged is only valid for doctor --scope secrets", "Use omp-kit doctor --scope secrets --staged in a Git repository.");
	if (command.name === "doctor" && flags.has("--deep")) return diagnosticInventory(request);
	if (command.name === "doctor" && flags.has("--profile") && !["memory", "mcp", "context"].includes(String(flags.get("--scope")))) {
		return refusal("INVALID_FLAG", "--profile is only valid for doctor --scope memory, mcp or context", "Use omp-kit doctor --scope context --profile NAME.");
	}
	if (command.name === "doctor" && flags.has("--sources") && flags.get("--scope") !== "mcp") {
		return refusal("INVALID_FLAG", "--sources is only valid for doctor --scope mcp", "Use omp-kit doctor --scope mcp --sources.");
	}
	if (command.name === "doctor" && flags.has("--services") && flags.get("--scope") !== "services") {
		return refusal("INVALID_FLAG", "--services is only valid for doctor --scope services", "Use omp-kit doctor --scope services --services ABS_FILE.");
	}
	if (command.name === "doctor" && flags.get("--scope") === "rules" && (flags.has("--corpus-report") || flags.has("--labels"))) return ruleCalibrationDoctor(request);
	if (command.name === "doctor" && flags.get("--scope") === "lsp") return lspReadiness(request);
	if (command.name === "doctor" && flags.get("--scope") === "project-loading") {
		if (flags.has("--file")) return refusal("INVALID_FLAG", "--file is only valid for doctor --scope lsp", "Use omp-kit doctor --scope project-loading --project PATH.");
		return projectTrustInventory(request);
	}
	if (command.name === "doctor" && flags.get("--scope") === "memory") {
		if (flags.has("--project") || flags.has("--file")) return refusal("INVALID_FLAG", "memory scope inspects the actual session cwd and cannot accept --project or --file", "Use omp-kit doctor --scope memory --profile NAME.");
		return memoryInventory(request);
	}
	if (command.name === "doctor" && flags.get("--scope") === "mcp") {
		if (flags.has("--project") || flags.has("--file")) return refusal("INVALID_FLAG", "MCP scope inspects the actual session cwd and cannot accept --project or --file", "Use omp-kit doctor --scope mcp --profile NAME.");
		if (flags.has("--sources")) {
			if (flags.has("--profile")) return refusal("INVALID_FLAG", "--sources covers every profile and cannot take --profile", "Use omp-kit doctor --scope mcp --sources.");
			return mcpSourcesInventory();
		}
		return mcpInventory(request);
	}
	if (command.name === "doctor" && flags.get("--scope") === "services") {
		if (flags.has("--project") || flags.has("--file") || flags.has("--profile")) return refusal("INVALID_FLAG", "services scope inspects machine launchd state and cannot accept --project, --file or --profile", "Use omp-kit doctor --scope services [--services ABS_FILE].");
		return servicesInventory(request);
	}
	if (command.name === "doctor" && flags.get("--scope") === "activation") {
		if (flags.has("--project") || flags.has("--file") || flags.has("--profile")) return refusal("INVALID_FLAG", "activation scope inspects machine safeguard state and cannot accept --project, --file or --profile", "Use omp-kit doctor --scope activation --json.");
		return activationDoctor();
	}
	if (command.name === "doctor" && flags.get("--scope") === "context") {
		if (flags.has("--file")) return refusal("INVALID_FLAG", "--file is only valid for doctor --scope lsp", "Use omp-kit doctor --scope context [--profile NAME] [--project PATH].");
		return contextInventory(request);
	}
	if (command.name === "doctor" && (flags.has("--project") || flags.has("--file"))) {
		const scope = flags.get("--scope");
		const allowed = scope === "lsp" || scope === "project-loading" || (scope === "beads" && flags.has("--project") && !flags.has("--file")) || (scope === "reservations" && flags.has("--project") && !flags.has("--file")) || (scope === "identity" && flags.has("--project") && !flags.has("--file")) || (scope === "flywheel" && flags.has("--project") && !flags.has("--file")) || (scope === "derived" && flags.has("--project") && !flags.has("--file")) || (scope === "layout" && flags.has("--project") && !flags.has("--file")) || (scope === "public-files" && flags.has("--project") && !flags.has("--file")) || (scope === "release" && flags.has("--project") && !flags.has("--file"));
		if (!allowed) return refusal("INVALID_FLAG", "--project and --file require doctor --scope lsp or project-loading; beads, reservations, identity, flywheel, derived, layout, public-files and release accept only --project", "Use doctor --scope beads --project PATH for a tracker export, doctor --scope reservations --project PATH for another repo's holds, doctor --scope identity --project PATH for pane identities, doctor --scope flywheel --project PATH for fleet practice grades, doctor --scope derived --project PATH for literal facts in config files, doctor --scope layout --project PATH for repo layout deviations, doctor --scope public-files --project PATH for missing standard public files, or doctor --scope release --project PATH for cut readiness.");
	}
	if (parent?.name === "memory" && command.name === "audit") return privateMemoryAudit(request);
	if (parent?.name === "lsp" && command.name === "setup") {
		if (!flags.has("--plan")) return refusal("PLAN_REQUIRED", "lsp setup only supports an explicit read-only --plan", "Run omp-kit lsp setup --plan.");
		return lspReadiness(request);
	}
async function skillSetExample(request: ParsedCommand): Promise<CliResult> {
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !kit.release.executable || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "INVENTORY_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no history was read.",
		}], verification: "UNVERIFIED" };
	}
	const daysRaw = request.flags.get("--from-history");
	const days = typeof daysRaw === "string" ? Number(daysRaw) : NaN;
	if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
		return refusal("INVALID_HISTORY_WINDOW", "--from-history requires an integer window of 1..90 days",
			"Pass the lookback window explicitly; session transcripts are only read, never written.");
	}
	const requested = request.flags.get("--profile");
	let profile = "default";
	if (typeof requested === "string") {
		try {
			profile = validateProfileName(requested);
		} catch {
			return refusal("INVALID_PROFILE", "Selected profile name is not a safe OMP profile name", "Use a simple existing OMP profile name without path separators.");
		}
	}
	try {
		const report = await renderSkillSet({ home, profile, days,
			root: kit.release.root, executablePath: kit.release.executable, project: process.cwd() });
		return { code: 0, data: { overall: report.capability_check.overall === "PASS" ? "OK" : "DEGRADED", skill_set: report },
			verification: "UNVERIFIED" };
	} catch (error) {
		if (error instanceof SkillSetInputError) {
			return refusal(error.code, error.message, "Correct the selected window and profile; no history was written.");
		}
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "SKILL_SET_UNAVAILABLE", message: error instanceof Error ? error.message : String(error),
			remediation: "Check the installed release and OMP session history; no profile was changed.",
		}], verification: "UNVERIFIED" };
	}
}

async function corpusReport(request: ParsedCommand): Promise<CliResult> {
	const kit = kitIdentity();
	const home = process.env.HOME;
	if (!kit.release.root || !kit.release.executable || !home || !isAbsolute(home)) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "CORPUS_UNAVAILABLE", message: "Kit release root or absolute HOME is unavailable",
			remediation: "Run an installed omp-kit executable with an absolute HOME; no history was read.",
		}], verification: "UNVERIFIED" };
	}
	if (request.flags.has("--plan")) {
		return { code: 0, data: { overall: "OK", corpus_plan: CORPUS_PLAN }, verification: "UNVERIFIED" };
	}
	const sessionsRaw = request.flags.get("--sessions");
	if (typeof sessionsRaw !== "string" || !isAbsolute(sessionsRaw)) {
		return refusal("INVALID_CORPUS_SELECTION", "corpus needs --sessions ABS_DIR",
			"Point --sessions at an absolute session transcripts directory; it is only read, never written.");
	}
	const outRaw = request.flags.get("--out");
	if (outRaw !== undefined && (typeof outRaw !== "string" || !isAbsolute(outRaw))) {
		return refusal("INVALID_CORPUS_SELECTION", "corpus --out needs an absolute file path",
			"Pass an absolute --out path or omit it; the JSON still returns on stdout.");
	}
	try {
		const report = await runCorpus({ root: kit.release.root, executablePath: kit.release.executable,
			sessionsDir: sessionsRaw, ...(typeof outRaw === "string" ? { out: outRaw } : {}) });
		return { code: 0, data: { overall: "OK", corpus: report }, verification: "UNVERIFIED" };
	} catch (error) {
		if (error instanceof CorpusInputError) {
			return refusal(error.code, error.message, "Correct the selection; session transcripts are only read, never written, and never leave the machine.");
		}
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "CORPUS_UNAVAILABLE", message: error instanceof Error ? error.message : String(error),
			remediation: "Check the installed release and session transcripts; no profile was changed.",
		}], verification: "UNVERIFIED" };
	}
}

	if (parent?.name === "examples") {
		if (command.name === "mcp") return { code: 0, data: { text: mcpExample() }, verification: "UNVERIFIED" };
		if (command.name === "skill-set") return skillSetExample(request);
		if (command.name === "omp-watch") {
			// Render-only: shows what `service install omp-watch` would write; installs nothing.
			const home = process.env.HOME ?? "";
			const launcher = stableLauncher(home);
			let ompPackageJson: string | null = null;
			try { ompPackageJson = join(resolveOmpIdentity(process.env).packageRoot, "package.json"); } catch { /* refused below */ }
			if (!isAbsolute(home) || !ompPackageJson) return refusal("WATCH_UNAVAILABLE",
				`${isAbsolute(home) ? "OMP" : "HOME and OMP"} ${isAbsolute(home) ? "is" : "are"} not resolvable, so there is nothing for the watcher to run or watch`,
				"Set a canonical absolute HOME, install OMP, then re-run omp-kit examples omp-watch.");
			let job: ServiceJobDef;
			try {
				job = { ...KNOWN_JOBS["omp-watch"]!, label: serviceLabel("omp-watch") };
			} catch {
				return refusal("TEST_LABEL_NAMESPACE_INVALID", `OMP_KIT_TEST_LABEL_NAMESPACE=${process.env.OMP_KIT_TEST_LABEL_NAMESPACE ?? "(unset)"} is not a test namespace`,
					"Set OMP_KIT_TEST_LABEL_NAMESPACE=com.omp-kit.test.<random> in tests and smoke runs only; production leaves it unset.");
			}
			const units = renderSystemdUnits(home, job, launcher, ompPackageJson);
			return { code: 0, data: { label: job.label, watch_path: ompPackageJson,
				launchd_plist: renderLaunchdPlist(home, job, serviceLauncherPath(installPrefix(home)), ompPackageJson).text,
				systemd_path_unit: units.path, systemd_service_unit: units.service,
				guidance: "Render-only: installs nothing. Run omp-kit service install omp-watch --dry-run to preview the managed install, then --apply --yes to install it." }, verification: "UNVERIFIED" };
		}
		const kind = PROFILE_RECIPE_KINDS.find((entry) => entry === command.name);
		if (!kind) return refusal("UNKNOWN_RECIPE", "Unknown profile recipe", "Run omp-kit help examples for supported recipes.");
		const root = kitIdentity().release.root;
		if (!root) return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
			code: "RECIPE_UNAVAILABLE", message: "Kit release root is unavailable",
			remediation: "Run an installed omp-kit release with bundled versioned examples; no profile was changed.",
		}], verification: "UNVERIFIED" };
		try {
			return { code: 0, data: renderRecipe(kind, root), verification: "UNVERIFIED" };
		} catch {
			return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{
				code: "RECIPE_UNAVAILABLE", message: "The requested versioned profile recipe is unavailable in this kit release",
				remediation: "Reinstall a complete kit release; no profile was changed or activated.",
			}], verification: "UNVERIFIED" };
		}
	}
	if (command.name === "next" && !parent) {
		const role = request.flags.get("--role");
		const repo = request.flags.get("--repo");
		const agent = request.flags.get("--agent");
		const result = await next({ role: typeof role === "string" ? role : "",
			fullFacts: request.flags.has("--full-facts"),
			...(typeof repo === "string" ? { repo } : {}),
			...(typeof agent === "string" ? { agent } : {}),
		});
		// Human output adds a text rendering; JSON data keeps exactly the schema's keys.
		if (!request.json && !request.robot && result.code === 0) return { ...result, data: { ...result.data, text: formatNext(result.data) } };
		return result;
	}
	if (command.name === "status" || command.name === "health" || command.name === "doctor") return diagnosticInventory(request);
	if (command.name === "corpus") return corpusReport(request);
	if (command.name === "schema") return { code: 0, data: schema(version), verification: "PERFORMED" };
	if (command.name === "capabilities") {
		const selection = flags.get("--command");
		let selected: readonly Command[] = COMMANDS;
		if (typeof selection === "string") {
			const names = new Set(selection.split(/[\n,]/).map(name => name.trim()).filter(Boolean));
			const paths = (commands: readonly Command[], prefix = ""): string[] => commands.flatMap(item => {
				const name = `${prefix}${item.name}`;
				return [name, ...paths(item.subcommands ?? [], `${name} `)];
			});
			const known = paths(COMMANDS);
			for (const name of names) if (!known.includes(name)) {
				const hints = nearest(name, known);
				const invocation = (hint: string) => `omp-kit capabilities --json --command ${hint.includes(" ") ? JSON.stringify(hint) : hint}`;
				return refusal("UNKNOWN_COMMAND", `Unknown command in --command: ${name}`, hints.length
					? `Did you mean ${invocation(hints[0]!)}${hints.length > 1 ? ` (or ${hints.slice(1).map(invocation).join(", ")})` : ""}? No selection was executed; no command was run.`
					: "Run omp-kit capabilities --json to discover exact command names; no command was run.");
			}
			const select = (commands: readonly Command[], prefix = ""): Command[] => commands.flatMap(item => {
				const name = `${prefix}${item.name}`;
				if (names.has(name)) return [item];
				const children = select(item.subcommands ?? [], `${name} `);
				return children.length ? [{ ...item, subcommands: children }] : [];
			});
			selected = select(COMMANDS);
		}
		return { code: 0, data: { schema_version: SCHEMA_VERSION, tool_version: version, commands: availableCommands(selected), unavailable_commands: unavailableCommands(selected), global_flags: GLOBAL_FLAGS, exit_codes: EXIT_CODES, proof_classes: PROOF_CLASSES }, verification: "PERFORMED" };
	}
	if (parent?.name === "completion") return { code: 0, data: { shell: command.name, text: completion(command.name) }, verification: "PERFORMED" };
	if (command.name === "examples") return { code: 0, data: { text: COMMANDS.map((item) => `${item.example}${isRunnable(item, item.name) ? "" : " # not yet available"}`).join("\n") }, verification: "PERFORMED" };
	if (command.name === "quickstart" || parent?.name === "robot-docs") return { code: 0, data: { text: `Run omp-kit status --json to inspect presence (not effective-profile proof).\nRun omp-kit capabilities --json --command land for one command; repeat --command or use comma-separated names for several. Omit the filter only when the entire runnable catalog is needed.\nRun omp-kit next --role worker --json for a bounded decision and facts summary; add --full-facts only when complete adapter payloads are needed.\n${COMMANDS.filter((item) => isRunnable(item, item.name)).map((item) => item.example).join("\n")}\nMCP servers from other harnesses: omp-kit doctor --scope mcp --sources --json, then omp-kit apply mcp --from claude --servers NAMES --profiles all --plan --json (--apply --yes to write; omp-kit undo RUN_ID --yes restores; --env-command SERVER:KEY=!CMD, --enable NAMES, and --timeout-ms NAME=N edit servers already present), then omp-kit test --mcp --profiles all --servers NAMES --call SERVER:TOOL:JSON --expect SERVER:REGEX --json.\nMutation never follows from --robot; unavailable handlers refuse.` }, verification: "PERFORMED" };
	return refusal("HANDLER_UNAVAILABLE", `${path} is documented but its safe handler is not installed`, `Run omp-kit capabilities --json to see runnable commands; no ${command.mutation ? "mutation" : "probe"} was attempted.`);
}

/** CC7b (bead ompkit-fp72.120.16.11.4): every kit verb emits action.attempt before dispatch and action.result after, plus one source.tick per invocation, via ccSpool('kit'). Emission never alters stdout/stderr/exit code and never throws: without fleet state ccSpool returns null and zero files are written. */
const CC_AGENT_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** ctx agent only when AGENT_NAME matches the agent-name pattern custody uses (_agent_name, custody.py:116). */
export function ccActionAgent(): string | null {
	const name = process.env.AGENT_NAME;
	if (!name || !CC_AGENT_NAME_PATTERN.test(name) || looksSecret(name)) return null;
	return name;
}

/** target is the canonical realpath of --repo/--project when given, else null; never free-text args or messages. */
export function ccActionTarget(flags: ReadonlyMap<string, string | true>): string | null {
	for (const flag of ["--repo", "--project"]) {
		const raw = flags.get(flag);
		if (typeof raw !== "string" || !raw) continue;
		try {
			return realpathSync(raw);
		} catch {
			return null;
		}
	}
	return null;
}

/** CC contract codes allow [A-Za-z0-9_.-] only (cclib CODE_CHARS); fold `:`/` `/` separators. */
export function ccCode(value: string): string {
	return value.split(":").join("-").split(" ").join("-").split("/").join("-");
}

/** surface is kit: + the command path as computed in dispatch; service run NAME under OMP_KIT_JOB=NAME is its own launchd:<NAME> surface; parse failures are kit:parse_error. */
export function ccActionSurface(parsed: ParseResult): string {
	if (!("request" in parsed)) return ccCode("kit:parse_error");
	const { command, parent, argument } = parsed.request;
	if (parent?.name === "service" && command.name === "run") {
		const job = process.env.OMP_KIT_JOB;
		if (job && argument === job) return ccCode(`launchd:${job}`);
	}
	let name = command.name;
	while (name.startsWith("-")) name = name.slice(1);
	return ccCode(`kit:${parent ? `${parent.name} ` : ""}${name}`);
}

export type CcActionOutcome = { outcome: "ok" | "refused" | "failed" | "timeout"; code: string | null };

/** A failure with no errors[] is named by the verb's declared exit class, so a doctor FAIL (exit 1 = finding) reads FINDING, not HANDLER_FAILED (JEVDOCTOR1, ompkit-fp72.120.16.161). */
const CC_EXIT_CLASS = new Map<number, string>(Object.entries(EXIT_CODES).filter(([, code]) => code !== 0).map(([name, code]) => [code, name.toUpperCase()]));

/** ok on exit 0; timeout on exit 124, exit 75 (heavy deferred: queue timeout or --no-wait busy) or a timeout-marked error code; refused when usage_or_blocked (exit 2) carries a refusal code in errors[0].code (every refusal() is code 2: CONSENT_REQUIRED, ADMISSION_REFUSED, UNKNOWN_COMMAND, ...); failed otherwise, coded by errors[0].code, else by the EXIT_CODES class (FINDING, USAGE_OR_BLOCKED, UNAVAILABLE, RETRYABLE, NOT_RUN), else EXIT_<n>. relayed marks a child's status (heavy), which is no kit exit class and is always EXIT_<n>. */
export function ccActionOutcome(exitCode: number, errors?: readonly { code: string }[], relayed = false): CcActionOutcome {
	const errCode = errors?.[0]?.code;
	if (exitCode === 124 || exitCode === 75 || (typeof errCode === "string" && /TIMEOUT|TIMED_OUT|DEADLINE/i.test(errCode)))
		return { outcome: "timeout", code: typeof errCode === "string" && errCode ? errCode : "TIMEOUT" };
	if (exitCode === 0) return { outcome: "ok", code: null };
	// CC15 custody answers (custody.py:40): 10 HELD and 11 DIRTY_UNOWNED are
	// given answers, never failures; the verb returns them with no errors
	// array so stdout JSON still renders, hence the exit-code-only match.
	if (exitCode === 10 || exitCode === 11) return { outcome: "ok", code: exitCode === 10 ? "HELD" : "DIRTY_UNOWNED" };
	if (exitCode === 2 && typeof errCode === "string" && errCode && errCode !== "HANDLER_FAILED") return { outcome: "refused", code: errCode };
	if (typeof errCode === "string" && errCode) return { outcome: "failed", code: errCode };
	return { outcome: "failed", code: (relayed ? undefined : CC_EXIT_CLASS.get(exitCode)) ?? `EXIT_${exitCode}` };
}

/** Best-effort single-envelope emit; a telemetry fault must not change the verb's exit code. */
function ccEmit(spool: CcSpool | null, type: string, data: Record<string, unknown>, opts: { key: string; timeMs: number; ctx?: Record<string, unknown> }): void {
	if (!spool) return;
	try {
		spool.append([spool.envelope(type, data, opts)]);
	} catch {
		/* never alter the verb */
	}
}

/** A diagnostic path is returned only after the private writer has synced the file. */
function persistHandlerDiagnostic(actionId: string, cause: FullTestCause): string | null {
	try {
		const state = receiptStateRoot();
		if (state === null) return null;
		ensureMutationStateRoot(state);
		const directory = join(state, "diagnostics");
		ensureMutationStateRoot(directory);
		const path = join(directory, `handler-${actionId}.json`);
		writePrivate(path, `${JSON.stringify({ schema_version: 1, action_id: actionId, cause })}\n`);
		return path;
	} catch {
		return null; // Storage failure must not replace the handler's original cause.
	}
}

/** Even a hostile thrown value must not make the error boundary itself throw. */
function redactedHandlerCause(error: unknown): FullTestCause {
	try {
		const isError = error instanceof Error;
		const frames = isError && error.stack
			? error.stack.split("\n").filter(line => line.trimStart().startsWith("at ")).slice(0, 2).join("\n") : null;
		return redactFullTestCause({
			cause_code: "HANDLER_FAILED", cause_name: isError ? error.name : typeof error,
			cause_message: isError ? error.message : String(error), cause_stack_head: frames,
		}, [process.env.HOME ?? "", process.cwd()]);
	} catch {
		return { cause_code: "HANDLER_FAILED", cause_name: typeof error,
			cause_message: "Exception details could not be read", cause_stack_head: null };
	}
}

function handlerFailure(error: unknown, actionId: string): CliResult {
	const cause = redactedHandlerCause(error);
	const path = persistHandlerDiagnostic(actionId, cause);
	return {
		code: 1, data: { overall: "UNVERIFIED", diagnostics_path: path },
		errors: [{
			code: "HANDLER_FAILED",
			message: `${cause.cause_name}: ${cause.cause_message}${cause.cause_stack_head ? `\n${cause.cause_stack_head}` : ""}`,
			remediation: path === null
				? "Diagnostics could not be persisted; the redacted cause is retained above. No success or rollback is implied."
				: `Inspect diagnostics at ${path}; no success or rollback is implied.`,
		}], verification: "UNVERIFIED",
	};
}

export async function runCli(args: readonly string[] = process.argv.slice(2)): Promise<number> {
	const startPerf = performance.now();
	const startMs = Date.now();
	const actionId = randomBytes(16).toString("hex");
	const parsed = parse(args);
	const surface = ccActionSurface(parsed);
	const target = "request" in parsed ? ccActionTarget(parsed.request.flags) : null;
	const agent = ccActionAgent();
	const ctx: Record<string, unknown> = { ...(agent ? { agent } : {}), ...(target ? { repo: target } : {}) };
	const spool = ccSpool("kit");
	ccEmit(spool, "action.attempt", { action_id: actionId, surface, target, idempotency_key: null },
		{ key: `kit:${actionId}:attempt`, timeMs: startMs, ...(Object.keys(ctx).length ? { ctx } : {}) });
	let exitCode: number;
	let outcome: CcActionOutcome;
	if ("request" in parsed && parsed.request.command.name === "heavy" && !parsed.request.flags.has("--help")) {
		const label = parsed.request.flags.get("--label");
		const lane = parsed.request.flags.get("--lane");
		const diskObserver = parsed.request.flags.get("--disk-observer");
		const maxRuntime = parsed.request.flags.get("--max-runtime");
		const priority = parsed.request.flags.get("--priority");
		exitCode = await runHeavy(parsed.request.commandArgs ?? [], {
			...(typeof label === "string" ? { label } : {}),
			...(typeof lane === "string" ? { lane } : {}),
			...(typeof diskObserver === "string" ? { diskObserver } : {}),
			...(typeof maxRuntime === "string" ? { maxRuntime } : {}),
			...(typeof priority === "string" ? { priority } : {}),
			noWait: parsed.request.flags.has("--no-wait"),
		});
		outcome = ccActionOutcome(exitCode, undefined, true);
	} else {
		const json = "request" in parsed ? parsed.request.json : parsed.json;
		const version = kitIdentity().version;
		let result: CliResult;
		try {
			result = "request" in parsed ? await dispatch(parsed.request, version) : parsed.failure;
		} catch (error) {
			result = handlerFailure(error, actionId);
		}
		const rendered = renderOutput(result, { toolVersion: version, schemaVersion: SCHEMA_VERSION, json });
		if (rendered.stdout) process.stdout.write(rendered.stdout);
		if (rendered.stderr) process.stderr.write(rendered.stderr);
		exitCode = rendered.exitCode;
		outcome = ccActionOutcome(exitCode, result.errors);
	}
	const endMs = Date.now();
	const durationMs = Math.max(0, Math.round(performance.now() - startPerf));
	ccEmit(spool, "action.result", { action_id: actionId, outcome: outcome.outcome, code: outcome.code, duration_ms: durationMs },
		{ key: `kit:${actionId}:result`, timeMs: endMs, ...(Object.keys(ctx).length ? { ctx } : {}) });
	ccEmit(spool, "source.tick",
		{ instance: ccCode(`kit:${process.pid}-${(startMs % 4294967296).toString(16).padStart(8, "0")}`), records_seen: 0, records_emitted: 2, records_ignored: 0, records_quarantined: 0, complete_through_ms: endMs, position: 0, error_code: null, skew_ms: null,
			coverage: [{ record_type: "action.attempt", runtime_version: "v1", disposition: "emitted", reason: null, count: 1 }, { record_type: "action.result", runtime_version: "v1", disposition: "emitted", reason: null, count: 1 }] },
		{ key: `kit:${actionId}:tick`, timeMs: endMs });
	return exitCode;
}

/**
 * STABLETCC1 (ompkit-ck2av): the body of `<prefix>/service/omp-kit-svc`, the stable-path copy of the kit binary every macOS
 * launchd job program points at (src/service-launcher.ts says why). It starts the active release, `<prefix>/bin/omp-kit`, as a
 * child with the same arguments and environment and live stdio, forwards the signals launchd sends, and returns the child's
 * exit status. 127 names a missing active release: the job fails visibly rather than running stale code. `signals` is where the
 * launcher listens (the process); a test passes its own emitter, because emitting SIGTERM on the process reaches every handler a
 * neighbouring test file left in a shared `bun test` process.
 */
export async function runServiceLauncher(executablePath: string, args: readonly string[], env: Record<string, string | undefined>,
	signals: Pick<NodeJS.EventEmitter, "on" | "off"> = process): Promise<number> {
	const release = launcherChildPath(executablePath);
	if (!executableFile(release)) {
		process.stderr.write(`omp-kit-svc: the active release ${release} is missing or not executable; reinstall the kit\n`);
		return 127;
	}
	let child: InheritedChild;
	try {
		child = spawnInheritedChild([release, ...args], env, "inherit");
	} catch (error) {
		process.stderr.write(`omp-kit-svc: could not start ${release}: ${error instanceof Error ? error.message : String(error)}\n`);
		return 126;
	}
	const started = child;
	const handlers = (["SIGTERM", "SIGINT", "SIGHUP", "SIGUSR1", "SIGUSR2"] as const).map(signal => {
		const handler = () => { try { started.kill(signal); } catch { /* the child already exited; the wait below reports it */ } };
		signals.on(signal, handler);
		return [signal, handler] as const;
	});
	try {
		const code = await started.exited;
		return launcherExitStatus(code, started.signalCode);
	} finally {
		for (const [signal, handler] of handlers) signals.off(signal, handler);
	}
}

if (import.meta.main) {
	const entry = isServiceLauncher(process.execPath) ? runServiceLauncher(process.execPath, process.argv.slice(2), process.env) : runCli();
	entry.then((code) => { process.exitCode = code; }, (error: unknown) => {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`CLI_FAILURE: ${message}\n`);
		process.exitCode = 1;
	});
}

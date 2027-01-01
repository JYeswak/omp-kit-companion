import { spawn } from "node:child_process";
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { resolveOmpIdentity } from "./paths.ts";
import { inspectStateRoot, repairStateRootMode } from "./state-root.ts";
import { sampleLoadWatch, writeCensus } from "./load-doctor.ts";
import { checkPlistContract, checkSystemdContract, KIT_UPDATE_REPO_PATTERN, plistEnvironment, systemdEnvironment, unquoteUnit } from "./service-contract.ts";
import { classifyScratchPressure, fleetWatchRepos, quarantineDir, reapLogPath, type ScratchPressure } from "./scratch.ts";
import { CACHE_NAME } from "./ci-cache.ts";
import { agentMailRetentionRoot } from "./am-retain.ts";
import { acquireRunLock, RUN_TIME_CAPS_MS } from "./service-run.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { DEFAULT_TIMEOUT_S } from "./bead-pipeline.ts";
import { CLAUDE_SAVE_RECEIPT_PATTERN, type ReceiptArchive } from "./ledger-retain.ts";

/**
 * Operator service lifecycle (launchd + systemd) per the consensus in
 * var/agent-tmp/reality-check.20260930/fleet/launchd-patterns/PATTERNS.md.
 * omp-kit owns only its own labels; everything else is read-only findings.
 */

export type ServiceCheckStatus = "PASS" | "WARN" | "FAIL";
export interface ServiceCheck { id: string; status: ServiceCheckStatus; message: string; remediation: string }
export interface ServiceRunResult { code: number; stdout: string; stderr: string }
export type ServiceRunner = (args: readonly string[]) => ServiceRunResult;
export interface ScratchJobRun { status: "COMPLETE" | "TIMEOUT" | "FAILED" | "CANCELLED"; exit: number; stdout: string; stderr: string; elapsedMs: number; lastAction: { action: string; path: string } | null }
/** External supervisor: synchronous walks/probes run in an owned process group, never on this event loop. */
export async function superviseScratchJob(argv: readonly string[], env: NodeJS.ProcessEnv, capMs: number): Promise<ScratchJobRun> {
	const { promise, resolve: resolveResult } = Promise.withResolvers<ScratchJobRun>();
	const started = Date.now();
	const child = spawn(argv[0]!, argv.slice(1), { env, cwd: env.HOME, detached: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
	const stdout: string[] = [], stderr: string[] = [];
	let outputChars = 0, terminal: "TIMEOUT" | "FAILED" | "CANCELLED" | null = null;
	let lastAction: ScratchJobRun["lastAction"] = null;
	child.on("message", message => {
		if (message && typeof message === "object" && "action" in message && "path" in message &&
			typeof message.action === "string" && typeof message.path === "string") lastAction = { action: message.action, path: message.path };
	});
	const stop = (status: "TIMEOUT" | "FAILED" | "CANCELLED") => {
		if (terminal !== null) return;
		terminal = status;
		try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* group already exited */ }
		try { child.kill("SIGKILL"); } catch { /* child already exited */ }
	};
	const onSignal = () => stop("CANCELLED");
	process.once("SIGTERM", onSignal);
	process.once("SIGINT", onSignal);
	const timer = setTimeout(() => stop("TIMEOUT"), capMs);
	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk: string) => {
		if (terminal !== null) return;
		if (outputChars + chunk.length > 8 * 1024 * 1024) {
			stderr.push("scratch-worker-output-budget-exhausted");
			stop("FAILED");
		} else { outputChars += chunk.length; stdout.push(chunk); }
	});
	child.stderr?.on("data", (chunk: string) => {
		if (terminal !== null) return;
		if (outputChars + chunk.length > 8 * 1024 * 1024) {
			stderr.push("scratch-worker-output-budget-exhausted");
			stop("FAILED");
		} else { outputChars += chunk.length; stderr.push(chunk); }
	});
	child.once("error", error => { terminal ??= "FAILED"; stderr.push(error.message); });
	child.once("close", code => {
		clearTimeout(timer);
		process.off("SIGTERM", onSignal);
		process.off("SIGINT", onSignal);
		resolveResult({ status: terminal ?? (code === 0 ? "COMPLETE" : "FAILED"), exit: code ?? 1, stdout: stdout.join(""), stderr: stderr.join(""), elapsedMs: Date.now() - started, lastAction });
	});
	return promise;
}

/** An operator-configured command a job runs directly (never a constant path in the kit). */
export interface ServiceProgram { argv: string[]; cwd: string }
/**
 * Kit state a job writes on its own clock while it is installed: `path` and everything under it, or,
 * with `names`, every direct child of `path` whose name it accepts (and that child's subtree).
 */
export interface OwnedStatePath { path: string; names?: (name: string) => boolean }
/**
 * `restart: "always"` relaunches a daemon even after a clean exit (launchd KeepAlive true,
 * systemd Restart=always); the default daemon restarts only on failure.
 * `commandConfigKey` names the fleet-watch.json key holding `{argv, cwd}`; such a job
 * renders that argv as its program and is UNCONFIGURED while the key is absent.
 */
export type ServiceQos = "background" | "deadline";
export interface ServiceJobDef {
	name: string; label: string; kind: "watch" | "interval" | "daemon"; intervalSeconds: number; runAtLoad?: boolean;
	restart?: "always"; commandConfigKey?: string; program?: ServiceProgram;
	/** Install writes the definition Disabled and never bootstraps or enables;
	 * enable stays a separate operator act. */
	installDisabled?: true;
	/**
	 * CLOSEPASS1b: the supervisor runs `<launcher> service run <name>`, which holds the kit per-job run lock
	 * around the configured argv, so an overlapping tick logs SKIPPED-OVERLAP with the holder pid instead of
	 * starting a second copy. Requires commandConfigKey; the configured cwd stays the WorkingDirectory.
	 */
	lockedRun?: true;
	/** Job-specific deadline for the configured command; leaves other locked jobs on their interval policy. */
	lockedRunCapMs?: number;
	/**
	 * SVCQOS1: scheduling class. Absent = "background" (ProcessType Background, Nice 10, LowPriorityIO).
	 * "deadline" = ProcessType Standard, Nice 10, no LowPriorityIO, for a job with freshness budgets.
	 */
	qos?: ServiceQos;
	/**
	 * State this job writes on its own schedule, beyond its own `jobs/<name>.*` records and the shared service
	 * TMPDIR (see jobOwnedState). An isolated test excludes it only while the job is installed in that HOME.
	 */
	ownedState?: (home: string) => OwnedStatePath[];
	watchedWriteSet?: "scratch-receipt-archive/v1";
}
export const KNOWN_JOBS: Record<string, ServiceJobDef> = {
	"omp-watch": { name: "omp-watch", label: "com.omp-kit.omp-watch", kind: "watch", intervalSeconds: 0 },
	"scratch-reaper": { name: "scratch-reaper", label: "com.omp-kit.scratch-reaper", kind: "interval", intervalSeconds: 21600, runAtLoad: false,
		watchedWriteSet: "scratch-receipt-archive/v1",
		ownedState: home => [{ path: quarantineDir(home) }, { path: reapLogPath(home) }, { path: join(kitStateDir(home), "checkout-archive") }] },
	"scratch-pressure": { name: "scratch-pressure", label: "com.omp-kit.scratch-pressure", kind: "interval", intervalSeconds: 60, runAtLoad: false },
	"kit-update": { name: "kit-update", label: "com.omp-kit.kit-update", kind: "interval", intervalSeconds: 300, runAtLoad: false },
	"fleet-lessons": { name: "fleet-lessons", label: "com.omp-kit.fleet-lessons", kind: "interval", intervalSeconds: 21600, runAtLoad: false },
	// The census dir; `omp-kit heavy` keeps its admission queue beside the census it admits against.
	"load-watch": { name: "load-watch", label: "com.omp-kit.load-watch", kind: "interval", intervalSeconds: 60, runAtLoad: false,
		ownedState: home => [{ path: join(kitStateDir(home), "load") }] },
	"ci-poller": { name: "ci-poller", label: "com.omp-kit.ci-poller", kind: "interval", intervalSeconds: 60, runAtLoad: false,
		ownedState: home => [{ path: join(kitStateDir(home), CACHE_NAME) }, { path: join(kitStateDir(home), "main-red.json") }] },
	"claude-save": { name: "claude-save", label: "com.omp-kit.claude-save", kind: "interval", intervalSeconds: 3600, runAtLoad: false,
		ownedState: home => [{ path: kitStateDir(home), names: name => CLAUDE_SAVE_RECEIPT.test(name) }] },
	"am-retain": { name: "am-retain", label: "com.omp-kit.am-retain", kind: "interval", intervalSeconds: 3600, runAtLoad: false },
	"session-retain": { name: "session-retain", label: "com.omp-kit.session-retain", kind: "interval", intervalSeconds: 3600, runAtLoad: false },
	"cache-retain": { name: "cache-retain", label: "com.omp-kit.cache-retain", kind: "interval", intervalSeconds: 3600, runAtLoad: false },
	"fleet-flush": { name: "fleet-flush", label: "com.omp-kit.fleet-flush", kind: "interval", intervalSeconds: 60, runAtLoad: false,
		ownedState: home => [{ path: fleetFlushLogPath(home) }] },
	// CC14 (.18.1 scaffolding for .18.2): the command-center server. Daemon
	// kind only; the serve exec and heartbeat land in .18.2, which extends
	// this entry rather than duplicating it. Its store, cursors and spool (every
	// kit command appends spool/kit while the store exists) are its CC_STATE.
	// SVCQOS1: deadline QoS; its fast lane must finish in 10 s every 15 s.
	"cc": { name: "cc", label: "com.omp-kit.cc", kind: "daemon", intervalSeconds: 0, qos: "deadline", ownedState: home => [{ path: ccStateDir(home) }] },
	// CCCOMPRESS1: daily, gzip the command center's sealed spool days in place (verified against each day's cursor
	// seal; the ingester reads <day>.jsonl.gz natively), so the 90-day rebuild source stays ~10x smaller. Its command
	// is operator data (fleet-watch.json `ccCompress`: python3 <repo>/scripts/cc/cc_spool_gzip.py --apply), never a
	// kit path; UNCONFIGURED until set. lockedRun: a slow day never starts a second pass over the same files.
	"cc-compress": { name: "cc-compress", label: "com.omp-kit.cc-compress", kind: "interval", intervalSeconds: 86400, runAtLoad: false, commandConfigKey: "ccCompress", lockedRun: true },
	// CCRETAINSVC1: like cc-compress, a locked daily pass over the configured operator command.
	"cc-retain": { name: "cc-retain", label: "com.omp-kit.cc-retain", kind: "interval", intervalSeconds: 86400, runAtLoad: false,
		commandConfigKey: "ccRetain", lockedRun: true, lockedRunCapMs: RUN_TIME_CAPS_MS["cc-retain"] },
	// SKILLMINE1 (ompkit-djfgv.1): daily, mine agent history for skill candidates. Its command
	// is operator data (fleet-watch.json `skillMine`: omp-kit skill-mine --apply), never a
	// kit path; UNCONFIGURED until set. lockedRun: a slow day never starts a second pass over the same sessions.
	"skill-mine": { name: "skill-mine", label: "com.omp-kit.skill-mine", kind: "interval", intervalSeconds: 86400, runAtLoad: false, commandConfigKey: "skillMine", lockedRun: true },
	// GATEEVENTS1 (ompkit-fp72.135.3.12): weekly gate rationalization over the live gate-events ledger. Its
	// command is operator data (fleet-watch.json `gateRationalize`: python3 gate_registry.py rationalize --out ...),
	// so the kit never hardcodes a repo path; UNCONFIGURED until the operator sets it.
	"gate-rationalize": { name: "gate-rationalize", label: "com.omp-kit.gate-rationalize", kind: "interval", intervalSeconds: 604800, runAtLoad: false, commandConfigKey: "gateRationalize" },
	"autocut": { name: "autocut", label: "com.omp-kit.autocut", kind: "interval", intervalSeconds: 3600, runAtLoad: false, commandConfigKey: "autocut" },
	// AUTOVERIFY1 (ompkit-hqn0r): every 5 min, the native close pass serially replays landed in_review beads under
	// runHeavy admission with an independent verifier identity. No operator closePass argv is needed, so the ordinary
	// service install/update path installs and loads it by default. lockedRun: a tick never starts a second pass.
	"close-pass": { name: "close-pass", label: "com.omp-kit.close-pass", kind: "interval", intervalSeconds: 300, runAtLoad: false, lockedRun: true },
	// OVNFSTRACK1 (ompkit-1ra0d.155): every 6 h, keep ovnfs current the way kit-update keeps the kit current.
	// Native body in `service run tool-update` (tools update --apply with high-load swap deferral), not operator
	// data: the supervisor path is `service run tool-update` and the service-run single-flight lock serializes ticks.
	"tool-update": { name: "tool-update", label: "com.omp-kit.tool-update", kind: "interval", intervalSeconds: 21600, runAtLoad: false, lockedRun: true },
	// IMSGCHIEF1 (ompkit-1ra0d.161): opt-in iMessage relay. Every 60 s the native
	// `service run imessage-bridge` body polls Joshua's configured handle and delivers
	// new messages to the lead seat; absent `imsg` the tick reports UNAVAILABLE.
	// lockedRun serializes ticks with hand `imessage poll` runs under the same lock.
	"imessage-bridge": { name: "imessage-bridge", label: "com.omp-kit.imessage-bridge", kind: "interval", intervalSeconds: 60, runAtLoad: false, lockedRun: true },
	// IMSGCHIEF1 daily brief: the native `service run imessage-brief` body sends one
	// summary message; the daily cadence anchors at install (no wall-clock key here).
	"imessage-brief": { name: "imessage-brief", label: "com.omp-kit.imessage-brief", kind: "interval", intervalSeconds: 86400, runAtLoad: false, lockedRun: true },
	// LOOPCLOSE1 (ompkit-1ra0d.211): daily, report new codes, run live readbacks, file red services
	// and lifecycle gaps. Quiet codes are diagnostics, not retirement work. Native body in
	// `service run loop-close` (src/loop-close.ts); the standard run lock serializes ticks.
	"loop-close": { name: "loop-close", label: "com.omp-kit.loop-close", kind: "interval", intervalSeconds: 86400, runAtLoad: false },
	// PIPELINE1 (ompkit-numnd): hourly, one `pipeline serve --once` pass over the ready beads,
	// bounded by --max-concurrent (observed 1057.5 s wall; a 60 s tick fired past it ~17 times).
	// Repo, result dir and seat come from operator config (fleet-watch.json `pipelineServe` argv),
	// never a hardcoded path; the supervisor path is `service run pipeline-serve` and its run lock
	// still serializes any pass that runs past the hour. Installed disabled: install writes the
	// Disabled definition and never bootstraps or enables; enable stays a separate operator act.
	"pipeline-serve": { name: "pipeline-serve", label: "com.omp-kit.pipeline-serve", kind: "interval", intervalSeconds: 3600, runAtLoad: false,
		commandConfigKey: "pipelineServe", lockedRun: true, installDisabled: true },
	// OVNFSREAPSVC1 (ompkit-km3iv6): hourly, the ovnfs checkout reaper from operator data (fleet-watch.json
	// `ovnfsReaper`: python3 <skills>/ovnfs_reap.py --apply --ovnfs <bin>) under the stable Developer-ID launcher,
	// so launchd's removable-volume grant applies; lockedRun holds the job lock and caps a pass at 4/5 of the hour.
	"ovnfs-reaper": { name: "ovnfs-reaper", label: "com.omp-kit.ovnfs-reaper", kind: "interval", intervalSeconds: 3600, runAtLoad: false, commandConfigKey: "ovnfsReaper", lockedRun: true },
	// WATCHCAP1: the bounded write observer (fleet-watch.json `writewatch`); a restart-"always" daemon so launchd
	// relaunches it and coverage stays continuous inside its declared 512 MB (scripts/writewatch-producers.json).
	"writewatch": { name: "writewatch", label: "com.omp-kit.writewatch", kind: "daemon", intervalSeconds: 0, runAtLoad: true,
		restart: "always", commandConfigKey: "writewatch", qos: "background",
		ownedState: home => [{ path: writewatchStateDir(home) }] },
	"rch-reclaim-schedule": { name: "rch-reclaim-schedule", label: "com.omp-kit.rch-reclaim-schedule", kind: "interval", intervalSeconds: 3600, runAtLoad: false, ownedState: home => [{ path: join(kitStateDir(home), "rch-reclaim-schedule.json") }] }, "watcher-health": { name: "watcher-health", label: "com.omp-kit.watcher-health", kind: "interval", intervalSeconds: 3600, runAtLoad: false, ownedState: home => [{ path: join(kitStateDir(home), "watcher-health.json") }] },
};
export function defaultInstallJobs(): ServiceJobDef[] { return Object.values(KNOWN_JOBS).filter(job => job.commandConfigKey === undefined && job.installDisabled !== true); }
/**
 * Time cap for one `service run <locked job>` pass, in ms. The default is
 * four fifths of the job interval so a pass ends before the next tick would
 * find it still running. PIPELINE1 (ompkit-numnd): a `pipeline-serve` pass
 * drives builder, reviewer, land and verifier under the driver default
 * subprocess deadline, so the interval fraction would kill it mid-bead at the old cadence.
 * With no explicit override the pipeline-serve cap is floored at six driver deadlines; the
 * per-job run lock still serializes
 * ticks (a tick that finds the lock held logs SKIPPED-OVERLAP and starts
 * nothing), so a long pass never overlaps the next one. An explicit
 * OMP_KIT_RUN_CAP_MS always wins, for every job.
 */
export function lockedJobCapMs(job: Pick<ServiceJobDef, "name" | "intervalSeconds" | "lockedRunCapMs">): number {
	const override = Number(process.env.OMP_KIT_RUN_CAP_MS);
	if (Number.isFinite(override) && override > 0) return override;
	if (job.lockedRunCapMs !== undefined) return job.lockedRunCapMs;
	const intervalCap = (job.intervalSeconds * 1000 * 4) / 5;
	if (job.name === "pipeline-serve") return Math.max(intervalCap, DEFAULT_TIMEOUT_S * 6 * 1000);
	return intervalCap;
}

/** A claude-save run receipt, `claude-save-<runId>.json`, directly in the kit state root. */
const CLAUDE_SAVE_RECEIPT = /^claude-save-[A-Za-z0-9._-]+\.json$/;

/** Everything `job` writes on its own clock: its `jobs/<name>.*` lock and status records, the service TMPDIR, and its declared state. */
export function jobOwnedState(home: string, job: ServiceJobDef): OwnedStatePath[] {
	return [{ path: jobsDir(home), names: name => name.startsWith(`${job.name}.`) }, { path: serviceTmpDir(home) },
		...(job.ownedState?.(home) ?? [])];
}

/** Jobs whose native definition (launchd plist or systemd service unit) is installed in `home`. */
export function installedJobs(home: string, platform: NodeJS.Platform = process.platform): ServiceJobDef[] {
	return Object.values(KNOWN_JOBS).filter(job => {
		const definition = platform === "darwin" ? plistPath(home, serviceLabel(job.name))
			: platform === "linux" ? join(home, ".config", "systemd", "user", `omp-kit-${job.name}.service`) : null;
		if (definition === null) return false;
		try { return lstatSync(definition).isFile(); } catch { return false; }
	});
}

/** The owned state of every job installed in `home`; a job that is not installed owns nothing here. */
export function installedJobOwnedState(home: string, platform: NodeJS.Platform = process.platform): OwnedStatePath[] {
	return installedJobs(home, platform).flatMap(job => jobOwnedState(home, job));
}

export function fleetWatchConfigPath(home: string): string {
	return process.env.OMP_KIT_FLEET_WATCH_CONFIG ?? join(home, ".config", "omp-kit", "fleet-watch.json");
}

export type OperatorCommand =
	| { status: "CONFIGURED"; program: ServiceProgram; configPath: string }
	| { status: "UNCONFIGURED" | "INVALID"; reason: string; configPath: string };

const MAX_OPERATOR_ARGV = 64;

function cleanArg(value: unknown): value is string {
	return typeof value === "string" && value !== "" && !/[\0\r\n]/.test(value);
}

/**
 * Read a job's command from operator data: `{"<key>": {"argv": ["/abs/bin", ...], "cwd": "/abs/dir"}}`
 * in fleet-watch.json. An absent file or key is UNCONFIGURED; anything present but unusable is
 * INVALID with the reason. argv[0] must be absolute (launchd does not search PATH for it); cwd
 * defaults to HOME. Never throws.
 */
export function resolveOperatorCommand(home: string, key: string, configPath = fleetWatchConfigPath(home)): OperatorCommand {
	let text: string;
	try {
		text = readFileSync(configPath, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "ENOENT"
			? { status: "UNCONFIGURED", reason: `${configPath} does not exist`, configPath }
			: { status: "INVALID", reason: `${configPath} is unreadable (${code ?? "error"})`, configPath };
	}
	let config: unknown;
	try {
		config = JSON.parse(text);
	} catch {
		return { status: "INVALID", reason: `${configPath} is not valid JSON`, configPath };
	}
	if (typeof config !== "object" || config === null || Array.isArray(config)) {
		return { status: "INVALID", reason: `${configPath} is not a JSON object`, configPath };
	}
	const entry = (config as Record<string, unknown>)[key];
	if (entry === undefined) return { status: "UNCONFIGURED", reason: `${configPath} has no ${key} key`, configPath };
	if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
		return { status: "INVALID", reason: `${key} must be an object {argv, cwd}`, configPath };
	}
	const { argv, cwd } = entry as Record<string, unknown>;
	if (!Array.isArray(argv) || argv.length === 0 || argv.length > MAX_OPERATOR_ARGV || !argv.every(cleanArg)) {
		return { status: "INVALID", reason: `${key}.argv must be 1-${MAX_OPERATOR_ARGV} non-empty single-line strings`, configPath };
	}
	if (!isAbsolute(argv[0])) return { status: "INVALID", reason: `${key}.argv[0] must be an absolute path`, configPath };
	if (cwd !== undefined && (!cleanArg(cwd) || !isAbsolute(cwd))) {
		return { status: "INVALID", reason: `${key}.cwd must be an absolute path`, configPath };
	}
	if (key === "autocut" && argv.join(" ").includes("refs/remotes/origin/main") && /\barchive\b/.test(argv.join(" "))) return { status: "INVALID", reason: "AUTOCUT_LEGACY_ARCHIVE_MAIN: the autocut command still fetches mutable refs/remotes/origin/main through git archive; point it at the installed scripts/autocut-entry.sh", configPath };
	return { status: "CONFIGURED", program: { argv: [...argv], cwd: typeof cwd === "string" ? cwd : home }, configPath };
}

/** Named refusal/status code prefix for a configured job, e.g. gate-rationalize -> GATE_RATIONALIZE. */
export function jobCodePrefix(name: string): string {
	return name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

export type DaemonLiveness = "LIVE" | "DEAD" | "UNKNOWN";

/**
 * Liveness of a supervised daemon from one native status read. LIVE needs the job loaded with a
 * running pid; loaded without a pid (spawn scheduled, crash loop), or a label launchd reports as
 * not found, is DEAD; any other unanswered query is UNKNOWN, never DEAD.
 */
export function daemonLiveness(read: { loaded: boolean | null; pid: number | null; query_error?: string | null }): DaemonLiveness {
	if (read.query_error === "LAUNCHCTL_NOT_FOUND_LABEL") return "DEAD";
	if (read.loaded === null) return "UNKNOWN";
	return read.loaded && read.pid !== null && read.pid > 0 ? "LIVE" : "DEAD";
}

/**
 * Loaded state for a fleet row. launchd answering that the label is not found is a definite
 * false (an unloaded job, which `status` reports down); any other unanswered query stays null.
 */
export function launchdLoaded(print: LaunchctlPrint): boolean | null {
	if (print.query_error === "LAUNCHCTL_NOT_FOUND_LABEL") return false;
	return print.query_ok === false ? null : print.loaded;
}

/** A loaded job whose launchd state is a spawn flood: the observed stale-launcher crash loop. */
export function launchdCrashLooping(print: LaunchctlPrint): boolean { return (print.runs ?? 0) > 100 && (print.state ?? "") === "spawn scheduled"; }

/** Reload an already-loaded job only when launcher bytes changed or launchd is crash-looping. */
export function launchdReloadRequired(launcherChanged: boolean, print: LaunchctlPrint): boolean { return launcherChanged || launchdCrashLooping(print); }

const LABEL_PATTERN = /^[A-Za-z0-9._-]+$/;

function servicePath(home: string): string {
	const userBins = [resolve(home, ".local", "bin"), resolve(home, ".bun", "bin"), resolve(home, ".cargo", "bin")];
	return [...userBins, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
}

const LOG_THRESHOLD_BYTES = 50 * 1024 * 1024;
export async function runLoadWatch(stateRoot: string, probeDeadlineS?: number) {
	const census = await sampleLoadWatch(stateRoot, probeDeadlineS);
	writeCensus(stateRoot, census);
	return census;
}

export function validateLabel(label: string): boolean {
	return LABEL_PATTERN.test(label) && label.length > 0 && label.length <= 255;
}

const TEST_NAMESPACE_PATTERN = /^com\.omp-kit\.test\.[A-Za-z0-9._-]+$/;

/**
 * The launchd/systemd label for a job. Production is always `com.omp-kit.<name>`.
 * Tests and smoke runs set OMP_KIT_TEST_LABEL_NAMESPACE to a unique
 * `com.omp-kit.test.<random>` value so even real launchctl calls can never address
 * a production label: an isolated HOME does not isolate the per-uid launchd domain.
 * Anything else set (including empty segments) throws instead of touching prod.
 */
export function serviceLabel(name: string): string {
	const namespace = process.env.OMP_KIT_TEST_LABEL_NAMESPACE;
	if (namespace === undefined || namespace === "") return `com.omp-kit.${name}`;
	if (!TEST_NAMESPACE_PATTERN.test(namespace)) throw new Error(`refusing to build a service label from OMP_KIT_TEST_LABEL_NAMESPACE=${namespace}`);
	return `${namespace}.${name}`;
}
/**
 * CC14 daemon fleet adapter. A daemon job (the `cc` server) runs from the
 * omp-kit checkout like sitrep.sh, so install/run resolve that checkout the
 * same way CC15:custody-verb does: explicit `OMP_KIT_FLEET_ROOT` first, else
 * the repos fleet-watch.json names, first one holding the adapter file wins.
 * The adapter must be a user-owned regular file (never a symlink); absent
 * means the shipped companion stays inert (FLEET_ADAPTER_ABSENT), never a
 * crash or a fake grant. Pure reads only.
 */
export const CC_SERVICE_ADAPTER = "scripts/cc/cc.py";
export type FleetAdapter = { ok: true; root: string; adapter: string } | { ok: false; reason: string };
function adapterFileOk(path: string): boolean {
	try {
		const link = lstatSync(path);
		if (!link.isFile() || link.isSymbolicLink()) return false;
		const stat = statSync(path);
		if (!stat.isFile() || stat.nlink !== 1) return false;
		if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return false;
		return true;
	} catch {
		return false;
	}
}
export function resolveFleetAdapter(home: string, adapterRel: string = CC_SERVICE_ADAPTER): FleetAdapter {
	const candidates: string[] = [];
	const envRoot = process.env.OMP_KIT_FLEET_ROOT;
	if (typeof envRoot === "string" && envRoot !== "" && isAbsolute(envRoot)) candidates.push(envRoot);
	for (const entry of fleetWatchRepos(home)) candidates.push(entry.repo);
	const seen: Record<string, true> = {};
	for (const root of candidates) {
		if (seen[root]) continue;
		seen[root] = true;
		const adapter = join(root, adapterRel);
		if (adapterFileOk(adapter)) return { ok: true, root, adapter };
	}
	return { ok: false, reason: candidates.length === 0
		? "No fleet checkout names the adapter: OMP_KIT_FLEET_ROOT is unset and fleet-watch.json names no repos."
		: `No fleet checkout holds ${adapterRel}: checked ${candidates.join(", ")}.` };
}
/**
 * CC14 (.18.2): the `service run cc` command. The daemon execs the fleet
 * checkout's `cc.py serve --lanes` (ingester lanes plus the read-only HTTP
 * API on the loopback interface) with CC_STATE set to the service state dir,
 * so the store path never depends on the ambient environment. Pure builder:
 * the run wiring holds the one-instance lock for the child lifetime.
 */
export const CC_SERVICE_HOST = "127.0.0.1";
export const CC_SERVICE_PORT = 7474;
export interface CcServiceCommand { argv: string[]; env: { CC_STATE: string } }
/**
 * DEPLOYBOOT2 (fp72.120.16.53): the cc job runs HEAD's committed
 * scripts/cc/cc.py, never the working-tree file, so an uncommitted syntax
 * error cannot stop the service start. Stdlib and git only: the checkout is
 * parents[2] of the adapter and must be its own git top level, else exit 3.
 */
export const CC_BOOT_SOURCE = [
	"import json, os, subprocess, sys, types",
	"from pathlib import Path",
	"adapter = sys.argv[1]",
	"args = sys.argv[2:]",
	"checkout = Path(adapter).parents[2]",
	"def git(*a):",
	"    return subprocess.run(['git', '-C', str(checkout), *a], capture_output=True, timeout=30, check=True).stdout",
	"try:",
	"    top = git('rev-parse', '--show-toplevel').decode().strip()",
	"    if os.path.realpath(top) != os.path.realpath(str(checkout)):",
	"        raise RuntimeError('checkout is not its own git top level')",
	"    commit = git('rev-parse', '--verify', 'HEAD^{commit}').decode().strip()",
	"    source = git('show', commit + ':scripts/cc/cc.py')",
	"except Exception:",
	"    print(json.dumps({'schema_version': 'omp-kit.cc.cli.v1', 'ok': False, 'error': 'DEPLOY_BOOT_GIT_FAILED'}))",
	"    sys.exit(3)",
	"sys.argv = [adapter, *args]",
	"code = compile(source, 'git:' + commit + ':scripts/cc/cc.py', 'exec')",
	"main = types.ModuleType('__main__')",
	"main.__file__ = adapter",
	"sys.modules['__main__'] = main",
	"exec(code, main.__dict__)",
].join("\n");
export function ccServiceCommand(home: string, adapter: string): CcServiceCommand {
	return {
		argv: ["python3", "-c", CC_BOOT_SOURCE, adapter, "serve", "--host", CC_SERVICE_HOST, "--port", String(CC_SERVICE_PORT), "--lanes"],
		env: { CC_STATE: ccStateDir(home) },
	};
}

export interface ScratchPressureTriggerResult {
	pressure: ScratchPressure;
	action: "NOOP" | "WARN" | "UNKNOWN" | "UNSUPPORTED" | "RECLAIM_TRIGGERED" | "RECLAIM_TRIGGER_FAILED";
	command: readonly string[] | null;
	result: ServiceRunResult | null;
}

/** A lightweight tick kicks the existing reaper; its own per-job lock serializes every apply. */
export function runScratchPressureTrigger(freePct: number | null, platform: string,
	run: ServiceRunner): ScratchPressureTriggerResult {
	const pressure = classifyScratchPressure(freePct);
	if (pressure !== "RECLAIM") return {
		pressure,
		action: pressure === "WARN" ? "WARN" : pressure === "UNKNOWN" ? "UNKNOWN" : "NOOP",
		command: null,
		result: null,
	};
	const job = KNOWN_JOBS["scratch-reaper"]!;
	const command = platform === "darwin"
		? ["launchctl", "kickstart", `${domain()}/${job.label}`]
		: platform === "linux"
			? ["systemctl", "--user", "start", `omp-kit-${job.name}.service`]
			: null;
	if (command === null) return { pressure, action: "UNSUPPORTED", command: null, result: null };
	const result = run(command);
	return {
		pressure,
		action: result.code === 0 ? "RECLAIM_TRIGGERED" : "RECLAIM_TRIGGER_FAILED",
		command,
		result,
	};
}

export interface ScratchPressureChiefRoute { session: string; pane: string; agent: string | null }

export function scratchPressureChiefRoute(home: string,
	configPath = process.env.OMP_KIT_FLEET_WATCH_CONFIG ?? join(home, ".config", "omp-kit", "fleet-watch.json")):
	ScratchPressureChiefRoute | null {
	let config: unknown;
	try {
		config = JSON.parse(readFileSync(configPath, "utf8"));
	} catch {
		return null;
	}
	if (typeof config !== "object" || config === null || Array.isArray(config)) return null;
	const chief = (config as Record<string, unknown>).chief;
	if (typeof chief !== "object" || chief === null || Array.isArray(chief)) return null;
	const route = chief as Record<string, unknown>;
	const session = route.session;
	const pane = route.pane;
	const agent = route.agent;
	if (typeof session !== "string" || session.trim() === "" || session !== session.trim() || session.includes("\r") || session.includes("\n") ||
		typeof pane !== "string" || pane.trim() === "" || pane !== pane.trim() || pane.includes("\r") || pane.includes("\n") ||
		(agent !== undefined && typeof agent !== "string")) return null;
	return { session, pane, agent: typeof agent === "string" && agent.trim() !== "" ? agent : null };
}

export function serviceHome(home?: string): string {
	const resolved = home ?? process.env.HOME ?? "";
	if (!isAbsolute(resolved)) throw new Error("service commands need an absolute HOME");
	return resolved;
}

export function stableLauncher(home: string): string {
	return join(home, ".local", "bin", "omp-kit");
}

export function agentsDir(home: string): string {
	return join(home, "Library", "LaunchAgents");
}

export function plistPath(home: string, label: string): string {
	return join(agentsDir(home), `${label}.plist`);
}

export function backupDir(home: string): string {
	const root = stateHome(home);
	return join(root, "omp-kit", "service-backups");
}

export function jobsDir(home: string): string {
	const root = stateHome(home);
	return join(root, "omp-kit", "jobs");
}

function stateHome(home: string): string {
	return process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
}

/** The kit state root the service jobs write: the plists and units pin XDG_STATE_HOME to stateHome(home). */
function kitStateDir(home: string): string {
	return join(stateHome(home), "omp-kit");
}

/** The cc service's CC_STATE: its store, ingest cursors and producer spools. */
export function ccStateDir(home: string): string {
	return join(kitStateDir(home), "cc");
}

/** fleet-flush logs under the default state home whatever XDG_STATE_HOME says. */
export function fleetFlushLogPath(home: string): string {
	return join(home, ".local", "state", "omp-kit", "fleet-flush.jsonl");
}

/** WATCHCAP1: the bounded write observer's state. It sits beside kit state rather than inside it because the
 * observer predates the kit's own directory and its class in scripts/writewatch-producers.json
 * (`writewatch-self`) budgets this exact path. */
export function writewatchStateDir(home: string): string {
	return join(home, ".local", "state", "writewatch");
}

function serviceTmpDir(home: string): string {
	return join(kitStateDir(home), "service-tmp");
}

const SERVICE_TMP_OWNER = "owner=omp-kit\npurpose=service-tmp\nversion=1\n";

function serviceTmpIsSafe(home: string): boolean {
	const dir = serviceTmpDir(home);
	const uid = process.getuid?.();
	try {
		const dirStat = lstatSync(dir);
		const ownerPath = join(dir, ".owner");
		const ownerStat = lstatSync(ownerPath);
		return uid !== undefined &&
			dirStat.isDirectory() && !dirStat.isSymbolicLink() && dirStat.uid === uid && (dirStat.mode & 0o777) === 0o700 &&
			ownerStat.isFile() && !ownerStat.isSymbolicLink() && ownerStat.uid === uid && (ownerStat.mode & 0o777) === 0o600 &&
			readFileSync(ownerPath, "utf8") === SERVICE_TMP_OWNER;
	} catch {
		return false;
	}
}

function ensureServiceTmp(home: string): void {
	const stateRoot = join(stateHome(home), "omp-kit");
	mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
	let rootIssue = inspectStateRoot(stateRoot);
	if (rootIssue?.problem === "MODE") {
		repairStateRootMode(stateRoot);
		rootIssue = inspectStateRoot(stateRoot);
	}
	if (rootIssue) throw new Error(`unsafe omp-kit state root ${stateRoot}: ${rootIssue.problem}`);

	const dir = serviceTmpDir(home);
	let created = false;
	try {
		mkdirSync(dir, { mode: 0o700 });
		created = true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
	}
	const dirStat = lstatSync(dir);
	const uid = process.getuid?.();
	if (uid === undefined || !dirStat.isDirectory() || dirStat.isSymbolicLink() || dirStat.uid !== uid || (dirStat.mode & 0o077) !== 0) {
		throw new Error(`unsafe omp-kit service TMPDIR ${dir}`);
	}
	if (created && (dirStat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
	if (!created && (dirStat.mode & 0o777) !== 0o700) throw new Error(`omp-kit service TMPDIR must be mode 0700: ${dir}`);

	const ownerPath = join(dir, ".owner");
	if (!existsSync(ownerPath)) {
		if (readdirSync(dir).length !== 0) throw new Error(`omp-kit service TMPDIR has no owner marker: ${dir}`);
		writeFileSync(ownerPath, SERVICE_TMP_OWNER, { flag: "wx", mode: 0o600 });
		const ownerStat = lstatSync(ownerPath);
		if (!ownerStat.isFile() || ownerStat.isSymbolicLink() || ownerStat.uid !== uid) {
			throw new Error(`unsafe omp-kit service TMPDIR owner marker: ${ownerPath}`);
		}
		chmodSync(ownerPath, 0o600);
	}
	if (!serviceTmpIsSafe(home)) throw new Error(`omp-kit service TMPDIR owner marker or permissions are invalid: ${dir}`);
}

function xml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
/** Decode the entities xml() writes. plistEnvironment returns still-encoded values; decoding here
 * (not inside plistEnvironment, which contract checks also use) keeps a kept value byte-identical
 * across re-renders instead of re-escaping & into &amp;amp; on every pass. &amp; decodes last so
 * &amp;lt; becomes the literal &lt;, not <. */
function unxml(value: string): string {
	return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}


/** AMWATCH2 (ompkit-1ra0d.190): the load-watch Agent Mail probe names a registered agent of a project, so it makes the same
 * `am agents show` call the br shim makes on every write (the call that hangs when the server wedges); both or neither. */
const LOAD_WATCH_ENV_KEYS = ["OMP_KIT_AM_PROBE_PROJECT", "OMP_KIT_AM_PROBE_AGENT"] as const;
const AM_PROBE_AGENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Explicit values from the installing shell replace the installed ones (two empty strings clear them); a re-render from a
 * shell without them keeps what the installed job file carries, so an update never silently drops the probe target. */
function loadWatchProbeEnvironment(job: ServiceJobDef, installed: Record<string, string> | null): [string, string][] {
	if (job.name !== "load-watch") return [];
	const explicit = LOAD_WATCH_ENV_KEYS.some(key => process.env[key] !== undefined);
	const source: Record<string, string | undefined> = explicit ? process.env : (installed ?? {});
	const project = source.OMP_KIT_AM_PROBE_PROJECT ?? "";
	const agent = source.OMP_KIT_AM_PROBE_AGENT ?? "";
	if (project === "" && agent === "") return [];
	const valid = project !== "" && agent !== "" && isAbsolute(project) && resolve(project) === project && !/[\r\n\0]/.test(project) && AM_PROBE_AGENT_PATTERN.test(agent);
	if (!valid) {
		// Explicit settings are a caller bug and fail loudly; unusable installed settings persist nothing.
		if (explicit) throw new Error("AM_PROBE_INVALID: OMP_KIT_AM_PROBE_PROJECT (an absolute path) and OMP_KIT_AM_PROBE_AGENT (a registered agent name) are set together or not at all");
		return [];
	}
	return [["OMP_KIT_AM_PROBE_PROJECT", project], ["OMP_KIT_AM_PROBE_AGENT", agent]];
}

/** AMCEILKEEP1 (ompkit-yf8sg): the Agent Mail RSS ceiling the load-watch am-watch pass reads (src/am-watch.ts). The 0.2.145
 * install re-rendered load-watch without it, the 6 GiB default applied to a 6.7 GB server and am-watch killed Agent Mail
 * at 22:27:38Z. An explicit value from the installing shell replaces the installed one (an empty string clears it), and a
 * re-render from a shell without it keeps the installed value, exactly as the probe target above. */
export const AM_RSS_CEILING_ENV_KEY = "OMP_KIT_AM_RSS_CEILING_BYTES";
function loadWatchCeilingEnvironment(job: ServiceJobDef, installed: Record<string, string> | null): [string, string][] {
	if (job.name !== "load-watch") return [];
	const explicitRaw = process.env[AM_RSS_CEILING_ENV_KEY];
	const explicit = explicitRaw !== undefined;
	const raw = explicit ? explicitRaw : installed?.[AM_RSS_CEILING_ENV_KEY];
	if (raw === undefined || raw === "") return [];
	const value = Number(raw);
	if (/^[0-9]+$/.test(raw) && Number.isSafeInteger(value) && value > 0) return [[AM_RSS_CEILING_ENV_KEY, String(value)]];
	// An explicit value that is not a positive integer is a caller bug and fails loudly; an unusable installed one persists nothing.
	if (explicit) throw new Error(`AM_CEILING_INVALID: ${AM_RSS_CEILING_ENV_KEY} must be a positive integer byte count`);
	return [];
}

function loadWatchEnvironment(job: ServiceJobDef, installed: Record<string, string> | null): [string, string][] {
	return [...loadWatchProbeEnvironment(job, installed), ...loadWatchCeilingEnvironment(job, installed)];
}

const KIT_UPDATE_ENV_KEYS = ["OMP_KIT_UPDATE_ENABLED", "OMP_KIT_UPDATE_POLL", "OMP_KIT_UPDATE_REPO", "OMP_KIT_UPDATE_INDEX", "OMP_KIT_UPDATE_ARCHIVE", "OMP_KIT_UPDATE_VERSION", "OMP_KIT_UPDATE_SOURCE_TAG"] as const;
/** A re-render keeps the validated settings already in the installed job file unless new ones are
 * supplied: a release or service install from a shell without OMP_KIT_UPDATE_* must not wipe the
 * job's configuration. Explicit settings replace the installed ones and validate as before. */
function kitUpdateEnvironment(job: ServiceJobDef, installed: Record<string, string> | null): [string, string][] {
	if (job.name !== "kit-update") return [];
	const explicit = KIT_UPDATE_ENV_KEYS.some(key => process.env[key] !== undefined);
	if (!explicit && installed === null) return [];
	const source: Record<string, string | undefined> = {};
	if (explicit) {
		for (const key of KIT_UPDATE_ENV_KEYS) source[key] = process.env[key];
	} else {
		for (const key of KIT_UPDATE_ENV_KEYS) source[key] = installed?.[key];
	}
	const enabled = source.OMP_KIT_UPDATE_ENABLED;
	const index = source.OMP_KIT_UPDATE_INDEX;
	const archive = source.OMP_KIT_UPDATE_ARCHIVE;
	const version = source.OMP_KIT_UPDATE_VERSION;
	const tag = source.OMP_KIT_UPDATE_SOURCE_TAG;
	const poll = source.OMP_KIT_UPDATE_POLL;
	const repo = source.OMP_KIT_UPDATE_REPO;
	// Only validated inputs persist: a bad slug never rides along with a good tuple.
	const clean = KIT_UPDATE_ENV_KEYS.every(key => !/[\r\n\0]/.test(source[key] ?? ""));
	const staticValid = enabled === "1" && !!index && !!archive && !!version && tag === `v${version}` &&
		/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(version) &&
		isAbsolute(index) && isAbsolute(archive) && resolve(index) === index && resolve(archive) === archive &&
		dirname(index) === dirname(archive) && clean;
	const pollValid = enabled === "1" && poll === "github" && !!repo && KIT_UPDATE_REPO_PATTERN.test(repo) && clean;
	if (!staticValid && !pollValid) {
		// Explicit settings are a caller bug and fail loudly; unusable installed
		// settings simply persist nothing, as a settings-free render always has.
		if (explicit) throw new Error("KIT_UPDATE_LOCAL_TUPLE_REQUIRED: enabled=1 plus POLL=github with REPO=owner/repo, or absolute same-directory index/archive, version and matching source tag, are required");
		return [];
	}
	const persisted: [string, string][] = [["OMP_KIT_UPDATE_ENABLED", "1"]];
	if (pollValid) persisted.push(["OMP_KIT_UPDATE_POLL", poll!], ["OMP_KIT_UPDATE_REPO", repo!]);
	if (staticValid) persisted.push(["OMP_KIT_UPDATE_INDEX", index!], ["OMP_KIT_UPDATE_ARCHIVE", archive!], ["OMP_KIT_UPDATE_VERSION", version!], ["OMP_KIT_UPDATE_SOURCE_TAG", tag!]);
	return persisted;
}

/** KITUPDENV1 AC2 (ompkit-botcn): doctor names the stripped-config state explicitly. A kit-update job that is
 * installed and loaded but carries neither poll nor static configuration fails every run with
 * KIT_UPDATE_JOB_CONFIG; the bare-shell reinstall that strips it is otherwise silent. */
function kitUpdateConfigCheck(env: Record<string, string>, active: boolean): ServiceCheck {
	const get = (key: string): string => unxml(env[key] ?? "");
	const repo = get("OMP_KIT_UPDATE_REPO");
	const pollConfigured = get("OMP_KIT_UPDATE_POLL") === "github" && repo !== "" && KIT_UPDATE_REPO_PATTERN.test(repo);
	const staticConfigured = get("OMP_KIT_UPDATE_INDEX") !== "" && get("OMP_KIT_UPDATE_ARCHIVE") !== ""
		&& get("OMP_KIT_UPDATE_VERSION") !== "" && get("OMP_KIT_UPDATE_SOURCE_TAG") !== "";
	if (!active) {
		return { id: "kit-update-config", status: "PASS", message: "Job is not installed and loaded; the config check applies to the loaded job", remediation: "None." };
	}
	if (pollConfigured || staticConfigured) {
		const shape = pollConfigured && staticConfigured ? "poll and static" : pollConfigured ? "poll" : "static";
		return { id: "kit-update-config", status: "PASS", message: `kit-update carries ${shape} configuration`, remediation: "None." };
	}
	return { id: "kit-update-config", status: "FAIL",
		message: "kit-update is installed and loaded with neither poll (OMP_KIT_UPDATE_POLL=github with OMP_KIT_UPDATE_REPO=owner/repo) nor static (OMP_KIT_UPDATE_INDEX, OMP_KIT_UPDATE_ARCHIVE, OMP_KIT_UPDATE_VERSION, OMP_KIT_UPDATE_SOURCE_TAG) configuration; every run refuses KIT_UPDATE_JOB_CONFIG",
		remediation: "Run omp-kit service install kit-update --apply --yes from a shell carrying the poll or static configuration." };
}

const CI_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** Persist the explicitly approved CI scope in the native service definition. A re-render from a shell without it keeps the
 * installed scope (the botcn class: a hand-set job variable survives an install), an explicit value replaces it, and an
 * unusable installed value persists nothing. */
export function ciPollerEnvironment(job: ServiceJobDef, installed: Record<string, string> | null = null): [string, string][] {
	if (job.name !== "ci-poller") return [];
	const explicit = process.env.OMP_KIT_CI_REPOS;
	const raw = explicit ?? installed?.OMP_KIT_CI_REPOS;
	if (raw === undefined) return [];
	const invalid = (message: string): [string, string][] => {
		if (explicit !== undefined) throw new Error(message);
		return [];
	};
	if (raw.length > 4096) return invalid("CI_REPOS_INVALID: OMP_KIT_CI_REPOS exceeds 4096 characters");
	const repos = [...new Set(raw.split(",").map(repo => repo.trim()).filter(Boolean))];
	if (repos.length === 0 || repos.some(repo => !CI_REPO_PATTERN.test(repo))) {
		return invalid("CI_REPOS_INVALID: OMP_KIT_CI_REPOS must contain comma-separated owner/repo values");
	}
	return [["OMP_KIT_CI_REPOS", repos.join(",")]];
}

/** The Agent Mail storage root the am-retain job prunes. Same keep-installed semantics as the probe target above: without it
 * in the installing shell the installed root stays; an explicit value replaces it, an empty string clears it. */
function amRetentionEnvironment(job: ServiceJobDef, installed: Record<string, string> | null): [string, string][] {
	if (job.name !== "am-retain") return [];
	const explicit = process.env.AGENT_MAIL_STORAGE_ROOT;
	let root: string | null;
	try {
		root = agentMailRetentionRoot(explicit ?? installed?.AGENT_MAIL_STORAGE_ROOT);
	} catch (error) {
		if (explicit !== undefined) throw error;
		return [];
	}
	return root === null ? [] : [["AGENT_MAIL_STORAGE_ROOT", root]];
}

export interface RenderedPlist { label: string; text: string; launcher: string; watchPath: string | null }

/** The configured program of an operator-configured job; rendering one without its config is a caller bug. */
function configuredProgram(job: ServiceJobDef): ServiceProgram | null {
	if (job.commandConfigKey === undefined) return null;
	if (job.program === undefined) throw new Error(`${jobCodePrefix(job.name)}_UNCONFIGURED: ${job.name} has no ${job.commandConfigKey} command to render`);
	if (job.name === "autocut" && job.program.argv.join(" ").includes("refs/remotes/origin/main") && /\barchive\b/.test(job.program.argv.join(" "))) throw new Error("AUTOCUT_LEGACY_ARCHIVE_MAIN: the autocut command still fetches mutable refs/remotes/origin/main through git archive; point it at the installed scripts/autocut-entry.sh");
	return job.program;
}

export function renderLaunchdPlist(home: string, job: ServiceJobDef, launcher: string, watchPath: string | null, opts?: { disabled?: boolean }): RenderedPlist {
	const program = configuredProgram(job);
	const programArguments = program !== null && job.lockedRun !== true ? program.argv : [launcher, "service", "run", job.name];
	const installed = readInstalledPlist(home, job.label);
	const installedUpdate = installed ? Object.fromEntries(Object.entries(plistEnvironment(installed.text)).map(([key, value]) => [key, unxml(value)])) : null;
	const disabled = opts?.disabled === true || job.installDisabled === true;
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
		"<plist version=\"1.0\">",
		"<dict>",
		...(disabled ? ["\t<key>Disabled</key>", "\t<true/>"] : []),
		"\t<key>Label</key>",
		`\t<string>${xml(job.label)}</string>`,
		"\t<key>ProgramArguments</key>",
		"\t<array>",
		...programArguments.map(argument => `\t\t<string>${xml(argument)}</string>`),
		"\t</array>",
		"\t<key>EnvironmentVariables</key>",
		"\t<dict>",
		`\t\t<key>HOME</key>`,
		`\t\t<string>${xml(home)}</string>`,
		"\t\t<key>XDG_STATE_HOME</key>",
		`\t\t<string>${xml(stateHome(home))}</string>`,
		"\t\t<key>TMPDIR</key>",
		`\t\t<string>${xml(serviceTmpDir(home))}</string>`,
		"\t\t<key>PATH</key>",
		`\t\t<string>${xml(servicePath(home))}</string>`,
		...ciPollerEnvironment(job, installedUpdate).flatMap(([key, value]) => [`\t\t<key>${key}</key>`, `\t\t<string>${xml(value)}</string>`]),
		...kitUpdateEnvironment(job, installedUpdate).flatMap(([key, value]) => [`\t\t<key>${key}</key>`, `\t\t<string>${xml(value)}</string>`]),
		...amRetentionEnvironment(job, installedUpdate).flatMap(([key, value]) => [`\t\t<key>${key}</key>`, `\t\t<string>${xml(value)}</string>`]),
		...loadWatchEnvironment(job, installedUpdate).flatMap(([key, value]) => [`\t\t<key>${key}</key>`, `\t\t<string>${xml(value)}</string>`]),
		"\t\t<key>OMP_KIT_JOB</key>",
		`\t\t<string>${xml(job.name)}</string>`,
		"\t</dict>",
		`\t<key>StandardOutPath</key>`,
		`\t<string>${xml(join(home, "Library", "Logs", "omp-kit", `${job.name}.out.log`))}</string>`,
		`\t<key>StandardErrorPath</key>`,
		`\t<string>${xml(join(home, "Library", "Logs", "omp-kit", `${job.name}.err.log`))}</string>`,
		...(job.kind === "daemon" && job.restart === "always"
			? ["\t<key>KeepAlive</key>", "\t<true/>", "\t<key>RunAtLoad</key>", "\t<true/>"]
			: job.kind === "daemon"
			? ["\t<key>KeepAlive</key>", "\t<dict>", "\t\t<key>SuccessfulExit</key>", "\t\t<false/>", "\t</dict>", "\t<key>RunAtLoad</key>", "\t<true/>"]
			: job.kind === "watch" && watchPath
			? ["\t<key>WatchPaths</key>", "\t<array>", `\t\t<string>${xml(watchPath)}</string>`, "\t</array>", "\t<key>RunAtLoad</key>", "\t<false/>"]
			: ["\t<key>StartInterval</key>", `\t<integer>${job.intervalSeconds}</integer>`, "\t<key>RunAtLoad</key>", job.runAtLoad ? "\t<true/>" : "\t<false/>"]),
		"\t<key>ThrottleInterval</key>",
		"\t<integer>60</integer>",
		"\t<key>ProcessType</key>",
		job.qos === "deadline" ? "\t<string>Standard</string>" : "\t<string>Background</string>",
		"\t<key>Nice</key>",
		"\t<integer>10</integer>",
		...(job.qos === "deadline" ? [] : ["\t<key>LowPriorityIO</key>", "\t<true/>"]),
		`\t<key>WorkingDirectory</key>`,
		`\t<string>${xml(program?.cwd ?? home)}</string>`,
		"</dict>",
		"</plist>",
		"",
	];
	return { label: job.label, text: lines.join("\n"), launcher, watchPath };
}

export interface RenderedSystemd { service: string; timer: string | null; path: string | null }

function systemdQuote(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
}

export function renderSystemdUnits(home: string, job: ServiceJobDef, launcher: string, watchPath: string | null): RenderedSystemd {
	const program = configuredProgram(job);
	const execStart = program !== null && job.lockedRun !== true ? program.argv.map(systemdQuote).join(" ") : `${launcher} service run ${job.name}`;
	const serviceFile = join(home, ".config", "systemd", "user", `omp-kit-${job.name}.service`);
	let installedService: string | null = null;
	try {
		if (statSync(serviceFile).isFile() && !isSymlink(serviceFile)) installedService = readText(serviceFile);
	} catch { /* absent installed unit renders from the environment alone */ }
	let installedUpdate: Record<string, string> | null = null;
	if (installedService !== null) {
		installedUpdate = {};
		const parsed = systemdEnvironment(installedService);
		for (const key of [...KIT_UPDATE_ENV_KEYS, ...LOAD_WATCH_ENV_KEYS, AM_RSS_CEILING_ENV_KEY, "AGENT_MAIL_STORAGE_ROOT", "OMP_KIT_CI_REPOS"]) {
			const raw = parsed[key];
			// systemdQuote writes $ as $$, but unquoteUnit only decodes $$$$: without this a kept $
			// doubles on every re-render. Kept-path only; contract checks keep their own decode.
			if (raw !== undefined) installedUpdate[key] = unquoteUnit(raw).replace(/\$\$/g, "$");
		}
	}
	const env = [
		`Environment=HOME=${systemdQuote(home)}`,
		`Environment=XDG_STATE_HOME=${systemdQuote(stateHome(home))}`,
		`Environment=PATH=${systemdQuote(servicePath(home))}`,
		`Environment=TMPDIR=${systemdQuote(serviceTmpDir(home))}`,
		...ciPollerEnvironment(job, installedUpdate).map(([key, value]) => `Environment=${key}=${systemdQuote(value)}`),
		...kitUpdateEnvironment(job, installedUpdate).map(([key, value]) => `Environment=${key}=${systemdQuote(value)}`),
		...amRetentionEnvironment(job, installedUpdate).map(([key, value]) => `Environment=${key}=${systemdQuote(value)}`),
		...loadWatchEnvironment(job, installedUpdate).map(([key, value]) => `Environment=${key}=${systemdQuote(value)}`),
		`Environment=OMP_KIT_JOB=${systemdQuote(job.name)}`,
	];
	const service = job.kind === "daemon" ? [
		"[Unit]",
		`Description=omp-kit ${job.name}`,
		"",
		"[Service]",
		"Type=simple",
		"TimeoutStartSec=600",
		`ExecStart=${execStart}`,
		...env,
		`WorkingDirectory=${program?.cwd ?? home}`,
		job.restart === "always" ? "Restart=always" : "Restart=on-failure",
		"RestartSec=60",
		"",
	].join("\n") : [
		"[Unit]",
		`Description=omp-kit ${job.name}`,
		"",
		"[Service]",
		"Type=oneshot",
		// Leave time for the locked runner to terminate the child and record the timeout.
		`TimeoutStartSec=${job.lockedRunCapMs === undefined ? 600 : Math.ceil(job.lockedRunCapMs / 1000) + 30}`,
		`ExecStart=${execStart}`,
		...env,
		`WorkingDirectory=${program?.cwd ?? home}`,
		"",
	].join("\n");
	if (job.kind === "watch" && watchPath) {
		return { service, timer: null,
			path: ["[Unit]", `Description=omp-kit ${job.name} trigger`, "", "[Path]", `PathChanged=${watchPath}`, "", "[Install]", "WantedBy=default.target", ""].join("\n") };
	}
	return { service, timer: null,
		path: null };
}

export function systemdTimer(job: ServiceJobDef): string {
	if (job.intervalSeconds <= 0) {
		return ["[Unit]", `Description=omp-kit ${job.name} schedule`, "", "[Timer]", "OnCalendar=daily", "Persistent=true", "RandomizedDelaySec=180", "", "[Install]", "WantedBy=default.target", ""].join("\n");
	}
	return ["[Unit]", `Description=omp-kit ${job.name} schedule`, "", "[Timer]",
		...(job.runAtLoad ? ["OnBootSec=0"] : []), `OnUnitActiveSec=${job.intervalSeconds}s`,
		"Persistent=true", "RandomizedDelaySec=180", "", "[Install]", "WantedBy=default.target", ""].join("\n");
}

export interface LaunchctlPrint {
	loaded: boolean | null;
	path: string | null;
	state: string | null;
	pid: number | null;
	runs: number | null;
	lastExit: number | null;
	query_ok?: boolean;
	query_error?: string | null;
}

export function parseLaunchctlPrint(stdout: string): LaunchctlPrint {
	const path = /^\s*path\s*=\s*(.+?)\s*$/m.exec(stdout)?.[1]?.trim() ?? null;
	const state = /^\s*state\s*=\s*(.+?)\s*$/m.exec(stdout)?.[1]?.trim() ?? null;
	const pid = /^\s*pid\s*=\s*(\d+)\s*$/m.exec(stdout);
	const runs = /^\s*runs\s*=\s*(\d+)\s*$/m.exec(stdout);
	const lastExit = /^\s*last exit code\s*=\s*(-?\d+)\s*$/m.exec(stdout);
	return { loaded: path !== null, path,
		state, pid: pid ? Number(pid[1]) : null, runs: runs ? Number(runs[1]) : null,
		lastExit: lastExit ? Number(lastExit[1]) : null, query_ok: true, query_error: null };
}

/** Unreadable overrides are unknown, never evidence that a label is enabled. */
export function parseLaunchctlDisabled(stdout: string): ReadonlySet<string> | null {
	const block = /^[ \t\r\n]*disabled services = \{[ \t]*(?:\r?\n([\s\S]*?))?[ \t]*\}\s*$/.exec(stdout);
	if (!block) return null;
	const body = block[1]?.trimEnd() ?? "";
	// launchd can print a literal newline inside a quoted foreign label.
	const row = /[ \t\r\n]*"([^"]+)"[ \t]*=>[ \t]*(disabled|true|enabled|false)[ \t]*(?:\r?\n|$)/y;
	const disabled = new Set<string>();
	const seen = new Set<string>();
	let cursor = 0;
	while (cursor < body.length) {
		row.lastIndex = cursor;
		const match = row.exec(body);
		if (!match || seen.has(match[1]!)) return null;
		const label = match[1]!;
		seen.add(label);
		if (match[2] === "disabled" || match[2] === "true") disabled.add(label);
		cursor = row.lastIndex;
	}
	return disabled;
}

function launchctlDisabled(run: ServiceRunner): ReadonlySet<string> | null {
	const result = run(["launchctl", "print-disabled", domain()]);
	return result.code === 0 ? parseLaunchctlDisabled(result.stdout) : null;
}

const RELEASE_WAKE_VERSION = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/;
const RELEASE_WAKE_SHA256 = /^[a-f0-9]{64}$/;

/** The opt-in publisher calls this only after public bytes, provenance and Gatekeeper pass.
 * A wake is a hint, not install authorization: the existing updater polls and verifies for itself. */
export function wakePublishedKitUpdate(input: {
	home: string; prefix: string; receiptPath: string; repo: string; version: string; source: string;
}, run: ServiceRunner = defaultRunner): string {
	if (!KIT_UPDATE_REPO_PATTERN.test(input.repo) || !RELEASE_WAKE_VERSION.test(input.version) ||
		!/^[a-f0-9]{40}$/.test(input.source)) return "UNVERIFIED_PUBLICATION";
	let digest: string;
	try {
		const stat = lstatSync(input.receiptPath);
		if (!stat.isFile() || stat.size > 65536) return "UNVERIFIED_PUBLICATION";
		const receipt = JSON.parse(readFileSync(input.receiptPath, "utf8"));
		digest = receipt.sha256?.[`omp-kit-v${input.version}-darwin-arm64-none.tar.gz`];
		if (receipt.schema_version !== 1 || receipt.phase !== "released" || receipt.installed !== false ||
			receipt.version !== input.version || receipt.source_sha !== input.source ||
			receipt.release_url !== `https://github.com/${input.repo}/releases/tag/v${input.version}` ||
			typeof receipt.attest_run_id !== "string" || !/^[1-9]\d*$/.test(receipt.attest_run_id) ||
			typeof digest !== "string" || !RELEASE_WAKE_SHA256.test(digest)) return "UNVERIFIED_PUBLICATION";
	} catch { return "UNVERIFIED_PUBLICATION"; }

	const label = KNOWN_JOBS["kit-update"]!.label;
	const installed = readInstalledPlist(input.home, label);
	if (installed === null) return "UPDATER_NOT_CONFIGURED";
	const env = plistEnvironment(installed.text);
	const setting = (key: string) => unxml(env[key] ?? "");
	const state = setting("XDG_STATE_HOME");
	if (setting("OMP_KIT_UPDATE_ENABLED") !== "1" || setting("OMP_KIT_UPDATE_POLL") !== "github" ||
		setting("OMP_KIT_UPDATE_REPO") !== input.repo || !isAbsolute(state) || resolve(state) !== state)
		return "UPDATER_NOT_CONFIGURED";
	const disabled = launchctlDisabled(run);
	if (disabled === null) return "UPDATER_STATE_UNVERIFIED";
	if (disabled.has(label)) return "UPDATER_DISABLED";
	const service = queryPrint(label, run);
	if (launchdLoaded(service) !== true || service.path !== installed.path) return "UPDATER_STATE_UNVERIFIED";
	if (service.pid !== null || service.state === "running") return "UPDATER_BUSY";

	const stateRoot = join(state, "omp-kit");
	if (inspectStateRoot(stateRoot)) return "WAKE_STATE_UNSAFE";
	mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
	const claim = acquireRunLock(stateRoot, "kit-update-publication");
	if (claim.status !== "ACQUIRED") return "WAKE_IN_PROGRESS";
	try {
		let live: RegExpExecArray | null;
		try {
			live = /^\.\.\/releases\/([^/]+)\/bin\/omp-kit$/.exec(readlinkSync(join(input.prefix, "bin", "omp-kit")));
		} catch { return "UPDATER_STATE_UNVERIFIED"; }
		if (!live || !RELEASE_WAKE_VERSION.test(live[1]!)) return "UPDATER_STATE_UNVERIFIED";
		if (Bun.semver.order(input.version, live[1]!) <= 0) return "CURRENT_OR_OLDER";

		const watermark = join(stateRoot, "kit-update-publication.json");
		if (existsSync(watermark)) {
			try {
				const stat = lstatSync(watermark);
				if (!stat.isFile() || stat.size > 1024) return "WAKE_STATE_UNSAFE";
				const previous = JSON.parse(readFileSync(watermark, "utf8"));
				if (previous.repo === input.repo) {
					if (typeof previous.version !== "string" || !RELEASE_WAKE_VERSION.test(previous.version)) return "WAKE_STATE_UNSAFE";
					const order = Bun.semver.order(input.version, previous.version);
					if (order < 0) return "CURRENT_OR_OLDER";
					if (order === 0) return previous.source === input.source && previous.digest === digest
						? "ALREADY_REQUESTED" : "PUBLICATION_IDENTITY_CONFLICT";
				}
			} catch { return "WAKE_STATE_UNSAFE"; }
		}
		// Record intent before asking launchd. If the process dies or the kick is refused, the timer still polls.
		atomicReplaceBytes(watermark, Buffer.from(JSON.stringify({ repo: input.repo, version: input.version, source: input.source, digest })),
			{ mode: 0o600, durability: "full" });
		return run(["launchctl", "kickstart", `${domain()}/${label}`]).code === 0 ? "WAKE_REQUESTED" : "WAKE_FAILED";
	} finally { claim.lock.release(); }
}

function serviceOutputText(result: ServiceRunResult): string {
	return `${result.stdout}\n${result.stderr}`;
}

/** Bootout/bootstrap verdicts where no loaded job exists (launchctl exit 113, or exit 3 "No such process"). */
function isAbsentService(result: ServiceRunResult): boolean {
	const text = serviceOutputText(result);
	return result.code !== 0 && (/Could not find service/i.test(text) || /No such process/i.test(text) || result.code === 113 || result.code === 3);
}

/** Launchd IPC failures (exit 5 "Input/output error") worth one bounded retry before giving up. */
function isTransientLaunchctl(result: ServiceRunResult): boolean {
	return result.code === 5 || /Input\/output error/i.test(serviceOutputText(result));
}

/** Bootstrap verdicts where the job is already loaded; the caller re-boots out and retries once. */
function isAlreadyLoaded(result: ServiceRunResult): boolean {
	const text = serviceOutputText(result);
	return /already loaded/i.test(text) || /Bootstrap failed: 5\b/.test(text);
}

function sleepMs(ms: number): void {
	if ("Bun" in globalThis && typeof globalThis.Bun === "object" && globalThis.Bun !== null &&
		"sleepSync" in globalThis.Bun && typeof globalThis.Bun.sleepSync === "function") {
		globalThis.Bun.sleepSync(ms);
		return;
	}
	const end = Date.now() + ms;
	while (Date.now() < end) { /* bounded CLI wait for launchd to settle */ }
}

export function defaultRunner(args: readonly string[]): ServiceRunResult {
	const child = Bun.spawnSync([...args], { stdout: "pipe", stderr: "pipe" });
	return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}


export function domain(): string {
	return `gui/${typeof process.getuid === "function" ? process.getuid() : 501}`;
}

function isSymlink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

export function executableFile(path: string): boolean {
	try {
		const stat = statSync(path);
		return stat.isFile() && (stat.mode & 0o111) !== 0;
	} catch {
		return false;
	}
}

function readText(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}
export function queryPrint(label: string, run: ServiceRunner = defaultRunner): LaunchctlPrint {
	const result = run(["launchctl", "print", `${domain()}/${label}`]);
	if (result.code !== 0) {
		return {
			loaded: null, path: null, state: null, pid: null, runs: null, lastExit: null,
			query_ok: false,
			query_error: result.code === 113 && /Could not find service|No such process/i.test(serviceOutputText(result))
				? "LAUNCHCTL_NOT_FOUND_LABEL" : `LAUNCHCTL_EXIT_${result.code}`,
		};
	}
	const parsed = parseLaunchctlPrint(result.stdout);
	if (parsed.path === null) {
		return { ...parsed, loaded: null, query_ok: false, query_error: "LAUNCHCTL_PARSE_FAILED" };
	}
	return parsed;
}

export function oversizedOwnLogs(home: string, job: ServiceJobDef): string[] {
	const big: string[] = [];
	for (const file of [`${job.name}.out.log`, `${job.name}.err.log`]) {
		try {
			if (statSync(join(home, "Library", "Logs", "omp-kit", file)).size > LOG_THRESHOLD_BYTES) big.push(join(home, "Library", "Logs", "omp-kit", file));
		} catch { /* absent logs are fine */ }
	}
	return big;
}

export interface InstalledPlist { path: string; text: string }

export function readInstalledPlist(home: string, label: string): InstalledPlist | null {
	const path = plistPath(home, label);
	try {
		if (!statSync(path).isFile() || isSymlink(path)) return null;
	} catch {
		return null;
	}
	const text = readText(path);
	return text === null ? null : { path, text };
}

export function normalizedPlistLines(text: string): string[] {
	return text.split(/\r?\n/).map(line => line.trim()).filter(line => line.length > 0 && !line.startsWith("<!--"));
}

export function plistDiff(expected: string, installed: string): string[] {
	const want = normalizedPlistLines(expected);
	const have = normalizedPlistLines(installed);
	return have.filter(line => !want.includes(line)).concat(want.filter(line => !have.includes(line)));
}

export interface DoctorInput {
	home: string; job: ServiceJobDef; launcher: string; watch: string | null;
	installed: InstalledPlist | null; print: LaunchctlPrint; rendered: string;
}

export function checkService(input: DoctorInput): ServiceCheck[] {
	const checks: ServiceCheck[] = [];
	const expectedPath = plistPath(input.home, input.job.label);
	if (!input.installed) {
		checks.push({ id: "plist-present", status: "FAIL", message: `No plist at ${expectedPath}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes.` });
	} else {
		checks.push({ id: "plist-present", status: "PASS", message: `Plist present at ${expectedPath}`, remediation: "None." });
	}
	if (!input.installed) {
		checks.push({ id: "plist-valid", status: "FAIL", message: "No plist to validate", remediation: `Run omp-kit service install ${input.job.name} --apply --yes.` });
	} else if (!input.installed.text.includes(`<string>${input.job.label}</string>`)) {
		checks.push({ id: "plist-valid", status: "FAIL", message: "Label does not match the filename stem", remediation: `Run omp-kit service install ${input.job.name} --apply --yes to rewrite it.` });
	} else {
		checks.push({ id: "plist-valid", status: "PASS", message: "Label matches the filename stem", remediation: "None." });
	}
	if (!input.installed) {
		checks.push({ id: "plist-matches-renderer", status: "FAIL", message: "No installed plist to compare", remediation: `Run omp-kit service install ${input.job.name} --apply --yes.` });
	} else {
		const diff = plistDiff(input.rendered, input.installed.text);
		checks.push(diff.length === 0
			? { id: "plist-matches-renderer", status: "PASS", message: "Installed plist matches the renderer", remediation: "None." }
			: { id: "plist-matches-renderer", status: "WARN", message: `Installed plist drifts by ${diff.length} normalized line(s): ${diff.slice(0, 3).join(" | ")}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to rewrite it with a backup.` });
	}
	const tmpdirEntry = input.installed?.text.match(/<key>TMPDIR<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
	const hasPrivateTmpdir = tmpdirEntry === xml(serviceTmpDir(input.home)) && serviceTmpIsSafe(input.home);
	checks.push(hasPrivateTmpdir
		? { id: "tmpdir-present", status: "PASS", message: `Installed plist uses private service TMPDIR ${serviceTmpDir(input.home)}`, remediation: "None." }
		: { id: "tmpdir-present", status: "FAIL", message: "Installed plist does not use the private service TMPDIR or its owner marker and permissions are unsafe", remediation: `Run omp-kit service install ${input.job.name} --apply --yes.` });
	if (!executableFile(input.launcher)) {
		checks.push({ id: "binary-resolves", status: "FAIL", message: `Launcher ${input.launcher} is missing or not executable`, remediation: "Reinstall the kit at the stable path, then reinstall the job." });
	} else {
		let versioned = false;
		try {
			const target = readlinkSync(input.launcher);
			versioned = /releases\/v|\/v\d+\.\d+/.test(target) || /releases\/v|\/v\d+\.\d+/.test(input.launcher);
		} catch {
			versioned = /releases\/v|\/v\d+\.\d+/.test(input.launcher);
		}
		checks.push(versioned
			? { id: "binary-resolves", status: "WARN", message: `Launcher resolves to a versioned path; upgrades may orphan the job`, remediation: "Point the stable launcher path at an unversioned binary, then reinstall the job." }
			: { id: "binary-resolves", status: "PASS", message: `Launcher ${input.launcher} exists and is executable`, remediation: "None." });
	}
	if (input.job.installDisabled === true) {
		// A disabled install is never loaded by the kit: not-loaded is the
		// declared state, and an operator enable is their own act, not drift.
		if (input.print.loaded && input.print.path !== expectedPath) {
			checks.push({ id: "loaded", status: "FAIL", message: `Loaded job points at ${input.print.path ?? "unknown"}, not ${expectedPath}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to re-point it.` });
		} else if (input.print.loaded) {
			checks.push({ id: "loaded", status: "PASS", message: `Loaded from ${expectedPath} (operator-enabled; the declaration stays Disabled)`, remediation: "None." });
		} else {
			checks.push({ id: "loaded", status: "PASS", message: "Not loaded: installed Disabled by declaration", remediation: "None." });
		}
	} else if (!input.print.loaded) {
		checks.push({ id: "loaded", status: "FAIL", message: `launchctl print cannot find ${input.job.label}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to bootstrap it.` });
	} else if (input.print.path !== expectedPath) {
		checks.push({ id: "loaded", status: "FAIL", message: `Loaded job points at ${input.print.path ?? "unknown"}, not ${expectedPath}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to re-point it.` });
	} else {
		checks.push({ id: "loaded", status: "PASS", message: `Loaded from ${expectedPath}`, remediation: "None." });
	}
	if (input.job.name === "kit-update") {
		checks.push(kitUpdateConfigCheck(
			Object.fromEntries(Object.entries(plistEnvironment(input.installed?.text ?? "")).map(([key, value]) => [key, unxml(value)])),
			input.installed !== null && input.print.loaded === true));
	}

	// CC14 (ompkit-fp72.120.16.18.2): a KeepAlive daemon running again after its previous instance died on SIGTERM
	// (143: launchctl kickstart -k, bootout, or a kill) was restarted, not failed; exiting 0 on SIGTERM instead would stop
	// KeepAlive {SuccessfulExit: false} from ever restarting it. SIGKILL (137), any other code, or a daemon that is not
	// running stays a warning.
	const restartedDaemon = input.job.kind === "daemon" && input.print.lastExit === 143
		&& input.print.state === "running" && input.print.pid !== null;
	// SVCSKIP1 (ompkit-h3pto.44): exit 4 is this kit's DEFERRED attempt (SKIPPED-OVERLAP holder pid).
	// It wrote nothing and failed nothing, so it is named as a skip; only a non-skip body failure warns.
	// The contract belongs to the kit's supervising launcher, so it covers only the jobs that run through it: a job
	// whose own program is rendered directly (program set, lockedRun unset - autocut is one) keeps its own exit
	// meanings, and scripts/autocut.sh documents 4 as "refused or failed". Treating that 4 as a skip would report a
	// failed release cut as OK.
	const directProgram = input.job.program !== undefined && input.job.lockedRun !== true;
	const deferredExit = input.print.lastExit === 4 && !restartedDaemon && !directProgram;
	if (deferredExit) {
		checks.push({ id: "last-exit", status: "PASS", message: `Last attempt deferred (exit 4: the job skipped this tick, e.g. an overlapping run) after ${input.print.runs ?? "?"} run(s); no mutation ran`, remediation: `No action: the schedule retries. Read omp-kit service logs ${input.job.name} --errors only if every attempt defers.` });
	} else if (input.print.lastExit !== null && input.print.lastExit !== 0 && !restartedDaemon) {
		checks.push({ id: "last-exit", status: "WARN", message: `Last exit code ${input.print.lastExit} after ${input.print.runs ?? "?"} run(s)`, remediation: `Run omp-kit service logs ${input.job.name} --errors to inspect the failure.` });
	} else if (restartedDaemon) {
		checks.push({ id: "last-exit", status: "PASS", message: `Previous instance ended on SIGTERM (exit 143) and the daemon is running again (pid ${input.print.pid}, run ${input.print.runs ?? "?"})`, remediation: "None." });
	} else {
		checks.push({ id: "last-exit", status: "PASS", message: `Last exit code ${input.print.lastExit ?? "unknown (never ran)"}`, remediation: "None." });
	}
	if (launchdCrashLooping(input.print)) {
		checks.push({ id: "crash-loop", status: "FAIL", message: `state = spawn scheduled with ${input.print.runs} runs: crash loop`, remediation: `Run omp-kit service logs ${input.job.name} --errors, fix the cause, then reinstall the job.` });
	} else {
		checks.push({ id: "crash-loop", status: "PASS", message: `No crash loop (${input.print.runs ?? 0} runs)`, remediation: "None." });
	}
	const dir = agentsDir(input.home);
	let duplicates: string[] = [];
	let staleSiblings: string[] = [];
	try {
		for (const name of readdirSync(dir)) {
			if (!name.endsWith(".plist") || name === `${input.job.label}.plist`) continue;
			const text = readText(join(dir, name));
			if (text !== null && text.includes(input.launcher) && text.includes(`<string>run</string>`) && text.includes(`<string>${input.job.name}</string>`)) duplicates.push(name);
		}
		for (const name of readdirSync(dir)) {
			if (name.startsWith(`${input.job.label}.`) && name !== `${input.job.label}.plist`) staleSiblings.push(name);
		}
	} catch { /* unreadable dir: no duplicate evidence */ }
	if (duplicates.length > 0 || staleSiblings.length > 0) {
		checks.push({ id: "duplicate-jobs", status: "FAIL", message: `Duplicates: ${duplicates.join(", ") || "none"}; stale siblings: ${staleSiblings.join(", ") || "none"}. omp-kit never removes foreign labels.`, remediation: "Unload and remove the duplicate with its owning tool, keeping one label per job." });
	} else {
		checks.push({ id: "duplicate-jobs", status: "PASS", message: "No duplicate labels or stale siblings", remediation: "None." });
	}
	const logs = join(input.home, "Library", "Logs", "omp-kit");
	let logMessage = "Log directory is missing";
	let logStatus: ServiceCheckStatus = "WARN";
	try {
		const stat = statSync(logs);
		if (stat.isDirectory() && (stat.mode & 0o777 & 0o022) === 0) {
			const sizes: string[] = [];
			for (const file of [`${input.job.name}.out.log`, `${input.job.name}.err.log`]) {
				try {
					sizes.push(`${file}=${statSync(join(logs, file)).size}B`);
				} catch {
					sizes.push(`${file}=absent`);
				}
			}
			const big = sizes.some(entry => {
				const bytes = Number(entry.split("=")[1]?.replace("B", ""));
				return Number.isFinite(bytes) && bytes > LOG_THRESHOLD_BYTES;
			});
			logStatus = "PASS";
			logMessage = `Log dir private (${(stat.mode & 0o777).toString(8)}); ${sizes.join(", ")}`;
			if (big) {
				logStatus = "WARN";
				logMessage += `; over ${LOG_THRESHOLD_BYTES}B: rotate omp-kit-owned logs`;
			}
		} else {
			logMessage = "Log directory is group/other-accessible or missing";
		}
	} catch {
		logMessage = "Log directory is missing";
	}
	checks.push({ id: "log-dir-logs", status: logStatus, message: logMessage, remediation: logStatus === "PASS" ? "None." : `Run omp-kit service install ${input.job.name} --apply --yes to create it, or rotate the large log.` });
	if (input.job.kind === "watch") {
		if (!input.watch) {
			checks.push({ id: "trigger-target-exists", status: "FAIL", message: "Watch target is unknown (OMP package not resolvable)", remediation: "Install OMP, then reinstall the job." });
		} else if (!existsSync(input.watch)) {
			checks.push({ id: "trigger-target-exists", status: "FAIL", message: `Watch target ${input.watch} is missing; the job is silently dead`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to re-point it.` });
		} else {
			checks.push({ id: "trigger-target-exists", status: "PASS", message: `Watch target ${input.watch} exists`, remediation: "None." });
		}
	}
	try {
		const daemon = join("/", "Library", "LaunchDaemons", `${input.job.label}.plist`);
		if (existsSync(daemon)) {
			checks.push({ id: "scope-sanity", status: "FAIL", message: `Same label installed system-wide at ${daemon}; user scope only`, remediation: "Remove the system copy with its installer; this command reports only." });
		} else {
			checks.push({ id: "scope-sanity", status: "PASS", message: "User scope only", remediation: "None." });
		}
	} catch {
		checks.push({ id: "scope-sanity", status: "PASS", message: "User scope only", remediation: "None." });
	}
	// SVC1 contract checks over the installed (or freshly rendered) definition.
	checks.push(...checkPlistContract(input.job.name, input.installed?.text ?? input.rendered, input.job.restart ?? "on-failure", input.job.qos ?? "background"));
	return checks;
}
export interface LinuxUnitInput {
	home: string; job: ServiceJobDef; launcher: string; unit: string; timer: string | null; pathUnit: string | null;
	renderedService: string; enabled: boolean; active: boolean; fragmentPath: string | null;
}

export function checkServiceLinux(input: LinuxUnitInput): ServiceCheck[] {
	const checks: ServiceCheck[] = [];
	const dir = join(input.home, ".config", "systemd", "user");
	const serviceFile = join(dir, `omp-kit-${input.job.name}.service`);
	let installed: string | null = null;
	try {
		if (statSync(serviceFile).isFile() && !isSymlink(serviceFile)) installed = readText(serviceFile);
	} catch { /* absent */ }
	if (installed === null) {
		checks.push({ id: "unit-present", status: "FAIL", message: `No unit at ${serviceFile}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes.` });
	} else {
		checks.push({ id: "unit-present", status: "PASS", message: `Unit present at ${serviceFile}`, remediation: "None." });
	}
	if (installed === null) {
		checks.push({ id: "unit-matches-renderer", status: "FAIL", message: "No installed unit to compare", remediation: `Run omp-kit service install ${input.job.name} --apply --yes.` });
	} else {
		const diff = plistDiff(input.renderedService, installed);
		checks.push(diff.length === 0
			? { id: "unit-matches-renderer", status: "PASS", message: "Installed unit matches the renderer", remediation: "None." }
			: { id: "unit-matches-renderer", status: "WARN", message: `Installed unit drifts by ${diff.length} normalized line(s)`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to rewrite it with a backup.` });
	}
	const tmpdirEntry = installed?.match(/^Environment=TMPDIR="([^"]+)"$/m)?.[1];
	const hasPrivateTmpdir = tmpdirEntry === systemdQuote(serviceTmpDir(input.home)).slice(1, -1) && serviceTmpIsSafe(input.home);
	checks.push(hasPrivateTmpdir
		? { id: "tmpdir-present", status: "PASS", message: `Installed unit uses private service TMPDIR ${serviceTmpDir(input.home)}`, remediation: "None." }
		: { id: "tmpdir-present", status: "FAIL", message: "Installed unit does not use the private service TMPDIR or its owner marker and permissions are unsafe", remediation: `Run omp-kit service install ${input.job.name} --apply --yes.` });
	if (!executableFile(input.launcher)) {
		checks.push({ id: "binary-resolves", status: "FAIL", message: `Launcher ${input.launcher} is missing or not executable`, remediation: "Reinstall the kit at the stable path, then reinstall the job." });
	} else {
		checks.push({ id: "binary-resolves", status: "PASS", message: `Launcher ${input.launcher} exists and is executable`, remediation: "None." });
	}
	if (input.job.installDisabled === true) {
		// A disabled install is never enabled by the kit: neither-enabled-nor-active
		// is the declared state, and an operator enable is their own act, not drift.
		if ((input.enabled || input.active) && input.fragmentPath !== null && input.fragmentPath !== serviceFile) {
			checks.push({ id: "loaded", status: "FAIL", message: `Loaded unit is ${input.fragmentPath}, not ${serviceFile}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to re-point it.` });
		} else if (input.enabled || input.active) {
			checks.push({ id: "loaded", status: "PASS", message: `${input.unit} enabled=${input.enabled} active=${input.active} (operator-enabled; the declaration stays disabled)`, remediation: "None." });
		} else {
			checks.push({ id: "loaded", status: "PASS", message: `${input.unit} neither enabled nor active: installed disabled by declaration`, remediation: "None." });
		}
	} else if (!input.enabled && !input.active) {
		checks.push({ id: "loaded", status: "FAIL", message: `${input.unit} is neither enabled nor active`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to enable it.` });
	} else if (input.fragmentPath !== null && input.fragmentPath !== serviceFile) {
		checks.push({ id: "loaded", status: "FAIL", message: `Loaded unit is ${input.fragmentPath}, not ${serviceFile}`, remediation: `Run omp-kit service install ${input.job.name} --apply --yes to re-point it.` });
	} else {
		checks.push({ id: "loaded", status: "PASS", message: `${input.unit} enabled=${input.enabled} active=${input.active}`, remediation: "None." });
	}
	if (input.job.name === "kit-update") {
		checks.push(kitUpdateConfigCheck(
			Object.fromEntries(Object.entries(systemdEnvironment(installed ?? "")).map(([key, value]) => [key, unquoteUnit(value).replace(/\$\$/g, "$")])),
			installed !== null && (input.enabled || input.active)));
	}

	checks.push({ id: "logs", status: "PASS", message: "Output goes to the journal; use omp-kit service logs (journalctl) to inspect", remediation: "None." });
	// SVC1 contract checks over the installed (or freshly rendered) unit.
	checks.push(...checkSystemdContract(input.job.name, installed ?? input.renderedService, input.job.restart ?? "on-failure"));
	return checks;
}
export interface SystemdState { enabled: boolean; active: boolean; fragmentPath: string | null }

export function systemctlState(job: ServiceJobDef, run: ServiceRunner): SystemdState {
	// Daemons have no timer/path trigger: the service unit itself is enabled.
	const trigger = job.kind === "daemon" ? `omp-kit-${job.name}.service` : `omp-kit-${job.name}.${job.kind === "watch" ? "path" : "timer"}`;
	const enabled = run(["systemctl", "--user", "is-enabled", trigger]);
	const active = run(["systemctl", "--user", "is-active", trigger]);
	const show = run(["systemctl", "--user", "show", `omp-kit-${job.name}.service`, "-p", "FragmentPath", "--value"]);
	const fragment = show.code === 0 && show.stdout.trim() ? show.stdout.trim() : null;
	return { enabled: enabled.code === 0, active: active.code === 0, fragmentPath: fragment };
}

/** Explicitly retired kit-owned lifecycle definitions; never offered for installation. */
export const RETIRED_JOBS = ["loop-sentinel"] as const;

/** Reconcile installed definitions before an installation's unchanged-byte fast path.
 * No definition under this HOME means there is no installed copy to migrate.
 * Never take over a label loaded from another HOME. */
export function reconcileRetiredServices(home: string, platform: "darwin" | "linux", run: ServiceRunner): LifecycleResult {
	let changed = false;
	for (const name of RETIRED_JOBS) {
		const job: ServiceJobDef = { name, label: serviceLabel(name), kind: "daemon", intervalSeconds: 0 };
		const file = platform === "darwin" ? plistPath(home, job.label) : join(home, ".config/systemd/user", `omp-kit-${name}.service`);
		if (!existsSync(file)) continue;
		if (platform === "darwin") {
			const target = `${domain()}/${job.label}`;
			const before = run(["launchctl", "print", target]);
			const loaded = parseLaunchctlPrint(before.stdout);
			if (before.code === 0 && loaded.path !== file) return { ok: false, changed, backup: null, detail: `Retired label ${job.label} is loaded from ${loaded.path ?? "an unknown path"}, not ${file}.`, error: "LABEL_LOADED_ELSEWHERE" };
			if (before.code !== 0 && !isAbsentService(before)) return { ok: false, changed, backup: null, detail: `Cannot inspect retired ${job.label}: ${before.stderr}`, error: "RETIRED_JOB_QUERY_FAILED" };
			const stopped = run(["launchctl", "bootout", target]);
			if (stopped.code !== 0 && !isAbsentService(stopped)) return { ok: false, changed, backup: null, detail: `Cannot unload retired ${job.label}: ${stopped.stderr}`, error: "RETIRED_JOB_STOP_FAILED" };
			if (!isAbsentService(run(["launchctl", "print", target]))) return { ok: false, changed, backup: null, detail: `Retired ${job.label} remains loaded after bootout.`, error: "RETIRED_JOB_STILL_LOADED" };
			archiveUninstalledPlist(home, job, false);
		} else {
			const loaded = systemctlState(job, run);
			if (loaded.fragmentPath !== null && loaded.fragmentPath !== file) return { ok: false, changed, backup: null, detail: `Retired unit is loaded from ${loaded.fragmentPath}, not ${file}.`, error: "LABEL_LOADED_ELSEWHERE" };
			run(["systemctl", "--user", "disable", "--now", `omp-kit-${name}.service`]);
			run(["systemctl", "--user", "stop", `omp-kit-${name}.service`]);
			const after = systemctlState(job, run);
			if (after.active || after.enabled) return { ok: false, changed, backup: null, detail: `Retired omp-kit-${name}.service remains active or enabled.`, error: "RETIRED_JOB_STILL_LOADED" };
			uninstallSystemd(home, job, run);
		}
		changed = true;
	}
	return { ok: true, changed, backup: null, detail: changed ? "Retired service definitions unloaded and moved to backup." : "No retired definitions installed." };
}

export function installSystemd(home: string, job: ServiceJobDef, units: RenderedSystemd, run: ServiceRunner, replace = false): LifecycleResult {
	const dir = join(home, ".config", "systemd", "user");
	const serviceFile = join(dir, `omp-kit-${job.name}.service`);
	// Daemons have no timer/path trigger: the service unit itself is enabled
	// and restarted. renderSystemdUnits returns timer/path null for daemons.
	const isDaemon = job.kind === "daemon";
	const triggerFile = units.path ? join(dir, `omp-kit-${job.name}.path`) : join(dir, `omp-kit-${job.name}.timer`);
	const triggerUnit = isDaemon ? `omp-kit-${job.name}.service` : (units.path ? `omp-kit-${job.name}.path` : `omp-kit-${job.name}.timer`);
	const have = readText(serviceFile);
	const loaded = systemctlState(job, run);
	if (loaded.fragmentPath !== null && loaded.fragmentPath !== serviceFile && !replace) {
		// Same shared-domain hazard as launchd: systemctl --user is per user, not per HOME.
		return { ok: false, changed: false, backup: null,
			detail: `Unit omp-kit-${job.name}.service is already enabled from ${loaded.fragmentPath}, not ${serviceFile}. Re-run with --replace to take it over (a backup is kept).`,
			error: "LABEL_LOADED_ELSEWHERE" };
	}
	const retired = reconcileRetiredServices(home, "linux", run);
	if (!retired.ok) return retired;
	try {
		ensureServiceTmp(home);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return { ok: false, changed: false, backup: null, detail: `Cannot prepare private service TMPDIR: ${detail}`, error: "TMPDIR_SETUP_FAILED" };
	}
	if (have !== null && have === units.service && loaded.enabled && loaded.fragmentPath === serviceFile) {
		return { ok: true, changed: false, backup: null, detail: "Identical bytes and enabled; no-op." };
	}
	mkdirSync(dir, { recursive: true, mode: 0o755 });
	const triggerText = units.path ?? systemdTimer(job);
	let backup: string | null = null;
	const pairs: (readonly [string, string])[] = isDaemon
		? [[serviceFile, units.service]]
		: [[serviceFile, units.service], [triggerFile, triggerText]];
	for (const [dest, text] of pairs) {
		const have = readText(dest);
		if (have !== null && have !== text) {
			if (!backup) {
				backup = join(backupDir(home), `${job.name}.${new Date().toISOString().replace(/[:.]/g, "-")}.unit`);
				mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
				mkdirSync(backup, { recursive: true, mode: 0o700 });
			}
			writeFileSync(join(backup, dest.split("/").at(-1) ?? "unit"), have, { mode: 0o600 });
		}
	}
	const stamp = (text: string, dest: string): void => {
		const temp = `${dest}.${process.pid}.tmp`;
		writeFileSync(temp, text, { mode: 0o644 });
		renameSync(temp, dest);
	};
	stamp(units.service, serviceFile);
	if (!isDaemon) stamp(triggerText, triggerFile);
	const reload = run(["systemctl", "--user", "daemon-reload"]);
	if (reload.code !== 0) return { ok: false, changed: true, backup, detail: `daemon-reload failed: ${reload.stderr.trim() || reload.stdout.trim()}` };
	const enable = run(["systemctl", "--user", "enable", triggerUnit]);
	if (enable.code !== 0) return { ok: false, changed: true, backup, detail: `enable failed: ${enable.stderr.trim() || enable.stdout.trim()}` };
	const restart = run(["systemctl", "--user", "restart", triggerUnit]);
	if (restart.code !== 0) return { ok: false, changed: true, backup, detail: `restart failed: ${restart.stderr.trim() || restart.stdout.trim()}` };
	const state = systemctlState(job, run);
	if (!state.enabled) return { ok: false, changed: true, backup, detail: "enable did not stick." };
	return { ok: true, changed: true, backup, detail: backup ? `Replaced with backup at ${backup}.` : "Installed and enabled." };
}

/**
 * Linux half of an installDisabled job: write the unit files and reload, then
 * disable (never enable or start). A failure keeps the backup, like the
 * enabled path.
 */
export function installSystemdDisabled(home: string, job: ServiceJobDef, units: RenderedSystemd, run: ServiceRunner, replace = false): LifecycleResult {
	const dir = join(home, ".config", "systemd", "user");
	const serviceFile = join(dir, `omp-kit-${job.name}.service`);
	const isDaemon = job.kind === "daemon";
	const triggerFile = units.path ? join(dir, `omp-kit-${job.name}.path`) : join(dir, `omp-kit-${job.name}.timer`);
	const triggerUnit = isDaemon ? `omp-kit-${job.name}.service` : (units.path ? `omp-kit-${job.name}.path` : `omp-kit-${job.name}.timer`);
	const have = readText(serviceFile);
	const loaded = systemctlState(job, run);
	if (loaded.fragmentPath !== null && loaded.fragmentPath !== serviceFile && !replace) {
		return { ok: false, changed: false, backup: null,
			detail: `Unit omp-kit-${job.name}.service is already enabled from ${loaded.fragmentPath}, not ${serviceFile}. Re-run with --replace to take it over (a backup is kept).`,
			error: "LABEL_LOADED_ELSEWHERE" };
	}
	if (have !== null && have === units.service && !loaded.enabled && !loaded.active) {
		return { ok: true, changed: false, backup: null, detail: "Identical unit bytes and already disabled; no-op." };
	}
	const retired = reconcileRetiredServices(home, "linux", run);
	if (!retired.ok) return retired;
	try {
		ensureServiceTmp(home);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return { ok: false, changed: false, backup: null, detail: `Cannot prepare private service TMPDIR: ${detail}`, error: "TMPDIR_SETUP_FAILED" };
	}
	mkdirSync(dir, { recursive: true, mode: 0o755 });
	const triggerText = units.path ?? systemdTimer(job);
	let backup: string | null = null;
	const pairs: (readonly [string, string])[] = isDaemon
		? [[serviceFile, units.service]]
		: [[serviceFile, units.service], [triggerFile, triggerText]];
	for (const [dest, text] of pairs) {
		const prev = readText(dest);
		if (prev !== null && prev !== text) {
			if (!backup) {
				backup = join(backupDir(home), `${job.name}.${new Date().toISOString().replace(/[:.]/g, "-")}.unit`);
				mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
				mkdirSync(backup, { recursive: true, mode: 0o700 });
			}
			writeFileSync(join(backup, dest.split("/").at(-1) ?? "unit"), prev, { mode: 0o600 });
		}
	}
	const stamp = (text: string, dest: string): void => {
		const temp = `${dest}.${process.pid}.tmp`;
		writeFileSync(temp, text, { mode: 0o644 });
		renameSync(temp, dest);
	};
	stamp(units.service, serviceFile);
	if (!isDaemon) stamp(triggerText, triggerFile);
	const reload = run(["systemctl", "--user", "daemon-reload"]);
	if (reload.code !== 0) return { ok: false, changed: true, backup, detail: `daemon-reload failed: ${reload.stderr.trim() || reload.stdout.trim()}`, error: "DAEMON_RELOAD_FAILED" };
	const disable = run(["systemctl", "--user", "disable", "--now", triggerUnit]);
	if (disable.code !== 0) return { ok: false, changed: true, backup, detail: `disable failed: ${disable.stderr.trim() || disable.stdout.trim()}`, error: "DISABLE_FAILED" };
	const state = systemctlState(job, run);
	if (state.enabled || state.active) return { ok: false, changed: true, backup, detail: "disable did not stick.", error: "DISABLE_UNVERIFIED" };
	return { ok: true, changed: true, backup, detail: backup ? `Replaced with backup at ${backup}; installed disabled, never enabled.` : "Installed disabled; never enabled or started." };
}

export function uninstallSystemd(home: string, job: ServiceJobDef, run: ServiceRunner): LifecycleResult & { alreadyAbsent: boolean } {
	const dir = join(home, ".config", "systemd", "user");
	const files = [join(dir, `omp-kit-${job.name}.service`), join(dir, `omp-kit-${job.name}.path`), join(dir, `omp-kit-${job.name}.timer`)].filter(path => existsSync(path));
	run(["systemctl", "--user", "disable", "--now", `omp-kit-${job.name}.path`]);
	run(["systemctl", "--user", "disable", "--now", `omp-kit-${job.name}.timer`]);
	if (job.kind === "daemon") run(["systemctl", "--user", "disable", "--now", `omp-kit-${job.name}.service`]);
	run(["systemctl", "--user", "stop", `omp-kit-${job.name}.service`]);
	if (files.length === 0) {
		return { ok: true, changed: false, backup: null, alreadyAbsent: true, detail: "Already absent." };
	}
	const backup = join(backupDir(home), `${job.name}.${new Date().toISOString().replace(/[:.]/g, "-")}.unit`);
	mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
	mkdirSync(backup, { recursive: true, mode: 0o700 });
	for (const file of files) renameSync(file, join(backup, file.split("/").at(-1) ?? "unit"));
	run(["systemctl", "--user", "daemon-reload"]);
	return { ok: true, changed: true, backup, alreadyAbsent: false, detail: `Moved ${files.length} unit file(s) to ${backup}.` };
}


export interface InstallPlan { label: string; plist: string; diff: string[]; backup: string | null; alreadyInstalled: boolean }

export function planInstall(home: string, job: ServiceJobDef, launcher: string, watchPath: string | null, installed: InstalledPlist | null): InstallPlan {
	const rendered = renderLaunchdPlist(home, job, launcher, watchPath);
	if (installed && installed.text === rendered.text) {
		return { label: job.label, plist: rendered.text, diff: [], backup: null, alreadyInstalled: true };
	}
	return { label: job.label, plist: rendered.text,
		diff: installed ? plistDiff(rendered.text, installed.text) : [],
		backup: installed ? join(backupDir(home), `${job.label}.${new Date().toISOString().replace(/[:.]/g, "-")}.plist`) : null,
		alreadyInstalled: false };
}

export interface LifecycleResult { ok: boolean; changed: boolean; backup: string | null; detail: string; error?: string; skipped?: "disabled" }

export function ensureLogDir(home: string, jobName: string): void {
	const dir = join(home, "Library", "Logs", "omp-kit");
	mkdirSync(dir, { recursive: true, mode: 0o750 });
	chmodSync(dir, 0o750);
	for (const file of [`${jobName}.out.log`, `${jobName}.err.log`]) {
		const path = join(dir, file);
		if (!existsSync(path)) writeFileSync(path, "", { mode: 0o600 });
	}
}

export function installService(home: string, job: ServiceJobDef, launcher: string, watchPath: string | null,
	installed: InstalledPlist | null, print: LaunchctlPrint, run: ServiceRunner, replace = false, preserveDisabled = false, forceReload = false): LifecycleResult {
	const dest = plistPath(home, job.label);
	const loaded = launchdLoaded(print);
	if (loaded && print.path !== dest && !replace) {
		// An isolated HOME does not isolate the per-uid launchd domain: replacing a label
		// loaded from anywhere else would silently take over (or shadow) a foreign job.
		return { ok: false, changed: false, backup: null, detail: `Label ${job.label} is already loaded from ${print.path ?? "an unknown plist"}, not ${dest}. Re-run with --replace to take it over (a backup is kept).`, error: "LABEL_LOADED_ELSEWHERE" };
	}
	if (loaded === null) return { ok: false, changed: false, backup: null,
		detail: `Cannot inspect registration for ${job.label}.`, error: "SERVICE_QUERY_FAILED" };
	const needsOverrides = preserveDisabled || !loaded || installed === null;
	const overrides = needsOverrides ? launchctlDisabled(run) : null;
	if (needsOverrides && overrides === null) return { ok: false, changed: false, backup: null,
		detail: "Cannot read launchd disabled state; no service was changed.", error: "SERVICE_DISABLED_STATE_UNREADABLE" };
	const disabled = overrides?.has(job.label) === true;
	if (disabled && preserveDisabled) return { ok: true, changed: false, backup: null,
		detail: "Disabled by launchd; left untouched.", skipped: "disabled" };
	const retired = reconcileRetiredServices(home, "darwin", run);
	if (!retired.ok) return retired;
	try {
		ensureServiceTmp(home);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return { ok: false, changed: false, backup: null, detail: `Cannot prepare private service TMPDIR: ${detail}`, error: "TMPDIR_SETUP_FAILED" };
	}
	const plan = planInstall(home, job, launcher, watchPath, installed);
	if (plan.alreadyInstalled && loaded && print.path === dest && !forceReload) {
		return { ok: true, changed: false, backup: null, detail: "Identical bytes and loaded; no-op." };
	}
	if (plan.backup && installed) {
		mkdirSync(dirname(plan.backup), { recursive: true, mode: 0o700 });
		writeFileSync(plan.backup, installed.text, { mode: 0o600 });
	}
	// Unload before replacing bytes so launchd never runs a half-replaced
	// definition. bootout takes a single domain/label target; separate domain
	// and label arguments fail with exit 5.
	const target = `${domain()}/${job.label}`;
	let enableAttempted = false;
	const restoreRegistration = (): string => {
		// A saved plist is not a previously loaded service. Restoring bytes
		// after a failed install must not bootstrap a previously unloaded job.
		if (!loaded) {
			const unloaded = launchdLoaded(queryPrint(job.label, run)) === false;
			return `; previous unloaded state ${unloaded ? "confirmed" : "not verified"}; no reload attempted.`;
		}
		waitUnloaded();
		const restored = run(["launchctl", "bootstrap", domain(), dest]);
		const verified = run(["launchctl", "print", target]);
		if (verified.code === 0 && parseLaunchctlPrint(verified.stdout).path === dest) return " and reloaded it";
		const detail = verified.stderr.trim() || verified.stdout.trim() || restored.stderr.trim() || restored.stdout.trim();
		return ` and reload not verified${detail ? `: ${detail.slice(0, 200)}` : ""}`;
	};
	// INSTALLROLLBACK1 (ompkit-fp72.120.16.84): restore the prior plist and
	// verify actual registration before saying it was reloaded.
	const rollBack = (why: string): LifecycleResult => {
		if (enableAttempted) {
			const restored = run(["launchctl", "disable", target]);
			const stopped = run(["launchctl", "bootout", target]);
			const stillDisabled = restored.code === 0 && launchctlDisabled(run)?.has(job.label) === true;
			const unloaded = (stopped.code === 0 || isAbsentService(stopped)) && confirmUnloaded(job.label, run);
			if (installed) writeFileSync(dest, installed.text, { mode: 0o644 });
			else if (existsSync(dest)) unlinkSync(dest);
			return { ok: false, changed: true, backup: plan.backup, detail: `${why}; previous disabled state ${
				unloaded && stillDisabled ? "restored" : "not verified"
			}.` };
		}
		if (!installed) return { ok: false, changed: true, backup: plan.backup, detail: why };
		writeFileSync(dest, installed.text, { mode: 0o644 });
		return { ok: false, changed: true, backup: plan.backup,
			detail: `INSTALL_ROLLED_BACK: ${why}; restored the previous plist${plan.backup ? ` (backup ${plan.backup})` : ""}${restoreRegistration()}` };
	};
	// A bootout returns before launchd has removed the label; bootstrapping in that window fails with exit 5.
	// Bounded at 2 s (8 polls of 250 ms); the wait ends as soon as the label reads absent.
	const waitUnloaded = (): void => {
		for (let attempt = 0; attempt < 8; attempt++) {
			if (isAbsentService(run(["launchctl", "print", `${domain()}/${job.label}`]))) return;
			sleepMs(250);
		}
	};
	let out = run(["launchctl", "bootout", target]);
	for (let attempt = 0; isTransientLaunchctl(out) && attempt < 2; attempt++) {
		sleepMs(1000);
		out = run(["launchctl", "bootout", target]);
	}
	const bootoutAbsent = isAbsentService(out);
	if (!bootoutAbsent && out.code !== 0) {
		return { ok: false, changed: true, backup: plan.backup, detail: `bootout failed: ${out.stderr.trim() || out.stdout.trim()}` };
	}
	mkdirSync(dirname(dest), { recursive: true });
	const temp = `${dest}.${process.pid}.tmp`;
	writeFileSync(temp, plan.plist, { mode: 0o600 });
	const lint = run(["plutil", "-lint", temp]);
	if (lint.code !== 0) {
		return rollBack(`plutil -lint refused the rendered plist: ${lint.stderr.trim() || lint.stdout.trim()}`);
	}
	renameSync(temp, dest);
	chmodSync(dest, 0o644);
	if (disabled) {
		enableAttempted = true;
		const enable = run(["launchctl", "enable", target]);
		if (enable.code !== 0 || launchctlDisabled(run)?.has(job.label) !== false) {
			return rollBack(`launchctl enable did not verify: ${enable.stderr.trim() || enable.stdout.trim()}`);
		}
	}
	const bootOne = run(["launchctl", "bootstrap", domain(), dest]);
	let boot = bootOne;
	if (boot.code !== 0 && !isAlreadyLoaded(boot)) {
		for (let attempt = 0; isTransientLaunchctl(boot) && attempt < 2; attempt++) {
			sleepMs(1000);
			boot = run(["launchctl", "bootstrap", domain(), dest]);
		}
	}
	if (boot.code !== 0 && !isAlreadyLoaded(boot)) {
		return rollBack(`bootstrap failed: ${boot.stdout.trim() || boot.stderr.trim()}`);
	}
	if (boot.code !== 0) {
		const redoBootout = run(["launchctl", "bootout", target]);
		if (redoBootout.code !== 0 && !isAbsentService(redoBootout) && !isTransientLaunchctl(redoBootout)) {
			return rollBack(`bootstrap retry bootout failed: ${redoBootout.stderr.trim() || redoBootout.stdout.trim()}`);
		}
		waitUnloaded();
		const retry = run(["launchctl", "bootstrap", domain(), dest]);
		if (retry.code !== 0) {
			return rollBack(`bootstrap retry failed: ${retry.stdout.trim() || retry.stderr.trim()}`);
		}
	}
	const verify = run(["launchctl", "print", `${domain()}/${job.label}`]);
	const parsed = parseLaunchctlPrint(verify.stdout);
	if (verify.code !== 0 || !parsed.loaded || parsed.path !== dest) {
		if (enableAttempted) return rollBack(`verify print failed for ${job.label}`);
		return { ok: false, changed: true, backup: plan.backup, detail: `verify print failed or points elsewhere: ${verify.stdout.trim().slice(0, 200) || verify.stderr.trim().slice(0, 200)}` };
	}
	return { ok: true, changed: true, backup: plan.backup, detail: plan.backup ? `Replaced with backup at ${plan.backup}.` : "Installed and verified." };
}

/**
 * Install a job Disabled and leave it that way: write the Disabled plist,
 * run `launchctl disable`, and never `launchctl bootstrap` or `launchctl
 * enable`. Enable stays a separate operator act. Unlike installService this
 * path never loads the job, so there is no bootstrap to roll back; a failed
 * disable restores the previous plist bytes.
 */
export function installServiceDisabled(home: string, job: ServiceJobDef, launcher: string, watchPath: string | null,
	installed: InstalledPlist | null, print: LaunchctlPrint, run: ServiceRunner, replace = false): LifecycleResult {
	const dest = plistPath(home, job.label);
	const loaded = launchdLoaded(print);
	if (loaded && print.path !== dest && !replace) {
		// An isolated HOME does not isolate the per-uid launchd domain: replacing a label
		// loaded from anywhere else would silently take over (or shadow) a foreign job.
		return { ok: false, changed: false, backup: null, detail: `Label ${job.label} is already loaded from ${print.path ?? "an unknown plist"}, not ${dest}. Re-run with --replace to take it over (a backup is kept).`, error: "LABEL_LOADED_ELSEWHERE" };
	}
	if (loaded === null) return { ok: false, changed: false, backup: null,
		detail: `Cannot inspect registration for ${job.label}.`, error: "SERVICE_QUERY_FAILED" };
	const overrides = launchctlDisabled(run);
	if (overrides === null) return { ok: false, changed: false, backup: null,
		detail: "Cannot read launchd disabled state; no service was changed.", error: "SERVICE_DISABLED_STATE_UNREADABLE" };
	const plan = planInstall(home, job, launcher, watchPath, installed);
	if (plan.alreadyInstalled && (overrides.has(job.label) || !loaded)) {
		return { ok: true, changed: false, backup: null, detail: "Identical Disabled bytes and already disabled; no-op." };
	}
	const retired = reconcileRetiredServices(home, "darwin", run);
	if (!retired.ok) return retired;
	try {
		ensureServiceTmp(home);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return { ok: false, changed: false, backup: null, detail: `Cannot prepare private service TMPDIR: ${detail}`, error: "TMPDIR_SETUP_FAILED" };
	}
	if (plan.backup && installed) {
		mkdirSync(dirname(plan.backup), { recursive: true, mode: 0o700 });
		writeFileSync(plan.backup, installed.text, { mode: 0o600 });
	}
	// Unload before replacing bytes so launchd never runs a half-replaced
	// definition, then leave it unloaded: a disabled install never bootstraps.
	const target = `${domain()}/${job.label}`;
	if (loaded) {
		const stopped = run(["launchctl", "bootout", target]);
		if (stopped.code !== 0 && !isAbsentService(stopped)) {
			return { ok: false, changed: true, backup: plan.backup, detail: `bootout failed: ${stopped.stderr.trim() || stopped.stdout.trim()}`, error: "BOOTOUT_FAILED" };
		}
	}
	mkdirSync(dirname(dest), { recursive: true });
	const temp = `${dest}.${process.pid}.tmp`;
	writeFileSync(temp, plan.plist, { mode: 0o600 });
	const lint = run(["plutil", "-lint", temp]);
	if (lint.code !== 0) {
		rmSync(temp, { force: true });
		if (installed) writeFileSync(dest, installed.text, { mode: 0o644 });
		return { ok: false, changed: true, backup: plan.backup, detail: `plutil -lint refused the rendered plist: ${lint.stderr.trim() || lint.stdout.trim()}`, error: "PLIST_LINT_FAILED" };
	}
	renameSync(temp, dest);
	chmodSync(dest, 0o644);
	const disable = run(["launchctl", "disable", target]);
	if (disable.code !== 0 || launchctlDisabled(run)?.has(job.label) !== true) {
		if (installed) writeFileSync(dest, installed.text, { mode: 0o644 });
		else rmSync(dest, { force: true });
		return { ok: false, changed: true, backup: plan.backup,
			detail: `launchctl disable did not verify: ${disable.stderr.trim() || disable.stdout.trim()}`, error: "DISABLE_UNVERIFIED" };
	}
	return { ok: true, changed: true, backup: plan.backup,
		detail: plan.backup ? `Replaced with backup at ${plan.backup}; installed Disabled, never bootstrapped.` : "Installed Disabled; never bootstrapped or enabled." };
}

export function uninstallService(home: string, job: ServiceJobDef, run: ServiceRunner, purgeLogs: boolean): LifecycleResult & { alreadyAbsent: boolean } {
	const dest = plistPath(home, job.label);
	const target = `${domain()}/${job.label}`;
	const before = queryPrint(job.label, run);
	const loaded = launchdLoaded(before);
	if (loaded === null || (loaded && before.path !== dest)) return {
		ok: false, changed: false, backup: null, alreadyAbsent: false, detail: `Cannot prove this install owns ${job.label}.`,
		error: loaded ? "LABEL_LOADED_ELSEWHERE" : "SERVICE_QUERY_FAILED",
	};
	if (!existsSync(dest) && !loaded) return {
		ok: true, changed: false, backup: null, alreadyAbsent: true, detail: "Already absent.",
	};
	const off = run(["launchctl", "disable", target]);
	if (off.code !== 0 || launchctlDisabled(run)?.has(job.label) !== true) return {
		ok: false, changed: off.code === 0, backup: null, alreadyAbsent: false,
		detail: `Disabled state for ${job.label} could not be verified.`, error: "SERVICE_DISABLE_FAILED",
	};
	const stopped = run(["launchctl", "bootout", target]);
	if ((stopped.code !== 0 && !isAbsentService(stopped)) || !confirmUnloaded(job.label, run)) return {
		ok: false, changed: true, backup: null, alreadyAbsent: false,
		detail: `Disabled ${job.label}, but could not prove it unloaded. Plist left unchanged.`, error: "SERVICE_BOOTOUT_FAILED",
	};
	return archiveUninstalledPlist(home, job, purgeLogs);
}

/** bootout returns before launchd has necessarily removed the registration. */
function confirmUnloaded(label: string, run: ServiceRunner): boolean {
	for (let attempt = 0; attempt < 8; attempt++) {
		const loaded = launchdLoaded(queryPrint(label, run));
		if (loaded !== true) return loaded === false;
		if (attempt < 7) sleepMs(250);
	}
	return false;
}

function archiveUninstalledPlist(home: string, job: ServiceJobDef, purgeLogs: boolean): LifecycleResult & { alreadyAbsent: boolean } {
	const dest = plistPath(home, job.label);
	if (!existsSync(dest)) {
		return { ok: true, changed: true, backup: null, alreadyAbsent: false, detail: "Disabled and unloaded." };
	}
	const backup = join(backupDir(home), `${job.label}.${new Date().toISOString().replace(/[:.]/g, "-")}.plist`);
	mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
	renameSync(dest, backup);
	if (purgeLogs) {
		for (const file of [`${job.name}.out.log`, `${job.name}.err.log`]) {
			try {
				unlinkSync(join(home, "Library", "Logs", "omp-kit", file));
			} catch { /* absent logs are fine */ }
		}
	}
	return { ok: true, changed: true, backup, alreadyAbsent: false, detail: `Moved to ${backup}.` };
}

export function resolveWatchTarget(): string | null {
	try {
		return join(resolveOmpIdentity(process.env).packageRoot, "package.json");
	} catch {
		return null;
	}
}

export function jobReceiptPath(home: string, job: string): string {
	const root = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	return join(root, "omp-kit", "jobs", `${job}.json`);
}

export interface JobReceipt { started_at: string; finished_at: string; exit: number; omp_version: string | null }

export const SCRATCH_REAPER_RECEIPT = "jobs/scratch-reaper.json";
const SCRATCH_PROOF_LIMIT = 256 * 1024;
const SCRATCH_PROOF_OUTPUTS = 256;
const SHA256_HEX = /^[a-f0-9]{64}$/;
type ScratchRetentionRoot = { stateRoot: string; physicalRoot: string; rootIdentity: string };
export type ScratchRetentionWrites = {
	writeSet: "scratch-receipt-archive/v1";
	job: "scratch-reaper";
	incarnation: string;
	physicalRoot: string;
	rootIdentity: string;
	outputs: readonly ReceiptArchive[];
};

export function scratchRetentionRoot(stateRoot: string): ScratchRetentionRoot | null {
	try {
		const stat = lstatSync(stateRoot);
		if (!stat.isDirectory() || !Number.isSafeInteger(stat.dev) || !Number.isSafeInteger(stat.ino)) return null;
		return { stateRoot, physicalRoot: realpathSync(stateRoot), rootIdentity: `${stat.dev}:${stat.ino}` };
	} catch { return null; }
}

function writeSetObject(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isArchiveImage(value: unknown): boolean {
	const image = writeSetObject(value);
	return image !== null && Number.isSafeInteger(image.dev) && Number.isSafeInteger(image.ino) &&
		typeof image.sha256 === "string" && SHA256_HEX.test(image.sha256);
}

function isScratchArchive(value: unknown): value is ReceiptArchive {
	const entry = writeSetObject(value);
	return entry !== null && typeof entry.receipt === "string" && CLAUDE_SAVE_RECEIPT_PATTERN.test(entry.receipt) &&
		entry.archive === `${entry.receipt}.gz` && Number.isSafeInteger(entry.bytes) && Number.isSafeInteger(entry.completedAtMs) &&
		isArchiveImage(entry.before) && isArchiveImage(entry.after);
}

function isScratchArchiveList(value: unknown): value is ReceiptArchive[] {
	return Array.isArray(value) && value.length <= SCRATCH_PROOF_OUTPUTS && value.every(isScratchArchive);
}

/** Call only with the exact supervisor's completed child result and its revalidated keeper claim. */
export function scratchRetentionWrites(
	job: ServiceJobDef, root: ScratchRetentionRoot, incarnation: string, result: unknown,
): ScratchRetentionWrites | null {
	const report = writeSetObject(result);
	if (job.name !== "scratch-reaper" || job.watchedWriteSet !== "scratch-receipt-archive/v1" || !SHA256_HEX.test(incarnation) ||
		report?.stateRoot !== root.stateRoot || !isScratchArchiveList(report.receiptsArchived)) return null;
	const current = scratchRetentionRoot(root.stateRoot);
	if (current?.physicalRoot !== root.physicalRoot || current.rootIdentity !== root.rootIdentity) return null;
	return { job: "scratch-reaper", writeSet: job.watchedWriteSet, incarnation,
		physicalRoot: root.physicalRoot, rootIdentity: root.rootIdentity, outputs: report.receiptsArchived };
}

/** Missing or old-format receipt is compatibility only. Invalid, unsafe or stale v1 evidence earns no attribution. */
export function readScratchRetentionProof(stateRoot: string, startMs: number, endMs: number): ScratchRetentionWrites | null | undefined {
	const root = scratchRetentionRoot(stateRoot);
	if (!root) return null;
	const path = join(root.physicalRoot, SCRATCH_REAPER_RECEIPT);
	const parent = dirname(path);
	try {
		if (!lstatSync(parent).isDirectory() || realpathSync(parent) !== parent) return null;
		const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o600 ||
				stat.size <= 0 || stat.size > SCRATCH_PROOF_LIMIT) return null;
			const bytes = Buffer.allocUnsafe(stat.size);
			for (let at = 0; at < bytes.length;) {
				const read = readSync(fd, bytes, at, bytes.length - at, at);
				if (read === 0) return null;
				at += read;
			}
			const next = fstatSync(fd);
			const linked = lstatSync(path);
			if (next.nlink !== 1 || next.mode !== stat.mode || next.size !== stat.size || next.mtimeMs !== stat.mtimeMs ||
				linked.dev !== stat.dev || linked.ino !== stat.ino || realpathSync(parent) !== parent) return null;
			const job = writeSetObject(JSON.parse(bytes.toString("utf8")));
			if (!job) return null;
			if (!("retention" in job)) {
				return typeof job.started_at === "string" && typeof job.finished_at === "string" &&
					typeof job.status === "string" && Number.isSafeInteger(job.exit) ? undefined : null;
			}
			const proof = writeSetObject(job.retention);
			const started = typeof job.started_at === "string" ? Date.parse(job.started_at) : NaN;
			const finished = typeof job.finished_at === "string" ? Date.parse(job.finished_at) : NaN;
			// REAPERDENY1 (ompkit-axoy4): a worker that returned a validated result proves its own archive
			// writes even when its run reported findings (an unreadable root makes the census PARTIAL and the
			// exit 1). The keeper records retention only from such a result, never from a timeout or cancel.
			const finishedRun = (job.status === "COMPLETE" || job.status === "FAILED") && Number.isSafeInteger(job.exit);
			if (!proof || proof.writeSet !== "scratch-receipt-archive/v1" ||
				proof.writeSet !== KNOWN_JOBS["scratch-reaper"]?.watchedWriteSet || proof.job !== "scratch-reaper" ||
				typeof proof.incarnation !== "string" || !SHA256_HEX.test(proof.incarnation) ||
				proof.physicalRoot !== root.physicalRoot || proof.rootIdentity !== root.rootIdentity ||
				!finishedRun || !Number.isFinite(started) || !Number.isFinite(finished) ||
				started > finished || finished < startMs || finished > endMs || !isScratchArchiveList(proof.outputs) ||
				proof.outputs.some(output => output.completedAtMs < started || output.completedAtMs > finished)) return null;
			return { job: proof.job, writeSet: proof.writeSet, incarnation: proof.incarnation,
				physicalRoot: root.physicalRoot, rootIdentity: root.rootIdentity, outputs: proof.outputs };
		} finally { closeSync(fd); }
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
	}
}

export interface NotifyResult { attempted: boolean; method: "osascript" | "notify-send" | "none" }

export interface NotifyInput { title: string; message: string; platform: string; run: ServiceRunner; notifySendPresent: boolean }

/**
 * Desktop failure notification for watched jobs, in-process (no sh -c).
 * Best-effort: a failed notifier never fails the job; the receipt keeps the verdict.
 */
export function notifyJobFailure(input: NotifyInput): NotifyResult {
	try {
		if (input.platform === "darwin") {
			const apple = (text: string): string => text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
			const out = input.run(["osascript", "-e", `display notification "${apple(input.message)}" with title "${apple(input.title)}"`]);
			return { attempted: out.code === 0, method: "osascript" };
		}
		if (input.platform === "linux" && input.notifySendPresent) {
			const out = input.run(["notify-send", input.title, input.message]);
			return { attempted: out.code === 0, method: "notify-send" };
		}
	} catch { /* notification never fails the job */ }
	return { attempted: false, method: "none" };
}

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { run, runSync } from "./kitlib/run.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { fleetWatchConfigPath, isJobCompletion, jobReceiptPath, KNOWN_JOBS, scheduledReceiptPath, domain, parseLaunchctlPrint, plistPath, stableLauncher, type ServiceRunResult, type ServiceRunner } from "./service.ts";
import { installPrefix, serviceLauncherPath } from "./service-launcher.ts";
import { lifecycleGaps, lifecycleManifestPath, loadLifecycleManifest, validateLifecycleManifest, type LifecycleGap, type LifecycleManifest } from "./lifecycle.ts";
import { LIVE_READBACK_LABEL, liveReadback } from "./verify.ts";

// LOOPCLOSE1 (ompkit-1ra0d.211): file red services and lifecycle gaps,
// report new and quiet refusal codes in the receipt, and run live readbacks.
// The tracker, service status and live-readback seams let tests isolate effects.

/** Refusal-code canonicalisation, ported from omp-kit scripts/turnline.py (private). */
// Only kind == "refuse" rows count as refusals; these prefixes never do.
const ERROR_PREFIXES = ["tool-error:", "validation:", "timeout:", "assertion:", "agent-input:", "finding:", "mcp-transport:"];
// Old rows carrying the guard's own name with no code.
const BARE_NON_REFUSAL_GATES = ["kit-flywheel-guard", "kit-flywheel-guard:"];
const GF_PREFIX = "guard-friction:";
const CR_PREFIX = "commit-refusal:";
// dcg and SLB are separate safety tools kept on purpose: each counts as one code.
const SAFETY_TOOL_CODES: Record<string, string> = { "dcg-denied": "dcg", "slb-caution": "slb", "slb-dangerous": "slb" };

export function isNonRefusalGate(gate: unknown): boolean {
	if (typeof gate !== "string") return false;
	if (gate === BARE_NON_REFUSAL_GATES[0] || gate === BARE_NON_REFUSAL_GATES[1]) return true;
	return ERROR_PREFIXES.some(prefix => gate.startsWith(prefix));
}

export function canonicalCode(gate: unknown): string {
	let code = typeof gate === "string" ? gate : "";
	if (code.startsWith(GF_PREFIX)) code = code.slice(GF_PREFIX.length);
	else if (code.startsWith(CR_PREFIX)) code = code.slice(CR_PREFIX.length);
	const safety = SAFETY_TOOL_CODES[code];
	if (safety !== undefined) return safety;
	// A lowercase dotted rule id (dcg rules are pack.category-rule) counts as one code.
	const head = code[0];
	if (code.includes(".") && code === code.toLowerCase() && head !== undefined
		&& head.toLowerCase() === head && head.toUpperCase() !== head) return "dcg";
	return code;
}

/** turnline parse_ts: ISO with Z or offset; a naive timestamp is UTC, never local. */
export function parseGateTs(value: unknown): number | null {
	if (typeof value !== "string" || value.length === 0) return null;
	let normalized = value;
	if (normalized.endsWith("Z") || normalized.endsWith("z")) normalized = `${normalized.slice(0, -1)}+00:00`;
	else {
		const t = normalized.indexOf("T");
		const afterT = t < 0 ? "" : normalized.slice(t + 1);
		if (!afterT.includes("+") && !afterT.includes("-")) normalized = `${normalized}Z`;
	}
	const ms = Date.parse(normalized);
	return Number.isFinite(ms) ? ms : null;
}

export const LOOP_CLOSE_LABEL = "loop-close";
const QUIET_CODE_LOOKBACK_DAYS = 30;
export const LOOP_CLOSE_RED_HOURS = 24;

export interface LoopCloseConfig {
	repo: string;
	configPath: string;
}

export type LoopCloseConfigResult =
	| { ok: true; config: LoopCloseConfig }
	| { ok: false; code: "LOOP_CLOSE_UNCONFIGURED" | "LOOP_CLOSE_CONFIG_INVALID"; message: string; remediation: string; configPath: string };

function cleanLoopCloseLine(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (trimmed === "" || trimmed.length > 4096 || /[\r\n]/.test(trimmed)) return null;
	return trimmed;
}

/**
 * LOOPCLOSEWIRE1 (ompkit-1ra0d.224): resolve the loop-close consumer config the way
 * readBridgeConfig resolves the bridge: fleet-watch.json `loopClose.repo`,
 * with a LOOP_CLOSE_REPO override. Without a repo the job reports UNCONFIGURED
 * instead of running br in $HOME.
 */
export function readLoopCloseConfig(home: string, env: NodeJS.ProcessEnv = process.env): LoopCloseConfigResult {
	const configPath = env.OMP_KIT_FLEET_WATCH_CONFIG ?? fleetWatchConfigPath(home);
	const unconfigured = (message: string): LoopCloseConfigResult => ({ ok: false, code: "LOOP_CLOSE_UNCONFIGURED", message, configPath,
		remediation: `Set "loopClose": {"repo": "/absolute/dir"} in ${configPath} (or set LOOP_CLOSE_REPO); nothing was filed.` });
	const invalid = (message: string): LoopCloseConfigResult => ({ ok: false, code: "LOOP_CLOSE_CONFIG_INVALID", message, configPath,
		remediation: `Fix "loopClose" in ${configPath} so its repo is an absolute single-line path (or unset it and use LOOP_CLOSE_REPO); nothing was filed.` });
	let section: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return invalid(`${configPath} is not a JSON object`);
		const loopClose = (parsed as Record<string, unknown>).loopClose ?? {};
		if (loopClose === undefined) return unconfigured(`${configPath} has no loopClose key`);
		if (typeof loopClose !== "object" || loopClose === null || Array.isArray(loopClose)) return invalid(`${configPath} loopClose must be an object`);
		section = loopClose as Record<string, unknown>;
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") return invalid(`${configPath} is unreadable`);
	}
	const configuredRepo = env.LOOP_CLOSE_REPO ?? section.repo;
	if (configuredRepo === undefined) return unconfigured(`${configPath} sets no loop-close repo (loopClose.repo or LOOP_CLOSE_REPO)`);
	const repo = cleanLoopCloseLine(configuredRepo);
	if (repo === null || !isAbsolute(repo)) return invalid(`loopClose.repo must be an absolute single-line path`);
	return { ok: true, config: { repo, configPath } };
}

/** LIFECYCLEMANIFEST1: new gap-bead filings per run; updates to filed beads are uncapped. */
export const LIFECYCLE_FILE_CAP = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Bounded ledger read; whole history helps distinguish first sightings from known codes.
 * Past the cap only the tail is read, and diagnostics describe observed rows only. */
const MAX_LEDGER_BYTES = 512 * 1024 * 1024;
/** Bounded state read; the dedup map is keys to bead ids. */
const MAX_STATE_BYTES = 1024 * 1024;

export interface LoopCloseBrResult { rc: number | null; stdout: string; stderr: string }
export interface LoopCloseServiceState { name: string; red: boolean; redSinceMs: number | null; succeededAtMs?: number }
export interface LoopCloseLiveVisit { ok: boolean }
export interface LoopCloseLiveReadback { ok: boolean; visited: number; skipped: number }

export interface LoopCloseDeps {
	ledgerPath: string;
	/** Dedup state file under the kit state root; keys are stable, values are bead ids. */
	statePath: string;
	home: string;
	/** cwd for br. */
	repo: string;
	actor: string;
	env?: Record<string, string>;
	nowMs?: number;
	/** Overall live-readback budget; unset leaves the readback unbounded. */
	capMs?: number;
	/** Ledger read cap in bytes; default MAX_LEDGER_BYTES. Past it only the tail is read. */
	ledgerMaxBytes?: number;
	/** Advancing clock for the readback deadline; default Date.now. */
	clockMs?: () => number;
	/** Tracker seam; argv excludes the `br` binary name (the production seam prepends it). */
	runBr?: (argv: string[]) => Promise<LoopCloseBrResult>;
	readServiceStatus?: () => Promise<LoopCloseServiceState[]>;
	/** Open live-readback bead ids in visit order; default ports liveReadbackAll's discovery. */
	listLiveReadbacks?: () => Promise<string[]>;
	/** One bead visit; default is verify.ts liveReadback, the same per-bead fn --all uses. */
	runLiveReadback?: (bead: string) => Promise<LoopCloseLiveVisit>;
	/** Lifecycle manifest path; default docs/lifecycle.json under the run repo. */
	lifecycleManifestPath?: string;
}

export interface LoopCloseResult {
	ok: boolean;
	/** Codes whose last observed refusal predates the diagnostic lookback; never an action. */
	quietCodes: string[];
	redFiled: string[];
	redUpdated: string[];
	/** LIFECYCLEMANIFEST1: gap beads filed, refreshed, and given a closure note this run. */
	lifecycleFiled: string[];
	lifecycleUpdated: string[];
	lifecycleClosed: string[];
	newCodes: string[];
	liveReadback: LoopCloseLiveReadback | null;
	/** The overall readback deadline this run enforced, or null when unbounded. */
	deadlineMs: number | null;
	findings: string[];
	summary: string;
}

interface CodeStats { minTs: number; maxTs: number }

/** A stable per-key label lets a later run adopt the bead even when the state file is lost. */
/** Bead ids the tracker's BR_CREATE_POSSIBLE_DUPLICATE refusal lists, one per `  <id> (<score>): <title>` line. */
export function duplicateMatchIds(stderr: string): string[] {
	const ids: string[] = [];
	for (const line of stderr.split("\n")) {
		const trimmed = line.trimStart();
		if (trimmed === line) continue;
		const space = trimmed.indexOf(" (");
		if (space <= 0) continue;
		const id = trimmed.slice(0, space);
		if (!id.includes(" ") && id.includes("-")) ids.push(id);
	}
	return ids;
}

function stableLabelFor(key: string): string {
	return `loop-close:${key.split(",").join("_")}`;
}

/** Bounded ledger lines; an oversize ledger contributes its tail (recent rows win). */
function readLedgerLines(ledgerPath: string, findings: string[], maxBytes = MAX_LEDGER_BYTES): string[] {
	try {
		if (!existsSync(ledgerPath)) {
			findings.push("LEDGER_UNAVAILABLE: gate-events ledger is absent; refusal-code diagnostics are unavailable");
			return [];
		}
		const size = statSync(ledgerPath).size;
		let text: string;
		if (size <= maxBytes) {
			text = readFileSync(ledgerPath, "utf8");
		} else {
			findings.push(`LEDGER_TRUNCATED: gate-events ledger exceeds ${maxBytes} bytes; only the tail is read`);
			const fd = openSync(ledgerPath, "r");
			try {
				const buf = Buffer.alloc(maxBytes);
				let read = 0;
				while (read < maxBytes) {
					const n = readSync(fd, buf, read, maxBytes - read, size - maxBytes + read);
					if (n <= 0) break;
					read += n;
				}
				const tail = new TextDecoder().decode(buf.subarray(0, read));
				text = tail.slice(tail.indexOf("\n") + 1);
			} finally {
				closeSync(fd);
			}
		}
		return text.split("\n");
	} catch (error) {
		findings.push(`LEDGER_UNAVAILABLE: gate-events ledger cannot be read: ${error instanceof Error ? error.message : String(error)}`);
		return [];
	}
}

function summarizeLedger(lines: string[], nowMs: number): { quietCodes: string[]; newCodes: string[] } {
	const cutoff7 = nowMs - 7 * DAY_MS;
	const quietCutoff = nowMs - QUIET_CODE_LOOKBACK_DAYS * DAY_MS;
	const seen = new Map<string, CodeStats>();
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		let row: unknown;
		try {
			row = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
		const record = row as Record<string, unknown>;
		if (isNonRefusalGate(record.gate)) continue;
		const ts = parseGateTs(record.ts);
		if (ts === null) continue;
		if (record.kind !== "refuse") continue;
		const code = canonicalCode(record.gate);
		const stats = seen.get(code) ?? { minTs: ts, maxTs: ts };
		if (ts < stats.minTs) stats.minTs = ts;
		if (ts > stats.maxTs) stats.maxTs = ts;
		seen.set(code, stats);
	}
	const quietCodes: string[] = [];
	const newCodes: string[] = [];
	for (const [code, stats] of seen) {
		if (stats.maxTs < quietCutoff) quietCodes.push(code);
		else if (stats.minTs >= cutoff7) newCodes.push(code);
	}
	return { quietCodes: quietCodes.sort(), newCodes: newCodes.sort() };
}

interface LoopCloseStateFile {
	version: 1;
	filed: Record<string, string>;
	redSince: Record<string, number>;
	lastFailed: Record<string, number>;
}

function loadState(statePath: string, findings: string[]): LoopCloseStateFile {
	try {
		if (!existsSync(statePath)) return { version: 1, filed: {}, redSince: {}, lastFailed: {} };
		if (statSync(statePath).size > MAX_STATE_BYTES) {
			findings.push("STATE_OVERSIZE: dedup state exceeds its bound; starting fresh");
			return { version: 1, filed: {}, redSince: {}, lastFailed: {} };
		}
		const parsed: unknown = JSON.parse(readFileSync(statePath, "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			findings.push("STATE_CORRUPT: dedup state is not a version-1 map; starting fresh");
			return { version: 1, filed: {}, redSince: {}, lastFailed: {} };
		}
		const record = parsed as Record<string, unknown>;
		if (record.version !== 1 || record.filed === null || typeof record.filed !== "object" || Array.isArray(record.filed)) {
			findings.push("STATE_CORRUPT: dedup state is not a version-1 map; starting fresh");
			return { version: 1, filed: {}, redSince: {}, lastFailed: {} };
		}
		const filed: Record<string, string> = {};
		for (const [key, value] of Object.entries(record.filed)) {
			if (typeof value === "string" && value !== "") filed[key] = value;
		}
		const redSince: Record<string, number> = {};
		if (record.redSince !== undefined) {
			if (record.redSince === null || typeof record.redSince !== "object" || Array.isArray(record.redSince)) {
				findings.push("STATE_CORRUPT: dedup state redSince is not a map; dropping red streaks");
			} else {
				for (const [name, firstSeen] of Object.entries(record.redSince)) {
					if (typeof firstSeen === "number" && Number.isFinite(firstSeen)) redSince[name] = firstSeen;
				}
			}
		}
		const lastFailed: Record<string, number> = {};
		if (record.lastFailed !== null && typeof record.lastFailed === "object" && !Array.isArray(record.lastFailed)) {
			for (const [name, finished] of Object.entries(record.lastFailed)) {
				const first = redSince[name];
				if (first !== undefined && typeof finished === "number" && Number.isFinite(finished) && finished >= first)
					lastFailed[name] = finished;
			}
		}
		return { version: 1, filed, redSince, lastFailed };
	} catch (error) {
		findings.push(`STATE_UNREADABLE: dedup state cannot be read: ${error instanceof Error ? error.message : String(error)}; starting fresh`);
		return { version: 1, filed: {}, redSince: {}, lastFailed: {} };
	}
}

function saveState(statePath: string, state: LoopCloseStateFile): boolean {
	try {
		mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
		const tmp = `${statePath}.tmp-${process.pid}`;
		writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
		renameSync(tmp, statePath);
		return true;
	} catch {
		return false;
	}
}

function fileId(stdout: string): string | null {
	try {
		const doc: unknown = JSON.parse(stdout);
		const row: unknown = Array.isArray(doc) ? doc[0] : doc;
		if (row !== null && typeof row === "object" && "id" in row && typeof row.id === "string" && row.id !== "") return row.id;
		return null;
	} catch {
		return null;
	}
}

interface TrackedBead { id: string; status: string; labels: string[] }

/** Rows of one `br list --label loop-close` result; tolerates the doc.issues envelope and bare arrays. */
function parseTrackedBeads(stdout: string): TrackedBead[] | null {
	try {
		const doc: unknown = JSON.parse(stdout);
		const rows: unknown = doc !== null && typeof doc === "object" && "issues" in doc ? doc.issues : doc;
		if (!Array.isArray(rows)) return null;
		const beads: TrackedBead[] = [];
		for (const row of rows) {
			if (row === null || typeof row !== "object" || !("id" in row) || typeof row.id !== "string" || row.id === "") return null;
			const status = "status" in row && typeof row.status === "string" ? row.status : "";
			const labels = "labels" in row && Array.isArray(row.labels) ? row.labels.filter((label: unknown): label is string => typeof label === "string") : [];
			beads.push({ id: row.id, status, labels });
		}
		return beads;
	} catch {
		return null;
	}
}

/**
 * LOOPCLOSEBR1 (ompkit-69hrx): the kit-standard no-auto flags every other br caller passes
 * (fleet-lessons.ts, preflight.ts, beads-migrate.ts, lessons.ts, milestone.ts, next.ts). Without them br may import
 * and flush the shared tracker's JSONL on every call, which under tracker contention exceeded the 60 s deadline and
 * left loop-close red (rc -9 / rc -143 at 2026-12-18T00:57Z).
 */
export function loopCloseBrArgv(argv: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env): string[] {
	const db = typeof env.BEADS_DB === "string" && env.BEADS_DB.length > 0 ? ["--db", env.BEADS_DB] : [];
	return ["br", "--no-auto-import", "--no-auto-flush", ...argv, ...db];
}
/** Production br seam: kitlib run with argv, never a shell string. The seam prepends
 * the `br` binary name and its standard flags through loopCloseBrArgv, so write call sites
 * carry no tracker literal of their own. */
async function defaultRunBr(argv: string[], deps: LoopCloseDeps): Promise<LoopCloseBrResult> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(deps.env ?? process.env)) {
		if (typeof value === "string") env[key] = value;
	}
	const result = await run(loopCloseBrArgv(argv, env), { cwd: deps.repo, deadline_s: 60, env });
	const text = new TextDecoder();
	return { rc: result.rc, stdout: text.decode(result.stdout), stderr: text.decode(result.stderr) };
}

/**
 * A service is red when its last receipt failed (exit != 0 and not a skip).
 * Only an explicit timed OK can clear a streak; missing or unmeasured status proves neither.
 */
function readServiceReceipt(home: string, name: string, stateHome?: string): LoopCloseServiceState | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(scheduledReceiptPath(home, name, stateHome), "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const receipt = parsed as Record<string, unknown>;
		if (receipt.job !== name || (receipt.scheduler !== "launchd" && receipt.scheduler !== "systemd") ||
			!Number.isInteger(receipt.exit) || (typeof receipt.status === "string" && receipt.status.startsWith("SKIPPED"))) return null;
		const finished = parseGateTs(receipt.finished_at);
		if (receipt.exit !== 0) return { name, red: true, redSinceMs: finished };
		if (isJobCompletion(receipt.status, receipt.exit) && finished !== null)
			return { name, red: false, redSinceMs: null, succeededAtMs: finished };
	} catch {
		// An unreadable receipt is not evidence of an outcome.
	}
	return null;
}

function succeededAfter(row: LoopCloseServiceState | null, last: number, now: number): boolean {
	const success = row?.succeededAtMs;
	return row !== null && !row.red && success !== undefined && success > last && success <= now;
}

async function defaultReadServiceStatus(deps: LoopCloseDeps): Promise<LoopCloseServiceState[]> {
	const states: LoopCloseServiceState[] = [];
	for (const name of Object.keys(KNOWN_JOBS)) {
		const state = readServiceReceipt(deps.home, name, deps.env?.XDG_STATE_HOME);
		if (state !== null) states.push(state);
	}
	return states;
}

type Scheduler = "launchd" | "systemd";
function runSchedulerQuery(argv: readonly string[]): ServiceRunResult {
	const child = runSync(argv, { deadline_s: 2, max_output_bytes: 256 * 1024 }); // product-deadline: bounded launchctl or systemd query, never a test fixture
	const text = new TextDecoder();
	return { code: child.rc ?? 1, stdout: text.decode(child.stdout), stderr: text.decode(child.stderr) };
}

/** A launcher env marker is a hint, never authority: the OS must identify this exact pid as the registered job. */
export function scheduledJobOwner(
	home: string, job: string, run: ServiceRunner = runSchedulerQuery,
	platform = process.platform, pid = process.pid, marker = process.env.OMP_KIT_JOB, parentPid = process.ppid,
): Scheduler | null {
	if (marker !== job || !Object.hasOwn(KNOWN_JOBS, job)) return null;
	if (platform === "darwin") {
		const label = KNOWN_JOBS[job]!.label;
		const result = run(["/bin/launchctl", "print", `${domain()}/${label}`]);
		if (result.code !== 0) return null;
		const print = parseLaunchctlPrint(result.stdout);
		if (print.path !== plistPath(home, label)) return null;
		const program = /^\tprogram\s*=\s*(.+?)\s*$/m.exec(result.stdout)?.[1];
		const prefix = installPrefix(home);
		// Current launchd jobs name the stable supervisor, not the active Kit child.
		if (program === serviceLauncherPath(prefix))
			return print.pid === parentPid && pid !== parentPid ? "launchd" : null;
		const direct = program === stableLauncher(home) || program === join(prefix, "bin", "omp-kit");
		return direct && print.pid === pid ? "launchd" : null;
	}
	if (platform === "linux") {
		const unit = `omp-kit-${job}.service`;
		const result = run(["/usr/bin/systemctl", "--user", "show", unit, "-p", "MainPID", "-p", "FragmentPath"]);
		if (result.code !== 0) return null;
		const fields = Object.fromEntries(result.stdout.trim().split("\n").map(row => row.split("=", 2)));
		return fields.MainPID === String(pid) && fields.FragmentPath === join(home, ".config", "systemd", "user", unit) ? "systemd" : null;
	}
	return null;
}

/** The latest bound observation may also be a skip or an unmeasured run. Manual attempts cannot replace it. */
export function recordScheduledReceipt(
	home: string, job: string, receipt: Record<string, unknown>,
	owner: () => Scheduler | null = () => scheduledJobOwner(home, job),
	stateHome?: string,
): void {
	const { status, exit, finished_at } = receipt;
	if (typeof finished_at !== "string" || !Number.isFinite(Date.parse(finished_at)) ||
		typeof status !== "string" || status.length === 0 || (exit !== null && !Number.isInteger(exit))) return;
	const scheduler = owner();
	if (scheduler === null) return;
	const path = scheduledReceiptPath(home, job, stateHome);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	atomicReplaceBytes(path, Buffer.from(JSON.stringify({ job, scheduler, status, exit, finished_at }) + "\n"), { mode: 0o600, durability: "file" });
}

/** Write the last attempt and, only for a proven scheduler owner, its completion receipt. */
export function recordJobReceipt(
	home: string, jobName: string, receipt: Record<string, unknown>, schedulerOwner?: () => Scheduler | null,
): boolean {
	try {
		const path = jobReceiptPath(home, jobName);
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		// A skipped tick from this keeper is not a receipt from a legacy keeper.
		const persisted = jobName === "scratch-reaper" && !("retention" in receipt) ? { ...receipt, retention: null } : receipt;
		const json = `${JSON.stringify(persisted)}\n`;
		if (jobName === "scratch-reaper") atomicReplaceBytes(path, Buffer.from(json), { mode: 0o600, durability: "file" });
		else writeFileSync(path, json, { mode: 0o600 });
		recordScheduledReceipt(home, jobName, receipt, schedulerOwner);
		return true;
	} catch {
		return false;
	}
}

/** Production list seam: the liveReadbackAll discovery query, verbatim. */
async function defaultListLiveReadbacks(runBr: (argv: string[]) => Promise<LoopCloseBrResult>): Promise<string[]> {
	const listed = await runBr(["list", "--status", "open", "--label", LIVE_READBACK_LABEL, "--limit", "0", "--json"]);
	if (listed.rc !== 0) throw new Error(`br list rc ${listed.rc}: ${listed.stderr.slice(0, 200)}`);
	let doc: unknown = null;
	try {
		doc = JSON.parse(listed.stdout);
	} catch {
		throw new Error(`br list printed no JSON: ${listed.stdout.slice(0, 200)}`);
	}
	const rows: unknown = doc !== null && typeof doc === "object" && "issues" in doc ? doc.issues : doc;
	if (!Array.isArray(rows)) throw new Error("br list printed no issue rows");
	return rows
		.map(row => row !== null && typeof row === "object" && "id" in row && typeof row.id === "string" ? row.id : "")
		.filter(id => id !== "")
		.sort();
}

/** Production visit seam: verify.ts liveReadback, the same per-bead fn --all uses. */
async function defaultRunLiveReadback(bead: string, deps: LoopCloseDeps): Promise<LoopCloseLiveVisit> {
	const result = await liveReadback({ repo: deps.repo, actor: deps.actor, env: deps.env, bead });
	return { ok: result.ok };
}

// PRIORART1 (ompkit-dpbsq): every bead the loop-close job files names the goal it moves and what it adopts, so the claimant (whose own
// claim is refused without the five lines) starts from true text; the claimant refines NATIVE, EXISTING and DECISION for the work it takes.
const LOOP_CLOSE_PRIOR_ART = [
	"GOAL: give a measured signal an automatic consumer so it stops reporting to nobody (lifecycle map LOOPCLOSE1 ompkit-1ra0d.211); measured by this bead closing with its replayed evidence.",
	"NATIVE: none applies: the loop-close job files this bead from a measurement, not from a build; the acceptance boxes name the commands that check it.",
	"EXISTING: the loop-close job (src/loop-close.ts) already files and refreshes this bead; the fix uses existing kit commands and the tools the boxes name.",
	"DECISION: EXTEND the consumer the boxes name; no new tool unless the claimant's own check shows a measured shortfall.",
	"BEST: remove or fix the signal at its source rather than add another reader; the acceptance box says which outcome closes it.",
].join("\n");

function redDescription(name: string, redSinceMs: number): string {
	return `WHAT: service \`${name}\` has been red since ${new Date(redSinceMs).toISOString()} (over ${LOOP_CLOSE_RED_HOURS} h): its last receipt failed.\n\nWHY: a red service with no consumer stays red (lifecycle map 2026-11-12, LOOPCLOSE1 ompkit-1ra0d.211); 6 of 16 services were red and silent.\n\n${LOOP_CLOSE_PRIOR_ART}`;
}

/** One red incident: the service plus the UTC date its current red streak started. */
function redIncidentKey(name: string, redSinceMs: number): string {
	return `red-service:${name}:${new Date(redSinceMs).toISOString().slice(0, 10)}`;
}

/** LIFECYCLEMANIFEST1: one bead per manifest gap; record completion in its notes. */
function lifecycleGapTitle(gap: LifecycleGap): string {
	return `LIFECYCLE: ${gap.phase} missing ${gap.facet}`;
}

function lifecycleGapDescription(gap: LifecycleGap, manifest: LifecycleManifest): string {
	const row = manifest.rows.find(candidate => candidate.phase === gap.phase);
	const exit = row !== undefined ? row.exit_criterion : "unknown";
	return `WHAT: lifecycle phase \`${gap.phase}\` is missing its ${gap.facet} (exit criterion: ${exit}).\n\nWHY: the lifecycle manifest (docs/lifecycle.json) is the checked phase map (LIFECYCLEMANIFEST1 ompkit-1ra0d.217); every gap gets an automatic consumer, never a human reader.\n\n${LOOP_CLOSE_PRIOR_ART}`;
}

function lifecycleGapAcceptance(gap: LifecycleGap): string {
	// Both boxes replay as written: [a] proves THIS gap filled (--gap exits 1 while it is open), and the
	// planted negative lives in a test, since a verifier replays the closing tree where the facet exists.
	return `- [ ] [a] [build] Fill the ${gap.facet} for phase ${gap.phase} in docs/lifecycle.json; replay \`bun scripts/lifecycle-check.ts --check --gap ${gap.phase}:${gap.facet}\` -> rc 0; this gap is closed and the manifest is green\n- [ ] [b] [build] Planted negative refused: replay \`bun test tests/cli/lifecycle.test.ts -t LIFECYCLEGAPCHECK1\` -> 0 fail: a manifest whose ${gap.facet} is missing makes --gap exit 1 with LIFECYCLE_GAP_OPEN`;
}

export async function runLoopClose(deps: LoopCloseDeps): Promise<LoopCloseResult> {
	const findings: string[] = [];
	const nowMs = deps.nowMs ?? Date.now();
	const clock = deps.clockMs ?? Date.now;
	const deadline = deps.capMs === undefined ? null : clock() + deps.capMs;
	const runBr = deps.runBr ?? ((argv: string[]) => defaultRunBr(argv, deps));
	const readServiceStatus = deps.readServiceStatus ?? (() => defaultReadServiceStatus(deps));
	const listLiveReadbacks = deps.listLiveReadbacks ?? (() => defaultListLiveReadbacks(runBr));
	const runLiveReadback = deps.runLiveReadback ?? ((bead: string) => defaultRunLiveReadback(bead, deps));
	const { quietCodes, newCodes } = summarizeLedger(readLedgerLines(deps.ledgerPath, findings, deps.ledgerMaxBytes), nowMs);
	const result: LoopCloseResult = {
		ok: true, quietCodes, redFiled: [], redUpdated: [],
		lifecycleFiled: [], lifecycleUpdated: [], lifecycleClosed: [],
		newCodes, liveReadback: null, deadlineMs: deadline, findings, summary: "",
	};

	const state = loadState(deps.statePath, findings);
	const persist = (why: string): void => {
		if (!saveState(deps.statePath, state)) {
			result.ok = false;
			findings.push(`STATE_UNWRITABLE: dedup state cannot be saved after ${why}; a later run may duplicate filings`);
		}
	};

	// Tracker-side backstop, queried lazily: a bead carrying the stable label is
	// adopted (open: update it; closed: keep the mapping, the loop already closed)
	// so a lost state file or a crash between filing and save never refiles.
	let backstop: TrackedBead[] | null = null;
	let backstopDead = false;
	const ensureBackstop = async (): Promise<TrackedBead[]> => {
		if (backstop !== null) return backstop;
		if (backstopDead) return [];
		try {
			const listed = await runBr(["list", "--label", LOOP_CLOSE_LABEL, "--limit", "0", "--json"]);
			if (listed.rc !== 0) {
				findings.push(`TRACKER_LIST_FAILED: backstop list rc ${String(listed.rc)}: ${listed.stderr.slice(0, 300)}`);
				backstopDead = true;
				return [];
			}
			const beads = parseTrackedBeads(listed.stdout);
			if (beads === null) {
				findings.push(`TRACKER_LIST_FAILED: backstop list printed no bead rows: ${listed.stdout.slice(0, 300)}`);
				backstopDead = true;
				return [];
			}
			backstop = beads;
			return backstop;
		} catch (error) {
			findings.push(`TRACKER_LIST_FAILED: backstop list threw: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
			backstopDead = true;
			return [];
		}
	};

	const fileOrUpdate = async (key: string, title: string, description: string, acceptance: string, note: string,
		filed: string[], updated: string[]): Promise<void> => {
		const existing = state.filed[key];
		if (existing !== undefined) {
			const refreshed = await runBr(["update", existing, "--append-notes", note, "--actor", deps.actor]);
			if (refreshed.rc === 0) updated.push(existing);
			else findings.push(`TRACKER_UPDATE_FAILED: ${key} bead ${existing} not refreshed (rc ${String(refreshed.rc)}): ${refreshed.stderr.slice(0, 300)}`);
			return;
		}
		const label = stableLabelFor(key);
		const known = await ensureBackstop();
		const adopted = known.find(bead => bead.labels.includes(label) && bead.status === "open")
			?? known.find(bead => bead.labels.includes(label));
		if (adopted !== undefined) {
			state.filed[key] = adopted.id;
			persist(`adopting ${key}`);
			if (adopted.status === "open") {
				const refreshed = await runBr(["update", adopted.id, "--append-notes", note, "--actor", deps.actor]);
				if (refreshed.rc === 0) updated.push(adopted.id);
				else findings.push(`TRACKER_UPDATE_FAILED: ${key} bead ${adopted.id} not refreshed (rc ${String(refreshed.rc)}): ${refreshed.stderr.slice(0, 300)}`);
			}
			return;
		}
		const createArgv = ["create", title, "-t", "task", "-l", `${LOOP_CLOSE_LABEL},${label}`,
			"--description", description, "--acceptance-criteria", acceptance, "--json", "--actor", deps.actor];
		let created = await runBr(createArgv);
		// The tracker's duplicate check matches sibling loop-close beads (titles share a template).
		// When every match is a bead this job filed, confirm distinct work and retry once; a match
		// anyone else filed stays a finding, since that bead may already cover the gap.
		if (created.rc !== 0 && created.stderr.includes("BR_CREATE_POSSIBLE_DUPLICATE")) {
			const ours = new Set(Object.values(state.filed));
			const matched = duplicateMatchIds(created.stderr);
			if (matched.length > 0 && matched.every(id => ours.has(id)))
				created = await runBr([...createArgv, "--not-duplicate", matched[0]!]);
		}
		if (created.rc !== 0) {
			findings.push(`TRACKER_FILE_FAILED: ${key} not filed (rc ${String(created.rc)}): ${created.stderr.slice(0, 300)}`);
			return;
		}
		const id = fileId(created.stdout);
		if (id === null) {
			findings.push(`TRACKER_FILE_FAILED: ${key} create printed no bead id: ${created.stdout.slice(0, 300)}`);
			return;
		}
		state.filed[key] = id;
		persist(`filing ${key}`);
		filed.push(id);
	};

	try {
		const statuses = await readServiceStatus();
		// The first failure keys the incident. The last one governs clearance.
		// Missing, malformed, skipped and out-of-order receipts neither prove recovery nor renew a filing.
		let streaksDirty = false;
		const due: { name: string; firstSeen: number; lastFailed: number }[] = [];
		for (const row of statuses) {
			const first = state.redSince[row.name];
			const last = state.lastFailed[row.name] ?? first;
			if (!row.red) {
				if (last !== undefined && succeededAfter(row, last, nowMs)) {
					delete state.redSince[row.name];
					delete state.lastFailed[row.name];
					streaksDirty = true;
				}
				continue;
			}
			const failed = row.redSinceMs;
			if (failed === null || failed > nowMs) {
				if (first === undefined)
					findings.push(`STATUS_AGE_UNKNOWN: ${row.name} is red but its last receipt has no usable finished_at; skipped until its age is known`);
				continue;
			}
			if (last !== undefined && failed < last) continue;
			const firstSeen = first ?? failed;
			if (state.lastFailed[row.name] !== failed) {
				state.redSince[row.name] = firstSeen;
				state.lastFailed[row.name] = failed;
				streaksDirty = true;
			}
			if (nowMs - firstSeen >= LOOP_CLOSE_RED_HOURS * 60 * 60 * 1000)
				due.push({ name: row.name, firstSeen, lastFailed: failed });
		}
		if (streaksDirty) persist("recording red streaks");
		due.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		for (const service of due) {
			const after = new Date(service.lastFailed).toISOString();
			const completion = `bun src/loop-close.ts receipt ${service.name} ${after}`;
			await fileOrUpdate(redIncidentKey(service.name, service.firstSeen), `RED ${LOOP_CLOSE_RED_HOURS} h: ${service.name} failing`,
				redDescription(service.name, service.firstSeen),
				`- [ ] [a] [build] control: Repair or reinstall ${service.name}; replay \`${completion}\` -> rc 0 and prints SERVICE_COMPLETED ${service.name}\n- [ ] [b] [build] planted: replay \`bun test tests/cli/loop-close.test.ts -t "red streak"\` -> rc 0 and prints "0 fail": an unproved recovery cannot erase the red streak`,
				`\`${service.name}\` has remained red since ${new Date(service.firstSeen).toISOString()}.`,
				result.redFiled, result.redUpdated);
		}
	} catch (error) {
		findings.push(`STATUS_FAILED: service status unreadable: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
	}

	// LIFECYCLEMANIFEST1: record completed gaps without changing tracker status
	// or replacing accumulated context. Keep the mapping so a returned gap
	// refreshes the same bead. Identical trailing notes are a no-op in br.
	try {
		const manifestPath = deps.lifecycleManifestPath ?? lifecycleManifestPath(deps.repo);
		const loaded = loadLifecycleManifest(manifestPath);
		if (loaded.reason === "absent") {
			// Trees without the manifest predate the loop; nothing to audit.
		} else if (loaded.reason !== "ok" || loaded.manifest === null) {
			findings.push(`LIFECYCLE_MANIFEST_UNREADABLE: ${manifestPath} cannot be loaded (${loaded.reason}); gap beads are skipped`);
		} else {
			const problems = validateLifecycleManifest(loaded.manifest, deps.repo);
			if (problems.length > 0) {
				const first = problems[0] ?? "unknown problem";
				findings.push(`LIFECYCLE_MANIFEST_INVALID: ${first.slice(0, 300)}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}; gap beads are skipped`);
			} else {
				const manifest = loaded.manifest as LifecycleManifest;
				const open = lifecycleGaps(manifest);
				const openKeys = new Set(open.map(gap => `lifecycle:${gap.phase}:${gap.facet}`));
				let newFiled = 0;
				for (const gap of open) {
					const key = `lifecycle:${gap.phase}:${gap.facet}`;
					// First-run burst cap: new filings stop at the cap in manifest
					// order; already-filed keys update freely below the cap.
					if (state.filed[key] === undefined && newFiled >= LIFECYCLE_FILE_CAP) continue;
					const before = result.lifecycleFiled.length;
					await fileOrUpdate(key, lifecycleGapTitle(gap),
						lifecycleGapDescription(gap, manifest), lifecycleGapAcceptance(gap),
						`The lifecycle gap \`${key}\` is still open.`,
						result.lifecycleFiled, result.lifecycleUpdated);
					if (result.lifecycleFiled.length > before) newFiled += 1;
				}
				for (const key of Object.keys(state.filed)) {
					if (!key.startsWith("lifecycle:") || openKeys.has(key)) continue;
					const bead = state.filed[key];
					if (bead === undefined) continue;
					const refreshed = await runBr(["update", bead, "--append-notes",
						`The lifecycle gap \`${key}\` is closed: docs/lifecycle.json now completes that row. This bead stays as the record; reopen it if the gap returns.`,
						"--actor", deps.actor]);
					if (refreshed.rc === 0) result.lifecycleClosed.push(bead);
					else findings.push(`TRACKER_UPDATE_FAILED: ${key} bead ${bead} closure note not recorded (rc ${String(refreshed.rc)}): ${refreshed.stderr.slice(0, 300)}`);
				}
			}
		}
	} catch (error) {
		findings.push(`LIFECYCLE_AUDIT_FAILED: lifecycle audit threw: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
	}

	try {
		const beads = await listLiveReadbacks();
		let visited = 0;
		let allOk = true;
		for (const bead of beads) {
			if (deadline !== null && clock() >= deadline) break;
			try {
				const visit = await runLiveReadback(bead);
				visited += 1;
				if (!visit.ok) allOk = false;
			} catch (error) {
				visited += 1;
				allOk = false;
				findings.push(`LIVE_READBACK_FAILED: ${bead} threw: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
			}
		}
		result.liveReadback = { ok: allOk, visited, skipped: beads.length - visited };
	} catch (error) {
		findings.push(`LIVE_READBACK_LIST_FAILED: live-readback discovery failed: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
	}

	result.summary = `loop-close quiet_codes=${result.quietCodes.length} red_filed=${result.redFiled.length} red_updated=${result.redUpdated.length} lifecycle_filed=${result.lifecycleFiled.length} lifecycle_updated=${result.lifecycleUpdated.length} lifecycle_closed=${result.lifecycleClosed.length} new_codes=${result.newCodes.length} live_readback=${result.liveReadback === null ? "failed" : `ok=${result.liveReadback.ok} visited=${result.liveReadback.visited} skipped=${result.liveReadback.skipped}`} findings=${findings.length}`;
	try {
		mkdirSync(dirname(deps.statePath), { recursive: true, mode: 0o700 });
		appendFileSync(join(dirname(deps.statePath), "loop-close-runs.jsonl"),
			`${JSON.stringify({ ts: new Date(nowMs).toISOString(), ...result, findings })}\n`, { mode: 0o600 });
	} catch (error) {
		findings.push(`SUMMARY_UNWRITABLE: summary row not appended: ${error instanceof Error ? error.message : String(error)}`);
	}
	return result;
}

// Replay surface for generated repair beads. It observes the same receipt as loop-close, with no tracker or service effects.
if (import.meta.main) {
	const [verb, job, after, ...extra] = process.argv.slice(2);
	const last = parseGateTs(after);
	if (verb !== "receipt" || job === undefined || !Object.hasOwn(KNOWN_JOBS, job) || last === null || extra.length !== 0) {
		console.error("Usage: bun src/loop-close.ts receipt JOB FAILED_FINISHED_AT");
		process.exitCode = 2;
	} else {
		const home = process.env.HOME ?? "";
		const findings: string[] = [];
		const state = loadState(join(dirname(dirname(jobReceiptPath(home, job))), "loop-close.json"), findings);
		const min = Math.max(last, state.lastFailed[job] ?? state.redSince[job] ?? last);
		const ok = findings.length === 0 && succeededAfter(readServiceReceipt(home, job), min, Date.now());
		console.log(ok ? `SERVICE_COMPLETED ${job}` : `SERVICE_COMPLETION_UNPROVED ${job}`);
		process.exitCode = ok ? 0 : 1;
	}
}

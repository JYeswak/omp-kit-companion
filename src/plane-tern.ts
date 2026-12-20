import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { seatRecordPath, seatStateDir, type SeatRecord } from "../extensions/kit-seat.ts";
import { MAX_SESSION_BYTES, readAnchoredSessionTail, readSessionTail, readSessionView,
	SESSION_TAIL_WINDOW_BYTES, type SessionJournalView, type SessionProofRange } from "./session-journal.ts";
// Temporary compatibility re-export for src/project-add.ts (reserved by another seat); drop it when that lane points its imports at ./session-journal.ts.
export { parseSessionView, readSessionView } from "./session-journal.ts";

const OBSERVE_RETRIES = 3;
const OBSERVE_RETRY_MS = 2_000;
const PROCESS_TIMEOUT_MS = 5_000;
const COMMAND_MAX_BUFFER = 16 * 1024 * 1024;
const SEAT_RECORD_MAX_BYTES = 1024 * 1024;
/** A seat record older than this is not live evidence: kit-seat republishes every second. */
export const SEAT_RECORD_STALE_MS = 30_000;


/** Configured Tern destination. An empty window key resolves to Tern's
documented default window (ompkit-kdbz.2.16); it is never sent blind.
Resolution (resolveTernWindow) verifies the key against the addressed
window's own snapshot before any effect, so every send argv is either
`--window KEY` for a verified key or the verified default addressing. */
export interface TernSeatBinding {
	session: string;
	pane: string;
	windowKey: string;
	cwd: string;
	/** Caller Agent Mail project key; never inferred from the target pane cwd. */
	identityProject?: string;
	/** Older fleet-watch snapshot; fresh per-send runtime proof is authoritative. */
	previousBinding?: TernRuntimeBinding | null;
}

/** Addressable Tern window from resolveTernWindow: a verified explicit key,
or Tern's documented default (first) window when the seat carries no key.
Tern 0.9.x sets TERN_WINDOW_KEY on no local window (verified live
2026-10-20, even in window-attached panes), and any other --window value
leaves the local daemon (remote dial + hang), so the default is the only
addressing for the fleet window. daemonSocket pins the daemon connection
($TERN_DAEMON_SOCKET, else the configured default socket). */
export type TernWindowResolution =
	| { ok: true; kind: "key"; windowKey: string; daemonSocket: string | null }
	| { ok: true; kind: "default"; daemonSocket: string | null }
	| { ok: false; code: "PLANE_SEAT_UNBOUND" | "TERN_WINDOW_UNBOUND"; reason: string };

export interface TernRuntimeBinding {
	sessionId: string;
	sessionFile: string;
	sessionUuid: string;
	paneId: string;
	foregroundPid: number;
	foregroundName: string;
	foregroundStarted: string;
	foregroundArgv: string[];
	cwd: string;
}

export interface TernForegroundProcess {
	pid: number;
	name: string;
	cwd: string;
	argv: string[];
	started: string | null;
	/** Only the target process AGENT_NAME is retained from its environment. */
	agentName?: string | null;
}

export type TernInspectionResult =
	| { status: "FOUND"; sessionId: string; sessionName: string | null; paneId: string; cwd: string; working: boolean; exited: null; sessionFile: string }
	| { status: "DEAD"; sessionId: string; sessionName: string | null; paneId: string; cwd: string | null; working: false; exited: number | null; sessionFile: string | null; reason: string }
	| { status: "REFUSED"; code: "PLANE_SEAT_UNBOUND" | "TERN_WINDOW_UNBOUND" | "SEAT_REBOUND" | "SEAT_CWD_MISMATCH"; reason: string }
	| { status: "UNKNOWN"; reason: string };

export type TernProcessResult =
	| { status: "FOUND"; foreground: TernForegroundProcess }
	| { status: "UNKNOWN"; reason: string };

export type TernObservation = {
	state: "BUSY" | "IDLE" | "DEAD" | "UNKNOWN";
	working: boolean | null;
	oracleBusy: boolean | null;
	sessionFile: string | null;
	sessionSha: string | null;
	sessionCursorBytes: number | null;
	sessionLeafId: string | null;
	fg: TernForegroundProcess | null;
	runtimeBinding: TernRuntimeBinding | null;
	evidence: string[];
	reason: string | null;
	/** Goal state reported by the kit-seat record, independent of any journal window. */
	goal?: SeatGoalState | null;
};

export type TernIdentityResult =
	| {
		status: "IDENTIFIED";
		agent: string;
		binding: string;
		cwdOk: true;
		runtimeBinding: TernRuntimeBinding;
	}
	| {
		status: "REFUSED";
		code: "PLANE_SEAT_UNBOUND" | "TERN_WINDOW_UNBOUND" | "SEAT_REBOUND" | "SEAT_CWD_MISMATCH" | "FOREGROUND_OMP_MISSING" | "FOREGROUND_OMP_AMBIGUOUS";
		reason: string;
		agent: null;
		binding: string | null;
		cwdOk: boolean;
		runtimeBinding: TernRuntimeBinding | null;
	}
	| { status: "UNKNOWN"; reason: string; agent: null; binding: null; cwdOk: false; runtimeBinding: null };

/** Test seam at the external command and session-file read boundaries. `readSessionFile` returns the whole
 * file within the parse cap; `readSessionTail`, when present, is the bounded fallback for a larger file.
 * The "bounded" policy keeps a fixed window and any requested proof range rather than recovering idle ancestry. */
export interface TernObserverIo {
	run(argv: string[], env?: Record<string, string>): { code: number; out: string };
	readSessionFile(path: string): string | null;
	readSessionTail?(path: string, proof?: SessionProofRange, policy?: "bounded"): SessionJournalView | null;
	/** Optional seat-record read seam; defaults to the kit-seat record file on disk. */
	readSeatRecord?(path: string): string | null;
	wait(ms: number): Promise<void>;
}

export interface SeatGoalState {
	mode: "goal" | "goal_paused" | "none";
	status: string | null;
	goalId: string | null;
	objective: string | null;
	paused: boolean;
}

export type SeatRecordState =
	| { status: "OK"; record: SeatRecord; recordPath: string; goal: SeatGoalState; idle: boolean; busy: boolean }
	| { status: "UNAVAILABLE"; reason: string };

export interface SeatRecordOptions {
	home?: string;
	env?: Record<string, string | undefined>;
	stateDir?: string;
	now?: () => number;
	maxAgeMs?: number;
	readRecord?: (path: string) => string | null;
}

function objectValue(value: unknown): Record<string, unknown> | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	return value as Record<string, unknown>;
}

/** Canonical positive decimal ids; never coerce a wire id through Number. */
export function ternPaneId(pane: string): string | null {
	const value = pane.startsWith("tern:") ? pane.slice(5) : pane;
	return exactTernId(value);
}

function exactTernId(value: unknown): string | null {
	if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
	if (typeof value !== "string" || value.length === 0 || value[0] === "0") return null;
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 48 || code > 57) return null;
	}
	return value;
}

function withinRepo(repo: string, cwd: string): boolean {
	if (!isAbsolute(repo) || !isAbsolute(cwd)) return false;
	const pathFromRepo = relative(resolve(repo), resolve(cwd));
	return pathFromRepo === "" || (pathFromRepo !== ".." && !pathFromRepo.startsWith(`..${sep}`) && !isAbsolute(pathFromRepo));
}

/** Locate a unique block in the live `tern inspect --json` tree. A non-empty seatSession must match the
 * containing session or tab; the empty string is discovery-only for CLI sends whose fleet label has no
 * Tern binding. Subsequent observation and identity checks still bind the exact pane and cwd. */
export type BlockLocation =
	| { status: "ok"; sessionId: string; sessionName: string | null; tabId: string | null; tabName: string | null; tab: unknown }
	| { status: "absent" }
	| { status: "ambiguous" }
	| { status: "rebound"; sessionName: string | null; tabName: string | null }
	| { status: "schema"; reason: string };

/** Wire ids are decoded losslessly before this join; already-decoded safe numeric fixtures are normalized here. */
export function locateBlock(root: Record<string, unknown>, paneId: string, seatSession: string): BlockLocation {
	if (!Array.isArray(root.sessions)) return { status: "schema", reason: "INSPECT_SCHEMA_UNKNOWN" };
	const hits: Extract<BlockLocation, { status: "ok" }>[] = [];
	for (const rawSession of root.sessions) {
		const session = objectValue(rawSession);
		const sessionId = exactTernId(session?.id);
		if (!session || sessionId === null || (typeof session.name !== "string" && session.name !== null)
			|| (session.tabs !== undefined && !Array.isArray(session.tabs))) {
			return { status: "schema", reason: "INSPECT_SESSION_SCHEMA_UNKNOWN" };
		}
		const sessionName = typeof session.name === "string" ? session.name : null;
		for (const rawTab of Array.isArray(session.tabs) ? session.tabs : []) {
			const tab = objectValue(rawTab);
			if (!tab || !Array.isArray(tab.blocks)) return { status: "schema", reason: "INSPECT_TAB_SCHEMA_UNKNOWN" };
			for (const rawBlock of tab.blocks) {
				const block = objectValue(rawBlock);
				const blockId = exactTernId(block?.id);
				if (!block || blockId === null) return { status: "schema", reason: "INSPECT_BLOCK_SCHEMA_UNKNOWN" };
				if (blockId === paneId) {
					hits.push({ status: "ok", sessionId, sessionName, tabId: exactTernId(tab.id),
						tabName: typeof tab.name === "string" ? tab.name : null, tab: rawTab });
				}
			}
		}
	}
	if (hits.length === 0) return { status: "absent" };
	if (hits.length > 1) return { status: "ambiguous" };
	const hit = hits[0]!;
	const names = [hit.sessionName, String(hit.sessionId), hit.tabName, hit.tabId === null ? null : String(hit.tabId)];
	if (seatSession !== "" && !names.includes(seatSession)) return { status: "rebound", sessionName: hit.sessionName, tabName: hit.tabName };
	return hit;
}
export type TernSeatDiscoveryResult =
	| { status: "FOUND"; seat: TernSeatBinding }
	| { status: "REFUSED"; code: "BLOCK_GONE" | "PLANE_SEAT_UNBOUND" | "SEAT_CWD_MISMATCH"; reason: string }
	| { status: "UNKNOWN"; reason: string };

/** Resolve an unconfigured Tern block by its exact id in one live inspect snapshot. */
export function discoverTernSeatFromInspection(snapshot: unknown, pane: string,
	options: { cwd?: string; windowKey?: string } = {}): TernSeatDiscoveryResult {
	const paneId = ternPaneId(pane);
	if (paneId === null) return { status: "REFUSED", code: "PLANE_SEAT_UNBOUND", reason: "Tern pane must be an exact decimal block id or tern:<id>" };
	const decoded = parseJson(snapshot);
	if ("error" in decoded) return { status: "UNKNOWN", reason: decoded.error };
	const root = objectValue(decoded.value);
	if (!root || !Array.isArray(root.sessions) || !Array.isArray(root.panes)) return { status: "UNKNOWN", reason: "INSPECT_SCHEMA_UNKNOWN" };
	const location = locateBlock(root, paneId, "");
	if (location.status === "schema") return { status: "UNKNOWN", reason: location.reason };
	if (location.status === "ambiguous") return { status: "UNKNOWN", reason: "INSPECT_BLOCK_AMBIGUOUS" };
	const rows = root.panes.map(objectValue).filter((row): row is Record<string, unknown> => row !== null && exactTernId(row.pane) === paneId);
	if (rows.length !== 1) return { status: "UNKNOWN", reason: "INSPECT_PANE_ROW_MISSING_OR_DUPLICATE" };
	const record = rows[0]!;
	if (record.exited !== null && (typeof record.exited !== "number" || !Number.isFinite(record.exited)))
		return { status: "UNKNOWN", reason: "INSPECT_PANE_SCHEMA_UNKNOWN" };
	if (typeof record.exited === "number")
		return { status: "REFUSED", code: "BLOCK_GONE", reason: `Tern block ${paneId} has exited` };
	if (location.status === "absent")
		return { status: "REFUSED", code: "PLANE_SEAT_UNBOUND", reason: `Tern block ${paneId} is not in an inspected tab` };
	if (location.status !== "ok") return { status: "UNKNOWN", reason: "INSPECT_BLOCK_UNKNOWN" };
	if (typeof record.cwd !== "string" || !isAbsolute(record.cwd)) return { status: "UNKNOWN", reason: "SESSION_FILE_OR_CWD_UNAVAILABLE" };
	const cwd = options.cwd?.trim() || record.cwd;
	if (!withinRepo(cwd, record.cwd))
		return { status: "REFUSED", code: "SEAT_CWD_MISMATCH", reason: "Tern pane cwd is outside the configured repository" };
	return { status: "FOUND", seat: { session: location.sessionName ?? String(location.sessionId), pane: `tern:${paneId}`,
		windowKey: options.windowKey?.trim() ?? "", cwd } };
}


/** Does the inspected window host a session or tab whose name or id is `name`? Read from the tree, never assumed. */
export function windowHostsName(root: Record<string, unknown>, name: string): boolean {
	if (!Array.isArray(root.sessions)) return false;
	for (const rawSession of root.sessions) {
		const session = objectValue(rawSession);
		if (!session) continue;
		if (session.name === name || String(session.id) === name) return true;
		for (const rawTab of Array.isArray(session.tabs) ? session.tabs : []) {
			const tab = objectValue(rawTab);
			if (tab && (tab.name === name || String(tab.id) === name)) return true;
		}
	}
	return false;
}

type SeatValidation =
	| { ok: true; paneId: string }
	| { ok: false; code: "PLANE_SEAT_UNBOUND" | "TERN_WINDOW_UNBOUND"; reason: string };

function validateSeat(seat: TernSeatBinding): SeatValidation {
	if (typeof seat.session !== "string" || !seat.session.trim() || typeof seat.cwd !== "string" || !isAbsolute(seat.cwd)) {
		return { ok: false, code: "PLANE_SEAT_UNBOUND", reason: "Tern seat needs a configured session and absolute repository cwd" };
	}
	// TERNADDR1 AC2: an empty key is Tern's documented default window (plane-tern.ts header); only a
	// non-string key is structurally unbound. Explicit keys verify in resolveTernWindow.
	if (typeof seat.windowKey !== "string") {
		return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: "Tern seat window key must be a string (empty means the default window)" };
	}
	if (typeof seat.pane !== "string") {
		return { ok: false, code: "PLANE_SEAT_UNBOUND", reason: "Tern pane must be an exact decimal block id or tern:<id>" };
	}
	const paneId = ternPaneId(seat.pane);
	if (paneId === null) {
		return { ok: false, code: "PLANE_SEAT_UNBOUND", reason: "Tern pane must be an exact decimal block id or tern:<id>" };
	}
	return { ok: true, paneId };
}

/** Pin the daemon connection without hardcoding a home directory: explicit
$TERN_DAEMON_SOCKET wins, else $TERN_CONFIG_DIR/daemon.sock, else the
default settings-directory socket, each only when it exists. Null leaves
the tern CLI's own fallback alone. */
export function resolveDaemonSocket(env: Record<string, string | undefined> = process.env): string | null {
	const override = env.TERN_DAEMON_SOCKET;
	if (typeof override === "string" && override.trim() !== "") return override;
	const candidates: string[] = [];
	const configDir = env.TERN_CONFIG_DIR;
	if (typeof configDir === "string" && configDir.trim() !== "") candidates.push(`${configDir}/daemon.sock`);
	const home = env.HOME;
	if (typeof home === "string" && home !== "") {
		candidates.push(`${home}/Library/Application Support/Tern/daemon.sock`);
	}
	for (const candidate of candidates) {
		try {
			if (statSync(candidate).isSocket()) return candidate;
		} catch { /* absent or unreadable: not this daemon */ }
	}
	return null;
}


/** The addressed window must list the configured session. An unscoped caller
discovers and pins the unique local desktop; a native selector still wins.
Discovery alone never authorizes a seat or a send. */
export function resolveTernWindow(
	seat: TernSeatBinding,
	io: TernObserverIo,
	env: Record<string, string | undefined> = process.env,
): TernWindowResolution {
	if (typeof seat.session !== "string" || !seat.session.trim() || typeof seat.cwd !== "string" || !isAbsolute(seat.cwd)) {
		return { ok: false, code: "PLANE_SEAT_UNBOUND", reason: "Tern seat needs a configured session and absolute repository cwd" };
	}
	if (typeof seat.pane !== "string" || ternPaneId(seat.pane) === null) {
		return { ok: false, code: "PLANE_SEAT_UNBOUND", reason: "Tern pane must be an exact decimal block id or tern:<id>" };
	}
	const socket = resolveDaemonSocket(env);
	const runEnv = ternReadEnv(socket, env);
	const explicit = typeof seat.windowKey === "string" && seat.windowKey.trim() !== "";
	let inspected: WindowInspect;
	try {
		inspected = inspectTernWindow(argv => io.run(argv, runEnv), env, "tern", explicit ? seat.windowKey : "");
	} catch {
		return { ok: false, code: "PLANE_SEAT_UNBOUND", reason: "Tern window inspection failed" };
	}
	if (!inspected.ok) return inspected;
	const { snapshot: raw, scope } = inspected;
	const decoded = parseJson(raw.out);
	const root = "error" in decoded ? null : objectValue(decoded.value);
	const paneId = ternPaneId(seat.pane)!;
	const where = root ? locateBlock(root, paneId, seat.session) : null;
	// The window qualifies when it hosts the configured session or tab (by name or id, read from the tree);
	// whether the block is in it is parseTernInspection's decision.
	const hosts = root !== null && where !== null && where.status !== "schema" && (where.status === "ok" || windowHostsName(root, seat.session));
	if (raw.code !== 0 || !hosts) {
		const why = where === null || where.status === "schema" ? "inspect snapshot unreadable"
			: where.status === "rebound" ? `block ${paneId} lives in session ${where.sessionName ?? "?"} tab ${where.tabName ?? "?"}, not the configured ${seat.session}`
			: `no session or tab named ${seat.session} in this window`;
		return { ok: false, code: "PLANE_SEAT_UNBOUND", reason: explicit ? `window key did not address a window where ${why}` : why };
	}
	return scope.key !== null ? { ok: true, kind: "key", windowKey: scope.key, daemonSocket: socket }
		: { ok: true, kind: "default", daemonSocket: socket };
}

function ternReadEnv(socket: string | null, env: Record<string, string | undefined>): Record<string, string> | undefined {
	if (socket === null && env.TERN_PANE === undefined && env.TERN_WINDOW_KEY === undefined) return undefined;
	return {
		...(socket === null ? {} : { TERN_DAEMON_SOCKET: socket }),
		...(env.TERN_PANE === undefined ? {} : { TERN_PANE: env.TERN_PANE }),
		...(env.TERN_WINDOW_KEY === undefined ? {} : { TERN_WINDOW_KEY: env.TERN_WINDOW_KEY }),
	};
}

/** Pass the native selector used to resolve this window, not the rest of the caller environment. */
export function ternWindowEnv(resolution: Extract<TernWindowResolution, { ok: true }>,
	env: Record<string, string | undefined> = {}): Record<string, string> | undefined {
	return ternReadEnv(resolution.daemonSocket, env);
}

// TERNID1: the lossless decoder lives in extensions/tern-json.ts so unbundled extensions can share it.
export { parseTernJson } from "../extensions/tern-json.ts";
import { parseTernJson } from "../extensions/tern-json.ts";
import { inspectTernWindow, ternWindowCommand, type TernWindowScope, type WindowInspect } from "./tern-native.ts";

function parseJson(raw: unknown): { value: unknown } | { error: string } {
	if (typeof raw !== "string") return { value: raw };
	try { return { value: parseTernJson(raw) }; }
	catch { return { error: "MALFORMED_JSON" }; }
}

/** Join Tern's session/tab/block tree to panes[]; never infer a target from the first window. */
export function parseTernInspection(snapshot: unknown, seat: TernSeatBinding): TernInspectionResult {
	const validation = validateSeat(seat);
	if (!validation.ok) return { status: "REFUSED", code: validation.code, reason: validation.reason };
	const paneId = validation.paneId;

	const decoded = parseJson(snapshot);
	if ("error" in decoded) return { status: "UNKNOWN", reason: decoded.error };
	const root = objectValue(decoded.value);
	if (!root || !Array.isArray(root.sessions) || !Array.isArray(root.panes)) {
		return { status: "UNKNOWN", reason: "INSPECT_SCHEMA_UNKNOWN" };
	}
	// TERNADDR1: the tab is derived from the block id; the configured session name is only checked against it.
	const where = locateBlock(root, paneId, seat.session);
	if (where.status === "schema") return { status: "UNKNOWN", reason: where.reason };
	if (where.status === "ambiguous") return { status: "UNKNOWN", reason: "INSPECT_BLOCK_AMBIGUOUS" };
	if (where.status === "rebound") {
		return { status: "REFUSED", code: "SEAT_REBOUND",
			reason: `block lives in session ${where.sessionName ?? "?"} tab ${where.tabName ?? "?"}, not the configured ${seat.session}` };
	}
	if (where.status === "absent") {
		const own = Array.isArray(root.sessions) ? root.sessions.map(objectValue).find(s => s && (s.name === seat.session || String(s.id) === seat.session)) : null;
		const sessionId = exactTernId(own?.id);
		if (!own || sessionId === null) return { status: "REFUSED", code: "SEAT_REBOUND", reason: "block is in no tab and the configured session is absent from the selected window" };
		return { status: "DEAD", sessionId, sessionName: typeof own.name === "string" ? own.name : null, paneId, cwd: null, working: false,
			exited: null, sessionFile: null, reason: "PANE_MISSING_FROM_CONFIGURED_SESSION" };
	}
	const selected = { id: where.sessionId, name: where.sessionName };
	const matchingPanes = root.panes.filter((rawPane) => exactTernId(objectValue(rawPane)?.pane) === paneId);
	if (matchingPanes.length !== 1) return { status: "UNKNOWN", reason: "INSPECT_PANE_ROW_MISSING_OR_DUPLICATE" };
	const pane = objectValue(matchingPanes[0]);
	if (!pane || typeof pane.cwd !== "string" || typeof pane.working !== "boolean"
		|| (pane.exited !== null && (typeof pane.exited !== "number" || !Number.isFinite(pane.exited)))) {
		return { status: "UNKNOWN", reason: "INSPECT_PANE_SCHEMA_UNKNOWN" };
	}
	const cwd = pane.cwd;
	if (cwd && !withinRepo(seat.cwd, cwd)) {
		return { status: "REFUSED", code: "SEAT_CWD_MISMATCH", reason: "Tern pane cwd is outside the configured repository" };
	}
	const sessionFile = pane.omp_session_file;
	if (pane.exited !== null) {
		return { status: "DEAD", sessionId: selected.id, sessionName: selected.name, paneId, cwd: cwd || null,
			working: false, exited: pane.exited, sessionFile: typeof sessionFile === "string" ? sessionFile : null, reason: "PANE_EXITED" };
	}
	if (!cwd || !isAbsolute(cwd) || typeof sessionFile !== "string" || !isAbsolute(sessionFile)) {
		return { status: "UNKNOWN", reason: "SESSION_FILE_OR_CWD_UNAVAILABLE" };
	}
	return { status: "FOUND", sessionId: selected.id, sessionName: selected.name, paneId, cwd, working: pane.working,
		exited: null, sessionFile };
}

/**
 * SENDOMP1 (ompkit-fp72.135.3.85): Tern launches its bundled OMP as `<Tern app support>/omp/versions/<semver>`, so
 * the process is named for its version. Only that absolute layout counts; a version-named binary anywhere else is
 * not OMP. No home or app-support prefix is assumed.
 */
function isTernBundledOmp(command: string): boolean {
	if (!isAbsolute(command)) return false;
	const versionDir = dirname(command);
	if (basename(versionDir) !== "versions" || basename(dirname(versionDir)) !== "omp") return false;
	const parts = basename(command).split(".");
	return parts.length === 3 && parts.every((part) => part.length > 0 && [...part].every((ch) => ch >= "0" && ch <= "9"));
}

function commandIsOmp(process: Record<string, unknown>, argv: string[]): boolean {
	const name = typeof process.name === "string" ? process.name.toLowerCase() : "";
	const executable = typeof process.executable === "string" ? basename(process.executable).toLowerCase() : "";
	const command = argv.length > 0 ? basename(argv[0]!).toLowerCase() : "";
	return name === "omp" || executable === "omp" || command === "omp" || (argv.length > 0 && isTernBundledOmp(argv[0]!));
}

/** Parse Tern's actual per-pane process result; only its foreground OMP process is accepted. */
export function parseTernProcess(snapshot: unknown, repo: string, paneId: string): TernProcessResult {
	const decoded = parseJson(snapshot);
	if ("error" in decoded) return { status: "UNKNOWN", reason: decoded.error };
	const root = objectValue(decoded.value);
	if (!root || exactTernId(root.pane) !== paneId) return { status: "UNKNOWN", reason: "PROCESS_PANE_MISMATCH" };
	const foreground = objectValue(root.foreground);
	if (!foreground || !Array.isArray(foreground.argv)) return { status: "UNKNOWN", reason: "PROCESS_SCHEMA_UNKNOWN" };
	const argv = foreground.argv as string[];
	for (const arg of argv) {
		if (typeof arg !== "string") return { status: "UNKNOWN", reason: "PROCESS_SCHEMA_UNKNOWN" };
	}
	if (!commandIsOmp(foreground, argv)) return { status: "UNKNOWN", reason: "FOREGROUND_OMP_MISSING" };
	if (typeof foreground.pid !== "number" || !Number.isSafeInteger(foreground.pid)
		|| typeof foreground.cwd !== "string" || !isAbsolute(foreground.cwd) || typeof foreground.name !== "string") {
		return { status: "UNKNOWN", reason: "FOREGROUND_OMP_SCHEMA_UNKNOWN" };
	}
	if (!withinRepo(repo, foreground.cwd)) return { status: "UNKNOWN", reason: "FOREGROUND_OMP_CWD_MISMATCH" };
	return { status: "FOUND", foreground: { pid: foreground.pid, name: foreground.name, cwd: foreground.cwd,
		argv: [...argv], started: null } };
}

function normalizeSeatPath(path: string): string {
	try { return realpathSync(path); } catch { return resolve(path); }
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseSeatRecordRaw(raw: string): SeatRecord | null {
	let decoded: unknown;
	try { decoded = parseTernJson(raw) as unknown; } catch { return null; }
	const record = objectValue(decoded);
	if (!record || record.schema !== 1) return null;
	if (!(record.pane_id === null || typeof record.pane_id === "string")) return null;
	if (typeof record.repo !== "string" || !isAbsolute(record.repo)) return null;
	if (!(record.session_id === null || typeof record.session_id === "string")) return null;
	if (!(record.session_file === null || typeof record.session_file === "string")) return null;
	if (typeof record.mode !== "string" || typeof record.tui !== "boolean") return null;
	if (typeof record.idle !== "boolean" || typeof record.has_pending_messages !== "boolean") return null;
	if (typeof record.updated_at !== "number" || !Number.isFinite(record.updated_at)) return null;
	if (record.pid !== undefined && record.pid !== null
		&& (typeof record.pid !== "number" || !Number.isInteger(record.pid))) return null;
	return record as unknown as SeatRecord;
}

/** Goal state as the seat record carries it; independent of any bounded journal window. */
export function seatRecordGoal(record: SeatRecord): SeatGoalState {
	const modes = objectValue(record.session_modes);
	const modeGoal = modes === null ? null : objectValue(modes.goal);
	const goalEvent = objectValue(record.goal);
	const eventGoal = goalEvent === null ? null : objectValue(goalEvent.goal);
	const eventState = goalEvent === null ? null : objectValue(goalEvent.state);
	const status = typeof modeGoal?.status === "string" ? modeGoal.status
		: typeof eventGoal?.status === "string" ? eventGoal.status : null;
	const objective = typeof modeGoal?.objective === "string" ? modeGoal.objective
		: typeof eventGoal?.objective === "string" ? eventGoal.objective : null;
	const goalId = typeof eventGoal?.id === "string" && eventGoal.id !== "" ? eventGoal.id
		: typeof modeGoal?.id === "string" && modeGoal.id !== "" ? modeGoal.id : null;
	const enabled = typeof eventState?.enabled === "boolean" ? eventState.enabled : null;
	if (status === "paused" || enabled === false) return { mode: "goal_paused", status, goalId, objective, paused: true };
	if (status === "active" || (enabled === true && goalId !== null)) return { mode: "goal", status, goalId, objective, paused: false };
	return { mode: "none", status, goalId: null, objective: null, paused: false };
}

/** Read the kit-seat record for one seat; identity, freshness and schema are checked before it is trusted. */
export function readSeatState(
	target: { sessionFile?: string | null; paneId?: string | null; cwd?: string | null },
	options: SeatRecordOptions = {},
): SeatRecordState {
	const env = options.env ?? process.env;
	const stateDir = options.stateDir ?? seatStateDir(options.home ?? homedir(), env);
	const read = options.readRecord ?? ((path: string) => {
		try {
			const stat = statSync(path);
			if (!stat.isFile() || stat.size > SEAT_RECORD_MAX_BYTES) return null;
			return readFileSync(path, "utf8");
		} catch {
			return null;
		}
	});
	const sessionFile = typeof target.sessionFile === "string" && target.sessionFile !== ""
		? normalizeSeatPath(target.sessionFile) : null;
	const paneId = typeof target.paneId === "string" && target.paneId !== "" ? target.paneId : null;
	const cwd = typeof target.cwd === "string" && target.cwd !== "" ? normalizeSeatPath(target.cwd) : null;
	const candidates: string[] = [];
	if (sessionFile !== null) candidates.push(seatRecordPath(stateDir, sessionFile, paneId));
	if (paneId !== null) {
		const panePath = seatRecordPath(stateDir, null, paneId);
		if (!candidates.includes(panePath)) candidates.push(panePath);
	}
	let invalid = false;
	for (const path of candidates) {
		const raw = read(path);
		if (raw === null) continue;
		const record = parseSeatRecordRaw(raw);
		if (record === null) { invalid = true; continue; }
		if (sessionFile !== null && (record.session_file === null
			|| normalizeSeatPath(record.session_file) !== sessionFile)) {
			return { status: "UNAVAILABLE", reason: "SEAT_RECORD_MISMATCH" };
		}
		if (paneId !== null && record.pane_id !== paneId) return { status: "UNAVAILABLE", reason: "SEAT_RECORD_MISMATCH" };
		if (cwd !== null && normalizeSeatPath(record.repo) !== cwd) {
			return { status: "UNAVAILABLE", reason: "SESSION_CWD_MISMATCH" };
		}
		const now = options.now ? options.now() : Date.now();
		const maxAgeMs = options.maxAgeMs ?? SEAT_RECORD_STALE_MS;
		if (maxAgeMs >= 0 && now - record.updated_at > maxAgeMs) {
			return { status: "UNAVAILABLE", reason: "SEAT_RECORD_STALE" };
		}
		const busy = record.idle === false || record.has_pending_messages === true;
		return { status: "OK", record, recordPath: path, goal: seatRecordGoal(record), idle: !busy, busy };
	}
	return { status: "UNAVAILABLE", reason: invalid ? "SEAT_RECORD_INVALID" : "SEAT_RECORD_UNAVAILABLE" };
}

export type SessionLeaseResult =
	| { status: "HELD" | "FREE" | "UNKNOWN"; held: string[]; unknown: string[]; reason: string | null }
	| { status: "UNAVAILABLE"; reason: string };

/** Offline liveness read through the installed omp CLI: does a live omp process hold this session's lease? */
export function readSessionLease(
	io: Pick<TernObserverIo, "run">,
	sessionId: string,
	env?: Record<string, string>,
): SessionLeaseResult {
	if (typeof sessionId !== "string" || sessionId === "") return { status: "UNAVAILABLE", reason: "SESSION_ID_UNAVAILABLE" };
	const result = runCommand(io, ["omp", "session", "lease", "--json", "--", sessionId], "session_lease", env);
	if ("error" in result) return { status: "UNAVAILABLE", reason: result.error };
	const parsed = objectValue(result.value);
	if (parsed === null || !isStringArray(parsed.held) || !isStringArray(parsed.unknown)) {
		return { status: "UNAVAILABLE", reason: "SESSION_LEASE_MALFORMED" };
	}
	if (parsed.held.includes(sessionId)) return { status: "HELD", held: [...parsed.held], unknown: [...parsed.unknown], reason: null };
	if (parsed.unknown.includes(sessionId)) return { status: "UNKNOWN", held: [...parsed.held], unknown: [...parsed.unknown], reason: "SESSION_LEASE_UNKNOWN" };
	return { status: "FREE", held: [...parsed.held], unknown: [...parsed.unknown], reason: null };
}

function sessionFingerprint(io: TernObserverIo, path: string): { sha: string; bytes: number } | null {
	const view = readSessionView(io, path);
	return view === null ? null : { sha: view.sha256, bytes: view.fileSize };
}

function unknownObservation(reason: string): TernObservation {
	return { state: "UNKNOWN", working: null, oracleBusy: null, sessionFile: null, sessionSha: null,
		sessionCursorBytes: null, sessionLeafId: null, fg: null, runtimeBinding: null, evidence: [], reason, goal: null };
}

export interface TernObserveOptions {
	turnInFlightIsBusy?: boolean;
	env?: Record<string, string | undefined>;
	home?: string;
	stateDir?: string;
	now?: () => number;
}

/** Classify only agreement between Tern's live flag and the seat record's idle oracle. */
export function classifyTernObservation(
	inspection: TernInspectionResult,
	process: TernProcessResult,
	state: SeatRecordState,
	_opts: TernObserveOptions = {},
): TernObservation {
	if (inspection.status === "DEAD") {
		return { state: "DEAD", working: false, oracleBusy: null, sessionFile: inspection.sessionFile,
			sessionSha: null, sessionCursorBytes: null, sessionLeafId: null, fg: null, runtimeBinding: null,
			evidence: ["tern-inspect"], reason: inspection.reason, goal: null };
	}
	if (inspection.status !== "FOUND") return unknownObservation(inspection.status === "REFUSED" ? inspection.code : inspection.reason);
	if (process.status !== "FOUND") return unknownObservation(process.reason);
	if (state.status !== "OK") {
		return { state: "UNKNOWN", working: inspection.working, oracleBusy: null, sessionFile: inspection.sessionFile,
			sessionSha: null, sessionCursorBytes: null, sessionLeafId: null, fg: process.foreground, runtimeBinding: null,
			evidence: ["tern-inspect", "tern-process", "seat-record"], reason: state.reason, goal: null };
	}
	if (normalizeSeatPath(state.record.repo) !== normalizeSeatPath(inspection.cwd)) return unknownObservation("SESSION_CWD_MISMATCH");
	if (state.record.session_file === null
		|| normalizeSeatPath(state.record.session_file) !== normalizeSeatPath(inspection.sessionFile)) {
		return unknownObservation("SESSION_FILE_MISMATCH");
	}
	const sessionUuid = state.record.session_id;
	if (typeof sessionUuid !== "string" || sessionUuid === "") {
		return { state: "UNKNOWN", working: inspection.working, oracleBusy: state.busy, sessionFile: inspection.sessionFile,
			sessionSha: null, sessionCursorBytes: null, sessionLeafId: null, fg: process.foreground, runtimeBinding: null,
			evidence: ["tern-inspect", "tern-process", "seat-record"], reason: "SESSION_ID_UNAVAILABLE", goal: state.goal };
	}
	const oracleBusy = state.busy;
	if (inspection.working !== oracleBusy) {
		return { state: "UNKNOWN", working: inspection.working, oracleBusy,
			sessionFile: inspection.sessionFile, sessionSha: null, sessionCursorBytes: null,
			sessionLeafId: null, fg: process.foreground, runtimeBinding: null,
			evidence: ["tern-inspect", "tern-process", "seat-record"], reason: "WORKING_ORACLE_DISAGREEMENT", goal: state.goal };
	}
	if (process.foreground.started === null) {
		return { state: "UNKNOWN", working: inspection.working, oracleBusy,
			sessionFile: inspection.sessionFile, sessionSha: null, sessionCursorBytes: null,
			sessionLeafId: null, fg: process.foreground, runtimeBinding: null,
			evidence: ["tern-inspect", "tern-process", "seat-record"], reason: "FOREGROUND_INCARNATION_UNAVAILABLE", goal: state.goal };
	}
	const runtimeBinding: TernRuntimeBinding = {
		sessionId: inspection.sessionId, sessionFile: inspection.sessionFile, sessionUuid,
		paneId: inspection.paneId, foregroundPid: process.foreground.pid, foregroundName: process.foreground.name,
		foregroundStarted: process.foreground.started, foregroundArgv: [...process.foreground.argv], cwd: inspection.cwd,
	};
	return { state: inspection.working ? "BUSY" : "IDLE", working: inspection.working, oracleBusy,
		sessionFile: inspection.sessionFile, sessionSha: null, sessionCursorBytes: null,
		sessionLeafId: null, fg: process.foreground, runtimeBinding,
		evidence: ["tern-inspect", "tern-process", "seat-record"], reason: null, goal: state.goal };
}
function sameRuntime(left: TernRuntimeBinding, right: TernRuntimeBinding): boolean {
	if (left.foregroundArgv.length !== right.foregroundArgv.length) return false;
	for (let index = 0; index < left.foregroundArgv.length; index++) {
		if (left.foregroundArgv[index] !== right.foregroundArgv[index]) return false;
	}
	return left.sessionId === right.sessionId && left.sessionFile === right.sessionFile && left.sessionUuid === right.sessionUuid
		&& left.paneId === right.paneId && left.foregroundPid === right.foregroundPid
		&& left.foregroundName === right.foregroundName && left.foregroundStarted === right.foregroundStarted
		&& left.cwd === right.cwd;
}


function runCommand(
	io: Pick<TernObserverIo, "run">,
	argv: string[],
	operation: string,
	env?: Record<string, string>,
): { value: unknown } | { error: string } {
	try {
		const result = io.run(argv, env);
		if (result.code !== 0) return { error: `${operation.toUpperCase()}_FAILED` };
		try { return { value: parseTernJson(result.out) }; }
		catch { return { error: `${operation.toUpperCase()}_MALFORMED_JSON` }; }
	} catch {
		return { error: `${operation.toUpperCase()}_FAILED` };
	}
}

function runTextCommand(
	io: Pick<TernObserverIo, "run">,
	argv: string[],
	operation: string,
	env?: Record<string, string>,
): { value: string } | { error: string } {
	try {
		const result = io.run(argv, env);
		return result.code === 0 ? { value: result.out } : { error: `${operation.toUpperCase()}_FAILED` };
	} catch {
		return { error: `${operation.toUpperCase()}_FAILED` };
	}
}

/** `ps -o lstart= -o command=`: five lstart fields, then argv joined by single spaces, then (with `e`) the
 * environment. argv is matched as one joined string, so an argv[0] with its own space (Tern's bundled OMP under
 * "Application Support", SENDOMP1) still matches, and nothing inside argv is ever read as environment. */
function parseProcessStart(text: string, expectedArgv: readonly string[]): { started: string; agentName: string | null } | null {
	const line = text.trim();
	const lstart: string[] = [];
	let at = 0;
	while (lstart.length < 5) {
		while (line[at] === " ") at++;
		if (at >= line.length) return null;
		const end = line.indexOf(" ", at);
		const stop = end < 0 ? line.length : end;
		lstart.push(line.slice(at, stop));
		at = stop;
	}
	while (line[at] === " ") at++;
	const command = expectedArgv.join(" ");
	if (!line.startsWith(command, at)) return null;
	at += command.length;
	if (at < line.length && line[at] !== " ") return null;
	const started = lstart.join(" ");
	let agentName: string | null = null;
	let agentNameSeen = false;
	for (const field of line.slice(at).split(" ")) {
		if (!field.startsWith("AGENT_NAME=")) continue;
		if (agentNameSeen) return { started, agentName: null };
		agentNameSeen = true;
		const value = field.slice("AGENT_NAME=".length);
		agentName = value.length > 0 ? value : null;
	}
	return { started, agentName };
}

function addProcessStart(io: Pick<TernObserverIo, "run">, process: TernProcessResult): TernProcessResult {
	if (process.status !== "FOUND") return process;
	const result = runTextCommand(io, ["/bin/ps", "eww", "-p", String(process.foreground.pid), "-o", "lstart=", "-o", "command="],
		"process_start", { LC_ALL: "C" });
	if ("error" in result) return { status: "UNKNOWN", reason: result.error };
	const identity = parseProcessStart(result.value, process.foreground.argv);
	if (identity === null) return { status: "UNKNOWN", reason: "FOREGROUND_INCARNATION_UNAVAILABLE" };
	return { status: "FOUND", foreground: { ...process.foreground, started: identity.started, agentName: identity.agentName } };
}

/** Observe only the foreground OMP incarnation, without returning its environment. */
export function readTernForegroundSync(io: Pick<TernObserverIo, "run">, paneId: string, scope: TernWindowScope): TernProcessResult {
	const result = runCommand(io, ternWindowCommand(scope, "process", paneId, "--json"), "process");
	return "error" in result ? { status: "UNKNOWN", reason: result.error }
		: addProcessStart(io, parseTernProcess(result.value, "/", paneId));
}


export function defaultTernIo(): TernObserverIo {
	return {
		run(argv, env) {
			try {
				// Merge overrides into the live environment: a bare {env} would
				// wipe PATH and break binary lookup (ompkit-kdbz.2.16: the
				// resolved TERN_DAEMON_SOCKET must ride along, not alone).
				const child = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8", timeout: PROCESS_TIMEOUT_MS,
					maxBuffer: COMMAND_MAX_BUFFER, ...(env ? { env: { ...process.env, ...env } } : {}) });
				return { code: child.status ?? 1, out: String(child.stdout ?? "") };
			} catch {
				return { code: 1, out: "" };
			}
		},
		readSessionFile(path) {
			try {
				const before = statSync(path);
				if (!before.isFile() || before.size > MAX_SESSION_BYTES) return null;
				const text = readFileSync(path, "utf8");
				const after = statSync(path);
				if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
					|| before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return null;
				return text;
			} catch { return null; }
		},
		readSessionTail(path, proof, policy) {
			return policy === "bounded" ? readSessionTail(path, SESSION_TAIL_WINDOW_BYTES, proof) : readAnchoredSessionTail(path, proof);
		},
		readSeatRecord(path) {
			try {
				const stat = statSync(path);
				if (!stat.isFile() || stat.size > SEAT_RECORD_MAX_BYTES) return null;
				return readFileSync(path, "utf8");
			} catch { return null; }
		},
		wait(ms) { return new Promise<void>((resolve) => setTimeout(resolve, ms)); },
	};
}

/** Parse-layer marker for a seat resolved to Tern's documented default
window (parse-only; send argv comes from the resolution kind, never from
this string, so it can never reach --window). */
const RESOLVED_DEFAULT_WINDOW = "tern-default-window";

function observationFromReads(
	seat: TernSeatBinding,
	io: TernObserverIo,
	resolution: Extract<TernWindowResolution, { ok: true }>,
	opts: TernObserveOptions,
): TernObservation {
	const scope = { binary: "tern", key: resolution.kind === "key" ? resolution.windowKey : null };
	const windowEnv = ternWindowEnv(resolution, opts.env);
	// The pure parser requires a nonempty key. The marker only reaches the parser, never native argv.
	const addressed = { ...seat, windowKey: scope.key || RESOLVED_DEFAULT_WINDOW };
	const firstInspect = runCommand(io, ternWindowCommand(scope, "inspect", "--json"), "inspect", windowEnv);
	if ("error" in firstInspect) return unknownObservation(firstInspect.error);
	const inspection = parseTernInspection(firstInspect.value, addressed);
	if (inspection.status === "DEAD") {
		return { state: "DEAD", working: false, oracleBusy: null, sessionFile: inspection.sessionFile,
			sessionSha: null, sessionCursorBytes: null, sessionLeafId: null, fg: null, runtimeBinding: null,
			evidence: ["tern-inspect"], reason: inspection.reason, goal: null };
	}
	if (inspection.status !== "FOUND") return unknownObservation(inspection.status === "REFUSED" ? inspection.code : inspection.reason);
	const processJson = runCommand(io, ternWindowCommand(scope, "process", String(inspection.paneId), "--json"), "process", windowEnv);
	if ("error" in processJson) return unknownObservation(processJson.error);
	const process = addProcessStart(io, parseTernProcess(processJson.value, seat.cwd, inspection.paneId));
	if (process.status !== "FOUND") return unknownObservation(process.reason);
	const readOptions: SeatRecordOptions = {
		env: opts.env ?? process.env,
		...(opts.home !== undefined ? { home: opts.home } : {}),
		...(opts.stateDir !== undefined ? { stateDir: opts.stateDir } : {}),
		...(opts.now !== undefined ? { now: opts.now } : {}),
		...(io.readSeatRecord !== undefined ? { readRecord: (path: string) => io.readSeatRecord!(path) } : {}),
	};
	const target = { sessionFile: inspection.sessionFile, paneId: inspection.paneId, cwd: inspection.cwd };
	const state = readSeatState(target, readOptions);
	const beforePrint = state.status === "OK" ? sessionFingerprint(io, inspection.sessionFile) : null;
	const classified = classifyTernObservation(inspection, process, state, opts);
	if (classified.state !== "IDLE" && classified.state !== "BUSY") return classified;
	const observation: TernObservation = {
		...classified,
		sessionSha: beforePrint?.sha ?? null,
		sessionCursorBytes: beforePrint?.bytes ?? null,
	};
	const secondInspect = runCommand(io, ternWindowCommand(scope, "inspect", "--json"), "inspect", windowEnv);
	if ("error" in secondInspect) return unknownObservation(secondInspect.error);
	const inspectionAfter = parseTernInspection(secondInspect.value, addressed);
	if (inspectionAfter.status !== "FOUND") return unknownObservation("OBSERVATION_CHANGED_DURING_READ");
	if (inspectionAfter.sessionFile !== inspection.sessionFile || inspectionAfter.cwd !== inspection.cwd) {
		return unknownObservation("OBSERVATION_CHANGED_DURING_READ");
	}
	const processAfterJson = runCommand(io, ternWindowCommand(scope, "process", String(inspectionAfter.paneId), "--json"), "process", windowEnv);
	if ("error" in processAfterJson) return unknownObservation(processAfterJson.error);
	const processAfter = addProcessStart(io, parseTernProcess(processAfterJson.value, seat.cwd, inspectionAfter.paneId));
	if (processAfter.status !== "FOUND") return unknownObservation(processAfter.reason);
	if (processAfter.foreground.started === null) return unknownObservation("FOREGROUND_INCARNATION_UNAVAILABLE");
	const stateAfter = readSeatState(
		{ sessionFile: inspectionAfter.sessionFile, paneId: inspectionAfter.paneId, cwd: inspectionAfter.cwd },
		readOptions,
	);
	if (stateAfter.status !== "OK" || state.status !== "OK"
		|| stateAfter.record.session_id !== state.record.session_id
		|| stateAfter.record.session_file !== state.record.session_file
		|| stateAfter.idle !== state.idle || stateAfter.busy !== state.busy) {
		return unknownObservation("SESSION_CHANGED_DURING_READ");
	}
	const afterPrint = sessionFingerprint(io, inspectionAfter.sessionFile);
	if ((beforePrint === null) !== (afterPrint === null)
		|| (beforePrint !== null && afterPrint !== null && beforePrint.sha !== afterPrint.sha)) {
		return unknownObservation("SESSION_CHANGED_DURING_READ");
	}
	const afterBinding: TernRuntimeBinding = {
		sessionId: inspectionAfter.sessionId, sessionFile: inspectionAfter.sessionFile, sessionUuid: stateAfter.record.session_id!,
		paneId: inspectionAfter.paneId, foregroundPid: processAfter.foreground.pid,
		foregroundName: processAfter.foreground.name, foregroundStarted: processAfter.foreground.started,
		foregroundArgv: [...processAfter.foreground.argv], cwd: inspectionAfter.cwd,
	};
	if (observation.fg?.agentName !== processAfter.foreground.agentName) return unknownObservation("SEAT_REBOUND");
	if (!sameRuntime(observation.runtimeBinding!, afterBinding) || observation.working !== inspectionAfter.working) {
		return unknownObservation("OBSERVATION_CHANGED_DURING_READ");
	}
	return observation;
}

/** Observe one window-resolved Tern seat; missing evidence is never IDLE.
The window resolves (and re-resolves per call) before any read; an
unresolvable seat is UNKNOWN with its refusal code, never observed blind. */
export async function observeTernSeat(seat: TernSeatBinding, io: TernObserverIo = defaultTernIo(),
	opts: TernObserveOptions = {}): Promise<TernObservation> {
	const window = resolveTernWindow(seat, io, opts.env);
	if (!window.ok) return unknownObservation(window.code);
	for (let retry = 0; retry <= OBSERVE_RETRIES; retry++) {
		const observation = observationFromReads(seat, io, window, opts);
		if (observation.reason !== "WORKING_ORACLE_DISAGREEMENT") return observation;
		if (retry < OBSERVE_RETRIES) await io.wait(OBSERVE_RETRY_MS);
		else return { ...observation, reason: "WORKING_ORACLE_DISAGREEMENT_AFTER_RETRIES" };
	}
	return unknownObservation("OBSERVATION_UNAVAILABLE");
}

/** Validate the exact Agent Mail recipient and current runtime incarnation for a Tern seat. */
export async function identifyTernSeat(seat: TernSeatBinding, io: TernObserverIo = defaultTernIo(),
	opts: TernObserveOptions = {}): Promise<TernIdentityResult> {
	const window = resolveTernWindow(seat, io, opts.env);
	if (!window.ok) return { status: "REFUSED", code: window.code, reason: window.reason, agent: null,
		binding: null, cwdOk: false, runtimeBinding: null };
	const observation = await observeTernSeat(seat, io, opts);
	if (observation.state === "DEAD") return { status: "REFUSED", code: "PLANE_SEAT_UNBOUND", reason: "Tern pane is dead",
		agent: null, binding: null, cwdOk: false, runtimeBinding: null };
	if (observation.state !== "IDLE" && observation.state !== "BUSY") {
		const reason = observation.reason ?? "Tern identity observation unavailable";
		if (reason === "OBSERVATION_CHANGED_DURING_READ" || reason === "SESSION_CHANGED_DURING_READ") {
			return { status: "REFUSED", code: "SEAT_REBOUND", reason, agent: null, binding: null,
				cwdOk: false, runtimeBinding: observation.runtimeBinding };
		}
		if (reason === "SESSION_CWD_MISMATCH") {
			return { status: "REFUSED", code: "PLANE_SEAT_UNBOUND", reason, agent: null, binding: null,
				cwdOk: false, runtimeBinding: observation.runtimeBinding };
		}
		if (reason === "PLANE_SEAT_UNBOUND" || reason === "TERN_WINDOW_UNBOUND" || reason === "SEAT_REBOUND"
			|| reason === "SEAT_CWD_MISMATCH" || reason === "FOREGROUND_OMP_MISSING"
			|| reason === "FOREGROUND_OMP_AMBIGUOUS") {
			return { status: "REFUSED", code: reason, reason, agent: null, binding: null, cwdOk: false,
				runtimeBinding: observation.runtimeBinding };
		}
		return { status: "UNKNOWN", reason, agent: null, binding: null, cwdOk: false, runtimeBinding: null };
	}
	const paneId = ternPaneId(seat.pane)!;
	// WAKEWINDOW1-R: macOS `ps eww` omits another process's environment, so a live target's AGENT_NAME is often
	// unreadable (null). The exact pane+project Agent Mail row then names the seat, never upgraded to runtime-verified;
	// a readable AGENT_NAME must still agree with it.
	const targetAgent = observation.fg?.agentName ?? null;
	if (typeof seat.identityProject !== "string" || !isAbsolute(seat.identityProject)) {
		return { status: "REFUSED", code: "PLANE_SEAT_UNBOUND",
			reason: "caller Agent Mail project is unavailable", agent: null, binding: null,
			cwdOk: false, runtimeBinding: observation.runtimeBinding };
	}
	const projectKey = resolve(seat.identityProject);
	const resolution = runCommand(io, ["am", "agents", "resolve-pane", "--project", projectKey,
		"--pane", `tern:${paneId}`, "--json"], "agent_resolution");
	if ("error" in resolution) return { status: "REFUSED", code: "PLANE_SEAT_UNBOUND", reason: "Agent Mail identity did not resolve",
		agent: null, binding: null, cwdOk: false, runtimeBinding: observation.runtimeBinding };
	const row = objectValue(resolution.value);
	if (!row || typeof row.agent_name !== "string" || !row.agent_name
		|| row.pane_id !== `tern:${paneId}` || row.project_key !== projectKey
		|| (row.binding !== "verified-live" && row.binding !== "legacy-unverified")) {
		return { status: "REFUSED", code: "PLANE_SEAT_UNBOUND",
			reason: "Agent Mail identity does not bind this exact Tern pane and project",
			agent: null, binding: typeof row?.binding === "string" ? row.binding : null, cwdOk: false,
			runtimeBinding: observation.runtimeBinding };
	}
	// The exact pane and project resolved; a different target runtime name is a rebound, not an absent seat.
	if (targetAgent !== null && row.agent_name !== targetAgent) {
		return { status: "REFUSED", code: "SEAT_REBOUND",
			reason: "Target AGENT_NAME differs from the resolved Agent Mail identity", agent: null,
			binding: row.binding, cwdOk: false, runtimeBinding: observation.runtimeBinding };
	}
	const binding = row.binding === "legacy-unverified" && targetAgent !== null ? "runtime-verified" : row.binding;
	return { status: "IDENTIFIED", agent: row.agent_name, binding, cwdOk: true,
		runtimeBinding: observation.runtimeBinding! };
}

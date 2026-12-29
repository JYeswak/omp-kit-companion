/**
 * fleet-respawn (ompkit-xa5s.6, ompkit-5197gm.22): after a plugin relink, running panes keep
 * loading the old extensions until they respawn. This module never touches a
 * pane that is busy, frozen, dirty, holding reservations, or missing its
 * session file: those are reported, never acted on.
 *
 * Identity is the kit-seat record (TERN_PANE + session file) joined to the
 * `tern inspect` block fields (`omp_session_file`, `working`, `quiet_ms`); the
 * process table is used only for pane-pid membership and start time, never for
 * identity, and no lock-file census identifies a session.
 *
 * Two phases share one row builder. reportStalePanes is read-only: it lists
 * every pane with its staleness verdict. respawnPanes acts only on explicitly
 * named panes with apply=true, strictly serially (one pane fully verified
 * before the next starts), and only when a fresh re-read still says READY.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { SEAT_AGENT_IDENTITY_SCHEMA, seatAgentBinding, seatAgentIdentityPath, seatAgentName, seatStateDir, type SeatRecord } from "../extensions/kit-seat.ts";
import { parseTernJson } from "../extensions/tern-json.ts";
import { readLocalArtifact, strictJson } from "./kitlib/artifact.ts";
import { isRecord } from "./type-guards.ts";
import { composerHasText } from "./send.ts";
import { paneIsBusy } from "./fleet-watch.ts";
import type { FleetIo, FleetProcess } from "./fleet-flywheel-doctor.ts";
import { gateFleetWake, livesetProject } from "./fleet-liveset.ts";
import type { LivesetRefusal } from "./fleet-liveset.ts";
import { defaultTernIo, parseTernProcess, readSeatState, SEAT_RECORD_STALE_MS, ternPaneId } from "./plane-tern.ts";
import { inspectTernWindow, ternWindowCommand as ternWindowArgv } from "./tern-native.ts";
export type RespawnVerdict =
	| "READY"
	| "SKIP-BUSY"
	| "SKIP-FROZEN"
	| "SKIP-DIRTY"
	| "SKIP-HOLDS"
	| "SKIP-NOSESSION"
	| "SKIP-FRESH";

export interface RespawnRow {
	pane: string;
	id: string;
	profile: string | null;
	ompPid: number | null;
	ompStartedAt: string | null;
	stale: boolean;
	idle: boolean;
	sessionFile: string | null;
	holds: string[];
	composerDraft: boolean;
	quietMs: number | null;
	verdict: RespawnVerdict;
	reason: string;
}

export interface RespawnReport {
	panes: RespawnRow[];
	applied: boolean;
}

/** One fresh seat record plus the agent name its bound identity sidecar publishes. */
export interface SeatRecordBinding {
	record: SeatRecord;
	recordPath: string;
	agent: string | null;
}

/** Seams the live CLI wires to real tmux/ps/Agent Mail; tests stub all three. */
export interface RespawnDeps {
	/** Fresh kit-seat records; identity is the record joined to `tern inspect`. */
	seatRecords(): SeatRecordBinding[];
	/** One live `tern inspect --json` snapshot (parsed JSON or raw text). */
	inspect(): unknown | null;
	/** Foreground omp argv for a Tern block (`tern process --json`), or null. */
	launchArgv(ternPane: string, repo: string): string[] | null;
	/** Process start epoch ms per pid; start time only, never identity. */
	psStartMs(pids: readonly number[]): Map<number, number | null>;
	/** Exclusive reservation descriptions held by an agent; empty when none. */
	exclusiveHolds(agent: string): string[];
}

const PANE_FORMAT = "#{session_name}\t#{window_index}\t#{pane_index}\t#{pane_pid}\t#{pane_id}\t#{pane_current_path}";

interface Pane {
	session: string;
	window: number;
	pane: number;
	pid: number;
	id: string;
	cwd: string;
}

interface InspectPane {
	pane: string;
	cwd: string;
	exited: number | null;
	working: boolean;
	quietMs: number | null;
	sessionFile: string | null;
}

interface RespawnPlanRow extends RespawnRow {
	ternPane: string | null;
	launchArgv: string[] | null;
	agent: string | null;
}

/** Parse elapsed time ([[dd-]hh:]mm:ss) into milliseconds. */
export function parsePsElapsed(text: string): number | null {
	const trimmed = text.trim();
	if (trimmed.length === 0) return null;
	let days = 0;
	let rest = trimmed;
	const dash = rest.indexOf("-");
	if (dash >= 0) {
		const parsed = Number(rest.slice(0, dash));
		if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
		days = parsed;
		rest = rest.slice(dash + 1);
	}
	const parts = rest.split(":").map((part) => Number(part));
	if (parts.some((part) => !Number.isSafeInteger(part) || part < 0)) return null;
	if (parts.length === 3) return (((days * 24 + parts[0]!) * 60 + parts[1]!) * 60 + parts[2]!) * 1000;
	if (parts.length === 2) return (days * 86400 + parts[0]! * 60 + parts[1]!) * 1000;
	return null;
}

/**
 * POSIX shell-word split over a pinned subset: whitespace separation with
 * single/double quotes and backslash escapes. Anything else shell-active
 * ($, backtick, parens, angle brackets) or an unterminated quote returns
 * null so the respawn refuses instead of rebuilding a mangled argv
 * (FrostyStream 01:13: a suffix match launched fresh sessions). Tested for
 * quoted, escaped, nested, heredoc, substitution and prefix-plus-junk inputs.
 */
export function splitArgv(command: string): string[] | null {
	const words: string[] = [];
	let current = "";
	let quote: string | null = null;
	let escaped = false;
	let tainted = false;
	for (const character of command) {
		if (escaped) {
			current += character;
			escaped = false;
			continue;
		}
		if (character === "\\" && quote !== "'") {
			escaped = true;
			continue;
		}
		if (quote !== null) {
			if (character === quote) quote = null;
			else current += character;
			continue;
		}
		if (character === "'" || character === '"') {
			quote = character;
			continue;
		}
		if (character === "$" || character === "`" || character === "(" || character === ")" || character === "<" || character === ">") {
			tainted = true;
		}
		if (character === " " || character === "\t") {
			if (current.length > 0) {
				words.push(current);
				current = "";
			}
			continue;
		}
		current += character;
	}
	if (quote !== null) return null;
	if (escaped) current += "\\";
	if (current.length > 0) words.push(current);
	if (tainted) return null;
	return words;
}

/** Quote one argv word for sh -lc; exact quoting is a safety property. */
export function shellQuote(value: string): string {
	return `'${value.split("'").join("'\\''")}'`;
}

/**
 * SEATACTOR1 (ompkit-ke51v): a relaunched seat shell carries its br author identity, because br falls back to the
 * OS user when neither --author/--actor nor BD_ACTOR/BEADS_ACTOR is set. A missing seat name refuses the launch
 * rather than rendering an environment that would attribute the seat's writes to the OS user.
 */
export function renderSeatLaunchCommand(agent: string | null, argv: readonly string[]): string | null {
	const name = agent?.trim() ?? "";
	if (name === "" || name.includes("\n")) return null;
	return `export AGENT_NAME=${shellQuote(name)} BD_ACTOR=${shellQuote(name)} BEADS_ACTOR=${shellQuote(name)}; ${argv.map(shellQuote).join(" ")}`;
}

function parsePanes(text: string): Pane[] {
	const panes: Pane[] = [];
	for (const line of text.split("\n")) {
		const [session, window, pane, pid, id, cwd] = line.split("\t");
		if (!session || window === undefined || pane === undefined || pid === undefined || !id || cwd === undefined) continue;
		const parsed = { session, window: Number(window), pane: Number(pane), pid: Number(pid), id, cwd };
		if ([parsed.window, parsed.pane, parsed.pid].every(Number.isSafeInteger)) panes.push(parsed);
	}
	return panes;
}

function normalizePath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function samePath(left: string, right: string): boolean {
	return normalizePath(left) === normalizePath(right);
}

function objectValue(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown> : null;
}

/** Read the `tern inspect` pane rows; a malformed row refuses the whole snapshot. */
function parseInspectPanes(snapshot: unknown): InspectPane[] | null {
	let decoded: unknown = snapshot;
	if (typeof snapshot === "string") {
		try {
			decoded = parseTernJson(snapshot) as unknown;
		} catch {
			return null;
		}
	}
	const root = objectValue(decoded);
	if (!root || !Array.isArray(root.panes)) return null;
	const panes: InspectPane[] = [];
	for (const raw of root.panes) {
		const row = objectValue(raw);
		if (!row) return null;
		const pane = typeof row.pane === "number" || typeof row.pane === "string" ? ternPaneId(String(row.pane)) : null;
		if (pane === null) return null;
		if (typeof row.cwd !== "string" || !isAbsolute(row.cwd)) return null;
		if (!(row.exited === null || (typeof row.exited === "number" && Number.isFinite(row.exited)))) return null;
		if (typeof row.working !== "boolean") return null;
		if (!(row.quiet_ms === null || (typeof row.quiet_ms === "number" && Number.isFinite(row.quiet_ms) && row.quiet_ms >= 0))) return null;
		const sessionFile = row.omp_session_file;
		if (!(sessionFile === null || (typeof sessionFile === "string" && isAbsolute(sessionFile)))) return null;
		panes.push({ pane, cwd: row.cwd, exited: row.exited, working: row.working,
			quietMs: row.quiet_ms, sessionFile });
	}
	return panes;
}

/** Pane pid subtree from pid/ppid membership only; never process args or environment. */
function subtreePids(root: number, processes: FleetProcess[]): Set<number> {
	const children = new Map<number, number[]>();
	for (const process of processes) {
		const list = children.get(process.ppid) ?? [];
		list.push(process.pid);
		children.set(process.ppid, list);
	}
	const seen = new Set<number>([root]);
	const queue = [root];
	for (let index = 0; index < queue.length; index += 1) {
		for (const child of children.get(queue[index]!) ?? []) {
			if (seen.has(child)) continue;
			seen.add(child);
			queue.push(child);
		}
	}
	return seen;
}

function seatForPane(records: SeatRecordBinding[], pane: Pane, processes: FleetProcess[]): { binding: SeatRecordBinding } | { reason: string } {
	const subtree = subtreePids(pane.pid, processes);
	const matches = records.filter(({ record }) =>
		record.pid !== null && Number.isSafeInteger(record.pid) && record.pid > 1
		&& subtree.has(record.pid) && samePath(record.repo, pane.cwd));
	if (matches.length === 0) return { reason: `no fresh seat record for pane pid ${pane.pid}; reported only` };
	if (matches.length > 1) return { reason: `ambiguous seat records for pane pid ${pane.pid}; reported only` };
	return { binding: matches[0]! };
}

function joinInspect(record: SeatRecord, panes: InspectPane[] | null, pane: Pane, now: number): { ok: true; inspect: InspectPane } | { ok: false; reason: string } {
	if (panes === null) return { ok: false, reason: "tern inspect snapshot unreadable; reported only" };
	const paneId = record.pane_id === null ? null : ternPaneId(record.pane_id);
	if (paneId === null) return { ok: false, reason: "seat record has no Tern pane id; reported only" };
	if (typeof record.updated_at !== "number" || !Number.isFinite(record.updated_at)
		|| now - record.updated_at > SEAT_RECORD_STALE_MS) {
		return { ok: false, reason: "seat record is stale; reported only" };
	}
	const rows = panes.filter((entry) => entry.pane === paneId);
	if (rows.length !== 1) return { ok: false, reason: `Tern inspect has ${rows.length} rows for block ${paneId}; reported only` };
	const inspected = rows[0]!;
	if (inspected.exited !== null) return { ok: false, reason: `Tern block ${paneId} has exited; reported only` };
	if (!samePath(inspected.cwd, record.repo) || !samePath(inspected.cwd, pane.cwd)) {
		return { ok: false, reason: `Tern block ${paneId} cwd does not match the seat record and pane; reported only` };
	}
	if (record.session_file !== null && inspected.sessionFile !== null
		&& !samePath(record.session_file, inspected.sessionFile)) {
		return { ok: false, reason: `Tern block ${paneId} session file disagrees with the seat record; reported only` };
	}
	return { ok: true, inspect: inspected };
}

function profileOf(args: readonly string[]): string | null {
	for (let index = 0; index + 1 < args.length; index += 1) {
		if (args[index] === "--profile") return args[index + 1] ?? null;
	}
	return null;
}

function withResumeArgv(args: string[], sessionFile: string): string[] | null {
	if (args.length === 0 || sessionFile.length === 0) return null;
	let head = args;
	if (head.slice(-4).join(" ") === "; exec zsh -l") head = head.slice(0, -4);
	const resumeAt = head.findIndex((word) => word === "--resume");
	if (resumeAt >= 0) head = [...head.slice(0, resumeAt), "--resume", sessionFile, ...head.slice(resumeAt + 2)];
	else head = [...head, "--resume", sessionFile];
	return [...head, ";", "exec", "zsh", "-l"];
}

function buildRow(
	io: FleetIo,
	deps: RespawnDeps,
	pane: Pane,
	relinkAtMs: number | null,
	linkNote: string,
	processes: FleetProcess[],
	records: SeatRecordBinding[],
): RespawnPlanRow {
	const label = `${pane.session}:${pane.window}.${pane.pane}`;
	const base: RespawnPlanRow = {
		pane: label,
		id: pane.id,
		profile: null,
		ompPid: null,
		ompStartedAt: null,
		stale: false,
		idle: false,
		sessionFile: null,
		holds: [],
		composerDraft: false,
		quietMs: null,
		verdict: "SKIP-FROZEN",
		reason: "",
		ternPane: null,
		launchArgv: null,
		agent: null,
	};
	const found = seatForPane(records, pane, processes);
	if ("reason" in found) return { ...base, reason: found.reason };
	const { record, agent } = found.binding;
	const ompPid = record.pid;
	if (ompPid === null || !Number.isSafeInteger(ompPid) || ompPid <= 1) {
		return { ...base, reason: `seat record for ${pane.id} has no live omp pid; reported only` };
	}
	const inspectedPanes = parseInspectPanes(deps.inspect());
	const joined = joinInspect(record, inspectedPanes, pane, io.nowMs());
	if (!joined.ok) return { ...base, reason: joined.reason };
	const inspected = joined.inspect;
	const paneId = ternPaneId(record.pane_id!)!;
	const launch = deps.launchArgv(paneId, record.repo);
	const starts = deps.psStartMs([ompPid]);
	const startedAt = starts.get(ompPid) ?? null;
	const startedAtIso = startedAt === null ? null : new Date(startedAt).toISOString();
	const sessionFile = record.session_file !== null && inspected.sessionFile !== null
		&& samePath(record.session_file, inspected.sessionFile) ? record.session_file : null;
	const row: RespawnPlanRow = {
		...base,
		profile: launch === null ? null : profileOf(launch),
		ompPid,
		ompStartedAt: startedAtIso,
		idle: !inspected.working && record.idle && !record.has_pending_messages,
		sessionFile,
		quietMs: inspected.quietMs,
		ternPane: paneId,
		launchArgv: launch,
		agent,
	};
	if (startedAt === null) {
		return { ...row, reason: `omp pid ${ompPid} start time unreadable; reported only` };
	}
	if (relinkAtMs === null) {
		return { ...row, verdict: "SKIP-FRESH", reason: `no applied relink receipt to compare (${linkNote}); reported only` };
	}
	const capture = io.tmux(["capture-pane", "-p", "-S", "-200", "-t", pane.id]);
	if (capture === null) {
		return { ...row, reason: `capture of ${pane.id} failed; reported only` };
	}
	const draft = composerHasText(capture);
	const settled: RespawnPlanRow = { ...row, composerDraft: draft, stale: startedAt < relinkAtMs };
	if (!settled.idle) {
		return { ...settled, verdict: "SKIP-BUSY", reason: `Tern reports the seat working or pending; reported only` };
	}
	if (draft) {
		return { ...settled, verdict: "SKIP-DIRTY", reason: `composer holds unsent text; reported only, never submitted` };
	}
	if (!settled.stale) {
		return { ...settled, verdict: "SKIP-FRESH", reason: `omp started at ${settled.ompStartedAt}, after the relink; nothing to do` };
	}
	if (settled.sessionFile === null) {
		return { ...settled, verdict: "SKIP-NOSESSION", reason: `no attested session transcript for omp pid ${ompPid}; refusing a fresh respawn` };
	}
	if (agent === null) {
		return { ...settled, verdict: "SKIP-HOLDS", reason: `pane agent identity unresolvable; refusing without a holds check` };
	}
	const holds = deps.exclusiveHolds(agent);
	if (holds.length > 0) {
		return { ...settled, holds, verdict: "SKIP-HOLDS", reason: `${agent} holds exclusive reservations (${holds.join("; ")}); refusing` };
	}
	return { ...settled, verdict: "READY", reason: `idle, stale plugin, session file present, no holds` };
}

function parseRelinkAt(relinkAt: string | null): number | null {
	if (relinkAt === null) return null;
	const parsed = Date.parse(relinkAt);
	return Number.isNaN(parsed) ? null : parsed;
}

export function reportStalePanes(
	io: FleetIo,
	deps: RespawnDeps,
	relinkAt: string | null,
	linkNote: string,
	processes: FleetProcess[],
): RespawnReport {
	const listed = io.tmux(["list-panes", "-a", "-F", PANE_FORMAT]);
	if (listed === null) return { panes: [], applied: false };
	const relinkAtMs = parseRelinkAt(relinkAt);
	const records = deps.seatRecords();
	const panes = parsePanes(listed).map((pane) => buildRow(io, deps, pane, relinkAtMs, linkNote, processes, records));
	return { panes, applied: false };
}

export interface RespawnOutcome {
	pane: string;
	id: string;
	result: "RESPAWNED" | "SKIPPED" | "FAILED";
	reason: string;
	liveset_code?: LivesetRefusal["code"];
}

export function respawnPanes(
	io: FleetIo,
	deps: RespawnDeps,
	relinkAt: string | null,
	linkNote: string,
	linkMs: number,
	processes: FleetProcess[],
	selection: string[],
	apply: boolean,
): { outcomes: RespawnOutcome[]; applied: boolean } {
	const outcomes: RespawnOutcome[] = [];
	const listed = io.tmux(["list-panes", "-a", "-F", PANE_FORMAT]);
	if (listed === null) {
		return { outcomes: selection.map((pane) => ({ pane, id: "", result: "SKIPPED", reason: "tmux list-panes failed" })), applied: false };
	}
	const relinkAtMs = parseRelinkAt(relinkAt);
	const byLabel = new Map(parsePanes(listed).map((pane) => [`${pane.session}:${pane.window}.${pane.pane}`, pane]));
	for (const pane of selection) {
		const target = byLabel.get(pane);
		if (!target) {
			outcomes.push({ pane, id: "", result: "SKIPPED", reason: "pane not present in this fleet snapshot" });
			continue;
		}
		const row = buildRow(io, deps, target, relinkAtMs, linkNote, processes, deps.seatRecords());
		if (row.verdict !== "READY") {
			outcomes.push({ pane, id: target.id, result: "SKIPPED", reason: row.reason });
			continue;
		}
		if (!apply) {
			outcomes.push({ pane, id: target.id, result: "SKIPPED", reason: `would respawn (${row.reason}); re-run with --apply --yes` });
			continue;
		}
		const argv = row.launchArgv === null ? null : withResumeArgv(row.launchArgv, row.sessionFile ?? "");
		if (argv === null) {
			outcomes.push({ pane, id: target.id, result: "FAILED", reason: "launch argv unparseable or session file missing; refusing" });
			continue;
		}
		const launchCommand = renderSeatLaunchCommand(row.agent, argv);
		if (launchCommand === null) {
			outcomes.push({ pane, id: target.id, result: "FAILED", reason: "seat agent identity missing; refusing a launch env without AGENT_NAME" });
			continue;
		}
		const policy = io.liveset?.();
		if (policy) {
			const project = livesetProject(target.cwd);
			const held = gateFleetWake(policy, { project, seat: `tmux:${pane}`, agent: row.agent }, { action: "fleet-respawn", incomplete: project === null });
			if (held) {
				outcomes.push({ pane, id: target.id, result: "SKIPPED", reason: held.detail, liveset_code: held.code });
				continue;
			}
		}
		const relaunched = io.tmux(["respawn-pane", "-k", "-t", target.id, "-c", target.cwd, "zsh", "-lc", launchCommand]);
		const rest = (reason: string): void => {
			for (const later of selection.slice(selection.indexOf(pane) + 1)) {
				const restTarget = byLabel.get(later);
				outcomes.push({ pane: later, id: restTarget?.id ?? "", result: "SKIPPED", reason });
			}
		};
		if (relaunched === null) {
			outcomes.push({ pane, id: target.id, result: "FAILED", reason: "tmux respawn-pane failed" });
			rest(`stopped after ${pane} failed to relaunch`);
			break;
		}
		io.sleep(2000);
		const after = io.tmux(["list-panes", "-a", "-F", PANE_FORMAT]);
		const next = after === null ? undefined : parsePanes(after).find((entry) => entry.id === target.id);
		if (!next) {
			outcomes.push({ pane, id: target.id, result: "FAILED", reason: "pane id gone after respawn" });
			rest(`stopped after ${pane} failed verification`);
			break;
		}
		const afterRow = buildRow(io, deps, next, relinkAtMs, linkNote, io.processes(), deps.seatRecords());
		const sameSession = row.sessionFile !== null && afterRow.sessionFile === row.sessionFile;
		const freshProcess = afterRow.ompStartedAt !== null && Date.parse(afterRow.ompStartedAt) > linkMs;
		if (!sameSession || !freshProcess) {
			outcomes.push({ pane, id: target.id, result: "FAILED", reason: `post-respawn check failed (sameSession=${sameSession} freshProcess=${freshProcess}); stopping before the next pane` });
			rest(`stopped after ${pane} failed verification`);
			break;
		}
		outcomes.push({ pane, id: target.id, result: "RESPAWNED", reason: `same session file open, process postdates the link` });
	}
	return { outcomes, applied: apply };
}

/** Fresh kit-seat records joined with the identity sidecar the record binds. */
function liveSeatRecords(): SeatRecordBinding[] {
	const env = process.env;
	const stateDir = seatStateDir(env.HOME ?? homedir(), env);
	let entries: string[] = [];
	try {
		entries = readdirSync(join(stateDir, "records"));
	} catch {
		return [];
	}
	const bindings: SeatRecordBinding[] = [];
	for (const entry of entries) {
		if (!entry.endsWith(".json")) continue;
		const path = join(stateDir, "records", entry);
		let raw: string;
		try {
			raw = readFileSync(path, "utf8");
		} catch {
			continue;
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			continue;
		}
		if (!isRecord(parsed)) continue;
		const sessionFile = typeof parsed.session_file === "string" ? parsed.session_file : null;
		const paneId = typeof parsed.pane_id === "string" ? parsed.pane_id : null;
		const repo = typeof parsed.repo === "string" ? parsed.repo : null;
		if (repo === null) continue;
		const state = readSeatState({ sessionFile, paneId, cwd: repo }, { stateDir });
		if (state.status !== "OK") continue;
		let agent: string | null = null;
		const binding = seatAgentBinding(state.record);
		if (binding !== null) {
			const identityPath = seatAgentIdentityPath(state.recordPath);
			try {
				const artifact = readLocalArtifact(identityPath, { allowedRoot: dirname(state.recordPath), maxBytes: 16 * 1024 });
				const identity = strictJson(artifact.bytes, { path: identityPath, maxDepth: 2 });
				if (isRecord(identity) && identity.schema === SEAT_AGENT_IDENTITY_SCHEMA
					&& Object.entries(binding).every(([key, value]) => identity[key] === value)) {
					agent = seatAgentName(identity.agent);
				}
			} catch {
				agent = null;
			}
		}
		bindings.push({ record: state.record, recordPath: state.recordPath, agent });
	}
	return bindings;
}

/** Live identity deps for fleet respawn: seat records joined to `tern inspect`; the
 * CLI adds start time and exclusive holds from local read-only probes. */
export function liveRespawnIdentity(): Pick<RespawnDeps, "seatRecords" | "inspect" | "launchArgv"> {
	return {
		seatRecords: liveSeatRecords,
		inspect: () => {
			const inspected = inspectTernWindow(argv => defaultTernIo().run(argv), process.env);
			if (!inspected.ok || inspected.snapshot.code !== 0) return null;
			return inspected.snapshot.out;
		},
		launchArgv: (ternPane: string, repo: string) => {
			const inspected = inspectTernWindow(argv => defaultTernIo().run(argv), process.env);
			if (!inspected.ok || inspected.snapshot.code !== 0) return null;
			const run = (argv: string[]) => defaultTernIo().run(argv);
			const result = run(ternWindowArgv(inspected.scope, "process", ternPane, "--json"));
			if (result.code !== 0) return null;
			try {
				const parsed = parseTernProcess(result.out, repo, ternPane);
				return parsed.status === "FOUND" ? parsed.foreground.argv : null;
			} catch {
				return null;
			}
		},
	};
}

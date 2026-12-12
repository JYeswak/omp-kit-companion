import { runSync } from "./kitlib/run.ts";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseTernJson } from "../extensions/tern-json.ts";
import { tmuxSocketArgs } from "./tmux-socket.ts";
import { defaultTernIo, locateBlock, readTernForegroundSync, resolveDaemonSocket, ternPaneId } from "./plane-tern.ts";
import { inspectTernWindow } from "./tern-window.ts";

export const LIVESET_FILENAME = "fleet-liveset.v1.json";
export const LIVESET_REMEDIATION = "Review the exact target and operator decision with `omp-kit fleet liveset --json`; no wake was sent.";

type Enforcement = "report-only" | "enforce";
type LivesetCode = "LIVESET_MISSING" | "LIVESET_UNREADABLE" | "LIVESET_INVALID" | "LIVESET_SNAPSHOT_INCOMPLETE"
	| "LIVESET_ASLEEP" | "LIVESET_UNMAPPED" | "LIVESET_OPERATOR_ONLY" | "LIVESET_FLUSH_DISABLED";
export type LivesetRefusal = { code: LivesetCode; detail: string };
export type LivesetTarget = { project: string | null; agent?: string | null; seat?: string | null };
type LivesetRow = {
	project: string; live: boolean; reason: string; decision_id: string; wake?: "operator-only";
} & ({ agent: string; seat?: never } | { seat: string; agent?: never });
export type FleetLiveset = {
	path: string; enforcement: Enforcement; rows: ReadonlyMap<string, LivesetRow>; issue: LivesetRefusal | null;
};
type Observation = LivesetTarget & { reason?: string };

const CONVEYOR = /^conveyor:[A-Z][A-Z0-9_-]{0,31}$/;
const TMUX_SEAT = /^tmux:[^:\s]+:\d+\.\d+$/;
const AGENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const record = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const nonblank = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const key = (project: string, kind: "agent" | "seat", name: string): string => JSON.stringify([project, kind, name]);

export function livesetProject(path: string | null | undefined): string | null {
	if (!path || !isAbsolute(path)) return null;
	try { return realpathSync(path); } catch { return resolve(path); }
}

/** No readable enforce flag means advisory, even when the file cannot be opened or decoded. */
export function loadFleetLiveset(env: NodeJS.ProcessEnv = process.env, home = env.HOME || homedir()): FleetLiveset {
	const path = join(home, ".config", "omp-kit", LIVESET_FILENAME);
	const rows = new Map<string, LivesetRow>();
	let enforcement: Enforcement = "report-only";
	const invalid = (detail: string, code: LivesetCode = "LIVESET_INVALID"): FleetLiveset =>
		({ path, enforcement, rows: new Map(), issue: { code, detail } });
	let text: string;
	try { text = readFileSync(path, "utf8"); }
	catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT"
			? invalid(`No desired-state file at ${path}`, "LIVESET_MISSING")
			: invalid(`Cannot read desired-state file at ${path}`, "LIVESET_UNREADABLE");
	}
	let root: Record<string, unknown> | null;
	try { root = record(JSON.parse(text)); } catch { return invalid(`Invalid JSON in ${path}`); }
	if (root?.enforcement === "enforce") enforcement = "enforce";
	if (root?.schema_version !== 1 || (root.enforcement !== "report-only" && root.enforcement !== "enforce") || !Array.isArray(root.rows))
		return invalid("Expected schema_version 1, enforcement report-only or enforce, and a rows array");
	let conveyorProject: string | null = null;
	for (const [index, value] of root.rows.entries()) {
		const row = record(value);
		const project = typeof row?.project === "string" ? livesetProject(row.project) : null;
		const agent = row && typeof row.agent === "string" && AGENT.test(row.agent) && row.seat === undefined ? row.agent : null;
		const seat = row && typeof row.seat === "string" && row.agent === undefined
			&& ((row.seat.startsWith("tern:") && ternPaneId(row.seat) !== null) || TMUX_SEAT.test(row.seat) || CONVEYOR.test(row.seat)) ? row.seat : null;
		if (!row || !project || (!agent && !seat) || typeof row.live !== "boolean" || !nonblank(row.reason) || !nonblank(row.decision_id)
			|| (row.wake !== undefined && row.wake !== "operator-only")) return invalid(`Invalid desired-state row ${index + 1}`);
		const common = { project, live: row.live, reason: row.reason, decision_id: row.decision_id,
			...(row.wake === "operator-only" ? { wake: row.wake } as const : {}) };
		const item: LivesetRow = agent ? { ...common, agent } : { ...common, seat: seat! };
		const address = agent ? key(project, "agent", agent) : key(project, "seat", seat!);
		if (rows.has(address)) return invalid(`Duplicate desired-state identity at row ${index + 1}`);
		if (seat && CONVEYOR.test(seat)) {
			if (conveyorProject !== null && conveyorProject !== project) return invalid("Local conveyor seats must belong to one project");
			conveyorProject = project;
		}
		rows.set(address, item);
	}
	return { path, enforcement, rows, issue: null };
}

function matches(policy: FleetLiveset, target: LivesetTarget) {
	const project = target.project;
	if (!project) return {};
	return { agent: target.agent ? policy.rows.get(key(project, "agent", target.agent)) : undefined,
		seat: target.seat ? policy.rows.get(key(project, "seat", target.seat)) : undefined };
}

/** A provisional address may deny early but never grants authority. Recheck on the bound runtime. */
export function gateFleetWake(policy: FleetLiveset, target: LivesetTarget, opts: {
	action: string; provisional?: boolean; incomplete?: boolean; flush?: boolean;
	log?: (line: string) => void;
}): LivesetRefusal | null {
	const { agent, seat } = matches(policy, target);
	const label = `${[target.agent, target.seat].filter(Boolean).join(" / ") || "unknown seat"} in ${target.project ?? "unknown project"}`;
	const decision: LivesetRefusal | null = policy.issue
		?? (opts.incomplete ? { code: "LIVESET_SNAPSHOT_INCOMPLETE", detail: `Cannot bind ${label} to a complete runtime observation` } : null)
		?? (agent && seat ? { code: "LIVESET_UNMAPPED", detail: `Conflicting desired-state identities for ${label}` } : null)
		?? (agent?.live === false || seat?.live === false ? { code: "LIVESET_ASLEEP", detail: `${label} is marked asleep` } : null)
		?? (agent?.wake === "operator-only" || seat?.wake === "operator-only" ? { code: "LIVESET_OPERATOR_ONLY", detail: `${label} is reserved for the operator; automated wakes are not authorized` } : null)
		?? (!opts.provisional && !agent && !seat ? { code: "LIVESET_UNMAPPED", detail: `No exact desired-state row for ${label}` } : null);
	if (decision && policy.enforcement === "report-only") {
		const line = `WOULD_REFUSE ${decision.code} [${opts.action}]: ${decision.detail}`;
		if (opts.log) opts.log(line); else process.stderr.write(`${line}\n`);
	}
	if (opts.flush && policy.enforcement !== "enforce") return { code: "LIVESET_FLUSH_DISABLED", detail: "Fleet flush stays disabled until the fleet liveset selects enforce" };
	return policy.enforcement === "enforce" ? decision : null;
}

/** Resolve the actual tmux address and cwd, not the caller's cwd or a bare pane index. */
export function tmuxLivesetTarget(run: (args: string[]) => string | null, target: string): LivesetTarget {
	const value = run(["display-message", "-p", "-t", target, "#{session_name}:#{window_index}.#{pane_index}\t#{pane_current_path}"]);
	const [label, path, extra] = value?.trimEnd().split("\t") ?? [];
	const seat = label ? `tmux:${label}` : null;
	return { project: extra === undefined ? livesetProject(path) : null, seat: seat && TMUX_SEAT.test(seat) ? seat : null };
}

/** Read the local Tern inventory and each candidate's actual foreground, without mail or session reads. */
function observeTern(env: NodeJS.ProcessEnv): { rows: Observation[]; errors: string[] } {
	const socket = resolveDaemonSocket(env);
	const io = defaultTernIo();
	const run = (argv: string[], overrides?: Record<string, string>) => io.run(argv,
		{ ...(socket !== null ? { TERN_DAEMON_SOCKET: socket } : {}), ...overrides });
	const inspected = inspectTernWindow(run, env);
	if (!inspected.ok) return { rows: [], errors: [`${inspected.code}: ${inspected.reason}`] };
	let root: Record<string, unknown> | null = null;
	if (inspected.snapshot.code === 0) {
		try { root = record(parseTernJson(inspected.snapshot.out)); } catch { /* malformed native response is incomplete */ }
	}
	if (!Array.isArray(root?.sessions) || !Array.isArray(root.panes)) return { rows: [], errors: ["Tern inspect did not return a readable sessions and panes inventory"] };
	const rows: Observation[] = [];
	const errors: string[] = [];
	const panes = new Set<string>();
	for (const item of root.panes) {
		const row = record(item);
		const id = typeof row?.pane === "string" || typeof row?.pane === "number" ? ternPaneId(String(row.pane)) : null;
		if (id === null || panes.has(id) || !row || (row.exited !== null && typeof row.exited !== "number")) {
			errors.push("Tern inspect returned a malformed or duplicate pane row");
			continue;
		}
		panes.add(id);
		if (row.exited !== null) continue;
		const location = locateBlock(root, id, "");
		const project = typeof row.cwd === "string" ? livesetProject(row.cwd) : null;
		const seat = `tern:${id}`;
		if (location.status !== "ok") {
			rows.push({ seat, project, reason: `Tern block location ${location.status}` });
			errors.push(`Cannot bind ${seat} to a unique Tern tab`);
			continue;
		}
		const result = readTernForegroundSync({ run }, id, inspected.prefix);
		if (result.status === "FOUND") {
			const cwd = livesetProject(result.foreground.cwd);
			rows.push({ seat, project: cwd, agent: result.foreground.agentName ?? null });
		} else if (result.reason !== "FOREGROUND_OMP_MISSING") {
			rows.push({ seat, project, reason: result.reason });
			errors.push(`Incomplete foreground observation for ${seat}`);
		}
	}
	// The tree can change between reads. A live tree entry without a corresponding pane row must not disappear.
	for (const item of root.sessions) {
		const session = record(item);
		if (!Array.isArray(session?.tabs)) { errors.push("Tern inspect returned a malformed session"); continue; }
		for (const rawTab of session.tabs) {
			const tab = record(rawTab);
			if (!Array.isArray(tab?.blocks)) { errors.push("Tern inspect returned a malformed tab"); continue; }
			for (const rawBlock of tab.blocks) {
				const block = record(rawBlock);
				if (block?.live === false) continue;
				if (!block || !panes.has(String(block.id))) errors.push("Tern inspect returned a live block without a pane row");
			}
		}
	}
	return { rows, errors };
}

/** The local queue loop's exact script and lane argv identify conveyor seats; forked copies of one loop do not. */
function observeConveyor(home: string, project: string, env: Record<string, string>): { rows: Observation[]; errors: string[] } {
	const result = runSync(["ps", "-axo", "pid=,ppid=,args="], { env, deadline_s: 5, max_output_bytes: 8 * 1024 * 1024 });
	if (result.rc !== 0 || result.truncated) return { rows: [], errors: ["Local process inventory unavailable for conveyor seats"] };
	const script = livesetProject(join(home, ".local", "state", "omp-kit", "triage", "lane-queue.sh"));
	const loops = new Map<string, { parent: string; seat: string }>();
	for (const line of new TextDecoder().decode(result.stdout).split("\n")) {
		const fields = /^\s*(\d+)\s+(\d+)\s+(?:(?:\S*\/)?(?:bash|sh|zsh)\s+)?(\/.*\/lane-queue\.sh)\s+([A-Z][A-Z0-9_-]{0,31})(?:\s|$)/.exec(line);
		if (!fields || livesetProject(fields[3]) !== script) continue;
		loops.set(fields[1]!, { parent: fields[2]!, seat: `conveyor:${fields[4]}` });
	}
	return { rows: [...loops.values()].filter(loop => loops.get(loop.parent)?.seat !== loop.seat).map(loop => ({ seat: loop.seat, project })), errors: [] };
}

/** tmux does not provide a trusted agent name; its exact pane label and cwd are its identity. */
function observeTmux(env: Record<string, string>, required: boolean): { rows: Observation[]; errors: string[] } {
	if (!Bun.which("tmux", { PATH: env.PATH })) {
		return { rows: [], errors: required ? ["tmux pane inventory unavailable"] : [] };
	}
	const tmux = runSync(["tmux", ...tmuxSocketArgs(env), "list-panes", "-a", "-F",
		"#{session_name}:#{window_index}.#{pane_index}\t#{pane_pid}\t#{pane_current_path}"], { env, deadline_s: 5 });
	const decode = new TextDecoder();
	if (!required && !tmux.truncated && tmux.rc === 1 && /no server running|No such file or directory/.test(decode.decode(tmux.stderr))) {
		return { rows: [], errors: [] };
	}
	if (tmux.rc !== 0 || tmux.truncated) return { rows: [], errors: ["tmux pane inventory unavailable"] };
	const ps = runSync(["ps", "-axo", "pid=,ppid=,args="], { env, deadline_s: 5, max_output_bytes: 8 * 1024 * 1024 });
	if (ps.rc !== 0 || ps.truncated) return { rows: [], errors: ["tmux pane process inventory unavailable"] };
	const children = new Map<string, { pid: string; omp: boolean }[]>();
	const known = new Map<string, boolean>();
	for (const line of decode.decode(ps.stdout).split("\n")) {
		const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
		if (!row) continue;
		const [, pid, ppid, argv] = row;
		const omp = /(?:^|[\s/])omp(?:[-_@.]v?\d[^/\s]*)?(?:\s|$)/.test(argv!);
		known.set(pid!, omp);
		const child = { pid: pid!, omp };
		const siblings = children.get(ppid!);
		if (siblings) siblings.push(child); else children.set(ppid!, [child]);
	}
	const rows: Observation[] = [], errors: string[] = [];
	for (const line of decode.decode(tmux.stdout).trimEnd().split("\n")) {
		if (line === "") continue;
		const [label, pid, cwd, extra] = line.split("\t");
		const seat = `tmux:${label}`;
		const project = livesetProject(cwd);
		if (!pid || !known.has(pid) || !TMUX_SEAT.test(seat) || !project || extra !== undefined) {
			errors.push("tmux returned an incomplete pane identity");
			continue;
		}
		if (known.get(pid)) { rows.push({ seat, project }); continue; }
		const pending = [...(children.get(pid) ?? [])];
		while (pending.length > 0) {
			const child = pending.pop()!;
			if (child.omp) { rows.push({ seat, project }); break; }
			for (const next of children.get(child.pid) ?? []) pending.push(next);
		}
	}
	return { rows, errors };
}

export function inspectFleetLiveset(env: NodeJS.ProcessEnv = process.env) {
	const home = env.HOME || homedir();
	const policy = loadFleetLiveset(env, home);
	const should_live_and_is: LivesetRow[] = [], should_live_but_isnt: LivesetRow[] = [], live_but_shouldnt_be: LivesetRow[] = [];
	const unknown_unmapped: Observation[] = [];
	const errors: LivesetRefusal[] = [];
	if (policy.issue) errors.push(policy.issue);
	else {
		const observation = observeTern(env);
		let tmuxRequired = false;
		let conveyorProject: string | null = null;
		for (const row of policy.rows.values()) {
			if (row.seat?.startsWith("tmux:")) tmuxRequired = true;
			if (row.seat?.startsWith("conveyor:")) conveyorProject = row.project;
		}
		const probeEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
		const tmux = observeTmux(probeEnv, tmuxRequired);
		observation.rows.push(...tmux.rows);
		observation.errors.push(...tmux.errors);
		if (conveyorProject !== null) {
			const extra = observeConveyor(home, conveyorProject, probeEnv);
			observation.rows.push(...extra.rows);
			observation.errors.push(...extra.errors);
		}
		for (const detail of observation.errors) errors.push({ code: "LIVESET_SNAPSHOT_INCOMPLETE", detail });
		const observed = new Set<LivesetRow>();
		for (const target of observation.rows) {
			const { agent, seat } = matches(policy, target);
			const row = agent ?? seat;
			if (target.reason || !row || (agent && seat) || observed.has(row)) {
				unknown_unmapped.push({ ...target, reason: target.reason ?? (!row ? "No exact desired-state row" : "Ambiguous or duplicate runtime identity") });
				continue;
			}
			observed.add(row);
		}
		for (const row of policy.rows.values()) {
			if (row.live) (observed.has(row) ? should_live_and_is : should_live_but_isnt).push(row);
			else if (observed.has(row)) live_but_shouldnt_be.push(row);
		}
	}
	return {
		ok: errors.length === 0 && should_live_but_isnt.length === 0 && live_but_shouldnt_be.length === 0 && unknown_unmapped.length === 0,
		errors, data: { path: policy.path, enforcement: policy.enforcement, should_live_and_is, should_live_but_isnt, live_but_shouldnt_be, unknown_unmapped },
	};
}

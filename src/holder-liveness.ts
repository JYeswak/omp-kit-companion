/**
 * STALEDEF1 / NOAM2 (ompkit-f9dun, ompkit-tnqyr.6): is the holder of an in_progress
 * claim live? A holder is live when either:
 *   - it sits in a live seat: the AGENT_NAME of a live Tern block's foreground
 *     process (`tern inspect --json` + `tern process` + ps) or of a live tmux pane's
 *     process tree (`tmux list-panes` + ps); or
 *   - it holds an unexpired reservation in the project's Board channel res/<project>
 *     (`BoardReservations.attestedOpen`), the only reservation backend.
 * A holder with no live evidence is DEAD only when both sources were read;
 * otherwise UNKNOWN, never DEAD. Names match case-insensitively, so a namesake
 * elsewhere reads live (the safe direction: a wrong LIVE keeps a claim, a wrong
 * DEAD steals one). The retired Agent Mail store and its mail activity no longer
 * participate in liveness.
 */
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { boardClientFromEnv } from "./board-events.ts";
import { parseTernJson } from "../extensions/tern-json.ts";
import { BoardReservations } from "./fleet-guard/board-reservations.ts";
import { parseTernProcess } from "./plane-tern.ts";
import { inspectTernWindowAsync, ternWindowCommand, type WindowInspect } from "./tern-window.ts";

export type Liveness = "LIVE" | "DEAD" | "UNKNOWN";
export type Source<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };
export type LivenessSources = {
	/** Lower-cased AGENT_NAMEs of live Tern blocks or tmux panes. */
	readonly seats: Source<ReadonlySet<string>>;
	/** Lower-cased holder -> latest reservation expiry (ms) in the project's Board channel. */
	readonly reservations: Source<ReadonlyMap<string, number>>;
};
export type HolderVerdict = { readonly liveness: Liveness; readonly evidence: readonly string[] };
export type CommandResult = { readonly code: number | null; readonly stdout: string; readonly stderr: string };
export type BoardHold = { readonly holder: string; readonly until: number };
export type BoardReservationsReader = { attestedOpen(project: string): Promise<readonly BoardHold[]> };
export type LivenessProbe = {
	readonly home: string;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly run: (argv: readonly string[]) => CommandResult;
	/** Test seam: replaces the Board reservation read. */
	readonly board?: BoardReservationsReader;
};
export type AsyncLivenessProbe = Omit<LivenessProbe, "run" | "board"> & {
	readonly run: (argv: readonly string[]) => CommandResult | Promise<CommandResult>;
	/** Test seam: replaces the Board reservation read. */
	readonly board?: BoardReservationsReader;
};

export const TERN_INSPECT = ["tern", "inspect", "--json"] as const;
export const TMUX_PANES = ["tmux", "list-panes", "-a", "-F", "#{pane_id}\t#{session_name}:#{window_index}:#{pane_index}\t#{pane_pid}"] as const;
const PS_TREE = ["/bin/ps", "-ax", "-o", "pid=,ppid="] as const;

export function holderVerdict(holder: string, sources: LivenessSources, nowMs: number): HolderVerdict {
	const key = holder.trim().toLowerCase();
	const live: string[] = [];
	const unreadable: string[] = [];
	if (!sources.seats.ok) unreadable.push(`seat inventory unreadable: ${sources.seats.why}`);
	else if (sources.seats.value.has(key)) live.push("sits in a live seat");
	if (!sources.reservations.ok) unreadable.push(`reservations unreadable: ${sources.reservations.why}`);
	else {
		const until = sources.reservations.value.get(key);
		if (until !== undefined && until > nowMs) live.push("holds a live reservation");
	}
	if (live.length > 0) return { liveness: "LIVE", evidence: live };
	if (unreadable.length > 0) return { liveness: "UNKNOWN", evidence: unreadable };
	return { liveness: "DEAD", evidence: ["no live seat", "no live reservation"] };
}

/** mcp-agent-mail pane_identity sanitize_pane_id: drop a leading %, ':' -> '-', other non [A-Za-z0-9_-] -> '_'. */
export function sanitizePaneKey(key: string): string {
	let out = "";
	for (const ch of key.startsWith("%") ? key.slice(1) : key) {
		const code = ch.charCodeAt(0);
		const word = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || ch === "_" || ch === "-";
		out += word ? ch : ch === ":" ? "-" : "_";
	}
	return out;
}

const record = (value: unknown): Record<string, unknown> | null =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Identity keys (`tern-<block>`) of live Tern blocks whose pane has not exited. */
export function liveTernBlockKeys(result: CommandResult): Source<string[]> {
	if (result.code !== 0) return { ok: false, why: `tern inspect exited ${result.code ?? "without a status"}: ${result.stderr.trim().slice(0, 160)}` };
	let parsed: Record<string, unknown> | null;
	try { parsed = record(parseTernJson(result.stdout)); } catch { return { ok: false, why: "tern inspect returned unparseable JSON" }; }
	if (parsed === null || !Array.isArray(parsed.sessions)) return { ok: false, why: "tern inspect returned no sessions list" };
	const exited = new Set<string>();
	for (const pane of Array.isArray(parsed.panes) ? parsed.panes : []) {
		const row = record(pane);
		if (row !== null && row.exited !== null && row.exited !== undefined) exited.add(String(row.pane));
	}
	const keys: string[] = [];
	for (const session of parsed.sessions) {
		for (const tab of Array.isArray(record(session)?.tabs) ? record(session)!.tabs as unknown[] : []) {
			for (const block of Array.isArray(record(tab)?.blocks) ? record(tab)!.blocks as unknown[] : []) {
				const row = record(block);
				if (row === null || row.live === false || row.id === undefined || row.id === null) continue;
				const id = String(row.id);
				if (!exited.has(id)) keys.push(`tern-${id}`);
			}
		}
	}
	return { ok: true, value: keys };
}

export type TmuxPaneEntry = { readonly keys: readonly string[]; readonly pid: number | null };

/** Live tmux panes: identity keys (composite first, then bare pane id) and the pane process id. */
export function tmuxPaneEntries(result: CommandResult): Source<TmuxPaneEntry[]> {
	if (result.code !== 0) {
		const stderr = result.stderr;
		if (stderr.includes("no server running") || stderr.includes("error connecting to")) return { ok: true, value: [] };
		return { ok: false, why: `tmux list-panes exited ${result.code ?? "without a status"}: ${stderr.trim().slice(0, 160)}` };
	}
	const entries: TmuxPaneEntry[] = [];
	for (const line of result.stdout.split("\n")) {
		const parts = line.split("\t");
		if (parts.length < 2) continue;
		const paneId = parts[0]?.trim() ?? "";
		const composite = parts[1]?.trim() ?? "";
		if (paneId === "" || composite === "") continue;
		const pidText = parts[2]?.trim() ?? "";
		const pid = /^[0-9]+$/.test(pidText) && Number(pidText) > 1 ? Number(pidText) : null;
		entries.push({ keys: [sanitizePaneKey(composite), sanitizePaneKey(paneId)], pid });
	}
	return { ok: true, value: entries };
}

/** Identity keys of live tmux panes (composite first, then bare pane id); no server is an empty fleet. */
export function tmuxPaneKeys(result: CommandResult): Source<string[]> {
	const entries = tmuxPaneEntries(result);
	return entries.ok ? { ok: true, value: entries.value.flatMap(entry => entry.keys) } : entries;
}

function parsePsTree(text: string): Map<number, number[]> {
	const children = new Map<number, number[]>();
	for (const line of text.split("\n")) {
		const m = /^\s*([0-9]+)\s+([0-9]+)\s*$/.exec(line);
		if (!m) continue;
		const pid = Number(m[1]);
		const ppid = Number(m[2]);
		if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || pid <= 1) continue;
		const list = children.get(ppid);
		if (list) list.push(pid); else children.set(ppid, [pid]);
	}
	return children;
}

function descendantPids(root: number, children: ReadonlyMap<number, readonly number[]>): number[] {
	const seen = new Set<number>();
	const queue = [root];
	while (queue.length > 0) {
		const pid = queue.shift()!;
		if (seen.has(pid)) continue;
		seen.add(pid);
		for (const child of children.get(pid) ?? []) queue.push(child);
	}
	return [...seen];
}

/** AGENT_NAME values later in a `ps eww -o command=` line; duplicate values count once. */
function agentNamesInWords(text: string): string[] {
	const names: string[] = [];
	for (const word of text.trim().split(/\s+/)) {
		if (!word.startsWith("AGENT_NAME=")) continue;
		const name = word.slice("AGENT_NAME=".length).trim().toLowerCase();
		if (name !== "" && !names.includes(name)) names.push(name);
	}
	return names;
}

/** Parse `ps eww -p PID -o lstart= -o command=`: five start fields, the exact argv, then env tokens. */
function parseStartAgentName(text: string, expectedArgv: readonly string[]): { ok: true; name: string | null } | { ok: false; why: string } {
	const line = text.trim();
	const lstart: string[] = [];
	let at = 0;
	while (lstart.length < 5) {
		while (line[at] === " ") at++;
		if (at >= line.length) return { ok: false, why: "ps output named no start time" };
		const end = line.indexOf(" ", at);
		const stop = end < 0 ? line.length : end;
		lstart.push(line.slice(at, stop));
		at = stop;
	}
	while (line[at] === " ") at++;
	const command = expectedArgv.join(" ");
	if (!line.startsWith(command, at)) return { ok: false, why: "ps output did not start with the foreground process argv" };
	at += command.length;
	if (at < line.length && line[at] !== " ") return { ok: false, why: "ps output did not start with the foreground process argv" };
	let name: string | null = null;
	let seen = false;
	for (const word of line.slice(at).split(" ")) {
		if (!word.startsWith("AGENT_NAME=")) continue;
		if (seen) return { ok: true, name: null };
		seen = true;
		const value = word.slice("AGENT_NAME=".length);
		name = value.length > 0 ? value : null;
	}
	return { ok: true, name };
}

type SeatRead = { readonly ok: true; readonly names: readonly string[] } | { readonly ok: false; readonly why: string };

async function ternSeatNames(probe: AsyncLivenessProbe, inspected: WindowInspect, key: string): Promise<SeatRead> {
	if (!inspected.ok) return { ok: false, why: `${inspected.code}: ${inspected.reason}` };
	const paneId = key.slice("tern-".length);
	const result = await probe.run(ternWindowCommand(inspected.scope, "process", paneId, "--json"));
	if (result.code !== 0) {
		return { ok: false, why: `tern process ${paneId} exited ${result.code ?? "without a status"}: ${result.stderr.trim().slice(0, 160)}` };
	}
	let snapshot: unknown;
	try { snapshot = parseTernJson(result.stdout); } catch { return { ok: false, why: `tern process ${paneId} returned unparseable JSON` }; }
	const parsed = parseTernProcess(snapshot, "/", paneId);
	if (parsed.status === "UNKNOWN") {
		return parsed.reason === "FOREGROUND_OMP_MISSING" ? { ok: true, names: [] } : { ok: false, why: `tern process ${paneId}: ${parsed.reason}` };
	}
	const ps = await probe.run(["/bin/ps", "eww", "-p", String(parsed.foreground.pid), "-o", "lstart=", "-o", "command="]);
	if (ps.code !== 0) return { ok: false, why: `ps for tern block ${paneId} exited ${ps.code ?? "without a status"}: ${ps.stderr.trim().slice(0, 160)}` };
	const identity = parseStartAgentName(ps.stdout, parsed.foreground.argv);
	if (!identity.ok) return { ok: false, why: `ps for tern block ${paneId}: ${identity.why}` };
	return { ok: true, names: identity.name === null ? [] : [identity.name.toLowerCase()] };
}

async function tmuxSeatNames(probe: AsyncLivenessProbe, entries: readonly TmuxPaneEntry[]): Promise<Source<ReadonlySet<string>>> {
	if (entries.length === 0) return { ok: true, value: new Set() };
	if (entries.some(entry => entry.pid === null)) return { ok: false, why: "tmux pane inventory omitted a process id" };
	const tree = await probe.run(PS_TREE);
	if (tree.code !== 0) return { ok: false, why: `ps process tree exited ${tree.code ?? "without a status"}: ${tree.stderr.trim().slice(0, 160)}` };
	const children = parsePsTree(tree.stdout);
	const pids = new Set<number>();
	for (const entry of entries) for (const pid of descendantPids(entry.pid!, children)) pids.add(pid);
	const reads = await Promise.all([...pids].map(async (pid): Promise<SeatRead> => {
		const ps = await probe.run(["/bin/ps", "eww", "-p", String(pid), "-o", "command="]);
		if (ps.code !== 0) return { ok: false, why: `ps for tmux process ${pid} exited ${ps.code ?? "without a status"}: ${ps.stderr.trim().slice(0, 160)}` };
		return { ok: true, names: agentNamesInWords(ps.stdout) };
	}));
	const names = new Set<string>();
	for (const read of reads) {
		if (!read.ok) return read;
		for (const name of read.names) names.add(name);
	}
	return { ok: true, value: names };
}

async function readSeats(probe: AsyncLivenessProbe, inspected: WindowInspect, tmux: CommandResult): Promise<Source<ReadonlySet<string>>> {
	const snapshot = inspected.ok ? inspected.snapshot : { code: null, stdout: "", stderr: `${inspected.code}: ${inspected.reason}` };
	const ternKeys = liveTernBlockKeys(snapshot);
	if (!ternKeys.ok) return ternKeys;
	const tmuxEntries = tmuxPaneEntries(tmux);
	if (!tmuxEntries.ok) return tmuxEntries;
	const ternReads = await Promise.all(ternKeys.value.map(key => ternSeatNames(probe, inspected, key)));
	const names = new Set<string>();
	for (const read of ternReads) {
		if (!read.ok) return read;
		for (const name of read.names) names.add(name);
	}
	const panes = await tmuxSeatNames(probe, tmuxEntries.value);
	if (!panes.ok) return panes;
	for (const name of panes.value) names.add(name);
	return { ok: true, value: names };
}

function defaultBoardReader(probe: Pick<AsyncLivenessProbe, "home" | "env">): BoardReservationsReader {
	return {
		async attestedOpen(project: string): Promise<readonly BoardHold[]> {
			const client = boardClientFromEnv(probe.home, probe.env);
			if (client === null) throw new Error("no loopback Board credential (BOARD_URL and BOARD_TOKEN, or a board/local credential file)");
			const stateDir = probe.env.FLEET_BOARD_RES_STATE ?? join(probe.home, ".local", "share", "omp-kit", "board-res");
			return new BoardReservations({ url: client.url, token: client.token, stateDir }).attestedOpen(project);
		},
	};
}

async function readBoardReservations(probe: AsyncLivenessProbe, project: string, nowMs: number): Promise<Source<ReadonlyMap<string, number>>> {
	try {
		const holds = await (probe.board ?? defaultBoardReader(probe)).attestedOpen(project);
		const reservations = new Map<string, number>();
		for (const hold of holds) {
			if (!Number.isFinite(hold.until) || hold.until <= nowMs) continue;
			const name = hold.holder.trim().toLowerCase();
			if (name === "") continue;
			const previous = reservations.get(name);
			if (previous === undefined || hold.until > previous) reservations.set(name, hold.until);
		}
		return { ok: true, value: reservations };
	} catch (error) {
		return { ok: false, why: `Board reservations for ${project} unreadable: ${error instanceof Error ? error.message : String(error)}` };
	}
}

export async function readLivenessSourcesAsync(probe: AsyncLivenessProbe, nowMs: number, project: string): Promise<LivenessSources> {
	const [inspected, tmux, reservations] = await Promise.all([
		inspectTernWindowAsync(async argv => { const result = await probe.run(argv); return { ...result, out: result.stdout }; }, probe.env),
		probe.run(TMUX_PANES),
		readBoardReservations(probe, project, nowMs),
	]);
	return { seats: await readSeats(probe, inspected, tmux), reservations };
}

export function defaultLivenessProbe(env: Readonly<Record<string, string | undefined>> = process.env): LivenessProbe {
	return {
		home: env.HOME ?? homedir(),
		env,
		run: argv => {
			const child = spawnSync(argv[0]!, argv.slice(1), { encoding: "utf8", timeout: 15_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
			if (child.error) return { code: null, stdout: "", stderr: child.error.message };
			return { code: child.status, stdout: child.stdout ?? "", stderr: child.stderr ?? "" };
		},
	};
}

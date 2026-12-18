/** Project registration preserves fleet routing/admission metadata, creates
 * named seats and proves their initial goal delivery. Status reads live seats
 * and their latest recorded mail wake; registration is not a monitoring service.
 */
import { closeSync, existsSync, fdatasyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { buildNativeInterruptTurn, buildNativeSendTurn, deliverFirstSeatGoal, deliverToTernSeat, ternCtlBin, type TernSendGate } from "./send.ts";
import type { TernObserverIo, TernSeatBinding } from "./plane-tern.ts";
import { defaultTernIo, identifyTernSeat, observeTernSeat, parseSessionView, readSessionView, ternPaneId } from "./plane-tern.ts";
import { callAgentMail } from "./fleet-guard/reservations.ts";
import { fleetWatchConfigPath } from "./service.ts";
import { loadFleetWatchConfig, type FleetWatchSession } from "./fleet-watch.ts";
import { run as runBounded } from "./kitlib/run.ts";
import { parseTernJson } from "../extensions/tern-json.ts";
import { inspectTernWindowAsync } from "./tern-window.ts";
import { writePrivate } from "./mutations.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { readJsonl } from "./kitlib/jsonl.ts";
import { readPlanningAdmission, type PlanningAdmissionBinding } from "./planning-convert.ts";
import { runPlanningScore } from "./planning-score.ts";
import { planStartGate, type PlanVerdictAdmission } from "./plan-verdict.ts";
import { expectedStartupSeats, validatePlanStartup } from "./plan-start.ts";
import { releaseRoot } from "./paths.ts";
import { AgentChromeError, localAgentChrome } from "./agent-chrome.ts";
import { gateFleetWake, livesetProject, LIVESET_REMEDIATION, loadFleetLiveset } from "./fleet-liveset.ts";

export interface ProjectAddExec {
	run: (argv: readonly string[], opts?: { cwd?: string; env?: Record<string, string>; deadlineMs?: number }) => Promise<{ code: number; out: string; err: string }>;
}

export interface ProjectAddMail {
	call: (tool: string, args: Record<string, unknown>) => Promise<unknown>;
}

export interface ProjectAddDeps {
	exec?: ProjectAddExec;
	mail?: ProjectAddMail;
	/** PLANGATE1 (ompkit-1ra0d.252): injectable so a test can drive the plan gate without a real plan. */
	planningScore?: typeof runPlanningScore;
	observe?: (seat: TernSeatBinding, io: TernObserverIo) => Promise<{ sessionFile: string | null }>;
	io?: TernObserverIo;
	wait?: (ms: number) => Promise<void>;
}

export interface ProjectAddPaths {
	home: string;
	stateRoot: string;

	fleetWatchPath: string;
}

const SESSION_NAME = /^[a-z0-9][a-z0-9-]*$/;
/** Reuse native exact identity validation; an already-rounded unsafe Number is unavailable. */
function barePaneId(value: unknown): string | null {
	if (typeof value === "string") return ternPaneId(value);
	return typeof value === "number" && Number.isSafeInteger(value) ? ternPaneId(String(value)) : null;
}
const MAX_OPAQUE_LEN = 128;


export function resolveProjectAddPaths(env: NodeJS.ProcessEnv, home: string): ProjectAddPaths {
	const xdg = env.XDG_STATE_HOME;
	const stateRoot = xdg !== undefined && xdg !== "" && isAbsolute(xdg) && resolve(xdg) === xdg
		? join(xdg, "omp-kit") : join(home, ".local", "state", "omp-kit");
	return { home, stateRoot, fleetWatchPath: fleetWatchConfigPath(home) };
}
async function defaultExec(argv: readonly string[], opts?: { cwd?: string; env?: Record<string, string>; deadlineMs?: number }): Promise<{ code: number; out: string; err: string }> {
	const result = await runBounded([...argv], {
		deadline_s: Math.max(1, Math.ceil((opts?.deadlineMs ?? 60_000) / 1000)),
		...(opts?.cwd !== undefined ? { cwd: opts.cwd } : {}),
		...(opts?.env !== undefined ? { env: opts.env } : {}),
	});
	return { code: result.rc ?? 1, out: new TextDecoder().decode(result.stdout), err: new TextDecoder().decode(result.stderr) };
}

async function defaultMail(tool: string, args: Record<string, unknown>): Promise<unknown> {
	return callAgentMail(tool, args);
}

function defaultObserve(seat: TernSeatBinding, io: TernObserverIo): Promise<{ sessionFile: string | null }> {
	return observeTernSeat(seat, io).then(
		(observation) => ({ sessionFile: observation.sessionFile }),
		() => ({ sessionFile: null }),
	);
}



function agentNameOf(value: unknown): string | null {
	const record = (typeof value === "object" && value !== null ? value : null) as Record<string, unknown> | null;
	const name = record === null ? null : record.agent_name ?? record.name;
	return typeof name === "string" && name.trim() !== "" ? name : null;
}

export interface ProjectAddInput {
	repo: string;
	session: string;
	workers: number;
	profile: string;
	model?: string;
	mission?: string;
	goal?: string;
	orientation?: string;
	env: NodeJS.ProcessEnv;
	deps?: ProjectAddDeps;
	pollMs?: number;
	deadlineMs?: number;
	/** PLANSTART1 (ompkit-1ra0d.252.2): shared bound PLANVERDICT1 admission consumed before any side effect. */
	planStart?: { verdict: PlanVerdictAdmission };
}

export interface ProjectAddPlan {
	session: string;
	repo: string;
	projectKey: string;
	seats: { role: "director" | "worker"; index: number; name: string | null }[];
	stores: { optIn: { path: string; action: "create" | "keep" }; roster: { path: string; action: "insert" | "keep" }; fleetWatch: { path: string; action: "insert" | "patch" | "keep" } };
	turnOn: { argv: string[] };
	deliveries: { seat: string; kind: "goal-set" | "message" }[];
	mission: string | null;
}

function fail(code: string, detail: string, remediation: string): { ok: false; code: string; detail: string; remediation: string } {
	return { ok: false, code, detail, remediation };
}

/** PLANGATE1 (ompkit-1ra0d.252, Joshua J-2026-12-17): no project gets build seats while its declared
 * plan fails the planning score. Only a declared FAIL refuses - a repo with no plan scores UNKNOWN,
 * which is an absent plan, not a failing one, so it is not gated here. */
function planGate(input: ProjectAddInput, repo: string, home: string): { ok: true } | { ok: false; code: string; detail: string; remediation: string } {
	const score = (input.deps?.planningScore ?? runPlanningScore)({
		// The same root the CLI's own planning-score command reads its config from: a source
		// checkout scores against the checkout, a compiled release against its release root.
		kitRoot: planGateRoot(), repoPath: repo, cwd: repo, home,
	});
	if (score.code !== 1) return { ok: true };
	const failing = Object.entries((score.data.metrics ?? {}) as Record<string, { status?: unknown }>)
		.filter(([, metric]) => metric?.status === "FAIL").map(([name]) => name).sort();
	return fail("PLAN_GATE_RED",
		`planning score for ${repo} is FAIL (${failing.length > 0 ? failing.join(", ") : "see the score detail"})`,
		`Run omp-kit planning score --repo ${repo} for the metric evidence, fix the failing metric(s) or the plan, then retry project add.`);
}

/** PLANGATE1: the kit root the planning-score config is read from. Mirrors `kitIdentity`/`brief.ts`
 * (source checkout vs compiled release); an unrecognized launcher falls back to the module's parent. */
function planGateRoot(): string {
	try {
		return Bun.main.endsWith(".ts") ? resolve(import.meta.dir, "..") : releaseRoot(process.execPath);
	} catch {
		return resolve(import.meta.dir, "..");
	}
}

function checkInput(input: ProjectAddInput, home: string): { ok: true; repo: string } | { ok: false; code: string; detail: string; remediation: string } {
	if (!isAbsolute(input.repo) || resolve(input.repo) !== input.repo) {
		return fail("PROJECT_REPO_INVALID", "repo must be an absolute canonical path", "Pass an absolute --repo path with no symlinks or .. segments.");
	}
	let stat: { isDirectory: boolean };
	try {
		const st = statSync(input.repo);
		stat = { isDirectory: st.isDirectory() };
	} catch {
		return fail("PROJECT_REPO_MISSING", `repo ${input.repo} does not exist`, "Point --repo at the repository working copy to manage.");
	}
	if (!stat.isDirectory) return fail("PROJECT_REPO_INVALID", `repo ${input.repo} is not a directory`, "Point --repo at the repository working copy to manage.");
	if (!SESSION_NAME.test(input.session)) {
		return fail("PROJECT_SESSION_INVALID", `session ${JSON.stringify(input.session)} must match [a-z0-9][a-z0-9-]*`, "Pick a lowercase session name like skillgrowth.");
	}
	if (!Number.isSafeInteger(input.workers) || input.workers < 0 || input.workers > 16) {
		return fail("PROJECT_WORKERS_INVALID", "workers must be an integer 0..16", "Pass --workers N with 0 to 16 worker seats beside the director.");
	}
	if (typeof input.profile !== "string" || !input.profile.trim() || input.profile.length > MAX_OPAQUE_LEN) {
		return fail("PROJECT_PROFILE_INVALID", "profile must be a non-empty name", "Pass the Tern profile to start the seats with via --profile.");
	}
	if (input.model !== undefined && (typeof input.model !== "string" || !input.model.trim() || input.model.length > MAX_OPAQUE_LEN)) {
		return fail("PROJECT_MODEL_INVALID", "model must be a non-empty name", "Pass the seat model via --model or omit it.");
	}
	if (input.mission !== undefined && !/^[^\n:][^\n]*:[1-9][0-9]{0,6}$/.test(input.mission)) {
		return fail("PROJECT_MISSION_INVALID", "mission must look like <slug>:<number>", "Pass --mission like skill-library-growth:104 or omit it.");
	}
	if (input.goal !== undefined && !input.goal.trim()) return fail("PROJECT_GOAL_INVALID", "goal must not be blank", "Pass a director objective via --goal or omit it for the default.");
	if (input.orientation !== undefined && !input.orientation.trim()) {
		return fail("PROJECT_ORIENTATION_INVALID", "orientation must not be blank", "Pass worker orientation text via --orientation or omit it for the default.");
	}
	if (!home || !isAbsolute(home) || resolve(home) !== home) {
		return fail("PROJECT_HOME_UNAVAILABLE", "a canonical absolute HOME is required", "Set HOME to an absolute path with no symlinks.");
	}
	return { ok: true, repo: input.repo };
}

function directorGoal(input: ProjectAddInput, session: string, repo: string): string {
	return input.goal?.trim() ?? `Own ${session}: keep ${repo} green, triaged, and moving; report blockers to the chief.`;
}

function workerOrientation(input: ProjectAddInput, session: string, repo: string, index: number, total: number): string {
	return input.orientation?.trim() ?? `You are worker ${index + 1} of ${total} in ${session} on ${repo}; take goals from the director and report findings back.`;
}

/** Minimal text insertion of one sessions entry: only the new entry's lines are added, never a reformat. */
export function insertRosterSession(text: string, name: string, entry: string): string | null {
	const key = text.indexOf('"sessions"');
	if (key < 0) return null;
	const open = text.indexOf("{", key);
	if (open < 0) return null;
	let depth = 0, inStr = false, esc = false, end = -1;
	for (let i = open; i < text.length; i++) {
		const ch = text[i]!;
		if (inStr) {
			if (esc) esc = false;
			else if (ch === "\\") esc = true;
			else if (ch === '"') inStr = false;
			continue;
		}
		if (ch === '"') { inStr = true; continue; }
		if (ch === "{") depth++;
		else if (ch === "}") {
			depth--;
			if (depth === 0) { end = i; break; }
		}
	}
	if (end < 0) return null;
	const inner = text.slice(open + 1, end);
	const lineStart = text.lastIndexOf("\n", key) + 1;
	const baseIndent = text.slice(lineStart, key).match(/^\s*/)?.[0] ?? "";
	const firstEntry = /\n(\s*)"/.exec(inner);
	const entryIndent = firstEntry?.[1] ?? baseIndent + "  ";
	const line = `\n${entryIndent}"${name}": ${entry}`;
	if (inner.trim() === "") return text.slice(0, open + 1) + line + "\n" + text.slice(end);
	return text.slice(0, open + 1) + line + "," + text.slice(open + 1);
}

/** Minimal text insertion of one fleet-watch sessions[] element. */
export function insertFleetWatchSession(text: string, entry: string): string | null {
	const key = text.indexOf('"sessions"');
	if (key < 0) return null;
	const open = text.indexOf("[", key);
	if (open < 0) return null;
	let depth = 0, inStr = false, esc = false, end = -1;
	for (let i = open; i < text.length; i++) {
		const ch = text[i]!;
		if (inStr) {
			if (esc) esc = false;
			else if (ch === "\\") esc = true;
			else if (ch === '"') inStr = false;
			continue;
		}
		if (ch === '"') { inStr = true; continue; }
		if (ch === "[") depth++;
		else if (ch === "]") {
			depth--;
			if (depth === 0) { end = i; break; }
		}
	}
	if (end < 0) return null;
	const inner = text.slice(open + 1, end);
	const lineStart = text.lastIndexOf("\n", key) + 1;
	const baseIndent = text.slice(lineStart, key).match(/^\s*/)?.[0] ?? "";
	const firstEntry = /\n(\s*)\S/.exec(inner);
	const entryIndent = firstEntry?.[1] ?? baseIndent + "  ";
	if (inner.trim() === "") return text.slice(0, open + 1) + `\n${entryIndent}${entry}\n${baseIndent}` + text.slice(end);
	return text.slice(0, end) + `,\n${entryIndent}${entry}\n${baseIndent}` + text.slice(end);
}

interface StoredFile {
	path: string;
	before: string | null;
	after: string | null;
}

function readBytes(path: string): string | null {
	try {
		return readFileSync(path).toString("base64");
	} catch {
		return null;
	}
}

function writeBytes(path: string, base64: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, Buffer.from(base64, "base64"));
	try {
		const fd = openSync(dirname(path), "r");
		try { fdatasyncSync(fd); } finally { closeSync(fd); }
	} catch { /* best effort directory durability */ }
}

export interface ProjectAddReceipt {
	schema_version: 1;
	kind: "project-add";
	id: string;
	state: "APPLIED" | "PARTIAL" | "UNDONE";
	session: string;
	repo: string;
	projectKey: string;
	profile: string;
	model: string | null;
	mission: string | null;
	agents: string[];
	coordinatorPane: string | null;
	workerPanes: string[];
	tab: string | null;
	files: StoredFile[];
	createdAt: string;
}

function receiptPath(stateRoot: string, id: string): string {
	return join(stateRoot, `project-add-${id}.json`);
}

function readReceipt(stateRoot: string, id: string): ProjectAddReceipt | null {
	if (!/^[a-f0-9-]+$/.test(id)) return null;
	let raw: string;
	try {
		raw = readFileSync(receiptPath(stateRoot, id), "utf8");
	} catch {
		return null;
	}
	try {
		const value = JSON.parse(raw) as ProjectAddReceipt;
		if (!value || typeof value !== "object" || value.schema_version !== 1 || value.kind !== "project-add" || value.id !== id) return null;
		return value;
	} catch {
		return null;
	}
}

export function planProjectAdd(input: ProjectAddInput): { ok: true; plan: ProjectAddPlan } | { ok: false; code: string; detail: string; remediation: string } {
	const home = input.env.HOME ?? "";
	const checked = checkInput(input, home);
	if (!checked.ok) return checked;
	// PLANGATE1: the gate runs in the planner, before any turn-on, roster, fleet-watch, delivery or
	// receipt read or write, so the dry run and the apply both refuse on a declared FAIL.
	const gated = planGate(input, checked.repo, home);
	if (!gated.ok) return gated;
	// PLANSTART1 (ompkit-1ra0d.252.2): project add consumes the shared bound
	// PLANVERDICT1 admission before any turn-on, roster, fleet-watch, delivery
	// or receipt read or write, so the dry run and the apply both refuse
	// together; a red, missing, stale, or mismatched admission reports
	// PLAN_GATE_RED naming every failing metric, with zero side effects.
	if (input.planStart !== undefined) {
		const start = planStartGate(input.planStart.verdict);
		if (!start.ok) return start;
	}
	const fleetWatchPath = fleetWatchConfigPath(home);
	const turnOn = resolveTurnOnPath(input.env, fleetWatchPath);
	if (!turnOn.ok) return turnOn;
	const paths = resolveProjectAddPaths(input.env, home);
	const rosterPath = resolveRosterPath(input.env, turnOn.bin);
	const repo = realpathSync(input.repo);
	const names: (string | null)[] = Array.from({ length: 1 + input.workers }, () => null);
	const seats = names.map((name, index) => ({ role: (index === 0 ? "director" : "worker") as "director" | "worker", index, name }));
	return {
		ok: true,
		plan: {
			session: input.session, repo, projectKey: repo, seats,
			stores: {
				optIn: { path: join(repo, ".omp", "fleet.json"), action: existsSync(join(repo, ".omp", "fleet.json")) ? "keep" : "create" },
				roster: { path: rosterPath, action: "insert" },
				fleetWatch: { path: paths.fleetWatchPath, action: "insert" },
			},
			turnOn: { argv: [turnOn.bin, "--turn-on", "--session", input.session, "--profile", input.profile.trim(), "--apply", "--json"] },
			deliveries: [
				{ seat: "coordinator", kind: "goal-set" as const },
				...Array.from({ length: input.workers }, (_, index) => ({ seat: `worker-${index}`, kind: "message" as const })),
			],
			mission: input.mission ?? null,
		},
	};
}

/** Turn-on script path: explicit env override, else the fleet-watch `respawnSeat` key. */
export function resolveTurnOnPath(env: NodeJS.ProcessEnv, fleetWatchPath: string): { ok: true; bin: string } | { ok: false; code: string; detail: string; remediation: string } {
	const fromEnv = env.OMP_KIT_RESPAWN_SEAT?.trim() ?? "";
	if (fromEnv !== "") {
		if (!isAbsolute(fromEnv) || resolve(fromEnv) !== fromEnv) {
			return { ok: false, code: "PROJECT_TURN_ON_INVALID", detail: "OMP_KIT_RESPAWN_SEAT must be an absolute canonical path", remediation: "Set OMP_KIT_RESPAWN_SEAT to the turn-on script path." };
		}
		return { ok: true, bin: fromEnv };
	}
	try {
		const config = JSON.parse(readFileSync(fleetWatchPath, "utf8")) as { respawnSeat?: unknown };
		if (typeof config?.respawnSeat === "string" && config.respawnSeat.trim() !== "" && isAbsolute(config.respawnSeat.trim()) && resolve(config.respawnSeat.trim()) === config.respawnSeat.trim()) {
			return { ok: true, bin: config.respawnSeat.trim() };
		}
	} catch { /* absent or unreadable config: fall through to the refusal below */ }
	return { ok: false, code: "PROJECT_TURN_ON_UNCONFIGURED", detail: "no turn-on script configured", remediation: "Set OMP_KIT_RESPAWN_SEAT to the turn-on script path, or set a fleet-watch.json respawnSeat key." };
}

/** Roster path: explicit OMP_KIT_FLEET_ROSTER override, else the turn-on script's own ROSTER file. */
export function resolveRosterPath(env: NodeJS.ProcessEnv, turnOnBin: string): string {
	const override = env.OMP_KIT_FLEET_ROSTER?.trim() ?? "";
	if (override !== "") return override;
	return join(dirname(dirname(turnOnBin)), "fleet-roster.json");
}

/**
 * Parse the real turn-on (--turn-on --apply --json) output: result ALL_NAMED with
 * per-seat rows carrying the created block ids as strings (ids exceed 2^53, so
 * they are never parsed as numbers). coordinatorPane is the director row's
 * block; workerPanes are the worker rows' blocks in order.
 */
function parseTurnOn(stdout: string, workers: number): { coordinatorPane: string; workerPanes: string[]; tab: string | null; names: string[] } | { error: string } | null {
	let value: unknown;
	try {
		value = JSON.parse(stdout);
	} catch {
		return null;
	}
	if (!value || typeof value !== "object") return null;
	const record = value as Record<string, unknown>;
	if (record.result !== "ALL_NAMED") {
		const rows = Array.isArray(record.rows) ? (record.rows as { name?: unknown; result?: unknown }[]) : [];
		return { error: `turn-on ${typeof record.result === "string" ? record.result : "refused"}: ${rows.map((row) => `${String(row.name ?? "?")}=${String(row.result ?? "?")}`).join(", ") || "no rows"}` };
	}
	const rows = Array.isArray(record.rows) ? (record.rows as Record<string, unknown>[]) : null;
	if (rows === null) return null;
	const pane = (entry: unknown): string | null => {
		if (typeof entry !== "string") return null;
		const text = entry.trim().startsWith("tern:") ? entry.trim().slice("tern:".length) : entry.trim();
		return text !== "" && /^[0-9]+$/.test(text) ? text : null;
	};
	const director = rows.find((row) => row.role === "director");
	const coordinatorPane = director === undefined ? null : pane(director.block);
	const panes: string[] = [];
	for (const row of rows.filter((row) => row.role === "worker")) {
		const id = pane(row.block);
		if (id === null) return null;
		panes.push(id);
	}
	if (coordinatorPane === null || panes.length !== workers) return null;
	const tab = record.tab === undefined || record.tab === null ? null : typeof record.tab === "string" && record.tab.trim() !== "" ? record.tab.trim() : null;
	// PLANSTART1: row names prove the started seats are the minted ones. Rows
	// without names carry no substitution evidence, so names stay [] then.
	const names = director === undefined ? [] : (() => {
		const seen: string[] = [];
		for (const row of [director, ...rows.filter((row) => row.role === "worker")]) {
			if (typeof row.name !== "string" || row.name.trim() === "") return [];
			seen.push(row.name);
		}
		return seen;
	})();
	return { coordinatorPane, workerPanes: panes, tab, names };
}
/**
 * REPOMANAGED1 (ompkit-1ra0d.247.11.1): refuse a second coordinator for the
 * same canonical repo. Only authoritative fleet-watch session rows count, and
 * only their real paths compare: a row whose repo identity is missing,
 * non-absolute, non-canonical or unreadable aborts unverified (never guessed),
 * while a verified ENOENT means that row cannot be this live repo and is
 * skipped. Same-named rows are the existing session check's business.
 */
function refuseManagedRepo(fleetWatchPath: string, session: string, repo: string): { code: string; detail: string; remediation: string } | null {
	const unverified = (name: string) => ({
		code: "PROJECT_FLEET_WATCH_INVALID",
		detail: `fleet-watch session ${name} has no verifiable repo identity`,
		remediation: "Repair the fleet-watch entry with a canonical absolute repo, or remove the stale entry; the run changed nothing.",
	});
	let fleetText: string;
	try {
		fleetText = readFileSync(fleetWatchPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
		return { code: "PROJECT_FLEET_WATCH_UNREADABLE", detail: `fleet-watch config ${fleetWatchPath} is unreadable`, remediation: "Repair the JSON file or point OMP_KIT_FLEET_WATCH_CONFIG at a readable one." };
	}
	let sessions: FleetWatchSession[];
	try {
		sessions = loadFleetWatchConfig(fleetWatchPath).sessions;
	} catch (error) {
		return { code: "PROJECT_FLEET_WATCH_INVALID", detail: `fleet-watch config ${fleetWatchPath} is invalid: ${error instanceof Error ? error.message : String(error)}`, remediation: "Repair the file; the run changed nothing." };
	}
	for (const row of sessions) {
		if (row.session === session) continue;
		const name = typeof row.session === "string" && row.session !== "" ? row.session : "(unnamed)";
		const stored: unknown = row !== null && typeof row === "object" && "repo" in row ? row.repo : undefined;
		if (typeof stored !== "string" || stored.trim() === "" || !isAbsolute(stored) || resolve(stored) !== stored) {
			return unverified(JSON.stringify(name));
		}
		let canonical: string;
		try {
			canonical = realpathSync(stored);
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
			return unverified(JSON.stringify(name));
		}
		if (canonical === repo) {
			return {
				code: "PROJECT_REPO_MANAGED",
				detail: `repo ${repo} is already managed by session ${name}`,
				remediation: `Coordinate through session ${name} (project status ${name}); a second coordinator for the same repo is not admitted and joining is not implemented.`,
			};
		}
	}
	return null;
}

/**
 * SEATMODEL1 (ompkit-1ra0d.247.10): latest model_usage model from rows
 * appended after a /switch dispatch. Older rows show the pre-switch profile
 * fallback, so only the suffix past the pre-switch byte length counts; a
 * pre-switch text that ends mid-line loses that line's tail by construction.
 */
function modelUsageAfter(text: string, beforeLength: number): string | null {
	let added = text.length >= beforeLength ? text.slice(beforeLength) : text;
	if (beforeLength > 0 && !text.slice(0, beforeLength).endsWith("\n")) {
		const cut = added.indexOf("\n");
		added = cut === -1 ? "" : added.slice(cut + 1);
	}
	let latest: string | null = null;
	for (const line of added.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		let record: unknown;
		try {
			record = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!("type" in record) || record.type !== "model_usage") continue;
		const model = "model" in record ? record.model : null;
		if (typeof model === "string" && model !== "") latest = model;
	}
	return latest;
}

/**
 * SEATMODEL1 (ompkit-1ra0d.247.10): apply the requested model pin on every
 * live seat with /switch, then prove each seat's next model_usage row carries
 * the requested model. A seat answering on another model fails the apply; a
 * seat that never journals a model never passes silently. Dispatch uses the
 * same paste plus Enter path as first delivery; proof reads the same journal
 * the goal proof reads, through the same io and observe seams.
 */
async function applySeatModelPin(input: {
	session: string;
	repo: string;
	panes: string[];
	model: string;
	deps?: ProjectAddDeps;
	pollMs: number;
	deadlineMs: number;
	wait?: (ms: number) => Promise<void>;
}): Promise<{ ok: true } | { ok: false; code: string; detail: string; remediation: string }> {
	const fail = (code: string, detail: string, remediation: string) => ({ ok: false as const, code, detail, remediation });
	const io = input.deps?.io ?? defaultTernIo();
	const observe = input.deps?.observe ?? defaultObserve;
	const wait = input.wait ?? (async (ms: number) => { await new Promise<void>((resolve) => setTimeout(resolve, ms)); });
	const payload = `/switch ${input.model}`;
	for (const block of input.panes) {
		const seat = { session: input.session, pane: `tern:${block}`, cwd: input.repo };
		let path: string | null = null;
		try {
			path = (await observe(seat, io)).sessionFile;
		} catch {
			path = null;
		}
		if (path === null) {
			return fail("SEAT_MODEL_UNPROVEN", `seat tern:${block} has no observable session file, so the requested model ${input.model} stays unproven`, "Inspect the seat, then /switch it by hand; the session entry carries the created panes.");
		}
		let before: string | null = null;
		try {
			before = io.readSessionFile(path);
		} catch {
			before = null;
		}
		if (before === null) {
			return fail("SEAT_MODEL_UNPROVEN", `seat tern:${block} journal is unreadable, so the requested model ${input.model} stays unproven`, "Inspect the seat journal, then /switch it by hand; the session entry carries the created panes.");
		}
		try {
			const pasted = io.run([ternCtlBin(), "send", block, "paste", payload]);
			if (pasted.code !== 0) {
				return fail("SEAT_SWITCH_UNDISPATCHED", `seat tern:${block} refused the /switch paste (exit ${pasted.code}); the requested model ${input.model} was not applied`, "Inspect the seat host and paste /switch by hand; the session entry carries the created panes.");
			}
			const entered = io.run([ternCtlBin(), "send", block, "keys", "Enter"]);
			if (entered.code !== 0) {
				return fail("SEAT_SWITCH_UNDISPATCHED", `seat tern:${block} refused the /switch submit (exit ${entered.code}); the requested model ${input.model} was not applied`, "Inspect the seat host and submit /switch by hand; the session entry carries the created panes.");
			}
		} catch (error) {
			return fail("SEAT_SWITCH_UNDISPATCHED", `seat tern:${block} /switch dispatch threw (${error instanceof Error ? error.message : String(error)}); the requested model was not applied`, "Inspect the seat host and /switch by hand; the session entry carries the created panes.");
		}
		const polls = Math.max(1, Math.ceil(input.deadlineMs / input.pollMs));
		let proven = false;
		for (let poll = 0; poll < polls; poll++) {
			let current: string | null = null;
			try {
				current = io.readSessionFile(path);
			} catch {
				current = null;
			}
			if (current !== null) {
				const latest = modelUsageAfter(current, before.length);
				if (latest !== null) {
					if (latest === input.model) {
						proven = true;
						break;
					}
					return fail("SEAT_MODEL_MISMATCH", `seat tern:${block} answers on ${latest}, not the requested ${input.model}`, `Inspect the seat profile fallback, /switch ${input.model} by hand, and retry; the session entry carries the created panes.`);
				}
			}
			if (poll + 1 >= polls) break;
			await wait(input.pollMs);
		}
		if (!proven) {
			return fail("SEAT_MODEL_UNPROVEN", `seat tern:${block} never journaled a model after the /switch, so the requested model ${input.model} stays unproven`, "Inspect the seat answer, then /switch it by hand; the session entry carries the created panes.");
		}
	}
	return { ok: true };
}

export interface ProjectApplyResult {
	status: "APPLIED";
	session: string;
	agents: { role: "director" | "worker"; name: string; pane: string }[];
	receiptId: string;
	census: { named: string };
}

export async function applyProjectAdd(input: ProjectAddInput): Promise<{ ok: true; result: ProjectApplyResult } | { ok: false; code: string; detail: string; remediation: string; receiptId?: string }> {
	const home = input.env.HOME ?? "";
	const checked = checkInput(input, home);
	if (!checked.ok) return checked;
	const fleetWatchPath = fleetWatchConfigPath(home);
	const turnOn = resolveTurnOnPath(input.env, fleetWatchPath);
	if (!turnOn.ok) return turnOn;
	const basePaths = resolveProjectAddPaths(input.env, home);
	const rosterPath = resolveRosterPath(input.env, turnOn.bin);
	const paths = { ...basePaths, rosterPath };
	const exec = input.deps?.exec ?? { run: defaultExec };
	const mail = input.deps?.mail ?? { call: defaultMail };
	const repo = realpathSync(input.repo);
	const session = input.session;
	const planned = planProjectAdd({ ...input, repo });
	if (!planned.ok) return planned;
	const failed = (code: string, detail: string, remediation: string, receiptId?: string) => ({ ok: false as const, code, detail, remediation, ...(receiptId === undefined ? {} : { receiptId }) });

	// Existing session: resume a pane-less entry left by an interrupted run, refuse a managed one.
	let fleetText: string | null = null;
	try {
		fleetText = readFileSync(paths.fleetWatchPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
			return failed("PROJECT_FLEET_WATCH_UNREADABLE", `fleet-watch config ${paths.fleetWatchPath} is unreadable`, "Repair the JSON file or point OMP_KIT_FLEET_WATCH_CONFIG at a readable one.");
		}
	}
	let existing: FleetWatchSession | null = null;
	if (fleetText !== null) {
		try {
			const parsed = loadFleetWatchConfig(paths.fleetWatchPath);
			existing = parsed.sessions.find((row) => row.session === session) ?? null;
		} catch (error) {
			return failed("PROJECT_FLEET_WATCH_INVALID", `fleet-watch config ${paths.fleetWatchPath} is invalid: ${error instanceof Error ? error.message : String(error)}`, "Repair the file; the run changed nothing.");
		}
		if (existing !== null && existing.coordinatorPane.trim() !== "") {
			return failed("PROJECT_SESSION_EXISTS", `session ${session} is already a managed project`, "Undo it first (project add --undo RECEIPT) or pick another --session.");
		}
	}
	// One repo, one coordinator: a different session already managing this
	// canonical repo refuses before any roster read, mint, write, turn-on,
	// delivery or receipt; the refusal names the live session.
	const managed = refuseManagedRepo(paths.fleetWatchPath, session, repo);
	if (managed !== null) return failed(managed.code, managed.detail, managed.remediation);

	// Roster names are reused on resume so a retried run never mints duplicates.
	let rosterText: string | null = null;
	try {
		rosterText = readFileSync(paths.rosterPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
			return failed("PROJECT_ROSTER_UNREADABLE", `roster ${paths.rosterPath} is unreadable`, "Repair the JSON file or point OMP_KIT_FLEET_ROSTER at a readable one.");
		}
	}
	let rosterNames: string[] | null = null;
	if (rosterText !== null) {
		try {
			const roster = JSON.parse(rosterText) as { sessions?: Record<string, { director?: unknown; workers?: unknown }> };
			const entry = roster?.sessions?.[session];
			if (entry && typeof entry === "object") {
				const director = typeof entry.director === "string" ? entry.director : null;
				const workers = Array.isArray(entry.workers) ? entry.workers.filter((name): name is string => typeof name === "string") : null;
				if (director !== null && workers !== null && workers.length === input.workers) rosterNames = [director, ...workers];
			}
		} catch {
			return failed("PROJECT_ROSTER_INVALID", `roster ${paths.rosterPath} does not parse`, "Repair the JSON file; the run changed nothing.");
		}
	}

	const checkWake = (agents: readonly string[] | null, enforceOnly = false) => {
		const policy = loadFleetLiveset(input.env, home);
		if (enforceOnly && policy.enforcement !== "enforce") return null;
		for (const agent of agents ?? [null]) {
			const held = gateFleetWake(policy, { project: repo, agent }, { action: "project-add" });
			if (held) return failed(held.code, held.detail, LIVESET_REMEDIATION);
		}
		return null;
	};
	const held = checkWake(rosterNames);
	if (held) return held;
	if (input.env.OMP_KIT_AGENT_CHROME === "1") {
		try { await localAgentChrome(false, { ompProfile: input.profile.trim(), cwd: repo }); }
		catch (error) {
			if (!(error instanceof AgentChromeError)) throw error;
			return failed(error.code, error.message, "Run omp-kit browser ensure --omp-profile NAME --json from the project and fix the refusal before starting seats.");
		}
	}

// 1. Mint seat names in the repo's Agent Mail project (skipped when the roster already names them).
// SEATMODEL1 (ompkit-1ra0d.247.10): a requested --model is a per-seat pin,
// not a receipt note. The pin is minted onto the identities, written to the
// roster seats entry, and applied on every live seat with /switch below.
const requestedModel = input.model?.trim() || null;
let agents: string[];
if (rosterNames !== null) {
	agents = rosterNames;
} else {
	agents = [];
	try {
		// MINTFIELDS1 (ompkit-1ra0d.249): Agent Mail 0.3.39 requires program and model on every identity.
		const seatModel = requestedModel ?? `omp-profile:${input.profile.trim()}`;
			for (let index = 0; index < 1 + input.workers; index++) {
				const minted = await mail.call("create_agent_identity", { project_key: repo, program: "omp", model: seatModel });
				const name = agentNameOf(minted);
				if (name === null) return failed("PROJECT_MAIL_MINT_FAILED", "Agent Mail minted an identity without a usable name", "Check the Agent Mail server health and retry; nothing was written.");
				agents.push(name);
			}
		} catch (error) {
			return failed("PROJECT_MAIL_UNAVAILABLE", `Agent Mail minting failed: ${error instanceof Error ? error.message : String(error)}`, "Check AGENTMAIL_HTTP_URL and the bearer token; nothing was written.");
		}
	}
	const [director, ...workers] = agents as [string, ...string[]];
	// PLANSTART1 (ompkit-1ra0d.252.2): the minted seats must be exactly the
	// approved configuration's seats — count, uniqueness, and per-seat
	// program/model identity — before any file store is written.
	{
		const profile = input.profile.trim();
		const seatModel = requestedModel ?? `omp-profile:${profile}`;
		const startup = validatePlanStartup({
			observed: agents.map((name) => ({ name, program: "omp", model: seatModel })),
			expected: expectedStartupSeats({ workers: input.workers, profile, model: requestedModel ?? undefined }),
		});
		if (!startup.ok) return failed(startup.code, startup.detail, startup.remediation);
	}
	const heldAtWrite = checkWake(agents, true);
	if (heldAtWrite) return heldAtWrite;

	// 2-4. File stores, snapshotting before-bytes for byte-identical undo.
	const files: StoredFile[] = [];
	const optInPath = join(repo, ".omp", "fleet.json");
	const optInBefore = readBytes(optInPath);
	if (optInBefore === null) {
		mkdirSync(join(repo, ".omp"), { recursive: true });
		writeBytes(optInPath, Buffer.from('{"enabled": true}\n', "utf8").toString("base64"));
	}
	files.push({ path: optInPath, before: optInBefore, after: readBytes(optInPath) });
	const rosterEntry = requestedModel === null
		? JSON.stringify({ director, workers })
		: JSON.stringify({ director, workers, seats: { profile: input.profile.trim(), model: requestedModel } });
	let nextRoster: string;
	if (rosterText === null) {
		nextRoster = `{\n  "sessions": {\n    "${session}": ${rosterEntry}\n  }\n}\n`;
	} else {
		const inserted = insertRosterSession(rosterText, session, rosterEntry);
		if (inserted === null) return failed("PROJECT_ROSTER_UNEDITABLE", `roster ${paths.rosterPath} has no sessions object to extend`, "Repair the roster JSON shape; agents were minted but no file was changed.");
		nextRoster = inserted;
	}
	const rosterBefore = readBytes(paths.rosterPath);
	if (rosterNames === null) {
		mkdirSync(dirname(paths.rosterPath), { recursive: true });
		writeFileSync(paths.rosterPath, nextRoster);
	}
	files.push({ path: paths.rosterPath, before: rosterBefore, after: readBytes(paths.rosterPath) });
	const placeholder = (prefix: string, index: number): string => `__PROJECTADD_${prefix}_${index}__`;
	const entryFor = (coordinatorPane: string, workerPanes: string[]): FleetWatchSession => ({
		session,
		coordinatorPane,
		coordinatorSession: session,
		repo,
		workerPanes,
		skipLabels: [],
		...(input.mission !== undefined ? { mission: input.mission } : {}),
	});
	const paneLess: FleetWatchSession = entryFor(placeholder("PANE", 0), workers.map((_, index) => placeholder("WORKER", index)));
	let nextFleet: string;
	if (fleetText === null) {
		nextFleet = JSON.stringify({ enabled: true, intervalSeconds: 120, noDecisionChecks: 5, sessions: [paneLess] }, null, 2) + "\n";
	} else {
		const inserted = insertFleetWatchSession(fleetText, JSON.stringify(paneLess));
		if (inserted === null) return failed("PROJECT_FLEET_WATCH_UNEDITABLE", `fleet-watch config ${paths.fleetWatchPath} has no sessions array to extend`, "Repair the fleet-watch JSON shape; agents were minted but no file was changed.");
		nextFleet = inserted;
	}
	const fleetBefore = readBytes(paths.fleetWatchPath);
	if (existing === null) {
		mkdirSync(dirname(paths.fleetWatchPath), { recursive: true });
		writeFileSync(paths.fleetWatchPath, nextFleet);
	}
	files.push({ path: paths.fleetWatchPath, before: fleetBefore, after: readBytes(paths.fleetWatchPath) });

	// Receipt first: everything after this point is resumable and undoable.
	const receiptId = randomUUID();
	const receipt: ProjectAddReceipt = {
		schema_version: 1, kind: "project-add", id: receiptId, state: "PARTIAL",
		session, repo, projectKey: repo, profile: input.profile.trim(), model: input.model?.trim() ?? null,
		mission: input.mission ?? null, agents, coordinatorPane: null, workerPanes: [], tab: null,
		files, createdAt: new Date().toISOString(),
	};
	try {
		writePrivate(join(paths.stateRoot, `project-add-${receiptId}.json`), JSON.stringify(receipt, null, 2) + "\n");
	} catch (error) {
		return failed("PROJECT_RECEIPT_UNWRITABLE", `project receipt is unwritable: ${error instanceof Error ? error.message : String(error)}`, "Repair the state root; file stores were written and need project add --undo once receipts work.");
	}

	// 5. Turn-on, then record the created pane ids back into fleet-watch (textual placeholder swap).
	let turnOnRun: { code: number; out: string; err: string };
	try {
		turnOnRun = await exec.run([turnOn.bin, "--turn-on", "--session", session, "--profile", input.profile.trim(), "--apply", "--json"], { cwd: repo, deadlineMs: 300_000 });
	} catch (error) {
		return failed("PROJECT_TURN_ON_FAILED", `turn-on threw: ${error instanceof Error ? error.message : String(error)}`, "Inspect the seat host, then retry; the pane-less session entry resumes.", receiptId);
	}
	if (turnOnRun.code !== 0) {
		return failed("PROJECT_TURN_ON_FAILED", `turn-on exited ${turnOnRun.code}: ${turnOnRun.err.slice(0, 500) || turnOnRun.out.slice(0, 500)}`, "Inspect the seat host, then retry; the pane-less session entry resumes.", receiptId);
	}
	let panes: { coordinatorPane: string; workerPanes: string[]; tab: string | null };
	const turnOnPanes = parseTurnOn(turnOnRun.out, input.workers);
	if (turnOnPanes === null) {
		return failed("PROJECT_TURN_ON_UNPARSEABLE", "turn-on output did not name the created panes", "Inspect the seat host, then retry; the pane-less session entry resumes.", receiptId);
	}
	if ("error" in turnOnPanes) {
		return failed("PROJECT_TURN_ON_FAILED", turnOnPanes.error, "Inspect the seat host and roster entry, then retry; the pane-less session entry resumes.", receiptId);
	}
	// PLANSTART1: when the turn-on names its started seats, they must be
	// exactly the minted ones — a substituted or hidden seat refuses here,
	// before any pane id is recorded.
	if (turnOnPanes.names.length > 0) {
		const minted = new Set(agents);
		const started = new Set(turnOnPanes.names);
		const extra = turnOnPanes.names.filter((name) => !minted.has(name));
		const missing = agents.filter((name) => !started.has(name));
		if (extra.length > 0 || missing.length > 0 || turnOnPanes.names.length !== agents.length) {
			return failed("PROJECT_STARTUP_MISMATCH",
				`turn-on started [${turnOnPanes.names.join(", ")}] but the minted seats are [${agents.join(", ")}]${extra.length > 0 ? `; hidden: ${extra.join(", ")}` : ""}${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""}`,
				"Inspect the seat host and roster entry, then retry; the pane-less session entry resumes.", receiptId);
		}
	}
	panes = turnOnPanes;
	try {
		let patched = readFileSync(paths.fleetWatchPath, "utf8");
		patched = patched.split(placeholder("PANE", 0)).join(`tern:${panes.coordinatorPane}`);
		workers.forEach((_, index) => {
			patched = patched.split(placeholder("WORKER", index)).join(`tern:${panes.workerPanes[index]!}`);
		});
		if (patched.includes("__PROJECTADD_")) throw new Error("unreplaced placeholder");
		JSON.parse(patched);
		loadFleetWatchConfig(paths.fleetWatchPath);
		writeFileSync(paths.fleetWatchPath, patched);
	} catch {
		return failed("PROJECT_FLEET_WATCH_PATCH_FAILED", "created panes could not be recorded back into fleet-watch", "Record coordinatorPane/workerPanes by hand, then retry delivery; the pane-less session entry resumes.", receiptId);
	}
	// NOTE: loadFleetWatchConfig above validated the pre-patch file; re-validate the patched bytes.
	try {
		const reparsed = JSON.parse(readFileSync(paths.fleetWatchPath, "utf8")) as { sessions?: unknown };
		if (!Array.isArray(reparsed.sessions) || !reparsed.sessions.some((row) => (row as FleetWatchSession)?.session === session)) {
			throw new Error("session entry missing after patch");
		}
	} catch {
		return failed("PROJECT_FLEET_WATCH_PATCH_FAILED", "patched fleet-watch does not carry the session", "Repair fleet-watch by hand; the pane-less session entry resumes.", receiptId);
	}
	receipt.coordinatorPane = panes.coordinatorPane;
	receipt.workerPanes = panes.workerPanes;
	receipt.tab = panes.tab;

	// 6. First goals with proof, reusing the kit's send proof machinery (never ad hoc).
	const io = input.deps?.io;
	const observe = input.deps?.observe ?? defaultObserve;
	const wait = input.deps?.wait;
	const pollMs = input.pollMs ?? 50;
	const deadlineMs = input.deadlineMs ?? 20_000;
	const goalText = `/goal set ${directorGoal(input, session, repo)}`;
	const heldAfterTurnOn = checkWake(agents, true);
	const heldDirector = gateFleetWake(loadFleetLiveset(input.env, home), { project: repo, agent: director, seat: `tern:${panes.coordinatorPane}` },
		{ action: "project-add first goal" });
	if (heldDirector) return failed(heldDirector.code, heldDirector.detail, LIVESET_REMEDIATION, receiptId);
	if (heldAfterTurnOn) return { ...heldAfterTurnOn, receiptId };
	const goal = await deliverFirstSeatGoal({
		seat: { session, pane: `tern:${panes.coordinatorPane}`, cwd: repo }, text: goalText, ...(io === undefined ? {} : { io }),
		observe, pollMs, deadlineMs, ...(wait === undefined ? {} : { wait }),
	});
	if (goal.status !== "OK") {
		return failed("PROJECT_GOAL_UNPROVEN", `director goal has no consumption proof: ${goal.detail}`, "Inspect the seat, then deliver by hand; the session entry carries the created panes.", receiptId);
	}
	for (let index = 0; index < workers.length; index++) {
		const heldWorker = gateFleetWake(loadFleetLiveset(input.env, home), { project: repo, agent: workers[index]!, seat: `tern:${panes.workerPanes[index]!}` },
			{ action: "project-add orientation" });
		if (heldWorker) return failed(heldWorker.code, heldWorker.detail, LIVESET_REMEDIATION, receiptId);
		const oriented = await deliverFirstSeatGoal({
			seat: { session, pane: `tern:${panes.workerPanes[index]!}`, cwd: repo },
			text: workerOrientation(input, session, repo, index, workers.length), ...(io === undefined ? {} : { io }),
			observe, pollMs, deadlineMs, ...(wait === undefined ? {} : { wait }),
		});
		if (oriented.status !== "OK") {
			return failed("PROJECT_ORIENTATION_UNPROVEN", `worker ${index} orientation has no consumption proof: ${oriented.detail}`, "Inspect the seat, then deliver by hand; the session entry carries the created panes.", receiptId);
		}
	}
	// SEATMODEL1: apply the requested model pin on every live seat with /switch
	// and prove it from each seat's next model_usage row; a seat answering on
	// another model fails the apply instead of running the wrong model.
	if (requestedModel !== null) {
		const pinned = await applySeatModelPin({
			session, repo, panes: [panes.coordinatorPane, ...panes.workerPanes],
			model: requestedModel, deps: input.deps, pollMs, deadlineMs, ...(wait === undefined ? {} : { wait }),
		});
		if (!pinned.ok) return failed(pinned.code, pinned.detail, pinned.remediation, receiptId);
	}

	receipt.state = "APPLIED";
	receipt.files = receipt.files.map((file) => ({ ...file, after: readBytes(file.path) }));
	try {
		atomicReplaceBytes(join(paths.stateRoot, `project-add-${receiptId}.json`), Buffer.from(JSON.stringify(receipt, null, 2) + "\n"), { mode: 0o600, durability: "full" });
	} catch (error) {
		return failed("PROJECT_RECEIPT_UNWRITABLE", `project receipt update failed: ${error instanceof Error ? error.message : String(error)}`, "The project is live; record the receipt id by hand.", receiptId);
	}
	return {
		ok: true,
		result: {
			status: "APPLIED", session,
			agents: [
				{ role: "director", name: director, pane: `tern:${panes.coordinatorPane}` },
				...workers.map((name, index) => ({ role: "worker" as const, name, pane: `tern:${panes.workerPanes[index]!}` })),
			],
			receiptId, census: { named: `${agents.length}/${agents.length}` },
		},
	};
}

export async function undoProjectAdd(input: { receiptId: string; env: NodeJS.ProcessEnv; deps?: ProjectAddDeps }): Promise<{ ok: true; undone: { session: string; files: string[]; panes: string[]; agents: string[] } } | { ok: false; code: string; detail: string; remediation: string }> {
	const home = input.env.HOME ?? "";
	if (!home || !isAbsolute(home) || resolve(home) !== home) {
		return fail("PROJECT_HOME_UNAVAILABLE", "a canonical absolute HOME is required", "Set HOME to an absolute path with no symlinks.");
	}
	const paths = resolveProjectAddPaths(input.env, home);
	const exec = input.deps?.exec ?? { run: defaultExec };
	const mail = input.deps?.mail ?? { call: defaultMail };
	const failed = (code: string, detail: string, remediation: string) => ({ ok: false as const, code, detail, remediation });
	if (!/^[a-f0-9-]+$/.test(input.receiptId)) return failed("PROJECT_RECEIPT_INVALID", "receipt id is malformed", "Pass a project-add receipt id from a previous apply.");
	const receipt = readReceipt(paths.stateRoot, input.receiptId);
	if (receipt === null) return failed("PROJECT_RECEIPT_INVALID", "project receipt is missing or malformed", "Pass a project-add receipt id from a previous apply.");
	if (receipt.state === "UNDONE") return failed("PROJECT_ALREADY_UNDONE", "this receipt was already undone", "Nothing to do.");
	for (const file of receipt.files) {
		const live = readBytes(file.path);
		const after = file.after;
		if (live !== after) {
			return failed("PROJECT_UNDO_POSTIMAGE_CHANGED", `${file.path} no longer matches the applied state`, "Restore by hand; the receipt is kept for inspection.");
		}
	}
	try {
		for (const name of receipt.agents) {
			await mail.call("deregister_agent", { project_key: receipt.projectKey, agent_name: name });
		}
	} catch (error) {
		return failed("PROJECT_UNDO_MAIL_FAILED", `Agent Mail deregistration failed: ${error instanceof Error ? error.message : String(error)}`, "Retry undo once the Agent Mail server is reachable; no file was restored.");
	}
	const ternBin = input.env.TERN_CTL_BIN?.trim() || "tern";
	const closed: string[] = [];
	try {
		const panes = [...(receipt.coordinatorPane === null ? [] : [receipt.coordinatorPane]), ...receipt.workerPanes];
		for (const pane of panes) {
			const closedPane = await exec.run([ternBin, "close", `${receipt.session}/${pane}`], { deadlineMs: 60_000 });
			if (closedPane.code !== 0) throw new Error(`tern close ${pane} exited ${closedPane.code}`);
			closed.push(pane);
		}
	} catch (error) {
		return failed("PROJECT_UNDO_CLOSE_FAILED", `seat teardown failed: ${error instanceof Error ? error.message : String(error)}`, "Close the seats by hand, then retry undo; no file was restored.");
	}
	for (const file of receipt.files) {
		if (file.before === null) {
			try { unlinkSync(file.path); } catch { /* already absent */ }
		} else {
			writeBytes(file.path, file.before);
		}
	}
	try {
		atomicReplaceBytes(join(paths.stateRoot, `project-add-${input.receiptId}.json`), Buffer.from(JSON.stringify({ ...receipt, state: "UNDONE" }, null, 2) + "\n"), { mode: 0o600, durability: "full" });
	} catch (error) {
		return failed("PROJECT_RECEIPT_UNWRITABLE", `undo receipt update failed: ${error instanceof Error ? error.message : String(error)}`, "Stores were restored; record the receipt state by hand.");
	}
	return { ok: true, undone: { session: receipt.session, files: receipt.files.map((file) => file.path), panes: closed, agents: receipt.agents } };
}


/** PROJECTGOAL1: replace the director seat's goal in place. No registry field, no receipt, no new state. */
export const PROJECT_GOAL_MAX_BYTES = 16 * 1024;

export interface ProjectGoalInput {
	session: string;
	set?: string;
	fromFile?: string;
	pause?: boolean;
	drop?: boolean;
	planAdmission?: { planPath: string; mission: string; trackerRoot: string; receiptSha256: string };
	/** PLANSTART1 (ompkit-1ra0d.252.2): shared bound PLANVERDICT1 admission consumed before any goal send. */
	planStart?: { verdict: PlanVerdictAdmission };
	env: NodeJS.ProcessEnv;
	deps?: ProjectAddDeps;
	pollMs?: number;
	deadlineMs?: number;
}

export interface ProjectGoalPlan {
	session: string;
	seat: string;
	currentGoal: string | null;
	newGoal: string | null;
	deliveries: { seat: string; kind: "goal-resume" | "goal-set" | "goal-pause" | "goal-drop" }[];
	gate: { paused: boolean; pullEnabled: boolean | null };
	admission: PlanningAdmissionBinding | "not-bound";
}

export interface ProjectGoalApplied {
	status: "APPLIED" | "PAUSED" | "DROPPED";
	session: string;
	seat: string;
	previousGoal: string | null;
	goalId: string;
	admission: PlanningAdmissionBinding | "not-bound";
}

function failGoal(code: string, detail: string, remediation: string): { ok: false; code: string; detail: string; remediation: string } {
	return { ok: false, code, detail, remediation };
}

function readGoalFileCapped(path: string): { ok: true; text: string } | { ok: false; code: string; detail: string; remediation: string } {
	let size: number;
	try {
		size = statSync(path).size;
	} catch {
		return { ok: false, code: "PROJECT_GOAL_INVALID", detail: `goal file ${path} is unreadable`, remediation: "Pass a readable file via --from-file FILE." };
	}
	if (!Number.isFinite(size) || size > PROJECT_GOAL_MAX_BYTES) {
		return { ok: false, code: "PROJECT_GOAL_INVALID", detail: `goal file ${path} is over the 16 KiB cap`, remediation: "Pass a goal text of at most 16 KiB." };
	}
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return { ok: false, code: "PROJECT_GOAL_INVALID", detail: `goal file ${path} is unreadable`, remediation: "Pass a readable file via --from-file FILE." };
	}
	if (Buffer.byteLength(text, "utf8") > PROJECT_GOAL_MAX_BYTES) {
		return { ok: false, code: "PROJECT_GOAL_INVALID", detail: `goal file ${path} is over the 16 KiB cap`, remediation: "Pass a goal text of at most 16 KiB." };
	}
	return { ok: true, text };
}

/** Goal text from exactly one source, capped, with no second slash command. */
export function resolveGoalText(input: { set?: string; fromFile?: string }): { ok: true; text: string } | { ok: false; code: string; detail: string; remediation: string } {
	if ((input.set === undefined && input.fromFile === undefined) || (input.set !== undefined && input.fromFile !== undefined)) {
		return failGoal("PROJECT_GOAL_INVALID", "goal needs exactly one source", "Pass the new goal via --set TEXT or --from-file FILE.");
	}
	let raw: string;
	if (typeof input.set === "string") {
		raw = input.set;
	} else if (typeof input.fromFile === "string" && input.fromFile.trim() !== "") {
		const read = readGoalFileCapped(input.fromFile);
		if (!read.ok) return read;
		raw = read.text;
	} else {
		return failGoal("PROJECT_GOAL_INVALID", "goal must not be blank", "Pass the new goal via --set TEXT or --from-file FILE.");
	}
	const text = raw.trim();
	if (text === "") return failGoal("PROJECT_GOAL_INVALID", "goal must not be blank", "Pass the new goal via --set TEXT or --from-file FILE.");
	if (text.includes(String.fromCharCode(0))) return failGoal("PROJECT_GOAL_INVALID", "goal must not contain a NUL byte", "Pass plain text with no NUL bytes.");
	if (Buffer.byteLength(text, "utf8") > PROJECT_GOAL_MAX_BYTES) {
		return failGoal("PROJECT_GOAL_INVALID", "goal is over the 16 KiB cap", "Pass a goal text of at most 16 KiB.");
	}
	// CR-only Mac-classic breaks count as line breaks, like LF and CRLF.
	for (const paragraph of text.split("\n")) {
		for (const line of paragraph.split("\r")) {
			if (line.trimStart().startsWith("/")) {
				return failGoal("PROJECT_GOAL_INVALID", "goal text carries a second slash command", "Pass a single goal objective with no line starting with /.");
			}
		}
	}
	return { ok: true, text };
}
export type ProjectGoalMode = "set" | "pause" | "drop";

/** Exactly one goal action: replace (--set/--from-file), park (--pause) or drop (--drop). */
export function resolveGoalMode(input: { set?: string; fromFile?: string; pause?: boolean; drop?: boolean }): { ok: true; mode: ProjectGoalMode } | { ok: false; code: string; detail: string; remediation: string } {
	const sources = (input.set !== undefined ? 1 : 0) + (input.fromFile !== undefined ? 1 : 0) + (input.pause === true ? 1 : 0) + (input.drop === true ? 1 : 0);
	if (sources !== 1) return failGoal("PROJECT_GOAL_INVALID", "goal needs exactly one action", "Pass exactly one of --set TEXT, --from-file FILE, --pause or --drop.");
	if (input.pause === true) return { ok: true, mode: "pause" };
	if (input.drop === true) return { ok: true, mode: "drop" };
	return { ok: true, mode: "set" };
}

function locateGoalDirector(input: ProjectGoalInput, home: string): { ok: true; entry: FleetWatchSession; paths: ProjectAddPaths } | { ok: false; code: string; detail: string; remediation: string } {
	if (!SESSION_NAME.test(input.session)) {
		return failGoal("PROJECT_SESSION_INVALID", `session ${JSON.stringify(input.session)} must match [a-z0-9][a-z0-9-]*`, "Pick the lowercase session name the project was added with.");
	}
	const paths = resolveProjectAddPaths(input.env, home);
	let config: { sessions: FleetWatchSession[] };
	try {
		config = loadFleetWatchConfig(paths.fleetWatchPath);
	} catch (error) {
		return failGoal("PROJECT_FLEET_WATCH_INVALID", `fleet-watch config ${paths.fleetWatchPath} is invalid: ${error instanceof Error ? error.message : String(error)}`, "Repair the file; the goal was not changed.");
	}
	const entry = config.sessions.find((row) => row.session === input.session) ?? null;
	if (entry === null) return failGoal("PROJECT_SESSION_UNKNOWN", `session ${input.session} is not a managed project`, "Add it first with project add.");
	const bare = (pane: string): string | null => {
		const text = pane.startsWith("tern:") ? pane.slice("tern:".length) : pane;
		return /^[0-9]+$/.test(text) ? text : null;
	};
	if (bare(entry.coordinatorPane) === null || entry.workerPanes.some((pane) => bare(pane) === null)) {
		return failGoal("PROJECT_PANES_UNRECORDED", `session ${input.session} has no recorded panes yet`, "Wait for project add to finish recording them.");
	}
	return { ok: true, entry, paths };
}

interface DirectorGoalState {
	sessionFile: string;
	activeGoal: { id: string; objective: string } | null;
	paused: boolean;
}

function goalRecordOf(value: unknown): { mode: unknown; goal: { id?: unknown; objective?: unknown; status?: unknown } | null } | null {
	if (typeof value !== "object" || value === null) return null;
	const record = value as Record<string, unknown>;
	if (record.type !== "mode_change" || typeof record.mode !== "string") return null;
	const data = (typeof record.data === "object" && record.data !== null ? record.data : null) as Record<string, unknown> | null;
	const goal = (data !== null && typeof data.goal === "object" && data.goal !== null ? data.goal : null) as Record<string, unknown> | null;
	return { mode: record.mode, goal: goal === null ? null : { id: goal.id, objective: goal.objective, status: goal.status } };
}

/** Latest session mode wins; ordinary messages do not change goal state. A pause also reports its
 * record timestamp (pausedAt) so a reader can tell a restore-caused pause from one made before boot. */
function scanGoalState(text: string, complete = true): { activeGoal: { id: string; objective: string } | null; paused: boolean; pausedAt?: string } | null {
	if (!complete && !text.endsWith("\n")) return null;
	const lines = text.split("\n");
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index]!;
		if (line.trim() === "") continue;
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			if (!complete) return null;
			continue;
		}
		const record = goalRecordOf(value);
		if (record === null) continue;
		if (typeof value !== "object" || value === null) continue;
		const id = (value as Record<string, unknown>).id;
		if (typeof id !== "string" || id === "") {
			if (!complete) return null;
			continue;
		}
		if (record.mode === "goal_paused") {
			const at = (value as Record<string, unknown>).timestamp;
			return { activeGoal: null, paused: true, ...(typeof at === "string" ? { pausedAt: at } : {}) };
		}
		if (record.mode !== "goal") return { activeGoal: null, paused: false };
		const goal = record.goal;
		if (goal === null || typeof goal.id !== "string" || goal.id === "" || typeof goal.objective !== "string" || typeof goal.status !== "string") {
			if (!complete) return null;
			continue;
		}
		return goal.status === "active" ? { activeGoal: { id: goal.id, objective: goal.objective }, paused: false } : { activeGoal: null, paused: false };
	}
	return complete ? { activeGoal: null, paused: false } : null;
}


async function readDirectorGoalState(input: { session: string; pane: string; repo: string; env: NodeJS.ProcessEnv; io: TernObserverIo }): Promise<{ ok: true; state: DirectorGoalState } | { ok: false; code: string; detail: string; remediation: string }> {
	const seat: TernSeatBinding = { session: input.session, pane: input.pane, windowKey: "", cwd: input.repo, identityProject: input.repo };
	let observation;
	try {
		observation = await observeTernSeat(seat, input.io, {});
	} catch (error) {
		return failGoal("OBSERVATION_UNKNOWN", `seat observation failed: ${error instanceof Error ? error.message : String(error)}`, "Inspect the seat host; the goal was not changed.");
	}
	if (observation.state === "DEAD") return failGoal("SEAT_DEAD", "seat pane is dead; zero sends", "Restart the seat, then set the goal again.");
	const sessionFile = observation.sessionFile;
	if (sessionFile === null) return failGoal("OBSERVATION_UNKNOWN", "seat has no readable session file; zero sends", "Inspect the seat host; the goal was not changed.");
	const journal = readSessionView(input.io, sessionFile, undefined, "bounded");
	if (journal === null) return failGoal("OBSERVATION_UNKNOWN", "seat session file is unreadable; zero sends", "Inspect the seat host; the goal was not changed.");
	const cut = journal.tailStart > 0 && journal.cutAtRecord !== true;
	const boundary = cut ? journal.tail.indexOf(0x0a) : -1;
	const scanned = cut && boundary < 0 ? null : scanGoalState(journal.tail.toString("utf8", cut ? boundary + 1 : 0), journal.tailStart === 0);
	if (scanned === null) return failGoal("OBSERVATION_UNKNOWN", "goal checkpoint is unavailable in the session window; zero sends", "Wait for a complete native goal checkpoint; the goal was not changed.");
	return { ok: true, state: { sessionFile, activeGoal: scanned.activeGoal, paused: scanned.paused } };
}

function goalGateOf(entry: FleetWatchSession, paused: boolean): TernSendGate {
	return { ...(paused ? { paused: true as const } : {}), ...(entry.pullEnabled === false ? { pullEnabled: false as const } : {}) };
}

type GoalRefusal = { ok: false; code: string; detail: string; remediation: string };

function projectGoalPayload(input: ProjectGoalInput, paused: boolean, text: string) {
	const selection = input.planAdmission;
	if (selection === undefined) return { ok: true as const, text };
	if (paused) return failGoal("PLAN_ADMISSION_PAUSED", "Plan-bound replacement cannot resume a paused goal; zero sends", "Only the existing explicit resume authority can unpause the goal.");
	const boundText = `${text}\n[Planning admission ${selection.mission} ${selection.receiptSha256}]`;
	if (Buffer.byteLength(boundText, "utf8") > PROJECT_GOAL_MAX_BYTES)
		return failGoal("PROJECT_GOAL_INVALID", "Goal plus its admission binding exceeds 16 KiB; zero sends", "Shorten the goal text.");
	return { ok: true as const, text: boundText };
}

function checkGoalAdmission(selection: NonNullable<ProjectGoalInput["planAdmission"]>, repo: string, env: NodeJS.ProcessEnv, deadlineMs?: number) {
	const result = readPlanningAdmission({ ...selection, allowedRoot: repo, env, deadlineMs });
	if (result.verdict !== "PASS")
		return failGoal(result.verdict === "FAIL" ? "PLAN_ADMISSION_REJECTED" : "PLAN_ADMISSION_UNKNOWN",
			result.diagnostics.map(row => `${row.code} ${row.slug ?? ""} ${row.target ?? ""}: ${row.message}`).join("\n"),
			"Run planning convert --admit on the selected plan and landed tracker; resolve its typed diagnostics.");
	if (result.binding.receipt_sha256 !== selection.receiptSha256)
		return failGoal("PLAN_ADMISSION_STALE", "Approved receipt differs from the current plan, review, oracle, acceptance or DAG; zero sends",
			"Review and explicitly approve the new binding before attempting another plan-bound dispatch.");
	return { ok: true as const, binding: result.binding };
}

export async function planProjectGoal(input: ProjectGoalInput): Promise<{ ok: true; plan: ProjectGoalPlan } | { ok: false; code: string; detail: string; remediation: string }> {
	const home = input.env.HOME ?? "";
	if (!home || !isAbsolute(home) || resolve(home) !== home) {
		return failGoal("PROJECT_HOME_UNAVAILABLE", "a canonical absolute HOME is required", "Set HOME to an absolute path with no symlinks.");
	}
	const mode = resolveGoalMode(input);
	if (!mode.ok) return mode;
	const text = mode.mode === "set" ? resolveGoalText(input) : null;
	if (text !== null && !text.ok) return text;
	// PLANSTART1 (ompkit-1ra0d.252.2): a bound goal set consumes the shared
	// bound PLANVERDICT1 admission before any read of the seat. Explicit pause
	// and drop legs are owner actions and bypass this gate.
	if (input.planStart !== undefined && mode.mode === "set") {
		const start = planStartGate(input.planStart.verdict);
		if (!start.ok) return start;
	}
	const located = locateGoalDirector(input, home);
	if (!located.ok) return located;
	const pane = located.entry.coordinatorPane;
	const io = input.deps?.io ?? defaultTernIo();
	const read = await readDirectorGoalState({ session: input.session, pane, repo: located.entry.repo, env: input.env, io });
	if (!read.ok) return read;
	if (mode.mode === "pause") {
		return {
			ok: true,
			plan: {
				session: input.session, seat: pane,
				currentGoal: read.state.activeGoal === null ? null : read.state.activeGoal.objective,
				newGoal: null,
				deliveries: [{ seat: pane, kind: "goal-pause" as const }],
				gate: { paused: read.state.paused, pullEnabled: located.entry.pullEnabled ?? null },
				admission: "not-bound",
			},
		};
	}
	if (mode.mode === "drop") {
		return {
			ok: true,
			plan: {
				session: input.session, seat: pane,
				currentGoal: read.state.activeGoal === null ? null : read.state.activeGoal.objective,
				newGoal: null,
				deliveries: [{ seat: pane, kind: "goal-drop" as const }],
				gate: { paused: read.state.paused, pullEnabled: located.entry.pullEnabled ?? null },
				admission: "not-bound",
			},
		};
	}
	const payload = projectGoalPayload(input, read.state.paused, text !== null && text.ok ? text.text : "");
	if (!payload.ok) return payload;
	const admission = input.planAdmission ? checkGoalAdmission(input.planAdmission, located.entry.repo, input.env) : null;
	if (admission !== null && !admission.ok) return admission;
	return {
		ok: true,
		plan: {
			session: input.session, seat: pane,
			currentGoal: read.state.activeGoal === null ? null : read.state.activeGoal.objective,
			newGoal: payload.text,
			deliveries: read.state.paused
				? [{ seat: pane, kind: "goal-resume" as const }, { seat: pane, kind: "goal-set" as const }]
				: [{ seat: pane, kind: "goal-set" as const }],
			gate: { paused: read.state.paused, pullEnabled: located.entry.pullEnabled ?? null },
			admission: admission?.binding ?? "not-bound",
		},
	};
}

interface GoalResumeProof {
	sessionFile: string;
	offset: number;
	entryId: string;
}

function recordIdsOf(text: string): Set<string> {
	const ids = new Set<string>();
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		try {
			const value = JSON.parse(line) as { id?: unknown };
			if (typeof value === "object" && value !== null && typeof value.id === "string" && value.id !== "") ids.add(value.id);
		} catch {
			/* Unparseable tail lines never prove. */
		}
	}
	return ids;
}

/** A post-cursor mode_change proves a resume when it returns to active goal mode. */
function isResumedModeChange(value: unknown): boolean {
	const record = goalRecordOf(value);
	if (record === null || record.mode !== "goal") return false;
	return record.goal !== null && record.goal.status === "active" && typeof record.goal.id === "string" && record.goal.id !== "";
}

/**
 * PROJECTGOAL1 resume leg: send `/goal resume` through the native turn and
 * prove the return to active goal mode from the bound journal. `/goal set`
 * on a paused goal only warns, so a paused seat resumes first; `/goal drop`
 * is never sent (its confirm picker has nobody to answer it over the native
 * turn). Gate first (zero sends on refuse), then the same
 * observe/identify/binding checks the proven send path performs, then a
 * cursor-pinned poll for an active goal entry descending from the pre-send
 * journal. A goal-state pause never refuses here: resuming clears it.
 */
export async function deliverGoalResume(input: {
	seat: TernSeatBinding;
	io: TernObserverIo;
	gate?: TernSendGate;
	env?: NodeJS.ProcessEnv;
	pollMs?: number;
	deadlineMs?: number;
	wait?: (ms: number) => Promise<void>;
}): Promise<{ ok: true; proof: GoalResumeProof } | { ok: false; code: string; detail: string; remediation: string }> {
	const failed = (code: string, detail: string, remediation: string) => ({ ok: false as const, code, detail, remediation });
	const gate = input.gate ?? {};
	if (gate.pullEnabled === false) return failed("GATE_PULL_DISABLED", "pullEnabled is false; zero sends", "Re-enable pulls for the project, then set the goal again.");
	const io = input.io;
	const pollMs = input.pollMs ?? 50;
	const deadlineMs = input.deadlineMs ?? 20_000;
	const wait = input.wait ?? (async (ms: number) => { await new Promise<void>((resolve) => setTimeout(resolve, ms)); });
	const paneId = ternPaneId(input.seat.pane);
	if (typeof input.seat.session !== "string" || !input.seat.session.trim() || paneId === null) {
		return failed("PLANE_SEAT_UNBOUND", "seat needs a configured session and exact pane id; zero sends", "Repair the project registration; the goal was not changed.");
	}
	let observation;
	try {
		observation = await observeTernSeat(input.seat, io, {});
	} catch (error) {
		return failed("OBSERVATION_UNKNOWN", `seat observation failed: ${error instanceof Error ? error.message : String(error)}`, "Inspect the seat host; the goal was not changed.");
	}
	if (observation.state === "DEAD") return failed("SEAT_DEAD", "seat pane is dead; zero sends", "Restart the seat, then set the goal again.");
	if (observation.state !== "IDLE" || observation.runtimeBinding === null) {
		return failed("OBSERVATION_UNKNOWN", `seat not provably idle (${observation.reason ?? "unknown"}); zero sends`, "Wait for the seat to settle, then set the goal again.");
	}
	if (typeof input.seat.identityProject !== "string") {
		return failed("PLANE_SEAT_UNBOUND", "caller Agent Mail project is unavailable; zero sends", "Repair the project registration; the goal was not changed.");
	}
	const identity = await identifyTernSeat({ ...input.seat, identityProject: input.seat.identityProject }, io, {});
	if (identity.status !== "IDENTIFIED" || identity.runtimeBinding === null) {
		return failed(identity.status === "REFUSED" ? identity.code : "IDENTITY_UNKNOWN", `seat identity not bound (${identity.reason}); zero sends`, "Inspect the seat and Agent Mail; the goal was not changed.");
	}
	const ob = observation.runtimeBinding;
	const ib = identity.runtimeBinding;
	if (ob.sessionFile !== ib.sessionFile || ob.sessionUuid !== ib.sessionUuid
		|| ob.paneId !== ib.paneId || ob.sessionId !== ib.sessionId
		|| ob.foregroundPid !== ib.foregroundPid || ob.foregroundStarted !== ib.foregroundStarted) {
		return failed("SEAT_REBOUND", "observe/identify runtime bindings differ; seat moved, zero sends", "Wait for the seat to settle, then set the goal again.");
	}
	const sessionFile = ob.sessionFile;
	const journalView = readSessionView(io, sessionFile);
	if (journalView === null) return failed("ELIGIBILITY_UNKNOWN", "session file unreadable; zero sends", "Inspect the seat host; the goal was not changed.");
	const journal = parseSessionView(journalView);
	if (journal.status !== "KNOWN") return failed("ELIGIBILITY_UNSETTLED", "turn not settled; zero sends", "Wait for the seat to settle, then set the goal again.");
	const cursorBytes = journalView.fileSize;
	const knownIds = recordIdsOf(journalView.tail.toString("utf8"));
	const lua = buildNativeSendTurn(paneId, "/goal resume");
	if (lua === null) return failed("BLOCK_UNWIREABLE", "block not a bare decimal pane id; zero sends", "Repair the project registration; the goal was not changed.");
	const held = gateFleetWake(loadFleetLiveset(input.env), { project: livesetProject(observation.fg?.cwd ?? ob.cwd), seat: `tern:${paneId}`, agent: observation.fg?.agentName ?? null },
		{ action: "project goal resume" });
	if (held) return failed(held.code, held.detail, LIVESET_REMEDIATION);
	let dispatched = false;
	try {
		dispatched = io.run([ternCtlBin(), "ctl", "carly", "lua", lua]).code === 0;
	} catch {
		dispatched = false;
	}
	if (!dispatched) return failed("SEND_AMBIGUOUS", "resume dispatch failed, effect unknown; proof never attempted", "Inspect the seat; the goal was not changed.");
	const polls = Math.max(1, Math.ceil(deadlineMs / pollMs));
	for (let poll = 0; poll < polls; poll++) {
		if (poll > 0) await wait(pollMs);
		let size: number | null = null;
		try {
			size = statSync(sessionFile).size;
		} catch {
			size = null;
		}
		if (size === null || size < cursorBytes) {
			return failed("PROJECT_GOAL_UNPROVEN", "journal shrank during resume proof; the resume is unproven", "Inspect the seat journal; the goal was not changed.");
		}
		if (size === cursorBytes) continue;
		const current = readSessionView(io, sessionFile);
		if (current === null) continue;
		const bytes = current.tail;
		const base = current.tailStart;
		const parents = new Map<string, string | null>();
		const start = Math.max(0, cursorBytes - base);
		let position = start;
		while (position < bytes.length) {
			const newline = bytes.indexOf(0x0a, position);
			if (newline < 0) break;
			if (newline > position) {
				try {
					const record = JSON.parse(bytes.subarray(position, newline).toString("utf8")) as { id?: unknown; parentId?: unknown };
					if (typeof record === "object" && record !== null && typeof record.id === "string" && record.id !== "") {
						parents.set(record.id, typeof record.parentId === "string" ? record.parentId : null);
						if (isResumedModeChange(record)) {
							let ancestor: string | null = typeof record.parentId === "string" ? record.parentId : null;
							for (let hops = 0; hops <= parents.size; hops++) {
								if (ancestor === null) break;
								if (knownIds.has(ancestor)) {
									return { ok: true, proof: { sessionFile, offset: base + position, entryId: record.id } };
								}
								if (!parents.has(ancestor)) break;
								ancestor = parents.get(ancestor) ?? null;
							}
						}
					}
				} catch {
					/* Unparseable tail lines never prove. */
				}
			}
			position = newline + 1;
		}
	}
	return failed("PROJECT_GOAL_UNPROVEN", "resume unproven: no active goal mode_change after the resume send", "Inspect the seat journal; the goal was not changed.");
}

/** A post-cursor goal_paused mode_change proves a pause. */
function isPausedModeChange(value: unknown): boolean {
	const record = goalRecordOf(value);
	return record !== null && record.mode === "goal_paused";
}

/**
 * A post-cursor goal-less mode_change proves a drop: any mode_change that is
 * neither an active goal nor a pause marker. The seat's own goal tool drops
 * without a modal, so its journal effect is never the confirm-gated
 * `/goal drop` text path; this predicate accepts whatever non-goal marker
 * the tool journals (including a dropped-status goal record).
 */
function isGoallessModeChange(value: unknown): boolean {
	const record = goalRecordOf(value);
	if (record === null || record.mode === "goal_paused") return false;
	if (record.mode === "goal") return record.goal === null || record.goal.status !== "active";
	return true;
}

/**
 * GOALPARK1 drop request: the seat drops its own goal through its own goal
 * tool (op=drop, no modal). `/goal drop` text is never sent: it opens a
 * showHookConfirm picker nobody answers over the native turn.
 */
export const GOAL_DROP_ASK = "Drop your current goal now by calling your own goal tool with op=drop. The tool needs no confirmation and opens no picker; do not send slash-command text.";

/**
 * GOALPARK1 park leg: interrupt the running agent (Esc), then send the park
 * payload through the native turn, proven by a post-cursor park entry with
 * the same ancestry walk the resume leg uses. Gate first (zero sends on
 * refuse), then the same observe/identify/binding checks the proven send
 * path performs. Pause sends `/goal pause` (no confirm, like resume);
 * drop sends the tool-call ask (never `/goal drop` text).
 */
async function deliverGoalParkLeg(input: {
	kind: "pause" | "drop";
	seat: TernSeatBinding;
	io: TernObserverIo;
	gate?: TernSendGate;
	env?: NodeJS.ProcessEnv;
	pollMs?: number;
	deadlineMs?: number;
	wait?: (ms: number) => Promise<void>;
}): Promise<{ ok: true; proof: GoalResumeProof } | { ok: false; code: string; detail: string; remediation: string }> {
	const failed = (code: string, detail: string, remediation: string) => ({ ok: false as const, code, detail, remediation });
	const gate = input.gate ?? {};
	const verb = input.kind === "pause" ? "pause" : "drop";
	if (gate.pullEnabled === false) return failed("GATE_PULL_DISABLED", "pullEnabled is false; zero sends", `Re-enable pulls for the project, then ${verb} the goal again.`);
	const io = input.io;
	const pollMs = input.pollMs ?? 50;
	const deadlineMs = input.deadlineMs ?? 20_000;
	const wait = input.wait ?? (async (ms: number) => { await new Promise<void>((resolve) => setTimeout(resolve, ms)); });
	const paneId = ternPaneId(input.seat.pane);
	if (typeof input.seat.session !== "string" || !input.seat.session.trim() || paneId === null) {
		return failed("PLANE_SEAT_UNBOUND", "seat needs a configured session and exact pane id; zero sends", "Repair the project registration; the goal was not changed.");
	}
	let observation;
	try {
		observation = await observeTernSeat(input.seat, io, {});
	} catch (error) {
		return failed("OBSERVATION_UNKNOWN", `seat observation failed: ${error instanceof Error ? error.message : String(error)}`, "Inspect the seat host; the goal was not changed.");
	}
	if (observation.state === "DEAD") return failed("SEAT_DEAD", "seat pane is dead; zero sends", `Restart the seat, then ${verb} the goal again.`);
	if (observation.state !== "IDLE" || observation.runtimeBinding === null) {
		return failed("OBSERVATION_UNKNOWN", `seat not provably idle (${observation.reason ?? "unknown"}); zero sends`, `Wait for the seat to settle, then ${verb} the goal again.`);
	}
	if (typeof input.seat.identityProject !== "string") {
		return failed("PLANE_SEAT_UNBOUND", "caller Agent Mail project is unavailable; zero sends", "Repair the project registration; the goal was not changed.");
	}
	const identity = await identifyTernSeat({ ...input.seat, identityProject: input.seat.identityProject }, io, {});
	if (identity.status !== "IDENTIFIED" || identity.runtimeBinding === null) {
		return failed(identity.status === "REFUSED" ? identity.code : "IDENTITY_UNKNOWN", `seat identity not bound (${identity.reason}); zero sends`, "Inspect the seat and Agent Mail; the goal was not changed.");
	}
	const ob = observation.runtimeBinding;
	const ib = identity.runtimeBinding;
	if (ob.sessionFile !== ib.sessionFile || ob.sessionUuid !== ib.sessionUuid
		|| ob.paneId !== ib.paneId || ob.sessionId !== ib.sessionId
		|| ob.foregroundPid !== ib.foregroundPid || ob.foregroundStarted !== ib.foregroundStarted) {
		return failed("SEAT_REBOUND", "observe/identify runtime bindings differ; seat moved, zero sends", `Wait for the seat to settle, then ${verb} the goal again.`);
	}
	const sessionFile = ob.sessionFile;
	const journalView = readSessionView(io, sessionFile);
	if (journalView === null) return failed("ELIGIBILITY_UNKNOWN", "session file unreadable; zero sends", "Inspect the seat host; the goal was not changed.");
	const journal = parseSessionView(journalView);
	if (journal.status !== "KNOWN") return failed("ELIGIBILITY_UNSETTLED", "turn not settled; zero sends", `Wait for the seat to settle, then ${verb} the goal again.`);
	const cursorBytes = journalView.fileSize;
	const knownIds = recordIdsOf(journalView.tail.toString("utf8"));
	const interrupt = buildNativeInterruptTurn(paneId);
	if (interrupt === null) return failed("BLOCK_UNWIREABLE", "block not a bare decimal pane id; zero sends", "Repair the project registration; the goal was not changed.");
	if (input.kind === "drop") {
		const held = gateFleetWake(loadFleetLiveset(input.env), { project: livesetProject(observation.fg?.cwd ?? ob.cwd), seat: `tern:${paneId}`, agent: observation.fg?.agentName ?? null },
			{ action: "project goal drop" });
		if (held) return failed(held.code, held.detail, LIVESET_REMEDIATION);
	}
	let interrupted = false;
	try {
		interrupted = io.run([ternCtlBin(), "ctl", "carly", "lua", interrupt]).code === 0;
	} catch {
		interrupted = false;
	}
	if (!interrupted) return failed("SEND_AMBIGUOUS", `${verb} interrupt dispatch failed, effect unknown; proof never attempted`, "Inspect the seat; the goal was not changed.");
	const payload = input.kind === "pause" ? "/goal pause" : GOAL_DROP_ASK;
	const lua = buildNativeSendTurn(paneId, payload);
	if (lua === null) return failed("BLOCK_UNWIREABLE", "block not a bare decimal pane id; zero sends", "Repair the project registration; the goal was not changed.");
	let dispatched = false;
	try {
		dispatched = io.run([ternCtlBin(), "ctl", "carly", "lua", lua]).code === 0;
	} catch {
		dispatched = false;
	}
	if (!dispatched) return failed("SEND_AMBIGUOUS", `${verb} dispatch failed, effect unknown; proof never attempted`, "Inspect the seat; the goal was not changed.");
	const isParked = input.kind === "pause" ? isPausedModeChange : isGoallessModeChange;
	const unproven = input.kind === "pause"
		? "pause unproven: no goal_paused mode_change after the pause send"
		: "drop unproven: no goal-less mode_change after the drop request";
	const polls = Math.max(1, Math.ceil(deadlineMs / pollMs));
	for (let poll = 0; poll < polls; poll++) {
		if (poll > 0) await wait(pollMs);
		let size: number | null = null;
		try {
			size = statSync(sessionFile).size;
		} catch {
			size = null;
		}
		if (size === null || size < cursorBytes) {
			return failed("PROJECT_GOAL_UNPROVEN", `journal shrank during ${verb} proof; the ${verb} is unproven`, "Inspect the seat journal; the goal was not changed.");
		}
		if (size === cursorBytes) continue;
		const current = readSessionView(io, sessionFile);
		if (current === null) continue;
		const bytes = current.tail;
		const base = current.tailStart;
		const parents = new Map<string, string | null>();
		const start = Math.max(0, cursorBytes - base);
		let position = start;
		while (position < bytes.length) {
			const newline = bytes.indexOf(0x0a, position);
			if (newline < 0) break;
			if (newline > position) {
				try {
					const record = JSON.parse(bytes.subarray(position, newline).toString("utf8")) as { id?: unknown; parentId?: unknown };
					if (typeof record === "object" && record !== null && typeof record.id === "string" && record.id !== "") {
						parents.set(record.id, typeof record.parentId === "string" ? record.parentId : null);
						if (isParked(record)) {
							let ancestor: string | null = typeof record.parentId === "string" ? record.parentId : null;
							for (let hops = 0; hops <= parents.size; hops++) {
								if (ancestor === null) break;
								if (knownIds.has(ancestor)) {
									return { ok: true, proof: { sessionFile, offset: base + position, entryId: record.id } };
								}
								if (!parents.has(ancestor)) break;
								ancestor = parents.get(ancestor) ?? null;
							}
						}
					}
				} catch {
					/* Unparseable tail lines never prove. */
				}
			}
			position = newline + 1;
		}
	}
	return failed("PROJECT_GOAL_UNPROVEN", unproven, "Inspect the seat journal; the goal was not changed.");
}

/**
 * GOALPARK1 pause leg: interrupt (Esc), then native `/goal pause`, proven by
 * a post-cursor goal_paused mode_change.
 */
export async function deliverGoalPause(input: {
	seat: TernSeatBinding;
	io: TernObserverIo;
	gate?: TernSendGate;
	env?: NodeJS.ProcessEnv;
	pollMs?: number;
	deadlineMs?: number;
	wait?: (ms: number) => Promise<void>;
}): Promise<{ ok: true; proof: GoalResumeProof } | { ok: false; code: string; detail: string; remediation: string }> {
	return deliverGoalParkLeg({ ...input, kind: "pause" });
}

/**
 * GOALPARK1 drop leg: interrupt (Esc), then ask the seat to call its own
 * goal tool with op=drop, proven by a post-cursor goal-less mode_change.
 * `/goal drop` text is never sent.
 */
export async function deliverGoalDrop(input: {
	seat: TernSeatBinding;
	io: TernObserverIo;
	gate?: TernSendGate;
	env?: NodeJS.ProcessEnv;
	pollMs?: number;
	deadlineMs?: number;
	wait?: (ms: number) => Promise<void>;
}): Promise<{ ok: true; proof: GoalResumeProof } | { ok: false; code: string; detail: string; remediation: string }> {
	return deliverGoalParkLeg({ ...input, kind: "drop" });
}

function readGoalIdAt(input: { io: TernObserverIo; sessionFile: string; offset: number }): string | null {
	if (!Number.isSafeInteger(input.offset) || input.offset < 0) return null;
	const view = readSessionView(input.io, input.sessionFile, { start: input.offset, cursor: input.offset }, "bounded");
	if (view === null) return null;
	const bytes = view.proofRange?.bytes ?? view.tail;
	const start = input.offset - (view.proofRange?.start ?? view.tailStart);
	if (start < 0 || start >= bytes.length) return null;
	const end = bytes.indexOf(0x0a, start);
	if (end < 0) return null;
	try {
		const record = goalRecordOf(JSON.parse(bytes.toString("utf8", start, end)));
		const id = record?.mode === "goal" ? record.goal?.id : null;
		return typeof id === "string" && id !== "" ? id : null;
	} catch {
		return null;
	}
}

export async function applyProjectGoal(input: ProjectGoalInput): Promise<{ ok: true; result: ProjectGoalApplied } | { ok: false; code: string; detail: string; remediation: string; partial?: boolean }> {
	const home = input.env.HOME ?? "";
	if (!home || !isAbsolute(home) || resolve(home) !== home) {
		return failGoal("PROJECT_HOME_UNAVAILABLE", "a canonical absolute HOME is required", "Set HOME to an absolute path with no symlinks.");
	}
	const mode = resolveGoalMode(input);
	if (!mode.ok) return mode;
	const text = mode.mode === "set" ? resolveGoalText(input) : null;
	if (text !== null && !text.ok) return text;
	// PLANSTART1 (ompkit-1ra0d.252.2): a bound goal set consumes the shared
	// bound PLANVERDICT1 admission before any read of the seat. Explicit pause
	// and drop legs are owner actions and bypass this gate.
	if (input.planStart !== undefined && mode.mode === "set") {
		const start = planStartGate(input.planStart.verdict);
		if (!start.ok) return start;
	}
	const located = locateGoalDirector(input, home);
	if (!located.ok) return located;
	const pane = located.entry.coordinatorPane;
	const io = input.deps?.io ?? defaultTernIo();
	const wait = input.deps?.wait;
	const pollMs = input.pollMs ?? 50;
	const deadlineMs = input.deadlineMs ?? 20_000;
	const read = await readDirectorGoalState({ session: input.session, pane, repo: located.entry.repo, env: input.env, io });
	if (!read.ok) return read;
	const gate = goalGateOf(located.entry, read.state.paused);
	if (gate.pullEnabled === false) return failGoal("GATE_PULL_DISABLED", "pullEnabled is false; zero sends", "Re-enable pulls for the project, then set the goal again.");
	// The gate's paused flag is the goal-state pause only; the resume leg
	// below clears it, so neither leg refuses on it. A paused seat resumes
	// first because `/goal set` on a paused goal only warns.
	const sendGate: TernSendGate = located.entry.pullEnabled === false ? { pullEnabled: false } : {};
	const previousGoal = read.state.activeGoal === null ? null : read.state.activeGoal.objective;
	const seat = { session: input.session, pane, windowKey: "", cwd: located.entry.repo, identityProject: located.entry.repo };
	// GOALPARK1: parking and dropping clear through the same gate the set
	// leg uses, then interrupt (Esc) and prove the park entry. A paused
	// marker in the gate never refuses here: pausing re-marks it, and the
	// drop ask runs through the seat's own tool either way.
	if (mode.mode === "pause") {
		const paused = await deliverGoalPause({
			seat, io, gate: sendGate, env: input.env, pollMs, deadlineMs, ...(wait === undefined ? {} : { wait }),
		});
		if (!paused.ok) {
			return paused.code === "PROJECT_GOAL_UNPROVEN"
				? { ...paused, partial: true }
				: paused;
		}
		return { ok: true, result: { status: "PAUSED", session: input.session, seat: pane, previousGoal, goalId: paused.proof.entryId, admission: "not-bound" } };
	}
	if (mode.mode === "drop") {
		const dropped = await deliverGoalDrop({
			seat, io, gate: sendGate, env: input.env, pollMs, deadlineMs, ...(wait === undefined ? {} : { wait }),
		});
		if (!dropped.ok) {
			return dropped.code === "PROJECT_GOAL_UNPROVEN"
				? { ...dropped, partial: true }
				: dropped;
		}
		return { ok: true, result: { status: "DROPPED", session: input.session, seat: pane, previousGoal, goalId: dropped.proof.entryId, admission: "not-bound" } };
	}
	const payload = projectGoalPayload(input, read.state.paused, text !== null && text.ok ? text.text : "");
	if (!payload.ok) return payload;
	if (read.state.paused) {
		const resume = await deliverGoalResume({
			seat,
			io, gate: sendGate, env: input.env, pollMs, deadlineMs, ...(wait === undefined ? {} : { wait }),
		});
		if (!resume.ok) return resume;
	}
	const selection = input.planAdmission;
	let binding: PlanningAdmissionBinding | undefined;
	let admissionRefusal: GoalRefusal | undefined;
	// PLANSTART1: the shared bound PLANVERDICT1 admission is re-checked at the
	// send boundary, so a verdict that turned red after planning still sends nothing.
	const beforeEffect = selection === undefined && input.planStart === undefined ? undefined : () => {
		if (input.planStart !== undefined) {
			const start = planStartGate(input.planStart.verdict);
			if (!start.ok) {
				admissionRefusal = start;
				return start;
			}
		}
		if (selection === undefined) return null;
		const checked = checkGoalAdmission(selection, located.entry.repo, input.env, deadlineMs);
		if (!checked.ok) {
			admissionRefusal = checked;
			return checked;
		}
		binding = checked.binding;
		return null;
	};
	const sent = await deliverToTernSeat({
		seat, text: `/goal set ${payload.text}`,
		...(beforeEffect === undefined ? {} : { beforeEffect }),
		dropDir: located.paths.stateRoot, io, env: input.env,
		pollMs, deadlineMs, untilDeliveredMs: deadlineMs, gate: sendGate, ...(wait === undefined ? {} : { wait }),
	});
	if (admissionRefusal) return admissionRefusal;
	if (sent.status === "REFUSED" && sent.code.startsWith("LIVESET_")) return failGoal(sent.code, sent.detail, LIVESET_REMEDIATION);
	if (sent.status !== "OK" || sent.sessionFile === null) {
		const reread = await readDirectorGoalState({ session: input.session, pane, repo: located.entry.repo, env: input.env, io });
		const state = reread.ok
			? (reread.state.activeGoal === null ? "the seat is now goal-less" : `the seat still carries goal ${JSON.stringify(reread.state.activeGoal.objective)}`)
			: "the seat state could not be re-read";
		return { ...failGoal("PROJECT_GOAL_UNPROVEN", `set unproven: ${sent.detail}; ${state}`, "Inspect the seat journal, then set the goal again with project goal."), partial: true };
	}
	const goalId = readGoalIdAt({ io, sessionFile: sent.sessionFile, offset: sent.offset ?? -1 });
	if (goalId === null) {
		return { ...failGoal("PROJECT_GOAL_UNPROVEN", `set proven at offset ${sent.offset ?? 0} but the new goal id could not be read back`, "Inspect the seat journal, then set the goal again with project goal."), partial: true };
	}
	if (selection && !binding)
		return { ...failGoal("PLAN_ADMISSION_UNKNOWN", "Goal send returned without its required admission check", "Inspect the native goal journal; do not retry an unknown effect."), partial: true };
	return { ok: true, result: { status: "APPLIED", session: input.session, seat: pane, previousGoal, goalId, admission: binding ?? "not-bound" } };
}


export interface ProjectSeatStatus {
	role: "director" | "worker";
	name: string | null;
	pane: string;
	alive: boolean | null;
	named: boolean;
	nameError: string | null;
	lastActivity: string | null;
	/** Ms from lastActivity to the read; null when the seat never recorded one. */
	quietMs: number | null;
	activeGoal: string | null;
	goalPaused: boolean | null;
	/** Timestamp of the pause record when goalPaused, else null. */
	goalPausedAt: string | null;
	wake: { outcome: string; at: string | null };
}

export interface ProjectStatusResult {
	session: string;
	repo: string;
	/** Missing pane slots stay explicit even when other recorded seats can be read. */
	panesRecorded: boolean;
	seats: ProjectSeatStatus[];
	beads: { ready: number | null; inProgress: number | null; error: string | null };
	coverage: { state: "OBSERVED" | "UNKNOWN"; expectedPanes: string[]; observedPanes: string[]; reasons: string[] };
	sources: ProjectStatusSource[];
	lastCommit: { sha: string; at: number; subject: string } | null;
}

/** A cursor bounds the bytes read from this snapshot; it is not a native event sequence. */
export interface ProjectStatusSource {
	kind: string;
	revision: string | null;
	cursor: { kind: "snapshot-bytes"; bytes: number; start?: number } | null;
	observedAt: string;
	freshnessMs: number;
	reason: string | null;
	argv?: readonly string[];
	exitCode?: number;
}

type StatusInput = { env: NodeJS.ProcessEnv; deps?: ProjectAddDeps };
type StatusEntry = { session: string; repo: string; coordinatorSession: string; coordinatorPane: unknown; workerPanes: unknown };
type StatusInspect = {
	sessions: { name?: string; tabs?: { name?: string; blocks?: ({ id?: unknown } | string | number)[] }[] }[];
	panes: { pane?: unknown; id?: unknown; cwd?: unknown; exited?: unknown; live?: unknown; omp_session_file?: unknown }[];
};
type StatusFrame = {
	entries: StatusEntry[];
	exec: ProjectAddExec;
	io: TernObserverIo;
	env: NodeJS.ProcessEnv;
	stateRoot: string;
	sources: ProjectStatusSource[];
	inspect: StatusInspect | null;
	scopes: Map<string, Set<string>>;
};

function statusSource(kind: string, raw: string | null, reason: string | null, freshnessMs = 30_000): ProjectStatusSource {
	return { kind, revision: raw === null ? null : createHash("sha256").update(raw).digest("hex"),
		cursor: raw === null ? null : { kind: "snapshot-bytes", bytes: Buffer.byteLength(raw) },
		observedAt: new Date().toISOString(), freshnessMs, reason };
}

/** Decode only the status projection; the control loader retains its own admission rules. */
function statusEntries(raw: string): StatusEntry[] {
	const value: unknown = JSON.parse(raw, (_key: string, value: unknown, context?: { source?: string }) => {
		if (typeof value !== "number" || !Number.isInteger(value) || Number.isSafeInteger(value)) return value;
		if (typeof context?.source !== "string") throw new Error("native JSON source precision is unavailable");
		return context.source;
	});
	if (value === null || typeof value !== "object" || !("sessions" in value) || !Array.isArray(value.sessions)) throw new Error("sessions is not an array");
	const entries: StatusEntry[] = [];
	const names = new Set<string>();
	for (const row of value.sessions) {
		if (row === null || typeof row !== "object" || typeof row.session !== "string" || row.session === "" ||
			typeof row.repo !== "string" || !isAbsolute(row.repo) || names.has(row.session)) throw new Error("managed session identity is missing or ambiguous");
		names.add(row.session);
		entries.push({ session: row.session, repo: row.repo,
			coordinatorSession: typeof row.coordinatorSession === "string" && row.coordinatorSession !== "" ? row.coordinatorSession : row.session,
			coordinatorPane: row.coordinatorPane, workerPanes: row.workerPanes });
	}
	return entries;
}

function statusScopes(inspect: StatusInspect | null): Map<string, Set<string>> {
	const scopes = new Map<string, Set<string>>();
	const add = (name: unknown, ids: string[]) => {
		if (typeof name !== "string" || name === "") return;
		const known = scopes.get(name) ?? new Set<string>();
		for (const id of ids) known.add(id);
		scopes.set(name, known);
	};
	for (const session of inspect?.sessions ?? []) {
		if (session === null || typeof session !== "object") continue;
		const sessionIds: string[] = [];
		for (const tab of Array.isArray(session.tabs) ? session.tabs : []) {
			if (tab === null || typeof tab !== "object") continue;
			const ids: string[] = [];
			for (const block of Array.isArray(tab.blocks) ? tab.blocks : []) {
				const id = barePaneId(block !== null && typeof block === "object" ? block.id : block);
				if (id !== null) ids.push(id);
			}
			add(tab.name, ids);
			sessionIds.push(...ids);
		}
		add(session.name, sessionIds);
	}
	return scopes;
}

async function readStatusInspect(input: StatusInput, exec: ProjectAddExec): Promise<{ inspect: StatusInspect | null; source: ProjectStatusSource }> {
	const binary = input.env.TERN_CTL_BIN?.trim() || "tern";
	let argv = [binary, "inspect", "--json"];
	try {
		const deadline = performance.now() + 30_000;
		const inspected = await inspectTernWindowAsync(args => {
			argv = args;
			return exec.run(args, { deadlineMs: Math.max(1, deadline - performance.now()) });
		}, input.env, binary);
		if (!inspected.ok) return { inspect: null, source: { ...statusSource("tern", null, `${inspected.code}: ${inspected.reason}`), argv } };
		const result = inspected.snapshot;
		const source = { ...statusSource("tern", result.code === 0 ? result.out : null, result.code === 0 ? null : `tern inspect exited ${result.code}`), argv, exitCode: result.code };
		if (result.code !== 0) return { inspect: null, source };
		const parsed = parseTernJson(result.out);
		if (parsed === null || typeof parsed !== "object" || !("sessions" in parsed) || !Array.isArray(parsed.sessions) ||
			!("panes" in parsed) || !Array.isArray(parsed.panes)) return { inspect: null, source: { ...source, reason: "tern inspect returned no covered sessions/panes snapshot" } };
		return { inspect: parsed as StatusInspect, source };
	} catch (error) {
		return { inspect: null, source: { ...statusSource("tern", null, `tern inspect unavailable: ${error instanceof Error ? error.message : String(error)}`), argv } };
	}
}

async function readStatusFrame(input: StatusInput): Promise<{ ok: true; frame: StatusFrame } | { ok: false; code: string; detail: string; remediation: string }> {
	const home = input.env.HOME ?? "";
	if (!home || !isAbsolute(home) || resolve(home) !== home) return fail("PROJECT_HOME_UNAVAILABLE", "a canonical absolute HOME is required", "Set HOME to a canonical absolute path.");
	const paths = resolveProjectAddPaths(input.env, home);
	let raw: string, entries: StatusEntry[];
	try {
		if (statSync(paths.fleetWatchPath).size > (1 << 20)) throw new Error("configuration exceeds the status read budget");
		raw = readFileSync(paths.fleetWatchPath, "utf8");
		entries = statusEntries(raw);
	} catch (error) {
		return fail("PROJECT_FLEET_WATCH_INVALID", `status cannot read ${paths.fleetWatchPath}: ${error instanceof Error ? error.message : String(error)}`, "Repair the named source; missing configuration is not an empty fleet.");
	}
	const configurationSource = statusSource("configuration", raw, null);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(input.env)) if (value !== undefined) env[key] = value;
	const base = input.deps?.exec ?? { run: defaultExec };
	const exec: ProjectAddExec = { run: (argv, options) => base.run(argv, { ...options, env }) };
	const native = await readStatusInspect(input, exec);
	return { ok: true, frame: { entries, exec, io: input.deps?.io ?? defaultTernIo(), env: input.env, stateRoot: paths.stateRoot,
		sources: [configurationSource, native.source], inspect: native.inspect, scopes: statusScopes(native.inspect) } };
}

export async function projectStatusAll(input: StatusInput) {
	const read = await readStatusFrame(input);
	if (!read.ok) return read;
	const { frame } = read;
	const sessions = [];
	for (const entry of frame.entries) sessions.push({ session: entry.session, ...await statusForEntry(entry, frame) });
	return { ok: true as const, expected: frame.entries.map(entry => entry.session),
		observed: frame.entries.filter(entry => frame.scopes.has(entry.coordinatorSession)).map(entry => entry.session),
		sources: frame.sources, sessions, complete: sessions.length > 0 && frame.sources.every(source => source.reason === null) && sessions.every(row => row.status.coverage.state === "OBSERVED") };
}

function tryParseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

/** Both mail-wake writers record recipient, status and ts in the kit state root. */
function latestSeatWakes(stateRoot: string): Map<string, { outcome: string; at: string }> {
	const wakes = new Map<string, { outcome: string; at: string }>();
	let cursor;
	do {
		const result = readJsonl(join(stateRoot, "mail-wake.jsonl"), { fromCursor: cursor });
		for (const value of result.rows) {
			if (typeof value !== "object" || value === null) continue;
			const row = value as Record<string, unknown>;
			if (typeof row.recipient !== "string" || typeof row.status !== "string" || typeof row.ts !== "string" || !Number.isFinite(Date.parse(row.ts))) continue;
			const previous = wakes.get(row.recipient);
			if (previous === undefined || Date.parse(row.ts) >= Date.parse(previous.at)) wakes.set(row.recipient, { outcome: row.status, at: row.ts });
		}
		if (!result.more || result.cursor === null) break;
		cursor = result.cursor;
	} while (true);
	return wakes;
}

export async function projectStatus(input: { session: string; env: NodeJS.ProcessEnv; deps?: ProjectAddDeps }): Promise<{ ok: true; status: ProjectStatusResult } | { ok: false; code: string; detail: string; remediation: string }> {
	const read = await readStatusFrame(input);
	if (!read.ok) return read;
	const entry = read.frame.entries.find(row => row.session === input.session);
	if (entry === undefined) return fail("PROJECT_SESSION_UNKNOWN", `session ${input.session} is not a managed project`, "Add it first with project add.");
	return statusForEntry(entry, read.frame);
}

type StatusSlot = { id: string; role: "director" | "worker" };

function statusPaneRows(entry: StatusEntry, frame: StatusFrame): Map<string, StatusInspect["panes"][number]> {
	const scope = frame.scopes.get(entry.coordinatorSession);
	const rows = new Map<string, StatusInspect["panes"][number]>();
	const repo = resolve(entry.repo);
	for (const row of frame.inspect?.panes ?? []) {
		if (row === null || typeof row !== "object") continue;
		const id = barePaneId(row.pane ?? row.id);
		const cwd = typeof row.cwd === "string" && isAbsolute(row.cwd) ? resolve(row.cwd) : null;
		if (id !== null && scope?.has(id) && cwd !== null && (cwd === repo || cwd.startsWith(repo + sep))) rows.set(id, row);
	}
	return rows;
}

async function statusSeatName(entry: StatusEntry, frame: StatusFrame, id: string): Promise<{ name: string | null; error: string | null }> {
	const argv = [frame.env.AM_BIN?.trim() || "am", "agents", "resolve-pane", "--project", entry.repo, "--pane", `tern:${id}`, "--json"];
	try {
		const result = await frame.exec.run(argv, { deadlineMs: 30_000 });
		// NAMERETIRED1: Agent Mail is retired (J-2026-11-24-09), so its binary answers exit 69 with
		// AGENT_MAIL_RETIRED. That is a missing name source, not a per-seat failure: report no name and no
		// error, so a live fleet is not covered in NAME_UNAVAILABLE noise it cannot clear.
		if (result.code === 69 && `${result.err || ""}${result.out || ""}`.includes("AGENT_MAIL_RETIRED")) return { name: null, error: null };
		if (result.code !== 0) return { name: null, error: `am agents resolve-pane exited ${result.code}: ${(result.err || result.out).split("\n")[0]?.slice(0, 200) ?? ""}` };
		const parsed = tryParseJson(result.out);
		const name = agentNameOf(Array.isArray(parsed) ? parsed[0] : parsed);
		return { name, error: name === null ? "am agents resolve-pane answered without a name" : null };
	} catch (error) {
		return { name: null, error: `am agents resolve-pane unavailable: ${error instanceof Error ? error.message : String(error)}` };
	}
}

function statusJournal(file: string | null, sources: ProjectStatusSource[], io: TernObserverIo): Pick<ProjectSeatStatus, "lastActivity" | "activeGoal" | "goalPaused" | "goalPausedAt" | "quietMs"> {
	const state: Pick<ProjectSeatStatus, "lastActivity" | "activeGoal" | "goalPaused" | "goalPausedAt" | "quietMs"> =
		{ lastActivity: null, activeGoal: null, goalPaused: null, goalPausedAt: null, quietMs: null };
	if (file === null) return state;
	try {
		const journal = readSessionView(io, file, undefined, "bounded");
		if (journal === null) throw new Error("bounded native journal view is unavailable");
		const cut = journal.tailStart > 0 && journal.cutAtRecord !== true;
		const boundary = cut ? journal.tail.indexOf(0x0a) : -1;
		const skip = cut ? boundary + 1 : 0;
		const raw = journal.tail.toString("utf8", skip);
		const scanned = cut && boundary < 0 ? null : scanGoalState(raw, journal.tailStart === 0);
		const source = statusSource("journal", raw, scanned === null ? "SESSION_STATE_UNAVAILABLE" : null);
		source.cursor = { kind: "snapshot-bytes", bytes: Buffer.byteLength(raw), start: journal.tailStart + skip };
		sources.push(source);
		state.lastActivity = new Date(statSync(file).mtimeMs).toISOString();
		state.quietMs = Math.max(0, Date.parse(source.observedAt) - Date.parse(state.lastActivity));
		state.activeGoal = scanned?.activeGoal?.objective ?? null;
		state.goalPaused = scanned?.paused ?? null;
		state.goalPausedAt = scanned?.pausedAt ?? null;
	} catch (error) {
		sources.push(statusSource("journal", null, `SESSION_STATE_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}`));
	}
	return state;
}

async function statusSeat(entry: StatusEntry, frame: StatusFrame, slot: StatusSlot,
	row: StatusInspect["panes"][number] | undefined, sources: ProjectStatusSource[]): Promise<ProjectSeatStatus> {
	const name = await statusSeatName(entry, frame, slot.id);
	const alive = row === undefined || (!("exited" in row) && typeof row.live !== "boolean") ? null : row.exited == null && row.live !== false;
	const file = row !== undefined && row.exited == null && typeof row.omp_session_file === "string" && isAbsolute(row.omp_session_file) ? row.omp_session_file : null;
	return { role: slot.role, pane: `tern:${slot.id}`, name: name.name, named: name.name !== null, nameError: name.error,
		alive, ...statusJournal(file, sources, frame.io), wake: { outcome: "no wake recorded", at: null } };
}

function statusCountValue(parsed: unknown): number | null {
	if (Array.isArray(parsed)) return parsed.length;
	if (parsed === null || typeof parsed !== "object") return null;
	const rows = parsed as { issues?: unknown; total?: unknown; has_more?: unknown };
	if ("total" in rows) {
		if (typeof rows.total !== "number" || !Number.isSafeInteger(rows.total) || rows.total < 0) return null;
		if (Array.isArray(rows.issues) && rows.total < rows.issues.length) return null;
		return rows.total;
	}
	if (rows.has_more !== undefined && rows.has_more !== false) return null;
	return Array.isArray(rows.issues) ? rows.issues.length : null;
}

async function statusTrackerCount(entry: StatusEntry, frame: StatusFrame, args: string[], sources: ProjectStatusSource[]): Promise<{ value: number } | { error: string }> {
	const argv = [frame.env.BR_BIN?.trim() || "br", ...args, "--json", "--no-auto-import", "--no-auto-flush"];
	try {
		const result = await frame.exec.run(argv, { cwd: entry.repo, deadlineMs: 60_000 });
		sources.push({ ...statusSource("tracker", result.code === 0 ? result.out : null, result.code === 0 ? null : `br exited ${result.code}`, 60_000), argv, exitCode: result.code });
		if (result.code !== 0) return { error: `br ${args.join(" ")} exited ${result.code}: ${(result.err || result.out).split("\n")[0]?.slice(0, 200) ?? ""}` };
		const value = statusCountValue(tryParseJson(result.out));
		return value === null ? { error: `br ${args.join(" ")} answered without a count` } : { value };
	} catch (error) {
		return { error: `br ${args.join(" ")} unavailable: ${error instanceof Error ? error.message : String(error)}` };
	}
}

async function statusLastCommit(entry: StatusEntry, frame: StatusFrame, sources: ProjectStatusSource[]): Promise<ProjectStatusResult["lastCommit"]> {
	const argv = ["git", "-C", entry.repo, "log", "-1", "--format=%H%n%ct%n%s"];
	try {
		const result = await frame.exec.run(argv, { deadlineMs: 30_000 });
		sources.push({ ...statusSource("git", result.code === 0 ? result.out : null, result.code === 0 ? null : `git log exited ${result.code}`), argv, exitCode: result.code });
		if (result.code !== 0) return null;
		const [sha, at, subject] = result.out.split("\n");
		return sha && at && /^\d+$/.test(at.trim()) ? { sha: sha.trim(), at: Number(at.trim()), subject: (subject ?? "").trim() } : null;
	} catch (error) {
		sources.push(statusSource("git", null, `git log unavailable: ${error instanceof Error ? error.message : String(error)}`));
		return null;
	}
}

async function statusForEntry(entry: StatusEntry, frame: StatusFrame): Promise<{ ok: true; status: ProjectStatusResult }> {
	const sources = [...frame.sources], reasons: string[] = [];
	const coordinator = barePaneId(entry.coordinatorPane);
	const workers = Array.isArray(entry.workerPanes) ? entry.workerPanes.map(barePaneId) : [];
	const panesRecorded = coordinator !== null && Array.isArray(entry.workerPanes) && workers.every(id => id !== null);
	if (!panesRecorded) reasons.push("PANES_UNRECORDED");
	if (!frame.scopes.has(entry.coordinatorSession)) reasons.push("NATIVE_SCOPE_UNAVAILABLE");
	const slots: StatusSlot[] = [];
	if (coordinator !== null) slots.push({ id: coordinator, role: "director" });
	for (const id of workers) if (id !== null) slots.push({ id, role: "worker" });
	const panes = statusPaneRows(entry, frame), wakes = latestSeatWakes(frame.stateRoot);
	const seats: ProjectSeatStatus[] = [];
	for (const slot of slots) {
		const seat = await statusSeat(entry, frame, slot, panes.get(slot.id), sources);
		seat.wake = wakes.get(seat.name ?? "") ?? seat.wake;
		seats.push(seat);
		if (seat.alive === null) reasons.push(`NATIVE_PANE_UNAVAILABLE:${seat.pane}`);
		// NAMERETIRED1: nameError null with no name means no name source exists (retired Agent Mail), which is
		// not a coverage failure; a real resolution error still names the pane.
		if (!seat.named && seat.nameError !== null) reasons.push(`NAME_UNAVAILABLE:${seat.pane}`);
		if (seat.goalPaused === null) reasons.push(`SESSION_STATE_UNAVAILABLE:${seat.pane}`);
	}
	const ready = await statusTrackerCount(entry, frame, ["ready"], sources);
	const inProgress = await statusTrackerCount(entry, frame, ["list", "--status", "in_progress"], sources);
	const errors = [ready, inProgress].filter((row): row is { error: string } => "error" in row).map(row => row.error);
	const lastCommit = await statusLastCommit(entry, frame, sources);
	if (errors.length > 0) reasons.push("TRACKER_UNAVAILABLE");
	if (lastCommit === null) reasons.push("LAST_COMMIT_UNAVAILABLE");
	return { ok: true, status: { session: entry.session, repo: entry.repo, panesRecorded, seats, sources,
		coverage: { state: reasons.length === 0 ? "OBSERVED" : "UNKNOWN", expectedPanes: slots.map(slot => `tern:${slot.id}`),
			observedPanes: seats.filter(seat => seat.alive !== null).map(seat => seat.pane), reasons },
		beads: { ready: "value" in ready ? ready.value : null, inProgress: "value" in inProgress ? inProgress.value : null,
			error: errors.length > 0 ? errors.join("; ") : null }, lastCommit } };
}

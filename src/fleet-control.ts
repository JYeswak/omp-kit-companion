/** Native fleet pause, resume, observe, help and doctor (FLEETCTL1).
 * All mutations happen under one private lock, preserve unrelated registry rows,
 * and use an injectable effects seam so fixtures never touch a live fleet. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Command, Flag } from "./commands.ts";
import { loadFleetWatchConfig } from "./fleet-watch.ts";
import { fleetWatchConfigPath } from "./service.ts";
import { defaultTernIo, identifyTernSeat, observeTernSeat, ternPaneId, type TernSeatBinding } from "./plane-tern.ts";
import { deliverGoalPause, deliverGoalResume } from "./project-add.ts";
import { buildNativeSendTurn, ternCtlBin } from "./send.ts";
import { privateLock } from "./kitlib/lock.ts";
import { runSync } from "./kitlib/run.ts";

export const FLEET_CONTROL_VERBS = ["pause", "resume", "observe", "help", "doctor"] as const;
export type FleetControlVerb = typeof FLEET_CONTROL_VERBS[number];
export const FLEET_HOLD_OWNER = "omp-kit fleet-control";
const HOLD_PREFIX = "omp-kit fleet-control pause";
const WIP_NOTICE = "Fleet pause is staged: save your WIP to your own refs, release your own reservations at a safe point, and do not interrupt a publication.";

export type HoldRow = { seat: string; classes: "*" | string[]; decision: string; until: string; owner?: string; fleet_control_id?: string } & Record<string, unknown>;
export type GoalSnapshot = { id: string | null; status: "active" | "paused" | "none"; objective?: string | null };
export type SeatEvidence = {
	seat: string; agent: string | null; project: string | null; session: string | null;
	observed: boolean; reason: string | null; goal: GoalSnapshot | null; lanes: string[];
	reservations: string[] | null; last_close: string | null; composer: string | null;
	busy: boolean | null; publication: boolean | null; stale_wip: string | null;
};
export type HeldGoal = { seat: string; agent: string | null; project: string | null; goal_id: string; objective: string | null; paused_at: string };
export type ControlState = { version: 1; hold_id: string; decision: string; until: string; created_at: string; seats: string[]; goals: HeldGoal[] };
export type PauseOutcome = { status: "PAUSED" | "ALREADY_PAUSED" | "BUSY" | "REFUSED" | "NO_GOAL"; goal_id: string | null; detail?: string };
export type ResumeOutcome = { status: "ACTIVE" | "REFUSED" | "BUSY" | "INDEPENDENT" | "NO_GOAL"; goal_id: string | null; detail?: string };
export type DoctorEvidence = {
	alarms: { status: "OK" | "FAIL" | "UNSEEN"; detail: string }[];
	launchd: { label: string; status: "OK" | "FAIL" | "UNSEEN"; detail: string }[];
	stale_wip: string[] | null;
	agent_root: { path: string; volume: string | null; expected_volume: string | null; status: "OK" | "FAIL" | "UNSEEN"; detail: string } | null;
};
export interface FleetControlEffects {
	now(): number;
	registryPath(): string;
	readRegistry(): { status: "ok"; rows: HoldRow[]; path: string } | { status: "absent"; path: string } | { status: "error"; path: string; detail: string };
	writeRegistry(rows: HoldRow[]): void;
	readState(): { status: "ok"; state: ControlState | null } | { status: "error"; detail: string };
	writeState(state: ControlState | null): void;
	lock(): Promise<{ release(): void }>;
	seats(): Promise<{ rows: SeatEvidence[]; errors: string[] }>;
	postWip(seat: SeatEvidence): Promise<{ delivered: boolean; detail?: string }>;
	pauseGoal(seat: SeatEvidence): Promise<PauseOutcome>;
	resumeGoal(seat: SeatEvidence, goalId: string): Promise<ResumeOutcome>;
	doctor(seats: SeatEvidence[], expectedVolume: string | null): Promise<DoctorEvidence>;
}
type Result = { code: 0 | 1 | 2 | 3; data: Record<string, unknown>; errors?: { code: string; message: string; remediation: string }[]; verification: "PERFORMED" | "UNVERIFIED" | "NOT_RUN" };
const fail = (code: string, message: string, remediation: string): Result => ({ code: 2, data: { overall: "NOT_RUN", action: "REFUSED" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" });

function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
function parseDate(value: unknown): number | null {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}|\d{2}:\d{2})?/.test(value)) return null;
	const [date] = value.split(/[T ]/);
	const parts = date!.split("-").map(Number);
	const calendar = new Date(Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!));
	if (calendar.getUTCFullYear() !== parts[0] || calendar.getUTCMonth() !== parts[1]! - 1 || calendar.getUTCDate() !== parts[2]) return null;
	const zoned = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
	const ms = Date.parse(zoned ? value : `${value.replace(" ", "T")}Z`);
	return Number.isFinite(ms) ? ms : null;
}
function validRows(value: unknown): HoldRow[] | null {
	if (!Array.isArray(value)) return null;
	const rows: HoldRow[] = [];
	for (const raw of value) {
		if (!isRecord(raw) || typeof raw.seat !== "string" || typeof raw.decision !== "string" || typeof raw.until !== "string" || parseDate(raw.until) === null) return null;
		const classes = raw.classes;
		if (classes !== "*" && !(Array.isArray(classes) && classes.every(item => typeof item === "string"))) return null;
		rows.push(raw as HoldRow);
	}
	return rows;
}
function owned(row: HoldRow): boolean { return row.owner === FLEET_HOLD_OWNER && typeof row.fleet_control_id === "string"; }
function flagList(flags: ReadonlyMap<string, string | true>, name: string): string[] {
	const value = flags.get(name);
	return typeof value === "string" ? value.split(/[\n,]/).map(item => item.trim()).filter(Boolean) : [];
}
function wantApply(flags: ReadonlyMap<string, string | true>): { dry: boolean } | Result {
	const dry = flags.has("--dry-run"), apply = flags.has("--apply");
	if (dry && apply) return fail("FLEET_FLAG_CONFLICT", "--dry-run cannot combine with --apply", "Choose nonmutating --dry-run or --apply --yes.");
	if (apply && !flags.has("--yes")) return fail("FLEET_CONFIRM_REQUIRED", "--apply requires --yes in noninteractive mode", "Add --yes after reviewing the plan, or use --dry-run.");
	return { dry: dry || !apply };
}

function liveEffects(env: NodeJS.ProcessEnv = process.env): FleetControlEffects {
	const home = env.HOME || homedir();
	const stateRoot = join(home, ".local", "state", "omp-kit");
	const registry = join(stateRoot, "chief", "podboss-exempt.json");
	const statePath = join(stateRoot, "fleet-control", "state.json");
	const io = defaultTernIo();
	const readText = (path: string, max = 1024 * 1024): string | null => {
		try { if (statSync(path).size > max) return null; return readFileSync(path, "utf8"); } catch { return null; }
	};
	const writeJson = (path: string, value: unknown) => {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		const temp = `${path}.tmp-${process.pid}`;
		try { writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 }); renameSync(temp, path); }
		catch (error) { try { unlinkSync(temp); } catch { /* absent temp */ } throw error; }
	};
	const bindings = (): { sessions: { session: string; repo: string; panes: string[] }[]; errors: string[] } => {
		try {
			const config = loadFleetWatchConfig(fleetWatchConfigPath(home));
			return { sessions: config.sessions.map(item => ({ session: item.session, repo: item.repo, panes: [item.coordinatorPane, ...item.workerPanes].filter(Boolean) })), errors: [] };
		} catch (error) { return { sessions: [], errors: [`Fleet-watch config unavailable: ${error instanceof Error ? error.message : String(error)}`] }; }
	};
	const bindingOf = (seat: SeatEvidence): TernSeatBinding | null => {
		const pane = seat.seat.startsWith("tern:") ? seat.seat : `tern:${seat.seat}`;
		if (ternPaneId(pane) === null || !seat.session || !seat.project) return null;
		return { session: seat.session, pane, windowKey: "", cwd: seat.project };
	};
	const goalOf = (goal: { mode: string; goalId: string | null; objective: string | null } | null | undefined): GoalSnapshot | null => {
		if (!goal) return null;
		return { id: goal.goalId, status: goal.mode === "goal" ? "active" : goal.mode === "goal_paused" ? "paused" : "none", objective: goal.objective };
	};
	const scan = async (): Promise<{ rows: SeatEvidence[]; errors: string[] }> => {
		const info = bindings();
		const rows: SeatEvidence[] = [];
		for (const session of info.sessions) for (const pane of session.panes) {
			const binding: TernSeatBinding = { session: session.session, pane, windowKey: "", cwd: session.repo };
			let observation;
			try { observation = await observeTernSeat(binding, io); }
			catch { observation = null; }
			const observed = observation !== null && observation.state !== "UNKNOWN";
			rows.push({ seat: pane, agent: session.session, project: session.repo, session: session.session,
				observed, reason: observation?.reason ?? (observed ? null : "Tern observation unavailable"),
				goal: observation?.goal ? goalOf(observation.goal) : null,
				lanes: session.panes.filter(item => item !== pane), reservations: null, last_close: null, composer: null,
				busy: observation ? observation.state === "BUSY" : null, publication: null, stale_wip: null });
		}
		return { rows, errors: info.errors };
	};
	const rawSend = async (binding: TernSeatBinding, text: string): Promise<boolean> => {
		const observed = await observeTernSeat(binding, io);
		if (observed.state !== "IDLE" || observed.runtimeBinding === null) return false;
		const identity = await identifyTernSeat(binding, io);
		if (identity.status !== "IDENTIFIED") return false;
		const paneId = ternPaneId(binding.pane);
		const lua = paneId === null ? null : buildNativeSendTurn(paneId, text);
		if (lua === null) return false;
		try { return io.run([ternCtlBin(), "ctl", "carly", "lua", lua]).code === 0; } catch { return false; }
	};
	const doctorLive = async (_seats: SeatEvidence[], expectedVolume: string | null): Promise<DoctorEvidence> => {
		const dir = join(home, "Library", "LaunchAgents");
		let labels: string[] = [];
		try { labels = readdirSync(dir).filter(name => name.endsWith(".plist") && /omp-kit|chief|podboss|pod/i.test(name)); } catch { /* absent */ }
		const launchd = labels.length === 0
			? [{ label: "omp-kit LaunchAgents", status: "UNSEEN" as const, detail: `No matching LaunchAgents plist under ${dir}` }]
			: labels.map(label => {
				const target = `gui/${process.getuid?.() ?? 0}/${label.replace(/\.plist$/, "")}`;
				const result = runSync(["/bin/launchctl", "print", target], { deadline_s: 5 });
				return { label, status: result.rc === 0 ? "OK" as const : "FAIL" as const, detail: result.rc === 0 ? `${target} loaded` : `${target} not loaded (rc ${result.rc ?? "unknown"})` };
			});
		const alarmPath = join(stateRoot, "chief", "alarm-state.json");
		const alarmText = readText(alarmPath, 256 * 1024);
		const alarms = [{ status: alarmText === null ? "UNSEEN" as const : "OK" as const, detail: alarmText === null ? `No local alarm state at ${alarmPath}` : `Alarm state readable at ${alarmPath}` }];
		const roots = bindings().sessions.map(item => item.repo);
		const stale: string[] = [];
		let staleKnown = roots.length > 0;
		for (const repo of new Set(roots)) {
			const status = runSync(["git", "-C", repo, "status", "--porcelain"], { deadline_s: 5 });
			if (status.rc !== 0 || status.truncated) { staleKnown = false; continue; }
			const lines = new TextDecoder().decode(status.stdout).split("\n").filter(Boolean);
			if (lines.length > 0) stale.push(`${repo}: ${lines.length} uncommitted path(s)`);
		}
		const agentRoot = join(home, ".omp");
		let agent: DoctorEvidence["agent_root"] = null;
		try {
			const actual = existsSync(agentRoot) ? resolve(agentRoot) : null;
			if (actual === null) agent = { path: agentRoot, volume: null, expected_volume: expectedVolume, status: "UNSEEN", detail: `Agent root ${agentRoot} is absent` };
			else {
				const actualDev = statSync(actual).dev;
				const expectedPath = expectedVolume ?? home;
				const expectedDev = statSync(expectedPath).dev;
				const ok = actualDev === expectedDev;
				agent = { path: actual, volume: String(actualDev), expected_volume: expectedPath, status: ok ? "OK" : "FAIL",
					detail: ok ? `${actual} is on the expected volume ${expectedPath}` : `${actual} is on a different volume than ${expectedPath}` };
			}
		} catch (error) { agent = { path: agentRoot, volume: null, expected_volume: expectedVolume, status: "UNSEEN", detail: `Cannot stat agent root: ${error instanceof Error ? error.message : String(error)}` }; }
		return { alarms, launchd, stale_wip: staleKnown ? stale : null, agent_root: agent };
	};
	return {
		now: () => Date.now(),
		registryPath: () => registry,
		readRegistry: () => {
			const text = readText(registry);
			if (text === null) return existsSync(registry) ? { status: "error", path: registry, detail: "Unreadable or oversized fleet hold registry" } : { status: "absent", path: registry };
			try { const rows = validRows(JSON.parse(text)); return rows === null ? { status: "error", path: registry, detail: "Fleet hold registry must be a valid row list" } : { status: "ok", rows, path: registry }; }
			catch { return { status: "error", path: registry, detail: "Invalid JSON in fleet hold registry" }; }
		},
		writeRegistry: rows => writeJson(registry, rows),
		readState: () => {
			const text = readText(statePath);
			if (text === null) return existsSync(statePath) ? { status: "error", detail: `Cannot read ${statePath}` } : { status: "ok", state: null };
			try {
				const value = JSON.parse(text) as ControlState;
				if (!isRecord(value) || value.version !== 1 || typeof value.hold_id !== "string" || !Array.isArray(value.goals)) return { status: "error", detail: "Invalid fleet-control state file" };
				return { status: "ok", state: value };
			} catch { return { status: "error", detail: "Invalid JSON in fleet-control state file" }; }
		},
		writeState: state => state === null ? (() => { try { unlinkSync(statePath); } catch { /* absent */ } })() : writeJson(statePath, state),
		lock: async () => { const held = await privateLock({ namespace: "fleet-control", name: "registry" }, { deadline_s: 5 }); return { release: () => { held.release(); } }; },
		seats: scan,
		postWip: async seat => {
			const binding = bindingOf(seat);
			if (binding === null) return { delivered: false, detail: "Seat has no native Tern binding" };
			const panes = [...new Set([seat.seat, ...seat.lanes])];
			let delivered = true;
			for (const pane of panes) {
				const target = pane === seat.seat ? binding : { ...binding, pane: pane.startsWith("tern:") ? pane : `tern:${pane}` };
				if (!(await rawSend(target, WIP_NOTICE))) delivered = false;
			}
			return delivered ? { delivered: true } : { delivered: false, detail: "One or more save-WIP notices were not delivered to an idle bound pane" };
		},
		pauseGoal: async seat => {
			const binding = bindingOf(seat);
			if (binding === null) return { status: "REFUSED", goal_id: null, detail: "Seat has no native Tern binding" };
			if (seat.busy === true || seat.publication === true) return { status: "BUSY", goal_id: seat.goal?.id ?? null, detail: "Seat busy or mid-publication; no interrupt sent" };
			if (!seat.observed) return { status: "REFUSED", goal_id: null, detail: seat.reason ?? "Seat unseen" };
			if (!seat.goal || seat.goal.status === "none" || seat.goal.id === null) return { status: "NO_GOAL", goal_id: null, detail: "No bound goal to pause" };
			if (seat.goal.status === "paused") return { status: "ALREADY_PAUSED", goal_id: seat.goal.id };
			const before = seat.goal.id;
			let delivered;
			try { delivered = await deliverGoalPause({ seat: binding, io, gate: { pullEnabled: true }, env }); }
			catch (error) { return { status: "REFUSED", goal_id: before, detail: error instanceof Error ? error.message : String(error) }; }
			if (!delivered.ok) return { status: delivered.code === "OBSERVATION_UNKNOWN" ? "BUSY" : "REFUSED", goal_id: before, detail: `${delivered.code}: ${delivered.detail}` };
			let after;
			try { after = await observeTernSeat(binding, io); } catch { after = null; }
			const goal = after ? goalOf(after.goal) : null;
			if (goal?.status === "paused" && goal.id === before) return { status: "PAUSED", goal_id: before };
			return { status: "REFUSED", goal_id: goal?.id ?? before, detail: "Readback did not show the same goal id paused" };
		},
		resumeGoal: async (seat, goalId) => {
			const binding = bindingOf(seat);
			if (binding === null) return { status: "REFUSED", goal_id: null, detail: "Seat has no native Tern binding" };
			const current = seat.goal;
			if (seat.busy === true) return { status: "BUSY", goal_id: current?.id ?? null, detail: "Seat busy; no resume sent" };
			if (!seat.observed) return { status: "REFUSED", goal_id: null, detail: seat.reason ?? "Seat unseen" };
			if (!current || current.status === "none") return { status: "NO_GOAL", goal_id: null, detail: "Seat no longer carries the paused goal" };
			if (current.id !== goalId) return { status: "INDEPENDENT", goal_id: current.id, detail: "Goal identity changed; independently parked seat is not revived" };
			if (current.status === "active") return { status: "ACTIVE", goal_id: current.id };
			let delivered;
			try { delivered = await deliverGoalResume({ seat: binding, io, gate: { pullEnabled: true }, env }); }
			catch (error) { return { status: "REFUSED", goal_id: goalId, detail: error instanceof Error ? error.message : String(error) }; }
			if (!delivered.ok) return { status: delivered.code === "OBSERVATION_UNKNOWN" ? "BUSY" : "REFUSED", goal_id: goalId, detail: `${delivered.code}: ${delivered.detail}` };
			let after;
			try { after = await observeTernSeat(binding, io); } catch { after = null; }
			const goal = after ? goalOf(after.goal) : null;
			if (goal?.status === "active" && goal.id === goalId) return { status: "ACTIVE", goal_id: goalId };
			return { status: "REFUSED", goal_id: goal?.id ?? goalId, detail: "Readback did not show the same goal id active" };
		},
		doctor: doctorLive,
	};
}
export { liveEffects as liveFleetEffects };

async function acquire(effects: FleetControlEffects): Promise<{ release(): void } | Result> {
	try { return await effects.lock(); }
	catch (error) { return fail("FLEET_LOCK_UNAVAILABLE", `Cannot take the fleet-control lock: ${error instanceof Error ? error.message : String(error)}`, "Wait for the concurrent pause or resume to finish, then retry once."); }
}
function resolveTargets(rows: readonly SeatEvidence[], requested: readonly string[]): { targets: SeatEvidence[] } | Result {
	const bound = rows.filter(row => row.observed);
	if (requested.length === 0) return bound.length === 0 ? fail("NO_BOUND_SEATS", "No live bound seat was observed", "Check fleet-watch config and Tern, then run omp-kit fleet doctor.") : { targets: bound };
	const targets: SeatEvidence[] = [];
	for (const name of requested) {
		const hit = bound.find(row => row.seat === name || row.agent === name || row.seat === `tern:${name}` || row.session === name);
		if (!hit) return fail("SEAT_NOT_BOUND", `Seat ${name} is not a live bound seat`, "Name only bound seats reported by omp-kit fleet observe; nothing was changed.");
		if (!targets.includes(hit)) targets.push(hit);
	}
	return { targets };
}
function makeHold(effects: FleetControlEffects, until: string, reason: string, seats: SeatEvidence[]): { row: HoldRow; state: ControlState } {
	const now = effects.now();
	const holdId = createHash("sha256").update(`${now}:${until}:${reason}:${seats.map(s => s.seat).join(",")}`).digest("hex").slice(0, 16);
	const decision = `${HOLD_PREFIX} (${holdId}): ${reason}`;
	const row: HoldRow = { seat: "*", classes: "*", decision, until, owner: FLEET_HOLD_OWNER, fleet_control_id: holdId };
	const state: ControlState = { version: 1, hold_id: holdId, decision, until, created_at: new Date(now).toISOString(), seats: seats.map(s => s.seat), goals: [] };
	return { row, state };
}
async function pauseVerb(flags: ReadonlyMap<string, string | true>, effects: FleetControlEffects): Promise<Result> {
	const mode = wantApply(flags);
	if ("code" in mode) return mode;
	const untilRaw = flags.get("--until");
	const untilMs = parseDate(untilRaw);
	if (typeof untilRaw !== "string" || untilMs === null) return fail("UNTIL_REQUIRED", "pause needs a bounded dated --until DATE", "Pass an ISO date such as --until 2026-12-31T18:00:00Z.");
	if (untilMs <= effects.now()) return fail("UNTIL_NOT_FUTURE", "--until must be in the future", "Choose a future UTC date; expiry alone never re-arms an old pause.");
	const reasonRaw = flags.get("--reason");
	const reason = typeof reasonRaw === "string" && reasonRaw.trim() ? reasonRaw.trim().slice(0, 240) : "operator fleet pause";
	const requested = flagList(flags, "--seat");
	const scanned = await effects.seats();
	const resolved = resolveTargets(scanned.rows, requested);
	if ("code" in resolved) return resolved;
	const registry = effects.readRegistry();
	if (registry.status === "error") return fail("FLEET_HOLD_REGISTRY_INVALID", `Fleet hold registry is invalid at ${registry.path}: ${registry.detail}`, "Repair the operator hold registry before pausing; nothing was changed.");
	const rows = registry.status === "ok" ? registry.rows : [];
	const activeOwned = rows.find(row => owned(row) && (parseDate(row.until) ?? 0) > effects.now());
	if (activeOwned) return fail("FLEET_HOLD_ALREADY_ACTIVE", `An owned fleet hold is already active until ${activeOwned.until}`, "Resume the existing hold before staging another.");
	const { row: holdRow, state } = makeHold(effects, untilRaw, reason, resolved.targets);
	if (mode.dry) return { code: 0, data: { overall: "PLAN", action: "PLAN", dry_run: true, hold: holdRow, registry: registry.path, seats: resolved.targets.map(s => ({ seat: s.seat, agent: s.agent, project: s.project, goal: s.goal })), writes: 0, sends: 0 }, verification: "UNVERIFIED" };
	const held = await acquire(effects);
	if ("code" in held) return held;
	try {
		const fresh = effects.readRegistry();
		if (fresh.status === "error") return fail("FLEET_HOLD_REGISTRY_INVALID", fresh.detail, "Repair the operator hold registry; nothing was changed.");
		const existing = fresh.status === "ok" ? fresh.rows : [];
		if (existing.some(row => owned(row) && (parseDate(row.until) ?? 0) > effects.now())) return fail("FLEET_HOLD_ALREADY_ACTIVE", "An owned fleet hold became active before write", "Resume the existing hold before staging another.");
		effects.writeRegistry([...existing, holdRow]);
	} catch (error) { return fail("FLEET_HOLD_WRITE_FAILED", `Cannot stage the fleet hold: ${error instanceof Error ? error.message : String(error)}`, "Check permissions on the operator registry; no send or goal pause was attempted."); }
	finally { held.release(); }
	const outcomes: Record<string, unknown>[] = [];
	let complete = true;
	for (const seat of resolved.targets) {
		let notice: { delivered: boolean; detail?: string };
		try { notice = await effects.postWip(seat); } catch (error) { notice = { delivered: false, detail: error instanceof Error ? error.message : String(error) }; }
		let outcome: PauseOutcome;
		const unsafe = seat.busy === true || seat.publication === true;
		if (unsafe) outcome = { status: "BUSY", goal_id: seat.goal?.id ?? null, detail: "Seat busy or mid-publication; no interrupt sent" };
		else { try { outcome = await effects.pauseGoal(seat); } catch (error) { outcome = { status: "REFUSED", goal_id: seat.goal?.id ?? null, detail: error instanceof Error ? error.message : String(error) }; } }
		if (outcome.status === "PAUSED" && outcome.goal_id) state.goals.push({ seat: seat.seat, agent: seat.agent, project: seat.project, goal_id: outcome.goal_id, objective: seat.goal?.objective ?? null, paused_at: new Date(effects.now()).toISOString() });
		if (outcome.status !== "PAUSED" && outcome.status !== "ALREADY_PAUSED") complete = false;
		if (!notice.delivered && outcome.status === "PAUSED") complete = false;
		outcomes.push({ seat: seat.seat, agent: seat.agent, project: seat.project, status: outcome.status, goal_id_before: seat.goal?.id ?? null, goal_id_after: outcome.goal_id, detail: outcome.detail ?? null, wip_notice: notice });
	}
	try { effects.writeState(state); } catch (error) { return fail("FLEET_STATE_WRITE_FAILED", `Cannot write fleet-control state: ${error instanceof Error ? error.message : String(error)}`, "Inspect the pause outcomes; resume may lack the held goal ledger."); }
	const readback = await effects.seats();
	const readRows = readback.rows.filter(row => resolved.targets.some(target => target.seat === row.seat)).map(row => ({ seat: row.seat, observed: row.observed, goal: row.goal, busy: row.busy }));
	const data = { overall: complete ? "COMPLETE" : "PARTIAL", action: "PAUSE", dry_run: false, hold: holdRow, registry: effects.registryPath(), seats: outcomes, readback: readRows, partial: !complete, read_errors: readback.errors };
	return { code: complete ? 0 : 1, data, errors: complete ? [] : [{ code: "FLEET_PAUSE_PARTIAL", message: "One or more seats were busy, refused or not notified", remediation: "Read the per-seat outcomes and retry only the named incomplete seats." }], verification: "PERFORMED" };
}
async function resumeVerb(flags: ReadonlyMap<string, string | true>, effects: FleetControlEffects): Promise<Result> {
	const mode = wantApply(flags);
	if ("code" in mode) return mode;
	const registry = effects.readRegistry();
	if (registry.status === "error") return fail("FLEET_HOLD_REGISTRY_INVALID", registry.detail, "Repair the operator hold registry; nothing was changed.");
	const rows = registry.status === "ok" ? registry.rows : [];
	const stateResult = effects.readState();
	if (stateResult.status === "error") return fail("FLEET_STATE_INVALID", stateResult.detail, "Repair or remove the fleet-control state file; nothing was changed.");
	const state = stateResult.state;
	const ownedRows = rows.filter(owned);
	const match = state ? ownedRows.filter(row => row.fleet_control_id === state.hold_id) : ownedRows;
	if (match.length === 0) return fail("FLEET_HOLD_ABSENT", "No owned fleet hold exists in the operator registry", "Pause the fleet first; unrelated individual or foreign holds are never cleared.");
	const remaining = rows.filter(row => !match.includes(row));
	const heldGoals = state?.goals ?? [];
	if (mode.dry) return { code: 0, data: { overall: "PLAN", action: "PLAN", dry_run: true, clear_hold: match, preserved_rows: remaining.length, goals: heldGoals, writes: 0, sends: 0 }, verification: "UNVERIFIED" };
	const held = await acquire(effects);
	if ("code" in held) return held;
	try {
		const fresh = effects.readRegistry();
		if (fresh.status === "error") return fail("FLEET_HOLD_REGISTRY_INVALID", fresh.detail, "Repair the operator hold registry; nothing was changed.");
		const current = fresh.status === "ok" ? fresh.rows : [];
		const clear = current.filter(row => owned(row) && (!state || row.fleet_control_id === state.hold_id));
		if (clear.length === 0) return fail("FLEET_HOLD_ABSENT", "The owned fleet hold disappeared before resume", "Inspect the registry; no resume was sent.");
		effects.writeRegistry(current.filter(row => !clear.includes(row)));
	} catch (error) { return fail("FLEET_HOLD_WRITE_FAILED", `Cannot clear the fleet hold: ${error instanceof Error ? error.message : String(error)}`, "Check permissions on the operator registry; no resume was sent."); }
	finally { held.release(); }
	const scanned = await effects.seats();
	const outcomes: Record<string, unknown>[] = [];
	let complete = true;
	const remainingGoals: HeldGoal[] = [];
	for (const goal of heldGoals) {
		const seat = scanned.rows.find(row => row.seat === goal.seat) ?? { seat: goal.seat, agent: goal.agent, project: goal.project, session: null, observed: false, reason: "Bound seat not observed", goal: null, lanes: [], reservations: null, last_close: null, composer: null, busy: null, publication: null, stale_wip: null };
		let outcome: ResumeOutcome;
		if (!seat.observed) outcome = { status: "REFUSED", goal_id: seat.goal?.id ?? goal.goal_id, detail: "Seat unseen or no longer bound; not resumed" };
		else if ((seat.goal?.id ?? null) !== goal.goal_id) outcome = { status: "INDEPENDENT", goal_id: seat.goal?.id ?? null, detail: "Current goal id differs; independently parked seat is not revived" };
		else if (seat.busy === true) outcome = { status: "BUSY", goal_id: goal.goal_id, detail: "Seat busy; no resume sent" };
		else { try { outcome = await effects.resumeGoal(seat, goal.goal_id); } catch (error) { outcome = { status: "REFUSED", goal_id: goal.goal_id, detail: error instanceof Error ? error.message : String(error) }; } }
		if (outcome.status !== "ACTIVE" || outcome.goal_id !== goal.goal_id) { complete = false; remainingGoals.push(goal); }
		outcomes.push({ seat: goal.seat, goal_id_before: goal.goal_id, goal_id_after: outcome.goal_id, status: outcome.status, detail: outcome.detail ?? null });
	}
	const readback = await effects.seats();
	const readRows = heldGoals.map(goal => { const row = readback.rows.find(item => item.seat === goal.seat); return { seat: goal.seat, goal_id_expected: goal.goal_id, goal: row?.goal ?? null, observed: row?.observed ?? false }; });
	try { effects.writeState(remainingGoals.length === 0 ? null : state ? { ...state, goals: remainingGoals } : null); }
	catch (error) { return fail("FLEET_STATE_WRITE_FAILED", `Cannot update fleet-control state: ${error instanceof Error ? error.message : String(error)}`, "Inspect the per-seat readback; the hold was cleared."); }
	const data = { overall: complete ? "COMPLETE" : "PARTIAL", action: "RESUME", dry_run: false, cleared: 1, goals: outcomes, readback: readRows, partial: !complete, read_errors: readback.errors };
	return { code: complete ? 0 : 1, data, errors: complete ? [] : [{ code: "FLEET_RESUME_PARTIAL", message: "One or more goals did not read back active with the same identity", remediation: "Inspect each refused/independent seat by hand; do not retry blindly." }], verification: "PERFORMED" };
}
async function observeVerb(flags: ReadonlyMap<string, string | true>, effects: FleetControlEffects): Promise<Result> {
	if (flags.has("--apply")) return fail("FLEET_READ_ONLY", "observe is read only", "Remove --apply; use fleet pause or resume for mutations.");
	const mode = wantApply(flags);
	if ("code" in mode) return mode;
	const requested = flagList(flags, "--seat");
	const scanned = await effects.seats();
	const resolved = requested.length === 0 ? { targets: scanned.rows } : resolveTargets(scanned.rows, requested);
	if ("code" in resolved) return resolved;
	const rows = resolved.targets.map(row => ({ seat: row.seat, agent: row.agent, project: row.project, observed: row.observed ? "SEEN" : "UNSEEN", reason: row.reason,
		goal: row.goal ?? { status: "UNSEEN" }, lanes: row.lanes ?? null, reservations: row.reservations, last_close: row.last_close,
		composer: row.composer ?? "UNSEEN", busy: row.busy, publication: row.publication, stale_wip: row.stale_wip }));
	const seen = rows.filter(row => row.observed === "SEEN").length;
	const overall = scanned.errors.length > 0 || rows.length === 0 ? (rows.length === 0 ? "UNAVAILABLE" : "INCOMPLETE") : seen === rows.length ? "OK" : "INCOMPLETE";
	const missingEvidence = rows.some(row => row.reservations === null || row.last_close === null || row.composer === "UNSEEN");
	const code = overall === "UNAVAILABLE" ? 3 : overall === "OK" && !missingEvidence ? 0 : 1;
	return { code, data: { overall, action: "OBSERVE", read_only: true, seats: rows, seen, unseen: rows.length - seen, errors: scanned.errors }, errors: scanned.errors.map(message => ({ code: "FLEET_OBSERVE_INCOMPLETE", message, remediation: "Inspect the named source; unseen evidence is never counted as healthy." })), verification: overall === "OK" && !missingEvidence ? "PERFORMED" : "UNVERIFIED" };
}
async function doctorVerb(flags: ReadonlyMap<string, string | true>, effects: FleetControlEffects): Promise<Result> {
	if (flags.has("--apply")) return fail("FLEET_READ_ONLY", "doctor is read only", "Remove --apply.");
	const mode = wantApply(flags);
	if ("code" in mode) return mode;
	const volumeRaw = flags.get("--expected-volume");
	const expectedVolume = typeof volumeRaw === "string" && volumeRaw.trim() ? volumeRaw.trim() : null;
	const registry = effects.readRegistry();
	const stateResult = effects.readState();
	const scanned = await effects.seats();
	const evidence = await effects.doctor(scanned.rows, expectedVolume);
	const checks: { component: string; status: "OK" | "FAIL" | "UNSEEN"; detail: string }[] = [];
	for (const alarm of evidence.alarms) checks.push({ component: "alarm", status: alarm.status, detail: alarm.detail });
	for (const job of evidence.launchd) checks.push({ component: `launchd:${job.label}`, status: job.status, detail: job.detail });
	checks.push({ component: "registry", status: registry.status === "ok" ? "OK" : registry.status === "absent" ? "OK" : "FAIL",
		detail: registry.status === "error" ? registry.detail : registry.status === "absent" ? `${registry.path} absent (legacy no-hold)` : `${registry.rows.length} row(s), ${registry.rows.filter(row => owned(row)).length} owned fleet hold(s)` });
	const activeHold = registry.status === "ok" ? registry.rows.find(row => owned(row) && (parseDate(row.until) ?? 0) > effects.now()) : undefined;
	const seen = scanned.rows.filter(row => row.observed);
	checks.push({ component: "bound_seats", status: seen.length === 0 ? "UNSEEN" : seen.length === scanned.rows.length && scanned.errors.length === 0 ? "OK" : "FAIL",
		detail: `${seen.length}/${scanned.rows.length} bound seat(s) observed${scanned.errors.length ? `; ${scanned.errors.join("; ")}` : ""}${stateResult.status === "error" ? `; state error: ${stateResult.detail}` : ""}${activeHold ? `; fleet hold active until ${activeHold.until}` : ""}` });
	checks.push({ component: "stale_wip", status: evidence.stale_wip === null ? "UNSEEN" : evidence.stale_wip.length === 0 ? "OK" : "FAIL",
		detail: evidence.stale_wip === null ? "Stale WIP evidence unavailable" : evidence.stale_wip.length === 0 ? "No stale WIP observed" : evidence.stale_wip.join("; ") });
	checks.push({ component: "agent_root", status: evidence.agent_root?.status ?? "UNSEEN", detail: evidence.agent_root?.detail ?? "Agent root placement evidence unavailable" });
	const failed = checks.filter(check => check.status === "FAIL");
	const unseen = checks.filter(check => check.status === "UNSEEN");
	const overall = failed.length > 0 ? "FINDINGS" : unseen.length > 0 ? "INCOMPLETE" : "OK";
	return { code: failed.length > 0 ? 1 : overall === "OK" ? 0 : 3, data: { overall, action: "DOCTOR", read_only: true, checks, registry: { status: registry.status, path: registry.path, owned_hold: activeHold ?? null }, bound_seats: scanned.rows.map(row => ({ seat: row.seat, observed: row.observed, goal: row.goal })), agent_root: evidence.agent_root ?? null }, errors: unseen.map(check => ({ code: "FLEET_DOCTOR_UNSEEN", message: `${check.component}: ${check.detail}`, remediation: "Restore the named evidence source; unseen is not healthy." })), verification: "UNVERIFIED" };
}
function helpVerb(argument: string | undefined): Result {
	const verbs = ["pause", "resume", "observe", "doctor", "help"] as const;
	const text = [
		"Fleet control verbs: pause, resume, observe, doctor, help",
		"  pause   stage a bounded dated operator hold, notify seats and lanes to save WIP, then pause bound goals safely",
		"          omp-kit fleet pause --until ISO [--reason TEXT] [--seat NAME]... [--dry-run | --apply --yes] [--json]",
		"  resume  clear only this fleet hold and read the paused goal ids back active without reviving independent parks",
		"          omp-kit fleet resume [--dry-run | --apply --yes] [--json]",
		"  observe read-only aggregate of bound goals, lanes, reservations, last close and composer evidence; unseen is not healthy",
		"          omp-kit fleet observe [--seat NAME]... [--json]",
		"  doctor  read-only alarm, launchd, registry, bound-seat, stale-WIP and agent-root placement checks",
		"          omp-kit fleet doctor [--expected-volume PATH] [--json]",
		"  help    this text or help for one verb: omp-kit fleet help pause",
	].join("\n");
	if (argument !== undefined && argument.trim() !== "" && !verbs.includes(argument.trim() as typeof verbs[number]))
		return fail("FLEET_UNKNOWN_VERB", `Unknown fleet verb: ${argument}`, "Run omp-kit fleet help for the supported verbs.");
	return { code: 0, data: { overall: "OK", action: "HELP", verb: argument?.trim() || null, text, read_only: true }, verification: "PERFORMED" };
}

export async function runFleetControlVerb(verb: FleetControlVerb | string, flags: ReadonlyMap<string, string | true>, opts: { env?: NodeJS.ProcessEnv; effects?: FleetControlEffects; argument?: string } = {}): Promise<Result> {
	const effects = opts.effects ?? liveEffects(opts.env);
	if (verb === "pause") return pauseVerb(flags, effects);
	if (verb === "resume") return resumeVerb(flags, effects);
	if (verb === "observe") return observeVerb(flags, effects);
	if (verb === "doctor") return doctorVerb(flags, effects);
	if (verb === "help") return helpVerb(opts.argument);
	return fail("FLEET_UNKNOWN_VERB", `Unknown fleet verb: ${String(verb)}`, "Run omp-kit fleet help.");
}

const dryApplyFlags: Flag[] = [
	{ name: "--dry-run", description: "Read and print the exact plan; write nothing and send nothing" },
	{ name: "--apply", description: "Request guarded mutation after all preconditions pass" },
	{ name: "--yes", description: "Confirm the requested mutation in noninteractive mode" },
];
const seatFlag: Flag = { name: "--seat", value: "NAME", repeatable: true, description: "Bound seat, agent or session name (repeatable; default all live bound seats)" };
const fleetData = (required: readonly string[]) => ({ type: "object" as const, required: ["overall", "action", ...required], properties: { overall: { type: "string" }, action: { type: "string" }, text: { type: "string" } } });
export const FLEET_CONTROL_COMMANDS: readonly Command[] = [
	{ name: "pause", description: "Stage a bounded dated operator fleet hold, notify named seats and lanes to save WIP, and pause bound goals only when safe", usage: "fleet pause --until ISO [--reason TEXT] [--seat NAME]... [--dry-run | --apply --yes]", flags: [
		{ name: "--until", value: "DATE", description: "Bounded hold expiry (ISO date in the future)" },
		{ name: "--reason", value: "TEXT", description: "Decision text stored with the hold" }, seatFlag, ...dryApplyFlags],
		example: "omp-kit fleet pause --until 2026-12-31T18:00:00Z --dry-run --json", runnable: false, mutation: true, dataSchema: fleetData([]) },
	{ name: "resume", description: "Clear only this fleet hold under operator authority and read held goal ids back active without reviving independent parks", usage: "fleet resume [--dry-run | --apply --yes]", flags: [...dryApplyFlags],
		example: "omp-kit fleet resume --dry-run --json", runnable: false, mutation: true, dataSchema: fleetData([]) },
	{ name: "observe", description: "Read-only aggregate of bound goal, lanes, reservation, last close and composer evidence; unseen is distinct from healthy", usage: "fleet observe [--seat NAME]...", flags: [seatFlag], example: "omp-kit fleet observe --json", runnable: false, dataSchema: fleetData(["seats"]) },
	{ name: "doctor", description: "Read-only alarm, launchd, registry, bound-seat, stale-WIP and agent-root placement health; unseen is not healthy", usage: "fleet doctor [--expected-volume PATH]", flags: [{ name: "--expected-volume", value: "PATH", description: "Path on the expected agent-root volume" }], example: "omp-kit fleet doctor --json", runnable: false, dataSchema: fleetData(["checks"]) },
	{ name: "help", description: "Show native fleet control verb help", usage: "fleet help [VERB]", flags: [], argument: "VERB", example: "omp-kit fleet help pause --json", runnable: false, dataSchema: fleetData(["text"]) },
];

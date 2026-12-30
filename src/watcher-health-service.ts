// watcher-health-service.ts — WATCHHEALTH1: the scheduled consumer for watcher health.
//
// The hourly service runs the pure probe in watcher-health.ts over readings written by
// research watchers, keeps one durable bead mapping under the kit state root, and files
// or updates exactly one tracker bead per failing watcher through `br`.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { run } from "./kitlib/run.ts";
import { BR_NO_AUTO_FLAGS } from "./kitlib/br-read.ts";
import type { PresentationResult } from "./output.ts";
import { fleetWatchConfigPath } from "./service.ts";
import {
	buildHealthBeadDraft,
	createWatcherHealthState,
	evaluateWatcherReading,
	SILENCE_AFTER_HOURS,
	type HealthBeadDraft,
	type WatcherEvaluation,
	type WatcherHealthState,
	type WatcherReading,
	type WatcherStatus,
} from "./watcher-health.ts";

export const WATCHER_HEALTH_JOB = "watcher-health";
export const WATCHER_HEALTH_LABEL = "watcher-health";
export const WATCHER_HEALTH_MAX_STATE_BYTES = 1024 * 1024;
export const WATCHER_HEALTH_MAX_READINGS_BYTES = 1024 * 1024;

export interface WatcherHealthConfig {
	repo: string;
	readings: string;
	configPath: string;
}

export type WatcherHealthConfigResult =
	| { ok: true; config: WatcherHealthConfig }
	| { ok: false; code: "WATCHER_HEALTH_UNCONFIGURED" | "WATCHER_HEALTH_CONFIG_INVALID"; message: string; configPath: string };

export interface WatcherHealthBrResult {
	rc: number | null;
	stdout: string;
	stderr: string;
}

export interface WatcherHealthRunDeps {
	home: string;
	repo: string;
	readings: readonly WatcherReading[];
	statePath?: string;
	nowMs?: number;
	failureThreshold?: number;
	silenceAfterHours?: number;
	actor?: string;
	env?: Record<string, string>;
	runBr?: (argv: string[]) => Promise<WatcherHealthBrResult>;
}

export interface WatcherHealthRunResult {
	ok: boolean;
	allGreen: boolean;
	report: WatcherEvaluation[];
	filed: string[];
	updated: string[];
	findings: string[];
	statePath: string;
	summary: string;
}

interface TrackedBead {
	id: string;
	status: string;
	labels: string[];
}

function stateHome(home: string, env: Record<string, string | undefined> = process.env): string {
	const configured = env.XDG_STATE_HOME;
	return configured !== undefined && configured !== "" ? configured : join(home, ".local", "state");
}

export function watcherHealthStatePath(home: string, env: Record<string, string | undefined> = process.env): string {
	return join(stateHome(home, env), "omp-kit", "watcher-health.json");
}

function defaultReadingsPath(home: string, env: Record<string, string | undefined> = process.env): string {
	return join(stateHome(home, env), "omp-kit", "watcher-health", "readings.json");
}

function cleanLine(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (trimmed === "" || trimmed.includes("\n")) return null;
	return trimmed;
}

function pathFrom(value: string, base: string): string {
	return isAbsolute(value) ? value : join(base, value);
}

export function readWatcherHealthConfig(
	home: string,
	env: Record<string, string | undefined> = process.env,
): WatcherHealthConfigResult {
	const configPath = fleetWatchConfigPath(home);
	let raw: unknown;
	let configExists = false;
	try {
		raw = JSON.parse(readFileSync(configPath, "utf8"));
		configExists = true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT")
			return { ok: false, code: "WATCHER_HEALTH_CONFIG_INVALID", message: `${configPath} is unreadable or not JSON`, configPath };
	}
	let section: Record<string, unknown> = {};
	if (configExists) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw))
			return { ok: false, code: "WATCHER_HEALTH_CONFIG_INVALID", message: `${configPath} is not a JSON object`, configPath };
		const value = (raw as Record<string, unknown>).watcherHealth;
		if (value !== undefined) {
			if (value === null || typeof value !== "object" || Array.isArray(value))
				return { ok: false, code: "WATCHER_HEALTH_CONFIG_INVALID", message: `${configPath} watcherHealth must be an object`, configPath };
			section = value as Record<string, unknown>;
		}
	}
	const repoValue = cleanLine(env.WATCHER_HEALTH_REPO ?? section.repo);
	const readingsValue = cleanLine(env.WATCHER_HEALTH_READINGS ?? section.readings) ?? defaultReadingsPath(home, env);
	if (repoValue === null) {
		return { ok: false, code: "WATCHER_HEALTH_UNCONFIGURED",
			message: configExists ? `${configPath} sets no watcherHealth.repo` : `${configPath} is absent and WATCHER_HEALTH_REPO is unset`,
			configPath };
	}
	const repo = pathFrom(repoValue, home);
	if (!isAbsolute(repo))
		return { ok: false, code: "WATCHER_HEALTH_CONFIG_INVALID", message: "watcherHealth.repo must be an absolute path", configPath };
	const readings = pathFrom(readingsValue, home);
	if (!isAbsolute(readings))
		return { ok: false, code: "WATCHER_HEALTH_CONFIG_INVALID", message: "watcherHealth.readings must be an absolute path", configPath };
	return { ok: true, config: { repo, readings, configPath } };
}

function normalizeStatus(value: unknown): WatcherStatus | undefined {
	if (typeof value !== "string") return undefined;
	const lower = value.toLowerCase();
	return lower === "ok" || lower === "failing" || lower === "paused" || lower === "missing" ? lower : undefined;
}

function normalizeCount(value: unknown): number | null | undefined {
	if (value === null) return null;
	if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.floor(value);
	return undefined;
}

function normalizeReading(nameHint: string, value: unknown): WatcherReading | null {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
	const row = value as Record<string, unknown>;
	const name = cleanLine(row.name ?? row.id ?? row.watcher) ?? cleanLine(nameHint);
	if (name === null) return null;
	const reading: WatcherReading = { name };
	const status = normalizeStatus(row.status);
	if (status !== undefined) reading.status = status;
	const count = normalizeCount(row.consecutiveFailures ?? row.consecutive_failures ?? row.failures ?? row.consecutive_failure_count);
	if (count !== undefined) reading.consecutiveFailures = count;
	const source = cleanLine(row.failingSource ?? row.failing_source ?? row.failingClass ?? row.failing_class ?? row.failing_class_name);
	if (source !== null) reading.failingSource = source;
	const last = cleanLine(row.lastRunAt ?? row.last_run_at ?? row.lastSuccessAt ?? row.last_success_at ?? row.last_success);
	if (last !== null) reading.lastRunAt = last;
	const detail = cleanLine(row.detail ?? row.note);
	if (detail !== null) reading.detail = detail;
	return reading;
}

/** Accept an array, `{readings:[...]}`, or a map of watcher name to reading. */
export function parseWatcherReadings(raw: unknown): WatcherReading[] | null {
	if (Array.isArray(raw)) {
		const rows: WatcherReading[] = [];
		for (const item of raw) {
			const reading = normalizeReading("", item);
			if (reading === null) return null;
			rows.push(reading);
		}
		return rows;
	}
	if (raw === null || typeof raw !== "object") return null;
	const record = raw as Record<string, unknown>;
	if (Array.isArray(record.readings)) return parseWatcherReadings(record.readings);
	const rows: WatcherReading[] = [];
	for (const [key, value] of Object.entries(record)) {
		if (key.startsWith("_")) continue;
		const reading = normalizeReading(key, value);
		if (reading === null) return null;
		rows.push(reading);
	}
	return rows;
}

export function readWatcherHealthReadings(readingsPath: string): { ok: true; readings: WatcherReading[] } | { ok: false; message: string } {
	try {
		if (!existsSync(readingsPath)) return { ok: false, message: `readings file ${readingsPath} is absent` };
		if (statSync(readingsPath).size > WATCHER_HEALTH_MAX_READINGS_BYTES)
			return { ok: false, message: `readings file ${readingsPath} exceeds ${WATCHER_HEALTH_MAX_READINGS_BYTES} bytes` };
		const parsed = parseWatcherReadings(JSON.parse(readFileSync(readingsPath, "utf8")));
		if (parsed === null) return { ok: false, message: `readings file ${readingsPath} is not a watcher readings document` };
		return { ok: true, readings: parsed };
	} catch (error) {
		return { ok: false, message: `readings file ${readingsPath} is unreadable: ${error instanceof Error ? error.message : String(error)}` };
	}
}

function loadState(statePath: string, findings: string[]): WatcherHealthState {
	try {
		if (!existsSync(statePath)) return createWatcherHealthState();
		if (statSync(statePath).size > WATCHER_HEALTH_MAX_STATE_BYTES) {
			findings.push("STATE_OVERSIZE: watcher-health state exceeds its bound; starting fresh");
			return createWatcherHealthState();
		}
		const parsed: unknown = JSON.parse(readFileSync(statePath, "utf8"));
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
			findings.push("STATE_CORRUPT: watcher-health state is not a version-1 map; starting fresh");
			return createWatcherHealthState();
		}
		const record = parsed as Record<string, unknown>;
		if (record.version !== 1 || record.beads === null || typeof record.beads !== "object" || Array.isArray(record.beads)) {
			findings.push("STATE_CORRUPT: watcher-health state is not a version-1 map; starting fresh");
			return createWatcherHealthState();
		}
		const state = createWatcherHealthState();
		for (const [name, value] of Object.entries(record.beads as Record<string, unknown>)) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
			const row = value as Record<string, unknown>;
			if (typeof row.beadId !== "string" || row.beadId === "") continue;
			state.beads[name] = {
				beadId: row.beadId,
				failingClass: typeof row.failingClass === "string" ? row.failingClass : "unknown",
				updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
			};
		}
		return state;
	} catch (error) {
		findings.push(`STATE_UNREADABLE: watcher-health state cannot be read: ${error instanceof Error ? error.message : String(error)}; starting fresh`);
		return createWatcherHealthState();
	}
}

function saveState(statePath: string, state: WatcherHealthState): boolean {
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

export function watcherHealthBrArgv(argv: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env): string[] {
	const db = typeof env.BEADS_DB === "string" && env.BEADS_DB.length > 0 ? ["--db", env.BEADS_DB] : [];
	return ["br", ...BR_NO_AUTO_FLAGS, ...argv, ...db];
}

function defaultRunBr(argv: string[], repo: string, env: Record<string, string>): Promise<WatcherHealthBrResult> {
	return run(watcherHealthBrArgv(argv, env), { cwd: repo, deadline_s: 60, env }).then(result => ({
		rc: result.rc,
		stdout: new TextDecoder().decode(result.stdout),
		stderr: new TextDecoder().decode(result.stderr),
	}));
}

function stableLabelFor(name: string): string {
	return `${WATCHER_HEALTH_LABEL}:${name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

function beadId(stdout: string): string | null {
	try {
		const doc: unknown = JSON.parse(stdout);
		const row: unknown = Array.isArray(doc) ? doc[0] : doc;
		if (row !== null && typeof row === "object" && "id" in row && typeof row.id === "string" && row.id !== "") return row.id;
		return null;
	} catch {
		return null;
	}
}

function parseTrackedBeads(stdout: string): TrackedBead[] | null {
	try {
		const doc: unknown = JSON.parse(stdout);
		const rows: unknown = doc !== null && typeof doc === "object" && "issues" in doc ? (doc as Record<string, unknown>).issues : doc;
		if (!Array.isArray(rows)) return null;
		const beads: TrackedBead[] = [];
		for (const row of rows) {
			if (row === null || typeof row !== "object" || !("id" in row) || typeof (row as Record<string, unknown>).id !== "string") return null;
			const record = row as Record<string, unknown>;
			const id = record.id as string;
			if (id === "") return null;
			const status = typeof record.status === "string" ? record.status : "";
			const labels = Array.isArray(record.labels) ? record.labels.filter((label: unknown): label is string => typeof label === "string") : [];
			beads.push({ id, status, labels });
		}
		return beads;
	} catch {
		return null;
	}
}

function healthBeadDescription(reading: WatcherReading, draft: HealthBeadDraft, count: number | null, reason: string): string {
	return [
		`WHAT: research watcher \`${reading.name}\` is failing in class \`${draft.failingClass}\`.`,
		`WHY: a research watcher that keeps failing must own one health bead instead of failing silently (WATCHHEALTH1 ompkit-v4bvp).`,
		`- Reason: ${reason}`,
		`- Consecutive failures: ${count === null ? "unknown" : count}`,
		...(reading.lastRunAt ? [`- Last run: ${reading.lastRunAt}`] : []),
		...(reading.detail ? [`- Detail: ${reading.detail}`] : []),
		"GOAL: every failing research watcher owns one health bead, so a killed feed is visible within 24 h instead of silence.",
		"NATIVE: omp-kit service run watcher-health and the shared br helper are the native scheduler and tracker surfaces; no new daemon.",
		"EXISTING: service KNOWN_JOBS and loop-close's durable br dedup/filing pattern (src/loop-close.ts, src/service.ts) were inspected and reused.",
		"DECISION: EXTEND the service job registry with watcher-health and file through the existing br CLI; no separate tracker store.",
		"BEST: reuse the daily service supervisor and known-good br args so the bead survives restarts without a new scheduling framework.",
	].join("\n");
}

function healthBeadAcceptance(reading: WatcherReading, failingClass: string): string {
	return [
		`- [ ] [a] [build] Repair watcher \`${reading.name}\` failing class \`${failingClass}\`; replay \`bun test ./tests/cli/watcher-health.test.ts\` -> 0 fail; this watcher reports green`,
		`- [ ] [b] [build] Planted negative refused: replay \`bun test ./tests/cli/watcher-health.test.ts -t "killed feed"\` -> 0 fail: a killed feed files one health bead within 24 h, not silence`,
	].join("\n");
}

export async function runWatcherHealth(deps: WatcherHealthRunDeps): Promise<WatcherHealthRunResult> {
	const findings: string[] = [];
	const nowMs = deps.nowMs ?? Date.now();
	const actor = deps.actor ?? "watcher-health";
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(deps.env ?? process.env)) if (typeof value === "string") env[key] = value;
	const statePath = deps.statePath ?? watcherHealthStatePath(deps.home, env);
	const runBr = deps.runBr ?? ((argv: string[]) => defaultRunBr(argv, deps.repo, env));
	const state = loadState(statePath, findings);
	const persist = (why: string): boolean => {
		if (saveState(statePath, state)) return true;
		findings.push(`STATE_UNWRITABLE: watcher-health state cannot be saved after ${why}`);
		return false;
	};

	let backstop: TrackedBead[] | null = null;
	let backstopDead = false;
	const ensureBackstop = async (): Promise<TrackedBead[]> => {
		if (backstop !== null) return backstop;
		if (backstopDead) return [];
		try {
			const listed = await runBr(["list", "--label", WATCHER_HEALTH_LABEL, "--limit", "0", "--json"]);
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

	const report: WatcherEvaluation[] = [];
	const filed: string[] = [];
	const updated: string[] = [];

	for (const reading of deps.readings) {
		const verdict = evaluateWatcherReading(reading, {
			nowMs,
			failureThreshold: deps.failureThreshold,
			silenceAfterHours: deps.silenceAfterHours,
		});
		const existing = state.beads[reading.name];
		if (verdict.status === "green") {
			report.push({
				watcher: reading.name,
				status: "green",
				failingClass: null,
				consecutiveFailures: verdict.consecutiveFailures,
				beadId: existing?.beadId ?? null,
				action: "none",
				reason: verdict.reason,
			});
			continue;
		}
		const failingClass = verdict.failingClass ?? "unknown";
		const draft = buildHealthBeadDraft(reading, failingClass, verdict.consecutiveFailures, verdict.reason);
		const description = healthBeadDescription(reading, draft, verdict.consecutiveFailures, verdict.reason);
		const acceptance = healthBeadAcceptance(reading, failingClass);
		const note = `Watcher health probe ${new Date(nowMs).toISOString()}: \`${reading.name}\` failing class \`${failingClass}\` (${verdict.reason}); consecutive failures ${verdict.consecutiveFailures === null ? "unknown" : verdict.consecutiveFailures}.`;
		const updateExisting = async (id: string): Promise<boolean> => {
			const refreshed = await runBr(["update", id, "--append-notes", note, "--actor", actor]);
			if (refreshed.rc !== 0) {
				findings.push(`TRACKER_UPDATE_FAILED: ${reading.name} bead ${id} not refreshed (rc ${String(refreshed.rc)}): ${refreshed.stderr.slice(0, 300)}`);
				return false;
			}
			state.beads[reading.name] = { beadId: id, failingClass, updatedAt: new Date(nowMs).toISOString() };
			persist(`updating ${reading.name}`);
			updated.push(id);
			return true;
		};
		if (existing !== undefined) {
			const ok = await updateExisting(existing.beadId);
			report.push({
				watcher: reading.name,
				status: "failing",
				failingClass,
				consecutiveFailures: verdict.consecutiveFailures,
				beadId: existing.beadId,
				action: ok ? "updated" : "none",
				reason: verdict.reason,
			});
			continue;
		}
		const stableLabel = stableLabelFor(reading.name);
		const known = await ensureBackstop();
		const adopted = known.find(bead => bead.labels.includes(stableLabel) && bead.status === "open")
			?? known.find(bead => bead.labels.includes(stableLabel));
		if (adopted !== undefined) {
			state.beads[reading.name] = { beadId: adopted.id, failingClass, updatedAt: new Date(nowMs).toISOString() };
			persist(`adopting ${reading.name}`);
			const ok = adopted.status === "open" ? await updateExisting(adopted.id) : false;
			report.push({
				watcher: reading.name,
				status: "failing",
				failingClass,
				consecutiveFailures: verdict.consecutiveFailures,
				beadId: adopted.id,
				action: ok ? "updated" : "none",
				reason: verdict.reason,
			});
			continue;
		}
		const createArgv = ["create", draft.title, "-t", "task", "-l", `${WATCHER_HEALTH_LABEL},${stableLabel}`,
			"--description", description, "--acceptance-criteria", acceptance, "--json", "--actor", actor];
		let created = await runBr(createArgv);
		if (created.rc !== 0 && created.stderr.includes("BR_CREATE_POSSIBLE_DUPLICATE")) {
			const matched = parseTrackedBeads(created.stderr);
			if (matched !== null && matched.length > 0) {
				state.beads[reading.name] = { beadId: matched[0]!.id, failingClass, updatedAt: new Date(nowMs).toISOString() };
				persist(`adopting duplicate ${reading.name}`);
				const ok = await updateExisting(matched[0]!.id);
				report.push({ watcher: reading.name, status: "failing", failingClass,
					consecutiveFailures: verdict.consecutiveFailures, beadId: matched[0]!.id,
					action: ok ? "updated" : "none", reason: verdict.reason });
				continue;
			}
		}
		if (created.rc !== 0) {
			findings.push(`TRACKER_FILE_FAILED: ${reading.name} not filed (rc ${String(created.rc)}): ${created.stderr.slice(0, 300)}`);
			report.push({ watcher: reading.name, status: "failing", failingClass,
				consecutiveFailures: verdict.consecutiveFailures, beadId: null, action: "none", reason: verdict.reason });
			continue;
		}
		const id = beadId(created.stdout);
		if (id === null) {
			findings.push(`TRACKER_FILE_FAILED: ${reading.name} create printed no bead id: ${created.stdout.slice(0, 300)}`);
			report.push({ watcher: reading.name, status: "failing", failingClass,
				consecutiveFailures: verdict.consecutiveFailures, beadId: null, action: "none", reason: verdict.reason });
			continue;
		}
		state.beads[reading.name] = { beadId: id, failingClass, updatedAt: new Date(nowMs).toISOString() };
		persist(`filing ${reading.name}`);
		filed.push(id);
		report.push({ watcher: reading.name, status: "failing", failingClass,
			consecutiveFailures: verdict.consecutiveFailures, beadId: id, action: "filed", reason: verdict.reason });
	}

	const allGreen = report.every(row => row.status === "green");
	const ok = findings.length === 0;
	const failing = report.filter(row => row.status === "failing").length;
	return {
		ok,
		allGreen,
		report,
		filed,
		updated,
		findings,
		statePath,
		summary: `watcher-health green=${report.length - failing} failing=${failing} filed=${filed.length} updated=${updated.length} findings=${findings.length}`,
	};
}

export async function runWatcherHealthService(
	home: string,
	recordJobReceipt: (home: string, job: string, receipt: Record<string, unknown>) => boolean,
	runLoad: { load1: number; ncpu: number },
): Promise<PresentationResult> {
	const config = readWatcherHealthConfig(home);
	if (!config.ok) {
		return {
			code: 2,
			data: { overall: "UNCONFIGURED", job: WATCHER_HEALTH_JOB },
			errors: [{ code: config.code, message: config.message,
				remediation: `Add "watcherHealth": {"repo": "/absolute/repo", "readings": "/absolute/readings.json"} to ${config.configPath} (or set WATCHER_HEALTH_REPO); nothing was changed.` }],
			verification: "UNVERIFIED",
		};
	}
	const started = new Date().toISOString();
	const loaded = readWatcherHealthReadings(config.config.readings);
	let result: WatcherHealthRunResult;
	if (!loaded.ok) {
		result = {
			ok: false, allGreen: false, report: [], filed: [], updated: [],
			findings: [`READINGS_UNAVAILABLE: ${loaded.message}`],
			statePath: watcherHealthStatePath(home),
			summary: "watcher-health readings unavailable",
		};
	} else {
		result = await runWatcherHealth({
			home, repo: config.config.repo, readings: loaded.readings,
			actor: process.env.AGENT_NAME ?? WATCHER_HEALTH_JOB,
			silenceAfterHours: SILENCE_AFTER_HOURS,
			env: process.env,
		});
	}
	const exit = result.ok ? 0 : 1;
	const receipt = { ...runLoad, started_at: started, finished_at: new Date().toISOString(), exit,
		omp_version: null, status: exit === 0 ? "OK" : "FINDINGS" };
	if (!recordJobReceipt(home, WATCHER_HEALTH_JOB, receipt)) {
		return {
			code: 3, data: { overall: "UNAVAILABLE", job: WATCHER_HEALTH_JOB }, verification: "UNVERIFIED",
			errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
				remediation: "Repair the state root; the watcher-health probe may already have filed." }],
		};
	}
	return {
		code: exit,
		data: { overall: exit === 0 ? "OK" : "FINDINGS", job: WATCHER_HEALTH_JOB, ...result, receipt },
		...(result.findings.length > 0 ? { errors: result.findings.map(message => ({ code: "WATCHER_HEALTH_FINDINGS", message, remediation: "Inspect the named readings, state or tracker failure; the probe recorded it and retried nothing." })) } : {}),
		verification: "UNVERIFIED",
	};
}

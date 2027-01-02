/**
 * main-red.ts — MAINREDP0: check-keyed P0 beads and the poller stall watchdog.
 * The Studio ci-poller tick (src/cli.ts `ci-poller` branch) calls tickMainRed()
 * after it writes the CI cache. Two independent concerns share the tick:
 * (a) check-keyed reds: one P0 bead per gate check NAME (key stable across
 * SHAs), binding the exact main SHA plus the configured trusted producer and
 * the exact attempt/newest applicable result. A second failure of the same
 * check keeps the one P0 (the bound SHA advances, evidence appends). Only an
 * exact-authority green — same trusted producer, on the bound newest main
 * SHA — closes it. A same-name foreign/stale green cannot close.
 *
 * (b) stall watchdog: one open stall incident whose first-observed clock
 * persists across main tip moves. Each tick appends the latest observed SHA
 * as evidence without resetting the timer and never opens per-SHA P0s. At
 * 2400 s with no qualifying green exactly one P0 opens (assigned from poller
 * config, else unassigned at P0 severity). Only a current bound-authority
 * green closes it; an older authoritative green does not.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brFindOpenMainRed, gitTrailerOwner } from "./main-red-beads.ts";
import { CACHE_NAME, ciApiBase, ciToken, defaultTrackedRepos, fetchCheckRunsPaged, fetchStatusesPaged, pollRepos, readCacheFile, type CiCacheFile } from "./ci-cache.ts";
import { run } from "./kitlib/run.ts";

export const STALL_WINDOW_MS = 2400 * 1000;
// Keep in sync with the ci-poller ownedState literal in src/service.ts
// (service.ts stays line-neutral under the module-size gate).
export const MAIN_RED_STATE_NAME = "main-red.json";
export const GATE_LIST_PATH = ".github/main-gate-checks.json";

/** A trusted producer: the workflow/job/app (or status producer) allowed to judge a gate check. */
export interface TrustedProducer {
	workflow?: string;
	job?: string;
	app?: string;
	statusContext?: string;
}

export interface GateCheck extends TrustedProducer {
	name: string;
	/** Inner job names that name the failing ticket when the overall check is red. */
	innerPrefixes?: readonly string[];
}

export interface GateListFile {
	version: 1;
	checks: GateCheck[];
	stall?: {
		/** Seconds without a qualifying green before the stall P0 opens. Default 2400. */
		windowS?: number;
		/** Qualification owner the stall P0 assigns to; null/absent opens unassigned. */
		qualifyOwner?: string | null;
	};
}

/** One observed CI result for a gate check name. */
export interface CheckObservation {
	checkName: string;
	sha: string;
	/**
	 * Rerun attempt from the Actions Jobs API for gate-matched check-runs;
	 * null when unresolved (statuses never rerun, jobs fetch failed).
	 * Ordering treats null as older than any numbered attempt.
	 */
	attempt: number | null;
	/** Real result time: check-run completed/started, status updated/created; null when absent. */
	observedAtMs: number | null;
	/** API id (check-run or status id) for deterministic newest ties. */
	seqId: number;
	/** "success" | "failure" | "cancelled" | "timed_out" | "action_required" | ... */
	conclusion: string | null;
	status: string;
	producer: TrustedProducer;
	logUrl: string;
	resultId: string;
	isStatus: boolean;
}

/** Open red incident for one check name. */
export interface RedIncident {
	check: string;
	/** Bound newest main SHA: follows the tip every tick while the P0 stays open. */
	sha: string;
	attempt: number | null;
	resultId: string;
	producerKey: string;
	logUrl: string;
	owner: string | null;
	beadId: string;
	createdAtMs: number;
	evidenceShas: string[];
}

export interface StallIncident {
	firstObservedMs: number;
	latestSha: string;
	evidenceShas: string[];
	beadId: string | null;
	p0OpenedMs: number | null;
	assignee: string | null;
}

export interface MainRedStateFile {
	version: 1;
	reds: Record<string, RedIncident>;
	stall: StallIncident | null;
}

export function emptyMainRedState(): MainRedStateFile {
	return { version: 1, reds: {}, stall: null };
}

export function readMainRedState(path: string): MainRedStateFile | null {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as MainRedStateFile;
		if (parsed === null || typeof parsed !== "object" || parsed.version !== 1) return null;
		if (parsed.reds === null || typeof parsed.reds !== "object") return null;
		return parsed;
	} catch {
		return null;
	}
}

export function producerKey(producer: TrustedProducer): string {
	const parts = [producer.workflow ?? "", producer.job ?? "", producer.app ?? "", producer.statusContext ?? ""];
	return parts.join("\u0000");
}

function producerMatchesGate(producer: TrustedProducer, gate: GateCheck): boolean {
	if (gate.workflow !== undefined && gate.workflow !== "" && producer.workflow !== gate.workflow) return false;
	if (gate.job !== undefined && gate.job !== "") {
		const job = producer.job ?? "";
		// Matrix children report "job (variant)"; the gate names the job.
		if (job !== gate.job && !job.startsWith(`${gate.job} (`)) return false;
	}
	if (gate.app !== undefined && gate.app !== "" && producer.app !== gate.app) return false;
	if (gate.statusContext !== undefined && gate.statusContext !== "" && producer.statusContext !== gate.statusContext) return false;
	const gateHasProducer = (gate.workflow ?? "") !== "" || (gate.job ?? "") !== ""
		|| (gate.app ?? "") !== "" || (gate.statusContext ?? "") !== "";
	if (!gateHasProducer) return true;
	const producerHasValue = (producer.workflow ?? "") !== "" || (producer.job ?? "") !== ""
		|| (producer.app ?? "") !== "" || (producer.statusContext ?? "") !== "";
	return producerHasValue;
}

function isGreenConclusion(conclusion: string | null, status: string): boolean {
	return conclusion === "success" && (status === "completed" || status === "success");
}

function isRedConclusion(conclusion: string | null, status: string): boolean {
	// skipped/neutral are neither red nor green; cancelled is unknown. Only
	// these completed conclusions are evidence of a failing check.
	if (status === "completed" && (conclusion === "failure" || conclusion === "timed_out" || conclusion === "action_required" || conclusion === "startup_failure")) return true;
	if (status === "failure" || status === "failed") return true;
	return false;
}

/**
 * Newest applicable observation for a check, from real API ordering only:
 * highest resolved attempt, then latest result time, then highest API id,
 * then resultId as a final deterministic tiebreak. Color is never a
 * tiebreak: a red wins only when it is the newest authoritative row.
 */
export function newestObservation(observations: readonly CheckObservation[]): CheckObservation | null {
	const rankOf = (observation: CheckObservation): readonly [number, number, number] => [
		observation.attempt ?? -1,
		observation.observedAtMs ?? -1,
		observation.seqId ?? -1,
	];
	let best: CheckObservation | null = null;
	for (const observation of observations) {
		if (best === null) {
			best = observation;
			continue;
		}
		const rank = rankOf(observation);
		const bestRank = rankOf(best);
		if (rank[0] !== bestRank[0] || rank[1] !== bestRank[1] || rank[2] !== bestRank[2]) {
			if (rank[0] > bestRank[0]
				|| (rank[0] === bestRank[0] && rank[1] > bestRank[1])
				|| (rank[0] === bestRank[0] && rank[1] === bestRank[1] && rank[2] > bestRank[2])) {
				best = observation;
			}
			continue;
		}
		if (observation.resultId > best.resultId) best = observation;
	}
	return best;
}

function innerFailureFor(gate: GateCheck, observations: readonly CheckObservation[], sha: string): CheckObservation | null {
	const prefixes = gate.innerPrefixes ?? [];
	if (prefixes.length === 0) return null;
	const rows = observations.filter((observation) =>
		observation.sha === sha
		&& prefixes.some((prefix) => observation.checkName === prefix || observation.checkName.startsWith(`${prefix} (`))
		&& isRedConclusion(observation.conclusion, observation.status));
	return newestObservation(rows);
}

export interface MainRedDeps {
	openBead: (input: { title: string; body: string; assignee: string | null }) => Promise<string>;
	closeBead: (beadId: string, comment: string) => Promise<void>;
	/** After damaged state, recover one already-open ticket for this check instead of duplicating it. */
	findOpenBead?: (checkName: string) => Promise<string | null>;
	/** Best-effort: invoked fire-and-forget, never awaited by the tick. */
	notice: (message: string) => Promise<void> | void;
}

/** Fire-and-forget notice: the P0 bead is the record, delivery never blocks. */
function bestEffortNotice(deps: MainRedDeps, message: string): void {
	try {
		const pending = deps.notice(message) as unknown;
		if (pending !== undefined && pending !== null && typeof (pending as Promise<void>).catch === "function") {
			(pending as Promise<void>).catch(() => {});
		}
	} catch {
		/* Notice failures never fail the tick. */
	}
}

export interface CheckRedTickInput {
	gate: GateListFile;
	mainSha: string;
	observations: readonly CheckObservation[];
	/** Commit `Bead:` trailer owner per failing SHA (scripts/release-notes.ts:618). */
	trailerOwnerFor: (sha: string) => string | null;
	nowMs: number;
}

function gateForCheck(gate: GateListFile, checkName: string): GateCheck | null {
	for (const check of gate.checks) {
		if (check.name === checkName) return check;
	}
	return null;
}

/**
 * Tick concern (a): open/keep/close one P0 per gate check name.
 * Returns the bead ids opened and closed this tick.
 */
export async function tickCheckReds(
	state: MainRedStateFile,
	input: CheckRedTickInput,
	deps: MainRedDeps,
): Promise<{ opened: string[]; closed: string[] }> {
	const opened: string[] = [];
	const closed: string[] = [];
	const byCheck = new Map<string, CheckObservation[]>();
	for (const observation of input.observations) {
		const rows = byCheck.get(observation.checkName) ?? [];
		rows.push(observation);
		byCheck.set(observation.checkName, rows);
	}
	for (const gateCheck of input.gate.checks) {
		const newest = newestObservation(byCheck.get(gateCheck.name) ?? []);
		const incident = state.reds[gateCheck.name] ?? null;
		if (newest !== null && isRedConclusion(newest.conclusion, newest.status)
			&& producerMatchesGate(newest.producer, gateCheck)) {
			const key = producerKey(newest.producer);
			if (incident === null) {
				const evidence = innerFailureFor(gateCheck, input.observations, newest.sha) ?? newest;
				const owner = input.trailerOwnerFor(evidence.sha);
				const recovered = await deps.findOpenBead?.(gateCheck.name) ?? null;
				const beadId = recovered ?? await deps.openBead({
					title: `P0 main red: ${gateCheck.name} (${evidence.checkName}) failing on ${input.mainSha.slice(0, 12)}`,
					body: [
						`check: ${evidence.checkName}`,
						`overall_check: ${gateCheck.name}`,
						`main_sha: ${input.mainSha}`,
						`failing_sha: ${evidence.sha}`,
						`attempt: ${evidence.attempt ?? "unknown"}`,
						`conclusion: ${evidence.conclusion ?? "unknown"}`,
						`status: ${evidence.status}`,
						`producer: ${key.replaceAll("\u0000", "|")}`,
						`log: ${evidence.logUrl}`,
						`owner: ${owner ?? "unassigned"}`,
					].join("\n"),
					assignee: owner,
				});
				state.reds[gateCheck.name] = {
					check: gateCheck.name, sha: input.mainSha, attempt: evidence.attempt,
					resultId: evidence.resultId, producerKey: key, logUrl: evidence.logUrl,
					owner, beadId, createdAtMs: input.nowMs, evidenceShas: [input.mainSha],
				};
				if (recovered === null) opened.push(beadId);
				bestEffortNotice(deps, `P0 ${beadId}: main gate check ${gateCheck.name} failing on ${input.mainSha} (attempt ${newest.attempt ?? "unknown"}, ${newest.logUrl})`);
			} else {
				// Second failure of the same check keeps the one P0 across SHAs:
				// the bound SHA advances to the newest main tip, evidence appends.
				if (!incident.evidenceShas.includes(input.mainSha)) incident.evidenceShas.push(input.mainSha);
				incident.sha = input.mainSha;
				incident.attempt = newest.attempt;
				incident.resultId = newest.resultId;
				incident.logUrl = newest.logUrl;
			}
			continue;
		}
		if (incident !== null) {
			// The binding follows the newest main tip while the P0 stays
			// open: a red observed on SHA_A must not pin the bound SHA once
			// main has moved to SHA_B, or the exact-authority green on the
			// newer bound SHA could never close it.
			if (!incident.evidenceShas.includes(input.mainSha)) incident.evidenceShas.push(input.mainSha);
			incident.sha = input.mainSha;
			const green = newest !== null && isGreenConclusion(newest.conclusion, newest.status)
				&& producerMatchesGate(newest.producer, gateCheck)
				&& producerKey(newest.producer) === incident.producerKey
				&& newest.sha === input.mainSha;
			if (green) {
				await deps.closeBead(incident.beadId,
					`exact-authority green: ${gateCheck.name} success on bound ${incident.sha} (attempt ${newest!.attempt ?? "unknown"})`);
				delete state.reds[gateCheck.name];
				closed.push(incident.beadId);
			}
			// else: same-name foreign/stale green (untrusted producer, stale
			// SHA) cannot close; the P0 stays open on the advanced binding.
		}
	}
	return { opened, closed };
}

export interface StallTickInput {
	mainSha: string;
	/** Exact authoritative green on the CURRENT main SHA (bound authority). */
	currentBoundGreen: boolean;
	qualifyOwner: string | null;
	windowMs: number;
	nowMs: number;
}

/**
 * Tick concern (b): the independent stall watchdog. The incident key is
 * stable across SHAs; the first-observed clock never resets per SHA.
 */
export async function tickStall(
	state: MainRedStateFile,
	input: StallTickInput,
	deps: MainRedDeps,
): Promise<{ opened: string[]; closed: string[] }> {
	const opened: string[] = [];
	const closed: string[] = [];
	if (input.currentBoundGreen) {
		if (state.stall !== null) {
			if (state.stall.beadId !== null) {
				await deps.closeBead(state.stall.beadId,
					`current bound-authority green on ${input.mainSha}; stall cleared`);
				closed.push(state.stall.beadId);
			}
			state.stall = null;
		}
		return { opened, closed };
	}
	if (state.stall === null) {
		state.stall = {
			firstObservedMs: input.nowMs, latestSha: input.mainSha,
			evidenceShas: [input.mainSha], beadId: null, p0OpenedMs: null,
			assignee: input.qualifyOwner,
		};
		return { opened, closed };
	}
	if (!state.stall.evidenceShas.includes(input.mainSha)) state.stall.evidenceShas.push(input.mainSha);
	state.stall.latestSha = input.mainSha;
	// Duplicates open one P0: a recorded bead id suppresses re-open.
	if (state.stall.beadId === null && input.nowMs - state.stall.firstObservedMs >= input.windowMs) {
		const beadId = await deps.openBead({
			title: `P0 main stall: no hosted core/qualify green within ${Math.round(input.windowMs / 1000)}s`,
			body: [
				`first_observed_ms: ${state.stall.firstObservedMs}`,
				`latest_sha: ${input.mainSha}`,
				`evidence_shas: ${state.stall.evidenceShas.join(",")}`,
				`assignee: ${state.stall.assignee ?? "unassigned"}`,
			].join("\n"),
			assignee: state.stall.assignee,
		});
		state.stall.beadId = beadId;
		state.stall.p0OpenedMs = input.nowMs;
		opened.push(beadId);
		bestEffortNotice(deps, `P0 ${beadId}: main has no hosted core/qualify green within ${Math.round(input.windowMs / 1000)}s (latest ${input.mainSha})`);
	}
	return { opened, closed };
}

export interface MainRedTickInput {
	gate: GateListFile;
	mainSha: string;
	observations: readonly CheckObservation[];
	trailerOwnerFor: (sha: string) => string | null;
	currentBoundGreen: boolean;
	nowMs: number;
}

export function stallWindowMs(gate: GateListFile): number {
	const windowS = gate.stall?.windowS;
	if (windowS !== undefined && Number.isFinite(windowS) && windowS > 0) return Math.round(windowS * 1000);
	return STALL_WINDOW_MS;
}

export function stallOwner(gate: GateListFile): string | null {
	const owner = gate.stall?.qualifyOwner;
	return owner === undefined || owner === "" ? null : (owner ?? null);
}

/** Both concerns in one tick; notices never block. */
export async function tickMainRed(
	state: MainRedStateFile,
	input: MainRedTickInput,
	deps: MainRedDeps,
): Promise<{ opened: string[]; closed: string[] }> {
	const reds = await tickCheckReds(state, {
		gate: input.gate, mainSha: input.mainSha, observations: input.observations,
		trailerOwnerFor: input.trailerOwnerFor, nowMs: input.nowMs,
	}, deps);
	const stall = await tickStall(state, {
		mainSha: input.mainSha, currentBoundGreen: input.currentBoundGreen,
		qualifyOwner: stallOwner(input.gate), windowMs: stallWindowMs(input.gate), nowMs: input.nowMs,
	}, deps);
	return { opened: [...reds.opened, ...stall.opened], closed: [...reds.closed, ...stall.closed] };
}

export interface CiPollerMainRedDeps extends MainRedDeps {
	fetch: (url: string, headers: Record<string, string>) => Promise<{
		status: number;
		headers: Record<string, string>;
		json: () => Promise<unknown>;
	}>;
	authHeaders: () => Record<string, string>;
	trailerOwner: (repoPath: string | null, sha: string) => Promise<string | null> | string | null;
}

export interface TrackedMainTip {
	repo: string;
	path: string | null;
	mainSha: string | null;
}

/** Gate-name match for authority resolution: exact job or a matrix child. */
function checkNameMatchesGate(checkName: string, gate: GateListFile): boolean {
	for (const check of gate.checks) {
		if (checkName === check.name) return true;
		if (check.job !== undefined && check.job !== ""
			&& (checkName === check.job || checkName.startsWith(`${check.job} (`))) return true;
	}
	return false;
}

interface JobAuthority {
	workflow: string;
	attempt: number;
	headSha: string;
}

/**
 * Exact authority for one Actions check-run via the Jobs API
 * (GET /repos/{owner}/{repo}/actions/jobs/{job_id}; the check-run id is the
 * job id): real workflow_name plus run_attempt. Any failure yields null and
 * the caller falls back to the workflow-run hint with unknown attempt, so a
 * Jobs outage degrades ordering instead of failing the tick.
 */
export async function resolveJobAuthority(
	fetch: CiPollerMainRedDeps["fetch"],
	repo: string,
	checkRunId: number,
	headers: Record<string, string>,
): Promise<JobAuthority | null> {
	try {
		const response = await fetch(`${ciApiBase()}/repos/${repo}/actions/jobs/${checkRunId}`, headers);
		if (response.status !== 200) return null;
		const body = await response.json() as { workflow_name?: unknown; run_attempt?: unknown; head_sha?: unknown };
		if (typeof body.workflow_name !== "string" || typeof body.run_attempt !== "number"
			|| typeof body.head_sha !== "string") return null;
		return { workflow: body.workflow_name, attempt: body.run_attempt, headSha: body.head_sha };
	} catch {
		return null;
	}
}

function stateForConclusion(state: string): { conclusion: string | null; status: string } {
	if (state === "success") return { conclusion: "success", status: "completed" };
	if (state === "failure" || state === "error") return { conclusion: "failure", status: "completed" };
	return { conclusion: null, status: "in_progress" };
}

/**
 * Full ci-poller body: reads check-runs + statuses (paginated, cursors
 * persisted into the returned cursor record) for each tracked main tip,
 * then runs the check-red + stall ticks. Never throws: a body failure is
 * reported, never fatal to the cache write that precedes it.
 */
export async function runCiPollerMainRed(
	state: MainRedStateFile,
	gate: GateListFile,
	tips: readonly TrackedMainTip[],
	workflowRunNameFor: (repo: string, sha: string) => string | null,
	deps: CiPollerMainRedDeps,
	nowMs: number,
): Promise<{ opened: string[]; closed: string[]; repos: Record<string, { checkRuns: number; statuses: number; pagesRead: number; cursor: string | null }> }> {
	const opened: string[] = [];
	const closed: string[] = [];
	const repos: Record<string, { checkRuns: number; statuses: number; pagesRead: number; cursor: string | null }> = {};
	const headers = deps.authHeaders();
	for (const tip of tips) {
		if (tip.mainSha === null) continue;
		const pollDeps = { fetch: deps.fetch, nowMs };
		const [checkRuns, statuses] = await Promise.all([
			fetchCheckRunsPaged(pollDeps, tip.repo, tip.mainSha, headers),
			fetchStatusesPaged(pollDeps, tip.repo, tip.mainSha, headers),
		]);
		repos[tip.repo] = { checkRuns: checkRuns.runs.length, statuses: statuses.statuses.length,
			pagesRead: checkRuns.pagesRead + statuses.pagesRead,
			cursor: checkRuns.cursor ?? statuses.cursor };
		const observations: CheckObservation[] = [];
		for (const run of checkRuns.runs) {
			// Exact authority only for rows that name a gate check: one Jobs
			// request per matching check-run, so a wide matrix cannot hold
			// the tick. Anything else keeps the workflow-run hint.
			const authority = checkNameMatchesGate(run.name, gate)
				? await resolveJobAuthority(deps.fetch, tip.repo, run.id, headers)
				: null;
			const completedMs = run.completed_at === null ? null : Date.parse(run.completed_at);
			const startedMs = run.started_at === null ? null : Date.parse(run.started_at);
			observations.push({ checkName: run.name, sha: run.head_sha,
				attempt: authority?.attempt ?? null,
				observedAtMs: Number.isFinite(completedMs) ? completedMs as number
					: (Number.isFinite(startedMs) ? startedMs as number : null),
				seqId: run.id,
				conclusion: run.conclusion, status: run.status,
				producer: { workflow: authority?.workflow ?? (workflowRunNameFor(tip.repo, run.head_sha) ?? ""), job: run.name },
				logUrl: run.html_url, resultId: `check-run:${run.id}`, isStatus: false });
		}
		for (const row of statuses.statuses) {
			const mapped = stateForConclusion(row.state);
			const updatedMs = row.updated_at === null ? null : Date.parse(row.updated_at);
			const createdMs = row.created_at === null ? null : Date.parse(row.created_at);
			observations.push({ checkName: row.context, sha: row.sha, attempt: null,
				observedAtMs: Number.isFinite(updatedMs) ? updatedMs as number
					: (Number.isFinite(createdMs) ? createdMs as number : null),
				seqId: row.id,
				conclusion: mapped.conclusion, status: mapped.status,
				producer: { statusContext: row.context },
				logUrl: row.target_url, resultId: `status:${row.context}:${row.sha}`, isStatus: true });
		}
		const tipSha = tip.mainSha;
		const owner = await deps.trailerOwner(tip.path, tipSha);
		const reds = await tickCheckReds(state, {
			gate, mainSha: tipSha, observations,
			trailerOwnerFor: (sha) => (sha === tipSha ? owner : null),
			nowMs,
		}, deps);
		opened.push(...reds.opened);
		closed.push(...reds.closed);
		const boundGreen = gate.checks.every((gateCheck) => {
			const newest = newestObservation(observations.filter((observation) => observation.checkName === gateCheck.name));
			return newest !== null && newest.conclusion === "success"
				&& (newest.status === "completed" || newest.status === "success")
				&& producerMatchesGate(newest.producer, gateCheck)
				&& newest.sha === tipSha;
		});
		const stall = await tickStall(state, {
			mainSha: tipSha, currentBoundGreen: boundGreen,
			qualifyOwner: stallOwner(gate), windowMs: stallWindowMs(gate), nowMs,
		}, deps);
		opened.push(...stall.opened);
		closed.push(...stall.closed);
	}
	return { opened, closed, repos };
}

export function readGateListFile(path: string): GateListFile | null {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as GateListFile;
		if (parsed === null || typeof parsed !== "object" || parsed.version !== 1 || !Array.isArray(parsed.checks)) return null;
		return parsed;
	} catch {
		return null;
	}
}

/** Locate the gate list: first tracked checkout carrying one wins, else the process cwd. */
export function findGateListFile(repoPaths: readonly (string | null)[], cwd: string): string | null {
	for (const repoPath of repoPaths) {
		if (repoPath === null) continue;
		const candidate = join(repoPath, ".github", "main-gate-checks.json");
		try {
			if (existsSync(candidate)) return candidate;
		} catch { /* unreadable path is not a gate list */ }
	}
	const fallback = join(cwd, ".github", "main-gate-checks.json");
	try {
		if (existsSync(fallback)) return fallback;
	} catch { /* no gate list */ }
	return null;
}

function textOf(output: Uint8Array): string {
	return new TextDecoder().decode(output).trim();
}

function isBeadIdToken(token: string): boolean {
	const cleaned = token.endsWith(":") || token.endsWith(".") ? token.slice(0, -1) : token;
	if (cleaned === "") return false;
	for (const char of cleaned) {
		const code = char.codePointAt(0) ?? 0;
		const alnum = (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
		if (!alnum && char !== "-" && char !== "_" && char !== ".") return false;
	}
	return true;
}

/**
 * Parse the real `br create` stdout shape (`✓ Created <id>: <title>`,
 * with possible log noise around it) into the bead id. A bare id line is
 * accepted for older output; anything else yields null so the caller throws
 * with the raw output instead of recording a garbage id. Pure: unit-tested
 * against real-ish output and failure shapes.
 */
export function parseBrCreateId(stdout: string): string | null {
	const createdMarker = "Created ";
	for (const line of stdout.split("\n")) {
		let trimmed = line.trim();
		if (trimmed.startsWith("✓")) trimmed = trimmed.slice("✓".length).trim();
		const at = trimmed.indexOf(createdMarker);
		if (at >= 0) {
			const token = trimmed.slice(at + createdMarker.length).split(" ")[0] ?? "";
			if (isBeadIdToken(token)) return token.endsWith(":") || token.endsWith(".") ? token.slice(0, -1) : token;
		}
	}
	for (const line of stdout.split("\n")) {
		const trimmed = line.trim();
		// The marker word alone ("Created:") is not an id.
		if (trimmed === "Created" || trimmed === "Created:") continue;
		if (trimmed !== "" && isBeadIdToken(trimmed) && !trimmed.includes(" ")) return trimmed;
	}
	return null;
}

async function brOpenBead(repoRoot: string, input: { title: string; body: string; assignee: string | null }): Promise<string> {
	const args = ["br", "create", input.title, "-t", "task", "-p", "0", "-l", "main-red,p0",
		"--db", join(repoRoot, ".beads", "beads.db"),
		...(input.assignee === null ? [] : ["-a", input.assignee]),
		"-d", input.body];
	const result = await run(args, { deadline_s: 30, max_output_bytes: 64 * 1024 });
	if (result.rc !== 0) throw new Error(`br create exited ${result.rc}: ${textOf(result.stderr).slice(0, 300)}`);
	const raw = new TextDecoder().decode(result.stdout);
	const id = parseBrCreateId(raw);
	if (id === null) throw new Error(`br create printed no bead id: ${raw.slice(0, 300)}`);
	return id;
}

async function brCloseBead(repoRoot: string, beadId: string, comment: string): Promise<void> {
	const result = await run(["br", "close", beadId, "--db", join(repoRoot, ".beads", "beads.db"),
		"--reason", comment, "--transition-comment", comment],
		{ deadline_s: 30, max_output_bytes: 64 * 1024 });
	if (result.rc !== 0) throw new Error(`br close ${beadId} exited ${result.rc}: ${textOf(result.stderr).slice(0, 300)}`);
}

async function vbNotice(message: string): Promise<void> {
	const channel = process.env.OMP_KIT_MAIN_RED_CHANNEL ?? "ops";
	const result = await run(["vb", "post", channel, message], { deadline_s: 10, max_output_bytes: 64 * 1024 });
	if (result.rc !== 0) throw new Error(`vb post exited ${result.rc}: ${textOf(result.stderr).slice(0, 200)}`);
}

function newestMainSha(entry: CiCacheFile["repos"][string]): string | null {
	const rows = entry.runs
		.filter((row) => row.branch === "main")
		.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
	return rows[0]?.sha ?? null;
}

export interface CiPollerServiceResponse {
	code: number;
	data: Record<string, unknown>;
	errors?: { code: string; message: string; remediation: string }[];
	verification: "UNVERIFIED";
}

/**
 * The ci-poller service body for 1c, owned by this module: poll, cache
 * write, generic dispatch hook, then the red/stall tick. The lock releases
 * on every path; body failures report in data, never fatal to the write.
 */
export async function runCiPollerServiceJob(
	home: string,
	jobName: string,
	release: () => void,
	dispatch: (job: string) => Promise<unknown>,
): Promise<CiPollerServiceResponse> {
	const stateDir = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	const cachePath = join(stateDir, "omp-kit", CACHE_NAME);
	const cache: CiCacheFile = readCacheFile(cachePath) ?? { version: 1, repos: {} };
	const pollResult = await pollRepos({ fetch: async (url, headers) => {
		const response = await fetch(url, { headers });
		const out: Record<string, string> = {};
		response.headers.forEach((value, key) => { out[key] = value; });
		return { status: response.status, headers: out, json: () => response.json() as Promise<unknown> };
	} }, cache, defaultTrackedRepos());
	try {
		mkdirSync(join(stateDir, "omp-kit"), { recursive: true, mode: 0o700 });
		writeFileSync(cachePath, `${JSON.stringify(cache)}\n`, { mode: 0o600 });
	} catch {
		release();
		return { code: 3, data: { overall: "UNAVAILABLE", job: jobName },
			errors: [{ code: "RECEIPT_UNAVAILABLE", message: "CI cache could not be written to the private state root",
				remediation: "Repair the state root; no runs were recorded." }], verification: "UNVERIFIED" };
	}
	const dispatched = await dispatch(jobName);
	let mainRed: { opened: string[]; closed: string[]; repos: Record<string, unknown> } | null = null;
	let mainRedError: string | null = null;
	try {
		const body = await runCiPollerMainRedBody(home, cache);
		mainRed = { ...body, repos: body.repos as Record<string, unknown> };
		if (body.damaged !== undefined) mainRedError = body.damaged;
	} catch (error) {
		mainRedError = error instanceof Error ? error.message : String(error);
	}
	release();
	return { code: 0, data: { overall: "OK", job: jobName, ...pollResult, mainRed, mainRedError, ...(dispatched.dispatched ? dispatched.detail : {}), dispatched }, verification: "UNVERIFIED" };
}

/** Exact gate-list ownership: a sibling repository whose path is a prefix must not match. */
export function isWatchedGatePath(gatePath: string, repoPath: string | null): boolean {
	return repoPath !== null && join(repoPath, ".github", "main-gate-checks.json") === gatePath;
}

/**
 * The ci-poller service body for 1c: gate discovery, paged check-runs +
 * statuses reads, the check-red + stall ticks, and durable state persist.
 * The cache write precedes this call; a body failure is thrown to the
 * caller (recorded in data) and the state persist still happens first.
 */
export async function runCiPollerMainRedBody(
	home: string,
	cache: CiCacheFile,
	nowMs: number = Date.now(),
): Promise<{ opened: string[]; closed: string[]; repos: Record<string, { checkRuns: number; statuses: number; pagesRead: number; cursor: string | null }>; damaged?: string }> {
	const empty: Record<string, { checkRuns: number; statuses: number; pagesRead: number; cursor: string | null }> = {};
	const stateDir = process.env.XDG_STATE_HOME ?? join(home, ".local", "state");
	const kitDir = join(stateDir, "omp-kit");
	const statePath = join(kitDir, MAIN_RED_STATE_NAME);
	let state = readMainRedState(statePath) ?? emptyMainRedState();
	let damaged: string | undefined;
	let canPersist = true;
	if (existsSync(statePath) && readMainRedState(statePath) === null) {
		const aside = `${statePath}.damaged-${Date.now()}`;
		try {
			renameSync(statePath, aside);
			damaged = `MAIN_RED_STATE_DAMAGED: moved unreadable state to ${aside}`;
		} catch {
			damaged = "MAIN_RED_STATE_DAMAGED: unreadable state could not be moved aside; refusing to overwrite it";
			canPersist = false;
		}
		state = emptyMainRedState();
	}
	const tips: TrackedMainTip[] = [];
	const repoPaths: (string | null)[] = [];
	for (const [name, entry] of Object.entries(cache.repos)) {
		if (!name.includes("/")) continue;
		tips.push({ repo: name, path: entry.path ?? null, mainSha: newestMainSha(entry) });
		repoPaths.push(entry.path ?? null);
	}
	const gatePath = findGateListFile(repoPaths, process.cwd());
	const repoRoot = gatePath === null ? process.cwd() : join(gatePath, "..", "..");
	const activeTips = gatePath === null ? [] : tips.filter((tip) => isWatchedGatePath(gatePath, tip.path));
	const gate = gatePath === null ? null : readGateListFile(gatePath);
	try {
		if (gate === null || activeTips.length === 0) return { opened: [], closed: [], repos: empty };
		const token = await ciToken();
		const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
		if (token !== null) headers.Authorization = `Bearer ${token}`;
		const workflowRunNameFor = (repo: string, sha: string): string | null => {
			const entry = cache.repos[repo];
			if (entry === undefined) return null;
			const rows = entry.runs
				.filter((row) => row.sha.toLowerCase() === sha.toLowerCase())
				.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
			return rows[0]?.name ?? null;
		};
		const body = await runCiPollerMainRed(state, gate, activeTips, workflowRunNameFor, {
			fetch: async (url, fetchHeaders) => {
				const response = await fetch(url, { headers: fetchHeaders });
				const out: Record<string, string> = {};
				response.headers.forEach((value, key) => { out[key] = value; });
				return { status: response.status, headers: out, json: () => response.json() as Promise<unknown> };
			},
			authHeaders: () => headers,
			trailerOwner: (repoPath, sha) => gitTrailerOwner(repoPath, sha),
			findOpenBead: (checkName) => brFindOpenMainRed(repoRoot, checkName),
			openBead: (input) => brOpenBead(repoRoot, input),
			closeBead: (beadId, comment) => brCloseBead(repoRoot, beadId, comment),
			notice: vbNotice,
		}, nowMs);
		return damaged === undefined ? body : { ...body, damaged };
	} finally {
		if (canPersist) {
			mkdirSync(kitDir, { recursive: true, mode: 0o700 });
			writeFileSync(statePath, `${JSON.stringify(state)}\n`, { mode: 0o600 });
		}
	}
}

/**
 * GRAPHHYGIENE1 (ompkit-o9i8g6.1): a graph hygiene report and one repair pass so bv ranks real work.
 *
 * WHY: of 698 open beads filed in 7 days only 218 had a dependency edge and 148 were assigned but unclaimed,
 * so bv's top pick was wrong for 2 of 3 goals on 2026-12-18.
 *
 * WHAT: `omp-kit graph hygiene --repo PATH --json` reports per goal label the open beads with no dependency edge
 * and no plan: label (loose), the beads assigned but not in_progress with no live reservation and no commit in
 * the last 24 hours (stale), and bv's top pick per goal with whether it is claimable. `--repair --yes` releases
 * only the stale assignments, naming the prior assignee in a comment, and never touches in_progress, reserved or
 * committed beads (the stale list is the only input, and it is recomputed immediately before the repair).
 *
 * NO-CLAIM: this command does not add edges and does not decide which plan a loose bead belongs to.
 */
import { join, resolve } from "node:path";
import { run } from "./kitlib/run.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

const MAX_OUTPUT = 64 << 20;
const GOAL_LABEL = /^goal:(.+)$/;
const COMMIT_WINDOW_HOURS = 24;

export interface HygieneCallResult {
	rc: number | null;
	stdout: Uint8Array;
	stderr: Uint8Array;
	timed_out?: boolean;
	truncated?: boolean;
}
export type HygieneCall = (argv: readonly string[]) => Promise<HygieneCallResult>;

export interface HygieneHold { holder: string; path: string; until: number }
export interface HygieneIssue {
	id: string;
	status: string;
	labels: string[];
	assignee: string | null;
	dependency_count: number;
	dependent_count: number;
}
export interface HygienePick { id: string; status: string; claimable: boolean }
export interface GoalHygiene {
	goal: string;
	open: number;
	loose: string[];
	stale: { id: string; assignee: string }[];
	pick: HygienePick | null;
}
export interface HygieneReport {
	repo: string;
	generated_at: string;
	goals: GoalHygiene[];
	summary: { goals: number; loose: number; stale: number; unclaimable_picks: number };
	warnings: string[];
}

function decode(bytes: Uint8Array): string {
	return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return null;
	}
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

function issuesOf(parsed: unknown): HygieneIssue[] {
	const root = asRecord(parsed);
	const rows = asArray(root?.issues ?? parsed);
	const issues: HygieneIssue[] = [];
	for (const row of rows) {
		const r = asRecord(row);
		if (r === null || typeof r.id !== "string" || typeof r.status !== "string") continue;
		issues.push({
			id: r.id,
			status: r.status,
			labels: asArray(r.labels).filter((label): label is string => typeof label === "string"),
			assignee: typeof r.assignee === "string" && r.assignee !== "" ? r.assignee : null,
			dependency_count: typeof r.dependency_count === "number" ? r.dependency_count : 0,
			dependent_count: typeof r.dependent_count === "number" ? r.dependent_count : 0,
		});
	}
	return issues;
}

function holdsOf(parsed: unknown): HygieneHold[] | null {
	const root = asRecord(parsed);
	if (root === null || root.ok !== true) return null;
	const data = asRecord(root.data);
	const holes = asArray(data?.holds ?? root.holds);
	const holds: HygieneHold[] = [];
	for (const row of holes) {
		const r = asRecord(row);
		if (r === null || typeof r.holder !== "string") continue;
		holds.push({ holder: r.holder, path: typeof r.path === "string" ? r.path : "", until: typeof r.until === "number" ? r.until : 0 });
	}
	return holds;
}

function picksOf(parsed: unknown): { id: string; status: string; labels: string[] }[] {
	const root = asRecord(parsed);
	const triage = asRecord(root?.triage) ?? root;
	const rows = asArray(triage?.recommendations);
	const picks: { id: string; status: string; labels: string[] }[] = [];
	for (const row of rows) {
		const r = asRecord(row);
		if (r === null || typeof r.id !== "string") continue;
		picks.push({
			id: r.id,
			status: typeof r.status === "string" ? r.status : "unknown",
			labels: asArray(r.labels).filter((label): label is string => typeof label === "string"),
		});
	}
	return picks;
}

/** A live exclusive hold whose holder matches the assignee (case- and space-insensitive, the guard's rule). */
export function holdsFor(holds: readonly HygieneHold[], assignee: string, nowMs: number): boolean {
	const key = assignee.trim().toLowerCase();
	return holds.some((hold) => hold.until > nowMs && hold.holder.trim().toLowerCase() === key);
}

/** Loose: open, no dependency edge in either direction, and not already owned by a plan. */
export function isLoose(issue: HygieneIssue): boolean {
	return issue.dependency_count === 0 && issue.dependent_count === 0 && !issue.labels.some((label) => label.startsWith("plan:"));
}

export function goalLabelsOf(issues: readonly HygieneIssue[]): string[] {
	const goals = new Set<string>();
	for (const issue of issues) for (const label of issue.labels) {
		const match = GOAL_LABEL.exec(label);
		if (match !== null) goals.add(match[1]);
	}
	return [...goals].sort();
}

export async function buildReport(repo: string, call: HygieneCall, options: { nowMs?: number } = {}): Promise<HygieneReport> {
	const nowMs = options.nowMs ?? Date.now();
	const warnings: string[] = [];
	const listed = await call(["br", "--db", join(repo, ".beads/beads.db"), "--no-auto-import", "--no-auto-flush", "list", "--status", "open", "--limit", "0", "--json"]);
	const issues = listed.rc === 0 ? issuesOf(parseJson(decode(listed.stdout))) : [];
	if (listed.rc !== 0) warnings.push(`br list failed (rc ${String(listed.rc)}); no beads were classified`);

	const holdsRead = await call(["omp-kit", "reservations", "--json"]);
	const holds = holdsRead.rc === 0 ? holdsOf(parseJson(decode(holdsRead.stdout))) : null;
	if (holds === null) warnings.push("reservations unavailable; no assignment is reported stale this run");

	const triageRead = await call(["bv", "--robot-triage", "--json"]);
	const picks = triageRead.rc === 0 ? picksOf(parseJson(decode(triageRead.stdout))) : [];
	if (triageRead.rc !== 0) warnings.push(`bv triage failed (rc ${String(triageRead.rc)}); no picks reported`);

	const committed = async (id: string): Promise<boolean> => {
		const log = await call(["git", "-C", repo, "log", `--since=${String(COMMIT_WINDOW_HOURS)} hours ago`, "--format=%H", "-n", "1", `--grep=Bead: ${id}`]);
		return log.rc === 0 && decode(log.stdout).trim() !== "";
	};

	const goals = goalLabelsOf(issues);
	const report: GoalHygiene[] = [];
	for (const goal of goals) {
		const members = issues.filter((issue) => issue.labels.includes(`goal:${goal}`));
		const loose = members.filter((issue) => issue.status === "open" && isLoose(issue)).map((issue) => issue.id);
		const stale: { id: string; assignee: string }[] = [];
		if (holds !== null) {
			for (const issue of members) {
				if (issue.assignee === null || issue.status === "in_progress") continue;
				if (holdsFor(holds, issue.assignee, nowMs)) continue;
				if (await committed(issue.id)) continue;
				stale.push({ id: issue.id, assignee: issue.assignee });
			}
		}
		const pickRow = picks.find((row) => row.labels.includes(`goal:${goal}`)) ?? null;
		const pick: HygienePick | null = pickRow === null ? null : { id: pickRow.id, status: pickRow.status, claimable: pickRow.status === "open" };
		report.push({
			goal,
			open: members.filter((issue) => issue.status === "open").length,
			loose,
			stale,
			pick,
		});
	}
	const looseTotal = report.reduce((total, goal) => total + goal.loose.length, 0);
	const staleTotal = report.reduce((total, goal) => total + goal.stale.length, 0);
	return {
		repo,
		generated_at: new Date(nowMs).toISOString(),
		goals: report,
		summary: {
			goals: report.length,
			loose: looseTotal,
			stale: staleTotal,
			unclaimable_picks: report.filter((goal) => goal.pick !== null && !goal.pick.claimable).length,
		},
		warnings,
	};
}

export interface RepairOutcome {
	released: { id: string; prior: string }[];
	failed: { id: string; reason: string }[];
}

/** Release only the report's stale assignments, naming the prior assignee and the evidence in a comment. */
export async function repairAssignments(report: HygieneReport, call: HygieneCall, actor: string): Promise<RepairOutcome> {
	const outcome: RepairOutcome = { released: [], failed: [] };
	for (const goal of report.goals) {
		for (const stale of goal.stale) {
			const released = await call(["br", "--actor", actor, "update", stale.id, "--assignee", ""]);
			if (released.rc !== 0) {
				outcome.failed.push({ id: stale.id, reason: `br update exited ${String(released.rc)}: ${decode(released.stderr).trim().slice(0, 200)}` });
				continue;
			}
			await call(["br", "--actor", actor, "comments", "add", stale.id,
				`graph hygiene released a stale assignment held by ${stale.assignee}: no live reservation and no commit in the last ${String(COMMIT_WINDOW_HOURS)} hours (omp-kit graph hygiene --repo ${report.repo}; goal ${goal.goal}).`]);
			outcome.released.push({ id: stale.id, prior: stale.assignee });
		}
	}
	return outcome;
}

function liveCall(repo: string): HygieneCall {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	for (const key of ["BEADS_DB", "BD_DB", "BD_DATABASE", "BEADS_JSONL", "BEADS_CACHE_DIR"]) delete env[key];
	return (argv) => run(argv, { cwd: repo, env, deadline_s: 60, max_output_bytes: MAX_OUTPUT });
}

function refusal(code: CliResult["code"], name: string, message: string, remediation: string): CliResult {
	return { code, data: { overall: "NOT_RUN" }, errors: [{ code: name, message, remediation }], verification: "NOT_RUN" };
}

export async function graphHygieneCommand(request: ParsedCommand): Promise<CliResult> {
	const repoFlag = request.flags.get("--repo");
	const repo = resolve(typeof repoFlag === "string" ? repoFlag : process.cwd());
	const repair = request.flags.get("--repair") !== undefined;
	const yes = request.flags.get("--yes") !== undefined;
	const actorFlag = request.flags.get("--actor");
	const actor = typeof actorFlag === "string" ? actorFlag : (process.env.AGENT_NAME ?? "").trim();
	if (repair && !yes) {
		return refusal(2, "REPAIR_NEEDS_YES", "--repair releases assignments and needs --yes", "Re-run with `--repair --yes`; nothing was changed.");
	}
	if (repair && actor === "") {
		return refusal(2, "ACTOR_REQUIRED", "--repair needs a named actor to release and comment", "Set AGENT_NAME or pass --actor NAME; nothing was changed.");
	}
	const report = await buildReport(repo, liveCall(repo));
	const repairOutcome = repair ? await repairAssignments(report, liveCall(repo), actor) : null;
	if (repairOutcome !== null && repairOutcome.failed.length > 0) {
		return {
			code: 1,
			data: { overall: "PARTIAL", ...report, repair: repairOutcome },
			errors: repairOutcome.failed.map((row) => ({ code: "RELEASE_FAILED", message: `${row.id}: ${row.reason}`, remediation: "Inspect the tracker and retry; only the failed ids remain assigned." })),
			verification: "PERFORMED",
		};
	}
	return { code: 0, data: { overall: "OK", ...report, ...(repairOutcome === null ? {} : { repair: repairOutcome }) }, verification: "PERFORMED" };
}

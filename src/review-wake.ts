/** PRREVIEWWAKE1 (ompkit-review-wake-ydmoff): wake the recorded reviewer of a green PR, escalate after 10 minutes, and expose waiting reviews to next. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runSync } from "./kitlib/run.ts";
import { liveSeatList, type LiveSeat } from "./live-seat.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { action, type Action } from "./next-stage.ts";

export const REVIEW_WAKE_ESCALATION_MS = 10 * 60 * 1000;
export interface WakeCheck { name?: string; status?: string; conclusion?: string | null; state?: string }
export interface OpenPullRequest { number: number; head: string; title?: string; body?: string; url?: string | null; checks?: WakeCheck[] }
export interface ReviewWakeEntry {
	pr: number; head: string; bead: string; reviewer: string; taskId: string | null; wokeAt: number;
	escalatedTo?: string; escalatedAt?: number; answeredAt?: number;
}
export interface ReviewWakeState { version: 1; wakes: Record<string, ReviewWakeEntry> }
export interface ReviewWakeInput { pr: OpenPullRequest; bead: string; reviewer: string; text: string; key: string }
export interface ReviewWakeDeps {
	now: () => number;
	listPrs: () => OpenPullRequest[] | null;
	liveSeats: () => LiveSeat[];
	createWake: (input: ReviewWakeInput) => { ok: boolean; taskId: string | null; error?: string };
	taskState: (taskId: string) => string;
	readState: () => ReviewWakeState;
	writeState: (state: ReviewWakeState) => void;
}
export interface ReviewWakeSweep { created: number[]; escalated: Array<{ pr: number; to: string }>; skipped: string[]; errors: string[] }
export interface ReviewMetadata { bead: string | null; reviewer: string | null }

export function emptyReviewWakeState(): ReviewWakeState {
	return { version: 1, wakes: {} };
}

export function parseReviewMetadata(body: string | undefined): ReviewMetadata {
	const out: ReviewMetadata = { bead: null, reviewer: null };
	for (const raw of (body ?? "").split("\n")) {
		const line = raw.trim();
		const bead = /^Bead:\s*(\S+)\s*$/.exec(line);
		if (bead && bead[1] !== undefined) out.bead = bead[1];
		const reviewer = /^Reviewer:\s*(.+?)\s*$/.exec(line);
		if (reviewer && reviewer[1] !== undefined) {
			const name = reviewer[1].trim().split(/[;,]/)[0]?.replace(/\s+for\s+.*$/i, "").trim() ?? "";
			if (name !== "" && name.toLowerCase() !== "none recorded") out.reviewer = name;
		}
	}
	return out;
}

const FAILED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE", "ERROR"]);
const PASSED = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

/** Green or nearly green: at least one settled check, no failure, and at most two still pending. */
export function checksReadyOrNearly(checks: readonly WakeCheck[] | undefined): boolean {
	if (!checks || checks.length === 0) return false;
	let passed = 0;
	let pending = 0;
	for (const check of checks) {
		const conclusion = String(check.conclusion ?? check.state ?? "").toUpperCase();
		if (FAILED.has(conclusion)) return false;
		if (PASSED.has(conclusion)) passed += 1;
		else if (conclusion === "PENDING" || conclusion === "IN_PROGRESS" || conclusion === "QUEUED" || conclusion === "EXPECTED" || conclusion === "") pending += 1;
	}
	return passed > 0 && pending <= 2;
}

function wakeText(pr: OpenPullRequest, bead: string, reviewer: string, escalationFrom?: string): string {
	return [
		`Review pull request #${pr.number}${pr.url ? ` ${pr.url}` : ""} for ${bead} at head ${pr.head}.`,
		...escalationFrom ? [`Escalated: ${escalationFrom} did not answer within 10 minutes.`] : [],
		`PR: ${pr.number}`,
		`Bead: ${bead}`,
		`Reviewer: ${reviewer}`,
		`Head: ${pr.head}`,
		"Claim this task while reviewing, then post the review decision for this exact head.",
	].join("\n");
}

export function sweepReviewWakes(deps: ReviewWakeDeps): ReviewWakeSweep {
	const result: ReviewWakeSweep = { created: [], escalated: [], skipped: [], errors: [] };
	const prs = deps.listPrs();
	if (prs === null) { result.errors.push("open PR list unavailable"); return result; }
	const state = deps.readState();
	const now = deps.now();
	const live = deps.liveSeats();
	const liveByLower = new Map(live.map(seat => [seat.name.toLowerCase(), seat]));
	let dirty = false;
	for (const pr of prs) {
		const meta = parseReviewMetadata(pr.body);
		if (meta.bead === null || meta.reviewer === null) continue;
		if (!checksReadyOrNearly(pr.checks)) continue;
		const key = `${pr.number}:${pr.head}`;
		const entry = state.wakes[key];
		if (!entry) {
			const reviewerSeat = liveByLower.get(meta.reviewer.toLowerCase());
			if (!reviewerSeat) { result.skipped.push(`#${pr.number}: recorded reviewer ${meta.reviewer} has no live seat`); continue; }
			const wake = deps.createWake({ pr, bead: meta.bead, reviewer: reviewerSeat.name, text: wakeText(pr, meta.bead, reviewerSeat.name), key: `review-wake-${pr.number}-${pr.head.slice(0, 12)}-${reviewerSeat.name.toLowerCase()}` });
			if (!wake.ok) { result.errors.push(`#${pr.number}: ${wake.error ?? "wake refused"}`); continue; }
			state.wakes[key] = { pr: pr.number, head: pr.head, bead: meta.bead, reviewer: reviewerSeat.name, taskId: wake.taskId, wokeAt: now };
			dirty = true;
			result.created.push(pr.number);
			continue;
		}
		if (entry.escalatedTo || now - entry.wokeAt < REVIEW_WAKE_ESCALATION_MS) continue;
		const taskState = entry.taskId ? deps.taskState(entry.taskId).toLowerCase() : "unknown";
		if (taskState === "claimed" || taskState === "completed") { if (entry.answeredAt === undefined) { entry.answeredAt = now; dirty = true; } continue; }
		const nextSeat = live.find(seat => seat.name.toLowerCase() !== entry.reviewer.toLowerCase());
		if (!nextSeat) { result.skipped.push(`#${pr.number}: no second live seat for escalation`); continue; }
		const wake = deps.createWake({ pr, bead: entry.bead, reviewer: nextSeat.name, text: wakeText(pr, entry.bead, nextSeat.name, entry.reviewer), key: `review-wake-${pr.number}-${pr.head.slice(0, 12)}-${nextSeat.name.toLowerCase()}-escalate` });
		if (!wake.ok) { result.errors.push(`#${pr.number}: escalation refused: ${wake.error ?? "unknown"}`); continue; }
		entry.escalatedTo = nextSeat.name;
		entry.escalatedAt = now;
		dirty = true;
		result.escalated.push({ pr: pr.number, to: nextSeat.name });
	}
	if (dirty) deps.writeState(state);
	return result;
}

export function waitingReviewForSeat(state: ReviewWakeState, seat: string, now = Date.now()): ReviewWakeEntry | null {
	const wanted = seat.trim().toLowerCase();
	const rows = Object.values(state.wakes).sort((a, b) => a.wokeAt - b.wokeAt);
	for (const entry of rows) {
		const mine = entry.reviewer.toLowerCase() === wanted || entry.escalatedTo?.toLowerCase() === wanted;
		if (mine && entry.answeredAt === undefined) return entry;
	}
	return null;
}

export function reviewFirstAction(repo: string, seat: string | null, now = Date.now()): Action | null {
	if (!seat) return null;
	const entry = waitingReviewForSeat(readReviewWakeState(repo), seat, now);
	if (!entry) return null;
	return action("grade", `Review waiting pull request #${entry.pr} for ${entry.bead} at ${entry.head}`,
		`gh pr view ${entry.pr} --json body,headRefOid,statusCheckRollup,url`,
		`Post the review decision on PR #${entry.pr} for head ${entry.head}.`, ["seat"], entry.bead);
}

export function reviewWakeStatePath(repo: string, env: Record<string, string | undefined> = process.env): string {
	return env.OMP_KIT_REVIEW_WAKES?.trim() || join(repo, ".git", "omp-kit", "review-wakes.json");
}

export function readReviewWakeState(repo: string, env: Record<string, string | undefined> = process.env): ReviewWakeState {
	try {
		const parsed: unknown = JSON.parse(readFileSync(reviewWakeStatePath(repo, env), "utf8"));
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && (parsed as Record<string, unknown>).version === 1
			&& typeof (parsed as Record<string, unknown>).wakes === "object" && (parsed as Record<string, unknown>).wakes !== null) return parsed as ReviewWakeState;
	} catch { /* absent or unreadable means no recorded wakes yet */ }
	return emptyReviewWakeState();
}

export interface WaitingReviewRecord { pr: OpenPullRequest; bead: string; reviewer: string; taskId: string | null; now?: number }

export function recordWaitingReview(repo: string, input: WaitingReviewRecord, env: Record<string, string | undefined> = process.env): void {
	const state = readReviewWakeState(repo, env);
	const key = `${input.pr.number}:${input.pr.head}`;
	if (state.wakes[key]) return;
	state.wakes[key] = { pr: input.pr.number, head: input.pr.head, bead: input.bead, reviewer: input.reviewer, taskId: input.taskId, wokeAt: input.now ?? Date.now() };
	writeReviewWakeState(repo, state, env);
}

function writeReviewWakeState(repo: string, state: ReviewWakeState, env: Record<string, string | undefined> = process.env): void {
	const path = reviewWakeStatePath(repo, env);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

function gitTop(cwd: string): string | null {
	const top = runSync(["git", "-C", cwd, "rev-parse", "--show-toplevel"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	return top.rc === 0 ? new TextDecoder().decode(top.stdout).trim() : null;
}

function parseJsonText(text: string): unknown {
	try { return JSON.parse(text); } catch { return null; }
}

function taskIdFrom(value: unknown): string | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	for (const key of ["taskId", "id"]) {
		const v = record[key];
		if (typeof v === "string" && v !== "") return v;
		if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
	}
	for (const key of ["task", "message", "data"]) {
		const nested = taskIdFrom(record[key]);
		if (nested !== null) return nested;
	}
	return null;
}

export function realReviewWakeDeps(repo: string, env: Record<string, string | undefined> = process.env): ReviewWakeDeps {
	const channel = env.OMP_KIT_REVIEW_WAKE_CHANNEL?.trim() || "work";
	const boardBin = env.OMP_KIT_BOARD_CLI?.trim() || "vb";
	const run = (argv: string[]) => runSync(argv, { cwd: repo, deadline_s: 60, max_output_bytes: 8 * 1024 * 1024, env: { ...process.env, ...Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string")) as Record<string, string> } });
	const ghList = (): OpenPullRequest[] | null => {
		const listed = run([env.OMP_KIT_GH?.trim() || "gh", "pr", "list", "--state", "open", "--limit", "500", "--json", "number,title,headRefOid,body,url,statusCheckRollup"]);
		if (listed.rc !== 0) return null;
		const parsed = parseJsonText(new TextDecoder().decode(listed.stdout));
		if (!Array.isArray(parsed)) return null;
		const rows: OpenPullRequest[] = [];
		for (const raw of parsed) {
			if (typeof raw !== "object" || raw === null) continue;
			const record = raw as Record<string, unknown>;
			if (typeof record.number !== "number" || typeof record.headRefOid !== "string") continue;
			const checks = Array.isArray(record.statusCheckRollup) ? record.statusCheckRollup.flatMap((item) => {
				if (typeof item !== "object" || item === null) return [];
				const check = item as Record<string, unknown>;
				return [{ name: typeof check.name === "string" ? check.name : undefined, status: typeof check.status === "string" ? check.status : undefined, conclusion: typeof check.conclusion === "string" ? check.conclusion : null, state: typeof check.state === "string" ? check.state : undefined }];
			}) : undefined;
			rows.push({ number: record.number, head: record.headRefOid, title: typeof record.title === "string" ? record.title : undefined, body: typeof record.body === "string" ? record.body : undefined, url: typeof record.url === "string" ? record.url : null, checks });
		}
		return rows;
	};
	return {
		now: () => Date.now(),
		listPrs: ghList,
		liveSeats: () => liveSeatList({ env }),
		createWake: (input) => {
			const created = run([boardBin, "tasks", "create", channel, input.text, "--for", input.reviewer, "--label", "kind=review-wake", "--label", `pr=${input.pr.number}`, "--label", `bead=${input.bead}`, "--label", `head=${input.pr.head}`, "--idempotency-key", input.key, "--json"]);
			if (created.rc !== 0) return { ok: false, taskId: null, error: new TextDecoder().decode(created.stderr).trim().slice(0, 200) || `exit ${String(created.rc)}` };
			return { ok: true, taskId: taskIdFrom(parseJsonText(new TextDecoder().decode(created.stdout))) };
		},
		taskState: (taskId) => {
			const listed = run([boardBin, "tasks", "--state", "all", "--json", "--limit", "500"]);
			if (listed.rc !== 0) return "unknown";
			const parsed = parseJsonText(new TextDecoder().decode(listed.stdout));
			const tasks = typeof parsed === "object" && parsed !== null && Array.isArray((parsed as Record<string, unknown>).tasks) ? (parsed as Record<string, unknown>).tasks as unknown[] : [];
			for (const raw of tasks) {
				if (typeof raw !== "object" || raw === null) continue;
				const message = (raw as Record<string, unknown>).message;
				if (typeof message !== "object" || message === null) continue;
				const record = message as Record<string, unknown>;
				if (String(record.id) !== taskId) continue;
				const task = record.task;
				if (typeof task === "object" && task !== null && typeof (task as Record<string, unknown>).state === "string") return String((task as Record<string, unknown>).state);
			}
			return "unknown";
		},
		readState: () => readReviewWakeState(repo, env),
		writeState: (state) => writeReviewWakeState(repo, state, env),
	};
}

export async function prReviewWakeCommand(request: ParsedCommand): Promise<CliResult> {
	if (!request.flags.has("--apply")) return { code: 2, data: { overall: "REFUSED", error: "REVIEW_WAKE_APPLY_REQUIRED" }, errors: [{ code: "REVIEW_WAKE_APPLY_REQUIRED", message: "pr review-wake creates Board wake tasks and requires --apply", remediation: "Run omp-kit pr review-wake --apply --yes --json" }] };
	const repo = gitTop(process.cwd());
	if (repo === null) return { code: 2, data: { overall: "REFUSED", error: "NOT_A_REPOSITORY" }, errors: [{ code: "NOT_A_REPOSITORY", message: "not inside a git repository", remediation: "Run from the repository root." }] };
	const sweep = sweepReviewWakes(realReviewWakeDeps(repo));
	return { code: sweep.errors.length === 0 ? 0 : 1, data: { overall: sweep.errors.length === 0 ? "SWEPT" : "PARTIAL", ...sweep }, errors: [] };
}

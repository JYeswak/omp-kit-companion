/**
 * flywheel-score.ts — FLY2 (ompkit-8m75): seven fleet-practice grades from git and the tracker.
 *
 * Each metric carries its definition, value, threshold and letter grade so the
 * coordinator grades practices with numbers, not opinion. Thresholds are the
 * kit default (A>=90 B>=75 C>=60 D>=40 F<40, direction-aware); the bead owns them.
 * Data: `git log` subjects on main plus `br list/audit/comments/search --json`
 * against the tracker's beads.db. Proxies are named as proxies in `detail`.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { ensureStateRootDir } from "./state-root.ts";
import { join } from "node:path";
import { runSync } from "./kitlib/run.ts";

export type Grade = "A" | "B" | "C" | "D" | "F" | "N/A";

export interface FlywheelMetric {
	metric: string;
	value: number;
	display: string;
	threshold: string;
	grade: Grade;
	detail: string;
}

export interface FlywheelInput {
	repo: string;
	beadsDb: string;
	windowCommits?: number;
	windowDays?: number;
	now?: number;
	/** Budget for the per-issue br calls (default 60000). Past it no further call is issued and the metrics that needed them read UNKNOWN. */
	deadlineMs?: number;
	/** Deadline clock (default Date.now); `now` stays the window anchor. */
	clock?: () => number;
	/** Directory for the result cache, one `<key>.json` per key. Absent means no cache. */
	cacheDir?: string;
	/** How long a cached result stays valid against `now` (default 900000). */
	cacheTtlMs?: number;
	/** HEAD of `repo` for the cache key (default: one bounded `git rev-parse HEAD`). Never costs a RunFn call. */
	head?: (repo: string) => string;
	/** Tracker identity for the cache key (default: size and mtime of beadsDb and its -wal). A new bead changes it. */
	trackerFingerprint?: (beadsDb: string) => string;
}

export type RunFn = (cmd: string[], env?: Record<string, string>) => { code: number | null; stdout: string; stderr?: string };

// Bead ids carry an optional dotted numeric suffix (rz5.113); without the
// suffix group the matcher truncates them and nothing dotted ever links
// (FLY2-1: linkage read 1/50 with the fleet on dotted ids).
const BEAD_ID = /\bompkit-[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[0-9]+)?\b/g;
// Bare release suffix (rz5.113): resolves against known tracker ids only.
// Word-bounded alphanumerics around a single dot run; linear, no nesting.
const BARE_ID = /\brz[0-9]+\.[0-9]+\b/g;
const DAY_MS = 86_400_000;

export function letterGrade(pct: number): Grade {
	if (pct >= 90) return "A";
	if (pct >= 75) return "B";
	if (pct >= 60) return "C";
	if (pct >= 40) return "D";
	return "F";
}

interface Issue {
	id: string;
	status: string;
	assignee?: string | null;
	created_at?: string;
	updated_at?: string;
	acceptance_items?: { checked?: boolean }[];
}

interface AuditEvent {
	event_type: string;
	actor?: string;
	timestamp?: string;
	old_value?: string;
	new_value?: string;
}

function parseJson(stdout: string): unknown {
	try {
		return JSON.parse(stdout);
	} catch {
		return null;
	}
}

function issuesOf(payload: unknown): Issue[] {
	// Boundary: br list --json prints {issues: Issue[]} (or a bare array in older builds).
	if (Array.isArray(payload)) return payload as Issue[];
	if (typeof payload === "object" && payload !== null && "issues" in payload) {
		const issues: unknown = payload.issues;
		if (Array.isArray(issues)) return issues as Issue[];
	}
	return [];
}

function eventsOf(payload: unknown): AuditEvent[] {
	// Boundary: br audit log --json prints {events: AuditEvent[]}.
	if (typeof payload === "object" && payload !== null && "events" in payload) {
		const events: unknown = payload.events;
		if (Array.isArray(events)) return events as AuditEvent[];
	}
	return [];
}

function openBoxes(issue: Issue): number {
	return (issue.acceptance_items ?? []).filter(item => !item.checked).length;
}

function realIds(text: string, known: Record<string, true>): string[] {
	const found: Record<string, true> = {};
	for (const match of text.match(BEAD_ID) ?? []) if (known[match]) found[match] = true;
	// Bare rz5.NNN resolves like the COMMIT1 hook: to exactly one existing
	// tracker id. Unknown or ambiguous suffixes never link.
	for (const bare of text.match(BARE_ID) ?? []) {
		if (known[bare]) { found[bare] = true; continue; }
		const candidates = Object.keys(known).filter(id => id.endsWith("-" + bare));
		if (candidates.length === 1) found[candidates[0]!] = true;
	}
	return Object.keys(found);
}

/** M1a: share of in-progress beads with at most 5 open boxes. */
export function metricBeadSize(issues: Issue[]): FlywheelMetric {
	const active = issues.filter(issue => issue.status === "in_progress");
	if (!active.length) return na("bead-size", "0 in-progress beads", "no in-progress beads in tracker");
	const small = active.filter(issue => openBoxes(issue) <= 5).length;
	const pct = (small / active.length) * 100;
	return { metric: "bead-size", value: pct, display: `${small}/${active.length} in-progress beads with <=5 open boxes`,
		threshold: "A>=90", grade: letterGrade(pct), detail: "" };
}

/** M1b: share of window commits naming a real bead id. */
export function metricCommitLinkage(subjects: string[], known: Record<string, true>): FlywheelMetric {
	if (!subjects.length) return na("commit-linkage", "0/0 commits", "no git history in window (export or quiet repo)");
	const linked = subjects.filter(subject => realIds(subject, known).length > 0).length;
	const pct = (linked / subjects.length) * 100;
	return { metric: "commit-linkage", value: pct, display: `${linked}/${subjects.length} commits name a real bead id`,
		threshold: "A>=90", grade: letterGrade(pct), detail: "" };
}

export interface ClaimTally { self: number; dispatched: number }

/** M2: claims whose actor is the new assignee (bv self-pick) vs another actor (dispatch). */
export function metricSelfPick(tally: ClaimTally): FlywheelMetric {
	const total = tally.self + tally.dispatched;
	if (!total) return na("self-pick", "0/0 claims", "no claims in window");
	const pct = (tally.self / total) * 100;
	return { metric: "self-pick", value: pct, display: `${tally.self}/${total} claims self-picked via bv`,
		threshold: "A>=90", grade: letterGrade(pct), detail: "" };
}

/** Empty sample: no denominator, no grade. An unmeasured practice must never read A. */
function na(metric: string, display: string, reason: string): FlywheelMetric {
	return { metric, value: NaN, display: `${display} — n/a (${reason})`, threshold: "A>=90", grade: "N/A", detail: reason };
}
export function tallyClaims(allEvents: AuditEvent[][], since: number): ClaimTally {
	const tally: ClaimTally = { self: 0, dispatched: 0 };
	for (const events of allEvents) for (const event of events) {
		if (event.event_type !== "assignee_changed" || !event.new_value) continue;
		if (!event.timestamp || Date.parse(event.timestamp) < since) continue;
		if (event.actor === event.new_value) tally.self++;
		else tally.dispatched++;
	}
	return tally;
}

/** M3: share of non-merge window commits naming exactly one real bead id (focused landings). */
export function metricLandingHygiene(subjects: { subject: string; merge: boolean }[], known: Record<string, true>): FlywheelMetric {
	const eligible = subjects.filter(entry => !entry.merge);
	if (!eligible.length) return na("landing-hygiene", "0/0 non-merge commits", "no git history in window (export or quiet repo)");
	const focused = eligible.filter(entry => realIds(entry.subject, known).length === 1).length;
	const pct = (focused / eligible.length) * 100;
	return { metric: "landing-hygiene", value: pct, display: `${focused}/${eligible.length} non-merge commits name exactly one bead`,
		threshold: "A>=90", grade: letterGrade(pct), detail: "" };
}

/** M3 incidents: shared-index incident hits in the tracker (graded separately: A iff zero). */
export function metricIndexIncidents(hits: number): FlywheelMetric {
	return { metric: "index-incidents", value: hits, display: `${hits} shared-index incidents in window`,
		threshold: "A iff 0", grade: hits === 0 ? "A" : "F", detail: "keyword search over issue text; see detail" };
}

/** M4: closes vs starts per day in window, plus max age in review. Grade is the weaker half. */
export function metricCloseFlow(closes: number, starts: number, maxInReviewH: number | null): FlywheelMetric {
	if (!closes && !starts) return na("close-flow", "0 closes vs 0 starts", "no tracker movement in window");
	const ratio = starts > 0 ? closes / starts : 2;
	const ratioGrade = ratio >= 1 ? "A" : ratio >= 0.75 ? "B" : ratio >= 0.5 ? "C" : ratio >= 0.25 ? "D" : "F";
	const ageGrade = maxInReviewH === null ? "A" : maxInReviewH <= 2 ? "A" : maxInReviewH <= 24 ? "C" : "F";
	const order: Grade[] = ["A", "B", "C", "D", "F"];
	const grade = order[Math.max(order.indexOf(ratioGrade as Grade), order.indexOf(ageGrade as Grade))];
	return { metric: "close-flow", value: ratio, display: `${closes} closes vs ${starts} starts/day-window; max in_review ${maxInReviewH === null ? "n/a" : maxInReviewH.toFixed(1) + "h"}`,
		threshold: "A iff closes>=starts and max in_review<=2h", grade, detail: `ratio grade ${ratioGrade}, age grade ${ageGrade}` };
}

/**
 * M5: freshness proxy for worker idleness. True worker-minutes-idle needs fleet
 * telemetry the tracker does not record; this counts in-progress beads idle
 * past 24h while other beads sit ready, which is the hoarding shape of the
 * same failure. Documented proxy, not the thing itself.
 */
export function metricFreshness(stale: number, active: number): FlywheelMetric {
	if (!active) return na("freshness", "0 in-progress beads", "no in-progress beads in tracker");
	const pct = ((active - stale) / active) * 100;
	return { metric: "freshness", value: pct, display: `${active - stale}/${active} in-progress beads touched in 24h`,
		threshold: "A>=90", grade: letterGrade(pct), detail: "proxy: updated_at freshness while ready is non-empty" };
}

/** M6: share of window closes with a VERDICT comment from the closer near close time. */
export function metricVerdictCloses(withVerdict: number, closes: number): FlywheelMetric {
	if (!closes) return na("verdict-closes", "0 closes", "no closes in window");
	const pct = (withVerdict / closes) * 100;
 	return { metric: "verdict-closes", value: pct, display: `${withVerdict}/${closes} closes carry a closer VERDICT comment`,
 		threshold: "A>=90", grade: letterGrade(pct), detail: "proxy: VERDICT token in a comment within 24h before close; limit: counts a VERDICT from anyone, not just the closer" };
}

/** M7: share of window closes with a lesson line or an explicit none. */
export function metricLessons(withLesson: number, closes: number): FlywheelMetric {
	if (!closes) return na("lessons", "0 closes", "no closes in window");
	const pct = (withLesson / closes) * 100;
	return { metric: "lessons", value: pct, display: `${withLesson}/${closes} closes cite a lesson or explicit none`,
		threshold: "A>=90", grade: letterGrade(pct), detail: "proxy: /^lesson\\b/i line or /^none\\.?$/i line in a closer comment" };
}

const DEFAULT_DEADLINE_MS = 60_000;
const DEFAULT_CACHE_TTL_MS = 900_000;

/** A metric the deadline left unscored: never a grade, never A. */
function unknown(metric: string, detail: string): FlywheelMetric {
	return { metric, value: NaN, display: "UNKNOWN", threshold: "A>=90", grade: "N/A", detail };
}

function defaultHead(repo: string): string {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && key !== "GIT_DIR" && key !== "GIT_WORK_TREE") env[key] = value;
	}
	const result = runSync(["git", "-C", repo, "rev-parse", "HEAD"], { deadline_s: 10, env });
	return result.rc === 0 ? new TextDecoder().decode(result.stdout).trim() : "no-head";
}

function statSignature(path: string): string {
	try {
		const stat = statSync(path);
		return `${stat.size}:${stat.mtimeMs}`;
	} catch {
		return "absent";
	}
}

function defaultTrackerFingerprint(beadsDb: string): string {
	return `${statSignature(beadsDb)}|${statSignature(`${beadsDb}-wal`)}`;
}

interface CacheEntry { key: string; at: number; metrics: FlywheelMetric[] }

/** JSON turns NaN into null; restore it so a cached n/a metric equals the computed one. */
function restoreMetric(metric: FlywheelMetric): FlywheelMetric {
	return { ...metric, value: typeof metric.value === "number" ? metric.value : NaN };
}

function readCache(file: string, key: string, now: number, ttlMs: number): FlywheelMetric[] | null {
	let entry: CacheEntry;
	try {
		entry = JSON.parse(readFileSync(file, "utf8")) as CacheEntry;
	} catch {
		return null;
	}
	if (entry.key !== key || typeof entry.at !== "number" || !Array.isArray(entry.metrics)) return null;
	const age = now - entry.at;
	return age >= 0 && age <= ttlMs ? entry.metrics.map(restoreMetric) : null;
}

function writeCache(dir: string, file: string, entry: CacheEntry): void {
	try {
		// STATEUMASK1: the shared creator births the cache dir 0700 under any umask.
		ensureStateRootDir(dir, { keepExisting: true });
		const tmp = `${file}.${randomUUID()}.tmp`;
		writeFileSync(tmp, JSON.stringify(entry));
		renameSync(tmp, file);
	} catch {
		// The cache only saves time; an unwritable state dir must not fail the score.
	}
}

export interface CommentRow { author?: string; body?: string; text?: string; created_at?: string }

/**
 * Run the full seven-metric (plus incidents) computation against live git + tracker.
 * With `cacheDir` a result for the same repo, HEAD, tracker fingerprint and window is reused
 * for `cacheTtlMs` without a single RunFn call; a deadline-truncated result is never cached.
 */
export function scoreFlywheel(input: FlywheelInput, run: RunFn): FlywheelMetric[] {
	const now = input.now ?? Date.now();
	if (!input.cacheDir) return computeFlywheel(input, run, now).metrics;
	const identity = [
		realpathSync(input.repo), (input.head ?? defaultHead)(input.repo), (input.trackerFingerprint ?? defaultTrackerFingerprint)(input.beadsDb),
		input.beadsDb, input.windowCommits ?? 50, input.windowDays ?? 7,
	].join("\0");
	const key = createHash("sha256").update(identity).digest("hex");
	const file = join(input.cacheDir, `${key}.json`);
	const cached = readCache(file, key, now, input.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS);
	if (cached) return cached;
	const { metrics, truncated } = computeFlywheel(input, run, now);
	if (!truncated) writeCache(input.cacheDir, file, { key, at: now, metrics });
	return metrics;
}

function computeFlywheel(input: FlywheelInput, run: RunFn, now: number): { metrics: FlywheelMetric[]; truncated: boolean } {
	const windowCommits = input.windowCommits ?? 50;
	const windowDays = input.windowDays ?? 7;
	const since = now - windowDays * DAY_MS;
	const br = process.env.BR_BIN ?? "br";
	const db = ["--db", input.beadsDb];
	const deadlineMs = input.deadlineMs ?? DEFAULT_DEADLINE_MS;
	const clock = input.clock ?? Date.now;
	const startedAt = clock();

	const issues = issuesOf(parseJson(run([br, ...db, "list", "--status", "all", "--json"]).stdout));
	const known: Record<string, true> = {};
	for (const issue of issues) known[issue.id] = true;

	// Read git from --project no matter what the caller exported: GIT_DIR/GIT_WORK_TREE
	// would otherwise redirect the read (or empty it) away from input.repo.
	const gitEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && key !== "GIT_DIR" && key !== "GIT_WORK_TREE") gitEnv[key] = value;
	}
	const logOut = run(["git", "-C", input.repo, "log", "--format=%H%x01%s%x01%P", "-n", String(windowCommits)], gitEnv).stdout;
	const commits = logOut.split("\n").filter(line => line.length > 0).map(line => {
		const [, subject = "", parents = ""] = line.split("\x01");
		return { subject, merge: parents.trim().split(/\s+/).filter(Boolean).length > 1 };
	});
	const subjects = commits.map(entry => entry.subject);

	const recentIds = issues.filter(issue => issue.updated_at && Date.parse(issue.updated_at) >= since).map(issue => issue.id);
	const closes = issues.filter(issue => issue.status === "closed" && issue.updated_at && Date.parse(issue.updated_at) >= since);

	// The cost is the per-issue br calls (hundreds, sequential). Once the clock passes the deadline no
	// further one is issued; a synchronous RunFn that never returns cannot be interrupted from here.
	const plannedCalls = recentIds.length + closes.length;
	let issuedCalls = 0;
	let expired = false;
	const mayCall = (): boolean => {
		if (!expired && clock() - startedAt >= deadlineMs) expired = true;
		return !expired;
	};

	const allEvents: AuditEvent[][] = [];
	let auditsComplete = true;
	for (const id of recentIds) {
		if (!mayCall()) { auditsComplete = false; break; }
		allEvents.push(eventsOf(parseJson(run([br, ...db, "audit", "log", id, "--json"]).stdout)));
		issuedCalls++;
	}
	const tally = tallyClaims(allEvents, since);

	const searchHits = parseJson(run([br, ...db, "search", "shared-index OR shared index OR restore --staged", "--json"]).stdout);
	const incidentCount = issuesOf(searchHits).length;

	const starts = issues.filter(issue => issue.created_at && Date.parse(issue.created_at) >= since).length;
	const inReview = issues.filter(issue => issue.status === "in_review" && issue.updated_at);
	const maxInReviewH = inReview.length ? Math.max(...inReview.map(issue => (now - Date.parse(issue.updated_at ?? "")) / 3_600_000)) : null;

	let withVerdict = 0, withLesson = 0;
	let commentsComplete = true;
	for (const issue of closes) {
		if (!mayCall()) { commentsComplete = false; break; }
		const payload = parseJson(run([br, ...db, "comments", issue.id, "--json"]).stdout);
		issuedCalls++;
		const rows: CommentRow[] = Array.isArray(payload) ? payload.filter((row): row is CommentRow => typeof row === "object" && row !== null) : [];
		const closeTs = Date.parse(issue.updated_at ?? "");
		const near = rows.filter(row => row.created_at && Date.parse(row.created_at) >= closeTs - DAY_MS);
		if (near.some(row => (row.text ?? row.body ?? "").includes("VERDICT"))) withVerdict++;
		if (near.some(row => (row.text ?? row.body ?? "").split("\n").some(line => /^lesson\b/i.test(line.trim()) || /^none\.?$/i.test(line.trim())))) withLesson++;
	}

	const active = issues.filter(issue => issue.status === "in_progress");
	const ready = issues.filter(issue => issue.status === "open").length;
	const stale = ready > 0 ? active.filter(issue => !issue.updated_at || Date.parse(issue.updated_at) < now - DAY_MS).length : 0;

	const why = `deadline ${deadlineMs} reached after ${issuedCalls} of ${plannedCalls} calls`;
	return {
		truncated: !auditsComplete || !commentsComplete,
		metrics: [
			metricBeadSize(issues),
			metricCommitLinkage(subjects, known),
			auditsComplete ? metricSelfPick(tally) : unknown("self-pick", why),
			metricLandingHygiene(commits, known),
			metricIndexIncidents(incidentCount),
			metricCloseFlow(closes.length, starts, maxInReviewH),
			metricFreshness(stale, active.length),
			commentsComplete ? metricVerdictCloses(withVerdict, closes.length) : unknown("verdict-closes", why),
			commentsComplete ? metricLessons(withLesson, closes.length) : unknown("lessons", why),
		],
	};
}

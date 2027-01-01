// LANDSTATUS1 (ompkit-ra4v7, ompkit-5fj5b): a break-glass land (outside the pipeline) moves its bead to in_review and records one owner per transition; the pipeline's own land carries PIPELINE_LAND_ENV and is left alone.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { runSync as kitlibRunSync } from "./kitlib/run.ts";
import { previewText } from "../extensions/secret-output-guard.ts";
import { acceptanceTrackerDetail } from "./bead-acceptance-intake.ts";
import { LAND_TRAILER_SEPARATORS } from "./land-trailers.ts";

/** Set by the pipeline for its own land: that route is not break-glass and moves the tracker itself. */
export const PIPELINE_LAND_ENV = "OMP_KIT_PIPELINE_LAND";
const BREAK_GLASS_LEDGER = "break-glass.jsonl";
const TRACKER_DEADLINE_S = 30;
/** Statuses a bead passes through when the tracker policy has no direct edge to in_review from where it stands. */
const VIA_STATUSES: Record<string, string[]> = { open: ["in_progress"], blocked: ["in_progress"], deferred: ["open", "in_progress"] };

export type TrackerBeadResult =
	| { bead: string; outcome: "moved"; from: string; to: "in_review"; via: string[] }
	| { bead: string; outcome: "unchanged"; status: string }
	| { bead: string; outcome: "refused"; detail: string; reached: string | null };

export type BreakGlassRow = { bead: string; sha: string; actor: string; at: string; mode: "ovnfs" | "shared"; labels: string[] };

export type TrackerBeadRead = { ok: true; status: string; labels: string[] } | { ok: false; detail: string };

function trackerEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		// Same repository binding as land's gitEnvironment: inherited hook env must not redirect git.
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (value !== undefined) env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

function trackerGit(repo: string, args: string[], maxOutputBytes = 8 * 1024 * 1024): { code: number | null; out: string } {
	try {
		const run = kitlibRunSync(["git", "-c", LAND_TRAILER_SEPARATORS, ...args], { cwd: repo, env: trackerEnv(), deadline_s: 30, max_output_bytes: maxOutputBytes });
		return { code: run.timed_out || run.killed || run.truncated || run.total_truncated ? null : run.rc, out: new TextDecoder().decode(run.stdout) };
	} catch {
		return { code: null, out: "" };
	}
}

function trackerGitBytes(repo: string, args: string[]): { code: number | null; out: Buffer; interrupted: boolean } {
	try {
		const run = kitlibRunSync(["git", "-c", LAND_TRAILER_SEPARATORS, ...args], { cwd: repo, env: trackerEnv(), deadline_s: 30, max_output_bytes: 4 * 1024 * 1024 });
		return {
			code: run.rc ?? 1,
			out: Buffer.from(run.stdout.buffer, run.stdout.byteOffset, run.stdout.byteLength),
			interrupted: run.timed_out || run.killed || run.truncated || run.total_truncated,
		};
	} catch {
		return { code: null, out: Buffer.alloc(0), interrupted: true };
	}
}

/** The project's isolation mode, the same env reading as src/next.ts isolationMode without importing the pipeline graph. */
export function breakGlassMode(): "ovnfs" | "shared" {
	return process.env.OMP_KIT_ISOLATION === "shared" ? "shared" : "ovnfs";
}

export function trackerRun(repo: string, args: string[]): { rc: number | null; out: string; err: string } {
	const configured = process.env.PIPELINE_BR?.trim();
	try {
		const run = kitlibRunSync([configured || "br", ...args], { cwd: repo, env: trackerEnv(), deadline_s: TRACKER_DEADLINE_S, max_output_bytes: 256 * 1024 });
		return { rc: run.timed_out || run.killed ? null : run.rc, out: new TextDecoder().decode(run.stdout), err: new TextDecoder().decode(run.stderr) };
	} catch (error) {
		return { rc: null, out: "", err: error instanceof Error ? error.message : String(error) };
	}
}
/** The bead ids named by one commit's trailers: `Bead:` values, or when there are none, `Refs:` values the repository's tracker knows. */
export function landedBeads(repo: string, sha: string): string[] {
	const beaded = trackerGit(repo, ["log", "-1", "--format=%(trailers:key=Bead,valueonly,unfold)", sha]);
	const fromRefs = beaded.code === 0 && beaded.out.trim() === "";
	const read = fromRefs ? trackerGit(repo, ["log", "-1", "--format=%(trailers:key=Refs,valueonly,unfold)", sha]) : beaded;
	if (read.code !== 0) return [];
	return read.out.split("\n").map((line) => line.trim().split(/\s+/)[0] ?? "").filter((bead, index, all) => bead !== "" && all.indexOf(bead) === index && (!fromRefs || (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bead) && trackerRun(repo, ["show", bead, "--json", "--no-auto-import", "--no-auto-flush"]).rc === 0)));
}

/** What the tracker comment says about the review: the reviewer label and the diff the review bound, only when land --review produced them. */
export function landedReviewBinding(repo: string, sha: string): string {
	const session = trackerGit(repo, ["log", "-1", "--format=%(trailers:key=Review-Session,valueonly,unfold)", sha]).out.trim().split("\n")[0]?.trim() ?? "";
	const verdict = trackerGit(repo, ["log", "-1", "--format=%(trailers:key=Review-Verdict,valueonly,unfold)", sha]).out.trim().split("\n")[0]?.trim() ?? "";
	if (session === "" || verdict !== "LAND") return "no review binding (land ran without --review auto)";
	const diff = trackerGitBytes(repo, ["diff", "--full-index", "--binary", `${sha}^`, sha, "--"]);
	const digest = diff.code === 0 && !diff.interrupted ? createHash("sha256").update(diff.out).digest("hex") : "unavailable";
	return `review binding: reviewer ${session}, diff sha256 ${digest}`;
}

export function readTrackerBead(repo: string, bead: string): TrackerBeadRead {
	const shown = trackerRun(repo, ["show", bead, "--json", "--no-auto-import", "--no-auto-flush"]);
	if (shown.rc !== 0) return { ok: false, detail: `br show ${bead} failed (rc ${String(shown.rc)}): ${shown.err.trim() || "no output"}` };
	try {
		const doc: unknown = JSON.parse(shown.out);
		const row: unknown = Array.isArray(doc) ? doc[0] : doc;
		const record = row !== null && typeof row === "object" ? row as Record<string, unknown> : null;
		const read = record?.status;
		if (typeof read !== "string" || read === "") return { ok: false, detail: `br show ${bead} returned no status` };
		const labels = Array.isArray(record?.labels) ? record.labels.filter((entry): entry is string => typeof entry === "string") : [];
		return { ok: true, status: read, labels };
	} catch {
		return { ok: false, detail: `br show ${bead} returned invalid JSON` };
	}
}

export function moveBeadToReview(repo: string, bead: string, comment: string, actor: string, read: TrackerBeadRead): TrackerBeadResult {
	const refusal = (detail: string, reached: string | null): TrackerBeadResult => ({ bead, outcome: "refused", detail: previewText(acceptanceTrackerDetail(repo, bead, detail), 300), reached });
	if (!read.ok) return refusal(read.detail, null);
	const status = read.status;
	if (status === "in_review" || status === "closed") return { bead, outcome: "unchanged", status };
	const update = (next: string) => trackerRun(repo, ["update", bead, "--status", next, "--transition-comment", comment, "--actor", actor]);
	let current = status;
	const via: string[] = [];
	let moved = update("in_review");
	if (moved.rc !== 0) {
		const path = VIA_STATUSES[status] ?? [];
		if (path.length === 0) return refusal(`${status} -> in_review refused (rc ${String(moved.rc)}): ${moved.err.trim()}`, current);
		for (const next of path) {
			const step = update(next);
			if (step.rc !== 0) return refusal(`${current} -> ${next} refused (rc ${String(step.rc)}): ${step.err.trim()}`, current);
			current = next;
			via.push(next);
		}
		moved = update("in_review");
		if (moved.rc !== 0) return refusal(`${current} -> in_review refused (rc ${String(moved.rc)}): ${moved.err.trim()}`, current);
	}
	return { bead, outcome: "moved", from: status, to: "in_review", via };
}

function breakGlassLedgerPath(repo: string): string | null {
	const gitDir = trackerGit(repo, ["rev-parse", "--absolute-git-dir"]);
	return gitDir.code === 0 ? join(resolve(repo, gitDir.out.trim()), "omp-kit", BREAK_GLASS_LEDGER) : null;
}

export function appendBreakGlassRows(repo: string, rows: BreakGlassRow[]): string | null {
	try {
		const path = breakGlassLedgerPath(repo);
		if (path === null) return null;
		mkdirSync(dirname(path), { recursive: true });
		appendFileSync(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
		return path;
	} catch {
		return null;
	}
}

/** Break-glass lands recorded in `repo` at or after `sinceMs`; unreadable or absent ledger is no rows. */
export function readBreakGlassRows(repo: string, sinceMs: number): BreakGlassRow[] {
	const path = breakGlassLedgerPath(repo);
	if (path === null || !existsSync(path)) return [];
	const rows: BreakGlassRow[] = [];
	try {
		for (const line of readFileSync(path, "utf8").split("\n")) {
			if (line.trim() === "") continue;
			try {
				const row = JSON.parse(line) as Partial<BreakGlassRow>;
				if (typeof row.bead === "string" && typeof row.sha === "string" && typeof row.actor === "string" && typeof row.at === "string" && Date.parse(row.at) >= sinceMs) rows.push(row as BreakGlassRow);
			} catch { /* a torn line is not a row */ }
		}
	} catch { /* unreadable ledger reads as empty */ }
	return rows;
}

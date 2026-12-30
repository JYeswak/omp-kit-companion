// LANDGLASS1 (ompkit-uujst): a break-glass land outside the pipeline may not publish a change to a
// HIGH-risk gate or authority path unless a non-author approved that exact full-index binary diff.
// The path list is GATEAPPROVE1's one classifier (src/high-risk-review.ts + config/high-risk-paths.toml).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readApproval, type ApprovalRecord } from "./approval-binding.ts";
import { classifyPaths, highRiskPatterns, type HighRiskPatterns } from "./high-risk-review.ts";
import { runSync } from "./kitlib/run.ts";

export const LAND_REVIEW_REQUIRED = "LAND_REVIEW_REQUIRED";
const HIGH_RISK_CONFIG = "config/high-risk-paths.toml";

export type LandGlassMember = { candidate: string; paths: string[]; message?: string };
export type LandGlassInput = {
	candidate: string;
	paths: string[];
	owner?: string;
	bead?: string | null;
	reviewAuto?: boolean;
	chainMembers?: readonly LandGlassMember[];
};
export type LandGlassRefusal = { code: string; message: string; remediation: string };

function childEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

function gitRun(repo: string, args: string[]): { rc: number | null; stdout: Uint8Array; stderr: Uint8Array } {
	const run = runSync(["git", "-C", repo, ...args], { deadline_s: 30, max_output_bytes: 16 * 1024 * 1024, env: childEnv() });
	return { rc: run.timed_out || run.killed ? null : run.rc, stdout: run.stdout, stderr: run.stderr };
}

function gitText(repo: string, args: string[]): string | null {
	const run = gitRun(repo, args);
	if (run.rc !== 0) return null;
	return new TextDecoder().decode(run.stdout);
}

function gitBytes(repo: string, args: string[]): Buffer | null {
	const run = gitRun(repo, args);
	if (run.rc !== 0) return null;
	return Buffer.from(run.stdout);
}

/** sha256 of the exact full-index binary diff the pipeline's reviewer binds (`parent..candidate`). */
export function landDiffDigest(repo: string, candidate: string): string | null {
	const parentsRead = gitText(repo, ["show", "-s", "--format=%P", candidate]);
	if (parentsRead === null) return null;
	const parents = parentsRead.trim().split(/\s+/).filter((value) => value !== "");
	const bytes = parents.length === 1
		? gitBytes(repo, ["diff", "--full-index", "--binary", parents[0]!, candidate, "--"])
		: gitBytes(repo, ["diff-tree", "--no-commit-id", "--root", "--full-index", "--binary", "-p", "-r", candidate, "--"]);
	return bytes === null ? null : createHash("sha256").update(bytes).digest("hex");
}

function landedBeads(repo: string, candidate: string): string[] {
	const read = gitText(repo, ["log", "-1", "--format=%(trailers:key=Bead,valueonly,unfold)", candidate]);
	if (read === null) return [];
	const beads: string[] = [];
	for (const line of read.split("\n")) {
		const bead = line.trim().split(/\s+/)[0] ?? "";
		if (bead !== "" && !beads.includes(bead)) beads.push(bead);
	}
	return beads;
}

function highRiskConfig(repo: string): HighRiskPatterns | null | "invalid" {
	let text: string;
	try { text = readFileSync(join(repo, HIGH_RISK_CONFIG), "utf8"); }
	catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
		return "invalid";
	}
	try { return highRiskPatterns(text); }
	catch { return "invalid"; }
}

function reviewAutoBinding(repo: string, candidate: string): boolean {
	const session = gitText(repo, ["log", "-1", "--format=%(trailers:key=Review-Session,valueonly,unfold)", candidate])?.trim() ?? "";
	const verdict = gitText(repo, ["log", "-1", "--format=%(trailers:key=Review-Verdict,valueonly,unfold)", candidate])?.trim().split("\n")[0]?.trim() ?? "";
	return session !== "" && verdict === "LAND";
}

type TrackerBead = { assignee: string | null; comments: unknown[] };

function readTrackerBead(repo: string, bead: string): TrackerBead | null {
	const br = process.env.PIPELINE_BR?.trim() || "br";
	const run = runSync([br, "show", bead, "--json", "--no-auto-import", "--no-auto-flush"], {
		cwd: repo, env: childEnv(), deadline_s: 30, max_output_bytes: 256 * 1024,
	});
	if (run.timed_out || run.killed || run.rc !== 0) return null;
	try {
		const doc: unknown = JSON.parse(new TextDecoder().decode(run.stdout));
		const row = Array.isArray(doc) ? doc[0] : doc;
		if (row === null || typeof row !== "object") return null;
		const record = row as Record<string, unknown>;
		const assignee = typeof record.assignee === "string" && record.assignee.trim() !== "" ? record.assignee.trim() : null;
		const comments = Array.isArray(record.comments) ? record.comments : [];
		return { assignee, comments };
	} catch {
		return null;
	}
}

function commentText(comment: Record<string, unknown>): string {
	for (const key of ["text", "body", "comment", "message"]) {
		const value = comment[key];
		if (typeof value === "string") return value;
	}
	return "";
}

function identitiesFromCommit(repo: string, candidate: string): string[] {
	const read = gitText(repo, ["show", "-s", "--format=%an%x00%ae%x00%cn%x00%ce", candidate]);
	if (read === null) return [];
	return read.split("\0").map((value) => value.trim().toLowerCase()).filter((value) => value !== "");
}

function approvalInComments(comments: readonly unknown[], digest: string, authors: ReadonlySet<string>): boolean {
	for (const raw of comments) {
		if (raw === null || typeof raw !== "object") continue;
		const comment = raw as Record<string, unknown>;
		const commentAuthor = typeof comment.author === "string" ? comment.author.trim() : "";
		for (const line of commentText(comment).split(/\r?\n/)) {
			const trimmed = line.trim();
			const words = trimmed.split(/\s+/);
			if (words[0] !== "APPROVE") continue;
			const hexes = words
				.map((word) => word.replace(/^[^0-9a-fA-F]+|[^0-9a-fA-F]+$/g, ""))
				.filter((word) => /^[0-9a-fA-F]{64}$/.test(word))
				.map((word) => word.toLowerCase());
			if (!hexes.includes(digest)) continue;
			const reviewers = new Set<string>();
			if (commentAuthor !== "") reviewers.add(commentAuthor.toLowerCase());
			const label = words[1] ?? "";
			if (label !== "" && !/^[0-9a-fA-F]{7,64}$/.test(label)) reviewers.add(label.toLowerCase());
			if (reviewers.size === 0) continue;
			if ([...reviewers].some((reviewer) => authors.has(reviewer))) continue;
			return true;
		}
	}
	return false;
}

function approvalRecordMatches(repo: string, bead: string, digest: string, authors: ReadonlySet<string>): boolean {
	let record: ApprovalRecord | null;
	try { record = readApproval(process.env, bead); }
	catch { record = null; }
	if (record === null) return false;
	if (authors.has(record.reviewer.trim().toLowerCase())) return false;
	const recordDigest = landDiffDigest(repo, record.export);
	return recordDigest !== null && recordDigest === digest;
}

function approvedNonAuthor(repo: string, candidate: string, digest: string, beads: readonly string[]): boolean {
	const authors = new Set(identitiesFromCommit(repo, candidate));
	for (const bead of beads) {
		const tracker = readTrackerBead(repo, bead);
		if (tracker?.assignee) authors.add(tracker.assignee.toLowerCase());
		if (tracker && approvalInComments(tracker.comments, digest, authors)) return true;
		if (approvalRecordMatches(repo, bead, digest, authors)) return true;
	}
	return false;
}

/** Null when the break-glass publication may proceed; otherwise the LAND_REVIEW_REQUIRED refusal. */
export function landGlassRefusal(repo: string, input: LandGlassInput): LandGlassRefusal | null {
	const config = highRiskConfig(repo);
	if (config === null) return null; // a fixture or repo without the committed list has no HIGH paths
	if (config === "invalid") {
		return {
			code: LAND_REVIEW_REQUIRED,
			message: `${HIGH_RISK_CONFIG} is present but unreadable or invalid; refusing a break-glass publication whose risk class cannot be established`,
			remediation: `Repair ${HIGH_RISK_CONFIG} and retry; nothing was published.`,
		};
	}
	const patterns = [...config.gates, ...config.authority];
	const members: readonly LandGlassMember[] = input.chainMembers && input.chainMembers.length > 0 ? input.chainMembers : [input];
	for (const member of members) {
		const classified = classifyPaths(patterns, member.paths);
		if (!classified.hit) continue;
		if (input.reviewAuto === true && reviewAutoBinding(repo, member.candidate)) continue;
		const digest = landDiffDigest(repo, member.candidate);
		if (digest === null) {
			return {
				code: LAND_REVIEW_REQUIRED,
				message: `The change touches HIGH-risk path(s) ${classified.matched.join(", ")}, and the exact diff digest could not be computed for ${member.candidate.slice(0, 12)}`,
				remediation: "Repair the repository so the candidate diff is readable, then obtain a non-author approval of the exact diff or use --review auto; nothing was published.",
			};
		}
		const beads = [...new Set([...(input.bead ? [input.bead] : []), ...landedBeads(repo, member.candidate)])];
		if (approvedNonAuthor(repo, member.candidate, digest, beads)) continue;
		return {
			code: LAND_REVIEW_REQUIRED,
			message: `The break-glass land touches HIGH-risk path(s) ${classified.matched.join(", ")} (diff sha256 ${digest}) and no non-author approval of that exact diff is recorded`,
			remediation: `Have a non-author reviewer approve this exact diff, then record "APPROVE <reviewer> ${member.candidate.slice(0, 12)} ${digest}" on ${beads.length > 0 ? beads.join(", ") : "the bead"}, or land through --review auto; nothing was published.`,
		};
	}
	return null;
}

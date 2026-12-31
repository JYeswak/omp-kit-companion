/** LANDCLOSEPR1 (ompkit-ow0fqb): close the pull request carrying a landed commit, and sweep open PRs already on main. */
import process from "node:process";
import { runSync } from "./kitlib/run.ts";
import { decoder, inheritedEnv, parseJson, prForCommit, repositoryAt, rowObject } from "./pr.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

function gitOut(repo: string, args: readonly string[]): { rc: number | null; out: string } {
	const run = runSync(["git", "-C", repo, ...args], { deadline_s: 60, max_output_bytes: 1 << 20 });
	return { rc: run.rc, out: decoder.decode(run.stdout) };
}
function gh(repo: string, args: readonly string[]): { rc: number | null; stdout: Uint8Array; stderr: Uint8Array } | null {
	try {
		const run = runSync([process.env.OMP_KIT_GH ?? "gh", ...args], { cwd: repo, deadline_s: 60, max_output_bytes: 8 * 1024 * 1024, env: inheritedEnv() });
		return { rc: run.rc, stdout: run.stdout, stderr: run.stderr };
	} catch {
		return null;
	}
}

/** Close the pull request carrying a landed candidate, only when origin/main already contains the landed commit. */
export interface LandedPrClose { pr: number; url: string | null; closed: boolean; detail: string }
export function closePrForLanded(repo: string, candidate: string, landed: string): LandedPrClose | null {
	const found = prForCommit(repo, candidate);
	if (!("pr" in found) || found.pr <= 0) return null;
	if (gitOut(repo, ["merge-base", "--is-ancestor", landed, "refs/remotes/origin/main"]).rc !== 0) {
		return { pr: found.pr, url: found.url, closed: false, detail: `origin/main does not contain landed ${landed}; pull request kept open` };
	}
	const close = gh(repo, ["pr", "close", String(found.pr), "--comment", `Landed on main as ${landed}.`]);
	if (close === null || close.rc !== 0) {
		return { pr: found.pr, url: found.url, closed: false, detail: `gh pr close failed: ${close === null ? "gh could not start" : decoder.decode(close.stderr).trim().slice(0, 200)}` };
	}
	return { pr: found.pr, url: found.url, closed: true, detail: `closed PR #${String(found.pr)}: landed on main as ${landed}` };
}
export interface LandedPrSweep { closed: LandedPrClose[]; kept: Array<{ pr: number; url: string | null; detail: string }>; unavailable: string[] }
export function closeLandedPullRequests(repo: string, apply = true): LandedPrSweep {
	const listed = gh(repo, ["pr", "list", "--state", "open", "--limit", "500", "--json", "number,headRefOid,title,url"]);
	const out: LandedPrSweep = { closed: [], kept: [], unavailable: [] };
	if (listed === null || listed.rc !== 0) { out.unavailable.push(listed === null ? "gh could not start" : decoder.decode(listed.stderr).trim().slice(0, 200)); return out; }
	const parsed = parseJson(listed.stdout);
	if (!Array.isArray(parsed)) { out.unavailable.push("gh pr list did not return an array"); return out; }
	const subjects = new Map<string, string>();
	const log = gitOut(repo, ["log", "refs/remotes/origin/main", "--format=%H%x09%s", "--max-count=4000"]);
	if (log.rc === 0) for (const line of log.out.split("\n")) { const tab = line.indexOf("\t"); if (tab > 0) { const subject = line.slice(tab + 1).trim(); if (subject !== "" && !subjects.has(subject)) subjects.set(subject, line.slice(0, tab)); } }
	for (const row of parsed) {
		const record = rowObject(row);
		if (record === null) continue;
		const pr = typeof record.number === "number" ? record.number : -1;
		if (pr <= 0) continue;
		const url = typeof record.url === "string" ? record.url : null;
		const head = typeof record.headRefOid === "string" ? record.headRefOid : "";
		const title = typeof record.title === "string" ? record.title : "";
		let landed: string | null = head !== "" && gitOut(repo, ["merge-base", "--is-ancestor", head, "refs/remotes/origin/main"]).rc === 0 ? head : null;
		if (landed === null) {
			const headSubject = head !== "" ? gitOut(repo, ["log", "-1", "--format=%s", head]).out.trim() : "";
			const wanted = [headSubject, title.replace(/^\[[^\]]+\]\s*/, "").trim()].filter((s) => s !== "");
			for (const subject of wanted) { const sha = subjects.get(subject); if (sha !== undefined) { landed = sha; break; } }
		}
		if (landed === null) { out.kept.push({ pr, url, detail: "no landed commit on origin/main matches this pull request" }); continue; }
		const close = apply ? gh(repo, ["pr", "close", String(pr), "--comment", `Landed on main as ${landed}.`]) : { rc: 0, stderr: new Uint8Array() };
		if (close !== null && close.rc === 0) out.closed.push({ pr, url, closed: true, detail: `closed PR #${String(pr)}: landed on main as ${landed}` });
		else out.unavailable.push(`PR #${String(pr)}: ${close === null ? "gh could not start" : decoder.decode(close.stderr).trim().slice(0, 200)}`);
	}
	return out;
}
export async function prCloseLandedCommand(request: ParsedCommand): Promise<CliResult> {
	if (!request.flags.has("--apply")) return { code: 2, data: { overall: "REFUSED", error: "CLOSE_LANDED_APPLY_REQUIRED" }, errors: [{ code: "CLOSE_LANDED_APPLY_REQUIRED", message: "pr close-landed mutates pull requests and requires --apply", remediation: "Run omp-kit pr close-landed --apply --yes --json" }] };
	const repo = repositoryAt(process.cwd());
	if (repo === null) return { code: 2, data: { overall: "REFUSED", error: "NOT_A_REPOSITORY" }, errors: [{ code: "NOT_A_REPOSITORY", message: "not inside a git repository", remediation: "Run from the repository root." }] };
	const sweep = closeLandedPullRequests(repo, true);
	return { code: sweep.unavailable.length === 0 ? 0 : 1, data: { overall: sweep.unavailable.length === 0 ? "CLOSED" : "PARTIAL", ...sweep }, errors: [] };
}

import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { run as kitlibRun } from "./kitlib/run.ts";

/**
 * PIPECFS1 (ompkit-9npah): the conveyor land route for repos with a standing
 * no-hosted-PR-CI decision (CFS J-2026-12-14-13, skill-library-growth
 * J-2026-12-13-01, omp-kit-private J-2026-12-14-24, josh-claude-config
 * J-2026-12-13-20). The declaration lives in the repo, never in the
 * candidate: `.omp/absent-pr-ci.json` (`{"decision":"J-YYYY-MM-DD-NN"}`)
 * on the canonical checkout (the candidate builds in its own ovnfs
 * checkout, so it cannot choose its own gate). The evidence is a recorded
 * local-CI PASS for the exact candidate in `.omp/local-ci.jsonl`
 * (`{"sha":"<full>","verdict":"PASS"}`). A commit a pull request already
 * carries never takes this route (native land refuses it the same way).
 */
export const ABSENT_PR_CI_POLICY_PATH = ".omp/absent-pr-ci.json";
export const LOCAL_CI_LEDGER_PATH = ".omp/local-ci.jsonl";
const ABSENT_DECISION_ID = /^J-\d{4}-\d{2}-\d{2}-\d{2}$/;

/** Parse the absent-PR-CI policy text; only a decision-ledger id authorizes the route. */
export function parseAbsentPrCiDecision(text: string): { decision: string; command?: string } | { why: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { why: `${ABSENT_PR_CI_POLICY_PATH} is not JSON, so no absent-PR-CI decision is recorded` };
	}
	const record = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
		? parsed as Record<string, unknown>
		: null;
	const decision = record?.["decision"];
	if (typeof decision !== "string" || !ABSENT_DECISION_ID.test(decision.trim()))
		return { why: `${ABSENT_PR_CI_POLICY_PATH} must carry a decision-ledger id (J-YYYY-MM-DD-NN), not a free-text reason` };
	const rawCommand = record?.["command"];
	if (rawCommand === undefined) return { decision: decision.trim() };
	if (typeof rawCommand !== "string" || rawCommand.trim() === "")
		return { why: `${ABSENT_PR_CI_POLICY_PATH} command must be a non-empty command string` };
	return { decision: decision.trim(), command: rawCommand.trim() };
}

/** The repo's recorded absent-PR-CI decision, or why there is none. Reads the canonical checkout, never the candidate. */
export function readAbsentPrCiDecision(repo: string): { decision: string; command?: string } | { why: string } {
	let text: string;
	try {
		text = readFileSync(join(repo, ABSENT_PR_CI_POLICY_PATH), "utf8");
	} catch {
		return { why: `no ${ABSENT_PR_CI_POLICY_PATH} is recorded, so the pull-request CI route applies` };
	}
	return parseAbsentPrCiDecision(text);
}

/** Whether the repo records a local-CI PASS for the exact commit (full or unambiguous short SHA). */
export function localCiPass(repo: string, sha: string): boolean {
	if (!/^[0-9a-f]{7,64}$/i.test(sha.trim())) return false;
	let text: string;
	try {
		text = readFileSync(join(repo, LOCAL_CI_LEDGER_PATH), "utf8");
	} catch {
		return false;
	}
	const want = sha.trim().toLowerCase();
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (trimmed === "") continue;
		let row: unknown;
		try {
			row = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (typeof row !== "object" || row === null || Array.isArray(row)) continue;
		const record = row as Record<string, unknown>;
		const recorded = typeof record["sha"] === "string" ? (record["sha"] as string).trim().toLowerCase() : "";
		const verdict = typeof record["verdict"] === "string" ? (record["verdict"] as string).trim().toUpperCase() : "";
		if (verdict !== "PASS" || recorded === "") continue;
		if (recorded === want || (want.length >= 7 && recorded.startsWith(want)) || (recorded.length >= 7 && want.startsWith(recorded))) return true;
	}
	return false;
}

export interface LocalCiRow {
	sha: string;
	verdict: "PASS" | "FAIL";
	command: string;
	rc: number | null;
	output_sha256: string;
	at: string;
}

/** Append one local-CI result row to the canonical checkout's `.omp/local-ci.jsonl` ledger. */
export function appendLocalCiRow(repo: string, row: LocalCiRow): void {
	mkdirSync(join(repo, ".omp"), { recursive: true });
	appendFileSync(join(repo, LOCAL_CI_LEDGER_PATH), `${JSON.stringify(row)}\n`);
}

export type AbsentPrCiStatus =
	| { kind: "no-policy" }
	| { kind: "ready"; decision: string }
	| { kind: "missing"; why: string };

/** The absent-PR-CI gate for one exact commit: ready only with a recorded decision AND a recorded local-CI PASS. */
export function absentPrCiStatus(repo: string, sha: string): AbsentPrCiStatus {
	const policy = readAbsentPrCiDecision(repo);
	if (!("decision" in policy)) return { kind: "no-policy" };
	if (!localCiPass(repo, sha))
		return { kind: "missing", why: `LAND_PR_CI_UNAVAILABLE: ${policy.decision} names the absent-PR-CI decision but no local-CI PASS is recorded for ${sha.slice(0, 12)} in ${LOCAL_CI_LEDGER_PATH}; nothing was opened or published` };
	return { kind: "ready", decision: policy.decision };
}

/** Bounded retries for a transiently unavailable pull-request CI read on a known pull request. */
export const PR_CI_UNAVAILABLE_RETRIES = 5;

/** A known pull request's unavailable read is retried; a structural absence (no pull request, no GitHub origin) is not. */
export function retryableUnavailablePrCi(ci: { state: string; pr: number | null }, known?: { pr: number | null }): boolean {
	if (ci.state !== "unavailable") return false;
	return (ci.pr !== null && ci.pr > 0) || (known?.pr != null && known.pr > 0);
}

/** LANDQUEUE1 route for the pipeline: the reviewed candidate's parent is an ancestor of origin/main, not its tip. */
export type LandQueueRoute = { approvedDiff: string } | null;

/**
 * Choose LANDQUEUE1 when origin/main moved past the reviewed candidate's parent. Native land
 * binds --approved-diff to the plain `git diff <candidate>^ <candidate> --` bytes, while the
 * ledger's approval binds `--full-index --binary`; each is hashed over its own bytes.
 */
export async function queueRouteFor(
	parent: string,
	candidate: string,
	repo: string,
	timeoutS: number,
	run: (cwd: string, args: string[], timeoutS: number) => Promise<{ rc: number | null; stdout: string }>,
): Promise<LandQueueRoute> {
	if (parent === "" || candidate === "") return null;
	const fetched = await run(repo, ["fetch", "origin", "+refs/heads/main:refs/remotes/origin/main"], timeoutS);
	if (fetched.rc !== 0) return null;
	const tipRead = await run(repo, ["rev-parse", "--verify", "refs/remotes/origin/main"], timeoutS);
	const tip = tipRead.rc === 0 ? tipRead.stdout.trim() : "";
	if (!/^[0-9a-f]{7,64}$/i.test(tip) || tip === parent) return null;
	const ancestor = await run(repo, ["merge-base", "--is-ancestor", parent, tip], timeoutS);
	if (ancestor.rc !== 0) return null;
	const diff = await reviewedDiffBytes(repo, candidate, timeoutS);
	if (diff === null) return null;
	return { approvedDiff: createHash("sha256").update(diff).digest("hex") };
}

/** Native land's git environment: inherited GIT_* settings are stripped so the diff bytes match its read. */
function gitDiffEnvironment(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (value !== undefined) env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

/** The raw `git diff <candidate>^ <candidate> --` bytes native land binds --approved-diff to. */
async function reviewedDiffBytes(repo: string, candidate: string, timeoutS: number): Promise<Uint8Array | null> {
	try {
		const result = await kitlibRun(["git", "diff", `${candidate}^`, candidate, "--"], {
			cwd: repo, env: gitDiffEnvironment(), deadline_s: Math.max(1, timeoutS), max_output_bytes: 64 * 1024 * 1024,
		});
		if (result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated) return null;
		return result.stdout;
	} catch {
		return null;
	}
}

/** The native land argv for the exact-parent route, adding the bootstrap exception only on the absent-PR-CI route. */
export function landArgvFor(kit: string, candidate: string, absentDecision: string | null, queue?: LandQueueRoute | string | null): string[] {
	const approvedDiff = typeof queue === "string" ? queue : queue?.approvedDiff ?? null;
	const base = [kit, "land", "--exact-parent", candidate];
	const queueArgs = approvedDiff === null || approvedDiff === "" ? [] : ["--queue", "--approved-diff", approvedDiff];
	const tail = ["--apply", "--yes", "--json"];
	return absentDecision === null ? [...base, ...queueArgs, ...tail] : [...base, ...queueArgs, ...tail, "--allow-absent-pr-ci", absentDecision];
}

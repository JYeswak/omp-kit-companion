/**
 * REPOINDEX1 (ompkit-repo-index-jjalr): a shared checkout whose .git/index belongs to a DIFFERENT
 * repository, or whose config carries a promisor remote that is not the project's origin.
 *
 * Measured 2026-12-16 on the shared omp-kit-companion checkout: the index listed 11,806 paths of
 * which 11,802 were not in HEAD (home/skills-repo paths) and 2,097 HEAD paths were absent, so every
 * git read that consults the index failed; a bogus `promisor=true` remote named after another project
 * made each missing-object read fetch from the wrong repository and die with `upload-pack: not our
 * ref`, hiding the cause.
 *
 * Safety rules, from the non-author review of the first candidate:
 * - ANY staged work refuses the repair (`git diff --cached` non-empty). A staged rename or a staged
 *   add+delete also shifts index-vs-HEAD path counts, so the path delta alone cannot tell it from a
 *   foreign index; a genuine foreign index whose blobs are missing has no readable `diff --cached`.
 * - The rebuilt index is written to a temp file beside the real one and swapped in only after
 *   `read-tree` succeeds, so a failure never leaves the repository without an index.
 * - A present `.git/index.lock` refuses: a live writer owns the index.
 * - Only the named promisor keys are unset; the remote section keeps its url and fetch.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runSync } from "./kitlib/run.ts";

export type RepoIndexVerdict = "CLEAN" | "FOREIGN_INDEX" | "STRAY_PROMISOR" | "FOREIGN_AND_STRAY" | "UNREADABLE";

export interface RepoIndexReport {
	verdict: RepoIndexVerdict;
	gitDir: string | null;
	indexOnly: number;
	headOnly: number;
	headPaths: number;
	indexPaths: number;
	staged: number | null;
	lockHeld: boolean;
	promisor: readonly string[];
	origin: string | null;
	detail: string;
}

export interface RepoIndexPlan {
	status: "READY" | "REFUSED";
	report: RepoIndexReport;
	code?: string;
	reason?: string;
}

const decoder = new TextDecoder();

function git(cwd: string, args: readonly string[], extraEnv: Record<string, string> = {}): { rc: number | null; out: string } {
	try {
		const env: Record<string, string> = { ...extraEnv };
		for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
		const run = runSync(["git", ...args], { cwd, deadline_s: 60, max_output_bytes: 64 * 1024 * 1024, env });
		return { rc: run.rc, out: decoder.decode(run.stdout) };
	} catch {
		return { rc: null, out: "" };
	}
}

function lines(text: string): string[] {
	return text.split("\n").filter(line => line !== "");
}

function pathDelta(root: string): { indexPaths: number; headPaths: number; indexOnly: number; headOnly: number; ok: boolean } {
	const index = git(root, ["ls-files"]);
	const head = git(root, ["ls-tree", "-r", "--name-only", "HEAD"]);
	if (index.rc !== 0 || head.rc !== 0) return { indexPaths: 0, headPaths: 0, indexOnly: 0, headOnly: 0, ok: false };
	const indexSet = new Set(lines(index.out));
	const headSet = new Set(lines(head.out));
	let indexOnly = 0;
	for (const path of indexSet) if (!headSet.has(path)) indexOnly += 1;
	let headOnly = 0;
	for (const path of headSet) if (!indexSet.has(path)) headOnly += 1;
	return { indexPaths: indexSet.size, headPaths: headSet.size, indexOnly, headOnly, ok: true };
}

function strayPromisor(root: string): string[] {
	const config = git(root, ["config", "--get-regexp", "^remote\\..*\\.promisor$"]);
	if (config.rc !== 0) return [];
	const origin = git(root, ["remote", "get-url", "origin"]).out.trim() || null;
	const found: string[] = [];
	for (const line of lines(config.out)) {
		const match = /^remote\.(.+)\.promisor\s+true$/.exec(line.trim());
		if (match === null) continue;
		const name = match[1]!;
		if (origin !== null && name === origin) continue;
		if (name === "origin") continue;
		found.push(name);
	}
	return found;
}

/** null when `diff --cached` cannot be read (a foreign index whose blobs are absent); count otherwise. */
function stagedCount(root: string): number | null {
	const staged = git(root, ["diff", "--cached", "--name-only"]);
	if (staged.rc !== 0) return null;
	return lines(staged.out).length;
}

export function inspectRepoIndex(root: string): RepoIndexReport {
	const gitDirOut = git(root, ["rev-parse", "--absolute-git-dir"]);
	const gitDir = gitDirOut.rc === 0 ? gitDirOut.out.trim() || null : null;
	const origin = git(root, ["remote", "get-url", "origin"]).out.trim() || null;
	const promisor = strayPromisor(root);
	const lockHeld = gitDir !== null && existsSync(join(gitDir, "index.lock"));
	const delta = pathDelta(root);
	if (!delta.ok) {
		return { verdict: "UNREADABLE", gitDir, indexOnly: 0, headOnly: 0, headPaths: 0, indexPaths: 0, staged: null, lockHeld, promisor, origin,
			detail: "git could not list the index or HEAD, so the index cannot be judged" };
	}
	const staged = stagedCount(root);
	const foreign = delta.headOnly > 0 && delta.indexOnly > 0;
	const verdict: RepoIndexVerdict = foreign && promisor.length > 0 ? "FOREIGN_AND_STRAY" : foreign ? "FOREIGN_INDEX" : promisor.length > 0 ? "STRAY_PROMISOR" : "CLEAN";
	const detail = foreign
		? `the index holds ${String(delta.indexOnly)} path(s) HEAD does not and misses ${String(delta.headOnly)} of HEAD's ${String(delta.headPaths)}`
		: promisor.length > 0
			? `no index delta, but ${String(promisor.length)} promisor remote(s) are not the origin`
			: "the index matches HEAD";
	return { verdict, gitDir, indexOnly: delta.indexOnly, headOnly: delta.headOnly, headPaths: delta.headPaths, indexPaths: delta.indexPaths, staged, lockHeld, promisor, origin, detail };
}

/**
 * READY only when there is something to repair and nothing a rebuild could lose: no readable staged
 * change, and no index lock held by a live writer.
 */
export function planRepoIndexRepair(root: string): RepoIndexPlan {
	const report = inspectRepoIndex(root);
	if (report.verdict === "UNREADABLE") return { status: "REFUSED", report, code: "REPO_INDEX_UNREADABLE", reason: report.detail };
	if (report.lockHeld) return { status: "REFUSED", report, code: "REPO_INDEX_LOCK_HELD", reason: ".git/index.lock is present; a live writer owns the index" };
	if (report.staged !== null && report.staged > 0)
		return { status: "REFUSED", report, code: "REPO_INDEX_STAGED_WORK", reason: `${String(report.staged)} path(s) are staged; a rebuild from HEAD would discard them` };
	return { status: "READY", report };
}

export interface RepoIndexApplyResult {
	status: "APPLIED" | "UNCHANGED";
	receipt: string | null;
	indexBackup: string | null;
	configBackup: string | null;
	removedRemotes: readonly string[];
}

/**
 * Apply the plan: keep the foreign index and the config beside it, write the rebuilt index to a temp
 * file, and swap it in only after read-tree succeeds. Nothing is deleted: both backups and the
 * receipt stay under <stateRoot>/receipts/repo-index-<stamp>/ (dir 0700, files 0600).
 */
export function applyRepoIndexRepair(root: string, plan: RepoIndexPlan, stateRoot: string): RepoIndexApplyResult {
	if (plan.status !== "READY") throw new Error("REPO_INDEX_REFUSED");
	const report = plan.report;
	if (report.verdict === "CLEAN") return { status: "UNCHANGED", receipt: null, indexBackup: null, configBackup: null, removedRemotes: [] };
	if (report.gitDir === null) throw new Error("REPO_INDEX_UNREADABLE");
	if (existsSync(join(report.gitDir, "index.lock"))) throw new Error("REPO_INDEX_LOCK_HELD");
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const dir = join(stateRoot, "receipts", `repo-index-${stamp}`);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	let indexBackup: string | null = null;
	let configBackup: string | null = null;
	const indexPath = join(report.gitDir, "index");
	if (existsSync(indexPath)) {
		indexBackup = join(dir, "index.foreign");
		copyFileSync(indexPath, indexBackup);
		chmodSync(indexBackup, 0o600);
	}
	const configPath = join(report.gitDir, "config");
	if (existsSync(configPath)) {
		configBackup = join(dir, "config");
		copyFileSync(configPath, configBackup);
		chmodSync(configBackup, 0o600);
	}
	// Rebuild into a temp index first; the real index is replaced only after read-tree succeeds.
	let rebuiltPath: string | null = null;
	if (report.verdict === "FOREIGN_INDEX" || report.verdict === "FOREIGN_AND_STRAY") {
		const tmp = join(report.gitDir, `index.rebuild-${stamp}`);
		const rebuilt = git(root, ["read-tree", "HEAD"], { GIT_INDEX_FILE: tmp });
		if (rebuilt.rc !== 0 || !existsSync(tmp)) {
			if (existsSync(tmp)) unlinkSync(tmp);
			throw new Error("REPO_INDEX_REBUILD_FAILED");
		}
		rebuiltPath = tmp;
	}
	const removed: string[] = [];
	for (const name of report.promisor) {
		const keys = [`remote.${name}.promisor`, `remote.${name}.partialclonefilter`];
		let any = false;
		for (const key of keys) {
			const out = git(root, ["config", "--unset-all", key]);
			if (out.rc === 0) any = true;
		}
		if (any) removed.push(name);
	}
	if (rebuiltPath !== null && existsSync(indexPath)) {
		// Keep the foreign bytes beside the real index under a dated name as well as in the receipt dir.
		renameSync(indexPath, join(report.gitDir, `index.foreign-${stamp}`));
	}
	if (rebuiltPath !== null) renameSync(rebuiltPath, indexPath);
	const receipt = join(dir, "receipt.json");
	writeFileSync(receipt, JSON.stringify({
		schema_version: 1, bead: "ompkit-repo-index-jjalr", at: new Date().toISOString(), root: resolve(root),
		verdict: report.verdict, index_only: report.indexOnly, head_only: report.headOnly,
		removed_remotes: removed, index_backup: indexBackup, config_backup: configBackup,
	}, null, 2) + "\n", { mode: 0o600 });
	chmodSync(receipt, 0o600);
	return { status: "APPLIED", receipt, indexBackup, configBackup, removedRemotes: removed };
}

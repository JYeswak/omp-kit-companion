/**
 * REPOINDEX1 (ompkit-repo-index-jjalr): a shared checkout whose .git/index belongs to a DIFFERENT
 * repository, or whose config carries a promisor remote that is not the project's origin.
 *
 * Measured 2026-12-16 on /Users/josh/Developer/omp-kit-companion: the index listed 11,806 paths of
 * which 11,802 were not in HEAD (home/skills-repo paths) and 2,097 HEAD paths were absent, so every
 * git read that consults the index failed; a bogus `promisor=true` remote named after another project
 * made each missing-object read fetch from the wrong repository and die with `upload-pack: not our
 * ref`, hiding the cause. This module reports both and can rebuild the index from HEAD after keeping
 * the foreign bytes, and it REFUSES when the index looks like real staged work.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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

function git(cwd: string, args: readonly string[]): { rc: number | null; out: string } {
	try {
		const run = runSync(["git", ...args], { cwd, deadline_s: 60, max_output_bytes: 64 * 1024 * 1024 });
		return { rc: run.rc, out: decoder.decode(run.stdout) };
	} catch {
		return { rc: null, out: "" };
	}
}

function lines(text: string): string[] {
	return text.split("\n").filter(line => line !== "");
}

/** The set of paths the index holds versus the set HEAD holds; counts are enough to judge, samples are not. */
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

/** Promisor remotes whose name is not the origin's URL: a missing object would fetch from the wrong project. */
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

/** How many paths the index holds that are not in HEAD and whose blobs exist: real staged work, never rebuilt away. */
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
	const delta = pathDelta(root);
	if (!delta.ok) {
		return { verdict: "UNREADABLE", gitDir, indexOnly: 0, headOnly: 0, headPaths: 0, indexPaths: 0, staged: null, promisor, origin,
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
	return { verdict, gitDir, indexOnly: delta.indexOnly, headOnly: delta.headOnly, headPaths: delta.headPaths, indexPaths: delta.indexPaths, staged, promisor, origin, detail };
}

/**
 * READY only when there is something to repair and no coherent staged work is at risk. A non-empty
 * `git diff --cached` with an index that still holds every HEAD path (headOnly 0) means a person or a
 * seat staged a change; rebuilding from HEAD would discard it, so that case refuses. A FOREIGN index
 * is different by definition: it misses HEAD paths, so `diff --cached` lists the foreign tree rather
 * than a staged change, and refusing there would make the repair impossible for the case it exists for.
 */
export function planRepoIndexRepair(root: string): RepoIndexPlan {
	const report = inspectRepoIndex(root);
	if (report.verdict === "UNREADABLE") return { status: "REFUSED", report, code: "REPO_INDEX_UNREADABLE", reason: report.detail };
	if (report.staged !== null && report.staged > 0 && report.headOnly === 0)
		return { status: "REFUSED", report, code: "REPO_INDEX_STAGED_WORK", reason: `${String(report.staged)} path(s) are staged against an index that still matches HEAD; rebuilding it would discard them` };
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
 * Apply the plan: keep the foreign index and the config beside it, rebuild the index from HEAD, and
 * drop only the promisor sections the report named. Nothing is deleted: both backups stay on disk and
 * the receipt records their paths.
 */
export function applyRepoIndexRepair(root: string, plan: RepoIndexPlan, stateRoot: string): RepoIndexApplyResult {
	if (plan.status !== "READY") throw new Error("REPO_INDEX_REFUSED");
	const report = plan.report;
	if (report.verdict === "CLEAN") return { status: "UNCHANGED", receipt: null, indexBackup: null, configBackup: null, removedRemotes: [] };
	if (report.gitDir === null) throw new Error("REPO_INDEX_UNREADABLE");
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const dir = join(stateRoot, "repo-index", stamp);
	mkdirSync(dir, { recursive: true });
	let indexBackup: string | null = null;
	let configBackup: string | null = null;
	const indexPath = join(report.gitDir, "index");
	if (existsSync(indexPath)) {
		indexBackup = join(dir, "index.foreign");
		copyFileSync(indexPath, indexBackup);
	}
	const configPath = join(report.gitDir, "config");
	if (existsSync(configPath)) {
		configBackup = join(dir, "config");
		copyFileSync(configPath, configBackup);
	}
	const removed: string[] = [];
	for (const name of report.promisor) {
		const out = git(root, ["config", "--remove-section", `remote.${name}`]);
		if (out.rc === 0) removed.push(name);
	}
	if (report.verdict === "FOREIGN_INDEX" || report.verdict === "FOREIGN_AND_STRAY") {
		// Keep the foreign bytes beside the real index, then rebuild from HEAD; git writes the new index.
		if (existsSync(indexPath)) renameSync(indexPath, join(report.gitDir, `index.foreign-${stamp}`));
		const rebuilt = git(root, ["read-tree", "HEAD"]);
		if (rebuilt.rc !== 0) throw new Error("REPO_INDEX_REBUILD_FAILED");
	}
	const receipt = join(dir, "receipt.json");
	writeFileSync(receipt, JSON.stringify({
		schema_version: 1, bead: "ompkit-repo-index-jjalr", at: new Date().toISOString(), root: resolve(root),
		verdict: report.verdict, index_only: report.indexOnly, head_only: report.headOnly,
		removed_remotes: removed, index_backup: indexBackup, config_backup: configBackup,
		index_dir: dirname(indexPath),
	}, null, 2) + "\n");
	return { status: "APPLIED", receipt, indexBackup, configBackup, removedRemotes: removed };
}

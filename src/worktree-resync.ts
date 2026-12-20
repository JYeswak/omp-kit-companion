import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "./kitlib/run.ts";
import type { PresentationResult } from "./output.ts";
import type { Command } from "./commands.ts";
import { inspectStaleWorktree } from "./stale-worktree-doctor.ts";

export const WORKTREE_COMMAND: Command = {
	name: "worktree", description: "Resync a Git worktree to its own HEAD", usage: "worktree resync --repo PATH --reason BEAD", flags: [], subcommands: [
		{ name: "resync", description: "Restore tracked paths with ref-reachable bytes or a committed keep-origin disposition. Report and keep other edits. Run without concurrent writers.", usage: "worktree resync --repo PATH --reason BEAD", flags: [
			{ name: "--repo", value: "PATH", description: "Root of the Git worktree to resync" },
			{ name: "--reason", value: "BEAD", description: "Bead explaining why the worktree is being resynced" },
		], example: "omp-kit worktree resync --repo . --reason ompkit-123 --json", runnable: false, mutation: true },
	], example: "omp-kit worktree resync --repo . --reason ompkit-123", runnable: false,
};

type Request = { flags: ReadonlyMap<string, string | true> };

export function staleWorktreeDoctor({ flags }: Request): PresentationResult {
	const project = flags.get("--project");
	const report = inspectStaleWorktree(typeof project === "string" && project ? project : process.cwd());
	return { code: report.overall === "FAIL" ? 1 : 0, data: { ...report }, commands: ["omp-kit doctor --scope stale-worktree --json"], verification: report.overall === "UNVERIFIED" ? "UNVERIFIED" : "PERFORMED" };
}

const RECEIPT = "reconcile-receipt.json";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
type Git = (args: string[], stdin?: Uint8Array) => Promise<string>;
type Candidate = { path: string; stamp: string | null; blob: string | null; approved: boolean };
type Refused = { path: string; reason: string };

function gitAt(repo: string): Git {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string" && !key.startsWith("GIT_")) env[key] = value;
	}
	Object.assign(env, { GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", GIT_OPTIONAL_LOCKS: "0" });
	return async (args, stdin) => {
		const result = await run(["git", "--literal-pathspecs", "-c", "core.fsmonitor=false", ...args], {
			cwd: repo, env, ...(stdin === undefined ? {} : { stdin }), deadline_s: 30, max_output_bytes: 16 * 1024 * 1024,
		});
		if (result.rc !== 0 || result.timed_out || result.killed || result.truncated) {
			const detail = result.truncated ? "output limit reached" : result.timed_out ? "timed out" : `exit ${result.rc}`;
			throw new Error(`git ${args[0]} failed: ${detail}`);
		}
		return decoder.decode(result.stdout);
	};
}

function stamp(file: string): { identity: string; symlink: boolean } | null {
	// Git may replace a non-directory ancestor while restoring an absent leaf.
	// Check before returning the missing stamp, even on receipt-approved paths.
	for (let parent = dirname(file); ; parent = dirname(parent)) {
		const stat = lstatSync(parent, { throwIfNoEntry: false });
		if (!stat) continue;
		if (!stat.isDirectory() || realpathSync(parent) !== parent) throw new Error("an ancestor is not a real directory");
		break;
	}
	const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
	if (!stat) return null;
	if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error("not a regular file or symbolic link");
	return { identity: `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`, symlink: stat.isSymbolicLink() };
}

async function approvals(git: Git, head: string): Promise<Map<string, boolean>> {
	// An uncommitted receipt cannot authorize discarding other uncommitted work.
	const entry = await git(["ls-tree", "-z", head, "--", RECEIPT]);
	if (entry === "") return new Map();
	if (!entry.startsWith("100644 blob ") && !entry.startsWith("100755 blob ")) throw new Error(`${RECEIPT} is not a regular file in HEAD`);
	const text = await git(["cat-file", "blob", `${head}:${RECEIPT}`]);
	let receipt: unknown;
	try { receipt = JSON.parse(text); }
	catch { throw new Error(`${RECEIPT} is not valid JSON`); }
	if (!receipt || typeof receipt !== "object" || !("paths" in receipt) || !Array.isArray(receipt.paths)) {
		throw new Error(`${RECEIPT} must have a paths array`);
	}
	const result = new Map<string, boolean>();
	for (const row of receipt.paths as unknown[]) {
		if (!row || typeof row !== "object" || !("path" in row) || typeof row.path !== "string" || !("disposition" in row)) {
			throw new Error(`${RECEIPT} has an invalid path disposition`);
		}
		result.set(row.path, result.get(row.path) !== false && row.disposition === "keep-origin");
	}
	return result;
}

async function inspectPath(git: Git, repo: string, path: string, approved: boolean): Promise<Candidate> {
	const file = join(repo, path);
	const before = stamp(file);
	if (!before || approved) return { path, stamp: before?.identity ?? null, blob: null, approved };
	const blob = before.symlink
		? await git(["hash-object", "--stdin"], readlinkSync(file, { encoding: "buffer" }))
		: await git(["hash-object", "--no-filters", "--", path]);
	if (stamp(file)?.identity !== before.identity) throw new Error("changed while checking its bytes");
	return { path, stamp: before.identity, blob: blob.trimEnd(), approved };
}

async function referencedBlobs(git: Git, need: Set<string>): Promise<Set<string>> {
	const found = new Set<string>();
	if (need.size === 0) return found;
	// A loose object or an index entry is not proof that the bytes are recoverable from a ref.
	const objects = await git(["rev-list", "--objects", "--all", "--no-object-names"]);
	for (let off = 0; off < objects.length && need.size > 0;) {
		const end = objects.indexOf("\n", off);
		if (end < 0) throw new Error("incomplete Git reachability output");
		const id = objects.slice(off, end);
		if (need.delete(id)) found.add(id);
		off = end + 1;
	}
	return found;
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export async function runWorktreeResync({ flags }: Request): Promise<PresentationResult> {
	const repoPath = flags.get("--repo");
	const reason = flags.get("--reason");
	if (typeof repoPath !== "string" || repoPath.trim() === "" || typeof reason !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(reason)) {
		return { code: 2, data: { overall: "NOT_RUN" }, verification: "NOT_RUN", errors: [{
			code: "WORKTREE_RESYNC_USAGE", message: "worktree resync requires --repo PATH and --reason BEAD",
			remediation: "Run omp-kit worktree resync --repo PATH --reason BEAD from a quiescent worktree.",
		}] };
	}
	let repo: string, head: string, status: string, git: Git;
	try {
		repo = realpathSync(repoPath);
		git = gitAt(repo);
		const top = await git(["rev-parse", "--show-toplevel"]);
		if (realpathSync(top.slice(0, -1)) !== repo) throw new Error("--repo must name the worktree root");
		head = (await git(["rev-parse", "--verify", "HEAD^{commit}"])).trimEnd();
		status = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"]);
	} catch (error) {
		return { code: 1, data: { overall: "REFUSED" }, verification: "UNVERIFIED", errors: [{
			code: "WORKTREE_RESYNC_INSPECTION_FAILED", message: errorText(error), remediation: "Pass a readable Git worktree root with a commit at HEAD; no paths were changed.",
		}] };
	}

	const restored: string[] = [], refused: Refused[] = [], candidates: Candidate[] = [];
	const warnings: string[] = [];
	let approved = new Map<string, boolean>();
	if (status !== "") {
		try { approved = await approvals(git, head); }
		catch (error) { warnings.push(`Ignoring invalid or unreadable HEAD ${RECEIPT}: ${errorText(error)}`); }
	}
	for (const row of status.split("\0")) {
		if (!row) continue;
		const path = row.slice(3);
		if (row.startsWith("?? ")) { refused.push({ path, reason: "untracked path; no tracked version to restore" }); continue; }
		if (row[0] !== " ") { refused.push({ path, reason: "staged or unmerged changes; resolve or save them first" }); continue; }
		try { candidates.push(await inspectPath(git, repo, path, approved.get(path) === true)); }
		catch (error) { refused.push({ path, reason: errorText(error) }); }
	}

	const need = new Set<string>();
	for (const { blob } of candidates) if (blob !== null) need.add(blob);
	let found = new Set<string>(), reachabilityError: string | undefined, headError: string | undefined;
	try { found = await referencedBlobs(git, need); }
	catch (error) { reachabilityError = `could not prove ref reachability: ${errorText(error)}`; }
	if (found.size > 0 || candidates.some(candidate => candidate.approved)) {
		try {
			if ((await git(["rev-parse", "--verify", "HEAD^{commit}"])).trimEnd() !== head) throw new Error("HEAD moved during inspection; run again");
		} catch (error) { headError = errorText(error); }
	}
	for (const candidate of candidates) {
		const { path, blob, approved, stamp: checked } = candidate;
		if (!approved && (blob === null || !found.has(blob))) {
			refused.push({ path, reason: blob === null ? "worktree path is missing and has no keep-origin disposition"
				: reachabilityError ?? "current bytes are not reachable from a Git ref and have no keep-origin disposition" });
			continue;
		}
		try {
			if (headError) throw new Error(headError);
			if ((stamp(join(repo, path))?.identity ?? null) !== checked) throw new Error("changed after inspection; run again");
			await git(["restore", "--worktree", `--source=${head}`, "--", path]);
			restored.push(path);
		} catch (error) { refused.push({ path, reason: errorText(error) }); }
	}
	const overall = refused.length ? "REFUSED" : restored.length ? "RESTORED" : "CLEAN";
	const text = [`worktree resync: ${restored.length} restored, ${refused.length} refused (${reason})`,
		...refused.map(({ path, reason }) => `refused ${JSON.stringify(path)}: ${reason}`)].join("\n");
	return { code: refused.length ? 1 : 0, data: { overall, repo, head, reason, restored, refused, text }, warnings, verification: "PERFORMED" };
}

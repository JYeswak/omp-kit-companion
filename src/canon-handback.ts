/**
 * CANONHAND1 (ompkit-5oj4z): return the canonical shared checkout to main without
 * discarding a foreign seat's work. The act writes an owned checkpoint holding the
 * raw index, staged and unstaged full-index patches, and an untracked paths list plus
 * archive, each bound by sha256 in one manifest. HEAD returns to main only after every
 * uncommitted foreign path is covered by a verified artifact; otherwise the refusal
 * names the exact uncovered path and leaves HEAD, the index and the worktree untouched.
 */
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { runSync } from "./kitlib/run.ts";
import { previewText } from "../extensions/secret-output-guard.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";

const GIT_TIMEOUT_MS = 30_000;
const MAX_GIT_BYTES = 64 * 1024 * 1024;

type GitOutcome = { code: number; bytes: Buffer; text: string; err: string; unavailable: boolean };

function gitEnvironment(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (value !== undefined) env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

function git(repo: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): GitOutcome {
	const run = runSync(["git", ...args], {
		cwd: repo, env: gitEnvironment(), deadline_s: timeoutMs / 1000, max_output_bytes: MAX_GIT_BYTES,
	});
	const bytes = Buffer.from(run.stdout);
	return {
		code: run.rc ?? 1, bytes, text: bytes.toString("utf8"), err: new TextDecoder().decode(run.stderr),
		unavailable: run.timed_out || run.killed || run.truncated || run.total_truncated,
	};
}

function sha256(bytes: Buffer | string): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function refusal(code: string, message: string, remediation: string, data: Record<string, unknown> = {}): CliResult {
	return {
		code: 1,
		data: {
			overall: "REFUSED", checkout: null, branch: null, main: "main", before: null, after: null,
			preserved_paths: [], branch_committed_paths: [], uncovered_path: null, uncovered_paths: [], checkpoint: null,
			...data,
		},
		errors: [{ code, message, remediation }],
		verification: "NOT_RUN",
	};
}

function pathsFromNul(bytes: Buffer): string[] {
	const text = bytes.toString("utf8");
	if (text.length === 0) return [];
	return [...new Set(text.split("\0").filter((path) => path.length > 0))].sort();
}

function unmergedPathsFromNul(bytes: Buffer): string[] {
	const found = new Set<string>();
	for (const entry of bytes.toString("utf8").split("\0")) {
		if (entry.length === 0) continue;
		const tab = entry.indexOf("\t");
		if (tab >= 0 && tab + 1 < entry.length) found.add(entry.slice(tab + 1));
	}
	return [...found].sort();
}

function safeRepoPath(repo: string, path: string): string | null {
	if (path.length === 0 || path.startsWith("/") || path.includes("\0")) return null;
	const full = resolve(repo, path);
	const rel = relative(repo, full);
	if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) return null;
	return full;
}

type TarEntry = { path: string; type: "file" | "symlink"; mode: number; mtime: number; data?: Buffer; link?: string };

function splitUstarPath(path: string): { name: string; prefix: string } | null {
	if (Buffer.byteLength(path, "utf8") <= 100) return { name: path, prefix: "" };
	for (let index = path.length - 1; index > 0; index--) {
		if (path[index] !== "/") continue;
		const prefix = path.slice(0, index);
		const name = path.slice(index + 1);
		if (prefix.length === 0 || name.length === 0) continue;
		if (Buffer.byteLength(name, "utf8") <= 100 && Buffer.byteLength(prefix, "utf8") <= 155) return { name, prefix };
	}
	return null;
}

function writeField(target: Buffer, offset: number, width: number, value: string): boolean {
	const bytes = Buffer.from(value, "utf8");
	if (bytes.length > width) return false;
	bytes.copy(target, offset);
	return true;
}

function octalField(target: Buffer, offset: number, width: number, value: number): boolean {
	if (!Number.isSafeInteger(value) || value < 0) return false;
	const digits = value.toString(8);
	if (digits.length > width - 1) return false;
	target.write(`${digits.padStart(width - 1, "0")}\0`, offset, width, "ascii");
	return true;
}

function ustarHeader(entry: TarEntry): Buffer | null {
	const split = splitUstarPath(entry.path);
	if (split === null) return null;
	const header = Buffer.alloc(512);
	if (!writeField(header, 0, 100, split.name)) return null;
	if (!octalField(header, 100, 8, entry.mode)) return null;
	if (!octalField(header, 108, 8, 0)) return null;
	if (!octalField(header, 116, 8, 0)) return null;
	if (!octalField(header, 124, 12, entry.type === "file" ? entry.data?.length ?? 0 : 0)) return null;
	if (!octalField(header, 136, 12, entry.mtime)) return null;
	header.fill(0x20, 148, 156);
	header[156] = entry.type === "symlink" ? 0x32 : 0x30;
	if (entry.type === "symlink" && !writeField(header, 157, 100, entry.link ?? "")) return null;
	if (!writeField(header, 257, 6, "ustar\0")) return null;
	if (!writeField(header, 263, 2, "00")) return null;
	if (!octalField(header, 329, 8, 0)) return null;
	if (!octalField(header, 337, 8, 0)) return null;
	if (split.prefix.length > 0 && !writeField(header, 345, 155, split.prefix)) return null;
	let checksum = 0;
	for (let index = 0; index < header.length; index++) checksum += header[index]!;
	header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
	return header;
}

type UntrackedRecord = { path: string; kind: "file" | "symlink"; mode: number; mtime: number; size: number; sha256: string; link?: string };

function buildUntrackedArchive(repo: string, paths: readonly string[]): { bytes: Buffer; unsupported: string | null; records: UntrackedRecord[] } {
	const fail = (path: string) => ({ bytes: Buffer.alloc(0), unsupported: path, records: [] as UntrackedRecord[] });
	const entries: TarEntry[] = [];
	const records: UntrackedRecord[] = [];
	for (const path of paths) {
		const full = safeRepoPath(repo, path);
		if (full === null) return fail(path);
		let stat;
		try {
			stat = lstatSync(full);
		} catch {
			return fail(path);
		}
		const mode = stat.mode & 0o7777;
		const mtime = Math.floor(stat.mtimeMs / 1000);
		if (stat.isSymbolicLink()) {
			let link: string;
			try {
				link = readlinkSync(full);
			} catch {
				return fail(path);
			}
			if (Buffer.byteLength(link, "utf8") > 100) return fail(path);
			entries.push({ path, type: "symlink", mode, mtime, link });
			records.push({ path, kind: "symlink", mode, mtime, size: Buffer.byteLength(link, "utf8"), sha256: sha256(link), link });
		} else if (stat.isFile()) {
			let data: Buffer;
			try {
				data = readFileSync(full);
			} catch {
				return fail(path);
			}
			entries.push({ path, type: "file", mode, mtime, data });
			records.push({ path, kind: "file", mode, mtime, size: data.length, sha256: sha256(data) });
		} else {
			return fail(path);
		}
	}
	const chunks: Buffer[] = [];
	for (const entry of entries) {
		const header = ustarHeader(entry);
		if (header === null) return fail(entry.path);
		chunks.push(header);
		if (entry.type === "file" && entry.data !== undefined) {
			chunks.push(entry.data);
			const remainder = entry.data.length % 512;
			if (remainder !== 0) chunks.push(Buffer.alloc(512 - remainder));
		}
	}
	chunks.push(Buffer.alloc(1024));
	return { bytes: Buffer.concat(chunks), unsupported: null, records };
}

function untrackedMatchesCapture(full: string, record: UntrackedRecord): boolean {
	try {
		const stat = lstatSync(full);
		if (record.kind === "symlink") {
			if (!stat.isSymbolicLink()) return false;
			const link = readlinkSync(full);
			return link === record.link && Buffer.byteLength(link, "utf8") === record.size && sha256(link) === record.sha256;
		}
		if (!stat.isFile() || stat.size !== record.size) return false;
		const data = readFileSync(full);
		return data.length === record.size && sha256(data) === record.sha256;
	} catch {
		return false;
	}
}

type Artifact = { file: string; sha256: string; bytes: number };

function uniqueSorted(paths: readonly string[]): string[] {
	return [...new Set(paths)].sort();
}

export async function canonHandbackCommand(invoked: ParsedCommand): Promise<CliResult> {
	if (!invoked.flags.has("--apply")) {
		return refusal("CANON_HANDBACK_APPLY_REQUIRED", "canon-handback moves the shared canonical checkout and requires --apply",
			"Inspect the branch and foreign paths, then pass --apply --yes; nothing was changed.");
	}
	if (!invoked.flags.has("--yes")) {
		return refusal("CANON_HANDBACK_UNCONFIRMED", "canon-handback needs --yes to move HEAD from the foreign branch to main",
			"Re-run with --apply --yes; nothing was changed.");
	}
	const repoArg = invoked.flags.get("--repo");
	if (repoArg !== undefined && (typeof repoArg !== "string" || repoArg.trim().length === 0)) {
		return refusal("CANON_HANDBACK_REPO_REQUIRED", "--repo needs a repository path", "Pass --repo PATH or run from the canonical checkout; nothing was changed.");
	}
	const start = typeof repoArg === "string" ? resolve(repoArg) : process.cwd();
	const top = git(start, ["rev-parse", "--show-toplevel"]);
	if (top.code !== 0 || top.unavailable) {
		return refusal("CANON_HANDBACK_REPOSITORY_REQUIRED", "The current directory is not inside a readable Git repository",
			"Run canon-handback from the canonical repository or pass --repo PATH.");
	}
	let repo: string;
	try {
		repo = realpathSync(top.text.trim());
	} catch {
		return refusal("CANON_HANDBACK_REPOSITORY_REQUIRED", `The repository root ${top.text.trim()} cannot be resolved`,
			"Repair the repository path and retry.");
	}
	const gitDirResult = git(repo, ["rev-parse", "--absolute-git-dir"]);
	const commonResult = git(repo, ["rev-parse", "--git-common-dir"]);
	if (gitDirResult.code !== 0 || commonResult.code !== 0 || gitDirResult.unavailable || commonResult.unavailable) {
		return refusal("CANON_HANDBACK_CANONICAL_REQUIRED", "The repository's Git directory could not be read",
			"Repair the Git repository before retrying; nothing was changed.");
	}
	let gitDir: string;
	try {
		gitDir = realpathSync(gitDirResult.text.trim());
	} catch {
		gitDir = resolve(repo, gitDirResult.text.trim());
	}
	const commonRaw = commonResult.text.trim();
	const commonDir = isAbsolute(commonRaw) ? resolve(commonRaw) : resolve(repo, commonRaw);
	if (gitDir !== commonDir) {
		return refusal("CANON_HANDBACK_CANONICAL_REQUIRED", "canon-handback requires the primary shared checkout, not a linked worktree",
			"Run canon-handback from the canonical shared checkout; nothing was changed.");
	}
	const branchResult = git(repo, ["symbolic-ref", "--quiet", "HEAD"]);
	const branchRef = branchResult.text.trim();
	if (branchResult.code !== 0 || branchResult.unavailable || !branchRef.startsWith("refs/heads/")) {
		return refusal("CANON_HANDBACK_BRANCH_REQUIRED", "canon-handback requires a local branch checkout; HEAD is detached or unreadable",
			"Check out the foreign branch locally or repair HEAD before retrying; nothing was changed.");
	}
	const branchName = branchRef.slice("refs/heads/".length);
	const mainRef = "refs/heads/main";
	const mainResult = git(repo, ["rev-parse", "--verify", `${mainRef}^{commit}`]);
	if (mainResult.code !== 0 || mainResult.unavailable || mainResult.text.trim().length === 0) {
		return refusal("CANON_HANDBACK_MAIN_MISSING", "Local main has no readable commit",
			"Repair local main before retrying; nothing was changed.", { checkout: repo, branch: branchName, before: null });
	}
	const mainSha = mainResult.text.trim();
	const headResult = git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]);
	if (headResult.code !== 0 || headResult.unavailable || headResult.text.trim().length === 0) {
		return refusal("CANON_HANDBACK_HEAD_UNREADABLE", "The current branch has no readable commit",
			"Repair the branch before retrying; nothing was changed.", { checkout: repo, branch: branchName });
	}
	const headSha = headResult.text.trim();
	if (branchRef === mainRef) {
		return {
			code: 0,
			data: {
				overall: "ALREADY_MAIN", checkout: repo, branch: branchName, main: "main", before: headSha, after: headSha,
				preserved_paths: [], branch_committed_paths: [], uncovered_path: null, uncovered_paths: [], checkpoint: null,
			},
			verification: "PERFORMED",
		};
	}
	type InspectOutcome = { ok: true; result: GitOutcome } | { ok: false; failure: CliResult };
	const inspect = (args: string[], label: string): InspectOutcome => {
		const result = git(repo, args);
		if (result.code !== 0 || result.unavailable) {
			return { ok: false, failure: refusal("CANON_HANDBACK_INSPECT_FAILED",
				`${label} could not be read (git exit ${result.code}${result.unavailable ? ", unavailable" : ""}): ${previewText(result.err.trim(), 300)}`,
				"Repair the Git index or worktree before retrying; nothing was changed.", { checkout: repo, branch: branchName, before: headSha }) };
		}
		return { ok: true, result };
	};
	const stagedRead = inspect(["diff", "--cached", "--name-only", "-z", "--no-renames", "HEAD", "--"], "The staged path list");
	if (!stagedRead.ok) return stagedRead.failure;
	const unstagedRead = inspect(["diff", "--name-only", "-z", "--no-renames", "--"], "The unstaged path list");
	if (!unstagedRead.ok) return unstagedRead.failure;
	const untrackedRead = inspect(["ls-files", "--others", "--exclude-standard", "-z"], "The untracked path list");
	if (!untrackedRead.ok) return untrackedRead.failure;
	const unmergedRead = inspect(["ls-files", "--unmerged", "-z"], "The unmerged path list");
	if (!unmergedRead.ok) return unmergedRead.failure;
	const branchCommittedRead = inspect(["diff", "--name-only", "-z", "--no-renames", `${mainRef}...HEAD`, "--"], "The branch-committed path list");
	if (!branchCommittedRead.ok) return branchCommittedRead.failure;
	const staged = pathsFromNul(stagedRead.result.bytes);
	const unstaged = pathsFromNul(unstagedRead.result.bytes);
	const untracked = pathsFromNul(untrackedRead.result.bytes);
	const unmerged = unmergedPathsFromNul(unmergedRead.result.bytes);
	const branchCommitted = pathsFromNul(branchCommittedRead.result.bytes);
	const foreignPaths = uniqueSorted([...staged, ...unstaged, ...untracked, ...unmerged]);

	const stagedPatch = git(repo, ["diff", "--cached", "--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-color", "HEAD", "--"]);
	const unstagedPatch = git(repo, ["diff", "--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-color", "--"]);
	const indexPath = git(repo, ["rev-parse", "--git-path", "index"]);
	if (stagedPatch.code !== 0 || stagedPatch.unavailable || unstagedPatch.code !== 0 || unstagedPatch.unavailable
		|| indexPath.code !== 0 || indexPath.unavailable || indexPath.text.trim().length === 0) {
		const uncovered = foreignPaths[0] ?? null;
		return refusal("CANON_HANDBACK_UNCOVERED", uncovered === null
			? "The owned checkpoint could not be captured because Git could not produce its index or patches"
			: `Uncovered foreign path: ${uncovered}`,
			`No checkpoint was written and HEAD stayed on ${branchName}. Repair the Git index or worktree and retry.`,
			{ checkout: repo, branch: branchName, before: headSha, after: headSha, preserved_paths: foreignPaths,
				branch_committed_paths: branchCommitted, uncovered_path: uncovered, uncovered_paths: uncovered === null ? [] : foreignPaths });
	}
	const indexFile = isAbsolute(indexPath.text.trim()) ? indexPath.text.trim() : resolve(repo, indexPath.text.trim());
	let indexBytes: Buffer;
	try {
		indexBytes = readFileSync(indexFile);
	} catch {
		const uncovered = foreignPaths[0] ?? null;
		return refusal("CANON_HANDBACK_UNCOVERED", uncovered === null
			? `The raw Git index ${indexFile} could not be read`
			: `Uncovered foreign path: ${uncovered}`,
			`No checkpoint was written and HEAD stayed on ${branchName}. Repair the index and retry.`,
			{ checkout: repo, branch: branchName, before: headSha, after: headSha, preserved_paths: foreignPaths,
				branch_committed_paths: branchCommitted, uncovered_path: uncovered, uncovered_paths: uncovered === null ? [] : foreignPaths });
	}
	const archive = buildUntrackedArchive(repo, untracked);
	if (archive.unsupported !== null) {
		return refusal("CANON_HANDBACK_UNCOVERED", `Uncovered foreign path: ${archive.unsupported}`,
			`The untracked path cannot be archived by the owned checkpoint; HEAD stayed on ${branchName}. Move or commit that path and retry.`,
			{ checkout: repo, branch: branchName, before: headSha, after: headSha, preserved_paths: foreignPaths,
				branch_committed_paths: branchCommitted, uncovered_path: archive.unsupported, uncovered_paths: [archive.unsupported] });
	}
	const untrackedListBytes = Buffer.from(untracked.length > 0 ? `${untracked.join("\0")}\0` : "", "utf8");
	const checkpointRoot = join(gitDir, "omp-kit", "canon-handback");
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const checkpointDir = join(checkpointRoot, `${stamp}-${randomUUID().slice(0, 8)}`);
	const checkpointContext = { checkout: repo, branch: branchName, before: headSha };
	const uncoveredRefusal = (uncovered: string[], dir: string | null): CliResult => {
		const first = uncovered[0] ?? null;
		const message = first === null ? "The owned checkpoint could not be written"
			: uncovered.length === 1 ? `Uncovered foreign path: ${first}`
			: `Uncovered foreign paths (${uncovered.length}): ${uncovered.slice(0, 5).join(", ")}${uncovered.length > 5 ? ", ..." : ""}`;
		return refusal("CANON_HANDBACK_UNCOVERED", message,
			`The owned checkpoint was not completed${dir === null ? "" : ` at ${dir}`}; HEAD stayed on ${branchName} and the worktree was left untouched. Repair the Git directory or the named path and retry.`,
			{ ...checkpointContext, after: headSha, preserved_paths: foreignPaths, branch_committed_paths: branchCommitted,
				uncovered_path: first, uncovered_paths: uncovered, checkpoint: dir === null ? null : { dir } });
	};
	try {
		mkdirSync(checkpointDir, { recursive: true, mode: 0o700 });
	} catch {
		return uncoveredRefusal(foreignPaths, null);
	}
	const captured = new Map<string, Buffer>([
		["index", indexBytes], ["staged_patch", stagedPatch.bytes], ["unstaged_patch", unstagedPatch.bytes],
		["untracked_list", untrackedListBytes], ["untracked_archive", archive.bytes],
	]);
	const fileNames: Record<string, string> = {
		index: "index", staged_patch: "staged.patch", unstaged_patch: "unstaged.patch",
		untracked_list: "untracked.list", untracked_archive: "untracked.tar",
	};
	const artifacts: Record<string, Artifact> = {};
	try {
		for (const [key, bytes] of captured) {
			const file = fileNames[key]!;
			writeFileSync(join(checkpointDir, file), bytes, { mode: 0o600 });
			artifacts[key] = { file, sha256: sha256(bytes), bytes: bytes.length };
		}
	} catch {
		try { rmSync(checkpointDir, { recursive: true, force: true }); } catch { /* best-effort cleanup of our own new dir */ }
		return uncoveredRefusal(foreignPaths, null);
	}
	const pathRows: { path: string; kind: string; artifacts: string[] }[] = [];
	for (const path of staged) pathRows.push({ path, kind: "staged", artifacts: ["index", "staged_patch"] });
	for (const path of unstaged) pathRows.push({ path, kind: "unstaged", artifacts: ["unstaged_patch"] });
	for (const path of untracked) pathRows.push({ path, kind: "untracked", artifacts: ["untracked_list", "untracked_archive"] });
	for (const path of unmerged) pathRows.push({ path, kind: "unmerged", artifacts: ["index"] });
	for (const path of branchCommitted) pathRows.push({ path, kind: "branch_committed", artifacts: ["branch_ref"] });
	const manifest = {
		version: 1, created_at: new Date().toISOString(), checkout: repo, branch: branchName, branch_ref: branchRef,
		head: headSha, main: "main", main_ref: mainRef, main_sha: mainSha, artifacts, paths: pathRows,
		untracked_records: archive.records,
		preserved_paths: foreignPaths, branch_committed_paths: branchCommitted,
	};
	const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
	const manifestSha = sha256(manifestBytes);
	try {
		writeFileSync(join(checkpointDir, "manifest.json"), manifestBytes, { mode: 0o600 });
		writeFileSync(join(checkpointDir, "manifest.sha256"), `${manifestSha}\n`, { mode: 0o600 });
	} catch {
		try { rmSync(checkpointDir, { recursive: true, force: true }); } catch { /* best-effort cleanup of our own new dir */ }
		return uncoveredRefusal(foreignPaths, null);
	}
	const artifactOkay: Record<string, boolean> = {};
	for (const [key, record] of Object.entries(artifacts)) {
		try {
			const readBack = readFileSync(join(checkpointDir, record.file));
			artifactOkay[key] = readBack.length === record.bytes && sha256(readBack) === record.sha256;
		} catch {
			artifactOkay[key] = false;
		}
	}
	let manifestOkay = false;
	try {
		manifestOkay = sha256(readFileSync(join(checkpointDir, "manifest.json"))) === manifestSha;
	} catch {
		manifestOkay = false;
	}
	const uncovered: string[] = [];
	const addUncovered = (path: string) => {
		if (!uncovered.includes(path)) uncovered.push(path);
	};
	if (!manifestOkay) {
		for (const path of foreignPaths) addUncovered(path);
	} else {
		for (const path of staged) if (!(artifactOkay.index && artifactOkay.staged_patch)) addUncovered(path);
		for (const path of unstaged) if (!artifactOkay.unstaged_patch) addUncovered(path);
		for (const path of untracked) if (!(artifactOkay.untracked_list && artifactOkay.untracked_archive)) addUncovered(path);
		for (const path of unmerged) if (!artifactOkay.index) addUncovered(path);
	}
	if (uncovered.length > 0) {
		uncovered.sort();
		try { rmSync(checkpointDir, { recursive: true, force: true }); } catch { /* best-effort cleanup of our own new dir */ }
		return uncoveredRefusal(uncovered, null);
	}
	const checkpointSummary = {
		dir: checkpointDir, manifest: "manifest.json", manifest_sha256: manifestSha, artifacts,
		preserved_paths: foreignPaths, branch_committed_paths: branchCommitted, branch: branchName,
		branch_ref: branchRef, branch_head: headSha, main_sha: mainSha,
	};
	const untrackedRecords = new Map(archive.records.map((record) => [record.path, record]));
	const changedUntracked = (paths: readonly string[]): string[] => {
		const changed: string[] = [];
		for (const path of paths) {
			const record = untrackedRecords.get(path);
			const full = safeRepoPath(repo, path);
			if (record === undefined || full === null || !untrackedMatchesCapture(full, record)) changed.push(path);
		}
		return changed;
	};
	const untrackedRefusal = (changed: string[], after: string | null): CliResult => {
		const first = changed[0] ?? null;
		const message = changed.length === 1
			? `Untracked path changed after checkpoint capture: ${first}`
			: `Untracked paths changed after checkpoint capture (${changed.length}): ${changed.slice(0, 5).join(", ")}${changed.length > 5 ? ", ..." : ""}`;
		return {
			code: 1,
			data: {
				overall: "REFUSED", checkout: repo, branch: branchName, main: "main", before: headSha, after,
				preserved_paths: foreignPaths, branch_committed_paths: branchCommitted, uncovered_path: first, uncovered_paths: changed,
				checkpoint: checkpointSummary,
			},
			errors: [{ code: "CANON_HANDBACK_UNTRACKED_CHANGED", message,
				remediation: `The changed path was left untouched and the checkpoint at ${checkpointDir} retains the captured bytes; inspect it before retrying.` }],
			verification: "UNVERIFIED",
		};
	};
	const changedBeforeSwitch = changedUntracked(untracked);
	if (changedBeforeSwitch.length > 0) return untrackedRefusal(changedBeforeSwitch, headSha);
	const switched = git(repo, ["-c", "core.hooksPath=/dev/null", "switch", "--force", "main"]);
	if (switched.code !== 0 || switched.unavailable) {
		return {
			code: 1,
			data: {
				overall: "REFUSED", checkout: repo, branch: branchName, main: "main", before: headSha, after: null,
				preserved_paths: foreignPaths, branch_committed_paths: branchCommitted, uncovered_path: null, uncovered_paths: [],
				checkpoint: checkpointSummary,
			},
			errors: [{ code: "CANON_HANDBACK_SWITCH_FAILED",
				message: `git switch --force main failed (exit ${switched.code}): ${previewText(switched.err.trim(), 300)}`,
				remediation: `The checkpoint at ${checkpointDir} preserves every foreign path; inspect the Git refusal and retry.` }],
			verification: "UNVERIFIED",
		};
	}
	const afterBranch = git(repo, ["symbolic-ref", "--quiet", "HEAD"]);
	const afterHead = git(repo, ["rev-parse", "--verify", "HEAD^{commit}"]);
	if (afterBranch.code !== 0 || afterBranch.text.trim() !== mainRef || afterHead.code !== 0 || afterHead.text.trim() !== mainSha) {
		return {
			code: 1,
			data: {
				overall: "REFUSED", checkout: repo, branch: branchName, main: "main", before: headSha, after: afterHead.text.trim() || null,
				preserved_paths: foreignPaths, branch_committed_paths: branchCommitted, uncovered_path: null, uncovered_paths: [],
				checkpoint: checkpointSummary,
			},
			errors: [{ code: "CANON_HANDBACK_SWITCH_UNVERIFIED",
				message: `After the switch HEAD read ${afterBranch.text.trim() || "unreadable"} at ${afterHead.text.trim() || "unreadable"}, not ${mainRef} at ${mainSha}`,
				remediation: `The checkpoint at ${checkpointDir} preserves every foreign path; inspect HEAD before retrying.` }],
			verification: "UNVERIFIED",
		};
	}
	const trackedResult = git(repo, ["ls-files", "-z"]);
	if (trackedResult.code === 0 && !trackedResult.unavailable) {
		const trackedAfter = new Set(pathsFromNul(trackedResult.bytes));
		const removable = untracked.filter((path) => !trackedAfter.has(path));
		const changedAfterSwitch = changedUntracked(removable);
		if (changedAfterSwitch.length > 0) return untrackedRefusal(changedAfterSwitch, mainSha);
		for (const path of removable) {
			const record = untrackedRecords.get(path);
			const full = safeRepoPath(repo, path);
			if (record === undefined || full === null || !untrackedMatchesCapture(full, record)) {
				return untrackedRefusal([path], mainSha);
			}
			try {
				const stat = lstatSync(full);
				if (stat.isFile() || stat.isSymbolicLink()) unlinkSync(full);
			} catch { /* the file vanished before the unlink; no newer bytes were removed */ }
		}
	}
	return {
		code: 0,
		data: {
			overall: "HANDED_BACK", checkout: repo, branch: branchName, main: "main", before: headSha, after: mainSha,
			preserved_paths: foreignPaths, branch_committed_paths: branchCommitted, uncovered_path: null, uncovered_paths: [],
			checkpoint: checkpointSummary,
		},
		verification: "PERFORMED",
	};
}

const canonHandbackData: DataSchema = {
	type: "object",
	required: ["overall", "checkout", "branch", "main", "preserved_paths", "checkpoint"],
	properties: {
		overall: { enum: ["HANDED_BACK", "ALREADY_MAIN", "REFUSED"] },
		checkout: { type: ["string", "null"] }, branch: { type: ["string", "null"] }, main: { type: "string" },
		before: { type: ["string", "null"] }, after: { type: ["string", "null"] },
		preserved_paths: { type: "array", items: { type: "string" } },
		branch_committed_paths: { type: "array", items: { type: "string" } },
		uncovered_path: { type: ["string", "null"] },
		uncovered_paths: { type: "array", items: { type: "string" } },
		checkpoint: { type: ["object", "null"] },
	},
};

export const CANON_HANDBACK_COMMAND: Command = {
	name: "canon-handback",
	description: "Return the canonical shared checkout to main after writing and verifying an owned checkpoint of foreign index, patches and untracked work",
	usage: "canon-handback --apply --yes [--repo PATH]",
	flags: [
		{ name: "--apply", description: "Write the owned checkpoint and return HEAD to main only when every foreign path is covered" },
		{ name: "--yes", description: "Confirm the branch return in noninteractive mode" },
		{ name: "--repo", value: "PATH", description: "Canonical repository to hand back; defaults to the current directory" },
	],
	example: "omp-kit canon-handback --apply --yes --json",
	runnable: false,
	mutation: true,
	dataSchema: canonHandbackData,
};

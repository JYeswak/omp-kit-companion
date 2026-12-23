// LANDREVIEWDIFF1 (ompkit-wkv8c): the reviewer's diff in `land --checkout ... --review auto`
// includes added, deleted, binary and committed-in-checkout files. A missing side diffs
// against `/dev/null`, the stray `land-review-<bead>.md` refusal file stays in the checkout
// but is never a touched path, and an empty diff is refused before any reviewer spawns.
import { chmodSync, existsSync, lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync as kitlibRunSync, type RunResult } from "./kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "./kitlib/tmp.ts";
import { diffOvnfsCheckout } from "./ovnfs-checkouts.ts";

export type LandpipeTouched = { path: string; status: string };
export const LANDPIPE_DIFF_BYTES = 96 * 1024;
export const LANDPIPE_EMPTY_DIFF = "(empty diff: touched paths carry no byte change against shared main)";
const GIT_DEADLINE_S = 30;
const GIT_OUTPUT_BYTES = 8 * 1024 * 1024;
const REVIEW_FILE = /^land-review-[^/]+\.md$/;

function gitEnvironment(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (value !== undefined) env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

function runGit(cwd: string, args: string[], maxOutputBytes = GIT_OUTPUT_BYTES): RunResult | null {
	try {
		return kitlibRunSync(["git", ...args], { cwd, env: gitEnvironment(), deadline_s: GIT_DEADLINE_S, max_output_bytes: maxOutputBytes });
	} catch {
		return null;
	}
}

function stdoutText(run: RunResult): string {
	return new TextDecoder().decode(run.stdout);
}

function isOctalDigit(ch: string): boolean {
	return ch >= "0" && ch <= "7";
}

/** Git quotes paths with spaces and escapes in porcelain output; restore the raw checkout path. */
export function unquoteGitPath(raw: string): string {
	const text = raw.trim();
	if (text.length < 2 || !text.startsWith('"') || !text.endsWith('"')) return text;
	const bytes: number[] = [];
	const body = text.slice(1, -1);
	for (let i = 0; i < body.length; i++) {
		const ch = body[i] ?? "";
		if (ch !== "\\" || i + 1 >= body.length) {
			for (const byte of Buffer.from(ch, "utf8")) bytes.push(byte);
			continue;
		}
		const next = body[i + 1] ?? "";
		if (next === "n") { bytes.push(0x0a); i++; }
		else if (next === "t") { bytes.push(0x09); i++; }
		else if (next === "\\" || next === '"') { for (const byte of Buffer.from(next, "utf8")) bytes.push(byte); i++; }
		else if (next >= "0" && next <= "7" && i + 4 <= body.length && isOctalDigit(body[i + 1] ?? "") && isOctalDigit(body[i + 2] ?? "") && isOctalDigit(body[i + 3] ?? "")) { bytes.push(parseInt(body.slice(i + 1, i + 4), 8)); i += 3; }
		else { for (const byte of Buffer.from(next, "utf8")) bytes.push(byte); i++; }
	}
	return Buffer.from(bytes).toString("utf8");
}

/** The shared main merge-base inside the checkout: origin/main when it resolves, else main. */
function committedBase(checkout: string): string | null {
	for (const ref of ["refs/remotes/origin/main", "main"]) {
		const resolved = runGit(checkout, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
		if (!resolved || resolved.rc !== 0 || resolved.timed_out || resolved.killed) continue;
		const tip = stdoutText(resolved).trim();
		if (tip.length === 0) continue;
		const base = runGit(checkout, ["merge-base", tip, "HEAD"]);
		if (!base || base.rc !== 0 || base.timed_out || base.killed) continue;
		const sha = stdoutText(base).trim();
		if (sha.length > 0) return sha;
		return null;
	}
	return null;
}

/** Touched paths in the checkout from git status plus commits inside the checkout. */
function gitTouched(checkout: string): { touched: LandpipeTouched[]; renamed: string[]; outOfTree: string[] } | null {
	const touched: LandpipeTouched[] = [];
	const renamed: string[] = [];
	const outOfTree: string[] = [];
	const seen = new Set<string>();
	const take = (path: string, status: string, raw: string): void => {
		if (path.length === 0) return;
		if (path.includes("..") || path.startsWith("/")) { outOfTree.push(raw); return; }
		if (REVIEW_FILE.test(path)) return;
		if (seen.has(path)) return;
		seen.add(path);
		touched.push({ path, status });
	};
	const status = runGit(checkout, ["status", "--porcelain", "--untracked-files=all", "--", "."]);
	if (!status || status.rc !== 0 || status.timed_out || status.killed) return null;
	for (const line of stdoutText(status).split("\n")) {
		if (line.length < 4) continue;
		const code = line.slice(0, 2);
		const rawText = line.slice(3).trim();
		if (rawText.length === 0) continue;
		const arrow = rawText.indexOf(" -> ");
		if (arrow >= 0 || code[0] === "R") { renamed.push(rawText); continue; }
		const raw = unquoteGitPath(rawText);
		take(raw, code.trim().length > 0 ? code.trim() : "M", raw);
	}
	const base = committedBase(checkout);
	if (base !== null) {
		const committed = runGit(checkout, ["diff", "--name-status", "--no-color", `${base}..HEAD`]);
		if (committed && committed.rc === 0 && !committed.timed_out && !committed.killed) {
			for (const line of stdoutText(committed).split("\n")) {
				if (line.length === 0) continue;
				const fields = line.split("\t");
				const code = (fields[0] ?? "").slice(0, 1);
				if (code.length === 0) continue;
				if ((code === "R" || code === "C") && fields.length >= 3) { renamed.push(`${fields[1]} -> ${fields[2]}`); continue; }
				const path = unquoteGitPath(fields[1] ?? "");
				if (path.length === 0) continue;
				take(path, code, line);
			}
		}
	}
	return { touched, renamed, outOfTree };
}

/** Touched paths in the checkout, with renames and out-of-tree paths reported loudly instead of skipped. */
export function landpipeTouched(repo: string, checkout: string, name: string): { touched: LandpipeTouched[]; renamed: string[]; outOfTree: string[] } | null {
	const fromGit = gitTouched(checkout);
	if (fromGit !== null) return fromGit;
	const parsed = diffOvnfsCheckout(repo, name);
	if ("changes" in parsed) {
		const touched: LandpipeTouched[] = [];
		const outOfTree: string[] = [];
		for (const change of parsed.changes) {
			if (change.path.length === 0) continue;
			if (change.path.includes("..") || change.path.startsWith("/")) { outOfTree.push(change.path); continue; }
			if (REVIEW_FILE.test(change.path)) continue;
			touched.push({ path: change.path, status: change.status });
		}
		return { touched, renamed: [], outOfTree };
	}
	return null;
}

/** Bounded unified diff of the checkout's touched paths against the commit base (local HEAD), never the
 * worktree: the review lands the checkout bytes onto HEAD, so worktree edits must neither blind the
 * reviewer (identical edits read as empty) nor fabricate a diff. Either missing side diffs against /dev/null:
 * a path the base never carried diffs against /dev/null even when the shared worktree carries a same-named
 * file. Only an unresolvable base (no HEAD, an ls-tree failure or timeout, a symlink on either side, a
 * truncated or unreadable blob) keeps the historical worktree comparison. */
export function landpipeDiff(repo: string, checkout: string, touched: LandpipeTouched[]): string {
	const head = runGit(repo, ["rev-parse", "--verify", "HEAD^{commit}"]);
	const headSha = head !== null && head.rc === 0 && !head.timed_out && !head.killed ? stdoutText(head).trim() : "";
	let tmp: OwnedTmp | null = null;
	let side = 0;
	// The commit-base bytes for one path: the HEAD blob materialized beside the checkout with HEAD's
	// mode, so the diff names the base the commit will land on. A path the base never carried (clean
	// ls-tree with no entry) diffs against /dev/null. Only an unresolvable base (no HEAD, an ls-tree
	// failure or timeout, a symlink on either side, a truncated or unreadable blob) keeps the
	// historical worktree file or /dev/null.
	const baseSide = (entryPath: string, repoPath: string, repoExists: boolean, coExists: boolean): string | null => {
		if (headSha !== "") {
			let link = false;
			try { link = lstatSync(repoPath).isSymbolicLink(); } catch { link = false; }
			if (!link) {
				const tree = runGit(repo, ["ls-tree", headSha, "--", entryPath]);
				if (tree !== null && tree.rc === 0 && !tree.timed_out && !tree.killed) {
					const line = stdoutText(tree).trim();
					if (line.startsWith("120000 ")) {
						/* symlink in HEAD: keep the historical worktree comparison below */
					} else if (line === "") {
						if (coExists) return "/dev/null";
						if (repoExists) return repoPath;
						return null;
					} else {
						const blob = runGit(repo, ["show", `${headSha}:./${entryPath}`]);
						if (blob !== null && blob.rc === 0 && !blob.timed_out && !blob.killed && !blob.truncated) {
							try {
								tmp ??= ownedTmp("land-review-diff", { autoCleanup: false });
								const path = join(tmp.path, `${side++}.base`);
								writeFileSync(path, blob.stdout);
								if (line.startsWith("100755 ")) chmodSync(path, 0o755);
								else chmodSync(path, 0o644);
								return path;
							} catch { /* fall through to the historical side */ }
						}
					}
				}
			}
		}
		if (repoExists && coExists) return repoPath;
		if (coExists) return "/dev/null";
		if (repoExists) return repoPath;
		return null;
	};
	try {
		const parts: string[] = [];
		let bytes = 0;
		for (const entry of touched.slice(0, 50)) {
			if (bytes >= LANDPIPE_DIFF_BYTES) { parts.push("... (diff truncated: file cap reached)"); break; }
			const repoPath = join(repo, entry.path);
			const coPath = join(checkout, entry.path);
			const coExists = existsSync(coPath);
			const left = baseSide(entry.path, repoPath, existsSync(repoPath), coExists);
			if (left === null) continue;
			const right = coExists ? coPath : "/dev/null";
			const run = runGit(repo, ["diff", "--no-index", "--", left, right], LANDPIPE_DIFF_BYTES);
			if (!run || (run.rc !== 0 && run.rc !== 1)) continue;
			const text = stdoutText(run);
			if (text.length === 0) continue;
			const slice = text.slice(0, LANDPIPE_DIFF_BYTES - bytes);
			parts.push(slice);
			bytes += slice.length;
		}
		const text = parts.join("\n");
		return text.length > 0 ? text : LANDPIPE_EMPTY_DIFF;
	} finally {
		try { tmp?.cleanup(); } catch { /* best effort: the exit hook retries */ }
	}
}

/**
 * checkout-reap-landed: landed-content gate for the automatic checkout reaper
 * (ompkit-4ssfue.8). A checkout whose COMPLETE CONTENT is already on fresh main
 * may be removed after the idle bar even when its commits are not ancestors of
 * main (squashed or rebased work). Anything unprovable keeps the checkout.
 *
 * Tracked diff paths: worktree bytes must equal the fresh-main blob (absent in
 * both = landed; present only in the checkout, differing bytes, deleted locally
 * while present on main, or any unreadable side = not landed, fail closed).
 * Untracked paths are HARD KEEP and reported with size + whether the same path
 * exists byte-identical on fresh main. Ignored paths: a closed build/cache
 * allowlist plus empty unlocked tracker/cache lock files is archived with the
 * checkout; every other ignored path (including a regular .beads tree) is
 * private payload and forces a keep; a .beads symlink is not payload and is
 * skipped. An ignored scan that times out, truncates or fails is
 * `ignored-scan-unknown` and keeps the row.
 *
 * Git-private work also keeps the checkout: non-empty `git diff --cached` or
 * `git diff HEAD`, any stash entry, or a local ref tip (HEAD included) that is
 * private relative to the source repository and whose differing paths carry a
 * blob or mode not on fresh main. Tips the source already has (same name and
 * OID, or reachable from any source ref, e.g. copied branches) are not private.
 * Commits reachable only through the reflog may leave, because preservation
 * already bundles them with the checkout; unreadable private Git state fails
 * closed.
 */
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import { loadFactor } from "./kitlib/load.ts";
import { runSync } from "./kitlib/run.ts";
import type { RunResult } from "./kitlib/run.ts";
import { checkoutFileInsideRoot, isValidDiffPath } from "./ovnfs-checkouts.ts";
import { privateTipsRelativeToSource } from "./checkout-private-tips.ts";
import type { PrivateTip } from "./checkout-private-tips.ts";
import type { CheckoutDiffInput, CheckoutListRow } from "./checkout-reap.ts";

/**
 * CLOSED list of ignored paths that are generated build/cache output and may be
 * archived then removed. No other ignored path (var/, .beads/, videos/, any
 * unknown top-level path) is ever treated as reproducible cache.
 */
export const IGNORED_CACHE_ALLOWLIST: readonly string[] = [
	"node_modules/",
	"dist/",
	"build/",
	".next/",
	"target/",
	"coverage/",
	".cache/",
	"__pycache__/",
	".pytest_cache/",
	".mypy_cache/",
	".turbo/",
	".parcel-cache/",
];

const BEADS_LOCK_PATTERN = /^\.beads\/[^/]+\.lock$/;
const TREE_SCAN_FLOOR_S = 10;
const IGNORED_SCAN_FLOOR_S = 15;
const LOCK_PROBE_FLOOR_S = 5;
const MAIN_TREE_MAX_BYTES = 4 << 20;
const LIST_MAX_BYTES = 1 << 20;
const IGNORED_MAX_BYTES = 4 << 20;

export type IgnoredDisposition = "archived" | "keep";

export type IgnoredPathDecision = { path: string; disposition: IgnoredDisposition };

export type UntrackedReport = { path: string; size: number | null; onMain: boolean };

export type LandedContentResult = {
	landed: boolean;
	reason: string;
	ignored: IgnoredPathDecision[];
	untracked: UntrackedReport[];
};

export type LandedMainTree =
	| { ok: true; entries: Map<string, { mode: string; type: string; oid: string }> }
	| { ok: false };

export type LandedGitRunner = (
	cwd: string,
	args: string[],
	options: { deadline_s: number; max_output_bytes: number },
) => RunResult;

export type LandedContentOptions = {
	/** Fresh main tip already resolved by the caller; null = unresolvable, keep. */
	mainTip: string | null;
	runGit?: LandedGitRunner;
	mainTreeCache?: Map<string, LandedMainTree>;
	ignoredScanFloorS?: number;
};

function defaultGitRunner(cwd: string, args: string[], options: { deadline_s: number; max_output_bytes: number }): RunResult {
	return runSync(["git", "--no-replace-objects", "-C", cwd, ...args], { cwd, deadline_s: options.deadline_s, max_output_bytes: options.max_output_bytes });
}

function okRun(run: RunResult): boolean {
	return run.rc === 0 && !run.timed_out && !run.killed && !run.truncated;
}

function decode(run: RunResult): string {
	return new TextDecoder().decode(run.stdout);
}

function splitNul(text: string): string[] {
	return text.split("\0").filter((token) => token.length > 0);
}

function gitBlobOid(bytes: Buffer): string {
	return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function loadMainTree(
	source: string,
	tip: string,
	runGit: LandedGitRunner,
	cache?: Map<string, LandedMainTree>,
): LandedMainTree {
	const key = `${source}\0${tip}`;
	const hit = cache?.get(key);
	if (hit !== undefined) return hit;
	let result: LandedMainTree;
	try {
		const run = runGit(source, ["ls-tree", "-r", "-z", tip], {
			deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()),
			max_output_bytes: MAIN_TREE_MAX_BYTES,
		});
		result = okRun(run) ? parseMainTree(decode(run)) : { ok: false };
	} catch {
		result = { ok: false };
	}
	cache?.set(key, result);
	return result;
}

function parseMainTree(text: string): LandedMainTree {
	const entries = new Map<string, { mode: string; type: string; oid: string }>();
	for (const token of splitNul(text)) {
		const tab = token.indexOf("\t");
		if (tab < 0) return { ok: false };
		const [mode, type, oid] = token.slice(0, tab).split(" ");
		const path = token.slice(tab + 1);
		if (!mode || !type || !oid || !/^[0-9a-f]{40}$/.test(oid) || path.length === 0) return { ok: false };
		entries.set(path, { mode, type, oid });
	}
	return { ok: true, entries };
}

function safeCheckoutPath(root: string, rel: string): string | null {
	if (!isValidDiffPath(rel)) return null;
	const full = checkoutFileInsideRoot(root, rel);
	if (full === null) return null;
	let rootReal: string;
	try { rootReal = realpathSync(root); } catch { return null; }
	const parent = dirname(full);
	try {
		const parentReal = realpathSync(parent);
		if (parentReal !== rootReal && !parentReal.startsWith(`${rootReal}/`)) return null;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return full;
		return null;
	}
	return full;
}

type WorktreeRead =
	| { state: "absent" }
	| { state: "present"; kind: "file"; oid: string; executable: boolean }
	| { state: "present"; kind: "symlink"; oid: string }
	| { state: "present"; kind: "other"; oid: null }
	| { state: "error" };

function readWorktreePath(root: string, rel: string): WorktreeRead {
	const full = safeCheckoutPath(root, rel);
	if (full === null) return { state: "error" };
	let stat: Stats;
	try {
		stat = lstatSync(full);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
		return { state: "error" };
	}
	try {
		if (stat.isSymbolicLink()) {
			const target = readlinkSync(full);
			return { state: "present", kind: "symlink", oid: gitBlobOid(Buffer.from(target, "utf8")) };
		}
		if (stat.isFile()) {
			return {
				state: "present",
				kind: "file",
				oid: gitBlobOid(readFileSync(full)),
				executable: (stat.mode & 0o100) !== 0,
			};
		}
		return { state: "present", kind: "other", oid: null };
	} catch {
		return { state: "error" };
	}
}

function worktreeSize(root: string, rel: string): number | null {
	const full = safeCheckoutPath(root, rel);
	if (full === null) return null;
	try {
		const stat = lstatSync(full);
		if (stat.isFile()) return stat.size;
		if (stat.isSymbolicLink()) return Buffer.byteLength(readlinkSync(full), "utf8");
		return null;
	} catch {
		return null;
	}
}

function pathMatchesMain(
	root: string,
	entries: Map<string, { mode: string; type: string; oid: string }>,
	rel: string,
): { ok: boolean; reason: string } {
	const main = entries.get(rel);
	const read = readWorktreePath(root, rel);
	if (read.state === "error") return { ok: false, reason: "worktree-unreadable" };
	if (read.state === "absent") return main === undefined ? { ok: true, reason: "absent-both" } : { ok: false, reason: "deleted-locally-present-on-main" };
	if (main === undefined) return { ok: false, reason: "present-only-in-checkout" };
	if (main.type !== "blob") return { ok: false, reason: "main-not-blob" };
	if (read.kind === "other") return { ok: false, reason: "worktree-not-file" };
	const mainIsSymlink = main.mode === "120000";
	if (mainIsSymlink !== (read.kind === "symlink")) return { ok: false, reason: "kind-differs" };
	if (read.kind === "file" && (main.mode === "100755") !== read.executable) {
		return { ok: false, reason: "mode-differs" };
	}
	return read.oid === main.oid ? { ok: true, reason: "match" } : { ok: false, reason: "bytes-differ" };
}

function listPaths(
	cwd: string,
	args: string[],
	runGit: LandedGitRunner,
	options: { deadline_s: number; max_output_bytes: number },
): string[] | null {
	try {
		const run = runGit(cwd, args, options);
		if (!okRun(run)) return null;
		const paths = splitNul(decode(run));
		return paths.every((path) => isValidDiffPath(path)) ? paths : null;
	} catch {
		return null;
	}
}

function gitLines(
	cwd: string,
	args: string[],
	runGit: LandedGitRunner,
	options: { deadline_s: number; max_output_bytes: number },
): string[] | null {
	try {
		const run = runGit(cwd, args, options);
		if (!okRun(run)) return null;
		return decode(run).split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
	} catch {
		return null;
	}
}

/** Checkout base for a branch tip: merge-base with the checkout's origin/main (or local main). */
function branchBase(checkout: string, tip: string, runGit: LandedGitRunner): string | null {
	const opts = { deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()), max_output_bytes: 256 };
	for (const ref of ["refs/remotes/origin/main", "refs/heads/main"]) {
		const resolved = gitLines(checkout, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], runGit, opts);
		if (resolved === null || resolved.length !== 1) continue;
		const merged = gitLines(checkout, ["merge-base", resolved[0] as string, tip], runGit, opts);
		if (merged !== null && merged.length === 1) return merged[0] as string;
		return null;
	}
	return null;
}

function tipMatchesMain(
	checkout: string,
	tip: string,
	entries: Map<string, { mode: string; type: string; oid: string }>,
	runGit: LandedGitRunner,
	cache?: Map<string, LandedMainTree>,
): { ok: boolean; reason: string } {
	const opts = { deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()), max_output_bytes: LIST_MAX_BYTES };
	const base = branchBase(checkout, tip, runGit);
	if (base === null) return { ok: false, reason: "private-branch-base-unknown" };
	const changed = listPaths(checkout, ["diff", "--name-only", "-z", base, tip], runGit, opts);
	if (changed === null) return { ok: false, reason: "private-branch-diff-unknown" };
	if (changed.length === 0) return { ok: true, reason: "match" };
	const tipTree = loadMainTree(checkout, tip, runGit, cache);
	if (!tipTree.ok) return { ok: false, reason: "private-branch-tree-unknown" };
	for (const path of [...new Set(changed)].sort()) {
		if (!isValidDiffPath(path)) return { ok: false, reason: "private-branch-invalid-path" };
		const ours = tipTree.entries.get(path);
		const main = entries.get(path);
		if (ours === undefined && main === undefined) continue;
		if (ours === undefined || main === undefined) return { ok: false, reason: "private-branch-content-not-landed" };
		if (ours.mode !== main.mode || ours.type !== main.type || ours.oid !== main.oid) {
			return { ok: false, reason: "private-branch-content-not-landed" };
		}
	}
	return { ok: true, reason: "match" };
}

/** Lock files are class A only when empty and acquirable with a non-blocking exclusive flock. */
function lockFileClassA(root: string, rel: string): boolean {
	const full = safeCheckoutPath(root, rel);
	if (full === null) return false;
	let stat: Stats;
	try {
		stat = lstatSync(full);
	} catch {
		return false;
	}
	if (!stat.isFile() || stat.size !== 0) return false;
	try {
		const run = runSync(["flock", "-n", full, "true"], {
			cwd: dirname(full),
			deadline_s: Math.ceil(LOCK_PROBE_FLOOR_S * loadFactor()),
			max_output_bytes: 4096,
		});
		return !run.timed_out && !run.killed && !run.truncated && run.rc === 0;
	} catch {
		return false;
	}
}

function isCacheLock(rel: string): boolean {
	for (const prefix of IGNORED_CACHE_ALLOWLIST) {
		if (!rel.startsWith(prefix)) continue;
		const rest = rel.slice(prefix.length);
		if (rest.length > 5 && !rest.includes("/") && rest.endsWith(".lock")) return true;
	}
	return false;
}

/** True when rel is in the CLOSED cache allowlist (excluding lock files, which need the empty+flock probe). */
export function isAllowlistedIgnoredPath(rel: string): boolean {
	if (BEADS_LOCK_PATTERN.test(rel) || isCacheLock(rel)) return false;
	return IGNORED_CACHE_ALLOWLIST.some((prefix) => rel === prefix.slice(0, -1) || rel.startsWith(prefix));
}

type BeadsTreeState = "absent" | "symlink" | "regular" | "lock-only" | "unknown";

function beadsTreeState(root: string): BeadsTreeState {
	let stat: Stats;
	try {
		stat = lstatSync(join(root, ".beads"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
		return "unknown";
	}
	if (stat.isSymbolicLink()) return "symlink";
	if (!stat.isDirectory()) return "regular";
	try {
		const entries: string[] = readdirSync(join(root, ".beads"));
		if (entries.length === 0) return "regular";
		return entries.every((name) => name.endsWith(".lock") && name.length > 5) ? "lock-only" : "regular";
	} catch {
		return "unknown";
	}
}

/** A `.beads` symlink points at the shared tracker store; it is not private payload. */
export function isBeadsSymlink(root: string): boolean {
	return beadsTreeState(root) === "symlink";
}

function ignoredDisposition(root: string, rel: string): IgnoredDisposition {
	if (BEADS_LOCK_PATTERN.test(rel) || isCacheLock(rel)) {
		return lockFileClassA(root, rel) ? "archived" : "keep";
	}
	return isAllowlistedIgnoredPath(rel) ? "archived" : "keep";
}

/**
 * Decide whether one eligible checkout's complete content is on fresh main.
 * Fail closed on every unreadable side, unknown scan, non-allowlisted ignored
 * path, untracked path, or unresolvable main tip.
 */
export function landedContentOnMain(
	row: CheckoutListRow,
	diff: CheckoutDiffInput,
	options: LandedContentOptions,
): LandedContentResult {
	const keep = (reason: string, ignored: IgnoredPathDecision[] = [], untracked: UntrackedReport[] = []): LandedContentResult =>
		({ landed: false, reason, ignored, untracked });
	if (diff.available !== true) return keep("diff-unavailable");
	if (diff.unhandled === true) return keep("diff-unhandled");
	if (options.mainTip === null || !/^[0-9a-f]{40}$/.test(options.mainTip)) return keep("main-tip-unavailable");
	const runGit = options.runGit ?? defaultGitRunner;
	const tree = loadMainTree(row.source, options.mainTip, runGit, options.mainTreeCache);
	if (!tree.ok) return keep("main-read-failed");
	const entries = tree.entries;

	const untrackedRaw = listPaths(row.path, ["ls-files", "--others", "--exclude-standard", "-z"], runGit, {
		deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()),
		max_output_bytes: LIST_MAX_BYTES,
	});
	if (untrackedRaw === null) return keep("untracked-scan-unknown");

	const ignoredPaths = listPaths(row.path, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"], runGit, {
		deadline_s: Math.ceil((options.ignoredScanFloorS ?? IGNORED_SCAN_FLOOR_S) * loadFactor()),
		max_output_bytes: IGNORED_MAX_BYTES,
	});
	if (ignoredPaths === null) return keep("ignored-scan-unknown");

	const beads = beadsTreeState(row.path);
	if (beads === "unknown") return keep("ignored-scan-unknown");
	const ignored: IgnoredPathDecision[] = ignoredPaths
		.filter((path) => !(beads === "symlink" && (path === ".beads" || path.startsWith(".beads/"))))
		.map((path) => ({ path, disposition: ignoredDisposition(row.path, path) }))
		.sort((a, b) => a.path.localeCompare(b.path));
	if (beads === "regular") return keep("beads-tree-present", ignored, untrackedReports(row.path, untrackedRaw, entries));
	const privateIgnored = ignored.filter((entry) => entry.disposition === "keep");
	if (privateIgnored.length > 0) return keep("ignored-not-allowlisted", ignored, untrackedReports(row.path, untrackedRaw, entries));

	const untracked = untrackedReports(row.path, untrackedRaw, entries);
	if (untracked.length > 0) return keep("untracked-present", ignored, untracked);

	const tracked = listPaths(row.path, ["diff", "--name-only", "-z", "HEAD"], runGit, {
		deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()),
		max_output_bytes: LIST_MAX_BYTES,
	});
	if (tracked === null) return keep("tracked-scan-unknown", ignored);

	const diffPaths = diff.paths ?? [];
	const trackedSet = new Set<string>();
	for (const path of [...diffPaths, ...tracked]) {
		if (!isValidDiffPath(path)) return keep("invalid-path", ignored);
		trackedSet.add(path);
	}
	for (const path of [...trackedSet].sort()) {
		const match = pathMatchesMain(row.path, entries, path);
		if (!match.ok) return keep(`tracked:${match.reason}`, ignored);
	}

	// No diff path and no untracked content: the tracked worktree equals HEAD.
	// Require HEAD's tree to equal main's tree so an unlanded clean commit is kept.
	if (trackedSet.size === 0) {
		const headTree = listPaths(row.path, ["rev-parse", "--verify", "HEAD^{tree}"], runGit, {
			deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()),
			max_output_bytes: 256,
		});
		const mainTree = listPaths(row.source, ["rev-parse", "--verify", `${options.mainTip}^{tree}`], runGit, {
			deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()),
			max_output_bytes: 256,
		});
		if (headTree === null || headTree.length !== 1 || mainTree === null || mainTree.length !== 1) return keep("tracked-tree-unknown", ignored);
		if (headTree[0] !== mainTree[0]) return keep("tracked-tree-differs", ignored);
	}

	const privateOpts = { deadline_s: Math.ceil(TREE_SCAN_FLOOR_S * loadFactor()), max_output_bytes: LIST_MAX_BYTES };
	// tracked is git diff --name-only HEAD: empty means the worktree equals HEAD.
	if (tracked.length > 0) return keep("head-diff-present", ignored);
	const staged = listPaths(row.path, ["diff", "--cached", "--name-only", "-z"], runGit, privateOpts);
	if (staged === null) return keep("private-state-unknown", ignored);
	if (staged.length > 0) return keep("staged-changes-present", ignored);
	const stashes = gitLines(row.path, ["stash", "list"], runGit, privateOpts);
	if (stashes === null) return keep("private-state-unknown", ignored);
	if (stashes.length > 0) return keep("stash-present", ignored);
	// Only tips the source repository does not already reach are private: copied
	// source branches are present, so their content is never re-checked against
	// main. Reflog-only commits are preserved by the archive bundle.
	const headTip = gitLines(row.path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], runGit, privateOpts);
	const refTips = gitLines(row.path, ["for-each-ref", "--format=%(objectname)%09%(*objectname)%09%(refname)"], runGit, privateOpts);
	if (headTip === null || headTip.length !== 1 || !/^[0-9a-f]{40}$/.test(headTip[0] ?? "") || refTips === null) {
		return keep("private-branch-refs-unknown", ignored);
	}
	const tips: PrivateTip[] = [{ ref: "HEAD", oid: headTip[0] as string }];
	for (const line of refTips) {
		const [oid, peeled, ref] = line.split("\t");
		if (!oid || !ref) return keep("private-branch-refs-unknown", ignored);
		const commitOid = peeled && peeled.length > 0 ? peeled : oid;
		if (!/^[0-9a-f]{40}$/.test(commitOid)) return keep("private-branch-refs-unknown", ignored);
		tips.push({ ref, oid: commitOid });
	}
	const classified = privateTipsRelativeToSource(row.source, tips);
	const checkedPrivate = new Set<string>();
	for (const tip of classified.private) {
		if (checkedPrivate.has(tip.oid)) continue;
		checkedPrivate.add(tip.oid);
		const match = tipMatchesMain(row.path, tip.oid, entries, runGit, options.mainTreeCache);
		if (!match.ok) return keep(match.reason, ignored);
	}
	return { landed: true, reason: "landed", ignored, untracked };
}

function untrackedReports(
	root: string,
	paths: string[],
	entries: Map<string, { mode: string; type: string; oid: string }>,
): UntrackedReport[] {
	return paths
		.map((path) => ({
			path,
			size: worktreeSize(root, path),
			onMain: pathMatchesMain(root, entries, path).ok,
		}))
		.sort((a, b) => (b.size ?? -1) - (a.size ?? -1) || a.path.localeCompare(b.path));
}

export type LandedPlanFields = {
	removable: boolean;
	landed: boolean;
	landed_reason: string;
	ignored: IgnoredPathDecision[];
	untracked: UntrackedReport[];
};

/** Plan/dry-run fields per row: ignored dispositions and untracked size/onMain stay visible. */
export function landedPlanRow(
	row: CheckoutListRow,
	diff: CheckoutDiffInput,
	options: LandedContentOptions,
	ancestryOnMain: boolean,
): LandedPlanFields {
	const landed = landedContentOnMain(row, diff, options);
	return {
		removable: ancestryOnMain || landed.landed,
		landed: landed.landed,
		landed_reason: landed.reason,
		ignored: landed.ignored,
		untracked: landed.untracked,
	};
}

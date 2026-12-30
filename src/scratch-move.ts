import { existsSync, lstatSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
	appendLog, capabilityAuthorizes, diagnoseOwnerFailure, kitlibTmpProblem, ownerMatchesScratchRoot,
	parseOwnerFileEx, readText, RELEASE_FILE, resolveScratchRoots, scratchRootForDirectory, SCRATCH_EXPORT_DIRECTORY,
	type InspectDeps, type ScratchOwner,
} from "./scratch.ts";

export const COMMIT_PREFLIGHT_EXPORT_LABEL = "commit-preflight-export";
export const SCRATCH_MOVE_MAX_SOURCES = 64;

export interface ScratchMoveResult { ok: boolean; moved: string[]; dir: string; into: string | null; reason: string; detail?: string; ownerPid?: number | null }
export interface ScratchMoveOptions { capability?: string }
export type ScratchMoveDeps = InspectDeps & { renamePath?: (src: string, dst: string) => void };

/** Cheap top-level `.git` probe: a git checkout or linked worktree has this entry at its root. */
export function pathHasGitEntry(dir: string): boolean {
	try { lstatSync(join(dir, ".git")); return true; } catch { return false; }
}

/** The empty `git init` repository `scratch new --export` places in `src/` for isolation, not a source repo. */
function isKitSyntheticExportGit(marker: string): boolean {
	try {
		const info = lstatSync(marker);
		if (!info.isDirectory() || info.isSymbolicLink()) return false;
		const objects = readdirSync(join(marker, "objects"), { withFileTypes: true });
		if (objects.some(entry => !entry.isDirectory() || (entry.name !== "info" && entry.name !== "pack"))) return false;
		if (objects.length === 0) return false;
		if (readdirSync(join(marker, "refs", "heads")).length > 0) return false;
		try { if (statSync(join(marker, "packed-refs")).size > 0) return false; } catch { /* absent */ }
		return true;
	} catch { return false; }
}

/** True when `dir` contains a `.git` entry anywhere (nested repo or worktree), without following symlinks. */
export function directoryContainsGitMarker(dir: string): boolean {
	let info;
	try { info = lstatSync(dir); } catch { return false; }
	if (!info.isDirectory() || info.isSymbolicLink()) return false;
	const exportRoot = join(dir, SCRATCH_EXPORT_DIRECTORY);
	const stack = [dir];
	while (stack.length > 0) {
		const current = stack.pop()!;
		let entries: string[];
		try { entries = readdirSync(current); } catch { continue; }
		for (const entry of entries) {
			if (entry === ".git") {
				if (current === exportRoot && isKitSyntheticExportGit(join(current, ".git"))) continue;
				return true;
			}
			const path = join(current, entry);
			let st;
			try { st = lstatSync(path); } catch { continue; }
			if (st.isDirectory() && !st.isSymbolicLink()) stack.push(path);
		}
	}
	return false;
}

/** True for a kit-owned dead/live export root under a checkout's var/agent-tmp that the reaper must still judge. */
export function isCheckoutKitExportRoot(dir: string, owner: ScratchOwner): boolean {
	const name = basename(dir);
	return name.startsWith(`${COMMIT_PREFLIGHT_EXPORT_LABEL}.`) && kitlibTmpProblem(dir, owner, name) === null;
}

/** A source nested inside a git worktree under the scratch root (e.g. root/repo/sub) is refused too. */
function sourceInsideGitWorktree(source: string, root: string): boolean {
	let current = source;
	while (current.length > root.length && current.startsWith(root + sep)) {
		if (pathHasGitEntry(current)) return true;
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return false;
}

interface MoveDestination { dir: string; root: string; ownerText: string; owner: ScratchOwner; dev: number; ino: number }

function verifyMoveDestination(rawInto: string, home: string, capability: string | undefined, deps: InspectDeps): { dest: MoveDestination } | { reason: string; detail?: string } {
	if (!isAbsolute(rawInto)) return { reason: "move-destination-not-absolute", detail: "--into needs an absolute scratch directory" };
	const dir = resolve(rawInto);
	let info;
	try { info = lstatSync(dir); } catch { return { reason: "move-destination-missing", detail: `destination does not exist: ${dir}` }; }
	if (!info.isDirectory() || info.isSymbolicLink()) return { reason: "move-destination-not-directory", detail: "destination must be a real directory, not a symlink or file" };
	const root = scratchRootForDirectory(dir, home);
	if (root === null) return { reason: "move-destination-outside-scratch-root", detail: "destination must be a direct child of a recognized kit scratch root" };
	if (pathHasGitEntry(dir)) return { reason: "move-destination-git-repo", detail: "destination contains .git; repositories stay with Joshua" };
	try { lstatSync(join(dir, RELEASE_FILE)); return { reason: "move-destination-released", detail: "destination already has a release marker" }; } catch { /* not released */ }
	const ownerPath = join(dir, ".owner");
	let ownerStat;
	try { ownerStat = lstatSync(ownerPath); } catch { return { reason: "move-destination-owner-missing", detail: "destination has no .owner record" }; }
	if (!ownerStat.isFile() || ownerStat.isSymbolicLink()) return { reason: "move-destination-owner-unreadable", detail: "destination .owner must be a regular non-symlink file" };
	const ownerText = readText(ownerPath);
	if (ownerText === null) return { reason: "move-destination-owner-unreadable", detail: "destination .owner could not be read" };
	const parsed = parseOwnerFileEx(ownerText);
	if (!("owner" in parsed)) return { reason: "move-destination-owner-malformed", detail: diagnoseOwnerFailure(ownerText) ?? "destination .owner did not parse" };
	const owner = parsed.owner;
	if (!ownerMatchesScratchRoot(owner, root, dir, deps))
		return { reason: "move-destination-owner-outside-root", detail: "destination .owner repo does not match this scratch root" };
	if (owner.capabilitySha256 === null || !capabilityAuthorizes(owner, capability))
		return { reason: "move-capability-refused", detail: owner.capabilitySha256 === null
			? "destination .owner records no capability_sha256"
			: capability === undefined || capability === ""
				? "no capability was presented; pass the one `scratch new` returned with --capability TOKEN"
				: "the presented capability does not match this directory's" };
	return { dest: { dir, root, ownerText, owner, dev: info.dev, ino: info.ino } };
}

function destinationStillValid(dest: MoveDestination, capability: string | undefined): boolean {
	let info;
	try { info = lstatSync(dest.dir); } catch { return false; }
	if (!info.isDirectory() || info.isSymbolicLink() || info.dev !== dest.dev || info.ino !== dest.ino) return false;
	const ownerPath = join(dest.dir, ".owner");
	let ownerStat;
	try { ownerStat = lstatSync(ownerPath); } catch { return false; }
	if (!ownerStat.isFile() || ownerStat.isSymbolicLink()) return false;
	const ownerText = readText(ownerPath);
	if (ownerText !== dest.ownerText) return false;
	const parsed = parseOwnerFileEx(ownerText);
	if (!("owner" in parsed)) return false;
	if (parsed.owner.capabilitySha256 !== dest.owner.capabilitySha256) return false;
	if (!capabilityAuthorizes(parsed.owner, capability)) return false;
	try { lstatSync(join(dest.dir, RELEASE_FILE)); return false; } catch { return true; }
}

function moveSourceRoot(raw: string, home: string, deps: InspectDeps): { root: string } | { reason: string; detail?: string } {
	let resolved: string;
	let info;
	try { resolved = resolve(raw); info = lstatSync(resolved); } catch { return { reason: "move-source-missing", detail: `source does not exist: ${raw}` }; }
	if (info.isSymbolicLink()) return { reason: "move-source-is-symlink", detail: `source may not be a symlink: ${resolved}` };
	if (!info.isDirectory() && !info.isFile()) return { reason: "move-source-unsupported", detail: `source must be a regular file or directory: ${resolved}` };
	let realSource: string;
	try { realSource = realpathSync(resolved); } catch { return { reason: "move-source-unavailable", detail: `source path could not be resolved: ${resolved}` }; }
	let root: string | null = null;
	for (const candidate of resolveScratchRoots(home, "retirement").map(entry => resolve(entry))) {
		if (realSource.startsWith(candidate + sep)) { root = candidate; break; }
	}
	if (root === null) {
		const marker = `${sep}var${sep}agent-tmp${sep}`;
		const at = realSource.indexOf(marker);
		if (at > 0) {
			const candidate = realSource.slice(0, at + `${sep}var${sep}agent-tmp`.length);
			const repo = dirname(dirname(candidate));
			try {
				if (pathHasGitEntry(repo) && existsSync(candidate) && lstatSync(candidate).isDirectory() && !lstatSync(candidate).isSymbolicLink()) root = candidate;
			} catch { /* not a known agent-tmp root */ }
		}
	}
	if (root === null) {
		let homeReal: string | null = null;
		try { homeReal = realpathSync(resolve(home)); } catch { homeReal = resolve(home); }
		if (realSource === homeReal || realSource.startsWith(homeReal + sep))
			return { reason: "move-source-joshua-owned", detail: "source is a home path outside a recognized kit scratch root; Joshua-owned files stay put" };
		return { reason: "move-source-outside-scratch-root", detail: `source must be inside a kit scratch root or a known var/agent-tmp root: ${resolved}` };
	}
	if (realSource === root) return { reason: "move-source-is-scratch-root", detail: "refusing to move a whole scratch root" };
	if (pathHasGitEntry(realSource) || directoryContainsGitMarker(realSource) || sourceInsideGitWorktree(realSource, root))
		return { reason: "move-source-git-repo", detail: `source is or contains a git repository/worktree (.git): ${resolved}` };
	return { root };
}

/**
 * DCGMVSCRATCH1 (ompkit-u92eb): move owned scratch trees into one live owned kit scratch dir with an in-process
 * same-device rename. Authority is the destination's .owner capability (re-read before and after); sources must sit
 * in a kit scratch root or known var/agent-tmp root and may never be or contain a git repo/worktree.
 */
export function moveScratch(sources: readonly string[], rawInto: string, home: string, deps: ScratchMoveDeps, opts: ScratchMoveOptions = {}): ScratchMoveResult {
	const empty = (reason: string, detail?: string): ScratchMoveResult => ({ ok: false, moved: [], dir: rawInto, into: null, reason, ...(detail ? { detail } : {}) });
	if (sources.length === 0) return empty("move-source-required", "pass at least one source path");
	if (sources.length > SCRATCH_MOVE_MAX_SOURCES) return empty("move-too-many-sources", `at most ${SCRATCH_MOVE_MAX_SOURCES} sources per move`);
	const capability = opts.capability?.trim() || undefined;
	const checked = verifyMoveDestination(rawInto, home, capability, deps);
	if (!("dest" in checked)) return { ok: false, moved: [], dir: rawInto, into: null, reason: checked.reason, ...(checked.detail ? { detail: checked.detail } : {}) };
	const dest = checked.dest;
	const fail = (reason: string, detail?: string, moved: string[] = []): ScratchMoveResult =>
		({ ok: false, moved, dir: dest.dir, into: dest.dir, reason, ...(detail ? { detail } : {}), ownerPid: dest.owner.pid });
	const planned: { source: string; target: string }[] = [];
	const seen = new Set<string>();
	for (const raw of sources) {
		const sourceCheck = moveSourceRoot(raw, home, deps);
		if (!("root" in sourceCheck)) return fail(sourceCheck.reason, sourceCheck.detail);
		const source = resolve(raw);
		let realSource: string;
		try { realSource = realpathSync(source); } catch { return fail("move-source-unavailable", source); }
		if (seen.has(realSource)) return fail("move-duplicate-source", `source named more than once: ${source}`);
		seen.add(realSource);
		if (realSource === dest.dir || realSource.startsWith(dest.dir + sep) || dest.dir.startsWith(realSource + sep))
			return fail("move-source-overlaps-destination", `source and destination overlap: ${source}`);
		let sourceStat;
		try { sourceStat = lstatSync(source); } catch { return fail("move-source-missing", source); }
		if (sourceStat.dev !== dest.dev) return fail("move-cross-device", `source and destination are on different devices (${sourceStat.dev} != ${dest.dev}); cross-device moves are refused`);
		const target = join(dest.dir, basename(source));
		if (existsSync(target)) return fail("move-destination-exists", `destination already contains ${basename(source)}`);
		planned.push({ source, target });
	}
	const rename = deps.renamePath ?? renameSync;
	const moved: string[] = [];
	for (const row of planned) {
		try {
			rename(row.source, row.target);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException)?.code;
			const reason = code === "EXDEV" ? "move-cross-device" : code === "EEXIST" || code === "ENOTEMPTY" ? "move-destination-exists" : "move-rename-failed";
			return fail(reason, `${row.source} -> ${row.target}: ${error instanceof Error ? error.message : String(error)}`, moved);
		}
		if (!destinationStillValid(dest, capability)) {
			let rolledBack = false;
			try { rename(row.target, row.source); rolledBack = true; } catch { /* leave and report */ }
			if (rolledBack)
				return fail("move-destination-owner-changed", "destination .owner or release marker changed during the move; source restored", moved);
			moved.push(row.source);
			return fail("move-destination-owner-changed", "destination .owner or release marker changed during the move; moved source remains at destination", moved);
		}
		moved.push(row.source);
		appendLog(home, { event: "move", dir: row.source, into: row.target, at: new Date().toISOString(), owner: dest.owner.pid, capability: "verified" });
	}
	return { ok: true, moved, dir: dest.dir, into: dest.dir, reason: "moved", ownerPid: dest.owner.pid };
}

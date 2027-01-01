/** LANDIDENT1: shared Git primitives and read-only catch-up preflight extracted from converge.ts
 * so the over-cap converge module does not grow; identical bytes are never a content conflict.
 * Every Git call here is read-only and bounded through kitlib runSync (no stdin is used). */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readlinkSync } from "node:fs";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { runSync as kitlibRunSync } from "./kitlib/run.ts";

export type ConvergeConflict = { path: string; kind: string; detail?: string; class?: "true_divergence"; hint?: "theirs_behind" | "ours_behind" };
export type Side = readonly [mode: string, oid: string] | null;
export type DiskSide = Side | readonly ["dir", null];
export const ZERO = "0".repeat(40);
export class Refused extends Error {
	constructor(readonly reason: string, readonly conflicts: ConvergeConflict[] = []) { super(reason); }
}
export function errno(error: unknown, code: string): boolean { return error instanceof Error && "code" in error && error.code === code; }
export function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) env[key] = value;
	return { ...env, GIT_TERMINAL_PROMPT: "0", ...extra };
}
function gitEnv(extra?: NodeJS.ProcessEnv): Record<string, string> {
	const merged = environment(extra);
	return Object.fromEntries(Object.entries(merged).filter((entry): entry is [string, string] => entry[1] !== undefined));
}
function git(repo: string, args: string[]) {
	const run = kitlibRunSync(["git", "-C", repo, ...args], { cwd: repo, env: gitEnv(), deadline_s: 120, max_output_bytes: 64 * 1024 * 1024 });
	return { code: run.rc ?? 1, out: Buffer.from(run.stdout), err: new TextDecoder().decode(run.stderr).trim() };
}
function out(repo: string, args: string[]): string {
	const p = git(repo, args);
	if (p.code !== 0) throw new Error(`git ${args.join(" ")}: ${p.err}`);
	return p.out.toString("utf8").trim();
}
function checkedBytes(repo: string, args: string[]): Buffer {
	const p = git(repo, args);
	if (p.code !== 0) throw new Error(`git ${args.join(" ")}: ${p.err}`);
	return p.out;
}
export function ancestor(repo: string, a: string, b: string): boolean { return git(repo, ["merge-base", "--is-ancestor", a, b]).code === 0; }
export function side(mode: string, oid: string): Side { return mode === "000000" || oid === ZERO ? null : [mode, oid]; }
export function equal(a: DiskSide, b: DiskSide, filemode = true): boolean {
	if (a === null || b === null) return a === b;
	return a[1] === b[1] && (a[0] === b[0] || (!filemode && (a[0] === "100644" || a[0] === "100755") && (b[0] === "100644" || b[0] === "100755")));
}
function regularMode(mode: string): boolean { return mode === "100644" || mode === "100755"; }
/** LANDIDENT1: identical bytes are never a content conflict; regular exec bit may differ, but a symlink
 * (120000), gitlink or directory is a different file kind even when its blob bytes match. */
export function contentEqual(a: DiskSide, b: Side): boolean {
	if (a === null || b === null) return a === null && b === null;
	return a[0] !== "dir" && a[1] !== null && a[1] === b[1] && (a[0] === b[0] || (regularMode(a[0]) && regularMode(b[0])));
}
export function diffSides(repo: string, old: string, target: string): { path: string; old: Side; new: Side }[] {
	const tokens = checkedBytes(repo, ["diff-tree", "-r", "-z", "--no-renames", old, target]).toString("utf8").split("\0");
	const changes: { path: string; old: Side; new: Side }[] = [];
	for (let i = 0; i < tokens.length - 1;) {
		const meta = tokens[i++] ?? "";
		if (!meta.startsWith(":")) continue;
		const [om, nm, oo, no] = meta.slice(1).split(" ");
		const path = tokens[i++];
		if (!om || !nm || !oo || !no || path === undefined) throw new Error("Invalid git diff-tree record");
		changes.push({ path, old: side(om, oo), new: side(nm, no) });
	}
	return changes;
}
export type ParentSnapshot = { path: string; dev: number; ino: number };
export function containedParents(repo: string, path: string, create = false): ParentSnapshot[] {
	const components = path.split("/");
	if (!path || components.some(c => !c || c === "." || c === "..")) throw new Refused("UNSAFE_PARENT", [{ path, kind: "UNSAFE_PARENT" }]);
	const parents: ParentSnapshot[] = [];
	let current = repo;
	for (const component of components.slice(0, -1)) {
		current = join(current, component);
		let st: Stats;
		try { st = lstatSync(current); }
		catch (error) {
			if (!errno(error, "ENOENT")) throw error;
			if (!create) break;
			try { mkdirSync(current); } catch (created) { if (!errno(created, "EEXIST")) throw created; }
			st = lstatSync(current);
		}
		if (!st.isDirectory() || st.isSymbolicLink()) throw new Refused("UNSAFE_PARENT", [{ path, kind: "UNSAFE_PARENT", detail: current }]);
		parents.push({ path: current, dev: st.dev, ino: st.ino });
	}
	return parents;
}
export function recheckParents(repo: string, path: string, expected: ParentSnapshot[]): void {
	const now = containedParents(repo, path);
	if (now.length !== expected.length || now.some((p, i) => p.dev !== expected[i]?.dev || p.ino !== expected[i]?.ino)) throw new Refused("UNSAFE_PARENT", [{ path, kind: "UNSAFE_PARENT", detail: "Parent directory changed during the write" }]);
}
function blobHash(bytes: Buffer): string { return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"); }
export function worktreeSides(repo: string, paths: string[], filemode: boolean): Map<string, DiskSide> {
	const sides = new Map<string, DiskSide>();
	for (const path of paths) {
		containedParents(repo, path);
		const full = join(repo, path);
		let st: Stats;
		try { st = lstatSync(full); } catch (error) { if (errno(error, "ENOENT")) { sides.set(path, null); continue; } throw error; }
		if (st.isSymbolicLink()) sides.set(path, ["120000", blobHash(readlinkSync(full, { encoding: "buffer" }))]);
		else if (st.isDirectory()) sides.set(path, ["dir", null]);
		else sides.set(path, [filemode && (st.mode & 0o100) !== 0 ? "100755" : "100644", out(repo, ["hash-object", "--", path])]);
	}
	return sides;
}
export function sideAt(repo: string, rev: string, path: string): Side {
	const p = git(repo, ["ls-tree", "-z", rev, "--", `:(literal)${path}`]);
	if (p.code !== 0) throw new Error(`git ls-tree: ${p.err}`);
	const rec = p.out.toString("utf8").split("\0")[0];
	if (!rec) return null;
	const [mode, , oid] = rec.split("\t")[0]?.split(" ") ?? [];
	if (!mode || !oid) throw new Error("Invalid git ls-tree record");
	return [mode, oid];
}
export function pathHistory(repo: string, rev: string, exclude: string, start: Side, path: string): Side[] | null {
	const text = out(repo, ["-c", "core.quotePath=false", "log", "--full-history", "--topo-order", "--reverse", "--no-renames", "--raw", "--no-abbrev", "--format=%x01%P", rev, `^${exclude}`, "--", `:(literal)${path}`]);
	const seq: Side[] = []; let prev = start;
	for (const commit of text.split("\x01").slice(1)) {
		const lines = commit.split("\n"), raws = lines.slice(1).filter(line => line.startsWith(":"));
		if ((lines[0]?.trim().split(" ").filter(Boolean).length ?? 0) > 1 || raws.length !== 1) return null;
		const raw = raws[0] ?? "", tab = raw.indexOf("\t");
		const [om, nm, oo, no] = raw.slice(1, tab).split(" ");
		if (tab < 0 || !om || !nm || !oo || !no || raw.slice(tab + 1) !== path || !equal(side(om, oo), prev)) return null;
		prev = side(nm, no); seq.push(prev);
	}
	return seq;
}
/** LANDIDENT1: paths whose existing worktree bytes already equal `target`; clean paths need no hashing. */
export function worktreeMatchingPaths(repo: string, paths: string[], target: string, filemode: boolean): string[] {
	if (paths.length === 0) return [];
	// --no-optional-locks keeps a read-only preflight from refreshing the shared index (LANDIDENT1).
	const status = git(repo, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", ...paths.map(path => `:(literal)${path}`)]);
	let dirty: Set<string> | null = null;
	if (status.code === 0) {
		dirty = new Set<string>();
		for (const rec of status.out.toString("utf8").split("\0")) {
			if (rec.length < 4 || (rec[0] === " " && rec[1] === " ")) continue;
			dirty.add(rec.slice(3));
		}
	}
	const candidates = dirty === null ? paths : paths.filter(path => dirty!.has(path));
	if (candidates.length === 0) return [];
	const disk = worktreeSides(repo, candidates, filemode);
	const matched: string[] = [];
	for (const path of candidates) if (contentEqual(disk.get(path) ?? null, sideAt(repo, target, path))) matched.push(path);
	return matched.sort();
}
/** PUBLISHGATE1: whether local main would merge `target` without a content conflict, read-only, using planConverge's merge-tree whole-path rule.
 * LANDIDENT1: paths whose shared-checkout bytes already equal the candidate are not conflicts and are reported untouched. */
export interface CatchUpPreflight { state: "AHEAD" | "FAST_FORWARD" | "MERGED"; conflicts: string[]; untouched?: string[] }

export function preflightCatchUp(repo: string, target: string): CatchUpPreflight {
	const old = out(repo, ["rev-parse", "--verify", "refs/heads/main^{commit}"]);
	const up = out(repo, ["rev-parse", "--verify", `${target}^{commit}`]);
	if (ancestor(repo, up, old)) return { state: "AHEAD", conflicts: [] };
	const filemode = git(repo, ["config", "--bool", "core.filemode"]).out.toString().trim() !== "false";
	if (ancestor(repo, old, up)) {
		const changed = diffSides(repo, old, up).map(c => c.path);
		const untouched = worktreeMatchingPaths(repo, changed, up, filemode);
		return { state: "FAST_FORWARD", conflicts: [], ...(untouched.length ? { untouched } : {}) };
	}
	const p = git(repo, ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", old, up]);
	if (p.code !== 0 && p.code !== 1) throw new Error(`git merge-tree: ${p.err}`);
	const fields = p.out.toString("utf8").split("\0");
	const conflicted = new Set<string>(p.code === 1 ? fields.slice(1).filter(Boolean) : []);
	const candidatePaths = new Set<string>(), localPaths = new Set<string>();
	for (const base of out(repo, ["merge-base", "--all", old, up]).split("\n").filter(Boolean)) {
		const ours = new Map(diffSides(repo, base, old).map(c => [c.path, c.new]));
		for (const path of ours.keys()) localPaths.add(path);
		for (const theirs of diffSides(repo, base, up)) {
			candidatePaths.add(theirs.path);
			if (ours.has(theirs.path)) conflicted.add(theirs.path);
		}
	}
	// merge-tree names its own type-conflict backup side (path~branch); keep only real changed paths.
	const conflictedPaths = [...conflicted].filter(path => candidatePaths.has(path) || localPaths.has(path)).sort();
	// Shared worktree bytes already identical to the candidate are adopted as untouched rather than
	// blocking publication; equal-result commit sides still require an explicit owner.
	for (const path of conflictedPaths) candidatePaths.add(path);
	const matched = new Set(worktreeMatchingPaths(repo, [...candidatePaths], up, filemode));
	const conflicts = conflictedPaths.filter(path => !matched.has(path)).sort();
	const untouched = [...candidatePaths].filter(path => matched.has(path)).sort();
	return { state: "MERGED", conflicts, ...(untouched.length ? { untouched } : {}) };
}

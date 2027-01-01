import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, readdirSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Stats } from "node:fs";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { run as kitlibRun, runSync } from "./kitlib/run.ts";
import { incarnationSync, probeIncarnationSync } from "./kitlib/proc.ts";
import { confirmMutation } from "./output.ts";
import { copiedLockProofValid, type ConvergeCopyProof } from "./converge-copyproof.ts";
import { BOOT_ID, judgeStaleRefLock, readBootId, refStoreShape } from "./converge-lockfacts.ts";

/** Native converge implementation; the .138 owner gate covers every independently both-changed path, temp indexes are real-index transactions, never publication candidates. */
export type ConvergeOptions = {
	repo: string;
	apply?: boolean;
	push?: boolean;
	fetch?: boolean;
	resolutions?: Readonly<Record<string, "ours" | "theirs">>;
	beforePush?: (candidateSha: string, baseSha: string) =>
		{ allow: boolean; reason?: string } | Promise<{ allow: boolean; reason?: string }>;
	/** LANDPUSHENV1 (CONVERGE_PUSH_ENV_MODULE): explicit child env for the publication push, merged over the inherited environment on both push paths. Bound in seconds for the publication push alone (pre-push hooks run under it); absent is unbounded; a timeout is unverified and the remote is verified before retrying (LANDPATCH1). */
	pushEnv?: Record<string, string>; pushDeadlineS?: number;
	/** CONVERGEWAIT1: how long to poll a live peer's converge lock before CONVERGE_BUSY; absent or 0 refuses at once; land waits. */
	lockWaitMs?: number; verifiedCopy?: ConvergeCopyProof; // only a caller that verified the dead canonical owner and its copy may take it over
};
export type ConvergeConflict = { path: string; kind: string; detail?: string; class?: "true_divergence"; hint?: "theirs_behind" | "ours_behind" };
export type ConvergeResult = {
	repo: string;
	state: "AHEAD" | "FAST_FORWARD" | "MERGED" | "REFUSED" | null;
	reason: string | null;
	applied: boolean;
	pushed: boolean;
	conflicts: ConvergeConflict[];
	elapsed_s: number;
	/** Transport elapsed time including synchronous Git hooks, summed across push attempts. */
	transport_ms?: { push: number; hosted_verify: number };
	old?: string;
	up?: string;
	paths?: number;
	resolutions?: Readonly<Record<string, "ours" | "theirs">>;
	new_head?: string;
	worktree_written?: number;
	index_updated?: number;
	races?: string[];
	restore_skipped?: string[];
	published_commits?: number;
	remote_after?: string;
	push_error?: string;
	/** Captured push output (stdout/stderr) when a bounded push did not finish: the caller persists the pre-push hook log. */
	push_output?: { out: string; err: string };
};
type Side = readonly [mode: string, oid: string] | null;
type DiskSide = Side | readonly ["dir", null];
type Entry = readonly [mode: string, oid: string, stage: string];
type Entries = Map<string, Entry[]>;
/** CONVERGEDIRTY1: `owner` marks a caller-resolved path whose worktree bytes matched neither side; only it skips the pre-write race recheck. */
type Change = { path: string; old: Side; new: Side; seen: Entry[]; index: "update" | "keep"; worktree: "write" | "keep"; owner?: "ours" | "theirs" };
type Plan = { remote: "origin"; old: string; up: string; state: "AHEAD" | "FAST_FORWARD" | "MERGED"; tree: string | null; changes: Change[]; filemode: boolean; resolutions: Record<string, "ours" | "theirs"> };
type IndexRecord = { path: string; seen: Entry[]; side: Side };
const ZERO = "0".repeat(40);
class Refused extends Error {
	constructor(readonly reason: string, readonly conflicts: ConvergeConflict[] = []) { super(reason); }
}
class RefMoved extends Error {
	constructor(readonly restore_skipped: string[] = []) { super("refs/heads/main moved"); }
}
function errno(error: unknown, code: string): boolean { return error instanceof Error && "code" in error && error.code === code; }
function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) env[key] = value;
	return { ...env, GIT_TERMINAL_PROMPT: "0", ...extra };
}
function git(repo: string, args: string[], input?: string | Buffer, extra?: NodeJS.ProcessEnv) {
	const p = spawnSync("git", ["-C", repo, ...args], { cwd: repo, env: environment(extra), input, maxBuffer: 64 * 1024 * 1024 });
	if (p.error) throw new Error(`git ${args.join(" ")}: ${p.error.message}`, { cause: p.error });
	return { code: p.status ?? 1, out: p.stdout ?? Buffer.alloc(0), err: (p.stderr ?? Buffer.alloc(0)).toString("utf8").trim() };
}
function out(repo: string, args: string[], input?: string | Buffer, extra?: NodeJS.ProcessEnv): string {
	const p = git(repo, args, input, extra);
	if (p.code !== 0) throw new Error(`git ${args.join(" ")}: ${p.err}`);
	return p.out.toString("utf8").trim();
}
function checkedBytes(repo: string, args: string[], input?: string | Buffer, extra?: NodeJS.ProcessEnv): Buffer {
	const p = git(repo, args, input, extra);
	if (p.code !== 0) throw new Error(`git ${args.join(" ")}: ${p.err}`);
	return p.out;
}
function ancestor(repo: string, a: string, b: string): boolean { return git(repo, ["merge-base", "--is-ancestor", a, b]).code === 0; }
function side(mode: string, oid: string): Side { return mode === "000000" || oid === ZERO ? null : [mode, oid]; }
function equal(a: DiskSide, b: DiskSide, filemode = true): boolean {
	if (a === null || b === null) return a === b;
	return a[1] === b[1] && (a[0] === b[0] || (!filemode && (a[0] === "100644" || a[0] === "100755") && (b[0] === "100644" || b[0] === "100755")));
}
function entriesEqual(a: Entry[], b: Entry[]): boolean {
	return a.length === b.length && a.every((entry, i) => entry.every((value, j) => value === b[i]?.[j]));
}
function diffSides(repo: string, old: string, target: string): { path: string; old: Side; new: Side }[] {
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
function indexEntries(repo: string, paths: string[], extra?: NodeJS.ProcessEnv): Entries {
	const entries: Entries = new Map();
	for (let start = 0; start < paths.length; start += 400) {
		const bytes = checkedBytes(repo, ["ls-files", "-s", "-z", "--", ...paths.slice(start, start + 400).map(p => `:(literal)${p}`)], undefined, extra);
		for (const rec of bytes.toString("utf8").split("\0")) {
			if (!rec) continue;
			const tab = rec.indexOf("\t");
			const [mode, oid, stage] = rec.slice(0, tab).split(" ");
			if (tab < 0 || !mode || !oid || !stage) throw new Error("Invalid git ls-files record");
			const path = rec.slice(tab + 1), list = entries.get(path) ?? [];
			list.push([mode, oid, stage]); entries.set(path, list);
		}
	}
	return entries;
}
type ParentSnapshot = { path: string; dev: number; ino: number };
function containedParents(repo: string, path: string, create = false): ParentSnapshot[] {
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
function recheckParents(repo: string, path: string, expected: ParentSnapshot[]): void {
	const now = containedParents(repo, path);
	if (now.length !== expected.length || now.some((p, i) => p.dev !== expected[i]?.dev || p.ino !== expected[i]?.ino)) throw new Refused("UNSAFE_PARENT", [{ path, kind: "UNSAFE_PARENT", detail: "Parent directory changed during the write" }]);
}
function worktreeSides(repo: string, paths: string[], filemode: boolean): Map<string, DiskSide> {
	const sides = new Map<string, DiskSide>();
	for (const path of paths) {
		containedParents(repo, path);
		const full = join(repo, path);
		let st: Stats;
		try { st = lstatSync(full); } catch (error) { if (errno(error, "ENOENT")) { sides.set(path, null); continue; } throw error; }
		if (st.isSymbolicLink()) sides.set(path, ["120000", out(repo, ["hash-object", "--stdin"], readlinkSync(full, { encoding: "buffer" }))]);
		else if (st.isDirectory()) sides.set(path, ["dir", null]);
		else sides.set(path, [filemode && (st.mode & 0o100) !== 0 ? "100755" : "100644", out(repo, ["hash-object", "--", path])]);
	}
	return sides;
}
function sideAt(repo: string, rev: string, path: string): Side {
	const p = git(repo, ["ls-tree", "-z", rev, "--", `:(literal)${path}`]);
	if (p.code !== 0) throw new Error(`git ls-tree: ${p.err}`);
	const rec = p.out.toString("utf8").split("\0")[0];
	if (!rec) return null;
	const [mode, , oid] = rec.split("\t")[0]?.split(" ") ?? [];
	if (!mode || !oid) throw new Error("Invalid git ls-tree record");
	return [mode, oid];
}
function pathHistory(repo: string, rev: string, exclude: string, start: Side, path: string): Side[] | null {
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
function strictPrefix(a: Side[] | null, b: Side[] | null): boolean { return a !== null && b !== null && a.length < b.length && a.every((s, i) => equal(s, b[i] ?? null)); }
function indexBody(records: { path: string; side: Side }[]): Buffer {
	return Buffer.from(records.map(({ path, side: s }) => `${s ? `${s[0]} ${s[1]}` : `0 ${ZERO}`}\t${path}\0`).join(""));
}
function resolveConflicts(repo: string, old: string, up: string, tree: string, conflicted: string[], resolutions: Readonly<Record<string, "ours" | "theirs">>): { tree: string; labels: Record<string, "ours" | "theirs"> } {
	// CONVERGEDIRTY1: a dirty overlap resolution is unused only after both stages run; planBetween checks the union.
	const bases = conflicted.length ? out(repo, ["merge-base", "--all", old, up]).split("\n").filter(Boolean) : [];
	const chosen: { path: string; side: Side }[] = [], labels: Record<string, "ours" | "theirs"> = {}, unresolved: ConvergeConflict[] = [];
	for (const path of conflicted) {
		const resolution = Object.hasOwn(resolutions, path) ? resolutions[path] : undefined;
		if (resolution === "ours" || resolution === "theirs") { chosen.push({ path, side: sideAt(repo, resolution === "ours" ? old : up, path) }); labels[path] = resolution; continue; }
		const starts = bases.map(b => sideAt(repo, b, path));
		let ours: Side[] | null = null, theirs: Side[] | null = null;
		if (starts.length && starts.every(s => equal(s, starts[0] ?? null))) { ours = pathHistory(repo, old, up, starts[0] ?? null, path); theirs = pathHistory(repo, up, old, starts[0] ?? null, path); }
		const conflict: ConvergeConflict = { path, kind: "CONTENT_CONFLICT", class: "true_divergence" };
		if (strictPrefix(theirs, ours)) conflict.hint = "theirs_behind";
		else if (strictPrefix(ours, theirs)) conflict.hint = "ours_behind";
		unresolved.push(conflict);
	}
	if (unresolved.length) throw new Refused("MERGE_CONFLICT", unresolved);
	if (!chosen.length) return { tree, labels };
	const idx = join(out(repo, ["rev-parse", "--absolute-git-dir"]), `git_converge.${process.pid}.${randomUUID()}.idx`), extra = { GIT_INDEX_FILE: idx };
	try {
		out(repo, ["read-tree", tree], undefined, extra);
		out(repo, ["update-index", "-z", "--index-info"], indexBody(chosen), extra);
		return { tree: out(repo, ["write-tree"], undefined, extra), labels };
	} finally { if (existsSync(idx)) unlinkSync(idx); }
}
function planConverge(repo: string, fetch: boolean, resolutions: Readonly<Record<string, "ours" | "theirs">>): Plan {
	const symbolic = git(repo, ["symbolic-ref", "-q", "HEAD"]);
	if (symbolic.code !== 0 || symbolic.out.toString().trim() !== "refs/heads/main") throw new Refused("NOT_ON_MAIN");
	if (fetch) {
		const p = git(repo, ["fetch", "--no-tags", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
		if (p.code !== 0) throw new Refused("FETCH_FAILED", [{ path: "", kind: "FETCH_FAILED", detail: p.err }]);
	}
	const old = out(repo, ["rev-parse", "--verify", "refs/heads/main^{commit}"]), up = out(repo, ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"]);
	return planBetween(repo, old, up, resolutions);
}

/** The plan for one observed pair of commits, with no fetch or ref lookup; planConverge and convergePublishedTip delegate here. */
function planBetween(repo: string, old: string, up: string, resolutions: Readonly<Record<string, "ours" | "theirs">>): Plan {
	const ahead = ancestor(repo, up, old), behind = ancestor(repo, old, up);
	// CONVERGEDIRTY1: only AHEAD has nothing to resolve, because it has no incoming path at all. A FAST_FORWARD
	// still carries a dirty overlap whenever origin changed a path the worktree holds dirty, so the unused
	// decision belongs after the worktree pass for every state that inspects the worktree.
	if (ahead && Object.keys(resolutions).length) throw new Refused("RESOLUTION_UNUSED", Object.keys(resolutions).sort().map(path => ({ path, kind: "RESOLUTION_UNUSED" })));
	const plan: Plan = { remote: "origin", old, up, tree: null, changes: [], state: ahead ? "AHEAD" : behind ? "FAST_FORWARD" : "MERGED", filemode: true, resolutions: {} };
	if (ahead) return plan;
	let target = up;
	if (!behind) {
		const p = git(repo, ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", old, up]);
		if (p.code !== 0 && p.code !== 1) throw new Error(`git merge-tree: ${p.err}`);
		const fields = p.out.toString("utf8").split("\0"), tree = fields[0]?.trim();
		if (!tree) throw new Error("git merge-tree did not return a tree");
		const conflicted = new Set<string>(p.code === 1 ? fields.slice(1).filter(Boolean) : []);
		// Git can merge disjoint hunks, but recurring/compatible bytes do not establish owner intent.
		// Compare whole-path sides against every merge base, not merely merge-tree's conflict list.
		for (const base of out(repo, ["merge-base", "--all", old, up]).split("\n").filter(Boolean)) {
			const ours = new Map(diffSides(repo, base, old).map(c => [c.path, c.new]));
			for (const theirs of diffSides(repo, base, up)) {
				if (ours.has(theirs.path)) conflicted.add(theirs.path);
			}
		}
		const resolved = resolveConflicts(repo, old, up, tree, [...conflicted].sort(), resolutions);
		plan.tree = resolved.tree; plan.resolutions = resolved.labels; target = resolved.tree;
	}
	const changes = diffSides(repo, old, target), paths = changes.map(c => c.path);
	plan.filemode = git(repo, ["config", "--bool", "core.filemode"]).out.toString().trim() !== "false";
	const index = indexEntries(repo, paths), disk = worktreeSides(repo, paths, plan.filemode), conflicts: ConvergeConflict[] = [];
	for (const c of changes) {
		const { path } = c;
		if (path.includes("\n") || path.includes("\ufffd") || c.old?.[0] === "160000" || c.new?.[0] === "160000") { conflicts.push({ path, kind: "UNSUPPORTED_PATH" }); continue; }
		const seen = index.get(path) ?? [];
		if (seen.some(e => e[2] !== "0")) { conflicts.push({ path, kind: "UNMERGED" }); continue; }
		const first = seen[0], idx: Side = first ? [first[0], first[1]] : null;
		const indexAction = equal(idx, c.old, plan.filemode) ? "update" : equal(idx, c.new, plan.filemode) ? "keep" : null;
		if (!indexAction) { conflicts.push({ path, kind: "STAGED_OVERLAP" }); continue; }
		const wt = disk.get(path) ?? null;
		const owner = Object.hasOwn(resolutions, path) ? resolutions[path] : undefined;
		if (wt?.[0] === "dir") conflicts.push({ path, kind: "TYPE_MISMATCH" });
		else if (equal(wt, c.old, plan.filemode)) plan.changes.push({ ...c, seen, index: indexAction, worktree: "write" });
		else if (equal(wt, c.new, plan.filemode)) plan.changes.push({ ...c, seen, index: indexAction, worktree: "keep" });
		else if (owner === "theirs") { plan.changes.push({ ...c, seen, index: indexAction, worktree: "write", owner }); plan.resolutions[path] = owner; }
		else if (owner === "ours") { plan.changes.push({ ...c, seen, index: indexAction, worktree: "keep", owner }); plan.resolutions[path] = owner; }
		else conflicts.push({ path, kind: "DIRTY_OVERLAP" });
	}
	if (conflicts.length) throw new Refused("OVERLAP", conflicts);
	const unused = Object.keys(resolutions).filter(path => !Object.hasOwn(plan.resolutions, path)).sort();
	if (unused.length) throw new Refused("RESOLUTION_UNUSED", unused.map(path => ({ path, kind: "RESOLUTION_UNUSED" })));
	return plan;
}
/** PUBLISHGATE1: whether local main would merge `target` without a content conflict, read-only, using planConverge's merge-tree whole-path rule. */
export interface CatchUpPreflight { state: "AHEAD" | "FAST_FORWARD" | "MERGED"; conflicts: string[] }

export function preflightCatchUp(repo: string, target: string): CatchUpPreflight {
	const old = out(repo, ["rev-parse", "--verify", "refs/heads/main^{commit}"]);
	const up = out(repo, ["rev-parse", "--verify", `${target}^{commit}`]);
	if (ancestor(repo, up, old)) return { state: "AHEAD", conflicts: [] };
	if (ancestor(repo, old, up)) return { state: "FAST_FORWARD", conflicts: [] };
	const p = git(repo, ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", old, up]);
	if (p.code !== 0 && p.code !== 1) throw new Error(`git merge-tree: ${p.err}`);
	const fields = p.out.toString("utf8").split("\0");
	const conflicted = new Set<string>(p.code === 1 ? fields.slice(1).filter(Boolean) : []);
	for (const base of out(repo, ["merge-base", "--all", old, up]).split("\n").filter(Boolean)) {
		const ours = new Map(diffSides(repo, base, old).map(c => [c.path, c.new]));
		for (const theirs of diffSides(repo, base, up)) if (ours.has(theirs.path)) conflicted.add(theirs.path);
	}
	return { state: "MERGED", conflicts: [...conflicted].sort() };
}

function sleep(ms: number): void { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function withIndexLock<T>(repo: string, apply: (index: string, tmp: string, publish: () => void) => T): T {
	const index = resolve(repo, out(repo, ["rev-parse", "--git-path", "index"])), lock = `${index}.lock`, tmp = `${index}.git-converge.${process.pid}.${randomUUID()}`;
	let held = false;
	for (let attempt = 0; attempt < 40; attempt++) {
		try { closeSync(openSync(lock, "wx", 0o644)); held = true; break; }
		catch (error) { if (!errno(error, "EEXIST")) throw error; sleep(Math.min(50 * (attempt + 1), 500)); }
	}
	if (!held) throw new Error("git index.lock stayed held for 10 s");
	try {
		return apply(index, tmp, () => {
			renameSync(tmp, lock); renameSync(lock, index); held = false;
		});
	} finally { if (existsSync(tmp)) unlinkSync(tmp); if (held) unlinkSync(lock); }
}

function indexTransaction(repo: string, paths: string[], decide: (now: Entries) => { path: string; side: Side }[]): void {
	withIndexLock(repo, (index, tmp, publish) => {
		const records = decide(indexEntries(repo, paths));
		if (!records.length) return;
		if (existsSync(index)) copyFileSync(index, tmp);
		out(repo, ["update-index", "-z", "--index-info"], indexBody(records), { GIT_INDEX_FILE: tmp });
		publish();
	});
}

/** Make only previously absent patch paths eligible for commit --only; a refused patch undoes it only while HEAD and the shared index are current. */
export function stagePatchNewPaths(repo: string, paths: string[], expectedHead: string): () => string | null {
	const headMoved = () => out(repo, ["rev-parse", "--verify", "HEAD^{commit}"]) !== expectedHead;
	const digest = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
	const staged = withIndexLock(repo, (index, tmp, publish) => {
		if (headMoved()) throw new Error("HEAD moved before patch staging");
		if (indexEntries(repo, paths).size !== 0) throw new Error("a new patch path is already in the shared index");
		copyFileSync(index, tmp);
		const env = { GIT_INDEX_FILE: tmp };
		out(repo, ["--literal-pathspecs", "add", "--intent-to-add", "--", ...paths], undefined, env);
		const additions = indexEntries(repo, paths, env);
		if (additions.size !== paths.length || paths.some(path => additions.get(path)?.[0]?.[2] !== "0"))
			throw new Error("Git did not stage exactly the requested new patch paths");
		const expected = digest(tmp);
		if (headMoved()) throw new Error("HEAD moved during patch staging");
		publish();
		return expected;
	});
	return () => withIndexLock(repo, (index, tmp, publish) => {
		if (headMoved()) return "HEAD moved since the patch staged its new paths";
		if (!existsSync(index) || digest(index) !== staged) return "the shared index changed since the patch staged its new paths";
		copyFileSync(index, tmp);
		out(repo, ["update-index", "-z", "--index-info"], indexBody(paths.map(path => ({ path, side: null }))), { GIT_INDEX_FILE: tmp });
		if (headMoved()) return "HEAD moved before patch index rollback";
		publish();
		return null;
	});
}
function setIndex(repo: string, records: IndexRecord[]): void {
	if (!records.length) return;
	indexTransaction(repo, records.map(r => r.path), now => {
		const raced = records.filter(r => !entriesEqual(now.get(r.path) ?? [], r.seen));
		if (raced.length) throw new Refused("INDEX_RACE", raced.map(r => ({ path: r.path, kind: "INDEX_RACE" })));
		return records;
	});
}
function restoreIndex(repo: string, plan: Plan, records: IndexRecord[]): string[] {
	const skipped: string[] = [];
	if (!records.length) return skipped;
	indexTransaction(repo, records.map(r => r.path), now => {
		const main = out(repo, ["rev-parse", "--verify", "refs/heads/main^{commit}"]), back: { path: string; side: Side }[] = [];
		for (const r of records) {
			const wrote: Entry[] = r.side ? [[r.side[0], r.side[1], "0"]] : [];
			const change = plan.changes.find(c => c.path === r.path);
			if (change && entriesEqual(now.get(r.path) ?? [], wrote) && equal(sideAt(repo, main, r.path), change.old)) {
				const first = r.seen[0]; back.push({ path: r.path, side: first ? [first[0], first[1]] : null });
			} else skipped.push(r.path);
		}
		return back;
	});
	return skipped;
}
function writePath(repo: string, path: string, next: Side): void {
	const parents = containedParents(repo, path, next !== null);
	const full = join(repo, path);
	if (next === null) {
		recheckParents(repo, path, parents);
		unlinkSync(full);
		let parent = dirname(full);
		while (parent !== repo && readdirSync(parent).length === 0) { rmdirSync(parent); parent = dirname(parent); }
		return;
	}
	const bytes = checkedBytes(repo, ["cat-file", "--filters", `--path=${path}`, next[1]]);
	recheckParents(repo, path, parents);
	const tmp = `${full}.git-converge.${process.pid}.${randomUUID()}.tmp`;
	try {
		recheckParents(repo, path, parents);
		if (next[0] === "120000") symlinkSync(bytes, tmp);
		else { writeFileSync(tmp, bytes, { flag: "wx" }); chmodSync(tmp, next[0] === "100755" ? 0o755 : 0o644); }
		recheckParents(repo, path, parents);
		renameSync(tmp, full);
	} finally {
		// Never follow a replacement parent while cleaning up our temporary leaf.
		try { recheckParents(repo, path, parents); if (existsSync(tmp)) unlinkSync(tmp); }
		catch (error) { if (!(error instanceof Refused) || error.reason !== "UNSAFE_PARENT") throw error; }
	}
}
function applyConverge(repo: string, plan: Plan): { new_head: string; worktree_written: number; index_updated: number; races: string[] } {
	if (plan.state === "AHEAD") return { new_head: plan.old, worktree_written: 0, index_updated: 0, races: [] };
	for (const c of plan.changes) containedParents(repo, c.path);
	const updates: IndexRecord[] = plan.changes.filter(c => c.index === "update").map(c => ({ path: c.path, seen: c.seen, side: c.new }));
	setIndex(repo, updates);
	let next: string;
	try {
		if (plan.state === "MERGED") {
			if (!plan.tree) throw new Error("Missing merge tree");
			const note = Object.entries(plan.resolutions).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([p, label]) => `\n${p}=${label}`).join("");
			next = out(repo, ["commit-tree", plan.tree, "-p", plan.old, "-p", plan.up, "-m", `Merge ${plan.remote}/main into main (git_converge)${note ? `\n\nResolved:${note}` : ""}`]);
		} else next = plan.up;
		if (git(repo, ["update-ref", "-m", "git_converge", "refs/heads/main", next, plan.old]).code !== 0) throw new RefMoved();
	} catch (error) {
		const skipped = restoreIndex(repo, plan, updates);
		if (error instanceof RefMoved) throw new RefMoved(skipped);
		if (skipped.length) throw new Error(`${error instanceof Error ? error.message : String(error)}; index restore left peer-restaged paths ${JSON.stringify(skipped)}`, { cause: error });
		throw error;
	}
	let written = 0; const races: string[] = [];
	for (const c of plan.changes) {
		if (c.worktree !== "write") continue;
		try {
			// CONVERGEDIRTY1: a dirty overlap did not match c.old; only the owner-resolved path skips the recheck.
			if (c.owner === undefined && !equal(worktreeSides(repo, [c.path], plan.filemode).get(c.path) ?? null, c.old, plan.filemode)) { races.push(c.path); continue; }
			writePath(repo, c.path, c.new); written++;
		} catch (error) {
			if (!(error instanceof Refused) || error.reason !== "UNSAFE_PARENT") throw error;
			races.push(c.path);
		}
	}
	// A dirty unrelated path legitimately makes refresh return nonzero; it is not an apply failure.
	git(repo, ["update-index", "-q", "--refresh"]);
	return { new_head: next, worktree_written: written, index_updated: updates.length, races };
}
type ConvergeLock = { path: string; common: string; ref: string; token: string };
type LockScope = { dir: string; boot: string; dev: string; ino: string };
const SCOPED_LOCK = "scope-v1:";
function directoryIdentity(dir: string): { dev: string; ino: string } | null {
	try {
		const stat = statSync(dir, { bigint: true });
		return stat.isDirectory() && stat.dev > 0n && stat.ino > 0n
			? { dev: String(stat.dev), ino: String(stat.ino) } : null;
	} catch (error) {
		if (errno(error, "ENOENT") || errno(error, "EACCES") || errno(error, "EPERM") || errno(error, "ENOTDIR")) return null;
		throw error;
	}
}
async function lockScope(dir: string): Promise<LockScope | null> {
	// Worktrees and aliases share the common Git directory; device/inode alone cannot distinguish boots.
	const identity = directoryIdentity(dir), boot = await readBootId();
	if (typeof boot !== "string") throw new Refused("TOOL_TIMEOUT", [{ path: "", kind: "TOOL_TIMEOUT", detail: boot.timedOut }]);
	return identity && BOOT_ID.test(boot) ? { dir, boot, ...identity } : null;
}
function casOwner(repo: string, ref: string, token: string, text: string, local: LockScope | null, proof: ConvergeCopyProof | undefined): number | "copied" | null {
	const [pidText, stamp, ...extra] = text.trim().split("\n");
	if (!pidText || !stamp || extra.length) throw unverifiedLock("Lock authority token is not verifiable");
	if (!stamp.startsWith(SCOPED_LOCK)) return liveOwner(pidText);

	const pid = Number(pidText);
	let record: unknown;
	try { record = JSON.parse(stamp.slice(SCOPED_LOCK.length)); }
	catch { throw unverifiedLock("Lock authority scope is not valid JSON"); }
	const { dir, boot, dev, ino, start, nonce } = (record ?? {}) as Partial<Record<keyof LockScope | "start" | "nonce", unknown>>;
	if (!/^[1-9]\d*$/.test(pidText) || !Number.isSafeInteger(pid) ||
		typeof dir !== "string" || !isAbsolute(dir) || dir.includes("\0") ||
		typeof boot !== "string" || !BOOT_ID.test(boot) ||
		typeof dev !== "string" || !/^[1-9]\d*$/.test(dev) ||
		typeof ino !== "string" || !/^[1-9]\d*$/.test(ino) ||
		typeof start !== "string" || !start || typeof nonce !== "string" || !BOOT_ID.test(nonce)) {
		throw unverifiedLock("Lock authority scope is not verifiable");
	}
	// A lock from another boot may be a live peer on shared storage; it is never inferred stale (CONVERGEBOOT1).
	if (!local || local.boot !== boot) throw unverifiedLock("Lock authority boot cannot be matched");
	if (local.dir !== dir) {
		const original = directoryIdentity(dir);
		if (original?.dev !== dev || original.ino !== ino) throw unverifiedLock("Lock authority is on a different device. Run omp-kit converge --repo PATH --apply --yes --no-fetch on the original checkout before retrying land; do not delete the authority ref.");
		// SAVEFAST3: a same-device copy is the private checkout's own ref, whatever the canonical holder does.
		if (local.dev === dev) return "copied";
		const holder = knownIncarnationOwner(pid, start);
		if (holder !== null) return holder;
		if (copiedLockProofValid(repo, ref, token, local, { dir, dev, ino }, proof)) return "copied";
		throw unverifiedLock("Lock authority is on a different device. Run omp-kit converge --repo PATH --apply --yes --no-fetch on the original checkout before retrying land; do not delete the authority ref.");
	}
	if (local.ino === ino) return knownIncarnationOwner(pid, start);
	const original = directoryIdentity(dir);
	if (original?.dev !== dev || original.ino !== ino) throw unverifiedLock("Lock authority original Git directory cannot be matched");
	return "copied";
}
function unverifiedLock(detail: string): Refused {
	return new Refused("CONVERGE_LOCK_UNVERIFIED", [{ path: "", kind: "CONVERGE_LOCK_UNVERIFIED", detail }]);
}
/** Diagnose the observed ref store without following, mutating, or attributing the lock. */
function refLockRefusal(path: string, observed: string): Refused | undefined {
	const lock = refStoreShape(path);
	if (lock.kind === "unverified") return unverifiedLock(`Hostile ref lock: ${lock.detail} (${observed})`);
	if (lock.kind === "regular") return new Refused("CONVERGE_REF_LOCKED", [{
		path: "", kind: "CONVERGE_REF_LOCKED",
		detail: `${path} exists (owner unverified; ${observed}). Leave it to the owning Git operation to resolve, then retry converge in the original checkout.`,
	}]);
}
function refusedRefUpdate(common: string, ref: string, failure: string): Refused {
	const lockPath = join(common, `${ref}.lock`);
	const observed = failure.split("\n").slice(-4).join(" ").slice(-300) || "git update-ref exited nonzero without a message";
	const blockage = refLockRefusal(lockPath, observed) ?? refLockRefusal(join(common, "packed-refs.lock"), observed);
	if (blockage) return blockage;
	const target = refStoreShape(join(common, ref));
	if (target.kind === "unverified") return unverifiedLock(`Unverified ref store entry: ${target.detail} (${observed})`);
	return unverifiedLock(`git update-ref failed with no observed ref lock (${observed})`);
}
function preflightRefLocks(repo: string, refs: string[]): Refused | null {
	const common = out(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	for (const path of [join(common, "packed-refs.lock"), ...refs.map(ref => join(common, `${ref}.lock`))]) {
		const shape = refStoreShape(path);
		if (shape.kind === "absent") continue;
		if (shape.kind === "unverified") return unverifiedLock(`Hostile ref lock: ${shape.detail} (${path})`);
		const verdict = judgeStaleRefLock(path);
		if (verdict === "stale") return new Refused("CONVERGE_STALE_REF_LOCK", [{ path: "", kind: "CONVERGE_STALE_REF_LOCK", detail: `Stale empty Git ref-store lock ${path} predates our custody file on the same filesystem clock and has no holder; inspect it without unlinking from this command.` }]);
		if (verdict === "held") return new Refused("CONVERGE_REF_LOCKED", [{ path: "", kind: "CONVERGE_REF_LOCKED", detail: `Git ref-store lock ${path} exists (owner unverified); inspect the lock without deleting it; retry after the contention is resolved.` }]);
		return unverifiedLock(`Git ref-store lock ${path} is not proven stale or held (holder proof unavailable)`);
	}
	return null;
}
function liveOwner(text: string): number | null {
	const pidText = text.split("\n")[0]?.trim() ?? "";
	// The converge lock keeps JSON {pid,start_time} in place; PIDIDENT1: only a live pid with the recorded start holds it.
	if (pidText.startsWith("{")) return liveIncarnationOwner(pidText);
	const pid = Number(pidText);
	if (!pidText || !Number.isSafeInteger(pid) || pid < 0 || [...pidText].some(c => c < "0" || c > "9")) throw unverifiedLock("Lock owner PID is not verifiable");
	try { process.kill(pid, 0); return pid; }
	catch (error) { if (errno(error, "ESRCH")) return null; if (errno(error, "EPERM")) return pid; throw error; }
}
function liveIncarnationOwner(json: string): number | null {
	let metadata: unknown;
	try { metadata = JSON.parse(json); } catch { throw unverifiedLock("Lock metadata is not valid JSON {pid,start_time}"); }
	const { pid, start_time: start } = (metadata ?? {}) as { pid?: unknown; start_time?: unknown };
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || typeof start !== "string" || !start) throw unverifiedLock("Lock metadata is not valid JSON {pid,start_time}");
	return knownIncarnationOwner(pid, start);
}
function knownIncarnationOwner(pid: number, start: string): number | null {
	const probe = probeIncarnationSync({ pid, start });
	if (probe.state === "unknown") throw unverifiedLock(`Unable to verify the lock owner's process incarnation: ${probe.evidence.reason}`);
	return probe.state === "live" ? pid : null;
}
function readAuthority(repo: string, ref: string): string | null {
	const result = git(repo, ["rev-parse", "-q", "--verify", ref]);
	if (result.code === 1) return null;
	if (result.code !== 0) throw new Error(`git rev-parse lock authority: ${result.err}`);
	return result.out.toString().trim();
}
function recordRefusal(result: ConvergeResult, error: Refused): void {
	Object.assign(result, { state: "REFUSED", reason: error.reason });
	result.conflicts.push(...error.conflicts);
}
type LockRelease = { reason: "CONVERGE_LOCK_LOST" | "CONVERGE_REF_RELEASE_FAILED"; detail: string } | null;
function releaseLock(repo: string, lock: ConvergeLock): LockRelease {
	const lost = (detail = "Converge lock authority changed before release"): LockRelease => ({ reason: "CONVERGE_LOCK_LOST", detail });
	const observed = git(repo, ["rev-parse", "-q", "--verify", lock.ref]);
	if (observed.code === 0 && observed.out.toString().trim() !== lock.token) return lost();
	if (observed.code === 1) return lost("Converge lock authority no longer holds our token before release");
	if (observed.code !== 0) return { reason: "CONVERGE_REF_RELEASE_FAILED", detail: observed.err };
	// Keep CAS authority until the PID file has been released; another conforming acquirer cannot replace it meanwhile.
	let pidError: unknown = null;
	try {
		if (readFileSync(lock.path, "utf8") !== String(process.pid)) throw new Error("Converge PID file changed before release");
		unlinkSync(lock.path);
	} catch (error) { if (!errno(error, "ENOENT")) pidError = error; }
	const env = Object.fromEntries(Object.entries(environment()).filter((entry): entry is [string, string] => entry[1] !== undefined));
	const removed = runSync(["git", "-C", repo, "update-ref", "-d", lock.ref, lock.token], { cwd: repo, env, deadline_s: 30, max_output_bytes: 8 * 1024 * 1024 });
	const stderr = new TextDecoder().decode(removed.stderr);
	let released: LockRelease = null;
	if (removed.rc !== 0 || removed.timed_out || removed.truncated) { const reread = git(repo, ["rev-parse", "-q", "--verify", lock.ref]), stored = reread.code === 0 ? reread.out.toString().trim() : null; released = stored !== null && stored !== lock.token ? lost() : { reason: "CONVERGE_REF_RELEASE_FAILED", detail: stderr }; }
	if (pidError) throw pidError;
	return released;
}
function takeLock(repo: string, common: string, local: LockScope | null, proof: ConvergeCopyProof | undefined): ConvergeLock {
	// Git's files backend locks packed-refs when deleting a ref, even if it is
	// loose. Don't take over authority if we can already see that release is blocked.
	const blockage = refLockRefusal(join(common, "packed-refs.lock"), "Git needs this lock to delete the converge authority on release");
	if (blockage) throw blockage;
	const path = join(out(repo, ["rev-parse", "--absolute-git-dir"]), "git_converge.lock"), ref = "refs/omp-kit/converge-lock";
	// Git serializes ref updates and compares the exact prior token, so stale takeover cannot delete a replacement owner's lock.
	const nonce = randomUUID(), owner = local && incarnationSync(process.pid);
	// Keep the numeric first line and a single nonce line so older readers still mutually exclude by PID.
	const stamp = owner ? SCOPED_LOCK + JSON.stringify({ ...local, start: owner.start, nonce }) : nonce;
	const token = out(repo, ["hash-object", "-w", "--stdin"], `${process.pid}\n${stamp}\n`);
	for (let attempt = 0; attempt < 20; attempt++) {
		const previous = readAuthority(repo, ref);
		let copied = false;
		if (previous) {
			const owner = git(repo, ["cat-file", "blob", previous]);
			if (owner.code !== 0) throw unverifiedLock("Lock authority token is not verifiable");
			const holder = casOwner(repo, ref, previous, owner.out.toString(), local, proof);
			copied = holder === "copied";
			if (typeof holder === "number") throw new Refused("CONVERGE_BUSY", [{ path: "", kind: "CONVERGE_BUSY", detail: `pid ${holder}` }]);
		}
		const update = git(repo, ["update-ref", ref, token, previous ?? "0".repeat(token.length)]);
		if (update.code !== 0) {
			// A moved token is a lost CAS and can be retried; an unchanged token is never safe to touch.
			if (readAuthority(repo, ref) !== previous) { sleep(10); continue; }
			throw refusedRefUpdate(common, ref, update.err);
		}
		// A native Git operation can replace a copied ref independently; do not touch the PID file if our claim was displaced.
		if (copied && readAuthority(repo, ref) !== token) throw new Refused("CONVERGE_BUSY");
		let heldFile = false;
		try {
			// Admission for the incumbent PID-file protocol is serialized by our CAS authority.
			try {
				const text = readFileSync(path, "utf8");
				// A dead CAS token proves ownership of an interrupted empty PID-file write; without it an empty file is not reclaimable.
				const holder = !text.trim() && previous && !copied ? null : liveOwner(text);
				if (holder !== null) throw new Refused("CONVERGE_BUSY", [{ path: "", kind: "CONVERGE_BUSY", detail: `pid ${holder}` }]);
				if (copied) throw unverifiedLock("A copied lock token cannot authorize removing a local PID file");
				unlinkSync(path);
			} catch (error) { if (!errno(error, "ENOENT")) throw error; }
			const fd = openSync(path, "wx", 0o644);
			try { writeFileSync(fd, String(process.pid)); heldFile = true; } finally { closeSync(fd); }
			return { path, common, ref, token };
		} catch (error) {
			if (heldFile) unlinkSync(path);
			const restore = copied && previous ? ["update-ref", ref, previous, token] : ["update-ref", "-d", ref, token];
			if (git(repo, restore).code !== 0) throw new Error("Converge lock authority changed during failed admission", { cause: error });
			throw error;
		}
	}
	throw new Refused("CONVERGE_BUSY");
}
const LOCK_POLL_MS = 500;
/** Retry a busy lock or an unanswered boot query (CONVERGEBOOT2), only until the deadline; every other refusal propagates at once. */
async function takeLockWaiting(repo: string, waitMs: number, proof?: ConvergeCopyProof): Promise<ConvergeLock> {
	const deadline = Date.now() + waitMs, common = out(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	for (;;) {
		try {
			return takeLock(repo, common, await lockScope(common), proof);
		} catch (error) {
			if (!(error instanceof Refused) || !["CONVERGE_BUSY", "TOOL_TIMEOUT"].includes(error.reason) || Date.now() >= deadline) throw error;
		}
		await Bun.sleep(Math.min(LOCK_POLL_MS, Math.max(0, deadline - Date.now())));
	}
}
/** PRBRANCH1 follow-up (Board 114676, contract 34335): after a verified publication, bind local main to the proved hosted commit without network, fetch or waiting; any other path returns a typed deferral. */
export async function convergePublishedTip(options: { repo: string; sha: string; lockWaitMs?: number }): Promise<ConvergeResult> {
	const repo = resolve(options.repo), start = performance.now();
	const result: ConvergeResult = { repo, state: null, reason: null, applied: false, pushed: false, conflicts: [], elapsed_s: 0 };
	const done = (): ConvergeResult => { result.elapsed_s = Math.round(performance.now() - start) / 1000; return result; };
	const requested = options.sha.trim();
	if (!/^[0-9a-f]{7,40}$/.test(requested)) { result.reason = "TIP_SHA_INVALID"; return done(); }
	if (git(repo, ["cat-file", "-e", `${requested}^{commit}`]).code !== 0) { result.reason = "TIP_OBJECT_MISSING"; return done(); }
	let lock: ConvergeLock;
	try {
		const blocked = preflightRefLocks(repo, ["refs/omp-kit/converge-lock", "refs/heads/main"]);
		if (blocked) throw blocked;
		lock = await takeLockWaiting(repo, options.lockWaitMs ?? 0);
	} catch (error) {
		if (!(error instanceof Refused)) throw error;
		recordRefusal(result, error);
		return done();
	}
	try {
		const old = out(repo, ["rev-parse", "--verify", "refs/heads/main^{commit}"]);
		const target = out(repo, ["rev-parse", "--verify", `${requested}^{commit}`]);
		if (old === target) { Object.assign(result, { state: "MERGED", applied: false }); return done(); }
		// Local main may hold its own commits; the catch-up merges the hosted commit from local objects only.
		const plan = planBetween(repo, old, target, {});
		Object.assign(result, { state: plan.state, old: plan.old, up: plan.up, paths: plan.changes.length, resolutions: plan.resolutions });
		try {
			Object.assign(result, applyConverge(repo, plan), { applied: true });
		} catch (error) {
			// A peer moved local main between observation and CAS; no retry: the caller already published.
			if (error instanceof RefMoved) { result.reason = "LOCAL_REF_MOVED"; return done(); }
			throw error;
		}
		return done();
	} finally {
		const released = releaseLock(repo, lock);
		if (released) {
			result.state = "REFUSED";
			result.reason ??= released.reason;
			if (released.reason === "CONVERGE_REF_RELEASE_FAILED") result.conflicts.push({ path: "", kind: released.reason, detail: released.detail });
		}
	}
}

/** Report by default. --push implies apply. Refusals preserve peer state; unexpected Git/I/O failures throw. */
export async function convergeRepository(options: ConvergeOptions): Promise<ConvergeResult> {
	const repo = resolve(options.repo), apply = options.apply === true || options.push === true, start = performance.now();
	const result: ConvergeResult = { repo, state: null, reason: null, applied: false, pushed: false, conflicts: [], elapsed_s: 0 };
	const done = (): ConvergeResult => { result.elapsed_s = Math.round((performance.now() - start)) / 1000; return result; };
	let lock: ConvergeLock | undefined;
	try {
		if (apply) {
			const blocked = preflightRefLocks(repo, ["refs/omp-kit/converge-lock", "refs/heads/main"]);
			if (blocked) throw blocked;
			lock = await takeLockWaiting(repo, options.lockWaitMs ?? 0, options.verifiedCopy);
		}
		for (let attempt = 0; attempt < 3; attempt++) {
			const plan = planConverge(repo, options.fetch !== false || attempt > 0, options.resolutions ?? {});
			Object.assign(result, { state: plan.state, old: plan.old, up: plan.up, paths: plan.changes.length, resolutions: plan.resolutions });
			if (!apply) return done();
			try { Object.assign(result, applyConverge(repo, plan), { applied: true }); }
			catch (error) { if (!(error instanceof RefMoved)) throw error; if (error.restore_skipped.length) (result.restore_skipped ??= []).push(...error.restore_skipped); continue; }
			if (!options.push) return done();
			const head = out(repo, ["rev-parse", "refs/heads/main"]);
			const publishedCommits = Number(out(repo, ["rev-list", "--count", `${plan.up}..${head}`]));
			if (options.beforePush) {
				const admission = await options.beforePush(head, plan.up);
				if (!admission.allow) {
					result.state = "REFUSED";
					result.reason = admission.reason ?? "PRE_PUSH_REFUSED";
					return done();
				}
				// LANDSAVED1 (ompkit-1ra0d.170): the check judged `head`; if local main moved, refuse without pushing so the new tip is checked.
				const freshHead = out(repo, ["rev-parse", "refs/heads/main"]);
				if (freshHead !== head) {
					result.state = "REFUSED";
					result.reason = "LOCAL_REF_MOVED";
					return done();
				}
			}
			// LANDPUSH1: the bounded push may still complete on interruption; it is unverified, never failed, and the remote is verified below.
			let pushCode = 1, pushErr = "", pushTimedOut = false;
			const transport = result.transport_ms ??= { push: 0, hosted_verify: 0 };
			const pushStarted = performance.now();
			if (options.pushDeadlineS === undefined) {
				const pushed = git(repo, ["push", "--porcelain", plan.remote, `${head}:refs/heads/main`], undefined, options.pushEnv);
				pushCode = pushed.code; pushErr = pushed.err;
			} else {
				const pushEnv: Record<string, string> = {};
				for (const [key, value] of Object.entries(environment(options.pushEnv))) if (value !== undefined) pushEnv[key] = value;
				const run = await kitlibRun(["git", "push", "--porcelain", plan.remote, `${head}:refs/heads/main`], {
					cwd: repo, env: pushEnv, deadline_s: options.pushDeadlineS,
					max_output_bytes: 8 * 1024 * 1024, max_total_bytes: 8 * 1024 * 1024,
				});
				const decoder = new TextDecoder();
				pushCode = run.rc ?? 1; pushErr = decoder.decode(run.stderr);
				pushTimedOut = run.timed_out || run.killed || run.rc === null;
				if (pushTimedOut) result.push_output = { out: decoder.decode(run.stdout), err: pushErr };
			}
			transport.push += performance.now() - pushStarted;
			const verifyStarted = performance.now();
			let remote = out(repo, ["ls-remote", plan.remote, "refs/heads/main"]).split("\t")[0];
			// A successful or silent push followed by the old ref is inconclusive; re-observe once, never push again.
			const ambiguousReadback = !pushTimedOut && remote === plan.up && (pushCode === 0 || pushErr.trim() === "");
			if (ambiguousReadback) {
				try {
					const probe = await kitlibRun(["git", "-C", repo, "ls-remote", "--exit-code", "--refs", plan.remote, "refs/heads/main"], {
						cwd: repo, env: Object.fromEntries(Object.entries(environment()).filter((entry): entry is [string, string] => entry[1] !== undefined)),
						deadline_s: 8, max_output_bytes: 4096,
					});
					if (probe.rc === 0 && !probe.timed_out && !probe.killed && !probe.truncated) {
						const row = /^([0-9a-f]{40}|[0-9a-f]{64})\trefs\/heads\/main$/.exec(new TextDecoder().decode(probe.stdout).trim());
						if (row) remote = row[1];
					}
				} catch { /* the acknowledgement remains unverified */ }
			}
			transport.hosted_verify += performance.now() - verifyStarted;
			if (remote === head) { result.pushed = true; result.remote_after = head; result.published_commits = publishedCommits; return done(); }
			if (pushTimedOut || ambiguousReadback) {
				result.state = "REFUSED";
				result.reason = "PUSH_UNVERIFIED";
				result.push_error = pushErr.slice(-400);
				result.remote_after = remote;
				return done();
			}
			if (remote === plan.up) {
				result.reason = "PUSH_FAILED";
				result.push_error = pushErr.slice(-400);
				result.remote_after = remote;
				return done();
			}
			if (options.beforePush) {
				result.state = "REFUSED";
				result.reason = "PUSH_REJECTED";
				result.push_error = pushErr.slice(-400);
				result.remote_after = remote;
				return done();
			}
		}
		result.reason = "RETRIES_EXHAUSTED"; return done();
	} catch (error) {
		if (!(error instanceof Refused)) throw error;
		result.state = "REFUSED"; result.reason = error.reason; result.conflicts = error.conflicts; return done();
	} finally {
		if (lock) {
			const released = releaseLock(repo, lock);
			if (released) {
				result.state = "REFUSED";
				result.reason = released.reason;
				result.conflicts.push({ path: "", kind: released.reason, detail: released.detail });
			}
		}
	}
}
export async function convergeCommand(request: ParsedCommand): Promise<CliResult> {
	const usage = (message: string): CliResult => ({ code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "CONVERGE_USAGE", message, remediation: "Use converge --repo PATH [--apply|--push] [--yes] [--no-fetch] [--ours PATH]... [--theirs PATH]..." }], verification: "NOT_RUN" });
	const { flags, json, robot } = request, repo = flags.get("--repo"), apply = flags.has("--apply"), push = flags.has("--push");
	if (typeof repo !== "string" || !repo) return usage("--repo requires a repository path");
	// The dispatcher confirms explicit --apply; push implies apply even without that flag.
	if (push && !apply && !await confirmMutation({ action: "converge", explicit: true, yes: flags.has("--yes"), json, robot, noColor: flags.has("--no-color") }))
		return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "CONSENT_REQUIRED", message: "converge was not confirmed; no mutation was attempted", remediation: "Review the plan, then pass --yes or type CONFIRM at an interactive terminal." }], verification: "NOT_RUN" };
	const resolutions: Record<string, "ours" | "theirs"> = Object.create(null);
	// The CLI preserves original converge arguments here, including cross-flag declaration order.
	const args = request.commandArgs ?? [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i], flag = arg?.startsWith("--ours=") ? "--ours" : arg?.startsWith("--theirs=") ? "--theirs" : arg;
		if (flag !== "--ours" && flag !== "--theirs") continue;
		const path = arg === flag ? args[++i] : arg?.slice(flag.length + 1);
		if (!path || path.startsWith("--")) return usage(`${flag} needs a path`);
		resolutions[path] = flag === "--ours" ? "ours" : "theirs";
	}
	if (!args.length && (flags.has("--ours") || flags.has("--theirs"))) return usage("Owner declarations require their original ordered arguments");
	try {
		const result = await convergeRepository({ repo, apply, push, fetch: !flags.has("--no-fetch"), resolutions });
		if (result.state !== "REFUSED") return { code: push && !result.pushed ? 3 : 0, data: { ...result }, verification: "PERFORMED" };
		const reason = result.reason ?? "CONVERGE_REFUSED", paths = [...new Set(result.conflicts.map(conflict => conflict.path).filter(Boolean))];
		return { code: 1, data: { ...result, overall: "REFUSED" }, errors: [{ code: reason, message: `converge refused (${reason})${paths.length ? ` at ${paths.join(", ")}` : ""}`, remediation: "Inspect the reported conflicts read-only (git status, git diff, or converge without --apply) and resolve them before retrying." }], verification: "PERFORMED" };
	} catch (error) {
		return { code: 3, data: { overall: "UNVERIFIED" }, errors: [{ code: "CONVERGE_FAILED", message: error instanceof Error ? error.message : String(error), remediation: "Inspect the reported Git/I/O failure and repository state before retrying; do not force-push." }], verification: "UNVERIFIED" };
	}
}

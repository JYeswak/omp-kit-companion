import { createHash, randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statfsSync, symlinkSync, writeSync } from "node:fs";
import type { Stats } from "node:fs";
import { basename, dirname, join } from "node:path";
import { MountpointGuardError, requireArchiveVolume, statArchiveFile } from "./kitlib/mountpoint.ts";
import { runSync } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { isValidCheckoutName, isValidDiffPath } from "./ovnfs-checkouts.ts";
import {
	payloadOf,
	PRESERVATION_MAX_BYTES,
	verifyPreservedArchive as verifyArchive,
	type PreservedAnchor,
	type PreservedBundle,
	type PreservedFile,
	type PreservedIndexEntry,
	type PreservedManifest,
	type PreservedRoot,
} from "./checkout-reap-schema.ts";

const DEADLINE_S = 30;
const MAX_OUTPUT = PRESERVATION_MAX_BYTES + 4096;
const MAX_PRIVATE_FILES = 10_000;
const ARCHIVE_FREE_CEILING = 100 * 1024 * 1024 * 1024;

function envWith(extra: Record<string, string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) out[key] = value;
	out.GIT_TERMINAL_PROMPT = "0";
	out.GIT_OPTIONAL_LOCKS = "0";
	out.GIT_CONFIG_NOSYSTEM = "1";
	return { ...out, ...extra };
}
interface GitRun {
	rc: number | null;
	timed_out: boolean;
	killed: boolean;
	truncated: boolean;
	stdout: Uint8Array;
	stderr: Uint8Array;
}
export function git(cwd: string, args: readonly string[], extraEnv: Record<string, string> = {}, max = MAX_OUTPUT): GitRun {
	try {
		const run = runSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.quotepath=false", ...args], {
			cwd, deadline_s: DEADLINE_S, max_output_bytes: max, env: extraEnv === undefined ? undefined : envWith(extraEnv),
		});
		return { rc: run.rc, timed_out: run.timed_out, killed: run.killed, truncated: run.truncated, stdout: run.stdout, stderr: run.stderr };
	} catch (error) {
		return { rc: 1, timed_out: false, killed: false, truncated: false, stdout: new Uint8Array(), stderr: new TextEncoder().encode(String(error)) };
	}
}
export function ok(r: GitRun): boolean {
	return r.rc === 0 && !r.timed_out && !r.killed && !r.truncated;
}
export function outText(r: GitRun): string {
	return new TextDecoder().decode(r.stdout);
}
export function sha256(data: Buffer | Uint8Array | string): string {
	return createHash("sha256").update(data).digest("hex");
}
export function gitBlobOid(data: Buffer): string {
	const header = Buffer.from(`blob ${data.length}\0`);
	return createHash("sha1").update(header).update(data).digest("hex");
}
function modeBits(stat: Stats): number {
	return stat.mode & 0o7777;
}
export function boundedRead(path: string): Buffer | null {
	try {
		const stat = lstatSync(path);
		if (!stat.isFile() || stat.size > PRESERVATION_MAX_BYTES) return null;
		const bytes = readFileSync(path);
		return bytes.length === stat.size ? bytes : null;
	} catch {
		return null;
	}
}
export function writeDurable(path: string, data: Buffer | string, mode: number): boolean {
	try {
		const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, mode);
		try {
			const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
			let offset = 0;
			while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		return true;
	} catch {
		return false;
	}
}
function fsyncDir(dir: string): void {
	try {
		const fd = openSync(dir, constants.O_RDONLY);
		try { fsyncSync(fd); } finally { closeSync(fd); }
	} catch { /* best effort: the files are already fsynced */ }
}
function copyRegular(src: string, dst: string, mode: number): boolean {
	const bytes = boundedRead(src);
	if (bytes === null) return false;
	mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
	return writeDurable(dst, bytes, mode);
}
function copyTreeEntry(src: string, dst: string): boolean {
	let stat: Stats;
	try { stat = lstatSync(src); } catch { return false; }
	mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
	if (stat.isSymbolicLink()) {
		try { symlinkSync(readlinkSync(src), dst); } catch { return false; }
		return true;
	}
	if (!stat.isFile()) return false;
	if (!copyRegular(src, dst, modeBits(stat) || 0o600)) return false;
	try { chmodSync(dst, modeBits(stat)); } catch { return false; }
	return true;
}
export function walk(root: string, rel: string, out: string[]): void {
	const abs = rel === "" ? root : join(root, rel);
	let entries: ReturnType<typeof readdirSync>;
	try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
	for (const entry of entries) {
		const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
		if (childRel === ".git" || childRel.startsWith(".git/")) continue;
		let stat: Stats;
		try { stat = lstatSync(join(root, childRel)); } catch { continue; }
		if (stat.isDirectory()) {
			out.push(childRel);
			walk(root, childRel, out);
		} else {
			out.push(childRel);
		}
	}
}
export function snapshotFile(root: string, rel: string): PreservedFile {
	const abs = join(root, rel);
	try {
		const stat = lstatSync(abs);
		if (stat.isSymbolicLink()) {
			const target = readlinkSync(abs);
			return { path: rel, type: "symlink", mode: modeBits(stat), size: Buffer.byteLength(target), sha256: sha256(target), target };
		}
		if (stat.isFile()) {
			const bytes = boundedRead(abs);
			if (bytes === null) return { path: rel, type: "absent", mode: 0, size: 0, sha256: null, target: null };
			return { path: rel, type: "file", mode: modeBits(stat), size: bytes.length, sha256: sha256(bytes), target: null };
		}
		return { path: rel, type: "dir", mode: modeBits(stat), size: 0, sha256: null, target: null };
	} catch {
		return { path: rel, type: "absent", mode: 0, size: 0, sha256: null, target: null };
	}
}
function gitPathList(r: GitRun): string[] | null {
	if (!ok(r)) return null;
	const paths: string[] = [];
	for (const token of outText(r).split("\0")) if (token.length > 0) paths.push(token);
	return paths;
}
function parseNumstat(r: GitRun): string[] | null {
	if (!ok(r)) return null;
	const parts = outText(r).split("\0");
	const paths: string[] = [];
	for (let i = 0; i < parts.length; i++) {
		const token = parts[i] ?? "";
		if (token.length === 0) continue;
		const fields = token.split("\t");
		if (fields.length === 3 && fields[2] !== "") paths.push(fields[2] as string);
		else if (fields.length === 3 && fields[2] === "") {
			if (parts[i + 1]) paths.push(parts[i + 1] as string);
			if (parts[i + 2]) paths.push(parts[i + 2] as string);
			i += 2;
		}
	}
	return paths;
}
export function parseStage(r: GitRun): PreservedIndexEntry[] | null {
	if (!ok(r)) return null;
	const entries: PreservedIndexEntry[] = [];
	for (const token of outText(r).split("\0")) {
		if (token.length === 0) continue;
		const tab = token.indexOf("\t");
		if (tab < 0) return null;
		const [mode, oid, stageText] = token.slice(0, tab).split(" ");
		const path = token.slice(tab + 1);
		if (!mode || !oid || !stageText || !isValidDiffPath(path)) return null;
		const stage = Number(stageText);
		if (!Number.isInteger(stage) || stage !== 0) return null;
		entries.push({ path, mode, oid, stage, assumeUnchanged: false, skipWorktree: false, gitlink: mode === "160000", sha256: null, bytes: 0 });
	}
	return entries.sort((a, b) => a.path.localeCompare(b.path));
}
export function parseFlags(r: GitRun): Map<string, string> | null {
	if (!ok(r)) return null;
	const flags = new Map<string, string>();
	for (const token of outText(r).split("\0")) {
		if (token.length === 0) continue;
		if (token.length < 3 || token[1] !== " ") return null;
		flags.set(token.slice(2), token[0] as string);
	}
	return flags;
}
function parseLsTree(r: GitRun): Map<string, { mode: string; oid: string; type: string }> | null {
	if (!ok(r)) return null;
	const map = new Map<string, { mode: string; oid: string; type: string }>();
	for (const token of outText(r).split("\0")) {
		if (token.length === 0) continue;
		const tab = token.indexOf("\t");
		if (tab < 0) return null;
		const [mode, type, oid] = token.slice(0, tab).split(" ");
		const path = token.slice(tab + 1);
		if (!mode || !type || !oid) return null;
		map.set(path, { mode, oid, type });
	}
	return map;
}

export interface PreserveCheckoutInput {
	name: string;
	checkoutPath: string;
	sourceRepo: string;
	archiveRoot: string;
	now?: number;
	tmpRoot?: string;
	/** OID of the authoritative tip (fresh origin/main) for the exact-reachability test. */
	authoritativeTip?: string;
	/** The checkout base commit, when known; the captured base tree is still checked against it. */
	baseCommit?: string;
	/** Fail-closed capacity: finite free bytes on the archive volume; null/unknown refuses unless an offsite root verifies. */
	freeBytes?: () => number | null;
	floorBytes?: number;
	/** Alternate volume for a verified offsite copy when local capacity is exhausted or verification fails there. */
	offsiteRoot?: string;
	/** Test seam for two-stage offsite verification; production verifies with `verifyPreservedArchive`. */
	verify?: (dir: string) => { verified: boolean; reason: string; manifest: PreservedManifest | null };
}
export interface PreserveCheckoutResult {
	verified: boolean;
	reason: string;
	archiveDir: string;
	manifest: PreservedManifest | null;
	emptyWorktree: boolean;
	offsite: boolean;
	patchBytes: number;
}

function fail(archiveDir: string, reason: string): PreserveCheckoutResult {
	return { verified: false, reason, archiveDir, manifest: null, emptyWorktree: false, offsite: false, patchBytes: 0 };
}

function authoritativeTipOf(input: PreserveCheckoutInput): string | null {
	if (input.authoritativeTip && /^[0-9a-f]{40}$/.test(input.authoritativeTip)) return input.authoritativeTip;
	for (const [repo, args] of [[input.checkoutPath, ["rev-parse", "--verify", "origin/main^{commit}"]], [input.sourceRepo, ["rev-parse", "--verify", "refs/heads/main^{commit}"]]] as const) {
		const r = git(repo, args);
		if (ok(r)) {
			const oid = outText(r).trim();
			if (/^[0-9a-f]{40}$/.test(oid)) return oid;
		}
	}
	return null;
}
function isReachable(checkout: string, source: string, oid: string, tip: string): boolean {
	for (const repo of [checkout, source]) {
		const r = git(repo, ["merge-base", "--is-ancestor", oid, tip]);
		if (r.rc === 0 && !r.timed_out && !r.truncated) return true;
		if (r.rc === 1 && !r.timed_out && !r.truncated) continue;
	}
	return false;
}

function capturePrivate(checkoutPath: string): PreservedFile[] | null {
	const status = git(checkoutPath, ["status", "--ignored", "--porcelain=v1", "-z", "--untracked-files=all"]);
	if (!ok(status)) return null;
	const parts = outText(status).split("\0");
	const roots = new Set<string>();
	for (let i = 0; i < parts.length; i++) {
		const token = parts[i] ?? "";
		if (token.length === 0) continue;
		if (token.length < 4 || token[2] !== " ") return null;
		const code = token.slice(0, 2);
		const path = token.slice(3);
		if (code === "??" || code === "!!") {
			if (!isValidDiffPath(path)) return null;
			roots.add(path.replace(/\/+$/, ""));
		} else if (code[0] === "R" || code[0] === "C") {
			i += 1;
		}
	}
	const entries: PreservedFile[] = [];
	let count = 0;
	let total = 0;
	const add = (rel: string): boolean => {
		const entry = snapshotFile(checkoutPath, rel);
		if (entry.type === "absent") return false;
		count += 1;
		if (count > MAX_PRIVATE_FILES) return false;
		if (entry.type === "file") total += entry.size;
		if (total > PRESERVATION_MAX_BYTES) return false;
		entries.push(entry);
		if (entry.type === "dir") {
			let children: string[];
			try { children = readdirSync(join(checkoutPath, rel), { withFileTypes: true }).map((d: { name: string }) => d.name); } catch { return false; }
			for (const child of children) if (!add(`${rel}/${child}`)) return false;
		}
		return true;
	};
	for (const rel of [...roots].sort()) if (!add(rel)) return null;
	const unique = new Map(entries.map((entry) => [entry.path, entry]));
	return [...unique.values()].sort((a, b) => a.path.localeCompare(b.path));
}

function captureIndex(checkoutPath: string): { entries: PreservedIndexEntry[]; objects: Map<string, Buffer>; matchesHead: boolean } | { reason: string } {
	const staged = parseStage(git(checkoutPath, ["ls-files", "--stage", "-z"]));
	if (staged === null) return { reason: "index-unreadable" };
	const flags = parseFlags(git(checkoutPath, ["ls-files", "-v", "-z"]));
	if (flags === null) return { reason: "index-flags-unreadable" };
	const byPath = new Map<string, string>();
	for (const [path, tag] of flags) byPath.set(path, tag);
	const objects = new Map<string, Buffer>();
	let total = 0;
	for (const entry of staged) {
		const tag = byPath.get(entry.path);
		if (tag === undefined) return { reason: "index-flag-missing" };
		if (entry.mode === "160000") {
			entry.gitlink = true;
			entry.sha256 = null;
			entry.bytes = 0;
			const sub = join(checkoutPath, entry.path);
			if (existsSync(sub)) {
				const status = git(sub, ["status", "--porcelain=v1", "--untracked-files=all", "--ignored"]);
				if (ok(status) && outText(status).length > 0) return { reason: "submodule-local-work" };
			}
		} else {
			if (entry.mode !== "100644" && entry.mode !== "100755" && entry.mode !== "120000") return { reason: "index-unsupported-mode" };
			const blob = git(checkoutPath, ["cat-file", "blob", entry.oid]);
			if (!ok(blob) || blob.stdout.byteLength > PRESERVATION_MAX_BYTES) return { reason: "index-object-missing" };
			const bytes = Buffer.from(blob.stdout);
			if (gitBlobOid(bytes) !== entry.oid) return { reason: "index-object-mismatch" };
			total += bytes.length;
			if (total > PRESERVATION_MAX_BYTES) return { reason: "index-too-large" };
			entry.sha256 = sha256(bytes);
			entry.bytes = bytes.length;
			objects.set(entry.oid, bytes);
		}
		const upper = tag.toUpperCase();
		if (upper === "M") return { reason: "index-unmerged" };
		if (upper !== "H" && upper !== "S") return { reason: "index-unsupported-state" };
		entry.assumeUnchanged = tag === tag.toLowerCase();
		entry.skipWorktree = upper === "S";
	}
	const head = parseLsTree(git(checkoutPath, ["ls-tree", "-r", "-z", "HEAD"]));
	let matchesHead = false;
	if (head !== null) {
		matchesHead = head.size === staged.length && staged.every((entry) => {
			const h = head.get(entry.path);
			return h !== undefined && h.mode === entry.mode && h.oid === entry.oid && !entry.assumeUnchanged && !entry.skipWorktree;
		});
	}
	return { entries: staged, objects, matchesHead };
}

function captureRoots(checkout: string, source: string, tip: string | null): { captured: PreservedRoot[]; reachable: string[]; unlanded: string[]; head: string | null; headRef: string | null } {
	const rootMap = new Map<string, { refs: Set<string>; kind: Set<"head" | "ref" | "reflog"> }>();
	const add = (oid: string, ref: string | null, kind: "head" | "ref" | "reflog") => {
		if (!/^[0-9a-f]{40}$/.test(oid)) return;
		const holder = rootMap.get(oid) ?? { refs: new Set<string>(), kind: new Set() };
		if (ref) holder.refs.add(ref);
		holder.kind.add(kind);
		rootMap.set(oid, holder);
	};
	const headRes = git(checkout, ["rev-parse", "--verify", "HEAD^{commit}"]);
	const head = ok(headRes) && /^[0-9a-f]{40}$/.test(outText(headRes).trim()) ? outText(headRes).trim() : null;
	const branchRes = git(checkout, ["symbolic-ref", "-q", "HEAD"]);
	const headRef = ok(branchRes) ? outText(branchRes).trim() : null;
	if (head) add(head, headRef, "head");
	const refs = git(checkout, ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(objecttype)"]);
	if (ok(refs)) {
		for (const line of outText(refs).split("\n")) {
			if (!line) continue;
			const [name, oid, type] = line.split("\t");
			if (!name || !oid) continue;
			if (name.startsWith("refs/omp-kit/preserved/")) continue;
			let commit = oid;
			if (type === "tag") {
				const peeled = git(checkout, ["rev-parse", "--verify", `${name}^{commit}`]);
				if (!ok(peeled)) continue;
				commit = outText(peeled).trim();
			}
			add(commit, name, "ref");
		}
	}
	const reflog = git(checkout, ["log", "-g", "--all", "--format=%H"]);
	if (ok(reflog)) {
		for (const line of outText(reflog).split("\n")) {
			const oid = line.trim();
			if (/^[0-9a-f]{40}$/.test(oid)) add(oid, null, "reflog");
		}
	}
	const reachableSet = new Set<string>();
	if (tip !== null) {
		const list = git(checkout, ["rev-list", tip], {}, 24 * 1024 * 1024);
		if (ok(list)) {
			for (const line of outText(list).split("\n")) {
				const trimmed = line.trim();
				if (/^[0-9a-f]{40}$/.test(trimmed)) reachableSet.add(trimmed);
			}
		}
	}
	const captured: PreservedRoot[] = [];
	const reachable: string[] = [];
	const unlanded: string[] = [];
	const sortedOids = [...rootMap.keys()].sort();
	for (const oid of sortedOids) {
		const holder = rootMap.get(oid)!;
		const reach = tip !== null && (reachableSet.has(oid) || (reachableSet.size === 0 && isReachable(checkout, source, oid, tip)));
		captured.push({ oid, refs: [...holder.refs].sort(), kind: [...holder.kind].sort() as ("head" | "ref" | "reflog")[], reachable: reach });
		if (reach) reachable.push(oid);
		else unlanded.push(oid);
	}
	return { captured, reachable, unlanded, head, headRef };
}

export function readRef(repo: string, ref: string): { exists: boolean; oid: string | null } {
	const r = git(repo, ["rev-parse", "--verify", "--quiet", ref]);
	if (!ok(r)) return { exists: false, oid: null };
	const oid = outText(r).trim();
	return /^[0-9a-f]{40}$/.test(oid) ? { exists: true, oid } : { exists: false, oid: null };
}
function anchorRoot(source: string, name: string, oid: string): PreservedAnchor {
	const ref = `refs/omp-kit/preserved/${name}`;
	const existing = readRef(source, ref);
	if (existing.exists) {
		return existing.oid === oid
			? { ref, oid, status: "existing-same", existingOid: existing.oid }
			: { ref, oid: null, status: "conflict", existingOid: existing.oid };
	}
	const created = git(source, ["update-ref", ref, oid, ""]);
	if (ok(created)) {
		const readback = readRef(source, ref);
		if (readback.exists && readback.oid === oid) return { ref, oid, status: "created", existingOid: null };
	}
	const after = readRef(source, ref);
	if (after.exists) {
		return after.oid === oid
			? { ref, oid, status: "existing-same", existingOid: after.oid }
			: { ref, oid: null, status: "conflict", existingOid: after.oid };
	}
	return { ref, oid: null, status: "none", existingOid: null };
}

function buildBundle(input: PreserveCheckoutInput, roots: string[], tmpDir: string): { bundle: PreservedBundle; bundlePath: string } | { reason: string } {
	const prefix = `refs/omp-kit/preserve-roots/${input.name}`;
	const baseRef = `refs/omp-kit/preserve-base/${input.name}`;
	const tempRefs: string[] = [];
	const cleanup = () => {
		for (const ref of [...tempRefs, baseRef]) git(input.checkoutPath, ["update-ref", "-d", ref]);
	};
	let prerequisite: string | null = null;
	const tip = input.authoritativeTip && /^[0-9a-f]{40}$/.test(input.authoritativeTip) ? input.authoritativeTip : null;
	if (tip !== null) {
		const hasTip = git(input.checkoutPath, ["cat-file", "-e", `${tip}^{commit}`]);
		if (ok(hasTip)) {
			const made = git(input.checkoutPath, ["update-ref", baseRef, tip]);
			if (ok(made)) prerequisite = tip;
		}
	}
	for (let i = 0; i < roots.length; i++) {
		const ref = `${prefix}/${i}`;
		const made = git(input.checkoutPath, ["update-ref", ref, roots[i] as string]);
		if (!ok(made)) { cleanup(); return { reason: "bundle-ref-failed" }; }
		tempRefs.push(ref);
	}
	const bundlePath = join(tmpDir, "commits.bundle");
	const args = ["bundle", "create", bundlePath, ...tempRefs, ...(prerequisite === null ? [] : ["--not", baseRef])];
	const created = git(input.checkoutPath, args, {}, 1 << 20);
	if (!ok(created)) { cleanup(); return { reason: "bundle-create-failed" }; }
	const verify = git(input.checkoutPath, ["bundle", "verify", bundlePath]);
	if (!ok(verify)) { cleanup(); return { reason: "bundle-verify-failed" }; }
	const heads = git(input.checkoutPath, ["bundle", "list-heads", bundlePath]);
	if (!ok(heads)) { cleanup(); return { reason: "bundle-heads-failed" }; }
	const headOids = new Set<string>();
	for (const line of outText(heads).split("\n")) {
		const oid = line.trim().split(" ")[0];
		if (oid && /^[0-9a-f]{40}$/.test(oid)) headOids.add(oid);
	}
	if (!roots.every((oid) => headOids.has(oid))) { cleanup(); return { reason: "bundle-roots-missing" }; }
	const bytes = boundedRead(bundlePath);
	if (bytes === null) { cleanup(); return { reason: "bundle-unreadable" }; }
	const isolated = ownedTmp("preserve-bundle-verify", input.tmpRoot === undefined ? {} : { root: input.tmpRoot }).path;
	const init = git(isolated, ["init", "--bare", "-q"]);
	if (!ok(init)) { cleanup(); return { reason: "bundle-isolated-failed" }; }
	if (prerequisite !== null) {
		const fetched = git(isolated, ["fetch", "--no-tags", input.checkoutPath, `${baseRef}:refs/prerequisites/base`]);
		if (!ok(fetched)) { cleanup(); return { reason: "bundle-prerequisite-failed" }; }
	}
	const unbundled = git(isolated, ["bundle", "unbundle", bundlePath]);
	cleanup();
	if (!ok(unbundled)) return { reason: "bundle-unbundle-failed" };
	for (const oid of roots) {
		const present = git(isolated, ["cat-file", "-e", `${oid}^{commit}`]);
		if (!ok(present)) return { reason: "bundle-root-missing" };
	}
	return {
		bundle: { file: "commits.bundle", sha256: sha256(bytes), bytes: bytes.length, roots: [...roots].sort(), prerequisites: prerequisite === null ? [] : [prerequisite], verified: true },
		bundlePath,
	};
}

function baseTreeEntries(root: string): PreservedFile[] {
	const rels: string[] = [];
	walk(root, "", rels);
	const entries: PreservedFile[] = [];
	for (const rel of rels.sort()) {
		const entry = snapshotFile(root, rel);
		if (entry.type === "file" || entry.type === "symlink") entries.push(entry);
	}
	return entries;
}
function verifyBaseMatchesCommit(checkout: string, baseDir: string, baseCommit: string, allowedAbsent: ReadonlySet<string> = new Set()): boolean {
	const tree = parseLsTree(git(checkout, ["ls-tree", "-r", "-z", baseCommit]));
	if (tree === null) return false;
	const entries = baseTreeEntries(baseDir);
	const actualPaths = new Set(entries.map((entry) => entry.path));
	if (entries.some((entry) => !tree.has(entry.path))) return false;
	if ([...tree.entries()].some(([path, e]) => e.type !== "commit" && !actualPaths.has(path) && !allowedAbsent.has(path))) return false;
	for (const entry of entries) {
		const expectedEntry = tree.get(entry.path);
		if (!expectedEntry) return false;
		const abs = join(baseDir, entry.path);
		const bytes = entry.type === "symlink" ? Buffer.from(entry.target ?? "") : boundedRead(abs);
		if (bytes === null) return false;
		const mode = entry.type === "symlink" ? "120000" : (entry.mode & 0o111) !== 0 ? "100755" : "100644";
		if (expectedEntry.mode !== mode || expectedEntry.oid !== gitBlobOid(bytes)) return false;
	}
	return true;
}

function reconstructBase(checkout: string, patchPath: string | null, patchPaths: string[], baseDir: string, workPaths: string[]): boolean {
	mkdirSync(baseDir, { recursive: true, mode: 0o700 });
	const all = new Set([...patchPaths, ...workPaths]);
	for (const rel of all) {
		if (rel === "" || !isValidDiffPath(rel)) return false;
		const src = join(checkout, rel);
		let srcStat: Stats;
		try { srcStat = lstatSync(src); } catch { continue; }
		if (!srcStat.isFile() && !srcStat.isSymbolicLink()) continue;
		const dst = join(baseDir, rel);
		if (!copyTreeEntry(src, dst)) return false;
	}
	const init = git(baseDir, ["init", "-q"]);
	if (!ok(init)) return false;
	if (patchPath !== null) {
		const reverse = git(baseDir, ["apply", "-R", "--binary", "--whitespace=nowarn", patchPath]);
		if (!ok(reverse)) return false;
		const check = git(baseDir, ["apply", "--check", "--binary", "--whitespace=nowarn", patchPath]);
		if (!ok(check)) return false;
	}
	return true;
}

function worktreeEntries(checkout: string, base: readonly PreservedFile[], index: readonly PreservedIndexEntry[] | null, headPaths: readonly string[], patchPaths: readonly string[]): PreservedFile[] {
	const paths = new Set<string>();
	for (const entry of base) paths.add(entry.path);
	for (const entry of index ?? []) paths.add(entry.path);
	for (const path of headPaths) paths.add(path);
	for (const path of patchPaths) paths.add(path);
	const gitlinks = new Set((index ?? []).filter((entry) => entry.gitlink).map((entry) => entry.path));
	const entries: PreservedFile[] = [];
	for (const rel of [...paths].sort()) {
		if (!isValidDiffPath(rel)) continue;
		if (gitlinks.has(rel)) continue;
		entries.push(snapshotFile(checkout, rel));
	}
	return entries;
}

function existingAncestor(path: string): string {
	let at = path;
	for (let i = 0; i < 64; i++) {
		if (existsSync(at)) return at;
		const parent = dirname(at);
		if (parent === at) break;
		at = parent;
	}
	return at;
}
function capacityAllows(input: PreserveCheckoutInput, needed: number): "local" | "offsite" | "refused" {
	let free: number | null;
	try {
		if (input.freeBytes) free = input.freeBytes();
		else {
			const stat = statfsSync(existingAncestor(input.archiveRoot));
			free = Number.isFinite(stat.bavail) && Number.isFinite(stat.bsize) && stat.bavail >= 0 && stat.bsize > 0 ? Math.round(stat.bavail * stat.bsize) : null;
		}
	} catch { free = null; }
	const floor = input.floorBytes ?? 0;
	const headroom = free === null ? null : Math.min(Math.floor((free - floor) / 2), ARCHIVE_FREE_CEILING);
	if (headroom !== null && headroom > 0 && needed <= headroom) return "local";
	if (input.offsiteRoot !== undefined) return "offsite";
	return "refused";
}

export function preserveCheckout(input: PreserveCheckoutInput): PreserveCheckoutResult {
	const now = input.now ?? Date.now();
	const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
	const destName = `${input.name}-${stamp}-${randomUUID().slice(0, 8)}`;
	const archiveDir = join(input.archiveRoot, stamp.slice(0, 10), destName);
	if (!isValidCheckoutName(input.name)) return fail(archiveDir, "invalid-name");
	if (statArchiveFile(archiveDir) !== undefined) return fail(archiveDir, "archive-destination-exists");
	try { requireArchiveVolume(existingAncestor(input.archiveRoot)); } catch (error) {
		return fail(archiveDir, error instanceof MountpointGuardError ? `ARCHIVE_MOUNT_REFUSED: ${error.message}` : "archive-volume-refused");
	}
	let scratch: string;
	try { scratch = ownedTmp("preserve-checkout", input.tmpRoot === undefined ? {} : { root: input.tmpRoot }).path; } catch { return fail(archiveDir, "scratch-unavailable"); }
	// The patch is against the checkout base actually used by default ovnfs diff (or the recorded base commit).
	let patchBytes: Buffer | null = null;
	let patchPaths: string[] = [];
	if (input.baseCommit !== undefined) {
		if (!/^[0-9a-f]{40}$/.test(input.baseCommit)) return fail(archiveDir, "base-commit-invalid");
		const diff = git(input.checkoutPath, ["diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", input.baseCommit, "--"]);
		if (!ok(diff) || diff.stdout.byteLength > PRESERVATION_MAX_BYTES) return fail(archiveDir, "patch-unreadable");
		patchBytes = Buffer.from(diff.stdout);
		const names = gitPathList(git(input.checkoutPath, ["diff", "--name-only", "-z", input.baseCommit, "--"]));
		if (names === null) return fail(archiveDir, "patch-paths-unreadable");
		patchPaths = names.filter((p) => isValidDiffPath(p));
	} else {
		const ovn = runSync(["ovnfs", "diff", "-p", "--binary", input.name], { cwd: input.sourceRepo, deadline_s: DEADLINE_S, max_output_bytes: MAX_OUTPUT });
		if (ovn.rc !== 0 || ovn.truncated || ovn.timed_out) return fail(archiveDir, "archive-diff-unavailable");
		patchBytes = Buffer.from(ovn.stdout);
	}
	if (patchBytes.length > PRESERVATION_MAX_BYTES) return fail(archiveDir, "archive-too-large");
	let patchPath = patchBytes.length === 0 ? null : join(scratch, "checkout.patch"); if (patchPath !== null && !writeDurable(patchPath, patchBytes, 0o600)) return fail(archiveDir, "patch-write-failed");
	if (input.baseCommit === undefined && patchPath !== null) {
		const num = parseNumstat(git(input.checkoutPath, ["apply", "--allow-empty", "--numstat", "-z", patchPath], {}, 1 << 20));
		if (num === null) return fail(archiveDir, "patch-paths-unreadable"); patchPaths = num.filter((p) => isValidDiffPath(p));
		if (patchPaths.length === 0) { patchBytes = Buffer.alloc(0); patchPath = null; }
	}

	const indexResult = captureIndex(input.checkoutPath);
	if ("reason" in indexResult) return fail(archiveDir, indexResult.reason);
	const privateEntries = capturePrivate(input.checkoutPath);
	if (privateEntries === null) return fail(archiveDir, "private-inventory-failed");
	const headTree = parseLsTree(git(input.checkoutPath, ["ls-tree", "-r", "-z", "HEAD"]));
	const headPaths = headTree === null ? [] : [...headTree.keys()].filter((p) => (headTree.get(p)?.type ?? "") !== "commit");
	const stageEntries = parseStage(git(input.checkoutPath, ["ls-files", "--stage", "-z"])) ?? [];
	const flags = parseFlags(git(input.checkoutPath, ["ls-files", "-v", "-z"])) ?? new Map<string, string>();
	const skipAbsent = new Set<string>();
	const headTreePaths: string[] = [];
	for (const entry of stageEntries) {
		if (flags.get(entry.path)?.toUpperCase() !== "S") headTreePaths.push(entry.path);
		else try { lstatSync(join(input.checkoutPath, entry.path)); headTreePaths.push(entry.path); } catch { skipAbsent.add(entry.path); }
	}
	const baseDir = join(scratch, "base");
	if (!reconstructBase(input.checkoutPath, patchPath, patchPaths, baseDir, headTreePaths)) return fail(archiveDir, "base-verify-failed");
	if (input.baseCommit !== undefined && !verifyBaseMatchesCommit(input.checkoutPath, baseDir, input.baseCommit, skipAbsent)) return fail(archiveDir, "base-mismatch");
	const baseEntries = baseTreeEntries(baseDir);
	const workEntries = worktreeEntries(input.checkoutPath, baseEntries, indexResult.entries, headPaths, patchPaths);
	// Empty tracked work, no private payload, index matching HEAD, and no unlanded root: explicit empty-worktree receipt.
	const patchEmpty = patchBytes.length === 0;
	const indexMatchesHead = indexResult.matchesHead;
	const privateEmpty = privateEntries.filter((entry) => entry.type !== "dir").length === 0;
	const tip = authoritativeTipOf(input);
	const roots = captureRoots(input.checkoutPath, input.sourceRepo, tip);
	const emptyWorktree = patchEmpty && privateEmpty && indexMatchesHead;

	let anchor: PreservedAnchor | null = null;
	let bundle: PreservedBundle | null = null;
	let bundlePath: string | null = null;
	if (roots.unlanded.length > 0) {
		if (roots.head !== null && roots.unlanded.includes(roots.head)) anchor = anchorRoot(input.sourceRepo, input.name, roots.head);
		const anchorCoversAll = roots.unlanded.length === 1 && roots.head === roots.unlanded[0]
			&& anchor !== null && (anchor.status === "created" || anchor.status === "existing-same");
		if (!anchorCoversAll) {
			const built = buildBundle({ ...input, authoritativeTip: tip ?? undefined }, roots.unlanded, scratch);
			if ("reason" in built) return fail(archiveDir, built.reason);
			bundle = built.bundle;
			bundlePath = built.bundlePath;
		}
	} else if (emptyWorktree && roots.captured.length === 0) {
		// An empty worktree still needs a recorded HEAD tree; no commit root means nothing reaching from HEAD was lost.
		return fail(archiveDir, "head-unreadable");
	}

	const indexFile = { entries: indexResult.entries };
	const indexJson = Buffer.from(`${JSON.stringify(indexFile)}\n`, "utf8");
	let privateBytes = 0;
	for (const entry of privateEntries) if (entry.type === "file") privateBytes += entry.size;
	let objectBytes = 0;
	for (const bytes of indexResult.objects.values()) objectBytes += bytes.length;
	let baseBytes = 0;
	for (const entry of baseEntries) if (entry.type === "file") baseBytes += entry.size;
	const patchSize = patchBytes.length;
	const bundleSize = bundle === null || bundlePath === null ? 0 : bundle.bytes;
	const estimate = patchSize + privateBytes + objectBytes + indexJson.length + baseBytes + bundleSize;
	const capacity = capacityAllows(input, estimate);
	if (capacity === "refused") return fail(archiveDir, "archive-capacity-refused");
	const writeDest = capacity === "offsite" ? join(input.offsiteRoot as string, stamp.slice(0, 10), destName) : archiveDir;
	if (capacity === "offsite" && statArchiveFile(writeDest) !== undefined) return fail(archiveDir, "archive-destination-exists");
	try {
		if (capacity === "offsite") requireArchiveVolume(input.offsiteRoot as string);
	} catch { return fail(archiveDir, "offsite-refused"); }

	const parent = dirname(writeDest);
	let staging: string;
	try {
		mkdirSync(parent, { recursive: true, mode: 0o700 });
		staging = join(parent, `.${basename(writeDest)}.tmp-${randomUUID().slice(0, 8)}`);
		mkdirSync(staging, { recursive: false, mode: 0o700 });
	} catch { return fail(archiveDir, capacity === "offsite" ? "offsite-unavailable" : "archive-mkdir-failed"); }
	const cleanupStaging = () => { try { rmSync(staging, { recursive: true, force: true }); } catch { /* owned staging only */ } };
	try {
		if (patchPath !== null) {
			mkdirSync(join(staging, "base"), { recursive: true, mode: 0o700 });
			for (const rel of checkoutRelPaths(baseDir)) {
				if (!copyTreeEntry(join(baseDir, rel), join(staging, "base", rel))) throw new Error(`base-copy: ${rel}`);
			}
			if (!copyRegular(patchPath, join(staging, "checkout.patch"), 0o600)) throw new Error("patch-copy");
		}
		for (const entry of baseEntries) {
			if (entry.type !== "file" && entry.type !== "symlink") continue;
			let present = false;
			try { lstatSync(join(staging, "base", entry.path)); present = true; } catch { /* missing: copy below */ }
			if (!present) {
				if (!copyTreeEntry(join(baseDir, entry.path), join(staging, "base", entry.path))) throw new Error(`base-copy: ${entry.path}`);
			}
		}
		for (const entry of privateEntries) {
			if (entry.type === "dir") {
				mkdirSync(join(staging, "private", entry.path), { recursive: true, mode: 0o700 });
				try { chmodSync(join(staging, "private", entry.path), entry.mode); } catch { /* best effort */ }
				continue;
			}
			const dst = join(staging, "private", entry.path);
			if (!copyTreeEntry(join(input.checkoutPath, entry.path), dst)) throw new Error(`private-copy: ${entry.path}`);
			if (entry.type === "file") { try { chmodSync(dst, entry.mode); } catch { /* best effort */ } }
		}
		if (indexResult.entries.length > 0) {
			mkdirSync(join(staging, "objects"), { recursive: true, mode: 0o700 });
			for (const [oid, bytes] of indexResult.objects) {
				if (!writeDurable(join(staging, "objects", oid), bytes, 0o600)) throw new Error(`object-write: ${oid}`);
			}
			if (!writeDurable(join(staging, "index.json"), indexJson, 0o600)) throw new Error("index-write");
		}
		if (bundlePath !== null) {
			if (!copyRegular(bundlePath, join(staging, "commits.bundle"), 0o600)) throw new Error("bundle-copy");
		}
		const manifest: PreservedManifest = {
			schema: 1,
			kind: "checkout-preservation",
			instance: input.name,
			checkoutPath: input.checkoutPath,
			source: input.sourceRepo,
			archivedAt: new Date(now).toISOString(),
			base: { commit: input.baseCommit ?? null, entries: baseEntries },
			worktree: { entries: workEntries },
			patch: patchSize === 0 ? null : { file: "checkout.patch", sha256: sha256(patchBytes), bytes: patchSize },
			privateData: privateEntries,
			index: indexResult.entries.length === 0 ? null : { file: "index.json", sha256: sha256(indexJson), bytes: indexJson.length, count: indexResult.entries.length },
			roots: { captured: roots.captured, reachable: roots.reachable, unlanded: roots.unlanded },
			anchor,
			bundle,
			emptyWorktree,
			payload: payloadOf(staging),
			complete: true,
		};
		// The manifest is written last, after every payload file, inside the same-volume staging dir.
		if (!writeDurable(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, 0o600)) throw new Error("manifest-write");
		for (const dir of [join(staging, "base"), join(staging, "private"), join(staging, "objects"), staging]) fsyncDir(dir);
		renameSync(staging, writeDest);
		fsyncDir(parent);
		const verified = (input.verify ?? verifyArchive)(writeDest);
		if (!verified.verified || verified.manifest === null) {
			try { rmSync(writeDest, { recursive: true, force: true }); } catch { /* incomplete archive is not custody */ }
			if (capacity === "local" && input.offsiteRoot !== undefined) {
				const offsite = preserveCheckout({ ...input, freeBytes: () => 0, floorBytes: 0, offsiteRoot: input.offsiteRoot, verify: input.verify ?? verifyArchive });
				if (offsite.verified) return offsite;
				return fail(archiveDir, `offsite-${offsite.reason}`);
			}
			return fail(writeDest, verified.reason);
		}
		const finalDir = writeDest;
		return { verified: true, reason: capacity === "offsite" ? "offsite-archive-verified" : "archive-verified", archiveDir: finalDir,
			manifest: verified.manifest, emptyWorktree: verified.manifest.emptyWorktree, offsite: capacity === "offsite", patchBytes: patchSize };
	} catch (error) {
		cleanupStaging();
		return fail(archiveDir, error instanceof Error ? error.message : "archive-failed");
	}
}

function checkoutRelPaths(root: string): string[] {
	const rels: string[] = [];
	walk(root, "", rels);
	return rels.filter((rel) => {
		try { const s = lstatSync(join(root, rel)); return s.isFile() || s.isSymbolicLink(); } catch { return false; }
	}).sort();
}

export { restorePreservedCheckout, snapshotContent, supersessionVerdict, verifyPreservedArchive } from "./checkout-reap-schema.ts";
export type { RestoreResult, SupersessionVerdict } from "./checkout-reap-schema.ts";


/**
 * checkout-reap-schema: schema 1 of the preservation manifest and its payload records.
 *
 * The TS validator judges emitted and restored manifests; `checkout-reap.schema.json`
 * is the same contract for external readers. A manifest is published only after every
 * payload file is written and fsynced, and it names every payload file so a partial or
 * undeclared archive is refused on restore.
 */

import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import { checkoutFileInsideRoot } from "./ovnfs-checkouts.ts";
import { boundedRead, git, gitBlobOid, ok, outText, parseFlags, parseStage, readRef, sha256, snapshotFile, walk, writeDurable } from "./checkout-preservation.ts";

export const PRESERVATION_SCHEMA = 1;
export const PRESERVATION_KIND = "checkout-preservation";
export const PRESERVATION_MAX_BYTES = 100_000_000;

export type PreservedFileType = "file" | "dir" | "symlink" | "absent";

export interface PreservedFile {
	path: string;
	type: PreservedFileType;
	/** Permission bits (stat.mode & 0o7777); 0 for an absent entry. */
	mode: number;
	size: number;
	/** SHA-256 of file bytes or symlink target; null for dirs and absent entries. */
	sha256: string | null;
	target: string | null;
}

export interface PreservedIndexEntry {
	path: string;
	/** Git index mode string: 100644, 100755, 120000 or 160000 (gitlink). */
	mode: string;
	oid: string;
	stage: number;
	assumeUnchanged: boolean;
	skipWorktree: boolean;
	gitlink: boolean;
	/** SHA-256 and byte length of the referenced blob; null for a gitlink. */
	sha256: string | null;
	bytes: number;
}

export interface PreservedRoot {
	oid: string;
	refs: string[];
	kind: ("head" | "ref" | "reflog")[];
	reachable: boolean;
}

export interface PreservedAnchor {
	ref: string;
	oid: string | null;
	status: "created" | "existing-same" | "conflict" | "none";
	existingOid: string | null;
}

export interface PreservedBundle {
	file: string;
	sha256: string;
	bytes: number;
	roots: string[];
	prerequisites: string[];
	verified: boolean;
}

export interface PreservedPayloadFile {
	path: string;
	type: "file" | "symlink";
	sha256: string;
	bytes: number;
	target: string | null;
}

export interface PreservedManifest {
	schema: 1;
	kind: "checkout-preservation";
	instance: string;
	checkoutPath: string;
	source: string;
	archivedAt: string;
	base: {
		commit: string | null;
		entries: PreservedFile[];
	};
	worktree: {
		entries: PreservedFile[];
	};
	patch: { file: string; sha256: string; bytes: number } | null;
	privateData: PreservedFile[];
	index: { file: string; sha256: string; bytes: number; count: number } | null;
	roots: { captured: PreservedRoot[]; reachable: string[]; unlanded: string[] };
	anchor: PreservedAnchor | null;
	bundle: PreservedBundle | null;
	emptyWorktree: boolean;
	payload: PreservedPayloadFile[];
	complete: true;
}

const OID = /^[0-9a-f]{40}$/;
const OBJECT_ID = /^[0-9a-f]{40,64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const INDEX_MODE = /^(100644|100755|120000|160000)$/;

function object(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const own = Object.keys(value);
	return own.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function text(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function safeRel(value: unknown): value is string {
	return text(value) && !value.includes("\0") && value !== ".git" && !value.startsWith(".git/") && !value.startsWith("/")
		&& !value.split("/").includes("..") && value.split("/").every((part) => part.length > 0);
}

const FILE_KEYS = ["path", "type", "mode", "size", "sha256", "target"] as const;
const INDEX_KEYS = ["path", "mode", "oid", "stage", "assumeUnchanged", "skipWorktree", "gitlink", "sha256", "bytes"] as const;
const ROOT_KEYS = ["oid", "refs", "kind", "reachable"] as const;
const ANCHOR_KEYS = ["ref", "oid", "status", "existingOid"] as const;
const BUNDLE_KEYS = ["file", "sha256", "bytes", "roots", "prerequisites", "verified"] as const;
const PAYLOAD_KEYS = ["path", "type", "sha256", "bytes", "target"] as const;

export function isPreservedFile(value: unknown): value is PreservedFile {
	if (!object(value) || !exactKeys(value, FILE_KEYS)) return false;
	if (!safeRel(value.path)) return false;
	if (value.type !== "file" && value.type !== "dir" && value.type !== "symlink" && value.type !== "absent") return false;
	if (!Number.isInteger(value.mode) || (value.mode as number) < 0 || (value.mode as number) > 0o7777) return false;
	if (!Number.isInteger(value.size) || (value.size as number) < 0) return false;
	if (value.type === "file") return typeof value.sha256 === "string" && SHA256.test(value.sha256) && value.target === null && (value.size as number) >= 0;
	if (value.type === "symlink") return typeof value.sha256 === "string" && SHA256.test(value.sha256) && typeof value.target === "string";
	if (value.type === "dir") return value.sha256 === null && value.target === null;
	return value.sha256 === null && value.target === null && value.size === 0 && value.mode === 0;
}

export function isPreservedIndexEntry(value: unknown): value is PreservedIndexEntry {
	if (!object(value) || !exactKeys(value, INDEX_KEYS)) return false;
	if (!safeRel(value.path)) return false;
	if (typeof value.mode !== "string" || !INDEX_MODE.test(value.mode)) return false;
	if (typeof value.oid !== "string" || !OBJECT_ID.test(value.oid)) return false;
	if (value.stage !== 0) return false;
	if (typeof value.assumeUnchanged !== "boolean" || typeof value.skipWorktree !== "boolean" || typeof value.gitlink !== "boolean") return false;
	if (value.gitlink !== (value.mode === "160000")) return false;
	if (value.gitlink) return value.sha256 === null && value.bytes === 0;
	return typeof value.sha256 === "string" && SHA256.test(value.sha256) && Number.isInteger(value.bytes) && (value.bytes as number) >= 0;
}

export function isPreservedRoot(value: unknown): value is PreservedRoot {
	if (!object(value) || !exactKeys(value, ROOT_KEYS)) return false;
	if (typeof value.oid !== "string" || !OID.test(value.oid)) return false;
	if (!Array.isArray(value.refs) || !value.refs.every((ref) => typeof ref === "string" && ref.length > 0)) return false;
	if (!Array.isArray(value.kind) || value.kind.length === 0 || !value.kind.every((kind) => kind === "head" || kind === "ref" || kind === "reflog")) return false;
	return typeof value.reachable === "boolean";
}

export function isPreservedAnchor(value: unknown): value is PreservedAnchor {
	if (!object(value) || !exactKeys(value, ANCHOR_KEYS)) return false;
	if (typeof value.ref !== "string" || !value.ref.startsWith("refs/omp-kit/preserved/")) return false;
	if (value.oid !== null && (typeof value.oid !== "string" || !OID.test(value.oid))) return false;
	if (value.existingOid !== null && (typeof value.existingOid !== "string" || !OID.test(value.existingOid))) return false;
	return value.status === "created" || value.status === "existing-same" || value.status === "conflict" || value.status === "none";
}

export function isPreservedBundle(value: unknown): value is PreservedBundle {
	if (!object(value) || !exactKeys(value, BUNDLE_KEYS)) return false;
	if (!safeRel(value.file)) return false;
	if (typeof value.sha256 !== "string" || !SHA256.test(value.sha256)) return false;
	if (!Number.isInteger(value.bytes) || (value.bytes as number) <= 0) return false;
	if (!Array.isArray(value.roots) || value.roots.length === 0 || !value.roots.every((oid) => typeof oid === "string" && OID.test(oid))) return false;
	if (!Array.isArray(value.prerequisites) || !value.prerequisites.every((oid) => typeof oid === "string" && OID.test(oid))) return false;
	return value.verified === true;
}

export function isPreservedPayloadFile(value: unknown): value is PreservedPayloadFile {
	if (!object(value) || !exactKeys(value, PAYLOAD_KEYS)) return false;
	if (!safeRel(value.path)) return false;
	if (value.type !== "file" && value.type !== "symlink") return false;
	if (typeof value.sha256 !== "string" || !SHA256.test(value.sha256)) return false;
	if (!Number.isInteger(value.bytes) || (value.bytes as number) < 0) return false;
	return value.type === "file" ? value.target === null : typeof value.target === "string";
}

export function isPreservedManifest(value: unknown): value is PreservedManifest {
	if (!object(value)) return false;
	const keys = ["schema", "kind", "instance", "checkoutPath", "source", "archivedAt", "base", "worktree", "patch", "privateData", "index", "roots", "anchor", "bundle", "emptyWorktree", "payload", "complete"];
	if (!exactKeys(value, keys)) return false;
	if (value.schema !== PRESERVATION_SCHEMA || value.kind !== PRESERVATION_KIND || value.complete !== true) return false;
	if (!text(value.instance) || !text(value.checkoutPath) || !text(value.source) || !text(value.archivedAt)) return false;
	if (!object(value.base) || !exactKeys(value.base, ["commit", "entries"])) return false;
	if (value.base.commit !== null && (typeof value.base.commit !== "string" || !OID.test(value.base.commit))) return false;
	if (!Array.isArray(value.base.entries) || !value.base.entries.every(isPreservedFile)) return false;
	if (!object(value.worktree) || !exactKeys(value.worktree, ["entries"])) return false;
	if (!Array.isArray(value.worktree.entries) || !value.worktree.entries.every(isPreservedFile)) return false;
	if (value.patch !== null) {
		if (!object(value.patch) || !exactKeys(value.patch, ["file", "sha256", "bytes"])) return false;
		if (!safeRel(value.patch.file) || typeof value.patch.sha256 !== "string" || !SHA256.test(value.patch.sha256)) return false;
		if (!Number.isInteger(value.patch.bytes) || (value.patch.bytes as number) < 0) return false;
	}
	if (!Array.isArray(value.privateData) || !value.privateData.every(isPreservedFile)) return false;
	if (value.index !== null) {
		if (!object(value.index) || !exactKeys(value.index, ["file", "sha256", "bytes", "count"])) return false;
		if (!safeRel(value.index.file) || typeof value.index.sha256 !== "string" || !SHA256.test(value.index.sha256)) return false;
		if (!Number.isInteger(value.index.bytes) || (value.index.bytes as number) < 0 || !Number.isInteger(value.index.count) || (value.index.count as number) < 0) return false;
	}
	if (!object(value.roots) || !exactKeys(value.roots, ["captured", "reachable", "unlanded"])) return false;
	if (!Array.isArray(value.roots.captured) || !value.roots.captured.every(isPreservedRoot)) return false;
	if (!Array.isArray(value.roots.reachable) || !value.roots.reachable.every((oid) => typeof oid === "string" && OID.test(oid))) return false;
	if (!Array.isArray(value.roots.unlanded) || !value.roots.unlanded.every((oid) => typeof oid === "string" && OID.test(oid))) return false;
	if (value.anchor !== null && !isPreservedAnchor(value.anchor)) return false;
	if (value.bundle !== null && !isPreservedBundle(value.bundle)) return false;
	if (typeof value.emptyWorktree !== "boolean") return false;
	if (!Array.isArray(value.payload) || !value.payload.every(isPreservedPayloadFile)) return false;
	const declared = new Set<string>();
	for (const item of value.payload) {
		if (declared.has(item.path)) return false;
		declared.add(item.path);
	}
	return true;
}

export function payloadOf(root: string): PreservedPayloadFile[] {
	const files: string[] = [];
	walk(root, "", files);
	const out: PreservedPayloadFile[] = [];
	for (const rel of files.sort()) {
		if (rel === "manifest.json") continue;
		const abs = join(root, rel);
		let stat: Stats;
		try { stat = lstatSync(abs); } catch { continue; }
		if (stat.isSymbolicLink()) {
			const target = readlinkSync(abs);
			out.push({ path: rel, type: "symlink", sha256: sha256(target), bytes: Buffer.byteLength(target), target });
		} else if (stat.isFile()) {
			const bytes = boundedRead(abs);
			if (bytes !== null) out.push({ path: rel, type: "file", sha256: sha256(bytes), bytes: bytes.length, target: null });
		}
	}
	return out;
}

function checkPayload(dir: string, manifest: PreservedManifest): string | null {
	const actual = payloadOf(dir);
	if (actual.length !== manifest.payload.length) return "payload-count-mismatch";
	const declared = new Map(manifest.payload.map((entry) => [entry.path, entry]));
	for (const item of actual) {
		const want = declared.get(item.path);
		if (!want) return `payload-undeclared: ${item.path}`;
		if (want.type !== item.type || want.sha256 !== item.sha256 || want.bytes !== item.bytes || want.target !== item.target) return `payload-mismatch: ${item.path}`;
		declared.delete(item.path);
	}
	if (declared.size > 0) return `payload-missing: ${[...declared.keys()][0]}`;
	return null;
}
export function checkEntries(root: string, entries: readonly PreservedFile[], missingOk: boolean): string | null {
	for (const entry of entries) {
		const abs = checkoutFileInsideRoot(root, entry.path);
		if (abs === null) return `path-escapes: ${entry.path}`;
		if (entry.type === "absent") {
			if (existsSync(abs)) return `entry-should-be-absent: ${entry.path}`;
			continue;
		}
		let stat: Stats;
		try { stat = lstatSync(abs); } catch { if (!missingOk) return `entry-missing: ${entry.path}`; continue; }
		if (entry.type === "dir") {
			if (!stat.isDirectory()) return `entry-not-dir: ${entry.path}`;
			if ((stat.mode & 0o7777) !== entry.mode) return `entry-mode: ${entry.path}`;
			continue;
		}
		if (entry.type === "symlink") {
			if (!stat.isSymbolicLink()) return `entry-not-symlink: ${entry.path}`;
			const target = readlinkSync(abs);
			if (target !== entry.target || sha256(target) !== entry.sha256) return `entry-target: ${entry.path}`;
			if ((stat.mode & 0o7777) !== entry.mode) return `entry-mode: ${entry.path}`;
			continue;
		}
		if (!stat.isFile()) return `entry-not-file: ${entry.path}`;
		if ((stat.mode & 0o7777) !== entry.mode) return `entry-mode: ${entry.path}`;
		const bytes = boundedRead(abs);
		if (bytes === null || bytes.length !== entry.size || sha256(bytes) !== entry.sha256) return `entry-bytes: ${entry.path}`;
	}
	return null;
}

export function verifyPreservedArchive(archiveDir: string): { verified: boolean; reason: string; manifest: PreservedManifest | null } {
	let raw: string;
	try { raw = readFileSync(join(archiveDir, "manifest.json"), "utf8"); } catch { return { verified: false, reason: "manifest-missing", manifest: null }; }
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { return { verified: false, reason: "manifest-unparseable", manifest: null }; }
	if (!isPreservedManifest(parsed)) return { verified: false, reason: "manifest-invalid", manifest: null };
	if (parsed.schema !== PRESERVATION_SCHEMA) return { verified: false, reason: "manifest-schema", manifest: null };
	const payloadProblem = checkPayload(archiveDir, parsed);
	if (payloadProblem !== null) return { verified: false, reason: payloadProblem, manifest: null };
	const baseProblem = checkEntries(join(archiveDir, "base"), parsed.base.entries, false);
	if (baseProblem !== null) return { verified: false, reason: `base-${baseProblem}`, manifest: null };
	const privateProblem = checkEntries(join(archiveDir, "private"), parsed.privateData.filter((entry) => entry.type !== "absent"), false);
	if (privateProblem !== null) return { verified: false, reason: `private-${privateProblem}`, manifest: null };
	if (parsed.patch !== null) {
		const bytes = boundedRead(join(archiveDir, parsed.patch.file));
		if (bytes === null || bytes.length !== parsed.patch.bytes || sha256(bytes) !== parsed.patch.sha256) return { verified: false, reason: "patch-hash-mismatch", manifest: null };
	} else if (existsSync(join(archiveDir, "checkout.patch"))) return { verified: false, reason: "patch-undeclared", manifest: null };
	if (parsed.index !== null) {
		const bytes = boundedRead(join(archiveDir, parsed.index.file));
		if (bytes === null || bytes.length !== parsed.index.bytes || sha256(bytes) !== parsed.index.sha256) return { verified: false, reason: "index-file-mismatch", manifest: null };
		let indexParsed: unknown;
		try { indexParsed = JSON.parse(bytes.toString("utf8")); } catch { return { verified: false, reason: "index-json-invalid", manifest: null }; }
		if (indexParsed === null || typeof indexParsed !== "object" || !("entries" in indexParsed) || !Array.isArray(indexParsed.entries)) return { verified: false, reason: "index-json-invalid", manifest: null };
		const entries = indexParsed.entries;
		if (entries.length !== parsed.index.count) return { verified: false, reason: "index-count-mismatch", manifest: null };
		const known = new Set<string>();
		for (const item of entries) {
			if (!isPreservedIndexEntry(item)) return { verified: false, reason: "index-entry-invalid", manifest: null };
			if (known.has(item.path)) return { verified: false, reason: "index-entry-duplicate", manifest: null };
			known.add(item.path);
			if (item.gitlink) continue;
			const obj = join(archiveDir, "objects", item.oid);
			const blob = boundedRead(obj);
			if (blob === null || blob.length !== item.bytes || sha256(blob) !== item.sha256 || gitBlobOid(blob) !== item.oid) {
				return { verified: false, reason: `index-object-mismatch: ${item.path}`, manifest: null };
			}
		}
	}
	if (parsed.bundle !== null) {
		const bytes = boundedRead(join(archiveDir, parsed.bundle.file));
		if (bytes === null || bytes.length !== parsed.bundle.bytes || sha256(bytes) !== parsed.bundle.sha256 || !parsed.bundle.verified) {
			return { verified: false, reason: "bundle-hash-mismatch", manifest: null };
		}
		const heads = git(archiveDir, ["bundle", "list-heads", join(archiveDir, parsed.bundle.file)]);
		if (!ok(heads)) return { verified: false, reason: "bundle-heads-unreadable", manifest: null };
		const headOids = new Set<string>();
		for (const line of outText(heads).split("\n")) {
			const oid = line.trim().split(" ")[0];
			if (oid && /^[0-9a-f]{40}$/.test(oid)) headOids.add(oid);
		}
		if (!parsed.bundle.roots.every((oid) => headOids.has(oid))) return { verified: false, reason: "bundle-root-missing", manifest: null };
	}
	return { verified: true, reason: "archive-verified", manifest: parsed };
}

function copyFromArchive(src: string, dst: string, entry: PreservedFile): boolean {
	if (entry.type === "dir") {
		try { mkdirSync(dst, { recursive: true, mode: entry.mode || 0o700 }); chmodSync(dst, entry.mode); } catch { return false; }
		return true;
	}
	mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
	if (entry.type === "symlink") {
		try { symlinkSync(entry.target ?? "", dst); } catch { return false; }
		return true;
	}
	const bytes = boundedRead(src);
	if (bytes === null) return false;
	if (!writeDurable(dst, bytes, entry.mode)) return false;
	try { chmodSync(dst, entry.mode); } catch { return false; }
	return true;
}

export interface RestoreResult {
	verified: boolean;
	reason: string;
	manifest: PreservedManifest | null;
	isolatedIndex: string | null;
	objectStore: string | null;
	commitsDir: string | null;
}

export function restorePreservedCheckout(archiveDir: string, destDir: string, opts: { sourceRepo?: string } = {}): RestoreResult {
	const checked = verifyPreservedArchive(archiveDir);
	if (!checked.verified || checked.manifest === null) return { verified: false, reason: checked.reason, manifest: null, isolatedIndex: null, objectStore: null, commitsDir: null };
	const manifest = checked.manifest;
	const failRestore = (reason: string): RestoreResult => ({ verified: false, reason, manifest, isolatedIndex: null, objectStore: null, commitsDir: null });
	try {
		if (existsSync(destDir) && readdirSync(destDir).length > 0) return failRestore("restore-destination-exists");
		mkdirSync(destDir, { recursive: true, mode: 0o700 });
	} catch { return failRestore("restore-mkdir-failed"); }
	for (const entry of manifest.base.entries) {
		if (entry.type !== "file" && entry.type !== "symlink") continue;
		const safe = checkoutFileInsideRoot(destDir, entry.path);
		if (safe === null) return failRestore(`path-escapes: ${entry.path}`);
		if (!copyFromArchive(join(archiveDir, "base", entry.path), safe, entry)) return failRestore(`base-restore-failed: ${entry.path}`);
	}
	const baseProblem = checkEntries(destDir, manifest.base.entries, false);
	if (baseProblem !== null) return failRestore(`base-restore-mismatch: ${baseProblem}`);
	const init = git(destDir, ["init", "-q"]);
	if (!ok(init)) return failRestore("restore-git-init-failed");
	if (manifest.patch !== null) {
		const patchAbs = join(archiveDir, manifest.patch.file);
		const applied = git(destDir, ["apply", "--binary", "--whitespace=nowarn", patchAbs]);
		if (!ok(applied)) return failRestore("restore-apply-failed");
	}
	const workProblem = checkEntries(destDir, manifest.worktree.entries, false);
	if (workProblem !== null) return failRestore(`restore-worktree-mismatch: ${workProblem}`);
	const expectedPresent = new Set(manifest.worktree.entries.filter((entry) => entry.type !== "absent").map((entry) => entry.path));
	const actualFiles: string[] = [];
	walk(destDir, "", actualFiles);
	for (const rel of actualFiles) {
		if (rel === ".git" || rel.startsWith(".git/")) continue;
		let stat: Stats;
		try { stat = lstatSync(join(destDir, rel)); } catch { continue; }
		if (stat.isDirectory()) continue;
		if (!expectedPresent.has(rel)) return failRestore(`restore-extra-tracked: ${rel}`);
	}
	const privateEntries = manifest.privateData.filter((entry) => entry.type !== "absent").sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
	for (const entry of privateEntries) {
		const safe = checkoutFileInsideRoot(destDir, entry.path);
		if (safe === null) return failRestore(`path-escapes: ${entry.path}`);
		if (entry.type === "dir") {
			try { mkdirSync(safe, { recursive: true, mode: entry.mode || 0o700 }); chmodSync(safe, entry.mode); } catch { return failRestore(`private-dir-failed: ${entry.path}`); }
			continue;
		}
		if (!copyFromArchive(join(archiveDir, "private", entry.path), safe, entry)) return failRestore(`private-restore-failed: ${entry.path}`);
	}
	const privateProblem = checkEntries(destDir, privateEntries, false);
	if (privateProblem !== null) return failRestore(`restore-private-mismatch: ${privateProblem}`);
	let isolatedIndex: string | null = null;
	let objectStore: string | null = null;
	if (manifest.index !== null) {
		const rawIndex = boundedRead(join(archiveDir, manifest.index.file));
		if (rawIndex === null) return failRestore("index-file-missing");
		let indexParsed: unknown;
		try { indexParsed = JSON.parse(rawIndex.toString("utf8")); } catch { return failRestore("index-json-invalid"); }
		if (indexParsed === null || typeof indexParsed !== "object" || !("entries" in indexParsed)) return failRestore("index-json-invalid");
		const entries = indexParsed.entries;
		if (!Array.isArray(entries)) return failRestore("index-json-invalid");
		const restoreRoot = join(destDir, ".restore");
		const storeDir = join(restoreRoot, "objects");
		const indexFile = join(restoreRoot, "index");
		objectStore = storeDir;
		isolatedIndex = indexFile;
		try { mkdirSync(storeDir, { recursive: true, mode: 0o700 }); } catch { return failRestore("index-restore-mkdir-failed"); }
		const storeInit = git(storeDir, ["init", "--bare", "-q"]);
		if (!ok(storeInit)) return failRestore("index-store-init-failed");
		const idxEnv = { GIT_DIR: storeDir, GIT_INDEX_FILE: indexFile, GIT_WORK_TREE: destDir };
		const indexItems = entries.filter(isPreservedIndexEntry);
		if (indexItems.length !== entries.length) return failRestore("index-entry-invalid");
		const blobFiles: { tmp: string; path: string; oid: string }[] = [];
		for (const item of indexItems) {
			if (item.gitlink) continue;
			const blob = boundedRead(join(archiveDir, "objects", item.oid));
			if (blob === null || sha256(blob) !== item.sha256 || gitBlobOid(blob) !== item.oid) return failRestore(`index-object-mismatch: ${item.path}`);
			const tmpBlob = join(restoreRoot, `blob-${randomUUID().slice(0, 8)}`);
			if (!writeDurable(tmpBlob, blob, 0o600)) return failRestore("index-blob-failed");
			blobFiles.push({ tmp: tmpBlob, path: item.path, oid: item.oid });
		}
		if (blobFiles.length > 0) {
			const hashed = git(destDir, ["hash-object", "-w", "--no-filters", ...blobFiles.map((file) => file.tmp)], idxEnv);
			const oids = outText(hashed).split("\n").map((line) => line.trim()).filter(Boolean);
			if (!ok(hashed) || oids.length !== blobFiles.length || blobFiles.some((file, i) => oids[i] !== file.oid)) return failRestore("index-object-restore-failed");
			for (const file of blobFiles) { try { rmSync(file.tmp, { force: true }); } catch { /* scratch blob */ } }
		}
		const added = git(destDir, ["update-index", "--add", ...indexItems.flatMap((item) => ["--cacheinfo", `${item.mode},${item.oid},${item.path}`])], idxEnv);
		if (!ok(added)) return failRestore("index-entry-restore-failed");
		const assumePaths = indexItems.filter((item) => item.assumeUnchanged).map((item) => item.path);
		if (assumePaths.length > 0 && !ok(git(destDir, ["update-index", "--assume-unchanged", "--", ...assumePaths], idxEnv))) return failRestore("index-flag-restore-failed");
		const skipPaths = indexItems.filter((item) => item.skipWorktree).map((item) => item.path);
		if (skipPaths.length > 0 && !ok(git(destDir, ["update-index", "--skip-worktree", "--", ...skipPaths], idxEnv))) return failRestore("index-flag-restore-failed");
		const restoredStage = parseStage(git(destDir, ["ls-files", "--stage", "-z"], idxEnv));
		const restoredFlags = parseFlags(git(destDir, ["ls-files", "-v", "-z"], idxEnv));
		if (restoredStage === null || restoredFlags === null) return failRestore("index-verify-unreadable");
		const wanted = new Map(indexItems.map((entry) => [entry.path, entry]));
		if (restoredStage.length !== wanted.size) return failRestore("index-verify-count");
		for (const entry of restoredStage) {
			const want = wanted.get(entry.path);
			if (!want || want.mode !== entry.mode || want.oid !== entry.oid || want.stage !== 0) return failRestore(`index-verify-entry: ${entry.path}`);
			const tag = restoredFlags.get(entry.path);
			const assume = tag !== undefined && tag === tag.toLowerCase() && tag !== "?";
			const skip = tag !== undefined && tag.toUpperCase() === "S";
			if (assume !== want.assumeUnchanged || skip !== want.skipWorktree) return failRestore(`index-verify-flags: ${entry.path}`);
		}
		for (const entry of wanted.values()) {
			if (entry.gitlink) continue;
			const workExpected = manifest.worktree.entries.find((item) => item.path === entry.path);
			if (!workExpected) return failRestore(`index-work-mismatch: ${entry.path}`);
			if (entry.skipWorktree && workExpected.type === "absent") continue;
			const workFile = checkoutFileInsideRoot(destDir, entry.path);
			if (workFile === null) return failRestore(`index-work-file-missing: ${entry.path}`);
			if (workExpected.type === "symlink") {
				let workStat: Stats;
				try { workStat = lstatSync(workFile); } catch { return failRestore(`index-work-file-missing: ${entry.path}`); }
				if (!workStat.isSymbolicLink()) return failRestore(`index-work-mismatch: ${entry.path}`);
				const target = readlinkSync(workFile);
				if (target !== workExpected.target || sha256(target) !== workExpected.sha256) return failRestore(`index-work-mismatch: ${entry.path}`);
				continue;
			}
			if (workExpected.type === "absent") return failRestore(`index-work-mismatch: ${entry.path}`);
			if (!existsSync(workFile)) return failRestore(`index-work-file-missing: ${entry.path}`);
			const workBytes = boundedRead(workFile);
			if (workBytes === null) return failRestore(`index-work-file-unreadable: ${entry.path}`);
			if (sha256(workBytes) !== workExpected.sha256) return failRestore(`index-work-mismatch: ${entry.path}`);
		}
	}
	let commitsDir: string | null = null;
	if (manifest.bundle !== null) {
		const sourceRepo = opts.sourceRepo;
		if (manifest.bundle.prerequisites.length > 0 && sourceRepo === undefined) return failRestore("bundle-prerequisite-source-missing");
		const bundleAbs = join(archiveDir, manifest.bundle.file);
		commitsDir = join(destDir, ".restore", "commits");
		try { mkdirSync(commitsDir, { recursive: true, mode: 0o700 }); } catch { return failRestore("bundle-restore-mkdir-failed"); }
		const initCommit = git(commitsDir, ["init", "--bare", "-q"]);
		if (!ok(initCommit)) return failRestore("bundle-restore-init-failed");
		if (manifest.bundle.prerequisites.length > 0 && sourceRepo !== undefined) {
			let fetched = false;
			for (const prereq of manifest.bundle.prerequisites) {
				const refs = git(sourceRepo, ["for-each-ref", "--format=%(refname)", "--points-at", prereq]);
				if (ok(refs)) {
					for (const ref of outText(refs).split("\n").map((line) => line.trim()).filter(Boolean)) {
						const fetch = git(commitsDir, ["fetch", "--no-tags", sourceRepo, ref]);
						if (ok(fetch)) { fetched = true; break; }
					}
				}
				if (fetched) break;
				for (const ref of ["refs/heads/main", "refs/remotes/origin/main", "HEAD"]) {
					const fetch = git(commitsDir, ["fetch", "--no-tags", sourceRepo, ref]);
					if (ok(fetch)) { fetched = true; break; }
				}
				if (fetched) break;
			}
			if (!fetched) return failRestore("bundle-prerequisite-fetch-failed");
		}
		const verify = git(sourceRepo ?? archiveDir, ["bundle", "verify", bundleAbs]);
		if (!ok(verify)) return failRestore("bundle-verify-failed");
		const unbundle = git(commitsDir, ["bundle", "unbundle", bundleAbs]);
		if (!ok(unbundle)) return failRestore("bundle-unbundle-failed");
		for (const oid of manifest.bundle.roots) {
			const present = git(commitsDir, ["cat-file", "-e", `${oid}^{commit}`]);
			if (!ok(present)) return failRestore(`bundle-root-missing: ${oid}`);
		}
	}
	if (manifest.anchor !== null && manifest.anchor.oid !== null && manifest.anchor.status !== "conflict") {
		const sourceRepo = opts.sourceRepo;
		if (sourceRepo !== undefined) {
			const current = readRef(sourceRepo, manifest.anchor.ref);
			if (!current.exists || current.oid !== manifest.anchor.oid) return failRestore("anchor-verify-failed");
		}
	}
	return { verified: true, reason: "restore-verified", manifest, isolatedIndex, objectStore, commitsDir };
}

export interface SupersessionVerdict {
	equivalent: boolean;
	reason: string;
	differences: string[];
}

function stripWhitespace(bytes: Buffer): Buffer {
	const out: number[] = [];
	for (const b of bytes) if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) out.push(b);
	return Buffer.from(out);
}

export function snapshotContent(root: string): PreservedFile[] {
	const rels: string[] = [];
	walk(root, "", rels);
	const entries: PreservedFile[] = [];
	for (const rel of rels.sort()) {
		const entry = snapshotFile(root, rel);
		if (entry.type === "file" || entry.type === "symlink") entries.push(entry);
	}
	return entries;
}

export function supersessionVerdict(left: readonly PreservedFile[] | string, right: readonly PreservedFile[] | string): SupersessionVerdict {
	const leftRoot = typeof left === "string" ? left : null;
	const rightRoot = typeof right === "string" ? right : null;
	const leftEntries = leftRoot === null ? (left as readonly PreservedFile[]) : snapshotContent(leftRoot);
	const rightEntries = rightRoot === null ? (right as readonly PreservedFile[]) : snapshotContent(rightRoot);
	const leftMap = new Map(leftEntries.map((entry) => [entry.path, entry]));
	const rightMap = new Map(rightEntries.map((entry) => [entry.path, entry]));
	const differences: string[] = [];
	let whitespaceOnly = false;
	const paths = new Set([...leftMap.keys(), ...rightMap.keys()]);
	for (const path of [...paths].sort()) {
		const a = leftMap.get(path);
		const b = rightMap.get(path);
		if (!a || !b) {
			differences.push(a ? `deleted: ${path}` : `added: ${path}`);
			continue;
		}
		if (a.type !== b.type) { differences.push(`type: ${path}`); continue; }
		if (a.mode !== b.mode) { differences.push(`mode: ${path}`); continue; }
		if (a.type === "symlink") {
			if (a.target !== b.target || a.sha256 !== b.sha256) differences.push(`symlink: ${path}`);
			continue;
		}
		if (a.sha256 === b.sha256 && a.size === b.size) continue;
		if (leftRoot !== null && rightRoot !== null) {
			const aBytes = boundedRead(join(leftRoot, path));
			const bBytes = boundedRead(join(rightRoot, path));
			if (aBytes !== null && bBytes !== null && stripWhitespace(aBytes).equals(stripWhitespace(bBytes))) {
				whitespaceOnly = true;
				differences.push(`whitespace: ${path}`);
				continue;
			}
		}
		differences.push(`bytes: ${path}`);
	}
	if (differences.length === 0) return { equivalent: true, reason: "supersession-equivalent", differences: [] };
	if (whitespaceOnly) return { equivalent: false, reason: "supersession-whitespace-divergent", differences };
	if (differences.some((d) => d.startsWith("bytes:"))) return { equivalent: false, reason: "supersession-byte-divergent", differences };
	return { equivalent: false, reason: "supersession-content-divergent", differences };
}

/**
 * DESIGNGATE1 (ompkit-5mxxv): named frontend looks and the exact-build receipt a
 * close or a readiness claim must cite.
 *
 * A project's decisions file is `frontend.foundations.json`; a named look is
 * `<look>.frontend.foundations.json` beside it. `omp-kit frontend check` selects
 * one look (or every look with `--all`) and, after a passing run, seals
 * `<look>.frontend.receipt.json` next to the decisions file. The receipt binds
 * the verifier results to the decisions bytes, the served build bytes, the
 * screenshot inventory of that build and the clean source commit the check ran
 * on. A close or a readiness claim re-reads the receipt and recomputes every
 * digest, so a rebuilt page, an edited decisions file, a new screenshot or a
 * different commit refuses.
 *
 * Consumers replay the bundled checker against the receipt's claims; a shape
 * check or a user-supplied approval name cannot certify a build.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { checkFrontend } from "../skills/frontend-foundations/scripts/check.mjs";
import { DEFAULT_FRONTEND_GLOBS, FRONTEND_CONFIG_PATH, assessFrontend, snapshotFrontend } from "./frontend-gate.ts";
import { dirTree, frontendPaths, groupFrontendRecords, parseFrontendToml } from "./frontend-gate-tree.ts";
import { relativePathWithinRoot, releaseRoot } from "./paths.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { run } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

export const FRONTEND_CRITERIA = "frontend.foundations.json";
export const FRONTEND_NAMED_SUFFIX = "." + FRONTEND_CRITERIA;
export const FRONTEND_RECEIPT = "frontend.receipt.json";
const LOOK_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const REQUESTED_COMMIT = /^[0-9a-f]{7,64}$/;
const SCREENSHOT_NAME = /\.(?:png|jpe?g|webp)$/i;
/** An untracked receipt or evidence file is the check's own output, not a source edit. */
const OWN_OUTPUT = /^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.)?frontend\.(?:receipt|evidence)\.json$/;
const CHECK_ID = "frontend-foundations check.mjs";
const MAX_RECEIPT_BYTES = 1024 * 1024;
const MAX_BUILD_FILES = 20000;
const MAX_BUILD_BYTES = 256 * 1024 * 1024;

export interface FrontendRunResult {
	rc: number | null;
	timed_out: boolean;
	killed: boolean;
	truncated: boolean;
	total_truncated?: boolean;
	stdout: Uint8Array;
	stderr: Uint8Array;
}
export type FrontendRun = (argv: readonly string[], options: { cwd: string; env?: Record<string, string>; deadline_s: number; max_output_bytes?: number }) => Promise<FrontendRunResult>;

export interface FrontendReceipt {
	version: 1;
	check: string;
	overall: "VERIFIED";
	look: string;
	decisionsFile: string;
	projectDir: string;
	sourceCommit: string | null;
	buildDir: string | null;
	buildDigest: string | null;
	buildFiles: number;
	screenshotDigests: string[];
	criteriaDigest: string;
	createdAt: string;
	results: Record<string, unknown>;
	approvalFile?: string;
	approvalDigest?: string;
}

export type FrontendScreenshots = Map<string, Set<string>>;

function sha256Hex(bytes: Uint8Array): string {
	return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

/** Look name for a decisions file name: `"<default>"` for the plain file, else the look. */
export function lookOf(fileName: string): string {
	return fileName === FRONTEND_CRITERIA ? "<default>" : fileName.slice(0, -FRONTEND_CRITERIA.length - 1);
}

export const UI_FILE = /\.(?:html|css|tsx|jsx|svelte|vue)$/i;

export function nearestFrontendDir(path: string, cwd: string): string {
	for (let dir = dirname(path), depth = 0; depth < 24; dir = dirname(dir), depth++) {
		if (hasFrontendLooks(dir)) return dir;
		if (dir === cwd || dirname(dir) === dir || existsSync(join(dir, ".git"))) break;
	}
	return cwd;
}

/** The receipt file that belongs to a decisions file, in the same directory. */
export function receiptName(fileName: string): string {
	return fileName === FRONTEND_CRITERIA ? FRONTEND_RECEIPT : lookOf(fileName) + ".frontend.receipt.json";
}

/** Every decisions file in `dir`, plain file first, then named looks by name. */
export function foundLooks(dir: string): string[] {
	const names = readdirSync(dir).filter(name => name === FRONTEND_CRITERIA ||
		(name.endsWith(FRONTEND_NAMED_SUFFIX) && LOOK_NAME.test(name.slice(0, -FRONTEND_NAMED_SUFFIX.length))));
	return names.sort((a, b) => a === FRONTEND_CRITERIA ? -1 : b === FRONTEND_CRITERIA ? 1 : a < b ? -1 : a > b ? 1 : 0);
}

export function hasFrontendLooks(dir: string): boolean {
	try { return foundLooks(dir).length > 0; }
	catch { return false; }
}

/**
 * Which decisions files a `frontend check` invocation covers. Fail closed:
 * several looks are never silently narrowed to one, and a named look must exist.
 */
export function selectLooks(dir: string, flags: { get(name: string): string | boolean | undefined; has(name: string): boolean }): { files: string[] } | { refusal: string } {
	const explicitIn = flags.has("--in"), look = flags.get("--look"), all = flags.has("--all");
	if ([explicitIn, look !== undefined, all].filter(Boolean).length > 1) {
		return { refusal: "use only one of --in, --look or --all" };
	}
	if (explicitIn) {
		const value = flags.get("--in");
		if (typeof value !== "string" || value.trim() === "") return { refusal: "--in needs a decisions file path" };
		return { files: [value] };
	}
	if (look !== undefined) {
		if (typeof look !== "string" || !LOOK_NAME.test(look)) return { refusal: "--look needs a look name (letters, numbers, _ or -)" };
		const file = look + FRONTEND_NAMED_SUFFIX;
		if (!existsSync(join(dir, file))) return { refusal: "no " + file + " in " + dir };
		return { files: [file] };
	}
	let found: string[];
	try { found = foundLooks(dir); }
	catch { return { refusal: "cannot list frontend decisions in " + dir }; }
	if (found.length === 0) return { refusal: "no " + FRONTEND_CRITERIA + " or named look in " + dir + " (run init.mjs first)" };
	if (found.length > 1 && !all) {
		return { refusal: "multiple frontend looks: " + found.join(", ") + "; select --look NAME, --in PATH, or verify all with --all" };
	}
	return { files: found };
}

async function frontendGit(cwd: string, run: FrontendRun, ...args: string[]): Promise<string | null> {
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
		!name.startsWith("GIT_") || name === "GIT_CEILING_DIRECTORIES")) as Record<string, string>;
	const result = await run(["git", "--no-optional-locks", ...args], { cwd, env, deadline_s: 3, max_output_bytes: MAX_RECEIPT_BYTES });
	return result.rc === 0 && !result.killed && !result.timed_out && !result.truncated && !result.total_truncated
		? Buffer.from(result.stdout).toString("utf8") : null;
}

/**
 * The clean commit the tree sits on, or null. A caller's claimed sha is not
 * provenance: only a real worktree at HEAD qualifies, and untracked check
 * output is the sole tolerated working-tree entry.
 */
export async function cleanCommit(cwd: string, run: FrontendRun, requested: string | null = null): Promise<string | null> {
	const git = (args: string[]) => frontendGit(cwd, run, ...args);
	try {
		const root = (await git(["rev-parse", "--show-toplevel"]))?.trim();
		if (!root) return null;
		if (relative(root, realpathSync(cwd)).split(/[\\/]/).some(part => part === "agent-tmp")) return null;
		const head = (await git(["rev-parse", "--verify", "HEAD^{commit}"]))?.trim();
		if (!COMMIT.test(head ?? "")) return null;
		if (requested !== null && (!REQUESTED_COMMIT.test(requested) ||
			(await git(["rev-parse", "--verify", requested + "^{commit}"]))?.trim() !== head)) return null;
		const state = await git(["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none", "-z"]);
		if (state === null) return null;
		for (const entry of state.split("\0")) {
			if (entry === "") continue;
			if (!entry.startsWith("?? ") || !OWN_OUTPUT.test(entry.slice(3).split("/").at(-1) ?? "")) return null;
		}
		return head;
	} catch {
		return null;
	}
}

const UI_PATHS = ["html", "css", "tsx", "jsx", "svelte", "vue"].map(ext => `:(top,icase,glob)**/*.${ext}`);
type ShellTree = { head: string | undefined; dirty: Map<string, string> };

async function shellTree(root: string): Promise<ShellTree | null> {
	const entries = await frontendGit(root, run, "status", "--porcelain=v2", "--branch", "-z", "--no-renames", "--untracked-files=all", "--", ...UI_PATHS);
	if (entries === null) return null;
	const dirty = new Map<string, string>();
	let head: string | undefined;
	for (const entry of entries.split("\0")) {
		if (entry.startsWith("# branch.oid ")) { head = entry.slice(13); continue; }
		if (!UI_FILE.test(entry)) continue;
		// v2 paths may contain arbitrary spaces; skip only the fixed metadata fields.
		const fields = entry[0] === "?" ? 1 : entry[0] === "1" ? 8 : entry[0] === "u" ? 10 : 0;
		if (fields === 0) continue;
		let offset = 0;
		for (let n = 0; n < fields; n++) offset = entry.indexOf(" ", offset) + 1;
		const path = entry.slice(offset);
		const info = lstatSync(join(root, path), { bigint: true, throwIfNoEntry: false });
		dirty.set(path, `${entry.slice(0, offset)}:${info?.ino}:${info?.mtimeNs}:${info?.ctimeNs}`);
	}
	return { head, dirty };
}

/** Observe Git-visible UI changes across admitted shell calls, including commits and partial writes on failure. */
export class FrontendShellObserver {
	private readonly roots = new Map<string, ShellTree>();
	private readonly directories = new Set<string>();

	clear(): void { this.roots.clear(); this.directories.clear(); }

	async watch(cwds: readonly string[]): Promise<void> {
		for (const cwd of cwds) {
			if (this.directories.has(cwd)) continue;
			try {
				const root = (await frontendGit(cwd, run, "rev-parse", "--show-toplevel"))?.trim();
				if (root && !this.roots.has(root)) {
					const before = await shellTree(root);
					if (before === null) continue;
					this.roots.set(root, before);
				}
				this.directories.add(cwd);
			} catch { /* No Git observation from an unreadable directory. */ }
		}
	}

	async collect(projects: Set<string>): Promise<void> {
		for (const [root, before] of this.roots) {
			try {
				const after = await shellTree(root);
				if (after === null) { projects.add(root); continue; }
				for (const [path, state] of after.dirty) {
					if (state !== before.dirty.get(path)) projects.add(nearestFrontendDir(join(root, path), root));
				}
				if (after.head === before.head) continue;
				const delta = before.head === "(initial)" ? await frontendGit(root, run, "diff-tree", "--root", "--no-commit-id", "-r", "--name-only", "-z", "HEAD", "--", ...UI_PATHS)
					: await frontendGit(root, run, "diff", "--name-only", "--no-renames", "-z", before.head ?? "HEAD", "HEAD", "--", ...UI_PATHS);
				if (delta === null) { projects.add(root); continue; }
				for (const path of delta.split("\0")) {
					if (UI_FILE.test(path)) projects.add(nearestFrontendDir(join(root, path), root));
				}
			} catch { projects.add(root); }
		}
	}
}

/**
 * Digest a served build directory: every regular file, path and bytes, in
 * sorted order. Symlinks and special files refuse rather than escape the
 * binding. With `screenshots`, real PNG/JPEG/WebP captures under
 * `screenshots/` are inventoried by content hash.
 */
export function digestBuildDir(buildDirAbs: string, screenshots = false): { digest: string; files: number; screenshots: string[] } | { error: string } {
	try {
		const files: { full: string; path: string }[] = [];
		let total = 0;
		const walk = (dirAbs: string): void => {
			for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
				const full = join(dirAbs, entry.name);
				if (entry.isDirectory()) walk(full);
				else if (entry.isFile()) {
					if (files.length >= MAX_BUILD_FILES) throw new Error("build file limit exceeded");
					total += statSync(full).size;
					if (total > MAX_BUILD_BYTES) throw new Error("build byte limit exceeded");
					files.push({ full, path: relative(buildDirAbs, full).split("\\").join("/") });
				} else throw new Error("unsupported build entry (symlink or special file): " + full);
			}
		};
		walk(buildDirAbs);
		files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
		const hash = createHash("sha256");
		const captures: string[] = [];
		for (const file of files) {
			const bytes = readFileSync(file.full);
			hash.update(file.path + "\0" + bytes.length + "\0");
			hash.update(bytes);
			hash.update("\0");
			if (screenshots && file.path.startsWith("screenshots/") && SCREENSHOT_NAME.test(file.path) && isImage(bytes)) {
				captures.push(sha256Hex(bytes));
			}
		}
		return { digest: "sha256:" + hash.digest("hex"), files: files.length, screenshots: captures };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

function isImage(bytes: Uint8Array): boolean {
	const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
	const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
	const webp = bytes.length > 11 && Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "RIFF" &&
		Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP";
	return png || jpeg || webp;
}

function isComplete(results: unknown): results is Record<string, { kind: "judge" | "verifier" }> {
	if (!results || typeof results !== "object" || Array.isArray(results)) return false;
	const rows = results as Record<string, { kind?: unknown; exit?: unknown; timedOut?: unknown; refusal?: unknown; outputSha256?: unknown; status?: unknown }>;
	if (Object.keys(rows).length !== 30) return false;
	for (let index = 0; index < 30; index++) {
		const row = rows["F" + index];
		if (!row) return false;
		if (row.kind === "verifier") {
			if (row.exit !== 0 || row.timedOut === true || row.refusal !== undefined || typeof row.outputSha256 !== "string" ||
				!/^sha256:[0-9a-f]{64}$/.test(row.outputSha256)) return false;
		} else if (row.kind === "judge") {
			if (row.status !== "NEEDS_JUDGE") return false;
		} else return false;
	}
	return true;
}

type JudgeBuild = { buildDir: string; buildDigest: string; criteriaDigest: string; screenshotDigests: string[] };
type JudgeApproval = {
	decision?: string; approver?: string; buildDigest?: string; criteriaDigest?: string;
	calibration?: { sourceCommit?: string; good?: { digest?: string; verdict?: string }; broken?: { image?: string; digest?: string; verdict?: string } };
};

type CheckContext = { project: string; commit: string | null; run: FrontendRun; authors: readonly string[] };

async function judgeApproval({ project, commit, run, authors }: CheckContext, file: string | undefined, build: JudgeBuild):
	Promise<{ path: string; digest: string } | { refusal: string }> {
	if (!file || !commit) return { refusal: "judge approval needs an explicit owner record at a clean source commit" };
	const failure = "judge calibration must show the good page passes and the planted broken page fails";
	try {
		const path = resolve(project, file);
		const info = lstatSync(path);
		if (!info.isFile() || info.size > MAX_RECEIPT_BYTES || relativePathWithinRoot(project, realpathSync(path)) === null) {
			return { refusal: "judge approval must be a small regular file in the project" };
		}
		const bytes = readFileSync(path);
		const approval = JSON.parse(bytes.toString("utf8")) as JudgeApproval | null;
		const name = typeof approval?.approver === "string" ? approval.approver.trim().toLowerCase() : "";
		const author = await frontendGit(project, run, "show", "-s", "--format=%an%x00%ae", commit, "--");
		if (!name || !author || [...authors, ...author.trim().split("\0")].some(other => other.trim().toLowerCase() === name)) {
			return { refusal: "judge approval requires an independent approver, not the build author" };
		}
		const calibration = approval?.calibration;
		if (approval?.decision !== "approve" || approval.buildDigest !== build.buildDigest || approval.criteriaDigest !== build.criteriaDigest ||
			calibration?.sourceCommit !== commit || calibration.good?.verdict !== "pass" || calibration.broken?.verdict !== "fail" ||
			typeof calibration.good.digest !== "string" || !build.screenshotDigests.includes(calibration.good.digest) ||
			typeof calibration.broken.image !== "string" || typeof calibration.broken.digest !== "string" ||
			build.screenshotDigests.includes(calibration.broken.digest)) return { refusal: failure };
		const image = resolve(project, calibration.broken.image);
		const imageInfo = lstatSync(image);
		const imagePath = realpathSync(image);
		if (!imageInfo.isFile() || imageInfo.size > MAX_RECEIPT_BYTES || relativePathWithinRoot(project, imagePath) === null ||
			relativePathWithinRoot(realpathSync(resolve(project, build.buildDir)), imagePath, true) !== null) return { refusal: failure };
		const broken = readFileSync(image);
		if (!isImage(broken) || sha256Hex(broken) !== calibration.broken.digest) return { refusal: failure };
		return { path, digest: sha256Hex(bytes) };
	} catch {
		return { refusal: failure + " with readable, digest-bound evidence" };
	}
}

async function replayLook(context: CheckContext, name: string, reference: string): Promise<{
	build: string; digest: string; screenshots: string[];
} | { refusal: string }> {
	const { project, commit, run } = context;
	const base = basename(name);
	const recordDir = resolve(project, dirname(name));
	const criteriaPath = join(project, name), receiptPath = join(recordDir, receiptName(base));
	if (!existsSync(receiptPath)) return { refusal: "missing passing frontend receipt" };
	if ([lstatSync(criteriaPath), lstatSync(receiptPath)].some(info => !info.isFile() || info.size > MAX_RECEIPT_BYTES)) {
		return { refusal: "non-regular or oversized decisions or receipt" };
	}
	const bytes = readFileSync(criteriaPath);
	const doc = JSON.parse(bytes.toString("utf8")) as { buildDir?: unknown };
	const receiptBytes = readFileSync(receiptPath);
	const receipt = JSON.parse(receiptBytes.toString("utf8")) as Partial<FrontendReceipt>;
	if (receipt.version !== 1 || receipt.check !== CHECK_ID || receipt.overall !== "VERIFIED" ||
		receipt.decisionsFile !== base || receipt.look !== lookOf(base) || receipt.projectDir !== recordDir ||
		receipt.sourceCommit !== commit || receipt.criteriaDigest !== sha256Hex(bytes) ||
		typeof doc.buildDir !== "string" || receipt.buildDir !== doc.buildDir ||
		!isComplete(receipt.results)) return { refusal: "no passing exact-export receipt" };
	const build = realpathSync(resolve(recordDir, doc.buildDir));
	if (relativePathWithinRoot(project, build) === null) return { refusal: "unbound build directory" };
	const current = digestBuildDir(build, true);
	if ("error" in current || current.digest !== receipt.buildDigest || current.files !== receipt.buildFiles ||
		!Array.isArray(receipt.screenshotDigests) ||
		JSON.stringify(current.screenshots) !== JSON.stringify(receipt.screenshotDigests)) {
		return { refusal: "stale or unreadable build" };
	}

	const flags = new Map<string, string | true>([["--in", criteriaPath], ["--evidence", receiptPath]]);
	if (Object.values(receipt.results).some(row => row.kind === "judge")) {
		const approval = await judgeApproval({ ...context, project: recordDir }, receipt.approvalFile, {
			buildDir: doc.buildDir, buildDigest: current.digest, criteriaDigest: receipt.criteriaDigest, screenshotDigests: current.screenshots,
		});
		if ("refusal" in approval) return approval;
		if (approval.digest !== receipt.approvalDigest) return { refusal: "judge approval changed since the check" };
		flags.set("--require-approval", true);
		flags.set("--approval", approval.path);
	}
	const findings: string[] = [];
	const result = await checkFrontend(flags, { cwd: recordDir, reference, run, out: () => {}, err: (text: string) => findings.push(text) });
	if (result !== 0) return { refusal: `replay refused: ${findings[0] ?? "frontend checker failed"}` };
	if (!readFileSync(receiptPath).equals(receiptBytes)) return { refusal: "receipt changed during verification" };
	return { build, ...current };
}

/** Re-run the installed checker in the exact project; replay cannot write a new evidence file. */
const RECORD_FILE = /^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.)?frontend\.(?:foundations|evidence|approval)\.json$/;

type ScopedRecord = { dir: string; paths: string[]; looks: string[] };

async function scopedRecords(project: string, commit: string, run: FrontendRun): Promise<{ records: ScopedRecord[] } | { refusal: string } | null> {
	const changedText = await frontendGit(project, run, "diff", "--name-only", "--no-renames", `${commit}^`, commit, "--");
	if (changedText === null) return null;
	const changed = changedText.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
	if (changed.length === 0) return null;
	let globs: readonly string[] = DEFAULT_FRONTEND_GLOBS;
	const configPath = join(project, FRONTEND_CONFIG_PATH);
	if (existsSync(configPath)) {
		const parsed = parseFrontendToml(readFileSync(configPath, "utf8"));
		if (parsed.globs !== null && parsed.globs.length > 0) globs = parsed.globs;
	}
	const candidates = [...new Set([
		...frontendPaths(changed, globs),
		...changed.filter((path) => RECORD_FILE.test(basename(path))),
	])];
	if (candidates.length === 0) return null;
	const grouped = await groupFrontendRecords(dirTree(project), candidates);
	const groups = grouped.map((group) => {
		if (group.present || !group.paths.every((path) => RECORD_FILE.test(basename(path)))) return group;
		const dir = dirname(group.paths[0] ?? "").replace(/^\.$/, "");
		return foundLooks(join(project, dir)).length > 0 ? { ...group, dir, present: true } : group;
	});
	const missing = groups.filter((group) => !group.present);
	if (missing.length > 0) {
		return { refusal: `no frontend record belongs to ${missing.flatMap((group) => group.paths).join(", ")}` };
	}
	const records: ScopedRecord[] = [];
	for (const group of groups) {
		const looks = foundLooks(join(project, group.dir));
		if (looks.length === 0) return { refusal: `missing frontend decisions in ${group.dir.length === 0 ? "the repo root" : group.dir}` };
		records.push({ dir: group.dir, paths: group.paths, looks: looks.map((name) => group.dir.length === 0 ? name : `${group.dir}/${name}`) });
	}
	return { records };
}

async function sealedRecordScreenshots(project: string, record: ScopedRecord): Promise<{ screenshots: string[] } | { refusal: string }> {
	const snapshot = await snapshotFrontend(dirTree(project));
	const verdict = await assessFrontend(snapshot, record.paths, {
		code: "DESIGNGATE1", where: "the candidate close", requireApproval: snapshot.config.surface !== "private",
	});
	if (!verdict.ok) return { refusal: verdict.detail };
	if (!verdict.applies) return { refusal: "no frontend path from this ticket belongs to the record" };
	const criteriaPath = join(project, record.dir, FRONTEND_CRITERIA);
	const evidencePath = join(project, record.dir, "frontend.evidence.json");
	if (!existsSync(criteriaPath) || !existsSync(evidencePath)) return { refusal: "missing passing frontend record" };
	const doc = JSON.parse(readFileSync(criteriaPath, "utf8")) as { buildDir?: unknown };
	const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as { buildDigest?: unknown; buildFiles?: unknown; criteriaDigest?: unknown };
	if (typeof doc.buildDir !== "string") return { refusal: "record names no build directory" };
	const build = realpathSync(resolve(project, record.dir, doc.buildDir));
	if (relativePathWithinRoot(project, build) === null) return { refusal: "unbound build directory" };
	const current = digestBuildDir(build, true);
	if ("error" in current) return { refusal: "stale or unreadable build" };
	if (evidence.buildDigest !== current.digest || evidence.buildFiles !== current.files ||
		evidence.criteriaDigest !== sha256Hex(readFileSync(criteriaPath))) {
		return { refusal: "record evidence does not match this build and decisions file" };
	}
	return { screenshots: current.screenshots };
}

export async function readPassingFrontend(cwd: string, run: FrontendRun, exportSha: string | null = null,
	authors: readonly string[] = []): Promise<{ screenshots: FrontendScreenshots } | { refusal: string }> {
	const commit = await cleanCommit(cwd, run, exportSha);
	if (!commit || (exportSha !== null && !commit.startsWith(exportSha))) {
		return { refusal: "source tree is not clean at the recorded export commit" };
	}
	try {
		const project = realpathSync(cwd);
		const scoped = await scopedRecords(project, commit, run);
		if (scoped !== null && "refusal" in scoped) return { refusal: scoped.refusal };
		const looks = scoped === null ? foundLooks(cwd) : scoped.records.flatMap((record) => record.looks);
		if (looks.length === 0) return { refusal: "no frontend decisions files found in " + cwd };
		const screenshots: FrontendScreenshots = new Map();
		const checkedBuilds = new Map<string, string>();
		const referencePath = "skills/frontend-foundations/references/foundations.md";
		const fromSource = join(import.meta.dir, "..", referencePath);
		const reference = existsSync(fromSource) ? fromSource : join(releaseRoot(process.execPath), referencePath);
		if (scoped === null) {
			for (const name of looks) {
				const current = await replayLook({ project, commit, run, authors }, name, reference);
				if ("refusal" in current) return { refusal: `${current.refusal} for ${name}` };
				const previous = checkedBuilds.get(current.build);
				if (previous !== undefined && previous !== current.digest) return { refusal: `${name}: a previously checked build changed` };
				if (looks.length > 1) checkedBuilds.set(current.build, current.digest);
				screenshots.set(lookOf(name), new Set(current.screenshots));
			}
		} else {
			for (const record of scoped.records) {
				let sealed: { screenshots: string[] } | null = null;
				for (const name of record.looks) {
					const receiptPath = join(project, dirname(name), receiptName(basename(name)));
					const look = lookOf(basename(name));
					if (existsSync(receiptPath)) {
						const current = await replayLook({ project, commit, run, authors }, name, reference);
						if ("refusal" in current) return { refusal: `${current.refusal} for ${name}` };
						const previous = checkedBuilds.get(current.build);
						if (previous !== undefined && previous !== current.digest) return { refusal: `${name}: a previously checked build changed` };
						checkedBuilds.set(current.build, current.digest);
						screenshots.set(look, new Set(current.screenshots));
						continue;
					}
					if (sealed === null) {
						const checked = await sealedRecordScreenshots(project, record);
						if ("refusal" in checked) return { refusal: `${checked.refusal} for ${name}` };
						sealed = checked;
					}
					const existing = screenshots.get(look) ?? new Set<string>();
					for (const screenshot of sealed.screenshots) existing.add(screenshot);
					screenshots.set(look, existing);
				}
			}
		}
		// One look's verifier can touch another look's build. The checker only
		// observes the look it was given; retain every previously checked binding.
		for (const [build, digest] of checkedBuilds) {
			const after = digestBuildDir(build);
			if ("error" in after || after.digest !== digest) return { refusal: "a previously checked frontend build changed during verification" };
		}
		if (await cleanCommit(cwd, run) !== commit) return { refusal: "source changed while reading frontend receipts" };
		return { screenshots };
	} catch {
		return { refusal: "missing or unreadable frontend decisions, receipt or build in " + cwd };
	}
}

/**
 * Seal the receipt for one passing look. `evidence` is the checker's own
 * sealed output from this invocation; its digests must agree with the bytes
 * read here, so a swapped evidence file cannot be promoted.
 */
export async function sealFrontendReceipt(args: {
	cwd: string; decisionsPath: string; evidence: unknown; run: FrontendRun; approvalFile?: string;
}): Promise<FrontendReceipt | { refusal: string }> {
	const { cwd, decisionsPath, evidence, run, approvalFile } = args;
	const projectDir = realpathSync(join(decisionsPath, ".."));
	const name = relative(cwd, decisionsPath).split("\\").join("/");
	const bytes = readFileSync(decisionsPath);
	const doc = JSON.parse(bytes.toString("utf8")) as { buildDir?: unknown };
	if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) return { refusal: "the checker sealed no evidence" };
	const sealed = evidence as { version?: unknown; check?: unknown; results?: unknown; buildDigest?: unknown; criteriaDigest?: unknown; buildFiles?: unknown; buildDir?: unknown };
	if (sealed.version !== 1 || sealed.check !== CHECK_ID || sealed.buildDir !== doc.buildDir) {
		return { refusal: "the sealed evidence does not belong to this decisions file" };
	}
	const criteriaDigest = sha256Hex(bytes);
	if (sealed.criteriaDigest !== criteriaDigest) return { refusal: "the sealed evidence names other decisions bytes" };
	if (!isComplete(sealed.results)) return { refusal: "the sealed evidence is not a complete passing run" };
	if (typeof doc.buildDir !== "string" || doc.buildDir === "") return { refusal: "the decisions file names no build directory" };
	const current = digestBuildDir(resolve(projectDir, doc.buildDir), true);
	if ("error" in current) return { refusal: "build: " + current.error };
	if (current.digest !== sealed.buildDigest || current.files !== sealed.buildFiles) {
		return { refusal: "the build changed between the check and the receipt" };
	}
	const sourceCommit = await cleanCommit(projectDir, run);
	let judgment: Pick<FrontendReceipt, "approvalFile" | "approvalDigest"> = {};
	if (Object.values(sealed.results).some(row => row.kind === "judge")) {
		const approval = await judgeApproval({ project: projectDir, commit: sourceCommit, run, authors: [process.env.AGENT_NAME ?? ""] },
			approvalFile, { buildDir: doc.buildDir, buildDigest: current.digest, criteriaDigest, screenshotDigests: current.screenshots });
		if ("refusal" in approval) return approval;
		judgment = { approvalFile: relative(projectDir, approval.path), approvalDigest: approval.digest };
	}
	return {
		version: 1, check: CHECK_ID, overall: "VERIFIED", look: lookOf(name.split("/").at(-1) ?? name),
		decisionsFile: name.split("/").at(-1) ?? name, projectDir, sourceCommit,
		buildDir: doc.buildDir, buildDigest: current.digest, buildFiles: current.files,
		screenshotDigests: current.screenshots, criteriaDigest,
		createdAt: new Date().toISOString(), results: sealed.results as Record<string, unknown>,
		...judgment,
	};
}

/** Write a receipt beside its decisions file, 0600 and atomic. */
export function writeFrontendReceipt(path: string, receipt: FrontendReceipt): void {
	atomicReplaceBytes(path, Buffer.from(JSON.stringify(receipt, null, 2) + "\n"), { mode: 0o600, durability: "none" });
}

export const DESIGN_EXPORT = /\bexport(?:ed)?[ \t]+(?:sha[ \t]+)?([0-9a-f]{7,64})\b/;
export const DESIGN_SCREENSHOT = /\bscreenshot[ \t]+(sha256:[0-9a-f]{64})\b/;
export const DESIGN_LOOK = /\blook[ \t]+([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?![A-Za-z0-9_-])/;

export function isUiLabelList(labels: unknown): boolean {
	return Array.isArray(labels) && labels.some(label => label === "ui" || label === "frontend");
}

/** The independent design record names one verified look's image; a foreign or missing digest refuses. */
export async function checkDesignArtifacts(cwd: string, sha: string, screenshot: string | null, look?: string,
	authors: readonly string[] = []): Promise<string | null> {
	const checked = await readPassingFrontend(cwd, run, sha, authors);
	if ("refusal" in checked) return checked.refusal ?? "frontend evidence could not be read";
	if (look === undefined && checked.screenshots.size !== 1) return "the design record must name `look <name>` when several looks exist";
	const selected = look === undefined ? checked.screenshots.values().next().value : checked.screenshots.get(look);
	if (!selected) return "the design record names a missing frontend look";
	return screenshot !== null && selected.has(screenshot) ? null :
		"the independent design record must name `screenshot sha256:<digest>` of an image in this verified build and look";
}

type DesignTracker = { cwd: string; env: Record<string, string | undefined>; db?: string };
type DesignVerdict = { ok: true; sha: string; screenshot: string } | { ok: false; reason: string };

/** The CLI and shell shim read the same tracker comments; the close reason cannot supply a design review. */
export async function checkTrackerDesignClose(project: string, bead: string, tracker: DesignTracker, exportSha?: string): Promise<DesignVerdict> {
	const fail = (reason: string): DesignVerdict => ({ ok: false, reason });
	try {
		const { cwd, env, db } = tracker;
		const read = async (args: string[]) => {
			const r = await run([env.BR_REAL || "br", ...args, "--json", "--no-auto-import", "--no-auto-flush",
				...(db ? ["--db", db] : [])], { cwd, env, deadline_s: 3, max_output_bytes: 4 * 1024 * 1024 });
			if (r.rc !== 0 || r.timed_out || r.killed || r.truncated || r.total_truncated) throw new Error("incomplete tracker read");
			return JSON.parse(Buffer.from(r.stdout).toString("utf8"));
		};
		const data = await read(["show", bead]);
		const row = Array.isArray(data) && data.length === 1 ? data[0] : data;
		if (row?.id !== bead || typeof row.assignee !== "string" || !row.assignee.trim() ||
			row.status === "rework") return fail("no current independent design verification record");
		const raw = row.comments ?? await read(["comments", "list", bead]);
		if (!Array.isArray(raw)) return fail("cannot read native design verification comments");
		const comments: { author: string; text: string }[] = raw;
		if (comments.some(item => typeof item?.author !== "string" || !item.author.trim() ||
			typeof item.text !== "string" || item.text.length > 65_536)) return fail("unreadable design verification comments");
		const authors = new Set([row.assignee.trim().toLowerCase()]);
		for (const comment of comments) {
			if (/^DONE(?:[:\s]|$)/i.test(comment.text.trimStart())) authors.add(comment.author.trim().toLowerCase());
		}
		for (let i = comments.length - 1; i >= 0; i--) {
			const comment = comments[i]!;
			if (authors.has(comment.author.trim().toLowerCase())) continue;
			const text = comment.text.trimStart();
			const sha = DESIGN_EXPORT.exec(text)?.[1];
			const positive = /^(?:PASS|VERIFIED|CLOSED[ \t]+\S+[ \t]+by)\b/.test(text);
			const negative = /\b(?:FAIL(?:ED)?|REWORK|PENDING|ENVIRONMENT|UNVERIFIED)\b/.test(text);
			if (!positive && !(negative && (sha || /^REWORK\b/.test(text)))) continue;
			if (!positive || negative || !sha || (exportSha && !sha.startsWith(exportSha) && !exportSha.startsWith(sha))) {
				return fail("the newest design verification does not pass the requested export");
			}
			const screenshot = DESIGN_SCREENSHOT.exec(text)?.[1] ?? null;
			const requested = exportSha && exportSha.length > sha.length ? exportSha : sha;
			const artifact = await checkDesignArtifacts(project, requested, screenshot, DESIGN_LOOK.exec(text)?.[1], [...authors]);
			return artifact !== null || screenshot === null ? fail(artifact ?? "missing screenshot digest") :
				{ ok: true, sha: requested, screenshot };
		}
		return fail("no independent design VERIFIED comment on the requested export");
	} catch {
		return fail("cannot read the native design review or its build evidence");
	}
}

/** `preflight close --design-only`: read-only exact-export receipts and the native design verification record. */
export async function designOnlyClosePreflight(request: ParsedCommand, repo: string, act?: string): Promise<CliResult> {
	const refuse = (code: string, message: string, remediation: string): CliResult =>
		({ code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" });
	if (act !== undefined && (act !== "close" || !request.flags.has("--design-only"))) {
		return refuse("INVALID_FLAG", "--design-only and --reason are only for preflight close.", "Use omp-kit preflight close BEAD --design-only --reason TEXT.");
	}
	const reason = request.flags.get("--reason");
	const sha = typeof reason === "string" ? DESIGN_EXPORT.exec(reason)?.[1] : undefined;
	if (!sha) return refuse("DESIGNGATE1", "UI close needs an explicit export SHA in the transition comment or close reason.", "Cite `export <sha>` after running frontend check on that build.");
	const verdict = await checkTrackerDesignClose(process.env.OMP_KIT_DESIGN_PROJECT || repo, request.argument ?? "", { cwd: repo, env: process.env }, sha);
	return verdict.ok ? { code: 0, data: { overall: "PASS", export: verdict.sha, screenshot: verdict.screenshot } } :
		refuse("DESIGNGATE1", verdict.reason, "Run frontend check for all looks at the exact export and record an independent design review with its screenshot digest.");
}

/**
 * Run the checker once per selected look and seal a receipt for each passing
 * look. The evidence file the checker writes is a temporary sealed record; only
 * a passing run is promoted into the receipt the close gate reads.
 */
export async function checkFrontendLooks(args: {
	cwd: string;
	flags: ReadonlyMap<string, string | true>;
	options: { cwd: string; reference: string; run: FrontendRun; out: (text: string) => void; err: (text: string) => void };
	check: (flags: Map<string, string | true>, options: { cwd: string; reference: string; run: FrontendRun; out: (text: string) => void; err: (text: string) => void }) => Promise<number>;
}): Promise<{ status: number; receipts: string[] } | { refusal: string }> {
	const selection = selectLooks(args.cwd, args.flags);
	if ("refusal" in selection) return selection;
	const explicit = args.flags.has("--evidence") || args.flags.has("--write-evidence");
	const receipts: string[] = [];
	let status = 0;
	const scratch = explicit ? null : ownedTmp("frontend-receipt", { bead: "ompkit-5mxxv" });
	try {
		for (const [index, file] of selection.files.entries()) {
			const one = new Map(args.flags);
			one.delete("--look");
			one.delete("--all");
			one.set("--in", file);
			const fileDir = dirname(resolve(args.cwd, file));
			if (selection.files.length > 1 && args.flags.has("--require-approval") && !args.flags.has("--approval")) {
				one.set("--approval", relative(args.cwd, join(fileDir, file === FRONTEND_CRITERIA ? "frontend.approval.json" : lookOf(file) + ".frontend.approval.json")));
			}
			const prefix = selection.files.length > 1 ? file + ": " : "";
			const sealedPath = scratch === null ? null : join(scratch.path, "evidence-" + index + ".json");
			if (sealedPath !== null) one.set("--write-evidence", sealedPath);
			let rc: number;
			try {
				rc = await args.check(one, {
					...args.options,
					out: text => args.options.out(prefix + text),
					err: text => args.options.err(prefix + text),
				});
			} catch (error) {
				args.options.err(prefix + (error instanceof Error ? error.message : String(error)));
				rc = 1;
			}
			if (rc !== 0) { status = 1; continue; }
			if (sealedPath === null) continue;
			let sealed: unknown = null;
			try { sealed = JSON.parse(readFileSync(sealedPath, "utf8")); } catch { sealed = null; }
			const approval = one.get("--approval");
			const sealedReceipt = await sealFrontendReceipt({
				cwd: args.cwd, decisionsPath: resolve(args.cwd, file), evidence: sealed, run: args.options.run,
				...(typeof approval === "string" ? { approvalFile: resolve(args.cwd, approval) } : {}),
			});
			if ("refusal" in sealedReceipt) {
				args.options.err(prefix + "receipt refused: " + sealedReceipt.refusal);
				status = 1;
				continue;
			}
			const path = join(fileDir, receiptName(basename(file)));
			try {
				writeFrontendReceipt(path, sealedReceipt);
			} catch {
				args.options.err(prefix + "cannot write " + path);
				status = 1;
				continue;
			}
			receipts.push(path);
		}
	} finally {
		scratch?.cleanup();
	}
	return { status, receipts };
}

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
 * Nothing here trusts a stored exit code: the sealed results come from the
 * checker run itself (check.mjs --write-evidence) in the same invocation.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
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
	approver?: string;
}

export type FrontendScreenshots = Map<string, Set<string>>;

function sha256Hex(bytes: Uint8Array): string {
	return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

/** Look name for a decisions file name: `"<default>"` for the plain file, else the look. */
export function lookOf(fileName: string): string {
	return fileName === FRONTEND_CRITERIA ? "<default>" : fileName.slice(0, -FRONTEND_CRITERIA.length - 1);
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

/**
 * The clean commit the tree sits on, or null. A caller's claimed sha is not
 * provenance: only a real worktree at HEAD qualifies, and untracked check
 * output is the sole tolerated working-tree entry.
 */
export async function cleanCommit(cwd: string, run: FrontendRun, requested: string | null = null): Promise<string | null> {
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
		!name.startsWith("GIT_") || name === "GIT_CEILING_DIRECTORIES")) as Record<string, string>;
	const git = async (args: string[]): Promise<string | null> => {
		const result = await run(["git", "--no-optional-locks", ...args], { cwd, env, deadline_s: 3, max_output_bytes: MAX_RECEIPT_BYTES });
		return result.rc === 0 && !result.killed && !result.timed_out && !result.truncated && !result.total_truncated
			? Buffer.from(result.stdout).toString("utf8") : null;
	};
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

function isComplete(results: unknown, approver: string | null): boolean {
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
			if (row.status !== "NEEDS_JUDGE" || approver === null) return false;
		} else return false;
	}
	return true;
}

/**
 * Re-read every look's receipt and its current inputs. No project verifier runs
 * here: a close or an assistant-message hook reads bytes only.
 */
export async function readPassingFrontend(cwd: string, run: FrontendRun, exportSha: string | null = null): Promise<{ screenshots: FrontendScreenshots } | { refusal: string }> {
	const commit = await cleanCommit(cwd, run, exportSha);
	if (!commit || (exportSha !== null && !commit.startsWith(exportSha))) {
		return { refusal: "source tree is not clean at the recorded export commit" };
	}
	try {
		const looks = foundLooks(cwd);
		if (looks.length === 0) return { refusal: "no frontend decisions files found in " + cwd };
		const project = realpathSync(cwd);
		const screenshots: FrontendScreenshots = new Map();
		for (const name of looks) {
			const criteriaPath = join(cwd, name), receiptPath = join(cwd, receiptName(name));
			if (!existsSync(receiptPath)) return { refusal: "missing passing frontend receipt for " + name };
			const inputs = [lstatSync(criteriaPath), lstatSync(receiptPath)];
			if (inputs.some(info => !info.isFile() || info.size > MAX_RECEIPT_BYTES)) {
				return { refusal: "non-regular or oversized decisions or receipt for " + name };
			}
			const bytes = readFileSync(criteriaPath);
			const doc = JSON.parse(bytes.toString("utf8")) as { buildDir?: unknown };
			const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as Partial<FrontendReceipt>;
			const approver = typeof receipt.approver === "string" && receipt.approver.trim() !== "" ? receipt.approver : null;
			if (receipt.version !== 1 || receipt.check !== CHECK_ID || receipt.overall !== "VERIFIED" ||
				receipt.decisionsFile !== name || receipt.look !== lookOf(name) || receipt.projectDir !== project ||
				receipt.sourceCommit !== commit || receipt.criteriaDigest !== sha256Hex(bytes) ||
				typeof doc.buildDir !== "string" || receipt.buildDir !== doc.buildDir ||
				!isComplete(receipt.results, approver)) {
				return { refusal: "no passing exact-export receipt for " + name };
			}
			const build = resolve(cwd, doc.buildDir);
			const inside = relative(project, realpathSync(build));
			if (!inside || inside === ".." || inside.startsWith("../") || inside.startsWith("..\\")) {
				return { refusal: "unbound build directory for " + name };
			}
			const current = digestBuildDir(build, true);
			if ("error" in current || current.digest !== receipt.buildDigest || current.files !== receipt.buildFiles ||
				!Array.isArray(receipt.screenshotDigests) ||
				JSON.stringify(current.screenshots) !== JSON.stringify(receipt.screenshotDigests)) {
				return { refusal: "stale or unreadable build for " + name };
			}
			screenshots.set(lookOf(name), new Set(current.screenshots));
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
	cwd: string; decisionsPath: string; evidence: unknown; run: FrontendRun; approver?: string;
}): Promise<FrontendReceipt | { refusal: string }> {
	const { cwd, decisionsPath, evidence, run, approver } = args;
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
	const approverName = approver !== undefined && approver.trim() !== "" ? approver.trim() : null;
	if (!isComplete(sealed.results, approverName)) return { refusal: "the sealed evidence is not a complete passing run" };
	if (typeof doc.buildDir !== "string" || doc.buildDir === "") return { refusal: "the decisions file names no build directory" };
	const current = digestBuildDir(resolve(projectDir, doc.buildDir), true);
	if ("error" in current) return { refusal: "build: " + current.error };
	if (current.digest !== sealed.buildDigest || current.files !== sealed.buildFiles) {
		return { refusal: "the build changed between the check and the receipt" };
	}
	const sourceCommit = await cleanCommit(projectDir, run);
	return {
		version: 1, check: CHECK_ID, overall: "VERIFIED", look: lookOf(name.split("/").at(-1) ?? name),
		decisionsFile: name.split("/").at(-1) ?? name, projectDir, sourceCommit,
		buildDir: doc.buildDir, buildDigest: current.digest, buildFiles: current.files,
		screenshotDigests: current.screenshots, criteriaDigest,
		createdAt: new Date().toISOString(), results: sealed.results as Record<string, unknown>,
		...(approverName === null ? {} : { approver: approverName }),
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
export async function checkDesignArtifacts(cwd: string, sha: string, screenshot: string | null, look?: string): Promise<string | null> {
	const checked = await readPassingFrontend(cwd, run, sha);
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
			const artifact = await checkDesignArtifacts(project, requested, screenshot, DESIGN_LOOK.exec(text)?.[1]);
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

function approverOf(path: string): string | null {
	try {
		const record = JSON.parse(readFileSync(path, "utf8")) as { approver?: unknown };
		return typeof record.approver === "string" && record.approver.trim() !== "" ? record.approver.trim() : null;
	} catch {
		return null;
	}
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
			if (selection.files.length > 1 && args.flags.has("--require-approval") && !args.flags.has("--approval")) {
				one.set("--approval", file === FRONTEND_CRITERIA ? "frontend.approval.json" : lookOf(file) + ".frontend.approval.json");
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
			const approver = typeof approval === "string" ? approverOf(resolve(args.cwd, approval)) : null;
			const sealedReceipt = await sealFrontendReceipt({
				cwd: args.cwd, decisionsPath: resolve(args.cwd, file), evidence: sealed, run: args.options.run,
				...(approver === null ? {} : { approver }),
			});
			if ("refusal" in sealedReceipt) {
				args.options.err(prefix + "receipt refused: " + sealedReceipt.refusal);
				status = 1;
				continue;
			}
			const path = join(args.cwd, receiptName(file));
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

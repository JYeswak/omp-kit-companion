import { execFile } from "node:child_process";
import type { ExecFileException } from "node:child_process";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { promisify } from "node:util";
import { open, realpath, lstat, readlink } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { commandFromEvent } from "./git.ts";
import { resolveFilesystemWriteTarget } from "./scratch.ts";
import type { FleetGuardBlock, FleetGuardContext, FleetGuardEvent } from "./scratch.ts";
import { pathToFileURL } from "node:url";
import { resolveOmpIdentity } from "../paths.ts";
import { loadFactor } from "../kitlib/load.ts";
import { literalRepoRedirects } from "../repo-writer.ts";
import { parseOwnerFile } from "../scratch.ts";

const LIMIT = 1_048_576;
const INDEX_LIMIT = 8 * LIMIT;
const GIT_OBJECT_ID = /^[0-9a-f]{40,64}$/;
// CFSCOPY1: a tracked-source copy is the one refusal whose next step is not "move it home": the agent wanted an
// isolated copy of the repo to change, so the refusal names the tool that gives one (CFS hit it ~60 times a day).
const SEPARATE_CHECKOUT = " To change tracked source in isolation, edit it in a separate checkout of the repository (run `ovnfs new` from the repo, then edit the returned checkout), not a copy under scratch.";
const refuse = (detail: string): FleetGuardBlock => ({ block: true,
	reason: `fleet-guard scratch-is-not-a-home: ${detail}. Keep canonical source, reusable scripts, prompts and packets in their repository home; scratch is for disposable synthetic inputs.${detail.startsWith("tracked-source-copy") ? SEPARATE_CHECKOUT : " For durable work, run `ovnfs new` from its owning repository and edit the returned checkout outside scratch."}` });
const inside = (root: string, path: string): boolean => path === root || path.startsWith(`${root}/`);

/** One-line admission notice for an owned-scratch path whose written bytes cannot be read. */
function unreadableScratchNotice(scratch: string, physical: string): string {
	return `fleet-guard scratch-is-not-a-home: admitted a scratch edit with no readable written bytes for ${relative(scratch, physical).replaceAll("\n", " ")}; nothing durable was judged.`;
}

/** Missing live facts block the write, but do not establish a policy match. */
export type DurabilityBlock = FleetGuardBlock & (
	{ status: "UNKNOWN"; read: string } | { status?: never; read?: never }
);

class UnknownReadError extends Error {
	constructor(readonly read: string, cause: unknown, detail = cause instanceof Error ? cause.message : String(cause)) {
		super(detail, { cause });
	}
}

/** GUARDGITLOAD1: only git's own clean not-a-repository report means the prefix
 * is not a repo. A failure (non-zero exit with other stderr), a hang (killed,
 * signaled) or a truncated flood stays UNKNOWN via the rethrow. The comparison
 * is a prefix match on git's canonical first line, never a pattern, so a
 * planted message that merely mentions a repository never counts as clean. */
function isCleanNotARepo(error: unknown): boolean {
	if (!(error instanceof UnknownReadError)) return false;
	const cause = error.cause;
	if (!cause || typeof cause !== "object") return false;
	if (!("code" in cause) || !("stderr" in cause)) return false;
	const killed = "killed" in cause ? cause.killed : undefined;
	const signal = "signal" in cause ? cause.signal : undefined;
	if (killed === true || (signal !== null && signal !== undefined)) return false;
	if (cause.code !== 128) return false;
	const stderr = typeof cause.stderr === "string" ? cause.stderr : "";
	const first = stderr.split("\n", 1)[0] ?? "";
	return first.startsWith("fatal: not a git repository (or any of the parent directories)");
}

async function readBounded(path: string, limit = LIMIT): Promise<string> {
	const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.size > limit) throw new Error("file facts exceed admission limit");
		const bytes = Buffer.alloc(stat.size + 1);
		const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
		if (bytesRead > limit || bytesRead !== stat.size) throw new Error("file facts exceed admission limit or changed during read");
		return bytes.subarray(0, bytesRead).toString("utf8");
	} finally { await file.close(); }
}

const GIT_BASE_DEADLINE_MS = 2_000;

/** One git read's bound (GUARDGITLOAD1): 2 s at quiet load, scaled by the shared
 * host-load factor exactly as land.ts scales its `am` bound, so a read that answers
 * inside the scaled bound is judged instead of UNKNOWN. A read that never answers
 * still throws UnknownReadError naming the read, killed and signal. */
export function gitDeadlineMs(): number {
	return Math.ceil(GIT_BASE_DEADLINE_MS * loadFactor());
}

// No inherited Git redirection, lazy-fetch, pager, credential or network operations.
async function git(repo: string, args: string[], input?: string, retryFirstExec = false): Promise<string> {
	const env = { ...process.env };
	for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
	Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" });
	const end = args.indexOf("--");
	const read = `git ${(end < 0 ? args : args.slice(0, end)).join(" ")}`;
	for (let attempt = 0; ; attempt++) {
		const started = performance.now();
		const deadlineMs = gitDeadlineMs();
		let stdinFailed = false;
		const running = promisify(execFile)("git", ["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args],
			{ env, timeout: deadlineMs, maxBuffer: INDEX_LIMIT, encoding: "utf8" });
		running.child.stdin?.on("error", () => { stdinFailed = true; running.child.kill(); });
		running.child.stdin?.end(input);
		try { return (await running).stdout; }
		catch (cause) {
			const error = cause as ExecFileException & { stderr?: string };
			// GUARDGITLOAD1: fresh executable startup measured 340/478/490 ms p50/p95/max
			// at load 16-17; GUARDDIAG1 also captured SIGTERM at 2004 ms. The per-read
			// bound above already scales with host load; retry only the admission's
			// first read once. A persistent hang still refuses after two scaled
			// attempts; all later reads get one.
			if (retryFirstExec && attempt === 0 && !stdinFailed && error.killed === true
				&& error.signal === "SIGTERM" && error.code === null && performance.now() - started >= deadlineMs) continue;
			// Keep the original error as cause; like git.ts firstLine(), bound stderr to 200 characters.
			const stderr = (error.stderr ?? "").slice(0, 200).split("\n", 1)[0] ?? "";
			throw new UnknownReadError(read, error, `git exec failed: killed=${error.killed ?? "UNKNOWN"}`
				+ ` signal=${error.signal === undefined ? "UNKNOWN" : error.signal}`
				+ ` code=${error.code === undefined ? "UNKNOWN" : error.code} stderr=${JSON.stringify(stderr)}`);
		}
	}
}

// SCRATCHOWNERFORM1 (ompkit-ma3sn): the bound is the work this comparison may do, not the repository's size. Real
// overload (an index past WORKING_COPY_ENTRY_LIMIT, or lstat time past the budget) still refuses, fail closed.
const WORKING_COPY_ENTRY_LIMIT = 200_000;
const WORKING_COPY_STAT_BUDGET_MS = 1_500;
const STAT_BATCH = 64;
const HASH_BATCH = 256;

async function workingCopyMatches(repo: string, content: string, hash: string): Promise<boolean> {
	const tracked = (await git(repo, ["ls-files", "-z"])).split("\0").filter(Boolean);
	if (tracked.length > WORKING_COPY_ENTRY_LIMIT) throw new Error("materialized source facts exceed admission limit");
	const size = Buffer.byteLength(content);
	const entries = tracked.filter(candidate => !inside("var/agent-tmp", candidate));
	const deadline = Date.now() + WORKING_COPY_STAT_BUDGET_MS;
	const candidates: string[] = [];
	for (let start = 0; start < entries.length; start += STAT_BATCH) {
		if (Date.now() > deadline) throw new UnknownReadError("materialized canonical source lstat", new Error("materialized source facts exceed admission time budget"));
		const facts = await Promise.all(entries.slice(start, start + STAT_BATCH).map(async candidate => {
			const path = join(repo, candidate);
			if (!inside(repo, path)) throw new Error("materialized source path escapes its repository");
			try { return { candidate, path, stat: await lstat(path) }; }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
				throw new UnknownReadError("materialized canonical source lstat", error);
			}
		}));
		for (const fact of facts) {
			if (!fact) continue;
			if (fact.stat.isSymbolicLink()) {
				if (await readlink(fact.path) === content) return true;
			} else if (fact.stat.isFile() && fact.stat.size === size) candidates.push(fact.candidate);
		}
	}
	for (let start = 0; start < candidates.length; start += HASH_BATCH) {
		const batch = candidates.slice(start, start + HASH_BATCH);
		const hashes = (await git(repo, ["hash-object", "--no-filters", "--", ...batch])).trimEnd().split("\n");
		if (hashes.length !== batch.length || hashes.some(value => !GIT_OBJECT_ID.test(value)))
			throw new Error("materialized source blob identities are unavailable");
		if (hashes.includes(hash)) return true;
	}
	return false;
}


export interface Target { path: string; content?: string; replacement?: { old: string; next: string; all: boolean }; added?: string; movedFrom?: string }
/** Every filesystem target a write/edit payload names, through OMP's native edit inspection for patch payloads. */
export async function targets(event: FleetGuardEvent): Promise<Target[]> {
	const input = event.input;
	if (input && typeof input === "object") {
		const record = input as Record<string, unknown>;
		const path = record.path ?? record.file ?? record.file_path;
		if (typeof path === "string") {
			if (event.toolName === "write") return [{ path, content: typeof record.content === "string" ? record.content : undefined }];
			// The current omp replace schema names its strings old_string/new_string (older seats sent oldText/newText).
			const oldText = record.oldText ?? record.old_string;
			const newText = record.newText ?? record.new_string;
			if (typeof oldText === "string" && typeof newText === "string")
				return [{ path, replacement: { old: oldText, next: newText, all: record.replace_all === true } }];
			// OMP patch-mode edits carry unified diffs: judge the lines they add.
			if (Array.isArray(record.edits)) {
				const targets: Target[] = [];
				const added = addedFromDiffs(record.edits);
				if (added !== undefined) targets.push({ path, added });
				// A patch-mode rename writes the move source's bytes to its destination,
				// so each destination is its own target carrying its source.
				for (const edit of record.edits) {
					const rename = (edit as { rename?: unknown } | null | undefined)?.rename;
					if (typeof rename === "string" && rename !== "") targets.push({ path: rename, movedFrom: path });
				}
				if (targets.length > 0) return targets;
			}
			return [{ path }];
		}
		const patch = record.patch ?? record.input ?? record._input;
		if (typeof patch === "string") return patchTargets(patch);
		if (Array.isArray(record.paths)) return record.paths.filter((path): path is string => typeof path === "string").map(path => ({ path }));
	}
	if (typeof input === "string") return patchTargets(input);
	return [];
}

// Use the same native target inspection as OMP's approval boundary; in particular,
// move destinations are writes even when their source section is outside scratch.
async function patchTargets(patch: string): Promise<Target[]> {
	if (Buffer.byteLength(patch) > LIMIT) throw new Error("edit payload exceeds admission limit");
	const nativeRoot = resolveOmpIdentity().nativeRoot;
	if (!nativeRoot) throw new Error("native edit target inspection is unavailable");
	// The owning OMP installation selects this module at runtime; it is not a kit dependency.
	const native = await import(pathToFileURL(join(nativeRoot, "native", "index.js")).href);
	if (typeof native.editInspect !== "function") throw new Error("native edit target inspection is unavailable");
	// SLOPPYEDIT1: omp 19.5.1's default edit mode is `sloppy` (`@@:open`/`@@:find`/`@@:rep`), which the older
	// modes report as zero paths. A native older than the mode rejects it by name; only that refusal falls
	// through. Any other failure still refuses rather than guessing the payload's targets.
	for (const mode of SLOPPY_MODE_FIRST) {
		let inspection: { paths: unknown; fileOps: unknown };
		try {
			inspection = native.editInspect(mode, JSON.stringify({ input: patch }));
		} catch (error) {
			if (mode === "sloppy" && error instanceof Error && error.message.includes("Unknown edit mode")) continue;
			throw error;
		}
		if (!Array.isArray(inspection.paths) || !Array.isArray(inspection.fileOps))
			throw new Error("native edit target inspection is incomplete");
		const paths = [...inspection.paths];
		for (const operation of inspection.fileOps) if (operation.kind === "move") paths.push(operation.to);
		if (paths.length === 0) continue;
		if (paths.some(target => typeof target !== "string" || !target)) throw new Error("native edit targets are unavailable");
		return [...new Set<string>(paths)].map(path => ({ path }));
	}
	throw new Error("native edit targets are unavailable");
}

const SLOPPY_MODE_FIRST = ["sloppy", "hashline", "apply_patch"] as const;

/** OMP's own dialect recognizer: only the first section selects the dialect, so a later marker is literal source. */
function sloppyDialect(patch: string): boolean {
	const first = (patch.replace(/^(?:[ \t]*\r?\n)*/, "").split("\n", 1)[0] ?? "").replace(/\r$/, "");
	return first === "@@:begin" || first.startsWith("@@:open ");
}

/** Added lines of a `sloppy` input (`@@:open` sections of `@@:find`/`@@:rep`, `@@:repn`,
 * `@@:before` and `@@:after` bodies), or undefined when no operation adds rows. Follows omp's own
 * recognizer (`patchInputDialect` in @oh-my-pi/pi-utils/edit-input-paths): only the first section
 * selects the dialect, headers are unescaped column-zero lines, and a body row `\@@:` is literal. */
export function addedFromSloppy(patch: string, cwd: string, candidates: readonly string[]): string | undefined {
	if (!sloppyDialect(patch)) return undefined;
	const lines = patch.replace(/^(?:[ \t]*\r?\n)*/, "").split("\n");
	// A payload ending in a body row ends in one newline; splitting that leaves a phantom empty row.
	if (lines[lines.length - 1] === "") lines.pop();
	const sections: Array<{ raw: string; rows: string[] }> = [];
	let current: string[] | undefined;
	let adding = false;
	for (const line of lines) {
		if (line === "@@:end") { current = undefined; break; }
		if (line.startsWith("@@:open ")) {
			const raw = line.slice(8).trim();
			current = []; sections.push({ raw, rows: current }); adding = false;
		} else if (line === "@@:rep" || line === "@@:repn" || line === "@@:before" || line === "@@:after") {
			adding = true;
		} else if (line.startsWith("@@:")) {
			// `@@:find` heads old rows; `@@:begin`/`@@:end` delimit the payload. Only four headers add rows.
			adding = false;
		} else if (adding && current !== undefined) {
			current.push(line.startsWith("\\@@:") ? line.slice(1) : line);
		}
	}
	const ops = sections.flatMap(section => {
		let resolved: string;
		try { resolved = resolve(cwd, section.raw); } catch { return []; }
		return candidates.includes(resolved) ? [section] : [];
	}).filter(section => section.rows.length > 0);
	// One payload adds rows to one file at a time: a second section's rows are not
	// bytes the first section's target receives.
	if (ops.length !== 1) return undefined;
	return `${ops[0]!.rows.join("\n")}\n`;
}

/** Added lines of unified diffs in an omp patch-mode `edits` array, or undefined when
 * the edits add nothing (a pure removal writes no durable bytes to the path). */
function addedFromDiffs(edits: unknown[]): string | undefined {
	const rows: string[] = [];
	for (const edit of edits) {
		const diff = (edit as { diff?: unknown } | null | undefined)?.diff;
		if (typeof diff !== "string") continue;
		for (const line of diff.split("\n")) {
			if (line.startsWith("+") && !line.startsWith("+++")) rows.push(line.slice(1));
		}
	}
	return rows.length > 0 ? `${rows.join("\n")}\n` : undefined;
}

// EDITPAYLOAD1: omp's current edit payload is one hashline `input` string (`[PATH#TAG]`
// headers, `PUT`/`CUT` ops, `+` body rows; see the installed omp edit schemas). A section's
// `+` rows are its readable added lines even when the engine simulation below yields no
// bytes for the path; a section with none (delete, move source) writes nothing durable.
// Tags are engine-hex like the reader shows (HASHLINE_FILE_TAG_RE in omp's tool-event-input).
const HASHLINE_HEADER = /^\[([^[\]]+)#([0-9A-Fa-f]{4})\]$/;
export function addedFromHashline(patch: string, cwd: string, candidates: readonly string[]): string | undefined {
	if (!patch.startsWith("*** Begin Patch")) return undefined;
	const sections: Array<{ raw: string; rows: string[] }> = [];
	let current: string[] | undefined;
	for (const line of patch.split("\n")) {
		const header = HASHLINE_HEADER.exec(line);
		if (header) { current = []; sections.push({ raw: header[1]!, rows: current }); continue; }
		if (line === "*** End Patch" || line === "*** Begin Patch") { current = undefined; continue; }
		// Body rows start with `+` and are otherwise verbatim; op lines (`PUT`/`CUT`/`MV`/`REM`,
		// including the `PUT N*:` / `PUT >N*:` block forms and `@name` pastes) never do.
		if (current !== undefined && line.startsWith("+")) current.push(line.slice(1));
	}
	const matched: string[] = [];
	for (const { raw, rows } of sections) {
		if (rows.length === 0) continue;
		let resolved: string;
		try { resolved = resolve(cwd, raw); } catch { continue; }
		// Several spellings can name one file (relative and absolute headers side by side);
		// every matching section's rows are added lines of that file.
		if (candidates.includes(resolved)) matched.push(...rows);
	}
	// The trailing newline is fallback-only: exact simulated bytes win whenever they exist,
	// and this approximation only feeds the judgment when they do not.
	return matched.length > 0 ? `${matched.join("\n")}\n` : undefined;
}

/** The patch text of an edit payload, when it is one (string or input/patch field). */
function patchText(event: FleetGuardEvent): string | undefined {
	const input = event.input;
	if (typeof input === "string") return input;
	if (!input || typeof input !== "object") return undefined;
	const record = input as Record<string, unknown>;
	if (typeof (record.path ?? record.file ?? record.file_path) === "string") return undefined;
	const patch = record.patch ?? record.input ?? record._input;
	return typeof patch === "string" ? patch : undefined;
}

/**
 * PAYLOADSIM1: final bytes of every file a hashline patch writes, computed by OMP's own edit engine
 * (native EditSession) against the files' current bytes, in memory: the host writer only records the
 * requested content and never touches disk. A patch the engine rejects (stale tag, bad anchor) writes
 * nothing, so `rejected` is set and the caller lets the real tool report its own error (EDITREJECT1:
 * CFS seats got 79 "content cannot be established" refusals in 24 h on 2026-11-10 instead of the
 * engine's stale-tag message, and retried blind).
 */
async function simulatedContents(patch: string, cwd: string, paths: readonly string[], mode: "hashline" | "sloppy"): Promise<{ contents: Map<string, string>; rejected: boolean }> {
	const contents = new Map<string, string>();
	const unavailable = { contents, rejected: false };
	const nativeRoot = resolveOmpIdentity().nativeRoot;
	if (!nativeRoot) return unavailable;
	// Runtime-selected like patchTargets: the owning OMP installation provides this module.
	const native = await import(pathToFileURL(join(nativeRoot, "native", "index.js")).href);
	if (typeof native.EditStore !== "function" || typeof native.EditSession !== "function") return unavailable;
	const store = new native.EditStore();
	for (const path of paths) store.recordSnapshotFile(resolve(cwd, path));
	const session = new native.EditSession(store, { cwd, mode, allowFuzzy: false, fuzzyThreshold: 1,
		enforceSeenLines: false, maxColumns: 0, blockAutoGenerated: false, planActive: false, urlSchemes: [],
		urlAliasSchemes: [], planWritableRoots: [], homeDir: cwd, rawInput: true }, null, null);
	try {
		session.setArgsJson(patch);
		session.finish();
		const requested: { path: string; moveTo?: string; content?: string }[] = [];
		const outcome = await session.apply({ lspFlush: false }, async (_error: Error | null, request: { path: string; moveTo?: string; content?: string }) => {
			requested.push(request);
			return { written: request.content ?? "" };
		});
		if (outcome.isError) return { contents, rejected: true };
		for (const request of requested) if (typeof request.content === "string") contents.set(request.moveTo ?? request.path, request.content);
	} finally { session.close(); }
	return { contents, rejected: false };
}

/** Physical path of a possibly-missing target: the nearest existing ancestor's realpath plus the missing tail. */
export async function physicalTarget(path: string): Promise<string> {
	const tail: string[] = [];
	let current = path;
	for (let depth = 0; depth < 128; depth++) {
		try { return join(await realpath(current), ...tail.reverse()); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			if (dirname(current) === current) throw error;
			tail.push(basename(current)); current = dirname(current);
		}
	}
	throw new Error("path depth exceeds admission limit");
}

/** Parseable prefix of the one warning a bash redirection can raise here (REPOWRITER1); the extension routes on it. */
export const REPO_WRITER_WARNING_PREFIX = "fleet-guard REPOWRITER1:";
const REPO_WRITER_NAME_LIMIT = 64;
const REPO_WRITER_SHOWN = 5;

/** `git check-ignore` exits 1 when none of the paths is ignored: an answer, not a failed read. */
async function ignoredNames(repo: string, names: readonly string[]): Promise<Set<string>> {
	try {
		return new Set((await git(repo, ["check-ignore", "-z", "--stdin"], names.join("\0"))).split("\0").filter(Boolean));
	} catch (error) {
		const cause = error instanceof UnknownReadError ? error.cause : undefined;
		if (cause && typeof cause === "object" && "code" in cause && cause.code === 1
			&& !("killed" in cause && cause.killed === true)) return new Set();
		throw error;
	}
}

/**
 * REPOWRITER1: report-only. A bash command whose positively resolved output redirections create or truncate an
 * untracked, non-ignored file directly in the calling repository's root is a durable write that no hold covers.
 * Warn (never refuse, rewrite or write): disposable output belongs in owned scratch. No literal redirection, or
 * none in the calling cwd's ancestor chain, runs no Git. The index and ignore rules are read through the same
 * bounded local Git as the rest of this guard; a failed read warns UNKNOWN and still admits the call. The warning
 * names root filenames only, never the command.
 */
async function warnRepoRootRedirects(event: FleetGuardEvent, cwd: string, context: FleetGuardContext): Promise<void> {
	if (!context.warn) return;
	const command = commandFromEvent(event) ?? (typeof event.input === "string" ? event.input : undefined);
	if (!command) return;
	try {
		const redirects = literalRepoRedirects(command, cwd);
		if (redirects.length === 0) return;
		const physicalCwd = await realpath(cwd);
		// The repository root is an ancestor-or-self of the cwd, so a file in the root has its directory there too.
		const candidates = redirects.filter(path => { const parent = dirname(path); return inside(parent === "/" ? "" : parent, physicalCwd); });
		if (candidates.length === 0) return;
		let read = "calling repository";
		try {
			const root = await realpath((await git(cwd, ["rev-parse", "--show-toplevel"], undefined, true)).trimEnd());
			const names = [...new Set(candidates.filter(path => dirname(path) === root).map(path => basename(path)))]
				.filter(name => name !== ".git").slice(0, REPO_WRITER_NAME_LIMIT);
			if (names.length === 0) return;
			read = "Git index";
			const tracked = new Set((await git(root, ["ls-files", "-z", "--cached", "--", ...names.map(name => `:(literal)${name}`)])).split("\0").filter(Boolean));
			const unindexed = names.filter(name => !tracked.has(name));
			if (unindexed.length === 0) return;
			read = "Git ignore rules";
			const ignored = await ignoredNames(root, unindexed);
			const fresh = unindexed.filter(name => !ignored.has(name));
			if (fresh.length === 0) return;
			const shown = fresh.slice(0, REPO_WRITER_SHOWN).map(name => JSON.stringify(name.slice(0, 80))).join(", ");
			context.warn(`${REPO_WRITER_WARNING_PREFIX} WARN ${fresh.length} untracked, non-ignored repository-root redirect target(s): ${shown}${fresh.length > REPO_WRITER_SHOWN ? ", ..." : ""}; admitted, nothing refused or changed. Disposable output belongs in owned scratch: run \`omp-kit scratch new --label <x> --json\` inside the repository.`);
		} catch (error) {
			if (isCleanNotARepo(error)) return;
			context.warn(`${REPO_WRITER_WARNING_PREFIX} UNKNOWN required read ${error instanceof UnknownReadError ? error.read : read} unavailable; root-file redirections were not judged and the call is admitted.`);
		}
	} catch { /* an unreadable cwd or an unparsable command leaves the call admitted and unjudged */ }
}

interface ScratchReadState { read: string }

type ScratchLocation =
	| { kind: "none" }
	| { kind: "block"; block: FleetGuardBlock }
	| { kind: "scratch"; repo: string; scratchRoot: string; beneath: string[]; physical: string };

/** SCRATCHOWNERREPO1: resolve a possibly-missing path to the scratch child it belongs to, and its owning repo. */
async function locateScratchTarget(path: string, cwd: string, state: ScratchReadState, includeRoot = false): Promise<ScratchLocation> {
	const scratchSuffix = `/${join("var", "agent-tmp")}`;
	const marker = `${scratchSuffix}/`;
	state.read = "scratch target realpath";
	const physical = await physicalTarget(path);
	const physicalRoot = includeRoot && (physical === scratchSuffix || physical.endsWith(scratchSuffix));
	const lexicalScratch = path.includes(marker) || (includeRoot && (path === scratchSuffix || path.endsWith(scratchSuffix)));
	if (!physical.includes(marker) && !physicalRoot && !lexicalScratch) return { kind: "none" };
	const refuseAt = (detail: string): FleetGuardBlock => refuse(`${detail} for ${physical}`);
	// The caller's own directory filters here without a Git read: a target
	// inside it but outside its scratch root is judged now — a lexical
	// scratch claim that resolved elsewhere is an escape, anything else
	// is not scratch. No read means no extra Git execution that could
	// heal a changed live read (ADMITFLAKE1) or break the first-exec
	// attempt bound (GUARDGITLOAD1).
	state.read = "calling repository realpath";
	const pseudoCaller = await realpath(cwd);
	const pseudoScratchRoot = join(pseudoCaller, "var", "agent-tmp");
	if (inside(pseudoCaller, physical) && !inside(pseudoScratchRoot, physical)) {
		if (lexicalScratch && (!inside(pseudoCaller, path) || inside(pseudoScratchRoot, path)))
			return { kind: "block", block: refuseAt("scratch path escapes its owning repository's scratch root") };
		return { kind: "none" };
	}
	// SCRATCHOWNERREPO1: the hazard is about the scratch's owning repo (the
	// directory above /var/agent-tmp/), not the caller's cwd. Resolve the
	// owning repo from the physical path's prefix before its last scratch
	// marker segment, verified with git rev-parse --show-toplevel. Only a
	// clean not-a-repository report, or a toplevel that differs from the
	// prefix, means not-a-repo; every other read failure stays UNKNOWN.
	const scratchString = physical.includes(marker) || physicalRoot ? physical : path;
	const ownerPrefix = physicalRoot
		? physical.slice(0, -scratchSuffix.length) || "/"
		: scratchString.slice(0, scratchString.lastIndexOf(marker));
	state.read = "scratch owning repository";
	const ownerPrefixReal = ownerPrefix === "" ? "/" : await realpath(ownerPrefix);
	let repo: string;
	let changedRoot = false;
	try {
		const toplevel = (await git(ownerPrefix || "/", ["rev-parse", "--show-toplevel"], undefined, true)).trimEnd();
		repo = await realpath(toplevel);
		if (repo !== ownerPrefixReal) {
			if (inside(repo, ownerPrefixReal)) return { kind: "block", block: refuseAt("scratch path is not under a repository") };
			// A successful read that is not even an ancestor of the
			// prefix is a changed live read, not a repository fact
			// (ADMITFLAKE1): keep the old verdict shape below with no
			// further Git execution that could heal it.
			changedRoot = true;
		}
	} catch (error) {
		if (isCleanNotARepo(error)) return { kind: "block", block: refuseAt("scratch path is not under a repository") };
		throw error;
	}
	const scratchRoot = join(repo, "var", "agent-tmp");
	if (!inside(scratchRoot, physical)) {
		if (!changedRoot) {
			// Outside the owning scratch root the native caller's repository
			// decides, exactly as before: a failed or hanging read stays
			// UNKNOWN (GUARDGITLOAD1); a lexical escape refuses, anything
			// else is not scratch; a foreign path does not belong to the
			// calling repository.
			state.read = "calling repository realpath";
			const callerRepo = await realpath((await git(cwd, ["rev-parse", "--show-toplevel"], undefined, true)).trimEnd());
			const callerScratchRoot = join(callerRepo, "var", "agent-tmp");
			if (inside(callerRepo, physical) && !inside(callerScratchRoot, physical)) {
				if (lexicalScratch && (!inside(callerRepo, path) || inside(callerScratchRoot, path)))
					return { kind: "block", block: refuseAt("scratch path escapes its owning repository's scratch root") };
				return { kind: "none" };
			}
		}
		return { kind: "block", block: refuseAt("scratch path does not belong to the calling repository") };
	}
	// Inside the owning scratch root the owning read above already
	// verified this root: judging below issues no second Git execution.
	return { kind: "scratch", repo, scratchRoot, beneath: relative(scratchRoot, physical).split("/"), physical };
}

/** SCRATCHNEW1: validate the first scratch child's .owner (exists, not a symlink, valid, names this repo). */
async function validateScratchOwner(repo: string, scratchRoot: string, physical: string, beneath: readonly string[], state: ScratchReadState, label?: string): Promise<FleetGuardBlock | undefined> {
	const refuseAt = (detail: string): FleetGuardBlock => refuse(`${detail} for ${physical}`);
	const child = label ?? beneath[0]!;
	const scratch = join(scratchRoot, beneath[0] ?? "");
	const ownerPath = join(scratch, ".owner");
	state.read = "scratch ownership metadata lstat";
	// SCRATCHNEW1: a missing .owner is not an unreadable fact, it is a dir nobody made with `scratch new`
	// (CFS: 14 UNKNOWN refusals in 3 h, each agent retrying the same hand-made dir). Name the command.
	const ownerStat = await lstat(ownerPath).catch(error => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	});
	if (ownerStat === null) return refuseAt(`var/agent-tmp/${child} was not created by \`omp-kit scratch new\` (it has no .owner). Run \`omp-kit scratch new --label ${child.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40)} --json\` in this repository and write under the dir it prints`);
	if (ownerStat.isSymbolicLink()) return refuseAt("scratch ownership metadata is a symlink");
	state.read = "scratch ownership metadata read";
	const owner = parseOwnerFile(await readBounded(ownerPath, 4096));
	if (owner === null) return refuseAt("scratch ownership metadata is invalid");
	state.read = "scratch owner repository realpath";
	const ownerRepo = await realpath(owner.repo).catch(error => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	});
	if (!Number.isInteger(owner.pid) || owner.pid < 1 || !Number.isFinite(Date.parse(owner.createdAt)) || ownerRepo !== repo)
		return refuseAt("scratch ownership metadata does not identify this repository");
	return undefined;
}

/** Raw scratch allocators (mkdir/mktemp/tar -C/unzip -d/cp/mv): each judged first child must carry an owned .owner.
 * With includeRoot, a directory operand equal to the scratch root itself is judged: template-less mktemp or
 * extraction there creates an ownerless child directly under the root. */
export async function checkScratchAllocatorTargets(paths: readonly string[], cwd: string, includeRoot = false): Promise<FleetGuardBlock | undefined> {
	const state: ScratchReadState = { read: "scratch allocator target" };
	try {
		for (const path of paths) {
			const located = await locateScratchTarget(path, cwd, state, includeRoot);
			if (located.kind === "none") continue;
			if (located.kind === "block") return located.block;
			if (located.beneath.length < 1 || located.beneath[0] === ".") continue;
			const rootTarget = located.beneath[0] === "";
			const refusal = await validateScratchOwner(located.repo, located.scratchRoot, located.physical, located.beneath, state, rootTarget ? "tmp" : undefined);
			if (refusal) return refusal;
		}
		return undefined;
	} catch (error) {
		const read = error instanceof UnknownReadError ? error.read : state.read;
		return refuse(`UNKNOWN required read ${read} unavailable (${error instanceof Error ? error.message : String(error)})`);
	}
}

/** Ordered after scratch.check; reads local filesystem/index facts, never trusts isTrackedPath overrides.
 * Exact indexed path/blob identity is mechanical evidence, not semantic intent detection.
 * No cache: an index-only transition must affect the very next admission.
 */
export async function check(event: FleetGuardEvent, context: FleetGuardContext): Promise<DurabilityBlock | undefined> {
	const cwd = context.cwd ?? (typeof event.cwd === "string" && event.cwd ? event.cwd : process.cwd());
	// Ownership metadata is written only by the native scratch lifecycle. Tool
	// payloads (including shell redirection, cp/mv, and in-place sed) must not
	// replace or adopt a live marker. Bash is never judged here: it is only
	// warned about untracked root files (REPOWRITER1), never refused.
	if (event.toolName === "bash") {
		await warnRepoRootRedirects(event, cwd, context);
		return undefined;
	}
	if (event.toolName !== "write" && event.toolName !== "edit") return undefined;
	const state: ScratchReadState = { read: "filesystem targets from tool payload" };
	try {
		const entries = await targets(event);
		if (entries.length === 0) return refuse("filesystem targets cannot be established from this payload variant");
		// SCRATCHVARIANT1: codex seats deliver an edit-shaped patch as a write event
		// (`input` hashline string, no `path`/`content` fields). patchText already
		// returns undefined for path-carrying inputs, so reading it for every tool
		// only opens the patch-carrying variant; ordinary writes are untouched.
		const patch = patchText(event);
		let simulated: { contents: Map<string, string>; rejected: boolean } | undefined;
		for (const entry of entries) {
			const path = resolveFilesystemWriteTarget(cwd, entry.path, context);
			if (path === undefined) continue;
			if (/^ssh:\/\//i.test(entry.path)) {
				if (path.includes("/var/agent-tmp/")) return refuse("remote scratch repository facts are unavailable");
				continue;
			}
			const located = await locateScratchTarget(path, cwd, state);
			if (located.kind === "none") continue;
			if (located.kind === "block") return located.block;
			const { repo, scratchRoot, beneath, physical } = located;
			const refuseAt = (detail: string): FleetGuardBlock => refuse(`${detail} for ${physical}`);
			if (beneath.length < 2) return refuseAt("scratch write has no owned session child");
			const scratch = join(scratchRoot, beneath[0]!);
			const ownerRefusal = await validateScratchOwner(repo, scratchRoot, physical, beneath, state);
			if (ownerRefusal) return ownerRefusal;
			const snapshot = await git(repo, ["ls-files", "--stage", "-z"]);
			const canonical = relative(scratch, physical);
			const blobs = new Set<string>();
			for (const row of snapshot.split("\0")) {
				if (!row) continue;
				const match = /^(\d{6}) ([0-9a-f]{40,64}) ([0-3])\t([\s\S]+)$/.exec(row);
				if (!match) return refuseAt("Git index facts are unsupported");
				if (inside("var/agent-tmp", match[4]!)) continue;
				if (match[4] === canonical || canonical.endsWith(`/${match[4]}`)) return refuseAt("tracked-source-copy path matches the canonical Git index");
				blobs.add(match[2]!);
			}
			let content = entry.content;
			if (content === undefined && !entry.replacement && patch !== undefined) {
				state.read = "edit result simulation";
				// The engine must read the payload in its own dialect: a hashline engine rejects every sloppy
				// payload, which would report the real tool's write as nothing.
				simulated ??= await simulatedContents(patch, cwd, entries.map(target => target.path), sloppyDialect(patch) ? "sloppy" : "hashline");
				// EDITREJECT1: the engine refuses this patch, so the real tool writes nothing; its own error names the fix.
				if (simulated.rejected) continue;
				content = simulated.contents.get(path) ?? simulated.contents.get(physical);
			}
			if (entry.replacement) {
				state.read = "scratch edit content read";
				const before = await readBounded(physical);
				const beforeHash = (await git(repo, ["hash-object", "--stdin", "--no-filters"], before)).trim();
				if (blobs.has(beforeHash)) return refuseAt("tracked-source-copy existing content matches the canonical Git index");
				const { old, next, all } = entry.replacement;
				if (!old || !before.includes(old) || (!all && before.indexOf(old) !== before.lastIndexOf(old))) return refuseAt("edit replacement facts are ambiguous");
				content = all ? before.split(old).join(next) : before.replace(old, () => next);
			}
			if (content === undefined) {
				// EDITPAYLOAD1: a hashline section's added rows (or a patch-mode diff's) are readable even
				// when the engine simulation yields no bytes for the path, so the durable-content judgment
				// below still runs on them. A path with no readable added lines (delete, move source) writes
				// nothing durable to that path; scratch is disposable, so an edit is admitted with a one-line
				// notice while content the guard can read is still judged below. A content-less write stays
				// refused (DONEGUARD1 pins the fail-closed write): it names no edit payload variant.
				// SCRATCHVARIANT1: the added-lines fallback runs for every patch-carrying
				// event (patch is undefined for ordinary writes), so a codex write
				// variant is judged on the bytes its patch adds, exactly like an edit.
				const added = entry.added ?? (patch !== undefined ? addedFromHashline(patch, cwd, [path, physical]) ?? addedFromSloppy(patch, cwd, [path, physical]) : undefined);
				if (added !== undefined) {
					content = added;
				} else if (entry.movedFrom !== undefined) {
					// A patch-mode rename writes the move source's bytes to this path; judge them
					// the way the simulator judges a hashline move destination. A missing source
					// moves nothing, so like other unreadable scratch edits it is admitted with notice.
					state.read = "scratch move source read";
					try {
						content = await readBounded(resolve(cwd, entry.movedFrom));
					} catch (error) {
						if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
					}
				}
				if (content === undefined) {
					// SCRATCHVARIANT1: a patch-carrying write whose bytes truly cannot be
					// read (delete, move source, non-hashline patch) is admitted with the
					// same one-line notice as an edit. A write naming no payload variant
					// at all (no content, no patch) stays refused above.
					if (event.toolName !== "edit" && patch === undefined) return refuseAt("scratch edit/write content cannot be established from this payload variant");
					context.warn?.(unreadableScratchNotice(scratch, physical));
					continue;
				}
			}
			if (Buffer.byteLength(content) > LIMIT) return refuseAt("scratch content exceeds admission limit");
			if (/^#!/.test(content) || /\.sh$/i.test(physical)) return refuseAt("rerunnable script belongs in a repository home");
			const segments = canonical.split("/");
			if (segments.some(segment => segment.toLowerCase().includes("prompt") || segment.toLowerCase().startsWith("packet")) ||
				segments.includes("skills") || (segments[segments.length - 2] === "rules" && physical.endsWith(".md")))
				return refuseAt("instruction or packet artifact belongs in a repository home");
			// Empty sentinels carry no source bytes; matching an empty tracked file
			// is not copy evidence. Ownership, canonical paths and artifact checks still apply.
			if (content === "") continue;
			const hash = (await git(repo, ["hash-object", "--stdin", "--no-filters"], content)).trim();
			if (!GIT_OBJECT_ID.test(hash)) return refuseAt("Git blob identity is unavailable");
			if (blobs.has(hash)) return refuseAt("tracked-source-copy content matches the canonical Git index");
			state.read = "materialized canonical source";
			if (await workingCopyMatches(repo, content, hash)) return refuseAt("tracked-source-copy content matches materialized canonical source");
		}
		return undefined;
	} catch (error) {
		if (error instanceof UnknownReadError) state.read = error.read;
		return { ...refuse(`UNKNOWN required read ${state.read} unavailable (${error instanceof Error ? error.message : String(error)})`),
			status: "UNKNOWN", read: state.read };
	}
}

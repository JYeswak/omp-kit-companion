/**
 * kit-save-guard: stop-hook save guard for files changed by this session.
 *
 * Fleet save enforcement requires repository-local `.omp/fleet.json` opt-in.
 * Only successful local write/edit/ast_edit result paths are attributed. At
 * turn end it blocks at most twice with the owned paths and save steps, then
 * emits one warning line. `session_shutdown` remains a non-blocking backstop.
 *
 * UNSAVEDAGE1 (ompkit-1ra0d.205): checkpoint, never publish, on wholly
 * attributed own bytes. When a demanded path is dirty against HEAD, every
 * write-ledger row for it since it was last clean comes from this session,
 * and its current bytes hash to the blob in its last ledger row, the stop
 * hook saves just those paths to a private ref (`refs/omp-kit/saves/<agent>`,
 * built from a temporary index in owned scratch; HEAD, the shared index,
 * the worktree and refs/heads are never touched, nothing is pushed) and
 * appends one line naming the ref to the otherwise unchanged block-and-ask
 * report. Any doubt skips the path; unchanged bytes write nothing twice.
 */
import * as path from "node:path";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { trackerRequests, type TrackerRequest } from "./kit-flywheel-guard";
import { fleetPolicyState } from "./fleet-policy";
import { appendLedgerEntry, isCurrentSessionWriter, lastWriters, ledgerRowsFor, ledgerStateRoot, resolveLedgerAgent } from "../src/kit-write-ledger";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { isValidCheckoutName, listExistingOvnfsCheckouts } from "../src/ovnfs-checkouts.ts";

export interface SaveGuardExecResult {
	stdout: string;
	code: number;
}

export interface SaveGuardExecOptions {
	cwd?: string;
	timeout?: number;
}

export interface SaveGuardContext {
	cwd: string;
	sessionManager: { getSessionId(): string };
	ui: { notify(message: string, type?: "info" | "warning" | "error"): void };
}

export interface SaveGuardSessionStartEvent {
	type: "session_start";
}

export interface SaveGuardToolCallEvent {
	type?: "tool_call";
	toolCallId: string;
	toolName: string;
	input: unknown;
}

export interface SaveGuardToolExecutionEndEvent {
	type: "tool_execution_end";
	toolCallId: string;
	toolName: string;
	result: unknown;
	isError: boolean;
}

export interface SaveGuardSessionStopEvent {
	type: "session_stop";
	session_id: string;
	stop_hook_active: boolean;
}

export interface SaveGuardSessionStopResult {
	decision: "block";
	reason: string;
}

/** The slice of omp's ExtensionAPI this guard touches. */
export interface SaveGuardApi {
	on(event: "session_start",
		handler: (event: SaveGuardSessionStartEvent, ctx: SaveGuardContext) => unknown): void;
	on(event: "tool_call",
		handler: (event: SaveGuardToolCallEvent, ctx: SaveGuardContext) => unknown): void;

	on(event: "tool_execution_end",
		handler: (event: SaveGuardToolExecutionEndEvent, ctx: SaveGuardContext) => unknown): void;
	on(event: "session_stop",
		handler: (event: SaveGuardSessionStopEvent, ctx: SaveGuardContext) =>
			SaveGuardSessionStopResult | void | Promise<SaveGuardSessionStopResult | void>): void;
	on(event: "session_shutdown",
		handler: (event: { type: "session_shutdown" }, ctx: SaveGuardContext) => unknown): void;
	exec(command: string, args: string[], options?: SaveGuardExecOptions): Promise<SaveGuardExecResult>;
}

/** Per-command ceiling; shutdown itself has a separate 2 s OMP handler budget. */
export const SAVE_GUARD_GIT_TIMEOUT_MS = 1000;

const MAX_REPROMPTS_PER_TURN = 2;

interface PatchDelta {
	added: string[];
	removed: string[];
	known: boolean;
}
interface NativeBead {
	id: string;
	actor: string;
	db: string;
	cwd: string;
}

interface FileSnapshot {
	known: boolean;
	contents: string | null;
	digest?: string;
	bead?: NativeBead;
}

interface SessionFileContents {
	baseline: string | null;
	current: string | null;
	known: boolean;
	digest?: string;
	bead?: NativeBead;
	beadConflict?: boolean;
}

interface OwnedRepository {
	root: string;
	paths: Set<string>;
	baselineHead: string | null;
	baselineDirtyPaths: Set<string>;
	baselineStatusKnown: boolean;
	sessionDeltas: Map<string, PatchDelta>;
	sessionFileContents: Map<string, SessionFileContents>;
}

interface SessionState {
	repositories: Map<string, OwnedRepository>;
	verifiedCwds: Map<string, string>;
	reportedGoneRoots: Set<string>;
	rootByDirectory: Map<string, string>;
	pendingToolPathWork: Promise<void>;
	pendingToolPathSnapshots: Map<string, Map<string, FileSnapshot>>;
	rePrompts: number;
	warningEmitted: boolean;
	lastOmissions: string;
	lastDemandKey?: string;
	activeBead?: NativeBead;
	pendingClaims: Map<string, TrackerRequest[]>;
}

interface ToolPathChange {
	path: string;
}

export interface SaveGuardFinding {
	root: string;
	paths: string[];
	aheadCount: number | null;
	sharedPaths?: string[];
	retiredPaths?: string[];
	omittedPaths?: { path: string; reason: string }[];
	beadPaths?: { bead: string; paths: string[] }[];
	untrackedPaths?: string[];
	publication?: string;
}

function addLocalPath(paths: ToolPathChange[], value: unknown): void {
	if (typeof value === "string" && value.length > 0 && !value.includes("://")) paths.push({ path: value });
}

function pathsFromToolEvent(event: SaveGuardToolExecutionEndEvent, cwd: string): ToolPathChange[] {
	const result = event.result;
	if (typeof result !== "object" || result === null || !("details" in result)) return [];
	const details = result.details;
	if (typeof details !== "object" || details === null) return [];

	const paths: ToolPathChange[] = [];
	if (event.toolName === "write") {
		if (!event.isError && "resolvedPath" in details) addLocalPath(paths, details.resolvedPath);
		return paths;
	}
	if (event.toolName === "edit") {
		if ("perFileResults" in details && Array.isArray(details.perFileResults)) {
			for (const fileResult of details.perFileResults) {
				if (typeof fileResult !== "object" || fileResult === null) continue;
				if ("isError" in fileResult && fileResult.isError === true) continue;
				if ("path" in fileResult) addLocalPath(paths, fileResult.path);
				if ("sourcePath" in fileResult) addLocalPath(paths, fileResult.sourcePath);
				if ("move" in fileResult) addLocalPath(paths, fileResult.move);
			}
			return paths;
		}
		if (!event.isError) {
			if ("path" in details) addLocalPath(paths, details.path);
			if ("sourcePath" in details) addLocalPath(paths, details.sourcePath);
			if ("move" in details) addLocalPath(paths, details.move);
		}
		return paths;
	}
	if (event.toolName === "ast_edit" && !event.isError && "applied" in details &&
		details.applied === true && "fileReplacements" in details &&
		Array.isArray(details.fileReplacements)) {
		const base = "cwd" in details && typeof details.cwd === "string" ? details.cwd : cwd;
		for (const replacement of details.fileReplacements) {
			if (typeof replacement !== "object" || replacement === null || !("path" in replacement) ||
				typeof replacement.path !== "string" || replacement.path.includes("://")) continue;
			paths.push({
				path: path.isAbsolute(replacement.path)
					? path.resolve(replacement.path)
					: path.resolve(base, replacement.path),
			});
		}
	}
	return paths;
}

const INPUT_PATH_KEYS: Readonly<Record<string, true>> = {
	path: true,
	filePath: true,
	file_path: true,
	sourcePath: true,
	source_path: true,
	move: true,
};

function inputPaths(value: unknown, output: string[] = [], depth = 0): string[] {
	if (output.length >= 16 || depth > 4) return output;
	if (Array.isArray(value)) {
		let count = 0;
		for (const item of value) {
			if (output.length >= 16 || count >= 16) break;
			count += 1;
			inputPaths(item, output, depth + 1);
		}
	} else if (typeof value === "object" && value !== null) {
		const record = value as Record<string, unknown>;
		let count = 0;
		for (const key in record) {
			if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
			if (output.length >= 16 || count >= 16) break;
			count += 1;
			const item = record[key];
			if (Object.prototype.hasOwnProperty.call(INPUT_PATH_KEYS, key)) {
				if (typeof item === "string" && item.length > 0 && !item.includes("://")) output.push(item);
			} else if (typeof item === "object" && item !== null) {
				inputPaths(item, output, depth + 1);
			}
		}
	}
	return output;
}

function pathsFromToolCall(event: SaveGuardToolCallEvent, cwd: string): Map<string, FileSnapshot> {
	if (event.toolName !== "write" && event.toolName !== "edit" && event.toolName !== "ast_edit") {
		return new Map();
	}
	const inputCwd = typeof event.input === "object" && event.input !== null &&
		"cwd" in event.input && typeof event.input.cwd === "string"
		? canonicalizePath(path.isAbsolute(event.input.cwd) ? event.input.cwd : path.join(cwd, event.input.cwd))
		: canonicalizePath(cwd);
	const snapshots = new Map<string, FileSnapshot>();
	for (const value of inputPaths(event.input)) {
		const absolutePath = canonicalizePath(path.isAbsolute(value) ? value : path.join(inputCwd, value));
		snapshots.set(absolutePath, snapshotFile(absolutePath));
	}
	return snapshots;
}

function isAgentTempPath(relativePath: string): boolean {
	const parts = relativePath.split("/");
	for (let index = 0; index + 1 < parts.length; index += 1) {
		if (parts[index] === "var" && parts[index + 1] === "agent-tmp") return true;
	}
	return false;
}

function gitLine(stdout: string): string {
	let line = stdout;
	if (line.endsWith("\n")) line = line.slice(0, -1);
	if (line.endsWith("\r")) line = line.slice(0, -1);
	return line;
}

async function runGit(
	exec: SaveGuardApi["exec"],
	cwd: string,
	args: string[],
): Promise<SaveGuardExecResult> {
	// This observer has a short deadline: never let status acquire an optional index lock.
	return exec("git", ["--no-optional-locks", ...args], { cwd, timeout: SAVE_GUARD_GIT_TIMEOUT_MS });
}

function isEnoent(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function directoryGone(cwd: string): boolean {
	try {
		lstatSync(cwd);
		return false;
	} catch (error) {
		return isEnoent(error);
	}
}

type RepoFault = "REPO_GONE" | "GIT_UNAVAILABLE";

/** Keep a failed spawn local to its repository, including loss after the initial stat. */
async function withLiveRepository<T>(
	exec: SaveGuardApi["exec"],
	root: string,
	inspect: (checked: SaveGuardApi["exec"]) => Promise<T>,
): Promise<{ value: T } | { fault: RepoFault }> {
	if (directoryGone(root)) return { fault: "REPO_GONE" };
	let fault: RepoFault | undefined;
	const checked: SaveGuardApi["exec"] = async (command, args, options) => {
		if (options?.cwd !== root) return exec(command, args, options);
		if (fault) throw fault;
		try {
			return await exec(command, args, options);
		} catch (error) {
			if (isEnoent(error)) {
				if (directoryGone(root)) fault = "REPO_GONE";
				else if (command === "git") fault = "GIT_UNAVAILABLE";
				if (fault) throw fault;
			}
			throw error;
		}
	};
	try {
		const value = await inspect(checked);
		// Optional probes may catch the spawn failure; that is not a clean save.
		if (fault) return { fault };
		return { value };
	} catch (error) {
		if (fault && error === fault) return { fault };
		if (isEnoent(error) && directoryGone(root)) return { fault: "REPO_GONE" };
		throw error;
	}
}

function reportGone(state: SessionState, ctx: SaveGuardContext, root: string): void {
	if (state.reportedGoneRoots.has(root)) return;
	state.reportedGoneRoots.add(root);
	ctx.ui.notify(`kit-save-guard: REPO_GONE ${JSON.stringify(root)}: nothing left on disk to save`, "info");
}

function parsePatch(diff: string): PatchDelta {
	const added: string[] = [];
	const removed: string[] = [];
	for (let line of diff.split("\n")) {
		if (line.endsWith("\r")) line = line.slice(0, -1);
		if (line.startsWith("+++") || line.startsWith("---")) continue;
		if (line.startsWith("+")) added.push(line.slice(1));
		else if (line.startsWith("-")) removed.push(line.slice(1));
	}
	return { added, removed, known: added.length + removed.length > 0 };
}

function snapshotFile(filePath: string): FileSnapshot {
	try {
		const stat = lstatSync(filePath);
		if (stat.isSymbolicLink()) {
			const contents = readlinkSync(filePath);
			return { known: true, contents, digest: `link:${contents}` };
		}
		if (!stat.isFile()) return { known: false, contents: null };
		const bytes = readFileSync(filePath);
		return { known: true, contents: bytes.toString("utf8"), digest: createHash("sha256").update(bytes).digest("hex") };
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
			return { known: true, contents: null };
		}
		return { known: false, contents: null };
	}
}

function contentLines(contents: string | null): string[] {
	if (contents === null || contents.length === 0) return [];
	const lines = contents.split("\n");
	if (lines[lines.length - 1] === "") lines.pop();
	return lines.map(line => line.endsWith("\r") ? line.slice(0, -1) : line);
}

function diffContents(before: string | null, after: string | null): PatchDelta {
	const remaining = new Map<string, number>();
	for (const line of contentLines(before)) remaining.set(line, (remaining.get(line) ?? 0) + 1);
	const added: string[] = [];
	for (const line of contentLines(after)) {
		const count = remaining.get(line) ?? 0;
		if (count === 0) added.push(line);
		else if (count === 1) remaining.delete(line);
		else remaining.set(line, count - 1);
	}
	const removed: string[] = [];
	for (const [line, count] of remaining) {
		for (let index = 0; index < count; index += 1) removed.push(line);
	}
	return { added, removed, known: added.length + removed.length > 0 };
}

function recordSessionDelta(
	repository: OwnedRepository,
	repoPath: string,
	before: FileSnapshot | undefined,
	after: FileSnapshot,
): void {
	if (!before?.known || !after.known) {
		const existing = repository.sessionFileContents.get(repoPath);
		if (existing) existing.known = false;
		else repository.sessionFileContents.set(repoPath, { baseline: null, current: null, known: false });
		repository.sessionDeltas.set(repoPath, { added: [], removed: [], known: false });
		return;
	}
	let contents = repository.sessionFileContents.get(repoPath);
	if (!contents) {
		contents = { baseline: before.contents, current: after.contents, digest: after.digest, known: true, bead: before.bead };
		repository.sessionFileContents.set(repoPath, contents);
	} else {
		if (!contents.known || contents.current !== before.contents || contents.digest !== before.digest) {
			contents.known = false;
			repository.sessionDeltas.set(repoPath, { added: [], removed: [], known: false });
			return;
		}
		contents.current = after.contents;
		contents.digest = after.digest;
		if (contents.bead?.id !== before.bead?.id || contents.bead?.db !== before.bead?.db ||
			contents.bead?.actor !== before.bead?.actor) contents.beadConflict = true;
	}
	repository.sessionDeltas.set(repoPath, diffContents(contents.baseline, contents.current));
}

function newOwnedRepository(
	root: string,
	baselineHead: string | null,
	baselineDirtyPaths = new Set<string>(),
	baselineStatusKnown = false,
): OwnedRepository {
	return {
		root,
		paths: new Set(),
		baselineHead,
		baselineDirtyPaths,
		baselineStatusKnown,
		sessionDeltas: new Map(),
		sessionFileContents: new Map(),
	};
}

function sessionStateFor(states: Map<string, SessionState>, sessionId: string): SessionState {
	let state = states.get(sessionId);
	if (!state) {
		state = {
			repositories: new Map(),
			verifiedCwds: new Map(),
			reportedGoneRoots: new Set(),
			rootByDirectory: new Map(),
			pendingToolPathWork: Promise.resolve(),
			pendingToolPathSnapshots: new Map(),
			rePrompts: 0,
			warningEmitted: false,
			lastOmissions: "",
			pendingClaims: new Map(),
		};
		states.set(sessionId, state);
	}
	return state;
}

async function waitForToolPathWork(state: SessionState): Promise<void> {
	while (true) {
		const pending = state.pendingToolPathWork;
		await pending;
		if (pending === state.pendingToolPathWork) return;
	}
}

/**
 * GUARDTMP1 (ompkit-so0li): canonicalize a path before attribution. On macOS
 * /var is a symlink to /private/var, so $TMPDIR spellings (/var/...) disagree
 * with `git rev-parse --show-toplevel` (/private/var/...). path.resolve alone
 * preserves the spelling, path.relative then escapes with `..`, and the path
 * is silently skipped as outside the repo (fail-open). Only the directory
 * portion is resolved so a final-component symlink keeps its identity; an
 * unresolvable directory falls back to the resolved spelling.
 */
function canonicalizePath(target: string): string {
	const resolved = path.resolve(target);
	try {
		return path.join(realpathSync(path.dirname(resolved)), path.basename(resolved));
	} catch {
		return resolved;
	}
}

function isWithinDirectory(directory: string, target: string): boolean {
	const relative = path.relative(directory, target);
	return relative === "" || (!path.isAbsolute(relative) && relative !== ".." &&
		!relative.startsWith(`..${path.sep}`));
}

async function recordSessionStart(
	exec: SaveGuardApi["exec"],
	state: SessionState,
	cwd: string,
): Promise<void> {
	const directory = canonicalizePath(cwd);
	const top = await runGit(exec, directory, ["rev-parse", "--show-toplevel"]);
	if (top.code !== 0) return;
	const root = canonicalizePath(gitLine(top.stdout));
	if (root.length === 0) return;
	state.rootByDirectory.set(directory, root);
	if (state.repositories.has(root)) return;
	const head = await runGit(exec, root, ["rev-parse", "--verify", "HEAD"]);
	const status = await runGit(exec, root, [
		"--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all",
	]);
	const statusKnown = status.code === 0;
	state.repositories.set(root, newOwnedRepository(
		root,
		head.code === 0 ? gitLine(head.stdout) : null,
		statusKnown ? new Set(statusEntries(status.stdout).keys()) : new Set(),
		statusKnown,
	));
}

async function recordToolPaths(
	exec: SaveGuardApi["exec"],
	state: SessionState,
	cwd: string,
	toolPaths: ToolPathChange[],
	snapshots: Map<string, FileSnapshot> | undefined,
	completedSnapshots: Map<string, FileSnapshot>,
): Promise<void> {
	for (const change of toolPaths) {
		const absolutePath = canonicalizePath(path.isAbsolute(change.path) ? change.path : path.join(cwd, change.path));
		const base = canonicalizePath(cwd);
		const lookupDirectory = isWithinDirectory(base, absolutePath) ? base : path.dirname(absolutePath);
		let root = state.rootByDirectory.get(lookupDirectory);
		if (root === undefined) {
			const top = await runGit(exec, lookupDirectory, ["rev-parse", "--show-toplevel"]);
			if (top.code !== 0) continue;
			const discoveredRoot: string = String(canonicalizePath(gitLine(top.stdout)));
			if (discoveredRoot.length === 0) continue;
			root = discoveredRoot;
			state.rootByDirectory.set(lookupDirectory, discoveredRoot);
		}

		if (root === undefined) continue;

		const relative = path.relative(root, absolutePath);
		if (relative.length === 0 || path.isAbsolute(relative) || relative === ".." ||
			relative.startsWith(`..${path.sep}`)) continue;
		const repoPath = relative.split(path.sep).join("/");
		if (isAgentTempPath(repoPath)) continue;

		let repository = state.repositories.get(root);
		if (!repository) {
			const head = await runGit(exec, root, ["rev-parse", "--verify", "HEAD"]);
			repository = newOwnedRepository(
				root,
				head.code === 0 ? gitLine(head.stdout) : null,
				new Set(),
				false,
			);
			state.repositories.set(root, repository);
		}
		const before = snapshots?.get(absolutePath);
		const after = completedSnapshots.get(absolutePath) ?? { known: false, contents: null };
		// A successful tool result is not evidence of a write without a before/after byte change.
		if (before?.known && after.known && before.contents === after.contents && before.digest === after.digest) continue;
		repository.paths.add(repoPath);
		recordSessionDelta(repository, repoPath, before, after);
	}
}

/**
 * OWN1-LEDGER (ompkit-52p3): attribute confirmed byte changes to the shared
 * write ledger. Shares recordToolPaths' root contract (nearest git toplevel;
 * outside-repo and agent-tmp paths skipped) and its byte-change rule: a
 * successful tool result without a before/after change writes no entry.
 * Every filesystem step is infallible by construction (appendLedgerEntry
 * never throws), so a ledger failure never blocks the tool call (AC4).
 * Unknown agents skip the ledger: unattributed writes stay unattributed.
 */
export async function appendLedgerWrites(
	exec: SaveGuardApi["exec"],
	attribution: { stateRoot: string; agent: string; session: string },
	state: SessionState,
	cwd: string,
	toolPaths: ToolPathChange[],
	beforeSnapshots: Map<string, FileSnapshot> | undefined,
	completedSnapshots: Map<string, FileSnapshot>,
): Promise<void> {
	for (const change of toolPaths) {
		const absolutePath = canonicalizePath(path.isAbsolute(change.path) ? change.path : path.join(cwd, change.path));
		const base = canonicalizePath(cwd);
		const lookupDirectory = isWithinDirectory(base, absolutePath) ? base : path.dirname(absolutePath);
		let root = state.rootByDirectory.get(lookupDirectory);
		if (root === undefined) {
			const top = await runGit(exec, lookupDirectory, ["rev-parse", "--show-toplevel"]);
			if (top.code !== 0) continue;
			const discovered: string = String(canonicalizePath(gitLine(top.stdout)));
			if (discovered.length === 0) continue;
			root = discovered;
		}
		const relative = path.relative(root, absolutePath);
		if (relative.length === 0 || path.isAbsolute(relative) || relative === ".." ||
			relative.startsWith(`..${path.sep}`)) continue;
		const repoPath = relative.split(path.sep).join("/");
		if (isAgentTempPath(repoPath)) continue;
		const before = beforeSnapshots?.get(absolutePath);
		const after = completedSnapshots.get(absolutePath) ?? { known: false, contents: null };
		if (before?.known && after.known && before.contents === after.contents && before.digest === after.digest) continue;
		appendLedgerEntry(attribution.stateRoot, {
			v: 1,
			repo: root,
			relpath: repoPath,
			agent: attribution.agent,
			session: attribution.session,
			ts: new Date().toISOString(),
			blob: after.digest ?? null,
		});
	}
}

/**
 * OWN1-LEDGER (ompkit-52p3 AC3): narrow a computed finding to this session's
 * own last writes. Demanded paths whose last ledger writer is another
 * session (a peer's leased edit) move to omissions: no save demand for this
 * session. Paths with no ledger entry keep the finding as computed: bash
 * writes stay unattributed and follow the existing session-paths behavior.
 */
export function omitPeerLedgerPaths(
	finding: SaveGuardFinding,
	writers: Map<string, { session: string; agent: string }>,
	sessionId: string,
): void {
	for (const repoPath of finding.paths.slice()) {
		const last = writers.get(repoPath);
		if (!last || isCurrentSessionWriter(last, sessionId)) continue;
		finding.paths.splice(finding.paths.indexOf(repoPath), 1);
		finding.sharedPaths = (finding.sharedPaths ?? []).filter(path => path !== repoPath);
		for (const group of finding.beadPaths ?? []) group.paths = group.paths.filter(path => path !== repoPath);
		finding.beadPaths = (finding.beadPaths ?? []).filter(group => group.paths.length > 0);
		finding.untrackedPaths = (finding.untrackedPaths ?? []).filter(path => path !== repoPath);
		(finding.omittedPaths ??= []).push({ path: repoPath, reason: `last ledger writer is ${last.agent} in another session; no save demand for this session` });
	}
}

/**
 * OWN1-LEDGER: one ledger read for a stop/shutdown finding; a missing state
 * root leaves the finding untouched (existing behavior).
 */
export function applyLedgerPeerOmission(
	finding: SaveGuardFinding, repoRoot: string, sessionId: string, stateRoot = configuredLedgerRoot(),
): void {
	if (!stateRoot) return;
	omitPeerLedgerPaths(finding, lastWriters(stateRoot, repoRoot), sessionId);
}

/** Save ceiling: several bounded git spawns plus one message file, all off the hot observer path. */
export const TURN_SAVE_COMMIT_TIMEOUT_MS = 10_000;

export interface TurnSaveSave {
	bead: string;
	ref: string;
	sha: string;
	paths: string[];
}

export interface TurnSaveOutcome {
	saved: TurnSaveSave[];
	skipped: { path: string; reason: string }[];
}

const TURN_SAVE_REF_PREFIX = "refs/omp-kit/saves/";
const TURN_SAVE_ZERO_SHA = "0000000000000000000000000000000000000000";
const TURN_SAVE_MAX_AGENT = 64;

/** Forty hex digits, checked without a regex so the staged regexploit gate has nothing to judge. */
function isGitObjectId(value: string): boolean {
	if (value.length !== 40) return false;
	for (const unit of value) {
		const code = unit.codePointAt(0) ?? -1;
		const hex = (code >= 48 && code <= 57) || (code >= 97 && code <= 102);
		if (!hex) return false;
	}
	return true;
}

/**
 * Ref-safe agent name for `refs/omp-kit/saves/<agent>`: the ledger identity
 * minus everything git check-ref-format refuses (only word characters and
 * dots, never leading dash/dot, no `..`, no trailing dot).
 */
function turnSaveAgent(): string | null {
	const agent = resolveLedgerAgent(process.env);
	if (!agent || agent.length > TURN_SAVE_MAX_AGENT) return null;
	let index = 0;
	for (const unit of agent) {
		const code = unit.codePointAt(0) ?? -1;
		const word = code === 45 || code === 46 || (code >= 48 && code <= 57) ||
			(code >= 65 && code <= 90) || code === 95 || (code >= 97 && code <= 122);
		if (!word) return null;
		if (index === 0 && (code === 45 || code === 46)) return null;
		index += 1;
	}
	if (index === 0 || agent.includes("..") || agent.endsWith(".")) return null;
	return agent;
}

/** Current-bytes blob in ledger terms: sha256 hex, `link:<target>`, null when absent, undefined when unreadable. */
function currentLedgerBlob(root: string, repoPath: string): string | null | undefined {
	try {
		const absolute = path.join(root, repoPath);
		const stat = lstatSync(absolute);
		if (stat.isSymbolicLink()) return `link:${readlinkSync(absolute)}`;
		if (!stat.isFile()) return undefined;
		return createHash("sha256").update(readFileSync(absolute)).digest("hex");
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
		return undefined;
	}
}

/**
 * True only when every ledger row for the path since it was last clean comes
 * from this session and the current bytes hash to the last row's blob. Any
 * doubt (no rows, foreign last writer, bash/foreign/unknown write since,
 * unreadable timestamps) skips the path. Fail-closed by construction.
 */
async function ledgerFullyAttributed(
	exec: SaveGuardApi["exec"],
	root: string,
	repoPath: string,
	sessionId: string,
	stateRoot: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
	const rows = ledgerRowsFor(stateRoot, root, repoPath);
	if (rows.length === 0) return { ok: false, reason: "no ledger entry for this path; writes may predate attribution" };
	const last = rows[rows.length - 1];
	if (!last || !isCurrentSessionWriter(last, sessionId)) {
		return { ok: false, reason: `last ledger writer is ${last ? last.agent : "unknown"} in another session` };
	}
	const current = currentLedgerBlob(root, repoPath);
	if (current === undefined) return { ok: false, reason: "current bytes unreadable" };
	if (last.blob !== current) {
		return { ok: false, reason: "current bytes differ from this session's last ledgered write; a later bash, foreign or unknown write happened since" };
	}
	let since = 0;
	const logged = await runGit(exec, root, ["--literal-pathspecs", "log", "-1", "--format=%cI", "HEAD", "--", repoPath]);
	if (logged.code === 0 && gitLine(logged.stdout).length > 0) {
		const at = Date.parse(gitLine(logged.stdout));
		if (!Number.isFinite(at)) return { ok: false, reason: "last-clean commit time unreadable" };
		since = at;
	}
	for (const row of rows) {
		const at = Date.parse(row.ts);
		if (!Number.isFinite(at)) return { ok: false, reason: "ledger timestamp unreadable" };
		if (at > since && row.session !== sessionId) {
			return { ok: false, reason: `ledger holds a later non-session write by ${row.agent}` };
		}
	}
	return { ok: true };
}

function turnSaveMessage(count: number, bead: string, eligible: string[]): string {
	const noun = count === 1 ? "file" : "files";
	const lines = eligible.map(repoPath => `- ${repoPath}`).join("\n");
	return `[pending] save ${count} ${noun} at turn end\n\n${lines}\n\nBead: ${bead}\n`;
}

/**
 * UNSAVEDAGE1: checkpoint this session's wholly attributed paths to a private
 * ref, one commit per native bead group. The tree is built from a temporary
 * index in owned scratch (`env GIT_INDEX_FILE=<tmp> git ...`, so the seat's
 * own environment and any concurrent stop never see it); HEAD, the shared
 * index, the worktree and refs/heads are never touched, nothing is pushed,
 * and no hook runs (commit-tree is plumbing). Beads are never combined: a
 * path whose bead is missing or whose attribution is in doubt stays in
 * today's report. Any git failure aborts the save and keeps today's report.
 */
export async function attemptTurnSave(
	exec: SaveGuardApi["exec"],
	finding: SaveGuardFinding,
	sessionId: string,
	stateRoot = configuredLedgerRoot(),
): Promise<TurnSaveOutcome> {
	const outcome: TurnSaveOutcome = { saved: [], skipped: [] };
	// UNSAVEDAGE1 seam: the planted mutant sets KIT_SAVE_GUARD_CHECKPOINT=0 to
	// disable the checkpoint while keeping today's block-and-ask report.
	if (process.env.KIT_SAVE_GUARD_CHECKPOINT === "0") return outcome;
	const agent = turnSaveAgent();
	if (!stateRoot || !agent) return outcome;
	const ref = `${TURN_SAVE_REF_PREFIX}${agent}`;
	const root = finding.root;
	const groups = finding.beadPaths ?? [];
	if (groups.length === 0) return outcome;
	const status = await runGit(exec, root, [
		"--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all",
	]);
	if (status.code !== 0) return outcome;
	const statuses = statusEntries(status.stdout);
	const eligibleByGroup: { bead: string; paths: string[] }[] = [];
	for (const group of groups) {
		const eligible: string[] = [];
		for (const repoPath of group.paths.slice().sort()) {
			if (!statuses.has(repoPath)) continue;
			if (repoPath.includes("\n") || repoPath.startsWith("\"") ||
				repoPath.includes("*") || repoPath.includes("?") || repoPath.includes("[")) {
				outcome.skipped.push({ path: repoPath, reason: "path needs quoting this saver does not do" });
				continue;
			}
			const check = await ledgerFullyAttributed(exec, root, repoPath, sessionId, stateRoot);
			if (!check.ok) {
				outcome.skipped.push({ path: repoPath, reason: check.reason });
				continue;
			}
			eligible.push(repoPath);
		}
		if (eligible.length > 0) eligibleByGroup.push({ bead: group.bead, paths: eligible });
	}
	if (eligibleByGroup.length === 0) return outcome;
	const scratch = ownedTmp("kit-turn-save");
	try {
		const indexFile = path.join(scratch.path, "index");
		const sgit = (args: string[]): Promise<SaveGuardExecResult> =>
			exec("env", [`GIT_INDEX_FILE=${indexFile}`, "git", ...args], { cwd: root, timeout: TURN_SAVE_COMMIT_TIMEOUT_MS });
		const head = await runGit(exec, root, ["rev-parse", "--verify", "HEAD"]);
		if (head.code !== 0 || !isGitObjectId(gitLine(head.stdout))) return outcome;
		let tip = gitLine(head.stdout);
		const saveTip = await runGit(exec, root, ["rev-parse", "--verify", "--quiet", ref]);
		const previous = saveTip.code === 0 && isGitObjectId(gitLine(saveTip.stdout)) ? gitLine(saveTip.stdout) : null;
		if (previous) {
			const descends = await runGit(exec, root, ["merge-base", "--is-ancestor", tip, previous]);
			if (descends.code === 0) tip = previous;
		}
		const parentTree = await runGit(exec, root, ["rev-parse", "--verify", `${tip}^{tree}`]);
		if (parentTree.code !== 0 || !isGitObjectId(gitLine(parentTree.stdout))) return outcome;
		if ((await sgit(["read-tree", tip])).code !== 0) return outcome;
		let tipTree = gitLine(parentTree.stdout);
		const blobSrc = path.join(scratch.path, "blob-src");
		const msgFile = path.join(scratch.path, "turn-save-msg.txt");
		const pending: TurnSaveSave[] = [];
		for (const group of eligibleByGroup) {
			for (const repoPath of group.paths) {
				const absolute = path.join(root, repoPath);
				let stat;
				try {
					stat = lstatSync(absolute);
				} catch (error) {
					if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") return outcome;
					const present = await sgit(["ls-files", "--", repoPath]);
					if (present.code !== 0) return outcome;
					if (present.stdout.length > 0) {
						if ((await sgit(["update-index", "--remove", "--", repoPath])).code !== 0) return outcome;
					}
					continue;
				}
				if (stat.isSymbolicLink()) {
					writeFileSync(blobSrc, readlinkSync(absolute));
					const hashed = await sgit(["hash-object", "-w", "--", blobSrc]);
					if (hashed.code !== 0 || !isGitObjectId(gitLine(hashed.stdout))) return outcome;
					if ((await sgit(["update-index", "--add", "--cacheinfo", `120000,${gitLine(hashed.stdout)},${repoPath}`])).code !== 0) return outcome;
					continue;
				}
				if (!stat.isFile()) return outcome;
				const mode = (stat.mode & 0o111) !== 0 ? "100755" : "100644";
				const hashed = await sgit(["hash-object", "-w", "--", repoPath]);
				if (hashed.code !== 0 || !isGitObjectId(gitLine(hashed.stdout))) return outcome;
				if ((await sgit(["update-index", "--add", "--cacheinfo", `${mode},${gitLine(hashed.stdout)},${repoPath}`])).code !== 0) return outcome;
			}
			const written = await sgit(["write-tree"]);
			if (written.code !== 0 || !isGitObjectId(gitLine(written.stdout))) return outcome;
			const tree = gitLine(written.stdout);
			if (tree === tipTree) continue;
			writeFileSync(msgFile, turnSaveMessage(group.paths.length, group.bead, group.paths));
			const committed = await sgit(["commit-tree", tree, "-p", tip, "-F", msgFile]);
			if (committed.code !== 0 || !isGitObjectId(gitLine(committed.stdout))) return outcome;
			tip = gitLine(committed.stdout);
			tipTree = tree;
			pending.push({ bead: group.bead, ref, sha: tip, paths: group.paths.slice() });
		}
		if (pending.length === 0) return outcome;
		const updated = await exec("git", ["update-ref", ref, tip, previous ?? TURN_SAVE_ZERO_SHA],
			{ cwd: root, timeout: TURN_SAVE_COMMIT_TIMEOUT_MS });
		if (updated.code !== 0) return outcome;
		outcome.saved = pending;
	} finally {
		scratch.cleanup();
	}
	return outcome;
}

function statusEntries(stdout: string): Map<string, string> {
	const entries = stdout.split("\0");
	const statuses = new Map<string, string>();
	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		if (entry.length < 4) continue;
		const status = entry.slice(0, 2);
		statuses.set(entry.slice(3), status);
		if (status.includes("R") || status.includes("C")) {
			const sourcePath = entries[index + 1];
			if (sourcePath) statuses.set(sourcePath, status);
			index += 1;
		}
	}
	return statuses;
}

function sameLines(left: string[], right: string[]): boolean {
	if (left.length !== right.length) return false;
	const sortedLeft = left.slice().sort();
	const sortedRight = right.slice().sort();
	return sortedLeft.every((line, index) => line === sortedRight[index]);
}

function samePatch(left: PatchDelta, right: PatchDelta): boolean {
	return left.known && right.known &&
		sameLines(left.added, right.added) && sameLines(left.removed, right.removed);
}

function containsPatch(candidate: PatchDelta, expected: PatchDelta): boolean {
	if (!candidate.known || !expected.known) return false;
	const candidateAdded = candidate.added.slice();
	const candidateRemoved = candidate.removed.slice();
	for (const line of expected.added) {
		const index = candidateAdded.indexOf(line);
		if (index < 0) return false;
		candidateAdded.splice(index, 1);
	}
	for (const line of expected.removed) {
		const index = candidateRemoved.indexOf(line);
		if (index < 0) return false;
		candidateRemoved.splice(index, 1);
	}
	return true;
}

async function diffFromBaseline(
	exec: SaveGuardApi["exec"],
	repository: OwnedRepository,
	repoPath: string,
): Promise<PatchDelta | null> {
	if (!repository.baselineHead) return null;
	const diff = await runGit(exec, repository.root, [
		"--literal-pathspecs", "diff", "--no-ext-diff", "--unified=0",
		repository.baselineHead, "--", repoPath,
	]);
	return diff.code === 0 ? parsePatch(diff.stdout) : null;
}

/** Blob id of the path's current working-tree content; null when the path is absent, undefined when unreadable. */
async function workingBlob(
	exec: SaveGuardApi["exec"],
	root: string,
	repoPath: string,
): Promise<string | null | undefined> {
	try {
		lstatSync(path.join(root, repoPath));
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return null;
		return undefined;
	}
	const local = await runGit(exec, root, ["--literal-pathspecs", "hash-object", "--", repoPath]);
	return local.code === 0 ? gitLine(local.stdout) : undefined;
}

/** True when `revision` holds exactly the current content of `repoPath` (both absent counts as equal). */
async function revisionHoldsContent(
	exec: SaveGuardApi["exec"],
	root: string,
	revision: string,
	repoPath: string,
	current: string | null | undefined,
): Promise<boolean> {
	if (revision.length === 0 || current === undefined) return false;
	const blob = await runGit(exec, root, ["rev-parse", "--verify", "--quiet", `${revision}:${repoPath}`]);
	if (blob.code !== 0) return current === null;
	return current !== null && gitLine(blob.stdout) === current;
}

/**
 * True when the published diff `baselineHead..upstreamHead -- <path>` already carries this session's patch
 * and the path still holds exactly what this session's last edit left; any later write is unattributed.
 */
async function upstreamHoldsSessionDelta(
	exec: SaveGuardApi["exec"],
	repository: OwnedRepository,
	upstreamHead: string,
	repoPath: string,
): Promise<boolean> {
	const expected = repository.sessionDeltas.get(repoPath);
	if (!expected?.known || !repository.baselineHead || upstreamHead.length === 0) return false;
	const contents = repository.sessionFileContents.get(repoPath);
	const now = snapshotFile(path.join(repository.root, repoPath));
	if (!contents?.known || !now.known || now.contents !== contents.current || now.digest !== contents.digest) return false;
	const diff = await runGit(exec, repository.root, [
		"--literal-pathspecs", "diff", "--no-ext-diff", "--unified=0",
		repository.baselineHead, upstreamHead, "--", repoPath,
	]);
	return diff.code === 0 && containsPatch(parsePatch(diff.stdout), expected);
}

/**
 * The published branch: the configured upstream, else origin/HEAD, else origin/<current branch>.
 * A shared checkout often has no upstream configured while its work lands on origin directly.
 */
async function upstreamRevision(exec: SaveGuardApi["exec"], root: string): Promise<string> {
	const candidates = ["@{u}", "refs/remotes/origin/HEAD"];
	const branch = await runGit(exec, root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	if (branch.code === 0 && gitLine(branch.stdout).length > 0) {
		candidates.push(`refs/remotes/origin/${gitLine(branch.stdout)}`);
	}
	for (const candidate of candidates) {
		const resolved = await runGit(exec, root, ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
		if (resolved.code === 0 && gitLine(resolved.stdout).length > 0) return gitLine(resolved.stdout);
	}
	return "";
}
/** An absent upstream path is retired only if upstream history actually deleted it. */
async function retiredUpstream(
	exec: SaveGuardApi["exec"],
	repository: OwnedRepository,
	upstreamHead: string,
	repoPath: string,
): Promise<boolean> {
	if (!upstreamHead) return false;
	const tree = await runGit(exec, repository.root, ["--literal-pathspecs", "ls-tree", "-z", upstreamHead, "--", repoPath]);
	if (tree.code !== 0 || tree.stdout.length > 0) return false;
	const deletion = await runGit(exec, repository.root, [
		"--literal-pathspecs", "log", "-1", "--format=%H", "--diff-filter=D",
		upstreamHead, "--", repoPath,
	]);
	return deletion.code === 0 && gitLine(deletion.stdout).length > 0;
}

function nativeTrackerDb(cwd: string, explicit?: string): string | undefined {
	const localDb = path.join(cwd, ".beads", "beads.db");
	let db = explicit;
	if (!db) {
		try { if (lstatSync(localDb).isFile()) db = localDb; } catch { /* use native BEADS_DB below */ }
		db ??= process.env.BEADS_DB;
	}
	return db ? path.resolve(cwd, db) : undefined;
}

function nativeClaim(request: TrackerRequest): NativeBead | undefined {
	const actor = request.actor ?? process.env.BR_ACTOR;
	if (path.basename(request.bin) !== "br" || request.operation !== "claim" || request.ids.length !== 1 ||
		!actor?.trim() || request.force || request.assignee !== null) return;
	const db = nativeTrackerDb(request.cwd, request.db);
	if (!db) return;
	return { id: request.ids[0]!, actor: actor.trim(), db, cwd: request.cwd };
}

async function beadProblem(exec: SaveGuardApi["exec"], bead: NativeBead): Promise<string | undefined> {
	try {
		const result = await exec("br", ["--db", bead.db, "--no-auto-import", "--no-auto-flush",
			"--lock-timeout", "100", "show", bead.id, "--json"], { cwd: bead.cwd, timeout: SAVE_GUARD_GIT_TIMEOUT_MS });
		if (result.code !== 0 || result.stdout.length > 1024 * 1024) return `native bead ${bead.id} could not be read`;
		const parsed: unknown = JSON.parse(result.stdout);
		const row: unknown = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
		if (typeof row !== "object" || row === null || !("id" in row) || row.id !== bead.id ||
			!("status" in row) || typeof row.status !== "string" || !("assignee" in row)) return `native bead ${bead.id} response is incomplete`;
		if (row.assignee !== bead.actor) return `native bead ${bead.id} is no longer assigned to ${bead.actor}`;
		if (row.status !== "open" && row.status !== "in_progress" && row.status !== "blocked") return `native bead ${bead.id} is ${row.status}, not open`;
	} catch { return `native bead ${bead.id} lookup is unavailable`; }
}

/** A resumed session may bind only the native actor's single active bead, never a guessed last-touched issue. */
async function restoreNativeBead(exec: SaveGuardApi["exec"], cwd: string): Promise<NativeBead | undefined> {
	const actor = process.env.BR_ACTOR?.trim();
	const db = nativeTrackerDb(cwd);
	if (!actor || !db) return;
	try {
		const result = await exec("br", ["--db", db, "--no-auto-import", "--no-auto-flush", "--lock-timeout", "100",
			"list", "--status", "in_progress", "--assignee", actor, "--limit", "2", "--json"],
			{ cwd, timeout: SAVE_GUARD_GIT_TIMEOUT_MS });
		if (result.code !== 0 || result.stdout.length > 1024 * 1024) return;
		const parsed: unknown = JSON.parse(result.stdout);
		let rows: unknown;
		// Older native builds return an array; current br returns an explicitly bounded page.
		if (Array.isArray(parsed)) rows = parsed;
		else if (typeof parsed === "object" && parsed !== null && "issues" in parsed && Array.isArray(parsed.issues) &&
			"has_more" in parsed && parsed.has_more === false && "offset" in parsed && parsed.offset === 0 &&
			(!("total" in parsed) || parsed.total === parsed.issues.length)) rows = parsed.issues;
		else return;
		if (!Array.isArray(rows) || rows.length !== 1) return;
		const row: unknown = rows[0];
		if (typeof row !== "object" || row === null || !("id" in row) || typeof row.id !== "string") return;
		const bead = { id: row.id, actor, db, cwd };
		if (!await beadProblem(exec, bead)) return bead;
	} catch { /* ambiguous or unreadable native state is not an ownership claim */ }
}

/** One reservation row as the Board lists it; `until` is epoch milliseconds. */
export interface SaveGuardHold { path: string; holder: string; exclusive: boolean; until: number }
/** Other holders' current exclusive holds in a repository: repo-relative path or glob -> holder. */
export type SaveGuardHoldReader = (root: string, actor?: string) => Promise<Map<string, string>>;
export interface SaveGuardDeps {
	readHolds?: SaveGuardHoldReader;
	listCheckouts?: typeof listExistingOvnfsCheckouts;
	/** Bind both the writer and readers to an owned state root when running in isolation. */
	ledgerRoot?: string;
	/** Observation seam for fleet policy evaluations. */
	policyProbe?: () => void;
}

function configuredLedgerRoot(): string | null {
	return ledgerStateRoot(process.env.HOME, process.env.XDG_STATE_HOME);
}

const BOARD_HOLDS_TIMEOUT_MS = 3000;
const BOARD_HOLDS_CACHE_MS = 30_000;
const boardHoldCache = new Map<string, { at: number; holds: Promise<readonly SaveGuardHold[]> }>();

/** The holds that name another holder: exclusive, unexpired, not the actor's own, on a repo-relative path. */
export function foreignHolds(holds: readonly SaveGuardHold[], actor?: string, now = Date.now()): Map<string, string> {
	const foreign = new Map<string, string>();
	for (const hold of holds) {
		if (hold.exclusive !== true || !(hold.until > now) || hold.holder === actor) continue;
		if (path.isAbsolute(hold.path) || hold.path.split("/").includes("..")) continue;
		foreign.set(hold.path, hold.holder);
	}
	return foreign;
}

/** One bounded Board read; an unanswered or failed read yields no holds, which names no holder and grants nothing. */
async function readBoardHolds(root: string): Promise<readonly SaveGuardHold[]> {
	const timeout = Promise.withResolvers<never>();
	const timer = setTimeout(() => timeout.reject(new Error("Board reservation read timed out")), BOARD_HOLDS_TIMEOUT_MS);
	try {
		const read = (async () => {
			// Lazy on purpose: the Board client loads only when a stop first needs holds, never with the extension.
			const { BoardReservations, resolveBoardScope } = await import("../src/fleet-guard/board-reservations.ts");
			const scope = await resolveBoardScope(root);
			const prefix = scope.key ? `${scope.key}/` : "";
			const holds = await new BoardReservations().attestedOpen(scope);
			return holds.map(hold => prefix && hold.path.startsWith(prefix) ? { ...hold, path: hold.path.slice(prefix.length) } : hold);
		})();
		read.catch(() => { /* a read that loses the race below fails unobserved */ });
		return await Promise.race([read, timeout.promise]);
	} catch {
		return [];
	} finally {
		clearTimeout(timer);
	}
}

/** Read the attested Board reservation view land uses, at most once per repository root per 30 s. */
const boardForeignHolds: SaveGuardHoldReader = async (root, actor) => {
	let cached = boardHoldCache.get(root);
	if (!cached || Date.now() - cached.at >= BOARD_HOLDS_CACHE_MS) {
		cached = { at: Date.now(), holds: readBoardHolds(root) };
		boardHoldCache.set(root, cached);
	}
	return foreignHolds(await cached.holds, actor);
};



/** Consult the existing cache-only native CI consumer; a CI row alone never authorizes publication. */
async function publicationStatus(exec: SaveGuardApi["exec"], root: string): Promise<string> {
	const unknown = "CI UNKNOWN; publication evidence unqualified";
	try {
		const remote = await runGit(exec, root, ["remote", "get-url", "origin"]);
		if (remote.code !== 0) return unknown;
		const url = gitLine(remote.stdout);
		let slug: string;
		if (url.startsWith("git@github.com:")) slug = url.slice("git@github.com:".length);
		else {
			const parsedUrl = new URL(url);
			if (parsedUrl.hostname !== "github.com") return unknown;
			slug = parsedUrl.pathname.slice(1);
		}
		if (slug.endsWith(".git")) slug = slug.slice(0, -4);
		if (slug.split("/").length !== 2) return unknown;
		const head = await runGit(exec, root, ["rev-parse", "--verify", "HEAD"]);
		if (head.code !== 0) return unknown;
		const status = await exec("omp-kit", ["ci", "status", "--json"], { cwd: root, timeout: SAVE_GUARD_GIT_TIMEOUT_MS });
		if (status.code !== 0 || status.stdout.length > 1024 * 1024) return unknown;
		const envelope: unknown = JSON.parse(status.stdout);
		if (typeof envelope !== "object" || envelope === null || !("ok" in envelope) || envelope.ok !== true ||
			!("data" in envelope) || typeof envelope.data !== "object" || envelope.data === null ||
			!("repos" in envelope.data) || typeof envelope.data.repos !== "object" || envelope.data.repos === null) return unknown;
		const cache: unknown = (envelope.data.repos as Record<string, unknown>)[slug];
		if (typeof cache !== "object" || cache === null || !("runs" in cache) || !Array.isArray(cache.runs)) return unknown;
		let latest: Record<string, unknown> | undefined;
		for (const value of cache.runs) {
			if (typeof value !== "object" || value === null) continue;
			const row = value as Record<string, unknown>;
			if (row.sha !== gitLine(head.stdout) || typeof row.id !== "number" || !Number.isSafeInteger(row.id)) continue;
			if (!latest || row.id > Number(latest.id)) latest = row;
		}
		if (!latest) return unknown;
		const run = `run ${latest.id}`;
		if (latest.stale !== false || ("stale" in cache && cache.stale === true) ||
			("status" in cache && cache.status === "UNAVAILABLE")) return `CI UNKNOWN/stale ${run}; publication evidence unqualified`;
		if (latest.status === "completed" && latest.conclusion !== "success") return `CI RED ${run}; no push authorized`;
		return `CI ${latest.status === "completed" ? "observed success" : "UNKNOWN/pending"} ${run}; publication evidence unqualified`;
	} catch { return unknown; }
}

interface SavedReviewTree {
	head: string;
	entries: Map<string, string>;
	statuses: Map<string, string>;
}

/** A canonical review ref proves byte custody only, never review, CI, or permission to publish. */
async function savedReviewTree(
	exec: SaveGuardApi["exec"],
	root: string,
	paths: string[],
	listCheckouts: typeof listExistingOvnfsCheckouts,
): Promise<SavedReviewTree | null> {
	const hint = await runGit(exec, root, ["config", "--local", "--get", "ovnfs.checkout"]);
	const name = gitLine(hint.stdout);
	if (hint.code !== 0 || !isValidCheckoutName(name)) return null;

	const listed = await listCheckouts(root);
	if (!("rows" in listed)) return null;
	const [checkout, duplicate] = listed.rows.filter(row => row.path === root);
	if (checkout?.name !== name || duplicate) return null;
	const { source } = checkout;
	if (!path.isAbsolute(source) || source === root || listed.rows.some(row => row.path === source)) return null;

	const [checkoutHead, canonicalRoot] = await Promise.all([
		runGit(exec, root, ["rev-parse", "--verify", "HEAD"]),
		runGit(exec, source, ["rev-parse", "--show-toplevel"]),
	]);
	if (checkoutHead.code !== 0 || canonicalRoot.code !== 0 || gitLine(canonicalRoot.stdout) !== source) return null;
	const head = gitLine(checkoutHead.stdout);
	if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) return null;

	// PRBRANCH1 (J-2026-12-11-34) makes `git push origin HEAD:refs/heads/wip/<agent>/<slug>` the one
	// permitted push, so a candidate waiting for review is saved under that branch. Its ref name ends
	// in the bead slug, not the sha, so it proves custody by pointing at head, not by name. This proves
	// byte custody only, exactly like refs/review/*: never review, CI, or permission to publish.
	const proof = await runGit(exec, source, [
		"--no-replace-objects", "for-each-ref", "--format=%(objectname) %(objecttype) %(symref) %(refname)",
		`refs/review/*/${head}`,
		"refs/remotes/*/wip/*/*",
	]);
	if (proof.code !== 0) return null;
	const reviewRef = new RegExp(`^refs/review/[a-zA-Z0-9][a-zA-Z0-9._-]*/${head}$`);
	const wipRef = /^refs\/remotes\/[^/]+\/wip\/[a-z0-9][a-z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
	let saved = false;
	for (const line of proof.stdout.split("\n")) {
		if (!line) continue;
		const [oid, type, symbolic, ref, ...rest] = line.split(" ");
		if (rest.length || oid !== head || type !== "commit" || symbolic !== "" || !ref) continue;
		if (reviewRef.test(ref) || wipRef.test(ref)) { saved = true; break; }
	}
	if (!saved) return null;

	const [tree, status, headNow] = await Promise.all([
		runGit(exec, source, ["--no-replace-objects", "--literal-pathspecs", "ls-tree", "-z", head, "--", ...paths]),
		runGit(exec, root, ["--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...paths]),
		runGit(exec, root, ["rev-parse", "--verify", "HEAD"]),
	]);
	if (tree.code !== 0 || status.code !== 0 || headNow.code !== 0 || gitLine(headNow.stdout) !== head) return null;
	const entries = new Map<string, string>();
	for (const entry of tree.stdout.split("\0")) {
		const tab = entry.indexOf("\t");
		if (tab >= 0) entries.set(entry.slice(tab + 1), entry.slice(0, tab));
	}
	return { head, entries, statuses: statusEntries(status.stdout) };
}

function reviewTreeHoldsPath(root: string, repoPath: string, tree: SavedReviewTree): boolean {
	if (tree.statuses.has(repoPath)) return false;
	const entry = tree.entries.get(repoPath);
	const file = path.join(root, repoPath);
	try {
		const stat = lstatSync(file);
		const mode = stat.isSymbolicLink() ? "120000" : stat.isFile() ? (stat.mode & 0o100 ? "100755" : "100644") : null;
		if (!mode || !entry?.startsWith(`${mode} blob `)) return false;
		const bytes = stat.isSymbolicLink() ? readlinkSync(file, { encoding: "buffer" }) : readFileSync(file);
		const oid = createHash(tree.head.length === 40 ? "sha1" : "sha256").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
		return entry === `${mode} blob ${oid}`;
	} catch (error) {
		return entry === undefined && isEnoent(error);
	}
}

export async function checkSaveState(
	exec: SaveGuardApi["exec"],
	repository: OwnedRepository,
	readHolds: SaveGuardHoldReader = boardForeignHolds,
	listCheckouts = listExistingOvnfsCheckouts,
): Promise<SaveGuardFinding | null> {
	const actors = new Set(Array.from(repository.sessionFileContents.values()).flatMap(contents => contents.bead ? [contents.bead.actor] : []));
	const actor = actors.size === 1 ? actors.values().next().value : process.env.BR_ACTOR?.trim();
	let reservations = new Map<string, string>();
	try {
		reservations = await readHolds(repository.root, actor);
	} catch { /* an unavailable reservation authority names no holder; it never becomes publication permission */ }
	const ownedPaths = Array.from(repository.paths).filter(path => !isAgentTempPath(path)).sort();
	if (ownedPaths.length === 0 && reservations.size === 0) return null;

	const status = await runGit(exec, repository.root, [
		"--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all",
	]);
	if (status.code !== 0) return null;

	const statuses = statusEntries(status.stdout);
	const foreign = new Map<string, string>();
	const relevantPaths = new Set([...statuses.keys(), ...ownedPaths]);
	for (const [pattern, holder] of reservations) {
		for (const repoPath of relevantPaths) {
			if (repoPath === pattern || repoPath.startsWith(`${pattern}/`) || path.matchesGlob(repoPath, pattern)) foreign.set(repoPath, holder);
		}
	}
	const ownedPathSet = new Set(ownedPaths);
	const dirtyPaths = Array.from(statuses.keys()).filter(path => ownedPathSet.has(path)).sort();
	const upstreamHead = await upstreamRevision(exec, repository.root);
	const exclusions: string[] = [];
	if (repository.baselineHead) exclusions.push(repository.baselineHead);
	if (upstreamHead.length > 0) exclusions.push(upstreamHead);
	const aheadArgs = ["--literal-pathspecs", "rev-list", "--count", "HEAD"];
	if (exclusions.length > 0) aheadArgs.push("--not", ...exclusions);
	aheadArgs.push("--", ...ownedPaths);
	const aheadResult = await runGit(exec, repository.root, aheadArgs);
	let aheadCount: number | null = null;
	if (aheadResult.code === 0) {
		const count = Number(gitLine(aheadResult.stdout));
		if (!Number.isSafeInteger(count) || count < 0) return null;
		aheadCount = count;
	}

	let reviewed: SavedReviewTree | null | undefined;
	const pendingPaths = new Set<string>();
	const sharedPaths = new Set<string>();
	const retiredPaths: string[] = [];
	const omittedPaths: { path: string; reason: string }[] = [];
	const beadPaths = new Map<string, { bead: string; paths: string[] }>();
	const untrackedPaths: string[] = [];
	const beadProblems = new Map<string, string | undefined>();
	// Peer-accounted dirty paths never become save demands, even without local write events.
	for (const [repoPath, holder] of foreign) {
		if (statuses.has(repoPath)) omittedPaths.push({ path: repoPath, reason: `held by ${holder}; no save demand for this session` });
	}
	for (const repoPath of ownedPaths) {
		if (foreign.has(repoPath)) continue;
		if (await retiredUpstream(exec, repository, upstreamHead, repoPath)) {
			retiredPaths.push(repoPath);
			continue;
		}
		if (!statuses.has(repoPath)) {
			if (aheadCount === 0) continue;
			if (aheadCount !== null && reviewed === undefined) {
				reviewed = await savedReviewTree(exec, repository.root, ownedPaths, listCheckouts);
			}
			if (reviewed && reviewTreeHoldsPath(repository.root, repoPath, reviewed)) continue;
		}
		const contents = repository.sessionFileContents.get(repoPath);
		const now = snapshotFile(path.join(repository.root, repoPath));
		if (!contents?.known || !now.known) {
			omittedPaths.push({ path: repoPath, reason: "write attribution unavailable: missing or unreadable before/after bytes" });
			continue;
		}
		if (now.contents !== contents.current || now.digest !== contents.digest) {
			omittedPaths.push({ path: repoPath, reason: "current bytes differ from this session's last write; later writer or unknown custody" });
			continue;
		}
		const current = await workingBlob(exec, repository.root, repoPath);
		if (await revisionHoldsContent(exec, repository.root, upstreamHead, repoPath, current) ||
			await upstreamHoldsSessionDelta(exec, repository, upstreamHead, repoPath)) continue;
		if (!contents.bead || contents.beadConflict) {
			omittedPaths.push({ path: repoPath, reason: contents.beadConflict
				? "writes span native beads; whole-file owner handoff required, never split hunks"
				: "no native open-bead association was observed for this write; route to the owner" });
			continue;
		}
		const beadKey = `${contents.bead.db}\0${contents.bead.id}`;
		if (!beadProblems.has(beadKey)) beadProblems.set(beadKey, await beadProblem(exec, contents.bead));
		const problem = beadProblems.get(beadKey);
		if (problem) {
			omittedPaths.push({ path: repoPath, reason: problem });
			continue;
		}
		const actual = await diffFromBaseline(exec, repository, repoPath);
		const expected = repository.sessionDeltas.get(repoPath);
		const dirty = dirtyPaths.includes(repoPath);
		// A repository-wide ahead count cannot attribute a peer's commit to every old path.
		if (!dirty && !(aheadCount !== null && aheadCount > 0 && actual?.known)) continue;
		const untracked = statuses.get(repoPath) === "??" && !repository.baselineDirtyPaths.has(repoPath);
		const mixed = repository.baselineDirtyPaths.has(repoPath) ||
			(!repository.baselineStatusKnown && !untracked) ||
			(!untracked && (!actual || !expected?.known || !samePatch(actual, expected)));
		pendingPaths.add(repoPath);
		if (!mixed) {
			let group = beadPaths.get(beadKey);
			if (!group) {
				group = { bead: contents.bead.id, paths: [] };
				beadPaths.set(beadKey, group);
			}
			group.paths.push(repoPath);
			if (untracked) untrackedPaths.push(repoPath);
		}
		if (mixed) sharedPaths.add(repoPath);
	}
	if (pendingPaths.size === 0 && retiredPaths.length === 0 && omittedPaths.length === 0) return null;
	return {
		root: repository.root,
		paths: Array.from(pendingPaths).sort(),
		aheadCount,
		sharedPaths: Array.from(sharedPaths).sort(),
		retiredPaths,
		omittedPaths,
		beadPaths: Array.from(beadPaths.values()),
		untrackedPaths,
		publication: pendingPaths.size > 0 ? await publicationStatus(exec, repository.root) : undefined,
	};
}

function shellQuote(value: string): string {
	return `'${value.split("'").join("'\\''")}'`;
}

function formatFinding(finding: SaveGuardFinding): string {
	const paths = finding.paths.map(path => JSON.stringify(path)).join(", ");
	const ahead = finding.aheadCount === null ? "unknown" : String(finding.aheadCount);
	const sharedPaths = finding.sharedPaths ?? [];
	const saveMode = sharedPaths.length > 0
		? ` whole-file-custody-unresolved=[${sharedPaths.map(path => JSON.stringify(path)).join(", ")}]`
		: "";
	const retired = (finding.retiredPaths ?? []).map(path => `${JSON.stringify(path)}: retired upstream: archive (refs/preserve) or drop; never commit`).join(", ");
	const omitted = (finding.omittedPaths ?? []).map(item => `${JSON.stringify(item.path)}: ${item.reason}`).join(", ");
	return `repo ${JSON.stringify(finding.root)} paths [${paths}] ahead=${ahead}${saveMode}${retired ? ` retired=[${retired}]` : ""}${omitted ? ` omitted=[${omitted}]` : ""}${finding.publication ? ` ${finding.publication}` : ""}`;
}

function formatSavePrompt(findings: SaveGuardFinding[]): string {
	const details = findings.map(formatFinding).join("; ");
	const steps: string[] = [];
	for (const finding of findings) {
		const sharedPaths = new Set(finding.sharedPaths ?? []);
		const untrackedPaths = new Set(finding.untrackedPaths ?? []);
		for (const group of finding.beadPaths ?? []) {
			const paths = group.paths.map(path => JSON.stringify(path)).join(", ");
			const addPaths = group.paths.filter(path => untrackedPaths.has(path));
			const addStep = addPaths.length > 0 ? `git --literal-pathspecs add -- ${addPaths.map(shellQuote).join(" ")}; ` : "";
			steps.push(`repo ${JSON.stringify(finding.root)}, native bead ${JSON.stringify(group.bead)}: confirm native lease custody and a coherent whole-file source/test unit for ${paths}; reserve ${paths}; ${addStep}git --literal-pathspecs commit --only -m "<msg> [level]" -- ${group.paths.map(shellQuote).join(" ")}; release the reservation; keep publication with its qualified owner`);
		}
		if (sharedPaths.size > 0) {
			const paths = Array.from(sharedPaths).map(path => JSON.stringify(path)).join(", ");
			steps.push(`repo ${JSON.stringify(finding.root)}: whole-file custody for ${paths} is unresolved; use the Board to coordinate with the current owner. Do not split hunks or publish from this guard`);
		}
	}
	return `Unsaved byte-attributed work remains (${details}). Save before ending: ${steps.join("; ")}. Attribution is not lease, open-bead, or publication authorization. Do not combine beads. Publication qualification is UNKNOWN here: no push is authorized; source/test completeness and qualifying evidence must be checked by the native publication owner.`;
}

function formatWarning(findings: SaveGuardFinding[]): string {
	return `kit-save-guard: turn-end save retry limit reached; ${findings.map(formatFinding).join("; ")}`;
}

/**
 * Identity of one save demand across wakes: the sorted owned roots, demanded and
 * shared paths, retired/omitted paths, and the current working-tree blob of each
 * demanded path. Ahead counts and publication text are excluded on purpose: peer
 * commits change them without changing what this session still holds unsaved.
 * An identical key on the next wake means nothing changed, so the retry budget
 * must not restart.
 */
async function demandKeyFor(exec: SaveGuardApi["exec"], finding: SaveGuardFinding): Promise<string> {
	const keyed = [...finding.paths, ...(finding.sharedPaths ?? [])].sort();
	const blobs: string[] = [];
	for (const repoPath of keyed) {
		blobs.push(`${repoPath}=${JSON.stringify(await workingBlob(exec, finding.root, repoPath))}`);
	}
	return [
		finding.root,
		JSON.stringify(finding.paths.slice().sort()),
		JSON.stringify((finding.sharedPaths ?? []).slice().sort()),
		JSON.stringify((finding.retiredPaths ?? []).slice().sort()),
		JSON.stringify((finding.omittedPaths ?? []).map(item => `${item.path}:${item.reason}`).sort()),
		...blobs,
	].join("|");
}

/** Undisposed scratch the session still owns (ompkit-774u.15 P0): dirs `scratch mine` reports as owed. */
export interface ScratchOwed { unreleased: number; labels: string[] }

const SAVE_GUARD_SCRATCH_TIMEOUT_MS = 10_000;
const SAVE_GUARD_SCRATCH_SHOWN = 5;

/**
 * Read-only disposal check through the installed CLI. Null when omp-kit is
 * missing, fails, times out, or answers unparseably: a broken measuring tool
 * never blocks a session end (advice-era behavior); only a positive owed
 * reading demands disposal.
 * SCRATCHSIBLING1 (ompkit-fp72.120.16.214): the extension runs in the seat's omp
 * process, which every background agent shares, so the ending session is handed
 * to the census as `--session`: a background agent is held to its own dirs, the
 * main session to its own and its finished agents', never a live sibling's.
 */
export async function checkScratchOwed(
	exec: SaveGuardApi["exec"],
	cwd: string,
	session?: string,
): Promise<ScratchOwed | null> {
	let result: SaveGuardExecResult;
	const args = ["scratch", "mine", ...(session ? ["--session", session] : []), "--json"];
	// Scratch ownership is session-scoped, not rooted at the Git checkout.
	const neutral = path.parse(cwd).root;
	const scope = session && directoryGone(cwd) ? neutral : cwd;
	try {
		result = await exec("omp-kit", args, { cwd: scope, timeout: SAVE_GUARD_SCRATCH_TIMEOUT_MS });
	} catch (error) {
		if (!session || scope === neutral || !isEnoent(error) || !directoryGone(cwd)) return null;
		try {
			result = await exec("omp-kit", args, { cwd: neutral, timeout: SAVE_GUARD_SCRATCH_TIMEOUT_MS });
		} catch {
			return null;
		}
	}
	if (result.code !== 0) return null;
	let data: unknown;
	try {
		data = JSON.parse(result.stdout);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const envelope = data as { data?: unknown };
	if (typeof envelope.data !== "object" || envelope.data === null) return null;
	const mine = envelope.data as { unreleased?: unknown; dirs?: unknown };
	if (typeof mine.unreleased !== "number" || !Array.isArray(mine.dirs)) return null;
	const labels: string[] = [];
	for (const row of mine.dirs) {
		if (typeof row !== "object" || row === null) return null;
		const dir = row as { label?: unknown; state?: unknown };
		if (typeof dir.label !== "string") return null;
		if (dir.state === "unreleased" || dir.state === "hold-expired") labels.push(dir.label);
	}
	return { unreleased: mine.unreleased, labels: labels.slice(0, SAVE_GUARD_SCRATCH_SHOWN) };
}

export default async function kitSaveGuard(pi: SaveGuardApi, deps: SaveGuardDeps = {}): Promise<void> {
	const { readHolds = boardForeignHolds, listCheckouts = listExistingOvnfsCheckouts } = deps;
	const sessions = new Map<string, SessionState>();
	async function activePolicy(sessionId: string, cwd: string) {
		const directory = path.resolve(cwd);
		const policy = await fleetPolicyState(directory, [], deps.policyProbe);
		if (policy.kind === "on") sessionStateFor(sessions, sessionId).verifiedCwds.set(directory, policy.root);
		else if (policy.kind === "off" || !directoryGone(directory)) sessions.get(sessionId)?.verifiedCwds.delete(directory);
		return policy;
	}

	pi.on("session_start", async (_event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId();
		if (sessionId.length === 0) return;
		if ((await activePolicy(sessionId, ctx.cwd)).kind !== "on") return;
		const state = sessionStateFor(sessions, sessionId);
		state.pendingToolPathWork = state.pendingToolPathWork
			.then(() => recordSessionStart(pi.exec.bind(pi), state, ctx.cwd))
			.then(async () => { state.activeBead ??= await restoreNativeBead(pi.exec.bind(pi), ctx.cwd); })
			.catch(() => undefined);
		await state.pendingToolPathWork;
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolCallId.length === 0) return;
		const sessionId = ctx.sessionManager.getSessionId();
		if (sessionId.length === 0) return;
		const input = typeof event.input === "object" && event.input !== null ? event.input as Record<string, unknown> : undefined;
		const command = event.toolName === "bash" && typeof input?.command === "string" ? input.command : undefined;
		const claims = command === undefined ? undefined : trackerRequests(command,
			typeof input?.cwd === "string" ? path.resolve(ctx.cwd, input.cwd) : ctx.cwd, process.env.HOME ?? ctx.cwd);
		const pathTool = event.toolName === "write" || event.toolName === "edit" || event.toolName === "ast_edit";
		if (!claims?.length && !(pathTool && inputPaths(event.input).length > 0)) return;
		if ((await activePolicy(sessionId, ctx.cwd)).kind !== "on") return;
		const state = sessionStateFor(sessions, sessionId);
		if (claims !== undefined) state.pendingClaims.set(event.toolCallId, claims);
		if (!pathTool) return;
		const snapshots = pathsFromToolCall(event, ctx.cwd);
		if (snapshots.size === 0) return;
		for (const snapshot of snapshots.values()) snapshot.bead = state.activeBead;
		state.pendingToolPathSnapshots.set(event.toolCallId, snapshots);
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId();
		if (sessionId.length === 0) return;
		const state = sessions.get(sessionId);
		const pathSnapshots = state?.pendingToolPathSnapshots.get(event.toolCallId);
		state?.pendingToolPathSnapshots.delete(event.toolCallId);
		const claims = state?.pendingClaims.get(event.toolCallId);
		state?.pendingClaims.delete(event.toolCallId);
		const paths = pathsFromToolEvent(event, ctx.cwd);
		if (!claims?.length && paths.length === 0) return;
		// Freeze opted-in result bytes before asynchronous policy/repository discovery.
		const completedSnapshots = new Map<string, FileSnapshot>();
		if (state) {
			for (const change of paths) {
				const absolutePath = canonicalizePath(path.isAbsolute(change.path) ? change.path : path.join(ctx.cwd, change.path));
				completedSnapshots.set(absolutePath, snapshotFile(absolutePath));
			}
		}
		const currentState = state ?? sessionStateFor(sessions, sessionId);
		// Queue policy discovery too: stop must not overtake an in-flight attribution.
		currentState.pendingToolPathWork = currentState.pendingToolPathWork
			.then(async () => {
				if ((await activePolicy(sessionId, ctx.cwd)).kind !== "on") return;
				if (claims?.length) currentState.activeBead = undefined;
				let claimSucceeded = !event.isError;
				const envelope = event.result;
				const details = typeof envelope === "object" && envelope !== null && "details" in envelope ? envelope.details : undefined;
				for (const result of [envelope, details]) {
					if (typeof result !== "object" || result === null) continue;
					if (("exitCode" in result && typeof result.exitCode === "number" && result.exitCode !== 0) ||
						("code" in result && typeof result.code === "number" && result.code !== 0) ||
						("truncated" in result && result.truncated === true) || ("partial" in result && result.partial === true)) claimSucceeded = false;
				}
				if (claims && claimSucceeded) {
					for (const request of claims) {
						const bead = nativeClaim(request);
						if (bead && !await beadProblem(pi.exec.bind(pi), bead)) currentState.activeBead = bead;
					}
				}
				if (paths.length > 0) {
					await recordToolPaths(pi.exec.bind(pi), currentState, ctx.cwd, paths, pathSnapshots, completedSnapshots);
					// OWN1-LEDGER (ompkit-52p3): attribute under the pane identity
					// when known. Infallible and awaited in the attribution queue,
					// so stop never overtakes it and failure never blocks (AC4).
					const ledgerAgent = resolveLedgerAgent(process.env);
					const ledgerRoot = deps.ledgerRoot ?? configuredLedgerRoot();
					if (ledgerAgent && ledgerRoot) {
						await appendLedgerWrites(pi.exec.bind(pi),
							{ stateRoot: ledgerRoot, agent: ledgerAgent, session: sessionId },
							currentState, ctx.cwd, paths, pathSnapshots, completedSnapshots);
					}
				}
			})
			.catch(() => undefined);
		await currentState.pendingToolPathWork;
	});

	pi.on("session_stop", async (event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId();
		if (event.session_id !== sessionId) return;
		const state = sessions.get(sessionId);
		const policy = await activePolicy(sessionId, ctx.cwd);
		if (policy.kind === "off") return;
		const priorRoot = state?.verifiedCwds.get(path.resolve(ctx.cwd));
		const cwdGone = policy.kind === "unavailable" && priorRoot !== undefined && directoryGone(ctx.cwd);
		if (policy.kind === "unavailable" && !cwdGone) {
			return { decision: "block", reason: `kit-save-guard: fleet policy unavailable at ${JSON.stringify(policy.root)}: ${policy.reason}. Repair the repository-local .omp/fleet.json before ending.` };
		}
		if (!state) return;
		await waitForToolPathWork(state);
		if (cwdGone && directoryGone(priorRoot)) reportGone(state, ctx, priorRoot);
		const exec = pi.exec.bind(pi);
		const findings: SaveGuardFinding[] = [];
		const saveLines: string[] = [];
		const failures: string[] = [];
		const keys: string[] = [];
		for (const repository of state.repositories.values()) {
			const root = repository.root;
			const inspected = await withLiveRepository(exec, root, async checked => {
				if (cwdGone) {
					const survivor = await fleetPolicyState(root);
					if (survivor.kind === "off") return;
					if (survivor.kind === "unavailable") {
						if (directoryGone(root)) reportGone(state, ctx, root);
						else failures.push(`kit-save-guard: fleet policy unavailable at ${JSON.stringify(root)}: ${survivor.reason}`);
						return;
					}
				}
				const finding = await checkSaveState(checked, repository, readHolds, listCheckouts);
				if (!finding) return;
				const ledgerRoot = deps.ledgerRoot ?? configuredLedgerRoot();
				applyLedgerPeerOmission(finding, root, sessionId, ledgerRoot);
				const key = await demandKeyFor(checked, finding);
				const saves = finding.paths.length ? (await attemptTurnSave(checked, finding, sessionId, ledgerRoot)).saved : [];
				return { finding, key, saves };
			});
			if ("fault" in inspected) {
				if (inspected.fault === "REPO_GONE") reportGone(state, ctx, root);
				else failures.push(`kit-save-guard: GIT_UNAVAILABLE at ${JSON.stringify(root)}; restore Git to verify and save this repository.`);
			} else if (inspected.value) {
				const { finding, key, saves } = inspected.value;
				findings.push(finding);
				keys.push(key);
				for (const save of saves) {
					saveLines.push(`checkpointed to ${save.ref} ${save.sha.slice(0, 7)}; the work stays uncommitted on main until you land it`);
				}
			}
		}
		const scratch = await checkScratchOwed(exec, ctx.cwd, sessionId);
		const scratchOwed = scratch !== null && scratch.unreleased > 0;
		if (cwdGone && scratch === null) {
			const notice = "kit-save-guard: SCRATCH_CENSUS_UNAVAILABLE; outstanding scratch could not be checked.";
			if (state.lastOmissions !== notice) {
				state.lastOmissions = notice;
				ctx.ui.notify(notice, "warning");
			}
		}
		if (findings.length === 0 && !scratchOwed && failures.length === 0) {
			state.lastDemandKey = undefined;
			return;
		}
		// The retry budget restarts only when the demand itself changes. OMP resets
		// stop_hook_active on every wake, so a per-wake reset re-demands an
		// identical finding forever; the key below carries blob-level identity.
		// Undisposed scratch joins the key by label: binning a dir restarts the budget.
		const scratchKey = scratch === null ? "tool-missing" : scratch.labels.slice().sort().join(",");
		const demandKey = `${keys.sort().join("; ")}|failures:${failures.sort().join("; ")}|scratch:${scratchKey}`;
		if (demandKey !== state.lastDemandKey) {
			state.lastDemandKey = demandKey;
			state.rePrompts = 0;
			state.warningEmitted = false;
		}
		const named = scratch === null ? [] : scratch.labels.map(label => JSON.stringify(label));
		const more = scratch !== null && scratch.unreleased > scratch.labels.length
			? ` and ${scratch.unreleased - scratch.labels.length} more` : "";
		const scratchPrompt = scratch !== null && scratch.unreleased > 0
			? `kit-save-guard: ${scratch.unreleased} undisposed scratch dir(s) (${named.join(", ")}${more}). Bin each with \`omp-kit scratch release DIR --bin throwaway|evidence|promote [--ref ...]\` before ending; the session ends only when it holds no undisposed dir.`
			: "";
		if (findings.every(finding => finding.paths.length === 0) && !scratchOwed && failures.length === 0) {
			const omissions = findings.map(formatFinding).join("; ");
			if (omissions !== state.lastOmissions) {
				state.lastOmissions = omissions;
				ctx.ui.notify(`kit-save-guard: no save demand; ${omissions}`, "info");
			}
			return;
		}
		const reasons = [findings.some(finding => finding.paths.length > 0) ? formatSavePrompt(findings) : "", ...failures, scratchPrompt, ...saveLines]
			.filter(reason => reason !== "");
		if (state.rePrompts < MAX_REPROMPTS_PER_TURN) {
			state.rePrompts += 1;
			return { decision: "block", reason: reasons.join(" ") };
		}
		if (!state.warningEmitted) {
			state.warningEmitted = true;
			ctx.ui.notify(`kit-save-guard: turn-end save retry limit reached; ${[...findings.map(formatFinding), ...failures, scratchPrompt].filter(part => part !== "").join("; ")}`, "warning");
		}
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		const sessionId = ctx.sessionManager.getSessionId();
		const state = sessions.get(sessionId);
		try {
			const policy = await activePolicy(sessionId, ctx.cwd);
			if (policy.kind === "off") return;
			const priorRoot = state?.verifiedCwds.get(path.resolve(ctx.cwd));
			const cwdGone = policy.kind === "unavailable" && priorRoot !== undefined && directoryGone(ctx.cwd);
			if (policy.kind === "unavailable" && !cwdGone) {
				ctx.ui.notify(`kit-save-guard: fleet policy unavailable at ${JSON.stringify(policy.root)}: ${policy.reason}`, "warning");
				return;
			}
			if (!state) return;
			if (cwdGone && directoryGone(priorRoot)) reportGone(state, ctx, priorRoot);
			await waitForToolPathWork(state);
			if (!state.warningEmitted) {
				const findings: SaveGuardFinding[] = [];
				const exec = pi.exec.bind(pi);
				for (const repository of state.repositories.values()) {
					const root = repository.root;
					const inspected = await withLiveRepository(exec, root, async checked => {
						if (cwdGone && (await fleetPolicyState(root)).kind !== "on") return;
						const finding = await checkSaveState(checked, repository, readHolds, listCheckouts);
						if (finding) applyLedgerPeerOmission(finding, root, sessionId, deps.ledgerRoot ?? configuredLedgerRoot());
						return finding;
					});
					if ("fault" in inspected) {
						if (inspected.fault === "REPO_GONE") reportGone(state, ctx, root);
						else ctx.ui.notify(`kit-save-guard: GIT_UNAVAILABLE at ${JSON.stringify(root)}; repository not verified.`, "warning");
					} else if (inspected.value) findings.push(inspected.value);
				}
				if (findings.length > 0) {
					state.warningEmitted = true;
					ctx.ui.notify(formatWarning(findings), "warning");
				}
			}
		} catch { /* never block shutdown on guard errors */ }
		finally {
			sessions.delete(sessionId);
		}
	});
}

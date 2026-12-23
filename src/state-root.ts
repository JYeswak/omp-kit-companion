import { appendFileSync, chmodSync, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";

/**
 * The private state root must be a real directory owned by the current user with no group/other bits
 * (mutations.ts safeState). Installs made by the pre-CLI scripts created it 0755, which made every receipt
 * command refuse with a generic STATE_UNSAFE. This names the exact problem and repairs only the mode.
 */
export type StateRootIssue = Readonly<{
	path: string;
	problem: "MODE" | "OWNER" | "SYMLINK" | "NOT_DIRECTORY";
	mode: string;
	expected: "0700";
}>;

const octal = (mode: number) => `0${(mode & 0o777).toString(8)}`;

/** Absent is fine (created 0700 on first use); unreadable metadata is reported as NOT_DIRECTORY. */
export function inspectStateRoot(path: string): StateRootIssue | null {
	let stat;
	try { stat = lstatSync(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		return { path, problem: "NOT_DIRECTORY", mode: "unknown", expected: "0700" };
	}
	const mode = octal(stat.mode);
	if (stat.isSymbolicLink()) return { path, problem: "SYMLINK", mode, expected: "0700" };
	if (!stat.isDirectory()) return { path, problem: "NOT_DIRECTORY", mode, expected: "0700" };
	if (stat.uid !== process.getuid?.()) return { path, problem: "OWNER", mode, expected: "0700" };
	if ((stat.mode & 0o077) !== 0) return { path, problem: "MODE", mode, expected: "0700" };
	return null;
}

/**
 * STATEUMASK1 (ompkit-h3pto.15): the one shared creator every state-root writer calls. Missing
 * parents are created with default modes; only the leaf itself is forced 0700, so `~/.local/state`
 * keeps its conventional mode. An existing owned leaf with group/other bits is tightened to 0700
 * once and the receipt says so; a foreign owner, a symlink or a non-directory refuses and never
 * chmods. A creation-only caller ({ repair: false }) never chmods: the receipt reports the actual
 * surviving mode. Mode 0o700 is umask-proof (0700 & ~umask === 0700 for any umask); a mode-less recursive
 * mkdir is not, which is how a fresh HOME with umask 022 births a 0755 root.
 */
export interface StateRootEnsureReceipt {
	path: string;
	created: boolean;
	/** True when an existing owned 0755-style leaf was tightened; previous_mode names what it was. */
	repaired: boolean;
	previous_mode: string | null;
	/** Actual leaf mode after this call: "0700", except creation-only callers see the untouched mode. */
	mode: string;
}

export interface StateRootEnsureDeps {
	/** Test seam for the owner check; defaults to the process uid. */
	uid?: number;
	/**
	 * Caller-supplied paths (a --drop-dir, a cache file, an env override) get creation-0700
	 * only: an existing dir keeps its mode. Known kit roots leave this true so an existing
	 * owned permissive leaf is tightened once.
	 */
	repair?: boolean;
}

const REPAIR_LOG = ".mode-repairs.jsonl";

function ensureUid(deps: StateRootEnsureDeps | undefined): number | undefined {
	if (deps?.uid !== undefined) return deps.uid;
	try { return process.getuid?.(); } catch { return undefined; }
}

export function ensureStateRootDir(path: string, deps: StateRootEnsureDeps = {}): StateRootEnsureReceipt {
	if (typeof path !== "string" || path === "" || !path.startsWith("/"))
		throw new Error(`STATE_ROOT_INVALID_PATH ${path}`);
	let stat;
	try {
		stat = lstatSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw new Error(`STATE_ROOT_UNREADABLE ${path}`);
		// Every created level is 0700 (umask cannot add group/other bits back to 0700),
		// so a missing root under a fresh HOME is never born permissive.
		mkdirSync(path, { recursive: true, mode: 0o700 });
		return { path, created: true, repaired: false, previous_mode: null, mode: "0700" };
	}
	if (stat.isSymbolicLink()) throw new Error(`STATE_ROOT_SYMLINK ${path}`);
	if (!stat.isDirectory()) throw new Error(`STATE_ROOT_NOT_DIRECTORY ${path}`);
	const expected = ensureUid(deps);
	if (expected !== undefined && stat.uid !== expected) throw new Error(`STATE_ROOT_FOREIGN_OWNER ${path}`);
	if (deps.repair === false) {
		// Creation-only: never chmod; the receipt names the actual mode truthfully so a
		// permissive survivor is visible instead of masquerading as "0700".
		const actual = `0${(stat.mode & 0o777).toString(8)}`;
		return { path, created: false, repaired: false, previous_mode: null, mode: actual };
	}
	if ((stat.mode & 0o077) !== 0) {
		const previous = `0${(stat.mode & 0o777).toString(8)}`;
		chmodSync(path, 0o700);
		const after = lstatSync(path);
		if ((after.mode & 0o077) !== 0) throw new Error("STATE_ROOT_REPAIR_FAILED");
		try {
			appendFileSync(`${path}/${REPAIR_LOG}`,
				`${JSON.stringify({ at: new Date().toISOString(), previous_mode: previous, mode: "0700" })}\n`);
		} catch { /* the repair stands; the log line is best effort */ }
		return { path, created: false, repaired: true, previous_mode: previous, mode: "0700" };
	}
	return { path, created: false, repaired: false, previous_mode: null, mode: "0700" };
}

/** Default state root: `$XDG_STATE_HOME/omp-kit`, else `~/.local/state/omp-kit`. */
export function defaultStateRootPath(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
	const xdg = env.XDG_STATE_HOME;
	if (xdg !== undefined && xdg !== "") {
		if (!xdg.startsWith("/")) throw new Error(`STATE_ROOT_INVALID_XDG ${xdg}`);
		return `${xdg}/omp-kit`;
	}
	return `${home}/.local/state/omp-kit`;
}

const STATE_REFUSAL_CODES: Record<string, true> = {
	PERMISSIVE_MODE: true,
	FOREIGN_UID: true,
	SYMLINK: true,
	NOT_DIRECTORY: true,
	INVALID_STATE_DIR: true,
};

export interface StateRefusalNotice {
	code: string;
	path: string;
	notice: string;
}

/**
 * Maps a `users-lock-refused:CODE` verdict reason to the visible cleanup-off notice, derived from
 * the same default root the lock uses. Null when the reason is contention, an unknown code, or the
 * root no longer refuses (the code alone already says what happened).
 */
export function usersLockStateRefusal(reason: string | undefined): StateRefusalNotice | null {
	if (reason === undefined || !reason.startsWith("users-lock-refused:")) return null;
	const code = reason.slice("users-lock-refused:".length);
	if (STATE_REFUSAL_CODES[code] !== true) return null;
	let root: string;
	try {
		root = defaultStateRootPath();
	} catch {
		return null;
	}
	const issue = inspectStateRoot(root);
	if (issue === null) return null;
	return { code, path: root, notice: cleanupOffNotice(root, issue) };
}

/** Verdict patch for a users-lock refusal rooted in state-dir safety: flags the SKIP with the visible notice. Contention, unknown codes and a root that no longer refuses map to no patch. */
export function stateRefusalPatch(reason: string | undefined): { cause: "state-root-refused"; detail: string } | Record<string, never> {
	const refusal = usersLockStateRefusal(reason);
	return refusal === null ? {} : { cause: "state-root-refused" as const, detail: refusal.notice };
}

/** The same notice as a free-text suffix for refusal details; empty when not a state refusal. */
export function stateRefusalSuffix(reason: string | undefined): string {
	const refusal = usersLockStateRefusal(reason);
	return refusal === null ? "" : `; ${refusal.notice}`;
}

/** Directory ctime ISO: when the root's own metadata last changed (the honest "since" for a refusal). */
export function stateRootSince(path: string): string | null {
	try {
		const at = lstatSync(path).ctime;
		return Number.isNaN(at.getTime()) ? null : at.toISOString();
	} catch { return null; }
}

const REFUSAL_REASON: Record<StateRootIssue["problem"], string> = {
	MODE: "the state root has group/other permission bits (lock refusal PERMISSIVE_MODE)",
	OWNER: "the state root belongs to another user",
	SYMLINK: "the state root is a symlink",
	NOT_DIRECTORY: "the state root is not a directory",
};

/**
 * The visible cleanup refusal: since + reason + the one command that fixes it. Callers print this
 * in CLI text and JSON and doctor findings instead of a bare SKIP reason code.
 */
export function cleanupOffNotice(path: string, issue: StateRootIssue): string {
	const since = stateRootSince(path);
	const fix = issue.problem === "MODE"
		? `chmod 700 ${path} (or: omp-kit repair --scope state --plan, then --apply --yes)`
		: `move ${path} aside so the kit recreates it, or make it a real directory you own with mode 0700`;
	return `cleanup is off${since === null ? "" : ` since ${since}`} (${issue.problem}: ${REFUSAL_REASON[issue.problem]}, mode ${issue.mode}); receipts, locks and reaping refuse until it is fixed. Fix: ${fix}.`;
}

/** Only a MODE problem on an owned, real directory is repairable; contents are never touched. */
/** Only a MODE problem on an owned, real directory is repairable; contents are never touched. */
export function repairStateRootMode(path: string): Readonly<{ path: string; previous_mode: string; mode: "0700" }> {
	const issue = inspectStateRoot(path);
	if (!issue) throw new Error("STATE_ROOT_ALREADY_SAFE");
	if (issue.problem !== "MODE") throw new Error(`STATE_ROOT_${issue.problem}`);
	chmodSync(path, 0o700);
	const after = inspectStateRoot(path);
	if (after) throw new Error("STATE_ROOT_REPAIR_FAILED");
	return { path, previous_mode: issue.mode, mode: "0700" };
}

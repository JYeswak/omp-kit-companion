/**
 * kitlib tmp: the kit's one owned-temp-dir primitive for TypeScript (ompkit-41l85, KITLIB-TMP v1).
 *
 * J-2026-10-22-06: 77,299 leaked temp dirs (88 GB) came from kit tests and
 * scripts that made a temp dir and never removed it, or removed it only on a
 * normal exit. `ownedTmp()` is the TypeScript third of a three-language
 * contract; `scripts/kitlib_tmp.py` and `scripts/kitlib-tmp.sh` are the other
 * two, and all three pass the one conformance corpus
 * `tests/fixtures/kitlib-tmp/corpus.json` (`tests/cli/kitlib-tmp.test.ts`,
 * `tests/scripts/kitlib_tmp_test.py`).
 *
 * The dir is `<root>/<label>.<pid>.<6 random [a-z0-9]>`, mode 0700; `root`
 * defaults to `os.tmpdir()` (which honours TMPDIR) and must already exist.
 * Labels match `^[a-z0-9][a-z0-9-]{0,47}$`. The dir holds a `.owner` (mode
 * 0600) in the key=value owner-record form `src/scratch.ts` `parseOwnerFile`
 * accepts: `pid`, `label`, `repo` (the creating process's working directory),
 * `created` (ISO time) and, when given, `bead`. That is the identity-free
 * owner field set; `process_start` would cost a `ps` spawn per dir, and the
 * reaper already treats a dead pid with an identity-free owner as reapable
 * and a live one as live unless the pid was reused after `created`.
 * Producers that already read their exact incarnation can pass `processStart`
 * to use the full process record instead of the legacy timestamp. Otherwise
 * this reads the start itself, as the Python and shell thirds always do
 * (PREFLIGHTLEAK1, ompkit-h3pto.22: a SIGKILLed preflight whose pid is later
 * reused must still be provable dead by the reaper).
 *
 * `cleanup()` removes the tree and is a no-op the second time. If removal
 * fails (a 0555 dir inside, as installs make `releases/<v>`), every real dir
 * inside the owned dir is given owner rwx (symlinks are never followed) and
 * removal is retried once; `cleanup()` throws if that fails too, the
 * registry hooks never throw. A per-process
 * registry removes every live dir on `process.on("exit")` and on SIGHUP,
 * SIGINT and SIGTERM; after a signal's cleanup, if no other listener for it
 * remains this module removes its own and re-sends the signal, so the default
 * action still ends the process with that signal. SIGKILL cannot be caught:
 * the dir survives with its `.owner`, which is what the reaper reads. A temp
 * FILE goes inside an owned dir; there is no separate file API.
 *
 * `autoCleanup: false` (ompkit-b3zgu) is for a dir that must outlive the
 * process: a returned artifact, a `--keep` workDir, a sandbox root its caller
 * drains first. It makes the same dir and `.owner` but never enters the
 * registry, so no exit or signal hook touches it; `cleanup()` still removes it
 * on demand, and after a crash the scratch reaper reads its `.owner` (dead pid,
 * no open fds) like any other.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recursiveCopyFailureCode } from "./copy.ts";
import { incarnationSync, safePid, type Incarnation } from "./proc.ts";

// NFSSCRATCH1 (ompkit-9l7v4): scratch on a network mount makes a fixture's directory copy fail
// with ENOTSUP before any assertion, which Node reports as "operation not supported on socket"
// and reads like a socket bug. Every ovnfs checkout is an NFS client; a caller-named root that
// lives on such a mount resolves to a local disk instead, and the basis is recorded.
const probeCache = new Map<string, boolean>();

/**
 * Whether a nested directory copy into `root` fails the way a network mount does.
 *
 * This is a capability probe, not a name lookup, because bun's `df` capture returns empty
 * on this host even though `sh` reads it fine - and the hazard is the operation, not the
 * filesystem's name: Node's `cpSync` of a directory tree reports
 * `ENOTSUP: operation not supported on socket` on the ovnfs mount before any assertion runs.
 */
export function copyHostile(root: string): boolean {
	const known = probeCache.get(root);
	if (known !== undefined) return known;
	// A missing root is refused by ownedTmp, never created by the probe.
	if (!existsSync(root)) {
		probeCache.set(root, false);
		return false;
	}
	const probe = join(root, `.copy-probe-${process.pid}`);
	const copied = join(root, `.copy-probe-copy-${process.pid}`);
	const inner = join(probe, "inner");
	let hostile = false;
	try {
		mkdirSync(inner, { recursive: true });
		const code = recursiveCopyFailureCode(probe, copied);
		hostile = code === "ENOTSUP" || code === "EXDEV" || code === "ENOTDIR";
	} catch {
		hostile = false;
	} finally {
		rmSync(copied, { recursive: true, force: true });
		rmSync(probe, { recursive: true, force: true });
	}
	probeCache.set(root, hostile);
	return hostile;
}

export function localScratchRoot(
	preferred: string,
	opts: { fallbacks?: readonly string[]; hostile?: (root: string) => boolean } = {},
): { root: string; basis: string } {
	const hostile = opts.hostile ?? copyHostile;
	const preferredRoot = realpathSync(preferred);
	if (!hostile(preferredRoot)) return { root: preferredRoot, basis: "preferred=copy-ok" };
	for (const candidate of opts.fallbacks ?? [ownedTmpRoot(), "/tmp", "/var/tmp"]) {
		if (candidate === preferred) continue;
		let root: string;
		try {
			root = realpathSync(candidate);
			if (root === preferredRoot || !statSync(root).isDirectory()) continue;
		} catch {
			continue;
		}
		if (!hostile(root)) return { root, basis: `moved-off-copy-hostile=${candidate}` };
	}
	return { root: preferredRoot, basis: "no-local-root=copy-hostile" };
}

/** The integrations guard refuses a work dir under /tmp or /private/tmp on darwin; the chooser never selects one. */
function forbiddenIntegrationsRoot(root: string): boolean {
	return root === "/tmp" || root.startsWith("/tmp/") || root === "/private/tmp" || root.startsWith("/private/tmp/");
}

/**
 * INTEGNFS1 (ompkit-75xse): the `test --integrations` work root. runIntegrations refuses a work dir
 * under /tmp, but localScratchRoot can land there when the preferred root is copy-hostile (the ovnfs
 * mount). Pick a copy-friendly local root the guard accepts, and when none exists return the cause
 * and the remedy instead of a /tmp message the operator cannot act on.
 */
export function integrationsWorkRoot(
	preferred: string,
	opts: { fallbacks?: readonly string[]; hostile?: (root: string) => boolean } = {},
): { root: string; basis: string } | { refusal: string } {
	const hostile = opts.hostile ?? copyHostile;
	if (!forbiddenIntegrationsRoot(preferred) && !hostile(preferred)) return { root: preferred, basis: "preferred=copy-ok" };
	for (const candidate of opts.fallbacks ?? ["/var/tmp"]) {
		if (forbiddenIntegrationsRoot(candidate)) continue;
		let isDir = false;
		try { isDir = statSync(candidate).isDirectory(); } catch { isDir = false; }
		if (isDir && !hostile(candidate)) return { root: candidate, basis: `moved-off-copy-hostile=${candidate}` };
	}
	const why = forbiddenIntegrationsRoot(preferred)
		? `${preferred} is inside /tmp, which the integrations guard refuses`
		: `${preferred} is copy-hostile (a directory copy fails with ENOTSUP, as on the ovnfs mount)`;
	return {
		refusal: `the preferred scratch root ${why} and no copy-friendly local root outside /tmp is available; `
			+ "set TMPDIR to a local directory, or set OMP_KIT_TEST_WORK_ROOT to an owned directory under the case workspace on local disk",
	};
}

/** Default root lookup; creating a child in it still requires ownedTmp. */
/** GATETMPBIRTH1 (ompkit-d05jm): TMPDIR can point into a checkout whose filesystem reports no directory
 * birthtime (the fresh gate's repo-local TMPDIR on an ovnfs mount), which makes the fixture fallback
 * collapse back onto a root the mutation engine refuses. Choose the first temp root whose real path
 * reports a birthtime; keep TMPDIR when it does. */
/** The caller's explicit TMPDIR (no birthtime fallback), for callers that must honor it. */
export function rawTmpdir(): string {
	return tmpdir();
}

export function ownedTmpRoot(preferred: string = tmpdir()): string {
	const reportBirthtime = (candidate: string): boolean => {
		try {
			return lstatSync(realpathSync(candidate), { bigint: true }).birthtimeNs !== 0n;
		} catch {
			return false;
		}
	};
	if (reportBirthtime(preferred)) return preferred;
	for (const candidate of ["/tmp", "/var/tmp"]) {
		if (reportBirthtime(candidate)) return candidate;
	}
	return preferred;
}

export interface OwnedTmp {
	/** Absolute path of the owned directory. */
	readonly path: string;
	/** Which disk the dir landed on: `preferred=<fs>`, `default=tmpdir`, or `moved-off-<fs>=...`. */
	readonly rootBasis: string;
	/** Removes the directory tree; idempotent. Throws if the tree still cannot be removed. */
	cleanup(): void;
}

export const LABEL_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** Same accept set as the owner parser's `bead` field (src/scratch.ts AGENT_PATTERN). */
const BEAD_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SUFFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const CREATE_ATTEMPTS = 16;
const HOOKED_SIGNALS = ["SIGHUP", "SIGINT", "SIGTERM"] as const;

const liveDirs = new Set<string>();
let hooksInstalled = false;

/** Gives the owner rwx on `dir` and every real directory under it; symlinks are never followed or changed. */
export function makeDirsWritable(dir: string): void {
	const stat = lstatSync(dir, { throwIfNoEntry: false });
	if (stat === undefined || !stat.isDirectory()) return;
	chmodSync(dir, (stat.mode & 0o7777) | 0o700);
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) makeDirsWritable(join(dir, entry.name));
	}
}

/** Removes the tree at `dir`. A tree holding a non-writable dir (an install's 0555 `releases/<v>`) cannot be
 * emptied, so on failure every dir inside is made owner-writable and the removal is tried once more. */
function removeTree(dir: string): void {
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		makeDirsWritable(dir);
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Removes every directory an `ownedTmp()` call still owns; best effort, so one failure never stops the rest. */
export function cleanupAllOwnedTmp(): void {
	for (const dir of liveDirs) {
		try {
			removeTree(dir);
			liveDirs.delete(dir);
		} catch { /* left with its .owner for the reaper */ }
	}
}

function onSignal(signal: NodeJS.Signals): void {
	cleanupAllOwnedTmp();
	if (process.listenerCount(signal) > 1) return;
	process.removeListener(signal, onSignal);
	process.kill(process.pid, signal);
}

function installHooks(): void {
	if (hooksInstalled) return;
	hooksInstalled = true;
	process.on("exit", cleanupAllOwnedTmp);
	for (const signal of HOOKED_SIGNALS) process.on(signal, onSignal);
}

function suffix(): string {
	let out = "";
	while (out.length < 6) {
		for (const byte of randomBytes(8)) {
			if (byte < 252 && out.length < 6) out += SUFFIX_ALPHABET[byte % 36];
		}
	}
	return out;
}

function ownerRepo(): string {
	try {
		const cwd = process.cwd();
		return /[\t\r\n]/.test(cwd) ? "/" : cwd;
	} catch {
		return "/";
	}
}

export function ownedTmp(label: string, opts: { root?: string; bead?: string; autoCleanup?: boolean; processStart?: string; hostile?: (root: string) => boolean; fallbacks?: readonly string[] } = {}): OwnedTmp {
	if (typeof label !== "string" || !LABEL_PATTERN.test(label)) throw new Error(`kitlib tmp: label '${String(label)}' is invalid; want ^[a-z0-9][a-z0-9-]{0,47}$`);
	if (opts.bead !== undefined && !BEAD_PATTERN.test(opts.bead)) throw new Error(`kitlib tmp: bead '${opts.bead}' is invalid; want 1-64 chars of A-Za-z0-9._-`);
	if (opts.processStart !== undefined && (typeof opts.processStart !== "string" || opts.processStart.trim() === "" || /[\t\r\n]/.test(opts.processStart)))
		throw new Error(`kitlib tmp: processStart '${String(opts.processStart)}' must be one non-empty line`);
	const processStart = opts.processStart ?? incarnationSync(safePid(process.pid))?.start;
	// Only the default root moves: an explicit root is a promise the dir is created exactly
	// there, and callers that own a network-mount hazard resolve it before calling.
	const resolved = opts.root === undefined
		? localScratchRoot(ownedTmpRoot(), { hostile: opts.hostile, fallbacks: opts.fallbacks })
		: { root: opts.root, basis: "explicit" };
	const root = resolved.root;
	if (!statSync(root).isDirectory()) throw new Error(`kitlib tmp: root '${root}' is not a directory`);
	const autoCleanup = opts.autoCleanup !== false;
	if (autoCleanup) installHooks();
	const created = new Date().toISOString();
	const lines = [`pid=${process.pid}`, `label=${label}`, `repo=${ownerRepo()}`];
	if (processStart === undefined || processStart === null) lines.push(`created=${created}`);
	else lines.push(`process_start=${processStart}`, `created_at=${created}`, `argv0=${process.execPath}`);
	if (opts.bead !== undefined) lines.push(`bead=${opts.bead}`);
	let path = "";
	for (let attempt = 0; path === ""; attempt++) {
		const candidate = join(root, `${label}.${process.pid}.${suffix()}`);
		try {
			mkdirSync(candidate, { mode: 0o700 });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt + 1 >= CREATE_ATTEMPTS) throw error;
			continue;
		}
		// NFSSCRATCHOWN1 (ompkit-ok8mp): two concurrent mkdir calls can both succeed on NFS/ovnfs,
		// so the exclusive .owner write is the one ownership claim. A refused claim leaves the live
		// owner's directory and bytes untouched and retries a fresh suffix.
		const owner = join(candidate, ".owner");
		try {
			writeFileSync(owner, `${lines.join("\n")}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EEXIST") {
				if (attempt + 1 >= CREATE_ATTEMPTS) throw error;
				continue;
			}
			try {
				rmdirSync(candidate);
			} catch { /* not empty or already owned: leave it */ }
			throw error;
		}
		try {
			chmodSync(candidate, 0o700);
			chmodSync(owner, 0o600);
		} catch (error) {
			rmSync(candidate, { recursive: true, force: true });
			throw error;
		}
		path = candidate;
	}
	if (autoCleanup) liveDirs.add(path);
	return {
		path,
		rootBasis: resolved.basis,
		cleanup(): void {
			removeTree(path);
			liveDirs.delete(path);
		},
	};
}

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Stats } from "node:fs";
import { constants as osConstants } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/**
 * STABLETCC1 (ompkit-ck2av, Joshua 2026-11-23: "i keep approving the omp-kit message - that should be something ya'll handle").
 *
 * macOS keeps its consent to open a network volume (the ovnfs checkouts mount) per client, and for a command-line tool with no
 * app bundle the client is the executable's PATH (the TCC log reads `static code for: identifier <path>, type: 1`). Every
 * launchd job of the kit ran `~/.local/bin/omp-kit service run <job>`, which the kernel resolves to
 * `~/.local/opt/omp-kit/releases/<version>/bin/omp-kit`, so every release was a new client and re-asked. Children inherit the
 * answer of the process launchd started (the log attributes a child's request to that responsible process), so the fix is
 * one executable at one path that never changes: this launcher. It is a copy of the active release binary kept at
 * `<prefix>/service/omp-kit-svc`, replaced in place at every `service install`; the code requirement of the grant
 * (identifier plus the Developer ID team) is the same for every release, so the grant outlives the replacement. When launchd
 * starts it, it starts `<prefix>/bin/omp-kit` (the active release) as a child with the same arguments and environment and
 * forwards signals and the exit status.
 */
export const SERVICE_LAUNCHER_NAME = "omp-kit-svc";

export function installPrefix(home: string, env: Record<string, string | undefined> = process.env): string {
	const configured = env.OMP_KIT_INSTALL_PREFIX;
	return configured !== undefined && isAbsolute(configured) ? configured : join(home, ".local", "opt", "omp-kit");
}

export function serviceLauncherPath(prefix: string): string {
	return join(prefix, "service", SERVICE_LAUNCHER_NAME);
}

/** True when this process was started as the service launcher (its executable is named omp-kit-svc). */
export function isServiceLauncher(executablePath: string): boolean {
	return basename(executablePath) === SERVICE_LAUNCHER_NAME;
}

function sha256File(path: string): string {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export interface EnsuredLauncher { path: string; changed: boolean; source: string }

/** The pid in `.omp-kit-svc.<pid>.tmp` or `omp-kit-svc.source.<pid>.tmp`, or null for any other name. */
function temporaryPid(name: string): number | null {
	const stem = [`.${SERVICE_LAUNCHER_NAME}.`, `${SERVICE_LAUNCHER_NAME}.source.`].find(prefix => name.startsWith(prefix));
	if (stem === undefined || !name.endsWith(".tmp")) return null;
	const digits = name.slice(stem.length, name.length - ".tmp".length);
	return digits.length > 0 && digits.length < 10 && [...digits].every(char => char >= "0" && char <= "9") ? Number(digits) : null;
}

/** A crash between the copy and the rename leaves a full binary copy under a pid-named temporary; remove those whose pid is gone. */
function removeDeadTemporaries(directory: string): void {
	for (const name of readdirSync(directory)) {
		const pid = temporaryPid(name);
		if (pid === null || pid === process.pid) continue;
		try { process.kill(pid, 0); continue; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue; }
		rmSync(join(directory, name), { force: true });
	}
}

/**
 * Make `<prefix>/service/omp-kit-svc` a byte-identical copy of the active release binary. Idempotent: a record next to it
 * names the release binary it was copied from, and an unchanged source, size and record leave it alone. The copy goes to a
 * temporary name in the same directory and is renamed over the launcher, so a running launcher keeps its image and the path
 * is never absent. Throws when there is no active release binary or the copy does not verify.
 */
export function ensureServiceLauncher(prefix: string): EnsuredLauncher {
	const active = join(prefix, "bin", "omp-kit");
	const source = realpathSync(active);
	const releases = realpathSync(join(prefix, "releases"));
	const rel = relative(releases, source);
	if (rel.startsWith("..") || isAbsolute(rel) || basename(source) !== "omp-kit" || basename(dirname(source)) !== "bin") {
		throw new Error(`SERVICE_LAUNCHER_SOURCE_INVALID: ${active} resolves to ${source}, not a release bin/omp-kit under ${releases}`);
	}
	const directory = join(prefix, "service");
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const target = join(directory, SERVICE_LAUNCHER_NAME);
	const record = `${target}.source`;
	let current = false;
	try {
		const info = lstatSync(target);
		current = info.isFile() && !info.isSymbolicLink() && info.size === statSync(source).size && (info.mode & 0o111) !== 0
			&& readFileSync(record, "utf8").trim() === source;
	} catch { current = false; }
	if (current) return { path: target, changed: false, source };
	removeDeadTemporaries(directory);
	const temporary = join(directory, `.${SERVICE_LAUNCHER_NAME}.${process.pid}.tmp`);
	const temporaryRecord = `${record}.${process.pid}.tmp`;
	try {
		copyFileSync(source, temporary);
		chmodSync(temporary, 0o755);
		if (sha256File(temporary) !== sha256File(source)) throw new Error("SERVICE_LAUNCHER_COPY_MISMATCH: the copied launcher differs from the release binary");
		renameSync(temporary, target);
		writeFileSync(temporaryRecord, `${source}\n`, { mode: 0o600 });
		renameSync(temporaryRecord, record);
	} catch (error) {
		rmSync(temporary, { force: true });
		rmSync(temporaryRecord, { force: true });
		throw error;
	}
	return { path: target, changed: true, source };
}

/**
 * SERVICEUPTAKE1 (ompkit-4kzgr): what the scheduled launcher would actually execute, measured from bytes rather than from
 * `--version` (the launcher resolves its version from disk, so its own string cannot prove which build ran). ABSENT means
 * no launcher exists, so no scheduled job can be stale; UNKNOWN means the bytes or the active release could not be read,
 * which is a refusal to claim currency, never a pass.
 */
export type LauncherUptake = "OK" | "STALE" | "UNKNOWN" | "ABSENT";
export interface LauncherState {
	path: string;
	/** Bytes of the scheduled launcher; null when absent or unreadable. */
	sha256: string | null;
	/** The release binary the launcher records as its source; null when the record is missing. */
	source: string | null;
	/** Bytes of the release binary that is active right now (`<prefix>/bin/omp-kit`); null when unreadable. */
	activeSha256: string | null;
	uptake: LauncherUptake;
}

function sha256OrNull(path: string): string | null {
	try { return sha256File(path); } catch { return null; }
}

/**
 * Measure the scheduled launcher against the active release. Refreshing is `ensureServiceLauncher`'s job; this only reads,
 * so a caller that skips the refresh (an update job that was SKIPPED or interrupted) still records what is really running.
 */
export function observeServiceLauncher(prefix: string): LauncherState {
	const path = serviceLauncherPath(prefix);
	const source = (() => { try { return readFileSync(`${path}.source`, "utf8").trim() || null; } catch { return null; } })();
	const activeSha256 = sha256OrNull(join(prefix, "bin", "omp-kit"));
	let info: Stats | null = null;
	try { info = lstatSync(path); } catch (error) {
		// Only a genuinely missing path is ABSENT. A permission or I/O refusal is UNKNOWN: it cannot be read, so it cannot
		// be vouched for, and calling it absent would report a launcher that may exist as nothing to worry about.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { path, sha256: null, source, activeSha256, uptake: "UNKNOWN" };
	}
	if (info === null) return { path, sha256: null, source, activeSha256, uptake: "ABSENT" };
	// A symlink or a directory at the launcher path is not "nothing is scheduled": the scheduled job would follow it or
	// fail on it, so the bytes it would execute are unknown to this measurement. `ensureServiceLauncher` already treats a
	// symlink as not current; reporting one as ABSENT here read as a pass and hid it (review of ompkit-4kzgr, P3).
	const sha256 = info.isFile() ? sha256OrNull(path) : null;
	if (sha256 === null || activeSha256 === null) return { path, sha256, source, activeSha256, uptake: "UNKNOWN" };
	return { path, sha256, source, activeSha256, uptake: sha256 === activeSha256 ? "OK" : "STALE" };
}

/** The release the launcher starts: the active release binary, `<prefix>/bin/omp-kit`, beside the launcher's own directory. */
export function launcherChildPath(executablePath: string): string {
	return join(dirname(dirname(resolve(executablePath))), "bin", "omp-kit");
}

/** The launcher's own exit status for a finished child: its code, or 128 plus the signal number when a signal ended it. */
export function launcherExitStatus(code: number, signal: string | null | undefined): number {
	if (signal === null || signal === undefined) return code;
	const number = (osConstants.signals as Record<string, number>)[signal];
	return 128 + (typeof number === "number" ? number : 0);
}


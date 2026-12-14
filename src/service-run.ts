import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { loadGate } from "./infra.ts";
import { SERVICE_LAUNCHER_NAME } from "./service-launcher.ts";
import { randomUUID } from "node:crypto";
import { constants as sqliteConstants, Database } from "bun:sqlite";
import { incarnationSync, isDead, normalizeStart, probeIncarnationSync, type ProbeSeamSync } from "./kitlib/proc.ts";

/**
 * SVC1 single-flight: one running job per name. The second overlapping run
 * exits SKIPPED-OVERLAP (exit code below) instead of doubling the work.
 * Wiring (service run) maps OVERLAP to that verdict; this module owns the
 * lock mechanics only.
 */

export const OVERLAP_EXIT = 4;
/**
 * CC14 daemon one-instance lock. A daemon (`service run cc`) holds an open
 * SQLite IMMEDIATE transaction on `<jobs>/<name>.lock` for its whole life;
 * the kernel releases the file lock with the fd on death (even SIGKILL), so
 * no stale lock can strand the next start. A second concurrent holder gets
 * HELD, which the run wiring maps to exit 75 ALREADY_RUNNING. Fail-closed:
 * any unusable directory, unsafe file, or busy database is HELD, never a
 * grant. This module owns the lock mechanics only.
 */
export const DAEMON_HELD_EXIT = 75;
export type DaemonAcquire = { status: "ACQUIRED"; lock: RunLock } | { status: "HELD" };
const DAEMON_JOB_PATTERN = /^[A-Za-z0-9._-]+$/;
export function acquireDaemonLock(jobsDir: string, job: string): DaemonAcquire {
	if (!DAEMON_JOB_PATTERN.test(job) || job === "." || job === "..") return { status: "HELD" };
	try {
		mkdirSync(jobsDir, { recursive: true, mode: 0o700 });
	} catch {
		return { status: "HELD" };
	}
	const path = join(jobsDir, `${job}.lock`);
	// Only the creator opens a raw fd, and closes it before SQLite can lock.
	// POSIX close(any fd for an inode) drops this process's fcntl locks on it,
	// including a different Database connection's reservation after a refusal.
	let db: Database | undefined;
	try {
		try {
			const created = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
			closeSync(created);
		} catch (error) {
			if (!(error !== null && typeof error === "object" && "code" in error && error.code === "EEXIST")) throw error;
		}
		const opened = lstatSync(path);
		if (!opened.isFile() || opened.nlink !== 1 || (opened.mode & 0o077) !== 0
			|| (process.getuid !== undefined && opened.uid !== process.getuid())) return { status: "HELD" };
		// Let SQLite own every descriptor for an existing inode so its VFS can
		// defer closes while another local connection holds a transaction.
		db = new Database(path, sqliteConstants.SQLITE_OPEN_READWRITE | sqliteConstants.SQLITE_OPEN_NOFOLLOW);
		const current = lstatSync(path);
		if (current.dev !== opened.dev || current.ino !== opened.ino || !current.isFile()) throw new Error("Daemon lock inode changed");
		db.exec("PRAGMA busy_timeout = 0");
		try {
			db.exec("BEGIN IMMEDIATE");
			const locked = lstatSync(path);
			if (locked.dev !== opened.dev || locked.ino !== opened.ino || !locked.isFile()) throw new Error("Daemon lock inode changed");
		} catch {
			try { db.close(); } catch { /* Close also rolls back if identity changed after BEGIN. */ }
			db = undefined;
			return { status: "HELD" };
		}
	} catch {
		if (db !== undefined) {
			try { db.close(); } catch { /* Best effort; the failed handle holds no lock. */ }
			db = undefined;
		}
		return { status: "HELD" };
	}
	if (db === undefined) return { status: "HELD" };
	const held = db;
	let released = false;
	return { status: "ACQUIRED", lock: { release: () => {
		if (released) return;
		released = true;
		try { held.exec("ROLLBACK"); } catch { /* Lock effects are unknown, never permission to steal. */ }
		try { held.close(); } catch { /* Close failure leaves the fd to process exit. */ }
	} } };
}

export interface RunLock {
	release(): void;
}

export type AcquireResult =
	| { status: "ACQUIRED"; lock: RunLock }
	| { status: "OVERLAP"; holderPid: number | null; holderAgeMs: number | null };

export interface RunClaim {
	pid: number;
	startedAt: number;
	token: string;
	/** The holder's process start (`ps -o lstart=`), so a reused pid is not the holder; null for a legacy claim. */
	processStart: string | null;
}

/** Only ESRCH proves death. EPERM and every other failed probe are unknown. */
function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return !(error !== null && typeof error === "object" && "code" in error && error.code === "ESRCH");
	}
}

function readClaim(dir: string): RunClaim | null {
	try {
		if (!lstatSync(dir).isDirectory() || !lstatSync(join(dir, "pid")).isFile()) return null;
		const value: unknown = JSON.parse(readFileSync(join(dir, "pid"), "utf8"));
		if (value === null || typeof value !== "object" || Array.isArray(value)
			|| !("pid" in value) || typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid < 1
			|| !("startedAt" in value) || typeof value.startedAt !== "number" || !Number.isSafeInteger(value.startedAt)
			|| !("token" in value) || typeof value.token !== "string" || value.token.length === 0) return null;
		// A legacy claim named no process start; a present but unreadable one is malformed, not legacy.
		const start: unknown = "processStart" in value ? value.processStart : null;
		if (start !== null && (typeof start !== "string" || normalizeStart(start) === "")) return null;
		return { pid: value.pid, startedAt: value.startedAt, token: value.token, processStart: start === null ? null : normalizeStart(start) };
	} catch {
		return null;
	}
}

/**
 * A persistent SQLite inode supplies the kernel's cross-process writer lock.
 * No SQL state or schema: reserve the single writer, then ROLLBACK only to release it.
 * COMMIT can fail behind readers after filesystem effects; readers need not block this mutex.
 * Never unlink the gate, which would split existing and incoming waiters.
 */
function mutateClaim<T>(jobsDir: string, job: string, mutation: () => T): T | null {
	let fd: number | undefined;
	let db: Database | undefined;
	try {
		if (!lstatSync(jobsDir).isDirectory()) return null;
		const path = join(jobsDir, `${job}.gate.sqlite`);
		fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
		const opened = fstatSync(fd);
		if (!opened.isFile() || opened.nlink !== 1 || (opened.mode & 0o077) !== 0
			|| (process.getuid !== undefined && opened.uid !== process.getuid())) return null;
		db = new Database(path);
		const current = lstatSync(path);
		if (current.dev !== opened.dev || current.ino !== opened.ino || !current.isFile()) return null;
		db.exec("PRAGMA busy_timeout = 0");
		db.exec("BEGIN IMMEDIATE");
		const result = mutation();
		db.exec("ROLLBACK");
		return result;
	} catch {
		if (db?.inTransaction) {
			try { db.exec("ROLLBACK"); } catch { /* Claim effects are unknown, never permission to steal. */ }
		}
		return null;
	} finally {
		db?.close();
		if (fd !== undefined) closeSync(fd);
	}
}

function removeLock(dir: string): void {
	try {
		unlinkSync(join(dir, "pid"));
	} catch { /* already gone is fine */ }
	try {
		rmdirSync(dir);
	} catch { /* left for the reaper; never throw on release paths */ }
}

/**
 * The holder is stale only when its recorded incarnation is provably dead: an
 * absent pid, a zombie, or the same pid running with a different process start
 * (a reused pid). Unknown liveness is never permission to steal; a legacy
 * claim that named no start falls back to the signal-0 death probe.
 */
function holderIsStale(holder: RunClaim, seam: ProbeSeamSync): boolean {
	if (holder.processStart !== null) {
		try {
			return isDead(probeIncarnationSync({ pid: holder.pid, start: holder.processStart }, seam));
		} catch {
			// An unsupported probe cannot borrow the claim: fall back to the signal-0 death rule.
		}
	}
	return !pidAlive(holder.pid);
}

/** This process's own start, recorded into the claim so a successor can tell a reused pid apart. */
function ownProcessStart(seam: ProbeSeamSync): string | null {
	try {
		return incarnationSync(process.pid, seam)?.start ?? null;
	} catch {
		// An unsupported or unreadable probe records a legacy claim, never a guess.
		return null;
	}
}

/**
 * Claim one job. Only a verified dead incarnation can be reclaimed; age is not
 * death, and a reused pid that is alive for another program is not the holder.
 * Missing, malformed and legacy claims remain OVERLAP until reconciled.
 */
export function acquireRunLock(jobsDir: string, job: string, nowMs: number = Date.now(), seam: ProbeSeamSync = {}): AcquireResult {
	const unknown: AcquireResult = { status: "OVERLAP", holderPid: null, holderAgeMs: null };
	if (!Number.isSafeInteger(nowMs)) return unknown;
	const start = ownProcessStart(seam);
	return mutateClaim(jobsDir, job, (): AcquireResult => {
		const dir = join(jobsDir, `${job}.lock`);
		try {
			mkdirSync(dir, { mode: 0o700 });
		} catch {
			const holder = readClaim(dir);
			if (holder === null) return unknown;
			if (!holderIsStale(holder, seam)) {
				return { status: "OVERLAP", holderPid: holder.pid, holderAgeMs: nowMs - holder.startedAt };
			}
			removeLock(dir);
			try { mkdirSync(dir, { mode: 0o700 }); } catch { return unknown; }
		}
		const owner = lstatSync(dir);
		const claim: RunClaim = { pid: process.pid, startedAt: nowMs, token: randomUUID(), processStart: start };
		try {
			writeFileSync(join(dir, "pid"), JSON.stringify(claim), { mode: 0o600, flag: "wx" });
		} catch {
			// Do not remove a claim that appeared without our exclusive creation.
			try { rmdirSync(dir); } catch { /* Unknown contents stay untouched. */ }
			return unknown;
		}
		let released = false;
		return { status: "ACQUIRED", lock: { release: () => {
			if (released) return;
			const result = mutateClaim(jobsDir, job, () => {
				const current = readClaim(dir);
				if (current === null || claimIncarnation(current) !== claimIncarnation(claim)) return true;
				const identity = lstatSync(dir);
				if (identity.dev !== owner.dev || identity.ino !== owner.ino) return true;
				removeLock(dir);
				return true;
			});
			if (result !== null) released = true;
		} } };
	}) ?? unknown;
}

/** Read the current claim for the gate/body and delegated-child admission checks. */
export function readRunClaim(jobsDir: string, job: string): RunClaim | null {
	return readClaim(join(jobsDir, `${job}.lock`));
}

/** Per-acquisition identity, not a wall-clock claim about kernel process birth. */
export function claimIncarnation(claim: RunClaim): string {
	return `${claim.pid}:${claim.startedAt}:${claim.token}`;
}

/**
 * SVCLAUNCHHOME1: the admitting run's own ground. A launcher provably serving
 * another HOME/state root is not a competing launcher for this run; anything
 * of unknown ownership still competes (fail closed).
 */
export interface ServiceLauncherScope {
	home: string;
	stateRoot: string;
}

/**
 * True when the launcher may share this run's HOME/state root — or when that
 * cannot be told. Probes the candidate's open files with lsof (cwd plus every
 * mapped path): a live footprint touching nothing under our HOME or state root
 * proves another HOME. A shared cwd proves nothing (parallel fixture runs share
 * the repository cwd while each serves its own HOME). lsof missing, failing,
 * oversized, or silent on cwd keeps the launcher (fail closed). Never throws.
 */
function launcherSharesScope(run: (args: readonly string[]) => { code: number; stdout: string }, pid: number, scope: ServiceLauncherScope): boolean {
	let homeReal: string, stateReal: string;
	try {
		homeReal = realpathSync(scope.home);
		stateReal = realpathSync(scope.stateRoot);
	} catch { return true; }
	let probed: { code: number; stdout: string };
	try {
		probed = run(["lsof", "-p", String(pid), "-F", "fn"]);
	} catch { return true; }
	if (probed.stdout.length > 1 << 20) return true;
	if (probed.code !== 0) {
		// A launcher seen by ps can exit before lsof reads it (a 1 ms run cap does). A pid ps no longer lists
		// is not a competitor; any other lsof failure keeps the launcher (fail closed).
		try {
			const alive = run(["ps", "-p", String(pid), "-o", "pid="]);
			return !(alive.code !== 0 && alive.stdout.trim() === "");
		} catch { return true; }
	}
	let fd = "";
	let cwd: string | null = null;
	const names: string[] = [];
	for (const line of probed.stdout.split("\n")) {
		if (line.startsWith("f")) fd = line.slice(1);
		else if (line.startsWith("n") && line.length > 1) {
			const name = line.slice(1);
			if (fd === "cwd") { if (cwd === null) cwd = name; }
			else names.push(name);
		}
	}
	if (cwd === null) return true;
	if (cwd === homeReal || cwd === stateReal || cwd.startsWith(homeReal + "/") || cwd.startsWith(stateReal + "/")) return true;
	if (names.some(path => path === homeReal || path === stateReal
		|| path.startsWith(homeReal + "/") || path.startsWith(stateReal + "/"))) return true;
	return false;
}

export interface ServiceLauncherMember {
	pid: number;
	command: string;
}

export type ServiceLauncherObservation =
	| { launchers: ServiceLauncherMember[] }
	| { failure: string };

/**
 * ompkit-bj08.5 [d]: observe the live launchers of one service job — every
 * process whose argv runs `service run <job>` — through a `ps` snapshot.
 * Exact-token match on the three argv tokens (never substring: `fleet-watch`
 * must not match `fleet-watcher`, per the OMP_TOKEN lesson in services.ts),
 * so job names with regex metacharacters need no escaping. Observed rows
 * are normalized to `service run <job>` for the keeper comparison; a live
 * second launcher shares the command but not the keeper pid, so the
 * admission's excess check fires. ps lines are capped at 4096 chars and
 * unparseable rows are skipped, never assumed. Failure is explicit (the
 * caller must fail closed: an unobservable launcher set confirms
 * nothing). Never throws.
 *
 * SVCLAUNCHHOME1: with a scope, a candidate provably serving another
 * HOME/state root (lsof-observed cwd and open files touching nothing of
 * ours) is not a competitor for this run and is dropped. The admitting
 * process itself is always kept; anything of unknown ownership is kept
 * (fail closed).
 */
export function observeServiceLaunchers(run: (args: readonly string[]) => { code: number; stdout: string }, job: string, scope?: ServiceLauncherScope): ServiceLauncherObservation {
	let stdout: string;
	try {
		const result = run(["ps", "-axo", "pid=,args="]);
		if (result.code !== 0) return { failure: `ps exited ${result.code}: launcher set unobservable` };
		stdout = result.stdout;
	} catch (error) {
		return { failure: `ps probe threw: ${error instanceof Error ? error.message : String(error)}` };
	}
	const command = `service run ${job}`;
	const launchers: ServiceLauncherMember[] = [];
	for (const raw of stdout.split("\n")) {
		const line = raw.length > 4096 ? raw.slice(0, 4096) : raw;
		const tokens = line.trim().split(/\s+/);
		if (tokens.length < 4) continue;
		const pid = Number(tokens[0]);
		if (!Number.isSafeInteger(pid)) continue;
		// STABLETCC1: the stable service launcher (omp-kit-svc) only parents the real `service run <job>` process and shares its
		// arguments; counting it would read every run as a second launcher of the job.
		if (basename(tokens[1] ?? "") === SERVICE_LAUNCHER_NAME) continue;
		for (let i = 1; i + 2 < tokens.length; i++) {
			if (tokens[i] === "service" && tokens[i + 1] === "run" && tokens[i + 2] === job) {
				if (scope === undefined || pid === process.pid || launcherSharesScope(run, pid, scope)) launchers.push({ pid, command });
				break;
			}
		}
	}
	return { launchers };
}

export const LOAD_GATE_FACTOR = 2.5;
export const SKIPPED_LOAD_EXIT = 4;

export type RunLoadGate =
	| { proceed: true }
	| { proceed: false; status: "SKIPPED-LOAD"; exit: number; detail: string };

/**
 * Jobs that measure load and must run under it. LOADWATCH1 (ompkit-1ra0d.110): on 2026-11-10 the gate below skipped
 * load-watch 452 times while load reached 385 on 32 cores, so the one job meant to see the overload went silent.
 * A load-watch sample costs ~50 ms of CPU.
 */
export const LOAD_GATE_EXEMPT_JOBS: Readonly<Record<string, true>> = {
	"load-watch": true,
	// AUTORELEASE1: the release service must issue on an ordinarily active fleet. [d] forbids waiting for a
	// quiet window, so the load gate never defers it; the single-issuer lease, not the machine load, is what
	// keeps two issuers from cutting twice.
	"release": true,
};

/**
 * SVC1 load gate: a service run starts only when the 1-minute load is at or
 * under 2.5x cores. Binds the contract's threshold (distinct from TOOL1's
 * 1.5x ladder gate) and shapes the skip verdict the run handler reports.
 */
export function gateRunLoad(load1: number, ncpu: number, job?: string): RunLoadGate {
	if (job !== undefined && LOAD_GATE_EXEMPT_JOBS[job] === true) return { proceed: true };
	const gate = loadGate(load1, ncpu, LOAD_GATE_FACTOR);
	if (gate.ok) return { proceed: true };
	return { proceed: false, status: "SKIPPED-LOAD", exit: SKIPPED_LOAD_EXIT,
		detail: `SKIPPED-LOAD: ${gate.reason} No work was done; retry when quiet.` };
}

/**
 * Per-job run time caps (ms). Interval jobs cap below their cadence so a
 * hung run dies before the next scheduled start; one-shots get headroom.
 * Initial values; tune from receipts, never past the interval.
 */
export const RUN_TIME_CAPS_MS: Record<string, number> = {
	"omp-watch": 300_000,
	"scratch-reaper": 1_800_000,
	"kit-update": 600_000,
	"fleet-lessons": 1_800_000,
	"load-watch": 45_000,
	"cache-retain": 120_000,
	"gate-rationalize": 600_000,
	"cc-compress": 3_600_000,
	// CCRETAINSVC1: 30 min each for row deletion and incremental vacuum, plus planning and receipts.
	"cc-retain": 9_000_000,
	"skill-mine": 1_800_000,
	"autocut": 3_300_000,
	// AUTORELEASE1: one release attempt runs exactly one main-role qualification (four remote shards of
	// ~150 files at ~250-265 s each, so ~1,060 s worst case -- RELEASE_QUALIFICATION_COST_MS) plus
	// selection, signing, notarization and publication. 55 min ends before the next hourly tick and sits
	// far above that measured cost, so a slow shard is not mistaken for a hung release.
	"release": 3_300_000,
	"tool-update": 600_000,
	// LOOPCLOSE1: daily, like skill-mine; 30 min for live readback and tracker work
	// on service incidents or lifecycle gaps, far below the 24 h cadence.
	"loop-close": 1_800_000,
};

export interface SpawnHandle {
	readonly pid: number | null;
	wait(): Promise<{ code: number | null; out: string }>;
	kill(): void;
	/** True only while this owned leader has not exited; descendants alone do not identify it. */
	alive?(): boolean;
}

export interface CapExec {
	spawn(argv: readonly string[], opts: { cwd: string; env: Record<string, string> }): SpawnHandle;
	sleep(ms: number): Promise<void>;
	now(): number;
}

export type CappedRun =
	| { status: "OK"; exit: number; elapsedMs: number; out: string }
	| { status: "FAILED"; exit: number | null; elapsedMs: number; out: string }
	| { status: "TIMEOUT"; exit: null; elapsedMs: number; out: string };

/**
 * SVC1 finite-run cap: terminate the owned process group at capMs and bound
 * reaping/output cleanup. Injected executors retain deterministic clock tests;
 * the default executor owns all descendants which retain its POSIX group.
 */
export async function runWithCap(input: {
	argv: readonly string[];
	cwd: string;
	env: Record<string, string>;
	capMs: number;
	exec?: CapExec;
}): Promise<CappedRun> {
	const exec = input.exec ?? bunCapExec();
	const started = exec.now();
	const handle = exec.spawn(input.argv, { cwd: input.cwd, env: input.env });
	const outcome = await Promise.race([
		handle.wait().then(result => ({ kind: "done" as const, code: result.code, out: result.out })),
		exec.sleep(input.capMs).then(() => ({ kind: "timeout" as const, code: null as number | null, out: "" })),
	]);
	const elapsedMs = exec.now() - started;
	if (outcome.kind === "timeout") {
		handle.kill();
		const killed = await handle.wait();
		return { status: "TIMEOUT", exit: null, elapsedMs, out: killed.out };
	}
	if (outcome.code === 0) return { status: "OK", exit: 0, elapsedMs, out: outcome.out };
	return { status: "FAILED", exit: outcome.code, elapsedMs, out: outcome.out };
}

export interface CapOutputOptions {
	/** False streams without retaining a second copy of potentially large build logs. */
	captureOutput?: boolean;
	onOutput?(stream: "stdout" | "stderr", text: string): void;
}

/**
 * Finite pipe-based jobs own a fresh POSIX group by default. Native PTYs and
 * long-lived service launchers have separate lifecycle owners, not this adapter.
 */
export function bunCapExec(options: CapOutputOptions = {}): CapExec {
	return {
		spawn: (argv, opts) => {
			const ownsGroup = process.platform === "darwin" || process.platform === "linux";
			const child = Bun.spawn([...argv], { cwd: opts.cwd, env: opts.env, stdout: "pipe", stderr: "pipe", detached: ownsGroup });
			const streams = [Readable.fromWeb(child.stdout), Readable.fromWeb(child.stderr)];
			const output = ["", ""];
			// Node's stream bridge drains both pipes immediately and destroy()
			// cancels their actual readers, including an outstanding read.
			const drained = Promise.all(streams.map((stream, index) => {
				stream.setEncoding("utf8").on("data", chunk => {
					if (options.captureOutput !== false) output[index] += chunk;
					options.onOutput?.(index === 0 ? "stdout" : "stderr", chunk);
				});
				return finished(stream).catch(() => { /* expected when cancellation destroys the pipe */ });
			}));
			let settled = false, cleanup: Promise<void> | undefined;
			const { promise: stopped, resolve: resolveStopped } = Promise.withResolvers<void>();
			const signal = (name: "SIGTERM" | "SIGKILL") => {
				// Only the group/PID created above; never a discovered peer.
				try { process.kill(ownsGroup ? -child.pid : child.pid, name); } catch { /* already exited */ }
			};
			const stop = (): Promise<void> => cleanup ??= (async () => {
				signal("SIGTERM");
				await Bun.sleep(100);
				// The leader exiting does not imply descendants released their
				// group or inherited FDs. Escalate even after child.exited.
				signal("SIGKILL");
				let timer: NodeJS.Timeout | undefined;
				try {
					await Promise.race([
						Promise.all([child.exited, drained]),
						new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); }),
					]);
				} finally {
					clearTimeout(timer);
					for (const stream of streams) stream.destroy();
					resolveStopped();
				}
			})();
			const kill = () => { if (!settled) void stop(); };
			process.once("SIGTERM", kill);
			process.once("SIGINT", kill);
			const exited = child.exited.then(async code => {
				// A reaped leader can still leave descendants holding its group.
				if (ownsGroup && !cleanup && pidAlive(-child.pid)) await stop();
				return code;
			});
			const result = Promise.race([
				Promise.all([exited, drained]).then(([code]) => code),
				stopped.then(() => child.exitCode),
			]).then(async code => {
				// Even early EOF is not proof that a TERM-ignoring process
				// exited. Finish escalation before relinquishing group ownership.
				if (cleanup) await cleanup;
				settled = true;
				process.off("SIGTERM", kill);
				process.off("SIGINT", kill);
				return { code, out: options.captureOutput === false ? "" : `${output[0]}\n${output[1]}` };
			});
			return { pid: child.pid, wait: () => result, kill, alive: () => !settled && child.exitCode === null };
		},
		sleep: (ms) => new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, ms);
			// A completed finite run must not be kept alive by its cap.
			timer.unref();
		}),
		now: () => Date.now(),
	};
}

export type JobOffSwitch = { disabled: true; reason: string | null } | { disabled: false };

/**
 * SVC1 off switch: a `<job>.off` marker beside the job state means no run and
 * no receipt. Any existing entry disables (fail toward no-run); a regular
 * file's trimmed content names the reason. The run handler checks this first.
 */
export function readJobOff(offPath: string): JobOffSwitch {
	let stat;
	try {
		stat = lstatSync(offPath);
	} catch {
		return { disabled: false };
	}
	if (!stat.isFile()) return { disabled: true, reason: null };
	let reason: string | null = null;
	try {
		const text = readFileSync(offPath, "utf8").trim();
		if (text.length > 0) reason = text.split("\n")[0] ?? null;
	} catch { /* unreadable file still disables; reason stays null */ }
	return { disabled: true, reason };
}

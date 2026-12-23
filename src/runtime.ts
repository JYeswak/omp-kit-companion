import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { releaseRoot, resolveBundledScript, resolveOmpIdentity, type OmpIdentity } from "./paths.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { parseOwnerFile } from "./scratch.ts";
import type { WriteFence } from "./operator-snapshot.ts";
import { ompSourceCacheRoot } from "./omp-source-cache.ts";
import { readTestCaseReports, type TestCaseReportCapture } from "./test-case-report.ts";

export type BundledRunExecution = {
	argv: readonly string[];
	cwd: string;
	launched: boolean;
	exit_code: number | null;
	signal: string | null;
	interrupted: boolean;
	/** Successful pipe EOF, independent of producer success or runner interruption. */
	stdout_complete: boolean;
	stderr_complete: boolean;
	/** Identities of the available decoded UTF-8 text, not the original pipe bytes. */
	stdout_capture: { bytes: number; sha256: string };
	stderr_capture: { bytes: number; sha256: string };
};

export interface BundledRunResult {
	code: number;
	stdout: string;
	stderr: string;
	in_flight_stage?: { name: string; started_at: number; started_at_ms: number } | null;
	execution?: BundledRunExecution;
	case_reports?: TestCaseReportCapture;
	/** Runner-generated diagnostic, never child pipe bytes; excluded from stdout/stderr and their capture identities. */
	supervisor_note?: string;
}
export class BundledRunInterruptedError extends Error {
	constructor(readonly originalCause: unknown, readonly partialResult: BundledRunResult) {
		super(originalCause instanceof Error ? originalCause.message : String(originalCause));
		this.name = "BundledRunInterruptedError";
	}
}

const CHILD_ENV_KEYS = ["CI", "GITHUB_ACTIONS", "LANG", "LC_ALL", "LOGNAME", "NO_COLOR", "PATH", "SHELL", "USER",
	"UV_THREADPOOL_SIZE", "TOKIO_WORKER_THREADS", "RAYON_NUM_THREADS"] as const;
const PRIVATE_DIRS = ["home", "tmp", "xdg-config", "xdg-cache", "xdg-data", "xdg-state", "bun-install"] as const;

let cachedSystemTempRoots: readonly string[] | undefined;

function systemTempRoots(): readonly string[] {
	if (cachedSystemTempRoots) return cachedSystemTempRoots;
	if (process.platform === "darwin") {
		const result = Bun.spawnSync(["/usr/bin/getconf", "DARWIN_USER_TEMP_DIR"], {
			stdout: "pipe",
			stderr: "pipe",
			env: { PATH: "/usr/bin:/bin" },
		});
		if (result.exitCode !== 0) {
			throw new Error(`cannot locate macOS private temp root: ${result.stderr.toString().trim()}`);
		}
		const configuredRoot = result.stdout.toString().trim();
		if (!isAbsolute(configuredRoot)) throw new Error(`getconf returned a non-absolute temp root: ${configuredRoot}`);
		const roots = [realpathSync(configuredRoot)];
		try { roots.push(realpathSync("/private/tmp")); } catch {}
		cachedSystemTempRoots = roots;
		return roots;
	}
	if (process.platform === "linux") return cachedSystemTempRoots = [realpathSync("/tmp")];
	throw new Error(`unsupported platform for isolated runtime scratch: ${process.platform}`);
}


/** Validate a caller-supplied owned scratch root; exported for integration work-dir admission. */
export function callerScratchRoot(root: string, workspace: string): string {
	try {
		if (!isAbsolute(root)) throw new Error("absolute root required");
		const caller = realpathSync(resolve(workspace));
		const scratch = join(caller, "var", "agent-tmp");
		const rootInfo = lstatSync(root);
		const canonical = realpathSync(root);
		const inside = relative(scratch, canonical);
		if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || rootInfo.uid !== process.getuid?.()
			|| canonical !== resolve(root) || realpathSync(scratch) !== scratch
			|| inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error("workspace containment required");
		const marker = join(canonical, ".owner");
		const ownerInfo = lstatSync(marker);
		if (!ownerInfo.isFile() || ownerInfo.isSymbolicLink() || ownerInfo.uid !== rootInfo.uid || ownerInfo.size > 4096) throw new Error("owner marker required");
		const owner = parseOwnerFile(readFileSync(marker, "utf8"));
		if (!owner || !isAbsolute(owner.repo) || realpathSync(owner.repo) !== caller) throw new Error("owner workspace mismatch");
		return canonical;
	} catch {
		throw new Error("Invalid caller-owned scratch root: require an owned var/agent-tmp directory with a matching .owner marker");
	}
}

export function runtimeTempRoot(): string {
	if (process.env.OMP_KIT_TEST_WORK_ROOT !== undefined) {
		return callerScratchRoot(process.env.OMP_KIT_TEST_WORK_ROOT, process.env.OMP_KIT_CASE_CWD || process.env.GITHUB_WORKSPACE || process.cwd());
	}
	const roots = systemTempRoots();
	try {
		const root = realpathSync(tmpdir()); // tempsafe: resolves system temp to validate the runtime root, creates nothing
		const rootWithinSystemTemp = roots.some(systemRoot => {
			const fromSystemRoot = relative(systemRoot, root);
			return fromSystemRoot === "" || (fromSystemRoot !== ".." && !fromSystemRoot.startsWith(`..${sep}`) && !isAbsolute(fromSystemRoot));
		});
		if (statSync(root).isDirectory() && rootWithinSystemTemp) {
			const home = process.env.HOME;
			if (!home || !isAbsolute(home)) return root;
			try {
				const fromHome = relative(realpathSync(home), root);
				if (fromHome === ".." || fromHome.startsWith(`..${sep}`) || isAbsolute(fromHome)) return root;
			} catch {
				return root;
			}
		}
	} catch {}
	return roots[0]!;
}

/** Allowlisted child environment for isolated runs. Exported for contract tests. */
export function sanitizedEnv(
	identity: OmpIdentity,
	inherited: Record<string, string | undefined>,
	privateRoot: string,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const key of CHILD_ENV_KEYS) {
		const value = inherited[key];
		if (value !== undefined) env[key] = value;
	}
	if (inherited.OMP_KIT_NATIVE_STAGE_PROGRESS === "1") env.OMP_KIT_NATIVE_STAGE_PROGRESS = "1";
	// SAVEFIRST1 (ompkit-774u.16): the pre-push gate's statfs override must reach ladders
	// nested inside `test --full`; only the three heavy observers cross the boundary, so a
	// typo can never smuggle an arbitrary value into the isolated run.
	if (inherited.OMP_KIT_DISK_OBSERVER === "statfs" || inherited.OMP_KIT_DISK_OBSERVER === "sbh" || inherited.OMP_KIT_DISK_OBSERVER === "auto") env.OMP_KIT_DISK_OBSERVER = inherited.OMP_KIT_DISK_OBSERVER;
	// RELFAILFAST1 (ompkit-fp72.120.16.104): the release's queue-wait cap must reach the packaged ladder inside
	// `test --full`; only whole seconds cross, so nothing arbitrary is smuggled in.
	if (inherited.OMP_KIT_HEAVY_MAX_WAIT_S !== undefined && /^[0-9]{1,4}$/.test(inherited.OMP_KIT_HEAVY_MAX_WAIT_S)) env.OMP_KIT_HEAVY_MAX_WAIT_S = inherited.OMP_KIT_HEAVY_MAX_WAIT_S;
	// LIVEEVAL1 (ompkit-fp72.120.16.248): the ci-only judge names the directory beside its verdict record where
	// e2e-live keeps failing scenarios' transcripts; only an existing absolute real directory crosses.
	const evidenceDir = inherited.OMP_KIT_E2E_EVIDENCE_DIR;
	let evidenceIsDirectory = false;
	try { evidenceIsDirectory = evidenceDir !== undefined && isAbsolute(evidenceDir) && lstatSync(evidenceDir).isDirectory(); } catch {}
	if (evidenceIsDirectory) env.OMP_KIT_E2E_EVIDENCE_DIR = evidenceDir!;
	const sourceCache = ompSourceCacheRoot(inherited);
	if (sourceCache) env.OMP_KIT_OMP_SRC_CACHE = resolve(sourceCache);
	env.HOME = join(privateRoot, "home");
	env.TMPDIR = join(privateRoot, "tmp");
	env.TMP = env.TMPDIR;
	env.TEMP = env.TMPDIR;
	env.XDG_CONFIG_HOME = join(privateRoot, "xdg-config");
	env.XDG_CACHE_HOME = join(privateRoot, "xdg-cache");
	env.XDG_DATA_HOME = join(privateRoot, "xdg-data");
	env.XDG_STATE_HOME = join(privateRoot, "xdg-state");
	env.BUN_INSTALL = join(privateRoot, "bun-install");
	env.OMP = identity.launcher;
	env.OMP_BIN = identity.launcher;
	env.OMP_PATH = identity.launcher;
	env.OMP_SRC = identity.source;
	// The harness runs from the packaged release; path scopes need the caller's workspace root.
	const caseCwd = inherited.OMP_KIT_CASE_CWD || inherited.GITHUB_WORKSPACE || process.cwd();
	env.OMP_KIT_CASE_CWD = isAbsolute(caseCwd) ? caseCwd : resolve(caseCwd);
	if (inherited.OMP_KIT_TEST_WORK_ROOT !== undefined) env.OMP_KIT_TEST_WORK_ROOT = callerScratchRoot(inherited.OMP_KIT_TEST_WORK_ROOT, caseCwd);
	return env;
}

const RUNTIME_SANDBOX_PATTERN = /^omp-kit-runtime\.(\d+)\.([a-z0-9]{6})$/;
const RUNTIME_SANDBOX_GRACE_MS = 600_000;

/** True while the creating pid names a live process. EPERM counts as alive so another
 * owner's live process is never cut; only ESRCH proves the creator is gone. */
function runtimeSandboxCreatorAlive(pid: number): boolean {
	if (pid === process.pid) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** Remove this kit's own orphaned runtime sandboxes from a previous crashed run.
 * Only the `omp-kit-runtime.<pid>.<6 lowercase alnum>` shape, only when the creating
 * pid is gone (ESRCH; EPERM counts as alive), only past a ten-minute grace so a
 * starting sibling is never raced. Best-effort: a sandbox that cannot be removed
 * never fails the run that needed the space. Never touches any other prefix,
 * never follows the .owner marker to decide liveness, never runs on a schedule:
 * callers that never start a sandbox never sweep. Returns the removed names. */
export function reapRuntimeSandboxes(root: string): string[] {
	const removed: string[] = [];
	if (process.env.OMP_KIT_REAP_FORCE_LIVE === "1") return removed;
	let entries: string[];
	try {
		entries = readdirSync(root);
	} catch {
		return removed;
	}
	const now = Date.now();
	for (const name of entries) {
		const match = RUNTIME_SANDBOX_PATTERN.exec(name);
		if (!match) continue;
		const pid = Number(match[1]);
		if (!Number.isSafeInteger(pid) || pid <= 1) continue;
		const full = join(root, name);
		try {
			const info = lstatSync(full);
			if (!info.isDirectory() || info.isSymbolicLink()) continue;
			if (now - info.mtimeMs < RUNTIME_SANDBOX_GRACE_MS) continue;
		} catch {
			continue;
		}
		let alive = true;
		try {
			alive = runtimeSandboxCreatorAlive(pid);
		} catch {
			continue;
		}
		if (alive) continue;
		try {
			rmSync(full, { recursive: true, force: true });
			removed.push(name);
		} catch {
			/* best-effort: the run that needed the space must not fail here */
		}
	}
	return removed;
}

/** Run allowlisted packaged scripts under one private HOME/XDG/Bun/OMP environment. */
/** Options for one isolated run; a write fence keeps the test off the live fleet's state (operatorWriteFence). */
export type IsolatedRunOptions = { writeFence?: WriteFence | null; deadlineMs?: number };

async function runIsolated(
	script: string,
	args: readonly string[],
	root: string,
	executablePath: string,
	shell: boolean,
	options: IsolatedRunOptions = {},
): Promise<BundledRunResult> {
	const fence = options.writeFence ?? null;
	// A requested fence never degrades to an unfenced run: a postcheck would then skip writes the test could make.
	if (fence && !existsSync(fence.executable))
		throw new Error(`WRITE_FENCE_UNAVAILABLE: ${fence.executable} is missing; the isolated run was not started unfenced`);
	if (!isAbsolute(executablePath)) throw new Error(`compiled executable path must be absolute: ${executablePath}`);
	const realExecutable = realpathSync(executablePath);
	const realRoot = realpathSync(resolve(root));
	if (releaseRoot(executablePath) !== realRoot) {
		throw new Error(`release root does not match compiled executable: ${realRoot}`);
	}
	const absoluteScript = resolveBundledScript(script, realRoot);
	const identity = resolveOmpIdentity(process.env);
	// kitlib owned dir omp-kit-runtime.<pid>.<6> (ompkit-b3zgu), the shape runtime-adapter.sh admits. Auto-cleanup is
	// off: the sandbox drains descendants before removal and is retained when the child's exit is unconfirmed, so the
	// finally below stays its only remover; a crash leaves its .owner for the scratch reaper.
	// A crashed run's sandbox is collected here by the next process that wants one (ompkit-grska),
	// so temp hygiene no longer depends on the background reaper alone.
	try {
		reapRuntimeSandboxes(runtimeTempRoot());
	} catch {
		/* best-effort: a failed sweep must never fail the run that needed the space */
	}
	const privateRoot = ownedTmp("omp-kit-runtime", { root: runtimeTempRoot(), autoCleanup: false }).path;
	let cleanupPrivateRoot = true;
	try {
		for (const directory of PRIVATE_DIRS) mkdirSync(join(privateRoot, directory), { mode: 0o700 });
		const caseReportDirectory = shell && script === "scripts/ladder.sh" ? join(privateRoot, "case-reports") : null;
		if (caseReportDirectory) mkdirSync(caseReportDirectory, { mode: 0o700 });
		const startedScopes: string[] = [];
		const ownsGroup = process.platform === "darwin" || process.platform === "linux";
		const command = shell ? ["/bin/sh", absoluteScript, ...args] : [realExecutable, absoluteScript, ...args];
		// sandbox-exec execs the command in place: same pid, same detached process group.
		const argv = fence ? [fence.executable, "-p", fence.profile, ...command] : command;
		const child = Bun.spawn(argv, {
			cwd: realRoot,
			env: { ...sanitizedEnv(identity, process.env, privateRoot), ...(shell ? {} : { BUN_BE_BUN: "1" }),
				...(caseReportDirectory ? { OMP_KIT_TEST_CASE_REPORT_DIR: caseReportDirectory } : {}) },
			stdout: "pipe",
			stderr: "pipe",
			detached: ownsGroup,
		});
		let inFlight: BundledRunResult["in_flight_stage"] = null;
		let partialStdout = "";
		let partialStderr = "";
		let stdoutComplete = false;
		let stderrComplete = false;
		const streams: Readable[] = [];
		const readText = async (input: ReadableStream<Uint8Array>, onChunk: (chunk: string) => void, onComplete: () => void, onLine?: (line: string) => void): Promise<void> => {
			const stream = Readable.fromWeb(input);
			streams.push(stream);
			const drained = finished(stream);
			let pending = "";
			stream.setEncoding("utf8").on("data", (chunk: string) => {
				onChunk(chunk);
				if (!onLine) return;
				pending += chunk;
				for (;;) {
					const newline = pending.indexOf("\n");
					if (newline < 0) break;
					const line = pending.slice(0, newline);
					pending = pending.slice(newline + 1);
					try { onLine(line.endsWith("\r") ? line.slice(0, -1) : line); }
					catch (error) { stream.destroy(error instanceof Error ? error : new Error(String(error))); return; }
				}
			});
			await drained;
			if (pending) onLine?.(pending.endsWith("\r") ? pending.slice(0, -1) : pending);
			onComplete();
		};
		const stdout = readText(child.stdout, chunk => { partialStdout += chunk; }, () => { stdoutComplete = true; }, line => {
			const prefix = "OMP_KIT_STAGE_START name=";
			if (line.startsWith(prefix)) {
				const name = line.slice(prefix.length);
				if (!name || name.includes(" ")) return;
				if (caseReportDirectory) startedScopes.push(name);
				inFlight = { name, started_at: performance.now(), started_at_ms: Date.now() };
				if (process.env.OMP_KIT_NATIVE_STAGE_PROGRESS === "1") {
					process.stderr.write(`OMP_KIT_STAGE_START name=${name} started_at_ms=${inFlight.started_at_ms}\n`);
				}
				return;
			}
			const completed = line.startsWith("GREEN ") ? line.slice(6)
				: line.startsWith("RED   ") ? line.slice(6).trimStart() : "";
			const name = completed.split(" ")[0];
			if (inFlight?.name === name) inFlight = null;
		});
		const stderr = readText(child.stderr, chunk => { partialStderr += chunk; }, () => { stderrComplete = true; });
		const drained = Promise.all([stdout, stderr]);
		let childExited = false;
		let actualExitCode: number | null = null;
		let actualSignal: string | null = null;
		const exited = child.exited.then(code => {
			childExited = true;
			actualSignal = child.signalCode ?? null;
			actualExitCode = actualSignal === null ? code : null;
			return code;
		});
		const captureExecution = (interrupted: boolean): BundledRunExecution => ({
			argv: command, cwd: realRoot, launched: true, exit_code: actualExitCode, signal: actualSignal, interrupted,
			stdout_complete: stdoutComplete, stderr_complete: stderrComplete,
			stdout_capture: { bytes: Buffer.byteLength(partialStdout, "utf8"), sha256: createHash("sha256").update(partialStdout, "utf8").digest("hex") },
			stderr_capture: { bytes: Buffer.byteLength(partialStderr, "utf8"), sha256: createHash("sha256").update(partialStderr, "utf8").digest("hex") },
		});
		let cleanup: Promise<void> | undefined;
		const signal = (name: "SIGTERM" | "SIGKILL") => {
			// The detached group is created above, never discovered from other processes.
			try { process.kill(ownsGroup ? -child.pid : child.pid, name); } catch { /* already exited */ }
		};
		const groupAlive = () => {
			try { process.kill(-child.pid, 0); return true; }
			catch (error) { return !(error !== null && typeof error === "object" && "code" in error && error.code === "ESRCH"); }
		};
		const stop = (): Promise<void> => cleanup ??= (async () => {
			let reaped = true;
			signal("SIGTERM");
			if (shell && script === "scripts/e2e-live.sh") {
				// Its worker traps reap separately detached scenario groups: 500 ms
				// grace plus up to 5 s to reap workers. Wait for actual exit and pipe
				// drain, with a ceiling, before taking away those traps.
				const grace = Promise.withResolvers<false>();
				const graceTimer = setTimeout(() => grace.resolve(false), 6500);
				const settled = await Promise.race([Promise.allSettled([exited, stdout, stderr]).then(() => true), grace.promise]);
				reaped = settled;
				clearTimeout(graceTimer);
				if (!settled || (ownsGroup && groupAlive())) signal("SIGKILL");
			} else {
				// A reaped leader can leave TERM-ignoring descendants holding the pipes.
				await Bun.sleep(100);
				signal("SIGKILL");
			}
			let timer: NodeJS.Timeout | undefined;
			try {
				await Promise.race([
					Promise.allSettled([exited, stdout, stderr]),
					new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); }),
				]);
			} finally {
				clearTimeout(timer);
				for (const stream of streams) stream.destroy();
				// Never remove scratch beneath a child whose exit has not been observed.
				cleanupPrivateRoot = childExited && reaped;
			}
		})();
		const { promise: interrupted, reject: rejectInterrupted } = Promise.withResolvers<never>();
		const onTerm = () => rejectInterrupted(Object.assign(new Error("Isolated run interrupted by SIGTERM"), { code: "SIGTERM" }));
		const onInt = () => rejectInterrupted(Object.assign(new Error("Isolated run interrupted by SIGINT"), { code: "SIGINT" }));
		process.once("SIGTERM", onTerm);
		process.once("SIGINT", onInt);
		const timer = options.deadlineMs === undefined ? undefined :
			setTimeout(() => rejectInterrupted(Object.assign(new Error(`Isolated run exceeded its ${options.deadlineMs} ms deadline`),
				{ code: "ISOLATED_DEADLINE" })), options.deadlineMs);
		try {
			const code = await Promise.race([exited, drained.then(() => exited), interrupted]);
			if (ownsGroup && groupAlive()) await stop();
			await Promise.race([drained, interrupted]);
			return { code, stdout: partialStdout, stderr: partialStderr, in_flight_stage: inFlight, execution: captureExecution(false),
				...(caseReportDirectory ? { case_reports: readTestCaseReports(caseReportDirectory, startedScopes) } : {}) };
		} catch (error) {
			await stop();
			const supervisorNote = cleanupPrivateRoot ? null : "Isolated child exit unconfirmed; private runtime scratch retained.";
			throw new BundledRunInterruptedError(error, {
				code: 3, stdout: partialStdout, stderr: partialStderr, in_flight_stage: inFlight, execution: captureExecution(true),
				...(supervisorNote ? { supervisor_note: supervisorNote } : {}),
				...(caseReportDirectory ? { case_reports: readTestCaseReports(caseReportDirectory, startedScopes) } : {}),
			});
		} finally {
			clearTimeout(timer);
			process.off("SIGTERM", onTerm);
			process.off("SIGINT", onInt);
		}
	} finally {
		if (cleanupPrivateRoot) rmSync(privateRoot, { recursive: true, force: true });
	}
}

/** Harness scripts use the packaged executable's embedded Bun, never host Bun. */
export function runBundled(script: string, args: readonly string[], root: string, executablePath: string,
	options: IsolatedRunOptions = {}): Promise<BundledRunResult> {
	return runIsolated(script, args, root, executablePath, false, options);
}

/** Shell stages receive the same isolated identity; their Bun calls go through runtime-adapter.sh. */
export function runIsolatedShell(script: string, args: readonly string[], root: string, executablePath: string,
	options: IsolatedRunOptions = {}): Promise<BundledRunResult> {
	return runIsolated(script, args, root, executablePath, true, options);
}

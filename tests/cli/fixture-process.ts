import { chmodSync, closeSync, constants as fsConstants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { hostLoad, scaleLoad } from "../../src/kitlib/load.ts";
import { run, runSync, type RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp, ownedTmpRoot, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixturePycachePrefix } from "./lib/fixture-pycache.ts";

/** Runnable processes one test file keeps alive at once (the bun file process plus the child it drives). */
export const FIXTURE_RUNNABLE_PER_FILE = 2;
/** Create executable stubs for required tools so a fixture PATH resolves them. */
export function installExecutableStubs(bin: string, names: Iterable<string>): void {
	for (const name of new Set(names)) {
		const path = join(bin, name);
		if (existsSync(path)) continue;
		writeFileSync(path, "#!/bin/sh\nexit 127\n");
		chmodSync(path, 0o755);
	}
}

/** A root these fixtures need: the mutation engine pins every directory by birth time and refuses one
 * that reports none (src/mutations.ts:155 captureDirectory -> UNSAFE_PATH), and the REAP1 fixtures block
 * a child on a FIFO open. An ovnfs agent checkout reports birthtime 0 for every path under its mount and
 * answers a FIFO open with EACCES, so a repo-local var/agent-tmp there cannot host them.
 * `repoLocal` wins whenever the probe passes; the process temp root (TMPDIR, realpath'd) is the fallback.
 * When neither qualifies — a TMPDIR that itself points into such a mount is the common case — no root in
 * this process can host the fixtures, the repo-local one is returned, and the tests fail on the
 * filesystem rather than on a refusal by the code under test. Never creates `repoLocal`: a fresh clone
 * has none. */
export function mutableFixtureRoot(repoLocal: string): string {
	// realpath first: /var is a symlink to /private/var, and the engine refuses a symlinked ancestor.
	for (const candidate of [repoLocal, ownedTmpRoot()]) {
		let resolved: string;
		try { resolved = realpathSync(candidate); } catch { continue; }
		if (!lstatSync(resolved).isDirectory()) continue;
		if (hostsPinnedFixtures(resolved)) return resolved;
	}
	return repoLocal;
}

function hostsPinnedFixtures(root: string): boolean {
	let probe: OwnedTmp;
	try { probe = ownedTmp("fixture-root-probe", { root, autoCleanup: false }); } catch { return false; }
	try {
		if (lstatSync(probe.path, { bigint: true }).birthtimeNs === 0n) return false;
		const fifo = join(probe.path, "blocking");
		if (runSync(["mkfifo", fifo], { deadline_s: fixtureDeadlineS(5) }).rc !== 0) return false;
		closeSync(openSync(fifo, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK));
		return true;
	} catch { return false; } finally { probe.cleanup(); }
}

/** TESTDEADLINE1: the contention the harness itself declares. `test(name, fn, fixtureDeadlineS(N) * 1000)`
 * evaluates the factor when the file registers, and the 1-minute load average lags: a shard's first files
 * read a quiet host and then run under the full load of the files started after them. With
 * OMP_KIT_TEST_WORKERS files running at once, the factor is at least workers x runnable-per-file per core. */
function declaredFactor(ncpu: number): number {
	const workers = Number(process.env.OMP_KIT_TEST_WORKERS);
	if (!Number.isInteger(workers) || workers < 1 || !(ncpu > 0)) return 1;
	return Math.max(1, Math.min(4, workers * FIXTURE_RUNNABLE_PER_FILE / ncpu * 4));
}

export function fixtureLoad(): { load1: number; ncpu: number; factor: number; workers: string } {
	const { load1, ncpu } = hostLoad();
	return {
		load1, ncpu, factor: Math.max(scaleLoad(load1, ncpu), declaredFactor(ncpu)),
		workers: process.env.OMP_KIT_TEST_WORKERS ?? "unreported",
	};
}

export function fixtureDeadlineS(floorS = 10, load = fixtureLoad()): number {
	return floorS * load.factor;
}

/** For disposable integration fixtures whose subject is not disk policy. Admission still runs;
 * only the child process observes controlled free space and reserve rather than the CI host's. */
export function fixtureDiskObservation(caseRoot: string): Record<string, string> {
	return {
		OMP_KIT_TEST_CASE_CWD: caseRoot,
		OMP_KIT_TEST_DISK_FREE_BYTES: "1000000000000000",
		OMP_KIT_DISK_BURST_BYTES: String(5 * 1024 ** 3),
	};
}

/** A nested judge resets PATH. Give an owned fixture HOME the installed role's tools, not its state. */
export function seedFixtureRole(home: string, runnerHome = process.env.HOME): void {
	const roleBin = ".local/share/omp-kit/test-role/active/bin";
	const bin = join(home, roleBin);
	mkdirSync(bin, { recursive: true, mode: 0o700 });
	if (runnerHome) {
		const source = join(runnerHome, roleBin);
		if (existsSync(source)) {
			for (const tool of readdirSync(source, { withFileTypes: true })) {
				const executable = join(source, tool.name);
				const target = join(bin, tool.name);
				if (tool.name !== "bun" && (tool.isFile() || tool.isSymbolicLink()) && existsSync(executable) && !existsSync(target))
					symlinkSync(executable, target);
			}
		}
	}
	const bun = join(bin, "bun");
	if (!existsSync(bun)) symlinkSync(process.execPath, bun);
}

// TSCSHIM1: a launcher shim (pnpm global) first on PATH is not the import parser; expose the
// first tsc whose real path has a sibling lib/typescript.js, mirroring check-commit-imports.sh.
function fixtureTsc(): string | undefined {
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, "tsc");
		if (!existsSync(candidate)) continue;
		try {
			const real = realpathSync(candidate);
			if (statSync(join(dirname(real), "../lib/typescript.js")).isFile()) return real;
		} catch { /* shim without a parser library: try the next tsc on PATH */ }
	}
	return undefined;
}

/** Exercise the remote-unavailable branch without hiding the real parser or disk observer. */
export function preflightPathWithoutRch(root: string, path = "/usr/bin:/bin"): string {
	const tools = join(root, "preflight-toolchain");
	mkdirSync(tools, { recursive: true });
	for (const name of ["bun", "node", "tsc"]) {
		const link = join(tools, name);
		if (existsSync(link)) continue;
		const executable = name === "bun" ? process.execPath : name === "tsc" ? fixtureTsc() : Bun.which(name);
		if (!executable) throw new Error(`commit-preflight fixture requires ${name}`);
		symlinkSync(executable, link);
	}
	return [tools, ...path.split(delimiter).filter(part => part && !existsSync(join(part, "rch")))].join(delimiter);
}

interface FixtureOptions {
	cwd: string;
	env?: Record<string, string | undefined>;
	stdin?: string | Uint8Array;
	floor_s?: number;
	label?: string;
	planted_sleep_s?: number;
}

function prepareFixture(argv: readonly string[], options: FixtureOptions) {
	const load = fixtureLoad();
	const deadlineS = fixtureDeadlineS(options.floor_s, load);
	const plantedSleepS = options.planted_sleep_s ?? 0;
	if (!Number.isFinite(plantedSleepS) || plantedSleepS < 0)
		throw new RangeError(`planted_sleep_s must be a non-negative finite number, got ${plantedSleepS}`);
	// Validate before wrapping: otherwise an empty argv becomes a successful Python run.
	if (!Array.isArray(argv) || argv.length === 0 || argv.some(arg => typeof arg !== "string"))
		throw new TypeError("runFixture needs a non-empty argv of strings");
	// One leader sleeps then replaces itself: runSync kills only the leader, not a process group.
	// Never background a shell sleep here, which would leave a descendant after a timeout.
	const command = plantedSleepS > 0
		? ["python3", "-c", "import os,sys,time; time.sleep(float(sys.argv[1])); os.execvp(sys.argv[2], sys.argv[2:])", String(plantedSleepS * load.factor), ...argv]
		: argv;
	let env: Record<string, string> | undefined;
	if (options.env !== undefined) {
		env = {};
		for (const [key, value] of Object.entries(options.env))
			if (value !== undefined) env[key] = value;
		// PYCACHE1: a fixture HOME must not cost every python3 child a cold bytecode cache.
		env.PYTHONPYCACHEPREFIX ??= fixturePycachePrefix();
	}
	return {
		command, load, deadlineS, plantedSleepS,
		label: options.label ?? argv[0],
		runOptions: { cwd: options.cwd, env, stdin: options.stdin, deadline_s: deadlineS },
	};
}

type FixtureContext = {
	load: { load1: number; ncpu: number; factor: number; workers: string };
	deadlineS: number;
	plantedSleepS: number;
	label: string;
};

function finishFixture(result: RunResult, context: FixtureContext): RunResult {
	const { load, deadlineS, plantedSleepS, label } = context;
	if (result.timed_out) {
		// JSON escaping keeps the diagnostic one line; cause retains original output bytes and status.
		throw Object.assign(new Error(`TIMEOUT_UNDER_LOAD label=${JSON.stringify(label)} `
			+ `deadline_s=${deadlineS} elapsed_s=${result.elapsed_s} loadavg=${load.load1} ncpu=${load.ncpu} `
			+ `workers=${JSON.stringify(load.workers)} planted_sleep_s=${plantedSleepS} `
			+ `stderr=${JSON.stringify(new TextDecoder().decode(result.stderr))}`), { cause: result });
	}
	return result;
}

/** Retains runSync's leader-only timeout semantics; stdin requires runFixtureAsync. */
export function runFixture(argv: readonly string[], options: FixtureOptions): RunResult {
	if (options.stdin !== undefined) throw new TypeError("runFixture cannot deliver stdin; use runFixtureAsync");
	const context = prepareFixture(argv, options);
	const { stdin: _stdin, ...syncOptions } = context.runOptions;
	return finishFixture(runSync(context.command, syncOptions), context);
}

/** Retains kitlib run's process-group ownership and asynchronous pipe draining. */
export async function runFixtureAsync(argv: readonly string[], options: FixtureOptions): Promise<RunResult> {
	const context = prepareFixture(argv, options);
	return finishFixture(await run(context.command, context.runOptions), context);
}
/** EXT LIVE setup budgets (ompkit-rhy9.37, core8:extlive-setup-budgets): the two
 * beforeAll setup compiles in tests/cli/external-live.test.ts route through here so a
 * slow host fails named (phase, bound, elapsed, load) instead of dying silent under
 * bun's default hook bound. The unbounded parent logic arrives as
 * options.parentCompile from the calling test file, which keeps this module free of
 * raw-spawn sites. */
export const SETUP_COMPILE_PHASE = "setup-compile";

export interface ParentSetupCompile {
	(argv: readonly string[], opts: { cwd: string; env?: Record<string, string>; kind: "bundle" | "compile" }): RunResult;
}

export interface SetupCompileOptions {
	cwd: string;
	env?: Record<string, string>;
	floor_s?: number;
	/** "bundle" mirrors the harness-bundle setup compile; "compile" the executable one. */
	kind: "bundle" | "compile";
	/** TEST-ONLY transplant of the parent raw setup-compile logic, used only when
	 * OMP_KIT_SETUP_COMPILE_MODE=unbounded. */
	parentCompile: ParentSetupCompile;
}

function setupCompileSeam(): { slowS: number; unbounded: boolean } {
	const raw = process.env.OMP_KIT_SETUP_COMPILE_SLOW_S;
	const slowS = raw === undefined || raw === "" ? 0 : Number(raw);
	if (!(slowS >= 0) || !Number.isFinite(slowS))
		throw new RangeError(`OMP_KIT_SETUP_COMPILE_SLOW_S must be a non-negative finite number of seconds, got ${JSON.stringify(raw)}`);
	return { slowS, unbounded: process.env.OMP_KIT_SETUP_COMPILE_MODE === "unbounded" };
}

function sleepSeconds(seconds: number): void {
	if (!(seconds > 0)) return;
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.ceil(seconds * 1000));
}

/** Bounded (default) or parent-transplant (MODE=unbounded) setup compile.
 * The default path bounds the compile with runSync under fixtureDeadlineS and fails
 * naming phase, bound, elapsed_s and loadavg. The seam slow path first sleeps in
 * process to simulate a slow host at zero host load, so its bound stays at the floor
 * and always trips with attribution instead of depending on ambient worker load. */
export function compileSetupBinary(argv: readonly string[], options: SetupCompileOptions): RunResult {
	if (!Array.isArray(argv) || argv.length === 0 || argv.some(arg => typeof arg !== "string"))
		throw new TypeError("compileSetupBinary needs a non-empty argv of strings");
	const floorS = options.floor_s ?? 30;
	const { slowS, unbounded } = setupCompileSeam();
	const load = fixtureLoad();
	const bound = slowS > 0 ? floorS : fixtureDeadlineS(floorS, load);
	const started = performance.now();
	const stamped = (extra: string) =>
		`kind=${options.kind} bound=${bound} elapsed_s=${((performance.now() - started) / 1000).toFixed(3)} loadavg=${load.load1} ncpu=${load.ncpu} floor_s=${floorS}${extra}`;
	sleepSeconds(slowS);
	if ((performance.now() - started) / 1000 >= bound) {
		if (unbounded)
			throw new Error(`external-live fixture ${options.kind} failed on a simulated slow host (${stamped("")}): the parent setup compile carries no attribution`);
		throw new Error(`SETUP_COMPILE_TIMEOUT phase="${SETUP_COMPILE_PHASE}" ${stamped(" rc=null timed_out=true")}`);
	}
	if (unbounded) {
		if (options.kind === "bundle") {
			const parent = runFixture(argv, { cwd: options.cwd, env: options.env, floor_s: floorS });
			if (parent.rc !== 0)
				throw new Error(`external-live fixture bundle failed (${parent.rc}): ${new TextDecoder().decode(parent.stderr)}`);
			return parent;
		}
		return options.parentCompile(argv, { cwd: options.cwd, env: options.env, kind: options.kind });
	}
	let childEnv: Record<string, string> | undefined;
	if (options.env !== undefined) {
		childEnv = {};
		for (const [key, value] of Object.entries({ ...process.env, ...options.env }))
			if (value !== undefined) childEnv[key] = value;
	}
	const result = runSync(argv, { cwd: options.cwd, env: childEnv, deadline_s: Math.max(0.001, bound - (performance.now() - started) / 1000) });
	if (result.timed_out || result.rc !== 0)
		throw new Error(`SETUP_COMPILE_${result.timed_out ? "TIMEOUT" : "FAILED"} phase="${SETUP_COMPILE_PHASE}" ${stamped(` rc=${result.rc} timed_out=${result.timed_out} stderr=${JSON.stringify(new TextDecoder().decode(result.stderr).slice(-2000))}`)}`);
	return result;
}

/** A seat's mail-backend environment is not part of a diagnostic fixture and must not change its verdicts. */
export function withoutMailEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...base };
	for (const key of ["BOARD_URL", "BOARD_TOKEN", "BOARD_PROFILE", "AGENT_NAME", "FLEET_MAIL_BACKEND", "OMP_KIT_BOARD_CLI"]) delete env[key];
	return env;
}

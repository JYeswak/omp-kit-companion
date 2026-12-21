import { closeSync, constants as fsConstants, lstatSync, openSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { hostLoad, scaleLoad } from "../../src/kitlib/load.ts";
import { run, runSync, type RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp, ownedTmpRoot, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixturePycachePrefix } from "./lib/fixture-pycache.ts";

/** Runnable processes one test file keeps alive at once (the bun file process plus the child it drives). */
export const FIXTURE_RUNNABLE_PER_FILE = 2;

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

/** A seat's mail-backend environment is not part of a diagnostic fixture and must not change its verdicts. */
export function withoutMailEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...base };
	for (const key of ["BOARD_URL", "BOARD_TOKEN", "BOARD_PROFILE", "AGENT_NAME", "FLEET_MAIL_BACKEND", "OMP_KIT_BOARD_CLI"]) delete env[key];
	return env;
}

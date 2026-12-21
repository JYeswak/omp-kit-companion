/**
 * kitlib run: the kit's one bounded-run primitive for TypeScript (ompkit-hsfyp, KITLIB-RUN).
 *
 * J-2026-10-21-17: deadlines, cancellation and memory bounds belong in the
 * script, not in a call-site `timeout N`. `run()` is the TypeScript half of a
 * two-language contract; `scripts/kitlib_run.py` is the Python half, and both
 * pass the one conformance corpus `tests/fixtures/kitlib-run/corpus.json`
 * (`tests/cli/kitlib-run.test.ts` and `tests/scripts/kitlib_run_test.py`).
 *
 * Semantics match `pysafe.run_bounded`, which backs the Python half: the child
 * leads a new session (its own process group), stdin is `/dev/null` unless
 * bytes are supplied, stdout and stderr are read here with at most
 * `max_output_bytes` kept per stream (the rest is read and discarded so the
 * child never blocks on a full pipe), and at the deadline the whole group gets
 * SIGTERM, `grace_s` seconds, then SIGKILL; the leader is always reaped. When
 * the leader exits first, group members still holding the pipes past `grace_s`
 * are killed (`killed`), and any member left after that is swept, so no
 * descendant in the group outlives the call. Only the group this call created
 * is ever signalled; nothing is found by name. An aborted `signal` kills the
 * group at once, reaps, and rejects with the abort reason.
 *
 * Optional POSIX resource limits go through the same `/bin/sh` `ulimit`
 * prologue as the Python half: `rlimit_cpu_s` (RLIMIT_CPU) and
 * `rlimit_as_bytes` (RLIMIT_AS, rounded up to KiB). A limit the platform
 * refuses (macOS cannot lower RLIMIT_AS) fails closed: exit 126 with
 * `kitlib-run: cannot apply ...` on stderr, and argv never runs.
 *
 * Process adoption (ompkit-t8dfi, KL02), all off by default:
 * - `inherit_fds`: an explicit allowlist of open parent descriptors (each >= 3)
 *   the child holds at the same number. Bun maps `stdio[n]` onto child fd n with
 *   dup2, so parent fd F goes in slot F and every other slot above 2 is
 *   `"ignore"` (closed); no descriptor outside the allowlist reaches the child.
 * - `on_output(stream, chunk)`: live raw stdout/stderr bytes while the child
 *   runs, beside the bounded capture. The drain hands each chunk to a queue of at
 *   most `max_sink_queue_bytes` and never awaits the sink; a chunk that does not
 *   fit is dropped and counted (`stream_dropped_bytes`), so a stalled sink can
 *   neither stall the drain nor grow memory. The first sink exception stops
 *   delivery and is reported (`sink_error`); the child is still run and reaped
 *   under the same deadline and group rules. After the reap the queue flushes for
 *   at most `grace_s`; anything undelivered then counts as dropped.
 * - `max_total_bytes`: the combined capture budget across both streams, beside
 *   the per-stream `max_output_bytes` (`total_truncated`). Bytes are never
 *   decoded; strict UTF-8 is caller policy.
 */
import { createHash } from "node:crypto";
import { fstatSync } from "node:fs";
import { constants } from "node:os";
import type { FileSink, Subprocess } from "bun";
// The reaper's one implementation (scripts/pysafe.py), embedded so a compiled binary needs no scripts/ beside it.
import { PYSAFE_SHA256, PYSAFE_SOURCE_BASE64 } from "./pysafe-source.ts";

export const DEFAULT_GRACE_S = 2;
export const DEFAULT_MAX_OUTPUT_BYTES = 1 << 20;
export const DEFAULT_MAX_SINK_QUEUE_BYTES = 1 << 20;
/** Highest descriptor `inherit_fds` accepts (Bun allocates one stdio slot per number). */
const MAX_INHERIT_FD = 1023;
/** Bound on reading the pipes once the group has been SIGKILLed (pysafe `_DRAIN_S`). */
const DRAIN_MS = 1000;

/** $1 = CPU seconds or "-", $2 = address-space KiB or "-", then argv. Mirrors RLIMIT_PROLOGUE in scripts/kitlib_run.py.
 * Keep the hard CPU limit one second above soft: equal limits deliver SIGKILL instead of SIGXCPU on Linux. */
export const RLIMIT_PROLOGUE = 'cpu=$1; as=$2; shift 2; '
	+ 'if [ "$cpu" != - ]; then { ulimit -S -t "$cpu" && ulimit -H -t "$((cpu + 1))"; } || { printf "kitlib-run: cannot apply RLIMIT_CPU=%s\\n" "$cpu" >&2; exit 126; }; fi; '
	+ 'if [ "$as" != - ]; then ulimit -v "$as" || { printf "kitlib-run: cannot apply RLIMIT_AS=%sKiB\\n" "$as" >&2; exit 126; }; fi; '
	+ 'exec "$@"';

/** Monotonic parent observations, in performance.now() milliseconds.
 * `started_ms` is Bun.spawn's return boundary, not the child's first instruction;
 * `exited_ms` is when its exit promise is observed. Unobserved boundaries stay null.
 * A supplied sink is reset for each run, including a spawn that throws. */
export interface RunTimings {
	spawn_started_ms: number | null;
	started_ms: number | null;
	exited_ms: number | null;
}

export interface RunOptions {
	/** Wall-clock bound in seconds; required and positive. */
	deadline_s: number;
	/** Seconds between SIGTERM and SIGKILL, and the wait for pipe-holding descendants after the leader exits. */
	grace_s?: number;
	/** Bytes kept per stream; the rest is read and discarded. */
	max_output_bytes?: number;
	/** Bytes (or UTF-8 text) written to the child's stdin; absent means `/dev/null`. */
	stdin?: Uint8Array | string;
	cwd?: string;
	/** Replaces the child's environment when given. */
	env?: Record<string, string>;
	rlimit_cpu_s?: number;
	rlimit_as_bytes?: number;
	signal?: AbortSignal;
	/** Open parent descriptors (each >= 3) the child inherits at the same number; none by default. */
	inherit_fds?: readonly number[];
	/** Live raw chunks while the child runs; may return a promise (backpressure). Never awaited by the drain. */
	on_output?: (stream: OutputStream, chunk: Uint8Array) => unknown;
	/** Combined bytes kept across stdout and stderr; unbounded beyond the per-stream cap by default. */
	max_total_bytes?: number;
	/** Bytes the sink queue may hold before chunks are dropped and counted. */
	max_sink_queue_bytes?: number;
	/** Optional lifecycle observations; leaves the existing result contract unchanged. */
	timings?: RunTimings;
	/** Explicit opt-out of the parent-death reaper (GROUPREAP1): when this process dies without
	 * cleanup, this one group is left running. Only for a caller that must leave a process behind
	 * on purpose, such as the PPID1 orphan fixture in tests/cli/scratch-orphan-reap.helpers.ts;
	 * never for product runs. Only `true` is accepted; the deadline, abort and exit sweeps still apply. */
	outlive_parent?: true;
}

const SYNC_OPTION_KEYS: Record<keyof RunSyncOptions, true> = {
	deadline_s: true, max_output_bytes: true, cwd: true, env: true,
};
const ASYNC_OPTION_KEYS: Record<keyof RunOptions, true> = {
	...SYNC_OPTION_KEYS, grace_s: true, stdin: true, rlimit_cpu_s: true, rlimit_as_bytes: true,
	signal: true, inherit_fds: true, on_output: true, max_total_bytes: true, max_sink_queue_bytes: true, timings: true,
	outlive_parent: true,
};

function rejectUnknownOptions(options: object, allowed: object, name: string): void {
	for (const key of Reflect.ownKeys(options)) {
		if (typeof key !== "string" || !Object.hasOwn(allowed, key))
			throw new TypeError(`kitlib ${name}: unknown option ${String(key)}`);
	}
}

export type OutputStream = "stdout" | "stderr";

export interface RunResult {
	/** Exit status, `-signum` when a signal ended the leader, null if it was not reaped. */
	rc: number | null;
	timed_out: boolean;
	/** The group was signalled: the deadline passed, or descendants held the pipes past grace. */
	killed: boolean;
	stdout: Uint8Array;
	stderr: Uint8Array;
	/** A stream lost bytes to `max_output_bytes` (per stream) or `max_total_bytes`. */
	truncated: boolean;
	elapsed_s: number;
	/** The per-stream captures together exceeded `max_total_bytes`. */
	total_truncated: boolean;
	/** Bytes kept in `stdout` + `stderr`. */
	captured_bytes: number;
	/** Bytes `on_output` accepted. */
	streamed_bytes: number;
	/** Bytes read but never delivered to `on_output` (queue overflow, sink failure, flush bound). */
	stream_dropped_bytes: number;
	/** The first error `on_output` threw or rejected with, else null. */
	sink_error: string | null;
}

const liveGroups = new Set<number>();
let exitSweepInstalled = false;

/** SIGKILL every process group a `run()` call still owns; returns how many were signalled. */
export function killLiveGroups(): number {
	let signalled = 0;
	for (const pgid of liveGroups) {
		try { process.kill(-pgid, "SIGKILL"); signalled++; } catch { /* group already gone */ }
	}
	return signalled;
}

/**
 * Parent-death reaper (GROUPREAP1, ompkit-fp72.120.16.193): the same watchdog
 * `pysafe.run_bounded` uses, so one implementation serves both languages. A
 * Bun process killed by SIGKILL never runs its `exit` sweep, and the detached
 * groups `run()` started would live on under pid 1. The first `run()` starts a
 * `python3 -I` reaper in its own session and keeps the write end of its stdin.
 * The reaper's code is `scripts/pysafe.py`, embedded in this module at build
 * time (a compiled binary anywhere, inside a release or not, carries it): the
 * stdin pipe first carries the source's byte length and bytes, which a fixed
 * bootstrap loads as a module and runs as `pysafe.py reaper` would; after that
 * the same pipe carries the `add PID` / `del PID` registry lines. When this
 * process dies the pipe closes and the reaper sweeps every registered session
 * whose leader still has the start time recorded at `add`.
 */
let reaper: { child: Subprocess<"pipe", "ignore", "ignore">; stdin: FileSink } | null = null;
const reaperRegistered = new Set<number>();
const reaperSource = Buffer.from(PYSAFE_SOURCE_BASE64, "base64");
if (createHash("sha256").update(reaperSource).digest("hex") !== PYSAFE_SHA256)
	throw new Error("kitlib run: embedded pysafe source does not match its SHA-256; run python3 -I installer/embed-bootstrap.py");

function startReaper(): FileSink {
	// Match the registry's unbuffered reads: consuming source must leave the
	// next add frame on the descriptor, even when it arrived with the source.
	const child = Bun.spawn(["python3", "-I", "-c", `import sys, types
with open(sys.stdin.fileno(), "rb", buffering=0, closefd=False) as pipe:
    header = pipe.readline(32)
    if not header.endswith(b"\\n"):
        sys.exit("kitlib run: invalid reaper source header")
    size = int(header)
    if not 0 < size <= int(sys.argv[1]):
        sys.exit("kitlib run: invalid reaper source length")
    source = bytearray(size)
    unread = memoryview(source)
    while unread:
        count = pipe.readinto(unread)
        if not count:
            sys.exit("kitlib run: truncated reaper source")
        unread = unread[count:]
module = types.ModuleType("pysafe_reaper")
module.__file__ = "pysafe.py"
sys.modules["pysafe_reaper"] = module
exec(compile(source, "pysafe.py", "exec"), module.__dict__)
sys.exit(module._reaper_main())
`, String(reaperSource.byteLength)], { stdin: "pipe", stdout: "ignore", stderr: "ignore", detached: true });
	child.unref();
	const stdin = child.stdin;
	stdin.unref();
	stdin.write(`${reaperSource.byteLength}\n`);
	stdin.write(reaperSource);
	reaper = { child, stdin };
	return stdin;
}

/** Throws when no reaper can be started or reached: a run() that could orphan its group does not start. */
function reaperSend(op: "add" | "del", pid: number): void {
	if (op === "add") reaperRegistered.add(pid);
	else {
		reaperRegistered.delete(pid);
		if (reaper === null) return;
	}
	for (let attempt = 0; ; attempt++) {
		try {
			if (reaper === null || reaper.child.exitCode !== null || reaper.child.signalCode !== null) {
				const stdin = startReaper();
				for (const each of reaperRegistered) stdin.write(`add ${each}\n`);
			} else {
				reaper.stdin.write(`${op} ${pid}\n`);
			}
			reaper!.stdin.flush();
			return;
		} catch (error) {
			reaper = null;
			if (attempt > 0) throw new Error(`kitlib run: parent-death reaper unavailable: ${String(error)}`);
		}
	}
}

function positive(name: string, value: unknown): number {
	if (typeof value !== "number") throw new TypeError(`${name} must be a number of seconds, got ${typeof value}`);
	if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a positive finite number, got ${value}`);
	return value;
}

/** Settles true when `promise` settles within `ms`, false otherwise; never leaves a timer behind. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
	const { promise: expired, resolve } = Promise.withResolvers<boolean>();
	const timer: NodeJS.Timeout = setTimeout(resolve, Math.max(0, ms), false);
	try {
		return await Promise.race([promise.then(() => true, () => true), expired]);
	} finally {
		clearTimeout(timer);
	}
}

/** Bounded hand-off from the drain to `on_output`: `offer` never blocks or awaits. */
class Sink {
	private readonly queue: [OutputStream, Uint8Array][] = [];
	private queued = 0;
	private closed = false;
	private abandoned = false;
	private wake: (() => void) | null = null;
	private readonly done: Promise<void>;
	streamed = 0;
	dropped = 0;
	error: string | null = null;
	constructor(private readonly deliver: (stream: OutputStream, chunk: Uint8Array) => unknown, private readonly limit: number) {
		this.done = this.loop();
	}
	offer(stream: OutputStream, chunk: Uint8Array): boolean {
		if (this.error !== null || this.closed || this.queued + chunk.byteLength > this.limit) { this.dropped += chunk.byteLength; return false; }
		this.queue.push([stream, chunk]);
		this.queued += chunk.byteLength;
		this.wake?.();
		return true;
	}
	private async loop(): Promise<void> {
		for (;;) {
			while (this.queue.length === 0 && !this.closed) await new Promise<void>(resolve => { this.wake = resolve; });
			this.wake = null;
			const next = this.queue.shift();
			if (next === undefined || this.abandoned) return;
			const [stream, chunk] = next;
			try {
				await this.deliver(stream, chunk);
			} catch (error) {
				if (!this.abandoned) {
					this.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
					this.queued -= chunk.byteLength;
					this.dropped += chunk.byteLength + this.queued;
					this.queue.length = 0;
					this.queued = 0;
				}
				return;
			}
			if (this.abandoned) return; // finish() already counted this chunk as dropped
			this.queued -= chunk.byteLength;
			this.streamed += chunk.byteLength;
		}
	}
	/** Flush for at most `ms`; whatever is undelivered then (a chunk inside a stalled sink too) counts as dropped. */
	async finish(ms: number): Promise<void> {
		this.closed = true;
		this.wake?.();
		await within(this.done, ms);
		this.abandoned = true;
		this.dropped += this.queued;
		this.queue.length = 0;
		this.queued = 0;
	}
}

/** Combined capture budget shared by both streams of one run. */
type Budget = { total: number; kept: number };

/** Reads a pipe to EOF keeping at most `cap` bytes (and at most the shared budget); a partial chunk is copied so the rest is not retained. */
function capture(stream: ReadableStream<Uint8Array>, cap: number, name: OutputStream, budget: Budget, sink: Sink | null) {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	let kept = 0, read = 0, truncated = false;
	const done = (async () => {
		for (;;) {
			const { done: eof, value } = await reader.read();
			if (eof) return;
			read += value.byteLength;
			const retainedBySink = sink?.offer(name, value) ?? false;
			const room = Math.min(cap - kept, budget.total - budget.kept);
			if (value.byteLength <= room) { chunks.push(value); kept += value.byteLength; budget.kept += value.byteLength; continue; }
			if (room > 0) { chunks.push(value.slice(0, room)); kept += room; budget.kept += room; }
			truncated = true;
			const buffer = value.buffer;
			// Accepted chunks may outlive run(); partial views may share backing storage.
			if (!retainedBySink && buffer instanceof ArrayBuffer && value.byteOffset === 0 &&
				value.byteLength === buffer.byteLength && typeof buffer.transfer === "function") {
				try { buffer.transfer(0); }
				catch (error) {
					// Non-detachable backing stores keep their ordinary GC lifetime; draining must continue.
					if (!(error instanceof TypeError)) throw error;
				}
			}
		}
	})().catch(() => { /* the reader was cancelled after the drain bound */ });
	return {
		done,
		cancel: () => reader.cancel().catch(() => { /* already closed */ }),
		bytes: () => Buffer.concat(chunks, kept),
		get truncated() { return truncated; },
		/** Bytes this stream would have kept under the per-stream cap alone. */
		get perStream() { return Math.min(read, cap); },
	};
}

/** Git status/diff may refresh the index; request a read without optional writes. */
export function gitReadArgv(args: readonly ["status" | "diff", ...string[]]): string[] {
	return ["git", "--no-optional-locks", ...args];
}

export async function run(argv: readonly string[], options: RunOptions): Promise<RunResult> {
	if (!Array.isArray(argv)) throw new TypeError("kitlib run takes an argv array, never a shell string");
	if (argv.length === 0 || argv.some(item => typeof item !== "string")) throw new TypeError("kitlib run needs a non-empty argv of strings");
	if (options === null || typeof options !== "object") throw new TypeError("kitlib run needs options with deadline_s");
	rejectUnknownOptions(options, ASYNC_OPTION_KEYS, "run");
	if (process.platform !== "darwin" && process.platform !== "linux") throw new Error(`kitlib run needs POSIX process groups; ${process.platform} is unsupported`);
	const deadlineMs = positive("deadline_s", options.deadline_s) * 1000;
	const graceMs = positive("grace_s", options.grace_s ?? DEFAULT_GRACE_S) * 1000;
	const cap = options.max_output_bytes ?? DEFAULT_MAX_OUTPUT_BYTES;
	if (!Number.isSafeInteger(cap) || cap < 0) throw new RangeError(`max_output_bytes must be a non-negative integer, got ${cap}`);
	const cpu = options.rlimit_cpu_s === undefined ? "-" : String(Math.ceil(positive("rlimit_cpu_s", options.rlimit_cpu_s)));
	const addressKib = options.rlimit_as_bytes === undefined ? "-" : String(Math.ceil(positive("rlimit_as_bytes", options.rlimit_as_bytes) / 1024));
	const args = cpu === "-" && addressKib === "-" ? [...argv] : ["/bin/sh", "-c", RLIMIT_PROLOGUE, "kitlib-run", cpu, addressKib, ...argv];
	const stdin = typeof options.stdin === "string" ? Buffer.from(options.stdin, "utf8") : options.stdin;
	const abort = options.signal;
	const totalCap = options.max_total_bytes ?? Infinity;
	if (options.max_total_bytes !== undefined && (!Number.isSafeInteger(totalCap) || totalCap < 0)) throw new RangeError(`max_total_bytes must be a non-negative integer, got ${totalCap}`);
	const queueCap = options.max_sink_queue_bytes ?? DEFAULT_MAX_SINK_QUEUE_BYTES;
	if (!Number.isSafeInteger(queueCap) || queueCap < 0) throw new RangeError(`max_sink_queue_bytes must be a non-negative integer, got ${queueCap}`);
	if (options.on_output !== undefined && typeof options.on_output !== "function") throw new TypeError("on_output must be a function");
	const inherit = options.inherit_fds ?? [];
	if (!Array.isArray(inherit)) throw new TypeError("inherit_fds must be an array of descriptor numbers");
	for (const fd of inherit) {
		if (!Number.isInteger(fd) || fd < 3 || fd > MAX_INHERIT_FD) throw new RangeError(`inherit_fds entries must be integers in 3..${MAX_INHERIT_FD}, got ${fd}`);
		fstatSync(fd); // a closed descriptor is refused here, never silently skipped
	}
	if (new Set(inherit).size !== inherit.length) throw new RangeError(`inherit_fds has duplicates: ${inherit.join(",")}`);
	if (options.outlive_parent !== undefined && options.outlive_parent !== true) throw new TypeError("outlive_parent accepts only true");
	const reaped = options.outlive_parent !== true;
	abort?.throwIfAborted();

	const started = performance.now();
	const timings = options.timings;
	if (timings) {
		timings.spawn_started_ms = started;
		timings.started_ms = null;
		timings.exited_ms = null;
	}
	const stdinSpec = stdin ?? "ignore";
	// One spawn per stdio shape: a union spread cannot infer a single generic
	// instantiation for both, so each call keeps its own narrow option type.
	const child = inherit.length === 0
		? Bun.spawn(args, { cwd: options.cwd, env: options.env, stdin: stdinSpec, stdout: "pipe" as const, stderr: "pipe" as const, detached: true })
		: Bun.spawn(args, { cwd: options.cwd, env: options.env, stdio: inheritedStdio(stdinSpec, inherit), detached: true });
	if (timings) timings.started_ms = performance.now();
	const childExited = timings ? child.exited.then(code => {
		timings.exited_ms = performance.now();
		return code;
	}) : child.exited;
	const pgid = child.pid;
	liveGroups.add(pgid);
	if (!exitSweepInstalled) {
		exitSweepInstalled = true;
		process.on("exit", () => { killLiveGroups(); });
	}
	// Only the group created above; never a process found by name.
	const signalGroup = (name: "SIGTERM" | "SIGKILL"): boolean => {
		try { process.kill(-pgid, name); return true; } catch { return false; }
	};
	const sink = options.on_output ? new Sink(options.on_output, queueCap) : null;
	const budget: Budget = { total: totalCap, kept: 0 };
	const out = capture(child.stdout as ReadableStream<Uint8Array>, cap, "stdout", budget, sink);
	const err = capture(child.stderr as ReadableStream<Uint8Array>, cap, "stderr", budget, sink);
	const pipesClosed = Promise.all([out.done, err.done]);
	const { promise: aborted, resolve: onAbort } = Promise.withResolvers<void>();
	const abortListener = () => onAbort();
	abort?.addEventListener("abort", abortListener, { once: true });
	let timedOut = false, killed = false, settled = false;
	try {
		// Before any wait: if this process dies from here on, the reaper sweeps the group's session (unless outlive_parent).
		if (reaped) reaperSend("add", pgid);
		const deadlineAt = started + deadlineMs;
		const remaining = () => deadlineAt - performance.now();
		// Every wait also ends on abort, so an aborted call keeps no timer alive.
		const exited = await within(Promise.race([childExited, aborted]), remaining());
		if (abort?.aborted) throw abort.reason;
		if (exited) {
			const pipeWait = Math.min(graceMs, remaining());
			const closed = await within(Promise.race([pipesClosed, aborted]), pipeWait);
			if (abort?.aborted) throw abort.reason;
			if (closed) {
				// A descendant that redirected its pipes away is still in the group.
				signalGroup("SIGKILL");
			} else if (pipeWait < graceMs) {
				timedOut = true;
			} else {
				killed = signalGroup("SIGKILL");
				await within(pipesClosed, DRAIN_MS);
			}
		} else {
			timedOut = true;
		}
		if (timedOut) {
			killed = true;
			signalGroup("SIGTERM");
			await within(childExited, graceMs);
			signalGroup("SIGKILL");
			await within(pipesClosed, DRAIN_MS);
		}
		await within(childExited, graceMs);
		settled = true;
	} finally {
		abort?.removeEventListener("abort", abortListener);
		if (!settled) {
			// Aborted (or any other exception) mid-run: the group dies first.
			signalGroup("SIGKILL");
			await within(childExited, graceMs);
		}
		await Promise.all([out.cancel(), err.cancel()]);
		await pipesClosed;
		liveGroups.delete(pgid);
		if (reaped) { try { reaperSend("del", pgid); } catch { /* no reaper to tell; the group is already gone */ } }
		await sink?.finish(graceMs);
	}
	const signalCode = child.signalCode as keyof typeof constants.signals | null;
	const rc = child.exitCode ?? (signalCode ? -constants.signals[signalCode] : null);
	return {
		rc, timed_out: timedOut, killed,
		stdout: out.bytes(), stderr: err.bytes(), truncated: out.truncated || err.truncated,
		elapsed_s: (performance.now() - started) / 1000,
		total_truncated: out.perStream + err.perStream > totalCap,
		captured_bytes: budget.kept,
		streamed_bytes: sink?.streamed ?? 0, stream_dropped_bytes: sink?.dropped ?? 0, sink_error: sink?.error ?? null,
	};
}

/** stdio for `inherit_fds`: slot n becomes child fd n, so parent fd F sits in slot F; every other slot above 2 is closed. */
function inheritedStdio(stdin: Uint8Array | "ignore", fds: readonly number[]): [Uint8Array | "ignore" | number, "pipe" | number, "pipe" | number, ...("ignore" | number)[]] {
	const stdio: [Uint8Array | "ignore" | number, "pipe" | number, "pipe" | number, ...("ignore" | number)[]] = [stdin, "pipe", "pipe"];
	for (let slot = 3; slot <= Math.max(...fds); slot++) stdio.push(fds.includes(slot) ? slot : "ignore");
	return stdio;
}

export interface RunSyncOptions {
	/** Wall-clock bound in seconds; required and positive. */
	deadline_s: number;
	/** Bytes kept per stream. A child that writes more is stopped (`killed`, `truncated`, rc null). */
	max_output_bytes?: number;
	cwd?: string;
	/** Replaces the child's environment when given. */
	env?: Record<string, string>;
}

/**
 * Synchronous bounded run for SHORT LEAF commands only (a `ps -p`, an `lsof -t`), for callers that cannot await.
 * stdin is `/dev/null`. At the deadline the child gets SIGKILL and the result is `timed_out: true, rc: null`.
 * Output past `max_output_bytes` on either stream also stops it with SIGKILL (`killed`, `truncated`, rc null):
 * a synchronous call cannot keep draining a pipe it discards, so the cap bounds memory by stopping the writer.
 * There is NO process-group ownership: only the leader is signalled, so a descendant can outlive the call.
 * A command that can fork descendants must use async `run()`.
 */
export function runSync(argv: readonly string[], options: RunSyncOptions): RunResult {
	if (!Array.isArray(argv)) throw new TypeError("kitlib runSync takes an argv array, never a shell string");
	if (argv.length === 0 || argv.some(item => typeof item !== "string")) throw new TypeError("kitlib runSync needs a non-empty argv of strings");
	if (options === null || typeof options !== "object") throw new TypeError("kitlib runSync needs options with deadline_s");
	rejectUnknownOptions(options, SYNC_OPTION_KEYS, "runSync");
	if (process.platform !== "darwin" && process.platform !== "linux") throw new Error(`kitlib runSync needs POSIX; ${process.platform} is unsupported`);
	const deadlineMs = Math.max(1, Math.ceil(positive("deadline_s", options.deadline_s) * 1000));
	const cap = options.max_output_bytes ?? DEFAULT_MAX_OUTPUT_BYTES;
	if (!Number.isSafeInteger(cap) || cap < 0) throw new RangeError(`max_output_bytes must be a non-negative integer, got ${cap}`);
	const started = performance.now();
	const child = Bun.spawnSync([...argv], {
		cwd: options.cwd, env: options.env, stdin: "ignore", stdout: "pipe", stderr: "pipe",
		// maxBuffer 0 would mean unbounded, so a zero cap still stops at the first byte.
		timeout: deadlineMs, killSignal: "SIGKILL", maxBuffer: Math.max(cap, 1),
	});
	const timedOut = child.exitedDueToTimeout === true;
	const overflowed = child.exitedDueToMaxBuffer === true;
	const stdout = child.stdout ?? Buffer.alloc(0), stderr = child.stderr ?? Buffer.alloc(0);
	const signalCode = child.signalCode as keyof typeof constants.signals | null;
	const rc = timedOut || overflowed ? null : child.exitCode ?? (signalCode ? -constants.signals[signalCode] : null);
	return {
		rc, timed_out: timedOut, killed: timedOut || overflowed,
		stdout: new Uint8Array(stdout.subarray(0, cap)), stderr: new Uint8Array(stderr.subarray(0, cap)),
		truncated: overflowed || stdout.byteLength > cap || stderr.byteLength > cap,
		elapsed_s: (performance.now() - started) / 1000,
		total_truncated: false, captured_bytes: Math.min(stdout.byteLength, cap) + Math.min(stderr.byteLength, cap),
		streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null,
	};
}

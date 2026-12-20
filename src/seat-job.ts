import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import type { PipelineLedger, runBeadPipeline } from "./bead-pipeline.ts";
import { run, type RunOptions, type RunResult } from "./kitlib/run.ts";
import { makeLedgerLocator } from "./pipeline-effect-key.ts";

export interface SeatJobContext {
	cwd: string;
	ui?: { notify?: (message: string, level: "info" | "error") => void };
	getAsyncJobSnapshot?: () => unknown;
	startAsyncJob?: (
		label: string,
		run: (job: { signal: AbortSignal; reportProgress: (text: string) => unknown }) => Promise<string>,
		options: { intent: string },
	) => string;
}

export type RegisterSeatCommand<C> = (name: string, command: {
	description: string;
	handler: (args: string, ctx: C) => Promise<void>;
}) => void;

export function safeAsyncJobs(ctx: SeatJobContext): unknown {
	try {
		return ctx.getAsyncJobSnapshot?.() ?? null;
	} catch {
		return null;
	}
}

type JobEnv = Readonly<Record<string, string | undefined>>;
const seatLedgerPath = makeLedgerLocator(() => new Error("SEAT_JOB_INVALID_BEAD: usage: /conveyor <bead-id>"));

export function startConveyorJob(ctx: SeatJobContext, args: string, env: JobEnv, defaultTimeoutS: number, drive: typeof runBeadPipeline): boolean {
	const bead = args.trim();
	const refuse = (message: string) => ctx.ui?.notify?.(message, "error");
	if (ctx.startAsyncJob === undefined) {
		refuse("SEAT_JOB_UNAVAILABLE: this session cannot start conveyor jobs");
		return false;
	}
	const timeoutS = Number(env.PIPELINE_TIMEOUT_S ?? defaultTimeoutS);
	if (!Number.isFinite(timeoutS) || timeoutS <= 0) {
		refuse("SEAT_JOB_INVALID_TIMEOUT: PIPELINE_TIMEOUT_S must be positive");
		return false;
	}
	const repo = ctx.cwd;
	const resultDir = resolve(repo, env.PIPELINE_RESULT_DIR ?? "var/pipeline");
	let ledgerPath: string;
	try {
		ledgerPath = seatLedgerPath(resultDir, bead);
	} catch (error) {
		refuse(error instanceof Error ? error.message : String(error));
		return false;
	}
	let id: string;
	try {
		id = ctx.startAsyncJob(`conveyor ${bead}`, async ({ signal, reportProgress }) => {
			reportProgress(`Conveyor running ${bead}. Ledger: ${ledgerPath}`);
			const jobEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
			const result = await drive({
				bead, repo, resultDir, timeoutS, signal, env: jobEnv,
				boardChannel: env.PIPELINE_BOARD_CHANNEL?.trim() || null,
			});
			return `${result.state}: ${result.detail}\nLedger: ${result.ledgerPath}`;
		}, { intent: `Run conveyor for ${bead}` });
	} catch (error) {
		// OMP owns admission and throws when async.maxJobs is reached.
		refuse(`SEAT_JOB_LIMIT: ${error instanceof Error ? error.message : String(error)}`);
		return false;
	}
	ctx.ui?.notify?.(`Conveyor job ${id} started for ${bead}`, "info");
	return true;
}

export interface ChildRun {
	rc: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}

export type ShellOptions = {
	env: Record<string, string>;
	timeoutS: number;
	/** Give an in-flight seat checkout create time to return its owned path. */
	finishCheckoutCreate?: true;
} & Pick<RunOptions, "cwd" | "stdin" | "inherit_fds" | "signal" | "timings">;

export interface SeatRunScope {
	cwd: string;
	signal?: AbortSignal;
	ledger?: PipelineLedger;
	children: Set<Promise<RunResult>>;
}

// Parallel jobs in one seat share a process, not cancellation or tracker cwd.
export const seatRunScope = new AsyncLocalStorage<SeatRunScope>();

// Match the native land adapter's 120-second ovnfs operation allowance, not the role timeout.
const CHECKOUT_CREATE_DEADLINE_S = 120;

export async function runConveyorChild(argv: string[], { timeoutS, finishCheckoutCreate, ...options }: ShellOptions): Promise<ChildRun> {
	const scope = seatRunScope.getStore();
	// Read-only bootstrap resolves the real ledger identity before the run becomes abortable.
	const jobSignal = scope?.ledger === undefined ? undefined : scope.signal;
	jobSignal?.throwIfAborted();
	// Neither seat cancellation nor the ordinary pipeline deadline may interrupt this receipt.
	const creatingSeatCheckout = finishCheckoutCreate === true && jobSignal !== undefined;
	const signal = creatingSeatCheckout ? undefined : jobSignal;
	const child = run(argv, {
		...options, deadline_s: creatingSeatCheckout ? CHECKOUT_CREATE_DEADLINE_S : timeoutS, max_output_bytes: 4 << 20,
		cwd: options.cwd ?? scope?.cwd,
		signal: signal === undefined ? options.signal : options.signal === undefined ? signal : AbortSignal.any([signal, options.signal]),
	});
	scope?.children.add(child);
	let result: RunResult;
	try {
		result = await child;
	} finally {
		scope?.children.delete(child);
	}
	const decode = new TextDecoder();
	return {
		rc: result.rc,
		stdout: decode.decode(result.stdout),
		stderr: decode.decode(result.stderr),
		timedOut: result.timed_out || (options.timings?.exited_ms == null && result.killed),
	};
}

/** Standalone conveyor drivers release all their holds before process exit. Seat jobs use their own AbortSignal instead. */
const armedReleases = new Set<() => Promise<void>>();
let signalReleaseStarted = false;
function onTerminationSignal(signal: NodeJS.Signals): void {
	if (signalReleaseStarted) return;
	signalReleaseStarted = true;
	void Promise.allSettled([...armedReleases].map((release) => release())).then(() => process.exit(signal === "SIGINT" ? 130 : 143));
}

export function armSignalRelease(release: () => Promise<void>): () => void {
	if (armedReleases.size === 0) {
		signalReleaseStarted = false;
		process.on("SIGTERM", onTerminationSignal);
		process.on("SIGINT", onTerminationSignal);
	}
	armedReleases.add(release);
	return () => {
		armedReleases.delete(release);
		if (armedReleases.size === 0) {
			process.off("SIGTERM", onTerminationSignal);
			process.off("SIGINT", onTerminationSignal);
		}
	};
}

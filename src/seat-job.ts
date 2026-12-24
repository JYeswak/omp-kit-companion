import { AsyncLocalStorage } from "node:async_hooks";
import { isAbsolute, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import type { PipelineLedger, runBeadPipeline } from "./bead-pipeline.ts";
import { run, type RunOptions, type RunResult } from "./kitlib/run.ts";
import { makeLedgerLocator } from "./pipeline-effect-key.ts";
import { OWNER_SEAT_PATTERN } from "./checkout-owners.ts";
import { settlePipelineRemoval, stampPipelineCheckout } from "./checkout-settle-wire.ts";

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

export function startConveyorJob(ctx: SeatJobContext, args: string, env: JobEnv, drive: typeof runBeadPipeline): boolean {
	const bead = args.trim();
	const refuse = (message: string) => ctx.ui?.notify?.(message, "error");
	if (ctx.startAsyncJob === undefined) {
		refuse("SEAT_JOB_UNAVAILABLE: this session cannot start conveyor jobs");
		return false;
	}
	const timeoutS = env.PIPELINE_TIMEOUT_S === undefined ? undefined : Number(env.PIPELINE_TIMEOUT_S);
	if (timeoutS !== undefined && (!Number.isFinite(timeoutS) || timeoutS <= 0)) {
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

export type CheckoutInstance = { name: string; id: string; path: string };
type CheckoutCreate = Pick<PipelineLedger["checkouts"][number], "name" | "role"> & {
	run?: string;
	ticket?: string;
	seat?: string;
	repo?: string;
	base?: string | null;
};
type PendingCheckout = CheckoutCreate & { instance?: CheckoutInstance; removed?: true };
export type CancelRequest = { reason: string; by: string; attempt?: number; killed?: boolean; checkout?: PendingCheckout };
const CHECKOUT_RECOVERY_ERROR = "SEAT_CHECKOUT_CREATE_UNCONFIRMED";
const CHECKOUT_ROLES: Record<CheckoutCreate["role"], true> = { builder: true, parent: true, replay: true, pr: true, verifier: true, recovery: true };

export function readCancelRequestFile(file: string, attempt: number): CancelRequest | null {
	let value: CancelRequest;
	try {
		value = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new Error(`${CHECKOUT_RECOVERY_ERROR}: cannot read cancel request ${file}`, { cause: error });
	}
	if (value?.attempt !== attempt) return null;
	const pending = value.checkout;
	if (pending !== undefined && (
		typeof pending?.name !== "string" || !/^w1-[a-z0-9._-]{1,12}-[0-9a-f]{16}(?:-recover-[0-9a-f]{8})?$/.test(pending.name)
		|| !Object.hasOwn(CHECKOUT_ROLES, pending.role)
		|| (pending.instance !== undefined && (pending.instance?.name !== pending.name || typeof pending.instance.id !== "string"
			|| !pending.instance.id || typeof pending.instance.path !== "string" || !isAbsolute(pending.instance.path)))
		|| (pending.removed !== undefined && (pending.removed !== true || pending.instance === undefined))
	)) throw new Error(`${CHECKOUT_RECOVERY_ERROR}: malformed pending checkout in ${file}`);
	return {
		...value,
		reason: typeof value.reason === "string" && value.reason.trim() !== "" ? value.reason.trim() : "no reason recorded",
		by: typeof value.by === "string" && value.by !== "" ? value.by : "unknown",
	};
}

export async function reconcileCancelledCheckout(file: string, request: CancelRequest, ovnfs: string, options: { cwd: string; env: Record<string, string> }): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
	const pending = request.checkout;
	if (pending === undefined) throw new Error("missing pending checkout");
	const { name } = pending;
	if (pending.removed === true && pending.instance !== undefined) return { ok: true, path: pending.instance.path };
	const opts = { ...options, deadline_s: 30, max_output_bytes: 64 * 1024 };
	const encode = new TextDecoder();
	const looked = await run([ovnfs, "ls", name, "--json"], opts).catch(() => null);
	const instance = looked?.rc === 0 && !looked.truncated ? checkoutFromListing(encode.decode(looked.stdout), name) : null;
	if (instance === null) {
		// A name never observed may still be getting created. A previously bound instance can be proved gone.
		if (pending.instance !== undefined && looked?.rc === 1 && !looked.truncated && !looked.timed_out
			&& encode.decode(looked.stderr).trim() === `ls: no checkout ${name}`) return { ok: true, path: pending.instance.path };
		return { ok: false, reason: `${CHECKOUT_RECOVERY_ERROR}: native readback could not resolve checkout ${name}` };
	}
	if (pending.instance !== undefined && (instance.id !== pending.instance.id || instance.path !== pending.instance.path))
		return { ok: false, reason: `${CHECKOUT_RECOVERY_ERROR}: checkout ${name} changed instance` };
	pending.instance = instance;
	const persist = () => atomicReplaceBytes(file, Buffer.from(`${JSON.stringify(request)}\n`), { mode: 0o600, durability: "full" });
	persist();
	const removed = await settlePipelineRemoval({
		name, repo: options.cwd, env: { ...options.env, PIPELINE_OVNFS: ovnfs },
		run: pending.run, ticket: pending.ticket, role: pending.role,
		recover: { id: instance.id, path: instance.path, base: pending.base ?? "", seat: pending.seat ?? "" },
	});
	if (removed.rc !== 0) return { ok: false, reason: `${CHECKOUT_RECOVERY_ERROR}: ${name} retained: ${removed.stderr}` };
	pending.removed = true;
	persist();
	return { ok: true, path: instance.path };
}

export function checkoutFromListing(stdout: string, name: string): CheckoutInstance | null {
	try {
		const listing = JSON.parse(stdout) as { checkouts?: unknown };
		if (!Array.isArray(listing?.checkouts)) return null;
		const matches = listing.checkouts.filter(row => row?.name === name);
		const row = matches[0];
		if (matches.length !== 1 || typeof row.id !== "string" || !row.id || typeof row.path !== "string" || !isAbsolute(row.path)) return null;
		return { name, id: row.id, path: row.path };
	} catch {
		return null;
	}
}

export type ShellOptions = {
	env: Record<string, string>;
	timeoutS: number;
	/** Own the named checkout and recover its identity if creation loses its reply. */
	finishCheckoutCreate?: CheckoutCreate;
} & Pick<RunOptions, "cwd" | "stdin" | "inherit_fds" | "signal" | "timings">;

export interface SeatRunScope {
	cwd: string;
	signal?: AbortSignal;
	ledger?: PipelineLedger;
	children: Set<Promise<RunResult>>;
	checkoutNonce?: string;
	checkoutInFlight?: PendingCheckout;
}

// Parallel jobs in one seat share a process, not cancellation or tracker cwd.
export const seatRunScope = new AsyncLocalStorage<SeatRunScope>();

// Match the native land adapter's 120-second ovnfs operation allowance, not the role timeout.
const CHECKOUT_CREATE_DEADLINE_S = 120;

type StampableCheckoutCreate = CheckoutCreate & { run: string; ticket: string; seat: string; repo: string; role: string };

/** Refuse before creating a checkout whose owner stamp could not be written with complete identity. */
function requireStampableCheckoutCreate(input: CheckoutCreate): StampableCheckoutCreate {
	if (!input.run || !input.ticket || !input.role || !input.seat
		|| !OWNER_SEAT_PATTERN.test(input.seat) || !input.repo) {
		throw new Error(`${CHECKOUT_RECOVERY_ERROR}: refusing to create checkout ${input.name}: owner stamp metadata is incomplete or invalid (run, ticket, role, enrolled seat, repo are required)`);
	}
	return input as StampableCheckoutCreate;
}

export async function runConveyorChild(argv: string[], { timeoutS, finishCheckoutCreate, ...options }: ShellOptions): Promise<ChildRun> {
	const scope = seatRunScope.getStore();
	// Read-only bootstrap resolves the real ledger identity before the run becomes abortable.
	const jobSignal = scope?.ledger === undefined ? undefined : scope.signal;
	jobSignal?.throwIfAborted();
	const create = finishCheckoutCreate === undefined ? undefined : requireStampableCheckoutCreate(finishCheckoutCreate);
	// Before the next station starts, a reported path is already owned by its ledger.
	if (scope !== undefined) scope.checkoutInFlight = jobSignal === undefined ? undefined : create;
	const creatingSeatCheckout = create !== undefined && jobSignal !== undefined;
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
	const output = {
		rc: result.rc,
		stdout: decode.decode(result.stdout),
		stderr: decode.decode(result.stderr),
		timedOut: result.timed_out || (options.timings?.exited_ms == null && result.killed),
	};
	if (creatingSeatCheckout) {
		if (output.timedOut || output.rc === null || output.rc < 0
			|| (output.rc === 0 && !isAbsolute(output.stdout.trim().split("\n").at(-1) ?? ""))) {
			throw new Error(`${CHECKOUT_RECOVERY_ERROR}: lost create reply for ${create.name}`);
		}
	}
	if (create !== undefined && output.rc === 0) {
		const binary = argv[0] ?? "ovnfs";
		const createdPath = output.stdout.trim().split("\n").at(-1) ?? "";
		const listed = await run([binary, "ls", create.name, "--json"], {
			cwd: options.cwd, env: options.env, deadline_s: 10, max_output_bytes: 1 << 20,
		});
		const instance = listed.rc === 0 && !listed.timed_out && !listed.killed && !listed.truncated
			? checkoutFromListing(new TextDecoder().decode(listed.stdout), create.name) : null;
		if (instance === null || instance.path !== createdPath) {
			throw new Error(`${CHECKOUT_RECOVERY_ERROR}: checkout ${create.name} at ${createdPath} was not confirmed; retained`);
		}
		const stamped = stampPipelineCheckout({
			name: instance.name, path: instance.path, repo: create.repo, env: options.env,
			run: create.run, ticket: create.ticket, role: create.role,
			seat: create.seat, base: create.base, ovnfsId: instance.id,
		});
		if (!stamped.ok) throw new Error(`${CHECKOUT_RECOVERY_ERROR}: checkout ${instance.name} could not be stamped: ${stamped.message}; retained`);
		if (scope?.checkoutInFlight !== undefined) scope.checkoutInFlight.instance = instance;
	}
	if (creatingSeatCheckout) jobSignal.throwIfAborted();
	return output;
}

/** Standalone conveyor drivers release all their holds before process exit. Seat jobs use their own AbortSignal instead. */
const armedReleases = new Set<() => Promise<void>>();
let signalReleaseStarted = false;
let terminationSignal: NodeJS.Signals | null = null;
export function terminationSignalReceived(): NodeJS.Signals | null { return terminationSignal; }
function onTerminationSignal(signal: NodeJS.Signals): void {
	if (signalReleaseStarted) return;
	signalReleaseStarted = true;
	terminationSignal = signal;
	void Promise.allSettled([...armedReleases].map((release) => release())).then(() => process.exit(signal === "SIGINT" ? 130 : signal === "SIGHUP" ? 129 : 143));
}

export function armSignalRelease(release: () => Promise<void>): () => void {
	if (armedReleases.size === 0) {
		signalReleaseStarted = false;
		terminationSignal = null;
		process.on("SIGTERM", onTerminationSignal);
		process.on("SIGINT", onTerminationSignal);
		process.on("SIGHUP", onTerminationSignal);
	}
	armedReleases.add(release);
	return () => {
		armedReleases.delete(release);
		if (armedReleases.size === 0) {
			process.off("SIGTERM", onTerminationSignal);
			process.off("SIGINT", onTerminationSignal);
			process.off("SIGHUP", onTerminationSignal);
		}
	};
}

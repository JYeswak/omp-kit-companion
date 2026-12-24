import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { run as runBounded } from "../kitlib/run.ts";
import type { PresentationResult } from "../output.ts";
import { nativeRchExecutor, parseRchStatus, type RchStatus, type RchWorker } from "../rch-cycle.ts";

export const RCH_RECLAIM_WORKERS = ["contabo-1", "contabo-2", "contabo-3", "contabo-4"] as const;
export const RCH_RECLAIM_FLOOR_GB = 30;
export const RCH_RECLAIM_INTERVAL_SECONDS = 3600;
export const RCH_RECLAIM_JOB = "rch-reclaim-schedule";
export const RCH_RECLAIM_LABEL = "com.omp-kit.rch-reclaim-schedule";
export const RCH_RECLAIM_CACHE_CLEAN_DEADLINE_S = 120;

export type ReclaimClass = "AUTO" | "OWNER-ONLY" | "IGNORE";

export interface ReclaimRoots {
	developerRoot: string;
	offrootRoot: string;
}

export interface ReclaimCandidate {
	path: string;
	verdict?: string;
	reason?: string;
	class?: string;
	kb?: number;
}

export interface ReclaimOwnerOnly {
	path: string;
	kb: number;
	owner: string;
	class: "OWNER-ONLY";
}

export interface ReclaimCommandResult {
	ok: boolean;
	exit: number | null;
	stdout: string;
	timedOut?: boolean;
	detail?: string;
}

export interface ReclaimCacheClean {
	ok: boolean;
	removedCount: number | null;
	removedBytes: number;
	failedCount: number | null;
	detail?: string;
}

export interface ReclaimExecutor {
	run(args: readonly string[], deadlineS: number): Promise<ReclaimCommandResult>;
	runWorkerCacheClean(worker: string, base: string, deadlineS: number): Promise<ReclaimCommandResult>;
}

export interface ReclaimPageTask {
	text: string;
	labels: Record<string, string>;
}

export interface ReclaimPageResult {
	ok: boolean;
	taskId?: string;
	error?: string;
}

export interface ReclaimScheduleDeps {
	now: () => number;
	executor: ReclaimExecutor;
	readState: (path: string) => string | null;
	writeState: (path: string, text: string) => void;
	log: (record: ReclaimRunRecord) => void;
	page: (task: ReclaimPageTask) => Promise<ReclaimPageResult> | ReclaimPageResult;
}

export interface RchReclaimScheduleInput {
	home: string;
}

export type ReclaimRunStatus =
	| "SKIPPED-OVER-FLOOR"
	| "SKIPPED-IN-FLIGHT"
	| "SKIPPED-UNKNOWN-WORKER"
	| "SKIPPED-UNKNOWN-FREE"
	| "SKIPPED-DRAIN-FAILED"
	| "SKIPPED-PREVIEW-FAILED"
	| "SKIPPED-APPLY-FAILED"
	| "RECLAIMED"
	| "CACHE_CLEAN_FAILED"
	| "ENABLE_FAILED"
	| "PROBE_FAILED"
	| "STATUS_UNAVAILABLE";

export interface ReclaimRunRecord {
	at: string;
	worker: string;
	status: ReclaimRunStatus;
	floorGb: number;
	freeBeforeGb: number | null;
	freeAfterGb: number | null;
	reclaimedBytes: number;
	cacheClean: ReclaimCacheClean | null;
	ownerOnly: ReclaimOwnerOnly[];
	workers: { id: string; freeGb: number | null }[];
	page: { posted: boolean; taskId?: string; error?: string } | null;
	probeOk: boolean | null;
	enableRetries: number;
	detail?: string;
}

export interface RchReclaimScheduleResult {
	overall: "OK" | "FINDINGS";
	worker: string;
	status: ReclaimRunStatus;
	floorGb: number;
	freeBeforeGb: number | null;
	freeAfterGb: number | null;
	reclaimedBytes: number;
	cacheClean: ReclaimCacheClean | null;
	ownerOnly: ReclaimOwnerOnly[];
	page: { posted: boolean; taskId?: string; error?: string } | null;
	probeOk: boolean | null;
	enableRetries: number;
	detail?: string;
}

export function defaultReclaimRoots(): ReclaimRoots {
	const home = homedir();
	return {
		developerRoot: join(home, "Developer"),
		offrootRoot: join(home, "rch-build", "rch-remote", "offroot"),
	};
}

function isUnderRoot(path: string, root: string): boolean {
	return path === root || path.startsWith(`${root}/`);
}

function isAutoPath(path: string): boolean {
	if (path.includes("/.rch-target-")) return true;
	if (path.includes("/.rch-target")) return true;
	if (path.endsWith("/rch-cargo-cache-*")) return false;
	const base = path.split("/").pop() ?? "";
	return base === ".rch-target" || base.startsWith(".rch-target-") || base.startsWith("rch-cargo-cache-");
}

/** Classify one `rch gc` preview entry. A preview verdict alone is not enough:
 * a project tree or a clean overlay is owner-only even when `rch gc` marks it collect. */
export function classifyReclaimCandidate(candidate: ReclaimCandidate, roots: ReclaimRoots = defaultReclaimRoots()): ReclaimClass {
	if (candidate.reason === "source-ownership") return "OWNER-ONLY";
	if (isUnderRoot(candidate.path, roots.developerRoot) || isUnderRoot(candidate.path, roots.offrootRoot)) return "OWNER-ONLY";
	if (candidate.verdict !== "collect") return "IGNORE";
	return isAutoPath(candidate.path) ? "AUTO" : "IGNORE";
}

function ownerForPath(path: string, roots: ReclaimRoots): string {
	if (isUnderRoot(path, roots.developerRoot)) {
		const rest = path.slice(roots.developerRoot.length + 1);
		const first = rest.split("/")[0];
		return first === "" ? "Developer" : first;
	}
	if (isUnderRoot(path, roots.offrootRoot)) return "rch-build/rch-remote/offroot";
	const parts = path.split("/").filter(Boolean);
	return parts.at(-1) ?? path;
}

function formatGb(kb: number): string {
	return (kb * 1024 / 1024 ** 3).toFixed(2);
}

function object(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function commandOk(result: ReclaimCommandResult): boolean {
	return result.ok !== false && result.exit === 0 && result.timedOut !== true;
}

function jsonSuccess(result: ReclaimCommandResult): boolean {
	if (!commandOk(result)) return false;
	const envelope = object(parseJson(result.stdout));
	return envelope?.success === true;
}

function workerFromStatus(status: RchStatus, id: string): RchWorker | undefined {
	return status.workers.find(worker => worker.id === id);
}

function activeBuildWorkers(envelope: unknown): Set<string> {
	const ids = new Set<string>();
	const daemon = object(object(envelope)?.data)?.daemon;
	const rows = object(daemon)?.active_builds;
	if (!Array.isArray(rows)) return ids;
	for (const row of rows) {
		const record = object(row);
		const worker = typeof record?.worker_id === "string" ? record.worker_id
			: typeof record?.worker === "string" ? record.worker
			: typeof record?.workerId === "string" ? record.workerId : null;
		if (worker) ids.add(worker);
	}
	return ids;
}

interface ParsedStatus {
	status: RchStatus;
	activeWorkers: Set<string>;
}

function parseStatusResult(result: ReclaimCommandResult): ParsedStatus | null {
	if (!commandOk(result)) return null;
	const parsed = parseJson(result.stdout);
	const status = parseRchStatus(parsed);
	if (!status) return null;
	return { status, activeWorkers: activeBuildWorkers(parsed) };
}

interface ParsedGc {
	ok: boolean;
	entries: ReclaimCandidate[];
	skipped: ReclaimCandidate[];
	freedKb: number | null;
	wouldFreeKb: number | null;
}

function parseGc(result: ReclaimCommandResult, workerId: string, apply: boolean): ParsedGc | null {
	if (!commandOk(result)) return null;
	const envelope = object(parseJson(result.stdout));
	if (envelope?.success !== true) return null;
	const data = object(envelope.data);
	const workers = data && Array.isArray(data.workers) ? data.workers : [];
	const row = workers.map(object).find(candidate => candidate?.id === workerId);
	if (!row || row.ok !== true || row.phase !== "complete" || row.timed_out === true || row.error) return null;
	const parseEntries = (value: unknown): ReclaimCandidate[] | null => {
		if (!Array.isArray(value)) return null;
		const parsed: ReclaimCandidate[] = [];
		for (const item of value) {
			const record = object(item);
			if (!record || typeof record.path !== "string" || record.path === "") return null;
			parsed.push({
				path: record.path,
				verdict: typeof record.verdict === "string" ? record.verdict : undefined,
				reason: typeof record.reason === "string" ? record.reason : undefined,
				class: typeof record.class === "string" ? record.class : undefined,
				kb: typeof record.kb === "number" && Number.isFinite(record.kb) && record.kb >= 0 ? record.kb : undefined,
			});
		}
		return parsed;
	};
	const entries = row.dirs === undefined && apply ? [] : parseEntries(row.dirs);
	const skipped = parseEntries(row.skipped) ?? [];
	if (!entries) return null;
	return {
		ok: true,
		entries,
		skipped,
		freedKb: apply ? (typeof row.freed_kb === "number" && Number.isFinite(row.freed_kb) && row.freed_kb >= 0 ? row.freed_kb : null) : null,
		wouldFreeKb: !apply && typeof row.would_free_kb === "number" && Number.isFinite(row.would_free_kb) && row.would_free_kb >= 0 ? row.would_free_kb : null,
	};
}

function parseCacheClean(result: ReclaimCommandResult): ReclaimCacheClean {
	const envelope = object(parseJson(result.stdout));
	const data = object(envelope?.data);
	const removedCount = typeof data?.removed_count === "number" && Number.isFinite(data.removed_count) ? data.removed_count : null;
	const removedBytes = typeof data?.removed_bytes === "number" && Number.isFinite(data.removed_bytes) && data.removed_bytes >= 0 ? data.removed_bytes : 0;
	const failedCount = Array.isArray(data?.failed) ? data.failed.length : null;
	const ok = commandOk(result) && envelope?.success === true && (failedCount === null || failedCount === 0);
	const detail = ok ? undefined
		: failedCount !== null && failedCount > 0 ? `rch cache clean reported ${failedCount} failed paths`
		: envelope?.success !== true ? "rch cache clean did not return success"
		: `rch cache clean exited ${result.exit ?? "unknown"}`;
	return { ok, removedCount, removedBytes, failedCount, ...(detail !== undefined ? { detail } : {}) };
}

async function runWorkerCacheClean(executor: ReclaimExecutor, worker: string, base: string, deadlineS: number): Promise<ReclaimCommandResult> {
	try {
		return await executor.runWorkerCacheClean(worker, base, deadlineS);
	} catch (error) {
		return { ok: false, exit: null, stdout: "", timedOut: false, detail: error instanceof Error ? error.message : String(error) };
	}
}

async function runCommand(executor: ReclaimExecutor, args: readonly string[], deadlineS: number): Promise<ReclaimCommandResult> {
	try {
		return await executor.run(args, deadlineS);
	} catch (error) {
		return { ok: false, exit: null, stdout: "", timedOut: false, detail: error instanceof Error ? error.message : String(error) };
	}
}

async function enableWorker(executor: ReclaimExecutor, worker: string): Promise<{ ok: boolean; retries: number; detail?: string }> {
	const first = await runCommand(executor, ["workers", "enable", worker, "--json"], 30);
	if (jsonSuccess(first)) return { ok: true, retries: 0 };
	const retry = await runCommand(executor, ["workers", "enable", worker, "--json"], 30);
	if (jsonSuccess(retry)) return { ok: true, retries: 1 };
	return { ok: false, retries: 1, detail: retry.detail ?? first.detail ?? `enable returned ${retry.exit ?? "unknown"}` };
}

async function probeWorker(executor: ReclaimExecutor, worker: string): Promise<boolean> {
	const result = await runCommand(executor, ["workers", "probe", worker, "--json"], 30);
	if (!commandOk(result)) return false;
	const envelope = object(parseJson(result.stdout));
	if (envelope?.success !== true) return false;
	const results = object(envelope.data)?.results;
	if (!Array.isArray(results)) return false;
	return results.some(row => {
		const record = object(row);
		return record?.id === worker && record?.status === "ok";
	});
}

function ownerOnlyFromEntries(entries: readonly ReclaimCandidate[], roots: ReclaimRoots): ReclaimOwnerOnly[] {
	const seen = new Set<string>();
	const out: ReclaimOwnerOnly[] = [];
	for (const entry of entries) {
		if (classifyReclaimCandidate(entry, roots) !== "OWNER-ONLY" || entry.kb === undefined) continue;
		if (seen.has(entry.path)) continue;
		seen.add(entry.path);
		out.push({ path: entry.path, kb: entry.kb, owner: ownerForPath(entry.path, roots), class: "OWNER-ONLY" });
	}
	return out;
}

function statePathFor(home: string): string {
	return join(process.env.XDG_STATE_HOME ?? join(home, ".local", "state"), "omp-kit", "rch-reclaim-schedule.json");
}

function readCursor(deps: ReclaimScheduleDeps, statePath: string): number {
	const text = deps.readState(statePath);
	if (!text) return 0;
	try {
		const parsed = object(JSON.parse(text));
		if (parsed && Number.isInteger(parsed.next) && typeof parsed.next === "number") {
			const next = parsed.next as number;
			return ((next % RCH_RECLAIM_WORKERS.length) + RCH_RECLAIM_WORKERS.length) % RCH_RECLAIM_WORKERS.length;
		}
	} catch {
		return 0;
	}
	return 0;
}

function writeCursor(deps: ReclaimScheduleDeps, statePath: string, next: number): void {
	try {
		deps.writeState(statePath, `${JSON.stringify({ next })}\n`);
	} catch {
		// A cursor write failure does not make the reclaim itself unsafe.
	}
}

function recordWorkers(status: RchStatus | null): { id: string; freeGb: number | null }[] {
	if (!status) return [];
	return status.workers.map(worker => ({ id: worker.id, freeGb: worker.buildDiskFreeGb }));
}

function buildPageText(worker: string, freeGb: number, reclaimedBytes: number, ownerOnly: readonly ReclaimOwnerOnly[]): string {
	const shortfall = RCH_RECLAIM_FLOOR_GB - freeGb;
	const owners = ownerOnly.length === 0
		? "none reported"
		: ownerOnly.map(entry => `${entry.path} (${formatGb(entry.kb)} GiB, owner ${entry.owner})`).join("; ");
	return `RCH reclaim floor still unmet on ${worker} after scheduled reclaim: free ${freeGb.toFixed(2)} GiB < required ${RCH_RECLAIM_FLOOR_GB} GiB (shortfall ${shortfall.toFixed(2)} GiB, reclaimed ${reclaimedBytes} bytes). OWNER-ONLY consumers (never deleted): ${owners}. Page the owner to reclaim owner-only bytes.`;
}

export async function runRchReclaimSchedule(input: RchReclaimScheduleInput, deps: ReclaimScheduleDeps): Promise<RchReclaimScheduleResult> {
	const roots = defaultReclaimRoots();
	const cacheBase = dirname(roots.offrootRoot);
	const statePath = statePathFor(input.home);
	const cursor = readCursor(deps, statePath);
	const workerId = RCH_RECLAIM_WORKERS[cursor]!;
	const nextCursor = (cursor + 1) % RCH_RECLAIM_WORKERS.length;
	writeCursor(deps, statePath, nextCursor);

	const recordAndReturn = (status: ReclaimRunStatus, fields: {
		freeBeforeGb?: number | null;
		freeAfterGb?: number | null;
		reclaimedBytes?: number;
		cacheClean?: ReclaimCacheClean | null;
		ownerOnly?: ReclaimOwnerOnly[];
		page?: { posted: boolean; taskId?: string; error?: string } | null;
		probeOk?: boolean | null;
		enableRetries?: number;
		detail?: string;
		workers?: RchStatus | null;
	}): RchReclaimScheduleResult => {
		const result: RchReclaimScheduleResult = {
			overall: "OK",
			worker: workerId,
			status,
			floorGb: RCH_RECLAIM_FLOOR_GB,
			freeBeforeGb: fields.freeBeforeGb ?? null,
			freeAfterGb: fields.freeAfterGb ?? null,
			reclaimedBytes: fields.reclaimedBytes ?? 0,
			cacheClean: fields.cacheClean ?? null,
			ownerOnly: fields.ownerOnly ?? [],
			page: fields.page ?? null,
			probeOk: fields.probeOk ?? null,
			enableRetries: fields.enableRetries ?? 0,
			...(fields.detail !== undefined ? { detail: fields.detail } : {}),
		};
		const record: ReclaimRunRecord = {
			at: new Date(deps.now()).toISOString(),
			worker: workerId,
			status: result.status,
			floorGb: result.floorGb,
			freeBeforeGb: result.freeBeforeGb,
			freeAfterGb: result.freeAfterGb,
			reclaimedBytes: result.reclaimedBytes,
			cacheClean: result.cacheClean,
			ownerOnly: result.ownerOnly,
			workers: recordWorkers(fields.workers ?? null),
			page: result.page,
			probeOk: result.probeOk,
			enableRetries: result.enableRetries,
			...(fields.detail !== undefined ? { detail: fields.detail } : {}),
		};
		deps.log(record);
		result.overall = result.page !== null || result.status === "CACHE_CLEAN_FAILED" ? "FINDINGS" : "OK";
		return result;
	};

	const first = await runCommand(deps.executor, ["status", "--json"], 30);
	const firstParsed = parseStatusResult(first);
	if (!firstParsed) {
		return recordAndReturn("STATUS_UNAVAILABLE", { detail: first.detail ?? `status returned ${first.exit ?? "unknown"}` });
	}
	const worker = workerFromStatus(firstParsed.status, workerId);
	if (!worker) {
		return recordAndReturn("SKIPPED-UNKNOWN-WORKER", { workers: firstParsed.status, detail: `worker ${workerId} absent from status` });
	}
	const freeBeforeGb = worker.buildDiskFreeGb;
	if (freeBeforeGb === null) {
		return recordAndReturn("SKIPPED-UNKNOWN-FREE", { freeBeforeGb: null, workers: firstParsed.status, detail: "build-disk free telemetry absent" });
	}
	if (freeBeforeGb >= RCH_RECLAIM_FLOOR_GB) {
		return recordAndReturn("SKIPPED-OVER-FLOOR", { freeBeforeGb, freeAfterGb: freeBeforeGb, workers: firstParsed.status });
	}
	if (worker.used > 0 || firstParsed.activeWorkers.has(workerId) || firstParsed.status.queued > 0) {
		return recordAndReturn("SKIPPED-IN-FLIGHT", { freeBeforeGb, freeAfterGb: freeBeforeGb, workers: firstParsed.status, detail: "build in flight or queued work on the worker" });
	}

	const drain = await runCommand(deps.executor, ["workers", "drain", workerId, "--yes", "--json"], 30);
	if (!jsonSuccess(drain)) {
		const enabled = await enableWorker(deps.executor, workerId);
		const probeOk = await probeWorker(deps.executor, workerId);
		const final = parseStatusResult(await runCommand(deps.executor, ["status", "--json"], 30));
		const finalWorker = final ? workerFromStatus(final.status, workerId) : undefined;
		return recordAndReturn("SKIPPED-DRAIN-FAILED", {
			freeBeforeGb,
			freeAfterGb: finalWorker?.buildDiskFreeGb ?? freeBeforeGb,
			probeOk,
			enableRetries: enabled.retries,
			workers: final?.status ?? firstParsed.status,
			detail: drain.detail ?? `drain returned ${drain.exit ?? "unknown"}`,
		});
	}
	const drainedParsed = parseStatusResult(await runCommand(deps.executor, ["status", "--json"], 30));
	const drainedWorker = drainedParsed ? workerFromStatus(drainedParsed.status, workerId) : undefined;
	if (!drainedParsed || !drainedWorker || drainedWorker.status !== "drained" || drainedWorker.used !== 0) {
		const enabled = await enableWorker(deps.executor, workerId);
		const probeOk = await probeWorker(deps.executor, workerId);
		const final = parseStatusResult(await runCommand(deps.executor, ["status", "--json"], 30));
		return recordAndReturn("SKIPPED-IN-FLIGHT", {
			freeBeforeGb,
			freeAfterGb: final ? (workerFromStatus(final.status, workerId)?.buildDiskFreeGb ?? freeBeforeGb) : freeBeforeGb,
			probeOk,
			enableRetries: enabled.retries,
			workers: final?.status ?? drainedParsed?.status ?? firstParsed.status,
			detail: "drained worker did not report drained with used_slots=0",
		});
	}

	const cacheResult = await runWorkerCacheClean(deps.executor, workerId, cacheBase, RCH_RECLAIM_CACHE_CLEAN_DEADLINE_S);
	const cacheClean = parseCacheClean(cacheResult);

	let previewParsed: ParsedGc | null = null;
	const preview = await runCommand(deps.executor, ["gc", "--workers", workerId, "--json"], 960);
	if (!commandOk(preview)) {
		const enabled = await enableWorker(deps.executor, workerId);
		const probeOk = await probeWorker(deps.executor, workerId);
		const final = parseStatusResult(await runCommand(deps.executor, ["status", "--json"], 30));
		return recordAndReturn("SKIPPED-PREVIEW-FAILED", {
			freeBeforeGb,
			freeAfterGb: final ? (workerFromStatus(final.status, workerId)?.buildDiskFreeGb ?? freeBeforeGb) : freeBeforeGb,
			probeOk,
			enableRetries: enabled.retries,
			workers: final?.status ?? firstParsed.status,
			detail: preview.detail ?? `gc preview returned ${preview.exit ?? "unknown"}`,
		});
	}
	previewParsed = parseGc(preview, workerId, false);
	if (!previewParsed) {
		const enabled = await enableWorker(deps.executor, workerId);
		const probeOk = await probeWorker(deps.executor, workerId);
		const final = parseStatusResult(await runCommand(deps.executor, ["status", "--json"], 30));
		return recordAndReturn("SKIPPED-PREVIEW-FAILED", {
			freeBeforeGb,
			freeAfterGb: final ? (workerFromStatus(final.status, workerId)?.buildDiskFreeGb ?? freeBeforeGb) : freeBeforeGb,
			probeOk,
			enableRetries: enabled.retries,
			workers: final?.status ?? firstParsed.status,
			detail: "gc preview was not a complete successful response for this worker",
		});
	}

	const apply = await runCommand(deps.executor, ["gc", "--workers", workerId, "--apply", "--json"], 960);
	const applyParsed = parseGc(apply, workerId, true);
	let reclaimedBytes = cacheClean.removedBytes;
	let status: ReclaimRunStatus = "RECLAIMED";
	let detail: string | undefined;
	if (!applyParsed) {
		status = "SKIPPED-APPLY-FAILED";
		detail = apply.detail ?? `gc --apply returned ${apply.exit ?? "unknown"}`;
	} else if (applyParsed.freedKb !== null) {
		reclaimedBytes += applyParsed.freedKb * 1024;
	}

	const enabled = await enableWorker(deps.executor, workerId);
	const probeOk = await probeWorker(deps.executor, workerId);
	const final = parseStatusResult(await runCommand(deps.executor, ["status", "--json"], 30));
	const finalWorker = final ? workerFromStatus(final.status, workerId) : undefined;
	const freeAfterGb = finalWorker?.buildDiskFreeGb ?? null;
	if (status === "RECLAIMED" && !enabled.ok) status = "ENABLE_FAILED";
	else if (status === "RECLAIMED" && !probeOk) status = "PROBE_FAILED";
	else if (status === "RECLAIMED" && !cacheClean.ok) {
		status = "CACHE_CLEAN_FAILED";
		detail = cacheClean.detail ?? "rch cache clean failed";
	}
	if (!enabled.ok && detail === undefined) detail = enabled.detail;

	const ownerOnly = [
		...ownerOnlyFromEntries(previewParsed.entries, roots),
		...(applyParsed ? ownerOnlyFromEntries(applyParsed.skipped, roots) : []),
	];
	let page: ReclaimRunRecord["page"] = null;
	if (freeAfterGb !== null && freeAfterGb < RCH_RECLAIM_FLOOR_GB) {
		const posted = await deps.page({
			text: buildPageText(workerId, freeAfterGb, reclaimedBytes, ownerOnly),
			labels: { kind: "rch-reclaim-floor", worker: workerId, floor_gb: String(RCH_RECLAIM_FLOOR_GB) },
		});
		page = { posted: posted.ok, ...(posted.taskId !== undefined ? { taskId: posted.taskId } : {}), ...(posted.error !== undefined ? { error: posted.error } : {}) };
	}

	return recordAndReturn(status, {
		freeBeforeGb,
		freeAfterGb,
		reclaimedBytes,
		cacheClean,
		ownerOnly,
		page,
		probeOk,
		enableRetries: enabled.retries,
		workers: final?.status ?? firstParsed.status,
		...(detail !== undefined ? { detail } : {}),
	});
}

// The service invokes the sanctioned native RCH sequence and rch cache clean on the drained worker;
// it never touches worker paths itself.
export async function runRchReclaimService(
	home: string,
	recordJobReceipt: (home: string, job: string, receipt: Record<string, unknown>) => boolean,
	runLoad: { load1: number; ncpu: number },
): Promise<PresentationResult> {
	const rchBin = Bun.which("rch");
	if (!rchBin) {
		return { code: 2, data: { overall: "NOT_RUN" }, verification: "NOT_RUN",
			errors: [{ code: "RCH_UNAVAILABLE", message: "rch is not on PATH",
				remediation: "Install the rch CLI and retry; no worker was drained or reclaimed." }] };
	}

	const native = nativeRchExecutor(realpathSync(rchBin), home);
	let sshTargets: Map<string, { host: string; user: string }> | null = null;
	let sshTargetsError: string | null = null;
	async function workerSshTarget(worker: string): Promise<{ host: string; user: string } | null> {
		if (sshTargets === null) {
			const listed = await native.capture(["workers", "list", "--format", "json"], 30_000);
			const envelope = listed.state === "exited" && listed.exit === 0 ? object(parseJson(listed.stdout)) : null;
			const data = object(envelope?.data);
			const rows = data && Array.isArray(data.workers) ? data.workers : [];
			sshTargets = new Map();
			for (const item of rows) {
				const row = object(item);
				if (row && typeof row.id === "string" && typeof row.host === "string" && typeof row.user === "string") {
					sshTargets.set(row.id, { host: row.host, user: row.user });
				}
			}
			if (listed.state !== "exited" || listed.exit !== 0 || rows.length === 0) {
				sshTargetsError = listed.state !== "exited" || listed.exit !== 0
					? `rch workers list ${listed.state}${listed.exit === null ? "" : ` rc ${listed.exit}`}`
					: "rch workers list returned no workers";
			}
		}
		const target = sshTargets.get(worker) ?? null;
		if (target === null && sshTargetsError !== null) sshTargetsError = `${sshTargetsError}; worker ${worker} not found`;
		return target;
	}
	const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
	const boardBin = Bun.which(process.env.OMP_KIT_BOARD_CLI ?? "vb");
	const startedAt = new Date().toISOString();
	const result = await runRchReclaimSchedule({ home }, {
		now: Date.now,
		executor: {
			async run(args, deadlineS) {
				const result = await native.capture(args, deadlineS * 1000);
				return {
					ok: result.state === "exited" && result.exit === 0,
					exit: result.exit,
					stdout: result.stdout,
					timedOut: result.state === "timeout",
					...(result.state !== "exited" ? { detail: `rch ${result.state}` } : {}),
				};
			},
			async runWorkerCacheClean(worker, base, deadlineS) {
				const target = await workerSshTarget(worker);
				if (target === null) {
					return { ok: false, exit: null, stdout: "", timedOut: false, detail: sshTargetsError ?? `worker ${worker} not found in rch workers list` };
				}
				const cleaned = await runBounded(
					["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", `${target.user}@${target.host}`,
						`rch cache clean --base ${shellQuote(base)} --execute --json`],
					{ deadline_s: deadlineS, max_output_bytes: 256 * 1024 },
				);
				const stdout = new TextDecoder().decode(cleaned.stdout);
				const error = new TextDecoder().decode(cleaned.stderr).trim().slice(0, 200);
				const detail = cleaned.rc === 0 && !cleaned.timed_out
					? undefined
					: cleaned.timed_out ? `ssh cache clean timed out after ${deadlineS}s` : error || `ssh exited ${cleaned.rc ?? "unknown"}`;
				return {
					ok: cleaned.rc === 0 && !cleaned.timed_out,
					exit: cleaned.rc,
					stdout,
					timedOut: cleaned.timed_out,
					...(detail !== undefined ? { detail } : {}),
				};
			},
		},
		readState: path => { try { return readFileSync(path, "utf8"); } catch { return null; } },
		writeState: (path, text) => {
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
			writeFileSync(path, text, { mode: 0o600 });
		},
		log: record => { process.stdout.write(`${JSON.stringify(record)}\n`); },
		page: async task => {
			if (!boardBin) return { ok: false, error: "vb is not on PATH" };
			const argv = [boardBin, "tasks", "create", process.env.OMP_KIT_BOARD_CHANNEL ?? "omp-kit", task.text,
				...Object.entries(task.labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]), "--json"];
			const posted = await runBounded(argv, { deadline_s: 60, max_output_bytes: 64 * 1024 });
			if (posted.rc !== 0 || posted.timed_out) {
				return { ok: false, error: new TextDecoder().decode(posted.stderr).trim().slice(0, 200) || `vb exited ${posted.rc ?? "unknown"}` };
			}
			const out = new TextDecoder().decode(posted.stdout).trim();
			let taskId: string | undefined;
			try {
				const parsed: unknown = JSON.parse(out);
				const record = parsed !== null && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
				const data = record?.data !== null && typeof record?.data === "object" ? record.data as Record<string, unknown> : null;
				if (typeof data?.id === "string") taskId = data.id;
				else if (typeof record?.id === "string") taskId = record.id;
				else if (typeof record?.task === "string") taskId = record.task;
			} catch {
				if (out !== "") taskId = out.split("\n")[0]!.slice(0, 80);
			}
			return { ok: true, ...(taskId !== undefined ? { taskId } : {}) };
		},
	});

	const exit = result.overall === "FINDINGS" ? 1 : 0;
	const receipt = { ...runLoad, started_at: startedAt, finished_at: new Date().toISOString(), exit, omp_version: null,
		status: exit === 1 ? "FINDINGS" : "OK" };
	if (!recordJobReceipt(home, RCH_RECLAIM_JOB, receipt)) {
		return { code: 3, data: { overall: "UNAVAILABLE", job: RCH_RECLAIM_JOB }, verification: "UNVERIFIED",
			errors: [{ code: "RECEIPT_UNAVAILABLE", message: "Job receipt could not be written to the private state root",
				remediation: "Repair the state root; the reclaim run may already have happened." }] };
	}
	return { code: exit, data: { job: RCH_RECLAIM_JOB, ...result, receipt }, verification: "UNVERIFIED" };
}

/**
 * RESOURCEFIT1 (ompkit-lvx48z.14 / C03a): typed reserve-backing capacity admission before claim.
 *
 * A pure decision with no I/O, clock or process: the caller measures the actual destination
 * (free bytes/inodes, volume capacity, authoritative quota), the registered host's admitted
 * measured CPU, memory and I/O budgets, the OS load advisory, and remote placement safety.
 * OS load1 is always advisory: a healthy measured fixture with high load stays eligible.
 * A temporary shortfall is one owned capacity-owner deferral (zero spawns and claims, the due
 * attempt intact and the loss booked); a genuinely impossible fit refuses terminally.
 */

export type Env = Record<string, string>;

export const CAPACITY_NOTICE_EVERY_TICKS = 3;
export const LOAD_ADVISORY_FACTOR = 2.5;

export type ResourceRefusalCode =
	| "impossible-bytes"
	| "impossible-inodes"
	| "quota-exceeded"
	| "read-only"
	| "missing-binary"
	| "remote-unsafe"
	| "destination-unmeasured";

export type ResourceDeferralCode =
	| "free-bytes"
	| "free-inodes"
	| "quota-reclaimable"
	| "temporary-disk"
	| "temporary-mount"
	| "temporary-exec"
	| "measured-cpu"
	| "measured-memory"
	| "measured-io"
	| "physically-exhausted";

export type TemporaryFailure = "none" | "enospc" | "inode" | "quota" | "detached-mount" | "exec-unavailable";

export interface RefusalReason {
	code: string;
	detail: string;
}

/** The destination the bytes actually go to, as measured by the caller. */
export interface DestinationFit {
	path: string;
	/** Free bytes; null when the destination is unreadable/unmeasured. */
	freeBytes: number | null;
	/** Volume capacity in bytes; null/absent when unknown. */
	capacityBytes?: number | null;
	freeInodes?: number | null;
	totalInodes?: number | null;
	/** Authoritative quota at the destination, if one applies. */
	quota?: { limitBytes: number; usedBytes: number } | null;
	/** The destination mount is read-only. */
	readOnly?: boolean;
	/** The destination mount is detached/unavailable. */
	detached?: boolean;
}

export interface RemoteTarget extends DestinationFit {
	reachable: boolean;
	writable: boolean;
}

export interface ResourceNeed {
	bytes: number;
	inodes?: number;
}

export interface MeasuredHost {
	cpu: { admittedCores: number; usedCores: number };
	memory: { admittedBytes: number; usedBytes: number };
	io: { admittedBytesPerSec: number; usedBytesPerSec: number };
	/** OS-reported physical exhaustion, distinct from raw load1. */
	physicallyExhausted?: boolean;
}

export interface ResourceFitInput {
	need: ResourceNeed;
	destination: DestinationFit;
	/** OS load1 and core count: recorded as advisory, never the measured admission. */
	load: { load1: number; ncpu: number };
	/** Admitted measured CPU/memory/I/O on the registered host; null/absent when unmeasured. */
	measured?: MeasuredHost | null;
	temporaryFailure?: TemporaryFailure;
	requiredBinary?: { name: string; present: boolean };
	/** When true, a safe measured remote placement may replace a local deferral or impossible local fit. */
	allowRemote?: boolean;
	remote?: RemoteTarget | null;
}

export interface LoadAdvisory {
	load1: number;
	ncpu: number;
	ratio: number;
	high: boolean;
	disposition: "advisory";
}

export interface OwnedDeferral {
	owner: "capacity-owner";
	code: ResourceDeferralCode;
	/** One owned deferral: zero spawns and zero claims. */
	spawns: 0;
	claims: 0;
	/** The due attempt is preserved, never spent. */
	dueAttemptIntact: true;
	/** Nothing was spent: the booked loss is zero tokens and zero bytes. */
	bookedLoss: { tokens: 0; bytes: 0 };
	detail: string;
}

export type ResourceFitDecision =
	| { kind: "admit"; via: "local" | "remote"; load: LoadAdvisory; reasons: RefusalReason[]; ownedDeferral: null; detail: string }
	| { kind: "defer"; code: ResourceDeferralCode; load: LoadAdvisory; reasons: RefusalReason[]; ownedDeferral: OwnedDeferral; detail: string }
	| { kind: "refuse"; code: ResourceRefusalCode; load: LoadAdvisory; reasons: RefusalReason[]; ownedDeferral: null; detail: string };

type DestinationDecision =
	| { ok: true; detail: string }
	| { kind: "defer"; code: ResourceDeferralCode; detail: string }
	| { kind: "refuse"; code: ResourceRefusalCode; detail: string };

/** One capacity-owner notice at most per three consecutive deferrals (ticks 1, 4, 7, ...). */
export function capacityOwnerNotice(ticks: number): boolean {
	return Number.isInteger(ticks) && ticks >= 1 && (ticks - 1) % CAPACITY_NOTICE_EVERY_TICKS === 0;
}

export function loadAdvisory(load1: number, ncpu: number): LoadAdvisory {
	const ratio = Number.isFinite(load1) && Number.isFinite(ncpu) && ncpu > 0 ? load1 / ncpu : 0;
	return { load1, ncpu, ratio, high: ratio >= LOAD_ADVISORY_FACTOR, disposition: "advisory" };
}

function finitePositive(value: number | null | undefined): value is number {
	return value !== undefined && value !== null && Number.isFinite(value) && value >= 0;
}

function safeRemote(remote: RemoteTarget | null | undefined): remote is RemoteTarget {
	return remote !== undefined && remote !== null && remote.reachable && remote.writable && remote.readOnly !== true && remote.detached !== true;
}

function qualifyDestination(dest: DestinationFit, need: ResourceNeed, failure: TemporaryFailure, label: string): DestinationDecision {
	const where = `${label} ${dest.path}`;
	if (failure === "enospc") return { kind: "defer", code: "temporary-disk", detail: `${where}: ENOSPC injected; ${String(need.bytes)} bytes can fit once space frees` };
	if (failure === "inode") return { kind: "defer", code: "free-inodes", detail: `${where}: inode exhaustion injected; ${String(need.inodes ?? 0)} inode(s) can fit once space frees` };
	if (failure === "quota") return { kind: "defer", code: "quota-reclaimable", detail: `${where}: quota temporarily exhausted; no unowned write before claim` };
	if (failure === "detached-mount") return { kind: "defer", code: "temporary-mount", detail: `${where}: mount unavailable; the destination is detached` };
	if (failure === "exec-unavailable") return { kind: "defer", code: "temporary-exec", detail: `${where}: required executable is temporarily unavailable` };
	if (dest.detached === true) return { kind: "defer", code: "temporary-mount", detail: `${where}: destination mount is detached; no unowned write before claim` };
	if (dest.readOnly === true) return { kind: "refuse", code: "read-only", detail: `${where}: destination is read-only; no write can ever succeed there` };
	const quota = dest.quota ?? null;
	if (quota !== null) {
		const remaining = quota.limitBytes - quota.usedBytes;
		if (need.bytes > quota.limitBytes) return { kind: "refuse", code: "quota-exceeded", detail: `${where}: need ${String(need.bytes)} bytes exceeds the authoritative quota limit ${String(quota.limitBytes)}; this cannot clear by waiting` };
		if (need.bytes > remaining) return { kind: "defer", code: "quota-reclaimable", detail: `${where}: ${String(remaining)} quota bytes remain of ${String(quota.limitBytes)}; need ${String(need.bytes)}; temporary quota shortfall` };
	}
	if (!finitePositive(dest.freeBytes)) return { kind: "refuse", code: "destination-unmeasured", detail: `${where}: free bytes are unmeasured; no unqualified destination is written` };
	if (finitePositive(dest.capacityBytes) && need.bytes > dest.capacityBytes) return { kind: "refuse", code: "impossible-bytes", detail: `${where}: need ${String(need.bytes)} bytes exceeds the volume capacity ${String(dest.capacityBytes)}; no wait clears a wrong volume` };
	if (need.bytes > dest.freeBytes) return { kind: "defer", code: "free-bytes", detail: `${where}: ${String(dest.freeBytes)} bytes free, need ${String(need.bytes)}; temporary disk shortfall` };
	const neededInodes = need.inodes ?? 0;
	if (neededInodes > 0) {
		if (finitePositive(dest.totalInodes) && neededInodes > dest.totalInodes) return { kind: "refuse", code: "impossible-inodes", detail: `${where}: need ${String(neededInodes)} inode(s) exceeds the volume's ${String(dest.totalInodes)} inodes; no wait clears this` };
		if (!finitePositive(dest.freeInodes)) return { kind: "refuse", code: "destination-unmeasured", detail: `${where}: free inodes are unmeasured; no unqualified destination is written` };
		if (neededInodes > dest.freeInodes) return { kind: "defer", code: "free-inodes", detail: `${where}: ${String(dest.freeInodes)} inode(s) free, need ${String(neededInodes)}; temporary inode shortfall` };
	}
	return { ok: true, detail: `${where}: ${String(need.bytes)} byte(s) and ${String(neededInodes)} inode(s) fit; ${String(dest.freeBytes)} bytes free` };
}

function measuredExhaustion(measured: MeasuredHost | null | undefined): RefusalReason[] {
	if (measured === undefined || measured === null) return [];
	const reasons: RefusalReason[] = [];
	if (measured.physicallyExhausted === true) reasons.push({ code: "physically-exhausted", detail: "registered host is physically exhausted" });
	if (measured.cpu.admittedCores > 0 && measured.cpu.usedCores >= measured.cpu.admittedCores) reasons.push({ code: "measured-cpu", detail: `measured CPU ${String(measured.cpu.usedCores)}/${String(measured.cpu.admittedCores)} cores is exhausted` });
	if (measured.memory.admittedBytes > 0 && measured.memory.usedBytes >= measured.memory.admittedBytes) reasons.push({ code: "measured-memory", detail: `measured memory ${String(measured.memory.usedBytes)}/${String(measured.memory.admittedBytes)} bytes is exhausted` });
	if (measured.io.admittedBytesPerSec > 0 && measured.io.usedBytesPerSec >= measured.io.admittedBytesPerSec) reasons.push({ code: "measured-io", detail: `measured I/O ${String(measured.io.usedBytesPerSec)}/${String(measured.io.admittedBytesPerSec)} bytes/s is exhausted` });
	return reasons;
}

function admit(via: "local" | "remote", load: LoadAdvisory, detail: string): ResourceFitDecision {
	return { kind: "admit", via, load, reasons: [], ownedDeferral: null, detail };
}

function defer(code: ResourceDeferralCode, load: LoadAdvisory, detail: string): ResourceFitDecision {
	const ownedDeferral: OwnedDeferral = { owner: "capacity-owner", code, spawns: 0, claims: 0, dueAttemptIntact: true, bookedLoss: { tokens: 0, bytes: 0 }, detail };
	return { kind: "defer", code, load, reasons: [{ code, detail }], ownedDeferral, detail };
}

function refuse(code: ResourceRefusalCode, load: LoadAdvisory, detail: string): ResourceFitDecision {
	return { kind: "refuse", code, load, reasons: [{ code, detail }], ownedDeferral: null, detail };
}

/** Pure resource-fit admission: no I/O, no clock, no process. */
export function evaluateResourceFit(input: ResourceFitInput): ResourceFitDecision {
	const load = loadAdvisory(input.load.load1, input.load.ncpu);
	const need: ResourceNeed = { bytes: Math.max(0, input.need.bytes), ...(input.need.inodes === undefined ? {} : { inodes: Math.max(0, input.need.inodes) }) };
	if (input.requiredBinary !== undefined && !input.requiredBinary.present) {
		return refuse("missing-binary", load, `${input.requiredBinary.name} is missing; no wait clears a missing binary`);
	}
	const failure = input.temporaryFailure ?? "none";
	const local = qualifyDestination(input.destination, need, failure, "destination");
	const exhausted = measuredExhaustion(input.measured);
	const remote = input.allowRemote === true && input.remote !== undefined && input.remote !== null ? input.remote : null;
	const remoteSafe = safeRemote(remote);
	const remoteFit = remoteSafe ? qualifyDestination(remote, need, failure, "remote") : null;

	if (local.ok) {
		if (exhausted.length === 0) return admit("local", load, local.detail);
		if (remoteFit !== null && remoteFit.ok) return admit("remote", load, remoteFit.detail);
		return defer(exhausted[0].code as ResourceDeferralCode, load, exhausted.map((reason) => reason.detail).join("; "));
	}
	if (remoteFit !== null && remoteFit.ok) return admit("remote", load, remoteFit.detail);
	if (local.kind === "refuse" && input.allowRemote === true && remote !== null && !remoteSafe) {
		return refuse("remote-unsafe", load, `local destination refused (${local.detail}) and remote ${remote.path} is not a safe placement`);
	}
	if (local.kind === "refuse" && remoteFit !== null && remoteFit.kind === "defer") return defer(remoteFit.code, load, remoteFit.detail);
	if (local.kind === "defer") return defer(local.code, load, local.detail);
	return refuse(local.code, load, local.detail);
}

function envNumber(env: Env, key: string, fallback: number): number {
	const raw = env[key];
	if (raw === undefined || raw.trim() === "") return fallback;
	const parsed = Number(raw);
	return Number.isFinite(parsed) ? parsed : fallback;
}

const MEASURED_ENV_KEYS = [
	"PIPELINE_MEASURED_CPU_BUDGET",
	"PIPELINE_MEASURED_CPU_USED",
	"PIPELINE_MEASURED_MEM_BUDGET",
	"PIPELINE_MEASURED_MEM_USED",
	"PIPELINE_MEASURED_IO_BUDGET",
	"PIPELINE_MEASURED_IO_USED",
	"PIPELINE_FAKE_HOST_EXHAUSTED",
];

/** Read the registered host's measured fixture from the driver env; null when the host is unmeasured. */
export function measuredHostFromEnv(env: Env, load: { load1: number; ncpu: number }): MeasuredHost | null {
	if (!MEASURED_ENV_KEYS.some((key) => env[key] !== undefined)) return null;
	const cpuBudget = Math.max(0, envNumber(env, "PIPELINE_MEASURED_CPU_BUDGET", Math.max(load.ncpu, 1)));
	return {
		cpu: { admittedCores: cpuBudget, usedCores: Math.max(0, envNumber(env, "PIPELINE_MEASURED_CPU_USED", 0)) },
		memory: {
			admittedBytes: Math.max(0, envNumber(env, "PIPELINE_MEASURED_MEM_BUDGET", 0)),
			usedBytes: Math.max(0, envNumber(env, "PIPELINE_MEASURED_MEM_USED", 0)),
		},
		io: {
			admittedBytesPerSec: Math.max(0, envNumber(env, "PIPELINE_MEASURED_IO_BUDGET", 0)),
			usedBytesPerSec: Math.max(0, envNumber(env, "PIPELINE_MEASURED_IO_USED", 0)),
		},
		physicallyExhausted: env["PIPELINE_FAKE_HOST_EXHAUSTED"] === "1",
	};
}

export interface AdmissionObservations {
	env: Env;
	load1: number;
	ncpu: number;
	needBytes: number;
	freeBytes: number;
	capacityBytes: number | null;
	destination: string;
}

export interface AdmissionVerdict {
	admitted: boolean;
	code: string;
	detail: string;
	defer: boolean;
}

/**
 * Adapter for the pipeline's claim/admission seam. A measured fixture makes OS load advisory;
 * without measured readings the portable legacy load gate still waits on a high load.
 */
export function resourceFitAdmission(obs: AdmissionObservations): AdmissionVerdict {
	const load = { load1: obs.load1, ncpu: obs.ncpu };
	const measured = measuredHostFromEnv(obs.env, load);
	if (measured === null) {
		const advisory = loadAdvisory(load.load1, load.ncpu);
		if (advisory.high) return { admitted: false, code: "admit:load", detail: `load ${load.load1} at or above ${LOAD_ADVISORY_FACTOR}x${load.ncpu} cores; refusing to spawn`, defer: true };
	}
	const decision = evaluateResourceFit({
		need: { bytes: obs.needBytes },
		destination: { path: obs.destination, freeBytes: obs.freeBytes, capacityBytes: obs.capacityBytes },
		load,
		measured,
	});
	if (decision.kind === "admit") return { admitted: true, code: "admit:ok", detail: decision.detail, defer: false };
	if (decision.kind === "defer") {
		const measuredExhausted = decision.code.startsWith("measured-") || decision.code === "physically-exhausted";
		return { admitted: false, code: measuredExhausted ? "admit:capacity" : `admit:${decision.code}`, detail: decision.detail, defer: true };
	}
	return { admitted: false, code: "admit:resource-fit", detail: decision.detail, defer: false };
}

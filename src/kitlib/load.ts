import { availableParallelism, cpus, loadavg } from "node:os";
import { execFileSync } from "node:child_process";

/** The host reading behind every load factor: 1-minute load and core count.
 * OMP_KIT_LOAD_OVERRIDE ("load1/ncpu", the test seam cli.ts already reads) pins
 * both; an unreadable reading is NaN. */
export function hostLoad(): { load1: number; ncpu: number } {
	const override = process.env.OMP_KIT_LOAD_OVERRIDE;
	if (override !== undefined) {
		const parts = override.split("/");
		return { load1: Number(parts[0]), ncpu: Number(parts[1] ?? "") };
	}
	return { load1: loadavg()[0] ?? Number.NaN, ncpu: availableParallelism() };
}

/** 1-minute load per core x 4, clamped to 1..4; an unreadable reading takes the widest bound. */
export function scaleLoad(load1: number, ncpu: number): number {
	if (!(load1 >= 0) || !(ncpu > 0)) return 4;
	return Math.max(1, Math.min(4, load1 / ncpu * 4));
}
/**
 * ADMITFIX1 (ompkit-yqqzg, J-2026-12-17-08): the 1-minute load average on macOS
 * counts runnable and blocked threads, not busy cores, so a thread-count spike
 * refuses work on a two-thirds-idle host. Admission keys on measured CPU
 * saturation instead, keeping load1 only as a hard outer bound. Every heavy
 * admission leg (heavy, conveyor spawn, service runs; the shell gates read the
 * same predicate) shares these constants.
 */
/** Refuse when at least this fraction of cores is busy (idle below 20%). */
export const HEAVY_CPU_REFUSE_BUSY_FRAC = 0.8;
/** Hard outer bound factor: load1 at or above this x cores refuses whatever the CPU says (120 on 32 cores). */
export const HEAVY_LOAD1_HARD_FACTOR = 3.75;
/** Fallback factor when no CPU reading exists: the old 2.5x rule, fail-closed. */
export const HEAVY_LOAD1_LEGACY_FACTOR = 2.5;
/** Per-core tick-delta sample window in ms. */
export const CPU_SAMPLE_MS_DEFAULT = 250;
/** Test seam: a 0..1 busy fraction that replaces the live sample. */
export const CPU_BUSY_FAKE_ENV = "OMP_KIT_CPU_BUSY_FAKE";

/**
 * Fraction of cores busy over a short per-core tick-delta sample (os.cpus,
 * so short-lived processes count, which a ps CPU sum misses). Returns NaN
 * when the sample cannot be taken; callers fall back to the legacy load1 leg.
 */
export function sampleCpuBusy(sampleMs: number = CPU_SAMPLE_MS_DEFAULT): number {
	const fake = process.env[CPU_BUSY_FAKE_ENV];
	if (fake !== undefined && fake !== "") {
		const value = Number(fake);
		if (Number.isFinite(value)) return Math.min(1, Math.max(0, value));
	}
	const wait = Number.isFinite(sampleMs) && sampleMs > 0 ? sampleMs : CPU_SAMPLE_MS_DEFAULT;
	const snapshot = () => cpus().map((core) => core.times);
	const before = snapshot();
	try {
		execFileSync("/bin/sleep", [String(wait / 1000)], { stdio: "ignore" });
	} catch {
		return Number.NaN;
	}
	const after = snapshot();
	let idleDelta = 0;
	let totalDelta = 0;
	for (let i = 0; i < before.length && i < after.length; i++) {
		const b = before[i]!;
		const a = after[i]!;
		totalDelta += (a.user + a.nice + a.sys + a.idle + a.irq) - (b.user + b.nice + b.sys + b.idle + b.irq);
		idleDelta += a.idle - b.idle;
	}
	if (!(totalDelta > 0)) return Number.NaN;
	return Math.min(1, Math.max(0, 1 - idleDelta / totalDelta));
}

/**
 * The one shared heavy-admission predicate. Returns the refusal text naming
 * both readings, or null to admit. Exit codes stay with the callers.
 */
export function loadBlockReason(load1: number, ncpu: number, busyFrac: number): string | null {
	if (!Number.isFinite(load1) || !Number.isFinite(ncpu) || ncpu < 1) return "machine load unavailable";
	const cpuPart = Number.isFinite(busyFrac)
		? `cpu ${(busyFrac * 100).toFixed(1)}% busy`
		: "cpu reading unavailable";
	const hard = HEAVY_LOAD1_HARD_FACTOR * ncpu;
	if (load1 >= hard) {
		return `load ${load1} at or above hard bound ${hard} (${HEAVY_LOAD1_HARD_FACTOR}x${ncpu} cores); ${cpuPart}; refusing whatever the CPU says`;
	}
	if (!Number.isFinite(busyFrac)) {
		const legacy = HEAVY_LOAD1_LEGACY_FACTOR * ncpu;
		if (load1 > legacy) {
			return `load ${load1} exceeds ${legacy} (${ncpu} cores x ${HEAVY_LOAD1_LEGACY_FACTOR}); ${cpuPart}; refusing`;
		}
		return null;
	}
	if (busyFrac >= HEAVY_CPU_REFUSE_BUSY_FRAC) {
		return `cpu ${(busyFrac * 100).toFixed(1)}% busy (idle below 20%); load ${load1} on ${ncpu} cores; refusing`;
	}
	return null;
}

/** Shared host-load factor (LANDPANETIMEOUT1, LANDRESVTIMEOUT1, GUARDGITLOAD1,
 * TESTDEADLINE1): see hostLoad and scaleLoad. tests/cli/fixture-process.ts
 * applies the same scaling and adds the shard's declared concurrency. */
export function loadFactor(): number {
	const { load1, ncpu } = hostLoad();
	return scaleLoad(load1, ncpu);
}

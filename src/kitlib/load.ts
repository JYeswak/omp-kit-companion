import { availableParallelism, loadavg } from "node:os";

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

/** Shared host-load factor (LANDPANETIMEOUT1, LANDRESVTIMEOUT1, GUARDGITLOAD1,
 * TESTDEADLINE1): see hostLoad and scaleLoad. tests/cli/fixture-process.ts
 * applies the same scaling and adds the shard's declared concurrency. */
export function loadFactor(): number {
	const { load1, ncpu } = hostLoad();
	return scaleLoad(load1, ncpu);
}

/** GATEDEADLINES1B: run `attempt` under floorMs x loadFactor() and retry once on a timeout, so a
 * transient stall (a 35+ s fetch under fleet load) is absorbed while a dead peer still fails closed. */
export function withLoadScaledRetry<R extends { timedOut: boolean }>(floorMs: number, attempt: (timeoutMs: number) => R): { result: R; elapsedMs: number } {
	const started = performance.now();
	const budgetMs = floorMs * loadFactor();
	let result = attempt(budgetMs);
	if (result.timedOut) result = attempt(budgetMs);
	return { result, elapsedMs: Math.max(0, performance.now() - started) };
}

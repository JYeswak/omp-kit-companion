import { runSync } from "./kitlib/run.ts";

/**
 * SCRATCHPLANBUDGET1: the per-dir tree preview is a python3 subprocess, so its deadline has to cover the
 * interpreter's own start-up before the walk does any work. A fixed PLAN_TREE_MS sat below measured CPython
 * `-IB` start-up on a loaded host (0.88 s at load ~200), so every row came back sizeReason=deadline, the plan
 * turned PARTIAL, and REAP/LIVE/QUARANTINE rows degraded to SKIP. Measure that start-up and add it to the
 * per-tree budget instead of raising the fixed walk budget itself.
 */

/** The walk's own budget, unchanged: the entry and depth caps bound the tree, not the clock. */
export const PLAN_TREE_MS = 750;

/** Ceiling for the start-up probe: past this the interpreter is not usable and the tree budget gets the cap. */
export const PREVIEW_STARTUP_PROBE_MS = 5_000;

/** Wall-clock one interpreter start-up costs this host right now. A probe that cannot finish inside its own
 * deadline reports the ceiling: that is exactly the measured condition the allowance exists for. */
export function previewStartupAllowanceMs(runner: typeof runSync): number {
	try {
		const started = performance.now();
		const probe = runner(["python3", "-IB", "-c", "pass"], { deadline_s: PREVIEW_STARTUP_PROBE_MS / 1000, max_output_bytes: 1 << 12 });
		return probe.timed_out ? PREVIEW_STARTUP_PROBE_MS : Math.ceil(performance.now() - started);
	} catch {
		/* An interpreter that cannot be spawned leaves the start-up unmeasured; the ceiling stands. */
		return PREVIEW_STARTUP_PROBE_MS;
	}
}

/** Run one bounded preview, and retry a timed-out one once inside the plan's remaining budget.
 * Start-up cost is heavy-tailed under load, so a single probe sample can still underestimate the next
 * spawn: a timeout measures what that spawn actually consumed, and the retry asks for twice it. The larger
 * budget stays on `budget.ms`, so the rest of the plan inherits it. */
export function retryTimedPreview<T extends { unknown?: string }>(
	attempt: (budgetMs: number) => T,
	budget: { ms: number },
	remaining: () => number,
): T {
	const started = performance.now();
	const first = attempt(Math.min(remaining(), budget.ms));
	if (first.unknown !== "deadline") return first;
	budget.ms = Math.max(budget.ms, 2 * (performance.now() - started));
	return remaining() < budget.ms ? first : attempt(Math.min(remaining(), budget.ms));
}

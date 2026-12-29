// watcher-health.ts — WATCHHEALTH1: a research watcher that keeps failing files one health
// bead instead of failing silently.
//
// Each reading names one watcher and its consecutive-failure count. The probe reports a
// watcher green, or files exactly one bead naming the failing class; later probes update
// that same bead through the persisted mapping. A watcher whose last run is older than the
// silence window (a killed feed) counts as failing even when its stale counters read zero.

export type WatcherStatus = "ok" | "failing" | "paused" | "missing";

export interface WatcherReading {
	name: string;
	status?: WatcherStatus;
	consecutiveFailures?: number | null;
	failingSource?: string | null;
	lastRunAt?: string | null;
	detail?: string | null;
}

export interface WatcherHealthOptions {
	nowMs: number;
	/** Consecutive failures needed before a watcher is filed. */
	failureThreshold?: number;
	/** Hours since lastRunAt after which a quiet feed counts as failing. */
	silenceAfterHours?: number;
}

export type WatcherReportStatus = "green" | "failing";

export interface WatcherEvaluation {
	watcher: string;
	status: WatcherReportStatus;
	failingClass: string | null;
	consecutiveFailures: number | null;
	beadId: string | null;
	action: "none" | "filed" | "updated";
	reason: string;
}

export interface HealthBeadDraft {
	watcher: string;
	failingClass: string;
	title: string;
	description: string;
}

export interface HealthBeadSink {
	/** File one health bead and return its id. */
	file(bead: HealthBeadDraft): string;
	/** Update the existing health bead for this watcher. */
	update(beadId: string, bead: HealthBeadDraft): void;
}

export interface WatcherHealthState {
	version: 1;
	beads: Record<string, { beadId: string; failingClass: string; updatedAt: string }>;
}

export interface WatcherHealthProbeInput {
	readings: readonly WatcherReading[];
	options: WatcherHealthOptions;
	state?: WatcherHealthState;
	sink?: HealthBeadSink;
}

export interface WatcherHealthProbeResult {
	report: WatcherEvaluation[];
	state: WatcherHealthState;
	allGreen: boolean;
}

export const DEFAULT_FAILURE_THRESHOLD = 3;
export const DEFAULT_SILENCE_AFTER_HOURS = 24;
/** Hourly probe: service silence window 23 h plus at most one hour to the next tick bounds a bead within 24 h. */
export const PROBE_INTERVAL_SECONDS = 3600;
export const SILENCE_AFTER_HOURS = 23;
export const MAX_OBSERVATION_DELAY_HOURS = 24;

export function createWatcherHealthState(): WatcherHealthState {
	return { version: 1, beads: {} };
}

function validCount(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function staleHours(lastRunAt: string | null | undefined, nowMs: number): number | null {
	if (typeof lastRunAt !== "string" || lastRunAt.trim() === "") return null;
	const at = Date.parse(lastRunAt);
	if (!Number.isFinite(at)) return null;
	return Math.max(0, (nowMs - at) / 3_600_000);
}

/** Classify one reading without touching state or filing anything. */
export function evaluateWatcherReading(
	reading: WatcherReading,
	options: WatcherHealthOptions,
): { status: WatcherReportStatus; failingClass: string | null; consecutiveFailures: number | null; reason: string } {
	const threshold = options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
	const silenceHours = options.silenceAfterHours ?? DEFAULT_SILENCE_AFTER_HOURS;
	const count = validCount(reading.consecutiveFailures);
	const ageHours = staleHours(reading.lastRunAt, options.nowMs);

	if (reading.status === "paused") {
		return { status: "green", failingClass: null, consecutiveFailures: count, reason: "paused; operator disabled the watcher" };
	}
	if (reading.status === "missing" || (reading.status === undefined && count === null && ageHours === null)) {
		return { status: "failing", failingClass: "missing", consecutiveFailures: count, reason: "watcher reported no readable state" };
	}
	if (ageHours !== null && ageHours >= silenceHours) {
		return {
			status: "failing",
			failingClass: "stale",
			consecutiveFailures: count,
			reason: `last run ${Math.floor(ageHours)}h ago exceeds the ${silenceHours}h silence window`,
		};
	}
	if (count !== null && count >= threshold) {
		const failingClass = reading.failingSource?.trim() || "failure-streak";
		return { status: "failing", failingClass, consecutiveFailures: count, reason: `${count} consecutive failures (threshold ${threshold})` };
	}
	if (reading.status === "failing" && count === null) {
		const failingClass = reading.failingSource?.trim() || "failure-streak";
		return { status: "failing", failingClass, consecutiveFailures: null, reason: "watcher reported failing" };
	}
	if (reading.status === "ok" || reading.status === "failing") {
		return {
			status: "green",
			failingClass: null,
			consecutiveFailures: count,
			reason: count === null ? "healthy" : `${count} consecutive failures is below threshold ${threshold}`,
		};
	}
	return { status: "failing", failingClass: "missing", consecutiveFailures: count, reason: "watcher reported no readable state" };
}

export function buildHealthBeadDraft(reading: WatcherReading, failingClass: string, count: number | null, reason: string): HealthBeadDraft {
	const title = `Watcher health: ${reading.name} is failing (${failingClass})`;
	const lines = [
		`Research watcher \`${reading.name}\` is failing in class \`${failingClass}\`.`,
		`- Reason: ${reason}`,
		`- Consecutive failures: ${count === null ? "unknown" : count}`,
		...(reading.lastRunAt ? [`- Last run: ${reading.lastRunAt}`] : []),
		...(reading.detail ? [`- Detail: ${reading.detail}`] : []),
		"",
		"Replay the nightly probe after the watcher recovers; this bead is updated, not refiled.",
	];
	return { watcher: reading.name, failingClass, title, description: lines.join("\n") };
}

/** Run the nightly probe over one reading per watcher and file/update at most one bead each. */
export function probeWatcherHealth(input: WatcherHealthProbeInput): WatcherHealthProbeResult {
	const state: WatcherHealthState = input.state ?? createWatcherHealthState();
	const report: WatcherEvaluation[] = [];
	const nowIso = new Date(input.options.nowMs).toISOString();
	for (const reading of input.readings) {
		const verdict = evaluateWatcherReading(reading, input.options);
		const existing = state.beads[reading.name];
		if (verdict.status === "green") {
			report.push({
				watcher: reading.name,
				status: "green",
				failingClass: null,
				consecutiveFailures: verdict.consecutiveFailures,
				beadId: existing?.beadId ?? null,
				action: "none",
				reason: verdict.reason,
			});
			continue;
		}
		const failingClass = verdict.failingClass ?? "unknown";
		const draft = buildHealthBeadDraft(reading, failingClass, verdict.consecutiveFailures, verdict.reason);
		let beadId: string;
		let action: "filed" | "updated";
		if (existing) {
			beadId = existing.beadId;
			input.sink?.update(beadId, draft);
			action = "updated";
		} else {
			if (!input.sink) {
				report.push({
					watcher: reading.name,
					status: "failing",
					failingClass,
					consecutiveFailures: verdict.consecutiveFailures,
					beadId: null,
					action: "none",
					reason: `${verdict.reason}; no bead sink configured`,
				});
				continue;
			}
			beadId = input.sink.file(draft);
			action = "filed";
		}
		state.beads[reading.name] = { beadId, failingClass, updatedAt: nowIso };
		report.push({
			watcher: reading.name,
			status: "failing",
			failingClass,
			consecutiveFailures: verdict.consecutiveFailures,
			beadId,
			action,
			reason: verdict.reason,
		});
	}
	return { report, state, allGreen: report.every(row => row.status === "green") };
}

/** Convenience alias for callers that phrase the nightly run as a probe. */
export const runNightlyProbe = probeWatcherHealth;

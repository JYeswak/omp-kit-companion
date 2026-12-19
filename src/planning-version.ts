import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PresentationResult } from "./output.ts";

export const PLANNING_PROCESS_VERSION = "v1";
export const PLANNING_PROCESS_VERSIONS = ["v1"] as const;
export const PLANNING_BAR_SHA256 = "64eabaf7772807a10821f82169cd45aaaaa5adfa3525c7bec50f01008cf737bd";
const VERSION = /^v[0-9]+$/;
const PROCESS_TAG = /\bplanning-process@([^\s,;)\]]+)/gi;
const PROCESS_LINE = /^\s*(?:planning[\s_-]*process(?:[\s_-]*version)?|process[\s_-]*version)\s*[:=]\s*@?((?:planning-process@)?[^\s,;)\]]+)\s*$/gim;
const REQUIRED_PERSONAS = ["novice", "skeptical", "confused"] as const;
function normalizedProcessVersion(raw: string): string {
	return raw.toLowerCase().replace(/^planning-process@/, "").replace(/[.,;:)\]}]+$/, "");
}

export type PlanningProcessVersionRead =
	| { ok: true; version: string; recorded: boolean }
	| { ok: false; code: "PLANNING_PROCESS_VERSION_UNKNOWN"; detail: string; remediation: string };

/** Read the process version a plan records; an absent marker means the current shipped version. */
export function readPlanProcessVersion(planText: string | null): PlanningProcessVersionRead {
	if (planText === null) return { ok: true, version: PLANNING_PROCESS_VERSION, recorded: false };
	const found = new Set<string>();
	for (const match of planText.matchAll(PROCESS_TAG)) if (match[1] !== undefined) found.add(normalizedProcessVersion(match[1]));
	for (const match of planText.matchAll(PROCESS_LINE)) if (match[1] !== undefined) found.add(normalizedProcessVersion(match[1]));
	if (found.size === 0) return { ok: true, version: PLANNING_PROCESS_VERSION, recorded: false };
	const versions = [...found];
	const unknown = versions.filter((version) => !(PLANNING_PROCESS_VERSIONS as readonly string[]).includes(version));
	if (unknown.length > 0 || versions.length > 1) {
		const names = versions.sort().join(", ");
		return {
			ok: false,
			code: "PLANNING_PROCESS_VERSION_UNKNOWN",
			detail: `plan records planning process ${names}; supported: ${PLANNING_PROCESS_VERSIONS.join(", ")}`,
			remediation: "Record the shipped planning-process version (planning-process@v1) or land a versioned process candidate before scoring this plan.",
		};
	}
	return { ok: true, version: versions[0] ?? PLANNING_PROCESS_VERSION, recorded: true };
}

export function planningProcessVersionFailure(
	repo: string,
	loadConfig: (repo: string) => { planPath: string } | null,
	readPlan: (repo: string, planPath: string) => string | null,
): PresentationResult | null {
	try {
		const config = loadConfig(repo);
		if (config === null) return null;
		const version = readPlanProcessVersion(readPlan(repo, config.planPath));
		if (version.ok) return null;
		const row = { kind: "overall" as const, purpose: "diagnostics-only", status: "FAIL" as const, weighted_score: null, process_version: null, metrics: {} };
		return { code: 2, data: { ...row, text: version.detail }, jsonl: [row], errors: [{ code: version.code, message: version.detail, remediation: version.remediation }], verification: "NOT_RUN" };
	} catch {
		return null;
	}
}

export type PlanningBatteryResult = {
	version: string;
	process_version: string;
	bar_sha256: string;
	real_plans: number;
	planted: number;
	caught_planted: number;
	false_refusals: number;
	personas: string[];
};

export type PlanningProcessComparison =
	| { ok: true; current: PlanningBatteryResult; candidate: PlanningBatteryResult; decision: "KEEP_CANDIDATE" }
	| { ok: false; code: "PLANNING_PROCESS_REGRESSION" | "PLANNING_PROCESS_BATTERY_MISMATCH"; detail: string; current: PlanningBatteryResult; candidate: PlanningBatteryResult };

export function batteryResultPath(dir: string, version: string): string {
	return join(resolve(dir), `battery-${version}.json`);
}

export function validateBatteryResult(value: unknown, version: string): { ok: true; result: PlanningBatteryResult } | { ok: false; detail: string } {
	if (value === null || typeof value !== "object") return { ok: false, detail: "battery result is not an object" };
	const record = value as Record<string, unknown>;
	const number = (key: string): number | null => typeof record[key] === "number" && Number.isSafeInteger(record[key]) && record[key] >= 0 ? record[key] : null;
	const real = number("real_plans"), planted = number("planted"), caught = number("caught_planted"), falseRefusals = number("false_refusals");
	const personas = Array.isArray(record.personas) ? record.personas.filter((name): name is string => typeof name === "string" && name.trim() !== "") : null;
	if (typeof record.version !== "string" || record.version !== version || !VERSION.test(version)) return { ok: false, detail: `battery version does not equal ${version}` };
	if (record.process_version !== `planning-process@${version}`) return { ok: false, detail: `battery process_version must equal planning-process@${version}` };
	if (record.bar_sha256 !== PLANNING_BAR_SHA256) return { ok: false, detail: "battery bar_sha256 does not match the stamped BAR" };
	if (real === null || planted === null || caught === null || falseRefusals === null || personas === null) return { ok: false, detail: "battery needs integer real_plans, planted, caught_planted, false_refusals and string personas" };
	if (real < 1 || planted < 1) return { ok: false, detail: "battery needs at least one real plan and one planted defect" };
	if (caught > planted) return { ok: false, detail: "caught_planted exceeds planted" };
	if (!REQUIRED_PERSONAS.every((name) => personas.some((persona) => persona.toLowerCase() === name))) return { ok: false, detail: "battery needs novice, skeptical and confused planner personas" };
	return { ok: true, result: { version, process_version: record.process_version, bar_sha256: record.bar_sha256, real_plans: real, planted, caught_planted: caught, false_refusals: falseRefusals, personas } };
}

export function comparePlanningBatteries(current: PlanningBatteryResult, candidate: PlanningBatteryResult): PlanningProcessComparison {
	if (candidate.planted !== current.planted || candidate.real_plans !== current.real_plans || candidate.bar_sha256 !== current.bar_sha256) {
		return {
			ok: false,
			code: "PLANNING_PROCESS_BATTERY_MISMATCH",
			detail: `candidate battery shape ${candidate.real_plans} real/${candidate.planted} planted does not match current ${current.real_plans} real/${current.planted} planted`,
			current,
			candidate,
		};
	}
	if (candidate.caught_planted < current.caught_planted) {
		return {
			ok: false,
			code: "PLANNING_PROCESS_REGRESSION",
			detail: `candidate catches ${candidate.caught_planted}/${candidate.planted} planted defects, current catches ${current.caught_planted}/${current.planted}`,
			current,
			candidate,
		};
	}
	if (candidate.false_refusals > current.false_refusals) {
		return {
			ok: false,
			code: "PLANNING_PROCESS_REGRESSION",
			detail: `candidate has ${candidate.false_refusals} false refusals, current has ${current.false_refusals}`,
			current,
			candidate,
		};
	}
	return { ok: true, current, candidate, decision: "KEEP_CANDIDATE" };
}

export function readBatteryResult(dir: string, version: string): { ok: true; result: PlanningBatteryResult } | { ok: false; code: string; detail: string; remediation: string } {
	const path = batteryResultPath(dir, version);
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return { ok: false, code: "PLANNING_BATTERY_MISSING", detail: `no battery result at ${path}`, remediation: "Run the fixed battery for this version and write docs/evidence/planversion1/battery-<version>.json." };
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return { ok: false, code: "PLANNING_BATTERY_INVALID", detail: `battery result at ${path} is not JSON`, remediation: "Repair the battery result; no comparison is possible." };
	}
	const validated = validateBatteryResult(value, version);
	if (!validated.ok) return { ok: false, code: "PLANNING_BATTERY_INVALID", detail: `${path}: ${validated.detail}`, remediation: "Repair the battery result; no comparison is possible." };
	return { ok: true, result: validated.result };
}

export type PlanningProcessCompareOptions = { current: string; candidate: string; kitRoot: string; batteryDir?: string };

export function runPlanningProcessCompareCli(flags: { get(name: string): unknown; has(name: string): boolean }, kitRoot: string, argument?: string): PresentationResult {
	if (argument !== "compare")
		return { code: 2, data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "REFUSED", text: "planning process needs the compare argument" }, errors: [{ code: "INVALID_ARGUMENT", message: "planning process needs the compare argument", remediation: "Use omp-kit planning process compare --current v1 --candidate v2." }], verification: "NOT_RUN" };
	const current = flags.get("--current");
	const candidate = flags.get("--candidate");
	const battery = flags.get("--battery");
	if (typeof current !== "string" || !current.trim() || typeof candidate !== "string" || !candidate.trim())
		return { code: 2, data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "REFUSED", text: "--current and --candidate need planning-process versions" }, errors: [{ code: "INVALID_FLAG", message: "--current and --candidate need planning-process versions", remediation: "Use omp-kit planning process compare --current v1 --candidate v2." }], verification: "NOT_RUN" };
	if (flags.has("--battery") && (typeof battery !== "string" || !battery.trim()))
		return { code: 2, data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "REFUSED", text: "--battery needs a non-empty directory" }, errors: [{ code: "INVALID_FLAG", message: "--battery needs a non-empty directory", remediation: "Use --battery DIR or omit it for docs/evidence/planversion1." }], verification: "NOT_RUN" };
	return runPlanningProcessCompare({ current, candidate, kitRoot, ...(typeof battery === "string" ? { batteryDir: battery } : {}) });
}

export function runPlanningProcessCompare(options: PlanningProcessCompareOptions): PresentationResult {
	const currentVersion = options.current.trim().toLowerCase();
	const candidateVersion = options.candidate.trim().toLowerCase();
	const invalid = (message: string, remediation: string): PresentationResult => ({
		code: 2,
		data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "REFUSED", current: currentVersion, candidate: candidateVersion, text: message },
		errors: [{ code: "PLANNING_PROCESS_VERSION_INVALID", message, remediation }],
		verification: "NOT_RUN",
	});
	if (!VERSION.test(currentVersion) || !VERSION.test(candidateVersion)) return invalid("--current and --candidate need v<number> versions", "Use --current v1 --candidate v2.");
	if (currentVersion === candidateVersion) return invalid("--current and --candidate must differ", "Name two planning-process versions.");
	const batteryDir = options.batteryDir ?? join(options.kitRoot, "docs", "evidence", "planversion1");
	const current = readBatteryResult(batteryDir, currentVersion);
	if (!current.ok) return { code: 3, data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "UNAVAILABLE", current: currentVersion, candidate: candidateVersion, text: current.detail }, errors: [{ code: current.code, message: current.detail, remediation: current.remediation }], verification: "UNVERIFIED" };
	const candidate = readBatteryResult(batteryDir, candidateVersion);
	if (!candidate.ok) return { code: 3, data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "UNAVAILABLE", current: currentVersion, candidate: candidateVersion, text: candidate.detail }, errors: [{ code: candidate.code, message: candidate.detail, remediation: candidate.remediation }], verification: "UNVERIFIED" };
	const comparison = comparePlanningBatteries(current.result, candidate.result);
	if (!comparison.ok) {
		return { code: 1, data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "KEEP_CURRENT", current: current.result, candidate: candidate.result, text: comparison.detail }, errors: [{ code: comparison.code, message: comparison.detail, remediation: `Keep ${currentVersion}; rework ${candidateVersion} to catch at least ${current.result.caught_planted} planted defects with no more than ${current.result.false_refusals} false refusals.` }], verification: "PERFORMED" };
	}
	return { code: 0, data: { kind: "planning-process-compare", purpose: "diagnostics-only", decision: "KEEP_CANDIDATE", current: current.result, candidate: candidate.result, text: `candidate ${candidateVersion} is not worse than ${currentVersion}; keep it` }, verification: "PERFORMED" };
}

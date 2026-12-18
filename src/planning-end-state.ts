import { record } from "./mcp-sources.ts";

export type EndStateStatus = "PASS" | "FAIL" | "UNKNOWN" | "NOT_APPLICABLE";
export type EndStateTarget = (name: string, fallback: number | boolean) => number | boolean;
export type EndStatePut = (name: string, value: unknown, metricTarget: unknown, status: EndStateStatus, evidence?: Record<string, unknown>) => void;
export type EndStateSnapshot = { planText?: string | null; stage?: string };

export const END_STATE_REFERENCE = "frankensqlite/docs/planning/COMPREHENSIVE_SPEC_FOR_FRANKENSQLITE_V1.md";

export function stringValue(value: unknown): string | null { return typeof value === "string" ? value : null; }
export function numberValue(value: unknown): number | null { return typeof value === "number" && Number.isFinite(value) ? value : null; }
export function positiveInteger(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
export function stableValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(stableValue);
	if (!record(value)) return value;
	return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}
export function stableJson(value: unknown): string { return JSON.stringify(stableValue(value)); }
export function median(values: readonly number[]): number | null {
	if (!values.length) return null;
	const ordered = [...values].sort((left, right) => left - right);
	const middle = Math.floor(ordered.length / 2);
	return ordered.length % 2 ? ordered[middle] ?? null : ((ordered[middle - 1] ?? 0) + (ordered[middle] ?? 0)) / 2;
}
export function positiveRound(value: string): boolean {
	const parsed = Number(value.trim());
	return Number.isInteger(parsed) && parsed > 0;
}
export function lineCount(text: string): number {
	if (!text) return 0;
	return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

const END_STATE_HEADING = /^#{1,6}\s+End state\b/i;
const NEXT_HEADING = /^#{1,6}\s+/;
const FUTURE_MARKERS: RegExp[] = [/\bwill\b/i, /\bshall\b/i, /\bgoing to\b/i, /\bplan to\b/i, /\bto be built\b/i];
const IMAGE_PATTERN = /!\[[^\]]*\]\([^)]+\)/;
const FENCED_VISUAL_PATTERN = /```\s*(mermaid|svg)\b/i;
const ASSET_PATTERN = /\.(svg|png|jpe?g|webp)\b/i;

export function extractEndStateSection(planText: string): { body: string; line: number } | null {
	const lines = planText.split("\n");
	let start = -1;
	for (let index = 0; index < lines.length; index++) {
		if (END_STATE_HEADING.test(lines[index]!)) { start = index; break; }
	}
	if (start < 0) return null;
	let end = lines.length;
	for (let index = start + 1; index < lines.length; index++) {
		if (NEXT_HEADING.test(lines[index]!)) { end = index; break; }
	}
	return { body: lines.slice(start + 1, end).join("\n"), line: start + 1 };
}

function futureMarker(body: string): string | null {
	for (const pattern of FUTURE_MARKERS) if (pattern.test(body)) return pattern.source;
	return null;
}

export function scorePlanEndState(planText: string | null | undefined, target: EndStateTarget, put: EndStatePut): void {
	const metricTarget = target("plan_end_state", true);
	if (planText === null || planText === undefined) {
		put("plan_end_state", null, metricTarget, "UNKNOWN", { reason: "plan text unavailable", reference: END_STATE_REFERENCE });
		return;
	}
	const section = extractEndStateSection(planText);
	if (!section) {
		put("plan_end_state", false, metricTarget, "FAIL", { reason: "missing End state section", reference: END_STATE_REFERENCE });
		return;
	}
	if (!section.body.trim()) {
		put("plan_end_state", false, metricTarget, "FAIL", { reason: "empty End state section", reference: END_STATE_REFERENCE, section_line: section.line });
		return;
	}
	const marker = futureMarker(section.body);
	if (marker) {
		put("plan_end_state", false, metricTarget, "FAIL", { reason: "future-tense marker " + marker, reference: END_STATE_REFERENCE, section_line: section.line });
		return;
	}
	put("plan_end_state", true, metricTarget, "PASS", { reference: END_STATE_REFERENCE, section_line: section.line });
}

export function scorePlanEndStateVisual(planText: string | null | undefined, target: EndStateTarget, put: EndStatePut): void {
	const metricTarget = target("plan_end_state_visual", true);
	if (planText === null || planText === undefined) {
		put("plan_end_state_visual", null, metricTarget, "UNKNOWN", { reason: "plan text unavailable", reference: END_STATE_REFERENCE });
		return;
	}
	const section = extractEndStateSection(planText);
	if (!section) {
		put("plan_end_state_visual", false, metricTarget, "FAIL", { reason: "missing End state section", reference: END_STATE_REFERENCE });
		return;
	}
	if (!section.body.trim()) {
		put("plan_end_state_visual", false, metricTarget, "FAIL", { reason: "empty End state section", reference: END_STATE_REFERENCE, section_line: section.line });
		return;
	}
	const body = section.body;
	if (IMAGE_PATTERN.test(body) || FENCED_VISUAL_PATTERN.test(body) || ASSET_PATTERN.test(body)) {
		put("plan_end_state_visual", true, metricTarget, "PASS", { reference: END_STATE_REFERENCE, section_line: section.line });
		return;
	}
	put("plan_end_state_visual", false, metricTarget, "FAIL", { reason: "missing end-state visual", reference: END_STATE_REFERENCE, section_line: section.line });
}

export function scoreEndStateMetrics(snapshot: EndStateSnapshot, target: EndStateTarget, put: EndStatePut): void {
	if (snapshot.planText === undefined) return;
	if (snapshot.stage?.toLowerCase() === "build") {
		put("plan_end_state", null, target("plan_end_state", true), "NOT_APPLICABLE", { stage: "build" });
		put("plan_end_state_visual", null, target("plan_end_state_visual", true), "NOT_APPLICABLE", { stage: "build" });
		return;
	}
	scorePlanEndState(snapshot.planText, target, put);
	scorePlanEndStateVisual(snapshot.planText, target, put);
}

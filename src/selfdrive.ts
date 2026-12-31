/**
 * SELFDRIVE1 dispatch (ompkit-wgmq1b.3): one bounded next-step pass inside
 * `omp-kit pipeline serve --selfdrive`. One configured seat per invocation; no
 * roster enumeration, no new daemon, no new verb. It renders the shipped
 * loop/TEMPLATE.md from live `omp-kit next` facts, checks required freshness,
 * suppresses equal proven digests, probes the seat composer before any write,
 * requires a typed machine proof_kind before a send is counted delivered, and
 * records outcomes from the tracker/ledger/files in selfdrive-sends.jsonl.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { NextData, NextResult } from "./next.ts";
import type { Fact, Stage } from "./next-stage.ts";
import { sha256, STAGES } from "./next-stage.ts";
import { stableJson } from "./planning-end-state.ts";
import { isRecord } from "./type-guards.ts";
import { next as nextStage } from "./next.ts";
import { readComposerRecord, type ComposerVerdict } from "./send.ts";
import { findSeatRecordForPane, seatChannelStateDir, sendSeatChannelMessage } from "./seat-channel.ts";
import { RELEASE_DATA } from "./release-assets.ts";
import { resolveReleaseFile } from "./paths.ts";

export const SELFDRIVE_LEDGER = "selfdrive-sends.jsonl";
export const SELFDRIVE_LEDGER_MODE = 0o600;
export const SELFDRIVE_MAX_FACT_AGE_MS = 45 * 60 * 1000;
export const SELFDRIVE_STALL_ESCALATE_MIN = 45;
export const SELFDRIVE_EXPECTED_WINDOW_MIN = 30;
export const SELFDRIVE_OPTIONAL_FACTS: readonly Fact[] = ["acks", "changes", "scratch", "pulse", "sitrep"];
export const SELFDRIVE_PROVEN_PROOF_KINDS: readonly string[] = [
	"send-delivered", "send-marker-delivered", "native-turn-started", "session-modes-loop",
];
const MAX_LEDGER_BYTES = 8 * 1024 * 1024;
const MAX_TEMPLATE_BYTES = 1 << 20;
const TEMPLATE_BODY_CHARS = 1_500;
const TEMPLATE_BODY_LINES = 20;
const GENERIC_CFS_ROUTE = /(?:^|\s)(?:omp-kit\s+pipeline\s+run|gh\s+pr\b|pr\s+(?:create|open)\b|publish\b)/i;

export class SelfdriveError extends Error {
	constructor(readonly code: string, message: string) { super(`${code}: ${message}`); this.name = "SelfdriveError"; }
}

export type ComposerState = "empty" | "draft-present" | "unknown";

export type ComposerProbeInput = { mode?: string; hasUI?: boolean; editorText?: string | null };

/** TS composer probe: only a fresh TUI editor read can say empty or draft-present. */
export function probeComposer(input: ComposerProbeInput | null | undefined): ComposerState {
	if (!input || input.mode !== "tui" || input.hasUI !== true || typeof input.editorText !== "string") return "unknown";
	return input.editorText.trim() === "" ? "empty" : "draft-present";
}

export function composerStateFromVerdict(verdict: ComposerVerdict): ComposerState {
	if (verdict.state === "EMPTY") return "empty";
	if (verdict.state === "DRAFT") return "draft-present";
	return "unknown";
}

/** Probe a seat composer record on disk; no record, stale record or non-TUI seat is unknown. */
export function probeComposerRecord(sessionFile: string, opts: { now?: number; home?: string } = {}): ComposerState {
	return composerStateFromVerdict(readComposerRecord(sessionFile, opts.home === undefined ? {} : { dir: join(opts.home, ".local/state/omp-kit/composer"), now: opts.now }));
}

export type SelfdriveLoopPaths = { templatePath: string; stagesPath: string };

/** Resolve shipped loop assets through the release path contract; source-relative paths are the last-resort fallback. */
export function resolveSelfdriveLoopPaths(options: { releaseRoot?: string; moduleDir?: string } = {}): SelfdriveLoopPaths {
	const moduleDir = options.moduleDir ?? import.meta.dir;
	if (options.releaseRoot !== undefined) {
		return {
			templatePath: resolveReleaseFile(RELEASE_DATA.loopTemplate, options.releaseRoot),
			stagesPath: resolveReleaseFile(RELEASE_DATA.loopStages, options.releaseRoot),
		};
	}
	return {
		templatePath: join(moduleDir, "..", "loop", "TEMPLATE.md"),
		stagesPath: join(moduleDir, "..", "loop", "STAGES.md"),
	};
}

export type SelfdriveDeliveryInput = {
	repo: string; seat: string; prompt: string; digest: string; stage: string;
	plan_sha256: string | null; section: string | null; template_version: string;
	noBeadReason: string | null; escalation: boolean; stalled_digest: string | null;
};

export type SelfdriveSendResult = {
	status?: string; proof_kind?: string; refusal?: string; error?: string;
	code?: string; detail?: string; send_result?: unknown;
};

export type SelfdriveTransport = {
	composerState: () => ComposerState | Promise<ComposerState>;
	deliver: (input: SelfdriveDeliveryInput) => Promise<SelfdriveSendResult>;
};

export type ExpectedObservation = {
	kind: "substrate-change";
	stage: Stage;
	bead: string | null;
	station: string | null;
	completion: string;
	deadline_minutes: number;
	baseline: { stage: Stage; digest: string; plan_sha256: string | null; bead_status: string | null;
		next_action: { station: string; command: string; completion: string } | null };
};

export type SelfdriveEnvelope = {
	repo: string; seat: string; stage: Stage; digest: string; plan_sha256: string | null;
	plan_path?: string | null; section: string | null; template_version: string;
	prompt: string; expected_observation: ExpectedObservation; what_changed: string;
	no_bead_reason: string | null; bead: string | null; fact_values: Record<string, unknown>;
	proof_required: true; escalation?: boolean; stalled_digest?: string; escalation_sent_at?: string | null;
};

export type SelfdriveLedgerRecord = {
	schema: 1; event: "attempt" | "delivery" | "suppressed" | "draft-preserved" | "red" | "waiting"
		| "action-invalid" | "pending-envelope" | "outcome";
	at: string; at_ms: number; repo: string; seat: string; digest?: string; stage?: string;
	template_version?: string; attempt_id?: string; prompt?: string; expected_observation?: ExpectedObservation;
	no_bead_reason?: string | null; plan_sha256?: string | null; fact_values?: Record<string, unknown>;
	what_changed?: string; composer?: ComposerState; proof_kind?: string; send_result?: unknown;
	outcome?: string; delivered?: boolean; refusal?: string | null; reason?: string | null;
	fact?: string; source?: string; age_ms?: number | null; max_age_ms?: number;
	escalation?: boolean; stalled_digest?: string; escalation_sent_at?: string | null;
	acted_at?: string | null; elapsed_minutes?: number; new_stage?: Stage; waiting?: boolean;
};

export type SelfdriveCounts = {
	sent: number; delivered: number; proven: number; suppressed: number; unproven: number;
	native_refused: number; waiting: number; action_invalid: number; draft_preserved: number;
	pending_envelopes: number; red: number; acted: number; advanced: number;
	acted_within_15m: number; acted_within_45m: number; no_action: number;
	escalation_sent: number; duplicate_sends: number;
};
export type SelfdriveMetrics = SelfdriveCounts & {
	by_stage: Record<string, SelfdriveCounts>;
	by_template_version: Record<string, SelfdriveCounts>;
};

export type SelfdrivePassResult = {
	code: 0 | 2; outcome: string; delivered: boolean; proof_kind: string | null;
	composer: ComposerState | null; envelope: SelfdriveEnvelope | null; escalation: boolean;
	metrics: SelfdriveMetrics; errors: { code: string; message: string; remediation: string }[];
};

export type SelfdriveDispatchOptions = {
	repo: string; seat: string; resultDir: string;
	nextData?: NextData; nextResult?: NextResult;
	now?: () => number; templatePath?: string; ledgerPath?: string;
	composerState?: () => ComposerState | Promise<ComposerState>;
	deliver?: (input: SelfdriveDeliveryInput) => Promise<SelfdriveSendResult>;
	maxFactAgeMs?: number; expectedWindowMinutes?: number; stallEscalateMinutes?: number;
	escalationTarget?: string;
};

export function selfdriveLedgerPath(resultDir: string): string { return join(resultDir, SELFDRIVE_LEDGER); }

export function readSelfdriveLedger(path: string): SelfdriveLedgerRecord[] {
	if (!existsSync(path)) return [];
	const stat = statSync(path);
	if (!stat.isFile()) throw new SelfdriveError("LEDGER_UNREADABLE", `${path} is not a file`);
	if (stat.size > MAX_LEDGER_BYTES) throw new SelfdriveError("LEDGER_TOO_LARGE", `${path} exceeds ${MAX_LEDGER_BYTES} bytes`);
	const records: SelfdriveLedgerRecord[] = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (line.trim() === "") continue;
		try {
			const parsed: unknown = JSON.parse(line);
			if (isRecord(parsed) && parsed.schema === 1 && typeof parsed.event === "string") records.push(parsed as SelfdriveLedgerRecord);
		} catch { /* a torn trailing line is ignored, never trusted */ }
	}
	return records;
}

function appendRecord(path: string, records: SelfdriveLedgerRecord[], record: SelfdriveLedgerRecord): void {
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: SELFDRIVE_LEDGER_MODE });
	try { chmodSync(path, SELFDRIVE_LEDGER_MODE); } catch { /* best-effort mode tightening */ }
	records.push(record);
}

const emptyCounts = (): SelfdriveCounts => ({ sent: 0, delivered: 0, proven: 0, suppressed: 0, unproven: 0,
	native_refused: 0, waiting: 0, action_invalid: 0, draft_preserved: 0, pending_envelopes: 0, red: 0,
	acted: 0, advanced: 0, acted_within_15m: 0, acted_within_45m: 0, no_action: 0, escalation_sent: 0, duplicate_sends: 0 });

export function summarizeSelfdriveMetrics(records: readonly SelfdriveLedgerRecord[], repo: string, seat: string): SelfdriveMetrics {
	const total = emptyCounts();
	const byStage: Record<string, SelfdriveCounts> = {};
	const byVersion: Record<string, SelfdriveCounts> = {};
	const seenProven = new Set<string>();
	for (const record of records) {
		if (record.repo !== repo || record.seat !== seat) continue;
		const buckets = [total];
		if (record.stage !== undefined) buckets.push(byStage[record.stage] ??= emptyCounts());
		if (record.template_version !== undefined) buckets.push(byVersion[record.template_version] ??= emptyCounts());
		const add = (fn: (counts: SelfdriveCounts) => void) => { for (const bucket of buckets) fn(bucket); };
		if (record.event === "attempt") add(c => { c.sent += 1; });
		if (record.event === "pending-envelope") add(c => { c.pending_envelopes += 1; });
		if (record.event === "suppressed") add(c => { c.suppressed += 1; });
		if (record.event === "draft-preserved") add(c => { c.draft_preserved += 1; });
		if (record.event === "red") add(c => { c.red += 1; });
		if (record.event === "waiting") add(c => { c.waiting += 1; });
		if (record.event === "action-invalid") add(c => { c.action_invalid += 1; });
		if (record.event === "delivery") {
			if (record.delivered === true) {
				add(c => { c.delivered += 1; c.proven += 1; });
				if (record.escalation === true) add(c => { c.escalation_sent += 1; });
				else if (record.digest !== undefined) {
					const key = `${record.repo}\u0000${record.seat}\u0000${record.digest}`;
					if (seenProven.has(key)) add(c => { c.duplicate_sends += 1; });
					seenProven.add(key);
				}
			} else {
				add(c => { c.unproven += 1; });
				if (typeof record.outcome === "string" && record.outcome.startsWith("NATIVE_REFUSED")) add(c => { c.native_refused += 1; });
			}
		}
		if (record.event === "outcome") {
			if (record.outcome === "acted") add(c => { c.acted += 1; });
			if (record.outcome === "advanced") add(c => { c.advanced += 1; });
			if (record.outcome === "no_action") add(c => { c.no_action += 1; });
			if (record.outcome === "acted" || record.outcome === "advanced") {
				const minutes = record.elapsed_minutes ?? Number.POSITIVE_INFINITY;
				if (minutes <= 15) add(c => { c.acted_within_15m += 1; });
				if (minutes <= 45) add(c => { c.acted_within_45m += 1; });
			}
			if (record.outcome !== undefined && record.outcome.startsWith("WAITING:")) add(c => { c.waiting += 1; });
		}
	}
	return { ...total, by_stage: byStage, by_template_version: byVersion };
}

function templateSkeleton(templatePath: string): { text: string; version: string; skeleton: string } {
	if (!existsSync(templatePath)) throw new SelfdriveError("TEMPLATE_MISSING", `selfdrive prompt template is missing: ${templatePath}`);
	const stat = statSync(templatePath);
	if (!stat.isFile() || stat.size > MAX_TEMPLATE_BYTES) throw new SelfdriveError("TEMPLATE_UNREADABLE", `selfdrive prompt template is unreadable or too large: ${templatePath}`);
	const text = readFileSync(templatePath, "utf8");
	const marker = text.indexOf("## 2. Prompt skeleton");
	const region = marker >= 0 ? text.slice(marker) : text;
	const block = /```text\n([\s\S]*?)\n```/.exec(region);
	if (!block?.[1]) throw new SelfdriveError("TEMPLATE_INVALID", "loop/TEMPLATE.md has no text prompt skeleton");
	return { text, version: sha256(text).slice(0, 12), skeleton: block[1] };
}

function routeText(data: NextData): string {
	const route = data.land_route;
	if (!route) return "none";
	return `ci_mode=${route.ci_mode} land_route=${route.land_route} decision_path=${route.decision_path ?? "none"} decision_id=${route.decision_id ?? "none"} conveyor_available=${String(route.conveyor_available)}`;
}

function scopeText(data: NextData): string {
	const scope = data.mission_scope;
	if (!scope) return "none";
	return `missions=${scope.missions.join(",") || "none"} scope_labels=${scope.scope_labels.join(",") || "none"} open=${scope.open} closed=${scope.closed} deferred=${scope.deferred}`;
}

function factsText(data: NextData): string {
	const optional = new Set<string>(SELFDRIVE_OPTIONAL_FACTS);
	const required = data.required_facts.filter(name => !optional.has(name));
	const freshness = data.input_freshness ?? {};
	const shown = required.map(name => {
		const fact = freshness[name];
		return `${name}:${fact?.status ?? "UNKNOWN"}@${fact?.source ?? "unknown"}`;
	});
	return `required=[${shown.join("; ") || "none"}]`;
}

function liveBoxesText(data: NextData): string {
	if (data.waiting) return data.waiting;
	if (!data.live_boxes.length) return "none";
	return data.live_boxes.map(box => `box=${box.item} target=${box.target_kind ?? "unknown"}:${box.target_name ?? box.target_udid ?? "none"} available=${String(box.available)} complete=${String(box.complete)} artifacts=${box.artifacts.length}`).join("; ");
}

function skillsText(data: NextData): string {
	if (!data.applicable_skills.length) return "none";
	return data.applicable_skills.map(skill => `${skill.skill}[${skill.station}${skill.mandatory ? ",mandatory" : ""}]: ${skill.why}`).join("; ");
}

/** Compute concrete deltas from the last proven send's stored fact_values, never from prompt text. */
export function computeWhatChanged(previous: Record<string, unknown> | null, current: Record<string, unknown>): string {
	if (previous === null) return "initial";
	const deltas: string[] = [];
	if (previous.stage !== current.stage) deltas.push(`stage ${String(previous.stage)} -> ${String(current.stage)}`);
	if (previous.plan_sha256 !== current.plan_sha256) deltas.push("plan sha256 changed");
	const prevAdoption = previous.adoption as { status?: string } | undefined;
	const curAdoption = current.adoption as { status?: string } | undefined;
	if (prevAdoption?.status !== curAdoption?.status) deltas.push(`adoption receipt ${curAdoption?.status ?? "absent"}`);
	if (stableJson(previous.land_route ?? null) !== stableJson(current.land_route ?? null)) deltas.push("land_route recorded");
	if (stableJson(previous.mission_scope ?? null) !== stableJson(current.mission_scope ?? null)) deltas.push("mission scope changed");
	const prevRequired = (previous.required ?? {}) as Record<string, unknown>;
	const curRequired = (current.required ?? {}) as Record<string, unknown>;
	if (stableJson(prevRequired) !== stableJson(curRequired)) deltas.push("required facts changed");
	if (stableJson(previous.next_action ?? null) !== stableJson(current.next_action ?? null)) deltas.push("next action changed");
	if (deltas.length === 0) return "no stable fact change";
	return deltas.join("; ").slice(0, 300);
}

export type RenderSelfdriveInput = {
	repo: string; seat: string; templatePath?: string; whatChanged?: string;
	optionalUnknowns?: string[]; escalation?: { minutes: number; digest: string; blockedFact: string | null };
};

export function renderSelfdrivePrompt(data: NextData, input: RenderSelfdriveInput): { prompt: string; template_version: string; what_changed: string; over_bound: boolean } {
	const templatePath = input.templatePath ?? resolveSelfdriveLoopPaths().templatePath;
	const { version, skeleton } = templateSkeleton(templatePath);
	const action = data.next_action;
	if (!action) throw new SelfdriveError("NO_NEXT_ACTION", "cannot render a prompt without one next action");
	if (data.land_route?.ci_mode === "none" && GENERIC_CFS_ROUTE.test(action.commands[0])) {
		throw new SelfdriveError("GENERIC_ROUTE_IN_CFS", "ci_mode=none never emits pipeline run, a generic PR command or publish");
	}
	const optional = input.optionalUnknowns ?? [];
	const whatChanged = (input.whatChanged ?? "initial").slice(0, 300);
	const project = data.mission_scope?.missions[0] ?? basename(input.repo);
	const replacements: Array<[string, string]> = [
		["<land_route ci_mode/land_route/decision_path + decision_id from the repo-local file>", routeText(data)],
		["<required stage_fact summary; required=fresh>", factsText(data)],
		["<optional UNKNOWN notes or none>", optional.join("; ") || "none"],
		["<device_target/availability/required artifacts/owner-decision state or none>", liveBoxesText(data)],
		["<applicable_skills or \"none\">", skillsText(data)],
		["<commands, one per line; route-appropriate only>", action.commands.join("\n")],
		["<completion observation>", action.completion],
		["<seat>", data.seat ?? input.seat],
		["<project>", project],
		["<stage>", data.stage],
		["<plan_origin>", data.plan_origin ?? "none"],
		["<plan_path>", data.plan_path ?? "none"],
		["<plan_sha256>", data.plan_sha256 ?? "none"],
		["<facts_digest>", data.facts_digest],
		["<template_version>", version],
		["<plan_section>", data.plan_section ?? "none"],
		["<mission_scope>", scopeText(data)],
		["<what_changed>", whatChanged],
		["<station>", action.station],
		["<why>", action.why],
	];
	let prompt = skeleton;
	for (const [needle, value] of replacements) prompt = prompt.split(needle).join(value);
	if (input.escalation) {
		const blocked = input.escalation.blockedFact ?? "none";
		prompt += `\nEscalation: no substrate change after ${input.escalation.minutes} minutes for digest ${input.escalation.digest.slice(0, 8)}; blocked fact ${blocked}.\n`;
	}
	const lines = prompt.split("\n");
	const commandIndex = lines.indexOf("Command(s):");
	const bodyLines = commandIndex >= 0 ? [...lines.slice(0, commandIndex + 1), ...lines.slice(commandIndex + 1 + action.commands.length)] : lines;
	const overBound = bodyLines.join("\n").length > TEMPLATE_BODY_CHARS || bodyLines.length > TEMPLATE_BODY_LINES;
	return { prompt, template_version: version, what_changed: whatChanged, over_bound: overBound };
}

function beadStatus(data: NextData, bead: string | null): string | null {
	if (bead === null) return null;
	const tracker = data.input_freshness?.tracker;
	if (!tracker || tracker.status !== "KNOWN" || !Array.isArray(tracker.value)) return null;
	for (const entry of tracker.value) {
		if (Array.isArray(entry) && entry[0] === bead) return typeof entry[1] === "string" ? entry[1] : null;
		if (isRecord(entry) && entry.id === bead && typeof entry.status === "string") return entry.status;
	}
	return null;
}

function expectedObservation(data: NextData, deadlineMinutes: number): ExpectedObservation {
	const action = data.next_action;
	const bead = action?.bead ?? null;
	return { kind: "substrate-change", stage: data.stage, bead, station: action?.station ?? null,
		completion: action?.completion ?? "The next required state or evidence is recorded.",
		deadline_minutes: deadlineMinutes,
		baseline: { stage: data.stage, digest: data.facts_digest, plan_sha256: data.plan_sha256,
			bead_status: beadStatus(data, bead),
			next_action: action ? { station: action.station, command: action.commands[0], completion: action.completion } : null } };
}

function routeSafe(data: NextData): string | null {
	const action = data.next_action;
	if (!action || data.land_route?.ci_mode !== "none") return null;
	const command = action.commands[0] ?? "";
	return GENERIC_CFS_ROUTE.test(command) || GENERIC_CFS_ROUTE.test(action.why) ? command : null;
}

function optionalUnknowns(data: NextData): string[] {
	const notes: string[] = [];
	const optional = new Set<string>(SELFDRIVE_OPTIONAL_FACTS);
	const freshness = data.input_freshness ?? {};
	for (const name of SELFDRIVE_OPTIONAL_FACTS) {
		const fact = freshness[name];
		if (fact?.status === "UNKNOWN") notes.push(`${name}=UNKNOWN(${fact.reason ?? fact.source ?? "unavailable"})`);
	}
	for (const name of data.required_facts) {
		if (!optional.has(name)) continue;
		const fact = freshness[name];
		if (fact?.status === "UNKNOWN") notes.push(`${name}=UNKNOWN(${fact.reason ?? fact.source ?? "unavailable"})`);
	}
	return [...new Set(notes)];
}

function requiredFreshness(data: NextData, nowMs: number, maxAgeMs: number): { name: Fact; failed: boolean; source: string; age_ms: number | null; max_age_ms: number; status: string; reason?: string }[] {
	const optional = new Set<string>(SELFDRIVE_OPTIONAL_FACTS);
	const freshness = data.input_freshness ?? {};
	const out: { name: Fact; failed: boolean; source: string; age_ms: number | null; max_age_ms: number; status: string; reason?: string }[] = [];
	for (const name of data.required_facts) {
		if (optional.has(name)) continue;
		const fact = freshness[name];
		const source = fact?.source ?? name;
		const status = fact?.status ?? "UNKNOWN";
		const atMs = fact?.at === undefined ? Number.NaN : Date.parse(fact.at);
		const age = Number.isFinite(atMs) ? Math.max(0, nowMs - atMs) : null;
		const staleByAge = age === null || age > maxAgeMs;
		const failed = status !== "KNOWN" || staleByAge;
		const reason = status !== "KNOWN" ? String(fact?.value ?? fact?.reason ?? "required fact UNKNOWN") : staleByAge ? `stale input` : undefined;
		out.push({ name, failed, source, age_ms: age, max_age_ms: maxAgeMs, status, ...(reason === undefined ? {} : { reason }) });
	}
	return out;
}

export function classifySendResult(result: SelfdriveSendResult | null | undefined): {
	proven: boolean; proof_kind: string; outcome: string; refusal: string | null; reason: string | null; send_result: unknown;
} {
	const record = isRecord(result) ? result : {};
	const status = typeof record.status === "string" ? record.status : "";
	const proof = typeof record.proof_kind === "string" ? record.proof_kind.trim() : "";
	const refusal = typeof record.refusal === "string" && record.refusal.trim() !== "" ? record.refusal.trim()
		: ["REFUSED", "NATIVE_REFUSED", "ADMISSION_REFUSED", "BEAD_REQUIRED"].includes(status)
			? (typeof record.error === "string" && record.error.trim() !== "" ? record.error.trim()
				: typeof record.code === "string" && record.code.trim() !== "" ? record.code.trim() : status)
			: null;
	if (refusal !== null) return { proven: false, proof_kind: "unproven", outcome: `NATIVE_REFUSED:${refusal}`, refusal, reason: "typed refusal", send_result: record };
	if (proof === "" || proof === "unproven") {
		const reason = status === "OK" ? "status OK is not delivery proof: machine proof_kind is required" : "no machine proof_kind recorded";
		return { proven: false, proof_kind: "unproven", outcome: "DELIVERY_UNPROVEN", refusal: null, reason, send_result: record };
	}
	if (!SELFDRIVE_PROVEN_PROOF_KINDS.includes(proof)) {
		return { proven: false, proof_kind: proof, outcome: "DELIVERY_UNPROVEN", refusal: null, reason: `unrecognized proof_kind ${proof}`, send_result: record };
	}
	if (["NOT_DELIVERED", "PENDING_SUBMIT"].includes(status)) {
		return { proven: false, proof_kind: proof, outcome: "DELIVERY_UNPROVEN", refusal: null, reason: `send status ${status} is not delivery proof`, send_result: record };
	}
	return { proven: true, proof_kind: proof, outcome: "DELIVERED", refusal: null, reason: null, send_result: record };
}

export function validateSelfdriveEnvelope(envelope: Partial<SelfdriveEnvelope>): SelfdriveEnvelope {
	if (typeof envelope.prompt !== "string" || envelope.prompt.trim() === "") throw new SelfdriveError("PROMPT_REQUIRED", "a selfdrive send needs a rendered prompt");
	if (typeof envelope.digest !== "string" || !/^[0-9a-f]{64}$/.test(envelope.digest)) throw new SelfdriveError("DIGEST_REQUIRED", "a selfdrive send needs a 64-hex facts_digest");
	if (typeof envelope.stage !== "string" || envelope.stage === "" || envelope.stage === "UNKNOWN") throw new SelfdriveError("STAGE_REQUIRED", "a selfdrive send needs one proven stage");
	if (envelope.proof_required !== true) throw new SelfdriveError("PROOF_KIND_REQUIRED", "a selfdrive envelope requires a machine proof_kind on its send result");
	if (envelope.expected_observation === undefined) throw new SelfdriveError("EXPECTED_OBSERVATION_REQUIRED", "a selfdrive send records its expected substrate observation");
	const beadless = envelope.bead === null || envelope.bead === undefined;
	if (beadless && (typeof envelope.no_bead_reason !== "string" || !/^selfdrive:[^:]+:[0-9a-f]{8}$/.test(envelope.no_bead_reason))) {
		const wanted = `selfdrive:${envelope.stage ?? "<stage>"}:${typeof envelope.digest === "string" ? envelope.digest.slice(0, 8) : "<digest8>"}`;
		throw new SelfdriveError("NO_BEAD_REASON_REQUIRED", `beadless plan-stage send needs --no-bead-reason "${wanted}"`);
	}
	return envelope as SelfdriveEnvelope;
}

function provenLast(records: readonly SelfdriveLedgerRecord[], repo: string, seat: string): SelfdriveLedgerRecord | null {
	let last: SelfdriveLedgerRecord | null = null;
	for (const record of records) {
		if (record.event !== "delivery" || record.delivered !== true || record.escalation === true) continue;
		if (record.repo !== repo || record.seat !== seat) continue;
		if (last === null || record.at_ms >= last.at_ms) last = record;
	}
	return last;
}

function escalationExists(records: readonly SelfdriveLedgerRecord[], repo: string, seat: string, stalledDigest: string): boolean {
	return records.some(record => record.repo === repo && record.seat === seat && record.escalation === true && record.stalled_digest === stalledDigest);
}

function stageIndex(stage: string): number { return (STAGES as readonly string[]).indexOf(stage); }

function substrateChanged(expected: ExpectedObservation, data: NextData): "acted" | "advanced" | null {
	const base = expected.baseline;
	if (base.stage !== data.stage) {
		const before = stageIndex(base.stage), after = stageIndex(data.stage);
		return before >= 0 && after > before ? "advanced" : "acted";
	}
	if (base.plan_sha256 !== data.plan_sha256) return "acted";
	if (expected.bead !== null && base.bead_status !== beadStatus(data, expected.bead)) return "acted";
	if (base.next_action !== null) {
		const action = data.next_action;
		if (!action || action.station !== base.next_action.station || action.commands[0] !== base.next_action.command) return "acted";
		if (action.completion !== base.next_action.completion) return "acted";
	}
	if (base.digest !== data.facts_digest) return "acted";
	return null;
}

function evaluatePendingOutcomes(records: SelfdriveLedgerRecord[], data: NextData, nowMs: number, ledgerPath: string): void {
	const evaluated = new Set(records.filter(record => record.event === "outcome").map(record => record.attempt_id ?? ""));
	const nowIso = new Date(nowMs).toISOString();
	for (const record of [...records]) {
		if (record.event !== "delivery" || record.delivered !== true || record.attempt_id === undefined) continue;
		if (evaluated.has(record.attempt_id)) continue;
		const expected = record.expected_observation;
		if (!expected) continue;
		const elapsed = Math.max(0, (nowMs - record.at_ms) / 60_000);
		const base = { schema: 1 as const, event: "outcome" as const, at: nowIso, at_ms: nowMs, repo: record.repo, seat: record.seat,
			attempt_id: record.attempt_id, digest: record.digest, stage: record.stage, template_version: record.template_version,
			elapsed_minutes: Number(elapsed.toFixed(2)) };
		if (data.waiting) {
			appendRecord(ledgerPath, records, { ...base, outcome: data.waiting, waiting: true, acted_at: null, new_stage: data.stage });
			continue;
		}
		const change = substrateChanged(expected, data);
		if (change !== null) {
			appendRecord(ledgerPath, records, { ...base, outcome: change, waiting: false, acted_at: nowIso, new_stage: data.stage });
			continue;
		}
		if (nowMs - record.at_ms >= (expected.deadline_minutes ?? SELFDRIVE_EXPECTED_WINDOW_MIN) * 60_000) {
			appendRecord(ledgerPath, records, { ...base, outcome: "no_action", waiting: false, acted_at: null, new_stage: data.stage });
		}
	}
}

function finish(code: 0 | 2, outcome: string, delivered: boolean, proofKind: string | null, composer: ComposerState | null,
	envelope: SelfdriveEnvelope | null, escalation: boolean, records: readonly SelfdriveLedgerRecord[], repo: string, seat: string,
	errors: SelfdrivePassResult["errors"] = []): SelfdrivePassResult {
	return { code, outcome, delivered, proof_kind: proofKind, composer, envelope, escalation,
		metrics: summarizeSelfdriveMetrics(records, repo, seat), errors };
}

function refusalResult(pass: Omit<SelfdrivePassResult, "code" | "outcome" | "delivered" | "proof_kind" | "escalation" | "errors">,
	outcome: string, code: string, message: string, remediation: string): SelfdrivePassResult {
	return { ...pass, code: 2, outcome, delivered: false, proof_kind: null, escalation: false,
		errors: [{ code, message, remediation }] };
}

function checkSeat(options: SelfdriveDispatchOptions & Record<string, unknown>): { repo: string; seat: string } {
	for (const key of ["seats", "roster", "rosterSeats"]) {
		if (key in options) throw new SelfdriveError("ROSTER_ENUMERATION", "selfdrive takes one configured seat from the invocation; roster enumeration is refused");
	}
	const repo = typeof options.repo === "string" ? options.repo.trim() : "";
	const seat = typeof options.seat === "string" ? options.seat.trim() : "";
	if (repo === "") throw new SelfdriveError("REPO_REQUIRED", "pipeline serve --selfdrive needs --repo PATH");
	if (seat === "") throw new SelfdriveError("SEAT_REQUIRED", "pipeline serve --selfdrive needs one --seat/--actor NAME; no roster is enumerated");
	return { repo, seat };
}

export async function dispatchSelfdrive(options: SelfdriveDispatchOptions): Promise<SelfdrivePassResult> {
	const { repo, seat } = checkSeat(options as SelfdriveDispatchOptions & Record<string, unknown>);
	const now = options.now ?? Date.now;
	const nowMs = now();
	const nowIso = new Date(nowMs).toISOString();
	const ledgerPath = options.ledgerPath ?? selfdriveLedgerPath(options.resultDir);
	const records = readSelfdriveLedger(ledgerPath);
	const nextResult: NextResult | null = options.nextResult ?? (options.nextData === undefined ? null : {
		code: 0, data: options.nextData, commands: options.nextData.next_action?.commands ?? [], verification: "UNVERIFIED", warnings: [],
	});
	if (nextResult === null || nextResult.code !== 0) {
		const data = nextResult !== null ? nextResult.data : null;
		const stageFact = data !== null && "stage_fact" in data ? data.stage_fact : undefined;
		const error = nextResult !== null ? nextResult.errors?.[0] : undefined;
		const message = nextResult === null ? "selfdrive dispatch needs a live omp-kit next result"
			: error?.message ? `omp-kit next ${error.code}: ${error.message}`
			: stageFact ? `omp-kit next UNKNOWN ${stageFact.name ?? "stage"} (${stageFact.source ?? "omp-kit next"}): ${String(stageFact.value ?? "UNKNOWN")}`
			: "omp-kit next did not produce a stage and action";
		const fact = stageFact?.name ?? "stage";
		const source = stageFact?.source ?? error?.code ?? "omp-kit next";
		const reason = error?.message ?? (stageFact ? String(stageFact.value ?? "UNKNOWN") : message);
		const digest = data !== null && "facts_digest" in data ? data.facts_digest : undefined;
		const stage = data !== null && "stage" in data ? data.stage : "UNKNOWN";
		appendRecord(ledgerPath, records, { schema: 1, event: "red", at: nowIso, at_ms: nowMs, repo, seat,
			...(digest ? { digest } : {}), stage, outcome: "SELFDRIVE_INPUT_EXPIRED", source, fact, reason });
		return refusalResult({ composer: null, envelope: null, metrics: summarizeSelfdriveMetrics(records, repo, seat) },
			"SELFDRIVE_INPUT_EXPIRED", "SELFDRIVE_INPUT_EXPIRED", message, "Fix the unreadable repo/tracker input; no prompt was sent.");
	}
	const data = nextResult.data;
	const maxAgeMs = Number.isFinite(options.maxFactAgeMs) && (options.maxFactAgeMs ?? 0) > 0 ? options.maxFactAgeMs! : SELFDRIVE_MAX_FACT_AGE_MS;
	const escalationMinutes = Number.isFinite(options.stallEscalateMinutes) && (options.stallEscalateMinutes ?? 0) > 0 ? options.stallEscalateMinutes! : SELFDRIVE_STALL_ESCALATE_MIN;
	evaluatePendingOutcomes(records, data, nowMs, ledgerPath);
	const metricsNow = () => summarizeSelfdriveMetrics(records, repo, seat);
	const failRed = (fact: string, source: string, ageMs: number | null, reason: string): SelfdrivePassResult => {
		appendRecord(ledgerPath, records, { schema: 1, event: "red", at: nowIso, at_ms: nowMs, repo, seat,
			digest: data.facts_digest, stage: data.stage, outcome: "SELFDRIVE_INPUT_EXPIRED",
			fact, source, age_ms: ageMs, max_age_ms: maxAgeMs, reason });
		return refusalResult({ composer: null, envelope: null, metrics: metricsNow() }, "SELFDRIVE_INPUT_EXPIRED", "SELFDRIVE_INPUT_EXPIRED",
			`SELFDRIVE_INPUT_EXPIRED ${fact}: source=${source} age_ms=${ageMs === null ? "unknown" : String(ageMs)} max_age_ms=${maxAgeMs}: ${reason}`,
			`Provide fresh ${fact} evidence (${source}); no prompt was sent.`);
	};
	if (data.stage === "UNKNOWN") {
		const stageFact = data.stage_fact;
		return failRed(stageFact?.name ?? "stage", stageFact?.source ?? "omp-kit next", null, String(stageFact?.value ?? "stage UNKNOWN"));
	}
	const freshness = requiredFreshness(data, nowMs, maxAgeMs);
	const stale = freshness.find(fact => fact.failed);
	if (stale) return failRed(stale.name, stale.source, stale.age_ms, stale.reason ?? "required fact is UNKNOWN or stale");
	const genericRoute = routeSafe(data);
	if (genericRoute !== null) {
		appendRecord(ledgerPath, records, { schema: 1, event: "red", at: nowIso, at_ms: nowMs, repo, seat,
			digest: data.facts_digest, stage: data.stage, outcome: "GENERIC_ROUTE_IN_CFS", reason: genericRoute });
		return refusalResult({ composer: null, envelope: null, metrics: metricsNow() },
			"GENERIC_ROUTE_IN_CFS", "GENERIC_ROUTE_IN_CFS", `ci_mode=none must not send generic pipeline/PR/publish: ${genericRoute}`,
			"Use the repo-local non-author exact-diff land/verify route printed by omp-kit next; no prompt was sent.");
	}
	if (data.waiting !== null && data.waiting !== undefined) {
		appendRecord(ledgerPath, records, { schema: 1, event: "waiting", at: nowIso, at_ms: nowMs, repo, seat,
			digest: data.facts_digest, stage: data.stage, outcome: data.waiting, waiting: true });
		return finish(0, data.waiting, false, null, null, null, false, records, repo, seat);
	}
	if (data.worker_action_valid === false) {
		appendRecord(ledgerPath, records, { schema: 1, event: "action-invalid", at: nowIso, at_ms: nowMs, repo, seat,
			digest: data.facts_digest, stage: data.stage, outcome: "action_invalid", reason: "worker ladder action contradicts live facts" });
		return finish(0, "action_invalid", false, null, null, null, false, records, repo, seat);
	}
	const action = data.next_action;
	if (action === null || action === undefined) {
		appendRecord(ledgerPath, records, { schema: 1, event: "suppressed", at: nowIso, at_ms: nowMs, repo, seat,
			digest: data.facts_digest, stage: data.stage, outcome: "NO_NEXT_ACTION" });
		return finish(0, "NO_NEXT_ACTION", false, null, null, null, false, records, repo, seat);
	}
	const optional = optionalUnknowns(data);
	const digest = data.facts_digest;
	const last = provenLast(records, repo, seat);
	const baseEnvelope = (whatChanged: string, prompt: string, templateVersion: string, expected: ExpectedObservation,
		escalation: boolean, stalledDigest: string | null, envelopeDigest: string): SelfdriveEnvelope => {
		const noBeadReason = action.bead ? null : `selfdrive:${data.stage}:${digest.slice(0, 8)}`;
		return validateSelfdriveEnvelope({ repo, seat, stage: data.stage, digest: envelopeDigest,
			plan_sha256: data.plan_sha256, plan_path: data.plan_path, section: data.plan_section ?? data.plan_path,
			template_version: templateVersion, prompt, expected_observation: expected, what_changed: whatChanged,
			no_bead_reason: noBeadReason, bead: action.bead ?? null, fact_values: data.fact_values, proof_required: true,
			...(escalation ? { escalation: true, stalled_digest: stalledDigest ?? digest } : {}) });
	};
	const send = async (envelope: SelfdriveEnvelope, escalation: boolean, stalledDigest: string | null): Promise<SelfdrivePassResult> => {
		const attemptId = randomUUID();
		if (!options.deliver) {
			const already = records.some(record => record.event === "pending-envelope" && record.repo === repo && record.seat === seat
				&& record.digest === envelope.digest && record.escalation === escalation);
			if (!already) appendRecord(ledgerPath, records, { schema: 1, event: "pending-envelope", at: new Date(now()).toISOString(), at_ms: now(),
				repo, seat, attempt_id: attemptId, digest: envelope.digest, stage: envelope.stage, template_version: envelope.template_version,
				plan_sha256: envelope.plan_sha256, fact_values: envelope.fact_values, what_changed: envelope.what_changed,
				no_bead_reason: envelope.no_bead_reason, expected_observation: envelope.expected_observation, composer: "unknown",
				outcome: "PENDING_ENVELOPE", prompt: envelope.prompt, escalation });
			return finish(0, "PENDING_ENVELOPE", false, null, "unknown", envelope, escalation, records, repo, seat);
		}
		let composer: ComposerState = "unknown";
		try { composer = options.composerState ? await options.composerState() : "unknown"; } catch { composer = "unknown"; }
		const base = { schema: 1 as const, at: new Date(now()).toISOString(), at_ms: now(), repo, seat,
			attempt_id: attemptId, digest: envelope.digest, stage: envelope.stage, template_version: envelope.template_version,
			plan_sha256: envelope.plan_sha256, fact_values: envelope.fact_values, what_changed: envelope.what_changed,
			no_bead_reason: envelope.no_bead_reason, expected_observation: envelope.expected_observation, composer };
		if (composer !== "empty") {
			const outcome = composer === "draft-present" ? "DRAFT_PRESENT" : "COMPOSER_UNKNOWN";
			appendRecord(ledgerPath, records, { ...base, event: "draft-preserved", outcome });
			return finish(0, outcome, false, null, composer, envelope, escalation, records, repo, seat);
		}
		appendRecord(ledgerPath, records, { ...base, event: "attempt", outcome: "PENDING",
			prompt: envelope.prompt, escalation,
			...(escalation ? { stalled_digest: stalledDigest ?? envelope.digest, escalation_sent_at: base.at } : {}) });
		let result: SelfdriveSendResult;
		try {
			result = await options.deliver({ repo, seat, prompt: envelope.prompt, digest: envelope.digest, stage: envelope.stage,
				plan_sha256: envelope.plan_sha256, section: envelope.section, template_version: envelope.template_version,
				noBeadReason: envelope.no_bead_reason, escalation, stalled_digest: stalledDigest });
		} catch (error) {
			result = { status: "ERROR", error: error instanceof Error ? error.message : String(error) };
		}
		const classified = classifySendResult(result);
		appendRecord(ledgerPath, records, { ...base, event: "delivery", outcome: classified.outcome, delivered: classified.proven,
			proof_kind: classified.proof_kind, send_result: classified.send_result, refusal: classified.refusal, reason: classified.reason,
			escalation,
			...(escalation ? { stalled_digest: stalledDigest ?? envelope.digest,
				escalation_sent_at: classified.proven ? base.at : null } : {}) });
		return finish(0, escalation && classified.proven ? "ESCALATED" : classified.outcome, classified.proven,
			classified.proof_kind, composer, envelope, escalation, records, repo, seat);
	};
	const expectedWindow = Number.isFinite(options.expectedWindowMinutes) && (options.expectedWindowMinutes ?? 0) > 0 ? options.expectedWindowMinutes! : SELFDRIVE_EXPECTED_WINDOW_MIN;
	const expected = expectedObservation(data, expectedWindow);
	const whatChanged = computeWhatChanged(last?.fact_values ?? null, data.fact_values);
	if (last !== null && last.digest === digest) {
		appendRecord(ledgerPath, records, { schema: 1, event: "suppressed", at: nowIso, at_ms: nowMs, repo, seat,
			digest, stage: data.stage, outcome: "STALE_SUPPRESSED",
			reason: `equal proven digest since ${last.at}` });
		const stalled = nowMs - last.at_ms >= escalationMinutes * 60_000;
		if (data.waiting === null && stalled && !escalationExists(records, repo, seat, digest)) {
			const escalationDigest = sha256(stableJson({ escalation: true, stalled_digest: digest, stage: data.stage,
				plan_sha256: data.plan_sha256, blocked_fact: data.stage_fact?.name ?? null }));
			const rendered = renderSelfdrivePrompt(data, { repo, seat, templatePath: options.templatePath, whatChanged,
				optionalUnknowns: optional, escalation: { minutes: escalationMinutes, digest, blockedFact: data.stage_fact?.name ?? null } });
			const escalationEnvelope = baseEnvelope(rendered.what_changed, rendered.prompt, rendered.template_version,
				{ ...expected, deadline_minutes: expectedWindow },
				true, digest, escalationDigest);
			return send(escalationEnvelope, true, digest);
		}
		return finish(0, "STALE_SUPPRESSED", false, null, null, null, false, records, repo, seat);
	}
	const rendered = renderSelfdrivePrompt(data, { repo, seat, templatePath: options.templatePath, whatChanged, optionalUnknowns: optional });
	const envelope = baseEnvelope(rendered.what_changed, rendered.prompt, rendered.template_version, expected, false, null, digest);
	return send(envelope, false, null);
}

/** Concrete seat-channel transport for a configured pane record; no roster enumeration. */
export function seatChannelTransport(options: { repo: string; pane: string; env?: Record<string, string | undefined>;
	timeoutS?: number; now?: () => number; pollMs?: number }): SelfdriveTransport {
	const now = options.now ?? Date.now;
	const timeoutS = Number.isFinite(options.timeoutS) && (options.timeoutS ?? 0) > 0 ? options.timeoutS! : 30;
	const timeoutMs = Math.max(1, Math.min(timeoutS, 300)) * 1000;
	const pollMs = Number.isFinite(options.pollMs) && (options.pollMs ?? 0) > 0 ? options.pollMs! : 250;
	const env = options.env ?? {};
	const stateDir = seatChannelStateDir(env);
	const lookup = () => findSeatRecordForPane(stateDir, options.pane, { now, cwd: options.repo });
	return {
		composerState: () => {
			const found = lookup();
			if (found.status !== "FRESH" || found.record.tui !== true) return "unknown";
			return probeComposer({ mode: "tui", hasUI: true, editorText: found.record.editor_text });
		},
		deliver: async input => {
			const found = lookup();
			if (found.status !== "FRESH") return { status: "REFUSED", error: found.reason };
			const outcome = await sendSeatChannelMessage({ stateDir, record: found.record, content: input.prompt,
				pollMs, deadlineMs: timeoutMs, wait: ms => new Promise(resolve => setTimeout(resolve, ms)), now });
			if (outcome.status === "DELIVERED") return { status: "OK", proof_kind: "send-marker-delivered", send_result: outcome };
			if (outcome.status === "REFUSED") return { status: "REFUSED", error: outcome.code, send_result: outcome };
			return { status: outcome.status, proof_kind: "unproven", send_result: outcome };
		},
	};
}

export type SelfdrivePipelineOutcome =
	| { ok: true; result: SelfdrivePassResult }
	| { ok: false; refusal: { code: 2; data: Record<string, unknown>; errors: { code: string; message: string; remediation: string }[]; verification: "PERFORMED" } };

/** One bounded opt-in pass inside `pipeline serve`; off unless `--selfdrive` is set. */
export async function pipelineSelfdrivePass(input: { enabled: boolean; repo: string; seat: string; resultDir: string;
	env: Record<string, string | undefined>; pane?: string; timeoutS?: number; templatePath?: string }): Promise<SelfdrivePipelineOutcome | null> {
	if (!input.enabled) return null;
	const nextResult = await nextStage({ role: "worker", repo: input.repo, agent: input.seat, resultDir: input.resultDir });
	const transport = input.pane === undefined ? undefined : seatChannelTransport({ repo: input.repo, pane: input.pane, env: input.env, timeoutS: input.timeoutS });
	const positiveEnv = (name: string, fallback: number): number => {
		const raw = input.env[name];
		const value = raw === undefined || raw === "" ? Number.NaN : Number(raw);
		return Number.isFinite(value) && value > 0 ? value : fallback;
	};
	try {
		const result = await dispatchSelfdrive({ repo: input.repo, seat: input.seat, resultDir: input.resultDir, nextResult,
			templatePath: input.templatePath,
			composerState: transport?.composerState, deliver: transport?.deliver,
			maxFactAgeMs: positiveEnv("SELFDRIVE_MAX_FACT_AGE_S", 2700) * 1000,
			expectedWindowMinutes: positiveEnv("SELFDRIVE_EXPECTED_WINDOW_MIN", 30),
			stallEscalateMinutes: positiveEnv("SELFDRIVE_STALL_ESCALATE_MIN", 45) });
		if (result.code === 2) return { ok: false, refusal: { code: 2,
			data: { overall: "SELFDRIVE_INPUT_EXPIRED", selfdrive: result }, errors: result.errors, verification: "PERFORMED" } };
		return { ok: true, result };
	} catch (error) {
		if (error instanceof SelfdriveError) return { ok: false, refusal: { code: 2, data: { overall: "REFUSED" },
			errors: [{ code: error.code, message: error.message, remediation: "Fix the selfdrive input or configuration; no prompt was sent." }],
			verification: "PERFORMED" } };
		throw error;
	}
}

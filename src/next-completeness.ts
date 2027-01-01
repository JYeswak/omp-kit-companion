import type { DataSchema } from "./commands.ts";
import { isRow, STAGES, STATIONS, type Fact, type Row } from "./next-stage.ts";
import { FactUnavailable, type StageRead } from "./next-substrate.ts";
import { isRecord } from "./type-guards.ts";
import type * as settlement from "./next-action-settlement.ts";

export type Observation = { status: "KNOWN"; value: unknown; source: string } | { status: "UNKNOWN"; value: null; source: string; reason: string };
export type AdapterName = "issues" | "cycles" | "blocked" | "ready" | "triage" | "git" | "changes" | "acks" | "scratch" | "pulse" | "sitrep";
type Observations = Partial<Record<AdapterName, Observation>>;
export type ProducerProblem = { fact: Fact; source: string; reason: string };

/** Native ready/show responses are strict: a missing/non-boolean has_more, a
 *  partial envelope, or any malformed row is an UNKNOWN source, never an
 *  empty result, a dropped row, or a selected claim. Raw arrays are the
 *  legacy br shape with no terminal marker: they count as exhausted only
 *  below the caller's page cap; filling the cap continues once with limit 0. */
export function nativeReadyRows(text: string, source: string): { rows: Row[]; legacyArray: boolean } {
	let v: unknown;
	try { v = JSON.parse(text); } catch { throw new FactUnavailable("ready", source, "malformed native JSON"); }
	let raw: unknown[];
	let legacyArray = false;
	if (Array.isArray(v)) { raw = v; legacyArray = true; }
	else if (isRecord(v) && Array.isArray(v.issues)) {
		if (typeof v.has_more !== "boolean") throw new FactUnavailable("ready", source, "incomplete native response: has_more must be boolean");
		if (v.has_more) throw new FactUnavailable("ready", source, "partial native response: has_more is true");
		raw = v.issues;
	} else throw new FactUnavailable("ready", source, "unsupported native response shape");
	if (!raw.every(isRow)) throw new FactUnavailable("ready", source, "malformed native row: every row needs id and status");
	return { rows: raw, legacyArray };
}
/** Legacy `br ready` bare arrays have no terminal marker: strictly below the
 *  cap they are qualified exhaustive; a full capped legacy page continues once
 *  through the unbounded brief query. */
export const readyList = (limit: number, source = "br ready") => (text: string): Row[] => {
	const parsed = nativeReadyRows(text, source);
	if (parsed.legacyArray && parsed.rows.length >= limit)
		throw Error(`partial native ready response: legacy array hit ${limit} rows; bounded continuation required before concluding readiness`);
	return parsed.rows;
};
/** Proof for a legacy continuation read: complete only when the follow-up
 *  asked for a finite limit and delivered fewer, or (unlimited) delivered more
 *  than the capped first page; error or a still-capped count stays partial. */
export function readyContinuationProof(requested: number, delivered: number | null, error: string | null, firstLimit: number): { complete: boolean; reason: string } {
	if (error !== null || delivered === null) return { complete: false, reason: `read error: ${error ?? "no row count"}` };
	if (requested > 0) return delivered < requested
		? { complete: true, reason: `delivered ${delivered} < requested ${requested}` }
		: { complete: false, reason: `delivered ${delivered}, still at requested limit ${requested}` };
	return delivered > firstLimit
		? { complete: true, reason: `unlimited continuation grew to ${delivered}, beyond first page ${firstLimit}` }
		: { complete: false, reason: `unlimited continuation stayed at ${delivered} rows, not beyond first page ${firstLimit}` };
}
export async function readyWithContinuation(
	read: (args: string[], parse: (text: string) => Row[]) => Promise<Observation>,
	args: string[],
	limit: number,
): Promise<Observation> {
	const first = await read([...args, "--limit", String(limit)], readyList(limit));
	if (first.status === "KNOWN" || !(first.reason ?? "").includes(`legacy array hit ${limit} rows`)) return first;
	const continued = await read([...args, "--limit", "0"], (text) => {
		const parsed = nativeReadyRows(text, "br ready");
		const proof = readyContinuationProof(0, parsed.rows.length, null, limit);
		// A scoped ready query can legitimately have exactly `limit` matching rows:
		// the unlimited continuation then returns the same full page. Accept that
		// scoped full page; the unfiltered fallbackClaim continuation below stays
		// strict (delivered must grow beyond `limit`) so a capped producer still
		// ends UNKNOWN rather than claiming or drafting from a partial inventory.
		const scopedFullPage = parsed.legacyArray && parsed.rows.length === limit;
		if (!proof.complete && !scopedFullPage) throw Error(`partial native ready response: continuation ${proof.reason}`);
		return parsed.rows;
	});
	return continued.status === "KNOWN"
		? { ...continued, source: `${continued.source} (bounded continuation after legacy capped page)` }
		: { ...continued, reason: `partial native ready response: continuation read failed: ${continued.reason}` };
}

const actionSchema = { type: "object", required: ["station", "why", "commands", "completion", "required_facts", "live_box"], properties: {
	station: { enum: [...STATIONS, "sweep"] },
	why: { type: "string" }, commands: { type: "array", minItems: 1, items: { type: "string" } },
	completion: { type: "string" }, required_facts: { type: "array", items: { type: "string" } },
	live_box: { type: ["number", "null"] }, bead: { type: "string" },
} };
export const NEXT_DATA_SCHEMA: DataSchema = { type: "object", required: ["role", "repo", "seat", "stage", "stage_fact", "settlement", "plan_origin", "plan_path", "plan_sha256", "plan_section", "adoption", "mission_scope", "land_route", "live_boxes", "waiting", "worker_action_valid", "required_facts", "input_freshness", "facts_digest", "fact_values", "next_action", "actions", "facts", "adapters", "applicable_skills"], properties: {
	overall: false,
	role: { enum: ["worker", "director"] }, repo: { type: "string" }, seat: { type: ["string", "null"] },
	stage: { enum: STAGES }, stage_fact: { type: "object" },
	settlement: { anyOf: [{ type: "object", required: ["kind"], properties: { kind: { enum: ["claim", "waitHeld", "listen", "unknown", "exhausted", "ownerStop"] } } }, { type: "null" }] },
	plan_origin: { enum: ["new", "adopted", null] },
	plan_path: { type: ["string", "null"] }, plan_sha256: { type: ["string", "null"] }, plan_section: { type: ["string", "null"] },
	adoption: { type: ["object", "null"] }, mission_scope: { type: ["object", "null"] }, land_route: { type: ["object", "null"] },
	live_boxes: { type: "array", items: { type: "object" } }, waiting: { enum: ["WAITING:device", "WAITING:simulator", "WAITING:owner", null] },
	worker_action_valid: { type: ["boolean", "null"] }, required_facts: { type: "array", items: { type: "string" } },
	input_freshness: { type: "object" }, facts_digest: { type: "string" }, fact_values: { type: "object" },
	next_action: { anyOf: [actionSchema, { type: "null" }] },
	actions: { type: "array", maxItems: 1, items: actionSchema }, facts: { type: "object", description: "Observation summaries (count, up to ten ids, ids_omitted, source); --full-facts returns complete observation values" },
	applicable_skills: { type: "array", items: { type: "object", required: ["skill", "station", "mandatory", "trigger", "why"], properties: {
		skill: { type: "string" }, station: { type: "string" }, mandatory: { type: "boolean" }, trigger: { type: "string" }, why: { type: "string" },
	} } },
	adapters: { type: "array", items: { type: "object", required: ["name", "status", "source"], properties: {
		name: { type: "string" }, status: { enum: ["KNOWN", "UNKNOWN"] }, source: { type: "string" }, reason: { type: "string" },
	} } },
} };
export const NEXT_UNAVAILABLE_DATA_SCHEMA: DataSchema = { type: "object", required: ["overall", "stage", "stage_fact", "next_action", "facts", "adapters"], properties: {
	actions: false,
	overall: { enum: ["UNKNOWN"] }, stage: { enum: ["UNKNOWN"] }, stage_fact: { type: "object" }, next_action: { type: "null" },
	facts: { type: "object" }, adapters: { type: "array", items: { type: "object", required: ["name", "status", "source"], properties: {
		name: { type: "string" }, status: { enum: ["KNOWN", "UNKNOWN"] }, source: { type: "string" }, reason: { type: "string" },
	} } },
} };
export const NEXT_RESULT_DATA_SCHEMA: DataSchema = { type: "object", required: [], properties: {},
	allOf: [{ oneOf: [NEXT_DATA_SCHEMA, NEXT_UNAVAILABLE_DATA_SCHEMA] }] };

/** Incomplete or truncated decision producers must stop the read, never become actions:[]. */
export function incompleteProducers(read: StageRead, facts: Observations, settlementDecision: settlement.Decision | null): ProducerProblem[] {
	const problems: ProducerProblem[] = [];
	const seen = new Set<string>();
	const add = (fact: Fact, source: string, reason: string) => {
		const key = `${fact}\0${source}\0${reason}`;
		if (seen.has(key)) return;
		seen.add(key);
		problems.push({ fact, source, reason });
	};
	for (const [name, observation] of Object.entries(read.observations)) {
		if (observation?.status !== "UNKNOWN" || name === "seat" || name === "kickoff") continue;
		add(name as Fact, observation.source, String(observation.value ?? "unknown"));
	}
	const fatalAdapters: Partial<Record<AdapterName, Fact>> = { issues: "tracker", ready: "ready", cycles: "tracker", blocked: "tracker", git: "git" };
	for (const [name, fact] of Object.entries(fatalAdapters) as [AdapterName, Fact][]) {
		const observation = facts[name];
		if (observation?.status === "UNKNOWN") add(fact, observation.source, observation.reason);
	}
	const triage = facts.triage;
	if (triage?.status === "UNKNOWN") add("tracker", triage.source, triage.reason);
	if (settlementDecision?.kind === "unknown") {
		const fact: Fact = read.observations.tracker ? "tracker" : read.observations.plan ? "plan" : "repo";
		add(fact, "Board settlement", settlementDecision.reason);
	}
	return problems;
}

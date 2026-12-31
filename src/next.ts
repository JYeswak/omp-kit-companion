import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { run } from "./kitlib/run.ts";
import { resolveRealBr } from "./kitlib/readonly-br.ts";
import type { DataSchema } from "./commands.ts";
import { parseSkillStations, skillStationReport, type ApplicableSkill } from "./skill-stations.ts";
import { stableJson } from "./planning-end-state.ts";
import { sameSeatIdentity } from "./planning-convert.ts";
import { isRecord } from "./type-guards.ts";
import { parseDeclaredPaths } from "./bead-pipeline.ts";
import { action, detectNextStage, isRow, planningAction, quote, scopeSummary, sha256, shell, STAGES, STATIONS,
	type Action as StageAction, type Fact, type LandRoute, type Row, type Scope, type Stage, type StageDecision, type StageFact, type Station as StageStation } from "./next-stage.ts";
import { FactUnavailable, note, readCommand, readStage, type NextRuntime, type StageRead } from "./next-substrate.ts";
import { readLiveBoxes, type LiveBoxFact, type Waiting } from "./next-live.ts";
import { realReviewWakeDeps, reviewFirstAction, sweepReviewWakes } from "./review-wake.ts";
import * as settlement from "./next-action-settlement.ts";
import { acceptance, hasLabel, replayable } from "./next-action-settlement.ts";
export { classify, classifyComplete, claimLease, applyScan, bestEligible, bestWait, hasHeld, prunedHeld, eligibleIn, heldIn, firstWaitIn, leaseFor, pickBest, listenReason, classifyNoEligible } from "./next-action-settlement.ts";
export type { Decision as SettlementDecision, Scope as SettlementScope, Cursor as SettlementCursor, Lease as SettlementLease, WaitKey as SettlementWaitKey, WorkItem as SettlementWorkItem, Evidence as SettlementEvidence, PendingEvent as SettlementPendingEvent, ScoreState as SettlementScoreState } from "./next-action-settlement.ts";
export type Station = StageStation | "sweep";
export type Action = Omit<StageAction, "station" | "commands"> & { station: Station; commands: [string, ...string[]] };
export type Observation = { status: "KNOWN"; value: unknown; source: string } | { status: "UNKNOWN"; value: null; source: string; reason: string };
export type AdapterName = "issues" | "cycles" | "blocked" | "ready" | "triage" | "git" | "changes" | "acks" | "scratch" | "pulse" | "sitrep";
export type NextOptions = { role: string; repo?: string; agent?: string; fullFacts?: boolean; kitVersion?: string; resultDir?: string };
export type Context = { repo: string; agent: string | null };
export type Adapter = (context: Context) => Promise<Observation>;
export type BoardAdapter = (context: Context) => Promise<Observation>;
export type Adapters = Record<AdapterName, Adapter> & { board?: BoardAdapter };
const unknown = (source: string, reason: string): Observation => ({ status: "UNKNOWN", value: null, source, reason });
export const isolationMode = (env: NodeJS.ProcessEnv = process.env): "ovnfs" | "shared" => env.OMP_KIT_ISOLATION === "shared" ? "shared" : "ovnfs";
function sweepAction(required: Fact[]): Action {
	const isolation = isolationMode() === "shared" ? ["omp-kit reservations --json", "omp-kit drain stale-claims --project . --json"] : ["omp-kit checkouts plan --json"];
	const commands: [string, ...string[]] = ["omp-kit doctor --scope work --json", ...isolation, "omp-kit planning score --repo . --json", "omp-kit doctor --scope dicklesworthstone --json", "omp-kit tools update ovnfs --plan --json", "omp-kit doctor --scope isolation --json"];
	return { station: "sweep", why: "queue dry: sweep for janitorial work; no ready work in the queue", commands, completion: "Run the read-only reality and janitor checks; file any drift as a bead.", required_facts: [...required, "ready"], live_box: null };
}
const records = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isRecord);
const brFlags = ["--no-auto-import", "--no-auto-flush", "--json"];
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const BEAD = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const MAX_SCOPED_IDS = 50;
const MAX_SHOW_IDS = 5;
const MAX_SKIP_WARNINGS = 25;
const MAX_INVENTORY_PAGES = 4;
const MAX_FRESH_READY = 50;
/** All subprocesses are bounded, noninteractive, captured and read-only. */
export function command(tool: string, args: (c: Context) => string[], parse: (text: string) => unknown = JSON.parse,
	runtime: { which: (tool: string) => string | null; run: typeof run } = { which: tool => Bun.which(tool), run }): Adapter {
	return async c => {
		const argv = [tool, ...args(c)];
		const source = argv.map(quote).join(" ");
		if (!runtime.which(tool)) return unknown(source, `${tool} absent`);
		try {
			const result = await runtime.run(argv, { cwd: c.repo, deadline_s: 10, grace_s: 0.2, max_output_bytes: 16 * 1024 * 1024 });
			if (result.timed_out) return unknown(source, "timeout after 10 s");
			if (result.truncated) return unknown(source, "output truncated");
			if (result.rc !== 0) return unknown(source, `exit ${result.rc}: ${new TextDecoder().decode(result.stderr).trim()}`);
			try { return { status: "KNOWN", value: parse(new TextDecoder().decode(result.stdout)), source }; }
			catch (error) {
				const message = error instanceof Error ? error.message : "";
				return unknown(source, message.startsWith("partial ") || message.startsWith("incomplete ") || message.startsWith("malformed native") || message.startsWith("unsupported native")
					? message : "malformed JSON or unsupported output shape");
			}
		} catch (error) { return unknown(source, String(error)); }
	};
}
const list = (text: string) => {
	const v: unknown = JSON.parse(text);
	if (records(v)) return v;
	if (isRecord(v) && records(v.issues) && v.has_more !== true) return v.issues;
	if (isRecord(v) && records(v.cycles)) return v.cycles;
	throw Error("unsupported or incomplete list");
};
/** Paged inventory: `has_more` is the explicit terminal marker. true is a
 *  continuation (caller pages), false is exhausted; missing/non-boolean
 *  has_more or any malformed row is an invalid/UNKNOWN response. */
export const pagedList = (text: string): { rows: Row[]; hasMore: boolean } => {
	const v: unknown = JSON.parse(text);
	if (!isRecord(v) || !Array.isArray(v.issues) || typeof v.has_more !== "boolean")
		throw Error("unsupported or incomplete paged list: expected issues array and boolean has_more");
	if (!v.issues.every(isRow)) throw Error("malformed native row in paged list: every row needs id and status");
	return { rows: v.issues, hasMore: v.has_more };
};
/** Native ready/show responses are strict: a missing/non-boolean has_more, a
 *  partial envelope, or any malformed row is an UNKNOWN source, never an
 *  empty result, a dropped row, or a selected claim. Raw arrays are the
 *  legacy br shape with no terminal marker: they count as exhausted only
 *  below the caller's page cap; filling the cap stays a continuation that
 *  the caller must refuse as UNKNOWN. */
function nativeReadyRows(text: string, source: string): { rows: Row[]; legacyArray: boolean } {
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
async function planScopeLabels(repo: string): Promise<string[]> {
	try {
		const config = Bun.TOML.parse(new TextDecoder().decode(
			await Bun.file(join(repo, ".omp", "plan.toml")).bytes()));
		if (isRecord(config) && isRecord(config.plan)) {
			const missions = Array.isArray(config.plan.missions) ? config.plan.missions.filter((m): m is string => typeof m === "string") : [];
			const scopeLabels = Array.isArray(config.plan.scope_labels) ? config.plan.scope_labels.filter((m): m is string => typeof m === "string") : [];
			return [...new Set([...missions.map(m => `mission:${m}`), ...scopeLabels])];
		}
	} catch { /* no readable plan: bounded ready inventory below */ }
	return [];
}
/** Legacy `br ready` bare arrays have no terminal marker: strictly below the
 *  cap they are qualified exhaustive; a full capped legacy page is a
 *  continuation and raises a partial/UNKNOWN parse error. */
const readyList = (limit: number, source = "br ready") => (text: string): Row[] => {
	const parsed = nativeReadyRows(text, source);
	if (parsed.legacyArray && parsed.rows.length >= limit)
		throw Error(`partial native ready response: legacy array hit ${limit} rows; bounded continuation required before concluding readiness`);
	return parsed.rows;
};

/** Worktree/index changes plus unpushed commits; all four git reads share command()'s bounds. */
export function changeSetAdapter(): Adapter {
	return async context => {
		const reads = await Promise.all(["HEAD", "origin/main...HEAD"].flatMap(base => [
			command("git", () => ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", base], text => text.split("\0").filter(Boolean))(context),
			command("git", () => ["diff", "--no-ext-diff", "--no-textconv", "--unified=1000000", base], text => text)(context),
		]));
		const source = reads.map(read => read.source).join("; ");
		const failed = reads.find(read => read.status === "UNKNOWN");
		if (failed?.status === "UNKNOWN") return unknown(source, `change set incomplete: ${failed.reason}`);
		const paths = [...new Set(reads.filter((_, i) => i % 2 === 0).flatMap(read => read.value as string[]))];
		const diffText = reads.filter((_, i) => i % 2 === 1).map(read => read.value as string).join("\n");
		return { status: "KNOWN", value: { paths, diffText }, source };
	};
}
function nativeBr() {
	const found = resolveRealBr(process.env.PATH);
	if (!found.ok) throw Error(found.reason);
	return found.path;
}
export function realNextAdapters(): Adapters {
	const br = (args: string[], parse: (text: string) => unknown = list): Adapter => c => {
		const db = join(c.repo, ".beads", "beads.db");
		if (!statSync(db, { throwIfNoEntry: false })?.isFile()) return Promise.resolve(unknown(db, "repository tracker missing or unreadable"));
		return command(nativeBr(), () => [...args, "--db", db, ...brFlags], parse)(c);
	};
	// Bounded scoped inventory: `br list` filtered server-side by the plan's
	// mission/scope labels (probed: `--label-any` ORs, `--all` includes
	// closed, `--limit` bounds rows and `has_more` marks truncation), so a
	// large tracker never dumps its full history into the output cap.
	// Replaces the old `list --all --limit 0` (22,047,317 bytes on the live
	// tracker, over the 16 MiB cap) and the ready-only `issues` (which lost
	// the closed/in_progress/blocked rows stage detection needs). The
	// label set comes from `.omp/plan.toml` at runtime; a repo with no
	// readable plan keeps the bounded ready inventory, never an unbounded
	// dump.
	const scopedIssues: Adapter = async c => {
		const labels = await planScopeLabels(c.repo);
		if (labels.length) {
			// Paged, producer-filtered inventory: `--all --label-any` scopes
			// server-side, and pagination walks `--offset` pages so a
			// truncated page is never mistaken for complete. Bounded by
			// MAX_INVENTORY_PAGES; a page budget that is still exhausted
			// returns UNKNOWN rather than a partial inventory.
			const args = ["list", "--all", ...labels.flatMap(label => ["--label-any", label]),
				"--limit", String(MAX_SCOPED_IDS), "--sort", "priority"];
			const db = join(c.repo, ".beads", "beads.db");
			if (!statSync(db, { throwIfNoEntry: false })?.isFile())
				return unknown(db, "repository tracker missing or unreadable");
			try {
				const rows: Record<string, unknown>[] = [];
				for (let page = 0; page < MAX_INVENTORY_PAGES; page++) {
					const text = await readCommand({ run, now: Date.now }, c.repo,
						[nativeBr(), ...args, "--offset", String(page * MAX_SCOPED_IDS), "--db", db, ...brFlags]);
					const parsed = pagedList(text);
					rows.push(...parsed.rows);
					if (!parsed.hasMore) return { status: "KNOWN", value: rows, source: `${args.join(" ")} --db ${db} (paged, ${page + 1} page(s), exhausted)` };
				}
				return unknown(`${args.join(" ")} --db ${db}`, `incomplete inventory: ${MAX_INVENTORY_PAGES} pages (${rows.length} rows) still has_more; bounded continuation required before stage detection`);
			} catch (error) { return unknown(`${args.join(" ")} --db ${db}`, String(error)); }
		}
		return br(["ready", "--limit", String(MAX_SCOPED_IDS)], readyList(MAX_SCOPED_IDS))(c);
	};
	const unsafeScript = (name: string): Adapter => async () => {
		const path = join(homedir(), "Developer", "omp-kit", "scripts", name);
		return unknown(path, existsSync(path) ? "producer writes scratch/cache/history; no read-only mode, not executed" : "optional fleet script absent");
	};
	const inventoryIds = (value: unknown): string[] | null => {
		if (!records(value)) return null;
		if (!value.every(row => typeof row.id === "string")) return null;
		return [...new Set(value.map(row => String(row.id)))].filter(id => BEAD.test(id)).slice(0, MAX_SCOPED_IDS);
	};
	// One `br show` per small chunk: a 50-id show exceeds the 10 s call deadline
	// on large trackers (measured live), so chunked detail keeps every call bounded.
	const showChunked = (ids: string[], from: string): Adapter => async c => {
		const rows: Record<string, unknown>[] = [];
		for (let at = 0; at < ids.length; at += MAX_SHOW_IDS) {
			const chunk = await br(["show", ...ids.slice(at, at + MAX_SHOW_IDS)])(c);
			if (chunk.status === "UNKNOWN") return chunk;
			if (!records(chunk.value)) return unknown(chunk.source, `malformed native detail rows for ${from}`);
			rows.push(...chunk.value);
		}
		return { status: "KNOWN", value: rows, source: `${from} (${ids.length} ids in ${Math.ceil(ids.length / MAX_SHOW_IDS)} bounded shows)` };
	};
	return {
		board: settlement.realBoardAdapter() as BoardAdapter,
		// Bounded scoped reads: the inventory is filtered server-side by the
		// plan's mission/scope labels, never a full `list --all --limit 0`
		// dump. Never more than one tracker call per inventory adapter.
		issues: scopedIssues,
		ready: async c => {
			const labels = await planScopeLabels(c.repo);
			return br(["ready", "--brief", ...labels.flatMap(label => ["--label-any", label]),
				"--limit", String(MAX_SCOPED_IDS)], readyList(MAX_SCOPED_IDS))(c);
		},
		cycles: br(["dep", "cycles", "--blocking-only"]),
		blocked: async c => {
			const inventory = await br(["list", "--status", "blocked", "--limit", String(MAX_SCOPED_IDS)])(c);
			if (inventory.status === "UNKNOWN") return inventory;
			const ids = inventoryIds(inventory.value);
			if (!ids) return unknown(inventory.source, "malformed blocked inventory IDs");
			if (!ids.length) return inventory;
			return showChunked(ids, inventory.source)(c);
		},
		triage: command("bv", () => ["--robot-triage", "--db", ".beads/issues.jsonl"]),
		git: async context => {
			const gitRef = (ref: string) => command("git", () => ["rev-parse", "--verify", `${ref}^{commit}`], text => {
				const sha = text.trim(); if (!SHA.test(sha)) throw Error("not a commit"); return sha;
			})(context);
			const [head, parent] = await Promise.all([gitRef("HEAD"), gitRef("origin/main")]);
			return head.status === "UNKNOWN" ? head : { status: "KNOWN", source: `${head.source}; ${parent.source}`, value: { head: head.value, parent: parent.value } };
		},
		changes: changeSetAdapter(),
		acks: async () => unknown("am acks pending", "retired adapter; not executed"),
		scratch: async () => unknown("omp-kit scratch plan", "not scanned by the read-only next-action detector"),
		pulse: unsafeScript("fleet-pulse.sh"), sitrep: unsafeScript("sitrep.sh"),
	};
}

const actionSchema = { type: "object", required: ["station", "why", "commands", "completion", "required_facts", "live_box"], properties: {
	station: { enum: [...STATIONS, "sweep"] },
	why: { type: "string" }, commands: { type: "array", minItems: 1, items: { type: "string" } },
	completion: { type: "string" }, required_facts: { type: "array", items: { type: "string" } },
	live_box: { type: ["number", "null"] }, bead: { type: "string" },
} };
export const NEXT_DATA_SCHEMA: DataSchema = { type: "object", required: ["role", "repo", "seat", "stage", "stage_fact", "settlement", "plan_origin", "plan_path", "plan_sha256", "plan_section", "adoption", "mission_scope", "land_route", "live_boxes", "waiting", "worker_action_valid", "required_facts", "input_freshness", "facts_digest", "fact_values", "next_action", "actions", "facts", "adapters", "applicable_skills"], properties: {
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

/** Keep the decision context, not the tracker or patch bodies. Full observations remain opt-in. */
function summarizeFact(fact: Observation): Observation {
	if (fact.status === "UNKNOWN") return { ...fact, source: fact.source.slice(0, 1024), reason: fact.reason.slice(0, 1024) };
	const value = fact.value;
	const rows = Array.isArray(value) ? value
		: isRecord(value) && Array.isArray(value.paths) ? value.paths
		: isRecord(value) && isRecord(value.data) && Array.isArray(value.data.sessions) ? value.data.sessions
		: isRecord(value) && isRecord(value.triage) && Array.isArray(value.triage.recommendations) ? value.triage.recommendations
		: null;
	const ids: string[] = [];
	let idCount = 0;
	for (const row of rows ?? []) {
		const id = typeof row === "string" ? row : isRecord(row) && typeof row.id === "string" ? row.id : null;
		if (id !== null) {
			idCount++;
			if (ids.length < 10) ids.push(id.slice(0, 256));
		}
	}
	return { status: "KNOWN", source: fact.source.slice(0, 1024),
		value: { count: rows?.length ?? (isRecord(value) ? Object.keys(value).length : null), ids, ids_omitted: idCount - ids.length } };
}
type GitReadback = { head: string; parent: string | null };
type Pick = { row: Row; station: "plan-build" | "dag-repair" | "finish" | "grade" | "rework" | "claim" | "research"; why: string; cycle?: true };
type Observations = Partial<Record<AdapterName, Observation>>;

export type NextData = {
	role: string; repo: string; seat: string | null; stage: Stage; stage_fact: StageFact;
	settlement: settlement.Decision | null;
	plan_origin: "new" | "adopted" | null; plan_path: string | null; plan_sha256: string | null; plan_section: string | null;
	adoption: StageRead["adoption"]; mission_scope: Scope | null; land_route: LandRoute | null;
	live_boxes: LiveBoxFact[]; waiting: Waiting | null; worker_action_valid: boolean | null;
	required_facts: Fact[]; input_freshness: StageRead["observations"];
	facts_digest: string; fact_values: Record<string, unknown>; next_action: Action | null; actions: Action[];
	facts: Observations; adapters: { name: string; status: Observation["status"]; source: string; reason?: string }[];
	applicable_skills: ApplicableSkill[];
};
export type NextResult = { code: 0; data: NextData; commands: string[]; verification: "UNVERIFIED"; warnings: string[] }
	| { code: 2; data: Partial<NextData> & { overall: "NOT_RUN" }; commands: string[]; verification: "NOT_RUN"; errors: { code: string; message: string; remediation: string }[] };

const seatMatches = (value: unknown, seat: string) => typeof value === "string" && sameSeatIdentity(value, seat);
function fingerprint(row: Row) {
	return { id: row.id, status: row.status, assignee: row.assignee ?? null, created_by: row.created_by ?? null,
		owner: row.owner ?? null, priority: row.priority ?? null, external_ref: row.external_ref ?? null,
		labels: Array.isArray(row.labels) ? [...row.labels].sort() : [], acceptance_sha256: sha256(acceptance(row)),
		paths: parseDeclaredPaths(typeof row.description === "string" ? row.description : "", row.labels).sort() };
}

function eligibleRows(read: StageRead): Row[] {
	// Admitted scope only; replayability is a claimability reason handled by
	// splitClaimable so skipped rows can name it instead of vanishing silently.
	return read.input.rows.filter(row => read.admittedIds.has(row.id) && BEAD.test(row.id))
		.sort((a, b) => Number(a.priority ?? 4) - Number(b.priority ?? 4) || a.id.localeCompare(b.id, "en"));
}

export type SkipReason = { id: string; reason: string };
const GATE_LABELS = ["human-gate", "owner-decision", "kind:process"];
function skipReason(row: Row): string | null {
	if (row.assignee !== null && row.assignee !== undefined && String(row.assignee).length > 0) return `assigned to ${row.assignee}; owned work is never taken`;
	if (row.status === "rework" || hasLabel(row, "rework")) return "in rework; the owning seat must apply the requested rework first";
	if (!acceptance(row).trim() || !replayable(row)) return "missing or unreplayable acceptance criteria";
	const gate = GATE_LABELS.find(label => hasLabel(row, label));
	if (gate) return `label ${gate} needs an owner/human decision, not a worker claim`;
	if (!["open", "ready"].includes(row.status)) return `status ${row.status} is not claimable`;
	return null;
}
/** Partition admitted rows into one claimable set plus a printed reason per skipped row. */
export function splitClaimable(rows: Row[]): { claimable: Row[]; skipped: SkipReason[] } {
	const claimable: Row[] = [];
	const skipped: SkipReason[] = [];
	for (const row of rows) {
		const reason = skipReason(row);
		if (reason === null) claimable.push(row);
		else skipped.push({ id: row.id, reason });
	}
	return { claimable, skipped };
}

function readyRows(fact: Observation): Set<string> {
	if (fact.status === "UNKNOWN") throw new FactUnavailable("ready", fact.source, fact.reason);
	if (!records(fact.value) || fact.value.some(row => typeof row.id !== "string")) throw new FactUnavailable("ready", fact.source, "malformed native ready rows");
	return new Set(fact.value.map(row => String(row.id)));
}

async function chooseBead(read: StageRead, stage: StageDecision, seat: string, observe: (name: AdapterName) => Promise<Observation>): Promise<{ pick: Pick | null; skipped: SkipReason[] }> {
	const rows = eligibleRows(read);
	const pick = (row: Row, station: Pick["station"], why: string): Pick => ({ row, station, why: `${why} ${row.id}` });
	const { claimable, skipped } = splitClaimable(rows);
	const done = (value: Pick | null): { pick: Pick | null; skipped: SkipReason[] } => ({ pick: value, skipped });
	if (stage.stage === "beads graded and admitted") {
		if (!claimable.length) return done(null);
		const ready = readyRows(await observe("ready"));
		const row = claimable.find(row => ready.has(row.id));
		return done(row ? pick(row, "plan-build", "Start the top admitted, ready bead") : null);
	}
	if (stage.stage !== "building") return done(null);
	const [cycles, blocked] = await Promise.all([observe("cycles"), observe("blocked")]);
	const ids = new Set(rows.map(row => row.id));
	const cycle = records(cycles.value) ? cycles.value.find(row => Array.isArray(row.path) && row.path.length > 0 && row.path.every(id => typeof id === "string" && ids.has(id))) : undefined;
	const hit = rows.find(row => Array.isArray(cycle?.path) && cycle.path.includes(row.id));
	if (hit) return done({ ...pick(hit, "dag-repair", "Repair the in-scope dependency cycle containing"), cycle: true });
	const noFix = records(blocked.value) ? blocked.value.find(row => typeof row.id === "string" && ids.has(row.id) && records(row.dependencies)
		&& !row.dependencies.some(dep => dep.dependency_type === "blocks" && dep.status !== "closed" && dep.status !== "tombstone")) : undefined;
	const orphan = rows.find(row => row.id === noFix?.id && row.status === "blocked");
	if (orphan) return done(pick(orphan, "dag-repair", "Repair the explicit blocker without an open fix on"));
	const held = rows.find(row => row.status === "in_progress" && seatMatches(row.assignee, seat));
	if (held) return done(pick(held, "finish", "Finish or release the held bead"));
	const review = rows.find(row => row.status === "in_review" && typeof row.assignee === "string" && row.assignee.length > 0
		&& !seatMatches(row.assignee, seat) && !seatMatches(row.owner, seat) && !seatMatches(row.created_by, seat));
	if (review) return done(pick(review, "grade", "Review another seat’s bead"));
	const rework = rows.find(row => seatMatches(row.assignee, seat) && (row.status === "rework" || hasLabel(row, "rework")));
	if (rework) return done(pick(rework, "rework", "Apply the requested rework on"));
	const open = claimable;
	if (open.length) {
		const nativeReady = readyRows(await observe("ready"));
		const triage = (await observe("triage")).value;
		const ranked = isRecord(triage) && isRecord(triage.triage) ? [triage.triage.recommendations, triage.triage.quick_wins].flatMap(items => records(items) ? items : []) : [];
		const byId = new Map(open.filter(row => nativeReady.has(row.id)).map(row => [row.id, row]));
		for (const candidate of ranked) {
			const row = typeof candidate.id === "string" ? byId.get(candidate.id) : undefined;
			if (row) return done(pick(row, "claim", "Inspect the top eligible native-ready pick before claiming"));
		}
		const first = byId.values().next().value;
		if (first) return done(pick(first, "claim", "Inspect the top scoped native-ready bead before claiming"));
	}
	const pending = rows.find(row => row.status === "blocked");
	return done(pending ? pick(pending, "research", "Investigate the current blocker on") : null);
}

function readGit(fact: Observation): GitReadback {
	if (fact.status === "UNKNOWN") throw new FactUnavailable("git", fact.source, fact.reason);
	const value = fact.value;
	if (!isRecord(value) || typeof value.head !== "string" || !SHA.test(value.head)) throw new FactUnavailable("git", fact.source, "HEAD is not an observed commit");
	return { head: value.head, parent: typeof value.parent === "string" && SHA.test(value.parent) ? value.parent : null };
}

async function validateBead(pick: Pick, read: StageRead, stage: StageDecision, at: string, seat: string,
	runtime: NextRuntime, observe: (name: AdapterName, refresh?: boolean) => Promise<Observation>, br: () => string): Promise<{ candidate: Action; live: LiveBoxFact[]; waiting: Waiting | null }> {
	const repo = read.input.repo, route = read.input.plan?.land;
	const id = pick.row.id;
	const inspect = ["br", "show", id, "--db", join(repo, ".beads", "beads.db"), ...brFlags];
	const required: Fact[] = [...stage.required, "seat", "git", "bead_readback", ...(pick.station === "claim" || pick.station === "plan-build" ? ["ready" as const] : [])];
	let fact: Fact = "land_route", source = ".omp/plan.toml [land]";
	try {
		if (!route || (route.ci_mode === "none" && !route.decision_id)) throw Error("the selected action has no bound land route and decision");
		fact = "git"; source = "git rev-parse --verify HEAD";
		const git = readGit(await observe("git"));
		fact = "bead_readback"; source = `br show ${id}`;
		const reported = list(await readCommand(runtime, repo, [br(), ...inspect.slice(1)]));
		const current = reported.find(row => row.id === id);
		if (!isRow(current) || reported.length !== 1 || stableJson(fingerprint(pick.row)) !== stableJson(fingerprint(current))) throw Error("action_invalid: native bead readback changed the selected row");
		if (pick.station === "dag-repair") {
			if (pick.cycle) {
				const cycles = (await observe("cycles", true)).value;
				const ids = new Set(eligibleRows(read).map(row => row.id));
				if (!records(cycles) || !cycles.some(cycle => Array.isArray(cycle.path) && cycle.path.includes(id)
					&& cycle.path.every(member => typeof member === "string" && ids.has(member)))) throw Error("action_invalid: the scoped cycle is no longer present");
			} else if (!records(current.dependencies) || current.dependencies.some(dep => dep.dependency_type === "blocks" && dep.status !== "closed" && dep.status !== "tombstone")) {
				throw Error("action_invalid: blockers differ from the native snapshot");
			}
		}
		note(read, at, fact, source, fingerprint(current));
		if (required.includes("ready")) {
			fact = "ready"; source = "br ready --json";
			if (!readyRows(await observe("ready", true)).has(id)) throw Error("action_invalid: bead is no longer native-ready");
			note(read, at, fact, source, id);
		}
		fact = "live_boxes"; source = `[live] acceptance on ${id}`;
		const live = stage.stage === "building" ? await readLiveBoxes(runtime, repo, current) : [];
		if (live.length) required.push("live_boxes");
		const waiting = live.find(box => box.waiting !== null)?.waiting ?? (hasLabel(current, "owner-decision") && !live.length ? "WAITING:owner" : null);
		note(read, at, fact, source, live);
		fact = "git"; source = "git rev-parse --verify HEAD";
		if (stableJson(git) !== stableJson(readGit(await observe("git", true)))) throw Error("action_invalid: Git refs changed during readback");
		note(read, at, fact, source, git);
		let command = shell(inspect), why = pick.why;
		if (pick.station === "plan-build" && route.ci_mode === "github") {
			if (!git.parent) throw Error("origin/main does not name a commit");
			const paths = parseDeclaredPaths(typeof current.description === "string" ? current.description : "", current.labels);
			if (paths.length) command = shell(["omp-kit", "pipeline", "run", "--bead", id, "--repo", repo, "--parent", git.parent,
				...paths.flatMap(path => ["--paths", path]), "--result-dir", read.resultDir, "--actor", seat, "--json"]);
			else why += "; first record exact declared paths on the bead.";
		}
		if (route.ci_mode === "none" && pick.station === "plan-build") why += `. Conveyor unavailable. For the eventual handoff, use ${route.decision_path}: after non-author exact-diff review, run omp-kit land --exact-parent <reviewed-sha> --allow-absent-pr-ci ${route.decision_id} --apply --yes, then omp-kit verify ${id} --export <landed-sha>.`;
		const candidate = action(pick.station, why, command, `The next required state or evidence on ${id} is recorded in the native tracker.`, required, id);
		candidate.live_box = live[0]?.item ?? null;
		return { candidate, live, waiting };
	} catch (error) {
		throw error instanceof FactUnavailable ? error : new FactUnavailable(fact, source, error);
	}
}
const scopeFallbackNotice = (missions: readonly string[]) =>
	`mission scope '${missions.join(",")}' matches 0 beads; showing all ready work`;

/**
 * 7583 fallback: a mission scope that matches zero beads (open or closed)
 * falls back to every eligible ready bead in the project. The producer
 * query is bounded and pre-filtered server-side (unassigned, gate labels
 * excluded, at most MAX_SCOPED_IDS rows), never a full-tracker dump, and
 * the winner is settled by one bounded `br show` plus a fresh `br ready`
 * re-read: `worker_action_valid` is only set when that re-read still
 * contains the winner, and the emitted command is the native claim
 * witness (`br update <id> --claim --actor <seat> --if-unchanged <updated_at>`),
 * not a read-only inspection or read-then-assignment surrogate.
 */
type FallbackClaim = { row: Row | null; skipped: SkipReason[]; witness: string | null; source: string; empty: boolean; rejected: number };
async function fallbackClaim(read: StageRead, io: NextRuntime, seat: string,
	observe: (name: AdapterName) => Promise<Observation>): Promise<FallbackClaim | null> {
	const repo = read.input.repo;
	const db = join(repo, ".beads", "beads.db");
	if (!statSync(db, { throwIfNoEntry: false })?.isFile()) return null;
	let brPath: string;
	try { brPath = nativeBr(); } catch (error) { throw new FactUnavailable("ready", "br", error); }
	// Producer query: unassigned only, gate/rework labels excluded
	// server-side, capped at MAX_SCOPED_IDS. `br ready` has no --offset,
	// so a full page (count === limit) is a partial source: refuse UNKNOWN
	// before selecting instead of claiming a possibly wrong top row.
	const producerArgs = [brPath, "ready", "--unassigned",
		...GATE_LABELS.flatMap(label => ["--exclude-label", label]),
		"--exclude-label", "rework", "--limit", String(MAX_SCOPED_IDS), "--sort", "hybrid", "--db", db, ...brFlags];
	const source = shell(producerArgs);
	let inventory: Row[];
	let pageFull = false;
	try {
		const text = await readCommand(io, repo, producerArgs);
		const parsed = nativeReadyRows(text, source);
		inventory = parsed.rows;
		pageFull = parsed.legacyArray && inventory.length >= MAX_SCOPED_IDS;
	} catch (error) {
		if (error instanceof FactUnavailable) throw error;
		throw new FactUnavailable("ready", source, `ready producer unavailable: ${String(error)}`);
	}
	const { claimable, skipped: localSkipped } = splitClaimable(inventory);
	// Audit trail: the producer query filters assigned/gate/rework rows
	// server-side, so they never reach splitClaimable. Diff an unfiltered
	// bounded ready sample against the filtered inventory so those rows
	// still name a skip reason (assigned / gate / rework) in warnings.
	// Run it even when the producer is empty so an owner-held or assigned
	// row is named as a legitimate wait instead of looking like no work.
	let skipped = localSkipped;
	const sampleArgs = [brPath, "ready", "--limit", String(MAX_SCOPED_IDS), "--sort", "hybrid", "--db", db, ...brFlags];
	const sampleSource = shell(sampleArgs);
	try {
		const sample = await readCommand(io, repo, sampleArgs);
		const inInventory = new Set(inventory.map(row => row.id));
		const extra = nativeReadyRows(sample, sampleSource).rows.filter(row => !inInventory.has(row.id));
		if (extra.length) {
			const audit = splitClaimable(extra).skipped;
			skipped = [...localSkipped, ...audit.filter(line => !localSkipped.some(existing => existing.id === line.id))];
		}
	} catch (error) {
		if (error instanceof FactUnavailable) throw error;
		throw new FactUnavailable("ready", sampleSource, `ready audit unavailable: ${String(error)}`);
	}
	if (pageFull) throw new FactUnavailable("ready", source, `inventory incomplete: producer page full at ${MAX_SCOPED_IDS} rows; bounded continuation required before concluding no eligible work`);
	if (!inventory.length) return { row: null, skipped, witness: null, source, empty: skipped.length === 0, rejected: 0 };
	if (!claimable.length) return { row: null, skipped, witness: null, source, empty: false, rejected: 0 };
	let ranked = [...claimable].sort((a, b) => Number(a.priority ?? 4) - Number(b.priority ?? 4) || a.id.localeCompare(b.id, "en"));
	const triage = await observe("triage");
	if (triage.status === "KNOWN" && isRecord(triage.value) && isRecord(triage.value.triage)) {
		const order = [triage.value.triage.recommendations, triage.value.triage.quick_wins]
			.flatMap(items => records(items) ? items : []).map(item => String(item.id));
		const rank = new Map(order.map((id, i) => [id, i]));
		ranked = [...claimable].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length)
			|| Number(a.priority ?? 4) - Number(b.priority ?? 4) || a.id.localeCompare(b.id, "en"));
	}
	let rejected = 0;
	for (const row of ranked.slice(0, 3)) {
		try {
			const showArgs = [brPath, "show", row.id, "--db", db, ...brFlags];
			const text = await readCommand(io, repo, showArgs);
			const current = nativeReadyRows(text, shell(showArgs)).rows.find(item => item.id === row.id);
			if (!current || stableJson(fingerprint(row)) !== stableJson(fingerprint(current))
				|| !splitClaimable([current]).claimable.length) { rejected++; continue; }
			const updatedAt = typeof current.updated_at === "string" ? current.updated_at.trim() : "";
			if (!updatedAt) { rejected++; continue; }
			// Fresh readiness re-read: the claim is only valid if the bead
			// is still native-ready after the show, not merely when first seen.
			// Same --unassigned + gate/rework exclusions as the producer
			// query (an unfiltered re-read is dominated by assigned rows
			// and hides the winner behind its own --limit), bounded to
			// MAX_FRESH_READY rows (br ready has no --offset).
			const freshArgs = [brPath, "ready", "--unassigned",
				...GATE_LABELS.flatMap(label => ["--exclude-label", label]),
				"--exclude-label", "rework", "--limit", String(MAX_FRESH_READY), "--sort", "hybrid", "--db", db, ...brFlags];
			const fresh = await readCommand(io, repo, freshArgs);
			const freshParsed = nativeReadyRows(fresh, shell(freshArgs));
			const freshHasWinner = freshParsed.rows.some(item => item.id === row.id);
			if (!freshHasWinner && freshParsed.legacyArray && freshParsed.rows.length >= MAX_FRESH_READY)
				throw new FactUnavailable("ready", shell(freshArgs), `partial fresh ready response: legacy array hit ${MAX_FRESH_READY} rows without the selected winner`);
			if (!freshHasWinner) { rejected++; continue; }
			return { row: current, skipped, witness: shell([brPath, "update", row.id, "--claim",
				"--actor", seat, "--if-unchanged", updatedAt, "--db", db, ...brFlags]), source, empty: false, rejected };
		} catch (error) {
			if (error instanceof FactUnavailable) throw error;
			rejected++; continue;
		}
	}
	return { row: null, skipped, witness: null, source, empty: false, rejected };
}

export async function next(options: NextOptions, adapters: Adapters = realNextAdapters(), runtime?: NextRuntime): Promise<NextResult> {
	if (options.role !== "worker" && options.role !== "director") return { code: 2, data: { overall: "NOT_RUN" }, verification: "NOT_RUN",
		errors: [{ code: "INVALID_ROLE", message: "--role must be worker or director", remediation: "Run omp-kit next --role worker --json or omp-kit next --role director --json." }], commands: [] };
	const io = runtime ?? { run, now: Date.now, kitCommand: Bun.main.endsWith(".ts") ? [process.execPath, join(import.meta.dir, "cli.ts")] : [process.execPath] };
	const explicitAgent = options.agent?.trim() || null;
	const context = { repo: resolve(options.repo ?? process.cwd()), agent: explicitAgent ?? (process.env.AGENT_NAME?.trim() || null) };
	const facts: Observations = {};
	const observe = async (name: AdapterName, refresh = false) => {
		if (!refresh && facts[name]) return facts[name]!;
		try { return facts[name] = await adapters[name](context); } catch (error) { return facts[name] = unknown(name, String(error)); }
	};
	const optional = Promise.all((["changes", "acks", "scratch", "pulse", "sitrep"] as const).map(name => observe(name)));
	const read = await readStage(context.repo, io, options.kitVersion, options.resultDir, context.agent, async () => {
		const fact = await observe("issues");
		if (fact.status === "UNKNOWN") throw Error(fact.reason);
		if (!Array.isArray(fact.value) || !fact.value.every(isRow) || new Set(fact.value.map(row => row.id)).size !== fact.value.length) throw Error("malformed or duplicate native tracker rows");
		return fact.value;
	});
	const { input } = read;
	const at = new Date(io.now()).toISOString();
	const settlementScope: settlement.Scope = { repo: context.repo, tracker: join(context.repo, ".beads", "beads.db"), seat: context.agent ?? "", mission: input.plan?.mission ?? "" };
	let boardFact: Observation | null = null;
	const realBoard = adapters.board !== undefined && settlement.isRealBoardAdapter(adapters.board);
	if (adapters.board && (runtime === undefined || !realBoard)) {
		try { boardFact = await adapters.board(context); } catch (error) { boardFact = unknown("Board settlement", String(error)); }
	}
	let settlementDecision: settlement.Decision | null = null;
	let settlementCursor: settlement.Cursor | null = null;
	let settlementState: settlement.ScoreState | null = null;
	let settlementTasks: settlement.WorkItem[] = [];
	const settlementWarnings: string[] = [];
	let stage = detectNextStage(input);
	let candidate: Action | null = planningAction(input, stage, context.agent, read.files);
	if (options.role === "worker" && existsSync(join(input.repo, ".git"))) { try { sweepReviewWakes(realReviewWakeDeps(input.repo)); } catch { /* review wake sweep is best-effort; next never fails on it */ } } const reviewAction = options.role === "worker" ? reviewFirstAction(input.repo, context.agent, io.now()) : null; if (reviewAction) { note(read, at, "seat", "--agent", context.agent ?? "unset"); candidate = reviewAction; }
	let workerValid: boolean | null = null, waiting: Waiting | null = null;
	let live: LiveBoxFact[] = []; const skippedWarnings: string[] = [];
	let required = candidate?.required_facts ?? stage.required;
	const beadStage = stage.stage === "building" || stage.stage === "beads graded and admitted"; const scopeEmpty = input.plan !== null && input.rows.length === 0;
	if (!reviewAction && (beadStage || required.includes("seat") || (scopeEmpty && options.role === "worker"))) {
		try {
			required = [...new Set<Fact>([...required, "seat"])];
			if (!context.agent || ((beadStage || scopeEmpty) && !explicitAgent)) throw new FactUnavailable("seat", "--agent", "a scoped build action requires an explicit --agent seat");
			note(read, at, "seat", "--agent", context.agent);
			if (!beadStage && scopeEmpty) {
				const notice = scopeFallbackNotice(input.plan?.missions ?? []);
				const found = await fallbackClaim(read, io, context.agent, observe);
				if (found) {
					// Audit trail for producer-filtered rows: the bounded
					// producer query excludes assigned/gate/rework rows
					// server-side, so they never reach splitClaimable.
					// Count them from the fresh bounded ready re-read
					// (fallbackClaim already ran it) and name an owner-held
					// or assigned wait instead of claiming "no eligible work".
					skippedWarnings.push(notice, ...found.skipped.slice(0, MAX_SKIP_WARNINGS).map(line => `skip ${line.id}: ${line.reason}`));
					if (found.skipped.length > MAX_SKIP_WARNINGS) skippedWarnings.push(`skip +${found.skipped.length - MAX_SKIP_WARNINGS} more`);
					if (found.row && found.witness) {
						const row = found.row;
						note(read, at, "bead_readback", `br show ${row.id}`, row.id);
						note(read, at, "ready", "br ready --json", row.id);
						// worker_action_valid only when the fresh ready re-read
						// inside fallbackClaim still contained the winner, and
						// the command is the native claim witness, not a read.
						candidate = action("claim", `${notice} — Claim the top project-ready bead ${row.id}`,
							found.witness,
							"The next required state or evidence on the selected bead is recorded in the native tracker.",
							[...required, "tracker", "bead_readback", "ready"], row.id);
						candidate.live_box = null;
						required = candidate.required_facts;
						workerValid = true;
					} else if (found.empty) {
						skippedWarnings.push(`no admissible ready work: ${found.source} returned 0 rows and named no refused row`);
					} else if (found.rejected > 0) {
						skippedWarnings.push(`no admissible ready work: ${found.rejected} eligible candidate(s) changed or lost native readiness during readback`);
					}
				}
			}
			if (beadStage) {
				const { pick, skipped } = await chooseBead(read, stage, context.agent, observe);
				skippedWarnings.push(...skipped.slice(0, MAX_SKIP_WARNINGS).map(line => `skip ${line.id}: ${line.reason}`));
				if (skipped.length > MAX_SKIP_WARNINGS) skippedWarnings.push(`skip +${skipped.length - MAX_SKIP_WARNINGS} more`);
				if (pick) {
					const result = await validateBead(pick, read, stage, at, context.agent, io, observe, runtime && !runtime.kitCommand ? () => "br" : nativeBr);
					({ live, waiting } = result); required = result.candidate.required_facts;
					workerValid = true;
					if (!waiting) candidate = result.candidate;
				}
			}
		} catch (error) {
			if (!(error instanceof FactUnavailable)) throw error;
			workerValid = beadStage ? false : null;
			candidate = null;
			required = [...new Set([...required, error.fact])];
			note(read, at, error.fact, error.source, error.message, "UNKNOWN");
			stage = { stage: "UNKNOWN", fact: error.fact, required };
		}
	}
	if (boardFact) {
		if (boardFact.status === "UNKNOWN") settlementDecision = { kind: "unknown", reason: boardFact.reason };
		else {
			const normalized = settlement.normalizeBoardSettlement(boardFact.value, settlementScope);
			if (normalized === null) settlementDecision = { kind: "unknown", reason: "malformed Board settlement evidence" };
			else if (normalized.configured) {
				settlementCursor = normalized.cursor;
				const complete = normalized.complete && input.missing === null && read.observations.tracker?.status !== "UNKNOWN";
				const trackerTasks = settlement.trackerSettlementTasks(input.rows, settlementScope, normalized.cursor);
				const taskKey = (task: { id: string; origin?: string }): string => `${task.origin ?? "board"}:${task.id}`;
				const seen = new Set(normalized.tasks.map(taskKey));
				const tasks = [...normalized.tasks, ...trackerTasks.filter(task => !seen.has(taskKey(task)))];
				settlementTasks = tasks;
				const snapshot = settlement.settleBoardSnapshot(normalized, settlementScope, tasks, complete, normalized.ownerStop);
				settlementState = snapshot.state;
				settlementDecision = snapshot.decision;
			}
		}
	}
	if (settlementDecision) {
		const decision = settlementDecision;
		if (decision.kind === "unknown") {
			candidate = null;
			workerValid = false;
			const fact: Fact = read.observations.tracker ? "tracker" : read.observations.plan ? "plan" : "repo";
			required = [...new Set([...required, fact])];
			stage = { stage: "UNKNOWN", fact, required };
			settlementWarnings.push(`settlement UNKNOWN: ${decision.reason}`);
		} else if (decision.kind === "waitHeld") {
			candidate = null;
			settlementWarnings.push(`settlement waitHeld: ${decision.pruned.join(", ")}`);
		} else if (decision.kind === "listen") {
			candidate = null;
			waiting = "WAITING:owner";
			settlementWarnings.push(`settlement listen: ${decision.reason}`);
		} else if (decision.kind === "ownerStop") {
			candidate = null;
			settlementWarnings.push("settlement ownerStop: explicit owner-authorized stop");
		} else if (decision.kind === "exhausted") {
			candidate = null;
			settlementWarnings.push(`settlement exhausted: complete empty scope at ${settlementCursor?.board}:${settlementCursor?.token}`);
		} else if (decision.kind === "claim") {
			const leaseBase = settlementState ?? { scope: settlementScope,
				cursor: settlementCursor ?? { board: "", token: "none" }, leases: [], events: [] };
			const claimedState = settlement.claimLease(leaseBase, decision.lease);
			if (claimedState === null) {
				candidate = null;
				workerValid = false;
				settlementDecision = { kind: "unknown", reason: `duplicate claim lease refused: ${decision.lease.task}` };
				settlementWarnings.push(`settlement duplicate claim refused: ${decision.lease.task}`);
			} else {
				settlementState = claimedState;
				const row = input.rows.find(item => item.id === decision.lease.task);
				const boardTask = row ? null : settlementTasks.find(task => task.id === decision.lease.task && task.origin === "board");
				const planning = candidate?.station.startsWith("plan-") ?? false;
				if ((row || boardTask) && (!candidate || planning)) {
					if (row) {
						const witness = shell(["br", "update", row.id, "--claim", "--actor", context.agent ?? "",
							...(typeof row.updated_at === "string" && row.updated_at.trim() ? ["--if-unchanged", row.updated_at.trim()] : []),
							"--db", join(context.repo, ".beads", "beads.db"), ...brFlags]);
						candidate = action("claim", `Settlement claim ${row.id}`, witness,
							"The native claim witness is recorded for the selected bead.",
							[...new Set<Fact>([...required, "tracker", "bead_readback", "ready"])], row.id);
					} else if (boardTask) {
						// Native `vb tasks claim` has no expected state/epoch precondition; a
						// separate readback before POST is not atomic. Keep a scoped hold and emit no claim action.
						candidate = null;
						workerValid = false;
						settlementDecision = { kind: "waitHeld", pruned: [boardTask.id] };
						settlementWarnings.push(`settlement hold: Board-only task ${boardTask.id} requires an atomic expected state+epoch claim; native Board verb has no precondition`);
					}
					if (candidate) {
						candidate.live_box = null;
						required = candidate.required_facts;
						workerValid = true;
					}
				} else if (!row && !boardTask && planning) candidate = null;
				if (settlementDecision.kind === "claim") settlementWarnings.push(`settlement claim: ${decision.lease.task} by ${decision.lease.actor}`);
			}
		}
	}
	if (!candidate && workerValid !== false && !waiting && stage.stage !== "UNKNOWN" && settlementDecision === null) { const ready = await observe("ready");
		if (ready.status === "KNOWN" && Array.isArray(ready.value) && ready.value.length === 0 && splitClaimable(eligibleRows(read)).claimable.length === 0) { candidate = sweepAction(required); required = candidate.required_facts; }
	}
	await optional;
	const presented: Observations = {};
	const warnings: string[] = [];
	const adaptersOut: NextData["adapters"] = [];
	const changes = facts.changes;
	let skills: { applicable_skills: ApplicableSkill[]; warnings: string[] } = { applicable_skills: [], warnings: [] };
	if (changes?.status === "KNOWN") {
		const value = changes.value;
		if (!isRecord(value) || !Array.isArray(value.paths) || !value.paths.every(path => typeof path === "string") || typeof value.diffText !== "string") facts.changes = unknown(changes.source, "malformed change set");
		else skills = skillStationReport(value.paths, value.diffText);
	}
	if (facts.changes?.status === "UNKNOWN") {
		const map = parseSkillStations();
		skills.warnings.push(...map.errors, ...map.warnings);
	}
	for (const name of Object.keys(adapters) as AdapterName[]) {
		const fact = facts[name]; if (!fact) continue;
		const shown = options.fullFacts ? fact : summarizeFact(fact);
		presented[name] = shown;
		adaptersOut.push({ name, status: shown.status, source: shown.source, ...(shown.status === "UNKNOWN" ? { reason: shown.reason } : {}) });
		if (shown.status === "UNKNOWN") warnings.push(`${name}: ${shown.reason}`);
	}
	const stageFact = read.observations[stage.fact]!;
	if (stage.stage === "UNKNOWN") warnings.push(`SELFDRIVE_INPUT_EXPIRED ${stageFact.name}: ${stageFact.source}: ${stageFact.value}`);
	const plan = input.plan;
	const section = candidate?.bead && plan ? `${plan.path}#${candidate.bead}`
		: ["plan-next", "plan-drained"].includes(candidate?.station ?? "") ? read.files.nextKickoff
		: candidate?.station === "plan-kickoff" ? read.files.kickoff : plan?.path ?? null;
	const scope = plan ? scopeSummary(input.rows, plan) : null;
	const stableFacts = Object.fromEntries(required.map(name => {
		const fact = read.observations[name];
		return [name, fact?.status === "KNOWN" ? fact.value : "UNKNOWN"];
	}));
	const origin = input.adopted ? "adopted" : plan ? "new" : null;
	const fact_values = { stage: stage.stage, settlement: settlementDecision, plan_origin: origin, plan_sha256: plan?.sha ?? null, plan_section: section,
		mission_scope: scope, land_route: plan?.land ?? null, next_action: candidate, live_boxes: live, waiting, required: stableFacts };
	const data: NextData = { role: options.role, repo: context.repo, seat: context.agent, stage: stage.stage, stage_fact: stageFact,
		settlement: settlementDecision, plan_origin: origin, plan_path: plan?.path ?? null, plan_sha256: plan?.sha ?? null, plan_section: section,
		adoption: read.adoption, mission_scope: scope, land_route: plan?.land ?? null, live_boxes: live, waiting, worker_action_valid: workerValid,
		required_facts: required, input_freshness: read.observations, facts_digest: sha256(stableJson(fact_values)), fact_values,
		next_action: candidate, actions: candidate ? [candidate] : [], facts: presented, adapters: adaptersOut, applicable_skills: skills.applicable_skills };
	return { code: 0, data, commands: candidate?.commands ?? [], verification: "UNVERIFIED", warnings: [...warnings, ...settlementWarnings, ...skippedWarnings, ...skills.warnings] };
}

export function formatNext(data: NextData): string {
	const top = data.next_action;
	return [top ? `${top.station === "sweep" ? "NEXT sweep" : `NEXT ${top.station} [${data.stage}]`}: ${top.why} → ${top.commands.join(" ; ")}`
		: `${data.waiting ?? data.stage}: ${data.stage_fact.source}${data.stage === "UNKNOWN" ? ` — ${data.stage_fact.value}` : ""}`,
		...data.applicable_skills.map(row => `skill ${row.skill} [${row.station}${row.mandatory ? ", mandatory" : ""}]: ${row.trigger} — ${row.why}`)].join("\n");
}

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
import { parseAcceptanceBoxes, parseDeclaredPaths, parseLiveBoxes } from "./bead-pipeline.ts";
import { action, detectNextStage, isRow, planningAction, quote, scopeSummary, sha256, shell, STAGES, STATIONS,
	type Action, type Fact, type LandRoute, type Row, type Scope, type Stage, type StageDecision, type StageFact } from "./next-stage.ts";
import { FactUnavailable, note, readCommand, readStage, type NextRuntime, type StageRead } from "./next-substrate.ts";
import { readLiveBoxes, type LiveBoxFact, type Waiting } from "./next-live.ts";

export type { Action, Station } from "./next-stage.ts";
export type Observation = { status: "KNOWN"; value: unknown; source: string } | { status: "UNKNOWN"; value: null; source: string; reason: string };
export type AdapterName = "issues" | "cycles" | "blocked" | "ready" | "triage" | "git" | "changes" | "acks" | "scratch" | "pulse" | "sitrep";
export type NextOptions = { role: string; repo?: string; agent?: string; fullFacts?: boolean; kitVersion?: string; resultDir?: string };
export type Context = { repo: string; agent: string | null };
export type Adapter = (context: Context) => Promise<Observation>;
export type Adapters = Record<AdapterName, Adapter>;
const unknown = (source: string, reason: string): Observation => ({ status: "UNKNOWN", value: null, source, reason });
const records = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isRecord);
const brFlags = ["--no-auto-import", "--no-auto-flush", "--json"];
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const BEAD = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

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
			catch { return unknown(source, "malformed JSON or unsupported output shape"); }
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
	const br = (args: string[]): Adapter => c => {
		const db = join(c.repo, ".beads", "beads.db");
		if (!statSync(db, { throwIfNoEntry: false })?.isFile()) return Promise.resolve(unknown(db, "repository tracker missing or unreadable"));
		return command(nativeBr(), () => [...args, "--db", db, ...brFlags], list)(c);
	};
	const unsafeScript = (name: string): Adapter => async () => {
		const path = join(homedir(), "Developer", "omp-kit", "scripts", name);
		return unknown(path, existsSync(path) ? "producer writes scratch/cache/history; no read-only mode, not executed" : "optional fleet script absent");
	};
	return {
		issues: br(["list", "--all", "--limit", "0"]),
		ready: br(["ready", "--limit", "0"]),
		cycles: br(["dep", "cycles", "--blocking-only"]),
		blocked: async c => {
			const inventory = await br(["list", "--status", "blocked", "--limit", "0"])(c);
			if (inventory.status === "UNKNOWN") return inventory;
			const rows = inventory.value as Record<string, unknown>[];
			if (!rows.length) return inventory;
			if (!rows.every(row => typeof row.id === "string" && BEAD.test(row.id))) return unknown(inventory.source, "malformed blocked inventory IDs");
			return br(["show", ...rows.map(row => String(row.id))])(c);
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
	station: { enum: STATIONS },
	why: { type: "string" }, commands: { type: "array", minItems: 1, maxItems: 1, items: { type: "string" } },
	completion: { type: "string" }, required_facts: { type: "array", items: { type: "string" } },
	live_box: { type: ["number", "null"] }, bead: { type: "string" },
} };
export const NEXT_DATA_SCHEMA: DataSchema = { type: "object", required: ["role", "repo", "seat", "stage", "stage_fact", "plan_origin", "plan_path", "plan_sha256", "plan_section", "adoption", "mission_scope", "land_route", "live_boxes", "waiting", "worker_action_valid", "required_facts", "input_freshness", "facts_digest", "fact_values", "next_action", "actions", "facts", "adapters", "applicable_skills"], properties: {
	role: { enum: ["worker", "director"] }, repo: { type: "string" }, seat: { type: ["string", "null"] },
	stage: { enum: STAGES }, stage_fact: { type: "object" }, plan_origin: { enum: ["new", "adopted", null] },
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
const hasLabel = (row: Row, label: string) => Array.isArray(row.labels) && row.labels.includes(label);

function acceptance(row: Row) {
	return typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "";
}
function replayable(row: Row) {
	const text = acceptance(row);
	const build = parseAcceptanceBoxes(text);
	return build.unreplayable.length === 0 && parseLiveBoxes(text).unrunnable.length === 0 && build.boxes.length > 0;
}
function fingerprint(row: Row) {
	return { id: row.id, status: row.status, assignee: row.assignee ?? null, created_by: row.created_by ?? null,
		owner: row.owner ?? null, priority: row.priority ?? null, external_ref: row.external_ref ?? null,
		labels: Array.isArray(row.labels) ? [...row.labels].sort() : [], acceptance_sha256: sha256(acceptance(row)),
		paths: parseDeclaredPaths(typeof row.description === "string" ? row.description : "", row.labels).sort() };
}

function eligibleRows(read: StageRead): Row[] {
	return read.input.rows.filter(row => read.admittedIds.has(row.id) && BEAD.test(row.id) && replayable(row))
		.sort((a, b) => Number(a.priority ?? 4) - Number(b.priority ?? 4) || a.id.localeCompare(b.id, "en"));
}

function readyRows(fact: Observation): Set<string> {
	if (fact.status === "UNKNOWN") throw new FactUnavailable("ready", fact.source, fact.reason);
	if (!records(fact.value) || fact.value.some(row => typeof row.id !== "string")) throw new FactUnavailable("ready", fact.source, "malformed native ready rows");
	return new Set(fact.value.map(row => String(row.id)));
}

async function chooseBead(read: StageRead, stage: StageDecision, seat: string, observe: (name: AdapterName) => Promise<Observation>): Promise<Pick | null> {
	const rows = eligibleRows(read);
	const pick = (row: Row, station: Pick["station"], why: string): Pick => ({ row, station, why: `${why} ${row.id}` });
	const claimable = (row: Row) => ["open", "ready"].includes(row.status) && !row.assignee
		&& !["human-gate", "owner-decision", "kind:process"].some(label => hasLabel(row, label));
	if (stage.stage === "beads graded and admitted") {
		if (!rows.some(claimable)) return null;
		const ready = readyRows(await observe("ready"));
		const row = rows.find(row => claimable(row) && ready.has(row.id));
		return row ? pick(row, "plan-build", "Start the top admitted, ready bead") : null;
	}
	if (stage.stage !== "building") return null;
	const [cycles, blocked] = await Promise.all([observe("cycles"), observe("blocked")]);
	const ids = new Set(rows.map(row => row.id));
	const cycle = records(cycles.value) ? cycles.value.find(row => Array.isArray(row.path) && row.path.length > 0 && row.path.every(id => typeof id === "string" && ids.has(id))) : undefined;
	const hit = rows.find(row => Array.isArray(cycle?.path) && cycle.path.includes(row.id));
	if (hit) return { ...pick(hit, "dag-repair", "Repair the in-scope dependency cycle containing"), cycle: true };
	const noFix = records(blocked.value) ? blocked.value.find(row => typeof row.id === "string" && ids.has(row.id) && records(row.dependencies)
		&& !row.dependencies.some(dep => dep.dependency_type === "blocks" && dep.status !== "closed" && dep.status !== "tombstone")) : undefined;
	const orphan = rows.find(row => row.id === noFix?.id && row.status === "blocked");
	if (orphan) return pick(orphan, "dag-repair", "Repair the explicit blocker without an open fix on");
	const held = rows.find(row => row.status === "in_progress" && seatMatches(row.assignee, seat));
	if (held) return pick(held, "finish", "Finish or release the held bead");
	const review = rows.find(row => row.status === "in_review" && typeof row.assignee === "string" && row.assignee.length > 0
		&& !seatMatches(row.assignee, seat) && !seatMatches(row.owner, seat) && !seatMatches(row.created_by, seat));
	if (review) return pick(review, "grade", "Review another seat’s bead");
	const rework = rows.find(row => seatMatches(row.assignee, seat) && (row.status === "rework" || hasLabel(row, "rework")));
	if (rework) return pick(rework, "rework", "Apply the requested rework on");
	const open = rows.filter(claimable);
	if (open.length) {
		const nativeReady = readyRows(await observe("ready"));
		const triage = (await observe("triage")).value;
		const ranked = isRecord(triage) && isRecord(triage.triage) ? [triage.triage.recommendations, triage.triage.quick_wins].flatMap(items => records(items) ? items : []) : [];
		const byId = new Map(open.filter(row => nativeReady.has(row.id)).map(row => [row.id, row]));
		for (const candidate of ranked) {
			const row = typeof candidate.id === "string" ? byId.get(candidate.id) : undefined;
			if (row) return pick(row, "claim", "Inspect the top eligible native-ready pick before claiming");
		}
		const first = byId.values().next().value;
		if (first) return pick(first, "claim", "Inspect the top scoped native-ready bead before claiming");
	}
	const pending = rows.find(row => row.status === "blocked");
	return pending ? pick(pending, "research", "Investigate the current blocker on") : null;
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
	let stage = detectNextStage(input);
	let candidate = planningAction(input, stage, context.agent, read.files);
	let workerValid: boolean | null = null, waiting: Waiting | null = null;
	let live: LiveBoxFact[] = [];
	let required = candidate?.required_facts ?? stage.required;
	const beadStage = stage.stage === "building" || stage.stage === "beads graded and admitted";
	if (beadStage || required.includes("seat")) {
		try {
			required = [...new Set<Fact>([...required, "seat"])];
			if (!context.agent || (beadStage && !explicitAgent)) throw new FactUnavailable("seat", "--agent", "a scoped build action requires an explicit --agent seat");
			note(read, at, "seat", "--agent", context.agent);
			if (beadStage) {
				const pick = await chooseBead(read, stage, context.agent, observe);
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
	const fact_values = { stage: stage.stage, plan_origin: origin, plan_sha256: plan?.sha ?? null, plan_section: section,
		mission_scope: scope, land_route: plan?.land ?? null, next_action: candidate, live_boxes: live, waiting, required: stableFacts };
	const data: NextData = { role: options.role, repo: context.repo, seat: context.agent, stage: stage.stage, stage_fact: stageFact,
		plan_origin: origin, plan_path: plan?.path ?? null, plan_sha256: plan?.sha ?? null, plan_section: section,
		adoption: read.adoption, mission_scope: scope, land_route: plan?.land ?? null, live_boxes: live, waiting, worker_action_valid: workerValid,
		required_facts: required, input_freshness: read.observations, facts_digest: sha256(stableJson(fact_values)), fact_values,
		next_action: candidate, actions: candidate ? [candidate] : [], facts: presented, adapters: adaptersOut, applicable_skills: skills.applicable_skills };
	return { code: 0, data, commands: candidate?.commands ?? [], verification: "UNVERIFIED", warnings: [...warnings, ...skills.warnings] };
}

export function formatNext(data: NextData): string {
	const top = data.next_action;
	return [top ? `NEXT ${top.station} [${data.stage}]: ${top.why} → ${top.commands[0]}`
		: `${data.waiting ?? data.stage}: ${data.stage_fact.source}${data.stage === "UNKNOWN" ? ` — ${data.stage_fact.value}` : ""}`,
		...data.applicable_skills.map(row => `skill ${row.skill} [${row.station}${row.mandatory ? ", mandatory" : ""}]: ${row.trigger} — ${row.why}`)].join("\n");
}

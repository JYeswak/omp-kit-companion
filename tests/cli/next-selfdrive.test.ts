import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Adapters, NextResult, Observation, next as Next } from "../../src/next.ts";
import type { Row } from "../../src/next-stage.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

// The parent-plant harness supplies the exact prior CLI module to make the contract fail on known bad.
const { next }: { next: typeof Next } = await import(process.env.NEXT_SELFDRIVE_MODULE ?? "../../src/next.ts");

const kickoff = "# What it is\nA tool.\n# Who uses it\nOperators.\n# End state\nOne next action.\n# Constraints\nRead only.\n";
const review = `\nPlanning-Review: ${JSON.stringify({ reviewer: "Reviewer", evidence: "reviews/round-1.md", elapsed_minutes: 1, budget_minutes: 5, open_objections: [], marginal_value: "low", delivery: { kind: "independent" } })}\n`;
const build = '- [ ] [a] [build] control: behavior holds `bun test ./control.test.ts` -> rc 0';
const sha = "a".repeat(40);
const digest = "a".repeat(64);
const row = (id = "cfs-work", fields: Record<string, unknown> = {}): Row => ({ id, status: "open", assignee: null, labels: ["mission:cfs-business"], external_ref: `cfs-business:${id}`, priority: 2, acceptance_criteria: build, ...fields });
const known = (value: unknown): Observation => ({ status: "KNOWN", source: "fixture native query", value });
const unknown = (name: string): Observation => ({ status: "UNKNOWN", source: name, value: null, reason: "unavailable" });

function fixture() {
	const tmp = ownedTmp("next-selfdrive");
	const repo = join(tmp.path, "repo"), scratchRoot = join(tmp.path, "scratch");
	mkdirSync(repo); mkdirSync(scratchRoot);
	const put = (path: string, content: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); };
	const config = ({ mission = "cfs-business", path = "plan/PLAN.md", scope = true, land = true, ci = "none" } = {}) => {
		put(".omp/plan.toml", `[plan]\nname = "${mission}"\npath = "${path}"\nreviews = "plan/reviews"\n${scope ? `missions = ["${mission}"]\nscope_labels = ["ios-app"]\n` : ""}${land ? `[land]\nci_mode = "${ci}"\nland_route = "${ci === "none" ? "exact-parent-no-ci" : "pr-ci"}"\n${ci === "none" ? 'decision_path = "plan/decision.md"\n' : ""}` : ""}`);
	};
	const plan = (extra = "") => put("plan/PLAN.md", `# Work plan\n${extra}`);
	const decision = () => put("plan/decision.md", 'decision_id: J-2020-01-01-01\n');
	const adopt = () => { const plan_sha256 = new Bun.CryptoHasher("sha256").update(readFileSync(join(repo, "plan/PLAN.md"))).digest("hex"); put(".omp/adoption.json", JSON.stringify({ schema: 1, plan_name: "cfs-business", plan_path: "plan/PLAN.md", plan_sha256, mission: "cfs-business", missions: ["cfs-business"], scope_labels: ["ios-app"], legacy_acceptance: true, legacy_rows: 1, land: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: "J-2020-01-01-01" } })); };
	const state = { rows: [] as Row[], tracker: true, repo: true, admission: "FAIL", readback: null as Row | null, ready: null as Row[] | null,
		ahead: 0, optional: false, sim: false, device: false, version: "1.0.0", tick: 0, approvalPlan: null as string | null,
		projected: [] as { external_ref: string }[], cycles: [] as { path: string[] }[], blocked: [] as Record<string, unknown>[], seat: "Seat" };
	const calls: string[][] = [];
	const apt = (name: string) => async () => state.optional ? known([]) : unknown(name);
	const adapters: Adapters = {
		issues: async () => state.tracker ? known(state.rows) : unknown("tracker"), ready: async () => known(state.ready ?? state.rows.filter(r => r.status === "open")),
		cycles: async () => known(state.cycles), blocked: async () => known(state.blocked), triage: async () => known({ triage: { quick_wins: [], recommendations: state.rows } }),
		git: async () => known({ ahead: state.ahead, head: sha, parent: sha }), changes: apt("changes"), acks: apt("acks"), scratch: apt("scratch"), pulse: apt("pulse"), sitrep: apt("sitrep"),
	};
	const run = async (argv: readonly string[]): Promise<RunResult> => {
		calls.push([...argv]); let payload: unknown;
		if (argv[0] === "git") payload = state.repo ? repo : null;
		else if (argv[0] === "br") payload = [state.readback ?? state.rows.find(r => r.id === argv[2])].filter(Boolean);
		else if (argv[0] === "xcrun") {
			if (argv[1] === "simctl") payload = { devices: { runtime: state.sim ? [{ name: "Studio Simulator", udid: "SIM-1", isAvailable: true }] : [] } };
			else {
				writeFileSync(argv[argv.indexOf("--json-output") + 1]!, JSON.stringify({ result: { devices: state.device ? [{ identifier: "DEV-1", deviceProperties: { name: "Test Device" }, connectionProperties: { pairingState: "paired", tunnelState: "connected" } }] : [] } }));
				payload = "";
			}
		}
		else if (argv.includes("--dry-run")) {
			const path = argv[argv.indexOf("--db") + 1]!;
			expect(readFileSync(join(path, ".owner"), "utf8")).toContain(`pid=${process.pid}`);
			payload = { data: { overall: "CLEAN", item_findings: [], unparseable_blocks: [], uncovered_what_letters: [], dependency_cycles: [], created_items: state.projected } };
		} else if (argv.includes("--admit")) {
			const binding = {
				receipt_sha256: digest,
				plan_sha256: state.approvalPlan ?? new Bun.CryptoHasher("sha256").update(readFileSync(join(repo, "plan/PLAN.md"))).digest("hex"),
				projection: state.rows.filter(r => r.external_ref !== null && String(r.acceptance_criteria).startsWith(build)).map(r => ({ id: r.id })),
			};
			payload = { data: { admission: state.admission === "PASS"
				? { verdict: "PASS", diagnostics: [], binding } : { verdict: state.admission, diagnostics: [{ code: "NOT_ADMITTED" }] } } };
		}
		else throw Error(`unexpected producer ${argv.join(" ")}`);
		const stdout = new TextEncoder().encode(payload === null ? "" : typeof payload === "string" ? `${payload}\n` : JSON.stringify(payload));
		return { rc: payload === null ? 1 : 0, stdout, stderr: new Uint8Array(), timed_out: false, truncated: false, elapsed_s: 0, killed: false, total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
	};
	const read = () => next({ role: "worker", repo, agent: state.seat, kitVersion: state.version }, adapters, { run, now: () => 1_000_000 + state.tick, scratchRoot });
	return { tmp, repo, scratchRoot, put, config, plan, decision, adopt, state, calls, read };
}
type Fixture = ReturnType<typeof fixture>;
const check = (result: NextResult, stage: string, station: string) => {
	expect({ stage: result.data.stage, failure: result.data.stage === "UNKNOWN" ? result.data.stage_fact?.value : undefined }).toEqual({ stage, failure: undefined });
	expect(result.data.next_action?.station).toBe(station);
	expect(result.data.actions?.length).toBe(1);
	expect(result.data.next_action?.commands.length).toBe(1);
	expect(result.data.plan_section).toBeTruthy();
	expect(result.data.facts_digest).toHaveLength(64);
};
function draft(f: Fixture) { f.config(); f.plan(); f.put("plan/KICKOFF.md", kickoff); }
function adopted(f: Fixture) { f.config(); f.plan(); f.decision(); f.state.rows = [row()]; }
function converted(f: Fixture) { adopted(f); f.adopt(); }
function building(f: Fixture) { converted(f); f.state.admission = "PASS"; f.state.rows = [row("cfs-work", { status: "in_progress", assignee: "Seat" })]; }

const matrix: Array<[string, string, (f: Fixture) => void]> = [
	["no plan", "plan-kickoff", () => {}],
	["adopted plan", "plan-adopt", adopted],
	["plan draft", "plan-draft", draft],
	["in review", "plan-review", f => { draft(f); f.put("plan/reviews/round-1.md", "Still reviewing"); }],
	["converged", "plan-convert", f => { draft(f); f.plan(review); f.put("plan/reviews/round-1.md", "Converged"); }],
	["converted", "plan-admit", converted],
	["beads graded and admitted", "plan-build", f => { converted(f); f.state.admission = "PASS"; }],
	["building", "finish", building],
	["drained", "plan-drained", f => { converted(f); f.state.rows = [row("cfs-work", { status: "closed" })]; }],
	["next plan", "plan-next", f => { converted(f); f.state.rows = [row("cfs-work", { status: "closed" })]; f.put("plan/NEXT-PLAN.md", kickoff); }],
];
for (const [stage, station, setup] of matrix) test(`stage matrix: ${stage}`, async () => {
	const f = fixture(); try {
		setup(f); const first = await f.read(); check(first, stage, station);
		f.state.tick += 100; f.state.optional = true;
		expect((await f.read()).data.facts_digest).toBe(first.data.facts_digest);
	} finally { f.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

for (const failure of ["repo", "tracker", "admission"] as const) test(`planted unknown input: unavailable ${failure} cannot become a guessed stage`, async () => {
	const f = fixture(); try {
		if (failure === "admission") { building(f); f.state.approvalPlan = "b".repeat(64); }
		else { if (failure === "tracker") adopted(f); f.state[failure] = false; }
		const result = await f.read();
		expect(result.data.stage).toBe("UNKNOWN"); expect(result.data.next_action).toBeNull(); expect(result.commands).toEqual([]);
	} finally { f.tmp.cleanup(); }
});
test("planted unknown input: adopted converted rows do not need kickoff or review", async () => {
	const f = fixture(); try { adopted(f); check(await f.read(), "adopted plan", "plan-adopt"); } finally { f.tmp.cleanup(); }
});

for (const gap of ["scope", "land", "decision"] as const) test(`cfs fixtures: repair missing adoption ${gap}`, async () => {
	const f = fixture(); try {
		f.config({ scope: gap !== "scope", land: gap !== "land" }); f.plan(); if (gap !== "decision") f.decision(); f.state.rows = [row()];
		check(await f.read(), "adopted plan", "plan-adopt-config");
	} finally { f.tmp.cleanup(); }
});
test("planted cfs fixtures: converted rows adopt while an unconverted seed stays draft", async () => {
	const f = fixture(); try {
		adopted(f); check(await f.read(), "adopted plan", "plan-adopt");
		draft(f); f.state.rows = [row("cfs-seed", { external_ref: null })]; check(await f.read(), "plan draft", "plan-draft");
	} finally { f.tmp.cleanup(); }
});
test("planted cfs fixtures: optional UNKNOWN keeps a send, no-CI uses only the decision route", async () => {
	const f = fixture(); try {
		converted(f); f.state.admission = "PASS"; f.state.ahead = 8;
		const result = await f.read(); check(result, "beads graded and admitted", "plan-build");
		expect(JSON.stringify(result.data.next_action).replaceAll("'", "")).not.toMatch(/pipeline run|pr open|publish/i);
		expect(result.data.land_route?.conveyor_available).toBe(false);
		expect(JSON.stringify(result.data.next_action)).toContain("--allow-absent-pr-ci");
		expect(result.code === 0 && result.warnings.some(w => w.startsWith("acks:"))).toBe(true);
	} finally { f.tmp.cleanup(); }
});
for (const kind of ["device", "simulator"] as const) test(`planted cfs fixtures: ${kind} availability is not live completion`, async () => {
	const f = fixture(); try {
		building(f);
		const target = kind === "simulator" ? 'simulator_name="Studio Simulator"' : 'device_target="DEV-1"';
		const tool = kind === "simulator" ? "simctl" : "devicectl";
		f.state.rows[0]!.acceptance_criteria = `${build}\n- [ ] [b] [live] target_kind="${kind}" ${target} screenshot="artifacts/screen.png" \`xcrun ${tool} list devices\` -> rc 0`;
		const missing = await f.read(); expect(missing.data.waiting).toBe(`WAITING:${kind}`); expect(missing.data.next_action).toBeNull();
		if (kind === "simulator") f.state.sim = true; else f.state.device = true;
		const noArtifact = await f.read(); expect(noArtifact.data.waiting).toBe(`WAITING:${kind}`); expect(noArtifact.data.live_boxes?.[0]?.available).toBe(true);
		f.put("artifacts/screen.png", "fixture screenshot bytes");
		const done = await f.read(); check(done, "building", "finish"); expect(done.data.live_boxes?.[0]?.complete).toBe(true);
		expect(f.calls.filter(argv => argv[0] === "xcrun").every(argv => argv[1] === tool)).toBe(true);
	} finally { f.tmp.cleanup(); }
});
test("planted cfs fixtures: exclude foreign, unadmitted and requester reviews; reject a moved live row", async () => {
	const f = fixture(); try {
		building(f);
		f.state.rows = [row("foreign", { status: "in_progress", assignee: "Seat", priority: 0, labels: ["mission:other"], external_ref: "other:foreign" }),
			row("legacy", { status: "in_progress", assignee: "Seat", priority: 0, acceptance_criteria: "legacy prose" }),
			row("self", { status: "in_review", assignee: "Seat", priority: 0 }), row("review", { status: "in_review", assignee: "Peer" })];
		const good = await f.read(); check(good, "building", "grade"); expect(good.commands[0]).toContain("'review'");
		f.state.readback = row("review", { status: "closed", assignee: "Peer" });
		const stale = await f.read(); expect(stale.data.worker_action_valid).toBe(false); expect(stale.data.next_action).toBeNull(); expect(stale.commands).toEqual([]);
	} finally { f.tmp.cleanup(); }
});
test("planted stage actions: repoint is explicit and re-enters draft", async () => {
	const f = fixture(); try {
		matrix[9]![2](f); check(await f.read(), "next plan", "plan-next");
		expect(readFileSync(join(f.repo, ".omp/plan.toml"), "utf8")).toContain('path = "plan/PLAN.md"');
		f.config({ mission: "successor", path: "plan/NEXT-PLAN.md" });
		check(await f.read(), "plan draft", "plan-draft");
	} finally { f.tmp.cleanup(); }
});
test("planted stage actions: only one action; owned dry-run cache binds version and review contents", async () => {
	const f = fixture(); try {
		matrix[4]![2](f);
		const runs = () => f.calls.filter(argv => argv.includes("--dry-run")).length;
		check(await f.read(), "converged", "plan-convert"); expect(runs()).toBe(1);
		check(await f.read(), "converged", "plan-convert"); expect(runs()).toBe(1);
		f.state.version = "1.0.1"; check(await f.read(), "converged", "plan-convert"); expect(runs()).toBe(2);
		f.put("plan/reviews/round-1.md", "Revised review"); check(await f.read(), "converged", "plan-convert"); expect(runs()).toBe(3);
		f.state.tick += 6 * 60_000; check(await f.read(), "converged", "plan-convert"); expect(runs()).toBe(4);
		expect(existsSync(join(f.repo, ".beads"))).toBe(false);
	} finally { f.tmp.cleanup(); }
});

test("cfs fixtures: dry-run legacy target needs recorded conversion lineage, not just an existing row", async () => {
	const f = fixture(); try {
		draft(f); f.decision();
		f.state.rows = [row("legacy", { external_ref: null, acceptance_criteria: "historical owner acceptance" })];
		f.plan([
			"```text", "### report — Existing report", "type: task priority: 1", "labels: mission:cfs-business",
			"depends-on: (none)", "existing: legacy", "discovered-from: old plan", "WHAT: (a) Ship report", "WHY: Retain prior work.",
			"ACCEPTANCE:", build, "NO-CLAIM: No live delivery.", "```",
		].join("\n"));
		f.state.projected = [{ external_ref: "cfs-business:report" }];
		check(await f.read(), "plan draft", "plan-draft");
		f.state.rows[0]!.description = "Source item: cfs-business:report (PLAN.md:12)\n\nWHAT: Ship report";
		check(await f.read(), "adopted plan", "plan-adopt");
	} finally { f.tmp.cleanup(); }
});

test("cfs fixtures: owner decision blocks live work independently of simulator availability", async () => {
	const f = fixture(); try {
		building(f); f.state.sim = true;
		f.state.rows[0]!.acceptance_criteria = `${build}\n- [ ] [b] [live] target_kind=simulator simulator_udid=SIM-1 owner_decision_path=plan/owner-pick.md screenshot=artifacts/screen.png \`xcrun simctl list devices\` -> rc 0`;
		f.put("artifacts/screen.png", "fixture screenshot bytes");
		const pending = await f.read();
		expect(pending.data.waiting).toBe("WAITING:owner");
		expect(pending.data.next_action).toBeNull();
		expect(f.calls.some(argv => argv[0] === "xcrun")).toBe(false);
		f.put("plan/owner-pick.md", "Owner selected the simulator.");
		check(await f.read(), "building", "finish");
	} finally { f.tmp.cleanup(); }
});

test("stage matrix: an active mission ledger keeps the review in building", async () => {
	const f = fixture(); try {
		building(f);
		f.state.rows = [row("cfs-work", { status: "in_review", assignee: "Peer" })];
		f.put("var/pipeline/cfs-work.json", JSON.stringify({ bead: "cfs-work", repo: f.repo, state: "REVIEWING" }));
		check(await f.read(), "building", "grade");
		f.state.seat = "";
		const unscoped = await f.read();
		expect(unscoped.data.stage).toBe("UNKNOWN");
		expect(unscoped.data.next_action).toBeNull();
	} finally { f.tmp.cleanup(); }
});

test("stage matrix: scoped DAG cycle precedes held work, then rework precedes claim", async () => {
	const f = fixture(); try {
		building(f);
		f.state.rows = [row("held", { status: "in_progress", assignee: "Seat" }), row("rework", { status: "rework", assignee: "Seat" }), row("available")];
		f.state.cycles = [{ path: ["rework", "available", "rework"] }];
		check(await f.read(), "building", "dag-repair");
		f.state.cycles = [{ path: ["rework", "foreign", "rework"] }];
		check(await f.read(), "building", "finish");
		f.state.rows.shift();
		check(await f.read(), "building", "rework");
		f.put("var/pipeline/available.json", JSON.stringify({ bead: "available", repo: f.repo, state: "ADMITTED" }));
		f.state.rows.shift();
		check(await f.read(), "building", "claim");
		f.state.ready = [];
		expect((await f.read()).data.next_action).toBeNull();
	} finally { f.tmp.cleanup(); }
});

test("planted unknown input: fresh corrupt dry-run cache refuses rather than inventing readiness", async () => {
	const f = fixture(); try {
		matrix[4]![2](f); check(await f.read(), "converged", "plan-convert");
		const cache = readdirSync(f.scratchRoot).find(name => name.startsWith("next-convert-"))!;
		writeFileSync(join(f.scratchRoot, cache, "result.json"), "corrupt");
		const result = await f.read();
		expect(result.data.stage).toBe("UNKNOWN");
		expect(result.data.stage_fact?.name).toBe("dry_run");
		expect(result.data.next_action).toBeNull();
	} finally { f.tmp.cleanup(); }
});

test("CLI emits typed no-plan action without creating project state", async () => {
	const f = fixture(); try {
		const env = { ...process.env, HOME: f.tmp.path, TMPDIR: f.scratchRoot, XDG_STATE_HOME: undefined, GIT_CEILING_DIRECTORIES: f.tmp.path, NO_COLOR: "1" };
		const git = await runFixtureAsync(["git", "init", "--quiet"], { cwd: f.repo, env });
		expect(git.rc).toBe(0);
		const run = await runFixtureAsync([process.execPath, resolve(import.meta.dir, "../../src/cli.ts"), "next", "--repo", f.repo, "--role", "worker", "--json"], { cwd: f.repo, env });
		expect(run.rc).toBe(0);
		const result = JSON.parse(new TextDecoder().decode(run.stdout));
		check(result, "no plan", "plan-kickoff");
		expect(readdirSync(f.repo)).toEqual([".git"]);
	} finally { f.tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

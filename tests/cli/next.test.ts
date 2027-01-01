import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunResult } from "../../src/kitlib/run.ts";
import type { Row } from "../../src/next-stage.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixtureAsync } from "./fixture-process.ts";
import type { Adapters, Observation } from "../../src/next.ts";
import { validateJsonSchema } from "../../src/mcp-apply.ts";
const nextMod = await import(process.env.NEXT_MODULE ?? "../../src/next.ts") as typeof import("../../src/next.ts");
const { changeSetAdapter, command, formatNext, next, NEXT_DATA_SCHEMA, NEXT_RESULT_DATA_SCHEMA, NEXT_UNAVAILABLE_DATA_SCHEMA } = nextMod;

const known = (value: unknown): Observation => ({ status: "KNOWN", source: "fixture snapshot", value });
test("NEXTIMPORT1 realNextAdapters pulse and sitrep report optional-script status without ReferenceError", async () => {
	const adapters = nextMod.realNextAdapters();
	for (const name of ["pulse", "sitrep"] as const) {
		const observation = await adapters[name]({ repo: process.cwd(), agent: null });
		expect(observation.status).toBe("UNKNOWN");
		expect(observation.value).toBe(null);
		expect(observation.source).toContain(name === "pulse" ? "fleet-pulse.sh" : "sitrep.sh");
		if (observation.status === "UNKNOWN") {
			expect(observation.reason).not.toContain("ReferenceError");
			expect(observation.reason).toMatch(/optional fleet script absent|producer writes scratch\/cache\/history/);
		}
	}
});

function fixtures(values: Partial<Record<keyof Adapters, unknown>> = {}): Adapters {
	const defaults = { issues: [], cycles: [], blocked: [], ready: [{ id: "ready" }], triage: { triage: { quick_wins: [], recommendations: [] } }, git: { ahead: 0 }, changes: { paths: [], diffText: "" }, acks: [], scratch: { data: { sessions: [] } }, pulse: {}, sitrep: {} };
	const adapter = (name: keyof Adapters) => async () => known(name in values ? values[name] : defaults[name]);
	return { issues: adapter("issues"), cycles: adapter("cycles"), blocked: adapter("blocked"), ready: adapter("ready"), triage: adapter("triage"),
		git: adapter("git"), changes: adapter("changes"), acks: adapter("acks"), scratch: adapter("scratch"), pulse: adapter("pulse"), sitrep: adapter("sitrep") };
}
for (const failure of ["absent", "timeout", "malformed"] as const) test(`bounded adapter ${failure} becomes UNKNOWN`, async () => {
	const adapter = command("fixture", () => [], JSON.parse, { which: () => failure === "absent" ? null : "/fixture", run: async (_argv, options) => {
		expect(options.deadline_s).toBe(10);
		return { rc: 0, timed_out: failure === "timeout", truncated: false, stdout: new TextEncoder().encode("not JSON"), stderr: new Uint8Array() } as RunResult;
	} });
	const result = await adapter({ repo: "/stock", agent: "Me" });
	expect(result.status).toBe("UNKNOWN");
	expect(result.value).toBe(null);
	if (result.status === "UNKNOWN") expect(result.reason).toContain(failure === "malformed" ? "malformed JSON" : failure);
});

test("invalid role exits usage before adapters execute", async () => {
	const adapters = fixtures();
	for (const name of Object.keys(adapters) as (keyof Adapters)[]) adapters[name] = async () => { throw Error("must not run"); };
	const result = await next({ role: "invalid" }, adapters);
	expect(result.code).toBe(2);
	expect(result.code === 2 && result.errors[0]?.code).toBe("INVALID_ROLE");
});

test("actual bounded git change set in --repo includes unpushed regex and staged bin, renders applicable_skills", async () => {
	const tmp = ownedTmp("next-skills-git");
	try {
		const git = async (...args: string[]) => {
			const result = await runFixtureAsync(["git", "-c", "user.name=Skill Station Test", "-c", "user.email=skill-station@example.invalid", ...args],
				{ cwd: tmp.path, env: { ...process.env, GIT_CEILING_DIRECTORIES: tmp.path } });
			if (result.rc !== 0 || result.timed_out || result.truncated) throw Error(new TextDecoder().decode(result.stderr));
		};
		await git("init", "--initial-branch=main");
		writeFileSync(join(tmp.path, "package.json"), '{"name":"test"}\n');
		await git("add", "package.json");
		await git("commit", "-m", "[pending] fixture baseline");
		await git("update-ref", "refs/remotes/origin/main", "HEAD");
		writeFileSync(join(tmp.path, "check.ts"), "const pattern = /^[a-z]+$/u;\n");
		await git("add", "check.ts");
		await git("commit", "-m", "[pending] fixture unpushed regex");
		writeFileSync(join(tmp.path, "package.json"), '{"name":"test","bin":{"test":"cli.js"}}\n');
		await git("add", "package.json");
		const adapters = fixtures();
		adapters.changes = changeSetAdapter();
		const result = await next({ role: "worker", repo: tmp.path }, adapters);
		if (result.code !== 0) throw Error("no guidance");
		expect(result.data.stage).toBe("no plan");
		expect(result.data.next_action?.station).toBe("plan-kickoff");
		expect(Object.keys(result.data).sort()).toEqual([...NEXT_DATA_SCHEMA.required].sort());
		expect(result.data.facts.changes?.status).toBe("KNOWN");
		expect(result.data.applicable_skills.filter(row => row.mandatory).map(row => row.skill)).toEqual([
			"regex-engineering", "agent-ergonomics-and-intuitiveness-maximization-for-cli-tools",
		]);
		expect(formatNext(result.data)).toContain("skill regex-engineering [Execute, mandatory]");
		expect(result.warnings.some(warning => warning.startsWith("UNKNOWN Execute/performance-work-order-active:"))).toBe(true);
		// A dirty tracked file (not yet staged) is included by diff HEAD as well.
		writeFileSync(join(tmp.path, "package.json"), '{"name":"test","bin":"other-cli.js"}\n');
		const dirty = await changeSetAdapter()({ repo: tmp.path, agent: null });
		expect(dirty.status).toBe("KNOWN");
		if (dirty.status === "KNOWN") expect(JSON.stringify(dirty.value)).toContain("other-cli.js");
	} finally { tmp.cleanup(); }
});

test("exported schema rejects actions on UNKNOWN, accepts the refusal and rc0 actions:[]", () => {
	const refusal = { overall: "UNKNOWN", stage: "UNKNOWN",
		stage_fact: { name: "tracker", source: "br", value: "output truncated", at: "2020-01-01T00:00:00.000Z", status: "UNKNOWN" },
		next_action: null, facts: {}, adapters: [] };
	expect(validateJsonSchema(refusal, NEXT_UNAVAILABLE_DATA_SCHEMA)).toEqual([]);
	expect(validateJsonSchema(refusal, NEXT_RESULT_DATA_SCHEMA)).toEqual([]);
	const withEmptyActions = { ...refusal, actions: [] };
	expect(validateJsonSchema(withEmptyActions, NEXT_UNAVAILABLE_DATA_SCHEMA).length).toBeGreaterThan(0);
	expect(validateJsonSchema(withEmptyActions, NEXT_RESULT_DATA_SCHEMA).length).toBeGreaterThan(0);
	const completeEmpty = { role: "worker", repo: "/stock", seat: null, stage: "building",
		stage_fact: { name: "tracker", source: "br", value: [], at: "2020-01-01T00:00:00.000Z", status: "KNOWN" },
		settlement: null, plan_origin: null, plan_path: null, plan_sha256: null, plan_section: null,
		adoption: null, mission_scope: null, land_route: null, live_boxes: [], waiting: null,
		worker_action_valid: null, required_facts: [], input_freshness: {}, facts_digest: "a".repeat(64),
		fact_values: {}, next_action: null, actions: [], facts: {}, adapters: [], applicable_skills: [] };
	expect(validateJsonSchema(completeEmpty, NEXT_RESULT_DATA_SCHEMA)).toEqual([]);
	expect(validateJsonSchema(completeEmpty, NEXT_UNAVAILABLE_DATA_SCHEMA).length).toBeGreaterThan(0);
});

test("missing git baseline leaves skill applicability UNKNOWN, not healthy empty", async () => {
	const tmp = ownedTmp("next-changes-unknown");
	try {
		const git = await runFixtureAsync(["git", "init", "--quiet"], { cwd: tmp.path, env: { ...process.env, GIT_CEILING_DIRECTORIES: tmp.path } });
		if (git.rc !== 0) throw Error(new TextDecoder().decode(git.stderr));
		const adapters = fixtures();
		adapters.changes = async () => ({ status: "UNKNOWN", value: null, source: "git diff", reason: "change set incomplete: missing origin/main" });
		const result = await next({ role: "worker", repo: tmp.path }, adapters);
		expect(result.data.applicable_skills).toEqual([]);
		expect(result.code === 0 && result.warnings).toContain("changes: change set incomplete: missing origin/main");
	} finally { tmp.cleanup(); }
});

const sweepBuild = "- [ ] [a] [build] control: behavior holds `bun test ./control.test.ts` -> rc 0";
const sweepSha = "a".repeat(40), sweepDigest = "a".repeat(64);
const sweepRow = (id: string, fields: Record<string, unknown> = {}): Row => ({
	id, status: "open", assignee: null, labels: ["mission:demo"], external_ref: `demo:${id}`,
	priority: 2, acceptance_criteria: sweepBuild, updated_at: "2020-01-01T00:00:00Z", ...fields,
});
function dryQueueFixture(readyIds: string[]) {
	const tmp = ownedTmp("next-sweep");
	const repo = join(tmp.path, "repo");
	mkdirSync(join(repo, "plan"), { recursive: true });
	mkdirSync(join(repo, ".omp"), { recursive: true });
	writeFileSync(join(repo, "plan", "PLAN.md"), "# Work plan\n");
	writeFileSync(join(repo, ".omp", "plan.toml"),
		'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n' +
		'[land]\nci_mode = "none"\nland_route = "exact-parent-no-ci"\ndecision_path = "plan/decision.md"\n');
	writeFileSync(join(repo, "plan", "decision.md"), "decision_id: J-2020-01-01-01\n");
	const planSha = new Bun.CryptoHasher("sha256").update(readFileSync(join(repo, "plan", "PLAN.md"))).digest("hex");
	writeFileSync(join(repo, ".omp", "adoption.json"), JSON.stringify({ schema: 1, plan_name: "demo",
		plan_path: "plan/PLAN.md", plan_sha256: planSha, mission: "demo", missions: ["demo"], scope_labels: [],
		legacy_acceptance: true, legacy_rows: 2,
		land: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: "J-2020-01-01-01" } }));
	const rows: Row[] = [sweepRow("demo-active", { status: "in_progress", assignee: "OtherSeat" }), ...(readyIds.length ? [sweepRow("demo-ready", { priority: 0 })] : [])];
	const ready = rows.filter(row => readyIds.includes(row.id));
	const adapters: Adapters = {
		issues: async () => known(rows), ready: async () => known(ready), cycles: async () => known([]), blocked: async () => known([]),
		triage: async () => known({ triage: { quick_wins: [], recommendations: rows } }), git: async () => known({ ahead: 0, head: sweepSha, parent: sweepSha }),
		changes: async () => known({ paths: [], diffText: "" }), acks: async () => known([]), scratch: async () => known({ data: { sessions: [] } }),
		pulse: async () => known({}), sitrep: async () => known({}),
	};
	const run = async (argv: readonly string[]): Promise<RunResult> => {
		let payload: unknown;
		if (argv[0] === "git") payload = repo;
		else if (argv[0] === "br") payload = [rows.find(row => row.id === argv[2])].filter(Boolean);
		else if (argv.includes("--admit")) payload = { data: { admission: { verdict: "PASS", diagnostics: [],
			binding: { receipt_sha256: sweepDigest, plan_sha256: planSha, projection: rows.map(row => ({ id: row.id })) } } } };
		else throw Error(`unexpected producer ${argv.join(" ")}`);
		const stdout = new TextEncoder().encode(typeof payload === "string" ? `${payload}\n` : JSON.stringify(payload));
		return { rc: 0, stdout, stderr: new Uint8Array(), timed_out: false, truncated: false, elapsed_s: 0,
			killed: false, total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
	};
	const read = () => next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" }, adapters,
		{ run, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
	return { tmp, read };
}

test("empty ready set prints NEXT sweep with the mode-aware cleanup commands", async () => {
	const fixture = dryQueueFixture([]);
	const previous = process.env.OMP_KIT_ISOLATION;
	try {
		for (const [value, expected, absent] of [[undefined, "omp-kit checkouts plan --json", "stale-claims"],
			["ovnfs", "omp-kit checkouts plan --json", "stale-claims"], ["shared", "omp-kit reservations --json", "checkouts plan"],
			["other", "omp-kit checkouts plan --json", "stale-claims"]] as const) {
			if (value === undefined) delete process.env.OMP_KIT_ISOLATION; else process.env.OMP_KIT_ISOLATION = value;
			const result = await fixture.read();
			expect(result.code).toBe(0);
			if (result.code !== 0) throw Error("next failed");
			expect(result.data.next_action?.station).toBe("sweep");
			const rendered = formatNext(result.data);
			expect(rendered).toContain("NEXT sweep:");
			expect(rendered).toContain(expected);
			expect(rendered).not.toContain(absent);
			expect(rendered).toContain("omp-kit doctor --scope dicklesworthstone --json");
			expect(rendered).toContain("omp-kit tools update ovnfs --plan --json");
			expect(rendered).toContain("omp-kit doctor --scope isolation --json");
			if (value === "shared") expect(rendered).toContain("stale-claims");
			expect(JSON.stringify(NEXT_DATA_SCHEMA)).toContain('"sweep"');
		}
	} finally {
		if (previous === undefined) delete process.env.OMP_KIT_ISOLATION; else process.env.OMP_KIT_ISOLATION = previous;
		fixture.tmp.cleanup();
	}
});

test("one ready bead prints claim, never sweep", async () => {
	const fixture = dryQueueFixture(["demo-ready"]);
	try {
		const result = await fixture.read();
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("next failed");
		expect(result.data.next_action?.station).toBe("claim");
		expect(result.data.next_action?.bead).toBe("demo-ready");
		expect(formatNext(result.data)).toContain("NEXT claim [building]:");
		expect(formatNext(result.data)).not.toContain("NEXT sweep:");
	} finally { fixture.tmp.cleanup(); }
});

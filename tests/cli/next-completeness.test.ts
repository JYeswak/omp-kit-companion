import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { NEXT_RESULT_DATA_SCHEMA, type Adapters, type Observation } from "../../src/next.ts";
import { validateJsonSchema } from "../../src/mcp-apply.ts";
import type { RunResult } from "../../src/kitlib/run.ts";

const { command, next, readyWithContinuation } = await import(process.env.NEXT_COMPLETENESS_MODULE ?? "../../src/next.ts");

const known = (value: unknown): Observation => ({ status: "KNOWN", source: "fixture snapshot", value });
const unknown = (source: string, reason: string): Observation => ({ status: "UNKNOWN", value: null, source, reason });
function adapters(issues: Observation): Adapters {
	return {
		issues: async () => issues,
		ready: async () => known([]),
		cycles: async () => known([]),
		blocked: async () => known([]),
		triage: async () => known({ triage: { quick_wins: [], recommendations: [] } }),
		git: async () => known({ ahead: 0, head: "a".repeat(40), parent: "a".repeat(40) }),
		changes: async () => known({ paths: [], diffText: "" }),
		acks: async () => known([]),
		scratch: async () => known({ data: { sessions: [] } }),
		pulse: async () => known({}),
		sitrep: async () => known({}),
	};
}
function fixture() {
	const tmp = ownedTmp("next-completeness");
	const repo = join(tmp.path, "repo");
	mkdirSync(join(repo, ".omp"), { recursive: true });
	mkdirSync(join(repo, "plan"), { recursive: true });
	writeFileSync(join(repo, ".omp", "plan.toml"), '[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\n');
	writeFileSync(join(repo, "plan", "PLAN.md"), "# Work plan\n");
	const gitRun = async (argv: readonly string[]): Promise<RunResult> => {
		const stdout = new TextEncoder().encode(argv[0] === "git" ? `${realpathSync(repo)}\n` : "");
		return { rc: argv[0] === "git" ? 0 : 1, stdout, stderr: new Uint8Array(), timed_out: false, truncated: false,
			elapsed_s: 0, killed: false, total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0,
			stream_dropped_bytes: 0, sink_error: null };
	};
	return { tmp, repo, runtime: { run: gitRun, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") } };
}
function expectStopped(result: any, reason: RegExp) {
	expect(result.code).toBe(3);
	expect(result.errors?.[0]?.code).toBe("UNKNOWN");
	expect(result.errors?.[0]?.message).toMatch(/UNKNOWN/);
	expect(result.errors?.[0]?.message).toMatch(reason);
	expect(result.data.stage).toBe("UNKNOWN");
	expect(result.data.next_action).toBeNull();
	expect("actions" in result.data).toBe(false);
	expect(result.commands).toEqual([]);
	expect(validateJsonSchema(result.data, NEXT_RESULT_DATA_SCHEMA)).toEqual([]);
	expect(validateJsonSchema({ ...result.data, actions: [] }, NEXT_RESULT_DATA_SCHEMA).length).toBeGreaterThan(0);
}

test("command treats total_truncated output as UNKNOWN, never a complete empty list", async () => {
	const adapter = command("fixture", () => [], JSON.parse, { which: () => "/fixture", run: async () => ({
		rc: 0, timed_out: false, truncated: false, total_truncated: true,
		stdout: new TextEncoder().encode("[]"), stderr: new Uint8Array(),
		elapsed_s: 0, killed: false, captured_bytes: 2, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null,
	} as RunResult) });
	const observation = await adapter({ repo: "/stock", agent: null });
	expect(observation.status).toBe("UNKNOWN");
	expect(observation.value).toBeNull();
	if (observation.status === "UNKNOWN") expect(observation.reason).toContain("output truncated");
});

test("next stops with explicit UNKNOWN reason on installed .239 tracker truncation", async () => {
	const f = fixture();
	try {
		const result = await next({ role: "worker", repo: f.repo, agent: "Seat", kitVersion: "fixture" },
			adapters(unknown("br list --all --json", "output truncated")), f.runtime);
		expectStopped(result, /output truncated/);
	} finally { f.tmp.cleanup(); }
});

test("next stops with explicit UNKNOWN reason on no-plan 50-row ready fallback", async () => {
	const f = fixture();
	try {
		const reason = "partial native ready response: legacy array hit 50 rows; bounded continuation required before concluding readiness";
		const result = await next({ role: "worker", repo: f.repo, agent: "Seat", kitVersion: "fixture" },
			adapters(unknown("br ready --limit 50", reason)), f.runtime);
		expectStopped(result, /partial native ready response: legacy array hit 50 rows/);
	} finally { f.tmp.cleanup(); }
});

const legacyReadyRow = (i: number) => ({ id: `legacy-ready-${i}`, status: "open", priority: 2, labels: [] });
async function fakeReadyRead(rowsForLimit: (limit: string) => unknown, calls: string[]) {
	return async (args: string[], parse: (text: string) => unknown): Promise<Observation> => {
		const limit = args[args.indexOf("--limit") + 1] ?? "";
		calls.push(limit);
		const text = JSON.stringify(rowsForLimit(limit));
		try { return known(parse(text)); }
		catch (error) { return unknown(args.join(" "), error instanceof Error ? error.message : String(error)); }
	};
}

test("legacy 50-row ready page continues with the unbounded brief query and keeps all rows", async () => {
	const page50 = Array.from({ length: 50 }, (_, i) => legacyReadyRow(i));
	const page51 = [...page50, legacyReadyRow(50)];
	const calls: string[] = [];
	const read = await fakeReadyRead(limit => limit === "0" ? page51 : page50, calls);
	const result = await readyWithContinuation(read, ["ready", "--brief"], 50);
	expect(result.status).toBe("KNOWN");
	if (result.status === "KNOWN") expect(result.value as unknown[]).toHaveLength(51);
	expect(calls).toEqual(["50", "0"]);
});

test("legacy ready continuation fails closed on a truncated continuation or has_more envelope", async () => {
	const page50 = Array.from({ length: 50 }, (_, i) => legacyReadyRow(i));
	const calls: string[] = [];
	const truncated = await readyWithContinuation(await fakeReadyRead(limit => limit === "0" ? null : page50, calls).then(read => (args, parse) =>
		args[args.indexOf("--limit") + 1] === "0" ? Promise.resolve(unknown(args.join(" "), "output truncated")) : read(args, parse)), ["ready", "--brief"], 50);
	expect(truncated.status).toBe("UNKNOWN");
	const hasMore = await readyWithContinuation(await fakeReadyRead(limit => limit === "0"
		? { issues: page50, has_more: true } : page50, []), ["ready", "--brief"], 50);
	expect(hasMore.status).toBe("UNKNOWN");
	if (hasMore.status === "UNKNOWN") expect(hasMore.reason).toContain("has_more is true");
});

test("complete empty producer keeps established exit 0 outcome with the sweep action", async () => {
	const f = fixture();
	try {
		const plan = "# Work plan\n";
		const planSha = new Bun.CryptoHasher("sha256").update(plan).digest("hex");
		writeFileSync(join(f.repo, "plan", "PLAN.md"), plan);
		writeFileSync(join(f.repo, ".omp", "plan.toml"),
			'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n' +
			'[land]\nci_mode = "github"\nland_route = "pr-ci"\n');
		writeFileSync(join(f.repo, ".omp", "adoption.json"), JSON.stringify({ schema: 1, plan_name: "demo",
			plan_path: "plan/PLAN.md", plan_sha256: planSha, missions: ["demo"], scope_labels: [],
			land: { ci_mode: "github", land_route: "pr-ci", decision_path: null, decision_id: null } }));
		const row = { id: "demo-assigned", status: "open", assignee: "OtherSeat", labels: ["mission:demo"],
			external_ref: "demo:assigned", priority: 2, acceptance_criteria: "", description: "" };
		const result = await next({ role: "worker", repo: f.repo, agent: "Seat", kitVersion: "fixture" },
			adapters(known([row])), {
				...f.runtime,
				run: async (argv: readonly string[]) => {
					if (argv[0] === "git") return f.runtime.run(argv);
					if (argv.includes("--admit")) {
						const text = JSON.stringify({ data: { admission: { verdict: "PASS", diagnostics: [],
							binding: { receipt_sha256: "b".repeat(64), plan_sha256: planSha, projection: [{ id: row.id }] } } } });
						return { rc: 0, stdout: new TextEncoder().encode(text), stderr: new Uint8Array(), timed_out: false,
							truncated: false, elapsed_s: 0, killed: false, total_truncated: false, captured_bytes: text.length,
							streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
					}
					return { rc: 1, stdout: new Uint8Array(), stderr: new Uint8Array(), timed_out: false, truncated: false,
						elapsed_s: 0, killed: false, total_truncated: false, captured_bytes: 0, streamed_bytes: 0,
						stream_dropped_bytes: 0, sink_error: null };
				},
			});
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("complete empty producer did not keep exit 0");
		expect(result.data.stage).toBe("beads graded and admitted");
		expect(result.data.next_action?.station).toBe("sweep");
		expect(result.data.actions).toEqual([result.data.next_action]);
		expect(result.warnings.join("\n")).not.toMatch(/UNKNOWN producer/);
		expect(validateJsonSchema(result.data, NEXT_RESULT_DATA_SCHEMA)).toEqual([]);
	} finally { f.tmp.cleanup(); }
});

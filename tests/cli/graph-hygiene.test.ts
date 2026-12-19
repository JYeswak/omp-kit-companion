import { expect, test } from "bun:test";
import { buildReport, type HygieneCall } from "../../src/graph-hygiene.ts";

const NOW = Date.parse("2026-12-19T02:00:00Z");
const encoder = new TextEncoder();
const encode = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));
const EMPTY = new Uint8Array();

const issues = {
	issues: [
		{ id: "fx-loose-a", status: "open", labels: ["goal:alpha"], assignee: null, dependency_count: 0, dependent_count: 0 },
		{ id: "fx-loose-b", status: "open", labels: ["goal:alpha"], assignee: null, dependency_count: 0, dependent_count: 0 },
		{ id: "fx-loose-c", status: "open", labels: ["goal:beta"], assignee: null, dependency_count: 0, dependent_count: 0 },
		{ id: "fx-edged", status: "open", labels: ["goal:alpha"], assignee: null, dependency_count: 1, dependent_count: 0 },
		{ id: "fx-planned", status: "open", labels: ["goal:alpha", "plan:chief2"], assignee: null, dependency_count: 0, dependent_count: 0 },
		{ id: "fx-stale-a", status: "open", labels: ["goal:alpha"], assignee: "Alice", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-stale-b", status: "open", labels: ["goal:beta"], assignee: "Bob", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-busy", status: "in_progress", labels: ["goal:alpha"], assignee: "Carol", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-held", status: "open", labels: ["goal:alpha"], assignee: "Dave", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-committed", status: "open", labels: ["goal:beta"], assignee: "Erin", dependency_count: 1, dependent_count: 0 },
	],
};
const holds = { ok: true, data: { holds: [{ holder: "Dave", path: "src/x.ts", until: NOW + 600_000, exclusive: true }] } };
const triage = {
	triage: {
		recommendations: [
			{ id: "fx-busy", status: "in_progress", labels: ["goal:alpha"] },
			{ id: "fx-edged", status: "open", labels: ["goal:alpha"] },
			{ id: "fx-loose-c", status: "open", labels: ["goal:beta"] },
		],
	},
};

const run: HygieneCall = async (argv) => {
	const line = argv.join(" ");
	if (line.includes("robot-triage")) return { rc: 0, stdout: encode(triage), stderr: EMPTY };
	if (line.includes("reservations")) return { rc: 0, stdout: encode(holds), stderr: EMPTY };
	if (argv.includes("list")) return { rc: 0, stdout: encode(issues), stderr: EMPTY };
	if (argv.includes("log")) {
		const committed = line.includes("Bead: fx-committed");
		return { rc: 0, stdout: encoder.encode(committed ? "abc123\n" : ""), stderr: EMPTY };
	}
	return { rc: 127, stdout: EMPTY, stderr: encoder.encode(`unexpected ${line}`) };
};

test("GRAPHHYGIENE1: the hygiene report lists exactly the 3 loose and 2 stale fixture beads and a claimable bv pick per goal", async () => {
	const report = await buildReport("/repo", run, { nowMs: NOW });
	expect(report.warnings).toEqual([]);
	expect(report.goals.map((goal) => goal.goal)).toEqual(["alpha", "beta"]);

	const alpha = report.goals[0]!;
	expect(alpha.loose.sort()).toEqual(["fx-loose-a", "fx-loose-b"]);
	expect(alpha.stale).toEqual([{ id: "fx-stale-a", assignee: "Alice" }]);
	expect(alpha.pick).toEqual({ id: "fx-busy", status: "in_progress", claimable: false });

	const beta = report.goals[1]!;
	expect(beta.loose).toEqual(["fx-loose-c"]);
	expect(beta.stale).toEqual([{ id: "fx-stale-b", assignee: "Bob" }]);
	expect(beta.pick).toEqual({ id: "fx-loose-c", status: "open", claimable: true });

	expect(report.summary).toEqual({ goals: 2, loose: 3, stale: 2, unclaimable_picks: 1 });
});

test("GRAPHHYGIENE1 planted: a fixture bead with one dependency edge or a plan label must not be reported loose; the test fails if it is", async () => {
	const report = await buildReport("/repo", run, { nowMs: NOW });
	const loose = report.goals.flatMap((goal) => goal.loose);
	expect(loose).not.toContain("fx-edged");
	expect(loose).not.toContain("fx-planned");
	expect(loose).toHaveLength(3);
});

import { expect, test } from "bun:test";
import { buildReport, repairAssignments, type HygieneCall, type HygieneReport } from "../../src/graph-hygiene.ts";

const NOW = Date.parse("2026-12-19T02:00:00Z");
const encoder = new TextEncoder();
const encode = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));
const EMPTY = new Uint8Array();

const issues = {
	issues: [
		{ id: "fx-stale-a", status: "open", labels: ["goal:alpha"], assignee: "Alice", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-stale-b", status: "open", labels: ["goal:beta"], assignee: "Bob", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-busy", status: "in_progress", labels: ["goal:alpha"], assignee: "Carol", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-held", status: "open", labels: ["goal:alpha"], assignee: "Dave", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-committed", status: "open", labels: ["goal:beta"], assignee: "Erin", dependency_count: 1, dependent_count: 0 },
	],
};
const holds = { ok: true, data: { holds: [{ holder: "Dave", path: "src/x.ts", until: NOW + 600_000, exclusive: true }] } };

function recordingRun(calls: string[][]): HygieneCall {
	return async (argv) => {
		calls.push([...argv]);
		const line = argv.join(" ");
		if (line.includes("robot-triage")) return { rc: 0, stdout: encode({ triage: { recommendations: [] } }), stderr: EMPTY };
		if (line.includes("reservations")) return { rc: 0, stdout: encode(holds), stderr: EMPTY };
		if (argv.includes("list")) return { rc: 0, stdout: encode(issues), stderr: EMPTY };
		if (argv.includes("log")) {
			return { rc: 0, stdout: encoder.encode(line.includes("Bead: fx-committed") ? "abc123\n" : ""), stderr: EMPTY };
		}
		if (argv.includes("update") || (argv[0] === "br" && line.includes("comments add"))) {
			return { rc: 0, stdout: encode([{ id: argv.at(-2) ?? "" }]), stderr: EMPTY };
		}
		return { rc: 127, stdout: EMPTY, stderr: encoder.encode(`unexpected ${line}`) };
	};
}

test("GRAPHHYGIENE1 repair: --repair releases the 2 stale fixture assignments and comments the prior assignee on each", async () => {
	const calls: string[][] = [];
	const run = recordingRun(calls);
	const report = await buildReport("/repo", run, { nowMs: NOW });
	const outcome = await repairAssignments(report, run, "AmberHeron");

	expect(outcome.failed).toEqual([]);
	expect(outcome.released.map((row) => row.id).sort()).toEqual(["fx-stale-a", "fx-stale-b"]);
	const updates = calls.filter((argv) => argv.includes("update"));
	expect(updates.map((argv) => argv[argv.indexOf("update") + 1]).sort()).toEqual(["fx-stale-a", "fx-stale-b"]);
	for (const update of updates) expect(update[update.indexOf("--assignee") + 1]).toBe("");
	const comments = calls.filter((argv) => argv.includes("comments"));
	expect(comments).toHaveLength(2);
	expect(comments.some((argv) => argv.join(" ").includes("held by Alice"))).toBe(true);
	expect(comments.some((argv) => argv.join(" ").includes("held by Bob"))).toBe(true);
});

test("GRAPHHYGIENE1 repair planted: a bead that is in_progress, reserved or committed is never released; the test fails if it is", async () => {
	const calls: string[][] = [];
	const run = recordingRun(calls);
	const report = await buildReport("/repo", run, { nowMs: NOW });
	await repairAssignments(report, run, "AmberHeron");

	const touched = calls.filter((argv) => argv.includes("update")).map((argv) => argv[argv.indexOf("update") + 1]);
	for (const guarded of ["fx-busy", "fx-held", "fx-committed"]) expect(touched).not.toContain(guarded);

	const empty: HygieneReport = { ...report, goals: report.goals.map((goal) => ({ ...goal, stale: [] })) };
	const none = await repairAssignments(empty, run, "AmberHeron");
	expect(none.released).toEqual([]);
	expect(calls.filter((argv) => argv.includes("update"))).toHaveLength(2);
});

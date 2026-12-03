import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp, cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { runFixture } from "../cli/fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const project = ownedTmp("synthetic-abort-verdict").path;
const scenarios = await Bun.file(join(import.meta.dir, "scenarios.json")).json();
const index = scenarios.findIndex((scenario: { id: string }) => scenario.id === "jsonl-aggregate-fire");
if (index < 0) throw new Error("missing jsonl interruption scenario");
const rule = scenarios[index].rule;
const tool = scenarios[index].turns.find((turn: { tool?: { name: string } }) => turn.tool?.name === "read").tool;
const call = { event: "call", id: "read_1", timestamp: 1, name: "read", args: tool.args };
const stop = { event: "stop", timestamp: 1, reason: "aborted", error: `TTSR matched rule: ${rule}` };
const result = {
	event: "result", id: call.id, isError: true,
	content: [{ type: "text", text: `Tool execution was aborted: TTSR matched rule: ${rule}` }],
	details: { __synthetic: true, source: "assistant_stop_aborted", executed: false },
};
function verdict(rows: unknown[], messages: unknown[] = []): string {
	mkdirSync(join(project, ".beads"), { recursive: true });
	writeFileSync(join(project, ".beads/issues.jsonl"), '{"id":"example","status":"open","labels":[]}\n');
	writeFileSync(join(project, ".omp-kit-tool-events.jsonl"), [...rows, { event: "end" }].map(row => JSON.stringify(row)).join("\n") + "\n");
	const log = join(project, "requests.jsonl");
	writeFileSync(log, [0, 1, 2].map(n => JSON.stringify({ main: true, body: { messages: n === 2 ? [{ role: "user", content: `rule="${rule}"` }, ...messages] : [{ role: "user", content: "go" }] } })).join("\n") + "\n");
	const run = runFixture([process.execPath, join(import.meta.dir, "lib.mjs"), "verdict", String(index), log, project, "0"], { cwd: root, label: "synthetic-abort-verdict" });
	if (run.rc !== 0) throw new Error(Buffer.from(run.stderr).toString());
	return Buffer.from(run.stdout).toString().trim();
}
test("coalesced SSE synthetic abort is not tool execution", () => {
	expect(verdict([call, stop, result])).toBe("ok");
	expect(verdict([call, stop, result], [{ role: "tool", tool_call_id: call.id, content: result.content[0].text }])).toBe("ok");
});
test("abort prose cannot disguise real or unclassified results", () => {
	for (const planted of [
		{ ...result, details: undefined },
		{ ...result, details: { ...result.details, executed: true } },
		{ ...result, details: { ...result.details, __synthetic: false } },
		{ ...result, details: { ...result.details, source: "other" } },
		{ ...result, isError: false },
		{ ...result, content: [{ type: "text", text: "Tool execution was aborted: TTSR matched rule: another-rule" }] },
		{ ...result, content: [...result.content, { type: "image", data: "unclassified" }] },
	]) expect(verdict([call, stop, planted])).toMatch(/^FAIL:.*interruption/);
	expect(verdict([call, stop, result, { event: "execution", id: call.id }])).toMatch(/^FAIL:.*interruption/);
	expect(verdict([call, stop], [{ role: "tool", tool_call_id: call.id, content: result.content[0].text }])).toMatch(/^FAIL:.*interruption/);
	expect(verdict([call, stop, result], [{ role: "tool", tool_call_id: call.id, content: result.content[0].text + " changed" }])).toMatch(/^FAIL:.*interruption/);
	expect(verdict([call, stop, { ...result, id: "other" }, { event: "result", id: call.id }])).toMatch(/^FAIL:.*interruption/);
});
const turn1start = { event: "turn_start", turn: 1 };
const turn1end = { event: "turn_end", turn: 1, calls: [{ id: call.id, name: call.name, args: call.args }], empty: false, reason: "toolUse", error: null, contentArray: true, results: [{ id: call.id, error: true, text: result.content[0].text }] };
const trigger = { event: "trigger", rules: [rule] };
const turn2start = { event: "turn_start", turn: 2 };
const abortStop = { event: "stop", timestamp: 8, reason: "aborted", error: `TTSR matched rule: ${rule}` };
const turn2end = { event: "turn_end", turn: 2, calls: [], empty: true, reason: "aborted", error: `TTSR matched rule: ${rule}`, contentArray: true, results: [] };
const runEnd = { event: "agent_end" };
const modernRows = [turn1start, call, trigger, result, turn1end, turn2start, abortStop, turn2end, runEnd];
const modernWire = [{ role: "tool", tool_call_id: call.id, content: result.content[0].text }];
const newResult = {
	event: "result", id: call.id, isError: true,
	content: [{ type: "text", text: `Tool was not executed because the run was aborted: TTSR matched rule: ${rule}.` }],
	details: {},
};
const newRows = [turn1start, call, trigger, newResult, { ...turn1end, results: [{ id: call.id, error: true, text: newResult.content[0].text }] }, turn2start, abortStop, turn2end, runEnd];
const newWire = [{ role: "tool", tool_call_id: call.id, content: newResult.content[0].text }];
test("native cycle pairing accepts the real 19.4.1 bg_336 shape", () => {
	expect(verdict(modernRows, modernWire)).toBe("ok");
});
test("modern pairing rejects openai-legacy rows, extra actions and broken pairs", () => {
	const cases: unknown[][] = [
		[turn1start, call, trigger, result, { ...turn1end, calls: [] }, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, { ...turn1end, reason: "stop" }, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, { ...turn1end, reason: null }, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, { ...turn1end, calls: [...turn1end.calls, { id: "other", name: call.name, args: call.args }] }, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, turn1end, turn2start, abortStop, turn2end, runEnd, { ...turn1end, turn: 5 }],
		[turn1start, call, trigger, result, turn1end, turn2start, { ...abortStop, error: "other" }, turn2end, runEnd],
		[turn1start, call, trigger, result, turn1end, turn2start, abortStop, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, turn1end, runEnd, turn2start, abortStop, turn2end],
		[turn1start, call, trigger, result, turn1end, turn2start, abortStop, { ...turn2end, reason: "stop" }, runEnd],
		[turn1start, call, trigger, result, turn1end, turn2start, abortStop, { ...turn2end, empty: false }, runEnd],
		[turn1start, call, trigger, result, turn1end, turn2start, abortStop, { ...turn2end, error: null }, runEnd],
		[turn1start, call, trigger, result, turn1end, turn2start, abortStop, trigger, turn2end, runEnd],
		[turn1start, call, trigger, result, turn1end, { event: "execution", id: call.id }, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, { ...result, id: "other" }, { ...turn1end, calls: [{ id: "other", name: call.name, args: call.args }] }, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, turn1end, turn2start, abortStop, { ...turn2end, turn: 3 }, runEnd],
		[call, trigger, result, turn1end, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, turn1end, { ...turn2start, turn: 3 }, abortStop, { ...turn2end, turn: 3 }, runEnd],
		[turn1start, call, { ...trigger, rules: ["other-rule"] }, result, turn1end, turn2start, abortStop, turn2end, runEnd],
		[turn1start, call, trigger, result, { ...turn1end, error: "early" }, turn2start, abortStop, turn2end, runEnd],
	];
	for (const rows of cases) expect(verdict(rows, modernWire)).toMatch(/^FAIL:.*interruption/);
	const continued = [...modernRows, { event: "turn_start", turn: 0 }, { event: "turn_end", turn: 0, calls: [], empty: false, reason: "stop", error: null }];
	expect(verdict(continued, modernWire)).toBe("ok");
	expect(verdict(modernRows, [])).toMatch(/^FAIL:.*interruption/);
	expect(verdict(modernRows, [...modernWire, ...modernWire])).toMatch(/^FAIL:.*interruption/);
	expect(verdict(modernRows, [{ role: "tool", tool_call_id: call.id, content: result.content[0].text + " changed" }])).toMatch(/^FAIL:.*interruption/);
});
test("modern pairing accepts the actual empty-details carrier and pinned terminal bindings", () => {
	expect(verdict(newRows, newWire)).toBe("ok");
	const shaped = [
		[[turn1start, call, trigger, { ...newResult, details: { extra: 1 } }, { ...turn1end, results: [{ id: call.id, error: true, text: newResult.content[0].text }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, { ...newResult, isError: false }, { ...turn1end, results: [{ id: call.id, error: true, text: newResult.content[0].text }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, { ...result, details: {} }, turn1end, turn2start, abortStop, turn2end, runEnd], modernWire],
		[[turn1start, call, trigger, { ...newResult, content: [{ type: "text", text: newResult.content[0].text.slice(0, -1) }] }, { ...turn1end, results: [{ id: call.id, error: true, text: newResult.content[0].text.slice(0, -1) }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, { ...newResult, content: [{ type: "text", text: newResult.content[0].text + "!" }] }, { ...turn1end, results: [{ id: call.id, error: true, text: newResult.content[0].text + "!" }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, newResult, { ...turn1end, results: [{ id: call.id, error: true, text: result.content[0].text }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, newResult, { ...turn1end, results: [{ id: "other", error: true, text: newResult.content[0].text }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, newResult, { ...turn1end, results: [{ id: call.id, error: false, text: newResult.content[0].text }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, newResult, { ...turn1end, results: [{ id: call.id, error: true, text: newResult.content[0].text }, { id: call.id, error: true, text: newResult.content[0].text }] }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, newResult, { ...turn1end, results: null }, turn2start, abortStop, turn2end, runEnd], newWire],
		[[turn1start, call, trigger, result, turn1end, turn2start, abortStop, { ...turn2end, results: [{ id: call.id, error: true, text: result.content[0].text }] }, runEnd], modernWire],
		[[turn1start, call, trigger, result, turn1end, turn2start, abortStop, { ...turn2end, contentArray: false }, runEnd], modernWire],
		[[turn1start, call, trigger, result, turn1end, trigger, turn2start, abortStop, turn2end, runEnd], modernWire],
		[[turn1start, call, trigger, result, turn1end, { ...result, id: call.id }, turn2start, abortStop, turn2end, runEnd], modernWire],
		[[turn1start, call, trigger, result, turn1end, abortStop, turn2start, abortStop, turn2end, runEnd], modernWire],
	];
	for (const [rows, wire] of shaped) expect(verdict(rows, wire)).toMatch(/^FAIL:.*interruption/);
});
test("turn rows alone never select the new arm; dual claims refuse", () => {
	const legacyStop = { ...abortStop, timestamp: 1 };
	const legacyRows = [turn1start, call, trigger, result, { ...turn1end, calls: [], results: null }, turn2start, legacyStop, { ...turn2end, results: null, contentArray: false }, runEnd];
	expect(verdict(legacyRows, modernWire)).toBe("ok");
	const dualRows = [turn1start, call, trigger, result, turn1end, turn2start, legacyStop, turn2end, runEnd];
	expect(verdict(dualRows, modernWire)).toMatch(/^FAIL:.*interruption/);
});
test("strict legacy no-result fire passes with generic turn hooks", () => {
	const oldStop = { ...abortStop, timestamp: 1 };
	const oldFireRows = [turn1start, call, trigger, { ...turn1end, calls: [], results: null }, turn2start, oldStop, { ...turn2end, results: null, contentArray: false }, runEnd];
	expect(verdict(oldFireRows, [])).toBe("ok");
	expect(verdict([...oldFireRows, { event: "execution", id: call.id }], [])).toMatch(/^FAIL:.*interruption/);
});
test("failure tails include mock OMP stderr and transcript within fixed bounds", () => {
	const output = join(project, "out-failed.txt");
	const log = join(project, "log-failed.jsonl");
	mkdirSync(project, { recursive: true });
	writeFileSync(output, "old output\n".repeat(2000) + "MOCK_OMP_ERROR: connection closed\n");
	writeFileSync(log, Array.from({ length: 100 }, (_, n) => JSON.stringify({ mock_request: n })).join("\n") + "\n");
	const run = runFixture([process.execPath, join(import.meta.dir, "lib.mjs"), "failure-tail", log, output], { cwd: root, label: "live-failure-tail" });
	expect(run.rc).toBe(0);
	const diagnostic = Buffer.from(run.stderr).toString();
	expect(diagnostic).toContain("MOCK_OMP_ERROR: connection closed");
	expect(diagnostic).toContain('"mock_request":99');
	expect(diagnostic).not.toContain('"mock_request":0}');
	expect(diagnostic.length).toBeLessThan(3400);
	expect(diagnostic.split("\n").length).toBeLessThanOrEqual(85);
});
afterAll(() => cleanupAllOwnedTmp());

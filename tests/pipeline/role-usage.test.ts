/**
 * parseRoleUsage reads omp 19.4.4's json stream: usage rides on the assistant
 * message_end as message.usage.totalTokens and is repeated by turn_end and
 * agent_end, so it is summed once per assistant message.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import type * as PipelineExports from "../../src/bead-pipeline.ts";

type PipelineModule = typeof PipelineExports;
const { parseRoleUsage } = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const usage = (totalTokens: number) => ({ input: totalTokens - 9, output: 2, cacheRead: 3, cacheWrite: 4, totalTokens, cost: { total: 0.5 } });
const assistant = (totalTokens: number) => ({ role: "assistant", content: [{ type: "text", text: "ok" }], usage: usage(totalTokens) });
const stream = (events: unknown[]): string => `${events.map((e) => JSON.stringify(e)).join("\n")}\nplain log line\n`;

test("omp-19-4-4-shape: one assistant message_end repeated on turn_end and agent_end counts once", () => {
	const message = assistant(196283);
	const out = parseRoleUsage(stream([
		{ type: "agent_start" },
		{ type: "message_end", message: { role: "user", content: [{ type: "text", text: "go" }] } },
		{ type: "message_end", message },
		{ type: "turn_end", message, toolResults: [] },
		{ type: "agent_end", messages: [message] },
	]));
	expect(out).toEqual({ calls: 1, tokens: 196283, uncachedTokens: 196280 });
});

test("omp-19-4-4-shape: two assistant messages sum their totals", () => {
	const out = parseRoleUsage(stream([
		{ type: "message_end", message: assistant(100) },
		{ type: "turn_end", message: assistant(100), toolResults: [] },
		{ type: "message_end", message: assistant(250) },
		{ type: "turn_end", message: assistant(250), toolResults: [] },
	]));
	expect(out).toEqual({ calls: 2, tokens: 350, uncachedTokens: 344 });
});

test("a stream with no usage reads unknown, not zero", () => {
	expect(parseRoleUsage("plain\n")).toEqual({ calls: null, tokens: null, uncachedTokens: null });
});

test("incomplete, inconsistent, and mixed usage reads unknown, not zero", () => {
	for (const incomplete of [
		{ type: "message_end", message: { role: "assistant", usage: { ...usage(100), cacheWrite: undefined } } },
		{ type: "message_end", message: { role: "assistant", usage: { ...usage(100), cacheRead: -3 } } },
		{ type: "message_end", usage: { tokens: 100 } },
	]) {
		const out = parseRoleUsage(stream([{ type: "message_end", message: assistant(250) }, incomplete]));
		expect(out.tokens).toBe(350);
		expect(out.uncachedTokens).toBeNull();
	}
	const unmetered = parseRoleUsage(stream([{ type: "message_end", message: assistant(250) }, { message_end: {} }]));
	expect(unmetered.uncachedTokens).toBeNull();
	const zero = { role: "assistant", usage: { input: 0, output: 0, cacheRead: 20, cacheWrite: 0, totalTokens: 20 } };
	expect(parseRoleUsage(stream([{ type: "message_end", message: zero }]))).toEqual({ calls: 1, tokens: 20, uncachedTokens: 0 });
});

test("a damaged canonical end cannot discount usage revealed by intact terminal copies", () => {
	const first = assistant(250);
	const second = assistant(400);
	const end = { type: "message_end", message: first };
	for (const broken of [
		JSON.stringify({ type: "message_end", message: null, usage: { calls: 1 } }),
		'{"type":"message_end","message":',
		"",
	]) {
		const damaged = `${JSON.stringify(end)}\n${broken}\n${stream([
			{ type: "turn_end", message: first },
			{ type: "turn_end", message: second },
			{ type: "agent_end", messages: [first, second] },
		])}`;
		expect(parseRoleUsage(damaged)).toEqual({ calls: 2, tokens: 650, uncachedTokens: null });
	}
	expect(parseRoleUsage(stream([end, { type: "message_end", usage: { calls: 0, tokens: 0 } }])))
		.toEqual({ calls: 1, tokens: 250, uncachedTokens: null });
});

test("malformed legacy counters cannot subtract from confirmed raw usage", () => {
	const first = assistant(5_600_000);
	const second = assistant(400);
	const primary = [
		{ type: "message_end", message: first },
		{ type: "message_end", usage: { calls: 1, tokens: 200 } },
		{ type: "message_end", usage: { calls: -2, tokens: -5_600_000 } },
		{ total_tokens: -5_600_000 },
		{ input_tokens: -5_600_000, output_tokens: 2 },
	];
	expect(parseRoleUsage(stream(primary))).toEqual({ calls: 1, tokens: 5_600_200, uncachedTokens: null });
	const withEcho = stream([...primary, { type: "agent_end", messages: [first, second] }]);
	expect(parseRoleUsage(withEcho)).toEqual({ calls: 2, tokens: 5_600_600, uncachedTokens: null });
	expect(parseRoleUsage(stream([{ type: "agent_end", usage: { calls: 2, tokens: 750 } }])))
		.toEqual({ calls: 2, tokens: 750, uncachedTokens: null });
});

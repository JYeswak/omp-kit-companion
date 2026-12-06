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

const usage = (totalTokens: number) => ({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4, totalTokens, cost: { total: 0.5 } });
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
	expect(out).toEqual({ calls: 1, tokens: 196283 });
});

test("omp-19-4-4-shape: two assistant messages sum their totals", () => {
	const out = parseRoleUsage(stream([
		{ type: "message_end", message: assistant(100) },
		{ type: "turn_end", message: assistant(100), toolResults: [] },
		{ type: "message_end", message: assistant(250) },
		{ type: "turn_end", message: assistant(250), toolResults: [] },
	]));
	expect(out).toEqual({ calls: 2, tokens: 350 });
});

test("a stream with no usage reads unknown, not zero", () => {
	expect(parseRoleUsage("plain\n")).toEqual({ calls: null, tokens: null });
});

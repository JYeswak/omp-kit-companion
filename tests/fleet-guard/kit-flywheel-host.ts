import { join } from "node:path";
import type {
	FlywheelContext,
	FlywheelExecOptions,
	FlywheelExecResult,
	FlywheelMessage,
	FlywheelToolCallEvent,
	FlywheelToolCallResult,
	FlywheelToolResultEvent,
} from "../../extensions/kit-flywheel-guard";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

// CLOSEVERDICTQUOTE1 (ompkit-wthzu): a static import cannot work here - the planted-negative run points
// FLYWHEEL_GUARD_MODULE at a copy of the parent extension beside the original, so the specifier is chosen at
// run time. Types above stay static, so the guard's shape is still checked at build.
type GuardModule = typeof import("../../extensions/kit-flywheel-guard");
const guardModule: GuardModule = await import(process.env.FLYWHEEL_GUARD_MODULE ?? "../../extensions/kit-flywheel-guard");
const kitFlywheelGuard = guardModule.default;

export interface FakeHost {
 emit(type: string, event: Record<string, unknown>, ctx: FlywheelContext): Promise<unknown[]>;
 ctx(cwd: string, idle?: boolean): FlywheelContext;
 sent: { message: FlywheelMessage; options?: { deliverAs?: string } }[];
 execs: ExecCall[];
 notices: string[];
 shaped: string[][];
}

export interface ExecCall { command: string; args: string[]; options?: FlywheelExecOptions }
export type Responder = (call: ExecCall) => FlywheelExecResult | Promise<FlywheelExecResult>;
type SessionStartHandler = (event: { type: "session_start" }, ctx: FlywheelContext) => unknown;
type CompactHandler = (event: { type: "session_compact" }, ctx: FlywheelContext) => unknown;
type ToolHandler = (event: FlywheelToolCallEvent, ctx: FlywheelContext) => unknown;
type EndHandler = (event: Record<string, unknown>, ctx: FlywheelContext) => unknown;
type ResultHandler = (event: FlywheelToolResultEvent, ctx: FlywheelContext) => unknown;
type SwitchHandler = (event: { type: "session_switch" }, ctx: FlywheelContext) => unknown;
type AssistantEvent = { message: { content: { type: string; text?: string }[] } };
type AssistantHandler = (event: AssistantEvent, ctx: FlywheelContext) => unknown;
type HostRegistration = ["session_start", SessionStartHandler] | ["session_compact", CompactHandler] | ["tool_call", ToolHandler] | ["tool_execution_start", EndHandler] | ["tool_execution_end", EndHandler] | ["tool_result", ResultHandler] | ["session_switch", SwitchHandler] | ["assistant_message", AssistantHandler];
/** Fake omp host: records handlers, sent messages and every exec the guard makes. */
export async function createFlywheelHost(base: string, opts: { env?: Record<string, string | undefined>; home?: string; respond?: Responder; clock?: () => number; activeTools?: string[] } = {}): Promise<FakeHost> {
	const starts: SessionStartHandler[] = [];
	const compacts: CompactHandler[] = [];
	const tools: ToolHandler[] = [];
	const executionStarts: EndHandler[] = [];
	const ends: EndHandler[] = [];
	const resultHandlers: ResultHandler[] = [];
	const switches: SwitchHandler[] = [];
	const assistantMessages: AssistantHandler[] = [];
	const sent: FakeHost["sent"] = [];
	const execs: ExecCall[] = [];
	const notices: string[] = [];
	const shaped: string[][] = [];
	const full = opts.activeTools === undefined ? undefined : [...opts.activeTools];
	const active = full === undefined ? undefined : [...full];
	const respond: Responder = opts.respond ?? (() => ({ stdout: "", stderr: "not stubbed", code: 127 }));
	const pi = {
		on: (...args: HostRegistration) => {
		if (args[0] === "session_start") {
			starts.push(args[1]);
			return;
		}
		if (args[0] === "session_compact") compacts.push(args[1]);
		else if (args[0] === "tool_execution_start") executionStarts.push(args[1]);
		else if (args[0] === "tool_execution_end") ends.push(args[1]);
		else if (args[0] === "tool_result") resultHandlers.push(args[1]);
		else if (args[0] === "session_switch") switches.push(args[1]);
		else if (args[0] === "assistant_message") assistantMessages.push(args[1]);
		else if (args[0] === "tool_call") tools.push(args[1]);
		},
		sendMessage: (message: FlywheelMessage, options?: { deliverAs?: string }) => void sent.push({ message, options }),
		...(active === undefined || full === undefined ? {} : {
			getAllTools: (): readonly { name: string }[] => full.map((name) => ({ name })),
			getActiveTools: (): readonly string[] => [...active],
			setActiveTools: async (names: readonly string[]): Promise<void> => {
				active.length = 0;
				active.push(...names);
				shaped.push([...names]);
			},
		}),
		exec: async (command: string, args: string[], options?: FlywheelExecOptions) => {
			const call = { command, args, options };
			execs.push(call);
			// Repository discovery is a real read, not tracker fixture data. Gate
			// exports put TMPDIR under var/agent-tmp, activating EXPORTINDEX1 even
			// for fixtures that never needed a git response in a platform TMPDIR.
			if (command === "env" && args.at(-4) === "rev-parse"
				&& args.at(-2) === "--git-dir" && args.at(-1) === "--git-common-dir") {
				const result = await run([command, ...args], {
					cwd: options?.cwd ?? base, deadline_s: fixtureDeadlineS(), max_output_bytes: 65536,
				});
				return { code: result.rc ?? -1, killed: result.killed,
					stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
			}
			return respond(call);
		},
	};
	await kitFlywheelGuard(pi, { env: opts.env ?? {}, home: opts.home ?? join(base, "no-home"),
		...(opts.clock === undefined ? {} : { clock: opts.clock }) });
	const emit = async (type: string, event: Record<string, unknown>, ctx: FlywheelContext): Promise<unknown[]> => {
		const results: unknown[] = [];
		if (type === "session_start") {
			for (const handler of starts) results.push(await handler({ type: "session_start" }, ctx));
		} else if (type === "session_compact") {
			for (const handler of compacts) results.push(await handler({ type: "session_compact" }, ctx));
		} else if (type === "tool_call") {
			for (const handler of tools) results.push(await handler({ ...event, type: "tool_call" }, ctx));
		} else if (type === "tool_execution_start") {
			for (const handler of executionStarts) results.push(await handler({ ...event, type: "tool_execution_start" }, ctx));
		} else if (type === "tool_execution_end") {
			for (const handler of ends) results.push(await handler({ ...event, type: "tool_execution_end" }, ctx));
		} else if (type === "tool_result") {
			for (const handler of resultHandlers) results.push(await handler(event as unknown as FlywheelToolResultEvent, ctx));
		} else if (type === "session_switch") {
			for (const handler of switches) results.push(await handler({ type: "session_switch" }, ctx));
		} else if (type === "assistant_message") {
			for (const handler of assistantMessages) results.push(await handler(event as AssistantEvent, ctx));
		}
		return results;
	};
	const ctx = (cwd: string, idle = true): FlywheelContext =>
		({ cwd, isIdle: () => idle, ui: { notify: (message: string) => void notices.push(message) } });
	return { emit, ctx, sent, execs, notices, shaped };
}

export async function toolCall(h: FakeHost, cwd: string, command: string): Promise<FlywheelToolCallResult | undefined> {
	const [result] = await h.emit("tool_call", { toolCallId: "c1", toolName: "bash", input: { command } }, h.ctx(cwd));
	return result as FlywheelToolCallResult | undefined;
}

export async function bashInput(h: FakeHost, input: Record<string, unknown>): Promise<FlywheelToolCallResult | undefined> {
	const [result] = await h.emit("tool_call", { toolCallId: "c1", toolName: "bash", input }, h.ctx("/repo"));
	return result as FlywheelToolCallResult | undefined;
}

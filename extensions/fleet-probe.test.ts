import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fleetGuard from "./fleet-guard.ts";
import kitSaveGuard, { type SaveGuardApi, type SaveGuardContext } from "./kit-save-guard";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { runSync } from "../src/kitlib/run.ts";

mkdirSync(join(import.meta.dir, "../var/agent-tmp"), { recursive: true });
const owned = ownedTmp("fleet-probe-test", { root: join(import.meta.dir, "../var/agent-tmp") });
const base = realpathSync(owned.path);
afterAll(() => owned.cleanup());

let seq = 0;
function repo(): string {
	const root = join(base, `repo-${process.pid}-${++seq}`);
	mkdirSync(join(root, ".omp"), { recursive: true });
	writeFileSync(join(root, ".omp", "fleet.json"), '{"enabled":true}\n');
	const env = { ...process.env };
	for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
	env.GIT_CONFIG_NOSYSTEM = "1";
	env.GIT_CONFIG_GLOBAL = "/dev/null";
	const child = runSync(["git", "-C", root, "init", "--quiet"], { env, deadline_s: 10 });
	if (child.rc !== 0) throw new Error(Buffer.from(child.stderr).toString());
	return root;
}

const READ_ONLY = ["read", "grep", "glob", "find", "task", "todo", "wait", "web_search"] as const;
const SESSION = "01a15012-af9e-7628-bee6-496084668412";

type SaveHandler = (event: unknown, ctx: SaveGuardContext) => unknown;

function fakeSaveGuard(cwd: string) {
	const handlers = new Map<string, SaveHandler[]>();
	const execCalls: { command: string; args: string[] }[] = [];
	const ctx: SaveGuardContext = {
		cwd,
		sessionManager: { getSessionId: () => "session-1" },
		ui: { notify: () => {} },
	};
	const pi = {
		on(event: string, handler: unknown) {
			handlers.set(event, [...(handlers.get(event) ?? []), handler as SaveHandler]);
		},
		exec: async (command: string, args: string[], options?: { cwd?: string }) => {
			execCalls.push({ command, args });
			if (command === "br" && args.includes("show")) {
				return { code: 0, stdout: JSON.stringify({ id: "fixture-bead", status: "in_progress", assignee: "FixtureOwner" }) };
			}
			const child = runSync([command, ...args], { cwd: options?.cwd, deadline_s: 10 });
			return { stdout: Buffer.from(child.stdout).toString(), code: child.rc ?? 127 };
		},
	} as unknown as SaveGuardApi;
	const emit = async (eventName: string, event: unknown): Promise<unknown[]> => {
		const results: unknown[] = [];
		for (const handler of handlers.get(eventName) ?? []) results.push(await handler(event, ctx));
		return results;
	};
	return { pi, emit, execCalls };
}

async function mountedSaveGuard(cwd: string, probes: { count: number }) {
	const fake = fakeSaveGuard(cwd);
	await kitSaveGuard(fake.pi, {
		readHolds: async () => new Map<string, string>(),
		ledgerRoot: join(base, `ledger-${process.pid}-${++seq}`),
		policyProbe: () => { probes.count += 1; },
	});
	return fake;
}

test("FLEETPROBE1: read-only tool calls never probe fleet policy and leave state unchanged", async () => {
	const root = repo();
	const before = readdirSync(root, { recursive: true }).sort();
	for (const toolName of READ_ONLY) {
		const probes = { count: 0 };
		const fake = await mountedSaveGuard(root, probes);
		const input = toolName === "task" ? { prompt: "x" }
			: toolName === "web_search" ? { query: "x" }
			: toolName === "todo" || toolName === "wait" ? {}
			: { path: join(root, "some-file.txt") };
		const results = await fake.emit("tool_call", {
			type: "tool_call",
			toolCallId: `readonly-${toolName}`,
			toolName,
			input,
		});
		expect({ toolName, results, probes: probes.count }).toEqual({
			toolName,
			results: [undefined],
			probes: 0,
		});
	}
	expect(readdirSync(root, { recursive: true }).sort()).toEqual(before);
});

test("FLEETPROBE1: write, edit and ast_edit with a path probe policy once; bash without a tracker request probes zero times", async () => {
	const root = repo();
	for (const toolName of ["write", "edit", "ast_edit"] as const) {
		const probes = { count: 0 };
		const fake = await mountedSaveGuard(root, probes);
		await fake.emit("tool_call", {
			type: "tool_call",
			toolCallId: `path-${toolName}`,
			toolName,
			input: { path: join(root, `${toolName}.txt`) },
		});
		expect({ toolName, probes: probes.count }).toEqual({ toolName, probes: 1 });
	}
	for (const command of ["echo hello", "git status", "br list --json"]) {
		const probes = { count: 0 };
		const fake = await mountedSaveGuard(root, probes);
		await fake.emit("tool_call", {
			type: "tool_call",
			toolCallId: `bash-${seq++}`,
			toolName: "bash",
			input: { command },
		});
		expect({ command, probes: probes.count }).toEqual({ command, probes: 0 });
	}
});

test("FLEETPROBE1: bash with a br claim probes policy once and records the pending claim", async () => {
	const root = repo();
	const probes = { count: 0 };
	const fake = await mountedSaveGuard(root, probes);
	const toolCallId = "claim-1";
	const command = `br --db '${join(root, ".beads", "beads.db")}' --actor FixtureOwner update fixture-bead --claim`;
	await fake.emit("tool_call", { type: "tool_call", toolCallId, toolName: "bash", input: { command } });
	expect(probes.count).toBe(1);
	probes.count = 0;
	await fake.emit("tool_execution_end", {
		type: "tool_execution_end",
		toolCallId,
		toolName: "bash",
		result: { details: { exitCode: 0 } },
		isError: false,
	});
	expect(fake.execCalls.some((call) => call.command === "br" && call.args.includes("show") && call.args.includes("fixture-bead"))).toBe(true);
});

type GuardHandler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<unknown>;
interface FakeGuardPi {
	handlers: GuardHandler[];
	startups: ((event: unknown, ctx: Record<string, unknown>) => unknown)[];
	setLabel(label: string): void;
	on(event: string, handler: unknown): void;
}

test("FLEETPROBE1: fleet-guard read-only tool calls never probe fleet policy and leave seat state unchanged", async () => {
	const root = repo();
	const probes = { count: 0 };
	const pi: FakeGuardPi = {
		handlers: [],
		startups: [],
		setLabel() {},
		on(event: string, handler: unknown) {
			if (event === "tool_call") this.handlers.push(handler as GuardHandler);
			else if (event === "session_start") this.startups.push(handler as FakeGuardPi["startups"][number]);
		},
	};
	const previous = process.env.OMP_KIT_SCRATCH_ROOTS;
	const previousTmp = process.env.TMPDIR;
	const previousTmpLower = process.env.TMP;
	const previousTemp = process.env.TEMP;
	process.env.OMP_KIT_SCRATCH_ROOTS = join(root, "var", "agent-tmp");
	try {
		await fleetGuard(pi as never, {
			cwd: root,
			pid: process.pid,
			env: {},
			seatScratch: { ledgerPath: join(root, "budgets.json") },
			policyProbe: () => { probes.count += 1; },
		});
		for (const start of pi.startups) {
			await start({}, { cwd: root, sessionManager: { getSessionId: () => SESSION } });
		}
		const treeBefore = readdirSync(root, { recursive: true }).sort();
		probes.count = 0;
		for (const toolName of READ_ONLY) {
			const result = await pi.handlers[0]!(
				{ toolName, toolCallId: `guard-${toolName}`, input: { path: join(root, "some-file.txt") } },
				{ cwd: root, sessionManager: { getSessionId: () => SESSION } },
			);
			expect({ toolName, result, probes: probes.count }).toEqual({ toolName, result: undefined, probes: 0 });
		}
		expect(readdirSync(root, { recursive: true }).sort()).toEqual(treeBefore);
	} finally {
		if (previous === undefined) delete process.env.OMP_KIT_SCRATCH_ROOTS;
		else process.env.OMP_KIT_SCRATCH_ROOTS = previous;
		if (previousTmp === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = previousTmp;
		if (previousTmpLower === undefined) delete process.env.TMP;
		else process.env.TMP = previousTmpLower;
		if (previousTemp === undefined) delete process.env.TEMP;
		else process.env.TEMP = previousTemp;
	}
});

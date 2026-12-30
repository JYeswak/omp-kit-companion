import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { incarnationSync, normalizeStart, probeIncarnationSync, safePid } from "../../src/kitlib/proc.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp, cleanupAllOwnedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const repo = resolve(import.meta.dir, "../..");
const OMP = process.env.OMP_INSTALLED_PATH ?? Bun.which("omp");
if (!OMP) throw new Error("bash timeout tests require an installed OMP on PATH: the proof runs through OMP itself");
const MOCK = join(repo, "tests", "live", "mock-model.mjs");
const MOCK_PROVIDER = "mountwalkmock";
const TOOL_TIMEOUT_SECONDS = 2;
const CALL_DEADLINE_S = 120;

type ProcessRow = { pid: number; ppid: number; pgid: number; start: string; command: string };
type Incarnation = { pid: number; start: string };
type RpcEvent = { type?: string; args?: { command?: string; timeout?: number } };

const roots: OwnedTmp[] = [];
afterEach(() => { for (const temp of roots.splice(0)) temp.cleanup(); });
afterAll(() => cleanupAllOwnedTmp());

function processRows(): ProcessRow[] {
	const result = runFixture(["ps", "-A", "-ww", "-o", "pid=,ppid=,pgid=,lstart=,command="], {
		cwd: process.cwd(), env: { ...process.env, LC_ALL: "C" }, floor_s: 2, label: "BASHGROUP process snapshot" });
	if (result.rc !== 0 || result.truncated)
		throw new Error(`ps failed (rc=${result.rc}, truncated=${result.truncated}): ${Buffer.from(result.stderr).toString()}`);
	return Buffer.from(result.stdout).toString().split(/\r?\n/).flatMap(line => {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$/.exec(line);
		return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), start: normalizeStart(match[4]!), command: match[5]! }] : [];
	});
}

function descendsFrom(row: ProcessRow, ancestorPid: number, rows: readonly ProcessRow[]): boolean {
	let current = row;
	for (let depth = 0; depth < 16; depth++) {
		if (current.ppid === ancestorPid) return true;
		const parent = rows.find(candidate => candidate.pid === current.ppid);
		if (!parent) return false;
		current = parent;
	}
	return false;
}

async function waitFor<T>(description: string, check: () => T | undefined, timeoutMs: number): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = check();
		if (value !== undefined) return value;
		await Bun.sleep(50);
	}
	throw new Error(`BASHGROUP: timed out waiting for ${description} within ${timeoutMs}ms`);
}

function isLive(recorded: Incarnation): boolean {
	return probeIncarnationSync(recorded).state === "live";
}

/** The same survivor detector the control asserts empty: a live incarnation still listed for the recorded start. */
function survivors(records: readonly Incarnation[]): Incarnation[] {
	return records.filter(isLive);
}

function signalPid(pid: number, signal: NodeJS.Signals = "SIGKILL"): boolean {
	try { process.kill(safePid(pid), signal); return true; } catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
		throw error;
	}
}

function makeFixture(scenarioTurns: unknown) {
	const temp = ownedTmp("bash-timeout-group", { root: join(repo, "var", "agent-tmp") });
	roots.push(temp);
	const root = temp.path;
	const home = join(root, "home"), work = join(root, "work"), agent = join(root, "agent");
	for (const dir of [home, work, agent, join(root, "config"), join(root, "cache"), join(root, "data"), join(root, "state"), join(root, "tmp")])
		mkdirSync(dir, { recursive: true });
	const scenario = join(root, "scenario.json"), log = join(root, "requests.jsonl"), portFile = join(root, "port");
	writeFileSync(scenario, JSON.stringify(scenarioTurns));
	writeFileSync(join(agent, "config.yml"), "memory:\n  backend: off\ndisplay:\n  shellVisualization: false\n");
	const stop = new AbortController();
	const mockRunning = run([process.execPath, MOCK], {
		deadline_s: fixtureDeadlineS(60), grace_s: 0.2, cwd: work, stdin: "ignore", signal: stop.signal,
		env: { HOME: home, PATH: process.env.PATH ?? "/usr/bin:/bin", SCEN: scenario, LOG: log, PORTFILE: portFile },
	}).catch(() => undefined);
	const env: Record<string, string> = {
		...process.env, HOME: home, PI_CODING_AGENT_DIR: agent,
		XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
		XDG_DATA_HOME: join(root, "data"), XDG_STATE_HOME: join(root, "state"), TMPDIR: join(root, "tmp"),
		NO_COLOR: "1",
	};
	delete env.OMP_PROFILE; delete env.PI_PROFILE;
	return {
		root, home, work, agent, scenario, log, portFile, env,
		cleanup: async () => { stop.abort(new Error("fixture done")); await mockRunning; temp.cleanup(); },
	};
}

test("bash timeout kills the process group so no child survives with ppid 1", async () => {
	const command = "sh -c 'sleep 600 & wait'";
	const f = makeFixture({ chunk: 1000, turns: [
		{ tool: { name: "bash", args: { command, timeout: TOOL_TIMEOUT_SECONDS } } },
		{ text: "done" },
	] });
	const rpcStop = new AbortController();
	let rpcRunning: Promise<unknown> | undefined;
	const recorded: Incarnation[] = [];
	try {
		const port = await waitFor("mock model port file", () =>
			existsSync(f.portFile) ? readFileSync(f.portFile, "utf8").trim() : undefined, fixtureDeadlineS(15) * 1000);
		writeFileSync(join(f.agent, "models.yml"), `providers:\n  ${MOCK_PROVIDER}:\n    baseUrl: http://127.0.0.1:${port}/v1\n    apiKey: sk-mock\n    api: openai-completions\n    models:\n      - id: mock\n        name: mock\n        supportsTools: true\n        contextWindow: 128000\n        maxTokens: 4096\n`);
		const promptFile = join(f.root, "prompt.jsonl");
		writeFileSync(promptFile, `${JSON.stringify({ id: "bashgroup", type: "prompt", message: "Run the scripted command." })}\n`);
		const events: RpcEvent[] = [];
		const decoder = new TextDecoder();
		let buffer = "";
		// The holder keeps OMP's stdin pipe open after the prompt so only its timeout can end the bash child.
		rpcRunning = run(["/bin/sh", "-c", 'pfile=$1; shift; { cat "$pfile"; sleep 601; } | exec "$@"', "bash-timeout-group", promptFile, OMP!,
			"--mode", "rpc", "--no-session", "--no-title", "--model", `${MOCK_PROVIDER}/mock`, "--approval-mode", "yolo"], {
			deadline_s: fixtureDeadlineS(60), grace_s: 0.2, cwd: f.work, env: f.env, signal: rpcStop.signal,
			on_output: (stream, chunk) => {
				if (stream !== "stdout") return;
				buffer += decoder.decode(chunk, { stream: true });
				for (let index = buffer.indexOf("\n"); index >= 0; index = buffer.indexOf("\n")) {
					const line = buffer.slice(0, index);
					buffer = buffer.slice(index + 1);
					try { events.push(JSON.parse(line) as RpcEvent); } catch {}
				}
			},
		}).catch(() => undefined);
		await waitFor("OMP rpc ready", () => events.find(event => event.type === "ready") ? true : undefined, fixtureDeadlineS(30) * 1000);
		const start = await waitFor("bash tool execution start", () => events.find(event => event.type === "tool_execution_start"), fixtureDeadlineS(30) * 1000);
		expect(start.args?.command).toBe(command);
		expect(start.args?.timeout).toBe(TOOL_TIMEOUT_SECONDS);
		const rpcRow = await waitFor("OMP rpc process row", () => {
			const rows = processRows();
			return rows.find(row => row.command.includes("--mode rpc") && row.command.includes(`${MOCK_PROVIDER}/mock`));
		}, fixtureDeadlineS(10) * 1000);
		const child = await waitFor("background sleep child process", () => {
			const rows = processRows();
			return rows.find(row => /(?:^|\/)sleep\s+600(?:\s|$)/.test(row.command) && descendsFrom(row, rpcRow.pid, rows));
		}, fixtureDeadlineS(15) * 1000);
		const incarnation = incarnationSync(child.pid);
		expect(incarnation).not.toBeNull();
		if (incarnation) recorded.push(incarnation);
		const drainDeadline = Date.now() + fixtureDeadlineS(10) * 1000;
		while (survivors(recorded).length > 0 && Date.now() < drainDeadline) await Bun.sleep(50);
		expect(survivors(recorded)).toEqual([]);
		// OMP was still alive while its deadline killed the child, so kitlib group teardown is not the killer.
		expect(processRows().some(row => row.pid === rpcRow.pid && row.start === rpcRow.start)).toBe(true);
	} finally {
		for (const item of recorded) if (isLive(item)) signalPid(item.pid, "SIGKILL");
		if (rpcRunning) { rpcStop.abort(new Error("rpc done")); await rpcRunning; }
		await f.cleanup();
	}
}, Math.max(CALL_DEADLINE_S * 1000, fixtureDeadlineS(CALL_DEADLINE_S) * 1000));

test("bash timeout planted: a detached sleep the tool did not own is detected as a survivor", async () => {
	const stop = new AbortController();
	const running = run(["/bin/sleep", "600"], {
		deadline_s: fixtureDeadlineS(30), grace_s: 0.2, cwd: repo, stdin: "ignore", signal: stop.signal,
		outlive_parent: true, max_output_bytes: 1024,
	}).catch(() => undefined);
	let incarnation: Incarnation | undefined;
	try {
		const row = await waitFor("detached sleep process", () =>
			processRows().find(candidate => candidate.ppid === process.pid && /(?:^|\/)sleep\s+600(?:\s|$)/.test(candidate.command)),
		fixtureDeadlineS(10) * 1000);
		incarnation = incarnationSync(row.pid) ?? undefined;
		expect(incarnation).toBeDefined();
		if (incarnation) {
			expect(survivors([incarnation])).toEqual([incarnation]);
			expect(isLive(incarnation)).toBe(true);
		}
	} finally {
		stop.abort(new Error("planted done"));
		await running;
		if (incarnation) expect(isLive(incarnation)).toBe(false);
	}
}, Math.max(60_000, fixtureDeadlineS(30) * 1000));

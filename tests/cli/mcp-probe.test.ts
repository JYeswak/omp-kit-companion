import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ERROR_TEXT, judgeResult, ompMcpToolName, parseCallSpec, parseExpectSpec, probeMcpProfiles, RESULT_TEXT_CAP } from "../../src/mcp-probe.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { run } from "../../src/kitlib/run.ts";
import { normalizeStart, probeIncarnationSync, safePid } from "../../src/kitlib/proc.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { ompSourceCacheRoot } from "../../src/omp-source-cache.ts";
import { observeOmpLauncherVersion } from "../../src/paths.ts";

async function cli(argv: string[], options: { cwd: string; env: Record<string, string> }) {
	const result = await run(argv, { ...options, deadline_s: 120 });
	if (result.timed_out || result.truncated) throw new Error("MCP fixture CLI exceeded its execution bound");
	return { exitCode: result.rc, stdout: Buffer.from(result.stdout), stderr: Buffer.from(result.stderr) };
}

const OMP = process.env.OMP_INSTALLED_PATH ?? Bun.which("omp");
if (!OMP) throw new Error("mcp-probe tests require an installed OMP on PATH: the proof runs through OMP itself");
const FAKE = join(import.meta.dir, "mcp-fake-server.ts");
const CLI = join(import.meta.dir, "../../src/cli.ts");
// MCP behavior does not test source installation. Reuse the installed OMP's
// exact-version source cache rather than unpacking ~27,000 files in every HOME.
// The normal resolver still validates that cache against the actual launcher.
const sourceCache = ompSourceCacheRoot(process.env);
const baseEnvironment = { ...process.env, ...(sourceCache ? { OMP_KIT_OMP_SRC_CACHE: sourceCache } : {}) };

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
/** Each server: a fake-server mode, or a mode plus the env values its mcp.json entry carries. */
function fixture(modes: Record<string, string | { mode: string; env: Record<string, string> }>, dotenv?: string) {
	const base = join(import.meta.dir, "../../var/agent-tmp");
	mkdirSync(base, { recursive: true });
	const temp = ownedTmp("mcp-probe", { root: base });
	const root = temp.path;
	roots.push(root);
	const home = join(root, "home"), agentDir = join(home, ".omp", "profiles", "alpha", "agent"), work = join(root, "work");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(work);
	const mcpPath = join(agentDir, "mcp.json");
	writeFileSync(mcpPath, JSON.stringify({ mcpServers: Object.fromEntries(Object.entries(modes).map(([name, spec]) => [name, typeof spec === "string"
		? { command: process.execPath, args: [FAKE, spec] } : { command: process.execPath, args: [FAKE, spec.mode], env: spec.env }])) }));
	if (dotenv !== undefined) writeFileSync(join(agentDir, ".env"), dotenv);
	return { root, home, work, mcpPath, profile: { name: "alpha", agentDir, mcpPath },
		cleanup: () => {
			temp.cleanup();
			const index = roots.indexOf(root);
			if (index >= 0) roots.splice(index, 1);
		},
		env: { ...baseEnvironment, HOME: home, XDG_CONFIG_HOME: join(root, "config"), XDG_STATE_HOME: join(root, "state"), TMPDIR: root } };
}

type ProcessRow = { pid: number; ppid: number; pgid: number; start: string; command: string };
type TrackedProcess = { start: string; pgid: number };

function processRows(): ProcessRow[] {
	const result = runFixture(["ps", "-A", "-ww", "-o", "pid=,ppid=,pgid=,lstart=,command="], {
		cwd: process.cwd(), env: { ...process.env, LC_ALL: "C" }, floor_s: 2, label: "MCPPROBELEAK1 process snapshot" });
	if (result.rc !== 0 || result.truncated)
		throw new Error(`ps failed (rc=${result.rc}, truncated=${result.truncated}): ${Buffer.from(result.stderr).toString()}`);
	return Buffer.from(result.stdout).toString().split(/\r?\n/).flatMap(line => {
		const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+(.*)$/.exec(line);
		return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), start: normalizeStart(match[4]!), command: match[5]! }] : [];
	});
}

async function waitFor<T>(description: string, check: () => T | undefined, timeoutMs: number): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = check();
		if (value !== undefined) return value;
		// Real process-table polling; fake timers cannot advance OS children.
		await Bun.sleep(100);
	}
	throw new Error(`MCPPROBELEAK1: timed out waiting for ${description} within ${timeoutMs}ms`);
}

/** Real process-table polling budget: fake timers cannot advance OS children, and a loaded host can delay a reap. */
const LEAK_WAIT_MS = 30_000;

/** Reports whether the group has a member that is not an exited-unreaped zombie (`Z...` in `ps` STAT). */
function groupHasLiveMember(pgid: number, psText: string): boolean {
	return psText.split(/\r?\n/).some(line => {
		const match = /^\s*(\S+)\s+(\d+)\s*$/.exec(line);
		return match !== null && Number(match[2]) === pgid && !match[1]!.startsWith("Z");
	});
}

/** Fails closed: a failed or truncated `ps` probe does not prove the group is gone. */
function probeGroupHasLiveMember(pgid: number): boolean {
	const result = runFixture(["ps", "-A", "-ww", "-o", "stat=,pgid="], {
		cwd: process.cwd(), env: { ...process.env, LC_ALL: "C" }, floor_s: 2, label: "MCPPROBELEAK1 process-group snapshot" });
	if (result.rc !== 0 || result.truncated)
		throw new Error(`ps failed (rc=${result.rc}, truncated=${result.truncated}): ${Buffer.from(result.stderr).toString()}`);
	return groupHasLiveMember(pgid, Buffer.from(result.stdout).toString());
}

/** ESRCH means the process or recorded group is already gone; any other errno still throws. */
function killGroup(pgid: number, signal: NodeJS.Signals = "SIGKILL"): boolean {
	try {
		process.kill(-safePid(pgid), signal);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ESRCH") return false;
		// macOS xnu (bsd/kern/kern_sig.c) excludes exited-unreaped zombies from group
		// signalling and returns EPERM when no eligible member remains. A zombie-only
		// group has nothing left to reap, so treat it like ESRCH; a live-member EPERM
		// still throws (see github.com/openvax/mhctools/issues/620).
		if (code === "EPERM") {
			let hasLive = true;
			try {
				hasLive = probeGroupHasLiveMember(pgid);
			} catch {
				// ps failed or truncated: keep the original EPERM (fail closed).
			}
			if (!hasLive) return false;
		}
		throw error;
	}
}

test("MCPPROBELEAK1: process-group liveness counts only non-zombie members", () => {
	expect(groupHasLiveMember(1234, "S+  1234\n")).toBe(true);
	expect(groupHasLiveMember(1234, "S   1234\n")).toBe(true);
	expect(groupHasLiveMember(1234, "Z+  1234\n")).toBe(false);
	expect(groupHasLiveMember(1234, "Z   1234\n")).toBe(false);
	expect(groupHasLiveMember(1234, "S+  1234\nZ+  1234\n")).toBe(true);
	expect(groupHasLiveMember(1234, "")).toBe(false);
	expect(groupHasLiveMember(1234, "Z   1234\nS+  1235\n")).toBe(false);
});

function killPid(pid: number, signal: NodeJS.Signals = "SIGKILL"): boolean {
	try {
		process.kill(safePid(pid), signal);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
		throw error;
	}
}

/** Signals only records whose live start identity still matches; a recorded group leader is signalled
 * by its group (a detached MCP server keeps one), so no reused pid or group is ever signalled. */
function reapRecorded(recorded: ReadonlyMap<number, TrackedProcess>, signal: NodeJS.Signals = "SIGKILL"): number[] {
	const signalled: number[] = [];
	for (const [pid, row] of recorded) {
		if (probeIncarnationSync({ pid, start: row.start }).state !== "live") continue;
		if (row.pgid === pid ? killGroup(pid, signal) : killPid(pid, signal)) signalled.push(pid);
	}
	return signalled;
}

/** The leak regression: runner-group rows, plus tracked processes whose recorded start identity still matches. */
function ownedProcessRows(runnerPid: number, tracked: ReadonlyMap<number, TrackedProcess>): ProcessRow[] {
	return processRows().filter(row => {
		const recorded = tracked.get(row.pid);
		if (recorded !== undefined) return recorded.start === row.start;
		return row.pgid === runnerPid;
	});
}

async function drainedOwnedProcesses(runnerPid: number, tracked: ReadonlyMap<number, TrackedProcess>, timeoutMs = LEAK_WAIT_MS): Promise<ProcessRow[]> {
	const deadline = Date.now() + timeoutMs;
	let remaining = ownedProcessRows(runnerPid, tracked);
	while (remaining.length > 0 && Date.now() < deadline) {
		await Bun.sleep(100);
		remaining = ownedProcessRows(runnerPid, tracked);
	}
	// Always sample after the deadline; a delayed first observation can skip the drain loop.
	return ownedProcessRows(runnerPid, tracked);
}

function slowLeakFixture() {
	const f = fixture({ slow: { mode: "slow", env: { SLOW_MS: "60000" } } });
	const callStartedFile = join(f.root, "MCPPROBELEAK1-call-started.pid");
	const config = JSON.parse(readFileSync(f.mcpPath, "utf8"));
	config.mcpServers.slow.env.MCP_FAKE_SERVER_CALL_STARTED_FILE = callStartedFile;
	writeFileSync(f.mcpPath, JSON.stringify(config));
	const pidFile = join(f.root, "MCPPROBELEAK1-child.pid");
	const env: Record<string, string> = Object.fromEntries(Object.entries({
		...f.env,
		PATH: `${dirname(OMP!)}:${dirname(process.execPath)}:/usr/bin:/bin`,
		MCPPROBELEAK1_CHILD: "1",
		MCPPROBELEAK1_CHILD_PID_FILE: pidFile,
		MCPPROBELEAK1_PROFILE: JSON.stringify(f.profile),
		MCPPROBELEAK1_WORK_DIR: f.work,
	}).filter((entry): entry is [string, string] => entry[1] !== undefined));
	return { f, callStartedFile, pidFile, env };
}

test("a server that lists 0 tools is ZERO_TOOLS, never a pass, and the CLI exits non-zero with a receipt", async () => {
	const f = fixture({ empty: "zero" });
	const [row] = await probeMcpProfiles({ ompPath: OMP!, profiles: [f.profile], calls: [], startupTimeoutMs: 30_000, workDir: f.work, env: f.env });
	expect(row!.servers).toEqual([expect.objectContaining({ server: "empty", status: "ZERO_TOOLS", tools: 0 })]);
	expect(row!.status).toBe("FAIL");
	const before = readFileSync(f.mcpPath);
	const result = await cli([process.execPath, CLI, "test", "--mcp", "--profiles", "alpha", "--startup-timeout-ms", "30000", "--json"], {
		cwd: f.root,
		env: { ...f.env, PATH: `${dirname(OMP!)}:${dirname(process.execPath)}:/usr/bin:/bin` } });
	expect(result.exitCode).toBe(1);
	const envelope = JSON.parse(result.stdout.toString());
	expect(envelope.data.overall).toBe("FAIL");
	expect(envelope.data.mcp.profiles[0].servers[0].status).toBe("ZERO_TOOLS");
	expect(readdirSync(join(f.root, "state", "omp-kit", "mcp-tests"))).toEqual([`${envelope.data.mcp.receipt_id}.json`]);
	expect(readFileSync(f.mcpPath)).toEqual(before);
	expect(existsSync(join(f.home, ".omp", "profiles", "alpha", "agent", "models.yml"))).toBe(false);
}, 120_000);

test("only an answer that matches --expect without error-shaped text is CALLABLE; a 401 text with isError false is CALL_FAILED", async () => {
	// OMP folds servers with identical launch configs into one, so the echo variants differ by a literal env tag.
	const f = fixture({ echo: "echo", plain: { mode: "echo", env: { TAG: "plain" } }, wrong: { mode: "echo", env: { TAG: "wrong" } }, broken: "fail", auth: "auth" });
	const call = (spec: string, expect?: string) => ({ ...parseCallSpec(spec), ...(expect === undefined ? {} : { expect }) });
	const [row] = await probeMcpProfiles({ ompPath: OMP!, profiles: [f.profile], startupTimeoutMs: 30_000, workDir: f.work, env: f.env,
		calls: [call("echo:echo:{\"text\":\"proof:1\"}", "^echo:proof:1$"), call("plain:echo:{\"text\":\"x\"}"), call("wrong:echo:{\"text\":\"x\"}", "^nine$"),
			call("broken:echo:{\"text\":\"x\"}", "."), call("auth:echo:{\"text\":\"x\"}", ".")] });
	const by = (name: string) => row!.servers.find(server => server.server === name)!;
	expect(by("echo")).toMatchObject({ status: "CALLABLE", tools: 1, tool_names: ["echo"], call: { tool: "echo", is_error: false, result_excerpt: "echo:proof:1", expect_matched: true, error_text: false } });
	expect(by("plain")).toMatchObject({ status: "UNVERIFIED_RESULT", call: { is_error: false, expect: null, expect_matched: null } });
	expect(by("wrong")).toMatchObject({ status: "CALL_FAILED", call: { is_error: false, expect_matched: false } });
	expect(by("broken")).toMatchObject({ status: "CALL_FAILED", call: { is_error: true } });
	// The wolfram-alpha case: auth failure as normal text, isError false, and an --expect that matches anything still fails.
	expect(by("auth")).toMatchObject({ status: "CALL_FAILED", call: { is_error: false, error_text: true, expect_matched: true } });
	expect(row!.status).toBe("FAIL");
	expect(readdirSync(f.work)).toEqual([]);
}, 120_000);

test("the CLI reports the auth-error server CALL_FAILED and exits 1; --expect needs a --call for its server", async () => {
	const f = fixture({ auth: "auth" });
	const env = { ...f.env, PATH: `${dirname(OMP!)}:${dirname(process.execPath)}:/usr/bin:/bin` };
	const invoke = (extra: string[]) => cli([process.execPath, CLI, "test", "--mcp", "--profiles", "alpha", "--startup-timeout-ms", "30000", "--json", ...extra], { cwd: f.root, env });
	const result = await invoke(["--call", "auth:echo:{\"text\":\"x\"}", "--expect", "auth:HTTP"]);
	expect(result.exitCode).toBe(1);
	const server = JSON.parse(result.stdout.toString()).data.mcp.profiles[0].servers[0];
	expect(server).toMatchObject({ server: "auth", status: "CALL_FAILED", call: { is_error: false, error_text: true } });
	const orphan = await invoke(["--expect", "auth:x"]);
	expect(orphan.exitCode).not.toBe(0);
	expect(orphan.stdout.toString() + orphan.stderr.toString()).toContain("INVALID_EXPECT");
	const unparsable = await invoke(["--call", "auth:echo:{}", "--expect", "auth:("]);
	expect(unparsable.stdout.toString() + unparsable.stderr.toString()).toContain("INVALID_EXPECT");
}, 120_000);

test("an env reference unset where OMP runs is ENV_UNSET and a failing !command is COMMAND_FAILED, never a pass", async () => {
	const unset = "OMP_KIT_TEST_UNSET_9F3A";
	const f = fixture({
		unsetref: { mode: "echo", env: { APP_ID: unset } },
		setref: { mode: "echo", env: { APP_ID: "OMP_KIT_TEST_SET_9F3A" } },
		dotref: { mode: "echo", env: { APP_ID: "OMP_KIT_TEST_DOTENV_9F3A" } },
		cmdfail: { mode: "echo", env: { APP_ID: "!exit 3" } },
		cmdempty: { mode: "echo", env: { APP_ID: "!true" } },
		cmdok: { mode: "echo", env: { APP_ID: "!printf command-output-never-shown", MODE: "fast-literal" } },
	}, "OMP_KIT_TEST_DOTENV_9F3A=from-dotenv\n");
	const env = { ...f.env, OMP_KIT_TEST_SET_9F3A: "present" };
	delete env[unset];
	const calls = ["unsetref", "setref", "dotref", "cmdfail", "cmdok"].map(name => ({ ...parseCallSpec(`${name}:echo:{"text":"x"}`), expect: "^echo:x$" }));
	const [row] = await probeMcpProfiles({ ompPath: OMP!, profiles: [f.profile], startupTimeoutMs: 30_000, workDir: f.work, env, calls });
	const by = (name: string) => row!.servers.find(server => server.server === name)!;
	expect(by("unsetref")).toMatchObject({ status: "ENV_UNSET", env: [{ key: "APP_ID", kind: "name", var: unset, state: "UNSET" }] });
	expect(by("unsetref").detail).toContain(unset);
	expect(by("setref")).toMatchObject({ status: "CALLABLE", env: [{ kind: "name", state: "SET" }] });
	expect(by("dotref")).toMatchObject({ status: "CALLABLE", env: [{ kind: "name", state: "SET" }] });
	expect(by("cmdfail")).toMatchObject({ status: "COMMAND_FAILED", env: [{ kind: "command", state: "FAILED" }] });
	expect(by("cmdempty")).toMatchObject({ status: "COMMAND_FAILED", env: [{ kind: "command", state: "FAILED" }] });
	expect(by("cmdok")).toMatchObject({ status: "CALLABLE", env: [{ key: "APP_ID", kind: "command", state: "OK" }, { key: "MODE", kind: "literal", state: "NOT_CHECKED" }] });
	expect(JSON.stringify(row)).not.toContain("command-output-never-shown");
	expect(row!.status).toBe("FAIL");
}, 120_000);

test("the error-text check fires on auth and HTTP 4xx/5xx text, stays quiet on answers, and is linear on near-misses", () => {
	for (const text of ["WOLFRAM_AUTH_ERROR (HTTP 401)", "AUTH_ERROR", "upstream said HTTP 503", "401 Unauthorized", "403 Forbidden: key"])
		expect(ERROR_TEXT.test(text)).toBe(true);
	for (const text of ["x = 9", "HTTP 200 OK", "HTTP 4011 bytes", "AUTH_ERRORS", "MYHTTP 401", "unauthorized access is a topic", "Unauthorizedly", "\"verified\": true"])
		expect(ERROR_TEXT.test(text)).toBe(false);
	for (const nearMiss of ["_AUTH_ERRO".repeat(100_000), "HTTP 4".repeat(100_000), "Unauthorize".repeat(100_000)]) {
		const started = performance.now();
		expect(ERROR_TEXT.test(nearMiss)).toBe(false);
		expect(performance.now() - started).toBeLessThan(250);
	}
	expect(judgeResult("answer: 9", "\\b9\\b")).toMatchObject({ status: "CALLABLE", expect_matched: true });
	expect(judgeResult("answer: 9", undefined)).toMatchObject({ status: "UNVERIFIED_RESULT", expect_matched: null });
	expect(judgeResult("answer: 9", "^10$")).toMatchObject({ status: "CALL_FAILED", expect_matched: false });
	expect(judgeResult("WOLFRAM_AUTH_ERROR (HTTP 401)", ".")).toMatchObject({ status: "CALL_FAILED", error_text: true });
	// Matching is capped: an error string past the cap is not scanned.
	expect(judgeResult(`${"a".repeat(RESULT_TEXT_CAP)} HTTP 401`, ".").status).toBe("CALLABLE");
	expect(parseExpectSpec("wolfram-alpha:\\b9\\b")).toEqual({ server: "wolfram-alpha", pattern: "\\b9\\b" });
	for (const bad of ["nocolon", ":x", "s:", "s:("]) expect(() => parseExpectSpec(bad)).toThrow("INVALID_EXPECT");
});
test("a server with a non-JSON banner follows OMP's stdio behavior from a decoy cwd", async () => {
	const f = fixture({ chatty: "banner" });
	const version = observeOmpLauncherVersion(OMP!, f.env);
	if (!version) throw new Error(`Could not determine the version of OMP at ${OMP}`);
	// OMP 19.1.0 moved stdio into the MCP host, which logs and discards non-JSON lines.
	const toleratesBanner = Bun.semver.order(version, "19.1.0") >= 0;
	const [row] = await probeMcpProfiles({ ompPath: OMP!, profiles: [f.profile], servers: ["chatty", "absent"], startupTimeoutMs: 30_000, workDir: f.work, env: f.env,
		calls: [{ ...parseCallSpec("chatty:echo:{\"text\":\"x\"}"), expect: "^echo:x$" }] });
	expect(row!.servers).toEqual([
		expect.objectContaining(toleratesBanner
			? { server: "chatty", status: "CALLABLE", tools: 1, call: expect.objectContaining({ tool: "echo", is_error: false, result_excerpt: "echo:x", expect_matched: true }) }
			: { server: "chatty", status: "START_FAILED", call: null }),
		expect.objectContaining({ server: "absent", status: "NOT_CONFIGURED" }),
	]);
	expect(row!.status).toBe("FAIL");
}, 120_000);

test("call specs and OMP tool names parse the way OMP mints them", () => {
	expect(parseCallSpec("z3-prover:solve:{\"a\":\"b:c\"}")).toEqual({ server: "z3-prover", tool: "solve", args: { a: "b:c" } });
	expect(() => parseCallSpec("z3-prover:solve:[1]")).toThrow("INVALID_CALL");
	expect(ompMcpToolName("z3-prover", "solve")).toBe("mcp__z3_prover_solve");
	expect(ompMcpToolName("puppeteer", "puppeteer_screenshot")).toBe("mcp__puppeteer_screenshot");
	expect(ompMcpToolName("s", "t".repeat(80))).toHaveLength(64);
});
test("a slow answer is CALL_TIMEOUT at a small bound and CALLABLE when raised, with the bound recorded", async () => {
	const invoke = (extra: string[]) => {
		const f = fixture({ slow: { mode: "slow", env: { SLOW_MS: "3000" } } });
		const env = { ...f.env, PATH: `${dirname(OMP!)}:${dirname(process.execPath)}:/usr/bin:/bin` };
		return cli([process.execPath, CLI, "test", "--mcp", "--profiles", "alpha", "--startup-timeout-ms", "30000", "--json", ...extra], { cwd: f.root, env });
	};
	const callArgs = ["--call", "slow:echo:{\"text\":\"hi\"}", "--expect", "slow:^echo:hi$"];
	const [timedOut, raised, fallback] = await Promise.all([
		invoke(["--call-timeout-ms", "1000", ...callArgs]),
		invoke(["--call-timeout-ms", "30000", ...callArgs]),
		invoke(callArgs),
	]);
	const timedOutServer = JSON.parse(timedOut.stdout.toString()).data.mcp.profiles[0].servers[0];
	expect(timedOutServer).toMatchObject({ server: "slow", status: "CALL_TIMEOUT" });
	expect(String(timedOutServer.detail)).toContain("--call-timeout-ms");
	expect(String(timedOutServer.detail)).toContain("1000");
	const raisedServer = JSON.parse(raised.stdout.toString()).data.mcp.profiles[0].servers[0];
	expect(raisedServer).toMatchObject({ server: "slow", status: "CALLABLE", call: { bound_ms: 30000 } });
	const fallbackServer = JSON.parse(fallback.stdout.toString()).data.mcp.profiles[0].servers[0];
	expect(fallbackServer).toMatchObject({ server: "slow", status: "CALLABLE", call: { bound_ms: 120000 } });
}, 120_000);

if (process.env.MCPPROBELEAK1_CHILD === "1") {
	test("MCPPROBELEAK1_CHILD keeps a real OMP RPC probe active", async () => {
		const pidFile = process.env.MCPPROBELEAK1_CHILD_PID_FILE;
		const profileJson = process.env.MCPPROBELEAK1_PROFILE;
		const workDir = process.env.MCPPROBELEAK1_WORK_DIR;
		if (!pidFile || !profileJson || !workDir) throw new Error("MCPPROBELEAK1 child is missing its fixture paths");
		writeFileSync(pidFile, String(process.pid));
		const profile = JSON.parse(profileJson) as { name: string; agentDir: string; mcpPath: string };
		await probeMcpProfiles({
			ompPath: OMP!,
			profiles: [profile],
			calls: [{ server: "slow", tool: "echo", args: { text: "hold" }, expect: "^echo:hold$" }],
			startupTimeoutMs: 30_000,
			callTimeoutMs: 90_000,
			workDir,
			env: process.env,
		});
		// OMP caps its own MCP request at 30 s, so the probe can return before the outer fixture
		// deadline. Stay alive so the outer deadline kills this runner mid-life; deterministic timers
		// cannot advance the outer runner's OS deadline.
		await Bun.sleep(60_000);
	}, fixtureDeadlineS(30) * 1_000);
}

test("MCPPROBELEAK1: a fixture deadline reaps the nested runner and OMP group", async () => {
	const { f, callStartedFile, pidFile, env } = slowLeakFixture();
	let outcome: { result: unknown } | { error: unknown } | undefined;
	const outcomePromise = runFixtureAsync(
		[process.execPath, "test", join(import.meta.dir, "mcp-probe.test.ts"), "-t", "MCPPROBELEAK1_CHILD"],
		{ cwd: process.cwd(), env, stdin: "ignore", floor_s: 10, label: "MCPPROBELEAK1 nested test runner" },
	).then(
		result => { outcome = { result }; },
		error => { outcome = { error }; },
	);
	const tracked = new Map<number, TrackedProcess>();
	let runnerPid = 0;
	const remember = (row: ProcessRow): void => {
		tracked.set(row.pid, { start: row.start, pgid: row.pgid });
	};
	// Exact fixture PIDs, including the fake server if it has a separate process group.
	try {
		const runner = await waitFor("nested test runner pid", () => {
			if (!existsSync(pidFile)) return undefined;
			const pid = Number(readFileSync(pidFile, "utf8"));
			const row = processRows().find(row => row.pid === pid);
			return row ? { pid, row } : undefined;
		}, 30_000);
		runnerPid = runner.pid;
		remember(runner.row);
		expect(runner.row.pgid).toBe(runnerPid);
		const rpc = await waitFor("OMP RPC process in the nested runner group", () =>
			processRows().find(row => row.pgid === runnerPid && row.command.includes("--mode rpc") && row.command.includes("omp-kit-mcp-probe/mock")), 30_000);
		remember(rpc);
		expect(rpc.pgid).toBe(runnerPid);
		const serverPid = await waitFor("slow fake server to receive the tool call", () =>
			existsSync(callStartedFile) ? Number(readFileSync(callStartedFile, "utf8")) : undefined, 30_000);
		remember(await waitFor("slow fake server process", () => processRows().find(row => row.pid === serverPid), LEAK_WAIT_MS));
		for (const row of processRows()) if (row.pgid === runnerPid || row.ppid === runnerPid) remember(row);
		const completed = await waitFor("fixture deadline to settle", () => outcome, Math.max(45_000, fixtureDeadlineS(20) * 1_000));
		if ("error" in completed) {
			const cause = (completed.error as Error & { cause?: { timed_out?: boolean; killed?: boolean } }).cause;
			expect(cause).toMatchObject({ timed_out: true, killed: true });
		} else {
			throw new Error("MCPPROBELEAK1 nested runner completed before its slow call deadline");
		}
		// The fixture deadline reaps the runner group; test teardown reaps recorded detached groups
		// (the fake server keeps its own group) only while their incarnation still matches.
		reapRecorded(tracked);
		expect(await drainedOwnedProcesses(runnerPid, tracked)).toEqual([]);
	} finally {
		reapRecorded(tracked);
		await outcomePromise;
		if (runnerPid > 0) {
			await waitFor("owned fixture process cleanup", () => {
				const rows = processRows();
				return [...tracked].every(([pid, row]) => rows.every(live => live.pid !== pid || live.start !== row.start)) ? [] : undefined;
			}, LEAK_WAIT_MS);
		}
		// Keep recursive fixture cleanup inside this test's bounded lifecycle.
		f.cleanup();
	}
}, Math.max(120_000, fixtureDeadlineS(60) * 1_000));

test("MCPPROBELEAK1 planted: without the teardown group kill the leak regression finds the orphan", async () => {
	const { f, callStartedFile, pidFile, env } = slowLeakFixture();
	const handoff = join(f.root, "MCPPROBELEAK1-orphan.json");
	const driver = `import { run } from ${JSON.stringify(join(import.meta.dir, "../../src/kitlib/run.ts"))};
import { incarnationSync } from ${JSON.stringify(join(import.meta.dir, "../../src/kitlib/proc.ts"))};
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const pidFile = ${JSON.stringify(pidFile)}, callStartedFile = ${JSON.stringify(callStartedFile)}, handoff = ${JSON.stringify(handoff)};
const controller = new AbortController();
const running = run([process.execPath, "test", ${JSON.stringify(join(import.meta.dir, "mcp-probe.test.ts"))}, "-t", "MCPPROBELEAK1_CHILD"], {
  deadline_s: 60, grace_s: 0.2, cwd: ${JSON.stringify(process.cwd())},
  env: Object.fromEntries(Object.entries(process.env).filter((entry) => entry[1] !== undefined)),
  stdin: "ignore", max_output_bytes: 4096, outlive_parent: true, signal: controller.signal,
});
try {
  // Reparenting and readiness are OS events; fake clocks cannot drive them.
  const deadline = Date.now() + 20000;
  while (!existsSync(pidFile) || !existsSync(callStartedFile)) {
    if (Date.now() >= deadline) throw new Error("MCPPROBELEAK1 driver timed out waiting for the slow call");
    await Bun.sleep(50);
  }
  const child = incarnationSync(Number(readFileSync(pidFile, "utf8")));
  if (child === null) throw new Error("MCPPROBELEAK1 driver could not read the nested runner incarnation");
  writeFileSync(handoff, JSON.stringify(child), { mode: 0o600 });
  // The planted mutant removes the teardown group kill: the driver dies and leaves the runner orphaned.
  process.kill(process.pid, "SIGKILL");
} catch (error) {
  controller.abort(error);
  await running.catch(() => undefined);
  throw error;
}
void running;
`;
	const tracked = new Map<number, TrackedProcess>();
	let runnerPid = 0;
	const remember = (row: ProcessRow): void => {
		tracked.set(row.pid, { start: row.start, pgid: row.pgid });
	};
	try {
		const driverResult = await run([process.execPath, "-e", driver], {
			deadline_s: Math.max(60, fixtureDeadlineS(20)), grace_s: 0.2, cwd: process.cwd(), env, stdin: "ignore", max_output_bytes: 16_384 });
		if (existsSync(handoff)) {
			const saved = JSON.parse(readFileSync(handoff, "utf8")) as { pid: number; start: string };
			runnerPid = saved.pid;
			tracked.set(runnerPid, { start: saved.start, pgid: runnerPid });
		}
		expect(driverResult.rc, Buffer.from(driverResult.stderr).toString()).toBe(-9);
		const orphan = JSON.parse(readFileSync(handoff, "utf8")) as { pid: number; start: string };
		const runner = await waitFor("fixture process adopted by launchd", () =>
			processRows().find(row => row.pid === runnerPid && row.ppid === 1 && row.start === orphan.start), LEAK_WAIT_MS);
		remember(runner);
		expect(runner.pgid).toBe(runnerPid);
		const rpc = await waitFor("OMP RPC process in the nested runner group", () =>
			processRows().find(row => row.pgid === runnerPid && row.command.includes("--mode rpc") && row.command.includes("omp-kit-mcp-probe/mock")), 30_000);
		remember(rpc);
		const serverPid = await waitFor("slow fake server to receive the tool call", () =>
			existsSync(callStartedFile) ? Number(readFileSync(callStartedFile, "utf8")) : undefined, 30_000);
		remember(await waitFor("slow fake server process", () => processRows().find(row => row.pid === serverPid), LEAK_WAIT_MS));
		for (const row of processRows()) if (row.pgid === runnerPid || row.ppid === runnerPid) remember(row);
		// The same leak regression that passes with the group kill now sees the orphan runner.
		expect(ownedProcessRows(runnerPid, tracked).some(row => row.pid === runnerPid && row.ppid === 1)).toBe(true);
		expect(ownedProcessRows(runnerPid, tracked).length).toBeGreaterThan(0);
		// Reap the recorded groups only (the runner group and any detached fixture group); never by name.
		// A group that is already gone is nothing left to reap, not a failure.
		expect(probeIncarnationSync(orphan).state).toBe("live");
		killGroup(runnerPid);
		reapRecorded(tracked);
		expect(await drainedOwnedProcesses(runnerPid, tracked)).toEqual([]);
	} finally {
		reapRecorded(tracked);
		if (runnerPid > 0) {
			await waitFor("owned fixture process cleanup", () => {
				const rows = processRows();
				return [...tracked].every(([pid, row]) => rows.every(live => live.pid !== pid || live.start !== row.start)) ? [] : undefined;
			}, LEAK_WAIT_MS);
		}
		// Keep recursive fixture cleanup inside this test's bounded lifecycle.
		f.cleanup();
	}
}, Math.max(120_000, fixtureDeadlineS(60) * 1_000));

test("MCPPROBELEAK1 planted: a replaced incarnation is never signalled by the cleanup", async () => {
	const base = join(import.meta.dir, "../../var/agent-tmp");
	mkdirSync(base, { recursive: true });
	const temp = ownedTmp("mcp-probe-incarnation", { root: base });
	roots.push(temp.path);
	const pidFile = join(temp.path, "MCPPROBELEAK1-child.pid");
	const controller = new AbortController();
	const childProgram = `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
await Bun.sleep(120000);
`;
	const running = run([process.execPath, "-e", childProgram], {
		deadline_s: Math.max(30, fixtureDeadlineS(5)), grace_s: 0.2, cwd: process.cwd(), stdin: "ignore", max_output_bytes: 1024, signal: controller.signal });
	let pid = 0;
	let actual: { pid: number; start: string } | undefined;
	try {
		pid = await waitFor("incarnation child pid", () => existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : undefined, LEAK_WAIT_MS);
		const row = await waitFor("incarnation child process", () => processRows().find(row => row.pid === pid), LEAK_WAIT_MS);
		actual = { pid, start: row.start };
		const replacedStart = row.start === "Thu Jan 1 00:00:00 1970" ? "Thu Jan 1 00:00:01 1970" : "Thu Jan 1 00:00:00 1970";
		expect(probeIncarnationSync(actual).state).toBe("live");
		// Same pid, different start identity: the cleanup refuses to signal the live child.
		expect(reapRecorded(new Map([[pid, { start: replacedStart, pgid: pid }]]))).toEqual([]);
		expect(probeIncarnationSync(actual).state).toBe("live");
		// The same cleanup does signal the child when the recorded start identity still matches.
		expect(reapRecorded(new Map([[pid, { start: actual.start, pgid: pid }]]))).toEqual([pid]);
		const result = await running;
		expect(result.rc).toBe(-9);
		expect(probeIncarnationSync(actual).state).not.toBe("live");
	} finally {
		if (actual) reapRecorded(new Map([[pid, { start: actual.start, pgid: pid }]]));
		const stillLive = pid > 0 && processRows().some(row => row.pid === pid && (actual === undefined || row.start === actual.start));
		if (stillLive) killGroup(pid);
		controller.abort(new Error("MCPPROBELEAK1 incarnation fixture ended"));
		await running.catch(() => undefined);
		temp.cleanup();
		const index = roots.indexOf(temp.path);
		if (index >= 0) roots.splice(index, 1);
	}
}, Math.max(60_000, fixtureDeadlineS(30) * 1_000));

afterAll(() => cleanupAllOwnedTmp());

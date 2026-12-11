import { expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { ensureAgentChrome } from "../../src/agent-chrome.ts";
import type { AgentChromeRoute } from "../../src/agent-chrome.ts";
import { chromeExecutableMatches, decodeChromeArgv } from "../../src/agent-chrome-argv.ts";
import { applyProjectAdd } from "../../src/project-add.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const app = "/Applications/Google Chrome.app";
const exe = `${app}/Contents/MacOS/Google Chrome`;
const endpoint = "http://127.0.0.1:9225";
const omp = "/fixture/native-omp";
const alternatePid = 9455;
const cft = "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const agentPid = 1464;
const personalPid = 1112;

// Native process, listener and CDP specimens; the checkout test never drives a real profile.
function fixture() {
	const temp = ownedTmp("agent-chrome-test");
	const home = realpathSync(temp.path);
	const owner = { ...userInfo(), homedir: home };
	const profile = join(home, ".local/state/omp-kit/chrome-jfp");
	const agentArgs = [`--user-data-dir=${profile}`, "--profile-directory=Profile 2", "--remote-debugging-port=9225"];
	const native = { pid: null as number | null, cdp: true, other: null as { exe: string; argv: string[] } | null,
		addr: "127.0.0.1:9225", opens: [] as string[][], requests: 0, configuredEndpoint: endpoint, relay: false, enabled: true };
	const configCwd = join(home, "project");
	mkdirSync(join(home, ".omp/profiles/agent/agent"), { recursive: true });
	const readArgv = (pid: number, _exe: string) => pid === personalPid ? [] : pid === agentPid ? agentArgs : native.other?.argv ?? null;
	async function exec(argv: readonly string[]): Promise<RunResult> {
		let text = "";
		let rc = 0;
		switch (argv[0]) {
			case "/usr/sbin/lsof":
				rc = native.pid === null ? 1 : 0;
				if (native.pid !== null) text = `p${native.pid}\nf54\nn${native.addr}\n`;
				break;
			case "/bin/ps":
				text = `${personalPid} ${exe}\n${native.pid === agentPid ? `${agentPid} ${exe}\n` : ""}${native.other ? `${alternatePid} ${native.other.exe}\n` : ""}`;
				break;
			case omp: {
				const [, profileFlag, profile, config, get, key, json] = argv;
				if (profileFlag !== "--profile" || profile !== "agent" || config !== "config" || get !== "get" || json !== "--json") throw new Error("Wrong OMP settings command");
				const value = key === "browser.cdpUrl" ? native.configuredEndpoint : key === "browser.relay" ? native.relay : native.enabled;
				text = JSON.stringify({ key, value });
				break;
			}
			case "/usr/bin/curl":
				if (argv.at(-1) !== `${endpoint}/json/version`) throw new Error("Not the agent discovery URL");
				native.requests++;
				text = native.cdp ? '{"Browser":"Chrome/158.0.8127.36","webSocketDebuggerUrl":"ws://127.0.0.1:9225/devtools/browser/fixture"}' : '{}';
				break;
			case "/usr/bin/open":
				native.opens.push([...argv]);
				native.pid = agentPid;
				break;
			default: throw new Error(`Unexpected native call: ${argv[0]}`);
		}
		const stdout = new TextEncoder().encode(text);
		return { rc, stdout, stderr: new Uint8Array(), elapsed_s: 0, killed: false, timed_out: false,
			truncated: false, total_truncated: false, captured_bytes: stdout.byteLength, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
	}
	return { home, profile, native, configCwd, ensure: (connectOnly = false, route: AgentChromeRoute = {}, relayOverride = "0") =>
		ensureAgentChrome(connectOnly, exec, owner, readArgv, route, omp, relayOverride), cleanup: temp.cleanup };
}

test("concurrent launch callers and a later caller share one Chrome and the same profile", async () => {
	const f = fixture();
	try {
		const both = await Promise.all([f.ensure(), f.ensure()]);
		const restartedLauncher = await f.ensure();
		expect([...both.map(item => item.action), restartedLauncher.action].sort()).toEqual(["reused", "reused", "started"]);
		for (const result of [...both, restartedLauncher]) {
			expect(result).toMatchObject({ endpoint, pid: agentPid, user_data_dir: f.profile });
		}
		// macOS may create a code-sign clone on a launch. The reuse path never asks LaunchServices to start anything.
		expect(f.native.opens).toEqual([["/usr/bin/open", "-g", "-n", "-a", app, "--args", `--user-data-dir=${f.profile}`,
			"--profile-directory=Profile 2", "--remote-debugging-port=9225", "--remote-debugging-address=127.0.0.1",
			"--no-first-run", "--no-default-browser-check", "--disk-cache-size=134217728"]]);
	} finally { f.cleanup(); }
});

test("never attaches to personal Chrome or a foreign listener", async () => {
	const f = fixture();
	try {
		f.native.pid = personalPid;
		await expect(f.ensure()).rejects.toMatchObject({ code: "AGENT_CHROME_CONFLICT" });
		f.native.pid = agentPid;
		f.native.addr = "*:9225";
		await expect(f.ensure()).rejects.toMatchObject({ code: "AGENT_CHROME_CONFLICT" });
		expect(f.native.requests).toBe(0);
		expect(f.native.opens).toEqual([]);
		expect(existsSync(f.profile)).toBe(false);
	} finally { f.cleanup(); }
});

test("refuses a cold launch beside an automation Chrome on a second port", async () => {
	const f = fixture();
	try {
		f.native.other = { exe, argv: ["--headless=new", `--user-data-dir=${f.home}/other-profile`, "--remote-debugging-port=9455"] };
		await expect(f.ensure()).rejects.toMatchObject({ code: "AGENT_CHROME_CONFLICT" });
		expect(f.native.opens).toEqual([]);
		expect(existsSync(f.profile)).toBe(false);
	} finally { f.cleanup(); }
});

test("read-only lookup neither starts Chrome nor accepts a listener with no browser CDP", async () => {
	const f = fixture();
	try {
		await expect(f.ensure(true)).rejects.toMatchObject({ code: "AGENT_CHROME_NOT_READY" });
		f.native.pid = agentPid;
		f.native.cdp = false;
		await expect(f.ensure(true)).rejects.toMatchObject({ code: "AGENT_CHROME_NOT_READY" });
		expect(f.native.opens).toEqual([]);
		expect(existsSync(f.profile)).toBe(false);
	} finally { f.cleanup(); }
});

test("refuses to start through an agent profile symlink into another Chrome profile", async () => {
	const f = fixture();
	try {
		const personal = join(f.home, "Library/Application Support/Google/Chrome");
		mkdirSync(personal, { recursive: true });
		mkdirSync(join(f.profile, ".."), { recursive: true, mode: 0o700 });
		symlinkSync(personal, f.profile, "dir");
		await expect(f.ensure()).rejects.toMatchObject({ code: "AGENT_CHROME_UNSAFE_PROFILE" });
		expect(f.native.opens).toEqual([]);
	} finally { f.cleanup(); }
});

test("every route refuses a warm shared browser plus a different Chromium build before CDP or launch", async () => {
	const f = fixture();
	try {
		f.native.pid = agentPid;
		f.native.other = { exe: cft, argv: ["--remote-debugging-pipe", "--headless=new"] };
		for (const [connectOnly, route] of [[false, {}], [true, {}], [true, { endpoint }], [true, { ompProfile: "agent" }]] as const) {
			await expect(f.ensure(connectOnly, route)).rejects.toMatchObject({ code: "AGENT_CHROME_CONFLICT" });
		}
		expect(f.native.requests).toBe(0);
		expect(f.native.opens).toEqual([]);
	} finally { f.cleanup(); }
});

test("CDP resolver rejects an alternate or misleading endpoint without probing it", async () => {
	const f = fixture();
	try {
		f.native.pid = agentPid;
		for (const wrong of ["http://127.0.0.1:9455", `${endpoint}/viewer`, `http://127.0.0.1:9225@example.invalid`]) {
			await expect(f.ensure(true, { endpoint: wrong })).rejects.toMatchObject({ code: "AGENT_CHROME_ENDPOINT" });
		}
		expect(f.native.requests).toBe(0);
		expect(await f.ensure(true, { endpoint })).toMatchObject({ endpoint, pid: agentPid });
		expect(f.native.opens).toEqual([]);
	} finally { f.cleanup(); }
});

test("seat profile must resolve native OMP browser settings to shared CDP, without personal relay", async () => {
	const f = fixture();
	try {
		f.native.pid = agentPid;
		const route = { ompProfile: "agent", cwd: f.configCwd };
		f.native.configuredEndpoint = "http://127.0.0.1:9455";
		await expect(f.ensure(false, route)).rejects.toMatchObject({ code: "AGENT_CHROME_ENDPOINT" });
		f.native.configuredEndpoint = endpoint;
		f.native.relay = true;
		await expect(f.ensure(false, route)).rejects.toMatchObject({ code: "AGENT_CHROME_OMP_CONFIG" });
		f.native.relay = false;
		await expect(f.ensure(false, route, "only")).rejects.toMatchObject({ code: "AGENT_CHROME_OMP_CONFIG" });
		await expect(f.ensure(false, route, "")).rejects.toMatchObject({ code: "AGENT_CHROME_OMP_CONFIG" });
		expect(f.native.requests).toBe(0);
		expect(await f.ensure(true, route)).toMatchObject({ endpoint, pid: agentPid });
		expect(f.native.opens).toEqual([]);
	} finally { f.cleanup(); }
});

test("opted-in project seat entry refuses an unchecked default profile before any seat command or store write", async () => {
	const f = fixture();
	try {
		mkdirSync(f.configCwd);
		const result = await applyProjectAdd({ repo: f.configCwd, session: "fixture", workers: 0, profile: "default",
			env: { HOME: f.home, OMP_KIT_AGENT_CHROME: "1", OMP_KIT_RESPAWN_SEAT: "/usr/bin/true" },
			deps: {
				exec: { run: async () => { throw new Error("Seat command ran before admission"); } },
				mail: { call: async () => { throw new Error("Seat registration ran before admission"); } },
			} });
		expect(result).toMatchObject({ ok: false, code: process.platform === "darwin" ? "AGENT_CHROME_OMP_CONFIG" : "AGENT_CHROME_UNSUPPORTED" });
		expect(existsSync(join(f.configCwd, ".omp"))).toBe(false);
	} finally { f.cleanup(); }
});

test("Darwin argv field boundaries keep switch-like profile text and ignore the environment tail", () => {
	const count = Buffer.alloc(4); count.writeInt32LE(4);
	const bytes = Buffer.concat([count, Buffer.from("/Applications/Chrome\0\0\0chrome\0--user-data-dir=/a --remote-debugging-port=9455\0\0--profile-directory=Profile 2\0PI_BROWSER_RELAY=1\0")]);
	expect(decodeChromeArgv(bytes)).toEqual(["chrome", "--user-data-dir=/a --remote-debugging-port=9455", "", "--profile-directory=Profile 2"]);
	expect(decodeChromeArgv(bytes.subarray(0, bytes.indexOf(Buffer.from("Profile 2")) + "Profile 2".length))).toBeNull();
});

test("the native executable check admits only its matching app or its Darwin signing clone", () => {
	const clone = `/private/var/folders/zz/id/X/com.google.Chrome.code_sign_clone/code_sign_clone.fixture/Google Chrome.app.bundle/Contents/MacOS/Google Chrome`;
	expect(chromeExecutableMatches(exe, exe)).toBe(true);
	expect(chromeExecutableMatches(clone, exe)).toBe(true);
	expect(chromeExecutableMatches(clone, cft)).toBe(false);
	expect(chromeExecutableMatches(clone.replace("/X/", "/T/"), exe)).toBe(false);
});

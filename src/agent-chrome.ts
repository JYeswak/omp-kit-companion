import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { canonicalPath, privateLock, PrivateLockError } from "./kitlib/lock.ts";
import { run } from "./kitlib/run.ts";
import { readChromeArgv } from "./agent-chrome-argv.ts";
import { resolveSeatOmp } from "./paths.ts";
import { listOmpProfiles } from "./mcp-sources.ts";

const APP = "/Applications/Google Chrome.app";
const EXE = `${APP}/Contents/MacOS/Google Chrome`;
const PORT = "9225";
const ADDR = `127.0.0.1:${PORT}`;
const ENDPOINT = `http://${ADDR}`;
const PROFILE = "Profile 2";
const STARTUP_MS = 12_000;
const decode = new TextDecoder();

type RefusalCode = "AGENT_CHROME_UNSUPPORTED" | "AGENT_CHROME_CONFLICT" | "AGENT_CHROME_NOT_READY" | "AGENT_CHROME_PROBE_FAILED" | "AGENT_CHROME_START_FAILED" | "AGENT_CHROME_UNSAFE_PROFILE" | "AGENT_CHROME_ENDPOINT" | "AGENT_CHROME_OMP_CONFIG";
export type AgentChromeResult = { endpoint: string; pid: number; user_data_dir: string; action: "reused" | "started" };
export class AgentChromeError extends Error {
	constructor(readonly code: RefusalCode, message: string) { super(message); }
}

const CHROMIUM_NAMES: Record<string, true> = {
	"Google Chrome": true, "Google Chrome Beta": true, "Google Chrome Dev": true, "Google Chrome Canary": true,
	"Google Chrome for Testing": true, Chromium: true, chrome: true, "Chromium Browser": true,
	chromium: true, "chromium-browser": true, "google-chrome": true, "google-chrome-stable": true,
	headless_shell: true, "chrome-headless-shell": true,
};
export interface AgentChromeRoute { endpoint?: string; ompProfile?: string; cwd?: string }

function checkEndpoint(value: unknown): void {
	if (typeof value !== "string" || value.trim().replace(/\/+$/, "") !== ENDPOINT) {
		throw new AgentChromeError("AGENT_CHROME_ENDPOINT", `Only the shared agent endpoint ${ENDPOINT} is allowed.`);
	}
}

async function checkOmpBrowser(profile: string, cwd: string | undefined, exec: typeof run, launcher: string | null, relayOverride: string | undefined): Promise<void> {
	if (!launcher || profile === "default" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(profile)) {
		throw new AgentChromeError("AGENT_CHROME_OMP_CONFIG", "Select an existing named agent-only OMP profile.");
	}
	// OMP loads .env inside its own process. An explicit nonempty shell value wins.
	if (relayOverride !== "0") throw new AgentChromeError("AGENT_CHROME_OMP_CONFIG", "Set PI_BROWSER_RELAY=0 in the agent seat environment before checking or starting OMP.");
	const get = async (key: string): Promise<unknown> => {
		const result = await exec([launcher, "--profile", profile, "config", "get", key, "--json"], { cwd, deadline_s: 4, max_output_bytes: 8192 });
		if (result.rc === 0 && !result.truncated && !result.timed_out) {
			try {
				const body = JSON.parse(decode.decode(result.stdout));
				if (body?.key === key) return body.value;
			} catch { /* do not expose settings or the native stdout on a refusal */ }
		}
		throw new AgentChromeError("AGENT_CHROME_OMP_CONFIG", `Could not read effective OMP setting ${key}.`);
	};
	const [url, relay, enabled] = await Promise.all([get("browser.cdpUrl"), get("browser.relay"), get("browser.enabled")]);
	if (enabled !== true || relay !== false) {
		throw new AgentChromeError("AGENT_CHROME_OMP_CONFIG", "The agent OMP profile must enable browser and disable the personal relay.");
	}
	checkEndpoint(url);
}

function exactly(args: string[], key: string, value: string): boolean {
	const label = `--${key}`;
	const values = args.filter(arg => arg === label || arg.startsWith(`${label}=`));
	return values.length === 1 && values[0] === `${label}=${value}`;
}

function checkProfile(path: string, uid: number): void {
	if (canonicalPath(path) !== path) throw new AgentChromeError("AGENT_CHROME_UNSAFE_PROFILE", "The agent Chrome profile path must not redirect through a symlink.");
	try {
		const stat = lstatSync(path);
		if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o022) !== 0) {
			throw new AgentChromeError("AGENT_CHROME_UNSAFE_PROFILE", "The agent Chrome profile must be an owned directory without group/other write permission.");
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

/** All kit launch and endpoint consumers pass through this admission, including warm reuse. */
export async function ensureAgentChrome(connectOnly: boolean, exec = run, owner = userInfo(),
	readArgv = readChromeArgv, route: AgentChromeRoute = {}, ompLauncher?: string, relayOverride = process.env.PI_BROWSER_RELAY): Promise<AgentChromeResult> {
	if (route.endpoint !== undefined) checkEndpoint(route.endpoint);
	if (route.ompProfile !== undefined) {
		if (!listOmpProfiles(owner.homedir).profiles.some(profile => profile.name === route.ompProfile && profile.name !== "default")) {
			throw new AgentChromeError("AGENT_CHROME_OMP_CONFIG", "Select an existing named agent-only OMP profile.");
		}
		await checkOmpBrowser(route.ompProfile, route.cwd, exec, ompLauncher ?? resolveSeatOmp()?.launcher ?? null, relayOverride);
	}
	const home = realpathSync(owner.homedir);
	const state = join(home, ".local", "state", "omp-kit");
	const profile = join(state, "chrome-jfp");
	const argsMatch = (args: string[]) => exactly(args, "user-data-dir", profile)
		&& exactly(args, "profile-directory", PROFILE) && exactly(args, "remote-debugging-port", PORT);
	const validateProfile = () => {
		checkProfile(profile, owner.uid);
		checkProfile(join(profile, PROFILE), owner.uid);
	};
	const finish = (pid: number, action: AgentChromeResult["action"]): AgentChromeResult => {
		validateProfile();
		return { endpoint: ENDPOINT, pid, user_data_dir: profile, action };
	};
	const command = async (argv: string[], deadline_s = 2) => {
		const result = await exec(argv, { deadline_s, max_output_bytes: 2 * 1024 * 1024 });
		if (result.timed_out || result.truncated || result.rc === null) {
			throw new AgentChromeError("AGENT_CHROME_PROBE_FAILED", `${argv[0]} did not return complete output.`);
		}
		return { rc: result.rc, text: decode.decode(result.stdout).trim(), noisy: result.stderr.byteLength !== 0 };
	};
	const listener = async () => {
		const socket = await command(["/usr/sbin/lsof", "-nP", "-a", `-iTCP:${PORT}`, "-sTCP:LISTEN", "-Fpn"]);
		if (socket.rc === 1 && !socket.text && !socket.noisy) return null;
		if (socket.rc !== 0 || socket.noisy) throw new AgentChromeError("AGENT_CHROME_PROBE_FAILED", "Could not inventory the agent CDP port.");
		const [pid, fd, addr, ...rest] = socket.text.split("\n");
		if (!/^p[1-9][0-9]*$/.test(pid) || !fd?.startsWith("f") || addr !== `n${ADDR}` || rest.length) {
			throw new AgentChromeError("AGENT_CHROME_CONFLICT", "The agent CDP port does not have exactly one IPv4 loopback listener.");
		}
		return Number(pid.slice(1));
	};
	const inspect = async () => {
		const pid = await listener();
		const processes = await command(["/bin/ps", "-ww", "-U", String(owner.uid), "-o", "pid=,comm="]);
		if (processes.rc !== 0 || processes.noisy) throw new AgentChromeError("AGENT_CHROME_PROBE_FAILED", "Could not inventory local Chrome processes.");
		let agentPid: number | null = null;
		for (const line of processes.text.split("\n")) {
			const row = /^\s*([1-9][0-9]*)\s+(.+)$/.exec(line);
			if (!row || !Object.hasOwn(CHROMIUM_NAMES, basename(row[2]))) continue;
			const candidate = Number(row[1]);
			const args = readArgv(candidate, row[2]);
			if (args === null) throw new AgentChromeError("AGENT_CHROME_PROBE_FAILED", "A Chromium process changed or its native argv could not be verified.");
			if (args.some(arg => arg.startsWith("--type="))) continue;
			if (row[2] === EXE && argsMatch(args) && agentPid === null) {
				agentPid = candidate;
			} else if (args.some(arg => arg === "--user-data-dir" || arg === `--user-data-dir=${profile}` ||
				arg === "--remote-debugging-pipe" || arg === "--remote-debugging-port" || arg.startsWith("--remote-debugging-port="))) {
				throw new AgentChromeError("AGENT_CHROME_CONFLICT", "Another local Chromium process owns the agent profile or requests automation. No second browser will start.");
			}
		}
		if (pid !== null && pid !== agentPid) {
			throw new AgentChromeError("AGENT_CHROME_CONFLICT", "Port 9225 is not owned by the configured agent Chrome profile.");
		}
		return { pid, agentPid };
	};
	const ready = async () => {
		const { pid, agentPid } = await inspect();
		if (pid === null || await listener() !== pid) return { healthy: null, starting: agentPid !== null };
		validateProfile();
		const version = await command(["/usr/bin/curl", "--disable", "--noproxy", "*", "--max-time", "1", "--max-filesize", "8192", "-fsS", `${ENDPOINT}/json/version`]);
		if (version.rc !== 0) return { healthy: null, starting: true };
		let body: { Browser?: unknown; webSocketDebuggerUrl?: unknown } | null;
		try { body = JSON.parse(version.text); } catch { return { healthy: null, starting: true }; }
		if (typeof body?.Browser !== "string" || !body.Browser.startsWith("Chrome/") ||
				typeof body.webSocketDebuggerUrl !== "string" || !body.webSocketDebuggerUrl.startsWith(`ws://${ADDR}/devtools/browser/`)) return { healthy: null, starting: true };
		const end = await inspect();
		return { healthy: end.pid === pid ? pid : null, starting: end.agentPid !== null };
	};

	const { healthy: warm } = await ready();
	if (warm !== null) return finish(warm, "reused");
	if (connectOnly) throw new AgentChromeError("AGENT_CHROME_NOT_READY", "The shared agent Chrome is not ready; no launch was attempted.");

	validateProfile();
	// An explicit kitlib state root creates only its final directory, not its parents.
	mkdirSync(dirname(state), { recursive: true, mode: 0o700 });
	const lock = await privateLock({ namespace: "browser", name: "chrome-jfp" }, { state_dir: state, deadline_s: 22 });
	try {
		const { healthy, starting } = await ready();
		if (healthy !== null) return finish(healthy, "reused");
		validateProfile();
		if (!starting && await listener() !== null) {
			throw new AgentChromeError("AGENT_CHROME_CONFLICT", "The agent port changed during startup admission; retry the check.");
		}
		if (!starting) {
			mkdirSync(profile, { recursive: true, mode: 0o700 });
			validateProfile();
			const opened = await command(["/usr/bin/open", "-g", "-n", "-a", APP, "--args", `--user-data-dir=${profile}`,
				`--profile-directory=${PROFILE}`, `--remote-debugging-port=${PORT}`, "--remote-debugging-address=127.0.0.1", "--no-first-run", "--no-default-browser-check", "--disk-cache-size=134217728"], 3);
			if (opened.rc !== 0) throw new AgentChromeError("AGENT_CHROME_START_FAILED", "LaunchServices could not start the shared agent Chrome.");
		}
		const deadline = performance.now() + STARTUP_MS;
		do {
			const { healthy: pid } = await ready();
			if (pid !== null) return finish(pid, starting ? "reused" : "started");
			await Bun.sleep(150);
		} while (performance.now() < deadline);
		throw new AgentChromeError("AGENT_CHROME_NOT_READY", "The shared Chrome did not expose healthy CDP before the startup deadline; no second launch was attempted.");
	} finally { lock.release(); }
}

export async function localAgentChrome(connectOnly: boolean, route: AgentChromeRoute = {}): Promise<AgentChromeResult> {
	if (process.platform !== "darwin") throw new AgentChromeError("AGENT_CHROME_UNSUPPORTED", "The shared agent Chrome launcher requires a macOS login.");
	try { return await ensureAgentChrome(connectOnly, run, userInfo(), readChromeArgv, route); }
	catch (error) {
		if (error instanceof AgentChromeError) throw error;
		const reason = error instanceof PrivateLockError ? error.code : "unavailable";
		throw new AgentChromeError("AGENT_CHROME_PROBE_FAILED", `Could not verify or lock the agent Chrome profile (${reason}).`);
	}
}

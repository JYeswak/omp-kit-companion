import { expect, test } from "bun:test";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const mod = await import(process.env.BLIND_ENV_MODULE ?? "../../src/blind-env.ts");
const { buildBlindEnv, isCredentialEnvName, BLIND_ENV_ALLOWLIST } = mod as typeof import("../../src/blind-env.ts");

test("default allowlist is empty and starts from an empty environment", () => {
	expect(buildBlindEnv()).toEqual({});
	expect(buildBlindEnv({ PATH: "/usr/bin", HOME: "/home/seat" })).toEqual({});
});

test("allowlist copies only named values and returns a fresh object", () => {
	const source = { PATH: "/usr/bin", HOME: "/home/seat", OPENAI_API_KEY: "planted-key", BLINDENV1_UNLISTED: "planted" };
	const first = buildBlindEnv(source, ["PATH"]);
	expect(first).toEqual({ PATH: "/usr/bin" });
	expect(Object.keys(first)).toEqual(["PATH"]);
	first.PATH = "/changed";
	expect(source.PATH).toBe("/usr/bin");
	expect(buildBlindEnv(source, ["PATH"])).not.toBe(first);
});

test("allowlist rejects credential-shaped and malformed names", () => {
	expect(() => buildBlindEnv({}, ["OPENAI_API_KEY"])).toThrow(/credential/);
	expect(() => buildBlindEnv({}, ["AWS_SECRET_ACCESS_KEY"])).toThrow(/credential/);
	expect(() => buildBlindEnv({}, ["GITHUB_TOKEN"])).toThrow(/credential/);
	expect(() => buildBlindEnv({}, ["NOT-A-NAME"])).toThrow(/invalid/);
	expect(isCredentialEnvName("SSH_AUTH_SOCK")).toBe(true);
	expect(isCredentialEnvName("PATH")).toBe(false);
});

test("override is allowlist-only and applies over source values", () => {
	expect(buildBlindEnv({ PATH: "/usr/bin" }, ["PATH", "HOME"], { HOME: "/seat" })).toEqual({ PATH: "/usr/bin", HOME: "/seat" });
	expect(() => buildBlindEnv({}, ["PATH"], { HOME: "/seat" })).toThrow(/not in the allowlist/);
	expect(() => buildBlindEnv({}, ["PATH"], { OPENAI_API_KEY: "x" })).toThrow(/credential/);
});

test("default allowlist constant carries no credential-shaped names", () => {
	expect(BLIND_ENV_ALLOWLIST.length).toBeGreaterThan(0);
	for (const name of BLIND_ENV_ALLOWLIST) expect(isCredentialEnvName(name)).toBe(false);
});

test("child, grandchild and tool shell see only allowlisted env, never planted markers", () => {
	const marker = "BLINDENV1_MARKER_TOKEN";
	const credential = "BLINDENV1_API_TOKEN";
	const unlisted = "BLINDENV1_UNLISTED";
	const allowedExtra = "BLINDENV1_ALLOWED";
	const saved = Object.fromEntries([marker, credential, unlisted, allowedExtra].map(name => [name, process.env[name]]));
	process.env[marker] = "planted-marker";
	process.env[credential] = "planted-credential";
	process.env[unlisted] = "planted-unlisted";
	process.env[allowedExtra] = "allowed-value";
	try {
		const allowlist = ["PATH", "HOME", "TMPDIR", allowedExtra];
		const built = buildBlindEnv(process.env, allowlist);
		const serialized = JSON.stringify(built);
		expect(serialized).not.toContain("planted-marker");
		expect(serialized).not.toContain("planted-credential");
		expect(serialized).not.toContain("planted-unlisted");
		for (const name of Object.keys(built)) expect(allowlist).toContain(name);
		expect(built[allowedExtra]).toBe("allowed-value");

		// The child (runSync) spawns a real grandchild inheriting only the child's env,
		// and a tool shell via `/bin/sh -c` with the same env.
		const childScript = [
			'const grandchild = Bun.spawnSync([process.execPath, "-e", "console.log(JSON.stringify(process.env))"], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });',
			'const shell = Bun.spawnSync(["/bin/sh", "-c", "env"], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });',
			'if (grandchild.exitCode !== 0 || shell.exitCode !== 0) { console.error("spawn failed"); process.exit(1); }',
			'console.log(JSON.stringify({ child: process.env, grandchild: JSON.parse(grandchild.stdout.toString()), shell: shell.stdout.toString() }));',
		].join("\n");
		const result = runSync([process.execPath, "-e", childScript], { deadline_s: fixtureDeadlineS(30), env: built });
		expect(result.rc).toBe(0);
		const output = new TextDecoder().decode(result.stdout);
		expect(output).not.toContain("planted-marker");
		expect(output).not.toContain("planted-credential");
		expect(output).not.toContain("planted-unlisted");
		const observed = JSON.parse(output) as { child: Record<string, string>; grandchild: Record<string, string>; shell: string };
		for (const env of [observed.child, observed.grandchild]) {
			for (const name of Object.keys(env)) expect(allowlist).toContain(name);
			expect(env).not.toHaveProperty(marker);
			expect(env).not.toHaveProperty(credential);
			expect(env).not.toHaveProperty(unlisted);
			expect(env[allowedExtra]).toBe("allowed-value");
		}
		const shellNames = observed.shell.split("\n").filter(line => line.includes("=")).map(line => line.slice(0, line.indexOf("=")));
		// /bin/sh synthesizes PWD, SHLVL and _ for itself; nothing else outside the allowlist may appear.
		const shellBuiltins = new Set(["PWD", "SHLVL", "_"]);
		for (const name of shellNames) expect(shellBuiltins.has(name) || allowlist.includes(name)).toBe(true);
		expect(shellNames).not.toContain(marker);
		expect(shellNames).not.toContain(credential);
		expect(shellNames).not.toContain(unlisted);
		expect(observed.shell).toContain(`${allowedExtra}=allowed-value`);
	} finally {
		for (const [name, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
});

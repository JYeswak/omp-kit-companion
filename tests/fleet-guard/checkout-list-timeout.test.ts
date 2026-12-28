import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import fleetGuard from "../../extensions/fleet-guard.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

// OVNFSLEAK1 listing fix: (1) list only the calling folder's checkouts so the cap count no longer
// pays for every checkout in the store; (2) a listing failure names the measured time and the one
// next command a seat can run. Red first: the old listing ran `ovnfs ls --json` over the whole store
// and refused with a bare "cannot list checkouts (unavailable)".

const base = ownedTmp("checkout-list-timeout", { root: join(import.meta.dir, "../../var/agent-tmp") });
afterAll(() => base.cleanup());

const SESSION = "01a15012-af9e-7628-bee6-496084668412";

async function fixtureFolder(suffix: string): Promise<{ cwd: string; bin: string; log: string }> {
	const dir = mkdtempSync(join(base.path, `${suffix}-`));
	const cwd = join(dir, "repo");
	const bin = join(dir, "bin");
	mkdirSync(join(cwd, ".omp"), { recursive: true });
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(cwd, ".omp", "fleet.json"), '{"enabled":true}\n');
	writeFileSync(join(cwd, "fleet.txt"), "x\n");
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.GIT_CEILING_DIRECTORIES = base.path;
	const init = await run(["git", "init", "-q"], { cwd, env, deadline_s: 30, max_output_bytes: 1 << 16 });
	if (init.rc !== 0) throw new Error(`git init failed: ${new TextDecoder().decode(init.stderr)}`);
	const log = join(dir, "ovnfs-argv.log");
	return { cwd, bin, log };
}

function installFakeOvnfs(bin: string, log: string, slowSeconds = 0): void {
	const script = `#!/bin/sh\nprintf '%s\\n' "$@" >> ${JSON.stringify(log)}\n${slowSeconds > 0 ? `sleep ${slowSeconds}\n` : ""}if [ "$1" = "ls" ]; then\n  printf '{"checkouts":[]}\\n'\nfi\n`;
	const file = join(bin, "ovnfs");
	writeFileSync(file, script);
	chmodSync(file, 0o755);
}

function guardHarness(cwd: string) {
	const handlers: Record<string, ((...a: unknown[]) => unknown)[]> = {};
	const pi = { setLabel() {}, on(ev: string, h: (...a: unknown[]) => unknown) { (handlers[ev] ??= []).push(h); } };
	return { handlers, pi };
}

test("OVNFSLEAK1 creation lists only the calling folder's checkouts", async () => {
	const { cwd, bin, log } = await fixtureFolder("scoped");
	installFakeOvnfs(bin, log);
	const savedPath = process.env.PATH ?? "";
	process.env.PATH = `${bin}:${savedPath}`;
	const savedState = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = join(base.path, "state");
	try {
		const { handlers, pi } = guardHarness(cwd);
		await fleetGuard(pi as never, { cwd, pid: 1, env: { AGENT_NAME: "TealPuma" }, seatScratch: { ledgerPath: join(base.path, "ledger.json") } });
		for (const h of handlers.session_start ?? []) await h({}, { cwd, sessionManager: { getSessionId: () => SESSION } });
		const ctx = { cwd, sessionManager: { getSessionId: () => SESSION } };
		const outcome = await handlers.tool_call?.[0]?.({ toolName: "bash", toolCallId: "scoped-1", input: { command: "ovnfs new --name fresh" } }, ctx);
		expect(outcome).toBeUndefined();
		const argv = readFileSync(log, "utf8").trim().split("\n");
		expect(argv).toContain("ls");
		expect(argv).toContain(cwd);
		expect(argv).toContain("--json");
	} finally {
		process.env.PATH = savedPath;
		if (savedState === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedState;
	}
});

test("OVNFSLEAK1 listing timeout refusal names the measured time and the next command", async () => {
	const { cwd, bin, log } = await fixtureFolder("slow");
	installFakeOvnfs(bin, log, 5);
	const savedPath = process.env.PATH ?? "";
	process.env.PATH = `${bin}:${savedPath}`;
	const savedState = process.env.XDG_STATE_HOME;
	process.env.XDG_STATE_HOME = join(base.path, "state");
	try {
		const { handlers, pi } = guardHarness(cwd);
		await fleetGuard(pi as never, { cwd, pid: 1, env: { AGENT_NAME: "TealPuma" }, seatScratch: { ledgerPath: join(base.path, "ledger.json") } });
		for (const h of handlers.session_start ?? []) await h({}, { cwd, sessionManager: { getSessionId: () => SESSION } });
		const ctx = { cwd, sessionManager: { getSessionId: () => SESSION } };
		const outcome = (await handlers.tool_call?.[0]?.({ toolName: "bash", toolCallId: "slow-1", input: { command: "ovnfs new --name slow" } }, ctx)) as { block?: boolean; reason?: string } | undefined;
		expect(outcome?.block).toBe(true);
		const reason = outcome?.reason ?? "";
		expect(reason).toContain("cannot list checkouts");
		expect(reason).toContain("timed out");
		expect(reason).toMatch(/\(\d+\.\ds\)/);
		expect(reason).toContain(`next: run \`ovnfs ls ${cwd}\``);
	} finally {
		process.env.PATH = savedPath;
		if (savedState === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = savedState;
	}
});

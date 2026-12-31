import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const entry = process.env.CLI_MODULE ? resolve(process.env.CLI_MODULE) : resolve(import.meta.dir, "../../src/cli.ts");
const fixtures: string[] = [];
afterEach(() => {
	for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

function workspace(): string {
	const root = ownedTmp("omp-kit-toolgate").path;
	fixtures.push(root);
	return root;
}

type CapsCommand = { name: string; subcommands?: CapsCommand[] };
type CapsResult = { code: number; data: { commands: CapsCommand[] }; stdout: string };

/** Stock-runner simulation: expose exactly the caller-supplied tools, never host /usr/bin tools. */
function robot(args: string[], root: string, bindir: string): CapsResult & { errorsCode: string } {
	const spawned = Bun.spawnSync([process.execPath, entry, ...args], {
		cwd: root,
		env: { ...process.env, HOME: root, XDG_CONFIG_HOME: join(root, "xdg-config"), XDG_STATE_HOME: join(root, "xdg-state"), XDG_DATA_HOME: join(root, "xdg-data"), XDG_CACHE_HOME: join(root, "xdg-cache"), PATH: bindir, OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "", NO_COLOR: "" },
		stdout: "pipe",
		stderr: "pipe",
	});
	const data = JSON.parse(spawned.stdout.toString()) as { data?: { commands?: CapsCommand[] }; errors?: [{ code?: string }] };
	return {
		code: spawned.exitCode,
		data: { commands: data.data?.commands ?? [] },
		stdout: spawned.stdout.toString(),
		errorsCode: data.errors?.[0]?.code ?? "",
	};
}

/** Empty bindir: none of ntm, rch, tern, br, tmux is on PATH. */
function stockBin(): string {
	const dir = ownedTmp("omp-kit-stockbin").path;
	fixtures.push(dir);
	return dir;
}

function fakeBin(tools: string[]): string {
	const dir = ownedTmp("omp-kit-fakebin").path;
	fixtures.push(dir);
	mkdirSync(dir, { recursive: true });
	for (const tool of tools) {
		writeFileSync(join(dir, tool), "#!/bin/sh\nexit 0\n");
		chmodSync(join(dir, tool), 0o755);
	}
	return dir;
}

describe("oq1h.6 tool-gated capabilities", () => {
	test("stock runner omits tool-backed verbs", () => {
		const root = workspace();
		const caps = robot(["capabilities", "--json"], root, stockBin());
		const names = caps.data.commands.map((command) => command.name);
		// land needs only git and the Board (J-2026-11-24-09: Agent Mail retired), so a stock runner keeps it.
		expect(names).toContain("land");
		expect(names).not.toContain("send");
		expect(names).not.toContain("rch");
		const fleet = caps.data.commands.find((command) => command.name === "fleet");
		const fleetNames = (fleet?.subcommands ?? []).map((command) => command.name);
		// The local PID/journal reader has no external tool prerequisite.
		expect(fleetNames).toEqual(["kit-load"]);
		expect(names).not.toContain("tern-ref");
		expect(names).not.toContain("drain");
		const planning = caps.data.commands.find((command) => command.name === "planning");
		expect((planning?.subcommands ?? []).map((child) => child.name)).not.toContain("convert");
	});

	test("stock runner refuses with named codes and exit 3", () => {
		const root = workspace();
		const bin = stockBin();
		const send = robot(["send", "S", "P", "hello", "--json"], root, bin);
		expect(send.code).toBe(3);
		expect(send.errorsCode).toBe("NTM_UNAVAILABLE");
		// tern-ref is retired (RIPSEND1): the verb is an unknown command (exit 2), not tool-gated.
		const tern = robot(["tern-ref", "build", "--json"], root, bin);
		expect(tern.code).toBe(2);
		expect(tern.errorsCode).toBe("UNKNOWN_COMMAND");
	});

	test("stock runner: an unconfirmed --apply refuses CONSENT_REQUIRED (exit 2) before the missing-tool refusal; --yes keeps exit 3", () => {
		const root = workspace();
		const bin = stockBin();
		// The rule is the dispatcher's, not one verb's (save declares no --apply and never asks consent); rch lease is a tool-gated verb that takes --apply.
		const rchUnconfirmed = robot(["rch", "lease", "--slots", "2", "--apply", "--json", "--", "cargo", "test"], root, bin);
		expect(rchUnconfirmed.code).toBe(2);
		expect(rchUnconfirmed.errorsCode).toBe("CONSENT_REQUIRED");
		const rchConfirmed = robot(["rch", "lease", "--slots", "2", "--apply", "--yes", "--json", "--", "cargo", "test"], root, bin);
		expect(rchConfirmed.code).toBe(3);
		expect(rchConfirmed.errorsCode).toBe("RCH_UNAVAILABLE");
	});

	test("planted: fake rch restores rch lease; all fakes restore all verbs", () => {
		const root = workspace();
		const rchOnly = robot(["capabilities", "--json"], root, fakeBin(["rch"]));
		const rchNames = rchOnly.data.commands.map((command) => command.name);
		const rch = rchOnly.data.commands.find((command) => command.name === "rch");
		expect((rch?.subcommands ?? []).map((child) => child.name)).toContain("lease");
		const full = robot(["capabilities", "--json"], root, fakeBin(["ntm", "rch", "tern", "br", "tmux"]));
		expect(full.data.commands.map((command) => command.name)).toEqual(expect.arrayContaining(["land", "send", "rch", "fleet", "tern", "drain"]));
		const planning = full.data.commands.find((command) => command.name === "planning");
		expect((planning?.subcommands ?? []).map((child) => child.name)).toContain("convert");
	});

	test("a complete explicit tool PATH lists every tool-backed verb", () => {
		const root = workspace();
		const caps = robot(["capabilities", "--json"], root, fakeBin(["ntm", "rch", "tern", "br", "tmux"]));
		expect(caps.data.commands.map((command) => command.name)).toEqual(expect.arrayContaining(["land", "send", "rch", "fleet", "tern", "drain"]));
	});
});

describe("LIVESETGATE1 fleet liveset is tool-gated on tern", () => {
	test("tern-only keeps the Tern fleet reads; a stock runner refuses both with TERN_UNAVAILABLE", () => {
		const root = workspace();
		const ternOnly = robot(["capabilities", "--json"], root, fakeBin(["tern"]));
		const ternFleet = ternOnly.data.commands.find((command) => command.name === "fleet");
		expect((ternFleet?.subcommands ?? []).map((child) => child.name)).toEqual(["pause", "resume", "observe", "doctor", "help", "liveset", "tern-window", "kit-load"]);
		const tmuxOnly = robot(["capabilities", "--json"], root, fakeBin(["tmux"]));
		const tmuxNames = (tmuxOnly.data.commands.find((command) => command.name === "fleet")?.subcommands ?? []).map((child) => child.name);
		expect(tmuxNames).toContain("flush-pending");
		expect(tmuxNames).toContain("respawn");
		for (const command of ["pause", "resume", "observe", "doctor", "help"]) expect(tmuxNames).not.toContain(command);
		const stockTools = stockBin();
		for (const command of ["liveset", "tern-window"]) {
			expect(tmuxNames).not.toContain(command);
			const stock = robot(["fleet", command, "--json"], root, stockTools);
			expect(stock.code).toBe(3);
			expect(stock.errorsCode).toBe("TERN_UNAVAILABLE");
		}
	});

	test("an explicit Tern executable can provide the desktop key without a PATH installation", () => {
		const root = workspace();
		const tern = join(root, "fixture-tern");
		writeFileSync(tern, "#!/bin/sh\nprintf '%s\\n' '{\"clients\":[{\"kind\":\"window\",\"window\":\"2\",\"identity\":{\"hops\":[{\"method\":\"local\"}]}}]}'\n", { mode: 0o700 });
		const result = robot(["fleet", "tern-window", "--tern", tern, "--json"], root, stockBin());
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout).data.window_key).toBe("2");
	});
});

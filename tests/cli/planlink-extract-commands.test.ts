/**
 * planlink:extract-commands (ompkit-chats8.22): the planning command descriptor seam
 * (src/planning-command-table.ts) must replay the pinned parent exactly, and a removed
 * planning option must lose its exact argv in the descriptor baseline.
 */
import { expect, jest, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { PLANNING_COMMAND } from "../../src/planning-command-table.ts";
import { COMMANDS, type Command } from "../../src/commands.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

jest.setTimeout(fixtureDeadlineS(60) * 1_000);

const repoRoot = resolve(import.meta.dir, "../..");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function childEnv(root: string): Record<string, string | undefined> {
	const env: Record<string, string | undefined> = { ...process.env };
	delete env.PLANT_PARENT;
	mkdirSync(join(root, "home"), { recursive: true });
	mkdirSync(join(root, "tmp"), { recursive: true });
	mkdirSync(join(root, "bun-cache"), { recursive: true });
	return {
		...env,
		HOME: join(root, "home"),
		TMPDIR: join(root, "tmp"),
		XDG_CONFIG_HOME: join(root, "xdg-config"),
		XDG_STATE_HOME: join(root, "xdg-state"),
		XDG_DATA_HOME: join(root, "xdg-data"),
		XDG_CACHE_HOME: join(root, "xdg-cache"),
		BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(root, "bun-cache"),
		NO_COLOR: "1",
		AGENT_NAME: "",
		BOARD_PROFILE: "",
		FLEET_MAIL_BACKEND: "",
		OMP: "",
		OMP_BIN: "",
		OMP_PATH: "",
		OMP_SRC: "",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CEILING_DIRECTORIES: dirname(repoRoot),
	};
}

function descriptorOf(command: Command): unknown {
	return {
		name: command.name,
		description: command.description,
		usage: command.usage,
		example: command.example,
		flags: command.flags.map(flag => ({ ...flag })),
		subcommands: command.subcommands?.map(subcommand => ({
			name: subcommand.name,
			description: subcommand.description,
			usage: subcommand.usage,
			example: subcommand.example,
			argument: subcommand.argument ?? null,
			runnable: subcommand.runnable ?? false,
			mutation: subcommand.mutation ?? false,
			flags: subcommand.flags.map(flag => ({ ...flag })),
			dataSchema: subcommand.dataSchema ?? null,
		})) ?? null,
	};
}

/** The exact argv surface: subcommand names, usage/example strings and every flag by name/value/repeatability. */
function descriptorDrift(baseline: Command, candidate: Command): string[] {
	const drift: string[] = [];
	for (const key of ["name", "usage", "example"] as const) {
		if (baseline[key] !== candidate[key]) drift.push(`planning ${key} changed`);
	}
	const baselineSubs = baseline.subcommands ?? [];
	const candidateSubs = candidate.subcommands ?? [];
	const names = [...new Set([...baselineSubs.map(sub => sub.name), ...candidateSubs.map(sub => sub.name)])];
	for (const name of names) {
		const base = baselineSubs.find(sub => sub.name === name);
		const cand = candidateSubs.find(sub => sub.name === name);
		if (!base) { drift.push(`planning ${name} added`); continue; }
		if (!cand) { drift.push(`planning ${name} missing`); continue; }
		for (const key of ["usage", "example", "argument"] as const) {
			if ((base[key] ?? null) !== (cand[key] ?? null)) drift.push(`planning ${name}: ${key} changed`);
		}
		const baseFlags = new Map(base.flags.map(flag => [flag.name, flag]));
		const candFlags = new Map(cand.flags.map(flag => [flag.name, flag]));
		for (const [flagName, flag] of baseFlags) {
			const other = candFlags.get(flagName);
			if (!other) { drift.push(`planning ${name}: flag ${flagName} missing`); continue; }
			if (flag.value !== other.value || (flag.repeatable ?? false) !== (other.repeatable ?? false))
				drift.push(`planning ${name}: flag ${flagName} changed`);
		}
		for (const flagName of candFlags.keys()) if (!baseFlags.has(flagName)) drift.push(`planning ${name}: flag ${flagName} added`);
	}
	return drift;
}

function snapshot(root: string, prefix = ""): string[] {
	return readdirSync(root).sort().flatMap(name => {
		const path = join(root, name);
		const rel = relative(root, join(root, prefix, name));
		if (statSync(path).isDirectory()) return [`${rel}:dir`, ...snapshot(path, rel)];
		return [`${rel}:file:${createHash("sha256").update(readFileSync(path)).digest("hex")}`];
	});
}

const PINNED_PARENT = "5997259d9f150576a7aa276b53d71b0cb7a724aa";

/** A parent root: candidate cli.ts plus the pinned parent's src/commands.ts, all other entries symlinked. */
async function parentCli(ownedPath: string): Promise<{ entry: string; commands: readonly Command[] }> {
	const ref = process.env.PLANT_PARENT ?? PINNED_PARENT;
	const env = childEnv(ownedPath);
	const present = runFixture(["git", "cat-file", "-e", `${ref}^{commit}`], {
		cwd: repoRoot,
		env,
		floor_s: 30,
		label: "git cat-file parent commit",
	});
	if (present.rc !== 0) {
		const fetched = runFixture(["git", "fetch", "--quiet", "--depth=1", "origin", ref], {
			cwd: repoRoot,
			env: { ...env, GIT_TERMINAL_PROMPT: "0" },
			floor_s: 30,
			label: "git fetch parent commit",
		});
		expect(fetched.rc, decode(fetched.stderr)).toBe(0);
	}
	const shown = runFixture(["git", "show", `${ref}:src/commands.ts`], {
		cwd: repoRoot,
		env,
		floor_s: 30,
		label: "git show parent commands",
	});
	expect(shown.rc, decode(shown.stderr)).toBe(0);
	const shownCli = runFixture(["git", "show", `${ref}:src/cli.ts`], {
		cwd: repoRoot,
		env,
		floor_s: 30,
		label: "git show parent cli",
	});
	expect(shownCli.rc, decode(shownCli.stderr)).toBe(0);
	const parentRoot = join(ownedPath, "parent");
	const parentSrc = join(parentRoot, "src");
	mkdirSync(parentSrc, { recursive: true });
	for (const name of readdirSync(repoRoot)) {
		if (name === "src" || name === ".git" || name === "var" || name === "node_modules") continue;
		symlinkSync(join(repoRoot, name), join(parentRoot, name));
	}
	for (const name of readdirSync(join(repoRoot, "src"))) {
		if (name === "cli.ts" || name === "commands.ts") continue;
		symlinkSync(join(repoRoot, "src", name), join(parentSrc, name));
	}
	writeFileSync(join(parentSrc, "cli.ts"), decode(shownCli.stdout));
	writeFileSync(join(parentSrc, "commands.ts"), decode(shown.stdout));
	const loaded = await import(join(parentSrc, "commands.ts")) as { COMMANDS: readonly Command[] };
	return { entry: join(parentSrc, "cli.ts"), commands: loaded.COMMANDS };
}

test("control extract-commands", async () => {
	const owned = ownedTmp("planlink-extract-commands-control");
	try {
		const parent = await parentCli(owned.path);
		const parentPlanning = parent.commands.find(command => command.name === "planning");
		const candidatePlanning = COMMANDS.find(command => command.name === "planning");
		expect(parentPlanning).toBeDefined();
		expect(candidatePlanning).toBe(PLANNING_COMMAND);
		// PLANGATERELEASE1 adds the read-only gate subcommand; every parent option stays exact.
		expect(descriptorDrift(parentPlanning!, candidatePlanning!)).toEqual(["planning usage changed", "planning gate added"]);
		expect(candidatePlanning!.subcommands?.some(subcommand => subcommand.name === "gate")).toBe(true);
		const comparable: Command = {
			...candidatePlanning!, description: parentPlanning!.description, usage: parentPlanning!.usage,
			subcommands: candidatePlanning!.subcommands?.filter(subcommand => subcommand.name !== "gate"),
		};
		expect(descriptorOf(comparable)).toEqual(descriptorOf(parentPlanning!));

		const fixture = join(owned.path, "fixture");
		mkdirSync(fixture, { recursive: true });
		const kickoff = join(fixture, "KICKOFF.md");
		writeFileSync(kickoff, [
			"# Kickoff — Ledger",
			"",
			"## What it is",
			"A small tool that reconciles two invoice exports.",
			"",
			"## Who uses it",
			"Dana in accounts payable, every Friday.",
			"",
			"## End state",
			"Friday reconciliation takes minutes and shows only real mismatches.",
			"",
			"## Constraints",
			"Runs offline; no new vendor.",
			"",
		].join("\n"));
		const before = snapshot(fixture);
		const env = childEnv(owned.path);
		const candidateRun = runFixture([process.execPath, join(repoRoot, "src", "cli.ts"), "planning", "kickoff", "check", "--file", kickoff, "--json"], {
			cwd: fixture,
			env,
			floor_s: 30,
			label: "candidate planning kickoff",
		});
		const parentRun = runFixture([process.execPath, parent.entry, "planning", "kickoff", "check", "--file", kickoff, "--json"], {
			cwd: fixture,
			env,
			floor_s: 30,
			label: "parent planning kickoff",
		});
		expect(candidateRun.rc, decode(candidateRun.stderr)).toBe(0);
		expect(parentRun.rc, decode(parentRun.stderr)).toBe(0);
		expect(decode(candidateRun.stdout)).toBe(decode(parentRun.stdout));
		const envelope = JSON.parse(decode(candidateRun.stdout)) as { data?: { kind?: string; overall?: string } };
		expect(envelope.data?.kind).toBe("planning-kickoff");
		expect(envelope.data?.overall).toBe("PASS");
		expect(snapshot(fixture)).toEqual(before);
	} finally {
		owned.cleanup();
	}
});

test("plant extract-commands", () => {
	expect(PLANNING_COMMAND.subcommands?.some(subcommand => subcommand.name === "convert" && subcommand.flags.some(flag => flag.name === "--dry-run"))).toBe(true);
	const baseline = structuredClone(PLANNING_COMMAND) as Command;
	const mutant = structuredClone(PLANNING_COMMAND) as Command;
	const mutantConvert = mutant.subcommands?.find(subcommand => subcommand.name === "convert");
	expect(mutantConvert).toBeDefined();
	const removeIndex = mutantConvert!.flags.findIndex(flag => flag.name === "--dry-run");
	expect(removeIndex).toBeGreaterThanOrEqual(0);
	const remaining = mutantConvert!.flags.filter(flag => flag.name !== "--dry-run");
	Object.assign(mutantConvert!, { flags: remaining });
	const drift = descriptorDrift(baseline, mutant);
	expect(drift).toContain("planning convert: flag --dry-run missing");
	expect(descriptorOf(mutant)).not.toEqual(descriptorOf(baseline));
	expect(descriptorDrift(baseline, baseline)).toEqual([]);
	expect(PLANNING_COMMAND.subcommands?.find(subcommand => subcommand.name === "convert")?.flags.some(flag => flag.name === "--dry-run")).toBe(true);
});

import { expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const repoRoot = resolve(import.meta.dir, "..", "..");
// The exact parent pinned by ompkit-chats8.23; PLANT_PARENT lets a shared replay name it explicitly.
const PINNED_PARENT = "63e5c2e4f344cb868e5891a2485cfcc84291fac6";
const PARENT_REF = process.env.PLANT_PARENT ?? PINNED_PARENT;

jest.setTimeout(fixtureDeadlineS(60) * 1000);

type DispatchModule = typeof import("../../src/planning-cli-dispatch.ts");

function fixtureEnv(ownedPath: string, fixtureDir: string, home: string, tmp: string): Record<string, string> {
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? "",
		HOME: home,
		TMPDIR: tmp,
		XDG_STATE_HOME: join(ownedPath, "state"),
		XDG_CACHE_HOME: join(ownedPath, "cache"),
		OMP_KIT_TEST_CASE_CWD: fixtureDir,
	};
	for (const key of ["LANG", "LC_ALL", "TERM", "USER", "LOGNAME"]) {
		const value = process.env[key];
		if (value !== undefined) env[key] = value;
	}
	return env;
}

/** Write a history-free stand-in tree whose src/cli.ts is the pinned parent's exact cli.ts. */
async function materializeParentCli(ownedPath: string, env: Record<string, string>): Promise<string> {
	const present = await runFixtureAsync(["git", "-C", repoRoot, "cat-file", "-e", `${PARENT_REF}^{commit}`], { cwd: repoRoot, env, floor_s: fixtureDeadlineS(30) });
	if (present.rc !== 0) {
		const fetched = await runFixtureAsync(["git", "-C", repoRoot, "fetch", "--quiet", "--depth=1", "origin", PARENT_REF], {
			cwd: repoRoot, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, floor_s: fixtureDeadlineS(60),
		});
		if (fetched.rc !== 0) throw new Error(`cannot fetch pinned parent ${PARENT_REF} (rc ${fetched.rc}): ${new TextDecoder().decode(fetched.stderr)}`);
	}
	const show = await runFixtureAsync(["git", "-C", repoRoot, "show", `${PARENT_REF}:src/cli.ts`], { cwd: repoRoot, env, floor_s: fixtureDeadlineS(30) });
	if (show.rc !== 0) throw new Error(`cannot read pinned parent ${PARENT_REF}: src/cli.ts (rc ${show.rc}): ${new TextDecoder().decode(show.stderr)}`);
	const pinnedRoot = join(ownedPath, "pinned");
	mkdirSync(join(pinnedRoot, "src"), { recursive: true });
	for (const entry of readdirSync(repoRoot, { withFileTypes: true })) {
		if (["src", ".git", "var"].includes(entry.name)) continue;
		symlinkSync(join(repoRoot, entry.name), join(pinnedRoot, entry.name));
	}
	for (const entry of readdirSync(join(repoRoot, "src"), { withFileTypes: true })) {
		if (entry.name === "cli.ts" || entry.name.includes(".plant-parent.")) continue;
		symlinkSync(join(repoRoot, "src", entry.name), join(pinnedRoot, "src", entry.name));
	}
	writeFileSync(join(pinnedRoot, "src", "cli.ts"), show.stdout);
	return join(pinnedRoot, "src", "cli.ts");
}

async function runCli(cliPath: string, args: readonly string[], cwd: string, env: Record<string, string>) {
	return await runFixtureAsync([process.execPath, "--no-env-file", cliPath, ...args], { cwd, env, floor_s: fixtureDeadlineS(30) });
}

test("control extract-cli", async () => {
	const owned = ownedTmp("planlink-extract-cli");
	try {
		const fixtureDir = join(owned.path, "fixture");
		const home = join(owned.path, "home");
		const tmp = join(owned.path, "tmp");
		for (const dir of [fixtureDir, home, tmp]) mkdirSync(dir, { recursive: true });
		const env = fixtureEnv(owned.path, fixtureDir, home, tmp);
		const planPath = join(fixtureDir, "PLAN.md");
		const kickoffPath = join(fixtureDir, "KICKOFF.md");
		const outPath = join(fixtureDir, "prompt-out.md");
		writeFileSync(planPath, "# Plan\n\n## Problem\n\nA real planning document.\n\n## Acceptance\n\n- [ ] one box\n");
		writeFileSync(kickoffPath, "# Kickoff\n\nWhat: a real kickoff document\nWho: one operator\nEnd state: reviewed plan\nConstraints: no live writes\n");

		const parentCli = await materializeParentCli(owned.path, env);
		const candidateCli = join(repoRoot, "src", "cli.ts");
		const cases: { label: string; args: string[]; out?: string }[] = [
			{ label: "kickoff real input", args: ["planning", "kickoff", "check", "--file", kickoffPath, "--json"] },
			{ label: "prompt refine mutation", args: ["planning", "prompt", "refine", "--plan", planPath, "--out", outPath, "--json"], out: outPath },
			{ label: "kickoff invalid argument", args: ["planning", "kickoff", "--json"] },
			{ label: "prompt invalid flags", args: ["planning", "prompt", "--json"] },
			{ label: "reviews missing flags", args: ["planning", "reviews", "--json"] },
			{ label: "review invalid argument", args: ["planning", "review", "--json"] },
			{ label: "adopt missing flags", args: ["planning", "adopt", "--json"] },
			{ label: "round missing flags", args: ["planning", "round", "--json"] },
			{ label: "process missing flags", args: ["planning", "process", "--json"] },
			{ label: "skills missing flags", args: ["planning", "skills", "--json"] },
		];
		for (const item of cases) {
			if (item.out && existsSync(item.out)) unlinkSync(item.out);
			const parent = await runCli(parentCli, item.args, fixtureDir, env);
			const parentOut = item.out && existsSync(item.out) ? readFileSync(item.out) : null;
			if (item.out && existsSync(item.out)) unlinkSync(item.out);
			const candidate = await runCli(candidateCli, item.args, fixtureDir, env);
			const candidateOut = item.out && existsSync(item.out) ? readFileSync(item.out) : null;
			expect(candidate.rc, item.label).toBe(parent.rc);
			expect(new TextDecoder().decode(candidate.stdout), item.label).toBe(new TextDecoder().decode(parent.stdout));
			expect(new TextDecoder().decode(candidate.stderr), item.label).toBe(new TextDecoder().decode(parent.stderr));
			if (item.out) {
				expect(parentOut, `${item.label} parent output file`).not.toBeNull();
				expect(candidateOut, `${item.label} candidate output file`).not.toBeNull();
				expect(candidateOut?.equals(parentOut ?? Buffer.alloc(0)) ?? false, item.label).toBe(true);
			}
		}
		const kickoff = JSON.parse(new TextDecoder().decode((await runCli(candidateCli, cases[0]!.args, fixtureDir, env)).stdout)) as { data?: { kind?: string } };
		expect(kickoff.data?.kind).toBe("planning-kickoff");
		if (existsSync(outPath)) unlinkSync(outPath);
		const refine = JSON.parse(new TextDecoder().decode((await runCli(candidateCli, cases[1]!.args, fixtureDir, env)).stdout)) as { ok?: boolean; data?: { kind?: string; name?: string } };
		expect(refine.ok).toBe(true);
		expect(refine.data).toMatchObject({ kind: "planning-prompt", name: "refine" });
	} finally {
		owned.cleanup();
	}
});

test("plant extract-cli", async () => {
	const mod = (await import(process.env.PLANNING_CLI_DISPATCH_MODULE ?? "../../src/planning-cli-dispatch.ts")) as DispatchModule;
	const expected = [
		"planning process",
		"planning score",
		"planning gate",
		"planning skills",
		"planning convert",
		"planning prompt",
		"planning kickoff",
		"planning adopt",
		"planning reviews",
		"planning review",
		"planning round",
	];
	const deps = {
		refusal: (code: string, message: string, remediation: string) => ({
			code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" as const,
		}),
		kitRoot: () => repoRoot,
	};
	type Handler = Parameters<DispatchModule["registerPlanningCommandHandlers"]>[1];
	const registry = new Map<string, Handler>();
	mod.registerPlanningCommandHandlers((path, handler) => registry.set(path, handler), deps);

	// Takeover fixture: a dispatch table that answers UNKNOWN_COMMAND for any command it was not handed.
	const takeoverDispatch = (table: Map<string, Handler>, path: string): "HANDLED" | "UNKNOWN_COMMAND" =>
		table.has(path) ? "HANDLED" : "UNKNOWN_COMMAND";

	expect(takeoverDispatch(new Map(), "planning score")).toBe("UNKNOWN_COMMAND");
	expect([...registry.keys()].sort()).toEqual([...expected].sort());
	for (const path of expected) expect(takeoverDispatch(registry, path), path).toBe("HANDLED");

	// Planted negative: dropping one existing planning command from dispatch makes takeover return UNKNOWN_COMMAND.
	const planted = new Map(registry);
	planted.delete("planning prompt");
	expect(takeoverDispatch(planted, "planning prompt")).toBe("UNKNOWN_COMMAND");
	expect(takeoverDispatch(planted, "planning score")).toBe("HANDLED");
});

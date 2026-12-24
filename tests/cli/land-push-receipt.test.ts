// Affected-test source dependencies: src/land-receipt.ts, src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { exactParentSetup, expectUnpublished } from "./land-exact-parent.helpers.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, remoteHead } from "./private-index-land.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// The module is runtime-selected: scripts/plant-parent.sh runs this file against the parent commit's src/land.ts,
// where a fast-only gate receipt is accepted as a plain GREEN with no honest sentence printed.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;
setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(120) * 1000)));

async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

const FAST_ONLY_GATE = [
	"printf 'SKIP focused: fast-only mode leaves test tiers to CI\\n'",
	"printf 'FRESH-GATE: COMPLETION fast-only ci=active\\n'",
	"printf 'FRESH-GATE: GREEN commit=%s\\n' \"$2\"",
].join("\n");

const ADMISSION_GATE = [
	"# omp-kit land-admission v1",
	"printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\"",
].join("\n");

test.each([
	["fast-only completion", FAST_ONLY_GATE],
	["bounded admission", ADMISSION_GATE],
] as const)("HONESTWORD1: a %s land prints the honest sentence with its sha and no bare GREEN", async (_label, gateBody) => {
	const setup = exactParentSetup(null, gateBody);
	const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	delete env.OMP_KIT_GH;
	env.OMP_KIT_DISK_FLOOR_PCT = "0";
	let stderr = "";
	const originalWrite = process.stderr.write;
	process.stderr.write = ((chunk: string | Uint8Array) => {
		stderr += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
		return true;
	}) as typeof process.stderr.write;
	let outcome;
	try {
		outcome = await landIn(setup.work, env, [["--exact-parent", setup.reviewed], ["--apply", true], ["--yes", true]]);
	} finally {
		process.stderr.write = originalWrite;
	}
	expect(outcome.code, JSON.stringify(outcome)).toBe(0);
	expect((outcome.data as { overall?: string }).overall).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(stderr).toContain(`fast checks passed; tests run on GitHub in the background for ${setup.reviewed}`);
	expect(stderr).not.toContain("FRESH-GATE: GREEN");
});

test("HONESTWORD1: a refused fast-only land prints no fast-checks-passed sentence", async () => {
	const setup = exactParentSetup(null, [
		"printf 'SKIP focused: fast-only mode leaves test tiers to CI\\n'",
		"printf 'FRESH-GATE: RED: fast check failed\\n' >&2",
		"exit 1",
	].join("\n"));
	const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	delete env.OMP_KIT_GH;
	env.OMP_KIT_DISK_FLOOR_PCT = "0";
	let stderr = "";
	const originalWrite = process.stderr.write;
	process.stderr.write = ((chunk: string | Uint8Array) => {
		stderr += typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk);
		return true;
	}) as typeof process.stderr.write;
	let outcome;
	try {
		outcome = await landIn(setup.work, env, [["--exact-parent", setup.reviewed], ["--apply", true], ["--yes", true]]);
	} finally {
		process.stderr.write = originalWrite;
	}
	expect(outcome.code, JSON.stringify(outcome)).toBe(1);
	expect(stderr).not.toContain("fast checks passed; tests run on GitHub in the background for ");
	expectUnpublished(setup, setup.reviewed);
});

// Affected-test source dependencies: src/land.ts
import { expect, test } from "bun:test";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

function overallOf(data: unknown): unknown {
	return data !== null && typeof data === "object" && "overall" in data ? data.overall : undefined;
}
import { commandEnvironment, git, hunkSetup, patchHold, remoteHead } from "./private-index-land.helpers.ts";

// The module is runtime-selected: a planted box (scripts/plant-parent.sh) sets LAND_MODULE to the parent's
// src/land.ts, so this file can run against either implementation. A static import cannot express that.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

/** Run landCommand in this process from `cwd` under exactly `env`, restoring cwd and every variable afterwards. */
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

async function parsedTrailers(work: string, message: string): Promise<string[]> {
	const run = await kitRun(["git", "-C", work, "interpret-trailers", "--parse"], {
		cwd: work, stdin: message, deadline_s: fixtureDeadlineS(20), max_output_bytes: 1 << 20,
	});
	if (run.rc !== 0) throw new Error(`git interpret-trailers failed: ${new TextDecoder().decode(run.stderr)}`);
	return new TextDecoder().decode(run.stdout).split("\n").filter((line) => line.trim() !== "");
}

test("LANDPARA1 control: a message whose trailers are the last paragraph gains Authored-On inside that paragraph", async () => {
	const fixture = hunkSetup("none");
	const message = [
		"fix: patch fixture [test]",
		"",
		"Body paragraph stays as written.",
		"",
		"Bead: ompkit-m3ibh",
		"Deploy-Step: none (ships with the next release)",
	].join("\n");
	const env = commandEnvironment(fixture.work, patchHold(), { amDir: fixture.fakeBin, gitEnv: { OMP_LAND_CHECK_CONTENT_FILE: fixture.checkContent, OMP_LAND_CHECK_ADDED_FILE: fixture.checkAdded } });
	const result = await landIn(fixture.work, env, [["--patch", fixture.patch], ["--base", fixture.base], ["--message", message], ["--apply", true], ["--yes", true]]);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(overallOf(result.data)).toBe("PUSHED");
	const landed = remoteHead(fixture.work);
	const landedMessage = git(fixture.work, ["show", "-s", "--format=%B", landed]);
	const trailers = await parsedTrailers(fixture.work, landedMessage);
	expect(trailers).toContain("Bead: ompkit-m3ibh");
	expect(trailers).toContain("Deploy-Step: none (ships with the next release)");
	expect(trailers).toContain(`Authored-On: ${fixture.base}`);
	// One trailer block: Authored-On sits in the same final paragraph as the message's own trailers.
	const paragraphs = landedMessage.trimEnd().split("\n\n");
	expect(paragraphs.at(-1)).toContain("Bead: ompkit-m3ibh");
	expect(paragraphs.at(-1)).toContain(`Authored-On: ${fixture.base}`);
}, fixtureDeadlineS(120) * 1000);

test("LANDPARA1 no trailer block: the body is unchanged and the new trailer is appended as its own paragraph", async () => {
	const fixture = hunkSetup("none");
	const message = ["fix: patch fixture [test]", "", "Body paragraph with no trailers at all."].join("\n");
	const env = commandEnvironment(fixture.work, patchHold(), { amDir: fixture.fakeBin, gitEnv: { OMP_LAND_CHECK_CONTENT_FILE: fixture.checkContent, OMP_LAND_CHECK_ADDED_FILE: fixture.checkAdded } });
	const result = await landIn(fixture.work, env, [["--patch", fixture.patch], ["--base", fixture.base], ["--message", message], ["--apply", true], ["--yes", true]]);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(overallOf(result.data)).toBe("PUSHED");
	const landed = remoteHead(fixture.work);
	const landedMessage = git(fixture.work, ["show", "-s", "--format=%B", landed]).trimEnd();
	expect(landedMessage).toBe(`${message}\n\nAuthored-On: ${fixture.base}`);
	expect(await parsedTrailers(fixture.work, landedMessage)).toEqual([`Authored-On: ${fixture.base}`]);
}, fixtureDeadlineS(120) * 1000);

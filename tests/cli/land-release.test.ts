// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { BoardReservations } from "../../src/fleet-guard/board-reservations.ts";
import type * as LandModule from "../../src/land.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import {
	LAND_DEFAULT_TIMEOUT_MS,
	commandEnvironment,
	fixture,
	git,
	landBoardUrl,
} from "./private-index-land.helpers.ts";

// plant-parent.sh points LAND_MODULE at the parent commit's copy of src/land.ts; a static import cannot serve that seam.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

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

/** Create real BoardReservations holds with saved claim tokens, as a seat's own omp-kit reserve does. */
async function reserveSeatHolds(paths: string[]) {
	const f = fixture();
	for (const path of ["owned.txt", "unpublished.txt"]) writeFileSync(join(f.work, path), `base ${path}\nowner change\n`);
	const env = commandEnvironment(f.work, [], { amDir: f.fakeBin });
	const stateDir = String(env.FLEET_BOARD_RES_STATE);
	mkdirSync(stateDir, { recursive: true });
	const board = new BoardReservations({ url: landBoardUrl, stateDir, token: "t" });
	const project = realpathSync(f.work);
	const grant = await board.reserve(project, "DarkFern", paths, 3600, "ompkit-ycznb");
	expect(grant.conflicts).toEqual([]);
	expect(grant.granted.length).toBe(paths.length);
	return { f, env, board, project };
}

test("RESERVELEAK1 control: a successful land releases the published path's hold and prints the release line", async () => {
	const { f, env, board, project } = await reserveSeatHolds(["owned.txt", "unpublished.txt"]);
	const result = await landIn(f.work, env, [
		["--paths", "owned.txt"],
		["--message", "feat(land): release published hold [test]"],
		["--apply", true],
		["--yes", true],
	]);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const data = result.data as Record<string, unknown>;
	expect(data.overall).toBe("PUSHED");
	const sha = String(data.pushed_sha);
	const text = String(data.text ?? "");
	expect(text).toContain(`released 1 path(s) published under ${sha}`);
	expect(text).toContain("unpublished.txt");
	const remaining = await board.listOpen(project);
	expect(remaining.map((hold) => hold.path)).toEqual(["unpublished.txt"]);
});

test("RESERVELEAK1 unpublished and refused: an unpublished hold stays held and is named; a refused land releases nothing", async () => {
	const success = await reserveSeatHolds(["owned.txt", "unpublished.txt"]);
	const ok = await landIn(success.f.work, success.env, [
		["--paths", "owned.txt"],
		["--message", "feat(land): keep unrelated hold [test]"],
		["--apply", true],
		["--yes", true],
	]);
	expect(ok.code, JSON.stringify(ok)).toBe(0);
	const okData = ok.data as Record<string, unknown>;
	expect(String(okData.text ?? "")).toContain("unpublished.txt");
	expect((await success.board.listOpen(success.project)).map((hold) => hold.path)).toEqual(["unpublished.txt"]);

	const refused = await reserveSeatHolds(["owned.txt"]);
	git(refused.f.work, ["add", "--", "owned.txt"]);
	const result = await landIn(refused.f.work, refused.env, [
		["--paths", "owned.txt"],
		["--message", "feat(land): refused while staged [test]"],
		["--apply", true],
		["--yes", true],
	]);
	expect(result.code).not.toBe(0);
	expect(result.data?.overall).toBe("REFUSED");
	const release = (result.data as Record<string, unknown>).reservation_release as { released?: number; still_held?: string[] } | undefined;
	expect(release?.released).toBe(0);
	expect(release?.still_held).toEqual(["owned.txt"]);
	expect(String((result.data as Record<string, unknown>).text ?? "")).toContain("owned.txt");
	expect((await refused.board.listOpen(refused.project)).map((hold) => hold.path)).toEqual(["owned.txt"]);
});

import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runReservation } from "../../src/board-reservations-cli.ts";
import type * as ReservationsModule from "../../src/fleet-guard/board-reservations.ts";
import { fakeBoard } from "./lib/fake-board.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

// Dynamic: the module path is runtime-selected so the planted-negative run can point BOARD_RESERVATIONS at the parent commit's copy.
const { BoardReservations } = await import(
	process.env.BOARD_RESERVATIONS ?? "../../src/fleet-guard/board-reservations.ts"
) as typeof ReservationsModule;

const boards: Array<ReturnType<typeof fakeBoard>> = [];
afterAll(() => { for (const b of boards) b.stop(); });

function setup() {
	const board = fakeBoard();
	boards.push(board);
	const tmp = ownedTmp("reserve-create");
	const make = (sub: string) => new BoardReservations({
		url: board.url, token: "t", stateDir: join(tmp.path, "state", sub),
	});
	return { board, tmp, make };
}

test("RESERVENEW1 --create reserves an absent path, records created: true, and writes no file", async () => {
	const { board, tmp, make } = setup();
	const missing = join(tmp.path, "src/new-module.ts");
	expect(existsSync(missing)).toBe(false);
	const grant = await make("a").reserve("omp-kit", "SeatA", ["src/new-module.ts"], 600, "ompkit-3mzym", { create: true });
	expect(grant.granted).toHaveLength(1);
	expect(grant.granted[0]!.created).toBe(true);
	expect(board.tasks).toHaveLength(1);
	expect(board.tasks[0]!.labels).toMatchObject({ path: "src/new-module.ts", created: "true" });
	expect(existsSync(missing)).toBe(false);
});

test("RESERVENEW1 existing paths and absent paths without --create behave as before", async () => {
	const { board, tmp, make } = setup();
	const existing = join(tmp.path, "src/existing.ts");
	mkdirSync(join(tmp.path, "src"), { recursive: true });
	writeFileSync(existing, "export {};\n");
	const b = make("a");
	const present = await b.reserve("omp-kit", "SeatA", ["src/existing.ts"], 600, "bead-a");
	expect(present.granted[0]!.created).toBeUndefined();
	expect(board.tasks[0]!.labels.created).toBeUndefined();
	const absent = await b.reserve("omp-kit", "SeatB", ["src/absent.ts"], 600, "bead-b");
	expect(absent.granted[0]!.created).toBeUndefined();
	expect(board.tasks[1]!.labels.created).toBeUndefined();
});

test("RESERVENEW1 runReservation forwards create and the CLI accepts --create", async () => {
	const { board, tmp, make } = setup();
	const repo = join(tmp.path, "repo");
	mkdirSync(repo, { recursive: true });
	await runReservation(
		{ verb: "reserve", globs: ["fresh/one.ts"], project: repo, reason: "ompkit-3mzym", create: true, env: { AGENT_NAME: "SeatA" } },
		make("in-process") as unknown as InstanceType<typeof BoardReservations>,
	);
	expect(board.tasks[0]!.labels).toMatchObject({ path: "fresh/one.ts", created: "true" });
	const cli = join(import.meta.dir, "../../src/cli.ts");
	mkdirSync(join(tmp.path, "xdg/board/local"), { recursive: true });
	writeFileSync(join(tmp.path, "xdg/board/local/t.json"), JSON.stringify({ token: "t" }));
	const result = await runFixtureAsync(
		["bun", cli, "reserve", "fresh/two.ts", "--reason", "ompkit-3mzym", "--create", "--project", repo, "--json"],
		{
			cwd: repo, floor_s: fixtureDeadlineS(30),
			env: {
				PATH: process.env.PATH ?? "", HOME: tmp.path, AGENT_NAME: "SeatB",
				BOARD_URL: board.url, XDG_CONFIG_HOME: join(tmp.path, "xdg"), FLEET_BOARD_RES_STATE: join(tmp.path, "state", "cli"),
				GIT_CEILING_DIRECTORIES: tmp.path,
			},
		},
	);
	const out = JSON.parse(new TextDecoder().decode(result.stdout));
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	expect(out.data.granted[0]!.created).toBe(true);
	expect(board.tasks[1]!.labels).toMatchObject({ path: "fresh/two.ts", created: "true" });
	expect(existsSync(join(repo, "fresh/two.ts"))).toBe(false);
}, fixtureDeadlineS(60) * 1_000);

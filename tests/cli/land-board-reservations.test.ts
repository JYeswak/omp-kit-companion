// Affected-test source dependencies: src/land.ts
// land reads reservations from the Board only (bead ompkit-tnqyr.3): no Agent Mail call, no attestation from an am server.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoardReservations, boardChannel } from "../../src/fleet-guard/board-reservations.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, fixture, landArgs, landBoardUrl, repoRoot, responseCode, scratch, seedBoardHolds } from "./private-index-land.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

const own = { agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 };
const other = { agent: "OtherSeat", path: "owned.txt", exclusive: true, remaining_seconds: 3600 };

test("BOARDNAME1 deep projects keep distinct Board seeds and last-good snapshots", async () => {
	const parent = join(scratch, "a".repeat(110), "b".repeat(110), "c".repeat(110));
	const stateDir = join(scratch, "deep-board-state");
	const online = new BoardReservations({ url: landBoardUrl, stateDir, token: "t" });
	const offline = new BoardReservations({ url: "http://127.0.0.1:1/api/board", stateDir, token: "t" });
	const projects = [own, other].map((hold, i) => {
		const work = join(parent, `project-${i}`);
		mkdirSync(work, { recursive: true });
		const channel = boardChannel(realpathSync(work));
		// The full channel used to be one filename component, despite the directory components fitting.
		expect(Buffer.byteLength(channel)).toBeGreaterThan(255);
		seedBoardHolds(work, [hold]);
		return { project: { channel }, hold };
	});
	for (const { project, hold } of projects) {
		expect((await online.listOpen(project)).map((row) => [row.holder, row.path])).toEqual([[hold.agent, hold.path]]);
	}
	for (const { project, hold } of projects) {
		expect(await offline.check(project, hold.agent, hold.path)).toEqual({ covered: true, conflicts: [] });
	}
});

test("BOARDNAME1 offline checks ignore a legacy-named last-good snapshot", async () => {
	const stateDir = join(scratch, "legacy-board-state");
	mkdirSync(stateDir);
	const now = Date.now();
	// A valid current-format snapshot under the legacy filename: only the name lookup can reject it.
	writeFileSync(join(stateDir, "res_legacy-project.lastgood.json"), JSON.stringify({
		schema: 2,
		at: now,
		holds: [{ id: "1", holder: own.agent, path: own.path, exclusive: true, until: now + 60_000 }],
	}));
	const offline = new BoardReservations({ url: "http://127.0.0.1:1/api/board", stateDir, token: "t", now: () => now });
	await expect(offline.check("legacy-project", own.agent, own.path)).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
	expect(offline.snapshotAgeS("res/legacy-project")).toBeNull();
});

function land(holds: unknown[], options: { reservationMode?: string } = {}) {
	const f = fixture();
	writeFileSync(join(f.work, "owned.txt"), "base owned\nowner change\n");
	return { f, run: () => command(f.work, landArgs("owned.txt"), holds, { amDir: f.fakeBin, ...options }) };
}

test("BOARDLAND1 a fake Board holding another seat's reservation on the staged path refuses the land", () => {
	// Own hold present too, so only the foreign hold can refuse: ignoring the Board would let this land.
	const { run } = land([own, other]);
	const result = run();
	expect(responseCode(result.body), JSON.stringify(result.body)).toBe("RESERVATION_HELD_BY_OTHER");
	expect(JSON.stringify(result.body)).toContain("OtherSeat");
});

test("BOARDLAND1 a glob another seat holds over the staged path refuses too", () => {
	const { run } = land([own, { ...other, path: "*.txt" }]);
	expect(responseCode(run().body)).toBe("RESERVATION_HELD_BY_OTHER");
});

test("BOARDLAND1 your own reservation proceeds past the reservation step and lands", () => {
	const { run } = land([own]);
	const result = run();
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	const data: unknown = result.body.data;
	expect(data !== null && typeof data === "object" && "overall" in data ? data.overall : undefined).toBe("PUSHED");
});

test("BOARDLAND1 no reservation at all: the land takes the holds it needs from a healthy Board and lands, instead of refusing", () => {
	const { run } = land([]);
	const result = run();
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	expect(responseCode(result.body)).toBeUndefined();
	const data: unknown = result.body.data;
	expect(data !== null && typeof data === "object" && "overall" in data ? data.overall : undefined).toBe("PUSHED");
});

test("BOARDLAND1 Board down with no snapshot refuses BOARD_UNREACHABLE and says so", () => {
	const { run } = land([own], { reservationMode: "unavailable" });
	const result = run();
	expect(responseCode(result.body), JSON.stringify(result.body)).toBe("BOARD_UNREACHABLE");
	expect(JSON.stringify(result.body)).toContain("no last-good snapshot exists");
});

test("BOARDLAND1 Board down after a good read refuses BOARD_UNREACHABLE and names the snapshot age, never admitting from it", () => {
	const f = fixture();
	writeFileSync(join(f.work, "owned.txt"), "base owned\nowner change\n");
	const noPass = { amDir: f.fakeBin };
	// A land that reads the Board successfully writes the last-good snapshot into this fixture's state dir.
	command(f.work, landArgs("owned.txt"), [own], noPass);
	const down = command(f.work, landArgs("owned.txt"), [own], { ...noPass, reservationMode: "unavailable" });
	expect(responseCode(down.body), JSON.stringify(down.body)).toBe("BOARD_UNREACHABLE");
	expect(JSON.stringify(down.body)).toMatch(/last-good snapshot is \d+ s old/);
});

test("BOARDLAND1 land.ts has no Agent Mail call on the reservation or owner path", () => {
	const source = readFileSync(join(repoRoot, "src", "land.ts"), "utf8");
	for (const forbidden of ['"robot", "reservations"', '"agents", "resolve-pane"', '"file_reservations"', "AGENT_MAIL_UNAVAILABLE"]) expect(source).not.toContain(forbidden);
});

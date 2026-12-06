// SCRATCHCHANNEL1 (ompkit-pp9o2): a project that opts in with .omp/board-scope = `scratch` shares one Board
// channel (res/scratch) and qualifies every reservation path with its project key; every other project keeps
// its path-derived channel. BOARD_RES_MODULE swaps the module under test (the planted parent-module run).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runReservation } from "../../src/board-reservations-cli.ts";
import type * as Real from "../../src/fleet-guard/board-reservations.ts";
import { boardChannel, boardScopeKey } from "../../src/fleet-guard/board-reservations.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fakeBoard } from "./lib/fake-board.ts";

// The specifier is runtime-selected (BOARD_RES_MODULE swaps in the parent module for the planted run); a static import cannot do that.
const mod = (await import(process.env.BOARD_RES_MODULE ?? "../../src/fleet-guard/board-reservations.ts")) as typeof Real;
const board = fakeBoard();
afterAll(() => board.stop());
const root = ownedTmp("board-scratch-channel").path;

function project(name: string, marker?: string): string {
	const dir = join(root, name);
	mkdirSync(join(dir, ".git"), { recursive: true });
	if (marker !== undefined) {
		mkdirSync(join(dir, ".omp"), { recursive: true });
		writeFileSync(join(dir, ".omp", "board-scope"), marker);
	}
	return realpathSync(dir);
}
const keyOf = (dir: string) => boardScopeKey(boardChannel(dir));
const seat = (name: string) => new mod.BoardReservations({ url: board.url, token: "t", stateDir: join(root, "state", name) });
const tasksIn = (channel: string) => board.tasks.filter((t) => t.channel === channel && t.state === "claimed");

const a = project("scratch-a", "scratch\n");
const b = project("scratch-b", "scratch");
const plain = project("plain");
const other = project("other-marker", "something-else");

test("scratch-channel: marked projects share res/scratch and equal relative paths do not collide; unmarked keep their path channel", async () => {
	expect(await mod.resolveBoardChannel(a)).toBe("res/scratch");
	expect(await mod.resolveBoardChannel(b)).toBe("res/scratch");
	// Under owned scratch but unmarked (a test fixture), and a marker with other content: path channels, unchanged.
	expect(await mod.resolveBoardChannel(plain)).toBe(boardChannel(plain));
	expect(await mod.resolveBoardChannel(other)).toBe(boardChannel(other));
	expect(boardChannel(plain)).not.toBe("res/scratch");

	const first = await seat("a").reserve(a, "SeatA", ["src/x.ts"], 600, "ompkit-pp9o2");
	const second = await seat("b").reserve(b, "SeatB", ["src/x.ts"], 600, "ompkit-pp9o2");
	expect([first.granted.length, first.conflicts.length]).toEqual([1, 0]);
	expect([second.granted.length, second.conflicts.length]).toEqual([1, 0]);
	// Both holds live on the one shared channel, qualified by their own project key.
	expect(tasksIn("res/scratch").map((t) => t.labels.path).sort()).toEqual([`${keyOf(a)}/src/x.ts`, `${keyOf(b)}/src/x.ts`].sort());

	const unmarked = await seat("c").reserve(plain, "SeatC", ["src/x.ts"], 600, "ompkit-pp9o2");
	expect(unmarked.granted.length).toBe(1);
	expect(tasksIn(boardChannel(plain)).map((t) => t.labels.path)).toEqual(["src/x.ts"]);
	for (const [dir, who] of [[a, "a"], [b, "b"], [plain, "c"]] as const) await seat(who).release(dir, who === "a" ? "SeatA" : who === "b" ? "SeatB" : "SeatC");
});

test("scratch-cross-seat: two seats on the same path in the same marked project still conflict", async () => {
	const holder = seat("x");
	const rival = seat("y");
	expect((await holder.reserve(a, "SeatA", ["src/mod/**"], 600, "ompkit-pp9o2")).granted.length).toBe(1);
	const clash = await rival.reserve(a, "SeatB", ["src/mod/a.ts"], 600, "ompkit-pp9o2");
	expect([clash.granted.length, clash.conflicts.map((h: { holder: string }) => h.holder)]).toEqual([0, ["SeatA"]]);
	// The hook-side check sees the same refusal and the holder's own cover.
	expect(await rival.check(a, "SeatB", "src/mod/a.ts")).toMatchObject({ covered: false, conflicts: [{ holder: "SeatA" }] });
	expect(await holder.check(a, "SeatA", "src/mod/a.ts")).toMatchObject({ covered: true, conflicts: [] });
	// The other marked project is untouched by that hold.
	expect(await rival.check(b, "SeatB", "src/mod/a.ts")).toMatchObject({ covered: false, conflicts: [] });
	await holder.release(a, "SeatA");
	expect((await rival.reserve(a, "SeatB", ["src/mod/a.ts"], 600, "ompkit-pp9o2")).granted.length).toBe(1);
	await rival.release(a, "SeatB");
});

test("scratch-cli: the reservations CLI on a marked project reserves the project-qualified path and release frees it", async () => {
	const boardA = seat("cli-a");
	const run = (verb: "reserve" | "release" | "reservations", dir: string, holder: string, globs: string[] = []) =>
		runReservation({ verb, globs, project: dir, reason: "ompkit-pp9o2", holder }, boardA);
	const qualified = `${keyOf(a)}/src/cli.ts`;

	const reserved = await run("reserve", a, "SeatA", ["src/cli.ts"]);
	expect(reserved.code).toBe(0);
	expect(reserved.data.channel).toBe("res/scratch");
	expect((reserved.data.granted as Array<{ path: string }>).map((h) => h.path)).toEqual([qualified]);
	expect(tasksIn("res/scratch").map((t) => t.labels.path)).toEqual([qualified]);

	// Another marked project reserves the same relative path without conflict; each sees only its own hold.
	expect((await run("reserve", b, "SeatB", ["src/cli.ts"])).code).toBe(0);
	const listed = await run("reservations", a, "SeatA");
	expect((listed.data.holds as Array<{ path: string }>).map((h) => h.path)).toEqual([qualified]);

	// A second seat on the same project is refused through the CLI too.
	const refused = await run("reserve", a, "SeatC", ["src/cli.ts"]);
	expect([refused.code, refused.error?.code]).toEqual([1, "RESERVATION_CONFLICT"]);

	const released = await run("release", a, "SeatA", ["src/cli.ts"]);
	expect([released.code, released.data.overall, released.data.released]).toEqual([0, "CHANGED", 1]);
	expect(tasksIn("res/scratch").map((t) => t.labels.path)).toEqual([`${keyOf(b)}/src/cli.ts`]);

	// release with no globs frees only this project's holds, not the other marked project's.
	expect((await run("reserve", a, "SeatB", ["src/one.ts", "src/two.ts"])).code).toBe(0);
	const all = await run("release", a, "SeatB");
	expect(all.data.released).toBe(2);
	expect(tasksIn("res/scratch").map((t) => t.labels.path)).toEqual([`${keyOf(b)}/src/cli.ts`]);
	await run("release", b, "SeatB");
});

test("scratch-long-key: projects deeper than the label cap keep distinct whole path labels and still refuse a rival seat", async () => {
	// A walk inside a gate's own scratch sits under hundreds of path characters; the two projects differ only at the tail.
	const base = join("d".repeat(70), "e".repeat(70), "f".repeat(70));
	const x = project(join(base, "one"), "scratch");
	const y = project(join(base, "two"), "scratch");
	expect(boardChannel(x).length).toBeGreaterThan(200);
	expect(boardChannel(x).slice(0, 200)).toBe(boardChannel(y).slice(0, 200));
	const holder = seat("long-a");
	const rival = seat("long-b");
	expect((await holder.reserve(x, "SeatA", ["src/x.ts"], 600, "ompkit-pp9o2")).granted.length).toBe(1);
	expect((await holder.reserve(y, "SeatA", ["src/x.ts"], 600, "ompkit-pp9o2")).granted.length).toBe(1);
	const labels = tasksIn("res/scratch").map((t) => t.labels.path);
	expect(new Set(labels).size).toBe(2);
	for (const path of labels) expect([path.length <= 200, path.endsWith("/src/x.ts")]).toEqual([true, true]);
	// A rival on the same deep project is refused and sees the holder's cover; the sibling project is untouched.
	const clash = await rival.reserve(x, "SeatB", ["src/x.ts"], 600, "ompkit-pp9o2");
	expect([clash.granted.length, clash.conflicts.map((h: { holder: string }) => h.holder)]).toEqual([0, ["SeatA"]]);
	expect(await rival.check(x, "SeatB", "src/x.ts")).toMatchObject({ covered: false, conflicts: [{ holder: "SeatA" }] });
	expect((await holder.listOpen(x)).map((h: { path: string }) => h.path)).toEqual([`${keyOf(x)}/src/x.ts`]);
	await holder.release(x, "SeatA");
	expect(tasksIn("res/scratch").length).toBe(1);
	await holder.release(y, "SeatA");
	expect(tasksIn("res/scratch").length).toBe(0);
});

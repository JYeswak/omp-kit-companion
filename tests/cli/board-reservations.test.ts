import { afterAll, expect, test } from "bun:test";
import { BoardReservations, boardChannel, globsOverlap } from "../../src/fleet-guard/board-reservations.ts";
import { fakeBoard } from "./lib/fake-board.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const boards: Array<ReturnType<typeof fakeBoard>> = [];
afterAll(() => { for (const b of boards) b.stop(); });

function setup(overlaps?: (a: string, b: string) => boolean) {
	const board = fakeBoard();
	boards.push(board);
	const dir = ownedTmp("board-res").path;
	const make = (sub: string, doFetch?: typeof fetch) => new BoardReservations({ url: board.url, token: "t", stateDir: `${dir}/${sub}`, fetch: doFetch, ...(overlaps ? { overlaps } : {}) });
	return { board, make };
}

const FIXTURES: Array<[string, string, boolean]> = [
	["src/mod/**", "src/mod/a.ts", true],
	["src/mod/a.ts", "src/mod/**", true],
	["src/mod", "src/mod/deep/a.ts", true],
	["src/*.ts", "src/a.ts", true],
	["src/*.ts", "src/mod/a.ts", false],
	["src/mod/**", "src/other/a.ts", false],
	["a.ts", "b.ts", false],
];

test("BOARDLIVE-S4 glob-overlap fixtures", () => {
	for (const [a, b, want] of FIXTURES) expect([a, b, globsOverlap(a, b)]).toEqual([a, b, want]);
});

test("BOARDLIVE-S4 channel naming matches the mirror", () => {
	expect(boardChannel("omp-kit")).toBe("res/omp-kit");
	expect(boardChannel("/Users/josh/Developer/omp-kit")).toBe("res/omp-kit");
});

test("BOARDLIVE-S4 fixtures drive reserve verdicts against a fake Board", async () => {
	for (const [a, b, want] of FIXTURES) {
		const { make } = setup();
		const first = await make("a").reserve("omp-kit", "SeatA", [a]);
		expect(first.granted.length).toBe(1);
		const second = await make("b").reserve("omp-kit", "SeatB", [b]);
		expect([a, b, second.granted.length === 0]).toEqual([a, b, want]);
	}
});

async function race(overlaps?: (a: string, b: string) => boolean): Promise<number> {
	const { make } = setup(overlaps);
	const results = await Promise.all([
		make("a").reserve("omp-kit", "SeatA", ["src/mod/**"]),
		make("b").reserve("omp-kit", "SeatB", ["src/mod/a.ts"]),
	]);
	return results.reduce((n, r) => n + r.granted.length, 0);
}

test("BOARDLIVE-S4 2-way race on overlapping paths grants exactly one", async () => {
	for (let i = 0; i < 20; i++) expect(await race()).toBe(1);
});

test("BOARDLIVE-S4 planted negative: skipping the glob match double-grants", async () => {
	// Exact-string overlap is the broken matcher; the one-winner invariant above fails under it.
	let doubles = 0;
	for (let i = 0; i < 5; i++) if ((await race((a, b) => a === b)) === 2) doubles++;
	expect(doubles).toBe(5);
});

test("BOARDLIVE-S4 renew, release and expiry", async () => {
	const { board, make } = setup();
	const a = make("a");
	const b = make("b");
	await a.reserve("omp-kit", "SeatA", ["src/mod/**"], 60);
	expect((await b.reserve("omp-kit", "SeatB", ["src/mod/x.ts"])).granted).toEqual([]);
	expect((await a.renew("omp-kit", "SeatA", [], 600)).length).toBe(1);
	expect(await a.release("omp-kit", "SeatA")).toBe(1);
	expect(board.tasks[0]!.state).toBe("completed");
	expect((await b.reserve("omp-kit", "SeatB", ["src/mod/x.ts"])).granted.length).toBe(1);
});

test("BOARDRESLAPSE2 replaces a lapsed task without leaving a ready task", async () => {
	const { board, make } = setup();
	const a = make("a");
	await a.reserve("omp-kit", "SeatA", ["src/mod/**"], 60);
	board.tasks[0]!.until = 0;
	expect(await a.listOpen("omp-kit")).toEqual([]);
	const b = make("b");
	const again = await b.reserve("omp-kit", "SeatB", ["src/mod/**"], 60);
	expect(again.granted).toHaveLength(1);
	expect(board.tasks.filter((t) => t.state === "claimed" || t.state === "ready")).toHaveLength(1);
	expect(board.tasks.map((t) => t.state)).toEqual(["canceled", "claimed"]);
	expect(await b.release("omp-kit", "SeatB")).toBe(1);
	expect(board.tasks[1]!.state).toBe("completed");
});

test("BOARDRESLAPSE2 retires all exact-path legacy duplicates before granting a fresh hold", async () => {
	const { board, make } = setup();
	const path = "src/mod/**";
	await make("a").reserve("omp-kit", "SeatA", [path, "keep.ts"], 60);
	for (const task of board.tasks) task.until = 0;
	const first = board.tasks[0]!;
	board.tasks.push({ ...first, id: board.nextId(), labels: { ...first.labels, holder: "SeatB" }, state: "ready" });

	const { granted } = await make("c").reserve("omp-kit", "SeatC", [path], 60);
	expect(granted).toHaveLength(1);
	expect(board.tasks.map((task) => [task.labels.path, task.state])).toEqual([
		[path, "canceled"], ["keep.ts", "ready"], [path, "canceled"], [path, "claimed"],
	]);
});

test("BOARDRESLAPSE2 delayed claim after lapse grants exactly one", async () => {
	const { board, make } = setup();
	const path = "src/mod/**";
	await make("a").reserve("omp-kit", "SeatA", [path], 60);
	const lapsed = board.tasks[0]!;
	lapsed.until = 0;

	const atClaim = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const holdClaim = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const { pathname } = new URL(String(input));
		// Hold A's old-id reclaim (mutant) or fresh create until B has passed its post-claim list.
		if (init?.method === "POST" &&
			(pathname === "/api/board/tasks" || pathname === `/api/board/tasks/${lapsed.id}/claim`)) {
			atClaim.resolve();
			await resume.promise;
		}
		return fetch(input, init);
	}) as typeof fetch;
	const pendingA = make("a", holdClaim).reserve("omp-kit", "SeatA", [path], 60);
	const [a, b] = await Promise.all([pendingA, (async () => {
		try {
			await Promise.race([atClaim.promise, pendingA.then(() => { throw new Error("SeatA never attempted a claim"); })]);
			return await make("b").reserve("omp-kit", "SeatB", [path], 60);
		} finally {
			resume.resolve();
		}
	})()]);

	expect(b.granted).toHaveLength(1);
	const winner = b.granted[0]!.id;
	expect([a.granted, b.granted].map((holds) => holds.map((h) => h.id))).toEqual([[], [winner]]);
	expect(board.tasks.filter((t) => t.state === "claimed").map((t) => String(t.id))).toEqual([winner]);
});

test("BOARDRESLAPSE2 cancels only the holder's released paths after lapse", async () => {
	const { board, make } = setup();
	const a = make("a");
	await a.reserve("omp-kit", "SeatA", ["src/mod/**", "keep.ts"], 60);
	for (const t of board.tasks) t.until = 0;
	// Seed a legacy exact-path duplicate; the current reserve would retire SeatA's row.
	const first = board.tasks[0]!;
	board.tasks.push({ ...first, id: board.nextId(), labels: { ...first.labels, holder: "SeatB" }, state: "ready" });
	const released = await a.release("omp-kit", "SeatA", ["src/mod/a.ts"]);
	expect(board.tasks.map((t) => [t.labels.holder, t.labels.path, t.state])).toEqual([
		["SeatA", "src/mod/**", "canceled"],
		["SeatA", "keep.ts", "ready"],
		["SeatB", "src/mod/**", "ready"],
	]);
	expect(released).toBe(1);
	expect(await a.release("omp-kit", "SeatA")).toBe(1);
	expect(board.tasks[1]!.state).toBe("canceled");
});

test("BOARDLIVE-S4 hook lookup: covered, conflict, and fail-closed last-good cache", async () => {
	const { board, make } = setup();
	const a = make("a");
	await a.reserve("omp-kit", "SeatA", ["src/mod/**"]);
	expect((await a.check("omp-kit", "SeatA", "src/mod/a.ts")).covered).toBe(true);
	const other = await a.check("omp-kit", "SeatB", "src/mod/a.ts");
	expect(other.covered).toBe(false);
	expect(other.conflicts.length).toBe(1);
	board.setDown(true);
	expect((await a.check("omp-kit", "SeatA", "src/mod/a.ts")).covered).toBe(true); // last good
	expect((await make("fresh").check("omp-kit", "SeatA", "src/mod/a.ts")).covered).toBe(false); // no snapshot: refuse
});

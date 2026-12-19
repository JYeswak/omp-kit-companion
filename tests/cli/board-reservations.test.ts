import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runReservation } from "../../src/board-reservations-cli.ts";
import type * as ReservationsModule from "../../src/fleet-guard/board-reservations.ts";
import { fakeBoard, type FakeTask } from "./lib/fake-board.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

// Dynamic: the module path is runtime-selected so the planted-negative run can point BOARD_RESERVATIONS at the parent commit's copy.
const { BoardReservations, ReservationReleaseUnverified, boardChannel, boardChannelFileKey, boardProfile, globsOverlap } =
	await import(process.env.BOARD_RESERVATIONS ?? "../../src/fleet-guard/board-reservations.ts") as typeof ReservationsModule;

const boards: Array<ReturnType<typeof fakeBoard>> = [];
afterAll(() => { for (const b of boards) b.stop(); });

function setup(overlaps?: (a: string, b: string) => boolean) {
	const board = fakeBoard();
	boards.push(board);
	const dir = ownedTmp("board-res").path;
	const make = (sub: string, doFetch?: typeof fetch) => new BoardReservations({ url: board.url, token: "t", stateDir: `${dir}/${sub}`, fetch: doFetch, ...(overlaps ? { overlaps } : {}) });
	return { board, make, dir };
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
	await expect(make("fresh").check("omp-kit", "SeatA", "src/mod/a.ts")).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
});

const channel = "res/omp-kit";
const target = "src/mod/a.ts";

function addTask(board: { tasks: FakeTask[]; nextId: () => number }, path: string, holder: string, state = "claimed", taskChannel = channel) {
	const id = board.nextId();
	const task = { id, channel: taskChannel, labels: { path, holder, exclusive: "1" }, state, epoch: 1, token: `fake-${id}`, until: Date.now() + 120_000 };
	board.tasks.push(task);
	return task;
}

function addPage(board: { tasks: FakeTask[]; nextId: () => number }, state: string, count = 500, taskChannel = channel, holder = "Fill") {
	for (let n = 0; n < count; n++) addTask(board, `unrelated/${n}.ts`, holder, state, taskChannel);
}

function traceFetch(replace?: (url: URL, init?: RequestInit) => Response | Promise<Response | undefined> | undefined) {
	const gets: string[] = [], posts: string[] = [];
	const doFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST") posts.push(url.pathname);
		if (url.searchParams.has("state")) gets.push(`${url.searchParams.get("state")}:${url.searchParams.get("after") ?? "first"}`);
		return (await replace?.(url, init)) ?? fetch(input, init);
	}) as typeof fetch;
	return { gets, posts, doFetch };
}

test("LANDHOLDS1 planted: a conflict on the last path leaves every existing grant untouched", async () => {
	const { board, make } = setup();
	const ours = addTask(board, "keep/**", "SeatA");
	const theirs = addTask(board, "last.ts", "SeatB");
	const before = [ours, theirs].map((task) => ({ ...task }));
	const trace = traceFetch();
	const result = await make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["keep/file.ts", "new.ts", "last.ts"], "LANDHOLDS1");
	expect(result.granted).toEqual([]);
	expect(result.conflicts.map((hold) => [hold.id, hold.path, hold.holder])).toEqual([[String(theirs.id), "last.ts", "SeatB"]]);
	expect(trace.posts).toEqual([]);
	expect(board.tasks).toEqual(before);
});

test("LANDHOLDS1 planted: a late foreign claim rolls back only this land's new grants", async () => {
	const { board, make } = setup();
	const ours = addTask(board, "keep/**", "SeatA");
	let rival: FakeTask | undefined;
	const trace = traceFetch((url, init) => {
		if (url.pathname === "/api/board/tasks" && init?.method === "POST" &&
			JSON.parse(String(init.body)).labels.path === "last.ts") {
			expect(board.tasks.find((task) => task.labels.path === "new.ts")?.state).toBe("claimed");
			rival = addTask(board, "last.ts", "SeatB");
		}
		return undefined;
	});
	const result = await make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["keep/file.ts", "new.ts", "last.ts"], "LANDHOLDS1");
	expect(result.granted).toEqual([]);
	expect(result.conflicts.map((hold) => hold.id)).toEqual([String(rival!.id)]);
	expect(board.tasks.filter((task) => task.state === "claimed")).toEqual([ours, rival!]);
	expect(board.tasks.filter((task) => task.state === "completed").map((task) => task.labels.path)).toEqual(["new.ts", "last.ts"]);
	expect(trace.posts.filter((path) => path.endsWith("/complete"))).toHaveLength(2);
});

test("LANDHOLDS1 releasing successful coverage retains an earlier matching glob", async () => {
	const { board, make } = setup();
	const ours = addTask(board, "keep/**", "SeatA");
	const before = { ...ours };
	const trace = traceFetch();
	const grant = await make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["keep/file.ts", "one.ts", "two.ts"], "LANDHOLDS1");
	expect(grant.conflicts).toEqual([]);
	expect(grant.granted.map((hold) => hold.path)).toEqual(["keep/file.ts", "one.ts", "two.ts"]);
	await grant.release();
	await grant.release();
	expect(board.tasks.filter((task) => task.state === "claimed")).toEqual([before]);
	expect(trace.posts).toEqual([
		"/api/board/tasks", "/api/board/tasks",
		...grant.granted.slice(1).map(({ id }) => `/api/board/tasks/${id}/complete`),
	]);
});

test("LANDHOLDS1 a late transport failure unwinds witnessed new holds without changing an existing claim", async () => {
	const { board, make } = setup();
	const ours = addTask(board, "keep/**", "SeatA");
	const trace = traceFetch((url, init) => {
		if (url.pathname === "/api/board/tasks" && init?.method === "POST" &&
			JSON.parse(String(init.body)).labels.path === "last.ts") {
			throw new Error("fixture lost request before reaching the Board");
		}
		return undefined;
	});
	await expect(make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["keep/file.ts", "new.ts", "last.ts"], "LANDHOLDS1"))
		.rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	expect(board.tasks.filter((task) => task.state === "claimed")).toEqual([ours]);
	expect(board.tasks.find((task) => task.labels.path === "new.ts")?.state).toBe("completed");
});

test("LANDHOLDS1 a replaced epoch is never admitted or ended by the stale claimant", async () => {
	const { board, make } = setup();
	let replaced: FakeTask | undefined;
	const trace = traceFetch((url) => {
		if (url.searchParams.get("state") === "claimed" && !replaced) {
			replaced = board.tasks.find((task) => task.labels.path === "epoch.ts");
			if (replaced) {
				replaced.epoch++;
				replaced.token = "replacement";
			}
		}
		return undefined;
	});
	await expect(make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["epoch.ts", "other.ts"], "LANDHOLDS1"))
		.rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	expect(replaced).toMatchObject({ state: "claimed", epoch: 2, token: "replacement" });
	expect(board.tasks.find((task) => task.labels.path === "other.ts")?.state).toBe("completed");
});

test("LANDHOLDS1 an unresolved prior create does not become a new land-owned claim", async () => {
	const { board, make } = setup();
	const previous = idemBoard(board, "before");
	await expect(make("a", previous.doFetch).reserve("omp-kit", "SeatA", ["pending.ts"]))
		.rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	const trace = traceFetch();
	await expect(make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["new.ts", "pending.ts"], "LANDHOLDS1"))
		.rejects.toThrow("prior create is still unresolved");
	expect(board.tasks).toEqual([]);
	expect(trace.posts).toEqual([]);
});

test("RESERVEJOURNAL1 an expired journal key does not block the path it names", async () => {
	const { board, make, dir } = setup();
	const previous = idemBoard(board, "before");
	await expect(make("a", previous.doFetch).reserve("omp-kit", "SeatA", ["pending.ts"]))
		.rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	// Age every journalled key past PENDING_MAX_AGE_MS (2 x LEASE_MAX_S = 7200 s): the create it names never
	// landed, and before this fix nothing pruned it, because the only prune lived after the refusal.
	const file = join(dir, "a", `${boardProfile("SeatA")}.pending.json`);
	const aged = JSON.parse(readFileSync(file, "utf8")) as Record<string, { at: number }>;
	const keys = Object.keys(aged);
	expect(keys.length).toBeGreaterThan(0);
	for (const key of keys) aged[key].at = Date.now() - 8_000_000;
	writeFileSync(file, JSON.stringify(aged));
	const trace = traceFetch();
	const grant = await make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["new.ts", "pending.ts"], "RESERVEJOURNAL1");
	expect(grant.granted.map((hold) => hold.path).sort()).toEqual(["new.ts", "pending.ts"]);
	// The prune is a view, not a write: only journalCreate may rewrite this file. The behavioural assertion
	// above is the oracle.
});

test("RESERVEJOURNAL1 planted: a live journal key still blocks the path it names", async () => {
	const { board, make, dir } = setup();
	const previous = idemBoard(board, "before");
	await expect(make("a", previous.doFetch).reserve("omp-kit", "SeatA", ["pending.ts"]))
		.rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	// Same shape, unexpired: the prune must not admit it.
	const file = join(dir, "a", `${boardProfile("SeatA")}.pending.json`);
	const live = JSON.parse(readFileSync(file, "utf8")) as Record<string, { at: number }>;
	for (const key of Object.keys(live)) live[key].at = Date.now();
	writeFileSync(file, JSON.stringify(live));
	const trace = traceFetch();
	await expect(make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["new.ts", "pending.ts"], "RESERVEJOURNAL1"))
		.rejects.toThrow("prior create is still unresolved");
	expect(trace.posts).toEqual([]);
});

test("LANDHOLDS1 oversize path labels refuse rather than covering a truncated different path", async () => {
	const { make } = setup();
	const trace = traceFetch();
	await expect(make("a", trace.doFetch).reserveForLand("omp-kit", "SeatA", ["new.ts", "x".repeat(201)], "LANDHOLDS1"))
		.rejects.toThrow("path exceeds the Board label limit");
	expect(trace.posts).toEqual([]);
});

function snapshotFile(dir: string, taskChannel = channel) {
	return join(dir, "a", `${boardChannelFileKey(taskChannel)}.lastgood.json`);
}

function resumeToken(dir: string, id: number, token?: { epoch: number; token: string }) {
	const path = join(dir, "a", `${boardProfile("SeatA")}.tokens.json`);
	if (token) {
		mkdirSync(join(dir, "a"), { recursive: true });
		writeFileSync(path, JSON.stringify({ [id]: token }));
	}
	return () => JSON.parse(readFileSync(path, "utf8"))[String(id)];
}

test("BOARDLIVE-S4 BOARDRESHANDOFF1 page-2 foreign overlap refuses reserve and is in the complete snapshot", async () => {
	const { board, make, dir } = setup();
	addPage(board, "claimed");
	const cursor = board.tasks.at(-1)!.id;
	const other = addTask(board, "src/mod/**", "SeatB");
	const trace = traceFetch();
	const grant = await make("a", trace.doFetch).reserve("omp-kit", "SeatA", [target]);
	expect({ grant, gets: trace.gets, posts: trace.posts }).toMatchObject({
		grant: { granted: [], conflicts: [{ id: String(other.id), holder: "SeatB", path: "src/mod/**" }] },
		gets: ["claimed:first", `claimed:${cursor}`], posts: [],
	});
	const holds = JSON.parse(readFileSync(snapshotFile(dir), "utf8")).holds;
	expect(holds).toHaveLength(501);
	expect(holds.at(-1)).toMatchObject({ id: String(other.id), holder: "SeatB" });
});

test("BOARDRESHANDOFF1 complete multipage no-conflict reserve reads both scans", async () => {
	const { board, make, dir } = setup();
	addPage(board, "claimed");
	const cursor = board.tasks.at(-1)!.id;
	const neighbor = addTask(board, "unrelated/last.ts", "SeatB");
	const trace = traceFetch();
	const grant = await make("a", trace.doFetch).reserve("omp-kit", "SeatA", [target]);
	expect(grant.conflicts).toEqual([]);
	expect(grant.granted).toHaveLength(1);
	expect(trace.gets).toEqual(["claimed:first", `claimed:${cursor}`, "ready:first", "claimed:first", `claimed:${cursor}`]);
	expect(trace.posts).toEqual(["/api/board/tasks"]);
	const holds = JSON.parse(readFileSync(snapshotFile(dir), "utf8")).holds;
	expect(holds).toHaveLength(502);
	expect(holds.slice(-2).map(({ id }: { id: string }) => id)).toEqual([String(neighbor.id), grant.granted[0]!.id]);
});

for (const fault of ["missing first", "missing second", "repeated", "backward", "malformed", "duplicate", "HTTP", "envelope", "transport"]) {
	test(`BOARDLIVE-S4 BOARDRESHANDOFF1 claimed ${fault} refuses without POST or snapshot replacement`, async () => {
		const { board, make, dir } = setup();
		await make("a").listOpen("omp-kit");
		const snapshot = snapshotFile(dir);
		const before = readFileSync(snapshot, "utf8");
		addPage(board, "claimed");
		const cursor = board.tasks.at(-1)!.id;
		addPage(board, "claimed", ["HTTP", "envelope", "transport"].includes(fault) ? 1 : 500);
		const trace = traceFetch(async (url, init) => {
			if (url.searchParams.get("state") !== "claimed") return;
			const after = url.searchParams.get("after");
			if ((fault === "missing first" && after !== null) || (fault !== "missing first" && after === null)) return;
			if (fault === "transport") throw new Error("fixture connection lost");
			if (fault === "HTTP") return new Response("", { status: 503 });
			if (fault === "envelope") return Response.json({ tasks: {} });
			const page = await (await fetch(url, init)).json();
			if (fault.startsWith("missing")) delete page.cursor;
			if (fault === "repeated") page.cursor = after;
			if (fault === "backward") page.cursor = String(cursor - 1);
			if (fault === "malformed") page.cursor = `${after}x`;
			if (fault === "duplicate") page.tasks[1] = page.tasks[0];
			return Response.json(page);
		});
		const a = make("a", trace.doFetch);
		await expect(a.reserve("omp-kit", "SeatA", [target])).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
		expect(trace.posts).toEqual([]);
		expect(trace.gets).toEqual(fault === "missing first" ? ["claimed:first"] : ["claimed:first", `claimed:${cursor}`]);
		expect(readFileSync(snapshot, "utf8")).toBe(before);
		if (fault === "transport") {
			await expect(a.attestedOpen("omp-kit")).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
			expect(readFileSync(snapshot, "utf8")).toBe(before);
		}
	});
}

test("BOARDLIVE-S4 native zero-row cursors prove initial absence and terminal exhaustion", async () => {
	const { board, make } = setup();
	const trace = traceFetch();
	const a = make("a", trace.doFetch);
	expect(await a.listOpen("omp-kit")).toEqual([]);
	expect(trace.gets).toEqual(["claimed:first"]);
	addPage(board, "claimed");
	const cursor = board.tasks.at(-1)!.id;
	trace.gets.length = 0;
	expect((await a.listOpen("omp-kit")).map(({ id }) => id)).toEqual(board.tasks.map(t => String(t.id)));
	expect(trace.gets).toEqual(["claimed:first", `claimed:${cursor}`]);
	expect(trace.posts).toEqual([]);
});

for (const verb of ["reserve", "release"] as const) {
	for (const [state, fault] of [
		["claimed", "omitted"], ["claimed", "nondecimal"],
		["ready", "omitted"], ["ready", "nondecimal"], ["claimed", "backward"],
	] as const) {
		test(`BOARDLIVE-S4 ${verb} rejects malformed zero-row ${state} cursor: ${fault}`, async () => {
			const { board, make, dir } = setup();
			const active = addTask(board, verb === "release" ? target : "keep.ts", "SeatA");
			const proof = { epoch: active.epoch, token: active.token };
			const token = resumeToken(dir, active.id, proof);
			await make("a").listOpen("omp-kit");
			const before = readFileSync(snapshotFile(dir), "utf8");
			if (fault === "backward") addPage(board, "claimed", 499);
			const trace = traceFetch(url => {
				if (url.searchParams.get("state") !== state) return;
				const after = url.searchParams.get("after");
				if (fault === "backward") {
					if (after !== null) return Response.json({ tasks: [], cursor: String(Number(after) - 1) });
				} else {
					return Response.json(fault === "omitted" ? { tasks: [] } : { tasks: [], cursor: "bad" });
				}
			});
			await expect(make("a", trace.doFetch)[verb]("omp-kit", "SeatA", [target])).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
			expect(trace.gets).toEqual(fault === "backward" ? ["claimed:first", `claimed:${board.tasks.at(-1)!.id}`]
				: state === "ready" ? ["claimed:first", "ready:first"] : ["claimed:first"]);
			expect(trace.posts).toEqual([]);
			expect(active.state).toBe("claimed");
			expect(token()).toEqual(proof);
			expect(readFileSync(snapshotFile(dir), "utf8")).toBe(before);
		});
	}
}

for (const verb of ["reserve", "release"] as const) {
	// RESSCAN1: the reserve case names two paths. No POST may precede a failed lapse listing, the first path's create included.
	test(`BOARDLIVE-S4 BOARDRESHANDOFF1 ${verb}${verb === "reserve" ? " RESSCAN1" : ""} late ready-page failure precedes every POST`, async () => {
		const { board, make, dir } = setup();
		await make("a").listOpen("omp-kit");
		const before = readFileSync(snapshotFile(dir), "utf8");
		// Nonoverlapping active own hold for reserve; an exact token-backed active hold for release.
		const active = addTask(board, verb === "release" ? target : "keep.ts", "SeatA");
		const token = resumeToken(dir, active.id, { epoch: active.epoch, token: active.token });
		const lapse = addTask(board, target, "SeatA", "ready");
		for (let n = 0; n < 500; n++) addTask(board, verb === "reserve" ? target : `other/${n}.ts`, "SeatA", "ready");
		const cursor = board.tasks.at(-2)!.id;
		const trace = traceFetch((url) => url.searchParams.get("state") === "ready" && url.searchParams.has("after") ? new Response("", { status: 503 }) : undefined);
		const a = make("a", trace.doFetch);
		const outcome = a[verb]("omp-kit", "SeatA", verb === "reserve" ? ["first.ts", target] : [target]).catch((error: unknown) => String(error));
		expect(await outcome).toContain("BOARD_INVENTORY_INCOMPLETE");
		expect(trace.gets).toEqual(["claimed:first", "ready:first", `ready:${cursor}`]);
		expect(trace.posts).toEqual([]);
		expect([active.state, lapse.state]).toEqual(["claimed", "ready"]);
		expect(token()).toEqual({ epoch: active.epoch, token: active.token });
		expect(readFileSync(snapshotFile(dir), "utf8")).toBe(before);
	});
}

for (const verb of ["reserve", "release"] as const) {
	test(`BOARDLIVE-S4 ${verb} validates short ready cursor without widening cancellation`, async () => {
		const { board, make, dir } = setup();
		await make("a").listOpen("omp-kit");
		const before = readFileSync(snapshotFile(dir), "utf8");
		const active = addTask(board, verb === "release" ? target : "keep.ts", "SeatA");
		const proof = { epoch: active.epoch, token: active.token };
		const token = resumeToken(dir, active.id, proof);
		const lapse = addTask(board, target, "SeatA", "ready");
		const ahead = String(lapse.id + 1);
		const firstReady = (url: URL) => url.searchParams.get("state") === "ready" && !url.searchParams.has("after");
		const malformed = traceFetch(async (url, init) => {
			if (!firstReady(url)) return;
			const page = await (await fetch(url, init)).json();
			return Response.json({ tasks: page.tasks });
		});
		await expect(make("a", malformed.doFetch)[verb]("omp-kit", "SeatA", [target])).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
		expect(malformed.posts).toEqual([]);
		expect(malformed.gets).toEqual(["claimed:first", "ready:first"]);
		expect([active.state, lapse.state]).toEqual(["claimed", "ready"]);
		expect(token()).toEqual(proof);
		expect(readFileSync(snapshotFile(dir), "utf8")).toBe(before);

		const valid = traceFetch(async (url, init) => {
			if (!firstReady(url)) return;
			const page = await (await fetch(url, init)).json();
			return Response.json({ ...page, cursor: ahead });
		});
		const result = await make("a", valid.doFetch)[verb]("omp-kit", "SeatA", [target]);
		expect(valid.gets).toEqual(["claimed:first", "ready:first", `ready:${lapse.id - 1}`,
			...(verb === "reserve" ? ["claimed:first"] : [])]);
		expect(valid.posts).toEqual(verb === "reserve"
			? [`/api/board/tasks/${lapse.id}/cancel`, "/api/board/tasks"]
			: [`/api/board/tasks/${active.id}/complete`, `/api/board/tasks/${lapse.id}/cancel`]);
		expect(lapse.state).toBe("canceled");
		if (verb === "reserve") expect(result).toMatchObject({ granted: [{ path: target }] });
		else expect(result).toBe(2);
	});
}

function isReadyRecheck(url: URL) {
	return url.searchParams.get("state") === "ready" && url.searchParams.get("limit") === "1";
}

for (const verb of ["reserve", "release"] as const) {
	for (const fault of ["omitted", "nondecimal", "backward", "behind row"] as const) {
		test(`BOARDLIVE-S4 ${verb} refuses an invalid exact ready recheck: ${fault}`, async () => {
			const { board, make, dir } = setup();
			const lapse = addTask(board, target, "SeatA", "ready");
			const owned = addTask(board, "keep.ts", "SeatA");
			const neighbor = addTask(board, "keep.ts", "SeatB", "ready");
			const proof = { epoch: owned.epoch, token: owned.token };
			const token = resumeToken(dir, owned.id, proof);
			const after = String(lapse.id - 1);
			const trace = traceFetch(async (url, init) => {
				if (!isReadyRecheck(url)) return;
				if (fault === "omitted") return Response.json({ tasks: [] });
				if (fault === "nondecimal") return Response.json({ tasks: [], cursor: "bad" });
				if (fault === "backward") return Response.json({ tasks: [], cursor: String(lapse.id - 2) });
				const page = await (await fetch(url, init)).json();
				return Response.json({ tasks: page.tasks, cursor: after });
			});
			// A bead-shaped release reason would scope the release (WIPLIMIT1); the recheck tests need the
			// legacy unscoped release, so the dummy reason carries a space for the release verb.
			const result = await runReservation({ verb, project: "omp-kit", holder: "SeatA", globs: [target], reason: verb === "release" ? "release fixture" : "fixture" }, make("a", trace.doFetch));
			expect(result).toMatchObject({ code: 1, data: { overall: "UNVERIFIED" },
				error: { message: expect.stringContaining("BOARD_INVENTORY_INCOMPLETE") } });
			expect(result.data).not.toHaveProperty("released");
			expect(trace.gets).toEqual(["claimed:first", "ready:first", `ready:${after}`]);
			expect(trace.posts).toEqual([]);
			expect(board.tasks.map((t) => t.state)).toEqual(["ready", "claimed", "ready"]);
			expect(token()).toEqual(proof);
			expect(neighbor.state).toBe("ready");
		});
	}

	for (const control of ["initial zero", "terminal echo", "different row"] as const) {
		test(`BOARDLIVE-S4 ${verb} accepts a valid exact ready recheck: ${control}`, async () => {
			const { board, make } = setup();
			const lapse = addTask(board, target, "SeatA", "ready");
			if (control === "initial zero") lapse.id = 1;
			const neighbor = addTask(board, verb === "reserve" && control === "different row" ? target : "keep.ts",
				verb === "release" && control === "different row" ? "SeatA" : "SeatB", "ready");
			neighbor.labels.exclusive = "0";
			const trace = traceFetch((url) => {
				if (isReadyRecheck(url)) lapse.state = "canceled"; // an outside actor changed this row after inventory
				return undefined;
			});
			// A bead-shaped release reason would scope the release (WIPLIMIT1); the recheck tests need the
			// legacy unscoped release, so the dummy reason carries a space for the release verb.
			const result = await runReservation({ verb, project: "omp-kit", holder: "SeatA", globs: [target], reason: verb === "release" ? "release fixture" : "fixture" }, make("a", trace.doFetch));
			expect(trace.gets).toEqual(["claimed:first", "ready:first", `ready:${lapse.id === 1 ? "first" : lapse.id - 1}`,
				...(verb === "reserve" ? ["claimed:first"] : [])]);
			expect(trace.posts).toEqual(verb === "reserve" ? ["/api/board/tasks"] : []);
			expect(neighbor.state).toBe("ready");
			if (verb === "reserve") expect(result).toMatchObject({ code: 0, data: { overall: "CHANGED", granted: [{ path: target }] } });
			else expect(result).toMatchObject({ code: 0, data: { overall: "UNCHANGED", released: 0 } });
		});
	}
}

test("BOARDLIVE-S4 a bad exact ready recheck retains only an earlier confirmed release", async () => {
	const { board, make, dir } = setup();
	const completed = addTask(board, target, "SeatA");
	const token = resumeToken(dir, completed.id, { epoch: completed.epoch, token: completed.token });
	const lapse = addTask(board, target, "SeatA", "ready");
	const later = addTask(board, target, "SeatA", "ready");
	const trace = traceFetch((url) => isReadyRecheck(url) ? Response.json({ tasks: [] }) : undefined);
	const result = await runReservation({ verb: "release", project: "omp-kit", holder: "SeatA", globs: [target] }, make("a", trace.doFetch));
	expect(result).toMatchObject({ code: 1, data: { overall: "UNVERIFIED", confirmed_released: 1 },
		error: { code: "BOARD_RESERVATION_UNRESOLVED", message: expect.stringContaining("BOARD_INVENTORY_INCOMPLETE") } });
	expect(result.data).not.toHaveProperty("released");
	expect(trace.gets).toEqual(["claimed:first", "ready:first", `ready:${lapse.id - 1}`]);
	expect(trace.posts).toEqual([`/api/board/tasks/${completed.id}/complete`]);
	expect([completed.state, lapse.state, later.state]).toEqual(["completed", "ready", "ready"]);
	expect(token()).toBeUndefined();
});

test("BOARDLIVE-S4 release completes the proven hold, names a missing local proof, and leaves it claimed; proven absence is unchanged", async () => {
	const { board, make, dir } = setup();
	const first = addTask(board, target, "SeatA");
	const missing = addTask(board, target, "SeatA");
	const token = resumeToken(dir, first.id, { epoch: first.epoch, token: first.token });
	const trace = traceFetch();
	const a = make("a", trace.doFetch);
	const release = (path: string) => runReservation({ verb: "release", project: "omp-kit", holder: "SeatA", globs: [path] }, a);
	const blocked = await release(target);
	expect(blocked).toMatchObject({ code: 1, data: { overall: "UNVERIFIED", confirmed_released: 1 },
		error: { code: "BOARD_RESERVATION_UNRESOLVED", message: expect.stringContaining(String(missing.id)) } });
	expect(blocked.data).not.toHaveProperty("released");
	expect([first.state, missing.state]).toEqual(["completed", "claimed"]);
	expect(token()).toBeUndefined();
	expect(await release("absent.ts")).toMatchObject({ code: 0, data: { overall: "UNCHANGED", released: 0 } });
	expect(trace.posts).toEqual([`/api/board/tasks/${first.id}/complete`]);
});

for (const fault of ["rejected token", "wrong id", "wrong epoch", "not completed"] as const) {
	test(`BOARDLIVE-S4 release retains unconfirmed proof and reports earlier native completion: ${fault}`, async () => {
		const { board, make, dir } = setup();
		const first = addTask(board, target, "SeatA");
		const second = addTask(board, target, "SeatA");
		const lapse = addTask(board, target, "SeatA", "ready");
		const neighbor = addTask(board, target, "SeatB");
		const proof = { epoch: second.epoch, token: second.token };
		const path = join(dir, "a", `${boardProfile("SeatA")}.tokens.json`);
		mkdirSync(join(dir, "a"), { recursive: true });
		writeFileSync(path, JSON.stringify({ [first.id]: { epoch: first.epoch, token: first.token }, [second.id]: proof }));
		const trace = traceFetch((url, init) => {
			if (init?.method !== "POST" || !url.pathname.endsWith(`/${second.id}/complete`)) return;
			if (fault === "rejected token") return Response.json({ error: { code: "claim_lost" } }, { status: 409 });
			return Response.json({ task: { id: String(fault === "wrong id" ? neighbor.id : second.id), task: {
				epoch: fault === "wrong epoch" ? second.epoch + 1 : second.epoch,
				state: fault === "not completed" ? "claimed" : "completed", claim: null,
			} } });
		});
		const result = await runReservation({ verb: "release", project: "omp-kit", holder: "SeatA", globs: [target] },
			make("a", trace.doFetch));
		expect(result).toMatchObject({ code: 1, data: { overall: "UNVERIFIED", confirmed_released: 1 },
			error: { code: "BOARD_RESERVATION_UNRESOLVED" } });
		expect(result.data).not.toHaveProperty("released");
		expect(trace.posts).toEqual([`/api/board/tasks/${first.id}/complete`, `/api/board/tasks/${second.id}/complete`]);
		expect([first.state, second.state, lapse.state, neighbor.state]).toEqual(["completed", "claimed", "ready", "claimed"]);
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ [second.id]: proof });
	});
}

for (const cleanup of ["confirmed", "unresolved"]) {
	test(`BOARDRESHANDOFF1 RESSCAN1 post-claim rescan failure ends every claim created in the call: cleanup ${cleanup}`, async () => {
		const { board, make, dir } = setup();
		await make("a").listOpen("omp-kit");
		const before = readFileSync(snapshotFile(dir), "utf8");
		addPage(board, "claimed");
		const cursor = board.tasks.at(-1)!.id;
		const neighbor = addTask(board, "keep.ts", "SeatB");
		const staleOwn = addTask(board, "keep-own.ts", "SeatA");
		const paths = [target, "src/mod/b.ts", "src/mod/c.ts"];
		let creates = 0;
		const completeBodies: unknown[] = [];
		const trace = traceFetch(async (url, init) => {
			if (init?.method === "POST" && url.pathname === "/api/board/tasks") {
				const response = await fetch(url, init);
				if (response.status === 201) creates++;
				return response;
			}
			if (creates && url.searchParams.get("state") === "claimed" && url.searchParams.has("after")) return new Response("", { status: 503 });
			if (init?.method === "POST" && url.pathname.endsWith("/complete")) {
				completeBodies.push(JSON.parse(String(init.body)));
				if (cleanup === "unresolved") return new Response("", { status: 503 });
			}
		});
		const result = await make("a", trace.doFetch).reserve("omp-kit", "SeatA", paths).catch((error: unknown) => String(error));
		const mine = board.tasks.slice(-paths.length);
		expect(mine.map((t) => [t.labels.holder, t.labels.path])).toEqual(paths.map((path) => ["SeatA", path]));
		expect(result).toContain(cleanup === "confirmed" ? "BOARD_INVENTORY_INCOMPLETE" : "BOARD_RESERVATION_UNRESOLVED");
		// One rescan follows all three creates; its page-2 failure ends each of them, not only the last.
		expect(trace.gets).toEqual(["claimed:first", `claimed:${cursor}`, "ready:first", "claimed:first", `claimed:${cursor}`]);
		expect(trace.posts).toEqual([...paths.map(() => "/api/board/tasks"), ...mine.map((t) => `/api/board/tasks/${t.id}/complete`)]);
		expect(completeBodies).toMatchObject(mine.map((t) => ({ epoch: t.epoch, token: t.token })));
		expect([neighbor.state, staleOwn.state]).toEqual(["claimed", "claimed"]);
		expect(mine.map((t) => t.state)).toEqual(mine.map(() => cleanup === "confirmed" ? "completed" : "claimed"));
		for (const t of mine) {
			expect(resumeToken(dir, t.id)()).toEqual(cleanup === "confirmed" ? undefined : { epoch: t.epoch, token: t.token });
			expect(String(result)).not.toContain(t.token);
			if (cleanup === "unresolved") expect(String(result)).toContain(String(t.id));
		}
		expect(readFileSync(snapshotFile(dir), "utf8")).toBe(before);
	});
}

for (const verb of ["renew", "release"] as const) {
	test(`BOARDLIVE-S4 BOARDRESHANDOFF1 page-2 exact own ${verb} leaves neighboring holds untouched`, async () => {
		const { board, make, dir } = setup();
		addPage(board, "claimed");
		const mine = addTask(board, target, "SeatA");
		const keep = addTask(board, "keep.ts", "SeatA");
		const foreign = addTask(board, target, "SeatB");
		const token = { epoch: mine.epoch, token: mine.token };
		const before = [keep.until, foreign.until];
		const priorUntil = mine.until;
		const saved = resumeToken(dir, mine.id, token);
		const trace = traceFetch();
		const a = make("a", trace.doFetch);
		if (verb === "renew") {
			expect(await a.renew("omp-kit", "SeatA", [target])).toMatchObject([{ id: String(mine.id) }]);
			expect(mine.until).toBeGreaterThan(priorUntil);
		} else {
			expect(await a.release("omp-kit", "SeatA", [target])).toBe(1);
			expect(mine.state).toBe("completed");
		}
		expect(trace.posts).toEqual([`/api/board/tasks/${mine.id}/${verb === "renew" ? "renew" : "complete"}`]);
		expect([keep.until, foreign.until, keep.state, foreign.state]).toEqual([...before, "claimed", "claimed"]);
		expect(saved()).toEqual(verb === "renew" ? token : undefined);
	});
}

test("BOARDRESHANDOFF1 complete cached evidence is used, but legacy and expired evidence are not", async () => {
	const { board, make, dir } = setup();
	addPage(board, "claimed");
	const mine = addTask(board, "mine.ts", "SeatA");
	const other = addTask(board, "src/mod/**", "SeatB");
	const a = make("a");
	await a.listOpen("omp-kit");
	const path = snapshotFile(dir);
	const complete = readFileSync(path, "utf8");
	board.setDown(true);
	expect(await a.check("omp-kit", "SeatA", "mine.ts")).toMatchObject({ covered: true });
	expect(await a.check("omp-kit", "SeatA", target)).toMatchObject({ conflicts: [{ id: String(other.id) }] });
	const snap = JSON.parse(complete);
	writeFileSync(path, JSON.stringify({ ...snap, holds: snap.holds.map((h: object) => ({ ...h, until: 1 })) }));
	await expect(a.check("omp-kit", "SeatA", "mine.ts")).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
	const legacy = JSON.stringify({ at: snap.at, holds: [{ id: String(mine.id), path: "mine.ts", holder: "SeatA", exclusive: true, until: mine.until }] });
	writeFileSync(path, legacy);
	await expect(a.check("omp-kit", "SeatA", "mine.ts")).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
	expect(readFileSync(path, "utf8")).toBe(legacy);
});

test("BOARDRESHANDOFF1 malformed claim expiry is incomplete; an elapsed valid lease is not active", async () => {
	const { board, make } = setup();
	const mine = addTask(board, target, "SeatB");
	for (const until of [undefined, "not-a-date"]) {
		const trace = traceFetch((url) => url.searchParams.get("state") === "claimed"
			? Response.json({ tasks: [{ message: { id: String(mine.id), labels: mine.labels, task: { state: "claimed", claim: { until } } } }], cursor: String(mine.id) })
			: undefined);
		await expect(make("a", trace.doFetch).reserve("omp-kit", "SeatA", [target])).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
		expect(trace.posts).toEqual([]);
	}
	const elapsed = traceFetch(() => Response.json({ tasks: [{ message: { id: String(mine.id), labels: mine.labels, task: { state: "claimed", claim: { until: new Date(0).toISOString() } } } }], cursor: String(mine.id) }));
	expect(await make("a", elapsed.doFetch).listOpen("omp-kit")).toEqual([]);
});

test("BOARDRESHANDOFF1 changed generation refuses old token writes; proven absent release is zero", async () => {
	const { board, make, dir } = setup();
	const mine = addTask(board, target, "SeatA");
	const old = { epoch: mine.epoch, token: mine.token };
	const saved = resumeToken(dir, mine.id, old);
	// The complete scan was valid; Board's native generation check must win at the write.
	const trace = traceFetch((_url, init) => {
		if (init?.method === "POST" && mine.epoch === old.epoch) { mine.epoch++; mine.token = "new-generation"; }
		return undefined;
	});
	const a = make("a", trace.doFetch);
	expect(await a.renew("omp-kit", "SeatA", [target])).toEqual([]);
	const afterRenew = [...trace.posts];
	await expect(a.release("omp-kit", "SeatA", [target])).rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	expect(trace.posts).toEqual(afterRenew);
	expect(mine.state).toBe("claimed");
	expect(saved()).toEqual(old);
	const before = [...trace.posts];
	expect(await a.release("omp-kit", "SeatA", ["absent.ts"])).toBe(0);
	expect(trace.posts).toEqual(before);
});

async function trackedFixture(dir: string, boardUrl: string) {
	const cwd = join(dir, "repo");
	const xdg = join(dir, "xdg");
	mkdirSync(join(cwd, "src", "mod"), { recursive: true });
	mkdirSync(join(xdg, "board", "local"), { recursive: true });
	writeFileSync(join(xdg, "board", "local", "fixture.json"), JSON.stringify({ token: "fixture-only" }));
	writeFileSync(join(cwd, target), "tracked\n");
	const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: dir,
		BOARD_URL: boardUrl, XDG_CONFIG_HOME: xdg, AGENT_NAME: "SeatA", FLEET_BOARD_RES_STATE: join(dir, "a") };
	for (const args of [["init", "-q"], ["add", "--", target]]) {
		const r = await runFixtureAsync(["git", ...args], { cwd, env });
		expect(r.rc, new TextDecoder().decode(r.stderr)).toBe(0);
	}
	return { cwd, env };
}

async function trackedEdit(fixture: { cwd: string; env: Record<string, string | undefined> }) {
	const guard = new URL("../../src/fleet-guard/reservations.ts", import.meta.url).href;
	const r = await runFixtureAsync(["bun", "-e", `
		import {check} from ${JSON.stringify(guard)};
		const cwd = process.cwd();
		console.log(JSON.stringify(await check({toolName:"write",arguments:{path:"src/mod/a.ts"}},{cwd,repoRoot:cwd,agentName:"SeatA"}) ?? null));
	`], fixture);
	expect(r.rc, new TextDecoder().decode(r.stderr)).toBe(0);
	return JSON.parse(new TextDecoder().decode(r.stdout));
}

function stagedCheck(cwd: string, board: ReservationsModule.BoardReservations) {
	return runReservation({ verb: "reservations", globs: [], project: cwd, checkStaged: true, holder: "SeatA" }, board);
}

test("BOARDRESHANDOFF1 staged unknown is UNVERIFIED and actual tracked edits block", async () => {
	const { board, dir, make } = setup();
	const fixture = await trackedFixture(dir, board.url);
	board.setDown(true);
	const trace = traceFetch();
	const decision = await stagedCheck(fixture.cwd, make("a", trace.doFetch));
	expect(await trackedEdit(fixture)).toMatchObject({ block: true });
	expect(trace.posts).toEqual([]);
	expect(board.tasks).toEqual([]);
	expect(decision).toMatchObject({ code: 1, data: { overall: "UNVERIFIED" }, error: { message: expect.stringContaining("BOARD_INVENTORY_INCOMPLETE") } });
}, { timeout: fixtureDeadlineS(60) * 1000 });

test("BOARDRESHANDOFF1 actual guard blocks a cached or fresh page-2 conflict even with own coverage", async () => {
	const { board, dir, make } = setup();
	const fixture = await trackedFixture(dir, board.url);
	const taskChannel = boardChannel(realpathSync(fixture.cwd));
	addTask(board, "src/mod/**", "SeatA", "claimed", taskChannel);
	expect(await trackedEdit(fixture)).toBeNull();
	addPage(board, "claimed", 499, taskChannel);
	const other = addTask(board, target, "SeatB", "claimed", taskChannel);
	expect(await stagedCheck(fixture.cwd, make("a"))).toMatchObject({ code: 1, data: { overall: "REFUSED", refused: [{ path: target, holders: ["SeatB"] }] } });
	expect(await trackedEdit(fixture)).toMatchObject({ block: true });
	board.setDown(true);
	expect(await make("a").check(fixture.cwd, "SeatA", target)).toMatchObject({ covered: false, conflicts: [{ id: String(other.id) }] });
	expect(await trackedEdit(fixture)).toMatchObject({ block: true });
}, { timeout: fixtureDeadlineS(60) * 1000 });
test("BOARDRESHANDOFF1 canonical fixture channel matches a symlinked temp prefix", async () => {
	const { board, dir, make } = setup();
	const aliasRoot = ownedTmp("board-res-alias").path;
	const alias = join(aliasRoot, "linked");
	symlinkSync(dir, alias);
	const fixture = await trackedFixture(dir, board.url);
	fixture.cwd = join(alias, "repo");
	const taskChannel = boardChannel(realpathSync(fixture.cwd));
	addTask(board, "src/mod/**", "SeatA", "claimed", taskChannel);
	expect(await make("a").check(fixture.cwd, "SeatA", target)).toMatchObject({ covered: true, conflicts: [] });
	expect(await trackedEdit(fixture)).toBeNull();
}, { timeout: fixtureDeadlineS(60) * 1000 });

test("BOARDRESHANDOFF1 unresolvable source ancestry is typed incomplete before any Board request", async () => {
	const { dir, make } = setup();
	const project = join(dir, "broken-checkout");
	mkdirSync(project);
	writeFileSync(join(project, ".git"), "gitdir: no-such-git-dir\n");
	const trace = traceFetch();
	await expect(make("a", trace.doFetch).check(project, "SeatA", target)).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
	expect([trace.gets, trace.posts]).toEqual([[], []]);
});

/** A Board that tells a retried create by its idempotency `id` and honors a client-chosen claim token, as the real Board does: a replayed key answers the task, never its claim. */
function idemBoard(board: ReturnType<typeof fakeBoard>, lose?: "before" | "after") {
	const seen = new Map<string, string>();
	const state = { lose, posts: [] as Array<Record<string, any>> };
	const doFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method !== "POST" || url.pathname !== "/api/board/tasks") return fetch(input, init);
		const body = JSON.parse(String(init.body));
		state.posts.push(body);
		const prior = typeof body.id === "string" ? seen.get(body.id) : undefined;
		if (prior !== undefined) return Response.json({ task: { id: prior } }, { status: 201 });
		if (state.lose === "before") { state.lose = undefined; throw new Error("fixture connection lost"); }
		const response = await fetch(url, init);
		const made = await response.json();
		if (typeof body.id === "string" && typeof body.token === "string") {
			board.tasks.find((t) => String(t.id) === made.task.id)!.token = body.token;
			seen.set(body.id, made.task.id);
			made.claim.token = body.token;
		}
		if (state.lose === "after") { state.lose = undefined; throw new Error("fixture connection lost"); }
		return Response.json(made, { status: 201 });
	}) as typeof fetch;
	return { state, doFetch };
}

function claimedTasks(board: ReturnType<typeof fakeBoard>) { return board.tasks.filter((t) => t.state === "claimed"); }

test("RESIDEM1 a lost create response is recovered by its idempotency key: one hold, never a second", async () => {
	const { board, make, dir } = setup();
	const lossy = idemBoard(board, "after");
	const a = make("a", lossy.doFetch);
	await expect(a.reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1")).rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	expect(board.tasks.map((t) => [t.state, t.labels.holder])).toEqual([["claimed", "SeatA"]]);
	const landed = board.tasks[0]!;
	const retry = await a.reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1");
	expect(retry.granted.map((h) => h.id)).toEqual([String(landed.id)]);
	expect(retry.conflicts).toEqual([]);
	expect(board.tasks).toHaveLength(1);
	// Both creates carried one key and one token; the recovered hold's token is the one the Board holds.
	expect(lossy.state.posts.map((p) => [p.id, p.token])).toEqual([[lossy.state.posts[0]!.id, lossy.state.posts[0]!.token], [lossy.state.posts[0]!.id, lossy.state.posts[0]!.token]]);
	expect(lossy.state.posts[0]!.id).toMatch(/^resv-[0-9a-f]{32}$/);
	expect(JSON.parse(readFileSync(join(dir, "a", `${boardProfile("SeatA")}.tokens.json`), "utf8"))[String(landed.id)]).toEqual({ epoch: landed.epoch, token: landed.token });
	expect(JSON.parse(readFileSync(join(dir, "a", `${boardProfile("SeatA")}.pending.json`), "utf8"))).toEqual({});
	expect(await a.release("omp-kit", "SeatA")).toBe(1);
	expect(landed.state).toBe("completed");
});

test("RESIDEM1 a create that never reached the Board is retried under the same key and makes exactly one hold", async () => {
	const { board, make } = setup();
	const lossy = idemBoard(board, "before");
	const a = make("a", lossy.doFetch);
	await expect(a.reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1")).rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	expect(board.tasks).toHaveLength(0);
	expect((await a.reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1")).granted).toHaveLength(1);
	expect(board.tasks).toHaveLength(1);
	expect(typeof lossy.state.posts[0]!.id).toBe("string");
	expect(lossy.state.posts[1]!.id).toBe(lossy.state.posts[0]!.id);
});

test("RESIDEM1 a repeated reserve renews the holder's own hold in place and creates no second task", async () => {
	const { board, make } = setup();
	const keep = addTask(board, "keep.ts", "SeatA");
	const foreign = addTask(board, "other/**", "SeatB");
	const trace = traceFetch();
	const a = make("a", trace.doFetch);
	const first = await a.reserve("omp-kit", "SeatA", [target], 60, "RESIDEM1");
	const mine = board.tasks.find((t) => String(t.id) === first.granted[0]!.id)!;
	const before = { id: mine.id, epoch: mine.epoch, until: mine.until, keep: keep.until, foreign: foreign.until };
	const again = await a.reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1");
	expect(again.granted).toMatchObject([{ id: String(before.id), path: target, holder: "SeatA", renewed: true }]);
	expect(again.granted[0]!.until).toBe(mine.until);
	expect(mine.until).toBeGreaterThan(before.until);
	expect([mine.id, mine.epoch]).toEqual([before.id, before.epoch]);
	expect(claimedTasks(board).filter((t) => t.labels.path === target)).toHaveLength(1);
	expect(board.tasks).toHaveLength(3);
	expect([keep.until, foreign.until]).toEqual([before.keep, before.foreign]);
	expect(trace.posts).toEqual(["/api/board/tasks", `/api/board/tasks/${before.id}/renew`]);
	// A shorter request leaves the longer lease alone and still creates nothing.
	const longest = mine.until;
	expect((await a.reserve("omp-kit", "SeatA", [target], 30, "RESIDEM1")).granted).toMatchObject([{ id: String(before.id), renewed: true }]);
	expect(mine.until).toBe(longest);
	expect(trace.posts).toHaveLength(2);
	expect(board.tasks).toHaveLength(3);
});

test("RESIDEM1 a reserve after a release gets a fresh key and a fresh hold", async () => {
	const { board, make } = setup();
	const keyed = idemBoard(board);
	const a = make("a", keyed.doFetch);
	const first = await a.reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1");
	expect(await a.release("omp-kit", "SeatA")).toBe(1);
	const second = await a.reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1");
	expect(second.granted).toHaveLength(1);
	expect(second.granted[0]!.id).not.toBe(first.granted[0]!.id);
	expect(keyed.state.posts).toHaveLength(2);
	expect(keyed.state.posts[1]!.id).not.toBe(keyed.state.posts[0]!.id);
	expect(keyed.state.posts[1]!.token).not.toBe(keyed.state.posts[0]!.token);
	expect(board.tasks.map((t) => t.state)).toEqual(["completed", "claimed"]);
});

test("RESIDEM1 a journaled key whose hold lapsed is replaced by one fresh create, not left holding the path", async () => {
	const { board, make } = setup();
	const lossy = idemBoard(board, "after");
	const a = make("a", lossy.doFetch);
	await expect(a.reserve("omp-kit", "SeatA", [target], 60, "RESIDEM1")).rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	board.tasks[0]!.until = 0;
	const retry = await a.reserve("omp-kit", "SeatA", [target], 60, "RESIDEM1");
	expect(retry.granted).toHaveLength(1);
	expect(board.tasks.map((t) => t.state)).toEqual(["canceled", "claimed"]);
	// The first retry replays the journaled key and finds it dead; the one fresh create follows under a new key.
	expect(lossy.state.posts.map((p) => p.id === lossy.state.posts[0]!.id)).toEqual([true, true, false]);
	expect(claimedTasks(board).map((t) => String(t.id))).toEqual([retry.granted[0]!.id]);
});

test("RESIDEM1 release completes every provable hold, then names the tokenless duplicate by id", async () => {
	const { board, make, dir } = setup();
	const proven = addTask(board, target, "SeatA");
	const tokenless = addTask(board, target, "SeatA");
	const other = addTask(board, "keep.ts", "SeatA");
	const foreign = addTask(board, target, "SeatB");
	const path = join(dir, "a", `${boardProfile("SeatA")}.tokens.json`);
	mkdirSync(join(dir, "a"), { recursive: true });
	const otherProof = { epoch: other.epoch, token: other.token };
	writeFileSync(path, JSON.stringify({ [proven.id]: { epoch: proven.epoch, token: proven.token }, [other.id]: otherProof }));
	const trace = traceFetch();
	const a = make("a", trace.doFetch);
	const error = await a.release("omp-kit", "SeatA", [target]).catch((e: unknown) => e) as InstanceType<typeof ReservationReleaseUnverified>;
	expect(error).toBeInstanceOf(ReservationReleaseUnverified);
	expect(error.confirmedReleased).toBe(1);
	expect(error.message).toContain(`task ${tokenless.id}:`);
	expect(error.message).not.toContain(String(proven.id));
	expect([proven.state, tokenless.state, other.state, foreign.state]).toEqual(["completed", "claimed", "claimed", "claimed"]);
	expect(trace.posts).toEqual([`/api/board/tasks/${proven.id}/complete`]);
	expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ [other.id]: otherProof });
	// With nothing tokenless in scope the same release is a plain success.
	expect(await a.release("omp-kit", "SeatA", ["keep.ts"])).toBe(1);
	expect(other.state).toBe("completed");
});

test("RESIDEM1 a lapsed claimed row listed under the ready filter is cancelled as a lapse, not refused as corrupt inventory", async () => {
	const { board, make } = setup();
	await make("b").reserve("omp-kit", "SeatB", [target], 60, "RESIDEM1");
	const lapsed = board.tasks[0]!;
	lapsed.until = 0;
	// The Board answers a lapsed lease under `ready` while the row still says claimed.
	const doFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST" || url.pathname !== "/api/board/tasks" || url.searchParams.get("state") !== "ready") return fetch(input, init);
		const page = await (await fetch(input, init)).json();
		for (const row of page.tasks) if (row.message.id === String(lapsed.id)) {
			row.message.task.state = "claimed";
			row.message.task.claim = { until: new Date(0).toISOString() };
		}
		return Response.json(page);
	}) as typeof fetch;
	const grant = await make("a", doFetch).reserve("omp-kit", "SeatA", [target], 60, "RESIDEM1");
	expect(grant.granted).toHaveLength(1);
	expect(board.tasks.map((t) => t.state)).toEqual(["canceled", "claimed"]);
});

test("RESIDEM1 release retries a transient read failure instead of failing a finished run", async () => {
	const { board, make } = setup();
	await make("a").reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1");
	const hold = board.tasks[0]!;
	let dropped = 0;
	const trace = traceFetch((url) => {
		if (url.searchParams.get("state") !== "claimed" || dropped++ > 0) return undefined;
		throw new Error("fixture connection lost");
	});
	expect(await make("a", trace.doFetch).release("omp-kit", "SeatA")).toBe(1);
	expect(hold.state).toBe("completed");
	expect(trace.gets.filter((g) => g === "claimed:first")).toHaveLength(2);
});

test("RESIDEM1 release does not retry an HTTP refusal or a malformed read", async () => {
	const { board, make } = setup();
	await make("a").reserve("omp-kit", "SeatA", [target], 600, "RESIDEM1");
	const trace = traceFetch((url) => url.searchParams.get("state") === "claimed" ? new Response("", { status: 503 }) : undefined);
	await expect(make("a", trace.doFetch).release("omp-kit", "SeatA")).rejects.toThrow("BOARD_INVENTORY_INCOMPLETE");
	expect(trace.gets).toEqual(["claimed:first"]);
	expect(board.tasks[0]!.state).toBe("claimed");
});

test("RESSCAN1 a 21-path reserve makes 3 reads and 21 creates; repeating it reads once", async () => {
	const { board, make, dir } = setup();
	const foreign = addTask(board, "held/**", "SeatB");
	const paths = Array.from({ length: 21 }, (_, n) => `src/file-${n}.ts`);
	let requests = 0;
	const trace = traceFetch(() => { requests++; return undefined; });
	const a = make("a", trace.doFetch);
	const grant = await a.reserve("omp-kit", "SeatA", paths, 600, "RESSCAN1");
	expect(grant.conflicts).toEqual([]);
	expect(grant.granted.map((h) => h.path)).toEqual(paths);
	expect(trace.gets).toEqual(["claimed:first", "ready:first", "claimed:first"]);
	expect(trace.posts).toEqual(paths.map(() => "/api/board/tasks"));
	expect(requests).toBe(24);
	expect(claimedTasks(board).map((t) => t.labels.path)).toEqual([foreign.labels.path, ...paths]);
	expect(JSON.parse(readFileSync(snapshotFile(dir), "utf8")).holds.map(({ id }: { id: string }) => id)).toEqual(board.tasks.map((t) => String(t.id)));
	// Every path is now the holder's own hold with a longer lease than asked: one read, no write, no second hold.
	trace.gets.length = trace.posts.length = requests = 0;
	const again = await a.reserve("omp-kit", "SeatA", paths, 60, "RESSCAN1");
	expect(again.granted.map((h) => [h.id, h.renewed])).toEqual(grant.granted.map((h) => [h.id, true]));
	expect([trace.gets, trace.posts, requests]).toEqual([["claimed:first"], [], 1]);
	expect(board.tasks).toHaveLength(22);
});

test("RESSCAN1 a create beaten by a lower-id overlapping hold is disposed after the single rescan; the other creates stand", async () => {
	const { board, make, dir } = setup();
	const paths = ["src/a.ts", "src/b.ts", "src/c.ts"] as const;
	let rival: FakeTask | undefined;
	const trace = traceFetch((url, init) => {
		// Another seat claims b.ts after the caller's first scan and just before the caller's own create of it: the lower id wins.
		if (init?.method === "POST" && url.pathname === "/api/board/tasks" && JSON.parse(String(init.body)).labels.path === paths[1])
			rival = addTask(board, paths[1], "SeatB");
		return undefined;
	});
	const grant = await make("a", trace.doFetch).reserve("omp-kit", "SeatA", paths, 600, "RESSCAN1");
	const mine = (path: string) => board.tasks.find((t) => t.labels.holder === "SeatA" && t.labels.path === path)!;
	expect(grant.granted.map((h) => [h.id, h.path])).toEqual([[String(mine(paths[0]).id), paths[0]], [String(mine(paths[2]).id), paths[2]]]);
	expect(grant.conflicts).toMatchObject([{ id: String(rival!.id), holder: "SeatB", path: paths[1] }]);
	expect(trace.gets).toEqual(["claimed:first", "ready:first", "claimed:first"]);
	expect(trace.posts).toEqual([...paths.map(() => "/api/board/tasks"), `/api/board/tasks/${mine(paths[1]).id}/complete`]);
	expect(board.tasks.map((t) => [t.labels.holder, t.labels.path, t.state])).toEqual([
		["SeatA", paths[0], "claimed"], ["SeatB", paths[1], "claimed"], ["SeatA", paths[1], "completed"], ["SeatA", paths[2], "claimed"],
	]);
	expect(resumeToken(dir, mine(paths[1]).id)()).toBeUndefined();
	expect(JSON.parse(readFileSync(snapshotFile(dir), "utf8")).holds.map(({ id }: { id: string }) => id))
		.toEqual([mine(paths[0]), rival!, mine(paths[2])].map((t) => String(t.id)));
});

test("RESSCAN1 one lapse listing serves every path: each path's lapses are cancelled, any holder's, and nothing else", async () => {
	const { board, make } = setup();
	const paths = ["src/a.ts", "src/b.ts"] as const;
	const foreignLapse = addTask(board, paths[0], "SeatB", "ready");
	const ownLapse = addTask(board, paths[1], "SeatA", "ready");
	const bystander = addTask(board, "keep.ts", "SeatB", "ready");
	const trace = traceFetch();
	const grant = await make("a", trace.doFetch).reserve("omp-kit", "SeatA", paths, 600, "RESSCAN1");
	expect(grant.granted.map((h) => h.path)).toEqual([...paths]);
	// One listing, then only the exact-id recheck that precedes each cancel.
	expect(trace.gets).toEqual(["claimed:first", "ready:first", `ready:${foreignLapse.id - 1}`, `ready:${ownLapse.id - 1}`, "claimed:first"]);
	expect(trace.posts).toEqual([`/api/board/tasks/${foreignLapse.id}/cancel`, "/api/board/tasks", `/api/board/tasks/${ownLapse.id}/cancel`, "/api/board/tasks"]);
	expect([foreignLapse.state, ownLapse.state, bystander.state]).toEqual(["canceled", "canceled", "ready"]);
});

test("RESSCAN1 a call that fails part-way still arbitrates what it created; the retry creates only the rest", async () => {
	const { board, make } = setup();
	const paths = ["src/a.ts", "src/b.ts", "src/c.ts"] as const;
	let failing = true;
	let rival: FakeTask | undefined;
	const trace = traceFetch((url, init) => {
		if (init?.method !== "POST" || url.pathname !== "/api/board/tasks") return undefined;
		const path = JSON.parse(String(init.body)).labels.path;
		if (failing && path === paths[0]) rival = addTask(board, paths[0], "SeatB"); // beats the caller's a.ts
		if (failing && path === paths[2]) return new Response("", { status: 503 });
		return undefined;
	});
	const a = make("a", trace.doFetch);
	await expect(a.reserve("omp-kit", "SeatA", paths, 600, "RESSCAN1")).rejects.toThrow("Board reserve HTTP 503");
	// The failed create ends the loop, not the call: the one rescan still runs and the beaten a.ts is ended, so it cannot block its winner.
	expect(trace.gets).toEqual(["claimed:first", "ready:first", "claimed:first"]);
	expect(board.tasks.map((t) => [t.labels.holder, t.labels.path, t.state])).toEqual([
		["SeatB", paths[0], "claimed"], ["SeatA", paths[0], "completed"], ["SeatA", paths[1], "claimed"],
	]);
	expect(trace.posts).toEqual(["/api/board/tasks", "/api/board/tasks", "/api/board/tasks", `/api/board/tasks/${board.tasks[1]!.id}/complete`]);
	const kept = String(board.tasks[2]!.id);
	failing = false;
	trace.gets.length = trace.posts.length = 0;
	const retry = await a.reserve("omp-kit", "SeatA", paths, 60, "RESSCAN1");
	expect(retry.conflicts).toMatchObject([{ id: String(rival!.id), holder: "SeatB" }]);
	expect(retry.granted.map((h) => [h.path, h.renewed])).toEqual([[paths[1], true], [paths[2], undefined]]);
	expect(retry.granted[0]!.id).toBe(kept);
	expect(trace.gets).toEqual(["claimed:first", "ready:first", "claimed:first"]);
	expect(trace.posts).toEqual(["/api/board/tasks"]);
	expect(claimedTasks(board).map((t) => [t.labels.holder, t.labels.path])).toEqual([["SeatB", paths[0]], ["SeatA", paths[1]], ["SeatA", paths[2]]]);
});

test("RESSCAN1 a path named twice in one call is one hold", async () => {
	const { board, make } = setup();
	const trace = traceFetch();
	const grant = await make("a", trace.doFetch).reserve("omp-kit", "SeatA", [target, "keep.ts", target], 600, "RESSCAN1");
	expect(grant.granted.map((h) => [h.path, h.renewed])).toEqual([[target, undefined], ["keep.ts", undefined], [target, true]]);
	expect(grant.granted[2]!.id).toBe(grant.granted[0]!.id);
	expect(board.tasks.map((t) => [t.labels.path, t.state])).toEqual([[target, "claimed"], ["keep.ts", "claimed"]]);
	expect(trace.gets).toEqual(["claimed:first", "ready:first", "claimed:first"]);
	expect(trace.posts).toEqual(["/api/board/tasks", "/api/board/tasks"]);
});
// Dynamic import above keeps this test plantable: the planted-negative run points BOARD_RESERVATIONS at the
// parent commit's copy, where same-holder overlaps still borrow, so the different-bead refusal below fails there.
// Static import cannot work here because the module specifier is runtime-selected by the plant harness.
test("WIPLIMIT1 bead-scoped ownership: a same-seat overlap naming a different bead is refused, the same bead reuses, a bead-scoped release completes only the named hold, and check names the covering bead", async () => {
	const { board, make } = setup();
	const lane1 = make("lane1");
	const lane2 = make("lane2");
	// Lane 1 takes scripts/x.py for bead-A: the grant carries the bead.
	const first = await lane1.reserve("omp-kit", "SeatA", ["scripts/x.py"], 3600, "bead-A");
	expect(first.granted.length).toBe(1);
	expect(first.granted[0]!.bead).toBe("bead-A");
	// The same seat's second lane for another bead is refused; the conflict names the covering bead.
	const clash = await lane2.reserve("omp-kit", "SeatA", ["scripts/x.py"], 3600, "bead-B");
	expect(clash.granted).toEqual([]);
	expect(clash.conflicts.length).toBe(1);
	expect(clash.conflicts[0]!.bead).toBe("bead-A");
	// The same bead reuses the hold in place: no second task, still one grant, no conflict.
	const again = await lane1.reserve("omp-kit", "SeatA", ["scripts/x.py"], 3600, "bead-A");
	expect(again.granted.length).toBe(1);
	expect(again.conflicts).toEqual([]);
	expect(board.tasks.filter((t) => t.state === "claimed").length).toBe(1);
	// A second hold for another bead on another path, then a bead-scoped release completes only bead-A's.
	expect((await lane1.reserve("omp-kit", "SeatA", ["scripts/y.py"], 3600, "bead-B")).granted.length).toBe(1);
	expect(await lane1.release("omp-kit", "SeatA", [], "bead-A")).toBe(1);
	expect(board.tasks.map((t) => [t.labels.path, t.state])).toEqual([["scripts/x.py", "completed"], ["scripts/y.py", "claimed"]]);
	// Check reports the covering bead: the freepath is uncovered, the held path is covered, and a foreign
	// seat's check names bead-B on the conflict.
	const lane3 = make("lane3");
	expect((await lane3.check("omp-kit", "SeatA", "scripts/x.py")).covered).toBe(false);
	expect((await lane3.check("omp-kit", "SeatA", "scripts/y.py")).covered).toBe(true);
	const foreign = await lane3.check("omp-kit", "SeatB", "scripts/y.py");
	expect(foreign.covered).toBe(false);
	expect(foreign.conflicts.length).toBe(1);
	expect(foreign.conflicts[0]!.bead).toBe("bead-B");
});

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoardReservations, boardProfile } from "../../src/fleet-guard/board-reservations.ts";
import { fakeBoard, type FakeTask } from "./lib/fake-board.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const channel = "res/omp-kit";

const boards: Array<ReturnType<typeof fakeBoard>> = [];
afterEach(() => {
	for (const b of boards.splice(0)) b.stop();
});

function setup() {
	const board = fakeBoard();
	boards.push(board);
	const dir = ownedTmp("board-res").path;
	const make = (sub: string, doFetch?: typeof fetch) => new BoardReservations({ url: board.url, token: "t", stateDir: `${dir}/${sub}`, fetch: doFetch });
	return { board, make, dir };
}

interface CreatePost { id: string; token: string; path: string }

/** A Board that tells a retried create by its idempotency key and honors a client-chosen claim token, as the real Board does: a replayed key answers the task, never its claim. */
function idemBoard(board: ReturnType<typeof fakeBoard>, lose?: "before" | "after") {
	const seen = new Map<string, string>();
	const state = { lose, posts: [] as CreatePost[] };
	const doFetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method !== "POST" || url.pathname !== "/api/board/tasks") return fetch(input, init);
		const parsed = JSON.parse(String(init.body)) as { id?: unknown; token?: unknown; labels?: { path?: unknown } };
		if (typeof parsed.id !== "string" || typeof parsed.token !== "string" || typeof parsed.labels?.path !== "string") return fetch(input, init);
		const body = { id: parsed.id, token: parsed.token, path: parsed.labels.path };
		state.posts.push(body);
		const prior = seen.get(body.id);
		if (prior !== undefined) return Response.json({ task: { id: prior } }, { status: 201 });
		if (state.lose === "before") { state.lose = undefined; throw new Error("fixture connection lost"); }
		const response = await fetch(url, init);
		const made = (await response.json()) as { task: { id: string }; claim: { token: string } };
		board.tasks.find((t) => String(t.id) === made.task.id)!.token = body.token;
		seen.set(body.id, made.task.id);
		made.claim.token = body.token;
		if (state.lose === "after") { state.lose = undefined; throw new Error("fixture connection lost"); }
		return Response.json(made, { status: 201 });
	}) as typeof fetch;
	return { state, doFetch };
}

// Real wall-clock delay: the client enforces its 10 s request timeout with a real AbortSignal,
// so fake timers cannot stand in for a reply that arrives past the limit.
function sleepOrAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const abort = () => reject(new DOMException("This operation was aborted", "AbortError"));
	if (signal?.aborted) {
		abort();
		return promise;
	}
	const timer = setTimeout(() => {
		signal?.removeEventListener("abort", abort);
		resolve();
	}, ms);
	signal?.addEventListener("abort", () => {
		clearTimeout(timer);
		abort();
	}, { once: true });
	return promise;
}

function addTask(board: { tasks: FakeTask[]; nextId: () => number }, path: string, holder: string) {
	const id = board.nextId();
	board.tasks.push({ id, channel, labels: { path, holder, exclusive: "1" }, state: "claimed", epoch: 1, token: `fake-${id}`, until: Date.now() + 120_000 });
	return board.tasks[board.tasks.length - 1]!;
}

function plantPending(dir: string, sub: string, holder: string, labelPath: string, entry: { key: string; token: string; at: number }): void {
	mkdirSync(join(dir, sub), { recursive: true });
	writeFileSync(join(dir, sub, `${boardProfile(holder)}.pending.json`), JSON.stringify({
		[channel + "\n" + labelPath]: { ...entry, text: "reserve " + labelPath, lease: 3600 },
	}));
}

function pendingOf(dir: string, sub: string, holder: string): unknown {
	return JSON.parse(readFileSync(join(dir, sub, `${boardProfile(holder)}.pending.json`), "utf8")) as unknown;
}

function claimedTasks(board: ReturnType<typeof fakeBoard>) { return board.tasks.filter((t) => t.state === "claimed"); }

const nine = Array.from({ length: 9 }, (_, i) => `rr/n${i}.ts`);

test("RESERVEREADBACK1 control: a 9-path reserve with no fault grants all nine", async () => {
	const { board, make } = setup();
	const grant = await make("a").reserve("omp-kit", "SeatA", nine, 60);
	expect(grant.granted).toHaveLength(9);
	expect(grant.conflicts).toEqual([]);
	expect(claimedTasks(board)).toHaveLength(9);
});

test("RESERVEREADBACK1 a 3s-late confirmation adopts and grants all nine", async () => {
	const { board, make, dir } = setup();
	const lossy = idemBoard(board);
	let creates = 0;
	const late = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST" && url.pathname === "/api/board/tasks" && ++creates === 2) {
			await lossy.doFetch(input, init); // the create landed server-side; its reply is lost 3 s later
			await Bun.sleep(3000);
			throw new Error("fixture late confirmation lost");
		}
		return lossy.doFetch(input, init);
	}) as typeof fetch;
	const grant = await make("a", late).reserve("omp-kit", "SeatA", nine, 60);
	expect(grant.granted).toHaveLength(9);
	expect(grant.conflicts).toEqual([]);
	expect(claimedTasks(board)).toHaveLength(9);
	// Adopted, not retried: every idempotency key was posted exactly once.
	expect(new Set(lossy.state.posts.map((p) => p.id)).size).toBe(9);
	expect(pendingOf(dir, "a", "SeatA")).toEqual({});
});

test("RESERVEREADBACK1 a lost reply although written adopts with one hold", async () => {
	const { board, make } = setup();
	const lossy = idemBoard(board);
	let creates = 0;
	const lost = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST" && url.pathname === "/api/board/tasks" && ++creates === 2) {
			await lossy.doFetch(input, init);
			throw new Error("fixture reply lost although written");
		}
		return lossy.doFetch(input, init);
	}) as typeof fetch;
	const grant = await make("a", lost).reserve("omp-kit", "SeatA", ["rr/a.ts", "rr/b.ts", "rr/c.ts"], 60);
	expect(grant.granted).toHaveLength(3);
	expect(claimedTasks(board)).toHaveLength(3);
	expect(new Set(lossy.state.posts.map((p) => p.id)).size).toBe(3);
});

test("RESERVEREADBACK1 an 11s-past-limit abort adopts via readback", async () => {
	const { board, make } = setup();
	const lossy = idemBoard(board);
	let creates = 0;
	const slow = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method !== "POST" || url.pathname !== "/api/board/tasks" || ++creates !== 2) return lossy.doFetch(input, init);
		const landed = await lossy.doFetch(input, init); // landed fast; the reply arrives past the 10 s request limit
		await sleepOrAbort(11_000, init?.signal);
		return landed;
	}) as typeof fetch;
	const grant = await make("a", slow).reserve("omp-kit", "SeatA", ["rr/x.ts", "rr/y.ts", "rr/z.ts"], 60);
	expect(grant.granted).toHaveLength(3);
	expect(claimedTasks(board)).toHaveLength(3);
	expect(new Set(lossy.state.posts.map((p) => p.id)).size).toBe(3);
}, 20_000); // product-deadline: the reply must arrive past the client's real 10 s request timeout, so the test budget exceeds it.

test("RESERVEREADBACK1 a create that never landed retries once with the same key", async () => {
	const { board, make } = setup();
	const lossy = idemBoard(board);
	let dropped = false;
	const drop = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST" && url.pathname === "/api/board/tasks" && !dropped) {
			dropped = true;
			throw new Error("fixture create never reached the Board");
		}
		return lossy.doFetch(input, init);
	}) as typeof fetch;
	const seen: string[] = [];
	const counting = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST" && url.pathname === "/api/board/tasks") {
			const parsed = JSON.parse(String(init.body)) as { id?: unknown };
			if (typeof parsed.id === "string") seen.push(parsed.id);
		}
		return drop(input, init);
	}) as typeof fetch;
	const grant = await make("a", counting).reserve("omp-kit", "SeatA", ["rr/only.ts"], 60);
	expect(grant.granted).toHaveLength(1);
	expect(claimedTasks(board)).toHaveLength(1);
	// Exactly one retry, and it replayed the same idempotency key; only the retry reached the Board.
	expect(seen).toHaveLength(2);
	expect(seen[1]).toBe(seen[0]);
	expect(lossy.state.posts).toHaveLength(1);
});

test("RESERVEREADBACK1 two holders racing with one late confirmation grant exactly one", async () => {
	const { board, make } = setup();
	const lossy = idemBoard(board);
	let creates = 0;
	const late = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST" && url.pathname === "/api/board/tasks" && ++creates === 1) {
			await lossy.doFetch(input, init);
			throw new Error("fixture reply lost although written");
		}
		return lossy.doFetch(input, init);
	}) as typeof fetch;
	const [ra, rb] = await Promise.all([
		make("a", late).reserve("omp-kit", "SeatA", ["rr/race.ts"], 60),
		make("b", lossy.doFetch).reserve("omp-kit", "SeatB", ["rr/race.ts"], 60),
	]);
	expect(ra.granted.length + rb.granted.length).toBe(1);
	expect(claimedTasks(board)).toHaveLength(1);
});

test("RESERVEREADBACK1 an unreadable scan still fails closed and keeps the key", async () => {
	const { board, make, dir } = setup();
	const lossy = idemBoard(board);
	let creates = 0;
	const down = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (url.pathname === "/api/board/tasks" && url.searchParams.get("state") === "claimed" && creates > 0) {
			return new Response("down", { status: 503 });
		}
		if (init?.method === "POST" && url.pathname === "/api/board/tasks" && ++creates === 1) {
			await lossy.doFetch(input, init);
			throw new Error("fixture reply lost although written");
		}
		return lossy.doFetch(input, init);
	}) as typeof fetch;
	await expect(make("a", down).reserve("omp-kit", "SeatA", ["rr/dark.ts"], 60)).rejects.toThrow("BOARD_RESERVATION_UNRESOLVED");
	expect(Object.keys(pendingOf(dir, "a", "SeatA") as Record<string, unknown>)).toHaveLength(1);
});

test("RESERVEREADBACK1 a fresh dead key still refuses the land without posting", async () => {
	const { make, dir } = setup();
	plantPending(dir, "a", "SeatA", "pending.ts", { key: "resv-deadbeefdeadbeefdeadbeefdeadbeef", token: "dead-token", at: Date.now() });
	const posts: string[] = [];
	const trace = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		if (init?.method === "POST") posts.push(new URL(String(input)).pathname);
		return fetch(input, init);
	}) as typeof fetch;
	await expect(make("a", trace).reserveForLand("omp-kit", "SeatA", ["new.ts", "pending.ts"], "RESERVEREADBACK1"))
		.rejects.toThrow("prior create is still unresolved");
	expect(posts).toEqual([]);
});

test("RESERVEREADBACK1 an aged dead key is dropped and the land proceeds", async () => {
	const { board, make, dir } = setup();
	plantPending(dir, "a", "SeatA", "pending.ts", { key: "resv-deadbeefdeadbeefdeadbeefdeadbeef", token: "dead-token", at: Date.now() - 60_000 });
	const grant = await make("a").reserveForLand("omp-kit", "SeatA", ["new.ts", "pending.ts"], "RESERVEREADBACK1");
	expect(grant.granted.map((h) => h.path).sort()).toEqual(["new.ts", "pending.ts"]);
	expect(pendingOf(dir, "a", "SeatA")).toEqual({});
	expect(board.tasks.filter((t) => t.state === "claimed")).toHaveLength(2);
});

test("RESERVEREADBACK1 a landed key is borrowed, creating no second hold", async () => {
	const { board, make, dir } = setup();
	const hold = addTask(board, "pending.ts", "SeatA");
	plantPending(dir, "a", "SeatA", "pending.ts", { key: "resv-landedkeylandedkeylandedkey00", token: hold.token, at: Date.now() });
	const posts: string[] = [];
	const trace = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
		const url = new URL(String(input));
		if (init?.method === "POST") posts.push(url.pathname);
		return fetch(input, init);
	}) as typeof fetch;
	const grant = await make("a", trace).reserveForLand("omp-kit", "SeatA", ["pending.ts"], "RESERVEREADBACK1");
	expect(grant.granted.map((h) => h.id)).toEqual([String(hold.id)]);
	expect(board.tasks).toHaveLength(1);
	expect(posts.filter((p) => p === "/api/board/tasks")).toEqual([]);
});

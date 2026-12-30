import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import "./board-wake-1lvac";
import "./board-wake-boardwake2";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { boardActor, boardClientFromEnv } from "../../src/board-events.ts";
import { boardCursorPath } from "../../extensions/kit-inbox-wake.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { ACTOR, AGENT, BUILDER, JOSHUA, LEAD, OTHER, TOKEN, cleanups, mention, seat, seedCursor, setup, taskSeat, taskState, tev } from "./board-wake-fixture.ts";

afterEach(() => { for (const c of cleanups.splice(0)) c(); });
test("BOARDLIVE1-S6 an unset backend wakes once on a new Board mention", async () => {
	const { home, board } = setup([mention(1, "old")]);
	const s = seat(home, board, {}, { FLEET_MAIL_BACKEND: undefined });
	await s.start();
	expect(s.sent).toHaveLength(0);
	board.push(mention(2, "new Board mail"));
	await s.tick();
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
	expect(s.sent[0]!.content).toContain("new Board mail");
});

test("BOARDLIVE1-S6 discovers a credential in the kit Board config when it is the only source", () => {
	const tmp = ownedTmp("board-wake-config");
	cleanups.push(() => tmp.cleanup());
	const credentials = join(tmp.path, ".local", "share", "omp-kit", "board-trial", "xdg", "board", "local");
	mkdirSync(credentials, { recursive: true });
	writeFileSync(join(credentials, "fixture.json"), JSON.stringify({ url: "http://127.0.0.1:4178/api/board/", token: TOKEN }));
	expect(boardClientFromEnv(tmp.path, { XDG_CONFIG_HOME: join(tmp.path, "empty-xdg") }))
		.toEqual({ url: "http://127.0.0.1:4178/api/board", token: TOKEN });
});

test("BOARDLIVE1-S6 absent Board credentials return null", () => {
	const tmp = ownedTmp("board-wake-no-config");
	cleanups.push(() => tmp.cleanup());
	expect(boardClientFromEnv(tmp.path, {})).toBeNull();
});

test("BOARDLIVE1-S6 prefers explicit credentials, then XDG, then the kit Board, then home config", () => {
	const tmp = ownedTmp("board-wake-precedence");
	cleanups.push(() => tmp.cleanup());
	const home = tmp.path;
	const xdg = join(home, "xdg");
	const env = { XDG_CONFIG_HOME: xdg };
	const fixture = (dir: string, port: number) => {
		const client = { url: `http://127.0.0.1:${port}/api/board`, token: `fixture-${port}` };
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "fixture.json"), JSON.stringify(client));
		return client;
	};
	const standard = fixture(join(home, ".config", "board", "local"), 10001);
	expect(boardClientFromEnv(home, env)).toEqual(standard);
	const kit = fixture(join(home, ".local", "share", "omp-kit", "board-trial", "xdg", "board", "local"), 10002);
	expect(boardClientFromEnv(home, env)).toEqual(kit);
	const override = fixture(join(xdg, "board", "local"), 10003);
	expect(boardClientFromEnv(home, env)).toEqual(override);
	const explicit = { url: "https://localhost/api/board", token: TOKEN };
	expect(boardClientFromEnv(home, { ...env, BOARD_URL: explicit.url, BOARD_TOKEN: explicit.token })).toEqual(explicit);
});

test.each(["env", "file"])("BOARDLOOP rejects non-loopback credentials from %s without fetching", async (source) => {
	const { home, board } = setup([]);
	const client = { url: "http://board.invalid/api/board", token: TOKEN };
	const env = { AGENT_NAME: AGENT };
	if (source === "file") {
		const dir = join(home, ".config", "board", "local");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "fixture.json"), JSON.stringify(client));
	}
	const configured = source === "env" ? { ...env, BOARD_URL: client.url, BOARD_TOKEN: client.token } : env;
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ actor: ACTOR }));
	try {
		const s = seat(home, board, { boardClient: undefined }, configured);
		await s.start();
		await s.tick();
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(boardClientFromEnv(home, configured)).toBeNull();
	} finally {
		fetchSpy.mockRestore();
	}
});

test.each([
	"http://board.invalid/api/board",
	"http://user:fixture@127.0.0.1/api/board",
	"http://@127.0.0.1/api/board",
	"http://127.1/api/board",
	"ftp://127.0.0.1/api/board",
])("BOARDLOOP refuses unsafe URLs at discovery and the HTTP sink: %s", async (url) => {
	const tmp = ownedTmp("board-wake-url");
	cleanups.push(() => tmp.cleanup());
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ actor: ACTOR }));
	try {
		const actor = await boardActor({ url, token: TOKEN }, AGENT);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(actor).toBeNull();
		expect(boardClientFromEnv(tmp.path, { BOARD_URL: url, BOARD_TOKEN: TOKEN })).toBeNull();
	} finally {
		fetchSpy.mockRestore();
	}
});

test.each(["http://127.0.0.1:4178", "https://localhost:4178", "http://[::1]:4178"])(
	"BOARDLOOP sends the token only to an accepted local URL: %s", async (origin) => {
		const tmp = ownedTmp("board-wake-local-url");
		cleanups.push(() => tmp.cleanup());
		const url = `${origin}/api/board`;
		const client = boardClientFromEnv(tmp.path, { BOARD_URL: url, BOARD_TOKEN: TOKEN });
		expect(client).toEqual({ url, token: TOKEN });
		const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ actor: ACTOR }));
		try {
			expect(await boardActor(client!, AGENT)).toBe(ACTOR);
			expect(fetchSpy).toHaveBeenCalledTimes(1);
			expect(fetchSpy).toHaveBeenCalledWith(`${url}/me`, expect.objectContaining({
				headers: expect.objectContaining({ authorization: `Bearer ${TOKEN}` }),
				redirect: "error",
			}));
		} finally {
			fetchSpy.mockRestore();
		}
	},
);

describe("BOARDLIVE-S3 board wake", () => {
	test("BOARDLIVE-S3 a new mention wakes the named seat once, with the Board credentials and profile", async () => {
		const { home, board } = setup([mention(9, "old")]);
		const s = seat(home, board);
		await s.start(); // first start ever: takes the feed's end, no backlog flood
		expect(s.sent).toHaveLength(0);
		board.events.push(mention(10, "ship it"));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
		expect(s.sent[0]!.content).toContain("#10 in omp-kit from RosePine: @[" + ACTOR + "] ship it");
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(board.requests.some(r => r.startsWith("/api/board/events?") && r.includes("after=9"))).toBe(true);
		expect(board.requests.some(r => r.includes("after=10"))).toBe(true);
	});

	test("BOARDLIVE-S3 a mention at or before the cursor never wakes", async () => {
		const { home, board } = setup([mention(8), mention(9), mention(10)]);
		seedCursor(home, "10");
		const s = seat(home, board);
		await s.start();
		await s.tick();
		expect(s.sent).toHaveLength(0);
		board.events.push(mention(11, "fresh"));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#11 ");
		expect(s.sent[0]!.content).not.toContain("#10 ");
	});

	test("BOARDLIVE-S3 the cursor file survives a restart: an old mention does not wake the next process", async () => {
		const { home, board } = setup([mention(5)]);
		const first = seat(home, board);
		await first.start();
		board.events.push(mention(6, "wake me"));
		await first.tick();
		expect(first.sent).toHaveLength(1);
		const saved = JSON.parse(readFileSync(boardCursorPath(home, AGENT), "utf8"));
		expect(saved).toMatchObject({ schema: 1, agent: AGENT, actor: ACTOR, cursor: "6", delivered: ["6"] });
		// A restarted seat: same home, the board still holds both mentions.
		const second = seat(home, board);
		await second.start();
		await second.tick();
		expect(second.sent).toHaveLength(0);
	});

	test("BOARDLIVE-S3 a board that re-emits events at or below the cursor never wakes a message twice", async () => {
		const { home, board } = setup([mention(5)], { honorAfter: false });
		const s = seat(home, board);
		await s.start();
		board.events.push(mention(6, "once"));
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(1);
	});

	test("BOARDLIVE-S3 the seat's own post and a non-post event never wake it", async () => {
		const { home, board } = setup([mention(1)]);
		const s = seat(home, board);
		await s.start();
		board.events.push(mention(2, "talking to myself", ACTOR), { ...mention(3, "edited"), type: "message.edited" });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		const saved = JSON.parse(readFileSync(boardCursorPath(home, AGENT), "utf8"));
		expect(saved.cursor).toBe("3");
	});

	test("BOARDLIVE-S3 an unreadable board keeps the cursor and wakes on the next good poll", async () => {
		const { home, board } = setup([mention(1)]);
		const s = seat(home, board);
		await s.start();
		const bad = seat(home, { url: board.url.replace("/api/board", "/nope") });
		await bad.start();
		board.events.push(mention(2, "later"));
		await bad.tick();
		expect(bad.sent).toHaveLength(0);
		await s.tick();
		expect(s.sent).toHaveLength(1);
	});

	test("BOARDLIVE-S3 the am backend never contacts the board and keeps its own cursor file", async () => {
		const { home, board } = setup([mention(1)]);
		const reads: Array<number | null> = [];
		const s = seat(home, board, {
			read: async (_agent, _project, after) => { reads.push(after); return { events: [], next_cursor: 7, tail_cursor: 7 }; },
		}, { FLEET_MAIL_BACKEND: "am" });
		await s.start();
		await s.tick();
		expect(reads).toEqual([null, 7]);
		expect(board.requests).toHaveLength(0);
	});
});

test.each([
	["previously mentioned", mention(1, "thread addressed before the watcher started")],
	["authored", { cursor: 1, id: "1", by: ACTOR, text: "thread I started" }],
] as const)("WAKEMENTION1 skips replies in a %s thread but delivers a new direct mention", async (_kind, root) => {
	const author = "local:user:josh+RosePine";
	const { home, board } = setup([root]);
	const checkpointPath = boardCursorPath(home, AGENT);
	const ledger = join(home, ".local/state/omp-kit/mail-wake.jsonl");
	const first = seat(home, board);
	await first.start();

	board.push({ cursor: 2, id: "reply", re: root.id, by: author, text: "reply without a direct mention" });
	await first.tick();
	expect(first.sent).toHaveLength(0);
	expect(existsSync(ledger)).toBe(false);
	expect(JSON.parse(readFileSync(checkpointPath, "utf8"))).toMatchObject({ cursor: "2", delivered: [] });
	first.stop();

	board.push({ cursor: 3, id: "offline", re: root.id, by: author, text: "another reply while the seat was down" });
	const next = seat(home, board);
	await next.start();
	expect(next.sent).toHaveLength(0);
	expect(existsSync(ledger)).toBe(false);
	expect(JSON.parse(readFileSync(checkpointPath, "utf8"))).toMatchObject({ cursor: "3", delivered: [] });

	board.push({ ...mention(4, "direct mention in the same thread", author), re: root.id });
	await next.tick();
	await next.tick();
	expect(next.sent).toHaveLength(1);
	expect(next.sent[0]).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
	expect(next.sent[0]!.content).toContain("#4 ");
	expect(next.sent[0]!.content).not.toMatch(/#(reply|offline) /);
	expect(readFileSync(ledger, "utf8").trim().split("\n").map(row => JSON.parse(row)))
		.toMatchObject([{ message_id: "4", cursor: "4", status: "WOKEN_INPROCESS" }]);
});

test("live wake probe reports the exact mention-free reply and deletes both synthetic posts", async () => {
	const { home, board } = setup([]);
	const s = seat(home, board, { boardLoop: true, boardWaitS: 2 });
	try {
		await s.start();
		const { rc, stdout, stderr } = await runFixtureAsync(
			[process.execPath, "--no-env-file", join(import.meta.dir, "../../scripts/board-wake-probe.ts"), "--seat", AGENT, "--timeout-ms", "5000", "--json"],
			{ cwd: process.cwd(), env: { ...process.env, HOME: home, BOARD_URL: board.url, BOARD_TOKEN: TOKEN },
				floor_s: 8, label: "Board wake probe with owned local fixture" },
		);
		const decoder = new TextDecoder();
		expect(decoder.decode(stderr)).toBe("");
		expect(rc).toBe(0);
		const result = JSON.parse(decoder.decode(stdout));
		expect(result).toMatchObject({ observed: true, cursor: "3" });
		expect(result.latency_ms).toBeGreaterThanOrEqual(0);
		expect(result.latency_ms).toBeLessThan(5_000);
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#3 ");
		expect(board.deleted).toEqual(["3", "1"]);
	} finally {
		s.stop();
	}
}, fixtureDeadlineS(9) * 1_000);
/** TASKWAKE1 (ompkit-t859v.4): wake seats on task events and direct mentions per Vercel's
 *  agent-swarm guide, not on thread replies. The module under test loads through
 *  INBOX_WAKE_MODULE so the planted boxes can run these tests against the parent module. */


test("TASKWAKE1 a blocked-task reply and a posted-thread reply stay quiet; owned block and mention wake", async () => {
	const clock = { ms: 1_795_000_100_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(
		tev("message.posted", 1, "1", ACTOR, "lead note"),
		tev("task.created", 2, "t1", LEAD, "task t1 created", { task: { for: ACTOR } }),
	);
	await s.tick();
	expect(s.sent).toHaveLength(0);
	board.push(tev("task.blocked", 3, "t1", LEAD, "task t1 blocked", { task: { reason: "need input" } }));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]!.content).toContain("#t1 task.blocked");
	board.push(
		tev("message.posted", 4, "r1", LEAD, "sibling reply, no mention", { re: "t1" }),
		tev("message.posted", 5, "r2", LEAD, "reply in my thread, no mention", { re: "1" }),
	);
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(taskState(home).cursor).toBe("5");
	board.push(mention(6, "answer this"));
	await s.tick();
	expect(s.sent).toHaveLength(2);
	expect(s.sent[1]!.content).toContain("#6 ");
	s.stop();
});

test("TASKWAKE1CHIEF a chief-channel block and Joshua's decisions reply wake the chief; other replies stay quiet", async () => {
	const clock = { ms: 1_795_000_200_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(
		tev("task.blocked", 1, "c1", LEAD, "task c1 blocked", { channel: "chief", task: {} }),
		tev("message.posted", 2, "j1", JOSHUA, "noted, proceed", { channel: "decisions", re: "root0" }),
	);
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]!.content).toContain("#c1 task.blocked");
	expect(s.sent[0]!.content).toContain("noted, proceed");
	board.push(
		tev("message.posted", 3, "a1", OTHER, "an agent's reply in decisions", { channel: "decisions", re: "root0" }),
		tev("message.posted", 4, "r1", LEAD, "reply in the blocked thread", { re: "c1" }),
	);
	await s.tick();
	expect(s.sent).toHaveLength(1);
	s.stop();
});

test("TASKWAKE1STALE decisions block and Joshua reply wake at once; a quiet block stale-wakes the chief once", async () => {
	const clock = { ms: 1_795_000_300_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(
		tev("task.created", 1, "d1", BUILDER, "task d1 created", { channel: "decisions", task: {} }),
		tev("task.blocked", 2, "d1", BUILDER, "task d1 blocked", { channel: "decisions", task: { reason: "awaiting review" } }),
	);
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]!.content).toContain("#d1 task.blocked");
	board.push(tev("message.posted", 3, "j1", JOSHUA, "approved, proceed", { channel: "decisions", re: "d1" }));
	await s.tick();
	expect(s.sent).toHaveLength(2);
	expect(s.sent[1]!.content).toContain("approved, proceed");
	board.push(tev("message.posted", 4, "a1", OTHER, "an agent's reply", { channel: "decisions", re: "d1" }));
	await s.tick();
	expect(s.sent).toHaveLength(2);
	board.push(tev("task.blocked", 5, "s1", OTHER, "task s1 blocked", { task: {} }));
	await s.tick();
	expect(s.sent).toHaveLength(2);
	clock.ms += 15 * 60 * 1000 + 1_000;
	await s.tick();
	expect(s.sent).toHaveLength(3);
	expect(s.sent[2]!.content).toContain("#s1 task.blocked");
	expect(s.sent[2]!.content).toContain("still blocked after 15 min");
	clock.ms += 15 * 60 * 1000;
	await s.tick();
	expect(s.sent).toHaveLength(3);
	board.push(tev("task.unblocked", 6, "s1", OTHER, "task s1 unblocked", { task: {} }));
	await s.tick();
	expect(s.sent).toHaveLength(3);
	clock.ms += 15 * 60 * 1000;
	await s.tick();
	expect(s.sent).toHaveLength(3);
	s.stop();
});

test("TASKWAKE1SAMEBATCH a block resolved in the same poll batch never stale-wakes the chief", async () => {
	const clock = { ms: 1_795_000_450_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	// A backlogged or restart-late poll returns the block and its resolution together.
	board.push(
		tev("task.blocked", 1, "b1", OTHER, "task b1 blocked", { task: {} }),
		tev("task.unblocked", 2, "b1", OTHER, "task b1 unblocked", { task: {} }),
	);
	await s.tick();
	clock.ms += 15 * 60 * 1000 + 1_000;
	await s.tick();
	expect(s.sent.filter(m => m.content.includes("still blocked after 15 min"))).toHaveLength(0); // resolved, never left blocked
	// Control: a block with no same-batch resolution still stale-wakes once.
	board.push(tev("task.blocked", 3, "b2", OTHER, "task b2 blocked", { task: {} }));
	await s.tick();
	clock.ms += 15 * 60 * 1000 + 1_000;
	await s.tick();
	expect(s.sent.filter(m => m.content.includes("still blocked after 15 min"))).toHaveLength(1);
	s.stop();
});

test("TASKWAKE1FAILED a block ended by a later failure never stale-wakes the chief", async () => {
	const clock = { ms: 1_795_000_460_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(tev("task.blocked", 1, "f1", OTHER, "task f1 blocked", { task: {} }));
	await s.tick();
	board.push(tev("task.failed", 2, "f1", OTHER, "task f1 failed", { task: {} }));
	await s.tick();
	clock.ms += 15 * 60 * 1000 + 1_000;
	await s.tick();
	expect(s.sent.filter(m => m.content.includes("still blocked after 15 min"))).toHaveLength(0);
	s.stop();
});

test("TASKWAKE1REBLOCK a task unblocked then re-blocked in one batch still stale-wakes once", async () => {
	const clock = { ms: 1_795_000_470_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	// A backlogged poll returns the resolution and the new block together; the block is the last write.
	board.push(
		tev("task.unblocked", 1, "r1", OTHER, "task r1 unblocked", { task: {} }),
		tev("task.blocked", 2, "r1", OTHER, "task r1 blocked again", { task: {} }),
	);
	await s.tick();
	clock.ms += 15 * 60 * 1000 + 1_000;
	await s.tick();
	expect(s.sent.filter(m => m.content.includes("still blocked after 15 min"))).toHaveLength(1);
	s.stop();
});

test("TASKWAKE1CURSOR an unresolvable thread parent advances the cursor with no parent lookup; later events deliver", async () => {
	const clock = { ms: 1_795_000_400_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.requests.length = 0;
	board.push(tev("message.posted", 1, "g1", LEAD, "reply to a missing parent", { re: "ghost-parent" }));
	await s.tick();
	expect(s.sent).toHaveLength(0);
	expect(taskState(home).cursor).toBe("1");
	board.push(mention(2, "fresh directive"));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]!.content).toContain("#2 ");
	expect(taskState(home).cursor).toBe("2");
	expect(board.requests).toHaveLength(4);
	for (const r of board.requests) expect(r.startsWith("/api/board/events?")).toBe(true);
	expect(board.requests.join("\n")).not.toContain("ghost");
	s.stop();
});

test("TASKWAKE1CURSORID a redelivered id stays quiet under a new cursor; later transitions on one task wake again", async () => {
	const clock = { ms: 1_795_000_500_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(tev("message.posted", 1, "m1", LEAD, `@[${ACTOR}] one`));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	board.push(tev("message.posted", 2, "m1", LEAD, `@[${ACTOR}] one`));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(taskState(home).cursor).toBe("2");
	board.push(tev("task.assigned", 3, "a", LEAD, "task a assigned", { task: { for: ACTOR } }));
	await s.tick();
	expect(s.sent).toHaveLength(2);
	expect(s.sent[1]!.content).toContain("#a task ready for you");
	board.push(tev("task.blocked", 4, "a", LEAD, "task a blocked", { task: { reason: "stuck" } }));
	await s.tick();
	expect(s.sent).toHaveLength(3);
	expect(s.sent[2]!.content).toContain("#a task.blocked");
	board.push(tev("task.unblocked", 5, "a", LEAD, "task a unblocked", { task: { for: ACTOR } }));
	await s.tick();
	expect(s.sent).toHaveLength(4);
	board.push(tev("task.blocked", 6, "a", LEAD, "task a blocked again", { task: { reason: "stuck again" } }));
	await s.tick();
	expect(s.sent).toHaveLength(5);
	expect(s.sent[4]!.content).toContain("#a task.blocked");
	s.stop();
});

test("TASKWAKE1ASSIGNED a bare assignment wakes its assignee once; pending-needs stays quiet until ready", async () => {
	const clock = { ms: 1_795_000_600_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(tev("task.assigned", 1, "a1", LEAD, "task a1 assigned", { task: { for: ACTOR } }));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]!.content).toContain("#a1 task ready for you");
	expect(s.sent[0]!.content).not.toContain("@[");
	board.push(tev("task.assigned", 2, "b1", LEAD, "task b1 assigned", { task: { for: LEAD } }));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	board.push(tev("task.created", 3, "b2", LEAD, "task b2 created", { task: { for: ACTOR, state: "ready" } }));
	await s.tick();
	expect(s.sent).toHaveLength(2);
	board.push(tev("task.created", 4, "c1", LEAD, "task c1 created", { task: { for: ACTOR, kind: "needs_input" } }));
	await s.tick();
	expect(s.sent).toHaveLength(2);
	board.push(tev("task.ready", 5, "c1", LEAD, "task c1 ready", { task: { for: ACTOR } }));
	await s.tick();
	expect(s.sent).toHaveLength(3);
	expect(taskState(home).owned).toEqual(expect.arrayContaining(["a1", "b2", "c1"]));
	await s.tick();
	expect(s.sent).toHaveLength(3);
	expect(taskState(home).owned).toEqual(expect.arrayContaining(["a1", "b2", "c1"]));
	s.stop();
});

test("TASKWAKE1DEFERRED a redelivered id is suppressed without dropping the addressed event; a sibling reply stays quiet", async () => {
	const clock = { ms: 1_795_000_700_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(tev("message.posted", 1, "m1", LEAD, `@[${ACTOR}] first`));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	board.push(
		tev("message.posted", 2, "m1", LEAD, `@[${ACTOR}] first`),
		tev("message.posted", 3, "m2", LEAD, `@[${ACTOR}] second`),
	);
	await s.tick();
	expect(s.sent).toHaveLength(2);
	expect(s.sent[1]!.content).toContain("#m2");
	expect(s.sent[1]!.content).not.toContain("m1");
	const ledger = readFileSync(join(home, ".local/state/omp-kit/mail-wake.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
	expect(ledger.map(r => r.message_id)).toEqual(["m1", "m2"]);
	board.push(
		tev("message.posted", 4, "root", ACTOR, "my thread root"),
		tev("message.posted", 5, "sib", LEAD, "sibling reply, no mention", { re: "root" }),
	);
	await s.tick();
	expect(s.sent).toHaveLength(2);
	s.stop();
});

test("TASKWAKE1LIVE a builder block starts the lead turn; answers unblock; a plain reply wakes nobody but the mentioned", async () => {
	const clock = { ms: 1_795_000_800_000 };
	const { home, board } = setup([]);
	const builder = await taskSeat(home, board, clock, "BuilderSeat");
	const lead = await taskSeat(home, board, clock, "LeadSeat");
	const worker = await taskSeat(home, board, clock, "WorkerSeat");
	const ACTOR_BUILDER = "local:user:josh+builderseat";
	const ACTOR_LEAD = "local:user:josh+leadseat";
	const ACTOR_WORKER = "local:user:josh+workerseat";
	await builder.start();
	await lead.start();
	await worker.start();
	// Builder opens a task for the lead and blocks it with a question.
	board.push(
		tev("task.created", 1, "live1", ACTOR_BUILDER, "task live1 created", { task: { for: ACTOR_LEAD } }),
		tev("task.blocked", 2, "live1", ACTOR_BUILDER, "task live1 blocked", { task: { kind: "needs_input", reason: "which region?" } }),
	);
	await lead.tick();
	expect(lead.sent).toHaveLength(1);
	expect(lead.sent[0]!.content).toContain("#live1 task.blocked");
	expect(lead.sent[0]!.content).toContain("which region?");
	await builder.tick();
	await worker.tick();
	expect(builder.sent).toHaveLength(0);
	expect(worker.sent).toHaveLength(0);
	const leadCursor = taskState(home, "LeadSeat").cursor;
	// Lead answers in the thread and unblocks; the builder's wait resolves.
	board.push(
		tev("message.posted", 3, "ans1", ACTOR_LEAD, "use us-east-1", { re: "live1" }),
		tev("task.unblocked", 4, "live1", ACTOR_LEAD, "task live1 unblocked"),
	);
	await builder.tick();
	expect(builder.sent).toHaveLength(1);
	expect(builder.sent[0]!.content).toContain("your blocked task was answered");
	await lead.tick();
	expect(lead.sent).toHaveLength(1);
	// A worker reclaims the task and holds it.
	board.push(tev("task.assigned", 5, "live1", ACTOR_BUILDER, "task live1 assigned", { task: { for: ACTOR_WORKER } }));
	await worker.tick();
	expect(worker.sent).toHaveLength(1);
	expect(worker.sent[0]!.content).toContain("task ready for you");
	expect(taskState(home, "WorkerSeat").owned).toContain("live1");
	// A plain reply in the thread wakes nobody new.
	board.push(tev("message.posted", 6, "plain1", ACTOR_BUILDER, "noted, moving on", { re: "live1" }));
	await lead.tick();
	await worker.tick();
	await builder.tick();
	expect(lead.sent).toHaveLength(1);
	expect(worker.sent).toHaveLength(1);
	expect(builder.sent).toHaveLength(1);
	// A mention wakes only the mentioned seat.
	board.push(tev("message.posted", 7, "m1", ACTOR_BUILDER, `@[${ACTOR_WORKER}] confirm the region`, { re: "live1" }));
	await lead.tick();
	await worker.tick();
	expect(lead.sent).toHaveLength(1);
	expect(worker.sent).toHaveLength(2);
	expect(worker.sent[1]!.content).toContain("confirm the region");
	expect(taskState(home, "LeadSeat").cursor).not.toBe(leadCursor);
	builder.stop();
	lead.stop();
	worker.stop();
});

describe("BOARDREADYWAKE1 assigned native task.unblocked", () => {
	const WORKER = "WorkerSeat";
	const ACTOR_WORKER = "local:user:josh+workerseat";
	const exact = (id: string, row: unknown) => ({ message: { id, task: row }, replies: [] });

	test("wakes the current assignee once without a mention; replay stays quiet and original message key stays separate", async () => {
		const clock = { ms: 1_795_000_900_000 };
		const { home, board } = setup([], { honorAfter: false });
		const s = await taskSeat(home, board, clock, WORKER);
		await s.start();
		board.push(tev("message.posted", 1, "57785", LEAD, `@[${ACTOR_WORKER}] task root`));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		board.push(
			tev("task.created", 2, "57785", LEAD, "task created", { task: { for: ACTOR_WORKER } }),
			tev("task.unblocked", 3, "57785", LEAD, "task 57785 unblocked", { task: { for: ACTOR_WORKER } }),
			tev("task.ready", 4, "57785", "", "task 57785 ready", { task: { for: ACTOR_WORKER, state: "ready" } }),
		);
		await s.tick();
		expect(s.sent).toHaveLength(2);
		expect(s.sent[1]!.content).toContain("#57785 task ready for you");
		expect(s.sent[1]!.content).not.toContain("@[");
		expect(taskState(home, WORKER).delivered).toEqual(expect.arrayContaining(["57785", "3"]));
		board.push(tev("task.unblocked", 3, "57785", LEAD, "task 57785 unblocked", { task: { for: ACTOR_WORKER } }));
		await s.tick();
		expect(s.sent).toHaveLength(2);
		s.stop();
	});

	test("point readback of the exact task is authoritative over a stale event assignee", async () => {
		const clock = { ms: 1_795_000_910_000 };
		const { home, board } = setup([]);
		const s = await taskSeat(home, board, clock, WORKER);
		await s.start();
		board.overrideReadback("57785", 200, exact("57785", { state: "ready", for: ACTOR_WORKER, epoch: 1, claim: null }));
		board.push(tev("task.unblocked", 1, "57785", LEAD, "task 57785 unblocked", { task: { for: OTHER, state: "blocked" } }));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#57785 task ready for you");
		expect(board.requests).toContain("/api/board/messages/57785");
		s.stop();
	});

	test("unreadable exact readback keeps the cursor and wakes once when readable again", async () => {
		const clock = { ms: 1_795_000_920_000 };
		const { home, board } = setup([]);
		const s = await taskSeat(home, board, clock, WORKER);
		await s.start();
		board.push(tev("task.unblocked", 1, "57785", LEAD, "task 57785 unblocked", { task: { for: ACTOR_WORKER } }));
		board.overrideReadback("57785", 503, { error: { code: "unavailable" } });
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(taskState(home, WORKER).cursor).toBe("0");
		board.overrideReadback("57785", 200, exact("57785", { state: "ready", for: ACTOR_WORKER, epoch: 1, claim: null }));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#57785 task ready for you");
		expect(taskState(home, WORKER).cursor).toBe("1");
		s.stop();
	});

	test("planted negative: a readback for a different message id is not assigned", async () => {
		const clock = { ms: 1_795_000_930_000 };
		const { home, board } = setup([]);
		const s = await taskSeat(home, board, clock, WORKER);
		await s.start();
		board.overrideReadback("57785", 200, exact("99999", { state: "ready", for: ACTOR_WORKER, epoch: 1, claim: null }));
		board.push(tev("task.unblocked", 1, "57785", LEAD, "task 57785 unblocked", { task: { for: ACTOR_WORKER } }));
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(taskState(home, WORKER).cursor).toBe("1");
		expect(board.writes).toEqual([]);
		s.stop();
	});

	const negatives: Array<[string, unknown]> = [
		["unassigned", { state: "ready", for: null, epoch: 1, claim: null }],
		["foreign", { state: "ready", for: OTHER, epoch: 1, claim: null }],
		["reassigned", { state: "ready", for: OTHER, epoch: 2, claim: null }],
		["blocked", { state: "blocked", for: ACTOR_WORKER, epoch: 1, claim: null }],
		["malformed", { state: "ready", for: ACTOR_WORKER, epoch: 1 }],
		["claimed", { state: "claimed", for: ACTOR_WORKER, epoch: 1, claim: { actor: ACTOR_WORKER, until: "2099-01-01T00:00:00.000Z" } }],
		["expired", { state: "claimed", for: ACTOR_WORKER, epoch: 1, claim: { actor: ACTOR_WORKER, until: "2000-01-01T00:00:00.000Z" } }],
	];
	test.each(negatives)("planted negative: %s row never wakes the worker or acquires a claim", async (_name: string, row: unknown) => {
		const clock = { ms: 1_795_000_940_000 };
		const { home, board } = setup([]);
		const s = await taskSeat(home, board, clock, WORKER);
		await s.start();
		board.overrideReadback("57785", 200, exact("57785", row));
		board.push(tev("task.unblocked", 1, "57785", LEAD, "task 57785 unblocked", { task: { for: ACTOR_WORKER, state: "ready" } }));
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(taskState(home, WORKER).cursor).toBe("1");
		expect(board.writes).toEqual([]);
		s.stop();
	});
});

test("H03SELFNEXT own task.completed stays quiet; accepted next-ready wakes through the cursor path", async () => {
	const clock = { ms: 1_795_001_000_000 };
	const { home, board } = setup([]);
	const s = await taskSeat(home, board, clock);
	await s.start();
	board.push(tev("task.completed", 1, "A", ACTOR, "done", { task: { state: "completed", for: ACTOR } }));
	await s.tick();
	expect(s.sent).toHaveLength(0);
	expect(taskState(home).cursor).toBe("1");
	board.push(tev("task.ready", 2, "B", ACTOR, "B ready", { task: { for: ACTOR, state: "ready" } }));
	await s.tick();
	expect(s.sent).toHaveLength(1);
	expect(s.sent[0]!.content).toContain("#B task ready for you");
	expect(taskState(home).cursor).toBe("2");
	expect(board.writes).toEqual([]);
	s.stop();
}, fixtureDeadlineS() * 1000);

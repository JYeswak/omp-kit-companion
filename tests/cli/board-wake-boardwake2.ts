import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { nearestRank, wakeReadLatencyReport } from "../../src/board-wake-latency.ts";
import { boardCursorPath, type InboxWakeDeps } from "../../extensions/kit-inbox-wake.ts";
import { ACTOR, AGENT, TOKEN, cleanups, mention, setup, type FakeEvent } from "./board-wake-fixture.ts";

afterEach(() => { for (const c of cleanups.splice(0)) c(); });

/** BOARDWAKE2 (ompkit-t859v.2): queued Board wakes coalesce, and a thread the seat already read never wakes it again. */

const HOLD = { BOARD_COALESCE_MS: "20000" };

function clock() {
	const c = { t: Date.parse("2026-12-06T00:00:00Z"), advance(ms: number) { c.t += ms; }, now: () => new Date(c.t) };
	return c;
}

/** One successful `vb read <root> --json` of a whole thread, as omp hands it to a tool_result handler. */
function threadRead(root: string, replies: string[], command = `vb read ${root} --json`) {
	return {
		type: "tool_result", toolName: "bash", toolCallId: `read-${root}`, input: { command }, isError: false, details: { exitCode: 0 },
		content: [{ type: "text", text: JSON.stringify({ message: { id: root }, replies: replies.map(id => ({ id })), cursor: "999" }) }],
	};
}

const reply = (cursor: number, root: string, text = `reply ${cursor}`, by = "local:user:josh+RosePine"): FakeEvent =>
	({ ...mention(cursor, text, by), re: root });

function ledgerRows(home: string): Array<{ message_id: string; status: string }> {
	const path = join(home, ".local/state/omp-kit/mail-wake.jsonl");
	return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").map(r => JSON.parse(r)) : [];
}
const ledgerIds = (home: string, status: string) => ledgerRows(home).filter(r => r.status === status).map(r => r.message_id);

/** A wake seat that loads INBOX_WAKE_MODULE dynamically so scripts/plant-parent.sh can run these tests on the parent module. */
async function wakeSeat(home: string, board: { url: string }, extra: Partial<InboxWakeDeps> = {}, env: Record<string, string | undefined> = {}) {
	const modPath = process.env.INBOX_WAKE_MODULE ?? "../../extensions/kit-inbox-wake.ts";
	const mod = (await import(modPath)) as typeof import("../../extensions/kit-inbox-wake.ts");
	const handlers = new Map<string, (event: never, ctx: never) => unknown>();
	const sent: Array<{ content: string; deliverAs?: string; triggerTurn?: boolean }> = [];
	const intervals: Array<() => unknown> = [];
	const pi = {
		on: (event: string, handler: (event: never, ctx: never) => unknown) => handlers.set(event, handler),
		sendMessage: (m: { content: string }, o?: { deliverAs?: string; triggerTurn?: boolean }) => {
			sent.push({ content: m.content, deliverAs: o?.deliverAs, triggerTurn: o?.triggerTurn });
		},
	};
	const ctx = {
		cwd: "/repo", mode: "rpc",
		setInterval: (cb: () => unknown) => { intervals.push(cb); return intervals.length; },
		clearTimer: () => {},
	};
	const deps: InboxWakeDeps = {
		home,
		env: { AGENT_NAME: AGENT, AGENT_MAIL_PROJECT: "/repo", FLEET_MAIL_BACKEND: "board", BOARD_COALESCE_MS: "0", ...env },
		policyOn: async () => true,
		read: async () => { throw new Error("am read on the board backend"); },
		boardClient: { url: board.url, token: TOKEN },
		boardLoop: false,
		...extra,
	};
	return {
		sent,
		start: async () => { await mod.default(pi, deps); await (handlers.get("session_start") as (e: never, c: never) => Promise<void>)({} as never, ctx as never); },
		tick: async () => { await intervals[0]!(); },
		stop: () => handlers.get("session_shutdown")?.({} as never, ctx as never),
		/** The seat observes one of its own tool results, as omp delivers it to extensions. */
		toolResult: (event: unknown) => handlers.get("tool_result")?.(event as never, ctx as never),
	};
}

describe("BOARDWAKE2 coalescing and read receipts", () => {
	test("BOARDWAKE2 N queued follow-ups for one seat produce one wake carrying all N ids", async () => {
		const clk = clock();
		const { home, board } = setup([mention(1, "old")]);
		const s = await wakeSeat(home, board, { now: clk.now }, HOLD);
		await s.start();
		board.push(mention(11), mention(12), mention(13));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		for (const id of ["#11 ", "#12 ", "#13 "]) expect(s.sent[0]!.content).toContain(id);
		// A lone wake is held for company; the next arrival releases both in one follow-up.
		board.push(mention(14));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		board.push(mention(15));
		await s.tick();
		expect(s.sent).toHaveLength(2);
		expect(s.sent[1]!.content).toContain("#14 ");
		expect(s.sent[1]!.content).toContain("#15 ");
		// No event, and a sibling reply that does not mention the seat, start nothing.
		board.push({ cursor: 16, id: "16", by: "local:user:josh+RosePine", text: "ack only, no mention", re: "11" });
		clk.advance(60_000);
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(2);
		s.stop();
	});

	test("BOARDWAKE2READ a thread read while a wake is held leaves no stale wake, and a newly addressed reply wakes exactly once", async () => {
		const clk = clock();
		const { home, board } = setup([mention(1, "old")]);
		const s = await wakeSeat(home, board, { now: clk.now }, HOLD);
		await s.start();
		board.push(reply(101, "100"));
		await s.tick(); // held: a lone wake waits for company
		expect(s.sent).toHaveLength(0);
		s.toolResult(threadRead("100", ["101", "102", "103", "104", "105", "106", "107"]));
		clk.advance(21_000);
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(ledgerIds(home, "SUPPRESSED_READ")).toEqual(["101"]);
		expect(ledgerIds(home, "WOKEN_INPROCESS")).toEqual([]);
		// The eighth reply, never read, wakes once and alone.
		board.push(reply(108, "100"));
		await s.tick();
		clk.advance(21_000);
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#108 ");
		expect(s.sent[0]!.content).not.toContain("#101 ");
		expect(ledgerIds(home, "WOKEN_INPROCESS")).toEqual(["108"]);
		s.stop();
	});

	test("BOARDWAKE2READ ids already read before their events arrive never wake, across a restart, and the list cursor is never used", async () => {
		const { home, board } = setup([mention(1, "old")]);
		const first = await wakeSeat(home, board);
		await first.start();
		first.toolResult(threadRead("100", ["101", "102", "103", "104"]));
		await first.tick(); // persists the receipt
		expect(JSON.parse(readFileSync(boardCursorPath(home, AGENT), "utf8")).read).toEqual(["100", "101", "102", "103", "104"]);
		first.stop();
		const next = await wakeSeat(home, board);
		await next.start();
		board.push(reply(101, "100"), reply(102, "100"), reply(103, "100"), reply(104, "100"));
		await next.tick();
		expect(next.sent).toHaveLength(0);
		expect(ledgerIds(home, "SUPPRESSED_READ")).toEqual(["101", "102", "103", "104"]);
		// The read's own "cursor":"999" is not the wait watermark: the board's head is.
		expect(JSON.parse(readFileSync(boardCursorPath(home, AGENT), "utf8")).cursor).toBe("104");
		board.push(reply(105, "100"));
		await next.tick();
		await next.tick();
		expect(next.sent).toHaveLength(1);
		expect(next.sent[0]!.content).toContain("#105 ");
		next.stop();
	});

	test("BOARDWAKE2READ unread siblings of a read message are never blanket-marked", async () => {
		const { home, board } = setup([mention(1, "old")]);
		const s = await wakeSeat(home, board);
		await s.start();
		s.toolResult(threadRead("100", ["101"]));
		board.push(reply(101, "100"), reply(102, "100"));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#102 ");
		expect(s.sent[0]!.content).not.toContain("#101 ");
		expect(JSON.parse(readFileSync(boardCursorPath(home, AGENT), "utf8")).read).not.toContain("102");
		s.stop();
	});

	test.each([
		["a failed command", (r: ReturnType<typeof threadRead>) => ({ ...r, isError: true })],
		["a non-zero exit", (r: ReturnType<typeof threadRead>) => ({ ...r, details: { exitCode: 1 } })],
		["a filtered read", (r: ReturnType<typeof threadRead>) => threadRead("100", ["101"], "vb read 100 --json --after 50")],
		["a channel list read", (r: ReturnType<typeof threadRead>) => threadRead("100", ["101"], "vb read omp-kit --json")],
		["a text read", (r: ReturnType<typeof threadRead>) => threadRead("100", ["101"], "vb read 100")],
		["a piped read", (r: ReturnType<typeof threadRead>) => threadRead("100", ["101"], "vb read 100 --json | head -c 80")],
		["a truncated output", (r: ReturnType<typeof threadRead>) => ({ ...r, content: [{ type: "text", text: r.content[0]!.text.slice(0, 30) }] })],
		["a reply with no id", (r: ReturnType<typeof threadRead>) => ({ ...r, content: [{ type: "text", text: JSON.stringify({ message: { id: "100" }, replies: [{ id: "101" }, {}] }) }] })],
		["another thread's output", (r: ReturnType<typeof threadRead>) => threadRead("200", ["101"], "vb read 100 --json")],
	])("BOARDWAKE2READ %s never suppresses a wake", async (_name, make) => {
		const { home, board } = setup([mention(1, "old")]);
		const s = await wakeSeat(home, board);
		await s.start();
		s.toolResult(make(threadRead("100", ["101"])));
		board.push(reply(101, "100"));
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#101 ");
		expect(ledgerIds(home, "SUPPRESSED_READ")).toEqual([]);
		s.stop();
	});
});

describe("BOARDWAKE2 terminal task and stale cards", () => {
	test("BOARDWAKE2TERMINAL consumed evidence on a finished task is never re-delivered, newer evidence stays visible", async () => {
		const { home, board } = setup([mention(1, "old")], { honorAfter: false });
		const s = await wakeSeat(home, board);
		await s.start();
		// Two evidence messages and the seat's own decision were consumed by one read of the completed task's thread.
		s.toolResult(threadRead("200", ["201", "202", "203"]));
		board.push(reply(201, "200", "proof one"), reply(202, "200", "proof two"), reply(203, "200", "decision #6274 recorded", ACTOR));
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(0);
		expect(ledgerIds(home, "SUPPRESSED_READ")).toEqual(["201", "202"]);
		// New real input on the same thread still wakes once, though the board re-emits the old events.
		board.push(reply(204, "200", "proof three"));
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#204 ");
		expect(s.sent[0]!.content).not.toMatch(/#20[123] /);
		expect(ledgerIds(home, "WOKEN_INPROCESS")).toEqual(["204"]);
		s.stop();
	});

	test("BOARDWAKE2STALE claimed, finished, reassigned and no-claim cards never start work; a newly eligible card wakes once", async () => {
		const { home, board } = setup([mention(1, "old")]);
		const staffing = "Review the staffing change for the shared card";
		const exact = (id: string, state: string, forValue: string, text: string) => ({
			message: { id, text, task: { state, for: forValue, epoch: 1, claim: null } }, replies: [],
		});
		board.overrideReadback("300", 200, exact("300", "ready", ACTOR, staffing));
		board.overrideReadback("301", 200, exact("301", "claimed", ACTOR, staffing));
		board.overrideReadback("302", 200, exact("302", "completed", ACTOR, staffing));
		board.overrideReadback("303", 200, exact("303", "ready", ACTOR, "[no-claim] prebuild brief for review"));
		board.overrideReadback("304", 200, exact("304", "ready", "local:user:josh+RoseSquirrel", staffing));
		board.overrideReadback("305", 503, { error: { code: "unavailable" } });
		const s = await wakeSeat(home, board);
		await s.start();
		const ready = (cursor: number, id: string): FakeEvent =>
			({ cursor, id, by: "local:user:josh+RosePine", text: staffing, type: "task.ready", task: { id, for: ACTOR, state: "ready" } });
		board.push(ready(11, "300"), ready(12, "301"), ready(13, "302"), ready(14, "303"), ready(15, "304"), ready(16, "305"));
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0]!.content).toContain("#300 ");
		expect(s.sent[0]!.content).toContain("#305 "); // an unreadable task keeps its wake
		for (const id of ["#301 ", "#302 ", "#303 ", "#304 "]) expect(s.sent[0]!.content).not.toContain(id);
		expect(ledgerIds(home, "SUPPRESSED_STALE")).toEqual(["301", "302", "303", "304"]);
		board.overrideReadback("306", 200, exact("306", "ready", ACTOR, staffing));
		board.push(ready(17, "306"));
		await s.tick();
		await s.tick();
		expect(s.sent).toHaveLength(2);
		expect(s.sent[1]!.content).toContain("#306 ");
		expect(ledgerIds(home, "WOKEN_INPROCESS")).toEqual(["300", "305", "306"]);
		s.stop();
	});

	test("BOARDWAKE2LIVE reports per-seat enqueue-to-read p50 and p90 under 5 minutes over 24 h", () => {
		const tmp = ownedTmp("board-wake-live");
		cleanups.push(() => tmp.cleanup());
		const home = tmp.path;
		const nowMs = Date.parse("2026-12-06T12:00:00Z");
		const windowMs = 24 * 60 * 60 * 1000;
		const dir = join(home, ".local", "state", "omp-kit", "inbox-wake");
		mkdirSync(dir, { recursive: true });
		const rows: string[] = [];
		const writeState = (seat: string, readAt: Record<string, number>) => {
			writeFileSync(boardCursorPath(home, seat), JSON.stringify({
				schema: 1, agent: seat, actor: `local:user:josh+${seat.toLowerCase()}`, cursor: "999",
				delivered: [], read: Object.keys(readAt), readAt, at: new Date(nowMs).toISOString(),
			}));
		};
		const enqueued = (seat: string, id: number, atMs: number) => {
			rows.push(JSON.stringify({ ts: new Date(atMs).toISOString(), message_id: String(id), recipient: seat, project_key: "/repo", sender: "josh", subject: "proof", status: "WOKEN_INPROCESS", detail: "kit-inbox-wake board followUp", cursor: String(id), backend: "board" }));
		};
		// PeachLeopard: five samples 1..5 s -> nearest-rank p50 3000 ms, p90 5000 ms.
		const peachReadAt: Record<string, number> = {};
		for (let i = 0; i < 5; i++) {
			const enq = nowMs - 60_000 + i * 1_000;
			enqueued("PeachLeopard", 100 + i, enq);
			peachReadAt[String(100 + i)] = enq + (i + 1) * 1_000;
		}
		// RoseSquirrel: ten samples 500..4500 ms and 6000 ms -> nearest-rank p50 2500 ms, p90 4500 ms.
		const roseSamples = [500, 1_000, 1_500, 2_000, 2_500, 3_000, 3_500, 4_000, 4_500, 6_000];
		const roseReadAt: Record<string, number> = {};
		for (let i = 0; i < roseSamples.length; i++) {
			const enq = nowMs - 120_000 + i * 2_000;
			enqueued("RoseSquirrel", 200 + i, enq);
			roseReadAt[String(200 + i)] = enq + roseSamples[i]!;
		}
		// An enqueue older than 24 h and a read before its enqueue are not samples.
		enqueued("PeachLeopard", 900, nowMs - windowMs - 1_000);
		peachReadAt["900"] = nowMs - windowMs;
		enqueued("PeachLeopard", 901, nowMs - 5_000);
		peachReadAt["901"] = nowMs - 6_000;
		writeState("PeachLeopard", peachReadAt);
		writeState("RoseSquirrel", roseReadAt);
		mkdirSync(join(home, ".local", "state", "omp-kit"), { recursive: true });
		writeFileSync(join(home, ".local", "state", "omp-kit", "mail-wake.jsonl"), `${rows.join("\n")}\n`);
		expect(nearestRank([4000, 1000, 3000, 2000, 5000], 0.5)).toBe(3000);
		expect(nearestRank([4000, 1000, 3000, 2000, 5000], 0.9)).toBe(5000);
		const report = wakeReadLatencyReport(home, nowMs, windowMs);
		expect(report).toEqual([
			{ seat: "PeachLeopard", samples: 5, p50Ms: 3_000, p90Ms: 5_000 },
			{ seat: "RoseSquirrel", samples: 10, p50Ms: 2_500, p90Ms: 4_500 },
		]);
		for (const seat of report) expect(seat.p90Ms!).toBeLessThan(5 * 60 * 1000);
	});
});

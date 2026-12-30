import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import kitInboxWake, { boardCursorPath, cursorPath, inflightMarkerPath, registeredRepo, resolveHoldSession, restartHoldActive, restartSentinelDir, type InboxEvent, type InboxRead, type InboxWakeDeps, wakeText } from "./kit-inbox-wake";
import { fixtureDeadlineS } from "../tests/cli/fixture-process.ts";

type Sent = { customType: string; content: string; deliverAs?: string; triggerTurn?: boolean };

function harness(deps: InboxWakeDeps, entries: unknown[] = []) {
	const handlers = new Map<string, (event: never, ctx: never) => unknown>();
	const sent: Sent[] = [];
	const intervals: Array<() => unknown> = [];
	const pi = {
		on: (event: string, handler: (event: never, ctx: never) => unknown) => handlers.set(event, handler),
		sendMessage: (message: { customType: string; content: string }, options?: { deliverAs?: string; triggerTurn?: boolean }) => {
			sent.push({ customType: message.customType, content: message.content, deliverAs: options?.deliverAs, triggerTurn: options?.triggerTurn });
		},
	};
	// CHILDWAKE1: the wake runs only in an interactive TUI / RPC session, so the harness declares one.
	const ctx = { cwd: "/repo", mode: "tui", hasUI: true, ui: { getEditorText: () => "" }, sessionManager: { getEntries: () => entries }, setInterval: (cb: () => unknown) => { intervals.push(cb); return intervals.length; }, clearTimer: () => {} };
	return {
		sent, intervals,
		start: async () => { await kitInboxWake(pi, deps); await (handlers.get("session_start") as (e: never, c: never) => Promise<void>)({} as never, ctx as never); },
		tick: async () => { await intervals[0]!(); },
	};
}

const event = (id: number, cursor: number, from = "RusticPine", kind = "to"): InboxEvent =>
	({ cursor, message_id: id, kind, subject: `subject ${id}`, from, ack_required: id % 2 === 0 });

const dirs: Array<{ path: string; cleanup: () => void }> = [];
afterEach(() => { for (const d of dirs.splice(0)) d.cleanup(); });

function fixture(reads: Array<InboxRead | null>, env: Record<string, string> = { AGENT_NAME: "PeachLeopard" }) {
	const dir = ownedTmp("inbox-wake-test");
	dirs.push(dir);
	const config = join(dir.path, ".config/omp-kit/fleet-watch.json");
	mkdirSync(join(config, ".."), { recursive: true });
	writeFileSync(config, JSON.stringify({ sessions: [{ session: "omp-test", repo: "/repo", pullEnabled: true }] }));
	const calls: Array<number | null> = [];
	const deps: InboxWakeDeps = {
		home: dir.path, env, backend: "am", now: () => new Date("2026-10-26T17:00:00Z"), policyOn: async () => true,
		read: async (_agent, _project, after) => { calls.push(after); return reads.shift() ?? null; },
	};
	return { dir: dir.path, calls, deps };
}

describe("kit-inbox-wake", () => {
	test("first start takes the tail, a later message wakes the seat once as a queued follow-up", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69601, 101), event(69602, 103)], next_cursor: 103, tail_cursor: 103 },
		]);
		const h = harness(f.deps);
		await h.start();
		expect(h.sent).toEqual([]);
		await h.tick();
		expect(f.calls).toEqual([null, 100]);
		expect(h.sent.length).toBe(1);
		// J-2026-10-26-19: an aside lands at the next step boundary inside a running turn (36 of 60 wakes on
		// 2026-10-26); a follow-up waits for the run to end, and triggerTurn wakes an idle seat.
		expect(h.sent[0]!.deliverAs).toBe("followUp");
		expect(h.sent[0]!.triggerTurn).toBe(true);
		expect(h.sent[0]!.content).toContain("#69601 from RusticPine: subject 69601");
		expect(h.sent[0]!.content).toContain("#69602 from RusticPine [ack required]");
		const cursor = JSON.parse(readFileSync(cursorPath(f.dir, "PeachLeopard", "/repo"), "utf8"));
		expect(cursor.cursor).toBe(103);
		const ledger = readFileSync(join(f.dir, ".local/state/omp-kit/mail-wake.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
		expect(ledger.map(r => [r.message_id, r.status, r.recipient])).toEqual([[69601, "WOKEN_INPROCESS", "PeachLeopard"], [69602, "WOKEN_INPROCESS", "PeachLeopard"]]);
	});

	test("liveset-enforce: a cross-project namesake does not wake and its event remains retriable", async () => {
		const feed = { events: [event(69641, 101)], next_cursor: 101, tail_cursor: 101 };
		const f = fixture([{ events: [], next_cursor: 100, tail_cursor: 100 }, feed, feed]);
		const config = join(f.dir, ".config", "omp-kit", "fleet-liveset.v1.json");
		const set = (project: string) => writeFileSync(config, JSON.stringify({ schema_version: 1, enforcement: "enforce",
			rows: [{ agent: "PeachLeopard", project, live: true, reason: "fixture", decision_id: "fixture-1" }] }));
		set("/other");
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		expect(h.sent).toEqual([]);
		expect(readFileSync(join(f.dir, ".local", "state", "omp-kit", "fleet-liveset-wake.jsonl"), "utf8")).toContain("LIVESET_UNMAPPED");
		set("/repo");
		await h.tick();
		expect(h.sent).toMatchObject([{ triggerTurn: true, deliverAs: "followUp" }]);
		expect(f.calls).toEqual([null, 100, 100]);
	});

	// J-2026-11-09-02 (mail wake is on for every agent): MAILSTOP1 stored 192 mails to the lead unwoken behind a
	// paused worker session row. A stopped project, a paused goal and unreadable fleet state each still wake.
	test.each(["project-stopped", "goal-paused", "fleet-unreadable"] as const)("planted: a %s seat still gets its follow-up wake", async kind => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(78388, 101)], next_cursor: 101, tail_cursor: 101 },
		]);
		const entries: unknown[] = [{ type: "mode_change", mode: "goal" }];
		const h = harness(f.deps, entries);
		await h.start();
		const config = join(f.dir, ".config/omp-kit/fleet-watch.json");
		if (kind === "project-stopped") writeFileSync(config, JSON.stringify({ sessions: [{ session: "omp-test", repo: "/repo", pullEnabled: false }] }));
		if (kind === "goal-paused") entries.push({ type: "mode_change", mode: "goal_paused" });
		if (kind === "fleet-unreadable") writeFileSync(config, "{");
		await h.tick();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0]).toMatchObject({ customType: "kit-inbox-wake", deliverAs: "followUp", triggerTurn: true });
		const rows = readFileSync(join(f.dir, ".local/state/omp-kit/mail-wake.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
		expect(rows).toMatchObject([{ message_id: 78388, status: "WOKEN_INPROCESS" }]);
	}, fixtureDeadlineS() * 1000);

	// The default policy: .omp/fleet.json opts a repo in, and so does a fleet-watch row for a repo without one;
	// an explicit `"enabled": false` stays off even when fleet-watch lists the repo.
	test.each([
		["fleet-watch row, no marker", undefined, true, true],
		["no row, no marker", undefined, false, false],
		["explicit enabled:false with a row", false, true, false],
	] as const)("default policy: %s -> wakes=%s", async (_label, marker, listed, wakes) => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(78400, 101)], next_cursor: 101, tail_cursor: 101 },
		]);
		const repo = join(f.dir, "repo");
		mkdirSync(join(repo, ".git"), { recursive: true });
		if (marker !== undefined) {
			mkdirSync(join(repo, ".omp"), { recursive: true });
			writeFileSync(join(repo, ".omp", "fleet.json"), JSON.stringify({ enabled: marker }));
		}
		writeFileSync(join(f.dir, ".config/omp-kit/fleet-watch.json"), JSON.stringify({ sessions: listed ? [{ session: "s", repo, pullEnabled: false }] : [] }));
		const deps: InboxWakeDeps = { ...f.deps, policyOn: undefined, env: { AGENT_NAME: "PeachLeopard", AGENT_MAIL_PROJECT: repo } };
		const h = harness(deps);
		await h.start();
		await h.tick();
		expect(h.sent).toHaveLength(wakes ? 1 : 0);
	}, fixtureDeadlineS() * 1000);

	test("planted: an unreadable inbox keeps the cursor, so the same mail is delivered on the next poll", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			null,
			{ events: [event(69601, 101)], next_cursor: 101, tail_cursor: 101 },
		]);
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		expect(h.sent).toEqual([]);
		await h.tick();
		expect(f.calls).toEqual([null, 100, 100]);
		expect(h.sent.length).toBe(1);
	});

	test("planted: the seat's own sends and bcc-free noise never wake it", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69601, 101, "PeachLeopard"), event(69602, 102, "RusticPine", "bcc")], next_cursor: 102, tail_cursor: 102 },
		]);
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		expect(h.sent).toEqual([]);
		expect(existsSync(join(f.dir, ".local/state/omp-kit/mail-wake.jsonl"))).toBe(false);
	});

	test("a restarted seat resumes from its stored cursor and gets mail sent while it was down", async () => {
		const f = fixture([{ events: [], next_cursor: 100, tail_cursor: 100 }]);
		await harness(f.deps).start();
		const reads: Array<InboxRead | null> = [{ events: [event(69605, 104)], next_cursor: 104, tail_cursor: 104 }];
		const calls: Array<number | null> = [];
		const h2 = harness({ ...f.deps, read: async (_a, _p, after) => { calls.push(after); return reads.shift() ?? null; } });
		await h2.start();
		expect(calls).toEqual([100]);
		expect(h2.sent.length).toBe(1);
	});

	test("planted: no AGENT_NAME, or a project outside the fleet, registers nothing", async () => {
		const noName = fixture([{ events: [], next_cursor: 1, tail_cursor: 1 }], {});
		const h = harness(noName.deps);
		await h.start().catch(() => { /* no handler registered */ });
		expect(noName.calls).toEqual([]);
		const off = fixture([{ events: [], next_cursor: 1, tail_cursor: 1 }]);
		const h2 = harness({ ...off.deps, policyOn: async () => false });
		await h2.start();
		await h2.tick();
		expect(off.calls).toEqual([]);
		expect(h2.sent).toEqual([]);
	});

	test("planted RESTARTRACE1: a seat whose project is not on at start begins reading once it is", async () => {
		// 2026-10-26 17:26:51Z: the lead's new omp started before the seat registry re-listed its block (17:27:06Z).
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69641, 101)], next_cursor: 101, tail_cursor: 101 },
		]);
		let listed = false;
		const h = harness({ ...f.deps, policyOn: async () => listed });
		await h.start();
		expect(f.calls).toEqual([]);
		listed = true;
		await h.tick();
		await h.tick();
		expect(f.calls).toEqual([null, 100]);
		expect(h.sent.map(s => s.content.split("\n")[1])).toEqual(["#69641 from RusticPine: subject 69641"]);
	});

	test("wakeText names every message and the action", () => {
		const text = wakeText("QuietBadger", [event(1, 1), event(2, 2)]);
		expect(text.split("\n")[0]).toBe("MAIL WAKE for QuietBadger: 2 new Agent Mail message(s).");
		expect(text).toContain("acknowledge each one after acting on it");
	});

	test("wake consumer carries the seat wake packet on mail and board wakes", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69701, 101)], next_cursor: 101, tail_cursor: 101 },
		]);
		const h = harness({ ...f.deps, wakePacket: (_agent, repo) => `PACKET repo=${repo} pod=beta` });
		await h.start();
		await h.tick();
		expect(h.sent[0]!.content).toContain("MAIL WAKE for PeachLeopard");
		expect(h.sent[0]!.content).toContain("PACKET repo=/repo pod=beta");

		const agent = "PeachLeopard";
		const actor = "local:user:josh+peachleopard";
		const boardFixture = fixture([]);
		let head = 1;
		const server = Bun.serve({
			hostname: "127.0.0.1", port: 0,
			fetch(req) {
				const url = new URL(req.url);
				if (url.pathname === "/me") return Response.json({ actor });
				if (url.pathname !== "/events") return new Response(null, { status: 404 });
				const cursor = String(head);
				const events = url.searchParams.has("last") || Number(url.searchParams.get("after")) >= head ? [] : [{
					cursor, type: "message.posted",
					message: { id: "completed-1", channel: "work", text: `@[${actor}] please review` },
					actor: { id: "local:user:josh+rusticpine", handle: "RusticPine" },
				}];
				return Response.json({ cursor, events });
			},
		});
		try {
			const deps: InboxWakeDeps = { ...boardFixture.deps, backend: "board", boardLoop: false,
				env: { AGENT_NAME: agent, BOARD_COALESCE_MS: "0" },
				boardClient: { url: `http://127.0.0.1:${server.port}`, token: "fixture-token" },
				wakePacket: (_seat, repo) => `BOARD-PACKET repo=${repo}` };
			const board = harness(deps);
			await board.start();
			head = 2;
			await board.tick();
			expect(board.sent[0]!.content).toContain("BOARD WAKE for PeachLeopard");
			expect(board.sent[0]!.content).toContain("BOARD-PACKET repo=/repo");
		} finally {
			server.stop(true);
		}
	}, fixtureDeadlineS() * 1_000);

	test("boardWakeText triggers the next authorized reversible action and preserves event formatting", async () => {
		const mod = await import(process.env.INBOX_WAKE_MODULE ?? "./kit-inbox-wake") as typeof import("./kit-inbox-wake");
		const boardEvent = (over: Record<string, string> = {}) => ({
			cursor: "1", type: "message.posted", channel: "omp-kit", messageId: "77",
			by: "local:user:josh+RusticPine", byHandle: "RusticPine", text: "- [ ] take next step\nbody",
			taskId: "", taskFor: "", taskBy: "", taskMsgBy: "", taskMsgFor: "", taskKind: "", taskReason: "", taskMsgState: "",
			...over,
		});
		const text = mod.boardWakeText("RoseSquirrel", [
			boardEvent(),
			boardEvent({ type: "task.blocked", messageId: "78", taskKind: "needs_input", taskReason: "which branch" }),
		]);
		const lines = text.split("\n");
		expect(lines[0]).toBe("BOARD WAKE for RoseSquirrel: 2 new Board message(s).");
		expect(lines[1]).toBe("#77 in omp-kit from RusticPine: - [ ] take next step");
		expect(lines[2]).toBe("#78 task.blocked [needs_input]: which branch in omp-kit from RusticPine");
		const instruction = lines.slice(3).join("\n");
		expect(instruction).toContain("next authorized reversible action under your standing goal and AGENTS.md rule 1");
		expect(instruction).toContain("select the next eligible authoritative ready/in_review item");
		expect(text).not.toContain("A wake is not authorization to act");
	});

	// WAKEPENDING1 (ompkit-774u.99): the two skillgrowth seats sit on blocks past 2^53. A JS number
	// cannot carry them (String(Number("9374096836001793")) is ...792), so the pane stays an exact
	// decimal string; anything else is not a pane.
	test("WAKEPENDING1: registeredRepo resolves 64-bit Tern panes exactly", () => {
		const dir = ownedTmp("inbox-wake-pane");
		dirs.push(dir);
		const seats = ["9374092541034498", "9374096836001793"].map((pane) => ({ pane: `tern:${pane}`, role: "chief" }));
		const registryPath = join(dir.path, "seats.v1.json");
		writeFileSync(registryPath, JSON.stringify({ schema_version: "omp-kit.cc.seats.v1",
			sessions: [{ repo: "/repo", seats }] }));
		const env = (pane: string) => ({ TERN_PANE: pane, CC_SEATS: registryPath });
		expect(registeredRepo(dir.path, env("9374092541034498"))).toBe("/repo");
		expect(registeredRepo(dir.path, env("9374096836001793"))).toBe("/repo");
		expect(registeredRepo(dir.path, env("1756641624081"))).toBeNull();
		expect(registeredRepo(dir.path, env("007"))).toBeNull();
		expect(registeredRepo(dir.path, env(""))).toBeNull();
	});
	test("planted: a server re-emission at or below the cursor never re-wakes", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69611, 101)], next_cursor: 101, tail_cursor: 101 },
			{ events: [event(69611, 101)], next_cursor: 101, tail_cursor: 101 },
		]);
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		expect(h.sent.length).toBe(1);
		await h.tick();
		expect(f.calls).toEqual([null, 100, 101]);
		expect(h.sent.length).toBe(1);
	});

	test("planted: a redelivered id under a fresh server cursor wakes once and the cursor still advances", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69612, 101)], next_cursor: 101, tail_cursor: 101 },
			{ events: [event(69612, 105)], next_cursor: 105, tail_cursor: 105 },
		]);
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		await h.tick();
		expect(h.sent.length).toBe(1);
		const cursor = JSON.parse(readFileSync(cursorPath(f.dir, "PeachLeopard", "/repo"), "utf8"));
		expect(cursor.cursor).toBe(105);
	});

	test("planted: a restarted seat does not re-wake mail it already delivered", async () => {
		const f = fixture([{ events: [], next_cursor: 100, tail_cursor: 100 }]);
		await harness(f.deps).start();
		const reads: Array<InboxRead | null> = [
			{ events: [event(69613, 101)], next_cursor: 101, tail_cursor: 101 },
			{ events: [event(69613, 101)], next_cursor: 101, tail_cursor: 101 },
		];
		const h2 = harness({ ...f.deps, read: async () => reads.shift() ?? null });
		await h2.start();
		expect(h2.sent.length).toBe(1);
		await h2.tick();
		expect(h2.sent.length).toBe(1);
	});

	test("planted MAILWAKEACK1: a durably acknowledged event emits no wake and the unread event still wakes", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [{ ...event(69631, 101), ack_ts: 1767225600 }, event(69632, 102)], next_cursor: 102, tail_cursor: 102 },
			{ events: [{ ...event(69631, 101), ack_ts: 1767225600 }], next_cursor: 102, tail_cursor: 102 },
		]);
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0]!.content).toContain("#69632 from RusticPine");
		expect(h.sent[0]!.content).not.toContain("#69631");
		const cursor = JSON.parse(readFileSync(cursorPath(f.dir, "PeachLeopard", "/repo"), "utf8"));
		expect(cursor.cursor).toBe(102);
		await h.tick();
		expect(f.calls).toEqual([null, 100, 102]);
		expect(h.sent).toHaveLength(1);
	});

	test.each([undefined, null, 0, "", "not-a-time"])("planted MAILWAKEACK1: missing or malformed ack_ts %p still wakes once", async ack => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [{ ...event(69633, 101), ...(ack === undefined ? {} : { ack_ts: ack }) }], next_cursor: 101, tail_cursor: 101 },
		]);
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0]!.content).toContain("#69633 from RusticPine");
	});

	test("planted MAILWAKEACK1: prior durable message-bound wakes suppress replay after rebuild while scoped-out and unknown mail wake", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69641, 101), event(69642, 102), event(69643, 103), event(69644, 104), event(69645, 105), event(69646, 106)],
				next_cursor: 106, tail_cursor: 106 },
		]);
		const h = harness(f.deps);
		await h.start();
		const ledger = join(f.dir, ".local/state/omp-kit/mail-wake.jsonl");
		mkdirSync(join(ledger, ".."), { recursive: true });
		writeFileSync(ledger, [
			{ message_id: 69641, project_key: "/repo", recipient: "PeachLeopard", status: "WOKEN_INPROCESS" },
			{ message_id: 69642, project_key: "/repo", recipient: "PeachLeopard", status: "WAKE_DELIVERED" },
			{ message_id: 69643, project_key: "/repo", recipient: "PeachLeopard", status: "WAKE_FAILED" },
			{ message_id: 69644, project_key: "/other", recipient: "PeachLeopard", status: "WOKEN_INPROCESS" },
			{ message_id: 69645, project_key: "/repo", recipient: "OtherAgent", status: "WOKEN_INPROCESS" },
		].map(row => JSON.stringify(row)).join("\n") + "\n");
		await h.tick();
		expect(h.sent).toHaveLength(1);
		const lines = h.sent[0]!.content.split("\n");
		expect(lines[1]).toContain("#69643 from RusticPine");
		expect(lines[2]).toContain("#69644 from RusticPine");
		expect(lines[3]).toContain("#69645 from RusticPine");
		expect(lines[4]).toContain("#69646 from RusticPine");
		expect(h.sent[0]!.content).not.toContain("#69641");
		expect(h.sent[0]!.content).not.toContain("#69642");
		expect(f.calls).toEqual([null, 100]);
	});

	test("planted MAILWAKEACK1: a regenerated feed cursor never moves the stored cursor backwards", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69651, 105)], next_cursor: 105, tail_cursor: 105 },
			{ events: [event(69651, 101)], next_cursor: 90, tail_cursor: 90 },
		]);
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		await h.tick();
		expect(h.sent).toHaveLength(1);
		const cursor = JSON.parse(readFileSync(cursorPath(f.dir, "PeachLeopard", "/repo"), "utf8"));
		expect(cursor.cursor).toBe(105);
		expect(f.calls).toEqual([null, 100, 105]);
	});

	test("WAKEMENTION1 a delivered Board mention never wakes on redelivery under a fresh cursor after restart", async () => {
		const agent = "PeachLeopard";
		const actor = "local:user:josh+peachleopard";
		const f = fixture([]);
		let head = 1;
		const server = Bun.serve({
			hostname: "127.0.0.1", port: 0,
			fetch(req) {
				const url = new URL(req.url);
				if (url.pathname === "/me") return Response.json({ actor });
				if (url.pathname !== "/events") return new Response(null, { status: 404 });
				const cursor = String(head);
				const events = url.searchParams.has("last") || Number(url.searchParams.get("after")) >= head ? [] : [{
					cursor, type: "message.posted",
					message: { id: "same-mention", channel: "work", text: `@[${actor}] please review` },
					actor: { id: "local:user:josh+rusticpine", handle: "RusticPine" },
				}];
				return Response.json({ cursor, events });
			},
		});
		try {
		const deps: InboxWakeDeps = { ...f.deps, backend: "board", boardLoop: false,
			env: { AGENT_NAME: agent, BOARD_COALESCE_MS: "0" },
			boardClient: { url: `http://127.0.0.1:${server.port}`, token: "fixture-token" } };
			const first = harness(deps);
			await first.start();
			head = 2;
			await first.tick();
			expect(first.sent).toHaveLength(1);
			expect(first.sent[0]!.content).toContain("#same-mention ");

			head = 3;
			const next = harness(deps);
			await next.start();
			expect(next.sent).toHaveLength(0);
			expect(JSON.parse(readFileSync(boardCursorPath(f.dir, agent), "utf8")))
				.toMatchObject({ cursor: "3", delivered: ["same-mention"] });
		} finally {
			server.stop(true);
		}
	}, fixtureDeadlineS() * 1_000);
});
describe("RESTARTIDLE1 restart wake hold", () => {
	type Staged = { cursor: string; to: string; id: string; text: string };

	function serveBoard(staged: Staged[], head: { value: number }) {
		return Bun.serve({
			hostname: "127.0.0.1", port: 0,
			fetch(req) {
				const url = new URL(req.url);
				if (url.pathname === "/me") {
					const profile = req.headers.get("x-board-profile") ?? "seat";
					return Response.json({ actor: `local:user:josh+${profile.toLowerCase()}` });
				}
				if (url.pathname === "/tasks") return Response.json({ tasks: [] });
				if (url.pathname !== "/events") return new Response(null, { status: 404 });
				if (url.searchParams.has("last")) return Response.json({ cursor: String(head.value), events: [] });
				const after = Number(url.searchParams.get("after") ?? "0");
				const mentions = url.searchParams.get("mentions");
				let evs = staged.filter(e => Number(e.cursor) > after);
				if (mentions) evs = evs.filter(e => e.text.includes(`@[${mentions}]`));
				return Response.json({
					cursor: String(head.value),
					events: evs.map(e => ({
						cursor: e.cursor, type: "message.posted",
						message: { id: e.id, channel: "work", text: e.text },
						actor: { id: "local:user:josh+rusticpuma", handle: "RusticPuma" },
					})),
				});
			},
		});
	}

	interface HoldControls {
		writeMarker: (s: string, b: string, body: string) => void;
		setDead: (v: boolean) => void;
	}

	function holdFixture(agent: string, block: string, session: string, server: { port: number | undefined }) {
		const serverPort = server.port;
		if (serverPort === undefined) throw new Error("board fixture server did not bind a port");
		const dir = ownedTmp("inbox-wake-hold");
		dirs.push(dir);
		const sentinel = join(dir.path, "sentinel");
		mkdirSync(sentinel, { recursive: true });
		const watchPath = join(dir.path, ".config/omp-kit/fleet-watch.json");
		mkdirSync(join(watchPath, ".."), { recursive: true });
		writeFileSync(watchPath, JSON.stringify({
			sessions: [{ session, repo: "/repo", workerPanes: [`tern:${block}`] }],
		}));
		let dead = false;
		const deps: InboxWakeDeps = {
			home: dir.path, sentinelDir: sentinel,
			env: { AGENT_NAME: agent, TERN_PANE: block, BOARD_COALESCE_MS: "0" },
			backend: "board", boardLoop: false, now: () => new Date("2026-12-12T00:00:00Z"),
			policyOn: async () => true,
			// The extension registers once per process without a read seam; the board path never
			// calls it, but its presence opts out of the production singleton guard for tests.
			read: async () => null,
			boardClient: { url: `http://127.0.0.1:${serverPort}`, token: "fixture-token" },
			restartDead: () => dead,
		};
		return {
			dir: dir.path, deps, sentinel,
			setDead: (v: boolean) => { dead = v; },
			writeMarker: (s: string, b: string, body: string) =>
				writeFileSync(join(sentinel, `respawn-inflight-${s}-${b}.json`), body),
		};
	}

	// Fresh relative to the fixture clock (2026-12-12T00:00:00Z): 60 s old, inside the 1800 s cap.
	const marker = { pid: 4242, started: "Mon Oct 26 11:09:53 2026", at: "2026-12-11T23:59:00Z" };

	test("a fresh valid hold queues the batch durably and starts no turn; release sends it exactly once", async () => {
		const staged: Staged[] = [];
		const head = { value: 1 };
		const server = serveBoard(staged, head);
		try {
			const agent = "SeatA";
			const f = holdFixture(agent, "999", "s1", server);
			f.writeMarker("s1", "999", JSON.stringify(marker));
			const h = harness(f.deps);
			await h.start();
			const actor = "local:user:josh+seata";
			staged.push({ cursor: "2", to: actor, id: "m1", text: `@[${actor}] please review` });
			head.value = 2;
			await h.tick();
			expect(h.sent).toEqual([]);
			expect(existsSync(join(f.dir, ".local/state/omp-kit/mail-wake.jsonl"))).toBe(false);
			const queued = JSON.parse(readFileSync(boardCursorPath(f.dir, agent), "utf8"));
			expect(queued.cursor).toBe("2");
			expect(queued.pending.map((e: { messageId: string }) => e.messageId)).toEqual(["m1"]);
			expect(queued.delivered).toEqual([]);
			// The hold clears (refusal or restart): the next flush sends the queued batch once.
			f.setDead(true);
			await h.tick();
			expect(h.sent).toHaveLength(1);
			expect(h.sent[0]).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
			expect(h.sent[0]!.content).toContain("#m1 ");
			const released = JSON.parse(readFileSync(boardCursorPath(f.dir, agent), "utf8"));
			expect(released.pending).toEqual([]);
			expect(released.delivered).toEqual(["m1"]);
			await h.tick();
			expect(h.sent).toHaveLength(1);
		} finally {
			server.stop(true);
		}
	}, fixtureDeadlineS() * 1_000);

	test.each([
		["dead incarnation", (f: HoldControls) => { f.writeMarker("s1", "999", JSON.stringify(marker)); f.setDead(true); }],
		["foreign-seat", (f: HoldControls) => { f.writeMarker("s1", "1000", JSON.stringify(marker)); }],
		["unreadable", (f: HoldControls) => { f.writeMarker("s1", "999", "{nope"); }],
		["stale marker age", (f: HoldControls) => {
			f.writeMarker("s1", "999", JSON.stringify({ ...marker, at: "2026-12-11T22:00:00Z" }));
		}],
	] as const)("a %s hold fails open: the wake fires at once", async (_label, arm) => {
		const staged: Staged[] = [];
		const head = { value: 1 };
		const server = serveBoard(staged, head);
		try {
			const agent = "SeatA";
			const f = holdFixture(agent, "999", "s1", server);
			arm(f);
			const h = harness(f.deps);
			await h.start();
			const actor = "local:user:josh+seata";
			staged.push({ cursor: "2", to: actor, id: "m1", text: `@[${actor}] please review` });
			head.value = 2;
			await h.tick();
			expect(h.sent).toHaveLength(1);
			expect(h.sent[0]!.content).toContain("#m1 ");
		} finally {
			server.stop(true);
		}
	}, fixtureDeadlineS() * 1_000);

	test("another seat's wakes are unaffected by this seat's hold", async () => {
		const staged: Staged[] = [];
		const head = { value: 1 };
		const server = serveBoard(staged, head);
		try {
			const dir = ownedTmp("inbox-wake-hold-two");
			dirs.push(dir);
			const sentinel = join(dir.path, "sentinel");
			mkdirSync(sentinel, { recursive: true });
			const watchPath = join(dir.path, ".config/omp-kit/fleet-watch.json");
			mkdirSync(join(watchPath, ".."), { recursive: true });
			writeFileSync(watchPath, JSON.stringify({
				sessions: [{ session: "s1", repo: "/repo", workerPanes: ["tern:999", "tern:1000"] }],
			}));
			const plano = (agent: string, block: string, dead: boolean): InboxWakeDeps => ({
				home: dir.path, sentinelDir: sentinel,
				env: { AGENT_NAME: agent, TERN_PANE: block, BOARD_COALESCE_MS: "0" },
				backend: "board", boardLoop: false, now: () => new Date("2026-12-12T00:00:00Z"),
				policyOn: async () => true,
				read: async () => null,
				boardClient: { url: `http://127.0.0.1:${server.port}`, token: "fixture-token" },
				restartDead: () => dead,
			});
			writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"), JSON.stringify(marker));
			const held = harness(plano("SeatA", "999", false));
			const free = harness(plano("SeatB", "1000", true));
			await held.start();
			await free.start();
			staged.push(
				{ cursor: "2", to: "local:user:josh+seata", id: "ma", text: "@[local:user:josh+seata] for A" },
				{ cursor: "3", to: "local:user:josh+seatb", id: "mb", text: "@[local:user:josh+seatb] for B" },
			);
			head.value = 3;
			await held.tick();
			await free.tick();
			expect(held.sent).toEqual([]);
			expect(free.sent).toHaveLength(1);
			expect(free.sent[0]!.content).toContain("#mb ");
			expect(free.sent[0]!.content).not.toContain("#ma ");
			const queued = JSON.parse(readFileSync(boardCursorPath(dir.path, "SeatA"), "utf8"));
			expect(queued.pending.map((e: { messageId: string }) => e.messageId)).toEqual(["ma"]);
		} finally {
			server.stop(true);
		}
	}, fixtureDeadlineS() * 1_000);

	test("am backend: a live hold keeps the cursor; release delivers the batch", async () => {
		const f = fixture([
			{ events: [], next_cursor: 100, tail_cursor: 100 },
			{ events: [event(69601, 101)], next_cursor: 101, tail_cursor: 101 },
			{ events: [event(69601, 101)], next_cursor: 101, tail_cursor: 101 },
		], { AGENT_NAME: "SeatA", TERN_PANE: "999" });
		const sentinel = join(f.dir, "sentinel");
		mkdirSync(sentinel, { recursive: true });
		writeFileSync(join(f.dir, ".config/omp-kit/fleet-watch.json"), JSON.stringify({
			sessions: [{ session: "s1", repo: "/repo", workerPanes: ["tern:999"] }],
		}));
		writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"), JSON.stringify(marker));
		let dead = false;
		f.deps.sentinelDir = sentinel;
		f.deps.restartDead = () => dead;
		const h = harness(f.deps);
		await h.start();
		await h.tick();
		expect(h.sent).toEqual([]);
		expect(f.calls).toEqual([null, 100]);
		dead = true;
		await h.tick();
		expect(h.sent).toHaveLength(1);
		expect(h.sent[0]!.content).toContain("#69601 from RusticPine");
		expect(f.calls).toEqual([null, 100, 100]);
	});

	test("hold session resolves from registration panes only; marker path sanitizes like the producer", () => {
		const watch = {
			chief: { session: "c", pane: "tern:7" },
			sessions: [
				{ session: "s1", workerPanes: ["tern:9"] },
				{ session: "s2", coordinatorPane: "tern:8" },
			],
		};
		expect(resolveHoldSession(watch, "9")).toBe("s1");
		expect(resolveHoldSession(watch, "8")).toBe("s2");
		expect(resolveHoldSession(watch, "7")).toBe("c");
		expect(resolveHoldSession(watch, "6")).toBeNull();
		expect(resolveHoldSession(
			{ sessions: [{ session: "s1", workerPanes: ["tern:9"] }, { session: "s2", workerPanes: ["tern:9"] }] }, "9")).toBeNull();
		expect(inflightMarkerPath("/d", "s1", "9")).toBe("/d/respawn-inflight-s1-9.json");
		expect(inflightMarkerPath("/d", "a/b", "../e")).toBe("/d/respawn-inflight-a_b-.._e.json");
		expect(restartSentinelDir("/h", {})).toBe("/h/.local/state/omp-kit-orchestration/loop-sentinel");
		expect(restartSentinelDir("/h", { XDG_STATE_HOME: "/x" })).toBe("/x/omp-kit-orchestration/loop-sentinel");
	});

	test("restartHoldActive fails open without a pane, a session, a marker, a fresh at, or a live incarnation", () => {
		const dir = ownedTmp("inbox-wake-hold-unit");
		dirs.push(dir);
		const sentinel = join(dir.path, "sentinel");
		mkdirSync(sentinel, { recursive: true });
		const watch = { sessions: [{ session: "s1", workerPanes: ["tern:999"] }] };
		const base = { fleetWatch: watch, sentinelDir: sentinel, isDead: () => false };
		const fresh = Date.parse("2026-10-26T19:40:00Z");
		expect(restartHoldActive(dir.path, {}, base)).toBe(false);
		expect(restartHoldActive(dir.path, { TERN_PANE: "1000" }, base)).toBe(false);
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, base)).toBe(false);
		writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"), "{nope");
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, base)).toBe(false);
		writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"), JSON.stringify({ pid: "x", started: "" }));
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, base)).toBe(false);
		writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"), JSON.stringify({ pid: 4242, started: "x" }));
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, { ...base, nowMs: fresh })).toBe(false);
		writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"), JSON.stringify({ pid: 4242, started: "x", at: "not-a-time" }));
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, { ...base, nowMs: fresh })).toBe(false);
		writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"),
			JSON.stringify({ pid: 4242, started: "Mon Oct 26 11:09:53 2026", at: "2026-10-26T18:00:00Z" }));
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, { ...base, nowMs: fresh })).toBe(false);
		writeFileSync(join(sentinel, "respawn-inflight-s1-999.json"),
			JSON.stringify({ pid: 4242, started: "Mon Oct 26 11:09:53 2026", at: "2026-10-26T19:39:05Z" }));
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, { ...base, nowMs: fresh })).toBe(true);
		expect(restartHoldActive(dir.path, { TERN_PANE: "999" }, { ...base, nowMs: fresh, isDead: () => true })).toBe(false);
	});
});

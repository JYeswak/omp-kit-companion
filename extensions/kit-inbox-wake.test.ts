import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import kitInboxWake, { boardCursorPath, inflightMarkerPath, registeredRepo, resolveHoldSession, restartHoldActive, restartSentinelDir, type InboxWakeDeps } from "./kit-inbox-wake";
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

const dirs: Array<{ path: string; cleanup: () => void }> = [];
afterEach(() => { for (const d of dirs.splice(0)) d.cleanup(); });

function homeFixture(env: Record<string, string> = { AGENT_NAME: "PeachLeopard" }) {
	const dir = ownedTmp("inbox-wake-test");
	dirs.push(dir);
	const config = join(dir.path, ".config/omp-kit/fleet-watch.json");
	mkdirSync(join(config, ".."), { recursive: true });
	writeFileSync(config, JSON.stringify({ sessions: [{ session: "omp-test", repo: "/repo", pullEnabled: true }] }));
	const deps: InboxWakeDeps = {
		home: dir.path, env, now: () => new Date("2026-10-26T17:00:00Z"), policyOn: async () => true,
	};
	return { dir: dir.path, deps };
}

describe("kit-inbox-wake", () => {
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

	test("WAKEMENTION1 a delivered Board mention never wakes on redelivery under a fresh cursor after restart", async () => {
		const agent = "PeachLeopard";
		const actor = "local:user:josh+peachleopard";
		const f = homeFixture();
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
			const deps: InboxWakeDeps = { ...f.deps, boardLoop: false,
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
			boardLoop: false, now: () => new Date("2026-12-12T00:00:00Z"),
			policyOn: async () => true,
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
				boardLoop: false, now: () => new Date("2026-12-12T00:00:00Z"),
				policyOn: async () => true,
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

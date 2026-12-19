import { beforeEach, describe, expect, test } from "bun:test";
import { check, clearReservationCache, exportAgentMailStorageRoot, reservationLookupFromResponse, storageRootFromEnvironment } from "../../src/fleet-guard/reservations.ts";
import { reservationGaps } from "../../src/fleet-guard/git.ts";
import { sameHolder } from "../../src/fleet-guard/holder.ts";

type Event = { toolName: string; arguments?: Record<string, unknown> };
const repo = "/workspace/repo";
const base = { cwd: repo, projectRoot: repo, agentName: "Alice", projectKey: repo };

beforeEach(() => clearReservationCache());

const LIVE_OWN_ACTIVE_RESPONSE = {
	conflict_free: true,
	conflicts: [],
	own_active: [
		{ id: 119032, path_pattern: "src/fleet-guard/reservations.ts", exclusive: true, expires_ts: "2026-10-02T05:22:42.041824Z" },
		{ id: 119033, path_pattern: "tests/fleet-guard/reservations.test.ts", exclusive: true, expires_ts: "2026-10-02T05:22:42.041824Z" },
	],
	clear_paths: ["src/fleet-guard/reservations.ts"],
	checked_paths: 1,
	total_conflicting_reservations: 0,
	project: "/fixture/omp-kit-companion",
	snapshot_ts: "2026-10-02T04:22:49.240281Z",
	authoritative_source: "database_snapshot",
	read_only: true,
};

describe("fleet guard reservation checks", () => {
	test("blocks tracked edit/write without an active exclusive reservation", async () => {
		const result = await check({ toolName: "edit", arguments: { path: "src/main.ts" } }, {
			...base,
			isTrackedPath: async () => true,
			lookupReservations: async () => ({ covered: false, conflicts: [] }),
		});
		expect(result?.block).toBe(true);
		expect(result?.reason).toContain("file_reservation_paths");
	});

	test("parses the live own_active response by requested path", async () => {
		const lookupReservations = async (input: { path: string }) => reservationLookupFromResponse(LIVE_OWN_ACTIVE_RESPONSE, input.path);
		const context = { ...base, isTrackedPath: async () => true, lookupReservations };
		expect(await check({ toolName: "write", arguments: { path: "src/fleet-guard/reservations.ts" } }, context)).toBeUndefined();
		expect(await check({ toolName: "write", arguments: { path: "src/main.ts" } }, context)).toMatchObject({ block: true });
	});

	test("allows a covered tracked path, reads, and untracked writes", async () => {
		const lookup = async () => ({ covered: true, conflicts: [] });
		expect(await check({ toolName: "write", arguments: { path: "src/main.ts" } }, { ...base, isTrackedPath: async () => true, lookupReservations: lookup })).toBeUndefined();
		expect(await check({ toolName: "read", arguments: { path: "src/main.ts" } }, { ...base, isTrackedPath: async () => true, lookupReservations: async () => ({ covered: false, conflicts: [] }) })).toBeUndefined();
		expect(await check({ toolName: "write", arguments: { path: "new.ts" } }, { ...base, isTrackedPath: async () => false, lookupReservations: async () => ({ covered: false, conflicts: [] }) })).toBeUndefined();
	});

	test("fails open and warns when Agent Mail is unavailable", async () => {
		const warnings: string[] = [];
		const result = await check({ toolName: "edit", arguments: { path: "src/main.ts" } }, {
			...base,
			isTrackedPath: async () => true,
			lookupReservations: async () => { throw new Error("offline"); },
			warn: (message: string) => warnings.push(message),
		});
		expect(result).toBeUndefined();
		expect(warnings.join(" ")).toContain("fail-open");
	});

	test("caches reservation lookup for the path", async () => {
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered: true, conflicts: [] }; };
		const context = { ...base, isTrackedPath: async () => true, lookupReservations };
		await check({ toolName: "edit", arguments: { path: "src/main.ts" } }, context);
		await check({ toolName: "edit", arguments: { path: "src/main.ts" } }, context);
		expect(calls).toBe(1);
	});

	test("a reservation granted after a refusal allows the edit inside the cache window", async () => {
		let covered = false;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/fresh.ts" } }, context)).toMatchObject({ block: true });
		covered = true;
		now += 5_000;
		expect(await check({ toolName: "edit", arguments: { path: "src/fresh.ts" } }, context)).toBeUndefined();
		expect(calls).toBe(2);
	});

	test("another agent's hold never allows the edit, however often it is rechecked", async () => {
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered: false, conflicts: [{ agent: "YellowSalmon" }] }; };
		let now = 2_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/fresh.ts" } }, context)).toMatchObject({ block: true });
		now += 5_000;
		expect(await check({ toolName: "edit", arguments: { path: "src/fresh.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(2);
	});

	test("derives the live storage root from the Agent Mail environment resource", () => {
		expect(storageRootFromEnvironment({ database_url: "sqlite:////fixture/user-home/.local/share/mcp-agent-mail-rust-live/storage.sqlite3" })).toBe("/fixture/user-home/.local/share/mcp-agent-mail-rust-live");
		expect(storageRootFromEnvironment({ database_url: "postgres://localhost/db" })).toBeUndefined();
	});

	test("exports the live storage root from the Agent Mail environment resource", async () => {
		const saved = { url: process.env.AGENTMAIL_HTTP_URL, token: process.env.AGENTMAIL_HTTP_BEARER_TOKEN, root: process.env.AGENT_MAIL_STORAGE_ROOT };
		const server = Bun.serve({ port: 0, async fetch(request) {
			const body = await request.json() as { params?: { uri?: string } };
			if (body.params?.uri !== "resource://config/environment") return Response.json({ error: { message: "unknown" } });
			return Response.json({ result: { contents: [{ text: JSON.stringify({ database_url: "sqlite:////tmp/am1-proof/storage.sqlite3" }) }] } });
		} });
		process.env.AGENTMAIL_HTTP_URL = `http://127.0.0.1:${server.port}/api`;
		process.env.AGENTMAIL_HTTP_BEARER_TOKEN = "proof-token";
		delete process.env.AGENT_MAIL_STORAGE_ROOT;
		try {
			await expect(exportAgentMailStorageRoot()).resolves.toBe("/tmp/am1-proof"); // tempsafe: mocked agent-mail response value, nothing created
			expect(process.env.AGENT_MAIL_STORAGE_ROOT).toBe("/tmp/am1-proof"); // tempsafe: mocked agent-mail response value, nothing created
		} finally {
			server.stop(true);
			if (saved.url === undefined) delete process.env.AGENTMAIL_HTTP_URL; else process.env.AGENTMAIL_HTTP_URL = saved.url;
			if (saved.token === undefined) delete process.env.AGENTMAIL_HTTP_BEARER_TOKEN; else process.env.AGENTMAIL_HTTP_BEARER_TOKEN = saved.token;
			if (saved.root === undefined) delete process.env.AGENT_MAIL_STORAGE_ROOT; else process.env.AGENT_MAIL_STORAGE_ROOT = saved.root;
		}
	});
	test("a release drops the cached allow so the next edit re-queries", async () => {
		let covered = true;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		expect(calls).toBe(1);
		covered = false;
		expect(await check({ toolName: "release_file_reservations", arguments: { paths: ["src/rel.ts"] } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(2);
	});
	test("an am CLI release drops the cached allow so the next edit re-queries", async () => {
		let covered = true;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, projectKey: "/workspace/repo", agentName: "Alice", isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		expect(calls).toBe(1);
		covered = false;
		expect(await check({ toolName: "bash", arguments: { command: "am file_reservations release /workspace/repo Alice --paths src/rel.ts" } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(2);
	});

	test("the same release words inside an echo string never clear the cache", async () => {
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered: true, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		expect(await check({ toolName: "bash", arguments: { command: 'echo "am file_reservations release /workspace/repo Alice"' } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		expect(calls).toBe(1);
	});
	test("am release with --paths before positionals clears the right scope", async () => {
		let covered = true;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		covered = false;
		expect(await check({ toolName: "bash", arguments: { command: "am file_reservations release --paths src/rel.ts /workspace/repo Alice" } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(2);
	});

	test("am release with --ids before positionals clears the right scope", async () => {
		let covered = true;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		covered = false;
		expect(await check({ toolName: "bash", arguments: { command: "am file_reservations release --ids 12 /workspace/repo Alice" } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(2);
	});

	test("am release with --paths=a,b form clears the right scope", async () => {
		let covered = true;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		covered = false;
		expect(await check({ toolName: "bash", arguments: { command: "am file_reservations release --paths=a,b /workspace/repo Alice" } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(2);
	});

	test("am release with options after positionals clears the right scope", async () => {
		let covered = true;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toBeUndefined();
		covered = false;
		expect(await check({ toolName: "bash", arguments: { command: "am file_reservations release /workspace/repo Alice --paths src/rel.ts" } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/rel.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(2);
	});

	test("an unscannable release clears everything instead of keeping stale allows", async () => {
		let covered = true;
		let calls = 0;
		const lookupReservations = async () => { calls += 1; return { covered, conflicts: [] }; };
		let now = 1_000_000;
		const context = { ...base, isTrackedPath: async () => true, lookupReservations, now: () => now };
		expect(await check({ toolName: "edit", arguments: { path: "src/a.ts" } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/b.ts" } }, context)).toBeUndefined();
		covered = false;
		expect(await check({ toolName: "bash", arguments: { command: "am file_reservations release /workspace/repo" } }, context)).toBeUndefined();
		expect(await check({ toolName: "edit", arguments: { path: "src/a.ts" } }, context)).toMatchObject({ block: true });
		expect(await check({ toolName: "edit", arguments: { path: "src/b.ts" } }, context)).toMatchObject({ block: true });
		expect(calls).toBe(4);
	});
});

describe("GUARDHOLDSEEN1 reservation holder identity", () => {
	const NOW = Date.now();
	const PATH = "var/agent-tmp/probe-hold.txt";
	const hold = (holder: string, over: Partial<{ exclusive: boolean; until: number }> = {}) => ({ holder, path: PATH, exclusive: true, until: NOW + 60_000, ...over });
	const reader = (holds: unknown[]) => () => ({ ok: true as const, holds: holds as never });

	test("GUARDHOLDSEEN1: the seat's own live exclusive hold is honoured across case and surrounding space", () => {
		for (const agent of ["ProbeSeat", "probeseat", " ProbeSeat "]) {
			expect(reservationGaps("/repo", [PATH], agent, reader([hold("ProbeSeat")]))).toEqual({ kind: "checked", agent, uncovered: [], foreign: [] });
		}
	});

	test("GUARDHOLDSEEN1 planted: another holder's live hold is foreign and covers nothing", () => {
		// WIPLIMIT1 (ompkit-5kon1) adds the bead label to foreign holds; an unlabeled hold reads as "".
		// Original assertion unchanged: the hold is foreign and covers nothing.
		expect(reservationGaps("/repo", [PATH], "ProbeSeatTwo", reader([hold("ProbeSeat")]))).toEqual({
			kind: "checked",
			agent: "ProbeSeatTwo",
			uncovered: [PATH],
			foreign: [{ path: PATH, holder: "ProbeSeat", bead: "" }],
		});
	});

	test("GUARDHOLDSEEN1: expired or shared holds cover nothing; a missing identity or unreadable Board refuses", () => {
		for (const row of [hold("ProbeSeat", { until: NOW - 1_000 }), hold("ProbeSeat", { exclusive: false })]) {
			expect(reservationGaps("/repo", [PATH], "ProbeSeat", reader([row]))).toEqual({ kind: "checked", agent: "ProbeSeat", uncovered: [PATH], foreign: [] });
		}
		expect(reservationGaps("/repo", [PATH], "", reader([hold("ProbeSeat")]))).toEqual({ kind: "identity" });
		expect(reservationGaps("/repo", [PATH], "ProbeSeat", () => ({ ok: false, code: "BOARD_TIMEOUT", why: "the Board did not answer within 30 s", snapshot_age_s: null })))
			.toEqual({ kind: "unavailable", agent: "ProbeSeat", why: "the Board could not be read (the Board did not answer within 30 s); no last-good snapshot" });
	});

	test("GUARDHOLDSEEN1: the write-tool hold match compares holder names the same way", () => {
		expect(sameHolder("ProbeSeat", " probeseat ")).toBe(true);
		expect(sameHolder("ProbeSeat", "ProbeSeatTwo")).toBe(false);
	});
});


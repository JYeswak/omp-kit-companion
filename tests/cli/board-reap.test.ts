import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type * as BoardReapModule from "../../src/board-reap.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// BOARD_REAP_MODULE lets scripts/plant-parent.sh run these acceptance tests against the parent
// commit, where this new module is absent: the dynamic import fails the run as the planted negative.
const reap = (await import(process.env.BOARD_REAP_MODULE ?? "../../src/board-reap.ts")) as typeof BoardReapModule;

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-30T12:00:00.000Z");

interface FixtureTask {
	id: number;
	channel: string;
	text: string;
	state: string;
	labels: Record<string, string>;
	forValue: string | null;
	owner: string;
	by: string;
	cancelReason?: string;
}

interface CancelCall { id: string; reason: string; profile: string | undefined }

const stops: Array<() => void> = [];
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

function gitEnv(root: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	return {
		...env,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CEILING_DIRECTORIES: dirname(root),
		GIT_AUTHOR_NAME: "BoardReapFixture",
		GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "BoardReapFixture",
		GIT_COMMITTER_EMAIL: "fixture@example.invalid",
	};
}

function git(root: string, cwd: string, args: string[]): string {
	const result = runSync(["git", "-C", cwd, ...args], { deadline_s: fixtureDeadlineS(10), env: gitEnv(root), max_output_bytes: 64 * 1024 });
	const stdout = new TextDecoder().decode(result.stdout);
	const stderr = new TextDecoder().decode(result.stderr);
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${stderr || stdout}`);
	return stdout.trim();
}

function fixtureRepo(root: string, name: string): string {
	const repo = join(root, name);
	mkdirSync(repo, { recursive: true });
	git(root, repo, ["init", "-q"]);
	git(root, repo, ["config", "user.name", "BoardReapFixture"]);
	git(root, repo, ["config", "user.email", "fixture@example.invalid"]);
	return repo;
}

function commitFile(root: string, repo: string, name: string): string {
	writeFileSync(join(repo, name), `fixture ${name}\n`);
	git(root, repo, ["add", name]);
	git(root, repo, ["commit", "-q", "-m", `add ${name}`]);
	return git(root, repo, ["rev-parse", "HEAD"]);
}

function fakeBoard(tasks: FixtureTask[]) {
	const cancels: CancelCall[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req) {
			const url = new URL(req.url);
			const path = url.pathname.replace(/^\/api\/board/, "");
			if (req.method === "GET" && path === "/tasks") {
				const state = url.searchParams.get("state") ?? "open";
				const after = Number(url.searchParams.get("after") ?? 0);
				const limit = Number(url.searchParams.get("limit") ?? 100);
				const open = tasks.filter((task) => !["completed", "failed", "canceled", "cancelled"].includes(task.state));
				const wanted = state === "open" ? open : open.filter((task) => task.state === state);
				const page = wanted.filter((task) => task.id > after).slice(0, limit);
				return Response.json({
					tasks: page.map((task) => ({ message: {
						id: String(task.id), channel: task.channel, text: task.text, labels: task.labels,
						task: { state: task.state, for: task.forValue, owner: task.owner, by: task.by },
					} })),
					cursor: String(page.at(-1)?.id ?? after),
				});
			}
			const cancel = /^\/tasks\/(\d+)\/cancel$/.exec(path);
			if (req.method === "POST" && cancel) {
				const task = tasks.find((entry) => String(entry.id) === cancel[1]);
				if (!task) return Response.json({ error: { code: "message_not_found" } }, { status: 404 });
				if (["completed", "failed", "canceled", "cancelled"].includes(task.state))
					return Response.json({ error: { code: "task_finished" } }, { status: 409 });
				const body = await req.json() as { reason?: unknown };
				const reason = typeof body.reason === "string" ? body.reason : "";
				task.state = "canceled";
				task.cancelReason = reason;
				cancels.push({ id: cancel[1]!, reason, profile: req.headers.get("x-board-profile") ?? undefined });
				return Response.json({ task: { id: cancel[1], task: { state: "canceled", reason } } });
			}
			return Response.json({ error: { code: "not_found" } }, { status: 404 });
		},
	});
	stops.push(() => { server.stop(true); });
	return { url: `http://127.0.0.1:${server.port}/api/board`, cancels };
}

function setup() {
	const root = ownedTmp("board-reap").path;
	const repoA = fixtureRepo(root, "candidate-a");
	const repoB = fixtureRepo(root, "candidate-b");
	const presentSha = commitFile(root, repoA, "present.txt");
	// A second commit only in repoB proves the "any candidate repo" union.
	const otherSha = commitFile(root, repoB, "other.txt");
	return { root, repoA, repoB, presentSha, otherSha };
}

function baseOptions(root: string, boardUrl: string, overrides: Partial<BoardReapModule.ReapBoardOptions> = {}): BoardReapModule.ReapBoardOptions {
	return {
		boardUrl, token: "fixture-token", nowMs: NOW, windowHours: 24, dryRun: false,
		repos: [join(root, "candidate-a"), join(root, "candidate-b")],
		beadStatus: async () => "open",
		profileLastSeen: () => NOW,
		...overrides,
	};
}

test("BOARDREAP1 absent-candidate: a card citing a commit absent from every candidate repo is cancelled naming the object", async () => {
	const { root, repoA, repoB } = setup();
	const missing = "8116a4e8c6";
	const tasks: FixtureTask[] = [{
		id: 115346, channel: "work", text: `Please complete the review of candidate ${missing}; the checkout was reaped.`,
		state: "ready", labels: {}, forValue: "local:user:josh+lead", owner: "local:user:josh", by: "local:user:josh+lead",
	}];
	const board = fakeBoard(tasks);
	const result = await reap.reapBoard(baseOptions(root, board.url));
	expect(result.overall).toBe("OK");
	expect(result.reaped).toEqual(["115346"]);
	expect(result.decisions[0]?.test).toBe("absent-candidate");
	expect(result.decisions[0]?.reason).toContain(missing);
	expect(result.decisions[0]?.reason).toContain("not an object in any candidate repo");
	expect(board.cancels).toHaveLength(1);
	expect(board.cancels[0]?.reason).toContain(missing);
	expect(tasks[0]?.state).toBe("canceled");
	expect(await reap.candidateCommitPresence(missing, [repoA, repoB])).toEqual({ status: "absent", checked: [repoA, repoB] });
});

test("BOARDREAP1 dead-profile: a card whose assigned profile has no live session for the window is cancelled naming window and last-seen time", async () => {
	const { root } = setup();
	const lastSeen = Date.parse("2026-12-20T08:00:00.000Z");
	const tasks: FixtureTask[] = [{
		id: 200002, channel: "work", text: "Stale follow-up assigned weeks ago.",
		state: "ready", labels: {}, forValue: "local:user:josh+rosesquirrel-w1",
		owner: "local:user:josh", by: "local:user:josh+rosesquirrel-w1",
	}];
	const board = fakeBoard(tasks);
	const result = await reap.reapBoard(baseOptions(root, board.url, {
		windowHours: 24,
		profileLastSeen: (profile) => profile === "rosesquirrel-w1" ? lastSeen : NOW,
	}));
	expect(result.reaped).toEqual(["200002"]);
	expect(result.decisions[0]?.test).toBe("dead-profile");
	const reason = result.decisions[0]?.reason ?? "";
	expect(reason).toContain('assigned profile "rosesquirrel-w1"');
	expect(reason).toContain("24 h window");
	expect(reason).toContain("2026-12-20T08:00:00.000Z");
	expect(board.cancels).toHaveLength(1);
	expect(board.cancels[0]?.reason).toBe(reason);
	expect(tasks[0]?.state).toBe("canceled");
});

test("BOARDREAP1 keeps-live: an open-bead live-profile card is never reaped and a dry run reports the full would-reap set without cancelling anything", async () => {
	const { root, presentSha, otherSha } = setup();
	const tasks: FixtureTask[] = [
		{
			id: 300001, channel: "work", text: `REVIEW ompkit-keepalive: review candidate ${presentSha} against ${otherSha}.`,
			state: "ready", labels: { bead: "ompkit-keepalive", role: "reviewer" },
			forValue: "local:user:josh+liveprofile", owner: "local:user:josh", by: "local:user:josh+lead",
		},
		{
			id: 300002, channel: "work", text: "review candidate deadbeef1234",
			state: "ready", labels: { bead: "ompkit-open" }, forValue: "local:user:josh+liveprofile",
			owner: "local:user:josh", by: "local:user:josh+lead",
		},
		{
			id: 300003, channel: "work", text: "stale card for a gone profile",
			state: "ready", labels: { bead: "ompkit-open" }, forValue: "local:user:josh+deadprofile",
			owner: "local:user:josh", by: "local:user:josh+lead",
		},
	];
	const board = fakeBoard(tasks);
	const lastSeen: Record<string, number> = {
		liveprofile: NOW - 2 * HOUR_MS,
		deadprofile: NOW - 72 * HOUR_MS,
	};
	const deps = {
		beadStatus: async (bead: string) => bead === "ompkit-keepalive" || bead === "ompkit-open" ? "open" : null,
		profileLastSeen: (profile: string) => lastSeen[profile] ?? null,
	};
	const dry = await reap.reapBoard(baseOptions(root, board.url, { ...deps, dryRun: true }));
	expect(dry.overall).toBe("DRY_RUN");
	expect([...dry.would_reap].sort()).toEqual(["300002", "300003"]);
	expect(dry.reaped).toEqual([]);
	expect(dry.kept.map((entry) => entry.id)).toContain("300001");
	expect(board.cancels).toEqual([]);
	expect(tasks.map((task) => task.state)).toEqual(["ready", "ready", "ready"]);
	const control = dry.decisions.find((entry) => entry.id === "300001");
	expect(control?.action).toBe("keep");
	expect(control?.test).toBeNull();

	const applied = await reap.reapBoard(baseOptions(root, board.url, { ...deps, dryRun: false }));
	expect(applied.overall).toBe("OK");
	expect([...applied.reaped].sort()).toEqual(["300002", "300003"]);
	expect(applied.kept.map((entry) => entry.id)).toEqual(["300001"]);
	expect(board.cancels.map((call) => call.id).sort()).toEqual(["300002", "300003"]);
	expect(tasks[0]?.state).toBe("ready");
	expect(tasks[1]?.state).toBe("canceled");
	expect(tasks[2]?.state).toBe("canceled");
});

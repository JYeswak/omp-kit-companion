/**
 * SUBAGENTIDENT1 (ompkit-xnnsj): an OMP task subagent inherits its parent seat's AGENT_NAME, so an unmarked
 * `release --all` released the chief seat's holds. A subagent-marked caller acts as `<seat>/<task>`: its own
 * holds release, the parent seat's holds remain, and only the parent itself can release the parent's holds.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runReservation, subagentActor } from "../../src/board-reservations-cli.ts";
import type { BoardReservations } from "../../src/fleet-guard/board-reservations.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { fakeBoard, type FakeBoard } from "./lib/fake-board.ts";

const CLI = resolve(import.meta.dir, "../../src/cli.ts");
const scratch = ownedTmp("release-subagent-identity");
const root = scratch.path;
const repo = join(root, "repo");
const baseEnv = { PATH: process.env.PATH ?? "", HOME: root, GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_GLOBAL: "/dev/null" };
const boards: FakeBoard[] = [];

afterAll(() => { for (const board of boards) board.stop(); scratch.cleanup(); });
beforeAll(async () => {
	mkdirSync(repo, { recursive: true });
	mkdirSync(join(root, "xdg/board/local"), { recursive: true });
	writeFileSync(join(root, "xdg/board/local/t.json"), JSON.stringify({ token: "fixture-only" }));
	const init = await runFixtureAsync(["git", "init", "-q"], { cwd: repo, env: baseEnv, floor_s: 30 });
	expect(init.rc).toBe(0);
});

function board(): FakeBoard {
	const made = fakeBoard();
	boards.push(made);
	return made;
}

function env(seat: string, boardUrl: string, extra: Record<string, string> = {}): Record<string, string> {
	return { ...baseEnv, AGENT_NAME: seat, BOARD_URL: boardUrl, XDG_CONFIG_HOME: join(root, "xdg"),
		FLEET_BOARD_RES_STATE: join(root, "state", seat), ...extra };
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function cli(seat: string, boardUrl: string, args: string[], extra: Record<string, string> = {}) {
	const result = await runFixtureAsync(["bun", CLI, ...args, "--project", repo, "--json"], { cwd: repo, env: env(seat, boardUrl, extra), floor_s: 30 });
	return { rc: result.rc, body: JSON.parse(text(result.stdout)) as { data: Record<string, any>; errors?: Array<{ code: string; message: string }> } };
}

function holdsListed(body: { data: Record<string, any> }): Array<[string, string]> {
	return body.data.holds.map((hold: { path: string; holder: string }) => [hold.path, hold.holder]).sort();
}

/** A task session file as omp writes it: the parent's artifacts directory holds `<task>.jsonl`. */
function taskSession(task: string): string {
	const sessions = join(root, "sessions");
	mkdirSync(sessions, { recursive: true });
	const parentFile = join(sessions, "2026-12-29T00-00-00-000Z_parent.jsonl");
	const artifacts = parentFile.slice(0, -".jsonl".length);
	mkdirSync(artifacts, { recursive: true });
	const childFile = join(artifacts, `${task}.jsonl`);
	const timestamp = "2026-12-29T00:00:00.000Z";
	writeFileSync(parentFile, JSON.stringify({ type: "session", version: 3, id: "parent-session", timestamp, cwd: repo }) + "\n");
	writeFileSync(childFile, JSON.stringify({ type: "session", version: 3, id: `child-${task}`, timestamp, cwd: repo, parentSession: parentFile }) + "\n");
	return childFile;
}

test("SUBAGENTIDENT1 control: a subagent-marked caller releases only its own hold; the parent seat's holds remain", async () => {
	const boardUrl = board().url;
	expect((await cli("SeatA", boardUrl, ["reserve", "src/parent.ts", "--reason", "bead-parent"])).rc).toBe(0);
	const subagentEnv = { PI_SUBAGENT: "Reviewer" };
	const own = await cli("SeatA", boardUrl, ["reserve", "src/child.ts", "--reason", "bead-child"], subagentEnv);
	expect(own.rc).toBe(0);
	expect(own.body.data.granted.map((hold: { holder: string }) => hold.holder)).toEqual(["SeatA/Reviewer"]);
	expect(holdsListed((await cli("SeatB", boardUrl, ["reservations"])).body)).toEqual([
		["src/child.ts", "SeatA/Reviewer"], ["src/parent.ts", "SeatA"],
	]);
	const released = await cli("SeatA", boardUrl, ["release", "--all"], subagentEnv);
	expect(released.rc).toBe(0);
	expect(released.body.data.released).toBe(1);
	expect(holdsListed((await cli("SeatB", boardUrl, ["reservations"])).body)).toEqual([["src/parent.ts", "SeatA"]]);
	const parentRelease = await cli("SeatA", boardUrl, ["release", "--all"]);
	expect(parentRelease.rc).toBe(0);
	expect(parentRelease.body.data.released).toBe(1);
	expect(holdsListed((await cli("SeatB", boardUrl, ["reservations"])).body)).toEqual([]);
}, fixtureDeadlineS(120) * 1_000);

test("SUBAGENTIDENT1 control: a task-session PI_SESSION_FILE lineage marks the subagent and scopes its release", async () => {
	const boardUrl = board().url;
	expect((await cli("SeatA", boardUrl, ["reserve", "src/parent.ts", "--reason", "bead-parent"])).rc).toBe(0);
	const session = taskSession("Round6Sonnet");
	const subagentEnv = { PI_SESSION_FILE: session, PI_SESSION_ID: "child-Round6Sonnet" };
	const own = await cli("SeatA", boardUrl, ["reserve", "src/child.ts", "--reason", "bead-child"], subagentEnv);
	expect(own.rc).toBe(0);
	expect(own.body.data.granted.map((hold: { holder: string }) => hold.holder)).toEqual(["SeatA/Round6Sonnet"]);
	const released = await cli("SeatA", boardUrl, ["release", "--all"], subagentEnv);
	expect([released.rc, released.body.data.released]).toEqual([0, 1]);
	expect(holdsListed((await cli("SeatB", boardUrl, ["reservations"])).body)).toEqual([["src/parent.ts", "SeatA"]]);
	expect((await cli("SeatA", boardUrl, ["release", "--all"])).rc).toBe(0);
}, fixtureDeadlineS(120) * 1_000);

test("SUBAGENTIDENT1 planted: a subagent with no holds cannot release the parent seat's hold, and an explicit parent --holder is refused", async () => {
	const boardUrl = board().url;
	expect((await cli("SeatA", boardUrl, ["reserve", "src/parent.ts", "--reason", "bead-parent"])).rc).toBe(0);
	const subagentEnv = { PI_SUBAGENT: "Reviewer" };
	const released = await cli("SeatA", boardUrl, ["release", "--all"], subagentEnv);
	expect([released.rc, released.body.data.released]).toEqual([0, 0]);
	expect(holdsListed((await cli("SeatB", boardUrl, ["reservations"])).body)).toEqual([["src/parent.ts", "SeatA"]]);
	const refusal = await runReservation({ verb: "release", holder: "SeatA", globs: [], project: repo,
		env: { ...env("SeatA", boardUrl), PI_SUBAGENT: "Reviewer" } }, {} as BoardReservations);
	expect([refusal.code, refusal.error?.code]).toEqual([1, "SUBAGENT_HOLDER_REFUSED"]);
	expect(holdsListed((await cli("SeatB", boardUrl, ["reservations"])).body)).toEqual([["src/parent.ts", "SeatA"]]);
	expect((await cli("SeatA", boardUrl, ["release", "--all"])).rc).toBe(0);
}, fixtureDeadlineS(120) * 1_000);

test("SUBAGENTIDENT1 detection: the seat itself is unmarked; PI_SUBAGENT and lineage each name <parent>/<task>", () => {
	expect(subagentActor({ AGENT_NAME: "SeatA" })).toBeNull();
	expect(subagentActor({ AGENT_NAME: "SeatA", PI_SUBAGENT: "Reviewer" })).toEqual({ parent: "SeatA", task: "Reviewer", holder: "SeatA/Reviewer" });
	expect(subagentActor({ AGENT_NAME: "SeatA", PI_SUBAGENT: "0" })).toBeNull();
	expect(subagentActor({ AGENT_NAME: "SeatA", PI_SESSION_FILE: taskSession("LineageWorker") })).toEqual({ parent: "SeatA", task: "LineageWorker", holder: "SeatA/LineageWorker" });
	// A parent seat's own timestamped session file (even a branch that records its parent file) is not a task subagent.
	const branch = join(root, "sessions", "2026-12-29T00-00-00-000Z_branch.jsonl");
	const parentFile = join(root, "sessions", "2026-12-29T00-00-00-000Z_parent.jsonl");
	writeFileSync(branch, JSON.stringify({ type: "session", version: 3, id: "branch-session", timestamp: "2026-12-29T00:00:00.000Z", cwd: repo, parentSession: parentFile }) + "\n");
	expect(subagentActor({ AGENT_NAME: "SeatA", PI_SESSION_FILE: branch })).toBeNull();
});

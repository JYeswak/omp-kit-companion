/**
 * RESLEASE1 (ompkit-i3s6g): a reservation expires and its run end releases it; stale holds are visible.
 *
 * The three acceptance boxes, each as a control plus the case that a guard-free build would pass:
 *   [a] a hold past its `until` cannot block another holder (the row is still claimed natively, as a real
 *       Board keeps it until its own sweep, so only the kit's lease filter can admit the second reserve);
 *   [b] a hold taken by a process that exits is released, while the same listing keeps a live owner's hold;
 *   [c] `--stale MINUTES` lists a hold older than the limit with owner, path and age, and a limit above its
 *       age drops it.
 * Pointed at the parent commit's sources, [a], [b] and [c] fail: nothing enforced the lease, the owner or an
 * age census.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { boardChannel, boardChannelFileKey } from "../../src/fleet-guard/board-reservations.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fakeBoard, type FakeBoard } from "./lib/fake-board.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const CLI = resolve(import.meta.dir, "../../src/cli.ts");
const root = ownedTmp("reslease1").path;
const repo = join(root, "repo");
const baseEnv = { PATH: process.env.PATH ?? "", HOME: root, GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_GLOBAL: "/dev/null" };
const boards: FakeBoard[] = [];
afterAll(() => { for (const board of boards) board.stop(); });

function board(seedDir?: string): FakeBoard {
	const made = fakeBoard(seedDir);
	boards.push(made);
	return made;
}

function env(seat: string, boardUrl: string, extra: Record<string, string> = {}): Record<string, string> {
	return { ...baseEnv, AGENT_NAME: seat, BOARD_URL: boardUrl, XDG_CONFIG_HOME: join(root, "xdg"),
		FLEET_BOARD_RES_STATE: join(root, "state", seat), ...extra };
}

const cli = (seat: string, boardUrl: string, args: string[]) =>
	runFixtureAsync(["bun", CLI, ...args, "--project", repo, "--json"], { cwd: repo, env: env(seat, boardUrl), floor_s: 30 });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const answer = async (seat: string, boardUrl: string, args: string[]) => {
	const result = await cli(seat, boardUrl, args);
	return { rc: result.rc, body: JSON.parse(text(result.stdout)) as { data: Record<string, any>; errors?: Array<{ code: string }> } };
};

function seed(name: string, holds: unknown[]): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	// The channel the kit derives for this checkout: realpath, because macOS resolves the owned tmp root.
	writeFileSync(join(dir, boardChannelFileKey(boardChannel(realpathSync(repo))) + ".json"), JSON.stringify(holds));
	return dir;
}

beforeAll(async () => {
	mkdirSync(repo, { recursive: true });
	mkdirSync(join(root, "xdg/board/local"), { recursive: true });
	writeFileSync(join(root, "xdg/board/local/t.json"), JSON.stringify({ token: "t" }));
	const init = await runFixtureAsync(["git", "init", "-q"], { cwd: repo, env: baseEnv, floor_s: 30 });
	expect(init.rc).toBe(0);
});

test("RESLEASE1 [a] control: a reservation past its until cannot block another holder", async () => {
	const lapsed = seed("seed-a", [{ id: 501, path: "src/mod/a.ts", holder: "SeatA", exclusive: true, until: Date.now() - 1_000 }]);
	const fake = board(lapsed);
	fake.setExpire(false); // the row is still claimed natively; only the kit's lease filter can drop it
	const boardUrl = fake.url;
	const listed = await answer("SeatB", boardUrl, ["reservations"]);
	expect(listed.body.data.holds).toEqual([]);
	const reserved = await answer("SeatB", boardUrl, ["reserve", "src/mod/a.ts", "--reason", "ompkit-i3s6g"]);
	expect([reserved.rc, reserved.body.data.granted.map((hold: { path: string }) => hold.path)]).toEqual([0, ["src/mod/a.ts"]]);
	// the granted hold carries its grant time and the process that took it
	expect(Number(reserved.body.data.granted[0].granted_ms)).toBeGreaterThan(0);
	expect(reserved.body.data.granted[0].owner.pid).toBe(process.pid);
}, fixtureDeadlineS(120) * 1_000);

test("RESLEASE1 [b] planted: a hold whose owning process exits is released, a live owner keeps its hold", async () => {
	const boardUrl = board().url;
	const live = await answer("SeatLive", boardUrl, ["reserve", "src/live.ts", "--reason", "ompkit-i3s6g"]);
	expect(live.rc).toBe(0);

	// A child reserves and then exits: its shell is the process that ran omp-kit, so it owns the hold.
	const pidFile = join(root, "child.pid");
	const wrapper = join(root, "reserve-then-exit.sh");
	writeFileSync(wrapper, ["#!/bin/sh", `echo $$ > ${pidFile}`,
		`${process.execPath} ${CLI} reserve src/ended.ts --reason ompkit-i3s6g --project ${repo} --json`, "exit 0"].join("\n") + "\n");
	const child = await runFixtureAsync(["sh", wrapper], { cwd: repo, env: env("SeatEnded", boardUrl), floor_s: 30 });
	expect(child.rc).toBe(0);
	expect(text(child.stdout)).toContain('"granted"');
	const childPid = Number(readFileSync(pidFile, "utf8").trim());
	expect(Number.isSafeInteger(childPid)).toBe(true);

	const listed = (await answer("SeatB", boardUrl, ["reservations"])).body.data;
	expect(listed.holds.map((hold: { path: string }) => hold.path)).toEqual(["src/live.ts"]);
	expect(listed.holds[0].owner.pid).toBe(process.pid);
	expect(listed.ended.map((row: { path: string; holder: string; owner_pid: number; reason: string }) => [row.path, row.holder, row.owner_pid, row.reason]))
		.toEqual([["src/ended.ts", "SeatEnded", childPid, "owner process ended"]]);
	// the released path no longer blocks a rival's reserve
	expect((await answer("SeatB", boardUrl, ["reserve", "src/ended.ts", "--reason", "ompkit-i3s6g"])).rc).toBe(0);
}, fixtureDeadlineS(180) * 1_000);

test("RESLEASE1 [c] control: --stale lists a hold older than N minutes with owner, path and age", async () => {
	const old = Date.now() - 47 * 60_000;
	const fresh = Date.now() - 5 * 60_000;
	const seeded = seed("seed-c", [
		{ id: 601, path: "src/old.ts", holder: "SeatOld", exclusive: true, until: Date.now() + 600_000, labels: { granted_ms: String(old) } },
		{ id: 602, path: "src/fresh.ts", holder: "SeatFresh", exclusive: true, until: Date.now() + 600_000, labels: { granted_ms: String(fresh) } },
	]);
	const boardUrl = board(seeded).url;
	const census = (await answer("SeatB", boardUrl, ["reservations", "--stale", "30"])).body.data;
	expect(census.holds.map((hold: { path: string }) => hold.path).sort()).toEqual(["src/fresh.ts", "src/old.ts"]);
	expect(census.stale_limit_minutes).toBe(30);
	expect(census.stale.map((row: { owner: string; path: string }) => [row.owner, row.path])).toEqual([["SeatOld", "src/old.ts"]]);
	expect(census.stale[0].age_minutes).toBeGreaterThanOrEqual(47);
	expect(census.stale[0].age_minutes).toBeLessThan(48);
	// the age filter is what admits the row: a limit above its age drops it, and no flag prints no census
	expect((await answer("SeatB", boardUrl, ["reservations", "--stale", "120"])).body.data.stale).toEqual([]);
	expect((await answer("SeatB", boardUrl, ["reservations"])).body.data.stale).toBeUndefined();
	// a limit that is not a whole number of minutes is refused, not silently ignored
	const refused = await answer("SeatB", boardUrl, ["reservations", "--stale", "12.5"]);
	expect([refused.rc, refused.body.errors?.[0]?.code]).toEqual([1, "STALE_LIMIT_INVALID"]);
}, fixtureDeadlineS(120) * 1_000);

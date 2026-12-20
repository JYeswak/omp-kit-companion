import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import kitGoalState from "../../extensions/kit-goal-state.ts";
import kitSeat, { seatRecordPath, type KitSeatApi, type KitSeatContext, type KitSeatDeps } from "../../extensions/kit-seat.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

test("goal transitions reach the seat record without creating a second record", async () => {
	const owned = ownedTmp("goal-state-retire");
	try {
		const home = realpathSync(owned.path);
		const repo = join(home, "repo");
		const policyDir = join(repo, ".omp");
		mkdirSync(policyDir, { recursive: true });
		const git = runFixture(["git", "init", "--quiet"], { cwd: repo, env: { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: home } });
		expect(git.rc).toBe(0);
		writeFileSync(join(policyDir, "fleet.json"), '{"enabled":true}');
		const sessionFile = join(home, "session.jsonl");
		writeFileSync(sessionFile, "");
		const ctx: KitSeatContext = {
			cwd: repo,
			mode: "tui",
			agent: { kind: "main" },
			sessionManager: { getSessionId: () => "fixture-session", getSessionFile: () => sessionFile },
		};
		const handlers = new Map<string, Parameters<KitSeatApi["on"]>[1][]>();
		const api: KitSeatApi = {
			on(event, handler) {
				const list = handlers.get(event);
				if (list === undefined) handlers.set(event, [handler]);
				else list.push(handler);
			},
		};
		const emit = async (event: string, payload?: unknown) => {
			for (const handler of handlers.get(event) ?? []) await handler(payload as never, ctx);
		};
		const state = join(home, ".local", "state", "omp-kit");
		const pane = "424242";
		const deps = { home, env: { TERN_PANE: pane } };
		const extensions: ((pi: KitSeatApi, deps: KitSeatDeps) => unknown)[] = [kitGoalState, kitSeat];
		for (const extension of extensions) await extension(api, deps);
		await emit("session_start");

		const record = seatRecordPath(join(state, "seat"), sessionFile, pane);
		const sidecarDir = join(state, "goal-state");
		for (const event of [
			{ goal: { id: "g1", status: "paused", updatedAt: 1_000 }, state: { enabled: false } },
			{ goal: { id: "g1", status: "active", updatedAt: 2_000 }, state: { enabled: true } },
			{ goal: null, state: null },
		]) {
			await emit("goal_updated", event);
			expect(JSON.parse(readFileSync(record, "utf8"))).toMatchObject({
				pane_id: pane,
				session_file: sessionFile,
				goal: event,
			});
			expect(existsSync(sidecarDir)).toBe(false);
		}
		await emit("session_shutdown");
		expect(existsSync(record)).toBe(false);
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS() * 1_000);

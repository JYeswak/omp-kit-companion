import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "../tests/cli/fixture-process.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import kitGoalState from "./kit-goal-state.ts";
import type { KitSeatApi, KitSeatContext, KitSeatDeps } from "./kit-seat.ts";

test("retiring the sidecar leaves existing legacy state untouched on goal update and shutdown", async () => {
	const owned = ownedTmp("kit-goal-state");
	try {
		const home = realpathSync(owned.path);
		const repo = join(home, "repo");
		const policy = join(repo, ".omp");
		mkdirSync(policy, { recursive: true });
		const git = runFixture(["git", "init", "--quiet"], { cwd: repo, env: { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: home } });
		expect(git.rc).toBe(0);
		writeFileSync(join(policy, "fleet.json"), '{"enabled":true}');

		const sessionFile = join(home, "session.jsonl");
		writeFileSync(sessionFile, "");
		const legacyDir = join(home, ".local", "state", "omp-kit", "goal-state");
		const legacyKey = createHash("sha1").update(sessionFile).digest("hex").slice(0, 16);
		const legacyPath = join(legacyDir, `${legacyKey}.json`);
		const legacy = JSON.stringify({
			schema: 1, session_file: sessionFile, session_id: "fixture-session", block: "424242",
			pid: 4242, mode: "goal_paused", goal_id: "g1", status: "paused", updated_at: 1_000, written_at: 1_001,
		});
		mkdirSync(legacyDir, { recursive: true });
		writeFileSync(legacyPath, legacy);

		const ctx: KitSeatContext = {
			cwd: repo,
			mode: "tui",
			sessionManager: { getSessionId: () => "fixture-session", getSessionFile: () => sessionFile },
		};
		const handlers = new Map<string, Parameters<KitSeatApi["on"]>[1]>();
		const load: (pi: KitSeatApi, deps: KitSeatDeps) => unknown = kitGoalState;
		await load({ on: (event, handler) => handlers.set(event, handler) }, { home, env: { TERN_PANE: "424242" } });

		await handlers.get("goal_updated")?.({
			goal: { id: "g1", status: "active", updatedAt: 2_000 }, state: { enabled: true },
		} as never, ctx);
		expect(readFileSync(legacyPath, "utf8")).toBe(legacy);
		await handlers.get("session_shutdown")?.(undefined as never, ctx);
		expect(readFileSync(legacyPath, "utf8")).toBe(legacy);
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS() * 1_000);

import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { ROOT, assistantEntry, cli, decoder, dispatchedPayloads, fixture, type Fixture } from "./project-add.helpers.ts";

afterAll(cleanupAllOwnedTmp);

function parkTest(name: string, check: (f: Fixture) => Promise<void>) {
	// Each journey gets its own HOME, terminal state, journal and loopback server.
	test.concurrent(name, async () => {
		const f = await fixture();
		try {
			// PROJECTADD1 separately exercises writing these stores from project add.
			writeFileSync(f.fleetWatchPath, JSON.stringify({ sessions: [{
				session: "skillgrowth", repo: f.repo, coordinatorSession: "skillgrowth",
				coordinatorPane: `tern:${f.directorBlock}`, workerPanes: [`tern:${f.workerBlock}`], mission: "skillgrowth:104",
			}] }));
			writeFileSync(f.sessionFile(f.directorBlock),
				JSON.stringify({ type: "session", version: 3, id: `s1-${f.directorBlock}`, cwd: f.repo }) + "\n"
				+ assistantEntry("m1", null)
				+ JSON.stringify({ type: "mode_change", id: "g1", parentId: "m1", mode: "goal", data: {
					goal: { id: "goal-1", objective: "Grow the skill library", status: "active" },
				} }) + "\n");
			delete f.env.PROJECTGOAL_NO_PARK;
			await check(f);
		} finally {
			f.killDecoys();
			f.mail.server.stop(true);
		}
	}, fixtureDeadlineS(300) * 1000);
}

parkTest("GOALSENDLAND1-native: replacing an active goal dispatches one /goal set and never /goal drop", async (f) => {
	const before = dispatchedPayloads(f);
	const changed = await cli(f, ["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--apply", "--yes", "--json"]);
	expect(changed.code, changed.out + changed.err).toBe(0);
	const done = JSON.parse(changed.out).data;
	expect(done.previous_goal).toBe("Grow the skill library");
	expect(typeof done.goal_id).toBe("string");
	expect(dispatchedPayloads(f).slice(before.length)).toEqual(["/goal set Own skillgrowth: land the queue"]);
	expect(dispatchedPayloads(f).filter((payload) => payload === "/goal drop")).toEqual([]);
});

parkTest("GOALPARK1 pause: interrupt then /goal pause parks the goal, proven by goal_paused", async (f) => {
	const before = dispatchedPayloads(f);
	const planned = await cli(f, ["project", "goal", "skillgrowth", "--pause", "--plan", "--json"]);
	expect(planned.code, planned.out + planned.err).toBe(0);
	const plan = JSON.parse(planned.out).data;
	expect(plan.action).toBe("PLAN");
	expect(plan.current_goal).toBe("Grow the skill library");
	expect(plan.new_goal).toBe(null);
	expect(plan.deliveries).toEqual([{ seat: `tern:${f.directorBlock}`, kind: "goal-pause" }]);
	expect(dispatchedPayloads(f)).toEqual(before);
	const changed = await cli(f, ["project", "goal", "skillgrowth", "--pause", "--apply", "--yes", "--json"]);
	expect(changed.code, changed.out + changed.err).toBe(0);
	const done = JSON.parse(changed.out).data;
	expect(done.action).toBe("PAUSED");
	expect(done.previous_goal).toBe("Grow the skill library");
	expect(typeof done.goal_id).toBe("string");
	expect("dropped" in done).toBe(false);
	expect(dispatchedPayloads(f).slice(before.length)).toEqual(["interrupt", "/goal pause"]);
	expect(dispatchedPayloads(f).filter((payload) => payload === "/goal drop")).toEqual([]);
	expect(readFileSync(f.sessionFile(f.directorBlock), "utf8")).toContain('"mode":"goal_paused"');
	const replan = await cli(f, ["project", "goal", "skillgrowth", "--pause", "--plan", "--json"]);
	expect(replan.code, replan.out + replan.err).toBe(0);
	expect(JSON.parse(replan.out).data.current_goal).toBe(null);
});

parkTest("GOALPARK1 drop: interrupt then a goal-tool ask drops the goal, never /goal drop text", async (f) => {
	const before = dispatchedPayloads(f);
	const planned = await cli(f, ["project", "goal", "skillgrowth", "--drop", "--plan", "--json"]);
	expect(planned.code, planned.out + planned.err).toBe(0);
	const plan = JSON.parse(planned.out).data;
	expect(plan.action).toBe("PLAN");
	expect(plan.current_goal).toBe("Grow the skill library");
	expect(plan.new_goal).toBe(null);
	expect(plan.deliveries).toEqual([{ seat: `tern:${f.directorBlock}`, kind: "goal-drop" }]);
	expect(dispatchedPayloads(f)).toEqual(before);
	const changed = await cli(f, ["project", "goal", "skillgrowth", "--drop", "--apply", "--yes", "--json"]);
	expect(changed.code, changed.out + changed.err).toBe(0);
	const done = JSON.parse(changed.out).data;
	expect(done.action).toBe("DROPPED");
	expect(done.previous_goal).toBe("Grow the skill library");
	expect(typeof done.goal_id).toBe("string");
	const fresh = dispatchedPayloads(f).slice(before.length);
	expect(fresh.length).toBe(2);
	expect(fresh[0]).toBe("interrupt");
	expect(fresh[1]).toContain("op=drop");
	expect(fresh.filter((payload) => payload === "/goal drop")).toEqual([]);
	expect(fresh.filter((payload) => payload.includes("/goal drop"))).toEqual([]);
	expect(readFileSync(f.sessionFile(f.directorBlock), "utf8")).toContain('"status":"dropped"');
	const replan = await cli(f, ["project", "goal", "skillgrowth", "--drop", "--plan", "--json"]);
	expect(replan.code, replan.out + replan.err).toBe(0);
	expect(JSON.parse(replan.out).data.current_goal).toBe(null);
});

parkTest("GOALPARK1 unproven: a seat whose journal never changes reports PROJECT_GOAL_UNPROVEN", async (f) => {
	const before = dispatchedPayloads(f);
	f.env.PROJECTGOAL_NO_PARK = "1";
	const journal = f.sessionFile(f.directorBlock);
	const beforeJournal = readFileSync(journal);
	// Exercise the real CLI and all 400 confirmation polls against an
	// unchanged journal. Only the inter-poll wall clock is virtual.
	const source = JSON.stringify(join(ROOT, "src/project-add.ts"));
	const entry = `
import { mock } from "bun:test";
import * as api from ${source};
const apply = api.applyProjectGoal;
mock.module(${source}, () => ({
	...api,
	applyProjectGoal: (input) => apply({ ...input, deps: { ...input.deps, wait: async () => {} } }),
}));
// Evaluate the entry point only after the isolated child has bound the test clock.
const { runCli } = await import(${JSON.stringify(join(ROOT, "src/cli.ts"))});
process.exitCode = await runCli(["project", "goal", "skillgrowth", "--pause", "--apply", "--yes", "--json"]);
`;
	const changed = await run([process.execPath, "-e", entry], {
		cwd: ROOT, env: f.env, deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20,
	});
	expect(changed.rc, decoder.decode(changed.stdout) + decoder.decode(changed.stderr)).toBe(1);
	const errors = JSON.parse(decoder.decode(changed.stdout)).errors;
	expect(errors[0].code).toBe("PROJECT_GOAL_UNPROVEN");
	expect(errors[0].message).toContain("pause unproven");
	expect(dispatchedPayloads(f).slice(before.length)).toEqual(["interrupt", "/goal pause"]);
	expect(readFileSync(journal, "utf8")).not.toContain('"mode":"goal_paused"');
	expect(readFileSync(journal)).toEqual(beforeJournal);
});

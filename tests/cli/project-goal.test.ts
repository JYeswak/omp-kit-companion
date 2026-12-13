import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { ROOT, assistantEntry, cli, decoder, dispatchedPayloads, fixture, type Fixture } from "./project-add.helpers.ts";

afterAll(cleanupAllOwnedTmp);

function goalTest(name: string, check: (f: Fixture) => Promise<void>) {
	// PROJECTADD1 separately covers store registration; each journey owns its HOME,
	// journal and loopback server so these real CLI cases can run concurrently.
	test.concurrent(name, async () => {
		const f = await fixture();
		try {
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
			writeFileSync(f.sessionFile(f.workerBlock),
				JSON.stringify({ type: "session", version: 3, id: `s1-${f.workerBlock}`, cwd: f.repo }) + "\n"
				+ assistantEntry("wm1", null));
			delete f.env.PROJECTGOAL_NO_SET;
			delete f.env.PROJECTGOAL_NO_PARK;
			await check(f);
		} finally {
			f.killDecoys();
			f.mail.server.stop(true);
		}
	}, fixtureDeadlineS(300) * 1000);
}

goalTest("PROJECTGOAL1 replace: a single native /goal set replaces the active goal, previous text reported, status shows the new goal", async (f) => {
	const journalBefore = readFileSync(f.sessionFile(f.directorBlock), "utf8");
	// Plan is the default and changes nothing.
	const planned = await cli(f, ["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--plan", "--json"]);
	expect(planned.code, planned.out + planned.err).toBe(0);
	const plan = JSON.parse(planned.out).data;
	expect(plan.action).toBe("PLAN");
	expect(plan.seat).toBe(`tern:${f.directorBlock}`);
	expect(plan.current_goal).toBe("Grow the skill library");
	expect(plan.new_goal).toBe("Own skillgrowth: land the queue");
	expect(plan.deliveries).toEqual([{ seat: `tern:${f.directorBlock}`, kind: "goal-set" }]);
	expect(readFileSync(f.sessionFile(f.directorBlock), "utf8")).toBe(journalBefore);
	// Apply replaces the old goal with one native set, proven from the journal.
	const changed = await cli(f, ["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--apply", "--yes", "--json"]);
	expect(changed.code, changed.out + changed.err).toBe(0);
	const done = JSON.parse(changed.out).data;
	expect(done.action).toBe("APPLIED");
	expect(done.seat).toBe(`tern:${f.directorBlock}`);
	expect(done.previous_goal).toBe("Grow the skill library");
	expect(typeof done.goal_id).toBe("string");
	expect("dropped" in done).toBe(false);
	const journal = readFileSync(f.sessionFile(f.directorBlock), "utf8");
	expect(journal).not.toContain('"status":"dropped"');
	expect(journal).toContain('"objective":"Own skillgrowth: land the queue"');
	// Status reads the new active goal from the journal.
	const status = await cli(f, ["project", "status", "skillgrowth", "--json"]);
	expect(status.code, status.out + status.err).toBe(0);
	expect(JSON.parse(status.out).data.seats[0].activeGoal).toBe("Own skillgrowth: land the queue");
});

goalTest("PROJECTGOAL1 set on a goal-less seat sends a single set", async (f) => {
	// A restarted seat whose journal carries no active goal.
	const lines = readFileSync(f.sessionFile(f.directorBlock), "utf8").split("\n");
	writeFileSync(f.sessionFile(f.directorBlock), lines.slice(0, 2).join("\n") + "\n");
	const planned = await cli(f, ["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--plan", "--json"]);
	expect(planned.code, planned.out + planned.err).toBe(0);
	expect(JSON.parse(planned.out).data.current_goal).toBe(null);
	expect(JSON.parse(planned.out).data.deliveries).toEqual([{ seat: `tern:${f.directorBlock}`, kind: "goal-set" }]);
	const changed = await cli(f, ["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--apply", "--yes", "--json"]);
	expect(changed.code, changed.out + changed.err).toBe(0);
	const done = JSON.parse(changed.out).data;
	expect(done.action).toBe("APPLIED");
	expect(done.previous_goal).toBe(null);
	expect("dropped" in done).toBe(false);
	expect(typeof done.goal_id).toBe("string");
	expect(readFileSync(f.sessionFile(f.directorBlock), "utf8")).not.toContain('"status":"dropped"');
});

goalTest("PROJECTGOAL1 a paused seat resumes, then sets the new goal", async (f) => {
	const path = f.sessionFile(f.directorBlock);
	const before = readFileSync(path, "utf8");
	const tip = JSON.parse(before.split("\n").filter((line) => line.trim() !== "").pop()!);
	writeFileSync(path, before + JSON.stringify({ type: "mode_change", id: "gp1", parentId: tip.id, mode: "goal_paused" }) + "\n");
	const planned = await cli(f, ["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--plan", "--json"]);
	expect(planned.code, planned.out + planned.err).toBe(0);
	expect(JSON.parse(planned.out).data.current_goal).toBe(null);
	expect(JSON.parse(planned.out).data.deliveries).toEqual([
		{ seat: `tern:${f.directorBlock}`, kind: "goal-resume" },
		{ seat: `tern:${f.directorBlock}`, kind: "goal-set" },
	]);
	const changed = await cli(f, ["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--apply", "--yes", "--json"]);
	expect(changed.code, changed.out + changed.err).toBe(0);
	const done = JSON.parse(changed.out).data;
	expect(done.action).toBe("APPLIED");
	expect(done.previous_goal).toBe(null);
	expect(typeof done.goal_id).toBe("string");
	expect("dropped" in done).toBe(false);
	const journal = readFileSync(path, "utf8");
	expect(journal).not.toContain('"status":"dropped"');
	expect(journal).toContain('"objective":"Own skillgrowth: land the queue"');
	expect(dispatchedPayloads(f).slice(-2)).toEqual(["/goal resume", "/goal set Own skillgrowth: land the queue"]);
	// Status reads the resumed-then-replaced goal from the journal.
	const status = await cli(f, ["project", "status", "skillgrowth", "--json"]);
	expect(status.code, status.out + status.err).toBe(0);
	expect(JSON.parse(status.out).data.seats[0].activeGoal).toBe("Own skillgrowth: land the queue");
});

goalTest("PROJECTGOAL1 goal text refusals: empty, over cap, and a line starting with /", async (f) => {
	const journal = f.sessionFile(f.directorBlock);
	const before = readFileSync(journal, "utf8");
	const nul = join(f.dir, "nul-goal.txt");
	writeFileSync(nul, "Own skillgrowth: " + String.fromCharCode(0) + "land the queue");
	const big = join(f.dir, "big-goal.txt");
	writeFileSync(big, "x".repeat(16 * 1024 + 1));

	const vectors = [
		["blank", "skillgrowth", "--set", "   "],
		["LF slash", "skillgrowth", "--set", "Legit line\n/goal drop"],
		["CR slash", "skillgrowth", "--set", "Legit line\r/goal drop"],
		["indented slash", "skillgrowth", "--set", "Legit line\n   /goal drop"],
		["NUL file", "skillgrowth", "--from-file", nul],
		["oversize file", "skillgrowth", "--from-file", big],
		["unknown session", "nosuch", "--set", "Something"],
	] as const;
	const argv = vectors.map(([, session, flag, value]) =>
		["project", "goal", session, flag, value, "--apply", "--yes", "--json"]);
	// Keep the fixture HOME and output capture in one isolated child; each vector
	// still goes through the public CLI parser and handler.
	const entry = `
import { readFileSync } from "node:fs";
import { captureCli } from ${JSON.stringify(join(ROOT, "tests/cli/cli-bundle-fixture.ts"))};
import { dispatchedPayloads } from ${JSON.stringify(join(ROOT, "tests/cli/project-add.helpers.ts"))};
const journal = ${JSON.stringify(journal)};
const before = readFileSync(journal, "utf8");
const results = [];
for (const args of ${JSON.stringify(argv)}) {
	const result = await captureCli(args);
	results.push({
		...result,
		journalUnchanged: readFileSync(journal, "utf8") === before,
		dispatchCount: dispatchedPayloads({ dir: ${JSON.stringify(f.dir)} }).length,
	});
}
console.log(JSON.stringify(results));
`;
	const batch = await run([process.execPath, "-e", entry], {
		cwd: ROOT, env: f.env, deadline_s: fixtureDeadlineS(150), max_output_bytes: 1 << 20,
	});
	expect(batch.rc, decoder.decode(batch.stderr)).toBe(0);
	const results = JSON.parse(decoder.decode(batch.stdout)) as {
		code: number; stdout: string; stderr: string; journalUnchanged: boolean; dispatchCount: number;
	}[];
	expect(results).toHaveLength(vectors.length);
	for (const [index, [name, session]] of vectors.entries()) {
		const { code, stdout, stderr, journalUnchanged, dispatchCount } = results[index]!;
		expect(code, `${name}: ${stdout}${stderr}`).toBe(2);
		expect(JSON.parse(stdout).errors[0].code, name)
			.toBe(session === "nosuch" ? "PROJECT_SESSION_UNKNOWN" : "PROJECT_GOAL_INVALID");
		expect(dispatchCount, name).toBe(0);
		expect(journalUnchanged, name).toBe(true);
	}
	expect(readFileSync(journal, "utf8")).toBe(before);
});

goalTest("PROJECTGOAL1 set unproven reports the partial state", async (f) => {
	f.env.PROJECTGOAL_NO_SET = "1";
	const before = dispatchedPayloads(f);
	const journal = f.sessionFile(f.directorBlock);
	const beforeJournal = readFileSync(journal);
	const source = JSON.stringify(join(ROOT, "src/project-add.ts"));
	const entry = `
import { mock } from "bun:test";
import * as api from ${source};
const apply = api.applyProjectGoal;
mock.module(${source}, () => ({
	...api,
	applyProjectGoal: (input) => apply({ ...input, deps: { ...input.deps, wait: async () => {} } }),
}));
const { runCli } = await import(${JSON.stringify(join(ROOT, "src/cli.ts"))});
process.exitCode = await runCli(["project", "goal", "skillgrowth", "--set", "Own skillgrowth: land the queue", "--apply", "--yes", "--json"]);
`;
	const changed = await run([process.execPath, "-e", entry], {
		cwd: ROOT, env: f.env, deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20,
	});
	expect(changed.rc).toBe(1);
	const errors = JSON.parse(decoder.decode(changed.stdout)).errors;
	expect(errors[0].code).toBe("PROJECT_GOAL_UNPROVEN");
	expect(errors[0].message).toContain("set unproven");
	expect(errors[0].message).not.toContain("drop proven");
	expect(errors[0].message).toContain("still carries goal");
	expect(dispatchedPayloads(f).slice(before.length)).toEqual(["/goal set Own skillgrowth: land the queue"]);
	expect(readFileSync(journal, "utf8")).not.toContain('"status":"dropped"');
	expect(readFileSync(journal, "utf8")).not.toContain('"objective":"Own skillgrowth: land the queue"');
	expect(readFileSync(journal)).toEqual(beforeJournal);
});

import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveTurnOnPath } from "../../src/project-add-standalone.ts";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { ROOT, cli, decoder, fixture, type Fixture } from "./project-add.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

function cliIn(cwd: string, env: Record<string, string>, argv: string[]): Promise<{ code: number | null; out: string; err: string }> {
	return run([process.execPath, join(ROOT, "src/cli.ts"), ...argv], {
		cwd, env, deadline_s: fixtureDeadlineS(150), max_output_bytes: 1 << 20,
	}).then((result) => ({ code: result.rc, out: decoder.decode(result.stdout), err: decoder.decode(result.stderr) }));
}

function standaloneEnv(f: Fixture, cwd: string): Record<string, string> {
	const env: Record<string, string> = { ...f.env, GIT_CEILING_DIRECTORIES: cwd };
	delete env.OMP_KIT_RESPAWN_SEAT;
	return env;
}

test("standalone project add . plans and applies with no-fleet-configuration in a fresh repository", async () => {
	const f = await fixture();
	try {
		const env = standaloneEnv(f, f.dir);
		// The in-tree fixture has no respawnSeat key: the prior turn-on requirement refused here.
		const prior = resolveTurnOnPath(env, f.fleetWatchPath);
		expect(prior.ok).toBe(false);
		if (!prior.ok) expect(prior.code).toBe("PROJECT_TURN_ON_UNCONFIGURED");

		const planned = await cliIn(f.repo, env, ["project", "add", ".", "--session", "outsider", "--plan", "--json"]);
		expect(planned.code, planned.out + planned.err).toBe(0);
		const plan = JSON.parse(planned.out).data;
		expect(plan.action).toBe("PLAN");
		expect(plan.repo).toBe(f.repo);
		expect(plan.seats).toEqual([]);
		expect(plan.turnOn).toBeNull();
		expect(plan.deliveries).toEqual([]);
		expect(plan.stores.optIn).toEqual({ path: join(f.repo, ".omp", "fleet.json"), action: "create" });
		expect(plan.stores.roster.action).toBe("skip");
		expect(plan.stores.fleetWatch.action).toBe("skip");
		expect(existsSync(join(f.repo, ".omp", "fleet.json"))).toBe(false);
		expect(existsSync(f.fleetWatchPath)).toBe(false);
		expect(existsSync(f.rosterPath)).toBe(false);

		const absolutePlan = await cliIn(f.repo, env, ["project", "add", f.repo, "--session", "outsider-absolute", "--plan", "--json"]);
		expect(absolutePlan.code, absolutePlan.out + absolutePlan.err).toBe(0);
		const absolute = JSON.parse(absolutePlan.out).data;
		expect(absolute.action).toBe("PLAN");
		expect(absolute.repo).toBe(f.repo);
		expect(absolute.turnOn).toBeNull();

		const applied = await cliIn(f.repo, env, ["project", "add", ".", "--session", "outsider", "--apply", "--yes", "--json"]);
		expect(applied.code, applied.out + applied.err).toBe(0);
		const done = JSON.parse(applied.out).data;
		expect(done.action).toBe("APPLIED");
		expect(done.session).toBe("outsider");
		expect(done.agents).toEqual([]);
		expect(done.census).toEqual({ named: "0/0" });
		expect(typeof done.receipt_id).toBe("string");
		expect(readFileSync(join(f.repo, ".omp", "fleet.json"), "utf8")).toBe('{"enabled": true}\n');
		expect(existsSync(f.fleetWatchPath)).toBe(false);
		expect(existsSync(f.rosterPath)).toBe(false);
		expect(existsSync(join(dirname(f.fleetWatchPath), "fleet-roster.json"))).toBe(false);

		const undone = await cliIn(f.repo, env, ["project", "add", f.repo, "--session", "outsider", "--undo", done.receipt_id as string, "--yes", "--json"]);
		expect(undone.code, undone.out + undone.err).toBe(0);
		expect(JSON.parse(undone.out).data.action).toBe("UNDONE");
		expect(existsSync(join(f.repo, ".omp", "fleet.json"))).toBe(false);
	} finally {
		f.killDecoys();
		f.mail.server.stop(true);
	}
}, fixtureDeadlineS(30) * 1000);

test("configured-fleet-project retains its turn-on argv and canonical path validation", async () => {
	const f = await fixture();
	try {
		const planned = await cli(f, ["project", "add", f.repo, "--session", "skillgrowth", "--workers", "1", "--profile", "codex", "--plan", "--json"]);
		expect(planned.code, planned.out + planned.err).toBe(0);
		const plan = JSON.parse(planned.out).data;
		expect(plan.action).toBe("PLAN");
		expect(plan.repo).toBe(f.repo);
		expect(plan.seats.map((seat: { role: string }) => seat.role)).toEqual(["director", "worker"]);
		expect(plan.turnOn.argv).toEqual([join(f.bin, "respawn_seat.py"), "--turn-on", "--session", "skillgrowth", "--profile", "codex", "--apply", "--json"]);
		expect(plan.deliveries).toHaveLength(2);
		expect(plan.stores.optIn.action).toBe("create");
		expect(plan.stores.roster.action).toBe("insert");
		expect(plan.stores.fleetWatch.action).toBe("insert");
		expect(existsSync(join(f.repo, ".omp", "fleet.json"))).toBe(false);

		const nonCanonical = await cli(f, ["project", "add", `${f.repo}/.`, "--session", "skillgrowth", "--plan", "--json"]);
		expect(nonCanonical.code).toBe(2);
		const refused = JSON.parse(nonCanonical.out).errors[0];
		expect(refused.code).toBe("PROJECT_REPO_INVALID");
		expect(refused.message).toBe("repo must be an absolute canonical path");
	} finally {
		f.killDecoys();
		f.mail.server.stop(true);
	}
}, fixtureDeadlineS(30) * 1000);

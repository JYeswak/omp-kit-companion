// NOAM2 (ompkit-tnqyr.6) pane-less cases, kept out of project-add.test.ts so that file stays at its
// 824-line parent ceiling. Covers the same-session pane-less resume guards (a session bound to another
// canonical repo, or naming another coordinator session, refuses before any write or turn-on) beside
// the original REPOMANAGED1 controls.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyProjectAdd } from "../../src/project-add.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

/** A bare fixture repo with its own git history and no plan tags: the plan gate scores UNKNOWN (an
 * absent plan, not a failing one) rather than reading the enclosing kit checkout's phantom mission. */
function isolatedRepo(dir: string): void {
	mkdirSync(dir, { recursive: true });
	runFixture(["git", "-C", dir, "init", "-q"], { cwd: dir, label: "pane-less git init" });
	runFixture(["git", "-C", dir, "-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "fixture"], { cwd: dir, label: "pane-less git commit" });
}

test("REPOMANAGED1 stored symlink pane-less session still names the live coordinator", async () => {
	// No seat host: the refusal lands before any mint, write, turn-on, or receipt.
	const task = ownedTmp("repomanage-symlink");
	try {
		const root = realpathSync(task.path);
		const home = join(root, "home");
		const repo = join(root, "repo");
		mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
		isolatedRepo(repo);
		const alias = join(root, "oldlink");
		symlinkSync(repo, alias);
		const fleetWatchPath = join(home, ".config", "omp-kit", "fleet-watch.json");
		writeFileSync(fleetWatchPath, JSON.stringify({ enabled: true, intervalSeconds: 120, noDecisionChecks: 5,
			sessions: [{ session: "oldseat", coordinatorPane: "", coordinatorSession: "oldseat", repo: alias, workerPanes: [] }] }, null, 2) + "\n");
		const fleetBefore = readFileSync(fleetWatchPath, "utf8");
		const refused = await applyProjectAdd({ repo, session: "newseat", workers: 1, profile: "codex",
			env: { HOME: home, OMP_KIT_RESPAWN_SEAT: join(root, "turn-on") } as NodeJS.ProcessEnv });
		expect(refused.ok).toBe(false);
		if (refused.ok) throw new Error("duplicate registered");
		expect(refused.code).toBe("PROJECT_REPO_MANAGED");
		expect(refused.detail).toContain("oldseat");
		expect(refused.detail).toContain(repo);
		expect("receiptId" in refused ? refused.receiptId : undefined).toBeUndefined();
		expect(readFileSync(fleetWatchPath, "utf8")).toBe(fleetBefore);
		expect(existsSync(join(repo, ".omp", "fleet.json"))).toBe(false);
	} finally {
		task.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("REPOMANAGED1 registry row without verifiable repo aborts unverified", async () => {
	const task = ownedTmp("repomanage-unverified");
	try {
		const root = realpathSync(task.path);
		const home = join(root, "home");
		const repo = join(root, "repo");
		mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
		isolatedRepo(repo);
		const fleetWatchPath = join(home, ".config", "omp-kit", "fleet-watch.json");
		const config = JSON.stringify({ enabled: true, intervalSeconds: 120, noDecisionChecks: 5,
			sessions: [{ session: "ghost", coordinatorPane: "tern:9", coordinatorSession: "ghost", workerPanes: [] }] }, null, 2) + "\n";
		writeFileSync(fleetWatchPath, config);
		const refused = await applyProjectAdd({ repo, session: "newseat", workers: 1, profile: "codex",
			env: { HOME: home, OMP_KIT_RESPAWN_SEAT: join(root, "turn-on") } as NodeJS.ProcessEnv });
		expect(refused.ok).toBe(false);
		if (refused.ok) throw new Error("unverified registry admitted");
		expect(refused.code).toBe("PROJECT_FLEET_WATCH_INVALID");
		expect("receiptId" in refused ? refused.receiptId : undefined).toBeUndefined();
		expect(readFileSync(fleetWatchPath, "utf8")).toBe(config);
		expect(existsSync(join(repo, ".omp", "fleet.json"))).toBe(false);
	} finally {
		task.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("NOAM2 pane-less resume refuses a mismatched coordinator session before writes or turn-on", async () => {
	const task = ownedTmp("pane-less-coordinator");
	try {
		const root = realpathSync(task.path);
		const home = join(root, "home");
		const repo = join(root, "repo");
		mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
		isolatedRepo(repo);
		const fleetWatchPath = join(home, ".config", "omp-kit", "fleet-watch.json");
		const row = { session: "newseat", coordinatorPane: "", coordinatorSession: "other", repo, workerPanes: [] };
		const config = JSON.stringify({ enabled: true, intervalSeconds: 120, noDecisionChecks: 5, sessions: [row] }, null, 2) + "\n";
		writeFileSync(fleetWatchPath, config);
		const stateRoot = join(home, ".local", "state", "omp-kit");
		mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
		const rosterPath = join(root, "fleet-roster.json");
		const refused = await applyProjectAdd({ repo, session: "newseat", workers: 1, profile: "codex",
			env: { HOME: home, OMP_KIT_RESPAWN_SEAT: join(root, "turn-on"), OMP_KIT_FLEET_ROSTER: rosterPath } as NodeJS.ProcessEnv });
		expect(refused.ok).toBe(false);
		if (refused.ok) throw new Error("mismatched coordinator admitted");
		expect(refused.code).toBe("PROJECT_FLEET_WATCH_INVALID");
		expect(refused.detail).toContain("other");
		// No writes or turn-on: the fleet-watch row, roster and receipt store are untouched.
		expect(readFileSync(fleetWatchPath, "utf8")).toBe(config);
		expect(existsSync(rosterPath)).toBe(false);
		expect(readdirSync(stateRoot).filter((name) => name.startsWith("project-add-"))).toEqual([]);
		expect(existsSync(join(repo, ".omp", "fleet.json"))).toBe(false);
	} finally {
		task.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("NOAM2 pane-less resume refuses a session bound to another canonical repo before writes", async () => {
	const task = ownedTmp("pane-less-repo");
	try {
		const root = realpathSync(task.path);
		const home = join(root, "home");
		const repo = join(root, "repo");
		const other = join(root, "other-repo");
		mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
		isolatedRepo(repo);
		isolatedRepo(other);
		const fleetWatchPath = join(home, ".config", "omp-kit", "fleet-watch.json");
		const config = JSON.stringify({ enabled: true, intervalSeconds: 120, noDecisionChecks: 5,
			sessions: [{ session: "newseat", coordinatorPane: "", coordinatorSession: "newseat", repo: other, workerPanes: [] }] }, null, 2) + "\n";
		writeFileSync(fleetWatchPath, config);
		const stateRoot = join(home, ".local", "state", "omp-kit");
		mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
		const refused = await applyProjectAdd({ repo, session: "newseat", workers: 1, profile: "codex",
			env: { HOME: home, OMP_KIT_RESPAWN_SEAT: join(root, "turn-on") } as NodeJS.ProcessEnv });
		expect(refused.ok).toBe(false);
		if (refused.ok) throw new Error("cross-repo resume admitted");
		expect(refused.code).toBe("PROJECT_FLEET_WATCH_INVALID");
		expect(readFileSync(fleetWatchPath, "utf8")).toBe(config);
		expect(readdirSync(stateRoot).filter((name) => name.startsWith("project-add-"))).toEqual([]);
		expect(existsSync(join(repo, ".omp", "fleet.json"))).toBe(false);
	} finally {
		task.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

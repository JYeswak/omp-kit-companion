// LEGACYFIXTURE1 (ompkit-774u.9.8): scripts/suite-metrics.py is the live half of a reverse-patch fixture
// (tests/fixtures/legacy-suite-metrics.patch against the immutable legacy source). An edit without a
// regenerated patch ships a stale legacy judge, so commit-preflight judges the fixture whenever that file
// is staged. These cases prove the member reads the STAGED bytes, not the dirty worktree.
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const scratch = join(root, "var", "agent-tmp");
mkdirSync(scratch, { recursive: true, mode: 0o700 });
const created: OwnedTmp[] = [];

function repoWithFixture(label: string): string {
	const owned = ownedTmp(`legacyfix-${label}`, { root: scratch });
	created.push(owned);
	const repo = join(owned.path, "repo");
	for (const dir of ["scripts", "tests/fixtures"]) mkdirSync(join(repo, dir), { recursive: true });
	for (const rel of ["scripts/regen-legacy-fixture.sh", "scripts/kitlib-tmp.sh", "scripts/check-legacy-fixture.sh",
		"tests/fixtures/legacy-suite-metrics.source.py.txt", "tests/fixtures/legacy-suite-metrics.patch"]) {
		copyFileSync(join(root, rel), join(repo, rel));
	}
	copyFileSync(join(root, "scripts/suite-metrics.py"), join(repo, "scripts/suite-metrics.py"));
	const git = (...args: string[]) => runFixture(["git", ...args], {
		cwd: repo, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@invalid",
			GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@invalid" }, floor_s: 20,
	});
	expect(git("init", "-q", "--template=").rc).toBe(0);
	expect(git("add", "-A").rc).toBe(0);
	expect(git("-c", "user.name=fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "seed").rc).toBe(0);
	return repo;
}

function member(repo: string) {
	const result = runFixture(["sh", join(repo, "scripts", "check-legacy-fixture.sh")],
		{ cwd: repo, env: { ...process.env }, floor_s: 30 });
	const decoder = new TextDecoder();
	return { rc: result.rc, out: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
}

function editStagedSuiteMetrics(repo: string): void {
	writeFileSync(join(repo, "scripts/suite-metrics.py"),
		readFileSync(join(repo, "scripts/suite-metrics.py"), "utf8") + "\n# fixture edit: judging list moved\n");
	const git = (...args: string[]) => runFixture(["git", ...args], { cwd: repo, env: { ...process.env }, floor_s: 20 });
	expect(git("add", "scripts/suite-metrics.py").rc).toBe(0);
	expect(git("-c", "user.name=fixture", "-c", "user.email=fixture@invalid", "commit", "-qm", "edit [test]").rc).toBe(0);
}

test("LEGACYFIXTURE1 a staged suite-metrics edit without a regenerated patch refuses with the named code", () => {
	const repo = repoWithFixture("stale");
	editStagedSuiteMetrics(repo);
	const stale = member(repo);
	expect(stale.rc).toBe(1);
	expect(stale.out).toContain("LEGACY_FIXTURE_STALE");
	expect(stale.out).toContain("run sh scripts/regen-legacy-fixture.sh");
}, fixtureDeadlineS(120) * 1000);

test("LEGACYFIXTURE1 an UNSTAGED regeneration is not enough: the staged patch still refuses", () => {
	const repo = repoWithFixture("unstaged");
	editStagedSuiteMetrics(repo);
	// Regenerate in the worktree only; the index still holds the old patch, and the member judges the index.
	const regen = runFixture(["sh", "scripts/regen-legacy-fixture.sh"], { cwd: repo, env: { ...process.env }, floor_s: 30 });
	expect(regen.rc, new TextDecoder().decode(regen.stderr)).toBe(0);
	const stale = member(repo);
	expect(stale.rc).toBe(1);
	expect(stale.out).toContain("LEGACY_FIXTURE_STALE");
}, fixtureDeadlineS(120) * 1000);

test("LEGACYFIXTURE1 a staged regeneration passes, and the preflight runs the member only for suite-metrics.py", () => {
	const repo = repoWithFixture("fresh");
	editStagedSuiteMetrics(repo);
	expect(runFixture(["sh", "scripts/regen-legacy-fixture.sh"], { cwd: repo, env: { ...process.env }, floor_s: 30 }).rc).toBe(0);
	expect(runFixture(["git", "add", "tests/fixtures/legacy-suite-metrics.patch"], { cwd: repo, env: { ...process.env }, floor_s: 20 }).rc).toBe(0);
	const fresh = member(repo);
	expect(fresh.rc, fresh.out).toBe(0);
	expect(fresh.out).toContain("legacy-fixture: fresh");

	// The wiring guard: the member is appended under the suite-metrics condition, so removing that
	// append makes the stale case pass and this assertion fails.
	const preflight = readFileSync(join(root, "scripts", "commit-preflight.py"), "utf8");
	expect(preflight).toContain("if b'scripts/suite-metrics.py' in paths:");
	expect(preflight).toContain("checks.append(('legacy-fixture', ['sh', str(HERE / 'check-legacy-fixture.sh')]))");
}, fixtureDeadlineS(120) * 1000);

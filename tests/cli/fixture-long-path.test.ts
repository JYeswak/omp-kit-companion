// EXPORTTEST1 [a] (ompkit-fp72.120.16.157): --tests is remote-only. A planted path-sensitive file
// is never executed on the Studio: without a remote worker the run refuses
// EXPORT_REMOTE_UNAVAILABLE. The planted file lives in a fixture repository this test builds,
// because a really failing file shipped here would fail the full-suite verdict too.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, fixtureDiskObservation, preflightPathWithoutRch, runFixtureAsync } from "./fixture-process.ts";

const source = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("fixture-long-path");
afterAll(() => scratch.cleanup());
const repo = join(scratch.path, "repo");
const env: Record<string, string | undefined> = {
	...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
	...fixtureDiskObservation(scratch.path),
	TMPDIR: scratch.path,
	GIT_CEILING_DIRECTORIES: scratch.path,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@invalid",
	GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@invalid",
	OMP_KIT_GATE_EVENTS_SKIP: "1",
};
const planted = "tests/cli/fixture-long-path.test.ts";

async function sh(argv: string[], floor = 20, extraEnv: Record<string, string | undefined> = {}) {
	const result = await runFixtureAsync(argv, { cwd: repo, env: { ...env, ...extraEnv }, floor_s: floor });
	const decoder = new TextDecoder();
	return { rc: result.rc, out: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
}

// Bound sits 40 bytes above the checkout TMPDIR; the export adds ~100 (owned dir, export dir, archive/var/agent-tmp).
function plant(bound: number): void {
	writeFileSync(join(repo, planted), `import { expect, test } from "bun:test";\ntest("socket-length path fits", () => {\n\tconst length = (process.env["TMPDIR"] ?? "").length;\n\texpect(length).toBeLessThan(${bound});\n});\n`);
}

test("planted long-path file is never executed by --tests on the Studio; the staged default is clean", async () => {
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	expect((await sh(["git", "init", "-q", "--template=", repo])).rc).toBe(0);
	writeFileSync(join(repo, "seed.txt"), "seed\n");
	expect((await sh(["git", "add", "seed.txt"])).rc).toBe(0);
	expect((await sh(["git", "commit", "-qm", "seed"])).rc).toBe(0);
	const literal = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", planted, "--tests", planted];

	plant(scratch.path.length + 40);
	// No remote worker on PATH: the run must refuse before any local execution.
	const noRemote = { PATH: preflightPathWithoutRch(scratch.path) };
	const refused = await sh(literal, 120, noRemote);
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(refused.out).toContain("1 refused/unjudged");
	expect(refused.out).not.toContain(`PASS export-test:${planted}`);

	// Control: the staged-only default passes the same file with no test run.
	plant(1 << 20);
	const quiet = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files", planted], 120, noRemote);
	expect(quiet.rc, quiet.out).toBe(0);
	expect(quiet.out).not.toContain("EXPORT_TEST_FAILED");
	expect(quiet.out).not.toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
}, fixtureDeadlineS(300) * 1000);

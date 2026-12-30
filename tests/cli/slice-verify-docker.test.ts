/** DOCKERMOUNTWEDGE1 (ompkit-1ra0d.169): slice-verify judges shell files without a docker bind mount
 * and bounds every docker call, so a wedged daemon is UNJUDGED in seconds.
 *
 * The fake docker (tests/fixtures/slice-verify/fake-docker.sh) refuses -v/--volume/--mount with exit 97,
 * implements create/cp/start/rm over a scratch dir, records every argv, and with FAKE_DOCKER_HANG sleeps
 * past the deadline.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { OwnedTmp } from "../../src/kitlib/tmp.ts";

const { sliceVerify } = await import(process.env.SLICEVERIFY_MODULE ?? "../../src/slice-verify.ts");

const repoRoot = join(import.meta.dir, "..", "..");
const fakeDocker = join(repoRoot, "tests/fixtures/slice-verify/fake-docker.sh");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const owned: OwnedTmp[] = [];
afterAll(() => { for (const t of owned) t.cleanup(); });
const freshDir = (p: string): string => {
	const t = ownedTmp(`slice-verify-docker-${p}`, { root: scratchRoot });
	owned.push(t);
	return t.path;
};

/** A miniature repo whose tracked scripts/job.sh is clean and whose worktree copy carries SC_EVIL. */
async function fixtureRepo(): Promise<string> {
	const root = freshDir("repo");
	const git = async (...args: string[]) => {
		const r = await run(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@invalid", ...args],
			{ cwd: root, deadline_s: fixtureDeadlineS(60), env: process.env as Record<string, string> });
		expect(r.rc).toBe(0);
	};
	await git("init", "-q", "-b", "main");
	mkdirSync(join(root, "node_modules"), { recursive: true });
	mkdirSync(join(root, "scripts"), { recursive: true });
	mkdirSync(join(root, "tests"), { recursive: true });
	writeFileSync(join(root, "tests/app.test.ts"), 'import { expect, test } from "bun:test";\ntest("works", () => { expect(1).toBe(1); });\n');
	writeFileSync(join(root, "scripts/job.sh"), "#!/bin/sh\nexit 0\n");
	await git("add", "-A");
	await git("commit", "-qm", "[test] fixture base");
	writeFileSync(join(root, "scripts/job.sh"), "#!/bin/sh\necho SC_EVIL\n");
	return root;
}

const callLog = (dir: string): string[] =>
	existsSync(join(dir, "calls.log")) ? readFileSync(join(dir, "calls.log"), "utf8").split("\n").filter(Boolean) : [];
const leftover = (dir: string): string[] => (existsSync(join(dir, "containers")) ? readdirSync(join(dir, "containers")) : []);

test("no-bind-mount: shellcheck runs through create, cp, start -a and rm with no mount flag", async () => {
	const root = await fixtureRepo();
	const dir = freshDir("fake");
	const res = await sliceVerify({
		repo: root, overlay: ["scripts/job.sh"], tests: ["tests/app.test.ts"],
		env: { DOCKER_BIN: fakeDocker, FAKE_DOCKER_DIR: dir },
	});
	expect(res.error).toBeUndefined();
	expect(res.shellcheck).toHaveLength(1);
	expect(res.shellcheck[0]!.clean).toBe(false);
	expect(res.shellcheck[0]!.detail).toContain("SC_EVIL");
	const calls = callLog(dir);
	for (const c of calls) expect(c).not.toMatch(/(^| )(-v|--volume|--mount)([= ]|$)/);
	const verbs = calls.map(c => c.split(" ")[0]);
	// the over tree is judged (planted finding), then the base tree (clean): two create/cp/start/rm cycles
	expect(verbs).toEqual(["create", "cp", "start", "rm", "create", "cp", "start", "rm"]);
	const create = calls[0]!;
	expect(create).toContain("--pull=never");
	expect(create).toContain("--network none");
	expect(create).toContain("/archive/scripts/job.sh");
	expect(calls[1]).toMatch(/^cp \S+\/\. \S+:\/archive$/);
	// every container is removed by the id create printed
	const ids = calls.filter(c => c.startsWith("rm -f ")).map(c => c.slice("rm -f ".length));
	expect(ids).toHaveLength(2);
	for (const id of ids) expect(id).toMatch(/^c\d+$/);
	expect(leftover(dir)).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("wedged-daemon-bounded: every docker call hanging yields UNJUDGED inside the per-call bound", async () => {
	const root = await fixtureRepo();
	const dir = freshDir("fake");
	const res = await sliceVerify({
		repo: root, overlay: ["scripts/job.sh"], tests: ["tests/app.test.ts"], dockerCallS: 2,
		env: { DOCKER_BIN: fakeDocker, FAKE_DOCKER_DIR: dir, FAKE_DOCKER_HANG: "1" },
	});
	expect(res.exitCode).toBe(2);
	expect(res.code).toBe("ERROR");
	expect(res.error).toContain("SHELLCHECK_UNAVAILABLE");
	expect(res.error).toContain("did not answer within 2s");
	// create (2 s) plus the by-name cleanup (2 s); a 300 s run deadline would exceed this test's own timeout
	const calls = callLog(dir);
	expect(calls[0]).toMatch(/^create --name slice-verify-/);
	const name = calls[0]!.split(" ")[2]!;
	expect(calls).toContain(`rm -f ${name}`);
}, fixtureDeadlineS(60) * 1000);

test("wedged-daemon-bounded: a cp that hangs still removes the created container by id", async () => {
	const root = await fixtureRepo();
	const dir = freshDir("fake");
	const res = await sliceVerify({
		repo: root, overlay: ["scripts/job.sh"], tests: ["tests/app.test.ts"], dockerCallS: 2,
		env: { DOCKER_BIN: fakeDocker, FAKE_DOCKER_DIR: dir, FAKE_DOCKER_HANG: "cp" },
	});
	expect(res.code).toBe("ERROR");
	expect(res.error).toContain("cp did not answer within 2s");
	const calls = callLog(dir);
	expect(calls.map(c => c.split(" ")[0])).toEqual(["create", "cp", "rm"]);
	expect(calls[2]).toMatch(/^rm -f c\d+$/);
	expect(leftover(dir)).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("wedged-daemon-bounded: a start that hangs still removes the created container by id", async () => {
	const root = await fixtureRepo();
	const dir = freshDir("fake");
	const res = await sliceVerify({
		repo: root, overlay: ["scripts/job.sh"], tests: ["tests/app.test.ts"], dockerCallS: 2,
		env: { DOCKER_BIN: fakeDocker, FAKE_DOCKER_DIR: dir, FAKE_DOCKER_HANG: "start" },
	});
	expect(res.code).toBe("ERROR");
	expect(res.error).toContain("start did not answer within 2s");
	const calls = callLog(dir);
	expect(calls.map(c => c.split(" ")[0])).toEqual(["create", "cp", "start", "rm"]);
	expect(calls[3]).toMatch(/^rm -f c\d+$/);
	expect(leftover(dir)).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

/** SLICEDIRECTPATH1: a bare relative test argument is a substring FILTER to Bun, not a path, so a nested
 * same-suffix file joined the comparison and could turn a clean slice INTRODUCED - or, when the requested
 * file was absent from the base, lend its green as a baseline that never existed. The `./` prefix makes the
 * argument one exact path; the reported file and the bunfig preload stay identical.
 */
async function directPathRepo(spec: {
	requested: string;
	nested?: { path: string; body: string };
	baseSource: string;
	overlaySource: string;
}): Promise<string> {
	const root = freshDir("direct");
	const git = async (...args: string[]) => {
		const r = await run(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@invalid", ...args],
			{ cwd: root, deadline_s: fixtureDeadlineS(60), env: process.env as Record<string, string> });
		expect(r.rc).toBe(0);
	};
	await git("init", "-q", "-b", "main");
	mkdirSync(join(root, "node_modules"), { recursive: true });
	mkdirSync(join(root, "src"), { recursive: true });
	mkdirSync(join(root, "tests/cli"), { recursive: true });
	writeFileSync(join(root, "src/a.ts"), `export const A = ${JSON.stringify(spec.baseSource)};\n`);
	writeFileSync(join(root, spec.requested), 'import { expect, test } from "bun:test";\ntest("requested", () => { expect(1).toBe(1); });\n');
	if (spec.nested) {
		mkdirSync(join(root, spec.nested.path, ".."), { recursive: true });
		writeFileSync(join(root, spec.nested.path), spec.nested.body);
	}
	await git("add", "-A");
	await git("commit", "-qm", "[test] direct-path base");
	writeFileSync(join(root, "src/a.ts"), `export const A = ${JSON.stringify(spec.overlaySource)};\n`);
	return root;
}

const nestedOnSource = (path: string): { path: string; body: string } => ({
	path,
	body: `import { expect, test } from "bun:test";\nimport { readFileSync } from "node:fs";\n`
		+ `test("nested", () => { expect(readFileSync("src/a.ts", "utf8")).toContain("A"); });\n`,
});

test("SLICEDIRECTPATH1: the requested file runs alone, so a nested same-suffix failure cannot contaminate", async () => {
	// The nested file passes on the base source and FAILS on the overlay source. With the old bare argument it
	// joins the overlay run and the slice is reported INTRODUCED for a file nobody asked to run.
	const root = await directPathRepo({
		requested: "tests/cli/x.test.ts", nested: nestedOnSource("nested/tests/cli/x.test.ts"),
		baseSource: "yes", overlaySource: "no",
	});
	const res = await sliceVerify({ repo: root, overlay: ["src/a.ts"], tests: ["tests/cli/x.test.ts"],
		env: { DOCKER_BIN: fakeDocker, FAKE_DOCKER_DIR: freshDir("dp-fake") } });
	expect(res.code).toBe("CLEAN");
	expect(res.files.length).toBe(1);
	// exactly one test per checkout: the requested file's own test and nothing else
	expect(res.files[0].base.counts.pass).toBe(1);
	expect(res.files[0].overlay.counts.pass).toBe(1);
	expect(res.files[0].introduced).toEqual([]);
	// the unrelated nested failure is absent from the judgement entirely
	expect(JSON.stringify(res)).not.toContain("nested");
});

test("SLICEDIRECTPATH1: a real failure IN the requested file is still named", async () => {
	const root = await directPathRepo({ requested: "tests/cli/y.test.ts", baseSource: "no", overlaySource: "yes" });
	// make the REQUESTED test fail on the overlay only
	writeFileSync(join(root, "tests/cli/y.test.ts"),
		'import { expect, test } from "bun:test";\nimport { readFileSync } from "node:fs";\n'
		+ 'test("requested", () => { expect(readFileSync("src/a.ts", "utf8")).toContain("no"); });\n');
	const res = await sliceVerify({ repo: root, overlay: ["src/a.ts", "tests/cli/y.test.ts"], tests: ["tests/cli/y.test.ts"],
		env: { DOCKER_BIN: fakeDocker, FAKE_DOCKER_DIR: freshDir("dp-red") } });
	expect(res.code).toBe("INTRODUCED");
	expect(res.files[0].introduced.join(" ")).toContain("requested");
});

test("SLICEDIRECTPATH1: a requested file absent from the base cannot borrow an unrelated green", async () => {
	// `tests/cli/gone.test.ts` does not exist; only `nested/tests/cli/gone.test.ts` does, and it is green.
	// A bare argument matches the nested file and reports a green baseline that was never the requested one.
	const root = await directPathRepo({
		requested: "tests/cli/x.test.ts",
		nested: { path: "nested/tests/cli/gone.test.ts", body: 'import { test } from "bun:test";\ntest("nested", () => {});\n' },
		baseSource: "yes", overlaySource: "no",
	});
	const res = await sliceVerify({ repo: root, overlay: ["src/a.ts"], tests: ["tests/cli/gone.test.ts"],
		env: { DOCKER_BIN: fakeDocker, FAKE_DOCKER_DIR: freshDir("dp-miss") } });
	expect(res.code).not.toBe("CLEAN");
	expect(res.code).toBe("ERROR");
	// The discriminator is the base line itself: with an exact path the absent requested file yields an
	// unparseable run (no summary), where a bare argument borrowed the nested file's "1 pass".
	const baseLine = res.log.find((l: string) => l.startsWith("[base]"));
	expect(baseLine).toBeDefined();
	expect(baseLine).toContain("counts unparsed");
	expect(baseLine).not.toContain("pass");
});

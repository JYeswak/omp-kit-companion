import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { lockClosureGaps, verifyBead } from "../../src/verify.ts";
import { admitRunInput, readDeclaredInputs, recheckRunInput } from "../../src/verify-inputs.ts";
import { defaultRunner } from "../../src/scratch.ts";
import { incarnation } from "../../src/kitlib/proc.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fakeBr, inReview, installFixtureIdentity, restoreFixtureIdentity, sh } from "./verify-fixture.ts";

// EXPORTCFSENV1 (ompkit-m3nny): the exact export provisions the lockfile's closure and proves it is on disk, and a
// run-bound input reaches a box only from the producer that started this verify run.
jest.setTimeout(fixtureDeadlineS(30) * 1_000);
let scratch: OwnedTmp;
let base = "";
beforeAll(() => {
	installFixtureIdentity();
	scratch = ownedTmp("export-closure-test", { root: process.env.GRADE_WAVE_SCRATCH || undefined });
	base = scratch.path;
});
afterAll(() => {
	scratch.cleanup();
	restoreFixtureIdentity();
});

async function project(name: string, files: Record<string, string>, prepare?: (dir: string) => Promise<void>): Promise<{ dir: string; sha: string }> {
	const dir = join(base, name);
	for (const [path, body] of Object.entries({ ".gitignore": "node_modules/\n", ...files })) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), body);
	}
	if (prepare) await prepare(dir);
	await sh(["git", "init", "-q", "-b", "main"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "fixture [test]"], dir);
	const origin = join(base, `${name}.origin.git`);
	await sh(["git", "init", "--bare", "-q", "-b", "main", origin], base);
	await sh(["git", "remote", "add", "origin", origin], dir);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], dir);
	return { dir, sha: (await sh(["git", "rev-parse", "HEAD"], dir)).trim() };
}

const GREET = {
	"vendor/greet/package.json": JSON.stringify({ name: "greet-local", version: "1.0.0", main: "index.js" }),
	"vendor/greet/index.js": 'module.exports.hello = () => "hi from the closure";\n',
};

test("[a] control: an exact export materializes the npm lockfile's closure from the lockfile and its case runs", async () => {
	const { dir, sha } = await project("closure-npm", {
		"package.json": JSON.stringify({ name: "closure-npm", private: true, dependencies: { "greet-local": "file:./vendor/greet" } }),
		...GREET,
		"scripts/greet.js": 'console.log(require("greet-local").hello());\n',
	}, async dir => {
		const lock = await run(["npm", "install", "--no-audit", "--no-fund", "--offline"], { cwd: dir, deadline_s: fixtureDeadlineS(60), env: { ...process.env } as Record<string, string> });
		expect(lock.rc).toBe(0);
	});
	const br = fakeBr(inReview("- [ ] [a] [build] `node scripts/greet.js` -> hi from the closure"));
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", true]]);
	expect(res.log).toContain("deps closure complete: every package package-lock.json pins");
});

/** A pnpm project whose lock pins greet-local for the root importer, and a fake pnpm that exits 0. */
async function pnpmProject(name: string, materialize: boolean): Promise<{ dir: string; sha: string; bin: string; marker: string }> {
	const marker = join(base, `${name}.ran`);
	const { dir, sha } = await project(name, {
		"package.json": JSON.stringify({ name, private: true, dependencies: { "greet-local": "file:./vendor/greet" } }),
		...GREET,
		"pnpm-lock.yaml": "lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      greet-local:\n        specifier: file:./vendor/greet\n        version: file:./vendor/greet\n",
		"scripts/mark.js": `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); console.log("MARKED");\n`,
	});
	const bin = join(base, `${name}-bin`);
	mkdirSync(bin, { recursive: true });
	// `store path` answers a store; `install` exits 0, materializing the pinned package only when asked to.
	writeFileSync(join(bin, "pnpm"), `#!/bin/sh\nif [ "$1" = "store" ]; then printf '%s' "${join(base, "pnpm-store")}"; exit 0; fi\n${materialize ? "mkdir -p node_modules && cp -R vendor/greet node_modules/greet-local\n" : ""}exit 0\n`);
	chmodSync(join(bin, "pnpm"), 0o755);
	return { dir, sha, marker, bin };
}

test("[b] unverified: a package the lockfile pins but the install did not materialize leaves the box UNVERIFIED and unrun", async () => {
	const missing = await pnpmProject("closure-gap", false);
	const br = fakeBr(inReview("- [ ] [a] [build] `node scripts/mark.js` -> MARKED"));
	// The fake pnpm dir goes before the fake tracker's PATH, never before the suite's real-br bin.
	const res = await verifyBead({ bead: "kit-1", exportSha: missing.sha, repo: missing.dir, actor: "Peer", env: { ...br.env, PATH: `${missing.bin}${delimiter}${br.env.PATH}` }, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("ENVIRONMENT");
	expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", null]]);
	expect(res.replays[0]!.detail).toContain("DEPENDENCY_CLOSURE_INCOMPLETE");
	expect(res.replays[0]!.detail).toContain(".:greet-local");
	expect(existsSync(missing.marker)).toBe(false);
	// Control: the same exit-0 install that does materialize the pinned package lets the case run.
	const present = await pnpmProject("closure-present", true);
	const br2 = fakeBr(inReview("- [ ] [a] [build] `node scripts/mark.js` -> MARKED"));
	const ok = await verifyBead({ bead: "kit-1", exportSha: present.sha, repo: present.dir, actor: "Peer", env: { ...br2.env, PATH: `${present.bin}${delimiter}${br2.env.PATH}` }, trackerRepo: br2.trackerRepo, dryRun: true });
	expect(ok.code, ok.log).toBe("DRY_RUN");
	expect(existsSync(present.marker)).toBe(true);
});

test("unverified: the pnpm closure check reads every importer the lock names, workspace links included", () => {
	const dir = join(base, "pnpm-importers");
	mkdirSync(join(dir, "node_modules", "@cfs", "twenty-app-kit"), { recursive: true });
	mkdirSync(join(dir, "cli", "node_modules", "ajv"), { recursive: true });
	writeFileSync(join(dir, "pnpm-lock.yaml"), [
		"lockfileVersion: '9.0'", "importers:", "  .:", "    devDependencies:", "      '@cfs/twenty-app-kit':", "        specifier: workspace:*", "        version: link:packages/twenty-app-kit",
		"  cli:", "    dependencies:", "      ajv:", "        specifier: ^8.20.0", "        version: 8.20.0", "      '@cfs/twenty-app-kit':", "        specifier: workspace:*", "        version: link:../packages/twenty-app-kit",
		"    optionalDependencies:", "      fsevents:", "        specifier: 2.3.3", "        version: 2.3.3", "",
	].join("\n"));
	expect(lockClosureGaps(dir, "pnpm-lock.yaml")).toEqual(["cli:@cfs/twenty-app-kit"]);
	expect(lockClosureGaps(dir, "bun.lock")).toBeNull();
});

const INPUTS = JSON.stringify({ inputs: [{ name: "CFS_TRACE_FIXTURE_FILE", needed_by: "trace-box" }] });
const TRACE_BOXES = "- [ ] [a] [build] `sh scripts/trace-box.sh` -> FIXTURE-OK\n- [ ] [b] [build] `sh scripts/other.sh` -> OTHER:unset";
let traceRepo: Promise<{ dir: string; sha: string }> | undefined;
function traceProject() {
	traceRepo ??= project("trace-inputs", {
		".omp/verify-inputs.json": INPUTS,
		"scripts/trace-box.sh": '#!/bin/sh\ncat "$CFS_TRACE_FIXTURE_FILE"\n',
		"scripts/other.sh": '#!/bin/sh\necho "OTHER:${CFS_TRACE_FIXTURE_FILE-unset}"\n',
	});
	return traceRepo;
}
/** A fixture in a dir this test process owns: pid and process_start name this run's producer. */
function ownFixture(label: string, body = "FIXTURE-OK\n"): string {
	const dir = ownedTmp(label, { root: base }).path;
	writeFileSync(join(dir, "manifest.json"), body);
	return join(dir, "manifest.json");
}
/** A fixture in a dir whose owner record names another live process: a different run's producer. */
async function foreignFixture(label: string, pid: number): Promise<string> {
	const start = (await incarnation(pid))!.start;
	const dir = join(base, `${label}.${pid}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".owner"), `pid=${pid}\nlabel=${label}\nrepo=${base}\nprocess_start=${start}\ncreated_at=${new Date().toISOString()}\nargv0=/bin/sleep\n`);
	writeFileSync(join(dir, "manifest.json"), "FIXTURE-OK\n");
	return join(dir, "manifest.json");
}

test("fixture-bound: the producer's input reaches only the box that needs it, and an ambient value never does", async () => {
	const { dir, sha } = await traceProject();
	const path = ownFixture("trace-fixture");
	const br = fakeBr(inReview(TRACE_BOXES));
	const env = { ...br.env, CFS_TRACE_FIXTURE_FILE: "/nonexistent/ambient-manifest.json" };
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env, trackerRepo: br.trackerRepo, dryRun: true, inputs: [{ name: "CFS_TRACE_FIXTURE_FILE", path }] });
	expect(res.code, res.log).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", true], ["b", true]]);
	expect(res.log).toContain("replay env: removed ambient CFS_TRACE_FIXTURE_FILE");
	expect(res.log).toContain(`run input CFS_TRACE_FIXTURE_FILE admitted: ${path}`);
});

test("fixture-bound: with no admitted input, an ambient fixture that would pass is stripped and the box is UNVERIFIED", async () => {
	const { dir, sha } = await traceProject();
	const br = fakeBr(inReview(TRACE_BOXES));
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: { ...br.env, CFS_TRACE_FIXTURE_FILE: ownFixture("ambient-fixture") }, trackerRepo: br.trackerRepo, dryRun: true });
	expect(res.code, res.log).toBe("ENVIRONMENT");
	expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", null], ["b", true]]);
	expect(res.replays[0]!.detail).toBe("RUN_INPUT_UNBOUND CFS_TRACE_FIXTURE_FILE: this run was given no input for it; not executed");
});

test("fixture-bound: an input another run produced is refused and its box does not run", async () => {
	const { dir, sha } = await traceProject();
	const other = Bun.spawn(["sleep", "60"]);
	try {
		const path = await foreignFixture("other-run", other.pid);
		const br = fakeBr(inReview(TRACE_BOXES));
		const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true, inputs: [{ name: "CFS_TRACE_FIXTURE_FILE", path }] });
		expect(res.code, res.log).toBe("ENVIRONMENT");
		expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", null], ["b", true]]);
		expect(res.replays[0]!.detail).toContain(`its producer pid ${other.pid} did not start this verify run`);
	} finally {
		other.kill();
		await other.exited;
	}
});

test("fixture-bound: an input whose producer exited, or whose bytes changed, is no longer bound", async () => {
	const declared = [{ name: "CFS_TRACE_FIXTURE_FILE", neededBy: "trace-box" }];
	const own = await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: ownFixture("recheck-fixture") }, declared, { selfPid: process.pid, run: defaultRunner });
	if (!("admitted" in own)) throw new Error(own.refused);
	expect(await recheckRunInput(own.admitted)).toBeNull();
	writeFileSync(own.admitted.path, "FIXTURE-EDITED\n");
	expect(await recheckRunInput(own.admitted)).toContain("changed after admission");
	// A producer that exits after admission: its incarnation, once live, is probed dead.
	const producer = Bun.spawn(["sleep", "60"]);
	const bound = { ...own.admitted, producer: { pid: producer.pid, start: (await incarnation(producer.pid))!.start } };
	writeFileSync(bound.path, "FIXTURE-OK\n");
	bound.sha256 = (await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: bound.path }, declared, { selfPid: process.pid, run: defaultRunner }) as { admitted: { sha256: string } }).admitted.sha256;
	expect(await recheckRunInput(bound)).toBeNull();
	producer.kill();
	await producer.exited;
	expect(await recheckRunInput(bound)).toContain(`its producer pid ${producer.pid} is dead`);
	// An exited producer is refused at admission too, and so is an undeclared name.
	const goneDir = join(base, `gone-run.${producer.pid}`);
	mkdirSync(goneDir, { recursive: true });
	writeFileSync(join(goneDir, ".owner"), `pid=${producer.pid}\nlabel=gone-run\nrepo=${base}\nprocess_start=${bound.producer.start}\ncreated_at=${new Date().toISOString()}\nargv0=/bin/sleep\n`);
	writeFileSync(join(goneDir, "manifest.json"), "FIXTURE-OK\n");
	const refused = await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: join(goneDir, "manifest.json") }, declared, { selfPid: process.pid, run: defaultRunner });
	expect("refused" in refused && refused.refused).toContain(`its producer pid ${producer.pid} is dead`);
	expect(await admitRunInput({ name: "OTHER_INPUT", path: own.admitted.path }, declared, { selfPid: process.pid, run: defaultRunner })).toEqual({ refused: "OTHER_INPUT is not declared in the export's .omp/verify-inputs.json" });
});

test("fixture-bound: a malformed declaration is the export's named defect", () => {
	const dir = join(base, "bad-declaration");
	mkdirSync(join(dir, ".omp"), { recursive: true });
	writeFileSync(join(dir, ".omp", "verify-inputs.json"), JSON.stringify({ inputs: [{ name: "lower_case", needed_by: "x" }] }));
	const parsed = readDeclaredInputs(dir);
	expect(parsed.ok).toBe(false);
	expect(!parsed.ok && parsed.detail).toContain("VERIFY_INPUTS_INVALID");
	expect(readDeclaredInputs(join(base, "no-such-project"))).toEqual({ ok: true, inputs: [] });
});

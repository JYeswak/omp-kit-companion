import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { installOmitsDev, lockClosureGaps, verifyBead } from "../../src/verify.ts";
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
	// An install that omitted development dependencies (NODE_ENV=production) is not judged on them.
	writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\nimporters:\n  .:\n    devDependencies:\n      vitest:\n        specifier: 4.0.0\n        version: 4.0.0\n");
	expect(lockClosureGaps(dir, "pnpm-lock.yaml")).toEqual([".:vitest"]);
	expect(lockClosureGaps(dir, "pnpm-lock.yaml", true)).toEqual([]);
	writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/jest": { dev: true }, "node_modules/left-pad": {}, "node_modules/fsevents": { optional: true } } }));
	expect(lockClosureGaps(dir, "package-lock.json")).toEqual(["node_modules/jest", "node_modules/left-pad"]);
	expect(lockClosureGaps(dir, "package-lock.json", true)).toEqual(["node_modules/left-pad"]);
	// npm omits dev dependencies under NODE_ENV=production; pnpm installs them anyway, so they stay required there.
	expect(installOmitsDev("package-lock.json", { NODE_ENV: "production" })).toBe(true);
	expect(installOmitsDev("package-lock.json", { npm_config_omit: "optional dev" })).toBe(true);
	expect(installOmitsDev("pnpm-lock.yaml", { NODE_ENV: "production" })).toBe(false);
	expect(installOmitsDev("pnpm-lock.yaml", { npm_config_production: "true" })).toBe(true);
	expect(installOmitsDev("package-lock.json", {})).toBe(false);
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
/** A fixture in a dir this test process owns: pid and process_start name this run's producer (a library caller). */
function ownFixture(label: string, body = "FIXTURE-OK\n"): string {
	const dir = ownedTmp(label, { root: base }).path;
	writeFileSync(join(dir, "manifest.json"), body);
	return join(dir, "manifest.json");
}
/**
 * A fixture in a dir whose owner record names `owner` (for `omp-kit scratch new` that is the CLI's own short-lived pid,
 * so dead), and whose .users registry lists `users`, as `omp-kit scratch use DIR --pid PRODUCER` writes it.
 */
async function scratchFixture(label: string, owner: { pid: number; start: string }, users: { pid: number; start: string }[] = []): Promise<string> {
	const dir = join(base, `${label}.${owner.pid}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, ".owner"), `pid=${owner.pid}\nlabel=${label}\nrepo=${base}\nprocess_start=${owner.start}\ncreated_at=${new Date().toISOString()}\nargv0=/bin/sleep\n`);
	if (users.length > 0) writeFileSync(join(dir, ".users"), JSON.stringify({ version: 1, users }));
	writeFileSync(join(dir, "manifest.json"), "FIXTURE-OK\n");
	return join(dir, "manifest.json");
}
async function liveIncarnation(pid: number): Promise<{ pid: number; start: string }> {
	return { pid, start: (await incarnation(pid))!.start };
}
/** A live process that did not start this run (a child of the test, not an ancestor): its pid arrives on stdout. */
async function liveProcess(): Promise<{ pid: number; stop: () => Promise<void> }> {
	const abort = new AbortController();
	let line = "";
	const pid = Promise.withResolvers<number>();
	const done = run(["sh", "-c", "echo $$; exec sleep 60"], {
		deadline_s: fixtureDeadlineS(120), signal: abort.signal,
		on_output: (stream, chunk) => {
			if (stream !== "stdout") return;
			line += new TextDecoder().decode(chunk);
			if (line.includes("\n")) pid.resolve(Number.parseInt(line, 10));
		},
	});
	// Rejecting after the pid resolved is a no-op; before it, the helper fails instead of hanging.
	const ended = done.then(result => pid.reject(new Error(`the live process exited before printing its pid (rc ${result.rc})`)), (error: unknown) => pid.reject(error));
	const stop = async () => {
		abort.abort();
		await ended;
	};
	return { pid: await pid.promise, stop };
}
/** The pid of a process that has already exited. */
async function exitedPid(): Promise<number> {
	return Number.parseInt(new TextDecoder().decode((await run(["sh", "-c", "echo $$"], { deadline_s: fixtureDeadlineS(30) })).stdout), 10);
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
	const other = await liveProcess();
	try {
		// Owned and used by a live process that did not start this run.
		const otherRun = await liveIncarnation(other.pid);
		const path = await scratchFixture("other-run", otherRun, [otherRun]);
		const br = fakeBr(inReview(TRACE_BOXES));
		const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, dryRun: true, inputs: [{ name: "CFS_TRACE_FIXTURE_FILE", path }] });
		expect(res.code, res.log).toBe("ENVIRONMENT");
		expect(res.replays.map(r => [r.letter, r.pass]), res.log).toEqual([["a", null], ["b", true]]);
		expect(res.replays[0]!.detail).toContain("is not bound to this run's producer");
		// A producer naming a process outside this run's ancestry is refused before any file is read.
		const declared = [{ name: "CFS_TRACE_FIXTURE_FILE", neededBy: "trace-box" }];
		expect(await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path }, declared, { producerPid: other.pid, selfPid: process.pid, run: defaultRunner }))
			.toEqual({ refused: `producer pid ${other.pid} did not start this verify run` });
	} finally {
		await other.stop();
	}
});

test("fixture-bound: a scratch dir the producer registered with scratch use binds it; an older file in it does not", async () => {
	const declared = [{ name: "CFS_TRACE_FIXTURE_FILE", neededBy: "trace-box" }];
	const deps = { producerPid: process.pid, selfPid: process.pid, run: defaultRunner };
	const deadCli = { pid: await exitedPid(), start: "Thu Jan  1 00:00:00 2026" };
	// `scratch new` recorded its own exited pid; `scratch use --pid` registered the producer.
	const used = await scratchFixture("used-run", deadCli, [await liveIncarnation(process.pid)]);
	const admitted = await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: used }, declared, deps);
	expect("admitted" in admitted, JSON.stringify(admitted)).toBe(true);
	// Without the registration the same dir names only the dead CLI: another run's input.
	const unused = await scratchFixture("unused-run", { pid: deadCli.pid + 100000, start: deadCli.start });
	expect(await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: unused }, declared, deps)).toMatchObject({ refused: expect.stringContaining("is not bound to this run's producer") });
	// One produced input feeds one replay: the same producer offering it to a second run is refused.
	expect(await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: used }, declared, deps)).toMatchObject({ refused: expect.stringContaining("was already consumed by an earlier verify run") });
	// A file older than the producer is a previous run's leftover, even in a dir the producer now uses.
	const older = await scratchFixture("older-run", { pid: deadCli.pid + 200000, start: deadCli.start }, [await liveIncarnation(process.pid)]);
	utimesSync(older, new Date("2020-01-01T00:00:00Z"), new Date("2020-01-01T00:00:00Z"));
	expect(await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: older }, declared, deps)).toMatchObject({ refused: expect.stringContaining("was written before its producer started") });
});

test("fixture-bound: an input whose producer exited, or whose bytes changed, is no longer bound", async () => {
	const declared = [{ name: "CFS_TRACE_FIXTURE_FILE", neededBy: "trace-box" }];
	const deps = { producerPid: process.pid, selfPid: process.pid, run: defaultRunner };
	const own = await admitRunInput({ name: "CFS_TRACE_FIXTURE_FILE", path: ownFixture("recheck-fixture") }, declared, deps);
	if (!("admitted" in own)) throw new Error(own.refused);
	expect(await recheckRunInput(own.admitted)).toBeNull();
	writeFileSync(own.admitted.path, "FIXTURE-EDITED\n");
	expect(await recheckRunInput(own.admitted)).toContain("changed after admission");
	// A producer that exits after admission: its incarnation, once live, is probed dead.
	const producer = await liveProcess();
	writeFileSync(own.admitted.path, "FIXTURE-OK\n");
	const bound = { ...own.admitted, producer: await liveIncarnation(producer.pid), sha256: createHash("sha256").update("FIXTURE-OK\n").digest("hex") };
	expect(await recheckRunInput(bound)).toBeNull();
	await producer.stop();
	expect(await recheckRunInput(bound)).toContain(`its producer pid ${producer.pid} is dead`);
	expect(await admitRunInput({ name: "OTHER_INPUT", path: own.admitted.path }, declared, deps)).toEqual({ refused: "OTHER_INPUT is not declared in the export's .omp/verify-inputs.json" });
});

test("fixture-bound: a malformed declaration is the export's named defect", () => {
	const dir = join(base, "bad-declaration");
	mkdirSync(join(dir, ".omp"), { recursive: true });
	writeFileSync(join(dir, ".omp", "verify-inputs.json"), JSON.stringify({ inputs: [{ name: "lower_case", needed_by: "x" }] }));
	const parsed = readDeclaredInputs(dir);
	expect(parsed.ok).toBe(false);
	expect(!parsed.ok && parsed.detail).toContain("VERIFY_INPUTS_INVALID");
	// A declaration may not take a name the replay or its tools own, since every declared name is removed from boxes.
	for (const owned of ["PATH", "BASH_ENV", "NODE_OPTIONS"]) {
		writeFileSync(join(dir, ".omp", "verify-inputs.json"), JSON.stringify({ inputs: [{ name: owned, needed_by: "x" }] }));
		expect(readDeclaredInputs(dir)).toEqual({ ok: false, detail: `VERIFY_INPUTS_INVALID: .omp/verify-inputs.json names ${owned}, which the replay or its tools own` });
	}
	expect(readDeclaredInputs(join(base, "no-such-project"))).toEqual({ ok: true, inputs: [] });
});

test("fixture-bound: the CLI refuses a malformed or repeated --input before any work", async () => {
	const cli = join(import.meta.dir, "..", "..", "src", "cli.ts");
	for (const [args, message] of [
		[["--input", "NOEQUALS"], "--input needs NAME=PATH"],
		[["--input", "A=/x", "--input", "A=/y"], "--input names A more than once"],
		[["--input", "A=/x", "--live-readback"], "--input applies only to an exact-export replay"],
	] as const) {
		const r = await run(["bun", cli, "verify", "kit-x", "--export", "deadbeef", ...args, "--json"], { cwd: base, deadline_s: fixtureDeadlineS(30), env: { ...process.env } as Record<string, string> });
		const out = JSON.parse(new TextDecoder().decode(r.stdout)) as { errors?: { code: string; message: string }[] };
		expect(r.rc).toBe(2);
		expect(out.errors?.[0]).toMatchObject({ code: "INVALID_FLAG", message: expect.stringContaining(message) });
	}
});

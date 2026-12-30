import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { acquireReleaseLease, inspectReleaseLease, ReleaseLeaseError, releaseLeasePath } from "../../src/release-lease.ts";
import { commandPorts, runReleaseCut, type ReleaseCommandPlan } from "../../src/release-controller.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { fixtureGit } from "./lib/fixture-git.ts";

// AUTORELEASE1 slice 1: the fixture owns every command, so no live signing key,
// no hosted CI and no published release is touched. Git is real (the selection
// must read a real first-parent walk); qualify, sign, publish, the green/released
// verdicts and the version metadata are stub executables that record their argv.
const CLI = resolve(import.meta.dir, "../../src/cli.ts");
const scratch = ownedTmp("autorelease-slice1");
const root = scratch.path;
afterAll(() => scratch.cleanup());

const env = {
	PATH: process.env.PATH ?? "/usr/bin:/bin",
	HOME: root,
	LC_ALL: "C",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CEILING_DIRECTORIES: root,
};

/** A repository whose first-parent main holds `first`, `second`, `third`, oldest first. */
function fixtureRepo(name: string): { repo: string; shas: string[] } {
	const repo = join(root, name);
	mkdirSync(repo, { recursive: true });
	fixtureGit(repo, ["init", "--quiet"]);
	const shas: string[] = [];
	for (const subject of ["first", "second", "third"]) {
		writeFileSync(join(repo, "package.json"), `${JSON.stringify({ name, version: "0.2.200" }, null, 2)}\n`);
		writeFileSync(join(repo, `${subject}.txt`), `${subject}\n`);
		fixtureGit(repo, ["add", "--", "."]);
		fixtureGit(repo, ["commit", "--quiet", "-m", subject]);
		shas.push(fixtureGit(repo, ["rev-parse", "HEAD"]).stdout.trim());
	}
	return { repo, shas };
}

/** A stub command that records its argv and then exits `code`, optionally writing stdout or stderr. */
function stubScript(dir: string, name: string, code: 0 | 1, output: { stdout?: string; stderr?: string } = {}): string {
	const path = join(dir, `${name}.stub`);
	const lines = ["#!/bin/sh", `printf '%s\\n' "$*" >> "${join(dir, `${name}.log`)}"`];
	if (output.stdout !== undefined) lines.push(`printf '%s\\n' "${output.stdout}"`);
	if (output.stderr !== undefined) lines.push(`printf '%s\\n' "${output.stderr}" >&2`);
	lines.push(`exit ${code}`);
	writeFileSync(path, `${lines.join("\n")}\n`);
	chmodSync(path, 0o755);
	return path;
}

/** A stub verdict: exit 0 exactly when its `--sha` argument is listed. */
function listStub(dir: string, name: string, listed: readonly string[]): string {
	const path = join(dir, `${name}.stub`);
	writeFileSync(join(dir, `${name}.list`), listed.map(sha => `${sha}\n`).join(""));
	writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(dir, `${name}.log`)}"\ngrep -qx -- "$2" "${join(dir, `${name}.list`)}"\n`);
	chmodSync(path, 0o755);
	return path;
}

function recorded(dir: string, name: string): string[] {
	const path = join(dir, `${name}.log`);
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").split("\n").filter(line => line !== "");
}

test("(a) the newest green unreleased main commit is qualified once, signed and published; a red base is refused", async () => {
	const { repo, shas } = fixtureRepo("cut");
	const [oldest, middle, newest] = shas as [string, string, string];
	const dir = join(root, "cut-stubs");
	mkdirSync(dir, { recursive: true });
	// The newest commit is red on hosted CI; the middle one is green and unreleased; the oldest shipped.
	const plan: ReleaseCommandPlan = {
		green: ["sh", listStub(dir, "green", [oldest, middle]), "--sha", "%sha%"],
		released: ["sh", listStub(dir, "released", [oldest]), "--sha", "%sha%"],
		version: ["sh", stubScript(dir, "version", 0, { stdout: "9.9.9" })],
		qualify: ["sh", stubScript(dir, "qualify", 0), "--sha", "%sha%"],
		sign: ["sh", stubScript(dir, "sign", 0), "--sha", "%sha%", "--version", "%version%"],
		publish: ["sh", stubScript(dir, "publish", 0), "--sha", "%sha%", "--version", "%version%"],
	};
	const ports = commandPorts({ repo, plan, env, deadlineS: fixtureDeadlineS(10) });
	const cut = await runReleaseCut({ repo, issuer: "FixtureService", leaseTtlMs: 600_000, maxCandidates: 10, ports });
	expect(cut).toMatchObject({ kind: "cut", sha: middle, version: "9.9.9" });
	expect(cut.kind === "cut" && cut.qualified.ok).toBe(true);
	expect(recorded(dir, "green")).toEqual([`--sha ${newest}`, `--sha ${middle}`]);
	expect(recorded(dir, "qualify")).toEqual([`--sha ${middle}`]);
	expect(recorded(dir, "sign")).toEqual([`--sha ${middle} --version 9.9.9`]);
	expect(recorded(dir, "publish")).toEqual([`--sha ${middle} --version 9.9.9`]);
	// The lease is released before the cut returns.
	expect(inspectReleaseLease({ repo }).state).toBe("absent");

	// A red base: the same selection, but the one qualification fails, so nothing is signed or published.
	const redDir = join(root, "cut-red-stubs");
	mkdirSync(redDir, { recursive: true });
	const redPlan: ReleaseCommandPlan = {
		...plan,
		green: ["sh", listStub(redDir, "green", shas), "--sha", "%sha%"],
		released: ["sh", listStub(redDir, "released", [oldest]), "--sha", "%sha%"],
		qualify: ["sh", stubScript(redDir, "qualify", 1, { stderr: "main-role suite failed" }), "--sha", "%sha%"],
		sign: ["sh", stubScript(redDir, "sign", 0), "--sha", "%sha%", "--version", "%version%"],
		publish: ["sh", stubScript(redDir, "publish", 0), "--sha", "%sha%", "--version", "%version%"],
	};
	const refused = await runReleaseCut({
		repo, issuer: "FixtureService", leaseTtlMs: 600_000, maxCandidates: 10,
		ports: commandPorts({ repo, plan: redPlan, env, deadlineS: fixtureDeadlineS(10) }),
	});
	expect(refused).toMatchObject({ kind: "refused", code: "RELEASE_BASE_RED" });
	expect(recorded(redDir, "qualify")).toEqual([`--sha ${newest}`]);
	expect(recorded(redDir, "sign")).toEqual([]);
	expect(recorded(redDir, "publish")).toEqual([]);
}, fixtureDeadlineS(30) * 1000);

test("(b) a second issuer is refused while the release lease is held", async () => {
	const { repo, shas } = fixtureRepo("lease");
	const holder = acquireReleaseLease({ repo, issuer: "HoldingService", ttlMs: 600_000 });
	expect(releaseLeasePath({ repo }).startsWith(join(repo, ".git", "omp-kit"))).toBe(true);
	const dir = join(root, "lease-stubs");
	mkdirSync(dir, { recursive: true });
	const plan: ReleaseCommandPlan = {
		green: ["sh", listStub(dir, "green", shas), "--sha", "%sha%"],
		released: ["sh", listStub(dir, "released", []), "--sha", "%sha%"],
		version: ["sh", stubScript(dir, "version", 0, { stdout: "9.9.9" })],
		qualify: ["sh", stubScript(dir, "qualify", 0), "--sha", "%sha%"],
		sign: ["sh", stubScript(dir, "sign", 0), "--sha", "%sha%", "--version", "%version%"],
		publish: ["sh", stubScript(dir, "publish", 0), "--sha", "%sha%", "--version", "%version%"],
	};
	let refusedAcquire: unknown;
	try {
		acquireReleaseLease({ repo, issuer: "SecondService", ttlMs: 600_000 });
	} catch (error) {
		refusedAcquire = error;
	}
	expect(refusedAcquire).toBeInstanceOf(ReleaseLeaseError);
	expect((refusedAcquire as ReleaseLeaseError).code).toBe("RELEASE_LEASE_HELD");
	const outcome = await runReleaseCut({
		repo, issuer: "SecondService", leaseTtlMs: 600_000, maxCandidates: 10,
		ports: commandPorts({ repo, plan, env, deadlineS: fixtureDeadlineS(10) }),
	});
	expect(outcome).toMatchObject({ kind: "refused", code: "RELEASE_LEASE_HELD" });
	expect(recorded(dir, "qualify")).toEqual([]);
	expect(recorded(dir, "sign")).toEqual([]);
	expect(recorded(dir, "publish")).toEqual([]);
	// The live lease still names its first holder, and only that holder can end it.
	expect(inspectReleaseLease({ repo })).toMatchObject({ state: "live", record: { issuer: "HoldingService" } });
	expect(holder.release()).toBe("RELEASED");
	expect(inspectReleaseLease({ repo }).state).toBe("absent");
}, fixtureDeadlineS(30) * 1000);

test("(c) control: the kit binary runs", async () => {
	const result = await runFixtureAsync(["bun", CLI, "--version"], { cwd: root, env, floor_s: 10 });
	expect(result.rc).toBe(0);
	expect(new TextDecoder().decode(result.stdout).trim()).toMatch(/^omp-kit \S+$/);
}, fixtureDeadlineS(30) * 1000);

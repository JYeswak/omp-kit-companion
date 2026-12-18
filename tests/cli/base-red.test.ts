// BASERED1 (ompkit-mcbyb): the pre-push fresh gate refuses a candidate only for an affected test the
// CANDIDATE turned red. One suite already red on main (RELEASE_ROLE_DRIFT: release-verdict-reuse.test.sh
// fails identically at the unmodified tip because `br` is not on the qualification PATH) holds every
// unrelated candidate whose affected set reaches it. Each failing test is re-run on an exact export of
// the base commit: BASE_RED (already red there) is named and does not refuse; TURNED_RED and
// BASE_UNKNOWN refuse.
//
// The last tests run the real module as the gate runs it, on a two-commit repository, so the refusal and
// the excuse are proved on the path a push actually takes rather than on a copy of the classification.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync, type RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import {
	classifyBaseRed,
	classifyOutcome,
	exportBaseTree,
	formatRow,
	formatSummary,
	runnerFor,
	summarize,
	type BaseRunOutcome,
} from "../../scripts/base-red.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(REPO_ROOT, "scripts", "base-red.ts");

const text = (value: unknown): string =>
	typeof value === "string" ? value : Buffer.from(value as Uint8Array).toString("utf8");

const baseEnv = (): Record<string, string> => {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	return env;
};

describe("BASERED1 classification", () => {
	test("a base that completes green marks the suite TURNED_RED", () => {
		expect(classifyOutcome("tests/a.test.sh", { status: "ran", rc: 0 }))
			.toMatchObject({ verdict: "TURNED_RED", baseRc: 0 });
	});

	test("a base that completes red marks the suite BASE_RED with its status", () => {
		expect(classifyOutcome("tests/a.test.sh", { status: "ran", rc: 7 }))
			.toMatchObject({ verdict: "BASE_RED", baseRc: 7 });
	});

	test("an unreadable base is BASE_UNKNOWN, never a BASE_RED excuse", () => {
		for (const unreadable of [
			{ status: "unavailable", reason: "missing_at_base" },
			{ status: "unavailable", reason: "base_run_timeout" },
			{ status: "ran", rc: Number.NaN },
		] as const) {
			expect(classifyOutcome("tests/a.test.sh", unreadable).verdict).toBe("BASE_UNKNOWN");
		}
	});

	test("ALLOW only when every failing test is already red at the base", () => {
		const rows = classifyBaseRed(["a.sh", "b.sh"], () => ({ status: "ran", rc: 1 }));
		expect(summarize(rows).verdict).toBe("ALLOW");
		const mixed = classifyBaseRed(["a.sh", "b.sh"], (path) =>
			path === "a.sh" ? { status: "ran", rc: 1 } : { status: "ran", rc: 0 });
		const summary = summarize(mixed);
		expect(summary.verdict).toBe("TURNED_RED");
		expect(summary.named).toEqual(["a.sh"]);
		expect(summary.turnedRed).toEqual(["b.sh"]);
	});

	test("no verdict is unknown and no failing test is dropped", () => {
		const inputs = ["a.sh", "b.test.ts", "c.py"];
		// A matrix of everything a base run can report, including the shapes a mutation that softened
		// BASE_UNKNOWN into BASE_RED would have to swallow.
		const outcomes: BaseRunOutcome[] = [
			{ status: "ran", rc: 0 },
			{ status: "ran", rc: 1 },
			{ status: "ran", rc: 127 },
			{ status: "ran", rc: Number.NaN },
			{ status: "ran", rc: Number.POSITIVE_INFINITY },
			{ status: "unavailable", reason: "" },
			{ status: "unavailable", reason: "archive_timeout" },
		];
		for (const one of outcomes) {
			const rows = classifyBaseRed(inputs, () => one);
			expect(rows).toHaveLength(inputs.length);
			expect(rows.map((row) => row.path)).toEqual(inputs);
			for (const row of rows) {
				expect(["BASE_RED", "TURNED_RED", "BASE_UNKNOWN"]).toContain(row.verdict);
				expect(formatRow(row)).toMatch(/^(BASE_RED|TURNED_RED|BASE_UNKNOWN) /);
			}
			// Only a completed base run with a non-zero integer status is an excuse; everything else refuses.
			const excusable = one.status === "ran" && Number.isInteger(one.rc) && one.rc !== 0;
			expect(summarize(rows).verdict === "ALLOW").toBe(excusable);
		}
		expect(formatSummary(summarize(classifyBaseRed(inputs, () => ({ status: "ran", rc: 1 })))))
			.toBe("BASERED-SUMMARY named=3 turned=0 unknown=0 verdict=ALLOW");
	});
});

describe("BASERED1 runner mapping", () => {
	test("a test path maps to the runner suite-metrics would use, and an unknown path to none", () => {
		expect(runnerFor("tests/a.test.ts")).toEqual(["bun", "--config=/dev/null", "test", "--timeout=120000", "./tests/a.test.ts"]);
		expect(runnerFor("tests/a.test.sh")).toEqual(["sh", "tests/a.test.sh"]);
		expect(runnerFor("tests/a_test.py")).toEqual(["python3", "-B", "tests/a_test.py"]);
		expect(runnerFor("notes.md")).toBeNull();
	});
});

interface Fixture {
	dir: string;
	repo: string;
	base: string;
	list: string;
}

const scratch: OwnedTmp[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) dir.cleanup(); });

function fixtureGit(repo: string, ...args: string[]): RunResult {
	return runSync(["git", ...args], { cwd: repo, env: baseEnv(), deadline_s: fixtureDeadlineS(60) });
}

/** A repository whose base reddens one suite; the candidate keeps it red, turns a green suite red, and adds a new red suite. */
function makeFixture(): Fixture {
	const owned = ownedTmp("base-red");
	scratch.push(owned);
	const repo = join(owned.path, "repo");
	const hooks = join(owned.path, "empty-hooks");
	mkdirSync(repo, { recursive: true });
	mkdirSync(hooks, { recursive: true });
	const hooksArgs = ["-c", `core.hooksPath=${hooks}`];
	expect(fixtureGit(repo, "init", "-b", "main", "-q").rc).toBe(0);
	expect(fixtureGit(repo, "config", "user.name", "t").rc).toBe(0);
	expect(fixtureGit(repo, "config", "user.email", "t@t").rc).toBe(0);
	mkdirSync(join(repo, "tests"), { recursive: true });
	writeFileSync(join(repo, "tests", "always-red.test.sh"), "#!/bin/sh\nexit 1\n");
	writeFileSync(join(repo, "tests", "always-green.test.sh"), "#!/bin/sh\nexit 0\n");
	expect(fixtureGit(repo, ...hooksArgs, "add", ".").rc).toBe(0);
	expect(fixtureGit(repo, ...hooksArgs, "commit", "-qm", "base").rc).toBe(0);
	const base = text(fixtureGit(repo, "rev-parse", "HEAD").stdout).trim();
	writeFileSync(join(repo, "tests", "always-green.test.sh"), "#!/bin/sh\nexit 1\n");
	writeFileSync(join(repo, "tests", "added.test.sh"), "#!/bin/sh\nexit 1\n");
	expect(fixtureGit(repo, ...hooksArgs, "add", ".").rc).toBe(0);
	expect(fixtureGit(repo, ...hooksArgs, "commit", "-qm", "candidate").rc).toBe(0);
	return { dir: owned.path, repo, base, list: join(owned.path, "failing.txt") };
}

/** Run the real CLI against a fixture; the base is the fixture's own commit unless a test overrides it. */
function runBaseRed(f: Fixture, failing: string[], base = f.base): { rc: number | null; out: string } {
	writeFileSync(f.list, failing.join("\n") + "\n");
	const done = runSync(
		["bun", SCRIPT, "--repo", f.repo, "--base", base, "--work-dir", join(f.dir, "work"), "--failing-file", f.list],
		{ cwd: f.dir, env: baseEnv(), deadline_s: fixtureDeadlineS(120) },
	);
	return { rc: done.rc, out: text(done.stdout) + text(done.stderr) };
}

test("a suite already red at the base is excused (exit 0), and the base export is real", () => {
	const f = makeFixture();
	expect(exportBaseTree(f.repo, f.base, join(f.dir, "export")).ok).toBe(true);
	const result = runBaseRed(f, ["tests/always-red.test.sh"]);
	expect(result.out).toContain("BASE_RED tests/always-red.test.sh");
	expect(result.out).toContain("verdict=ALLOW");
	expect(result.rc).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("a suite the candidate turned red and a suite the base cannot judge both refuse", () => {
	const f = makeFixture();
	const result = runBaseRed(f, [
		"tests/always-red.test.sh",
		"tests/always-green.test.sh",
		"tests/added.test.sh",
	]);
	expect(result.out).toContain("BASE_RED tests/always-red.test.sh");
	expect(result.out).toContain("TURNED_RED tests/always-green.test.sh");
	expect(result.out).toContain("BASE_UNKNOWN tests/added.test.sh");
	expect(result.out).toContain("unknown=1");
	expect(result.out).toContain("verdict=TURNED_RED");
	expect(result.rc).not.toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("an unreadable base is BASE_UNKNOWN for every failing test and refuses", () => {
	const f = makeFixture();
	const result = runBaseRed(f, ["tests/always-red.test.sh"], "0000000000000000000000000000000000000000");
	expect(result.out).toContain("BASE_UNKNOWN tests/always-red.test.sh");
	expect(result.out).toContain("verdict=BASE_UNKNOWN");
	expect(result.rc).not.toBe(0);
}, fixtureDeadlineS(120) * 1000);

import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkRegistry, gate, readJunit, rerunArguments, type QuarantineEntry } from "../../scripts/test-quarantine.ts";

const script = resolve(import.meta.dir, "../../scripts/test-quarantine.ts");
const TODAY = "2026-10-19";
const FAILING = "fixture.test.ts::flaky group > intermittent";
const PASSING = "fixture.test.ts::steady";
let temp = "";
let junit = "";
let counter = "";

function entry(overrides: Partial<QuarantineEntry> = {}): QuarantineEntry {
	return {
		test: FAILING, category: "FLAKE-TIMING", owner: "CIFlake", bead: "ompkit-v66l.27.2",
		quarantined: "2026-10-15", expires: "2026-10-29", evidence: ["39160166236"],
		repro: "bun test ./fixture.test.ts", reason: "fixture flake", remove_when: "green on 20 consecutive push runs", ...overrides,
	};
}
const registry = (...entries: QuarantineEntry[]) => JSON.stringify({ schema_version: 1, entries });
function cli(args: string[], entries: QuarantineEntry[]) {
	const file = join(temp, `registry-${Math.random().toString(36).slice(2)}.json`);
	writeFileSync(file, registry(...entries));
	const [mode, ...rest] = args;
	const summaryPath = join(temp, `summary-${Math.random().toString(36).slice(2)}.md`);
	const separator = rest.indexOf("--");
	if (separator >= 0) rest.splice(separator, 0, "--summary", summaryPath);
	else rest.push("--summary", summaryPath);
	const child = Bun.spawnSync([process.execPath, script, mode!, "--file", file, "--today", TODAY, ...rest], { cwd: temp, stdout: "pipe", stderr: "pipe" });
	return { code: child.exitCode, out: child.stdout.toString() + child.stderr.toString(), summary: existsSync(summaryPath) ? readFileSync(summaryPath, "utf8") : "" };
}

// A real bun JUnit report: one passing test and one failing test inside a describe block.
beforeAll(() => {
	temp = ownedTmp("omp-kit-quarantine").path;
	counter = join(temp, "executions.log");
	writeFileSync(join(temp, "fixture.test.ts"), [
		'import { appendFileSync } from "node:fs";',
		'import { describe, expect, test } from "bun:test";',
		`appendFileSync(${JSON.stringify(counter)}, "ran\\n");`,
		'test("steady", () => expect(1).toBe(1));',
		'describe("flaky group", () => { test("intermittent", () => expect(1).toBe(2)); });',
		"",
	].join("\n"));
	junit = join(temp, "fixture.xml");
	const child = Bun.spawnSync([process.execPath, "test", "./fixture.test.ts", "--reporter=junit", `--reporter-outfile=${junit}`], { cwd: temp, stdout: "pipe", stderr: "pipe" });
	expect(child.exitCode).toBe(1);
});
afterAll(() => { if (temp) rmSync(temp, { recursive: true, force: true }); });

test("the committed registry is well formed and holds no expired entry", () => {
	const child = Bun.spawnSync([process.execPath, script, "check"], { stdout: "pipe", stderr: "pipe" });
	expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0);
});

test("planted: an entry past its expiry fails the check; inside its window it passes", () => {
	expect(cli(["check"], [entry()])).toMatchObject({ code: 0 });
	const expired = cli(["check"], [entry({ quarantined: "2026-10-01", expires: "2026-10-14" })]);
	expect(expired.code).toBe(1);
	expect(expired.out).toContain(`${FAILING}: EXPIRED 5d ago (bead ompkit-v66l.27.2, owner CIFlake)`);
	// The expiry day itself is still inside the window; the next day is not.
	expect(cli(["check"], [entry({ quarantined: "2026-10-05", expires: TODAY })]).code).toBe(0);
});

test("expiry-warning: warns three days before expiry naming the entry test and owner", () => {
	const threeDays = cli(["check"], [entry({ quarantined: "2026-10-10", expires: "2026-10-22" })]);
	expect(threeDays.code, threeDays.out).toBe(0);
	expect(threeDays.out).toContain(`WARNING ${FAILING}: expires in 3d (bead ompkit-v66l.27.2, owner CIFlake)`);
	expect(threeDays.out).not.toContain("EXPIRED");
	// Four days out is still quiet.
	const fourDays = cli(["check"], [entry({ quarantined: "2026-10-10", expires: "2026-10-23" })]);
	expect(fourDays.code, fourDays.out).toBe(0);
	expect(fourDays.out).not.toContain("WARNING");
	// The gate output carries the same named warning while staying green.
	const cases = readJunit(readFileSync(junit, "utf8"));
	const early = gate(checkRegistry(registry(entry({ quarantined: "2026-10-10", expires: "2026-10-22" })), TODAY), cases, 1);
	expect(early.exitCode, early.lines.join("\n")).toBe(0);
	expect(early.lines).toContain(`WARNING ${FAILING}: expires in 3d (bead ompkit-v66l.27.2, owner CIFlake); fix it or refresh the evidence`);
});

test("planted-expiry-warning: a synthetic entry expiring in two days warns before EXPIRED", () => {
	const twoDays = cli(["check"], [entry({ quarantined: "2026-10-10", expires: "2026-10-21" })]);
	expect(twoDays.code, twoDays.out).toBe(0);
	expect(twoDays.out).toContain(`WARNING ${FAILING}: expires in 2d (bead ompkit-v66l.27.2, owner CIFlake)`);
	expect(twoDays.out).not.toContain("EXPIRED");
	// The day after expiry still fails.
	const after = cli(["check"], [entry({ quarantined: "2026-10-08", expires: "2026-10-18" })]);
	expect(after.code).toBe(1);
	expect(after.out).toContain(`${FAILING}: EXPIRED 1d ago (bead ompkit-v66l.27.2, owner CIFlake)`);
	expect(after.out).not.toContain("WARNING");
});

test("expiry-warning: entries missing an owner are refused and emit no warning", () => {
	const missing = cli(["check"], [{ ...entry({ quarantined: "2026-10-10", expires: "2026-10-21" }), owner: "" }]);
	expect(missing.code).toBe(1);
	expect(missing.out).toContain(`${FAILING}: missing owner`);
	expect(missing.out).not.toContain("WARNING");
});

test("entries without evidence, bead, exit condition or a bounded window are refused", () => {
	const errors = (value: unknown) => checkRegistry(JSON.stringify({ schema_version: 1, entries: [value] }), TODAY).errors;
	expect(errors(entry({ expires: "2026-10-30" }))).toEqual([`${FAILING}: quarantine window 15d exceeds 14d`]);
	expect(errors({ ...entry(), bead: "" })[0]).toContain("missing bead");
	expect(errors({ ...entry(), remove_when: " " })[0]).toContain("missing remove_when");
	expect(errors(entry({ evidence: [] }))[0]).toContain("evidence must list the CI runs");
	expect(errors(entry({ category: "FLAKE-WHATEVER" as QuarantineEntry["category"] }))[0]).toContain("category must be one of");
	expect(errors(entry({ quarantined: "2026-10-20", expires: "2026-10-21" }))[0]).toContain("is after today");
	expect(errors(entry({ test: "intermittent" }))[0]).toContain("<file>::<describe> > <name>");
	expect(checkRegistry(registry(entry(), entry()), TODAY).errors).toEqual([`${FAILING}: duplicate entry`]);
	expect(checkRegistry("{}", TODAY).errors).toEqual(["quarantine registry needs schema_version 1 and an entries array"]);
});

test("bun's JUnit report names each case by file and describe path", () => {
	expect(readJunit(readFileSync(junit, "utf8"))).toEqual([
		{ id: PASSING, file: "fixture.test.ts", status: "pass" },
		{ id: FAILING, file: "fixture.test.ts", status: "fail" },
	]);
});

test("a quarantined failure still runs and is reported, but only it stops failing the step", () => {
	const cases = readJunit(readFileSync(junit, "utf8"));
	const bare = gate(checkRegistry(registry(), TODAY), cases, 1);
	expect(bare.exitCode).toBe(1);
	expect(bare.lines).toContain(`FAIL ${FAILING}`);

	const held = gate(checkRegistry(registry(entry()), TODAY), cases, 1);
	expect(held.exitCode, held.lines.join("\n")).toBe(0);
	expect(held.lines).toContain(`QUARANTINED-FAIL ${FAILING} (bead ompkit-v66l.27.2, expires 2026-10-29, repro: bun test ./fixture.test.ts)`);
	expect(held.report).toMatchObject({ ran: 2, failed: 1, quarantined_failures: [FAILING], unquarantined_failures: [] });

	// Quarantining the wrong test hides nothing.
	const wrong = gate(checkRegistry(registry(entry({ test: PASSING })), TODAY), cases, 1);
	expect(wrong.exitCode).toBe(1);
	expect(wrong.lines).toContain(`QUARANTINED-PASS ${PASSING} (remove when: green on 20 consecutive push runs)`);
	expect(wrong.lines).toContain(`FAIL ${FAILING}`);

	// An expired entry no longer holds its test, and fails the step by itself.
	const expired = gate(checkRegistry(registry(entry({ quarantined: "2026-10-01", expires: "2026-10-14" })), TODAY), cases, 1);
	expect(expired.exitCode).toBe(1);
	expect(expired.lines).toContain(`FAIL ${FAILING}`);
});

test("stale entries, unexplained bun failures and an empty report fail the gate", () => {
	const cases = readJunit(readFileSync(junit, "utf8"));
	const stale = gate(checkRegistry(registry(entry(), entry({ test: "fixture.test.ts::renamed away" })), TODAY), cases, 1);
	expect(stale.exitCode).toBe(1);
	expect(stale.lines).toContain("ERROR fixture.test.ts::renamed away: stale quarantine entry; its file ran but the test is gone");
	// An entry for a file this shard did not run is not stale.
	expect(gate(checkRegistry(registry(entry(), entry({ test: "other.test.ts::elsewhere" })), TODAY), cases, 1).exitCode).toBe(0);

	const passing = cases.filter(test => test.status === "pass");
	expect(gate(checkRegistry(registry(), TODAY), passing, 0).exitCode).toBe(0);
	const crashed = gate(checkRegistry(registry(), TODAY), passing, 1);
	expect(crashed.exitCode).toBe(1);
	expect(crashed.lines).toContain("ERROR bun test exited 1 but no testcase failed (crash, load error or hook failure outside a test)");
	expect(gate(checkRegistry(registry(), TODAY), [], 0).exitCode).toBe(1);
});

function executions(marker: string): number {
	return existsSync(join(temp, marker)) ? Number(readFileSync(join(temp, marker), "utf8")) : 0;
}

test("a quarantined failure is excused without a second try; a real failure runs twice and stays red", () => {
	const before = readFileSync(counter, "utf8").split("\n").filter(Boolean).length;
	const junitPath = join(temp, "run-junit.xml");
	const reportPath = join(temp, "run-report.json");
	const held = cli(["run", "--junit", junitPath, "--report", reportPath, "--", "bun", "test", "./fixture.test.ts"], [entry()]);
	expect(held.code, held.out).toBe(0);
	expect(held.out).toContain(`QUARANTINED-FAIL ${FAILING}`);
	expect(held.summary).toBe("");
	expect(existsSync(junitPath)).toBe(true);
	expect(readFileSync(counter, "utf8").split("\n").filter(Boolean).length - before).toBe(1);

	const bare = cli(["run", "--junit", junitPath, "--report", reportPath, "--", "bun", "test", "./fixture.test.ts"], []);
	expect(bare.code).toBe(1);
	expect(bare.out).toContain("TWICE-FAILING fixture.test.ts: single rerun failed again.");
	expect(readFileSync(counter, "utf8").split("\n").filter(Boolean).length - before).toBe(3);
	const report = JSON.parse(readFileSync(reportPath, "utf8"));
	expect(report.status).toBe("FAIL");
	expect(report.twice_failing_files).toEqual(["fixture.test.ts"]);
	expect(report.flakes).toEqual([]);
});

test("RELFLAKE1 rerun arguments keep the first run's options and name only the failed file", () => {
	expect(rerunArguments(
		["./tests/cli", "./tests/fleet-guard", "--path-ignore-patterns=**/package-release.test.ts", "--timeout", "120000", "-t", "foo|bar", "--shard=2/4", "--timings=.github/core-test-timings.json"],
		"tests/cli/a.test.ts",
	)).toEqual([
		"tests/cli/a.test.ts",
		"--path-ignore-patterns=**/package-release.test.ts",
		"--timeout", "120000",
		"-t", "foo|bar",
	]);
});

test("planted RELFLAKE1: a one-time failure gets one rerun, turns green and is named a FLAKE with both outputs", () => {
	writeFileSync(join(temp, "once-flake.test.ts"), [
		'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
		'import { expect, test } from "bun:test";',
		'const p = "once-flake.attempt";',
		'const n = existsSync(p) ? Number(readFileSync(p, "utf8")) + 1 : 1;',
		'writeFileSync(p, String(n));',
		'console.error(`flaky attempt ${n}`);',
		'test("one-time failure", () => { expect(n).toBe(2); });',
		"",
	].join("\n"));
	const junitPath = join(temp, "once-flake.xml");
	const reportPath = join(temp, "once-flake-report.json");
	const result = cli(["run", "--junit", junitPath, "--report", reportPath, "--", "bun", "test", "./once-flake.test.ts"], []);
	expect(result.code, result.out).toBe(0);
	expect(executions("once-flake.attempt")).toBe(2);
	expect(result.out).toContain("FLAKE once-flake.test.ts: first run failed 1 test(s); single rerun passed.");
	const report = JSON.parse(readFileSync(reportPath, "utf8"));
	expect(report.status).toBe("PASS");
	expect(report.unquarantined_failures).toEqual([]);
	expect(report.first_run_unquarantined_failures).toEqual(["once-flake.test.ts::one-time failure"]);
	expect(report.reruns.map((row: { outcome: string }) => row.outcome)).toEqual(["flake"]);
	const flake = report.flakes[0];
	expect(flake).toMatchObject({ file: "once-flake.test.ts", first_fail_tests: 1, rerun: "pass" });
	expect(flake.failed_tests).toEqual(["once-flake.test.ts::one-time failure"]);
	expect(readFileSync(flake.first_output, "utf8")).toContain("flaky attempt 1");
	expect(readFileSync(flake.rerun_output, "utf8")).toContain("flaky attempt 2");
	expect(result.summary).toContain("FLAKE `once-flake.test.ts`");
	expect(result.summary).toContain(String(flake.first_output));
	expect(result.summary).toContain(String(flake.rerun_output));
});

test("planted RELFLAKE1: a real failure stays red after its one rerun and is named TWICE-FAILING with both outputs", () => {
	writeFileSync(join(temp, "always-red.test.ts"), [
		'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
		'import { expect, test } from "bun:test";',
		'const p = "always-red.attempt";',
		'const n = existsSync(p) ? Number(readFileSync(p, "utf8")) + 1 : 1;',
		'writeFileSync(p, String(n));',
		'console.error(`always attempt ${n}`);',
		'test("real failure", () => { expect(n).toBe(0); });',
		"",
	].join("\n"));
	const junitPath = join(temp, "always-red.xml");
	const reportPath = join(temp, "always-red-report.json");
	const result = cli(["run", "--junit", junitPath, "--report", reportPath, "--", "bun", "test", "./always-red.test.ts"], []);
	expect(result.code).toBe(1);
	expect(executions("always-red.attempt")).toBe(2);
	expect(result.out).toContain("TWICE-FAILING always-red.test.ts: single rerun failed again.");
	expect(result.out).not.toContain("FLAKE always-red.test.ts");
	const report = JSON.parse(readFileSync(reportPath, "utf8"));
	expect(report.status).toBe("FAIL");
	expect(report.twice_failing_files).toEqual(["always-red.test.ts"]);
	expect(report.flakes).toEqual([]);
	const rerun = report.reruns[0];
	expect(rerun.outcome).toBe("twice-failing");
	expect(readFileSync(report.first_run_output, "utf8")).toContain("always attempt 1");
	expect(readFileSync(rerun.output, "utf8")).toContain("always attempt 2");
	expect(result.summary).toContain("TWICE-FAILING `always-red.test.ts`");
	expect(result.summary).toContain(String(report.first_run_output));
	expect(result.summary).toContain(String(rerun.output));
});

test("planted RELFLAKE1: a test that fails first and skips itself on the rerun stays red", () => {
	writeFileSync(join(temp, "skip-second.test.ts"), [
		'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
		'import { expect, test } from "bun:test";',
		'const p = "skip-second.attempt";',
		'const n = existsSync(p) ? Number(readFileSync(p, "utf8")) + 1 : 1;',
		'writeFileSync(p, String(n));',
		'console.error(`skip-second attempt ${n}`);',
		'test.skipIf(n >= 2)("skips on its second run", () => { expect(n).toBe(0); });',
		"",
	].join("\n"));
	const junitPath = join(temp, "skip-second.xml");
	const reportPath = join(temp, "skip-second-report.json");
	const result = cli(["run", "--junit", junitPath, "--report", reportPath, "--", "bun", "test", "./skip-second.test.ts"], []);
	expect(result.code).toBe(1);
	expect(executions("skip-second.attempt")).toBe(2);
	expect(result.out).toContain("TWICE-FAILING skip-second.test.ts: the failed test did not run again (skips on its second run).");
	expect(result.out).not.toContain("FLAKE skip-second.test.ts");
	const report = JSON.parse(readFileSync(reportPath, "utf8"));
	expect(report.status).toBe("FAIL");
	expect(report.flakes).toEqual([]);
	expect(report.twice_failing_files).toEqual(["skip-second.test.ts"]);
	expect(report.reruns[0].reason).toContain("the failed test did not run again");
	expect(result.summary).toContain("TWICE-FAILING `skip-second.test.ts`: the failed test did not run again");
});

test("RELFLAKE1 flake list: counts a test's flakes over the trailing week and requires an owner after two", () => {
	const reportsDir = join(temp, "flakes-reports");
	mkdirSync(reportsDir, { recursive: true });
	const ledgerPath = join(temp, "flake-ledger.json");
	const outPath = join(temp, "flake-list.json");
	writeFileSync(ledgerPath, JSON.stringify({ schema: "omp-kit.test.flake_ledger.v1", window_days: 7, events: [
		{ at: "2026-10-15", run: "1", attempt: "1", workflow: "ci.yml", file: "fixture.test.ts", tests: [FAILING], first_fail_tests: 1 },
		{ at: "2026-10-10", run: "0", attempt: "1", workflow: "ci.yml", file: "fixture.test.ts", tests: ["fixture.test.ts::old > gone"], first_fail_tests: 1 },
	] }));
	writeFileSync(join(reportsDir, "quarantine-fast-1.json"), JSON.stringify({ schema: "omp-kit.test.quarantine_report.v1", today: TODAY, flakes: [
		{ file: "fixture.test.ts", first_fail_tests: 1, failed_tests: [FAILING], rerun: "pass", first_output: "first.log", rerun_output: "rerun.log" },
	] }));
	// TODAY is 2026-10-19: the 10-10 event is 9 days old and pruned; the 10-15 event is 4 days old and counts.
	const unowned = cli(["flakes", "--report-dir", reportsDir, "--ledger", ledgerPath, "--out", outPath, "--run", "2", "--workflow", "ci-long.yml", "--fail-owner-required"], []);
	expect(unowned.code).toBe(1);
	expect(unowned.out).toContain(`FLAKE-LIST ${FAILING} count=2 owner=NONE OWNER-REQUIRED`);
	expect(unowned.out).toContain("flake list: 1 test(s), 2 event(s) in the trailing 7d, 1 owner-required, FAIL");
	expect(unowned.out).toContain(`OWNER-REQUIRED ${FAILING}: two or more flakes in the trailing 7 days`);
	const list = JSON.parse(readFileSync(outPath, "utf8"));
	expect(list.owner_required).toEqual([FAILING]);
	expect(list.flakes).toEqual([{ test: FAILING, file: "fixture.test.ts", count: 2, owner: null, bead: null, expires: null, owner_required: true }]);
	expect(JSON.parse(readFileSync(ledgerPath, "utf8")).events.map((event: { run: string }) => event.run)).toEqual(["1", "2"]);
	// A live quarantine entry names the owner; the same two flakes then pass.
	const owned = cli(["flakes", "--report-dir", reportsDir, "--ledger", ledgerPath, "--out", outPath, "--run", "2", "--workflow", "ci-long.yml", "--fail-owner-required"], [entry()]);
	expect(owned.code, owned.out).toBe(0);
	expect(owned.out).toContain(`FLAKE-LIST ${FAILING} count=2 owner=CIFlake bead=ompkit-v66l.27.2 expires=2026-10-29`);
	expect(owned.summary).toContain("Flake list (trailing 7 days)");
	expect(JSON.parse(readFileSync(outPath, "utf8")).owner_required).toEqual([]);
});

test("planted RELFLAKE1: four failed files are a broad failure and get no second try", () => {
	for (let i = 0; i < 4; i++) {
		writeFileSync(join(temp, `broad-${i}.test.ts`), [
			'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
			'import { expect, test } from "bun:test";',
			`const p = "broad-${i}.attempt";`,
			'const n = existsSync(p) ? Number(readFileSync(p, "utf8")) + 1 : 1;',
			'writeFileSync(p, String(n));',
			`test("broad failure ${i}", () => { expect(n).toBe(2); });`,
			"",
		].join("\n"));
	}
	const junitPath = join(temp, "broad.xml");
	const reportPath = join(temp, "broad-report.json");
	const result = cli(["run", "--junit", junitPath, "--report", reportPath, "--", "bun", "test",
		"./broad-0.test.ts", "./broad-1.test.ts", "./broad-2.test.ts", "./broad-3.test.ts"], []);
	expect(result.code).toBe(1);
	for (let i = 0; i < 4; i++) expect(executions(`broad-${i}.attempt`)).toBe(1);
	expect(result.out).toContain("RERUN-SKIPPED: 4 failed files: more than 3 is a broad failure, no second try.");
	const report = JSON.parse(readFileSync(reportPath, "utf8"));
	expect(report.status).toBe("FAIL");
	expect([...report.failed_files].sort()).toEqual(["broad-0.test.ts", "broad-1.test.ts", "broad-2.test.ts", "broad-3.test.ts"]);
	expect(report.reruns).toEqual([]);
	expect(report.flakes).toEqual([]);
	expect(report.twice_failing_files).toEqual([]);
});

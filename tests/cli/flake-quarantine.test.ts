import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// FLAKEQUAR1 (ompkit-g8gu3): a failing file listed in tests/flake-quarantine.json stops failing the verdict only when
// its owner bead is open and this run's failing test names are among the flaky tests its evidence shows; every other
// failure still fails. Real producer runs on tiny committed bun suites make the store records; the store under test is
// the one FULL_SUITE_STORE names (the planted box swaps in the parent's copy).
const root = resolve(import.meta.dir, "../..");
const store = process.env.FULL_SUITE_STORE ?? join(root, "scripts/full-suite-verdict-store.py");
const scratch = ownedTmp("flake-quarantine").path;
afterAll(cleanupAllOwnedTmp);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// A tracker double: br show answers by bead id, the way the store reads owner beads (--br).
const fakeBr = join(scratch, "br");
writeFileSync(fakeBr, `#!/bin/sh
case "$2" in
ompkit-flk1) s=open ;;
ompkit-wip) s=in_progress ;;
ompkit-closed) s=closed ;;
*) echo '{"error":{"code":"ISSUE_NOT_FOUND"}}'; exit 3 ;;
esac
printf '[{"id":"%s","status":"%s"}]\\n' "$2" "$s"
`, { mode: 0o755 });
const env = { ...process.env, GIT_CEILING_DIRECTORIES: scratch, FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0" };
const cache = join(scratch, "cache");
const FILE = "tests/cli/f0.test.ts";
const BEAD = "ompkit-flk1";
const FLAKY = "flaky one";

function command(argv: string[], cwd: string) {
	return runFixture(argv, { cwd, env, floor_s: 120 });
}
function git(repo: string, ...args: string[]) {
	const result = command(["git", "-C", repo, ...args], repo);
	expect(decode(result.stderr)).toBe("");
	expect(result.rc).toBe(0);
	return decode(result.stdout).trim();
}
interface Fixture {
	repo: string;
	tree: string;
	record: string;
}
// A one-commit repo; file i holds one bun test per name in tests[i]. Every test fails on the file's first run, and on
// every run when alwaysFail, so the store records either a flake (failed, then passed on rerun) or a real FAIL.
function fixture(name: string, tests: string[][], alwaysFail: boolean, printed = ""): Fixture {
	const repo = join(scratch, name);
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	mkdirSync(join(repo, "scripts"));
	copyFileSync(join(root, "scripts/kitlib-tmp.sh"), join(repo, "scripts/kitlib-tmp.sh"));
	tests.forEach((names, i) => {
		const cases = names.map(label => `test(${JSON.stringify(label)}, () => { ${printed ? `console.log(${JSON.stringify(printed)}); ` : ""}expect(n).toBeGreaterThan(${alwaysFail ? 99 : 1}); });`).join("\n");
		writeFileSync(join(repo, `tests/cli/f${i}.test.ts`), `import { expect, test } from "bun:test";\nimport { existsSync, readFileSync, writeFileSync } from "node:fs";\nconst n = (existsSync("attempt-${i}") ? Number(readFileSync("attempt-${i}", "utf8")) : 0) + 1;\nwriteFileSync("attempt-${i}", String(n));\n${cases}\n`);
	});
	git(repo, "init", "-q", "--template=", "-b", "main");
	git(repo, "config", "user.email", "fixture@example.invalid");
	git(repo, "config", "user.name", "fixture");
	git(repo, "add", ".");
	git(repo, "commit", "-qm", "fixture [test]");
	const sha = git(repo, "rev-parse", "HEAD");
	const tree = git(repo, "rev-parse", "HEAD^{tree}");
	const before = new Set(existsSync(cache) ? readdirSync(cache) : []);
	command(["sh", join(root, "scripts/full-suite-verdict.sh"), "--repo", repo, "--commit", sha, "--judge-role", "main",
		"--archive-dir", repo, "--cache-dir", cache], root);
	const record = readdirSync(cache).find(file => file.endsWith(".json") && file.startsWith(tree) && !before.has(file));
	expect(record).toBeDefined();
	return { repo, tree, record: record! };
}
function read(f: Fixture, quarantine: unknown) {
	const list = join(scratch, `q-${Math.random().toString(36).slice(2)}.json`);
	writeFileSync(list, JSON.stringify(quarantine));
	const result = command(["python3", store, "require-pass", "--repo", f.repo, "--tree", f.tree, "--role", "main",
		"--judge-root", root, "--suite-root", f.repo, "--cache-dir", cache, "--quarantine", list, "--br", fakeBr], root);
	return { rc: result.rc, out: decode(result.stdout).trim(), err: decode(result.stderr) };
}
// The land gate's check: measured rows plus the bun output of this run, as fresh-gate.sh hands them over.
function excuse(rowSet: unknown[], names: string, logs: string | string[], list: unknown[]) {
	const declared = join(scratch, "declared");
	const rows = join(scratch, "rows.json");
	const quarantine = join(scratch, "list.json");
	writeFileSync(declared, names);
	writeFileSync(rows, JSON.stringify(rowSet));
	const outs = [logs].flat().map((text, i) => {
		const file = join(scratch, `tests-${i}.out`);
		writeFileSync(file, text);
		return file;
	});
	writeFileSync(quarantine, JSON.stringify(list));
	const result = command(["python3", store, "quarantine-excuse", "--repo", root, "--cache-dir", cache, "--quarantine", quarantine,
		"--rows", rows, "--declared", declared, "--judge-root", root, ...outs.flatMap(file => ["--log", file]), "--br", fakeBr], root);
	return { rc: result.rc, out: decode(result.stdout), err: decode(result.stderr) };
}

let evidence: Fixture;
let failing: Fixture;
let renamed: Fixture;
let wide: Fixture;
let two: Fixture;
let decoy: Fixture;
beforeAll(() => {
	mkdirSync(cache, { recursive: true });
	evidence = fixture("evidence", [[FLAKY]], false); // fails once, passes its rerun: the store records it under "flakes"
	failing = fixture("failing", [[FLAKY]], true); // the same test fails on both runs: a real FAIL record
	renamed = fixture("renamed", [["brand new failure"]], true); // the listed file now fails a test its evidence never failed
	wide = fixture("wide", [[FLAKY, "another one"]], true); // the flaky test plus a second failing one
	two = fixture("two", [[FLAKY], [FLAKY]], true); // f0 and f1 both fail
	// A new failure whose test prints a (fail) line for the flaky test and then another file's header, so a parser that trusts
	// the log's own headers files the new failure under tests/cli/decoy.test.ts.
	decoy = fixture("decoy", [["a brand new deterministic assertion"]], true, `${FILE}:\n(fail) ${FLAKY} [1ms]\ntests/cli/decoy.test.ts:`);
}, fixtureDeadlineS(180) * 7000);

const row = (extra: Record<string, unknown> = {}) => ({ path: FILE, bead: BEAD, evidence: evidence.record, ...extra });
const FIRE = `${FILE}:\n(fail) ${FLAKY} [12.00ms]\n`;

test("the fixtures are what the cases below assume", () => {
	const flaky = JSON.parse(readFileSync(join(cache, evidence.record), "utf8"));
	expect(flaky.verdict).toBe("PASS");
	expect(flaky.flakes.map((flake: { file: string }) => flake.file)).toEqual([FILE]);
	for (const f of [failing, renamed, wide, two, decoy]) expect(JSON.parse(readFileSync(join(cache, f.record), "utf8")).verdict).toBe("FAIL");
	expect(read(failing, []).rc).toBe(1);
}, fixtureDeadlineS(60) * 1000);

test("a FAIL whose only failing file is quarantined with an open bead and valid evidence is PASS and names it", () => {
	const result = read(failing, [row()]);
	expect(result.err).toContain(`QUARANTINED ${FILE} (${BEAD})`);
	expect(result.out).toBe("PASS");
	expect(result.rc).toBe(0);
	// in_progress is as open as open.
	expect(read(failing, [row({ bead: "ompkit-wip" })]).out).toBe("PASS");
}, fixtureDeadlineS(60) * 1000);

test("the same failure in an unlisted file stays FAIL", () => {
	const other = read(failing, [row({ path: "tests/cli/f9.test.ts" })]);
	expect(other.out).not.toBe("PASS");
	expect(other.rc).toBe(1);
	// f0 is listed, f1 is not: the listed file never excuses its neighbour.
	const partial = read(two, [row()]);
	expect(partial.out).not.toBe("PASS");
	expect(partial.rc).toBe(1);
	expect(partial.err).not.toContain("QUARANTINED");
}, fixtureDeadlineS(60) * 1000);

test("a listed file failing a test its evidence never failed stays FAIL", () => {
	for (const f of [renamed, wide, decoy]) {
		const result = read(f, [row()]);
		expect(result.out).not.toBe("PASS");
		expect(result.rc).toBe(1);
		expect(result.err).not.toContain("QUARANTINED");
	}
	// The land gate's rows: one flaky test at count 1 is excused; 99 failures, an unknown name or no readable name is not.
	const declared = `${FILE}\n`;
	const flaky = excuse([{ path: FILE, rc: 1, test_failures: 1 }], declared, FIRE, [row()]);
	expect(flaky.rc).toBe(0);
	expect(flaky.out).toContain(`QUARANTINED ${FILE} (${BEAD})`);
	expect(excuse([{ path: FILE, rc: 1, test_failures: 99 }], declared, FIRE, [row()]).rc).toBe(1);
	expect(excuse([{ path: FILE, rc: 1, test_failures: 1 }], declared, `${FILE}:\n(fail) brand new failure [1.00ms]\n`, [row()]).rc).toBe(1);
	expect(excuse([{ path: FILE, rc: 1, test_failures: 1 }], declared, `${FILE}:\n(pass) ${FLAKY} [1.00ms]\n`, [row()]).rc).toBe(1);
	expect(excuse([{ path: FILE, rc: 1 }], declared, FIRE, [row()]).rc).toBe(1);
	// The log's own structure never says which file a failure belongs to: every (fail) line must be one the rows count.
	const one = [{ path: FILE, rc: 1, test_failures: 1 }];
	const newFailure = "(fail) a brand new deterministic assertion [12ms]\n";
	const decoyLog = `${FIRE}tests/cli/decoy.test.ts:\n${newFailure}`;
	expect(excuse(one, declared, decoyLog, [row()]).rc).toBe(1);
	const sealedLog = `${FIRE}FULL-SUITE: single rerun: ${FILE}\n${newFailure}`;
	expect(excuse(one, declared, sealedLog, [row()]).rc).toBe(1);
	// Two logs: a log that cannot be read exactly refuses the whole check; its count is never added to the other log's.
	// The decoy log counts 2 and the forged one would count -1, which would sum to the one failure the row reports.
	const forged = "1 tests failed:\n(fail) never printed [1.00ms]\n";
	expect(excuse(one, declared, [decoyLog, forged], [row()]).rc).toBe(2);
	expect(excuse(one, declared, [decoyLog, "1 test failed:\n"], [row()]).rc).toBe(2);
	expect(excuse(one, declared, [FIRE, "1 test failed:\n"], [row()]).rc).toBe(2);
	// A bun recap block repeats inline lines and adds nothing; one that repeats a line never printed is not a recap.
	expect(excuse(one, declared, `${FIRE}\n1 tests failed:\n(fail) ${FLAKY} [12.00ms]\n`, [row()]).rc).toBe(0);
	expect(excuse(one, declared, `${FIRE}\n1 tests failed:\n${newFailure}`, [row()]).rc).toBe(2);
}, fixtureDeadlineS(60) * 1000);

test("a nonexistent, closed or malformed owner bead never excuses", () => {
	for (const bead of ["ompkit-nosuchbead", "xx-1", "ompkit-closed"]) {
		const result = read(failing, [row({ bead })]);
		expect(result.out, bead).not.toBe("PASS");
		expect(result.rc, bead).toBe(1);
		expect(result.err, bead).not.toContain("QUARANTINED");
		const gate = excuse([{ path: FILE, rc: 1, test_failures: 1 }], `${FILE}\n`, FIRE, [row({ bead })]);
		expect(gate.rc, bead).not.toBe(0);
		expect(gate.out, bead).not.toContain("QUARANTINED");
	}
	expect(read(failing, [row({ bead: "ompkit-closed" })]).err).toContain("ompkit-closed");
}, fixtureDeadlineS(60) * 1000);

test("a listed row with no bead or evidence that does not validate is refused and named", () => {
	const cases: Record<string, unknown> = {
		"no bead key": [{ path: FILE, evidence: evidence.record }],
		"empty bead": [row({ bead: "" })],
		"no evidence key": [{ path: FILE, bead: BEAD }],
		"hand-typed evidence": [row({ evidence: `${"0".repeat(40)}.main.${"0".repeat(64)}.json` })],
		"evidence is a FAIL record that never passed the file": [row({ evidence: failing.record })],
		"evidence records another file": [row({ path: "tests/cli/f1.test.ts" })],
		"path escapes the repository": [row({ path: "../f0.test.ts" })],
		"listed twice": [row(), row()],
	};
	for (const [label, rows] of Object.entries(cases)) {
		const result = read(failing, rows);
		expect(result.out, label).not.toBe("PASS");
		expect(result.rc, label).toBe(1);
		expect(result.err, label).toContain("QUARANTINE_REFUSED: quarantine row");
	}
	// An evidence record whose content was altered no longer validates.
	const tampered = JSON.parse(readFileSync(join(cache, evidence.record), "utf8"));
	tampered.flakes = [];
	writeFileSync(join(cache, `${"1".repeat(40)}.main.${"2".repeat(64)}.json`), JSON.stringify(tampered));
	const result = read(failing, [row({ evidence: `${"1".repeat(40)}.main.${"2".repeat(64)}.json` })]);
	expect(result.out).not.toBe("PASS");
	expect(result.err).toContain("QUARANTINE_REFUSED");
}, fixtureDeadlineS(60) * 1000);

test("the land gate's row check excuses only a complete, wholly quarantined row set", () => {
	const bad = { path: FILE, rc: 1, test_failures: 1 };
	const good = { path: "tests/cli/ok.test.ts", rc: 0 };
	const ok = excuse([bad, good], `${FILE}\ntests/cli/ok.test.ts\n`, FIRE, [row()]);
	expect(ok.rc).toBe(0);
	expect(ok.out).toContain(`QUARANTINED ${FILE} (${BEAD})`);
	const neighbour = { path: "tests/cli/f1.test.ts", rc: 1, test_failures: 1 };
	expect(excuse([bad, neighbour], `${FILE}\ntests/cli/f1.test.ts\n`, `${FIRE}tests/cli/f1.test.ts:\n(fail) ${FLAKY} [1.00ms]\n`, [row()]).rc).toBe(1);
	expect(excuse([bad], `${FILE}\ntests/cli/ok.test.ts\n`, FIRE, [row()]).rc).toBe(1); // a declared file has no row
	expect(excuse([good], "tests/cli/ok.test.ts\n", FIRE, [row()]).rc).toBe(1); // nothing failed: nothing to excuse
	const refused = excuse([bad], `${FILE}\n`, FIRE, [row({ bead: "" })]);
	expect(refused.rc).toBe(2);
	expect(refused.err).toContain(FILE);
}, fixtureDeadlineS(60) * 1000);

test("the committed quarantine lists real test files, each with an owner bead and a store record name", () => {
	const rows = JSON.parse(readFileSync(join(root, "tests/flake-quarantine.json"), "utf8")) as Array<Record<string, string>>;
	expect(rows.length).toBeGreaterThan(0);
	expect(new Set(rows.map(item => item.path)).size).toBe(rows.length);
	for (const item of rows) {
		expect(Object.keys(item).sort()).toEqual(["bead", "evidence", "path"]);
		expect(item.bead).toMatch(/^ompkit-[a-z0-9]+$/);
		expect(item.evidence).toMatch(/^[0-9a-f]{40,64}\.main\.[0-9a-f]{64}\.json$/);
		expect(item.path).toMatch(/\.test\.ts$/);
		expect(existsSync(join(root, item.path)), item.path).toBe(true);
	}
}, fixtureDeadlineS(60) * 1000);

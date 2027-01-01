// Coverage: scripts/fresh-gate.sh.
// P20 (ompkit-vtzcm.3, NEVERAGAIN1): a candidate that edits a test file must not qualify by dropping an original required
// case inside it. The judge reads the original cases from the base commit's git objects and compares them with the case
// IDs of the test files that actually executed on the exact candidate (or were named as deferred). FRESH_GATE_SCRIPT
// names the judge under test (the planted-negative box points it at the parent's copy); the unrelated phases are
// stubbed by the extraction below so each run measures only the real gate_focused and its focused ledger row.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { fixtureDeadlineS } from "./fixture-process";
import { MANIFEST_HEADER, gateFunctions, gateTree, root, saveFixture, validationReceipt } from "./fresh-gate.helpers";

afterAll(() => cleanupAllOwnedTmp());

const judgeScript = process.env.FRESH_GATE_SCRIPT ?? join(root, "scripts/fresh-gate.sh");
const SKIPPED = ["test", "skip"].join(".");
const IDENTITY = ["-c", "user.name=p20 test", "-c", "user.email=p20@example.invalid", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false"];
const A_PATH = "tests/cli/a.test.ts";
const B_PATH = "tests/cli/b.test.ts";
const C_PATH = "tests/cli/c.test.ts";
const BASE_A = [
	'import { expect, test } from "bun:test";',
	'test("CASEA1 first", () => { expect(1).toBe(1); });',
	'test("CASEA1 second under the same id", () => { expect(2).toBe(2); });',
	'test("CASEB2 guarded case", () => { expect(3).toBe(3); });',
	'test("a plain title", () => {});',
	"",
].join("\n");
const BASE_B = 'import { expect, test } from "bun:test";\ntest("OTHERD4 untouched", () => {});\n';
const BASE_C = 'import { test } from "bun:test";\ntest("CASEZ9 deferred case", () => {});\n';
const GUARDED = 'test("CASEB2 guarded case", () => { expect(3).toBe(3); });';
const FOCUSED_FUNCTIONS = ["fail", "run_step", "heavy_step", "print_budget_skip", "select_affected_tests", "test_workers", "tier_gate", "run_affected_tests", "changed_code", "deleted_code", "expand_changed_with_importers", "apply_ci_only", "record_run", "gate_focused"];

type Outcome = { code: number; out: string; rows: Array<Record<string, unknown>>; commit: string; passed: string };

function git(repo: string, args: string[], env: Record<string, string>): string {
	const result = runSync(["git", "-C", repo, ...IDENTITY, ...args], { env, deadline_s: fixtureDeadlineS(60) });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${Buffer.from(result.stderr).toString()}`);
	return Buffer.from(result.stdout).toString().trim();
}

function fixture() {
	const fx = saveFixture(0, { max_load: 1000, reserve_gib: 0 });
	const env = { ...process.env, ...fx.env } as Record<string, string>;
	const repo = join(fx.dir, "repo");
	mkdirSync(repo);
	git(repo, ["init", "-q"], env);
	const put = (path: string, text: string) => {
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		writeFileSync(join(repo, path), text);
	};
	put("bunfig.toml", "[test]\ntimeout = 120000\n");
	put("MANIFEST.tsv", "");
	put(A_PATH, BASE_A);
	put(B_PATH, BASE_B);
	put(C_PATH, BASE_C);
	git(repo, ["add", "-A"], env);
	git(repo, ["commit", "-q", "-m", "[test] p20 base"], env);
	const base = git(repo, ["rev-parse", "HEAD"], env);

	const source = readFileSync(judgeScript, "utf8");
	const names = [...FOCUSED_FUNCTIONS];
	if (/\ngate_required_cases\(\) \{/.test(source)) names.push("gate_required_cases");
	const functions = gateFunctions(source, names);
	const scriptDirs = new Map<string, string>();
	const scriptDir = (manifest: string): string => {
		let dir = scriptDirs.get(manifest);
		if (dir) return dir;
		dir = gateTree(fx, manifest);
		const script = join(dir, "fresh-gate.sh");
		if (existsSync(script)) unlinkSync(script);
		writeFileSync(script, source);
		scriptDirs.set(manifest, dir);
		return dir;
	};

	let serial = 0;
	const run = (files: Record<string, string>, options: { env?: Record<string, string>; manifest?: string } = {}): Outcome => {
		serial += 1;
		git(repo, ["checkout", "-q", "-B", `candidate-${serial}`, base], env);
		for (const [path, text] of Object.entries(files)) put(path, text);
		git(repo, ["add", "-A"], env);
		git(repo, ["commit", "-q", "-m", `[test] p20 candidate ${serial}`], env);
		const commit = git(repo, ["rev-parse", "HEAD"], env);
		const archive = join(fx.dir, `archive-${serial}`);
		mkdirSync(archive);
		symlinkSync(join(root, "src"), join(archive, "src"));
		git(repo, ["archive", "--format=tar", "-o", join(fx.dir, `archive-${serial}.tar`), commit], env);
		expect(runSync(["tar", "-xf", join(fx.dir, `archive-${serial}.tar`), "-C", archive], { env, deadline_s: fixtureDeadlineS(60) }).rc).toBe(0);
		const work = join(fx.dir, `work-${serial}`);
		mkdirSync(work);
		const receipt = validationReceipt(work, archive);
		const changedFiles = git(repo, ["diff", "--no-renames", "--name-only", base, commit], env).split("\n");
		const ledger = join(fx.dir, `runs-${serial}.jsonl`);
		const passed = join(fx.dir, `passed-${serial}.txt`);
		const probe = join(fx.dir, `probe-${serial}.sh`);
		writeFileSync(probe, `set -eu
gate_defer_record=1
last_record_tests=0; last_record_files=0
${functions}
rc=0
run_step focused gate_focused || rc=$?
gate_defer_record=0
record_run "$last_record_tests" "$last_record_files" "$rc"
exit "$rc"
`);
		const result = runSync(["sh", probe], {
			env: {
				...env,
				ROOT: repo, WORK: work, ARCHIVE_DIR: archive, SCRIPT_DIR: scriptDir(options.manifest ?? MANIFEST_HEADER),
				CHANGED: changedFiles.join("\n"), BASE: base, COMMIT: commit, FRESH_GATE_REPO: repo,
				FRESH_GATE_LEDGER: ledger, FRESH_GATE_PASSED_OUT: passed, OMP_KIT_ARCHIVE_VALIDATED: receipt,
				...(options.env ?? {}),
			},
			deadline_s: fixtureDeadlineS(120),
		});
		const rows = existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
		return {
			code: result.rc ?? 1,
			out: Buffer.from(result.stdout).toString() + Buffer.from(result.stderr).toString(),
			rows, commit, passed,
		};
	};
	return { fx, run, env, repo, base };
}

test("P20 a candidate that deletes, skips, comments out or renames an original required case is refused by ID; the same case executed on another file qualifies", () => {
	const { fx, run, env, repo } = fixture();
	try {
		const added = BASE_A + 'test("NEWE5 added", () => {});\n';

		// Passing control: an unrelated case added; every original case still executes on the candidate.
		const control = run({ [A_PATH]: added });
		expect(control.code, control.out).toBe(0);
		expect(control.out).toContain("GREEN focused");
		expect(control.out).toContain("FRESH-GATE: VERDICT TESTED files=1 ran=5");
		expect(control.out).toContain("affected tests: files=1 ran=5");
		expect(control.rows.map((row) => row.rc)).toEqual([0]);
		// Candidate qualification is unchanged: the exact-tree report still names its tree, judge and executed file.
		expect(existsSync(control.passed)).toBe(true);
		const report = readFileSync(control.passed, "utf8");
		expect(report).toContain(`tree ${git(repo, ["rev-parse", `${control.commit}^{tree}`], env)}`);
		expect(report).toMatch(/^judge [0-9a-f]{64}$/m);
		expect(report.split("\n")).toContain(A_PATH);

		// The exclusion: the guarded case is deleted from a still-green file and the passed report is not written.
		const omitted = run({ [A_PATH]: BASE_A.split("\n").filter((line) => line !== GUARDED).join("\n") });
		expect(omitted.code).not.toBe(0);
		expect(omitted.out).toContain("REFUSED reason=REQUIRED_CASE_OMITTED case=CASEB2 base=1 candidate=0");
		expect(omitted.out).toContain(A_PATH);
		expect(omitted.out).not.toContain("FRESH-GATE: VERDICT TESTED");
		expect(omitted.out).not.toContain("GREEN focused");
		expect(existsSync(omitted.passed)).toBe(false);
		expect(omitted.rows.map((row) => row.rc)).toEqual([1]);

		// Replacing the case with a different ID keeps the suite's test count the same; it is still an omission by ID.
		const replaced = run({ [A_PATH]: BASE_A.replace(GUARDED, 'test("NEWE5 replacement", () => {});') });
		expect(replaced.code).not.toBe(0);
		expect(replaced.out).toContain("REFUSED reason=REQUIRED_CASE_OMITTED case=CASEB2 base=1 candidate=0");

		// The same case executed on the exact candidate, in another changed file, is allowed.
		const moved = run({
			[A_PATH]: BASE_A.split("\n").filter((line) => line !== GUARDED).join("\n"),
			[B_PATH]: `${BASE_B}${GUARDED}\n`,
		});
		expect(moved.code, moved.out).toBe(0);
		expect(moved.out).toContain("GREEN focused");
		expect(moved.out).toContain("FRESH-GATE: VERDICT TESTED files=2 ran=5");
		expect(readFileSync(moved.passed, "utf8").split("\n")).toEqual(expect.arrayContaining([A_PATH, B_PATH]));

		// A case ID that only exists in a changed non-test helper is not candidate execution and does not qualify.
		const helperOnly = run({
			[A_PATH]: BASE_A.split("\n").filter((line) => line !== GUARDED).join("\n"),
			"tests/cli/helper.ts": `export const fake = ${JSON.stringify(GUARDED)};\n`,
		});
		expect(helperOnly.code).not.toBe(0);
		expect(helperOnly.out).toContain("case=CASEB2");

		// Disabling, commenting out or renaming the case (dropping its ID) removes it from candidate execution too.
		const skipped = run({ [A_PATH]: BASE_A.replace('test("CASEB2', `${SKIPPED}("CASEB2`) });
		expect(skipped.code).not.toBe(0);
		expect(skipped.out).toContain("case=CASEB2 base=1 candidate=0");
		const commented = run({ [A_PATH]: BASE_A.replace(GUARDED, `// ${GUARDED}`) });
		expect(commented.code).not.toBe(0);
		expect(commented.out).toContain("case=CASEB2 base=1 candidate=0");
		const renamed = run({ [A_PATH]: BASE_A.replace("CASEB2 guarded case", "a plain title, reworded") });
		expect(renamed.code).not.toBe(0);
		expect(renamed.out).toContain("case=CASEB2 base=1 candidate=0");
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(240) * 1000);

test("P20 named deferral stays PARTIAL by name, while deleting the case from the deferred file is refused", () => {
	const { fx, run } = fixture();
	try {
		const manifest = `${MANIFEST_HEADER}${C_PATH}\tci-only\tompkit-test.1\t-\tdeferred to CI\n`;
		const deferred = run({ [C_PATH]: `${BASE_C}test("CASEZ9 deferred case two", () => {});\n` }, { manifest });
		expect(deferred.code, deferred.out).toBe(0);
		expect(deferred.out).toContain(`FRESH-GATE: VERDICT PARTIAL files=0 ran=0 deferred=${C_PATH}: only CI-only tests changed; CI runs them`);
		expect(deferred.out).not.toContain("REQUIRED_CASE_OMITTED");

		// The same deferral does not excuse deleting the required case inside the deferred file.
		const deleted = run({ [C_PATH]: 'import { test } from "bun:test";\ntest("a plain title", () => {});\n' }, { manifest });
		expect(deleted.code).not.toBe(0);
		expect(deleted.out).toContain("case=CASEZ9 base=1 candidate=0");
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(120) * 1000);

test("P20 an ID shared by several cases keeps its count, and a named allowance accepts the removal in the verdict", () => {
	const { fx, run } = fixture();
	try {
		const oneLess = BASE_A.replace('test("CASEA1 second under the same id", () => { expect(2).toBe(2); });\n', "");
		const refused = run({ [A_PATH]: oneLess });
		expect(refused.code).not.toBe(0);
		expect(refused.out).toContain("case=CASEA1 base=2 candidate=1");

		const allowed = run({ [A_PATH]: oneLess }, { env: { FRESH_GATE_ALLOW_CASE_REMOVAL: "CASEA1" } });
		expect(allowed.code, allowed.out).toBe(0);
		expect(allowed.out).toContain("removal of CASEA1 (base 2, candidate 1) allowed by FRESH_GATE_ALLOW_CASE_REMOVAL");
		expect(allowed.out).toContain("GREEN focused");
		expect(allowed.out).toContain("FRESH-GATE: VERDICT TESTED files=1 ran=3");

		// An allowance for another ID does not excuse this one.
		const wrongId = run({ [A_PATH]: oneLess }, { env: { FRESH_GATE_ALLOW_CASE_REMOVAL: "CASEB2" } });
		expect(wrongId.code).not.toBe(0);
		expect(wrongId.out).toContain("case=CASEA1");
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, fixtureDeadlineS(120) * 1000);

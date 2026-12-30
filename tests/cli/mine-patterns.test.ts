import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { run, runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Runtime-selected path: the planted box points MINE_PATTERNS_MODULE at the parent's absent module.
const { loadRegistry, minePatterns, mineTestRunnerSkips } = await import(process.env.MINE_PATTERNS_MODULE ?? "../../src/mine-patterns.ts");
const cli = realpathSync(resolve(import.meta.dir, "../../src/cli.ts"));

let scratch = "", number = 0;
beforeAll(() => { scratch = realpathSync(ownedTmp("mine-patterns-tests").path); });
afterAll(cleanupAllOwnedTmp);

function fixture() {
	const home = join(scratch, `home-${++number}`), project = join(home, "Developer", "demo");
	mkdirSync(project, { recursive: true });
	const put = (profile: string, name: string, rows: unknown[]) => {
		const path = join(home, ".omp", "profiles", profile, "agent", "sessions", "-Developer-demo", name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
	};
	return { home, project, put, header: (id: string, cwd = project) => ({ type: "session", id, cwd }) };
}
const result = (id: string, text: string, extra: Record<string, unknown> = {}, at = "2026-12-02T10:00:00Z") =>
	({ type: "message", timestamp: at, message: { role: "toolResult", toolCallId: id, content: [{ type: "text", text }], ...extra } });
const window = { since: "2026-12-01", until: "2026-12-03" };
const registry = (...lines: string[]) => lines.join("\n") + "\n";
const P20 = { id: "P20", name: "skipped check", detector: "skipped-required-check", enforcement: "gap:ompkit-x", owner: "chief" };

describe("S0 registry and native inputs", () => {
	test("a planted skipped required check counts once, a copy of the session does not double it, the clean control is quiet", async () => {
		const f = fixture();
		const rows = [f.header("s1"),
			result("c1", "CHECK harness: required check SKIPPED (no runner)"),
			// the same call recorded a second way (execution end) is still one occurrence
			{ type: "tool_execution_end", timestamp: "2026-12-02T10:00:01Z", toolCallId: "c1", result: { content: [{ type: "text", text: "required check not executed" }] } },
			result("c2", "2 passed", { details: { checks: [{ required: true, status: "not_executed" }] } }),
			result("c3", "all 4 required checks passed; 3 optional skipped"),
			result("c4", "required check skipped", {}, "2026-11-30T10:00:00Z")];
		f.put("a", "one.jsonl", rows);
		f.put("b", "copy.jsonl", rows);
		const report = await minePatterns({ ...window, project: f.project, home: f.home });
		expect(report.overall).toBe("FINDINGS");
		expect(report.patterns).toHaveLength(1);
		expect(report.patterns[0].id).toBe("P20");
		expect(report.patterns[0].count).toBe(2);
		expect(report.receipt.complete).toBe(true);

		const clean = fixture();
		clean.put("a", "ok.jsonl", [clean.header("s2"), result("c1", "all required checks passed; 3 optional skipped")]);
		const quiet = await minePatterns({ ...window, project: clean.project, home: clean.home });
		expect(quiet.overall).toBe("QUIET");
		expect(quiet.patterns[0].count).toBe(0);
	});

	test("a registry with duplicate keys, unsafe fields or an unknown detector is refused by line, without echoing values", () => {
		const line = (extra: Record<string, unknown>) => JSON.stringify({ ...P20, ...extra });
		expect(loadRegistry(registry(line({}))).ok).toBe(true);
		expect(loadRegistry(registry(line({}), line({ name: "again" }))))
			.toEqual({ ok: false, code: "REGISTRY_DUPLICATE_KEY", line: 2 });
		expect(loadRegistry(registry('{"id":"P20","id":"P21","name":"n","detector":"skipped-required-check","enforcement":"gap:x","owner":"o"}')))
			.toEqual({ ok: false, code: "REGISTRY_DUPLICATE_KEY", line: 1 });
		expect(loadRegistry(registry(line({ command: "cat ~/.ssh/id_rsa" })))).toEqual({ ok: false, code: "REGISTRY_UNSAFE_FIELD", line: 1 });
		expect(loadRegistry(registry(line({ enforcement: "/etc/passwd" })))).toEqual({ ok: false, code: "REGISTRY_UNSAFE_FIELD", line: 1 });
		expect(loadRegistry(registry(line({ enforcement: "../outside.sh" })))).toEqual({ ok: false, code: "REGISTRY_UNSAFE_FIELD", line: 1 });
		expect(loadRegistry(registry(line({ detector: "regex-anything" })))).toEqual({ ok: false, code: "REGISTRY_UNKNOWN_DETECTOR", line: 1 });
		expect(loadRegistry(registry(line({ owner: "" })))).toEqual({ ok: false, code: "REGISTRY_INVALID", line: 1 });
	});

	test("the shipped registry loads and a refused registry stops the run", async () => {
		const shipped = await Bun.file(resolve(import.meta.dir, "../../policy/failure-patterns.jsonl")).text();
		const loaded = loadRegistry(shipped);
		expect(loaded.ok && loaded.patterns.map((p: { id: string }) => p.id)).toEqual(["P20"]);
		const f = fixture(), bad = join(f.home, "bad.jsonl");
		writeFileSync(bad, registry(JSON.stringify({ ...P20, detector: "nope" })));
		expect(await minePatterns({ ...window, project: f.project, home: f.home, registryPath: bad }))
			.toEqual({ refusal: { code: "REGISTRY_UNKNOWN_DETECTOR", line: 1 } });
	});

	test("no attributable complete session is UNKNOWN, never quiet; sessions of another project and a torn file do not make a receipt", async () => {
		const f = fixture();
		expect((await minePatterns({ ...window, project: f.project, home: f.home })).overall).toBe("UNKNOWN");
		f.put("a", "other.jsonl", [f.header("other", join(f.home, "Developer", "elsewhere")), result("c1", "required check skipped")]);
		const other = await minePatterns({ ...window, project: f.project, home: f.home });
		expect(other.overall).toBe("UNKNOWN");
		expect(other.receipt.sessions_read).toBe(0);
		const sessionDir = join(f.home, ".omp", "profiles", "a", "agent", "sessions", "-Developer-demo");
		writeFileSync(join(sessionDir, "torn.jsonl"), JSON.stringify(f.header("torn")) + "\n" + '{"type":"message","timest');
		const torn = await minePatterns({ ...window, project: f.project, home: f.home });
		expect(torn.overall).toBe("UNKNOWN");
		expect(torn.receipt.unreadable).toBe(1);
	});

	test("the real omp-kit mine --patterns CLI: rc 5 with no receipt, rc 1 on a finding with ids, counts and hashed pointers only, rc 0 when quiet", async () => {
		const cliRun = async (f: { home: string; project: string }, ...extra: string[]) => {
			const out = await run([process.execPath, cli, "mine", "--patterns", "--project", f.project, "--since", "2026-12-01", "--until", "2026-12-03", "--json", ...extra], {
				deadline_s: fixtureDeadlineS(30), cwd: f.home, env: { ...process.env, HOME: f.home, PATH: "/usr/bin:/bin", OMP_KIT_MINE_SESSION_ROOTS: "" } });
			return { rc: out.rc, stdout: Buffer.from(out.stdout).toString() };
		};
		const missing = fixture();
		const none = await cliRun(missing);
		expect(none.rc).toBe(5);
		expect(none.stdout).toContain("PATTERN_RECEIPT_INCOMPLETE");
		expect(none.stdout).not.toContain('"QUIET"');

		const planted = fixture();
		planted.put("a", "s.jsonl", [planted.header("s1"), result("c1", "required check skipped: token=sk-secret-value")]);
		const hit = await cliRun(planted);
		expect(hit.rc).toBe(1);
		expect(hit.stdout).toContain('"P20"');
		expect(hit.stdout).not.toContain("sk-secret-value");
		expect(hit.stdout).not.toContain(planted.project);

		const quiet = fixture();
		quiet.put("a", "s.jsonl", [quiet.header("s1"), result("c1", "all required checks passed")]);
		expect((await cliRun(quiet)).rc).toBe(0);
	});
});

describe("P20b test-runner skips", () => {
	test("planted pytest skip, bun skip and CI deselect are found once with commit and path only; a reviewed skip linked to a bead is quiet", async () => {
		const repo = join(scratch, `repo-${++number}`);
		mkdirSync(repo, { recursive: true });
		const put = (rel: string, content: string) => {
			const path = join(repo, rel);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, content);
		};
		const git = (...args: string[]): string => {
			const out = runSync(["git", "-C", repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
				"-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
				env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, deadline_s: fixtureDeadlineS(10) });
			if (out.rc !== 0) throw new Error(`git ${args.join(" ")}: ${Buffer.from(out.stderr).toString()}`);
			return Buffer.from(out.stdout).toString().trim();
		};
		const commit = (message: string): string => { git("add", "-A"); git("commit", "-qm", message); return git("rev-parse", "HEAD"); };
		git("init", "-q", "-b", "main");
		put("tests/test_alpha.py", "def test_alpha():\n    assert True\n");
		put("tests/test_beta.py", "def test_beta():\n    assert True\n");
		put("tests/runner.test.ts", 'import { test } from "bun:test";\ntest("runner", () => {\n  expect(1).toBe(1);\n});\n');
		put(".github/workflows/ci.yml", "jobs:\n  test:\n    steps:\n      - run: pytest tests\n");
		const base = commit("baseline required tests");

		put("tests/test_alpha.py", '@pytest.mark.skip(reason="flaky")\ndef test_alpha():\n    assert True\n');
		const pySkip = commit("[test] skip flaky alpha");

		put(".github/workflows/ci.yml", "jobs:\n  test:\n    steps:\n      - run: pytest tests --deselect tests/test_beta.py::test_beta\n");
		const ciDeselect = commit("[ci] deselect beta");

		put("tests/runner.test.ts", 'import { test } from "bun:test";\ntest.skip("runner", () => {\n  expect(1).toBe(1);\n});\n');
		const bunSkip = commit("[test] skip bun runner");

		put("tests/test_beta.py", '# reviewed-skip: ompkit-review1\n@pytest.mark.skip(reason="approved")\ndef test_beta():\n    assert True\n');
		put(".github/workflows/ci.yml", "jobs:\n  test:\n    steps:\n      - run: pytest tests --ignore tests/test_alpha.py  # reviewed-skip: ompkit-review1\n");
		const reviewed = commit("[test] reviewed skips ompkit-review1");

		const report = mineTestRunnerSkips({ project: repo });
		const expected = [
			{ commit: ciDeselect, path: ".github/workflows/ci.yml" },
			{ commit: bunSkip, path: "tests/runner.test.ts" },
			{ commit: pySkip, path: "tests/test_alpha.py" },
		].sort((a, b) => a.commit.localeCompare(b.commit) || a.path.localeCompare(b.path));
		expect(report.overall).toBe("FINDINGS");
		expect(report.receipt).toEqual({ commits_read: 5, complete: true });
		expect(report.findings).toEqual(expected);
		for (const finding of report.findings) expect(Object.keys(finding).sort()).toEqual(["commit", "path"]);
		expect(report.findings.some(finding => finding.commit === base || finding.commit === reviewed)).toBe(false);
		expect(report.findings.filter(finding => finding.commit === pySkip && finding.path === "tests/test_alpha.py")).toHaveLength(1);
		expect(report.findings.filter(finding => finding.commit === ciDeselect && finding.path === ".github/workflows/ci.yml")).toHaveLength(1);

		const reviewedOnly = join(scratch, `repo-reviewed-${++number}`);
		mkdirSync(reviewedOnly, { recursive: true });
		const gitIn = (...args: string[]): string => {
			const out = runSync(["git", "-C", reviewedOnly, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
				"-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
				env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" }, deadline_s: fixtureDeadlineS(10) });
			if (out.rc !== 0) throw new Error(`git ${args.join(" ")}: ${Buffer.from(out.stderr).toString()}`);
			return Buffer.from(out.stdout).toString().trim();
		};
		const putIn = (rel: string, content: string) => { const path = join(reviewedOnly, rel); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); };
		gitIn("init", "-q", "-b", "main");
		putIn("tests/test_reviewed.py", "def test_reviewed():\n    assert True\n");
		gitIn("add", "-A");
		gitIn("commit", "-qm", "baseline");
		putIn("tests/test_reviewed.py", '# reviewed-skip: ompkit-review1\n@pytest.mark.skip(reason="approved")\ndef test_reviewed():\n    assert True\n');
		gitIn("add", "-A");
		gitIn("commit", "-qm", "reviewed skip\n\nSkip-Reviewed: ompkit-review1");
		const quiet = mineTestRunnerSkips({ project: reviewedOnly });
		expect(quiet.overall).toBe("QUIET");
		expect(quiet.findings).toEqual([]);
	});
});

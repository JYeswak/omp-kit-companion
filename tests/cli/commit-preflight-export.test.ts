// EXPORTPARITY1 (ompkit-fp72.120.16.195): commit-preflight --tests runs in the verdict's layout.
// The export carries the judged bytes and HEAD stamp (export-subst fills source_revision).
// `git init -q` makes it a history-free repository root, as in
// full-suite-verdict.sh. Planted: a suite that needs all three passes. Control: the same suite
// asserting a wrong stamp is still refused EXPORT_TEST_FAILED.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { applyReap, defaultLiveness, defaultRunner, inspectSession } from "../../src/scratch.ts";
import { incarnation, isDead, probeIncarnation, safePid } from "../../src/kitlib/proc.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { pollUntil } from "../../src/kitlib/poll.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const source = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("commit-preflight-export");
afterAll(() => scratch.cleanup());
const repo = join(scratch.path, "repo");
const env: Record<string, string | undefined> = {
	...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
	TMPDIR: scratch.path,
	GIT_CEILING_DIRECTORIES: scratch.path,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@invalid",
	GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@invalid",
	OMP_KIT_GATE_EVENTS_SKIP: "1",
	// The export is admitted against the volume's free space, so a fixture that needs one must not fail on
	// the host's own headroom. This is disk-admission.ts's documented test hook (inert without a case root),
	// not a lowered floor.
	OMP_KIT_TEST_CASE_CWD: repo,
	OMP_KIT_TEST_DISK_FREE_BYTES: String(4 * 1024 ** 4),
};
const suite = "tests/cli/layout.test.py";
const exportRoot = join(repo, "var", "agent-tmp");
const exportsLeft = () => existsSync(exportRoot)
	? readdirSync(exportRoot).filter(name => name.startsWith("commit-preflight-export."))
	: [];
const isolatedExport = (name: string) => ({
	XDG_STATE_HOME: join(scratch.path, `${name}-state`),
	OMP_KIT_HEAVY_MAX_WAIT_S: "4",
});

async function sh(argv: string[], floor = 20, cwd = repo, extraEnv = {}) {
	const result = await runFixtureAsync(argv, { cwd, env: { ...env, ...extraEnv }, floor_s: floor });
	const decoder = new TextDecoder();
	return { rc: result.rc, out: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
}

// The suite needs the verdict layout: its own repository root, a stamped source_revision, and the overlay named.
function plant(revision: string): void {
	writeFileSync(join(repo, suite), [
		"import json, sys",
		"from pathlib import Path",
		`sys.path.insert(0, ${JSON.stringify(join(source, "scripts"))})`,
		"from kitlib_run import run",
		`top = run(["git", "rev-parse", "--show-toplevel"], deadline_s=${fixtureDeadlineS(10)})`,
		"assert top.rc == 0, top.stderr.decode('utf-8', errors='replace')",
		"assert Path(top.stdout.decode().strip()).resolve() == Path.cwd().resolve(), 'not the repository root'",
		"with open('package.json', encoding='utf-8') as handle:",
		"    package = json.loads(handle.read(65536))",
		`assert package.get("source_revision") == ${JSON.stringify(revision)}, "source_revision unstamped"`,
		"with open('.git/omp-kit-export.json', encoding='utf-8') as handle:",
		"    record = json.loads(handle.read(65536))",
		`assert ${JSON.stringify(suite)} in record["overlay"], "overlay unnamed"`,
		"print('verdict layout ok')",
		"",
	].join("\n"));
}

let head = "";
beforeAll(async () => {
	mkdirSync(join(repo, "tests/cli"), { recursive: true });
	expect((await sh(["git", "init", "-q", "--template=", repo])).rc).toBe(0);
	writeFileSync(join(repo, ".gitattributes"), "package.json export-subst\n");
	writeFileSync(join(repo, "package.json"), '{\n  "source_revision": "$Format:%H$"\n}\n');
	expect((await sh(["git", "add", ".gitattributes", "package.json"])).rc).toBe(0);
	expect((await sh(["git", "commit", "-qm", "seed"])).rc).toBe(0);
	head = (await sh(["git", "rev-parse", "HEAD"])).out.trim();
	expect(head).toMatch(/^[0-9a-f]{40}$/);
});

test("PREFLIGHTLEAK1: export carries the stamp, the overlay record and a repository root; a wrong stamp is still refused", async () => {
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", suite, "--tests", suite];

	plant(head);
	const parity = await sh(preflight, 120, repo, isolatedExport("normal"));
	expect(parity.rc, parity.out).toBe(0);
	expect(parity.out).toContain("verdict layout ok");
	expect(parity.out).toContain(`export: HEAD ${head} + 1 overlaid, 0 deleted`);
	expect(parity.out).toContain(`PASS export-test:${suite}`);
	expect(parity.out).toMatch(/commit-preflight: \d+ checks, 0 refused\/unjudged, [^\n]*; 1 export test file\(s\) run/);
	expect(exportsLeft()).toEqual([]);

	// Control: a stamp the export does not carry is a real failure and stays refused.
	plant("0".repeat(40));
	const refused = await sh(preflight, 120, repo, isolatedExport("refusal"));
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain("source_revision unstamped");
	expect(refused.out).toContain(`REFUSED EXPORT_TEST_FAILED ${suite} (exit 1)`);
	expect(exportsLeft()).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

test.each([["populated", "native"], ["empty", "native"], ["empty", "planted-cache-fault"]] as const)("PREFLIGHTSUBST1: %s HEAD %s archive retains original provenance", async (headShape, route) => {
	const label = `staged-attributes-${headShape}-${route}`;
	const checkout = join(scratch.path, label);
	mkdirSync(join(checkout, "tests/cli"), { recursive: true });
	const git = async (...args: string[]) => {
		const result = await sh(["git", ...args], 20, checkout);
		expect(result.rc, result.out).toBe(0);
		return result.out.trim();
	};
	const pkg = (version: string) => JSON.stringify({ version, omp: { version }, source_revision: "$Format:%H$" }) + "\n";
	await git("init", "-q", "--template=", "--object-format=sha1");
	if (headShape === "populated") {
		writeFileSync(join(checkout, ".gitattributes"), "package.json export-subst\n");
		writeFileSync(join(checkout, "package.json"), pkg("1.2.3"));
		await git("add", "--", ".gitattributes", "package.json");
	}
	await git("commit", "-q", "--allow-empty", "-m", "original stamp");
	const stamp = await git("rev-parse", "HEAD");
	const headTree = await git("rev-parse", "HEAD^{tree}");
	writeFileSync(join(checkout, ".gitattributes"), "package.json export-subst\nattributed.txt export-subst\nliteral.txt export-subst=set\nignored.txt export-ignore\n");
	writeFileSync(join(checkout, "package.json"), pkg("1.2.4"));
	writeFileSync(join(checkout, "attributed.txt"), "$Format:%H$ $Format:%T$ $Format:%s$\nbefore\n$Format:%-(describe)$after\n$Format:%(describe)$\n");
	writeFileSync(join(checkout, "literal.txt"), "$Format:%s$\n");
	writeFileSync(join(checkout, "plain.txt"), "$Format:%H$\n");
	writeFileSync(join(checkout, "ignored.txt"), "unexported staged bytes\n");
	writeFileSync(join(checkout, suite), [
		"import json",
		"from pathlib import Path",
		"package = json.loads(Path('package.json').read_text())",
		"assert package['version'] == package['omp']['version'] == '1.2.4', 'staged versions not exported'",
		`assert package['source_revision'] == ${JSON.stringify(stamp)}, 'PREFLIGHTSUBST1 unexpanded staged source_revision'`,
		`expected = ${JSON.stringify(`${stamp} ${headTree} original stamp\nbeforeafter\n%(describe)\n`)}`,
		"actual = Path('attributed.txt').read_text()",
		"assert actual == expected, (actual, expected, 'staged attribute or original tree provenance lost')",
		"assert Path('plain.txt').read_text() == '$Format:%H$\\n', 'unattributed file expanded'",
		"assert Path('literal.txt').read_text() == '$Format:%s$\\n', 'literal export-subst=set expanded'",
		"assert not Path('ignored.txt').exists(), 'staged export-ignore was not applied'",
		"print('PREFLIGHTSUBST1 staged archive verified')",
		"",
	].join("\n"));
	await git("add", "--", ".gitattributes", "package.json", "attributed.txt", "literal.txt", "plain.txt", "ignored.txt", suite);
	writeFileSync(join(checkout, "package.json"), pkg("9.9.9"));
	writeFileSync(join(checkout, ".gitattributes"), "attributed.txt export-subst=set\nliteral.txt export-subst\n");

	const testEnv = { ...isolatedExport(label), OMP_KIT_TEST_CASE_CWD: checkout, PATH: env.PATH ?? "" };
	if (route === "planted-cache-fault") {
		// Plant the 2.56.1 storage fault on older Git; delegate every other command to real Git.
		const nativeGit = Bun.which("git");
		if (!nativeGit) throw new Error("git is required");
		const tools = join(scratch.path, `${label}-tools`);
		mkdirSync(tools);
		const wrapper = join(tools, "git");
		writeFileSync(wrapper, `#!/bin/sh
case "\${1:-}" in
--git-dir=*)
	if [ -f "\${1#--git-dir=}/refs/replace/${headTree}" ]; then
		if [ "\${2:-} \${3:-} \${4:-}" = "cat-file -s ${headTree}" ]; then
			echo 0
			exit 0
		fi
		for arg; do last=$arg; done
		if [ "\${2:-}" = archive ] && [ "$last" = "${stamp}" ]; then
			echo "fatal: empty tree returned instead of its replacement" >&2
			exit 128
		fi
	fi ;;
esac
exec ${JSON.stringify(nativeGit)} "$@"
`);
		chmodSync(wrapper, 0o755);
		testEnv.PATH = `${tools}:${testEnv.PATH}`;
	}
	const script = process.env.COMMIT_PREFLIGHT_SCRIPT ?? join(source, "scripts/commit-preflight.py");
	const result = await sh(["python3", "-B", script, "--tests", suite], 120, checkout, testEnv);
	expect(result.rc, result.out).toBe(0);
	expect(result.out).toContain("PREFLIGHTSUBST1 staged archive verified");
	expect(result.out).toContain(`PASS export-test:${suite}`);
	expect(await git("rev-parse", "HEAD")).toBe(stamp);
	expect(await git("replace", "-l")).toBe("");
	expect(await git("show", ":package.json")).toBe(pkg("1.2.4").trim());
	expect(readFileSync(join(checkout, "package.json"), "utf8")).toBe(pkg("9.9.9"));
}, fixtureDeadlineS(180) * 1000);

test("PREFLIGHTLEAK1: a nested test runtime deadline still retires the export", async () => {
	const config = join(scratch.path, "timeout-config");
	mkdirSync(join(config, "omp-kit"), { recursive: true });
	writeFileSync(join(config, "omp-kit", "load.json"), JSON.stringify({
		runtime_budget_s: { "commit-preflight-export-test": 1 },
	}));
	writeFileSync(join(repo, suite), "import time\ntime.sleep(5)\nraise RuntimeError('nested runtime cap did not interrupt this fixture')\n");
	const result = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files", suite, "--tests", suite],
		25, repo, { ...isolatedExport("timeout"), XDG_CONFIG_HOME: config });
	expect(result.rc, result.out).toBe(1);
	expect(result.out).toContain("RUNTIME_BUDGET_EXCEEDED");
	expect(result.out).toContain(`REFUSED EXPORT_TEST_FAILED ${suite} (exit 124)`);
	expect(exportsLeft()).toEqual([]);
}, fixtureDeadlineS(30) * 1000);

test("PREFLIGHTLEAK1: prepare preserves the wrapper's raw message and file grouping", async () => {
	const cases = [
		["--message=notes.md", "--files", "first file.ts"],
		["--mess", "notes.md"],
		["--message", "notes with spaces.md", "--files", "src/[a]*.ts", "--tests", "one.test.py", "--files", "last.ts"],
		["--message", "old.md", "--message=check-only.md", "--tests", "one.test.py"],
	];
	const result = await sh(["python3", "-B", "-c",
		"import json, os, runpy, sys; sys.path.insert(0, os.path.dirname(sys.argv[1])); prepare = runpy.run_path(sys.argv[1])['fresh_gate_arguments']; print(json.dumps([prepare(a) for a in json.loads(sys.argv[2])]))",
		join(source, "scripts/commit-preflight.py"), JSON.stringify(cases)]);
	expect(result.rc, result.out).toBe(0);
	expect(JSON.parse(result.out)).toEqual([
		[],
		[],
		["--prepare", "notes with spaces.md", "--files", "src/[a]*.ts", "last.ts"],
		["--prepare", "old.md"],
	]);
});

test("PREFLIGHTMANIFEST1: an exported test reads the manifest of the staged rule bytes", async () => {
	const manifestRepo = join(scratch.path, "manifest-repo");
	for (const dir of ["scripts", "rules", "tests/cli"]) mkdirSync(join(manifestRepo, dir), { recursive: true });
	const ompSource = resolveOmpIdentity().source;
	const git = async (...args: string[]) => {
		const result = await sh(["git", ...args], 20, manifestRepo);
		expect(result.rc, result.out).toBe(0);
	};
	await git("init", "-q", "--template=");
	for (const file of ["build-manifest.sh", "kitlib-tmp.sh", "rule-class.ts", "runtime-adapter.sh"]) {
		copyFileSync(join(source, "scripts", file), join(manifestRepo, "scripts", file));
	}
	const rule = "rules/manifest-fixture.md";
	const original = "---\nalwaysApply: true\n---\nOriginal rule.\n";
	writeFileSync(join(manifestRepo, rule), original);
	await git("add", "scripts", rule);
	await git("commit", "-qm", "seed manifest fixture");
	const staged = original.replace("Original", "Staged");
	writeFileSync(join(manifestRepo, rule), staged);
	const digest = createHash("sha256").update(staged).digest("hex");
	const manifestTest = "tests/cli/manifest.test.py";
	writeFileSync(join(manifestRepo, manifestTest), [
		"with open('MANIFEST.tsv', encoding='utf-8') as handle:",
		"    assert handle.readline(256).rstrip() == 'name\\tsha256\\tclass\\tpack'",
		`    assert handle.readline(256).split('\\t')[:3] == ['manifest-fixture', '${digest}', 'always']`,
		"print('staged rule manifest ok')",
		"",
	].join("\n"));
	const result = await sh(
		["sh", join(source, "scripts/commit-preflight.sh"), "--files", rule, manifestTest, "--tests", manifestTest],
		120, manifestRepo, { OMP_SRC: ompSource },
	);
	expect(result.rc, result.out).toBe(0);
	expect(result.out).toContain("staged rule manifest ok");
	expect(result.out).toContain(`PASS export-test:${manifestTest}`);
}, fixtureDeadlineS(180) * 1000);

// The gate runs bun through suite-metrics.py stage with --timeout=120000; bun's own default is 5 s.
// The planted wait is real on purpose: it is bun's per-test wall-clock timeout under test.
test("a 6 s bun test the gate's runner admits is admitted by --tests too; a failing one is still refused", async () => {
	const slow = "tests/cli/slow.test.ts";
	const slowText = 'import { expect, test } from "bun:test";\ntest("six seconds", async () => {\n\tawait Bun.sleep(6000);\n\texpect(OUTCOME).toBe(true);\n});\n';
	writeFileSync(join(repo, slow), slowText.replace("OUTCOME", "true"));
	// The gate's runner on the same bytes in the checkout: fresh-gate's stage invocation.
	const records = join(scratch.path, "gate-records");
	const gate = await sh(["python3", join(source, "scripts/suite-metrics.py"), "stage", "--runner", "bun",
		"--records", records, "--cwd", repo, "--tree", head, "--summary", `${records}.summary.json`,
		"--workers", "1", "--deadline", "120", slow], 60);
	expect(gate.rc, gate.out).toBe(0);
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", slow, "--tests", slow];
	const admitted = await sh(preflight, 120);
	expect(admitted.rc, admitted.out).toBe(0);
	expect(admitted.out).toContain(`PASS export-test:${slow}`);
	expect(admitted.out).not.toContain("timed out after 5000ms");
	// Control: the same 6 s test failing its assertion is still refused.
	writeFileSync(join(repo, slow), slowText.replace("OUTCOME", "false"));
	const refused = await sh(preflight, 120);
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain(`REFUSED EXPORT_TEST_FAILED ${slow} (exit 1)`);
}, fixtureDeadlineS(300) * 1000);

// PREFLIGHTWS1 (ompkit-1ra0d.54): a workspace package's test resolves its own node_modules in the export,
// as it does in the checkout. Control: a dependency the checkout lacks is still a real failure.
test("PREFLIGHTWS1: a workspace test resolves the package's own node_modules; a missing dependency is still refused", async () => {
	const dep = join(repo, "apps/x/node_modules/ws-fixture-dep");
	mkdirSync(dep, { recursive: true });
	writeFileSync(join(dep, "package.json"), '{ "name": "ws-fixture-dep", "version": "1.0.0", "main": "index.js" }\n');
	writeFileSync(join(dep, "index.js"), "module.exports = { answer: 42 };\n");
	const wsTest = "apps/x/test/dep.test.ts";
	mkdirSync(join(repo, "apps/x/test"), { recursive: true });
	const wsText = 'import { expect, test } from "bun:test";\nimport dep from "DEP";\ntest("dep", () => expect(dep.answer).toBe(42));\n';
	writeFileSync(join(repo, wsTest), wsText.replace("DEP", "ws-fixture-dep"));
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", wsTest, "--tests", wsTest];
	const admitted = await sh(preflight, 120);
	expect(admitted.rc, admitted.out).toBe(0);
	expect(admitted.out).toContain(`PASS export-test:${wsTest}`);
	// Control: a package that exists nowhere in the checkout is not resolved by the links.
	writeFileSync(join(repo, wsTest), wsText.replace("DEP", "ws-fixture-absent"));
	const refused = await sh(preflight, 120);
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain(`REFUSED EXPORT_TEST_FAILED ${wsTest} (exit 1)`);
}, fixtureDeadlineS(300) * 1000);

// PREFLIGHTAFFECTED1 (ompkit-1ra0d.198): `--tests affected` runs what the push gate's affected-test stage
// selects for the staged paths: the importer of a changed source runs (and its failure refuses), an
// unrelated failing suite is not selected. Planted: before this, "affected" was read as a file name.
test("PREFLIGHTAFFECTED1: --tests affected runs the changed source's importer and only it", async () => {
	const lib = "src/lib.ts";
	const importer = "tests/cli/importer.test.ts";
	const importer2 = "tests/cli/importer-two.test.ts";
	const unrelated = "tests/cli/unrelated.test.ts";
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, lib), "export const value = 1;\n");
	writeFileSync(join(repo, importer), 'import { expect, test } from "bun:test";\nimport { value } from "../../src/lib.ts";\ntest("value", () => expect(value).toBe(1));\n');
	writeFileSync(join(repo, importer2), 'import { expect, test } from "bun:test";\nimport { value } from "../../src/lib.ts";\ntest("value is odd", () => expect(value % 2).toBe(1));\n');
	writeFileSync(join(repo, unrelated), 'import { expect, test } from "bun:test";\ntest("never selected", () => expect(true).toBe(false));\n');
	expect((await sh(["git", "add", lib, importer, importer2, unrelated])).rc).toBe(0);
	expect((await sh(["git", "commit", "-qm", "affected fixture"])).rc).toBe(0);
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", lib, "--tests", "affected"];
	writeFileSync(join(repo, lib), "export const value = 1; // touched\n");
	const admitted = await sh(preflight, 120);
	expect(admitted.rc, admitted.out).toBe(0);
	// Two bun importers run as one parallel stage; each still gets its own verdict line.
	expect(admitted.out).toContain(`affected tests selected: ${importer2} ${importer}`);
	expect(admitted.out).toContain(`PASS export-test:${importer}`);
	expect(admitted.out).toContain(`PASS export-test:${importer2}`);
	expect(admitted.out).not.toContain(unrelated);
	// Control: the change breaks both importers, and the grouped run refuses each by name.
	writeFileSync(join(repo, lib), "export const value = 2;\n");
	const refused = await sh(preflight, 120);
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain(`REFUSED EXPORT_TEST_FAILED ${importer} (exit 1)`);
	expect(refused.out).toContain(`REFUSED EXPORT_TEST_FAILED ${importer2} (exit 1)`);
	// A path nothing imports selects nothing, and says so in the summary line the brief accepts.
	writeFileSync(join(repo, lib), "export const value = 1;\n");
	writeFileSync(join(repo, "notes.txt"), "no importer\n");
	const empty = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files", "notes.txt", "--tests", "affected"], 120);
	expect(empty.rc, empty.out).toBe(0);
	expect(empty.out).toContain("affected tests selected: none");
	expect(empty.out).toMatch(/; 0 export test file\(s\) run; affected selection empty/);
}, fixtureDeadlineS(300) * 1000);

// PREFLIGHTLEAK1 (ompkit-h3pto.22): every catchable termination retires the export; SIGKILL cannot, and hands
// the exact dead owner (pid and start) to the reaper instead. Plant: drop the installed hook and the SIGTERM
// case leaves the export.
test.each(["SIGTERM", "SIGINT", "SIGHUP", "SIGKILL"] as const)("PREFLIGHTLEAK1: %s cleans or hands the exact dead owner's export off safely", async (signal) => {
	const ready = join(scratch.path, `${signal}-ready`);
	const release = join(scratch.path, `${signal}-release`);
	const done = join(scratch.path, `${signal}-done`);
	const childEnv = isolatedExport(signal);
	writeFileSync(join(repo, suite), [
		"from pathlib import Path",
		"import os, time",
		"with open('.preflight-held', 'x'):",
		`    Path(${JSON.stringify(ready)}).write_text(str(os.getpid()))`,
		`    until = time.monotonic() + ${fixtureDeadlineS(30)}`,
		`    while not Path(${JSON.stringify(release)}).exists():`,
		"        if time.monotonic() >= until:",
		"            raise RuntimeError('fixture release was not observed')",
		"        time.sleep(0.025)",
		`Path(${JSON.stringify(done)}).touch()`,
		"",
	].join("\n"));
	const log = join(scratch.path, `${signal}.log`);
	const leader = join(scratch.path, `${signal}-owner`);
	let finished = false;
	const exited = runFixtureAsync([
		"sh", "-ec", 'printf "%s\\n" "$$" >"$1"; log=$2; shift 2; exec "$@" >"$log" 2>&1',
		"preflight-owner", leader, log, "sh", join(source, "scripts/commit-preflight.sh"), "--files", suite, "--tests", suite,
	], { cwd: repo, env: { ...env, ...childEnv }, floor_s: 45 }).then(
		result => ({ result }), error => ({ error }),
	).finally(() => { finished = true; });
	const liveness = defaultLiveness();
	let childPid = 0;
	let checked = false;
	try {
		const started = await pollUntil(() => existsSync(ready) ? Number(readFileSync(ready, "utf8")) : 0, {
			deadline_s: fixtureDeadlineS(15), interval_s: 0.025,
			classify: pid => pid > 0 ? "success" : finished ? "terminal" : "retry",
		});
		if (started.outcome !== "success") {
			const output = existsSync(log) ? readFileSync(log, "utf8") : "";
			throw new Error(`export suite did not reach the latch (${started.outcome}):\n${output}`);
		}
		childPid = started.observation as number;
		const owned = exportsLeft();
		expect(owned).toHaveLength(1);
		const dir = join(exportRoot, owned[0]!);
		const owner = await incarnation(safePid(readFileSync(leader, "utf8")));
		if (owner === null || finished || (await probeIncarnation(owner)).state !== "live") {
			throw new Error("preflight leader is not the live fixture incarnation");
		}
		process.kill(safePid(owner.pid), signal);
		const stopped = await exited;
		if ("error" in stopped) throw stopped.error;
		expect(stopped.result.rc).toBe(-constants.signals[signal]);
		if (signal !== "SIGKILL") {
			expect(exportsLeft(), "terminated preflight cannot leave the export owned by an untracked Python child").toEqual([]);
		} else {
			const deps = { liveness, run: defaultRunner, home: scratch.path, lsofTimeoutMs: 4000 };
			const fd = openSync(join(dir, ".owner"), "r");
			let held;
			try {
				held = inspectSession(dir, exportRoot, deps);
			} finally {
				closeSync(fd);
			}
			// export_tests validates owner_repo as canonical (realpath), so the record names the resolved repo.
			expect(held).toMatchObject({ action: "LIVE", reason: "owner-dead-but-open-fds-present", owner: { pid: owner.pid, repo: realpathSync(repo) } });
			// The record carries the incarnation, so the reaper proves the owner dead rather than pid-only.
			const record = readFileSync(join(dir, ".owner"), "utf8");
			expect(record).toContain(`pid=${owner.pid}\n`);
			expect(record).toContain(`process_start=${owner.start}`);
			expect(record).toContain(`argv0=`);
			// The reaper's classifier reads a different recorded start as a reused pid, never a dead owner.
			expect(isDead(await probeIncarnation({ pid: owner.pid, start: "Thu Jan  1 00:00:00 1970" }))).toBe(true);
			writeFileSync(release, "done\n");
			const readyToReap = await pollUntil(() => inspectSession(dir, exportRoot, deps),
				{ deadline_s: fixtureDeadlineS(20), interval_s: 0.25,
					classify: row => row.action === "REAP" ? "success" : "retry" });
			expect(readyToReap.outcome).toBe("success");
			const previous = process.env.XDG_STATE_HOME;
			process.env.XDG_STATE_HOME = join(scratch.path, "reaper-state");
			try {
				const verdict = applyReap(dir, exportRoot, readyToReap.observation as typeof held, {
					...deps, deadlineMs: Date.now() + fixtureDeadlineS(15) * 1000,
				});
				expect(verdict).toMatchObject({ action: "REAP", reason: "owner-dead-no-open-fds-applied" });
				expect(existsSync(dir)).toBe(false);
			} finally {
				if (previous === undefined) delete process.env.XDG_STATE_HOME;
				else process.env.XDG_STATE_HOME = previous;
			}
		}
		checked = true;
	} finally {
		writeFileSync(release, "done\n");
		const drained = await pollUntil(() => (childPid === 0 || existsSync(done) || !liveness.signalAlive(childPid)) &&
			(signal === "SIGKILL" || exportsLeft().length === 0), {
			deadline_s: fixtureDeadlineS(15), interval_s: 0.025, classify: finished => finished ? "success" : "retry",
		});
		await exited;
		if (checked) expect(drained.outcome, "fixture's owned child must drain").toBe("success");
	}
}, fixtureDeadlineS(65) * 1000);

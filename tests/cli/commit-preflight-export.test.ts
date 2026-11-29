// EXPORTPARITY1 (ompkit-fp72.120.16.195): commit-preflight --tests runs in the verdict's layout.
// The export is a stamped archive of the HEAD commit (export-subst fills source_revision), the
// judged bytes are overlaid, and `git init -q` makes it a history-free repository root, as in
// full-suite-verdict.sh. Planted: a suite that needs all three passes. Control: the same suite
// asserting a wrong stamp is still refused EXPORT_TEST_FAILED.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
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
};
const suite = "tests/cli/layout.test.py";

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

test("--tests export carries the stamp, the overlay record and a repository root; a wrong stamp is still refused", async () => {
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", suite, "--tests", suite];

	plant(head);
	const parity = await sh(preflight, 120);
	expect(parity.rc, parity.out).toBe(0);
	expect(parity.out).toContain("verdict layout ok");
	expect(parity.out).toContain(`export: HEAD ${head} + 1 overlaid, 0 deleted`);
	expect(parity.out).toContain(`PASS export-test:${suite}`);
	expect(parity.out).toMatch(/commit-preflight: \d+ checks, 0 refused\/unjudged, [^\n]*; 1 export test file\(s\) run/);

	// Control: a stamp the export does not carry is a real failure and stays refused.
	plant("0".repeat(40));
	const refused = await sh(preflight, 120);
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain("source_revision unstamped");
	expect(refused.out).toContain(`REFUSED EXPORT_TEST_FAILED ${suite} (exit 1)`);
}, fixtureDeadlineS(300) * 1000);

test("PREFLIGHTSUBST1: staged files retain Git archive substitutions from the base commit", async () => {
	const revision = await sh(["git", "log", "-1", "--format=%H %T %s %D", head]);
	expect(revision.rc, revision.out).toBe(0);
	writeFileSync(join(repo, "package.json"), '{\n  "source_revision": "$Format:%H$",\n  "version": "1.2.3"\n}\n');
	writeFileSync(join(repo, ".gitattributes"), "package.json export-subst\nstamped.txt export-subst\nignored.txt export-ignore\n");
	writeFileSync(join(repo, "stamped.txt"), "candidate: $Format:%H %T %s %D$\n");
	writeFileSync(join(repo, "raw.txt"), "$Format:%H$\n");
	writeFileSync(join(repo, "ignored.txt"), "must not be archived\n");
	mkdirSync(join(repo, ".git/info"), { recursive: true });
	writeFileSync(join(repo, ".git/info/attributes"), "local-ignore export-ignore\n");
	writeFileSync(join(repo, "local-ignore"), "must not be archived by the repository-local rule\n");
	writeFileSync(join(repo, ".git/configured attributes"), "configured-ignore export-ignore\n");
	const configured = await sh(["git", "config", "--local", "core.attributesFile", ".git/configured attributes"]);
	expect(configured.rc, configured.out).toBe(0);
	writeFileSync(join(repo, "configured-ignore"), "must not be archived by the configured rule\n");
	const stampTest = "tests/cli/substitution.test.py";
	writeFileSync(join(repo, stampTest), [
		"import json",
		"from pathlib import Path",
		"with open('package.json', encoding='utf-8') as handle:",
		"    package = json.loads(handle.read(65536))",
		`assert package["source_revision"] == ${JSON.stringify(head)}, "staged source_revision unstamped"`,
		`assert package["version"] == "1.2.3", "staged version lost"`,
		"with open('stamped.txt', encoding='utf-8') as handle:",
		`    assert handle.readline(1024).rstrip() == ${JSON.stringify(`candidate: ${revision.out.trimEnd()}`)}, "staged export-subst attribute or base metadata lost"`,
		"with open('raw.txt', encoding='utf-8') as handle:",
		"    assert handle.readline(1024).rstrip() == '$Format:%H$', 'unattributed file was expanded'",
		"assert not Path('ignored.txt').exists(), 'staged export-ignore was not honored'",
		"assert not Path('local-ignore').exists(), 'repository-local export-ignore was not honored'",
		"assert not Path('configured-ignore').exists(), 'configured export-ignore was not honored'",
		"",
	].join("\n"));
	const exportScratch = join(repo, "var/agent-tmp");
	mkdirSync(exportScratch, { recursive: true });
	const scratchBefore = readdirSync(exportScratch);
	const gitState = async () => {
		const refs = await sh(["git", "for-each-ref", "--format=%(refname) %(objectname)"]);
		const objects = await sh(["git", "count-objects", "-v"]);
		expect(refs.rc, refs.out).toBe(0);
		expect(objects.rc, objects.out).toBe(0);
		return [refs.out, objects.out];
	};
	const before = await gitState();
	const result = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files",
		"package.json", ".gitattributes", "stamped.txt", "raw.txt", "ignored.txt", "local-ignore",
		"configured-ignore", stampTest, "--tests", stampTest], 120);
	expect(result.rc, result.out).toBe(0);
	expect(result.out).toContain(`PASS export-test:${stampTest}`);
	expect(await gitState()).toEqual(before);
	expect(readdirSync(exportScratch)).toEqual(scratchBefore);
}, fixtureDeadlineS(180) * 1000);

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

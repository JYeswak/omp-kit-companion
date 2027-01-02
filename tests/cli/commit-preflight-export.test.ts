// PREFLIGHTREMOTE1 (ompkit-fp72.120.16.195): commit-preflight --tests is voluntary and remote-only.
// Nothing executes on the Studio: without a remote worker the run refuses EXPORT_REMOTE_UNAVAILABLE
// and leaves no export behind. Planted negative: the old Studio-local fallback would have run the
// suite and printed PASS export-test lines.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, preflightPathWithoutRch, runFixtureAsync } from "./fixture-process.ts";

const source = resolve(import.meta.dir, "../..");
const scratch = ownedTmp("commit-preflight-export");
const exportRoot = join(scratch.path, "repo", "var", "agent-tmp");
const exportPrefixes = ["commit-preflight-export.", "fresh-gate.export-test."];
const cleanupExports = () => {
	for (const root of [exportRoot, scratch.path]) {
		if (!existsSync(root)) continue;
		for (const name of readdirSync(root)) {
			if (exportPrefixes.some(prefix => name.startsWith(prefix))) rmSync(join(root, name), { recursive: true, force: true });
		}
	}
};
afterEach(cleanupExports);
afterAll(() => {
	cleanupExports();
	scratch.cleanup();
});
const repo = join(scratch.path, "repo");
const noRemotePath = preflightPathWithoutRch(scratch.path);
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
const exportsLeft = () => existsSync(exportRoot)
	? readdirSync(exportRoot).filter(name => exportPrefixes.some(prefix => name.startsWith(prefix)))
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

test("PREFLIGHTREMOTE1: --tests is remote-only; without rch it refuses and never runs the suite locally", async () => {
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", suite, "--tests", suite];

	plant(head);
	const refused = await sh(preflight, 120, repo, { ...isolatedExport("normal"), PATH: noRemotePath });
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	// Planted negative: the old Studio-local fallback would have run the suite and passed.
	expect(refused.out).not.toContain("verdict layout ok");
	expect(refused.out).not.toContain(`PASS export-test:${suite}`);
	expect(refused.out).not.toContain("== export-test:");
	expect(exportsLeft()).toEqual([]);

	// Control: the staged-only default still passes the same files with no test run.
	const staged = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files", suite], 120, repo, isolatedExport("staged"));
	expect(staged.rc, staged.out).toBe(0);
	expect(staged.out).toMatch(/commit-preflight: \d+ checks, 0 refused\/unjudged/);
	expect(staged.out).not.toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(exportsLeft()).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

test.each([["populated", "native"], ["empty", "native"], ["empty", "planted-cache-fault"]] as const)("PREFLIGHTSUBST1: %s HEAD %s archive never executes locally; --tests refuses remote-unavailable", async (headShape, route) => {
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

	// No remote worker on PATH: the run must refuse before any local execution.
	const testEnv = { ...isolatedExport(label), OMP_KIT_TEST_CASE_CWD: checkout, PATH: noRemotePath };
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
	expect(result.rc, result.out).toBe(1);
	expect(result.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	// The suite never executes on the Studio: no provenance output, no pass line, no local run.
	expect(result.out).not.toContain("PREFLIGHTSUBST1 staged archive verified");
	expect(result.out).not.toContain(`PASS export-test:${suite}`);
	expect(result.out).not.toContain("== export-test:");
	expect(await git("rev-parse", "HEAD")).toBe(stamp);
	expect(await git("replace", "-l")).toBe("");
	expect(await git("show", ":package.json")).toBe(pkg("1.2.4").trim());
	expect(readFileSync(join(checkout, "package.json"), "utf8")).toBe(pkg("9.9.9"));
}, fixtureDeadlineS(180) * 1000);

// ARCHPROV1 (ompkit-v66l.46): commit-preflight exports the staged package.json through
// native Git archive export-subst, carrying changed version fields and the declared HEAD
// stamp together in the history-free export without mutating the tracked source. The old
// raw checkout-index overlay leaves $Format:%H$ unexpanded and fails the same assertion;
// authentic file-modes and package-release consumers judge the export without bypass.
test("ARCHPROV1: real-Git export keeps staged package.json versions and export-subst stamp with authentic consumers", async () => {
	const checkout = join(scratch.path, "archive-provenance");
	for (const dir of ["scripts", "tests/cli"]) mkdirSync(join(checkout, dir), { recursive: true });
	const git = async (...args: string[]) => {
		const result = await sh(["git", ...args], 30, checkout);
		expect(result.rc, result.out).toBe(0);
		return result.out.trim();
	};
	expect((await sh(["git", "init", "-q", "--template=", checkout])).rc).toBe(0);
	const packageText = (version: string) => JSON.stringify({
		name: "omp-kit",
		version,
		omp: { version },
		source_revision: "$Format:%H$",
	}, null, 2) + "\n";
	writeFileSync(join(checkout, ".gitattributes"), "package.json export-subst\n");
	writeFileSync(join(checkout, "package.json"), packageText("1.2.3"));
	for (const file of ["tests/cli/file-modes.test.sh", "tests/cli/git-env-fixtures.sh",
		"scripts/br-shim.sh", "scripts/agent-spawn-env.sh", "scripts/agent-trailer-hook.sh", "scripts/close-guard.sh"]) {
		copyFileSync(join(source, file), join(checkout, file));
		chmodSync(join(checkout, file), 0o755);
	}
	await git("add", ".gitattributes", "package.json", "scripts", "tests/cli");
	expect((await sh(["git", "commit", "-qm", "seed archive provenance fixture"], 30, checkout)).rc).toBe(0);
	const stamp = await git("rev-parse", "HEAD");
	writeFileSync(join(checkout, "package.json"), packageText("1.2.4"));
	await git("add", "package.json");
	const tree = await git("write-tree");
	const snapshot = async () => ({
		head: await git("rev-parse", "HEAD"),
		status: (await sh(["git", "status", "--porcelain"], 30, checkout)).out,
		staged: await git("show", ":package.json"),
		worktree: readFileSync(join(checkout, "package.json"), "utf8"),
		replace: await git("replace", "-l"),
	});
	const sourceBefore = await snapshot();

	const exportScratch = join(scratch.path, "archive-provenance-export");
	mkdirSync(exportScratch, { recursive: true });
	const builder = [
		"import json, os, pathlib, sys",
		`sys.path.insert(0, ${JSON.stringify(join(source, "scripts"))})`,
		"from preflight_remote import build_export_archive",
		`root = pathlib.Path(${JSON.stringify(checkout)})`,
		`scratch = pathlib.Path(${JSON.stringify(exportScratch)})`,
		"env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}",
		"env.update(GIT_AUTHOR_NAME='fixture', GIT_AUTHOR_EMAIL='fixture@invalid',",
		"           GIT_COMMITTER_NAME='fixture', GIT_COMMITTER_EMAIL='fixture@invalid')",
		"objects = str(root / '.git' / 'objects')",
		"env['GIT_OBJECT_DIRECTORY'] = objects",
		"env['GIT_ALTERNATE_OBJECT_DIRECTORIES'] = json.dumps(objects)",
		"env['GIT_INDEX_FILE'] = str(root / '.git' / 'index')",
		`tree = ${JSON.stringify(tree)}`,
		"archive, _ = build_export_archive(scratch, root, env, tree, [])",
		"print('ARCHPROV_ARCHIVE=' + str(archive))",
	].join("\n");
	const built = await sh(["python3", "-B", "-c", builder], 60, checkout);
	expect(built.rc, built.out).toBe(0);
	const archive = join(exportScratch, "fresh-gate.export-test." + "0".repeat(24), "archive");
	expect(built.out).toContain("ARCHPROV_ARCHIVE=" + archive);

	const assertArchivePackage = () => {
		const raw = readFileSync(join(archive, "package.json"), "utf8");
		const pkg = JSON.parse(raw);
		if (raw.includes("$Format:%H$")) throw new Error("unexpanded export-subst marker");
		if (pkg.version !== "1.2.4" || pkg.omp?.version !== "1.2.4") throw new Error("staged version fields missing");
		if (!/^[0-9a-f]{40}$/.test(pkg.source_revision) || pkg.source_revision !== stamp) {
			throw new Error("declared export stamp missing");
		}
		return pkg;
	};
	expect(assertArchivePackage()).toMatchObject({ version: "1.2.4", omp: { version: "1.2.4" }, source_revision: stamp });
	const recorded = JSON.parse(readFileSync(join(archive, ".git/omp-kit-export.json"), "utf8"));
	expect(recorded).toMatchObject({ source_revision: stamp });
	expect(recorded.overlay).toContain("package.json");
	expect((await sh(["git", "-C", archive, "rev-parse", "--verify", "--quiet", "HEAD"], 20, archive)).rc).not.toBe(0);
	expect(await snapshot()).toEqual(sourceBefore);

	// Authentic file-modes consumer: exact revision + committed executable modes from the archive.
	const fileModes = await sh(["/bin/sh", join(archive, "tests/cli/file-modes.test.sh")], 30, archive,
		{ OMP_KIT_CASE_SOURCE_SHA: stamp });
	expect(fileModes.rc, fileModes.out).toBe(0);
	expect(fileModes.out).toContain("file-modes: 4 pass 0 fail");

	// Authentic package-release consumer: the exported stamp is accepted, never a consumer special case.
	const { packageSourceRevision } = await import("../../scripts/package-release.ts");
	const expanded = readFileSync(join(archive, "package.json"));
	expect(await packageSourceRevision(archive, expanded)).toBe(stamp);
	expect(await packageSourceRevision(archive, expanded, stamp)).toBe(stamp);

	// Planted old raw overlay: staged bytes overwrite the archive-stamped package.json.
	const rawOverlay = Buffer.from(readFileSync(join(checkout, "package.json")));
	expect(rawOverlay.toString()).toContain("$Format:%H$");
	writeFileSync(join(archive, "package.json"), rawOverlay);
	expect(() => assertArchivePackage()).toThrow();
	expect(await packageSourceRevision(archive, rawOverlay, stamp)).toBe(null);
	expect(await packageSourceRevision(archive, rawOverlay)).toBe(null);
	writeFileSync(join(archive, "package.json"), expanded);
	expect(assertArchivePackage().source_revision).toBe(stamp);

	// Wrong-stamp negative still refuses on both consumers.
	const wrong = Buffer.from(JSON.stringify({ ...JSON.parse(expanded.toString()), source_revision: "0".repeat(40) }, null, 2) + "\n");
	writeFileSync(join(archive, "package.json"), wrong);
	expect(() => assertArchivePackage()).toThrow();
	expect(await packageSourceRevision(archive, wrong, stamp)).toBe(null);
	expect((await sh(["git", "-C", archive, "rev-parse", "--verify", "--quiet", "HEAD"], 20, archive)).rc).not.toBe(0);
	writeFileSync(join(archive, "package.json"), expanded);
}, fixtureDeadlineS(120) * 1000);

test("PREFLIGHTREMOTE1: a refused remote run retires the export with no local heavy run", async () => {
	writeFileSync(join(repo, suite), "import time\ntime.sleep(5)\nraise RuntimeError('this fixture must never execute on the Studio')\n");
	const result = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files", suite, "--tests", suite],
		25, repo, { ...isolatedExport("timeout"), PATH: noRemotePath });
	expect(result.rc, result.out).toBe(1);
	expect(result.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(result.out).not.toContain("RUNTIME_BUDGET_EXCEEDED");
	expect(result.out).not.toContain(`PASS export-test:${suite}`);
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

test("PREFLIGHTMANIFEST1: a manifest test is dispatched remote-only; without rch it refuses and never runs", async () => {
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
		120, manifestRepo, { OMP_SRC: ompSource, PATH: noRemotePath },
	);
	expect(result.rc, result.out).toBe(1);
	expect(result.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(result.out).not.toContain("staged rule manifest ok");
	expect(result.out).not.toContain(`PASS export-test:${manifestTest}`);
}, fixtureDeadlineS(180) * 1000);

// --tests never runs a bun suite on the Studio: with no remote worker the run refuses.
test("a bun test is never executed by --tests on the Studio; the run refuses remote-unavailable", async () => {
	const slow = "tests/cli/slow.test.ts";
	writeFileSync(join(repo, slow), 'import { expect, test } from "bun:test";\ntest("six seconds", async () => {\n\tawait Bun.sleep(6000);\n\texpect(true).toBe(true);\n});\n');
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", slow, "--tests", slow];
	const refused = await sh(preflight, 120, repo, { PATH: noRemotePath });
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(refused.out).not.toContain(`PASS export-test:${slow}`);
	expect(refused.out).not.toContain("timed out after 5000ms");
	expect(exportsLeft()).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

// PREFLIGHTWS1 (ompkit-1ra0d.54): a workspace package's test resolves its own node_modules in the export,
// as it does in the checkout. Control: a dependency the checkout lacks is still a real failure.
test("PREFLIGHTWS1: a workspace test is dispatched remote-only; without rch it refuses and never runs", async () => {
	const dep = join(repo, "apps/x/node_modules/ws-fixture-dep");
	mkdirSync(dep, { recursive: true });
	writeFileSync(join(dep, "package.json"), '{ "name": "ws-fixture-dep", "version": "1.0.0", "main": "index.js" }\n');
	writeFileSync(join(dep, "index.js"), "module.exports = { answer: 42 };\n");
	const wsTest = "apps/x/test/dep.test.ts";
	mkdirSync(join(repo, "apps/x/test"), { recursive: true });
	const wsText = 'import { expect, test } from "bun:test";\nimport dep from "DEP";\ntest("dep", () => expect(dep.answer).toBe(42));\n';
	writeFileSync(join(repo, wsTest), wsText.replace("DEP", "ws-fixture-dep"));
	const preflight = ["sh", join(source, "scripts/commit-preflight.sh"), "--files", wsTest, "--tests", wsTest];
	const refused = await sh(preflight, 120, repo, { PATH: noRemotePath });
	expect(refused.rc, refused.out).toBe(1);
	expect(refused.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(refused.out).not.toContain(`PASS export-test:${wsTest}`);
	expect(exportsLeft()).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

// PREFLIGHTAFFECTED1 (ompkit-1ra0d.198): `--tests affected` selects what the push gate's affected-test stage
// selects for the staged paths, then dispatches remote-only: the importer of a changed source is selected
// (and without a remote worker the run refuses), an unrelated failing suite is not selected.
// Planted: before this, "affected" was read as a file name.
test("PREFLIGHTAFFECTED1: --tests affected selects the changed source's importer and dispatches remote-only", async () => {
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
	const refused = await sh(preflight, 120, repo, { PATH: noRemotePath });
	// Affected mode is author feedback: no worker is unrun, not a passing test verdict.
	expect(refused.rc, refused.out).toBe(0);
	expect(refused.out).toContain(`affected tests selected: ${importer2} ${importer}`);
	expect(refused.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(refused.out).toContain("affected selection 2 files; remote not run (no worker)");
	expect(refused.out).not.toContain("affected test file(s) run; green");
	expect(refused.out).not.toContain("== export-test:");
	expect(refused.out).not.toContain(`PASS export-test:${importer}`);
	expect(refused.out).not.toContain(unrelated);
	// A path nothing imports selects nothing, and says so in the summary line the brief accepts.
	writeFileSync(join(repo, lib), "export const value = 1;\n");
	writeFileSync(join(repo, "notes.txt"), "no importer\n");
	const empty = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files", "notes.txt", "--tests", "affected"], 120);
	expect(empty.rc, empty.out).toBe(0);
	expect(empty.out).toContain("affected tests selected: none");
	expect(empty.out).toMatch(/; 0 export test file\(s\) run; affected selection empty/);
}, fixtureDeadlineS(300) * 1000);

// PREFLIGHTLEAK1 (ompkit-h3pto.22): a refused remote-only run retires its scratch and leaves no export
// behind. The signal-latch execution tests retired with the Studio-local runner: --tests never
// executes a suite on the Studio, so no latch can gate termination.
test("PREFLIGHTLEAK1: a refused remote-only run leaves no export behind", async () => {
	writeFileSync(join(repo, suite), "raise RuntimeError('this fixture must never execute on the Studio')\n");
	const result = await sh(["sh", join(source, "scripts/commit-preflight.sh"), "--files", suite, "--tests", suite],
		25, repo, { ...isolatedExport("refused-clean"), PATH: noRemotePath });
	expect(result.rc, result.out).toBe(1);
	expect(result.out).toContain("REFUSED EXPORT_REMOTE_UNAVAILABLE");
	expect(result.out).not.toContain(`PASS export-test:${suite}`);
	expect(exportsLeft(), "refused remote-only run cannot leave an export behind").toEqual([]);
}, fixtureDeadlineS(65) * 1000);

// RCHCAPPREFLIGHT (ompkit-x9msas.61): every actual remote dispatch is gated by the shared
// named-worker capacity helper before rch exec, with the real stage command and transferred
// tree bytes, an explicit RCH_WORKER scope, and the admitted worker pinned on --worker.
const capacityBin = join(scratch.path, "rch-capacity-bin");
mkdirSync(capacityBin, { recursive: true });
const capacityRch = join(capacityBin, "rch");
writeFileSync(capacityRch, `#!/usr/bin/env python3
import json, os, shutil, subprocess, sys, tempfile
argv = sys.argv[1:]
log = os.environ.get("RCH_STUB_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(argv) + "\\n")
mode = os.environ.get("RCH_STUB_MODE", "admit")
state_path = os.environ.get("RCH_STUB_STATE")
def load_state():
    if not state_path:
        return {}
    try:
        with open(state_path, encoding="utf-8") as handle:
            return json.loads(handle.read(65536))
    except (OSError, ValueError):
        return {}
def save_state(value):
    if state_path:
        with open(state_path, "w", encoding="utf-8") as handle:
            json.dump(value, handle)
workers = ("contabo-2", "contabo-3")
if argv[:2] == ["workers", "list"]:
    rows = [{"id": wid, "host": "10.0.0." + str(index + 2), "user": "root", "total_slots": 4, "tags": ["linux"]}
            for index, wid in enumerate(workers)]
    print(json.dumps({"success": True, "data": {"workers": rows}}))
    sys.exit(0)
if argv[:3] == ["daemon", "admission", "status"]:
    print(json.dumps({"success": True, "data": {"status": "open", "admission_closed": False, "maintenance_owner": None}}))
    sys.exit(0)
if argv and argv[0] == "workers" and len(argv) > 2 and argv[1] == "probe":
    print(json.dumps({"success": True, "data": {"results": [{"id": argv[2], "status": "ok"}]}}))
    sys.exit(0)
if argv and argv[0] == "workers" and len(argv) > 2 and argv[1] == "drain":
    state = load_state()
    state["status"] = "drained"
    save_state(state)
    print(json.dumps({"success": True, "data": {"worker": argv[2], "status": "drained"}}))
    sys.exit(0)
if argv and argv[0] == "workers" and len(argv) > 2 and argv[1] == "enable":
    state = load_state()
    state["status"] = "healthy"
    save_state(state)
    print(json.dumps({"success": True, "data": {"worker": argv[2], "status": "healthy"}}))
    sys.exit(0)
if argv and argv[0] == "status":
    status = load_state().get("status", "healthy")
    free = 30 * 1024 ** 3 + 1 if mode == "refuse" else 64 * 1024 ** 3
    rows = [{"id": wid, "status": status, "used_slots": 0, "total_slots": 4,
             "pressure_telemetry_fresh": True, "pressure_confidence": "high",
             "pressure_state": "healthy", "pressure_build_disk_free_bytes": free,
             "pressure_memory_pressure": 5} for wid in workers]
    print(json.dumps({"success": True, "data": {"daemon": {"workers": rows, "active_builds": [], "queued_builds": []}}}))
    sys.exit(0)
if argv and argv[0] == "admit":
    worker = argv[argv.index("--worker") + 1]
    print(json.dumps({"success": True, "data": {"selection": {"diagnostics": {"workers": [{"worker_id": worker, "final_decision": "admit", "final_reason": "requires 10 GiB free"}]}}}}))
    sys.exit(0)
if argv and argv[0] == "gc":
    worker = argv[argv.index("--workers") + 1]
    if "--apply" in argv:
        row = {"id": worker, "ok": True, "phase": "complete", "freed_kb": 1024}
    else:
        row = {"id": worker, "ok": True, "phase": "complete",
               "dirs": [{"path": "/opt/rch-cache/.rch-target-cache", "class": "target"}], "would_free_kb": 1024}
    print(json.dumps({"success": True, "data": {"workers": [row]}}))
    sys.exit(0)
if argv and argv[0] == "exec":
    if "--" not in argv:
        sys.exit(2)
    cmd = argv[argv.index("--") + 1:]
    base = os.getcwd()
    work_dir = tempfile.mkdtemp(prefix="rch-cap-stub-", dir=os.environ.get("TMPDIR") or ".")
    for name in os.listdir(base):
        if name in (".git", "var", "node_modules"):
            continue
        source_path = os.path.join(base, name)
        target_path = os.path.join(work_dir, name)
        if os.path.isdir(source_path) and not os.path.islink(source_path):
            shutil.copytree(source_path, target_path, symlinks=True)
        else:
            shutil.copy2(source_path, target_path, follow_symlinks=False)
    result = subprocess.run(cmd, cwd=work_dir, capture_output=True, text=True)
    sys.stdout.write(result.stdout)
    sys.stderr.write(result.stderr)
    sys.exit(result.returncode)
sys.exit(2)
`);
chmodSync(capacityRch, 0o755);

const RCH_CAPACITY_PY = `
import contextlib, io, json, os, runpy, subprocess, sys
from pathlib import Path
work = Path(sys.argv[1])
mode = sys.argv[2]
stub_dir = sys.argv[3]
log = Path(sys.argv[4])
state = Path(sys.argv[5])
module = os.environ.get("RCH_CAP_PREFLIGHT_MODULE") or "scripts/commit-preflight.py"
module_path = Path(module).resolve()
sys.path.insert(0, str(module_path.parent))
mod = runpy.run_path(str(module_path))
root = work / ("repo-" + mode)
root.mkdir(parents=True, exist_ok=True)
def git(*args):
    result = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    if result.returncode != 0:
        raise AssertionError("git " + " ".join(args) + " failed: " + result.stderr)
    return result.stdout.strip()
git("init", "-q")
git("config", "user.email", "fixture@example.invalid")
git("config", "user.name", "Fixture")
for directory in ("tests/cli", "scripts", ".github"):
    (root / directory).mkdir(parents=True, exist_ok=True)
tests = ["tests/cli/a.test.py", "tests/cli/b.test.ts", "tests/cli/c.test.ts"]
for path in tests:
    text = "print('head')\\n" if path.endswith(".py") else "export const bytes = 'head';\\n"
    (root / path).write_text(text)
(root / "scripts" / "suite-metrics.py").write_text(
    "import sys\\n" +
    "args = sys.argv[1:]\\n" +
    "runner = args[args.index('--runner') + 1]\\n" +
    "paths = [a for a in args if a.startswith('tests/')]\\n" +
    "if runner == 'scripts':\\n" +
    "    for p in paths:\\n" +
    "        kind = 'python-suite' if p.endswith('.py') else 'script-suite'\\n" +
    "        print('GREEN ' + kind + ' ' + p)\\n" +
    "else:\\n" +
    "    print('Ran ' + str(len(paths)) + ' tests across ' + str(len(paths)) + ' files.')\\n" +
    "    print('')\\n" +
    "    print(' ' + str(len(paths)) + ' pass')\\n" +
    "    print(' 0 fail')\\n"
)
(root / ".github" / "core-test-timings.json").write_text(json.dumps({
    "version": 1,
    "files": {path: 60000 for path in tests},
}))
git("add", "-A")
git("commit", "-q", "-m", "fixture head")
if mode == "refuse":
    tree = git("rev-parse", "HEAD^{tree}")
else:
    for path in tests:
        text = "print('staged')\\n" if path.endswith(".py") else "export const bytes = 'staged';\\n"
        (root / path).write_text(text)
    git("add", "--", *tests)
    staged_tree = git("write-tree")
    for path in tests:
        text = "print('unstaged')\\n" if path.endswith(".py") else "export const bytes = 'unstaged';\\n"
        (root / path).write_text(text)
    (root / ".github" / "core-test-timings.json").write_text(json.dumps({
        "version": 1, "files": {path: 1 for path in tests},
    }))
os.chdir(root)
env = dict(os.environ)
for key in list(env):
    if key.startswith("GIT_"):
        del env[key]
env["TMPDIR"] = str(work / "tmp")
env["PATH"] = str(stub_dir) + os.pathsep + env.get("PATH", "/usr/bin:/bin")
env["RCH_STUB_LOG"] = str(log)
env["RCH_STUB_STATE"] = str(state)
env["GIT_CEILING_DIRECTORIES"] = str(work)
if mode != "refuse":
    objects = git("rev-parse", "--path-format=absolute", "--git-path", "objects")
    priv = work / "objects"
    priv.mkdir(exist_ok=True)
    env["GIT_OBJECT_DIRECTORY"] = str(priv)
    env["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = json.dumps(objects)
g = mod["export_tests"].__globals__
g["admit_expected_bytes"] = lambda *a, **k: None
g["tracked_tree_bytes"] = lambda *a, **k: 1024
def read_log():
    if not log.exists():
        return []
    return [json.loads(line) for line in log.read_text().splitlines() if line.strip()]
def clear_log():
    if log.exists():
        log.write_text("")
if mode == "refuse":
    expected = mod["judged_tree_digest"](tree, env)
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        rc = mod["remote_export_tests"](["tests/cli/b.test.ts"], env, root, 1, None, tree)
    doc = {"rc": rc, "out": buffer.getvalue(), "log": read_log(), "expected": expected}
else:
    expected = mod["judged_tree_digest"](staged_tree, env)
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        rc_storage = mod["export_tests"](["tests/cli/b.test.ts"], env, root, root, 1)
    out_storage = buffer.getvalue()
    log_storage = read_log()
    clear_log()
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        rc_oversized = mod["export_tests"](tests, env, root, root, 2, author_selection=True)
    doc = {
        "rc_storage": rc_storage, "out_storage": out_storage, "log_storage": log_storage,
        "rc_oversized": rc_oversized, "out_oversized": buffer.getvalue(), "log_oversized": read_log(),
        "expected": expected, "staged_tree": staged_tree,
        "worktree_b": (root / "tests/cli/b.test.ts").read_text(),
    }
print(json.dumps(doc))
`;

type CapacityDoc = {
	rc?: number;
	out?: string;
	log?: string[][];
	expected?: string;
	rc_storage?: number;
	out_storage?: string;
	log_storage?: string[][];
	rc_oversized?: number;
	out_oversized?: string;
	log_oversized?: string[][];
	staged_tree?: string;
	worktree_b?: string;
};

async function runCapacityHarness(mode: "refuse" | "admit", label: string) {
	const work = join(scratch.path, `rch-cap-${label}`);
	mkdirSync(join(work, "tmp"), { recursive: true });
	const log = join(work, "rch.log");
	const state = join(work, "state.json");
	const result = await runFixtureAsync(
		["python3", "-I", "-B", "-", work, mode, capacityBin, log, state],
		{
			cwd: source,
			env: {
				...env,
				TMPDIR: join(work, "tmp"),
				GIT_CEILING_DIRECTORIES: work,
				RCH_STUB_LOG: log,
				RCH_STUB_STATE: state,
				RCH_STUB_MODE: mode === "refuse" ? "refuse" : "admit",
				RCH_WORKER: mode === "refuse" ? "contabo-2" : "contabo-3",
				OMP_KIT_RCH_MAINTENANCE_LOCK: join(work, "maintenance.lock"),
				RCH_CAP_PREFLIGHT_MODULE: process.env.RCH_CAP_PREFLIGHT_MODULE ?? join(source, "scripts/commit-preflight.py"),
				PATH: `${capacityBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
			},
			floor_s: fixtureDeadlineS(180),
			stdin: RCH_CAPACITY_PY,
		},
	);
	const decoder = new TextDecoder();
	const out = decoder.decode(result.stdout).trim();
	const err = decoder.decode(result.stderr).trim();
	let doc: CapacityDoc | null = null;
	try { doc = JSON.parse(out.split("\n").pop() ?? ""); } catch { doc = null; }
	return { rc: result.rc, out, err, doc };
}

test("RCHCAPPREFLIGHT refusal never dispatches", async () => {
	const got = await runCapacityHarness("refuse", "refuse");
	expect(got.doc, `RCHCAPPREFLIGHT_REFUSAL_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	const doc = got.doc!;
	expect(doc.rc, doc.out).toBe(1);
	expect(doc.out).toContain("REFUSED RCH_CAPACITY_REFUSED:");
	expect(doc.out).toContain("worker=contabo-2");
	expect(doc.out).toContain("free_bytes=32212254721");
	expect(doc.out).toContain("reclaimed_bytes=1048576");
	expect(doc.out).toContain("reclaim_attempted=true");
	expect(doc.out).toContain("reason=insufficient_capacity");
	const needed = Number(doc.out?.match(/needed_bytes=(\d+)/)?.[1] ?? "0");
	expect(needed, "real stage transfer bytes must be included in the capacity need").toBeGreaterThan(32212254721);
	expect(doc.out).not.toContain("== export-test-remote:");
	expect(doc.out).not.toContain("EXPORT-TREE-DIGEST");
	const log = doc.log ?? [];
	expect(log.some(argv => argv[0] === "gc" && argv.includes("--apply") && argv.includes("contabo-2"))).toBe(true);
	expect(log.some(argv => argv[0] === "exec")).toBe(false);
	expect(JSON.stringify(log)).not.toContain("contabo-3");
}, fixtureDeadlineS(120) * 1000);

test("RCHCAPPREFLIGHT named capacity gates actual remote dispatch", async () => {
	const got = await runCapacityHarness("admit", "admit");
	expect(got.doc, `RCHCAPPREFLIGHT_ADMIT_JSON ${got.out}\\n${got.err}`).not.toBeNull();
	const doc = got.doc!;
	expect(doc.rc_storage, doc.out_storage).toBe(0);
	expect(doc.out_storage).toContain(`EXPORT-TREE-DIGEST ${doc.expected}`);
	expect(doc.out_storage).toContain("Ran 1 tests across 1 files.");
	expect(doc.worktree_b).toBe("export const bytes = 'unstaged';\n");
	const storageLog = doc.log_storage ?? [];
	const storageExec = storageLog.filter(argv => argv[0] === "exec");
	expect(storageExec.length).toBe(1);
	expect(storageExec[0].includes("--job")).toBe(true);
	expect(storageExec[0].includes("--require-remote")).toBe(true);
	expect(storageExec[0].join(" ")).toContain("--worker contabo-3");
	expect(storageExec[0].join(" ")).toContain("tests/cli/b.test.ts");
	const storageAdmit = storageLog
		.map((argv, index) => ({ argv, index }))
		.filter(item => item.argv[0] === "admit");
	expect(storageAdmit.length).toBe(1);
	expect(storageAdmit[0].argv.includes("--job")).toBe(true);
	expect(storageAdmit[0].argv.join(" ")).toContain("--worker contabo-3");
	expect(storageAdmit[0].argv.join(" ")).toContain("scripts/suite-metrics.py");
	expect(storageAdmit[0].argv.join(" ")).toContain("tests/cli/b.test.ts");
	const storageList = storageLog.findIndex(argv => argv[0] === "workers" && argv[1] === "list");
	expect(storageList).toBeGreaterThanOrEqual(0);
	expect(storageList).toBeLessThan(storageAdmit[0].index);
	expect(storageAdmit[0].index).toBeLessThan(storageLog.findIndex(argv => argv[0] === "exec"));
	expect(JSON.stringify(storageLog)).not.toContain("contabo-2");

	expect(doc.rc_oversized, doc.out_oversized).toBe(0);
	expect(doc.out_oversized).toContain("preflight-route: remote selected=3 unseen=0");
	expect(doc.out_oversized).toContain(`EXPORT-TREE-DIGEST ${doc.expected}`);
	expect(doc.out_oversized).toContain("GREEN python-suite tests/cli/a.test.py");
	expect(doc.out_oversized).toContain("Ran 2 tests across 2 files.");
	expect(doc.out_oversized).toContain(" 0 fail");
	const oversizedLog = doc.log_oversized ?? [];
	const execItems = oversizedLog.map((argv, index) => ({ argv, index })).filter(item => item.argv[0] === "exec");
	expect(execItems.length).toBe(2);
	for (const item of execItems) {
		expect(item.argv.includes("--job")).toBe(true);
		expect(item.argv.includes("--require-remote")).toBe(true);
		expect(item.argv.join(" ")).toContain("--worker contabo-3");
		expect(item.argv.join(" ")).not.toContain("contabo-2");
	}
	const scriptsExec = execItems.find(item => item.argv.join(" ").includes("tests/cli/a.test.py"));
	const bunExec = execItems.find(item => item.argv.join(" ").includes("tests/cli/b.test.ts") && item.argv.join(" ").includes("tests/cli/c.test.ts"));
	expect(scriptsExec).toBeDefined();
	expect(bunExec).toBeDefined();
	const stageWorkers = (argv: string[]) => argv[argv.indexOf("--workers") + 1];
	expect(stageWorkers(scriptsExec!.argv)).toBe("1");
	expect(stageWorkers(bunExec!.argv)).toBe("2");
	const listItems = oversizedLog.map((argv, index) => ({ argv, index })).filter(item => item.argv[0] === "workers" && item.argv[1] === "list");
	const admitItems = oversizedLog.map((argv, index) => ({ argv, index })).filter(item => item.argv[0] === "admit");
	expect(listItems.length).toBe(2);
	expect(admitItems.length).toBe(2);
	for (const item of admitItems) {
		expect(item.argv.includes("--job")).toBe(true);
		expect(item.argv.join(" ")).toContain("--worker contabo-3");
		expect(item.argv.join(" ")).toContain("scripts/suite-metrics.py");
	}
	for (let group = 0; group < 2; group++) {
		expect(listItems[group].index).toBeLessThan(admitItems[group].index);
		expect(admitItems[group].index).toBeLessThan(execItems[group].index);
	}
	expect(JSON.stringify(oversizedLog)).not.toContain("contabo-2");
}, fixtureDeadlineS(180) * 1000);

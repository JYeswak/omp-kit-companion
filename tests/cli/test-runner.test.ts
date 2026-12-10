import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { createHash } from "node:crypto";
import { CASE_HEADER } from "../../src/case-corpus.ts";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { resolveOmpIdentity, verifyTernOmpSource } from "../../src/paths.ts";
import { nativeCacheEnv, writeBundledHarness, writeReleaseManifest } from "./release-manifest-fixture.ts";
import { countCaseRows, runFastTest, type FastTestInput, type FastTestReport, type MatcherObservationInput, type MatcherObservationReport } from "../../src/test-runner.ts";
import { EXTERNAL_PACK_LIMITS, readExternalPackSnapshot, runExternalPackTest } from "../../src/external-pack.ts";
import { run as kitlibRun } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

 const REPO_ROOT = resolve(import.meta.dir, "../..");
 // l9pt box 4: suite-owned TMPDIR. Fixtures must never land in the ambient
 // session TMPDIR (fleet debris regrew session-omp-test to 1.2G); this suite
 // redirects tmpdir() into an isolated repo-scratch dir it removes itself.
 let suiteTmp = "";
 const savedSuiteEnv = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
 function dirBytes(root: string): number {
 	let total = 0;
 	const stack = [root];
 	while (stack.length > 0) {
 		const current = stack.pop()!;
 		let entries = [];
 		try { entries = readdirSync(current); } catch { continue; }
 		for (const entry of entries) {
 			const path = join(current, entry);
 			let stat = null;
 			try { stat = lstatSync(path); } catch { continue; }
 			if (stat.isDirectory() && !stat.isSymbolicLink()) stack.push(path);
 			else total += stat.size;
 		}
 	}
 	return total;
 }
 let fixtureBase = "";
 let releaseRoot = "";
 let stableExecutable = "";
 let matcherRoot = "";
 let matcherExecutable = "";
 let matcherCaller = "";
let nativePath = "";
let suiteManifest = "";
function countRuleRows(root: string): { rules: number; ttsrRules: number } {
	const rules = readdirSync(join(root, "rules")).filter((name) => name.endsWith(".md"));
	const ttsrRules = readFileSync(join(root, "MANIFEST.tsv"), "utf8").split("\n").slice(1).filter((row) => row.trim() !== "" && row.split("\t")[2] !== "always").length;
	return { rules: rules.length, ttsrRules };
}
function copyPackResources(destination: string): void {
	for (const directory of ["rules", "retired", "cases", "policy", "extensions"]) {
		cpSync(join(REPO_ROOT, directory), join(destination, directory), { recursive: true });
	}
	for (const file of ["MANIFEST.tsv"]) writeFileSync(join(destination, file), readFileSync(suiteManifest));
	mkdirSync(join(destination, "scripts"), { recursive: true });
	for (const file of ["rule-class.ts"]) {
		writeFileSync(join(destination, "scripts", file), readFileSync(join(REPO_ROOT, "scripts", file)));
	}
	writeBundledHarness(destination);
}

function snapshotTree(root: string): string {
	const entries: string[] = [];
	const visit = (directory: string) => {
		for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const path = join(directory, entry.name);
			const stat = lstatSync(path);
			const name = relative(root, path);
			entries.push(`${name}\t${stat.mode & 0o777}\t${stat.size}\t${stat.mtimeMs}`);
			if (stat.isFile() && /\.(?:md|ts|tsv|json|ya?ml|sh|txt)$/i.test(entry.name)) {
				entries.push(readFileSync(path, "utf8"));
			}
			if (entry.isDirectory()) visit(path);
			else if (entry.isSymbolicLink()) entries.push(`${name}\t->${readlinkSync(path)}`);
		}
	};
	visit(root);
	return entries.join("\n");
}

function makeTestHome(name: string): string {
	const home = join(fixtureBase, name);
	for (const path of [
		home,
		join(home, "tmp"),
		join(home, "xdg-config"),
		join(home, "xdg-cache"),
		join(home, "xdg-data"),
		join(home, "xdg-state"),
		join(home, "bun-install"),
	]) mkdirSync(path, { recursive: true });
	writeFileSync(join(home, "operator-canary"), `${name}:unchanged\n`);
	return home;
}

function environment(home: string, pathValue: string): Record<string, string> {
	return {
		...nativeCacheEnv,
		HOME: home,
		TMPDIR: join(home, "tmp"),
		TMP: join(home, "tmp"),
		TEMP: join(home, "tmp"),
		XDG_CONFIG_HOME: join(home, "xdg-config"),
		XDG_CACHE_HOME: join(home, "xdg-cache"),
		XDG_DATA_HOME: join(home, "xdg-data"),
		XDG_STATE_HOME: join(home, "xdg-state"),
		BUN_INSTALL: join(home, "bun-install"),
		PATH: pathValue,
		OMP_KIT_CASE_CWD: process.env.OMP_KIT_CASE_CWD || process.env.GITHUB_WORKSPACE || REPO_ROOT,
	};
}

function withOmpIdentity(env: Record<string, string>, launcher: string, source: string): Record<string, string> {
	return { ...env, OMP: launcher, OMP_BIN: launcher, OMP_PATH: launcher, OMP_SRC: source };
}

function withoutAmbientNative(command: string[], source: string | undefined): string[] {
	if (!source) return command;
	const roots = new Set<string>();
	for (let directory = source; ; directory = dirname(directory)) {
		const candidate = join(directory, "node_modules", "@oh-my-pi", "pi-natives");
		if (existsSync(join(candidate, "package.json"))) roots.add(realpathSync(candidate));
		if (dirname(directory) === directory) break;
	}
	if (roots.size === 0) return command;
	if (process.platform === "darwin") {
		const policy = ["(version 1)", "(allow default)",
			...[...roots].map(root => `(deny file-read* (subpath ${JSON.stringify(root)}))`)].join("\n");
		return ["/usr/bin/sandbox-exec", "-p", policy, ...command];
	}
	const bubblewrap = process.platform === "linux" ? Bun.which("bwrap") : null;
	if (!bubblewrap) throw new Error("Missing-native fixture requires OS containment when an ancestor supplies pi-natives");
	return [bubblewrap, "--ro-bind", "/", "/", "--bind", fixtureBase, fixtureBase,
		...[...roots].flatMap(root => ["--tmpfs", root]),
		"--proc", "/proc", "--dev", "/dev", "--die-with-parent", "--", ...command];
}

function invoke(input: FastTestInput, env: Record<string, string>, missingNativeSource?: string) {
	const result = Bun.spawnSync(withoutAmbientNative([stableExecutable], missingNativeSource), {
		cwd: fixtureBase,
		env: { ...env, OMP_KIT_TEST_INPUT: JSON.stringify(input) },
		stdout: "pipe",
		stderr: "pipe",
	});
	const stdout = result.stdout.toString();
	const stderr = result.stderr.toString();
	const report = JSON.parse(stdout) as FastTestReport;
	return { result, stdout, stderr, report };
}
async function invokeMatcher(input: MatcherObservationInput, env: Record<string, string>, cwd = fixtureBase, missingNativeSource?: string) {
	const child = Bun.spawn(withoutAmbientNative([matcherCaller], missingNativeSource), {
		cwd, env: { ...env, OMP_KIT_MATCHER_INPUT: JSON.stringify(input) }, stdout: "pipe", stderr: "pipe",
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
	]);
	if (exitCode !== 0) throw new Error(`matcher caller failed (${exitCode}): ${stdout}\n${stderr}`);
	const report = JSON.parse(stdout) as MatcherObservationReport;
	return { result: { exitCode }, stdout, stderr, report };
}

function createOmpWithoutNative(root: string): { launcher: string; source: string } {
	const versioned = join(root, "releases", "v-test");
	const source = join(versioned, "src");
	const launcher = join(root, "bin", "omp");
	for (const path of [join(source, "export"), join(source, "capability"), join(source, "discovery"), join(versioned, "dist"), dirname(launcher)]) {
		mkdirSync(path, { recursive: true });
	}
	writeFileSync(join(versioned, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "18.4.2" }));
	writeFileSync(join(versioned, "dist", "cli.js"), "#!/bin/sh\nexit 0\n");
	chmodSync(join(versioned, "dist", "cli.js"), 0o755);
	for (const relativePath of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) {
		writeFileSync(join(source, relativePath), "export {};\n");
	}
	symlinkSync(join(versioned, "dist", "cli.js"), launcher);
	return { launcher, source };
}

function createPlantedRelease(): { root: string; stable: string; executable: string } {
	const prefix = join(fixtureBase, "plant-kit");
	const root = join(prefix, "releases", "v1.0.0");
	mkdirSync(join(root, "bin"), { recursive: true });
	copyPackResources(root);
	const executable = join(root, "bin", "omp-kit");
	cpSync(join(releaseRoot, "bin", "omp-kit"), executable);
	chmodSync(executable, 0o755);
	writeReleaseManifest(root);
	const stable = join(prefix, "bin", "omp-kit");
	mkdirSync(dirname(stable), { recursive: true });
	symlinkSync(executable, stable);

	const rulePath = join(root, "rules", "kit-close-reason-no-evidence.md");
	const original = readFileSync(rulePath, "utf8");
	const planted = original.replace(/^condition:\r?\n(?:[ \t].*\r?\n)+(?=scope:)/m, "condition:\n  - '.'\n");
	if (planted === original) throw new Error("quiet-prefix fixture could not replace the temporary rule condition");
	writeFileSync(rulePath, planted);
	return { root, stable, executable };
}

function createCountMismatchRelease(name: string): { root: string; stable: string; executable: string } {
	const prefix = join(fixtureBase, name);
	const root = join(prefix, "releases", "v1.0.0");
	mkdirSync(join(root, "bin"), { recursive: true });
	copyPackResources(root);
	const executable = join(root, "bin", "omp-kit");
	cpSync(join(releaseRoot, "bin", "omp-kit"), executable);
	chmodSync(executable, 0o755);
	const casesPath = join(root, "cases", "cases.tsv");
	const raw = readFileSync(casesPath, "utf8");
	const quiet = raw.split(/\r?\n/).find(row => {
		const columns = row.split("\t");
		return row.trim() !== "" && !row.startsWith("#") && columns.length >= 6 && columns[1] === "quiet";
	});
	if (!quiet) throw new Error("case-count fixture needs a quiet corpus row");
	const columns = quiet.split("\t");
	columns[6] = `${columns[6] ?? ""} planted denominator mismatch`.trim();
	writeFileSync(casesPath, `${raw}${raw.endsWith("\n") ? "" : "\n"}${columns.join("\t")}\n`);
	writeReleaseManifest(root);
	const stable = join(prefix, "bin", "omp-kit");
	mkdirSync(dirname(stable), { recursive: true });
	symlinkSync(executable, stable);
	return { root, stable, executable };
}

 beforeAll(async () => {
 	suiteTmp = ownedTmp("suite-fast-test", { root: join(REPO_ROOT, "var/agent-tmp") }).path;
 	process.env.TMPDIR = suiteTmp;
 	process.env.TMP = suiteTmp;
 	process.env.TEMP = suiteTmp;
	// Source fixtures bind current rules, never an ignored manifest left by an older build.
	const manifest = await kitlibRun(["sh", join(REPO_ROOT, "scripts", "build-manifest.sh"), "--stdout"], {
		deadline_s: 60,
		cwd: REPO_ROOT,
		env: {
			PATH: process.env.PATH ?? "/usr/bin:/bin",
			HOME: process.env.HOME ?? suiteTmp,
			TMPDIR: suiteTmp, TMP: suiteTmp, TEMP: suiteTmp,
		},
	});
	if (manifest.rc !== 0 || manifest.timed_out) {
		throw new Error(`source manifest generation failed (rc=${manifest.rc}, timed_out=${manifest.timed_out}): ${manifest.stdout.toString()}\n${manifest.stderr.toString()}`);
	}
	suiteManifest = join(suiteTmp, "MANIFEST.tsv");
	writeFileSync(suiteManifest, manifest.stdout);
 	fixtureBase = ownedTmp("omp-kit-fast-test").path;
	const installedOmp = resolveOmpIdentity(process.env);
	const toolBin = join(fixtureBase, "native-tools");
	mkdirSync(toolBin);
	symlinkSync(process.execPath, join(toolBin, "bun"));
	symlinkSync(installedOmp.launcher, join(toolBin, "omp"));
	// The admission proof needs Git; provide the suite's own, as for bun and omp.
	const git = Bun.which("git");
	if (!git) throw new Error("fast-test fixtures need git on the suite PATH");
	symlinkSync(git, join(toolBin, "git"));
	// Baseline matcher fixtures do not inherit optional operator tools such as rch.
	nativePath = [toolBin, "/usr/bin", "/bin"].join(delimiter);
	// A real ambient native package makes both OS containment branches observable.
	const ambientScope = join(fixtureBase, "node_modules", "@oh-my-pi");
	mkdirSync(ambientScope, { recursive: true });
	symlinkSync(installedOmp.nativeRoot, join(ambientScope, "pi-natives"), "dir");
	const prefix = join(fixtureBase, "kit");
	releaseRoot = join(prefix, "releases", "v1.0.0");
	mkdirSync(join(releaseRoot, "bin"), { recursive: true });
	copyPackResources(releaseRoot);

	const buildRoot = join(fixtureBase, "builder");
	const buildEnv = {
		HOME: join(buildRoot, "home"),
		TMPDIR: join(buildRoot, "tmp"),
		XDG_CONFIG_HOME: join(buildRoot, "xdg-config"),
		XDG_CACHE_HOME: join(buildRoot, "xdg-cache"),
		XDG_DATA_HOME: join(buildRoot, "xdg-data"),
		XDG_STATE_HOME: join(buildRoot, "xdg-state"),
		BUN_INSTALL: join(buildRoot, "bun-install"),
		PATH: process.env.PATH ?? "/usr/bin:/bin",
	};
	for (const key of ["HOME", "TMPDIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "BUN_INSTALL"] as const) {
		mkdirSync(buildEnv[key], { recursive: true });
	}
	const executable = join(releaseRoot, "bin", "omp-kit");
	const build = Bun.spawnSync([
		process.execPath,
		"build",
		join(REPO_ROOT, "tests", "cli", "test-runner-fixture.ts"),
		"--compile",
		"--no-compile-autoload-dotenv",
		"--no-compile-autoload-bunfig",
		"--no-compile-autoload-tsconfig",
		`--outfile=${executable}`,
	], { cwd: REPO_ROOT, env: { ...buildEnv, TMP: buildEnv.TMPDIR, TEMP: buildEnv.TMPDIR }, stdout: "pipe", stderr: "pipe" });
	if (build.exitCode !== 0) throw new Error(`fixture compile failed (${build.exitCode}): ${build.stdout.toString()}\n${build.stderr.toString()}`);
	chmodSync(executable, 0o755);
	writeReleaseManifest(releaseRoot);
	stableExecutable = join(prefix, "bin", "omp-kit");
	mkdirSync(dirname(stableExecutable), { recursive: true });
	symlinkSync(executable, stableExecutable);
	matcherRoot = join(fixtureBase, "matcher-kit", "releases", "v1.0.0");
	mkdirSync(join(matcherRoot, "bin"), { recursive: true });
	copyPackResources(matcherRoot);
	const matcherBinary = join(matcherRoot, "bin", "omp-kit");
	const matcherBuild = Bun.spawnSync([
		process.execPath,
		"build",
		join(REPO_ROOT, "src", "cli.ts"),
		"--compile",
		"--no-compile-autoload-dotenv",
		"--no-compile-autoload-bunfig",
		"--no-compile-autoload-tsconfig",
		`--outfile=${matcherBinary}`,
	], { cwd: REPO_ROOT, env: { ...buildEnv, TMP: buildEnv.TMPDIR, TEMP: buildEnv.TMPDIR }, stdout: "pipe", stderr: "pipe" });
	if (matcherBuild.exitCode !== 0) throw new Error(`matcher CLI compile failed (${matcherBuild.exitCode}): ${matcherBuild.stdout.toString()}\n${matcherBuild.stderr.toString()}`);
	chmodSync(matcherBinary, 0o755);
	writeReleaseManifest(matcherRoot);
	matcherExecutable = join(fixtureBase, "matcher-kit", "bin", "omp-kit");
	mkdirSync(dirname(matcherExecutable), { recursive: true });
	symlinkSync(matcherBinary, matcherExecutable);
	const callerSource = join(fixtureBase, "matcher-caller.ts");
	writeFileSync(callerSource, [
		`import { runMatcherObservation } from ${JSON.stringify(join(REPO_ROOT, "src", "test-runner.ts"))};`,
		"const input = JSON.parse(process.env.OMP_KIT_MATCHER_INPUT ?? \"null\");",
		"const report = await runMatcherObservation(input);",
		"process.stdout.write(JSON.stringify(report));",
	].join("\n"));
	matcherCaller = join(fixtureBase, "matcher-caller");
	const callerBuild = Bun.spawnSync([
		process.execPath,
		"build",
		callerSource,
		"--compile",
		"--no-compile-autoload-dotenv",
		"--no-compile-autoload-bunfig",
		"--no-compile-autoload-tsconfig",
		`--outfile=${matcherCaller}`,
	], { cwd: REPO_ROOT, env: { ...buildEnv, TMP: buildEnv.TMPDIR, TEMP: buildEnv.TMPDIR }, stdout: "pipe", stderr: "pipe" });
	if (callerBuild.exitCode !== 0) throw new Error(`matcher caller compile failed (${callerBuild.exitCode}): ${callerBuild.stdout.toString()}\n${callerBuild.stderr.toString()}`);
	chmodSync(matcherCaller, 0o755);
});

 afterAll(() => {
 	if (fixtureBase) rmSync(fixtureBase, { recursive: true, force: true });
 	if (savedSuiteEnv.TMPDIR === undefined) delete process.env.TMPDIR;
 	else process.env.TMPDIR = savedSuiteEnv.TMPDIR;
 	if (savedSuiteEnv.TMP === undefined) delete process.env.TMP;
 	else process.env.TMP = savedSuiteEnv.TMP;
 	if (savedSuiteEnv.TEMP === undefined) delete process.env.TEMP;
 	else process.env.TEMP = savedSuiteEnv.TEMP;
 	if (suiteTmp) rmSync(suiteTmp, { recursive: true, force: true });
 });

 test("suite TMPDIR discipline: a fixture cycle leaves session-omp-test unchanged in size", () => {
 	expect(tmpdir()).toBe(suiteTmp); // tempsafe: asserts the suite redirected tmpdir, creates nothing
 	const session = join(REPO_ROOT, "var/agent-tmp", "session-omp-test");
 	if (!existsSync(session)) return;
 	const before = dirBytes(session);
 	const probe = ownedTmp("omp-kit-tmpdir-probe").path;
 	writeFileSync(join(probe, "payload"), "x".repeat(65536));
 	rmSync(probe, { recursive: true, force: true });
 	expect(dirBytes(session)).toBe(before);
 });

describe("runFastTest", () => {
	test("runs the real packaged matcher and reports missing install, project shadow, and live as unverified or not run", () => {
		const identity = resolveOmpIdentity(process.env);
		const home = makeTestHome("positive-home");
		const project = join(fixtureBase, "project");
		const projectRules = join(project, ".omp", "rules");
		mkdirSync(projectRules, { recursive: true });
		writeFileSync(join(projectRules, "kit-close-reason-no-evidence.md"), "project-local shadow\n");
		const projectMarker = join(fixtureBase, "project-command-ran");
		const projectScript = join(project, "must-not-run.sh");
		writeFileSync(projectScript, `#!/bin/sh\nprintf executed > '${projectMarker}'\n`);
		chmodSync(projectScript, 0o755);
		const input: FastTestInput = { root: releaseRoot, executablePath: stableExecutable, home, project };
		const env = withOmpIdentity(environment(home, nativePath), identity.launcher, identity.source);
		const homeBefore = snapshotTree(home);
		const projectBefore = snapshotTree(project);
		const releaseBefore = snapshotTree(dirname(dirname(stableExecutable)));

		const { result, report } = invoke(input, env);
			const corpus = countCaseRows(readFileSync(join(releaseRoot, "cases", "cases.tsv"), "utf8"));
			const ruleCounts = countRuleRows(releaseRoot);

		expect(result.exitCode, JSON.stringify(report.blocker ?? report.failures)).toBe(0);
		expect(report.exitCode).toBe(0);
		expect(report.status).toBe("PASS");
		expect(report.proofs.G1_registration.status).toBe("PASS");
			expect(report.proofs.G1_registration.expected_rules).toBe(ruleCounts.rules);
			expect(report.proofs.G1_registration.observed_rules).toBe(ruleCounts.rules);
		expect(report.proofs.G2_payload.status).toBe("PASS");
		expect(report.proofs.G2_payload.expected_cases).toBe(corpus.cases);
		expect(report.proofs.G2_payload.observed_cases).toBe(corpus.cases);
		expect(report.proofs.G3_quiet_prefix.status).toBe("PASS");
		expect(report.proofs.G3_quiet_prefix.expected_cases).toBe(corpus.cases);
		expect(report.proofs.G3_quiet_prefix.observed_cases).toBe(corpus.cases);
		expect(report.proofs.G3_quiet_prefix.observed_quiet_cases).toBe(corpus.quietCases);
		expect(report.proofs.G3_quiet_prefix.expected_quiet_cases).toBe(corpus.quietCases);
		expect(report.proofs.G3_quiet_prefix.quiet_prefix_fires).toBe(0);
		expect(report.proofs.G3_quiet_prefix.seeded_plant).toBe("PASS");
		expect(report.proofs.G4_live.status).toBe("NOT_RUN");
		expect(report.diagnostics.installed_rules.status).toBe("DEGRADED");
		expect(report.diagnostics.installed_rules.evidence?.ownership).toBe("UNVERIFIED");
			expect(report.diagnostics.installed_rules.evidence?.missing).toHaveLength(ruleCounts.rules);
		expect(report.diagnostics.project_rules.status).toBe("DEGRADED");
		expect(report.diagnostics.project_rules.evidence?.mismatched_shadows).toContain("kit-close-reason-no-evidence");
		expect(report.diagnostics.effective_profile.status).toBe("UNVERIFIED");
		expect(report.producers.gate.producer_rc).toBe(0);
		const gate = JSON.parse(report.producers.gate.stdout);
			expect(gate).toMatchObject({ schema_version: 1, status: "PASS", counts: { rules: ruleCounts.rules, ttsr_rules: ruleCounts.ttsrRules, cases: corpus.cases, quiet_cases: corpus.quietCases, quiet_prefix_fires: 0 } });
		expect(gate.failures).toEqual([]);
		expect(report.producers.selftest.producer_rc).toBe(0);
		expect(report.producers.selftest.stdout).toContain("plant (b) RED as intended");
		expect(report.producers.gate.stdout).not.toContain(identity.source);
		expect(report.producers.gate.stdout).not.toContain("/omp-kit-runtime-");
		expect(snapshotTree(home)).toBe(homeBefore);
		expect(snapshotTree(project)).toBe(projectBefore);
		expect(snapshotTree(dirname(dirname(stableExecutable)))).toBe(releaseBefore);
		expect(existsSync(projectMarker)).toBe(false);
		expect(existsSync(join(home, ".agents", "rules"))).toBe(false);
	});

	test("fails when the matcher observes a different case corpus than the manifest-bound expectation", async () => {
		const planted = createCountMismatchRelease("count-mismatch-kit");
		const baseBytes = readFileSync(join(releaseRoot, "cases", "cases.tsv"));
		const manifest = JSON.parse(readFileSync(join(releaseRoot, "release-manifest.json"), "utf8")) as { files: { path: string; sha256: string }[] };
		const entry = manifest.files.find(file => file.path === "cases/cases.tsv");
		expect(entry?.sha256).toBe(createHash("sha256").update(baseBytes).digest("hex"));
		const baseline = countCaseRows(baseBytes.toString("utf8"));
			const plantedRuleCounts = countRuleRows(planted.root);
			const report = await runFastTest(
				{ root: planted.root, executablePath: planted.stable, home: makeTestHome("count-mismatch-home") },
				{ rules: plantedRuleCounts.rules, ttsrRules: plantedRuleCounts.ttsrRules, ...baseline },
			);
		expect(report.status).toBe("FAIL");
		expect(report.diagnostics.manifest.status).not.toBe("FAIL");
		expect(report.proofs.G2_payload).toMatchObject({
			status: "FAIL", expected_cases: baseline.cases, observed_cases: baseline.cases + 1,
		});
		expect(report.proofs.G3_quiet_prefix).toMatchObject({
			status: "FAIL", expected_cases: baseline.cases, expected_quiet_cases: baseline.quietCases,
			observed_cases: baseline.cases + 1, observed_quiet_cases: baseline.quietCases + 1,
		});
	});

	test("fails fast when the case corpus no longer matches its release manifest", async () => {
		const planted = createCountMismatchRelease("stale-case-manifest-kit");
		writeFileSync(
			join(planted.root, "release-manifest.json"),
			readFileSync(join(releaseRoot, "release-manifest.json")),
		);
		const report = await runFastTest({
			root: planted.root, executablePath: planted.stable, home: makeTestHome("stale-case-manifest-home"),
		});
		expect(report.status).toBe("FAIL");
		expect(report.diagnostics.manifest.status).toBe("FAIL");
		expect(report.proofs.G2_payload.status, JSON.stringify({ proof: report.proofs.G2_payload, failures: report.failures })).toBe("PASS");
		expect(report.proofs.G3_quiet_prefix.status, JSON.stringify({ proof: report.proofs.G3_quiet_prefix, failures: report.failures })).toBe("PASS");
		expect(report.failures).toContain("cases/cases.tsv is missing from, or does not match, release-manifest.json");
	});

	test("returns exit 3 without launching the matcher when OMP is absent or has no native matcher", () => {
		const home = makeTestHome("missing-omp-home");
		const emptyBin = join(fixtureBase, "no-omp-bin");
		mkdirSync(emptyBin, { recursive: true });
		const missingInput: FastTestInput = { root: releaseRoot, executablePath: stableExecutable, home };
		const missing = invoke(missingInput, environment(home, [emptyBin, "/usr/bin", "/bin"].join(delimiter)));
		expect(missing.result.exitCode).toBe(3);
		expect(missing.report.exitCode).toBe(3);
		expect(missing.report.status).toBe("BLOCKED");
		expect(missing.report.blocker?.kind).toBe("OMP_UNAVAILABLE");
		expect(missing.report.blocker?.remedy).toContain("will not install it");
		expect(missing.report.producers.gate.producer_rc).toBe(null);
		expect(missing.report.producers.selftest.producer_rc).toBe(null);
		expect(missing.report.proofs.G1_registration.status).toBe("NOT_RUN");

		const fakeRoot = join(fixtureBase, "omp-without-native");
		const fake = createOmpWithoutNative(fakeRoot);
		const nativeHome = makeTestHome("missing-native-home");
		const nativeEnv = withOmpIdentity(environment(nativeHome, [dirname(fake.launcher), "/usr/bin", "/bin"].join(delimiter)), fake.launcher, fake.source);
		const native = invoke({ root: releaseRoot, executablePath: stableExecutable, home: nativeHome }, nativeEnv, fake.source);
		expect(native.result.exitCode).toBe(3);
		expect(native.report.exitCode).toBe(3);
		expect(native.report.blocker?.kind).toBe("NATIVE_MATCHER_UNAVAILABLE");
		expect(native.report.blocker?.remedy).toContain("@oh-my-pi/pi-natives");
		expect(native.report.producers.gate.producer_rc).toBe(null);
	});

	test("returns exit 3 without launching the matcher when Git is not on PATH", () => {
		const identity = resolveOmpIdentity(process.env);
		const home = makeTestHome("missing-git-home");
		const noGitBin = join(fixtureBase, "no-git-bin");
		mkdirSync(noGitBin, { recursive: true });
		symlinkSync(process.execPath, join(noGitBin, "bun"));
		symlinkSync(identity.launcher, join(noGitBin, "omp"));
		// Positive control for the planted state: this PATH has no git.
		expect(Bun.which("git", { PATH: noGitBin })).toBeNull();
		const env = withOmpIdentity(environment(home, noGitBin), identity.launcher, identity.source);
		const missing = invoke({ root: releaseRoot, executablePath: stableExecutable, home }, env);
		expect(missing.result.exitCode).toBe(3);
		expect(missing.report.status).toBe("BLOCKED");
		expect(missing.report.blocker?.kind).toBe("GIT_UNAVAILABLE");
		expect(missing.report.blocker?.remedy).toContain("will not install it");
		expect(missing.report.producers.gate.producer_rc).toBe(null);
		expect(missing.report.producers.selftest.producer_rc).toBe(null);
		expect(missing.report.proofs.G1_registration.status).toBe("NOT_RUN");
	});

	test("returns exit 1 and G3 evidence for a quiet-prefix plant in the unchanged case corpus", () => {
		const plant = createPlantedRelease();
		const identity = resolveOmpIdentity(process.env);
		const home = makeTestHome("plant-home");
		const project = join(fixtureBase, "plant-project");
		mkdirSync(project, { recursive: true });
		const input: FastTestInput = { root: plant.root, executablePath: plant.stable, home, project };
		const env = withOmpIdentity(environment(home, nativePath), identity.launcher, identity.source);
		const casesBefore = readFileSync(join(plant.root, "cases", "cases.tsv"), "utf8");
		const homeBefore = snapshotTree(home);
		const projectBefore = snapshotTree(project);
		const plantReleaseBefore = snapshotTree(plant.root);

		const { result, report } = invoke(input, env);

		expect(result.exitCode).toBe(1);
		expect(report.exitCode).toBe(1);
		expect(report.status).toBe("FAIL");
		expect(report.proofs.G3_quiet_prefix.status).toBe("FAIL");
		expect(report.proofs.G3_quiet_prefix.quiet_prefix_fires).toBeGreaterThan(0);
		expect(report.producers.gate.producer_rc).toBe(1);
		const gate = JSON.parse(report.producers.gate.stdout);
		expect(gate).toMatchObject({ schema_version: 1, status: "FAIL" });
		expect(gate.failures.join("\n")).toContain("G3 kit-close-reason-no-evidence quiet tool:bash");
		expect(readFileSync(join(plant.root, "cases", "cases.tsv"), "utf8")).toBe(casesBefore);
		expect(snapshotTree(plant.root)).toBe(plantReleaseBefore);
		expect(snapshotTree(home)).toBe(homeBefore);
		expect(snapshotTree(project)).toBe(projectBefore);
	});
	test("observes a selected external witness through the native matcher, not the bundled pack", async () => {
		const identity = resolveOmpIdentity(process.env);
		const root = join(fixtureBase, "external-witness");
		const rules = join(root, "rules");
		const cases = join(root, "cases.tsv");
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, "external-zebra.md"), "---\ncondition: 'ZEBRA_42'\nscope: text\ninterruptMode: always\n---\nExternal witness.\n");
		writeFileSync(cases, CASE_HEADER + "\nexternal-zebra\tfire\ttext\t-\t-\tZEBRA_42 trailing context\tpositive\t\nexternal-zebra\tquiet\ttext\t-\t-\tZEBRA_4x\tnear miss\t\n");
		const expectedRuleHash = createHash("sha256").update(readFileSync(join(rules, "external-zebra.md"))).digest("hex");
		const home = makeTestHome("external-witness-home");
		const workerTmp = join(fixtureBase, "external-witness-tmp");
		mkdirSync(workerTmp);
		const homeBefore = snapshotTree(home);
		const observeEnv = {
			...environment(home, nativePath),
			TMPDIR: workerTmp, TMP: workerTmp, TEMP: workerTmp,
			// The hosting Bun process may cache this script before its JS starts.
			XDG_CACHE_HOME: join(workerTmp, "caller-cache"),
			OMP_SRC: identity.source, OMP_BIN: identity.launcher,
		};
		const observe = async (line: number, rulesDir = rules, expectedSha = expectedRuleHash) => {
			const result = Bun.spawn([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", rulesDir, "--cases", cases, "--rule", "external-zebra", "--line", String(line), "--rule-sha256", expectedSha], {
				cwd: REPO_ROOT,
				env: observeEnv,
				stdout: "pipe",
				stderr: "pipe",
			});
			const [code, stdout, stderr] = await Promise.all([
				result.exited, new Response(result.stdout).text(), new Response(result.stderr).text(),
			]);
			return { code, stdout, stderr };
		};
		const [positive, nearMiss] = await Promise.all([observe(2), observe(3)]);
		expect(positive.code).toBe(0);
		const fire = JSON.parse(positive.stdout);
		expect(fire).toMatchObject({ status: "OK", rule: "external-zebra", case_line: 2, registration: "REGISTERED", whole: "fire", prefix: { phase: "stream", position: 8, wire_length: 25 }, evaluator: "OK" });
		expect(fire.bindings.matcher_sha256).toMatch(/^[a-f0-9]{64}$/);
		expect(fire.bindings.rule_sha256).toMatch(/^[a-f0-9]{64}$/);
		expect(nearMiss.code).toBe(0);
		expect(JSON.parse(nearMiss.stdout)).toMatchObject({ status: "OK", rule: "external-zebra", case_line: 3, whole: "quiet", prefix: null, evaluator: "OK" });
		expect(snapshotTree(home)).toBe(homeBefore);
		const originalCaseSha = fire.bindings.cases_sha256;
		writeFileSync(cases, readFileSync(cases, "utf8") + "# revised witness note\n");
		const substitutedRules = join(root, "bundled-substitution");
		mkdirSync(substitutedRules);
		const substituteFile = join(substitutedRules, "external-zebra.md");
		writeFileSync(substituteFile, "---\ncondition: 'OTHER_MARKER'\nscope: text\ninterruptMode: never\n---\nDifferent packaged rule.\n");
		// Complete every reader before the next fixture mutation; keep the same test deadline.
		const [revised, missing, substituted, neutralized] = await Promise.all([
			observe(2),
			observe(2, join(REPO_ROOT, "rules")),
			observe(2, substitutedRules),
			observe(2, substitutedRules, createHash("sha256").update(readFileSync(substituteFile)).digest("hex")),
		]);
		expect(revised.code).toBe(0);
		const revisedWitness = JSON.parse(revised.stdout);
		expect(revisedWitness).toMatchObject({ status: "OK", whole: "fire", case_line: 2 });
		expect(revisedWitness.bindings.cases_sha256).not.toBe(originalCaseSha);
		expect(revisedWitness.bindings.rule_sha256).toBe(fire.bindings.rule_sha256);
		expect(missing.code).toBe(1);
		expect(JSON.parse(missing.stdout)).toMatchObject({ status: "UNAVAILABLE", reason: "SELECTED_RULE_NOT_FOUND", rule: "external-zebra", case_line: 2 });
		expect(substituted.code).toBe(1);
		expect(JSON.parse(substituted.stdout)).toMatchObject({ status: "UNAVAILABLE", reason: "BUNDLED_SUBSTITUTION", rule: "external-zebra", case_line: 2 });
		expect(neutralized.code).toBe(0);
		expect(JSON.parse(neutralized.stdout)).toMatchObject({ status: "OK", whole: "quiet", prefix: null });
		const selectedFile = join(rules, "external-zebra.md");
		writeFileSync(selectedFile, readFileSync(selectedFile, "utf8") + "Revised body.\n");
		const historical = await observe(2);
		expect(historical.code).toBe(1);
		expect(JSON.parse(historical.stdout)).toMatchObject({ status: "UNAVAILABLE", reason: "BUNDLED_SUBSTITUTION" });
		expect(snapshotTree(home)).toBe(homeBefore);
	});
	test("binds selected write witness to source, tool, and path scope", () => {
		const identity = resolveOmpIdentity(process.env);
		const root = join(fixtureBase, "path-witness");
		const rules = join(root, "rules");
		const cases = join(root, "cases.tsv");
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, "external-path.md"), "---\ncondition: 'WRITE_MARKER'\nscope: 'tool:write(**/owned/*.md)'\ninterruptMode: never\n---\nPath witness.\n");
		writeFileSync(cases, CASE_HEADER + "\nexternal-path\tfire\ttool\twrite\towned/note.md\tWRITE_MARKER\tin scope\t\nexternal-path\tquiet\ttool\twrite\tother/note.md\tWRITE_MARKER\tout of scope\t\n");
		const run = (line: number) => Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", rules, "--cases", cases, "--rule", "external-path", "--line", String(line)], { cwd: REPO_ROOT, env: { ...process.env, OMP_SRC: identity.source, OMP_BIN: identity.launcher }, stdout: "pipe", stderr: "pipe" });
		const inScope = run(2);
		expect(inScope.exitCode).toBe(0);
		expect(JSON.parse(inScope.stdout.toString())).toMatchObject({ status: "OK", whole: "fire", witness: { source: "tool", tool: "write", path: "owned/note.md", expect: "fire" } });
		const outOfScope = run(3);
		expect(outOfScope.exitCode).toBe(0);
		expect(JSON.parse(outOfScope.stdout.toString())).toMatchObject({ status: "OK", whole: "quiet", prefix: null, witness: { source: "tool", tool: "write", path: "other/note.md", expect: "quiet" } });
	});

	test("does not misreport a judged-rule candidate as a quiet native evaluator", () => {
		const identity = resolveOmpIdentity(process.env);
		const root = join(fixtureBase, "judged-witness");
		const rules = join(root, "rules");
		const cases = join(root, "cases.tsv");
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, "external-judged.md"), "---\nquestion: 'Was the marker ignored?'\nscope: text\ninterruptMode: never\n---\nJudged witness.\n");
		writeFileSync(cases, CASE_HEADER + "\nexternal-judged\tfire\ttext\t-\t-\tmarker\tjudge required\t\n");
		const result = Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", rules, "--cases", cases, "--rule", "external-judged", "--line", "2"], { cwd: REPO_ROOT, env: { ...process.env, OMP_SRC: identity.source, OMP_BIN: identity.launcher }, stdout: "pipe", stderr: "pipe" });
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: "UNAVAILABLE", rule: "external-judged", reason: "JUDGE_REQUIRED", evaluator: "UNAVAILABLE" });
	});
	test("reports unavailable rather than quiet when the selected native matcher cannot import", () => {
		const result = Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rule", "bash-glob-silenced", "--line", "2"], {
			cwd: REPO_ROOT,
			env: { ...process.env, OMP_SRC: join(fixtureBase, "missing-omp-src") },
			stdout: "pipe", stderr: "pipe",
		});
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: "UNAVAILABLE", rule: "bash-glob-silenced", case_line: 2, reason: "MATCHER_IMPORT_FAILED", evaluator: "UNAVAILABLE" });
	});
	test("reports a bounded matcher timeout as unavailable, never quiet", () => {
		const result = Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rule", "bash-glob-silenced", "--line", "2", "--timeout-ms", "1"], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: "UNAVAILABLE", rule: "bash-glob-silenced", case_line: 2, reason: "EVALUATOR_TIMEOUT", evaluator: "UNAVAILABLE" });
	});
	test("completed payload remains quiet when an earlier streamed prefix fired", () => {
		const identity = resolveOmpIdentity(process.env);
		const root = join(fixtureBase, "anchored-witness");
		const rules = join(root, "rules");
		const cases = join(root, "cases.tsv");
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, "external-anchor.md"), "---\ncondition: '^AAAAAAA$'\nscope: text\ninterruptMode: always\n---\nAnchor witness.\n");
		writeFileSync(cases, CASE_HEADER + "\nexternal-anchor\tquiet\ttext\t-\t-\tAAAAAAAB\tearlier prefix only\t\n");
		const result = Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", rules, "--cases", cases, "--rule", "external-anchor", "--line", "2"], { cwd: REPO_ROOT, env: { ...process.env, OMP_SRC: identity.source, OMP_BIN: identity.launcher }, stdout: "pipe", stderr: "pipe" });
		expect(result.exitCode).toBe(0);
		expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: "OK", whole: "quiet", prefix: { phase: "stream", position: 7, wire_length: 8 } });
	});

	test("refuses a partially invalid rule instead of claiming a complete evaluation", () => {
		const identity = resolveOmpIdentity(process.env);
		const root = join(fixtureBase, "invalid-condition");
		const rules = join(root, "rules");
		const cases = join(root, "cases.tsv");
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, "external-invalid.md"), "---\ncondition: ['[', '^MARKER$']\nscope: text\ninterruptMode: never\n---\nInvalid witness.\n");
		writeFileSync(cases, CASE_HEADER + "\nexternal-invalid\tfire\ttext\t-\t-\tMARKER\tpartial condition\t\n");
		const result = Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", rules, "--cases", cases, "--rule", "external-invalid", "--line", "2"], { cwd: REPO_ROOT, env: { ...process.env, OMP_SRC: identity.source, OMP_BIN: identity.launcher }, stdout: "pipe", stderr: "pipe" });
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: "UNAVAILABLE", reason: "INVALID_RULE", evaluator: "UNAVAILABLE" });
	});
	test("observes bash arguments on JSON wire, not decoded command text", () => {
		const identity = resolveOmpIdentity(process.env);
		const root = join(fixtureBase, "bash-wire-witness");
		const rules = join(root, "rules");
		const cases = join(root, "cases.tsv");
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, "external-bash-wire.md"), "---\ncondition: '\"command\":\"WIRE_KEY\"'\nscope: tool:bash\ninterruptMode: always\n---\nBash wire witness.\n");
		writeFileSync(cases, CASE_HEADER + "\nexternal-bash-wire\tfire\ttool\tbash\t-\tWIRE_KEY\tJSON wire\t\nexternal-bash-wire\tquiet\ttool\tbash\t-\tWIRE_KEy\tnear miss\t\n");
		const run = (line: number) => Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", rules, "--cases", cases, "--rule", "external-bash-wire", "--line", String(line)], { cwd: REPO_ROOT, env: { ...process.env, OMP_SRC: identity.source, OMP_BIN: identity.launcher }, stdout: "pipe", stderr: "pipe" });
		const positive = run(2);
		expect(positive.exitCode).toBe(0);
		expect(JSON.parse(positive.stdout.toString())).toMatchObject({ status: "OK", whole: "fire", prefix: { phase: "stream", position: 21, wire_length: 22 }, witness: { source: "tool", tool: "bash" } });
		const quiet = run(3);
		expect(quiet.exitCode).toBe(0);
		expect(JSON.parse(quiet.stdout.toString())).toMatchObject({ status: "OK", whole: "quiet", prefix: null });
	});

	test("observes the 41 KB long-token close fire within the bounded CPU-time budget", { timeout: fixtureDeadlineS(60) * 1000 }, () => {
		const identity = resolveOmpIdentity(process.env);
		// Candidate grading may prepend an OMP policy shim that is not Tern-verified.
		// Resolve a same-source launcher whose identity is verified against Tern state.
		let childIdentity = identity;
		if (!verifyTernOmpSource(identity.launcher, identity.source)) {
			for (const directory of process.env.PATH?.split(delimiter) ?? []) {
				if (!directory) continue;
				try {
					const candidate = resolveOmpIdentity({
						...process.env,
						PATH: directory,
						OMP_BIN: undefined, OMP_PATH: undefined, OMP: undefined,
					});
					if (candidate.source === identity.source && verifyTernOmpSource(candidate.launcher, candidate.source)) {
						childIdentity = candidate;
						break;
					}
				} catch {
					// This PATH entry is not a matching, Tern-verified launcher.
				}
			}
		}
		if (childIdentity.source !== identity.source) throw new Error("isolated observer OMP source differs from the suite identity");
		const cases = join(fixtureBase, "long-close-reason.cases.tsv");
		const workerTmp = join(fixtureBase, "long-close-reason-tmp");
		mkdirSync(workerTmp);
		const childToolBin = join(fixtureBase, "native-tools-long-token");
		mkdirSync(childToolBin);
		symlinkSync(process.execPath, join(childToolBin, "bun"));
		symlinkSync(childIdentity.launcher, join(childToolBin, "omp"));
		const git = Bun.which("git");
		if (!git) throw new Error("long-token fixture needs Git on the suite PATH");
		symlinkSync(git, join(childToolBin, "git"));
		const childNativePath = [childToolBin, "/usr/bin", "/bin"].join(delimiter);
		const rule = "kit-close-reason-no-evidence";
		const rulePath = join(REPO_ROOT, "rules", rule + ".md");
		const actorToken = String.fromCharCode(92, 92, 120).repeat(8192);
		const command = "br close x --actor \"" + actorToken + "\" --reason \"done\"";
		const wireLength = JSON.stringify({ command }).length;
		const ruleHash = createHash("sha256").update(readFileSync(rulePath)).digest("hex");
		writeFileSync(cases, CASE_HEADER + "\n" + rule + "\tfire\ttool\tbash\t-\t" + command + "\tlong actor token\t\n");
		const runAndReadMatcherCpu = (control?: "wall-stall" | "slow-fire"): number => {
			const timeoutMs = control ? Math.round(fixtureDeadlineS(10) * 1000) : Math.round(fixtureDeadlineS(2.5) * 1000);
			// Controls inject delay/work; keep the production-path watchdog unchanged.
			const result = Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", join(REPO_ROOT, "rules"), "--cases", cases, "--rule", rule, "--line", "2", "--rule-sha256", ruleHash, "--timeout-ms", String(timeoutMs), "--measure-matcher-cpu"], {
				cwd: REPO_ROOT,
				env: { ...process.env, PATH: childNativePath, TMPDIR: workerTmp, TMP: workerTmp, TEMP: workerTmp, OMP_SRC: childIdentity.source, OMP_BIN: childIdentity.launcher, TTSR_TEST_CLOCK_BOUND_CONTROL: control ?? "" },
				stdout: "pipe", stderr: "pipe",
			});
			const output = result.stdout.toString();
			expect(result.exitCode, output || result.stderr.toString()).toBe(0);
			const observation = JSON.parse(output);
			expect(observation).toMatchObject({
				status: "OK", rule, case_line: 2, registration: "REGISTERED", whole: "fire",
				prefix: { phase: "final", position: wireLength + 1, wire_length: wireLength },
				evaluator: "OK", witness: { source: "tool", tool: "bash", expect: "fire" },
			});
			expect(Number.isSafeInteger(observation.matcher_cpu_us), "expected matcher CPU in microseconds").toBe(true);
			expect(observation.matcher_cpu_us).toBeGreaterThan(0);
			return observation.matcher_cpu_us;
		};
		const assertCpuBudget = (cpuTimeUs: number) => {
			if (cpuTimeUs >= 2_000_000) throw new Error(`matcher CPU budget exceeded: ${cpuTimeUs} µs`);
		};

		assertCpuBudget(runAndReadMatcherCpu());

		const stallStarted = performance.now();
		const wallStalledCpuUs = runAndReadMatcherCpu("wall-stall");
		expect(performance.now() - stallStarted).toBeGreaterThanOrEqual(2_000);
		assertCpuBudget(wallStalledCpuUs);

		const slowFireCpuUs = runAndReadMatcherCpu("slow-fire");
		expect(() => assertCpuBudget(slowFireCpuUs)).toThrow("matcher CPU budget exceeded");
	});
	test("records an AST-only write hit at final snapshot, not a streamed prefix", () => {
		const identity = resolveOmpIdentity(process.env);
		const root = join(fixtureBase, "ast-final-witness");
		const rules = join(root, "rules");
		const cases = join(root, "cases.tsv");
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, "external-ast.md"), "---\nastCondition: 'console.log($$$A)'\nscope: 'tool:write(*.ts)'\ninterruptMode: never\n---\nAST witness.\n");
		writeFileSync(cases, CASE_HEADER + "\nexternal-ast\tfire\ttool\twrite\tsrc/app.ts\tconsole.log(\"x\");\tAST final\t\nexternal-ast\tquiet\ttool\twrite\tsrc/app.ts\tconst s = \"console.log(x)\";\tAST near miss\t\n");
		const run = (line: number) => Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rules", rules, "--cases", cases, "--rule", "external-ast", "--line", String(line)], { cwd: REPO_ROOT, env: { ...process.env, OMP_SRC: identity.source, OMP_BIN: identity.launcher }, stdout: "pipe", stderr: "pipe" });
		const positive = run(2);
		expect(positive.exitCode).toBe(0);
		expect(JSON.parse(positive.stdout.toString())).toMatchObject({ status: "OK", whole: "fire", prefix: { phase: "final", position: 18, wire_length: 17 }, witness: { source: "tool", tool: "write", path: "src/app.ts" } });
		const quiet = run(3);
		expect(quiet.exitCode).toBe(0);
		expect(JSON.parse(quiet.stdout.toString())).toMatchObject({ status: "OK", whole: "quiet", prefix: null });
	});
	test("rejects a launcher that does not belong to the selected OMP package", () => {
		const identity = resolveOmpIdentity(process.env);
		const result = Bun.spawnSync([process.execPath, join(REPO_ROOT, "scripts", "ttsr-harness.ts"), "--observe", "--rule", "bash-glob-silenced", "--line", "2"], {
			cwd: REPO_ROOT,
			env: { ...process.env, OMP_SRC: identity.source, OMP_BIN: "/usr/bin/true" },
			stdout: "pipe", stderr: "pipe",
		});
		expect(result.exitCode).toBe(1);
		expect(JSON.parse(result.stdout.toString())).toMatchObject({ status: "UNAVAILABLE", rule: "bash-glob-silenced", reason: "OMP_IDENTITY_MISMATCH", evaluator: "UNAVAILABLE" });
	});
});

describe("runMatcherObservation", () => {
	test("returns native fire/quiet witnesses bound to the selected source and leaves caller roots unchanged", async () => {
		const identity = resolveOmpIdentity(process.env);
		const home = makeTestHome("matcher-observation-home");
		const project = join(fixtureBase, "matcher-observation-project");
		mkdirSync(project, { recursive: true });
		writeFileSync(join(project, ".env"), "OMP=/usr/bin/false\n");
		writeFileSync(join(project, "bunfig.toml"), "[install]\nauto = false\n");
		const rules = join(matcherRoot, "rules");
		const cases = join(matcherRoot, "cases", "cases.tsv");
		const rule = "bash-glob-silenced";
		const expectedRuleSha256 = createHash("sha256").update(readFileSync(join(REPO_ROOT, "rules", `${rule}.md`))).digest("hex");
		const env = withOmpIdentity(environment(home, nativePath), identity.launcher, identity.source);
		const homeBefore = snapshotTree(home);
		const projectBefore = snapshotTree(project);
		const releaseBefore = snapshotTree(matcherRoot);
		const observe = (caseLine: number, ruleSha = expectedRuleSha256) => invokeMatcher({
			root: matcherRoot,
			executablePath: matcherExecutable,
			rules,
			cases,
			rule,
			caseLine,
			expectedRuleSha256: ruleSha,
		}, env, project);

		const [positive, quiet, mismatch] = await Promise.all([observe(2), observe(3), observe(2, "0".repeat(64))]);
		expect(positive.result.exitCode).toBe(0);
		expect(positive.report.observation).toMatchObject({ status: "OK", rule, case_line: 2, whole: "fire", registration: "REGISTERED", evaluator: "OK", witness: { source: "tool", tool: "bash" } });
		if (positive.report.observation.status !== "OK") throw new Error("expected a positive matcher observation");
		expect(positive.report.observation.bindings).toMatchObject({
			omp_launcher: identity.launcher,
			omp_package: identity.packageRoot,
			omp_source: identity.source,
			native_package: identity.nativeRoot,
			kit_root: realpathSync(matcherRoot),
			harness_runtime: realpathSync(matcherExecutable),
			rule_sha256: expectedRuleSha256,
		});
		expect(positive.report.producer.producer_rc).toBe(0);


		expect(quiet.report.observation).toMatchObject({ status: "OK", rule, case_line: 3, whole: "quiet", prefix: null });

		expect(mismatch.report.observation).toMatchObject({ status: "UNAVAILABLE", evaluator: "UNAVAILABLE" });
		expect(mismatch.report.producer.producer_rc).toBe(1);
		expect(mismatch.report.observation.status === "UNAVAILABLE" && mismatch.report.observation.reason).not.toBe("QUIET");
		expect(snapshotTree(home)).toBe(homeBefore);
		expect(snapshotTree(project)).toBe(projectBefore);
		expect(snapshotTree(matcherRoot)).toBe(releaseBefore);
	});

	test("redacts private root, HOME, and native paths from consumer-visible unavailable reports", async () => {
		const identity = resolveOmpIdentity(process.env);
		const home = makeTestHome("matcher-redaction-home");
		const prefix = join(fixtureBase, "matcher-redaction-kit");
		const root = join(prefix, "releases", "v1.0.0");
		mkdirSync(join(root, "bin"), { recursive: true });
		copyPackResources(root);
		const executable = join(root, "bin", "omp-kit");
		cpSync(join(matcherRoot, "bin", "omp-kit"), executable);
		chmodSync(executable, 0o755);
		const stable = join(prefix, "bin", "omp-kit");
		mkdirSync(dirname(stable), { recursive: true });
		symlinkSync(executable, stable);

		const privateEvidence = `root=${root} home=${home} native=${identity.nativeRoot}`;
		const observation = {
			status: "UNAVAILABLE",
			rule: "bash-glob-silenced",
			case_line: 2,
			evaluator: "UNAVAILABLE",
			reason: "NATIVE_MATCHER_UNAVAILABLE",
			detail: privateEvidence,
		};
		writeFileSync(join(root, "scripts", "ttsr-harness.ts"), [
			`process.stdout.write(${JSON.stringify(JSON.stringify(observation))});`,
			`process.stderr.write(${JSON.stringify(privateEvidence)});`,
			"process.exitCode = 1;",
		].join("\n"));
		const identityEnv = withOmpIdentity(environment(home, nativePath), identity.launcher, identity.source);
		const expectedRuleSha256 = createHash("sha256").update(readFileSync(join(REPO_ROOT, "rules", "bash-glob-silenced.md"))).digest("hex");
		const report = (await invokeMatcher({
			root,
			executablePath: stable,
			rules: join(root, "rules"),
			cases: join(root, "cases", "cases.tsv"),
			rule: "bash-glob-silenced",
			caseLine: 2,
			expectedRuleSha256,
		}, identityEnv)).report;

		expect(report.observation).toMatchObject({ status: "UNAVAILABLE", evaluator: "UNAVAILABLE", reason: "NATIVE_MATCHER_UNAVAILABLE" });
		expect(report.observation.status === "UNAVAILABLE" && report.observation.detail).toContain("<release-root>");
		expect(report.observation.status === "UNAVAILABLE" && report.observation.detail).toContain("<home>");
		expect(report.observation.status === "UNAVAILABLE" && report.observation.detail).toContain("<omp-native>");
		expect(report.producer.producer_rc).toBe(1);
		for (const output of [report.producer.stdout, report.producer.stderr]) {
			expect(output).not.toContain(root);
			expect(output).not.toContain(home);
			expect(output).not.toContain(identity.nativeRoot);
		}
		expect(report.producer.stderr).toContain("<release-root>");
		expect(report.producer.stderr).toContain("<home>");
		expect(report.producer.stderr).toContain("<omp-native>");
	});
	test("redacts a PATH-selected malformed OMP launcher when identity resolution fails", async () => {
		const home = makeTestHome("path-omp-redaction-home");
		const installation = join(fixtureBase, "path-selected-omp");
		const pathBin = join(fixtureBase, "path-selected-omp-bin");
		const target = join(installation, "omp-real");
		const alias = join(pathBin, "omp");
		mkdirSync(pathBin, { recursive: true });
		mkdirSync(installation, { recursive: true });
		writeFileSync(target, "#!/bin/sh\nexit 0\n");
		chmodSync(target, 0o755);
		symlinkSync(target, alias);
		const canonical = realpathSync(alias);
		const env = environment(home, [pathBin, "/usr/bin", "/bin"].join(delimiter));
		const expectedRuleSha256 = createHash("sha256").update(readFileSync(join(REPO_ROOT, "rules", "bash-glob-silenced.md"))).digest("hex");

		const report = (await invokeMatcher({
			root: matcherRoot,
			executablePath: matcherExecutable,
			rules: join(matcherRoot, "rules"),
			cases: join(matcherRoot, "cases", "cases.tsv"),
			rule: "bash-glob-silenced",
			caseLine: 2,
			expectedRuleSha256,
		}, env)).report;

		expect(relative(home, canonical).startsWith("..")).toBe(true);
		expect(report.observation).toMatchObject({ status: "UNAVAILABLE", evaluator: "UNAVAILABLE", reason: "BUNDLED_RUNTIME_UNAVAILABLE" });
		if (report.observation.status !== "UNAVAILABLE") throw new Error("malformed PATH-selected OMP must remain unavailable");

		expect(report.observation.detail).not.toContain(canonical);
		expect(report.observation.detail).not.toContain(alias);
		expect(report.producer.producer_rc).toBe(null);
	});
	test.each(["missing-source", "missing-native"])("redacts package paths for a PATH-selected %s installation", async (kind) => {
		const home = makeTestHome(`path-${kind}-home`);
		const installation = join(fixtureBase, `private-package-${kind}`);
		const selected = createOmpWithoutNative(installation);
		if (kind === "missing-source") rmSync(selected.source, { recursive: true });
		const env = environment(home, [dirname(selected.launcher), "/usr/bin", "/bin"].join(delimiter));
		const report = (await invokeMatcher({
			root: matcherRoot, executablePath: matcherExecutable, rules: join(matcherRoot, "rules"),
			cases: join(matcherRoot, "cases/cases.tsv"), rule: "bash-glob-silenced", caseLine: 2,
			expectedRuleSha256: createHash("sha256").update(readFileSync(join(matcherRoot, "rules/bash-glob-silenced.md"))).digest("hex"),
		}, env, fixtureBase, kind === "missing-native" ? selected.source : undefined)).report;
		expect(report.observation).toMatchObject({ status: "UNAVAILABLE", evaluator: "UNAVAILABLE", reason: "NATIVE_MATCHER_UNAVAILABLE" });
		if (report.observation.status !== "UNAVAILABLE") throw new Error("incomplete native installation must remain unavailable");

		expect(JSON.stringify(report)).not.toContain(installation);
		expect(JSON.stringify(report)).not.toContain(realpathSync(installation));
		expect(report.producer.producer_rc).toBeNull();
	});
	test("compiled installed CLI evaluates an external unique fire and quiet-prefix pair with external denominators", () => {
		const identity = resolveOmpIdentity(process.env);
		const home = makeTestHome("external-pack-home");
		const project = join(fixtureBase, "external-pack-cwd");
		const rules = join(fixtureBase, "external-pack-rules");
		const cases = join(fixtureBase, "external-pack-cases.tsv");
		const rule = "external-azure-cutover-unique";
		expect(existsSync(join(matcherRoot, "rules", `${rule}.md`))).toBe(false);
		mkdirSync(project, { recursive: true });
		mkdirSync(rules, { recursive: true });
		writeFileSync(join(rules, `${rule}.md`), [
			"---",
			"condition: 'omp-kit-external-cutover-unique-token'",
			"scope: tool:bash",
			"interruptMode: never",
			"---",
			"External-pack-only matcher regression.",
			"",
		].join("\n"));
		writeFileSync(cases, [
			CASE_HEADER,
			`${rule}\tfire\ttool\tbash\t-\techo omp-kit-external-cutover-unique-token\tunique external fire\t`,
			`${rule}\tquiet\ttool\tbash\t-\techo omp-kit-external-cutover-unique-toke\tquiet near-prefix\t`,
			"",
		].join("\n"));

		const env = withOmpIdentity(environment(home, nativePath), identity.launcher, identity.source);
		const child = Bun.spawnSync([matcherExecutable, "test", "--rules", rules, "--cases", cases, "--json"], {
			cwd: project, env, stdout: "pipe", stderr: "pipe",
		});
		const stdout = child.stdout.toString();
		const stderr = child.stderr.toString();
		if (!stdout.trim()) throw new Error(`EXTERNAL_PACK_IGNORED: compiled CLI produced no JSON (rc=${child.exitCode}): ${stderr}`);
		const envelope = JSON.parse(stdout) as {
			data?: { overall?: string; test?: {
				scope?: string;
				counts?: { rules?: number; cases?: number; quiet_cases?: number };
				proofs?: {
					G1_registration?: { expected_rules?: number; observed_rules?: number; status?: string };
					G2_payload?: { expected_cases?: number; observed_cases?: number; status?: string };
					G3_quiet_prefix?: { expected_cases?: number; expected_quiet_cases?: number; observed_cases?: number; observed_quiet_cases?: number; quiet_prefix_fires?: number; status?: string };
				};
				observations?: Array<{ rule?: string; case_line?: number; expected?: string; whole?: string; prefix?: unknown }>;
			} };
		};
		const report = envelope.data?.test;
		if (child.exitCode !== 0 || report?.scope !== "EXTERNAL_G1_G3"
			|| !report.observations?.some((row) => row.rule === rule && row.case_line === 2)) {
			throw new Error(`EXTERNAL_PACK_IGNORED: compiled CLI did not select the supplied external rule/cases (rc=${child.exitCode}): ${stdout}\n${stderr}`);
		}

		expect(envelope.data?.overall).toBe("PASS");
		expect(report.counts).toEqual({ rules: 1, cases: 2, quiet_cases: 1 });
		expect(report.proofs).toEqual({
			G1_registration: { status: "PASS", expected_rules: 1, observed_rules: 1 },
			G2_payload: { status: "PASS", expected_cases: 2, observed_cases: 2 },
			G3_quiet_prefix: {
				status: "PASS", expected_cases: 2, expected_quiet_cases: 1, observed_cases: 2, observed_quiet_cases: 1, quiet_prefix_fires: 0,
			},
		});
		expect(report.observations).toEqual([
			expect.objectContaining({ rule, case_line: 2, expected: "fire", whole: "fire" }),
			expect.objectContaining({ rule, case_line: 3, expected: "quiet", whole: "quiet", prefix: null }),
		]);
	});

	test("compiled installed CLI derives denominators from the manifest-bound case TSV and runs the seeded prefix plant", () => {
		const identity = resolveOmpIdentity(process.env);
		const home = makeTestHome("bundled-cli-home");
		const project = join(fixtureBase, "bundled-cli-cwd");
		mkdirSync(project, { recursive: true });
		const env = withOmpIdentity(environment(home, nativePath), identity.launcher, identity.source);
		const child = Bun.spawnSync([matcherExecutable, "test", "--json"], {
			cwd: project, env, stdout: "pipe", stderr: "pipe",
		});
		const stdout = child.stdout.toString();
		const stderr = child.stderr.toString();
		if (!stdout.trim()) throw new Error(`Bundled CLI returned no JSON (rc=${child.exitCode}): ${stderr}`);
		const envelope = JSON.parse(stdout) as { data?: { overall?: string; test?: FastTestReport } };
		const report = envelope.data?.test;
		const corpus = countCaseRows(readFileSync(join(matcherRoot, "cases", "cases.tsv"), "utf8"));
		const matcherRuleCounts = countRuleRows(matcherRoot);
		expect(child.exitCode).toBe(0);
		expect(envelope.data?.overall).toBe("UNVERIFIED");
		expect(report?.status).toBe("PASS");
		expect(report?.proofs.G1_registration).toMatchObject({ expected_rules: matcherRuleCounts.rules, observed_rules: matcherRuleCounts.rules, status: "PASS" });
		expect(report?.proofs.G2_payload).toMatchObject({ expected_cases: corpus.cases, observed_cases: corpus.cases, status: "PASS" });
		expect(report?.proofs.G3_quiet_prefix).toMatchObject({
			expected_cases: corpus.cases, expected_quiet_cases: corpus.quietCases,
			observed_cases: corpus.cases, observed_quiet_cases: corpus.quietCases,
			quiet_prefix_fires: 0, seeded_plant: "PASS", status: "PASS",
		});
		expect(report?.proofs.G4_live.status).toBe("NOT_RUN");
	});

	test("external pack failures stay blocked and --full never falls through to live or bundled mode", () => {
		const home = makeTestHome("external-pack-negative-home");
		const project = join(fixtureBase, "external-pack-negative-cwd");
		mkdirSync(project, { recursive: true });
		const identity = resolveOmpIdentity(process.env);
		const env = withOmpIdentity(environment(home, nativePath), identity.launcher, identity.source);
		type Envelope = {
			data?: { overall?: string; test?: { status?: string; proofs?: { G3_quiet_prefix?: { status?: string } } } };
			errors?: Array<{ code?: string }>;
		};
		const invoke = (rules: string, cases: string, flags: string[] = [], childEnv = env) => {
			const child = Bun.spawnSync([matcherExecutable, "test", "--rules", rules, "--cases", cases, ...flags, "--json"], {
				cwd: project, env: childEnv, stdout: "pipe", stderr: "pipe",
			});
			const stdout = child.stdout.toString();
			const stderr = child.stderr.toString();
			if (!stdout.trim()) throw new Error(`External CLI returned no JSON (rc=${child.exitCode}): ${stderr}`);
			return { exitCode: child.exitCode, envelope: JSON.parse(stdout) as Envelope };
		};
		const createPack = (directoryName: string, ruleName: string, ruleMarkdown?: string) => {
			const root = join(fixtureBase, directoryName);
			const rules = join(root, "rules");
			const cases = join(root, "cases.tsv");
			const token = `omp-kit-${directoryName}-unique-token`;
			mkdirSync(rules, { recursive: true });
			writeFileSync(join(rules, `${ruleName}.md`), ruleMarkdown ?? [
				"---", `condition: '${token}'`, "scope: tool:bash", "interruptMode: never", "---", "External test rule.", "",
			].join("\n"));
			writeFileSync(cases, [
				CASE_HEADER,
				`${ruleName}\tfire\ttool\tbash\t-\techo ${token}\tfire\t`,
				`${ruleName}\tquiet\ttool\tbash\t-\techo ${token.slice(0, -1)}\tquiet prefix\t`,
				"",
			].join("\n"));
			return { rules, cases };
		};
		const pack = createPack("external-pack-negative", "external-negative-rule");
		const header = CASE_HEADER;
		const emptyRules = join(fixtureBase, "external-empty-rules");
		const emptyCases = join(fixtureBase, "external-empty-cases.tsv");
		mkdirSync(emptyRules, { recursive: true });
		writeFileSync(emptyCases, `${header}\n`);
		const erasedCandidate = readExternalPackSnapshot(emptyRules, emptyCases);
		expect(erasedCandidate.rules).toEqual([]);
		expect(erasedCandidate.cases).toEqual([]);
		const emptyPackFailure = invoke(emptyRules, emptyCases);
		expect(emptyPackFailure.exitCode).toBe(2);
		expect(emptyPackFailure.envelope.errors?.[0]?.code).toBe("EMPTY_EXTERNAL_RULES");

		const fireOnlyCases = join(fixtureBase, "external-fire-only-cases.tsv");
		writeFileSync(fireOnlyCases, [
			header,
			"external-negative-rule\tfire\ttool\tbash\t-\techo omp-kit-external-pack-negative-unique-token\tfire\t",
			"",
		].join("\n"));
		const fireOnlyCandidate = readExternalPackSnapshot(pack.rules, fireOnlyCases);
		expect(fireOnlyCandidate.cases).toHaveLength(1);
		const missingQuiet = invoke(pack.rules, fireOnlyCases);
		expect(missingQuiet.exitCode).toBe(2);
		expect(missingQuiet.envelope.errors?.[0]?.code).toBe("INCOMPLETE_EXTERNAL_COVERAGE");

		const missingReferenceCases = join(fixtureBase, "external-missing-reference-cases.tsv");
		writeFileSync(missingReferenceCases, [
			header,
			"deleted-external-rule\tfire\ttool\tbash\t-\techo external-token\tfire\t",
			"deleted-external-rule\tquiet\ttool\tbash\t-\techo external-toke\tquiet\t",
			"",
		].join("\n"));
		const missingReferenceCandidate = readExternalPackSnapshot(pack.rules, missingReferenceCases);
		expect(missingReferenceCandidate.cases[0]?.rule).toBe("deleted-external-rule");
		const missingReference = invoke(pack.rules, missingReferenceCases);
		expect(missingReference.exitCode).toBe(2);
		expect(missingReference.envelope.errors?.[0]?.code).toBe("MISSING_EXTERNAL_RULE");

		const oversizedCases = join(fixtureBase, "external-oversized-cases.tsv");
		writeFileSync(oversizedCases, new Uint8Array(EXTERNAL_PACK_LIMITS.caseBytes + 1));
		const oversize = invoke(pack.rules, oversizedCases);
		expect(oversize.exitCode).toBe(2);
		expect(oversize.envelope.errors?.[0]?.code).toBe("EXTERNAL_PACK_TOO_LARGE");
		const missing = invoke(join(fixtureBase, "missing-external-rules"), pack.cases);
		expect(missing.exitCode).toBe(2);
		expect(missing.envelope.errors?.[0]?.code).toBe("EXTERNAL_PACK_UNAVAILABLE");

		const linkedRules = join(fixtureBase, "external-pack-linked-rules");
		symlinkSync(pack.rules, linkedRules);
		const unsafeRoot = invoke(linkedRules, pack.cases);
		expect(unsafeRoot.exitCode).toBe(2);
		expect(unsafeRoot.envelope.errors?.[0]?.code).toBe("UNSAFE_RULES_ROOT");
		const linkedCases = join(fixtureBase, "external-pack-linked-cases.tsv");
		symlinkSync(pack.cases, linkedCases);
		const unsafeCases = invoke(pack.rules, linkedCases);
		expect(unsafeCases.exitCode).toBe(2);
		expect(unsafeCases.envelope.errors?.[0]?.code).toBe("UNSAFE_CASES_FILE");

		const badSchema = join(fixtureBase, "external-pack-bad-schema.tsv");
		writeFileSync(badSchema, ["rule", "name", "source"].join("\t") + "\n");
		const schemaMismatch = invoke(pack.rules, badSchema);
		expect(schemaMismatch.exitCode).toBe(2);
		expect(schemaMismatch.envelope.errors?.[0]?.code).toBe("INVALID_CASE_SCHEMA");

		const schemaRow = ["external-negative-rule", "fire", "tool", "bash", "-", "echo external-token", "schema witness"];
		for (const columns of [
			schemaRow,
			[...schemaRow, "", "ninth column"],
			[...schemaRow, "not json"],
			[...schemaRow, '{"tracked":[]}'],
		]) {
			writeFileSync(badSchema, `${header}\n${columns.join("\t")}\n`);
			expect(() => readExternalPackSnapshot(pack.rules, badSchema)).toThrow("External cases line 2");
		}
		const referenceFacts = { tracked: { "src/public.ts": "export const publicMarker = true;\n" } };
		writeFileSync(badSchema, `${header}\n${[...schemaRow, JSON.stringify(referenceFacts)].join("\t")}\n`);
		expect(readExternalPackSnapshot(pack.rules, badSchema).cases[0]?.referenceFacts).toEqual(referenceFacts);

		const unsupported = createPack("external-pack-question", "external-question-rule", [
			"---", "question: Does this require a judge?", "scope: tool:bash", "---", "Judge-only external rule.", "",
		].join("\n"));
		const unsupportedKind = invoke(unsupported.rules, unsupported.cases);
		expect(unsupportedKind.exitCode).toBe(2);
		expect(unsupportedKind.envelope.errors?.[0]?.code).toBe("UNSUPPORTED_RULE_KIND");

		const fullConflict = invoke(pack.rules, pack.cases, ["--full"]);
		expect(fullConflict.exitCode).toBe(2);
		expect(fullConflict.envelope.errors?.[0]?.code).toBe("CONFLICTING_FLAGS");

		const emptyPath = join(fixtureBase, "external-pack-no-omp-path");
		mkdirSync(emptyPath, { recursive: true });
		const noOmp = invoke(pack.rules, pack.cases, [], environment(home, emptyPath));
		expect(noOmp.exitCode).toBe(3);
		expect(noOmp.envelope.data?.overall).toBe("BLOCKED");
		expect(noOmp.envelope.data?.test?.status).toBe("BLOCKED");
		expect(noOmp.envelope.data?.test?.proofs?.G3_quiet_prefix?.status).toBe("NOT_RUN");
	});
	test("stale later rule keeps incomplete G1 registration NOT_RUN while overall status fails", async () => {
		resolveOmpIdentity(process.env);
		const rules = join(fixtureBase, "external-g1-stale-rules");
		const cases = join(fixtureBase, "external-g1-stale-cases.tsv");
		mkdirSync(rules, { recursive: true });
		const firstRule = "external-g1-stale-rule-azure";
		const laterRule = "external-g1-stale-rule-cobalt";
		const firstToken = "omp-kit-external-g1-stale-first-token";
		const laterToken = "omp-kit-external-g1-stale-later-token";
		writeFileSync(join(rules, `${firstRule}.md`), [
			"---", `condition: '${firstToken}'`, "scope: tool:bash", "interruptMode: never", "---", "Stale snapshot regression rule.", "",
		].join("\n"));
		const laterRulePath = join(rules, `${laterRule}.md`);
		writeFileSync(laterRulePath, [
			"---", `condition: '${laterToken}'`, "scope: tool:bash", "interruptMode: never", "---", "Stale snapshot regression rule.", "",
		].join("\n"));
		writeFileSync(cases, [
			CASE_HEADER,
			`${firstRule}\tfire\ttool\tbash\t-\techo ${firstToken}\tfirst rule fire\t`,
			`${firstRule}\tquiet\ttool\tbash\t-\techo ${firstToken.slice(0, -1)}\tfirst rule quiet\t`,
			`${laterRule}\tfire\ttool\tbash\t-\techo ${laterToken}\tlater rule fire\t`,
			`${laterRule}\tquiet\ttool\tbash\t-\techo ${laterToken.slice(0, -1)}\tlater rule quiet\t`,
			"",
		].join("\n"));

		const pack = readExternalPackSnapshot(rules, cases);
		writeFileSync(laterRulePath, [
			"---", `condition: '${laterToken}-changed'`, "scope: tool:bash", "interruptMode: never", "---", "Stale snapshot regression rule.", "",
		].join("\n"));
		const report = await runExternalPackTest({ root: matcherRoot, executablePath: matcherExecutable, pack });

		expect(report.status).toBe("FAIL");
		expect(report.exitCode).toBe(1);
		expect(report.observations.map(row => [row.rule, row.case_line])).toEqual([
			[firstRule, 2],
			[firstRule, 3],
		]);
		expect(report.proofs.G1_registration).toEqual({ status: "NOT_RUN", expected_rules: 2, observed_rules: 1 });
		expect(report.proofs.G2_payload.status).toBe("NOT_RUN");
		expect(report.proofs.G3_quiet_prefix.status).toBe("NOT_RUN");
		expect(report.blocker?.reason).toBe("BUNDLED_SUBSTITUTION");
	});
});

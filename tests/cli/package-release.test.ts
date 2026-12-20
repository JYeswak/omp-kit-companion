import { beforeAll, expect, test } from "bun:test";
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createHash, generateKeyPairSync } from "node:crypto";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRuleManifest } from "../../src/diagnostics.ts";
import { countCaseRows } from "../../src/test-runner.ts";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { previewKitRelease, stageKitRelease, validateReleaseManifest } from "../../src/kit-release.ts";
import type { KitReleasePreview, ReleaseAsset, StagedKitRelease } from "../../src/kit-release.ts";
import { judgeKitPostcheck } from "../../src/kit-update.ts";
import { releaseAcceptsTestVerdict } from "../../src/test-verdict.ts";
import { classifyLadder, fullTestVerdict } from "../../src/full-test-runner.ts";
import type { FullTestReport } from "../../src/full-test-runner.ts";
import { packageSourceRevision, packageSecretOutputGuard, checkPackagedExtensionLoads, checkPackagedScriptDependencies, flywheelProofFiles, releaseExcluded, PACKAGE_FILES } from "../../scripts/package-release.ts";
import { GATE_DEADLINE_MS, TIMING_SAMPLE_COUNT } from "../../scripts/regex-budget.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { handleToolCall as sourceHandleToolCall } from "../../extensions/fleet-guard.ts";
import type sourceInstallAncestorPrefix from "../../extensions/install-ancestor-prefix.ts";
import { boardScenarioSync, startBoard } from "../fleet-guard/board-fixture.ts";
import { run as runBounded } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { startGithubApiProcess } from "./github-api-fixture.ts";
import { repo, caseCwd, nativeCacheEnv, output, stubFirstPath, authorityPath, platform, key, indexPath,
 asset, bytes, index, sourceRevision, sourceGit, sourceTree, installArgs, installCandidate, run, candidateEnv,
} from "./package-release-fixture.ts";
import type { Candidate } from "./package-release-fixture.ts";
test("native release refuses a drifted or duplicate policy import before staging", () => {
	const source = readFileSync(join(repo, "extensions", "secret-output-guard.ts"));
	const original = '"../src/secret-output-policy.v1.json"';
	expect(packageSecretOutputGuard(source).toString()).toContain('"../scripts/secret-output-policy.v1.json"');
	for (const planted of [
		source.toString().replace(original, "'../src/secret-output-policy.v1.json'"),
		`${source.toString()}\n// ${original}\n`,
	]) {
		expect(() => packageSecretOutputGuard(Buffer.from(planted)))
			.toThrow(`PACKAGE_IMPORT_MISMATCH: extensions/secret-output-guard.ts: expected exactly one ${original}`);
	}
});

test("VERDICTOVERALL1: release reader accepts PASS with a known unprovable set and refuses PASS with an unknown one", () => {
	const known = { component: "effective_profile", status: "UNVERIFIED", reason: "On-disk settings cannot prove OMP effective values, runtime overlays or activation" };
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [known] })).toEqual({ ok: true });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ ...known, component: "installed_rules", reason: "not inspected" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("unknown unprovable") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS" })).toMatchObject({ ok: false, reason: expect.stringContaining("no unprovable set") });
	expect(releaseAcceptsTestVerdict({ overall: "FAIL", unprovable: [known] }).ok).toBe(false);
});

type PackageArchiveStage = { plan: KitReleasePreview; staged: StagedKitRelease };

async function stagePackageArchive(): Promise<PackageArchiveStage> {
	const plan = await previewKitRelease({ currentVersion: "1.2.2", platform, sourceTag: "v1.2.3", fetchIndex: async () => index });
	expect(plan.exitCode).toBe(0);
	const staged = await stageKitRelease({ archive: bytes, plan, stagingParent: output, probeBinaryInfo: async (binary) => {
		const child = Bun.spawnSync([binary, "--info", "--json"], { cwd: output, env: { ...process.env, HOME: output, PATH: stubFirstPath, OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "" }, stdout: "pipe", stderr: "pipe" });
		expect(child.exitCode, child.stdout.toString() + child.stderr.toString()).toBe(0);
		const info = JSON.parse(child.stdout.toString()).data;
		expect(info.release.source_tag).toBe("v1.2.3");
		return { version: info.version, source_tag: info.release.source_tag, platform: info.platform };
	} });
	return { plan, staged };
}

let stagedArchive: Promise<PackageArchiveStage> | undefined;

test("RELEASEFLOORPACK1: extracted preflight evaluates the stock release floor", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const work = join(output, "release-floor");
	mkdirSync(work);
	const baseTag = "v1.0.0";
	const env = {
		PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
		HOME: work, TMPDIR: work, LC_ALL: "C", GIT_CEILING_DIRECTORIES: work,
		GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
	};
	const commit = (root: string, subject: string, paths: string[], bead?: string) => {
		sourceGit(root, ["add", "--", ...paths]);
		sourceGit(root, ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", subject,
			...(bead ? ["-m", `Bead: ${bead}`] : [])]);
		return sourceGit(root, ["rev-parse", "HEAD"]).toString().trim();
	};
	const seed = (name: string) => {
		const root = join(work, name);
		mkdirSync(join(root, "src"), { recursive: true });
		mkdirSync(join(root, "changelog.d"));
		sourceGit(root, ["init", "-q", "-b", "main"]);
		writeFileSync(join(root, "src/base.ts"), "export const base = 1;\n");
		writeFileSync(join(root, "changelog.d/ompkit-floor-base.md"), "### Added\n- Base product change.\n");
		const base = commit(root, "tagged base", ["src/base.ts", "changelog.d/ompkit-floor-base.md"], "ompkit-floor-base");
		sourceGit(root, ["tag", baseTag, base]);
		return { root, base };
	};
	const accepted = seed("accepted");
	for (const path of ["src/one.ts", "src/two.ts"]) {
		writeFileSync(join(accepted.root, path), "export const changed = 1;\n");
		writeFileSync(join(accepted.root, "changelog.d/ompkit-floor-one.md"), "### Fixed\n- Product fix.\n");
		commit(accepted.root, `change ${path}`, [path, "changelog.d/ompkit-floor-one.md"], "ompkit-floor-one");
	}
	const acceptedHead = sourceGit(accepted.root, ["rev-parse", "HEAD"]).toString().trim();

	const underfloor = seed("underfloor");
	writeFileSync(join(underfloor.root, "package.json"), '{"version":"1.0.1"}\n');
	const underfloorHead = commit(underfloor.root, "version metadata only", ["package.json"]);

	const gitState = (root: string) => [
		sourceGit(root, ["for-each-ref", "--format=%(refname) %(objectname)"]).toString(),
		sourceGit(root, ["symbolic-ref", "HEAD"]).toString(),
		sourceGit(root, ["--no-optional-locks", "status", "--porcelain"]).toString(),
		sourceGit(root, ["remote", "-v"]).toString(),
	];
	const probe = async (library: string, root: string, head: string) => {
		const before = gitState(root);
		const siblings = readdirSync(dirname(library)).sort();
		const result = await run(["/bin/sh", library, "product_beads", root, baseTag, head], { cwd: work, env });
		expect(gitState(root)).toEqual(before);
		expect(before[3]).toBe("");
		expect(readdirSync(dirname(library)).sort()).toEqual(siblings);
		return result;
	};
	const diagnostic = (result: { exitCode: number | null; stdout: string; stderr: string }) =>
		`RELEASEFLOORPACK1_PACKAGED_PREFLIGHT_FAILED rc=${result.exitCode} stdout=${result.stdout} stderr=${result.stderr}`;
	const library = join(staged.root, "scripts", "release-preflight.sh");
	const green = await probe(library, accepted.root, acceptedHead);
	expect(green.exitCode, diagnostic(green)).toBe(0);
	expect(JSON.parse(green.stdout), diagnostic(green)).toMatchObject({
		base_tag: baseTag, base_sha: accepted.base, source_sha: acceptedHead,
		minimum: 1, count: 1, remaining: 0, beads: ["ompkit-floor-one"],
	});
	const below = await probe(library, underfloor.root, underfloorHead);
	expect(below.exitCode, diagnostic(below)).toBe(4);
	expect(below.stderr, diagnostic(below)).toContain("RELEASE_PRODUCT_FLOOR: 0/1");
	expect(below.stderr).not.toContain("release-notes.sh");
	expect(JSON.parse(below.stdout), diagnostic(below)).toMatchObject({
		base_tag: baseTag, base_sha: underfloor.base, source_sha: underfloorHead,
		minimum: 1, count: 0, remaining: 1, beads: [],
	});

	const wrapper = join(staged.root, "scripts", "release-notes.sh");
	expect(readFileSync(wrapper)).toEqual(readFileSync(join(repo, "scripts", "release-notes.sh")));
	const incomplete = join(work, "omitted-wrapper");
	mkdirSync(incomplete);
	for (const path of ["release-preflight.sh", "release-notes.ts"]) cpSync(join(staged.root, "scripts", path), join(incomplete, path));
	const absentWrapper = join(incomplete, "release-notes.sh");
	expect(existsSync(absentWrapper)).toBe(false);
	// Darwin sh returns 127 for this absent script; Ubuntu sh returns 2.
	const shell = await run(["/bin/sh", absentWrapper], { cwd: work, env });
	expect(shell.exitCode ?? 0, diagnostic(shell)).toBeGreaterThan(0);
	expect(shell.exitCode, diagnostic(shell)).not.toBe(4);
	expect(shell.stderr).toContain(absentWrapper);
	expect(shell.stderr).not.toContain("RELEASE_PRODUCT_FLOOR");
	expect(shell.stdout).toBe("");
	const missing = await probe(join(incomplete, "release-preflight.sh"), accepted.root, acceptedHead);
	expect(missing.exitCode, diagnostic(missing)).toBe(shell.exitCode);
	expect(missing.stderr).toContain(absentWrapper);
	expect(missing.stderr).not.toContain("RELEASE_PRODUCT_FLOOR");
	expect(missing.stdout).toBe("");
	expect(existsSync(wrapper)).toBe(true);
}, fixtureDeadlineS(120) * 1_000);

test("FLEETROUNDPACK1 runs the installed fleet-round judge without checkout sources", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const entry = "skills/fleet-round/scripts/fleet-round.ts";
	const work = join(output, "fleet-round-package");
	mkdirSync(work);
	const config = join(work, "fleet.json");
	writeFileSync(config, JSON.stringify({
		schema: "fleet-round.config/v1",
		projects: { demo: { root: work } },
		barrier: { board_channel: "fleet", hours: { INSIGHT: 2, AGREE: 1, SORT: 8 } },
	}));
	const barrier = (program: string) => runBounded(
		[process.execPath, "run", "--no-env-file", "--config=/dev/null", program,
			"barrier", "--config", config, "--round", "0", "--phase", "INSIGHT",
			"--opened-at", "2026-10-12T09:00:00Z", "--state", work],
		{ cwd: work, env: { HOME: work, PATH: "/usr/bin:/bin", NO_COLOR: "1" }, deadline_s: fixtureDeadlineS(10) },
	);
	const decoder = new TextDecoder();
	const ready = await barrier(join(staged.root, entry));
	expect(ready.rc, decoder.decode(ready.stderr)).toBe(3);
	expect(JSON.parse(decoder.decode(ready.stdout))).toMatchObject({
		schema: "fleet-round.barrier/v2", state: "UNKNOWN", board: { available: false },
		projects: [{ project: "demo", verdict: "UNKNOWN" }],
	});

	// Restore the unbundled entry in a disposable copy with its sibling modules,
	// but no checkout src/: this is how the previous installed archive failed.
	const raw = join(work, "unbundled", entry);
	mkdirSync(dirname(raw), { recursive: true });
	cpSync(join(staged.root, dirname(entry), "lib"), join(dirname(raw), "lib"), { recursive: true });
	writeFileSync(raw, readFileSync(join(output, "archived-source", entry)));
	const plant = await barrier(raw);
	expect(plant.rc).toBe(1);
	expect(decoder.decode(plant.stderr)).toContain("Cannot find module");
	expect(decoder.decode(plant.stdout)).toBe("");
}, fixtureDeadlineS(60) * 1_000);

test("NPMPREFIX1: the sealed package admits explicit project cwd and refuses an ancestor install", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const project = join(output, "package-install-project");
	const child = join(project, "child");
	mkdirSync(child, { recursive: true });
	writeFileSync(join(project, "package.json"), '{"name":"fixture","private":true}\n');
	// The archive has no checkout src/. Import the extension OMP would load from its package.
	const pkg = JSON.parse(readFileSync(join(staged.root, "package.json"), "utf8"));
	const entry = "extensions/install-ancestor-prefix.ts";
	expect(pkg.omp.extensions).toContain(entry);
	const { default: register }: { default: typeof sourceInstallAncestorPrefix } = await import(join(staged.root, entry));
	const hooks: Array<Parameters<Parameters<typeof register>[0]["on"]>[1]> = [];
	register({ setLabel() {}, on(_name, hook) { hooks.push(hook); } });
	const call = (cwd: string) => hooks[0]?.({ toolName: "bash", input: { cwd, command: "npm install left-pad" } }, { cwd: project });
	expect(call(child)).toMatchObject({ block: true, reason: expect.stringContaining(`ancestor ${realpathSync(project)}`) });
	expect(call(project)).toBeUndefined();
}, fixtureDeadlineS(60) * 1_000);

test("BOARDLAUNCH1: packaged guard checks live Board custody through its own CLI", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	// Only the runtime-staged package has the bundled extension and sibling native CLI.
	const { handleToolCall }: { handleToolCall: typeof sourceHandleToolCall } = await import(join(staged.root, "extensions", "fleet-guard.ts"));
	const target = join(output, "board-guard-project");
	mkdirSync(target);
	sourceGit(target, ["init", "-q", "-b", "main"]);
	writeFileSync(join(target, "owned.txt"), "fixture\n");
	const vars = ["AGENT_NAME", "BOARD_PROFILE", "BOARD_URL", "XDG_CONFIG_HOME", "FLEET_BOARD_RES_STATE"] as const;
	const saved = vars.map(key => process.env[key]);
	try {
		await startBoard(output);
		process.env.AGENT_NAME = "BoardFixture";
		process.env.BOARD_PROFILE = "t";
		const event = { toolName: "bash", arguments: { command: "git commit --only -m fixture -- owned.txt" } };
		const context = { cwd: target, agentName: "BoardFixture" };
		boardScenarioSync({ rows: [{ agent: "OtherSeat", path: "owned.txt" }] });
		expect((await handleToolCall(event, context))?.reason).toContain("OtherSeat holds exclusively");
		boardScenarioSync({ rows: [{ agent: "BoardFixture", path: "owned.txt" }] });
		expect(await handleToolCall(event, context)).toBeUndefined();
		boardScenarioSync({ rows: [], down: true });
		expect((await handleToolCall(event, context))?.reason).toContain("the Board could not be read");
	} finally {
		for (const [index, key] of vars.entries()) {
			const value = saved[index];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}, fixtureDeadlineS(60) * 1_000);

test("native release derives the rule manifest from rules, covers it in archive integrity, and refuses corrupted bytes", async () => {
	expect(asset.filename).toBe(`omp-kit-v1.2.3-${key}.tar.gz`);
	expect([...bytes.subarray(0, 2)]).toEqual([0x1f, 0x8b]);
	expect(asset.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
	const { plan, staged } = await (stagedArchive ??= stagePackageArchive());
	expect(staged.files).toContain("skills/jeff-planning-enhanced/SKILL.md");
	expect(readFileSync(join(staged.root, "skills", "jeff-planning-enhanced", "SKILL.md"))).toEqual(readFileSync(join(output, "archived-source", "skills", "jeff-planning-enhanced", "SKILL.md")));
	const vendoredMeasure = join("skills", "frontend-foundations", "vendor", "extract-taste", "measure.mjs");
	expect(staged.files).toContain(vendoredMeasure); expect(readFileSync(join(staged.root, vendoredMeasure))).toEqual(readFileSync(join(output, "archived-source", vendoredMeasure)));
	// EXTRACTSTREAM1 (ompkit-49tx4): the vendored measure.mjs imports src/kitlib/stream.mjs
	// by its package path. A staged release without it made every installed step-4 measure
	// command fail ERR_MODULE_NOT_FOUND; running the staged file from the staged archive
	// with no arguments (usage) proves the import resolves there and exits 0.
	const vendoredStream = join("src", "kitlib", "stream.mjs");
	expect(staged.files).toContain(vendoredStream); expect(readFileSync(join(staged.root, vendoredStream))).toEqual(readFileSync(join(output, "archived-source", vendoredStream)));
	const measureUsage = await runBounded([process.execPath, join(staged.root, vendoredMeasure)], { cwd: staged.root, env: { HOME: output, PATH: process.env.PATH ?? "", TMPDIR: output }, deadline_s: 15 });
	expect(measureUsage.rc, new TextDecoder().decode(measureUsage.stderr)).toBe(0);
	expect(new TextDecoder().decode(measureUsage.stdout)).toContain("node measure.mjs");
	expect(staged.files).toContain("config/planning-score.toml");
	expect(readFileSync(join(staged.root, "config", "planning-score.toml"))).toEqual(readFileSync(join(output, "archived-source", "config", "planning-score.toml")));
	const shippedRule = readFileSync(join(staged.root, "rules", "kit-close-needs-evidence.md"));
	const generatedRuleManifest = readFileSync(join(staged.root, "MANIFEST.tsv"), "utf8");
	const ruleRow = generatedRuleManifest.split("\n").find(row => row.startsWith("kit-close-needs-evidence\t"));
	expect(shippedRule).toEqual(readFileSync(join(output, "archived-source", "rules", "kit-close-needs-evidence.md")));
	expect(ruleRow?.split("\t")[1]).toBe(createHash("sha256").update(shippedRule).digest("hex"));
	expect(staged.manifest.files.find(file => file.path === "MANIFEST.tsv")?.sha256)
		.toBe(createHash("sha256").update(generatedRuleManifest).digest("hex"));
	const stagedPackage = JSON.parse(readFileSync(join(staged.root, "package.json"), "utf8")) as { version?: unknown; omp?: { version?: unknown } };
	expect(stagedPackage.version).toBe("1.2.3");
	expect(stagedPackage.omp?.version).toBe("1.2.3");
	expect(staged.manifest.version).toBe("1.2.3");
	expect(Object.keys(staged.manifest).sort()).toEqual(["files", "schema_version", "source_tag", "version"]);
	expect(JSON.parse(readFileSync(join(staged.root, "package.json"), "utf8")).source_revision).toBe(sourceRevision);
	expect(new Set(parseRuleManifest(generatedRuleManifest).map(rule => rule.pack))).toEqual(new Set([sourceRevision]));
	expect(staged.manifest.files.find(file => file.path === "package.json")?.sha256)
		.toBe(createHash("sha256").update(readFileSync(join(staged.root, "package.json"))).digest("hex"));
	expect(staged.executable).toBe(join(staged.root, "bin", "omp-kit"));
	expect(staged.manifest.files.map(file => file.path)).toEqual([...staged.manifest.files.map(file => file.path)].sort());
	expect(lstatSync(join(staged.root, "scripts", "runtime-adapter.sh")).mode & 0o111).toBeGreaterThan(0);
	for (const forbidden of ["reports/", ".git/", ".beads/", "var/", "private/"])
		expect(staged.files.some(file => file.startsWith(forbidden))).toBe(false);
	// PRIVATELEAK1: no test file ships except the proofs the shipped flywheel registry names (the source tree has 36 under extensions/ alone).
	const proofFiles = flywheelProofFiles(join(output, "archived-source"));
	expect(staged.files.filter(file => releaseExcluded(file, proofFiles))).toEqual([]);
	expect(staged.files.filter(file => file.endsWith(".test.ts"))).toEqual(["extensions/kit-flywheel-guard.test.ts"]);
	expect(staged.files).toContain("extensions/fleet-guard.ts");
	for (const asset of ["cc-credential-shapes.v1.json", "secret-output-policy.v1.json"]) {
		expect(staged.files).toContain(`scripts/${asset}`);
		expect(readFileSync(join(staged.root, "scripts", asset)))
			.toEqual(readFileSync(join(output, "archived-source", "src", asset)));
	}
	// CENSUSSHIP1: `census` resolves its class registry beside the script
	// (scripts/writewatch.py DEFAULT_REGISTRY), so a package carrying the script without the
	// registry carries a subcommand that cannot run. Assert the ARTIFACT RUNS, not that a name
	// is listed: a listed-but-unrunnable file is exactly the defect this pins. Compared against
	// the archived tree, like its neighbours, so an uncommitted working-tree edit cannot fail it.
	const censusRegistry = "scripts/writewatch-producers.json";
	expect(staged.files).toContain(censusRegistry);
	expect(readFileSync(join(staged.root, censusRegistry)))
		.toEqual(readFileSync(join(output, "archived-source", censusRegistry)));
	// Present is not the same as usable. Two registries load cleanly and still cannot do the job:
	// one with an empty class list (every path becomes undeclared), and one whose kit-state class
	// carries no held budget (nothing can ever be over budget, so nothing can page). Both report a
	// tidy OK over an empty window, so an isolated empty state dir cannot tell them from the real
	// one. The fixture therefore records one event for a path the registry classifies, sized from
	// the SHIPPED budget, and requires the census to name the class and to call it over budget.
	const censusRegistryDoc = JSON.parse(readFileSync(join(staged.root, censusRegistry), "utf8")) as {
		classes?: { id?: unknown; budget_bytes?: unknown }[];
	};
	const kitState = (censusRegistryDoc.classes ?? []).find(entry => entry.id === "kit-state");
	expect(kitState, "the shipped registry must declare a kit-state class").toBeDefined();
	expect(typeof kitState?.budget_bytes, "the shipped kit-state class must declare a held budget").toBe("number");
	const censusHeld = Number(kitState?.budget_bytes) + 4096;
	const censusHome = ownedTmp("census-home", { root: output }).path;
	const censusLegacy = join(censusHome, "legacy");
	mkdirSync(censusLegacy, { recursive: true });
	// The offset is explicit: writewatch.py parses this with a naive fromisoformat, which reads a
	// bare timestamp as LOCAL time, so a UTC-only fixture silently drops the event east of UTC.
	const censusClock = new Date();
	const censusStamp = censusClock.toISOString().slice(0, 19);
	writeFileSync(join(censusLegacy, `${censusClock.toISOString().slice(0, 10)}.tsv`), [
		`${censusStamp}+00:00`,
		censusHeld,
		"Created,Modified",
		join(censusHome, ".local", "state", "omp-kit", "kit-state.db"),
	].join("\t") + "\n");
	const census = await runBounded([process.env.PYTHON ?? "python3", "-B", join(staged.root, "scripts", "writewatch.py"), "--state", join(censusHome, "state"), "census", "1", "--legacy", censusLegacy, "--json"], { env: { ...process.env, HOME: censusHome }, deadline_s: fixtureDeadlineS(60) });
	const censusErr = Buffer.from(census.stderr).toString();
	// rc 4 is the census's own over-budget verdict, not a failure to run.
	expect(census.rc, censusErr).toBe(4);
	const censusReport = JSON.parse(Buffer.from(census.stdout).toString()) as {
		state?: unknown;
		over_budget?: unknown;
		classes?: { id?: unknown }[];
	};
	expect(censusReport.state).toBe("OVER_BUDGET");
	expect(censusReport.over_budget).toContain("kit-state");
	expect((censusReport.classes ?? []).map(entry => entry.id)).toContain("kit-state");
	for (const essential of ["bin/omp-kit", "scripts/runtime-adapter.sh", "scripts/e2e-live.sh", "scripts/ladder.sh",
		"scripts/limit-process-tree.sh", "scripts/external-live.mjs", "checkers/check-readiness.sh", "checkers/check-claim-discipline.sh",
		"tests/live/mock-model.mjs", "MANIFEST.tsv", "cases/cases.tsv", "LICENSE"])
		expect(staged.files).toContain(essential);
	for (const hookFile of ["scripts/install-commit-msg-bead.sh", "scripts/install-pre-push-gate.sh", "scripts/pre-push-gate.sh",
		"scripts/commit-msg-bead.sh", "scripts/check-pushed-on-main.sh", "scripts/pre-push-verification-level.sh", "scripts/check-pushed-beads.sh",
		"scripts/ref-txn-bead.sh", "scripts/check-staged-imports.sh", "scripts/check-commit-imports.sh", "scripts/check-commit-notes.sh",
		"scripts/ref-txn-witness.py",
		"scripts/release-notes.ts", "scripts/check-staged-fragments.sh", "scripts/check-stale-worktree.sh", "scripts/stale_worktree_hunks.py",
		"scripts/check-staged-regexploit.sh",
		"scripts/gate-event.sh", "scripts/check-staged-readme.sh", "scripts/readme-check.ts", "scripts/install-pre-commit-storage-root-gate.sh"])
		expect(staged.files).toContain(hookFile);
	expect(staged.files).toContain("tests/live/integrations.json");
	expect(staged.files).toContain("scripts/check-flywheel-invariants.ts");
	expect(staged.files).toContain("docs/flywheel-invariants.tsv");

	const shippedFleetGuard = readFileSync(join(staged.root, "extensions", "fleet-guard.ts"), "utf8");
	expect(shippedFleetGuard).not.toContain("../src/fleet-guard/");
	expect(shippedFleetGuard).toContain("export");
	expect(staged.files).not.toContain("scripts/role-check.ts");
	const dirty = Buffer.from(bytes);
	dirty[dirty.length - 1030] ^= 1;
	await expect(stageKitRelease({ archive: dirty, plan, stagingParent: output, probeBinaryInfo: async () => { throw new Error("must not execute unverified archive"); } })).rejects.toThrow("ARCHIVE_DIGEST_MISMATCH");
	expect(readdirSync(output).filter(name => name.startsWith("kit-stage."))).toHaveLength(1);
	expect(lstatSync(staged.executable).isFile()).toBe(true);
	expect(existsSync(join(staged.root, "reports"))).toBe(false);
}, fixtureDeadlineS(60) * 1_000); // PACKAGEWINDOW1: compiling and probing the staged binary exceeds Bun's 5 s default under host load.

test("native release loads the packaged Python replay policy", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const replayPolicy = await runBounded(["python3", "-c",
		"from gate_event_replay import ScrubPolicy, CredentialScreen; ScrubPolicy(); CredentialScreen()"],
		{ cwd: staged.root, env: { ...process.env, PYTHONPATH: join(staged.root, "scripts"), PYTHONDONTWRITEBYTECODE: "1" }, deadline_s: 10 });
	expect(replayPolicy.rc, Buffer.from(replayPolicy.stderr).toString()).toBe(0);
});

const sdkSeedEntry = "scripts/seed-sdk-source.ts";
const runStagedSdkSeed = (root: string) => runBounded(
	[process.execPath, "--no-env-file", join(root, sdkSeedEntry)], {
		cwd: root, env: { HOME: output, TMPDIR: output, PATH: process.env.PATH ?? "" }, deadline_s: fixtureDeadlineS(10),
	},
);

test("native release SDK judging closure refuses either missing kitlib dependency", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const files = staged.files.filter(file => file === sdkSeedEntry ||
		file === "tests/cli/kit-sdk-source.ts" || file.startsWith("src/"));
	for (const module of ["lock.ts", "proc.ts"]) {
		const root = join(output, `sdk-seed-without-${module}`);
		// Copy only the runtime source from the verified archive. Each plant
		// omits one dependency without changing the shared staged package.
		for (const file of files) {
			if (file === `src/kitlib/${module}`) continue;
			const target = join(root, file);
			mkdirSync(dirname(target), { recursive: true });
			cpSync(join(staged.root, file), target);
		}
		const seed = await runStagedSdkSeed(root);
		const error = new TextDecoder().decode(seed.stderr);
		expect(seed.timed_out || seed.killed).toBe(false);
		expect(seed.rc, error).toBe(1);
		expect(error).toContain(`Cannot find module './kitlib/${module}'`);
	}
}, fixtureDeadlineS(25) * 1_000); // Two bounded 10s seed runs plus fixture overhead.

test("native release ships and runs the declared SDK judging files", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const judging = await runBounded(["python3", "-m", "suite-metrics", "judging-files"], { env: { ...process.env, PYTHONPATH: join(repo, "scripts") }, deadline_s: 10 });
	expect(judging.rc).toBe(0);
	const judgingFiles = Buffer.from(judging.stdout).toString().trim().split("\n");
	for (const judgeFile of [...judgingFiles, "scripts/gate-ci-only.tsv"])
		expect(staged.files).toContain(judgeFile);
	// Only the declared SDK judging implementation may cross the source-tree exclusion.
	for (const file of staged.files)
		if (file.startsWith("src/")) expect(judgingFiles, `unrelated packaged source: ${file}`).toContain(file);
	const sdkSeed = await runStagedSdkSeed(staged.root);
	const sdkSeedError = new TextDecoder().decode(sdkSeed.stderr);
	expect(sdkSeed.rc, sdkSeedError).toBe(2);
	expect(sdkSeed.timed_out || sdkSeed.killed).toBe(false);
	expect(sdkSeedError).toContain("usage: seed-sdk-source.ts");
});

test("native release runs packaged role pins and disk admission", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const packageEnv = { HOME: output, PATH: process.env.PATH ?? "", TMPDIR: output };
	const pins = await runBounded(["python3", "-I", "-B", "scripts/full-suite-remote.py", "pins", "--marker"], {
		cwd: staged.root, env: packageEnv, deadline_s: fixtureDeadlineS(10),
	});
	expect(pins.rc, new TextDecoder().decode(pins.stderr)).toBe(0);
	const roleDigest = createHash("sha256").update(readFileSync(join(staged.root, "scripts/test-role.json"))).digest("hex");
	expect(new TextDecoder().decode(pins.stdout).trim().split(",")).toContain(`role_digest=${roleDigest}`);

	// Exercise the Python bridge's real fallback to the staged binary, without allocating disk bytes.
	const admission = (bytes: number) => runBounded(["python3", "-I", "-B", "-c", `
from pathlib import Path
import sys
sys.path.insert(0, sys.argv[1])
from disk_admission import DiskAdmissionRefused, admit_expected_bytes
try:
    admit_expected_bytes(Path.cwd(), int(sys.argv[2]))
except DiskAdmissionRefused as error:
    print(error.code, file=sys.stderr)
    sys.exit(10)
`, join(staged.root, "scripts"), String(bytes)], {
		cwd: output, deadline_s: fixtureDeadlineS(10), env: {
			...packageEnv, OMP_KIT_BIN: staged.executable, OMP_KIT_TEST_CASE_CWD: output,
			OMP_KIT_TEST_DISK_FREE_BYTES: "128", OMP_KIT_DISK_FLOOR_PCT: "0", OMP_KIT_DISK_BURST_BYTES: "0",
		},
	});
	const admitted = await admission(128);
	expect(admitted.rc, new TextDecoder().decode(admitted.stderr)).toBe(0);
	const refused = await admission(129);
	expect(refused.rc).toBe(10);
	expect(new TextDecoder().decode(refused.stderr)).toBe("DISK_ADMISSION_REFUSED\n");
	// The outer fixture covers staging and three separately bounded subprocesses.
}, fixtureDeadlineS(45) * 1_000);

test("native release rejects a packaged guard with missing policy", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const policyPath = join(staged.root, "scripts", "secret-output-policy.v1.json");
	const policyBytes = readFileSync(policyPath);
	rmSync(policyPath);
	try {
		expect(checkPackagedExtensionLoads(staged.root)).toEqual([
			{ file: "extensions/secret-output-guard.ts", error: expect.stringContaining("secret-output-policy.v1.json") },
		]);
	} finally {
		writeFileSync(policyPath, policyBytes);
	}
});

test("native release loads every staged extension", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const skillSearch = "extensions/skill-search.ts";
	expect(staged.files).toContain(skillSearch);
	expect(checkPackagedExtensionLoads(staged.root)).toEqual([]);

	// Plant the failure the load gate must catch: ship the original extension without src/.
	const rawRoot = join(output, "raw-skill-search");
	const rawEntry = join(rawRoot, skillSearch);
	mkdirSync(dirname(rawEntry), { recursive: true });
	writeFileSync(rawEntry, readFileSync(join(output, "archived-source", skillSearch)));
	expect(checkPackagedExtensionLoads(rawRoot)).toEqual([
		{ file: skillSearch, error: expect.stringContaining("../src/skill-find.ts") },
	]);
});

test("native release lists packaged full-suite verdicts with invalid integrity", async () => {
	const { staged } = await (stagedArchive ??= stagePackageArchive());
	const verdictRepo = join(output, "verdict-reader-repo");
	mkdirSync(verdictRepo);
	sourceGit(verdictRepo, ["init", "-q"]);
	writeFileSync(join(verdictRepo, "tracked.txt"), "record inventory fixture\n");
	sourceGit(verdictRepo, ["add", "tracked.txt"]);
	sourceGit(verdictRepo, ["-c", "core.hooksPath=/dev/null", "commit", "-qm", "verdict inventory fixture"]);
	const verdictTree = sourceGit(verdictRepo, ["rev-parse", "HEAD^{tree}"]).toString().trim();
	const verdictCache = join(output, "verdict-reader-store");
	const storeHelper = join(staged.root, "scripts", "full-suite-verdict-store.py");
	const metricsHelper = join(staged.root, "scripts", "suite-metrics.py");
	const verdictEnv = { ...process.env, HOME: output, TMPDIR: output, PATH: stubFirstPath,
		FULL_SUITE_VERDICT_CACHE_DIR: verdictCache, OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "" };
	const checksResult = await runBounded(["python3", metricsHelper, "identity", "--root", staged.root, "--scope", "full"],
		{ cwd: output, env: verdictEnv, deadline_s: 30 });
	expect(checksResult.rc, new TextDecoder().decode(checksResult.stderr)).toBe(0);
	expect(checksResult.timed_out || checksResult.killed || checksResult.truncated || checksResult.total_truncated).toBe(false);
	const checks = new TextDecoder().decode(checksResult.stdout).trim();
	const runtimeResult = await runBounded(["python3", metricsHelper, "runtime"],
		{ cwd: output, env: verdictEnv, deadline_s: 30 });
	expect(runtimeResult.rc, new TextDecoder().decode(runtimeResult.stderr)).toBe(0);
	expect(runtimeResult.timed_out || runtimeResult.killed || runtimeResult.truncated || runtimeResult.total_truncated).toBe(false);
	const runtime = new TextDecoder().decode(runtimeResult.stdout).trim();
	const recordPathResult = await runBounded(["python3", storeHelper, "path", "--repo", verdictRepo,
		"--cache-dir", verdictCache, "--tree", verdictTree, "--role", "main", "--checks", checks, "--runtime", runtime],
		{ cwd: output, env: verdictEnv, deadline_s: 30 });
	expect(recordPathResult.rc, new TextDecoder().decode(recordPathResult.stderr)).toBe(0);
	expect(recordPathResult.timed_out || recordPathResult.killed || recordPathResult.truncated || recordPathResult.total_truncated).toBe(false);
	const recordPath = new TextDecoder().decode(recordPathResult.stdout).trim();
	mkdirSync(dirname(recordPath), { recursive: true });
	writeFileSync(recordPath, `${JSON.stringify({ schema_version: 3, tree: verdictTree,
		judge: { role: "main", checks_sha256: checks, runtime }, verdict: "FAIL" })}\n`);
	const listed = await runBounded([staged.executable, "full-suite", "verdict", "list", "--repo", verdictRepo, "--json"],
		{ cwd: output, env: verdictEnv, deadline_s: 30 });
	expect(listed.rc, new TextDecoder().decode(listed.stderr)).toBe(0);
	const listedData = JSON.parse(new TextDecoder().decode(listed.stdout)) as {
		data?: { records?: { tree?: string; judge?: { role?: string; checks_sha256?: string; runtime?: string };
			verdict?: string; integrity?: string }[]; text?: string };
	};
	expect(listedData.data?.records).toMatchObject([{ tree: verdictTree,
		judge: { role: "main", checks_sha256: checks, runtime }, verdict: "FAIL", integrity: "INVALID" }]);
	expect(listedData.data?.text).toContain(`runtime=${runtime}`);
	expect(listedData.data?.text).toContain("verdict=FAIL integrity=INVALID");
});

test("UPGRADENOTES1 (ompkit-1ra0d.209): the packaged release tree contains CHANGELOG.md", async () => {
	const members = await new Bun.Archive(bytes).files();
	const changelog = members.get("CHANGELOG.md");
	expect(changelog, "packaged release tree omits CHANGELOG.md").toBeDefined();
	expect(await changelog!.text()).toBe(readFileSync(join(output, "archived-source", "CHANGELOG.md"), "utf8"));
});

test("packaging's manifest producer supersedes stale input and changed rule bytes without editing archived source", async () => {
 const selected = join(output, "archived-source", "tests", "fixtures", "package-manifest-inputs");
 // Module bytes come from the runtime-selected Git revision, not this test harness's tree.
 const { packageRuleManifest } = await import(join(output, "archived-source", "scripts", "package-release.ts"));
 const rule = readFileSync(join(selected, "rules", "fixture.md"));
 const stale = readFileSync(join(selected, "MANIFEST.tsv"), "utf8");
 const oldHash = stale.split("\n").find(row => row.startsWith("fixture\t"))!.split("\t")[1];
 const changedHash = createHash("sha256").update(rule).digest("hex");
 expect(changedHash).not.toBe(oldHash);
	const previousWorkRoot = process.env.OMP_KIT_TEST_WORK_ROOT;
	const previousCaseCwd = process.env.OMP_KIT_CASE_CWD;
	let generated: Buffer;
	try {
		process.env.OMP_KIT_TEST_WORK_ROOT = output;
		process.env.OMP_KIT_CASE_CWD = caseCwd;
		generated = packageRuleManifest(selected, output);
	} finally {
		if (previousWorkRoot === undefined) delete process.env.OMP_KIT_TEST_WORK_ROOT;
		else process.env.OMP_KIT_TEST_WORK_ROOT = previousWorkRoot;
		if (previousCaseCwd === undefined) delete process.env.OMP_KIT_CASE_CWD;
		else process.env.OMP_KIT_CASE_CWD = previousCaseCwd;
	}
	const generatedRow = generated.toString("utf8").split("\n").find(row => row.startsWith("fixture\t"))!;
	expect(generatedRow.split("\t").slice(0, 3)).toEqual(["fixture", changedHash, "always"]);
 expect(readFileSync(join(selected, "MANIFEST.tsv"), "utf8")).toBe(stale);
});

test("SourceStamp uses the physical source checkout and refuses dirty, missing, or unexpanded identity", async () => {
	const selected = join(output, "source-stamp-checkout");
	mkdirSync(selected);
	const packagePath = join(selected, "package.json");
	const packageBytes = Buffer.from(JSON.stringify({ source_revision: "$Format:%H$" }));
	writeFileSync(packagePath, packageBytes);
	sourceGit(selected, ["init", "-q"]);
	sourceGit(selected, ["add", "package.json"]);
	sourceGit(selected, ["-c", "core.hooksPath=/dev/null", "commit", "-qm", "SourceStamp fixture"]);
	const revision = sourceGit(selected, ["rev-parse", "HEAD"]).toString().trim();
	expect(await packageSourceRevision(selected, packageBytes)).toBe(revision);
	expect(await packageSourceRevision(selected, packageBytes, revision)).toBe(revision);
	const originalGitDir = process.env.GIT_DIR;
	const originalWorkTree = process.env.GIT_WORK_TREE;
	try {
		process.env.GIT_DIR = join(repo, ".git");
		process.env.GIT_WORK_TREE = repo;
		expect(await packageSourceRevision(selected, packageBytes)).toBe(revision);
	} finally {
		if (originalGitDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = originalGitDir;
		if (originalWorkTree === undefined) delete process.env.GIT_WORK_TREE; else process.env.GIT_WORK_TREE = originalWorkTree;
	}
	appendFileSync(packagePath, "\n");
	expect(await packageSourceRevision(selected, readFileSync(packagePath))).toBe(null);
	expect(await packageSourceRevision(selected, readFileSync(packagePath), revision)).toBe(null);
	sourceGit(selected, ["add", "package.json"]);
	expect(await packageSourceRevision(selected, readFileSync(packagePath))).toBe(null);
	sourceGit(selected, ["-c", "core.hooksPath=/dev/null", "commit", "-qm", "SourceStamp changed fixture"]);
	const changedRevision = sourceGit(selected, ["rev-parse", "HEAD"]).toString().trim();
	expect(changedRevision).not.toBe(revision);
	expect(await packageSourceRevision(selected, readFileSync(packagePath))).toBe(changedRevision);
	expect(await packageSourceRevision(selected, readFileSync(packagePath), revision)).toBe(null);
	expect(await packageSourceRevision(selected, readFileSync(packagePath), null)).toBe(null);
	writeFileSync(join(selected, "untracked-source.ts"), "export const changed = true;\n");
	expect(await packageSourceRevision(selected, readFileSync(packagePath))).toBe(null);
	const nested = join(selected, "gitless-source");
	mkdirSync(nested);
	expect(await packageSourceRevision(nested, packageBytes)).toBe(null);
	expect(await packageSourceRevision(join(output, "does-not-exist"), packageBytes)).toBe(null);
	expect(await packageSourceRevision(join(output, "does-not-exist"), packageBytes, revision)).toBe(null);
});

const refFormatHelp = runFixture(["git", "init", "-h"], { cwd: output });
const supportsRefFormat = [refFormatHelp.stdout, refFormatHelp.stderr]
	.some(bytes => new TextDecoder().decode(bytes).includes("--ref-format"));
test.skipIf(!supportsRefFormat)("SourceStamp honors native Git HEAD in clean files and reftable checkouts", async () => {
	for (const format of ["files", "reftable"]) {
		const root = join(output, `source-stamp-${format}`);
		mkdirSync(root);
		const pkg = join(root, "package.json");
		const bytes = Buffer.from(JSON.stringify({ source_revision: "$Format:%H$" }));
		writeFileSync(pkg, bytes);
		sourceGit(root, ["init", "-q", "--template=", `--ref-format=${format}`]);
		sourceGit(root, ["add", "package.json"]);
		sourceGit(root, ["-c", "core.hooksPath=/dev/null", "commit", "-qm", `SourceStamp ${format}`]);
		const head = sourceGit(root, ["rev-parse", "--verify", "HEAD"]).toString().trim();
		expect(await packageSourceRevision(root, bytes)).toBe(head);
		const misleading = Buffer.from(JSON.stringify({ source_revision: head }));
		writeFileSync(pkg, misleading);
		expect(await packageSourceRevision(root, misleading)).toBeNull();
	}
});

test("SourceStamp: a native package without an archive stamp refuses without emitting an artifact", async () => {
	const unverified = join(output, "unverified-source");
	cpSync(join(output, "archived-source"), unverified, { recursive: true });
	sourceTree(unverified, "release");
	const metadataPath = join(unverified, "package.json");
	chmodSync(metadataPath, 0o600);
	const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
	delete metadata.source_revision;
	writeFileSync(metadataPath, JSON.stringify(metadata));
	sourceGit(unverified, ["init", "-q", "--template="]);
	const before = readdirSync(output).sort();
	const result = await runBounded(["sh", join(unverified, "scripts/package-release.sh"), "--version", "1.2.4",
		"--platform", key, "--out", output], { cwd: output, env: { ...process.env, OMP_KIT_TEST_WORK_ROOT: output, TMPDIR: output }, deadline_s: fixtureDeadlineS(90) });
	expect(result.rc, Buffer.from(result.stderr).toString()).toBe(1);
	expect(Buffer.from(result.stderr).toString()).toContain("SOURCE_REVISION_UNKNOWN");
	expect(readdirSync(output).sort()).toEqual(before);
}, fixtureDeadlineS(120) * 1_000);

test("SourceStamp retains actual Git archive expansion without selecting an ancestor checkout", async () => {
	const archived = join(output, "archived-source");
	expect(await packageSourceRevision(archived, readFileSync(join(archived, "package.json")))).toBe(sourceRevision);
	expect(await packageSourceRevision(archived, readFileSync(join(archived, "package.json")), sourceRevision)).toBe(sourceRevision);
	for (const stamp of ["$Format:%H$", "v1.2.3", "abc1234", "a".repeat(40) + "\n", "a".repeat(64) + "\n", "A".repeat(40), "x".repeat(1_000_000)]) {
		expect(await packageSourceRevision(archived, Buffer.from(JSON.stringify({ source_revision: stamp })))).toBe(null);
	}
});

test("SourceStamp retains the archive revision with its own unborn Git root", async () => {
	const archived = join(output, "archived-source");
	const isolated = join(output, "export-with-unborn-git");
	mkdirSync(isolated);
	sourceGit(isolated, ["init", "-q", "--template="]);
	const packageBytes = readFileSync(join(archived, "package.json"));
	expect(await packageSourceRevision(isolated, packageBytes)).toBe(sourceRevision);
	expect(await packageSourceRevision(isolated, packageBytes, sourceRevision)).toBe(sourceRevision);
	expect(await packageSourceRevision(isolated, packageBytes, "0".repeat(40))).toBe(null);
});

test("SourceStamp stays outside the closed release manifest schema", () => {
	const legacy = { schema_version: 1, version: "1.2.3", source_tag: "v1.2.3",
		files: [{ path: "bin/omp-kit", sha256: "a".repeat(64) }] };
	expect(validateReleaseManifest(legacy)).toEqual(legacy);
	for (const source_revision of [undefined, null, sourceRevision, "b".repeat(64), 123, "", "main", "a".repeat(39), "a".repeat(41), "a".repeat(40) + "\n", "f".repeat(1_000_000)]) {
		expect(() => validateReleaseManifest({ ...legacy, source_revision })).toThrow("INVALID_RELEASE_MANIFEST");
	}
	expect(() => validateReleaseManifest({ ...legacy, source_revision: sourceRevision, extra: true })).toThrow("INVALID_RELEASE_MANIFEST");
});

// Each candidate below needs its own pristine install; the installs are independent, so they
// run concurrently once here instead of serially inside the per-test time budget.
// Each install has a 120-second child deadline; allow that work plus fixture overhead under load.
const PREINSTALLED = ["operator-home", "drift-home", "bounded-home", "bounded-watched-home"] as const;
const preinstalled = new Map<string, Candidate>();
beforeAll(async () => {
	await Promise.all(PREINSTALLED.map(async name => {
		const { home, prefix, command, options } = installArgs(name);
		const installed = await run(command, options);
		expect(installed.exitCode, installed.stdout + installed.stderr).toBe(0);
		preinstalled.set(name, { home, installedRoot: join(prefix, "releases", "1.2.3"), installedBinary: join(prefix, "bin", "omp-kit") });
	}));
}, fixtureDeadlineS(130) * 1_000);
function candidate(name: (typeof PREINSTALLED)[number]): Candidate {
	const found = preinstalled.get(name);
	expect(found, `preinstalled candidate ${name}`).toBeDefined();
	return found!;
}

function installerBoundary(name: string, substitute: boolean): { root: string; environment: Record<string, string>; binary: string } {
	const root = join(output, name);
	mkdirSync(root);
	const capture = join(root, "candidate-env");
	const binary = `#!/bin/sh\n/usr/bin/env > '${capture}'\nprintf '%s\\n' '${JSON.stringify({ data: { version: "1.2.3", release: { source_tag: "v1.2.3" }, platform: { os: platform.os, arch: platform.arch } } })}'\n`;
	const archive = join(root, "boundary.tar");
	const fixtureIndex = join(root, "release-index.json");
	// Real USTAR bytes and manifest consumed by the standalone installer.
	const generated = Bun.spawnSync(["python3", "-c", `
import hashlib, io, json, pathlib, sys, tarfile
root, binary, platform, key = sys.argv[1:]
root = pathlib.Path(root)
digest = lambda data: hashlib.sha256(data).hexdigest()
payload = binary.encode()
manifest = json.dumps({"schema_version":1,"version":"1.2.3","source_tag":"v1.2.3","files":[{"path":"bin/omp-kit","sha256":digest(payload)}]}).encode()
archive = root / "boundary.tar"
with tarfile.open(archive, "w", format=tarfile.USTAR_FORMAT) as tar:
    for name, data in [("bin/omp-kit",payload),("release-manifest.json",manifest)]:
        entry = tarfile.TarInfo(name)
        entry.size = len(data)
        tar.addfile(entry,io.BytesIO(data))
asset = dict(json.loads(platform), filename=archive.name, sha256=digest(archive.read_bytes()), manifest_sha256=digest(manifest))
(root / "release-index.json").write_text(json.dumps({"schema_version":1,"version":"1.2.3","source_tag":"v1.2.3","assets":{key:asset}}))
`, root, binary, JSON.stringify(platform), key], { cwd: output, env: { ...process.env, TMPDIR: output }, stdout: "pipe", stderr: "pipe" });
	expect(generated.exitCode, generated.stderr.toString()).toBe(0);
	writeFileSync(`${archive}.sigstore.json`, '{"fixture":true}\n');
	const expected = createHash("sha256").update(readFileSync(archive)).digest("hex");
	// Bun.spawnSync blocks this event loop, so the loopback API double runs as its own process.
	const api = startGithubApiProcess({ dir: root, version: "1.2.3", ...(substitute ? { replaceArchive: archive } : {}) });
	const installed = Bun.spawnSync(["python3", join(repo, "installer/install.py"), "install", fixtureIndex,
		"1.2.3", key, archive, join(root, "prefix"), "0"], {
		cwd: output, env: { ...process.env, PATH: authorityPath, TMPDIR: output, HOME: root,
			GH_TOKEN: "private-credential-sentinel", OMP_KIT_PRIVATE_SENTINEL: "private-env-sentinel",
			XDG_CONFIG_HOME: root, BUN_OPTIONS: "private-tool-config-sentinel",
			OMP_KIT_GITHUB_API: api.url, SYNTHETIC_GH_EXPECT_SHA256: expected },
		stdout: "pipe", stderr: "pipe",
	});
	api.stop();
	expect(installed.exitCode, installed.stdout.toString() + installed.stderr.toString()).toBe(0);
	if (substitute) expect(readFileSync(archive, "utf8")).toBe("substituted original archive");
	return { root, binary, environment: Object.fromEntries(readFileSync(capture, "utf8").trim().split("\n").map(line => {
		const at = line.indexOf("=");
		return [line.slice(0, at), line.slice(at + 1)];
	})) };
}

test("installer boundary authenticates and installs one private archive snapshot despite original-path substitution", () => {
	const { root, binary } = installerBoundary("snapshot-boundary", true);
	expect(readFileSync(join(root, "prefix/releases/1.2.3/bin/omp-kit"), "utf8")).toBe(binary);
});

test("installer boundary excludes operator credentials and tool configuration from candidate environment", () => {
	const { root, environment } = installerBoundary("environment-boundary", false);
	expect(JSON.stringify(environment)).not.toContain("private-");
	expect(environment.GH_TOKEN).toBeUndefined();
	expect(environment.OMP_KIT_PRIVATE_SENTINEL).toBeUndefined();
	expect(environment.BUN_OPTIONS).toBeUndefined();
	expect(environment.HOME).not.toBe(root);
	expect(environment.XDG_CONFIG_HOME).toBe(join(environment.HOME, "config"));
	expect(environment.TMPDIR).toBe(environment.HOME);
	expect(existsSync(environment.HOME)).toBe(false);
});


// Five RX1 rounds have separate producer bounds; retain the existing 120s for install,
// fast proof and the other stages so the real claim-selftest oracle remains reachable.
test("native full-test retains a real named failing case without counting later stages as skips", async () => {
	const { home, installedBinary } = await installCandidate("named-failure-home");
	const identity = resolveOmpIdentity(process.env);
	const faultBin = join(output, "archived-source", "tests", "fixtures", "full-test-claim-failure");
	const failed = Bun.spawnSync([installedBinary, "test", "--full", "--json"], {
		cwd: home, env: { ...process.env, ...nativeCacheEnv, HOME: home, TMPDIR: output,
			XDG_STATE_HOME: join(home, "xdg-state"), XDG_CACHE_HOME: join(home, "xdg-cache"),
			OMP_KIT_CASE_CWD: caseCwd, OMP_KIT_TEST_WORK_ROOT: output,
			PATH: [faultBin, join(home, ".local", "opt", "omp-kit", "bin"), process.env.PATH ?? ""].join(delimiter),
			OMP: identity.launcher, OMP_BIN: identity.launcher, OMP_PATH: identity.launcher, OMP_SRC: identity.source,
			// RELFLAKE1 ladder isolation: this fixture plants a claim-selftest failure and asserts on
			// it and on later stages; the load-sensitive earlier gates are not under test, so the
			// ladder starts at claim-selftest and the runner reports them NOT_RUN with reason named.
			OMP_KIT_LADDER_FROM: "claim-selftest" },
		stdout: "pipe", stderr: "pipe",
	});
	expect(failed.exitCode, failed.stdout.toString() + failed.stderr.toString()).toBe(1);
	const report = JSON.parse(failed.stdout.toString()).data.test;
	expect(report.status).toBe("FAIL");
	expect(report.stages["claim-selftest"], JSON.stringify({
		failures: report.failures, cause: report.cause, stages: report.stages,
		fast_status: report.fast.status, fast_failures: report.fast.failures, producer: report.producer,
	})).toMatchObject({ status: "FAIL", producer_rc: 1 });
	expect(report.stages["cli-crosscheck"].status).toBe("NOT_RUN");
	const reference = report.producer.result_ref;
	expect(reference).toMatchObject({
		source_revision: sourceRevision, producer_exit: 1, runner_exit: 1,
		execution_capture_complete: true, missing_fields: [],
		counts: { protocol: "OMP_KIT_CASES", unit: "TEST_CASE_EXECUTION", fail: 1, skip: 0 },
		failing_names: ["claim-selftest: unmatched-pattern"],
		retention: { status: "UNRETAINED", durable: false },
	});
	for (const name of ["stdout", "stderr"] as const) {
		const stream = reference[name];
		const stored = readFileSync(stream.path);
		expect(stored.byteLength).toBe(stream.bytes);
		expect(createHash("sha256").update(stored).digest("hex")).toBe(stream.sha256);
		expect(stream.identity_matches).toBe(true);
		expect(stream.capture_complete).toBe(true);
	}
	expect(readFileSync(reference.stdout.path, "utf8")).toContain("SELFTEST_FAIL: planted unmatched enforce=yes row was accepted");
}, fixtureDeadlineS(120 + (GATE_DEADLINE_MS * TIMING_SAMPLE_COUNT) / 1_000) * 1_000);

// RELFLAKE1 ladder isolation, unit level (runs anywhere: pure classifier, no ladder fifos).
// Starting at claim-selftest reports earlier stages NOT_RUN with the reason named, keeps a real
// claim FAIL with producer_rc 1, and leaves later stages NOT_RUN; the same output without the
// start stage is an order failure, so the isolation is what admits it.
test("ladder isolation: starting at claim-selftest keeps a real claim FAIL and NOT_RUN neighbors", () => {
	const stdout = "OMP_KIT_STAGE_START name=claim-selftest\ncheckers output\n\nRED   claim-selftest producer_rc=1 duration_ms=10\n";
	const classified = classifyLadder({ code: 1, stdout, stderr: "" }, [], { stdout, stderr: "" }, "claim-selftest");
	expect(classified.stages["manifest"]).toMatchObject({ status: "NOT_RUN", producer_rc: null });
	expect(classified.stages["regex-budget"]).toMatchObject({ status: "NOT_RUN", producer_rc: null });
	expect(String(classified.stages["manifest"].reason)).toContain("OMP_KIT_LADDER_FROM");
	expect(classified.stages["claim-selftest"]).toMatchObject({ status: "FAIL", producer_rc: 1 });
	expect(classified.stages["cli-crosscheck"].status).toBe("NOT_RUN");
	expect(fullTestVerdict({ passed: false, blocked: false, cause: null, failures: classified.failures, stages: classified.stages }))
		.toEqual({ status: "FAIL", exitCode: 1 });
	const unisolated = classifyLadder({ code: 1, stdout, stderr: "" }, []);
	expect(unisolated.failures).toContain("Ladder stage order, identity, or producer rc mismatch");
});

// RELFLAKE1 rework: isolation can never PASS. An all-green run with a skipped prefix
// fails in the classifier (the shell exits 2 at its tail in the same case), and a named
// stage that never stepped fails too. Runs anywhere: pure classifier, no ladder fifos.
test("ladder isolation: an all-green run with a skipped prefix cannot PASS", () => {
	const later = ["claim-selftest", "cli-crosscheck", "metamorphic-ratchet", "readiness-selftest", "shipped-config-selftest", "e2e-live"]
		.map(name => `OMP_KIT_STAGE_START name=${name}\n${name} ok\n\nGREEN ${name} producer_rc=0 duration_ms=10\n`).join("")
		+ "OMP_KIT_STAGE_START name=e2e-plant\ne2e-plant ok\nplant RED as required: baseline kit-close-needs-evidence fires on the streamed prefix of an evidenced close\n\nGREEN e2e-plant producer_rc=0 duration_ms=10\n"
		// A buggy producer that still prints the green line must not pass either.
		+ "LADDER: GREEN\n";
	const classified = classifyLadder({ code: 0, stdout: later, stderr: "" }, [], { stdout: later, stderr: "" }, "claim-selftest");
	expect(classified.failures).toEqual(["Ladder started at claim-selftest (OMP_KIT_LADDER_FROM) with skipped stages; isolated runs cannot PASS"]);
	expect(fullTestVerdict({ passed: false, blocked: false, cause: null, failures: classified.failures, stages: classified.stages }))
		.toEqual({ status: "FAIL", exitCode: 1 });
	const unisolated = classifyLadder({ code: 0, stdout: later, stderr: "" }, []);
	expect(unisolated.failures).toContain("Ladder stage order, identity, or producer rc mismatch");
});

// The shell never reaches a named stage it never calls (e.g. a packaged ladder whose
// flywheel-invariants map is absent): no stage output, producer code 2. The classifier
// must fail that run for the named stage, not serve it as anything else.
test("ladder isolation: a named stage that never stepped fails the run", () => {
	const classified = classifyLadder({ code: 2, stdout: "", stderr: "" }, [], { stdout: "", stderr: "" }, "flywheel-invariants");
	expect(classified.failures).toEqual(expect.arrayContaining(
		["Ladder started at flywheel-invariants (OMP_KIT_LADDER_FROM) but that stage never ran; isolated runs cannot PASS"]));
	expect(fullTestVerdict({ passed: false, blocked: false, cause: null, failures: classified.failures, stages: classified.stages }).status).toBe("FAIL");
});

// Unknown start stages are rejected before any stage runs (argv and env forms).
test("ladder isolation: an unknown start stage exits 2 without running", async () => {
	const ladder = fileURLToPath(new URL("../../scripts/ladder.sh", import.meta.url));
	const argv = await runBounded(["/bin/sh", ladder, "--from", "not-a-stage"], { deadline_s: fixtureDeadlineS(60), max_output_bytes: 4096 });
	expect(argv.rc).toBe(2);
	expect(new TextDecoder().decode(argv.stderr)).toContain("unknown start stage");
	expect(new TextDecoder().decode(argv.stdout)).not.toContain("OMP_KIT_STAGE_START");
	const env = Object.fromEntries(Object.entries({ ...process.env, OMP_KIT_LADDER_FROM: "not-a-stage" })
		.filter((entry): entry is [string, string] => entry[1] !== undefined));
	const viaEnv = await runBounded(["/bin/sh", ladder], { env, deadline_s: fixtureDeadlineS(60), max_output_bytes: 4096 });
	expect(viaEnv.rc).toBe(2);
	expect(new TextDecoder().decode(viaEnv.stderr)).toContain("unknown start stage");
	expect(new TextDecoder().decode(viaEnv.stdout)).not.toContain("OMP_KIT_STAGE_START");
});

test("installed integrations refuse a planted missing tests/live/integrations.json and name the matrix", async () => {
	const { home, installedRoot, installedBinary } = await installCandidate("missing-matrix-home");
	const matrixPath = join(installedRoot, "tests/live/integrations.json");
	rmSync(matrixPath);
	const missing = Bun.spawnSync([installedBinary, "test", "--integrations", "--profile", "claude", "--json"], {
		cwd: home, env: { ...process.env, HOME: home, TMPDIR: output, TMP: output, TEMP: output,
			OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "" },
		stdout: "pipe", stderr: "pipe",
	});
	expect(missing.exitCode, `${missing.stdout.toString()}\n${missing.stderr.toString()}`).toBe(3);
	const failure = JSON.parse(missing.stdout.toString()) as { errors?: Array<{ code: string; message: string }> };
	expect(failure.errors?.[0]?.code).toBe("INTEGRATIONS_UNAVAILABLE");
	expect(failure.errors?.[0]?.message).toContain(matrixPath);
}, fixtureDeadlineS(120) * 1_000);

test("installed integrations run packaged mock-model fire and quiet turns through real OMP", async () => {
	const { home, installedRoot, installedBinary } = await installCandidate("embedded-mock-home");
	const agentDir = join(home, ".omp", "profiles", "claude", "agent");
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "config.yml"), `extensions:\n  - ${join(installedRoot, "extensions", "kit-guard-optin.ts")}\n`);
	const installed = Bun.spawnSync([installedBinary, "test", "--integrations", "--profile", "claude", "--json"], {
		cwd: home, env: { ...process.env, ...nativeCacheEnv, HOME: home, TMPDIR: output, TMP: output, TEMP: output },
		stdout: "pipe", stderr: "pipe",
	});
	expect(installed.exitCode, `${installed.stdout.toString()}\n${installed.stderr.toString()}`).toBe(0);
	const report = JSON.parse(installed.stdout.toString()) as { data?: { integrations?: {
		matrix?: Array<{ profile: string; integration: string; verdict: string; quiet?: { outcome: string } }>
	} } };
	const guard = report.data?.integrations?.matrix?.find(row => row.profile === "claude" && row.integration === "kit-guard");
	expect(guard?.verdict).toBe("WIRED");
	expect(guard?.quiet?.outcome).toBe("ALLOWED");
}, fixtureDeadlineS(300) * 1_000);

test("installed candidate fast proof and planted rule drift fail the full check without live execution or mutation", async () => {
	// The fast proof needs a pristine candidate and the full check a drifted one; two installs of
	// the same archive let the two independent runs proceed concurrently.
	const { home, installedRoot, installedBinary } = candidate("operator-home");
	const drifted = candidate("drift-home");
	appendFileSync(join(drifted.installedRoot, "rules", "kit-close-needs-evidence.md"), "\n# planted post-package rule drift\n");
	const [fast, red] = await Promise.all([
		run([installedBinary, "test", "--json"], { cwd: output, env: candidateEnv(home, { OMP_KIT_CASE_CWD: caseCwd }) }),
		run([drifted.installedBinary, "test", "--full", "--json"], { cwd: output, env: candidateEnv(drifted.home, { OMP_KIT_CASE_CWD: caseCwd }) }),
	]);
	const fastReport = JSON.parse(fast.stdout).data.test;
	expect(fast.exitCode, JSON.stringify({
		blocker: fastReport.blocker, failures: fastReport.failures, status: fastReport.status, stderr: fast.stderr,
	})).toBe(0);
	const corpus = countCaseRows(readFileSync(join(installedRoot, "cases", "cases.tsv"), "utf8"));
	const ruleCount = readdirSync(join(installedRoot, "rules")).filter((name) => name.endsWith(".md")).length;
	expect(ruleCount).toBeGreaterThan(0);
	expect(fastReport.proofs).toMatchObject({
		G1_registration: { status: "PASS", observed_rules: ruleCount },
		G2_payload: { status: "PASS", expected_cases: corpus.cases, observed_cases: corpus.cases },
		G3_quiet_prefix: { status: "PASS", expected_cases: corpus.cases, expected_quiet_cases: corpus.quietCases,
			observed_cases: corpus.cases, observed_quiet_cases: corpus.quietCases, quiet_prefix_fires: 0 },
		G4_live: { status: "NOT_RUN" },
	});
	expect(red.exitCode, red.stdout + red.stderr).toBe(1);
	const report = JSON.parse(red.stdout).data.test;
	expect(report.status).toBe("FAIL");
	expect(report.proofs.G4_live.status).toBe("NOT_RUN");
	expect(report.snapshots.release).toEqual({ unchanged: true, complete: true });
	expect(report.snapshots.home.unchanged).toBe(true);
	expect(report.snapshots.home.complete).toBe(true);
}, fixtureDeadlineS(120) * 1_000);

test("oversized operator files bound the watched snapshot only where the kit could write", async () => {
	// Two drifted candidates: one holds only the unwatched oversized file, the other holds it
	// plus an oversized watched file, so both bounded snapshots are observed concurrently.
	// The concurrent children each have a 120-second deadline, not a five-second product claim.
	const homes = [candidate("bounded-home"), candidate("bounded-watched-home")];
	for (const { home, installedRoot } of homes) {
		appendFileSync(join(installedRoot, "rules", "kit-close-needs-evidence.md"), "\n# planted post-package rule drift\n");
		const unwatched = join(home, "large-private-file");
		writeFileSync(unwatched, "");
		truncateSync(unwatched, 600 * 1024 * 1024);
	}
	const watchedHome = homes[1]!.home;
	mkdirSync(join(watchedHome, ".agents", "rules"), { recursive: true });
	const watched = join(watchedHome, ".agents", "rules", "oversized.md");
	writeFileSync(watched, "");
	truncateSync(watched, 512 * 1024 * 1024 + 1);
	const [ignored, bounded] = await Promise.all(homes.map(({ home, installedBinary }) =>
		run([installedBinary, "test", "--full", "--json"], { cwd: output, env: candidateEnv(home) })));
	expect(ignored!.exitCode, ignored!.stdout + ignored!.stderr).toBe(1);
	expect(JSON.parse(ignored!.stdout).data.test.snapshots.home).toMatchObject({ unchanged: true, complete: true, incomplete_paths: [] });
	expect(bounded!.exitCode, bounded!.stdout + bounded!.stderr).toBe(1);
	expect(JSON.parse(bounded!.stdout).data.test.snapshots.home).toMatchObject({ unchanged: true, complete: false, incomplete_paths: ["~/.agents/rules"] });
}, fixtureDeadlineS(130) * 1_000);

// The independent Darwin reference supplies a real, already-owned ovnfs root.
// Ordinary package tests do not need a mount, and cannot award this qualification.
const snapshotNfs = process.env.NFSRELEASESNAP1_OVNFS_SCRATCH;
test.skipIf(snapshotNfs === undefined)("NFSRELEASESNAP1: same-archive native APFS and ovnfs postcheck decisions", async () => {
	expect(process.platform).toBe("darwin");
	const nfs = lstatSync(snapshotNfs!);
	expect(nfs.isDirectory()).toBe(true);
	expect(nfs.dev).not.toBe(lstatSync(output).dev);
	const archive = join(output, asset.filename);
	expect(createHash("sha256").update(readFileSync(archive)).digest("hex")).toBe(asset.sha256);
	const nativeRoot = ownedTmp("p21-snapshot-ovnfs", { root: snapshotNfs });
	try {
		for (const [volume, parent] of [["apfs", output], ["ovnfs", nativeRoot.path]] as const) {
			const home = join(parent, "reference-home"), window = join(parent, "snapshot-window");
			mkdirSync(home, { mode: 0o700 });
			mkdirSync(window, { mode: 0o700 });
			const prefix = join(home, ".local", "opt", "omp-kit");
			const installed = await run(["sh", join(repo, "installer", "install.sh"), "--version", "1.2.3",
				"--index", indexPath, "--offline", archive, "--prefix", prefix],
			{ cwd: output, env: candidateEnv(home, { PATH: authorityPath }) });
			expect(installed.exitCode, installed.stdout + installed.stderr).toBe(0);

			const binary = join(prefix, "bin", "omp-kit");
			const env = { ...candidateEnv(home), OMP_KIT_POSTCHECK_WINDOW_DIR: undefined };
			const selectedVersion = () => JSON.parse(readFileSync(join(resolveOmpIdentity(env).packageRoot, "package.json"), "utf8")).version;
			const version = selectedVersion();
			// No observer lstat/readdir of the installed release on the clean arm.
			const clean = await run([binary, "test", "--full", "--json"], { cwd: output, env });
			expect(clean.exitCode, clean.stdout + clean.stderr).toBe(0);
			const report: FullTestReport = JSON.parse(clean.stdout).data.test;
			expect(report.snapshots.release).toEqual({ complete: true, unchanged: true });
			expect(judgeKitPostcheck(report, { identityKnown: report.omp_version === version, changed: selectedVersion() !== version }).status).toBe("PASS");

			const drift = run([binary, "test", "--full", "--json"], { cwd: output,
				env: { ...env, OMP_KIT_POSTCHECK_WINDOW_DIR: window } });
			let rejected: Awaited<typeof drift>;
			try {
				const marker = join(window, "postcheck-before"), deadline = performance.now() + fixtureDeadlineS(30) * 1_000;
				// The real child process publishes this marker after its first snapshot.
				while (!existsSync(marker) && performance.now() < deadline) await Bun.sleep(10);
				expect(existsSync(marker)).toBe(true);
				appendFileSync(join(prefix, "releases", "1.2.3", "rules", "kit-close-needs-evidence.md"), "\n# release snapshot drift control\n");
			} finally {
				writeFileSync(join(window, "postcheck-go"), "go\n");
				rejected = await drift;
			}
			expect(rejected.exitCode, rejected.stdout + rejected.stderr).toBe(1);
			const red: FullTestReport = JSON.parse(rejected.stdout).data.test;
			expect(red.proofs.G4_live.status).toBe("NOT_RUN");
			expect(red.snapshots.release).toEqual({ complete: true, unchanged: false });
			expect(judgeKitPostcheck(red, { identityKnown: red.omp_version === version, changed: selectedVersion() !== version }).status).toBe("FAIL");
			console.info(JSON.stringify({ volume, archive_sha256: asset.sha256, source_revision: sourceRevision, clean: report.snapshots.release, drift: red.snapshots.release }));
			// A separate install observes allocation at the real promotion syscall.
			// It cannot warm or otherwise perturb the no-read packaged control above.
			const observationHome = join(parent, "observed-home");
			mkdirSync(observationHome, { mode: 0o700 });
			const observationPrefix = join(observationHome, ".local", "opt", "omp-kit");
			const observed = await run(["python3", "-c", `
import json, os, runpy, sys
sys.argv = sys.argv[1:]
target = os.path.join(sys.argv[-2], "releases", sys.argv[3])
rename = os.rename
def attrs(path):
    s = os.lstat(path)
    return dict(size=s.st_size, mode=s.st_mode, mtime=s.st_mtime_ns, dev=s.st_dev, ino=s.st_ino)
def observe(src, dst, *args, **kwargs):
    if os.fspath(dst) != target:
        return rename(src, dst, *args, **kwargs)
    before = attrs(src)
    result = rename(src, dst, *args, **kwargs)
    print("NFSRELEASESNAP1_OBSERVATION " + json.dumps([before, attrs(dst)]), file=sys.stderr)
    return result
os.rename = observe
runpy.run_path(sys.argv[0], run_name="__main__")
`, join(repo, "installer", "install.py"), "install", indexPath, "1.2.3", key, archive, observationPrefix, "0"],
			{ cwd: output, env: candidateEnv(observationHome, { PATH: authorityPath, PYTHONDONTWRITEBYTECODE: "1" }) });
			expect(observed.exitCode, observed.stdout + observed.stderr).toBe(0);
			const tag = "NFSRELEASESNAP1_OBSERVATION ";
			const rows = observed.stderr.split("\n").filter(line => line.startsWith(tag));
			expect(rows).toHaveLength(1);
			const [{ size: beforeSize, ...before }, { size: afterSize, ...after }] = JSON.parse(rows[0]!.slice(tag.length));
			expect(after).toEqual(before);
			if (volume === "apfs") expect(afterSize).toBe(beforeSize);
			else expect(afterSize).not.toBe(beforeSize);
			console.info(JSON.stringify({ volume, archive_sha256: asset.sha256, beforeSize, afterSize }));
		}
	} finally { nativeRoot.cleanup(); }
}, fixtureDeadlineS(550) * 1_000);

test("release SBOM is SPDX 2.3 and names the exact archive, runtime, binary, and every manifest file", () => {
	const sbomPath = join(output, `${asset.filename}.sbom.spdx.json`);
	expect(existsSync(sbomPath)).toBe(true);
	const sbom = JSON.parse(readFileSync(sbomPath, "utf8")) as { spdxVersion: string; packages: { SPDXID: string; versionInfo?: string; checksums?: { algorithm: string; checksumValue: string }[] }[];
		files: { fileName: string; checksums: { algorithm: string; checksumValue: string }[] }[] };
	expect(sbom.spdxVersion).toBe("SPDX-2.3");
	const shaOf = (pkg: { checksums?: { algorithm: string; checksumValue: string }[] }): string =>
		pkg.checksums?.find(sum => sum.algorithm === "SHA256")?.checksumValue ?? "";
	const byId = Object.fromEntries(sbom.packages.map(pkg => [pkg.SPDXID, pkg]));
	expect(shaOf(byId["SPDXRef-Archive"])).toBe(asset.sha256);
	expect(typeof byId["SPDXRef-Runtime-Bun"].versionInfo).toBe("string");
	expect(byId["SPDXRef-Runtime-Bun"].versionInfo!.length).toBeGreaterThan(0);
	const manifestRaw = Bun.spawnSync(["tar", "-xOf", join(output, asset.filename), "release-manifest.json"],
		{ cwd: output, stdout: "pipe", stderr: "pipe" });
	expect(manifestRaw.exitCode).toBe(0);
	const manifest = JSON.parse(manifestRaw.stdout.toString()) as { files: { path: string; sha256: string }[] };
	expect(shaOf(byId["SPDXRef-Binary"])).toBe(manifest.files.find(file => file.path === "bin/omp-kit")?.sha256);
	expect(sbom.files).toHaveLength(manifest.files.length);
	for (const file of manifest.files) {
		const listed = sbom.files.find(entry => entry.fileName === file.path);
		expect(listed, `SBOM omits bundled file ${file.path}`).toBeDefined();
		expect(shaOf(listed!)).toBe(file.sha256);
	}
	const verify = Bun.spawnSync(["sh", join(repo, "scripts", "verify-release.sh"), "--sbom", sbomPath, "--archive", join(output, asset.filename)],
		{ cwd: repo, stdout: "pipe", stderr: "pipe" });
	expect(verify.exitCode, verify.stdout.toString() + verify.stderr.toString()).toBe(0);
	expect(verify.stdout.toString()).toContain("VERIFY=ok");
	const planted = JSON.parse(JSON.stringify(sbom));
	planted.packages.find((pkg: { SPDXID: string }) => pkg.SPDXID === "SPDXRef-Archive").checksums[0].checksumValue = "0".repeat(64);
	const plantedPath = join(output, "planted-tampered.spdx.json");
	writeFileSync(plantedPath, `${JSON.stringify(planted)}\n`);
	const refused = Bun.spawnSync(["sh", join(repo, "scripts", "verify-release.sh"), "--sbom", plantedPath, "--archive", join(output, asset.filename)],
		{ cwd: repo, stdout: "pipe", stderr: "pipe" });
	expect(refused.exitCode).toBe(1);
	expect(refused.stderr.toString()).toContain("SBOM_ARCHIVE_MISMATCH");
}, fixtureDeadlineS(60) * 1_000);

test("detached signatures verify on a fresh copy; planted tampering, wrong keys, and missing sigs fail", () => {
	const archived = join(output, "archived-source");
	const signed = join(output, "signed-release");
	const stranger = join(output, "stranger-release");
	const fresh = join(output, "fresh-release");
	for (const directory of [signed, stranger, fresh]) mkdirSync(directory, { recursive: true });
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	const { publicKey: wrongPublic } = generateKeyPairSync("ed25519");
	const keyPath = join(signed, "release.key");
	const pubPath = join(signed, "release.pub");
	const wrongPubPath = join(signed, "stranger.pub");
	writeFileSync(keyPath, privateKey.export({ format: "pem", type: "pkcs8" }));
	writeFileSync(pubPath, publicKey.export({ format: "pem", type: "spki" }));
	writeFileSync(wrongPubPath, wrongPublic.export({ format: "pem", type: "spki" }));
	const built = Bun.spawnSync(["sh", join(archived, "scripts", "package-release.sh"), "--version", "9.9.9", "--platform", key, "--out", signed, "--sign-key", keyPath], {
		cwd: output, env: { ...process.env, TMPDIR: output }, stdout: "pipe", stderr: "pipe",
	});
	expect(built.exitCode, built.stdout.toString() + built.stderr.toString()).toBe(0);
	const receipt = JSON.parse(built.stdout.toString()) as ReleaseAsset;
	const sbomName = `${receipt.filename}.sbom.spdx.json`;
	const archiveSig = `${receipt.filename}.sig`;
	const sbomSig = `${sbomName}.sig`;
	for (const name of [receipt.filename, sbomName, archiveSig, sbomSig]) {
		expect(existsSync(join(signed, name)), `missing sidecar ${name}`).toBe(true);
	}
	for (const name of [receipt.filename, sbomName, archiveSig, sbomSig, "release.pub"]) {
		const copied = Bun.spawnSync(["cp", join(signed, name), fresh], { stdout: "pipe", stderr: "pipe" });
		expect(copied.exitCode).toBe(0);
	}
	for (const [kind, name, signame] of [["archive", receipt.filename, archiveSig], ["sbom", sbomName, sbomSig]] as const) {
		const ok = Bun.spawnSync(["sh", join(repo, "scripts", "verify-release.sh"), "--pubkey", join(fresh, "release.pub"),
			"--file", join(fresh, name), "--sig", join(fresh, signame)], { cwd: repo, stdout: "pipe", stderr: "pipe" });
		expect(ok.exitCode, `${kind}: ` + ok.stdout.toString() + ok.stderr.toString()).toBe(0);
		expect(ok.stdout.toString()).toContain("VERIFY=ok");
	}
	const tampered = join(stranger, receipt.filename);
	Bun.spawnSync(["cp", join(fresh, receipt.filename), tampered], { stdout: "pipe", stderr: "pipe" });
	const bytes = readFileSync(tampered);
	bytes[bytes.length - 1030] ^= 1;
	writeFileSync(tampered, bytes);
	Bun.spawnSync(["cp", join(fresh, archiveSig), stranger], { stdout: "pipe", stderr: "pipe" });
	const dirty = Bun.spawnSync(["sh", join(repo, "scripts", "verify-release.sh"), "--pubkey", join(fresh, "release.pub"),
		"--file", tampered, "--sig", join(stranger, archiveSig)], { cwd: repo, stdout: "pipe", stderr: "pipe" });
	expect(dirty.exitCode).toBe(1);
	expect(dirty.stderr.toString()).toContain("SIGNATURE_MISMATCH");
	const wrongKey = Bun.spawnSync(["sh", join(repo, "scripts", "verify-release.sh"), "--pubkey", wrongPubPath,
		"--file", join(fresh, receipt.filename), "--sig", join(fresh, archiveSig)], { cwd: repo, stdout: "pipe", stderr: "pipe" });
	expect(wrongKey.exitCode).toBe(1);
	expect(wrongKey.stderr.toString()).toContain("SIGNATURE_MISMATCH");
	const missing = Bun.spawnSync(["sh", join(repo, "scripts", "verify-release.sh"), "--pubkey", join(fresh, "release.pub"),
		"--file", join(fresh, receipt.filename), "--sig", join(fresh, "no-such.sig")], { cwd: repo, stdout: "pipe", stderr: "pipe" });
	expect(missing.exitCode).toBe(1);
	expect(missing.stderr.toString()).toContain("SIG_NOT_FOUND");
}, fixtureDeadlineS(120) * 1_000);

test("GUARDLOAD1: bundled kit-flywheel-guard carries no ../src/ escape and loads with no src/ present", async () => {
	const bundled = await Bun.build({ entrypoints: [join(repo, "extensions", "kit-flywheel-guard.ts")],
		target: "bun", format: "esm", minify: false });
	expect(bundled.success).toBe(true);
	expect(bundled.outputs.length).toBe(1);
	const text = await bundled.outputs[0]!.text();
	expect(text).not.toContain("../src/");
	expect(text).toContain("export");
	const root = ownedTmp("gate-shipped", { root: output }).path;
	mkdirSync(join(root, "extensions"), { recursive: true });
	writeFileSync(join(root, "extensions", "kit-flywheel-guard.ts"), text);
	expect(checkPackagedExtensionLoads(root)).toEqual([]);
});

test("GUARDLOAD1: extension load gate fails a ../src/ escape naming file and module, passes a bundled tree", () => {
	const broken = ownedTmp("gate-broken", { root: output }).path;
	const fixed = ownedTmp("gate-fixed", { root: output }).path;
	for (const root of [broken, fixed]) mkdirSync(join(root, "extensions"), { recursive: true });
	writeFileSync(join(broken, "extensions", "kit-flywheel-guard.ts"),
		'import { ccSpool } from "../src/cc-spool.ts";\nexport const guard = ccSpool;\n');
	writeFileSync(join(broken, "extensions", "kit-flywheel-guard.test.ts"),
		'import { expect, test } from "bun:test";\ntest("skip", () => { expect(1).toBe(1); });\n');
	writeFileSync(join(fixed, "extensions", "kit-flywheel-guard.ts"),
		'export function ccSpool(): null { return null; }\nexport const guard = ccSpool;\n');
	const brokenFailures = checkPackagedExtensionLoads(broken);
	expect(brokenFailures.map(failure => failure.file)).toEqual(["extensions/kit-flywheel-guard.ts"]);
	expect(brokenFailures[0]?.error ?? "").toContain("../src/cc-spool.ts");
	expect(checkPackagedExtensionLoads(fixed)).toEqual([]);
});

test("SHIPSCRIPTS1: actual archive retains script dependency validation without a prose scanner requirement", async () => {
	const stage = ownedTmp("shipped-script-consumers", { root: output }).path;
	const extracted = await runBounded(["tar", "-xf", join(output, asset.filename), "-C", stage],
		{ cwd: output, deadline_s: 30 });
	expect(extracted.rc, new TextDecoder().decode(extracted.stderr)).toBe(0);
	console.log(new Date().toISOString(), "SHIPSCRIPTS1 actual archive dependency validation");
	expect(await checkPackagedScriptDependencies(stage)).toEqual([]);
	// [a] the gap scanner ships in the archive beside the findings library it sources.
	expect(existsSync(join(stage, "scripts/check-gap-mention.sh"))).toBe(true);
	expect(existsSync(join(stage, "scripts/kitlib-findings.sh"))).toBe(true);

	// [b] planted negative: a shipped extension referencing the scanner refuses
	// when the scanner is dropped from the archive, naming the missing script.
	const scannerPath = join(stage, "scripts/check-gap-mention.sh");
	const scannerBytes = readFileSync(scannerPath);
	writeFileSync(join(stage, "extensions/fixture-scanner-reference.ts"),
		'export const scanner = new URL("../scripts/check-gap-mention.sh", import.meta.url);\n');
	rmSync(scannerPath);
	expect(await checkPackagedScriptDependencies(stage)).toEqual([{
		file: "extensions/fixture-scanner-reference.ts",
		error: "MISSING_SCRIPT_DEPENDENCY scripts/check-gap-mention.sh",
	}]);
	writeFileSync(scannerPath, scannerBytes);
	rmSync(join(stage, "extensions/fixture-scanner-reference.ts"));
	expect(await checkPackagedScriptDependencies(stage)).toEqual([]);

	// An additional extension proves the check derives references, rather than
	// special-casing the flywheel's scanner name.
	writeFileSync(join(stage, "extensions/fixture-script-reference.ts"),
		'export const helper = new URL("../scripts/fixture-helper.sh", import.meta.url);\n');
	const missingOther = await checkPackagedScriptDependencies(stage);
	expect(missingOther).toEqual([{
		file: "extensions/fixture-script-reference.ts",
		error: "MISSING_SCRIPT_DEPENDENCY scripts/fixture-helper.sh",
	}]);
	writeFileSync(join(stage, "scripts/fixture-helper.sh"), "#!/bin/sh\nexit 0\n");
	expect(await checkPackagedScriptDependencies(stage)).toEqual([]);
}, fixtureDeadlineS(30) * 1_000);

test("native archive's br admission reaches its creation, review and claim guard entrypoints", async () => {
	const decoder = new TextDecoder();
	const staged = join(output, "native-gate-archive");
	const home = join(output, "native-gate-home");
	const bindir = join(home, ".local", "share", "omp-kit", "agent-bin");
	mkdirSync(staged, { recursive: true });
	mkdirSync(bindir, { recursive: true });
	const unpacked = await runBounded(["tar", "-xf", join(output, asset.filename), "-C", staged],
		{ cwd: output, deadline_s: 10 });
	expect(unpacked.rc, decoder.decode(unpacked.stderr)).toBe(0);
	symlinkSync(join(staged, "scripts/br-shim.sh"), join(bindir, "br"));
	const env = Object.fromEntries(Object.entries({
		...process.env, HOME: home, AGENT_NAME: "ArchiveGateProbe",
		PATH: [bindir, stubFirstPath].join(delimiter), TMPDIR: output,
		XDG_DATA_HOME: join(home, ".local", "share"),
		XDG_STATE_HOME: join(home, ".local", "state"),
	}).filter((entry): entry is [string, string] => entry[1] !== undefined));
	const native = await runBounded([join(staged, "bin/omp-kit"), "doctor", "--scope", "gates", "--json"],
		{ cwd: staged, deadline_s: 30, env });
	expect(native.rc, decoder.decode(native.stderr)).toBe(0);
	const body = JSON.parse(decoder.decode(native.stdout)) as {
		data: { findings: { component: string; status: string; evidence?: Record<string, unknown> }[] };
	};
	const gates = body.data.findings.find(row => row.component === "gates");
	expect(gates?.status).toBe("OK");
	expect(gates?.evidence).toMatchObject({
		live_tracker_mutated: false,
		mutation_count: 1,
		probes: {
			in_review: { rc: 4, refused: true },
			claim: { rc: 4, refused: true },
			create: { rc: 4, refused: true },
			control: { rc: 0, admitted: true },
		},
	});
}, fixtureDeadlineS(45) * 1_000);

// The installed binary shells out to scripts/site/<name>.mjs; 0.2.216 omitted new/visuals/review/score from
// PACKAGE_FILES, so every site verb but catalog failed from the installed release with
// "Cannot find module .../scripts/site/visuals.mjs". This fails on that package list and passes on the fixed one.
test("every scripts/site module the site command runs is in the release package", () => {
	const cli = readFileSync(new URL("../../src/site.ts", import.meta.url), "utf8");
	const referenced = new Set([...cli.matchAll(/join\(siteDir\(\),\s*"([a-z0-9-]+\.mjs)"/g)].map((m) => `scripts/site/${m[1]}`));
	const render = readFileSync(new URL("../../scripts/site/render.mjs", import.meta.url), "utf8");
	for (const m of render.matchAll(/from\s+'\.\/([a-z0-9-]+\.mjs)'/g)) referenced.add(`scripts/site/${m[1]}`);
	// visuals.mjs renders canvas_scene items through ./scenes/render.mjs, which imports the scene modules and
	// reads client.iife.js at render time. 0.2.218 shipped visuals.mjs without the scenes directory, so
	// `site visual render scene_*` and `site selftest` failed from the installed binary.
	const visuals = readFileSync(new URL("../../scripts/site/visuals.mjs", import.meta.url), "utf8");
	for (const m of visuals.matchAll(/from\s+'\.\/scenes\/([a-z0-9.-]+\.m?js)'/g)) referenced.add(`scripts/site/scenes/${m[1]}`);
	const sceneRender = readFileSync(new URL("../../scripts/site/scenes/render.mjs", import.meta.url), "utf8");
	for (const m of sceneRender.matchAll(/from\s+'\.\/([a-z0-9-]+\.mjs)'/g)) referenced.add(`scripts/site/scenes/${m[1]}`);
	for (const m of sceneRender.matchAll(/readFileSync\(join\(HERE,\s*'([a-z0-9.-]+\.js)'/g)) referenced.add(`scripts/site/scenes/${m[1]}`);
	expect(referenced.size).toBeGreaterThanOrEqual(16);
	for (const file of referenced) expect({ file, packaged: PACKAGE_FILES.includes(file) }).toEqual({ file, packaged: true });
});

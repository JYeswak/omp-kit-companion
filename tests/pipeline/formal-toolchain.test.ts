import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "../cli/fixture-process.ts";

const ROOT = join(import.meta.dir, "../..");
const PACKAGE = join(ROOT, "formal/conveyor");
const CI = join(ROOT, ".github/workflows/ci.yml");
const LONG = join(ROOT, ".github/workflows/ci-long.yml");
const TEST_FILE = "tests/pipeline/formal-toolchain.test.ts";
const PIN = "leanprover/lean4:v4.37.1\n";
const ACTION = "leanprover/lean-action@841eaf6e2f0625d0822542fb7d8c2ebde453927c";
const FAMILY_TEST = "bun test tests/pipeline/formal-toolchain.test.ts -t '^conveyor proof_project '";
const parent = process.env.CONVEYOR_PARENT_MODULE;
const expectedSha = process.env.CONVEYOR_EXPECTED_SOURCE_SHA ?? "1".repeat(40);
const checkoutSha = process.env.CONVEYOR_TEST_SOURCE_SHA ?? "1".repeat(40);
const pkgFiles = ["Audit.lean", "lakefile.lean", "lean-toolchain", "lake-manifest.json"];
const decoder = new TextDecoder();

type Mapping = Record<string, unknown>;
function map(value: unknown, label: string): Mapping {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`WORKFLOW_SETUP: ${label} is not a mapping`);
	return value as Mapping;
}

async function text(path: string, limit = 128 * 1024): Promise<string> {
	const bytes = await Bun.file(path).slice(0, limit + 1).arrayBuffer();
	if (bytes.byteLength > limit) throw new Error(`FIXTURE_INPUT_TOO_LARGE: ${path}`);
	return decoder.decode(bytes);
}

async function workflow(path: string): Promise<Mapping> {
	return map(Bun.YAML.parse(await text(path)), path);
}

function steps(job: Mapping): Mapping[] {
	const list = job.steps;
	return Array.isArray(list) ? list.map((step) => map(step, "step")) : [];
}

async function inspectWorkflow(path: string, observedCheckoutSha: string, expectedSourceSha: string, long = false): Promise<string | null> {
	const jobs = map((await workflow(path)).jobs, "jobs");
	const resolver = map(jobs["resolve-omp-versions"], "resolve-omp-versions");
	if (path !== CI && !long) {
		const candidate = map((await workflow(CI)).jobs, "candidate jobs");
		expect(resolver).toEqual(map(candidate["resolve-omp-versions"], "candidate resolve-omp-versions"));
	}
	if (observedCheckoutSha !== expectedSourceSha)
		return `SOURCE_SHA_MISMATCH: checkout=${observedCheckoutSha} expected=${expectedSourceSha}`;
	const job = jobs[long ? "conveyor-lean-audit" : "conveyor-lean"];
	if (job === undefined) return `FORMAL_LANE_MISSING: ${TEST_FILE}`;
	const lane = map(job, "conveyor Lean job");
	const laneSteps = steps(lane);
	const step = (id: string) => laneSteps.find((entry) => entry.id === id);
	if (!long) {
		const matrix = map(map(lane.strategy, "strategy").matrix, "matrix");
		const rows = Array.isArray(matrix.include) ? matrix.include.map((row) => map(row, "matrix row")) : [];
		const bootstrap = rows.filter((row) => row.family === "bootstrap" || row.target === "Audit");
		if (bootstrap.length !== 1 || bootstrap[0].family !== "bootstrap" || bootstrap[0].target !== "Audit")
			return `BOOTSTRAP_ROW_MISSING: ${TEST_FILE}`;
		const aggregate = map(jobs["cli-contracts"], "cli-contracts");
		if (!Array.isArray(aggregate.needs) || !aggregate.needs.includes("conveyor-lean") ||
			!steps(aggregate).some((entry) => map(entry.env ?? {}, "aggregate environment").CONVEYOR_LEAN_RESULT === "${{ needs.conveyor-lean.result }}" &&
				String(entry.run).includes('"$CONVEYOR_LEAN_RESULT" != success'))) return `FORMAL_RESULT_NOT_REQUIRED: ${TEST_FILE}`;
	}
	if (lane["runs-on"] !== "ubuntu-24.04" || !step("user-namespace") || !step("source-pin"))
		return `FORMAL_ENVIRONMENT_MISSING: ${TEST_FILE}`;
	const paranoid = step("paranoid-check");
	const inputs = map(paranoid?.with ?? {}, "paranoid-check inputs");
	if (paranoid?.uses !== ACTION || inputs["lake-package-directory"] !== "formal/conveyor" ||
		inputs.build !== "true" || inputs["build-args"] !== "--wfail" ||
		inputs["lake-check"] !== "paranoid" || inputs["axiom-audit"] !== "true" || inputs["axiom-audit-root"] !== "Conveyor" ||
		inputs["axiom-audit-allow"] !== "propext,Classical.choice,Quot.sound") return `PARANOID_STEP_MISSING: ${TEST_FILE}`;
	for (const [id, command, reason] of [
		["project-build", "lake --wfail build", "BUILD_STEP_MISSING"],
		["project-audit", "lake exe conveyor-audit", "AUDIT_STEP_MISSING"],
	]) {
		const entry = step(id);
		if (entry?.run !== command || entry["working-directory"] !== "formal/conveyor") return `${reason}: ${TEST_FILE}`;
	}
	const family = step("family-test");
	const invocation = String(family?.run);
	const bind = map(family?.env ?? {}, "family-test environment");
	if (!(long ? invocation.includes(FAMILY_TEST) && invocation.includes("--reporter=junit") : invocation === FAMILY_TEST) ||
		bind.CONVEYOR_TEST_SOURCE_SHA !== "${{ steps.source-pin.outputs.sha }}" ||
		bind.CONVEYOR_EXPECTED_SOURCE_SHA !== (long ? "${{ needs.resolve-omp-versions.outputs.source }}" : "${{ inputs.source_sha || github.sha }}"))
		return `FORMAL_TEST_MISSING: ${TEST_FILE}`;
	return null;
}

const healthyWorkflow = () => inspectWorkflow(CI, checkoutSha, expectedSha);
const suite = (id: string, fn: () => Promise<void> | void) => {
	test(`conveyor proof_project ${id}`, fn, fixtureDeadlineS(75) * 1000);
};

async function withPackage(label: string, task: (dir: string) => Promise<void>): Promise<void> {
	const temporary = ownedTmp(label, { autoCleanup: false });
	try {
		for (const file of pkgFiles) copyFileSync(join(PACKAGE, file), join(temporary.path, file));
		await task(temporary.path);
	} finally {
		temporary.cleanup();
	}
}

async function pinnedLake(dir: string, ...args: string[]) {
	const path = join(dir, "lean-toolchain");
	const found = await Bun.file(path).exists() ? await text(path, 256) : "";
	if (found !== PIN) throw new Error(`LEAN_PIN_MISMATCH: expected=${PIN.trim()} found=${found.trim() || "missing"}`);
	return runFixtureAsync(["lake", ...args], { cwd: dir, floor_s: 35 });
}

function output(result: { stdout: Uint8Array; stderr: Uint8Array }): string {
	return decoder.decode(result.stdout) + decoder.decode(result.stderr);
}

async function buildAndAudit(dir: string, declaration = "module=Audit theorem=Conveyor.bootstrap_inhabited"): Promise<void> {
	const build = await pinnedLake(dir, "--wfail", "build");
	expect(build.rc, output(build)).toBe(0);
	const audit = await pinnedLake(dir, "exe", "conveyor-audit");
	expect(audit.rc, output(audit)).toBe(0);
	expect(output(audit)).toContain(`AUDIT_OK ${declaration}`);
}

const PROBE = "module=Proofs.BootstrapProbe theorem=Conveyor.bootstrapProbe";
async function axiomFixture(dir: string, dependencyProof: string, theoremProof: string, customAxiom = ""): Promise<void> {
	const inventory = "  ⟨`Audit, #[`Conveyor.bootstrap_inhabited]⟩";
	const audit = await text(join(dir, "Audit.lean"));
	expect(audit.split(inventory)).toHaveLength(2);
	writeFileSync(join(dir, "Audit.lean"), audit.replace(inventory,
		`${inventory},\n  ⟨\`Proofs.BootstrapProbe, #[\`Conveyor.bootstrapProbe]⟩`));
	mkdirSync(join(dir, "Spec"));
	mkdirSync(join(dir, "Proofs"));
	writeFileSync(join(dir, "Spec/Dependency.lean"), `import Audit\nnamespace Conveyor.Dependency\n${customAxiom}theorem premise : (0 : Nat) = 0 := ${dependencyProof}\nend Conveyor.Dependency\n`);
	writeFileSync(join(dir, "Proofs/BootstrapProbe.lean"), `import Spec.Dependency\nnamespace Conveyor\ntheorem bootstrapProbe : (0 : Nat) = 0 := ${theoremProof}\nend Conveyor\n`);
}

let axiomControl: Promise<void> | undefined;
function axiomCase(id: string, axiom: string, dependency: string, proof: string, customAxiom = ""): void {
	suite(id, async () => {
		expect(await healthyWorkflow()).toBeNull();
		// Same unmutated input for all four cases. A single filtered case still runs its control.
		await (axiomControl ??= withPackage("lean-axiom-control", async (dir) => {
			await axiomFixture(dir, "rfl", "Dependency.premise");
			await buildAndAudit(dir, PROBE);
		}));
		await withPackage("lean-axiom-mutant", async (dir) => {
			await axiomFixture(dir, dependency, proof, customAxiom);
			if (axiom === "sorryAx") {
				const strict = await pinnedLake(dir, "--wfail", "build");
				expect(strict.rc, output(strict)).toBe(1);
				expect(output(strict)).toContain("declaration uses `sorry`");
			}
			// Materialize the admitted declaration in this fixture alone so the audit sees its compiled dependency.
			const build = await pinnedLake(dir, "build");
			expect(build.rc, output(build)).toBe(0);
			const audit = await pinnedLake(dir, "exe", "conveyor-audit");
			expect(audit.rc, output(audit)).toBe(1);
			const refusal = `AUDIT_AXIOM_REFUSED ${PROBE} axiom=${axiom}`;
			expect(decoder.decode(audit.stderr).trim()).toBe(refusal);
			console.log(`${id}: ${refusal}`);
		});
	});
}

suite("CONTROL", async () => {
	expect(await healthyWorkflow()).toBeNull();
	await withPackage("lean-bootstrap-control", async (dir) => {
		await buildAndAudit(dir);
		const check = await runFixtureAsync(["lake", "env", "lean", "--stdin"], {
			cwd: dir, stdin: "import Conveyor\nexample : ∃ n : Nat, n = 0 := Conveyor.bootstrap_inhabited\n#check Conveyor.bootstrap_audit\n",
		});
		expect(check.rc, output(check)).toBe(0);
	});
});

axiomCase("P_PROOF_SORRY_DEPENDENCY", "sorryAx", "by sorry", "Dependency.premise");
axiomCase("P_PROOF_SORRY_THEOREM", "sorryAx", "rfl", "by sorry");
axiomCase("P_PROOF_NATIVE_DECIDE", "Conveyor.bootstrapProbe._native.native_decide.ax_1_1", "rfl", "by native_decide");
axiomCase("P_PROOF_CUSTOM_AXIOM", "Conveyor.Dependency.external", "external", "Dependency.premise", "axiom external : (0 : Nat) = 0\n");

suite("P_PROOF_PROJECT", async () => {
	expect(await healthyWorkflow()).toBeNull();
	await withPackage("lean-pin-control", async (dir) => {
		const version = await pinnedLake(dir, "env", "lean", "--version");
		expect(version.rc, output(version)).toBe(0);
		expect(output(version)).toContain("Lean (version 4.37.1,");
		writeFileSync(join(dir, "lean-toolchain"), "leanprover/lean4:v4.37.0\n");
		await expect(pinnedLake(dir, "build")).rejects.toThrow("LEAN_PIN_MISMATCH: expected=leanprover/lean4:v4.37.1 found=leanprover/lean4:v4.37.0");
	});
	const missing = ownedTmp("lean-pin-missing", { autoCleanup: false });
	try {
		await expect(pinnedLake(missing.path, "build")).rejects.toThrow("LEAN_PIN_MISMATCH: expected=leanprover/lean4:v4.37.1 found=missing");
	} finally {
		missing.cleanup();
	}
});

suite("P_H36", async () => {
	expect(await healthyWorkflow()).toBeNull();
	const other = `${expectedSha[0] === "0" ? "1" : "0"}${expectedSha.slice(1)}`;
	expect(await inspectWorkflow(CI, other, expectedSha)).toBe(`SOURCE_SHA_MISMATCH: checkout=${other} expected=${expectedSha}`);
});

suite("P_PROOF_SKIP_AUDIT", async () => {
	expect(await healthyWorkflow()).toBeNull();
	const temporary = ownedTmp("lean-workflow-mutants", { autoCleanup: false });
	try {
		for (const [id, result] of [["project-audit", "AUDIT_STEP_MISSING"], ["paranoid-check", "PARANOID_STEP_MISSING"]]) {
			const source = await workflow(CI);
			const lane = map(map(source.jobs, "jobs")["conveyor-lean"], "conveyor-lean");
			const original = steps(lane);
			expect(original.filter((step) => step.id === id)).toHaveLength(1);
			lane.steps = original.filter((step) => step.id !== id);
			const path = join(temporary.path, `${id}.yml`);
			writeFileSync(path, Bun.YAML.stringify(source));
			expect(await inspectWorkflow(path, checkoutSha, expectedSha)).toBe(`${result}: ${TEST_FILE}`);
			console.log(`P_PROOF_SKIP_AUDIT (${id}): ${result}`);
		}
	} finally {
		temporary.cleanup();
	}
});

function namespaceProbe(rc: number | null, _stdout: string, stderr: string): string | null {
	return rc === 0 ? null : `LINUX_USER_NAMESPACE_UNAVAILABLE: ${stderr}`;
}

suite("P_PROOF_NAMESPACE", async () => {
	expect(await healthyWorkflow()).toBeNull();
	expect(namespaceProbe(0, "", "")).toBeNull();
	expect(namespaceProbe(1, "", "operation not permitted")).toBe("LINUX_USER_NAMESPACE_UNAVAILABLE: operation not permitted");
});

suite("P_H42", async () => {
	if (parent !== undefined) {
		// Parse/entrypoint errors throw before the named failure. The parent branch never runs Lake or a mutant.
		const result = await inspectWorkflow(parent, checkoutSha, expectedSha);
		if (result?.endsWith(TEST_FILE)) console.error(`not ok P_H42: ${result}`);
		expect(result).toBeNull();
		return;
	}
	await strictCoverage();
});

async function strictCoverage(): Promise<void> {
	expect(await healthyWorkflow()).toBeNull();
	expect(await inspectWorkflow(LONG, checkoutSha, expectedSha, true)).toBeNull();
	const temporary = ownedTmp("lean-coverage", { autoCleanup: false });
	try {
		const dir = temporary.path;
		for (const path of [".github/workflows", "scripts", "tests/pipeline", "reports"]) mkdirSync(join(dir, path), { recursive: true });
		for (const path of [TEST_FILE, ".github/workflows/ci.yml", ".github/release-test-tiers.json", ".github/long-tier-tools.py", "scripts/pysafe.py"])
			copyFileSync(join(ROOT, path), join(dir, path));
		const env = { ...process.env, GIT_CEILING_DIRECTORIES: dir };
		for (const argv of [["git", "init", "-q"], ["git", "add", "--", TEST_FILE]]) {
			const git = runFixture(argv, { cwd: dir, env });
			expect(git.rc, output(git)).toBe(0);
		}
		const mutated = await workflow(CI);
		delete map(mutated.jobs, "jobs")["conveyor-lean"];
		const path = join(dir, "plant-ci.yml");
		writeFileSync(path, Bun.YAML.stringify(mutated));
		expect(await inspectWorkflow(path, checkoutSha, expectedSha)).toBe(`FORMAL_LANE_MISSING: ${TEST_FILE}`);
		const cover = () => runFixture(["python3", "-B", ".github/long-tier-tools.py", "fast-cover", "--strict-coverage", "--pipeline-junit-dir", "reports"], { cwd: dir, env });
		const uncovered = cover();
		expect(uncovered.rc, output(uncovered)).toBe(1);
		expect(output(uncovered)).toContain(`UNCOVERED ${TEST_FILE}`);
		const control = await runFixtureAsync([process.execPath, "test", TEST_FILE, "-t", "^conveyor proof_project CONTROL$", "--reporter=junit", `--reporter-outfile=${join(dir, "reports/lean.xml")}`], { cwd: ROOT, floor_s: 55 });
		expect(control.rc, output(control)).toBe(0);
		// The strict selector in the isolated checkout binds absolute JUnit paths to that checkout.
		const report = join(dir, "reports/lean.xml");
		const xml = await text(report);
		writeFileSync(report, xml.replaceAll(`${ROOT}/`, ""));
		const covered = cover();
		expect(covered.rc, output(covered)).toBe(0);
		expect(output(covered)).toContain("conveyor coverage: 1/1 tracked files ran a selected case");
		console.log(`P_H42: ${TEST_FILE} is uncovered without the pinned Lean lane's JUnit`);
	} finally {
		temporary.cleanup();
	}
}

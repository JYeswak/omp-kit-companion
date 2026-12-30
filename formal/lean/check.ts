#!/usr/bin/env bun
/**
 * Portable Lean wave-1 driver (ompkit-x9msas.2).
 *
 * Modes: model, registry-control, audit-plant, model-plants.
 * The only registry is formal/lean/comparator/*.json. Every build and audit
 * uses the preprovisioned ELAN_HOME toolchain v4.37.1; a missing toolchain is
 * refused before any command can download one. Stock installs never need Lean.
 */
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { copyTreeSync } from "../../src/kitlib/copy.ts";
import {
	Refusal,
	assertOriginalFilesUnchanged,
	buildCore,
	checkOracleProtocolRefusals,
	copyLeanPackage,
	execute,
	isPlainObject,
	jsonEqual,
	makeOwnedWork,
	moduleFile,
	outputText,
	parseBank,
	refuse,
	resolveToolchain,
	resultError,
	runAuditPlant,
	runModel,
	runOracle,
	snapshotTree,
	validatePinAndDependencies,
	validateRegistry,
	type BankRow,
	type ModelSummary,
	type PlantSummary,
	type RegistryEntry,
	type Toolchain,
} from "./wave1.ts";

function writeFixturePackage(tempRoot: string): void {
	const packageRoot = join(tempRoot, "formal", "lean");
	const family = "registry-control";
	const moduleLeaf = "RegistryControl";
	const files: Record<string, string> = {
		[`comparator/${family}.json`]: JSON.stringify({
			family,
			spec: "OmpKit.Spec.RegistryControl",
			challenge: "OmpKit.Challenge.RegistryControl",
			proof: "OmpKit.Proof.RegistryControl",
			oracle: "OmpKit.Oracle.RegistryControl",
			bank: `tests/fixtures/lean/${family}.json`,
			declarations: ["registry_control_gate", "registry_control_gate_witness"],
		}, null, 2) + "\n",
		[`OmpKit/Spec/${moduleLeaf}.lean`]: `namespace OmpKit

def registryControlRule (b : Bool) : Bool := b && true

end OmpKit
`,
		[`OmpKit/Challenge/${moduleLeaf}.lean`]: `import OmpKit.Spec.${moduleLeaf}

theorem registry_control_gate (b : Bool) (h : b = true) : OmpKit.registryControlRule b = true := by
  sorry

theorem registry_control_gate_witness : ∃ b : Bool, OmpKit.registryControlRule b = true := by
  sorry
`,
		[`OmpKit/Proof/${moduleLeaf}.lean`]: `import OmpKit.Spec.${moduleLeaf}

theorem registry_control_gate (b : Bool) (h : b = true) : OmpKit.registryControlRule b = true := by
  simp [OmpKit.registryControlRule, h]

theorem registry_control_gate_witness : ∃ b : Bool, OmpKit.registryControlRule b = true := ⟨true, rfl⟩
`,
		[`OmpKit/Oracle/${moduleLeaf}.lean`]: `import Lean
import OmpKit.OracleSupport
import OmpKit.Spec.${moduleLeaf}

open Lean

def main (args : List String) : IO UInt32 :=
  OmpKit.OracleSupport.run "${family}" (fun b : Bool => OmpKit.registryControlRule b)
    [("quiet", false), ("admit", true)] args
`,
	};
	for (const [relativePath, content] of Object.entries(files)) {
		const target = join(packageRoot, relativePath);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
	const bankDir = join(tempRoot, "tests", "fixtures", "lean");
	mkdirSync(bankDir, { recursive: true });
	writeFileSync(
		join(bankDir, `${family}.json`),
		'[{"expected":false,"family":"registry-control","id":"quiet","input":false},{"expected":true,"family":"registry-control","id":"admit","input":true}]\n',
	);
}

function expectRegistryRefusal(label: string, packageRoot: string, mutate: () => void, restore: () => void): void {
	mutate();
	let refused = false;
	try {
		validateRegistry(packageRoot);
	} catch (error) {
		if (!(error instanceof Refusal)) throw error;
		refused = true;
	} finally {
		restore();
	}
	if (!refused) refuse(`registry-control: invalid entry was accepted: ${label}`);
}

interface RegistryControlSummary {
	mode: "registry-control";
	fixture_family: string;
	fixture_model: ModelSummary;
	protocol_refusals: string[];
	registry_refusals: string[];
	shared_unchanged: boolean;
}

async function runRegistryControl(packageRoot: string): Promise<RegistryControlSummary> {
	const toolchain = await resolveToolchain(packageRoot);
	validatePinAndDependencies(packageRoot);
	validateRegistry(packageRoot);
	const repoRoot = resolve(packageRoot, "../..");
	const realBefore = snapshotTree(packageRoot);
	const work = makeOwnedWork(repoRoot, "lean-registry-control");
	try {
		const tempPackage = join(work.path, "formal", "lean");
		copyLeanPackage(packageRoot, tempPackage);
		const realBanks = join(repoRoot, "tests", "fixtures", "lean");
		if (existsSync(realBanks)) copyTreeSync(realBanks, join(work.path, "tests", "fixtures", "lean"));
		const tempBefore = snapshotTree(tempPackage);
		writeFixturePackage(work.path);
		validateRegistry(tempPackage);
		const fixtureModel = await runModel(tempPackage, "registry-control");
		assertOriginalFilesUnchanged(tempBefore, tempPackage, "registry-control fixture");
		assertOriginalFilesUnchanged(realBefore, packageRoot, "real package");
		const entries = validateRegistry(tempPackage);
		const fixtureEntry = entries.find(entry => entry.family === "registry-control");
		if (!fixtureEntry) refuse("registry-control fixture family disappeared");
		const protocolRefusals = await checkOracleProtocolRefusals(tempPackage, toolchain, fixtureEntry);

		const comparator = join(tempPackage, "comparator");
		const comparatorPath = join(comparator, "registry-control.json");
		const bootstrapPath = join(comparator, "bootstrap.json");
		const proofPath = join(tempPackage, "OmpKit", "Proof", "RegistryControl.lean");
		const specPath = join(tempPackage, "OmpKit", "Spec", "RegistryControl.lean");
		const auditPath = join(tempPackage, "Audit.lean");
		const bankPath = join(work.path, "tests", "fixtures", "lean", "registry-control.json");
		const originalComparator = readFileSync(comparatorPath, "utf8");
		const originalBootstrap = readFileSync(bootstrapPath, "utf8");
		const originalProof = readFileSync(proofPath, "utf8");
		const originalAudit = readFileSync(auditPath, "utf8");
		const originalBank = readFileSync(bankPath, "utf8");
		const registryRefusals: string[] = [];
		const withRestore = (label: string, mutate: () => void, restore: () => void): void => {
			expectRegistryRefusal(label, tempPackage, mutate, restore);
			registryRefusals.push(label);
		};
		const rewriteFixture = (mutator: (value: Record<string, unknown>) => void): [() => void, () => void] => {
			return [() => {
				const value = JSON.parse(originalComparator) as Record<string, unknown>;
				mutator(value);
				writeFileSync(comparatorPath, JSON.stringify(value, null, 2) + "\n");
			}, () => writeFileSync(comparatorPath, originalComparator)];
		};
		withRestore("unknown-key", ...rewriteFixture(value => { value.extra = true; }));
		withRestore("duplicate-declaration", ...rewriteFixture(value => {
			value.declarations = ["registry_control_gate", "registry_control_gate"];
		}));
		withRestore("missing-declarations", ...rewriteFixture(value => { value.declarations = []; }));
		withRestore("wrong-module-ownership", ...rewriteFixture(value => { value.proof = "OmpKit.Proof.Wrong"; }));
		withRestore("bank-traversal", ...rewriteFixture(value => { value.bank = "../outside.json"; }));
		withRestore("missing-module-file", () => renameSync(specPath, `${specPath}.hidden`),
			() => renameSync(`${specPath}.hidden`, specPath));
		withRestore("missing-bank-file", () => renameSync(bankPath, `${bankPath}.hidden`),
			() => renameSync(`${bankPath}.hidden`, bankPath));
		withRestore("empty-bank", () => writeFileSync(bankPath, ""), () => writeFileSync(bankPath, originalBank));
		withRestore("malformed-comparator", () => writeFileSync(join(comparator, "bad.json"), "{not json\n"),
			() => unlinkSync(join(comparator, "bad.json")));
		withRestore("filename-family-mismatch", () => writeFileSync(join(comparator, "duplicate.json"), originalComparator),
			() => unlinkSync(join(comparator, "duplicate.json")));
		withRestore("bootstrap-missing-witness", () => {
			const value = JSON.parse(originalBootstrap) as Record<string, unknown>;
			value.declarations = ["gate_bootstrap"];
			writeFileSync(bootstrapPath, JSON.stringify(value, null, 2) + "\n");
		}, () => writeFileSync(bootstrapPath, originalBootstrap));
		withRestore("challenge-imported-by-proof", () => {
			writeFileSync(proofPath, `import OmpKit.Challenge.RegistryControl\n${originalProof}`);
		}, () => writeFileSync(proofPath, originalProof));
		withRestore("challenge-imported-by-audit", () => {
			writeFileSync(auditPath, `import OmpKit.Challenge.RegistryControl\n${originalAudit}`);
		}, () => writeFileSync(auditPath, originalAudit));
		assertOriginalFilesUnchanged(realBefore, packageRoot, "real package after registry control");
		return {
			mode: "registry-control",
			fixture_family: "registry-control",
			fixture_model: fixtureModel,
			protocol_refusals: protocolRefusals,
			registry_refusals: registryRefusals,
			shared_unchanged: true,
		};
	} finally {
		work.cleanup();
	}
}

interface ModelPlantsSummary {
	mode: "model-plants";
	family: string;
	intact_model: ModelSummary;
	plants: { id: string; cases: { id: string; from: unknown; to: unknown }[] }[];
}

async function runModelPlants(packageRoot: string, family: string): Promise<ModelPlantsSummary> {
	const toolchain = await resolveToolchain(packageRoot);
	validatePinAndDependencies(packageRoot);
	const repoRoot = resolve(packageRoot, "../..");
	const entries = validateRegistry(packageRoot);
	const entry = entries.find(candidate => candidate.family === family);
	if (!entry) refuse(`family ${family} is not registered`);
	const intact = await runModel(packageRoot, family);
	const bankRows = parseBank(readFileSync(join(repoRoot, entry.bank)), family);
	const bankMap = new Map(bankRows.map(row => [row.id, row]));
	const plantsPath = join(repoRoot, "tests", "fixtures", "lean", `${family}-plants.json`);
	if (!existsSync(plantsPath)) refuse(`family plant records are missing: tests/fixtures/lean/${family}-plants.json`);
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(plantsPath, "utf8"));
	} catch (error) {
		refuse(`family plant records are malformed: ${String(error)}`);
	}
	if (!isPlainObject(raw) || raw.family !== family || !Array.isArray(raw.plants) || raw.plants.length === 0) {
		refuse("family plant records must name the family and a nonempty plants array");
	}
	const specRelative = moduleFile(entry.spec);
	const specSource = readFileSync(join(packageRoot, specRelative), "utf8");
	const plantIds = new Set<string>();
	const caseIds = new Set<string>();
	const mutations = new Set<string>();
	const results: ModelPlantsSummary["plants"] = [];
	for (const plantRaw of raw.plants) {
		if (!isPlainObject(plantRaw) || typeof plantRaw.id !== "string" || plantRaw.id === "" || plantIds.has(plantRaw.id)) {
			refuse("family plant id is missing or duplicate");
		}
		plantIds.add(plantRaw.id);
		if (typeof plantRaw.spec !== "string" || plantRaw.spec !== specRelative) {
			refuse(`plant ${plantRaw.id} must replace only ${specRelative}`);
		}
		if (!isPlainObject(plantRaw.replace) || typeof plantRaw.replace.from !== "string" || typeof plantRaw.replace.to !== "string"
			|| plantRaw.replace.from === "") refuse(`plant ${plantRaw.id} has an invalid replace`);
		const from = plantRaw.replace.from as string;
		const to = plantRaw.replace.to as string;
		if (from === to) refuse(`plant ${plantRaw.id} replacement is a no-op`);
		const occurrences = specSource.split(from).length - 1;
		if (occurrences !== 1) refuse(`plant ${plantRaw.id} Spec replacement must match exactly once`);
		const mutationKey = `${from}\u0000${to}`;
		if (mutations.has(mutationKey)) refuse(`plant ${plantRaw.id} duplicates another Spec replacement`);
		mutations.add(mutationKey);
		if (!Array.isArray(plantRaw.cases) || plantRaw.cases.length === 0) refuse(`plant ${plantRaw.id} needs cases`);
		const cases: { id: string; expected: unknown }[] = [];
		for (const caseRaw of plantRaw.cases) {
			if (!isPlainObject(caseRaw) || typeof caseRaw.id !== "string" || !Object.hasOwn(caseRaw, "expected")) {
				refuse(`plant ${plantRaw.id} has an invalid case`);
			}
			if (caseIds.has(caseRaw.id)) refuse(`bank case ${caseRaw.id} is declared by two plants`);
			if (!bankMap.has(caseRaw.id)) refuse(`plant ${plantRaw.id} names an unknown bank case ${caseRaw.id}`);
			const original = bankMap.get(caseRaw.id)!;
			if (jsonEqual(caseRaw.expected, original.expected)) {
				refuse(`plant ${plantRaw.id} case ${caseRaw.id} expected does not change`);
			}
			caseIds.add(caseRaw.id);
			cases.push({ id: caseRaw.id, expected: caseRaw.expected });
		}
		const work = makeOwnedWork(repoRoot, "lean-model-plant");
		try {
			const tempPackage = join(work.path, "formal", "lean");
			copyLeanPackage(packageRoot, tempPackage);
			const realBanks = join(repoRoot, "tests", "fixtures", "lean");
			if (existsSync(realBanks)) copyTreeSync(realBanks, join(work.path, "tests", "fixtures", "lean"));
			const mutated = specSource.replace(from, to);
			writeFileSync(join(tempPackage, specRelative), mutated);
			await buildCore(tempPackage, toolchain, `model plant ${plantRaw.id}`);
			const casesInput = cases.map(candidate => bankMap.get(candidate.id)!).map(row =>
				JSON.stringify({ family, input: row.input })).join("\n") + "\n";
			const replay = await runOracle(tempPackage, toolchain, entry, [], casesInput);
			if (replay.rc !== 0 || replay.timed_out || replay.truncated) {
				refuse(`mutated oracle for ${plantRaw.id} failed: ${resultError("mutant replay", replay)}`);
			}
			const lines = outputText(replay).split("\n");
			if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
			if (lines.length !== cases.length) refuse(`mutated oracle for ${plantRaw.id} returned wrong count`);
			const changedCases: { id: string; from: unknown; to: unknown }[] = [];
			for (const [index, line] of lines.entries()) {
				const parsed = JSON.parse(line) as unknown;
				const declared = cases[index]!;
				const original = bankMap.get(declared.id)!;
				if (!isPlainObject(parsed) || parsed.family !== family || !jsonEqual(parsed.input, original.input)) {
					refuse(`mutated oracle for ${plantRaw.id} did not echo ${declared.id}`);
				}
				if (!jsonEqual(parsed.expected, declared.expected)) {
					refuse(`mutated oracle for ${plantRaw.id} case ${declared.id} observed ${JSON.stringify(parsed.expected)} != expected ${JSON.stringify(declared.expected)}`);
				}
				changedCases.push({ id: declared.id, from: original.expected, to: parsed.expected });
			}
			results.push({ id: plantRaw.id, cases: changedCases });
		} finally {
			work.cleanup();
		}
	}
	return { mode: "model-plants", family, intact_model: intact, plants: results };
}

function parseArgs(argv: string[]): { mode: string; family: string; plant: string; json: boolean } {
	let mode = "";
	let family = "";
	let plant = "";
	let json = false;
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index]!;
		if (arg === "--json") json = true;
		else if (arg === "--mode" || arg === "--family" || arg === "--plant") {
			const value = argv[++index];
			if (value === undefined || value.startsWith("--")) refuse(`missing value for ${arg}`);
			if (arg === "--mode") mode = value;
			else if (arg === "--family") family = value;
			else plant = value;
		} else refuse(`unknown argument ${arg}`);
	}
	return { mode, family, plant, json };
}

async function main(): Promise<number> {
	const args = parseArgs(process.argv.slice(2));
	const packageRoot = resolve(import.meta.dir);
	if (args.mode === "model") {
		if (!args.family) refuse("--mode model requires --family");
		const summary = await runModel(packageRoot, args.family);
		process.stdout.write(`${JSON.stringify(summary)}\n`);
		return 0;
	}
	if (args.mode === "registry-control") {
		const summary = await runRegistryControl(packageRoot);
		process.stdout.write(`${JSON.stringify(summary)}\n`);
		return 0;
	}
	if (args.mode === "audit-plant") {
		if (!args.plant) refuse("--mode audit-plant requires --plant");
		const summary = await runAuditPlant(packageRoot, args.plant);
		if (args.json) process.stdout.write(`${JSON.stringify(summary)}\n`);
		else process.stdout.write(`ok: plant ${summary.plant} judged with unexpected axioms ${summary.unexpected_axioms.join(",")}\n`);
		return 0;
	}
	if (args.mode === "model-plants") {
		if (!args.family) refuse("--mode model-plants requires --family");
		const summary = await runModelPlants(packageRoot, args.family);
		process.stdout.write(`${JSON.stringify(summary)}\n`);
		return 0;
	}
	refuse(`unknown --mode ${JSON.stringify(args.mode)}; expected model, registry-control, audit-plant or model-plants`);
}

try {
	process.exit(await main());
} catch (error) {
	if (error instanceof Refusal) {
		const summary = (error as Refusal & { summary?: PlantSummary }).summary;
		if (summary !== undefined) process.stdout.write(`${JSON.stringify(summary)}\n`);
		process.stderr.write(`wave1-check: REFUSED: ${error.message}\n`);
		process.exit(1);
	}
	process.stderr.write(`wave1-check: ERROR: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
	process.exit(2);
}

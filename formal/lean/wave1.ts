#!/usr/bin/env bun
/**
 * Portable Lean wave-1 core (ompkit-x9msas.2): pinned toolchain, registry
 * validation, model build/audit/emit/replay, and separately compiled audit
 * plants. The only registry is formal/lean/comparator/*.json.
 */
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { copyTreeSync } from "../../src/kitlib/copy.ts";
import { run, type RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";

export const TOOLCHAIN = "leanprover/lean4:v4.37.1";
const TOOLCHAIN_DIR = "leanprover--lean4---v4.37.1";
const MAX_OUTPUT_BYTES = 8 << 20;
const VERSION_DEADLINE_S = 20;
export const BUILD_DEADLINE_S = 240;
export const AUDIT_DEADLINE_S = 60;
export const ORACLE_DEADLINE_S = 60;
const REGISTRY_KEYS = ["family", "spec", "challenge", "proof", "oracle", "bank", "declarations"];

export interface Toolchain {
	elanHome: string;
	binDir: string;
	lake: string;
	lean: string;
	env: Record<string, string>;
}

export interface RegistryEntry {
	file: string;
	family: string;
	spec: string;
	challenge: string;
	proof: string;
	oracle: string;
	bank: string;
	declarations: string[];
}

export interface BankRow {
	family: string;
	id: string;
	input: unknown;
	expected: unknown;
}

export interface AuditRow {
	theorem: string;
	axioms: string[];
	unexpected: string[];
}

export interface PlantRecord {
	id: string;
	source: string;
	module: string;
	declaration: string;
	expected: { unexpected?: string[]; unexpected_contains?: string };
}

export interface ModelSummary {
	mode: "model";
	family: string;
	toolchain: string;
	elan_home: string;
	build_rc: number | null;
	audit_rc: number | null;
	emit_rc: number | null;
	replay_rc: number | null;
	bank_bytes: number;
	bank_sha256: string;
	declarations: string[];
	rows: number;
}

export interface PlantSummary {
	plant: string;
	compile_rc: number | null;
	control_rc: number | null;
	plant_rc: number | null;
	unexpected_axioms: string[];
	control_clean: boolean;
	judged: boolean;
	reason: string;
}

export class Refusal extends Error {}

export function refuse(message: string): never {
	throw new Refusal(message);
}

export function sha256(data: string | Uint8Array): string {
	return createHash("sha256").update(data).digest("hex");
}

export function outputText(result: RunResult, stream: "stdout" | "stderr" = "stdout"): string {
	return Buffer.from(result[stream]).toString("utf8");
}

export function resultError(label: string, result: RunResult): string {
	const detail = outputText(result, "stderr").trim() || outputText(result, "stdout").trim();
	return `${label}: rc=${String(result.rc)} timed_out=${result.timed_out} truncated=${result.truncated}${detail ? `: ${detail}` : ""}`;
}

export function moduleFile(moduleName: string): string {
	return `${moduleName.replaceAll(".", "/")}.lean`;
}

function pascalFamily(family: string): string {
	return family.split("-").filter(Boolean).map(part => part[0]!.toUpperCase() + part.slice(1)).join("");
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(normalizeJson);
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) out[key] = normalizeJson(value[key]);
		return out;
	}
	return value;
}

export function jsonEqual(left: unknown, right: unknown): boolean {
	return JSON.stringify(normalizeJson(left)) === JSON.stringify(normalizeJson(right));
}

function childEnv(elanHome: string, binDir: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string") env[key] = value;
	}
	delete env.LEAN_PATH;
	env.ELAN_HOME = elanHome;
	env.PATH = `${binDir}:${env.PATH ?? ""}`;
	return env;
}

export async function execute(
	argv: string[],
	options: { cwd: string; env?: Record<string, string>; deadline?: number; stdin?: string; cap?: number },
): Promise<RunResult> {
	return await run(argv, {
		deadline_s: options.deadline ?? AUDIT_DEADLINE_S,
		max_output_bytes: options.cap ?? MAX_OUTPUT_BYTES,
		cwd: options.cwd,
		env: options.env,
		stdin: options.stdin,
	});
}

export async function resolveToolchain(packageRoot: string): Promise<Toolchain> {
	const pinPath = join(packageRoot, "lean-toolchain");
	if (!existsSync(pinPath) || !statSync(pinPath).isFile()) refuse(`missing ${pinPath}`);
	const pin = readFileSync(pinPath, "utf8").trim();
	if (pin !== TOOLCHAIN) refuse(`lean-toolchain must pin ${TOOLCHAIN}, got ${JSON.stringify(pin)}`);
	const configured = process.env.ELAN_HOME;
	const elanHome = configured && configured.trim() !== "" ? resolve(configured) : join(homedir(), ".elan");
	if (!existsSync(elanHome) || !statSync(elanHome).isDirectory()) {
		refuse(`preprovisioned ELAN_HOME is unavailable: ${elanHome}; refusing download`);
	}
	const binDir = join(elanHome, "toolchains", TOOLCHAIN_DIR, "bin");
	const lake = join(binDir, "lake");
	const lean = join(binDir, "lean");
	for (const binary of [lake, lean]) {
		if (!existsSync(binary) || !statSync(binary).isFile()) {
			refuse(`exact toolchain ${TOOLCHAIN} is unavailable in preprovisioned ELAN_HOME ${elanHome}; refusing download`);
		}
	}
	const env = childEnv(elanHome, binDir);
	const leanVersion = await execute([lean, "--version"], {
		cwd: packageRoot, env, deadline: VERSION_DEADLINE_S, cap: 1 << 16,
	});
	if (leanVersion.rc !== 0 || leanVersion.timed_out || leanVersion.truncated
		|| !/version 4\.37\.1\b/.test(outputText(leanVersion))) {
		refuse(`exact Lean 4.37.1 required: ${resultError("lean --version", leanVersion)}`);
	}
	const lakeVersion = await execute([lake, "--version"], {
		cwd: packageRoot, env, deadline: VERSION_DEADLINE_S, cap: 1 << 16,
	});
	if (lakeVersion.rc !== 0 || lakeVersion.timed_out || lakeVersion.truncated
		|| !/\(Lean version 4\.37\.1\)/.test(outputText(lakeVersion))) {
		refuse(`exact Lake for Lean 4.37.1 required: ${resultError("lake --version", lakeVersion)}`);
	}
	return { elanHome, binDir, lake, lean, env };
}

export function validatePinAndDependencies(packageRoot: string): void {
	const pin = readFileSync(join(packageRoot, "lean-toolchain"), "utf8").trim();
	if (pin !== TOOLCHAIN) refuse(`lean-toolchain must be ${TOOLCHAIN}`);
	const lakefile = readFileSync(join(packageRoot, "lakefile.toml"), "utf8");
	if (/^\s*\[\[\s*require\s*\]\]/m.test(lakefile) || /^\s*\[dependencies\]/m.test(lakefile)) {
		refuse("lakefile.toml must have no Lake dependencies");
	}
	if (!/^\s*defaultTargets\s*=\s*\[\s*"OmpKit"\s*\]/m.test(lakefile)) {
		refuse("lakefile.toml defaultTargets must be [\"OmpKit\"]");
	}
	if (!/^\s*name\s*=\s*"Challenge"\s*$/m.test(lakefile) || !/warningAsError\s*=\s*false/.test(lakefile)) {
		refuse("Challenge must be an explicitly selected separate library without warnings-as-errors");
	}
	let manifest: unknown;
	try {
		manifest = JSON.parse(readFileSync(join(packageRoot, "lake-manifest.json"), "utf8"));
	} catch (error) {
		refuse(`lake-manifest.json is malformed: ${String(error)}`);
	}
	if (!isPlainObject(manifest) || !Array.isArray(manifest.packages) || manifest.packages.length !== 0) {
		refuse("lake-manifest.json must declare zero packages");
	}
}

function assertNoChallengeImport(file: string, label: string): void {
	if (!existsSync(file) || !statSync(file).isFile()) refuse(`${label} file is missing: ${file}`);
	const source = readFileSync(file, "utf8");
	for (const line of source.split("\n")) {
		if (/^\s*import\s+/.test(line) && /\bChallenge\b/.test(line)) {
			refuse(`${label} must never import Challenge: ${line.trim()}`);
		}
	}
}

export function parseBank(bytes: Uint8Array, family: string): BankRow[] {
	if (bytes.length === 0) refuse(`${family} bank is empty`);
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
	} catch (error) {
		refuse(`${family} bank is malformed JSON: ${String(error)}`);
	}
	if (!Array.isArray(parsed) || parsed.length === 0) refuse(`${family} bank must be a nonempty JSON array`);
	const ids = new Set<string>();
	const rows: BankRow[] = [];
	for (const [index, raw] of parsed.entries()) {
		if (!isPlainObject(raw)) refuse(`${family} bank row ${index} is not an object`);
		const keys = Object.keys(raw);
		if (keys.length !== 4 || !["family", "id", "input", "expected"].every(key => Object.hasOwn(raw, key))) {
			refuse(`${family} bank row ${index} keys must be exactly family,id,input,expected`);
		}
		if (raw.family !== family) refuse(`${family} bank row ${index} has family ${JSON.stringify(raw.family)}`);
		if (typeof raw.id !== "string" || raw.id === "" || ids.has(raw.id)) {
			refuse(`${family} bank row ${index} has a missing, empty or duplicate id`);
		}
		ids.add(raw.id);
		rows.push({ family, id: raw.id, input: raw.input, expected: raw.expected });
	}
	return rows;
}

export function validateRegistry(packageRoot: string): RegistryEntry[] {
	const repoRoot = resolve(packageRoot, "../..");
	const comparatorDir = join(packageRoot, "comparator");
	if (!existsSync(comparatorDir) || !statSync(comparatorDir).isDirectory()) refuse("formal/lean/comparator is missing");
	const files = readdirSync(comparatorDir).filter(name => name.endsWith(".json")).sort();
	if (files.length === 0) refuse("comparator registry is empty");
	const entries: RegistryEntry[] = [];
	const families = new Set<string>();
	const declarations = new Set<string>();
	const modules = new Map<string, string>();
	const banks = new Set<string>();
	for (const file of files) {
		const path = join(comparatorDir, file);
		if (!statSync(path).isFile()) refuse(`registry entry is not a file: ${file}`);
		let raw: unknown;
		try {
			raw = JSON.parse(readFileSync(path, "utf8"));
		} catch (error) {
			refuse(`malformed registry entry ${file}: ${String(error)}`);
		}
		if (!isPlainObject(raw)) refuse(`registry entry ${file} must be an object`);
		const keys = Object.keys(raw);
		if (keys.length !== REGISTRY_KEYS.length || !REGISTRY_KEYS.every(key => Object.hasOwn(raw, key))) {
			refuse(`registry entry ${file} keys must be exactly ${REGISTRY_KEYS.join(",")}`);
		}
		const family = raw.family;
		if (typeof family !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(family)) {
			refuse(`registry entry ${file} has an invalid family`);
		}
		if (`${family}.json` !== file) refuse(`registry entry ${file} family must match its filename`);
		if (families.has(family)) refuse(`duplicate registry family ${family}`);
		families.add(family);
		const pascal = pascalFamily(family);
		const ownership: [keyof RegistryEntry, string, string][] = [
			["spec", "OmpKit.Spec", `OmpKit.Spec.${pascal}`],
			["challenge", "OmpKit.Challenge", `OmpKit.Challenge.${pascal}`],
			["proof", "OmpKit.Proof", `OmpKit.Proof.${pascal}`],
			["oracle", "OmpKit.Oracle", `OmpKit.Oracle.${pascal}`],
		];
		for (const [key, expectedPrefix, expectedName] of ownership) {
			const value = raw[key];
			if (value !== expectedName) refuse(`${family} ${key} must be ${expectedName} for module ownership`);
			const source = join(packageRoot, moduleFile(value));
			if (!existsSync(source) || !statSync(source).isFile()) refuse(`${family} ${key} module file is missing: ${moduleFile(value)}`);
			if (modules.has(value)) refuse(`module ${value} is owned by both ${modules.get(value)} and ${family}`);
			if (!value.startsWith(`${expectedPrefix}.`)) refuse(`${family} ${key} must use ${expectedPrefix}`);
			modules.set(value, family);
		}
		const declarationsRaw = raw.declarations;
		if (!Array.isArray(declarationsRaw) || declarationsRaw.length === 0) {
			refuse(`${family} declarations must be a nonempty array`);
		}
		const localDeclarations: string[] = [];
		for (const name of declarationsRaw) {
			if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_'.]*$/.test(name)) {
				refuse(`${family} has an invalid declaration name`);
			}
			if (localDeclarations.includes(name)) refuse(`${family} has duplicate declaration ${name}`);
			if (declarations.has(name)) refuse(`declaration ${name} is registered by more than one family`);
			localDeclarations.push(name);
			declarations.add(name);
		}
		if (family === "bootstrap") {
			if (localDeclarations.length !== 2 || !localDeclarations.includes("gate_bootstrap")
				|| !localDeclarations.includes("gate_bootstrap_witness")) {
				refuse("bootstrap inventory must be the distinct gate_bootstrap and gate_bootstrap_witness");
			}
		}
		const bank = raw.bank;
		if (typeof bank !== "string" || bank !== `tests/fixtures/lean/${family}.json`) {
			refuse(`${family} bank must be tests/fixtures/lean/${family}.json`);
		}
		if (bank.startsWith("/") || bank.split("/").includes("..")) refuse(`${family} bank path escapes the repository`);
		if (banks.has(bank)) refuse(`duplicate bank ownership ${bank}`);
		banks.add(bank);
		const bankPath = join(repoRoot, bank);
		if (!existsSync(bankPath) || !statSync(bankPath).isFile()) refuse(`${family} bank file is missing: ${bank}`);
		parseBank(readFileSync(bankPath), family);
		assertNoChallengeImport(join(packageRoot, moduleFile(raw.proof as string)), `${family} Proof`);
		assertNoChallengeImport(join(packageRoot, moduleFile(raw.oracle as string)), `${family} Oracle`);
		assertNoChallengeImport(join(packageRoot, "Audit.lean"), "Audit");
		entries.push({
			file, family,
			spec: raw.spec as string,
			challenge: raw.challenge as string,
			proof: raw.proof as string,
			oracle: raw.oracle as string,
			bank,
			declarations: localDeclarations,
		});
	}
	return entries;
}

function parseAuditRows(result: RunResult): AuditRow[] {
	const rows: AuditRow[] = [];
	for (const line of outputText(result).split("\n")) {
		if (line.trim() === "") continue;
		let raw: unknown;
		try {
			raw = JSON.parse(line);
		} catch {
			refuse(`audit emitted malformed row: ${line}`);
		}
		if (!isPlainObject(raw) || typeof raw.theorem !== "string" || !Array.isArray(raw.axioms)
			|| !raw.axioms.every(item => typeof item === "string") || !Array.isArray(raw.unexpected)
			|| !raw.unexpected.every(item => typeof item === "string")) {
			refuse(`audit row has an invalid shape: ${line}`);
		}
		if (Object.keys(raw).length !== 3) refuse(`audit row has extra or missing keys: ${line}`);
		rows.push({ theorem: raw.theorem, axioms: raw.axioms, unexpected: raw.unexpected });
	}
	return rows;
}

async function auditDeclarations(
	packageRoot: string,
	toolchain: Toolchain,
	moduleName: string,
	declarations: string[],
): Promise<{ result: RunResult; rows: AuditRow[] }> {
	const result = await execute(
		[toolchain.lake, "env", "lean", "--run", "Audit.lean", moduleName, ...declarations],
		{ cwd: packageRoot, env: toolchain.env, deadline: AUDIT_DEADLINE_S },
	);
	const rows = result.timed_out || result.truncated ? [] : parseAuditRows(result);
	return { result, rows };
}

export async function buildCore(packageRoot: string, toolchain: Toolchain, label: string): Promise<void> {
	const result = await execute([toolchain.lake, "build", "OmpKit"], {
		cwd: packageRoot, env: toolchain.env, deadline: BUILD_DEADLINE_S,
	});
	if (result.rc !== 0 || result.timed_out || result.truncated) {
		refuse(resultError(`${label} lake build OmpKit`, result));
	}
}

export async function runOracle(
	packageRoot: string,
	toolchain: Toolchain,
	entry: RegistryEntry,
	args: string[],
	stdin?: string,
): Promise<RunResult> {
	return await execute(
		[toolchain.lake, "env", "lean", "--run", moduleFile(entry.oracle), ...args],
		{ cwd: packageRoot, env: toolchain.env, deadline: ORACLE_DEADLINE_S, stdin },
	);
}

function parseReplayOutput(result: RunResult, family: string, expectedRows: BankRow[], label: string): void {
	if (result.rc !== 0 || result.timed_out || result.truncated) refuse(resultError(label, result));
	const lines = outputText(result).split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	if (lines.length !== expectedRows.length) {
		refuse(`${label}: result count ${lines.length} does not match ${expectedRows.length}`);
	}
	for (const [index, line] of lines.entries()) {
		let raw: unknown;
		try {
			raw = JSON.parse(line);
		} catch {
			refuse(`${label}: malformed output row ${index}`);
		}
		if (!isPlainObject(raw)) refuse(`${label}: output row ${index} is not an object`);
		const keys = Object.keys(raw);
		if (keys.length !== 3 || !["family", "input", "expected"].every(key => Object.hasOwn(raw, key))) {
			refuse(`${label}: output row ${index} keys must be exactly family,input,expected`);
		}
		const row = expectedRows[index]!;
		if (raw.family !== family) refuse(`${label}: output row ${index} did not echo family ${family}`);
		if (!jsonEqual(raw.input, row.input)) refuse(`${label}: output row ${index} did not echo input/order`);
		if (!jsonEqual(raw.expected, row.expected)) refuse(`${label}: output row ${index} disagrees with committed expected`);
	}
}

export function tempRootFor(repoRoot: string): string {
	const root = join(repoRoot, "var", "agent-tmp");
	if (!existsSync(root)) mkdirSync(root, { recursive: true });
	return root;
}

export function makeOwnedWork(repoRoot: string, label: string): OwnedTmp {
	return ownedTmp(label, { root: tempRootFor(repoRoot), bead: "ompkit-x9msas.2" });
}

export function copyLeanPackage(sourceRoot: string, destinationRoot: string): void {
	mkdirSync(destinationRoot, { recursive: true });
	for (const name of readdirSync(sourceRoot).sort()) {
		if (name === ".lake" || name === "prototype") continue;
		copyTreeSync(join(sourceRoot, name), join(destinationRoot, name));
	}
}

export function snapshotTree(root: string, skipTop: Set<string> = new Set([".lake", "node_modules"])): Map<string, string> {
	const snapshot = new Map<string, string>();
	const walk = (directory: string): void => {
		for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			if (directory === root && skipTop.has(entry.name)) continue;
			const full = join(directory, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile()) snapshot.set(relative(root, full), sha256(readFileSync(full)));
		}
	};
	walk(root);
	return snapshot;
}

export function assertOriginalFilesUnchanged(before: Map<string, string>, root: string, label: string): void {
	const after = snapshotTree(root);
	for (const [path, digest] of before) {
		if (after.get(path) !== digest) refuse(`${label}: shared file was edited: ${path}`);
	}
}

export async function runModel(packageRoot: string, family: string): Promise<ModelSummary> {
	const toolchain = await resolveToolchain(packageRoot);
	validatePinAndDependencies(packageRoot);
	const repoRoot = resolve(packageRoot, "../..");
	const entries = validateRegistry(packageRoot);
	const entry = entries.find(candidate => candidate.family === family);
	if (!entry) refuse(`family ${family} is not registered in comparator/*.json`);
	await buildCore(packageRoot, toolchain, family);
	const audit = await auditDeclarations(packageRoot, toolchain, entry.proof, entry.declarations);
	if (audit.result.rc !== 0 || audit.result.timed_out || audit.result.truncated) {
		refuse(resultError(`${family} control audit`, audit.result));
	}
	if (audit.rows.length !== entry.declarations.length) refuse(`${family} audit did not return every declaration`);
	for (const [index, row] of audit.rows.entries()) {
		if (row.theorem !== entry.declarations[index]) refuse(`${family} audit order mismatch at ${row.theorem}`);
		if (row.unexpected.length !== 0) refuse(`${family} control has unexpected axioms: ${row.unexpected.join(",")}`);
	}
	const bankPath = join(repoRoot, entry.bank);
	const bankBytes = readFileSync(bankPath);
	const bankRows = parseBank(bankBytes, family);
	const emit = await runOracle(packageRoot, toolchain, entry, ["--emit"]);
	if (emit.rc !== 0 || emit.timed_out || emit.truncated) refuse(resultError(`${family} oracle --emit`, emit));
	const emitted = Buffer.from(emit.stdout);
	if (!emitted.equals(Buffer.from(bankBytes))) {
		refuse(`${family} oracle --emit is not byte-exact with committed bank (${sha256(emitted)} != ${sha256(bankBytes)})`);
	}
	const input = bankRows.map(row => JSON.stringify({ family, input: row.input })).join("\n") + "\n";
	const replay = await runOracle(packageRoot, toolchain, entry, [], input);
	parseReplayOutput(replay, family, bankRows, `${family} replay`);
	return {
		mode: "model",
		family,
		toolchain: TOOLCHAIN,
		elan_home: toolchain.elanHome,
		build_rc: 0,
		audit_rc: audit.result.rc,
		emit_rc: emit.rc,
		replay_rc: replay.rc,
		bank_bytes: bankBytes.byteLength,
		bank_sha256: sha256(bankBytes),
		declarations: entry.declarations,
		rows: bankRows.length,
	};
}

function loadPlantRecords(packageRoot: string): PlantRecord[] {
	const path = join(packageRoot, "fixtures", "audit-plants.json");
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		refuse(`audit-plants.json is missing or malformed: ${String(error)}`);
	}
	if (!isPlainObject(raw) || !Array.isArray(raw.plants) || raw.plants.length === 0) {
		refuse("audit-plants.json must contain a nonempty plants array");
	}
	const ids = new Set<string>();
	const plants: PlantRecord[] = [];
	for (const item of raw.plants) {
		if (!isPlainObject(item)) refuse("plant record must be an object");
		const keys = Object.keys(item);
		if (keys.length !== 5 || !["id", "source", "module", "declaration", "expected"].every(key => Object.hasOwn(item, key))) {
			refuse("plant record keys must be exactly id,source,module,declaration,expected");
		}
		if (typeof item.id !== "string" || item.id === "" || ids.has(item.id)) refuse("plant id is missing or duplicate");
		if (typeof item.source !== "string" || item.source.startsWith("/") || item.source.split("/").includes("..")) {
			refuse(`plant ${item.id} source escapes the package`);
		}
		if (typeof item.module !== "string" || !item.module.startsWith("OmpKit.Plants.")) {
			refuse(`plant ${item.id} module must be under OmpKit.Plants`);
		}
		if (typeof item.declaration !== "string" || !/^[A-Za-z_][A-Za-z0-9_'.]*$/.test(item.declaration)) {
			refuse(`plant ${item.id} declaration is invalid`);
		}
		if (!isPlainObject(item.expected)) refuse(`plant ${item.id} expected is invalid`);
		const expectedKeys = Object.keys(item.expected);
		if (expectedKeys.length !== 1
			|| !(Object.hasOwn(item.expected, "unexpected") !== Object.hasOwn(item.expected, "unexpected_contains"))) {
			refuse(`plant ${item.id} expected must name exactly unexpected or unexpected_contains`);
		}
		if (Object.hasOwn(item.expected, "unexpected")) {
			const list = item.expected.unexpected;
			if (!Array.isArray(list) || list.length === 0 || !list.every(value => typeof value === "string")) {
				refuse(`plant ${item.id} expected.unexpected must be a nonempty string array`);
			}
		}
		if (Object.hasOwn(item.expected, "unexpected_contains") && typeof item.expected.unexpected_contains !== "string") {
			refuse(`plant ${item.id} expected.unexpected_contains must be a string`);
		}
		ids.add(item.id);
		plants.push({
			id: item.id, source: item.source, module: item.module, declaration: item.declaration,
			expected: item.expected as PlantRecord["expected"],
		});
	}
	return plants;
}

export async function runAuditPlant(packageRoot: string, plantId: string): Promise<PlantSummary> {
	const toolchain = await resolveToolchain(packageRoot);
	validatePinAndDependencies(packageRoot);
	const repoRoot = resolve(packageRoot, "../..");
	const entries = validateRegistry(packageRoot);
	const control = entries.find(entry => entry.family === "bootstrap");
	if (!control) refuse("bootstrap family must be registered before judging audit plants");
	const plants = loadPlantRecords(packageRoot);
	const plant = plants.find(candidate => candidate.id === plantId);
	if (!plant) refuse(`unknown plant ${plantId}`);
	await buildCore(packageRoot, toolchain, "audit-plant control");
	const controlAudit = await auditDeclarations(packageRoot, toolchain, control.proof, control.declarations);
	const controlRc = controlAudit.result.timed_out || controlAudit.result.truncated ? 2 : controlAudit.result.rc;
	let controlClean = controlRc === 0 && controlAudit.rows.length === control.declarations.length;
	for (const row of controlAudit.rows) {
		if (row.unexpected.length !== 0) controlClean = false;
	}
	if (!controlClean) refuse(`control audit is not clean: ${resultError("control audit", controlAudit.result)}`);
	const work = makeOwnedWork(repoRoot, "lean-audit-plant");
	let compileRc: number | null = null;
	let plantRc: number | null = null;
	let unexpected: string[] = [];
	let judged = false;
	let reason = "";
	try {
		const tempPackage = join(work.path, "formal", "lean");
		copyLeanPackage(packageRoot, tempPackage);
		const source = join(packageRoot, plant.source);
		if (!existsSync(source) || !statSync(source).isFile()) {
			reason = `plant source is missing: ${plant.source}`;
		} else {
			const relativeTarget = moduleFile(plant.module);
			const target = join(tempPackage, relativeTarget);
			mkdirSync(dirname(target), { recursive: true });
			copyFileSync(source, target);
			const oleanRelative = `.lake/build/lib/lean/${plant.module.replaceAll(".", "/")}.olean`;
			mkdirSync(dirname(join(tempPackage, oleanRelative)), { recursive: true });
			const compile = await execute(
				[toolchain.lake, "env", "lean", "-o", oleanRelative, relativeTarget],
				{ cwd: tempPackage, env: toolchain.env, deadline: BUILD_DEADLINE_S },
			);
			compileRc = compile.timed_out || compile.truncated ? 2 : compile.rc;
			if (compileRc === 0) {
				const audit = await auditDeclarations(tempPackage, toolchain, plant.module, [plant.declaration]);
				plantRc = audit.result.timed_out || audit.result.truncated ? 2 : audit.result.rc;
				if (audit.rows.length === 1 && audit.rows[0]!.theorem === plant.declaration) {
					unexpected = audit.rows[0]!.unexpected;
				} else {
					plantRc = plantRc === 1 ? 2 : plantRc;
					reason = `plant audit did not return exactly ${plant.declaration}`;
				}
			} else {
				reason = `plant compilation failed: ${resultError("plant compile", compile)}`;
			}
		}
		if (reason === "") {
			let expectedMatch = false;
			if (plant.expected.unexpected !== undefined) {
				expectedMatch = unexpected.length === plant.expected.unexpected.length
					&& plant.expected.unexpected.every((name, index) => unexpected[index] === name);
			} else {
				expectedMatch = unexpected.length === 1 && unexpected[0]!.includes(plant.expected.unexpected_contains!);
			}
			judged = compileRc === 0 && controlRc === 0 && controlClean && plantRc === 1 && expectedMatch;
			if (!judged) {
				reason = `expected ${JSON.stringify(plant.expected)} but observed ${JSON.stringify(unexpected)} with compile_rc=${String(compileRc)} plant_rc=${String(plantRc)}`;
			}
		}
	} finally {
		work.cleanup();
	}
	const summary: PlantSummary = {
		plant: plant.id,
		compile_rc: compileRc,
		control_rc: controlRc,
		plant_rc: plantRc,
		unexpected_axioms: unexpected,
		control_clean: controlClean,
		judged,
		reason,
	};
	if (!judged) {
		throw Object.assign(new Refusal(`plant ${plant.id} was not judged: ${reason}`), { summary });
	}
	return summary;
}

export async function checkOracleProtocolRefusals(
	packageRoot: string,
	toolchain: Toolchain,
	entry: RegistryEntry,
): Promise<string[]> {
	const otherFamily = entry.family === "bootstrap" ? "registry-control" : "bootstrap";
	const probes: [string, string | undefined][] = [
		["zero-rows", undefined],
		["malformed-json", "{not json\n"],
		["missing-input", `${JSON.stringify({ family: entry.family })}\n`],
		["extra-key", `${JSON.stringify({ family: entry.family, input: false, extra: 1 })}\n`],
		["wrong-family", `${JSON.stringify({ family: otherFamily, input: false })}\n`],
	];
	const refused: string[] = [];
	for (const [label, input] of probes) {
		const result = await runOracle(packageRoot, toolchain, entry, [], input);
		if (result.timed_out || result.truncated) refuse(`protocol probe ${label} timed out or truncated`);
		if (result.rc === 0) refuse(`oracle protocol probe ${label} was accepted`);
		refused.push(label);
	}
	return refused;
}

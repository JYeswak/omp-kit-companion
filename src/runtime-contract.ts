// src/runtime-contract.ts — RUNTIMECONTRACT1 (GapGrill 16636, chief 7583).
//
// One machine-readable runtime contract, one shared language/extension table and one matcher.
// A plan carries a fenced ```json block with `"schema": "omp.runtime-contract.v1"` (or the same
// object inside a `foundations`/`runtime` key). Plan conversion refuses a missing block, a missing
// language line, a non-default language without a Joshua decision id that exists in the ledger and
// names this project (or a standing class), or an async flag that contradicts asupersync.
//
// The same matcher, `checkPathsAgainstContract`, is called at conveyor admission and at land with
// the candidate's new/modified files: a product file whose language is neither the required
// language nor inside an allowed_other_languages path is a refusal naming the exact fix line.
//
// Transition rule (chief 7583): a repository with no block is only warned at admission and land
// until Joshua decides exception classes. Plan conversion stays strict, which is what refuses the
// real c2612a-closet plan (its plan carries no runtime contract).

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, normalize, posix } from "node:path";

export const RUNTIME_CONTRACT_SCHEMA = "omp.runtime-contract.v1";
export const RUNTIME_CONTRACT_SIDECAR_REL = join(".omp", "runtime-contract.json");
export const JOSHUA_DECISIONS_REL = join("decisions", "joshua.jsonl");
export const DEFAULT_REQUIRED_LANGUAGE = "rust";
export const REQUIRED_ASYNC_RUNTIME = "asupersync";
/** The ratified matcher budget: one second, shared by admission and land. */
export const RUNTIME_CONTRACT_BUDGET_MS = 1000;
const MAX_LEDGER_BYTES = 4 * 1024 * 1024;
const MAX_PLAN_BYTES = 8 * 1024 * 1024;
const DECISION_ID = /^J-\d{4}-\d{2}-\d{2}-\d{2}$/;
const STANDING_CLASS = /\b(?:standing|every project|all projects|fleet[- ]wide)\b/i;

/**
 * The one shared file-extension table. Product language detection and the contract both read it;
 * no project declares its own implementation globs or extension list.
 */
export const LANGUAGE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
	rust: Object.freeze([".rs"]),
	python: Object.freeze([".py"]),
	typescript: Object.freeze([".ts", ".tsx", ".mts", ".cts"]),
	javascript: Object.freeze([".js", ".jsx", ".mjs", ".cjs"]),
	go: Object.freeze([".go"]),
	c: Object.freeze([".c", ".h"]),
	cpp: Object.freeze([".cc", ".cpp", ".cxx", ".hpp", ".hh"]),
	java: Object.freeze([".java"]),
	ruby: Object.freeze([".rb"]),
	shell: Object.freeze([".sh", ".bash", ".zsh"]),
	lua: Object.freeze([".lua"]),
	csharp: Object.freeze([".cs"]),
	swift: Object.freeze([".swift"]),
	kotlin: Object.freeze([".kt", ".kts"]),
});

export type AllowedLanguage = {
	language: string;
	paths: string[];
	reason: string;
};

export type RuntimeContract = {
	schema: typeof RUNTIME_CONTRACT_SCHEMA;
	required_language: string;
	reason: string;
	async_required: boolean;
	required_runtime: string | null;
	unsafe_policy: string | null;
	owner_waiver_ref: string | null;
	allowed_other_languages: AllowedLanguage[];
};

export type RuntimeContractIssue = { code: string; message: string; fix: string };

export type RuntimeContractCheck = {
	status: "valid" | "missing" | "invalid";
	contract: RuntimeContract | null;
	issues: RuntimeContractIssue[];
	warnings: string[];
	/** sha256 of the exact foundations block bytes; null when no block was found. */
	block_sha256: string | null;
	block_line: number | null;
};

export type PathViolation = { path: string; language: string; fix: string };

export type PathCheck = {
	violations: PathViolation[];
	budget_exceeded: boolean;
};

type DecisionRow = Record<string, unknown>;

function issue(code: string, message: string, fix: string): RuntimeContractIssue {
	return { code, message, fix };
}

/** Language owning a file path from the shared table; null for an unknown extension. */
export function languageForPath(path: string): string | null {
	const base = posix.basename(path.replaceAll("\\", "/"));
	for (const [language, extensions] of Object.entries(LANGUAGE_EXTENSIONS))
		for (const extension of extensions) if (base.endsWith(extension)) return language;
	return null;
}

/** True when the path is a relative, normalized path pattern with no escaping segment. */
function safeRelativePattern(pattern: string): boolean {
	if (typeof pattern !== "string" || pattern.trim() === "") return false;
	if (pattern.startsWith("/") || pattern.includes("\\")) return false;
	const segments = pattern.split("/");
	return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Translate one shared pattern (`**`, `*`, `?`) to an anchored regex; no nested quantifiers. */
export function patternMatches(pattern: string, path: string): boolean {
	const normalized = path.replaceAll("\\", "/");
	let source = "^";
	for (let index = 0; index < pattern.length; index++) {
		const character = pattern[index]!;
		if (character === "*") {
			if (pattern[index + 1] === "*") {
				source += ".*";
				index += 1;
			} else source += "[^/]*";
		} else if (character === "?") source += "[^/]";
		else if ("\\^$+.()|{}[]".includes(character)) source += "\\" + character;
		else source += character;
	}
	return new RegExp(source + "$").test(normalized);
}

function stringValue(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function objectValue(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** The runtime object inside a fenced JSON block: direct schema, or under `foundations`/`runtime`. */
function runtimeObject(value: unknown): Record<string, unknown> | null {
	const record = objectValue(value);
	if (record === null) return null;
	if (record.schema === RUNTIME_CONTRACT_SCHEMA) return record;
	for (const key of ["foundations", "runtime"] as const) {
		const nested = objectValue(record[key]);
		if (nested !== null && nested.schema === RUNTIME_CONTRACT_SCHEMA) return nested;
	}
	return null;
}

/**
 * Find the contract block in a plan. Fenced ```json (also ```JSON or bare ``` with JSON content)
 * blocks are scanned in order; the first block whose object (or `foundations`/`runtime` member)
 * declares the schema wins. The block's own bytes are hashed so the plan revision can bind them.
 */
export function parseRuntimeContractFromPlan(source: string): { raw: Record<string, unknown>; sha256: string; line: number } | null {
	const lines = source.split("\n");
	let fence: { marker: string; start: number; body: string[] } | null = null;
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]!;
		const opened = /^(\s*)(`{3,}|~{3,})\s*([A-Za-z0-9_-]*)\s*$/.exec(line);
		if (fence === null) {
			if (opened !== null) fence = { marker: opened[2]![0]!.repeat(opened[2]!.length), start: index + 1, body: [] };
			continue;
		}
		if (opened !== null && opened[2]![0] === fence.marker[0] && opened[2]!.length >= fence.marker.length) {
			const text = fence.body.join("\n");
			const start = fence.start;
			fence = null;
			if (!text.trim().startsWith("{")) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(text);
			} catch {
				continue;
			}
			const runtime = runtimeObject(parsed);
			if (runtime === null) continue;
			return { raw: runtime, sha256: createHash("sha256").update(text).digest("hex"), line: start };
		}
		fence.body.push(line);
	}
	return null;
}

/** Parse one contract object. `null` when the object cannot be a runtime contract at all. */
export function parseRuntimeContract(raw: Record<string, unknown>): RuntimeContract {
	const allowedRaw = Array.isArray(raw.allowed_other_languages) ? raw.allowed_other_languages : [];
	const allowed: AllowedLanguage[] = allowedRaw.map((entry) => {
		const record = objectValue(entry) ?? {};
		return {
			language: stringValue(record.language) ?? "",
			paths: Array.isArray(record.paths) ? record.paths.map((path) => typeof path === "string" ? path.trim() : "") : [],
			reason: stringValue(record.reason) ?? "",
		};
	});
	return {
		schema: RUNTIME_CONTRACT_SCHEMA,
		required_language: stringValue(raw.required_language) ?? "",
		reason: stringValue(raw.reason) ?? stringValue(raw.required_language_reason) ?? "",
		async_required: typeof raw.async_required === "boolean" ? raw.async_required : false,
		required_runtime: stringValue(raw.required_runtime),
		unsafe_policy: stringValue(raw.unsafe_policy),
		owner_waiver_ref: stringValue(raw.owner_waiver_ref),
		allowed_other_languages: allowed,
	};
}

function readJsonlRows(path: string): DecisionRow[] {
	let size: number;
	try {
		size = statSync(path).size;
	} catch {
		return [];
	}
	if (size > MAX_LEDGER_BYTES) return [];
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	const rows: DecisionRow[] = [];
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		try {
			const parsed: unknown = JSON.parse(line);
			const record = objectValue(parsed);
			if (record !== null) rows.push(record);
		} catch {
			// A malformed line is not an entry: the id it might have carried is not evidence.
		}
	}
	return rows;
}

/** Read Joshua's decision ledger at `<repo>/decisions/joshua.jsonl`; absent or malformed lines are no entry. */
export function readJoshuaDecisionLedger(repoRoot: string): DecisionRow[] {
	return readJsonlRows(join(repoRoot, JOSHUA_DECISIONS_REL));
}

function decisionIdOf(row: DecisionRow): string | null {
	for (const key of ["id", "decision_id", "decision"] as const) {
		const value = stringValue(row[key]);
		if (value !== null && DECISION_ID.test(value)) return value;
	}
	return null;
}

function rowNamesProject(row: DecisionRow, mission: string, project: string): boolean {
	const text = Object.values(row).filter((value) => typeof value === "string").join("\n");
	if (STANDING_CLASS.test(text)) return true;
	const haystack = text.toLowerCase();
	for (const name of [mission, project]) {
		const needle = name.toLowerCase().trim();
		if (needle !== "" && haystack.includes(needle)) return true;
	}
	return false;
}

function validateException(
	raw: Record<string, unknown>, contract: RuntimeContract, repoRoot: string | null, mission: string,
): RuntimeContractIssue[] {
	const issues: RuntimeContractIssue[] = [];
	const waiver = contract.owner_waiver_ref;
	const project = repoRoot === null ? mission : posix.basename(repoRoot.replaceAll("\\", "/"));
	if (contract.required_language !== DEFAULT_REQUIRED_LANGUAGE && waiver === null)
		issues.push(issue("RUNTIME_CONTRACT_EXCEPTION_INVALID",
			`required_language is ${JSON.stringify(contract.required_language)}, not the default ${DEFAULT_REQUIRED_LANGUAGE}, and no owner_waiver_ref names the Joshua decision that allows it`,
			`Add "owner_waiver_ref": "J-YYYY-MM-DD-NN" naming a decision in ${JOSHUA_DECISIONS_REL} that names this project or a standing class, or set "required_language": "${DEFAULT_REQUIRED_LANGUAGE}".`));
	if (waiver === null) return issues;
	if (!DECISION_ID.test(waiver)) {
		issues.push(issue("RUNTIME_CONTRACT_EXCEPTION_INVALID",
			`owner_waiver_ref ${JSON.stringify(waiver)} is not a decision-ledger id (J-YYYY-MM-DD-NN)`,
			`Replace owner_waiver_ref with the exact J-YYYY-MM-DD-NN recorded in ${JOSHUA_DECISIONS_REL}; free text is not a waiver.`));
		return issues;
	}
	if (repoRoot === null) {
		issues.push(issue("RUNTIME_CONTRACT_EXCEPTION_UNVERIFIED",
			`owner_waiver_ref ${waiver} cannot be verified without a repository root and ${JOSHUA_DECISIONS_REL}`,
			`Run the check with the repository root that holds ${JOSHUA_DECISIONS_REL}.`));
		return issues;
	}
	const row = readJoshuaDecisionLedger(repoRoot).find((entry) => decisionIdOf(entry) === waiver) ?? null;
	if (row === null)
		issues.push(issue("RUNTIME_CONTRACT_EXCEPTION_NOT_IN_LEDGER",
			`owner_waiver_ref ${waiver} is not recorded in ${JOSHUA_DECISIONS_REL}`,
			`Record the decision in ${JOSHUA_DECISIONS_REL} with id ${waiver}, or remove the waiver and use ${DEFAULT_REQUIRED_LANGUAGE}.`));
	else if (!rowNamesProject(row, mission, project))
		issues.push(issue("RUNTIME_CONTRACT_EXCEPTION_UNSCOPED",
			`decision ${waiver} exists but does not name ${project} or a standing class`,
			`Record a decision that names ${project} (or a standing class) under ${waiver}, or use ${DEFAULT_REQUIRED_LANGUAGE}.`));
	return issues;
}

export type ValidateOptions = { repoRoot?: string | null; mission?: string };

/**
 * Validate a parsed contract object. The default language is Rust: a missing language line, a
 * missing reason, or a non-Rust language without a valid ledger decision is a refusal. Async is a
 * required yes/no: `true` demands asupersync; `false` records "no async" and refuses a contradicting
 * runtime. Allowed other languages must use the shared table, carry a relative path and a reason.
 */
export function validateRuntimeContract(raw: Record<string, unknown>, options: ValidateOptions = {}): RuntimeContractCheck {
	const contract = parseRuntimeContract(raw);
	const issues: RuntimeContractIssue[] = [];
	const warnings: string[] = [];
	const repoRoot = options.repoRoot === undefined || options.repoRoot === null ? null : options.repoRoot;
	const mission = (options.mission ?? "").trim();
	const language = contract.required_language;
	if (language === "")
		issues.push(issue("RUNTIME_CONTRACT_LANGUAGE_MISSING",
			"the runtime contract has no required_language; a missing line is a refusal, never an unspecified default",
			`Add "required_language": "${DEFAULT_REQUIRED_LANGUAGE}" and a "reason" stating why.`));
	else if (!Object.hasOwn(LANGUAGE_EXTENSIONS, language))
		issues.push(issue("RUNTIME_CONTRACT_LANGUAGE_UNKNOWN",
			`required_language ${JSON.stringify(language)} is not in the shared file-extension table`,
			`Use one of: ${Object.keys(LANGUAGE_EXTENSIONS).join(", ")}.`));
	if (contract.reason === "")
		issues.push(issue("RUNTIME_CONTRACT_REASON_MISSING",
			"the runtime contract has no reason for its required language",
			`Add "reason": "<why this language serves the owner request>" beside required_language.`));
	if (typeof raw.async_required !== "boolean")
		issues.push(issue("RUNTIME_CONTRACT_ASYNC_MISSING",
			"the runtime contract does not state async_required true or false",
			`Add "async_required": true with "required_runtime": "${REQUIRED_ASYNC_RUNTIME}", or "async_required": false for a synchronous library.`));
	else if (contract.async_required && (contract.required_runtime ?? "").toLowerCase() !== REQUIRED_ASYNC_RUNTIME)
		issues.push(issue("RUNTIME_CONTRACT_RUNTIME_REQUIRED",
			`async_required is true but required_runtime is ${JSON.stringify(contract.required_runtime)}, not ${REQUIRED_ASYNC_RUNTIME}`,
			`Set "required_runtime": "${REQUIRED_ASYNC_RUNTIME}" or state "async_required": false with a reason.`));
	else if (!contract.async_required && contract.required_runtime !== null
		&& !["", "none", "no-async", "sync", "no async"].includes(contract.required_runtime.toLowerCase()))
		issues.push(issue("RUNTIME_CONTRACT_RUNTIME_CONTRADICTION",
			`async_required is false but required_runtime is ${JSON.stringify(contract.required_runtime)}`,
			`Remove required_runtime (or set it to "none") for a synchronous project; ${REQUIRED_ASYNC_RUNTIME} is required only where async code exists.`));
	if (contract.unsafe_policy !== null && contract.unsafe_policy !== "forbid-unsafe" && contract.unsafe_policy !== "named-exception")
		warnings.push(`unsafe_policy ${JSON.stringify(contract.unsafe_policy)} is neither forbid-unsafe nor named-exception`);
	const seen = new Set<string>();
	for (const allowed of contract.allowed_other_languages) {
		const label = allowed.language === "" ? "(missing language)" : allowed.language;
		if (allowed.language === "" || !Object.hasOwn(LANGUAGE_EXTENSIONS, allowed.language))
			issues.push(issue("RUNTIME_CONTRACT_ALLOWED_LANGUAGE_INVALID",
				`allowed_other_languages entry ${label} is not a language in the shared extension table`,
				`Use one of: ${Object.keys(LANGUAGE_EXTENSIONS).join(", ")}.`));
		else if (allowed.language === language)
			issues.push(issue("RUNTIME_CONTRACT_ALLOWED_LANGUAGE_REDUNDANT",
				`allowed_other_languages repeats the required language ${language}`,
				`Remove the ${language} entry: the required language is always allowed.`));
		if (allowed.paths.length === 0 || allowed.paths.some((path) => !safeRelativePattern(path)))
			issues.push(issue("RUNTIME_CONTRACT_ALLOWED_PATH_INVALID",
				`allowed_other_languages entry ${label} needs at least one relative path pattern (no absolute path or .. segment)`,
				`Write paths such as ["tools/media/**", "tests/**"] relative to the repository root.`));
		if (allowed.reason === "")
			issues.push(issue("RUNTIME_CONTRACT_ALLOWED_REASON_MISSING",
				`allowed_other_languages entry ${label} has no reason`,
				`Add "reason": "<why ${label} stays at this boundary>".`));
		const key = `${allowed.language}\u0000${allowed.paths.join("\u0000")}`;
		if (seen.has(key)) issues.push(issue("RUNTIME_CONTRACT_ALLOWED_DUPLICATE", `allowed_other_languages repeats ${label} with the same paths`, "Keep one entry per language and path set."));
		seen.add(key);
	}
	issues.push(...validateException(raw, contract, repoRoot, mission));
	if (issues.length === 0 && language !== DEFAULT_REQUIRED_LANGUAGE && contract.owner_waiver_ref !== null)
		warnings.push(`exception accepted under decision ${contract.owner_waiver_ref} for ${language}`);
	return { status: issues.length === 0 ? "valid" : "invalid", contract, issues, warnings, block_sha256: null, block_line: null };
}

/**
 * Check a plan's foundations block. `strict` refuses a missing block (plan conversion); otherwise a
 * missing block is the transition warning (conveyor admission and land on an existing repository).
 */
export function checkPlanRuntimeContract(
	source: string, options: ValidateOptions & { strict?: boolean } = {},
): RuntimeContractCheck {
	const found = parseRuntimeContractFromPlan(source);
	if (found === null) {
		const strict = options.strict === true;
		return {
			status: strict ? "missing" : "missing",
			contract: null,
			issues: strict ? [issue("RUNTIME_CONTRACT_MISSING",
				"the plan has no machine-readable runtime contract",
				`Add a fenced \`\`\`json block: {"schema": "${RUNTIME_CONTRACT_SCHEMA}", "required_language": "${DEFAULT_REQUIRED_LANGUAGE}", "reason": "...", "async_required": false, "allowed_other_languages": []}.`)] : [],
			warnings: strict ? [] : [`runtime contract: plan has no ${RUNTIME_CONTRACT_SCHEMA} block; transition warning until Joshua fixes the exception classes`],
			block_sha256: null,
			block_line: null,
		};
	}
	const checked = validateRuntimeContract(found.raw, options);
	return { ...checked, status: checked.status === "valid" ? "valid" : "invalid", block_sha256: found.sha256, block_line: found.line };
}

/** Read a repo-level sidecar contract (`.omp/runtime-contract.json`), or null when absent/invalid JSON. */
export function readRuntimeContractSidecar(repoRoot: string): { raw: Record<string, unknown>; sha256: string } | null {
	const path = join(repoRoot, RUNTIME_CONTRACT_SIDECAR_REL);
	let size: number;
	try {
		size = statSync(path).size;
	} catch {
		return null;
	}
	if (size > MAX_PLAN_BYTES) return null;
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	const runtime = runtimeObject(parsed);
	if (runtime === null) return null;
	return { raw: runtime, sha256: createHash("sha256").update(text).digest("hex") };
}

/**
 * The one path matcher used at conveyor admission and at land. A changed product file is a
 * violation when its language is neither the required language nor allowed for that exact path.
 * The returned fix line names the file and the contract edit that would allow it.
 */
export function checkPathsAgainstContract(
	contract: RuntimeContract,
	paths: readonly string[],
	options: { now?: () => number; budgetMs?: number; location?: string } = {},
): PathCheck {
	const now = options.now ?? (() => performance.now());
	const budgetMs = options.budgetMs ?? RUNTIME_CONTRACT_BUDGET_MS;
	const started = now();
	const location = options.location ?? "the plan's runtime contract";
	const violations: PathViolation[] = [];
	for (const rawPath of paths) {
		const path = normalize(rawPath.replaceAll("\\", "/")).replaceAll("\\", "/");
		if (path.startsWith("../") || path === "..") continue;
		const language = languageForPath(path);
		if (language === null || language === contract.required_language) continue;
		const allowed = contract.allowed_other_languages.some((entry) =>
			entry.language === language && entry.paths.some((pattern) => patternMatches(pattern, path)));
		if (allowed) continue;
		const directory = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) + "/**" : path;
		violations.push({
			path,
			language,
			fix: `BLOCKED:runtime-contract: ${path} is ${language}, but ${location} requires ${contract.required_language}. Fix: convert ${path} to ${contract.required_language}, or add {"language": "${language}", "paths": ["${directory}"], "reason": "<why ${language} stays at this boundary>"} to allowed_other_languages.`,
		});
	}
	return { violations, budget_exceeded: now() - started > budgetMs };
}

/** Paths from `git diff-tree` output; separators normalized and empties dropped. */
export function splitChangedPaths(output: string): string[] {
	return output.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.includes("\0"));
}

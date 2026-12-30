import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, readSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { record } from "./mcp-sources.ts";
import { lineCount, median, numberValue, positiveInteger, positiveRound, scoreEndStateMetrics, stableJson, stringValue, type EndStatePut as MetricWriter } from "./planning-end-state.ts";
import { readUserFleetRepos } from "./fleet-user-config.ts";
import { PLANNING_PROCESS_VERSION, planningProcessVersionFailure } from "./planning-version.ts";
import { PLAN_TRACKER_ISSUES_REL, planVerdictPath, readPlanRegistry, recordPlanVerdict, type PlanConfigEntry } from "./plan-gate.ts";
import { parseTrackerRows, readBoundPlan, readScopedPlanGraph, type PlanSnapshot } from "./plan-verdict.ts";
import { runSync } from "./kitlib/run.ts";
import { planSliceDigests } from "./planning-convert.ts";
import type { PresentationResult } from "./output.ts"; import { scoreClaimCitations } from "./planning-cite.ts"; import { scorePlanSkillsMetric } from "./planning-skills.ts"; import { scorePlanMustEnforcers } from "./planning-must-enforcer.ts";
import { planSuccessorLines, scorePlanSuccessor } from "./planning-successor.ts"; import { planCoverageLines, scorePlanCoverageMatrix } from "./planning-coverage-matrix.ts";
import { PLAN_BACKOUT_METRIC, planBackoutLines, scorePlanBackout } from "./planning-backout.ts";
import { freshRepoText } from "./planning-score-fresh.ts";
export type PlanningStatus = "PASS" | "FAIL" | "UNKNOWN" | "NOT_APPLICABLE";
export type PlanningMetric = { value: unknown; target: unknown; status: PlanningStatus; weight: number; evidence?: Record<string, unknown> };
export type PlanningBead = Record<string, unknown>;
export type PlanningCommit = {
	sha: string;
	subject: string;
	timestamp: number;
	changedPaths?: readonly string[];
	planDiffRatio?: number | null;
};
export type BeadBreadthLimits = { maxFiles: number; maxComponents: number };
export type BeadBreadthSpan = {
	id: string;
	title: string;
	files: string[];
	components: string[];
	file_count: number;
	component_count: number;
	split_suggestion: string;
};
type DeclaredScopeComponent = { name: string; files: string[]; basis: string };
type DeclaredBeadScope = {
	version: 1;
	kind: "code" | "operational";
	files: string[];
	basis: string;
	read_only?: string[];
	components?: DeclaredScopeComponent[];
};
type BeadScopeResolution =
	| { kind: "legacy"; files: string[] | null }
	| { kind: "declared"; files: string[]; declaration: DeclaredBeadScope }
	| { kind: "invalid"; files: string[] | null; reason: string };
export type BeadBreadthAnalysis = {
	active_beads: number;
	checked_beads: number;
	oversized_beads: BeadBreadthSpan[];
	unknown_ids: string[];
	declared_scopes?: Array<DeclaredBeadScope & { id: string }>;
	scope_errors?: Array<{ id: string; reason: string }>;
};
export type LocalCheckReceipt = { sha?: unknown; exit_code?: unknown; time?: unknown };
type PlanningHostedRun = {
	databaseId: number;
	workflowDatabaseId: number;
	workflowName: string;
	headSha: string;
	status: string;
	conclusion: string;
	createdAt: string;
	attempt: number;
};
export type PlanningCiEvidence = {
	mode?: string;
	check?: string;
	configurationError?: string;
	branchHeadSha?: string | null;
	requiredWorkflow?: string;
	workflowId?: number;
	workflowPath?: string;
	run?: PlanningHostedRun | null;
	localReceipts?: readonly LocalCheckReceipt[] | null;
};
export type PlanningScoreSnapshot = {
	repoPath: string;
	trackerPath: string;
	mission: string;
	planPath: string | null;
	planExists: boolean | null;
	planText?: string | null;
	/** Absent uses draft tags; null means a configured but invalid reference. */
	planFirstCommit?: string | null;
	repoCommits: readonly PlanningCommit[] | null;
	trackerCommits: readonly PlanningCommit[] | null;
	beads: readonly PlanningBead[] | null;
	/** Scoring time; null when the caller scores without a clock (plan_ship_ratio_7d is then UNKNOWN). */
	nowEpochSeconds: number | null;
	polishPreviousBeads?: readonly PlanningBead[] | null;
	polishCurrentBeads?: readonly PlanningBead[] | null;
	stage?: string;
	reviewRounds?: ReviewRounds | null;
	ci: PlanningCiEvidence;
};
export type PlanningScoreTuning = {
	targets: Record<string, number | boolean>;
	weights: Record<string, number>;
};
export type MissionScore = {
	kind: "mission" | "overall";
	repo: string;
	mission: string;
	stage?: string;
	status: PlanningStatus;
	weighted_score: number | null;
	metrics: Record<string, PlanningMetric>;
};
type TaggedSubject = { mission: string; action: string };
type FleetRepo = { name: string; path: string; tracker?: string; planConfig?: string };
/** Review rounds read from a plan config's review dir (round<label>-*.md files and findings.jsonl `round`). */
export type ReviewRounds = { labels: string[]; files: number; last_commit: string | null; last_diff: number | null };
export type { PlanConfigEntry } from "./plan-gate.ts";
export type LoadedPlanningScoreConfig = {
	raw: Record<string, unknown>;
	tuning: PlanningScoreTuning;
	fleet: FleetRepo[];
	planDefault: string;
};
type RepositoryScoreContext = {
	repoPath: string;
	trackerPath: string;
	config: LoadedPlanningScoreConfig;
	planConfig: PlanConfigEntry | null;
	repoCommits: readonly PlanningCommit[];
	trackerCommits: readonly PlanningCommit[];
	beads: PlanningBead[] | null;
	ci: PlanningCiEvidence;
	home: string;
	nowEpochSeconds: number;
};
const SECONDS_PER_DAY = 86_400;
const MAX_TOML_BYTES = 1_048_576;
const MAX_TRACKER_BYTES = 64 * 1_048_576;
const MAX_TRACKER_HISTORY_BYTES = 512 * 1_048_576;
const MAX_RECEIPT_BYTES = 1_048_576;
const ROUND_FILE = /^round[_-]?(\d{1,4}[a-z]?)[-_.]/i;
const SCORE_METRIC_NAMES = ["plan_present","plan_rounds","plan_last_diff","converted_once","coverage_checks","polish_rounds","polish_last_changed","bead_self_contained","bead_breadth","plan_to_code_hours","plan_ship_ratio_7d","main_green","plan_end_state","plan_end_state_visual","claim_citations","plan_skills","plan_successor","plan_coverage_matrix","plan_must_enforcer",PLAN_BACKOUT_METRIC] as const;
const HISTORICAL_METRICS = ["plan_present", "plan_rounds", "plan_last_diff", "converted_once", "coverage_checks", "polish_rounds", "polish_last_changed", "plan_to_code_hours"] as const;
const CODE_EXTENSIONS = new Set([".c", ".cc", ".cpp", ".cs", ".go", ".h", ".hpp", ".java", ".js", ".jsx", ".mjs", ".php", ".py", ".rb", ".rs", ".sh", ".swift", ".ts", ".tsx", ".vue"]);
const ROOT_BREADTH_EXTENSIONS: Record<string, true> = {
	".md": true, ".json": true, ".toml": true, ".yaml": true, ".yml": true, ".txt": true,
	".jsonl": true, ".tsv": true, ".xml": true, ".html": true, ".css": true, ".sql": true,
	".csv": true, ".lock": true, ".plist": true, ".ini": true, ".patch": true,
};
function safePathStat(path: string): "missing" | "file" | "directory" | "unsafe" {
	try {
		const stat = lstatSync(path);
		if (stat.isFile() && !stat.isSymbolicLink()) return "file";
		if (stat.isDirectory() && !stat.isSymbolicLink()) return "directory";
		return "unsafe";
	} catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unsafe"; }
}
function safeRead(path: string, maxBytes: number): string | null {
	try {
		const stat = lstatSync(path); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) return null;
		return readFileSync(path, "utf8");
	} catch { return null; }
}
function gitText(cwd: string, args: readonly string[], timeout = 30_000, maxBuffer = 64 * 1_048_576): string | null {
	try {
		const result = runSync(["git", ...args], { cwd, deadline_s: timeout / 1000, max_output_bytes: maxBuffer });
		if (result.rc !== 0 || result.truncated) return null;
		return new TextDecoder("utf-8").decode(result.stdout);
	} catch { return null; }
}
function parseTag(subject: string, kind: "plan" | "beads"): TaggedSubject | null {
	const prefix = kind + "(";
	if (!subject.startsWith(prefix)) return null;
	const end = subject.indexOf("):", prefix.length);
	if (end <= prefix.length) return null;
	const mission = subject.slice(prefix.length, end).trim();
	if (!mission || mission.includes("/") || mission.includes("\\") || mission.includes("..")) return null;
	// The commit-msg verification-level hook requires one "[level]" in every subject, so a trailing
	// level tag is part of the convention, not part of the action. Only the hook's six levels strip.
	return { mission, action: subject.slice(end + 2).replace(/ \[(?:pending|selftest|test|mutation|oracle|live)\]$/i, "").trim() };
}
function mergeCommits(repoCommits: readonly PlanningCommit[], trackerCommits: readonly PlanningCommit[]): PlanningCommit[] {
	const rows = new Map<string, PlanningCommit>();
	for (const item of [...repoCommits, ...trackerCommits]) if (!rows.has(item.sha)) rows.set(item.sha, item);
	return [...rows.values()].sort((left, right) => left.timestamp - right.timestamp || left.sha.localeCompare(right.sha));
}
function conversionCount(commits: readonly PlanningCommit[], mission: string): number {
	return commits.reduce((count, item) => {
		const tag = parseTag(item.subject, "beads");
		return tag?.mission === mission && (tag.action === "convert" || tag.action === "reconcile") ? count + 1 : count;
	}, 0);
}
function metric(value: unknown, target: unknown, status: PlanningStatus, weight: number, evidence?: Record<string, unknown>): PlanningMetric {
	return { value, target, status, weight, ...(evidence ? { evidence } : {}) };
}
function isCodePath(path: string): boolean {
	if (path.startsWith(".beads/") || path.startsWith("docs/") || path.startsWith("changelog.d/") || path.startsWith("skills/") || path.startsWith("config/")) return false;
	const dot = path.lastIndexOf(".");
	return dot >= 0 && CODE_EXTENSIONS.has(path.slice(dot).toLowerCase());
}
function isCodeCommit(commit: PlanningCommit): boolean {
	if (parseTag(commit.subject, "plan") || parseTag(commit.subject, "beads")) return false;
	return (commit.changedPaths ?? []).some(isCodePath);
}
function isPlanningCommit(commit: PlanningCommit): boolean {
	return parseTag(commit.subject, "plan") !== null || parseTag(commit.subject, "beads") !== null;
}
function isPolishRound(commit: PlanningCommit, mission: string): boolean {
	const tag = parseTag(commit.subject, "beads");
	return tag?.mission === mission && tag.action.startsWith("polish round ") && positiveRound(tag.action.slice("polish round ".length));
}
function issueText(bead: PlanningBead): string {
	return [stringValue(bead.title) ?? "", stringValue(bead.description) ?? "", stringValue(bead.acceptance_criteria) ?? ""].join("\n");
}
function hasIssueLabel(bead: PlanningBead, expected: string): boolean {
	if (!Array.isArray(bead.labels)) return false;
	for (const label of bead.labels) if (label === expected) return true;
	return false;
}
function hasMissionOrPlanReference(bead: PlanningBead, label: "plan" | "mission", mission: string, planPath: string | null): boolean {
	return hasIssueLabel(bead, label + ":" + mission) || (planPath !== null && issueText(bead).includes(planPath));
}
function isPlanBead(bead: PlanningBead, mission: string, planPath: string | null): boolean {
	return hasMissionOrPlanReference(bead, "plan", mission, planPath);
}
function isMissionBead(bead: PlanningBead, mission: string, planPath: string | null): boolean {
	return bead.issue_type !== "epic" && ((typeof bead.external_ref === "string" && bead.external_ref.startsWith(mission + ":"))
		|| hasMissionOrPlanReference(bead, "mission", mission, planPath));
}
function isParked(bead: PlanningBead): boolean {
	const status = stringValue(bead.status)?.toLowerCase();
	return status === "parked" || status === "deferred" || hasIssueLabel(bead, "parked") || hasIssueLabel(bead, "deferred");
}
/** A git revision or range designator rather than a directory: HEAD, HEAD~2, HEAD^, a hex sha, @, @{upstream}. */
const REVISION_QUALIFIER = /^(?:[0-9a-f]{4,40}|HEAD(?:[~^]\d*)*|@(?:\{[^}]*\})?)$/i;
/** Real root dotfiles a bare token may name. Any other bare `.name` is command syntax (a jq or JSON
 *  field reference such as `.author`), not a file, so it must not count as a component. */
const ROOT_BREADTH_FILES: Record<string, true> = {
	".gitignore": true, ".gitattributes": true, ".editorconfig": true, ".npmrc": true, ".nvmrc": true, ".env": true,
};
function normalizedBreadthPath(raw: string): string | null {
	const leading = "`'\"([{<";
	const trailing = "`'\".,;:!?)]}>";
	let start = 0;
	let end = raw.length;
	while (start < end && leading.includes(raw[start]!)) start++;
	while (end > start && trailing.includes(raw[end - 1]!)) end--;
	let path = raw.slice(start, end);
	// PLANSCOREBREADTH1: a revision-qualified reference (`git show HEAD~1:scripts/measure.py`,
	// `<rev>:path`) names the same file at another revision. Left whole it becomes a second
	// component for one file, so a bead reads as oversized when its real footprint is at the limit.
	const revColon = path.indexOf(":");
	if (revColon > 0) {
		const qualifier = path.slice(0, revColon);
		const target = path.slice(revColon + 1);
		if (!qualifier.includes("/") && REVISION_QUALIFIER.test(qualifier)) path = target;
	}
	// PLANSCOREBREADTH2: a shell assignment inside a backticked command (`D=docs/evidence/x.md`) is
	// command syntax, not a path - the same class as the revision qualifier. The house rule already
	// treats a token containing `=` as not-a-path, so a bad token stops inflating a bead's components.
	if (path.includes("=")) return null;
	const colon = path.lastIndexOf(":");
	if (colon > path.lastIndexOf("/")) {
		const suffix = path.slice(colon + 1).split("-");
		let numericSuffix = suffix.length > 0;
		for (const part of suffix) {
			if (!part.length) { numericSuffix = false; break; }
			for (const char of part) {
				if (char < "0" || char > "9") { numericSuffix = false; break; }
			}
			if (!numericSuffix) break;
		}
		if (numericSuffix) path = path.slice(0, colon);
	}
	if (path.startsWith("./")) path = path.slice(2);
	if (!path || path.startsWith("/") || path.includes("\\") || path.includes("://") || path.includes("*") || path.includes("?"))
		return null;
	const parts = path.split("/");
	for (const part of parts) if (!part || part === "." || part === "..") return null;
	const filename = parts.at(-1)!;
	const dot = filename.lastIndexOf(".");
	if (dot === 0) return filename.length > 1 && ROOT_BREADTH_FILES[filename.toLowerCase()] === true ? path : null;
	if (dot <= 0 || dot === filename.length - 1) return null;
	const extension = filename.slice(dot).toLowerCase();
	if (parts.length === 1 && !CODE_EXTENSIONS.has(extension) && ROOT_BREADTH_EXTENSIONS[extension] !== true) return null;
	const suffix = filename.slice(dot + 1);
	for (const char of suffix) if (char < "0" || char > "9") return path;
	return null;
}
function collectBreadthPathTokens(text: string, files: Set<string>): void {
	let start = 0;
	while (start < text.length) {
		while (start < text.length && (text[start] === "," || text[start] === ";" || text[start]!.trim().length === 0)) start++;
		if (start >= text.length) break;
		let end = start;
		while (end < text.length && text[end] !== "," && text[end] !== ";" && text[end]!.trim().length > 0) end++;
		const path = normalizedBreadthPath(text.slice(start, end));
		if (path) files.add(path);
		start = end + 1;
	}
}
function explicitAcceptanceFiles(acceptance: string): string[] | null {
	const files = new Set<string>();
	let cursor = 0;
	while (cursor < acceptance.length) {
		const start = acceptance.indexOf("`", cursor);
		if (start < 0) break;
		let width = 1;
		while (acceptance[start + width] === "`") width++;
		const marker = "`".repeat(width);
		const end = acceptance.indexOf(marker, start + width);
		if (end < 0) return null;
		const code = acceptance.slice(start + width, end);
		collectBreadthPathTokens(code, files);
		cursor = end + width;
	}
	return [...files].sort();
}
function contractBreadthFiles(bead: PlanningBead, acceptanceFiles: string[] | null): string[] | null {
	if (acceptanceFiles === null) return null;
	const files = new Set(acceptanceFiles);
	for (const field of [bead.acceptance_criteria, bead.description, bead.design]) {
		const candidates = new Set<string>();
		collectBreadthPathTokens(stringValue(field) ?? "", candidates);
		for (const path of candidates) {
			if (path.startsWith("-") || path.includes("=")) continue;
			if (path.includes("/") || CODE_EXTENSIONS.has(path.slice(path.lastIndexOf(".")).toLowerCase())) files.add(path);
		}
	}
	return [...files].sort();
}
function canonicalScopePaths(entries: readonly unknown[], field: string): Set<string> | string {
	const paths = new Set<string>();
	for (const entry of entries) {
		if (typeof entry !== "string") return `Source-Scope ${field} must contain canonical paths`;
		const path = normalizedBreadthPath(entry);
		if (!path || path !== entry) return `invalid Source-Scope ${field} path: ${entry}`;
		paths.add(path);
	}
	return paths;
}
/** Membership is machine-checked; functional cohesion still needs non-author source review. */
function componentOwnership(entries: readonly unknown[], files: readonly string[]): DeclaredScopeComponent[] | string {
	const remaining = new Set<string>();
	for (const file of files) if (!isBreadthBookkeeping(file)) remaining.add(file);
	const names = new Set<string>();
	const components: DeclaredScopeComponent[] = [];
	for (const entry of entries) {
		if (!record(entry) || Object.keys(entry).length !== 3 ||
			typeof entry.name !== "string" || !entry.name.trim() ||
			typeof entry.basis !== "string" || !entry.basis.trim() || !Array.isArray(entry.files)) {
			return "Source-Scope components require a name, product files and a nonempty source basis";
		}
		const name = entry.name.trim();
		if (names.has(name)) return `duplicate Source-Scope component name: ${name}`;
		names.add(name);
		const owned = canonicalScopePaths(entry.files, "component files");
		if (typeof owned === "string") return owned;
		if (!owned.size) return `Source-Scope component has no product files: ${name}`;
		if (owned.size !== entry.files.length) return `Source-Scope component repeats a product file: ${name}`;
		for (const file of owned) {
			if (!remaining.delete(file)) return `Source-Scope component repeats or claims an unplanned, read-only or bookkeeping file: ${file}`;
		}
		components.push({ name, files: [...owned].sort(), basis: entry.basis.trim() });
	}
	if (remaining.size) return `Source-Scope component ownership omits planned product files: ${[...remaining].sort().join(", ")}`;
	return components.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}
function resolveBeadBreadthScope(bead: PlanningBead): BeadScopeResolution {
	const legacy = explicitAcceptanceFiles(stringValue(bead.acceptance_criteria) ?? "");
	const declarations = (stringValue(bead.notes) ?? "").split("\n")
		.map(line => line.trim()).filter(line => line.startsWith("Source-Scope:"));
	if (!declarations.length) return { kind: "legacy", files: legacy };
	const files = contractBreadthFiles(bead, legacy);
	const invalid = (reason: string, knownFiles: string[] | null = files): BeadScopeResolution =>
		({ kind: "invalid", files: knownFiles, reason });
	if (declarations.length !== 1) return invalid("multiple Source-Scope declarations");
	if (files === null) return invalid("unparseable acceptance scope; metadata cannot erase it");
	let value: unknown;
	try { value = JSON.parse(declarations[0]!.slice("Source-Scope:".length).trim()); } catch { return invalid("malformed Source-Scope JSON"); }
	if (!record(value) || Object.keys(value).length !== 4 + Number(value.read_only !== undefined) + Number(value.components !== undefined) ||
		value.version !== 1 || (value.kind !== "code" && value.kind !== "operational") || !Array.isArray(value.files) ||
		(value.read_only !== undefined && !Array.isArray(value.read_only)) ||
		(value.components !== undefined && !Array.isArray(value.components)) ||
		typeof value.basis !== "string" || !value.basis.trim()) {
		return invalid("Source-Scope requires version 1, kind, files and basis; only read_only paths and component ownership are optional");
	}
	const declared = canonicalScopePaths(value.files, "files");
	if (typeof declared === "string") return invalid(declared);
	const readOnly = value.read_only === undefined ? null : canonicalScopePaths(value.read_only, "read_only");
	if (typeof readOnly === "string") return invalid(readOnly);
	if (readOnly) for (const path of readOnly) if (declared.has(path)) return invalid(`Source-Scope path is both planned and read-only: ${path}`);
	if (value.kind === "code" && !declared.size) return invalid("code Source-Scope cannot declare zero files");
	const missing = files.filter(path => !declared.has(path) && !readOnly?.has(path));
	if (missing.length) return invalid(`Source-Scope omits known contract files: ${missing.join(", ")}`);
	if (value.kind === "operational" && declared.size) return invalid("operational Source-Scope must declare zero source files");
	const declaration: DeclaredBeadScope = {
		version: 1, kind: value.kind, files: [...declared].sort(), basis: value.basis.trim(),
	};
	if (readOnly) declaration.read_only = [...readOnly].sort();
	if (value.components !== undefined) {
		const ownership = componentOwnership(value.components, declaration.files);
		if (typeof ownership === "string") return invalid(ownership, declaration.files);
		declaration.components = ownership;
	}
	return { kind: "declared", files: declaration.files, declaration };
}
function breadthComponent(path: string): string {
	const parts = path.split("/");
	const filename = parts.at(-1)!;
	const dot = filename.lastIndexOf(".");
	const stem = dot > 0 ? filename.slice(0, dot) : filename;
	if (parts.length === 1) return "root/" + stem;
	if (parts.length === 2) return parts[0]! + "/" + stem;
	return parts.slice(0, 2).join("/");
}
/** Required release/status bookkeeping still counts toward the all-file limit. */
function isBreadthBookkeeping(path: string): boolean {
	return path === "ROADMAP.md" || (path.startsWith("changelog.d/") &&
		path.endsWith(".md") && path.lastIndexOf("/") === "changelog.d".length);
}
function breadthSplitSuggestion(id: string, groups: ReadonlyMap<string, readonly string[]>, limits: BeadBreadthLimits): string {
	const children: string[] = [];
	for (const component of [...groups.keys()].sort()) {
		const files = groups.get(component) ?? [];
		for (let start = 0; start < files.length; start += limits.maxFiles)
			children.push(component + ": " + files.slice(start, start + limits.maxFiles).join(", "));
	}
	return `Plan genuine product slices for ${id}, with at most ${limits.maxFiles} changed files each, including required release/status documentation. Do not split implementation from its tests or bookkeeping. Current product footprints: ${children.join("; ")}. Keep cross-component integration acceptance in the parent.`;
}
/** Explicit notes scope supplements legacy acceptance paths; metadata cannot erase known contract files. */
export function analyzeBeadBreadth(beads: readonly PlanningBead[], limits: BeadBreadthLimits): BeadBreadthAnalysis {
	const active = beads.filter((bead) => {
		const status = stringValue(bead.status)?.toLowerCase();
		return stringValue(bead.issue_type)?.toLowerCase() !== "epic" && status !== "closed" && status !== "tombstone" && !isParked(bead);
	});
	const oversizedBeads: BeadBreadthSpan[] = [];
	const unknownIds = new Set<string>();
	const declaredScopes: Array<DeclaredBeadScope & { id: string }> = [];
	const scopeErrors: Array<{ id: string; reason: string }> = [];
	let checkedBeads = 0;
	for (const bead of active) {
		const id = stringValue(bead.id)?.trim();
		const title = stringValue(bead.title) ?? "";
		if (!id) { unknownIds.add("UNKNOWN"); continue; }
		const scope = resolveBeadBreadthScope(bead);
		const files = scope.files;
		if (scope.kind === "invalid") {
			unknownIds.add(id);
			scopeErrors.push({ id, reason: scope.reason });
		} else if (scope.kind === "declared") {
			declaredScopes.push({ id, ...scope.declaration });
		}
		if (files === null || (!files.length && scope.kind !== "declared")) { unknownIds.add(id); continue; }
		const groups = new Map<string, string[]>();
		if (scope.kind === "declared" && scope.declaration.components !== undefined) {
			for (const component of scope.declaration.components) groups.set(component.name, component.files);
		} else {
			for (const file of files) {
				if (isBreadthBookkeeping(file)) continue;
				const component = breadthComponent(file);
				const group = groups.get(component);
				if (group) group.push(file);
				else groups.set(component, [file]);
			}
		}
		const components = [...groups.keys()].sort();
		if (scope.kind !== "invalid") checkedBeads++;
		if (files.length <= limits.maxFiles && components.length <= limits.maxComponents) continue;
		oversizedBeads.push({
			id, title, files, components, file_count: files.length, component_count: components.length,
			split_suggestion: breadthSplitSuggestion(id, groups, limits),
		});
	}
	return {
		active_beads: active.length, checked_beads: checkedBeads, oversized_beads: oversizedBeads,
		unknown_ids: [...unknownIds].sort(),
		...(declaredScopes.length ? { declared_scopes: declaredScopes } : {}),
		...(scopeErrors.length ? { scope_errors: scopeErrors } : {}),
	};
}
export function polishChangedShare(previous: readonly PlanningBead[] | null, current: readonly PlanningBead[] | null, mission: string, planPath: string | null): number | null {
	if (!previous || !current) return null;
	const eligible = (rows: readonly PlanningBead[]) => rows.filter((bead) => isMissionBead(bead, mission, planPath) && !(isParked(bead) && !isPlanBead(bead, mission, planPath)));
	const before = new Map(eligible(previous).map((bead) => [stringValue(bead.id) ?? "", bead]));
	const after = new Map(eligible(current).map((bead) => [stringValue(bead.id) ?? "", bead]));
	const ids = new Set([...before.keys(), ...after.keys()]);
	if (!ids.size) return null;
	let changed = 0;
	for (const id of ids) if (!before.has(id) || !after.has(id) || stableJson(before.get(id)) !== stableJson(after.get(id))) changed++;
	return changed / ids.size;
}
function safeMissionBeads(beads: readonly PlanningBead[] | null, mission: string, planPath: string | null): PlanningBead[] | null {
	return beads === null ? null : beads.filter((bead) => isMissionBead(bead, mission, planPath));
}
type CiVerdict = { value: boolean | null; status: PlanningStatus; evidence: Record<string, unknown> };
function mainGreenUnknown(mode: string, reason: string, context: Record<string, unknown> = {}): CiVerdict {
	return { value: null, status: "UNKNOWN", evidence: { mode, ...context, reason } };
}
function localMainGreen(ci: PlanningCiEvidence): CiVerdict {
	const context = { ...(ci.check ? { check: ci.check } : {}), ...(ci.branchHeadSha ? { branch_head_sha: ci.branchHeadSha } : {}) };
	if (ci.configurationError) return mainGreenUnknown("local", ci.configurationError, context);
	if (!ci.check?.trim()) return mainGreenUnknown("local", "local CI check is not configured", context);
	if (!ci.branchHeadSha || !ci.localReceipts) return mainGreenUnknown("local", "branch head or receipts unavailable", context);
	const matching = ci.localReceipts.flatMap((receipt) => {
		const time = receiptTime(receipt);
		return receipt.sha === ci.branchHeadSha && typeof receipt.exit_code === "number" && Number.isInteger(receipt.exit_code) && time !== null ? [{ receipt, time }] : [];
	});
	if (!matching.length) return mainGreenUnknown("local", "no valid local-check receipt for branch head", context);
	const latest = matching.reduce((best, item) => item.time > best.time ? item : best);
	const green = latest.receipt.exit_code === 0;
	return { value: green, status: green ? "PASS" : "FAIL", evidence: { mode: "local", ...context, exit_code: latest.receipt.exit_code, receipt_time: latest.receipt.time } };
}
function hostedMainGreen(ci: PlanningCiEvidence): CiVerdict {
	const context = { required_workflow: ci.requiredWorkflow, workflow_id: ci.workflowId, workflow_path: ci.workflowPath, branch_head_sha: ci.branchHeadSha };
	if (ci.configurationError) return mainGreenUnknown("hosted", ci.configurationError, context);
	if (!ci.requiredWorkflow || !positiveInteger(ci.workflowId) || !ci.workflowPath) return mainGreenUnknown("hosted", "required workflow identity unavailable", context);
	if (!ci.branchHeadSha || !isHostedRun(ci.run) || ci.run.headSha !== ci.branchHeadSha || ci.run.workflowDatabaseId !== ci.workflowId)
		return mainGreenUnknown("hosted", "no valid required-workflow run for branch head", context);
	const evidence = { mode: "hosted", ...context, run_id: ci.run.databaseId, attempt: ci.run.attempt, created_at: ci.run.createdAt,
		head_sha: ci.run.headSha, workflow_name: ci.run.workflowName, status: ci.run.status, conclusion: ci.run.conclusion };
	if (ci.run.status !== "completed") return mainGreenUnknown("hosted", "required workflow has not completed", evidence);
	if (ci.run.conclusion === "success") return { value: true, status: "PASS", evidence };
	if (["failure", "cancelled", "timed_out", "action_required", "startup_failure", "stale"].includes(ci.run.conclusion))
		return { value: false, status: "FAIL", evidence };
	return mainGreenUnknown("hosted", "hosted CI conclusion is not final", evidence);
}
function localMainGreenOrHosted(ci: PlanningCiEvidence): CiVerdict {
	if (ci.mode === "local") return localMainGreen(ci);
	if (ci.mode !== undefined && ci.mode !== "hosted") return mainGreenUnknown(ci.mode, "unknown CI mode");
	return hostedMainGreen(ci);
}
function receiptTime(receipt: LocalCheckReceipt): number | null {
	const value = stringValue(receipt.time);
	if (!value) return null;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : null;
}
function scoreOverall(metrics: Record<string, PlanningMetric>): { status: PlanningStatus; weighted_score: number | null } {
	const active = Object.values(metrics).filter((item) => item.status !== "NOT_APPLICABLE");
	const total = active.reduce((sum, item) => sum + item.weight, 0);
	const passed = active.filter((item) => item.status === "PASS").reduce((sum, item) => sum + item.weight, 0);
	const weighted = total > 0 ? Math.round((passed / total) * 10_000) / 100 : null;
	const status: PlanningStatus = active.some((item) => item.status === "FAIL") ? "FAIL" :
		active.some((item) => item.status === "UNKNOWN") ? "UNKNOWN" : active.length ? "PASS" : "NOT_APPLICABLE";
	return { status, weighted_score: weighted };
}
function beadQualityTarget(target: (name: string, fallback: number | boolean) => number | boolean): Record<string, unknown> {
	// Legacy overrides remain visible for migration, but cannot waive completeness.
	return { median_chars: target("bead_self_contained_median_chars", 300), acceptance_present_share: 1, deps_per_bead: "telemetry only" };
}
function beadQualityBounds(target: (name: string, fallback: number | boolean) => number | boolean): Record<string, string> {
	return { median_chars: ">= " + target("bead_self_contained_median_chars", 300), acceptance_present_share: "= 1", deps_per_bead: "telemetry only" };
}
function applicableQualityBead(bead: PlanningBead): boolean {
	const status = stringValue(bead.status)?.toLowerCase();
	// Exclude only known historical/non-executable items; unknown values stay in scope.
	return stringValue(bead.issue_type)?.toLowerCase() !== "epic" &&
		status !== "closed" && status !== "tombstone" && !isParked(bead);
}
function scorePlanPresence(snapshot: PlanningScoreSnapshot, target: (name: string, fallback: number | boolean) => number | boolean, put: MetricWriter): void {
	if (snapshot.planExists === null || snapshot.beads === null || !snapshot.planPath) { put("plan_present", null, target("plan_present", true), "UNKNOWN"); return; }
	const citing = snapshot.beads.filter((bead) => issueText(bead).includes(snapshot.planPath!)).length;
	const present = snapshot.planExists && citing > 0;
	put("plan_present", present, target("plan_present", true), present ? "PASS" : "FAIL", { plan_path: snapshot.planPath, file_exists: snapshot.planExists, citing_beads: citing });
}
function scoreHistoryMetrics(snapshot: PlanningScoreSnapshot, target: (name: string, fallback: number | boolean) => number | boolean, put: MetricWriter): void {
	const commits = snapshot.repoCommits === null || snapshot.trackerCommits === null ? null : mergeCommits(snapshot.repoCommits, snapshot.trackerCommits);
	if (commits === null) {
		for (const [name, fallback] of [["plan_rounds", 5], ["converted_once", 1], ["coverage_checks", 1], ["polish_rounds", 8]] as const) put(name, null, target(name, fallback), "UNKNOWN");
		put("plan_last_diff", null, "<= " + String(target("plan_last_diff", 0.05)), "UNKNOWN");
		put("polish_last_changed", null, "<= " + String(target("polish_last_changed", 0.05)), "UNKNOWN");
		return;
	}
	const reviews = commits.filter((item) => { const tag = parseTag(item.subject, "plan"); return tag?.mission === snapshot.mission && tag.action.startsWith("review round ") && positiveRound(tag.action.slice("review round ".length)); });
	const files = snapshot.reviewRounds ?? null;
	const roundsTarget = numberValue(target("plan_rounds", 5)) ?? 5;
	const rounds = files ? files.labels.length : reviews.length;
	put("plan_rounds", rounds, ">= " + roundsTarget, rounds >= roundsTarget ? "PASS" : "FAIL",
		files ? { source: "review_files", rounds: files.labels, files: files.files } : undefined);
	const conversions = conversionCount(commits, snapshot.mission);
	put("converted_once", conversions, 1, conversions === 1 ? "PASS" : "FAIL");
	const coverage = commits.filter((item) => { const tag = parseTag(item.subject, "beads"); return tag?.mission === snapshot.mission && tag.action.startsWith("coverage check ") && positiveRound(tag.action.slice("coverage check ".length)); }).length;
	const coverageTarget = numberValue(target("coverage_checks", 1)) ?? 1;
	put("coverage_checks", coverage, ">= " + coverageTarget, coverage >= coverageTarget ? "PASS" : "FAIL");
	scorePolishMetrics(snapshot, commits, target, put);
	const maxDiff = numberValue(target("plan_last_diff", 0.05)) ?? 0.05;
	if (files) {
		// The plan's change in the commit that recorded the latest review round's file.
		const diff = files.last_diff;
		put("plan_last_diff", diff, "<= " + maxDiff, diff === null ? "UNKNOWN" : diff <= maxDiff ? "PASS" : "FAIL", { source: "review_files", commit: files.last_commit });
		return;
	}
	const latestReview = [...reviews].sort((left, right) => left.timestamp - right.timestamp).at(-1);
	const diff = latestReview ? numberValue(latestReview.planDiffRatio) : null;
	put("plan_last_diff", diff, "<= " + maxDiff, diff === null ? "UNKNOWN" : diff <= maxDiff ? "PASS" : "FAIL", latestReview ? { commit: latestReview.sha } : undefined);
}
function scorePolishMetrics(snapshot: PlanningScoreSnapshot, commits: readonly PlanningCommit[], target: (name: string, fallback: number | boolean) => number | boolean, put: MetricWriter): void {
	const rounds = commits.filter((item) => isPolishRound(item, snapshot.mission)).length;
	const changed = polishChangedShare(snapshot.polishPreviousBeads ?? null, snapshot.polishCurrentBeads ?? null, snapshot.mission, snapshot.planPath);
	const maxChanged = numberValue(target("polish_last_changed", 0.05)) ?? 0.05;
	put("polish_last_changed", changed, "<= " + maxChanged, changed === null ? "UNKNOWN" : changed <= maxChanged ? "PASS" : "FAIL", changed === null ? undefined : { non_parked_plan_bead_share: changed });
	const roundsTarget = numberValue(target("polish_rounds", 8)) ?? 8;
	const status: PlanningStatus = rounds >= roundsTarget ? "PASS" : changed === null ? "UNKNOWN" : changed <= maxChanged ? "PASS" : "FAIL";
	put("polish_rounds", rounds, ">= " + roundsTarget + " or steady earlier", status, { rounds, steady: changed !== null && changed <= maxChanged });
}
function scoreBeadQuality(snapshot: PlanningScoreSnapshot, target: (name: string, fallback: number | boolean) => number | boolean, put: MetricWriter): void {
	const unknownTarget = beadQualityTarget(target);
	if (snapshot.beads === null) { put("bead_self_contained", null, unknownTarget, "UNKNOWN"); return; }
	const missionBeads = safeMissionBeads(snapshot.beads, snapshot.mission, snapshot.planPath) ?? [];
	const beads = missionBeads.filter(applicableQualityBead);
	if (!beads.length) {
		put("bead_self_contained", null, unknownTarget, "UNKNOWN", {
			reason: "no active executable mission beads; no readiness asserted",
			mission_beads: missionBeads.length, applicable_beads: 0,
		});
		return;
	}
	const medianChars = median(beads.map((bead) => issueText(bead).length));
	const missingAcceptanceIds: string[] = [];
	let dependencyCount = 0;
	for (const bead of beads) {
		if (!(stringValue(bead.acceptance_criteria) ?? "").trim()) missingAcceptanceIds.push(stringValue(bead.id) ?? "UNKNOWN");
		if (Array.isArray(bead.dependencies)) dependencyCount += bead.dependencies.length;
	}
	const acceptancePresentShare = (beads.length - missingAcceptanceIds.length) / beads.length;
	const depsPerBead = dependencyCount / beads.length;
	const medianTarget = numberValue(target("bead_self_contained_median_chars", 300)) ?? 300;
	// Preserve the independent description-length diagnostic alongside the hard completeness rule.
	const descriptionLengthPass = medianChars !== null && medianChars >= medianTarget;
	const status = descriptionLengthPass && missingAcceptanceIds.length === 0 ? "PASS" : "FAIL";
	put("bead_self_contained", {
		median_chars: medianChars, acceptance_present_share: acceptancePresentShare,
		deps_per_bead: depsPerBead, mission_beads: missionBeads.length, applicable_beads: beads.length,
	}, beadQualityBounds(target), status, {
		missing_acceptance_ids: missingAcceptanceIds,
		excluded_beads: missionBeads.length - beads.length,
		configured_acceptance_present_share: target("bead_self_contained_acceptance_present_share", 0.4),
		configured_deps_per_bead: target("bead_self_contained_deps_per_bead", 1),
		scope: "acceptance presence and description length only; not semantic acceptance or DAG validity",
	});
}
function scoreBeadBreadth(snapshot: PlanningScoreSnapshot, target: (name: string, fallback: number | boolean) => number | boolean, put: MetricWriter): void {
	const maxFiles = target("bead_breadth_max_files", 5);
	const maxComponents = target("bead_breadth_max_components", 3);
	const metricTarget = { max_files: maxFiles, max_components: maxComponents };
	if (!positiveInteger(maxFiles) || !positiveInteger(maxComponents)) {
		put("bead_breadth", null, metricTarget, "UNKNOWN", { reason: "file and component limits must be positive integers" });
		return;
	}
	if (snapshot.beads === null) {
		put("bead_breadth", null, metricTarget, "UNKNOWN", { reason: "tracker bead evidence is unavailable" });
		return;
	}
	const beads = safeMissionBeads(snapshot.beads, snapshot.mission, snapshot.planPath) ?? [];
	const analysis = analyzeBeadBreadth(beads, { maxFiles, maxComponents });
	const oversizedIds: string[] = [];
	for (const bead of analysis.oversized_beads) oversizedIds.push(bead.id);
	const evidence = {
		active_beads: analysis.active_beads, checked_beads: analysis.checked_beads,
		oversized_ids: oversizedIds, oversized_beads: analysis.oversized_beads,
		unknown_ids: analysis.unknown_ids,
		...(analysis.declared_scopes ? { declared_scopes: analysis.declared_scopes } : {}),
		...(analysis.scope_errors ? { scope_errors: analysis.scope_errors } : {}),
	};
	if (!analysis.active_beads) {
		put("bead_breadth", null, metricTarget, "NOT_APPLICABLE", { ...evidence, reason: "no active mission beads" });
		return;
	}
	if (analysis.oversized_beads.length) {
		put("bead_breadth", { oversized_count: analysis.oversized_beads.length, oversized_ids: evidence.oversized_ids }, metricTarget, "FAIL", evidence);
		return;
	}
	if (analysis.unknown_ids.length) {
		put("bead_breadth", null, metricTarget, "UNKNOWN", evidence);
		return;
	}
	put("bead_breadth", { oversized_count: 0, oversized_ids: [] }, metricTarget, "PASS", evidence);
}
function scorePlanToCode(snapshot: PlanningScoreSnapshot, target: (name: string, fallback: number | boolean) => number | boolean, put: MetricWriter): void {
	const timing = planToCodeTiming(snapshot.repoCommits, snapshot.mission, snapshot.planFirstCommit);
	const maxHours = numberValue(target("plan_to_code_hours", 24)) ?? 24;
	put("plan_to_code_hours", timing.hours, "<= " + maxHours, timing.hours === null ? "UNKNOWN" : timing.hours <= maxHours ? "PASS" : "FAIL", timing.evidence);
}
export function scorePlanningSnapshot(snapshot: PlanningScoreSnapshot, tuning: PlanningScoreTuning): MissionScore {
	const weight = (name: string) => numberValue(tuning.weights[name]) ?? 1;
	const target = (name: string, fallback: number | boolean) => tuning.targets[name] ?? fallback;
	const metrics: Record<string, PlanningMetric> = {};
	const put: MetricWriter = (name, value, metricTarget, status, evidence) => { metrics[name] = metric(value, metricTarget, status, weight(name), evidence); };
	const stage = snapshot.stage?.toLowerCase();
	if (stage === "build") for (const name of HISTORICAL_METRICS) put(name, null, name === "plan_present" || name === "converted_once" ? true : tuning.targets[name] ?? null, "NOT_APPLICABLE", { stage: "build" });
	else { scorePlanPresence(snapshot, target, put); scoreHistoryMetrics(snapshot, target, put); scorePlanToCode(snapshot, target, put); }
	scoreBeadQuality(snapshot, target, put);
	scoreBeadBreadth(snapshot, target, put);
	scoreEndStateMetrics(snapshot, target, put); scoreClaimCitations(snapshot, target, put); scorePlanSkillsMetric(snapshot, target, put); scorePlanMustEnforcers(snapshot, target, put);
	scorePlanSuccessor(snapshot.planText, stage, put); scorePlanCoverageMatrix(snapshot.planText, stage, put);
	scorePlanBackout(snapshot.planText, stage, put);
	const planShip = planShipRatio(snapshot, tuning);
	put("plan_ship_ratio_7d", planShip.value, "<= " + String(target("plan_ship_ratio_7d", 2)), planShip.status, planShip.evidence);
	const ci = localMainGreenOrHosted(snapshot.ci);
	put("main_green", ci.value, target("main_green", true), ci.status, ci.evidence);
	return { kind: "mission", repo: snapshot.repoPath, mission: snapshot.mission, ...(snapshot.stage ? { stage: snapshot.stage } : {}), ...scoreOverall(metrics), metrics };
}
function planToCodeTiming(repoCommits: readonly PlanningCommit[] | null, mission: string, reference?: string | null): { hours: number | null; evidence: Record<string, unknown> } {
	const source = reference === undefined ? "draft_tag" : "configured_first_commit";
	if (!repoCommits) return { hours: null, evidence: { source, reason: "commit history unavailable" } };
	let start: PlanningCommit | undefined;
	if (reference !== undefined) {
		if (typeof reference !== "string" || reference.length < 4 || reference.length > 64) {
			return { hours: null, evidence: { source, reason: "invalid configured first_commit" } };
		}
		const prefix = reference.toLowerCase();
		for (const commit of repoCommits) {
			if (!commit.sha.startsWith(prefix)) continue;
			if (start) return { hours: null, evidence: { source, reason: "ambiguous configured first_commit" } };
			start = commit;
		}
	} else {
		for (const commit of repoCommits) {
			const tag = parseTag(commit.subject, "plan");
			if (tag?.mission !== mission || tag.action !== "draft") continue;
			if (!start || commit.timestamp < start.timestamp || (commit.timestamp === start.timestamp && commit.sha < start.sha)) start = commit;
		}
	}
	if (!start) return { hours: null, evidence: { source, reason: reference === undefined ? "no tagged draft commit" : "configured first_commit not found in available history" } };
	const evidence: Record<string, unknown> = { source, plan_start_sha: start.sha, plan_start_epoch_s: start.timestamp };
	if (!Number.isFinite(start.timestamp)) return { hours: null, evidence: { source, reason: "invalid plan start timestamp" } };
	let firstCode: PlanningCommit | undefined;
	for (const commit of repoCommits) {
		if (commit.timestamp < start.timestamp || !isCodeCommit(commit)) continue;
		if (!Number.isFinite(commit.timestamp)) return { hours: null, evidence: { source, reason: "invalid code commit timestamp" } };
		if (!firstCode || commit.timestamp < firstCode.timestamp || (commit.timestamp === firstCode.timestamp && commit.sha < firstCode.sha)) firstCode = commit;
	}
	if (!firstCode) {
		evidence.reason = "no code commit at or after plan start";
		return { hours: null, evidence };
	}
	const elapsed = firstCode.timestamp - start.timestamp;
	evidence.first_code_sha = firstCode.sha;
	evidence.first_code_epoch_s = firstCode.timestamp;
	evidence.elapsed_seconds = elapsed;
	return { hours: elapsed / 3600, evidence };
}
function planShipRatio(snapshot: PlanningScoreSnapshot, tuning: PlanningScoreTuning): { value: number | null; status: PlanningStatus; evidence: Record<string, unknown> } {
	if (!snapshot.repoCommits || !snapshot.trackerCommits || snapshot.nowEpochSeconds === null) return { value: null, status: "UNKNOWN", evidence: { reason: "commit history or scoring time unavailable" } };
	const recentAfter = snapshot.nowEpochSeconds - 7 * SECONDS_PER_DAY;
	const tagged = mergeCommits(snapshot.repoCommits, snapshot.trackerCommits).filter((commit) => commit.timestamp >= recentAfter && isPlanningCommit(commit));
	const code = snapshot.repoCommits.filter((commit) => commit.timestamp >= recentAfter && isCodeCommit(commit));
	if (!tagged.length && !code.length) return { value: null, status: "UNKNOWN", evidence: { planning_commits: 0, code_commits: 0, reason: "no planning or code commits in scoring window" } };
	if (!code.length) return { value: null, status: "FAIL", evidence: { planning_commits: tagged.length, code_commits: 0, reason: "planning commits exist without a code commit in the window" } };
	const value = tagged.length / code.length;
	const limit = numberValue(tuning.targets.plan_ship_ratio_7d) ?? 2;
	return { value, status: value <= limit ? "PASS" : "FAIL", evidence: { planning_commits: tagged.length, code_commits: code.length } };
}
// PLANSCORETRACKER1 (ompkit-60ts4): a fleet row names its tracker three ways — the repository that
// holds it, its `.beads` directory, or the beads database file (the shape the fleet-lessons overlay
// writes, `trackerDatabase` in fleet-lessons.ts). History and issues are read from the repository,
// so every shape resolves to that root instead of passing a `.db` file to `git log` and `readIssues`.
function trackerRepositoryPath(path: string): string {
	const base = basename(path);
	if (base === ".beads") return dirname(path);
	if (base.endsWith(".db")) {
		const parent = dirname(path);
		return basename(parent) === ".beads" ? dirname(parent) : parent;
	}
	return path;
}
/** planConfig: a plan config file read instead of <repo>/.omp/plan.toml (single-repo mode only). */
export type PlanningScoreOptions = { kitRoot: string; repoPath?: string; fleet?: boolean; cwd?: string; home?: string; planConfig?: string; record?: boolean };
type RecordScore = (score: MissionScore, tuning: PlanningScoreTuning, planConfig: PlanConfigEntry, snapshot: PlanSnapshot) => void;
function scoreRepoEntry(entry: FleetRepo, kitRoot: string, home: string, defaultTuning: PlanningScoreTuning, nowEpochSeconds: number, save?: RecordScore): MissionScore[] {
	const repoPath = expandPath(entry.path, home, kitRoot);
	const trackerPath = trackerRepositoryPath(expandPath(entry.tracker ?? entry.path, home, kitRoot));
	let config: LoadedPlanningScoreConfig;
	let planConfig: PlanConfigEntry | null;
	try {
		config = loadPlanningScoreConfig(kitRoot, repoPath, home);
		planConfig = loadPlanConfig(repoPath, entry.planConfig ?? null, home, process.env.OMP_KIT_PLAN_MISSION);
	} catch (error) {
		if (save) throw error;
		return [unknownScore(entry.name, repoPath, "UNKNOWN", defaultTuning, error instanceof Error ? error.message : String(error))];
	}
	if (save && !planConfig) throw new Error("Configure the mission in .omp/plan.toml before recording a verdict.");
	const repoCommits = readGitLog(repoPath);
	const trackerCommits = trackerPath === repoPath ? repoCommits : readGitLog(trackerPath);
	if (!repoCommits || !trackerCommits) return [unknownScore(entry.name, repoPath, "UNKNOWN", config.tuning, "Repository or tracker history is unreadable")];
	const missions = planConfig ? [planConfig.mission] : discoverMissions(repoCommits, trackerCommits, config.raw);
	missions.sort();
	if (!missions.length) return [unknownScore(entry.name, repoPath, "UNKNOWN", config.tuning, "No planning mission commits or configured mission were found")];
	let snapshot: PlanSnapshot | undefined;
	if (save && planConfig) {
		const plan = readBoundPlan(repoPath, planConfig.planPath);
		const graph = readScopedPlanGraph(repoPath, PLAN_TRACKER_ISSUES_REL, planConfig.mission, Object.keys(planSliceDigests(plan.text)));
		if (graph.scopeFindings.length) throw new Error(`GRAPH_SCOPE_INVALID: ${graph.scopeFindings.join("; ")}`);
		snapshot = { plan, graph };
	}
	const beads = snapshot ? snapshot.graph.beads : readIssues(trackerPath);
	const ci = collectCiEvidence(repoPath, home, record(config.raw.ci) ? config.raw.ci : {});
	const context: RepositoryScoreContext = { repoPath, trackerPath, config, planConfig, repoCommits, trackerCommits, beads, ci, home, nowEpochSeconds };
	return missions.map((mission) => {
		const score = scoreMission(context, mission, snapshot?.plan.text);
		if (save && planConfig && snapshot) save(score, config.tuning, planConfig, snapshot);
		return score;
	});
}
function scoreMission(context: RepositoryScoreContext, mission: string, snapshotText?: string): MissionScore {
	const { repoPath, trackerPath, config, planConfig, repoCommits, trackerCommits, beads, ci, home, nowEpochSeconds } = context;
	const missionConfigs = record(config.raw.missions) ? config.raw.missions : {};
	const settings = record(missionConfigs[mission]) ? missionConfigs[mission] : {};
	const fromPlanConfig = planConfig?.mission === mission ? planConfig : null;
	const planPath = fromPlanConfig ? fromPlanConfig.planPath : resolvePlanPath(repoPath, mission, stringValue(settings.plan) ?? config.planDefault, home);
	const planExists = snapshotText !== undefined || (planPath === null ? null : safePathStat(join(repoPath, planPath)) === "file");
	const planText = snapshotText ?? (planPath === null || planExists !== true ? null : safeRead(join(repoPath, planPath), MAX_RECEIPT_BYTES));
	const repoWithDiff = attachLastPlanDiff(repoPath, mission, planPath, repoCommits);
	const polish = trackerCommits.filter((commit) => isPolishRound(commit, mission)).sort((left, right) => left.timestamp - right.timestamp);
	const previous = polish.at(-2);
	const current = polish.at(-1);
	const reviewRounds = fromPlanConfig?.reviews && planPath ? readReviewRounds(repoPath, fromPlanConfig.reviews, planPath) : null;
	return scorePlanningSnapshot({ repoPath, trackerPath, mission, planPath, planExists, planText, repoCommits: repoWithDiff, trackerCommits, beads,
		planFirstCommit: fromPlanConfig?.firstCommit,
		polishPreviousBeads: previous ? readIssuesAtCommit(trackerPath, previous.sha) : null,
		polishCurrentBeads: current ? readIssuesAtCommit(trackerPath, current.sha) : null, nowEpochSeconds, stage: stringValue(settings.stage) ?? undefined, reviewRounds, ci }, config.tuning);
}
/** PLANSTATION1: read <repo>/.omp/plan.toml; absent is null, malformed or escaping the repo throws. */
export function loadRepoPlanConfig(repoPath: string, home = process.env.HOME ?? ""): PlanConfigEntry | null {
	return loadPlanConfig(resolve(repoPath), null, home);
}
function loadPlanConfig(repo: string, override: string | null, home: string, mission?: string): PlanConfigEntry | null {
	const registry = readPlanRegistry(repo, override, home);
	if (mission === undefined) return registry?.primary ?? null;
	const selected = registry?.missions.get(mission);
	if (!selected) throw new Error(`Plan mission is not registered: ${mission}`);
	return selected;
}
/** Distinct review-round labels from `round<label>-*.md`, `round_<label>_*.md` and `round-<label>.md` file names and findings.jsonl `round` fields; null when none. */
function readReviewRounds(repo: string, reviewsRel: string, planPath: string): ReviewRounds | null {
	const dir = join(repo, reviewsRel);
	if (safePathStat(dir) !== "directory") return null;
	const filesByLabel = new Map<string, string[]>();
	let files = 0;
	for (const name of readdirSync(dir).sort()) {
		const match = ROUND_FILE.exec(name);
		if (!match || safePathStat(join(dir, name)) !== "file") continue;
		const label = match[1]!.toLowerCase();
		filesByLabel.set(label, [...(filesByLabel.get(label) ?? []), name]);
		files += 1;
	}
	const labels = new Set(filesByLabel.keys());
	const findings = safeRead(join(dir, "findings.jsonl"), MAX_TRACKER_BYTES);
	for (const line of findings?.split("\n") ?? []) {
		if (!line.trim()) continue;
		let row: unknown;
		try { row = JSON.parse(line); } catch { continue; }
		const round = record(row) ? row.round : undefined;
		if (typeof round === "number" && Number.isSafeInteger(round) && round > 0) labels.add(String(round));
		else if (typeof round === "string" && /^\d{1,4}[a-z]?$/i.test(round)) labels.add(round.toLowerCase());
	}
	if (!labels.size) return null;
	const ordered = [...labels].sort((left, right) => Number.parseInt(left, 10) - Number.parseInt(right, 10) || left.localeCompare(right));
	const lastFiles = filesByLabel.get(ordered.at(-1)!) ?? [];
	const added = lastFiles.map((name) => gitText(repo, ["log", "--diff-filter=A", "--format=%H", "-1", "--", join(reviewsRel, name)])?.trim() ?? "").filter(Boolean);
	const lastCommit = added.length ? added.sort().at(-1)! : null;
	return { labels: ordered, files, last_commit: lastCommit, last_diff: lastCommit ? planDiffRatio(repo, lastCommit, planPath) : null };
}
const SCORE_PURPOSE = "diagnostics-only";
export function runPlanningScore(options: PlanningScoreOptions): PresentationResult {
	try {
		if (options.fleet && options.repoPath) return usageFailure("--repo and --fleet are mutually exclusive");
		if (options.record === true && options.fleet) return usageFailure("--record requires --repo PATH; --fleet keeps scoring read-only");
		const kitRoot = resolve(options.kitRoot);
		const home = options.home ?? process.env.HOME ?? "";
		const baseConfig = parseConfigError(kitRoot, home);
		const entries = options.fleet ? baseConfig.fleet : singleRepoEntry(options, baseConfig.fleet, home, kitRoot);
		if (options.fleet && entries.length === 0) return notConfigured("planning score has no fleet repositories configured");
		const versionTargets = options.fleet ? entries.map((entry) => ({ repo: expandPath(entry.path, home, kitRoot), override: entry.planConfig ?? null })) : [{ repo: resolve(options.repoPath ?? options.cwd ?? process.cwd()), override: options.planConfig ?? process.env.OMP_KIT_PLAN_CONFIG ?? null }];
		const versionFailure = versionTargets.map(target => planningProcessVersionFailure(target.repo,
			repo => loadPlanConfig(repo, target.override, home, process.env.OMP_KIT_PLAN_MISSION),
			(repo, planPath) => safeRead(join(repo, planPath), MAX_RECEIPT_BYTES))).find(failure => failure !== null) ?? null;
		if (versionFailure !== null) return versionFailure;
		const nowEpochSeconds = Math.floor(Date.now() / 1000);
		const publication: { record?: { path: string; mission: string; status: PlanningStatus } } = {};
		const save: RecordScore | undefined = options.record !== true ? undefined : (score, tuning, planConfig, snapshot) => {
			const { mission, status, plan_revision, graph_revision, scorer_id } = recordPlanVerdict({
				repoRoot: score.repo, planPath: planConfig.planPath, trackerIssuesPath: PLAN_TRACKER_ISSUES_REL,
				mission: planConfig.mission, score, tuning, processVersion: PLANNING_PROCESS_VERSION, snapshot,
			});
			const binding = { plan_revision, graph_revision, scorer_id, process_version: PLANNING_PROCESS_VERSION };
			publication.record = { path: planVerdictPath(mission), mission, status, ...binding };
		};
		const rows = entries.flatMap(entry => scoreRepoEntry(entry, kitRoot, home, baseConfig.tuning, nowEpochSeconds, save));
		const recorded = publication.record;
		if (save && recorded === undefined) throw new Error("The configured mission could not be scored.");
		const overall = scorePlanningFleet(rows, baseConfig.tuning);
		const fresh = freshRepoText({ fleet: options.fleet === true, record: options.record === true, overall, rows, target: versionTargets[0] ?? null, loadConfig: (repo, override) => loadPlanConfig(repo, override, home, process.env.OMP_KIT_PLAN_MISSION) });
		const jsonl = [...rows, overall].map(row => ({ ...row, process_version: PLANNING_PROCESS_VERSION, purpose: SCORE_PURPOSE }));
		const text = fresh ?? [...rows.flatMap((row) => [row.repo + " / " + row.mission + ": " + row.status + " (" + (row.weighted_score ?? "UNKNOWN") + ")",
			...planSuccessorLines(row.metrics.plan_successor?.evidence), ...planCoverageLines(row.metrics.plan_coverage_matrix?.evidence), ...planBackoutLines(row.metrics[PLAN_BACKOUT_METRIC]?.evidence)]),
			"overall: " + overall.status + " (" + (overall.weighted_score === null ? "UNKNOWN" : overall.weighted_score) + ")",
			...(recorded === undefined ? [] : [`recorded verdict: ${recorded.path} (mission ${recorded.mission}, status ${recorded.status})`]),
			"Planning score is diagnostic only; it cannot admit a plan."].join("\n");
		const code = fresh !== null ? 0 : overall.status === "FAIL" ? 1 : overall.status === "UNKNOWN" ? 3 : 0;
		const data = { kind: "summary", purpose: SCORE_PURPOSE, status: fresh !== null ? "NOT_APPLICABLE" : overall.status,
			weighted_score: fresh !== null ? null : overall.weighted_score, process_version: PLANNING_PROCESS_VERSION, mission_count: rows.length,
			metrics: overall.metrics, ...(recorded === undefined ? {} : { record: recorded }), text };
		return { code, data, jsonl,
			commands: [options.fleet ? "omp-kit planning score --fleet" : "omp-kit planning score --repo PATH"], verification: "PERFORMED" };
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return unavailable("Planning score could not read its configuration or inputs", message);
	}
}
function singleRepoEntry(options: PlanningScoreOptions, fleet: readonly FleetRepo[], home: string, kitRoot: string): FleetRepo[] {
	const repoPath = resolve(options.repoPath ?? options.cwd ?? process.cwd());
	const matched = fleet.find((entry) => expandPath(entry.path, home, kitRoot) === repoPath);
	// A plan config outside the repo (OMP_KIT_PLAN_CONFIG) lets an operator score a repo they may not write.
	const planConfig = options.planConfig ?? process.env.OMP_KIT_PLAN_CONFIG;
	return [{ name: matched?.name ?? basename(repoPath), path: repoPath, tracker: matched?.tracker,
		...(planConfig ? { planConfig: expandPath(planConfig, home, options.cwd ?? process.cwd()) } : {}) }];
}
function targetForMetric(name: string, tuning: PlanningScoreTuning): unknown {
	if (name === "plan_successor" || name === "plan_coverage_matrix" || name === PLAN_BACKOUT_METRIC) return true;
	if (name === "plan_end_state" || name === "plan_end_state_visual" || name === "claim_citations" || name === "plan_skills" || name === "plan_must_enforcer") return tuning.targets[name] ?? true;
	if (name === "bead_self_contained") return beadQualityBounds((key, fallback) => tuning.targets[key] ?? fallback);
	if (name === "bead_breadth") return {
		max_files: tuning.targets.bead_breadth_max_files ?? 5,
		max_components: tuning.targets.bead_breadth_max_components ?? 3,
	};
	return tuning.targets[name] ?? null;
}
function unknownScore(repo: string, repoPath: string, mission: string, tuning: PlanningScoreTuning, reason: string): MissionScore {
	const metrics: Record<string, PlanningMetric> = {};
	for (const name of SCORE_METRIC_NAMES) metrics[name] = metric(null, targetForMetric(name, tuning), "UNKNOWN", numberValue(tuning.weights[name]) ?? 1, { reason });
	return { kind: "mission", repo: repoPath || repo, mission, status: "UNKNOWN", weighted_score: 0, metrics };
}
type MetricStatusCounts = { pass: number; fail: number; unknown: number; not_applicable: number };
function emptyMetricStatusCounts(): MetricStatusCounts { return { pass: 0, fail: 0, unknown: 0, not_applicable: 0 }; }
function metricStatus(counts: MetricStatusCounts): PlanningStatus {
	return counts.fail ? "FAIL" : counts.unknown ? "UNKNOWN" : counts.pass ? "PASS" : "NOT_APPLICABLE";
}
type FleetScoreTotals = { totalWeight: number; passedWeight: number; hasFailure: boolean; hasUnknown: boolean };
function recordFleetMetric(counts: MetricStatusCounts, totals: FleetScoreTotals, item: PlanningMetric): void {
	switch (item.status) {
		case "PASS": counts.pass++; totals.totalWeight += item.weight; totals.passedWeight += item.weight; break;
		case "FAIL": counts.fail++; totals.totalWeight += item.weight; totals.hasFailure = true; break;
		case "UNKNOWN": counts.unknown++; totals.totalWeight += item.weight; totals.hasUnknown = true; break;
		case "NOT_APPLICABLE": counts.not_applicable++; break;
	}
}
function aggregateScores(rows: readonly MissionScore[], tuning: PlanningScoreTuning): MissionScore {
	const counts: Record<string, MetricStatusCounts> = {};
	for (const name of SCORE_METRIC_NAMES) counts[name] = emptyMetricStatusCounts();
	const totals: FleetScoreTotals = { totalWeight: 0, passedWeight: 0, hasFailure: false, hasUnknown: false };
	for (const row of rows) for (const name of SCORE_METRIC_NAMES) {
		const item = row.metrics[name];
		if (item) recordFleetMetric(counts[name]!, totals, item);
	}
	const metrics: Record<string, PlanningMetric> = {};
	for (const name of SCORE_METRIC_NAMES) {
		const countsForMetric = counts[name]!;
		metrics[name] = metric(countsForMetric, targetForMetric(name, tuning), metricStatus(countsForMetric), numberValue(tuning.weights[name]) ?? 1);
	}
	const weightedScore = totals.totalWeight > 0 ? Math.round((totals.passedWeight / totals.totalWeight) * 10_000) / 100 : null;
	const status: PlanningStatus = totals.hasFailure ? "FAIL" : totals.hasUnknown ? "UNKNOWN" : totals.totalWeight > 0 ? "PASS" : "NOT_APPLICABLE";
	return { kind: "overall", repo: "fleet", mission: "all", status, weighted_score: weightedScore, metrics };
}
export function scorePlanningFleet(rows: readonly MissionScore[], tuning: PlanningScoreTuning): MissionScore {
	return aggregateScores(rows, tuning);
}
function usageFailure(message: string): PresentationResult {
	const row = { kind: "overall", purpose: SCORE_PURPOSE, status: "FAIL", weighted_score: 0, metrics: {} };
	return { code: 2, data: { ...row, text: message }, jsonl: [row],
		errors: [{ code: "INVALID_FLAGS", message, remediation: "Choose either --repo PATH or --fleet." }], verification: "NOT_RUN" };
}
function unavailable(message: string, remediation: string): PresentationResult {
	const row = { kind: "overall", purpose: SCORE_PURPOSE, status: "UNKNOWN", weighted_score: null, metrics: {} };
	return { code: 3, data: { ...row, text: message }, jsonl: [row], errors: [{ code: "PLANNING_SCORE_UNAVAILABLE", message, remediation }], verification: "UNVERIFIED" };
}
function notConfigured(message: string): PresentationResult {
	const row = { kind: "overall", purpose: SCORE_PURPOSE, status: "UNKNOWN", weighted_score: null, metrics: {} };
	return { code: 3, data: { ...row, text: message }, jsonl: [row],
		errors: [{ code: "NOT_CONFIGURED", message, remediation: "Add a [fleet] repos list to your user fleet config (XDG_CONFIG_HOME/omp-kit/fleet.toml, default ~/.config/omp-kit/fleet.toml); stock runners configure nothing." }],
		verification: "UNVERIFIED" };
}
type ParsedGitCommit = Omit<PlanningCommit, "changedPaths"> & { changedPaths: string[] };
function parseGitLogHeader(line: string): ParsedGitCommit | null | undefined {
	const first = line.indexOf("\x1f");
	if (first < 0) return undefined;
	const second = line.indexOf("\x1f", first + 1);
	if (second < 0) return null;
	const timestamp = Number(line.slice(first + 1, second));
	if (!Number.isFinite(timestamp)) return null;
	return { sha: line.slice(0, first), timestamp, subject: line.slice(second + 1), changedPaths: [] };
}
function readGitLog(root: string): PlanningCommit[] | null {
	const output = gitText(root, ["log", "--format=%H%x1f%ct%x1f%s", "--name-only"]);
	if (output === null) return null;
	const commits: PlanningCommit[] = [];
	let current: ParsedGitCommit | null = null;
	for (const line of output.split("\n")) {
		if (!line) continue;
		const header = parseGitLogHeader(line);
		if (header === null) return null;
		if (header !== undefined) {
			if (current) commits.push(current);
			current = header;
		} else if (current) current.changedPaths.push(line);
	}
	if (current) commits.push(current);
	return commits.sort((left, right) => left.timestamp - right.timestamp || left.sha.localeCompare(right.sha));
}
function readTrackerFd(fd: number): PlanningBead[] | null {
	const rows: PlanningBead[] = [], chunk = Buffer.allocUnsafe(64 * 1024);
	let pending: Buffer[] = [], pendingBytes = 0;
	const flush = (tail: Buffer | null): boolean => {
		if (pendingBytes + (tail?.length ?? 0) > MAX_TRACKER_BYTES) return false;
		if (tail?.length) pending.push(tail);
		const line = pending.length === 1 ? pending[0]! : Buffer.concat(pending); pending = []; pendingBytes = 0;
		for (const row of parseTrackerRows(line.toString("utf8"))) rows.push(row);
		return true;
	};
	try {
		for (;;) {
			const count = readSync(fd, chunk, 0, chunk.length, null); if (count === 0) return flush(null) ? rows : null;
			const view = chunk.subarray(0, count); let start = 0;
			for (let end = view.indexOf(0x0a); end >= 0; start = end + 1, end = view.indexOf(0x0a, start)) if (!flush(view.subarray(start, end))) return null;
			if (start < count) { const rest = Buffer.from(view.subarray(start)); pending.push(rest); pendingBytes += rest.length; if (pendingBytes > MAX_TRACKER_BYTES) return null; }
		}
	} catch { return null; }
}
function readIssuesFile(path: string): PlanningBead[] | null {
	let fd: number | undefined;
	try {
		if (safePathStat(path) !== "file") return null;
		fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
		return fstatSync(fd).isFile() ? readTrackerFd(fd) : null;
	} catch { return null; } finally { if (fd !== undefined) try { closeSync(fd); } catch {} }
}
export function readIssues(root: string): PlanningBead[] | null {
	const path = join(root, ".beads", "issues.jsonl"); return safePathStat(path) === "file" ? readIssuesFile(path) : null;
}
export function readIssuesAtCommit(root: string, sha: string): PlanningBead[] | null {
	if (!sha || sha.startsWith("-")) return null;
	const text = gitText(root, ["show", sha + ":.beads/issues.jsonl"], 60_000, MAX_TRACKER_HISTORY_BYTES);
	return text === null ? null : parseIssues(text);
}
function parseIssues(text: string): PlanningBead[] | null {
	try { return parseTrackerRows(text); } catch { return null; }
}
function attachLastPlanDiff(repo: string, mission: string, planPath: string | null, commits: readonly PlanningCommit[]): PlanningCommit[] {
	const reviews = commits.filter((commit) => { const tag = parseTag(commit.subject, "plan"); return planPath !== null && tag?.mission === mission && tag.action.startsWith("review round ") && positiveRound(tag.action.slice("review round ".length)); });
	const last = [...reviews].sort((left, right) => left.timestamp - right.timestamp).at(-1);
	if (!last || !planPath) return [...commits];
	const ratio = planDiffRatio(repo, last.sha, planPath);
	return commits.map((commit) => commit.sha === last.sha ? { ...commit, planDiffRatio: ratio } : commit);
}
function planDiffRatio(repo: string, sha: string, planPath: string): number | null {
	const parent = gitText(repo, ["rev-parse", "--verify", "--end-of-options", sha + "^"] )?.trim();
	if (!parent) return null;
	const stat = gitText(repo, ["diff", "--numstat", parent, sha, "--", planPath]);
	if (stat === null) return null;
	const line = stat.split("\n").find((row) => row.includes("\t"));
	if (!line) return null;
	const parts = line.split("\t");
	const added = Number(parts[0]), deleted = Number(parts[1]);
	if (!Number.isFinite(added) || !Number.isFinite(deleted)) return null;
	const oldText = gitText(repo, ["show", parent + ":" + planPath]);
	const newText = gitText(repo, ["show", sha + ":" + planPath]);
	if (oldText === null || newText === null) return null;
	const oldLines = lineCount(oldText), newLines = lineCount(newText), total = oldLines + newLines;
	return total > 0 ? (added + deleted) / total : null;
}
function discoverMissions(repoCommits: readonly PlanningCommit[], trackerCommits: readonly PlanningCommit[], config: Record<string, unknown>): string[] {
	const names = new Set<string>();
	for (const commit of [...repoCommits, ...trackerCommits]) {
		const tag = parseTag(commit.subject, "plan") ?? parseTag(commit.subject, "beads");
		if (tag) names.add(tag.mission);
	}
	const missions = record(config.missions) ? config.missions : {};
	for (const name of Object.keys(missions)) if (safeMission(name)) names.add(name);
	return [...names].sort();
}
function safeMission(name: string): boolean { return Boolean(name.trim()) && !name.includes("/") && !name.includes("\\") && !name.includes(".."); }
function resolvePlanPath(repo: string, mission: string, configured: string | null, home: string): string | null {
	if (!configured) return null;
	const expanded = configured.split("{mission}").join(mission);
	const absolute = expandPath(expanded, home, repo);
	const result = relative(repo, absolute);
	if (!result || result === ".") return result || null;
	if (result === ".." || result.startsWith(".." + sep) || isAbsolute(result)) return null;
	return result;
}
function selectFleet(raw: Record<string, unknown>, home: string, kitRoot: string): FleetRepo[] | null {
	const fleet = record(raw.fleet) ? raw.fleet : null;
	if (!fleet || !Array.isArray(fleet.repos)) return null;
	const entries: FleetRepo[] = [];
	for (const item of fleet.repos) {
		if (typeof item === "string") entries.push({ name: basename(expandPath(item, home, kitRoot)), path: item });
		else if (record(item) && typeof item.name === "string" && typeof item.path === "string") entries.push({ name: item.name, path: item.path, ...(typeof item.tracker === "string" ? { tracker: item.tracker } : {}) });
		else return null;
	}
	return entries;
}
function expandPath(path: string, home: string, base: string): string {
	if (path === "~") return home || path;
	if (path.startsWith("~/")) return resolve(home, path.slice(2));
	return isAbsolute(path) ? resolve(path) : resolve(base, path);
}
function collectCiEvidence(repo: string, home: string, raw: Record<string, unknown>): PlanningCiEvidence {
	const mode = stringValue(raw.mode) ?? "hosted";
	return mode === "local" ? collectLocalCiEvidence(repo, home, raw) : collectHostedCiEvidence(repo, mode, raw);
}
function collectLocalCiEvidence(repo: string, home: string, raw: Record<string, unknown>): PlanningCiEvidence {
	const check = stringValue(raw.check)?.trim();
	const branch = stringValue(raw.branch)?.trim();
	const receiptPath = stringValue(raw.receipts)?.trim();
	if (!check || !branch || !receiptPath) {
		const reason = !check ? "local CI requires a check command" : !branch ? "local CI requires a branch" : "local CI requires a receipts directory";
		return { mode: "local", ...(check ? { check } : {}), configurationError: reason, branchHeadSha: null, localReceipts: [] };
	}
	const branchHeadSha = branch.startsWith("-") ? null : gitText(repo, ["rev-parse", "--verify", "--end-of-options", branch + "^{commit}"])?.trim() ?? null;
	return { mode: "local", check, branchHeadSha, localReceipts: readLocalReceipts(expandPath(receiptPath, home, repo)) };
}
function collectHostedCiEvidence(repo: string, mode: string, raw: Record<string, unknown>): PlanningCiEvidence {
	const branch = stringValue(raw.branch)?.trim() ?? "main";
	const configured = raw.required_workflow;
	const requiredWorkflow = stringValue(configured)?.trim() ?? (positiveInteger(configured) ? String(configured) : "");
	if (!requiredWorkflow) return { mode, configurationError: "hosted CI requires required_workflow (workflow id or file path)" };
	const branchHeadSha = branch && !branch.startsWith("-") ? gitText(repo, ["rev-parse", "--verify", "--end-of-options", branch + "^{commit}"])?.trim() ?? null : null;
	const evidence: PlanningCiEvidence = { mode, requiredWorkflow, branchHeadSha, run: null };
	if (mode !== "hosted" || !branchHeadSha) return evidence;
	const workflow = ghJson(repo, ["api", "repos/{owner}/{repo}/actions/workflows/" + encodeURIComponent(basename(requiredWorkflow))]);
	if (!record(workflow) || !positiveInteger(workflow.id) || typeof workflow.path !== "string" || !workflow.path) return evidence;
	// API lookup accepts a filename or numeric id, not a display name. Verify the
	// returned identity as well; a name match alone cannot establish requiredness.
	const matches = positiveInteger(Number(requiredWorkflow)) ? String(workflow.id) === requiredWorkflow :
		requiredWorkflow.includes("/") ? workflow.path === requiredWorkflow : basename(workflow.path) === requiredWorkflow;
	if (!matches) return evidence;
	evidence.workflowId = workflow.id;
	evidence.workflowPath = workflow.path;
	const runs = ghJson(repo, ["run", "list", "--branch", branch, "--workflow", String(workflow.id), "--limit", "20",
		"--json", "databaseId,conclusion,status,headSha,workflowName,workflowDatabaseId,createdAt,attempt"]);
	if (!Array.isArray(runs)) return evidence;
	let latest: PlanningHostedRun | null = null;
	let latestTime = -Infinity;
	for (const run of runs) {
		if (!record(run) || !positiveInteger(run.workflowDatabaseId)) return evidence;
		if (run.workflowDatabaseId !== workflow.id) continue;
		if (typeof run.headSha !== "string") return evidence;
		if (run.headSha !== branchHeadSha) continue;
		if (!isHostedRun(run)) return evidence;
		const time = Date.parse(run.createdAt);
		if (!latest || time > latestTime || (time === latestTime && (run.attempt > latest.attempt ||
			(run.attempt === latest.attempt && run.databaseId > latest.databaseId)))) {
			latest = run;
			latestTime = time;
		}
	}
	evidence.run = latest;
	return evidence;
}
function isHostedRun(run: unknown): run is PlanningHostedRun {
	return record(run) && positiveInteger(run.databaseId) && positiveInteger(run.workflowDatabaseId) && positiveInteger(run.attempt) &&
		typeof run.workflowName === "string" && typeof run.headSha === "string" && typeof run.status === "string" &&
		typeof run.conclusion === "string" && typeof run.createdAt === "string" && Number.isFinite(Date.parse(run.createdAt));
}
function ghJson(repo: string, args: readonly string[]): unknown {
	try {
		const result = runSync(["gh", ...args], { cwd: repo, deadline_s: 15, max_output_bytes: 2 * 1_048_576 });
		return result.rc !== 0 || result.truncated ? null : JSON.parse(new TextDecoder("utf-8").decode(result.stdout));
	} catch { return null; }
}
function appendReceiptLine(line: string, receipts: LocalCheckReceipt[]): void {
	if (!line.trim()) return;
	try { const value: unknown = JSON.parse(line); if (record(value)) receipts.push(value); } catch { /* Invalid receipts never establish green. */ }
}
function appendReceiptFile(path: string, jsonl: boolean, receipts: LocalCheckReceipt[]): void {
	const text = safeRead(path, MAX_RECEIPT_BYTES);
	if (text === null) return;
	for (const line of jsonl ? text.split("\n") : [text]) appendReceiptLine(line, receipts);
}
function readLocalReceipts(path: string): LocalCheckReceipt[] {
	if (safePathStat(path) !== "directory") return [];
	const receipts: LocalCheckReceipt[] = [];
	for (const name of readdirSync(path).sort()) {
		if (!name.endsWith(".json") && !name.endsWith(".jsonl")) continue;
		appendReceiptFile(join(path, name), name.endsWith(".jsonl"), receipts);
	}
	return receipts;
}
function parseTomlFile(path: string, optional: boolean): Record<string, unknown> | null {
	let stat;
	try { stat = lstatSync(path); }
	catch (error) { if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return null; throw new Error("Cannot read planning-score config: " + path); }
	if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_TOML_BYTES) throw new Error("Unsafe or oversized planning-score config: " + path);
	const parsed: unknown = Bun.TOML.parse(readFileSync(path, "utf8"));
	if (!record(parsed)) throw new Error("Planning-score config must be a TOML table: " + path);
	if (record(parsed.targets) && ("test_share" in parsed.targets || "bead_self_contained_test_share" in parsed.targets))
		throw new Error("Rename legacy test_share / bead_self_contained_test_share to bead_self_contained_acceptance_present_share in " + path);
	return parsed;
}
function mergeTable(base: unknown, override: unknown): Record<string, unknown> {
	return { ...(record(base) ? base : {}), ...(record(override) ? override : {}) };
}
function mergeRepoConfig(base: Record<string, unknown>, override: Record<string, unknown> | null): Record<string, unknown> {
	if (!override) return base;
	const merged = { ...base };
	for (const key of ["targets", "weights", "plan", "ci"]) merged[key] = mergeTable(base[key], override[key]);
	const baseMissions = record(base.missions) ? base.missions : {};
	const overrideMissions = record(override.missions) ? override.missions : {};
	const missions: Record<string, unknown> = { ...baseMissions };
	for (const [name, value] of Object.entries(overrideMissions)) missions[name] = mergeTable(baseMissions[name], value);
	merged.missions = missions;
	return merged;
}
function loadOverride(repo: string): Record<string, unknown> | null {
	const path = join(repo, ".omp", "planning-score.toml");
	return safePathStat(path) === "missing" ? null : parseTomlFile(path, false);
}
function validateTuning(raw: Record<string, unknown>): PlanningScoreTuning | null {
	const targets = record(raw.targets) ? raw.targets : null;
	const weights = record(raw.weights) ? raw.weights : null;
	if (!targets || !weights) return null;
	const requiredTargets = ["plan_rounds", "plan_last_diff", "converted_once", "coverage_checks", "polish_rounds", "polish_last_changed", "bead_self_contained_median_chars", "bead_self_contained_acceptance_present_share", "bead_self_contained_deps_per_bead", "bead_breadth_max_files", "bead_breadth_max_components", "plan_to_code_hours", "plan_ship_ratio_7d"];
	for (const key of requiredTargets) if (numberValue(targets[key]) === null) return null;
	if (!positiveInteger(targets.bead_breadth_max_files) || !positiveInteger(targets.bead_breadth_max_components)) return null;
	for (const name of SCORE_METRIC_NAMES) {
		if (weights[name] === undefined && (name === "plan_end_state" || name === "plan_end_state_visual" || name === "claim_citations" || name === "plan_skills" || name === "plan_successor" || name === "plan_coverage_matrix" || name === "plan_must_enforcer" || name === PLAN_BACKOUT_METRIC)) continue;
		if (numberValue(weights[name]) === null || numberValue(weights[name])! <= 0) return null;
	}
	if (typeof targets.plan_present !== "boolean" || typeof targets.main_green !== "boolean") return null;
	for (const name of ["plan_end_state", "plan_end_state_visual", "claim_citations", "plan_skills", "plan_must_enforcer"] as const) if (targets[name] !== undefined && typeof targets[name] !== "boolean") return null;
	return { targets: targets as Record<string, number | boolean>, weights: weights as Record<string, number> };
}
function readFleetConfig(kitRoot: string, home: string): { raw: Record<string, unknown>; tuning: PlanningScoreTuning; fleet: FleetRepo[]; planDefault: string } | null {
	const raw = parseTomlFile(join(kitRoot, "config", "planning-score.toml"), false);
	if (!raw) return null;
	const tuning = validateTuning(raw);
	const shipped = selectFleet(raw, home, kitRoot);
	if (!shipped) return null;
	// oq1h.7: shipped config holds no fleet literals; the operator overlay appends the fleet list.
	let fleet = shipped;
	try {
		const extra = readUserFleetRepos(home, kitRoot).map(row => ({ name: row.name, path: row.path, ...(row.tracker === null ? {} : { tracker: row.tracker }) }));
		if (extra.length > 0) fleet = [...shipped, ...extra];
	} catch { return null; }
	const plan = record(raw.plan) ? raw.plan : null;
	const planDefault = plan ? stringValue(plan.default) : null;
	if (!tuning || !planDefault) return null;
	return { raw, tuning, fleet, planDefault };
}
function parseConfigError(root: string, home: string): LoadedPlanningScoreConfig {
	const loaded = readFleetConfig(root, home);
	if (!loaded) throw new Error("Default planning-score config is invalid or unreadable");
	return loaded;
}
export function loadPlanningScoreConfig(kitRoot: string, repoPath: string, home = process.env.HOME ?? ""): LoadedPlanningScoreConfig {
	const base = readFleetConfig(resolve(kitRoot), home);
	if (!base) throw new Error("Default planning-score config is invalid or unreadable");
	const raw = mergeRepoConfig(base.raw, loadOverride(resolve(repoPath)));
	const tuning = validateTuning(raw);
	if (!tuning) throw new Error("Repository planning-score config is invalid");
	const plan = record(raw.plan) ? raw.plan : {};
	return { raw, tuning, fleet: base.fleet, planDefault: stringValue(plan.default) ?? base.planDefault };
}

import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, parse, relative, resolve, sep } from "node:path";
import type { PresentationResult } from "./output.ts";
import { scorePlanningSnapshot, type MissionScore, type PlanningBead, type PlanningScoreSnapshot } from "./planning-score.ts"; import { checkPlanCitations, emptyPlanCitationReport, type PlanCitationReport } from "./planning-cite.ts"; import { planningSkillsLines, readSkillsBesidePlan, type PlanSkillFinding } from "./planning-skills.ts"; import { checkPlanMustEnforcers, type PlanMustReport } from "./planning-must-enforcer.ts";
import { resolveRealBr } from "./kitlib/readonly-br.ts";
import { runSync } from "./kitlib/run.ts";
import { readLocalArtifact } from "./kitlib/artifact.ts";
import { checkPlanUnknowns, MAX_PLAN_BYTES, readConversionPlan, splitPlanLines } from "./planning-source.ts";
import { checkPlanningStations, planningStationLines, type PlanningStationReport } from "./planning-stations.ts";
import { sha256Hex } from "./self-replay-receipt.ts";
import { commandOf, expectedOf, parseBoxes, unreplayableReason } from "./verify.ts";
import { shellTokens } from "./fleet-guard/scratch.ts";
type PlanItem = {
	slug: string;
	title: string;
	line: number;
	type: string;
	priority: string;
	labels: string[];
	dependsOn: string[];
	existing: string;
	parent: string | null;
	discoveredFrom: string;
	what: string;
	why: string;
	acceptance: string;
	noClaim: string;
	templateHeading: string | null;
	templateBody: string;
	relates: string;
	removeDependsOn: string;
	outputs: string[];
	inputs: string[];
	oracles: string[];
};
type UnparseableBlock = { line: number; slug: string | null; heading: string; reasons: string[] };
type ItemFinding = { line?: number; slug?: string; code: string; message: string };
type CoverageFinding = { slug: string; line: number; letter: string; missing_positive: boolean; missing_planted_negative: boolean };
type PlanCycle = { slugs: string[]; path: string[] };
type CapturedCommand = { exit_code: number | null; stdout: string; stderr: string; error: string | null };
type CreatedItem = { slug: string; title: string; id: string; line: number; external_ref: string };
type NativeIssue = {
	id: string;
	title: string;
	description: string;
	acceptance_criteria: string;
	status: string;
	priority: Priority;
	issue_type: string;
	labels: string[];
	dependency_count: number;
	external_ref: string | null;
};
type NativeIssueDetails = NativeIssue & { updated_at: string; parent: string | null; notes: string };
type NativeDependency = { issue_id: string; depends_on_id: string; type: string; status: string };
type ApplyWrite = {
	kind: "EPIC_CREATED" | "ITEM_CREATED" | "AMENDED" | "DEPENDENCY_ADDED";
	id: string;
	slug?: string;
	slugs?: string[];
	target?: string;
	external_ref?: string;
	acceptance_added?: string[];
	contributions_added?: string[];
};
type AmendedTarget = { id: string; slugs: string[]; acceptance_added: string[]; contributions_added: string[]; status: "AMENDED" | "UNCHANGED" | "STALE_ACCEPTANCE"; missing_acceptance?: string[]; stored_acceptance?: string[]; superseded_acceptance?: string[] };
type ForeignTarget = { status: "FOREIGN"; id: string; slug: string };
type ApplyFailure = { step: string; message: string; exit_code: number | null; stdout: string; stderr: string; reconciliation_error?: string };
type ApplyReconciliation = { writes: ApplyWrite[]; error: string | null };
type NativeList = { issues: NativeIssue[]; error: string | null };
type Priority = 0 | 1 | 2 | 3 | 4;
type BeadScoreMetrics = { median_chars: number | null; acceptance_share: number | null; deps_per_bead: number | null; mission_beads: number | null };
type PlanningBeadMetrics = { median_description_chars: number | null; planning_score_median_chars: number | null; acceptance_share: number | null; deps_per_bead: number | null; mission_beads: number | null };
type CreateFailure = { slug: string; line: number | null; exit_code: number | null; stdout: string; stderr: string; error: string | null };
type DependencyEdge = { slug: string; target: string; status: "ADDED" | "SKIPPED_CYCLE" | "ALREADY_PRESENT" | "SKIPPED_FOREIGN" | "SKIPPED_TERMINAL"; issue_id: string; depends_on_id: string };
/** A plan item whose target bead is closed or tombstoned and that would write nothing to it (ompkit-fp72.135.3.51). */
type TerminalTarget = { slug: string; id: string; status: "SATISFIED_TERMINAL" };
type DependencyFailure = { slug: string; target: string; message: string; exit_code?: number | null };
type ParsedPlan = { items: PlanItem[]; unparseable: UnparseableBlock[]; candidateSlugs: Set<string>; candidateBlocks: number; reviewLines: string[] };
type AdmissionProjection = { projection: LandedNode[]; acceptance: [string, string][] };
type AdmissionDiagnostic = ItemFinding & { target?: string };
type LandedNode = {
	slug: string; id: string; type: string; parent: string | null; external_ref: string | null;
	depends_on: string[]; outputs: string[]; inputs: string[]; oracles: string[];
};
type DeliveryDeclaration = { kind: "independent" } |
	{ kind: "release"; integration: string; release: string; optional: string[] };
type DeliveryBinding = { kind: "independent" } |
	{ kind: "release"; integration_id: string; release_id: string; required_ids: string[]; optional_ids: string[] };
const ADMISSION_PROOF = {
	kind: "native-graph-and-revision-binding",
	acceptance: "declared-not-executed",
	requirement_mapping: "not-established",
	review_authority: "not-authenticated",
	dispatch_authority: "not-established",
} as const;
export type PlanningAdmissionBinding = {
	schema: 1; mission: string; plan_path: string; tracker_root: string;
	plan_sha256: string; acceptance_sha256: string; oracle_sha256: string; review_sha256: string; dag_sha256: string;
	projection: LandedNode[]; delivery: DeliveryBinding; proof: typeof ADMISSION_PROOF; receipt_sha256: string;
};
type PlanningAdmission = { verdict: "PASS"; diagnostics: []; binding: PlanningAdmissionBinding }
	| { verdict: "FAIL" | "UNKNOWN"; diagnostics: AdmissionDiagnostic[] };
type PlanningAdmissionOptions = {
	planPath: string; mission: string; trackerRoot: string; allowedRoot?: string;
	env?: NodeJS.ProcessEnv; deadlineMs?: number;
	/** DS-2: the admitting actor; a Planning-Review whose reviewer equals it is refused (REVIEW_SELF_ADMIT). */
	actor?: string;
};
type ProductFileWidthEntry = { slug: string; line: number; product_files: string[] };
type ConvertReport = {
	kind: "planning-convert";
	overall: "CLEAN" | "FINDINGS" | "REFUSED" | "UNAVAILABLE";
	mission: string;
	actor?: string;
	admission?: PlanningAdmission;
	plan_path: string;
	db_dir: string;
	candidate_blocks: number;
	items_parsed: number;
	beads_created: number;
	total_beads_created: number;
	parent_epic_id: string | null;
	created_items: CreatedItem[];
	create_failures: CreateFailure[];
	dependency_edges: DependencyEdge[];
	dependency_failures: DependencyFailure[];
	dependency_cycles: PlanCycle[];
	uncovered_what_letters: CoverageFinding[];
	unparseable_blocks: UnparseableBlock[];
	item_findings: ItemFinding[];
	br_lint_exit_code: number | null;
	br_lint_finding_count: number | null;
	br_lint_clean: boolean | null;
	br_lint_parse_error: string | null;
	br_lint_stdout: string;
	br_lint_stderr: string;
	br_lint_error: string | null;
	br_cycle_exit_code: number | null;
	br_cycle_count: number | null;
	br_cycle_clean: boolean | null;
	br_cycle_parse_error: string | null;
	br_cycle_stdout: string;
	br_cycle_stderr: string;
	br_cycle_error: string | null;
	br_list_exit_code: number | null;
	br_list_error: string | null;
	planning_score_bead_metrics: PlanningBeadMetrics; claim_citations: PlanCitationReport;
	beads_over_one_product_file: ProductFileWidthEntry[]; planning_skills?: PlanSkillFinding[]; plan_must_enforcers?: PlanMustReport;
	planning_stations?: PlanningStationReport;
	database_path?: string;
	db_refusal?: string;
	apply?: boolean;
	tracker_root?: string;
	reused_items?: CreatedItem[];
	terminal_targets?: TerminalTarget[];
	amended_targets?: AmendedTarget[];
	foreign_targets?: ForeignTarget[];
	writes_landed?: ApplyWrite[];
	apply_preflight_error?: string;
	apply_failure?: ApplyFailure;
	merged_dependency_cycles?: string[][];
	text?: string;
};
type BrExitCode = 0 | 1 | 2 | 3 | 4;
const ALLOWED_PRIORITIES: Priority[] = [0, 1, 2, 3, 4];

type BlockHeader = { slug: string; title: string; inlineType: string | null; inlinePriority: string | null; error: string | null };
const BR_TIMEOUT_MS = 60_000;
const BR_MAX_BUFFER = 64 * 1024 * 1024;
const KNOWN_FIELDS = ["type", "priority", "labels", "depends-on", "relates", "remove-depends-on", "existing", "parent", "discovered-from", "WHAT", "WHY", "ACCEPTANCE", "NO-CLAIM", "OUTPUT", "INPUT", "ORACLE"] as const;
const ALLOWED_LABEL_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_:";
const ALLOWED_SLUG_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789-";
const VALID_TYPES = ["task", "feature", "bug", "epic"];
const REQUIRED_FIELDS = ["type", "priority", "labels", "depends-on", "existing", "discovered-from", "WHAT", "WHY", "ACCEPTANCE", "NO-CLAIM"];
const NATIVE_ARGS = ["--no-auto-import", "--no-auto-flush", "--no-daemon", "--no-color"];
const REVIEW_PREFIX = "Planning-Review:";
export function isSlug(value: string): boolean {
	if (!value || value.startsWith("-") || value.endsWith("-")) return false;
	for (const character of value) if (!ALLOWED_SLUG_CHARS.includes(character)) return false;
	return true;
}

function isValidLabel(value: string): boolean {
	if (!value) return false;
	for (const character of value) if (!ALLOWED_LABEL_CHARS.includes(character)) return false;
	return true;
}
function headerFromLine(line: string): BlockHeader | null {
	const trimmed = line.trim();
	if (!trimmed.startsWith("### ")) return null;
	const body = trimmed.slice(4);
	const separator = body.indexOf(" — ");
	if (separator < 0) {
		const partialSlug = body.trim().split(" ")[0] ?? "";
		return { slug: partialSlug || "", title: "", inlineType: null, inlinePriority: null, error: "expected `### <slug> — <title>`" };
	}
	const slug = body.slice(0, separator).trim();
	const titleAndFields = body.slice(separator + 3);
	let title = titleAndFields.trim();
	let inlineType: string | null = null;
	let inlinePriority: string | null = null;
	const typeAt = titleAndFields.indexOf("type:");
	if (typeAt > 0 && titleAndFields[typeAt - 1] === " " && titleAndFields.indexOf("priority:", typeAt + 5) > typeAt) {
		const fields = titleAndFields.slice(typeAt).trim();
		const typeValue = fields.slice("type:".length).trimStart();
		const priorityAt = typeValue.indexOf("priority:");
		if (priorityAt > 0 && typeValue[priorityAt - 1] === " ") {
			inlineType = typeValue.slice(0, priorityAt).trim();
			inlinePriority = typeValue.slice(priorityAt + "priority:".length).trim();
			title = titleAndFields.slice(0, typeAt).trim();
		}
	}
	const error = !isSlug(slug) ? "slug must contain lowercase ASCII letters, digits and hyphens" : !title ? "title is empty" : null;
	return { slug, title, inlineType, inlinePriority, error };
}

function fieldLine(line: string): { key: string; value: string } | null {
	const trimmed = line.trimStart();
	for (const key of KNOWN_FIELDS) {
		const marker = key + ":";
		if (trimmed.startsWith(marker)) return { key, value: trimmed.slice(marker.length).trimStart() };
	}
	return null;
}
function parseTypeAndPriority(value: string): { type: string; priority: string | null } {
	const marker = "priority:";
	const index = value.indexOf(marker);
	if (index > 0 && value[index - 1] === " ") return { type: value.slice(0, index).trim(), priority: value.slice(index + marker.length).trim() };
	return { type: value.trim(), priority: null };
}

function fieldValue(fields: Map<string, string[]> , key: string): string {
	return (fields.get(key) ?? []).join("\n").trim();
}

function parseDelimited(value: string): string[] {
	const values: string[] = [];
	let part = "";
	const push = () => {
		const token = part.trim();
		if (token && token.toLowerCase() !== "(none)" && token.toLowerCase() !== "none") values.push(token);
		part = "";
	};
	for (const character of value) {
		if (character === "," || character === "\n") push();
		else part += character;
	}
	push();
	return values;
}

function requiredFieldError(fields: Map<string, string[]>, key: string): string | null {
	if (!fields.has(key) || (key !== "depends-on" && !fieldValue(fields, key))) return "required field `" + key + ":` is missing or empty";
	return null;
}

function parseBlock(lines: string[], header: BlockHeader, line: number): { item: PlanItem | null; reasons: string[] } {
	const fields = new Map<string, string[]>();
	const reasons: string[] = [];
	if (header.error) reasons.push(header.error);
	if (header.inlineType !== null) fields.set("type", [header.inlineType]);
	if (header.inlinePriority !== null) fields.set("priority", [header.inlinePriority]);
	let activeField = "";
	let templateHeading: string | null = null;
	const templateLines: string[] = [];
	for (const rawLine of lines.slice(1)) {
		const trimmed = rawLine.trim();
		if (trimmed === "## Steps to Reproduce" || trimmed === "## Success Criteria") {
			if (templateHeading !== null) reasons.push("multiple template sections are present");
			else templateHeading = trimmed;
			activeField = "template";
			continue;
		}
		const parsedField = fieldLine(rawLine);
		if (parsedField) {
			if (parsedField.key === "type") {
				const parsedType = parseTypeAndPriority(parsedField.value);
				if (fields.has("type")) reasons.push("field `type:` appears more than once");
				else fields.set("type", [parsedType.type]);
				if (parsedType.priority !== null) {
					if (fields.has("priority")) reasons.push("field `priority:` appears more than once");
					else fields.set("priority", [parsedType.priority]);
				}
				activeField = "type";
				continue;
			}
			if (fields.has(parsedField.key)) reasons.push("field `" + parsedField.key + ":` appears more than once");
			else fields.set(parsedField.key, parsedField.value ? [parsedField.value] : []);
			activeField = parsedField.key;
			continue;
		}
		if (!trimmed) {
			if (activeField === "template") templateLines.push("");
			else if (activeField) fields.get(activeField)?.push("");
			continue;
		}
		if (activeField === "template") templateLines.push(rawLine.trim());
		else if (activeField) fields.get(activeField)?.push(rawLine.trim());
		else reasons.push("unrecognized content without a field name: " + trimmed);
	}
	for (const key of REQUIRED_FIELDS) {
		const reason = requiredFieldError(fields, key);
		if (reason) reasons.push(reason);
	}
	if (fields.has("parent") && !fieldValue(fields, "parent")) reasons.push("optional field `parent:` must not be empty when present");
	if (reasons.length) return { item: null, reasons };
	const labels = parseDelimited(fieldValue(fields, "labels"));
	const item: PlanItem = {
		slug: header.slug,
		title: header.title,
		line,
		type: fieldValue(fields, "type"),
		priority: fieldValue(fields, "priority"),
		labels,
		dependsOn: parseDelimited(fieldValue(fields, "depends-on")),
		existing: fieldValue(fields, "existing"),
		parent: fieldValue(fields, "parent") || null,
		discoveredFrom: fieldValue(fields, "discovered-from"),
		what: fieldValue(fields, "WHAT"),
		why: fieldValue(fields, "WHY"),
		acceptance: fieldValue(fields, "ACCEPTANCE"),
		noClaim: fieldValue(fields, "NO-CLAIM"),
		templateHeading,
		templateBody: templateLines.join("\n").trim(),
		relates: fieldValue(fields, "relates"),
		removeDependsOn: fieldValue(fields, "remove-depends-on"),
		outputs: parseDelimited(fieldValue(fields, "OUTPUT")),
		inputs: parseDelimited(fieldValue(fields, "INPUT")),
		oracles: parseDelimited(fieldValue(fields, "ORACLE")),
	};
	return { item, reasons: [] };
}

function parsePlan(source: string): ParsedPlan {
	const lines = splitPlanLines(source);
	const items: PlanItem[] = [];
	const unparseable: UnparseableBlock[] = [];
	const candidateSlugs = new Set<string>();
	const seenHeaders = new Set<string>();
	const reviewLines: string[] = [];
	let candidateBlocks = 0;
	let lineIndex = 0;
	while (lineIndex < lines.length) {
		const first = lines[lineIndex]!.trim();
		if (first !== "```text") {
			if (first.startsWith(REVIEW_PREFIX)) reviewLines.push(first.slice(REVIEW_PREFIX.length).trim());
			lineIndex++;
			continue;
		}
		const opening = lineIndex;
		const contentStart = opening + 1;
		let closing = contentStart;
		while (closing < lines.length && lines[closing]!.trim() !== "```") closing++;
		const header = lines[contentStart] === undefined ? null : headerFromLine(lines[contentStart]!);
		if (header) {
			candidateBlocks++;
			const blockLine = contentStart + 1;
			const duplicate = Boolean(header.slug && seenHeaders.has(header.slug));
			if (header.slug) {
				candidateSlugs.add(header.slug);
				seenHeaders.add(header.slug);
			}
			if (duplicate) unparseable.push({ line: blockLine, slug: header.slug || null, heading: lines[contentStart]!, reasons: ["duplicate plan slug"] });
			else if (closing === lines.length) unparseable.push({ line: blockLine, slug: header.slug || null, heading: lines[contentStart]!, reasons: ["text fence is not closed"] });
			else {
				const parsed = parseBlock(lines.slice(contentStart, closing), header, blockLine);
				if (!parsed.item) unparseable.push({ line: blockLine, slug: header.slug || null, heading: lines[contentStart]!, reasons: parsed.reasons });
				else items.push(parsed.item);
			}
		}
		lineIndex = closing < lines.length ? closing + 1 : lines.length;
	}
	return { items, unparseable, candidateSlugs, candidateBlocks, reviewLines };
}

/**
 * PLANSTATION1 (ompkit-23a46): stable slice digests, keyed by slug, from this parser itself.
 * The digest covers every parsed PlanItem field except its source `line`, so an unrelated edit
 * above the block never stales a review while any change to the slice's text does.
 */
export function planSliceDigests(source: string): Record<string, string> {
	const digests: Record<string, string> = {};
	for (const item of parsePlan(source).items) {
		digests[item.slug] = sha256Hex(JSON.stringify({
			slug: item.slug, title: item.title, type: item.type, priority: item.priority, labels: item.labels,
			dependsOn: item.dependsOn, existing: item.existing, parent: item.parent, discoveredFrom: item.discoveredFrom,
			what: item.what, why: item.why, acceptance: item.acceptance, noClaim: item.noClaim,
			templateHeading: item.templateHeading, templateBody: item.templateBody, relates: item.relates,
			removeDependsOn: item.removeDependsOn, outputs: item.outputs, inputs: item.inputs, oracles: item.oracles,
		}));
	}
	return digests;
}

function whatLetters(value: string): string[] {
	const letters = new Set<string>();
	for (let index = 0; index + 2 < value.length; index++) {
		if (value[index] !== "(") continue;
		const letter = value[index + 1]!;
		if (letter >= "a" && letter <= "z" && value[index + 2] === ")") letters.add(letter);
	}
	return [...letters].sort();
}

/** Plan tags: ASCII a-z, separated by comma/semicolon and optional space/tab. Bodies remain uninterpreted text. */
type AcceptanceBox = { letter: string; text: string; scopeMask: number; checked: boolean; phase: string };

/** ACPHASE1 (ompkit-9e9w6) phase-shaped token text: build, landed, live, or after with any window (bead-lint validates the window). */
function isPhaseToken(token: string): boolean {
	return token === "build" || token === "landed" || token === "live" || token === "after" || token.startsWith("after ");
}

/** A leading `[phase]` token of `text`, split off, or null. */
function takePhase(text: string): { phase: string; rest: string } | null {
	if (!text.startsWith("[")) return null;
	const close = text.indexOf("]");
	if (close < 0 || !isPhaseToken(text.slice(1, close))) return null;
	return { phase: text.slice(1, close), rest: text.slice(close + 1).trim() };
}

function scopeMask(label: string): number {
	let mask = 0;
	let needsLetter = true;
	for (const character of label) {
		if (character === " " || character === "\t") continue;
		if (needsLetter) {
			if (character < "a" || character > "z") return 0;
			mask |= 1 << (character.charCodeAt(0) - 97);
			needsLetter = false;
		} else {
			if (character !== "," && character !== ";") return 0;
			needsLetter = true;
		}
	}
	return needsLetter ? 0 : mask;
}

function acceptanceLine(line: string): AcceptanceBox | null {
	const trimmed = line.trimStart();
	if (!trimmed.startsWith("- [")) return null;
	const close = trimmed.indexOf("]", 3);
	if (close <= 3) return null;
	let letter = trimmed.slice(3, close).trim();
	let text = trimmed.slice(close + 1).trim();
	let checked = false;
	if (letter === "" || ((letter === "x" || letter === "X") && text.startsWith("["))) {
		checked = letter === "x" || letter === "X";
		const scopeEnd = text.startsWith("[") ? text.indexOf("]") : -1;
		letter = scopeEnd > 1 ? text.slice(1, scopeEnd).trim() : "";
		if (scopeEnd > 1) text = text.slice(scopeEnd + 1).trim();
	}
	let phase = "";
	if (scopeMask(letter) === 0 && isPhaseToken(letter)) {
		phase = letter;
		letter = "";
		const scopeEnd = text.startsWith("[") ? text.indexOf("]") : -1;
		if (scopeEnd > 1 && scopeMask(text.slice(1, scopeEnd).trim())) {
			letter = text.slice(1, scopeEnd).trim();
			text = text.slice(scopeEnd + 1).trim();
		}
	}
	const taken = phase ? null : takePhase(text);
	if (taken) ({ phase, rest: text } = taken);
	return { letter, text, scopeMask: scopeMask(letter), checked, phase };
}

function acceptanceBoxes(value: string): AcceptanceBox[] {
	const boxes: AcceptanceBox[] = [];
	for (const line of splitPlanLines(value)) {
		const box = acceptanceLine(line);
		if (box) boxes.push(box);
		else if (line.trim() && boxes.length) boxes[boxes.length - 1]!.text += " " + line.trim();
	}
	return boxes;
}

/**
 * Logical identity ignores checkbox progress and equivalent scope-tag spelling. Every criterion carries one
 * ACPHASE1 phase tag after its scope letter: the plan's own tag when it has one, else `[build]`. That default is
 * a known weakness: ACREADY1 (ompkit-t8m3r) is where a model flags live or time items mislabeled build.
 */
function criterionText(box: AcceptanceBox): string {
	let label = "";
	for (let index = 0; index < 26; index++) if (box.scopeMask & (1 << index))
		label += (label ? "," : "") + String.fromCharCode(97 + index);
	const tagged = "[" + (box.phase || "build") + "] " + box.text;
	return label ? "[" + label + "] " + tagged : tagged;
}

function canonicalAcceptance(value: string): string {
	const lines = splitPlanLines(value);
	for (let index = 0; index < lines.length; index++) {
		const box = acceptanceLine(lines[index]!);
		if (box) lines[index] = (box.checked ? "- [x] " : "- [ ] ") + criterionText(box);
	}
	return lines.join("\n");
}
function normalizeBoxText(value: string): string {
	const words: string[] = [];
	let current = "";
	for (const character of value.trim()) {
		if (character === " " || character === "\t" || character === "\n" || character === "\r" || character === "\v" || character === "\f") {
			if (current) {
				words.push(current);
				current = "";
			}
			continue;
		}
		current += character;
	}
	if (current) words.push(current);
	return words.join(" ");
}
function missingBoxTexts(needles: string[], haystack: string[]): string[] {
	const counts = new Map<string, number>();
	for (const text of haystack) {
		const key = normalizeBoxText(text);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const missing: string[] = [];
	for (const text of needles) {
		const key = normalizeBoxText(text);
		const count = counts.get(key) ?? 0;
		if (count > 0) counts.set(key, count - 1);
		else missing.push(text);
	}
	return missing;
}

function coverageFindings(items: PlanItem[]): CoverageFinding[] {
	const findings: CoverageFinding[] = [];
	for (const item of items) {
		const letters = whatLetters(item.what);
		if (!letters.length) {
			findings.push({ slug: item.slug, line: item.line, letter: "(none)", missing_positive: true, missing_planted_negative: true });
			continue;
		}
		const boxes = acceptanceBoxes(item.acceptance);
		for (const letter of letters) {
			const matching = boxes.filter((box) => Boolean(box.scopeMask & (1 << (letter.charCodeAt(0) - 97))));
			const hasNegative = matching.some((box) => box.text.toLowerCase().includes("planted negative"));
			const hasPositive = matching.some((box) => !box.text.toLowerCase().includes("planted negative"));
			if (!hasPositive || !hasNegative) findings.push({ slug: item.slug, line: item.line, letter, missing_positive: !hasPositive, missing_planted_negative: !hasNegative });
		}
	}
	return findings;
}

function itemFindings(items: PlanItem[], mission: string): ItemFinding[] {
	const findings: ItemFinding[] = [];
	for (const item of items) {
		for (const label of item.labels) if (!isValidLabel(label)) findings.push({ line: item.line, slug: item.slug, code: "INVALID_LABEL", message: "label `" + label + "` contains characters outside letters, digits, hyphen, underscore and colon" });
		if (!VALID_TYPES.includes(item.type)) findings.push({ line: item.line, slug: item.slug, code: "INVALID_TYPE", message: "unsupported issue type `" + item.type + "`" });
		if (!["0", "1", "2", "3", "4"].includes(item.priority)) findings.push({ line: item.line, slug: item.slug, code: "INVALID_PRIORITY", message: "priority must be 0 through 4" });
		if (item.type === "bug" && item.templateHeading !== "## Steps to Reproduce")
			findings.push({ line: item.line, slug: item.slug, code: "MISSING_BUG_REPRODUCTION", message: "bug item is missing `## Steps to Reproduce`" });
		if (item.type === "epic" && item.templateHeading !== "## Success Criteria")
			findings.push({ line: item.line, slug: item.slug, code: "MISSING_EPIC_SUCCESS_CRITERIA", message: "epic item is missing `## Success Criteria`" });
		if (!item.labels.includes("mission:" + mission)) findings.push({ line: item.line, slug: item.slug, code: "MISSION_LABEL_MISSING", message: "labels do not include `mission:" + mission + "`" });
		if (item.labels.some((label) => label.startsWith("mission:") && label !== "mission:" + mission))
			findings.push({ line: item.line, slug: item.slug, code: "MISSION_LABEL_CONFLICT", message: "labels include a different mission than `" + mission + "`" });
	}
	return findings;
}

function cycleKey(slugs: string[]): string {
	const loop = slugs.slice(0, -1);
	if (!loop.length) return "";
	let least = 0;
	for (let index = 1; index < loop.length; index++) if (loop[index]! < loop[least]!) least = index;
	const rotated = loop.slice(least).concat(loop.slice(0, least));
	return rotated.concat(rotated[0]!).join("\u0000");
}

function planCycles(items: PlanItem[]): { cycles: PlanCycle[]; cycleEdges: Set<string> } {
	const bySlug = new Map(items.map((item) => [item.slug, item]));
	const states = new Map<string, number>();
	const stack: string[] = [];
	const cyclesByKey = new Map<string, PlanCycle>();
	const cycleEdges = new Set<string>();
	const visit = (slug: string): void => {
		states.set(slug, 1);
		stack.push(slug);
		for (const dependency of bySlug.get(slug)?.dependsOn ?? []) {
			if (!bySlug.has(dependency)) continue;
			const state = states.get(dependency) ?? 0;
			if (state === 0) visit(dependency);
			else if (state === 1) {
				const cycleStart = stack.lastIndexOf(dependency);
				const path = stack.slice(cycleStart).concat(dependency);
				const key = cycleKey(path);
				if (!cyclesByKey.has(key)) cyclesByKey.set(key, { slugs: path.slice(0, -1), path });
				for (let index = 0; index + 1 < path.length; index++) cycleEdges.add(path[index]! + "\u0000" + path[index + 1]!);
			}
		}
		stack.pop();
		states.set(slug, 2);
	};
	for (const item of items) if ((states.get(item.slug) ?? 0) === 0) visit(item.slug);
	return { cycles: [...cyclesByKey.values()], cycleEdges };
}

function descriptionFor(item: PlanItem, planPath: string, textOnlyDependencies: string[], mission: string): string {
	const sections = [
		"Source item: " + mission + ":" + item.slug + " (" + planPath + ":" + item.line + ")",
		"",
		"WHAT:", item.what,
		"",
		"WHY:", item.why,
		"",
		"NO-CLAIM:", item.noClaim,
	];
	if (item.templateHeading) sections.push("", item.templateHeading, item.templateBody);
	const metadata = [
		["existing", item.existing],
		["parent", item.parent],
		["discovered-from", item.discoveredFrom],
		["relates", item.relates],
		["remove-depends-on", item.removeDependsOn],
		["depends-on references kept as text", textOnlyDependencies.join(", ")],
	].filter((entry) => entry[1]);
	if (metadata.length) {
		sections.push("", "Source metadata:");
		for (const [key, value] of metadata) sections.push(key + ": " + value);
	}
	return sections.join("\n").trim();
}

function safeDbDirectory(path: string, cwd: string): { directory: string; database: string } | { error: string } {
	const directory = resolve(cwd, path);
	if (directory.split(sep).includes(".beads")) return { error: "--db must not be inside a `.beads` tracker directory" };
	if (directory === parse(directory).root) return { error: "--db must name a dedicated isolated directory" };
	let current = parse(directory).root;
	for (const component of directory.slice(current.length).split(sep)) {
		if (!component) continue;
		current = join(current, component);
		try {
			if (lstatSync(current).isSymbolicLink()) return { error: "--db path contains a symbolic link" };
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") break;
			return { error: "--db path cannot be safely inspected: " + (error instanceof Error ? error.message : String(error)) };
		}
	}
	try {
		const stat = lstatSync(directory);
		if (stat.isSymbolicLink() || !stat.isDirectory()) return { error: "--db must be a real directory, not a file or link" };
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
			return { error: "--db directory cannot be inspected: " + (error instanceof Error ? error.message : String(error)) };
		try {
			mkdirSync(directory, { recursive: true, mode: 0o700 });
		} catch (createError) {
			return { error: "cannot create isolated --db directory: " + (createError instanceof Error ? createError.message : String(createError)) };
		}
	}
	try {
		const names = readdirSync(directory);
		const unexpected = names.filter((name) => name !== ".owner");
		if (unexpected.length) return { error: "--db directory is not fresh; unexpected entries: " + unexpected.join(", ") };
		if (names.includes(".owner")) {
			const owner = lstatSync(join(directory, ".owner"));
			if (!owner.isFile() || owner.isSymbolicLink()) return { error: "--db .owner must be a regular file" };
		}
	} catch (error) {
		return { error: "--db directory cannot be inspected: " + (error instanceof Error ? error.message : String(error)) };
	}
	return { directory, database: join(directory, ".beads", "beads.db") };
}

function safeTrackerRoot(path: string, cwd: string): { trackerRoot: string; commandCwd: string; database: string } | { error: string } {
	if (!path.trim()) return { error: "--tracker-root requires a non-empty directory" };
	const trackerRoot = resolve(cwd, path);
	let current = parse(trackerRoot).root;
	for (const component of trackerRoot.slice(current.length).split(sep)) {
		if (!component) continue;
		current = join(current, component);
		try {
			if (lstatSync(current).isSymbolicLink()) return { error: "--tracker-root path contains a symbolic link" };
		} catch (error) {
			return { error: "--tracker-root path cannot be safely inspected: " + (error instanceof Error ? error.message : String(error)) };
		}
	}
	try {
		const rootStat = lstatSync(trackerRoot);
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { error: "--tracker-root must be a real directory, not a file or link" };
		const isBeadsDirectory = parse(trackerRoot).base === ".beads";
		const beadsDirectory = isBeadsDirectory ? trackerRoot : join(trackerRoot, ".beads");
		const beadsStat = isBeadsDirectory ? rootStat : lstatSync(beadsDirectory);
		if (beadsStat.isSymbolicLink() || !beadsStat.isDirectory()) return { error: "--tracker-root must contain a real `.beads` directory" };
		const database = join(beadsDirectory, "beads.db");
		const databaseStat = lstatSync(database);
		if (databaseStat.isSymbolicLink() || !databaseStat.isFile()) return { error: "--tracker-root must contain a regular `.beads/beads.db` file" };
		return { trackerRoot, commandCwd: isBeadsDirectory ? parse(trackerRoot).dir : trackerRoot, database };
	} catch (error) {
		return { error: "--tracker-root cannot be safely inspected: " + (error instanceof Error ? error.message : String(error)) };
	}
}


function runBrCommand(args: string[], database: string, cwd: string, input?: string, actor = "planning-convert-dry-run"): CapturedCommand {
	try {
		const result = spawnSync("br", [...args, "--db", database, "--actor", actor, ...NATIVE_ARGS, "--json"], {
			cwd, input, encoding: "utf8", timeout: BR_TIMEOUT_MS, maxBuffer: BR_MAX_BUFFER,
			env: { ...process.env, RUST_LOG: "warn" },
		});
		return { exit_code: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "", error: result.error?.message ?? null };
	} catch (error) {
		return { exit_code: null, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) };
	}
}

function createdId(stdout: string): string | null {
	let value: unknown;
	try { value = JSON.parse(stdout); }
	catch { return null; }
	if (Array.isArray(value)) value = value[0];
	if (typeof value !== "object" || value === null || !("id" in value) || typeof value.id !== "string") return null;
	return value.id;
}

function decodeNativeList(stdout: string): NativeList {
	let value: unknown;
	try { value = JSON.parse(stdout); }
	catch (error) { return { issues: [], error: "br list returned invalid JSON: " + (error instanceof Error ? error.message : String(error)) }; }
	let values: unknown[];
	if (Array.isArray(value)) values = value;
	else if (typeof value === "object" && value !== null && "issues" in value && Array.isArray(value.issues)) values = value.issues;
	else return { issues: [], error: "br list JSON did not contain an issues array" };
	const issues: NativeIssue[] = [];
	for (let index = 0; index < values.length; index++) {
		const row = values[index];
		if (typeof row !== "object" || row === null || Array.isArray(row))
			return { issues: [], error: "br list issue " + index + " has an invalid shape" };
		// Native br omits empty optional text/labels; present invalid values still refuse.
		const description = "description" in row ? row.description ?? "" : "";
		const acceptance = "acceptance_criteria" in row ? row.acceptance_criteria ?? "" : "";
		const rawLabels = "labels" in row ? row.labels : undefined;
		if (!("id" in row) || typeof row.id !== "string" ||
			!("title" in row) || typeof row.title !== "string" ||
			typeof description !== "string" ||
			typeof acceptance !== "string" ||
			!("status" in row) || typeof row.status !== "string" ||
			!("priority" in row) || typeof row.priority !== "number" ||
			!("issue_type" in row) || typeof row.issue_type !== "string" ||
			(rawLabels !== undefined && !Array.isArray(rawLabels)) ||
			!("dependency_count" in row) || typeof row.dependency_count !== "number")
			return { issues: [], error: "br list issue " + index + " has an invalid shape" };
		const priority = ALLOWED_PRIORITIES.find((candidate) => candidate === row.priority);
		if (priority === undefined) return { issues: [], error: "br list issue " + index + " has an invalid priority" };
		const labels: string[] = [];
		if (rawLabels !== undefined) {
			for (const label of rawLabels) {
				if (typeof label !== "string") return { issues: [], error: "br list issue " + index + " has a non-string label" };
				labels.push(label);
			}
		}
		const externalRef = "external_ref" in row && typeof row.external_ref === "string" ? row.external_ref : null;
		issues.push({ id: row.id, title: row.title, description,
			status: row.status, priority, issue_type: row.issue_type, labels, dependency_count: row.dependency_count, external_ref: externalRef, acceptance_criteria: acceptance });
	}
	return { issues, error: null };
}

function decodeNativeShow(stdout: string, requestedId: string): { issue: NativeIssueDetails | null; error: string | null } {
	let value: unknown;
	try { value = JSON.parse(stdout); }
	catch (error) { return { issue: null, error: "br show returned invalid JSON: " + (error instanceof Error ? error.message : String(error)) }; }
	if (!Array.isArray(value) || value.length !== 1) return { issue: null, error: "br show did not return exactly one issue" };
	const row = value[0];
	if (typeof row !== "object" || row === null || Array.isArray(row)) return { issue: null, error: "br show issue has an invalid shape" };
	const record = row as Record<string, unknown>;
	if (record.id !== requestedId) return { issue: null, error: "br show returned a different issue id" };
	const description = record.description ?? "";
	const acceptance = record.acceptance_criteria ?? "";
	const rawLabels = record.labels;
	if (typeof record.title !== "string" || typeof description !== "string" ||
		typeof acceptance !== "string" || typeof record.status !== "string" ||
		typeof record.priority !== "number" || !ALLOWED_PRIORITIES.includes(record.priority as Priority) ||
		typeof record.issue_type !== "string" || (rawLabels !== undefined && !Array.isArray(rawLabels)))
		return { issue: null, error: "br show issue has an invalid field shape" };
	if (typeof record.updated_at !== "string") return { issue: null, error: "br show issue has no updated_at value" };
	if ("parent" in record && record.parent !== null && typeof record.parent !== "string")
		return { issue: null, error: "br show issue has an invalid parent value" };
	if ("notes" in record && record.notes !== null && typeof record.notes !== "string")
		return { issue: null, error: "br show issue has invalid notes" };
	const labels: string[] = [];
	if (rawLabels !== undefined) {
		for (const label of rawLabels) {
			if (typeof label !== "string") return { issue: null, error: "br show issue has a non-string label" };
			labels.push(label);
		}
	}
	if ("external_ref" in record && record.external_ref !== null && typeof record.external_ref !== "string")
		return { issue: null, error: "br show issue has an invalid external_ref" };
	return {
		issue: {
			id: requestedId, title: record.title, description,
			acceptance_criteria: acceptance, status: record.status,
			priority: record.priority as Priority, issue_type: record.issue_type, labels,
			dependency_count: 0, external_ref: typeof record.external_ref === "string" ? record.external_ref : null,
			updated_at: record.updated_at, parent: typeof record.parent === "string" ? record.parent : null,
			notes: typeof record.notes === "string" ? record.notes : "",
		},
		error: null,
	};
}

function decodeNativeDependencies(stdout: string, issueId: string): { dependencies: NativeDependency[]; error: string | null } {
	let value: unknown;
	try { value = JSON.parse(stdout); }
	catch (error) { return { dependencies: [], error: "br dep list returned invalid JSON: " + (error instanceof Error ? error.message : String(error)) }; }
	if (!Array.isArray(value)) return { dependencies: [], error: "br dep list JSON was not an array" };
	const dependencies: NativeDependency[] = [];
	for (let index = 0; index < value.length; index++) {
		const row = value[index];
		if (typeof row !== "object" || row === null || Array.isArray(row) ||
			!("issue_id" in row) || typeof row.issue_id !== "string" ||
			!("depends_on_id" in row) || typeof row.depends_on_id !== "string" ||
			!("type" in row) || typeof row.type !== "string" ||
			!("status" in row) || typeof row.status !== "string")
			return { dependencies: [], error: "br dep list row " + index + " has an invalid shape" };
		if (row.issue_id !== issueId) return { dependencies: [], error: "br dep list returned an edge for a different issue" };
		dependencies.push({ issue_id: row.issue_id, depends_on_id: row.depends_on_id, type: row.type, status: row.status });
	}
	return { dependencies, error: null };
}

type NativeCount = { count: number | null; error: string | null };
const isJsonRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function nativeCount(output: string, label: string, arrayKeys: string[], countKeys: string[]): NativeCount {
	let value: unknown;
	try { value = JSON.parse(output); }
	catch (error) { return { count: null, error: label + " returned invalid JSON: " + (error instanceof Error ? error.message : String(error)) }; }
	if (!isJsonRecord(value)) return { count: null, error: label + " JSON was not an object" };
	const counts: number[] = [];
	for (const key of arrayKeys) {
		if (!(key in value)) continue;
		const entries = value[key];
		if (!Array.isArray(entries)) return { count: null, error: label + " JSON field `" + key + "` was not an array" };
		counts.push(entries.length);
	}
	for (const key of countKeys) {
		if (!(key in value)) continue;
		const count = value[key];
		if (typeof count !== "number" || !Number.isInteger(count) || count < 0)
			return { count: null, error: label + " JSON field `" + key + "` was not a nonnegative integer" };
		counts.push(count);
	}
	if (!counts.length) return { count: null, error: label + " JSON did not expose a count" };
	const count = Math.max(...counts);
	if (counts.some((value) => value !== count)) return { count, error: label + " JSON count fields disagree" };
	return { count, error: null };
}

function metricValue(score: MissionScore): BeadScoreMetrics {
	const value = score.metrics.bead_self_contained?.value;
	if (typeof value !== "object" || value === null || !("median_chars" in value) || !("acceptance_present_share" in value) || !("deps_per_bead" in value) || !("mission_beads" in value))
		return { median_chars: null, acceptance_share: null, deps_per_bead: null, mission_beads: null };
	return {
		median_chars: typeof value.median_chars === "number" ? value.median_chars : null,
		acceptance_share: typeof value.acceptance_present_share === "number" ? value.acceptance_present_share : null,
		deps_per_bead: typeof value.deps_per_bead === "number" ? value.deps_per_bead : null,
		mission_beads: typeof value.mission_beads === "number" ? value.mission_beads : null,
	};
}

function median(values: number[]): number | null {
	if (!values.length) return null;
	const ordered = [...values].sort((left, right) => left - right);
	const middle = Math.floor(ordered.length / 2);
	return ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2;
}

/**
 * PLANWIDTH1 (ompkit-msg1ym): one product file per bead. Tokens naming tests or
 * bookkeeping never count; only distinct normalized product paths remain.
 */
function normalizeProductFileToken(raw: string): string | null {
	const leading = "`'\"([{<";
	const trailing = "`'\".,;:!?)]}>";
	let start = 0;
	let end = raw.length;
	while (start < end && leading.includes(raw[start]!)) start++;
	while (end > start && trailing.includes(raw[end - 1]!)) end--;
	let path = raw.slice(start, end);
	if (!path || path.includes("=")) return null;
	const colon = path.lastIndexOf(":");
	if (colon > path.lastIndexOf("/")) {
		const suffix = path.slice(colon + 1);
		if (/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(suffix)) path = path.slice(0, colon);
		else if (suffix.length > 0) return null;
	}
	if (path.startsWith("./")) path = path.slice(2);
	while (path.startsWith("./")) path = path.slice(2);
	if (!path || path.startsWith("/") || path.startsWith("-")) return null;
	if (path.includes("\\") || path.includes("://") || path.includes("*") || path.includes("?")) return null;
	if (path.includes("..")) return null;
	if (path.includes(":")) return null;
	const parts = path.split("/");
	for (const part of parts) if (!part || part === "." || part === "..") return null;
	const filename = parts.at(-1)!;
	const dot = filename.lastIndexOf(".");
	if (dot <= 0 || dot === filename.length - 1) return null;
	const extension = filename.slice(dot + 1);
	if (!/^[A-Za-z0-9]+$/.test(extension)) return null;
	let allDigits = true;
	for (const character of extension) if (character < "0" || character > "9") { allDigits = false; break; }
	if (allDigits) return null;
	return path;
}

function isProductFileTestPath(path: string): boolean {
	const parts = path.split("/");
	if (parts[0] === "tests" || parts[0] === "test") return true;
	const filename = parts.at(-1)!;
	if (filename.includes(".test.") || filename.includes(".spec.")) return true;
	if (filename.startsWith("test_")) return true;
	const dot = filename.lastIndexOf(".");
	const stem = dot > 0 ? filename.slice(0, dot) : filename;
	if (stem.endsWith("_test")) return true;
	return false;
}

function isProductFileBookkeeping(path: string): boolean {
	if (path === "ROADMAP.md") return true;
	if (path.startsWith("changelog.d/") && path.endsWith(".md")) return true;
	return false;
}

function collectProductFiles(text: string): string[] {
	const files = new Set<string>();
	let start = 0;
	while (start < text.length) {
		while (start < text.length && (text[start] === "," || text[start] === ";" || text[start]!.trim().length === 0)) start++;
		if (start >= text.length) break;
		let end = start;
		while (end < text.length && text[end] !== "," && text[end] !== ";" && text[end]!.trim().length > 0) end++;
		const candidate = normalizeProductFileToken(text.slice(start, end));
		if (candidate && !isProductFileTestPath(candidate) && !isProductFileBookkeeping(candidate)) files.add(candidate);
		start = end + 1;
	}
	return [...files].sort();
}

/**
 * PLANWIDTH1 (ompkit-msg1ym): deterministic product-file width report. Every
 * executable (non-epic) parsed plan item naming more than one product file in
 * its WHAT, WHY, NO-CLAIM or ACCEPTANCE text contributes one entry. Pure: plan
 * source in, entries out; never touches the tracker or the exit status.
 */
export function productFileWidthReport(source: string): ProductFileWidthEntry[] {
	const entries: ProductFileWidthEntry[] = [];
	for (const item of parsePlan(source).items) {
		if (item.type.trim().toLowerCase() === "epic") continue;
		const combined = [item.what, item.why, item.noClaim, item.acceptance].join("\n");
		const productFiles = collectProductFiles(combined);
		if (productFiles.length > 1) entries.push({ slug: item.slug, line: item.line, product_files: productFiles });
	}
	return entries;
}

function reportText(data: ConvertReport): string {
	const lines = [
		"Planning conversion: " + data.overall,
		"Mission: " + data.mission,
		"Plan: " + data.plan_path,
		data.apply ? "Tracker root: " + (data.tracker_root ?? data.db_dir) : "Isolated database directory: " + data.db_dir,
		"Items parsed: " + data.items_parsed,
		"Plan beads created: " + data.beads_created + "; total beads including parent epic: " + data.total_beads_created,
		"Parent epic: " + (data.parent_epic_id ?? "not created"),
	];
	if (data.db_refusal) lines.push("Database refusal: " + data.db_refusal);
	lines.push("", "br lint findings (stdout verbatim; exit code " + data.br_lint_exit_code + "; count " + data.br_lint_finding_count + "; clean " + data.br_lint_clean + "):", data.br_lint_stdout || "(no stdout)");
	if (data.br_lint_parse_error) lines.push("br lint result parse error: " + data.br_lint_parse_error);
	if (data.br_lint_stderr) lines.push("br lint stderr (verbatim):", data.br_lint_stderr);
	if (data.br_lint_error) lines.push("br lint process error: " + data.br_lint_error);
	lines.push("", "Dependency cycles:");
	if (!data.dependency_cycles.length) lines.push("(none in plan source)");
	else for (const cycle of data.dependency_cycles) lines.push("- " + cycle.path.join(" -> "));
	lines.push("Native br cycle check (exit code " + data.br_cycle_exit_code + "; count " + data.br_cycle_count + "; clean " + data.br_cycle_clean + "; stdout verbatim):", data.br_cycle_stdout || "(no stdout)");
	if (data.br_cycle_parse_error) lines.push("br cycle result parse error: " + data.br_cycle_parse_error);
	if (data.br_cycle_stderr) lines.push("br cycle stderr (verbatim):", data.br_cycle_stderr);
	if (data.br_cycle_error) lines.push("br cycle process error: " + data.br_cycle_error);
	lines.push("", "WHAT-letter coverage:");
	if (!data.uncovered_what_letters.length) lines.push("(all WHAT letters have positive and planted-negative boxes)");
	else for (const entry of data.uncovered_what_letters) {
		const missing: string[] = [];
		if (entry.missing_positive) missing.push("missing positive");
		if (entry.missing_planted_negative) missing.push("missing planted-negative");
		lines.push("- " + entry.slug + " (line " + entry.line + ") WHAT " + entry.letter + ": " + missing.join(", "));
	}
	if (data.planning_stations) lines.push(...planningStationLines(data.planning_stations));
	lines.push("", "Item findings:");
	if (!data.item_findings.length) lines.push("(none)");
	else for (const finding of data.item_findings) lines.push("- " + (finding.slug ?? "<plan>") + (finding.line ? " (line " + finding.line + ")" : "") + " " + finding.code + ": " + finding.message);
	lines.push("", "Claim citations:"); const claim = data.claim_citations ?? emptyPlanCitationReport(); if (!claim.findings.length) lines.push("(none)"); else for (const finding of claim.findings) lines.push("- (line " + finding.line + ") " + finding.code + ": " + finding.message); const must = data.plan_must_enforcers; lines.push("", "Must/enforcer checks:"); if (!must || !must.findings.length) lines.push("(none)"); else for (const finding of must.findings) lines.push("- (line " + finding.line + ") " + finding.code + ": " + finding.message); lines.push("", "Beads over one product file:");
	const widthEntries = data.beads_over_one_product_file ?? [];
	if (!widthEntries.length) lines.push("(none)");
	else for (const entry of widthEntries) lines.push("- " + entry.slug + " (line " + entry.line + "): " + entry.product_files.join(", "));
	lines.push("", "Unparseable blocks:");
	if (!data.unparseable_blocks.length) lines.push("(none)");
	else for (const block of data.unparseable_blocks) lines.push("- " + (block.slug ?? "<unknown>") + " (line " + block.line + "): " + block.reasons.join("; "));
	lines.push("", "Planning-score bead metrics:");
	const metrics = data.planning_score_bead_metrics;
	lines.push(
		"- median description chars: " + metrics.median_description_chars,
		"- planning-score median item chars: " + metrics.planning_score_median_chars,
		"- acceptance share: " + metrics.acceptance_share,
		"- deps per bead: " + metrics.deps_per_bead,
		"- mission beads: " + metrics.mission_beads,
	);
	lines.push("", "Created items:");
	if (!data.created_items.length) lines.push("(none)");
	else for (const item of data.created_items) lines.push("- " + item.slug + " => " + item.id + " (" + item.external_ref + ")");
	if (data.create_failures.length) {
		lines.push("", "Creation failures:");
		for (const failure of data.create_failures) lines.push("- " + failure.slug + ": " + (failure.error ?? failure.stderr));
	}
	lines.push("", "Dependency edges:");
	if (!data.dependency_edges.length) lines.push("(none)");
	else for (const edge of data.dependency_edges) lines.push("- " + edge.slug + " -> " + edge.target + " [" + edge.status + "]");
	if (data.dependency_failures.length) {
		lines.push("", "Dependency failures:");
		for (const failure of data.dependency_failures) lines.push("- " + failure.slug + " -> " + failure.target + ": " + failure.message);
	}
	if (data.br_list_error) lines.push("br list error: " + data.br_list_error);
	if (data.apply) {
		lines.push("", "Apply writes landed: " + (data.writes_landed?.length ?? 0));
		if (data.writes_landed?.length) for (const write of data.writes_landed) lines.push("- " + JSON.stringify(write));
		if (data.reused_items?.length) for (const item of data.reused_items) lines.push("- REUSED " + item.id + " (" + item.slug + ")");
		if (data.terminal_targets?.length) for (const item of data.terminal_targets) lines.push("- " + item.status + " " + item.id + " (" + item.slug + ")");
		if (data.amended_targets?.length) for (const target of data.amended_targets) {
			lines.push("- " + target.status + " " + target.id + " (" + target.slugs.join(", ") + ")");
			if (target.status === "STALE_ACCEPTANCE") {
				for (const box of target.missing_acceptance ?? []) lines.push("  - missing acceptance box: " + box);
				for (const box of target.stored_acceptance ?? []) lines.push("  - stored acceptance box: " + box);
			}
			for (const box of target.superseded_acceptance ?? []) lines.push("  - superseded acceptance box: " + box);
		}
		if (data.foreign_targets?.length) for (const target of data.foreign_targets)
			lines.push("- FOREIGN " + target.id + " + " + target.slug);
		if (data.merged_dependency_cycles?.length) for (const cycle of data.merged_dependency_cycles)
			lines.push("- merged tracker: " + cycle.join(" -> "));
		if (data.apply_preflight_error) lines.push("Apply preflight refused: " + data.apply_preflight_error);
		if (data.apply_failure) lines.push("Apply failed at " + data.apply_failure.step + ": " + data.apply_failure.message);
		if (data.apply_failure?.reconciliation_error) lines.push("Apply write reconciliation: " + data.apply_failure.reconciliation_error);
	}
	return [...lines, ...planningSkillsLines(data.planning_skills)].join("\n");
}

function finish(data: ConvertReport, code: BrExitCode): PresentationResult {
	data.text = data.admission
		? data.admission.verdict === "PASS"
			? `Plan admission PASS (native graph and revision binding): ${data.admission.binding.receipt_sha256}\n`
				+ "Acceptance and oracle commands were not executed. This receipt does not establish requirement coverage, authenticate review, or authorize dispatch or release."
			: [`Plan admission ${data.admission.verdict}`, ...data.admission.diagnostics.map(row =>
				`${row.code}${row.slug ? " " + row.slug : ""}${row.target ? " [" + row.target + "]" : ""}${row.line ? " (line " + row.line + ")" : ""}: ${row.message}`)].join("\n")
		: reportText(data);
	const command = data.admission ? "omp-kit planning convert --admit --plan PATH --mission M --tracker-root DIR"
		: data.apply ? "omp-kit planning convert --plan PATH --mission M --apply --tracker-root DIR --actor ACTOR"
		: "omp-kit planning convert --plan PATH --mission M --dry-run --db DIR";
	return { code, data, verification: code === 0 ? "PERFORMED" : "UNVERIFIED", commands: [command] };
}

function baseReport(planPath: string, mission: string, dbDir: string): ConvertReport {
	return {
		kind: "planning-convert", overall: "FINDINGS", mission, plan_path: planPath, db_dir: dbDir,
		candidate_blocks: 0, items_parsed: 0, beads_created: 0, total_beads_created: 0, parent_epic_id: null,
		created_items: [], create_failures: [], dependency_edges: [], dependency_failures: [], dependency_cycles: [],
		uncovered_what_letters: [], unparseable_blocks: [], item_findings: [],
		br_lint_exit_code: null, br_lint_finding_count: null, br_lint_clean: null, br_lint_parse_error: null,
		br_lint_stdout: "", br_lint_stderr: "", br_lint_error: null,
		br_cycle_exit_code: null, br_cycle_count: null, br_cycle_clean: null, br_cycle_parse_error: null,
		br_cycle_stdout: "", br_cycle_stderr: "", br_cycle_error: null,
		br_list_exit_code: null, br_list_error: null,
		planning_score_bead_metrics: { median_description_chars: null, planning_score_median_chars: null, acceptance_share: null, deps_per_bead: null, mission_beads: null },
		beads_over_one_product_file: [], claim_citations: emptyPlanCitationReport(), plan_must_enforcers: { status: "PASS", normative_sentences: 0, findings: [] },
	};
}


function descriptionDependencies(item: PlanItem, candidateSlugs: Set<string>): string[] {
	return item.dependsOn.filter((slug) => !candidateSlugs.has(slug));
}

function createArgs(item: PlanItem, parentId: string, planPath: string, candidateSlugs: Set<string>, mission: string): { args: string[]; input: string } {
	const textOnlyDependencies = descriptionDependencies(item, candidateSlugs);
	return {
		args: ["create", "--title", item.title, "--type", item.type, "--priority", item.priority,
			"--labels", item.labels.join(","), "--parent", parentId, "--external-ref", mission + ":" + item.slug,
			"--description-file", "-", "--acceptance-criteria", canonicalAcceptance(item.acceptance)],
		input: descriptionFor(item, planPath, textOnlyDependencies, mission),
	};
}

/** `terminal`: the target bead is closed or tombstoned; it is never written (no amendment, no edge from it). */
type ApplyTarget = { kind: "existing" | "new" | "foreign"; id: string | null; reused: boolean; details?: NativeIssueDetails; terminal?: boolean };
type ApplyDependency = { item: PlanItem; targetSlug: string; foreign: boolean };

function mergedGraphCycles(adjacency: Map<string, string[]>): string[][] {
	const nodes = new Set<string>(adjacency.keys());
	for (const targets of adjacency.values()) for (const target of targets) nodes.add(target);
	const state = new Map<string, number>();
	const stack: string[] = [];
	const cycles = new Map<string, string[]>();
	const visit = (node: string): void => {
		state.set(node, 1);
		stack.push(node);
		for (const target of adjacency.get(node) ?? []) {
			const targetState = state.get(target) ?? 0;
			if (targetState === 0) visit(target);
			else if (targetState === 1) {
				const cycle = stack.slice(stack.lastIndexOf(target)).concat(target);
				cycles.set(cycleKey(cycle), cycle);
			}
		}
		stack.pop();
		state.set(node, 2);
	};
	for (const node of nodes) if ((state.get(node) ?? 0) === 0) visit(node);
	return [...cycles.values()];
}

function runPlanningConvertApply(
	data: ConvertReport,
	items: PlanItem[],
	candidateSlugs: Set<string>,
	cwd: string,
	trackerRoot: string,
	actor: string,
	amendAcceptance: boolean,
): PresentationResult {
	data.writes_landed = [];
	data.created_items = [];
	data.reused_items = [];
	data.terminal_targets = [];
	data.amended_targets = [];
	data.foreign_targets = [];
	data.merged_dependency_cycles = [];
	const refuse = (message: string): PresentationResult => {
		data.overall = "REFUSED";
		data.apply_preflight_error = message;
		return finish(data, 1);
	};
	if (data.unparseable_blocks.length || data.item_findings.length || data.uncovered_what_letters.length || data.dependency_cycles.length)
		return refuse("the plan has parse, validation, coverage, or dependency-cycle findings");
	if (!items.length) return refuse("the plan contains no applicable items");

	const tracker = safeTrackerRoot(trackerRoot, cwd);
	if ("error" in tracker) return refuse(tracker.error);
	data.tracker_root = tracker.trackerRoot;
	data.db_dir = tracker.trackerRoot;
	data.database_path = tracker.database;
	const runApplyBr = (args: string[], database: string, commandCwd: string, input?: string): CapturedCommand =>
		runBrCommand(args, database, commandCwd, input, actor);

	const listResult = runApplyBr(["list", "--all", "--limit", "0"], tracker.database, tracker.commandCwd);
	data.br_list_exit_code = listResult.exit_code;
	if (listResult.exit_code !== 0 || listResult.error)
		return refuse(listResult.error ?? (listResult.stderr.trim() || "br list failed"));
	const decodedList = decodeNativeList(listResult.stdout);
	if (decodedList.error) {
		data.br_list_error = decodedList.error;
		return refuse(decodedList.error);
	}
	const issuesById = new Map(decodedList.issues.map((issue) => [issue.id, issue]));
	const detailsById = new Map<string, NativeIssueDetails>();
	let detailsError: string | null = null;
	const loadDetails = (id: string): NativeIssueDetails | null => {
		const cached = detailsById.get(id);
		if (cached) return cached;
		const result = runApplyBr(["show", id], tracker.database, tracker.commandCwd);
		if (result.exit_code !== 0 || result.error) {
			detailsError = result.error ?? (result.stderr.trim() || "br show exited with status " + result.exit_code);
			return null;
		}
		const decoded = decodeNativeShow(result.stdout, id);
		if (decoded.error || !decoded.issue) {
			detailsError = decoded.error ?? "br show did not return issue details";
			return null;
		}
		detailsById.set(id, decoded.issue);
		return decoded.issue;
	};

	const targetBySlug = new Map<string, ApplyTarget>();
	const foreignTargets: ForeignTarget[] = [];
	for (const item of items) {
		if (item.existing !== "(new)") {
			const existingId = item.existing.endsWith(" (amend)") ? item.existing.slice(0, -8) : item.existing;
			const issue = issuesById.get(existingId);
			if (!issue) {
				targetBySlug.set(item.slug, { kind: "foreign", id: existingId, reused: false });
				foreignTargets.push({ status: "FOREIGN", id: existingId, slug: item.slug });
				data.foreign_targets = foreignTargets;
				continue;
			}
			const details = loadDetails(issue.id);
			if (!details) return refuse("cannot preflight target " + issue.id + ": " + (detailsError ?? "br show failed"));
			if (details.status === "closed" || details.status === "tombstone") {
				// A finished bead stays in the plan; it blocks nothing as long as the plan would not change it.
				const contribution = data.mission + ":" + item.slug;
				const recorded = splitPlanLines(details.notes).some((line) => line.trim() === contribution);
				const stored = acceptanceBoxes(details.acceptance_criteria).map(criterionText);
				const missing = missingBoxTexts(acceptanceBoxes(item.acceptance).map(criterionText), stored);
				if (!recorded || missing.length)
					return refuse("target " + issue.id + " is " + details.status + " and the plan would amend it under " + contribution
						+ (recorded ? " (acceptance boxes not stored: " + missing.join(" | ") + ")" : " (contribution not recorded)")
						+ "; a terminal bead is never amended");
				targetBySlug.set(item.slug, { kind: "existing", id: issue.id, reused: false, details, terminal: true });
				data.terminal_targets!.push({ slug: item.slug, id: issue.id, status: "SATISFIED_TERMINAL" });
				continue;
			}
			if (item.parent && item.parent !== details.parent)
				return refuse("declared parent does not match existing target " + issue.id + "; historical parents are never moved");
			const contribution = data.mission + ":" + item.slug;
			if (decodedList.issues.some((candidate) => candidate.external_ref === contribution && candidate.id !== issue.id))
				return refuse("contribution " + contribution + " already belongs to another tracker issue by external_ref");
			const noteSearch = runApplyBr(["list", "--all", "--limit", "0", "--notes-contains", contribution], tracker.database, tracker.commandCwd);
			if (noteSearch.exit_code !== 0 || noteSearch.error)
				return refuse(noteSearch.error ?? (noteSearch.stderr.trim() || "cannot search contribution notes for " + contribution));
			const noteList = decodeNativeList(noteSearch.stdout);
			if (noteList.error) return refuse(noteList.error);
			for (const candidate of noteList.issues) {
				const candidateDetails = loadDetails(candidate.id);
				if (!candidateDetails) return refuse("cannot preflight contribution " + contribution + ": " + (detailsError ?? "br show failed"));
				if (candidate.id !== issue.id && splitPlanLines(candidateDetails.notes).some((line) => line.trim() === contribution))
					return refuse("contribution " + contribution + " already belongs to tracker issue " + candidate.id);
			}
			targetBySlug.set(item.slug, { kind: "existing", id: issue.id, reused: false, details });
			continue;
		}

		const token = data.mission + ":" + item.slug;
		const byExternalRef = decodedList.issues.filter((issue) => issue.external_ref === token);
		const noteSearch = runApplyBr(["list", "--all", "--limit", "0", "--notes-contains", token], tracker.database, tracker.commandCwd);
		if (noteSearch.exit_code !== 0 || noteSearch.error)
			return refuse(noteSearch.error ?? (noteSearch.stderr.trim() || "cannot search contribution notes for " + token));
		const noteList = decodeNativeList(noteSearch.stdout);
		if (noteList.error) return refuse(noteList.error);
		const byNote: NativeIssue[] = [];
		for (const candidate of noteList.issues) {
			const details = loadDetails(candidate.id);
			if (!details) return refuse("cannot preflight note match for " + token + ": " + (detailsError ?? "br show failed"));
			if (splitPlanLines(details.notes).some((line) => line.trim() === token)) byNote.push(candidate);
		}
		const matches = new Map<string, NativeIssue>();
		for (const issue of [...byExternalRef, ...byNote]) matches.set(issue.id, issue);
		if (matches.size > 1) return refuse("multiple tracker issues match " + token + " by external_ref or contribution note");
		const matched = matches.values().next().value as NativeIssue | undefined;
		if (!matched) {
			targetBySlug.set(item.slug, { kind: "new", id: null, reused: false });
			continue;
		}
		if (matched.issue_type !== item.type) return refuse("reused target " + matched.id + " has type " + matched.issue_type + ", expected " + item.type);
		const details = loadDetails(matched.id);
		if (!details) return refuse("cannot preflight reused target " + matched.id + ": " + (detailsError ?? "br show failed"));
		if (details.status === "closed" || details.status === "tombstone") {
			// A reused target is never amended, so a finished one is simply satisfied.
			targetBySlug.set(item.slug, { kind: "existing", id: matched.id, reused: true, details, terminal: true });
			data.terminal_targets!.push({ slug: item.slug, id: matched.id, status: "SATISFIED_TERMINAL" });
			continue;
		}
		targetBySlug.set(item.slug, { kind: "existing", id: matched.id, reused: true, details });
		data.reused_items.push({
			slug: item.slug, title: item.title, id: matched.id, line: item.line,
			external_ref: matched.external_ref ?? token,
		});
	}
	data.foreign_targets = foreignTargets;
	const needsMissionEpic = items.some((item) => item.existing === "(new)" && !item.parent);
	const newItems = items.filter((item) => targetBySlug.get(item.slug)?.kind === "new");
	for (const item of items) {
		if (item.existing !== "(new)" || !item.parent) continue;
		if (!issuesById.has(item.parent)) return refuse("declared parent " + item.parent + " is not in the selected tracker");
		const parentDetails = loadDetails(item.parent);
		if (!parentDetails) return refuse("cannot preflight declared parent " + item.parent + ": " + detailsError);
		if (parentDetails.status === "closed" || parentDetails.status === "tombstone")
			return refuse("declared parent " + item.parent + " is terminal");
		if (targetBySlug.get(item.slug)?.kind !== "new") continue;
		if (parentDetails.status === "blocked") return refuse("declared parent " + item.parent + " is blocked");
		const parentDependencies = runApplyBr(["dep", "list", item.parent], tracker.database, tracker.commandCwd);
		if (parentDependencies.exit_code !== 0 || parentDependencies.error)
			return refuse(parentDependencies.error ?? (parentDependencies.stderr.trim() || "cannot preflight declared parent dependencies"));
		const decodedParentDependencies = decodeNativeDependencies(parentDependencies.stdout, item.parent);
		if (decodedParentDependencies.error) return refuse(decodedParentDependencies.error);
		const blocker = decodedParentDependencies.dependencies.find((edge) => edge.type === "blocks" && edge.status !== "closed" && edge.status !== "tombstone");
		if (blocker) return refuse("declared parent " + item.parent + " is blocked by " + blocker.depends_on_id);
	}

	const epicMatches = needsMissionEpic ? decodedList.issues.filter((issue) => issue.external_ref === data.mission) : [];
	if (epicMatches.length > 1) return refuse("multiple tracker issues use external_ref " + data.mission);
	if (epicMatches.length === 1 && epicMatches[0]!.issue_type !== "epic")
		return refuse("external_ref " + data.mission + " is already used by a non-epic issue");
	let parentId = epicMatches[0]?.id ?? null;
	if (parentId) {
		const parentDetails = loadDetails(parentId);
		if (!parentDetails) return refuse("cannot preflight mission epic " + parentId + ": " + (detailsError ?? "br show failed"));
		if (parentDetails.status === "closed" || parentDetails.status === "tombstone")
			return refuse("mission epic " + parentId + " is terminal");
	}
	for (const item of items) {
		const target = targetBySlug.get(item.slug)!;
		const expectedParent = item.parent ?? parentId;
		if (target.reused && target.details && (!expectedParent || target.details.parent !== expectedParent))
			return refuse("reused target " + target.id + " is not beneath the selected parent");
	}
	if (parentId) data.parent_epic_id = parentId;

	const graphNode = (slug: string): string | null => {
		const target = targetBySlug.get(slug);
		if (!target || target.kind === "foreign") return null;
		return target.kind === "existing" ? target.id : "__new__" + slug;
	};
	const graphAdjacency = new Map<string, string[]>();
	const existingBlockEdges = new Set<string>();
	const graphQueue = [...new Set(items.map((item) => {
		const target = targetBySlug.get(item.slug);
		return target?.kind === "existing" ? target.id : null;
	}).filter((id): id is string => id !== null))];
	for (let index = 0; index < graphQueue.length; index++) {
		const id = graphQueue[index]!;
		if (graphAdjacency.has(id)) continue;
		const result = runApplyBr(["dep", "list", id], tracker.database, tracker.commandCwd);
		if (result.exit_code !== 0 || result.error)
			return refuse(result.error ?? (result.stderr.trim() || "cannot preflight dependencies for " + id));
		const decoded = decodeNativeDependencies(result.stdout, id);
		if (decoded.error) return refuse(decoded.error);
		const dependencies = decoded.dependencies.filter((edge) => edge.type === "blocks");
		graphAdjacency.set(id, dependencies.map((edge) => edge.depends_on_id));
		for (const edge of dependencies) {
			existingBlockEdges.add(edge.issue_id + "\u0000" + edge.depends_on_id);
			if (issuesById.has(edge.depends_on_id) && !graphAdjacency.has(edge.depends_on_id)) graphQueue.push(edge.depends_on_id);
		}
	}
	const plannedDependencies: ApplyDependency[] = [];
	for (const item of items) {
		for (const targetSlug of item.dependsOn) {
			if (!candidateSlugs.has(targetSlug)) continue;
			const source = targetBySlug.get(item.slug);
			const target = targetBySlug.get(targetSlug);
			if (!source || !target) return refuse("dependency target " + targetSlug + " has no preflight resolution");
			const foreign = source.kind === "foreign" || target.kind === "foreign";
			plannedDependencies.push({ item, targetSlug, foreign });
			if (foreign) continue;
			const sourceNode = graphNode(item.slug)!;
			const targetNode = graphNode(targetSlug)!;
			const edges = graphAdjacency.get(sourceNode) ?? [];
			if (!edges.includes(targetNode)) edges.push(targetNode);
			graphAdjacency.set(sourceNode, edges);
			if (!graphAdjacency.has(targetNode)) graphAdjacency.set(targetNode, []);
		}
	}
	const placeholders = new Map(items.filter((item) => targetBySlug.get(item.slug)?.kind === "new")
		.map((item) => ["__new__" + item.slug, "new:" + item.slug]));
	const mergedCycles = mergedGraphCycles(graphAdjacency).map((cycle) => cycle.map((id) => placeholders.get(id) ?? id));
	if (mergedCycles.length) {
		data.merged_dependency_cycles = mergedCycles;
		return refuse("planned native dependency edges would create a cycle in the merged tracker graph");
	}

	// Reused (new) identities never amend acceptance, including terminal targets.
	// Compare logical criteria in both directions, preserving checkbox progress.
	for (const item of items) {
		const target = targetBySlug.get(item.slug);
		if (!target?.reused || !target.details) continue;
		const planned = acceptanceBoxes(item.acceptance).map(criterionText);
		const stored = acceptanceBoxes(target.details.acceptance_criteria).map(criterionText);
		if (missingBoxTexts(planned, stored).length || missingBoxTexts(stored, planned).length)
			return refuse("REUSED_CONTENT_MISMATCH: target " + target.id + " under " + data.mission + ":" + item.slug
				+ " has different acceptance; use an explicit existing target and --amend-acceptance to append changed criteria");
	}
	const plannedAmendments: { details: NativeIssueDetails; amended: AmendedTarget }[] = [];
	const amendmentGroups = new Map<string, { details: NativeIssueDetails; items: PlanItem[] }>();
	for (const item of items) {
		if (item.existing === "(new)") continue;
		const target = targetBySlug.get(item.slug);
		if (!target || target.kind !== "existing" || !target.id || !target.details || target.terminal) continue;
		const group = amendmentGroups.get(target.id) ?? { details: target.details, items: [] };
		group.items.push(item);
		amendmentGroups.set(target.id, group);
	}
	for (const [id, group] of amendmentGroups) {
		const noteLines = splitPlanLines(group.details.notes).map((line) => line.trim());
		const acceptanceAdded: string[] = [];
		const contributionsAdded: string[] = [];
		const storedTexts = acceptanceBoxes(group.details.acceptance_criteria).map(criterionText);
		const pendingTexts = [...storedTexts];
		let staleSlug: string | null = null;
		let staleMissing: string[] = [];
		let amendedChanged = false;
		for (const item of group.items) {
			const token = data.mission + ":" + item.slug;
			if (!noteLines.includes(token)) {
				const missing = missingBoxTexts(acceptanceBoxes(item.acceptance).map(criterionText), pendingTexts);
				acceptanceAdded.push(...missing);
				pendingTexts.push(...missing);
				contributionsAdded.push(token);
				continue;
			}
			const itemBoxes = acceptanceBoxes(item.acceptance);
			const itemCriteria = itemBoxes.map(criterionText);
			const missing = missingBoxTexts(itemCriteria, pendingTexts);
			if (!missing.length) continue;
			if (!amendAcceptance) {
				staleSlug = item.slug;
				staleMissing = missing;
				break;
			}
			for (const text of missing) {
				acceptanceAdded.push(text);
				pendingTexts.push(text);
			}
			amendedChanged = true;
		}
		if (staleSlug !== null) {
			data.amended_targets.push({
				id, slugs: group.items.map((item) => item.slug), acceptance_added: [], contributions_added: [],
				status: "STALE_ACCEPTANCE", missing_acceptance: staleMissing, stored_acceptance: storedTexts,
			});
			return refuse("target " + id + " has STALE_ACCEPTANCE under contribution " + data.mission + ":" + staleSlug + ": the plan changed acceptance boxes that are not stored; re-run with --amend-acceptance to append them under the native revision gate");
		}
		const itemCriteria = new Set(group.items.flatMap((item) => acceptanceBoxes(item.acceptance).map((box) => normalizeBoxText(criterionText(box)))));
		const superseded = storedTexts.filter((text) => !itemCriteria.has(normalizeBoxText(text)));
		const amended: AmendedTarget = {
			id, slugs: group.items.map((item) => item.slug), acceptance_added: acceptanceAdded,
			contributions_added: contributionsAdded, status: acceptanceAdded.length || contributionsAdded.length ? "AMENDED" : "UNCHANGED",
			...(amendedChanged && superseded.length ? { superseded_acceptance: superseded } : {}),
		};
		if (!acceptanceAdded.length && !contributionsAdded.length) {
			data.amended_targets.push(amended);
			continue;
		}
		plannedAmendments.push({ details: group.details, amended });
	}

	// All plan validation is complete. Only the apply phase below may write.

	const writeFailure = (
		step: string,
		result: CapturedCommand,
		fallback: string,
		reconcile?: () => ApplyReconciliation,
	): PresentationResult => {
		data.overall = "FINDINGS";
		const failure: ApplyFailure = {
			step, message: result.error ?? (result.stderr.trim() || result.stdout.trim() || fallback),
			exit_code: result.exit_code, stdout: result.stdout, stderr: result.stderr,
		};
		if (!reconcile) failure.reconciliation_error = "no operation-specific readback is available";
		else {
			const readback = reconcile();
			if (readback.error) failure.reconciliation_error = readback.error;
			else for (const write of readback.writes) {
				data.writes_landed!.push(write);
				if (write.kind === "EPIC_CREATED") {
					parentCreated = true;
					parentId = write.id;
					data.parent_epic_id = write.id;
				} else if (write.kind === "ITEM_CREATED" && write.slug) {
					const item = items.find((candidate) => candidate.slug === write.slug);
					if (item && !data.created_items.some((created) => created.id === write.id)) {
						targetBySlug.set(item.slug, { kind: "existing", id: write.id, reused: false });
						data.created_items.push({ slug: item.slug, title: item.title, id: write.id, line: item.line, external_ref: write.external_ref ?? data.mission + ":" + item.slug });
					}
				} else if (write.kind === "AMENDED") {
					data.amended_targets!.push({
						id: write.id, slugs: write.slugs ?? [], acceptance_added: write.acceptance_added ?? [],
						contributions_added: write.contributions_added ?? [], status: "AMENDED",
					});
				} else if (write.kind === "DEPENDENCY_ADDED" && write.slug && write.target) {
					const target = targetBySlug.get(write.target);
					if (target?.id) data.dependency_edges.push({
						slug: write.slug, target: write.target, status: "ADDED", issue_id: write.id, depends_on_id: target.id,
					});
				}
			}
		}
		data.apply_failure = failure;
		data.beads_created = data.created_items.length;
		data.total_beads_created = data.created_items.length + (parentCreated ? 1 : 0);
		return finish(data, 1);
	};
	const reconcileCreated = (externalRef: string, item?: PlanItem): (() => ApplyReconciliation) => () => {
		const result = runApplyBr(["list", "--all", "--limit", "0"], tracker.database, tracker.commandCwd);
		if (result.exit_code !== 0 || result.error)
			return { writes: [], error: result.error ?? (result.stderr.trim() || "br list reconciliation failed") };
		const decoded = decodeNativeList(result.stdout);
		if (decoded.error) return { writes: [], error: decoded.error };
		const matches = decoded.issues.filter((issue) => issue.external_ref === externalRef);
		if (matches.length > 1) return { writes: [], error: "multiple issues now match external_ref " + externalRef };
		const issue = matches[0];
		if (!issue) return { writes: [], error: null };
		return {
			writes: [item
				? { kind: "ITEM_CREATED", id: issue.id, slug: item.slug, external_ref: externalRef }
				: { kind: "EPIC_CREATED", id: issue.id, external_ref: externalRef }],
			error: null,
		};
	};

	let parentCreated = false;
	if (newItems.some((item) => !item.parent) && !parentId) {
		const result = runApplyBr(["create", "--title", data.mission + " applied plan", "--type", "epic", "--priority", "0",
			"--labels", "plan:" + data.mission + ",mission:" + data.mission, "--external-ref", data.mission, "--description-file", "-",
			"--acceptance-criteria", "- [ ] [a] [build] Every local item without an explicit parent belongs to this epic.\n- [ ] [a] [build] Planted negative: an unrelated or foreign tracker item is never reparented by this plan."],
		tracker.database, tracker.commandCwd,
		"WHAT: (a) Own the locally applied plan items that have no explicit parent.\nWHY: Parentage must be explicit without moving unrelated or foreign work.\n\n## Success Criteria\nEvery eligible local item has this parent; foreign targets remain untouched.");
		const id = createdId(result.stdout);
		if (result.exit_code !== 0 || result.error || !id)
			return writeFailure("create-mission-epic", result, "br create did not return a parent epic id", reconcileCreated(data.mission));
		parentId = id;
		parentCreated = true;
		data.parent_epic_id = id;
		data.writes_landed.push({ kind: "EPIC_CREATED", id, external_ref: data.mission });
	}
	for (const item of newItems) {
		const selectedParent = item.parent ?? parentId;
		if (!selectedParent) return refuse("new plan items have no selected parent");
		const request = createArgs(item, selectedParent, data.plan_path, candidateSlugs, data.mission);
		const result = runApplyBr(request.args, tracker.database, tracker.commandCwd, request.input);
		const id = createdId(result.stdout);
		if (result.exit_code !== 0 || result.error || !id)
			return writeFailure("create-" + item.slug, result, "br create did not return an issue id", reconcileCreated(data.mission + ":" + item.slug, item));
		targetBySlug.set(item.slug, { kind: "existing", id, reused: false });
		const created = { slug: item.slug, title: item.title, id, line: item.line, external_ref: data.mission + ":" + item.slug };
		data.created_items.push(created);
		data.writes_landed.push({ kind: "ITEM_CREATED", id, slug: item.slug, external_ref: created.external_ref });
	}

	for (const { details, amended } of plannedAmendments) {
		const { id, acceptance_added: acceptanceAdded, contributions_added: contributionsAdded } = amended;
		const args = ["update", id, "--if-unchanged", details.updated_at];
		for (const criterion of acceptanceAdded) args.push("--add-acceptance", criterion);
		for (const token of contributionsAdded) args.push("--append-notes", token);
		const result = runApplyBr(args, tracker.database, tracker.commandCwd);
		if (result.exit_code !== 0 || result.error)
			return writeFailure("amend-" + id, result, "br update failed", () => {
				const check = runApplyBr(["show", id], tracker.database, tracker.commandCwd);
				if (check.exit_code !== 0 || check.error)
					return { writes: [], error: check.error ?? (check.stderr.trim() || "br show reconciliation failed") };
				const after = decodeNativeShow(check.stdout, id);
				if (after.error || !after.issue) return { writes: [], error: after.error ?? "br show reconciliation returned no issue" };
				const beforeTexts = acceptanceBoxes(details.acceptance_criteria).map(criterionText);
				const afterTexts = acceptanceBoxes(after.issue.acceptance_criteria).map(criterionText);
				const counts = new Map<string, number>();
				for (const text of afterTexts) counts.set(text, (counts.get(text) ?? 0) + 1);
				for (const text of beforeTexts) counts.set(text, (counts.get(text) ?? 0) - 1);
				const observedAcceptance: string[] = [];
				for (const text of acceptanceAdded) {
					const count = counts.get(text) ?? 0;
					if (count > 0) {
						observedAcceptance.push(text);
						counts.set(text, count - 1);
					}
				}
				const beforeNotes = splitPlanLines(details.notes).map((line) => line.trim());
				const afterNotes = splitPlanLines(after.issue.notes).map((line) => line.trim());
				const observedContributions = contributionsAdded.filter((token) => !beforeNotes.includes(token) && afterNotes.includes(token));
				if (!observedAcceptance.length && !observedContributions.length) return { writes: [], error: null };
				return {
					writes: [{
						kind: "AMENDED", id, slugs: amended.slugs,
						acceptance_added: observedAcceptance, contributions_added: observedContributions,
					}],
					error: null,
				};
			});
		data.amended_targets.push(amended);
		data.writes_landed.push({ kind: "AMENDED", id, slugs: amended.slugs, acceptance_added: acceptanceAdded, contributions_added: contributionsAdded });
	}

	for (const dependency of plannedDependencies) {
		const source = targetBySlug.get(dependency.item.slug)!;
		const target = targetBySlug.get(dependency.targetSlug)!;
		if (dependency.foreign) {
			data.dependency_edges.push({
				slug: dependency.item.slug, target: dependency.targetSlug, status: "SKIPPED_FOREIGN",
				issue_id: source.id ?? "", depends_on_id: target.id ?? "",
			});
			continue;
		}
		const sourceId = source.id!;
		const targetId = target.id!;
		const edgeKey = sourceId + "\u0000" + targetId;
		if (existingBlockEdges.has(edgeKey)) {
			data.dependency_edges.push({ slug: dependency.item.slug, target: dependency.targetSlug, status: "ALREADY_PRESENT", issue_id: sourceId, depends_on_id: targetId });
			continue;
		}
		if (source.terminal) {
			// Adding a dependency writes to its source; a terminal source is never written.
			data.dependency_edges.push({ slug: dependency.item.slug, target: dependency.targetSlug, status: "SKIPPED_TERMINAL", issue_id: sourceId, depends_on_id: targetId });
			continue;
		}
		const result = runApplyBr(["dep", "add", sourceId, targetId], tracker.database, tracker.commandCwd);
		if (result.exit_code !== 0 || result.error)
			return writeFailure("dependency-" + dependency.item.slug + "-" + dependency.targetSlug, result, "br dep add failed", () => {
				const check = runApplyBr(["dep", "list", sourceId], tracker.database, tracker.commandCwd);
				if (check.exit_code !== 0 || check.error)
					return { writes: [], error: check.error ?? (check.stderr.trim() || "br dep list reconciliation failed") };
				const decoded = decodeNativeDependencies(check.stdout, sourceId);
				if (decoded.error) return { writes: [], error: decoded.error };
				const landed = decoded.dependencies.some((edge) => edge.type === "blocks" && edge.depends_on_id === targetId);
				return {
					writes: landed ? [{ kind: "DEPENDENCY_ADDED", id: sourceId, slug: dependency.item.slug, target: dependency.targetSlug }] : [],
					error: null,
				};
			});
		existingBlockEdges.add(edgeKey);
		data.dependency_edges.push({ slug: dependency.item.slug, target: dependency.targetSlug, status: "ADDED", issue_id: sourceId, depends_on_id: targetId });
		data.writes_landed.push({ kind: "DEPENDENCY_ADDED", id: sourceId, slug: dependency.item.slug, target: dependency.targetSlug });
	}

	const finalList = runApplyBr(["list", "--all", "--limit", "0"], tracker.database, tracker.commandCwd);
	data.br_list_exit_code = finalList.exit_code;
	if (finalList.exit_code !== 0 || finalList.error)
		return writeFailure("final-readback", finalList, "br list readback failed");
	const finalDecoded = decodeNativeList(finalList.stdout);
	if (finalDecoded.error) {
		data.br_list_error = finalDecoded.error;
		data.overall = "FINDINGS";
		data.apply_failure = {
			step: "final-readback", message: finalDecoded.error, exit_code: finalList.exit_code,
			stdout: finalList.stdout, stderr: finalList.stderr,
		};
		data.beads_created = data.created_items.length;
		data.total_beads_created = data.created_items.length + (parentCreated ? 1 : 0);
		return finish(data, 1);
	}
	const scoreBeads: PlanningBead[] = finalDecoded.issues.map((issue) => ({
		...issue, dependencies: Array.from({ length: issue.dependency_count }, () => ({})),
	}));
	const score = scorePlanningSnapshot({
		repoPath: cwd, trackerPath: tracker.trackerRoot, mission: data.mission, planPath: null,
		planExists: null, repoCommits: null, trackerCommits: null, beads: scoreBeads, ci: {}, nowEpochSeconds: null,
	}, { targets: {}, weights: {} });
	const scoreMetrics = metricValue(score);
	const missionRows = finalDecoded.issues.filter((issue) => issue.issue_type !== "epic" && issue.labels.includes("mission:" + data.mission));
	data.planning_score_bead_metrics = {
		median_description_chars: median(missionRows.map((issue) => issue.description.length)),
		planning_score_median_chars: scoreMetrics.median_chars, acceptance_share: scoreMetrics.acceptance_share,
		deps_per_bead: scoreMetrics.deps_per_bead, mission_beads: scoreMetrics.mission_beads,
	};
	data.beads_created = data.created_items.length;
	data.total_beads_created = data.created_items.length + (parentCreated ? 1 : 0);
	data.overall = "CLEAN";
	return finish(data, 0);
}

export type PlanningConvertOptions = { planPath: string; mission: string; cwd?: string } & (
	| { apply: true; trackerRoot: string; actor: string; amendAcceptance?: boolean; dbDir?: never }
	| { apply?: false; dbDir: string; actor?: never; amendAcceptance?: never; trackerRoot?: never }
);
export function runPlanningConvert(options: PlanningConvertOptions): PresentationResult {
	const cwd = resolve(options.cwd ?? process.cwd());
	const planPath = resolve(cwd, options.planPath);
	const mission = options.mission.trim();
	const requestedDb = options.apply ? options.trackerRoot : options.dbDir;
	const initial = baseReport(planPath, mission, requestedDb);
	initial.apply = options.apply === true;
	if (options.apply) initial.tracker_root = options.trackerRoot;
	const refuse = (code: string, message: string): PresentationResult => {
		initial.overall = "REFUSED";
		initial.item_findings = [{ code, message }];
		return finish(initial, 1);
	};
	if (!isSlug(mission)) return refuse("INVALID_MISSION", "--mission must be a lowercase slug");
	if (options.apply && (typeof options.actor !== "string" || !options.actor.trim() || options.actor !== options.actor.trim()
		|| Array.from(options.actor).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)))
		return refuse("INVALID_ACTOR", "--apply requires an explicit non-empty --actor without surrounding whitespace or control characters");
	if (options.apply) initial.actor = options.actor;
	let source: string;
	try {
		source = readConversionPlan(planPath);
	} catch (error) {
		return refuse("PLAN_READ_FAILED", error instanceof Error ? error.message : String(error));
	}
	const unknownFindings = checkPlanUnknowns(source);
	if (unknownFindings.length)
		return finish({ ...initial, overall: "REFUSED", item_findings: unknownFindings }, 1);
	const parsed = parsePlan(source); const citationReport = checkPlanCitations(source, { root: cwd }); const mustReport = checkPlanMustEnforcers(source);
	const items = parsed.items;
	const findings = itemFindings(items, mission);
	const coverage = coverageFindings(items);
	const graph = planCycles(items);
	Object.assign(initial, {
		candidate_blocks: parsed.candidateBlocks,
		items_parsed: items.length,
		unparseable_blocks: parsed.unparseable,
		item_findings: findings,
		uncovered_what_letters: coverage,
		dependency_cycles: graph.cycles,
		beads_over_one_product_file: productFileWidthReport(source), claim_citations: citationReport, planning_skills: readSkillsBesidePlan(planPath).findings, plan_must_enforcers: mustReport,
	});
	if (!items.length && !parsed.unparseable.length)
		return refuse("NO_PLAN_ITEMS", "no executable plan items found: executable items must sit inside a fenced ```text block");
	if (options.apply) return runPlanningConvertApply(initial, items, parsed.candidateSlugs, cwd, options.trackerRoot, options.actor, options.amendAcceptance === true);
	initial.planning_stations = checkPlanningStations(source, items, cwd, parsed.reviewLines.length > 0);
	if (initial.planning_stations.status === "FAIL") return finish(initial, 1);
	const database = safeDbDirectory(requestedDb, cwd);
	if ("error" in database) {
		initial.overall = "REFUSED";
		initial.db_refusal = database.error;
		return finish(initial, 1);
	}
	const resolvedBr = resolveRealBr(process.env.PATH);
	if (!resolvedBr.ok) {
		initial.overall = "REFUSED";
		initial.db_refusal = `A native br executable is required for the isolated dry-run database (${resolvedBr.reason})`;
		return finish(initial, 1);
	}
	const nativeBr = resolvedBr.path;
	// This closure is created only after isolated DB admission; apply retains PATH br.
	const runBr = (args: string[], db: string, commandCwd: string, input?: string): CapturedCommand => {
		const descriptionPath = join(database.directory, "conversion-description.txt");
		const nativeArgs = [...args];
		let descriptionCreated = false;
		try {
			if (input !== undefined) {
				const descriptionIndex = nativeArgs.indexOf("--description-file");
				if (descriptionIndex < 0 || nativeArgs[descriptionIndex + 1] !== "-")
					throw new Error("Dry-run description input requires --description-file -");
				writeFileSync(descriptionPath, input, { flag: "wx", mode: 0o600 });
				nativeArgs[descriptionIndex + 1] = descriptionPath;
				descriptionCreated = true;
			}
			const result = runSync([nativeBr, ...nativeArgs, "--db", db, "--actor", "planning-convert-dry-run", ...NATIVE_ARGS, "--json"], {
				cwd: commandCwd, deadline_s: BR_TIMEOUT_MS / 1000, max_output_bytes: BR_MAX_BUFFER,
				env: { ...process.env, RUST_LOG: "warn" },
			});
			return { exit_code: result.rc, stdout: Buffer.from(result.stdout).toString(), stderr: Buffer.from(result.stderr).toString(),
				error: result.timed_out ? "br dry-run command timed out" : result.truncated ? "br dry-run command exceeded output limit" : null };
		} catch (error) {
			return { exit_code: null, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) };
		} finally {
			if (descriptionCreated) {
				try { unlinkSync(descriptionPath); } catch { /* absent when creation failed */ }
			}
		}
	};
	initial.db_dir = database.directory;
	initial.database_path = database.database;
	const itemsToCreate = items;
	let parentId: string | null = null;
	const created: CreatedItem[] = [];
	const createFailures: CreateFailure[] = [];
	const initialization = itemsToCreate.length
		? runBr(["init", "--prefix", mission], database.database, database.directory)
		: null;
	const initializationError = initialization && (initialization.exit_code !== 0 || initialization.error !== null)
		? initialization.error ?? (initialization.stderr.trim() || "br init exited with status " + initialization.exit_code)
		: null;
	if (initialization && initializationError !== null)
		createFailures.push({ slug: mission + "-database-init", line: null, exit_code: initialization.exit_code,
			stdout: initialization.stdout, stderr: initialization.stderr, error: initializationError });
	if (itemsToCreate.length && initializationError === null) {
		const parentDescription = "WHAT: (a) Own the isolated projection of this plan without changing the live tracker.\nWHY: Native conversion must be safely gradeable before publication.\n\n## Success Criteria\nAll parsed items belong to this isolated epic; live parent IDs remain source metadata.";
		const parent = runBr(["create", "--title", mission + " isolated plan conversion", "--type", "epic", "--priority", "0",
			"--labels", "plan:" + mission + ",mission:" + mission, "--external-ref", mission, "--description-file", "-", "--acceptance-criteria",
			"- [ ] [a] [build] Every parsed item is parented under this isolated epic.\n- [ ] [a] [build] Planted negative: conversion that changes the real tracker fails isolation; its unchanged live-tracker control passes."],
		database.database, database.directory, parentDescription);
		const parentIssueId = createdId(parent.stdout);
		if (parent.exit_code === 0 && parentIssueId) parentId = parentIssueId;
		else createFailures.push({ slug: mission + "-parent-epic", line: null, exit_code: parent.exit_code, stdout: parent.stdout, stderr: parent.stderr, error: parent.error ?? (parent.exit_code === 0 ? "br create did not return a parent issue id" : "br create exited with status " + parent.exit_code) });
	}
	if (parentId) {
		for (const item of itemsToCreate) {
			const request = createArgs(item, parentId, planPath, parsed.candidateSlugs, mission);
			const result = runBr(request.args, database.database, database.directory, request.input);
			const id = createdId(result.stdout);
			if (result.exit_code === 0 && id) created.push({ slug: item.slug, title: item.title, id, line: item.line, external_ref: mission + ":" + item.slug });
			else createFailures.push({ slug: item.slug, line: item.line, exit_code: result.exit_code, stdout: result.stdout, stderr: result.stderr, error: result.error ?? (result.exit_code === 0 ? "br create did not return an issue id" : "br create exited with status " + result.exit_code) });
		}
	}
	const createdBySlug = new Map(created.map((item) => [item.slug, item]));
	const itemBySlug = new Map(items.map((item) => [item.slug, item]));
	const dependencyEdges: DependencyEdge[] = [];
	const dependencyFailures: DependencyFailure[] = [];
	if (parentId) for (const item of items) {
		const sourceIssue = createdBySlug.get(item.slug);
		if (!sourceIssue) continue;
		for (const targetSlug of item.dependsOn) {
			if (!parsed.candidateSlugs.has(targetSlug)) continue;
			const targetItem = itemBySlug.get(targetSlug);
			const targetIssue = createdBySlug.get(targetSlug);
			if (!targetItem || !targetIssue) {
				dependencyFailures.push({ slug: item.slug, target: targetSlug, message: "plan dependency target was not created" });
				continue;
			}
			const edgeKey = item.slug + "\u0000" + targetSlug;
			if (graph.cycleEdges.has(edgeKey)) {
				dependencyEdges.push({ slug: item.slug, target: targetSlug, status: "SKIPPED_CYCLE", issue_id: sourceIssue.id, depends_on_id: targetIssue.id });
				continue;
			}
			const result = runBr(["dep", "add", sourceIssue.id, targetIssue.id], database.database, database.directory);
			if (result.exit_code === 0) dependencyEdges.push({ slug: item.slug, target: targetSlug, status: "ADDED", issue_id: sourceIssue.id, depends_on_id: targetIssue.id });
			else dependencyFailures.push({ slug: item.slug, target: targetSlug, message: result.error ?? result.stderr ?? result.stdout ?? "br dep add failed", exit_code: result.exit_code });
		}
	}
	const lint = created.length || parentId ? runBr(["lint"], database.database, database.directory) : null;
	const cycleCheck = created.length || parentId ? runBr(["dep", "cycles"], database.database, database.directory) : null;
	const listed = created.length || parentId ? runBr(["list"], database.database, database.directory) : null;
	const lintCounts = lint ? nativeCount(lint.stdout, "br lint", ["results"], ["issues", "total"]) : { count: null, error: "not run because no bead was created" };
	const cycleCounts = cycleCheck ? nativeCount(cycleCheck.stdout, "br dep cycles", ["cycles"], ["count"]) : { count: null, error: "not run because no bead was created" };
	const lintClean = lint ? lint.exit_code === 0 && !lint.error && lintCounts.error === null && lintCounts.count === 0 : null;
	const cycleClean = cycleCheck ? cycleCheck.exit_code === 0 && !cycleCheck.error && cycleCounts.error === null && cycleCounts.count === 0 : null;
	const nativeList = listed ? decodeNativeList(listed.stdout) : { issues: [], error: "not run because no bead was created" };
	const scoreBeads: PlanningBead[] = nativeList.issues.map((issue) => ({
		...issue,
		dependencies: Array.from({ length: issue.dependency_count }, () => ({})),
	}));
	const scoreSnapshot: PlanningScoreSnapshot = {
		repoPath: cwd, trackerPath: database.directory, mission, planPath: null, planExists: null,
		repoCommits: null, trackerCommits: null, beads: scoreBeads, ci: {}, nowEpochSeconds: null,
	};
	const score = scorePlanningSnapshot(scoreSnapshot, { targets: {}, weights: {} });
	const scoreMetrics = metricValue(score);
	const missionRows = nativeList.issues.filter((issue) => issue.issue_type !== "epic" && issue.labels.includes("mission:" + mission));
	const medianDescriptionChars = median(missionRows.map((issue) => issue.description.length));
	const metrics = {
		median_description_chars: medianDescriptionChars,
		planning_score_median_chars: scoreMetrics.median_chars,
		acceptance_share: scoreMetrics.acceptance_share,
		deps_per_bead: scoreMetrics.deps_per_bead,
		mission_beads: scoreMetrics.mission_beads,
	};
	Object.assign(initial, {
		parent_epic_id: parentId,
		created_items: created,
		create_failures: createFailures,
		beads_created: created.length,
		total_beads_created: created.length + (parentId ? 1 : 0),
		dependency_edges: dependencyEdges,
		dependency_failures: dependencyFailures,
		br_lint_exit_code: lint?.exit_code ?? null,
		br_lint_finding_count: lintCounts.count,
		br_lint_clean: lintClean,
		br_lint_parse_error: lintCounts.error,
		br_lint_stdout: lint?.stdout ?? "",
		br_lint_stderr: lint?.stderr ?? "",
		br_lint_error: lint?.error ?? null,
		br_cycle_exit_code: cycleCheck?.exit_code ?? null,
		br_cycle_count: cycleCounts.count,
		br_cycle_clean: cycleClean,
		br_cycle_parse_error: cycleCounts.error,
		br_cycle_stdout: cycleCheck?.stdout ?? "",
		br_cycle_stderr: cycleCheck?.stderr ?? "",
		br_cycle_error: cycleCheck?.error ?? null,
		br_list_exit_code: listed?.exit_code ?? null,
		br_list_error: listed?.error ?? nativeList.error,
		planning_score_bead_metrics: metrics,
	});
	const clean = parsed.unparseable.length === 0 && findings.length === 0 && coverage.length === 0 && graph.cycles.length === 0 &&
		createFailures.length === 0 && created.length === items.length && dependencyFailures.length === 0 &&
		lintClean === true && cycleClean === true && listed?.exit_code === 0 && !listed.error && nativeList.error === null && citationReport.findings.length === 0 && mustReport.findings.length === 0;
	initial.overall = clean ? "CLEAN" : "FINDINGS";
	return finish(initial, clean ? 0 : 1);
}

function admissionFinding(item: PlanItem, code: string, message: string, target?: string): AdmissionDiagnostic {
	return { code, slug: item.slug, line: item.line, message, ...(target === undefined ? {} : { target }) };
}

function parseDeliveryDeclaration(value: unknown): DeliveryDeclaration | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	if (record.kind === "independent" && Object.keys(record).length === 1) return { kind: "independent" };
	const { integration, release, optional } = record;
	if (record.kind !== "release" || Object.keys(record).length !== 4
		|| typeof integration !== "string" || !isSlug(integration) || typeof release !== "string" || !isSlug(release) || integration === release
		|| !Array.isArray(optional) || !optional.every((slug): slug is string => typeof slug === "string" && isSlug(slug))
		|| new Set(optional).size !== optional.length || optional.includes(integration) || optional.includes(release)) return null;
	return { kind: "release", integration, release, optional };
}

/**
 * DS-2 / DEF-2: normalized base identity of a seat name. `RoseSquirrel-w1`,
 * `RoseSquirrel-builder-ompkit-54pd` and Board actor ids
 * `local:user:josh+peachleopard-builder-ompkit-54pd` all resolve to their base
 * seat, so an aliased seat cannot review its own plan or admit its own review
 * under a pod, pane, lab or wave suffix.
 */
export function seatIdentityBase(raw: string): string {
	let name = raw.trim();
	if (name === "") return "";
	if (name.includes("+")) name = name.slice(name.lastIndexOf("+") + 1);
	let previous: string;
	do {
		previous = name;
		name = name.replace(/-(?:w\d+|builder(?:[-_][A-Za-z0-9._-]+)?|reviewer(?:[-_][A-Za-z0-9._-]+)?|verifier(?:[-_][A-Za-z0-9._-]+)?|pane\d*|pane[-_][A-Za-z0-9._-]+|lab\d*|lab[-_][A-Za-z0-9._-]+|wave\d+|wave[-_][A-Za-z0-9._-]+)$/i, "");
	} while (name !== previous && name !== "");
	return (name === "" ? raw.trim() : name).toLowerCase();
}

/** Whether two seat strings name the same base seat after alias normalization. */
export function sameSeatIdentity(left: string, right: string): boolean {
	const base = seatIdentityBase(left);
	return base !== "" && base === seatIdentityBase(right);
}

function parseAdmissionReview(lines: string[]): { evidence: string; delivery: DeliveryDeclaration; reviewer: string; author: string | null } | AdmissionDiagnostic {
	const invalid = { code: "REVIEW_INVALID", message: "Provide one Planning-Review record with reviewer, evidence, elapsed_minutes, budget_minutes, open_objections, marginal_value and delivery" };
	if (lines.length !== 1) return invalid;
	let value: unknown;
	try { value = JSON.parse(lines[0]!); } catch { return invalid; }
	if (typeof value !== "object" || value === null || Array.isArray(value)) return invalid;
	const { reviewer, evidence, elapsed_minutes: elapsed, budget_minutes: budget, open_objections: objections, marginal_value: marginal, author } = value as Record<string, unknown>;
	if (typeof reviewer !== "string" || !reviewer.trim() || typeof evidence !== "string" || !evidence.trim()
		|| typeof marginal !== "string" || !marginal.trim()
		|| typeof elapsed !== "number" || !Number.isFinite(elapsed) || elapsed < 0
		|| typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0
		|| !Array.isArray(objections) || objections.some(objection => typeof objection !== "string" || !objection.trim())) return invalid;
	// DS-2: author is optional (the recorded plan author; a review by that name is self-review).
	if (author !== undefined && (typeof author !== "string" || !author.trim())) return invalid;
	if (elapsed > budget || (elapsed === budget && objections.length > 0))
		return { code: "REVIEW_BUDGET_EXCEEDED", message: "Review exceeded or exhausted the recorded budget with work left" };
	if (objections.length > 0)
		return { code: "REVIEW_OBJECTIONS_OPEN", message: "Resolve the recorded material objections before admission" };
	const delivery = parseDeliveryDeclaration((value as Record<string, unknown>).delivery);
	if (delivery === null)
		return { code: "DELIVERY_INVALID", message: "Declare delivery kind independent or release with distinct integration, release and optional slugs" };
	return { evidence, delivery, reviewer: reviewer.trim(), author: typeof author === "string" ? author.trim() : null };
}
export function planningReviewStatus(source: string) { const { reviewLines, items } = parsePlan(source); return { declared: reviewLines.length > 0, valid: !("code" in parseAdmissionReview(reviewLines)), existing: items.filter(item => item.existing !== "(new)").map(item => [item.existing.endsWith(" (amend)") ? item.existing.slice(0, -8) : item.existing, item.slug] as const) }; }
/** Detect duplicate replay observations despite changes to the checklist label or prose. */
function duplicateNegativeScopes(item: PlanItem): string[] {
	const controls = new Map<string, number>();
	const negatives: { key: string; scope: number }[] = [];
	for (const box of acceptanceBoxes(item.acceptance)) {
		const command = commandOf(box.text);
		const expected = expectedOf(box.text);
		if (command === null || expected === null) continue;
		// Treat spacing and static quoting as non-semantic; retain quote information for
		// shell-sensitive words where quoting can change what is executed.
		const words = shellTokens(command).map(word => /^[a-zA-Z0-9_./:-]+$/.test(word.text) ? word.text : word);
		const exit = /^(?:rc|exit)\s+(\d+)(?:\s*:.*)?$/i.exec(expected);
		const literal = /^(?:prints|contains)\s+(.+)$/i.exec(expected);
		const predicate = exit ? ["exit", Number(exit[1])]
			: literal ? ["output", literal[1]!.replace(/^["'`]|["'`]$/g, "")]
				: ["named", normalizeBoxText(expected)];
		const key = JSON.stringify([words, predicate]);
		if (box.text.toLowerCase().includes("planted negative")) negatives.push({ key, scope: box.scopeMask });
		else controls.set(key, (controls.get(key) ?? 0) | box.scopeMask);
	}
	let duplicates = 0;
	for (const negative of negatives) duplicates |= negative.scope & (controls.get(negative.key) ?? 0);
	return whatLetters(item.what).filter(letter => Boolean(duplicates & (1 << (letter.charCodeAt(0) - 97))));
}

function checkAdmissionPlan(parsed: ParsedPlan, mission: string, diagnostics: AdmissionDiagnostic[]) {
	const items = parsed.items;
	const bySlug = new Map(items.map(item => [item.slug, item]));
	const outputs = new Map(items.map(item => [item.slug, new Set(item.outputs)]));
	const executable = items.filter(item => item.type !== "epic");
	for (const block of parsed.unparseable) {
		for (const message of block.reasons) {
			const code = message === "duplicate plan slug" ? "DUPLICATE_IDENTIFIER"
				: message.startsWith("required field `ACCEPTANCE:`") ? "ACCEPTANCE_MISSING" : "UNPARSEABLE_BLOCK";
			diagnostics.push({ code, message, line: block.line, ...(block.slug ? { slug: block.slug } : {}) });
		}
	}
	diagnostics.push(...itemFindings(items, mission));
	for (const cycle of planCycles(items).cycles)
		diagnostics.push({ code: "DEPENDENCY_CYCLE", slug: cycle.path[0], message: cycle.path.join(" -> ") });
	for (const item of items) {
		const finding = (code: string, message: string, target?: string) =>
			diagnostics.push(admissionFinding(item, code, message, target));
		const dependencies = new Set<string>();
		for (const dep of item.dependsOn) {
			if (dependencies.has(dep)) finding("DUPLICATE_EDGE", "Duplicate dependency on " + dep, dep);
			else if (!bySlug.has(dep)) finding(isSlug(dep) ? "DANGLING_DEPENDENCY" : "NONLOCAL_DEPENDENCY",
				"Dependency does not resolve to a plan node", dep);
			dependencies.add(dep);
		}
		if (item.type !== "epic") {
			const boxes = parseBoxes(canonicalAcceptance(item.acceptance));
			if (boxes.length === 0) finding("ACCEPTANCE_MISSING", "Name executable acceptance boxes");
			else if (boxes.some(box => unreplayableReason(box) !== null))
				finding("VAGUE_ACCEPTANCE", "Every executable acceptance box needs a verifier-replayable command and expected result");
			else for (const scope of duplicateNegativeScopes(item))
				finding("VACUOUS_PLANTED_NEGATIVE", "Planted negative reuses a positive command, input and expected outcome", scope);
			if (item.outputs.length === 0 || item.outputs.some(output => !isSlug(output)) || outputs.get(item.slug)!.size !== item.outputs.length)
				finding("OUTPUT_CONTRACT_MISSING", "Declare at least one distinct OUTPUT identifier for the executable bead");
			if (!item.oracles.length) finding("ORACLE_MISSING", "Name the original local oracle file(s) in ORACLE");
		}
		const requiredProducers = new Set<string>();
		for (const input of item.inputs) {
			const [producer, output, ...rest] = input.split("/");
			const source = producer === undefined ? undefined : bySlug.get(producer);
			if (rest.length || !output || !source || source.type === "epic" || !outputs.get(source.slug)?.has(output))
				finding("REQUIRED_INPUT_UNRESOLVED", "INPUT must name a declared executable producer/output", input);
			else {
				requiredProducers.add(source.slug);
				if (!dependencies.has(source.slug))
					finding("REQUIRED_INPUT_EDGE_MISSING", "INPUT requires an explicit depends-on edge to " + source.slug, input);
			}
		}
		for (const dep of dependencies) {
			if (bySlug.has(dep) && !requiredProducers.has(dep))
				finding("UNNECESSARY_DEPENDENCY", "No required artifact justifies the blocking edge", dep);
		}
	}
	for (const row of coverageFindings(executable))
		diagnostics.push({ code: "ACCEPTANCE_SCOPE_UNCOVERED", line: row.line, slug: row.slug, target: row.letter,
			message: "Each WHAT scope needs a positive and a planted-negative acceptance box" });
	if (executable.length === 0) diagnostics.push({ code: "NO_EXECUTABLE_ITEMS", message: "The plan contains no executable beads" });
}

function readAdmissionFile(directory: string, name: string, maxBytes: number) {
	const path = resolve(directory, name);
	if (relative(directory, path) !== name) throw new Error("Evidence must be a normalized path relative to the plan directory");
	const file = readLocalArtifact(path, { allowedRoot: directory, maxBytes });
	if (file.size === 0) throw new Error("Evidence file is empty");
	return file;
}

function readAdmissionOracles(items: PlanItem[], planDir: string, diagnostics: AdmissionDiagnostic[]): [string, string][] {
	const digests = new Map<string, string>();
	let remaining = MAX_PLAN_BYTES;
	for (const item of items) {
		for (const oracle of item.oracles) {
			if (digests.has(oracle)) continue;
			try {
				const file = readAdmissionFile(planDir, oracle, remaining);
				remaining -= file.size;
				digests.set(oracle, file.sha256);
			} catch (error) {
				diagnostics.push(admissionFinding(item, "ORACLE_UNREADABLE", String(error), oracle));
			}
		}
	}
	return [...digests].sort();
}

/** Ticking a box is progress; edits to the criterion are a revision. */
function admissionAcceptance(text: string): string {
	return splitPlanLines(canonicalAcceptance(text)).map(line => line.startsWith("- [x] ") ? "- [ ] " + line.slice(6) : line).join("\n").trim();
}

function observeAdmissionProjection(items: PlanItem[], mission: string, readNative: (args: string[]) => string, diagnostics: AdmissionDiagnostic[]): AdmissionProjection {
	const listed = decodeNativeList(readNative(["list", "--all", "--limit", "0"]));
	if (listed.error) throw new Error(listed.error);
	const byId = new Map<string, NativeIssue>();
	const byRef = new Map<string, NativeIssue[]>();
	for (const issue of listed.issues) {
		if (byId.has(issue.id)) throw new Error("Native tracker repeated issue ID " + issue.id);
		byId.set(issue.id, issue);
		if (issue.external_ref === null) continue;
		const matches = byRef.get(issue.external_ref);
		if (matches) matches.push(issue);
		else byRef.set(issue.external_ref, [issue]);
	}
	const landed = new Map<string, NativeIssue>();
	const projectedIds = new Set<string>();
	const projection: LandedNode[] = [];
	const acceptance: [string, string][] = [];
	for (const item of items) {
		const token = mission + ":" + item.slug;
		const explicit = item.existing !== "(new)";
		const id = item.existing.endsWith(" (amend)") ? item.existing.slice(0, -8) : item.existing;
		const matches = explicit ? undefined : byRef.get(token);
		if (matches && matches.length !== 1) {
			diagnostics.push(admissionFinding(item, "DUPLICATE_IDENTIFIER", "Multiple tracker issues use this mission identifier", token));
			continue;
		}
		const issue = explicit ? byId.get(id) : matches?.[0];
		if (!issue) {
			diagnostics.push(admissionFinding(item, explicit ? "FOREIGN_TARGET" : "PROJECTION_NOT_LANDED",
				explicit ? "Existing target is not in the selected tracker" : "No landed tracker issue uses this mission identifier", explicit ? id : token));
			continue;
		}
		if (projectedIds.has(issue.id)) diagnostics.push(admissionFinding(item, "DUPLICATE_IDENTIFIER", "Tracker ID is used by more than one plan node", issue.id));
		projectedIds.add(issue.id);
		landed.set(item.slug, issue);
	}
	if (diagnostics.length) return { projection, acceptance };
	const missionParents = byRef.get(mission);
	const adjacency = new Map<string, string[]>();
	for (const item of items) {
		const listedIssue = landed.get(item.slug)!;
		const id = listedIssue.id;
		const finding = (code: string, message: string, target = id) => diagnostics.push(admissionFinding(item, code, message, target));
		const read = decodeNativeShow(readNative(["show", "--", id]), id);
		if (!read.issue) throw new Error(read.error ?? "Invalid tracker show");
		const details = read.issue;
		if (details.acceptance_criteria !== listedIssue.acceptance_criteria || details.external_ref !== listedIssue.external_ref
			|| details.status !== listedIssue.status || details.issue_type !== listedIssue.issue_type)
			throw new Error("Tracker issue changed during admission: " + id);
		const token = mission + ":" + item.slug;
		const hasIdentity = details.external_ref === token || splitPlanLines(details.notes).some(note => note.trim() === token);
		const automaticParent = item.existing === "(new)" && !item.parent;
		const expectedParent = item.parent ?? (automaticParent ? missionParents?.[0]?.id : undefined);
		if (!hasIdentity || details.issue_type !== item.type || details.status === "tombstone"
			|| (automaticParent && (missionParents?.length !== 1 || missionParents[0]!.issue_type !== "epic"))
			|| (expectedParent !== undefined && (details.parent !== expectedParent || !byId.has(expectedParent))))
			finding("PROJECTION_IDENTITY_MISMATCH", "Tracker issue, type or parent differs from the mission projection");
		const stored = admissionAcceptance(details.acceptance_criteria);
		if (item.type !== "epic" && parseBoxes(stored).length === 0)
			finding("ACCEPTANCE_MISSING", "The landed executable bead has no acceptance boxes");
		else if (stored !== admissionAcceptance(item.acceptance))
			finding("REUSED_CONTENT_MISMATCH", "Landed acceptance differs from the reviewed plan");
		acceptance.push([id, stored]);
		const depRead = decodeNativeDependencies(readNative(["dep", "list", "--", id]), id);
		if (depRead.error) throw new Error(depRead.error);
		const edges: string[] = [];
		for (const edge of depRead.dependencies) {
			if (edge.type === "parent-child" || edge.type === "related" || edge.type === "discovered-from") continue;
			if (edge.type !== "blocks") {
				finding("UNSUPPORTED_NATIVE_EDGE", "Native dependency type outside the reviewed projection: " + edge.type, edge.depends_on_id);
				continue;
			}
			if (!byId.has(edge.depends_on_id)) finding("DANGLING_DEPENDENCY", "Native blocking target is not in the selected tracker", edge.depends_on_id);
			edges.push(edge.depends_on_id);
		}
		edges.sort();
		adjacency.set(id, edges);
		const blockers = new Set(edges);
		for (const input of item.inputs) {
			const producer = landed.get(input.slice(0, input.indexOf("/")))!;
			if (!blockers.has(producer.id))
				finding("REQUIRED_INPUT_EDGE_MISSING", "Native tracker lacks the blocking edge to " + producer.id, input);
		}
		const expected = item.dependsOn.map(dep => landed.get(dep)!.id).sort();
		if (edges.length !== expected.length || edges.some((edge, index) => edge !== expected[index]))
			finding("PROJECTION_EDGE_MISMATCH", `Tracker has [${edges.join(", ")}]; plan requires [${expected.join(", ")}]`);
		projection.push({ slug: item.slug, id, type: item.type, parent: details.parent, external_ref: details.external_ref,
			depends_on: edges, outputs: item.outputs, inputs: item.inputs, oracles: item.oracles });
	}
	for (const cycle of mergedGraphCycles(adjacency))
		diagnostics.push({ code: "DEPENDENCY_CYCLE", target: cycle[0], message: cycle.join(" -> ") });
	return { projection, acceptance };
}

/** Traverse the observed native consumer-to-producer edges from each delivery sink. */
function nativeDelivery(declaration: DeliveryDeclaration, projection: LandedNode[], diagnostics: AdmissionDiagnostic[]): DeliveryBinding | null {
	if (declaration.kind === "independent") return declaration;
	const executable = projection.filter(node => node.type !== "epic");
	const bySlug = new Map(executable.map(node => [node.slug, node]));
	const byId = new Map(projection.map(node => [node.id, node]));
	const integration = bySlug.get(declaration.integration);
	const release = bySlug.get(declaration.release);
	for (const slug of [declaration.integration, declaration.release, ...declaration.optional]) {
		if (!bySlug.has(slug)) diagnostics.push({ code: "DELIVERY_NODE_UNKNOWN", target: slug, message: "Delivery must name a landed executable bead" });
	}
	if (!integration || !release || diagnostics.length) return null;
	const ancestors = (sink: LandedNode): Set<string> => {
		const seen = new Set([sink.id]);
		const work = [sink];
		for (let index = 0; index < work.length; ++index) {
			for (const id of work[index]!.depends_on) {
				const producer = byId.get(id);
				if (producer && !seen.has(id)) {
					seen.add(id);
					work.push(producer);
				}
			}
		}
		return seen;
	};
	const integrated = ancestors(integration);
	const released = ancestors(release);
	const optional = new Set(declaration.optional);
	const requiredIds: string[] = [];
	const optionalIds: string[] = [];
	for (const node of executable) {
		if (optional.has(node.slug)) {
			optionalIds.push(node.id);
			if (integrated.has(node.id) || released.has(node.id))
				diagnostics.push({ code: "DELIVERY_OPTIONAL_BLOCKS", slug: node.slug, target: node.id, message: "Optional work cannot block integration or release" });
			continue;
		}
		requiredIds.push(node.id);
		const missing = [];
		// Release is downstream of integration; it is not its own prerequisite.
		if (node !== release && !integrated.has(node.id)) missing.push(integration.id);
		if (!released.has(node.id)) missing.push(release.id);
		if (missing.length)
			diagnostics.push({ code: "DELIVERY_REQUIRED_UNREACHABLE", slug: node.slug, target: node.id, message: "Required bead is not reachable from " + missing.join(", ") });
	}
	return diagnostics.length ? null : {
		kind: "release", integration_id: integration.id, release_id: release.id, required_ids: requiredIds.sort(), optional_ids: optionalIds.sort(),
	};
}

/** No tracker writes, replay execution, or diagnostic scoring on the admission path. */
export function readPlanningAdmission(options: PlanningAdmissionOptions): PlanningAdmission {
	const unknown = (code: string, message: string): PlanningAdmission => ({ verdict: "UNKNOWN", diagnostics: [{ code, message }] });
	const diagnostics: AdmissionDiagnostic[] = [];
	const cwd = resolve(options.allowedRoot ?? process.cwd());
	const planPath = resolve(cwd, options.planPath);
	const planDir = dirname(planPath);
	const mission = options.mission;
	const deadline = performance.now() + Math.min(options.deadlineMs ?? BR_TIMEOUT_MS, BR_TIMEOUT_MS);
	if (!isSlug(mission)) return { verdict: "FAIL", diagnostics: [{ code: "INVALID_MISSION", message: "--mission must be a lowercase slug" }] };
	const readPlan = () => readLocalArtifact(planPath, { allowedRoot: options.allowedRoot ? cwd : planDir, maxBytes: MAX_PLAN_BYTES });
	let plan; let source = "";
	let parsed;
	try {
		plan = readPlan();
		source = new TextDecoder("utf-8", { fatal: true }).decode(plan.bytes); parsed = parsePlan(source);
	} catch (error) {
		return unknown("PLAN_READ_FAILED", String(error));
	}
	try {
		checkAdmissionPlan(parsed, mission, diagnostics);
		for (const finding of checkPlanUnknowns(source)) diagnostics.push(finding);
		for (const item of checkPlanCitations(source, { root: cwd }).findings) diagnostics.push({ code: item.code, line: item.line, message: item.message });
	}
	catch (error) { return unknown("PLAN_GRAPH_UNREADABLE", String(error)); }
	const review = parseAdmissionReview(parsed.reviewLines);
	if ("code" in review) return { verdict: "FAIL", diagnostics: [...diagnostics, review] };
	// DS-2 / DEF-2 (Board #182356, verdict #182730): the reviewer is neither the admitting actor nor
	// the recorded plan author, compared as normalized base seats so aliases (RoseSquirrel-w1,
	// RoseSquirrel-builder-<slug>, Board actor ids) cannot launder a self-admit or self-review.
	const admittingActor = options.actor?.trim() ?? "";
	if (admittingActor !== "" && sameSeatIdentity(review.reviewer, admittingActor))
		return { verdict: "FAIL", diagnostics: [...diagnostics, { code: "REVIEW_SELF_ADMIT", message: `the reviewer ${review.reviewer} is the admitting actor ${admittingActor} (base seat ${seatIdentityBase(review.reviewer)})` }] };
	if (review.author !== null && sameSeatIdentity(review.reviewer, review.author))
		return { verdict: "FAIL", diagnostics: [...diagnostics, { code: "REVIEW_SELF_REVIEW", message: `the reviewer ${review.reviewer} is the recorded plan author ${review.author} (base seat ${seatIdentityBase(review.reviewer)})` }] };
	if (diagnostics.length) return { verdict: "FAIL", diagnostics };
	let reviewDigest: string;
	try { reviewDigest = readAdmissionFile(planDir, review.evidence, MAX_PLAN_BYTES).sha256; }
	catch (error) {
		return { verdict: "FAIL", diagnostics: [{ code: "REVIEW_EVIDENCE_UNREADABLE", target: review.evidence, message: String(error) }] };
	}
	const oracles = readAdmissionOracles(parsed.items, planDir, diagnostics);
	if (diagnostics.length) return { verdict: "FAIL", diagnostics };
	const tracker = safeTrackerRoot(options.trackerRoot, cwd);
	if ("error" in tracker) return unknown("TRACKER_UNREADABLE", tracker.error);
	const env = options.env ?? process.env;
	const br = resolveRealBr(env.PATH);
	if (!br.ok) return unknown("BR_UNAVAILABLE", br.reason);
	const readNative = (args: string[]) => {
		const remaining = deadline - performance.now();
		if (remaining <= 0) throw new Error("Native admission read deadline exceeded");
		const result = runSync([br.path, "--db", tracker.database, ...NATIVE_ARGS, "--json", ...args], {
			cwd: tracker.commandCwd, deadline_s: remaining / 1000, max_output_bytes: BR_MAX_BUFFER,
			env: { ...env, RUST_LOG: "warn" },
		});
		if (result.rc !== 0 || result.timed_out || result.truncated)
			throw new Error(`${args[0]} failed (rc=${result.rc}, timeout=${result.timed_out}, truncated=${result.truncated}): ${new TextDecoder().decode(result.stderr).trim()}`);
		return new TextDecoder("utf-8", { fatal: true }).decode(result.stdout);
	};
	let observation: AdmissionProjection;
	try { observation = observeAdmissionProjection(parsed.items, mission, readNative, diagnostics); }
	catch (error) { return unknown("TRACKER_READ_FAILED", String(error)); }
	if (diagnostics.length) return { verdict: "FAIL", diagnostics };
	const delivery = nativeDelivery(review.delivery, observation.projection, diagnostics);
	if (delivery === null) return { verdict: "FAIL", diagnostics };
	const oracleJson = JSON.stringify(oracles);
	try {
		if (readPlan().sha256 !== plan.sha256 || JSON.stringify(readAdmissionOracles(parsed.items, planDir, diagnostics)) !== oracleJson
			|| readAdmissionFile(planDir, review.evidence, MAX_PLAN_BYTES).sha256 !== reviewDigest
			|| diagnostics.length || performance.now() >= deadline)
			return unknown("ADMISSION_INPUT_DRIFT", "Plan, oracle or review changed or the admission deadline elapsed during readback");
	} catch (error) { return unknown("ADMISSION_INPUT_DRIFT", String(error)); }
	const { projection, acceptance } = observation;
	const inputs = { schema: 1 as const, mission, plan_path: plan.realpath, tracker_root: tracker.commandCwd, plan_sha256: plan.sha256,
		acceptance_sha256: sha256Hex(JSON.stringify(acceptance)), oracle_sha256: sha256Hex(oracleJson),
		review_sha256: sha256Hex(JSON.stringify([parsed.reviewLines[0], reviewDigest])), dag_sha256: sha256Hex(JSON.stringify(projection)),
		delivery, proof: ADMISSION_PROOF };
	return { verdict: "PASS", diagnostics: [], binding: { ...inputs, projection, receipt_sha256: sha256Hex(JSON.stringify(inputs)) } };
}

export function runPlanningAdmission(options: PlanningAdmissionOptions): PresentationResult {
	const report = baseReport(resolve(options.planPath), options.mission, resolve(options.trackerRoot));
	report.tracker_root = resolve(options.trackerRoot);
	if (options.actor !== undefined) report.actor = options.actor;
	const admitted = readPlanningAdmission(options);
	report.admission = admitted;
	if (admitted.verdict === "PASS") report.candidate_blocks = report.items_parsed = admitted.binding.projection.length;
	report.overall = admitted.verdict === "PASS" ? "CLEAN" : admitted.verdict === "FAIL" ? "REFUSED" : "UNAVAILABLE";
	return finish(report, admitted.verdict === "PASS" ? 0 : admitted.verdict === "FAIL" ? 1 : 3);
}

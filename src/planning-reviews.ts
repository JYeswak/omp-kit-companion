import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { PresentationResult } from "./output.ts";
import { labOf, loadModelLabs, UNKNOWN_LAB, type LabRules } from "./planning-labs.ts";
import { checkPlantedSeal, SEAL_PREFIX } from "./planning-seal.ts";

/** Disposition statuses a finding may carry; anything else counts as undispositioned. */
export const DISP_STATUS: Record<string, true> = { fixed: true, accepted: true, rejected: true };
/** The author lab's families: a critical finding's verifier must come from another lab. */
export const AUTHOR_FAMILIES: Record<string, true> = { claude: true, anthropic: true };
const AUTHOR_LAB = "anthropic";
const GEN_NAME = "reviews-table";
const MAX_REVIEW_BYTES = 4 << 20;

export type ReviewFinding = Record<string, unknown> & { id?: unknown; round?: unknown; family?: unknown; severity?: unknown };
export type ReviewDisposition = Record<string, unknown> & {
	finding?: unknown;
	status?: unknown;
	evidence?: unknown;
	verified_by?: { family?: unknown; model?: unknown; evidence?: unknown } | null;
};

/** The generated reviews-table block, with the same markers the private plan checker writes. */
export function genBlock(plan: string, name: string): string | null {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`<!-- gen:plan_check\\.py ${escaped} -->\\n(.*?)<!-- /gen -->`, "s").exec(plan);
	return match ? match[1]! : null;
}

function isAuthorLab(familyOrModel: string, rules: LabRules): boolean | null {
	const lab = labOf(familyOrModel, rules);
	if (lab === UNKNOWN_LAB) return null;
	return lab === AUTHOR_LAB;
}

/**
 * A disposition's verifier counts when it carries evidence and comes from a lab other than the author's.
 * The lab resolves through the model-labs table (`model`, then `family`); a bare family must name a known
 * lab in the table or an author-family alias, and an unknown family never verifies a critical.
 */
export function verified(d: ReviewDisposition | null | undefined, rules: LabRules = loadModelLabs()?.labs ?? {}): boolean {
	const v = d && typeof d === "object" ? d.verified_by : null;
	if (!v || typeof v !== "object" || !v.evidence) return false;
	if (typeof v.model === "string" && v.model.trim()) {
		const author = isAuthorLab(v.model.trim(), rules);
		if (author !== null) return !author;
	}
	const family = typeof v.family === "string" ? v.family.trim().toLowerCase() : "";
	if (!family) return false;
	const author = isAuthorLab(family, rules);
	if (author !== null) return !author;
	if (AUTHOR_FAMILIES[family]) return false;
	if (Object.prototype.hasOwnProperty.call(rules, family)) return family !== AUTHOR_LAB;
	return false;
}

function compareRound(left: unknown, right: unknown): number {
	const ln = typeof left === "number" ? left : Number(left);
	const rn = typeof right === "number" ? right : Number(right);
	if (Number.isFinite(ln) && Number.isFinite(rn) && ln !== rn) return ln - rn;
	const ls = String(left);
	const rs = String(right);
	return ls < rs ? -1 : ls > rs ? 1 : 0;
}

/** Rebuild the reviews table from the findings and dispositions files. */
export function reviewsTable(findings: readonly ReviewFinding[], disps: readonly ReviewDisposition[], rules?: LabRules): string {
	const by = new Map<string, ReviewDisposition>();
	for (const d of disps) by.set(String(d.finding), d);
	const keys: [unknown, unknown][] = [];
	const seen = new Set<string>();
	for (const f of findings) {
		const key = `${String(f.round)}\u0000${String(f.family)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		keys.push([f.round, f.family]);
	}
	keys.sort((left, right) => compareRound(left[0], right[0]) || (String(left[1]) < String(right[1]) ? -1 : String(left[1]) > String(right[1]) ? 1 : 0));
	const lines = [
		"| Round | Family | Findings | Critical | Fixed | Accepted | Rejected | Undispositioned | Critical verified |",
		"|---|---|---|---|---|---|---|---|---|",
	];
	for (const [round, family] of keys) {
		const group = findings.filter((f) => String(f.round) === String(round) && String(f.family) === String(family));
		const statuses = group.map((f) => by.get(String(f.id))?.status);
		const critical = group.filter((f) => f.severity === "critical");
		const verifiedCount = critical.filter((f) => verified(by.get(String(f.id)), rules)).length;
		const undispositioned = statuses.filter((s) => typeof s !== "string" || !DISP_STATUS[s]).length;
		lines.push(`| ${String(round)} | ${String(family)} | ${group.length} | ${critical.length} | ${statuses.filter((s) => s === "fixed").length} | ${statuses.filter((s) => s === "accepted").length} | ${statuses.filter((s) => s === "rejected").length} | ${undispositioned} | ${verifiedCount} of ${critical.length} |`);
	}
	return `${lines.join("\n")}\n`;
}

function pyRepr(value: unknown): string {
	if (value === undefined || value === null) return "None";
	if (typeof value === "string") return value.includes("'") && !value.includes('"') ? `"${value}"` : `'${value}'`;
	if (typeof value === "boolean") return value ? "True" : "False";
	return String(value);
}

/** Every finding-disposition rule; each error names the finding it concerns. */
export function checkReviews(plan: string, findings: readonly ReviewFinding[], disps: readonly ReviewDisposition[], rules?: LabRules): string[] {
	const errors: string[] = [];
	const counts = new Map<string, number>();
	for (const f of findings) counts.set(String(f.id), (counts.get(String(f.id)) ?? 0) + 1);
	for (const id of [...counts.keys()].filter((key) => (counts.get(key) ?? 0) > 1).sort()) errors.push(`reviews: duplicate finding id ${id}`);
	const by = new Map<string, ReviewDisposition>();
	for (const d of disps) {
		const key = String(d.finding);
		if (by.has(key)) errors.push(`reviews: two dispositions for ${key}`);
		by.set(key, d);
	}
	const ids = new Set(findings.map((f) => String(f.id)));
	for (const key of [...by.keys()].filter((id) => !ids.has(id)).sort()) errors.push(`reviews: disposition for unknown finding ${key}`);
	for (const f of findings) {
		const id = String(f.id);
		const d = by.get(id);
		if (!d) {
			errors.push(`reviews: ${id} has no disposition`);
			continue;
		}
		const status = d.status;
		if (typeof status !== "string" || !DISP_STATUS[status]) errors.push(`reviews: ${id} status ${pyRepr(status)} is not fixed, accepted or rejected`);
		if (!d.evidence) errors.push(`reviews: ${id} disposition has no evidence`);
		if (f.severity === "critical") {
			if (status !== "fixed" && status !== "rejected") errors.push(`reviews: critical ${id} is ${pyRepr(status)}`);
			if (!verified(d, rules)) errors.push(`reviews: critical ${id} not verified by a non-claude family`);
		}
	}
	const block = genBlock(plan, GEN_NAME);
	if (block === null) errors.push("reviews: §20 generated block `reviews-table` missing");
	else if (block !== reviewsTable(findings, disps, rules)) errors.push("reviews: §20 generated block `reviews-table` differs from the findings and dispositions files");
	return errors;
}

function refusal(code: string, message: string, remediation: string): PresentationResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

function readText(path: string): string | null {
	try {
		const stat = statSync(path);
		if (!stat.isFile() || stat.size > MAX_REVIEW_BYTES) return null;
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

function parseJsonl(text: string): Record<string, unknown>[] | string {
	const rows: Record<string, unknown>[] = [];
	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index]!.trim();
		if (!line) continue;
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			return `line ${index + 1} is not JSON`;
		}
		if (!value || typeof value !== "object" || Array.isArray(value)) return `line ${index + 1} is not a JSON object`;
		rows.push(value as Record<string, unknown>);
	}
	return rows;
}

export type PlanningReviewsOptions = {
	plan: string;
	findings: string;
	dispositions: string;
	table?: boolean;
	cwd: string;
	/** Rounds directory whose artifacts carry the BAR J4 planted-defect seal; absent means no seal check. */
	sealRounds?: string;
};

/** Check that every plan-review finding has a disposition with evidence and that criticals were verified elsewhere. */
export function runPlanningReviews(options: PlanningReviewsOptions): PresentationResult {
	const planPath = resolve(options.cwd, options.plan);
	const findingsPath = resolve(options.cwd, options.findings);
	const dispositionsPath = resolve(options.cwd, options.dispositions);
	const planText = readText(planPath);
	if (planText === null) return refusal("REVIEWS_FILE_UNREADABLE", `Cannot read a plan file at ${planPath}`, "Pass --plan with the path of the reviewed plan Markdown.");
	const findingsText = readText(findingsPath);
	if (findingsText === null) return refusal("REVIEWS_FILE_UNREADABLE", `Cannot read a findings file at ${findingsPath}`, "Pass --findings with the path of the findings JSONL file.");
	const dispositionsText = readText(dispositionsPath);
	if (dispositionsText === null) return refusal("REVIEWS_FILE_UNREADABLE", `Cannot read a dispositions file at ${dispositionsPath}`, "Pass --dispositions with the path of the dispositions JSONL file.");
	const findings = parseJsonl(findingsText);
	if (typeof findings === "string") return refusal("REVIEWS_JSONL_INVALID", `${findingsPath}: ${findings}`, "Every non-blank line of a findings or dispositions file must be one JSON object.");
	const disps = parseJsonl(dispositionsText);
	if (typeof disps === "string") return refusal("REVIEWS_JSONL_INVALID", `${dispositionsPath}: ${disps}`, "Every non-blank line of a findings or dispositions file must be one JSON object.");
	const typedFindings = findings as ReviewFinding[];
	const typedDisps = disps as ReviewDisposition[];
	const sealErrors = options.sealRounds
		? checkPlantedSeal({ roundsDir: resolve(options.cwd, options.sealRounds), findings: findingsPath, findingsRows: typedFindings })
		: [];
	const errors = [...checkReviews(planText, typedFindings, typedDisps), ...sealErrors];
	const table = options.table ? reviewsTable(typedFindings, typedDisps) : null;
	const critical = typedFindings.filter((f) => f.severity === "critical").length;
	const lines = errors.length
		? [`reviews FAIL: ${errors.length} finding${errors.length === 1 ? "" : "s"}`, ...errors.map((error) => `- ${error}`)]
		: [`reviews PASS: ${typedFindings.length} findings, ${typedDisps.length} dispositions, ${critical} critical`];
	const text = table ? `${lines.join("\n")}\n\n${table.trimEnd()}` : lines.join("\n");
	return {
		code: errors.length ? 1 : 0,
		data: {
			kind: "planning-reviews",
			overall: errors.length ? "FINDINGS" : "PASS",
			plan: planPath,
			findings: typedFindings.length,
			dispositions: typedDisps.length,
			errors,
			table,
			text,
			seal: { checked: options.sealRounds !== undefined, errors: sealErrors },
		},
		errors: errors.map((error) =>
			error.startsWith(SEAL_PREFIX)
				? { code: "REVIEWS_SEAL_FINDING", message: error, remediation: "Record the planted menu's sha256 and timestamp before findings are filed, keep the sealed copy under sealed/, and move the menu out of the reviewers' output folder." }
				: { code: "REVIEWS_FINDING", message: error, remediation: "Fix the findings or dispositions files, or rebuild the generated reviews-table block with --table." },
		),
		verification: "PERFORMED",
	};
}

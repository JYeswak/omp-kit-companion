import { parseAdmissionReview } from "./planning-convert.ts";

export type PlanMustFinding = {
	code: "MUST_ENFORCER_MISSING" | "MUST_NEGATIVE_TEST_MISSING" | "MUST_CONVENTION_REASON_MISSING" | "JUDGMENT_UNDEFINED";
	line: number;
	sentence: string;
	message: string;
};
export type PlanMustReport = { status: "PASS" | "FAIL"; normative_sentences: number; findings: PlanMustFinding[] };

const NORMATIVE_WORD = /\b(?:must|never|always|only|required)\b/gi;
const JUDGMENT = /\b(?:appropriate|adequate|robust|simple|fast|secure|clean|reasonable|sufficient|independent|clear|good|efficient|reliable|maintainable|comprehensive|timely|minimal|correct|proper|meaningful|significant|scalable|safe|user[- ]friendly)\b/i;
const CODE_FENCE = /^\s*(```+|~~~+)/;
const hasNormative = (words: string): boolean => {
	for (const match of words.matchAll(NORMATIVE_WORD)) {
		if (match[0].toLowerCase() !== "only") return true;
		const before = words[match.index! - 1] ?? "";
		const after = words[match.index! + match[0].length] ?? "";
		if (before !== "-" && after !== "-") return true;
	}
	return false;
};
const ENFORCER = /\b(?:enforcer|enforcement mechanism|enforced by|enforcing mechanism)\s*[:—-]?\s*(\S.{1,})/i;
const NEGATIVE_TEST = /\b(?:negative[ -]test|test that fails without|fails without)\s*[:—-]?\s*(\S.{1,})/i;
const CONVENTION_TAG = /\bconvention\s*[:—-]/i;
const CONVENTION = /\bconvention\s*[:—-]\s*(\S.{2,})/i;
const OPERATIONAL = /\b(?:operational definition|definition)\s*[:—-]\s*(\S.{1,})/i;
const NAMED_JUDGE = /\b(?:named judge|judge)\s*[:—-]\s*(\S.{1,})/i;
const SENTENCE_SEGMENTER = new Intl.Segmenter("en", { granularity: "sentence" });
const REVIEW_PREFIX = "Planning-Review:";
const RULE_HEADING = /^##\s+Rule enforcement table\s*$/i;
const RULE_ROW_ID = /^R\d+$/;
const HELD_BY_NOBODY = /\b(?:held\s+by\s+nobody|unheld|not\s+held)\b/i;
const ROW_PATH = /(?:\b[\w.~-]+\/[\w.~/.-]*\.(?:ts|tsx|js|mjs|cjs|sh|py|rs|go|lean|md|json|toml)\b|\bproofs?\/[\w./-]+\b)/;
const ROW_TEST_OR_BOX = /(?:\bnegative[ -]tests?\b|\btest that fails without\b|\bfails without\b|\[[a-d]\]|\bacceptance\s+box\b|\bplanted\b|\bmutant\b)/i;
const RULE_CITATION = /\bRules?\s*:\s*([^\n.]+)/gi;
const RULE_ID = /\bR\d+\b/g;

type RuleRow = { enforceable: boolean; reason: string };

function independentReviewLine(trimmed: string): boolean {
	if (!trimmed.startsWith(REVIEW_PREFIX)) return false;
	const parsed = parseAdmissionReview([trimmed.slice(REVIEW_PREFIX.length).trim()]);
	return !("code" in parsed) && parsed.delivery.kind === "independent";
}

function parseRuleRows(rawLines: readonly string[]): Map<string, RuleRow> {
	const rows = new Map<string, RuleRow>();
	let inSection = false;
	for (const raw of rawLines) {
		const trimmed = raw.trim();
		if (/^#{1,6}\s/.test(trimmed)) { inSection = RULE_HEADING.test(trimmed); continue; }
		if (!inSection || !trimmed.startsWith("|")) continue;
		const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
		if (cells[0] === "Rule ID" || cells.every((cell) => cell === "" || /^:?-{3,}:?$/.test(cell))) continue;
		const id = cells[0] ?? "";
		if (!RULE_ROW_ID.test(id)) continue;
		const body = cells.slice(1).join(" ");
		let row: RuleRow;
		if (rows.has(id)) row = { enforceable: false, reason: "a duplicate Rule ID" };
		else if (HELD_BY_NOBODY.test(body)) row = { enforceable: false, reason: "held by nobody" };
		else if (ROW_PATH.test(body) && ROW_TEST_OR_BOX.test(body)) row = { enforceable: true, reason: "" };
		else row = { enforceable: false, reason: "not bound to a real enforcer test or acceptance box" };
		rows.set(id, row);
	}
	return rows;
}

function hasReason(match: RegExpMatchArray | null): boolean {
	const value = match?.[1]?.trim().replace(/[\])}]+$/, "");
	return value !== undefined && value.length >= 2 && !/^(?:none|n\/a|tbd|todo|-)\b/i.test(value);
}
function proseWords(sentence: string): string {
	return sentence.replace(/`[^`]*`/g, " ").replace(/\bhttps?:\/\/\S+/g, " ")
		.replace(/\b[\w.-]*\/[\w./-]+\b/g, " ").replace(/\b[\w.-]+\.(?:ts|tsx|js|md|sh|py|json|toml|rs|go)\b/g, " ");
}

/** Checks normative and subjective prose, ignoring fenced examples, headings and tables. */
export function checkPlanMustEnforcers(text: string): PlanMustReport {
	const rawLines = text.split("\n");
	const ruleRows = parseRuleRows(rawLines);
	const findings: PlanMustFinding[] = [];
	let normativeSentences = 0;
	let line = 0;
	let fence: string | null = null;
	let paragraph: Array<{ line: number; text: string }> = [];
	const flush = () => {
		if (!paragraph.length) return;
		const body = paragraph.map((entry) => entry.text).join("\n");
		const cited = new Set<string>();
		for (const citation of body.matchAll(RULE_CITATION))
			for (const id of citation[1]!.matchAll(RULE_ID)) cited.add(id[0]);
		const ruleProblems: string[] = [];
		for (const id of cited) {
			const row = ruleRows.get(id);
			if (row === undefined) ruleProblems.push(`Rule: ${id} names no row in the Rule enforcement table`);
			else if (!row.enforceable) ruleProblems.push(`Rule: ${id} is ${row.reason}`);
		}
		const ruleCovered = cited.size > 0 && ruleProblems.length === 0;
		const ruleProblem = cited.size > 0 && ruleProblems.length > 0 ? ruleProblems.join("; ") : null;
		const conventionTag = CONVENTION_TAG.test(body);
		const convention = conventionTag && hasReason(body.match(CONVENTION));
		const hasEnforcer = hasReason(body.match(ENFORCER));
		const hasNegativeTest = hasReason(body.match(NEGATIVE_TEST));
		const hasJudge = hasReason(body.match(OPERATIONAL)) || hasReason(body.match(NAMED_JUDGE));
		const sentencesInParagraph = paragraph.flatMap((entry) => Array.from(SENTENCE_SEGMENTER.segment(entry.text),
			(part) => ({ line: entry.line, sentence: part.segment.trim() })).filter((part) => part.sentence));
		for (const entry of sentencesInParagraph) {
			const words = proseWords(entry.sentence);
			const normative = hasNormative(words);
			if (ruleCovered) {
				if (normative) normativeSentences++;
				continue;
			}
			if (normative) {
				normativeSentences++;
				if (ruleProblem !== null) {
					findings.push({ code: "MUST_ENFORCER_MISSING", line: entry.line, sentence: entry.sentence,
						message: `rule binding is not enforced: ${ruleProblem}` });
					continue;
				}
				if (convention) continue;
				if (conventionTag) {
					findings.push({ code: "MUST_CONVENTION_REASON_MISSING", line: entry.line, sentence: entry.sentence,
						message: "convention tag is missing its reason" });
					continue;
				}
				const missing: string[] = [];
				if (!hasEnforcer) missing.push("enforcer");
				if (!hasNegativeTest) missing.push("negative test");
				const judgmentMissing = JUDGMENT.test(words) && !hasJudge && !(hasEnforcer && hasNegativeTest);
				if (missing.length || judgmentMissing) {
					const parts = [];
					if (missing.length) parts.push("normative sentence is missing its " + missing.join(" and "));
					if (judgmentMissing) parts.push("judgment word needs an operational definition or named judge");
					findings.push({ code: !hasEnforcer ? "MUST_ENFORCER_MISSING" : !hasNegativeTest ? "MUST_NEGATIVE_TEST_MISSING" : "JUDGMENT_UNDEFINED",
						line: entry.line, sentence: entry.sentence, message: parts.join("; ") });
				}
			} else if (JUDGMENT.test(words) && !hasJudge && !convention)
				findings.push({ code: "JUDGMENT_UNDEFINED", line: entry.line, sentence: entry.sentence,
					message: "judgment word needs an operational definition or named judge" });
		}
		paragraph = [];
	};
	for (const raw of text.split("\n")) {
		line++;
		const marker = CODE_FENCE.exec(raw)?.[1];
		if (marker) {
			if (fence === null) fence = marker.slice(0, 3);
			else if (marker.startsWith(fence)) fence = null;
			continue;
		}
		if (fence !== null) continue;
		const trimmed = raw.trim();
		if (!trimmed || /^#{1,6}\s/.test(trimmed) || /^\|/.test(trimmed) || /^<!--/.test(trimmed) || /^(?:-->|--!>)/.test(trimmed)) { flush(); continue; }
		if (independentReviewLine(trimmed)) { flush(); continue; }
		paragraph.push({ line, text: raw });
	}
	flush();
	return { status: findings.length ? "FAIL" : "PASS", normative_sentences: normativeSentences, findings };
}

export function scorePlanMustEnforcers(
	snapshot: { planText?: string | null; stage?: string },
	target: (name: string, fallback: number | boolean) => number | boolean,
	put: (name: string, value: unknown, target: unknown, status: "PASS" | "FAIL" | "UNKNOWN" | "NOT_APPLICABLE", evidence?: Record<string, unknown>) => void,
): void {
	if (snapshot.stage?.toLowerCase() === "build") {
		put("plan_must_enforcer", null, target("plan_must_enforcer", true), "NOT_APPLICABLE", { stage: "build" });
		return;
	}
	if (snapshot.planText === undefined) return;
	if (snapshot.planText === null) {
		put("plan_must_enforcer", null, target("plan_must_enforcer", true), "UNKNOWN", { reason: "plan text unavailable" });
		return;
	}
	const report = checkPlanMustEnforcers(snapshot.planText);
	put("plan_must_enforcer", { normative_sentences: report.normative_sentences, findings: report.findings.length }, target("plan_must_enforcer", true),
		report.status === "PASS" ? "PASS" : "FAIL", { findings: report.findings });
}

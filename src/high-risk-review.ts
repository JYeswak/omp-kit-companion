// GATEAPPROVE1 (ompkit-nh3nv): a HIGH-risk bead needs a second, fresh non-author
// APPROVE before it lands. Runner: tests/pipeline/gate-approval.test.run.ts
export interface HighRiskPatterns {
	gates: string[];
	authority: string[];
}

export interface HighRiskClass {
	hit: boolean;
	matched: string[];
}

import { PipelineRefusal } from "./bead-pipeline.ts";

/** Second-review chain: a same-run encoding, never a PipelineState. */
export interface SecondReviewChain {
	mode: "off" | "flag";
	flag: boolean;
	reviewedBy: string | null;
	checkedBy: string | null;
}

export interface SecondReviewOpen {
	mode: "off" | "flag";
	flag: boolean;
	now: string;
	reviewer: string;
}

export interface SecondReviewAccept {
	reviewedBy: string | null;
	builder: string;
	firstReviewer: string;
	seat: string;
}

/**
 * Parse config/high-risk-paths.toml. Data, not judgment: the list is committed
 * and reviewed. A missing schema_version, an unknown pattern group, or an
 * unquoted entry is refused so an empty list can never silently un-tax a gate.
 */
export function highRiskPatterns(toml: string): HighRiskPatterns {
	const lines = toml.split("\n");
	let schema: number | null = null;
	let group: "gates" | "authority" | null = null;
	const out: HighRiskPatterns = { gates: [], authority: [] };
	for (const raw of lines) {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) continue;
		const schemaMatch = /^schema_version\s*=\s*(\d+)$/.exec(line);
		if (schemaMatch !== null) {
			schema = Number(schemaMatch[1]);
			continue;
		}
		if (line === "[patterns]") continue;
		const groupMatch = /^(gates|authority)\s*=\s*\[$/.exec(line);
		if (groupMatch !== null) {
			group = groupMatch[1] as "gates" | "authority";
			continue;
		}
		if (/^[a-z_]+\s*=/.test(line) && group === null) {
			throw new PipelineRefusal("HIGH_RISK_BAD_LIST", `config/high-risk-paths.toml: unknown pattern group ${JSON.stringify(line.split("=")[0]?.trim() ?? "")}; allowed: gates, authority`);
		}
		if (line === "]") {
			group = null;
			continue;
		}
		if (group === null) {
			throw new PipelineRefusal("HIGH_RISK_BAD_LIST", `config/high-risk-paths.toml: ${JSON.stringify(line)} is outside a pattern group`);
		}
		const item = /^"([^"]+)",?$/.exec(line);
		if (item === null) throw new PipelineRefusal("HIGH_RISK_BAD_LIST", `config/high-risk-paths.toml: ${JSON.stringify(line)} is not a quoted pattern`);
		out[group].push(item[1] as string);
	}
	if (schema !== 1) throw new PipelineRefusal("HIGH_RISK_BAD_LIST", "config/high-risk-paths.toml: schema_version = 1 is required, so a rewritten list is never read as empty");
	if (out.gates.length === 0 || out.authority.length === 0) throw new PipelineRefusal("HIGH_RISK_BAD_LIST", "config/high-risk-paths.toml: both pattern groups must be non-empty");
	return out;
}

/** Shell-style glob (`*` within a segment, `**` any depth, `?`) against repo-relative paths. */
function globMatch(pattern: string, path: string): boolean {
	const p = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]").replace(/\u0000/g, ".*");
	return new RegExp(`^${p}$`).test(path);
}

/** Every declared pattern that the candidate touched, so a refusal can name the file that made it HIGH. */
export function classifyPaths(patterns: readonly string[], paths: readonly string[]): HighRiskClass {
	const matched = paths.filter((path) => patterns.some((pattern) => globMatch(pattern, path)));
	return { hit: matched.length > 0, matched };
}

export function chain(init: SecondReviewChain): string {
	return JSON.stringify({ secondReview: { mode: init.mode, flag: init.flag, reviewedBy: init.reviewedBy, checkedBy: init.checkedBy } });
}

/**
 * Protection is on when the flag is set OR the recorded mode is already on.
 * Encoding only: the driver decides, and a HIGH bead without a second review is
 * refused at the land station, never parked (every PARKED:* is terminal and
 * serve never resumes it).
 */
export function openChain(chained: string, args: SecondReviewOpen): string {
	const parsed = JSON.parse(chained) as { secondReview: SecondReviewChain };
	// A recorded mode of "flag" keeps the protection on across a resume; only an
	// explicit false flag on a never-flagged chain leaves it closed.
	const required = args.flag || parsed.secondReview.mode === "flag";
	const next: SecondReviewChain = {
		mode: required ? "flag" : "off",
		flag: args.flag,
		reviewedBy: required ? `second review open at ${args.now} for ${args.reviewer}` : null,
		checkedBy: parsed.secondReview.checkedBy,
	};
	return chain(next);
}

/** The second APPROVE must be a fresh label: not the builder, not the first reviewer, not the seat. */
export function acceptSecondReview(chained: string, args: SecondReviewAccept): string {
	const parsed = JSON.parse(chained) as { secondReview: SecondReviewChain };
	const reviewedBy = (args.reviewedBy ?? "").trim();
	if (reviewedBy === "") throw new PipelineRefusal("SECOND_REVIEW_REQUIRED", "a HIGH-risk bead needs a second, fresh non-author APPROVE before it lands; none was recorded");
	if (reviewedBy === args.builder) throw new PipelineRefusal("SECOND_REVIEW_NOT_FRESH", `refusing second review by ${JSON.stringify(reviewedBy)}: it is the builder`);
	if (reviewedBy === args.firstReviewer) throw new PipelineRefusal("SECOND_REVIEW_NOT_FRESH", `refusing second review by ${JSON.stringify(reviewedBy)}: it is the first reviewer, so the review is not independent`);
	if (reviewedBy === args.seat) throw new PipelineRefusal("SECOND_REVIEW_NOT_FRESH", `refusing second review by ${JSON.stringify(reviewedBy)}: role agents are background agents of the seat, never the seat`);
	return chain({ ...parsed.secondReview, checkedBy: reviewedBy });
}

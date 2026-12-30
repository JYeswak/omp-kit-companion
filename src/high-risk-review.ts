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

/** A recorded second approval: who gave it, in which review session and model, for which exact candidate SHA. */
export interface SecondReviewApproval {
	by: string;
	session: string;
	model: string;
	sha: string;
	at: string;
}

 /** Second-review chain: a same-run encoding, never a PipelineState. */
 export interface SecondReviewChain {
 	mode: "off" | "flag";
 	flag: boolean;
 	reviewedBy: string | null;
 	checkedBy: string | null;
 	/** The accepted second approval, when one was recorded for a candidate. */
	approval?: SecondReviewApproval;
	/** Explicit second-reviewer label supplied by the operator (PIPELINE_SECOND_REVIEWER or --second-reviewer). */
	requestedReviewer?: string;
	/** Every (session, sha) pair already accepted: the same session id can never approve two different SHAs. */
	prior?: { session: string; sha: string }[];
 }
 
 export interface SecondReviewOpen {
 	mode: "off" | "flag";
 	flag: boolean;
 	now: string;
 	reviewer: string;
	/** Explicitly supplied second-reviewer label; preserved across a re-open when omitted. */
	requestedReviewer?: string;
 }
 
 export interface SecondReviewAccept {
 	reviewedBy: string | null;
 	builder: string;
 	firstReviewer: string;
 	seat: string;
	/** The session id the approving result file claims. Empty when the file carries none. */
	session?: string | null;
	/** The driver-generated session token for this spawn: the approval's session must echo it. */
	sessionToken?: string | null;
	/** Recorded sessions of the builder and first reviewer result files; empty when those files carry none. */
	builderSession?: string | null;
	reviewerSession?: string | null;
	/** Strict mode: when set, the approval must name this exact candidate SHA. */
	candidateSha?: string;
	/** The SHA the approval record names. */
	approvedSha?: string | null;
	/** The model that ran the approving spawn, recorded on the approval. */
	model?: string | null;
	/** Acceptance timestamp; defaults to now. */
	now?: string;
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
	const requested = (init.requestedReviewer ?? "").trim();
	const base = { mode: init.mode, flag: init.flag, reviewedBy: init.reviewedBy, checkedBy: init.checkedBy, ...(requested === "" ? {} : { requestedReviewer: requested }) };
	if (init.approval === undefined && init.prior === undefined) return JSON.stringify({ secondReview: base });
	return JSON.stringify({ secondReview: { ...base, approval: init.approval ?? null, prior: init.prior ?? [] } });
}

/** The explicit second-reviewer label recorded on the chain, or null when none was supplied. */
export function requestedSecondReviewer(chained: string): string | null {
	const parsed = JSON.parse(chained) as { secondReview: SecondReviewChain };
	const label = (parsed.secondReview.requestedReviewer ?? "").trim();
	return label === "" ? null : label;
}

/** Record the operator-supplied second-reviewer label on an existing chain without inventing an approval. */
export function recordRequestedReviewer(chained: string, label: string): string {
	const parsed = JSON.parse(chained) as { secondReview: SecondReviewChain };
	const trimmed = label.trim();
	return chain({ ...parsed.secondReview, ...(trimmed === "" ? {} : { requestedReviewer: trimmed }) });
}

/** Three fresh second-reviewer labels, never the seat, builder or first reviewer. */
export function freshSecondReviewerCandidates(ledger: { seat: string; bead: string; labels: { builder: string; reviewer: string } }): string[] {
	const taken = new Set([ledger.seat, ledger.labels.builder, ledger.labels.reviewer]);
	const base = `${ledger.seat}-second-reviewer-${ledger.bead}`;
	const out: string[] = [];
	for (let suffix = 1; out.length < 3; suffix += 1) {
		const candidate = suffix === 1 ? base : `${base}-${String(suffix)}`;
		if (!taken.has(candidate)) out.push(candidate);
	}
	return out;
}

/**
 * Open the second-review chain for a HIGH-risk land from explicit operator
 * input: refuse BLOCKED:second-review-required when none is supplied, naming
 * the exact flag, the HIGH-risk paths and three fresh candidate labels.
 */
export function openSecondReviewPlan(chained: string, args: {
	envLabel: string | null;
	now: string;
	reviewer: string;
	candidate: string;
	highPaths: readonly string[];
	seat: string;
	bead: string;
	labels: { builder: string; reviewer: string };
}): { opened: string; supplied: string } {
	const parsed = JSON.parse(chained) as { secondReview: SecondReviewChain };
	const priorApproval = parsed.secondReview.approval ?? null;
	const approvalRevalidates = priorApproval !== null && args.candidate !== "" && priorApproval.sha.toLowerCase() === args.candidate.toLowerCase();
	const supplied = (args.envLabel ?? "").trim() || (requestedSecondReviewer(chained) ?? "") || (approvalRevalidates ? priorApproval.by.trim() : "");
	if (!approvalRevalidates && supplied === "") {
		const candidates = freshSecondReviewerCandidates({ seat: args.seat, bead: args.bead, labels: args.labels });
		throw new PipelineRefusal("BLOCKED:second-review-required", `a HIGH-risk diff is planned on ${args.highPaths.join(", ")}; supply a fresh second reviewer with --second-reviewer LABEL (or PIPELINE_SECOND_REVIEWER=LABEL); fresh candidates: ${candidates.join(", ")}`);
	}
	const opened = openChain(chained, {
		mode: "off", flag: true, now: args.now, reviewer: supplied || args.reviewer,
		...(supplied === "" ? {} : { requestedReviewer: supplied }),
	});
	return { opened, supplied };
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
		// A recorded approval survives a resume's re-open: the next land re-validates it instead of spawning again.
		...(parsed.secondReview.approval === undefined || parsed.secondReview.approval === null ? {} : { approval: parsed.secondReview.approval }),
		...(parsed.secondReview.prior === undefined ? {} : { prior: parsed.secondReview.prior }),
		...((args.requestedReviewer ?? parsed.secondReview.requestedReviewer ?? "").trim() === "" ? {} : { requestedReviewer: (args.requestedReviewer ?? parsed.secondReview.requestedReviewer ?? "").trim() }),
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
	// Label-only callers (the parent's tests) stop here. A candidate-bound call
	// additionally proves the session is fresh and the SHA is the candidate.
	if (args.candidateSha === undefined) return chain({ ...parsed.secondReview, checkedBy: reviewedBy });
	const candidate = args.candidateSha.trim();
	const approved = (args.approvedSha ?? "").trim();
	if (!/^[0-9a-f]{7,64}$/i.test(approved) || !candidate.toLowerCase().startsWith(approved.toLowerCase())) {
		throw new PipelineRefusal("SECOND_REVIEW_WRONG_SHA", `refusing second review by ${JSON.stringify(reviewedBy)}: it names ${JSON.stringify(approved === "" ? "no commit" : approved)}, not the candidate ${candidate.slice(0, 12)}`);
	}
	const claimed = (args.session ?? "").trim();
	const token = (args.sessionToken ?? "").trim();
	if (token !== "") {
		// Spawn path: a token was minted for this spawn, so only its exact
		// echo authorizes. A result that omits the session is refused, never
		// stamped with the driver's token: failing open would let a
		// hand-written result file pass the session check. The token is a
		// single-use bearer: the refusal names only its prefix, never the
		// full value.
		if (claimed !== token) {
			throw new PipelineRefusal("SECOND_REVIEW_SESSION_MISMATCH", claimed === "" ? `refusing second review by ${JSON.stringify(reviewedBy)}: its result states no session, not the session this spawn minted (${JSON.stringify(token.slice(0, 8))}...)` : `refusing second review by ${JSON.stringify(reviewedBy)}: its result claims session ${JSON.stringify(claimed)}, not the session this spawn minted (${JSON.stringify(token.slice(0, 8))}...)`);
		}
	}
	// Resume path: no token was minted, so the recorded session stands on
	// its own and must be non-empty.
	const effective = claimed !== "" ? claimed : token;
	if (effective === "") throw new PipelineRefusal("SECOND_REVIEW_NO_SESSION", `refusing second review by ${JSON.stringify(reviewedBy)}: no review session is recorded on it`);
	for (const other of [args.builderSession, args.reviewerSession]) {
		const seen = (other ?? "").trim();
		if (seen !== "" && seen === effective) {
			throw new PipelineRefusal("SECOND_REVIEW_SAME_SESSION", `refusing second review by ${JSON.stringify(reviewedBy)}: its session is the same session that already reviewed, so the review is not independent`);
		}
	}
	const prior = parsed.secondReview.prior ?? [];
	if (prior.some((entry) => entry.session === effective && entry.sha.toLowerCase() !== candidate.toLowerCase())) {
		throw new PipelineRefusal("SECOND_REVIEW_SESSION_REUSED", `refusing second review by ${JSON.stringify(reviewedBy)}: its session already approved a different commit, so one session cannot approve two SHAs`);
	}
	const approval: SecondReviewApproval = {
		by: reviewedBy,
		session: effective,
		model: (args.model ?? "").trim(),
		sha: candidate,
		at: args.now ?? new Date().toISOString(),
	};
	const nextPrior = prior.some((entry) => entry.session === effective && entry.sha.toLowerCase() === candidate.toLowerCase())
		? prior
		: [...prior, { session: effective, sha: candidate }];
	return chain({ ...parsed.secondReview, checkedBy: reviewedBy, approval, prior: nextPrior });
}

/**
 * Close-time gate check for a HIGH-risk bead: the passing min_reviewers verdict
 * for closed must come from the recorded second reviewer, reported by the seat.
 * Returns the refusal detail, or null when the rows satisfy the check. A
 * hand-recorded row from any other label or actor is a forgery, never an approval.
 */
export function secondReviewGateProblem(rows: unknown, expected: { provider: string; seat: string }): string | null {
	const list: unknown[] = Array.isArray(rows) ? rows : [];
	const isRow = (row: unknown): row is Record<string, unknown> => row !== null && typeof row === "object";
	const passing = list.filter(isRow).filter((row) =>
		row["gate"] === "min_reviewers" && row["passed"] === true && row["to_status"] === "closed");
	const match = passing.find((row) => row["provider"] === expected.provider);
	if (match === undefined) {
		const others = passing
			.map((row) => row["provider"])
			.filter((provider): provider is string => typeof provider === "string" && provider !== "");
		return others.length > 0
			? `SECOND_REVIEW_GATE_FORGED: a passed min_reviewers verdict for closed names ${others.map((provider) => JSON.stringify(provider)).join(", ")}, not the recorded second reviewer ${JSON.stringify(expected.provider)}; refusing a hand-recorded approval`
			: `SECOND_REVIEW_GATE_FORGED: gate list shows no passed min_reviewers verdict from the recorded second reviewer ${JSON.stringify(expected.provider)}; refusing close`;
	}
	const actor = match["actor"];
	if (typeof actor === "string" && actor !== "" && actor !== expected.seat) {
		return `SECOND_REVIEW_GATE_FORGED: the second-review verdict for closed was recorded by ${JSON.stringify(actor)}, not the seat ${JSON.stringify(expected.seat)}; refusing a hand-recorded approval`;
	}
	return null;
}

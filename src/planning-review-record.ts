import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PresentationResult } from "./output.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { isSlug } from "./planning-convert.ts";

export type ReviewRecordDelivery =
	| { kind: "independent" }
	| { kind: "release"; integration: string; release: string; optional: string[] };

export type PlanningReviewRecordOptions = {
	reviewer: string;
	author?: string;
	evidence: string;
	elapsedMinutes: number;
	budgetMinutes: number;
	openObjections: string[];
	marginalValue: string;
	delivery: ReviewRecordDelivery;
	out?: string;
	cwd: string;
};

const MAX_EVIDENCE_BYTES = 1 << 20;

function refusal(code: string, message: string, remediation: string): PresentationResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

/** Split one --open-objections value: a JSON array, or comma/newline separated items. */
export function parseOpenObjections(raw: string): string[] | null {
	const trimmed = raw.trim();
	if (trimmed.startsWith("[")) {
		let value: unknown;
		try {
			value = JSON.parse(trimmed);
		} catch {
			return null;
		}
		if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) return null;
		return (value as string[]).map((item) => item.trim());
	}
	return trimmed
		.split(/[\n,]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

/** Merge every --open-objections occurrence (the flag parser joins repeats with "\n"). */
export function collectOpenObjections(raw: string | undefined): string[] | null {
	if (raw === undefined) return [];
	const collected: string[] = [];
	for (const chunk of raw.split("\n")) {
		if (!chunk.trim()) continue;
		const parsed = parseOpenObjections(chunk);
		if (parsed === null) return null;
		collected.push(...parsed);
	}
	return collected;
}

/** Split one --optional value: comma/newline separated slugs. */
export function parseOptionalSlugs(raw: string): string[] {
	return raw
		.split(/[\n,]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

export function runPlanningReviewRecord(options: PlanningReviewRecordOptions): PresentationResult {
	const reviewer = options.reviewer.trim();
	if (!reviewer) return refusal("INVALID_FLAG", "--reviewer requires a non-empty name", "Pass --reviewer with the name of the reviewer.");
	const author = options.author?.trim() || undefined;
	const evidenceInput = options.evidence.trim();
	if (!evidenceInput) return refusal("INVALID_FLAG", "--evidence requires a non-empty file path", "Pass --evidence with the path of the review evidence file.");
	if (!Number.isFinite(options.elapsedMinutes) || options.elapsedMinutes < 0)
		return refusal("INVALID_FLAG", "--elapsed-minutes requires a number >= 0", "Pass --elapsed-minutes with the minutes spent on the review.");
	if (!Number.isFinite(options.budgetMinutes) || options.budgetMinutes <= 0)
		return refusal("INVALID_FLAG", "--budget-minutes requires a number > 0", "Pass --budget-minutes with the review time budget in minutes.");
	const marginalValue = options.marginalValue.trim();
	if (!marginalValue) return refusal("INVALID_FLAG", "--marginal-value requires non-empty text", "Pass --marginal-value with what this review added.");
	for (const objection of options.openObjections) {
		if (!objection.trim())
			return refusal("INVALID_FLAG", "--open-objections holds an empty objection", "Pass each material objection as a non-empty string.");
	}
	const evidencePath = resolve(options.cwd, evidenceInput);
	let evidenceSize = 0;
	try {
		if (!statSync(evidencePath).isFile()) throw new Error("not a file");
		evidenceSize = statSync(evidencePath).size;
	} catch {
		return refusal("REVIEW_EVIDENCE_UNREADABLE", `Cannot read review evidence at ${evidencePath}`, "Pass --evidence with the path of a readable evidence file.");
	}
	if (evidenceSize > MAX_EVIDENCE_BYTES)
		return refusal("REVIEW_EVIDENCE_TOO_LARGE", `Review evidence at ${evidencePath} is larger than ${MAX_EVIDENCE_BYTES} bytes`, "Point --evidence at the review evidence file, not a plan or log.");
	try {
		readFileSync(evidencePath, "utf8");
	} catch {
		return refusal("REVIEW_EVIDENCE_UNREADABLE", `Cannot read review evidence at ${evidencePath}`, "Pass --evidence with the path of a readable evidence file.");
	}
	const delivery = options.delivery;
	if (delivery.kind === "release") {
		if (!isSlug(delivery.integration) || !isSlug(delivery.release) || delivery.integration === delivery.release)
			return refusal("INVALID_FLAG", "--integration and --release require distinct slugs", "Pass --delivery release with distinct --integration and --release slugs.");
		if (new Set(delivery.optional).size !== delivery.optional.length || delivery.optional.some((slug) => !isSlug(slug) || slug === delivery.integration || slug === delivery.release))
			return refusal("INVALID_FLAG", "--optional requires distinct slugs outside --integration and --release", "Pass --optional with comma-separated slugs distinct from the integration and release slugs.");
	}
	const record: Record<string, unknown> = {
		reviewer,
		evidence: evidenceInput,
		elapsed_minutes: options.elapsedMinutes,
		budget_minutes: options.budgetMinutes,
		open_objections: options.openObjections,
		marginal_value: marginalValue,
		...(author === undefined ? {} : { author }),
		delivery: delivery.kind === "independent" ? { kind: "independent" } : { kind: "release", integration: delivery.integration, release: delivery.release, optional: delivery.optional },
	};
	const line = `Planning-Review: ${JSON.stringify(record)}`;
	if (options.out !== undefined) {
		const outTrimmed = options.out.trim();
		if (!outTrimmed) return refusal("INVALID_FLAG", "--out requires a non-empty file path", "Pass --out with the file that should receive the Planning-Review line.");
		const outPath = resolve(options.cwd, outTrimmed);
		if (existsSync(outPath))
			return refusal("INVALID_FLAG", `--out refuses to overwrite ${outPath}`, "Pass a new --out path or remove the existing file first.");
		try {
			writeFileSync(outPath, `${line}\n`);
		} catch {
			return refusal("REVIEW_RECORD_UNWRITABLE", `Cannot write the review record to ${outPath}`, "Pass --out with a writable file path.");
		}
	}
	return {
		code: 0,
		data: { kind: "planning-review-record", line, text: line, record },
		errors: [],
		verification: "PERFORMED",
	};
}

export function planningReviewCommand(request: ParsedCommand): CliResult {
	if (request.argument !== "record")
		return refusal("INVALID_ARGUMENT", "Use `planning review record --reviewer NAME --evidence FILE --elapsed-minutes N --budget-minutes N --marginal-value TEXT`", "Run `omp-kit help planning review` for the exact grammar.");
	const reviewer = request.flags.get("--reviewer");
	const evidence = request.flags.get("--evidence");
	const elapsedRaw = request.flags.get("--elapsed-minutes");
	const budgetRaw = request.flags.get("--budget-minutes");
	const marginalValue = request.flags.get("--marginal-value");
	const author = request.flags.get("--author");
	const deliveryRaw = request.flags.get("--delivery") ?? "independent";
	const integration = request.flags.get("--integration");
	const release = request.flags.get("--release");
	const optionalRaw = request.flags.get("--optional");
	const out = request.flags.get("--out");
	if (typeof reviewer !== "string" || !reviewer.trim())
		return refusal("INVALID_FLAG", "--reviewer requires a non-empty name", "Use omp-kit planning review record --reviewer NAME --evidence FILE --elapsed-minutes N --budget-minutes N --marginal-value TEXT.");
	if (typeof evidence !== "string" || !evidence.trim())
		return refusal("INVALID_FLAG", "--evidence requires a non-empty file path", "Use omp-kit planning review record --reviewer NAME --evidence FILE --elapsed-minutes N --budget-minutes N --marginal-value TEXT.");
	if (typeof marginalValue !== "string" || !marginalValue.trim())
		return refusal("INVALID_FLAG", "--marginal-value requires non-empty text", "Use omp-kit planning review record --reviewer NAME --evidence FILE --elapsed-minutes N --budget-minutes N --marginal-value TEXT.");
	const elapsedMinutes = typeof elapsedRaw === "string" ? Number(elapsedRaw) : NaN;
	const budgetMinutes = typeof budgetRaw === "string" ? Number(budgetRaw) : NaN;
	if (typeof elapsedRaw !== "string" || !elapsedRaw.trim() || !Number.isFinite(elapsedMinutes))
		return refusal("INVALID_FLAG", "--elapsed-minutes requires a number >= 0", "Pass --elapsed-minutes with the minutes spent on the review.");
	if (typeof budgetRaw !== "string" || !budgetRaw.trim() || !Number.isFinite(budgetMinutes))
		return refusal("INVALID_FLAG", "--budget-minutes requires a number > 0", "Pass --budget-minutes with the review time budget in minutes.");
	const objectionsRaw = request.flags.get("--open-objections");
	const openObjections = collectOpenObjections(typeof objectionsRaw === "string" ? objectionsRaw : undefined);
	if (openObjections === null)
		return refusal("INVALID_FLAG", "--open-objections requires a JSON array or comma-separated objections", "Pass one objection per --open-objections flag, a JSON array, or comma-separated items.");
	if (typeof deliveryRaw !== "string" || (deliveryRaw !== "independent" && deliveryRaw !== "release"))
		return refusal("INVALID_FLAG", "--delivery requires independent or release", "Pass --delivery independent, or --delivery release with --integration and --release.");
	if (deliveryRaw === "independent" && (integration !== undefined || release !== undefined || optionalRaw !== undefined))
		return refusal("INVALID_FLAG", "--integration, --release and --optional are valid only with --delivery release", "Pass --delivery release with --integration and --release, or drop the release flags.");
	let delivery: { kind: "independent" } | { kind: "release"; integration: string; release: string; optional: string[] } = { kind: "independent" };
	if (deliveryRaw === "release") {
		if (typeof integration !== "string" || !integration.trim() || typeof release !== "string" || !release.trim())
			return refusal("INVALID_FLAG", "--delivery release requires --integration and --release", "Pass --delivery release --integration SLUG --release SLUG with distinct slugs.");
		const optional = typeof optionalRaw === "string" ? parseOptionalSlugs(optionalRaw) : [];
		delivery = { kind: "release", integration: integration.trim(), release: release.trim(), optional };
	}
	if (typeof author === "string" && !author.trim())
		return refusal("INVALID_FLAG", "--author requires a non-empty name", "Pass --author with the plan author name, or omit it.");
	if (out !== undefined && (typeof out !== "string" || !out.trim()))
		return refusal("INVALID_FLAG", "--out requires a non-empty file path", "Pass --out with the file that should receive the Planning-Review line.");
	return runPlanningReviewRecord({
		reviewer, evidence, elapsedMinutes, budgetMinutes, openObjections, marginalValue: marginalValue as string, delivery,
		...(typeof author === "string" ? { author } : {}), ...(typeof out === "string" ? { out } : {}), cwd: process.cwd(),
	});
}

export function planningReviewSubcommand(dataSchema: DataSchema): Command {
	return {
		name: "review", description: "Record one Planning-Review line from flags and an evidence file; never hand-type the JSON", usage: "planning review record --reviewer NAME --evidence FILE --elapsed-minutes N --budget-minutes N --marginal-value TEXT [--author NAME] [--open-objections OBJECTION ...] [--delivery independent|release --integration SLUG --release SLUG [--optional SLUG,...]] [--out FILE] [--json]", argument: "record", flags: [
			{ name: "--reviewer", value: "NAME", description: "Reviewer name recorded on the review line" },
			{ name: "--author", value: "NAME", description: "Plan author; recorded so self-review stays detectable" },
			{ name: "--evidence", value: "FILE", description: "Review evidence file; must exist and be readable" },
			{ name: "--elapsed-minutes", value: "N", description: "Minutes spent on the review; must be >= 0" },
			{ name: "--budget-minutes", value: "N", description: "Review time budget in minutes; must be > 0" },
			{ name: "--open-objections", value: "OBJECTION", repeatable: true, description: "One material objection per flag; each flag also accepts a JSON array or comma-separated items" },
			{ name: "--marginal-value", value: "TEXT", description: "What this review added beyond the previous state" },
			{ name: "--delivery", value: "KIND", description: "Delivery kind: independent, or release with --integration/--release" },
			{ name: "--integration", value: "SLUG", description: "With --delivery release: the integration bead slug" },
			{ name: "--release", value: "SLUG", description: "With --delivery release: the release bead slug, distinct from --integration" },
			{ name: "--optional", value: "SLUG,...", repeatable: true, description: "With --delivery release: optional slugs, distinct from the integration and release slugs" },
			{ name: "--out", value: "FILE", description: "Write the Planning-Review line to FILE; refuses to overwrite" },
		], example: "omp-kit planning review record --reviewer FixtureReviewer --evidence review.md --elapsed-minutes 1 --budget-minutes 3 --marginal-value \"Checked the oracles.\" --json", runnable: false, dataSchema };
}

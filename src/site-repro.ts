/** REPRO1 Wave 1 (ompkit-ldla75.4): the local `omp-kit site repro` dispatcher slice.
 *
 * The dispatcher runs the Annus build, serve and parity-compare stage contracts in order.
 * A refused stage stops the run: later stages are never called and the outcome names
 * STAGE_EXECUTED_AFTER_REFUSAL. A stage receipt is bound to the requested mode; a receipt
 * for another mode yields MODE_RECEIPT_MISMATCH instead of being accepted.
 * Stage contracts are injected, so this slice uses fixture stages and owns no real build or upload.
 */
import type { CliResult, ParsedCommand } from "./cli.ts";

export const SITE_REPRO_STAGES = ["build", "serve", "parity-compare"] as const;
export type SiteReproStage = (typeof SITE_REPRO_STAGES)[number];
export type SiteReproMode = "local" | "replica" | "branded";
export const SITE_REPRO_MODES: readonly SiteReproMode[] = ["local", "replica", "branded"];

export interface SiteReproStageReceipt {
	readonly stage: SiteReproStage;
	readonly mode: SiteReproMode;
	readonly ok: boolean;
	readonly code?: string;
	readonly detail?: string;
}

export interface SiteReproStageContext {
	readonly site: string;
	readonly mode: SiteReproMode;
	/** Receipts for the stages that already passed, in execution order. */
	readonly prior: readonly SiteReproStageReceipt[];
}

export type SiteReproStageContract = (context: SiteReproStageContext) =>
	SiteReproStageReceipt | Promise<SiteReproStageReceipt>;

export type SiteReproStages = Record<SiteReproStage, SiteReproStageContract>;

export type SiteReproRefusalCode = "STAGE_EXECUTED_AFTER_REFUSAL" | "MODE_RECEIPT_MISMATCH";

export interface SiteReproRefusal {
	readonly code: SiteReproRefusalCode;
	readonly stage: SiteReproStage | null;
	readonly detail: string;
}

export interface SiteReproReceipt {
	readonly schema: "site-repro-receipt.v1";
	readonly site: string;
	readonly mode: SiteReproMode;
	readonly stages: readonly SiteReproStageReceipt[];
}

export interface SiteReproDispatchOptions {
	readonly site: string;
	readonly mode?: SiteReproMode;
	readonly stages: SiteReproStages;
}

export interface SiteReproOutcome {
	readonly ok: boolean;
	readonly site: string;
	readonly mode: SiteReproMode;
	readonly stages: readonly SiteReproStageReceipt[];
	readonly blocked: readonly SiteReproStage[];
	readonly refusal: SiteReproRefusal | null;
	readonly receipt: SiteReproReceipt | null;
}

export function isSiteReproMode(value: unknown): value is SiteReproMode {
	return value === "local" || value === "replica" || value === "branded";
}

/** A receipt is accepted only for the mode that issued it. */
export function receiptModeRefusal(
	receipt: { readonly mode?: unknown },
	expectedMode: SiteReproMode,
	stage: SiteReproStage | null = null,
): SiteReproRefusal | null {
	if (receipt.mode === expectedMode) return null;
	return {
		code: "MODE_RECEIPT_MISMATCH",
		stage,
		detail: `receipt mode ${String(receipt.mode)} does not match requested mode ${expectedMode}`,
	};
}

/** Validate a completed mode-bound receipt at the caller boundary. */
export function verifySiteReproReceipt(
	receipt: SiteReproReceipt,
	expectedMode: SiteReproMode,
): SiteReproRefusal | null {
	return receiptModeRefusal(receipt, expectedMode);
}

function stopped(
	base: Pick<SiteReproOutcome, "site" | "mode" | "stages">,
	index: number,
	refusal: SiteReproRefusal,
): SiteReproOutcome {
	return {
		ok: false,
		site: base.site,
		mode: base.mode,
		stages: base.stages,
		blocked: SITE_REPRO_STAGES.slice(index + 1),
		refusal,
		receipt: null,
	};
}

export async function dispatchSiteRepro(options: SiteReproDispatchOptions): Promise<SiteReproOutcome> {
	const mode = options.mode ?? "local";
	const site = options.site;
	const executed: SiteReproStageReceipt[] = [];
	for (let index = 0; index < SITE_REPRO_STAGES.length; index += 1) {
		const stage = SITE_REPRO_STAGES[index]!;
		const receipt = await options.stages[stage]({ site, mode, prior: [...executed] });
		executed.push(receipt);
		const modeRefusal = receiptModeRefusal(receipt, mode, stage);
		if (modeRefusal) return stopped({ site, mode, stages: executed }, index, modeRefusal);
		if (!receipt.ok) {
			return stopped({ site, mode, stages: executed }, index, {
				code: "STAGE_EXECUTED_AFTER_REFUSAL",
				stage,
				detail: `stage ${stage} refused${receipt.code ? ` with ${receipt.code}` : ""}; later stages were not executed`,
			});
		}
	}
	return {
		ok: true,
		site,
		mode,
		stages: executed,
		blocked: [],
		refusal: null,
		receipt: { schema: "site-repro-receipt.v1", site, mode, stages: executed },
	};
}

function requestedMode(flags: ParsedCommand["flags"]): SiteReproMode | null {
	const explicit = flags.get("--mode");
	if (explicit !== undefined) return typeof explicit === "string" && isSiteReproMode(explicit) ? explicit : null;
	if (flags.has("--brand")) return "branded";
	if (flags.has("--preview")) return "replica";
	return "local";
}

function refusalResult(code: string, text: string, exit: 1 | 2): CliResult {
	return { code: exit, data: { overall: "REFUSED", code, text }, verification: "NOT_RUN" };
}

/** The `omp-kit site repro <site> [--mode local|replica|branded] [--preview] [--brand NAME]` handler.
 * The registry wiring and grammar entry arrive in a later wave; it supplies the real stage contracts. */
export async function siteReproCommand(request: ParsedCommand, stages: SiteReproStages): Promise<CliResult> {
	const [site] = (request.argument ?? "").trim().split(/\s+/).filter(Boolean);
	if (!site) return refusalResult("SITE_REPRO_ARGS", "site repro needs <site>", 2);
	const mode = requestedMode(request.flags);
	if (mode === null) return refusalResult("SITE_REPRO_MODE", "site repro --mode must be local, replica or branded", 2);
	const outcome = await dispatchSiteRepro({ site, mode, stages });
	if (!outcome.ok) {
		const refusal = outcome.refusal!;
		return {
			code: 1,
			data: {
				overall: "REFUSED",
				code: refusal.code,
				text: refusal.detail,
				site: outcome.site,
				mode: outcome.mode,
				refusal_stage: refusal.stage,
				stages: outcome.stages,
				blocked: outcome.blocked,
				receipt: outcome.receipt,
			},
			verification: "PERFORMED",
		};
	}
	return {
		code: 0,
		data: {
			overall: "SITE_REPRO_DISPATCHED",
			code: null,
			text: `site repro dispatched build, serve and parity-compare for ${outcome.site} in ${outcome.mode} mode`,
			site: outcome.site,
			mode: outcome.mode,
			stages: outcome.stages,
			blocked: outcome.blocked,
			receipt: outcome.receipt,
		},
		verification: "PERFORMED",
	};
}

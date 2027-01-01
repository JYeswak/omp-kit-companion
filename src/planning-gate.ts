/** Read-only plan gate evaluation shared by `omp-kit planning gate` and the claim path. */
import { resolve } from "node:path";
import type { PresentationResult } from "./output.ts";
import { evaluatePlanGate } from "./plan-gate.ts";
import { loadPlanningScoreConfig, loadRepoPlanConfig } from "./planning-score.ts";

export type PlanningGateOptions = {
	kitRoot: string;
	repo: string;
	beadId?: string;
	externalRef?: string;
	seat?: string;
	home?: string;
};

function refused(code: string, error: unknown): PresentationResult {
	const message = error instanceof Error ? error.message : String(error);
	return { code: 0, data: { configured: true, ok: false, reasons: [code],
		detail: `plan gate refused: reasons: ${code} (${message})` }, verification: "PERFORMED" };
}

export function runPlanningGate(options: PlanningGateOptions): PresentationResult {
	const repo = resolve(options.repo);
	const home = options.home ?? process.env.HOME ?? "";
	const commands = ["omp-kit planning gate --repo PATH"];
	let cfg;
	try {
		cfg = loadRepoPlanConfig(repo, home);
	} catch (error) {
		return refused("PLAN_CONFIG_INVALID", error);
	}
	if (cfg === null)
		return { code: 0, data: { configured: false, ok: true, reasons: [], detail: "" }, commands, verification: "PERFORMED" };
	let tuning;
	try {
		tuning = loadPlanningScoreConfig(resolve(options.kitRoot), repo, home).tuning;
	} catch (error) {
		return refused("SCORER_UNAVAILABLE", error);
	}
	const evaluation = evaluatePlanGate({ repoRoot: repo, mission: cfg.mission, planPath: cfg.planPath,
		beadExternalRef: options.externalRef ?? null, beadId: options.beadId ?? null,
		seat: options.seat ?? "", tuning });
	return { code: 0, data: { configured: true, ok: evaluation.ok, reasons: evaluation.reasons, detail: evaluation.detail },
		commands, verification: "PERFORMED" };
}

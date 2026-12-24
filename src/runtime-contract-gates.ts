// src/runtime-contract-gates.ts — RUNTIMECONTRACT1 thin integration seam.
//
// The matcher in runtime-contract.ts stays the single implementation; this module holds the
// call-shape conversion for plan conversion, conveyor admission and land so the already over-cap
// pipeline modules gain only call sites, never logic.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRepoPlanConfig, type PlanConfigEntry } from "./planning-score.ts";
import {
	checkPathsAgainstContract,
	checkPlanRuntimeContract,
	readRuntimeContractSidecar,
	validateRuntimeContract,
	RUNTIME_CONTRACT_BUDGET_MS,
	type RuntimeContractCheck,
} from "./runtime-contract.ts";

export type PlanRuntimeGate = { ok: true } | { ok: false; code: string; message: string };
export type AdmissionRuntimeGate = { ok: true; warning?: string } | { ok: false; detail: string };
export type LandRuntimeGate = { code: string; detail: string; remediation: string };

/** Plan conversion (strict) and plan admission (transition) gate over one plan source. */
export function planRuntimeGate(source: string, repoRoot: string, mission: string, strict: boolean): PlanRuntimeGate {
	const check = checkPlanRuntimeContract(source, { repoRoot, mission, strict });
	if (check.status === "valid" || (!strict && check.status === "missing")) return { ok: true };
	const first = check.issues[0];
	return {
		ok: false,
		code: first?.code ?? "RUNTIME_CONTRACT_MISSING",
		message: [first?.message ?? "the plan has no machine-readable runtime contract", first?.fix]
			.filter((part): part is string => typeof part === "string" && part !== "").join(" "),
	};
}

export type PlanAdmissionRuntime = { ok: true; warning?: string } | { ok: false; diagnostics: { code: string; message: string }[] };
/** Plan admission (`planning convert --admit`, `project-add`): invalid -> FAIL issues; missing -> transition warning. */
export function planAdmissionRuntimeGate(source: string, repoRoot: string, mission: string): PlanAdmissionRuntime {
	const check = checkPlanRuntimeContract(source, { repoRoot, mission, strict: false });
	if (check.status === "invalid")
		return { ok: false, diagnostics: check.issues.map((entry) => ({ code: entry.code, message: `${entry.message} ${entry.fix}` })) };
	if (check.status === "missing")
		return { ok: true, warning: "runtime contract: plan has no omp.runtime-contract.v1 block; transition warning until Joshua fixes the exception classes" };
	return { ok: true };
}

function repoContract(repoRoot: string, planConfig: PlanConfigEntry | null): RuntimeContractCheck | null {
	if (planConfig !== null) {
		let source: string | null = null;
		try {
			source = readFileSync(join(repoRoot, planConfig.planPath), "utf8");
		} catch {
			source = null;
		}
		if (source !== null) return checkPlanRuntimeContract(source, { repoRoot, mission: planConfig.mission, strict: false });
	}
	const sidecar = readRuntimeContractSidecar(repoRoot);
	return sidecar === null ? null : validateRuntimeContract(sidecar.raw, { repoRoot, mission: planConfig?.mission ?? "" });
}

/** The conveyor admission gate: invalid contract or declared path refused; no block only warned. */
export function admissionRuntimeRefusal(
	repoRoot: string,
	planConfig: PlanConfigEntry | null,
	paths: readonly string[],
): AdmissionRuntimeGate {
	const check = repoContract(repoRoot, planConfig);
	if (check === null || check.status === "missing")
		return { ok: true, warning: "runtime contract: no foundations block (transition warning; admission proceeds)" };
	if (check.status === "invalid") {
		const first = check.issues[0]!;
		return { ok: false, detail: `BLOCKED:runtime-contract: ${first.message} Fix: ${first.fix}` };
	}
	if (paths.length > 0) {
		const result = checkPathsAgainstContract(check.contract!, paths, { budgetMs: RUNTIME_CONTRACT_BUDGET_MS });
		if (result.violations.length > 0) return { ok: false, detail: result.violations[0]!.fix };
		if (result.budget_exceeded) return { ok: false, detail: "BLOCKED:runtime-contract: the shared path matcher exceeded its 1000 ms budget" };
	}
	return { ok: true };
}

/** The land gate: checks the candidate's new/modified product files with the same matcher. */
export function landRuntimeRefusal(repoRoot: string, paths: readonly string[]): LandRuntimeGate | null {
	let planConfig: PlanConfigEntry | null = null;
	try {
		planConfig = loadRepoPlanConfig(repoRoot);
	} catch {
		planConfig = null;
	}
	const check = repoContract(repoRoot, planConfig);
	if (check === null || check.status === "missing") {
		console.error("omp-kit land: runtime contract: no foundations block (transition warning; land proceeds)");
		return null;
	}
	if (check.status === "invalid") {
		const first = check.issues[0]!;
		return { code: "LAND_RUNTIME_CONTRACT", detail: `BLOCKED:runtime-contract: ${first.message}`, remediation: `${first.fix} Nothing was published.` };
	}
	const result = checkPathsAgainstContract(check.contract!, paths, { budgetMs: RUNTIME_CONTRACT_BUDGET_MS });
	if (result.violations.length > 0)
		return { code: "LAND_RUNTIME_CONTRACT", detail: result.violations[0]!.fix, remediation: "Fix the runtime contract for this file or convert it, and land again; nothing was published." };
	if (result.budget_exceeded)
		return { code: "LAND_RUNTIME_CONTRACT_BUDGET", detail: "BLOCKED:runtime-contract: the shared path matcher exceeded its 1000 ms budget", remediation: "Reduce the candidate path count or repair the matcher; nothing was published." };
	return null;
}

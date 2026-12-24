// FRESHREPO1 (ompkit-rhy9.31): a repo with no plan config and nothing scored is a
// fresh repo, not a refusal. Kept beside planning-score.ts so that module's
// line ceiling holds; malformed configs throw in loadPlanConfig and stay fail-closed here.
import { record } from "./mcp-sources.ts";
import { stringValue } from "./planning-end-state.ts";
import type { MissionScore } from "./planning-score.ts";

const FRESH_REASONS: Record<string, true> = {
	"No planning mission commits or configured mission were found": true,
	"Repository or tracker history is unreadable": true,
};

export type FreshRepoCheck = {
	fleet: boolean;
	record: boolean;
	overall: MissionScore;
	rows: readonly MissionScore[];
	target: { repo: string; override: string | null } | null;
	loadConfig: (repo: string, override: string | null) => unknown | null;
};

/** Complete score text for the fresh-repo case (rc 0 NOT_APPLICABLE); null keeps normal scoring. */
export function freshRepoText(input: FreshRepoCheck): string | null {
	if (input.fleet || input.record) return null;
	if (input.overall.status !== "UNKNOWN" || input.rows.length === 0 || !input.rows.every((row) => row.status === "UNKNOWN")) return null;
	const target = input.target;
	if (target === null) return null;
	let configured: unknown = null;
	let configFailed = false;
	try { configured = input.loadConfig(target.repo, target.override); }
	catch { configFailed = true; }
	const allFresh = input.rows.every((row) => Object.values(row.metrics).every((item) => FRESH_REASONS[stringValue(record(item.evidence) ? item.evidence.reason : undefined) ?? ""] === true));
	if (configFailed || configured !== null || !allFresh) return null;
	return target.repo + ": no plan yet, next step: write KICKOFF/PLAN, then rerun planning score --repo PATH.\nPlanning score is diagnostic only; it cannot admit a plan.";
}

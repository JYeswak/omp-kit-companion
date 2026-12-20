import { dirname, join } from "node:path";
import { isRecord } from "./type-guards.ts";

export const STAGES = ["no plan", "adopted plan", "plan draft", "in review", "converged", "converted", "beads graded and admitted", "building", "drained", "next plan", "UNKNOWN"] as const;
export type Stage = typeof STAGES[number];
export const STATIONS = ["plan-kickoff", "plan-adopt-config", "plan-adopt", "plan-draft", "plan-review", "plan-convert", "plan-admit", "plan-build", "plan-drained", "plan-next", "dag-repair", "finish", "grade", "rework", "claim", "research", "publish", "inbox", "dispose"] as const;
export type Station = typeof STATIONS[number];
export type Fact = "repo" | "plan" | "tracker" | "adoption" | "kickoff" | "reviews" | "dry_run" | "admission" | "ledgers" | "next_kickoff" | "land_route" | "seat" | "git" | "ready" | "bead_readback" | "live_boxes";
export type StageFact = { name: Fact; source: string; value: unknown; at: string; status: "KNOWN" | "UNKNOWN" };
export type Action = { station: Station; why: string; commands: [string]; completion: string; required_facts: Fact[]; live_box: number | null; bead?: string };
export type LandRoute = { ci_mode: "github" | "none"; land_route: "pr-ci" | "exact-parent-no-ci"; decision_path: string | null; decision_id: string | null; conveyor_available: boolean };
export type Scope = { missions: string[]; scope_labels: string[]; open: number; closed: number; deferred: number; ids: string[] };
export type Row = Record<string, unknown> & { id: string; status: string };
export type PlanningFacts = { path: string; sha: string; mission: string; missions: string[]; labels: string[]; reviews: string | null; explicitScope: boolean; land: LandRoute | null };
export type StageInputs = {
	repo: string;
	trackerRoot: string;
	plan: PlanningFacts | null;
	rows: readonly Row[];
	converted: readonly Row[];
	adopted: boolean;
	adoptionCurrent: boolean;
	kickoffValid: boolean;
	reviewCount: number;
	reviewDeclared: boolean;
	reviewValid: boolean;
	dryRunClean: boolean;
	admitted: boolean;
	activeLedger: boolean;
	nextKickoffValid: boolean;
	missing: Fact | null;
};
export type StageDecision = { stage: Stage; fact: Fact; required: Fact[] };

export const terminal = (row: Row) => row.status === "closed" || row.status === "tombstone";
export const active = (row: Row) => row.status === "in_progress" || row.status === "rework";
export const quote = (value: string) => `'${value.split("'").join("'\\''")}'`;
export const shell = (argv: readonly string[]) => argv.map((word, i) => i === 0 ? word : quote(word)).join(" ");
export const isRow = (x: unknown): x is Row => isRecord(x) && typeof x.id === "string" && x.id.length > 0 && typeof x.status === "string" && x.status.length > 0;
export const stringList = (x: unknown): x is string[] => Array.isArray(x) && x.every(v => typeof v === "string" && v.trim().length > 0);
export const sha256 = (value: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(value).digest("hex");

export function scopeRows(rows: readonly Row[], plan: PlanningFacts) {
	const labels = new Set([...plan.missions.map(m => `mission:${m}`), ...plan.labels]);
	return rows.filter(row => stringList(row.labels) && row.labels.some(label => labels.has(label)));
}

export function scopeSummary(rows: readonly Row[], plan: PlanningFacts): Scope {
	let closed = 0, deferred = 0;
	for (const row of rows) { if (terminal(row)) closed++; else if (row.status === "deferred") deferred++; }
	return { missions: plan.missions, scope_labels: plan.labels, closed, deferred, open: rows.length - closed - deferred, ids: rows.map(row => row.id).sort() };
}

/** Classify observations only. The caller acquires each fact in order; no clock, I/O or adapter here. */
export function detectNextStage(input: StageInputs): StageDecision {
	const { plan, converted, adopted, adoptionCurrent, missing } = input;
	const base: Fact[] = ["repo", "plan"];
	if (missing !== null) return { stage: "UNKNOWN", fact: missing, required: [...new Set([...base, missing])] };
	if (!plan) return { stage: "no plan", fact: "plan", required: base };
	base.push("tracker", "adoption");
	if (adopted && !adoptionCurrent) return { stage: "adopted plan", fact: "adoption", required: [...base, "land_route"] };
	if (!converted.length) {
		base.push("kickoff", "reviews");
		if (!input.kickoffValid) return { stage: "UNKNOWN", fact: "kickoff", required: base };
		if (input.reviewValid && input.dryRunClean) return { stage: "converged", fact: "dry_run", required: [...base, "dry_run"] };
		if (input.reviewCount > 0 || input.reviewDeclared) return { stage: "in review", fact: "reviews", required: input.reviewValid ? [...base, "dry_run"] : base };
		return { stage: "plan draft", fact: "kickoff", required: base };
	}
	base.push("ledgers");
	if (!input.activeLedger && input.rows.every(terminal)) return { stage: input.nextKickoffValid ? "next plan" : "drained", fact: "next_kickoff", required: [...base, "next_kickoff"] };
	base.push("admission");
	if (!input.admitted) return { stage: "converted", fact: "admission", required: base };
	base.push("land_route");
	if (input.activeLedger || input.rows.some(active)) return { stage: "building", fact: "ledgers", required: base };
	return { stage: "beads graded and admitted", fact: "admission", required: base };
}

export function nextPlanFiles(plan: PlanningFacts | null, configuredPath?: string) {
	const dir = dirname(plan?.path ?? configuredPath ?? "plan/PLAN.md");
	const nextKickoff = join(dir, "NEXT-PLAN.md");
	return { kickoff: plan?.path === nextKickoff ? nextKickoff : join(dir, "KICKOFF.md"), nextKickoff };
}

export function action(station: Station, why: string, command: string, completion: string, required_facts: Fact[], bead?: string): Action {
	return { station, why, commands: [command], completion, required_facts, live_box: null, ...(bead ? { bead } : {}) };
}

export function planningAction(input: StageInputs, stage: StageDecision, agent: string | null, files: { kickoff: string; nextKickoff: string }): Action | null {
	const { repo, plan } = input;
	const req = stage.required;
	const check = (path: string) => shell(["omp-kit", "planning", "kickoff", "check", "--file", join(repo, path), "--json"]);
	if (stage.stage === "no plan") return action("plan-kickoff", `Write the owner’s kickoff at ${files.kickoff}.`, check(files.kickoff), "Kickoff passes and the plan is configured.", req);
	if (!plan) return null;
	const convert = ["omp-kit", "planning", "convert", "--plan", join(repo, plan.path), "--mission", plan.mission];
	const adopt = ["omp-kit", "planning", "adopt", "--repo", repo, "--actor", agent ?? "<seat>"];
	switch (stage.stage) {
		case "adopted plan": return plan.explicitScope && plan.land !== null && (plan.land.ci_mode !== "none" || plan.land.decision_id !== null)
			? action("plan-adopt", "Bind the existing converted rows without rewriting the plan or tracker.", shell([...adopt, "--json"]), "The plan, scope and land route have a current adoption receipt.", [...req, "seat"])
			: action("plan-adopt-config", "Fill the missing [plan] missions/scope_labels, [land] and repo-local decision from owner facts; do not rewrite existing rows.",
				shell([...adopt, "--write-config", "--missions", plan.missions.join(","), "--scope-labels", plan.labels.join(",") || "<owner-scope-labels>", "--ci-mode", plan.land?.ci_mode ?? "<owner-ci-mode>", "--land-route", plan.land?.land_route ?? "<owner-land-route>", "--decision-path", plan.land?.decision_path ?? "<repo-local-decision-path>", "--decision-id", plan.land?.decision_id ?? "<owner-decision-id>", "--json"]), "Scope and land decision are recorded and adoption is bound to them.", [...req, "seat"]);
		case "plan draft": return action("plan-draft", "Blend two blind drafts from non-lead labs; record a DEGRADED-LAB reason if fewer than two are healthy. Use an owned scratch directory as the dry-run database.",
			shell([...convert, "--dry-run", "--db", "<owned-scratch>", "--tracker-root", input.trackerRoot, "--json"]), "A plan draft has replayable items and a first review round.", req);
		case "in review": return action("plan-review", "Disposition material findings and run a fresh other-lab review round.", shell(["omp-kit", "planning", "score", "--repo", repo, "--json"]), "A converged review and a clean dry-run are present.", req);
		case "converged": return action("plan-convert", "Apply the clean, converged plan to the native tracker once.", shell([...convert, "--apply", "--tracker-root", input.trackerRoot, "--actor", agent ?? "<seat>", "--yes", "--json"]), "Converted mission rows are present.", [...req, "seat"]);
		case "converted": return action("plan-admit", "Fix the native admission diagnostics at their source. For legacy work, migrate only the next row’s acceptance.", shell([...convert, "--admit", "--tracker-root", input.trackerRoot, "--json"]), "Native admission returns PASS with a receipt binding.", req);
		case "drained": return action("plan-drained", `Write or finish ${files.nextKickoff} from what shipped and the next outcome.`, check(files.nextKickoff), "The next-plan kickoff passes.", req);
		case "next plan": return action("plan-next", `Repoint .omp/plan.toml [plan] path to ${files.nextKickoff} and set name and mission scope for the next mission. Do not reopen prior beads.`, check(files.nextKickoff), "The explicitly repointed plan enters plan draft on the next read.", req);
		default: return null;
	}
}

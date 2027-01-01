import type { CliResult, CommandHandler, ParsedCommand } from "./cli.ts";
import { runPlanningGate } from "./planning-gate.ts";
import { runPlanningScore } from "./planning-score.ts";
import { planningSkillsCommand } from "./planning-skills-cli.ts";
import { runPlanningProcessCompareCli } from "./planning-version.ts";
import { runPlanningKickoff } from "./planning-kickoff.ts";
import { runPlanningAdoptCommand } from "./planning-adopt.ts";
import { runPlanningReviews } from "./planning-reviews.ts";
import { planningReviewCommand } from "./planning-review-record.ts";
import { runPlanningRound } from "./planning-round.ts";
import { planningRoundModesCommand, writeRoundSnapshot } from "./planning-close.ts";
import { runPlanningAdmission, runPlanningConvert } from "./planning-convert.ts";
import { runPlanningPrompt } from "./planning-prompt.ts";

/** The CLI-owned helpers planning handlers need; supplied by src/cli.ts so the seam imports no runtime from it. */
export type PlanningCliDispatchDeps = {
	refusal: (code: string, message: string, remediation: string) => CliResult;
	kitRoot: () => string;
};

/** Register every `planning ...` command handler on the caller's registry, preserving the CLI's argv/result envelopes. */
export function registerPlanningCommandHandlers(register: (path: string, handler: CommandHandler) => void, deps: PlanningCliDispatchDeps): void {
	const { refusal, kitRoot } = deps;
	function planningScoreCommand(request: ParsedCommand): CliResult {
		const repoFlag = request.flags.get("--repo");
		if (repoFlag !== undefined && (typeof repoFlag !== "string" || !repoFlag.trim()))
			return refusal("INVALID_FLAG", "--repo requires a non-empty repository path", "Use omp-kit planning score --repo PATH or --fleet.");
		const root = kitRoot();
		return runPlanningScore({ kitRoot: root, ...(typeof repoFlag === "string" ? { repoPath: repoFlag } : {}), fleet: request.flags.has("--fleet"), cwd: process.cwd(), home: process.env.HOME, record: request.flags.has("--record") });
	}
	register("planning process", (request) => runPlanningProcessCompareCli(request.flags, kitRoot(), request.argument));
	register("planning score", planningScoreCommand);
	function planningGateCommand(request: ParsedCommand): CliResult {
		const textFlag = (name: string): string | undefined | CliResult => {
			const value = request.flags.get(name);
			if (value === undefined) return undefined;
			if (typeof value !== "string" || !value.trim())
				return refusal("INVALID_FLAG", `${name} requires a non-empty value`, "Use omp-kit planning gate --repo PATH [--bead ID] [--external-ref REF] [--seat NAME] --json.");
			return value;
		};
		const repo = textFlag("--repo"), bead = textFlag("--bead"), externalRef = textFlag("--external-ref"), seat = textFlag("--seat");
		for (const value of [repo, bead, externalRef, seat]) if (typeof value === "object") return value;
		return runPlanningGate({ kitRoot: kitRoot(), repo: typeof repo === "string" ? repo : process.cwd(),
			...(typeof bead === "string" ? { beadId: bead } : {}),
			...(typeof externalRef === "string" ? { externalRef } : {}),
			seat: typeof seat === "string" ? seat : process.env.AGENT_NAME ?? "" });
	}
	register("planning gate", planningGateCommand);
	register("planning skills", planningSkillsCommand);
	function planningConvertCommand(request: ParsedCommand): CliResult {
		const planFlag = request.flags.get("--plan");
		const missionFlag = request.flags.get("--mission");
		const dryRun = request.flags.has("--dry-run");
		const apply = request.flags.has("--apply");
		if (request.flags.has("--admit")) {
			if (dryRun || apply || ["--db", "--yes", "--amend-acceptance"].some(flag => request.flags.has(flag)))
				return refusal("MODE_CONFLICT", "--admit is read-only and cannot be combined with conversion flags.", "Use only --admit --plan PATH --mission M --tracker-root DIR [--actor ACTOR].");
			const actorFlag = request.flags.get("--actor");
			if (request.flags.has("--actor") && (typeof actorFlag !== "string" || !actorFlag.trim()))
				return refusal("INVALID_FLAG", "--actor requires a non-empty actor name.", "Pass the admitting actor name, or omit --actor to skip the self-admit identity check.");
			const trackerRoot = request.flags.get("--tracker-root");
			if (typeof planFlag !== "string" || !planFlag.trim() || typeof missionFlag !== "string" || !missionFlag.trim()
				|| typeof trackerRoot !== "string" || !trackerRoot.trim())
				return refusal("INVALID_FLAG", "--admit requires --plan, --mission and --tracker-root.", "Use --admit --plan PATH --mission M --tracker-root DIR.");
			return runPlanningAdmission({ planPath: planFlag, mission: missionFlag, trackerRoot, ...(typeof actorFlag === "string" ? { actor: actorFlag } : {}) });
		}
		if (dryRun && apply)
			return refusal("MODE_CONFLICT", "Choose exactly one of --dry-run or --apply.", "Use --dry-run with --db DIR or --apply with --tracker-root DIR.");
		if (!dryRun && !apply)
			return refusal("MODE_REQUIRED", "Planning conversion requires either --dry-run or --apply.", "Use --dry-run with --db DIR or --apply with --tracker-root DIR.");
		if (typeof planFlag !== "string" || !planFlag.trim())
			return refusal("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Use omp-kit planning convert --plan PATH --mission M with one explicit mode.");
		if (typeof missionFlag !== "string" || !missionFlag.trim())
			return refusal("INVALID_FLAG", "--mission requires a non-empty slug", "Use omp-kit planning convert --plan PATH --mission M with one explicit mode.");
		const actor = request.flags.get("--actor");
		if (request.flags.has("--actor") && !apply)
			return refusal("INVALID_FLAG", "--actor is valid only with --apply or --admit.", "Dry-run writes use the synthetic planning-convert-dry-run actor, not a verified identity; --admit accepts it as the admitting actor.");
		if (apply) {
			if (typeof actor !== "string" || !actor.trim())
				return refusal("INVALID_FLAG", "--apply requires an explicit --actor for native audit attribution.", "Pass the actual writer name; this flag does not verify pane identity or authorize policy bypass.");
			if (request.flags.has("--db"))
				return refusal("INVALID_FLAG", "--db is valid only with --dry-run.", "Use --apply with --tracker-root DIR.");
			const trackerRoot = request.flags.get("--tracker-root");
			if (typeof trackerRoot !== "string" || !trackerRoot.trim())
				return refusal("INVALID_FLAG", "--tracker-root requires a non-empty selected tracker path", "Use omp-kit planning convert --plan PATH --mission M --apply --tracker-root DIR --actor ACTOR.");
			return runPlanningConvert({ planPath: planFlag, mission: missionFlag, apply: true, trackerRoot, actor, amendAcceptance: request.flags.has("--amend-acceptance"), cwd: process.cwd() });
		}
		if (request.flags.has("--tracker-root"))
			return refusal("INVALID_FLAG", "--tracker-root is valid only with --apply.", "Use --dry-run with --db DIR.");
		if (request.flags.has("--yes"))
			return refusal("INVALID_FLAG", "--yes is valid only with --apply.", "Use --dry-run with --db DIR, or choose --apply to confirm a tracker write.");
		if (request.flags.has("--amend-acceptance"))
			return refusal("INVALID_FLAG", "--amend-acceptance is valid only with --apply.", "Use --dry-run with --db DIR, or choose --apply with --amend-acceptance to reconcile changed acceptance.");
		const databaseFlag = request.flags.get("--db");
		if (typeof databaseFlag !== "string" || !databaseFlag.trim())
			return refusal("INVALID_FLAG", "--db requires a non-empty isolated directory", "Use a fresh path under var/agent-tmp with an .owner file.");
		return runPlanningConvert({ planPath: planFlag, mission: missionFlag, dbDir: databaseFlag, cwd: process.cwd() });
	}
	register("planning convert", planningConvertCommand);
	function planningPromptCommand(request: ParsedCommand): CliResult {
		const flag = (name: string): string | undefined | CliResult => {
			const value = request.flags.get(name);
			if (value === undefined) return undefined;
			if (typeof value !== "string" || !value.trim()) return refusal("INVALID_FLAG", `${name} requires a non-empty value`, "Use omp-kit help planning.");
			return value;
		};
		const plan = flag("--plan"), out = flag("--out");
		for (const value of [plan, out]) if (typeof value === "object") return value;
		const competingFlag = request.flags.get("--competing");
		if (competingFlag !== undefined && (typeof competingFlag !== "string" || competingFlag.split("\n").some(file => !file.trim())))
			return refusal("INVALID_FLAG", "--competing requires a non-empty file path", "Use --competing FILE once per competing plan.");
		return runPlanningPrompt({ kitRoot: kitRoot(), name: request.argument ?? "",
			...(typeof plan === "string" ? { plan } : {}), competing: typeof competingFlag === "string" ? competingFlag.split("\n") : [],
			fleet: request.flags.has("--fleet"), ...(typeof out === "string" ? { out } : {}), cwd: process.cwd(), env: process.env });
	}
	register("planning prompt", planningPromptCommand);
	function planningKickoffCommand(request: ParsedCommand): CliResult {
		if (request.argument !== "check")
			return refusal("INVALID_ARGUMENT", "Use `planning kickoff check --file PATH`", "Run `omp-kit help planning kickoff` for the exact grammar.");
		const fileFlag = request.flags.get("--file");
		if (typeof fileFlag !== "string" || !fileFlag.trim())
			return refusal("INVALID_FLAG", "--file requires a non-empty kickoff Markdown path", "Use omp-kit planning kickoff check --file PATH.");
		return runPlanningKickoff({ file: fileFlag, cwd: process.cwd() });
	}
	register("planning kickoff", planningKickoffCommand);
	register("planning adopt", runPlanningAdoptCommand);
	function planningReviewsCommand(request: ParsedCommand): CliResult {
		const plan = request.flags.get("--plan");
		const findings = request.flags.get("--findings");
		const dispositions = request.flags.get("--dispositions"); const sealRounds = request.flags.get("--seal-rounds");
		if (typeof plan !== "string" || !plan.trim())
			return refusal("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Use omp-kit planning reviews --plan PATH --findings PATH --dispositions PATH.");
		if (typeof findings !== "string" || !findings.trim())
			return refusal("INVALID_FLAG", "--findings requires a non-empty JSONL path", "Use omp-kit planning reviews --plan PATH --findings PATH --dispositions PATH.");
		if (typeof dispositions !== "string" || !dispositions.trim())
			return refusal("INVALID_FLAG", "--dispositions requires a non-empty JSONL path", "Use omp-kit planning reviews --plan PATH --findings PATH --dispositions PATH.");
		return runPlanningReviews({ plan, findings, dispositions, table: request.flags.has("--table"), sealRounds: typeof sealRounds === "string" && sealRounds.trim() ? sealRounds : undefined, cwd: process.cwd() });
	}
	register("planning reviews", planningReviewsCommand);
	register("planning review", planningReviewCommand);
	async function planningRoundCommand(request: ParsedCommand): Promise<CliResult> {
		const plan = request.flags.get("--plan");
		const mission = request.flags.get("--mission");
		const reviewerModel = request.flags.get("--reviewer-model");
		const out = request.flags.get("--out"); const plantedMenu = request.flags.get("--planted-menu"); const modeResult = planningRoundModesCommand(request, { cwd: process.cwd(), kitRoot: kitRoot() }); if (modeResult !== null) return modeResult;
		if (typeof plan !== "string" || !plan.trim())
			return refusal("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
		if (typeof mission !== "string" || !mission.trim())
			return refusal("INVALID_FLAG", "--mission requires a non-empty slug", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
		if (typeof reviewerModel !== "string" || !reviewerModel.trim())
			return refusal("INVALID_FLAG", "--reviewer-model requires a non-empty model", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
		if (typeof out !== "string" || !out.trim())
			return refusal("INVALID_FLAG", "--out requires a non-empty directory", "Use omp-kit planning round --plan PATH --mission M --reviewer-model MODEL --out DIR.");
		const result = await runPlanningRound({ plan, mission, reviewerModel, outDir: out, plantedMenu: typeof plantedMenu === "string" && plantedMenu.trim() ? plantedMenu : undefined, cwd: process.cwd(), kitRoot: kitRoot() }); writeRoundSnapshot(result, plan, out); return result;
	}
	register("planning round", planningRoundCommand);
}

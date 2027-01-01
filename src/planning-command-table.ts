/**
 * planning-command-table: the `omp-kit planning` command descriptor seam (ompkit-chats8.22).
 * Moved out of src/commands.ts so the descriptor table is inspectable without growing the donor module.
 */
import type { Command, DataSchema } from "./commands.ts";
import { PLANNING_CLOSE_FLAGS, planningRoundModesData } from "./planning-close.ts";
import { PLANNING_SKILLS_SUBCOMMAND } from "./planning-skills-cli.ts";
import { planningAdoptData } from "./planning-adopt.ts";
import { planningReviewSubcommand } from "./planning-review-record.ts";

const planningPromptData: DataSchema = { type: "object", required: ["kind", "name", "prompt", "sha256", "prompt_sha256", "text"], properties: {
	kind: { enum: ["planning-prompt"] }, name: { enum: ["blend", "refine", "polish"] }, prompt: { type: "string" },
	sha256: { type: "string" }, prompt_sha256: { type: "string" }, source: { type: "string" }, fleet_addendum: { type: "boolean" },
	plan: { type: "object" }, competing: { type: "array" }, out: { type: "string" }, text: { type: "string" },
} };
const planningScoreData: DataSchema = { type: "object", required: ["kind", "status", "metrics"], properties: {
	kind: { enum: ["mission", "overall"] }, repo: { type: "string" }, mission: { type: "string" },
	status: { enum: ["PASS", "FAIL", "UNKNOWN", "NOT_APPLICABLE"] }, weighted_score: { type: ["number", "null"] },
	metrics: { type: "object" }, repositories: { type: "array" }, mission_count: { type: "number" },
	purpose: { enum: ["diagnostics-only"] }, process_version: { type: ["string", "null"] },
	record: { type: "object", properties: {
		path: { type: "string" }, mission: { type: "string" }, status: { enum: ["PASS", "FAIL", "UNKNOWN", "NOT_APPLICABLE"] },
		plan_revision: { type: "string" }, graph_revision: { type: "string" }, scorer_id: { type: "string" }, process_version: { type: "string" },
	} },
} };
const planningGateData: DataSchema = { type: "object", required: ["configured", "ok", "reasons", "detail"], properties: {
	configured: { type: "boolean" }, ok: { type: "boolean" }, reasons: { type: "array", items: { type: "string" } }, detail: { type: "string" },
} };
const planningProcessCompareData: DataSchema = { type: "object", required: ["kind", "decision"], properties: { kind: { enum: ["planning-process-compare"] }, purpose: { enum: ["diagnostics-only"] }, decision: { enum: ["KEEP_CANDIDATE", "KEEP_CURRENT", "REFUSED", "UNAVAILABLE"] }, current: { type: ["object", "string"] }, candidate: { type: ["object", "string"] }, text: { type: "string" } } };
const planningKickoffData: DataSchema = { type: "object", required: ["kind", "overall", "file", "sections", "text"], properties: {
	kind: { enum: ["planning-kickoff"] }, overall: { enum: ["PASS", "FAIL"] }, file: { type: "string" }, text: { type: "string" },
	sections: { type: "array", items: { type: "object", required: ["name", "status", "heading", "line"], properties: {
		name: { type: "string" }, status: { enum: ["PRESENT", "MISSING", "EMPTY"] }, heading: { type: ["string", "null"] }, line: { type: ["number", "null"] },
	} } },
} };
const planningReviewsData: DataSchema = { type: "object", required: ["kind", "overall", "plan", "findings", "dispositions", "errors", "table", "text"], properties: {
	kind: { enum: ["planning-reviews"] }, overall: { enum: ["PASS", "FINDINGS"] }, plan: { type: "string" },
	findings: { type: "number" }, dispositions: { type: "number" }, errors: { type: "array", items: { type: "string" } },
	table: { type: ["string", "null"] }, text: { type: "string" }, seal: { type: "object", required: ["checked", "errors"], properties: { checked: { type: "boolean" }, errors: { type: "array", items: { type: "string" } } } },
} };
const planningRoundData: DataSchema = { type: "object", required: ["kind", "overall", "mission", "round", "findings", "text"], properties: {
	kind: { enum: ["planning-round"] }, overall: { enum: ["OK", "FINDINGS", "NOT_RUN"] }, mission: { type: "string" },
	round: { type: "number" }, lab: { type: "string" }, model: { type: "string" }, fresh: { type: "boolean" },
	findings: { type: "number" }, plan_sha256_before: { type: "string" }, reran: { type: "boolean" }, planted_menu_name: { type: "string" }, planted_menu_sha256: { type: "string" }, planted_menu_recorded_at: { type: "string" },
	out: { type: "string" }, text: { type: "string" },
} };
const planningConvertData: DataSchema = { type: "object", required: ["kind", "overall", "mission", "plan_path", "db_dir", "candidate_blocks", "items_parsed", "beads_created", "total_beads_created", "created_items", "create_failures", "dependency_edges", "dependency_failures", "dependency_cycles", "uncovered_what_letters", "unparseable_blocks", "item_findings", "br_lint_exit_code", "br_lint_finding_count", "br_lint_clean", "br_lint_parse_error", "br_lint_stdout", "br_lint_stderr", "br_cycle_exit_code", "br_cycle_count", "br_cycle_clean", "br_cycle_parse_error", "br_cycle_stdout", "planning_score_bead_metrics", "text"], properties: {
	kind: { enum: ["planning-convert"] }, overall: { enum: ["CLEAN", "FINDINGS", "REFUSED", "UNAVAILABLE"] },
	mission: { type: "string" }, plan_path: { type: "string" }, db_dir: { type: "string" }, database_path: { type: "string" }, db_refusal: { type: "string" },
	actor: { type: "string" },
	admission: { type: "object", required: ["verdict", "diagnostics"], properties: {
		verdict: { enum: ["PASS", "FAIL", "UNKNOWN"] },
		diagnostics: { type: "array", items: { type: "object", required: ["code", "message"], properties: {
			code: { type: "string" }, message: { type: "string" }, slug: { type: "string" }, line: { type: "number" }, target: { type: "string" },
		} } },
		binding: { type: "object", required: ["schema", "mission", "plan_path", "tracker_root", "plan_sha256", "acceptance_sha256", "oracle_sha256", "review_sha256", "dag_sha256", "projection", "delivery", "proof", "receipt_sha256"], properties: {
			schema: { enum: [1] }, mission: { type: "string" }, plan_path: { type: "string" }, tracker_root: { type: "string" },
			plan_sha256: { type: "string" }, acceptance_sha256: { type: "string" }, oracle_sha256: { type: "string" },
			review_sha256: { type: "string" }, dag_sha256: { type: "string" }, receipt_sha256: { type: "string" },
			projection: { type: "array" },
			proof: { type: "object", required: ["kind", "acceptance", "requirement_mapping", "review_authority", "dispatch_authority"], properties: {
				kind: { enum: ["native-graph-and-revision-binding"] }, acceptance: { enum: ["declared-not-executed"] },
				requirement_mapping: { enum: ["not-established"] }, review_authority: { enum: ["not-authenticated"] },
				dispatch_authority: { enum: ["not-established"] },
			} },
			delivery: { oneOf: [
				{ type: "object", required: ["kind"], properties: { kind: { enum: ["independent"] } } },
				{ type: "object", required: ["kind", "integration_id", "release_id", "required_ids", "optional_ids"], properties: {
					kind: { enum: ["release"] }, integration_id: { type: "string" }, release_id: { type: "string" },
					required_ids: { type: "array", items: { type: "string" } }, optional_ids: { type: "array", items: { type: "string" } },
				} },
			] },
		} },
	} },
	candidate_blocks: { type: "number" }, items_parsed: { type: "number" }, beads_created: { type: "number" }, total_beads_created: { type: "number" }, parent_epic_id: { type: ["string", "null"] },
	created_items: { type: "array", items: { type: "object", required: ["slug", "title", "id", "line", "external_ref"], properties: { slug: { type: "string" }, title: { type: "string" }, id: { type: "string" }, line: { type: "number" }, external_ref: { type: "string" } } } },
	create_failures: { type: "array", items: { type: "object", required: ["slug", "line", "exit_code", "stdout", "stderr", "error"], properties: { slug: { type: "string" }, line: { type: ["number", "null"] }, exit_code: { type: ["number", "null"] }, stdout: { type: "string" }, stderr: { type: "string" }, error: { type: ["string", "null"] } } } },
	dependency_edges: { type: "array", items: { type: "object", required: ["slug", "target", "status", "issue_id", "depends_on_id"], properties: { slug: { type: "string" }, target: { type: "string" }, status: { enum: ["ADDED", "SKIPPED_CYCLE", "ALREADY_PRESENT", "SKIPPED_FOREIGN"] }, issue_id: { type: "string" }, depends_on_id: { type: "string" } } } },
	dependency_failures: { type: "array", items: { type: "object", required: ["slug", "target", "message"], properties: { slug: { type: "string" }, target: { type: "string" }, message: { type: "string" }, exit_code: { type: ["number", "null"] } } } },
	dependency_cycles: { type: "array", items: { type: "object", required: ["slugs", "path"], properties: { slugs: { type: "array", items: { type: "string" } }, path: { type: "array", items: { type: "string" } } } } },
	uncovered_what_letters: { type: "array", items: { type: "object", required: ["slug", "line", "letter", "missing_positive", "missing_planted_negative"], properties: { slug: { type: "string" }, line: { type: "number" }, letter: { type: "string" }, missing_positive: { type: "boolean" }, missing_planted_negative: { type: "boolean" } } } },
	unparseable_blocks: { type: "array", items: {
		type: "object", required: ["line", "slug", "heading", "reasons"],
		properties: { line: { type: "number" }, slug: { type: ["string", "null"] }, heading: { type: "string" }, reasons: { type: "array", items: { type: "string" } } },
	} },
	item_findings: { type: "array", items: {
		type: "object", required: ["code", "message"],
		properties: { line: { type: "number" }, slug: { type: "string" }, code: { type: "string" }, message: { type: "string" } },
	} },
	br_lint_exit_code: { type: ["number", "null"] }, br_lint_finding_count: { type: ["number", "null"] }, br_lint_clean: { type: ["boolean", "null"] }, br_lint_parse_error: { type: ["string", "null"] },
	br_lint_stdout: { type: "string" }, br_lint_stderr: { type: "string" }, br_lint_error: { type: ["string", "null"] },
	br_cycle_exit_code: { type: ["number", "null"] }, br_cycle_count: { type: ["number", "null"] }, br_cycle_clean: { type: ["boolean", "null"] }, br_cycle_parse_error: { type: ["string", "null"] },
	br_cycle_stdout: { type: "string" }, br_cycle_stderr: { type: "string" }, br_cycle_error: { type: ["string", "null"] },
	br_list_exit_code: { type: ["number", "null"] }, br_list_error: { type: ["string", "null"] },
	planning_score_bead_metrics: { type: "object", required: ["median_description_chars", "planning_score_median_chars", "acceptance_share", "deps_per_bead", "mission_beads"], properties: { median_description_chars: { type: ["number", "null"] }, planning_score_median_chars: { type: ["number", "null"] }, acceptance_share: { type: ["number", "null"] }, deps_per_bead: { type: ["number", "null"] }, mission_beads: { type: ["number", "null"] } } }, planning_skills: { type: "array" },
	apply: { type: "boolean" }, tracker_root: { type: "string" },
	reused_items: { type: "array", items: { type: "object", required: ["slug", "title", "id", "line", "external_ref"], properties: { slug: { type: "string" }, title: { type: "string" }, id: { type: "string" }, line: { type: "number" }, external_ref: { type: "string" } } } },
	amended_targets: { type: "array", items: { type: "object", required: ["id", "slugs", "acceptance_added", "contributions_added", "status"], properties: { id: { type: "string" }, slugs: { type: "array", items: { type: "string" } }, acceptance_added: { type: "array", items: { type: "string" } }, contributions_added: { type: "array", items: { type: "string" } }, status: { enum: ["AMENDED", "UNCHANGED"] } } } },
	foreign_targets: { type: "array", items: { type: "object", required: ["status", "id", "slug"], properties: { status: { enum: ["FOREIGN"] }, id: { type: "string" }, slug: { type: "string" } } } },
	writes_landed: { type: "array", items: { type: "object", required: ["kind", "id"], properties: { kind: { enum: ["EPIC_CREATED", "ITEM_CREATED", "AMENDED", "DEPENDENCY_ADDED"] }, id: { type: "string" }, slug: { type: "string" }, slugs: { type: "array", items: { type: "string" } }, target: { type: "string" }, external_ref: { type: "string" }, acceptance_added: { type: "array", items: { type: "string" } }, contributions_added: { type: "array", items: { type: "string" } } } } },
	apply_preflight_error: { type: "string" }, apply_failure: { type: "object", required: ["step", "message", "exit_code", "stdout", "stderr"], properties: { step: { type: "string" }, message: { type: "string" }, exit_code: { type: ["number", "null"] }, stdout: { type: "string" }, stderr: { type: "string" }, reconciliation_error: { type: "string" } } },
	merged_dependency_cycles: { type: "array", items: { type: "array", items: { type: "string" } } },
	text: { type: "string" },
} };

export const PLANNING_COMMAND: Command = { name: "planning", description: "Report planning diagnostics, match plan sections to skills, compare process versions, convert plans, adopt a converted plan, run one fresh review round, check a kickoff document, evaluate the read-only plan gate, print the pinned planning prompts, or check plan reviews", usage: "planning score|skills|process|convert|adopt|round|kickoff|gate|prompt|reviews|review", flags: [], example: "omp-kit planning convert --plan PLAN.md --mission core8 --dry-run --db var/agent-tmp/plan-run", subcommands: [
		{ name: "score", description: "Report diagnostic planning metrics; --record saves the bound verdict the conveyor plan gate reads and never grants launch admission by itself", usage: "planning score [--repo PATH] [--fleet] [--record] [--json]", flags: [
			{ name: "--repo", value: "PATH", description: "Score one repository; defaults to the current directory" },
			{ name: "--fleet", description: "Score the repositories declared in the kit planning-score tuning file" },
			{ name: "--record", description: "With --repo: write .omp/plan-verdict.json binding the verdict to the plan and tracker graph revisions; refused with --fleet" },
		], example: "omp-kit planning score --fleet --json", runnable: false, dataSchema: planningScoreData },
		{ name: "gate", description: "Evaluate the read-only plan gate for a configured repository; reports configured, ok, reasons and detail without recording or admitting anything", usage: "planning gate [--repo PATH] [--bead ID] [--external-ref REF] [--seat NAME] [--json]", flags: [
			{ name: "--repo", value: "PATH", description: "Repository holding .omp/plan.toml; defaults to the current directory" },
			{ name: "--bead", value: "ID", description: "Native bead ID the review must bind to" },
			{ name: "--external-ref", value: "REF", description: "Bead external_ref (<mission>:<slug>) selecting the plan slice" },
			{ name: "--seat", value: "NAME", description: "Admitting seat; defaults to AGENT_NAME or empty" },
		], example: "omp-kit planning gate --repo PATH --bead ID --external-ref M:SLUG --seat NAME --json", runnable: false, dataSchema: planningGateData },
		{ name: "process", description: "Compare planning-process versions on the fixed battery; keep the current version on regression", usage: "planning process compare --current vN --candidate vN+1 [--battery DIR] [--json]", argument: "compare", flags: [{ name: "--current", value: "vN", description: "Current planning-process version" }, { name: "--candidate", value: "vN+1", description: "Candidate planning-process version" }, { name: "--battery", value: "DIR", description: "Battery results directory; default docs/evidence/planversion1" }], example: "omp-kit planning process compare --current v1 --candidate v2 --json", runnable: false, dataSchema: planningProcessCompareData },
		{ name: "convert", description: "Convert a fenced Markdown plan or assess its landed native graph", usage: "planning convert --plan PATH --mission M (--dry-run --db DIR | --apply --tracker-root DIR --actor ACTOR [--yes] [--amend-acceptance] | --admit --tracker-root DIR) [--json]", flags: [
			{ name: "--admit", description: "Read-only native graph and revision binding; optional --actor refuses a reviewer equal to the admitting actor or recorded author; does not execute acceptance or grant authority" },
			{ name: "--plan", value: "PATH", description: "Read the planning document; never modify it" },
			{ name: "--mission", value: "M", description: "Mission slug to assign and score" },
			{ name: "--dry-run", description: "Create native beads only in the fresh isolated --db directory" },
			{ name: "--db", value: "DIR", description: "Fresh isolated database directory; valid only with --dry-run" },
			{ name: "--apply", description: "Apply to the selected existing native tracker after full preflight; requires confirmation" },
			{ name: "--tracker-root", value: "DIR", description: "Selected native tracker root; valid with --apply or --admit" },
			{ name: "--actor", value: "ACTOR", description: "Required with --apply: actual writer for native audit attribution; optional with --admit: the admitting actor whose self-review is refused; not verified identity or policy bypass; never exports JSONL" },
			{ name: "--yes", description: "Confirm the apply in noninteractive mode; valid only with --apply" },
			{ name: "--amend-acceptance", description: "With --apply: append changed acceptance boxes under the native revision gate instead of refusing STALE_ACCEPTANCE; valid only with --apply" },
		], example: "omp-kit planning convert --plan PLAN.md --mission core8 --dry-run --db var/agent-tmp/plan-run --json", runnable: false, mutation: true, dataSchema: planningConvertData },
		{ name: "prompt", description: "Print one pinned planning prompt (blend, refine or polish) from the installed kit; refuses a prompt that no longer matches its recorded sha256", usage: "planning prompt blend|refine|polish [--plan PATH] [--competing FILE ...] [--fleet] [--out FILE] [--json]", argument: "blend|refine|polish", flags: [
			{ name: "--plan", value: "PATH", description: "refine: the plan embedded in the prompt (required); polish: validated and recorded in --json, the prompt text is unchanged" },
			{ name: "--competing", value: "FILE", repeatable: true, description: "blend: one competing plan per flag, appended after the prompt (at least one required)" },
			{ name: "--fleet", description: "polish only: append the fleet addendum after the pinned prompt" },
			{ name: "--out", value: "FILE", description: "Write the prompt to FILE instead of stdout; refuses to overwrite" },
		], example: "omp-kit planning prompt refine --plan PLAN.md --json", runnable: false, dataSchema: planningPromptData },
		{ name: "kickoff", description: "Check that a kickoff document states what it is, who uses it, the end state and the constraints; presence only, never sharpness", usage: "planning kickoff check --file PATH [--json]", argument: "check", flags: [
			{ name: "--file", value: "PATH", description: "Kickoff Markdown to check; never modified" },
		], example: "omp-kit planning kickoff check --file KICKOFF.md --json", runnable: false, dataSchema: planningKickoffData },
		{ name: "reviews", description: "Check that every plan-review finding has a disposition with evidence, that criticals are verified by another lab, and that the generated reviews table matches the files; --seal-rounds also checks the BAR J4 planted-defect seal", usage: "planning reviews --plan PATH --findings PATH --dispositions PATH [--table] [--seal-rounds DIR] [--json]", flags: [
			{ name: "--plan", value: "PATH", description: "Reviewed plan Markdown holding the generated reviews-table block; never modified" },
			{ name: "--findings", value: "PATH", description: "Findings JSONL, one finding object per line" },
			{ name: "--dispositions", value: "PATH", description: "Dispositions JSONL, one disposition object per line" },
			{ name: "--table", description: "Print the reviews table rebuilt from the findings and dispositions files" }, { name: "--seal-rounds", value: "DIR", description: "Rounds directory holding rounds.jsonl: refuse unless every round records the planted-menu sha256 and timestamp before the findings were filed (or a receipt shows it unread), no planted menu sits beside the reviewers' outputs, and the sealed copy matches the recorded hash" },
		], example: "omp-kit planning reviews --plan PLAN.md --findings FINDINGS.jsonl --dispositions DISPOSITIONS.jsonl --seal-rounds var/agent-tmp/rounds --json", runnable: false, dataSchema: planningReviewsData },
		{ name: "round", description: "Run one fresh review round in a scratch holding only the plan copy and the README copy, then append the round row; --planted-menu seals the planted-defect menu by recording its sha256 and timestamp before the reviewer runs", usage: "planning round --plan PATH --mission M --reviewer-model MODEL --out DIR [--planted-menu PATH] [--json]", flags: [...PLANNING_CLOSE_FLAGS,
			{ name: "--plan", value: "PATH", description: "Plan Markdown to review; copied into the fresh scratch and never modified" },
			{ name: "--mission", value: "M", description: "Mission slug this round reviews" },
			{ name: "--reviewer-model", value: "MODEL", description: "Reviewer model for the fresh session" },
			{ name: "--out", value: "DIR", description: "Directory receiving rounds.jsonl; created when missing" }, { name: "--planted-menu", value: "PATH", description: "Planted-defect menu to seal: its name, sha256 and the instant it was recorded are written into the round row before the reviewer runs; the menu is never copied beside the outputs" },
		], example: "omp-kit planning round --plan PLAN.md --mission core8 --reviewer-model anthropic/claude --out var/agent-tmp/rounds --planted-menu sealed/PLANTED-r1.txt --json", runnable: false, dataSchema: planningRoundModesData },
		{ name: "adopt", description: "Write .omp/adoption.json for an adopted plan from its plan sha, scope, live tracker counts, legacy acceptance and land route; --write-config fills only missing [plan]/[land] keys and the decision file", usage: "planning adopt --repo PATH --actor SEAT [--write-config --missions LIST --scope-labels LIST --ci-mode MODE --land-route ROUTE --decision-path FILE --decision-id ID] [--json]", flags: [ { name: "--repo", value: "PATH", description: "Repository holding .omp/plan.toml and the native tracker" }, { name: "--actor", value: "SEAT", description: "Seat writing the adoption receipt" }, { name: "--write-config", description: "Write only missing [plan] missions/scope_labels, missing [land] keys and the repo-local decision file; never rewrites existing keys, plan bytes or tracker rows" }, { name: "--missions", value: "LIST", description: "Comma-separated mission slugs to write when [plan] missions is missing" }, { name: "--scope-labels", value: "LIST", description: "Comma-separated scope labels to write when [plan] scope_labels is missing" }, { name: "--ci-mode", value: "MODE", description: "github or none; write when [land] ci_mode is missing" }, { name: "--land-route", value: "ROUTE", description: "pr-ci with github, or exact-parent-no-ci with none; write when [land] land_route is missing" }, { name: "--decision-path", value: "FILE", description: "Repo-relative decision file for exact-parent-no-ci; write when missing" }, { name: "--decision-id", value: "ID", description: "J-YYYY-MM-DD-NN decision id held by decision_path; write when the decision file is missing" } ], example: "omp-kit planning adopt --repo PATH --actor SEAT --json", runnable: false, mutation: true, dataSchema: planningAdoptData },
		planningReviewSubcommand(planningReviewsData), PLANNING_SKILLS_SUBCOMMAND], runnable: false };

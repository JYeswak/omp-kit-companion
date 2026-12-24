import { UNOWNED_ACTIVE_RULE } from "./scratch.ts"; export { acceptanceShapeOffense, acceptanceShapePopulationFinding, acceptanceShapeRefusal, repairAcceptanceLine, repairAcceptanceShape, type AcceptanceShapeOffense } from "./bead-acceptance.ts";
import { BRIEF_SCRATCH_CREATE, BRIEF_SCRATCH_RELEASE } from "./brief.ts";
import { PROFILE_RECIPE_KINDS } from "./profile-recipes.ts";
import { TERN_COMMAND } from "./tern/registry.ts"; import { TICKLOOP_COMMANDS } from "./tick-loop.ts"; import { WORKTREE_COMMAND } from "./worktree-resync.ts"; import { VERIFY_LEDGER_COMMAND } from "./verify-ledger-rebind.ts";
import { NEXT_DATA_SCHEMA } from "./next.ts";
import { GRADER_NEXT_DATA_SCHEMA } from "./grader-next.ts";
import { MILESTONE_COMMAND } from "./milestone.ts"; import { TOOLS_COMMAND } from "./tools-manifest.ts";
import { checkoutData } from "./checkout-reap-command.ts"; import { tapCommandData } from "./checkout-tap.ts";
import { SKILLS_COMMAND } from "./skills-cli.ts"; import { PLANNING_CLOSE_FLAGS, planningRoundModesData } from "./planning-close.ts"; import { PLANNING_SKILLS_SUBCOMMAND } from "./planning-skills-cli.ts"; import { REPRO_COMMANDS } from "./repro-check.ts"; import { planningAdoptData } from "./planning-adopt.ts"; import { GOAL_SWAP_COMMAND } from "./goal-swap-command.ts"; import { planningReviewSubcommand } from "./planning-review-record.ts";
export type Flag = {
	readonly aliases?: readonly string[];
	readonly dataSchema?: DataSchema;
	readonly name: string;
	readonly description: string;
	readonly value?: string;
	/** Documented but not advertised as runnable by capabilities until its mode is wired. */
	readonly available?: boolean;
	/** Repeatable value flag; repeated values are joined with a newline. */
	readonly repeatable?: boolean;
	/** Root-only flags are discoverable globally, never advertised in scoped help. */
	readonly standalone?: boolean;
};
export type DataSchema = {
	readonly type: "object";
	readonly required: readonly string[];
	readonly properties: Readonly<Record<string, unknown>>;
	readonly allOf?: readonly Readonly<Record<string, unknown>>[];
};
const textData: DataSchema = { type: "object", required: ["text"], properties: { text: { type: "string" } } }; const pipelineCheckData: DataSchema = { type: "object", required: ["overall", "ok", "text"], properties: { overall: { enum: ["READY", "REFUSED"] }, ok: { type: "boolean" }, text: { type: "string" }, state: { type: "string" }, nextArgv: { type: "array", items: { type: "string" } }, issues: { type: "array", items: { type: "object", required: ["code", "field", "detail"], properties: { code: { type: "string" }, field: { type: "string" }, detail: { type: "string" }, bytes: { type: "number" } } } }, contract: { type: "object", required: ["bead", "parent", "repo", "resultDir", "ownedPaths", "boxes", "installed", "packets"], properties: { bead: { type: "string" }, parent: { type: "string" }, repo: { type: "string" }, resultDir: { type: "string" }, ownedPaths: { type: "array", items: { type: "string" } }, boxes: { type: "array" }, installed: { type: "array" }, packets: { type: "array" } } } } };
const frontierBriefData: DataSchema = { type: "object",
	required: ["version", "date", "observed_at", "coverage", "sources", "producers", "items", "text"],
	properties: {
		version: { enum: [1] }, date: { type: "string" }, observed_at: { type: ["string", "null"] },
		coverage: { enum: ["fresh", "degraded"] }, text: { type: "string" },
		sources: { type: "array" }, producers: { type: "array" }, items: { type: "array" },
	},
};
const profileRecipeData: DataSchema = { type: "object", required: ["kind", "version", "content", "status", "guidance"], properties: {
	kind: { enum: [...PROFILE_RECIPE_KINDS] }, version: { enum: [1] },
	content: { type: "string" }, status: { enum: ["UNVERIFIED"] }, guidance: { type: "string" },
} };
const completionData: DataSchema = { type: "object", required: ["text", "shell"], properties: {
	text: { type: "string" }, shell: { enum: ["bash", "zsh", "fish"] },
} };
const grammarData: DataSchema = { type: "object", required: ["schema_version", "tool_version", "commands", "global_flags", "exit_codes", "proof_classes"], properties: {
	schema_version: { type: "string" }, tool_version: { type: "string" }, commands: { type: "array" },
	global_flags: { type: "array" }, exit_codes: { type: "object" }, proof_classes: { type: "array" },
	unavailable_commands: { type: "array", items: { type: "object", required: ["path", "reason", "missing_tools", "remediation"], properties: {
		path: { type: "string" }, reason: { type: "string" }, missing_tools: { type: "array", items: { type: "string" } }, remediation: { type: "string" },
	} } },
} };
const schemaData: DataSchema = { ...grammarData, required: [...grammarData.required, "envelope", "command_data", "usage_error_data"], properties: {
	...grammarData.properties, envelope: { type: "object" }, command_data: { type: "object" }, usage_error_data: { type: "object" },
} };
export const REFUSAL_DATA_SCHEMA: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["NOT_RUN", "UNVERIFIED"] },
} };
const cleanClosesData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["OK", "NOT_RUN"] },
	since: { type: "string" }, counted: { type: "number" }, clean: { type: "number" },
	clean_beads: { type: "array", items: { type: "string" } }, buckets: { type: "object" },
} };
const testData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["PASS", "FAIL", "BLOCKED", "UNVERIFIED", "NOT_RUN", "OK"] },
	unprovable: { type: "array", items: { type: "object", required: ["component", "status", "reason"], properties: {
		component: { type: "string" }, status: { enum: ["UNVERIFIED", "NOT_RUN"] }, reason: { type: "string" },
	} } },
	diagnostic_blockers: { type: "array", items: { type: "string" } },
	recorded: { type: "boolean" },
	test: { type: "object", required: ["status"], properties: {
		status: { enum: ["PASS", "FAIL", "BLOCKED"] },
		scope: { enum: ["EXTERNAL_G1_G3", "CAPABILITY_CHECK"] },
	} },
	capabilities: { type: "object", required: ["overall", "capabilities"], properties: {
		overall: { enum: ["PASS", "FAIL"] },
		missing: { type: "number" },
		capabilities: { type: "array", items: { type: "object", required: ["kind", "name", "status"],
			properties: { kind: { type: "string" }, name: { type: "string" },
				status: { enum: ["RESOLVED", "HIDDEN_BUT_READABLE", "MISSING"] }, detail: { type: "string" } } } },
	} },
	live: { type: "object" },
	mutants: { type: "object" },
	integrations: { type: "object" },
	mcp: { type: "object", required: ["receipt_id", "profiles"], properties: { receipt_id: { type: ["string", "null"] }, profiles: { type: "array" } } },
	repeat: { type: "object" },
	metamorphic: { type: "object" },
} };
const valueData: DataSchema = { type: "object", required: ["overall", "name", "verdict", "command"], properties: {
	overall: { enum: ["MET", "BELOW", "UNDECLARED", "UNKNOWN"] }, schema: { type: "string" }, name: { type: "string" },
	value: { type: ["number", "null"] }, target: { type: ["number", "null"] },
	verdict: { enum: ["MET", "BELOW", "UNDECLARED", "UNKNOWN"] },
	command: { type: "array" }, reason: { type: "string" }, remediation: { type: "string" }, text: { type: "string" },
} };
const drainData: DataSchema = { type: "object", required: ["overall", "rows"], properties: {
	overall: { enum: ["OK"] },
	rows: { type: "array" },
} };
const statusData: DataSchema = { type: "object", required: ["overall", "kit", "omp", "findings", "evidence", "recommended_actions"], properties: {
	overall: { enum: ["OK", "DEGRADED", "UNVERIFIED", "FAIL"] },
	kit: { type: "object", required: ["version", "release", "data_paths", "platform"], properties: {
		version: { type: "string" }, release: { type: "object" }, data_paths: { type: "object" }, platform: { type: "object" },
	} },
	omp: { type: "object", required: ["status", "location", "version"], properties: {
		status: { enum: ["PRESENT", "UNAVAILABLE", "UNVERIFIED"] },
		location: { type: ["string", "null"] }, version: { type: ["string", "null"] },
	} },
	findings: { type: "array", items: { type: "object", required: ["component", "status", "reason", "recommended_action"], properties: {
		component: { type: "string" }, status: { enum: ["OK", "DEGRADED", "DRIFT", "UNVERIFIED", "FAIL", "NOT_RUN"] }, reason: { type: "string" }, recommended_action: { type: "string" },
	} } },
	evidence: { type: "object", required: ["effective_profile", "installed_rules", "matcher"], properties: {
		effective_profile: { enum: ["UNVERIFIED", "NOT_RUN"] },
		installed_rules: { enum: ["OK", "DEGRADED", "UNVERIFIED", "FAIL", "NOT_RUN"] },
		matcher: { enum: ["NOT_RUN"] },
	} },
	not_judged: { type: "array", items: { type: "object", required: ["component", "status", "reason"], properties: {
		component: { type: "string" }, status: { enum: ["OK", "DEGRADED", "UNVERIFIED", "FAIL", "NOT_RUN"] }, reason: { type: "string" },
	} } },
	recommended_actions: { type: "array", items: { type: "string" } },
} };
const lspReportData = { type: "object", required: ["status", "cwd", "file", "file_outside_cwd", "config_layers", "opaque_layers", "servers", "runtime"], properties: {
	status: { enum: ["DEGRADED", "UNVERIFIED"] }, cwd: { type: "string" }, file: { type: ["string", "null"] },
	file_outside_cwd: { type: "boolean" }, config_layers: { type: "array", items: { type: "string" } },
	opaque_layers: { type: "array", items: { type: "string" } },
	servers: { type: "array", items: { type: "object", required: ["name", "configured", "config_source", "command", "resolved_command", "executable_found", "root_markers", "file_types", "disabled", "eligible", "status", "runtime", "reason", "recommended_action"], properties: {
		name: { type: "string" }, configured: { type: "boolean" }, config_source: { type: "string" },
		command: { type: "string" }, resolved_command: { type: ["string", "null"] }, executable_found: { type: "boolean" },
		root_markers: { type: "array", items: { type: "string" } }, file_types: { type: "array", items: { type: "string" } },
		disabled: { type: "boolean" }, eligible: { type: "boolean" }, status: { enum: ["DEGRADED", "UNVERIFIED"] },
		runtime: { enum: ["NOT_PROBED"] }, reason: { type: "string" }, recommended_action: { type: "string" },
	} } }, runtime: { enum: ["NOT_PROBED"] },
} };
const deepDoctorData = { type: "object", required: ["status", "scope", "refusal"], properties: {
	status: { enum: ["UNVERIFIED"] }, scope: { type: "string" },
	refusal: { type: "object", required: ["code", "reason"], properties: { code: { type: "string" }, reason: { type: "string" } } },
} };
const lspProbeData = { type: "object", required: ["status", "scope", "requested_project", "requested_file", "selected_server", "selected_command", "reason", "checks", "calls", "omp_rc", "timed_out", "timeout_observation", "fixture_git_init_rc", "protected_input_snapshots", "profile_template_unchanged", "profile_template_snapshots", "fixture_project_unchanged", "fixture_project_snapshots", "runtime_home_omp_inventory", "runtime_state_outputs", "mux_stop_rc", "temporary_workspace_removed"], properties: {
	status: { enum: ["PASS", "MISSING", "IMMEDIATE_EXIT", "WRONG_MARKER", "INCOMPLETE", "TIMEOUT", "UNVERIFIED"] },
	scope: { enum: ["OMP_LSP_TOOL_ROUTE"] }, requested_project: { type: "string" }, requested_file: { type: ["string", "null"] },
	selected_server: { type: ["string", "null"] }, selected_command: { type: ["string", "null"] }, reason: { type: "string" }, checks: { type: "object" },
	calls: { type: "array", items: { type: "object", required: ["action", "result"], properties: {
		action: { type: "string" }, file: { type: "string" }, line: { type: "number" }, symbol: { type: "string" }, query: { type: "string" }, elapsed_ms: { type: "number" }, result: { type: "string" }, result_truncated: { type: "boolean" },
	} } }, omp_rc: { type: ["number", "null"] }, timed_out: { type: "boolean" },
	timeout_observation: { type: ["object", "null"], properties: { source: { enum: ["OMP_PROCESS_DEADLINE", "LSP_TOOL_RESULT"] }, elapsed_scope: { enum: ["whole_probe", "lsp_tool_call"] }, elapsed_ms: { type: "number" }, deadline_ms: { type: "number" }, tool_result: { type: ["string", "null"] } } },
	fixture_git_init_rc: { type: ["number", "null"] },
	protected_input_snapshots: { type: ["object", "null"], properties: { before: { type: "object" }, after: { type: "object" }, unchanged: { type: "boolean" } } },
	profile_template_unchanged: { type: ["boolean", "null"] }, profile_template_snapshots: { type: ["object", "null"], properties: { before: { type: "object" }, after: { type: "object" }, unchanged: { type: "boolean" } } },
	fixture_project_unchanged: { type: ["boolean", "null"] }, fixture_project_snapshots: { type: ["object", "null"], properties: { before: { type: "object" }, after: { type: "object" }, unchanged: { type: "boolean" } } },
	runtime_home_omp_inventory: { type: "array", items: { type: "string" } }, runtime_state_outputs: { type: "array", items: { type: "string" } },
	mux_stop_rc: { type: ["number", "null"] }, temporary_workspace_removed: { type: "boolean" },
} };
const workData: DataSchema = { type: "object", required: ["scope", "overall", "roots", "repos", "concurrency", "per_repo_timeout_ms", "elapsed_ms", "timed_out_repos", "text"], properties: {
	scope: { enum: ["work"] }, overall: { enum: ["REPORT"] }, roots: { type: "array" }, repos: { type: "array" }, concurrency: { type: "number" }, per_repo_timeout_ms: { type: "number" }, elapsed_ms: { type: "number" }, timed_out_repos: { type: "number" }, text: { type: "string" },
} };
const calibrationData: DataSchema = { type: "object", required: ["overall", "scope", "status", "calibration"], properties: { overall: { enum: ["OK"] }, scope: { enum: ["rules"] }, status: { enum: ["OK"] }, calibration: { type: "object" } } };
const sessionData: DataSchema = { type: "object", required: ["scope", "overall", "checked_at_epoch_ms", "components", "sessions", "text"], properties: {
	scope: { enum: ["sessions"] }, overall: { enum: ["REPORT"] }, checked_at_epoch_ms: { type: "number" },
	components: { type: "array", items: { type: "object", required: ["label", "path", "version", "installed_at_epoch_ms"], properties: { label: { type: "string" }, path: { type: "string" }, version: { type: ["string", "null"] }, installed_at_epoch_ms: { type: ["number", "null"] } } } },
	sessions: { type: "array", items: { type: "object", required: ["pid", "ppid", "command", "start_epoch_ms", "start_time", "pane", "pane_pid", "pane_start_command", "verdict", "predates"], properties: { pid: { type: "number" }, ppid: { type: "number" }, command: { type: "string" }, start_epoch_ms: { type: ["number", "null"] }, start_time: { type: ["string", "null"] }, pane: { type: ["string", "null"] }, pane_pid: { type: ["number", "null"] }, pane_start_command: { type: ["string", "null"] }, verdict: { enum: ["CURRENT", "STALE", "UNVERIFIED"] }, predates: { type: "array", items: { type: "string" } }, reason: { type: "string" } } } },
	text: { type: "string" },
	admission: { type: "object" }, tern_daemon: { type: "object", required: ["verdict", "daemon_pid", "started_by", "daemon_session", "caller_session", "caller_in_daemon", "keychain", "reason", "remedy"], properties: { verdict: { enum: ["OK", "WARN", "FAIL", "UNVERIFIED"] }, daemon_pid: { type: ["number", "null"] }, started_by: { enum: ["remote-service", "launchd", "other", null] }, daemon_session: { type: ["string", "null"] }, caller_session: { type: ["string", "null"] }, caller_in_daemon: { type: "boolean" }, keychain: { enum: ["unlocked", "locked", "unobserved"] }, reason: { type: "string" }, remedy: { type: ["string", "null"] } } },
} };
const pushLatencyData: DataSchema = { type: "object", required: ["scope", "overall", "sources", "repos", "timed_rows", "untimed_rows", "issues", "text"], properties: {
	scope: { enum: ["push-latency"] }, overall: { enum: ["OK", "UNVERIFIED", "PARTIAL"] },
	sources: { type: "array", items: { type: "string" } }, repos: { type: "array", items: {
		type: "object", required: ["repo", "samples", "median_s", "max_s", "slowest_members"], properties: {
			repo: { type: "string" }, samples: { type: "integer", minimum: 1 }, median_s: { type: "number", minimum: 0 }, max_s: { type: "number", minimum: 0 },
			slowest_members: { type: "array", items: { type: "object", required: ["member", "samples", "median_s", "max_s"], properties: {
				member: { type: "string" }, samples: { type: "integer", minimum: 1 }, median_s: { type: "number", minimum: 0 }, max_s: { type: "number", minimum: 0 },
			} } },
		},
	} }, timed_rows: { type: "integer", minimum: 0 }, untimed_rows: { type: "integer", minimum: 0 }, issues: { type: "array", items: { type: "string" } }, text: { type: "string" },
} };
const explainData: DataSchema = { type: "object", required: ["scope", "overall", "seat", "last", "refusal_groups_omitted", "rule_fire_groups_omitted", "window", "refusals", "rule_fires", "commit_first_try", "sources", "text"], properties: {
	scope: { enum: ["explain"] }, overall: { enum: ["PARTIAL", "UNVERIFIED"] }, seat: { type: "string" }, last: { type: "integer", minimum: 1, maximum: 500 },
	refusal_groups_omitted: { type: "integer", minimum: 0 }, rule_fire_groups_omitted: { type: "integer", minimum: 0 },
	window: { type: "object", required: ["attempts", "start_at", "end_at", "complete"], properties: {
		attempts: { type: "integer", minimum: 0 }, start_at: { type: ["string", "null"] }, end_at: { type: ["string", "null"] }, complete: { type: "boolean" },
	} },
	refusals: { type: "array", items: { type: "object", required: ["cause", "gate", "member", "refusal", "compliant", "remedy_status", "count", "latest_at"], properties: {
		cause: { type: "string" }, gate: { type: "string" }, member: { type: ["string", "null"] }, refusal: { type: "string" },
		compliant: { type: ["string", "null"] }, remedy_status: { enum: ["MATCHED", "UNAVAILABLE"] }, count: { type: "integer", minimum: 1 }, latest_at: { type: "string" },
	} } },
	rule_fires: { type: "array", items: { type: "object", required: ["member", "count", "latest_at"], properties: {
		member: { type: ["string", "null"] }, count: { type: "integer", minimum: 1 }, latest_at: { type: "string" },
	} } },
	commit_first_try: { type: "object", required: ["status", "attempts", "passed", "refused", "rate_pct"], properties: {
		status: { enum: ["READ", "PARTIAL", "UNVERIFIED"] }, attempts: { type: "integer", minimum: 0 }, passed: { type: "integer", minimum: 0 },
		refused: { type: "integer", minimum: 0 }, rate_pct: { type: ["number", "null"], minimum: 0, maximum: 100 },
	} },
	sources: { type: "object", required: ["gate_events", "gate_contracts", "dcg", "rule_fires"], properties: {
		gate_events: { type: "object", required: ["status", "rows_read", "invalid_rows", "tail_window_bytes", "truncated_before", "incomplete_after"], properties: {
			status: { enum: ["READ", "PARTIAL", "MISSING", "UNAVAILABLE"] }, rows_read: { type: "integer", minimum: 0 },
			invalid_rows: { type: "integer", minimum: 0 }, tail_window_bytes: { type: "integer", minimum: 0 }, truncated_before: { type: "boolean" }, incomplete_after: { type: "boolean" },
		} },
		gate_contracts: { type: "object", required: ["status", "repos_read", "reason"], properties: {
			status: { enum: ["READ", "PARTIAL", "UNAVAILABLE"] }, repos_read: { type: "integer", minimum: 0 }, reason: { type: ["string", "null"] },
		} },
		dcg: { type: "object", required: ["status", "records", "reason"], properties: {
			status: { enum: ["UNATTRIBUTED"] }, records: { type: "null" }, reason: { type: "string" },
		} },
		rule_fires: { type: "object", required: ["status", "records", "reason"], properties: {
			status: { enum: ["PARTIAL", "UNAVAILABLE"] }, records: { type: "null" }, reason: { type: "string" },
		} },
	} },
	text: { type: "string" },
} };
const doctorData: DataSchema = { type: "object", required: [], properties: {}, allOf: [{ oneOf: [
	{ ...statusData, properties: { ...statusData.properties, report: lspReportData, calibration: calibrationData, sessions: sessionData, deep_probe: { oneOf: [deepDoctorData, lspProbeData] }, mcp_sources: { type: "object" } } },
	pushLatencyData,
] }] };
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
const lspPlanData: DataSchema = { type: "object", required: ["overall", "report", "instructions"], properties: {
	overall: { enum: ["DEGRADED", "UNVERIFIED"] }, report: lspReportData,
	instructions: { type: "array", items: { type: "object", required: ["server", "status", "command", "note"], properties: {
		server: { type: "string" }, status: { enum: ["MANUAL", "UNSUPPORTED"] },
		command: { type: ["string", "null"] }, note: { type: "string" },
	} } },
} };
const memoryAuditData: DataSchema = { type: "object", required: ["overall", "audit"], properties: {
	overall: { enum: ["OK", "UNVERIFIED", "FAIL"] },
	audit: { type: "object", required: ["status", "reason", "version", "coverage", "categories"], properties: {
		status: { enum: ["MATCHES", "NO_MATCHES_IN_COVERED_CLASSES", "UNVERIFIED"] },
		reason: { type: "string" }, version: { type: ["string", "null"] },
		coverage: { type: ["object", "null"] }, categories: { type: "object" },
	} },
} };
const infoData: DataSchema = { type: "object", required: ["version", "release", "data_paths", "platform", "omp", "dependencies"], properties: {
	version: { type: "string" }, release: { type: "object" }, data_paths: { type: "object" },
	platform: { type: "object" }, omp: statusData.properties.omp, dependencies: { type: "object" },
} }; const checkoutOwnerData: DataSchema = { type: "object", required: ["overall"], properties: { overall: { enum: ["CREATED", "REFUSED", "NOT_RUN", "RUNNING", "OK", "UNAVAILABLE"] } } };
export type Command = {
	readonly name: string;
	readonly description: string;
	readonly usage: string;
	readonly flags: readonly Flag[];
	readonly dataSchema?: DataSchema;
	/** Route-specific meanings override the global dictionary only on this route. */
	readonly exit_contract?: Readonly<Record<string, unknown>>;
	readonly subcommands?: readonly Command[];
	/** Preserve a runnable parent route while exposing its named children. */
	readonly subcommandOptional?: boolean;
	/** Maximum positional values when a route accepts a small argument grammar. */
	readonly maxArguments?: number;
	readonly argument?: string;
	readonly example: string;
	readonly runnable: boolean;
	readonly mutation?: boolean;
};

export const GLOBAL_FLAGS: readonly Flag[] = [
	{ name: "--json", description: "Return machine-readable JSON (see command help for the result shape)" },
	{ name: "--robot", description: "JSON output without interaction" },
	{ name: "--no-color", description: "Disable terminal styling" },
	{ name: "--help", aliases: ["-h"], description: "Display command or topic help" },
	{ name: "--info", description: "Show executable and dependency identity (standalone, root only)", standalone: true, dataSchema: infoData },
];

const planApply: readonly Flag[] = [
	{ name: "--plan", description: "Inspect without changing files" },
	{ name: "--apply", description: "Request guarded mutation" },
	{ name: "--yes", description: "Confirm the requested mutation in noninteractive mode" },
];

const repairData: DataSchema = { type: "object", required: ["overall", "action", "scope", "changes", "steps", "receipt_id"], properties: {
	overall: { enum: ["UNVERIFIED"] }, action: { enum: ["PLAN", "APPLIED", "UNCHANGED", "PARTIAL"] },
	scope: { enum: ["rules", "policy", "extensions", "state", "skills", "repo-index"] }, changes: { type: "number" },
	steps: { type: "array", items: { type: "object", required: ["action", "path"], properties: {
		action: { type: "string" }, path: { type: "string" }, profile: { type: "string" }, key: { type: "string" }, command: { type: "string" },
	} } }, receipt_id: { type: ["string", "null"] }, backup_id: { type: ["string", "null"] },
} };

const migrateData: DataSchema = { type: "object", required: ["overall", "action"], properties: {
	overall: { enum: ["UNVERIFIED"] }, action: { enum: ["PLAN", "APPLIED"] },
	rows: { type: "array", items: { type: "object", required: ["name", "verdict"], properties: {
		name: { type: "string" }, file: { type: "string" }, legacySha256: { type: "string" },
		manifestSha256: { type: ["string", "null"] }, pluginSha256: { type: ["string", "null"] },
		pluginPath: { type: ["string", "null"] }, verdict: { enum: ["identical-to-plugin", "identical-to-manifest", "edited", "unknown-keep"] },
		overlay: { type: "boolean" }, overlayPath: { type: ["string", "null"] }, unlisted: { type: "boolean" },
		firstDiffLine: { type: ["number", "null"] }, diff: { type: ["string", "null"] },
	} } },
	pluginRules: { type: "number" }, pluginAbsent: { type: "boolean" },
	removable: { type: "number" }, keptCount: { type: "number" }, receipt_id: { type: ["string", "null"] },
	backup_dir: { type: "string" }, removed: { type: "array", items: { type: "string" } },
	kept: { type: "array", items: { type: "string" } },
	verified: { type: "array", items: { type: "object", required: ["name"], properties: {
		name: { type: "string" }, provider: { type: ["string", "null"] }, path: { type: ["string", "null"] },
	} } },
} };

const ruleReviewData: DataSchema = { type: "object", required: ["overall", "status", "scope", "review"], properties: {
	overall: { enum: ["UNVERIFIED", "CONFLICTS", "DELTA", "NO_DELTA_IN_EXERCISED_WITNESSES"] },
	status: { enum: ["COMPLETE", "UNAVAILABLE"] }, scope: { enum: ["MATCHER_PREFIX_ONLY"] },
	reason: { type: ["string", "null"] }, review: { type: ["object", "null"] },
	selectedPacksUnchanged: { type: "boolean" }, identityBracket: { type: ["object", "null"] }, producers: { type: "array" },
} };
const falseFireData: DataSchema = { type: "object", required: ["overall", "scope", "status", "attempts", "original_bytes", "candidate_bytes", "replay_fixture"], properties: {
	overall: { enum: ["REDUCED", "UNCHANGED", "REPRODUCED", "NOT_REPRODUCED", "UNAVAILABLE", "MINIMIZATION_INCOMPLETE", "UNVERIFIED"] },
	scope: { enum: ["NATIVE_G2_G3_FALSE_FIRE"] },
	status: { enum: ["REDUCED", "UNCHANGED", "REPRODUCED", "NOT_REPRODUCED", "UNAVAILABLE", "MINIMIZATION_INCOMPLETE"] },
	attempts: { type: "number" }, original_bytes: { type: "number" }, candidate_bytes: { type: ["number", "null"] },
	replay_fixture: { type: ["object", "null"] },
} };
const serviceData: DataSchema = { type: "object", required: ["overall", "job"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS", "UNAVAILABLE", "UNVERIFIED"] },
	job: { type: "string" }, label: { type: ["string", "null"] }, changed: { type: "boolean" },
	backup: { type: ["string", "null"] }, dry_run: { type: "boolean" }, already_absent: { type: "boolean" },
	checks: { type: "array", items: { type: "object", required: ["id", "status", "message", "remediation"], properties: {
		id: { type: "string" }, status: { enum: ["PASS", "WARN", "FAIL"] }, message: { type: "string" }, remediation: { type: "string" },
	} } },
	receipt: { type: "object" }, detail: { type: "string" }, text: { type: "string" },
} };
const sendData: DataSchema = { type: "object", required: ["overall", "session", "pane", "status"], properties: {
	overall: { enum: ["OK", "NOT_DELIVERED", "PENDING_CONSUME", "UNAVAILABLE", "UNVERIFIED"] },
	session: { type: "string" }, pane: { type: "string" },
	status: { enum: ["OK", "DELIVERED", "NOT_DELIVERED", "UNDELIVERED", "PENDING_SUBMIT", "PENDING_CONSUME", "ACKNOWLEDGED"] }, code: { type: "string" }, request_path: { type: ["string", "null"] }, receipt_path: { type: ["string", "null"] },
	marker: { type: ["string", "null"] }, sends: { type: ["number", "null"] },
	drop_path: { type: ["string", "null"] }, detail: { type: "string" },
	bead_ids: { type: "array", items: { type: "string" } }, no_bead_reason: { type: ["string", "null"] },
	session_file: { type: ["string", "null"] }, offset: { type: ["number", "null"] }, tern_code: { type: "string" },
	pending_path: { type: "string" },
} };
const shaData: DataSchema = { type: "object", required: ["overall", "sha", "hits"], properties: {
	overall: { enum: ["OK", "NOT_FOUND"] },
	sha: { type: "string" }, repos: { type: "array", items: { type: "string" } },
	hits: { type: "array", items: { type: "object" } }, text: { type: "string" },
} };
const custodyData: DataSchema = { type: "object", required: ["code"], properties: {
	overall: { enum: ["GRANTED", "HELD", "DIRTY_UNOWNED", "NOT_RUN", "UNAVAILABLE"] },
	code: { enum: ["GRANTED", "HELD", "DIRTY_UNOWNED", "PROBE_FAILED", "PROBE_TIMEOUT", "USAGE"] },
	schema_version: { type: "string" }, ok: { type: "boolean" }, repo: { type: "string" },
	agent: { type: ["string", "null"] }, as_of: { type: "string" },
	paths: { type: "array", items: { type: "object" } }, authorities: { type: "array", items: { type: "string" } },
	probe_exit: { type: "number" }, error: { type: "string" }, detail: { type: "string" },
} };
const intakeData: DataSchema = { type: "object", required: ["overall", "action"], properties: {
	overall: { enum: ["OK", "FINDINGS", "REFUSED", "UNAVAILABLE"] },
	schema: { type: "string" }, action: { enum: ["DO", "ROUTE", "REFUSE", "PENDING"] },
	bead: { type: ["string", "null"] }, seat: { type: "string" }, role: { type: "string" },
	reply: { type: "string" }, reason: { type: "string" }, roleOverride: { type: "string" },
	row: { type: "object" }, beadArgs: { type: "object" },
	delivery: { type: "object" }, counts: { type: "object" }, counts_line: { type: "string" },
} };
const infraData: DataSchema = { type: "object", required: ["overall", "command"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS", "UNAVAILABLE", "UNVERIFIED"] },
	command: { enum: ["pin", "check", "promote", "undo", "upgrade-plan", "upgrade-verify"] },
	tool: { type: ["string", "null"] }, version: { type: ["string", "null"] },
	status: { type: "string" }, failed_stage: { type: ["string", "null"] },
	stages: { type: "array", items: { type: "object" } },
	log_tail: { type: "string" },
	drift: { type: "array", items: { type: "object" } },
	receipt_id: { type: ["string", "null"] }, drop_path: { type: ["string", "null"] },
	detail: { type: "string" }, text: { type: "string" },
	pins: { type: "array", items: { type: "object" } }, uncovered: { type: "array", items: { type: "object" } },
	dependents: { type: ["array", "null"], items: { type: "string" } }, checked: { type: "number" },
	failures: { type: "array", items: { type: "object" } },
} };
const scratchMineData: DataSchema = { type: "object", required: ["overall", "dirs", "unreleased"], properties: {
	overall: { enum: ["OK", "FINDINGS"] }, unreleased: { type: "number" }, note: { type: "string" },
	dirs: { type: "array", items: { type: "object", required: ["dir", "label", "state", "bin"], properties: {
		dir: { type: "string" }, label: { type: "string" }, state: { enum: ["unreleased", "released", "held", "hold-expired"] },
		bin: { enum: ["throwaway", "evidence", "promote", "hold", "unbinned"] },
	} } },
	ovnfs: { enum: ["present", "absent", "unavailable"] },
	checkouts: { type: "array", items: { type: "object", required: ["name", "path", "dirty", "remove"], properties: {
		name: { type: "string" }, path: { type: "string" }, dirty: { type: "boolean" },
		age_s: { type: ["number", "null"] }, touched_hours_ago: { type: ["number", "null"] }, remove: { type: "string" },
	} } },
	ovnfsNote: { type: "string" },
} };
const scratchGateData: DataSchema = { type: "object", required: ["overall", "point", "owed"], properties: {
	overall: { enum: ["OK", "REFUSED", "UNPROVEN"] }, point: { type: "string" },
	owed: { type: "array", items: { type: "string" } },
} };
const scratchData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS", "UNAVAILABLE", "UNVERIFIED", "PARTIAL"] },
	scanComplete: { type: "boolean" },
	// scratch new: owned root, optional separate export content, TMPDIR line and release capability.
	dir: { type: "string" }, exportDir: { type: "string" }, exportLine: { type: "string" }, capability: { type: "string" },
	roots: { type: "array", items: { type: "string" } },
	rootMetrics: { type: "array", items: { type: "object", required: ["root", "free_pct", "scratch_gb"], properties: {
		root: { type: "string" }, free_pct: { type: ["number", "null"] }, scratch_gb: { type: "number" },
	} } },
	pressure: { enum: ["NORMAL", "WARN", "RECLAIM", "UNKNOWN"] },
	quarantineBuckets: { type: "object", required: ["young", "expiredHeld", "failed", "oldestAgeMs", "readable", "ttlValid"], properties: {
		young: { type: "object", required: ["entries", "bytes"], properties: { entries: { type: "number" }, bytes: { type: "number" } } },
		expiredHeld: { type: "object", required: ["entries", "bytes"], properties: { entries: { type: "number" }, bytes: { type: "number" } } },
		failed: { type: "object", required: ["entries", "bytes"], properties: { entries: { type: "number" }, bytes: { type: "number" } } },
		oldestAgeMs: { type: ["number", "null"] }, readable: { type: "boolean" }, ttlValid: { type: "boolean" },
		unknownSizeEntries: { type: "number" },
	} },
	receipt: { type: "object", properties: {
		started_at: { type: "string" }, finished_at: { type: "string" },
		free_pct_before: { type: ["number", "null"] }, free_pct_after: { type: ["number", "null"] },
		reaped_gb: { type: "number" }, quarantined_gb: { type: "number" }, deleted_gb: { type: "number" },
		failed_count: { type: "number" }, failed_gb: { type: "number" },
		refused_count: { type: "number" }, refused_gb: { type: "number" },
	} },
	sessions: { type: "array", items: { type: "object", required: ["dir", "action", "reason", "sizeBytes", "owner"], properties: {
		dir: { type: "string" }, action: { enum: ["REAP", "QUARANTINE", "DELETE", "LIVE", "SKIP"] },
		reason: { type: "string" }, detail: { type: "string" }, sizeBytes: { type: ["number", "null"] },
		sizeStatus: { enum: ["UNKNOWN"] },
		sizeReason: { enum: ["deadline", "entry-limit", "depth-limit", "unreadable-or-changed"] },
		owner: { type: ["object", "null"], properties: { pid: { type: "number" }, processStart: { type: ["string", "null"] },
			label: { type: "string" }, repo: { type: "string" }, createdAt: { type: "string" }, argv0: { type: ["string", "null"] } } },
		cause: { enum: ["permission", "immutable-flag", "open-fd", "lsof-unavailable", "unknown", "delete-leftover"] },
	} } },
	orphans: { type: "array", items: { type: "object" } },
	killed: { type: "array", items: { type: "object" } },
	expired: { type: "array", items: { type: "object" } },
	reapableBytes: { type: "number" }, quarantinableBytes: { type: "number" },
	totals: { type: "object", required: ["sizeByVerdict", "countByVerdict", "sizeByRoot", "malformedByRoot"], properties: {
		sizeByVerdict: { type: "object", additionalProperties: { type: "number" } },
		countByVerdict: { type: "object", additionalProperties: { type: "number" } },
		sizeByRoot: { type: "object", additionalProperties: { type: "number" } },
		malformedByRoot: { type: "object", additionalProperties: { type: "number" } },
	} },
	unownedActiveRule: { type: "string" },
	gapReport: { type: "object", required: ["rows", "by_agent", "by_class"], properties: {
		rows: { type: "array", items: { type: "object", required: ["dir", "label", "role", "bin", "class", "guard"], properties: {
			dir: { type: "string" }, label: { type: "string" }, agent: { type: ["string", "null"] }, session: { type: ["string", "null"] },
			role: { type: "string" }, bin: { type: "string" }, class: { type: "string" }, reason: { type: "string" },
			action: { enum: ["REAP", "QUARANTINE"] }, bytes: { type: "number" }, age_s: { type: ["number", "null"] }, guard: { type: "string" },
		} } },
		by_agent: { type: "object", additionalProperties: { type: "number" } },
		by_class: { type: "object" },
	} },
} };
const flushPendingData: DataSchema = { type: "object", required: ["overall", "applied", "panes", "stale_steer", "frozen_turn"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS", "UNAVAILABLE"] }, applied: { type: "boolean" },
	panes: { type: "array", items: { type: "object" } }, stale_steer: { type: "array", items: { type: "object" } }, frozen_turn: { type: "array", items: { type: "object" } },
} };
const respawnData: DataSchema = { type: "object", required: ["overall", "applied", "panes"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS", "UNAVAILABLE"] }, applied: { type: "boolean" },
	panes: { type: "array", items: { type: "object" } },
} };
const ciStatusData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["OK", "UNAVAILABLE"] },
	stale_after_ms: { type: "number" },
	repos: { type: "object" },
} };
const loadData: DataSchema = { type: "object", required: ["scope", "overall", "verdict", "sampled_at", "machine", "consumers", "system_groups", "lsp_counts", "heavy_jobs", "contention_streak", "sample_cost_ms", "text"], properties: { scope: { enum: ["load"] }, overall: { enum: ["OK", "CONTENDED"] }, verdict: { enum: ["OK", "CONTENDED"] }, sampled_at: { type: "string" }, machine: { type: "object" }, consumers: { type: "array" }, system_groups: { type: "array" }, lsp_counts: { type: "object" }, heavy_jobs: { type: "array" }, contention_streak: { type: "number" }, sample_cost_ms: { type: "number" }, text: { type: "string" } } };
const scratchReleaseData: DataSchema = { type: "object", required: ["overall", "action", "dir", "changed"], properties: {
	overall: { enum: ["OK", "CHANGED"] }, action: { enum: ["RELEASED"] }, dir: { type: "string" }, changed: { type: "boolean" },
	bin: { enum: ["throwaway", "evidence", "promote", null] }, ref: { type: ["string", "null"] },
} };
const reservationData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["OK", "CHANGED", "REFUSED", "UNVERIFIED"] }, channel: { type: "string" },
	granted: { type: "array" }, conflicts: { type: "array" }, released: { type: "number" }, holds: { type: "array" }, refused: { type: "array" }, snapshot_age_s: { type: ["number", "null"] }, ended: { type: "array" }, stale: { type: "array" }, stale_limit_minutes: { type: "number" },
} };
const scratchUseData: DataSchema = { type: "object", required: ["overall", "action", "dir", "users"], properties: {
	overall: { enum: ["CHANGED"] }, action: { enum: ["USER_REGISTERED", "USER_REMOVED"] }, dir: { type: "string" },
	user: { type: ["object", "null"] }, users: { type: "array" }, pruned: { type: "array" },
} };
const convergeData: DataSchema = { type: "object", required: ["repo", "state", "reason", "applied", "pushed", "conflicts", "elapsed_s"], properties: {
	repo: { type: "string" }, state: { enum: ["AHEAD", "FAST_FORWARD", "MERGED", "REFUSED", null] },
	reason: { type: ["string", "null"] }, applied: { type: "boolean" }, pushed: { type: "boolean" },
	conflicts: { type: "array", items: { type: "object", required: ["path", "kind"], properties: {
		path: { type: "string" }, kind: { type: "string" }, detail: { type: "string" },
		class: { enum: ["true_divergence"] }, hint: { enum: ["theirs_behind", "ours_behind"] },
	} } },
	old: { type: "string" }, up: { type: "string" }, new_head: { type: "string" },
	paths: { type: "number" }, resolutions: { type: "object" }, elapsed_s: { type: "number" },
	worktree_written: { type: "number" }, index_updated: { type: "number" },
	races: { type: "array", items: { type: "string" } },
	restore_skipped: { type: "array", items: { type: "string" } },
	published_commits: { type: "number" }, remote_after: { type: "string" },
	transport_ms: { type: "object", required: ["push", "hosted_verify"], properties: {
		push: { type: "number" }, hosted_verify: { type: "number" },
	} },
} };
const landCheckData = { type: "object", required: ["status", "path", "sha256", "selected_executable", "selected_version", "candidate_sha", "checked_sha", "pushed_sha", "exit_code"], properties: {
	status: { enum: ["PASS", "FAIL", "SKIP", "UNRUN"] }, path: { type: "string" }, sha256: { type: ["string", "null"] }, candidate_sha256: { type: ["string", "null"] },
	reason: { type: "string" }, selected_executable: { type: ["string", "null"] }, selected_version: { type: ["string", "null"] },
	candidate_sha: { type: ["string", "null"] }, checked_sha: { type: ["string", "null"] }, pushed_sha: { type: ["string", "null"] }, exit_code: { type: ["number", "null"] },
} } as const;
// A refusal before anything was committed carries only overall and check; the rest appears once the land got that far.
const landData: DataSchema = { type: "object", required: ["overall", "check"], properties: {
	overall: { enum: ["PUSHED", "REFUSED", "UNRUN"] },
	commit: { type: ["string", "null"] }, candidate_sha: { type: ["string", "null"] }, pushed_sha: { type: ["string", "null"] }, stranded_commit: { type: ["string", "null"] }, owner: { type: "string" },
	paths: { type: "array", items: { type: "string" } }, base: { type: "string" },
	localMain: { type: "string" }, convergence: convergeData, check: landCheckData, phases: { type: "object" },
	release_qualification: { enum: ["DEFERRED_TO_RELEASE", "SCHEDULED", "OPTED_OUT", "UNAVAILABLE"] },
	admission_timeout: { type: "object", required: ["step"], properties: {
		step: { enum: ["parent_policy", "parent_export", "parent_gate"] },
		last_observed_stage: { type: ["string", "null"] }, matching_terminal_seen: { type: "boolean" },
		child_timed_out: { type: "boolean" }, child_elapsed_ms: { type: "number" }, parent_cleanup_ms: { type: "number" },
	} },
	timing_ms: { type: "object", required: ["total", "tip_lock", "attempts"], properties: {
		total: { type: "number" }, tip_lock: { type: "number" }, attempts: { type: "array", items: { type: "object", properties: {
			preflight: { type: "number" }, parent_export: { type: "number" }, admission: { type: "number" },
			checkout_construct: { type: "number" }, publication: { type: "number" }, canonical_catch_up: { type: "number" },
			post_push_evidence: { type: "number" }, checkout_release: { type: "number" },
		} } },
	} },
	ovnfs: { enum: ["present", "absent", "unavailable"] }, checkoutScan: { enum: ["OK", "TIMED_OUT", "SKIPPED", "UNAVAILABLE"] },
	checkoutsRemoved: { type: "array", items: { type: "string" } },
	checkoutsKept: { type: "array", items: { type: "object", required: ["name", "unappliedPaths"], properties: { name: { type: "string" }, unappliedPaths: { type: "array", items: { type: "string" } } } } },
	checkoutsMatching: { type: "array", items: { type: "string" } },
	checkout_text: { type: "string" }, text: { type: "string" },
	exact_parent: { type: "object", required: ["candidate", "base", "checkout", "checkout_removed"], properties: { candidate: { type: "string" }, base: { type: "string" }, checkout: { type: "string" }, checkout_removed: { type: "boolean" } } },
	exact_parent_rebase: { type: "object", required: ["attempts","root_candidate","candidate","base","range_diff","commits","reviewed_diff_sha256","published_diff_sha256"], properties: {
		attempts: { type: "number" }, root_candidate: { type: "string" }, candidate: { type: "string" }, base: { type: "string" },
		range_diff: { enum: ["IDENTICAL"] }, commits: { type: "number" },
		reviewed_diff_sha256: { type: "string" }, published_diff_sha256: { type: "string" } } },
	exact_parent_queue: { type: "object", required: ["approved_diff_sha256", "reviewed_diff_sha256", "root_candidate", "candidate", "base"], properties: {
		approved_diff_sha256: { type: "string" }, reviewed_diff_sha256: { type: "string" },
		root_candidate: { type: "string" }, candidate: { type: "string" }, base: { type: "string" } } },
	local_reconcile: { type: "object", required: ["state", "applied", "new_head", "reason"], properties: { state: { type: ["string", "null"] }, applied: { type: "boolean" }, new_head: { type: ["string", "null"] }, reason: { type: ["string", "null"] } } },
}, allOf: [{
	if: { properties: { overall: { const: "PUSHED" } } },
	then: { required: ["commit", "candidate_sha", "pushed_sha", "owner", "paths", "base", "convergence"], properties: { commit: { type: "string" }, pushed_sha: { type: "string" } } },
}] };
const pushCheckData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["PASS", "FAIL", "SKIP", "UNRUN"] },
	commit: { type: ["string", "null"] }, tree: { type: ["string", "null"] }, check_sha256: { type: ["string", "null"] }, rc: { type: ["number", "null"] },
	check: landCheckData, text: { type: "string" },
} };
const fullSuiteVerdictData: DataSchema = { type: "object", required: ["overall", "repo_key", "store", "records", "text"], properties: {
	overall: { enum: ["OK"] }, repo_key: { type: "string" }, store: { type: "string" }, text: { type: "string" },
	records: { type: "array", items: { type: "object", required: ["tree", "judge", "verdict", "integrity", "reason", "record"], properties: {
		tree: { type: ["string", "null"] }, judge: { type: ["object", "null"] }, verdict: { enum: ["PASS", "FAIL", null] },
		integrity: { enum: ["VALID", "INVALID"] }, reason: { type: "string" }, record: { type: "string" },
	} } },
} };
const indexLockData: DataSchema = { type: "object", required: ["overall", "verdict"], properties: {
	overall: { enum: ["OK", "CHANGED", "FINDINGS"] },
	verdict: { enum: ["NOT_FOUND", "NON_EMPTY", "TOO_YOUNG", "UNKNOWN", "APPLY_REFUSED", "HELD", "WOULD_MOVE", "CHANGED", "BUSY", "REAPED"] },
	receipt: { type: ["object", "null"] },
	holders: { type: "array" },
	orphaned_git_helpers: { type: "array" },
	git_helper_report: { enum: ["OK", "UNKNOWN"] },
	results: { type: "array" },
	ledger: { type: ["string", "null"] },
	ledgerAppended: { type: ["boolean", "null"] },
} };
const missionData: DataSchema = { type: "object", required: ["overall", "mission_file", "identity", "stage", "pillars", "errors", "no_claim"], properties: {
	overall: { enum: ["VALID", "UNREGISTERED", "INVALID"] }, mission_file: { type: "string" },
	identity: { type: ["string", "null"] }, stage: { type: ["string", "null"] },
	pillars: { type: "array", items: { type: "object", required: ["id", "clause", "check", "status", "path", "sha256", "command_sha256"], properties: {
		id: { type: "string" }, clause: { type: "string" }, check: { type: "string" }, status: { enum: ["REGISTERED", "UNREGISTERED"] },
		path: { type: ["string", "null"] }, sha256: { type: ["string", "null"] }, command_sha256: { type: ["string", "null"] }, reason: { type: "string" },
	} } },
	errors: { type: "array", items: { type: "string" } }, no_claim: { type: "string" },
} };

const lessonData: DataSchema = { type: "object", required: ["overall", "entry", "commit"], properties: {
	overall: { enum: ["OK"] }, entry: { type: "object" }, commit: { type: ["object", "null"] },
	lesson_id: { type: "string" },
} };
const lessonsDoctorData: DataSchema = { type: "object",
	required: ["overall", "log_status", "log_path", "activity_status", "findings", "agents", "close_followup", "text"],
	properties: {
		overall: { enum: ["OK", "FAIL", "UNVERIFIED", "NOT_RUN"] }, log_status: { type: "string" }, log_path: { type: "string" },
		activity_status: { type: "string" },
		findings: { type: "array", items: { type: "object", required: ["code", "status", "message"], properties: {
			code: { type: "string" }, status: { enum: ["FAIL", "UNVERIFIED"] }, message: { type: "string" },
			agent: { type: "string" }, line: { type: "number" } } } },
		agents: { type: "array", items: { type: "object", properties: {
			agent: { type: "string" }, last_checkin_at: { type: ["string", "null"] }, last_activity_at: { type: "string" },
			overdue: { type: "boolean" }, overdue_minutes: { type: ["number", "null"] } } } },
		close_followup: { type: "object", required: ["closed", "followed_by_checkin", "share"], properties: {
			closed: { type: ["number", "null"] }, followed_by_checkin: { type: ["number", "null"] }, share: { type: ["number", "null"] } } },
		text: { type: "string" },
	} };

export const COMMANDS: readonly Command[] = [...TICKLOOP_COMMANDS, WORKTREE_COMMAND, TOOLS_COMMAND, SKILLS_COMMAND, GOAL_SWAP_COMMAND,
	{ name: "frontend", description: "Verify the 30 frontend foundations against the project build", usage: "frontend check [FLAGS]", flags: [],
		example: "omp-kit frontend check", runnable: false, subcommands: [
			{ name: "check", description: "Run this project's trusted verifier commands and bind their results to the build and decisions", usage: "frontend check [FLAGS]", flags: [
				{ name: "--in", value: "PATH", description: "Check one explicit decisions file; a sole look is selected by default" }, { name: "--look", value: "NAME", description: "Check only NAME.frontend.foundations.json in the current directory" },
				{ name: "--all", description: "Explicitly check every look in the current directory" }, { name: "--foundations", value: "PATH", description: "Foundation reference, default the installed reference" },
				{ name: "--evidence", value: "PATH", description: "Read and recheck a prior evidence file" },
				{ name: "--write-evidence", value: "PATH", description: "Seal evidence at this path outside the build" },
				{ name: "--approval", value: "PATH", description: "Owner approval file naming the exact build and criteria digests" },
				{ name: "--require-approval", description: "Refuse unless explicit owner approval matches both digests" },
				{ name: "--selftest", description: "Run the checker, renderer and planted negatives in owned fixtures" },
				{ name: "--check", value: "PATH", description: "In selftest only, replay an alternate Node checker" },
				{ name: "--sealer", value: "PATH", description: "In selftest only, use a separate Node checker to seal fixture inputs" },
				{ name: "--build-reference", value: "PATH", description: "In selftest only, replay an alternate Node renderer" },
				{ name: "--approval-decisions-only", description: "In selftest only, replay just the two exact-approval negative controls" },
			], example: "omp-kit frontend check --require-approval --approval frontend.approval.json", runnable: false,
				dataSchema: { type: "object", required: ["overall", "text"], properties: { overall: { enum: ["VERIFIED", "SELFTEST_PASS", "REFUSED"] }, text: { type: "string" } } } },
		] },
	{ name: "backend", description: "Verify 24 backend foundations against an approved repository", usage: "backend init|check [FLAGS]", flags: [],
		example: "omp-kit backend check --prepare-approval", runnable: false, subcommands: [
			{ name: "init", description: "Scaffold the project decisions without overwriting by default", usage: "backend init [FLAGS]", flags: [
				{ name: "--out", value: "PATH", description: "Write decisions to this file, default backend.foundations.json" },
				{ name: "--force", description: "Allow overwriting an existing decisions file" },
				{ name: "--in", value: "PATH", description: "Foundation reference, default the installed reference" },
				{ name: "--repo-dir", value: "PATH", description: "Repository tree to verify, default ." },
				{ name: "--service-url", value: "URL", description: "HTTP(S) service URL passed to verifiers, never used as evidence" },
			], example: "omp-kit backend init", runnable: false, mutation: true,
				dataSchema: { type: "object", required: ["overall", "text"], properties: { overall: { enum: ["INITIALIZED", "REFUSED"] }, text: { type: "string" } } } },
			{ name: "check", description: "Authenticate approval before running any project verifier", usage: "backend check [FLAGS]", flags: [
				{ name: "--in", value: "PATH", description: "Decisions file, default backend.foundations.json" },
				{ name: "--foundations", value: "PATH", description: "Foundation reference, default the installed reference" },
				{ name: "--evidence", value: "PATH", description: "Read and recheck a prior evidence file" },
				{ name: "--write-evidence", value: "PATH", description: "Seal evidence to a new file outside the verified tree" },
				{ name: "--approval", value: "PATH", description: "Required signed owner approval for the exact tree, criteria and reference" },
				{ name: "--prepare-approval", description: "Print the exact approval payload; do not execute project commands" },
				{ name: "--selftest", description: "Run only the shipped fixture controls, not project verifiers" },
			], example: "omp-kit backend check --approval backend.approval.json", runnable: false,
				dataSchema: { type: "object", required: ["overall", "text"], properties: { overall: { enum: ["VERIFIED", "NEEDS_JUDGE", "APPROVAL_PAYLOAD", "SELFTEST_PASS", "REFUSED"] }, text: { type: "string" } } } },
		] },
	{ name: "rch", description: "Native remote-build lifecycle; no replacement daemon or cache policy", usage: "rch lease [FLAGS] -- COMMAND [ARG ...]", flags: [], example: "omp-kit rch lease --slots 2 --plan -- cargo test --locked -j 2", runnable: false, subcommands: [
		{ name: "lease", description: "Observe, reclaim under native policy, admit, execute and verify next-agent readiness", usage: "rch lease --slots N [--worker ID] [--project PATH] [--plan | --apply --yes] -- COMMAND [ARG ...]", argument: "COMMAND", flags: [
			...planApply,
			{ name: "--slots", value: "N", description: "Required native admission capacity for this command; required, not a slot reservation" },
			{ name: "--worker", value: "ID", description: "Require this exact configured worker; never silently repin" },
			{ name: "--project", value: "PATH", description: "Canonical build working directory; defaults to current directory" },
			{ name: "--job", description: "Native arbitrary-job mode, preserving its output and remote exit" },
			{ name: "--result-dir", value: "PATH", repeatable: true, description: "Native job output directory to return, including after failure" },
			{ name: "--require-tool", value: "NAME@VERSION", repeatable: true, description: "Exact native worker tool qualification" },
			{ name: "--base", value: "REV", description: "Native immutable source base" },
			{ name: "--dependency-base", value: "PATH=REV", repeatable: true, description: "Native dependency base" },
			{ name: "--overlay-path", value: "PATH", repeatable: true, description: "Native explicitly owned overlay path" },
			{ name: "--clean-overlay", description: "Native clean overlay mode" },
			{ name: "--no-overlay", description: "Native base-only mode" },
			{ name: "--source-content-receipt", description: "Request native source-content evidence" },
		], example: "omp-kit rch lease --slots 2 --worker contabo-3 --apply --yes -- cargo test --locked -j 2", runnable: false, mutation: true,
			dataSchema: { type: "object", required: ["overall", "cycle", "text"], properties: { overall: { enum: ["PLAN", "REFUSED", "COMPLETE", "BUILD_FAILED", "CANCELLED", "UNREADY"] }, cycle: { type: "object" }, text: { type: "string" } } },
		},
	] },
	// DISKADMIT1 (ompkit-774u.9.8): the one admission rule for creators of large bytes, exposed to the
	// Python creators so they cannot drift from src/disk-stage.ts. Exit 0 admitted, 10 refused, 1 unjudged.
	{ name: "disk-admit", description: "Admit an expected byte count against the target volume's floor (14% of its size, OMP_KIT_DISK_FLOOR_PCT) plus sbh's reserve burst q99 (OMP_KIT_DISK_BURST_BYTES, a fixed 5 GiB when sbh is absent). The judged capacity is the volume's counted free space plus the purgeable space Foundation reports as reclaimable for an important write (DISKPURGEABLE1); it falls back to counted free when that reading is unavailable. Refuses (exit 10) when capacity minus the expected bytes would fall under floor + burst, and (exit 1) when the volume cannot be inspected", usage: "disk-admit --bytes N [--path DIR]", flags: [
		{ name: "--bytes", value: "N", description: "Expected bytes the caller will write before it creates anything" },
		{ name: "--path", value: "DIR", description: "Target volume path; default the working directory" },
	], example: "omp-kit disk-admit --bytes 3221225472 --path . --json", runnable: false },

	{ name: "heavy", description: "Run one command at nice 10 after slot and disk checks; machine load alone never defers admission. Exit 75 when admission is deferred (queue wait max_wait_s), 124 when the admitted child outruns its runtime budget, 69 when no disk observer is available (load.json disk_observer sbh|statfs|auto, optional disk_floor_pct)", usage: "heavy [--priority release] [--label LABEL] [--lane NAME] [--no-wait] [--max-runtime SECONDS] [--disk-observer statfs|sbh|auto] -- COMMAND [ARG ...]", argument: "COMMAND", flags: [
		{ name: "--priority", value: "release", description: "Prefer a due release over queued ordinary work; wait up to 3600 seconds. Disk and slot checks still apply." },
		{ name: "--label", value: "LABEL", description: "Name the job in load census records" },
		{ name: "--lane", value: "NAME", description: "Acquire a named lane in the shared heavy queue; load.json lane_slots.<name> sets capacity (default 1), in addition to global slots. Queued runs name holders and held time; dead child incarnations release the lease. The foreground command must wait for descendants; detached work is not covered" },
		{ name: "--no-wait", description: "Return exit 75 instead of waiting when admission is unavailable" },
		{ name: "--max-runtime", value: "SECONDS", description: "Runtime budget separate from admission: flag > label table load.json runtime_budget_s.<label> > config/heavy-labels.json > none for undeclared labels. Expiry names the bound and source (flag | label table); SIGTERM, SIGKILL 10 s later, exit 124 RUNTIME_BUDGET_EXCEEDED" },
		{ name: "--disk-observer", value: "statfs|sbh|auto", description: "Disk observer for this call, overriding load.json; statfs admits on physical bytes (10 GiB) and never consults sbh" },
	], example: "omp-kit heavy --label cli-tests -- bun test tests/cli", runnable: true, subcommandOptional: true, subcommands: [
		{ name: "check-lease", description: "Verify that this process descends from a live heavy slot with LABEL; take no slot and run no child. Exit 4 when unproved", usage: "heavy check-lease LABEL [--priority release]", argument: "LABEL",
			flags: [{ name: "--priority", value: "release", description: "Require release priority on the inherited slot" }],
			example: "omp-kit heavy check-lease local-release --priority release --json", runnable: false },
	], exit_contract: {
		10: { meaning: "Disk stage refuses heavy work", retryable: false, remediation: "Restore disk capacity before retrying." },
		69: { meaning: "Disk observer prerequisite unavailable", retryable: false, remediation: "Configure an available disk observer." },
		75: { meaning: "Admission deferred or queue wait exhausted", retryable: true },
		124: { meaning: "Admitted child runtime budget exceeded", retryable: false },
		child: "Raw child exit code passthrough, unchanged; kit category and retryability meanings do not apply. Decide retry from the child's own contract.",
	} },
	{ name: "grader", description: "Select the next prioritized action for an idle grader", usage: "grader next [--repo PATH] [--agent NAME]", flags: [],
		example: "omp-kit grader next --repo . --json", runnable: false, subcommands: [
			{ name: "next", description: "Select from typed priority queues; reports unavailable sources instead of treating them as empty", usage: "grader next [--repo PATH] [--agent NAME]", flags: [
				{ name: "--repo", value: "PATH", description: "Repository to inspect (default: current directory)" },
				{ name: "--agent", value: "NAME", description: "Grader identity (default: AGENT_NAME)" },
			], example: "omp-kit grader next --repo . --json", runnable: false, dataSchema: GRADER_NEXT_DATA_SCHEMA },
		] },
	{ name: "next", description: "Recommend one next loop action and the skills that apply to current changes, without changing anything", usage: "next --role worker|director [--repo PATH] [--agent NAME]", flags: [
		{ name: "--role", value: "worker|director", description: "Required loop role: worker or director" },
		{ name: "--repo", value: "PATH", description: "Repository to inspect (default: current directory)" },
		{ name: "--agent", value: "NAME", description: "Agent identity (default: AGENT_NAME)" },
		{ name: "--full-facts", description: "Include complete adapter payloads instead of the default facts summary" },
	], example: "omp-kit next --role worker --json", runnable: true, dataSchema: NEXT_DATA_SCHEMA },
	{ name: "converge", description: "Report or owner-resolve shared-main convergence without overwriting peer state", usage: "converge --repo PATH [--apply [--yes]] [--push] [--no-fetch] [--ours PATH]... [--theirs PATH]...", flags: [
		{ name: "--repo", value: "PATH", description: "Canonical Git repository to converge; required" },
		{ name: "--apply", description: "Apply the reviewed path-scoped integration to shared main" }, { name: "--yes", description: "Confirm the requested mutation in noninteractive mode" },
		{ name: "--push", description: "Apply and publish shared main with an ordinary non-force push" },
		{ name: "--no-fetch", description: "Use the current origin/main snapshot without fetching" },
		{ name: "--ours", value: "PATH", repeatable: true, description: "Explicit owner decision to keep the integrated local path" },
		{ name: "--theirs", value: "PATH", repeatable: true, description: "Explicit owner decision to take the origin path" },
	], example: "omp-kit converge --repo . --json", runnable: false, mutation: true, dataSchema: convergeData },
	{ name: "writewatch", description: "Inspect bounded filesystem path observations and their coverage", usage: "writewatch census|coverage", flags: [
		{ name: "--state", value: "DIR", description: "Journal directory; defaults to writewatch/bounded-v1 under the user's state root" },
	], subcommands: [
		{ name: "census", description: "Report producer budgets and name undeclared paths for the observed portion of a window",
			usage: "writewatch census [--hours HOURS] [--top N] [--registry PATH] [--state DIR]", flags: [
				{ name: "--hours", value: "HOURS", description: "Requested lookback, default 24 hours; the report shows actual coverage" },
				{ name: "--top", value: "N", description: "Paths to show per section (1–200), default 15" },
				{ name: "--registry", value: "PATH", description: "Producer-class registry; defaults to the shipped registry" },
			], example: "omp-kit writewatch census --hours 24 --json", runnable: false },
		{ name: "coverage", description: "Report the journal's freshness, size and detected gaps (not writer identity)",
			usage: "writewatch coverage [--require-bounded|--require-gap-free] [--state DIR]", flags: [
				{ name: "--require-bounded", description: "Require a fresh, in-budget journal; reported gaps are allowed" },
				{ name: "--require-gap-free", description: "Also reject reported gaps" },
			], example: "omp-kit writewatch coverage --require-bounded --json", runnable: false },
	], example: "omp-kit writewatch census", runnable: false },
	{ name: "graph", description: "Inspect and repair bead graph hygiene per goal label", usage: "graph hygiene [--repo PATH] [--repair --yes] [--actor NAME]", flags: [], subcommands: [{ name: "hygiene", description: "Report loose beads, stale assignments and unclaimable bv picks per goal; --repair --yes releases only stale assignments", usage: "graph hygiene [--repo PATH] [--repair --yes] [--actor NAME]", flags: [{ name: "--repo", value: "PATH", description: "Repository to inspect (default: current directory)" }, { name: "--repair", description: "Release only the stale assignments in the report" }, { name: "--yes", description: "Confirm --repair in noninteractive mode" }, { name: "--actor", value: "NAME", description: "Actor for repair comments (default: AGENT_NAME)" }], example: "omp-kit graph hygiene --repo . --json", runnable: false, mutation: true }], example: "omp-kit graph hygiene --repo . --json", runnable: false },
	{ name: "state", description: "Answer a state question by running the probe and printing it: hold PATH, landed SHA, tip", usage: "state hold PATH | state landed SHA | state tip [--repo PATH]", argument: "QUERY", maxArguments: 2, flags: [
		{ name: "--repo", value: "PATH", description: "Repository to probe; defaults to OMP_KIT_REPO or the current directory" },
	], example: "omp-kit state landed 811ada2f --json", runnable: false, mutation: false },
	{ name: "land", description: "Commit exactly reserved paths to shared main and publish through owner-resolved convergence", usage: "land --paths PATH... (--message MSG | --message-file FILE) --apply --yes [--checkout NAME] [--keep-checkout] | land --patch FILE [--base SHA] (--message MSG | --message-file FILE) --apply --yes [--checkout NAME] [--keep-checkout] | land --checkout NAME --bead ID --review auto (--message MSG | --message-file FILE) --apply --yes | land --exact-parent SHA [--queue --approved-diff SHA256] --apply --yes", flags: [
		{ name: "--paths", value: "PATH", repeatable: true, description: "Exact repository-relative file path; repeat for each reserved file (path mode; refused with --patch)" },
		{ name: "--patch", value: "FILE", description: "Caller-produced unified diff whose selected hunks are reconstructed onto fresh origin/main (patch mode; refused with --paths)" },
		{ name: "--base", value: "SHA", description: "Base commit the patch was produced from; must apply cleanly there and is recorded as an Authored-On trailer (patch mode only)" },
		{ name: "--message", value: "MSG", aliases: ["-m"], description: "Commit message for the shared-main commit" },
		{ name: "--message-file", value: "FILE", description: "Read the commit message from a regular file of at most 64 KiB instead of --message" },
		{ name: "--apply", description: "Request owner-bound save and publication" },
		{ name: "--yes", description: "Confirm publication in noninteractive mode" },
		{ name: "--checkout", value: "NAME", description: "Pin checkout removal to this named ovnfs checkout after publishing; without it land removes every matching checkout whose whole diff was published" },
		{ name: "--bead", value: "ID", description: "Bead under review (review mode; refused without --checkout and --review auto)" },
		{ name: "--review", value: "MODE", description: "Review mode: auto runs the bead acceptance, one independent-session review (in your seat; verify stays the non-author gate), then reserve and land in one act (refused with --paths/--patch/--base)" },
		{ name: "--keep-checkout", description: "Keep all ovnfs checkouts instead of removing fully-landed matches after publishing" },
		{ name: "--exact-parent", value: "SHA", description: "Publish one reviewed commit whose sole parent is fresh origin/main from a private ovnfs checkout while local main keeps its unpushed commits; then merge origin into local main (exact-parent mode; refused with every other mode flag)" },
		{ name: "--allow-absent-pr-ci", value: "DECISION_ID", description: "Bootstrap exception to J-2026-12-11-34 for a commit no pull request carries yet: a decision-ledger id (J-YYYY-MM-DD-NN) that authorized it; the reading and the id are recorded in the ledger. Free text and heads that already have a pull request are refused" },
		{ name: "--queue", description: "LANDQUEUE1: land a reviewed single-commit candidate whose parent is an ancestor of origin/main through the merge queue - re-parent onto fresh origin/main, prove the patch digest, refuse an inherited trunk change, run the gate on the published sha; refused without --exact-parent and --approved-diff" },
		{ name: "--approved-diff", value: "SHA256", description: "The reviewed patch's digest (sha256 of `git diff <candidate>^ <candidate> --`), which the queue binds the re-parented successor to; a different digest is refused rather than published (queue mode only)" },
	], example: "omp-kit land --paths src/a.ts --message 'fix: x [pending]' --apply --yes --json", runnable: false, mutation: true, dataSchema: landData },
	{ name: "pr", description: "Publish a candidate to the seat's own wip/<agent>/<bead-slug> branch and open or update its pull request, so hosted CI runs on that exact commit before land (J-2026-12-11-34)", usage: "pr open --bead ID [--reviewer NAME] [--base BRANCH] [--slug SUFFIX] [--repo PATH]", flags: [], subcommands: [
		{ name: "open", description: "Push the exact HEAD commit to refs/heads/wip/<agent>/<bead-slug> and open or update the pull request carrying it", usage: "pr open --bead ID [--reviewer NAME] [--base BRANCH] [--repo PATH]", flags: [
			{ name: "--bead", value: "ID", description: "Bead the pull request records in its body and title" },
			{ name: "--reviewer", value: "NAME", description: "Reviewer recorded in the pull request body" },
			{ name: "--base", value: "BRANCH", description: "Pull request base branch (default: main)" },
			{ name: "--slug", value: "SUFFIX", description: "Branch suffix under the caller's own wip/<agent>/ prefix (default: the bead id); a rework that cannot fast-forward the reviewed branch uses this" },
			{ name: "--repo", value: "PATH", description: "Git repository to publish from (default: current directory)" },
		], example: "omp-kit pr open --bead br-123 --reviewer Reviewer --json", runnable: false, mutation: true },
	], example: "omp-kit pr open --bead br-123 --json", runnable: false }, { name: "shipsignal", description: "Read-only fleet pipeline view: per pod the oldest reviewed unshipped change with its age, first unpassed stage and owner, and per liveset seat the kit bytes bound to the release journal or UNKNOWN", usage: "shipsignal [--json]", flags: [], example: "omp-kit shipsignal --json", runnable: false, mutation: false },
	{ name: "push-check", description: "Run the repo's committed .omp/push-check against a commit and record the verdict the author handoff reads", usage: "push-check --commit SHA [--repo PATH]", flags: [
		{ name: "--commit", value: "SHA", description: "Commit whose tree the HEAD push-check runs against" },
		{ name: "--repo", value: "PATH", description: "Git repository holding the check and commit (default: current directory)" },
	], example: "omp-kit push-check --commit <sha> --json", runnable: false, mutation: true, dataSchema: pushCheckData },
	{ name: "ovnfs-land", description: "Serialize committed worker-checkout landing into shared main without stash, rebase or ovnfs apply", usage: "ovnfs-land --repo PATH --checkout PATH --base SHA --apply --yes", flags: [
		{ name: "--repo", value: "PATH", description: "Shared Git checkout root, with main checked out" },
		{ name: "--checkout", value: "PATH", description: "Committed worker root (Worktrunk linked worktree, ovnfs checkout or independent Git copy)" },
		{ name: "--base", value: "SHA", description: "Worker's original base commit; touched paths must be untouched on main since this base" },
		{ name: "--apply", description: "Replay each admitted worker commit and push through normal hooks" },
		{ name: "--yes", description: "Confirm mutation and publication in noninteractive mode" },
	], example: "omp-kit ovnfs-land --repo . --checkout /path/to/worker --base BASE --apply --yes --json", runnable: false, mutation: true, dataSchema: {
		type: "object", required: ["overall", "text"], properties: {
			overall: { enum: ["PUSHED", "REFUSED"] }, text: { type: "string" }, paths: { type: "array", items: { type: "string" } },
			base: { type: ["string", "null"] }, commit: { type: ["string", "null"] }, applied: { type: "boolean" },
			commits: { type: "array", items: { type: "string" } },
			published: { type: "boolean" }, reason: { type: "string" },
		},
	} },
	{ name: "save", description: "Commit your reserved paths and publish them in one step (land with one-line output)", usage: "save -m MSG -- PATH...", flags: [
		{ name: "--message", value: "MSG", aliases: ["-m"], description: "Commit message for the shared-main commit" },
	], example: "omp-kit save -m 'fix: publish reserved path' -- src/owned.ts", runnable: false, mutation: true, dataSchema: landData },
	{ name: "full-suite", description: "Inspect the shared full-suite verdict store", usage: "full-suite verdict list [TREE] [--repo PATH] | full-suite verdict get TREE [--repo PATH]", flags: [], subcommands: [
		{ name: "verdict", description: "List every stored full-suite verdict, including invalid records", usage: "full-suite verdict list [TREE] [--repo PATH] | full-suite verdict get TREE [--repo PATH]", argument: "ACTION [TREE]", maxArguments: 2, flags: [
			{ name: "--repo", value: "PATH", description: "Git repository whose shared verdict store to inspect (default: current directory)" },
		], example: "omp-kit full-suite verdict list --repo . --json", runnable: false, dataSchema: fullSuiteVerdictData },
	], example: "omp-kit full-suite verdict list --repo . --json", runnable: false, dataSchema: textData },
	{ name: "status", description: "Inspect kit and OMP presence without changing configuration", usage: "status", flags: [], example: "omp-kit status --json", runnable: true, dataSchema: statusData },
	{ name: "lessons", description: "Append evidence-backed lessons or corrections without rewriting history", usage: "lessons add --class CLASS --what TEXT --evidence TEXT [--kind LESSON|GAP|NEGATIVE|CORRECTION] [--superseded-by ID|DOC] [--corrects ID] [--applies-to repo|fleet] [--project PATH] [--commit --bead ID]", flags: [], subcommands: [
		{ name: "add", description: "Append a validated lesson; CORRECTION retires an earlier record by stable id", usage: "lessons add --class CLASS --what TEXT --evidence TEXT [--kind LESSON|GAP|NEGATIVE|CORRECTION] [--superseded-by ID|DOC] [--corrects ID] [--applies-to repo|fleet] [--project PATH] [--commit --bead ID]", flags: [
			{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
			{ name: "--kind", value: "KIND", description: "LESSON, GAP, NEGATIVE or CORRECTION; defaults to LESSON" },
			{ name: "--class", value: "CLASS", description: "Canonical lesson class or OTHER:name" },
			{ name: "--what", value: "TEXT", description: "Concrete lesson or observed defect" },
			{ name: "--evidence", value: "TEXT", description: "Evidence supporting the lesson; required" },
			{ name: "--superseded-by", value: "ID|DOC", description: "Replacement lesson id or repo-relative path#anchor/path:line; never treats a missing target as current advice" },
			{ name: "--corrects", value: "ID", description: "Earlier lesson id retired by this CORRECTION; existing log rows are never rewritten" },
			{ name: "--applies-to", value: "repo|fleet", description: "Lesson applicability; new records default to repo, missing legacy scope remains unresolved" },
			{ name: "--bead", value: "ID", description: "Related bead and normal commit trailer; required with --commit" },
			{ name: "--commit", description: "Commit only the clean lesson path on main and publish main; refuses existing path dirt" },
		], example: "omp-kit lessons add --class MISSING_EDGE --what 'Caller was unwired' --evidence 'native CLI exit 2' --bead br-123 --commit --json", mutation: true, runnable: true, dataSchema: lessonData },
		{ name: "doctor", description: "Read-only lessons doctor: log validity, overdue close check-ins and the close-to-checkin follow-up share", usage: "lessons doctor [--project PATH] [--interval-min N] [--now ISO] [--tracker PATH] [--json]", flags: [
			{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
			{ name: "--interval-min", value: "N", description: "Check-in interval in minutes; defaults to 120" },
			{ name: "--now", value: "ISO", description: "As-of instant for a replay; defaults to now" },
			{ name: "--tracker", value: "PATH", description: "Tracker root for close activity; defaults to the project when it has .beads" },
		], example: "omp-kit lessons doctor --project . --json", runnable: true, dataSchema: lessonsDoctorData },
	], example: "omp-kit lessons add --class MISSING_EDGE --what 'Caller was unwired' --evidence 'native CLI exit 2' --json", runnable: true, dataSchema: textData },
	{ name: "fleet-lessons", description: "Read current lesson advice, preserved history and unresolved references; never runs intake, classification or services", usage: "fleet-lessons [--project PATH]... [--json]", flags: [
		{ name: "--project", value: "PATH", repeatable: true, description: "Repository to read; repeat for cross-repo grouping, defaults to the current directory" },
	], example: "omp-kit fleet-lessons --project . --json", runnable: false, dataSchema: {
		type: "object", required: ["overall", "report"], properties: {
			overall: { enum: ["OK", "UNVERIFIED"] }, report: { type: "object" },
		},
	} },
	{ name: "mine", description: "Mine primary omp transcripts, tracker, git and hook history and the command-center producers for a UTC window into ranked, cited enforcement candidates (read-only)", usage: "mine --since DATE --until DATE [--project P|--all|--patterns] [--json]", flags: [
		{ name: "--since", value: "DATE", description: "Inclusive UTC day, YYYY-MM-DD" },
		{ name: "--until", value: "DATE", description: "Exclusive UTC day, YYYY-MM-DD" },
		{ name: "--project", value: "P", description: "Fleet name, repository basename or absolute checkout path (default: current directory)" },
		{ name: "--all", description: "Every configured and observed project" }, { name: "--patterns", description: "Instead of ranked candidates, run the failure-pattern registry (policy/failure-patterns.jsonl) over this project's native sessions; exit 0 quiet, 1 findings, 5 receipt incomplete (never quiet)" },
	], example: "omp-kit mine --since 2026-10-01 --until 2026-11-01 --all --json", runnable: false },
	{ name: "skill-mine", description: "Mine agent history (cass sessions, the Agent Mail archive, Git history month cursors per repository, and owner-typed session messages) for recurring procedures worth packaging as skills; read-only unless --apply files SKILLCAND beads", usage: "skill-mine [--since 21d] [--source cass|mail|git|owner]... [--project PATH]... [--skills-dir DIR]... [--mail-archive DIR] [--sessions-root DIR] [--sink FILE] [--max-new N] [--wall-budget-s S] [--apply] [--json] | skill-mine status [--json] | skill-mine coverage --backlog PATH [--json]", flags: [
		{ name: "--since", value: "21d", description: "Lookback window: Nd days or an ISO date (default 21d); Git mines the trailing twelve calendar months overlapping it" },
		{ name: "--project", value: "PATH", repeatable: true, description: "Restrict mining to these workspaces/project slugs (Git resolves them to repositories); repeat for more" },
		{ name: "--skills-dir", value: "DIR", repeatable: true, description: "Installed-skills root to dedupe against; repeat for more (default: $OMP_KIT_SKILLS_DIRS, else ~/.agents/skills and ~/.omp/agent/skills)" },
		{ name: "--mail-archive", value: "DIR", description: "Agent Mail archive directory (default: $HOME/.mcp_agent_mail_git_mailbox_repo)" },
		{ name: "--sink", value: "FILE", description: "JSONL sink for new candidates (default <kit state>/skill-mine/candidates.jsonl)" },
		{ name: "--max-new", value: "N", description: "Cap on SKILLCAND beads filed with --apply (default 3, max 1 per project per run)" },
		{ name: "--apply", description: "File at most --max-new SKILLCAND beads in the owning projects; asks for confirmation first" },
		{ name: "--yes", description: "Confirm the apply in noninteractive mode; valid only with --apply" },
		{ name: "--source", value: "cass|mail|git|owner", repeatable: true, description: "Mine only these sources (default cass, mail, git; owner reads the OMP session journals; comma-separated or repeat), values are case-sensitive; Git keeps a reserved share of the wall budget" },
		{ name: "--sessions-root", value: "DIR", description: "OMP session journals root for the owner source (default: every existing ~/.omp/profiles/*/agent/sessions)" },
		{ name: "--wall-budget-s", value: "S", description: "Wall budget in seconds for the whole pass (default 600); each enabled source gets a reserved share and Git keeps at least 40%; stops early with coverage reported" },
	], subcommands: [
		{ name: "status", description: "Show the last skill-mine run: per-source status, per-repository Git month coverage, candidate totals, beads filed", usage: "skill-mine status [--json]", flags: [], example: "omp-kit skill-mine status --json", runnable: false },
		{ name: "coverage", description: "Prove each durable rule older than the grace window is anchored in the skill file a seat loads, with stated-to-landed latency from git", usage: "skill-mine coverage --backlog PATH [--grace-hours N] [--now ISO] [--json]", flags: [
			{ name: "--backlog", value: "PATH", description: "Rule backlog JSONL to check (rule_id, stated_at, durable, owning_skill, skill_path, anchor)" },
			{ name: "--grace-hours", value: "N", description: "Grace window in hours for a stated rule to land (default 24)" },
			{ name: "--now", value: "ISO", description: "Override now as an ISO-8601 date for grace math" },
		], example: "omp-kit skill-mine coverage --backlog ~/.local/state/omp-kit/chief/rule-backlog.jsonl --json", runnable: false, dataSchema: {
			type: "object", required: ["rules", "totals", "overdue", "exit_code"], properties: {
				rules: { type: "array" }, totals: { type: "object" }, overdue: { type: "array" }, exit_code: { type: "number" },
			},
		} },
	], example: "omp-kit skill-mine --since 21d --json", mutation: true, runnable: false, dataSchema: {
		type: "object", required: ["overall"], properties: {
			overall: { enum: ["OK", "DEGRADED", "UNVERIFIED", "NOT_RUN"] }, candidates: { type: "array" }, rejects: { type: "array" },
		},
	} },
	MILESTONE_COMMAND,
	{ name: "checkin", description: "Record verified own activity or explicit completed, blocked and next items", usage: "checkin [--done TEXT]... [--blocked TEXT]... [--next TEXT]... [--project PATH] [--commit --bead ID]", flags: [
		{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
		{ name: "--done", value: "TEXT", repeatable: true, description: "Explicit completed item; omit to derive activity, refusing unavailable sources" },
		{ name: "--blocked", value: "TEXT", repeatable: true, description: "Blocked item; repeat for each item" },
		{ name: "--next", value: "TEXT", repeatable: true, description: "Next item; repeat for each item" },
		{ name: "--minutes", value: "N", description: "Nonnegative elapsed minutes" },
		{ name: "--tokens", value: "N", description: "Nonnegative token count" },
		{ name: "--bead", value: "ID", description: "Related bead and normal commit trailer; required with --commit" },
		{ name: "--commit", description: "Commit only the clean lesson path on main and publish main; refuses existing path dirt" },
	], example: "omp-kit checkin --done br-123 --next 'Verify the consumer' --bead br-123 --commit --json", mutation: true, runnable: true, dataSchema: lessonData },
	{ name: "planning", description: "Report planning diagnostics, match plan sections to skills, compare process versions, convert plans, adopt a converted plan, run one fresh review round, check a kickoff document, print the pinned planning prompts, or check plan reviews", usage: "planning score|skills|process|convert|adopt|round|kickoff|prompt|reviews|review", flags: [], example: "omp-kit planning convert --plan PLAN.md --mission core8 --dry-run --db var/agent-tmp/plan-run", subcommands: [
		{ name: "score", description: "Report diagnostic planning metrics; --record saves the bound verdict the conveyor plan gate reads and never grants launch admission by itself", usage: "planning score [--repo PATH] [--fleet] [--record] [--json]", flags: [
			{ name: "--repo", value: "PATH", description: "Score one repository; defaults to the current directory" },
			{ name: "--fleet", description: "Score the repositories declared in the kit planning-score tuning file" },
			{ name: "--record", description: "With --repo: write .omp/plan-verdict.json binding the verdict to the plan and tracker graph revisions; refused with --fleet" },
		], example: "omp-kit planning score --fleet --json", runnable: false, dataSchema: planningScoreData },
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
		planningReviewSubcommand(planningReviewsData), PLANNING_SKILLS_SUBCOMMAND], runnable: false },
	...REPRO_COMMANDS, { name: "mission", description: "Validate the local Mission Protocol record without running its checks", usage: "mission validate|anchor [--project PATH] [--json]", flags: [], subcommands: [
		{ name: "validate", description: "Check required mission fields and registered check hashes", usage: "mission validate [--project PATH] [--json]", flags: [
			{ name: "--project", value: "PATH", description: "Project root to validate; defaults to the current directory" },
		], example: "omp-kit mission validate --json", runnable: false, dataSchema: missionData },
		{ name: "anchor", description: "Report per-repo mission-anchor status: live-doc Mission statement against the .omp/mission.toml record, flagging disagreement", usage: "mission anchor [--project PATH]... [--json]", flags: [
			{ name: "--project", value: "PATH", repeatable: true, description: "Project root to check; repeat for a fleet; defaults to the current directory" },
		], example: "omp-kit mission anchor --project ~/Developer/omp-kit --json", runnable: false, dataSchema: missionData },
	], example: "omp-kit mission validate --json", runnable: false },
	{ name: "project", description: "Register an omp-kit project, start named seats (receipted, undoable) and report their wake health, park, drop or replace the director goal", usage: "project add REPO --session NAME [--workers N] [--profile P] [--model M] [--mission S:N] [--goal TEXT] [--orientation TEXT] [--plan|--apply] [--undo RECEIPT] [--yes] | project status SESSION|--all [--json] | project goal SESSION --set TEXT|--from-file FILE|--pause|--drop [--plan|--apply] [--json]", flags: [], subcommands: [
		{ name: "add", description: "Mint seats, write the repo opt-in, roster and admission routes, start seats, deliver the first goal with proof", usage: "project add REPO --session NAME [--workers N] [--profile P] [--model M] [--mission S:N] [--goal TEXT] [--orientation TEXT] [--plan|--apply] [--undo RECEIPT] [--yes]", argument: "REPO", flags: [...planApply,
			{ name: "--session", value: "NAME", description: "Fleet session name for the project (lowercase, digits and dashes)" },
			{ name: "--workers", value: "N", description: "Worker seats beside the director (0-16, default 1)" },
			{ name: "--profile", value: "P", description: "Tern profile to start the seats with (default default)" },
			{ name: "--model", value: "M", description: "Seat model recorded on the receipt (default: profile default)" },
			{ name: "--mission", value: "S:N", description: "Fleet-watch mission ref like skill-library-growth:104" },
			{ name: "--goal", value: "TEXT", description: "Director first-goal objective (default names the session and repo)" },
			{ name: "--orientation", value: "TEXT", description: "Worker orientation text (default names the session and repo)" },
			{ name: "--undo", value: "RECEIPT", description: "Restore every store byte-identically and close the created seats" },
		], example: "omp-kit project add ~/Developer/skill-library-growth --session skillgrowth --workers 1 --profile codex --apply --json", runnable: false, mutation: true },
		{ name: "status", description: "Read configured project/seat identity, native liveness and goal state, bead counts and last commit with source coverage; UNKNOWN is not empty success or a fleet-health verdict", usage: "project status SESSION|--all [--json]", argument: "SESSION", flags: [{ name: "--all", description: "Include every configured session; return incomplete rows explicitly and exit nonzero for UNKNOWN coverage" }], example: "omp-kit project status --all --json", runnable: false },
		{ name: "goal", description: "Park, drop or replace the director goal with native journal proof; plan-bound replacement rechecks its approved receipt and does not resume a pause", usage: "project goal SESSION --set TEXT|--from-file FILE|--pause|--drop [--plan-path PATH --mission M --tracker-root DIR --admission-receipt SHA256] [--plan|--apply]", argument: "SESSION", flags: [...planApply,
			{ name: "--set", value: "TEXT", description: "Replacement goal objective, at most 16 KiB, no line starting with /" },
			{ name: "--from-file", value: "FILE", description: "Read the replacement goal from FILE (at most 16 KiB)" },
			{ name: "--pause", description: "Interrupt the seat, then park the goal with native /goal pause, proven by a goal_paused entry" },
			{ name: "--drop", description: "Interrupt the seat, then ask it to call its own goal tool with op=drop, proven by a goal-less entry" },
			{ name: "--plan-path", value: "PATH", description: "Bind a goal replacement to this plan in the project repository" },
			{ name: "--mission", value: "M", description: "Mission slug from the approved planning admission" },
			{ name: "--tracker-root", value: "DIR", description: "Native tracker root from the approved planning admission" },
			{ name: "--admission-receipt", value: "SHA256", description: "Approved receipt from planning convert --admit; required for plan-bound replacement" },
		], example: "omp-kit project goal skillgrowth --set 'Own skillgrowth: land the queue' --apply --json", runnable: false, mutation: true },
	], example: "omp-kit project status skillgrowth --json", runnable: false },
	{ name: "drain", description: "List landed-but-open beads and stale in-progress claims from a tracker", usage: "drain close-queue|stale-claims --db PATH [--repo DIR] [--json]", flags: [], subcommands: [
		{ name: "close-queue", description: "Open beads named by a landing commit with no grader verdict since", usage: "drain close-queue --db PATH --repo DIR [--json]", flags: [
			{ name: "--db", value: "PATH", description: "Tracker beads.db to read (read-only)" },
			{ name: "--repo", value: "DIR", description: "Git checkout holding the landing commits" },
			{ name: "--project", value: "DIR", description: "Project dir: tracker read from DIR/.beads/beads.db, landing repo is DIR; refused with --db" },
		], example: "omp-kit drain close-queue --db ~/Developer/omp-kit/.beads/beads.db --repo ~/Developer/omp-kit-companion --json", runnable: false, dataSchema: drainData },
		{ name: "stale-claims", description: "In-progress/rework beads untouched 24 h whose holder is not live (seat, Agent Mail activity, live reservation), each with one atomic reclaim; unreadable liveness lists the row UNKNOWN", usage: "drain stale-claims --db PATH [--json]", flags: [
			{ name: "--db", value: "PATH", description: "Tracker beads.db to read (read-only)" },
			{ name: "--project", value: "DIR", description: "Project dir: tracker read from DIR/.beads/beads.db; refused with --db" },
		], example: "omp-kit drain stale-claims --db ~/Developer/omp-kit/.beads/beads.db --json", runnable: false, dataSchema: drainData },
	], example: "omp-kit drain close-queue --db ~/Developer/omp-kit/.beads/beads.db --repo ~/Developer/omp-kit-companion --json", runnable: false },
	{ name: "verify", description: "The one non-author close verb: export the exact commit, replay every acceptance command, judge each box by its named expected outcome, tick, report the reviewer gate under your identity, close with the command log and optional lesson. Uses --lesson or the author's newest Lesson: comment; missing lessons warn without blocking replay or close. Failed tracker acts report ACT_FAILED, not source REWORK. Unticked [live] and [after] boxes move word for word into an open LIVEREADBACK bead; --live-readback reads that bead back on the installed kit. A background task verifier passes --verifier-label L --verifier-parent P --verifier-session S instead of a seat identity; the verdict records under L.", usage: "verify BEAD --export SHA [--actor NAME] [--family TEXT] [--lesson TEXT] [--project PATH] [--tracker PATH] [--dry-run] [--json] [--verifier-label L --verifier-parent P --verifier-session S] | verify CHILD --live-readback [...] | verify --live-readback --all [...]", argument: "BEAD", flags: [
		{ name: "--export", value: "SHA", description: "The exact commit to replay against (git archive into owned scratch)" },
		{ name: "--actor", value: "NAME", description: "The closing seat; defaults to AGENT_NAME" },
		{ name: "--family", value: "TEXT", description: "Verifier model family, disclosed in the close reason (e.g. 'same (claude)')" },
		{ name: "--lesson", value: "TEXT", description: "Optional close lesson; overrides the author's newest Lesson: comment. Missing both prints a warning, never blocks replay or close." },
		{ name: "--lesson-class", value: "CLASS", description: "LESSONCLASS1: failure class the close lesson records (never the OTHER:* catch-all); required whenever a lesson is recorded, checked before any tracker act." },
		{ name: "--lesson-target", value: "PATH:LINE|NONE: WHY", description: "LESSONCLASS1: the gate, test, tool or skill line the lesson changes, checked to exist in the export; or 'NONE: <reason>'." },
		{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
		{ name: "--tracker", value: "PATH", description: "Repository holding the tracker. Code replays in --project; tracker reads, close acts and lessons use --tracker. Required for live readback from an ovnfs or known foreign checkout." },
		{ name: "--dry-run", description: "Replay and print the acts; change nothing in the tracker" },
		{ name: "--self-replay", description: "The bead's assignee replays every box on the exact published export before handing over: runs the literal acceptance commands, prints each box's verdict and output, exits 1 when a box fails; closes nothing, ticks nothing, records no verification attempt and needs no lesson, but writes the bead's self-replay receipt under the kit state dir, which the flywheel guard requires at `br update --status in_review` (SELFREPLAYGATE1). Not the non-author verify." },
		{ name: "--live-readback", description: "Run an open LIVEREADBACK child's boxes on the installed kit, no export: a pass ticks them and closes the child, a failure reopens the parent with REWORK naming the box" },
		{ name: "--all", description: "With --live-readback: every open live-readback child, in id order" },
		{ name: "--verifier-label", value: "LABEL", description: "Background verifier identity: the task's own label; recorded on the verdict. Requires --verifier-parent and --verifier-session." },
		{ name: "--verifier-parent", value: "SEAT", description: "Background verifier identity: the parent seat, a registered agent that owns the tracker writes." },
		{ name: "--verifier-session", value: "ID", description: "Background verifier identity: the task session id; distinguishes the task from its seat." },
		{ name: "--input", value: "NAME=PATH", repeatable: true, description: "A run-bound input the export declares in .omp/verify-inputs.json (EXPORTCFSENV1); its producer is the process that started this command. Admitted only when PATH is a regular file of at most 256 KiB, written after the producer started, in a scratch dir whose owner record or .users registry (omp-kit scratch use DIR --pid PRODUCER) names that live producer incarnation, and only once: admission claims it for this run, so a second verify run refuses it. Each box that needs it rechecks the producer and the file's bytes immediately before it runs, and stays UNVERIFIED (not executed) otherwise. A declared name never comes from the caller's environment. These checks stop accidental reuse; they are no boundary against another process of the same user." },
		{ name: "--record", value: "COMMAND", description: "Run COMMAND on this checkout and propose an acceptance box without touching any bead. Captures the exit status and the first nonempty line unless --expect-text is supplied. Takes no BEAD; refuses --dry-run, --live-readback, --all, verifier flags and --self-replay." },
		{ name: "--expect-text", value: "TEXT", description: "Only with --record: bind the box to this stable single-line output claim, not incidental telemetry. Refuses a claim the run does not prove." },
	], example: "omp-kit verify BEAD --export SHA --lesson TEXT", runnable: false, subcommandOptional: true, subcommands: [
		{ name: "migration-count", description: "Read-only F04 cutover census of open, in_review and rework acceptance boxes, including checked and deferred-phase boxes. Counts the eight inventory candidates (grep -c zero-match contracts and three evidenced nonzero diagnostics), the malformed rc 1 prose row, and three identified owner-disposition boxes while unresolved. Excludes the 365 conditional literals: a positive output assertion alone does not establish nonzero reliance. No box command is executed. Prints one integer or, with --json, a bare {count, items} object. Exit 0 even when the count is nonzero; unreadable or incomplete trackers produce no count.", usage: "verify migration-count --tracker PATH [--tracker PATH ...] [--json]", flags: [
			{ name: "--tracker", value: "PATH", repeatable: true, description: "Tracker repo to read from PATH/.beads/beads.db; repeat to include more trackers" },
		], example: "omp-kit verify migration-count --tracker ~/Developer/omp-kit --json", runnable: false,
			dataSchema: { type: "object", required: ["count", "items"], properties: {
				count: { type: "integer", minimum: 0 }, items: { type: "array", items: {
					type: "object", required: ["bead", "box", "repo", "reason"],
					properties: { bead: { type: "string" }, box: { type: "string" }, repo: { type: "string" }, reason: { type: "string" } },
				} },
			} },
		}, VERIFY_LEDGER_COMMAND,
		{ name: "sweep", description: "Classify EVERY acceptance box of every in_review bead as decidable, unparseable or pending-live, and exit 3 when any box cannot be judged: verification is exhaustive rather than sampled", usage: "verify sweep --tracker PATH [--json]", flags: [
			{ name: "--tracker", value: "PATH", description: "Tracker repo to read (PATH/.beads/beads.db)" },
		], example: "omp-kit verify sweep --tracker ~/Developer/omp-kit --json", runnable: false },
	] },
	{ name: "value", description: "Measure one project's declared user-value metric against its target from .omp/value.json", usage: "value [--project PATH] [--json]", flags: [
		{ name: "--project", value: "PATH", description: "Repository root holding .omp/value.json; defaults to the current directory" },
	], example: "omp-kit value --project ~/Developer/cfs --json", runnable: false, dataSchema: valueData },
	{ name: "slice-verify", description: "Test one overlay against a clean export of HEAD: base vs overlay counts per test file, failures classified pre-existing or introduced; foreign dirt never copied; setup failures are errors, never verdicts", usage: "slice-verify --overlay PATH [--overlay PATH...] [--test FILE...] [--changed-file F...] [--base SHA] [--project PATH] [--json]", flags: [
		{ name: "--overlay", value: "PATH", repeatable: true, description: "Worktree path to overlay onto the export (repeatable, at least one)" },
		{ name: "--test", value: "FILE", repeatable: true, description: "Test file to run; omit to select with the push-gate selector" },
		{ name: "--changed-file", value: "PATH", repeatable: true, description: "Changed files for test selection; defaults to the overlay paths" },
		{ name: "--base", value: "SHA", description: "Export this commit instead of HEAD" },
		{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
	] },
	{ name: "preflight", description: "Run every check an act will face and print every finding with its remedy and fix in one envelope; changes nothing (GATEDIAG1)", usage: "preflight commit [--message FILE] | claim|in-review|close BEAD [--actor NAME] [--project PATH] [--json]", flags: [], subcommands: [
		{ name: "commit", description: "Judge the staged index with the pre-commit and commit-msg chain members and run each staged script's --selftest; bound to the staged tree id", usage: "preflight commit [--message FILE] [--project PATH] [--json]", flags: [
			{ name: "--message", value: "FILE", description: "Commit message file to judge; defaults to the repo's prepared COMMIT_EDITMSG" },
			{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
		] },
		{ name: "claim", description: "Judge the tracker's claim predicates for one bead; bound to its updated_at", usage: "preflight claim BEAD [--actor NAME] [--project PATH] [--json]", argument: "BEAD", flags: [
			{ name: "--actor", value: "NAME", description: "The acting seat; defaults to AGENT_NAME" },
			{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
		] },
		{ name: "in-review", description: "Judge the in_review transition predicates for one bead (phase tags, checklist, transition comment)", usage: "preflight in-review BEAD [--actor NAME] [--project PATH] [--json]", argument: "BEAD", flags: [
			{ name: "--actor", value: "NAME", description: "The acting seat; defaults to AGENT_NAME" },
			{ name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
		] },
		{ name: "close", description: "Judge the close predicates for one bead (in_review, non-author, every box ticked, reviewer gate, reason)", usage: "preflight close BEAD [--actor NAME] [--project PATH] [--json]", argument: "BEAD", flags: [
			{ name: "--actor", value: "NAME", description: "The acting seat; defaults to AGENT_NAME" }, { name: "--project", value: "PATH", description: "Repository root; defaults to the current directory" },
			{ name: "--design-only", description: "Only read exact-export frontend receipts and the native design verification record (the close shim's read-only check)" }, { name: "--reason", value: "TEXT", description: "With --design-only, a close reason or transition comment naming the export SHA" },
		] },
	] },
	{ name: "pipeline", description: "Deterministic bead pipeline driver (TOKENS90 W1): one bead admit, builder, reviewer, land, verifier, close with zero lead model turns between steps; model calls happen only inside headless one-shot role sessions", usage: "pipeline run|check|serve|digest|resume|stats|andon|cancel [FLAGS] [--json]", flags: [], subcommands: [
		{ name: "run", description: "Run the six-station flow for one bead; exit 0 with the outcome in the ledger, or nonzero for a refused invocation or driver error", usage: "pipeline run --bead ID --repo PATH --parent SHA --paths P [--paths P...] --result-dir DIR [--new-attempt [--split-into ID,ID --planning-miss TEXT]] [--json]", flags: [
			{ name: "--bead", value: "ID", description: "Bead id to admit and close" },
			{ name: "--repo", value: "PATH", description: "Repository root holding the tracker and the land target" },
			{ name: "--parent", value: "SHA", description: "Exact parent commit the bead builds on" },
			{ name: "--paths", value: "PATH", repeatable: true, description: "Owned paths to reserve and land; repeat for each path" },
			{ name: "--actor", value: "NAME", description: "The seat the driver runs as; defaults to AGENT_NAME" },
			{ name: "--lead", value: "NAME", description: "The lead mentioned in blocker and digest posts; defaults to the seat" },
			{ name: "--builder-label", value: "LABEL", description: "Builder agent label; defaults to <seat>-builder-<bead>" },
			{ name: "--reviewer-label", value: "LABEL", description: "Reviewer agent label; defaults to <seat>-reviewer-<bead>; must differ from the builder" },
			{ name: "--verifier-label", value: "LABEL", description: "Verifier agent label; defaults to <seat>-verifier-<bead>; must differ from builder, reviewer and seat" },
			{ name: "--builder-model", value: "MODEL", description: "Builder model list; overrides the environment and configured role default" },
			{ name: "--reviewer-model", value: "MODEL", description: "Reviewer model list; overrides the environment and configured role default" },
			{ name: "--verifier-model", value: "MODEL", description: "Verifier model list; overrides the environment and configured role default" },
			{ name: "--builder-max-tokens", value: "N", description: "Builder token budget; overrides PIPELINE_BUILDER_MAX_TOKENS" },
			{ name: "--reviewer-max-tokens", value: "N", description: "Reviewer token budget; overrides PIPELINE_REVIEWER_MAX_TOKENS" },
			{ name: "--verifier-max-tokens", value: "N", description: "Verifier token budget; overrides PIPELINE_VERIFIER_MAX_TOKENS" },
			{ name: "--require-distinct-review-model", description: "Refuse when the reviewer model equals the builder model (off by default)" },
			{ name: "--require-distinct-review-lab", description: "Require known, different labs for the actual builder and reviewer models; configured reviewer defaults already do this" },
			{ name: "--new-attempt", description: "Archive the terminal ledger and retry an open or blocked bead. A third dispatch requires a checked split or an 'oversize-justified: <why>' note on the bead" },
			{ name: "--split-into", value: "ID,ID", description: "Linked child bead IDs preserving the parent's acceptance; requires --new-attempt and --planning-miss" }, { name: "--planning-miss", value: "TEXT", description: "With --split-into: one line starting with a parent box, e.g. [b], and the evidence that exposed the sizing mistake" },
			{ name: "--reuse-candidate", description: "With --new-attempt: adopt the prior approved candidate if its diff still matches; a fresh reviewer binds the adopted commit" }, { name: "--reuse-sha", value: "SHA", description: "With --reuse-candidate: name the commit to adopt. It must share main's history, not already be on main, and touch only owned paths" },
			{ name: "--result-dir", value: "DIR", description: "Result and ledger dir; the only custody record" },
			{ name: "--timeout-s", value: "N", description: "Per-subprocess deadline in seconds" },
			{ name: "--board-channel", value: "CHANNEL", description: "Board channel for the blocker mention and the digest" },
		], example: "omp-kit pipeline run --bead kit-1 --repo . --parent abc123 --paths src/owned.ts --result-dir var/pipeline --json", runnable: false },
		{ name: "serve", description: "Code dispatcher loop: pick admissible beads by bv/br order, run each through the pipeline up to --max-concurrent; --once runs one pass and exits", usage: "pipeline serve --repo PATH --result-dir DIR [--once] [--max-concurrent N] [--json]", flags: [
			{ name: "--repo", value: "PATH", description: "Repository root the beads belong to" },
			{ name: "--actor", value: "NAME", description: "The seat the driver runs as; defaults to AGENT_NAME" },
			{ name: "--seat", value: "NAME", description: "Alias for --actor" },
			{ name: "--lead", value: "NAME", description: "The lead mentioned in blocker posts; defaults to the seat" },
			{ name: "--builder-model", value: "MODEL", description: "Builder model list; overrides the environment and configured role default" },
			{ name: "--reviewer-model", value: "MODEL", description: "Reviewer model list; overrides the environment and configured role default" },
			{ name: "--verifier-model", value: "MODEL", description: "Verifier model list; overrides the environment and configured role default" },
			{ name: "--require-distinct-review-model", description: "Refuse when the reviewer model equals the builder model (off by default)" },
			{ name: "--require-distinct-review-lab", description: "Require known, different labs for the actual builder and reviewer models; configured reviewer defaults already do this" },
			{ name: "--max-concurrent", value: "N", description: "Maximum beads per pass (default 5)" },
			{ name: "--reserve", value: "F", description: "Spend reserve fraction: start nothing at 1-F usage (default 0.10); released (no meter) within 24h of a future reset; a provider refusal is the only stop inside a released window" },
			{ name: "--provider", value: "P", description: "Spend provider for the usage read; defaults to the builder model's provider" },
			{ name: "--once", description: "Run one pass over the ready beads and exit instead of looping" }, { name: "--selfdrive", description: "Opt-in next-step pass (default off): render loop/TEMPLATE.md from omp-kit next for the one configured --seat/--actor, guard freshness/digest/composer, and record outcomes in selfdrive-sends.jsonl" }, { name: "--selfdrive-pane", value: "PANE", description: "Pane alias whose fresh seat record supplies the composer probe and seat-channel delivery; without it one pending envelope is written" },
			{ name: "--interval-s", value: "N", description: "Seconds between passes in loop mode (default 60)" },
			{ name: "--result-dir", value: "DIR", description: "Result and ledger dir; the only custody record" },
			{ name: "--timeout-s", value: "N", description: "Per-subprocess deadline in seconds" },
			{ name: "--board-channel", value: "CHANNEL", description: "Board channel for blocker mentions" },
		], example: "omp-kit pipeline serve --repo . --result-dir var/pipeline --once --json", runnable: false },
		{ name: "digest", description: "Print one screen of per-bead verdicts from the result dir (at most 40 lines); read-only, never posts", usage: "pipeline digest --result-dir DIR [--json]", flags: [
			{ name: "--result-dir", value: "DIR", description: "Result and ledger dir to read" },
			{ name: "--lead", value: "NAME", description: "The lead the digest is for" },
			{ name: "--board-channel", value: "CHANNEL", description: "Accepted and ignored; posts fire from the pipeline itself, never from a digest" },
		], example: "omp-kit pipeline digest --result-dir var/pipeline --json", runnable: false },
		{ name: "resume", description: "Continue a recorded bead pipeline from its ledger after a crash, compaction or new lead session; no model call to resume", usage: "pipeline resume --bead ID --result-dir DIR [--json]", flags: [
			{ name: "--bead", value: "ID", description: "Bead id whose ledger to continue" },
			{ name: "--result-dir", value: "DIR", description: "Result and ledger dir holding the ledger" },
			{ name: "--repo", value: "PATH", description: "Override the ledger repo path" },
			{ name: "--actor", value: "NAME", description: "Override the ledger seat" },
			{ name: "--lead", value: "NAME", description: "Override the ledger lead" },
			{ name: "--board-channel", value: "CHANNEL", description: "Override the ledger board channel" },
			{ name: "--timeout-s", value: "N", description: "Per-subprocess deadline in seconds" },
		], example: "omp-kit pipeline resume --bead kit-1 --result-dir var/pipeline --json", runnable: false },
		{ name: "stats", description: "Pipeline stats from surviving ledgers: per-model and per-role outcomes and tokens, plus beads with three or more dispatches", usage: "pipeline stats --result-root DIR [--json]", flags: [
			{ name: "--result-root", value: "DIR", description: "Result and ledger dir to aggregate" },
			{ name: "--result-dir", value: "DIR", description: "Alias for --result-root" },
		], example: "omp-kit pipeline stats --result-root var/pipeline --json", runnable: false },
		{ name: "andon", description: "Stop-the-line records: a stop file under <result-dir>/andon (ALL stops the whole line, any other name one key) and a status that reports each stop's countermeasure bead and tracker state", usage: "pipeline andon stop|release|status [--bead ID --state STATE | --all] [--why TEXT] [--repeat] [--class VALUE] [--countermeasure ID] --result-dir DIR [--json]", argument: "stop|release|status", maxArguments: 1, flags: [
			{ name: "--bead", value: "ID", description: "Bead key to stop; needs --state" },
			{ name: "--state", value: "STATE", description: "What the bead ended with, recorded in the stop" },
			{ name: "--all", description: "Stop the whole line (ALL) instead of one key" },
			{ name: "--why", value: "TEXT", description: "Reason for the stop; --all without a countermeasure can write a plain-text ALL" },
			{ name: "--repeat", description: "A repeated defect: write ALL instead of the bead's file, keeping the bead and repeat:true" },
			{ name: "--class", value: "VALUE", description: "Failure class recorded in the stop" },
			{ name: "--countermeasure", value: "ID", description: "Record the countermeasure bead on this stop" },
			{ name: "--repo", value: "PATH", repeatable: true, description: "Repo whose tracker answers the countermeasure bead's state on status (repeatable; default the current directory)" },
			{ name: "--result-dir", value: "DIR", description: "Result dir whose andon/ subdirectory holds the stops" },
			{ name: "--timeout-s", value: "N", description: "Per-subprocess deadline in seconds for the countermeasure lookup" },
		], example: "omp-kit pipeline andon status --result-dir var/pipeline --json", runnable: false, mutation: true },
		{ name: "cancel", description: "Stop one conveyor run for good: signal its recorded driver (never a name match), end the ledger CANCELLED:operator, release its hold, checkouts and claim; no resume, retry or serve tick restarts it", usage: "pipeline cancel --bead ID --result-dir DIR --reason TEXT [--json]", flags: [
			{ name: "--bead", value: "ID", description: "Bead id whose run to stop" },
			{ name: "--result-dir", value: "DIR", description: "Result and ledger dir holding the ledger" },
			{ name: "--reason", value: "TEXT", description: "Why the run is stopped; recorded in the ledger (required)" },
			{ name: "--actor", value: "NAME", description: "Who stops it (default AGENT_NAME)" },
			{ name: "--repo", value: "PATH", description: "Absolute path of the bead's repo, when the ledger recorded a relative one" },
			{ name: "--roles-gone", description: "After a cancel had to SIGKILL the driver: confirm no process of the run is left, so this cancel may release its hold and checkouts" },
			{ name: "--timeout-s", value: "N", description: "Per-subprocess deadline in seconds for the custody release" },
		], example: "omp-kit pipeline cancel --bead kit-1 --result-dir var/pipeline --reason 'line beads go first' --json", runnable: false, mutation: true }, { name: "check", description: "Non-mutating replay-contract check for one bead: READY returns the replay contract; REFUSED returns exact '<CODE>: <detail>' repair lines with issues and next argv; read-only, writes nothing and grants no authorization", usage: "pipeline check --bead ID [--repo PATH] [--parent SHA] [--paths PATH...] [--result-dir DIR] [--json]", flags: [{ name: "--bead", value: "ID", description: "Bead id whose replay contract to check" }, { name: "--repo", value: "PATH", description: "Repository root holding the tracker; defaults to the current directory" }, { name: "--parent", value: "SHA", description: "Exact parent commit to check against; defaults to origin/main" }, { name: "--paths", value: "PATH", repeatable: true, description: "Owned paths to check; repeat for each path; defaults to the bead's own paths:" }, { name: "--result-dir", value: "DIR", description: "Absolute result directory the check reads; defaults to PIPELINE_RESULT_DIR" }], example: "omp-kit pipeline check --bead kit-1 --repo . --result-dir var/pipeline --json", runnable: false, mutation: false, dataSchema: pipelineCheckData },
	], example: "omp-kit pipeline digest --result-dir var/pipeline --json", runnable: false },
	{ name: "load", description: "Inspect machine load attribution or run the opt-in census watcher", usage: "load watch", flags: [], subcommands: [{ name: "watch", description: "Write one load census sample to the state-root census files", usage: "load watch", flags: [], example: "omp-kit load watch --json", runnable: false, dataSchema: loadData }], example: "omp-kit load watch --json", runnable: false, dataSchema: loadData },
	{ name: "browser", description: "Resolve the shared macOS agent Chrome", usage: "browser ensure [FLAGS]", flags: [], subcommands: [
		{ name: "ensure", description: "Verify and reuse shared CDP; optional native OMP settings check; only --launch permits startup", usage: "browser ensure [--launch] [--expect-endpoint URL] [--omp-profile NAME]", flags: [
			{ name: "--launch", description: "Start the agent profile if no agent Chrome is running; never launch a second instance" },
			{ name: "--expect-endpoint", value: "URL", description: "Refuse if a client's configured endpoint differs from the shared loopback endpoint" },
			{ name: "--omp-profile", value: "NAME", description: "Check the effective OMP browser settings for an existing named agent profile in this project" },
		], example: "omp-kit browser ensure --launch --json", runnable: false, mutation: true,
			dataSchema: { type: "object", required: ["overall", "endpoint", "pid", "user_data_dir", "action"], properties: {
				overall: { enum: ["OK"] }, endpoint: { type: "string" }, pid: { type: "integer" },
				user_data_dir: { type: "string" }, action: { enum: ["reused", "started"] },
			} },
		},
	], example: "omp-kit browser ensure --json", runnable: false },
	{ name: "activation", description: "Record a safeguard opt-out with item, reason, actor and time; inventory stays read-only under doctor --scope activation", usage: "activation opt-out --item ITEM --reason TEXT [--by NAME]", flags: [], subcommands: [
		{ name: "opt-out", description: "Record one activation opt-out; an empty reason is refused and nothing is written", usage: "activation opt-out --item ITEM --reason TEXT [--by NAME]", flags: [
			{ name: "--item", value: "ITEM", description: "Manifest item id to opt out (as reported by doctor --scope activation)" },
			{ name: "--reason", value: "TEXT", description: "Recorded reason; empty reasons are refused and nothing is written" },
			{ name: "--by", value: "NAME", description: "Recording actor; defaults to the caller's uid" },
		], example: "omp-kit activation opt-out --item service:kit-update --reason 'host has no launchd' --json", runnable: false, mutation: true },
	], example: "omp-kit activation opt-out --item service:kit-update --reason 'host has no launchd' --json", runnable: false, mutation: true },
	{ name: "doctor", description: "Diagnose installed components (deeper probe needs separate consent)", usage: "doctor [--scope COMPONENT] [--project PATH --file PATH] [--profile NAME] [--sources] [--services PATH] [--staged] [--deep --yes]", flags: [
		{ name: "--scope", value: "kit|omp|rules|policy|settings|extensions|router|profile|lsp|project-loading|work|model|sessions|load|memory|mcp|context|browsers|services|regex-tools|test-scope|mail_backend|gates|dicklesworthstone|beads|reservations|identity|flywheel|fleet|derived|layout|public-files|github|secrets|stale-worktree|ownership|plugin_release|hooks|mission|rch|land|activation|push-latency|release|release_skew|access", description: "Restrict diagnosis to a named component; model observes the journal assistant proven to originate PI_TOOL_CALL_ID, never a selected/default role; work includes the bounded captured claim/close evidence cohort; test-scope checks configured test runners for scratch exclusions; gates runs Python br admission probes against an owned fixture without writing to the live tracker; beads checks that acceptance is kept in its dedicated field; reservations reports exclusive holds past the age limit; identity checks pane identities for missing, shared and stale names; flywheel grades fleet practices from git and the tracker (set BEADS_DB to the tracker beads.db when --project is a code repo); fleet reads live tmux panes and Agent Mail for DIRECTOR_DOING_WORK and COMMUNICATION_PURGATORY; derived lists literal probe-readable facts in config files; layout reports standard repo layout deviations; public-files lists missing standard public files; github probes read-only GitHub capability rows; secrets compares file tokens against sha256 digests of every readable Infisical value (UNVERIFIED when Infisical is unreachable); ownership counts, per fleet integration point, the persisted records with no live owner and no tracked outcome (read-only; a class it cannot count is UNKNOWN, never zero); plugin_release reports the linked kit plugin version against the latest published release; hooks reports per-fleet-repo installed hook members whose digest differs from this active kit release; mission lists each repo that builds through rch and whether its gate calls omp-kit rch lease (a repo-local lease script is a finding naming the file); rch reports gc_extra_roots and worker health; land reports the land actual-parent publication guard identity (guard, publication ref, owner and actual-parent capability, decision); activation reports every kit safeguard as ON, OFF-WITH-REASON or OFF-NO-REASON (read-only; OFF-NO-REASON exits nonzero); push-latency reads per-repo pre-push hook median/max and slowest members from gate-events; release checks exact origin/main cut readiness without running qualification or signing; access opens ~/Desktop, ~/Documents and every network or removable mount with the kit's own binary under a 5 s deadline and names a blocked open TCC_CONSENT_PENDING (an unanswered macOS permission prompt) and a refused one DENIED" },
		{ name: "--corpus-report", value: "ABS_FILE", description: "Rules calibration: read an F2 corpus JSON report without writing" },
		{ name: "--labels", value: "ABS_FILE", description: "Rules calibration: read deterministic false-fire labels without writing" },
		{ name: "--seed", value: "N", description: "Rules calibration sampling seed" },
		{ name: "--sample-size", value: "N", description: "Rules calibration maximum labels per rule" },
		{ name: "--noisy-lower-bound", value: "P", description: "Rules calibration noisy-rule lower-bound threshold" },
		{ name: "--project", value: "PATH", description: "LSP, project-loading, context, beads, or work scope: select a repository path; work scope scans only that project" },
		{ name: "--root", value: "PATHS", description: "Work scope root list separated by the platform path delimiter; defaults to OMP_KIT_WORK_ROOTS or ~/Developer;secrets scope: repositories whose git-tracked files are also scanned, defaulting to OMP_KIT_SECRET_SCAN_REPOS" },
		{ name: "--staged", description: "Secrets only: scan the staged blobs of the current Git repository (the pre-commit hook)" },
		{ name: "--timeout-ms", value: "N", description: "Work scope per-repository git command timeout in milliseconds" },
		{ name: "--jobs", value: "N", description: "Work scope bounded repository concurrency" },
		{ name: "--fleet", description: "Work scope: scan the canonical work roots (OMP_KIT_WORK_ROOTS or ~/Developer) with the existing bounded discovery limits; cannot be combined with --project or --root" },
		{ name: "--stranded-only", description: "Work scope: emit only condition-bearing (stranded) repo rows; clean repos and repos with no stranded condition are omitted" },
		{ name: "--file", value: "PATH", description: "LSP only: inspect a target file without changing session cwd" },
		{ name: "--profile", value: "NAME", description: "Memory, MCP or context: inspect an on-disk profile, not effective runtime activation" },
		{ name: "--sources", description: "MCP only: list MCP servers configured for other harnesses (~/.claude.json, ~/.claude/mcp.json, ~/.cursor/mcp.json, ~/.codex/config.toml, ./.mcp.json) and which OMP profiles have each; read-only, env as names only" },
		{ name: "--services", value: "PATH", description: "Services only: validate a declared required-jobs JSON file against launchd inventory" },
		{ name: "--deep", available: true, description: "With --scope lsp, probe the built-in TypeScript route in a private fixture; other deep scopes remain unavailable" },
		{ name: "--yes", available: true, description: "Explicit consent for --scope lsp --deep; never implied by --robot" },
	], example: "omp-kit doctor --scope lsp --json", runnable: true, dataSchema: doctorData },
	{ name: "health", description: "Strict monitoring status", usage: "health", flags: [], example: "omp-kit health --json", runnable: true, dataSchema: statusData },
	{ name: "corpus", description: "Report per-rule fire rates over local OMP session transcripts; never uploads", usage: "corpus --sessions ABS_DIR [--out ABS_FILE] [--plan]", flags: [
		{ name: "--sessions", value: "ABS_DIR", description: "Absolute session transcripts root; read-only, never written" },
		{ name: "--out", value: "ABS_FILE", description: "Write the JSON report to this absolute path as well as stdout" },
		{ name: "--plan", description: "Print the session schema fields read before reading anything" },
	], example: "omp-kit corpus --sessions /absolute/sessions --json", runnable: true, dataSchema: { type: "object",
		required: ["overall"], properties: {
			overall: { enum: ["OK"] },
			corpus: { type: "object" },
			corpus_plan: { type: "object" },
		} } },
	{ name: "lsp", description: "Inspect installed OMP language-server readiness without starting servers", usage: "lsp setup --plan", flags: [], subcommands: [
		{ name: "setup", description: "Plan manual language-server setup; never install packages or start binaries", usage: "lsp setup --plan [--project PATH] [--file PATH]", flags: [
			{ name: "--plan", description: "Return read-only manual setup instructions" },
			{ name: "--project", value: "PATH", description: "Select session cwd instead of the current directory" },
			{ name: "--file", value: "PATH", description: "Inspect a target file without changing session cwd" },
		], example: "omp-kit lsp setup --plan --json", runnable: true, dataSchema: lspPlanData },
	], example: "omp-kit lsp setup --plan --json", runnable: true },
	{ name: "memory", description: "Separately consented, local covered-class audit of a selected Mnemopi store root", usage: "memory audit --store-root PATH --yes", flags: [], subcommands: [
		{ name: "audit", description: "Inspect pinned Mnemopi content columns without modifying stores; never certifies universal secret-freedom",
			usage: "memory audit --store-root PATH --yes", flags: [
				{ name: "--store-root", value: "PATH", description: "Absolute root containing mnemopi.db and every bank to inspect" },
				{ name: "--yes", description: "Separate explicit consent to inspect private memory rows" },
			], example: "omp-kit memory audit --store-root /private/isolated/mnemopi --yes --json",
			runnable: true, dataSchema: memoryAuditData },
	], example: "omp-kit memory audit --store-root /private/isolated/mnemopi --yes --json", runnable: true },
	TERN_COMMAND,
	{ name: "test", description: "Run bundled matcher conformance, external G1-G3 packs, a public-synthetic external G4 marker fixture, a required-capability check, per-profile integration proof, per-profile MCP callable proof, strict zero-break metamorphic relations, mutation adequacy, or repeat flake verdicts",
		usage: "test [--project PATH] [--full] [--record] [--capabilities ABS_JSON] | [--rules ABS_DIR --cases ABS_FILE [--live-fixture ABS_JSON]] | [--integrations [--profile A,B] [--plan] [--out ABS_FILE] [--keep]] | [--mcp --profiles all|A,B [--servers A,B] [--call SERVER:TOOL:JSON [--expect SERVER:REGEX]]... [--startup-timeout-ms N] [--call-timeout-ms N]] | [--metamorphic [--rules ABS_DIR --cases ABS_FILE]] | [--mutants [--mutant-budget-secs N] [--rules ABS_DIR --cases ABS_FILE]] | [--repeat N [--scenario ID] [--baseline ABS_JSON]]", flags: [
		{ name: "--project", value: "PATH", description: "Inspect project overrides without executing project code (bundled mode only)" },
		{ name: "--full", description: "Request isolated live stage; cannot be combined with external packs" },
		{ name: "--record", description: "Record the verdict and the tested OMP in the private state root so status can flag a later OMP change (bundled mode only; the only write test makes)" },
		{ name: "--rules", value: "ABS_DIR", description: "Read-only external rules directory; run G1-G3 against its cases" },
		{ name: "--cases", value: "ABS_FILE", description: "Seven-column TSV cases file for the external rules" },
		{ name: "--live-fixture", value: "ABS_JSON", description: "Run one strict public-synthetic external G4 fixture after its selected G1-G3 pass" },
		{ name: "--capabilities", value: "ABS_JSON", description: "Check a declared required-capability set (skills, tools, rules, LSP) through OMP discovery; exit 1 on MISSING" },
		{ name: "--mutants", description: "Measure mutation adequacy of rule conditions against their cases through the real matcher" },
		{ name: "--mutant-budget-secs", value: "N", description: "Wall-clock budget bounding mutant evaluation; the report marks early stops truncated" },
		{ name: "--integrations", description: "Prove per-profile integrations live with a scripted mock model; never uploads" },
		{ name: "--profile", value: "NAME", description: "Integrations only: comma-separated profile names to prove" },
		{ name: "--plan", description: "Integrations only: print the scenario matrix without running anything" },
		{ name: "--out", value: "ABS_FILE", description: "Integrations only: write the JSON matrix report to this absolute path" },
		{ name: "--keep", description: "Integrations only: retain the isolated work dir for inspection instead of removing it" },
		{ name: "--mcp", description: "Per profile, check each server's env references (ENV_UNSET) and !command values (COMMAND_FAILED), start a fresh OMP rpc session on a private mirror of the profile's MCP config, list each server's tools and make each --call through OMP; a call is CALLABLE only with no error-shaped text and a matching --expect (else CALL_FAILED or UNVERIFIED_RESULT); exit 1 unless every selected server is CALLABLE" },
		{ name: "--profiles", value: "NAMES|all", description: "MCP only: profiles to prove; all is the default profile plus every named profile" },
		{ name: "--servers", value: "NAMES|all", description: "MCP only: servers to prove; default is every server in each profile's mcp.json" },
		{ name: "--call", value: "SERVER:TOOL:JSON", repeatable: true, description: "MCP only: one tool call per server with a JSON object of arguments; repeat per server" },
		{ name: "--expect", value: "SERVER:REGEX", repeatable: true, description: "MCP only: a JS RegExp the --call result text for SERVER must match; without it a call is UNVERIFIED_RESULT, never CALLABLE" },
		{ name: "--startup-timeout-ms", value: "N", description: "MCP only: bound for OMP's initial MCP connections and each /mcp test (default 180000)" },
		{ name: "--call-timeout-ms", value: "N", description: "MCP only: bound for each scripted tool call (default 120000); a call unfinished in time reports CALL_TIMEOUT" },
		{ name: "--repeat", value: "N", description: "Run live scenarios N times (1-1000) and judge the failure rate with exact binomial bounds plus Fisher against --baseline" },
		{ name: "--scenario", value: "ID", description: "Repeat only: run just this live scenario id from tests/live/scenarios.json" },
		{ name: "--metamorphic", description: "Report metamorphic relation breaks over authored cases through the G2 matcher path; exits 1 on any break" },
		{ name: "--baseline", value: "ABS_JSON", description: "Repeat only: absolute repeat receipt for Fisher comparison" },
	], example: "omp-kit test --rules /absolute/rules --cases /absolute/cases.tsv --live-fixture /absolute/live.json --json", runnable: false, dataSchema: testData },
	{ name: "review", description: "Compare authored rules or reduce a public-synthetic native false fire", usage: "review rules|reduce|approve", flags: [], subcommands: [
		{ name: "rules", description: "Observe both rule versions on the frozen union of authored witnesses",
			usage: "review rules --incumbent-rules ABS_DIR --incumbent-cases ABS_FILE --candidate-rules ABS_DIR --candidate-cases ABS_FILE", flags: [
				{ name: "--incumbent-rules", value: "ABS_DIR", description: "Read-only incumbent rule directory" }, { name: "--incumbent-cases", value: "ABS_FILE", description: "Incumbent authored TSV; its witnesses cannot be erased by the candidate" },
				{ name: "--candidate-rules", value: "ABS_DIR", description: "Read-only candidate rule directory" }, { name: "--candidate-cases", value: "ABS_FILE", description: "Candidate authored TSV in the existing seven-column format" },
			], example: "omp-kit review rules --incumbent-rules /old/rules --incumbent-cases /old/cases.tsv --candidate-rules /new/rules --candidate-cases /new/cases.tsv --json", runnable: false, dataSchema: ruleReviewData },
		{ name: "reduce", description: "Minimize a reproduced public-synthetic quiet G2/G3 false-fire without weakening its benign context",
			usage: "review reduce --rules ABS_DIR --fixture ABS_JSON [--replay-only]", flags: [
				{ name: "--rules", value: "ABS_DIR", description: "Read-only absolute external rule directory" },
				{ name: "--fixture", value: "ABS_JSON", description: "Strict false-fire-fixture/v1 public-synthetic witness" }, { name: "--replay-only", description: "Reobserve the existing witness without reducing or exporting on a miss" },
			], example: "omp-kit review reduce --rules /absolute/rules --fixture /absolute/fixture.json --json", runnable: false, dataSchema: falseFireData },
		{ name: "approve", description: "Record a non-author review approval binding the acceptance and the change", argument: "BEAD",
			usage: "review approve BEAD --export SHA [--project PATH] [--actor NAME] [--approve-classes LIST]", flags: [
				{ name: "--export", value: "SHA", description: "The exact export commit the land step names; the record binds its tree and patch digest" }, { name: "--project", value: "PATH", description: "Tracker holding the bead; defaults to the current directory" },
				{ name: "--actor", value: "NAME", description: "Reviewing seat; defaults to AGENT_NAME, and is refused when it equals the bead assignee" }, { name: "--approve-classes", value: "LIST", description: "Comma list of every class the change touches, from test,oracle,gate,authority" },
			], example: "omp-kit review approve <bead> --export <full-sha> --approve-classes test --json", runnable: false },
	], example: "omp-kit help review rules", runnable: true },
	{ name: "update", description: "Preview or guardedly update the kit; OMP updates are managed externally", usage: "update [--plan|--apply] --version X.Y.Z --index PATH --archive PATH [--retry-held X.Y.Z] | update --reconcile RECEIPT --yes | update status", flags: [
		...planApply,
		{ name: "--version", value: "X.Y.Z", description: "Exact kit version; never infer latest from an unverified source" },
		{ name: "--index", value: "PATH", description: "Absolute local release index carrying kit archive integrity hashes" },
		{ name: "--archive", value: "PATH", description: "Absolute local release archive matching the selected index" },
		{ name: "--retry-held", value: "X.Y.Z", description: "Retry exactly this rolled-back version; requires --apply, matching --version, and the certified local tuple" },
		{ name: "--reconcile", value: "RECEIPT", description: "Resolve a PARTIAL update receipt whose postimages verify; marks RECONCILED only on match" },
		{ name: "--prefix", value: "PATH", description: "Explicit install prefix for reconcile; validated by matching, otherwise derived from the receipt" },
	], example: "omp-kit update --plan --version 1.2.3 --index /absolute/release-index.json --archive /absolute/omp-kit.tar --json", runnable: false, mutation: true, subcommandOptional: true, subcommands: [
		{ name: "status", description: "Read local pending recovery and releases held after rollback without contacting GitHub", usage: "update status [--prefix PATH]", flags: [
			{ name: "--prefix", value: "PATH", description: "Read status for this absolute install prefix instead of the running kit's prefix" },
		], example: "omp-kit update status --json", runnable: false },
	] },
	{ name: "apply", description: "Plan or apply a named kit component", usage: "apply rules|policy|extensions|plugin|mcp [--plan|--apply]", flags: [], subcommands: [
		{ name: "rules", description: "Manage kit-owned rules", usage: "apply rules [--plan|--apply] [--fleet]", flags: [...planApply,
			{ name: "--fleet", description: "Install the opt-in fleet pack (rules-fleet/, MANIFEST.fleet.tsv) instead of the default neutral pack" },
		], example: "omp-kit apply rules --plan --json", runnable: false, mutation: true },
		{ name: "plugin", description: "Link the kit plugin package into covered OMP profiles with a receipt and undo", usage: "apply plugin [--plan|--apply] --store ABS_DIR [--regex-budget-report ABS_FILE] [--profiles NAMES|all] [--include-default]", flags: [...planApply,
			{ name: "--store", value: "ABS_DIR", description: "Absolute installed kit package root containing package.json, rules/, and extensions/" },
			{ name: "--regex-budget-report", value: "ABS_FILE", description: "Captured output from scripts/regex-budget.ts; failing rules are disabled only in named profiles" },
			{ name: "--profiles", value: "NAMES|all", description: "Select existing profiles; default is all covered profiles" },
			{ name: "--include-default", description: "Include the default profile explicitly; regex-budget exclusions never change its policy" },
		], example: "omp-kit apply plugin --apply --store /absolute/kit-release --regex-budget-report /absolute/regex-budget.out --profiles all --include-default --json", runnable: false, mutation: true },
		{ name: "policy", description: "Per-profile TTSR policy via native OMP config get/set with durable profile backup", usage: "apply policy [--plan|--apply]", flags: [...planApply,
			{ name: "--profiles", value: "NAMES|all", description: "Override optional XDG_CONFIG_HOME/omp-kit/ttsr-profiles.json; absent file selects all named profiles or default if none exist" },
			{ name: "--include-default", description: "Include the default profile in the operator list or named selection" },
		], example: "omp-kit apply policy --plan --json", runnable: false, mutation: true },
		{ name: "extensions", description: "Install portable default extensions or the opt-in fleet selection", usage: "apply extensions [--plan|--apply] [--fleet]", flags: [...planApply,
			{ name: "--profiles", value: "NAMES|all", description: "Select existing named profiles" },
			{ name: "--include-default", description: "Include the default profile explicitly" },
			{ name: "--fleet", description: "Install policy/extensions-fleet.json instead of the portable default selection; requires the fleet's external tools" },
		], example: "omp-kit apply extensions --plan --json", runnable: false, mutation: true },
		{ name: "mcp", description: "Import MCP servers from another harness config into OMP profiles' mcp.json, or edit servers already there (env !command values, re-enable, timeouts), with a receipt and undo; interactive on a terminal without --servers/--profiles",
			usage: "apply mcp --from claude|cursor|codex|project|ABS_PATH --servers NAMES|all --profiles NAMES|all [--plan|--apply --yes] [--startup-timeout-ms N|NAME=N,...] [--override NAME=ABS_JSON]... [--env-literal NAMES] | apply mcp --profiles NAMES|all [--env-command SERVER:KEY=!CMD]... [--enable NAMES] [--timeout-ms NAME=N,...] [--plan|--apply --yes]", flags: [...planApply,
			{ name: "--from", value: "claude|cursor|codex|project|ABS_PATH", description: "Source harness config; claude reads ~/.claude.json and ~/.claude/mcp.json" },
			{ name: "--servers", value: "NAMES|all", description: "Source servers to import" },
			{ name: "--profiles", value: "NAMES|all", description: "Target OMP profiles; all is the default profile plus every named profile" },
			{ name: "--startup-timeout-ms", value: "N|NAME=N,...", description: "Write OMP's per-server timeout (ms), which also bounds the connect handshake; omitted servers keep OMP's 30000 default" },
			{ name: "--override", value: "NAME=ABS_JSON", repeatable: true, description: "Replace one source entry with a server entry from a JSON file, without editing the source config; recorded in the receipt" },
			{ name: "--env-literal", value: "NAMES", description: "Copy these env values verbatim (secret-scanned, never printed); every other env value is written as an env-var reference" },
			{ name: "--env-command", value: "SERVER:KEY=!CMD", repeatable: true, description: "Edit mode: set env KEY of an existing SERVER entry to an OMP !command value (OMP runs it and caches stdout), in place; every other byte is kept; the command text is secret-scanned" },
			{ name: "--enable", value: "NAMES", description: "Edit mode: remove these servers from a profile's disabledServers list, in place" },
			{ name: "--timeout-ms", value: "NAME=N,...", description: "Edit mode: set OMP's per-server timeout (ms) on existing SERVER entries, in place; N >= 1000; every other byte is kept" },
		], example: "omp-kit apply mcp --from claude --servers z3-prover --profiles all --plan --json", runnable: false, mutation: true },
	], example: "omp-kit apply rules --plan --json", runnable: false, mutation: true },
	{ name: "repair", description: "Plan a named reversible repair", usage: "repair --scope rules|policy|extensions|state|github|skills|repo-index [--plan|--apply --yes]", flags: [
		{ name: "--scope", value: "rules|policy|extensions|state|github|skills|repo-index", description: "Required exact reversible repair scope; state only restores the private state root to mode 0700; github rewrites hosts.yml from the Infisical fine-grained token only; skills replaces the local jeff-planning-enhanced SKILL.md with the kit copy after saving the local bytes under the state backups (omp-kit undo RUN_ID restores them); repo-index reports a .git/index that belongs to another repository and promisor remotes that are not the origin, keeps the foreign bytes, rebuilds the index from HEAD only when nothing is staged, and refuses when real staged work exists (REPOINDEX1)" }, ...planApply,
	], example: "omp-kit repair --scope rules --plan --json", runnable: false, mutation: true, dataSchema: repairData },
	{ name: "migrate", description: "Move legacy ~/.agents/rules kit copies to native plugin layering; edited copies are kept and flagged for overlay", usage: "migrate [--plan|--apply --yes]", flags: planApply, example: "omp-kit migrate --plan --json", runnable: false, mutation: true, dataSchema: migrateData },
	{ name: "undo", description: "Guardedly restore one verified receipt", usage: "undo RUN_ID [--yes]", argument: "RUN_ID", flags: [
		{ name: "--yes", description: "Confirm restore after state verification" },
	], example: "omp-kit undo RUN_ID --yes", runnable: false, mutation: true },
	{ name: "audit", description: "Inspect receipt chronology", usage: "audit", flags: [], example: "omp-kit audit --json", runnable: false }, { name: "why", description: "Explain one recorded run", usage: "why RUN_ID", argument: "RUN_ID", flags: [], example: "omp-kit why RUN_ID --json", runnable: false },
	{ name: "explain", description: "Explain recent seat refusals and commit first-try results; report source gaps rather than guessing", usage: "explain [--seat S] [--last N]", flags: [
		{ name: "--seat", value: "S", description: "Seat name; defaults to AGENT_NAME" },
		{ name: "--last", value: "N", description: "Recent seat attempts to include; 1–500, default 50" },
	], example: "omp-kit explain --seat RoseSquirrel --json", runnable: false, dataSchema: explainData },
	{ name: "quickstart", description: "Safe first commands and their limits", usage: "quickstart", flags: [], example: "omp-kit quickstart", runnable: true, dataSchema: textData },
	{ name: "examples", description: "Read-only examples and versioned profile recipes; never activates a profile", usage: "examples [memory-off|mnemopi-manual|model-roles|mcp|omp-watch|skill-set --from-history DAYS [--profile NAME]]", flags: [],
		subcommandOptional: true, subcommands: [
			...PROFILE_RECIPE_KINDS.map((kind) => ({
				name: kind, description: "Show a versioned, unverified profile recipe for manual use",
				usage: `examples ${kind}`, flags: [], example: `omp-kit examples ${kind} --json`, runnable: true, dataSchema: profileRecipeData,
			})),
			{ name: "mcp", description: "Show a static manual example for an existing named MCP profile",
				usage: "examples mcp", flags: [], example: "omp-kit examples mcp --json", runnable: true, dataSchema: textData },
			{ name: "skill-set", description: "Derive a usage-based candidate skill set from session history and render a pruned-profile recipe; never applies it",
				usage: "examples skill-set --from-history DAYS [--profile NAME]", flags: [
					{ name: "--from-history", value: "DAYS", description: "Look back this many days of session transcripts (1..90)" },
					{ name: "--profile", value: "NAME", description: "Profile whose history and settings are measured (default profile when omitted)" },
				], example: "omp-kit examples skill-set --from-history 7 --json", runnable: true, dataSchema: { type: "object",
					required: ["overall", "skill_set"], properties: {
						overall: { enum: ["OK", "DEGRADED"] },
						skill_set: { type: "object", required: ["candidate_skills", "reads", "explicit", "history", "bytes_before", "bytes_after", "capability_check", "recipe", "guidance"] },
					} } },
			{ name: "omp-watch", description: "Render the managed omp-watch launchd/systemd job exactly as service install would write it; never installs it",
				usage: "examples omp-watch", flags: [], example: "omp-kit examples omp-watch --json", runnable: true, dataSchema: { type: "object",
					required: ["label", "watch_path", "launchd_plist", "systemd_path_unit", "systemd_service_unit", "guidance"], properties: {
						label: { type: "string" }, watch_path: { type: "string" }, launchd_plist: { type: "string" },
						systemd_path_unit: { type: "string" }, systemd_service_unit: { type: "string" }, guidance: { type: "string" },
					} } },
		], example: "omp-kit examples", runnable: true, dataSchema: textData },
	{ name: "service", description: "Manage operator service jobs (launchd/systemd); reads foreign jobs, never rewrites them", usage: "service list|install|uninstall|status|doctor|logs|run", flags: [], subcommands: [
		{ name: "list", description: "List known jobs with installed and loaded state", usage: "service list", flags: [], example: "omp-kit service list --json", runnable: false, dataSchema: serviceData },
		{ name: "install", description: "Install a job: render, diff, backup, bootstrap, verify; refuses a label loaded from a different plist unless --replace", usage: "service install JOB [--dry-run] [--plan] [--apply --yes] [--replace] [--preserve-disabled]", argument: "JOB", flags: [
			{ name: "--dry-run", description: "Render the plist, diff and commands without changing anything" },
			{ name: "--plan", description: "Render the install plan (label, diff, plist) without changing anything" },
			{ name: "--apply", description: "Request guarded install" },
			{ name: "--yes", description: "Confirm the install in noninteractive mode" },
			{ name: "--replace", description: "Take over a label already loaded from a different plist (a backup is kept)" },
			{ name: "--preserve-disabled", description: "On macOS, leave a host-disabled job untouched instead of explicitly re-enabling it (used during upgrades)" },
		], example: "omp-kit service install omp-watch --dry-run --json", runnable: false, mutation: true, dataSchema: serviceData },
		{ name: "uninstall", description: "Disable and unload a job, then move its service definition to backup (logs kept unless --purge-logs)", usage: "service uninstall JOB [--purge-logs] [--apply --yes]", argument: "JOB", flags: [
			{ name: "--purge-logs", description: "Delete the job's logs as well as moving the plist" },
			{ name: "--apply", description: "Request guarded uninstall" },
			{ name: "--yes", description: "Confirm the uninstall in noninteractive mode" },
		], example: "omp-kit service uninstall omp-watch --apply --yes --json", runnable: false, mutation: true, dataSchema: serviceData },
		{ name: "status", description: "Read-only loaded state for one job or --all", usage: "service status [JOB|--all]", argument: "JOB", flags: [
			{ name: "--all", description: "Report every known job" },
		], example: "omp-kit service status omp-watch --json", runnable: false, dataSchema: serviceData },
		{ name: "doctor", description: "Read-only checks for one job or --all; --fix reinstalls and rotates own logs", usage: "service doctor [JOB|--all] [--fix --apply --yes]", argument: "JOB", flags: [
			{ name: "--all", description: "Check every known job" },
			{ name: "--fix", description: "Reinstall drifted jobs and rotate oversized own logs" },
			{ name: "--apply", description: "Request guarded fixes" },
			{ name: "--yes", description: "Confirm fixes in noninteractive mode" },
		], example: "omp-kit service doctor omp-watch --json", runnable: false, mutation: true, dataSchema: serviceData },
		{ name: "logs", description: "Print a job's out/err logs", usage: "service logs JOB [--errors] [-n N]", argument: "JOB", flags: [
			{ name: "--errors", description: "Show the error log instead of the output log" },
			{ name: "-n", value: "N", description: "Print the last N lines" },
		], example: "omp-kit service logs omp-watch --json", runnable: false, dataSchema: serviceData },
		{ name: "run", description: "Execute one job now (what launchd runs); writes a receipt (omp-watch tests OMP, scratch-reaper applies scratch quarantine/deletion)", usage: "service run JOB", argument: "JOB", flags: [], example: "omp-kit service run omp-watch --json", runnable: false, dataSchema: serviceData },
	], example: "omp-kit service list --json", runnable: false, dataSchema: serviceData },
	{ name: "send", description: "Send a message to a fleet pane through the kit-seat request/receipt channel (one request file, wait up to 15 s for a typed delivered receipt, never resend; NO_SEAT refuses a bare shell or a pane with no fresh seat heartbeat; tern:<id> resolves a live Tern block from inspection at send time)", usage: "send SESSION PANE MESSAGE | send --ack-pending RECORD", flags: [
		{ name: "--drop-dir", value: "PATH", description: "Drop folder for undelivered messages (default: state-root send-drop)" },
		{ name: "--ack-pending", value: "RECORD", description: "Acknowledge the exact REPLACED_UNPROVEN pending-record path, ledger it and clear suppression; never sends or proves consumption; cannot include a message" },
		{ name: "--no-bead-reason", value: "TEXT", description: "Send a work dispatch that cites no bead id; the reason is recorded in the result" },
		{ name: "--until-delivered", value: "SECONDS", description: "Bound in seconds for a busy-seat Tern send (default 300; 0 refuses immediately; tmux sends ignore it)" },
		{ name: "--cwd", value: "PATH", description: "Absolute repository cwd the tern:<id> seat is bound to (default: the session's cwd or repo in fleet-watch.json)" },
		{ name: "--tern-session", value: "NAME", description: "Tern session name or id holding the tern:<id> block (default: the session's ternSession in fleet-watch.json)" },
		{ name: "--window-key", value: "EP", description: "Control endpoint of the Tern window holding the block, as opened with `tern --control EP` (default: the session's windowKey in fleet-watch.json; none is TERN_WINDOW_UNBOUND)" },
	], example: "omp-kit send omp-test %54 \"status update\" --json", runnable: false, dataSchema: sendData },
	{ name: "brief", description: "Derive a build contract from installed gates and source checks; review landed-line deletion candidates without authorizing them", usage: "brief --repo PATH [--paths PATH...] [--json]", flags: [
		{ name: "--repo", value: "PATH", description: "Repository whose current installed gates define the contract" },
		{ name: "--paths", value: "PATH", repeatable: true, description: "Repository-relative working paths to review with the stale-worktree judge; repeatable" },
	], example: "omp-kit brief --repo . --paths src/cli.ts --json", dataSchema: textData, subcommands: [
		{ name: "frontier", usage: "brief frontier [--date YYYY-MM-DD] [--preview | --status] [--json]",
			description: "Collect public frontier research and write the daily intake; preview does not write, status does not fetch",
			flags: [
				{ name: "--date", value: "YYYY-MM-DD", description: "Brief date (default: local day)" },
				{ name: "--preview", description: "Fetch sources without writing research or ledger files" },
				{ name: "--status", description: "Read saved intake and producer freshness without fetching sources" },
			], example: "omp-kit brief frontier --status --json", dataSchema: frontierBriefData, runnable: false, mutation: true },
		{ name: "build", usage: "brief build [--date YYYY-MM-DD] [--json]", description: "Build the full daily operations brief, including frontier intake",
			flags: [{ name: "--date", value: "YYYY-MM-DD", description: "Brief date (default: local day)" }],
			example: "omp-kit brief build", dataSchema: textData, runnable: false, mutation: true },
	] },
	{ name: "sha", description: "Resolve a commit sha across every fleet repo (kit, companion, ~/.claude, project repos) and report which repos hold it", usage: "sha SHA [--repo PATH]...", argument: "SHA", flags: [
		{ name: "--repo", value: "PATH", repeatable: true, description: "Search exactly these repos instead of the discovered fleet set" },
	], example: "omp-kit sha dd82fb4e --json", runnable: false, dataSchema: shaData },
	{ name: "custody", description: "Answer 'may I edit this path' from git and reservations via the fleet custody probe; one PATH per call", usage: "custody check --repo PATH [--agent NAME] [--reserve [--ttl SECONDS] [--reason TEXT]] PATH", flags: [], subcommands: [
		{ name: "check", description: "Check-time answer (GRANTED) or lease (--reserve) for one repo-relative path; exit 0/10/11/2/3", usage: "custody check --repo PATH [--agent NAME] [--reserve [--ttl SECONDS] [--reason TEXT]] PATH", argument: "PATH", flags: [
			{ name: "--repo", value: "PATH", description: "Repo root the path must live inside" },
			{ name: "--agent", value: "NAME", description: "Agent asking (default: AGENT_NAME)" },
			{ name: "--reserve", description: "Turn a GRANTED answer into an exclusive lease" },
			{ name: "--ttl", value: "SECONDS", description: "Lease TTL with --reserve (default 3600)" },
			{ name: "--reason", value: "TEXT", description: "Lease reason with --reserve (never a credential)" },
		], example: "omp-kit custody check --repo /path/to/repo --json doc/README.md", runnable: false, mutation: true, dataSchema: custodyData, exit_contract: {
			0: { meaning: "GRANTED", retryable: false },
			10: { meaning: "HELD by another owner", retryable: false, remediation: "Coordinate with the holder before retrying." },
			11: { meaning: "DIRTY_UNOWNED", retryable: false, remediation: "Resolve ownership of the existing changes before retrying." },
			2: { meaning: "Invalid request or NOT_RUN", retryable: false },
			3: { meaning: "Custody authority UNAVAILABLE", retryable: false },
		} },
	], example: "omp-kit custody check --repo /path/to/repo --json doc/README.md", runnable: false, dataSchema: custodyData },
	{ name: "beads", description: "Preserving migrations for existing tracker obligations", usage: "beads migrate [FLAGS]", flags: [], runnable: false, subcommands: [
		{ name: "migrate", description: "Plan lossless legacy acceptance repairs; apply only as a non-author with revision checks", usage: "beads migrate [--project PATH] [--actor NAME] [--bead ID]... [--apply]", flags: [
			{ name: "--project", value: "PATH", description: "Tracker and candidate root (default: cwd)" }, { name: "--actor", value: "NAME", description: "Non-author migration actor (default: AGENT_NAME)" },
			{ name: "--bead", value: "ID", repeatable: true, description: "Limit to exact ids; default: all open records" }, { name: "--apply", description: "Apply validated proposals with --if-unchanged and exact readback" },
			{ name: "--yes", description: "Confirm --apply after reviewing the plan; never enables apply by itself" },
		], example: "omp-kit beads migrate --project /path/to/repo --actor Reviewer --json", runnable: false, mutation: true, dataSchema: { type: "object", required: ["overall", "apply", "migrations"], properties: { overall: { enum: ["OK", "FINDINGS"] }, apply: { type: "boolean" }, migrations: { type: "array" } } } },
		{ name: "repair-acceptance-shape", description: "Rewrite `- [a]` acceptance bullets as `- [ ] [a]` checkboxes, preserving every other byte; plan by default, apply only as a non-author", usage: "beads repair-acceptance-shape [--project PATH] [--actor NAME] [--bead ID]... [--apply]", flags: [
			{ name: "--project", value: "PATH", description: "Tracker root (default: cwd)" }, { name: "--actor", value: "NAME", description: "Non-author repair actor (default: AGENT_NAME)" },
			{ name: "--bead", value: "ID", repeatable: true, description: "Limit to exact ids; default: all beads" }, { name: "--apply", description: "Apply validated prefix-only rewrites with --if-unchanged and exact readback" }, { name: "--yes", description: "Confirm --apply after reviewing the plan; never enables apply by itself" },
		], example: "omp-kit beads repair-acceptance-shape --project /path/to/repo --actor Reviewer --json", runnable: false, mutation: true, dataSchema: { type: "object", required: ["overall", "apply", "repairs"], properties: { overall: { enum: ["OK", "FINDINGS"] }, apply: { type: "boolean" }, repairs: { type: "array" } } } },
		{ name: "clean-closes", description: "Count beads closed cleanly since a date; every close that fails a clause (no-evidence, no-verifier, unpinned, vacuous, reopened) is named in its own bucket", usage: "beads clean-closes --since DATE [--project PATH] [--json]", flags: [
			{ name: "--since", value: "DATE", description: "Window start: YYYY-MM-DD (UTC day start) or a full instant; required" },
			{ name: "--project", value: "PATH", description: "Tracker root (default: cwd)" },
		], example: "omp-kit beads clean-closes --since 2026-12-17 --json", runnable: false, dataSchema: cleanClosesData },
	], example: "omp-kit beads migrate --actor Reviewer --json", dataSchema: REFUSAL_DATA_SCHEMA },
	{ name: "intake", description: "Record one request from Joshua, resolve the receiving seat's role, print DO or ROUTE <bead> -> <seat>", usage: "intake --from joshua --text TEXT --seat SEAT [--kind rule|work]", flags: [
		{ name: "--from", value: "NAME", description: "Request source; only joshua is recorded" },
		{ name: "--text", value: "TEXT", description: "Verbatim request text" },
		{ name: "--seat", value: "SEAT", description: "Receiving seat (default: AGENT_NAME)" },
		{ name: "--kind", value: "KIND", description: "rule records a decisions row; work searches beads else creates one (default: work)" },
		{ name: "--self-do", description: "The runner would do the work itself; refused without --role-override" },
		{ name: "--role-override", value: "QUOTE", description: "Joshua's quoted words authorizing a self-do" },
		{ name: "--repo", value: "PATH", description: "Absolute repo root for the decisions ledger and br cwd (default: cwd)" },
		{ name: "--db", value: "PATH", description: "Tracker for br reads/writes" },
		{ name: "--config", value: "PATH", description: "fleet-watch.json for role resolution (default: ~/.config/omp-kit/fleet-watch.json)" },
		{ name: "--parent", value: "ID", description: "Parent bead for a newly created work bead" },
		{ name: "--blocks", value: "ID", description: "Bead id the new work bead blocks" },
		{ name: "--deliver", description: "On ROUTE, set the br assignee, deliver through tern and prove delivery" },
		{ name: "--session", value: "SESSION", description: "Tern session of the receiving seat (with --deliver)" },
		{ name: "--pane", value: "PANE", description: "Tern pane of the receiving seat (with --deliver)" },
		{ name: "--window-key", value: "KEY", description: "Tern window key of the receiving seat (with --deliver)" },
		{ name: "--drop-dir", value: "PATH", description: "Drop folder for unproven deliveries (with --deliver)" },
		{ name: "--director-seat", value: "SEAT", description: "ROUTE target fallback when the roster names no director" },
		{ name: "--worker-seat", value: "SEAT", description: "ROUTE target fallback when the roster names no worker" },
	], example: "omp-kit intake --from joshua --text 'fix this test' --seat chief --json", runnable: false, mutation: true, dataSchema: intakeData },
	{ name: "imessage", description: "Opt-in iMessage relay for Joshua's handle: poll inbound text into the lead seat, reply, push deduplicated blocked-item alerts, send the daily brief", usage: "imessage poll|send TEXT|notify-blocked --key KEY --text TEXT|brief", flags: [], subcommands: [
		{ name: "poll", description: "Deliver new messages from the configured handle to the lead seat; other senders are dropped and logged by hash", usage: "imessage poll", flags: [],
		example: "omp-kit imessage poll --json", runnable: false, dataSchema: { type: "object", required: ["overall"], properties: { overall: { type: "string" } } } },
		{ name: "send", description: "Reply to the configured handle through imsg send", usage: "imessage send TEXT", argument: "TEXT", flags: [],
		example: "omp-kit imessage send 'on it' --json", runnable: false, mutation: true, dataSchema: { type: "object", required: ["overall"], properties: { overall: { type: "string" } } } },
		{ name: "notify-blocked", description: "Push one iMessage per blocking key; a repeated key sends nothing", usage: "imessage notify-blocked --key KEY --text TEXT", flags: [
			{ name: "--key", value: "KEY", description: "Dedupe key for the blocking item" },
			{ name: "--text", value: "TEXT", description: "Push text" },
		], example: "omp-kit imessage notify-blocked --key bead-1 --text 'blocked on you' --json", runnable: false, mutation: true, dataSchema: { type: "object", required: ["overall"], properties: { overall: { type: "string" } } } },
		{ name: "brief", description: "Send the daily bridge summary to the configured handle now", usage: "imessage brief", flags: [],
		example: "omp-kit imessage brief --json", runnable: false, mutation: true, dataSchema: { type: "object", required: ["overall"], properties: { overall: { type: "string" } } } },
	], example: "omp-kit imessage poll --json", runnable: false, dataSchema: { type: "object", required: ["overall"], properties: { overall: { type: "string" } } } },
	{ name: "infra", description: "Pin, check and promote the toolchain the gates run on (test before upgrade, human promotes); plan and verify machine tool/library upgrades against fleet pins and installed dependents", usage: "infra pin|check|promote|undo|upgrade-plan|upgrade-verify", flags: [], subcommands: [
		{ name: "upgrade-plan", description: "Before upgrading a machine tool or library: list every fleet repo pin (.bun-version/.node-version/.nvmrc/.tool-versions, package.json engines and packageManager, rch --require-tool, rust-toolchain) and every installed dependent (brew uses --installed); refuse naming each pin the --pin-plan does not cover", usage: "infra upgrade-plan --tool NAME [--pin-plan TEXT] [--repo PATH]...", flags: [
			{ name: "--tool", value: "NAME", description: "Tool or Homebrew formula about to be upgraded" },
			{ name: "--pin-plan", value: "TEXT", description: "Bump plan naming every listed pin file (absolute path) changed in the same change" },
			{ name: "--repo", value: "PATH", repeatable: true, description: "Scan exactly these repos instead of the discovered fleet set" },
		], example: "omp-kit infra upgrade-plan --tool bun --json", runnable: false, dataSchema: infraData },
		{ name: "upgrade-verify", description: "After the upgrade: start every binary of every installed dependent with --version and name each that no longer starts (loader error, signal or hang)", usage: "infra upgrade-verify --tool NAME", flags: [
			{ name: "--tool", value: "NAME", description: "Tool or Homebrew formula that was upgraded" },
		], example: "omp-kit infra upgrade-verify --tool simdjson --json", runnable: false, dataSchema: infraData },
		{ name: "pin", description: "Show pinned toolchain versions and drift against installed", usage: "infra pin [--file PATH]", flags: [
			{ name: "--file", value: "PATH", description: "Pin file to read (default: kit scripts/test-role.json)" },
		], example: "omp-kit infra pin --json", runnable: false, dataSchema: infraData },
		{ name: "check", description: "Run the ladder with a candidate binary first on PATH and name the failing stage", usage: "infra check --tool NAME --candidate VERSION --binary PATH [--prefix DIR] [--wait] [--force]", flags: [
			{ name: "--tool", value: "NAME", description: "Tool to check (bun, typescript-language-server)" },
			{ name: "--candidate", value: "VERSION", description: "Candidate version under test" },
			{ name: "--binary", value: "PATH", description: "Candidate binary to stage into the isolated prefix" },
			{ name: "--prefix", value: "DIR", description: "Isolated prefix root (default: state-root infra-check)" },
			{ name: "--wait", description: "Wait for the load to drop under 1.5x cores instead of refusing" },
			{ name: "--wait-timeout-min", value: "N", description: "Minutes to wait for quiet with --wait (default 120)" },
			{ name: "--force", description: "Run now above the load limit; the verdict is INCONCLUSIVE" },
		], example: "omp-kit infra check --tool bun --candidate 1.5.0 --binary /tmp/bun-1.5.0/bun --json", runnable: false, dataSchema: infraData },
		{ name: "promote", description: "Certify a checked candidate in an editable standalone pin file (human only)", usage: "infra promote --tool NAME --candidate VERSION --binary PATH --file PATH --human --apply --yes", flags: [
			{ name: "--tool", value: "NAME", description: "Tool to promote" },
			{ name: "--candidate", value: "VERSION", description: "Checked version to certify" },
			{ name: "--binary", value: "PATH", description: "Candidate binary (re-verified before certifying)" },
			{ name: "--file", value: "PATH", description: "Editable standalone pin file; the packaged test role is immutable" },
			{ name: "--human", description: "Explicit human authorization: Josh promotes, agents prepare" },
			{ name: "--apply", description: "Request the guarded pin update" },
			{ name: "--yes", description: "Confirm the pin update in noninteractive mode" },
		], example: "omp-kit infra promote --tool bun --candidate 1.5.0 --binary /tmp/bun-1.5.0/bun --file /path/to/pins.toml --human --apply --yes --json", runnable: false, mutation: true, dataSchema: infraData },
		{ name: "undo", description: "Restore the pin file from a promote backup", usage: "infra undo --receipt PATH --apply --yes", flags: [
			{ name: "--receipt", value: "PATH", description: "Promote receipt naming the backup to restore" },
			{ name: "--file", value: "PATH", description: "Optional: must match the original editable path named in the receipt" },
			{ name: "--apply", description: "Request the guarded restore" },
			{ name: "--yes", description: "Confirm the restore in noninteractive mode" },
		], example: "omp-kit infra undo --receipt PATH --apply --yes --json", runnable: false, mutation: true, dataSchema: infraData },
	], example: "omp-kit infra pin --json", runnable: false, dataSchema: infraData },
	{ name: "reserve", description: "Reserve path globs for this seat on the Board: one task per glob in res/<project>, claimed with a lease; refused when another holder's glob overlaps, or the same seat's other bead holds it", usage: "reserve GLOB... --reason BEAD [--ttl SECONDS] [--project PATH]", argument: "GLOB...", maxArguments: 129, flags: [
		{ name: "--reason", value: "BEAD", description: "Bead the hold is for (required)" },
		{ name: "--ttl", value: "SECONDS", description: "Lease in seconds, 30-3600 (default 3600)" },
		{ name: "--project", value: "PATH", description: "Project checkout (default: the current git root)" },
	], example: "omp-kit reserve 'src/mod/**' --reason fix-parser --json", runnable: false, mutation: true, dataSchema: reservationData },
	{ name: "release", description: "Release this seat's Board reservations: the named globs, or every one with --all", usage: "release GLOB...|--all [--reason BEAD] [--project PATH]", argument: "GLOB...", maxArguments: 129, flags: [
		{ name: "--all", description: "Release every reservation this seat holds (in place of globs)" }, { name: "--reason", value: "BEAD", description: "Release only holds for this bead (default: every hold in scope)" },
		{ name: "--project", value: "PATH", description: "Project checkout (default: the current git root)" },
	], example: "omp-kit release --all --json", runnable: false, mutation: true, dataSchema: reservationData },
	{ name: "reservations", description: "List open Board reservations for a project; --check-staged refuses (exit 1) staged paths another holder reserved, for the pre-commit member; --stale also lists holds older than N minutes", usage: "reservations [--project PATH] [--check-staged] [--stale MINUTES] [--json]", flags: [
		{ name: "--project", value: "PATH", description: "Project checkout (default: the current git root)" }, { name: "--check-staged", description: "Judge staged paths against other holders' reservations; fail-closed last-good cache when the Board is down" },
		{ name: "--stale", value: "MINUTES", description: "Also list every open hold older than MINUTES, with owner, path and age; a hold whose owning process has ended is reported under ended instead of holds" },
	], example: "omp-kit reservations --json", runnable: false, dataSchema: reservationData },
	{ name: "scratch",
		description: `Release finished owned task scratch; reap dead owned sessions, quarantine released or idle unowned entries, delete expired quarantine. Unowned-active rule: ${UNOWNED_ACTIVE_RULE}. Plan and apply JSON include per-row sizes, per-root/per-verdict totals, malformed-owner counts and the exact policy; apply also includes a reaper receipt.`,
		usage: "scratch plan|release DIR|use DIR|unuse DIR|mine|new|apply|gate --at POINT [--apply --yes]", flags: [], subcommands: [
			{ name: "use", description: "Register a process as a user of one owned scratch dir (its TMPDIR or work storage): records its incarnation (pid and process start) in DIR/.users under a private lock with an atomic rewrite, pruning dead, reused and zombie records. While any registered user probes live or unknown, release --now refuses USER_LIVE and apply keeps the dir (LIVE user-live), even with no file open. Liveness evidence only: it grants no authority to release", usage: "scratch use DIR [--pid PID]", argument: "DIR", flags: [
				{ name: "--pid", value: "PID", description: "The user process; default the process that ran omp-kit (its parent, normally the shell or runner working in the dir)" },
			], example: "omp-kit scratch use /repo/var/agent-tmp/grade.123 --pid 4242 --json", runnable: false, mutation: true, dataSchema: scratchUseData },
			{ name: "unuse", description: "Remove every user record of a pid from DIR/.users (and prune dead records), lifting its USER_LIVE block", usage: "scratch unuse DIR [--pid PID]", argument: "DIR", flags: [
				{ name: "--pid", value: "PID", description: "The user process to remove; default the process that ran omp-kit (its parent)" },
			], example: "omp-kit scratch unuse /repo/var/agent-tmp/grade.123 --pid 4242 --json", runnable: false, mutation: true, dataSchema: scratchUseData },
			{ name: "new", description: "Create one owned task scratch dir with a JSON .owner and print its path plus a release capability (data.capability, 256 random bits returned only here; .owner keeps its sha256, never the token). Keep the capability: `scratch release DIR --capability TOKEN` releases the dir from any later process, whatever its seat or pid; the only writer agents use", usage: "scratch new --label LABEL [--bead ID] [--export COMMIT] [--print-dir]", flags: [
				{ name: "--label", value: "LABEL", description: "Directory label: <repo>/var/agent-tmp/<label>.<pid>" },
				{ name: "--bead", value: "ID", description: "Bead that owns this work, recorded in .owner" },
				{ name: "--export", value: "COMMIT", description: "Exact commit to export into data.exportDir (<data.dir>/src); data.dir stays the owned root for TMPDIR and release. Admitted before anything is created: the commit's tracked bytes are refused with DISK_ADMISSION_REFUSED when subtracting them would leave the target volume under 14% of its size (OMP_KIT_DISK_FLOOR_PCT) plus sbh's reserve burst q99 (OMP_KIT_DISK_BURST_BYTES, default 5 GiB without sbh)" },
				{ name: "--print-dir", description: "Print only the absolute owned dir and exit 0; on any refusal print nothing on stdout, the reason on stderr, and exit nonzero (mktemp's contract). It returns no release capability, so only the creating registered seat incarnation or the verified live invoking shell can release the dir; an arbitrary or non-shell caller outside those still needs the JSON release capability, and the dir waits for the reaper. To keep the capability without logging the response: "
					+ BRIEF_SCRATCH_CREATE.replace("<x>", "X") + `; then ${BRIEF_SCRATCH_RELEASE}. Keep each assignment apart from export and use jq -e: a refusal must never become the path null. Exclusive with --json` },
			], example: BRIEF_SCRATCH_CREATE.replace("<x>", "probe"), runnable: false, dataSchema: scratchData },
			{ name: "plan", description: "Read-only scratch preview. PARTIAL means the scan or measurements did not finish: UNKNOWN row sizes are null, and totals are measured subtotals, not an apply authorization", usage: "scratch plan", flags: [], example: "omp-kit scratch plan --json", runnable: false, dataSchema: scratchData },
			{ name: "mine", description: "List the caller's own scratch dirs (owner agent and session, or the caller's exact pid) with their state (unreleased, released, held, hold-expired) and bin; a dir that records its creator_session is listed only to that incarnation (--session, else PI_SESSION_ID), and to the seat's main session once the creator's lease is no longer held; live process_start-matching owners are in-use and not owed; exit 0, overall FINDINGS while any is unreleased or its hold expired. Read-only unless --at is given", usage: "scratch mine [--at review|close|session-end] [--session ID]", flags: [
				{ name: "--at", value: "review|close|session-end", description: "The disposal point asking: appends one flag row to the reap log when the caller has unreleased or hold-expired dirs, so a week of flags can be audited before the warning is promoted to a refusal" },
				{ name: "--session", value: "ID", description: "The calling agent's own omp session id, for a caller whose environment does not carry it (a guard extension in the seat's omp process); overrides PI_SESSION_ID for attribution only. A malformed id is refused SCRATCH_SESSION_INVALID" },
		], example: "omp-kit scratch mine --json", runnable: false, dataSchema: scratchMineData },
		{ name: "gate", description: "Enforcement at a disposal point: refuse (exit 1, SCRATCH_OWED) while the session holds an undisposed dir; fail-open (UNPROVEN, exit 0) when the ownership census cannot be listed", usage: "scratch gate --at review|close|wave|push|session-end [--session ID]", flags: [
			{ name: "--at", value: "review|close|wave|push|session-end", description: "The disposal point asking: review, close, wave, push or session-end" },
			{ name: "--session", value: "ID", description: "The calling agent's own omp session id, as for scratch mine; attribution only" },
		], example: "omp-kit scratch gate --at wave --json", runnable: false, dataSchema: scratchGateData },
		{ name: "budget", description: "WRITERBUDGET1: measure every unreleased scratch reservation against its own budget in ACTUAL bytes (512-byte blocks, hard links counted once) and answer a write admission. Read-only: it never releases, quarantines or writes. --bytes DIR answers whether a writer may add N more bytes into DIR: it refuses SCRATCH_WRITE_BUDGET_EXCEEDED naming the writer and its budget, or SCRATCH_WRITE_BUDGET_UNKNOWN when the tree or reservation cannot be measured - an unmeasurable tree is never admitted blind", usage: "scratch budget [--dir DIR] [--bytes N]", flags: [
			{ name: "--dir", value: "DIR", description: "Reservation to report, or the target of a --bytes admission (default: every unreleased reservation)" },
			{ name: "--bytes", value: "N", description: "Additional bytes a writer intends to write into --dir; requires --dir" },
		], example: "omp-kit scratch budget --dir /repo/var/agent-tmp/work.123 --bytes 1048576 --json", runnable: false, dataSchema: scratchData },
		{ name: "release", description: "Mark one finished task directory for quarantine, or retire it with --now. The owner seat, scratch capability, owning process or its child authorizes release. Evidence and promote require a complete committed and pushed copy; a digest citation is not a copy. Legacy owner records require --legacy-owner --reason TEXT --yes", usage: "scratch release DIR [--bin throwaway|evidence|promote [--ref file:PATH]] [--now] [--capability TOKEN] [--legacy-owner --reason TEXT --yes]", argument: "DIR", flags: [
			{ name: "--bin", value: "throwaway|evidence|promote", description: "Throwaway needs no reference. Evidence and promote may retire only with a complete retained copy. A hold cannot be released with this command" },
			{ name: "--ref", value: "file:PATH", description: "With --bin evidence or promote: a complete matching tree, or one byte-identical file for single-file scratch, committed and pushed in the owner's repository. Relative paths resolve in that repository" },
			{ name: "--now", description: "Retire the directory after rechecking ownership, inode, active users and open files. Use the same bin and reference on retry. The owner can replace a provably stale evidence or promote reference with a verified copy under the same bin; an earlier unbinned release can take a bin. A failed recheck leaves the directory and exits SCRATCH_RELEASE_HELD. An absent directory is refused as directory-gone" },
			{ name: "--capability", value: "TOKEN", description: "The release capability `scratch new` returned for this directory (data.capability); authorizes the release from any process when its sha256 matches the one in .owner. OMP_KIT_SCRATCH_CAPABILITY is read when the flag is absent. A wrong or missing token, with no seat match, is refused caller-not-owner. It is also the only route to a directory another live incarnation of the same seat made (its creator_session lease is held): without it that release is refused SCRATCH_RELEASE_SIBLING_LIVE" },
			{ name: "--legacy-owner", description: "Explicit operator release for an unreadable legacy ownership format; requires --reason TEXT --yes. Preserves the original owner text and every root, identity and open-file check; does not bypass structured ownership" },
			{ name: "--reason", value: "TEXT", description: "Nonempty single-line reason recorded with the original legacy owner and releasing actor; accepted only with --legacy-owner --yes" },
			{ name: "--yes", description: "Confirm the explicit legacy-owner release; does not waive any eligibility check" },
		], example: "omp-kit scratch release /repo/var/agent-tmp/omp.123 --bin throwaway --now --json", runnable: false, dataSchema: scratchReleaseData },
		{ name: "index-lock", description: "Report stale empty .git/index.lock, attributed live holders, and orphaned git network helpers older than 30 min (report only). --apply is always refused. --reap --yes moves stale index.lock and next-index-*.lock aside only without an open fd or live index writer, with a ledger receipt", usage: "scratch index-lock --repo DIR [--reap --yes [--min-age-ms N] [--ledger PATH]]", flags: [...planApply, { name: "--repo", value: "DIR", description: "Repository root holding .git" }, { name: "--reap", description: "Gated apply: move stale locks aside, never unlink" }, { name: "--min-age-ms", value: "N", description: "Minimum lock age in milliseconds; non-negative integer, default 120000" }, { name: "--ledger", value: "PATH", description: "Receipt ledger file; default ~/.local/state/omp-kit/index-lock-ledger.jsonl" }], example: "omp-kit scratch index-lock --repo /repo --json", runnable: false, mutation: true, dataSchema: indexLockData },
			{ name: "apply", description: "Apply the guarded plan, delete expired quarantine, then kill orphaned harness servers; the JSON response repeats the policy and totals and includes the reaper receipt and the gap report. With --file-gaps, guarded gap classes are filed to their owning beads (one br comment per bead, only dirs no earlier run filed)", usage: "scratch apply [--apply --yes [--file-gaps [--db PATH]]]", flags: [
			{ name: "--apply", description: "Request guarded apply" },
			{ name: "--yes", description: "Confirm the apply in noninteractive mode" },
			{ name: "--file-gaps", description: "File each guarded gap class to its owning bead; without it the exact br commands are printed and nothing is filed" },
			{ name: "--db", value: "PATH", description: "Tracker beads.db for filing gap comments (else br auto-discovers or uses BEADS_DB)" },
		], example: "omp-kit scratch apply --apply --yes --json", runnable: false, mutation: true, dataSchema: scratchData },
	], example: "omp-kit scratch plan --json", runnable: false, dataSchema: scratchData },
	{ name: "checkouts",
		description: "Inventory ovnfs checkouts fleet-wide and reap them by rule: archive the diff and untracked files first (checkout.patch plus manifest, verified by git apply --check against the recorded HEAD tree), then remove idle checkouts with an empty diff. Active checkouts are never touched; landed or empty checkouts go first. plan is read-only; reap needs --apply --yes.",
		usage: "checkouts plan|reap|reaper [--idle-days N] [--batch-size N] [--apply --yes]", flags: [], subcommands: [
			{ name: "plan", description: "Read-only inventory of every checkout with idle age, diff state, best-effort bytes and eligibility; changes nothing", usage: "checkouts plan [--idle-days N]", flags: [
				{ name: "--idle-days", value: "N", description: "Idle bar in days (default 7, minimum 3 = 72 h floor): only checkouts untouched this long are eligible" },
			], example: "omp-kit checkouts plan --json", runnable: false, dataSchema: checkoutData },
			{ name: "reap", description: "Bounded resumable reap: verify custody, respect owner stamps, lease, identity and fingerprint fences, remove only fenced rows, keep a cursor at $XDG_STATE_HOME/omp-kit/ovnfs-reap.json and emit one schema-pinned receipt; a deadline or budget refusal exits 3 and keeps partial progress", usage: "checkouts reap [--idle-days N] [--batch-size N] [--budget-s N] [--budget-bytes N] --apply --yes", flags: [
				{ name: "--idle-days", value: "N", description: "Idle bar in days (default 7, minimum 3 = 72 h floor; automatic runs never remove checkouts with own work)" },
				{ name: "--batch-size", value: "N", description: "Rows considered in one run (default 100, 1..1000); remaining rows stay pending for the next run" },
				{ name: "--budget-s", value: "N", description: "Wall-clock budget in seconds (default 600); a run not starting with its reserve left stops with exit 3" },
				{ name: "--budget-bytes", value: "N", description: "Allocated-byte budget for one run; a row that would exceed it stops the run with exit 3" },
				{ name: "--apply", description: "Request guarded apply" },
				{ name: "--yes", description: "Confirm the apply in noninteractive mode" },
			], example: "omp-kit checkouts reap --apply --yes --batch-size 100 --json", runnable: false, mutation: true, dataSchema: checkoutData },
			{ name: "reaper", description: "Read-only status of the installed ai.zeststream.ovnfs-reaper label: scope argv, duplicate reaper labels, scratch jobs left alone, install plan paths and the last run receipt", usage: "checkouts reaper", flags: [], example: "omp-kit checkouts reaper --json", runnable: false, dataSchema: checkoutData },
		], example: "omp-kit checkouts plan --json", runnable: false, dataSchema: checkoutData },
	{ name: "checkout", description: "Stamped per-seat checkout creation under the managed owner cap", usage: "checkout new|broker|tap [--bead ID --purpose P] [--source DIR] [--rev SHA] [--name NAME] [--lease 8h]", flags: [], subcommands: [{ name: "new", description: "Create one stamped checkout under the enrolled seat cap; a ninth refuses CHECKOUT_CAP naming the oldest instance and its existing cleanup command", usage: "checkout new --bead ID --purpose build|repro|reanchor|land|review|verify [--source DIR] [--rev SHA] [--name NAME] [--lease 8h]", flags: [{ name: "--bead", value: "ID", description: "Bead that owns this checkout" }, { name: "--purpose", value: "P", description: "Checkout purpose: build, repro, reanchor, land, review or verify" }, { name: "--source", value: "DIR", description: "Absolute project source directory (default: cwd)" }, { name: "--rev", value: "SHA", description: "Commit SHA to start the checkout at" }, { name: "--name", value: "NAME", description: "Explicit checkout name" }, { name: "--lease", value: "DURATION", description: "Lease duration, default 8h (1 minute to 72 hours)" }], example: "omp-kit checkout new --bead ID --purpose build --json", runnable: false, mutation: true, dataSchema: checkoutOwnerData }, { name: "broker", description: "Run the optional same-user seat-enrollment helper (no dedicated OS principal or authority)", usage: "checkout broker --workspace DIR", flags: [{ name: "--workspace", value: "DIR", description: "Absolute managed workspace directory" }], example: "omp-kit checkout broker --workspace /workspace --json", runnable: false, dataSchema: checkoutOwnerData }, { name: "tap", description: "Helper checkout tap: bind writes the existing schema-1 owner stamp after creation while checking the LIVE cap (warning only, dead counted separately); begin exposes the read-only live cap check; never removes or clears a checkout", usage: "checkout tap --action begin|bind [--name NAME] [--cwd DIR] [--output TEXT]", flags: [{ name: "--action", value: "begin|bind", description: "Tap phase: begin checks the live cap; bind checks the live cap and stamps the created owner" }, { name: "--name", value: "NAME", description: "Requested checkout name" }, { name: "--cwd", value: "DIR", description: "Calling directory" }, { name: "--output", value: "TEXT", description: "Real ovnfs new output" }], example: "omp-kit checkout tap --action bind --output /path/to/checkout --json", runnable: false, dataSchema: tapCommandData }], example: "omp-kit checkout new --bead ID --purpose build --json", runnable: false, dataSchema: checkoutOwnerData },
	{ name: "fleet", description: "Act on the live tmux fleet", usage: "fleet flush-pending [--apply --yes]", flags: [], subcommands: [
		{ name: "flush-pending", description: "Find idle omp panes holding a queued band or composer text, and turns showing a band for 5+ min or frozen (spinner over an unchanged screen). Plan by default; --apply only sends Alt+Up then Enter to an idle pane whose queued band sits over an empty composer; everything else, busy and frozen panes included, is reported and never sent keys", usage: "fleet flush-pending [--apply --yes]", flags: planApply, example: "omp-kit fleet flush-pending --json", runnable: false, mutation: true, dataSchema: flushPendingData },
		{ name: "respawn", description: "Report panes running a stale plugin (omp started before the latest applied relink); with --panes and --apply --yes, respawn named idle panes with --resume, strictly serially. Busy, frozen, dirty, reservation-holding and sessionless panes are reported, never touched", usage: "fleet respawn [--panes SESSION:W.P,...] [--apply --yes]", flags: [...planApply, { name: "--panes", value: "PANES", description: "Comma-separated pane labels to respawn (session:window.pane); required with --apply" }], example: "omp-kit fleet respawn --json", runnable: false, mutation: true, dataSchema: respawnData },
	], example: "omp-kit fleet flush-pending --json", runnable: false, dataSchema: flushPendingData },
	{ name: "ci", description: "Read-only CI status over tracked repos; never dispatches or reruns", usage: "ci status", flags: [], subcommands: [
		{ name: "status", description: "Show cached CI status per repo; UNAVAILABLE when the cache is missing or stale", usage: "ci status", flags: [], example: "omp-kit ci status --json", runnable: false, dataSchema: ciStatusData },
		{ name: "wait", description: "Wait for main CI from shared cache filesystem events, never GitHub; exits 0 success, 1 non-success, or 3 for unavailable evidence (including unsupported PR scope)", usage: "ci wait --repo OWNER/REPO --sha SHA [--scope main|pr] [--workflow NAME] [--since ISO8601] [--timeout-s N]", flags: [
			{ name: "--repo", value: "OWNER/REPO", description: "Exact cached GitHub repository" },
			{ name: "--sha", value: "SHA", description: "Commit SHA or hexadecimal prefix of at least 7 characters" },
			{ name: "--scope", value: "main|pr", description: "Main (default) consumes the cache; PR heads are unsupported and return immediately" },
			{ name: "--workflow", value: "NAME", description: "Workflow name (default CI)" },
			{ name: "--since", value: "ISO8601", description: "Minimum run updated_at (default command start)" },
			{ name: "--timeout-s", value: "N", description: "Positive deadline in seconds (default 3600)" },
		], example: "omp-kit ci wait --repo owner/repo --sha abc1234 --json", runnable: false,
			dataSchema: { type: "object", required: ["overall", "repo", "sha", "workflow", "cache_age_ms", "last_row"], properties: {
				overall: { enum: ["PASS", "FAIL", "UNAVAILABLE"] }, repo: { type: "string" }, sha: { type: "string" },
				workflow: { type: "string" }, cache_age_ms: { type: ["number", "null"] }, last_row: { type: ["object", "null"] },
			} } },
	], example: "omp-kit ci status --json", runnable: false, dataSchema: ciStatusData },
	{ name: "help", description: "Show grammar for a topic", usage: "help [TOPIC]", argument: "TOPIC", flags: [], example: "omp-kit help update", runnable: true, dataSchema: textData },
	{ name: "completion", description: "Generate shell completion for documented grammar", usage: "completion bash|zsh|fish", flags: [], subcommands: [
		{ name: "bash", description: "Bash completion", usage: "completion bash", flags: [], example: "omp-kit completion bash", runnable: true, dataSchema: completionData },
		{ name: "zsh", description: "Zsh completion", usage: "completion zsh", flags: [], example: "omp-kit completion zsh", runnable: true, dataSchema: completionData },
		{ name: "fish", description: "Fish completion", usage: "completion fish", flags: [], example: "omp-kit completion fish", runnable: true, dataSchema: completionData },
	], example: "omp-kit completion bash", runnable: true },
	{ name: "capabilities", description: "List presently runnable commands; filter discovery with --command NAME (repeatable or comma-separated)", usage: "capabilities [--command NAME]...", flags: [
		{ name: "--command", value: "NAME", repeatable: true, description: "Only these command names or quoted command paths; repeat or use comma-separated names" },
	], example: "omp-kit capabilities --json --command land", runnable: true, dataSchema: grammarData },
	{ name: "schema", description: "Describe envelope, command data and grammar", usage: "schema", flags: [], example: "omp-kit schema --json", runnable: true, dataSchema: schemaData },
	{ name: "robot-docs", description: "Agent guidance from the live command grammar", usage: "robot-docs guide", flags: [], subcommands: [
		{ name: "guide", description: "Safe automation guidance", usage: "robot-docs guide", flags: [], example: "omp-kit robot-docs guide", runnable: true, dataSchema: textData },
	], example: "omp-kit robot-docs guide", runnable: true },
];

export function findCommand(name: string, children: readonly Command[] = COMMANDS): Command | undefined {
	return children.find((command) => command.name === name);
}

export function commandFlags(command: Command): readonly Flag[] {
	return [...GLOBAL_FLAGS.filter(flag => !flag.standalone), ...command.flags];
}

import { mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ArtifactError, readLocalArtifact, strictJson } from "./kitlib/artifact.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import { runSync } from "./kitlib/run.ts";
import type { PresentationResult } from "./output.ts";
import { parseBoxes } from "./verify.ts";
import { isRecord } from "./type-guards.ts";

export const ADOPTION_SCHEMA = "omp-kit-adoption-v1";
export const ADOPTION_REL = join(".omp", "adoption.json");
const PLAN_CONFIG_REL = join(".omp", "plan.toml");
const MAX_PLAN_BYTES = 8 * 1024 * 1024;
const MAX_CONFIG_BYTES = 1 << 20;
const MAX_DECISION_BYTES = 1 << 20;
const MAX_RECEIPT_BYTES = 1 << 20;
const MAX_TRACKER_OUTPUT_BYTES = 64 * 1024 * 1024;
const BR_TIMEOUT_S = 20;
const DECISION_ID = /^J-\d{4}-\d{2}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9-]+$/;
const TABLE_HEADER = /^\s*\[([^\[\]]+)\]\s*(?:#.*)?$/;
const ANY_TABLE_HEADER = /^\s*\[/;

export type AdoptionLand = {
	ci_mode: "github" | "none";
	land_route: "pr-ci" | "exact-parent-no-ci";
	decision_path: string | null;
	decision_id: string | null;
};

export type AdoptionReceipt = {
	schema: 1;
	schema_id: string;
	actor: string;
	plan_name: string;
	mission: string;
	plan_path: string;
	plan_sha256: string;
	missions: string[];
	scope_labels: string[];
	open: number;
	closed: number;
	deferred: number;
	total: number;
	legacy_acceptance: boolean;
	legacy_rows: number;
	land: AdoptionLand;
};

export type PlanningAdoptOptions = {
	repo: string;
	actor: string;
	cwd?: string;
	writeConfig?: boolean;
	missions?: string;
	scopeLabels?: string;
	ciMode?: string;
	landRoute?: string;
	decisionPath?: string;
	decisionId?: string;
	env?: NodeJS.ProcessEnv;
};

export const planningAdoptData = { type: "object", required: ["kind", "overall", "repo", "actor", "receipt_path", "text"], properties: {
	kind: { enum: ["planning-adopt"] }, overall: { enum: ["ADOPTED", "UNCHANGED", "REFUSED"] },
	repo: { type: "string" }, actor: { type: "string" }, receipt_path: { type: "string" },
	schemas: { type: "string" }, plan_sha256: { type: ["string", "null"] },
	missions: { type: "array", items: { type: "string" } }, scope_labels: { type: "array", items: { type: "string" } },
	open: { type: "number" }, closed: { type: "number" }, deferred: { type: "number" }, total: { type: "number" },
	legacy_acceptance: { type: "boolean" }, legacy_rows: { type: "number" },
	config_written: { type: "boolean" }, decision_written: { type: "boolean" }, text: { type: "string" },
} };

function ordered(values: readonly string[]): string[] {
	return [...new Set(values)].sort();
}

function isSlug(value: string): boolean {
	return value.length > 0 && !value.startsWith("-") && !value.endsWith("-") && SLUG.test(value);
}

function repoRelative(repo: string, value: string): string | null {
	if (!value || value.includes("\0")) return null;
	const absolute = resolve(repo, value);
	const rel = relative(repo, absolute);
	if (!rel || rel === "." || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return null;
	return rel;
}

function flagRepoRelative(repo: string, value: string): string | null {
	if (!value || isAbsolute(value)) return null;
	return repoRelative(repo, value);
}

function refusal(code: string, message: string, remediation: string, data: Record<string, unknown> = {}): PresentationResult {
	return { code: 2, data: { kind: "planning-adopt", overall: "REFUSED", ...data, text: message }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

type ArtifactRead =
	| { kind: "missing" }
	| { kind: "invalid"; reason: string }
	| { kind: "ok"; bytes: Uint8Array; text: string; sha256: string; mode: number; path: string };

function readArtifact(path: string, allowedRoot: string, maxBytes: number): ArtifactRead {
	try {
		const artifact = readLocalArtifact(path, { allowedRoot, maxBytes });
		const text = new TextDecoder("utf-8", { fatal: true }).decode(artifact.bytes);
		return { kind: "ok", bytes: artifact.bytes, text, sha256: artifact.sha256, mode: statSync(path).mode & 0o755, path: artifact.path };
	} catch (error) {
		if (error instanceof ArtifactError) {
			if (error.code === "MISSING") return { kind: "missing" };
			return { kind: "invalid", reason: `${error.code}${error.evidence.reason ? `: ${String(error.evidence.reason)}` : ""}` };
		}
		return { kind: "invalid", reason: error instanceof Error ? error.message : String(error) };
	}
}

function stringArray(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || !item.trim()) return null;
		out.push(item.trim());
	}
	return ordered(out);
}

function parseListFlag(value: string | undefined, field: string): { ok: true; value?: string[] } | { ok: false; message: string } {
	if (value === undefined) return { ok: true };
	const out: string[] = [];
	for (const part of value.split(",")) {
		const item = part.trim();
		if (!item) return { ok: false, message: `${field} must be a comma-separated list of non-empty values` };
		out.push(item);
	}
	return { ok: true, value: ordered(out) };
}

function withTomlKeys(text: string, section: string, entries: readonly [string, string][]): string {
	if (entries.length === 0) return text;
	const trailingNewline = text.endsWith("\n");
	const body = trailingNewline ? text.slice(0, -1) : text;
	const lines = body === "" ? [] : body.split("\n");
	const added = entries.map(([key, value]) => `${key} = ${value}`);
	let header = -1;
	for (let index = 0; index < lines.length; index++) {
		const match = TABLE_HEADER.exec(lines[index]!);
		if (match && match[1]!.trim() === section) { header = index; break; }
	}
	if (header < 0) {
		if (lines.length > 0 && lines[lines.length - 1]!.trim() !== "") lines.push("");
		lines.push(`[${section}]`, ...added);
	} else {
		let end = lines.length;
		for (let index = header + 1; index < lines.length; index++) {
			if (ANY_TABLE_HEADER.test(lines[index]!)) { end = index; break; }
		}
		let insertAt = end;
		while (insertAt > header + 1 && lines[insertAt - 1]!.trim() === "") insertAt--;
		lines.splice(insertAt, 0, ...added);
	}
	return `${lines.join("\n")}\n`;
}

function decisionIds(text: string): { ok: true; id: string } | { ok: false; reason: string } {
	const ids: string[] = [];
	for (const raw of text.split("\n")) {
		const trimmed = raw.trim().replace(/^- +/, "").trim();
		const match = /^decision_id[ \t]*[:=][ \t]*(.+)$/.exec(trimmed);
		if (!match) continue;
		const value = match[1]!.trim().replace(/^["']|["']$/g, "");
		if (!DECISION_ID.test(value)) return { ok: false, reason: `decision_id ${JSON.stringify(value)} is not J-YYYY-MM-DD-NN` };
		ids.push(value);
	}
	if (ids.length === 0) return { ok: false, reason: "decision file names no decision_id" };
	const unique = ordered(ids);
	if (unique.length !== 1) return { ok: false, reason: "decision file names more than one decision_id" };
	return { ok: true, id: unique[0]! };
}

function readTrackerRows(repo: string, labels: readonly string[], env: NodeJS.ProcessEnv | undefined): { kind: "ok"; rows: Record<string, unknown>[] } | { kind: "invalid"; reason: string } {
	const database = join(repo, ".beads", "beads.db");
	let databaseStat;
	try { databaseStat = statSync(database); } catch { return { kind: "invalid", reason: `tracker database is missing: ${database}` }; }
	if (!databaseStat.isFile()) return { kind: "invalid", reason: `tracker database is not a regular file: ${database}` };
	const argv = ["br", "list", "--status", "all", "--limit", "0", "--json"];
	for (const label of labels) argv.push("--label-any", label);
	argv.push("--db", database, "--no-auto-import", "--no-auto-flush", "--no-daemon", "--no-color");
	let result;
	try {
		const childEnv = env ? Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : undefined;
		result = runSync(argv, { cwd: repo, deadline_s: BR_TIMEOUT_S, max_output_bytes: MAX_TRACKER_OUTPUT_BYTES, ...(childEnv ? { env: childEnv } : {}) });
	} catch (error) {
		return { kind: "invalid", reason: error instanceof Error ? error.message : String(error) };
	}
	if (result.timed_out || result.killed || result.truncated)
		return { kind: "invalid", reason: result.timed_out ? "br list timed out" : result.truncated ? "br list output exceeded the bound" : "br list was killed" };
	if (result.rc !== 0)
		return { kind: "invalid", reason: `br list exited ${String(result.rc)}: ${new TextDecoder().decode(result.stderr).trim().slice(0, 300)}` };
	let parsed: unknown;
	try { parsed = JSON.parse(new TextDecoder().decode(result.stdout)); } catch { return { kind: "invalid", reason: "br list returned invalid JSON" }; }
	const rows = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.issues) ? parsed.issues : null;
	if (!rows) return { kind: "invalid", reason: "br list JSON has no issues array" };
	for (const row of rows) {
		if (!isRecord(row) || typeof row.id !== "string" || typeof row.status !== "string")
			return { kind: "invalid", reason: "br list returned a malformed issue row" };
	}
	return { kind: "ok", rows: rows as Record<string, unknown>[] };
}

type RowCounts = { open: number; closed: number; deferred: number; total: number; legacyRows: number };

function countRows(rows: readonly Record<string, unknown>[], missions: readonly string[], scopeLabels: readonly string[]): RowCounts {
	const scope = new Set<string>([...missions.map((mission) => `mission:${mission}`), ...scopeLabels]);
	let open = 0, closed = 0, deferred = 0, legacyRows = 0, total = 0;
	for (const row of rows) {
		const labels = Array.isArray(row.labels) ? row.labels : [];
		if (!labels.some((label) => typeof label === "string" && scope.has(label))) continue;
		total += 1;
		const status = typeof row.status === "string" ? row.status.toLowerCase() : "";
		if (status === "closed" || status === "tombstone") closed += 1;
		else if (status === "deferred") deferred += 1;
		else open += 1;
		const acceptance = typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "";
		if (parseBoxes(acceptance).length === 0) legacyRows += 1;
	}
	return { open, closed, deferred, total, legacyRows };
}

function parsePlanTable(text: string): { ok: true; plan: Record<string, unknown>; land: Record<string, unknown> | null } | { ok: false; reason: string } {
	let parsed: unknown;
	try { parsed = Bun.TOML.parse(text); } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
	if (!isRecord(parsed)) return { ok: false, reason: "plan.toml must be a TOML table" };
	const plan = isRecord(parsed.plan) ? parsed.plan : null;
	if (!plan) return { ok: false, reason: "plan.toml has no [plan] table" };
	let land: Record<string, unknown> | null = null;
	if (parsed.land !== undefined) {
		if (!isRecord(parsed.land)) return { ok: false, reason: "[land] must be a table" };
		land = parsed.land;
	}
	return { ok: true, plan, land };
}

type ExistingReceipt = { kind: "missing" } | { kind: "invalid"; reason: string } | { kind: "ok"; receipt: Record<string, unknown> };

function readExistingReceipt(path: string, root: string): ExistingReceipt {
	const artifact = readArtifact(path, root, MAX_RECEIPT_BYTES);
	if (artifact.kind === "missing") return { kind: "missing" };
	if (artifact.kind === "invalid") return { kind: "invalid", reason: artifact.reason };
	let parsed: unknown;
	try { parsed = strictJson(artifact.bytes, { path: artifact.path }); }
	catch (error) { return { kind: "invalid", reason: error instanceof Error ? error.message : String(error) }; }
	if (!isRecord(parsed) || parsed.schema !== 1) return { kind: "invalid", reason: "adoption receipt must be schema 1" };
	if (parsed.schema_id !== undefined && parsed.schema_id !== ADOPTION_SCHEMA) return { kind: "invalid", reason: `adoption receipt schema_id must be ${ADOPTION_SCHEMA}` };
	return { kind: "ok", receipt: parsed };
}

function receiptArraysMatch(value: unknown, expected: readonly string[]): boolean {
	if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return false;
	const actual = ordered(value.map((item) => item.trim()));
	return JSON.stringify(actual) === JSON.stringify(ordered(expected));
}

function compareReceipt(receipt: Record<string, unknown>, desired: AdoptionReceipt): { ok: true } | { ok: false; code: string; message: string } | { ok: false; invalid: string } {
	if (typeof receipt.plan_sha256 !== "string" || receipt.plan_sha256.length === 0) return { ok: false, invalid: "receipt has no plan_sha256" };
	if (typeof receipt.plan_name !== "string" || typeof receipt.plan_path !== "string") return { ok: false, invalid: "receipt has no plan name/path" };
	if (!Array.isArray(receipt.missions) || !Array.isArray(receipt.scope_labels)) return { ok: false, invalid: "receipt has no missions/scope_labels" };
	const land = isRecord(receipt.land) ? receipt.land : null;
	if (!land || typeof land.ci_mode !== "string" || typeof land.land_route !== "string") return { ok: false, invalid: "receipt has no land route" };
	if (receipt.plan_sha256 !== desired.plan_sha256)
		return { ok: false, code: "ADOPTION_PLAN_CHANGED", message: `the plan sha256 changed since the adoption receipt (${receipt.plan_sha256.slice(0, 12)} -> ${desired.plan_sha256.slice(0, 12)})` };
	const sameScope = receipt.plan_name === desired.plan_name
		&& (receipt.mission === undefined || receipt.mission === desired.mission)
		&& receipt.plan_path === desired.plan_path
		&& receiptArraysMatch(receipt.missions, desired.missions)
		&& receiptArraysMatch(receipt.scope_labels, desired.scope_labels);
	if (!sameScope) return { ok: false, code: "ADOPTION_SCOPE_CHANGED", message: "the adoption scope (plan, missions or scope labels) changed since the receipt" };
	if (land.ci_mode !== desired.land.ci_mode)
		return { ok: false, code: "ADOPTION_TARGET_POLICY_CHANGED", message: `the target policy changed (${land.ci_mode} -> ${desired.land.ci_mode})` };
	if (land.land_route !== desired.land.land_route
		|| (land.decision_path ?? null) !== desired.land.decision_path
		|| (land.decision_id ?? null) !== desired.land.decision_id)
		return { ok: false, code: "ADOPTION_LAND_ROUTE_CHANGED", message: "the land route or its decision changed since the receipt" };
	return { ok: true };
}

function decisionParentSafe(repo: string, decisionAbs: string): { ok: true } | { ok: false; reason: string } {
	const repoReal = realpathSync(repo);
	let ancestor = dirname(decisionAbs);
	while (true) {
		let stat;
		try { stat = statSync(ancestor); } catch { stat = null; }
		if (stat) {
			if (!stat.isDirectory()) return { ok: false, reason: `${ancestor} is not a directory` };
			const real = realpathSync(ancestor);
			if (real !== repoReal && !real.startsWith(repoReal + sep)) return { ok: false, reason: "the decision path escapes the repository" };
			return { ok: true };
		}
		const parent = dirname(ancestor);
		if (parent === ancestor) return { ok: false, reason: "the decision path has no existing ancestor directory" };
		ancestor = parent;
	}
}

export function runPlanningAdopt(options: PlanningAdoptOptions): PresentationResult {
	const repoFlag = options.repo.trim();
	const actor = options.actor.trim();
	if (!repoFlag) return refusal("INVALID_FLAG", "--repo requires a non-empty repository path", "Use omp-kit planning adopt --repo PATH --actor SEAT --json.");
	if (!actor) return refusal("INVALID_FLAG", "--actor requires a non-empty seat", "Use omp-kit planning adopt --repo PATH --actor SEAT --json.");
	const repo = resolve(options.cwd ?? process.cwd(), repoFlag);
	let repoReal: string;
	try {
		repoReal = realpathSync(repo);
		if (!statSync(repoReal).isDirectory()) throw new Error("not a directory");
	} catch (error) {
		return refusal("ADOPTION_REPO_UNREADABLE", `Cannot read the repository at ${repo}: ${error instanceof Error ? error.message : String(error)}`, "Pass --repo with an existing readable repository root.");
	}
	const writeConfig = options.writeConfig === true;
	const configPath = resolve(repoReal, PLAN_CONFIG_REL);
	const configRead = readArtifact(configPath, repoReal, MAX_CONFIG_BYTES);
	if (configRead.kind === "missing") return refusal("ADOPTION_CONFIG_MISSING", `Missing ${PLAN_CONFIG_REL} in ${repoReal}`, "Add .omp/plan.toml with [plan] name and path.");
	if (configRead.kind === "invalid") return refusal("ADOPTION_CONFIG_INVALID", `Cannot read ${PLAN_CONFIG_REL}: ${configRead.reason}`, "Fix .omp/plan.toml so it is a readable TOML file.");
	const parsedConfig = parsePlanTable(configRead.text);
	if (!parsedConfig.ok) return refusal("ADOPTION_CONFIG_INVALID", `Invalid ${PLAN_CONFIG_REL}: ${parsedConfig.reason}`, "Fix .omp/plan.toml so [plan] name and path are present.");
	const planTable = parsedConfig.plan;
	const landTable = parsedConfig.land;
	const planNameRaw = planTable.name;
	const planPathRaw = planTable.path;
	if (typeof planNameRaw !== "string" || !isSlug(planNameRaw.trim()))
		return refusal("ADOPTION_CONFIG_INVALID", "[plan] name must be a mission slug", "Set [plan] name to a lowercase mission slug.");
	if (typeof planPathRaw !== "string" || !planPathRaw.trim())
		return refusal("ADOPTION_CONFIG_INVALID", "[plan] path must be a repo-relative plan file", "Set [plan] path to the plan document inside the repository.");
	const planName = planNameRaw.trim();
	const planPath = repoRelative(repoReal, planPathRaw);
	if (!planPath) return refusal("ADOPTION_CONFIG_INVALID", `[plan] path escapes the repository: ${planPathRaw}`, "Set [plan] path to a file inside the repository.");

	const flagMissions = parseListFlag(options.missions, "--missions");
	if (!flagMissions.ok) return refusal("INVALID_FLAG", flagMissions.message, "Pass --missions with a comma-separated list of mission slugs.");
	const flagLabels = parseListFlag(options.scopeLabels, "--scope-labels");
	if (!flagLabels.ok) return refusal("INVALID_FLAG", flagLabels.message, "Pass --scope-labels with a comma-separated list of labels.");
	if (flagMissions.value) {
		for (const mission of flagMissions.value) if (!isSlug(mission))
			return refusal("INVALID_FLAG", `--missions value ${JSON.stringify(mission)} is not a mission slug`, "Use lowercase mission slugs separated by commas.");
	}

	let existingMissions: string[] | undefined;
	if (Object.hasOwn(planTable, "missions")) {
		const parsed = stringArray(planTable.missions);
		if (!parsed || parsed.length === 0 || parsed.some((mission) => !isSlug(mission)))
			return refusal("ADOPTION_CONFIG_INVALID", "[plan] missions must be a non-empty array of mission slugs", "Fix [plan] missions in .omp/plan.toml.");
		existingMissions = parsed;
	}
	let existingScopeLabels: string[] | undefined;
	if (Object.hasOwn(planTable, "scope_labels")) {
		const parsed = stringArray(planTable.scope_labels);
		if (!parsed) return refusal("ADOPTION_CONFIG_INVALID", "[plan] scope_labels must be an array of non-empty labels", "Fix [plan] scope_labels in .omp/plan.toml.");
		existingScopeLabels = parsed;
	}
	const planMissingKeys: [string, string][] = [];
	let missions = existingMissions;
	if (missions === undefined) {
		if (!writeConfig) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[plan] missions is missing and --write-config was not passed", "Pass --write-config --missions LIST to write only the missing [plan] missions key.");
		if (!flagMissions.value || flagMissions.value.length === 0)
			return refusal("ADOPTION_CONFIG_INCOMPLETE", "[plan] missions is missing and --missions supplies nothing", "Pass --write-config --missions LIST.");
		missions = flagMissions.value;
		planMissingKeys.push(["missions", `[${missions.map((value) => JSON.stringify(value)).join(", ")}]`]);
	} else if (flagMissions.value && JSON.stringify(flagMissions.value) !== JSON.stringify(missions)) {
		return refusal("ADOPTION_CONFIG_CONFLICT", `--missions conflicts with the existing [plan] missions (${missions.join(",")})`, "Omit --missions or match the existing [plan] missions.");
	}
	let scopeLabels = existingScopeLabels;
	if (scopeLabels === undefined) {
		if (!writeConfig) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[plan] scope_labels is missing and --write-config was not passed", "Pass --write-config --scope-labels LIST to write only the missing [plan] scope_labels key.");
		if (!flagLabels.value || flagLabels.value.length === 0)
			return refusal("ADOPTION_CONFIG_INCOMPLETE", "[plan] scope_labels is missing and --scope-labels supplies nothing", "Pass --write-config --scope-labels LIST.");
		scopeLabels = flagLabels.value;
		planMissingKeys.push(["scope_labels", `[${scopeLabels.map((value) => JSON.stringify(value)).join(", ")}]`]);
	} else if (flagLabels.value && JSON.stringify(flagLabels.value) !== JSON.stringify(scopeLabels)) {
		return refusal("ADOPTION_CONFIG_CONFLICT", `--scope-labels conflicts with the existing [plan] scope_labels (${scopeLabels.join(",")})`, "Omit --scope-labels or match the existing [plan] scope_labels.");
	}

	const hasCiMode = landTable !== null && Object.hasOwn(landTable, "ci_mode");
	const hasLandRoute = landTable !== null && Object.hasOwn(landTable, "land_route");
	const hasDecisionPath = landTable !== null && Object.hasOwn(landTable, "decision_path");
	let ciMode = hasCiMode ? landTable!.ci_mode : undefined;
	if (hasCiMode && (typeof ciMode !== "string" || (ciMode !== "github" && ciMode !== "none")))
		return refusal("ADOPTION_LAND_ROUTE_INVALID", `[land] ci_mode must be github or none, got ${JSON.stringify(ciMode)}`, "Set [land] ci_mode and land_route to github/pr-ci or none/exact-parent-no-ci.");
	let landRoute = hasLandRoute ? landTable!.land_route : undefined;
	if (hasLandRoute && (typeof landRoute !== "string" || (landRoute !== "pr-ci" && landRoute !== "exact-parent-no-ci")))
		return refusal("ADOPTION_LAND_ROUTE_INVALID", `[land] land_route must be pr-ci or exact-parent-no-ci, got ${JSON.stringify(landRoute)}`, "Set [land] ci_mode and land_route to github/pr-ci or none/exact-parent-no-ci.");
	const landMissingKeys: [string, string][] = [];
	const flagCiMode = options.ciMode?.trim();
	if (flagCiMode !== undefined && flagCiMode !== "github" && flagCiMode !== "none")
		return refusal("ADOPTION_LAND_ROUTE_INVALID", `--ci-mode must be github or none, got ${JSON.stringify(options.ciMode)}`, "Use --ci-mode github --land-route pr-ci or --ci-mode none --land-route exact-parent-no-ci.");
	const flagLandRoute = options.landRoute?.trim();
	if (flagLandRoute !== undefined && flagLandRoute !== "pr-ci" && flagLandRoute !== "exact-parent-no-ci")
		return refusal("ADOPTION_LAND_ROUTE_INVALID", `--land-route must be pr-ci or exact-parent-no-ci, got ${JSON.stringify(options.landRoute)}`, "Use --ci-mode github --land-route pr-ci or --ci-mode none --land-route exact-parent-no-ci.");
	if (ciMode === undefined) {
		if (!writeConfig) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[land] ci_mode is missing and --write-config was not passed", "Pass --write-config --ci-mode MODE to write only the missing [land] key.");
		if (!flagCiMode) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[land] ci_mode is missing and --ci-mode supplies nothing", "Pass --write-config --ci-mode github|none.");
		ciMode = flagCiMode;
		landMissingKeys.push(["ci_mode", JSON.stringify(ciMode)]);
	} else if (flagCiMode !== undefined && flagCiMode !== ciMode) {
		return refusal("ADOPTION_CONFIG_CONFLICT", `--ci-mode conflicts with the existing [land] ci_mode (${ciMode})`, "Omit --ci-mode or match the existing [land] ci_mode.");
	}
	if (landRoute === undefined) {
		if (!writeConfig) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[land] land_route is missing and --write-config was not passed", "Pass --write-config --land-route ROUTE to write only the missing [land] key.");
		if (!flagLandRoute) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[land] land_route is missing and --land-route supplies nothing", "Pass --write-config --land-route pr-ci|exact-parent-no-ci.");
		landRoute = flagLandRoute;
		landMissingKeys.push(["land_route", JSON.stringify(landRoute)]);
	} else if (flagLandRoute !== undefined && flagLandRoute !== landRoute) {
		return refusal("ADOPTION_CONFIG_CONFLICT", `--land-route conflicts with the existing [land] land_route (${landRoute})`, "Omit --land-route or match the existing [land] land_route.");
	}
	if (!((ciMode === "github" && landRoute === "pr-ci") || (ciMode === "none" && landRoute === "exact-parent-no-ci")))
		return refusal("ADOPTION_LAND_ROUTE_INVALID", `Invalid land route: ci_mode ${ciMode} cannot pair with land_route ${landRoute}`, "Use --ci-mode github --land-route pr-ci or --ci-mode none --land-route exact-parent-no-ci.");

	let decisionPath: string | null = null;
	let decisionId: string | null = null;
	let decisionWrite: { path: string; id: string } | null = null;
	const flagDecisionId = options.decisionId?.trim();
	if (flagDecisionId !== undefined && !DECISION_ID.test(flagDecisionId))
		return refusal("ADOPTION_LAND_ROUTE_INVALID", `--decision-id must be J-YYYY-MM-DD-NN, got ${JSON.stringify(options.decisionId)}`, "Pass --decision-id J-YYYY-MM-DD-NN.");
	if (ciMode === "none" && landRoute === "exact-parent-no-ci") {
		if (hasDecisionPath) {
			if (typeof landTable!.decision_path !== "string" || !landTable!.decision_path.trim())
				return refusal("ADOPTION_LAND_ROUTE_INVALID", "[land] decision_path must be a repo-relative file", "Set [land] decision_path to a repo-local decision file.");
			decisionPath = repoRelative(repoReal, landTable!.decision_path);
			if (!decisionPath) return refusal("ADOPTION_LAND_ROUTE_INVALID", `[land] decision_path escapes the repository: ${String(landTable!.decision_path)}`, "Set [land] decision_path to a repo-local file.");
		}
		const flagDecisionPath = options.decisionPath === undefined ? undefined : flagRepoRelative(repoReal, options.decisionPath.trim());
		if (options.decisionPath !== undefined && !flagDecisionPath)
			return refusal("ADOPTION_LAND_ROUTE_INVALID", `--decision-path must be a repo-relative file, got ${JSON.stringify(options.decisionPath)}`, "Pass --decision-path with a repo-relative decision file.");
		if (decisionPath === null) {
			if (!writeConfig) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[land] decision_path is missing and --write-config was not passed", "Pass --write-config --decision-path FILE.");
			if (!flagDecisionPath) return refusal("ADOPTION_CONFIG_INCOMPLETE", "[land] decision_path is missing and --decision-path supplies nothing", "Pass --write-config --decision-path FILE.");
			decisionPath = flagDecisionPath;
			landMissingKeys.push(["decision_path", JSON.stringify(decisionPath)]);
		} else if (flagDecisionPath && flagDecisionPath !== decisionPath) {
			return refusal("ADOPTION_CONFIG_CONFLICT", `--decision-path conflicts with the existing [land] decision_path (${decisionPath})`, "Omit --decision-path or match the existing [land] decision_path.");
		}
		const decisionAbs = resolve(repoReal, decisionPath);
		const decisionRead = readArtifact(decisionAbs, repoReal, MAX_DECISION_BYTES);
		if (decisionRead.kind === "ok") {
			const parsed = decisionIds(decisionRead.text);
			if (!parsed.ok) return refusal("ADOPTION_LAND_ROUTE_INVALID", `Invalid decision file ${decisionPath}: ${parsed.reason}`, "Write exactly one decision_id: J-YYYY-MM-DD-NN in the decision file.");
			decisionId = parsed.id;
			if (flagDecisionId !== undefined && flagDecisionId !== decisionId)
				return refusal("ADOPTION_LAND_ROUTE_INVALID", `--decision-id ${flagDecisionId} conflicts with the decision file's ${decisionId}`, "Omit --decision-id or match the decision file.");
		} else if (decisionRead.kind === "invalid") {
			return refusal("ADOPTION_LAND_ROUTE_INVALID", `Invalid decision file ${decisionPath}: ${decisionRead.reason}`, "Keep the repo-local decision file readable and inside the repository.");
		} else {
			if (!writeConfig) return refusal("ADOPTION_LAND_ROUTE_INVALID", `Missing decision file ${decisionPath} for the exact-parent-no-ci land route`, "Pass --write-config --decision-id J-YYYY-MM-DD-NN to write the missing decision file.");
			if (!flagDecisionId) return refusal("ADOPTION_LAND_ROUTE_INVALID", `Missing decision file ${decisionPath} and --decision-id supplies nothing`, "Pass --write-config --decision-id J-YYYY-MM-DD-NN.");
			const parentCheck = decisionParentSafe(repoReal, decisionAbs);
			if (!parentCheck.ok) return refusal("ADOPTION_LAND_ROUTE_INVALID", parentCheck.reason, "Use a decision path inside a real directory in the repository.");
			decisionId = flagDecisionId;
			decisionWrite = { path: decisionAbs, id: decisionId };
		}
	} else if (options.decisionPath !== undefined || options.decisionId !== undefined) {
		const flagDecisionPath = options.decisionPath === undefined ? undefined : flagRepoRelative(repoReal, options.decisionPath.trim());
		if (options.decisionPath !== undefined && !flagDecisionPath)
			return refusal("ADOPTION_LAND_ROUTE_INVALID", `--decision-path must be a repo-relative file, got ${JSON.stringify(options.decisionPath)}`, "Omit --decision-path for github/pr-ci.");
	}

	const planAbs = resolve(repoReal, planPath);
	const planRead = readArtifact(planAbs, repoReal, MAX_PLAN_BYTES);
	if (planRead.kind === "missing") return refusal("ADOPTION_PLAN_MISSING", `Missing plan file ${planPath}`, "Restore the plan named by [plan] path before adopting.");
	if (planRead.kind === "invalid") return refusal("ADOPTION_PLAN_UNREADABLE", `Cannot read plan file ${planPath}: ${planRead.reason}`, "Keep the plan file readable and inside the repository.");
	const planSha = planRead.sha256;
	const desiredLand: AdoptionLand = { ci_mode: ciMode, land_route: landRoute, decision_path: decisionPath, decision_id: decisionId };
	const receiptPath = resolve(repoReal, ADOPTION_REL);

	const existing = readExistingReceipt(receiptPath, repoReal);
	if (existing.kind === "invalid") return refusal("ADOPTION_RECEIPT_INVALID", `Existing adoption receipt is invalid: ${existing.reason}`, "Inspect .omp/adoption.json; remove only a receipt you know is stale.");
	if (existing.kind === "ok") {
		const comparison = compareReceipt(existing.receipt, {
			schema: 1, schema_id: ADOPTION_SCHEMA, actor, plan_name: planName, mission: planName, plan_path: planPath, plan_sha256: planSha,
			missions: ordered(missions!), scope_labels: ordered(scopeLabels!), open: 0, closed: 0, deferred: 0, total: 0, legacy_acceptance: false, legacy_rows: 0,
			land: desiredLand,
		});
		if ("invalid" in comparison) return refusal("ADOPTION_RECEIPT_INVALID", `Existing adoption receipt is invalid: ${comparison.invalid}`, "Inspect .omp/adoption.json; remove only a receipt you know is stale.");
		if (!comparison.ok) return refusal(comparison.code, comparison.message, "The adopted receipt no longer matches the plan/config; do not rewrite the plan or tracker to force adoption.");
	}

	const needConfigWrite = planMissingKeys.length > 0 || landMissingKeys.length > 0;
	if (needConfigWrite && !writeConfig)
		return refusal("ADOPTION_CONFIG_INCOMPLETE", ".omp/plan.toml is missing adoption keys and --write-config was not passed", "Pass --write-config with the missing values.");
	if (existing.kind === "ok") {
		if (needConfigWrite || decisionWrite !== null) {
			try {
				if (needConfigWrite) {
					let nextText = configRead.text;
					nextText = withTomlKeys(nextText, "plan", planMissingKeys);
					nextText = withTomlKeys(nextText, "land", landMissingKeys);
					atomicReplaceBytes(configPath, new TextEncoder().encode(nextText), { mode: configRead.mode, durability: "full" });
				}
				if (decisionWrite !== null) {
					mkdirSync(dirname(decisionWrite.path), { recursive: true, mode: 0o755 });
					if (!decisionParentSafe(repoReal, decisionWrite.path).ok)
						return refusal("ADOPTION_LAND_ROUTE_INVALID", "the decision path escapes the repository", "Use a decision path inside the repository.");
					atomicReplaceBytes(decisionWrite.path, new TextEncoder().encode(`decision_id: ${decisionWrite.id}\n`), { mode: 0o600, durability: "full" });
				}
			} catch (error) {
				return refusal("ADOPTION_WRITE_FAILED", `Cannot write the adoption config: ${error instanceof Error ? error.message : String(error)}`, "Check the repository write permissions and retry.", { config_written: false, decision_written: false });
			}
		}
		const text = `adoption UNCHANGED: ${planName} plan ${planSha.slice(0, 12)} land ${desiredLand.ci_mode}/${desiredLand.land_route}`;
		return { code: 0, data: { kind: "planning-adopt", overall: "UNCHANGED", repo: repoReal, actor, receipt_path: ADOPTION_REL, schema_id: ADOPTION_SCHEMA,
			plan_sha256: planSha, missions: ordered(missions!), scope_labels: ordered(scopeLabels!), config_written: needConfigWrite, decision_written: decisionWrite !== null,
			text }, verification: "PERFORMED" };
	}

	const scopeLabelList = ordered(scopeLabels!);
	const labelFilter = ordered([...missions!.map((mission) => `mission:${mission}`), ...scopeLabelList]);
	const tracker = readTrackerRows(repoReal, labelFilter, options.env);
	if (tracker.kind === "invalid")
		return refusal("ADOPTION_TRACKER_UNREADABLE", `Cannot read the live tracker rows: ${tracker.reason}`, "Check the native tracker and br, then rerun; no tracker rows were modified.");
	const counts = countRows(tracker.rows, missions!, scopeLabelList);
	const receipt: AdoptionReceipt = {
		schema: 1,
		schema_id: ADOPTION_SCHEMA,
		actor,
		plan_name: planName,
		mission: planName,
		plan_path: planPath,
		plan_sha256: planSha,
		missions: ordered(missions!),
		scope_labels: scopeLabelList,
		open: counts.open,
		closed: counts.closed,
		deferred: counts.deferred,
		total: counts.total,
		legacy_acceptance: counts.legacyRows > 0,
		legacy_rows: counts.legacyRows,
		land: desiredLand,
	};
	try {
		if (needConfigWrite) {
			let nextText = configRead.text;
			nextText = withTomlKeys(nextText, "plan", planMissingKeys);
			nextText = withTomlKeys(nextText, "land", landMissingKeys);
			atomicReplaceBytes(configPath, new TextEncoder().encode(nextText), { mode: configRead.mode, durability: "full" });
		}
		if (decisionWrite !== null) {
			mkdirSync(dirname(decisionWrite.path), { recursive: true, mode: 0o755 });
			if (!decisionParentSafe(repoReal, decisionWrite.path).ok)
				return refusal("ADOPTION_LAND_ROUTE_INVALID", "the decision path escapes the repository", "Use a decision path inside the repository.");
			atomicReplaceBytes(decisionWrite.path, new TextEncoder().encode(`decision_id: ${decisionWrite.id}\n`), { mode: 0o600, durability: "full" });
		}
		const bytes = new TextEncoder().encode(JSON.stringify(receipt, null, 2) + "\n");
		atomicReplaceBytes(receiptPath, bytes, { mode: 0o600, durability: "full" });
	} catch (error) {
		return refusal("ADOPTION_WRITE_FAILED", `Cannot write the adoption receipt: ${error instanceof Error ? error.message : String(error)}`, "Check the repository write permissions and retry.", { plan_sha256: planSha, config_written: needConfigWrite, decision_written: decisionWrite !== null });
	}
	const text = `adoption ADOPTED: ${planName} plan ${planSha.slice(0, 12)} rows open=${counts.open} closed=${counts.closed} deferred=${counts.deferred} legacy=${counts.legacyRows} land ${desiredLand.ci_mode}/${desiredLand.land_route}`;
	return { code: 0, data: { kind: "planning-adopt", overall: "ADOPTED", repo: repoReal, actor, receipt_path: ADOPTION_REL, schema_id: ADOPTION_SCHEMA,
		plan_sha256: planSha, missions: receipt.missions, scope_labels: receipt.scope_labels, open: counts.open, closed: counts.closed, deferred: counts.deferred,
		total: counts.total, legacy_acceptance: receipt.legacy_acceptance, legacy_rows: counts.legacyRows, config_written: needConfigWrite,
		decision_written: decisionWrite !== null, text }, verification: "PERFORMED" };
}

export function runPlanningAdoptCommand(request: { flags: ReadonlyMap<string, string | true> }): PresentationResult {
	const flagText = (name: string): { ok: true; value?: string } | { ok: false; result: PresentationResult } => {
		const value = request.flags.get(name);
		if (value === undefined) return { ok: true };
		if (typeof value !== "string" || !value.trim())
			return { ok: false, result: refusal("INVALID_FLAG", `${name} requires a non-empty value`, `Use omp-kit planning adopt --repo PATH --actor SEAT --json.`) };
		return { ok: true, value };
	};
	const repo = flagText("--repo");
	if (!repo.ok) return repo.result;
	if (!repo.value) return refusal("INVALID_FLAG", "--repo is required", "Use omp-kit planning adopt --repo PATH --actor SEAT --json.");
	const actor = flagText("--actor");
	if (!actor.ok) return actor.result;
	if (!actor.value) return refusal("INVALID_FLAG", "--actor is required", "Use omp-kit planning adopt --repo PATH --actor SEAT --json.");
	const missions = flagText("--missions"); if (!missions.ok) return missions.result;
	const scopeLabels = flagText("--scope-labels"); if (!scopeLabels.ok) return scopeLabels.result;
	const ciMode = flagText("--ci-mode"); if (!ciMode.ok) return ciMode.result;
	const landRoute = flagText("--land-route"); if (!landRoute.ok) return landRoute.result;
	const decisionPath = flagText("--decision-path"); if (!decisionPath.ok) return decisionPath.result;
	const decisionId = flagText("--decision-id"); if (!decisionId.ok) return decisionId.result;
	return runPlanningAdopt({
		repo: repo.value, actor: actor.value, writeConfig: request.flags.has("--write-config"),
		...(missions.value !== undefined ? { missions: missions.value } : {}),
		...(scopeLabels.value !== undefined ? { scopeLabels: scopeLabels.value } : {}),
		...(ciMode.value !== undefined ? { ciMode: ciMode.value } : {}),
		...(landRoute.value !== undefined ? { landRoute: landRoute.value } : {}),
		...(decisionPath.value !== undefined ? { decisionPath: decisionPath.value } : {}),
		...(decisionId.value !== undefined ? { decisionId: decisionId.value } : {}),
	});
}

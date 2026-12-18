/**
 * role-output-schema: OUTPUTSCHEMA1a (ompkit-5197gm.1) role-spawn output schemas.
 *
 * Every pipeline role spawn (builder, reviewer, verifier, second reviewer)
 * carries the native headless output-schema contract: `--output-schema
 * <file> --output-schema-mode strict`. Strict is the default: a role whose
 * yield violates the schema ends with exit code 4 and no schema-valid
 * result, and the driver parks that station on PARKED:role-schema-refusal
 * (ROLE_SCHEMA_REFUSAL) instead of hand-parsing the yield into an unusable
 * result file (ROLE_FAILED).
 *
 * The schema file is written beside the spawn's prompt and overlay in the
 * driver's owned temp dir and passed by path, so no new tracked schema
 * document is needed. The driver still judges the result file itself after
 * the spawn (defense in depth): the native gate rejects malformed yields at
 * the source, the driver's checks keep judging what it reads.
 *
 * Operator floor: the spawn flags require an omp that lists
 * `--output-schema` in its headless help. An older omp refuses the unknown
 * flags at spawn time (a visible ROLE_FAILED), never a silent pass.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PacketRole } from "./bead-packet.ts";
import { isRecord } from "./type-guards.ts";

/** Native strict-mode exit: the role's yield violated the output schema. */
export const ROLE_SCHEMA_EXIT_CODE = 4;

/** The native mode every role spawn uses. Only strict is ever wired. */
export const ROLE_SCHEMA_MODE = "strict" as const;

/** PipelineRefusal code for a role that exited 4 with no schema-valid result. */
export const ROLE_SCHEMA_REFUSAL_CODE = "ROLE_SCHEMA_REFUSAL";

/** Terminal state a schema refusal parks on: a park, never a block. */
export const ROLE_SCHEMA_PARK_STATE = "PARKED:role-schema-refusal";

export interface RoleSpawnSpec {
	ompBin: string;
	promptFile: string;
	overlayFile: string;
	cwd: string;
	model: string;
	label: string;
	timeoutS: number;
	maxCost?: string;
	/** Path to the role's result JSON schema file; when absent no schema flags are wired. */
	schemaFile?: string;
}

/** The schema flags for one spawn, in argv order. */
export function roleSchemaArgv(schemaFile: string): string[] {
	return ["--output-schema", schemaFile, "--output-schema-mode", ROLE_SCHEMA_MODE];
}

export function buildRoleSpawnArgv(spec: RoleSpawnSpec): string[] {
	const argv = [spec.ompBin, "-p", "--mode", "json", "--no-title", "--yolo", "--max-time", String(spec.timeoutS),
		"--cwd", spec.cwd, "--config", spec.overlayFile, "--model", spec.model, "--agent-name", spec.label];
	if (spec.maxCost !== undefined && spec.maxCost !== "") argv.push("--max-cost", spec.maxCost);
	if (spec.schemaFile !== undefined && spec.schemaFile !== "") argv.push(...roleSchemaArgv(spec.schemaFile));
	argv.push(`@${spec.promptFile}`);
	return argv;
}

/** The verdicts a role's result file may carry. */
export function roleResultVerdicts(role: PacketRole): readonly string[] {
	if (role === "builder") return ["DONE"];
	if (role === "reviewer") return ["APPROVE", "REWORK"];
	return ["PASS", "FAIL"];
}

/** JSON Schema (draft 2020-12) for one role's result file. */
export function roleResultJsonSchema(role: PacketRole): Record<string, unknown> {
	const sha = { type: "string", pattern: "^[0-9a-fA-F]{7,64}$" };
	return {
		$schema: "https://json-schema.org/draft/2020-12/schema",
		title: `pipeline-${role}-result`,
		type: "object",
		required: ["v", "bead", "role", "agent", "model", "attempt", "parentSha", "verdict"],
		properties: {
			v: { const: 1 },
			bead: { type: "string", minLength: 1 },
			role: { const: role },
			agent: { type: "string", minLength: 1 },
			model: { type: "string", minLength: 1 },
			attempt: { type: "integer", minimum: 0 },
			parentSha: sha,
			verdict: { enum: roleResultVerdicts(role) },
			candidateSha: sha,
			landedSha: sha,
			diffSha256: { type: "string", minLength: 1 },
			commands: { type: "array" },
			control: { type: "object" },
			planted: { type: "object" },
			usage: { type: "object" },
			findings: { type: "array" },
		},
		additionalProperties: true,
	};
}

/** Schema file name for a role inside a spawn dir. */
export function roleSchemaFileName(role: PacketRole): string {
	return `role-${role}.result.schema.json`;
}

/** Write the role's schema beside its prompt/overlay; returns the schema path for argv. */
export function writeRoleSchemaFile(dir: string, role: PacketRole): string {
	mkdirSync(dir, { recursive: true });
	const path = join(dir, roleSchemaFileName(role));
	writeFileSync(path, `${JSON.stringify(roleResultJsonSchema(role), null, 1)}\n`, "utf8");
	return path;
}

/**
 * True when a role run ended without a schema-valid result because the
 * native gate refused its yield: exit code 4 and no valid result file.
 * Any other exit (or a valid result despite the exit) keeps the old path.
 */
export function isRoleSchemaRefusal(exitCode: number, hasSchemaValidResult: boolean): boolean {
	return exitCode === ROLE_SCHEMA_EXIT_CODE && !hasSchemaValidResult;
}

/** The refusal detail for a schema-refused role run. */
export function roleSchemaRefusalMessage(role: PacketRole, label: string, model: string, resultFile: string, boardChannel: string | null): string {
	const channel = boardChannel === null || boardChannel.trim() === "" ? "; pass --board-channel CHANNEL or PIPELINE_BOARD_CHANNEL so the pod hears of the park" : "";
	return `role ${role} (${label} on ${model}) exited ${ROLE_SCHEMA_EXIT_CODE} (schema refusal): its yield violated the output schema and it wrote no schema-valid result file at ${resultFile}; parking with custody released and partials kept${channel}`;
}

/**
 * Minimal validator for a role result value against roleResultJsonSchema:
 * required fields, the role const, the verdict enum, and the role's SHA
 * fields. Returns error strings, empty when valid. (No validator
 * dependency is vendored; this checks the contract the tests pin.)
 */
export function validateRoleResult(role: PacketRole, value: unknown): string[] {
	if (!isRecord(value)) return ["result is not a JSON object"];
	const errors: string[] = [];
	for (const field of ["v", "bead", "role", "agent", "model", "attempt", "parentSha", "verdict"]) {
		if (value[field] === undefined) errors.push(`missing required field ${field}`);
	}
	if (value["v"] !== undefined && value["v"] !== 1) errors.push("v must be 1");
	if (value["role"] !== undefined && value["role"] !== role) errors.push(`role must be ${JSON.stringify(role)}`);
	const verdicts = roleResultVerdicts(role);
	const verdict = value["verdict"];
	if (verdict !== undefined && (typeof verdict !== "string" || !verdicts.includes(verdict))) {
		errors.push(`verdict must be one of ${verdicts.join("|")}`);
	}
	const hex = /^[0-9a-fA-F]{7,64}$/;
	for (const field of ["parentSha", "candidateSha", "landedSha"]) {
		const entry = value[field];
		if (entry !== undefined && (typeof entry !== "string" || !hex.test(entry))) errors.push(`${field} must be a hex SHA`);
	}
	if (role === "builder" && value["candidateSha"] === undefined) errors.push("builder result needs candidateSha");
	if (role === "reviewer" && (value["candidateSha"] === undefined || value["diffSha256"] === undefined)) {
		errors.push("reviewer result needs candidateSha and diffSha256");
	}
	if (role === "verifier" && value["landedSha"] === undefined) errors.push("verifier result needs landedSha");
	return errors;
}

/**
 * checkout-reap-receipt: schema-1 receipt types, JSON Schema and its executable validator for
 * OVNFS-REAPER1 (ompkit-4ssfue.3). Moved out of checkout-reap-service.ts so the service stays
 * inside the module-size cap while carrying the automatic own-work gate.
 */
import { REAP_BATCH_SIZE_MAX } from "./release-assets.ts";

export const REAP_RECEIPT_SCHEMA = 1;
export const REAP_RECEIPT_KIND = "checkout-reap-run";
/** The automatic reaper never removes a checkout younger than 72 h (3 days). */
export const REAP_IDLE_DAYS_FLOOR = 3;
export const REAP_IDLE_DAYS_MAX = 90;

const NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const OID_PATTERN = /^[0-9a-f]{40}$/;

export type ReapRefusal = { name: string; reason: string; path?: string; errno?: string };

export type ReapScanScope = {
	scope: "checkouts";
	checkouts: number;
	/** Listed rows the run did not attempt (stopped on batch or deadline/budget); never zero-filled as classified. */
	deferred: number;
	idle_days: number;
	batch_size: number;
	cursor: string | null;
};

/** One checkout with own work not on main: listed for a human verdict, never removed or archived automatically. */
export type ReapOwnWorkRow = {
	name: string;
	path: string;
	source: string;
	age_hours: number;
	lines_not_on_main: number | null;
	diff_paths: number | null;
	ticket: string | null;
	last_author_seat: string | null;
	owner_instance: string | null;
	owner_pid: number | null;
	reason: "own-work-list";
};

export type ReapReceipt = {
	schema_version: 1;
	kind: "checkout-reap-run";
	run_id: string;
	release_id: string;
	instance_id: string;
	started_at: string;
	finished_at: string;
	duration_ms: number;
	scan_scope: ReapScanScope;
	candidates: string[];
	removed: string[];
	kept: ReapRefusal[];
	own_work_list: ReapOwnWorkRow[];
	refusals: ReapRefusal[];
	preserved_oids: string[];
	archives: string[];
	archive_bytes: number;
	measured_bytes: number;
	unmeasured_rows: number;
	cursor: string | null;
	completed: string[];
	pending: string[];
	stopped: "none" | "batch" | "deadline" | "budget";
	exit_code: 0 | 3;
	installed_services: number;
	row_errors: ReapRefusal[];
};

export type ReapState = {
	schema_version: 1;
	run_id: string | null;
	order: string[];
	completed: string[];
	last_completed: string | null;
	updated_at: string;
	receipt: ReapReceipt | null;
};

const OWN_WORK_KEYS = ["name", "path", "source", "age_hours", "lines_not_on_main", "diff_paths",
	"ticket", "last_author_seat", "owner_instance", "owner_pid", "reason"] as const;
const OWN_WORK_REQUIRED = ["name", "path", "source", "age_hours", "reason", "lines_not_on_main", "diff_paths",
	"ticket", "last_author_seat", "owner_instance", "owner_pid"] as const;

/** JSON Schema (draft-07) of one run receipt; `validateReapReceipt` is the executable twin. */
export const REAP_RECEIPT_JSON_SCHEMA = {
	$schema: "http://json-schema.org/draft-07/schema#",
	$id: "https://zeststream.example/omp-kit/checkout-reap-run.schema.json",
	title: "checkout reaper run receipt schema 1",
	type: "object",
	additionalProperties: false,
	required: ["schema_version", "kind", "run_id", "release_id", "instance_id", "started_at", "finished_at", "duration_ms",
		"scan_scope", "candidates", "removed", "kept", "own_work_list", "refusals", "preserved_oids", "archives", "archive_bytes",
		"measured_bytes", "unmeasured_rows", "cursor", "completed", "pending", "stopped", "exit_code", "installed_services", "row_errors"],
	properties: {
		schema_version: { const: 1 },
		kind: { const: REAP_RECEIPT_KIND },
		run_id: { type: "string", minLength: 1 },
		release_id: { type: "string", minLength: 1 },
		instance_id: { type: "string", minLength: 1 },
		started_at: { type: "string", minLength: 1 },
		finished_at: { type: "string", minLength: 1 },
		duration_ms: { type: "integer", minimum: 0 },
		scan_scope: {
			type: "object", additionalProperties: false, required: ["scope", "checkouts", "deferred", "idle_days", "batch_size", "cursor"],
			properties: {
				scope: { const: "checkouts" },
				checkouts: { type: "integer", minimum: 0 },
				deferred: { type: "integer", minimum: 0 },
				idle_days: { type: "integer", minimum: REAP_IDLE_DAYS_FLOOR, maximum: REAP_IDLE_DAYS_MAX },
				batch_size: { type: "integer", minimum: 1, maximum: REAP_BATCH_SIZE_MAX },
				cursor: { type: ["string", "null"], pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" },
			},
		},
		candidates: { type: "array", uniqueItems: true, items: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" } },
		removed: { type: "array", uniqueItems: true, items: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" } },
		kept: { type: "array", items: { $ref: "#/definitions/refusal" } },
		own_work_list: { type: "array", items: { $ref: "#/definitions/ownWork" } },
		refusals: { type: "array", items: { $ref: "#/definitions/refusal" } },
		preserved_oids: { type: "array", uniqueItems: true, items: { type: "string", pattern: "^[0-9a-f]{40}$" } },
		archives: { type: "array", items: { type: "string", minLength: 1 } },
		archive_bytes: { type: "integer", minimum: 0 },
		measured_bytes: { type: "integer", minimum: 0 },
		unmeasured_rows: { type: "integer", minimum: 0 },
		cursor: { type: ["string", "null"], pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" },
		completed: { type: "array", uniqueItems: true, items: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" } },
		pending: { type: "array", uniqueItems: true, items: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,63}$" } },
		stopped: { enum: ["none", "batch", "deadline", "budget"] },
		exit_code: { enum: [0, 3] },
		installed_services: { type: "integer", minimum: 0 },
		row_errors: { type: "array", items: { $ref: "#/definitions/refusal" } },
	},
	definitions: {
		refusal: {
			type: "object", additionalProperties: false, required: ["name", "reason"],
			properties: {
				name: { type: "string", minLength: 1 },
				reason: { type: "string", minLength: 1 },
				path: { type: "string", minLength: 1 },
				errno: { type: "string", minLength: 2, pattern: "^[A-Z][A-Z0-9_]{1,31}$" },
			},
		},
		ownWork: {
			type: "object", additionalProperties: false, required: OWN_WORK_REQUIRED,
			properties: {
				name: { type: "string", minLength: 1 },
				path: { type: "string", minLength: 1 },
				source: { type: "string", minLength: 1 },
				age_hours: { type: "number", minimum: 0 },
				lines_not_on_main: { type: ["integer", "null"], minimum: 0 },
				diff_paths: { type: ["integer", "null"], minimum: 0 },
				ticket: { type: ["string", "null"], minLength: 1 },
				last_author_seat: { type: ["string", "null"], minLength: 1 },
				owner_instance: { type: ["string", "null"], minLength: 1 },
				owner_pid: { type: ["integer", "null"], minimum: 2 },
				reason: { const: "own-work-list" },
			},
		},
	},
} as const;

function isObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const own = Object.keys(value);
	return own.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function isName(value: unknown): value is string {
	return typeof value === "string" && NAME_PATTERN.test(value);
}

function isNameList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(isName) && new Set(value).size === value.length;
}

function isNullableText(value: unknown): value is string | null {
	return value === null || (typeof value === "string" && value.length > 0);
}

function isNullableCount(value: unknown): value is number | null {
	return value === null || (Number.isInteger(value) && (value as number) >= 0);
}

function isOwnWorkRow(value: unknown): value is ReapOwnWorkRow {
	if (!isObject(value) || !exactKeys(value, OWN_WORK_KEYS)) return false;
	return isName(value.name) && typeof value.path === "string" && value.path.length > 0
		&& typeof value.source === "string" && value.source.length > 0
		&& typeof value.age_hours === "number" && Number.isFinite(value.age_hours) && value.age_hours >= 0
		&& isNullableCount(value.lines_not_on_main) && isNullableCount(value.diff_paths)
		&& isNullableText(value.ticket) && isNullableText(value.last_author_seat) && isNullableText(value.owner_instance)
		&& (value.owner_pid === null || (Number.isInteger(value.owner_pid) && (value.owner_pid as number) >= 2))
		&& value.reason === "own-work-list";
}

function isOwnWorkList(value: unknown): value is ReapOwnWorkRow[] {
	if (!Array.isArray(value) || !value.every(isOwnWorkRow)) return false;
	const names = value.map((row) => row.name);
	return new Set(names).size === names.length;
}

function isRefusalList(value: unknown): value is ReapRefusal[] {
	return Array.isArray(value) && value.every((row) => {
		if (!isObject(row)) return false;
		const keys = Object.keys(row);
		if (!keys.every((key) => key === "name" || key === "reason" || key === "path" || key === "errno")) return false;
		if (!keys.includes("name") || !keys.includes("reason")) return false;
		if (typeof row.name !== "string" || row.name.length === 0 || typeof row.reason !== "string" || row.reason.length === 0) return false;
		if (row.path !== undefined && (typeof row.path !== "string" || row.path.length === 0)) return false;
		if (row.errno !== undefined && (typeof row.errno !== "string" || !/^[A-Z][A-Z0-9_]{1,31}$/.test(row.errno))) return false;
		return true;
	});
}

const RECEIPT_KEYS = REAP_RECEIPT_JSON_SCHEMA.required;
const SCOPE_KEYS = ["scope", "checkouts", "deferred", "idle_days", "batch_size", "cursor"] as const;

/** Executable twin of REAP_RECEIPT_JSON_SCHEMA: every field, type and invariant the JSON schema states. */
export function validateReapReceipt(value: unknown): string[] {
	const errors: string[] = [];
	if (!isObject(value)) return ["receipt must be an object"];
	if (!exactKeys(value, RECEIPT_KEYS)) {
		const missing = RECEIPT_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(value, key));
		const extra = Object.keys(value).filter((key) => !(RECEIPT_KEYS as readonly string[]).includes(key));
		if (missing.length) errors.push(`missing fields: ${missing.join(", ")}`);
		if (extra.length) errors.push(`unexpected fields: ${extra.join(", ")}`);
		return errors;
	}
	if (value.schema_version !== REAP_RECEIPT_SCHEMA) errors.push("schema_version must be 1");
	if (value.kind !== REAP_RECEIPT_KIND) errors.push(`kind must be ${REAP_RECEIPT_KIND}`);
	for (const key of ["run_id", "release_id", "instance_id", "started_at", "finished_at"] as const)
		if (typeof value[key] !== "string" || value[key].length === 0) errors.push(`${key} must be a non-empty string`);
	if (!Number.isInteger(value.duration_ms) || (value.duration_ms as number) < 0) errors.push("duration_ms must be a non-negative integer");
	if (!isObject(value.scan_scope) || !exactKeys(value.scan_scope, SCOPE_KEYS)) errors.push("scan_scope must have exactly scope, checkouts, deferred, idle_days, batch_size, cursor");
	else {
		const scope = value.scan_scope;
		if (scope.scope !== "checkouts") errors.push("scan_scope.scope must be checkouts");
		if (!Number.isInteger(scope.checkouts) || (scope.checkouts as number) < 0) errors.push("scan_scope.checkouts must be a non-negative integer");
		if (!Number.isInteger(scope.deferred) || (scope.deferred as number) < 0) errors.push("scan_scope.deferred must be a non-negative integer");
		else if (Number.isInteger(scope.checkouts) && (scope.deferred as number) > (scope.checkouts as number)) errors.push("scan_scope.deferred must not exceed scan_scope.checkouts");
		if (!Number.isInteger(scope.idle_days) || (scope.idle_days as number) < REAP_IDLE_DAYS_FLOOR || (scope.idle_days as number) > REAP_IDLE_DAYS_MAX)
			errors.push(`scan_scope.idle_days must be ${REAP_IDLE_DAYS_FLOOR}..${REAP_IDLE_DAYS_MAX} (72 h floor)`);
		if (!Number.isInteger(scope.batch_size) || (scope.batch_size as number) < 1 || (scope.batch_size as number) > REAP_BATCH_SIZE_MAX) errors.push("scan_scope.batch_size must be 1..1000");
		if (scope.cursor !== null && !isName(scope.cursor)) errors.push("scan_scope.cursor must be a checkout name or null");
	}
	for (const key of ["candidates", "removed", "completed", "pending"] as const)
		if (!isNameList(value[key])) errors.push(`${key} must be a unique array of checkout names`);
	for (const key of ["kept", "refusals", "row_errors"] as const)
		if (!isRefusalList(value[key])) errors.push(`${key} must be an array of {name, reason}`);
	if (!isOwnWorkList(value.own_work_list)) errors.push("own_work_list must be an array of own-work rows");
	if (!Array.isArray(value.preserved_oids) || !value.preserved_oids.every((oid) => typeof oid === "string" && OID_PATTERN.test(oid))
		|| new Set(value.preserved_oids).size !== (value.preserved_oids as unknown[]).length) errors.push("preserved_oids must be unique 40-hex OIDs");
	if (!Array.isArray(value.archives) || !value.archives.every((dir) => typeof dir === "string" && dir.length > 0)) errors.push("archives must be directory paths");
	for (const key of ["archive_bytes", "measured_bytes", "unmeasured_rows", "installed_services"] as const)
		if (!Number.isInteger(value[key]) || (value[key] as number) < 0) errors.push(`${key} must be a non-negative integer`);
	if (value.cursor !== null && !isName(value.cursor)) errors.push("cursor must be a checkout name or null");
	if (!["none", "batch", "deadline", "budget"].includes(value.stopped as string)) errors.push("stopped must be none|batch|deadline|budget");
	if (value.exit_code !== 0 && value.exit_code !== 3) errors.push("exit_code must be 0 or 3");
	if (errors.length === 0) {
		const removed = value.removed as string[];
		const completed = value.completed as string[];
		const pending = value.pending as string[];
		const candidates = value.candidates as string[];
		const kept = value.kept as ReapRefusal[];
		const ownWork = value.own_work_list as ReapOwnWorkRow[];
		if (removed.some((name) => !completed.includes(name))) errors.push("removed must be a subset of completed");
		if (pending.some((name) => completed.includes(name))) errors.push("pending must not overlap completed");
		if (candidates.some((name) => !completed.includes(name) && !pending.includes(name) && !kept.some((r) => r.name === name)))
			errors.push("every candidate is completed, pending or kept");
		for (const row of ownWork) {
			if (!kept.some((k) => k.name === row.name && k.reason === "own-work-list")) errors.push(`own_work_list ${row.name} must appear in kept as own-work-list`);
			if (removed.includes(row.name) || completed.includes(row.name) || pending.includes(row.name))
				errors.push(`own_work_list ${row.name} must not be removed, completed or pending`);
		}
		const stopped = value.stopped as string;
		const budgetStop = stopped === "deadline" || stopped === "budget";
		if (budgetStop !== (value.exit_code === 3)) errors.push("exit_code 3 iff stopped is deadline or budget");
		if (value.cursor !== null && value.cursor !== null && !completed.includes(value.cursor as string)) errors.push("cursor must be a completed row");
	}
	return errors;
}

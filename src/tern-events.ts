import { isRecord } from "./type-guards.ts";

function nonemptyText(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function utcTimestamp(value: unknown): boolean {
	if (typeof value !== "string") return false;
	const time = Date.parse(value);
	if (!Number.isFinite(time)) return false;
	const canonical = new Date(time).toISOString();
	return value === canonical || value === canonical.replace(".000Z", "Z");
}

function capturedKinds(value: unknown): boolean {
	if (!Array.isArray(value)) return false;
	const names = new Set<string>();
	let paneExit = false;
	for (const row of value as unknown[]) {
		if (!isRecord(row) || !nonemptyText(row.kind) || !nonemptyText(row.event)
			|| Object.keys(row).length !== 2 || names.has(row.kind)) return false;
		names.add(row.kind);
		if (row.kind === "pane-exit") paneExit = row.event === "pane_exited";
	}
	return paneExit;
}

/** Required fields of the versioned, payload-free Tern event kinds capture. */
const schema = {
	schema_version: (value: unknown) => value === 1,
	tern_version: nonemptyText,
	captured_at: utcTimestamp,
	kinds: capturedKinds,
	provenance: (value: unknown) => isRecord(value) && Object.keys(value).length === 2
		&& value.command === "timeout 10 tern events" && value.exit_code === 124,
};

/** Return the names of any fields that violate the capture schema. */
export function validateTernEventKinds(value: unknown): string[] {
	if (!isRecord(value)) return ["capture must be a JSON object"];
	const invalid: string[] = [];
	for (const [field, validate] of Object.entries(schema)) {
		if (!validate(value[field])) invalid.push(field);
	}
	for (const field of Object.keys(value)) {
		if (!Object.hasOwn(schema, field)) invalid.push(field);
	}
	return invalid;
}

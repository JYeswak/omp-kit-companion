type Priority = 0 | 1 | 2 | 3 | 4;
const ALLOWED_PRIORITIES: Priority[] = [0, 1, 2, 3, 4];
export const isJsonRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export type NativeIssue = {
	id: string;
	title: string;
	description: string;
	acceptance_criteria: string;
	status: string;
	priority: Priority;
	issue_type: string;
	labels: string[];
	dependency_count: number;
	external_ref: string | null;
};
export type NativeIssueDetails = NativeIssue & { updated_at: string; parent: string | null; notes: string };
type NativeDependency = { issue_id: string; depends_on_id: string; type: string; status: string };
type NativeList = { issues: NativeIssue[]; error: string | null };

export function decodeNativeList(stdout: string): NativeList {
	let value: unknown;
	try { value = JSON.parse(stdout); }
	catch (error) { return { issues: [], error: "br list returned invalid JSON: " + (error instanceof Error ? error.message : String(error)) }; }
	let values: unknown[];
	if (Array.isArray(value)) values = value;
	else if (isJsonRecord(value) && Array.isArray(value.issues)) values = value.issues;
	else return { issues: [], error: "br list JSON did not contain an issues array" };
	const issues: NativeIssue[] = [];
	for (let index = 0; index < values.length; index++) {
		const row = values[index];
		if (!isJsonRecord(row)) return { issues: [], error: "br list issue " + index + " has an invalid shape" };
		// Native br omits empty optional text/labels; present invalid values still refuse.
		const description = row.description ?? "";
		const acceptance = row.acceptance_criteria ?? "";
		const rawLabels = row.labels;
		if (typeof row.id !== "string" || typeof row.title !== "string" || typeof description !== "string" ||
			typeof acceptance !== "string" || typeof row.status !== "string" || typeof row.priority !== "number" ||
			typeof row.issue_type !== "string" || (rawLabels !== undefined && !Array.isArray(rawLabels)) || typeof row.dependency_count !== "number")
			return { issues: [], error: "br list issue " + index + " has an invalid shape" };
		const priority = ALLOWED_PRIORITIES.find((candidate) => candidate === row.priority);
		if (priority === undefined) return { issues: [], error: "br list issue " + index + " has an invalid priority" };
		const labels: string[] = [];
		if (rawLabels !== undefined) {
			for (const label of rawLabels) {
				if (typeof label !== "string") return { issues: [], error: "br list issue " + index + " has a non-string label" };
				labels.push(label);
			}
		}
		const externalRef = typeof row.external_ref === "string" ? row.external_ref : null;
		issues.push({ id: row.id, title: row.title, description,
			status: row.status, priority, issue_type: row.issue_type, labels, dependency_count: row.dependency_count, external_ref: externalRef, acceptance_criteria: acceptance });
	}
	return { issues, error: null };
}

export function decodeNativeShow(stdout: string, requestedId: string): { issue: NativeIssueDetails | null; error: string | null } {
	let value: unknown;
	try { value = JSON.parse(stdout); }
	catch (error) { return { issue: null, error: "br show returned invalid JSON: " + (error instanceof Error ? error.message : String(error)) }; }
	if (!Array.isArray(value) || value.length !== 1) return { issue: null, error: "br show did not return exactly one issue" };
	return decodeNativeShowRow(value[0], requestedId);
}

export function decodeNativeShowRow(record: unknown, requestedId: string): { issue: NativeIssueDetails | null; error: string | null } {
	if (!isJsonRecord(record)) return { issue: null, error: "br show issue has an invalid shape" };
	if (record.id !== requestedId) return { issue: null, error: "br show returned a different issue id" };
	const description = record.description ?? "";
	const acceptance = record.acceptance_criteria ?? "";
	const rawLabels = record.labels;
	if (typeof record.title !== "string" || typeof description !== "string" ||
		typeof acceptance !== "string" || typeof record.status !== "string" ||
		typeof record.priority !== "number" || !ALLOWED_PRIORITIES.includes(record.priority as Priority) ||
		typeof record.issue_type !== "string" || (rawLabels !== undefined && !Array.isArray(rawLabels)))
		return { issue: null, error: "br show issue has an invalid field shape" };
	if (typeof record.updated_at !== "string") return { issue: null, error: "br show issue has no updated_at value" };
	if ("parent" in record && record.parent !== null && typeof record.parent !== "string")
		return { issue: null, error: "br show issue has an invalid parent value" };
	if ("notes" in record && record.notes !== null && typeof record.notes !== "string")
		return { issue: null, error: "br show issue has invalid notes" };
	const labels: string[] = [];
	if (rawLabels !== undefined) {
		for (const label of rawLabels) {
			if (typeof label !== "string") return { issue: null, error: "br show issue has a non-string label" };
			labels.push(label);
		}
	}
	if ("external_ref" in record && record.external_ref !== null && typeof record.external_ref !== "string")
		return { issue: null, error: "br show issue has an invalid external_ref" };
	return {
		issue: {
			id: requestedId, title: record.title, description,
			acceptance_criteria: acceptance, status: record.status,
			priority: record.priority as Priority, issue_type: record.issue_type, labels,
			dependency_count: 0, external_ref: typeof record.external_ref === "string" ? record.external_ref : null,
			updated_at: record.updated_at, parent: typeof record.parent === "string" ? record.parent : null,
			notes: typeof record.notes === "string" ? record.notes : "",
		},
		error: null,
	};
}

export function decodeNativeDependencies(stdout: string, issueId: string): { dependencies: NativeDependency[]; error: string | null } {
	let value: unknown;
	try { value = JSON.parse(stdout); }
	catch (error) { return { dependencies: [], error: "br dep list returned invalid JSON: " + (error instanceof Error ? error.message : String(error)) }; }
	if (!Array.isArray(value)) return { dependencies: [], error: "br dep list JSON was not an array" };
	const dependencies: NativeDependency[] = [];
	for (let index = 0; index < value.length; index++) {
		const row = value[index];
		if (!isJsonRecord(row) || typeof row.issue_id !== "string" || typeof row.depends_on_id !== "string" ||
			typeof row.type !== "string" || typeof row.status !== "string")
			return { dependencies: [], error: "br dep list row " + index + " has an invalid shape" };
		if (row.issue_id !== issueId) return { dependencies: [], error: "br dep list returned an edge for a different issue" };
		dependencies.push({ issue_id: row.issue_id, depends_on_id: row.depends_on_id, type: row.type, status: row.status });
	}
	return { dependencies, error: null };
}

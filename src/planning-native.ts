import { lstatSync, readdirSync } from "node:fs";
import { join, parse, resolve, sep } from "node:path";

export function safeDbDirectory(path: string, cwd: string): { directory: string; database: string } | { error: string } {
	const directory = resolve(cwd, path);
	if (directory.split(sep).includes(".beads")) return { error: "--db must not be inside a `.beads` tracker directory" };
	if (directory === parse(directory).root) return { error: "--db must name a dedicated isolated directory" };
	let current = parse(directory).root;
	for (const component of directory.slice(current.length).split(sep)) {
		if (!component) continue;
		current = join(current, component);
		try {
			if (lstatSync(current).isSymbolicLink()) return { error: "--db path contains a symbolic link" };
		} catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") break;
			return { error: "--db path cannot be safely inspected: " + (error instanceof Error ? error.message : String(error)) };
		}
	}
	try {
		const stat = lstatSync(directory);
		if (stat.isSymbolicLink() || !stat.isDirectory()) return { error: "--db must be a real directory, not a file or link" };
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
			return { error: "--db directory cannot be inspected: " + (error instanceof Error ? error.message : String(error)) };
		return { directory, database: join(directory, ".beads", "beads.db") };
	}
	try {
		const names = readdirSync(directory);
		const unexpected = names.filter((name) => name !== ".owner");
		if (unexpected.length) return { error: "--db directory is not fresh; unexpected entries: " + unexpected.join(", ") };
		if (names.includes(".owner")) {
			const owner = lstatSync(join(directory, ".owner"));
			if (!owner.isFile() || owner.isSymbolicLink()) return { error: "--db .owner must be a regular file" };
		}
	} catch (error) {
		return { error: "--db directory cannot be inspected: " + (error instanceof Error ? error.message : String(error)) };
	}
	return { directory, database: join(directory, ".beads", "beads.db") };
}

export type TrackerLocation = { trackerRoot: string; commandCwd: string; database: string };
export function safeTrackerRoot(path: string, cwd: string): TrackerLocation | { error: string } {
	if (!path.trim()) return { error: "--tracker-root requires a non-empty directory" };
	const trackerRoot = resolve(cwd, path);
	let current = parse(trackerRoot).root;
	for (const component of trackerRoot.slice(current.length).split(sep)) {
		if (!component) continue;
		current = join(current, component);
		try {
			if (lstatSync(current).isSymbolicLink()) return { error: "--tracker-root path contains a symbolic link" };
		} catch (error) {
			return { error: "--tracker-root path cannot be safely inspected: " + (error instanceof Error ? error.message : String(error)) };
		}
	}
	try {
		const rootStat = lstatSync(trackerRoot);
		if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return { error: "--tracker-root must be a real directory, not a file or link" };
		const isBeadsDirectory = parse(trackerRoot).base === ".beads";
		const beadsDirectory = isBeadsDirectory ? trackerRoot : join(trackerRoot, ".beads");
		const beadsStat = isBeadsDirectory ? rootStat : lstatSync(beadsDirectory);
		if (beadsStat.isSymbolicLink() || !beadsStat.isDirectory()) return { error: "--tracker-root must contain a real `.beads` directory" };
		const database = join(beadsDirectory, "beads.db");
		const databaseStat = lstatSync(database);
		if (databaseStat.isSymbolicLink() || !databaseStat.isFile()) return { error: "--tracker-root must contain a regular `.beads/beads.db` file" };
		return { trackerRoot, commandCwd: isBeadsDirectory ? parse(trackerRoot).dir : trackerRoot, database };
	} catch (error) {
		return { error: "--tracker-root cannot be safely inspected: " + (error instanceof Error ? error.message : String(error)) };
	}
}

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

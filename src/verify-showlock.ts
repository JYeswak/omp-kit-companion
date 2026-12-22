/**
 * VERIFYSHOWLOCK1 (ompkit-4k9y3j): tracker reads must not take the tracker workspace write lock
 * (`br show` with `--no-auto-import --no-auto-flush`), and a failed read (DATABASE_LOCKED or any
 * non-zero exit) is a retryable read error, never an empty acceptance.
 */
import { run } from "./kitlib/run.ts";
import type { RunOptions, RunResult } from "./kitlib/run.ts";

const READ_ATTEMPTS = 4;
const READ_RETRY_MS = 100;

/** The fields verify reads from one bead. Deferred readback candidates require an exact native withdrawal receipt before reactivation. */
export interface BeadRow { id: string; title: string; description: string; acceptance: string; status: string; assignee: string | null; createdBy: string | null; createdAt: string | null; updatedAt: string | null; labels: string[]; parent: string | null; related: string[]; /** Ids of `blocks` dependencies that are not closed: the edge br close refuses without --force. */ openBlockers: string[]; readbacks: string[]; externalRef: string | null; sourceRepo: string | null }

/** A non-zero, timed-out, killed or truncated tracker read is a retryable read error, never an empty bead. */
export function readFailed(result: Pick<RunResult, "rc" | "timed_out" | "killed" | "truncated" | "total_truncated">): boolean {
	return result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated;
}

/** Run a tracker read, retrying a failed read (DATABASE_LOCKED or any non-zero exit) a bounded number of times with short backoff. */
export async function runTrackerRead(argv: readonly string[], options: RunOptions): Promise<RunResult> {
	let result = await run(argv, options);
	for (let attempt = 1; attempt < READ_ATTEMPTS && readFailed(result); attempt++) {
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, READ_RETRY_MS * 2 ** (attempt - 1));
		await promise;
		result = await run(argv, options);
	}
	return result;
}

/** Parse one `br show --json` read into the row verify reads, or null when it is not a bead record. */
export function parseBeadRow(id: string, stdout: Uint8Array): BeadRow | null {
	let doc: unknown;
	try { doc = JSON.parse(new TextDecoder().decode(stdout)); } catch { return null; }
	const row: unknown = Array.isArray(doc) ? doc[0] : doc;
	if (row === null || typeof row !== "object") return null;
	// A parsed JSON object; every field below is narrowed with typeof before use.
	const record = row as Record<string, unknown>;
	const field = (key: string): string | null => { const value = record[key]; return typeof value === "string" ? value : null; };
	const labels = Array.isArray(record.labels) ? record.labels.filter((l): l is string => typeof l === "string") : [];
	const related = (Array.isArray(record.dependencies) ? record.dependencies : [])
		.map((dep: unknown) => dep !== null && typeof dep === "object" && "dependency_type" in dep && dep.dependency_type === "related" && "id" in dep && typeof dep.id === "string" ? dep.id : "")
		.filter(dep => dep !== "");
	const openBlockers = (Array.isArray(record.dependencies) ? record.dependencies : [])
		.map((dep: unknown) => dep !== null && typeof dep === "object" && "dependency_type" in dep && dep.dependency_type === "blocks" && "id" in dep && typeof dep.id === "string"
			&& (!("status" in dep) || (dep.status !== "closed" && dep.status !== "tombstone")) ? dep.id : "")
		.filter(dep => dep !== "");
	const title = field("title") ?? "";
	// Related edges identify candidates, not authority to reuse one.
	const readbacks = (Array.isArray(record.dependents) ? record.dependents : [])
		.map((dep: unknown) => dep !== null && typeof dep === "object" && "dependency_type" in dep && dep.dependency_type === "related"
			&& "title" in dep && typeof dep.title === "string" && dep.title.startsWith("LIVEREADBACK: ")
			&& "status" in dep && (dep.status === "open" || dep.status === "in_progress" || dep.status === "deferred")
			&& "id" in dep && typeof dep.id === "string" ? dep.id : "")
		.filter(dep => dep !== "");
	return { id: field("id") ?? id, title, description: field("description") ?? "", acceptance: field("acceptance_criteria") ?? "", status: field("status") ?? "", assignee: field("assignee"), createdBy: field("created_by"), createdAt: field("created_at"), updatedAt: field("updated_at"), labels, parent: field("parent"), related, openBlockers, readbacks, externalRef: field("external_ref"), sourceRepo: field("source_repo_path") || null };
}

/**
 * READBACKSUPERSEDE1 (ompkit-lvx48z.69): a reworked bead moves its live readback child to the
 * new export instead of blocking. The child counts when bead id, deferred acceptance text and an
 * earlier export of the same bead match: it is moved (superseded) to the new export, visible in
 * the record (title, external ref and description name the new export), never a silent pass (it
 * stays open and the readback itself still runs on the new export). A deferred child with an
 * unchanged withdrawal receipt is resumed open BEFORE the move, so the revision-bound reopen
 * never refuses after the move changed the revision. Different acceptance text and twin children
 * are refused, naming the ids.
 */
import { run } from "./kitlib/run.ts";
import type { BeadRow } from "./verify-showlock.ts";

/** Prefix of the external ref verify stamps on every LIVEREADBACK child it creates. */
export const LIVE_READBACK_URN_PREFIX = "urn:omp-kit:live-readback:sha256:";

/** Marker verify writes on the parent when it withdraws this attempt's live child after a failed act. */
export const READBACK_ROLLBACK_PREFIX = "verify-rollback:";

export type ReadbackResume = { child: string; revision: string } | { reason: string };

/** A receipt's exact child revision prevents a later peer edit or operator pause being resumed. */
export async function readbackResume(parent: string, child: BeadRow, acceptance: string, cwd: string, env: Record<string, string>, label: string): Promise<ReadbackResume> {
	if (child.updatedAt === null || child.assignee !== null || child.acceptance !== acceptance
		|| !child.labels.includes(label) || child.related.length !== 1 || child.related[0] !== parent)
		return { reason: `STATE_UNPROVEN: deferred readback ${child.id} does not match the current parent obligations` };
	const db = env.BEADS_DB ? ["--db", env.BEADS_DB] : [];
	const listed = await run(["br", "comments", "list", parent, "--json", ...db], { cwd, env, deadline_s: 60, max_output_bytes: 4 * 1024 * 1024 });
	if (listed.rc !== 0 || listed.truncated || listed.total_truncated) return { reason: `STATE_UNPROVEN: withdrawal receipts for ${parent} are unreadable` };
	let comments: unknown;
	try { comments = JSON.parse(new TextDecoder().decode(listed.stdout)); } catch { return { reason: `STATE_UNPROVEN: withdrawal receipts for ${parent} are invalid` }; }
	if (!Array.isArray(comments)) return { reason: `STATE_UNPROVEN: withdrawal receipts for ${parent} are incomplete` };
	for (const comment of comments) {
		if (comment === null || typeof comment !== "object" || !("text" in comment) || typeof comment.text !== "string"
			|| !("author" in comment) || typeof comment.author !== "string" || !comment.text.startsWith(READBACK_ROLLBACK_PREFIX)) continue;
		let receipt: unknown;
		try { receipt = JSON.parse(comment.text.slice(READBACK_ROLLBACK_PREFIX.length)); } catch { continue; }
		if (receipt === null || typeof receipt !== "object") continue;
		const record = receipt as Record<string, unknown>;
		if (record.version === 1 && record.parent === parent && record.child === child.id
			&& record.actor === comment.author && record.updated_at === child.updatedAt) return { child: child.id, revision: child.updatedAt };
	}
	return { reason: `STATE_UNPROVEN: deferred readback ${child.id} has no unchanged machine-withdrawal receipt; operator state is retained` };
}

export interface ReadbackReuseInput {
	row: BeadRow;
	title: string;
	child: BeadRow | null;
	childId: string;
	deferredAcceptance: string;
	exportCommit: string;
	readbackRef: string;
	label: string;
	repo: string;
	env: Record<string, string>;
}

export type ReadbackReuseVerdict =
	| { kind: "match" }
	| { kind: "supersede"; priorExport: string }
	| { kind: "refuse"; reason: string };

/** The export sha the child's description says it was deferred on, or null when it names none. */
function priorReadbackExport(description: string, rowId: string): string | null {
	const marker = `when it closed ${rowId} on export `;
	const at = description.indexOf(marker);
	if (at < 0) return null;
	let sha = "";
	const rest = description.slice(at + marker.length);
	for (const ch of rest) {
		const code = ch.charCodeAt(0);
		const hex = (code >= 48 && code <= 57) || (code >= 97 && code <= 102) || (code >= 65 && code <= 70);
		if (!hex) break;
		sha += ch;
		if (sha.length > 64) return null;
	}
	if (sha.length !== 40 && sha.length !== 64) return null;
	return sha;
}

/** The prior export is a real commit of the code repo and an ancestor of the new export. */
async function isEarlierExport(repo: string, prior: string, next: string, env: Record<string, string>): Promise<boolean> {
	const resolved = await run(["git", "rev-parse", "--verify", `${prior}^{commit}`], { cwd: repo, deadline_s: 30, env, max_output_bytes: 4096 });
	if (resolved.rc !== 0 || resolved.timed_out || resolved.killed || resolved.truncated || resolved.total_truncated) return false;
	const ancestor = await run(["git", "merge-base", "--is-ancestor", prior, next], { cwd: repo, deadline_s: 30, env, max_output_bytes: 4096 });
	return ancestor.rc === 0 && !ancestor.timed_out && !ancestor.killed && !ancestor.truncated && !ancestor.total_truncated;
}

export async function judgeReadbackReuse(input: ReadbackReuseInput): Promise<ReadbackReuseVerdict> {
	const { row, title, child, childId, deferredAcceptance, exportCommit, readbackRef, label } = input;
	if (child === null) return { kind: "refuse", reason: `linked readback ${childId} is unreadable or does not match this exact export and obligation` };
	if (child.acceptance !== deferredAcceptance) return { kind: "refuse", reason: `linked readback ${childId} names a different obligation (acceptance changed); the deferred boxes must move word for word` };
	if (!child.labels.includes(label) || child.related.length !== 1 || child.related[0] !== row.id) {
		return { kind: "refuse", reason: `linked readback ${childId} is unreadable or does not match this exact export and obligation` };
	}
	const legacy = child.externalRef === null && child.title === `LIVEREADBACK: ${title}`
		&& child.description.includes(`when it closed ${row.id} on export ${exportCommit}:`);
	if (child.externalRef === readbackRef || legacy) return { kind: "match" };
	const priorExport = priorReadbackExport(child.description, row.id);
	if (priorExport === null || priorExport === exportCommit) {
		return { kind: "refuse", reason: `linked readback ${childId} does not match this exact export and obligation` };
	}
	if (!(await isEarlierExport(input.repo, priorExport, exportCommit, input.env))) {
		return { kind: "refuse", reason: `linked readback ${childId} does not match this exact export and obligation` };
	}
	return { kind: "supersede", priorExport };
}

/** The move act: the child names the new export in title, external ref and description, and stays open. */
export function supersedeReadbackUpdate(opts: { childId: string; readbackKey: string; readbackRef: string; description: string; actor: string }): string[] {
	return ["br", "update", opts.childId, "--title", `LIVEREADBACK: ${opts.readbackKey}`,
		"--external-ref", opts.readbackRef, "--description", opts.description, "--json", "--actor", opts.actor];
}

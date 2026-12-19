/** REVIEWSTATE1 (ompkit-o9i8g6.2): pr open records the pull request and moves the bead to
 * in_review; the release guard refuses --status open while a candidate stands (fail-closed toward
 * review). Split from src/pr.ts (MODULESIZE1): this module owns the review-state record and move,
 * and imports only small deferred-use helpers from pr.ts (no top-level use, so the cycle is safe).
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { run as kitlibRun } from "./kitlib/run.ts";
import { decoder, encoder, inheritedEnv, parseJson, rowObject } from "./pr.ts";

/** REVIEWSTATE1 (ompkit-o9i8g6.2): pr open records the pull request and moves the bead to in_review; the release guard refuses --status open while a candidate stands (fail-closed toward review). */
export const CANDIDATE_PR_MARK = "CANDIDATE_PR";
export const CANDIDATE_PR_CLOSED_MARK = "CANDIDATE_PR_CLOSED";
const CANDIDATE_PR_LINE = /^CANDIDATE_PR #([0-9]+)\b([^\n]*)$/;
const CANDIDATE_PR_CLOSED_LINE = /^CANDIDATE_PR_CLOSED #([0-9]+)\b([^\n]*)$/;
/** Latest still-open candidate named by comment texts in order, or null. */
export function parseOpenCandidatePr(texts: readonly string[]): { number: number; url: string | null } | null {
	let open: { number: number; url: string | null } | null = null;
	for (const text of texts) for (const raw of text.split("\n")) {
		const line = raw.trim();
		const closed = CANDIDATE_PR_CLOSED_LINE.exec(line);
		if (closed !== null) { if (open !== null && open.number === Number(closed[1])) open = null; continue; }
		const marked = CANDIDATE_PR_LINE.exec(line);
		if (marked === null) continue;
		const number = Number(marked[1]);
		if (Number.isSafeInteger(number) && number > 0) open = { number, url: /https?:\/\/[^\s)]+/.exec(marked[2] ?? "")?.[0] ?? null };
	}
	return open;
}
export type CandidateReviewRecord = { bead: string; candidate: { number: number | null; url: string | null } } & ({ outcome: "moved"; from: string; via: string[] } | { outcome: "unchanged"; status: string } | { outcome: "unrecorded"; detail: string });
/** No direct tracker edge to in_review from these statuses (LANDSTATUS1); walk through instead. */
const REVIEW_MOVE_VIA: Record<string, string[]> = { open: ["in_progress"], blocked: ["in_progress"], deferred: ["open", "in_progress"] };
/** Record the pull request on the bead and move it to in_review; idempotent, best-effort, never throws. */
export async function recordCandidateReview(repo: string, bead: string, agent: string | null, pr: number | null, url: string | null, sha: string): Promise<CandidateReviewRecord> {
	const candidate = { number: pr, url };
	if (pr === null) return { bead, outcome: "unrecorded", detail: "pull request number unknown; nothing was recorded and the bead was not moved", candidate };
	try { statSync(join(repo, ".beads", "beads.db")); } catch { return { bead, outcome: "unrecorded", detail: `no tracker in ${repo}; nothing was recorded and the bead was not moved`, candidate }; }
	const run = async (args: string[]) => {
		try {
			const out = await kitlibRun([(process.env.PIPELINE_BR?.trim() || "br"), ...args], { cwd: repo, deadline_s: 30, max_output_bytes: 256 * 1024, env: inheritedEnv() });
			return { rc: out.rc, text: decoder.decode(out.stdout), err: decoder.decode(out.stderr) };
		} catch (error) { return { rc: null, text: "", err: error instanceof Error ? error.message : String(error) }; }
	};
	const fail = (detail: string): CandidateReviewRecord => ({ bead, outcome: "unrecorded", detail: detail.slice(0, 300), candidate });
	const shown = await run(["show", bead, "--json"]);
	if (shown.rc !== 0) return fail(`br show ${bead} failed (rc ${String(shown.rc)}): ${shown.err.trim()}`);
	const parsed: unknown = parseJson(encoder.encode(shown.text));
	const row = rowObject(Array.isArray(parsed) ? parsed[0] : parsed);
	if (row === null) return fail(`br show ${bead} returned no row`);
	const status = typeof row.status === "string" && row.status !== "" ? row.status : null;
	if (status === null) return fail(`br show ${bead} returned no status`);
	const texts = Array.isArray(row.comments) ? row.comments.flatMap((comment) => { const text = rowObject(comment)?.text; return typeof text === "string" ? [text] : []; }) : [];
	const line = `${CANDIDATE_PR_MARK}${pr === null ? "" : ` #${pr}`} ${url ?? "(url unavailable)"} (candidate ${sha})`;
	if (pr === null || !texts.some((text) => text.includes(`#${pr}`) && text.includes(sha.slice(0, 12)))) {
		const added = await run(["comments", "add", bead, line, ...(agent === null ? [] : ["--actor", agent])]);
		if (added.rc !== 0) return fail(`br comments add ${bead} failed (rc ${String(added.rc)}): ${added.err.trim()}`);
	}
	if (status === "in_review" || status === "closed") return { bead, outcome: "unchanged", status, candidate };
	const note = `${line}: ${bead} opened for review`.slice(0, 700);
	const move = (next: string) => run(["update", bead, "--status", next, "--transition-comment", note, ...(agent === null ? [] : ["--actor", agent])]);
	let moved = await move("in_review");
	const via: string[] = [];
	if (moved.rc !== 0) {
		for (const next of REVIEW_MOVE_VIA[status] ?? []) {
			const step = await move(next);
			if (step.rc !== 0) {
				const back = await move(status);
				const final = back.rc === 0 ? status : (via.at(-1) ?? status);
				return fail(`${status} -> ${next} refused (rc ${String(step.rc)}): ${step.err.trim()}; bead left ${final} (restore ${back.rc === 0 ? "ok" : "also refused"})`);
			}
			via.push(next);
		}
		moved = await move("in_review");
		if (moved.rc !== 0) {
			const back = await move(status);
			const final = back.rc === 0 ? status : (via.at(-1) ?? status);
			return fail(`${via.at(-1) ?? status} -> in_review refused (rc ${String(moved.rc)}): ${moved.err.trim()}; bead left ${final} (restore ${back.rc === 0 ? "ok" : "also refused"})`);
		}
	}
	return { bead, outcome: "moved", from: status, via, candidate };
}

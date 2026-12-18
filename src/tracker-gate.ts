/**
 * TRACKERGATE1 (ompkit-os297j): the workflow answer the pipeline's close station needs.
 *
 * `br gate list <bead> --json` names the gates a tracker's workflow requires on each edge into
 * `closed` (`gated_transitions`, with the bead's own `current_status`). A repo with no
 * `.beads/policy.yaml` answers with no such gate, and then refuses `gate report --to closed` with
 * `workflow does not require gate 'min_reviewers' for transition '<from> -> closed'` - the same
 * case `omp-kit verify` already tolerates (VERIFYGATE1, ompkit-1ra0d.137). This module is the
 * pipeline's copy of that question, kept out of `bead-pipeline.ts` so that file (over the module
 * size cap) does not grow.
 */

/** The gate the close station records and reads. */
export const MIN_REVIEWERS_GATE = "min_reviewers";

/**
 * Whether this `br gate list --json` answer says the workflow declares no min_reviewers gate on
 * the bead's own `<current_status> -> closed` edge, so there is no row for the close to require.
 * A tracker that declares the gate, an unreadable answer, or one with no `current_status` is
 * never treated as undeclared: the close precondition stays exactly as it was.
 */
export function closeGateUndeclared(listJson: string): boolean {
	let doc: unknown;
	try {
		doc = JSON.parse(listJson);
	} catch {
		return false;
	}
	if (doc === null || typeof doc !== "object") return false;
	const transitions = "gated_transitions" in doc ? doc.gated_transitions : undefined;
	const from = "current_status" in doc ? doc.current_status : undefined;
	if (!Array.isArray(transitions) || typeof from !== "string") return false;
	for (const edge of transitions) {
		if (edge === null || typeof edge !== "object") continue;
		if (!("from" in edge) || !("to" in edge) || !("gates" in edge)) continue;
		if (edge.from !== from || edge.to !== "closed" || !Array.isArray(edge.gates)) continue;
		if (edge.gates.some((gate: unknown) => gate !== null && typeof gate === "object" && "gate" in gate && gate.gate === MIN_REVIEWERS_GATE)) return false;
	}
	return true;
}

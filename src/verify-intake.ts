// NEEDSINTAKEACT1 (ompkit-v9zhd6): an ACCEPTANCE_NOT_REPLAYABLE refusal prints a needs-intake act. On the non-dry
// path that act must run, so an unreplayable bead leaves the review queue (open + needs-intake) instead of sitting
// in_review unlabeled; dry and self-replay report the act and mutate nothing. The act is idempotent (--add-label).
// NEEDSINTAKEACT2 (ompkit-l7pz7v): the real workflow policy refuses in_review -> open, so an in_review bead first
// moves through rework with the required transition comment and then reaches open + needs-intake. An already open
// bead takes only the direct open act, so repeating intake changes nothing.
// VERIFY_INTAKE_MODULE: test import override for planted-parent replay (tests/cli/verify-refusal-acts.test.ts).
import type { VerifyResult } from "./verify.ts";

export interface VerifyIntakeInput {
	bead: string;
	exportSha: string;
	actor: string;
	status?: string;
}

export const INTAKE_REWORK_COMMENT = "verify: acceptance not replayable; returning to intake";

export async function refuseUnreplayable(
	input: VerifyIntakeInput,
	dry: boolean,
	log: string[],
	detail: string,
	runActs: (acts: string[][]) => Promise<{ acts: string[][]; failure: string | null }>,
): Promise<VerifyResult> {
	log.push(detail);
	const intake: string[][] = [];
	if (input.status === "in_review") {
		intake.push(["br", "update", input.bead, "--status", "rework", "--transition-comment", INTAKE_REWORK_COMMENT, "--actor", input.actor]);
	}
	intake.push(["br", "update", input.bead, "--status", "open", "--add-label", "needs-intake", "--actor", input.actor]);
	let acts = intake;
	if (!dry) {
		const done = await runActs(intake);
		if (done.failure !== null) log.push(`act failed: ${done.failure}`);
		acts = done.acts;
	}
	return { ok: false, code: "ACCEPTANCE_NOT_REPLAYABLE", bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts };
}

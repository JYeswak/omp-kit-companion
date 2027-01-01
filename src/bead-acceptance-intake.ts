// BEADACCEPTINTAKE1 (ompkit-uptb6w): a bead with zero runnable acceptance
// boxes can be claimed by hand and built, and the missing acceptance then
// surfaces as a bare tracker POLICY_VIOLATION after the change has already
// been published. The conveyor refuses such a bead at admission
// (admissibility in src/bead-pipeline.ts), so this module adds the same
// predicate where land publishes: before a candidate is committed or pushed,
// and in the tracker refusal detail so the cause is named rather than guessed.
//
// A box is runnable when verify's own grammar can replay it (parseBoxes +
// unreplayableReason): a `[tag]` line with a backticked command followed by
// `-> <expected>` or `expect: <expected>`. A bead with no such line can never
// be verified, so publishing its change makes an unverifiable claim.
import { runSync, type RunResult } from "./kitlib/run.ts";
import { readOnlyBrArgs } from "./kitlib/br-read.ts";
import { candidateBoxExistenceRefusal } from "./box-existence.ts";
import { parseBoxes, unreplayableReason } from "./verify.ts";

/** The tracker read is one leaf `br show`; it must not hold a land open for long. */
const ACCEPTANCE_READ_DEADLINE_S = 30;
const ACCEPTANCE_READ_BYTES = 64 * 1024;
/** The remedy the refusal names: the recorder prints a box from a real run. */
export const ACCEPTANCE_REMEDY = "omp-kit verify --record";
/** A commit message's `Bead:` trailer, the same line-start shape land's break-glass path reads. */
const BEAD_TRAILER = /^[ \t]*Bead:[ \t]*(\S+)/m;
/** The tracker's policy refusal, whose bare text hides the missing acceptance. */
const POLICY_REFUSAL = /POLICY_VIOLATION|acceptance_criteria_present/i;

export type BeadAcceptanceRead = { ok: true; acceptance: string } | { ok: false; why: string };
export type LandAcceptanceRefusal = { code: string; message: string; remediation: string };

/** The `Bead:` trailer value of a commit message, or null when it names none. */
export function beadFromMessage(message: string): string | null {
	const match = BEAD_TRAILER.exec(message);
	return match?.[1] ?? null;
}

/** How many boxes verify can replay: zero means nothing about the candidate can be checked. */
export function runnableBoxCount(acceptance: string): number {
	return parseBoxes(acceptance).filter((box) => unreplayableReason(box) === null).length;
}

/** Read one bead's acceptance through the bounded runner; the tracker binary honors PIPELINE_BR like land does. */
export function readBeadAcceptance(repo: string, bead: string): BeadAcceptanceRead {
	const binary = process.env.PIPELINE_BR?.trim() || "br";
	let run: RunResult;
	try {
		run = runSync([binary, ...readOnlyBrArgs(["show", bead, "--json"])], { cwd: repo, deadline_s: ACCEPTANCE_READ_DEADLINE_S, max_output_bytes: ACCEPTANCE_READ_BYTES });
	} catch (error) {
		return { ok: false, why: `\`${binary} show ${bead} --json\` could not run (${error instanceof Error ? error.message : String(error)})` };
	}
	if (run.timed_out || run.killed || run.rc !== 0)
		return { ok: false, why: `\`${binary} show ${bead} --json\` failed (rc ${String(run.rc)})` };
	if (run.truncated || run.total_truncated)
		return { ok: false, why: `\`${binary} show ${bead} --json\` exceeded ${ACCEPTANCE_READ_BYTES} bytes` };
	let doc: unknown;
	try { doc = JSON.parse(new TextDecoder().decode(run.stdout)); }
	catch { return { ok: false, why: `\`${binary} show ${bead} --json\` returned invalid JSON` }; }
	const row: unknown = Array.isArray(doc) && doc.length === 1 ? doc[0] : doc;
	const acceptance = row !== null && typeof row === "object" && "acceptance_criteria" in row ? row.acceptance_criteria : undefined;
	if (typeof acceptance !== "string")
		return { ok: false, why: `\`${binary} show ${bead} --json\` returned no acceptance_criteria string` };
	return { ok: true, acceptance };
}

/**
 * The land gate: refuse a candidate whose bead carries zero runnable acceptance
 * boxes before anything is committed or published. The bead is the explicit
 * `--bead` when the route names one, else the commit message's `Bead:` trailer.
 * A bead the tracker cannot be read for is not refused here: zero boxes is a
 * proven fact, and the tracker move reports an unreadable bead on its own.
 */
export function landAcceptanceRefusal(repo: string, bead: string | null, message: string, candidate?: string | null): LandAcceptanceRefusal | null {
	const named = bead?.trim() || beadFromMessage(message);
	if (named === null || named === "") return null;
	const read = readBeadAcceptance(repo, named);
	if (!read.ok) return null;
	if (runnableBoxCount(read.acceptance) === 0) {
		return {
			code: "LAND_ACCEPTANCE_EMPTY",
			message: `Bead ${named} carries zero runnable acceptance boxes, so nothing this candidate does can be verified; no commit or publication was attempted`,
			remediation: `Run \`${ACCEPTANCE_REMEDY} '<command>'\` on this checkout to get a box from a real run, paste it into ${named}'s acceptance, then land again.`,
		};
	}
	if (candidate === undefined || candidate === null || candidate.trim() === "") return null;
	return candidateBoxExistenceRefusal(repo, named, read.acceptance, candidate.trim());
}

/**
 * The tracker move's refusal detail: when the tracker refuses on policy and the
 * bead has no runnable box, name that cause and the remedy instead of leaving a
 * bare POLICY_VIOLATION for the next reader to diagnose.
 */
export function acceptanceTrackerDetail(repo: string, bead: string, detail: string): string {
	if (!POLICY_REFUSAL.test(detail)) return detail;
	const read = readBeadAcceptance(repo, bead);
	if (!read.ok || runnableBoxCount(read.acceptance) > 0) return detail;
	return `bead ${bead} carries zero runnable acceptance boxes, so the tracker refuses the move; run \`${ACCEPTANCE_REMEDY} '<command>'\` and add the box before moving it (tracker: ${detail})`;
}

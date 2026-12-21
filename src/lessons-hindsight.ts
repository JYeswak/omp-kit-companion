import { appendLearningRows, LearningRowError, prepareLearningRow } from "./lessons-learning.ts";
import type { LearningRow, LearningRowCandidate } from "./lessons-learning.ts";
import type { VerifyResult } from "./verify.ts";

export interface HindsightNote {
	what: string;
	multiplier?: number;
}

/** Use verifyHindsightAttempt to bind a native result before passing it to capture. */
export interface VerifyHindsightAttempt {
	bead: string;
	export: string;
	code: VerifyResult["code"];
	verifyAttemptId?: string;
}

type HindsightWarning = {
	code: "VERIFY_HINDSIGHT_EVIDENCE_UNAVAILABLE" | "VERIFY_HINDSIGHT_INVALID" | "VERIFY_HINDSIGHT_NOT_RECORDED";
	message: string;
	retry: string;
};
export type VerifyHindsightCapture = { code: VerifyResult["code"] } & (
	| { status: "RECORDED" | "ALREADY_RECORDED"; row: LearningRow; warning?: never }
	| { status: "SKIPPED"; row: null; warning?: never }
	| { status: "EVIDENCE_UNAVAILABLE" | "INVALID_NOTE" | "NOTE_FAILED"; row: null; warning: HindsightWarning }
);

const VERIFY_NOTE_CLASS = "VERIFY_HINDSIGHT";
const TOKEN = /^[a-z0-9][a-z0-9._-]{0,127}$/i;

/** Validate CLI options before invoking verify, with the same text and multiplier rules as persistence. */
export function validateHindsight(note: HindsightNote): Required<HindsightNote> {
	const { what, multiplier } = prepareLearningRow({
		...note, kind: "hindsight", class: VERIFY_NOTE_CLASS, evidence: "verify", occurrence: "verify",
	});
	return { what, multiplier };
}

/** Only the bound, finalized native result may supply attempt evidence to the close adapter. */
export function verifyHindsightAttempt(result: VerifyResult, expectedExport: string): VerifyHindsightAttempt {
	const { ok, code, bead, export: exported, verificationEvidence: evidence } = result;
	const verifyAttemptId = ok && code === "CLOSED" && exported === expectedExport
		&& (evidence?.status === "FINALIZED" || evidence?.status === "ALREADY_FINALIZED") ? evidence.attemptId : undefined;
	return { code, bead, export: exported, ...(verifyAttemptId === undefined ? {} : { verifyAttemptId }) };
}

/** Record an estimate, not a measured outcome; never replay or change a verification close. */
export async function captureVerifyHindsight(root: string, attempt: VerifyHindsightAttempt, note: HindsightNote): Promise<VerifyHindsightCapture> {
	const { code, bead, export: exported, verifyAttemptId } = attempt;
	if (code !== "CLOSED") return { code, status: "SKIPPED", row: null };
	if (!TOKEN.test(bead) || (exported.length !== 40 && exported.length !== 64) || /[^0-9a-f]/i.test(exported)
		|| !verifyAttemptId || !TOKEN.test(verifyAttemptId)) {
		return { code, status: "EVIDENCE_UNAVAILABLE", row: null, warning: {
			code: "VERIFY_HINDSIGHT_EVIDENCE_UNAVAILABLE", message: "Closed, but hindsight needs the exact export and finalized attempt ID.",
			retry: "Recover the finalized verification receipt before retrying the note; do not rerun the close.",
		} };
	}
	let validated: Required<HindsightNote>;
	try {
		validated = validateHindsight(note);
	} catch (error) {
		if (!(error instanceof LearningRowError)) throw error;
		return { code, status: "INVALID_NOTE", row: null, warning: {
			code: "VERIFY_HINDSIGHT_INVALID", message: error.message,
			retry: "Correct the text or multiplier and retry only the hindsight note against the same finalized attempt.",
		} };
	}
	const reference = `verify:${verifyAttemptId}`;
	const row: LearningRowCandidate = {
		...validated, kind: "hindsight", class: VERIFY_NOTE_CLASS, occurrence: reference, evidence: reference, applies_to: "repo",
	};
	try {
		const saved = await appendLearningRows(root, [row]);
		return { code, status: saved.added === 1 ? "RECORDED" : "ALREADY_RECORDED", row: saved.rows[0]! };
	} catch (error) {
		const reason = error instanceof LearningRowError ? error.code : "UNKNOWN";
		return { code, status: "NOTE_FAILED", row: null, warning: {
			code: "VERIFY_HINDSIGHT_NOT_RECORDED", message: `Closed, but the hindsight note was not confirmed (${reason}).`,
			retry: `Retry only the hindsight note for ${reference} after checking the local learning store; do not rerun the close.`,
		} };
	}
}

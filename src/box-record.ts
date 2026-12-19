/**
 * BOXRECORD1 (ompkit-89qba): record an acceptance box from a real run on the exact
 * candidate, and judge automatically mutated negatives with the same strict judge.
 * The author writes the command and the claim; the recorder runs the command with the
 * same bounded runner verify replays with (`run`, 4 MiB/stream), captures rc and the
 * deciding output line, and writes the box from that observation. A box whose expected
 * text the command never printed is refused, never written. The recorder never touches
 * a bead: callers print the proposed box into the acceptance they own.
 * BOXRECORD-FINDING1 (ompkit-284oo): the code side is right: `--record` stands alone
 * and refuses verifier flags; the changelog claim now says so and the CLI test pins it.
 */
import { run } from "./kitlib/run.ts";
import { expectedOf, judge } from "./verify.ts";

const text = (b: Uint8Array) => new TextDecoder().decode(b);

export interface RecordedBox { command: string; rc: number; observed: string; out: string; expected: string; box: string }
export interface RecordBoxOptions { cwd?: string; expectedText?: string; deadlineS?: number; env?: Record<string, string> }
function recordEnv(env: Record<string, string> | undefined): Record<string, string> {
	if (env !== undefined) return env;
	const clean: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string") clean[key] = value;
	}
	return clean;
}
/** Run `command` once and propose its acceptance box from what was actually observed. */
export async function recordBox(command: string, opts: RecordBoxOptions = {}): Promise<RecordedBox> {
	if (!command.trim()) throw new Error("BOXRECORD_EMPTY_COMMAND: record needs a non-empty command");
	const claim = opts.expectedText;
	if (claim !== undefined && (!claim.trim() || /[\r\n\u0000`]/.test(claim))) {
		throw new Error("BOXRECORD_REFUSED: expected text must be nonblank and single-line, with no backticks or NUL");
	}
	// Static `-c` wrapper with the box command as `$1` (the land pipe's `sh -c` wrapper shape),
	// so the gate sees a literal payload while the box text keeps shell semantics.
	const result = await run(["sh", "-c", 'eval "$1"', "sh-boxrecord", command], {
		cwd: opts.cwd ?? process.cwd(),
		deadline_s: opts.deadlineS ?? 60,
		env: recordEnv(opts.env),
		max_output_bytes: 4 * 1024 * 1024,
	});
	if (result.rc === null || result.rc < 0 || result.timed_out || result.killed) {
		throw new Error(`BOXRECORD_INCOMPLETE: rc ${result.rc} timed_out ${result.timed_out} killed ${result.killed}; no box is recorded from an incomplete run`);
	}
	if (result.truncated || result.total_truncated) {
		throw new Error("BOXRECORD_TRUNCATED: capture exceeded the 4 MiB/stream budget; no box is recorded from truncated evidence");
	}
	const out = text(result.stdout) + text(result.stderr);
	const observed = claim ?? out.split(/\r?\n/).map(line => line.trim()).find(line => line !== "") ?? "";
	if (observed === "") throw new Error("BOXRECORD_NO_OUTPUT: the command printed nothing; no box is recorded from empty output");
	const expected = `rc ${result.rc} and prints "${observed}"`;
	const box = `\`${command}\` -> ${expected}`;
	// The recorded claim must round-trip through the replay grammar: a clause the parser truncates
	// at `. ` or drops at `;` would let a later failing run satisfy the proposed box, or leave it unreplayable.
	const replayable = expectedOf(box);
	if (replayable !== expected) {
		throw new Error(`BOXRECORD_REFUSED: the recorded claim ${JSON.stringify(observed)} does not round-trip through the replay grammar (parsed ${JSON.stringify(replayable)}); no box is recorded`);
	}
	if (claim !== undefined) {
		const verdict = judge(expected, result.rc, out);
		if (!verdict.pass) throw new Error(`BOXRECORD_REFUSED: recorded command did not prove its output claim: ${verdict.detail}`);
	}
	return { command, rc: result.rc, observed, out, expected, box };
}
/** Mutant classes BOXRECORD1 applies to a recorded observation: each must change what the box judges. */
export const BOXRECORD_MUTANT_CLASSES = ["output-word-swap", "rc-flip", "empty-output"] as const;
export type BoxRecordMutantClass = (typeof BOXRECORD_MUTANT_CLASSES)[number];
export interface BoxRecordMutant { class: string; out: string; rc: number }
/** Derive one mutated negative from a recorded observation (a changed line misreports its output or status). */
export function applyBoxRecordMutant(out: string, rc: number, cls: string): BoxRecordMutant {
	if (cls === "output-word-swap") {
		const swapped = out.replace(/[A-Za-z0-9]{4,}/, "MUTATED");
		return { class: cls, out: swapped === out ? `${out} MUTATED` : swapped, rc };
	}
	if (cls === "rc-flip") return { class: cls, out, rc: rc === 0 ? 1 : 0 };
	if (cls === "empty-output") return { class: cls, out: "", rc };
	throw new Error(`BOXRECORD_UNKNOWN_MUTANT: ${JSON.stringify(cls)} is not one of ${BOXRECORD_MUTANT_CLASSES.join(", ")}`);
}
export interface BoxRecordMutantVerdict { killed: string[]; survived: string[]; handKilled: boolean; accepted: boolean; detail: string }
/**
 * Accept an automatically mutated negative only when the box fails on at least one
 * surviving mutant class; a hand-planted negative is still accepted in addition
 * (handKilled). Mutants the box still passes on survive and are reported, never hidden.
 */
export function checkMutantPlant(expected: string, base: { out: string; rc: number }, mutants: BoxRecordMutant[], handPlant: { out: string; rc: number }): BoxRecordMutantVerdict {
	const baseVerdict = judge(expected, base.rc, base.out);
	if (!baseVerdict.pass) {
		return { killed: [], survived: mutants.map(m => m.class), handKilled: false, accepted: false, detail: `base box does not pass: ${baseVerdict.detail}` };
	}
	const killed: string[] = [];
	const survived: string[] = [];
	for (const mutant of mutants) {
		if (judge(expected, mutant.rc, mutant.out).pass) survived.push(mutant.class);
		else killed.push(mutant.class);
	}
	const handKilled = !judge(expected, handPlant.rc, handPlant.out).pass;
	const accepted = killed.length >= 1 && handKilled;
	return { killed, survived, handKilled, accepted, detail: accepted ? `killed ${killed.join(", ")}; hand plant killed` : `killed [${killed.join(", ")}] survived [${survived.join(", ")}] handKilled ${handKilled}; a mutant negative needs >=1 killed class plus a killed hand plant` };
}

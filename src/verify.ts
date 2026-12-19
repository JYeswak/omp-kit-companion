/**
 * `omp-kit verify <bead> --export <sha> [--lesson TEXT] [--actor NAME] [--project PATH] [--json] [--dry-run]`
 * (AUTOCOMPLETE1 ompkit-fp72.135.3.17 [b]; plan section 22 step 6, section 23.2 close row, section 26 W1).
 *
 * The one non-author close verb. It exports the exact commit into owned scratch, replays each distinct
 * command once, and judges every box by its own NAMED EXPECTED OUTCOME, never by exit 0 alone
 * (QuietBadger AM 68959 #1: our own examples include exit 0 with a null headline). A box with no replayable
 * command is refused ACCEPTANCE_NOT_REPLAYABLE and the bead goes back to intake. The author's own seat is
 * refused NON_AUTHOR_REQUIRED. A box whose command fails sets REWORK naming the box. Only when every box passes
 * does it tick the boxes, report the reviewer gate under the caller's identity (family disclosed), write the
 * transition comment from the command log and close. Lessons are optional and recorded when supplied. Tracker acts are
 * separate, not atomic: a refusal returns ACT_FAILED and reports any guarded acceptance restoration.
 * Before replay, verify the exact export SHA is reachable from a freshly fetched `origin/main`; unpublished or
 * unreadable exports are refused without replay or tracker acts.
 * VERIFYBIND1 (ompkit-hx1yq): the export must belong to the bead it closes. When its first-parent history back to the previous
 * release tag has no commit naming the bead (the id as a whole word anywhere in the message) yet carries `Bead:` trailers for
 * other beads, verify refuses EXPORT_NOT_BEAD_COMMIT before replay or any tracker act. A history that names no bead at all
 * (a bare fixture or an imported repo) is not another bead's work and is replayed as before.
 *
 * CLOSEPASS1 (ompkit-774u.52): when every box it ran passes, unticked [live] and [after] boxes (which no export
 * can run) move word for word into one open `LIVEREADBACK: <obligation key>` bead labelled live-readback, created under the
 * closing bead's own active parent or the available constraint lane, otherwise parentless, with a `related` link back.
 * An unchecked [v][build] judgement is required evidence, not rollout debt: it stays on the parent and makes the
 * result PENDING. The closing bead keeps its original acceptance in its description and closes holding only ticked
 * boxes, so br's own close policy admits it with no --force. A bead with no executed box stays PENDING.
 *
 * Box grammar: `- [ ] [a] [phase] `command` -> <expected>` or `... ; expect: <expected>` or `...; planted: ...`.
 * The letter is optional and the phase is one of build/landed/live/after (VERIFYBOX1
 * ompkit-fp72.135.3.17.1: phase-only `[build]` boxes and the `after` phase parse; untagged
 * prose checkboxes are not boxes and keep their original meaning). A tag that is neither a
 * single letter nor a known phase makes the item unsupported: it is named and fails closed,
 * never silently dropped. Letter `v` marks a verification-note box that is never replayed.
 * This grammar is defined only here: scripts/box-lint.ts runs parseBoxes and unreplayableReason
 * for bead_lint's create and update admission (REPLAYABLE1 ompkit-fp72.135.3.71).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { run } from "./kitlib/run.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";
import type { RunResult } from "./kitlib/run.ts";
import { appendLocalLesson, prepareCloseLesson, readLessonsLog } from "./lessons.ts";
import type { AddLessonInput } from "./lessons.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { defaultRunner as scratchRunner } from "./scratch.ts";
import { admitRunInput, readDeclaredInputs, recheckRunInput, type AdmittedInput, type RunInputRequest } from "./verify-inputs.ts";
import { checkPublishedCommits, preflightBead } from "./preflight.ts";
import type { PublishedCommitCheck } from "./preflight.ts";
import { installReadonlyBr, resolveRealBr } from "./kitlib/readonly-br.ts";
import { observeAuthorClaim, observeWorkingModel } from "./model-ledger.ts";
import { beginVerifyAttempt, finalizeVerifyAttempt, resolveVerifyStateRoot } from "./verify-ledger.ts";
import { SELF_REPLAY_RECEIPT_SCHEMA, acceptanceDigest, writeReceipt } from "./self-replay-receipt.ts";
import type { VerifyAttemptFinish, VerifyAttemptOutcome, VerifyAttemptRef, VerifyFinalEvidence } from "./verify-ledger.ts";
import { resolveOmpIdentity } from "./paths.ts";
import { executedShellCommands } from "./fleet-guard/git.ts";
import { shellTokens } from "./fleet-guard/scratch.ts";

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const CMD = /`([^`]+)`/;
const FIELD_NAME = String.raw`[A-Za-z_][\w.-]*`;
const FIELD_HEAD = String.raw`field\s+(${FIELD_NAME})\s+`;
const FIELD_EXPECTATION = new RegExp(String.raw`^${FIELD_HEAD}((?:<=|>=|<|>|=)\s*\d+)$`, "i");
// Consume a valid field name before looking for prose delimiters; otherwise retain dots
// inside malformed tokens so the judge can reject them instead of matching a prefix. A dot
// followed by a non-space stays in a plain clause too (READBACKPRED1): `data.overall OK` and
// `0.2.167` are whole predicates, while `. ` and a final `.` still end it as prose.
const EXPECTED_CLAUSE = new RegExp(String.raw`^\s*(?:->|expect(?:ed)?:)\s*((?:${FIELD_HEAD}(?=[<>=])|field(?=\s|$))(?:[^;.]|\.(?=[^\s;]))*|[^\s;.](?:[^;.]|\.(?=[^\s;]))*)`, "i");
// Do not silently drop a second output assertion after the prose delimiter.
const ASSERTION_LIKE_SUFFIX = /^(?:JSON\b|[\[{]|\d+\s+(?:pass|fail(?:ures?)?)\b|(?:prints|contains|field|rc|exit)\b|[A-Za-z_][\w.-]*\s*(?:<=|>=|==|!=|=|:|<|>))/i;
// A named value ends at the line boundary or before the next whitespace-separated assignment.
const FIELD_INTEGER = new RegExp(String.raw`^[ \t]*(\d+)(?:$|[\r\n]|[ \t]+(?:$|[\r\n]|${FIELD_NAME}[ \t]*[:=]))`);
// READBACKPRED1: `data.overall OK` / `data.overall = OK` names a dotted JSON field path and its exact value.
const JSON_PATH_PREDICATE = /^([A-Za-z_][\w-]*(?:\.[\w-]+)+)(?:\s*(?:==|=|:)\s*|\s+)(\S.*)$/;
const TAG = /^\[([^\][\[]+)\]/;
const LETTER = /^[a-z]$/;
/** One `- [ ]` checklist line (trimmed); br numbers these for --check-acceptance, tagged or not. */
const CHECKLIST_ITEM = /^- \[([ xX])\] +(.+)$/;
/** CLOSEPASS1: the label on a LIVEREADBACK child, and the placeholder for its id in acts before br creates it. */
export const LIVE_READBACK_LABEL = "live-readback";
/** PRIORART1 (ompkit-dpbsq): the readback child verify files is a bead like any other, and the guard refuses a create without the five lines. */
const LIVE_READBACK_PRIOR_ART = [
	"GOAL: prove on the installed kit the live boxes verify could not run at close, so the verified bead's behavior is read back after install (CLOSEPASS1 ompkit-774u.52); measured by this bead closing through `omp-kit verify --live-readback`.",
	"NATIVE: none applies: this bead is filed by `omp-kit verify` from the verified bead's unticked live boxes; the box commands are the checks.",
	"EXISTING: `omp-kit verify <this bead> --live-readback` already replays and closes it; no other tool does.",
	"DECISION: EXTEND that verb; no new tool.",
	"BEST: run live boxes at close on a disposable installed copy instead of deferring them; not chosen: a close would then need a second install per bead, and the deferral keeps the debt visible.",
].join("\n");
/** Optional legacy kit lane: used only when it is active in the selected tracker. */
export const LANE_PARENT = "ompkit-kup44";
/** Active in the fleet DAG sense: an edge to it counts (two call sites plus the readback lookup keep it in lockstep). */
const activeStatus = (status: string) => status !== "" && status !== "closed" && status !== "tombstone";
const CHILD = "{child}";
/** A box's name in logs and close reasons: its scope letter, else its position. */
const tag = (b: { letter: string | null; index: number }) => `[${b.letter ?? b.index}]`;
/** Phases the verifier understands. Anything else in a tag is unsupported, not a box to skip. */
export const KNOWN_PHASES: Record<string, true> = { build: true, landed: true, live: true, after: true };
/** VERIFYGATE1 (ompkit-1ra0d.137): the reviewer gate verify reports before closing. */
const MIN_REVIEWERS_GATE = "min_reviewers";
/**
 * The exact validation text br prints when the tracker's workflow requires no such gate for the
 * transition. Only this text is ever treated as "gate not required", never any other error.
 */
const GATE_NOT_REQUIRED = `workflow does not require gate '${MIN_REVIEWERS_GATE}' for transition`;

/**
 * Whether the target tracker's workflow requires the min_reviewers gate for closing `bead` from
 * `from`: true when `br gate list` names it on the `from -> closed` edge, false when the list parses
 * and names no such gate, null when the tracker cannot say (an older br, an unreadable answer).
 * A null answer keeps the gate-report act: the exact validation error below still lands the close.
 */
async function minReviewersRequired(repo: string, bead: string, from: string, env: Record<string, string>): Promise<boolean | null> {
	let out: string;
	try {
		const db = env.BEADS_DB ? ["--db", env.BEADS_DB] : [];
		const listed = await run(["br", "gate", "list", bead, "--json", ...db], { cwd: repo, deadline_s: 60, env });
		if (listed.rc !== 0) return null;
		out = text(listed.stdout);
	} catch {
		return null;
	}
	try {
		const doc: unknown = JSON.parse(out);
		const transitions = doc !== null && typeof doc === "object" && "gated_transitions" in doc ? doc.gated_transitions : undefined;
		if (!Array.isArray(transitions)) return null;
		for (const edge of transitions) {
			if (edge === null || typeof edge !== "object" || !("from" in edge) || !("to" in edge) || !("gates" in edge)) continue;
			if (edge.from !== from || edge.to !== "closed" || !Array.isArray(edge.gates)) continue;
			if (edge.gates.some(gate => gate !== null && typeof gate === "object" && "gate" in gate && gate.gate === MIN_REVIEWERS_GATE)) return true;
		}
		return false;
	} catch {
		return null;
	}
}

/** The transition a gate-not-required validation names, or null when the text names none. */
function notRequiredTransition(stderr: string): string | null {
	const marker = `${GATE_NOT_REQUIRED} '`;
	const start = stderr.indexOf(marker);
	if (start < 0) return null;
	const end = stderr.indexOf("'", start + marker.length);
	if (end < 0) return null;
	return stderr.slice(start + marker.length, end);
}

/** Whether this act failure is exactly the gate-not-required validation, never any other error. */
function isGateNotRequiredFailure(argv: string[], stderr: string): boolean {
	const gate = argv.indexOf("--gate");
	return argv.length > 4 && argv[0] === "br" && argv[1] === "gate" && argv[2] === "report"
		&& gate >= 0 && argv[gate + 1] === MIN_REVIEWERS_GATE && stderr.includes(GATE_NOT_REQUIRED);
}

/**
 * VERIFYBG1 (ompkit-1ra0d.258): validate a background verifier identity before any tracker act.
 * Shape first (needs no tracker read): a present identity names all three of label, parent seat
 * and session id, and the label differs from the parent. Author comparison needs the bead row and
 * runs in verifyBead. Every refusal records nothing: no replay and no tracker act ran.
 */
export function validateBackgroundVerifierShape(v: { label: string; parent: string; session: string } | undefined): { ok: true } | { ok: false; code: string; detail: string } {
	if (v === undefined) return { ok: true };
	const label = v.label.trim(), parent = v.parent.trim(), session = v.session.trim();
	const anyPresent = label !== "" || parent !== "" || session !== "";
	if (!anyPresent) return { ok: true };
	if (label === "") return { ok: false, code: "LABEL_REQUIRED", detail: "a background verifier needs its own label; an inherited parent identity with no label is refused" };
	if (parent === "") return { ok: false, code: "PARENT_REQUIRED", detail: "a background verifier needs its parent seat; the recorder must be a registered seat" };
	if (session === "") return { ok: false, code: "SESSION_REQUIRED", detail: "a background verifier needs its session id; rerun with all three of label, parent seat and session id" };
	if (label === parent) return { ok: false, code: "LABEL_IS_PARENT", detail: `background label ${JSON.stringify(label)} must differ from its parent seat` };
	return { ok: true };
}

/** Author half of the background identity check (needs the bead row): label and parent both differ from the author. */
export function validateBackgroundVerifierAuthor(v: { label: string; parent: string; session: string }, author: string | null): { ok: true } | { ok: false; code: string; detail: string } {
	if (author !== null && v.label.trim() !== "" && v.label.trim() === author) return { ok: false, code: "LABEL_IS_AUTHOR", detail: `background label ${JSON.stringify(v.label.trim())} must differ from the author ${JSON.stringify(author)}` };
	if (author !== null && v.parent.trim() !== "" && v.parent.trim() === author) return { ok: false, code: "PARENT_IS_AUTHOR", detail: `parent seat ${JSON.stringify(v.parent.trim())} must differ from the author ${JSON.stringify(author)}` };
	return { ok: true };
}

/**
 * One acceptance box; `line` is the trimmed source line, so a lint can name it and tell a new box from an unchanged one.
 * `item` is its 1-based position among all `- [ ]` checklist lines, tagged or not: the number br's --check-acceptance takes.
 */
export interface Box { index: number; item: number; letter: string | null; checked: boolean; phase: string | null; body: string; line: string }
export interface BoxReplay {
	index: number; letter: string | null; command: string | null; expected: string | null;
	rc: number | null; pass: boolean | null; detail: string;
	output?: { path: string; bytes: number; complete: boolean };
	/** SELFREPLAYGATE1: sha256 of the box's raw stdout followed by stderr; absent when the box did not run. */
	outputSha256?: string;
	execution?: {
		eligible: boolean; attempted: boolean; reused: boolean; resultObserved: boolean; completed: boolean;
		timedOut: boolean; killed: boolean; signal: number | null; truncated: boolean; totalTruncated: boolean;
	};
}
export interface AcceptanceRollback {
	status: "NOT_NEEDED" | "RESTORED" | "ROLLBACK_REFUSED" | "STATE_UNPROVEN";
	detail: string;
}
export interface VerifyResult {
	ok: boolean;
	code: "CLOSED" | "REWORK" | "ACT_FAILED" | "ENVIRONMENT" | "DEPENDENCIES_NOT_LOCKED" | "NON_AUTHOR_REQUIRED" | "AUTHOR_REQUIRED" | "ACCEPTANCE_NOT_REPLAYABLE" | "NOT_IN_REVIEW" | "NOT_LIVE_READBACK" | "TRACKER_UNBOUND" | "EXPORT_FAILED" | "DRY_RUN" | "SELF_REPLAY" | "PENDING" | "NOT_PUBLISHED" | "EXPORT_NOT_BEAD_COMMIT" | "LESSON_INVALID" | "VACUOUS_WITNESS" | "UNKNOWN";
	bead: string;
	export: string;
	replays: BoxReplay[];
	log: string;
	acts: string[][];
	/** SELFREPLAYGATE1: where the --self-replay receipt landed; path null (with the reason) when it could not be written. */
	receipt?: { path: string | null; reason?: string };
	/** FIRSTVERIFY1: attempt-ledger status; native verify result codes remain authoritative. */
	verificationEvidence?: {
		status: "FINALIZED" | "ALREADY_FINALIZED" | "UNAVAILABLE" | "CONFLICT" | "NOT_RECORDED";
		attemptId?: string;
		outcome?: VerifyAttemptOutcome;
		reason?: string;
	};
	/** CLOSEPASS1: the LIVEREADBACK child holding the boxes this close deferred ("{child}" in a dry run). */
	child?: string;
	/** A compensation observation, never proof of an atomic tracker transaction. */
	rollback?: AcceptanceRollback;
}

type ReplayExecution = NonNullable<BoxReplay["execution"]>;
const skippedExecution = (eligible: boolean): ReplayExecution => ({
	eligible, attempted: false, reused: false, resultObserved: false, completed: false,
	timedOut: false, killed: false, signal: null, truncated: false, totalTruncated: false,
});

function replayUncertainty(replay: BoxReplay): string {
	const execution = replay.execution;
	if (execution === undefined) return "EXECUTION_METADATA_UNAVAILABLE";
	const facts: string[] = [];
	if (!execution.attempted && !execution.reused) facts.push("NOT_EXECUTED");
	if (!execution.resultObserved) facts.push("RESULT_UNOBSERVED");
	if (execution.timedOut) facts.push("TIMED_OUT");
	if (execution.killed) facts.push("PROCESS_GROUP_KILLED");
	if (execution.signal !== null) facts.push(`SIGNAL_${execution.signal}`);
	if (execution.truncated) facts.push("OUTPUT_TRUNCATED");
	if (execution.totalTruncated) facts.push("TOTAL_OUTPUT_TRUNCATED");
	if (!execution.completed && !execution.timedOut && !execution.killed && execution.signal === null) facts.push("PROCESS_INCOMPLETE");
	if (replay.pass === null) facts.push("NO_NAMED_VERDICT");
	return facts.length === 0 ? "INCOMPLETE" : facts.join(",");
}

function classifyAttempt(replays: readonly BoxReplay[]): { outcome: VerifyAttemptOutcome; replayed: boolean; reason: string } {
	const required = replays.filter(replay => replay.execution?.eligible);
	const completeFailure = required.find(replay => {
		const execution = replay.execution;
		return replay.pass === false && execution !== undefined && (execution.attempted || execution.reused)
			&& execution.resultObserved && execution.completed && !execution.truncated && !execution.totalTruncated;
	});
	if (completeFailure) return {
		outcome: "FAIL",
		replayed: true,
		reason: `complete named-outcome replay failed ${tag({ letter: completeFailure.letter, index: completeFailure.index })}`,
	};
	const complete = required.length > 0 && required.every(replay => {
		const execution = replay.execution;
		return replay.pass === true && execution !== undefined && (execution.attempted || execution.reused)
			&& execution.resultObserved && execution.completed && !execution.timedOut && !execution.killed
			&& execution.signal === null && !execution.truncated && !execution.totalTruncated;
	});
	if (complete) return { outcome: "PASS", replayed: true, reason: `all ${required.length} eligible named outcomes were replayed completely` };
	const incomplete = required.filter(replay => {
		const execution = replay.execution;
		return replay.pass !== true || execution === undefined || !(execution.attempted || execution.reused)
			|| !execution.resultObserved || !execution.completed || execution.timedOut || execution.killed
			|| execution.signal !== null || execution.truncated || execution.totalTruncated;
	});
	const reason = required.length === 0
		? "no eligible named-outcome replay was executed"
		: `named-outcome replay was incomplete for ${incomplete.map(replay => `${tag({ letter: replay.letter, index: replay.index })} (${replayUncertainty(replay)})`).join("; ")}`;
	return { outcome: "UNJUDGED", replayed: required.some(replay => replay.execution?.attempted === true || replay.execution?.reused === true), reason };
}

export function parseBoxes(acceptance: string): Box[] {
	const out: Box[] = [];
	let item = 0;
	for (const raw of acceptance.split("\n")) {
		const line = raw.trim();
		const head = CHECKLIST_ITEM.exec(line);
		if (!head) continue;
		item += 1;
		let rest = head[2]!.trim();
		const tags: string[] = [];
		let tm: RegExpExecArray | null;
		while ((tm = TAG.exec(rest)) !== null) { tags.push(tm[1]!); rest = rest.slice(tm[0].length).trimStart(); }
		if (tags.length === 0) continue;
		let letter: string | null = null;
		let phase: string | null = null;
		const [first, second, ...extra] = tags;
		if (first !== undefined && LETTER.test(first) && extra.length === 0) {
			letter = first;
			if (second !== undefined) phase = second;
		} else {
			phase = [first, second, ...extra].filter((tag): tag is string => tag !== undefined).join(" ");
		}
		out.push({ index: out.length + 1, item, letter, checked: head[1] !== " ", phase, body: rest, line });
	}
	return out;
}

/** The command a box names: its FIRST backticked span, or null when it names none. */
export function commandOf(body: string): string | null {
	return CMD.exec(body)?.[1] ?? null;
}

/**
 * VACUOUSBOX2 (ompkit-2yhml): the role of one acceptance box's body for the
 * witness gate, judged by its leading word. A witness starts `planted:`; a
 * control states non-regression intent up front (`control:`); anything else
 * (unchanged-neighbour checks, prose obligations) is other. The phase check
 * (only `[build]` boxes can be witnesses) lives with the caller, which owns
 * the parsed Box; this pure function judges the body's leading word only.
 */
export type BoxRole = "witness" | "control" | "other";
export function boxRole(body: string): BoxRole {
	if (/^\s*planted\s*:/i.test(body)) return "witness";
	if (/^\s*control\s*:/i.test(body)) return "control";
	return "other";
}

/**
 * VACUOUSBOX2 (ompkit-2yhml): a witness is a `[build]` box whose body starts
 * `planted:`. Controls (`control:`), unchanged-neighbour checks and
 * `[landed]`/`[live]`/`[after]` boxes are never witnesses and are never
 * replayed at the parent; they often pass there by design.
 */
export function isPlantedWitness(box: Box): boolean {
	return box.phase === "build" && boxRole(box.body) === "witness";
}

/** A control box states its non-regression intent up front; it is never replayed at the parent. */
export function isControlBox(box: Box): boolean {
	return boxRole(box.body) === "control";
}

/**
 * VACUOUSBOX2 (ompkit-2yhml): whether a witness command already runs against
 * the parent tree by construction: through scripts/plant-parent.sh, a
 * `.plant-parent.`/`.plant-absent.` copy path, or an explicit PLANT_PARENT
 * reference. Construction shows intent only, never discrimination: verify
 * judges such a witness from its bound receipt (the export replay's own rc
 * and output, which already ran against the parent) instead of replaying a
 * second time.
 */
export function witnessRunsAgainstParent(command: string): boolean {
	return /(?:plant-parent\.sh|\.plant-(?:parent|absent)\.|PLANT_PARENT)/.test(command);
}

export type WitnessVerdict = "DISCRIMINATING" | "VACUOUS" | "UNJUDGED" | "SKIP";

/** The parent run failed before any test assertion could run: history or config unreadable. */
const PARENT_UNREADABLE = /PLANT_HISTORY_UNREADABLE/i;

/**
 * VACUOUSBOX2 (ompkit-2yhml): evidence that a test assertion actually ran and
 * failed in parent output: a nonzero fail count in a runner summary, an
 * assertion error, a failed TAP plan, or a failure marker. A bare nonzero rc
 * with none of these (usage error, missing binary, empty output) proves no
 * assertion ran and never counts as discrimination.
 */
export function parentShowsTestFailure(out: string): boolean {
	return (
		/\b[1-9]\d*\s+fail(?:ures?|ed)?\b/i.test(out)
		|| /\bfail\s+[1-9]\d*\b/i.test(out)
		|| /\bfail(?:ures?|ed)?\s*[:=]\s*[1-9]/i.test(out)
		|| /\(fail\)/i.test(out)
		|| /AssertionError/.test(out)
		|| /error:\s*expect\(/i.test(out)
		|| /\bnot ok\b/.test(out)
		|| /✗/.test(out)
	);
}

/**
 * VACUOUSBOX2 (ompkit-2yhml): compare a witness's judged outcome at the landed
 * commit with its judged outcome at the resolved parent. VACUOUS names a
 * witness that passes identically at both, so its green replay proves nothing
 * about the change. DISCRIMINATING names a witness whose parent run failed
 * with an observed test assertion while the landed run passes. UNJUDGED names
 * every other pair (no parent evidence, an unreadable parent, a setup error
 * with no assertion, an incomplete run): the caller blocks the close without
 * moving the tracker, never a pass. SKIP names boxes this gate never judges:
 * controls, non-witnesses, and witnesses the export did not pass (the normal
 * fail path already owns those).
 */
export function judgeWitness(
	role: BoxRole,
	landedPass: boolean,
	parent: { pass: boolean | null; rc: number | null; out: string } | null,
): WitnessVerdict {
	if (role !== "witness") return "SKIP";
	if (!landedPass) return "SKIP";
	if (parent === null) return "UNJUDGED";
	if (parent.pass === true) return "VACUOUS";
	if (parent.pass === null) return "UNJUDGED";
	if (parent.rc === 3 || PARENT_UNREADABLE.test(parent.out)) return "UNJUDGED";
	if (parent.rc === 2 || parent.rc === 127) return "UNJUDGED";
	if (parent.rc === null || parent.rc < 0) return "UNJUDGED";
	return parentShowsTestFailure(parent.out) ? "DISCRIMINATING" : "UNJUDGED";
}

/** A path token: absolute, `~`, or `$HOME`/`${HOME}` rooted, starting a word or after `=`/`:`/`(`/a quote. */
const PATH_TOKEN = /(?<=^|[\s'"=:(])(?:(?:~|\$\{HOME\}|\$HOME)(?=[\s/'";|&<>()`]|$)|\/)[^\s'";|&<>()`]*/g;
/** A replacement the shell reads the same bare, single- or double-quoted. */
const SHELL_SAFE = /^[A-Za-z0-9_./+@%,-]+$/;

/** `path` with every existing ancestor's symlinks resolved; the missing tail is kept as written. */
function realOrLexical(path: string): string {
	const tail: string[] = [];
	let at = resolve(path);
	for (;;) {
		if (existsSync(at)) {
			try { return join(realpathSync(at), ...tail.reverse()); } catch { return resolve(path); }
		}
		const up = dirname(at);
		if (up === at) return resolve(path);
		tail.push(basename(at));
		at = up;
	}
}

/**
 * VERIFYABSPATH1 (ompkit-fp72.120.16.267): rewrite every absolute, `~` or `$HOME` path token in `command`
 * that resolves (symlinks followed) inside `repoRoot` to the same relative path under `exportDir`, so the
 * replay runs the exported commit's bytes, never the live tree. Paths outside the repo stay as they are, and
 * so does the repo's `.beads` tracker: it is live state read through the read-only br (REPLAYBR1), not code.
 * A token whose export path is not shell-safe is returned in `unmapped`; its box is not judged.
 */
export function mapRepoPaths(command: string, repoRoot: string, exportDir: string, home: string = homedir()): { command: string; mapped: { token: string; to: string }[]; unmapped: string[] } {
	const root = realOrLexical(repoRoot);
	const mapped: { token: string; to: string }[] = [];
	const unmapped: string[] = [];
	const out = command.replace(PATH_TOKEN, token => {
		const rel = relative(root, realOrLexical(token.replace(/^(?:~|\$\{HOME\}|\$HOME)/, home)));
		if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return token;
		if (rel === ".beads" || rel.startsWith(`.beads${sep}`)) return token;
		const to = rel === "" ? exportDir : join(exportDir, rel);
		if (!SHELL_SAFE.test(to)) { unmapped.push(token); return token; }
		mapped.push({ token, to });
		return to;
	});
	return { command: out, mapped, unmapped };
}

/** Why verify cannot replay a box (REPLAYABLE1); box-lint refuses and reports by the same names. */
export type UnreplayableReason = "unsupported-phase" | "no-command" | "arrow-before-command" | "command-not-followed-by-expected" | "assertion-like-suffix";

type ReplayExpectation =
	| { reason: null | "assertion-like-suffix"; expected: string }
	| { reason: Exclude<UnreplayableReason, "assertion-like-suffix">; expected: null };
/**
 * Why this verb cannot replay one box, or null when it can (REPLAYABLE1 ompkit-fp72.135.3.71).
 * The one judgment verifyBead refuses ACCEPTANCE_NOT_REPLAYABLE by and scripts/box-lint.ts
 * (bead_lint's create and update admission) refuses new boxes by. `[v]` boxes are the caller's to skip.
 */
export function unreplayableReason(box: Box): UnreplayableReason | null {
	return replayExpectation(box).reason;
}

/** A suffix refusal retains the primary clause for independent source lint, never for replay. */
export function replayExpectation(box: Box): ReplayExpectation {
	if (box.phase !== null && KNOWN_PHASES[box.phase] !== true) return { reason: "unsupported-phase", expected: null };
	const span = CMD.exec(box.body);
	if (span === null) return { reason: "no-command", expected: null };
	// An arrow in the obligation text before the command reads as the box's expected outcome to a person
	// and to every earlier copy of this grammar; refuse it so the only arrow is the one after the command.
	// The obligation may still name an arrow quoted as the exact token '->'.
	if (box.body.slice(0, span.index).split("'->'").join("").includes("->")) return { reason: "arrow-before-command", expected: null };
	// The first backticked span is what runs, so it must be the command the box judges: `cmd` -> <expected> or
	// `cmd` expect: <expected>, with a non-empty expected outcome. Quoted obligation text
	// (`br update <id> --status in_review`) or a bare `cmd` -> would otherwise run unjudged.
	return parseExpected(box.body.slice(span.index + span[0].length));
}

/**
 * The expected-outcome clause of a box: the text right after its first backticked span (the command
 * commandOf returns), introduced by `->` or `expect:`; null when that span is not followed by one.
 * An arrow anywhere else in the box is obligation prose, never the expected outcome. An assertion-like
 * suffix after a semicolon is not prose and invalidates the clause rather than being silently dropped.
 */
export function expectedOf(body: string): string | null {
	const span = CMD.exec(body);
	if (span === null) return null;
	const result = parseExpected(body.slice(span.index + span[0].length));
	return result.reason === null ? result.expected : null;
}

function parseExpected(afterCommand: string): ReplayExpectation {
	const m = EXPECTED_CLAUSE.exec(afterCommand);
	if (m === null) return { reason: "command-not-followed-by-expected", expected: null };
	const expected = m[1]!.trim();
	if (expected === "") return { reason: "command-not-followed-by-expected", expected: null };
	const trailing = afterCommand.slice(m[0].length).trimStart();
	if (trailing.startsWith(";")) {
		const suffix = trailing.slice(1).trimStart();
		if (!/^planted\s*:/i.test(suffix) && ASSERTION_LIKE_SUFFIX.test(suffix)) {
			return { reason: "assertion-like-suffix", expected };
		}
	}
	return { reason: null, expected };
}

/**
 * VACUOUSBOX1 (ompkit-3eprr): the runner's own summary says it ran no test. Bun prints ` 0 pass` with no
 * ` N pass` (N > 0) and no failure or error; vitest prints `Tests  ... (N)` with neither a `passed` nor a
 * `failed` count (all skipped or todo). Lines are matched whole, so ` 0 pass` never matches ` 10 pass`.
 * A run that failed ran tests, so it is never vacuous. Returns the summary line, or null.
 */
function vacuousSummary(out: string): string | null {
	const lines = out.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/);
	let zeroPass: string | null = null;
	let ranTests = false;
	for (const line of lines) {
		const bun = /^\s*(\d+)\s+(pass|fail|errors?)\s*$/.exec(line);
		if (bun !== null) {
			if (Number(bun[1]) > 0) ranTests = true;
			else if (bun[2] === "pass" && zeroPass === null) zeroPass = line.trim();
			continue;
		}
		const vitest = /^\s*Tests\s+.*\(\d+\)\s*$/.exec(line);
		if (vitest !== null) {
			if (/\b(?:passed|failed)\b/.test(line)) ranTests = true;
			else if (zeroPass === null) zeroPass = line.trim();
		}
	}
	return ranTests ? null : zeroPass;
}
/** Judge output against the box's named expectation (unreplayableReason guarantees one); a green that ran no test is refused. */
export function judge(expected: string, rc: number | null, out: string): { pass: boolean; detail: string } {
	const verdict = judgeExpectation(expected, rc, out);
	if (!verdict.pass || rc !== 0) return verdict;
	const vacuous = vacuousSummary(out);
	return vacuous === null ? verdict : { pass: false, detail: `VACUOUS_PASS: ${vacuous}` };
}
function judgeExpectation(expected: string, rc: number | null, out: string): { pass: boolean; detail: string } {
	const e = expected.trim();
	if (rc === null || !Number.isInteger(rc) || rc < 0) return { pass: false, detail: `process did not complete with an exit status: ${rc}` };
	let m: RegExpExecArray | null;
	// Count assertions are tokens, not suffixes of other metrics (bun_fail=0).
	// ACCOUNT1 (ompkit-9ilhy, 2026-12-10): `\s+` crossed a newline, so an expectation of `3 pass` matched a
	// run that printed `0 pass` and then a line beginning `3 filtered out` - the judge read a summary the
	// run never wrote and a bead went into review on it. A count and its word are one summary token; only
	// spaces and tabs may separate them. Reproduced against the old regex: " 0 pass\n 3 filtered out" and
	// " 2 pass\n 3 filtered out" both satisfied `3 pass`.
	const counts = (kind: "pass" | "fail", count: string) =>
		new RegExp(`(?<![\\w.])(?:${count}[ \\t]+${kind === "fail" ? "fail(?:ures?)?" : "pass"}|${kind === "fail" ? "fail(?:ures?)?" : "pass"}(?:[ \\t]+|[ \\t]*=[ \\t]*)${count})(?![\\w]|\\.\\d)`, "i").test(out);
	// ZEROFAILSILENT1 (ompkit-rwx50): a checker whose success output is silence plus rc 0 (a pass/fail linter)
	// cannot print the literal `0 fail`, so a zero-fail expectation is also satisfied by a successful run that
	// printed nothing. Non-empty output (a summary, prose, an error) must still match the literal expectation,
	// and a non-zero count still requires its literal summary.
	const silentZero = out.trim() === "";
	// Test titles may mention failed-case counts. Only summary lines or named metric assignments conflict.
	const nonzeroFailures = out.split(/\r?\n/).some(line => {
		const summary = /^(?:[#ℹ]\s*)?(?:(?:\d+\s+pass|pass\s+\d+)\s+)?(?:(\d+)\s+fail(?:ures?)?|fail(?:ures?)?(?:\s+|\s*=\s*)(\d+))$/i.exec(line.trim());
		if (summary !== null && Number(summary[1] ?? summary[2]) !== 0) return true;
		for (const assignment of line.matchAll(/(?<![\w.])fail(?:ures?)?\s*=\s*(\d+)(?![\w]|\.\d)/gi)) {
			if (Number(assignment[1]) !== 0) return true;
		}
		return false;
	});
	// Expected failures name their status as well as their output.
	if ((m = /^(?:rc|exit)\s+(\d+)\s+and\s+((?:prints|contains)\s+.+)$/i.exec(e))) {
		if (rc !== Number(m[1])) return { pass: false, detail: `rc ${rc}, expected ${m[1]}` };
		const output = judgeExpectation(m[2]!, 0, out);
		return { pass: output.pass, detail: `rc ${rc}; ${output.detail}` };
	}
	// VERIFYEXPECTHEAD1 (ompkit-1ra0d.164): a structured head followed by `:` and prose
	// (`0 fail: what it proves`) judges the head only; the prose is the box's
	// description, never literal output. `prints`/`contains` keeps its literal
	// behavior (a needle like `prints "status: ok"` must keep working), so the
	// head strip runs after the prints branch below matches the full clause.
	// Zero-failure summaries require rc 0, including combined pass/fail expectations.
	// VERIFYFAILURESHEAD1 (ompkit-1ra0d.219): turnline selftests summarize as
	// `N failures` / `N failure`, never `N fail`; judge those heads the same way.
	// Node reports `pass N` / `fail N`; Bun reports `N pass` / `N fail`.
	const hm = /^(?:rc\s+[0-9]+|exit\s+[0-9]+|[0-9]+\s+pass(?:\s+[0-9]+\s+fail(?:ures?)?)?|[0-9]+\s+fail(?:ures?)?)\s*:(?=\s*\S)/i.exec(e);
	const exp = hm !== null ? e.slice(0, hm[0].length - 1).trim() : e;
	if ((m = /^rc\s+(\d+)$/i.exec(exp)) || (m = /^exit\s+(\d+)$/i.exec(exp))) return { pass: rc === Number(m[1]), detail: `rc ${rc}, expected ${m[1]}` };
	if ((m = /^(\d+)\s+pass(?:\s+(\d+)\s+fail(?:ures?)?)?$/i.exec(exp))) {
		const pass = counts("pass", m[1]!)
			&& (m[2] === undefined ? rc === 0 : (counts("fail", m[2])
				&& (Number(m[2]) === 0 ? rc === 0 : rc > 0)))
			&& (m[2] !== undefined && Number(m[2]) !== 0 || !nonzeroFailures);
		return { pass, detail: `summary ${m[1]} pass${m[2] !== undefined ? ` ${m[2]} fail` : ""}: ${pass ? "found" : "not found"}` };
	}
	if ((m = /^(\d+)\s+fail(?:ures?)?$/i.exec(exp)) || (m = /^fail(?:ures?)?\s*=\s*(\d+)$/i.exec(exp))) {
		const n = Number(m[1]);
		if (n === 0 && rc === 0 && silentZero) return { pass: true, detail: "silent rc 0: empty output satisfies 0 fail" };
		const pass = counts("fail", m[1]!) && (n === 0 ? rc === 0 && !nonzeroFailures : rc > 0);
		return { pass, detail: `summary ${m[1]} fail: ${pass ? "found" : "not found"}` };
	}
	// Output predicates are positive contracts; a matching fragment cannot excuse failed execution.
	if (rc !== 0) return { pass: false, detail: `rc ${rc}, positive output expectation requires rc 0` };
	// Explicit field selection projects one named assignment before numeric comparison.
	if ((m = FIELD_EXPECTATION.exec(exp))) {
		const name = m[1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const fields = [...out.matchAll(new RegExp(`(?<![\\w.-])${name}\\s*[:=]`, "g"))];
		if (fields.length !== 1) return { pass: false, detail: `field ${m[1]} must select exactly one unsigned integer` };
		const field = fields[0]!;
		const integer = FIELD_INTEGER.exec(out.slice(field.index! + field[0].length));
		if (integer === null) return { pass: false, detail: `field ${m[1]} is not an unsigned integer` };
		return judgeExpectation(m[2]!, rc, integer[1]!);
	}
	// The `field` keyword reserves numeric syntax; malformed clauses are never literal needles.
	if (/^field(?:\s|$)/i.test(exp)) return { pass: false, detail: `invalid named-field expectation ${JSON.stringify(exp)}; expected field NAME OP UNSIGNED_INTEGER` };
	// READBACKPRED1: a dotted field path with a value judges that exact JSON field, never a substring of the envelope.
	if ((m = JSON_PATH_PREDICATE.exec(exp))) {
		const doc = jsonDocument(out);
		if (doc !== null) {
			let cursor: unknown = doc;
			for (const key of m[1]!.split(".")) {
				cursor = cursor !== null && typeof cursor === "object" && Object.prototype.hasOwnProperty.call(cursor, key) ? (cursor as Record<string, unknown>)[key] : undefined;
				if (cursor === undefined) return { pass: false, detail: `JSON field ${m[1]} is missing` };
			}
			if (cursor !== null && typeof cursor === "object") return { pass: false, detail: `JSON field ${m[1]} is not a scalar` };
			const want = m[2]!.trim().replace(/^["'`]|["'`]$/g, "");
			return { pass: String(cursor) === want, detail: `JSON field ${m[1]} is ${JSON.stringify(cursor)}, expected ${JSON.stringify(want)}` };
		}
	}
	// Numeric payloads must have exactly one unsigned integer. Project mixed metrics first.
	const numeric = /^(?:prints\s+(?:a\s+)?(?:count|number)(?:\s+(above|below|over|under)\s+(\d+))?|(<=|>=|<|>|=)\s*(\d+))$/i.exec(exp);
	if (numeric !== null) {
		const integer = /(?:^|[^0-9A-Za-z_.+-])(\d+)(?![0-9A-Za-z_.])/.exec(out);
		if (integer === null || out.match(/\d+/g)?.length !== 1) return { pass: false, detail: "output must contain exactly one unambiguous unsigned integer" };
		const value = Number(integer[1]);
		if (!Number.isSafeInteger(value)) return { pass: false, detail: "output integer exceeds safe precision" };
		const word = numeric[1]?.toLowerCase();
		const op = word === "above" || word === "over" ? ">" : word === "below" || word === "under" ? "<" : numeric[3];
		const bound = Number(numeric[2] ?? numeric[4]);
		if (op !== undefined && !Number.isSafeInteger(bound)) return { pass: false, detail: "numeric bound exceeds safe precision" };
		const pass = op === undefined ? true
			: op === "<=" ? value <= bound : op === ">=" ? value >= bound : op === "<" ? value < bound : op === ">" ? value > bound : value === bound;
		return { pass, detail: op === undefined ? `output prints integer ${value}` : `integer ${value} ${pass ? "meets" : "fails"} ${op} ${bound}` };
	}
	if ((m = /^(?:prints|contains)\s+(.+)$/i.exec(e))) {
		const needle = m[1]!.replace(/^["'`]|["'`]$/g, "");
		// A count needle keeps count semantics, including whole-token and conflict checks.
		const failureCount = /^(?:(\d+)\s+fail(?:ures?)?|fail(?:ures?)?\s*=\s*(\d+))$/i.exec(needle);
		if (failureCount !== null) {
			const count = failureCount[1] ?? failureCount[2]!;
			if (Number(count) === 0 && silentZero) return { pass: true, detail: "silent rc 0: empty output satisfies 0 fail" };
			const pass = counts("fail", count) && (Number(count) !== 0 || !nonzeroFailures);
			return { pass, detail: `summary ${count} fail: ${pass ? "found" : "not found"}` };
		}
		return { pass: out.includes(needle), detail: `output ${out.includes(needle) ? "contains" : "lacks"} ${JSON.stringify(needle)}` };
	}
	return { pass: out.includes(e), detail: `output ${out.includes(e) ? "contains" : "lacks"} ${JSON.stringify(e)}` };
}
/** The JSON object or array in command output: the whole text, else the first line-start `{`/`[` that parses through the end. */
function jsonDocument(out: string): object | null {
	const parse = (candidate: string): object | null => {
		try {
			const value: unknown = JSON.parse(candidate);
			return value !== null && typeof value === "object" ? value : null;
		} catch { return null; }
	};
	const whole = parse(out.trim());
	if (whole !== null) return whole;
	const lines = out.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		if (!/^\s*[{[]/.test(lines[i]!)) continue;
		const found = parse(lines.slice(i).join("\n"));
		if (found !== null) return found;
	}
	return null;
}
/**
 * SELMATCH1 (ompkit-v8a2x): a box whose command filters by test name and whose filtered run matched
 * nothing is a stale acceptance selector, not a behavioural failure. Bun prints
 * `error: regex "X" matched 0 tests. Searched N file(s)`; unittest prints `Ran 0 tests`. Naming it at
 * replay time is the difference between "the code is wrong" and "re-spec the box": five beads reached
 * rework on 2026-12-18 for exactly this (ompkit-syw53, e7xq3.1, h3pto.43, 3ze6a, r7ke4).
 * PLANT_SELECTOR_NOOP=1 is the planted negative: it disables the detection so the regression reddens.
 */
/** The first test file the command names: bun/jest spec files and Python suites both end in a path token. */
const SELECTOR_COMMAND_FILE = /(?:^|\s)((?:\.\/)?[\w@./-]+\.(?:test|spec)\.[cm]?[jt]sx?|(?:\.\/)?[\w@./-]+\.py)(?=\s|$)/;
export function commandTestFile(command: string): string | undefined {
	const match = SELECTOR_COMMAND_FILE.exec(command);
	return match?.[1] === undefined ? undefined : match[1].replace(/^\.\//, "");
}
/** Static test names a file declares, bounded: bun/jest `test("...")` and unittest `def test_...` only. */
export function fileTestNames(file: string, root?: string, limit = 8): { names: string[]; readable: boolean; total: number } {
	let body: string;
	try {
		body = readFileSync(resolve(root ?? process.cwd(), file), "utf8");
	} catch {
		return { names: [], readable: false, total: 0 };
	}
	const seen = new Set<string>();
	for (const pattern of [/\b(?:test|it)\s*\(\s*["'`]([^"'`\n]{1,120})["'`]/g, /^\s*def\s+(test_[A-Za-z0-9_]+)\s*\(/gm]) {
		for (const match of body.matchAll(pattern)) {
			if (match[1] !== undefined) seen.add(match[1]);
		}
	}
	const all = [...seen];
	return { names: all.slice(0, limit), readable: true, total: all.length };
}
export function selectorMiss(command: string, out: string, root?: string): string | null {
	if (process.env.PLANT_SELECTOR_NOOP === "1") return null;
	const filtered = /(?:^|\s)(?:-t|--test-name-pattern)(?:[=\s])/.test(command) || /(?:^|\s)-k(?:[=\s])/.test(command);
	if (!filtered) return null;
	const bun = /error: regex "([^"]+)" matched 0 tests/i.exec(out);
	const pythonZero = /Ran 0 tests\b/.test(out);
	if (bun === null && !pythonZero) return null;
	let selector: string | null = null;
	if (bun !== null) {
		selector = JSON.stringify(bun[1]);
	} else {
		const k = /(?:^|\s)-k[=\s]+("[^"]*"|'[^']*'|\S+)/.exec(command);
		selector = k === null ? null : k[1]!;
	}
	const runner = bun !== null ? "matched 0 tests" : "Ran 0 tests";
	// REWORK #185992: quote the command's test file and its real test names (bounded list) so the re-spec is copy-paste.
	const file = commandTestFile(command);
	let target = " - re-spec the selector to a test this file has";
	if (file !== undefined) {
		const { names, readable, total } = fileTestNames(file, root);
		if (names.length > 0) {
			const more = total > names.length ? `, +${total - names.length} more` : "";
			target = ` in ${file} - this file has: ${names.map((name) => JSON.stringify(name)).join(", ")}${more}; re-spec the selector to one of them`;
		} else {
			target = ` in ${file} (${readable ? "no test names could be listed statically" : "the file could not be read here"}) - re-spec the selector to a test this file has`;
		}
	}
	return `SELECTOR_MATCHED_NOTHING: the box's ${selector === null ? "name filter" : `test filter ${selector}`} matched no test (runner: "${runner}")${target}`;
}
/** A verdict cannot outlive incomplete execution or incomplete captured evidence. */
export function judgeReplay(expected: string, result: Pick<RunResult, "rc" | "timed_out" | "killed" | "truncated" | "total_truncated">, out: string, command?: string, root?: string): { pass: boolean; detail: string } {
	if (result.truncated || result.total_truncated) return { pass: false, detail: `OUTPUT_LIMIT: capture exceeded ${REPLAY_STREAM_BYTES} bytes per stream; full output unavailable` };
	if (result.rc === null || result.rc < 0 || result.timed_out || result.killed) return { pass: false, detail: `EXECUTION_INCOMPLETE: rc ${result.rc}, timed_out ${result.timed_out}, killed ${result.killed}` };
	const verdict = judge(expected, result.rc, out);
	const miss = command === undefined ? null : selectorMiss(command, out, root);
	return miss === null ? verdict : { pass: false, detail: miss };
}
/** Bounded child-output excerpt for a failed replay, so a future failure carries its own evidence. Passes keep the detail byte-identical. */
const CHILD_HEAD = 1000;
const CHILD_TAIL = 3000;
/** Preserve the existing 4 MiB/stream capture budget: at most 8 MiB of raw evidence per failed box.
 * Boundary proof: VERIFYENV1 product tests measure both streams at the cap and an over-cap refusal. */
const REPLAY_STREAM_BYTES = 4 * 1024 * 1024;
function childExcerpt(rc: number | null, timedOut: boolean, out: string): string {
	const total = out.length;
	if (total === 0) return `; child rc ${rc}${timedOut ? " TIMEOUT" : ""}: no stdout/stderr captured`;
	const head = out.slice(0, CHILD_HEAD);
	const tail = total > CHILD_HEAD + CHILD_TAIL ? out.slice(-CHILD_TAIL) : out.slice(CHILD_HEAD);
	const omitted = total - head.length - tail.length;
	return `; child rc ${rc}${timedOut ? " TIMEOUT" : ""} ${total} chars: ${head}${omitted > 0 ? `...[${omitted} chars omitted]...${tail}` : tail}`;
}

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
	const observed = out.split(/\r?\n/).map(line => line.trim()).find(line => line !== "") ?? "";
	if (observed === "") throw new Error("BOXRECORD_NO_OUTPUT: the command printed nothing; no box is recorded from empty output");
	if (opts.expectedText !== undefined && !out.includes(opts.expectedText)) {
		throw new Error(`BOXRECORD_REFUSED: expected text ${JSON.stringify(opts.expectedText)} was never printed; the box is refused, not written`);
	}
	const expected = `rc ${result.rc} and prints "${observed}"`;
	return { command, rc: result.rc, observed, out, expected, box: `\`${command}\` -> ${expected}` };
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

const OMP_IDENTITY_KEYS = ["OMP_PATH", "OMP_BIN", "OMP", "OMP_SRC"];

/** Require both the child's diagnostic and an independently invalid identity; arbitrary ENOENT is a product failure. */
function ompEnvironmentFailure(out: string, env: Record<string, string>): string | null {
	// Mixed failures are not environment-only: preserve an actual Node/Bun assertion as REWORK.
	if (out.includes("AssertionError") || out.includes("error: expect(")) return null;
	if (!out.includes("omp executable not found on PATH") && !OMP_IDENTITY_KEYS.some(key => env[key] && out.includes(`${key} `))) return null;
	try {
		resolveOmpIdentity(env);
	} catch (error) {
		if (!(error instanceof Error)) return null;
		const message = error.message;
		const identityDiagnostic = message === "omp executable not found on PATH"
			|| OMP_IDENTITY_KEYS.some(key => env[key] && message.startsWith(`${key} `));
		if (identityDiagnostic && out.includes(message)) return message;
	}
	return null;
}
/**
 * VERIFYDEPS1 (ompkit-1ra0d.154): the export has no node_modules, so every JS box fails with
 * Cannot find package. Provision dependencies from the export's own lockfiles before replaying:
 * for each directory holding a lockfile that a box's cwd is in or under, install frozen from
 * that lockfile (never resolve outside it). A missing or out-of-date lockfile is the named
 * refusal DEPENDENCIES_NOT_LOCKED, never a silent pass. The working repo's node_modules is
 * never copied: that would replay against unverified bytes.
 *
 * Scripts run as the package manager does by default (no --ignore-scripts): the replay already
 * executes the project's own code from the same commit, so install scripts are the same trust
 * domain, and native deps (esbuild, sentry-cli) need their postinstall builds. Because install
 * scripts run, the install step gets a scrubbed env: any *TOKEN*, any *_AUTH*, and npm registry
 * auth config never reach it (HOME and the package-manager cache dirs stay, so offline
 * --prefer-offline installs still hit the user's cache). Installs are offline-first from the
 * user's package cache where the tool supports it (--prefer-offline for npm/pnpm/yarn; bun
 * consults its cache automatically), falling back to the registry. pnpm gets --store-dir pointed
 * at the user's own store (`pnpm store path` from $HOME), so it never invents a project-local
 * `.pnpm-store` in the tree under test. After a successful install
 * the dir's node_modules/.bin fronts the replay PATH, so bare runner binaries (`vitest run`)
 * resolve the lockfile-pinned binary, never a caller-global one. NODE_PATH and NODE_OPTIONS
 * are stripped from the replay env so the working repo's closure cannot leak in either.
 */
const JS_RUNTIME = /\b(bun|node|npm|pnpm|yarn|npx|bunx|corepack|deno|tsc|tsx|ts-node|vitest|jest|mocha)\b/;
interface LockKind { file: string; argv: string[] }
function lockKind(dir: string): LockKind | null {
	if (existsSync(join(dir, "bun.lockb"))) return { file: "bun.lockb", argv: ["bun", "install", "--frozen-lockfile"] };
	if (existsSync(join(dir, "bun.lock"))) return { file: "bun.lock", argv: ["bun", "install", "--frozen-lockfile"] };
	if (existsSync(join(dir, "package-lock.json"))) return { file: "package-lock.json", argv: ["npm", "ci", "--prefer-offline", "--no-audit", "--no-fund"] };
	if (existsSync(join(dir, "pnpm-lock.yaml"))) return { file: "pnpm-lock.yaml", argv: ["pnpm", "install", "--frozen-lockfile", "--prefer-offline"] };
	if (existsSync(join(dir, "yarn.lock"))) {
		let managed = false;
		let modern = existsSync(join(dir, ".yarnrc.yml"));
		try {
			const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { packageManager?: unknown };
			const declared = manifest.packageManager;
			if (typeof declared === "string" && declared.startsWith("yarn@")) {
				managed = true;
				modern ||= Number.parseInt(declared.slice(5), 10) >= 2;
			}
		} catch { /* The package manager reports a missing or invalid manifest. */ }
		const argv = managed ? ["corepack", "yarn", "install"] : ["yarn", "install"];
		if (modern) argv.push("--immutable");
		else argv.push("--frozen-lockfile", "--prefer-offline");
		return { file: "yarn.lock", argv };
	}
	if (existsSync(join(dir, "deno.lock"))) return { file: "deno.lock", argv: ["deno", "install", "--frozen"] };
	return null;
}
/** A box that invokes the deno toolchain (as opposed to a node box that merely runs near deno files). */
const DENO = /\bdeno\b/;
/** Resolve leading shell cwd changes and npm's literal package-directory option. */
function boxCwd(command: string, exportDir: string): string | null {
	let cwd = exportDir;
	let rest = command;
	for (let i = 0; i < 50 && rest !== ""; i++) {
		const m = /^\s*cd\s+("[^"]+"|'[^']+'|\S+)\s*&&\s*/.exec(rest);
		if (m === null) break;
		let target = m[1]!;
		if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) target = target.slice(1, -1);
		if (target !== "") cwd = isAbsolute(target) ? target : resolve(cwd, target);
		rest = rest.slice(m[0].length);
	}
	if (!rest.includes("--prefix") && !rest.includes("-C")) return cwd;
	const inspection = executedShellCommands(rest);
	if ("refusal" in inspection) return null;
	const argv = inspection.commands[0]?.argv;
	if (!argv || argv[0]?.expanded || basename(argv[0]?.text ?? "") !== "npm") return cwd;
	let target = cwd;
	for (let i = 1; i < argv.length; i++) {
		const option = argv[i]!;
		if (option.text === "--") break;
		let value: string;
		if (option.text === "--prefix" || option.text === "-C") {
			const operand = argv[++i];
			if (!operand || operand.expanded) return null;
			value = operand.text;
		} else if (option.text.startsWith("--prefix=")) {
			if (option.expanded) return null;
			value = option.text.slice(9);
		} else continue;
		target = resolve(cwd, value);
	}
	return target;
}
type ProvisionOutcome = { ok: true } | { ok: false; detail: string };
/** Env keys that must never reach a dependency install. Installs run install scripts, so caller
 * credentials (any *TOKEN*, any *_AUTH*, npm registry auth config) would be visible to the
 * project's own postinstall code. Kept: HOME and the package-manager cache dirs, so offline
 * (--prefer-offline) installs still hit the user's package cache. Scrubbed for installs only;
 * the replay itself keeps the caller's env (minus the tracker/git bindings replayBase strips). */
function isInstallSecret(key: string): boolean {
	if (key.includes("TOKEN")) return true;
	if (/(?:^|_)AUTH(?:$|_)/.test(key)) return true;
	return /^npm_config_/i.test(key) && /auth/i.test(key);
}
/**
 * The user's own pnpm store, resolved the way pnpm itself resolves it for the user, never the
 * project: `pnpm store path` run from $HOME. pnpm invents a project-local `.pnpm-store` when the
 * export sits on a different filesystem than its default store, dropping a large untracked
 * store into the tree under test; pinning --store-dir to the user's store prevents that.
 * Null on any failure (missing pnpm included): the install then runs without --store-dir,
 * fail-closed downstream as before.
 */
async function pnpmStoreDir(env: Record<string, string>): Promise<string | null> {
	let result: RunResult;
	try {
		result = await run(["pnpm", "store", "path"], { cwd: env.HOME ?? homedir(), deadline_s: 60, env, max_output_bytes: 64 * 1024 });
	} catch {
		return null;
	}
	if (result.rc !== 0 || result.truncated || result.total_truncated) return null;
	const dir = text(result.stdout).trim();
	if (dir === "" || dir.includes("\n") || !isAbsolute(dir)) return null;
	return dir;
}
async function installLockedDeps(lockDir: string, lock: LockKind, env: Record<string, string>, log: string[]): Promise<ProvisionOutcome> {
	// Load-scaled deadline: room for a cold cache on a busy machine, bounded so a hung
	// registry cannot stall the close past the box budget.
	let cpus = 4;
	try { cpus = Math.max(1, availableParallelism()); } catch { /* keep default */ }
	const deadline = Math.min(900, 180 + 60 * cpus);
	const started = Date.now();
	const installEnv: Record<string, string> = {};
	let scrubbed = 0;
	for (const [key, value] of Object.entries(env)) {
		if (isInstallSecret(key)) { scrubbed += 1; continue; }
		installEnv[key] = value;
	}
	let argv = lock.argv;
	if (lock.file === "pnpm-lock.yaml") {
		const store = await pnpmStoreDir(installEnv);
		if (store !== null) {
			argv = [...argv, "--store-dir", store];
			log.push(`deps pinned pnpm --store-dir ${store}`);
		}
	}
	let result: RunResult;
	try {
		result = await run(argv, { cwd: lockDir, deadline_s: deadline, env: installEnv, max_output_bytes: 4 * 1024 * 1024 });
	} catch (error) {
		const detail = `environment prerequisite unmet: dependency install cannot run ${argv.join(" ")} in ${lockDir}: ${(error as Error).message.slice(0, 200)}`;
		log.push(`deps ${detail}`);
		return { ok: false, detail };
	}
	const out = text(result.stdout) + text(result.stderr);
	const elapsed = Date.now() - started;
	log.push(`deps ${argv.join(" ")} in ${lockDir} rc ${result.rc} (${elapsed} ms, ${scrubbed} secret env vars scrubbed): ${out.replace(/\n/g, " | ").slice(-1500)}`);
	if (result.rc === 0) return { ok: true };
	// Frozen installs fail closed on a stale lock (npm "ci can only", pnpm ERR_PNPM_OUTDATED_LOCKFILE,
	// bun/yarn frozen mismatches, deno "lockfile is out of date"): the project must commit an
	// up-to-date lockfile, not resolve past it.
	if (
		/lockfile|frozen|outdated|out-of-date|up-to-date|needs update|npm ci can only/i.test(out) ||
		out.includes("can only install packages when your package.json")
	) {
		return { ok: false, detail: `DEPENDENCIES_NOT_LOCKED: ${lock.file} in ${lockDir} is missing or out of date (install rc ${result.rc}); commit an up-to-date lockfile, never resolve outside it` };
	}
	return { ok: false, detail: `environment prerequisite unmet: dependency install failed in ${lockDir} (rc ${result.rc}): ${out.slice(-500).replace(/\n/g, " | ")}` };
}
/**
 * EXPORTCFSENV1 (ompkit-m3nny): a frozen install that exits 0 has not shown that the lockfile's closure is on disk (a
 * cached or partial store, a package manager that skipped an entry). Every package the lock pins for an importer must be
 * materialized where the importer resolves it, or the box runs against a closure nobody pinned. Null when the lock kind
 * has no checker here (bun, yarn, deno): the log says the closure is unchecked. Optional dependencies are skipped,
 * because the package managers omit them by platform, and so are development dependencies when the install omitted
 * them (`omitDev`). For npm this is every `packages` path, transitive ones included; for pnpm it is each importer's
 * direct dependencies (the transitive store layout is pnpm's own).
 */
export function lockClosureGaps(lockDir: string, lockFile: string, omitDev = false): string[] | null {
	try {
		if (lockFile === "pnpm-lock.yaml") {
			const lock = Bun.YAML.parse(readFileSync(join(lockDir, lockFile), "utf8")) as Record<string, unknown> | null;
			const importers = (lock?.importers ?? { ".": lock ?? {} }) as Record<string, Record<string, unknown> | null>;
			const gaps: string[] = [];
			for (const [importer, entry] of Object.entries(importers)) {
				for (const key of omitDev ? ["dependencies"] : ["dependencies", "devDependencies"]) {
					const deps = entry?.[key];
					if (deps === null || typeof deps !== "object") continue;
					for (const name of Object.keys(deps)) if (!existsSync(join(lockDir, importer, "node_modules", name))) gaps.push(`${importer}:${name}`);
				}
			}
			return gaps;
		}
		if (lockFile === "package-lock.json") {
			const lock = JSON.parse(readFileSync(join(lockDir, lockFile), "utf8")) as { packages?: Record<string, { optional?: boolean; dev?: boolean } | null> };
			if (lock.packages === undefined) return null;
			return Object.entries(lock.packages)
				.filter(([path, meta]) => path.includes("node_modules/") && meta?.optional !== true && !(omitDev && meta?.dev === true) && !existsSync(join(lockDir, path)))
				.map(([path]) => path);
		}
	} catch (error) {
		return [`${lockFile} could not be read for the closure check: ${(error as Error).message.slice(0, 120)}`];
	}
	return null;
}

/**
 * Whether the frozen install skipped development dependencies, so the closure check must not demand them. npm skips
 * them under NODE_ENV=production, production=true or an omit list naming dev; pnpm only under its production setting,
 * never from NODE_ENV.
 */
export function installOmitsDev(lockFile: string, env: Record<string, string | undefined>): boolean {
	const production = env.npm_config_production === "true" || env.NPM_CONFIG_PRODUCTION === "true";
	if (lockFile === "pnpm-lock.yaml") return production || env.pnpm_config_production === "true";
	return production || env.NODE_ENV === "production" || /(?:^|[\s,])dev(?:$|[\s,])/.test(env.npm_config_omit ?? env.NPM_CONFIG_OMIT ?? "");
}

function checkLockClosure(lockDir: string, lock: LockKind, env: Record<string, string>, log: string[]): ProvisionOutcome {
	const gaps = lockClosureGaps(lockDir, lock.file, installOmitsDev(lock.file, env));
	if (gaps === null) {
		log.push(`deps closure unchecked for ${lock.file} in ${lockDir}: no closure checker for this lock kind`);
		return { ok: true };
	}
	if (gaps.length === 0) {
		log.push(`deps closure complete: every package ${lock.file} pins in ${lockDir} is materialized`);
		return { ok: true };
	}
	const detail = `environment prerequisite unmet: DEPENDENCY_CLOSURE_INCOMPLETE: the frozen install in ${lockDir} exited 0 but ${gaps.length} package(s) ${lock.file} pins are absent: ${gaps.slice(0, 10).join(", ")}${gaps.length > 10 ? ", ..." : ""}`;
	log.push(`deps ${detail}`);
	return { ok: false, detail };
}

/**
 * After a successful install, resolve bare runner binaries (`vitest run`) to the lockfile-pinned
 * one, never a caller-global one: accumulate the provisioned dir's node_modules/.bin at the front
 * of the replay PATH (deduped, so the per-dir cache keeps it fronted once; deno installs have no
 * .bin, so the missing dir is a no-op).
 */
function prependProvisionedBin(lockDir: string, env: Record<string, string>, log: string[]): void {
	const bin = join(lockDir, "node_modules", ".bin");
	if (!existsSync(bin)) return;
	const paths = (env.PATH ?? "").split(delimiter);
	if (paths.includes(bin)) return;
	env.PATH = [bin, ...paths].join(delimiter);
	log.push(`deps prepended ${bin} to the replay PATH`);
}
/**
 * VERIFYNODEPS1 (ompkit-1ra0d.172): only a package.json that declares dependencies needs a lockfile.
 * A manifest with no dependency map (the kit's own repo) has nothing to resolve, so its boxes run as before.
 * An unreadable or unparsable manifest counts as declaring them: it cannot be proven dependency-free.
 */
export function declaresDependencies(path: string): boolean {
	if (!existsSync(path)) return false;
	try {
		const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((key) => {
			const map = manifest[key];
			return map !== null && typeof map === "object" && Object.keys(map).length > 0;
		});
	} catch {
		return true;
	}
}

/**
 * Ensure one box command's JS dependencies are provisioned. Null: no JS runtime involved, so
 * nothing to do. Otherwise every lockfile dir from the box cwd up to the export root, installed
 * root first and once per directory (cache), so the nearest dir's .bin ends up first on PATH
 * (VERIFYDEPSWALK1 ompkit-1ra0d.188: a workspace package with its own lockfile still needs the
 * root install for its file:/workspace dependencies). A package.json with no covering lockfile
 * is the named refusal, as is a deno box in a deno project (deno.json/deno.jsonc) with no
 * deno.lock: without the lockfile deno would resolve against the global cache and registry, unpinned.
 */
export async function ensureBoxDeps(command: string, exportDir: string, env: Record<string, string>, log: string[], cache: Map<string, ProvisionOutcome>): Promise<ProvisionOutcome | null> {
	if (!JS_RUNTIME.test(command)) return null;
	const cwd = boxCwd(command, exportDir);
	if (cwd === null) return { ok: false, detail: "environment prerequisite unmet: the dependency command directory is not literal and inspectable" };
	const rel = relative(exportDir, cwd);
	if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
		return { ok: false, detail: `environment prerequisite unmet: dependency directory ${cwd} is outside the exact export` };
	let dir = cwd;
	let hasPackageJson = false;
	let hasDenoConfig = false;
	const lockDirs: { dir: string; lock: LockKind }[] = [];
	for (;;) {
		if (declaresDependencies(join(dir, "package.json"))) hasPackageJson = true;
		if (existsSync(join(dir, "deno.json")) || existsSync(join(dir, "deno.jsonc"))) hasDenoConfig = true;
		const lock = lockKind(dir);
		if (lock !== null) lockDirs.push({ dir, lock });
		if (dir === exportDir) break;
		const up = dirname(dir);
		if (up === dir || up.length < exportDir.length) break;
		dir = up;
	}
	if (lockDirs.length > 0) {
		for (const { dir: lockDir, lock } of lockDirs.reverse()) {
			const hit = cache.get(lockDir);
			if (hit !== undefined && !hit.ok) return hit;
			if (hit === undefined) {
				let outcome = await installLockedDeps(lockDir, lock, env, log);
				if (outcome.ok) outcome = checkLockClosure(lockDir, lock, env, log);
				cache.set(lockDir, outcome);
				if (!outcome.ok) return outcome;
			}
			prependProvisionedBin(lockDir, env, log);
		}
		return null;
	}
	if (DENO.test(command) && hasDenoConfig) return { ok: false, detail: `DEPENDENCIES_NOT_LOCKED: no deno.lock covers ${cwd}; commit one, never resolve outside it` };
	if (!hasPackageJson) return null;
	return { ok: false, detail: `DEPENDENCIES_NOT_LOCKED: no lockfile (bun.lock/bun.lockb, package-lock.json, pnpm-lock.yaml, yarn.lock, deno.lock) covers ${cwd}; commit one, never resolve outside it` };
}

/** `laneParent` overrides LANE_PARENT (a tracker without the omp-kit lane, such as a fixture).
 * VERIFYXREPO1 (ompkit-haadl): `trackerRepo` decouples bead resolution from the export repo.
 * A chief bead lives in one tracker's repo while its fix lands as an export commit in another
 * (e.g. the omp-kit tracker names a ~/.claude export). Every `br` read/act and the attempt-ledger
 * tracker path use the tracker repo; every git/export operation (publication check, rev-parse,
 * archive, path mapping, scratch default, failure evidence) uses `repo`, the export repo.
 * Absent, the tracker resolves from `repo` exactly as before (byte-identical default). */
/** VERIFYBG1 (ompkit-1ra0d.258): a background task that authored neither the change nor its fixture verifies under its own label. `verifier` carries the background identity (label + parent seat + session id); the recorder stays `actor` (a registered seat, never the author). Absent means an ordinary seat verification. */
/** VERIFYBIND1: does `message` name `bead` as a whole id? `proj-1hd` is not `proj-1hdx`, `proj-1hd-2` or `proj-1hd.2`. */
export function messageNamesBead(message: string, bead: string): boolean {
	const idChar = (c: string) => /[A-Za-z0-9_-]/.test(c);
	let from = 0;
	for (;;) {
		const at = message.indexOf(bead, from);
		if (at < 0) return false;
		const before = at === 0 ? "" : message[at - 1]!;
		const after = message[at + bead.length] ?? "";
		const after2 = message[at + bead.length + 1] ?? "";
		if (!idChar(before) && !idChar(after) && !(after === "." && /[A-Za-z0-9]/.test(after2))) return true;
		from = at + 1;
	}
}

/** The bead ids a commit message's `Bead:` trailer lines name. */
export function trailerBeads(message: string): string[] {
	const ids: string[] = [];
	for (const line of message.split("\n")) {
		const m = /^Bead:[ \t]*(.+)$/i.exec(line);
		if (m) ids.push(...m[1]!.split(/[\s,]+/).filter(id => id !== ""));
	}
	return ids;
}

export type ExportBeadBinding = { status: "BOUND"; commit: string } | { status: "UNNAMED" } | { status: "OTHER_BEAD"; others: string[]; scanned: number; boundary: string | null } | { status: "UNKNOWN"; detail: string };

/**
 * VERIFYBIND1: walk the export's first-parent ancestry, stopping before the previous release tag, for a commit whose
 * message names the bead. BOUND when one does; OTHER_BEAD when none does but `Bead:` trailers name other beads; UNNAMED when
 * the walk names no bead at all. A walk that cannot be read is UNKNOWN, never BOUND.
 */
export async function exportNamesBead(repo: string, exportCommit: string, bead: string, env: Record<string, string>): Promise<ExportBeadBinding> {
	const opts = { cwd: repo, deadline_s: 60, env, max_output_bytes: 8 << 20 };
	let boundary: string | null = null;
	for (const at of [exportCommit, `${exportCommit}^`]) {
		const described = await run(["git", "describe", "--tags", "--abbrev=0", "--first-parent", "--match", "v*", at], opts);
		if (described.rc !== 0 || described.timed_out || described.killed) continue;
		const tag = text(described.stdout).trim();
		const tagged = await run(["git", "rev-parse", "--verify", `refs/tags/${tag}^{commit}`], opts);
		if (tagged.rc === 0 && text(tagged.stdout).trim() !== exportCommit) { boundary = tag; break; }
	}
	const range = boundary === null ? [exportCommit] : [exportCommit, "--not", `refs/tags/${boundary}`];
	const walked = await run(["git", "log", "--first-parent", "-n", "1000", "--format=%H%x1f%B%x1e", ...range], opts);
	if (walked.rc !== 0 || walked.timed_out || walked.killed || walked.truncated || walked.total_truncated) return { status: "UNKNOWN", detail: `git log rc ${walked.rc ?? "null"}` };
	let scanned = 0;
	const others = new Set<string>();
	for (const record of text(walked.stdout).split("\x1e")) {
		const trimmed = record.replace(/^\n+/, "");
		if (trimmed === "") continue;
		const [sha, message = ""] = trimmed.split("\x1f");
		scanned++;
		if (messageNamesBead(message, bead)) return { status: "BOUND", commit: sha! };
		for (const id of trailerBeads(message)) others.add(id);
	}
	return others.size === 0 ? { status: "UNNAMED" } : { status: "OTHER_BEAD", others: [...others].sort(), scanned, boundary };
}

/**
 * VERIFYPARENT1 (ompkit-nqc79): the ref a planted box replays against.
 * The export may be a descendant of the bead's own landed commit (the commit
 * carrying its `Bead:` trailer, i.e. the BOUND commit above); its HEAD~1 is then
 * already after the change, so `sh scripts/plant-parent.sh` (which defaults to
 * HEAD~1) replays the post-change tree and the planted box passes vacuously.
 * The pre-change tree is the first parent of the bound commit. Returns that
 * parent's sha when the export is the bound commit itself or a descendant of it
 * (verified with `git merge-base --is-ancestor`, which holds for equality), else
 * null to keep the caller's default. A bound commit with no resolvable first
 * parent (root commit, shallow boundary) is also null: the caller keeps HEAD~1
 * and plant-parent.sh reports PLANT_HISTORY_UNREADABLE itself.
 */
export async function resolvePlantParentRef(repo: string, boundCommit: string, exportCommit: string, env: Record<string, string>): Promise<string | null> {
	const opts = { cwd: repo, deadline_s: 60, env, max_output_bytes: 1 << 20 };
	const ancestor = await run(["git", "merge-base", "--is-ancestor", boundCommit, exportCommit], opts);
	if (ancestor.rc !== 0 || ancestor.timed_out || ancestor.killed) return null;
	const parent = await run(["git", "rev-parse", "--verify", `${boundCommit}^1^{commit}`], opts);
	if (parent.rc !== 0 || parent.timed_out || parent.killed || parent.truncated || parent.total_truncated) return null;
	const sha = text(parent.stdout).trim();
	if (!/^[0-9a-f]{40}$/i.test(sha) && !/^[0-9a-f]{64}$/i.test(sha)) return null;
	return sha.toLowerCase();
}

export interface BackgroundVerifier { label: string; parent: string; session: string }
export interface VerifyInput { bead: string; exportSha: string; repo: string; actor: string; env?: Record<string, string>; dryRun?: boolean; /** SELFREPLAY1: the assignee replays their own boxes on the exact published export before handover; never closes, ticks or records an attempt. */ selfReplay?: boolean; family?: string; laneParent?: string; lesson?: string; /** LESSONCLASS1 (ompkit-oomwx): the typed failure class the close lesson records (`--lesson-class`); a close without one is refused before any act runs. */ lessonClass?: string; /** LESSONCLASS1: the gate, test, tool or skill line a lesson names as `path:line`, or `NONE: <reason>`. */ lessonTarget?: string; trackerRepo?: string; verifier?: BackgroundVerifier;
	/** EXPORTCFSENV1 (ompkit-m3nny): inputs the export declares in .omp/verify-inputs.json, offered by the producer that started this run (verify-inputs.ts). */
	inputs?: RunInputRequest[];
	/** The process that started this run and produced `inputs`: the CLI passes its parent; a library caller defaults to itself. */
	inputProducer?: number }

/**
 * VERIFYGITLESS1: the scratch root of the canonical repository. A repo that is an ovnfs checkout names its source project in its own
 * (local) `ovnfs.source`; replay scratch belongs on that local disk, never on the checkout's NFS mount. Global or system config is never
 * consulted, and a value that is not an absolute path to an existing git toplevel is ignored: the repo is then its own canonical one.
 */
async function canonicalScratchRoot(repo: string, env: Record<string, string>): Promise<string> {
	const gitEnv = { ...env };
	delete gitEnv.GIT_DIR;
	delete gitEnv.GIT_WORK_TREE;
	const probe = await run(["git", "-C", repo, "config", "--local", "--get", "ovnfs.source"], { deadline_s: 30, env: gitEnv });
	const source = probe.rc === 0 ? text(probe.stdout).trim() : "";
	if (isAbsolute(source)) {
		const top = await run(["git", "-C", source, "rev-parse", "--show-toplevel"], { deadline_s: 30, env: gitEnv });
		try {
			if (top.rc === 0 && realpathSync(text(top.stdout).trim()) === realpathSync(source)) return join(source, "var", "agent-tmp");
		} catch { /* an unreadable source is not a canonical repository */ }
	}
	return join(repo, "var", "agent-tmp");
}

function commentLesson(body: string): string | null {
	for (const raw of body.split("\n")) {
		const line = raw.trim();
		if (line.slice(0, 7).toLowerCase() === "lesson:" && line.slice(7).trim()) return line;
	}
	return null;
}

/** Only explicit input or the bead author's own comments can supply a lesson. */
async function closeLesson(explicit: string | undefined, bead: BeadRow, repo: string, env: Record<string, string>): Promise<string | null> {
	if (explicit !== undefined) {
		const value = explicit.trim();
		if (!value) return null;
		return value.slice(0, 7).toLowerCase() === "lesson:" ? commentLesson(value) : `Lesson: ${value}`;
	}
	const author = bead.assignee ?? bead.createdBy;
	if (author === null) return null;
	const db = env.BEADS_DB ? ["--db", env.BEADS_DB] : [];
	const result = await run(["br", "comments", "list", bead.id, "--json", ...db], { cwd: repo, deadline_s: 60, env });
	if (result.rc !== 0 || result.truncated || result.total_truncated) return null;
	let doc: unknown;
	try { doc = JSON.parse(text(result.stdout)); } catch { return null; }
	const comments = Array.isArray(doc) ? doc : doc !== null && typeof doc === "object" && "comments" in doc && Array.isArray(doc.comments) ? doc.comments : [];
	let selected: string | null = null;
	let selectedTime = -Infinity;
	let selectedId = -Infinity;
	for (const value of comments) {
		if (value === null || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		if (typeof row.author !== "string" || row.author.toLowerCase() !== author.toLowerCase() || typeof row.text !== "string") continue;
		const lesson = commentLesson(row.text);
		if (lesson === null) continue;
		const parsedTime = typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
		const time = Number.isFinite(parsedTime) ? parsedTime : 0;
		const id = typeof row.id === "number" ? row.id : 0;
		if (time > selectedTime || time === selectedTime && id > selectedId) {
			selected = lesson;
			selectedTime = time;
			selectedId = id;
		}
	}
	return selected;
}

/**
 * LESSONAUTO1 (ompkit-1ra0d.213) + LESSONDIRT1 (ompkit-1ra0d.222): on a CLOSED verdict,
 * feed the learn loop by appending the close lesson to the verified repo's untracked
 * `.omp/lessons.local.jsonl` through the local lessons writer. The tracked
 * `.omp/lessons.jsonl` stays untouched so a peer's verify leaves the shared main clean;
 * readers merge both stores. Dedupes by bead across both stores: a second close of the
 * same bead appends nothing. Best effort: a lesson-write failure is logged, never a
 * close failure.
 */
function recordCloseLesson(repo: string, bead: string, lesson: string, sha: string, log: string[], typed: AddLessonInput): void {
	try {
		const existing = readLessonsLog(repo);
		if (existing.status !== "INVALID" && existing.entries.some(entry => entry.bead === bead)) {
			log.push(`lesson: ${bead} already recorded in .omp/lessons.local.jsonl; skipping`);
			return;
		}
		appendLocalLesson(repo, typed);
		log.push(`lesson: recorded ${bead} in .omp/lessons.local.jsonl`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log.push(`lesson: lesson append skipped (${message})`);
	}
}

export async function verifyBead(input: VerifyInput): Promise<VerifyResult> {
	const env = { ...process.env, ...(input.env ?? {}) } as Record<string, string>;
	const verifierAtInvocation = observeWorkingModel(env);
	const acts: string[][] = [];
	// SELFREPLAY1 (ompkit-1elej): an author's pre-handover replay. It runs the same export, publication check and box judgement as
	// verify, but is a dry run in effect (no tracker act, no attempt record, no lesson, no close preflight) and reports SELF_REPLAY.
	const selfReplay = input.selfReplay === true;
	const dry = input.dryRun === true || selfReplay;
	// VERIFYBG1 (ompkit-1ra0d.258): normalize the background identity first, before any tracker act.
	const raw = input.verifier;
	const norm = raw === undefined ? undefined : { label: raw.label.trim(), parent: raw.parent.trim(), session: raw.session.trim() };
	const bg = norm !== undefined && (norm.label !== "" || norm.parent !== "" || norm.session !== "") ? norm : undefined;
	const shape = validateBackgroundVerifierShape(bg === undefined ? undefined : { label: bg.label, parent: bg.parent, session: bg.session });
	const log: string[] = [`verify ${input.bead} export ${input.exportSha} actor ${input.actor}${bg === undefined ? "" : ` verifier ${bg.label} parent ${bg.parent} session ${bg.session}`} ${new Date().toISOString()}`];
	if (!shape.ok) return { ok: false, code: shape.code, bead: input.bead, export: input.exportSha, replays: [], log: log.concat(`refused: ${shape.detail}; no replay or tracker act ran`).join("\n"), acts };
	// The recorder is the registered seat that owns the tracker writes; the prover is the
	// background label that ran the replay. Without a background identity they are the same seat.
	const prover = bg === undefined ? input.actor : bg.label;
	// VERIFYXREPO1: the tracker cwd names where the bead resolves; the export repo (input.repo)
	// names where the fix commit resolves. Absent, both are the export repo, exactly as before.
	const trackerCwd = input.trackerRepo ?? input.repo;
	const blocking = selfReplay ? [] : (await preflightBead("close", trackerCwd, input.bead, { actor: input.actor, env })).findings.filter(f => f.blocking);
	if (blocking.some(f => f.code === "SELF_CLOSE")) return { ok: false, code: "NON_AUTHOR_REQUIRED", bead: input.bead, export: input.exportSha, replays: [], log: log.concat(`refused: ${input.actor} is the assignee`).join("\n"), acts };
	// VERIFYOPEN1 keeps open beads eligible for a non-author replay. Active work must
	// complete its author's in_review handoff first; replay cannot bypass that transition.
	// VERIFYBLOCKED1 (ompkit-id3dl): status is process evidence; ancestry plus a green replay is the work. A blocked or
	// in_progress bead whose export is already an ancestor of origin/main is admitted as an open one is; an unlanded
	// sha keeps the in_review requirement.
	// Unticked boxes are judged and ticked below, not refused before replay.
	const unlanded = blocking.filter(f => f.code === "NOT_IN_REVIEW" && !f.detail.endsWith(" is open"));
	const unjudged = blocking.some(f => f.code === "UNJUDGED");
	let publication: PublishedCommitCheck | undefined;
	let landedAdmission = false;
	if (unlanded.length > 0 && !unjudged && unlanded.every(f => f.detail.endsWith(" is blocked") || f.detail.endsWith(" is in_progress"))) {
		publication = (await checkPublishedCommits(input.repo, [input.exportSha]))[0]!;
		landedAdmission = publication.status === "PUBLISHED";
	}
	if ((unlanded.length > 0 && !landedAdmission) || unjudged) {
		const findings = blocking.map(f => `${f.code}: ${f.detail}${f.code === "NOT_IN_REVIEW" ? "; complete the author's supported in_review handoff before verify" : ""}`);
		return { ok: false, code: "NOT_IN_REVIEW", bead: input.bead, export: input.exportSha, replays: [], log: log.concat(findings).join("\n"), acts };
	}
	publication ??= (await checkPublishedCommits(input.repo, [input.exportSha]))[0]!;
	if (publication.status !== "PUBLISHED") {
		const code = publication.status === "NOT_PUBLISHED" ? "NOT_PUBLISHED" : "UNKNOWN";
		log.push(`${code}: export ${publication.sha || input.exportSha} ${publication.detail}; publish with git_converge.py --push`);
		return { ok: false, code, bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts };
	}
	const row = await showBead(input.bead, trackerCwd, env);
	const acceptance = row?.acceptance ?? "";
	const title = row?.title || input.bead;
	const description = row?.description ?? "";
	const boxes = parseBoxes(acceptance);
	const replayable = boxes.filter(b => b.letter !== "v");
	const bad = replayable.filter(b => unreplayableReason(b) !== null);
	if (replayable.length === 0 || bad.length > 0) {
		log.push(`not replayable: ${bad.length ? bad.map(b => { const why = unreplayableReason(b); return why === "unsupported-phase" ? `${tag(b)} unsupported phase [${b.phase}]` : why === "no-command" ? `${tag(b)} names no command` : why === "arrow-before-command" ? `${tag(b)} has -> before its first backticked span ${JSON.stringify(commandOf(b.body))}` : `${tag(b)} first backticked span ${JSON.stringify(commandOf(b.body))} is not followed by -> <expected> or expect: <expected>`; }).join("; ") : "no boxes"}`);
		return { ok: false, code: "ACCEPTANCE_NOT_REPLAYABLE", bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts: [["br", "update", input.bead, "--status", "open", "--add-label", "needs-intake", "--actor", input.actor]] };
	}
	if (row === null) return { ok: false, code: "NOT_IN_REVIEW", bead: input.bead, export: input.exportSha, replays: [], log: log.concat("UNJUDGED: bead became unreadable").join("\n"), acts };
	if (selfReplay && row.assignee !== input.actor) return { ok: false, code: "AUTHOR_REQUIRED", bead: input.bead, export: input.exportSha, replays: [], log: log.concat(`refused: --self-replay is the assignee's own pre-handover replay; ${row.assignee ?? "nobody"} is the assignee and ${input.actor} is not (a non-author runs verify --dry-run); no replay ran`).join("\n"), acts };
	if (selfReplay) log.push("self-replay: the author's own replay; it closes nothing, ticks nothing and records no verification attempt");
	if (bg !== undefined) {
		const authorCheck = validateBackgroundVerifierAuthor(bg, row.assignee);
		if (!authorCheck.ok) return { ok: false, code: authorCheck.code, bead: input.bead, export: input.exportSha, replays: [], log: log.concat(`refused: ${authorCheck.detail}; no replay or tracker act ran`).join("\n"), acts };
		log.push(`background verifier ${bg.label} of parent seat ${bg.parent} session ${bg.session} records under its label; tracker writes stay with ${input.actor}`);
	}
	const lesson = selfReplay ? "Lesson: self-replay closes nothing" : await closeLesson(input.lesson, row, trackerCwd, env);
	if (lesson === null) log.push("WARNING: no author Lesson: comment or --lesson supplied; continuing without a lesson");
	// LESSONCLASS1 (ompkit-oomwx): a close lesson is recorded only with a failure class from
	// LESSON_FAILURE_CLASSES and a target that is checked, never typed on trust. Prepare it BEFORE
	// any act: an invalid class or a cited path:line the export does not contain refuses the whole
	// close rather than failing after the bead is already closed.
	let preparedLesson: AddLessonInput | null = null;
	if (!dry && lesson !== null && !selfReplay) {
		// Only a typed lesson is ever recorded: no catch-all OTHER:verify_close row is written.
		// A missing class never blocks the close (the fleet's verifiers close with an author
		// `Lesson:` comment and no class), but the lesson is then not recorded and the log says
		// how to record it. A supplied class or target is validated before any tracker act.
		if (input.lessonClass === undefined && input.lessonTarget === undefined) {
			log.push("lesson: not recorded — every lesson row carries a failure class and a checked target; pass --lesson-class CLASS --lesson-target path:line|'NONE: <reason>' to record it. No catch-all row is written.");
		} else {
			try {
				preparedLesson = prepareCloseLesson(trackerCwd, { bead: input.bead, sha: input.exportSha, what: lesson, class: input.lessonClass, target: input.lessonTarget });
			} catch (error) {
				const why = error instanceof Error ? error.message : String(error);
				log.push(`refused: ${why}; no tracker act ran`);
				return { ok: false, code: "LESSON_INVALID", bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts };
			}
		}
	}
	// AMPROBE1 (ompkit-yc1am): no verifier-registration probe. Agent Mail is retired, and each `am agents show` copied
	// the ~125 MB mailbox and leaked the copy when the 10 s deadline killed am first (68 GB on 2026-12-06).
	const isFullCommit = (value: string) => {
		if (value.length !== 40 && value.length !== 64) return false;
		for (const character of value.toLowerCase()) {
			const code = character.charCodeAt(0);
			if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102))) return false;
		}
		return true;
	};
	const resolvedExport = await run(["git", "rev-parse", "--verify", `${publication.sha}^{commit}`], { cwd: input.repo, deadline_s: 60, env });
	const candidate = text(resolvedExport.stdout).trim().toLowerCase();
	const exportCommit = resolvedExport.rc === 0 && !resolvedExport.timed_out && !resolvedExport.killed
		&& !resolvedExport.truncated && !resolvedExport.total_truncated && isFullCommit(candidate) ? candidate : null;
	// VERIFYBIND1 (ompkit-hx1yq): the evidence binds to the claim it closes. An export no commit of which names this bead is some
	// other change's replay; refuse before any attempt record or tracker act.
	// VERIFYPARENT1 (ompkit-nqc79): the bound commit's first parent is the pre-change
	// tree a planted box must replay against, even when the export is a descendant.
	let boundCommit: string | null = null;
	if (exportCommit !== null) {
		const binding = await exportNamesBead(input.repo, exportCommit, input.bead, env);
		if (binding.status === "BOUND") boundCommit = binding.commit;
		if (binding.status === "OTHER_BEAD") {
			// VERIFYCLOSEPATH1 (ompkit-bn21u): a verification-only bead has no commit to point at, so "verify the commit that
			// lands it" is a dead end. Name both next actions in the refusal, with argv the caller can run as-is.
			log.push(`EXPORT_NOT_BEAD_COMMIT: export ${exportCommit} and its ${binding.scanned} first-parent commit(s) since ${binding.boundary ?? "the start of history"} name ${binding.others.join(", ")} but not ${input.bead}; no replay or tracker act ran.`);
			// VERIFYCLOSEPATH2: the argv has to run as printed. preflight close refuses an unticked box and a missing
			// transition comment, so the tick step and --transition-comment are part of the route, not documentation.
			log.push(`Next action, one of two: (1) verify the commit that lands ${input.bead} - its message must name the bead; (2) if this bead's deliverable is verification or a local skill insertion rather than a commit, record the replay evidence and close it by decision under this same actor, in this order: \`br update ${input.bead} --actor ${input.actor} --json --check-acceptance <the box numbers>\` then \`omp-kit preflight close ${input.bead} --actor ${input.actor} --json\` then \`br close ${input.bead} --actor ${input.actor} --json --reason '<the replay evidence and why no commit names it>' --transition-comment '<the same evidence>'\`. Route (2) still needs every box replayed first; it is not a waiver of verification.`);
			return { ok: false, code: "EXPORT_NOT_BEAD_COMMIT", bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts };
		}
		if (binding.status === "UNKNOWN") {
			log.push(`EXPORT_NOT_BEAD_COMMIT: UNKNOWN whether export ${exportCommit} names ${input.bead} (${binding.detail}); no replay or tracker act ran`);
			return { ok: false, code: "EXPORT_NOT_BEAD_COMMIT", bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts };
		}
	}
	const tracker = resolve(trackerCwd, env.BEADS_DB || join(".beads", "beads.db"));
	const stateRoot = resolveVerifyStateRoot(env);
	let attempt: VerifyAttemptRef | null = null;
	let replays: BoxReplay[] = [];
	let replayAttempted = false;
	let requiredJudgementPending: string | null = null;
	let scratchCleanup: (() => void) | null = null;
	if (!dry) {
		const context = {
			tracker,
			bead: input.bead,
			export_requested: input.exportSha,
			export_commit: exportCommit,
			bead_created_at: row.createdAt,
			author: observeAuthorClaim(stateRoot, tracker, input.bead),
			verifier: { actor: prover, attribution: verifierAtInvocation },
		};
		const begun = await beginVerifyAttempt(stateRoot, context);
		if (begun.status === "UNAVAILABLE") {
			const reason = `verify attempt evidence unavailable: ${begun.reason}; no replay or tracker act ran`;
			log.push(`ENVIRONMENT: ${reason}`);
			return { ok: false, code: "ENVIRONMENT", bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts,
				verificationEvidence: { status: "UNAVAILABLE", reason: begun.reason } };
		}
		attempt = begun.attempt;
		log.push(`verify attempt ${attempt.id} recorded for tracker ${tracker}, export ${exportCommit ?? "UNKNOWN"}`);
	}
	const cleanupScratch = () => {
		const cleanup = scratchCleanup;
		scratchCleanup = null;
		cleanup?.();
	};
	const finishAttempt = async (result: VerifyResult): Promise<VerifyResult> => {
		cleanupScratch();
		if (selfReplay && result.replays.length > 0) {
			// SELFREPLAYGATE1: the receipt the flywheel guard reads at `br update --status in_review`; written pass or fail.
			let path: string | null = null;
			let failure = "";
			try {
				path = writeReceipt(env, {
					schema: SELF_REPLAY_RECEIPT_SCHEMA, bead: input.bead, export: exportCommit ?? input.exportSha, acceptance_sha256: acceptanceDigest(boxes),
					actor: input.actor, time: new Date().toISOString(),
					boxes: result.replays.map(r => ({ index: r.index, phase: boxes.find(b => b.index === r.index)?.phase ?? null, command: r.command, rc: r.rc, verdict: r.pass === true ? "PASS" as const : r.pass === false ? "FAIL" as const : "PENDING" as const, output_sha256: r.outputSha256 ?? null })),
				});
			} catch (error) {
				failure = ` (${error instanceof Error ? error.message : String(error)})`;
			}
			const reason = path === null ? `NOT WRITTEN${failure || " (no usable kit state dir)"}` : null;
			result = { ...result, receipt: { path, ...(reason === null ? {} : { reason }) }, log: `${result.log}\nself-replay receipt: ${path ?? `${reason}; the guard will refuse in_review without it`}` };
		}
		if (attempt === null) {
			if (!dry) return result;
			const reason = "dry run did not allocate an actual verification attempt";
			return { ...result, verificationEvidence: { status: "NOT_RECORDED", reason },
				log: `${result.log}\nverify evidence: NOT_RECORDED (${reason})` };
		}
		const replayClassification = classifyAttempt(result.replays);
		const classified = requiredJudgementPending !== null && replayClassification.outcome === "PASS"
			? { ...replayClassification, outcome: "UNJUDGED" as const, reason: requiredJudgementPending }
			: replayClassification;
		const evidence: VerifyFinalEvidence = {
			result_code: result.code,
			outcome: classified.outcome,
			reason: classified.reason,
			replayed: replayAttempted || classified.replayed,
			export_commit: exportCommit,
			acceptance_sha256: acceptanceDigest(boxes),
			boxes: result.replays.flatMap(r => r.outputSha256 === undefined || r.command === null || r.expected === null ? [] : [{
				index: r.index, letter: r.letter, rc: r.rc, pass: r.pass, output_sha256: r.outputSha256,
			}]),
		};
		let finalized: VerifyAttemptFinish;
		try {
			finalized = await finalizeVerifyAttempt(attempt, evidence);
		} catch (error) {
			finalized = { status: "UNAVAILABLE" as const, reason: `finalization threw: ${error instanceof Error ? error.message : String(error)}` };
		}
		const persisted = finalized.status === "FINALIZED" || finalized.status === "ALREADY_FINALIZED";
		const visibleReason = "reason" in finalized ? finalized.reason : evidence.reason;
		const verificationEvidence: NonNullable<VerifyResult["verificationEvidence"]> = {
			status: finalized.status,
			attemptId: attempt.id,
			reason: visibleReason,
			...(persisted ? { outcome: evidence.outcome } : {}),
		};
		const visibleOutcome = persisted ? evidence.outcome : "UNRECORDED";
		const visibility = `verify evidence: ${finalized.status} outcome=${visibleOutcome} replayed=${evidence.replayed} native_result=${result.code}; ${visibleReason}`;
		return { ...result, verificationEvidence, log: `${result.log}\n${visibility}` };
	};
	const finishInterrupted = async (error: unknown): Promise<void> => {
		if (attempt === null) return;
		const reason = `verification interrupted by exception: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
		const evidence: VerifyFinalEvidence = {
			result_code: "EXCEPTION", outcome: "INCOMPLETE", reason,
			replayed: replayAttempted, export_commit: exportCommit,
			acceptance_sha256: acceptanceDigest(boxes),
			boxes: replays.flatMap(r => r.outputSha256 === undefined || r.command === null || r.expected === null ? [] : [{
				index: r.index, letter: r.letter, rc: r.rc, pass: r.pass, output_sha256: r.outputSha256,
			}]),
		};
		try {
			const finalized = await finalizeVerifyAttempt(attempt, evidence);
			process.stderr.write(`verify evidence: ${finalized.status} outcome=INCOMPLETE replayed=${replayAttempted}; ${reason}${"reason" in finalized ? `; ${finalized.reason}` : ""}\n`);
		} catch (finalizeError) {
			process.stderr.write(`verify evidence: UNAVAILABLE outcome=INCOMPLETE replayed=${replayAttempted}; ${reason}; finalization failed: ${finalizeError instanceof Error ? finalizeError.message : String(finalizeError)}\n`);
		}
	};
	if (attempt !== null && exportCommit === null) {
		log.push("UNJUDGED: the full export commit identity could not be resolved; no replay ran");
		return await finishAttempt({ ok: false, code: "UNKNOWN", bead: input.bead, export: input.exportSha, replays: [], log: log.join("\n"), acts });
	}
	try {
	// The owned replay fixture uses an explicit database path under its per-run
	// scratch; deleting BEADS_DB alone would still discover an ancestor tracker.
	// VERIFYTMP1 (ompkit-1ra0d.73): a box that reads git must always find the project and never whatever repository encloses a
	// scratch dir under the caller's TMPDIR (CFS on 2026-11-09: the same sha got opposite verdicts). The export is its own clone
	// (VERIFYGITLESS1), and its scratch is under the canonical project's var/agent-tmp, as in the gates (fresh-gate.sh,
	// full-suite-verdict.sh). A harness-designated root keeps precedence.
	const harnessRoot = process.env.GRADE_WAVE_SCRATCH || undefined;
	const scratchRoot = harnessRoot ?? await canonicalScratchRoot(input.repo, env);
	mkdirSync(scratchRoot, { recursive: true });
	const scratch = ownedTmp("verify", { bead: input.bead, root: scratchRoot });
	scratchCleanup = () => scratch.cleanup();
	const realBr = resolveRealBr(env.PATH);
	// HERMETIC1-B: tracker management keeps caller authority; acceptance never inherits it.
	const replayBase = { ...env };
	delete replayBase.BEADS_DIR;
	delete replayBase.BEADS_DB;
	// VERIFYDEPS1: NODE_PATH would resolve unpinned packages from the working repo's closure
	// and NODE_OPTIONS can --require arbitrary code into every node box; neither reaches replay.
	delete replayBase.NODE_PATH;
	delete replayBase.NODE_OPTIONS;
	// VERIFYHOSTENV1: the omp host's touch hook rides in through PYTHONPATH (a sitecustomize that opens a socket in every
	// python box), BUN_OPTIONS (a --preload into every bun box) and PI_TOUCH_*; the verdict judges the export, not the host.
	// VERIFYPLANTENV1 (ompkit-fp72.146): the seat that started this verify also carries its own PLANT_PARENT (in shared
	// replay the driver's parent sha). plant-parent.sh prefers that value over the export's HEAD~1, so a planted box replays
	// the caller's tree instead of the export's and the verdict judges the wrong commit; strip it here. The deliberate
	// replayEnv.PLANT_PARENT set below comes only from the bead's own bound commit.
	// VERIFYINDEXENV1 (ompkit-3w95h): a caller's leaked GIT_INDEX_FILE (measured on ompkit-54pd2) made the export
	// integrity check read the caller's index and refuse a green bead as "source lacks objects". Scrub every git
	// repository selector with the host hook variables so replayBase (and gitEnv built from it) is hermetic.
	const gitHostEnv: Record<string, true> = {
		GIT_DIR: true, GIT_WORK_TREE: true, GIT_INDEX_FILE: true, GIT_COMMON_DIR: true,
		GIT_OBJECT_DIRECTORY: true, GIT_ALTERNATE_OBJECT_DIRECTORIES: true,
	};
	const hostHookKeys = Object.keys(replayBase).filter(key => key === "PYTHONPATH" || key === "PYTHONSTARTUP" || key === "BUN_OPTIONS" || key === "PLANT_PARENT" || key.startsWith("PI_TOUCH_") || Object.hasOwn(gitHostEnv, key)).sort();
	for (const key of hostHookKeys) delete replayBase[key];
	if (hostHookKeys.length > 0) log.push(`replay env: removed host hook variables ${hostHookKeys.join(", ")}`);
	replayBase.PATH = (env.PATH ?? "/usr/bin:/bin").split(delimiter)
		.filter(dir => basename(resolve(dir)) !== "agent-bin" && basename(realOrLexical(dir)) !== "agent-bin").join(delimiter);
	if (!realBr.ok) return await finishAttempt({ ok: false, code: "NOT_IN_REVIEW", bead: input.bead, export: input.exportSha, replays: [], log: log.concat(`UNJUDGED: ${realBr.reason}`).join("\n"), acts });
	const replayBin = installReadonlyBr(scratch.path, realBr.path);
	const wantsOwned = replayable.some(b => b.body.includes("OWNED_TRACKER_DB"));
	let ownedDb = "";
	if (wantsOwned) {
		const fixtureDir = join(scratch.path, "fixture");
		mkdirSync(fixtureDir, { recursive: true });
		ownedDb = join(fixtureDir, ".beads", "beads.db");
		const fixtureInit = await run([realBr.path, "init", "--db", ownedDb], { cwd: fixtureDir, deadline_s: 60, env: replayBase });
		if (fixtureInit.rc !== 0) return await finishAttempt({ ok: false, code: "EXPORT_FAILED", bead: input.bead, export: input.exportSha, replays: [], log: log.concat(`owned fixture init failed rc ${fixtureInit.rc}: ${text(fixtureInit.stderr).slice(0, 200)}; unmet prerequisite: owned tracker binding`).join("\n"), acts });
	}
	// VERIFYSCRATCH1 (ompkit-fp72.135.3.81): selftests that build fixture trackers under GRADE_WAVE_SCRATCH
	// (grade_wave.py --selftest) then build them inside this run's root, where the read-only br admits them.
	const exportDir = join(scratch.path, "export");
	// VERIFYSCRATCH1 export root: var/agent-tmp is gitignored, so the export has none; kitlib scratch under the
	// repo root needs it, as the gates provide it (fresh-gate.sh, full-suite-verdict.sh).
	const exportTmp = join(exportDir, "var", "agent-tmp");
	const replayEnv: Record<string, string> = { ...replayBase, AGENT_NAME: prover, TMPDIR: scratch.path, GRADE_WAVE_SCRATCH: scratch.path, KITLIB_TMP_ROOT: exportTmp, ...(wantsOwned ? { OWNED_TRACKER_DB: ownedDb } : {}), PATH: `${replayBin}${delimiter}${replayBase.PATH}` };
	// VERIFYPARENT1 (ompkit-nqc79): pin the planted-box parent to the bead's own
	// landed commit, so a descendant export replays the pre-change tree instead of
	// its own HEAD~1. Null (no bound commit, non-descendant, or unresolvable
	// parent) keeps plant-parent.sh's HEAD~1 default.
	if (boundCommit !== null && exportCommit !== null) {
		const plantParent = await resolvePlantParentRef(input.repo, boundCommit, exportCommit, env);
		if (plantParent !== null) {
			replayEnv.PLANT_PARENT = plantParent;
			log.push(`plant parent ${plantParent} (first parent of ${boundCommit}, the commit naming ${input.bead})`);
		}
	}
	if (wantsOwned) log.push(`owned fixture ${ownedDb} (per-run read-only replay)`);
	// VERIFYGITLESS1 (ompkit-uxtod) / VERIFYSHALLOW1 (ompkit-t4l8s): the export is a history-bearing checkout detached at the exact sha, so a
	// box sees `.git`, `HEAD~1` (the parent plant) and the runtime adapter's source-checkout fallback exactly as in a builder checkout. It lives
	// under the canonical repository's scratch root (local disk, never the ovnfs mount).
	// It is built with `git init` plus an objects/info/alternates file naming the source's object directory, never `git clone`: a clone of a
	// shallow source ignores --shared and fetches only refs/heads, so it misses every commit that only the remote-tracking refs reach (the real
	// canonical repository is shallow and its local main lags origin/main). Through alternates every object the source holds is visible, and the
	// source's `shallow` file is copied so the history boundary is the source's own. Alternates are no new privilege: acceptance boxes are
	// reviewed text run as this same user, who can already read and write the source repository.
	// The export has no remote: the old archive export had none, so a box's accidental `git push origin` must fail here rather than reach the
	// real remote. Boxes that read origin/main keep a local ref at the source's current origin/main.
	// There is no archive fallback: an export that cannot be built and checked out is EXPORT_FAILED.
	const gitEnv = { ...replayBase };
	const exportFailed = (why: string) => finishAttempt({ ok: false, code: "EXPORT_FAILED", bead: input.bead, export: input.exportSha, replays: [], log: log.concat(why).join("\n"), acts });
	const gitFailure = (step: string, result: RunResult, fallback: string) => `export ${step} failed rc ${result.rc ?? "null"}: ${(text(result.stderr).trim() || text(result.stdout).trim() || (result.timed_out ? `${fallback} timed out` : result.killed ? `${fallback} was killed` : `${fallback} produced no error text`)).slice(0, 200)}`;
	mkdirSync(exportDir, { recursive: true });
	const init = await run(["git", "init", "--quiet", "--template=", "--", exportDir], { deadline_s: 60, env: gitEnv });
	if (init.rc !== 0 || init.timed_out || init.killed) return await exportFailed(gitFailure("init", init, "git init"));
	const sourcePaths = await run(["git", "-C", input.repo, "rev-parse", "--path-format=absolute", "--git-path", "objects", "--git-path", "shallow"], { deadline_s: 30, env: gitEnv });
	const [sourceObjects, sourceShallow] = text(sourcePaths.stdout).trim().split("\n");
	if (sourcePaths.rc !== 0 || !sourceObjects || !sourceShallow) return await exportFailed(gitFailure("object directory lookup", sourcePaths, "git rev-parse"));
	try {
		mkdirSync(join(exportDir, ".git", "objects", "info"), { recursive: true });
		writeFileSync(join(exportDir, ".git", "objects", "info", "alternates"), `${sourceObjects}\n`);
		// Read and write rather than copyFileSync: copyfile fails ENOTSUP on some mounts (NFS).
		if (existsSync(sourceShallow)) writeFileSync(join(exportDir, ".git", "shallow"), readFileSync(sourceShallow));
	} catch (error) {
		return await exportFailed(`export alternates setup failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
	}
	// The project's tags (a box may `git describe --tags`) go in as packed refs; their objects come through the alternates. No peeled lines:
	// without the `peeled` trait git peels each tag on demand, at any nesting depth (a one-level `%(*objectname)` would miss a tag of a tag).
	const sourceTags = await run(["git", "-C", input.repo, "for-each-ref", "--format=%(objectname) %(refname)", "refs/tags"], { deadline_s: 60, env: gitEnv });
	if (sourceTags.rc !== 0 || sourceTags.truncated || sourceTags.total_truncated || sourceTags.timed_out || sourceTags.killed) return await exportFailed(gitFailure("tag listing", sourceTags, "git for-each-ref") + (sourceTags.truncated || sourceTags.total_truncated ? " (output truncated)" : ""));
	const packed = ["# pack-refs with: sorted"];
	for (const line of text(sourceTags.stdout).split("\n")) if (line.trim() !== "") packed.push(line.trim());
	try { writeFileSync(join(exportDir, ".git", "packed-refs"), `${packed.join("\n")}\n`); } catch (error) {
		return await exportFailed(`export tag refs failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
	}
	const sourceMain = await run(["git", "-C", input.repo, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}"], { deadline_s: 30, env: gitEnv });
	if (sourceMain.rc === 0) {
		const mainRef = await run(["git", "-C", exportDir, "update-ref", "refs/remotes/origin/main", text(sourceMain.stdout).trim()], { deadline_s: 30, env: gitEnv });
		if (mainRef.rc !== 0) return await exportFailed(gitFailure("origin/main ref", mainRef, "git update-ref"));
	}
	const checkout = await run(["git", "-C", exportDir, "-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", input.exportSha], { deadline_s: 300, env: gitEnv });
	if (checkout.rc !== 0 || checkout.timed_out || checkout.killed) return await exportFailed(gitFailure("checkout", checkout, "git checkout"));
	// A source missing a blob (a partial clone) makes checkout print `error: unable to read ...` yet exit 0, leaving an incomplete tree
	// that a box could judge: any error line, or any tracked path that differs from the index, refuses the export.
	const checkoutErrors = text(checkout.stderr).split("\n").filter(line => line.startsWith("error:") || line.startsWith("fatal:"));
	const tree = await run(["git", "-C", exportDir, "diff-files", "--quiet"], { deadline_s: 120, env: gitEnv });
	if (checkoutErrors.length > 0 || tree.rc !== 0) {
		return await exportFailed(`export checkout is incomplete (the source lacks objects for ${input.exportSha}): ${checkoutErrors.join("; ").slice(0, 200) || `git diff-files rc ${tree.rc ?? "null"}`}`);
	}
	const head = await run(["git", "-C", exportDir, "rev-parse", "HEAD"], { deadline_s: 30, env: gitEnv });
	let extracted: string[] = [];
	try { extracted = readdirSync(exportDir).filter(name => name !== ".git"); } catch { extracted = []; }
	if (head.rc !== 0 || extracted.length === 0) {
		return await exportFailed(`export checked out nothing at ${input.exportSha}: the commit has no files`);
	}
	mkdirSync(exportTmp, { recursive: true });
	log.push(`exported ${input.exportSha} to ${exportDir} (history-bearing checkout over ${input.repo}'s objects, detached at ${text(head.stdout).trim()})`);
	// EXPORTCFSENV1 (ompkit-m3nny): a declared run input never reaches a box (or an install) from the caller's environment;
	// only an input this run admits does, and only for the boxes that need it.
	const declared = readDeclaredInputs(exportDir);
	if (!declared.ok) return await exportFailed(declared.detail);
	for (const { name } of declared.inputs) {
		if (!(name in replayEnv)) continue;
		delete replayEnv[name];
		log.push(`replay env: removed ambient ${name}; a declared run input reaches a box only when this run admits it`);
	}
	const admitted = new Map<string, AdmittedInput>();
	const refusedInputs = new Map<string, string>();
	for (const request of input.inputs ?? []) {
		const outcome = admitted.has(request.name) || refusedInputs.has(request.name)
			? { refused: `${request.name} was offered more than once` }
			: await admitRunInput(request, declared.inputs, { producerPid: input.inputProducer, run: scratchRunner });
		if ("refused" in outcome) {
			admitted.delete(request.name);
			refusedInputs.set(request.name, outcome.refused);
			log.push(`run input ${request.name} refused: ${outcome.refused}`);
			continue;
		}
		admitted.set(request.name, outcome.admitted);
		log.push(`run input ${request.name} admitted: ${request.path} sha256 ${outcome.admitted.sha256}, producer pid ${outcome.admitted.producer.pid} started ${outcome.admitted.producer.start}`);
	}
	replays = [];
	const environmentFailures: string[] = [];
	type ReplayOutcome = Pick<RunResult, "rc" | "timed_out" | "killed" | "truncated" | "total_truncated" | "stdout" | "stderr"> & { out: string; elapsedMs: number };
	const commandResults = new Map<string, ReplayOutcome>();
	const provisioned = new Map<string, ProvisionOutcome>();
	for (const box of replayable) {
		if (box.phase === "live" || box.phase === "after") {
			const command = commandOf(box.body)!;
			process.stderr.write(`verify progress ${tag(box)} command=${JSON.stringify(command)} elapsed=0ms verdict=PENDING\n`);
			replays.push({ index: box.index, letter: box.letter, command: null, expected: null, rc: null, pass: null, detail: `pending: ${box.phase} phase prerequisite unmet in export replay; not executed`, execution: skippedExecution(false) });
			log.push(`${tag(box)} PENDING ${box.phase} phase prerequisite unmet; not executed`);
			continue;
		}
		const named = commandOf(box.body)!;
		const expected = expectedOf(box.body)!; // non-null: unreplayableReason refused every box without one
		// VERIFYABSPATH1: a repo path named absolutely, by ~ or by $HOME replays the export, not the live tree.
		const paths = mapRepoPaths(named, input.repo, exportDir, replayEnv.HOME || homedir());
		if (paths.unmapped.length > 0) {
			const detail = `UNJUDGED REPO_PATH_UNMAPPED: ${paths.unmapped.map(t => JSON.stringify(t)).join(", ")} names the verified repo ${input.repo} but cannot be rewritten into export ${exportDir}; not executed`;
			environmentFailures.push(`${tag(box)} ${detail}`);
			replays.push({ index: box.index, letter: box.letter, command: named, expected, rc: null, pass: null, detail, execution: skippedExecution(true) });
			log.push(`${tag(box)} ${detail}`);
			continue;
		}
		for (const m of paths.mapped) log.push(`${tag(box)} REPO_PATH_MAPPED ${JSON.stringify(m.token)} -> ${m.to} (export, not live tree)`);
		const command = paths.command; // what runs; `named` is the box's own text, reported everywhere
		const deps = await ensureBoxDeps(command, exportDir, replayEnv, log, provisioned);
		if (deps !== null && !deps.ok) {
			environmentFailures.push(`${tag(box)} ${deps.detail}`);
			replays.push({ index: box.index, letter: box.letter, command: named, expected, rc: null, pass: null, detail: `${deps.detail}; not executed`, execution: skippedExecution(true) });
			log.push(`${tag(box)} ${deps.detail}; not executed`);
			continue;
		}
		// EXPORTCFSENV1: a box that needs a run input runs only while that input is still bound to its live producer,
		// checked after any install and immediately before the box starts.
		const bound: Record<string, string> = {};
		let unbound: string | null = null;
		for (const need of declared.inputs.filter(d => command.includes(d.neededBy))) {
			const admittedInput = admitted.get(need.name);
			const why = admittedInput === undefined
				? refusedInputs.get(need.name) ?? "this run was given no input for it"
				: await recheckRunInput(admittedInput);
			if (why !== null) {
				unbound = `RUN_INPUT_UNBOUND ${need.name}: ${why}`;
				break;
			}
			bound[need.name] = admittedInput!.path;
		}
		if (unbound !== null) {
			environmentFailures.push(`${tag(box)} ${unbound}`);
			replays.push({ index: box.index, letter: box.letter, command: named, expected, rc: null, pass: null, detail: `${unbound}; not executed`, execution: skippedExecution(true) });
			log.push(`${tag(box)} ${unbound}; not executed`);
			continue;
		}
		const cached = commandResults.get(named);
		const reused = cached !== undefined;
		let replay: ReplayOutcome;
		if (cached === undefined) {
			const started = Date.now();
			process.stderr.write(`verify progress ${tag(box)} command=${JSON.stringify(named)} elapsed=0ms verdict=RUNNING`);
			replayAttempted = true;
			// A bound input reaches only this box: set for its run, removed before the next box. A throwing run ends the
			// whole replay, so no later box can see it either.
			Object.assign(replayEnv, bound);
			const result = await run(["sh", "-c", command], { cwd: exportDir, deadline_s: 900, env: replayEnv, max_output_bytes: 4 * 1024 * 1024 });
			for (const name of Object.keys(bound)) delete replayEnv[name];
			replay = {
				rc: result.rc,
				timed_out: result.timed_out,
				killed: result.killed,
				truncated: result.truncated,
				total_truncated: result.total_truncated,
				stdout: result.stdout,
				stderr: result.stderr,
				out: text(result.stdout) + text(result.stderr),
				elapsedMs: Date.now() - started,
			};
			commandResults.set(named, replay);
		} else {
			replay = cached;
		}
		const { out, elapsedMs } = replay;
		const execution: ReplayExecution = {
			eligible: true,
			attempted: !reused,
			reused,
			resultObserved: replay.rc !== null || replay.timed_out || replay.killed,
			completed: replay.rc !== null && replay.rc >= 0 && !replay.timed_out && !replay.killed,
			timedOut: replay.timed_out,
			killed: replay.killed,
			signal: replay.rc !== null && replay.rc < 0 ? -replay.rc : null,
			truncated: replay.truncated,
			totalTruncated: replay.total_truncated,
		};
		const v = judgeReplay(expected, replay, out, named, exportDir);
		let output: BoxReplay["output"];
		let evidence = "";
		const outputSha256 = createHash("sha256").update(replay.stdout).update(replay.stderr).digest("hex");
		if (!v.pass) {
			// Evidence is outside the disposable export and survives CLI exit, owned by this bead.
			const root = join(input.repo, "var", "verify-evidence");
			mkdirSync(root, { recursive: true, mode: 0o700 });
			const retained = ownedTmp("verify-output", { root, bead: input.bead, autoCleanup: false });
			const path = join(retained.path, `box-${box.index}.log`);
			try {
				// Raw stdout followed by raw stderr, matching judge/display order without UTF-8 loss.
				writeFileSync(path, replay.stdout, { mode: 0o600, flag: "wx" });
				writeFileSync(path, replay.stderr, { flag: "a" });
			} catch (error) {
				retained.cleanup();
				throw error;
			}
			output = { path, bytes: replay.stdout.byteLength + replay.stderr.byteLength, complete: !replay.truncated && !replay.total_truncated };
			evidence = `; ${output.complete ? "complete" : "INCOMPLETE"} child output ${output.bytes} bytes: ${path}`;
		}
		const environment = !v.pass && replay.rc !== null && replay.rc !== 0 && !replay.timed_out && !replay.killed && !replay.truncated && !replay.total_truncated
			? ompEnvironmentFailure(out, replayEnv) : null;
		if (environment !== null) {
			if (reused) process.stderr.write(`verify progress ${tag(box)} command=${JSON.stringify(named)} elapsed=${elapsedMs}ms verdict=ENVIRONMENT\n`);
			else process.stderr.write(`; completed_elapsed=${elapsedMs}ms final_verdict=ENVIRONMENT\n`);
			environmentFailures.push(`${tag(box)} ${environment}`);
			const detail = `environment prerequisite unmet: ${environment}${evidence}${childExcerpt(replay.rc, replay.timed_out, out)}`;
			replays.push({ index: box.index, letter: box.letter, command: named, expected, rc: replay.rc, pass: null, detail, output, execution, outputSha256 });
			log.push(`${tag(box)} ENVIRONMENT ${named}: ${detail}; rc ${replay.rc}; output_sha256 ${outputSha256}; needs-director`);
			continue;
		}
		if (reused) process.stderr.write(`verify progress ${tag(box)} command=${JSON.stringify(named)} elapsed=${elapsedMs}ms verdict=${v.pass ? "PASS" : "FAIL"}\n`);
		else process.stderr.write(`; completed_elapsed=${elapsedMs}ms final_verdict=${v.pass ? "PASS" : "FAIL"}\n`);
		const excerpt = v.pass ? "" : childExcerpt(replay.rc, replay.timed_out, out);
		replays.push({ index: box.index, letter: box.letter, command: named, expected, rc: replay.rc, pass: v.pass, detail: v.detail + evidence + excerpt, execution, outputSha256, ...(output === undefined ? {} : { output }) });
		log.push(`${tag(box)} ${v.pass ? "PASS" : "FAIL"} ${named} -> ${v.detail}; rc ${replay.rc}; output_sha256 ${outputSha256}${evidence}${excerpt} (${elapsedMs} ms)${replay.timed_out ? " TIMEOUT" : ""}`);
	}
	cleanupScratch();
	const failed = replays.filter(r => r.pass === false);
	if (failed.length > 0) {
		const comment = `REWORK ${input.bead}: ${failed.map(f => `${tag(f)} ${f.detail}`).join("; ")}\n${log.join("\n")}`;
		acts.push(["br", "update", input.bead, "--status", "rework", "--transition-comment", comment, "--actor", input.actor]);
		if (!dry) for (const a of acts) await run(a, { cwd: trackerCwd, deadline_s: 60, env });
		return await finishAttempt({ ok: false, code: selfReplay ? "SELF_REPLAY" : input.dryRun ? "DRY_RUN" : "REWORK", bead: input.bead, export: input.exportSha, replays, log: log.join("\n"), acts: selfReplay ? [] : acts });
	}
	if (environmentFailures.length > 0) {
		// A missing or out-of-date lockfile is its own named refusal, never a silent pass or a
		// generic environment failure: the project must commit an up-to-date lockfile.
		const code = environmentFailures.some(f => f.includes("DEPENDENCIES_NOT_LOCKED")) ? "DEPENDENCIES_NOT_LOCKED" : "ENVIRONMENT";
		// A verifier prerequisite is not a project defect; leave its tracker untouched.
		return await finishAttempt({ ok: false, code, bead: input.bead, export: input.exportSha, replays, log: log.join("\n"), acts });
	}
	const ran = replays.filter(r => r.pass === true);
	if (ran.length === 0) {
		const pending = replays.filter(r => r.pass === null);
		return await finishAttempt({ ok: false, code: "PENDING", bead: input.bead, export: input.exportSha, replays, log: log.concat(`pending: ${pending.map(p => `${tag(p)} ${p.detail}`).join("; ")}`).join("\n"), acts });
	}
	const buildJudgements = boxes.filter(b => !b.checked && b.letter === "v" && b.phase === "build");
	if (buildJudgements.length > 0) {
		const pending = buildJudgements.map(tag).join(" ");
		requiredJudgementPending = `required build judgement remains pending: ${pending}`;
		return await finishAttempt({ ok: false, code: "PENDING", bead: input.bead, export: input.exportSha, replays, log: log.concat(`pending: ${pending} build judgement remains on the parent; it cannot be replayed or deferred as rollout debt`).join("\n"), acts });
	}
	// VACUOUSBOX2 (ompkit-2yhml): a `planted:` witness that passes identically
	// at the parent and the landed commit proves nothing, so the close is
	// refused with VACUOUS_WITNESS and nothing moves in the tracker. Only
	// witnesses are checked: controls (`control:`), unchanged-neighbour checks
	// and `[landed]`/`[live]`/`[after]` boxes are never replayed at the parent;
	// they often pass there by design. A witness that already runs against the
	// parent (scripts/plant-parent.sh or a parent-copy path) is judged from its
	// bound receipt — the export replay's own rc and output, which already ran
	// against the parent — instead of a second replay; intent alone never
	// discriminates, only an observed assertion failure on the parent does. Any
	// other passing witness is replayed once against an export of the landed
	// commit's first parent and must differ there. An unreadable parent, a
	// setup error with no assertion, or an incomplete run is UNJUDGED: the
	// close is blocked with code UNKNOWN and no tracker act, never a pass. A
	// bead with no planted witness is not refused by this gate. Dry and
	// self-replay runs only log the advisory; the close path enforces it.
	const passedWitnesses = replayable.filter(b => isPlantedWitness(b) && replays.some(r => r.index === b.index && r.pass === true));
	if (passedWitnesses.length > 0 && (dry || boundCommit === null || exportCommit === null)) {
		log.push(`witness gate deferred for ${passedWitnesses.map(tag).join(" ")}: ${dry ? "a dry or self-replay run never closes" : "the export names no bead commit, so the pre-change parent is unproven"}; the close path replays each witness against the resolved parent`);
	} else if (passedWitnesses.length > 0) {
		const witnessParent = await resolvePlantParentRef(input.repo, boundCommit!, exportCommit!, env);
		if (witnessParent === null) {
			log.push(`UNJUDGED witness discrimination: the landed commit's first parent is unreadable here (root commit, shallow boundary, or non-descendant export); a planted: witness cannot be shown to fail without the change; no tracker act ran`);
			return await finishAttempt({ ok: false, code: "UNKNOWN", bead: input.bead, export: input.exportSha, replays, log: log.join("\n"), acts });
		}
		let parentDir: string | null = null;
		const ensureParentDir = async (): Promise<string | null> => {
			if (parentDir !== null) return parentDir;
			const dir = join(scratch.path, "parent");
			mkdirSync(dir, { recursive: true });
			const init = await run(["git", "init", "--quiet", "--template=", "--", dir], { deadline_s: 60, env: gitEnv });
			if (init.rc !== 0 || init.timed_out || init.killed) {
				log.push(`UNJUDGED witness discrimination: parent export init failed rc ${init.rc ?? "null"}; no tracker act ran`);
				return null;
			}
			try {
				mkdirSync(join(dir, ".git", "objects", "info"), { recursive: true });
				writeFileSync(join(dir, ".git", "objects", "info", "alternates"), `${sourceObjects}\n`);
				if (existsSync(sourceShallow)) writeFileSync(join(dir, ".git", "shallow"), readFileSync(sourceShallow));
			} catch (error) {
				log.push(`UNJUDGED witness discrimination: parent export alternates setup failed: ${error instanceof Error ? error.message : String(error)}; no tracker act ran`);
				return null;
			}
			const checkout = await run(["git", "-C", dir, "-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", witnessParent], { deadline_s: 300, env: gitEnv });
			if (checkout.rc !== 0 || checkout.timed_out || checkout.killed) {
				log.push(`UNJUDGED witness discrimination: parent export checkout of ${witnessParent} failed rc ${checkout.rc ?? "null"}; no tracker act ran`);
				return null;
			}
			log.push(`witness parent exported to ${dir} (detached at ${witnessParent}, first parent of the landed commit)`);
			parentDir = dir;
			return dir;
		};
		const vacuous: string[] = [];
		const unjudged: string[] = [];
		for (const w of passedWitnesses) {
			const named = commandOf(w.body)!;
			const expected = expectedOf(w.body)!; // non-null: unreplayableReason refused every box without one
			if (witnessRunsAgainstParent(named)) {
				const cached = commandResults.get(named);
				if (cached === undefined) {
					unjudged.push(`${tag(w)} no bound receipt for ${JSON.stringify(named)}`);
					log.push(`${tag(w)} UNJUDGED ${JSON.stringify(named)} ran against the parent by construction but its export replay kept no output; no tracker act ran`);
					continue;
				}
				const innerPassed = cached.rc === 0 && !parentShowsTestFailure(cached.out);
				const verdict = judgeWitness("witness", true, { pass: innerPassed, rc: cached.rc, out: cached.out });
				const sha = createHash("sha256").update(cached.stdout).update(cached.stderr).digest("hex");
				if (verdict === "DISCRIMINATING") log.push(`${tag(w)} DISCRIMINATING from its bound receipt ${JSON.stringify(named)} -> parent-run assertion failed as expected; rc ${cached.rc}; output_sha256 ${sha}`);
				else if (verdict === "VACUOUS") vacuous.push(`${tag(w)} passes identically at the parent and the landed commit (bound receipt rc ${cached.rc}; output_sha256 ${sha})`);
				else unjudged.push(`${tag(w)} bound receipt proves no assertion (rc ${cached.rc}; output_sha256 ${sha})`);
				if (verdict !== "DISCRIMINATING") log.push(`${tag(w)} ${verdict} from its bound receipt ${JSON.stringify(named)} -> rc ${cached.rc}; output_sha256 ${sha}; no tracker act ran`);
				continue;
			}
			const dir = await ensureParentDir();
			if (dir === null) {
				unjudged.push(`${tag(w)} parent export unavailable`);
				continue;
			}
			const paths = mapRepoPaths(named, input.repo, dir, replayEnv.HOME || homedir());
			if (paths.unmapped.length > 0) {
				unjudged.push(`${tag(w)} unproven at the parent`);
				log.push(`${tag(w)} UNJUDGED ${JSON.stringify(named)} names a repo path that cannot be rewritten into the parent export (${paths.unmapped.map(t => JSON.stringify(t)).join(", ")}); no tracker act ran`);
				continue;
			}
			const deps = await ensureBoxDeps(paths.command, dir, replayEnv, log, provisioned);
			if (deps !== null && !deps.ok) {
				unjudged.push(`${tag(w)} unproven at the parent`);
				log.push(`${tag(w)} UNJUDGED ${deps.detail}; no tracker act ran`);
				continue;
			}
			const started = Date.now();
			// Static `-c` wrapper with the parent command as `$1` (the recordBox `sh -c`
			// wrapper shape), so the gate sees a literal payload while the box text
			// keeps shell semantics in the parent export.
			const result = await run(["sh", "-c", 'eval "$1"', "sh-witness-parent", paths.command], { cwd: dir, deadline_s: 900, env: replayEnv, max_output_bytes: 4 * 1024 * 1024 });
			const out = text(result.stdout) + text(result.stderr);
			const complete = result.rc !== null && result.rc >= 0 && !result.timed_out && !result.killed && !result.truncated && !result.total_truncated;
			const parentVerdict = complete ? judgeReplay(expected, result, out) : null;
			const verdict = judgeWitness("witness", true, parentVerdict === null ? { pass: null, rc: result.rc, out } : { pass: parentVerdict.pass, rc: result.rc, out });
			const sha = createHash("sha256").update(result.stdout).update(result.stderr).digest("hex");
			log.push(`${tag(w)} parent replay ${verdict} ${JSON.stringify(named)} -> ${parentVerdict === null ? "incomplete run" : parentVerdict.detail}; rc ${result.rc}; output_sha256 ${sha} (${Date.now() - started} ms)`);
			if (verdict === "VACUOUS") vacuous.push(`${tag(w)} passes identically at the parent (${witnessParent}) and the landed commit`);
			else if (verdict !== "DISCRIMINATING") unjudged.push(`${tag(w)} unproven at the parent (${witnessParent})`);
			else log.push(`${tag(w)} DISCRIMINATING: fails at the parent, passes at the landed commit`);
		}
		if (vacuous.length > 0) {
			log.push(`VACUOUS_WITNESS: ${vacuous.join("; ")}; no tracker act ran`);
			return await finishAttempt({ ok: false, code: "VACUOUS_WITNESS", bead: input.bead, export: input.exportSha, replays, log: log.join("\n"), acts });
		}
		if (unjudged.length > 0) {
			log.push(`UNJUDGED witness discrimination: ${unjudged.join("; ")}; no tracker act ran`);
			return await finishAttempt({ ok: false, code: "UNKNOWN", bead: input.bead, export: input.exportSha, replays, log: log.join("\n"), acts });
		}
	}
	// CLOSEPASS1 (ompkit-774u.52, J-2026-10-29-20): br closes a bead only when every box is ticked, so unticked
	// [live]/[after] boxes this export cannot run move word for word into one LIVEREADBACK child. An unchecked
	// [v][build] judgement is required evidence, not rollout debt; it remains on the parent as PENDING above.
	// The parent keeps its original acceptance in its description and closes holding only boxes verify ran and ticked.
	// Prefer the closing bead's active parent or an available lane; otherwise keep the readback
	// parentless with a `related` link, so reopening is never blocked by its readback debt.
	const deferred = boxes.filter(b => !b.checked && (b.phase === "live" || b.phase === "after"));
	let home = "";
	let homeNote = "";
	if (deferred.length > 0) {
		const up = row?.parent ? await showBead(row.parent, trackerCwd, env) : null;
		if (up !== null && activeStatus(up.status)) home = up.id;
		else {
			const lane = input.laneParent ?? LANE_PARENT;
			const laneRow = await showBead(lane, trackerCwd, env);
			if (laneRow !== null && activeStatus(laneRow.status)) {
				home = lane;
				homeNote = `lane parent ${lane}, because ${input.bead} has no active parent`;
			} else if (input.laneParent !== undefined) {
				return await finishAttempt({ ok: false, code: "PENDING", bead: input.bead, export: input.exportSha, replays, log: log.concat(`pending: ${input.bead} has no active parent and lane parent ${lane} is ${laneRow?.status || "unreadable"}; unmet prerequisite: an active parent for the LIVEREADBACK child`).join("\n"), acts });
			}
		}
	}
	const ranIndexes = new Set(ran.map(r => r.index));
	const ticks = boxes.filter(b => ranIndexes.has(b.index)).map(b => b.item - deferred.filter(d => d.item < b.item).length);
	const family = input.family ?? "unknown (set --family)";
	// LIFECYCLEJOIN1 (ompkit-pozta): the close reason carries the verify attempt id and the acceptance digest of the boxes
	// it accepted, so one close joins to exactly one attempt and one accepted byte-set. A dry run allocates no attempt
	// (finishAttempt reports NOT_RECORDED), and the digest is still computed from the boxes under judgement.
	const attemptRef = attempt?.id ?? "none (dry run)";
	const acceptedDigest = acceptanceDigest(boxes);
	const deferredTags = deferred.map(b => tag(b)).join(" ");
	const deferredAcceptance = deferred.map(box => box.line).join("\n");
	let reuse: string | undefined;
	let resume: ReadbackResume | null = null;
	let readbackKey = "";
	let readbackRef = "";
	if (deferred.length > 0) {
		if (exportCommit === null || row.readbacks.length > 1) return await finishAttempt({
			ok: false, code: "PENDING", bead: input.bead, export: input.exportSha, replays,
			log: log.concat("pending: readback export identity or unique linked obligation is unproven; no tracker act ran").join("\n"), acts,
		});
		// External refs are unique within the selected tracker, even if it moves.
		readbackKey = createHash("sha256").update(JSON.stringify([row.id, exportCommit, deferredAcceptance])).digest("hex");
		readbackRef = `urn:omp-kit:live-readback:sha256:${readbackKey}`;
		reuse = row.readbacks[0];
		if (reuse !== undefined) {
			const child = await showBead(reuse, trackerCwd, env);
			const legacy = child?.externalRef === null && child.title === `LIVEREADBACK: ${title}`
				&& child.description.includes(`when it closed ${row.id} on export ${exportCommit}:`);
			if (child === null || child.acceptance !== deferredAcceptance || !child.labels.includes(LIVE_READBACK_LABEL)
				|| child.related.length !== 1 || child.related[0] !== row.id || (child.externalRef !== readbackRef && !legacy)) {
				return await finishAttempt({ ok: false, code: "PENDING", bead: input.bead, export: input.exportSha, replays,
					log: log.concat(`pending: linked readback ${reuse} is unreadable or does not match this exact export and obligation; no tracker act ran`).join("\n"), acts });
			}
			if (child.status === "deferred") resume = await readbackResume(row.id, child, deferredAcceptance, trackerCwd, env);
			if (resume !== null && "reason" in resume) return await finishAttempt({ ok: false, code: "PENDING", bead: input.bead, export: input.exportSha, replays, log: log.concat(`pending: ${resume.reason}; no tracker act ran`).join("\n"), acts });
		}
	}
	const childRef = reuse ?? CHILD;
	const reason = `verified by ${prover} (family: ${family}) on export ${input.exportSha} (attempt ${attemptRef}, acceptance ${acceptedDigest}): ${ran.map(r => `${tag(r)} ${r.command} -> ${r.detail}`).join("; ")}${deferred.length ? `; deferred ${deferredTags} to ${childRef} (LIVEREADBACK, ${home ? `child of ${homeNote || home}` : "parentless"}, related to ${input.bead})` : ""}`;
	if (deferred.length > 0) {
		const moved = new Set(deferred.map(b => b.item));
		let item = 0;
		const remaining = acceptance.split("\n").filter(raw => !CHECKLIST_ITEM.test(raw.trim()) || !moved.has(++item)).join("\n");
		const childDescription = `WHAT: read back, on the installed kit, the boxes omp-kit verify deferred when it closed ${row.id} on export ${exportCommit}: \`omp-kit verify <this bead> --live-readback\`. A pass ticks them and closes this bead; a failure reopens ${row.id} with REWORK naming the box.\n\nWHY: ${row.id}'s executed boxes passed, and br closes a bead only with every box ticked (CLOSEPASS1 ompkit-774u.52, J-2026-10-29-20), so these boxes stay open, visible debt until they are read back.\n\nVerified bead: ${row.id} (related link)\nVerified title: ${title}\n\n${LIVE_READBACK_PRIOR_ART}`;
		if (reuse === undefined) acts.push(["br", "create", `LIVEREADBACK: ${readbackKey}`, "-t", "task", "-l", LIVE_READBACK_LABEL,
			...(home ? ["--parent", home] : []), "--deps", `related:${row.id}`, "--external-ref", readbackRef,
			"--description", childDescription, "--acceptance-criteria", deferredAcceptance, "--json", "--actor", input.actor]);
		else if (resume !== null && "revision" in resume) acts.push(["br", "update", reuse, "--status", "open", "--transition-comment", `verify resumed its unchanged withdrawn readback for ${row.id}`, "--if-unchanged", resume.revision, "--json", "--actor", input.actor]);
		// br refuses, without --force, a rewrite that keeps less than half of a field's length; only acceptance shrinks.
		const shrinks = [...remaining].length * 2 < [...acceptance].length + 4;
		acts.push(["br", "update", input.bead, "--description", `${description}\n\n## Original acceptance (before omp-kit verify moved ${deferredTags} to ${childRef})\n${acceptance}`, "--acceptance-criteria", remaining, ...(shrinks ? ["--force"] : []), "--actor", input.actor]);
	}
	// VERIFYBLOCKED1: the tracker workflow permits blocked/in_progress -> open -> closed (a blocked bead with an open dependency
	// cannot be claimed into in_progress or in_review), so a landed admission records its status transition as the first act and
	// then closes from open exactly as VERIFYOPEN1 does. An open dependency edge is reported and never refuses the close.
	// The gate list reads the bead's current status (blocked/in_progress lists no open -> closed edge), so a landed admission keeps the
	// report act and lets the exact gate-not-required fallback skip it on a gateless workflow.
	const closeFrom = landedAdmission ? "open" : row.status;
	if (landedAdmission) {
		log.push(`landed admission: ${input.bead} was ${row.status}, not in_review; export ${input.exportSha} is an ancestor of origin/main and every box replayed green, so it closes ${row.status} -> open -> closed${row.openBlockers.length > 0 ? `; open dependency edge reported, not a refusal: ${row.openBlockers.join(", ")} (br close --force)` : ""}`);
		acts.unshift(["br", "update", input.bead, "--status", "open", "--transition-comment", `verify landed admission by ${prover}: ${input.bead} was ${row.status}; export ${input.exportSha} is an ancestor of origin/main and every box replays green`, "--actor", input.actor]);
	}
	acts.push(["br", "update", input.bead, "--check-acceptance", ticks.join(","), "--actor", input.actor]);
	// VERIFYGATE1: when the target workflow requires no min_reviewers gate for this closing transition,
	// the report is refused rc 4 after the ticks are written. Ask first and skip the report, saying so;
	// an unreadable answer keeps the act and the fallback below still lands the close.
	const gateRequired = landedAdmission ? null : await minReviewersRequired(trackerCwd, input.bead, closeFrom, env);
	if (gateRequired === false) log.push(`gate ${MIN_REVIEWERS_GATE} not required for transition '${closeFrom} -> closed'; skipping gate report`);
	else acts.push(["br", "gate", "report", input.bead, "--gate", MIN_REVIEWERS_GATE, "--provider", `reviewer:${prover}`, "--status", "pass", "--to", "closed", "--actor", input.actor]);
	acts.push(["br", "close", input.bead, "--reason", reason, ...(landedAdmission && row.openBlockers.length > 0 ? ["--force"] : []), "--transition-comment", `CLOSED ${input.bead} by ${prover} (family: ${family})${bg === undefined ? "" : ` background verifier ${bg.label} of ${bg.parent} session ${bg.session}`}${lesson === null ? "" : `\n${lesson}`}\n${log.join("\n")}`, "--actor", input.actor]);
	if (homeNote) log.push(`LIVEREADBACK child placed under ${homeNote}`);
	const child = deferred.length > 0 ? childRef : undefined;
	if (dry) return await finishAttempt({ ok: true, code: selfReplay ? "SELF_REPLAY" : "DRY_RUN", bead: input.bead, export: input.exportSha, replays, log: log.join("\n"), acts: selfReplay ? [] : acts, child: selfReplay ? undefined : child });
	const done = await executeActs(acts, trackerCwd, env, { bead: row, actor: input.actor, ...(resume !== null && "revision" in resume ? { resumedChild: resume.child } : {}) },
		{ kind: "export", export: exportCommit ?? input.exportSha, attempt_id: attempt?.id ?? null, verifier: prover });
	if (done.failure !== null) return await finishAttempt({ ok: false, code: "ACT_FAILED", bead: input.bead, export: input.exportSha, replays, log: log.concat(done.failure).join("\n"), acts: done.acts, child: done.child ?? reuse, rollback: done.rollback });
	if (done.skippedGate !== null) log.push(`gate ${MIN_REVIEWERS_GATE} not required for transition '${done.skippedGate}'; skipping gate report`);
	if (preparedLesson !== null) recordCloseLesson(trackerCwd, input.bead, lesson!, input.exportSha, log, preparedLesson);
	return await finishAttempt({ ok: true, code: "CLOSED", bead: input.bead, export: input.exportSha, replays, log: log.join("\n"), acts: done.acts, child: done.child ?? reuse });
	} catch (error) {
		try { cleanupScratch(); }
		catch (cleanupError) {
			try { process.stderr.write(`verify scratch cleanup failed while preserving original exception: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}\n`); } catch { /* preserve the verifier exception */ }
		}
		try { await finishInterrupted(error); }
		catch (finalizeError) {
			try { process.stderr.write(`verify evidence finalization failed while preserving original exception: ${finalizeError instanceof Error ? finalizeError.message : String(finalizeError)}\n`); } catch { /* preserve the verifier exception */ }
		}
		throw error;
	}
}

/**
 * Run tracker acts in order. The id a `br create --json` act prints replaces CHILD in every later act, and the
 * returned acts carry that substitution. The first non-zero act stops the run and is named in `failure`.
 */
type ActCheckpoint = { bead: BeadRow; actor: string; resumedChild?: string };

function acceptanceAfterAct(acceptance: string, argv: string[]): string {
	const replacement = argv.indexOf("--acceptance-criteria");
	let value = replacement < 0 ? acceptance : argv[replacement + 1] ?? acceptance;
	const tick = argv.indexOf("--check-acceptance");
	if (tick < 0) return value;
	const selected = new Set((argv[tick + 1] ?? "").split(",").map(Number));
	let item = 0;
	value = value.split("\n").map(raw => {
		if (!CHECKLIST_ITEM.test(raw.trim()) || !selected.has(++item)) return raw;
		const bracket = raw.indexOf("[");
		return raw.slice(0, bracket + 1) + "x" + raw.slice(bracket + 2);
	}).join("\n");
	return value;
}

/** Compensate only this attempt's acceptance edit; never overwrite a peer change. */
async function restoreAcceptance(checkpoint: ActCheckpoint, expected: string, cwd: string, env: Record<string, string>, acts: string[][]): Promise<AcceptanceRollback> {
	const before = checkpoint.bead;
	const current = await showBead(before.id, cwd, env);
	if (current?.acceptance === before.acceptance && current.status === before.status)
		return { status: expected === before.acceptance ? "NOT_NEEDED" : "RESTORED", detail: "original acceptance and status are present" };
	if (current === null || current.status !== before.status || current.acceptance !== expected || current.updatedAt === null)
		return { status: "STATE_UNPROVEN", detail: "current tracker state differs from this attempt; no peer edit was overwritten" };
	const undo = ["br", "update", before.id, "--acceptance-criteria", before.acceptance, "--if-unchanged", current.updatedAt, "--actor", checkpoint.actor];
	acts.push(undo);
	const restored = await run(undo, { cwd, deadline_s: 60, env });
	if (restored.rc !== 0) return { status: "ROLLBACK_REFUSED", detail: `acceptance restore rc ${restored.rc}: ${text(restored.stderr)}` };
	const checked = await showBead(before.id, cwd, env);
	return checked?.acceptance === before.acceptance && checked.status === before.status
		? { status: "RESTORED", detail: "original acceptance and status verified after revision-guarded restore" }
		: { status: "STATE_UNPROVEN", detail: "acceptance restore readback did not verify original state" };
}
/** Outcome of withdrawing this attempt's live child after a failed act. No peer child is ever touched. */
export interface ChildWithdrawal { status: "NOT_NEEDED" | "WITHDRAWN" | "STATE_UNPROVEN" | "WITHDRAW_REFUSED"; detail: string }

const READBACK_ROLLBACK_PREFIX = "verify-rollback:";

type ReadbackResume = { child: string; revision: string } | { reason: string };

/** A receipt's exact child revision prevents a later peer edit or operator pause being resumed. */
async function readbackResume(parent: string, child: BeadRow, acceptance: string, cwd: string, env: Record<string, string>): Promise<ReadbackResume> {
	if (child.updatedAt === null || child.assignee !== null || child.acceptance !== acceptance
		|| !child.labels.includes(LIVE_READBACK_LABEL) || child.related.length !== 1 || child.related[0] !== parent)
		return { reason: `STATE_UNPROVEN: deferred readback ${child.id} does not match the current parent obligations` };
	const db = env.BEADS_DB ? ["--db", env.BEADS_DB] : [];
	const listed = await run(["br", "comments", "list", parent, "--json", ...db], { cwd, env, deadline_s: 60, max_output_bytes: 4 * 1024 * 1024 });
	if (listed.rc !== 0 || listed.truncated || listed.total_truncated) return { reason: `STATE_UNPROVEN: withdrawal receipts for ${parent} are unreadable` };
	let comments: unknown;
	try { comments = JSON.parse(text(listed.stdout)); } catch { return { reason: `STATE_UNPROVEN: withdrawal receipts for ${parent} are invalid` }; }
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

/** The native child transition and its marker commit together. A parent comment records the
 * returned exact child revision without advancing it again, so retry remains revision-bound.
 * Unhandled process crashes are not claimed atomic or automatically swept. */
export async function withdrawChild(child: string, baseline: { status: string | null; updatedAt: string | null }, parent: string, actor: string, cwd: string, env: Record<string, string>, ranActs: string[][]): Promise<ChildWithdrawal> {
	const current = await showBead(child, cwd, env);
	if (current === null || baseline.status !== "open" || baseline.updatedAt === null || current.assignee !== null
		|| current.status !== baseline.status || current.updatedAt !== baseline.updatedAt)
		return { status: "STATE_UNPROVEN", detail: "live child is unreadable or differs from this attempt's atomic baseline; no peer edit overwritten" };
	const marker = { version: 1, parent, child, actor };
	const defer = ["br", "update", child, "--status", "deferred", "--transition-comment", READBACK_ROLLBACK_PREFIX + JSON.stringify(marker), "--if-unchanged", baseline.updatedAt, "--json", "--actor", actor];
	ranActs.push(defer);
	const deferred = await run(defer, { cwd, deadline_s: 60, env });
	if (deferred.rc !== 0) return { status: "WITHDRAW_REFUSED", detail: `defer rc ${deferred.rc}: ${text(deferred.stderr)}` };
	let mutation: unknown;
	try { mutation = JSON.parse(text(deferred.stdout)); } catch { return { status: "STATE_UNPROVEN", detail: "child withdrawal returned no exact revision; retry remains unproven" }; }
	const row: unknown = Array.isArray(mutation) ? mutation[0] : mutation;
	if (row === null || typeof row !== "object" || !("id" in row) || row.id !== child
		|| !("status" in row) || row.status !== "deferred" || !("updated_at" in row) || typeof row.updated_at !== "string")
		return { status: "STATE_UNPROVEN", detail: "child withdrawal returned an incomplete revision; retry remains unproven" };
	const receipt = ["br", "comments", "add", parent, "-m", READBACK_ROLLBACK_PREFIX + JSON.stringify({ ...marker, updated_at: row.updated_at }), "--actor", actor];
	ranActs.push(receipt);
	const recorded = await run(receipt, { cwd, deadline_s: 60, env });
	if (recorded.rc !== 0) return { status: "WITHDRAW_REFUSED", detail: "child deferred with its marker, but the exact retry receipt could not be recorded on the parent" };
	return { status: "WITHDRAWN", detail: `live child ${child} deferred with its exact revision recorded for ${parent}` };
}

interface ReadbackCheckpoint { id: string; status: string | null; updatedAt: string | null }

/** Capture the mutation's own receipt, never a later read that could adopt a peer edit. */
function readbackCheckpoint(stdout: Uint8Array): ReadbackCheckpoint | null {
	let mutation: unknown;
	try { mutation = JSON.parse(text(stdout)); } catch { return null; }
	const row: unknown = Array.isArray(mutation) ? mutation[0] : mutation;
	if (row === null || typeof row !== "object") return null;
	const record = row as Record<string, unknown>;
	if (typeof record.id !== "string" || record.id === "") return null;
	return {
		id: record.id,
		status: typeof record.status === "string" ? record.status : null,
		updatedAt: typeof record.updated_at === "string" ? record.updated_at : null,
	};
}

async function compensateAttempt(checkpoint: ActCheckpoint | undefined, expected: string, child: ReadbackCheckpoint | undefined, creationUnproven: boolean, execution: { cwd: string; env: Record<string, string>; acts: string[][] }): Promise<{ rollback: AcceptanceRollback; withdrawal: ChildWithdrawal }> {
	const { cwd, env, acts } = execution;
	let rollback: AcceptanceRollback = checkpoint === undefined
		? { status: "NOT_NEEDED", detail: "no acceptance checkpoint was changed" }
		: await restoreAcceptance(checkpoint, expected, cwd, env, acts);
	const parentRestored = rollback.status === "NOT_NEEDED" || rollback.status === "RESTORED";
	const withdrawal: ChildWithdrawal = child !== undefined && checkpoint !== undefined
		? parentRestored
			? await withdrawChild(child.id, child, checkpoint.bead.id, checkpoint.actor, cwd, env, acts)
			: { status: "STATE_UNPROVEN", detail: "parent restoration is unproven; the live child remains active" }
		: creationUnproven
			? { status: "STATE_UNPROVEN", detail: "child creation returned no identity; no child state was changed" }
			: { status: "NOT_NEEDED", detail: "no live child was created or resumed" };
	if (withdrawal.status !== "NOT_NEEDED") {
		const status = !parentRestored ? rollback.status
			: withdrawal.status === "STATE_UNPROVEN" ? "STATE_UNPROVEN"
				: withdrawal.status === "WITHDRAW_REFUSED" ? "ROLLBACK_REFUSED" : "RESTORED";
		rollback = { status, detail: `${rollback.detail}; withdrawal ${withdrawal.status}: ${withdrawal.detail}` };
	}
	return { rollback, withdrawal };
}

/**
 * CLOSEGUARDRECEIPT1 (ompkit-8c3k6): the pre-act permit scripts/close-guard.sh requires before it admits a native `br close`.
 * It is written immediately before this run's own close act and names the bead, the tracker, the exact export and the open
 * verify attempt (or the live-readback verifier); the guard consumes it once and checks the attempt against the verify ledger.
 * A CLOSED result cannot be the proof, since finishAttempt records it after the close; the permit is removed when the act ends.
 */
interface ClosePermit { kind: "export" | "live-readback"; export: string; attempt_id: string | null; verifier: string }
const CLOSE_PERMIT_SCHEMA = 1;
const CLOSE_PERMIT_TTL_MS = 10 * 60_000;
const PERMIT_BEAD_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The permit's path under the kit state root, or null when the state root or bead id is unusable. */
function closePermitPath(env: Readonly<Record<string, string | undefined>>, bead: string): string | null {
	const root = resolveVerifyStateRoot(env);
	return root === null || !PERMIT_BEAD_ID.test(bead) ? null : join(root, "close-permit", `${bead}.json`);
}

function issueClosePermit(env: Record<string, string>, cwd: string, bead: string, permit: ClosePermit): string | null {
	const path = closePermitPath(env, bead);
	if (path === null) return null;
	const now = Date.now();
	try {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		atomicReplaceBytes(path, Buffer.from(`${JSON.stringify({
			schema: CLOSE_PERMIT_SCHEMA, ...permit, bead, tracker: realOrLexical(resolve(cwd, env.BEADS_DB || join(".beads", "beads.db"))),
			issued_at_ms: now, expires_at_ms: now + CLOSE_PERMIT_TTL_MS,
		}, null, 2)}\n`), { mode: 0o600, durability: "none" });
		return path;
	} catch {
		return null; // the guard then refuses the close: no permit, no admission
	}
}

async function executeActs(acts: string[][], cwd: string, env: Record<string, string>, checkpoint?: ActCheckpoint, closePermit?: ClosePermit): Promise<{ acts: string[][]; child?: string; failure: string | null; skippedGate: string | null; rollback?: AcceptanceRollback }> {
	let child: string | undefined;
	let managedChild: ReadbackCheckpoint | undefined;
	let creationUnproven = false;
	let skippedGate: string | null = null;
	let expectedAcceptance = checkpoint?.bead.acceptance ?? "";
	let failure: string | null = null;
	const ranActs: string[][] = [];
	const bind = (a: string[]) => child === undefined ? a : a.map(arg => arg.replaceAll(CHILD, child!));
	for (const act of acts) {
		const argv = bind(act);
		ranActs.push(argv);
		// A nonzero exit can follow a committed write (for example, export failure).
		if (checkpoint !== undefined && argv[1] === "update" && argv[2] === checkpoint.bead.id)
			expectedAcceptance = acceptanceAfterAct(expectedAcceptance, argv);
		const permitPath = closePermit !== undefined && argv[1] === "close" && argv[2] !== undefined ? issueClosePermit(env, cwd, argv[2], closePermit) : null;
		const r = await run(argv, { cwd, deadline_s: 60, env });
		if (permitPath !== null) rmSync(permitPath, { force: true });
		const creating = argv[1] === "create";
		const resuming = argv[1] === "update" && argv[2] === checkpoint?.resumedChild;
		if (creating || resuming) {
			const receipt = readbackCheckpoint(r.stdout);
			const id = resuming ? checkpoint?.resumedChild : receipt?.id;
			if (id !== undefined) {
				if (creating) child = id;
				managedChild = receipt?.id === id ? receipt : { id, status: null, updatedAt: null };
			} else if (creating) creationUnproven = true;
		}
		if (r.rc !== 0) {
			// VERIFYGATE1 fallback: the pre-act gate query could not say whether the workflow requires
			// this gate (an older br, an unreadable answer). Skip exactly this validation and run on to
			// the close, never any other error.
			if (isGateNotRequiredFailure(argv, text(r.stderr))) {
				skippedGate = notRequiredTransition(text(r.stderr)) ?? "unknown transition";
				continue;
			}
			failure = `act failed rc ${r.rc}: ${argv.slice(0, 4).join(" ")}: ${text(r.stderr)}`;
			break;
		}
		if (creating && child === undefined) {
			failure = `act failed: br create printed no child id: ${text(r.stdout)}`;
			break;
		}
	}
	if (failure === null) return { acts: ranActs, child, failure: null, skippedGate };
	const { rollback, withdrawal } = await compensateAttempt(checkpoint, expectedAcceptance, managedChild, creationUnproven, { cwd, env, acts: ranActs });
	return { acts: ranActs, child, rollback, skippedGate, failure: `${failure}\nrollback: ${rollback.status}\nwithdrawal: ${withdrawal.status}` };
}

/** The fields verify reads from one bead. Deferred readback candidates require an exact native withdrawal receipt before reactivation. */
interface BeadRow { id: string; title: string; description: string; acceptance: string; status: string; assignee: string | null; createdBy: string | null; createdAt: string | null; updatedAt: string | null; labels: string[]; parent: string | null; related: string[]; /** Ids of `blocks` dependencies that are not closed: the edge br close refuses without --force. */ openBlockers: string[]; readbacks: string[]; externalRef: string | null; sourceRepo: string | null }

async function showBead(id: string, repo: string, env: Record<string, string>, readOnly = false): Promise<BeadRow | null> {
	const args = ["br", "show", id, "--json"];
	if (readOnly) args.push("--no-auto-import", "--no-auto-flush");
	const show = await run(args, { cwd: repo, deadline_s: 60, env, max_output_bytes: 4 * 1024 * 1024 });
	if (readOnly && (show.rc !== 0 || show.timed_out || show.killed || show.truncated || show.total_truncated)) return null;
	let doc: unknown;
	try { doc = JSON.parse(text(show.stdout)); } catch { return null; }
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

export interface LiveReadbackInput { bead: string; repo: string; trackerRepo?: string; actor: string; env?: Record<string, string>; dryRun?: boolean; family?: string; lesson?: string; /** LESSONCLASS1: the typed failure class the close lesson records. */ lessonClass?: string; /** LESSONCLASS1: the gate, test, tool or skill line the lesson changes, or `NONE: <reason>`. */ lessonTarget?: string }

type LiveTracker = { cwd: string; env: Record<string, string> } | string;

/** Resolve once, so bulk discovery and every act use the same tracker. */
async function bindLiveTracker(input: Omit<LiveReadbackInput, "bead">): Promise<LiveTracker> {
	const env = { ...process.env, ...(input.env ?? {}) } as Record<string, string>;
	try {
		const cwd = realpathSync(input.trackerRepo ?? input.repo);
		const probe = await run(["git", "--no-optional-locks", "config", "--local", "--get-all", "ovnfs.checkout"], {
			cwd, env: { PATH: env.PATH ?? "/usr/bin:/bin", HOME: env.HOME ?? homedir() }, deadline_s: 5, max_output_bytes: 4096,
		});
		const noGit = probe.rc === 128 && !existsSync(join(cwd, ".git"));
		if ((probe.rc !== 1 && !noGit) || probe.timed_out || probe.killed || probe.truncated || probe.total_truncated)
			return "An ovnfs or unreadable checkout cannot authorize live tracker acts; pass --tracker PATH naming the original repository.";
		for (const key of ["BEADS_DB", "BEADS_DIR", "BEADS_JSONL", "BD_DB", "BD_DATABASE"]) delete env[key];
		// LIVEREADBACKBIND1: a repository may link its .beads at the physical tracker it uses (the canonical kit
		// checkout links the omp-kit tracker), so bind the RESOLVED directory instead of refusing every link. The
		// hazard is unchanged: the resolved directory must hold this checkout's own readable beads.db, and every
		// act is then pinned to that file through env.BEADS_DB, so a link cannot point a readback elsewhere.
		const beadsReal = realpathSync(join(cwd, ".beads"));
		const expectedDb = join(beadsReal, "beads.db");
		if (!statSync(beadsReal).isDirectory() || basename(beadsReal) !== ".beads")
			return "Live readback needs the selected repository's .beads to be a .beads directory, or a link to one; a tracker stored as _beads is refused, and --tracker cannot name it.";
		const info = await run(["br", "info", "--db", join(cwd, ".beads", "beads.db"), "--json", "--no-auto-import", "--no-auto-flush"], { cwd, env, deadline_s: 10, max_output_bytes: 64 * 1024 });
		if (info.rc === 0 && !info.timed_out && !info.killed && !info.truncated && !info.total_truncated) {
			const doc = JSON.parse(text(info.stdout)) as { database_path?: unknown; beads_dir?: unknown; jsonl_path?: unknown } | null;
			if (typeof doc?.database_path === "string" && isAbsolute(doc.database_path)
				&& typeof doc.beads_dir === "string" && realpathSync(doc.beads_dir) === beadsReal
				&& typeof doc.jsonl_path === "string" && isAbsolute(doc.jsonl_path)) {
				const db = realpathSync(doc.database_path);
				const jsonl = realOrLexical(doc.jsonl_path);
				if (db === expectedDb && realpathSync(dirname(jsonl)) === beadsReal) {
					// The checkout's own br resolves its database through this metadata; when it names another
					// file, pinning the acts would tick a tracker the repository does not use.
					let meta: { database?: unknown } | null = null;
					try { meta = JSON.parse(readFileSync(join(beadsReal, "metadata.json"), "utf8")) as { database?: unknown } | null; } catch { /* absent metadata keeps br's default */ }
					if (typeof meta?.database === "string" && meta.database !== "beads.db")
						return "The tracker's metadata names a database other than beads.db; live readback binds only the tracker the checkout's own br uses.";
					env.BEADS_DB = db;
					// The tracker's own root, not the linking checkout: a bead records the repository that owns
					// its tracker as source_repo_path, so binding to the link would refuse every act it exists for.
					return { cwd: dirname(beadsReal), env };
				}
			}
		}
	} catch { /* Do not disclose untrusted tracker output. */ }
	return "Cannot bind the live tracker to a readable database under its own .beads directory; pass --tracker PATH.";
}

function unboundReadbackSource(row: BeadRow, trackerCwd: string): boolean {
	return row.sourceRepo === null || !isAbsolute(row.sourceRepo) || realOrLexical(row.sourceRepo) !== trackerCwd;
}

/**
 * `omp-kit verify <child> --live-readback` (CLOSEPASS1 ompkit-774u.52 [b]). Runs an open LIVEREADBACK child's
 * unticked boxes on the installed kit (cwd = the project, no export), under the same per-run read-only br as an
 * export replay. A pass ticks every unticked box and closes the child; a failure reopens the verified bead (the
 * child's one `related` link) with REWORK naming the box and leaves the child open. That bead's and the child's
 * assignees are refused NON_AUTHOR_REQUIRED.
 */
export async function liveReadback(input: LiveReadbackInput): Promise<VerifyResult> {
	return readbackInTracker(input, await bindLiveTracker(input));
}

async function readbackInTracker(input: LiveReadbackInput, bound: LiveTracker): Promise<VerifyResult> {
	const acts: string[][] = [];
	const log: string[] = [`live-readback ${input.bead} actor ${input.actor} ${new Date().toISOString()}`];
	const refuse = (code: VerifyResult["code"], why: string): VerifyResult => ({ ok: false, code, bead: input.bead, export: "installed", replays: [], log: log.concat(why).join("\n"), acts });
	if (typeof bound === "string") return refuse("TRACKER_UNBOUND", bound);
	const { cwd: trackerCwd, env } = bound;
	const child = await showBead(input.bead, trackerCwd, env, true);
	if (child === null) return refuse("NOT_LIVE_READBACK", `br shows no bead ${input.bead}`);
	const boxes = parseBoxes(child.acceptance);
	const toRun = boxes.filter(b => b.letter !== "v" && !b.checked);
	// ALLLIVE1: a bead whose every open box is [live]/[after] has nothing an export can replay, so verify can never
	// close it (PENDING) and it never gets a child. It is read back directly, as its own readback child would be.
	const direct = !child.labels.includes(LIVE_READBACK_LABEL) && toRun.length > 0 && toRun.every(b => b.phase === "live" || b.phase === "after");
	// VERIFYGATE1-readback: after a DONE handoff the bead is in_review, and the live boxes are still open
	// work. Accept an in_review bead whose every remaining box is [live], as well as the open cases.
	const inReviewLive = child.status === "in_review" && toRun.length > 0 && toRun.every(b => b.phase === "live");
	if (child.status === "open" ? !(direct || child.labels.includes(LIVE_READBACK_LABEL)) : !inReviewLive) return refuse("NOT_LIVE_READBACK", `${input.bead} is ${child.status || "unknown"} with labels [${child.labels.join(", ")}]; only an open ${LIVE_READBACK_LABEL} child, an open bead whose every open box is [live]/[after], or an in_review bead whose every remaining box is [live], is read back`);
	// The verified bead is the child's one `related` link (its parent-child edge points at the active home bead).
	const parent = direct ? child : child.related.length === 1 ? await showBead(child.related[0]!, trackerCwd, env, true) : null;
	if (parent === null) return refuse("NOT_LIVE_READBACK", `${input.bead} needs exactly one readable related link to the bead it reads back; it has [${child.related.join(", ")}]`);
	if (unboundReadbackSource(child, trackerCwd) || unboundReadbackSource(parent, trackerCwd))
		return refuse("TRACKER_UNBOUND", "The child and related bead must both prove their original tracker matches the selected repository.");
	if (input.actor === parent.assignee || input.actor === child.assignee) return refuse("NON_AUTHOR_REQUIRED", `refused: ${input.actor} is the assignee of ${input.actor === parent.assignee ? parent.id : child.id}`);
	const bad = toRun.filter(b => unreplayableReason(b) !== null);
	if (bad.length > 0) return refuse("ACCEPTANCE_NOT_REPLAYABLE", `not replayable: ${bad.map(b => `${tag(b)} ${unreplayableReason(b)}`).join("; ")}`);
	// An unchecked [v][build] judgement is required evidence, never replayable debt: refuse PENDING
	// exactly as the export path does, before anything is replayed or ticked.
	const buildJudgements = boxes.filter(b => !b.checked && b.letter === "v" && b.phase === "build");
	if (buildJudgements.length > 0) return refuse("PENDING", `pending: ${buildJudgements.map(tag).join(" ")} build judgement remains on the bead; it cannot be replayed or deferred as rollout debt`);
	// A generated readback can inherit the source author's optional lesson.
	const lesson = await closeLesson(input.lesson, child, trackerCwd, env)
		?? (parent.id === child.id ? null : await closeLesson(undefined, parent, trackerCwd, env));
	if (lesson === null) log.push("WARNING: no author Lesson: comment or --lesson supplied; continuing without a lesson");
	// LESSONCLASS1: the same typed class/target rule as the export path, prepared before any act. A live
	// readback closes on the installed kit, so a cited target is checked against the export the bead was
	// verified on — the `on export <sha>` its description names — never trusted as text. A readback with no
	// typed class supplied records no lesson and says so, rather than failing after the bead is closed.
	let preparedLesson: AddLessonInput | null = null;
	if (!input.dryRun && lesson !== null) {
		if (input.lessonClass === undefined && input.lessonTarget === undefined) {
			log.push("lesson: not recorded — every lesson row carries a failure class and a checked target; pass --lesson-class CLASS --lesson-target path:line|'NONE: <reason>' to record it. No catch-all row is written.");
		} else {
			// The readback bead, and the bead it reads back, both name the export they judged: the
			// `on export <sha>` in a generated child's description, or the child's own external-ref
			// `<kind>:<sha>`. A hand-made child names none, so the installed tree's HEAD is the
			// artifact a cited target is checked against.
			const externals = [child.externalRef, parent.externalRef].map(ref => typeof ref === "string" ? ref.split(":").pop() : "");
			const descriptions = [child.description ?? "", parent.description ?? ""];
			const head = await run(["git", "rev-parse", "--verify", "HEAD"], { cwd: input.repo, deadline_s: 30, env });
			const headSha = head.rc === 0 ? text(head.stdout).trim() : "";
			const lessonExport = [...descriptions.map(text => /on export ([0-9a-f]{7,64})/.exec(text)?.[1]), ...externals, headSha]
				.find(candidate => typeof candidate === "string" && /^[0-9a-f]{7,64}$/.test(candidate)) ?? "";
			if (lessonExport === "") {
				log.push("lesson: no artifact commit could be derived for the typed lesson target; the close proceeds and records no lesson.");
			} else {
				try {
					preparedLesson = prepareCloseLesson(input.repo, { bead: child.id, sha: lessonExport, what: lesson, class: input.lessonClass, target: input.lessonTarget });
				} catch (error) {
					const why = error instanceof Error ? error.message : String(error);
					log.push(`refused: ${why}; no tracker act ran`);
					return refuse("LESSON_INVALID", why);
				}
			}
		}
	}
	const harnessRoot = process.env.GRADE_WAVE_SCRATCH || undefined;
	const scratch = ownedTmp("verify-live", { bead: input.bead, ...(harnessRoot === undefined ? {} : { root: harnessRoot }) });
	const realBr = resolveRealBr(env.PATH);
	if (!realBr.ok) return refuse("NOT_IN_REVIEW", `UNJUDGED: ${realBr.reason}`);
	const replayEnv = { ...env, AGENT_NAME: input.actor, TMPDIR: scratch.path, GRADE_WAVE_SCRATCH: scratch.path, PATH: `${installReadonlyBr(scratch.path, realBr.path)}:${env.PATH ?? "/usr/bin:/bin"}` };
	const replays: BoxReplay[] = [];
	for (const box of toRun) {
		const command = commandOf(box.body)!;
		const expected = expectedOf(box.body)!; // non-null: unreplayableReason refused every box without one
		const started = Date.now();
		const r = await run(["sh", "-c", command], { cwd: input.repo, deadline_s: 900, env: replayEnv, max_output_bytes: 4 * 1024 * 1024 });
		if (r.rc === null || r.rc < 0 || r.timed_out || r.killed || r.truncated || r.total_truncated) {
			const detail = "Incomplete live replay: command was interrupted or its output was truncated; no tracker acts ran.";
			replays.push({ index: box.index, letter: box.letter, command, expected, rc: r.rc, pass: null, detail });
			return { ...refuse("ENVIRONMENT", `${tag(box)} ${detail}`), replays };
		}
		const out = text(r.stdout) + text(r.stderr);
		const v = judgeReplay(expected, r, out, command, input.repo);
		const excerpt = v.pass ? "" : childExcerpt(r.rc, r.timed_out, out);
		const outputSha256 = createHash("sha256").update(r.stdout).update(r.stderr).digest("hex");
		replays.push({ index: box.index, letter: box.letter, command, expected, rc: r.rc, pass: v.pass, detail: v.detail + excerpt, outputSha256 });
		log.push(`${tag(box)} ${v.pass ? "PASS" : "FAIL"} ${command} -> ${v.detail}; rc ${r.rc}; output_sha256 ${outputSha256}${excerpt} (${Date.now() - started} ms)${r.timed_out ? " TIMEOUT" : ""}`);
	}
	const failed = replays.filter(r => r.pass === false);
	const family = input.family ?? "unknown (set --family)";
	if (failed.length > 0) {
		acts.push(direct
			? ["br", "comments", "add", parent.id, `REWORK ${parent.id}: live readback failed ${failed.map(f => `${tag(f)} ${f.detail}`).join("; ")}\n${log.join("\n")}`, "--actor", input.actor]
			: ["br", "reopen", parent.id, "--reason", `REWORK ${parent.id}: live readback ${child.id} failed ${failed.map(f => `${tag(f)} ${f.detail}`).join("; ")}\n${log.join("\n")}`, "--actor", input.actor]);
	} else {
		const ticks = toRun.map(b => b.item);
		if (ticks.length > 0) acts.push(["br", "update", child.id, "--check-acceptance", ticks.join(","), "--actor", input.actor]);
		// VERIFYGATE1-readback: same skip as the export path; the open -> closed edge of a gateless
		// workflow refuses the report the same way. An unreadable answer keeps the act.
		const gateRequired = await minReviewersRequired(trackerCwd, child.id, child.status, env);
		if (gateRequired === false) log.push(`gate ${MIN_REVIEWERS_GATE} not required for transition '${child.status} -> closed'; skipping gate report`);
		else acts.push(["br", "gate", "report", child.id, "--gate", MIN_REVIEWERS_GATE, "--provider", `reviewer:${input.actor}`, "--status", "pass", "--to", "closed", "--actor", input.actor]);
		acts.push(["br", "close", child.id, "--reason", `live readback of ${parent.id} by ${input.actor} (family: ${family}) on the installed kit: ${replays.map(r => `${tag(r)} ${r.command} -> ${r.detail}`).join("; ")}`, "--transition-comment", `CLOSED ${child.id} by ${input.actor} (family: ${family})${lesson === null ? "" : `\n${lesson}`}\n${log.join("\n")}`, "--actor", input.actor]);
	}
	const code: VerifyResult["code"] = input.dryRun ? "DRY_RUN" : failed.length > 0 ? "REWORK" : "CLOSED";
	if (input.dryRun) return { ok: failed.length === 0, code, bead: input.bead, export: "installed", replays, log: log.join("\n"), acts };
	// CLOSEGUARDRECEIPT1 (ompkit-8c3k6): the live-readback close carries a ledger-bound attempt exactly like the
	// export path, so a hand-written permit file alone admits nothing. No close act runs without one.
	let readbackAttempt: VerifyAttemptRef | null = null;
	if (failed.length === 0) {
		const stateRoot = resolveVerifyStateRoot(env);
		const begun = await beginVerifyAttempt(stateRoot, {
			tracker: trackerCwd,
			bead: child.id,
			export_requested: "installed",
			export_commit: null,
			bead_created_at: child.createdAt ?? null,
			author: observeAuthorClaim(stateRoot, trackerCwd, child.id),
			verifier: { actor: input.actor, attribution: observeWorkingModel(env) },
		});
		if (begun.status === "UNAVAILABLE") {
			const why = `verify attempt evidence unavailable: ${begun.reason}; no tracker act ran`;
			return { ...refuse("ENVIRONMENT", why), replays };
		}
		readbackAttempt = begun.attempt;
		log.push(`verify attempt ${readbackAttempt.id} recorded for tracker ${trackerCwd}, export installed (live-readback)`);
	}
	const done = await executeActs(acts, trackerCwd, env, failed.length > 0 ? undefined : { bead: child, actor: input.actor },
		{ kind: "live-readback", export: "installed", attempt_id: readbackAttempt?.id ?? null, verifier: input.actor });
	if (readbackAttempt !== null) {
		const evidence: VerifyFinalEvidence = {
			result_code: done.failure !== null ? "ACT_FAILED" : code,
			outcome: done.failure !== null ? "FAIL" : "PASS",
			reason: done.failure !== null ? done.failure : `live readback closed ${child.id} on the installed kit`,
			replayed: true,
			export_commit: "installed",
			boxes: replays.flatMap(r => r.outputSha256 === undefined ? [] : [{
				index: r.index, letter: r.letter, rc: r.rc, pass: r.pass, output_sha256: r.outputSha256,
			}]),
		};
		try {
			const finalized = await finalizeVerifyAttempt(readbackAttempt, evidence);
			log.push(`verify evidence: ${finalized.status} outcome=${evidence.outcome} replayed=true native_result=${code}`);
		} catch (error) {
			log.push(`verify evidence: FINALIZE_FAILED outcome=UNRECORDED (${error instanceof Error ? error.message : String(error)})`);
		}
	}
	if (done.failure !== null) return { ok: false, code: "ACT_FAILED", bead: input.bead, export: "installed", replays, log: log.concat(done.failure).join("\n"), acts: done.acts, rollback: done.rollback };
	if (done.skippedGate !== null) log.push(`gate ${MIN_REVIEWERS_GATE} not required for transition '${done.skippedGate}'; skipping gate report`);
	if (failed.length === 0 && preparedLesson !== null) recordCloseLesson(trackerCwd, child.id, lesson!, "installed", log, preparedLesson);
	return { ok: failed.length === 0, code, bead: input.bead, export: "installed", replays, log: log.join("\n"), acts: done.acts };
}

/** `omp-kit verify --live-readback --all` (CLOSEPASS1 [c]): liveReadback over every open LIVEREADBACK child, in id order. */
export async function liveReadbackAll(input: Omit<LiveReadbackInput, "bead">): Promise<{ ok: boolean; visited: string[]; results: VerifyResult[]; log: string }> {
	const bound = await bindLiveTracker(input);
	if (typeof bound === "string") return { ok: false, visited: [], results: [], log: `TRACKER_UNBOUND: ${bound}` };
	// bound.cwd is the tracker's own root, so this is the same physical database the bind pinned.
	const listed = await run(["br", "list", "--db", join(bound.cwd, ".beads", "beads.db"), "--status", "open", "--label", LIVE_READBACK_LABEL, "--limit", "0", "--json", "--no-auto-import", "--no-auto-flush"], { cwd: bound.cwd, deadline_s: 60, env: bound.env, max_output_bytes: 16 * 1024 * 1024 });
	if (listed.timed_out || listed.killed || listed.truncated || listed.total_truncated)
		return { ok: false, visited: [], results: [], log: "Incomplete native tracker listing; no live readback was attempted." };
	let doc: unknown = null;
	try { doc = JSON.parse(text(listed.stdout)); } catch { /* reported below */ }
	const rows: unknown = doc !== null && typeof doc === "object" && "issues" in doc ? doc.issues : doc;
	if (listed.rc !== 0 || !Array.isArray(rows)) return { ok: false, visited: [], results: [], log: `br list rc ${listed.rc}: ${text(listed.stderr).slice(0, 200)}; unmet prerequisite: readable tracker` };
	const visited = rows.map(row => row !== null && typeof row === "object" && "id" in row && typeof row.id === "string" ? row.id : "").filter(id => id !== "").sort();
	const results: VerifyResult[] = [];
	for (const bead of visited) results.push(await readbackInTracker({ ...input, bead }, bound));
	return { ok: results.every(r => r.ok), visited, results, log: results.map(r => `${r.bead} ${r.code}`).join("\n") };
}

export function verifyProject(flag: unknown): string { return resolve(typeof flag === "string" && flag.trim() ? flag : process.cwd()); }

const MIGRATION_LIMIT = 5_000;

// F04 (ompkit-tz1p6[b]): historical diagnostics and explicit owner dispositions
// are obligations of these specific boxes, not general rules about a command's rc.
// Match the inventory's original command and outcome so replacing an obligation
// with a proper rc-0 projection or a different check clears it.
const MIGRATION_ROWS: Readonly<Partial<Record<string, { letter: string; command: RegExp; output: RegExp; reason: string }>>> = {
	"ompkit-kup44.4.3": { letter: "d", command: /(?:^| && )env -u AGENT_NAME br comments add ompkit-kup44\.4\.3 -m probe$/, output: /^BR_SHIM_IDENTITY_REQUIRED$/, reason: "identity refusal expects rc 4" },
	"ompkit-m3cvn": { letter: "c", command: /^omp-kit lnad --help$/, output: /^omp-kit land(?:`|\s|$)/, reason: "command typo refusal expects rc 2" },
	"cfs-rc-growth-cockpit-g3pst.30": { letter: "b", command: /^bash scripts\/e2e\/marketing-loop-rehearsal\.sh .+ --plant live-call$/, output: /^REFUSED: network call in rehearsal$/, reason: "planted network-call refusal expects rc 1" },
	"cfs-twenty-app-portfolio-hgub5.14.31": { letter: "a", command: /^node apps\/cfs-square-webhook-worker\/test\/native-prepaid-replay\.mjs --verify$/, output: /^rc 1 when run without the declared REPLAY environment$/, reason: "malformed rc 1 prose needs an explicit status and diagnostic" },
	"ompkit-1ra0d.254": { letter: "a", command: /^omp-kit planning score --repo .+ --json$/, output: /^mission":"comprehensive\b/, reason: "owner disposition: scope the comprehensive verdict independently of global rc" },
	"ompkit-au2e6.7.6": { letter: "b", command: /^python3 tests\/observe\/heldout_gate\.py .+ --mutant count-every-retry(?:\s|$)/, output: /^heldout: REJECT commit-refusals regression\b/, reason: "owner disposition: establish the heldout mutant's intended rc" },
	"ompkit-fp72.135.3.16": { letter: "b", command: /^omp-kit preflight close\b/, output: /^five close findings\b/, reason: "owner disposition: establish the preflight fixture's intended rc" },
};

function grepAbsence(command: string): boolean {
	// A single-input grep -c must be the last stage of a simple pipeline.
	// A list, conditional, negation, or later stage may give a different status.
	const words = shellTokens(command);
	let start = 0;
	for (let i = 0; i < words.length; i++) {
		const word = words[i]!;
		if (word.quoted) continue;
		if (word.text === "|") {
			if (i === start) return false; // includes || and empty stages
			start = i + 1;
		} else if (/^[;&()!<>]$|^#/.test(word.text)) return false;
	}
	const [name, mode, pattern, ...files] = words.slice(start);
	return name?.text === "grep" && mode?.text === "-c" && !!pattern?.text
		&& !pattern.text.startsWith("-") && files.length <= 1 && files.every(file => !file.text.startsWith("-"));
}

function migrationReason(bead: string, box: Box): string | null {
	const command = commandOf(box.body);
	const expected = expectedOf(box.body);
	if (command === null || expected === null) return null;
	// Peel the judge's explicit rc/exit head before looking at the output clause.
	// Status-like text inside a literal is not an explicit exit contract.
	const explicit = /^(?:rc|exit)\s+\d+(?:\s+and\s+(?=(?:prints|contains)\s+\S)|(?=\s*:|$))/i.exec(expected)?.[0] ?? "";
	if (explicit) return null;
	const output = expected.slice(explicit.length);
	const literal = /^(?:prints|contains)\s+(.+)$/i.exec(output)?.[1]?.replace(/^["'`]|["'`]$/g, "");
	const row = Object.hasOwn(MIGRATION_ROWS, bead) ? MIGRATION_ROWS[bead] : undefined;
	if (row?.letter === box.letter && row.command.test(command) && row.output.test(literal ?? output)) return row.reason;
	// The inventory also contains two numeric spellings of this same grep absence contract.
	if ((literal === "0" || /^(?:=\s*)?0$/.test(output)) && grepAbsence(command))
		return "grep -c prints 0 and exits 1 when no lines match";
	return null;
}

type MigrationItem = { bead: string; box: string; repo: string; reason: string };
type MigrationIssue = { id: string; status: string; acceptance_criteria?: string | null };

function migrationIssue(value: unknown): value is MigrationIssue {
	return !!value && typeof value === "object"
		&& "id" in value && typeof value.id === "string" && !!value.id
		&& "status" in value && typeof value.status === "string"
		&& (!("acceptance_criteria" in value) || value.acceptance_criteria === null || typeof value.acceptance_criteria === "string");
}

function migrationIssues(value: unknown): MigrationIssue[] | null {
	if (Array.isArray(value)) return value.length < MIGRATION_LIMIT && value.every(migrationIssue) ? value : null;
	if (!value || typeof value !== "object" || !("issues" in value) || !Array.isArray(value.issues)
		|| !("has_more" in value) || value.has_more !== false || !("offset" in value) || value.offset !== 0
		|| !("total" in value) || value.total !== value.issues.length || !value.issues.every(migrationIssue)) return null;
	return value.issues;
}

/** Static F04 inventory: no acceptance command or tracker write is ever issued here. */
/** `verify sweep`: classify EVERY acceptance box of every in-review bead. Verification is exhaustive rather
 * than sampled (ompkit-verify-sweep-dtwaa): a sampled pass found two undecidable boxes in five beads, and the
 * full pass names all of them. Reuses parseBoxes + unreplayableReason so the sweep and the close verb cannot
 * disagree about what a box means, and reads the tracker the way the census does (join(".beads","beads.db")). */
export interface SweepBoxRow {
	bead: string;
	box: number;
	label: string;
	kind: "DECIDABLE" | "UNPARSEABLE" | "PENDING_LIVE";
	reason: string;
}

export interface SweepSummary {
	beads: number;
	boxes: number;
	decidable: number;
	unparseable: number;
	pending_live: number;
	no_boxes: string[];
	findings: SweepBoxRow[];
}

export async function verifySweep(trackers: readonly string[]): Promise<
	{ ok: true; summary: SweepSummary } | { ok: false; database: string; reason: string }
> {
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const summary: SweepSummary = { beads: 0, boxes: 0, decidable: 0, unparseable: 0, pending_live: 0, no_boxes: [], findings: [] };
	for (const repo of new Set(trackers.map(tracker => resolve(tracker)))) {
		const database = join(repo, ".beads", "beads.db");
		try {
			if (!statSync(database, { throwIfNoEntry: false })?.isFile())
				return { ok: false, database, reason: "tracker database is missing or is not a file" };
			const listed = await run(["br", "--db", join(repo, ".beads", "beads.db"), "--no-auto-import", "--no-auto-flush", "list", "--json", "--status", "in_review"],
				{ cwd: repo, deadline_s: 15, max_output_bytes: 32 * 1024 * 1024 });
			if (listed.rc !== 0 || listed.timed_out || listed.killed)
				return { ok: false, database, reason: `br list did not complete successfully (rc ${listed.rc})` };
			if (listed.truncated || listed.total_truncated)
				return { ok: false, database, reason: "br list output exceeded the capture limit" };
			const rows = migrationIssues(JSON.parse(decoder.decode(listed.stdout)));
			if (rows === null) return { ok: false, database, reason: "br list returned invalid or incomplete tracker data" };
			for (const row of rows) {
				summary.beads += 1;
				const boxes = parseBoxes(row.acceptance_criteria ?? "");
				if (boxes.length === 0) {
					summary.no_boxes.push(row.id);
					continue;
				}
				for (const box of boxes) {
					summary.boxes += 1;
					const label = box.letter === null ? `item ${box.item}` : `[${box.letter}]`;
					if (box.phase === "live") {
						summary.pending_live += 1;
						summary.findings.push({ bead: row.id, box: box.item, label, kind: "PENDING_LIVE", reason: "a [live] box cannot replay from an export; it needs a readback child" });
						continue;
					}
					const reason = unreplayableReason(box);
					if (reason === null) {
						summary.decidable += 1;
						continue;
					}
					summary.unparseable += 1;
					summary.findings.push({ bead: row.id, box: box.item, label, kind: "UNPARSEABLE", reason: String(reason) });
				}
			}
		} catch (error) {
			return { ok: false, database, reason: error instanceof Error ? error.message : String(error) };
		}
	}
	return { ok: true, summary };
}

export async function verifyMigrationCount(trackers: readonly string[]): Promise<
	{ ok: true; items: MigrationItem[] } | { ok: false; database: string; reason: string }
> {
	const decoder = new TextDecoder("utf-8", { fatal: true });
	const items: MigrationItem[] = [];
	for (const repo of new Set(trackers.map(tracker => resolve(tracker)))) {
		const database = join(repo, ".beads", "beads.db");
		try {
			// br can initialize a missing database even for a list request.
			if (!statSync(database, { throwIfNoEntry: false })?.isFile())
				return { ok: false, database, reason: "tracker database is missing or is not a file" };
			const listed = await run(["br", "--db", join(repo, ".beads", "beads.db"), "--no-auto-import", "--no-auto-flush", "list", "--json", "--limit", String(MIGRATION_LIMIT)],
				{ cwd: repo, deadline_s: 15, max_output_bytes: 32 * 1024 * 1024 });
			if (listed.rc !== 0 || listed.timed_out || listed.killed)
				return { ok: false, database, reason: `br list did not complete successfully (rc ${listed.rc})` };
			if (listed.truncated || listed.total_truncated)
				return { ok: false, database, reason: "br list output exceeded the capture limit" };
			const rows = migrationIssues(JSON.parse(decoder.decode(listed.stdout)));
			if (rows === null) return { ok: false, database, reason: "br list returned invalid or incomplete tracker data" };
			for (const row of rows) {
				if ((row.status !== "open" && row.status !== "in_review" && row.status !== "rework") || !row.acceptance_criteria) continue;
				const boxes = parseBoxes(row.acceptance_criteria);
				for (const box of boxes) {
					const reason = migrationReason(row.id, box);
					if (reason === null) continue;
					const label = box.letter === null ? `item ${box.item}` : `[${box.letter}]`;
					items.push({ bead: row.id, box: box.letter !== null && boxes.some(other => other !== box && other.letter === box.letter)
						? `${label} (item ${box.item})` : label, repo, reason });
				}
			}
		} catch (error) {
			return { ok: false, database, reason: error instanceof SyntaxError ? "br list did not return valid JSON" : String(error) };
		}
	}
	return { ok: true, items };
}

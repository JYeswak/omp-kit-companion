import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	defaultTernIo, identifyTernSeat, observeTernSeat, ternPaneId,
	type TernObserverIo, type TernSeatBinding,
} from "./plane-tern.ts";
import { gateFleetWake, livesetProject, loadFleetLiveset, LIVESET_REMEDIATION } from "./fleet-liveset.ts";
import { composerHasText, deliverTernGoalSet, ternCtlBin } from "./send.ts";
import { parseSessionJournal } from "./session-journal.ts";

/**
 * GOALSWAP1 (ompkit-u9dmoa): one native command swaps a Tern seat's goal.
 *
 * `/goal set` alone replaces an active goal, but a drop must be proven first
 * when the seat holds a goal: the kit drops with a typed `/goal drop`, then
 * observes the pane, answers the "Drop goal?" confirmation with its first
 * option, and only then sets the new objective through the journal-proven
 * `deliverTernGoalSet`. The set itself still goes through that delivery's
 * journal proof, so a stale goal id or a different objective cannot earn
 * success. A missing confirmation is a refusal, never a guess: the set is
 * not attempted.
 */

export type GoalSwapResult =
	| { ok: true; goalId: string; objective: string; sessionFile: string; previousGoalId: string | null }
	| { ok: false; code: string; detail: string; remediation: string };

export interface GoalSwapInput {
	seat: TernSeatBinding;
	objective: string;
	io?: TernObserverIo;
	env?: NodeJS.ProcessEnv;
	pollMs?: number;
	deadlineMs?: number;
	wait?: (ms: number) => Promise<void>;
	observe?: typeof observeTernSeat;
	identify?: typeof identifyTernSeat;
	capture?: (argv: string[], env?: Record<string, string>) => { code: number; out: string };
	sendKeys?: (argv: string[], env?: Record<string, string>) => { code: number; out: string };
	setGoal?: typeof deliverTernGoalSet;
}

/** The confirmation row OMP shows when `/goal drop` is typed into a pane. */
export const GOAL_DROP_CONFIRMATION = "Drop goal?";

function fail(code: string, detail: string, remediation: string): GoalSwapResult {
	return { ok: false, code, detail, remediation };
}

function recordOf(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function goalRecord(value: unknown): { id: string; objective: string; status: string } | null {
	const record = recordOf(value);
	if (record?.type !== "mode_change" || record.mode !== "goal") return null;
	const goal = recordOf(recordOf(record.data)?.goal);
	if (goal === null || typeof goal.id !== "string" || goal.id === "" || typeof goal.objective !== "string" || typeof goal.status !== "string") return null;
	return { id: goal.id, objective: goal.objective, status: goal.status };
}

function lastGoalState(text: string): { mode: string; goal: { id: string; objective: string; status: string } | null } | null {
	let found: { mode: string; goal: { id: string; objective: string; status: string } | null } | null = null;
	for (const line of text.split("\n")) {
		if (line.trim() === "") continue;
		let value: unknown;
		try { value = JSON.parse(line); } catch { continue; }
		const record = recordOf(value);
		if (record?.type !== "mode_change" || typeof record.mode !== "string") continue;
		found = { mode: record.mode, goal: goalRecord(value) };
	}
	return found;
}

export async function goalSwap(input: GoalSwapInput): Promise<GoalSwapResult> {
	const objective = input.objective.trim();
	if (objective === "") return fail("GOALSWAP_EMPTY", "goal objective is empty", "Pass a non-empty objective; nothing was sent.");
	if (objective.split("\n").some((line) => line.trimStart().startsWith("/")))
		return fail("GOALSWAP_BAD_OBJECTIVE", "goal objective contains a line starting with /", "Pass a plain objective with no slash-command line; nothing was sent.");
	const paneId = ternPaneId(input.seat.pane);
	if (typeof input.seat.session !== "string" || !input.seat.session.trim() || paneId === null)
		return fail("PLANE_SEAT_UNBOUND", "seat needs a configured session and exact pane id; zero sends", "Address the seat as tern:<decimal block id>; nothing was sent.");
	const io = input.io ?? defaultTernIo();
	const env = input.env ?? process.env;
	const pollMs = input.pollMs ?? 50;
	const deadlineMs = input.deadlineMs ?? 20_000;
	const wait = input.wait ?? (async (ms: number) => {
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, ms);
		return promise;
	});
	const observe = input.observe ?? observeTernSeat;
	const identify = input.identify ?? identifyTernSeat;
	const capture = input.capture ?? ((argv: string[], runEnv?: Record<string, string>) => io.run(argv, runEnv));
	const sendKeys = input.sendKeys ?? ((argv: string[], runEnv?: Record<string, string>) => io.run(argv, runEnv));
	const setGoal = input.setGoal ?? deliverTernGoalSet;
	const windowKey = input.seat.windowKey?.trim() ?? "";
	const windowEnv = env === process.env ? undefined : env as Record<string, string>;
	const addressed = (action: string, ...args: string[]): string[] =>
		[ternCtlBin(), action, ...(windowKey === "" ? [] : ["--window", windowKey]), ...args];

	let observation;
	try {
		observation = await observe(input.seat, io, {});
	} catch (error) {
		return fail("OBSERVATION_UNKNOWN", `seat observation failed: ${error instanceof Error ? error.message : String(error)}`, "Inspect the seat host; the goal was not changed.");
	}
	if (observation.state === "DEAD") return fail("SEAT_DEAD", "seat pane is dead; zero sends", "Restart the seat, then swap the goal again.");
	if (observation.state !== "IDLE" || observation.runtimeBinding === null)
		return fail("OBSERVATION_UNKNOWN", `seat not provably idle (${observation.reason ?? "unknown"}); zero sends`, "Wait for the seat to settle, then swap the goal again.");
	const identity = await identify(input.seat, io, {});
	if (identity.status !== "IDENTIFIED" || identity.runtimeBinding === null)
		return fail(identity.status === "REFUSED" ? identity.code : "IDENTITY_UNKNOWN", `seat identity not bound (${identity.reason}); zero sends`, "Inspect the seat; the goal was not changed.");
	const ob = observation.runtimeBinding;
	const ib = identity.runtimeBinding;
	if (ob.sessionFile !== ib.sessionFile || ob.sessionUuid !== ib.sessionUuid
		|| ob.paneId !== ib.paneId || ob.sessionId !== ib.sessionId
		|| ob.foregroundPid !== ib.foregroundPid || ob.foregroundStarted !== ib.foregroundStarted)
		return fail("SEAT_REBOUND", "observe/identify runtime bindings differ; seat moved, zero sends", "Wait for the seat to settle, then swap the goal again.");
	const sessionFile = ob.sessionFile;
	const before = io.readSessionFile(sessionFile);
	if (before === null) return fail("ELIGIBILITY_UNKNOWN", "session file unreadable; zero sends", "Inspect the seat host; the goal was not changed.");
	const journal = parseSessionJournal(before);
	if (journal.status !== "KNOWN") return fail("ELIGIBILITY_UNSETTLED", "turn not settled; zero sends", "Wait for the seat to settle, then swap the goal again.");
	const cursorBytes = statSync(sessionFile).size;
	const held = lastGoalState(before);
	const previousGoalId = held !== null && held.mode === "goal" && held.goal !== null && held.goal.status === "active" ? held.goal.id : null;
	// Liveset precheck before any send, matching deliverToTernSeat: an enforcing
	// liveset that marks this seat asleep or operator-only refuses here, before
	// `/goal drop` is typed, so the drop never runs after the gate.
	const liveset = loadFleetLiveset(env);
	if (liveset.enforcement === "enforce") {
		const heldByLiveset = gateFleetWake(liveset, { seat: `tern:${paneId}`, project: livesetProject(ob.cwd) },
			{ action: "goal-swap", incomplete: livesetProject(ob.cwd) === null });
		if (heldByLiveset !== null) return fail(heldByLiveset.code, heldByLiveset.detail, LIVESET_REMEDIATION);
	}
	// Composer guard before typing: a draft in the pane would swallow the drop
	// line. Only a capture proving an empty composer admits the type.
	const preDrop = capture(addressed("capture", paneId), windowEnv);
	if (preDrop.code !== 0)
		return fail("GOALSWAP_COMPOSER_UNKNOWN", `pane capture failed (exit ${preDrop.code}); composer state unknown`, "Inspect the seat composer; nothing was sent.");
	if (composerHasText(preDrop.out))
		return fail("GOALSWAP_COMPOSER_DRAFT", "composer holds text; typing /goal drop would merge into the draft", "Clear the composer first, then swap the goal again.");

	const dropDispatch = io.run(addressed("send", paneId, "text", "/goal drop"), windowEnv);
	if (dropDispatch.code !== 0)
		return fail("GOALSWAP_DROP_DISPATCH_FAILED", `tern send of /goal drop failed (exit ${dropDispatch.code})`, "Inspect the seat; the goal was not changed.");

	const polls = Math.max(1, Math.ceil(deadlineMs / pollMs));
	let confirmed = false;
	for (let poll = 0; poll < polls; poll++) {
		if (poll > 0) await wait(pollMs);
		const captured = capture(addressed("capture", paneId), windowEnv);
		if (captured.code === 0 && captured.out.includes(GOAL_DROP_CONFIRMATION)) {
			confirmed = true;
			break;
		}
		const current = io.readSessionFile(sessionFile);
		if (current !== null && current.length > cursorBytes) {
			const state = lastGoalState(current);
			if (state !== null && state.mode !== "goal" && state.goal === null) {
				return fail("GOALSWAP_DROP_UNCONFIRMED", "journal shows a goal-less mode_change but the drop confirmation was never observed", "Do not set the goal until the drop confirmation is observed; the goal was not changed.");
			}
		}
	}
	if (!confirmed)
		return fail("GOALSWAP_CONFIRM_MISSING", "drop confirmation never appeared in the bound pane", "The set was not attempted; drop the goal by hand and set it again.");

	const answered = sendKeys(addressed("send", paneId, "keys", "Enter"), windowEnv);
	if (answered.code !== 0)
		return fail("GOALSWAP_CONFIRM_FAILED", `confirmation keypress failed (exit ${answered.code})`, "Inspect the seat; the goal was not changed.");

	let dropProven = false;
	for (let poll = 0; poll < polls; poll++) {
		if (poll > 0) await wait(pollMs);
		const current = io.readSessionFile(sessionFile);
		if (current === null || current.length <= cursorBytes) continue;
		const state = lastGoalState(current);
		if (state !== null && state.mode !== "goal" && state.goal === null) { dropProven = true; break; }
	}
	if (!dropProven)
		return fail("GOALSWAP_DROP_UNPROVEN", "drop confirmation answered but no goal-less mode_change followed", "Inspect the seat journal; the goal was not changed.");

	const dropDir = join(env.XDG_STATE_HOME ?? join(env.HOME ?? "", ".local", "state"), "omp-kit", "send-drop");
	const sent = await setGoal({
		seat: input.seat, objective, io, dropDir,
		...(env === process.env ? {} : { env }),
		pollMs, deadlineMs, untilDeliveredMs: deadlineMs,
		...(input.wait !== undefined ? { wait: input.wait } : {}),
	});
	if (sent.status !== "OK" || sent.goalProof === undefined)
		return fail(sent.code || "GOALSWAP_SET_UNPROVEN", `set unproven: ${sent.detail}`, "Inspect the seat journal, then swap the goal again.");
	const proof = sent.goalProof;
	if (proof.objective !== objective)
		return fail("GOALSWAP_OBJECTIVE_MISMATCH", "journal goal objective differs from the requested objective", "Inspect the seat journal; the goal was not changed.");
	if (previousGoalId !== null && proof.goalId === previousGoalId)
		return fail("GOALSWAP_STALE_ID", "journal goal id is the previous goal id, not a fresh goal", "Inspect the seat journal; the goal was not changed.");
	return { ok: true, goalId: proof.goalId, objective: proof.objective, sessionFile, previousGoalId };
}

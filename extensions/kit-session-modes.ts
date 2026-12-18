/**
 * kit-session-modes (NATIVEMODES1 ompkit-df90aq): arm a seat goal through omp's
 * own mode API instead of typing text at a seat pane.
 *
 * Native surface (omp 0.2.220 era): `ctx.sessionModes` on interactive TUI
 * sessions with `getState()` and `set()` for plan, vibe, goal and loop. Goal
 * arming is `set({ mode: "goal", action: "enter" | "resume", objective,
 * tokenBudget })`. Refusals are typed (`busy`, `conflict`, `disabled`,
 * `invalid_request`). Goal mode then continues itself: each terminal
 * `agent_end` queues a hidden goal-continuation turn while the goal stays
 * active, so the kit records delivery from the typed result rather than
 * inferring it from scrollback.
 *
 * This module is transport only: it calls `sessionModes.set()` and maps the
 * typed outcome. Prompt templates, objectives and refusal checks stay in the
 * kit; the bare-shell fallback (no live omp session) stays a labelled
 * respawn, never a keystroke replay.
 */

export type SessionModeRefusal = "busy" | "conflict" | "disabled" | "invalid_request";

export type GoalArmCode = "ok" | "changed" | SessionModeRefusal;

export interface GoalArmRequest {
	objective: string;
	tokenBudget?: number;
	resume?: boolean;
}

export interface GoalArmResult {
	delivered: boolean;
	code: GoalArmCode;
	state?: unknown;
}

export interface SessionModesPort {
	getState?: () => unknown | Promise<unknown>;
	set: (req: Record<string, unknown>) => unknown | Promise<unknown>;
}

export interface GoalArmHost {
	sessionModes?: SessionModesPort;
}

const REFUSALS: readonly SessionModeRefusal[] = ["busy", "conflict", "disabled", "invalid_request"];

export function isRefusalCode(value: unknown): value is SessionModeRefusal {
	return typeof value === "string" && (REFUSALS as readonly string[]).includes(value);
}

function refusalOf(value: unknown): SessionModeRefusal | null {
	if (value === null || value === undefined) return null;
	if (isRefusalCode(value)) return value;
	if (typeof value === "object") {
		const record = value as Record<string, unknown>;
		for (const key of ["code", "refusal", "reason", "error"]) {
			if (isRefusalCode(record[key])) return record[key] as SessionModeRefusal;
		}
		// Some hosts reject with { name, message }: map a refusal token found
		// in the message rather than treating every rejection as a refusal.
		const message = record["message"];
		if (typeof message === "string") {
			const lower = message.toLowerCase();
			for (const code of REFUSALS) {
				if (lower.includes(code)) return code;
			}
		}
	}
	if (value instanceof Error) {
		const code = (value as Error & { code?: unknown }).code;
		if (isRefusalCode(code)) return code;
		const lower = value.message.toLowerCase();
		for (const refusal of REFUSALS) {
			if (lower.includes(refusal)) return refusal;
		}
	}
	if (typeof value === "string") {
		const lower = value.toLowerCase();
		for (const code of REFUSALS) {
			if (lower.includes(code)) return code;
		}
	}
	return null;
}

function resultOfSettled(outcome: unknown): GoalArmResult {
	if (outcome === null || outcome === undefined) return { delivered: true, code: "ok" };
	if (typeof outcome === "boolean") return { delivered: outcome, code: outcome ? "ok" : "conflict" };
	if (typeof outcome === "object") {
		const record = outcome as Record<string, unknown>;
		const refusal = refusalOf(record["code"] ?? record["refusal"] ?? record["reason"]);
		if (record["ok"] === false || refusal !== null) {
			return { delivered: false, code: refusal ?? "conflict", state: record["state"] };
		}
		if (record["changed"] === true) return { delivered: true, code: "changed", state: record["state"] ?? outcome };
		if (record["ok"] === true) return { delivered: true, code: "ok", state: record["state"] ?? outcome };
		if (typeof record["delivered"] === "boolean") {
			const delivered = record["delivered"];
			if (!delivered) return { delivered: false, code: refusal ?? "conflict", state: record["state"] };
			return { delivered: true, code: "ok", state: record["state"] ?? outcome };
		}
		// A state-shaped reply with no refusal marker is an applied transition.
		if (typeof record["mode"] === "string" || record["state"] !== undefined) {
			return { delivered: true, code: "ok", state: outcome };
		}
	}
	return { delivered: true, code: "ok", state: outcome };
}

/**
 * Arm (or re-arm) the seat goal through the native mode API. Enter starts a
 * fresh goal objective; resume continues a held one. A seat whose draft area
 * holds uncommitted text is armed without touching that text: this transport
 * never opens the draft area, it only calls `sessionModes.set()`. A refused
 * transition resolves to its typed code with `delivered: false`, never as
 * delivered. No live session (`host.sessionModes` absent) resolves to
 * `disabled`, whose caller-side remedy is a respawn (SEATDOWN1).
 */
export async function armSeatGoal(host: GoalArmHost, req: GoalArmRequest): Promise<GoalArmResult> {
	if (typeof req.objective !== "string" || req.objective.trim().length === 0) {
		return { delivered: false, code: "invalid_request" };
	}
	const modes = host.sessionModes;
	if (!modes || typeof modes.set !== "function") {
		return { delivered: false, code: "disabled" };
	}
	const body: Record<string, unknown> = {
		mode: "goal",
		action: req.resume === true ? "resume" : "enter",
		objective: req.objective,
	};
	if (typeof req.tokenBudget === "number" && Number.isFinite(req.tokenBudget) && req.tokenBudget > 0) {
		body["tokenBudget"] = Math.floor(req.tokenBudget);
	}
	let outcome: unknown;
	try {
		outcome = await modes.set(body);
	} catch (err) {
		const refusal = refusalOf(err);
		return { delivered: false, code: refusal ?? "conflict" };
	}
	return resultOfSettled(outcome);
}

/** Read-only snapshot of the live mode state, or null when there is no live session. */
export async function readModeState(host: GoalArmHost): Promise<unknown> {
	const modes = host.sessionModes;
	if (!modes || typeof modes.getState !== "function") return null;
	return await modes.getState();
}

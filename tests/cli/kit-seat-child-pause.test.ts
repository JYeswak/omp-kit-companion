/**
 * SEATSTATE1a child-session and paused-goal boxes (ompkit-5197gm.5):
 *  - planted: a child session (`ctx.agent.kind !== "main"`) never consumes the parent inbox.
 *  - planted: the mode handler refuses a Joshua-paused goal (J-2026-12-18-20) from the goal
 *    state the extension itself observed: the `goal_updated` event (`state.enabled === false` or
 *    `goal.status === "paused"`) and the `goal_paused` mode from `sessionModes.getState()`.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { seatRecordPath } from "../../extensions/kit-seat.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeHarness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

test("planted: a child session never consumes the parent inbox; the parent's own main seat does", async () => {
	const parent = await makeHarness();
	const request = parent.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" } });
	const child = await parent.restart({ agentKind: "sub", sessionId: "33333333-3333-4333-8333-333333333333" });
	const childSessionFile = child.sessionFile;
	await child.fire("session_start");
	await child.tick();
	expect(child.setCalls).toEqual([]);
	expect(child.receiptOf(request.requestId)).toBeNull();
	expect(child.requestExists(request.requestId)).toBe(true);
	expect(existsSync(seatRecordPath(parent.stateDir, childSessionFile, parent.pane))).toBe(false);
	// The parent's main session drains the same inbox.
	await parent.fire("session_start");
	expect(parent.receiptOf(request.requestId)).toMatchObject({ status: "accepted", ok: true, code: "OK" });
	expect(parent.setCalls).toEqual([{ mode: "plan", action: "enter" }]);
}, fixtureDeadlineS() * 1000);

test("planted: a goal observed paused by goal_updated (state.enabled=false) refuses resume and enter, and active re-enables resume", async () => {
	const h = await makeHarness();
	await h.fire("session_start");
	// Real observed path: the goal_updated event carries state.enabled === false (kit-goal-state's goal_paused).
	await h.fire("goal_updated", { goal: { id: "g1", status: "paused", updatedAt: 1 }, state: { enabled: false } });
	const resume = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "resume" } });
	const enter = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "enter", objective: "restart" } });
	await h.tick();
	expect(h.setCalls).toEqual([]);
	expect(h.receiptOf(resume.requestId)).toMatchObject({
		status: "refused",
		ok: false,
		code: "JOSHUA_PAUSED_GOAL",
		state: h.modeState,
	});
	expect(h.receiptOf(enter.requestId)).toMatchObject({ status: "refused", ok: false, code: "JOSHUA_PAUSED_GOAL" });
	expect(h.requestExists(resume.requestId)).toBe(false);
	expect(h.requestExists(enter.requestId)).toBe(false);
	// The pause policy is narrow: pause is still accepted by the native handler.
	const pause = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "pause" } });
	await h.tick();
	expect(h.setCalls).toEqual([{ mode: "goal", action: "pause" }]);
	expect(h.receiptOf(pause.requestId)).toMatchObject({ status: "accepted", ok: true, code: "OK" });
	// Once the observed goal is active again (goal_updated enabled true), resume is accepted.
	await h.fire("goal_updated", { goal: { id: "g1", status: "active", updatedAt: 2 }, state: { enabled: true } });
	const resumed = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "resume" } });
	await h.tick();
	expect(h.setCalls).toEqual([{ mode: "goal", action: "pause" }, { mode: "goal", action: "resume" }]);
	expect(h.receiptOf(resumed.requestId)).toMatchObject({ status: "accepted", ok: true, code: "OK" });
}, fixtureDeadlineS() * 1000);

test("planted: a goal_paused mode from sessionModes.getState() refuses resume without any prior event", async () => {
	const h = await makeHarness();
	// Real observed path: the mode state itself reports goal.status === "paused" (goal-state.ts:85).
	h.modeState.goal = { status: "paused", objective: "finish the bead" };
	await h.fire("session_start");
	const request = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "resume" } });
	await h.tick();
	expect(h.setCalls).toEqual([]);
	expect(h.receiptOf(request.requestId)).toMatchObject({
		status: "refused",
		ok: false,
		code: "JOSHUA_PAUSED_GOAL",
		state: h.modeState,
	});
	expect(h.requestExists(request.requestId)).toBe(false);
}, fixtureDeadlineS() * 1000);

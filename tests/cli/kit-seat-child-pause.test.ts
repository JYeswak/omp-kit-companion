/**
 * SEATSTATE1a child-session and paused-goal boxes (ompkit-5197gm.5):
 *  - planted: a child session (`ctx.agent.kind !== "main"`) never consumes the parent inbox.
 *  - planted: the mode handler refuses a Joshua-paused goal (J-2026-12-18-20) with a named code.
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { joshuaPauseMarkerPath, seatRecordPath } from "../../extensions/kit-seat.ts";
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

test("planted: the mode handler refuses a Joshua-paused goal with JOSHUA_PAUSED_GOAL and never calls set()", async () => {
	const h = await makeHarness();
	const marker = joshuaPausedMarker(h.stateDir);
	await h.fire("session_start");
	const resume = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "resume" } });
	const enter = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "enter", objective: "keep working" } });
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
	// The pause policy is narrow: a pause request is still accepted by the native handler.
	const pause = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "pause" } });
	await h.tick();
	expect(h.setCalls).toEqual([{ mode: "goal", action: "pause" }]);
	expect(h.receiptOf(pause.requestId)).toMatchObject({ status: "accepted", ok: true, code: "OK" });
	expect(existsSync(marker)).toBe(true);
}, fixtureDeadlineS() * 1000);

test("planted: a malformed Joshua pause marker fails closed with the named refusal", async () => {
	const h = await makeHarness();
	const marker = joshuaPausedMarker(h.stateDir);
	writeFileSync(marker, "{");
	const request = h.writeRequest({ kind: "mode", payload: { mode: "goal", action: "resume" } });
	await h.fire("session_start");
	expect(h.setCalls).toEqual([]);
	expect(h.receiptOf(request.requestId)).toMatchObject({ ok: false, code: "JOSHUA_PAUSED_GOAL", status: "refused" });
}, fixtureDeadlineS() * 1000);

function joshuaPausedMarker(stateDir: string): string {
	const path = joshuaPauseMarkerPath(stateDir);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({ paused: true, by: "joshua", at: 1_000 }));
	return path;
}

/**
 * SEATSTATE1a drain and binding boxes (ompkit-5197gm.5):
 *  - planted: after a restart (`session_start`/`session_switch`) pending request files drain
 *    immediately.
 *  - planted: a stale (repo, session_id, session_file, pane_id) or reused-pane request is rejected
 *    by name.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { SEAT_MAX_REQUEST_BYTES, seatRequestPath } from "../../extensions/kit-seat.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeHarness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

test("planted: a pending request drains immediately on session_start without waiting for a tick", async () => {
	const h = await makeHarness();
	const request = h.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" } });
	await h.fire("session_start");
	expect(h.receiptOf(request.requestId)).toMatchObject({ status: "accepted", ok: true, code: "OK", state: h.modeState });
	expect(h.setCalls).toEqual([{ mode: "plan", action: "enter" }]);
	expect(h.requestExists(request.requestId)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("planted: session_switch drains immediately, clears the old timer and re-arms one poller", async () => {
	const h = await makeHarness();
	await h.fire("session_start");
	expect(h.timers.armed).toBe(1);
	const request = h.writeRequest({ kind: "mode", payload: { mode: "vibe", action: "enter" } });
	await h.fire("session_switch");
	expect(h.receiptOf(request.requestId)).toMatchObject({ status: "accepted", ok: true, code: "OK" });
	expect(h.setCalls).toEqual([{ mode: "vibe", action: "enter" }]);
	expect(h.timers.cleared).toBe(1);
	expect(h.timers.armed).toBe(2);
}, fixtureDeadlineS() * 1000);

test.each([
	["repo", "repo"],
	["session_id", "session_id"],
	["session_file", "session_file"],
] as const)("planted: a stale %s binding is rejected by name as STALE_SESSION", async (_label, field) => {
	const h = await makeHarness();
	await h.fire("session_start");
	const over = field === "repo"
		? { repo: `${h.repo}-other` }
		: field === "session_id"
			? { session_id: "99999999-9999-4999-8999-999999999999" }
			: { session_file: `${h.sessionFile}.other` };
	const request = h.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" }, ...over });
	await h.tick();
	expect(h.receiptOf(request.requestId)).toMatchObject({
		status: "refused",
		ok: false,
		code: "STALE_SESSION",
		state: null,
		request_id: request.requestId,
		payload_sha256: request.sha256,
	});
	expect(h.setCalls).toEqual([]);
	expect(h.requestExists(request.requestId)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("planted: a reused-pane request addressed to another pane is rejected by name as PANE_REUSED", async () => {
	const h = await makeHarness();
	await h.fire("session_start");
	const request = h.writeRequest({
		kind: "mode",
		payload: { mode: "plan", action: "enter" },
		pane_id: "999999",
	});
	await h.tick();
	expect(h.receiptOf(request.requestId)).toMatchObject({
		status: "refused",
		ok: false,
		code: "PANE_REUSED",
		state: null,
		pane_id: "999999",
	});
	expect(h.setCalls).toEqual([]);
	expect(h.requestExists(request.requestId)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("an oversized peer request is refused as INVALID_REQUEST and unlinked without being parsed", async () => {
	const h = await makeHarness();
	await h.fire("session_start");
	const requestId = "too-big-1";
	const path = seatRequestPath(h.stateDir, h.pane, requestId);
	mkdirSync(join(h.stateDir, "requests", h.pane), { recursive: true });
	writeFileSync(path, "x".repeat(SEAT_MAX_REQUEST_BYTES + 1));
	await h.tick();
	expect(h.receiptOf(requestId)).toMatchObject({
		status: "refused",
		ok: false,
		code: "INVALID_REQUEST",
		request_id: requestId,
	});
	expect(h.requestExists(requestId)).toBe(false);
	expect(h.setCalls).toEqual([]);
}, fixtureDeadlineS() * 1000);

/**
 * SEATSTATE1a receipt boxes (ompkit-5197gm.5):
 *  - control: a mode request file against a TUI seat is executed by its own extension and writes
 *    an accepted receipt with {ok, code, state} before any turn starts.
 *  - planted: an idle seat sent a message without triggerTurn:true records accepted only and never
 *    delivered until turn_start/agent_start is observed; the receipt carries the binding fields.
 */
import { afterAll, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeHarness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

test("control: a TUI seat executes its mode request and writes an accepted receipt before any turn starts", async () => {
	const h = await makeHarness();
	const request = h.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" } });
	await h.fire("session_start");
	expect(h.setCalls).toEqual([{ mode: "plan", action: "enter" }]);
	const receipt = h.receiptOf(request.requestId);
	expect(receipt).toMatchObject({
		status: "accepted",
		ok: true,
		code: "OK",
		state: h.modeState,
		changed: true,
	});
	expect(receipt?.ok).toBe(true);
	expect(receipt?.code).toBe("OK");
	expect(receipt?.state).toEqual(h.modeState);
	expect(h.sent).toEqual([]);
	expect(h.requestExists(request.requestId)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("planted: an idle message without triggerTurn records accepted only until turn_start is observed", async () => {
	const h = await makeHarness({ idle: true });
	const request = h.writeRequest({ kind: "message", payload: { content: "follow this up", deliverAs: "nextTurn" } });
	await h.fire("session_start");
	expect(h.sent).toEqual([{ customType: "kit-seat", content: "follow this up", deliverAs: "nextTurn", triggerTurn: false }]);
	const accepted = h.receiptOf(request.requestId);
	expect(accepted).toMatchObject({
		status: "accepted",
		ok: true,
		code: "OK",
		state: null,
		request_id: request.requestId,
		payload_sha256: request.sha256,
		repo: realpathSync(h.repo),
		session_id: h.sessionId,
		session_file: realpathSync(h.sessionFile),
		pane_id: h.pane,
		nonce: request.nonce,
	});
	expect(accepted?.deliver_as).toBe("nextTurn");
	expect(accepted?.trigger_turn).toBe(false);
	// No delivery event observed yet: ticking never promotes accepted to delivered.
	await h.tick();
	expect(h.receiptOf(request.requestId)?.status).toBe("accepted");
	expect(h.receiptOf(request.requestId)?.delivered_at).toBeUndefined();
	// turn_start is the delivery proof.
	await h.fire("turn_start");
	const delivered = h.receiptOf(request.requestId);
	expect(delivered).toMatchObject({
		status: "delivered",
		ok: true,
		code: "OK",
		request_id: request.requestId,
		payload_sha256: request.sha256,
		repo: realpathSync(h.repo),
		session_id: h.sessionId,
		session_file: realpathSync(h.sessionFile),
		pane_id: h.pane,
		nonce: request.nonce,
		observed: "turn_start",
	});
	expect(typeof delivered?.delivered_at).toBe("number");
}, fixtureDeadlineS() * 1000);

test("planted: agent_start is the other delivery proof, and a receipt never claims delivered before it", async () => {
	const h = await makeHarness({ idle: true });
	const request = h.writeRequest({ kind: "message", payload: { content: "second", triggerTurn: true } });
	await h.fire("session_start");
	expect(h.sent[0]).toMatchObject({ content: "second", triggerTurn: true, deliverAs: "nextTurn" });
	expect(h.receiptOf(request.requestId)?.status).toBe("accepted");
	await h.fire("agent_start");
	const delivered = h.receiptOf(request.requestId);
	expect(delivered).toMatchObject({ status: "delivered", ok: true, code: "OK", observed: "agent_start" });
	expect(delivered?.request_id).toBe(request.requestId);
	expect(delivered?.nonce).toBe(request.nonce);
}, fixtureDeadlineS() * 1000);

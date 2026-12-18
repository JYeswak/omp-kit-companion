/**
 * SEATSTATE1a lifecycle boxes (ompkit-5197gm.5):
 *  - planted: a `busy` (compaction) refusal is retried until the session settles and is never
 *    written as delivered.
 *  - planted: a request left claimed across a simulated crash is reconciled by request_id without
 *    replay (`UNKNOWN_NOT_REPLAYED`).
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeHarness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

test("planted: a busy refusal is retried until the session settles and is never written as delivered", async () => {
	let busy = true;
	const h = await makeHarness({
		setMode: (_request, state) => busy
			? { ok: false, code: "busy", message: "compaction in flight", state }
			: { ok: true, changed: true, state },
	});
	const request = h.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" } });
	await h.fire("session_start");
	expect(h.setCalls).toHaveLength(1);
	expect(h.receiptOf(request.requestId)).toMatchObject({
		status: "retrying",
		ok: false,
		code: "busy",
		state: h.modeState,
	});
	expect(h.requestExists(request.requestId)).toBe(true);
	// Still compacting: a tick retries but never promotes to delivered.
	await h.tick();
	expect(h.setCalls).toHaveLength(2);
	expect(h.receiptOf(request.requestId)).toMatchObject({ status: "retrying", ok: false, code: "busy" });
	expect(h.receiptOf(request.requestId)?.status).not.toBe("delivered");
	// Session settles: the retry succeeds and the receipt becomes accepted, never delivered by the mode call.
	busy = false;
	await h.tick();
	expect(h.setCalls).toHaveLength(3);
	const settled = h.receiptOf(request.requestId);
	expect(settled).toMatchObject({ status: "accepted", ok: true, code: "OK", state: h.modeState });
	expect(settled?.status).not.toBe("delivered");
	expect(h.requestExists(request.requestId)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("planted: a request left claimed across a simulated crash is reconciled by request_id without replay", async () => {
	const h = await makeHarness();
	const request = h.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" } });
	// Simulate a crash after the claim marker was written and before a receipt: no receipt exists.
	writeFileSync(request.claimPath, JSON.stringify({ request_id: request.requestId, pid: 999999, claimed_at: 1 }));
	expect(existsSync(request.receiptPath)).toBe(false);
	// A fresh extension load sees the stale claim.
	const restarted = await h.restart();
	await restarted.fire("session_start");
	const receipt = restarted.receiptOf(request.requestId);
	expect(receipt).toMatchObject({
		status: "reconciled",
		ok: false,
		code: "UNKNOWN_NOT_REPLAYED",
		state: null,
		request_id: request.requestId,
		payload_sha256: request.sha256,
		nonce: request.nonce,
		pane_id: restarted.pane,
	});
	expect(restarted.setCalls).toEqual([]);
	expect(restarted.requestExists(request.requestId)).toBe(false);
	expect(existsSync(request.claimPath)).toBe(false);
	// Boot again: the request was reconciled once and is not replayed or rewritten.
	const again = await restarted.restart();
	await again.fire("session_start");
	expect(again.setCalls).toEqual([]);
	expect(again.receiptOf(request.requestId)?.code).toBe("UNKNOWN_NOT_REPLAYED");
}, fixtureDeadlineS() * 1000);

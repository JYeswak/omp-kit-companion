/**
 * SEATSTATE1a lifecycle boxes (ompkit-5197gm.5):
 *  - planted: a `busy` (compaction) refusal is retried once per tick until the session settles
 *    and is never written as delivered; overlapping ticks cannot double-invoke a native call.
 *  - planted: a request left claimed across a simulated crash is reconciled by request_id without
 *    replay (`UNKNOWN_NOT_REPLAYED`).
 */
import { afterAll, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeHarness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

test("planted: a busy refusal retries exactly once per tick until settled and is never written as delivered", async () => {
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
	// Still compacting: one tick means exactly one more native call, never a delivered receipt.
	await h.tick();
	expect(h.setCalls).toHaveLength(2);
	expect(h.receiptOf(request.requestId)).toMatchObject({ status: "retrying", ok: false, code: "busy" });
	expect(h.receiptOf(request.requestId)?.status).not.toBe("delivered");
	// Session settles: the next tick makes exactly one native call and writes accepted, never delivered.
	busy = false;
	await h.tick();
	expect(h.setCalls).toHaveLength(3);
	const settled = h.receiptOf(request.requestId);
	expect(settled).toMatchObject({ status: "accepted", ok: true, code: "OK", state: h.modeState });
	expect(settled?.status).not.toBe("delivered");
	expect(h.requestExists(request.requestId)).toBe(false);
	// Nothing left to retry: another tick makes no call.
	await h.tick();
	expect(h.setCalls).toHaveLength(3);
}, fixtureDeadlineS() * 1000);

test("planted: overlapping ticks await one in-flight native call and never double-invoke it", async () => {
	const pending: Array<(value: unknown) => void> = [];
	const h = await makeHarness({
		setMode: (_request, state) => {
			const deferred = Promise.withResolvers<unknown>();
			pending.push((value: unknown) => deferred.resolve(value ?? { ok: false, code: "busy", state }));
			return deferred.promise;
		},
	});
	const request = h.writeRequest({ kind: "mode", payload: { mode: "plan", action: "enter" } });
	const start = h.fire("session_start");
	// A second drain (timer tick) starts while the first set() is still awaiting.
	await h.tick();
	expect(h.setCalls).toHaveLength(1);
	expect(pending).toHaveLength(1);
	pending.shift()!({ ok: false, code: "busy", state: h.modeState });
	await start;
	expect(h.setCalls).toHaveLength(1);
	expect(h.receiptOf(request.requestId)).toMatchObject({ status: "retrying", ok: false, code: "busy" });
	// The next tick makes one new call; a concurrent tick during that call makes none.
	const settling = h.tick();
	await h.tick();
	expect(h.setCalls).toHaveLength(2);
	expect(pending).toHaveLength(1);
	pending.shift()!({ ok: true, changed: true, state: h.modeState });
	await settling;
	expect(h.setCalls).toHaveLength(2);
	expect(h.receiptOf(request.requestId)).toMatchObject({ status: "accepted", ok: true, code: "OK" });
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

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type * as CallbackModule from "../../extensions/kit-callback.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeHarness, type Harness } from "./kit-seat-harness.ts";

// The parent plant swaps only the runtime module under test.
const { dispatchAgentCallback, resetCallbackDedupe } = await import(
	process.env.CALLBACK_NATIVE_MODULE ?? "../../extensions/kit-callback.ts"
) as typeof CallbackModule;

afterEach(resetCallbackDedupe);

const pane = "tern:424243";
const text = "DONE callback fixture completed";
const event = { messages: [{ role: "assistant", content: text }] };

function callbackDeps(h: Harness): CallbackModule.CallbackDeps {
	const configDir = join(h.root, ".config", "omp-kit");
	mkdirSync(configDir, { recursive: true });
	writeFileSync(join(configDir, "fleet-watch.json"), JSON.stringify({ sessions: [{
		workerPanes: [pane], coordinatorPane: `tern:${h.pane}`, coordinatorSession: `fixture-${basename(h.root)}`,
	}] }));
	return { home: h.root, pane, env: { KIT_SEAT_STATE_DIR: h.stateDir } };
}

test("planted: a non-running coordinator returns an undelivered NO_SEAT result and gets no request", async () => {
	const h = await makeHarness();
	try {
		const result = await dispatchAgentCallback(event, callbackDeps(h));
		expect(result).toMatchObject({ status: "REFUSED", code: "NO_SEAT", sends: 0, receiptPath: null });
		expect(h.inboxFiles()).toEqual([]);
	} finally {
		h.owned?.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("a coordinator that stops responding leaves one recoverable request and no delivered receipt", async () => {
	const h = await makeHarness();
	try {
		await h.fire("session_start");
		let clock = 1_000;
		const deps = { ...callbackDeps(h), now: () => clock, wait: async (ms: number) => { clock += ms; } };
		const result = await dispatchAgentCallback(event, deps);
		expect(result).toMatchObject({ status: "NOT_DELIVERED", code: "SEAT_RECEIPT_TIMEOUT", receipt: null });
		if (!result || result.status !== "NOT_DELIVERED") throw new Error("expected an undelivered request");
		expect(h.requestExists(result.requestId)).toBe(true);
		expect(await dispatchAgentCallback(event, deps)).toBe(false);
		expect(h.inboxFiles()).toEqual([basename(result.requestPath)]);
	} finally {
		h.owned?.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("a continued turn sends nothing; the terminal turn reaches the coordinator and returns its receipt", async () => {
	const h = await makeHarness();
	try {
		await h.fire("session_start");
		const deps = {
			...callbackDeps(h), pane: undefined, env: { KIT_SEAT_STATE_DIR: h.stateDir, TERN_PANE: "424243" },
			now: () => 1_000,
			wait: async () => { await h.tick(); await h.fire("turn_start"); },
		};
		expect(await dispatchAgentCallback({ ...event, willContinue: true }, deps)).toBe(false);
		expect(h.inboxFiles()).toEqual([]);
		const result = await dispatchAgentCallback(event, deps);
		expect(h.sent).toEqual([{ customType: "kit-seat", content: text, deliverAs: "followUp", triggerTurn: true }]);
		expect(result).toMatchObject({ status: "DELIVERED", sends: 1, receipt: { status: "delivered", observed: "turn_start" } });
	} finally {
		h.owned?.cleanup();
	}
}, fixtureDeadlineS() * 1000);

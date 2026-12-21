import { afterEach, expect, test } from "bun:test";
import { fixtureDeadlineS } from "../tests/cli/fixture-process.ts";
import { makeHarness } from "../tests/cli/kit-seat-harness.ts";
import { dispatchAgentCallback, resetCallbackDedupe, type AgentEndEvent } from "./kit-callback.ts";

afterEach(resetCallbackDedupe);

function doneEvent(text: string, willContinue?: boolean): AgentEndEvent {
	return { willContinue, messages: [{ role: "assistant", content: [{ type: "text", text }] }] };
}

async function callbackFixture() {
	const h = await makeHarness();
	const coordinatorPane = `tern:${h.pane}`;
	const worker = "tern:424243";
	return {
		h, worker, coordinatorPane,
		deps: {
			home: h.root, pane: worker, env: { AGENT_NAME: "CobaltJaguar", KIT_SEAT_STATE_DIR: h.stateDir },
			readConfig: () => ({ sessions: [{ coordinatorPane, workerPanes: [worker] }] }),
			now: () => 1_000,
			wait: async () => { await h.tick(); await h.fire("turn_start"); },
		},
	};
}

test("agent_end sends one verbatim DONE callback and dedupes the next identical event", async () => {
	const { h, deps } = await callbackFixture();
	try {
		await h.fire("session_start");
		const text = "DONE ompkit-h1ws 74e0b84 evidence; NEXT ready";
		const event = doneEvent(`Progress first\n${text}\nTrailing prose`);
		expect(await dispatchAgentCallback(event, deps)).toMatchObject({ status: "DELIVERED" });
		expect(await dispatchAgentCallback(event, deps)).toBe(false);
		expect(h.sent.map((message) => message.content)).toEqual([text]);
	} finally {
		h.owned?.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("agent_end sends IDLE with a bounded excerpt when no DONE line exists", async () => {
	const { h, deps, worker } = await callbackFixture();
	try {
		await h.fire("session_start");
		const event = doneEvent("No callback here\n" + "x".repeat(400));
		expect(await dispatchAgentCallback(event, deps)).toMatchObject({ status: "DELIVERED" });
		expect(h.sent.map((message) => message.content)).toEqual([
			`IDLE ${worker} CobaltJaguar: No callback here ${"x".repeat(200 - "No callback here ".length)}`,
		]);
	} finally {
		h.owned?.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("agent_end sends nothing for missing config, coordinator panes, and continuations", async () => {
	const { h, deps, coordinatorPane } = await callbackFixture();
	try {
		await h.fire("session_start");
		expect(await dispatchAgentCallback(doneEvent("DONE x"), { ...deps, readConfig: undefined })).toBe(false);
		expect(await dispatchAgentCallback(doneEvent("DONE x"), {
			...deps, pane: h.pane, readConfig: () => ({ sessions: [{ coordinatorPane, workerPanes: [coordinatorPane] }] }),
		})).toBe(false);
		expect(await dispatchAgentCallback(doneEvent("DONE x", true), deps)).toBe(false);
		expect(h.inboxFiles()).toEqual([]);
		expect(h.sent).toEqual([]);
	} finally {
		h.owned?.cleanup();
	}
}, fixtureDeadlineS() * 1000);

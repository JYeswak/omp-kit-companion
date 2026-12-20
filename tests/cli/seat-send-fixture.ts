import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { proveSend, type ProvenSend } from "../../src/send.ts";
import { seatInboxDir } from "../../extensions/kit-seat.ts";
import { makeHarness, type Harness } from "./kit-seat-harness";
export { seatInboxDir };

export interface SeatSendFixture {
	h: Harness;
	root: string;
	dropDir: string;
	env: NodeJS.ProcessEnv;
	now: () => number;
	wait: (ms: number) => Promise<void>;
	prove: (over: Partial<Parameters<typeof proveSend>[0]>) => Promise<ProvenSend>;
}

/**
 * A real in-process kit-seat. `wait` advances a synthetic clock and drains one request on
 * its first call: default delivery is tick + turn_start; custom onWait can
 * stop at an accepted receipt or write a refusal receipt.
 */
export async function seatSendFixture(opts: {
	scratch: string;
	pane?: string;
	onWait?: (h: Harness, clock: number) => Promise<void>;
	beforePublish?: boolean;
}): Promise<SeatSendFixture> {
	const pane = opts.pane ?? "1";
	const root = join(opts.scratch, `seat-${Math.random().toString(36).slice(2)}`);
	mkdirSync(root, { recursive: true });
	const h = await makeHarness({ root, pane, idle: true });
	if (opts.beforePublish !== true) await h.fire("session_start");
	let clock = 1_000;
	let drained = false;
	const now = () => clock;
	const wait = async (ms: number): Promise<void> => {
		clock += ms;
		if (drained) return;
		drained = true;
		if (opts.onWait !== undefined) await opts.onWait(h, clock);
		else {
			await h.tick();
			await h.fire("turn_start");
		}
	};
	const env: NodeJS.ProcessEnv = { ...h.env, HOME: h.root, KIT_SEAT_STATE_DIR: h.stateDir };
	const dropDir = join(root, "send-drop");
	mkdirSync(dropDir, { recursive: true });
	const prove = (over: Partial<Parameters<typeof proveSend>[0]>): Promise<ProvenSend> => proveSend({
		session: "s", pane: `tern:${pane}`, message: "hello", dropDir, env,
		pollMs: 1, deadlineMs: 50, wait, now, knownPrefixes: new Set(), ...over,
	});
	return { h, root, dropDir, env, now, wait, prove };
}

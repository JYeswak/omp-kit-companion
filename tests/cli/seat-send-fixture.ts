import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { proveSend, type ProvenSend, type SendExec } from "../../src/send.ts";
import { seatInboxDir } from "../../extensions/kit-seat.ts";
import { makeHarness, type Harness } from "./kit-seat-harness";
export { seatInboxDir };

export interface SeatSendFixture {
	h: Harness;
	root: string;
	dropDir: string;
	env: NodeJS.ProcessEnv;
	exec: SendExec;
	calls: string[][];
	now: () => number;
	wait: (ms: number) => Promise<void>;
	prove: (over: Partial<Parameters<typeof proveSend>[0]>) => Promise<ProvenSend>;
}

/**
 * A real in-process kit-seat plus a fake tmux pane that answers the pane
 * command query. `wait` advances a synthetic clock and drains one request on
 * its first call: default delivery is tick + turn_start; custom onWait can
 * stop at an accepted receipt or write a refusal receipt.
 */
export async function seatSendFixture(opts: {
	scratch: string;
	pane?: string;
	paneCommand?: string;
	probeTo?: string | null;
	onWait?: (h: Harness, clock: number) => Promise<void>;
	beforePublish?: boolean;
}): Promise<SeatSendFixture> {
	const pane = opts.pane ?? "1";
	const root = join(opts.scratch, `seat-${Math.random().toString(36).slice(2)}`);
	mkdirSync(root, { recursive: true });
	const h = await makeHarness({ root, pane, idle: true });
	if (opts.beforePublish !== true) await h.fire("session_start");
	const calls: string[][] = [];
	const exec: SendExec = {
		run(argv) {
			calls.push([...argv]);
			if (argv.includes("#{pane_current_command}")) return { code: 0, out: `${opts.paneCommand ?? "omp"}\n` };
			if (argv.includes("#{pane_id}")) {
				if (opts.probeTo === undefined) return { code: 0, out: `%${pane}\n` };
				return opts.probeTo === null ? { code: 1, out: "" } : { code: 0, out: `${opts.probeTo}\n` };
			}
			return { code: 0, out: "" };
		},
	};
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
	const env: NodeJS.ProcessEnv = { ...h.env, HOME: h.root, KIT_SEAT_STATE_DIR: h.stateDir, TMUX_TMPDIR: join(root, "managed") };
	const dropDir = join(root, "send-drop");
	mkdirSync(dropDir, { recursive: true });
	const prove = (over: Partial<Parameters<typeof proveSend>[0]>): Promise<ProvenSend> => proveSend({
		session: "s", pane: `%${pane}`, message: "hello", dropDir, exec, env,
		pollMs: 1, deadlineMs: 50, wait, now, knownPrefixes: new Set(), ...over,
	});
	return { h, root, dropDir, env, exec, calls, now, wait, prove };
}

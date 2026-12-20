import { expect, test } from "bun:test";
import { paneLockPath, sweepUnsentMarkers } from "../../src/send.ts";

// NATIVESEND1a (ompkit-5197gm.8): proves send no longer types deferred
// Enters or serializes a composer, so the old deferred/ordering scenarios
// were removed. The fleet sweep and pane-lock path stay exported and pinned.

test("sweep reports composer markers, ignores scrollback, skips failed captures", async () => {
	const stuck = ["scroll line", "╭──", "❯ waiting on [kit-send-aaaaaaaaaaaa]"].join("\n");
	const historyOnly = ["old [kit-send-bbbbbbbbbbbb] done", "╭──", "❯"].join("\n");
	const calls: string[][] = [];
	const runTmux = (argv: string[]) => {
		calls.push(argv);
		const pane = argv[argv.length - 1] ?? "";
		if (pane === "%9") return { code: 1, out: "" };
		if (pane === "%2") return { code: 0, out: historyOnly };
		return { code: 0, out: stuck };
	};
	const result = await sweepUnsentMarkers({ runTmux, panes: ["%1", "%2", "%9"] });
	expect(result.panes).toBe(2);
	expect(result.unsent).toEqual([{ pane: "%1", markers: ["kit-send-aaaaaaaaaaaa"] }]);
	expect(calls.filter((argv) => argv[0] === "capture-pane")).toHaveLength(3);
});

test("paneLockPath stays a sibling send-locks path keyed by destination", () => {
	const drop = "/state/x/drop";
	expect(paneLockPath(drop, "lk", "1")).toBe("/state/x/send-locks/lk_1.lock");
});

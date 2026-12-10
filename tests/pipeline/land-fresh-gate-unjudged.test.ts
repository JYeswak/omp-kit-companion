/**
 * GATEUNJUDGED1 (ompkit-loosx): a fresh gate that judged nothing defers before publication without rework.
 * The next tick sends the same reviewed SHA through exact-parent land again. The companion CLI test
 * exercises the real land boundary and checks that a non-green gate leaves origin/main unchanged.
 *
 * PIPELINE_MODULE lets the planted box run the same pipeline assertions against the parent.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function spawns(h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes(`-${role}-${bead}`)).length;
}

/** What `omp-kit land --json` prints when the parent's fresh gate exited without naming a failing test. */
const UNJUDGED_TEXT = JSON.stringify({
	ok: false,
	errors: [
		{
			code: "LAND_FRESH_GATE_UNJUDGED",
			message:
				"The exact candidate 6acfcb67 did not get a judged verdict from scripts/fresh-gate.sh: " +
				"FRESH-GATE: UNJUDGED: step=script-tests file=tests/pipeline/killed.test.sh signal=signal:9 rc=1; no failing test was named, so nothing lands on this run and no rework is charged; rerun the gate",
		},
	],
});

const unjudged = { KIT_LAND_RC: "1", KIT_LAND_TEXT: UNJUDGED_TEXT };

function landCalls(h: Harness): string[] {
	return h.calls("kit").filter((line) => line.startsWith("omp-kit land ")).map((line) => line.replace(/~$/, ""));
}

test("an UNJUDGED gate retries exact-parent land on the reviewed SHA and verifies only after land succeeds", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gu1");

	const first = await h.run("run", flags(h, "kit-gu1"), unjudged);
	expect(first.data["state"]).toBe("DEFERRED:land-fresh-gate-unjudged");
	const held = ledgerOf(h, "kit-gu1");
	expect(held.deferredFrom).toBe("LANDING");
	expect(held.deferredTicks).toBe(1);
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.reparents.filter((entry) => entry.outcome === "rework").length).toBe(0);
	expect(spawns(h, "kit-gu1", "builder")).toBe(1);
	expect(held.shas.landed).toBeNull();
	const exactLand = `omp-kit land --exact-parent ${held.shas.candidate} --apply --yes --json`;
	expect(landCalls(h)).toEqual([exactLand]);

	// Tick 2 defers again on the same candidate: the gate is rerun, not the builder.
	const second = await h.run("run", flags(h, "kit-gu1"), unjudged);
	expect(second.data["state"]).toBe("DEFERRED:land-fresh-gate-unjudged");
	const again = ledgerOf(h, "kit-gu1");
	expect(again.deferredTicks).toBe(2);
	expect(again.shas.candidate).toBe(held.shas.candidate);
	expect(again.shas.landed).toBeNull();
	expect(again.reparents.filter((entry) => entry.outcome === "rework")).toEqual([]);
	expect(landCalls(h)).toEqual([exactLand, exactLand]);
	expect(spawns(h, "kit-gu1", "verifier")).toBe(0);

	// A successful exact-parent land (the fresh gate is now green) is the first tick allowed to verify and close.
	const done = await h.run("run", flags(h, "kit-gu1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(ledgerOf(h, "kit-gu1").shas.landed).toBe(h.landed);
	expect(landCalls(h)).toEqual([exactLand, exactLand, exactLand]);
	expect(spawns(h, "kit-gu1", "builder")).toBe(1);
	expect(spawns(h, "kit-gu1", "reviewer")).toBe(1);
}, fixtureDeadlineS(240) * 1000);

test("an UNJUDGED gate honors a global deferral budget of zero", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gu2");

	const out = await h.run("run", flags(h, "kit-gu2"), { ...unjudged, PIPELINE_DEFER_MAX_TICKS: "0" });
	expect(out.data["state"]).toBe("BLOCKED:land-fresh-gate-unjudged");
	expect(ledgerOf(h, "kit-gu2").reparents.filter((entry) => entry.outcome === "rework").length).toBe(0);
	expect(spawns(h, "kit-gu2", "builder")).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("a persistently unjudged gate blocks after 3 consecutive ticks, not 120, and names the last step, file and signal", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gu3");

	for (const ticks of [1, 2, 3]) {
		const tick = await h.run("run", flags(h, "kit-gu3"), unjudged);
		expect(tick.data["state"]).toBe("DEFERRED:land-fresh-gate-unjudged");
		expect(ledgerOf(h, "kit-gu3").deferredTicks).toBe(ticks);
	}
	const blocked = await h.run("run", flags(h, "kit-gu3"), unjudged);
	expect(blocked.data["state"]).toBe("BLOCKED:land-fresh-gate-unjudged");
	const text = JSON.stringify(blocked.data) + JSON.stringify(ledgerOf(h, "kit-gu3"));
	expect(text).toContain("step=script-tests");
	expect(text).toContain("file=tests/pipeline/killed.test.sh");
	expect(text).toContain("signal=signal:9");
	expect(text).toContain("consecutive-tick cap=3");
	expect(ledgerOf(h, "kit-gu3").shas.landed).toBeNull();
	expect(spawns(h, "kit-gu3", "verifier")).toBe(0);
	expect(spawns(h, "kit-gu3", "builder")).toBe(1);
	expect(ledgerOf(h, "kit-gu3").reparents.filter((entry) => entry.outcome === "rework").length).toBe(0);
}, fixtureDeadlineS(300) * 1000);

/** PIPEUNQ1 (ompkit-tp1a2): the same deferral shape for a load wave that failed above the ceiling. */
const UNQUALIFIED_TEXT = JSON.stringify({
	ok: false,
	errors: [
		{
			code: "LAND_FRESH_GATE_UNQUALIFIED",
			message:
				"The exact candidate 6acfcb67 was not qualified by scripts/fresh-gate.sh: " +
				"FRESH-GATE: UNQUALIFIED: LOADGATE1 file=tests/cli/nfs-scratch.test.ts concurrency=6 load1=41.00 ceiling=16.0; " +
				"the wave failed on an overloaded host, so no timing verdict was judged",
		},
	],
});

test("an UNQUALIFIED load wave defers on the reviewed SHA without rework and blocks after three ticks", async () => {
	const h = await makeHarness();
	h.mkBead("kit-lq1");
	const wave = { KIT_LAND_RC: "1", KIT_LAND_TEXT: UNQUALIFIED_TEXT };

	const first = await h.run("run", flags(h, "kit-lq1"), wave);
	expect(first.data["state"]).toBe("DEFERRED:land-fresh-gate-unqualified");
	const held = ledgerOf(h, "kit-lq1");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.shas.landed).toBeNull();
	expect(held.reparents.filter((entry) => entry.outcome === "rework").length).toBe(0);
	expect(spawns(h, "kit-lq1", "builder")).toBe(1);

	const second = await h.run("run", flags(h, "kit-lq1"), wave);
	expect(second.data["state"]).toBe("DEFERRED:land-fresh-gate-unqualified");
	expect(ledgerOf(h, "kit-lq1").shas.candidate).toBe(held.shas.candidate);
	const third = await h.run("run", flags(h, "kit-lq1"), wave);
	expect(third.data["state"]).toBe("DEFERRED:land-fresh-gate-unqualified");
	const blocked = await h.run("run", flags(h, "kit-lq1"), wave);
	expect(blocked.data["state"]).toBe("BLOCKED:land-fresh-gate-unqualified");
	expect(JSON.stringify(blocked.data)).toContain("LOADGATE1");
	expect(spawns(h, "kit-lq1", "verifier")).toBe(0);
	expect(spawns(h, "kit-lq1", "builder")).toBe(1);
}, fixtureDeadlineS(300) * 1000);

test("the unjudged retry budget counts its own cause: a Board blip at land does not spend one of the three ticks", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gu4");
	const board = {
		KIT_LAND_RC: "1",
		KIT_LAND_TEXT: JSON.stringify({
			ok: false,
			errors: [
				{
					code: "BOARD_UNREACHABLE",
					message: "BOARD_UNREACHABLE: The Board could not be read (TimeoutError: The operation timed out.); the last-good snapshot is 271 s old, and a snapshot never admits a land",
				},
			],
		}),
	};

	// A different deferral cause first: it must not consume the UNJUDGED budget.
	const blip = await h.run("run", flags(h, "kit-gu4"), board);
	expect(blip.data["state"]).toBe("DEFERRED:board-unavailable");

	// The run's total tick count keeps climbing (2, 3, 4) while the UNJUDGED cause counts its own three.
	for (const ticks of [2, 3, 4]) {
		const tick = await h.run("run", flags(h, "kit-gu4"), unjudged);
		expect(tick.data["state"]).toBe("DEFERRED:land-fresh-gate-unjudged");
		expect(ledgerOf(h, "kit-gu4").deferredTicks).toBe(ticks);
	}
	// The fourth UNJUDGED tick is past the cap even though the run deferred only four times in total.
	const blocked = await h.run("run", flags(h, "kit-gu4"), unjudged);
	expect(blocked.data["state"]).toBe("BLOCKED:land-fresh-gate-unjudged");
	expect(String(blocked.data["detail"])).toContain("consecutive-tick cap=3");
	expect(ledgerOf(h, "kit-gu4").shas.landed).toBeNull();
	expect(spawns(h, "kit-gu4", "builder")).toBe(1);
}, fixtureDeadlineS(360) * 1000);

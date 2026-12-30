/**
 * FLOORMETRICS1 (ompkit-pb8jl): every pipeline ledger event carries its write time in a parallel
 * `eventTimes` array, index-aligned with `events`, so station cycle times can be measured.
 *
 * The module under test is loaded through PIPELINE_MODULE, so a planted box runs this same file
 * against the parent commit's src/bead-pipeline.ts, where eventTimes does not exist and the
 * optional-chained length and equality assertions fail.
 */
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof import("../../src/bead-pipeline.ts");

const LOAD = { PIPELINE_FAKE_LOAD1: "120", PIPELINE_FAKE_NCPU: "32" };
const RED_MAIN = { KIT_LAND_RC: "1", KIT_LAND_TEXT: "RED MAIN andon: main-role FAIL" };
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

/** Assert the ledger's events and eventTimes are lockstep, with legacy nulls first and ISO-8601 UTC nondecreasing times after. */
function expectTimed(ledger: PipelineLedger, legacy = 0): void {
	expect(ledger.eventTimes?.length).toBe(ledger.events.length);
	const times = ledger.eventTimes ?? [];
	for (let i = 0; i < legacy; i++) expect(times[i]).toBeNull();
	for (let i = legacy; i < times.length; i++) {
		const time = times[i] as string;
		expect(typeof time).toBe("string");
		expect(ISO_UTC.test(time)).toBe(true);
		expect(new Date(time).toISOString()).toBe(time);
		if (i > legacy) expect(time >= (times[i - 1] as string)).toBe(true);
	}
}

test("a run keeps events and eventTimes aligned and nondecreasing across a same-reason deferral truncation and a resume", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et1");

	const first = await h.run("run", flags(h, "kit-et1"), RED_MAIN);
	expect(first.data["state"]).toBe("DEFERRED:land-red-main");
	const deferred = ledgerOf(h, "kit-et1");
	expectTimed(deferred);
	const mark = deferred.events.length;

	// Same-reason re-defer: the tick appends an acceptance event and the deferral truncates events back to the
	// mark; eventTimes must truncate with it or the two arrays drift apart on disk.
	const second = await h.run("run", flags(h, "kit-et1"), RED_MAIN);
	expect(second.data["state"]).toBe("DEFERRED:land-red-main");
	const again = ledgerOf(h, "kit-et1");
	expect(again.events.length).toBe(mark);
	expectTimed(again);

	// Resume from the deferral: only land runs again and the bead closes with aligned times.
	const done = await h.run("run", flags(h, "kit-et1"));
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et1");
	expect(closed.events.length).toBeGreaterThan(mark);
	expectTimed(closed);
}, fixtureDeadlineS(240) * 1000);

test("a legacy ledger with events but no eventTimes loads nulls up to its length then appends aligned times", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et2");

	const park = await h.run("run", flags(h, "kit-et2"), LOAD);
	expect(park.data["state"]).toBe("DEFERRED:admit:load");
	const legacy = ledgerOf(h, "kit-et2");
	legacy.events = ["hand-built legacy event one", "hand-built legacy event two"];
	delete legacy.eventTimes;
	writeFileSync(join(h.resultDir, "kit-et2.json"), JSON.stringify(legacy));

	const done = await h.run("run", flags(h, "kit-et2"));
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et2");
	expect(closed.events.slice(0, 2)).toEqual(["hand-built legacy event one", "hand-built legacy event two"]);
	expect(closed.events.length).toBeGreaterThan(2);
	expect(closed.eventTimes?.length).toBe(closed.events.length);
	expect(closed.eventTimes?.slice(0, 2)).toEqual([null, null]);
	expectTimed(closed, 2);
}, fixtureDeadlineS(240) * 1000);

test("normalizeLedger pads missing and short eventTimes with nulls and truncates a longer array", () => {
	const base = (): Record<string, unknown> => ({
		boxes: [],
		evidence: [],
		reservation: { paths: [], released: true, holder: "seat" },
		snapshots: [],
		reparents: [],
		budgets: { builder: null, reviewer: null, verifier: null },
		roles: {
			builder: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			reviewer: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			verifier: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
		},
		extensionRequested: [],
		priorBuilders: [],
		events: ["one", "two"],
	});

	const missing = mod.normalizeLedger(base() as unknown as PipelineLedger);
	expect(missing.eventTimes).toEqual([null, null]);

	const short = mod.normalizeLedger({ ...base(), eventTimes: [null] } as unknown as PipelineLedger);
	expect(short.eventTimes).toEqual([null, null]);

	const longer = mod.normalizeLedger({ ...base(), eventTimes: ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z", "2026-01-01T00:00:02.000Z"] } as unknown as PipelineLedger);
	expect(longer.eventTimes).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z"]);
});

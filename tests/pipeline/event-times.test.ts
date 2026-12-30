/**
 * FLOORMETRICS1 (ompkit-pb8jl): every pipeline ledger event carries two parallel arrays aligned
 * with `events`: `eventWallTimes` is the raw ISO-8601 UTC wall observation captured at append
 * (backward or forward), and `eventTimes` is a nondecreasing ISO-8601 UTC ordering stamp
 * `max(raw wall, prior high-water)`, never elapsed time. Neither field establishes duration;
 * actual elapsed time belongs to FLOORMETRICS2 from captured monotonic endpoints in one
 * established comparable clock domain, else UNKNOWN.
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

/** Assert events/eventTimes are lockstep with ISO-8601 UTC nondecreasing times, and eventWallTimes mirrors legacy nulls plus raw ISO wall time. */
function expectTimed(ledger: PipelineLedger, legacy = 0): void {
	expect(ledger.eventTimes?.length).toBe(ledger.events.length);
	expect(ledger.eventWallTimes?.length).toBe(ledger.events.length);
	const times = ledger.eventTimes ?? [];
	const walls = ledger.eventWallTimes ?? [];
	for (let i = 0; i < legacy; i++) {
		expect(times[i]).toBeNull();
		expect(walls[i]).toBeNull();
	}
	for (let i = legacy; i < times.length; i++) {
		const time = times[i] as string;
		expect(typeof time).toBe("string");
		expect(ISO_UTC.test(time)).toBe(true);
		expect(new Date(time).toISOString()).toBe(time);
		if (i > legacy) expect(time >= (times[i - 1] as string)).toBe(true);
		const wall = walls[i] as string;
		expect(typeof wall).toBe("string");
		expect(ISO_UTC.test(wall)).toBe(true);
		expect(new Date(wall).toISOString()).toBe(wall);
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
	delete legacy.eventWallTimes;
	writeFileSync(join(h.resultDir, "kit-et2.json"), JSON.stringify(legacy));

	const done = await h.run("run", flags(h, "kit-et2"));
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et2");
	expect(closed.events.slice(0, 2)).toEqual(["hand-built legacy event one", "hand-built legacy event two"]);
	expect(closed.events.length).toBeGreaterThan(2);
	expect(closed.eventTimes?.length).toBe(closed.events.length);
	expect(closed.eventTimes?.slice(0, 2)).toEqual([null, null]);
	expect(closed.eventWallTimes?.slice(0, 2)).toEqual([null, null]);
	expectTimed(closed, 2);
}, fixtureDeadlineS(240) * 1000);

test("a backward wall clock across resume keeps eventTimes nondecreasing while eventWallTimes preserves the raw earlier observation", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et3");

	const park = await h.run("run", flags(h, "kit-et3"), LOAD);
	expect(park.data["state"]).toBe("DEFERRED:admit:load");
	const persisted = "2999-01-01T00:00:00.000Z";
	const legacy = ledgerOf(h, "kit-et3");
	legacy.events = ["legacy event one", "legacy event two"];
	legacy.eventTimes = [persisted, persisted];
	legacy.eventWallTimes = [persisted, persisted];
	writeFileSync(join(h.resultDir, "kit-et3.json"), JSON.stringify(legacy));

	const before = new Date().toISOString();
	const done = await h.run("run", flags(h, "kit-et3"));
	const after = new Date().toISOString();
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et3");
	expect(closed.events.slice(0, 2)).toEqual(["legacy event one", "legacy event two"]);
	expect(closed.events.length).toBeGreaterThan(2);
	expectTimed(closed, 0);
	const ordering = closed.eventTimes ?? [];
	const walls = closed.eventWallTimes ?? [];
	for (let i = 2; i < ordering.length; i++) expect(ordering[i]).toBe(persisted);
	for (let i = 2; i < walls.length; i++) {
		const wall = walls[i] as string;
		expect(wall >= before).toBe(true);
		expect(wall <= after).toBe(true);
		expect(wall < persisted).toBe(true);
	}
}, fixtureDeadlineS(240) * 1000);

test("a forward wall-clock jump across resume preserves raw observations and advances ordering stamps without claiming elapsed time", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et4");

	const park = await h.run("run", flags(h, "kit-et4"), LOAD);
	expect(park.data["state"]).toBe("DEFERRED:admit:load");
	const persisted = "2000-01-01T00:00:00.000Z";
	const legacy = ledgerOf(h, "kit-et4");
	legacy.events = ["legacy event one", "legacy event two"];
	legacy.eventTimes = [persisted, persisted];
	legacy.eventWallTimes = [persisted, persisted];
	writeFileSync(join(h.resultDir, "kit-et4.json"), JSON.stringify(legacy));

	const before = new Date().toISOString();
	const done = await h.run("run", flags(h, "kit-et4"));
	const after = new Date().toISOString();
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et4");
	expect(closed.events.slice(0, 2)).toEqual(["legacy event one", "legacy event two"]);
	expect(closed.events.length).toBeGreaterThan(2);
	expectTimed(closed, 0);
	const ordering = closed.eventTimes ?? [];
	const walls = closed.eventWallTimes ?? [];
	for (let i = 2; i < walls.length; i++) {
		const wall = walls[i] as string;
		expect(wall >= before).toBe(true);
		expect(wall <= after).toBe(true);
		expect(wall > persisted).toBe(true);
		expect(ordering[i]).toBe(wall);
		if (i > 2) expect((ordering[i] as string) >= (ordering[i - 1] as string)).toBe(true);
	}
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
	expect(missing.eventWallTimes).toEqual([null, null]);

	const short = mod.normalizeLedger({ ...base(), eventTimes: [null] } as unknown as PipelineLedger);
	expect(short.eventTimes).toEqual([null, null]);
	expect(short.eventWallTimes).toEqual([null, null]);

	const longer = mod.normalizeLedger({ ...base(), eventTimes: ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z", "2026-01-01T00:00:02.000Z"] } as unknown as PipelineLedger);
	expect(longer.eventTimes).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z"]);
	expect(longer.eventWallTimes).toEqual([null, null]);
});
